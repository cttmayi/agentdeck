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
 *
 * ★★ 基础预检通过后，传入 `scratchDir` 的调用还会跑与入库同一份**机械定检**：脚本语法、
 * 引用文件是否存在等确定性问题不再等到点「收进技能库」才第一次出现，而是直接放进
 * `execFailures`，由候选卡片当成阻断项显示出来。
 */

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isValidSkillName } from '@agentdeck/skill-source'
import { resolveWorkFilePath } from './workdir-files.ts'
import { scanSkillDirs, type SkillScanLimit } from './skill-scan.ts'
import { SKILL_DRAFT_DIR } from './skill-maker.ts'
// ★★ D329：读树 / 拆 frontmatter / 名字规则都收进共用的一份（与沉淀那边的产物预检同一份）
import { checkSkillMd, readSkillDirTree } from './skill-draft.ts'
import {
  execCheckFailures,
  runSkillExecCheckOnFiles,
  type ExecCheckItem,
} from './skill-exec-check.ts'

/** 一条问题：`error` 挡住入库，`warn` 只提示。 */
export interface SkillCandidateProblem {
  level: 'error' | 'warn'
  message: string
}

/** 候选的两种来源（D492）。**语义不同是有意的**，别合并。 */
export type SkillCandidateMode =
  /** `skills-draft/<目录名>/`：**生成者按我们的约定写**——名字取目录名，只有生成者能收。 */
  | 'draft'
  /** 扫描出来的任意目录：**使用者在自己的目录里发现技能**——名字取 frontmatter，谁都能收。 */
  | 'scan'

/** 预检结果（也直接进对话详情给界面用）。 */
export interface SkillCandidate {
  /** 子目录名（`draft` 模式入库时原样传回；`scan` 模式下等于相对路径的末段，仅供显示）。 */
  dir: string
  /**
   * 相对工作目录的路径（`scan` 模式用来定位；`draft` 模式是 `skills-draft/<dir>`）。
   * D492：扫描可能在不同目录里找到**同名**技能，光靠名字分不清。
   */
  path: string
  /**
   * 技能名（= 入库目录名）。`draft` 模式取**目录名**（D236）；`scan` 模式取
   * **frontmatter 的 `name`**（D492：第三方不知道我们的目录约定，而 frontmatter 是它
   * 一定会写的东西）。
   */
  name: string
  /** frontmatter 的 `description`（"这技能干什么"；缺省空串）。 */
  description: string
  /** 正文行数（卡片上"这有多长"用）。 */
  bodyLines: number
  /** 除 `SKILL.md` 之外的支持文件（相对路径；界面靠它说"还带了什么"）。 */
  files: string[]
  problems: SkillCandidateProblem[]
  /** 机械定检里会拦住入库的项；没有传 `scratchDir` 时为空。 */
  execFailures: ExecCheckItem[]
  /** 绝对路径（"打开目录"用；不含它界面就没法把文件夹递给操作系统）。 */
  absDir: string
  /**
   * `scan` 模式：**读到了但按规则不入库**的东西（`evals/`、`benchmark/` 这类）。
   * `draft` 模式恒为空——生成者写的东西我们全收（那是既有行为，不改）。
   */
  excluded: string[]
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

export interface SkillCandidateReadOptions {
  /** 机械定检的临时目录；传入后，预检就与入库走同一道闸。 */
  scratchDir?: string
}

/** 支持文件最多扫这么多层（生成者写的目录不该更深；防一条坏候选把磁盘走穿）。 */
/** 单个支持文件的字节上限（与 `skill-source` 的 `MAX_SUPPORT_FILE_BYTES` 同一量级）。 */
const MAX_SUPPORT_BYTES = 512 * 1024

/** 一次最多并发查几条候选：有界，不让脚本解析器把扫描拖成串行或瞬间打满机器。 */
const CANDIDATE_CHECK_CONCURRENCY = 4

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = []
  let cursor = 0
  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      const item = items[index]
      if (item === undefined) return
      results[index] = await mapper(item)
    }
  }
  const workerCount = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}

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
export async function readSkillDraftTree(
  absDir: string,
  mode: SkillCandidateMode = 'draft',
): Promise<SkillDraftTree> {
  const tree = await readSkillDirTree(absDir, {
    /*
     * ★★ D511（使用者："我觉得不需要这个深度的限制"）：**不再按层数截断**。
     *   原来这里传 `maxDepth: 4`，于是 `statechart` 的 `scripts/test/`（443 个语料、
     *   4.1 MB）整片丢掉，卡片上刷 34 行"目录层数太深，没往下读"。
     *   技能的目录深浅是作者自己的事；只留一个总量安全阀（`MAX_SUPPORT_FILES`）。
     */
    maxFileBytes: MAX_SUPPORT_BYTES,
    /*
     * ★★ D492：扫描路里 `evals/`、`benchmark/` 这类**整棵跳过**（连读都不读）。
     *   它们是"评测机制"的产物，而我们这套平台没有那套机制——当支持文件收进去只会让
     *   每一次注入都多背一份几千行的 json。跳过之后它们会落进 `skipped`，
     *   由候选卡片如实说"这些没有入库"。
     *   ⚠️ `draft` 模式**不跳**：生成者写什么就收什么（既有行为，不改）。
     */
    ...(mode === 'scan'
      ? { skipDir: (name: string): boolean => /^(evals?|benchmarks?)$/i.test(name) }
      : {}),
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
/**
 * 读一个候选并校验它（**两个来源共用这一份**，轻重按 `mode` 分）。
 *
 * ⚠️ D492：`draft` 与 `scan` 的判定**故意不同**（见 `SkillCandidateMode`），但读器、
 * 拆分、限额、返回形状全部共用——两条路各写一份的话，某天两边就会对"什么算坏"分叉。
 */
async function readSkillCandidateCore(
  workDir: string,
  relPath: string,
  mode: SkillCandidateMode,
  opts: SkillCandidateReadOptions,
): Promise<SkillCandidate> {
  const absDir = join(workDir, relPath)
  const problems: SkillCandidateProblem[] = []
  const dir = relPath.split('/').pop() ?? relPath
  /*
   * 名字从哪来，是两条路最本质的区别：
   *   · `draft`：**目录名**（D236；生成者按约定建目录）；
   *   · `scan` ：**frontmatter 的 `name`**（D492；第三方不知道我们的目录约定）。
   */
  const name = mode === 'draft' ? dir : ''
  const tree = await readSkillDraftTree(absDir, mode)
  /*
   * ★★ D329：`checkSkillMd` 给出"哪里不对"的清单，**轻重在这里定**——这一族只认两条
   * 基础硬错（没有正文 / 目录名不合规）；frontmatter 缺 description 由机械定检拦，
   * 没有启用机械定检时才退成提示👇。
   * 为什么与沉淀那边不同：那边是"要发布入库"的产物，这边是预检，且**技能名以目录名为准**
   * （D236 注入侧会改写 frontmatter），所以 frontmatter 缺 name 不影响能不能收。
   */
  const { parsed: meta } = checkSkillMd(tree.body)
  const files = Object.keys(tree.files)
  /** 最终库名：`draft` 取目录名、`scan` 取 frontmatter（miss 时留空，下面报 error）。 */
  const skillName = mode === 'draft' ? name : meta.name

  if (tree.body.trim() === '') {
    problems.push({ level: 'error', message: '缺 `SKILL.md` 的正文（没有正文的技能装进去也不生效）' })
  }
  if (mode === 'scan' && meta.name === '') {
    problems.push({
      level: 'error',
      message:
        'SKILL.md 的 frontmatter 没写 name → 扫描这条路**以 frontmatter 的 name 作为技能库里的名字**，' +
        '缺了它就没有名字可入库（目录名叫什么都行，不看它）',
    })
  }
  if (skillName !== '' && !isValidSkillName(skillName)) {
    problems.push({
      level: 'error',
      message:
        `技能名「${skillName}」不合规：只能是小写字母、数字与连字符，并以字母或数字开头（最长 63 字符）。` +
        (mode === 'draft'
          ? '它同时是技能库里的目录名。'
          : '它来自 SKILL.md 的 frontmatter name，而它同时是技能库里的目录名。'),
    })
  }
  if (mode === 'draft' && meta.name !== '' && meta.name !== name) {
    problems.push({
      level: 'warn',
      message: `SKILL.md 里写的 name 是「${meta.name}」，与目录名「${name}」不一致（入库以目录名为准）`,
    })
  }
  for (const [rel, why] of Object.entries(tree.skipped)) {
    problems.push({ level: 'warn', message: `${rel} 没带上（${why}）` })
  }

  /*
   * 基础硬错已经会让入库停在 invalid；此时不重复跑机械定检（入库本身也不会跑到那一步）。
   * 基础检查通过时，预检和入库共用同一份机械定检，缺引用、脚本语法错等问题直接出现在卡片上。
   * 没写 description 在机械定检里是 fail，因此只在定检没跑时保留原来的 warn，避免同一问题
   * 同时显示为“提示”和“阻断”。
  */
  const scratchDir = opts.scratchDir
  const hasBlockingProblem = problems.some((problem) => problem.level === 'error')
  const shouldRunExecCheck = scratchDir !== undefined && !hasBlockingProblem
  if (meta.description === '' && !shouldRunExecCheck) {
    problems.push({
      level: 'warn',
      message: 'SKILL.md 的 frontmatter 没写 description——模型挑技能靠这句话，缺了它就靠猜',
    })
  }

  let execFailures: ExecCheckItem[] = []
  if (shouldRunExecCheck) {
    try {
      const report = await runSkillExecCheckOnFiles(
        { 'SKILL.md': tree.body, ...tree.files },
        { scratchDir },
      )
      execFailures = execCheckFailures(report)
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      problems.push({
        level: 'warn',
        message: `机械定检没跑成（${reason}）——这次没有完整检查，入库前还会再查一遍`,
      })
      if (meta.description === '') {
        problems.push({
          level: 'warn',
          message: 'SKILL.md 的 frontmatter 没写 description——模型挑技能靠这句话，缺了它就靠猜',
        })
      }
    }
  }

  return {
    dir,
    path: relPath.split('\\').join('/'),
    name: skillName,
    description: meta.description,
    bodyLines: tree.body === '' ? 0 : tree.body.split(/\r?\n/).length,
    files,
    problems,
    execFailures,
    absDir,
    // `scan` 模式里被规则挡下的那些（`evals/` 之类）；`draft` 模式恒为空
    /*
     * 被规则整棵跳过的那些（键是**目录名本身**，如 `evals`——`skipDir` 不让读器往里走，
     * 所以不会出现 `evals/evals.json` 这种键）。
     */
    excluded:
      mode === 'scan'
        ? Object.keys(tree.skipped).filter((rel) => /^(evals?|benchmarks?)(\/|$)/i.test(rel))
        : [],
  }
}

/** 老入口（`draft`）：`skills-draft/<目录名>/`，行为与 D324 逐字相同。 */
export async function readSkillCandidate(
  workDir: string,
  dir: string,
  opts: SkillCandidateReadOptions = {},
): Promise<SkillCandidate> {
  return readSkillCandidateCore(workDir, `${SKILL_DRAFT_DIR}/${dir}`, 'draft', opts)
}

/** 新入口（`scan`）：工作目录里**任意位置**的一个技能目录（D492）。 */
export async function readSkillCandidateAtPath(
  workDir: string,
  relPath: string,
  opts: SkillCandidateReadOptions = {},
): Promise<SkillCandidate> {
  return readSkillCandidateCore(workDir, relPath, 'scan', opts)
}

/**
 * 扫描工作目录并逐个预检（D492；人点「扫描当前目录」时走这条）。
 *
 * 扫描器本身在 `skill-scan.ts`（只管找"含 SKILL.md 的目录"），这里补两件事：
 *   ① 每条**重新解析并夹住**（复用 `resolveWorkFilePath`——拒绝 `..`、绝对路径出界、
 *      软链逃逸；安全边界只许有一份实现）；
 *   ② 逐条预检，坏一条不牵连别的（`readSkillCandidateCore` 不抛错）。
 */
export async function scanSkillCandidates(
  workDir: string,
  opts: SkillCandidateReadOptions = {},
): Promise<{
  candidates: SkillCandidate[]
  scanned: { dirs: number; hitLimit: SkillScanLimit }
}> {
  const scan = await scanSkillDirs(workDir)
  const candidates = await mapLimit(scan.paths, CANDIDATE_CHECK_CONCURRENCY, async (relPath) => {
    try {
      await resolveWorkFilePath(workDir, relPath)
    } catch (err) {
      // 扫描出来的路径本该都在工作目录内；这一条是留给"扫描期间目录被换掉/软链"的
      return {
        dir: relPath.split('/').pop() ?? relPath,
        path: relPath,
        name: '',
        description: '',
        bodyLines: 0,
        files: [],
        problems: [{ level: 'error', message: err instanceof Error ? err.message : String(err) }],
        execFailures: [],
        absDir: join(workDir, relPath),
        excluded: [],
      } satisfies SkillCandidate
    }
    return readSkillCandidateAtPath(workDir, relPath, opts)
  })
  return { candidates, scanned: scan }
}

/** 列出所有候选（按目录名排序，与界面上的顺序一致）。 */
export async function readSkillCandidates(
  workDir: string,
  opts: SkillCandidateReadOptions = {},
): Promise<SkillCandidate[]> {
  const dirs = await listSkillCandidateDirs(workDir)
  return mapLimit(dirs, CANDIDATE_CHECK_CONCURRENCY, (dir) => readSkillCandidate(workDir, dir, opts))
}
