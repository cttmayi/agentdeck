/**
 * `agentdeck/d-number`：注释里引用的 **`D###` 必须真的存在于决策记录**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这条规则存在（它是本仓库唯一的"决策漂移"探测器）
 * ══════════════════════════════════════════════════════════════════
 *
 * 仓库里注释的主要防复发手段就是引用决策编号："这里为什么这么写？见 D475"。
 * 实测这些引用有 **3800+ 处**，而 `docs/srs/requirements.md` §16 是**手写**的、
 * 按编号顺序追加的。于是有一类静默腐坏：
 *
 *   · 写注释时引用了 `D477`，但那一版规划后来改号 / 合并 / 没落地；
 *   · 或者手滑多写/少写一位数字（这类错看起来完全像真的）；
 *   · 症状是**读者按编号去文档里找不到任何东西**，然后以为自己找错了地方——
 *     和 `tests/doc-code-index.test.ts` 抓的那类"代码索引指向不存在的文件"是同一个病。
 *
 * 它现在**零违规**（3872 处引用全部能对上号），所以这条规则的成本是"以后再也不会坏"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 口径
 * ══════════════════════════════════════════════════════════════════
 *
 *   · 只认**注释**（`//` 与 `/* *\/`）——字符串里的 `D3` 是库名，不是决策；
 *   · `.svelte` 的模板注释（`<!-- … -->`）单独扫一遍：`svelte-eslint-parser` 不把
 *     它们交给 `getAllComments()`（实测），而本仓库模板里引用决策编号是常态，
 *     不补这一半就有一半的引用没人看；
 *   · 编号形状 `D<1–4 位数字>`，子修订（`D69.12`、`D435 修订七`）取**基数** `D69` / `D435`；
 *   · 紧跟着 `.字母` 的**不认**（`D3.js`、`D3.py` 是库/文件名，不是决策编号）；
 *   · `requirements.md` 里出现的每个 `D###` 都算"存在"（那张表本身就是权威）。
 *
 * 合法豁免：`// eslint-disable-next-line agentdeck/d-number`（比如注释里真要提 `D3.js`）。
 */

import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUIREMENTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs/srs/requirements.md')

/** 编号提到别处去数，读一次就够（一次 lint 进程里文档不会变）。 */
let known = null

/** 统一成 `/` 分隔，免得 Windows 上判错后缀。 */
function normalizePath(filename) {
  return filename.split('\\').join('/')
}

function knownDecisions() {
  if (known !== null) return known
  const text = readFileSync(REQUIREMENTS, 'utf8')
  known = new Set([...text.matchAll(/\bD(\d{1,4})\b/g)].map((m) => m[1]))
  return known
}

/**
 * 注释里的一个编号：`D` + 1–4 位数字，可选子修订 `.数字`，
 * 且**后面不是字母/点**（排掉 `D3.js` 这种）。
 */
const DECISION = /\bD(\d{1,4})(?:\.\d+)?(?![\w.])/g

/** 在注释文本里算出某个偏移对应的行列（注释可能多行）。 */
function positionOf(comment, index) {
  const before = comment.value.slice(0, index)
  const lines = before.split('\n')
  const block = comment.type === 'Block'
  const startLine = comment.loc.start.line + lines.length - 1
  const last = lines[lines.length - 1] ?? ''
  const startColumn = lines.length === 1 ? comment.loc.start.column + last.length + (block ? 2 : 2) : last.length
  return { line: startLine, column: startColumn }
}

/** 模板注释：`<!-- … -->`（非贪婪，跨行）。 */
const TEMPLATE_COMMENT = /<!--([\s\S]*?)-->/g

/** 文件里的偏移 → 行列（模板注释要报在原文位置上）。 */
function pointAt(text, offset) {
  const before = text.slice(0, offset)
  const lines = before.split('\n')
  return { line: lines.length, column: (lines[lines.length - 1] ?? '').length + 1 }
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '注释里引用的 D 编号必须存在于 docs/srs/requirements.md §16（决策记录只能有一个出处）',
    },
    schema: [],
    messages: {
      unknown:
        '注释引用了 {{id}}，但 docs/srs/requirements.md 里没有这个编号——按找不到的编号去翻文档只会浪费时间：要么把决策补进 §16，要么把引用改成正确的编号',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    const decisions = knownDecisions()
    const filename = normalizePath(context.filename ?? context.getFilename())
    const report = (id, loc) => {
      context.report({ loc, messageId: 'unknown', data: { id } })
    }
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          DECISION.lastIndex = 0
          for (const match of comment.value.matchAll(DECISION)) {
            const base = match[1]
            if (decisions.has(base)) continue
            const index = match.index ?? 0
            report(`D${base}`, positionOf(comment, index))
          }
        }
        // 模板注释（只有 .svelte 有这一层）
        if (extname(filename) !== '.svelte') return
        let text
        try {
          text = readFileSync(filename, 'utf8')
        } catch {
          // 读不到就只报脚本里的注释（这条规则不该因为一个 I/O 失败而中断整个 lint）
          return
        }
        TEMPLATE_COMMENT.lastIndex = 0
        for (const block of text.matchAll(TEMPLATE_COMMENT)) {
          const body = block[1] ?? ''
          const offset = block.index ?? 0
          DECISION.lastIndex = 0
          for (const match of body.matchAll(DECISION)) {
            const base = match[1]
            if (decisions.has(base)) continue
            const at = pointAt(text, offset + 4 + (match.index ?? 0))
            report(`D${base}`, at)
          }
        }
      },
    }
  },
}

export default rule
