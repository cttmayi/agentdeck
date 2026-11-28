/**
 * **候选技能**：读聊天工作目录里的 `skills-draft/<名字>/`，校验，给界面用（2026-11，D324）。
 *
 * 与 `workflow-candidate.ts` 同一套形状与纪律——那一条是被使用者的「仿照编排生成者」点名的
 * 参照物。逐条对齐：
 *
 *   · 产物是**目录**（存储同构），不是自定义草稿格式 ⇒ 入库不翻译；
 *   · 校验只做"确定错了才拦"：数不清的记 `warn` 放行，`warn` 也让入库通过；
 *   · 入库时**再算一遍**：界面这份是预检（每轮结束顺手跑），服务端在采纳那一步重新校验。
 *
 * 为什么"宁可少校验"：被判错的东西人是没法自己救的——一份写法怪但能用的技能被拦住，
 * 使用者的感受是"平台不让我用"。所以只有**确定**的错误才 `error`：
 *
 *   · 缺 `SKILL.md`（没有正文 ⇒ 装进去也不生效）；
 *   · 目录名不合 kebab-case（它同时是库里的目录名，装不进去）；
 *   · 正文是空的（同样等于没有技能）。
 *
 * 其余一律 `warn`：frontmatter 的 name 与目录名不一致（注入侧会改写成目录名，D236）、
 * 没有 description（模型挑技能的信号弱了）、有二进制文件（库只收文本，会跳过它）。
 */

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isValidSkillName } from '@agentdeck/skill-source'
import { SKILL_DRAFT_DIR } from './skill-maker.ts'
// ★★ D329：读树 / 拆 frontmatter / 名字规则都收进共用的一份（与沉淀那边的产物预检同一份）
import { checkSkillMd, readSkillDirTree } from './skill-draft.ts'

/** 一条问题：`error` 挡住入库，`warn` 只提示。 */
export interface SkillCandidateProblem {
  level: 'error' | 'warn'
  message: string
}

/** 预检结果（也直接进对话详情给界面用）。 */
export interface SkillCandidate {
  /** 子目录名（入库时原样传回）。 */
  dir: string
  /** 技能名（= 目录名；与协议 `Skill.name` 同一条规则）。 */
  name: string
  /** frontmatter 的 `description`（"这技能干什么"；缺省空串）。 */
  description: string
  /** 正文行数（卡片上"这有多长"用）。 */
  bodyLines: number
  /** 除 `SKILL.md` 之外的支持文件（相对路径；界面靠它说"还带了什么"）。 */
  files: string[]
  problems: SkillCandidateProblem[]
  /** 绝对路径（"打开目录"用；不含它界面就没法把文件夹递给操作系统）。 */
  absDir: string
}

/** 读出来的一棵树：正文单独给，其余是支持文件（都是文本）。 */
export interface SkillDraftTree {
  /** `SKILL.md` 的正文（读不到是空串）。 */
  body: string
  /** 支持文件：相对路径 → 文本。 */
  files: Record<string, string>
  /** 跳过的文件（二进制 / 读不了）：相对路径 → 原因。 */
  skipped: Record<string, string>
}

/** 支持文件最多扫这么多层（生成者写的目录不该更深；防一条坏候选把磁盘走穿）。 */
const MAX_DEPTH = 4
/** 单个支持文件的字节上限（与 `skill-source` 的 `MAX_SUPPORT_FILE_BYTES` 同一量级）。 */
const MAX_SUPPORT_BYTES = 512 * 1024

/** 一个候选 = 一个**目录**（`skills-draft/xxx.md` 那种散文件不算）。 */
export async function listSkillCandidateDirs(workDir: string): Promise<string[]> {
  const root = join(workDir, SKILL_DRAFT_DIR)
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return [] // 还没有生成产物 ≠ 出错
  }
  const out: string[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    try {
      if ((await stat(join(root, name))).isDirectory()) out.push(name)
    } catch {
      // 读不到就跳过（坏一条不牵连别的）
    }
  }
  out.sort((a, b) => a.localeCompare(b))
  return out
}

/**
 * 读一棵候选目录树（`SKILL.md` 是正文，其余是文本支持文件）。
 *
 * ★★ D329：读器本身在 `skill-draft.ts`（与沉淀的产物预检共用一份）；这里只做**这一族**
 * 关心的切分：正文单独给，支持文件是一张表，没带上的（二进制 / 太大 / 太深）带原因。
 * 限额也只有这一族要（候选是生成者随手写的，一条坏候选不该把磁盘走穿；沉淀那边不设限，
 * 因为它有 `validateArtifactFiles` 把"文件过大"报给人看）。
 */
export async function readSkillDraftTree(absDir: string): Promise<SkillDraftTree> {
  const tree = await readSkillDirTree(absDir, {
    maxDepth: MAX_DEPTH,
    maxFileBytes: MAX_SUPPORT_BYTES,
  })
  const files: Record<string, string> = {}
  for (const [rel, text] of Object.entries(tree.files)) {
    if (rel === 'SKILL.md') continue // 正文单独给（下面拆出来）
    files[rel] = text
  }
  return { body: tree.files['SKILL.md'] ?? '', files, skipped: tree.skipped }
}

/**
 * 读一个候选并校验它。
 *
 * 不抛错：读不到的东西一律变成 `problems` 里的一条 `error`（界面据此说清"哪里不对"）。
 */
export async function readSkillCandidate(workDir: string, dir: string): Promise<SkillCandidate> {
  const absDir = join(workDir, SKILL_DRAFT_DIR, dir)
  const problems: SkillCandidateProblem[] = []
  const name = dir
  const tree = await readSkillDraftTree(absDir)
  /*
   * ★★ D329：`checkSkillMd` 给出"哪里不对"的清单，**轻重在这里定**——这一族只认两条
   * 硬错（没有正文 / 目录名不合规），frontmatter 的 name 与 description 都只是提示👇。
   * 为什么与沉淀那边不同：那边是"要发布入库"的产物，这边是预检，且**技能名以目录名为准**
   * （D236 注入侧会改写 frontmatter），所以 frontmatter 缺 name 不影响能不能收。
   */
  const { parsed: meta } = checkSkillMd(tree.body)
  const files = Object.keys(tree.files)

  if (tree.body.trim() === '') {
    problems.push({ level: 'error', message: '缺 `SKILL.md` 的正文（没有正文的技能装进去也不生效）' })
  }
  if (!isValidSkillName(name)) {
    problems.push({
      level: 'error',
      message:
        `技能名「${name}」不合规：只能是小写字母、数字与连字符，并以字母或数字开头（最长 63 字符）。` +
        '它同时是技能库里的目录名。',
    })
  }
  if (meta.name !== '' && meta.name !== name) {
    problems.push({
      level: 'warn',
      message: `SKILL.md 里写的 name 是「${meta.name}」，与目录名「${name}」不一致（入库以目录名为准）`,
    })
  }
  if (meta.description === '') {
    problems.push({
      level: 'warn',
      message: 'SKILL.md 的 frontmatter 没写 description——模型挑技能靠这句话，缺了它就靠猜',
    })
  }
  for (const [rel, why] of Object.entries(tree.skipped)) {
    problems.push({ level: 'warn', message: `${rel} 没带上（${why}）` })
  }

  return {
    dir,
    name,
    description: meta.description,
    bodyLines: tree.body === '' ? 0 : tree.body.split(/\r?\n/).length,
    files,
    problems,
    absDir,
  }
}

/** 列出所有候选（按目录名排序，与界面上的顺序一致）。 */
export async function readSkillCandidates(workDir: string): Promise<SkillCandidate[]> {
  const dirs = await listSkillCandidateDirs(workDir)
  const out: SkillCandidate[] = []
  for (const dir of dirs) out.push(await readSkillCandidate(workDir, dir))
  return out
}
