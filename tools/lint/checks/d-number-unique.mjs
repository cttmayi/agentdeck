/**
 * 附加检查：**决策编号在 §16 里必须唯一**（`agentdeck/d-number-unique`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（与 `d-number` 是一对）
 * ══════════════════════════════════════════════════════════════════
 *
 * `agentdeck/d-number` 管的是"**代码里引用的编号必须存在**"；这一条管另一半：
 * "**同一个编号不许在 §16 里定义两次**"。
 *
 * 撞号不是理论问题，症状很具体：
 *   · 两个人各写一条决策、各自拿到同一段号（或者一个人改了行号忘了改编号）⇒
 *     后来的人按编号查，查到的是**另一件事**，而两边都"看起来对"；
 *   · 更坏的是引用：代码里写"见 D4xx"，命中的是撞号的另一条——**教训被替换成了
 *     一段无关的话**，而且没有任何地方会报错。
 *
 * 判据：`requirements.md` 里**行首**定义为 `| **D###**` 的编号不许重复（正文里提到
 * 编号不算定义）。当前 485 个定义、**零重复**，所以这条规则的成本是"以后再也不会撞"。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const REQUIREMENTS = 'docs/srs/requirements.md'

/** 行首定义的编号（`| **D490** ✅ …`）与它的行号。 */
function definitions(text) {
  const out = []
  text.split('\n').forEach((line, index) => {
    const m = /^\| \*\*(D\d+)\*\*/.exec(line)
    if (m !== null && m[1] !== undefined) out.push({ id: m[1], line: index + 1 })
  })
  return out
}

export async function check() {
  const text = readFileSync(join(ROOT, REQUIREMENTS), 'utf8')
  const defs = definitions(text)
  const first = new Map()
  const findings = []
  for (const def of defs) {
    const seen = first.get(def.id)
    if (seen === undefined) {
      first.set(def.id, def.line)
      continue
    }
    findings.push({
      rule: 'agentdeck/d-number-unique',
      file: REQUIREMENTS,
      line: def.line,
      snippet: `${def.id}|${String(def.line)}`,
      message:
        `${def.id} 在 §16 里**定义了两次**（第一次在第 ${String(seen)} 行）→ 换个号，或者把两条合并成一条：` +
        '撞号的后果是"按编号查文档会查到另一件事"，而代码里那些引用会静默指向错的那一条',
    })
  }
  return findings
}
