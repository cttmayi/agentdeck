/**
 * 附加检查：**文档里引用的决策编号 / 需求编号必须真的存在**（`agentdeck/docs-d-number`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（`d-number` 只扫代码，文档这一半没人管）
 * ══════════════════════════════════════════════════════════════════
 *
 * `agentdeck/d-number` 钉的是**代码注释**里的 `D###` 必须在 `requirements.md` 里存在。
 * 但文档之间互相引用得更密：`docs/design/*.md` 里写"见 D435"、`docs/runtime/*.md` 里
 * 写"按 FR-RUN-12 实现"——这些编号一旦改号或没落地，读者按编号翻过去**扑空**，
 * 而他只会以为自己找错了地方（与代码那条同一个病，且更难发现：文档没人跑测试）。
 *
 * 判据：`docs` 下所有 `.md` 里出现的
 *   · `D###`：必须作为编号出现在 `docs/srs/requirements.md`；
 *   · `FR-XXX-N`：必须是 `requirements.md` 里定义过的需求编号；
 *   · `INV-N`：必须是 §8 里定义过的不变量编号。
 * 代码围栏与行内代码里的示例同样跳过（`lint-rules.md` 里就有反例式写法）。
 *
 * 实测：当前 D 有 1 处（`lint-rules.md` 里作为"反例"出现的编号，已改写措辞），
 * FR / INV 均 0 处。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const REQUIREMENTS = join(ROOT, 'docs/srs/requirements.md')

function markdownFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      markdownFiles(full, out)
      continue
    }
    if (entry.name.endsWith('.md')) out.push(full)
  }
  return out
}

export async function check() {
  const requirements = readFileSync(REQUIREMENTS, 'utf8')
  const knownD = new Set([...requirements.matchAll(/\bD(\d{1,4})\b/g)].map((m) => m[1]))
  const knownFr = new Set([...requirements.matchAll(/\b(FR-[A-Z]+-\d+)\b/g)].map((m) => m[1]))
  const knownInv = new Set([...requirements.matchAll(/\b(INV-\d+)\b/g)].map((m) => m[1]))

  const findings = []
  const REQUIREMENTS_REL = 'docs/srs/requirements.md'
  for (const file of markdownFiles(join(ROOT, 'docs'))) {
    const rel = file.slice(ROOT.length + 1).split('\\').join('/')
    // 定义处自己不查（它就是权威）
    if (rel === REQUIREMENTS_REL) continue
    let inFence = false
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((rawLine, index) => {
        if (/^\s*(```|~~~)/.test(rawLine)) {
          inFence = !inFence
          return
        }
        if (inFence) return
        const line = rawLine.replace(/`[^`]*`/g, '')
        const push = (id, what) => {
          findings.push({
            rule: 'agentdeck/docs-d-number',
            file: rel,
            line: index + 1,
            snippet: `${id}|${String(index + 1)}`,
            message:
              `文档引用了 \`${id}\`（${what}），但 \`requirements.md\` 里没有这个编号 → ` +
              '改成正确的编号，或者把这条 ${what} 补进 §16/§8：读者按编号翻过去扑空，只会以为自己找错了地方',
          })
        }
        for (const m of line.matchAll(/\bD(\d{1,4})(?![\w.])/g)) {
          const id = m[1]
          if (id !== undefined && !knownD.has(id)) push(`D${id}`, '决策编号')
        }
        for (const m of line.matchAll(/\b(FR-[A-Z]+-\d+)\b/g)) {
          const id = m[1]
          if (id !== undefined && !knownFr.has(id)) push(id, '需求编号')
        }
        for (const m of line.matchAll(/\b(INV-\d+)\b/g)) {
          const id = m[1]
          if (id !== undefined && !knownInv.has(id)) push(id, '不变量编号')
        }
      })
  }
  return findings
}
