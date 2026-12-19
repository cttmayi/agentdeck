/**
 * 代码高亮（highlight.js，**按需注册 + 动态 import**）——从 `FileViewer` 抽出来的
 * 唯一一份（D472）。
 *
 * 为什么要抽：聊天里的 Markdown 代码块此前**完全没有高亮**（`markdown.ts` 只给
 * `<code class="lang-xxx">` 挂了个类名，没人用），而 `FileViewer` 里已经有一套
 * 完整的高亮实现。两处各写一份就会漂——所以这里只留一处，两边都用它。
 *
 * 三条约束（原样从 `FileViewer` 搬过来，都是有理由的）：
 *   · **按需注册**：全量 highlight.js 几百 KB；这一栏要看的基本就这几类语言。
 *   · **认不出来的语言不着色**：硬塞给 `highlightAuto` 会挑一个"最像"的语法，于是
 *     界面用一套**错的**配色讲一件看起来很权威的事。
 *   · **只加标签、不动字符**：高亮输出必须是原文的切片（与 `code-highlight.ts`
 *     同一条纪律），否则"看到的就是我写的那段"不成立。
 */

/** 按需加载的语言表（键 = fenced code 的语言标记）。 */
const LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  python: () => import('highlight.js/lib/languages/python'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  js: () => import('highlight.js/lib/languages/javascript'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  ts: () => import('highlight.js/lib/languages/typescript'),
  json: () => import('highlight.js/lib/languages/json'),
  bash: () => import('highlight.js/lib/languages/bash'),
  shell: () => import('highlight.js/lib/languages/bash'),
  sh: () => import('highlight.js/lib/languages/bash'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  yml: () => import('highlight.js/lib/languages/yaml'),
  xml: () => import('highlight.js/lib/languages/xml'),
  html: () => import('highlight.js/lib/languages/xml'),
  css: () => import('highlight.js/lib/languages/css'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  md: () => import('highlight.js/lib/languages/markdown'),
  scss: () => import('highlight.js/lib/languages/scss'),
  sql: () => import('highlight.js/lib/languages/sql'),
  go: () => import('highlight.js/lib/languages/go'),
  rust: () => import('highlight.js/lib/languages/rust'),
  java: () => import('highlight.js/lib/languages/java'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  php: () => import('highlight.js/lib/languages/php'),
  ini: () => import('highlight.js/lib/languages/ini'),
  plaintext: () => import('highlight.js/lib/languages/plaintext'),
  text: () => import('highlight.js/lib/languages/plaintext'),
  '': () => import('highlight.js/lib/languages/plaintext'),
}

type HljsCore = {
  registerLanguage: (name: string, language: unknown) => void
  highlight: (code: string, options: unknown) => { value: string }
}

let core: HljsCore | null = null
const registered = new Set<string>()

/** 把一段代码染成带 `<span class="hljs-*">` 的 HTML；认不出的语言返回 `null`。 */
export async function highlightCode(code: string, lang: string): Promise<string | null> {
  try {
    if (core === null) {
      const mod = (await import('highlight.js/lib/core')) as unknown as { default: HljsCore }
      core = mod.default
    }
    if (core === null) return null
    const load = LOADERS[lang]
    if (load === undefined) return null
    if (!registered.has(lang)) {
      const mod = (await load()) as { default: unknown }
      core.registerLanguage(lang, mod.default)
      registered.add(lang)
    }
    return core.highlight(code, { language: lang, ignoreIllegals: true }).value
  } catch {
    return null
  }
}
