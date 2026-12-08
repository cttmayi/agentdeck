/**
 * **把一条候选技能收进技能库**（2026-11，D324）。
 *
 * 使用者：「你先仿照编排生成者在聊天界面生成编排的过程，来实现技能生成者和相关流程」——
 * 参照物是 `workflow-adopt.ts`（D255）。这一支只做"校验 + 落库 + 补字段"，没有中间格式：
 *
 *   <聊天工作目录>/skills-draft/<技能名>/          （生成者写的就是存储形状）
 *     SKILL.md  scripts/…  references/…
 *                 │
 *                 │  adopt（本文件）
 *                 ▼
 *   <dataDir>/skills-mine/<技能名>/               （`source: 'mine'` 的落点，D80）
 *     SKILL.md  scripts/…  references/…
 *
 * 四条纪律（前两条是从编排那边照搬的，后两条是技能库自己的）：
 *
 *   1. **服务端重新校验**（`readSkillCandidate` 的 error 一律拒）：界面那份是预检，不是判据；
 *   2. **同名冲突由调用方先确认**（`skill_name_taken` 在路由里判），本文件按 `existingId`
 *      选择"新建 / 原地替换"；
 *   3. **过一遍机械定检**（D151）：脚本语法、SKILL.md 引用的文件在不在——这些是人眼看不出的，
 *      而入库之后它会跟着技能被注入到每一次执行里；
 *   4. **装的是文本**：二进制在候选阶段就被跳过（`skill-candidate.ts` 里那条 warn）。
 *
 * 为什么不复用 `installSkillPayloads`：那条路的默认来源是 `remote`（"页面从远端目录下载好
 * 交过来"），而我们这条是**使用者自己的技能**（`source: 'mine'` 落 `skills-mine` 根、并且
 * 进 git）。来源标签一旦反了，界面上"我的"会显示成"从远端装的"，而且覆盖语义也不同
 * （`installSkillPayloads` 会让安装版先挡住同名写入）。所以这里直接 `store.insertSkill`，
 * 校验仍然共用 `resolvePayloadEntry`（"从哪来"不该改变"装成什么"）。
 */

import { join } from 'node:path'
import { extractSkillMeta } from '@agentdeck/agent-core'
import { resolvePayloadEntry } from '@agentdeck/skill-source'
import { ulid, type Skill, type SkillId, type WorkspaceId } from '@agentdeck/protocol'
import type { Store } from '@agentdeck/domain'
import { readSkillCandidate, readSkillCandidateAtPath, readSkillDraftTree, type SkillCandidate } from './skill-candidate.ts'
import { resolveWorkFilePath } from './workdir-files.ts'
import { commitMine, ensureMineRepo } from './run-hooks/skill-mine.ts'
import { execCheckFailures, runSkillExecCheckOnFiles, type ExecCheckItem } from './skill-exec-check.ts'

export interface AdoptSkillOptions {
  store: Store
  dataDir: string
  /** 聊天工作目录（候选在这里）。 */
  workDir: string
  /** `draft` 模式：`skills-draft/` 下的子目录名（老入口，行为不变）。 */
  dir?: string
  /** `scan` 模式：相对工作目录的路径（扫描出来的任意位置，D492）。 */
  path?: string
  /**
   * 来源（D492）。缺省 `'draft'` ⇒ **老行为逐字不变**（名字取目录名、只校验 draft 那三条）。
   * `'scan'` ⇒ 名字取 frontmatter 的 `name`、跳过 `evals/` 这类评测产物。
   */
  via?: 'draft' | 'scan'
  workspaceId: WorkspaceId
  conversationId: string
  /** 覆盖时复用这条的 id 与 createdAt（换内容不换身份）。 */
  existingId?: string
  /** `skills-mine` 根（`source: 'mine'` 的落点，同时是 git 仓库）。 */
  skillsMineRoot: string
  /** 机械定检的临时目录（落在数据目录之内，不碰系统 tmp）。 */
  scratchDir: string
  now?: number
  /** 注入点：测试里换成假 git（真 git 也是本地进程，但别让测试依赖环境装没装）。 */
  gitPath?: string
}

export type AdoptSkillResult =
  | {
      ok: true
      skill: Skill
      /** 机械定检的摘要（写日志用）。 */
      checkNote: string
      versioning: { enabled: boolean; note?: string }
    }
  | { ok: false; reason: 'invalid'; candidate: SkillCandidate }
  | { ok: false; reason: 'exec_check'; items: ExecCheckItem[] }
  | { ok: false; reason: 'failed'; message: string }

/** 目录名里不许出现 `..` / 绝对路径（候选目录名来自界面，不能当路径拼）。 */
function assertSafeDir(dir: string): string {
  const trimmed = dir.trim()
  if (trimmed === '' || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(`候选目录名不合法（${JSON.stringify(dir)}）`)
  }
  return trimmed
}

export async function adoptSkillCandidate(opts: AdoptSkillOptions): Promise<AdoptSkillResult> {
  const via = opts.via ?? 'draft'
  /*
   * 两条入口共用下面**全部**内容（重校验 → 规范化 → 机械定检 → 落库 → git），
   * 差别只有"候选怎么定位"与"库名从哪来"：
   *   · `draft`：`skills-draft/<目录名>/`，库名 = 目录名（D324/D236，一字不改）；
   *   · `scan` ：工作目录里任意路径，库名 = frontmatter 的 `name`（D492）。
   */
  const candidate =
    via === 'scan'
      ? await (async () => {
          const relPath = (opts.path ?? '').trim()
          if (relPath === '') throw new Error('需要 path（相对工作目录的技能目录）')
          // ★ 安全边界复用 `workdir-files.ts` 那一份（拒绝 `..`、绝对路径出界、软链逃逸）
          await resolveWorkFilePath(opts.workDir, relPath)
          return readSkillCandidateAtPath(opts.workDir, relPath)
        })()
      : await readSkillCandidate(opts.workDir, assertSafeDir(opts.dir ?? ''))
  const errors = candidate.problems.filter((p) => p.level === 'error')
  if (errors.length > 0) return { ok: false, reason: 'invalid', candidate }

  const absDir = candidate.absDir
  const tree = await readSkillDraftTree(absDir, via)

  /*
   * 校验与规范化走安装那条路同一关（`resolvePayloadEntry`）：它管"SKILL.md 非空、
   * 路径不许跑出技能目录、文件数/总量限额"。失败照原样往回说，不吞。
   * ⚠️ 正文给的是 `tree.body`；支持文件里**不能再放一份 SKILL.md**（那是重复）。
   */
  let validated
  try {
    validated = resolvePayloadEntry({
      name: candidate.name,
      body: tree.body,
      files: tree.files,
      sourceRef: `mine:${candidate.name}`,
    })
  } catch (err) {
    return { ok: false, reason: 'failed', message: err instanceof Error ? err.message : String(err) }
  }

  // ── 机械定检（D151）：只拦 `fail`，`skipped` 是"没查"不算不通过 ──
  const atRoot: Record<string, string> = { 'SKILL.md': validated.body, ...validated.files }
  const report = await runSkillExecCheckOnFiles(atRoot, { scratchDir: opts.scratchDir })
  const blocking = execCheckFailures(report)
  if (blocking.length > 0) return { ok: false, reason: 'exec_check', items: blocking }

  const now = opts.now ?? Date.now()
  const existing = (await opts.store.listSkills(opts.workspaceId)).find(
    (s) => opts.existingId !== undefined && (s.id as string) === opts.existingId,
  )
  const skill: Skill = {
    id: (existing?.id ?? (opts.existingId as SkillId | undefined) ?? (ulid() as SkillId)) as SkillId,
    workspaceId: opts.workspaceId,
    name: validated.name,
    description:
      candidate.description !== ''
        ? candidate.description
        : (extractSkillMeta(validated.body).description ?? null),
    body: validated.body,
    ...(Object.keys(validated.files).length > 0 ? { files: validated.files } : {}),
    verdictSchemaVersion: 1,
    // ★ 来源是"使用者自己的"（D80）：落 skills-mine 根、进 git，界面显示「我的」
    source: 'mine',
    sourceRef: `mine:${validated.name}`,
    version: null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  try {
    await opts.store.insertSkill(skill)
  } catch (err) {
    return { ok: false, reason: 'failed', message: err instanceof Error ? err.message : String(err) }
  }

  // ── git 版本管理（可用性开关：没有 git = 版本管理关闭，技能照常入库）──
  let versioning: { enabled: boolean; note?: string } = { enabled: false }
  const ensure = await ensureMineRepo(opts.skillsMineRoot, opts.gitPath)
  if (!ensure.ok) {
    versioning = { enabled: false, note: `版本管理未启用：${ensure.reason}` }
  } else {
    const committed = await commitMine(
      opts.skillsMineRoot,
      `${existing === undefined ? 'skill' : 'skill 更新'} ${skill.name}（聊天里生成）`,
      opts.gitPath,
    )
    versioning = committed.ok
      ? { enabled: true }
      : { enabled: false, note: `git 提交失败（已降级）：${committed.reason}` }
  }

  return {
    ok: true,
    skill,
    checkNote: `定检 ${report.items.filter((i) => i.status === 'ok').length} 项通过`,
    versioning,
  }
}
