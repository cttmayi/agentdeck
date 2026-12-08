/**
 * 附加检查：**探针量了却没人读的事实**（`agentdeck/probe-fact-unused`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（仓库里已经亲口记过这个教训）
 * ══════════════════════════════════════════════════════════════════
 *
 * 探针（`tools/layout-probe/probe.html`）在浏览器里量出一堆 `facts['a.b']`，由
 * `run.mjs` 的判据按 `key` 读走。两边是**手写对着的字符串**——于是有一类静默空洞：
 * 事实量了、判据没有；或者判据删了、事实还留着。
 *
 * 这不是猜测，`run.mjs` 自己写着（D150 顺带补那个空洞时）：
 *
 *   > 这三个事实（`builtinDetailButtons` / `builtinHasRestore` / `builtinHasDelete`）
 *   > 在探针里躺了很久，**没有任何判据读它们**——"断言在，但量不到"正是本仓库最怕的空洞
 *
 * 而**那三个至今仍然没人读**（本次落地时实测）。所以这条规则的产出是**一份真清单**：
 * 610 个事实里有 80 个没有判据引用。
 *
 * ══════════════════════════════════════════════════════════════════
 * 口径与已知的"不算"
 * ══════════════════════════════════════════════════════════════════
 *
 *   · 事实名 = 探针里 `facts['名字'] = …` 左侧的字面量；
 *   · "有人读" = 二者之一：
 *       ① `run.mjs` 里出现同一个字符串（判据的 `key:` 或判据正文里点名——用整串出现
 *          而不是只认 `key:`，有些判据是拿它当输入再算一步的）；
 *       ② **探针内部另有引用**：很多事实会被折进一个合成事实里给人看
 *          （`agents.localSkillAdopt = { 装之前没有: facts['agents.localSkillWasNew'], … }`）。
 *          ⚠️ 这一条是第一版漏掉的：不认它的话，80 条"未读"里有一大半其实是**在用**的，
 *          报出来只会把人赶去删掉有用的东西；
 *   · **跳过 `probe.*` 这类基础设施事实**（探针自身状态、失败计数），它们由探针内部消费。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PROBE = 'tools/layout-probe/probe.html'
const RUNNER = 'tools/layout-probe/run.mjs'

/** 探针里发出的每个事实与它所在的行。 */
function factsOf(html) {
  const out = []
  html.split('\n').forEach((line, index) => {
    for (const m of line.matchAll(/facts\['([\w.]+)'\]/g)) {
      if (m[1] !== undefined) out.push({ name: m[1], line: index + 1 })
    }
  })
  return out
}

export async function check() {
  const html = readFileSync(join(ROOT, PROBE), 'utf8')
  const runner = readFileSync(join(ROOT, RUNNER), 'utf8')
  /** 每个名字在探针里出现的总次数（赋值 1 次 + 每处引用各 1 次）。 */
  const occurrences = new Map()
  for (const m of html.matchAll(/facts\['([\w.]+)'\]/g)) {
    const name = m[1]
    if (name !== undefined) occurrences.set(name, (occurrences.get(name) ?? 0) + 1)
  }
  const seen = new Set()
  const findings = []
  for (const fact of factsOf(html)) {
    if (seen.has(fact.name)) continue
    seen.add(fact.name)
    if (fact.name.startsWith('probe.')) continue
    if (runner.includes(fact.name)) continue
    // 探针内部另有引用（折进合成事实） ⇒ 它在用，不是空洞
    if ((occurrences.get(fact.name) ?? 0) > 1) continue
    findings.push({
      rule: 'agentdeck/probe-fact-unused',
      file: PROBE,
      line: fact.line,
      snippet: fact.name,
      message:
        `探针量了 \`${fact.name}\`，但 run.mjs 里没有任何判据引用它 → 这份测量是白做的，` +
        '而且它看起来"有判据在守着"（D150 那条注释记着同一件事）→ ' +
        '要么补一条判据去读它，要么删掉这段测量（确实只是调试用的中间量，就顺手删掉）',
    })
  }
  return findings
}
