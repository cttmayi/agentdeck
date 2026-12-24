import { open, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  DEFAULT_FILE_OPEN_POLICY,
  FILE_VIEWER_FULL_TEXT_MAX_BYTES,
  classifyFileOpen,
  defaultFileOpenPolicy,
  isProbablyUtf8Text,
  planFileOpen,
  type FileOpenPlan,
  type FileOpenPolicy,
} from '@agentdeck/protocol'
import { ATTACHMENTS_DIR } from './attachments.ts'
import { MATERIAL_DIR } from './material-seed.ts'
import {
  expandHomePathInput,
  isAbsolutePathInput,
  normalizeUserPathInput,
  resolvePathInput,
} from './path-input.ts'

/**
 * 文件浏览、FileViewer 读取与类型判断。
 *
 * ══════════════════════════════════════════════════════════════════
 * 读与写分开：目录浏览夹在工作目录内，FileViewer 读取不设目录边界
 * ══════════════════════════════════════════════════════════════════
 *
 * 目录树和技能校验仍然只能碰当前 scope：
 *
 *   · `resolveWorkFilePath()` 用 `resolve` + `realpath` 两次 containment；
 *   · 目录树、技能候选与技能采用仍走它，不能因为 FileViewer 放开读取就跟着放开。
 *
 * FileViewer 的读取按使用者决定（D544）允许本机任意路径：相对路径按工作目录解析，
 * 绝对路径与 `~` 由 daemon 解析，软链也允许跟随。**读取放开不等于写入放开**：
 * 写入只存在于 `/api/fs/:scope/file`，由 `fs-scope.ts` 重新按真实路径夹在 scope 内。
 * 前端不自行猜读写权限，只读 daemon 的 `open-plan.canWrite`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 第二个要紧的：发出去的 Content-Type 不能让它在本源里跑脚本
 * ══════════════════════════════════════════════════════════════════
 *
 * 这些文件可能是 agent 写的，也可能是本机其他路径上的文件，而页面由 daemon 托管
 * ⇒ 与 daemon 接口**同源**。
 * 一个 `.html`（或带脚本的 `.svg`）如果被当作 `text/html` 打开，里面的脚本就能
 * 拿到这个源，进而直接调 `/api/*`——那等于把"agent 写的文件"变成了一个能操作
 * 本机 daemon 的入口。
 *
 * 所以每个响应都带 `sandbox` 的 CSP（脚本一律不执行）与 `nosniff`。
 * 这样即使被当作文档打开，它也只是"一张静态图/一段静态文本"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 第三个要紧的（2026-10）：**音视频要流着发，而且要有 Range**
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者报的是「展示页面目前不支持视频文件显示」。查下来是两件事叠在一起：
 *
 *   1. 后缀表里**没有**任何 `video/*` / `audio/*` ⇒ 一个 `.mp4` 被回成
 *      `application/octet-stream` ⇒ 界面按"二进制"处理，给一屏十六进制；
 *   2. 这条路由**先把整份文件读进内存**（8MB 上限）再发 ⇒ 就算认出了类型，
 *      一段几十 MB 的视频会被"超过读取上限"挡掉，而且浏览器没法 seek。
 *
 * 所以音视频走另一条路：**不读进内存**，直接 `createReadStream` 流出去，
 * 并且认 `Range`（206 + `content-range`）。这不是优化，是**能不能播**的问题——
 * 没有 Range 就没有 seek，而"看一段视频却不能拖"等于没支持。
 *
 * ⚠️ 而且媒体响应**不带**那条 `sandbox` 的 CSP，理由写在 `MEDIA_FILE_HEADERS`
 *    上面（那条 CSP 是给"agent 写的**文档**"用的，媒体不是文档，而它会把浏览器
 *    在新标签页里为媒体合成的那张文档自己的 `media-src` 一起挡掉）。
 */

/** 单次列目录的上限——一个目录里塞几千个文件时别把页面拖垮。 */
export const MAX_ENTRIES = 500
/** 整份读入内存的上限；更大的文本只能走只读按行接口。 */
export const MAX_FILE_BYTES = FILE_VIEWER_FULL_TEXT_MAX_BYTES
/**
 * 音视频的上限——它们**不读进内存**（流着发），所以上限只防"离谱的大文件"，
 * 不防内存。8MB 那一档对视频毫无意义：一段 1080p 一分钟就有几十 MB。
 */
export const MAX_MEDIA_BYTES = DEFAULT_FILE_OPEN_POLICY.media.maxBytes

export interface WorkDirEntry {
  /** 相对工作目录的路径，POSIX 风格（`/` 分隔）。 */
  path: string
  /** 目录名/文件名（不含路径）——界面显示它，层级靠缩进。 */
  name: string
  kind: 'file' | 'dir'
  sizeBytes: number
  modifiedAt: number
  /**
   * 目录里还有没有东西——界面据此决定要不要画那个展开箭头。
   *
   * 不画"点了才知道是空"的箭头：那是一次白点的交互。
   */
  hasChildren: boolean
  /**
   * 是不是**平台注入**的东西（技能目录、CLI 的状态目录、上下文文件）。
   *
   * 界面据此弱化显示：它们是"这个任务在什么标准下跑的"，不是 agent 的产出。
   * 注意这里**不用一段文字去说明**——弱化 + 悬停提示就够，正文里少一行字。
   *
   * ★ 判据来自**该 run 的 runtime 描述表**，不是写死的 `.claude/`：
   *   换一个 CLI，注入物落在别的目录里（`.agent/skills`、`AGENT.md`…），
   *   写死的规则会把它们当成 agent 的产出显示出来。
   */
  managed: boolean
}

export interface WorkDirListing {
  workDir: string
  /** 这次列的是哪个子目录（相对工作目录；空串 = 顶层）。 */
  dir: string
  /** **直接子项**，不是整棵树。 */
  entries: WorkDirEntry[]
  /** 因为条数上限而没列全。 */
  truncated: boolean
  /**
   * 这个目录**存在吗**。
   *
   * ★ 与「存在但是空的」分开：聊天里对话刚建、第一轮还没跑，目录还没被建出来，
   *   而两种情况都是空列表。界面上那两句话给出的下一步完全不同（"再等等" vs
   *   "它确实没产出"），所以这个事实由服务端给，不让界面猜。
   */
  exists: boolean
}

/**
 * 平台会往工作目录里写哪些路径——**从描述表算**，不是写死。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么值得抽出来
 * ══════════════════════════════════════════════════════════════════
 *
 * 原来这里是 `isManaged()`：一个写死 `CLAUDE.md` 与 `.claude/**` 的函数。
 * 对 claude 正确，对任何别的 CLI 都是错的——而错的方式是**静默的**：
 * 界面会把平台注入物当成 agent 的产出显示，使用者据此判断"它做了什么"。
 *
 * 这三处正是描述表里已有的字段（技能投递目录、CLI 状态目录、上下文文件名），
 * 所以这里不需要新数据，只需要**别写死**。
 */
export interface ManagedPaths {
  /** 平台注入的目录（相对工作目录，不带尾部斜杠）。 */
  dirs: readonly string[]
  /** 平台注入的文件（相对工作目录）。 */
  files: readonly string[]
}

export function managedPathsFor(descriptor: {
  skills: { kind: 'directory'; dir: string } | { kind: 'none'; reason: string }
  stateDir?: string
}): ManagedPaths {
  const dirs: string[] = []
  if (descriptor.skills.kind === 'directory') dirs.push(descriptor.skills.dir)
  if (descriptor.stateDir) dirs.push(descriptor.stateDir)
  // 我们自己的上下文副本（每次 run 一份，见 D29）。
  // ⚠️ 它**不是** CLI 的项目记忆文件——名字是我们自己起的，CLI 不认识它。
  dirs.push(CONTEXT_DIR)
  /**
   * ★★ D374：**`attachments/` 与 `material/` 也是平台写的**，不是 agent 的产出。
   *
   * 这两个**不在**描述表里（不是某个 CLI 的约定，而是平台自己对每个 runtime 都这么做）：
   *   · `attachments/`（D337）：这一轮递进来的材料，平台复制 / 转换出来的；
   *   · `material/`（D255）：给生成者读的写法资料，平台从自带包里铺进去的。
   *
   * 之前它们没被算进来，于是文件栏把这两样当成"agent 做了什么"显示（使用者报的
   * 原话是"attachments/ 显示得像 agent 的产出"）——而它们恰恰是**不是**它写的
   * 那部分。素材收集（`collectSourceWorkdirFiles`）同样会用这份清单判断"哪些不是
   * agent 的东西"。
   */
  dirs.push(ATTACHMENTS_DIR, MATERIAL_DIR)
  return { dirs: [...new Set(dirs)], files: [] }
}

/** 我们自己放上下文副本的地方（相对工作目录）。 */
export const CONTEXT_DIR = '.agentdeck'

/**
 * 一条相对路径是不是**平台注入物**（技能目录、CLI 状态目录、上下文副本）。
 *
 * 导出出来是因为素材收集（`collectSourceWorkdirFiles`）也要用它：拷贝参考文件
 * 进素材目录时，平台注入物同样是"不是 agent 的东西"，不该跟着进素材。
 */
export function isManagedPath(relPath: string, managed: ManagedPaths): boolean {
  if (managed.files.includes(relPath)) return true
  return managed.dirs.some((dir) => relPath === dir || relPath.startsWith(`${dir}/`))
}

/**
 * 列**一个目录的直接子项**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么改成"一层一层列"而不是一次递归整棵树
 * ══════════════════════════════════════════════════════════════════
 *
 * 第一版递归整棵树（深度 4，最多 500 项）。实测的问题不是性能，是**读不了**：
 * 一个技能目录就能带出 `.claude/skills/algorithmic-art/templates/viewer.html`
 * 这种一长串路径，把真正的产出（`bubble-sort.js` 之类）淹掉十几行里。
 * 使用者的原话是"格式不好，建议还是默认第一级文件和目录，目录可以点击展开"。
 *
 * 所以：默认只给第一级；要往下看就点那个目录（`dir` 参数），一次一层。
 * 顺带把 `hasChildren` 算出来，让界面只在真有空子目录时才画箭头。
 */
export async function listWorkDir(
  workDir: string,
  dir = '',
  /**
   * 平台注入的路径——由调用方按**这个 run 的 runtime** 算好传进来
   * （`managedPathsFor`）。默认空：不确定的时候**不要**猜。
   */
  managed: ManagedPaths = { dirs: [], files: [] },
): Promise<WorkDirListing> {
  const root = await realpath(workDir).catch(() => resolve(workDir))
  const target = dir === '' ? root : await resolveWorkFilePath(workDir, dir)

  const info = await stat(target).catch(() => null)
  if (info === null) {
    // 顶层目录不存在（工作目录被清理掉了、或还没建）⇒ 给一个空列表而不是报错：
    // 界面那一栏显示"这个目录还是空的"，比弹一个错更贴合事实
    if (dir === '') return { workDir, dir, entries: [], truncated: false, exists: false }
    throw new UnsafePathError(`目录不存在：${dir}`)
  }
  if (!info.isDirectory()) throw new UnsafePathError(`不是一个目录：${dir}`)

  let items
  try {
    items = await readdir(target, { withFileTypes: true })
  } catch {
    // 读不了就当成空目录：列文件失败不该让整个视图报错
    // 目录在，只是读不了（权限等）——那是「存在但不是空的」这一档，不该说成
    // 「还不存在」（两者要采取的行动不一样）。
    return { workDir, dir, entries: [], truncated: false, exists: true }
  }

  const entries: WorkDirEntry[] = []
  let truncated = false

  for (const item of items) {
    if (entries.length >= MAX_ENTRIES) {
      truncated = true
      break
    }
    if (item.name === '.git') continue // 版本库内部结构只会淹掉真正的产出
    if (item.name === '.DS_Store') continue // macOS 的目录元数据，不是产出

    const full = join(target, item.name)
    const rel = dir === '' ? item.name : `${dir}/${item.name}`

    // 软链：不跟随（可能指到目录外面去，也可能成环），当成普通条目列出
    const statInfo = await stat(full).catch(() => null)
    if (!statInfo) continue

    const isDir = item.isDirectory() || (item.isSymbolicLink() && statInfo.isDirectory())
    let hasChildren = false
    if (isDir) {
      hasChildren = await readdir(full).then((kids) => kids.length > 0).catch(() => false)
    }

    entries.push({
      path: rel,
      name: item.name,
      kind: isDir ? 'dir' : 'file',
      sizeBytes: isDir ? 0 : statInfo.size,
      modifiedAt: statInfo.mtimeMs,
      hasChildren,
      managed: isManagedPath(rel, managed),
    })
  }

  // 目录在前、再按名字：找产出时先看结构
  entries.sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1,
  )
  return { workDir, dir, entries, truncated, exists: true }
}

/** 路径不安全时的原因——直接给使用者看。 */
export class UnsafePathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafePathError'
  }
}

/** candidate 是否等于 root 或位于 root 之下（按路径分隔符，不按字符串前缀猜）。 */
export function isPathWithinDirectory(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel))
}

/**
 * 把 `~` 展开成主目录。只认 `~` 与 `~/…` / `~\\…`；`~user` 是别的 Unix 账户，
 * 不在这里猜。返回 `null` 表示不是 home path。
 */
export function resolveHomePath(input: string, homeDir: string = homedir()): string | null {
  const expanded = expandHomePathInput(input, { homeDir })
  return expanded === null ? null : resolvePathInput(expanded)
}

/**
 * 把一条输入路径换算成绝对路径，不要求目标存在。FileViewer 读取与 scope 写入共用
 * 这一套解释规则，否则同一个 `~/x` 或 `../x` 会在两处指向不同位置。
 */
export async function resolveUserPath(
  workDir: string,
  input: string,
  homeDir: string = homedir(),
): Promise<string> {
  if (input === '') throw new UnsafePathError('缺少 path 参数')
  if (input.includes('\0')) throw new UnsafePathError('路径里有非法字符')
  const normalized = normalizeUserPathInput(input, { homeDir })
  if (isAbsolutePathInput(normalized)) return resolvePathInput(normalized)
  const root = await realpath(workDir).catch(() => resolve(workDir))
  return resolvePathInput(normalized, { base: root })
}

/**
 * FileViewer 的读取解析器：允许本机任意路径，包括工作目录外的绝对路径、`..` 与软链。
 * 它只保证路径可被 OS 解析；目录树与技能路径仍使用下面的 containment 版本。
 */
export async function resolveReadablePath(
  workDir: string,
  input: string,
  homeDir: string = homedir(),
): Promise<string> {
  const candidate = await resolveUserPath(workDir, input, homeDir)
  const real = await realpath(candidate).catch(() => null)
  if (real === null) throw new UnsafePathError(`文件不存在：${input}`)
  return real
}

/**
 * 把一个路径解析成**工作目录内**的真实绝对路径。
 *
 * 两道检查缺一不可（见文件头）：
 *   1. 拼接并 `resolve` 之后，必须在工作目录**之内**（按分隔符比前缀）；
 *   2. `realpath` 之后仍在之内——这一道才挡得住软链。
 *
 * 目录树与技能校验仍用这个函数；FileViewer 读取不走它，走 `resolveReadablePath()`。
 */
export async function resolveWorkFilePath(workDir: string, relPath: string): Promise<string> {
  if (relPath === '') throw new UnsafePathError('缺少 path 参数')
  if (relPath.includes('\0')) throw new UnsafePathError('路径里有非法字符')

  /*
   * ★★ D484（使用者："在 windows 上，模型输出了全路径而不是相对路径，这看起来会导致
   * 无法进入 FileViewer"）：**绝对路径也收**，但只有落在工作目录之内才收。
   *
   * 为什么改：Windows 上的 agent 常常直接写 `C:\Users\…\a.md`，而这条守卫原来
   * 一律拒绝绝对路径 ⇒ 点开 400/404。安全边界没有放宽——真正的两道闸一直是下面那两条
   * （`resolve` 后按 `sep` 比前缀 + `realpath` 后比一次），`isAbsolute` 只是一道
   * "早点拦住"的便利检查。
   * ⚠️ 保留判据本身的意义：`isAbsolute` 仍用 `isAbsolute()` 而不是 `startsWith('/')`
   * （Windows 上还有 `C:\…`、`\\server\share\…`、`\x` 三种形态，2026-10 审计）。
   */
  const root = await realpath(workDir).catch(() => resolve(workDir))
  const target = resolvePathInput(relPath, { base: root })

  // ★ 必须按分隔符比较，不能用 startsWith(root)：否则 /work-other 会被
  //   当成 /work 的子路径
  // ★ D484：Windows 的路径**大小写不敏感** ⇒ 比前缀时两边都降一下，否则
  //    `c:\users\…` 与 `C:\Users\…` 会被判成"跑出了工作目录"
  const withinRoot = (candidate: string): boolean => isPathWithinDirectory(root, candidate)
  if (!withinRoot(target)) {
    throw new UnsafePathError('path 跑出了工作目录')
  }

  const real = await realpath(target).catch(() => null)
  if (real === null) throw new UnsafePathError(`文件不存在：${relPath}`)
  if (!withinRoot(real)) {
    // 走到这里说明中间有软链指向了工作目录之外
    throw new UnsafePathError('这个文件通过符号链接指向了工作目录之外，拒绝读取')
  }
  return real
}

/**
 * 一份**已经过全部守卫**的文件：真实路径、大小、类型，以及"该不该流着发"。
 *
 * ⚠️ 之所以要这个中间层，是为了让"守卫 / 上限 / 类型"三件事只有**一处**实现：
 *    路由那条现在有两条发法（流式 / 读进内存），两处各写一遍守卫就会分叉，
 *    而分叉的表现是"其中一条路上能读到工作目录外面的文件"——最难查的那种。
 */
export interface WorkFileHandle {
  /** 磁盘上的真实路径（软链已经解开）。FileViewer 读取不限制在工作目录内。 */
  path: string
  size: number
  contentType: string
  /** 音视频：流着发 + 认 Range（理由见文件顶上那一段）。 */
  streamable: boolean
  /** 内容分类与最终打开决定。 */
  category: ReturnType<typeof classifyFileOpen>
  plan: FileOpenPlan
}

/**
 * 媒体类型吗——判据是**类型**，不是后缀：`contentTypeFor` 是"这个文件是什么"的
 * 唯一出处（与界面那边 `file-view.ts` 的分工一致）。
 */
export function isStreamableType(contentType: string): boolean {
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  return type.startsWith('video/') || type.startsWith('audio/')
}

/**
 * 解开路径、查大小与类型，算出打开计划。**只读前 512 字节**，不会为了判断大小或
 * 类型先加载整份文件。目录列表与点击时都走这里，所以策略只有一个出处。
 */
export async function inspectWorkFile(
  workDir: string,
  relPath: string,
  policy: FileOpenPolicy = defaultFileOpenPolicy(),
  options: { allowWrite?: boolean } = {},
): Promise<WorkFileHandle> {
  const full = await resolveReadablePath(workDir, relPath)
  const info = await stat(full)
  if (!info.isFile()) throw new UnsafePathError(`不是一个文件：${relPath}`)
  const head = await readHead(full)
  const contentType = contentTypeFromBytes(relPath, head)
  const streamable = isStreamableType(contentType)
  const executableMode = process.platform !== 'win32' && (info.mode & 0o111) !== 0
  const category = classifyFileOpen({
    path: relPath,
    contentType,
    head,
    executableMode,
  })
  const basePlan = planFileOpen(category, info.size, policy, { path: relPath, executableMode })
  const root = await realpath(workDir).catch(() => resolve(workDir))
  const canWrite =
    options.allowWrite === true &&
    basePlan.action === 'viewer' &&
    basePlan.viewerMode === 'full' &&
    isPathWithinDirectory(root, full)
  const plan = { ...basePlan, canWrite }
  return { path: full, size: info.size, contentType, streamable, category, plan }
}

export function fileOpenBlockedMessage(plan: FileOpenPlan): string {
  if (plan.reason === 'too-large' && plan.maxBytes !== null) {
    const limitGb = plan.maxBytes / 1024 / 1024 / 1024
    const limit = limitGb >= 1 ? `${Number(limitGb.toFixed(2))}GB` : `${Math.round(plan.maxBytes / 1024 / 1024)}MB`
    return `文件有 ${Math.round(plan.sizeBytes / 1024)}KB，超过 ${limit} 的 FileViewer 上限。`
  }
  if (plan.reason === 'large-file') {
    return plan.canOpenDefault
      ? '这个文件超过了完整查看上限，当前设置为交给系统默认应用打开。'
      : '这个文件超过了完整查看上限；脚本不会交给系统默认应用，请在文件管理器中定位。'
  }
  if (plan.reason === 'viewer-disabled') return '这一类文件已在设置中关闭 FileViewer。'
  if (plan.reason === 'office') return '办公与设计文档固定使用系统默认应用打开。'
  if (plan.reason === 'executable') return '可执行文件不会交给 FileViewer 或系统默认应用。'
  return '这个文件当前不能进入 FileViewer。'
}

/**
 * 把 `/file/<path>` 的路径段还原成工作目录接口使用的 path。
 *
 * 每个路径段单独解码，并拒绝把编码后的 `/`、`\` 塞进同一段：这条路由的价值是让
 * 浏览器按普通 URL 目录规则解析 HTML 的相对资源，路径分隔符必须留在段边界上。
 * 开头的空段保留下来，这样 `/file//Users/…` 仍能表示绝对路径。
 */
export function decodeWorkFileRoutePath(rawPath: string): string | null {
  if (rawPath === '') return null
  const parts: string[] = []
  for (const raw of rawPath.split('/')) {
    let decoded: string
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return null
    parts.push(decoded)
  }
  return parts.join('/')
}

/** 只返回允许在 FileViewer 中读取的文件；其它去向由路由转成明确的打开计划。 */
export async function openWorkFile(
  workDir: string,
  relPath: string,
  policy: FileOpenPolicy = defaultFileOpenPolicy(),
): Promise<WorkFileHandle> {
  const handle = await inspectWorkFile(workDir, relPath, policy)
  if (handle.plan.action !== 'viewer') {
    throw new UnsafePathError(fileOpenBlockedMessage(handle.plan))
  }
  if (handle.plan.viewerMode === 'readonly-lines') {
    throw new UnsafePathError('这个大文件需要使用只读按行接口读取，不能整份加载。')
  }
  return handle
}

/**
 * ★★ D507（使用者："如果它被误指向了 `pstack-zh/~/.claude/rules/…`，那应该会发现文件
 *    不存在，就不应该可以点才合理"）：**一批相对路径在这个工作目录里存在吗**。
 *
 * 三个入口共用（对话 / 某次执行 / 一个 fs scope）：`GET …/exists?path=…`。
 * 判据与 `…/file` 是**同一个函数**（`resolveReadablePath`）——存在 ⇔ 那个端点会 200。
 * 两处各写一套判断的话，迟早出现"这里说存在、点开却 404"（D466 定这条时就写了这句）。
 */
export async function existingReadPaths(dir: string, paths: readonly string[]): Promise<Record<string, boolean>> {
  const answer: Record<string, boolean> = {}
  for (const one of paths) {
    answer[one] = await resolveReadablePath(dir, one)
      .then(() => true)
      .catch(() => false)
  }
  return answer
}

/** 一次最多查多少条（`/exists` 的上限：不让它变成"随便 stat 任意多路径"的入口）。 */
export const MAX_EXISTS = 200

/** 读一个文件（有大小上限）——非媒体那条路（界面要的就是这串字节）。 */
export async function readWorkFile(workDir: string, relPath: string): Promise<Buffer> {
  const handle = await openWorkFile(workDir, relPath)
  return readFile(handle.path)
}

/**
 * 解析 `Range: bytes=…`。
 *
 * 只支持**单区间**：多区间要回 `multipart/byteranges`，而浏览器放媒体从来只问
 * 单区间；认不出来的区间就当"没有 Range"（回 200 整份），不当错误——那是
 * HTTP 允许的（服务器可以忽略 Range）。
 *
 * 三档返回值：
 *   · `null`            ⇒ 没有 Range 头（或认不出），回 200 整份；
 *   · `'unsatisfiable'` ⇒ 有 Range 但**越界**，必须回 **416** + `content-range: bytes *​/size`
 *     （回 200 整份是不合规的：客户端会以为拿到了它要的那一段）；
 *   · `{start,end}`     ⇒ 回 206，带 `content-range`。`end` 是**闭区间**（HTTP 语义）。
 */
export function parseByteRange(
  header: string | null | undefined,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  const [, rawStart, rawEnd] = m
  if (rawStart === '' && rawEnd === '') return null
  // 空 size：任何区间都越界
  if (size <= 0) return 'unsatisfiable'

  if (rawStart === '') {
    // `bytes=-N`：**最后** N 个字节
    const n = Number(rawEnd)
    if (!Number.isFinite(n) || n <= 0) return 'unsatisfiable'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isFinite(start) || start >= size) return 'unsatisfiable'
  if (rawEnd === '') return { start, end: size - 1 }
  const end = Number(rawEnd)
  if (!Number.isFinite(end) || end < start) return 'unsatisfiable'
  return { start, end: Math.min(end, size - 1) }
}

/**
 * 音视频响应的头。
 *
 * ⚠️ **没有**那条 `sandbox` 的 CSP，这是刻意的：`WORK_FILE_HEADERS` 里那条 CSP
 *    是给**文档**用的（挡住 agent 写的 html/svg 在本源里跑脚本）。媒体不是文档，
 *    而那条 CSP 会把浏览器在新标签页里为媒体合成的那张文档自己也一起管住
 *    （`default-src 'none'` ⇒ 它自己的 `media-src` 落回 `none`，视频放不出来）。
 *    安全性并没有因此变松：`nosniff` + 正确的 `video/*` 类型 ⇔ 浏览器**不会**
 *    把它当文档解析，所以"agent 写的文件反过来操作 daemon"那条路依然是断的。
 */
export const MEDIA_FILE_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  /** 让浏览器知道可以按区间来取（seek 就靠它）。 */
  'accept-ranges': 'bytes',
}

/**
 * 后缀 → Content-Type。
 *
 * ⚠️ 覆盖不到的一律给 `application/octet-stream`（**不是**猜成 text/plain）：
 *    猜错类型会让浏览器去渲染一个本来不该渲染的东西。
 */
const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.mmd': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  // ── 更多文本（2026-11，D308）───────────────────────────────────────
  //
  // ⚠️ 这张表原来只认得上面那十来个后缀，于是 49 个常见文件名里 **43 个**落到
  //    `application/octet-stream`——界面把 octet-stream 当成"这不是文本"的表态，
  //    于是 `.toml` / `.rs` / `.css` / `.bat` / `Makefile` 这些纯文本文件被画成
  //    一屏十六进制、连编辑框都没有。补表是这一半，另一半是"认不出就看字节"
  //    （见下面 `contentTypeFor` 的注释）。
  '.toml': 'text/plain; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8',
  '.cfg': 'text/plain; charset=utf-8',
  '.conf': 'text/plain; charset=utf-8',
  '.properties': 'text/plain; charset=utf-8',
  '.lock': 'text/plain; charset=utf-8',
  '.rs': 'text/plain; charset=utf-8',
  '.go': 'text/plain; charset=utf-8',
  '.c': 'text/plain; charset=utf-8',
  '.h': 'text/plain; charset=utf-8',
  '.cc': 'text/plain; charset=utf-8',
  '.cpp': 'text/plain; charset=utf-8',
  '.hpp': 'text/plain; charset=utf-8',
  '.m': 'text/plain; charset=utf-8',
  '.cs': 'text/plain; charset=utf-8',
  '.java': 'text/plain; charset=utf-8',
  '.rb': 'text/plain; charset=utf-8',
  '.php': 'text/plain; charset=utf-8',
  '.swift': 'text/plain; charset=utf-8',
  '.kt': 'text/plain; charset=utf-8',
  '.kts': 'text/plain; charset=utf-8',
  '.lua': 'text/plain; charset=utf-8',
  '.sql': 'text/plain; charset=utf-8',
  '.svelte': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
  '.jsx': 'text/plain; charset=utf-8',
  '.mjs': 'text/plain; charset=utf-8',
  '.cjs': 'text/plain; charset=utf-8',
  '.vue': 'text/plain; charset=utf-8',
  '.xml': 'text/plain; charset=utf-8',
  '.diff': 'text/plain; charset=utf-8',
  '.patch': 'text/plain; charset=utf-8',
  '.tex': 'text/plain; charset=utf-8',
  '.proto': 'text/plain; charset=utf-8',
  '.graphql': 'text/plain; charset=utf-8',
  '.ps1': 'text/plain; charset=utf-8',
  '.bat': 'text/plain; charset=utf-8',
  '.cmd': 'text/plain; charset=utf-8',
  '.hbs': 'text/plain; charset=utf-8',
  '.astro': 'text/plain; charset=utf-8',
  '.scss': 'text/plain; charset=utf-8',
  '.sass': 'text/plain; charset=utf-8',
  '.less': 'text/plain; charset=utf-8',
  '.css': 'text/plain; charset=utf-8',
  '.gradle': 'text/plain; charset=utf-8',
  '.groovy': 'text/plain; charset=utf-8',
  '.pl': 'text/plain; charset=utf-8',
  '.r': 'text/plain; charset=utf-8',
  '.jl': 'text/plain; charset=utf-8',
  '.zig': 'text/plain; charset=utf-8',
  '.nim': 'text/plain; charset=utf-8',
  '.ex': 'text/plain; charset=utf-8',
  '.erl': 'text/plain; charset=utf-8',
  '.hs': 'text/plain; charset=utf-8',
  '.clj': 'text/plain; charset=utf-8',
  '.scala': 'text/plain; charset=utf-8',
  '.tf': 'text/plain; charset=utf-8',
  '.hcl': 'text/plain; charset=utf-8',
  '.nix': 'text/plain; charset=utf-8',
  '.bzl': 'text/plain; charset=utf-8',
  '.cmake': 'text/plain; charset=utf-8',
  '.mk': 'text/plain; charset=utf-8',
  '.asm': 'text/plain; charset=utf-8',
  '.s': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/plain; charset=utf-8',
  '.ipynb': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  // ── 音视频（2026-10）──────────────────────────────────────────────
  //
  // ⚠️ 这里给的是**容器**的类型，不是编码的：能不能播由浏览器决定（`.mkv`、
  //    `.avi` 这类容器 Chrome 多半放不了，那是浏览器的事，界面会把"放不出来"
  //    如实说一句，而不是假装它坏了）。给类型这件事我们只说"这是什么文件"。
  //
  // ⚠️ 刻意**没有** `.ts`：那个后缀在本项目里绝大多数时候是 TypeScript 源码，
  //    把它当 MPEG-TS 视频会让一堆代码文件变成播放器。
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ogv': 'video/ogg',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
}

/**
 * 没有扩展名、或"扩展名"其实是文件名的那一批（`Makefile` / `.env` / `LICENSE`）。
 *
 * 它们以前一律被打成 `application/octet-stream`——`.env` / `Makefile` / `LICENSE`
 * 是**纯文本**，把它们说成"这不是文本"是平台在撒谎。
 */
const TEXT_FILE_NAMES: Record<string, string> = {
  makefile: 'text/plain; charset=utf-8',
  dockerfile: 'text/plain; charset=utf-8',
  containerfile: 'text/plain; charset=utf-8',
  procfile: 'text/plain; charset=utf-8',
  gemfile: 'text/plain; charset=utf-8',
  rakefile: 'text/plain; charset=utf-8',
  justfile: 'text/plain; charset=utf-8',
  license: 'text/plain; charset=utf-8',
  licence: 'text/plain; charset=utf-8',
  readme: 'text/plain; charset=utf-8',
  changelog: 'text/plain; charset=utf-8',
  authors: 'text/plain; charset=utf-8',
  contributors: 'text/plain; charset=utf-8',
  notice: 'text/plain; charset=utf-8',
  '.env': 'text/plain; charset=utf-8',
  '.gitignore': 'text/plain; charset=utf-8',
  '.gitattributes': 'text/plain; charset=utf-8',
  '.dockerignore': 'text/plain; charset=utf-8',
  '.editorconfig': 'text/plain; charset=utf-8',
  '.npmrc': 'text/plain; charset=utf-8',
  '.nvmrc': 'text/plain; charset=utf-8',
  '.prettierrc': 'text/plain; charset=utf-8',
  '.eslintrc': 'text/plain; charset=utf-8',
  '.babelrc': 'text/plain; charset=utf-8',
}

/**
 * 明确是二进制的那一批：**不嗅**、直接 `application/octet-stream`。
 *
 * 为什么还要单独列：往下那条兜底是"闻一下有没有 NUL 字节"，而压缩包前 512 字节
 * 里**不一定**有 NUL（deflate 流的开头可能一个都没有）。列出来的这些后缀不参加
 * 嗅探，判定立刻收敛；没列出来的怪后缀才走嗅探（那时错判的代价也只是"看一屏
 * 十六进制"，而不是下载一个可执行文件）。
 */
const BINARY_EXTS = new Set([
  '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.tar', '.zst',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp',
  '.bin', '.exe', '.dll', '.so', '.dylib', '.o', '.a', '.jar', '.class', '.pyc', '.wasm',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.db', '.sqlite', '.sqlite3', '.dat', '.pkl', '.npy', '.npz', '.parquet', '.avro', '.protobuf',
  '.iso', '.dmg', '.pkg', '.msi', '.deb', '.rpm', '.apk', '.ipa',
])

/**
 * 名字 → 类型。**认不出来时返回 `null`（不是 octet-stream）**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么把"认不出"与"是二进制"分开（2026-11，D308）
 * ══════════════════════════════════════════════════════════════════
 *
 * 原来这里认不出就回 `application/octet-stream`，而界面那边把它读成服务端的
 * **明确表态**："这不是文本" ⇒ 只给十六进制、连编辑框都不给。于是 `.toml`、
 * `.rs`、`.css`、`.bat`、`Makefile`、`.env`、`LICENSE` 这些**纯文本**文件全被
 * 说成"这不是文本"（量过：49 个常见文件名里 43 个落到 octet-stream）。
 *
 * 那句提示的错不在措辞，在**把"我不认识"当成了"它是二进制"**。现在认不出来
 * 只是 `null`，由 `contentTypeFromBytes` 去**看前 512 字节**再回答：
 *   有 NUL 字节 ⇒ `application/octet-stream`（真二进制，这个判断是有依据的）；
 *   NUL + 合法 UTF-8 ⇒ `text/plain`；凡出现 NUL 或非法 UTF-8 ⇒ `application/octet-stream`。
 *
 * ⚠️ 白名单仍然**优先于**内容：`.py` 里塞二进制也还是按 text/plain 声明——
 *    那一层兜底在界面侧（`file-view.ts` 的 `refineKind`：原始字节含 NUL 或不是
 *    合法 UTF-8 就翻成二进制）。两处各管一段，不要在这里重复实现。
 */
export function contentTypeFor(name: string): string | null {
  const base = name.slice(name.lastIndexOf('/') + 1).slice(name.lastIndexOf('\\') + 1)
  const named = TEXT_FILE_NAMES[base.toLowerCase()]
  if (named) return named
  const dot = base.lastIndexOf('.')
  if (dot === -1) return null
  const ext = base.slice(dot).toLowerCase()
  const known = CONTENT_TYPES[ext]
  if (known) return known
  return BINARY_EXTS.has(ext) ? 'application/octet-stream' : null
}

/** 嗅探读多少字节。小到不影响打开大文件，又足够撞见 NUL。 */
export const SNIFF_BYTES = 512

/** 只看字节：NUL 或非法 UTF-8 ⇒ 二进制，其余 ⇒ 文本。 */
export function sniffContentType(head: Uint8Array): string {
  return isProbablyUtf8Text(head)
    ? 'text/plain; charset=utf-8'
    : 'application/octet-stream'
}

/**
 * 名字优先，认不出才看字节。
 *
 * 服务端两条路径都用它，所以"这是什么文件"只有一个答案：
 *   · `openWorkFile`（决定上限与是否可流式）；
 *   · `server.ts` 发原始字节时那个 `content-type`。
 */
export function contentTypeFromBytes(name: string, head: Uint8Array): string {
  return contentTypeFor(name) ?? sniffContentType(head)
}

/** 读文件开头那几个字节（认不出类型时用）。空文件读不到东西 ⇒ 交给嗅探判成文本。 */
async function readHead(fullPath: string, bytes = SNIFF_BYTES): Promise<Uint8Array> {
  const handle = await open(fullPath, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/**
 * 每个工作目录文件响应都要带上的头。
 *
 * ══════════════════════════════════════════════════════════════════
 * 关键在 `sandbox` **允许脚本、但不允许同源**
 * ══════════════════════════════════════════════════════════════════
 *
 * 这些文件是 **agent 写的**，而页面由 daemon 托管 ⇒ 与接口**同源**。所以一个
 * agent 写出来的 `html`/`svg` 被当文档打开时，**默认**就拿到了这个源：能读所有
 * run 日志、能装 skill、能提交任务。这是需要堵住的东西。
 *
 * 第一版把脚本一律禁掉（`sandbox; default-src 'none'`），安全但**把产出也废了**：
 * 实测有任务产出的是一个 p5.js 画布页（`bubble-sort-art.html`，39KB、两个
 * `<script>`、从 CDN 载 p5），禁掉脚本之后点开是**一片空白**——使用者会以为
 * 又坏了，而那是他真正想看的交付物。
 *
 * 现在的取舍：
 *
 *   - **`sandbox allow-scripts`**（**没有** `allow-same-origin`）⇒ 文档落在
 *     一个**不透明源**里。脚本能跑，页面能画出来；但它读不到这个源的任何东西：
 *     `fetch('/api/…')` 变成跨源请求，而 daemon 不发任何 CORS 头 ⇒ **响应不可读**；
 *     cookie 与 localStorage 也拿不到。于是"agent 写的页面反过来操作 daemon"
 *     这条路仍然是断的；
 *   - ⚠️ **绝不要加 `allow-same-origin`**：加上它就等于把上面那条断掉的路接回去。
 *     测试里专门钉了这一条。
 *   - 资源指令放宽到 `'unsafe-inline'` 与 `https:`：离线单文件页面里的样式与
 *     内联脚本是常态，而它们在这个隔离里已经拿不到我们的数据；
 *   - HTML 里的本地图片和音视频走同一条 loopback 接口。iframe 仍是不透明源，所以
 *     不能指望 `'self'` 匹配；这里只列三个回环 Host，不放开任意 HTTP 来源。
 *
 * 残留的能力（已知且接受）：不透明源里的脚本**仍能发出请求**（只是读不到响应）。
 * 这对本机 daemon 不是新增威胁——任何网站都能这么干（回环地址 + 无 CSRF 令牌），
 * 而这个页面至少是你自己机器上、你自己让它跑出来的东西写的。
 */
export const WORK_FILE_HEADERS: Record<string, string> = {
  'content-security-policy': [
    'sandbox allow-scripts',
    "default-src 'none'",
    "script-src 'unsafe-inline' https:",
    "style-src 'unsafe-inline' https: data:",
    'img-src data: blob: https: http://127.0.0.1:* http://localhost:* http://[::1]:*',
    'media-src data: blob: https: http://127.0.0.1:* http://localhost:* http://[::1]:*',
    'font-src data: https:',
    'connect-src https:',
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
}
