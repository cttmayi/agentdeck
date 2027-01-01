/**
 * 工作目录文件的**查看器**：一份文件该按什么看、两面各是什么、要不要着色。
 *
 * ══════════════════════════════════════════════════════════════════
 * 「原文」是一个承诺，不是一种样式
 * ══════════════════════════════════════════════════════════════════
 *
 * 这一栏里的文件是 **agent 写的**，而使用者要靠它判断"到底做成了什么"。
 * 所以查看器必须能回答一个很具体的问题：**我现在看到的，是不是磁盘上那个文件？**
 *
 * 「原文」那一面的定义因此是死板的：**服务端 `/file` 发回来的那串字节，按 UTF-8
 * 解出来的文本**——不格式化 JSON、不重排 CSV、不导出行号、不加颜色。唯一动过的
 * 一层是浏览器必须转义 `< > &`（否则文件里一个 `</textarea>` 就能把页面搞坏）。
 *
 * 于是"渲染"那一面**只许加标记、不许改字**：Markdown 渲染成文档、代码套一层
 * `<span>` 着色，一个一个字符都还在。两条判据都由测试与布局探针钉着（探针会
 * 自己 `fetch` 一次接口，与「原文」面里的文本逐字比对）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么判据在这一层、而且是纯函数
 * ══════════════════════════════════════════════════════════════════
 *
 * `apps/web` 没有组件级测试，写在模板里的分支只能靠手点界面验证。而这里的分支
 * 恰好是"错了也不报错"的那一类：一个 `.md` 被当成纯文本显示，看起来完全正常，
 * 只是少了渲染——没人会发现。所以分类、默认面、着色阈值、语言映射全部提出来，
 * 由 `file-view.test.ts` 穷举。
 */
import type { WorkDirFile } from './api.ts'
import { HIGHLIGHT_LANGUAGE_EXTENSIONS } from './highlight-languages.ts'

/** 一份文件按内容分到哪一类。 */
export type FileKind =
  | 'markdown'
  | 'html'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'json'
  | 'csv'
  | 'code'
  | 'text'
  | 'binary'

/** 两面：渲染过的那一面 / 原样的那一面。 */
export type FileFace = 'rendered' | 'raw'

/** 超过这个大小就不着色了——8MB 的 `<pre>` 套一层高亮会把页面卡死。 */
export const HIGHLIGHT_MAX_BYTES = 256 * 1024

/** 二进制「原文」面里给多少字节的十六进制。 */
export const HEX_PEEK_BYTES = 512

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.avif'])
/**
 * 音视频后缀 → 类别。
 *
 * ⚠️ 与 `IMAGE_EXT` 不同，这张表**不只**用来细分文本，它还决定"要不要下载字节"
 *    （见 `previewMode`）——所以它必须与 daemon 那边 `CONTENT_TYPES` 里的音视频
 *    后缀**对齐**。两边各有一份的原因见 `previewMode` 的注释。
 *
 * ⚠️ 刻意**没有** `.ts`：那个后缀在本项目里绝大多数时候是 TypeScript 源码（它在
 *    `CODE_EXT` 里），把它当 MPEG-TS 视频会让一堆代码文件变成播放器。
 */
const MEDIA_EXT: Record<string, 'video' | 'audio'> = {
  '.mp4': 'video',
  '.m4v': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.mkv': 'video',
  '.avi': 'video',
  '.ogv': 'video',
  '.mpg': 'video',
  '.mpeg': 'video',
  '.wmv': 'video',
  '.flv': 'video',
  '.3gp': 'video',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.flac': 'audio',
  '.oga': 'audio',
  '.ogg': 'audio',
  '.opus': 'audio',
}

/** 后缀看，这是一份音视频吗（认不出给 `null`）。 */
export function mediaKindOf(path: string): 'video' | 'audio' | null {
  return MEDIA_EXT[extOf(path)] ?? null
}

/**
 * 这一份文件**怎么取**：`'stream'` = 交给浏览器自己按 Range 取（`<video src>`），
 * `'bytes'` = 我们 `fetch` 回来自己处理（文本 / 十六进制 / 图片）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这条判断按**后缀**，而不是按服务端给的 content-type
 * ══════════════════════════════════════════════════════════════════
 *
 * 因为这是一个"**要不要发请求**"的问题，而 content-type 要发完请求才知道——
 * 一段 300MB 的视频，等知道类型时它已经被下载进内存了。所以这里只能先用后缀
 * 做决定：
 *
 *   · 后缀像媒体 ⇒ **一个字节都不下载**，直接把 URL 交给 `<video>`，由浏览器
 *     按 Range 流式取（daemon 那条路由支持 206，见 `workdir-files.ts`）；
 *   · 其余 ⇒ 老路子，`fetch` 整份（有 8MB 上限）。
 *
 * 这不是"用后缀猜类型"：类型仍然以服务端为准（`fileKindOf` 的注释），这里定的是
 * **显示策略**。后缀说它是视频、而服务端回 `text/plain` 的那种谎，代价只是
 * 播放器报一次错（界面会如实说一句"放不出来"），而不是显示错的东西。
 */
export function previewMode(path: string): 'stream' | 'bytes' {
  return mediaKindOf(path) === null ? 'bytes' : 'stream'
}
const CODE_FILE_NAMES = new Map<string, string>([
  ['makefile', 'makefile'],
  ['gnumakefile', 'makefile'],
  ['bsdmakefile', 'makefile'],
  ['dockerfile', 'dockerfile'],
  ['containerfile', 'dockerfile'],
  ['cmakelists.txt', 'cmake'],
])

const EXTRA_CODE_EXTENSIONS = new Map<string, string>([
  ['htm', 'xml'],
  ['log', 'plaintext'],
  ['pyw', 'python'],
])

const LANGUAGE_BY_EXTENSION = new Map<string, string>()
for (const [language, extensions] of Object.entries(HIGHLIGHT_LANGUAGE_EXTENSIONS)) {
  for (const extension of extensions) LANGUAGE_BY_EXTENSION.set(extension, language)
}

// highlight.js 的语言别名允许重名；这两个后缀在真实文件里已有更常见的主人。
// 显式盖掉，避免识别结果取决于上表的排列顺序。
LANGUAGE_BY_EXTENSION.set('ls', 'livescript')
LANGUAGE_BY_EXTENSION.set('ml', 'ocaml')

function baseNameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

/** 扩展名（小写，带点）。没有扩展名时给空串。 */
export function extOf(path: string): string {
  const name = baseNameOf(path)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

function codeLanguageOf(path: string): string | null {
  const name = baseNameOf(path).toLowerCase()
  const named = CODE_FILE_NAMES.get(name)
  if (named !== undefined) return named
  const extension = extOf(path).slice(1)
  return EXTRA_CODE_EXTENSIONS.get(extension) ?? LANGUAGE_BY_EXTENSION.get(extension) ?? null
}

/**
 * 分类。
 *
 * ⚠️ **主要看服务端给的 content-type，扩展名只用来细分文本**。
 *    理由：服务端那份表（`contentTypeFor`）是"这个文件是什么"的唯一出处，
 *    而 `.md` / `.py` / `.json` 在它那里都是 `text/plain`——单靠类型分不出
 *    Markdown 与普通文本，所以文本这一类必须再按扩展名细分。
 *
 * ⚠️ `application/octet-stream` 是服务端的**表态**："这是二进制"，而且在 2026-11
 *    （D308）之后这句话**是有依据的**——服务端认不出后缀时会读前 512 字节，只有碰到
 *    NUL 或非法 UTF-8 才这么答（以前是"认不出 ⇒ 一律 octet-stream"，于是纯文本的
 *    `.toml` / `Makefile` 也被当成二进制，使用者看到的是「这不是文本」）。
 *    所以它优先于扩展名：一个叫 `.py` 但内容是二进制的东西，按二进制处理才对
 *    （白名单仍优先于字节，这一层由本文件的 `refineKind` 用字节判据兜住）。
 */
export function fileKindOf(contentType: string, path: string): FileKind {
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (type === 'application/pdf') return 'pdf'
  if (type === 'text/html') return 'html'
  if (type === 'application/octet-stream') {
    // ⚠️ octet-stream 是服务端的"我不认识"（**不是** "这是文本"）。对音视频这
    //    一句要再补一层后缀判断，因为不补的后果正是使用者报的那个 bug：老一点的
    //    daemon（或表里还没有的容器，如 `.mkv`）回 octet-stream ⇒ 一段视频被当
    //    二进制给一屏十六进制。
    //
    //    这不与上面那条"octet-stream 优先于后缀"冲突：那条针对的是**文本**
    //    （一个内容是二进制的 `.py` 不该按文本渲染）。这里判的是媒体——媒体这个
    //    类别本来就不参与"解出来像不像文本"（见 `refineKind`），后缀是它唯一的
    //    线索，而错判的代价只是播放器报一次错。
    return mediaKindOf(path) ?? 'binary'
  }

  const ext = extOf(path)
  if (ext === '.md' || ext === '.markdown') return 'markdown'
  if (ext === '.json') return 'json'
  if (ext === '.csv' || ext === '.tsv') return 'csv'
  if (codeLanguageOf(path) !== null) return 'code'
  if (type.startsWith('text/') || type === 'application/json') return 'text'
  return 'binary'
}

/**
 * 这份字节看起来是二进制吗？
 *
 * 扩展名会说谎（有人把 zip 命名成 `.txt`），而那时把它当文本渲染会得到一屏
 * 替换字符——使用者看到的是"文件坏了"，而不是"这不是文本"。判据与服务端一致：
 * 含 NUL，或不能以 UTF-8 完整解码。只看 NUL 会漏掉无 NUL 的二进制片段，也会把
 * GBK 等非 UTF-8 文本静默显示成乱码。
 */
export function looksBinaryBytes(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return false
  } catch {
    return true
  }
}

/**
 * 分类之后再看内容：**只有文本类**才该问"解出来像不像二进制"。
 *
 * image / pdf 不参与——服务端给的 `image/*`、`application/pdf` 是**明确表态**
 * （与 octet-stream 同源的理由），不是扩展名在猜。而 PNG 按 UTF-8 解出来**必然
 * 带 NUL**，拿"内容像不像文本"去判断，只会把图片误伤成二进制——那正是
 * "PNG 显示成原文"这个 bug 的来源。
 */
export function refineKind(kind: FileKind, bytes: Uint8Array): FileKind {
  if (kind === 'binary' || kind === 'image' || kind === 'video') return kind
  if (kind === 'audio' || kind === 'pdf') return kind
  return looksBinaryBytes(bytes) ? 'binary' : kind
}

/**
 * 「渲染」那一面对这一类文件**有没有额外东西**——决定要不要画那个切换器（D309）。
 *
 * 纯文本（`text`）没有：它的「渲染」面与「原文」面**逐字相同**（没着色就没行号没
 * 重排），切换器只是噪声——使用者的原话是"把没有支持渲染的格式上面的渲染模式选项
 * 去掉"。补一句为什么不是"一律去掉切换器"：
 *   · `code` 留着——它的渲染面有**行号 + 着色**，与原文面（可编辑、不加任何加工）
 *     是两件真不一样的东西；
 *   · 二进制/PDF/音视频只有一面，`hasFace` 早就把它们挡在外面了。
 *
 * ⚠️ 别把它实现成"看 `highlighted` 是否为空"：那是异步算出来的，切换器会闪。
 *    认语言这件事本来也只有 `code` 才该关心。
 */
export function showsFaceSwitch(kind: FileKind): boolean {
  return kind !== 'text' && hasFace(kind, 'rendered') && hasFace(kind, 'raw')
}

/** 打开一份文件时默认看哪一面。 */
export function defaultFace(kind: FileKind): FileFace {
  // ★ D309：纯文本默认落到**原文**那一面。理由不是"反正都一样"，而是"另一面有事可做"：
  //   编辑框、保存、复制原文全在原文面（`canEdit && face === 'raw'`）。切换器不画了，
  //   要是不默认给这一面，纯文本就**再也编辑不了**——删界面元素 ≠ 删功能。
  if (kind === 'text') return 'raw'
  // 二进制没有"渲染"可言；图片/PDF 的"渲染"就是它本身，那才是想看的东西。
  if (kind === 'binary') return 'raw'
  if (kind === 'markdown' || kind === 'html') return 'rendered'
  if (kind === 'json' || kind === 'csv') return 'rendered'
  if (kind === 'image' || kind === 'pdf') return 'rendered'
  // 音视频的"渲染"就是**播放**——那才是打开它想干的事（原文面不存在，见 hasFace）
  if (kind === 'video' || kind === 'audio') return 'rendered'
  // 代码与纯文本没有"渲染"：着色只是加标记，默认给的就是它。
  return 'rendered'
}

/**
 * 从带行号的链接打开时，先落到能定位源码行的那一面。
 *
 * 代码高亮只给源码行加标记，换行与行号仍一一对应，所以留在渲染面直接跳行；
 * Markdown、HTML、CSV 的渲染会重排或转换结构，源码行号已经无法对应；
 * JSON 与代码一样按原文高亮，换行不变，所以仍留在渲染面跳行。
 */
export function faceForOpening(kind: FileKind, hasLine: boolean): FileFace {
  if (!hasLine) return defaultFace(kind)
  if (kind === 'markdown' || kind === 'html' || kind === 'csv') return 'raw'
  return defaultFace(kind)
}

/**
 * 这一面存在吗——二进制没有「渲染」，PDF 没有可读的「原文」。
 *
 * ⚠️ 图片**两面都有**：SVG 是文本（XML），它的"原文"就是源码；位图（.png/.jpg/
 *    等）的"原文"按字节看是十六进制——两者都是使用者会想确认的东西
 *    （"这张图到底是不是磁盘上那个文件"，十六进制就是对得上号的证据）。
 *    原文面到底给文本还是 hex，由 `rawFaceIsHex` 按路径细分。
 */
export function hasFace(kind: FileKind, face: FileFace): boolean {
  if (kind === 'binary') return face === 'raw'
  if (kind === 'pdf') return face === 'rendered'
  // ⚠️ 音视频**只有播放这一面**（2026-10）。这不是省事，是取舍：它的「原文」面
  //    要么是十六进制（把几百 MB 拉进页面来 hex dump 前 512 字节——页面的读取
  //    上限也拦不住它），要么是解出来的乱码文本。真要看字节，右侧有「在新标签页
  //    打开」（浏览器自己按 Range 取，还能另存）。
  if (kind === 'video' || kind === 'audio') return face === 'rendered'
  return true
}

/**
 * 「原文」那一面是不是十六进制（没有可读文本时用 hex 代替）。
 *
 * 二进制是（`rawFaceIsHex` 的老语义）；位图也是——按字节看就是十六进制，
 * 与二进制共用同一个 hex 显示。**SVG 例外**：它是文本（XML），原文面给源码，
 * 不是 hex。判据用路径（`.svg`），不用 content-type——`image/svg+xml` 就是
 * `image/*`，类型上分不出位图与矢量。
 */
export function rawFaceIsHex(kind: FileKind, path = ''): boolean {
  if (kind === 'binary') return true
  if (kind === 'image') return extOf(path) !== '.svg'
  return false
}

/**
 * 渲染面是否撑满浮层正文。
 *
 * 每个 `FileKind` 都必须在这里明确表态：新增一种文件类别时，`Record` 会让类型检查
 * 先失败，避免继续靠某个分支碰巧记起 62vh 上限。判断口径是“这一面有没有一块自己的
 * 承载框（iframe / 画布 / 表格 / 代码框）”：有就吃满正文，没有就让正文自然滚动。
 * Markdown 属于后者；音频只有一根控制条，也不该占满整块正文。
 */
const FILLS_RENDERED_VIEWER_BODY: Record<FileKind, boolean> = {
  markdown: false,
  html: true,
  image: true,
  video: true,
  audio: false,
  pdf: true,
  json: true,
  csv: true,
  code: true,
  text: false,
  binary: false,
}

/**
 * 主内容面是否要撑满浮层正文的剩余空间。
 *
 * 原文面（含图片 / 二进制的十六进制承载框）无论内容多少都吃满；渲染面按上表表态。
 * 这里不再接收路径：各 FileKind 的“这一面长什么样”已经够了，调用方再补一次分支判断
 * 会让 HTML / PDF、代码 / 普通文本重新分叉。
 */
export function fillsViewerBody(
  kind: FileKind,
  face: FileFace,
  readonlyLines: boolean,
): boolean {
  if (readonlyLines) return true
  if (face === 'raw') return true
  return FILLS_RENDERED_VIEWER_BODY[kind]
}

/**
 * 播放器放不出来时，**到底是谁的事**——这句话决定了使用者下一步去干什么。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么值得单独一条纯函数
 * ══════════════════════════════════════════════════════════════════
 *
 * 两种失败看起来**一模一样**（一口黑框 + 播放器 error），但处置完全不同：
 *
 *   · `'unsupportedByDaemon'` —— daemon 还是旧的那份（那条路由不认音视频、也不认
 *     `Range`，回 `octet-stream` / 400）。**"只重建前端、刷新页面"是这个仓库的日常
 *     做法**（重启 daemon 会打断正在跑的 run），所以这一档会经常撞上。这时该说的是
 *     "重启 daemon 之后就能放"，而不是"浏览器放不了"——后者会让人去查一个不存在的
 *     问题，或者以为这一轮没做对。
 *   · `'unsupportedByBrowser'` —— 接口是对的，浏览器不认这个容器/编码（`.mkv`、
 *     `.avi`、HEVC…）。这时该说"不是文件坏了，去新标签页或磁盘上看"。
 *
 * 判据来自一次**很便宜的探测**：`Range: bytes=0-0` 要回 **206**，而且类型得是
 * `video/*` / `audio/*`。两点都不满足就是老 daemon。探测只在**已经失败之后**才发
 * （正常播放那条路上一次多余的请求都没有）。
 */
export function mediaFailureReason(probe: {
  /** 探测请求的状态码。 */
  status: number
  /** 探测请求的 content-type。 */
  contentType: string
}): 'unsupportedByDaemon' | 'unsupportedByBrowser' {
  const type = probe.contentType.split(';')[0]!.trim().toLowerCase()
  const isMedia = type.startsWith('video/') || type.startsWith('audio/')
  if (probe.status !== 206 || !isMedia) return 'unsupportedByDaemon'
  return 'unsupportedByBrowser'
}

export type HighlightDecision = 'highlight' | 'empty' | 'too-large' | 'plain'

/**
 * 按内容决定怎么着色。
 *
 * ★ 阈值不是洁癖：那一栏的读取上限是 8MB，而给一屏 8MB 的文本套高亮会把页面
 *   卡死几秒到几十秒。超过阈值时**照样给原文**，只是不着色，并说明原因——
 *   "看不见"与"慢到不能用"之间，选前者。
 */
export function highlightDecision(kind: FileKind, bytes: number): HighlightDecision {
  if (kind !== 'code' && kind !== 'json') return 'plain'
  if (bytes === 0) return 'empty'
  if (bytes > HIGHLIGHT_MAX_BYTES) return 'too-large'
  return 'highlight'
}

/**
 * 这个后缀对应 highlight.js 的哪个语言——**认不出来就给 `null`（不着色）**。
 *
 * ⚠️ 不猜：一个认不出来的后缀如果硬塞给 `highlightAuto`，它会挑一个"最像"的
 *    语法，于是界面用一套**错的**配色讲一件看起来很权威的事。宁可不着色。
 */
export function languageOf(path: string): string | null {
  return codeLanguageOf(path)
}

/** 这一份文件的路径要不要显示成两段（目录暗、文件名亮）——基名与目录。 */
export function splitPath(path: string): { dir: string; name: string } {
  // ⚠️ **Windows 的反斜杠也认**：这里切的是**绝对路径**（工作目录下某个文件的
  //    全路径），而 Windows 上它是 `C:\Users\…\clip.webm`。只认 `/` 的话，
  //    整条路径会被当成"文件名"显示在标题栏里，前面那一长串目录名看不见。
  //    （工作目录**树**不受影响：daemon 给的相对路径一律用 `/` 拼，
  //    见 apps/daemon/src/workdir-files.ts。）切完统一成 `/`，显示不混两种分隔符。
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  if (slash === -1) return { dir: '', name: normalized }
  return { dir: normalized.slice(0, slash + 1), name: normalized.slice(slash + 1) }
}

/** 十六进制预览：每行 16 字节，右侧配可打印字符（不可打印打 `.`）。 */
export function hexDump(bytes: Uint8Array, max = HEX_PEEK_BYTES): string {
  const slice = bytes.subarray(0, max)
  const lines: string[] = []
  for (let i = 0; i < slice.length; i += 16) {
    const chunk = slice.subarray(i, i + 16)
    const hex = [...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ')
    const text = [...chunk]
      .map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.'))
      .join('')
    lines.push(`${i.toString(16).padStart(8, '0')}  ${hex.padEnd(47)}  ${text}`)
  }
  return lines.join('\n')
}

const FILE_VIEWER_BASE_PARAM = 'fileBase'
const FILE_VIEWER_PATH_PARAM = 'filePath'
const URL_SLASH = String.fromCharCode(47)
const FILE_API_ROOT = `${URL_SLASH}api${URL_SLASH}`
const FS_API_ROOT = `${FILE_API_ROOT}fs${URL_SLASH}`

/** 应用内文件查看器的独立页面地址。原始文件接口仍供 iframe、媒体与直接下载使用。 */
export function standaloneFileViewerUrl(base: string, path: string): string {
  const query = new URLSearchParams({
    [FILE_VIEWER_BASE_PARAM]: base,
    [FILE_VIEWER_PATH_PARAM]: path,
  })
  return `${URL_SLASH}?${query.toString()}`
}

export interface StandaloneFileViewerLink {
  base: string
  path: string
}

function isLowerFileScopeCharacter(char: string): boolean {
  const code = char.charCodeAt(0)
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || char === '-'
}

function isPlainFileScopeId(value: string, maxLength = 64): boolean {
  if (value.length === 0 || value.length > maxLength) return false
  for (const char of value) {
    const code = char.charCodeAt(0)
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    const number = code >= 48 && code <= 57
    if (!letter && !number && char !== '_' && char !== '-') return false
  }
  return true
}

function isStandaloneFileBase(base: string): boolean {
  for (const kind of ['runs', 'conversations']) {
    const prefix = `${FILE_API_ROOT}${kind}${URL_SLASH}`
    if (base.startsWith(prefix)) return isPlainFileScopeId(base.slice(prefix.length), 128)
  }
  if (!base.startsWith(FS_API_ROOT)) return false
  const scope = base.slice(FS_API_ROOT.length)
  const separator = scope.indexOf(':')
  if (separator <= 0) return false
  const kind = scope.slice(0, separator)
  const rest = scope.slice(separator + 1)
  if (kind === 'skill') {
    return (
      rest.length >= 1 &&
      rest.length <= 63 &&
      [...rest].every(isLowerFileScopeCharacter) &&
      rest[0] !== '-'
    )
  }
  if (kind === 'wf-agent') {
    const parts = rest.split(URL_SLASH)
    return parts.length === 2 && parts.every((part) => isPlainFileScopeId(part))
  }
  return (
    ['agent', 'workflow', 'trigger', 'trigger-service', 'schedule'].includes(kind) &&
    isPlainFileScopeId(rest)
  )
}

/** 从独立页面的查询串还原文件范围；只接受文件查看器实际使用的 API 基址。 */
export function parseStandaloneFileViewerSearch(search: string): StandaloneFileViewerLink | null {
  const query = new URLSearchParams(search)
  const base = query.get(FILE_VIEWER_BASE_PARAM)
  const path = query.get(FILE_VIEWER_PATH_PARAM)
  if (base === null || path === null || path === '' || path.includes('\0') || !isStandaloneFileBase(base)) {
    return null
  }
  return { base, path }
}

/** “在新标签页打开”的目标：Markdown 进应用查看器，其余文件交给浏览器原生能力。 */
export function fileTabUrl(base: string, path: string): string {
  if (fileKindOf('text/plain', path) === 'markdown') {
    return standaloneFileViewerUrl(base, path)
  }
  return fileBrowserUrl(base, { path })
}

export function runFileLinkUrl(runId: string, path: string): string {
  return fileTabUrl(`${FILE_API_ROOT}runs${URL_SLASH}${runId}`, path)
}

function hasMarkdownReferenceScheme(href: string): boolean {
  const separator = href.indexOf(':')
  if (separator <= 0) return false
  return ['http', 'https', 'mailto', 'tel'].includes(href.slice(0, separator).toLowerCase())
}

export function runMarkdownHrefUrl(runId: string, href: string): string {
  if (href.startsWith('#') || hasMarkdownReferenceScheme(href)) return href
  return runFileLinkUrl(runId, href)
}

/** 给「新标签页打开」用的地址（界面里唯一直接拼 URL 的地方）。 */
export function fileUrl(base: string, entry: Pick<WorkDirFile, 'path'>): string {
  return `${base}/file?path=${encodeURIComponent(entry.path)}`
}

/**
 * 交给浏览器直接渲染的地址（HTML iframe / 新标签页）。
 *
 * 普通 `/file?path=…` 把文件路径放进查询参数，浏览器会把 HTML 里的
 * `assets/a.png` 解析成 `${base}/assets/a.png`，丢掉文件所在目录。对话与 run
 * 有保留目录层级的 `/file/<path>` 路由；其它 scope 暂时仍走查询参数。
 */
export function fileBrowserUrl(base: string, entry: Pick<WorkDirFile, 'path'>): string {
  if (!base.startsWith('/api/conversations/') && !base.startsWith('/api/runs/')) {
    return fileUrl(base, entry)
  }
  const normalized = entry.path.replace(/\\/g, '/')
  const encodedPath = normalized.split('/').map((segment) => encodeURIComponent(segment)).join('/')
  return `${base}/file/${encodedPath}`
}

/** CSV 表格最多显示多少行/列——超出的部分明说截断了，不假装全在。 */
export const CSV_MAX_ROWS = 200
export const CSV_MAX_COLS = 30

/**
 * CSV 的「渲染」面：拆成表格。
 *
 * 按 RFC4180 的最小集做：引号包住的字段里的逗号与换行不算分隔符，两个连续引号
 * 表示一个引号。**不做类型推断**（不要把 `1.0` 显示成 `1`、不要把空串显示成
 * `null`）：这一面是"看得清楚一点"，不是"我替你解释你的数据"。
 */
export function parseCsv(source: string): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let truncated = false

  const pushField = (): void => {
    row.push(field)
    field = ''
  }
  const pushRow = (): void => {
    pushField()
    rows.push(row)
    row = []
  }

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      pushField()
    } else if (ch === '\n') {
      pushRow()
    } else if (ch !== '\r') {
      field += ch
    }
  }
  // 最后一行没有换行符结尾时也要收下（只有真有内容才算一行）
  if (field !== '' || row.length > 0) pushRow()

  let out = rows
  if (out.length > CSV_MAX_ROWS) {
    out = out.slice(0, CSV_MAX_ROWS)
    truncated = true
  }
  if (out.some((r) => r.length > CSV_MAX_COLS)) {
    out = out.map((r) => r.slice(0, CSV_MAX_COLS))
    truncated = true
  }
  return { rows: out, truncated }
}

/**
 * ★★ D505（使用者："打开 pstack-zh/README.md，在 FileViewer 中，我点击 bug-fix，我也期待用
 *    FileViewer 打开，但有办法回到 pstack-zh/README.md 的状态"）：查看器里**就地跳转**时，
 *    把"文档里写的链接"换算成"相对工作目录的路径"。
 *
 * 文档里的相对链接是相对**这个文档所在目录**的（`pstack-zh/README.md` 里写
 * `skills/x/bug-fix.md` 指的是 `pstack-zh/skills/x/bug-fix.md`），而接口
 *（`/file?path=`）一律按**工作目录**解析。中间这一层换算必须有，否则点了就是 404。
 *
 * 三条边界：
 *   · **绝对路径原样返回**（`/Users/x/a.md`、`E:/u/a.md`）：那是使用者/模型写全的情况，
 *     能不能打开由 daemon 解析；
 *   · `..` 要能上溯（文档写 `../pstack-repo/pstack/x.md` 是常态）——上溯到**工作目录
 *     之外**时保留开头的 `..`，交给 daemon 按本机路径解析；
 *   · `\` 归一成 `/`（Windows 上的文档写 `notes\a.md`）。
 */
export function resolveRelativePath(fromDir: string, rel: string): string {
  const raw = rel.replace(/\\/g, '/').trim()
  if (raw === '') return ''
  /*
   * ★ D506（使用者报的："`~/.claude/rules/pstack-models.md` 这个路径不对，提示
   *   `pstack-zh/~/.claude/rules/pstack-models.md`"）：**`~` 不是普通段名**。
   *
   * 它是"主目录"的简写，属于**绝对位置**——绝不能拿它去拼文档所在的目录，否则就有了
   * 一条看着像那么回事、其实根本不存在的路径。原样交给 daemon 展开。
   */
  if (isHomePath(raw)) return raw
  // 绝对路径：原样交给 daemon（`C:/…` 这种盘符形式也算绝对）
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return raw

  const combined = `${fromDir.replace(/\\/g, '/')}${raw}`.split('/')
  const out: string[] = []
  for (const seg of combined) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      // 已经在根上还写着 `..` ⇒ 记下来，原样交给 daemon 解析
      if (out.length === 0 || out[out.length - 1] === '..') out.push('..')
      else out.pop()
      continue
    }
    out.push(seg)
  }
  return out.join('/')
}

/**
 * ★ D506：`~` / `~/…` = **主目录**里的路径（不是工作目录里的相对路径）。
 *
 * 文档里常出现 `~/.claude/rules/x.md` 这种写法（它指使用者自己的主目录）。它**不是**
 * 相对路径：拼上文档目录会得到一条不存在的路径（`pstack-zh/~/.claude/…`），
 * 使用者看到的就是一句"文件不存在"——错的是换算，不是文件。
 *
 * ⚠️ 这里只负责**认出来**，不拿它去拼文档目录；读取权限由 daemon 统一判定。
 */
export function isHomePath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').trim()
  return normalized === '~' || normalized.startsWith('~/')
}

/** 文件管理器的定位接口只收绝对路径；把 `~` 与工作目录相对路径统一换算过去。 */
export function absolutePathForReveal(workDir: string, rel: string): string {
  const target = resolveRelativePath('', rel)
  if (target === '') return ''
  if (isHomePath(target) || target.startsWith('/') || /^[A-Za-z]:/.test(target)) return target
  if (workDir === '') return ''
  return `${workDir.replace(/[\\/]+$/, '')}/${target}`
}

export function pathForCopy(workDir: string, rel: string): string {
  const target = resolveRelativePath('', rel)
  if (target === '') return ''
  return absolutePathForReveal(workDir, target) || target
}
