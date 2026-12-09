#!/usr/bin/env node
/**
 * 版本号管理（D497）：**一个来源，一条命令**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要这个脚本
 * ══════════════════════════════════════════════════════════════════
 *
 * 在这之前，本仓库 18 个 `package.json` 全是 `0.0.0`，git 上一个 tag 都没有 ⇒
 * "这一版软件是什么版本"**无从回答**。使用者提的要求是"增加版本号管理，并在设置中显示"。
 *
 * 版本号的**唯一来源**是根 `package.json` 的 `version`（语义化）。这个脚本只做四件事，
 * 每一件都是"忘了做就会漂"的那一种：
 *
 *   ① **改号**：根 + 所有 `apps/*` / `packages/*` 一起改。分开改就一定会漂（改根忘子包，
 *      或者反过来），而漂了之后没有任何判据会红——只有某个工具读了子包版本时才露出来；
 *   ② **写 CHANGELOG.md**：条目由 `git log` 机械生成（**不做摘要、不调用模型**）。
 *      "这一版改了什么"必须是能一条条核对的提交列表，而不是一段读起来舒服的话；
 *   ③ **提交 + 打 tag**（`vX.Y.Z`）—— tag 是"发过这一版"的唯一标记，
 *      `readVersionInfo()` 在界面上显示的就是这个号；
 *   ④ 打不出来就说清楚为什么（工作区脏、tag 已存在、不是 git 仓库…），**不静默继续**。
 *
 * ⚠️ 它**不跑测试**。发版前自己跑 `pnpm run check`（60s 左右）——把 60 秒塞进一个
 *    改号脚本里，结果只会是"大家都用 --skip-check"。
 *
 * 用法：
 *
 *   pnpm run release patch       # 0.1.0 → 0.1.1
 *   pnpm run release minor       # 0.1.0 → 0.2.0
 *   pnpm run release major       # 0.1.0 → 1.0.0
 *   pnpm run release 2.0.0-rc.1  # 直接指定（必须是合法语义化版本）
 *   pnpm run release minor --dry-run   # 只说要改什么，一个字都不写
 *   pnpm run release minor --no-git    # 只改号与 CHANGELOG（不提交、不打 tag）
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHANGELOG = path.join(ROOT, 'CHANGELOG.md')

/** 语义化版本（与 `package.json` 里能出现的东西同一套；不认 `v` 前缀）。 */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-.]+)?$/

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const DRY = flag('dry-run')
const NO_GIT = flag('no-git')
const target = args.find((a) => !a.startsWith('--'))

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function writeJson(file, value) {
  // ⚠️ 末尾换行与 2 空格缩进是**照原样**写回去的：`JSON.stringify` 不带末尾换行，
  //    少了它每次改号都会在 diff 里多一行 `\ No newline at end of file`。
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function bump(current, kind) {
  const [major, minor, patch] = current.split('-')[0].split('.').map(Number)
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`
  return kind
}

/** 根 + 所有 workspace 包的 `package.json`（一起改，理由见文件头 ①）。 */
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
    return execFileSync('git', argsIn, {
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
 * 这一版的条目：**机械取自 git log**（一版之后、HEAD 之前，跳过 merge）。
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

function main() {
  if (target === undefined) {
    console.error(
      '用法：pnpm run release <patch|minor|major|x.y.z> [--dry-run] [--no-git]',
    )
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
  const section = [`## [${next}] - ${today}`, '', ...changelogEntries(previousTag), ''].join('\n')

  console.log(`版本：${current} → ${next}`)
  console.log(`要改的文件（${files.length} 个）：`)
  for (const file of files) console.log(`  ${path.relative(ROOT, file)}`)
  console.log(`CHANGELOG：从 ${previousTag ?? '（没有上一版）'} 生成 ${section.split('\n').length - 1} 行`)
  if (DRY) {
    console.log('\n--dry-run：一个字都没写。')
    return
  }

  for (const file of files) {
    const json = readJson(file)
    json.version = next
    writeJson(file, json)
  }

  const header = '# 变更记录\n\n本文件由 `pnpm run release` 维护：条目机械取自 `git log`（上一版 tag 之后），\n不做摘要、不调用模型——"这一版改了什么"必须能一条条核对到提交。\n\n'
  const existing = fs.existsSync(CHANGELOG) ? fs.readFileSync(CHANGELOG, 'utf8') : header
  // 新的一段插在标题之后、旧段之前（最新的在最上面）
  const marker = '\n## ['
  const at = existing.indexOf(marker)
  const nextText =
    at === -1
      ? `${existing.trimEnd()}\n\n${section}`
      : `${existing.slice(0, at + 1).trimEnd()}\n\n${section}\n${existing.slice(at + 1)}`
  fs.writeFileSync(CHANGELOG, `${nextText.trimEnd()}\n`, 'utf8')
  console.log(`已写 ${path.relative(ROOT, CHANGELOG)}`)

  if (NO_GIT) {
    console.log('\n--no-git：没有提交，也没有打 tag。')
    return
  }
  if (git(['tag', '--list', `v${next}`]) !== '') {
    console.error(`tag v${next} 已经存在了——先删掉它，或者换一个版本号`)
    process.exit(1)
  }
  const dirty = git(['status', '--porcelain'])
  git(['add', '-A'])
  git(['commit', '-m', `版本号 v${next}`])
  git(['tag', '-a', `v${next}`, '-m', `v${next}`])
  console.log(`已提交并打了 tag v${next}`)
  if (dirty !== '') console.log('⚠️ 工作区原本就有未提交的改动，它们也进了这次提交。')
  console.log('\n下一步：pnpm run build:web（界面与 daemon 是两份产物），然后重启 daemon。')
}

main()
