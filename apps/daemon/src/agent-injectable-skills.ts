/**
 * **一次执行注入时带的技能**（D111，设计定稿 `docs/design/agent-directory.md` §5）。
 *
 * 两类技能、同一条投递通道（`executor.submit({ skills })` → 受管运行时目录 +
 * 第一句话的 skillsBrief）：
 *
 *   ① **共享技能**（技能库）——`skillIds` 引用，mine 遮蔽安装（D80）；
 *   ② **独有技能**（`<来源目录>/skills/<name>/SKILL.md` 文件资产）——不在库里，
 *      是"这个来源"自己的；同 name 时**独有优先**（它的就是它的，遮蔽库里那份）。
 *
 * 聊天与任务/返工都走这里——不要在别处再拼一遍（两处各拼一遍迟早分叉，
 * 而"共享的没带、独有的带了"这种差别没人会当成 bug 去查）。
 *
 * ★★ 2026-11（D228）：入参从"一个 `Agent`"改成 **`SkillSources`（来源三元组）**。
 *
 *   改之前这里读 `agent.skillIds` / `agent.workspaceId` / `agent.id`——最后那项把
 *   "独有技能放在哪"硬绑在"智能体在库里有一条记录"上。于是**编排内建智能体**
 *   （只属于一条编排、不在库里）没法带独有技能，而它恰恰最需要。
 *
 *   现在：调用方说清"三样东西从哪来"——工作区、库技能 id 清单、**独有技能的来源**。
 *   `exclusive` 是端口里的 `ExclusiveSkillOwner`（`{kind:'agent'}` 或
 *   `{kind:'workflow-agent'}`），**目录名不出现在这一层**：路径归存储实现。
 */

import { extractSkillMeta } from '@agentdeck/agent-core'
import { agentSkillOwner, type ExclusiveSkillOwner, type Store } from '@agentdeck/domain'
import type { Agent, Skill, SkillPayload } from '@agentdeck/protocol'

function libraryToPayload(s: Skill, pinned = false): SkillPayload {
  // ★ D236：名字只在 `ref` 里出现一次（以前是 `ref.slug` + 顶层 `slug` + 顶层 `name`）
  // ★ D513：`disable-model-invocation` 的技能不进第一句话的清单（见 `skillsValue`）
  const meta = extractSkillMeta(s.body)
  return {
    ref: { id: s.id, name: s.name, source: s.source },
    body: s.body,
    ...(s.description ? { description: s.description } : {}),
    ...(meta.manualOnly ? { manualOnly: true } : {}),
    ...(pinned ? { pinned: true } : {}),
    files: s.files ?? {},
    // ★ 可执行位名单跟着走（见 `Skill.executable`）：不传的话注入侧只能按扩展名猜，
    //   作者 `chmod +x` 过的自定义脚本名就猜不到——脚本到了工作目录不可执行。
    ...(s.executable && s.executable.length > 0 ? { executable: s.executable } : {}),
  }
}

function exclusiveToPayload(
  name: string,
  body: string,
  files: Record<string, string> = {},
  executable: readonly string[] = [],
  pinned = false,
): SkillPayload {
  const meta = extractSkillMeta(body)
  return {
    // ★ 独有技能**没有库 id**（D111）：ref 只留名字 + 来源 `agent`。
    ref: { id: null, name, source: 'agent' },
    body,
    ...(meta.description ? { description: meta.description } : {}),
    // ★ D288：支持文件跟着注入下去——独有技能与库技能**同一套形状**（在此之前
    //   这里恒为 `{}`，于是"带工具的技能"搬进独有目录之后就只剩一个 SKILL.md）。
    files,
    // ★ 可执行位同理（见 `Skill.executable`）：独有技能里的脚本也要能直接跑。
    ...(executable.length > 0 ? { executable: [...executable] } : {}),
    // ★ D513：同上——pstack 那 59 条就是这个形态
    ...(meta.manualOnly ? { manualOnly: true } : {}),
    ...(pinned ? { pinned: true } : {}),
  }
}

/**
 * 一次执行要注入的**技能来源**（D228）。
 *
 * 三样东西，来源都可以不同：
 *   · `workspaceId` —— 技能库按工作区分；
 *   · `libraryIds` —— 引用库里的哪几份（账号智能体是 `agent.skillIds`；
 *     聊天那条路还要并上 `Conversation.skillIds`）；
 *   · `exclusive` —— 独有技能文件资产归谁（`{kind:'agent'|'workflow-agent'}`）。
 */
export interface SkillSources {
  workspaceId: Agent['workspaceId']
  libraryIds: readonly string[]
  exclusive: ExclusiveSkillOwner
  /**
   * ★★ D513：这个对话**常驻**的技能名（`Conversation.pinnedSkills`）。
   *
   * 它们照常注入，只是 payload 上多一个 `pinned` —— 第一句话会把它渲染成
   * "本次按技能 X 的那套走"（而不是混进"能用到的技能"那份可选清单）。
   */
  pinnedNames?: readonly string[]
}

/** 账号智能体那一种来源的便捷构造（绝大多数调用点是它）。 */
export function skillSourcesOfAgent(
  agent: Pick<Agent, 'id' | 'workspaceId' | 'skillIds'>,
  extraLibraryIds: readonly string[] = [],
): SkillSources {
  return {
    workspaceId: agent.workspaceId,
    libraryIds: [...agent.skillIds.map((id) => id as string), ...extraLibraryIds],
    exclusive: agentSkillOwner(agent.id),
  }
}

/**
 * 一次执行的全部注入技能（共享 ∪ 独有）。
 *
 * ⚠️ 两种来源（账号智能体 / 编排内建智能体）走的是**同一份实现**：
 *   "从哪读"由 `sources.exclusive` 决定（目录归存储实现），"怎么拼成 payload"
 *   只有这一处。谁要在别处再写一遍独有技能 → 就是第二套口径。
 */
export async function loadInjectableSkills(
  store: Store,
  sources: SkillSources,
): Promise<SkillPayload[]> {
  const all = await store.listSkills(sources.workspaceId)
  const byId = new Map(all.map((s) => [s.id as string, s]))
  const ids = [...sources.libraryIds]

  const library: Skill[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const skill = byId.get(id)
    if (skill) library.push(skill)
  }

  /** 这个对话钉住的技能名（小写比较：命令词不分大小写）。 */
  const pinned = new Set((sources.pinnedNames ?? []).map((n) => n.toLowerCase()))
  const isPinned = (name: string): boolean => pinned.has(name.toLowerCase())

  // ★ 同 name 遮蔽（D80，设计 §1.1）：提炼的（mine）优先于安装的。
  const mineByName = new Map(all.filter((s) => s.source === 'mine').map((s) => [s.name, s]))
  const libraryPayloads = library.map((skill) => {
    const effective = skill.source === 'mine' ? skill : (mineByName.get(skill.name) ?? skill)
    return libraryToPayload(effective, isPinned(effective.name))
  })

  // ★ 独有技能（D111）：这个智能体自己的文件，同 name 遮蔽库技能。
  const exclusive = await store.listExclusiveSkills(sources.exclusive)
  const exclusiveNames = new Set(exclusive.map((e) => e.name))
  const shared = libraryPayloads.filter((p) => !exclusiveNames.has(p.ref.name))
  return [
    ...shared,
    ...exclusive.map((e) =>
      exclusiveToPayload(e.name, e.body, e.files ?? {}, e.executable, isPinned(e.name)),
    ),
  ]
}
