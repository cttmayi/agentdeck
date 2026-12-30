/**
 * 把**已经渲染进 DOM 的 Markdown** 再升一级（D472 / D471）：
 *
 *   ① 代码块上色（`highlight.js`，按需加载，见 `highlight.ts`）；
 *   ② ```mermaid 代码块**画成图**（惰性 `import("mermaid")`，不进主包）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是"渲染之后再加工"，而不是在 `renderMarkdown()` 里做
 * ══════════════════════════════════════════════════════════════════
 *
 * `renderMarkdown()` 是**纯同步函数**（返回一段 HTML 字符串给 `{@html}`），
 * 而高亮要 `import()`、mermaid 要异步渲染。把异步塞进纯函数会把"渲染"变成
 * 有副作用、依赖磁盘/网络的活儿——那正是这个仓库反复避免的东西。
 * 所以分工是：**纯函数出 HTML，这里在挂载后把静态块升级**（幂等，可重复调用）。
 *
 * ══════════════════════════════════════════════════════════════════
 * Mermaid 的三条护栏（D471 定下的，缺一不可）
 * ══════════════════════════════════════════════════════════════════
 *
 *   ① **安全**：mermaid 出的是 SVG，可能带 `<a>` / 外链 / 脚本。`securityLevel: 'strict'`
 *      之外，这里**再过一遍**白名单清洗（`sanitizeMermaidSvg`）——与本仓库
 *      "先摘结构 → 再转义 → 最后拼标签、raw HTML 一律不认"同一条纪律。
 *   ② **主题**：`theme: 'base'` + 从 CSS 令牌（`--text` / `--line` / `--accent` …）
 *      取 `themeVariables`。不这么做，暗色主题下会冒出白底黑字的图。
 *   ③ **语法错要留住原文**：画不出来时**保留原代码块**并附一句「第 N 行…」，
 *      绝不把内容吃掉（图没画出来，但源码还在）。
 *
 * `data-*` 标记（`data-enhanced` / `data-mermaid-state`）保证**幂等**：聊天页每次
 * 状态变化都会重跑，重复加工不能把已经画好的图再画一遍。
 */

import { highlightCode } from './highlight.ts'
import { openMermaidZoom } from './mermaid-zoom.ts'
import { get } from 'svelte/store'
import { t } from './locale.ts'

/**
 * 已经加工过的代码块标记（幂等）。
 *
 * ⚠️ 用 `getAttribute`/`setAttribute` 而**不是** `dataset`：`dataset` 的键是"去掉
 * `data-` 前缀的驼峰名"，写 `dataset['data-enhanced']` 会得到属性 `data-data-enhanced`
 * ——于是"加工过没有"这道判据**永远不命中**，同一块会被反复加工（D472 实测发现）。
 */
const DONE_ATTR = 'data-enhanced'

export type ShellBlockKind = 'shell' | 'powershell' | 'cmd'

const SHELL_BLOCK_KINDS: Record<string, ShellBlockKind> = {
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  powershell: 'powershell',
  pwsh: 'powershell',
  cmd: 'cmd',
  bat: 'cmd',
  shellscript: 'shell',
}

export function shellBlockKindForLanguage(language: string): ShellBlockKind | null {
  return SHELL_BLOCK_KINDS[language.trim().toLowerCase()] ?? null
}

function isDone(el: HTMLElement): boolean {
  return el.getAttribute(DONE_ATTR) === '1'
}

function markDone(el: HTMLElement): void {
  el.setAttribute(DONE_ATTR, '1')
}

function addCommandAction(pre: HTMLElement, language: string): void {
  if (pre.closest('[data-command-execution]') === null) return
  const shell = shellBlockKindForLanguage(language)
  if (shell === null || pre.nextElementSibling?.classList.contains('code-command-bar') === true) {
    return
  }
  const bar = document.createElement('div')
  bar.className = 'code-command-bar'
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'btn btn--secondary btn--sm'
  button.dataset['commandRun'] = shell
  button.textContent = get(t)('markdown.runCommand')
  button.title = get(t)('markdown.runCommandHint')
  bar.append(button)
  const block = document.createElement('div')
  block.className = 'code-command-block'
  pre.insertAdjacentElement('beforebegin', block)
  block.append(pre, bar)
}

/**
 * 从 mermaid 的 SVG 里**剔掉**不该进 DOM 的东西（护栏①的第二道）。
 *
 * 即便 `securityLevel: 'strict'` 已经做了大部分，这一步仍然保留：
 * 它不依赖第三方库的版本行为，且是**看得见、可单测**的一道。
 */
export function sanitizeMermaidSvg(svg: string): string {
  return svg
    // 脚本 / 事件属性 / javascript: 协议
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(['"])\s*javascript:[^'"]*\2/gi, '$1=$2#$2')
    // 外链：图里不需要（点了会离开应用；要打开文件请用正文里的路径链接）
    .replace(/<a\b[\s\S]*?<\/a\s*>/gi, (m) => m.replace(/<\/?a\b[^>]*>/gi, ''))
}

/**
 * 流程图的方向声明那一行：`flowchart TD` / `graph LR` / `flowchart BT` …
 *
 * ⚠️ 只认**行首**且紧跟方向的形态（`m` 标志）。不能全文替换 `TD`——图里可能真有
 * 一个叫 `TD` 的节点（`A[TD] --> B`），全文替换会把它也改了。
 */
const DIRECTION_LINE = /^(\s*)(flowchart|graph)(\s+)(TD|TB|BT|LR|RL)\b/m

/** 这段源码有没有可切换的方向（只有流程图类有；时序图/饼图没有这个概念）。 */
export function hasFlowDirection(source: string): boolean {
  return DIRECTION_LINE.test(source)
}

/** 读出声明的方向（`TD` / `LR` …）；没有就 `null`。 */
export function readFlowDirection(source: string): string | null {
  return DIRECTION_LINE.exec(source)?.[4] ?? null
}

/**
 * ★★ D474（使用者："流程图有可能横向放吗？" → 选乙）：把**声明行**的方向换成 `LR`。
 *
 * 只是**显示**上的重排：原文一个字不动（切回「源码」看到的还是作者写的 `TD`），
 * 所以这条按钮可以随便点，不会改坏内容。
 */
export function toHorizontal(source: string): string {
  return source.replace(DIRECTION_LINE, (_m, indent: string, kind: string, gap: string) => `${indent}${kind}${gap}LR`)
}

/**
 * ★★ D477（使用者："增加 2 个，横、纵，表示强制横或者纵"）：把声明行换成**纵向**。
 *
 * 为什么需要它：作者可能本来就写的 `LR`（横向），而你想看竖直排版时「原版」帮不上忙。
 * 与 `toHorizontal` 对称：同样只动声明行、原文不动。
 */
export function toVertical(source: string): string {
  return source.replace(DIRECTION_LINE, (_m, indent: string, kind: string, gap: string) => `${indent}${kind}${gap}TD`)
}

/** 一次渲染的 id 前缀（mermaid 要求页面内唯一）。 */
let seq = 0

type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void
  render: (id: string, text: string) => Promise<{ svg: string }>
}

let mermaidApi: MermaidApi | null = null
/** 初始化的那一刻用的是哪套主题——主题换了要重画（护栏②）。 */
let initializedFor: string | null = null

/** 从 CSS 令牌读出当前主题下该用的配色。 */
function themeSignature(): string {
  const style = getComputedStyle(document.documentElement)
  return ['--text', '--line', '--bg', '--surface', '--accent'].map((t) => style.getPropertyValue(t).trim()).join('|')
}

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value === '' ? fallback : value
}

async function mermaidFor(): Promise<MermaidApi> {
  const signature = themeSignature()
  if (mermaidApi !== null && initializedFor === signature) return mermaidApi
  const mod = (await import('mermaid')) as unknown as { default: MermaidApi }
  mermaidApi = mod.default
  mermaidApi.initialize({
    startOnLoad: false,
    // ① 安全：不允许 mermaid 自己插链接/脚本
    securityLevel: 'strict',
    // ② 主题：从令牌来，跟随亮/暗
    theme: 'base',
    themeVariables: {
      background: token('--bg', '#ffffff'),
      primaryColor: token('--surface', '#ffffff'),
      primaryTextColor: token('--text', '#111111'),
      primaryBorderColor: token('--line', '#dddddd'),
      lineColor: token('--line', '#dddddd'),
      secondaryColor: token('--surface', '#f5f5f5'),
      tertiaryColor: token('--bg', '#fafafa'),
      fontFamily: token('--font-sans', 'system-ui'),
    },
  })
  initializedFor = signature
  return mermaidApi
}

/**
 * 把容器里所有"还没加工过"的代码块升一级。**幂等**：重复调用只处理新的那些。
 *
 * @param root  渲染出来的 Markdown 容器（`{@html}` 的宿主）
 */
export async function enhanceMarkdown(root: HTMLElement | null): Promise<void> {
  if (root === null) return
  /*
   * ★ D472：**主题换了要重画**。图一旦画成 SVG，配色就固化在里面了；不重画的话
   * 切到暗色主题后会是"深色背景上的深色字"。判据是令牌签名（`themeSignature()`）。
   * 原文一直在（`pre[hidden]`），所以重画不需要重新解析 Markdown。
   */
  const signature = themeSignature()
  if (root.dataset['mermaidTheme'] === undefined) root.dataset['mermaidTheme'] = signature
  else if (root.dataset['mermaidTheme'] !== signature) {
    root.dataset['mermaidTheme'] = signature
    await rerenderFigures(root)
  }
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code')]
  for (const code of blocks) {
    if (isDone(code)) continue
    const pre = code.parentElement
    if (pre === null) continue
    const lang = /(?:^|\s)lang-([\w-]*)/.exec(code.className)?.[1] ?? ''
    // ② mermaid：画成图（画不出来就保持原样 + 一句说明）
    if (lang.toLowerCase() === 'mermaid') {
      markDone(code)
      await renderMermaid(pre, code.textContent ?? '')
      continue
    }
    addCommandAction(pre, lang)
    // ① 其余语言：上色（认不出就保持原样，那一块本来就该是纯文本）
    const html = await highlightCode(code.textContent ?? '', lang.toLowerCase())
    if (html !== null) code.innerHTML = html
    markDone(code)
  }
}

/**
 * 一块 ```mermaid：画成 SVG 插进 DOM。
 *
 * 失败时调用方（`enhanceMarkdown`）保留原 `<pre>`——这里只追加一句说明，
 * 说明里带**行号**（护栏③：语法错要指出位置，否则使用者只能盯着源码猜）。
 */
/**
 * 一块 ```mermaid：画成图，并给它一个**图 / 源码**切换条（D473）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有切换条（使用者："缺少原文和渲染的切换方法"）
 * ══════════════════════════════════════════════════════════════════
 *
 * 图能看但改不了、也复制不了源码；而"这段到底写了什么"在排查与复用的时候同样重要。
 * 这与 `FileViewer` 的「渲染 / 原文」是同一件事，所以做成同一种形状（两颗小按钮、
 * 默认显示"成品"那一面）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么图放在一个**限高可滚**的框里（使用者："感觉有点高"）
 * ══════════════════════════════════════════════════════════════════
 *
 * 一张竖排 10 个节点的流程图有 1000px 高——它会把整段对话顶得很长，而它多数时候
 * 只是"扫一眼结构"。所以给画布**限高**（`--mermaid-max-h`，见 app.css），超出就
 * **在图内部纵向滚动**：文字保持原尺寸（比"整体缩小到看不清"好），消息也不再被一张
 * 图撑开。
 *
 * 原文**不删、只 `hidden`**：① 切换条要能切回去；② 主题变化要按原文重画
 * （见 `rerenderFigures`）。删了就只能刷新页面。
 */
/**
 * 方向的四档：`auto` = 平台按高度决定；`original` = 作者写的方向；
 * `horizontal` / `vertical` = **强制**横 / 纵（D477）。
 *
 * 为什么"原版"与"强制"都要有：作者的声明可能是 `LR`，那时"原版"就是横的，
 * 想看竖直排版只能靠"强制纵"；反过来也一样。
 */
type MermaidDir = 'auto' | 'original' | 'horizontal' | 'vertical'

/**
 * 画完一张图之后**量出来的两件事**（D489）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么必须量 `scale`，不能只量 `overflow`
 * ══════════════════════════════════════════════════════════════════
 *
 * 画布里的 `svg` 写的是 `max-width: 100%`，而 mermaid 给的根元素是 `width: 100%`
 * ⇒ **宽了就被等比压小**：自然宽 4722px 的横图塞进 860px 的画布，缩放比 0.18，
 * 16px 的字变成 **2.9px**。
 *
 * D475 的自动判据只看 `overflow`（画布要不要纵向滚），于是这种"又矮又糊"的横图
 * 被判成"放得下 ⇒ 更好"——使用者看到的正是那一版：「自动现在它被改成横向，但这样
 * 被压缩很小」。尺寸是同一张 25 步流程图实测的：
 *
 *     竖版 TD  557 × 3206，缩放 1.00 ⇒ 16px 字，画布要滚 7.9 屏
 *     横版 LR 4722 ×  440，缩放 0.18 ⇒ **2.9px 字**，画布不用滚
 *
 * 所以"高度"只回答了一半的问题：**看得清吗**要靠 `scale` 回答。
 */
export type FigureMeasure = {
  /** 画布要不要纵向滚（= 它会把整段对话顶长） */
  overflow: boolean
  /** 图在画布里**实际**占的高度（缩放后，px） */
  height: number
  /** 实际缩放比（1 = 原尺寸；< 1 = 被压小了，越小越看不清字） */
  scale: number
}

/**
 * 「更清楚」的判据（D489）：缩放比至少好这么多才算**明显**更清楚。
 *
 * 为什么不是"好一点点就换"：0.95 → 0.97 这种 2% 的差别肉眼看不出来，但一张图换个
 * 方向可能长出几千像素——为了看不见的 2% 换掉整段排版不值得。
 */
const LEGIBLE_GAIN = 0.1

/**
 * 缩放比的容差：两次测量的噪声（滚动条宽度、亚像素取整）不许被当成"谁更清楚"。
 */
const SCALE_NOISE = 0.01

/**
 * 自动档"要不要换成另一个方向"（D489 修的判据）。
 *
 * 三种情形，按优先级：
 *   ① 另一个方向**明显更清楚**（缩放比 ≥ 原版 + 10%）⇒ 换，哪怕更长。图看不清时，
 *      "矮"没有任何价值——画布本来就能滚。
 *   ② 两个方向的缩放比**差不多**（差在 1% 噪声内）⇒ 谁矮用谁（这是 D475 的原意）。
 *   ③ 另一个方向**更糊** ⇒ 不换。这一条就是这次修掉的东西：它把 2.9px 那一版挡掉。
 */
export function preferOtherDirection(authored: FigureMeasure, other: FigureMeasure): boolean {
  const gain = other.scale - authored.scale
  if (gain >= LEGIBLE_GAIN) return true
  if (gain < -SCALE_NOISE) return false
  return !other.overflow || other.height < authored.height
}

/** 把一段源码画进画布，并量出"放不放得下 + 被压到多小"。 */
async function paintInto(canvas: HTMLElement, source: string): Promise<FigureMeasure> {
  const api = await mermaidFor()
  seq += 1
  const { svg } = await api.render(`mermaid-${String(seq)}`, source)
  canvas.innerHTML = sanitizeMermaidSvg(svg)
  // 读 scrollHeight/clientHeight 会强制一次同步布局；一次切换最多量两次，可接受
  const height = canvas.scrollHeight
  const figure = canvas.querySelector('svg')
  let drawn = 1
  let figureHeight = height
  if (figure !== null) {
    figureHeight = figure.getBoundingClientRect().height
    /*
     * 自然宽取自 `viewBox`（mermaid 根元素上的 `max-width` 正是它），实际宽取自
     * 渲染后的矩形——两者之比就是"字被缩到多少"。少数图表类型没有 `viewBox`，
     * 那时拿不到自然尺寸 ⇒ 记 1（当成没被缩），宁可不动也不乱判。
     */
    const box = figure.viewBox.baseVal
    const shown = figure.getBoundingClientRect().width
    if (box.width > 0 && shown > 0) drawn = shown / box.width
  }
  return { overflow: height > canvas.clientHeight + 8, height: figureHeight, scale: drawn }
}

/**
 * 作者的声明方向是横的（`LR` / `RL`）时，"另一个方向"是**竖**的。
 *
 * 为什么要有这一半：D475 之前只会 `TD ⇒ LR`。可作者完全可能本来就写 `LR`，
 * 那时 `toHorizontal` 等于没改（同一张图白画一次），而真正该比较的是竖版。
 */
function otherDirection(source: string): string {
  const declared = readFlowDirection(source)
  return declared === 'LR' || declared === 'RL' ? toVertical(source) : toHorizontal(source)
}

/**
 * 按档位把图画好（D475 的算法就在这里，判据由 D489 修过）。
 *
 * **自动**：先按作者方向画；**既不用滚、又没被压小**就完事（多数图走到这里，不会多画一次）。
 * 否则再画一次另一个方向：明显更清楚、或差不多清楚但更省高度就换（见 `preferOtherDirection`）。
 * 于是"自动"永远不会比"原版"更差——它要么不动，要么换成**不更糊且更矮**的那个。
 */
async function layoutCanvas(canvas: HTMLElement, source: string, dir: MermaidDir): Promise<void> {
  /*
   * ⚠️ 重入保护：这一趟会连画 1–2 张图（每次都是 `await`），期间可能又被触发一次
   * （窗口缩放、主题切换）。两趟并发会互相覆写画布，实测能把内容画没。
   * 所以同一块画布上"正在排"时不重复进入——正在排的那一趟结束时的结果就是最新的。
   */
  if (canvas.dataset['layoutBusy'] === '1') return
  canvas.dataset['layoutBusy'] = '1'
  try {
    await layoutCanvasOnce(canvas, source, dir)
  } finally {
    canvas.dataset['layoutBusy'] = ''
  }
}

async function layoutCanvasOnce(canvas: HTMLElement, source: string, dir: MermaidDir): Promise<void> {
  // ★ D477：强制档直接画，不measure、不比较——"我就要横的/纵的"
  if (dir === 'horizontal') {
    await paintInto(canvas, toHorizontal(source))
    return
  }
  if (dir === 'vertical') {
    await paintInto(canvas, toVertical(source))
    return
  }
  const authored = await paintInto(canvas, source)
  if (dir === 'original' || !hasFlowDirection(source)) return
  const other = otherDirection(source)
  if (other === source) return
  /*
   * ★★ D489：**没有改进空间就不画第二张**。原来的条件是"不用滚就不看别的"，
   * 现在要加上"也没被压小"——否则"又矮又糊"的横图会被判成更好（见 `FigureMeasure`）。
   */
  if (!authored.overflow && authored.scale >= 1 - SCALE_NOISE) return
  const flipped = await paintInto(canvas, other)
  if (preferOtherDirection(authored, flipped)) return
  await paintInto(canvas, source) // 另一个方向并不更好 ⇒ 老老实实按作者写的方向
}


/**
 * 一块 ```mermaid：画成图，并给它「图 / 源码」「自动 / 原版」两组开关。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有「自动 / 原版」（使用者："加一个算法，自动判断横放纵放，原则是
 * 不要让高度影响其他文字的阅读；UI 上 2 个选择：自动、原版"）
 * ══════════════════════════════════════════════════════════════════
 *
 * 竖排的流程图（`flowchart TD`）常常上千像素高：即便画布限高可滚，它仍然把回复
 * 顶得很长，翻页时"图比正文还长"。而**同一张图横过来往往矮得多**——所以默认走
 * 「自动」：竖着放进画布需要滚动、而横着不用滚时，就横过来。
 *
 * 判据只用**量出来的真实尺寸**，不猜节点数（D475 定的骨架，D489 修了量什么）：
 *   ① 先按作者写的方向画一次，量两件事：画布要不要滚、**图被压到多小**；
 *   ② 既不用滚、也没被压小 ⇒ 就按作者的来（多数图都在这条路上，不会多画一次）；
 *   ③ 否则再画一次另一个方向，按 `preferOtherDirection` 决定要不要换成它：
 *      **明显更清楚就换（哪怕更长），更糊就绝不换**，差不多清楚时谁矮用谁。
 * 这样"自动"永远不会比「原版」更差：它要么不动，要么换成不更糊且更矮的那个。
 *
 * ⚠️ D489 之前 ③ 只看高度。一张 25 步的流程图横过来"放得下"（高 80px），但那是因为
 *   它被从 4722px 压到了 860px：**16px 的字变成了 2.9px**（实测）。矮，但没法看。
 *   放大看的那条后路是「点击图 ⇒ 浮层里按原尺寸拖动看」（`mermaid-zoom.ts`）。
 *
 * 「原版」= 就用作者写的方向。原文一个字不动（切「源码」看到的还是 `TD`）。
 */
async function renderMermaid(pre: HTMLElement, source: string): Promise<void> {
  const wrap = document.createElement('div')
  wrap.className = 'mermaid-block'
  try {
    /*
     * ★★ D481（使用者："这几个按钮在框外面，放里面去，不占高度位置；另外自动和原版是一组、
     * 其他是一组，现在界面看不出来"）：工具栏**浮在图框的右上角**（绝对定位，不占布局高度），
     * 并按语义分成**三组**、组间一条竖线：
     *   · 面切换：图 / 源码
     *   · 方向策略：自动 / 原版
     *   · 强制方向：横 / 纵
     */
    const bar = document.createElement('div')
    bar.className = 'mermaid-bar'
    const faceGroup = document.createElement('span')
    faceGroup.className = 'mermaid-group'
    const diagramBtn = document.createElement('button')
    diagramBtn.type = 'button'
    diagramBtn.className = 'btn btn--ghost btn--sm'
    diagramBtn.dataset['mermaidFace'] = 'diagram'
    diagramBtn.textContent = get(t)('markdown.mermaidDiagram')
    const sourceBtn = document.createElement('button')
    sourceBtn.type = 'button'
    sourceBtn.className = 'btn btn--ghost btn--sm'
    sourceBtn.dataset['mermaidFace'] = 'source'
    sourceBtn.textContent = get(t)('markdown.mermaidSource')
    faceGroup.append(diagramBtn, sourceBtn)
    bar.append(faceGroup)

    const canvas = document.createElement('div')
    canvas.className = 'mermaid-canvas'


    /*
     * 「自动 / 原版」——只有流程图类才有方向这个概念（时序图给这两颗没有意义）。
     * 标签说"这一档是什么"，`aria-pressed` 说"现在选的是哪一档"。
     */
    let mode: MermaidDir = 'auto'
    const repaint = async (): Promise<void> => {
      try {
        await layoutCanvas(canvas, source, mode)
      } catch {
        // 重画失败就保留当前那张图（比换成一条错误提示好）
      }
    }
    if (hasFlowDirection(source)) {
      /*
       * ★★ D477：四档互斥——自动 / 原版 / 横 / 纵。
       * 「自动」按高度决定；「原版」用作者写的方向；「横 / 纵」是**强制**（不再量高度）。
       * 四档都只影响**显示**：切「源码」看到的永远是作者写的原文。
       */
      const choices: Array<{ dir: MermaidDir; label: string }> = [
        { dir: 'auto', label: get(t)('markdown.mermaidAuto') },
        { dir: 'original', label: get(t)('markdown.mermaidOriginal') },
        { dir: 'horizontal', label: get(t)('markdown.mermaidForceH') },
        { dir: 'vertical', label: get(t)('markdown.mermaidForceV') },
      ]
      const strategyGroup = document.createElement('span')
      strategyGroup.className = 'mermaid-group'
      const forceGroup = document.createElement('span')
      forceGroup.className = 'mermaid-group'
      const buttons = choices.map(({ dir, label }) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'btn btn--ghost btn--sm'
        btn.dataset['mermaidDir'] = dir
        btn.textContent = label
        btn.addEventListener('click', () => {
          mode = dir
          paintDir()
          void repaint()
        })
        // 「自动 / 原版」= 让平台或作者决定；「横 / 纵」= 人强制指定
        if (dir === 'auto' || dir === 'original') strategyGroup.append(btn)
        else forceGroup.append(btn)
        return btn
      })
      bar.append(strategyGroup, forceGroup)
      const paintDir = (): void => {
        for (const [i, btn] of buttons.entries()) {
          const active = choices[i]?.dir === mode
          btn.classList.toggle('active', active)
          btn.setAttribute('aria-pressed', String(active))
        }
        wrap.dataset['mermaidDir'] = mode
      }
      paintDir()
    }

    // 默认看图；点「源码」把原文放出来、图收起来（两面对齐同一处空间，不跳动）
    const showFace = (face: 'diagram' | 'source'): void => {
      canvas.hidden = face !== 'diagram'
      pre.hidden = face !== 'source'
      diagramBtn.classList.toggle('active', face === 'diagram')
      sourceBtn.classList.toggle('active', face === 'source')
      diagramBtn.setAttribute('aria-pressed', String(face === 'diagram'))
      sourceBtn.setAttribute('aria-pressed', String(face === 'source'))
    }
    diagramBtn.addEventListener('click', () => showFace('diagram'))
    sourceBtn.addEventListener('click', () => showFace('source'))

    wrap.append(bar, canvas)
    // 源码面也在这块里显示，同一个浮动工具栏会盖住第一行 ⇒ 给它让位（见 app.css）
    pre.classList.add('mermaid-source')
    pre.setAttribute('hidden', '')
    pre.after(wrap)
    wrap.after(pre)
    showFace('diagram')

    /*
     * ★★ D489（乙）：**点图看大图**。
     *
     * 为什么必须有这条后路：正文宽度定死后，比画布宽的图只能被等比压小（25 个节点的
     * 流程图横过来压成 0.18 倍 = 字剩 2.9px），而竖过来又高得要滚 8 屏。这是算术，
     * 排版算法救不回来，只能给一个"要看就放大"的出口（见 `mermaid-zoom.ts`）。
     *
     * 键盘也要能开：画布本身可聚焦（`role="button"` + Enter/Space），否则"点开"这件事
     * 只有鼠标使用者够得着。
     */
    const openZoom = (): void => {
      if (canvas.hidden) return
      const figure = canvas.querySelector('svg')
      if (figure instanceof SVGSVGElement) openMermaidZoom(figure)
    }
    canvas.classList.add('is-zoomable')
    canvas.tabIndex = 0
    canvas.setAttribute('role', 'button')
    canvas.setAttribute('aria-label', get(t)('markdown.mermaidZoomOpen'))
    canvas.addEventListener('click', (event) => {
      /*
       * 点在**滚动条**上不算要放大——那张 3206px 高的竖图正需要拖它看
       * （`clientWidth/Height` 不含滚动条，所以"落在右下这条带子里"就是滚动条）。
       */
      const rect = canvas.getBoundingClientRect()
      if (event.clientX - rect.left > canvas.clientWidth) return
      if (event.clientY - rect.top > canvas.clientHeight) return
      openZoom()
    })
    canvas.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      openZoom()
    })

    /*
     * ★ D475：**只在窗口尺寸变化时**重新判断，而不是观察画布自己。
     *
     * 为什么不能用 `ResizeObserver` 盯画布：换方向会改变画布要不要出滚动条，
     * 滚动条一出现 `clientWidth` 就少十几像素 ⇒ 又触发一次 ⇒ 再换方向……实测
     * 会来回抖 200 多次（把内容都抖没了）。窗口尺寸是外部事件，不会自我反馈。
     */
    const onResize = (): void => {
      if (mode !== 'auto' || canvas.hidden) return
      void repaint()
    }
    if (hasFlowDirection(source)) {
      let timer: ReturnType<typeof setTimeout> | null = null
      const debounced = (): void => {
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(onResize, 250)
      }
      window.addEventListener('resize', debounced)
      // 节点被移出文档时解绑（换对话、切页签都会发生）
      wrap.addEventListener('DOMNodeRemovedFromDocument' as never, () => {
        window.removeEventListener('resize', debounced)
      })
    }

    /*
     * ★ D481：让位高度**量出来**再交给 CSS——工具栏里有几颗按钮、文案多长都会影响它的
     * 高度，写死一个数就会在某些语言/字数下盖住图的第一行（或白留一大块空白）。
     * 用自定义属性传下去，画布与源码面共用同一个值。
     */
    wrap.style.setProperty('--mermaid-bar-h', `${String(bar.offsetHeight + 8)}px`)

    /*
     * 首次绘制：画布必须**已经在文档里**才能量出 `clientHeight`（宽度决定换行、
     * 也决定"要不要横过来"），所以放在插入之后。
     * ⚠️ 失败时把原文放回来（`pre.hidden` 撤掉）——护栏③：画不出来也不能把内容吃掉。
     */
    try {
      await layoutCanvas(canvas, source, mode)
    } catch (err) {
      pre.removeAttribute('hidden')
      canvas.remove()
      throw err
    }
  } catch (err) {
    // 护栏③：原文留着，再补一句"画不出来、在哪一行"
    const note = document.createElement('div')
    note.className = 'mermaid-error'
    const message = err instanceof Error ? err.message : String(err)
    // `t` 是 store（标记里用 `{$t}`）；库层取值要 unpublish 一次（`get`）
    note.textContent = get(t)('markdown.mermaidFailed', { error: message.split('\n')[0] ?? message })
    pre.after(note)
  }
}

/**
 * 主题变了：把已经画出来的图**按原文重画一遍**（原文在 `pre[hidden]` 里）。
 *
 * 只动 `.mermaid-figure` 的内容，不动原文与标记——所以这一步也是幂等的。
 */
async function rerenderFigures(root: HTMLElement): Promise<void> {
  const codes = [...root.querySelectorAll<HTMLElement>('pre[hidden] > code.lang-mermaid')]
  for (const code of codes) {
    const block = code.parentElement?.previousElementSibling
    if (!(block instanceof HTMLElement)) continue
    const canvas = block.querySelector<HTMLElement>('.mermaid-canvas')
    if (canvas === null) continue
    /*
     * ★ D475：主题重画要**沿用用户当前那一档**——「原版」就按作者方向、重画一次；
     * 「自动」则重跑一遍判断（换主题不改变结论，但重新量一次最稳，且能吃到新配色）。
     */
    const dir: MermaidDir = block.dataset['mermaidDir'] === 'original' ? 'original' : 'auto'
    try {
      await layoutCanvas(canvas, code.textContent ?? '', dir)
    } catch {
      // 重画失败就保留原来那张图（比换成一条错误提示好）
    }
  }
}

/**
 * Svelte action：挂在 Markdown 容器上，内容一出现就加工。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么还要 MutationObserver（不只是 `update`）
 * ══════════════════════════════════════════════════════════════════
 *
 * `{@html}` 的内容**晚于** action 的首次调用到达（子组件的 mount 在父元素 action
 * 之后；实测：首发调用时那一格里 `pre > code` 一个都没有，只有后续 update 才看到）。
 * 只靠 `update` 的话，只有当"渲染版本号"变化时才补一次——于是聊天里那些**内容不变**
 * 的气泡永远等不到加工（D472 实测：页面上 `data-enhanced` 一个都没有、代码块仍是
 * 纯文本）。
 *
 * 所以这里两手都做：
 *   · 首次调用后**排一次微任务**（同一 tick 里子组件就挂完了）；
 *   · 再挂一个 `MutationObserver` 盯子树变化（换对话、流式输出、切主题都会动 DOM）——
 *     内容变了就再扫一遍。加工是**幂等**的（`data-enhanced`），重复扫只多一次查询。
 *
 * 参数 `version` 只用来触发 `update`（Svelte 在参数变化时调它），不参与判断。
 */
export function enhanceMarkdownAction(
  node: HTMLElement,
  version = 0,
): { update: () => void; destroy: () => void } {
  let alive = true
  let queued = false

  const run = (): void => {
    if (!alive || queued) return
    queued = true
    // 微任务里跑：让同一次渲染里的子组件先挂完（`{@html}` 的内容就在那里）
    queueMicrotask(() => {
      queued = false
      if (alive) void enhanceMarkdown(node)
    })
  }

  const observer = new MutationObserver(() => run())
  observer.observe(node, { childList: true, subtree: true, characterData: true })
  run()
  void version

  return {
    update() {
      run()
    },
    destroy() {
      alive = false
      observer.disconnect()
    },
  }
}
