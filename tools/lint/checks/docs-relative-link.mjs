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
 * 判据：`docs` 目录下所有正式 `.md` 里 `](…)` 的相对路径（`./`、`../`、或以 `.md` 结尾的
 * 同目录写法）解析之后必须存在，而且不能落进未入库的 `docs/tmp/`。`#anchor`、`http(s)`、
 * `mailto:` 一律不看。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

function markdownFiles(dir, out = [], skipped = new Set()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || skipped.has(full)) continue
      markdownFiles(full, out, skipped)
      continue
    }
    if (entry.name.endsWith('.md')) out.push(full)
  }
  return out
}

function isWithin(parent, candidate) {
  const rel = relative(parent, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function checkDocs(root = ROOT) {
  const findings = []
  const docsRoot = resolve(root, 'docs')
  const tmpRoot = resolve(docsRoot, 'tmp')
  for (const file of markdownFiles(docsRoot, [], new Set([tmpRoot]))) {
    const rel = relative(root, file).split(sep).join('/')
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
        if (isWithin(tmpRoot, resolved)) {
          findings.push({
            rule: 'agentdeck/docs-relative-link',
            file: rel,
            line: index + 1,
            snippet: target,
            message:
              `正式文档不能引用未入库的 \`docs/tmp/\` 文档（\`${target}\`）→ ` +
              '删除该引用；内容确实属于正式规则时，先把它迁入已纳入版本控制的文档',
          })
          continue
        }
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

export async function check() {
  return checkDocs()
}
