/**
 * **随包分发的第三方技能**（`catalog/vendor/`，D278）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么有这一层
 * ══════════════════════════════════════════════════════════════════
 *
 * 内置智能体（技能生成者）要用的两份技能过去是**从 GitHub 现装**的：
 *   · `distilly`（titanwings/distilly，MIT）；
 *   · `skill-creator`（anthropics/skills 的 `skills/skill-creator`，Apache-2.0）。
 *
 * 现装的毛病：**没网就装不上**、平台功能依赖别人的仓库随时变、而且"一键安装"其实是一次
 * 网络操作（失败原因五花八门）。用户定的做法（D278）：把这些技能**按 pin vendor 进仓库**
 * （`tools/vendor/sync.mjs` 负责同步，每个子目录带 `UPSTREAM.md`：url / commit / 许可 / 内容指纹），
 * 安装时**只从本地 vendor 目录读**——不联网、来源可核、有测试盯着漂移。
 *
 * ⚠️ 我们**不改**这些内容：它是别人的（许可原文随内容一起 vendor）。要改行为请改我们的
 *   资料（`material/`）或代码，或去上游提。
 */

import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { extractSkillMeta } from '@agentdeck/agent-core'
import type { Store } from '@agentdeck/domain'
import { resolveLocalPath } from '@agentdeck/skill-source'
import type { Skill, WorkspaceId } from '@agentdeck/protocol'
import { syncDrafterSkillMount } from './builtin-drafter.ts'
import { installSkillPayloads } from './skill-install.ts'

/** vendor 目录（`apps/daemon/catalog/vendor/`，随包分发）。 */
const VENDOR_ROOT = fileURLToPath(new URL('../catalog/vendor/', import.meta.url))

/**
 * 内置智能体要用的那几份技能（`name` = 装进技能库之后的名字）。
 *
 * ⚠️ 与 `tools/vendor/pins.json` 的 `name` 一一对应——`tests/vendor-sync.test.ts` 盯着这件事。
 */
export const VENDORED_DRAFT_SKILLS = [
  { name: 'distilly', dir: 'distilly' },
  { name: 'skill-creator', dir: 'skill-creator' },
] as const

export type VendoredDraftSkill = (typeof VENDORED_DRAFT_SKILLS)[number]

/** 某份 vendor 技能的本地目录（绝对路径）；不认识的名字 → `null`。 */
export function vendorSkillDir(name: string): string | null {
  const hit = VENDORED_DRAFT_SKILLS.find((s) => s.name === name)
  return hit === undefined ? null : join(VENDOR_ROOT, hit.dir)
}

/* ══════════════════════════════════════════════════════════════════
 * 自动装（D280）：随包的东西不该要人点一次按钮
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 使用者主动卸掉的那几份（`Workspace.declinedVendorSkills`，**只读**；老工作区没有这个键）。
 *
 * ⚠️ 只认随包的名字：这一列里出现别的名字（历史遗留 / 手改）不该影响任何判断。
 */
export function declinedVendorSkillsOf(
  workspace: { declinedVendorSkills?: string[] | undefined } | null,
): string[] {
  const raw = workspace?.declinedVendorSkills ?? []
  return VENDORED_DRAFT_SKILLS.map((s) => s.name).filter((name) => raw.includes(name))
}

/** 这份随包技能是不是被使用者卸过（`vendor:<name>` 来源，且名字在拒绝表里）。 */
export function isDeclinedVendorSkill(declined: readonly string[], name: string): boolean {
  return declined.includes(name)
}

/**
 * 把"这一份我不要"记进工作区（幂等）。删技能那条路由在**真的删掉之后**调用它。
 *
 * ⚠️ 只对随包的那两份生效：别的东西被删了不该在拒绝表里留名字（那会让将来有人
 *   往表里加东西时莫名其妙地"被拒绝"）。
 */
export async function markVendorSkillDeclined(input: {
  store: Store
  workspaceId: WorkspaceId
  name: string
}): Promise<boolean> {
  const { store, workspaceId, name } = input
  if (vendorSkillDir(name) === null) return false
  const workspace = await store.getWorkspace(workspaceId)
  if (workspace === null) return false
  const declined = declinedVendorSkillsOf(workspace)
  if (declined.includes(name)) return false
  await store.insertWorkspace({
    ...workspace,
    declinedVendorSkills: [...declined, name],
    updatedAt: Date.now(),
  })
  return true
}

/** 装回来一份 ⇒ 把它从"我不要"里划掉（幂等）。 */
export async function clearVendorSkillDeclined(input: {
  store: Store
  workspaceId: WorkspaceId
  names: readonly string[]
}): Promise<string[]> {
  const { store, workspaceId, names } = input
  const workspace = await store.getWorkspace(workspaceId)
  if (workspace === null) return []
  const declined = declinedVendorSkillsOf(workspace)
  const rest = declined.filter((n) => !names.includes(n))
  if (rest.length === declined.length) return []
  await store.insertWorkspace({ ...workspace, declinedVendorSkills: rest, updatedAt: Date.now() })
  return rest
}

export type VendorInstallResult = {
  /** 这一轮真装上的名字（已存在的、被拒绝的都不算）。 */
  installed: string[]
  /** vendor 目录缺了/坏了的那几份（连内容都没读到）。 */
  unavailable: string[]
  /** 使用者主动卸过、于是**跳过**的那几份（说得出"为什么没装"，日志里要用）。 */
  declined: string[]
}

/**
 * **把缺的随包技能装进技能库**（幂等）。启动对账与 `POST /api/draft-skills/install` 共用。
 *
 * 三条判据，顺序即优先级：
 *   ① 库里已经有这个名字 ⇒ 不动（**绝不覆盖**：使用者可能改过，或装着上游新版本）；
 *   ② 使用者卸过 ⇒ 跳过（`declined`，D280 的"记住我不要"）；
 *   ③ 其余 ⇒ 从 vendor 目录读，走同一个安装内核（`installSkillPayloads`）。
 *
 * ⚠️ 装完**要对齐起草者的挂载**（`syncDrafterSkillMount`）——挂载是"库里有什么就挂什么"，
 *   不调用这一步的话技能进了库但技能生成者身上还是空的，界面上就是"装了但没挂"。
 */
export async function installVendoredDraftSkills(input: {
  store: Store
  workspaceId: WorkspaceId
  now: number
  /**
   * 要不要看"我不要"那张表（缺省**要**）。
   *
   * 两种调用方的语义不同，所以必须是显式参数而不是"猜调用方是谁"：
   *   · 启动对账（自动装）——**尊重**拒绝表：人卸掉的别装回来；
   *   · 「沉淀设置」里点「装回」——**不看**拒绝表：那正是"我要了"的一次表达。
   */
  respectDeclined?: boolean
}): Promise<VendorInstallResult> {
  const { store, workspaceId, now } = input
  const respectDeclined = input.respectDeclined !== false
  const workspace = await store.getWorkspace(workspaceId)
  const declined = declinedVendorSkillsOf(workspace)
  const existing = new Set((await store.listSkills(workspaceId)).map((s) => s.name))
  const payloads: Array<Partial<Skill> & { name: string }> = []
  const unavailable: string[] = []
  const skippedDeclined: string[] = []
  for (const item of VENDORED_DRAFT_SKILLS) {
    if (existing.has(item.name)) continue
    if (respectDeclined && isDeclinedVendorSkill(declined, item.name)) {
      skippedDeclined.push(item.name)
      continue
    }
    try {
      const resolved = await resolveLocalPath(join(VENDOR_ROOT, item.dir))
      payloads.push({
        name: resolved.name,
        description: extractSkillMeta(resolved.body).description ?? null,
        body: resolved.body,
        files: resolved.files,
        // 来源如实记：**内置**（`vendor:` 前缀让界面与删除路由能认出"随包那几份"）
        source: 'local',
        sourceRef: `vendor:${item.name}`,
        version: null,
      } as Partial<Skill> & { name: string })
    } catch (err) {
      // vendor 目录缺了/坏了：如实说，不假装装上了
      unavailable.push(`${item.name}（${err instanceof Error ? err.message : String(err)}）`)
    }
  }
  const installed =
    payloads.length === 0
      ? []
      : (await installSkillPayloads({ store, workspaceId, payloads, overwrite: false, now })).installed.map(
          (s) => s.name,
        )
  // 装进了库 ⇒ 挂载要跟着对齐（"装了但没挂"是最难看的那种半截状态）
  if (installed.length > 0) await syncDrafterSkillMount(store, workspaceId)
  return { installed, unavailable, declined: skippedDeclined }
}
