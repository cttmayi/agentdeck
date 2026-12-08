/**
 * 附加检查：**词表里定了但没人用的词条**（`agentdeck/i18n-dead-key`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（词表只增不减的代价）
 * ══════════════════════════════════════════════════════════════════
 *
 * `packages/i18n/src/web/` 现在有 1100+ 条词条，每条都有 `zh` / `en` 两侧。死词条不是
 * 无害的：
 *
 *   · 它是**翻译债**——要翻、要校、两边占位符要对齐（`i18n.test.ts` 逐条钉着），
 *     而这些工作服务的是一个永远不出现的字符串；
 *   · 它更是一处**误读入口**：下一个人搜"改这条文案"会搜到它，改完之后发现界面没变
 *     （因为真正在用的那条叫另一个名字）——这正是本仓库最怕的形状；
 *   · 界面上删功能时最容易连带的也就是它：界面删了、词条留着，而没有任何东西会报错。
 *
 * 口径（只报"**没有任何引用**"，不敢报"用得少"）：
 *
 *   · 使用语料 = `apps/web/src`、`apps/remote/web/src`、`packages/ui/src` 的 `.ts` / `.svelte`；
 *   · ① 字面引用：语料里出现 `'键名'`（含 `t('…')` / `$t('…')` / `labelId: '…'` 各种写法）；
 *   · ② **动态拼接也算在用**：仓库里有 `$t(\`tpl.settings.hint.${block}.before\`)`、
 *     `` `term.runStatus.${status}` `` 这种写法——所以只要键的某个**前缀**在语料里以
 *     `` `<前缀>.${ `` 的形式出现过，这条键就算活着（第一版没认这一条，17 条"死词条"里
 *     有 14 条是这么活的）。
 *   · `packages/i18n` 自己的测试与工具（`webText` 表、导出）不算"使用"。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const TABLE_DIR = 'packages/i18n/src/web'
const USE_ROOTS = ['apps/web/src', 'apps/remote/web/src', 'packages/ui/src']

function filesUnder(dir, exts, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      filesUnder(full, exts, out)
      continue
    }
    if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

export async function check() {
  // ① 词表里定义了哪些键
  const defined = []
  for (const file of filesUnder(join(ROOT, TABLE_DIR), ['.ts'])) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        const m = /^\s*'([a-zA-Z][\w.]*)':\s*\{/.exec(line)
        if (m !== null && m[1] !== undefined) {
          defined.push({ key: m[1], file: `${TABLE_DIR}/${file.split('/').pop() ?? ''}`, line: index + 1 })
        }
      })
  }

  // ② 使用语料
  let corpus = ''
  for (const root of USE_ROOTS) {
    try {
      for (const file of filesUnder(join(ROOT, root), ['.ts', '.svelte'])) corpus += `\n${readFileSync(file, 'utf8')}`
    } catch {
      // 目录不存在（远端页在这种 checkout 里可能没被拉下来）——不算问题
    }
  }
  /** `` `<前缀>.${ `` 这种动态拼接里出现的**前缀**。 */
  const dynamicPrefixes = new Set([...corpus.matchAll(/`([a-zA-Z][\w.]*?)\.\$\{/g)].map((m) => m[1] ?? ''))

  const findings = []
  for (const entry of defined) {
    if (corpus.includes(`'${entry.key}'`)) continue
    const segments = entry.key.split('.')
    let dynamic = false
    for (let i = 1; i < segments.length; i += 1) {
      if (dynamicPrefixes.has(segments.slice(0, i).join('.'))) {
        dynamic = true
        break
      }
    }
    if (dynamic) continue
    findings.push({
      rule: 'agentdeck/i18n-dead-key',
      file: entry.file,
      line: entry.line,
      snippet: entry.key,
      message:
        `词条 \`${entry.key}\` 定了但界面里没有任何引用（字面与动态拼接都查过）→ 删掉它，` +
        '或者把它真的用上：死词条会让人搜到"改这条文案"却发现界面没变，而它还要跟着翻译与占位符对齐一路占位',
    })
  }
  return findings
}
