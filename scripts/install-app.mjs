#!/usr/bin/env node
/**
 * **一条命令装 AgentDeck**（D539）：`pnpm run install:app` 装**最新 tag**，
 * `pnpm run install:app --tag v0.5.2` 装指定的那一版。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是"取 tag → 在临时 worktree 里构建 → npm i -g"
 * ══════════════════════════════════════════════════════════════════
 *
 * 这个仓库**没有发布到 npm**（根 `private: true`、内部依赖全是 `workspace:*`，D538 记了
 * 为什么），所以"可安装的产物"只能**当场从某个版本的源码打出来**：
 *
 *   ① 找到那个 tag（默认最新；`--tag` 指定）；
 *   ② 用 `git worktree` 把它取到一个临时目录——**不动你当前的工作区**（正在改的东西、
 *      未提交的改动、`.cache/` 都不受影响，也不会被切走）；
 *   ③ 在那里 `pnpm install` + `pnpm run bundle:package`（D538 的 bundle + `npm pack`）；
 *   ④ `npm i -g` 那个 tarball；
 *   ⑤ 删掉 worktree（`--keep` 留着看）。
 *
 * 所以使用者看到的就是一条命令，中间那几步只在出错时才露面。
 *
 * ══════════════════════════════════════════════════════════════════
 * ⚠️ 三个真踩过的坑（都在这里处理掉了）
 * ══════════════════════════════════════════════════════════════════
 *
 *   · **tag 只在远端**：刚 `git clone` 的仓库没有全部 tag。所以找不到时先 `git fetch --tags`，
 *     仍找不到就报清楚"这个 tag 本地没有，fetch 也没取到"，而不是往下拿错了版本去构建；
 *   · **`npm i -g` 写 `~/.npm/_cacache` 可能被 root 写过**（实测 EPERM）：这里一律用
 *     仓库内 `.cache/` 的临时 cache，不去碰使用者的 npm 缓存；
 *   · **全局目录不可写**（`/usr/local` 之类）：`npm i -g` 失败时不再甩一坨栈，而是说清
 *     两条能照做的路（`--prefix ~/.local` 或设 `npm_config_prefix`）。
 *
 * 用法：
 *
 *   pnpm run install:app                  # 装最新 tag
 *   pnpm run install:app --tag v0.5.2     # 装指定版本（`0.5.2` 也认）
 *   pnpm run install:app --local          # 不取 tag：拿**当前工作区**构建（自己验改动时用）
 *   pnpm run install:app --prefix ~/.local   # 换 npm 的全局前缀（没有 sudo 时用）
 *   pnpm run install:app --keep           # 留着那个 worktree（看构建产物）
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCommand } from './run-command.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
/** 临时 worktree 的落点（`.cache/` 已忽略，删起来也就是删一个目录）。 */
const WORKTREES = path.join(ROOT, '.cache', 'install-worktrees')

/**
 * 把用户给的版本统一成 tag 名（纯函数，有测试）。
 *
 * 接受 `v0.6.0` / `0.6.0` 两种写法——两种都有人打，而 `git` 只认第一种。
 * 别的形态（`main`、`HEAD~1`）**原样放行**：`--tag` 也允许指一个 commit/分支，
 * 那是使用者的自由，这里只负责"看着像版本号就补 `v`"。
 */
export function normalizeTag(input) {
  const raw = String(input ?? '').trim()
  if (raw === '') throw new Error('--tag 不能是空的')
  return /^\d/.test(raw) ? `v${raw}` : raw
}

/**
 * 从 `git tag --list` 的输出里挑"最新的版本 tag"（纯函数，有测试）。
 *
 * 按**语义化版本**排，不是按字符串：`v0.10.0` 比 `v0.9.0` 新，而字符串比较会反过来。
 * 非版本形态的 tag（`demo`、`wip`）一律跳过——它们不是发布信号。
 */
export function pickLatestTag(tags) {
  const parsed = []
  for (const tag of tags) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(tag.trim())
    if (m === null) continue
    parsed.push({
      tag: tag.trim(),
      major: Number(m[1]),
      minor: Number(m[2]),
      patch: Number(m[3]),
      // 预发布（-rc.1）排在正式版之前：`0.6.0-rc.1 < 0.6.0`
      pre: m[4] ?? null,
    })
  }
  if (parsed.length === 0) return null
  parsed.sort((a, b) => {
    if (a.major !== b.major) return b.major - a.major
    if (a.minor !== b.minor) return b.minor - a.minor
    if (a.patch !== b.patch) return b.patch - a.patch
    if (a.pre === null && b.pre === null) return 0
    if (a.pre === null) return -1
    if (b.pre === null) return 1
    return a.pre < b.pre ? 1 : a.pre > b.pre ? -1 : 0
  })
  return parsed[0].tag
}

function parseArgs(argv) {
  const out = { tag: null, local: false, keep: false, prefix: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    // ⚠️ `pnpm run install:app -- --tag v1` 会把 `--` 一并传进来：吞掉它
    if (arg === '--') continue
    if (arg === '--tag' || arg === '-t') {
      out.tag = argv[i + 1] ?? null
      i += 1
      continue
    }
    if (arg.startsWith('--tag=')) {
      out.tag = arg.slice('--tag='.length)
      continue
    }
    if (arg === '--prefix') {
      out.prefix = argv[i + 1] ?? null
      i += 1
      continue
    }
    if (arg.startsWith('--prefix=')) {
      out.prefix = arg.slice('--prefix='.length)
      continue
    }
    if (arg === '--local') out.local = true
    else if (arg === '--keep') out.keep = true
    else if (arg === '--help' || arg === '-h') out.help = true
    else throw new Error(`不认识的参数：${arg}`)
  }
  return out
}

function git(args, opts = {}) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: opts.inherit === true ? 'inherit' : 'pipe',
    maxBuffer: 64 * 1024 * 1024,
  })
}

function run(cmd, args, opts = {}) {
  runCommand(cmd, args, { stdio: 'inherit', ...opts })
}

export function resolveInstallPrefix(prefix, platform = process.platform) {
  return platform === 'win32' ? path.win32.resolve(prefix) : path.posix.resolve(prefix)
}

export function installedCommandHint(prefix, platform = process.platform) {
  if (prefix === null) return { command: 'agentdeck', directory: null }
  const resolved = resolveInstallPrefix(prefix, platform)
  if (platform === 'win32') {
    return { command: path.win32.join(resolved, 'agentdeck.cmd'), directory: resolved }
  }
  const command = path.posix.join(resolved, 'bin', 'agentdeck')
  return { command, directory: path.posix.dirname(command) }
}

/**
 * 这次从哪儿构建（纯函数，有测试）。
 *
 * ★★ D539 订正（使用者：「`pnpm run install:app` 依赖 git，如果没有 git 就直接安装当前版本即可，
 *   不用一定依赖 git」）：**git 不是前提**。
 *
 * 两种现实情况都会被判成"没有 git"：① 机器上根本没装 git；② 装了但 `git rev-parse` 失败
 *   （macOS 没装 Xcode Command Line Tools 时 `/usr/bin/git` 就是个这么报错的壳）。
 * 那时：
 *   · 没点名 `--tag` ⇒ **就地装当前工作区这一份**（等价于 `--local`），并**说明原因**——
 *     装出来的是"这份源码的版本"，可能是未发布的改动；
 *   · 点了名 `--tag` ⇒ 报错：取 tag 必须 git，别假装能装到那一版。
 */
/**
 * @typedef {{ kind: 'local' }
 *   | { kind: 'local-no-git' }
 *   | { kind: 'latest' }
 *   | { kind: 'tag', tag: string }
 *   | { kind: 'error', message: string }} SourcePlan
 */

/**
 * @param {{ gitAvailable: boolean, local: boolean, tag: string | null }} input
 * @returns {SourcePlan}
 */
export function planSource(input) {
  const { gitAvailable, local, tag } = input
  if (local) return { kind: 'local' }
  if (!gitAvailable) {
    if (tag !== null) {
      return {
        kind: 'error',
        message:
          `没有 git（或这个目录不是 git 仓库），取不了 tag ${tag}。` +
          '去掉 --tag 就会装**当前工作区**这一份；或者装好 git（macOS 上 `xcode-select --install`）再试。',
      }
    }
    return { kind: 'local-no-git' }
  }
  return tag === null ? { kind: 'latest' } : { kind: 'tag', tag }
}

/** 这台机器上 git 能不能用（装了并且当前目录是 git 工作区）。 */
function gitAvailable() {
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out.trim() === 'true'
  } catch {
    return false
  }
}

/** 这个 tag 本地有没有；没有就先 `git fetch --tags` 再问一次。 */
function ensureTag(tag) {
  const has = () => {
    try {
      git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])
      return true
    } catch {
      return false
    }
  }
  if (has()) return
  console.log(`  本地没有 ${tag}，先 git fetch --tags …`)
  try {
    git(['fetch', '--tags', '--quiet'], { inherit: true })
  } catch {
    throw new Error(
      `取不到 tag ${tag}：本地没有，fetch 也失败了。先用 \`git fetch --tags\` 手工取一次，` +
        '或者用 `--tag <已有的 tag>` / `--local`（拿当前工作区构建）。',
    )
  }
  if (!has()) {
    throw new Error(
      `tag ${tag} 在本地和远端都没有。看一眼有哪些：\`git tag --list 'v*' --sort=-v:refname | head\`。`,
    )
  }
}

/**
 * 这个 tag 里**有没有打包脚本**（`scripts/bundle-package.mjs`，D538 才有的东西）。
 *
 * 为什么必须有这条预检：`install:app` 用的是**那个 tag 自己的**构建脚本（不拿当前工作区的
 * 脚本去构建旧源码——两份会漂）。而 `v0.6.0` 及更早的 tag 里根本没有打包脚本，硬跑下去
 * 只会得到 `Missing script: bundle:package` 这种看不懂的错。所以这里先看清楚，并给出两条
 * 能照做的路。
 */
function ensureBuildable(tag) {
  try {
    git(['cat-file', '-e', `${tag}:scripts/bundle-package.mjs`])
    return
  } catch {
    throw new Error(
      `tag ${tag} 里还没有打包脚本（\`scripts/bundle-package.mjs\` 是 D538 起的）——` +
        '那一版没法打成可安装的包。两条路：`--local`（拿当前工作区构建并安装），' +
        '或者等一个包含它的新 tag。',
    )
  }
}

/** 最新 tag：先在本地找，一个都没有就先 fetch 一次。 */
function latestTag() {
  const list = () => git(['tag', '--list']).split('\n').filter((t) => t.trim() !== '')
  let latest = pickLatestTag(list())
  if (latest === null) {
    console.log('  本地一个版本 tag 都没有，先 git fetch --tags …')
    try {
      git(['fetch', '--tags', '--quiet'], { inherit: true })
    } catch {
      throw new Error('本地没有任何版本 tag，fetch 也失败了：先 `git fetch --tags`，或者用 `--tag` 指定。')
    }
    latest = pickLatestTag(list())
  }
  if (latest === null) throw new Error('本地没有任何形如 vX.Y.Z 的 tag：用 `--tag` 指定，或者 `--local`。')
  return latest
}

function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
    if (args.tag !== null) args.tag = normalizeTag(args.tag)
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  if (args.help) {
    console.log(
      [
        '一条命令装 AgentDeck（D539）',
        '',
        '  pnpm run install:app [--tag <v0.6.0>] [--local] [--prefix <目录>] [--keep]',
        '',
        '  默认装最新 tag；--tag 指定版本；--local 拿当前工作区构建（不取 tag）。',
        '  没有 git（或这不是 git 仓库）⇒ 自动退回"装当前工作区"，不需要 git。',
        '  装的是 bundle 单包（D538），与当前 checkout 脱开。',
      ].join('\n'),
    )
    return
  }

  let sourceDir = ROOT
  let worktree = null
  let label = '当前工作区'
  try {
    /*
     * ★★ D539 订正：先看 git 在不在——**git 不是前提**（见 `planSource` 的注释）。
     *   没有 git 就直接装当前工作区，而不是让整条命令失败。
     */
    const plan = planSource({ gitAvailable: gitAvailable(), local: args.local, tag: args.tag })
    if (plan.kind === 'error') throw new Error(plan.message)
    if (plan.kind === 'local') {
      console.log('用**当前工作区**构建（--local）：未提交的改动也会进包')
    } else if (plan.kind === 'local-no-git') {
      console.log(
        '这台机器上没有可用的 git（或这个目录不是 git 仓库）⇒ 装**当前工作区**这一份' +
          '（相当于 --local）。装的是这份源码的版本，可能含未发布的改动；要装某个 tag 请先装好 git。',
      )
    } else {
      const tag = plan.kind === 'tag' ? plan.tag : latestTag()
      ensureTag(tag)
      ensureBuildable(tag)
      label = tag
      console.log(`装 ${tag}（从 tag 取一份临时 worktree，不动你的工作区）`)
      fs.mkdirSync(WORKTREES, { recursive: true })
      worktree = path.join(WORKTREES, tag.replace(/[^\w.-]/g, '_'))
      // 上一轮可能留下了同名目录（异常退出）：先摘掉再建
      try {
        git(['worktree', 'remove', '--force', worktree])
      } catch {
        fs.rmSync(worktree, { recursive: true, force: true })
      }
      git(['worktree', 'add', '--detach', '--force', worktree, tag], { inherit: true })
      sourceDir = worktree
    }

    // ── 构建：依赖 + bundle + npm pack（都在 sourceDir 里）──
    console.log('  依赖 …')
    run('pnpm', ['install', '--frozen-lockfile'], { cwd: sourceDir })
    console.log('  构建安装包 …')
    run('pnpm', ['run', 'bundle:package'], { cwd: sourceDir })

    const stage = path.join(sourceDir, '.cache', 'package-stage')
    const tgz = fs
      .readdirSync(stage)
      .filter((f) => f.endsWith('.tgz'))
      .map((f) => path.join(stage, f))
      .sort()
      .at(-1)
    if (tgz === undefined) throw new Error(`构建没产出 tarball（看 ${path.relative(ROOT, stage)}）`)

    // ── 安装：npm 的官方做法（cache 指到仓库内，不碰使用者的 npm 缓存）──
    const npmCache = path.join(ROOT, '.cache', 'npm-cache')
    fs.mkdirSync(npmCache, { recursive: true })
    const prefixArgs = args.prefix === null ? [] : ['--prefix', resolveInstallPrefix(args.prefix)]
    console.log(`  npm i -g ${path.basename(tgz)}${prefixArgs.length > 0 ? `（前缀 ${args.prefix}）` : ''}`)
    try {
      run('npm', ['i', '-g', ...prefixArgs, tgz, '--cache', npmCache], {
        env: { ...process.env, npm_config_cache: npmCache },
      })
    } catch {
      const suggestedPrefix = path.join(os.homedir(), 'agentdeck-bin')
      throw new Error(
        [
          'npm 全局安装失败（多半是全局目录不可写）。两条能照做的路：',
          `  · 换前缀：pnpm run install:app --prefix "${suggestedPrefix}"`,
          `  · 或先配一次：npm config set prefix "${suggestedPrefix}"`,
          `    （然后把 ${installedCommandHint(suggestedPrefix).directory} 加进 PATH）`,
        ].join('\n'),
      )
    }

    const installed = installedCommandHint(args.prefix)
    const binHint = /[\s&|<>^()]/.test(installed.command) ? `"${installed.command}"` : installed.command
    console.log(
      [
        '',
        `✓ 装好了：${label}`,
        '',
        '用：',
        `  ${binHint} --help`,
        `  ${binHint}            # 起 daemon（默认 4517）`,
        '',
        '它和当前这份代码脱开（D538 的 bundle 单包）。要升级就再跑一次这条命令。',
        installed.directory === null
          ? ''
          : `⚠️ ${installed.directory} 要在 PATH 里，否则只能用绝对路径调用。`,
      ]
        .filter((l) => l !== '')
        .join('\n'),
    )
  } finally {
    if (worktree !== null) {
      if (args.keep) console.log(`  --keep：worktree 留在 ${path.relative(ROOT, worktree)}`)
      else {
        try {
          git(['worktree', 'remove', '--force', worktree])
        } catch {
          fs.rmSync(worktree, { recursive: true, force: true })
        }
      }
    }
  }
}

// 只在**直接运行**时干活（被测试 import 时不要装东西）。
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

/** 供测试用：默认装到哪、临时 worktree 放哪。 */
export const paths = { root: ROOT, worktrees: WORKTREES, home: os.homedir() }
