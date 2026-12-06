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

function isDone(el: HTMLElement): boolean {
  return el.getAttribute(DONE_ATTR) === '1'
}

function markDone(el: HTMLElement): void {
  el.setAttribute(DONE_ATTR, '1')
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
async function renderMermaid(pre: HTMLElement, source: string): Promise<void> {
  const wrap = document.createElement('div')
  wrap.className = 'mermaid-block'
  try {
    const api = await mermaidFor()
    seq += 1
    const { svg } = await api.render(`mermaid-${String(seq)}`, source)

    const bar = document.createElement('div')
    bar.className = 'mermaid-bar'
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
    bar.append(diagramBtn, sourceBtn)

    /*
     * ★★ D474：**横向 / 纵向**（只有流程图类有方向这个概念）。
     * 点一下把源码**声明行**的方向换成 `LR` 重画；再点回到作者写的方向。
     * 原文一个字不动（切「源码」看到的还是 `TD`），所以这一颗可以随便点。
     */
    let horizontal = false
    if (hasFlowDirection(source)) {
      const flipBtn = document.createElement('button')
      flipBtn.type = 'button'
      flipBtn.className = 'btn btn--ghost btn--sm'
      flipBtn.dataset['mermaidFlip'] = '1'
      const paintFlip = (): void => {
        // 标签说的是"点了会变成什么"，`aria-pressed` 说的是"现在是不是横的"
        flipBtn.textContent = get(t)(horizontal ? 'markdown.mermaidVertical' : 'markdown.mermaidHorizontal')
        flipBtn.classList.toggle('active', horizontal)
        flipBtn.setAttribute('aria-pressed', String(horizontal))
        wrap.dataset['mermaidFlip'] = horizontal ? '1' : ''
      }
      flipBtn.addEventListener('click', () => {
        horizontal = !horizontal
        paintFlip()
        void repaint()
      })
      bar.append(flipBtn)
      paintFlip()
    }

    const canvas = document.createElement('div')
    canvas.className = 'mermaid-canvas'
    canvas.innerHTML = sanitizeMermaidSvg(svg)

    /** 按当前方向重画一张（把画布内容换掉，DOM 位置不动）。 */
    const repaint = async (): Promise<void> => {
      try {
        const api2 = await mermaidFor()
        seq += 1
        const { svg: next } = await api2.render(
          `mermaid-${String(seq)}`,
          horizontal ? toHorizontal(source) : source,
        )
        canvas.innerHTML = sanitizeMermaidSvg(next)
      } catch {
        // 重画失败就保留当前那张图（比换成一条错误提示好）
      }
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
    pre.setAttribute('hidden', '')
    pre.after(wrap)
    wrap.after(pre)
    showFace('diagram')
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
    // ★ D474：用户手动切过「横向」的，重画时也要保持横向（否则一切主题就打回原样）
    const source = code.textContent ?? ''
    const text = block.dataset['mermaidFlip'] === '1' ? toHorizontal(source) : source
    try {
      const api = await mermaidFor()
      seq += 1
      const { svg } = await api.render(`mermaid-${String(seq)}`, text)
      canvas.innerHTML = sanitizeMermaidSvg(svg)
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
