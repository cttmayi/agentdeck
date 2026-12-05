import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Skill } from '@agentdeck/protocol'

/**
 * 「本地技能目录」：把**别的 AI 工具**那儿的 skill 找出来，供技能页的
 * 「从本地安装」页签**逐条安装**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是"找出来 → 显式安装"，而不是"指着磁盘自动同步"
 * ══════════════════════════════════════════════════════════════════
 *
 * `Agent.skillIds` 存的是**技能库里的 id**，写入口会校验"这个 id 真的存在"，
 * 注入时也是从库里取正文写进工作目录。所以"能被智能体选中"只有两条路：
 *
 *   ① 把这些 skill **装进技能库**（复用现成的挂载 / 注入 / 求解链路）；
 *   ② 让 `skillIds` 同时能指磁盘路径（要动协议、写入口校验、注入三处，
 *      而且 `skillIds` 会变成"两种 id 混在一起"，谁也说不清哪个是哪个）。
 *
 * 选 ①。**2026-10 起**，① 走的是**显式安装**：本模块只负责**扫目录、把找到的
 * 技能列出来**，装不装由使用者在「从本地安装」页签里一条条点。
 *
 * ⚠️ 这里曾经是"自动对账读入"（`reconcileLocalSkillDirs`）：勾一个目录，
 *   每次读技能列表都把里面的技能自动读进库、并让库跟着磁盘走。撤掉的代价是
 *   "源目录改了不会自动生效"——换来的是**模型统一**：装进来的技能正文一律落在
 *   `~/.agentdeck/skills/<name>/`（磁盘为准），和其它来源**一模一样**，不再有
 *   "内容藏在记录里"的特例（那正是 `FileStore` 一度要开 `externalContentPrefixes`
 *   口子的原因）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 两条硬规矩
 * ══════════════════════════════════════════════════════════════════
 *
 * 1. **只认 `<某目录>/SKILL.md` 这个形状**（含一层分组目录，见下）。没有
 *    SKILL.md 的目录**不是技能**——这是全项目同一条规矩（`skill-source.ts`），
 *    这里不另立一套；
 * 2. **扫描一律只读**：这里不写库、不落盘。装是 `POST /api/skills/install`
 *    那条路的事（它复用 `resolveLocalPath`，所以"是不是一个技能"只有一处判据）。
 *
 * ★ D426（使用者："技能列表可以看到 ~/.agents/skills 下的 skill，智能体选中之后自动
 *   复制到 .agentdeck 目录中（这样可以防止被删除）"）：规矩没变，变的是**入口**——
 *   这些技能现在直接列在技能页主列表下方（不再有单独的「从本地安装」页签），
 *   而且**同名合成一条、装"最近改过的那一份"**（见 `ScannedSkillDir.updatedAt`）。
 *   仍然是"点一下才装"：智能体那边勾上一条磁盘技能时，界面先装再存（一次保存 = 一次收编）。
 */

/**
 * 认领标记：记录 `sourceRef` 以此开头时，说明它是从本地技能目录装进来的。
 *
 * ⚠️ 2026-11（D266）：值记的是**那个技能自己的目录**（`localdir:<…>/technical-writing-style`），
 *   不是扫描的那一级根目录——只记根目录时界面上"来源"只能显示到目录、看不出是哪一条。
 *   老记录里仍是根目录：界面按"不以技能名结尾就补 `/<名字>`"兜一下（扁平布局准确，
 *   `~/.codex/skills/.system/<名字>` 那种补不出分组目录——装的时候没记 `rel`）。
 */
export const LOCAL_DIR_SOURCE_PREFIX = 'localdir:'

/** 扫描时跳过的目录名（版本库 / 依赖目录，不是技能内容）。 */
const SKIP_DIRS = new Set(['.git', 'node_modules', '.github', '__pycache__', '.venv', 'venv'])

/**
 * 一个目录往下找几层。
 *
 * ⚠️ 这一层是**必须的**，不是保险：`~/.codex/skills` 底下不是
 * `<name>/SKILL.md`，而是 `.system/<name>/SKILL.md`（实测）。claude 与 cursor
 * 是扁平的 `<name>/SKILL.md`。所以按"往下找 SKILL.md、用**它所在目录**的名字
 * 当 name"来做，两种形状一起认。
 *
 * 再深就不认了：技能目录里也能有子目录（`references/`、`scripts/`），
 * 无限往下找会把技能**内部**的文件当成一个技能。
 */
const MAX_DEPTH = 2

/** 一次最多认几个技能——防一个塞满东西的目录把界面拖死。 */
const MAX_SKILLS = 200

/**
 * 内置候选目录：这台机器上"别的 AI 工具把 skill 放哪儿"。
 *
 * ★ 这里只给**路径与 id**，中文名/英文名在界面词表里（`skills.dirsTool*`）——
 *   daemon 的字符串是不翻译的，把界面文案放在这里等于让它只有一种语言。
 *
 * ⚠️ 这份表是**用户级**目录（`~/.claude/skills` 这种）。运行时表里那个
 *   `.claude/skills` 是**工作目录级**的，是平台自己往里注入技能的地方——
 *   把那个当来源扫，会把我们刚写下去的东西又当成"使用者的技能"列一遍。
 */
export interface LocalSkillDirCandidate {
  /** 稳定 id（界面据此取显示名）。 */
  id: string
  /** 展开 `~` 之后的绝对路径。 */
  path: string
}

export function localSkillDirCandidates(home: string = homedir()): LocalSkillDirCandidate[] {
  return [
    { id: 'claude', path: join(home, '.claude', 'skills') },
    { id: 'codex', path: join(home, '.codex', 'skills') },
    /*
     * ⚠️ ★ D426（使用者定："现在支持这 3 个目录（.claude / .codex / .agents）"）：
     *   这里原有一行 `{ id: 'cursor', path: ~/.cursor/skills }`，**整条删掉**。
     *   删的是"扫它、列它"这件事，不是能力：`.cursor/skills` 里那两份（实测
     *   `browser-use` 已在库里、`research` 本来就被跳过）在库里/在别处都还在。
     *   将来要恢复，把下面这一行加回来即可（其余代码不用动——候选表就是唯一出处）：
     *     { id: 'cursor', path: join(home, '.cursor', 'skills') },
     */
    { id: 'agents', path: join(home, '.agents', 'skills') },
  ]
}

/** 一个目录里找到的东西。 */
export interface ScannedSkillDir {
  /** 技能目录的绝对路径。 */
  dir: string
  /** 目录名（`resolveLocalPath` 会据此派生 name，这里只用于报告）。 */
  name: string
  /** 相对被扫描的那个根目录的路径（`.system/skill-creator` 这种）。 */
  rel: string
  /** 往下第几层（0 = 根目录的直接子目录）。 */
  depth: number
  /**
   * ★ D426：这一份**最近被改动的时间**（毫秒），`SKILL.md` 的 mtime（读不到就退到
   * 技能目录本身的 mtime，再读不到就是 0）。
   *
   * 为什么要它：同一个名字可能在两个目录里各有一份（实测
   * `reverse-engineer-anything` 在 `~/.agents/skills` 与 `~/.claude/skills`），
   * 而界面把同名合成一行、**装"最近改过的那一份"**（使用者定）。判据必须在扫描时
   * 就摆在手里，不能等界面再 stat 一遍——那是第二处规则。
   */
  updatedAt: number
}

/**
 * "看到却没当成技能"的**种类**（D433）。
 *
 *   · `symlink`：符号链接，不跟（可能指到技能目录外面，也可能成环）；
 *   · `repo-dir`：`.git` / `node_modules` 这类不属于技能内容的目录；
 *   · `not-skill`：这一层没有 `SKILL.md`，所以它不是技能；
 *   · `unreadable`：目录读不了（权限或别的原因）——这一种**必须**让使用者看见。
 *
 * 界面按它筛（`symlink` 不显示），不按 `reason` 的中文文案。
 */
export type SkipKind = 'symlink' | 'repo-dir' | 'not-skill' | 'unreadable'

export interface ScanResult {
  /** 找到的技能目录。 */
  found: ScannedSkillDir[]
  /**
   * 看到但**没当成技能**的目录：没有 SKILL.md，或者太深。
   *
   * ★ 必须如实报出来。使用者打开技能页那一段时，那里有一个 `baoyu-markdown-to-html/`
   *   空目录（实测）——不说的话，他会以为"目录里明明有，怎么少了一个"，然后去
   *   查是不是权限问题。
   *
   * ★★ D433（使用者："如下这样的错误不需要显示 / 跳过：baoyu-markdown-to-html（符号链接，
   *   未跟随）"）：每条都带 **`kind`**。为什么要有这个字段：界面现在**不显示**符号链接那一种
   *   （"我不跟链接"是我们自己的规矩，不是使用者的目录有问题——把它当"跳过"报出去只会让
   *   人去查权限）。界面要能按**种类**筛，而不是按 `reason` 的中文去匹字符串：文案一改，
   *   匹配就静默失效（这类"靠文案做逻辑"的坑这个仓库踩过不止一次）。
   *   ⚠️ **数据照旧上报**（`kind` 只是多一列）：CLI / MCP / 以后的界面想说实话时，信息还在。
   */
  skipped: Array<{ rel: string; reason: string; kind: SkipKind }>
  /**
   * 根目录**不存在**（`ENOENT`）。
   *
   * ★★ D434（使用者："觉得如果没有 ~/.agents/skills 也会有错误提示，是这样的吗"）：
   *   **不存在不是错误**。候选目录是我们内置的三处（`.claude` / `.codex` / `.agents`，
   *   D426），一台机器上只有其中一两处才是常态——只用 Claude 的机器没有 `.codex/skills`，
   *   不用 AGENTS 约定的机器没有 `.agents/skills`。把它当成"读不了"报出去，界面上就会
   *   连着弹几条警告，而且**连个能关掉的开关都没有**（开关只给存在的目录画）——唯一的
   *   "解法"是让使用者去 `mkdir` 一个空目录，这显然不是设计。
   *   所以：不存在 ⇒ 静默（`missing = true`、`error = null`）；真读不了才报错。
   */
  missing: boolean
  /**
   * 根目录**在**、但读不了（权限之类），或者那个路径**不是目录**。null = 读到了。
   * ⚠️ 与 `missing` 是两件事：一个"这台机器本来就没有"，一个"有但进不去"。
   */
  error: string | null
}

/**
 * 一份技能"最近改过"的时间：**优先 `SKILL.md`**，读不到退到技能目录本身，再读不到就 0。
 *
 * 为什么不直接用技能目录的 mtime：目录的 mtime 只在**增删条目**时变——改正文不动它。
 * 而"最近修改的那一份"要回答的是"哪份内容更新"，只有 `SKILL.md` 说得准。
 */
async function mtimeOf(dir: string): Promise<number> {
  try {
    return (await stat(join(dir, 'SKILL.md'))).mtimeMs
  } catch {
    try {
      return (await stat(dir)).mtimeMs
    } catch {
      return 0
    }
  }
}

/**
 * 扫一个根目录，找出里面所有的技能目录。
 *
 * 只读目录结构，不读文件内容——内容交给 `resolveLocalPath`（那一关有大小、
 * 二进制、符号链接的规矩，不该在这里再写一遍）。
 */
export async function scanSkillDir(root: string, maxDepth = MAX_DEPTH): Promise<ScanResult> {
  const found: ScannedSkillDir[] = []
  const skipped: ScanResult['skipped'] = []

  try {
    const info = await stat(root)
    if (!info.isDirectory()) return { found, skipped, missing: false, error: `不是目录：${root}` }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code ?? null
    // ★ D434：`ENOENT` = 这个目录压根没有（正常情况，静默）；其余（EACCES / EPERM…）
    //   才是"有但进不去"，必须说，而且把 errno 带上——只说"读不了"没法查。
    if (code === 'ENOENT') return { found, skipped, missing: true, error: null }
    return { found, skipped, missing: false, error: `目录读不了（${code ?? '未知原因'}）：${root}` }
  }

  /**
   * `depth` = 相对根目录**往下第几层**（根目录的直接子目录是第 1 层）。
   *
   * ⚠️ 这个"第几层"的定义决定 `.system/<name>` 认不认得出——根目录是 0 层，
   *    `.system` 是 1 层，`.system/skill-creator` 是 2 层。所以上限必须是
   *    "能走到第 2 层"，写成 `depth + 1 >= maxDepth` 那种写法会把它切掉
   *    （本模块的第一版就是这么错的，测试当场抓住）。
   */
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      skipped.push({ rel: rel === '' ? '.' : rel, reason: '目录读不了（权限？）', kind: 'unreadable' })
      return
    }

    // 先看这一层有没有 SKILL.md——**有就是技能，不再往下找**（技能内部的
    // `references/`、`scripts/` 里再出现 SKILL.md 也不该被当成第二个技能）
    const hasSkillMd = entries.some((e) => e.isFile() && e.name === 'SKILL.md')
    if (hasSkillMd && depth >= 1) {
      found.push({
        dir,
        name: rel.split('/').pop() ?? rel,
        rel,
        depth,
        updatedAt: await mtimeOf(dir),
      })
      return
    }

    if (depth >= maxDepth) return

    for (const entry of entries) {
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      // ★ 符号链接一律不跟随（与 `skill-source.ts` 同一条规矩：既可能指到技能
      //   目录外面，也可能成环）——但**必须说出来**。
      //
      //   实测 `~/.claude/skills` 里就有一个 `baoyu-markdown-to-html` 是指向
      //   `~/.agents/skills/…` 的符号链接。静默跳过的话，界面上写"里面 1 个
      //   skill"而使用者的 Finder 里明明看着两个——他会去查权限、查扫描是不是
      //   坏了，而真正的原因（"那是个链接，我没跟"）一个字都没说。
      //
      //   ⚠️ `isSymbolicLink()` 必须**排在 `isDirectory()` 前面**：`readdir` 给的
      //      dirent 对"指向目录的链接"是 `isDirectory() === false`，所以原来那句
      //      `if (!entry.isDirectory()) continue` 会先把链接吃掉，后面那句
      //      `isSymbolicLink()` 是**永远到不了的死代码**。
      if (entry.isSymbolicLink()) {
        // ★ D433：这一条**界面上不显示**（使用者："如下这样的错误不需要显示"）——
        //   为了让人看得懂代码，`kind` 写在这里、筛的地方在界面那边。
        skipped.push({ rel: childRel, reason: '符号链接，未跟随', kind: 'symlink' })
        continue
      }
      if (!entry.isDirectory()) continue
      if (SKIP_DIRS.has(entry.name)) {
        skipped.push({ rel: childRel, reason: '版本库/依赖目录，不属于技能内容', kind: 'repo-dir' })
        continue
      }
      const before = found.length
      await walk(join(dir, entry.name), childRel, depth + 1)
      // ★ 根目录的**直接子目录**里一个技能都没找到 ⇒ 如实说出来。
      //
      //   使用者扫 `~/.claude/skills`，那儿有一个空目录
      //   `baoyu-markdown-to-html/`（实测）——不说的话他会以为"这里明明有，
      //   怎么少了一个"，然后去查权限、查是不是扫描坏了。`found` 没长就说明这棵
      //   子树里没有技能目录，不需要再单独判"有没有 SKILL.md"。
      //
      //   只报**第 1 层**：更深的目录里没技能是常态（`references/`、`scripts/`），
      //   全报出来会把真正要看的那几条淹掉。
      if (depth === 0 && found.length === before) {
        skipped.push({ rel: childRel, reason: '这里没有 SKILL.md，所以它不是技能', kind: 'not-skill' })
      }
    }
  }

  await walk(root, '', 0)
  found.sort((a, b) => a.rel.localeCompare(b.rel))
  return { found: found.slice(0, MAX_SKILLS), skipped, missing: false, error: null }
}

/** 一条记录的来源目录（`localdir:<path>`）；不是这么来的就返回 null。 */
export function sourceDirOf(skill: Skill): string | null {
  const ref = skill.sourceRef ?? ''
  return ref.startsWith(LOCAL_DIR_SOURCE_PREFIX) ? ref.slice(LOCAL_DIR_SOURCE_PREFIX.length) : null
}

/**
 * ══════════════════════════════════════════════════════════════════
 * `GET /api/skills/local-dirs` 的回应形状（D426 之后）
 * ══════════════════════════════════════════════════════════════════
 *
 * 为什么要改形状（不是"顺手重构"）：D426 之前这份数据是**按目录分组**给页签用的
 * （`dirs[].skills[]`）；现在它是主列表下方的一段，而且**同名要合成一条、
 * 跨目录比较"哪份最近改过"**——跨目录的东西装在"某个目录"的格子里根本放不下
 * （首选那份在 A、次选在 B，分组视图只能把它归给一个目录，另一个就得藏起来）。
 * 所以改成：目录元数据一张平表 + 技能一张平表 + 跳过清单一张平表，三者的关系靠
 * `dir` / `sourceRef` 字段对上。
 */
export interface LocalSkillScanDirState {
  /** 稳定 id（`claude` / `codex` / `agents`），显示名在界面词表里。 */
  id: string
  /** 绝对路径。 */
  path: string
  /**
   * 这个目录**现在显示不显示**（`Workspace.visibleSkillDirs`；空 = 全显示）。
   *
   * ★ 开关本该跟"显示"一起给：界面要能画出三个勾选框，而"看不见的目录"仍然要
   *   出现在这张表里（否则关掉之后连开关本身都消失了，就再也打不开了）。
   */
  visible: boolean
  /** 这个目录现在存在吗（不存在 = 那个工具没装，或没建过技能目录）。 */
  exists: boolean
  /** 目录本身读不了的原因（不存在 / 没权限）；`null` = 读到了。 */
  error: string | null
}

/** 别处还有同名一份（进不了"首选"，但界面要能说清"另有 N 个目录里也有"）。 */
export interface LocalSkillScanAlsoIn {
  dir: string
  rel: string
  sourceRef: string
  updatedAt: number
}

/** 本机某个目录里发现的一个技能（同名已合成一条）。 */
export interface LocalSkillScanEntry {
  /** 装到库里时的 name（走与安装同一条解析规则得出）。 */
  name: string
  /** `SKILL.md` frontmatter 里的用途说明。 */
  description: string | null
  /** **首选**那一份的目录 = 最近改过的那个（装的时候就是它）。 */
  dir: string
  /** 首选那一份在根目录里的相对路径（`.system/skill-creator` 这种）。 */
  rel: string
  /** 装的时候原样传回：`localdir:<dir>`。 */
  sourceRef: string
  /** 首选那一份的 `SKILL.md` mtime（毫秒）。 */
  updatedAt: number
  /** 别的目录里也有同名——按 `updatedAt` 从新到旧。 */
  alsoIn: LocalSkillScanAlsoIn[]
}

export interface LocalSkillScanPayload {
  /**
   * **所有**候选目录（可见的与不可见的都在，界面靠 `visible` 画开关）。
   * ⚠️ 不存在的候选也在（`exists: false`）：界面靠它决定**不画开关、也不弹警告**（D434）。
   */
  dirs: LocalSkillScanDirState[]
  /**
   * 可装的那些。
   *
   * ⚠️ **库里已有同名的条目不会出现在这里**——D426 使用者定："如果 agentdeck 下有同名，
   *   就不用显示其他目录下的内容了"。所以界面上这一段只可能是"库里还没有的技能"，
   *   装完那一条就整条消失（不需要"已安装/禁用"那种半状态）。
   */
  skills: LocalSkillScanEntry[]
  /** 看到但没当成技能的东西（带上是哪个目录；`kind` 见 `SkipKind`，界面按它筛）。 */
  skipped: Array<{ dir: string; rel: string; reason: string; kind: SkipKind }>
}

