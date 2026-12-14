/**
 * 附加检查：**文档里写的 `pnpm run <script>` 必须在根 `package.json` 里存在**
 * （`agentdeck/docs-pnpm-script`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（同一个病已经出现过三次）
 * ══════════════════════════════════════════════════════════════════
 *
 * 文档里的命令是给下一个人**照着敲**的。脚本名一旦拼错、或者脚本已经删了，读者得到的
 * 是 `Missing script: xxx`——他不会怀疑文档，只会怀疑自己。实测有三类：
 *
 *   · D537 的 `install:local` 随 D538 删掉后，文档里还有 3 处像现行命令；
 *   · `style-audit.md` 里写着“可 `pnpm run style:audit`”，但这个脚本从未落地；
 *   · D508 的反例里拿 `pnpm run build` 当“没有路径参数的命令”示范（历史记录，不是现行指令）。
 *
 * 判据：仓库内所有 `.md`（跳过 `node_modules` / `dist` / `ref` / `.cache` / `coverage`）
 * 里，每一处 `pnpm run <name>` 的 `<name>` 都必须是根 `package.json` 的 `scripts` 键。
 * **围栏代码块与行内代码都扫**——命令最常就在这两处，跳过它们等于漏掉主战场。
 *
 * 三个明确的“不是现行命令”出口（都必须写在同一行）：
 *   1. `pnpm-script-allow: <为什么>`；
 *   2. 同一行写明 `脚本已删` / `已退场` / `未落地` / `反例`；
 *   3. `requirements.md` 里以 `| **D###` 开头的决策表行——那是历史记录，不是操作手册。
 *
 * 报错文本必须能照做：改脚本名，或者把这一行标成历史/反例。不要让人去猜。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PACKAGE_FILE = join(ROOT, 'package.json')
const REQUIREMENTS_REL = 'docs/srs/requirements.md'
const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', 'dist', 'ref', 'coverage'])
const ALLOW = /pnpm-script-allow:\s*\S/
const RETIRED = /脚本已删|已退场|未落地|反例/
const DECISION_ROW = /^\|\s*\*\*D\d+/
const COMMAND = /pnpm\s+run\s+([A-Za-z][A-Za-z0-9:_-]*)/g

function markdownFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      markdownFiles(full, out)
      continue
    }
    if (entry.name.endsWith('.md')) out.push(full)
  }
  return out
}

export async function check() {
  const pkg = JSON.parse(readFileSync(PACKAGE_FILE, 'utf8'))
  const scripts = new Set(Object.keys(pkg.scripts ?? {}))
  const findings = []

  for (const file of markdownFiles(ROOT)) {
    const rel = file.slice(ROOT.length + 1).split('\\').join('/')
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (rel === REQUIREMENTS_REL && DECISION_ROW.test(line)) return
        if (ALLOW.test(line) || RETIRED.test(line)) return
        const names = new Set(
          [...line.matchAll(COMMAND)].map((m) => m[1]).filter((name) => name !== undefined),
        )
        for (const name of names) {
          if (scripts.has(name)) continue
          findings.push({
            rule: 'agentdeck/docs-pnpm-script',
            file: rel,
            line: index + 1,
            snippet: `pnpm run ${name}`,
            message:
              `文档里写了 \`pnpm run ${name}\`，但根 package.json 没有这个脚本 → ` +
              '改成实际脚本名；如果这是历史记录/反例，就在同一行写 `pnpm-script-allow: <为什么>`，' +
              '或明确写“脚本已删 / 未落地 / 反例”——下一个人照着敲只会得到 Missing script',
          })
        }
      })
  }
  return findings
}
