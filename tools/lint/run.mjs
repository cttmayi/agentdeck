/**
 * `pnpm run lint` 的入口。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么规则挂在 ESLint 上，还要自己写这个入口
 * ══════════════════════════════════════════════════════════════════
 *
 * 因为**棘轮**没法在规则里做：它要看"全仓这一次报了多少、与基线相比多了没有"，
 * 而 ESLint 的一条规则只看自己那个文件。所以分工是：
 *
 *   · `eslint.config.js` + `tools/lint/rules/` —— 判据（框架负责解析与报告）；
 *   · **这里** —— 全仓汇总、跟基线比、退出码、把输出排成"能照做"的样子。
 *
 * ══════════════════════════════════════════════════════════════════
 * 棘轮的口径（只有 `--update-baseline` 会写文件）
 * ══════════════════════════════════════════════════════════════════
 *
 * 存量记进 `tools/lint/baseline.json`，**只报新增**。基线的键是
 * `规则|文件|片段指纹`（片段 = 报错那一行的源码），**不是行号**：行号会因任何一处
 * 无关改动全体漂移，那样每次编辑都冒出"新增"，规则当天就没人看了。
 *
 * 同一条键可能对应多处（一个文件里两个空 catch），所以值记**次数**：出现次数超过
 * 基线才报。这样"修掉一处、又在别处新增一处"仍然会被抓住。
 *
 * 基线**只该变短**：修掉之后这里会提示还有几条可以收缩，再跑
 * `--update-baseline` 把账收平（与 `tests/ui-style.test.ts` 的"只许少不许多"同形）。
 *
 * 用法：
 *   pnpm run lint                      # 只报新增
 *   pnpm run lint --update-baseline    # 把当前全部违规记成基线（只该在收存量时跑）
 *   pnpm run lint --rule agentdeck/silent-catch   # 只看一条规则的存量
 *   pnpm run lint --json               # 给脚本/编辑器用
 */

import { ESLint } from 'eslint'
import { check as dNumberUnique } from './checks/d-number-unique.mjs'
import { check as docsDNumber } from './checks/docs-d-number.mjs'
import { check as docsPnpmScript } from './checks/docs-pnpm-script.mjs'
import { check as docsRelativeLink } from './checks/docs-relative-link.mjs'
import { check as i18nDeadKey } from './checks/i18n-dead-key.mjs'
import { check as deadExports } from './checks/dead-exports.mjs'
import { check as probeFactUnused } from './checks/probe-fact-unused.mjs'
import { check as probeSelectors } from './checks/probe-selectors.mjs'
import { check as labelLayout } from './checks/label-layout.mjs'
import { check as listRowSub } from './checks/list-row-sub.mjs'
import { check as pairField } from './checks/pair-field.mjs'
import { check as selectSizing } from './checks/select-sizing.mjs'
import { check as fileViewerFill } from './checks/file-viewer-fill.mjs'
import { check as modalHeight } from './checks/modal-height.mjs'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BASELINE_FILE = join(ROOT, 'tools/lint/baseline.json')
const CACHE_FILE = join(ROOT, '.cache/eslint-cache')

/** 扫的范围。`dist/`、`.cache/`、`ref/`、`docs/` 由 `eslint.config.js` 的 ignores 挡掉。 */
const TARGETS = ['apps', 'packages', 'tools', 'tests', 'scripts', 'eslint.config.js']

const argv = process.argv.slice(2)
const updateBaseline = argv.includes('--update-baseline')
const asJson = argv.includes('--json')
const ruleIndex = argv.indexOf('--rule')
const onlyRule = ruleIndex === -1 ? '' : (argv[ruleIndex + 1] ?? '')

/** 一段源码的稳定指纹（12 位：同一行原文在不同文件里不会撞成同一条账）。 */
function fingerprint(text) {
  return createHash('sha256').update(text.trim().replace(/\s+/g, ' ')).digest('hex').slice(0, 12)
}

function readBaseline() {
  if (!existsSync(BASELINE_FILE)) return {}
  try {
    const parsed = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'))
    return parsed.rules ?? {}
  } catch {
    // 基线坏了就当没有：宁可把存量全报出来，也不要静默地把它们当成"已接受"
    return {}
  }
}

/**
 * 报错点那一行的**源码**。基线的指纹用源码而不是判据文案：文案会改，源码片段不会。
 * 直接读文件（而不是依赖 `result.source`）：后者在不修的情况下不保证带回来。
 */
function snippetOf(filePath, line, fallback) {
  try {
    const lines = readFileSync(filePath, 'utf8').split('\n')
    return lines[(line || 1) - 1] ?? fallback
  } catch {
    return fallback
  }
}

/**
 * ⚠️ 踩过一次的坑：**改了规则但缓存不失效**。
 *
 * ESLint 的 `--cache` 只按"文件内容 + 配置（规则名与选项）"判要不要重扫——而我们改的是
 * **规则实现**（名字没变）。于是"把规则写严一点，再跑一遍"会拿到上一次的结果：
 * 新增的违规**一条都不出现**，看起来像"规则没生效"。
 *
 * 所以缓存键里额外掺一份**规则目录的指纹**：规则或配置一改，缓存整个丢掉。
 */
function rulesSignature() {
  const hash = createHash('sha256')
  const dir = join(ROOT, 'tools/lint/rules')
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.mjs')) continue
    hash.update(name).update(readFileSync(join(dir, name)))
  }
  hash.update(readFileSync(join(ROOT, 'eslint.config.js')))
  /*
   * ⚠️ 还有一处**数据**参与判定：`agentdeck/d-number` 读 `requirements.md` 的编号表。
   *   新增一条决策（比如刚写下 D492）之后，缓存里那些"未知编号"的结果仍然有效，
   *   于是规则继续报错——而文件其实已经补好了（实测踩过一次）。
   *   所以把那份表也掺进缓存键。
   */
  hash.update(readFileSync(join(ROOT, 'docs/srs/requirements.md')))
  return hash.digest('hex').slice(0, 16)
}

const RULES_KEY_FILE = join(ROOT, '.cache/eslint-cache-key')
const signature = rulesSignature()
const previousSignature = existsSync(RULES_KEY_FILE) ? readFileSync(RULES_KEY_FILE, 'utf8').trim() : ''
if (previousSignature !== signature) {
  rmSync(CACHE_FILE, { force: true, recursive: true })
  writeFileSync(RULES_KEY_FILE, signature)
}

const eslint = new ESLint({
  cwd: ROOT,
  // 增量缓存：改一行只重扫受影响的那几个文件；写基线时要全量，所以那时关掉
  cache: !updateBaseline,
  cacheLocation: CACHE_FILE,
  errorOnUnmatchedPattern: false,
})

const started = Date.now()
const results = await eslint.lintFiles(TARGETS)
const eslintMs = Date.now() - started

/** 这一次命中的全部违规，按"基线键"数次数。 */
const counted = new Map()
/** 按出现顺序留一份明细（同一个键的第二处不能靠 map 覆盖）。 */
const entries = []

for (const result of results) {
  const file = relative(ROOT, result.filePath)
  for (const message of result.messages) {
    if (message.severity !== 2) continue
    /*
     * 我们**没有装** `eslint-plugin-svelte`（模板那一层的规则归 `svelte-check` 与
     * Svelte 自己的 `svelte-ignore` 管，见 `docs/design/lint-rules.md`）。于是源码里
     * 那些写给它的指令——`// eslint-disable-next-line svelte/xxx`——会被 ESLint 报成
     * "Definition for rule 'svelte/xxx' was not found"。
     *
     * 这条报错**不是缺陷**，但它只能对 `svelte/` 前缀放行：别的未知规则名仍然要报，
     * 那是把规则名拼错了（`agentdeck/silent-cahtch` 这种），不报就等于这条 disable
     * 静默失效。
     */
    if (message.ruleId?.startsWith('svelte/') === true && /was not found/.test(message.message)) continue
    const rule = message.ruleId ?? '(parse)'
    if (onlyRule !== '' && rule !== onlyRule) continue
    const snippet = message.ruleId === null ? message.message : snippetOf(result.filePath, message.line, message.message)
    const key = `${rule}|${file}|${fingerprint(snippet)}`
    const seen = (counted.get(key) ?? 0) + 1
    counted.set(key, seen)
    entries.push({ key, seen, rule, file, line: message.line ?? 0, column: message.column ?? 0, message: message.message })
  }
}

/**
 * 附加检查（不属于 ESLint 的那几条：它们要读 HTML / 建跨文件语料）。
 * 结果与 ESLint 的消息走**同一份**棘轮与输出——所以 `--update-baseline` / `--rule`
 * 对它们一样有效，不用记第二套用法。
 */
const extraFindings = [
  ...(await probeSelectors()),
  ...(await labelLayout()),
  ...(await listRowSub()),
  ...(await pairField()),
  ...(await selectSizing()),
  ...(await fileViewerFill()),
  ...(await modalHeight()),
  ...(await deadExports()),
  ...(await probeFactUnused()),
  ...(await dNumberUnique()),
  ...(await docsRelativeLink()),
  ...(await docsDNumber()),
  ...(await docsPnpmScript()),
  ...(await i18nDeadKey()),
]
for (const finding of extraFindings) {
  if (onlyRule !== '' && finding.rule !== onlyRule) continue
  const key = `${finding.rule}|${finding.file}|${fingerprint(finding.snippet)}`
  const seen = (counted.get(key) ?? 0) + 1
  counted.set(key, seen)
  entries.push({
    key,
    seen,
    rule: finding.rule,
    file: finding.file,
    line: finding.line,
    column: 1,
    message: finding.message,
  })
}

/** 总耗时：ESLint 那段 + 附加检查（附加检查要建跨文件索引，几百毫秒，不能不算）。 */
const elapsed = Date.now() - started

if (updateBaseline) {
  const rules = {}
  for (const one of entries) rules[one.key] = (rules[one.key] ?? 0) + 1
  const sorted = Object.fromEntries(Object.entries(rules).sort(([a], [b]) => a.localeCompare(b)))
  const total = Object.values(sorted).reduce((sum, n) => sum + n, 0)
  writeFileSync(BASELINE_FILE, `${JSON.stringify({ version: 1, rules: sorted }, null, 2)}\n`)
  console.log(
    `基线已更新：${String(total)} 条存量（${String(Object.keys(sorted).length)} 个条目）→ tools/lint/baseline.json`,
  )
  process.exit(0)
}

const baseline = readBaseline()
const allowedFor = (key) => baseline[key] ?? 0
const added = entries.filter((one) => one.seen > allowedFor(one.key))
const stale = Object.entries(baseline).filter(([key]) => !counted.has(key))

if (asJson) {
  console.log(JSON.stringify({ added, stale: stale.map(([key, n]) => ({ key, n })), elapsed, eslintMs }, null, 2))
  process.exit(added.length === 0 ? 0 : 1)
}

if (added.length === 0) {
  const total = Object.values(baseline).reduce((sum, n) => sum + n, 0)
  const accept = total === 0 ? '没有存量' : `基线上还有 ${String(total)} 条存量`
  console.log(
    `lint 通过（${String(elapsed)}ms，其中 ESLint ${String(eslintMs)}ms；${String(results.length)} 个文件；${accept}）`,
  )
  if (stale.length > 0) {
    console.log(
      `  可以收缩：基线上有 ${String(stale.length)} 个条目这次没再出现——` +
        '跑 `pnpm run lint --update-baseline` 把账收平（基线只该变短）',
    )
  }
  process.exit(0)
}

const byRule = new Map()
for (const one of added) {
  const list = byRule.get(one.rule) ?? []
  list.push(one)
  byRule.set(one.rule, list)
}
for (const [rule, list] of byRule) {
  console.log(`\n✗ ${rule}（新增 ${String(list.length)} 处）`)
  for (const one of list) {
    console.log(`  ${one.file}:${String(one.line)}:${String(one.column)}  ${one.message}`)
  }
}
const touched = new Set(added.map((one) => one.file)).size
console.log(
  `\n新增 ${String(added.length)} 处（${String(touched)} 个文件，${String(elapsed)}ms）。` +
    '\n规则来由与豁免方式见 docs/design/lint-rules.md。' +
    '\n⚠️ 新写的违规要改代码，不要用 `--update-baseline` 把它们记成存量。',
)
process.exit(1)
