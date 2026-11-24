/**
 * **退役「智能体生成者」的平台技能**（2026-11，D272）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这一版之前：三份独有技能（D111）
 * ══════════════════════════════════════════════════════════════════
 *
 * D111 的口径是"规范走技能不走指令"：`agent-design-norms` / `boundary-checklist` /
 * `skill-eligibility` 三份作为生成者的**独有技能**播种在 `agents/<id>/skills/` 下
 * （不进技能库、不进技能页、不可卸载；内容在 `catalog/platform-skills/`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么退役（与 D255 对编排生成者做的事完全同一条理由）
 * ══════════════════════════════════════════════════════════════════
 *
 * D256 起，智能体生成者的**写法知识已经全在资料包**（`material/agent/`，源在
 * `docs/material/agent/`，每次对话前**覆盖写**）——`norms.md` 里五字段 / 一段组装 /
 * 边界五条 / 验收标准 / 配套技能判定逐条都在，`shape.md` 里是产物形状。
 *
 * 而这三份技能是**播种一次就不再覆盖**的：内容停在 D111，早就不对了——
 * 它们还在说 `agent-draft.md`（D256 前的产物）、`role: executor/reviewer`（角色概念已退场）、
 * 配套技能落 `skill/<slug>/`（现在是 `skills/<技能名>/`）。
 * 于是模型读到的两份写法在打架，读到哪一版取决于运气。
 *
 * 所以：**删掉这三份，资料包成为唯一权威**（与编排生成者 D255 同一个收口）。
 * ⚠️ 只删这三个名字；使用者自己造的独有技能一律不动。
 * ⚠️ 删之前打一行日志：老工作区里若有人手改过这三份，改动会随之消失——这是有意的
 *    （它们是平台技能，本来就不该被当资产改；要定制请写进资料或自己的技能）。
 */

import type { WorkspaceId } from '@agentdeck/protocol'
import { agentSkillOwner, type Store } from '@agentdeck/domain'
import { platformMemberOf } from './platform-slots.ts'

/** D111 播种过、D272 退役的那三份技能名。 */
export const RETIRED_AGENT_MAKER_SKILLS = [
  'agent-design-norms',
  'boundary-checklist',
  'skill-eligibility',
] as const

/** 老数据里这三条曾经在**技能库**里时的来源标注（D111 之前的形态）。 */
export const RETIRED_AGENT_MAKER_SOURCE_REF = 'platform:agent-maker'

/**
 * 删掉智能体生成者身上那三份退役技能（幂等：不在就什么都不做）。
 *
 * 顺手清两种遗留形态：
 *   · **独有技能**（D111 之后的形态）：`agents/<id>/skills/<名字>/`；
 *   · **技能库记录**（D111 之前）：`sourceRef: 'platform:agent-maker'` 的那几条——
 *     老工作区如果停在"未迁移"那一版，它们还在库里与技能页上。
 *
 * 返回 `removed` = 这一次真的删掉了哪几个名字（老工作区第一次启动会命中）。
 */
export async function retireAgentMakerPlatformSkills(
  store: Store,
  workspaceId: WorkspaceId,
): Promise<{ agentId: string | null; removed: string[] }> {
  const maker = await platformMemberOf(store, workspaceId, 'agent-maker')
  const removed: string[] = []

  // ① 库里的三条（迁移前的老形态）
  const inLibrary = (await store.listSkills(workspaceId)).filter(
    (s) => s.sourceRef === RETIRED_AGENT_MAKER_SOURCE_REF,
  )
  for (const skill of inLibrary) {
    await store.deleteSkill(skill.id)
    removed.push(skill.name)
  }

  if (maker === null) return { agentId: null, removed }

  // ② 生成者目录里的独有技能（D111 之后的形态）
  const owner = agentSkillOwner(maker.id)
  const names = new Set(
    (await store.listExclusiveSkills(owner)).map((s) => s.name),
  )
  for (const name of RETIRED_AGENT_MAKER_SKILLS) {
    if (!names.has(name)) continue
    await store.removeExclusiveSkill(owner, name)
    removed.push(name)
  }

  // ③ 生成者 `skillIds` 里若还指着这些名字（老记录），一并摘干净
  if (removed.length > 0 && maker.skillIds.length > 0) {
    const library = await store.listSkills(workspaceId)
    const gone = new Set(removed)
    const kept = maker.skillIds.filter((id) => {
      const hit = library.find((s) => (s.id as string) === (id as string))
      return hit === undefined || !gone.has(hit.name)
    })
    if (kept.length !== maker.skillIds.length) {
      await store.insertAgent({ ...maker, skillIds: kept, updatedAt: Date.now() })
    }
  }

  return { agentId: maker.id as string, removed }
}
