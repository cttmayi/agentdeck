#!/usr/bin/env node
/**
 * 版本号管理（D497 / D498）：**一个来源，一条命令，而且先验证再发**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要这个脚本
 * ══════════════════════════════════════════════════════════════════
 *
 * 在 D497 之前，本仓库 18 个 `package.json` 全是 `0.0.0`，git 上一个 tag 都没有 ⇒
 * "这一版软件是什么版本"**无从回答**。使用者提的要求是"增加版本号管理，并在设置中显示"。
 *
 * 版本号的**唯一来源**是根 `package.json` 的 `version`（语义化）。这个脚本做四件事，
 * 每一件都是"忘了做就会漂"的那一种：
 *
 *   ① **验证**（D498，使用者拍板："每次更改版本，必须执行过完整的验证"）：
 *      `pnpm run check`（lint + typecheck + 全量测试）＋ `pnpm run build:web`（产物能构建）。
 *      带 `--with-probe` 时，构建之后还要跑 `pnpm run probe:layout`。
 *      **不绿就一个字节都不写**，并以非零码退出。⚠️ 没有 `--skip-check`：那正是这一条
 *      要关掉的门（写一个"可以跳过"的开关，等于把规矩变成建议）；
 *   ② **改号**：根 + 所有 `apps/*` / `packages/*` 一起改。分开改就一定会漂（改根忘子包，
 *      或者反过来），而漂了之后没有任何判据会红——只有某个工具读了子包版本时才露出来；
 *   ③ **写 CHANGELOG.md**：条目由 `git log` 机械生成（**不做摘要、不调用模型**），
 *      并**记下这次验证的结论**（哪条命令、多少条测试）——tag 要能回答"这一版验过什么"；
 *   ④ **提交 + 打 tag**（`vX.Y.Z`）—— tag 是"发过这一版"的唯一标记，
 *      `readVersionInfo()` 在界面上显示的就是这个号。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么验证放在**改号之前**
 * ══════════════════════════════════════════════════════════════════
 *
 * 顺序反过来（先改号再验证）的失败模式是：验证红了，但 `package.json` 已经被改、CHANGELOG
 * 已经写了一段的半成品 —— 下一个人看到的是"版本号是 0.2.0 而 tag 是 v0.1.0"。
 * 所以：**验完再说**。红了就退出，工作区保持原样。
 *
 * 用法：
 *
 *   pnpm run release patch       # 0.1.0 → 0.1.1
 *   pnpm run release minor       # 0.1.0 → 0.2.0
 *   pnpm run release major       # 0.1.0 → 1.0.0
 *   pnpm run release 2.0.0-rc.1  # 直接指定（必须是合法语义化版本）
 *   pnpm run release minor --dry-run     # 只说要改什么（**不跑验证**，一个字都不写）
 *   pnpm run release minor --with-probe  # 额外跑一次 probe:layout（改过布局时用）
 *   pnpm run release minor --no-git      # 验证 + 改号 + 写 CHANGELOG（不提交、不打 tag）
 *   pnpm run release --verify-only       # **只验证**（不改号）：发版前想先看一眼验证结果
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCommand, spawnCommandSync } from './run-command.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const CHANGELOG = path.join(ROOT, 'CHANGELOG.md')
/** CHANGELOG 的抬头（只在文件不存在时用）。 */
const CHANGELOG_HEADER =
  '# 变更记录\n\n' +
  '本文件由 `pnpm run release` 维护：条目机械取自 `git log`（上一版 tag 之后），\n' +
  '不做摘要、不调用模型——"这一版改了什么"必须能一条条核对到提交。\n' +
  '每一版都记着**它验过什么**（`pnpm run check` 的结果）：发版前必须验，红了不发（D498）。\n\n'

/** 语义化版本（与 `package.json` 里能出现的东西同一套；不认 `v` 前缀）。 */
export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-.]+)?$/

/**
 * 版本号的下一版。`kind` 是 `major|minor|patch` 或一个显式版本号。
 * 预发布号（`-rc.1`）按"同一版的下一个 patch"算——它不该把 `1.0.0` 抬成 `1.1.0`。
 * 纯函数（有测试）。
 */
export function bump(current, kind) {
  const [, major, minor, patch = '0'] = /^(\d+)\.(\d+)\.(\d+)/.exec(current) ?? []
  if (major === undefined) throw new Error(`当前版本号不合法：${current}`)
  const [M, m, p] = [Number(major), Number(minor), Number(patch)]
  const prerelease = current.includes('-')
  if (kind === 'major') return `${M + 1}.0.0`
  if (kind === 'minor') return `${M}.${m + 1}.0`
  /*
   * 预发布号（`1.0.0-rc.1`）走 patch ⇒ 去掉后缀就是 `1.0.0`（npm 同一条规则）：
   * `1.0.0-rc.1 < 1.0.0`，所以"把 rc 转正"是 patch 这一档，而不是跳到 `1.0.1`。
   * 反过来说，给 `1.0.0-rc.1` 加 patch 却得到 `1.0.1`，等于凭空跳过一个版本号。
   */
  if (kind === 'patch') return prerelease ? `${M}.${m}.${p}` : `${M}.${m}.${p + 1}`
  return kind
}

/**
 * 把新的一段插到 CHANGELOG 的**最上面**（旧段依次往下）。
 *
 * 判据是"`## [` 出现的第一个位置"——不是"文件末尾追加"：读 CHANGELOG 的人先看最新那版。
 * 文件不存在 / 还没有任何段时，接在抬头后面。纯函数（有测试）。
 */
export function insertSection(existing, section) {
  const marker = '\n## ['
  const at = existing.indexOf(marker)
  if (at === -1) {
    const head = existing.trim() === '' ? CHANGELOG_HEADER : existing.trimEnd()
    return `${head}\n\n${section.trimEnd()}\n`
  }
  /*
   * ⚠️ 新段与旧段之间必须是**空行**（Markdown 里两个标题紧贴会粘成一段的续行）。
   *   第一版只写了 `\n`，于是 `v0.1.1` 的最后一个条目与 `## [0.1.0]` 顶在一起——
   *   看着像那条提交属于下一版。判据在 `release.test.mjs` 里钉着。
   */
  return `${existing.slice(0, at + 1).trimEnd()}\n\n${section.trimEnd()}\n\n${existing.slice(at + 1)}`
}

/**
 * 从 `pnpm run check` 的输出里读"多少条测试、过了多少条"。
 *
 * ⚠️ **读不出来就抛**：这一行的意义是"tag 能回答这一版验过什么"，读不到却照样发版，
 *    等于把"验过了"变成一句谁也核实不了的话。纯函数（有测试）。
 */
export function parseCheckSummary(output) {
  const tests = /ℹ tests (\d+)/.exec(output)?.[1]
  const pass = /ℹ pass (\d+)/.exec(output)?.[1]
  const fail = /ℹ fail (\d+)/.exec(output)?.[1]
  if (tests === undefined || pass === undefined || fail === undefined) {
    throw new Error('验证输出里没有测试汇总行（`ℹ tests / pass / fail`）——不当作通过')
  }
  return { tests: Number(tests), pass: Number(pass), fail: Number(fail) }
}

/**
 * CHANGELOG 里那行"这一版验过什么"。
 *
 * 只写**能核实的**东西：跑了哪条命令、多少条测试全过、（可选）探针多少项。
 * 不写"已充分验证"这种话——那是判断，而判断会漂。纯函数（有测试）。
 */
/**
 * 从 `probe:layout` 的输出里读"一共多少项"（`全部通过：533 项`）。
 *
 * ⚠️ 输出带 ANSI 颜色码（`\x1b[32m全部通过：533 项\x1b[0m`），所以只认数字那一段；
 *    读不到就抛——与测试汇总同一个纪律（"读不到"不许当成"通过"）。纯函数（有测试）。
 */
export function parseProbeCount(output) {
  const n = /全部通过：(\d+) 项/.exec(output)?.[1]
  if (n === undefined) throw new Error('探针输出里没有「全部通过：N 项」——不当作通过')
  return Number(n)
}

export function verifyLine({ command, summary, probe }) {
  const parts = [`\`${command}\` 全绿（**${String(summary.pass)}** 条测试，0 失败）`]
  if (probe !== null) parts.push(`\`probe:layout\` **${String(probe)}/${String(probe)}**`)
  return `**验证**：${parts.join('；')}。`
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function writeJson(file, value) {
  // ⚠️ 末尾换行与 2 空格缩进是**照原样**写回去的：`JSON.stringify` 不带末尾换行，
  //    少了它每次改号都会在 diff 里多一行 `\ No newline at end of file`。
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

/** 根 + 所有 workspace 包的 `package.json`（一起改，理由见文件头 ②）。 */
function packageFiles() {
  const files = [path.join(ROOT, 'package.json')]
  for (const group of ['apps', 'packages']) {
    const dir = path.join(ROOT, group)
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name, 'package.json')
      if (fs.existsSync(file)) files.push(file)
    }
  }
  return files
}

function git(argsIn, { optional = false } = {}) {
  try {
    return runCommand('git', argsIn, {
      cwd: ROOT,
      encoding: 'utf8',
      // ⚠️ `git describe` 在没有 tag 时把 `fatal: No names found…` 打到 stderr——
      //    那是**正常情况**（第一次发版），不是错误。它冒到输出里只会让人以为出事了。
      stdio: optional ? ['ignore', 'pipe', 'ignore'] : 'pipe',
    }).trim()
  } catch (err) {
    if (optional) return null
    throw err
  }
}

/** 上一个 tag（没有就 null）——CHANGELOG 只写"上一版之后"的提交。 */
function lastTag() {
  return git(['describe', '--tags', '--abbrev=0'], { optional: true })
}

/**
 * 这一版的条目：**机械取自 git log**（上一版之后、HEAD 之前，跳过 merge）。
 *
 * 为什么不写摘要：本仓库的提交信息本身已经是一句中文 + D 编号（`git log` 读得出"为什么"），
 * 再生成一段"优化了体验"既不可核对，也和实际改动对不上。没有上一版（第一次发版）时
 * 不列几百条历史，只写一句指路的话——那一段的真实来源是 §16 决策记录。
 */
function changelogEntries(previousTag) {
  if (previousTag === null) {
    return [
      '第一版。功能清单与来龙去脉见 `docs/README.md` 与 `docs/srs/requirements.md` §16 的决策记录，',
      '不在这里重复一遍（两份清单必然漂）。',
    ]
  }
  const out = git(['log', '--no-merges', '--pretty=- %s', `${previousTag}..HEAD`], {
    optional: true,
  })
  if (out === null || out === '') return ['（这一版没有新提交）']
  return out.split('\n')
}

/**
 * 跑一条命令并把输出回显出来（**同时**把 stdout 收回来解析）。
 *
 * 用 `spawnCommandSync` 而不是 `runCommand`：`check` 会打几千行（每条测试一行），
 * 而 `stdio: 'inherit'` 拿不到文本、`execFileSync` 又得等它全跑完才一次性吐出来
 * （跑到一半挂了就什么都没有）。这里能一边看一边收。
 */
function run(command, argsIn) {
  const res = spawnCommandSync(command, argsIn, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  })
  process.stdout.write(res.stdout ?? '')
  if (res.error !== undefined) throw res.error
  if (res.status !== 0) {
    throw new Error(`${command} ${argsIn.join(' ')} 失败（退出码 ${String(res.status)}）`)
  }
  return res.stdout ?? ''
}

/**
 * **完整验证**（D498）：使用者拍板"每次更改版本，必须执行过完整的验证"。
 *
 * 三段，缺一不可，任何一段不是"全绿"就 `process.exit(1)`——**一个字节都不写**：
 *   ① `pnpm run check`（lint + typecheck + 全量测试）——并且**必须读到测试汇总行**
 *      （读不到不当通过：否则"验过了"变成一句谁也核实不了的话）；
 *   ② `pnpm run build:web`（产物能构建出来——发出去的是构建产物，验不过就不该发）；
 *   ③ `pnpm run probe:layout`（可选，改过布局时加 `--with-probe`：它要真 Chrome + 真 daemon，
 *      并且必须读构建后的产物，所以只能放在 build:web 后面）。
 */
function verify({ withProbe }) {
  console.log('\n── 验证 ① pnpm run check（lint + typecheck + 全量测试）──')
  let summary
  try {
    summary = parseCheckSummary(run('pnpm', ['run', 'check']))
  } catch (err) {
    console.error(`\n✗ 验证没过：${err instanceof Error ? err.message : String(err)}`)
    console.error('  一个文件都没有改。先修好再发版。')
    process.exit(1)
  }
  if (summary.fail !== 0 || summary.pass !== summary.tests) {
    console.error(
      `\n✗ 验证没过：${String(summary.pass)}/${String(summary.tests)} 通过（失败 ${String(summary.fail)}）`,
    )
    process.exit(1)
  }
  console.log(`  ✓ check 全绿（${String(summary.pass)} 条测试）`)

  console.log('\n── 验证 ② pnpm run build:web（产物能构建出来）──')
  try {
    run('pnpm', ['run', 'build:web'])
  } catch (err) {
    console.error(`\n✗ 界面构建失败：${err instanceof Error ? err.message : String(err)}`)
    console.error('  一个文件都没有改。')
    process.exit(1)
  }

  let probeCount = null
  if (withProbe) {
    console.log('\n── 验证 ③ pnpm run probe:layout（真 Chrome + 真 daemon）──')
    try {
      probeCount = parseProbeCount(run('pnpm', ['run', 'probe:layout']))
    } catch (err) {
      console.error(`\n✗ 探针没过：${err instanceof Error ? err.message : String(err)}`)
      console.error('  一个文件都没有改。')
      process.exit(1)
    }
    console.log(`  ✓ probe:layout ${String(probeCount)}/${String(probeCount)}`)
  }

  return { summary, probeCount }
}

function main() {
  const args = process.argv.slice(2)
  const flag = (name) => args.includes(`--${name}`)
  const DRY = flag('dry-run')
  const NO_GIT = flag('no-git')
  const WITH_PROBE = flag('with-probe')
  const target = args.find((a) => !a.startsWith('--'))

  /*
   * 只验证、不发版（D498）：发版前想先看一眼"现在能不能过"，不该被迫先算一个版本号。
   * 同一个 `verify()` 也用在发版主路径上——所以这个开关跑的就是**发版要跑的那一套**，
   * 而不是另一个"差不多"的检查（那种开关迟早会与主路径漂开）。
   */
  if (flag('verify-only')) {
    verify({ withProbe: WITH_PROBE })
    console.log('\n✓ 验证全过（没有改任何文件）。')
    return
  }

  if (target === undefined) {
    console.error(
      '用法：pnpm run release <patch|minor|major|x.y.z> [--dry-run] [--with-probe] [--no-git]',
    )
    console.error('⚠️ 发版前会先跑 pnpm run check + build:web；不绿就一个字节都不写（D498）。')
    process.exit(2)
  }
  const files = packageFiles()
  const current = readJson(files[0]).version
  const next = bump(current, target)
  if (!SEMVER.test(next)) {
    console.error(`不是合法的语义化版本：${next}（当前 ${current}）`)
    process.exit(2)
  }
  if (next === current) {
    console.error(`下一版与当前版相同（${current}）——没有东西可发`)
    process.exit(2)
  }

  const previousTag = lastTag()
  // ⚠️ 用**本地日期**：CHANGELOG 是给人看的（"这版是哪天出的"），而 UTC 会让
  //    晚上八九点之后发的版看起来是前一天。
  const now = new Date()
  const two = (n) => String(n).padStart(2, '0')
  const today = `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`

  console.log(`版本：${current} → ${next}`)
  console.log(`要改的文件（${files.length} 个）：`)
  for (const file of files) console.log(`  ${path.relative(ROOT, file)}`)
  console.log(
    `验证：pnpm run check + pnpm run build:web${WITH_PROBE ? ' + pnpm run probe:layout' : ''}`,
  )
  if (DRY) {
    console.log('\n--dry-run：没跑验证，也一个字都没写。')
    return
  }

  /*
   * ⚠️ 这个必须在**动手之前**量：第一版把它放在改完号、写完 CHANGELOG 之后，
   *   于是每次发版都会打出一句"工作区原本就有未提交的改动"——它量到的其实是
   *   脚本自己刚写的那 19 个文件。那种"总是为真"的警告等于没有警告。
   */
  const preExistingDirty = git(['status', '--porcelain'])

  // ── ① 验证（D498：改了版本就必须验过；红了立刻退出，什么都不写）──
  const { summary, probeCount } = verify({ withProbe: WITH_PROBE })

  // ── ② 改号 + ③ CHANGELOG ──
  for (const file of files) {
    const json = readJson(file)
    json.version = next
    writeJson(file, json)
  }
  const section = [
    `## [${next}] - ${today}`,
    '',
    verifyLine({
      command: WITH_PROBE ? 'pnpm run check + build:web + probe:layout' : 'pnpm run check + build:web',
      summary,
      probe: probeCount,
    }),
    '',
    ...changelogEntries(previousTag),
    '',
  ].join('\n')
  const existing = fs.existsSync(CHANGELOG) ? fs.readFileSync(CHANGELOG, 'utf8') : ''
  fs.writeFileSync(CHANGELOG, insertSection(existing, section), 'utf8')
  console.log(`\n已改 ${files.length} 个 package.json，已写 ${path.relative(ROOT, CHANGELOG)}`)

  // ── ④ 提交 + tag ──
  if (NO_GIT) {
    console.log('--no-git：没有提交，也没有打 tag。')
    return
  }
  if (git(['tag', '--list', `v${next}`]) !== '') {
    console.error(`tag v${next} 已经存在了——先删掉它，或者换一个版本号`)
    process.exit(1)
  }
  git(['add', '-A'])
  git(['commit', '-m', `版本号 v${next}`])
  git(['tag', '-a', `v${next}`, '-m', `v${next}`])
  console.log(`已提交并打了 tag v${next}`)
  if (preExistingDirty !== '') {
    console.log('⚠️ 发版前工作区就有未提交的改动，它们也进了这次提交：')
    for (const line of preExistingDirty.split('\n')) console.log(`  ${line}`)
  }
}

// 只在**直接运行**时执行（被测试 import 时不要跑发版：那样一次 `pnpm run test`
// 就会试图改版本号）。
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
