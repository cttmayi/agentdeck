/**
 * 附加检查：**文档里的相对链接必须指向存在的文件**（`agentdeck/docs-relative-link`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（仓库已经有一条同族的判据）
 * ══════════════════════════════════════════════════════════════════
 *
 * `tests/doc-code-index.test.ts` 管的是"**代码索引**（`architecture.md` §13）指向的文件
 * 必须存在"——那次第一次跑就抓到 15 处，全是"文件退场了、表没改"。
 *
 * 但文档里还有大量**普通相对链接**（`[部署](./reference/deployment.md)`），那一类没人管：
 * 文件挪了位置或改名，链接就静默指向 404。而文档的读者是**下一个接手的人**——他按链接
 * 点过去扑空，只会以为自己找错了地方（与 `d-number` 那条同一个病）。
 *
 * 判据：`docs` 目录下所有 `.md` 里 `](…)` 的相对路径（`./`、`../`、或以 `.md` 结尾的同目录写法）
 * 解析之后必须存在。`#anchor`、`http(s)`、`mailto:` 一律不看。
 *
 * 当前只有 1 处（`docs/README.md` → `./architecture.md`，实际在 `./design/`），已就地修好。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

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
  const findings = []
  for (const file of markdownFiles(join(ROOT, 'docs'))) {
    const rel = file.slice(ROOT.length + 1).split('\\').join('/')
    const lines = readFileSync(file, 'utf8').split('\n')
    let inFence = false
    lines.forEach((rawLine, index) => {
      /*
       * ⚠️ 必须排除**围栏代码块**与**行内代码**：文档里大量出现 `` `[名字](相对路径)` ``
       *   这种"示范写法"（`kb-profile.md` 讲页怎么写链接、`requirements.md` 引用旧行为），
       *   它们的目标本来就**不该存在**。第一版没排除，5 条里 4 条是误报。
       */
      if (/^\s*(```|~~~)/.test(rawLine)) {
        inFence = !inFence
        return
      }
      if (inFence) return
      const line = rawLine.replace(/`[^`]*`/g, '')
      {
      for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1] ?? ''
        if (target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue
        if (!target.startsWith('.') && !target.endsWith('.md')) continue
        const [pathPart] = target.split('#')
        if (pathPart === undefined || pathPart === '') continue
        const resolved = resolve(dirname(file), pathPart)
        if (existsSync(resolved)) continue
        findings.push({
          rule: 'agentdeck/docs-relative-link',
          file: rel,
          line: index + 1,
          snippet: target,
          message:
            `链接指向的 \`${target}\` 不存在 → 改成实际路径（文件挪过位置？）：` +
            '文档的读者是下一个接手的人，他按链接点过去扑空只会以为自己找错了地方（与 `doc-code-index` 那条同一个病）',
        })
        }
      }
    })
  }
  return findings
}
