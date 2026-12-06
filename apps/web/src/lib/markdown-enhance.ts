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

/** 已经加工过的代码块标记（幂等）。 */
const DONE = 'data-enhanced'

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
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code')]
  for (const code of blocks) {
    if (code.dataset[DONE] === '1') continue
    const pre = code.parentElement
    if (pre === null) continue
    const lang = /(?:^|\s)lang-([\w-]*)/.exec(code.className)?.[1] ?? ''
    // ② mermaid：画成图（画不出来就保持原样 + 一句说明）
    if (lang.toLowerCase() === 'mermaid') {
      code.dataset[DONE] = '1'
      await renderMermaid(pre, code.textContent ?? '')
      continue
    }
    // ① 其余语言：上色（认不出就保持原样，那一块本来就该是纯文本）
    const html = await highlightCode(code.textContent ?? '', lang.toLowerCase())
    if (html !== null) code.innerHTML = html
    code.dataset[DONE] = '1'
  }
}

/**
 * 一块 ```mermaid：画成 SVG 插进 DOM。
 *
 * 失败时调用方（`enhanceMarkdown`）保留原 `<pre>`——这里只追加一句说明，
 * 说明里带**行号**（护栏③：语法错要指出位置，否则使用者只能盯着源码猜）。
 */
async function renderMermaid(pre: HTMLElement, source: string): Promise<void> {
  const host = document.createElement('div')
  host.className = 'mermaid-figure'
  try {
    const api = await mermaidFor()
    seq += 1
    const { svg } = await api.render(`mermaid-${String(seq)}`, source)
    host.innerHTML = sanitizeMermaidSvg(svg)
    pre.replaceWith(host)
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
 * Svelte action：挂在 Markdown 容器上，参数变化时重新加工。
 *
 * 参数用"渲染版本号"（聊天页在重渲染/主题切换时 +1）：加工是幂等的，
 * 所以频繁调用只是多扫一遍 DOM，不会把已画好的图再画一次。
 */
export function enhanceMarkdownAction(node: HTMLElement, _version = 0): { update: () => void } {
  // `_version` 只用来**触发**重新扫描（Svelte 的 action 在参数变化时调 `update`）；
  // 加工本身幂等，所以多扫一遍只是多走一次 DOM 查询。
  void _version
  void enhanceMarkdown(node)
  return {
    update() {
      void enhanceMarkdown(node)
    },
  }
}
