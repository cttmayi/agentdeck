/**
 * 编排代码的高亮（极简、零依赖）——纯函数，可单测。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么自己写，而不是引一个编辑器库
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的要求是"编排代码的显示要像专业编辑器那样有高亮"。但本项目的硬约束是
 * **离线可用、没有 CDN 依赖**（页面跑在 127.0.0.1 上），而 CodeMirror / Monaco
 * 都是几百 KB 起、还要维护主题与中文输入法的细节。
 *
 * 编排代码只有几十行，语法也是我们自己定的（六个原语 + 普通 JS）。所以这里做一个
 * **行内高亮 + textarea 叠层**（`CodeEditor.svelte`）：
 *   · 底下一层 `<pre>` 画带颜色/加粗的 token；
 *   · 上面一层透明文字、可见光标的 `<textarea>` 负责真正的输入；
 *   · 两层用**同一套字体度量与 `white-space: pre`**，所以字符位置逐字对齐。
 *
 * ⚠️ 顺序是硬规则（与 `markdown.ts` 同一条纪律）：**先转义、再包标签**。
 *    反过来（先包标签再整段转义）会把我们自己生成的 `<span>` 也转义掉；
 *    而"不转义直接拼"会让代码里的 `<` 变成标签——那是 XSS 入口，与 Markdown 渲染器
 *    踩过的坑一模一样。
 *
 * ⚠️ 高亮**只是显示**：输出永远是从原文里切出来的片段，一个字都不许增删——
 *    否则"看到的就是我写的那段"这件事就不成立了（与文件查看器的"原文逐字"同一条）。
 */

/** 编排里会用到的 JS 关键字（够用就好，不追求完整）。 */
const KEYWORDS = new Set([
  'await',
  'const',
  'let',
  'var',
  'return',
  'if',
  'else',
  'for',
  'while',
  'of',
  'in',
  'function',
  'new',
  'typeof',
  'try',
  'catch',
  'finally',
  'throw',
  'async',
  'true',
  'false',
  'null',
  'undefined',
])

/** 直接认作"函数名"的那几个原语（高亮成强调色，读代码时一眼看到流程骨架）。 */
const PRIMITIVES = new Set(['agent', 'gate', 'flow', 'parallel', 'loop', 'route'])

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const span = (cls: string, text: string): string =>
  `<span class="tok-${cls}">${escapeHtml(text)}</span>`

/**
 * 这个位置的 `/` 是**正则开头**还是**除号**？
 *
 * 判法：看它前面最近的那个**非空白字符**——
 *   · 什么也没有 / 是运算符或开括号（`( [ { , ; : = ! & | ? + - * % ~ ^ < >`）⇒ 正则；
 *   · 是标识符/数字/`)`/`]`/引号收尾 ⇒ 除号（`a / b`、`f() / 2`）；
 *   · 是标识符，但那个词是"后面能接表达式"的关键字（`return` / `typeof` / `case` …）⇒ 正则。
 *
 * 这是极简高亮器能做到的最好口径：宁可把某个怪写法当除号（少上色），
 * 也不能把整段代码当字符串（那正是这一版要修的错）。
 */
const REGEX_AFTER_CHAR = new Set(['(', '[', '{', ';', ',', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '~', '^', '<', '>'])
const REGEX_AFTER_WORD = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'instanceof', 'throw',
  'else', 'do', 'yield', 'await',
])
const WORD_CHAR = /[A-Za-z0-9_$]/

function 可以起正则(code: string, slashAt: number): boolean {
  let k = slashAt - 1
  while (k >= 0 && /[ \t]/.test(code[k]!)) k -= 1
  if (k < 0) return true
  const prev = code[k]!
  if (prev === '\n') return true
  if (REGEX_AFTER_CHAR.has(prev)) return true
  if (!WORD_CHAR.test(prev)) return false
  let start = k
  while (start >= 0 && WORD_CHAR.test(code[start]!)) start -= 1
  return REGEX_AFTER_WORD.has(code.slice(start + 1, k + 1))
}

/**
 * 把一段 JS 变成带 `<span class="tok-*">` 的 HTML（**已经转义过**）。
 *
 * 认这几类：行注释 / 块注释 / 正则字面量 / 字符串（含模板串）/ 数字 / 关键字 / 原语名 / 标点。
 *
 * ★ 2026-11（D313）**正则字面量必须单独认**——不认就会撞下面这个真事：
 *
 * ```js
 * const 全文 = … .replace(/[*_`]/g, '')      // 字符类里有一个反引号
 * const 末次 = [...全文.matchAll(/结论\s*:\s*(不通过|…)/g)].at(-1)?.[1]
 * ```
 *
 * 第一版不认正则：扫到 `/` 当标点、接着在字符类里撞见那个 **反引号**，把它当成
 * **模板串的开头**——于是一路找到**下一个**反引号（那是下面 prompt 里的 `${…}` 模板）
 * 才收尾，中间十几行全被画成字符串。使用者看到的就是"` 之后开始高亮就乱了"。
 * 字符一个没丢（只错颜色），所以原有那两条判据全绿——**这正是"只量逐字"的盲区**。
 *
 * 认不出来的按普通文本输出——**宁可少上色，也不要把字符吞掉或挪位**。
 */
export function highlightJs(code: string): string {
  const out: string[] = []
  let i = 0
  const push = (text: string) => {
    if (text !== '') out.push(escapeHtml(text))
  }
  while (i < code.length) {
    const ch = code[i]!
    const next = code[i + 1]

    // 行注释：// 到行尾
    if (ch === '/' && next === '/') {
      const end = code.indexOf('\n', i)
      const stop = end < 0 ? code.length : end
      out.push(span('comment', code.slice(i, stop)))
      i = stop
      continue
    }
    // 块注释：/* … */（没闭合就一直画到末尾——宁可整段灰掉，也不要循环出去）
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2)
      const stop = end < 0 ? code.length : end + 2
      out.push(span('comment', code.slice(i, stop)))
      i = stop
      continue
    }
    /*
     * ★ D313 正则字面量：多了一个分支，就为了"字符类里的反引号/引号不许被当成字符串开头"。
     *   扫法：`\\` 转义跳两格；`[...]` 里 `/` 是普通字符；字符串外的 `/` 收尾；后面跟 flags。
     *   行尾都没闭合 ⇒ 不是正则（退回标点），一个字符也不吞。
     */
    if (ch === '/' && 可以起正则(code, i)) {
      let j = i + 1
      let inClass = false
      let closed = false
      while (j < code.length) {
        const c = code[j]!
        if (c === '\n') break
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          j += 1
          closed = true
          break
        }
        j += 1
      }
      if (closed) {
        while (j < code.length && /[a-z]/.test(code[j]!)) j += 1 // g i m s u y d
        out.push(span('regex', code.slice(i, j)))
        i = j
        continue
      }
      // 没闭合：把那个 `/` 当普通标点（下面的通用分支会处理）
    }
    // 字符串：'…' / "…" / `…`（支持反斜杠转义；没闭合就到行尾，避免吞掉整个文件）
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1
      while (j < code.length) {
        const c = code[j]!
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === ch) {
          j += 1
          break
        }
        if (c === '\n' && ch !== '`') break // 单/双引号不跨行
        j += 1
      }
      out.push(span('string', code.slice(i, Math.min(j, code.length))))
      i = Math.min(j, code.length)
      continue
    }
    /*
     * 数字：**一个字面量就是一个 token**。
     *   ★ D314：原来只吃 `[0-9._]`，于是 `0.5e3` 被切成 `0.5` + `e3`、`0x1F` 被切成 `0` + `x1F`
     *   ——对照判据（hljs）当场报「hljs 说是 number、我们漏了」才发现。顺手把这几种补全：
     *   指数（`1e3` / `0.5e3` / `2E+10`）、十六/二/八进制前缀、BigInt 的 `n` 尾巴。
     */
    if (/[0-9]/.test(ch) && !/[A-Za-z0-9_$.]/.test(code[i - 1] ?? '')) {
      let j = i + 1
      if (ch === '0' && /[xXbBoO]/.test(code[j] ?? '')) {
        j += 1
        while (j < code.length && /[0-9a-fA-F_]/.test(code[j]!)) j += 1
      } else {
        while (j < code.length && /[0-9._]/.test(code[j]!)) j += 1
        if ((code[j] === 'e' || code[j] === 'E') && /[0-9+-]/.test(code[j + 1] ?? '')) {
          j += 1
          if (code[j] === '+' || code[j] === '-') j += 1
          while (j < code.length && /[0-9_]/.test(code[j]!)) j += 1
        }
      }
      if (code[j] === 'n') j += 1 // BigInt：`1500n`
      out.push(span('number', code.slice(i, j)))
      i = j
      continue
    }
    // 标识符：关键字 / 原语 / 其它
    if (/[A-Za-z_$\u4e00-\u9fff]/.test(ch)) {
      let j = i + 1
      while (j < code.length && /[A-Za-z0-9_$\u4e00-\u9fff]/.test(code[j]!)) j += 1
      const word = code.slice(i, j)
      if (PRIMITIVES.has(word)) out.push(span('primitive', word))
      else if (KEYWORDS.has(word)) out.push(span('keyword', word))
      else push(word)
      i = j
      continue
    }
    push(ch)
    i += 1
  }
  return out.join('')
}
