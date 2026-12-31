/**
 * 一个**够用就好**的 Markdown 渲染器。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么自己写，而不是引 marked / markdown-it
 * ══════════════════════════════════════════════════════════════════
 *
 * 这个前端的运行时依赖是**零**（见 README 的技术栈一节）。而这里要渲染的
 * 是 agent 产出的一段 Markdown —— 为了它引一个解析器，等于为了一个视图把
 * "运行时零依赖"这条约束破掉。
 *
 * 而且引库也不自动等于安全：渲染出来的 HTML 要直接插进页面，任何"允许原始
 * HTML 透传"的实现都等于把 XSS 的门打开。自己写反而更清楚**哪些语法被支持**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 安全规则只有一条：**先转义，再拼我们自己的标签**
 * ══════════════════════════════════════════════════════════════════
 *
 * 顺序不能反：先拼标签再转义会把我们的标签也转义掉；先转义再拼则保证
 * **任何来自输入的 `<` 都已经是 `&lt;`**，后面我们插入的标签全是自己写死的字面量。
 *
 * 所以：
 *   - 原始 HTML **一律不认**（`<script>` 会原样显示成文字）；
 *   - 链接只允许 `http:` / `https:` / `mailto:`——`javascript:` 会被丢掉；
 *   - 图片的 src 走调用方给的 `resolveAsset`（把工作目录里的相对路径映射到
 *     我们能取的地址），不允许直接把任意 URL 塞进 `src`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 支持的语法（刻意很少，够渲染一份报告就行）
 * ══════════════════════════════════════════════════════════════════
 *
 *   标题 # ~ ####、粗体、斜体、行内代码、围栏代码块、无序/有序列表、
 *   引用、水平线、链接、图片、表格
 *
 * 不支持：嵌套列表的复杂缩进、HTML、脚注、定义列表。**不支持的东西会原样
 * 显示成文字**——那比"悄悄解析错"好。
 */

/**
 * Markdown 里出现的 HTML 怎么处理（2026-11 使用者定案：三档开关，默认关）：
 *   - `off`：原始 HTML 一律转义成文字（安全底线，默认）；
 *   - `allowlist`：把**安全标签翻译成等价渲染**（`<br>` → 换行、`<b>`/`<strong>`
 *     → 粗体、`<i>`/`<em>` → 斜体、`<s>`/`<del>` → 删除线、`<code>`/`<kbd>` →
 *     行内代码、`&nbsp;` → 不换行空格）；危险标签（`<script>`、事件属性、任意
 *     链接）仍然全部转义——页面里永远不出现真实的 HTML，安全底线不变；
 *   - `raw`：完全放行（使用者明示的信任档——agent 产出的 HTML 原样进页面，
 *     事件属性可执行、可调用同源接口；只在完全信任内容来源时用，设置页有警告）。
 */
export type MarkdownHtmlMode = 'off' | 'allowlist' | 'raw'

export interface MarkdownOptions {
  /**
   * 把图片/链接里的相对路径映射成可取的地址。
   *
   * 工作目录里的图片（agent 画出来的流程图之类）就靠它显示出来。返回 null
   * 表示这个地址不该被渲染成链接/图片（会退化成纯文本）。
   */
  resolveAsset?: (href: string) => string | null
  /** HTML 处理档位，默认 `allowlist`（2026-11 使用者："默认改成白名单"——白名单档
   * 危险 HTML 仍全转义，安全底线不变，所以可以默认开）。 */
  html?: MarkdownHtmlMode
  /**
   * ★★ D463（使用者："里面有很多路径……只显示路径，不能点击打开，有点不方便"）：
   * 把正文里**形如相对路径的片段**渲染成可点（点了由页面决定怎么打开——聊天页用
   * 应用内的 `FileViewer`，不是浏览器新标签页）。
   *
   * 只在调用方**显式**给这个回调时生效（缺省不识别），因为"什么算路径"是页面
   * 语义：技能页/文档预览里那段文字可能只是普通词句。
   *
   * 三条保守规则（写在 `pathTokenAt` 那边，一起看）：
   *   · **代码块里不认**——示例代码里的路径被改成链接会把代码改坏；
   *   · 只认**相对路径**（不含 `..`、不以 `/` 开头、无空格、≤200 字）；
   *   · 这里**不碰文件系统**：形状对了就渲染成链接，存不存在由点击后的那条路去答
   *     （渲染期 stat 会让长回答卡住，而且"看起来能点却打不开"并不比"点了说找不到"好）。
   */
  filePaths?: {
    href: (relPath: string) => string
    /**
     * ★★ D466：这条路径**在工作目录里不存在**吗？
     *
     * 渲染期只做形状判断（不碰文件系统），所以"存在性"由调用方**事后批量**问一次，
     * 再用这个回调告诉渲染器。说了不存在的那条：**淡化、不可点**（`<span>` 而不是
     * `<a>`）——省得使用者点了才发现"没有这个文件"。
     */
    missing?: (relPath: string) => boolean
  }
}

/**
 * 一条"像工作目录里的相对路径"的片段。
 *
 * 为什么这么窄：这是一条**猜**的规则，猜错就会把普通词句变成链接（还会吃掉用户的
 * 点击）。所以只认"带已知扩展名、且不在开头带 `/`"的那些；`..` 一律不认
 * （那是往工作目录外面跑）。代码块与行内代码里的匹配走另一条路（见 `renderMarkdown`）：
 * 行内代码认（那是大家写路径最常见的姿势），代码块不认。
 */
/**
 * ★★ D470（使用者："为什么 `videos/skill-explainer/out/captions.srt` 没有被识别出来"）：
 * 原来这里是一张**手写扩展名白名单**——`.srt`、`.mp4`、`.xlsx`、`.woff2` 之类没写进去的
 * 一律不认。白名单永远追不上真实世界的文件类型，所以改成**两条不同的判据**：
 *
 *   · **带目录的路径**（`dir/…/name.ext`）：扩展名**任意**（1–12 位字母数字）。
 *     路径里有 `/` 已经是很强的证据，再要求扩展名在白名单里得不偿失。
 *   · **裸文件名**（第一层的 `SKILL.md`，D468）：仍然用列表，因为它太容易撞上普通词
 *     （`Node.js`、`v1.2`）。行内代码里用得宽一些（同一条路径的证据更强），正文里只用文档类。
 */
const MEDIA_DOC_EXTS = [
  // 文档 / 数据 / 代码
  'md', 'markdown', 'mdx', 'txt', 'json', 'jsonl', 'ya?ml', 'toml', 'ini', 'log', 'csv', 'tsv',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'svelte', 'vue', 'py', 'rb', 'go', 'rs', 'java', 'kt',
  'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'lua', 'pl', 'r', 'jl', 'swift', 'scala', 'sql', 'sh',
  'bash', 'zsh', 'fish', 'bat', 'ps1', 'css', 'scss', 'less', 'html?', 'svg', 'vue',
  // 办公
  'docx?', 'xlsx?', 'pptx?', 'key', 'numbers', 'pages', 'pdf', 'rtf', 'epub',
  // 字幕 / 音视频（`.srt` 就是这一类——原来漏了）
  'srt', 'vtt', 'ass', 'ssa', 'sub', 'mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'gifv',
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aiff',
  // 图片 / 字体 / 压缩包
  'png', 'jpe?g', 'gif', 'webp', 'bmp', 'tiff?', 'heic', 'avif', 'ico',
  'woff2?', 'ttf', 'otf', 'eot', 'zip', 'tar', 'gz', 'tgz', '7z', 'rar',
].join('|')

/** 正文文字里认的**裸文件名**：只用文档/数据这一类（`Node.js` 那种不该变链接）。 */
const DOC_EXTS = 'md|markdown|mdx|txt|json|jsonl|ya?ml|toml|ini|log|csv|tsv|docx?|xlsx?|pptx?|pdf|srt|vtt|png|jpe?g|gif|svg|webp|sh'

/**
 * 一条"文件链接"的 HTML（D463 / D466 / D467 / D469）。
 *
 * 两种形态：
 *   · **存在**（或还没校验过）：`<a>` 可点，点了交给页面（`data-file-path`）；
 *   · **确认不存在**：作者写的链接 ⇒ `<span class="file-link is-missing">`（不可点、淡化、带 title）；
 *     自动识别出来的 ⇒ **原样纯文本**（不批注，见 D509）。
 *
 * `href` 仍然保留（`target="_blank"`）：中键、右键"复制链接"、脚本未就绪时都能用。
 */
function fileLinkHtml(
  path: string,
  /** **已经转义好的**标签内容（行内代码那份带 `<code>`，普通文字那份就是文字）。 */
  innerHtml: string,
  filePaths: NonNullable<MarkdownOptions['filePaths']>,
  /** ★ D467：`…/SKILL.md:129` 里的 129——页面据此在 `FileViewer` 里跳到那一行。 */
  line: number | null = null,
  /** ★ D469：`href` 可以另给（markdown 链接那条路已经算好了一个地址）。 */
  hrefOverride: string | null = null,
  /**
   * ★ 2026-12：这是一条**目录**链接（`[pstack-zh/](pstack-zh/)`）。
   *
   * 页面据此换一个动作：目录没有"原文"可看（`/file` 会答"不是一个文件"），
   * 它该做的是**在系统文件管理器里打开这个子目录**。
   */
  dir = false,
  /**
   * ★★ D509（使用者："`~/.claude/rules/pstack-models.md` 会提示『工作目录里没有这个文件』，
   *    如果 MD 本身没有提供链接，就不需要这样提示，按正常显示就好了"）：这一条是不是
   *    **作者写的链接**（`[文字](目标)`）。
   *
   * 为什么这个区别要紧：「淡化 + 工作目录里没有这个文件」是一个**断言**——断言"这条路径
   * 本该在工作目录里，只是没有"。而自动识别出来的路径是我们**猜**的：`~/.claude/…` 是主目录、
   * 命令参数指项目根、跨仓库的路径指别的仓库——猜错了是我们错，不该拿平台的口径去批注
   * 别人写的文档。所以：
   *   · **自动识别**（正文 / 行内代码）且确认不存在 ⇒ **原样纯文本**（不链接、不淡化、不提示）；
   *   · **作者写的链接**且确认不存在 ⇒ 仍然淡化 + 提示（作者明说"这儿有个文件"，它确实没有，
   *     那句提示是成立的）。
   */
  authored = false,
  /** HTML 渲染页里的片段（例如 `page.html#L40`）；传给 FileViewer 的 iframe。 */
  fragment: string | null = null,
): string {
  const lineAttr = line === null ? '' : ` data-file-line="${String(line)}"`
  const fragmentAttr = fragment === null ? '' : ` data-file-fragment="${escapeHtml(fragment)}"`
  const dirAttr = dir ? ' data-file-dir="1"' : ''
  if (filePaths.missing?.(path) === true) {
    // ★ D509：我们自己猜出来的路径不批注——原样显示（`innerHtml` 已经是转义好的）
    if (!authored) return innerHtml
    return (
      `<span class="file-link is-missing" title="工作目录里没有这个文件" data-file-missing="${escapeHtml(path)}">` +
      `${innerHtml}</span>`
    )
  }
  return (
    `<a class="file-link" href="${escapeHtml(hrefOverride ?? filePaths.href(path))}" data-file-path="${escapeHtml(path)}"${lineAttr}${fragmentAttr}${dirAttr} target="_blank" rel="noreferrer noopener">` +
    `${innerHtml}</a>`
  )
}

/**
 * ★★ D508（使用者："在 README.md 中，这 `node scripts/generate-pstack-harness-trees.mjs`
 *    会被当做文件，提示不能点"）：行内代码里的**命令**不是路径，**整段不加链接**。
 *
 * 反引号里塞命令是文档的常态（`node scripts/x.mjs`、`pnpm run build`），而 D485 为了支持
 * "带空格的路径"（`E:/u/CR Robot - Auto_Verfiy.pptx`）放宽了空格 ⇒ 整条命令被当成一条
 * 路径去查存在性，当然不存在，于是被标成"缺失、不可点"。
 *
 * ⚠️ 为什么**连参数那一段也不加链接**（第一版就是这么做的，结果还是错的）：命令里的
 *    路径相对的是**当前工作目录 / 项目根**，而不是这份文档所在的目录。`pstack-zh/README.md`
 *    里写 `node scripts/gen.mjs` 指的是**仓库根**的 `scripts/`，按文档目录去解析必然查不到——
 *    于是链接还是灰的。既然猜不准，就别猜：命令整段保持纯文本。
 *
 * 判据（只影响**行内代码**这一处，正文裸文字本来就不认空格）：
 *   · 整段没有空白 ⇒ 就是它自己；
 *   · 有空白且**首段像一个命令**（小写开头、只含字母数字与 `. + -`，没有分隔符）
 *     ⇒ 判定为命令，返回 `null`（不加链接）；
 *   · 否则（首段里有 `/`，或首段是 `My` 这种不像命令的词）⇒ 整段当"带空格的路径"，
 *     D485 那条边界不受影响。
 */
function codePathCandidate(code: string): string | null {
  const trimmed = code.trim()
  if (!/\s/.test(trimmed)) return trimmed
  const tokens = trimmed.split(/\s+/)
  const first = tokens[0] ?? ''
  // 命令名：小写开头、只含字母数字与 `+ . -`（`node`、`npm`、`pnpm`、`uvx`…），且无分隔符
  const looksLikeCommand = /^[a-z][a-z0-9+.-]*$/.test(first)
  return looksLikeCommand ? null : trimmed
}

/** 单条路径的长度上限（超过就不是路径了，是整段文字）。 */
const FILE_PATH_MAX = 200

/**
 * 路径后面的**行号后缀**：`path:12`、`path:12:5`、`path#L12`、`path#L12-L20`。
 *
 * ★★ D465（使用者："`skills-draft/llm-explainer-video/SKILL.md:1` 这个路径打不开"）：
 * 行内代码是把**整段**当路径用的，所以 `…/SKILL.md:1` 连 `:1` 一起进了请求
 * ⇒ 后端答"文件不存在：…SKILL.md:1"。行号是**给人看的定位**，不是文件名的一部分，
 * 打开时要去掉、显示时留着。
 */
const LINE_SUFFIX_RE = /^([\s\S]*?)((?::\d+(?::\d+)?)|(?:#L\d+(?:-L?\d+)?))$/

/** 把 `path:12` 拆成路径、后缀与**行号**（没有行号时 `line` 为 `null`）。 */
function splitLineSuffix(text: string): { path: string; suffix: string; line: number | null } {
  const m = LINE_SUFFIX_RE.exec(text)
  if (m === null) return { path: text, suffix: '', line: null }
  const suffix = m[2] ?? ''
  /**
   * `文件路径:1` 常常就是文件名本身的一部分（尤其是版本号、副本名），不能再把它
   * 当成“跳到第一行”。地址仍然去掉后缀，以免文件不存在；但不携带行号，FileViewer
   * 就会停在默认的渲染视图。显式的 `#L1` 与其它行号后缀保持原有行为。
   */
  if (suffix === ':1') return { path: m[1] ?? '', suffix, line: null }
  const digits = /\d+/.exec(suffix)
  return { path: m[1] ?? '', suffix, line: digits === null ? null : Number(digits[0]) }
}

const HTML_FILE_RE = /\.(?:html?|xhtml)$/i

/**
 * HTML 链接里的 hash 是渲染页的锚点，不是源码行号。
 *
 * 例：`report.html#L40` 应当打开渲染页并把 `#L40` 交给 iframe；`SKILL.md#L40`
 * 仍按代码行号打开原文。两条语义不能混用，否则 HTML 页面里的导航会进入源码面。
 */
function splitFileTarget(text: string): {
  path: string
  suffix: string
  line: number | null
  fragment: string | null
} {
  const hash = text.indexOf('#')
  if (hash > 0) {
    const path = text.slice(0, hash)
    if (HTML_FILE_RE.test(path)) {
      return { path, suffix: text.slice(hash), line: null, fragment: text.slice(hash) }
    }
  }
  return { ...splitLineSuffix(text), fragment: null }
}

/**
 * ★★ D482（使用者："之前开发的 FileViewer 显示是否无法和 windows 兼容"）：
 * **分隔符两种都认**（`/` 与 `\`）。
 *
 * 为什么：Windows 上的 agent 写路径就是 `scripts\tts.py` 这个样子，而识别只用 `/`
 * 的话它们**一律不可点**（实测：连候选都收不到，存在性也就从来不查）。
 * 约定：**认的时候两种都收，往下走之前统一成 `/`**（`normalizeSeparators()`）——
 * daemon 的对外契约本来就是 `/`（`platform-compat.md` §4），所以 `href`、
 * `data-file-path`、候选、`exists` 请求里都只出现 `/`。
 */
const SEP = '[\\\\/]'
/** 路径本体（**带目录**）：`a/b.md`、`videos\x\out\captions.srt`——扩展名任意。 */
/**
 * 绝对路径的前缀：`/`（POSIX）、`C:\`（Windows 盘符）、`\\server`（UNC）。
 *
 * ★★ D484：模型（尤其 Windows 上）常常直接写全路径，只认相对路径的话它们一律不可点。
 */
const ABS_PREFIX = `(?:${SEP}?[A-Za-z]:${SEP}|${SEP}{1,2})`
/**
 * 段名字符：**不能用 `\w`**——它只含 ASCII，而中文文件名（`演讲的本质是输出.md`）是常态。
 * 这里排除"文件名里不可能出现的东西"：空白、两种分隔符、以及 Windows 的保留字符。
 */
/**
 * 段名里**不该出现**的字符：空白、两种分隔符、Windows 保留字符，以及**中英文标点**。
 *
 * ⚠️ 标点必须排除：段名用"否定类"是为了认中文文件名（`\w` 只有 ASCII），但一旦把
 * 标点也放进来，`来源：raw/clips/a.md` 会被整段吞成一条路径（`来源：` 里的全角冒号
 * 不在原来的排除表里）——实测就是这么坏的。
 */
const SEG_EXCLUDE = `\\s/\\\\:*?"<>|,;'!?：，。；！？、「」『』（）【】《》“”‘’`
const SEG_NAME = `[^${SEG_EXCLUDE}]+`
const FILE_PATH_BODY = `(?:${ABS_PREFIX})?(?:${SEG_NAME}${SEP})+${SEG_NAME}\\.[A-Za-z0-9]{1,12}`
/** 裸文件名（第一层）：`SKILL.md`——扩展名要有出处（列表），否则 `Node.js` 会变链接。 */
const FILE_PATH_BARE_BODY = `${SEG_NAME}\\.(?:${MEDIA_DOC_EXTS})`
/** 正文里认的裸文件名：只要文档类扩展名。 */
const FILE_PATH_BARE_DOC_BODY = `${SEG_NAME}\\.(?:${DOC_EXTS})`

/**
 * ★★ D485（使用者："不会是空格的问题"）：**带定界符**的场合（行内代码、markdown 链接）
 * 允许路径里有空格——Windows 上 `E:/u/CR Robot - Auto_Verfiy.pptx` 这种名字是常态。
 *
 * 只在这一档放宽：正文文字里的"看起来像路径"不做空格识别（一句普通英文里有空格，
 * 放宽会把整句吞成链接）。
 */
/** 带定界符那一档要**允许空格**，所以排除表里去掉 `\s`。 */
const SEG_EXCLUDE_SP = SEG_EXCLUDE.replace('\\s', '')
const SEG_NAME_SP = `[^${SEG_EXCLUDE_SP}]+`
const FILE_PATH_SPACED_BODY = `(?:${ABS_PREFIX})?(?:${SEG_NAME_SP}${SEP})+${SEG_NAME_SP}\\.[A-Za-z0-9]{1,12}`
const FILE_PATH_SPACED_RE = new RegExp(
  `^(?:${FILE_PATH_SPACED_BODY}|${SEG_NAME_SP}\\.(?:${MEDIA_DOC_EXTS}))$`,
  'i',
)
/** 目录：`a/b`、`a`、`E:/u/x`——**不要求扩展名**（结尾斜杠已经由调用方剥掉）。 */
const DIR_PATH_SPACED_RE = new RegExp(`^(?:${ABS_PREFIX})?${SEG_NAME_SP}(?:${SEP}${SEG_NAME_SP})*$`, 'i')

/**
 * ★ D485：markdown 链接的目标。
 *
 * 支持 CommonMark 的尖括号形式 `[说明](<带 空格的 路径>)`——这是**写带空格路径的
 * 正确姿势**；原来的正则 `[^)\s]+` 一遇空格就整条不匹配，于是不仅链接没了，后面
 * 那段文字还会被"正文文字识别"咬掉一截（实测：`…- Auto_Verfiy.pptx>` 变成一个
 * 指向 `Auto_Verfiy.pptx` 的**错误**链接）。
 */
const MD_LINK_RE = /\[([^\]]+)\]\(\s*(<[^<>\n]*>|[^)\s]+)\s*\)/g
/**
 * 判"**整段**是不是一条路径"（带 `^…$`）。
 *
 * ⚠️ 必须是整段匹配：第一版用"搜索"式的 `.test()`，于是 `\nvault/a.md\n` 这种
 * 夹着换行的片段也过了（正则从中间找到一段路径就算命中）——代码块里那些被 ``` 包住的
 * 行因此被当成候选路径（D466 收候选时暴露的）。
 */
const FILE_PATH_RE = new RegExp(`^(?:${FILE_PATH_BODY}|${FILE_PATH_BARE_BODY})$`, 'i')
/**
 * 正文文字里扫（带目录的扩展名任意 + 裸名只看文档类）。
 *
 * ⚠️ lookbehind/lookahead 里也带上 `:`：不然 `C:\Users\a.md` 会被从 `Users\a.md`
 * 处咬下一段（前面那个 `:` 不算"粘着字符"），当成一条相对路径。
 */
const FILE_PATH_SCAN = new RegExp(
  `(?<![\\w/.\\-:])(?:${FILE_PATH_BODY}|${FILE_PATH_BARE_DOC_BODY})(?![\\w/.\\-])`,
  'gi',
)

/** 把 `\` 统一成 `/`（对外契约只有一种分隔符，见上面 `SEP` 的注释）。 */
function normalizeSeparators(path: string): string {
  return path.replace(/\\/g, '/')
}

/** 这个片段是不是"看起来像工作目录里的相对路径"。 */
function isRelativeFilePath(token: string, allowSpaces = false): boolean {
  const trimmed = token.trim()
  if (trimmed === '' || trimmed.length > FILE_PATH_MAX) return false
  if (trimmed.includes('\u0000')) return false
  if (!allowSpaces && trimmed.includes(' ')) return false
  /*
   * ★★ D484（使用者："在 windows 上，模型输出了全路径而不是相对路径"）：
   * **绝对路径也认**（`/abs/a.md`、`C:\dir\a.md`、`\\server\share\a.md`）。
   *
   * 能不能打开由 daemon 判；这里只负责认出形状。`..`、绝对路径与 `~` 都交给同一个
   * 读取解析器，界面不再维护另一套边界。
   */
  return (allowSpaces ? FILE_PATH_SPACED_RE : FILE_PATH_RE).test(trimmed)
}


/**
 * 一个目录链接的目标像不像一条**路径**（`pstack-zh`、`docs/zh`、`E:/u/x`）。
 *
 * 与 `isRelativeFilePath` 同一套排除表（分隔符两种都认、允许空格），差别只有一个：
 * **不要求"点 + 扩展名"**——目录本来就没有扩展名。
 * ⚠️ 调用它的地方已经保证了"作者写了结尾的 `/`"（那才是目录的信号）；不要拿它去
 *    认正文里的裸文字，否则 `Node.js` 那类会重新变成链接。
 */
function isRelativeDirPath(token: string): boolean {
  const trimmed = token.trim()
  if (trimmed === '' || trimmed.length > FILE_PATH_MAX) return false
  if (trimmed.includes('\u0000')) return false
  return DIR_PATH_SPACED_RE.test(trimmed)
}

/**
 * 剥离 YAML frontmatter 头块（`---\n…\n---`，只在文件开头）。
 *
 * SKILL.md / 岗位卡这类文件都以 frontmatter 开头——直接渲染全文会把 `---`
 * 渲染成横线、键值行挤成一团（段落内单换行折叠成空格）。预览时剥掉头块只渲染
 * 正文（2026-11 使用者："SKILL.md 的头显示也显示不好，被做成一行了"）。
 *
 * 判据与 `parseAgentDraft` / `splitFrontmatter` 同款：开头 `---` 行 + 后面能
 * 找到第一个 `\n---` 结束行；不匹配就原样返回（普通 markdown 不误伤）。
 */
export function stripFrontmatter(text: string): string {
  const trimmed = text.replace(/^\uFEFF/, '')
  if (!trimmed.startsWith('---')) return text
  const firstNl = trimmed.indexOf('\n')
  if (firstNl < 0) return text
  const end = trimmed.indexOf('\n---', firstNl + 1)
  if (end < 0) return text
  const rest = trimmed.slice(end + 4)
  return rest.startsWith('\n') ? rest.slice(1) : rest
}

/** HTML 转义。**所有**来自输入的文字都要过这一道。 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 这个地址是不是"外部协议"（`http:` / `mailto:` …）。
 *
 * ★★ D469：**不能用 `^[a-z][a-z0-9+.-]*:` 一刀切**——`SKILL.md:5` 这种"文件名 + 行号"
 * 也满足那个形状（大小写不敏感时 `SKILL.md` 就是个"字母 + 点"的串），于是它被当成
 * 一个不认识的协议、整条链接被丢掉（实测：`[说明](SKILL.md:5)` 渲染成纯文字）。
 * 所以改成：只认**白名单**里的协议为外部；黑名单里的明确拒；其余一律当相对路径。
 */
const URL_SCHEMES = /^(https?:|mailto:|tel:)/i
/** 明确危险的协议：绝不进 `href`（白名单之外还要单独拦，防将来放宽时漏）。 */
const DANGEROUS_SCHEMES = /^(javascript|data|vbscript|file|blob|about):/i

/** 只允许这几种协议——`javascript:` 之类直接判不合法。 */
function safeHref(href: string): string | null {
  const trimmed = href.trim()
  if (trimmed === '') return null
  if (URL_SCHEMES.test(trimmed)) return trimmed
  if (DANGEROUS_SCHEMES.test(trimmed)) return null // 危险协议：拒
  return trimmed // 相对路径（含 `a.md:12` 这种"名字里带冒号"的）交给调用方
}

/** 换行占位：`<br>` 翻译成它，最后一步由渲染器自己替换成 `<br>` 标签（安全：
 * 页面里的 `<br>` 永远是渲染器生成的，不是输入的）。 */
const BR_PLACEHOLDER = '\u0000BR\u0000'

/**
 * 白名单翻译（`html: 'allowlist'` 时，在转义**之前**）：把安全标签翻译成等价的
 * markdown 记号，剩下的照常走"摘结构 → 转义 → 拼标签"——页面里不会出现任何
 * 来自输入的 HTML。危险形态（`<script>`、`<img onerror>`、`<a>` 等）不在表里，
 * 继续被转义成文字。
 */
function translateSafeHtml(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, BR_PLACEHOLDER)
    .replace(/&nbsp;/gi, '\u00A0')
    .replace(/<b>/gi, '**')
    .replace(/<\/b>/gi, '**')
    .replace(/<strong>/gi, '**')
    .replace(/<\/strong>/gi, '**')
    .replace(/<i>/gi, '*')
    .replace(/<\/i>/gi, '*')
    .replace(/<em>/gi, '*')
    .replace(/<\/em>/gi, '*')
    .replace(/<s>/gi, '~~')
    .replace(/<\/s>/gi, '~~')
    .replace(/<del>/gi, '~~')
    .replace(/<\/del>/gi, '~~')
    .replace(/<code>/gi, '`')
    .replace(/<\/code>/gi, '`')
    .replace(/<kbd>/gi, '`')
    .replace(/<\/kbd>/gi, '`')
}

function renderInline(text: string, options: MarkdownOptions): string {
  // ══════════════════════════════════════════════════════════════════
  // 顺序很要紧：**先摘出结构，再转义剩下的文字，最后拼我们自己的标签**
  // ══════════════════════════════════════════════════════════════════
  //
  // 第一版是"先把整段转义，再在转义后的文本上拼标签"，于是每一处插回去的
  // 东西都被**二次转义**：
  //
  //   - 行内代码：`<img onerror=x>` 显示成 `&amp;lt;img onerror=x&amp;gt;`
  //   - 图片的 alt：引号变成 `&amp;quot;`
  //
  // 而且图片/链接的 `src`、`href` 也是从**已转义**的文本里取的——路径里带 `&`
  // 会被当成 `&amp;` 交给取文件的接口，于是取不到。这两个 bug 都是测试抓出来的。
  //
  // 现在：结构从**原始文本**里摘出来放进占位符，剩下的文字整体转义，
  // 最后把占位符换成按各自上下文转义好的 HTML。
  const slots: string[] = []
  const stash = (html: string): string => `\u0000S${slots.push(html) - 1}\u0000`

  let work = text

  // 0️⃣ 白名单档：安全 HTML 标签翻译成 markdown 记号（在摘结构之前，所以行内
  //    代码/链接里的内容不受影响；代码块不走本函数，里面的 `<br>` 保持原样）
  if (options.html === 'allowlist') {
    work = translateSafeHtml(work)
  }

  // ① 行内代码：内容按"文本节点"转义
  work = work.replace(/`([^`]+)`/g, (_m, code: string) => {
    /**
     * ★★ D463：行内代码里若是**相对路径**，外面包一层链接（样式仍是 `<code>`）。
     * 这是"路径可点"覆盖面最大的一处——agent 写路径十有八九用反引号括起来。
     */
    if (options.filePaths) {
      // ★ D508：`node scripts/x.mjs` 这种**命令**整段不加链接（判据见 `codePathCandidate`）
      const candidate = codePathCandidate(code)
      if (candidate !== null) {
        // ★ D465：`…/SKILL.md:1` 里的 `:1` 是行号，不是文件名的一部分
        const { path, line, fragment } = splitFileTarget(candidate)
        // ★ D485：行内代码是**有定界符**的，路径里可以有空格
        if (path !== '' && isRelativeFilePath(path, true)) {
          // ★ D482：地址/候选一律 `/`，**显示保留原文**（Windows 上看到的还是 `\`）
          return stash(
            fileLinkHtml(
              normalizeSeparators(path),
              `<code>${escapeHtml(code)}</code>`,
              options.filePaths,
              line,
              null,
              false,
              false,
              fragment,
            ),
          )
        }
      }
    }
    return stash(`<code>${escapeHtml(code)}</code>`)
  })

  // ② 图片：必须在链接之前（否则 `!` 会被留下）
  work = work.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, src: string) => {
    const resolved = options.resolveAsset ? options.resolveAsset(src) : null
    // 取不到地址：原样显示成**文字**（看得出这里本来有张图、路径是什么），
    // 而不是让它被后面的链接正则吃成一个孤零零的 `!`
    if (resolved === null) return stash(escapeHtml(`![${alt}](${src})`))
    return stash(
      `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}" loading="lazy">`,
    )
  })

  // ③ 链接
  work = work.replace(MD_LINK_RE, (_m, label: string, rawHref: string) => {
    // ★ D485：`<…>` 是 CommonMark 里"目标带空格"的写法，解包后再判
    const href = rawHref.startsWith('<') && rawHref.endsWith('>') ? rawHref.slice(1, -1) : rawHref
    const safe = safeHref(href)
    if (safe === null) return stash(escapeHtml(label)) // `javascript:` 之类：只留文字
    /**
     * ★★ D469（使用者："如果 md 里本来就有链接路径，当前是怎么处理的"）：把**相对路径**的
     * markdown 链接并入"自动识别路径"那一套——否则同一个文件有**两种去处**：
     * 链接开新标签页看原文、自动识别的路径在应用内 `FileViewer` 里看（还带行号跳转）。
     *
     * 三条边界：
     *   · `#anchor` / 外部 `http(s)` 一律不动（锚点是本页跳转，外链是别人的站点）；
     *   · **`href` 照旧保留**：中键、右键"复制链接"、或脚本没跑起来时仍然可用——免费的双保险；
     *   · 行号后缀（`…:129`）与自动识别那条走同一个 `splitLineSuffix`。
     */
    // ★ D469：用白名单判"外部协议"（不能用宽松的 `字母+点+冒号` 那条：`SKILL.md:5` 也满足）
    const external = URL_SCHEMES.test(safe)
    if (options.filePaths && !external && !safe.startsWith('#')) {
      const { path, line, fragment } = splitFileTarget(safe)
      /**
       * ★ 2026-12（使用者："有个链接 pstack-zh，无效"）：**目录链接**。
       *
       * 作者写 `[pstack-zh/](pstack-zh/)` 时，路径本体是 `pstack-zh/`——结尾那个 `/`
       * 是"这是一个目录"的唯一信号，而"文件路径"的正则要求**有点 + 扩展名**，于是
       * 它整个掉进"认不出"那一支：链接被降级成**纯文字**（不是链接、点不动）。
       * 现在把"以 `/` 结尾"的也收进来，并标记成 `data-file-dir`——页面据此改成
       * "在系统文件管理器里打开这个子目录"（目录没有原文可看，`/file` 会答"不是一个文件"）。
       */
      const trimmedSlashes = path.replace(/\/+$/, '')
      /*
       * ★★ 2026-12（D504，使用者："发现 pstack-repo/pstack 点进去显示
       *    `{"error":"不是一个文件：pstack-repo/pstack"}`"）：**没有结尾斜杠的目录**
       *    也要认。
       *
       * D501 只认"作者写了结尾 `/`"那一种，而 agent 写链接的常态是
       * `[pstack-repo/pstack](pstack-repo/pstack)`——没有斜杠、也不是文件（`pstack`
       * 没有扩展名）。它于是掉进最后那条兜底：渲染成一个**普通 `<a>`**，href 指向
       * `/file?path=pstack-repo/pstack`，点开就是浏览器里一页 JSON 错误正文。
       *
       * 判据改成"**没有扩展名形状**就当目录"：最后一段不带点（`pstack`、`docs/guide`、
       * `E:/u/x`）⇒ 目录；带点（`a/b.md`、`Node.js`）⇒ 不是目录，照旧走下面文件那一支
       * 或普通链接。这样 `Makefile` 这种**没有扩展名的文件**会被误判成目录——所以页面
       * 那边（`Chat.svelte` 的 `onBubbleClick`）在"打开目录"失败时**回落到查看器**，
       * 两条路都不会变成死点击。
       */
      /*
       * ★★ D505：链接目标允许以 `../` 上溯——文档里的 `[bug fix](../pstack-repo/pstack/x.md)`
       * 是常态（README 里就有一条）。D484 那条"`..` 一律不认"是给**正文裸文字**定的
       * （一句话里的 `..` 不该被吞成路径）；链接目标有定界符，上溯是作者的明确意图。
       * 这里只剥**开头**的 `..`：中间的 `..`（`a/../../x`）仍然不认——那种写法本来就可疑。
       */
      const bareTarget = trimmedSlashes.replace(/^(?:\.\.(?:[\\/]|$))+/, '')
      const lastSegment = bareTarget.slice(bareTarget.lastIndexOf('/') + 1)
      const dirShaped = trimmedSlashes !== path || !lastSegment.includes('.')
      /*
       * `[上一级](../../)` 这种"只有上溯"的目标：剥完前导 `..` 什么都不剩，但它是明确的
       * 目录写法（结尾带 `/`），照样按目录处理——不然它会掉进兜底变成普通链接。
       */
      const isDirTarget = bareTarget === '' ? trimmedSlashes !== '' : isRelativeDirPath(bareTarget)
      if (dirShaped && isDirTarget) {
        const normalized = normalizeSeparators(trimmedSlashes)
        const href = options.resolveAsset ? options.resolveAsset(normalized) : null
        return stash(
          fileLinkHtml(normalized, escapeHtml(label), options.filePaths, null, href, true, true),
        )
      }
      // ★ D485：链接的目标是有定界符的，路径里可以有空格
      // ★ D505：以 `../` 开头的目标按剥掉前导 `..` 之后的形态判（见上面那段）
      if (isRelativeFilePath(bareTarget, true)) {
        // `href` 保留成"真能打开的地址"：作者写的那条（含行号）在 `/file` 上是 404，
        // 所以改用去掉行号的地址 + 页面接管点击跳行。
        // ★ D482：`\` 归一成 `/`（作者在 Windows 上写的 `vault\a.md` 也要能打开）
        const normalized = normalizeSeparators(path)
        const href = options.resolveAsset ? options.resolveAsset(normalized) : null
        return stash(fileLinkHtml(normalized, escapeHtml(label), options.filePaths, line, href, false, true, fragment))
      }
    }
    // ★ D469：`#anchor` 是**本页跳转**——不再被映射成 `/file?path=#…`（那是 404），
    //    也不该带 `target="_blank"`（新标签页里跳不到本页的锚点）。
    if (safe.startsWith('#')) {
      return stash(`<a href="${escapeHtml(safe)}">${escapeHtml(label)}</a>`)
    }
    const resolved = external ? safe : options.resolveAsset ? options.resolveAsset(safe) : null
    if (resolved === null) return stash(escapeHtml(label))
    return stash(
      `<a href="${escapeHtml(resolved)}" target="_blank" rel="noreferrer noopener">` +
        `${escapeHtml(label)}</a>`,
    )
  })

  /*
   * ③.5 普通文本里的路径（D463）：此刻代码块、行内代码、图片与链接都已经换成占位符，
   *     所以这一遍只扫"真正的正文文字"。占位符是 `\u0000<数字>\u0000`，不含 `/`，
   *     路径正则不会咬进去；URL（`https://…`）前面的 `/` 被 lookbehind 挡住。
   */
  if (options.filePaths) {
    const linkify = options.filePaths
    work = work.replace(FILE_PATH_SCAN, (whole: string, at: number) => {
      if (!isRelativeFilePath(whole)) return whole
      /*
       * ★ D467：普通文字里紧跟的 `:129` 也是行号（与行内代码那条同一套后缀规则）。
       * 它**不进链接文字**（链接照旧只包路径），只随 `data-file-line` 交给页面。
       */
      const suffix = /^:\d+(?::\d+)?/.exec(work.slice(at + whole.length))?.[0] ?? ''
      const { line } = splitLineSuffix(`${whole}${suffix}`)
      return stash(
        fileLinkHtml(
          normalizeSeparators(whole),
          escapeHtml(whole),
          linkify,
          line,
        ),
      )
    })
  }

  // ④ 剩下的**文字**整体转义（此刻文本里只剩普通字符与占位符）。
  //    `raw` 档（使用者明示的信任档）：跳过转义，输入里的 HTML 原样进页面。
  let out = options.html === 'raw' ? work : escapeHtml(work)

  // ⑤ 强调。放在转义之后做：`*` `~` 不在转义集合里，而我们的标签是字面量
  out = out
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')

  // ⑥ 放回占位符（里面的内容已经按各自上下文转义过了，**不要再转一次**）
  out = out.replace(/\u0000S(\d+)\u0000/g, (_m, i: string) => slots[Number(i)] ?? '')

  return out
}

const FENCE = /^\s*```(\w*)\s*$/

type ListKind = 'ul' | 'ol'

interface ListMarker {
  indent: number
  kind: ListKind
  number: number | null
  content: string
}

/** 一行是不是列表项；返回的缩进/类型只用于把同一层级的项归成一个列表。 */
function listMarkerAt(line: string): ListMarker | null {
  const match = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/.exec(line)
  if (match === null) return null
  const indentText = match[1] ?? ''
  const marker = match[2] ?? ''
  return {
    indent: indentText.replace(/\t/g, '    ').length,
    kind: /^\d/.test(marker) ? 'ol' : 'ul',
    number: /^\d/.test(marker) ? Number.parseInt(marker, 10) : null,
    content: match[3] ?? '',
  }
}

function leadingIndentOf(line: string): number {
  return (/^[ \t]*/.exec(line)?.[0] ?? '').replace(/\t/g, '    ').length
}

export function renderMarkdown(source: string, options: MarkdownOptions = {}): string {
  // ★ 默认档 = 白名单（2026-11 使用者："默认改成白名单"）。白名单档页面里
  //   仍不出现来自输入的真 HTML，所以默认开不碰安全底线；显式传 `off` 才
  //   回到"一律转义成文字"。
  options = { ...options, html: options.html ?? 'allowlist' }
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const html: string[] = []

  let i = 0

  while (i < lines.length) {
    const line = lines[i]!

    // ── 围栏代码块 ──
    const fence = FENCE.exec(line)
    if (fence) {
      const lang = fence[1] ?? ''
      const body: string[] = []
      i += 1
      while (i < lines.length && !FENCE.test(lines[i]!)) {
        body.push(lines[i]!)
        i += 1
      }
      i += 1 // 跳过收尾的 ```
      const cls = lang ? ` class="lang-${escapeHtml(lang)}"` : ''
      html.push(`<pre><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`)
      continue
    }

    // ── 表格：表头 | 分隔行 | 数据行 ──
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const cellsOf = (row: string): string[] =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim())

      const head = cellsOf(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim() !== '') {
        rows.push(cellsOf(lines[i]!))
        i += 1
      }
      html.push('<table><thead><tr>')
      for (const cell of head) html.push(`<th>${renderInline(cell, options)}</th>`)
      html.push('</tr></thead><tbody>')
      for (const row of rows) {
        html.push('<tr>')
        for (const cell of row) html.push(`<td>${renderInline(cell, options)}</td>`)
        html.push('</tr>')
      }
      html.push('</tbody></table>')
      continue
    }

    // ── 空行 ──
    if (line.trim() === '') {
      i += 1
      continue
    }

    // ── 水平线 ──
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      html.push('<hr>')
      i += 1
      continue
    }

    // ── 标题 ──
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) {
      const level = heading[1]!.length
      html.push(`<h${level}>${renderInline(heading[2]!, options)}</h${level}>`)
      i += 1
      continue
    }

    // ── 引用（连续行合成一个 blockquote）──
    if (/^\s*>\s?/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        body.push(lines[i]!.replace(/^\s*>\s?/, ''))
        i += 1
      }
      html.push(`<blockquote>${renderInline(body.join(' '), options)}</blockquote>`)
      continue
    }

    // ── 列表 ──
    const firstItem = listMarkerAt(line)
    if (firstItem !== null) {
      const baseIndent = firstItem.indent
      const kind = firstItem.kind
      // 每项由若干段落组成，每段再由若干行组成。空行只有在下一条仍是列表项时
      // 才分隔项；后面若还是缩进内容，它就是这一项里的段落间距。
      const items: string[][][] = []
      let paragraphs: string[][] | null = null
      let j = i

      while (j < lines.length) {
        const current = lines[j]!
        const marker = listMarkerAt(current)

        if (marker !== null && marker.indent === baseIndent) {
          if (marker.kind !== kind) break
          paragraphs = [[marker.content]]
          items.push(paragraphs)
          j += 1
          continue
        }

        if (current.trim() === '') {
          let next = j + 1
          while (next < lines.length && lines[next]!.trim() === '') next += 1
          if (next >= lines.length) {
            j = next
            break
          }

          const nextMarker = listMarkerAt(lines[next]!)
          if (nextMarker !== null && nextMarker.indent === baseIndent) {
            j = next
            if (nextMarker.kind === kind) continue
            break
          }

          if (paragraphs !== null && leadingIndentOf(lines[next]!) > baseIndent) {
            paragraphs.push([])
            j = next
            continue
          }

          j = next
          break
        }

        if (paragraphs !== null && leadingIndentOf(current) > baseIndent) {
          paragraphs[paragraphs.length - 1]!.push(current.trimStart())
          j += 1
          continue
        }

        break
      }

      const start = firstItem.number !== null && firstItem.number !== 1 ? ` start="${firstItem.number}"` : ''
      html.push(`<${kind}${start}>`)
      for (const item of items) {
        const itemParagraphs = item
          .map((paragraph) => paragraph.join('\n'))
          .filter((paragraph) => paragraph.trim() !== '')
        if (itemParagraphs.length === 1 && item[0]!.length === 1) {
          html.push(`<li>${renderInline(itemParagraphs[0]!, options)}</li>`)
        } else {
          html.push(`<li>${itemParagraphs.map((paragraph) => `<p>${renderInline(paragraph, options)}</p>`).join('')}</li>`)
        }
      }
      html.push(`</${kind}>`)
      i = j
      continue
    }

    // ── 普通段落：把连续的非空行合成一段（Markdown 的软换行）──
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !FENCE.test(lines[i]!) &&
      !/^(#{1,4})\s+/.test(lines[i]!) &&
      !/^\s*[-*+]\s+/.test(lines[i]!) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]!) &&
      !/^\s*>\s?/.test(lines[i]!)
    ) {
      para.push(lines[i]!)
      i += 1
    }
    // 两个以上空格结尾 = 硬换行
    const text = para
      .map((l) => (l.endsWith('  ') ? `${l.trimEnd()}<br>` : l))
      .join('\n')
    html.push(`<p>${renderInline(text, options)}</p>`)
  }
  // 白名单档的 `<br>` 占位在这里换成渲染器自己的 `<br>`（页面里的 `<br>` 只
  // 可能是渲染器生成的——占位符在转义之后才出现，输入里的 `<br>` 早已是文字）
  return html.join('\n').split(BR_PLACEHOLDER).join('<br>')
}

/**
 * 正文里**可能**会被渲染成文件链接的那些路径（D466）。
 *
 * 用途：聊天页要把"这一条消息里的候选路径"批量问一次后端（存在性），而**不该为了
 * 收集它们先渲染一遍**（渲染要跑完整个 Markdown 流程，而收集只需要两条正则）。
 * 所以把识别规则放在这里共用——渲染与收集**同一处规则**，不会出现"收集到的和渲染出的
 * 不是一个集合"。
 *
 * 只返回路径（去掉了行号后缀），不返回出现位置；顺序按出现顺序去重。
 */
export function candidateFilePaths(text: string): string[] {
  const hits: Array<{ at: number; path: string }> = []
  const push = (raw: string, at: number, allowSpaces = false): void => {
    const { path } = splitFileTarget(raw)
    // ★ D482：候选与渲染同一套口径（`\` 归一成 `/`），否则同一条路径会被查两次、或查错
    if (isRelativeFilePath(path, allowSpaces)) hits.push({ at, path: normalizeSeparators(path.trim()) })
  }
  /*
   * ★★ D478（使用者报的："为什么 `aggregate_benchmark.py` 被加链接了，但点进去却说没找到"）：
   * **先整块抹掉围栏代码**，再扫行内代码。
   *
   * 为什么：围栏的 ``` 与行内代码的 ` 是同一个字符。整段文本直接跑 ``/`([^`]+)`/`` 时，
   * 一次匹配会从围栏的某个反引号一路吞到后面的反引号——于是**围栏之后**那些行内代码
   * （表格里的 `aggregate_benchmark.py` 就是）被整段跳过。
   * 渲染那边不受影响（`renderInline` 是**逐段**跑的、fence 早已被摘走），于是出现
   * "正文里是链接、但存在性检查从来没查过它"——它就一直保持可点，点了才 404。
   */
  const withoutFences = stripFencedBlocks(text)
  /*
   * ★ D485：**markdown 链接的目标优先**（`[说明](<带 空格的 路径>)` 这种）。
   *
   * 不先扫链接的话，`[PPT](<E:/u/CR Robot - Auto_Verfiy.pptx>)` 会被"普通文字"那一遍
   * 咬成 `Auto_Verfiy.pptx`——候选就变成一个**错的**路径（存在性查的是别的东西），
   * 而渲染出来的是正确的那条。两边口径不一致，界面就会出现"这个明明有，却说没有"。
   * 扫完把整条链接抹掉，免得下面的普通文字再咬一遍。
   */
  let rest = withoutFences
  for (const m of withoutFences.matchAll(MD_LINK_RE)) {
    const raw = m[2] ?? ''
    const href = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw
    push(href, m.index ?? 0, true)
    rest = rest.slice(0, m.index ?? 0) + ' '.repeat(m[0].length) + rest.slice((m.index ?? 0) + m[0].length)
  }
  // 行内代码：有定界符 ⇒ 允许空格（D485）
  // ★ D508：与渲染器同一判据——命令（`node scripts/x.mjs`）不是候选路径，别白问一次
  for (const m of rest.matchAll(/`([^`]+)`/g)) {
    const candidate = codePathCandidate(m[1] ?? '')
    if (candidate !== null) push(candidate, m.index ?? 0, true)
  }
  /*
   * 普通文字（与渲染器 step ③.5 同一判据）：把行内代码也抹掉再扫——那部分上面已经
   * 按"行内代码"处理过了，不抹会重复。
   */
  const stripped = rest.replace(/`[^`]+`/g, (m) => ' '.repeat(m.length))
  for (const m of stripped.matchAll(FILE_PATH_SCAN)) push(m[0] ?? '', m.index ?? 0)
  // 按出现位置排序（同一处出现两次只留一次）
  hits.sort((a, b) => a.at - b.at)
  const out: string[] = []
  for (const hit of hits) if (!out.includes(hit.path)) out.push(hit.path)
  return out
}

/**
 * 把围栏代码块（``` / ~~~）整块换成等长空白（**保留换行与长度**，让"位置"不变）。
 *
 * 未闭合的围栏：从它开始到文本末尾都算代码（与渲染器一致）。
 */
function stripFencedBlocks(text: string): string {
  return text
    .replace(/^[ \t]*(?:```|~~~)[\s\S]*?^[ \t]*(?:```|~~~)[^\n]*$/gm, (m) => blank(m))
    .replace(/^[ \t]*(?:```|~~~)[\s\S]*$/m, (m) => blank(m))
}

/** 等长空白（保留换行，位置不乱）。 */
function blank(text: string): string {
  return text.replace(/[^\n]/g, ' ')
}
