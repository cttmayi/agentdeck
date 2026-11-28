/**
 * **随包分发的第三方技能 → 技能生成者的独有技能**（D278 引入 vendor，D288 改挂载方式）。
 *
 * 内容：`distilly`（titanwings/distilly，MIT）与 `skill-creator`
 * （anthropics/skills 的 `skills/skill-creator`，Apache-2.0）按 pin vendor 进仓库
 * （`tools/vendor/sync.mjs` 同步，每个子目录带 `UPSTREAM.md`：url / commit / 许可 /
 * 内容指纹）。**不联网**、来源可核、有测试盯着漂移。
 *
 * ★ D288（使用者："突然想把 distilly 和 skill-creator 复制到『技能生成者』的内置技能……
 *   不作为安装来使用，这样就存在卸载等问题"）：这两份**不再装进技能库**，而是成为技能
 *   生成者自己的**独有技能**（`agents/<目录>/skills/<名字>/`）——不进技能库、不进技能页、
 *   **不可卸载**（D111 的那一整套语义）。于是"装 / 卸 / 记住我不要 / 装回"那套机制整个消失。
 *
 * ⚠️ 三条纪律：
 *   ① **每次启动对齐内容**（不是"播种一次"）：D272 的教训——平台技能播种一次就不再覆盖，
 *      内容停在旧版，最后只能整份退役。独有技能**本来就只读**（平台成员的
 *      `PATCH /api/agents/:id` 一律 400），所以"不同就重写"没有副作用。
 *   ② **许可与出处跟着搬**：`LICENSE` / `UPSTREAM.md` 作为支持文件一起进独有技能目录
 *      （Apache-2.0 要求保留声明；也让"这份内容从哪来"在目录里看得见）。
 *   ③ **我们不改这些内容**：它是别人的。要改行为请改我们的资料（`material/`）或代码。
 */

import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { agentSkillOwner, type Store } from '@agentdeck/domain'
import type { Agent, AgentId, Conversation, WorkspaceId } from '@agentdeck/protocol'
import type { BuiltinKind } from './builtin-drafter.ts'
import { resolveLocalPath } from '@agentdeck/skill-source'

/** vendor 目录（`apps/daemon/catalog/vendor/`，随包分发）。 */
const VENDOR_ROOT = fileURLToPath(new URL('../catalog/vendor/', import.meta.url))

/**
 * **随包的技能清单**（`name` = 独有技能目录名）。
 *
 * ⚠️ 与 `tools/vendor/pins.json` 的 `name` 一一对应——`tests/vendor-sync.test.ts` 盯着这件事。
 */
export const VENDORED_SKILLS = [
  { name: 'distilly', dir: 'distilly' },
  { name: 'skill-creator', dir: 'skill-creator' },
  { name: 'grilling', dir: 'grilling' },
] as const

export type VendoredSkill = (typeof VENDORED_SKILLS)[number]

/**
 * **哪个内置成员挂哪几份**（D288 起"随包技能 = 它的独有技能"；D290 起不止技能生成者）。
 *
 * 三条口径：
 *   · 只有**真的用得上**的成员才挂——技能是"干活时的参考"，挂给用不上的成员只是噪音；
 *   · 名单在这里**只有一份**（不要写进资料包、也不要散在启动对账里）；
 *   · 加一份技能 = 往 `pins.json` 加一条 + 这里加一行 + `pnpm run sync:vendor`。
 */
export const BUILTIN_EXCLUSIVE_SKILLS: Record<BuiltinKind, readonly string[]> = {
  /**
   * 起草：`distilly` + `skill-creator` 是它写 skill 的参考（D269/D288），
   * `grilling` 是把要求问清楚的那一份（★ D334）。
   *
   * ★ D334（使用者："技能生成者还缺了一个 grilling，另外需要些说明，沉淀的时候用 distilly，
   *   新生成用 skill-creator"）：起草者**漏了这一份**。D291 把"怎么问"整套交给 `grilling`
   *   时只改了两个生成者（智能体 / 编排），造技能的这三条路上偏偏漏了最常用的那条——
   *   于是技能生成者仍然照旧"上来就写文件"，而另外两个都是"先分轮问清楚、人点头再写"。
   *   一次对话里问错方向的代价比那两个更大：技能是**给人复用**的，写歪了要么没人用、
   *   要么教坏下一轮。
   *
   * ⚠️ 与 D291 同一条纪律：**挂技能与改资料必须同时做**。只挂 `grilling` 不改身份/资料，
   *   等于在旧规则上再叠一套（冲突时以谁为准说不清）；只改资料不挂，则"听你挂着的
   *   `grilling`"是空指路（D255 的"两处权威、其中一处是空的"）。两处都在 D334 里同步改。
   */
  drafter: ['distilly', 'skill-creator', 'grilling'],
  /**
   * 助手（聊天里默认干活的那个）：`grilling`——把计划/设计/想法按"设计树 + 分轮 frontier"
   * 逼问清楚，每题带推荐答案。
   */
  assistant: ['grilling'],
  /*
   * ★ D291（使用者："我想反过来，去掉 material 的某些规则，让 grilling 有作用"）：
   *   两个生成者也挂 `grilling`——但要**先把它们原来的访谈细则删掉/改成指路**，
   *   否则就是两套纪律（身份里写"一次一两个问题"、材料里写"先列计划等人确认"，
   *   与 grilling 的分轮规则打架 ⇒ 以谁为准说不清，D255/D272 踩过同一个坑）。
   *
   * ⚠️ 所以这三行与"资料包/身份的改动"是一体的：**它们必须同时存在**。只挂技能不改
   *   资料，等于在已有规则上再叠一套；只改资料不挂技能，则"按你挂着的 grilling"是
   *   空指路（D255 的"两处权威、其中一处是空的"）。
   */
  'agent-maker': ['grilling'],
  'workflow-maker': ['grilling'],
  'memory-tidy': [],
  'skill-reviewer': [],
}

/** 曾经作为**库技能**装过的那两份（D288 退役；删除路由拿它兜底认老条目）。 */
export const VENDORED_DRAFT_SKILL_NAMES: readonly string[] = ['distilly', 'skill-creator']

/** 全部随包技能的名字（测试与日志用）。 */
export const VENDORED_SKILL_NAMES: readonly string[] = VENDORED_SKILLS.map((s) => s.name)

/** 某份 vendor 技能的本地目录（绝对路径）；不认识的名字 → `null`。 */
export function vendorSkillDir(name: string): string | null {
  const hit = VENDORED_SKILLS.find((s) => s.name === name)
  return hit === undefined ? null : join(VENDOR_ROOT, hit.dir)
}

/* ══════════════════════════════════════════════════════════════════
 * 对齐（D288）：vendor 内容 → 技能生成者的独有技能
 * ══════════════════════════════════════════════════════════════════ */

export type AlignResult = {
  /** 这一轮真的写下去的那几份（原来没有 / 内容变了）。 */
  written: string[]
  /** 内容已经一致、没动的。 */
  unchanged: string[]
  /** vendor 目录缺了 / 坏了的那几份（如实说，不假装写上了）。 */
  unavailable: string[]
}

/**
 * **把 vendor 内容对齐成技能生成者的独有技能**（幂等；启动对账每次都跑）。
 *
 * 判据是**内容**（正文 + 全部支持文件）：
 *   · 目录里没有 ⇒ 写；
 *   · 有但内容不同 ⇒ **整份重写**（`writeSkillFiles`：先清空再写，不留上一版的幽灵文件）；
 *   · 完全一致 ⇒ 不动（正常启动只读几个文件）。
 *
 * ⚠️ 为什么可以覆盖：独有技能对平台成员**只读**（界面与接口都拒改），唯一能写它的是
 *   平台自己；而"只播种不覆盖"会让内容停在旧版——D272 的三份平台技能就是这么退役的。
 */
export async function alignBuiltinExclusiveSkills(input: {
  store: Store
  agentId: AgentId
  /** 这个成员该挂哪几份（缺省从 `BUILTIN_EXCLUSIVE_SKILLS` 取，测试可覆盖）。 */
  names: readonly string[]
}): Promise<AlignResult> {
  const { store, agentId, names } = input
  const owner = agentSkillOwner(agentId)
  const existing = new Map(
    (await store.listExclusiveSkills(owner)).map((s) => [
      s.name,
      { body: s.body, files: s.files ?? {} },
    ]),
  )
  const written: string[] = []
  const unchanged: string[] = []
  const unavailable: string[] = []
  for (const name of names) {
    const item = VENDORED_SKILLS.find((s) => s.name === name)
    if (item === undefined) {
      // 清单里写了 vendor 目录里没有的名字：说出来，别静默跳过
      unavailable.push(`${name}（pins.json 里没有这一条）`)
      continue
    }
    let resolved
    try {
      resolved = await resolveLocalPath(join(VENDOR_ROOT, item.dir))
    } catch (err) {
      // vendor 目录缺了/坏了：如实说，不假装写上了
      unavailable.push(`${item.name}（${err instanceof Error ? err.message : String(err)}）`)
      continue
    }
    const files = (resolved.files ?? {}) as Record<string, string>
    const current = existing.get(item.name)
    if (current !== undefined && sameContent(current.body, current.files, resolved.body, files)) {
      unchanged.push(item.name)
      continue
    }
    await store.writeExclusiveSkill(owner, item.name, resolved.body, files)
    written.push(item.name)
  }
  return { written, unchanged, unavailable }
}

/** 正文 + 支持文件是否逐字相同（键集合也要一致）。 */
function sameContent(
  currentBody: string,
  currentFiles: Record<string, string>,
  nextBody: string,
  nextFiles: Record<string, string>,
): boolean {
  if (currentBody !== nextBody) return false
  const a = Object.keys(currentFiles).sort()
  const b = Object.keys(nextFiles).sort()
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
    if (currentFiles[a[i]!] !== nextFiles[b[i]!]) return false
  }
  return true
}

/**
 * **退役技能库里那两条同名条目**（D288）。
 *
 * 为什么要删而不是留着：D288 之前它们是**库技能**（`source: 'local'`、`sourceRef: 'vendor:…'`），
 * 现在改成独有技能。老工作区里那两条如果不删：
 *   · 技能页会留着两条假资产（点进去写着"内置"，却和生成者身上那份没有关系）；
 *   · 注入时"独有优先"会把库里那份遮蔽——看着没事，其实是**双真相**。
 *
 * ⚠️ 只删**这两份且来源是 `vendor:`** 的：使用者自己装过同名技能的话那份是他的，不动
 *   （`vendor:` 前缀是 D278 写下的记号，只出现在"随包装进来的"那份上）。
 */
export async function retireLibraryVendoredDraftSkills(input: {
  store: Store
  workspaceId: WorkspaceId
}): Promise<string[]> {
  const { store, workspaceId } = input
  const all = await store.listSkills(workspaceId)
  const retired: string[] = []
  for (const skill of all) {
    if (!VENDORED_DRAFT_SKILL_NAMES.includes(skill.name)) continue
    if (skill.sourceRef !== `vendor:${skill.name}`) continue
    const removed = await store.deleteSkill(skill.id)
    if (removed) retired.push(skill.name)
  }
  return retired
}

/** 这一轮摘掉了多少处**悬空引用**（每项是"改了几条记录"，不是"摘了几个 id"）。 */
export type PruneResult = { agents: number; conversations: number }

/**
 * **摘掉指向"已经不存在的技能"的引用**（D335）。
 *
 * 使用者报的现象：「技能生成者有 BUG，提示 2 个技能，怀疑之前第 3 方的 skill 还没有删除」。
 * 查实：那两条 vendor 记录早在 D288 就**已经从库里删掉**了，但删的时候没人摘引用 ⇒
 * 技能生成者的 `Agent.skillIds` 里留着两个指向空气的 id，于是
 *   · 智能体页那行写着「2 个技能」，点开一条也勾不着（它真正的三条是**独有技能**，不走 skillIds）；
 *   · 每轮注入都要去查这两条不存在的技能，查不到就**静静少给**——最难查的一类症状
 *     （`docs/reference/skills.md` 里那条纪律专门写过："静默删掉一条还被引用的东西，
 *     症状会在很久以后才出现（而且看起来像技能坏了）"）。
 *
 * 为什么判据是"**库里没有这个 id**"而不是"这一轮退役了哪几条"：前者是**当前事实**，
 * 一次就能把历史上所有路径留下的悬空引用都修掉（老机器上那两条就是几轮之前退的，
 * 按"这一轮退役了谁"来摘，永远修不到它们）。而"库里没有 ⇒ 用不上"是恒真的：
 * 引用的唯一用途就是解析成一条库技能，解析不出来这条引用就是空气。
 *
 * 独有技能不受影响：它们**不在** `skillIds` 里（按 owner 目录解析），不会被误摘。
 *
 * `DELETE /api/skills/:id` 那条路由本身有"还被谁挂着就拒"的守卫，所以正常卸载不会制造悬空；
 * 会产生悬空的只有绕过守卫的那条路（D288 的退役）。这里做的是**收尾**，不是主路径。
 *
 * ⚠️ 幂等：摘干净之后下一次启动是 no-op（0/0）。
 */
export async function pruneDanglingSkillRefs(input: {
  store: Store
  workspaceId: WorkspaceId
}): Promise<PruneResult> {
  const { store, workspaceId } = input
  const live = new Set((await store.listSkills(workspaceId)).map((s) => s.id as string))
  const dead = (id: string): boolean => !live.has(id)
  let agents = 0
  let conversations = 0
  for (const agent of await store.listAgents(workspaceId)) {
    if (!agent.skillIds.some((id) => dead(id as string))) continue
    await store.insertAgent({
      ...agent,
      skillIds: agent.skillIds.filter((id) => !dead(id as string)) as Agent['skillIds'],
      updatedAt: Date.now(),
    })
    agents += 1
  }
  for (const conversation of await store.listConversations(workspaceId)) {
    const ids = conversation.skillIds ?? []
    if (!ids.some((id) => dead(id as string))) continue
    await store.insertConversation({
      ...conversation,
      skillIds: ids.filter((id) => !dead(id as string)) as Conversation['skillIds'],
    })
    conversations += 1
  }
  return { agents, conversations }
}
