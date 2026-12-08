/**
 * 附加检查：**探针用到的类名必须在产品里存在**（`agentdeck/probe-selector`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么它不是 ESLint 规则
 * ══════════════════════════════════════════════════════════════════
 *
 * 选择器写在 `tools/layout-probe/probe.html` 里——那是 **HTML**，ESLint 不解析它。
 * 而这条检查的价值不在"语法"，在"**跨文件的命名对不上**"：探针 `querySelector('.conv-row')`
 * 去量一个产品里早已改名的类 ⇒ **量不到**，而"量不到"与"不满足"在报告里长得一样
 * （这正是本仓库最讨厌的形状：判据还在，但它已经不管事了）。
 *
 * 所以它是"附加检查"（`run.mjs` 统一汇总与记基线，与 ESLint 规则共用同一份棘轮）：
 *
 *   · 从 `probe.html` 里取 `querySelector / querySelectorAll` 的**静态字面量**实参；
 *   · 抽出类名（`.xxx`），与产品语料比对——语料 = `app.css` + 每个 `.svelte` 的 `<style>`
 *     + 标记里的 `class="…"` / `class:xxx` / `class={…}`；
 *   · 找不到 ⇒ 报（消息里给出"这个类名在产品里不存在"）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 两个刻意的"不看"
 * ══════════════════════════════════════════════════════════════════
 *
 * ⓪ **同一行写了 `probe-allow-retired` 的跳过**：探针里有一类判据是**反向**的——
 *    "退场的东西不许以别的名字长回来"（`newtask.retiredUi` 数 `.chain-step` 必须为 0、
 *    `defaultAgent.rowHasNoToggle` 数 `.default-toggle` 必须为 0、智能体页的 hero 已经退场
 *    所以事实值是 `NO-HERO`）。这些选择器**本来就该查不到东西**，规则若不给出口就会逼人
 *    把它们删掉——那是把判据撤了。
 *
 * ① **不看带 `${…}` 的模板选择器**：`[data-skill-row="${created.id}"]` 里的 `.id`
 *    是代码不是类名。动态选择器无法静态判定，跳过（并把数量如实报在输出里）。
 * ② **不看 `[data-*]` 属性**：本仓库的属性名常常是**拼出来的**
 *    （`CandidateCard.svelte` 里 `data-${kind}-candidate-name` 的 spread），静态扫不到；
 *    而且探针会自己注入夹具页面，夹具属性不属于产品。只钉类名这一条干净信号。
 *
 * ⚠️ 首次落地时的产出：**20 个类名在产品里已经不存在**，全都指向 **2026-11 退场的功能**
 *    （动作/工具包 `.action-perms`、审核链 `.chain-step / .step-review`、岗位线 `.role-line`，
 *    以及列表行统一成 `.list-row` 之前的 `.conv-row / .wf-row / .sched-row`）。
 *    那是**探针侧的历史包袱**（判据还在、但不量任何东西），记进基线作为待清理项，
 *    而不是把规则放宽——放宽了以后同类问题就又看不见了。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const PROBE = 'tools/layout-probe/probe.html'
const PRODUCT_ROOTS = ['apps', 'packages']

/** 产品语料：类名塞进一个 Set（一次扫描，进程内复用）。 */
let corpus = null

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      walk(full, out)
    } else if (/\.(svelte|css)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

function productClasses() {
  if (corpus !== null) return corpus
  corpus = new Set()
  const add = (text) => {
    for (const m of text.matchAll(/\.([a-zA-Z][\w-]*)/g)) corpus.add(m[1])
  }
  for (const root of PRODUCT_ROOTS) {
    for (const file of walk(root, [])) {
      const text = readFileSync(file, 'utf8')
      if (file.endsWith('.css')) {
        add(text)
        continue
      }
      // `.svelte`：`<style>` 里的规则 + 标记里的 class 写法
      for (const m of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) add(m[1] ?? '')
      for (const m of text.matchAll(/class="([^"]*)"/g)) {
        for (const token of (m[1] ?? '').split(/\s+/)) if (token !== '' && !token.includes('{')) corpus.add(token)
      }
      for (const m of text.matchAll(/class:([\w-]+)=/g)) if (m[1] !== undefined) corpus.add(m[1])
      /*
       * 类名常常**经 prop 传进来**（`<ListRow rowClass="conv-row">`，组件里写
       * `class="list-row {rowClass}"`）。只扫 `class="…"` 会把 `.conv-row` / `.wf-row`
       * 这类判成"产品里不存在"——实测第一次落地就是这么误报的。所以凡是以 `Class`
       * 结尾的属性，它的字符串值也当类名收进来。
       */
      for (const m of text.matchAll(/\b\w*[Cc]lass="([^"]*)"/g)) {
        for (const token of (m[1] ?? '').split(/\s+/)) if (token !== '' && !token.includes('{')) corpus.add(token)
      }
      for (const m of text.matchAll(/class=\{?['"`]([^'"`}]*)['"`]/g)) {
        for (const token of (m[1] ?? '').split(/\s+/)) if (token !== '') corpus.add(token)
      }
    }
  }
  return corpus
}

/** 反向判据的标记：写了它的那一行连同选择器一起豁免（必须写明为什么，见文件头 ⓪）。 */
const ALLOW_MARKER = 'probe-allow-retired'

/** 把 HTML 里的 `querySelector*('…')` 字面量实参摘出来（带行号）。 */
function selectorsOf(html) {
  const out = []
  const call = /querySelector(?:All)?\(\s*(['"`])((?:\\.|(?!\1)[^\\])*?)\1/g
  const lines = html.split('\n')
  for (const match of html.matchAll(call)) {
    const quote = match[1]
    const selector = match[2] ?? ''
    const line = html.slice(0, match.index ?? 0).split('\n').length
    // 反向判据：这一行明说了"查不到才对"
    if ((lines[line - 1] ?? '').includes(ALLOW_MARKER)) continue
    // 带插值的模板选择器：`.foo` 与 `#bar` 都可能是代码，整条跳过
    if (quote === '`' && selector.includes('${')) continue
    out.push({ selector, line })
  }
  return out
}

/**
 * `probeFile` 只为可测性留的口：默认就是仓库里那一份（唯一的真实用法）。
 */
export async function check({ probeFile = PROBE } = {}) {
  const html = readFileSync(probeFile, 'utf8')
  const known = productClasses()
  const findings = []
  for (const { selector, line } of selectorsOf(html)) {
    const seen = new Set()
    for (const match of selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) {
      const name = match[1]
      if (name === undefined || seen.has(name)) continue
      seen.add(name)
      if (known.has(name)) continue
      findings.push({
        rule: 'agentdeck/probe-selector',
        file: probeFile,
        line,
        // 指纹用"类名 + 选择器"，类名一样的不同选择器算两处（清理时要逐个看）
        snippet: `${name}|${selector}`,
        message:
          `探针用 \`.${name}\` 去量元素，但产品里没有这个类名——` +
          '这条判据量不到任何东西（"量不到"和"不满足"在报告里长得一样）→ ' +
          '要么把选择器改成现在的类名，要么这条判据该删；产品里改名了就把探针跟上',
      })
    }
  }
  return findings
}
