#!/usr/bin/env node
/**
 * 本机安装一份**独立运行的副本**（D537）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要它
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者提的问题：「我想用 AgentDeck 来开发 AgentDeck，是否可行」→ 追问
 * 「是否可以通过安装命令，把环境切割开」→ 「不要 `~/.agentdeck-dev/`，我是想本地
 * 安装后，就可以和当前代码脱离开」。
 *
 * 这个仓库**发不了 npm 包**：根 `package.json` 是 `private: true`、没有 `bin`，
 * 而内部依赖全是 `workspace:*`（`pnpm pack` 出来的 tarball 装不上）。所以"安装"
 * 只能是**自包含的一份副本**：源码 + 自己的 `node_modules` + 自己的前端产物。
 *
 * 装好之后它就和当前 checkout **互不相干**：
 *   · 你再怎么改、怎么 `build:web`、怎么跑 `pnpm run check`（这些全部落在**仓库里的**
 *     `.cache/` 与 `apps/<包>/dist/`），都碰不到副本；
 *   · 副本要更新，就**再跑一次这条命令**（它是幂等的：删掉旧副本、重新拷、重新装）。
 *
 * ⚠️ 为什么不是"起第二个实例指向同一份代码"：那样两边共享 `apps/web/dist` 与 `.cache/`
 *   （探针会把页面拷进 dist、测试的临时目录也在 `.cache`）——"切割"就只切了数据，没切代码。
 *
 * ══════════════════════════════════════════════════════════════════
 * 装的是什么
 * ══════════════════════════════════════════════════════════════════
 *
 * 文件清单**来自 git**（`git ls-files`：已跟踪 + 未忽略的新文件），所以自动排除
 * `node_modules/`、`.cache/`、`dist/`、`ref/`、`data/`（除了已跟踪的 `data/catalog/`）
 * ——不维护第二份"该拷什么"的名单，那种名单迟早和 `.gitignore` 打架。
 *
 * 用法：
 *
 *   pnpm run install:local                        # 装到 ~/.agentdeck/app
 *   pnpm run install:local --target /opt/agentdeck
 *   pnpm run install:local --force                # 目标目录不是我们装过的也覆盖
 *   pnpm run install:local --no-install           # 只拷文件（依赖自己装过）
 *   pnpm run install:local --no-build             # 不重建前端产物
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/** 安装标记文件（有它 = 这个目录是我们的安装，可以整份替换）。 */
export const INSTALL_MARKER = '.agentdeck-install.json'

/** 默认安装位置：`~/.agentdeck/app`（数据仍在 `~/.agentdeck/data`，两者并列）。 */
export function defaultTarget(homedir = os.homedir()) {
  return path.join(homedir, '.agentdeck', 'app')
}

/**
 * 目标目录安全检查（纯函数，有测试）。
 *
 * 三条都要拦：装进仓库自己、装进仓库的子目录、把仓库**装进**目标里（后者等于把
 * `rm -rf` 的靶子放在仓库祖先上，一个手滑就没了）。返回 `{ ok: true }` 或
 * `{ ok: false, reason }`。
 */
export function checkTarget(target, repoRoot) {
  const t = path.resolve(target)
  const r = path.resolve(repoRoot)
  if (t === r) return { ok: false, reason: '目标目录就是仓库本身' }
  if (t.startsWith(`${r}${path.sep}`)) {
    return { ok: false, reason: `目标目录在仓库里面（${path.relative(r, t)}）` }
  }
  if (r.startsWith(`${t}${path.sep}`)) {
    return { ok: false, reason: '仓库在目标目录里面——装到这里会把仓库一起清掉' }
  }
  return { ok: true }
}

/**
 * 这个目标现在能不能装（纯函数，有测试）。
 *
 * 已经装过（有标记）⇒ `replace`（幂等：再跑一次就是更新）；存在但不是我们装的
 * ⇒ `refuse`，除非 `--force`（那种目录里可能是使用者的东西，不问就删是事故）。
 */
export function decideInstall({ exists, hasMarker, force }) {
  if (!exists) return 'install'
  if (hasMarker) return 'replace'
  return force ? 'replace' : 'refuse'
}

/** `git ls-files -z` 的输出 → 路径数组（纯函数，有测试）。 */
export function splitNul(text) {
  return text.split('\0').filter((s) => s !== '')
}

/** 安装标记的内容（纯函数，有测试）。 */
export function markerJson({ version, commit, installedAt, source }) {
  return `${JSON.stringify(
    { tool: 'agentdeck', kind: 'local-install', version, commit, installedAt, source },
    null,
    2,
  )}\n`
}

/**
 * 启动脚本（纯函数，有测试）。
 *
 * 只做一件事：把参数原样转给**这份副本**里的 daemon 入口。用绝对路径拼——不能让它在
 * 使用者的当前目录里找 `apps/daemon/...`，那样"装好了却在别的目录起不来"。
 */
export function launcherScript(target) {
  const dir = JSON.stringify(target)
  return [
    '#!/bin/sh',
    '# 由 `pnpm run install:local` 生成：从这份安装目录起 daemon（D537）。',
    'set -e',
    `SELF=${dir}`,
    'exec node "$SELF/scripts/node-entry.mjs" "$SELF/apps/daemon/src/cli.ts" "$@"',
    '',
  ].join('\n')
}

function parseArgs(argv) {
  const out = { target: null, force: false, install: true, build: true, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    // ⚠️ `pnpm run <script> -- --target x` 会把那个 `--` 一并传进来：**吞掉它**
    //   （仓库里 daemon/cli 是"遇到 `--` 直接报错"，脚本这里按 pnpm 的常规用法处理）。
    if (arg === '--') continue
    if (arg === '--target') {
      out.target = argv[i + 1] ?? null
      i += 1
      continue
    }
    if (arg.startsWith('--target=')) {
      out.target = arg.slice('--target='.length)
      continue
    }
    if (arg === '--force') out.force = true
    else if (arg === '--no-install') out.install = false
    else if (arg === '--no-build') out.build = false
    else if (arg === '--help' || arg === '-h') out.help = true
    else throw new Error(`不认识的参数：${arg}`)
  }
  return out
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

/** 拷一份文件并保住权限位（`scripts/*.sh` 的可执行位在副本里也要在）。 */
function copyFilePreservingMode(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to)
  const mode = fs.statSync(from).mode & 0o777
  if (mode !== 0o644) fs.chmodSync(to, mode)
}

function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  if (args.help) {
    console.log(
      [
        '本机安装一份独立运行的 AgentDeck 副本（D537）',
        '',
        '  pnpm run install:local [--target <目录>] [--force] [--no-install] [--no-build]',
        '',
        `目标默认：${defaultTarget()}`,
        '装完用 <目标>/bin/agentdeck 启动（参数与 pnpm run daemon 相同）。',
      ].join('\n'),
    )
    return
  }

  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
  let commit = 'unknown'
  try {
    commit = git(['rev-parse', '--short', 'HEAD']).trim()
  } catch {
    // 不是 git 仓库（比如从 tarball 解出来的）也能装，只是记不下 commit
  }

  const target = path.resolve(args.target === null ? defaultTarget() : args.target)
  const safety = checkTarget(target, ROOT)
  if (!safety.ok) {
    console.error(`✗ 不能装到 ${target}：${safety.reason}`)
    console.error('  换一个目录（默认是 ~/.agentdeck/app）。')
    process.exit(1)
  }
  const exists = fs.existsSync(target) && fs.readdirSync(target).length > 0
  const hasMarker = fs.existsSync(path.join(target, INSTALL_MARKER))
  const decision = decideInstall({ exists, hasMarker, force: args.force })
  if (decision === 'refuse') {
    console.error(`✗ ${target} 存在内容，但不是 AgentDeck 的安装（没有 ${INSTALL_MARKER}）`)
    console.error('  确认那里的东西可以删掉之后，加 --force 重跑；或者用 --target 换一个目录。')
    process.exit(1)
  }

  const nodeMajor = Number(process.versions.node.split('.')[0])
  const nodeMinor = Number(process.versions.node.split('.')[1])
  if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 6)) {
    console.error(`✗ Node ${process.versions.node} 太老：这个项目直接跑 .ts，要 ≥22.6（推荐 24）`)
    process.exit(1)
  }

  console.log(`AgentDeck ${version}（${commit}）→ ${target}`)
  if (decision === 'replace') {
    console.log('  目标已存在：整份替换（数据在 ~/.agentdeck/data，不在这里，不会被删）')
    fs.rmSync(target, { recursive: true, force: true })
  }
  fs.mkdirSync(target, { recursive: true })

  // ── ① 拷文件：清单来自 git（已跟踪 + 未忽略的新文件）──
  let files
  try {
    files = splitNul(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']))
  } catch (err) {
    console.error('✗ 读取文件清单失败（需要 git）：', err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  let bytes = 0
  for (const rel of files) {
    const from = path.join(ROOT, rel)
    if (!fs.existsSync(from)) continue // 工作区里被删掉、git 里还在
    bytes += fs.statSync(from).size
    copyFilePreservingMode(from, path.join(target, rel))
  }
  console.log(`  拷入 ${files.length} 个文件（${(bytes / 1024 / 1024).toFixed(1)} MB）`)

  // ── ② 标记 + 启动脚本（先写，装失败时也看得出这是我们装的目录）──
  fs.writeFileSync(
    path.join(target, INSTALL_MARKER),
    markerJson({
      version,
      commit,
      installedAt: new Date().toISOString(),
      source: ROOT,
    }),
    'utf8',
  )
  const binDir = path.join(target, 'bin')
  fs.mkdirSync(binDir, { recursive: true })
  const launcher = path.join(binDir, 'agentdeck')
  fs.writeFileSync(launcher, launcherScript(target), 'utf8')
  fs.chmodSync(launcher, 0o755)

  // ── ③ 依赖与前端产物（都可跳过：重装只为拿新代码时不必再等一遍）──
  if (args.install) {
    console.log('  pnpm install --frozen-lockfile …')
    try {
      execFileSync('pnpm', ['install', '--frozen-lockfile'], { cwd: target, stdio: 'inherit' })
    } catch {
      console.error('✗ 依赖安装失败：上面是 pnpm 的原话。装好 pnpm 后重跑即可（已拷的文件不白费）。')
      process.exit(1)
    }
  }
  if (args.build) {
    console.log('  pnpm run build:web …')
    try {
      execFileSync('pnpm', ['run', 'build:web'], { cwd: target, stdio: 'inherit' })
    } catch {
      console.error('✗ 前端产物构建失败：修好之后重跑（副本里已有依赖，会快很多）。')
      process.exit(1)
    }
  }

  const dataDir = path.join(os.homedir(), '.agentdeck', 'data')
  console.log(
    [
      '',
      `✓ 装好了：${target}`,
      '',
      '起它（参数与 `pnpm run daemon` 完全一样）：',
      `  ${launcher} --no-open`,
      '',
      '它和当前这份代码**已经脱开**：你在这边改代码、跑 check / build:web、跑探针，',
      '都只落在仓库自己的 .cache/ 与 apps/<包>/dist/，碰不到副本。要更新副本就再跑一次',
      '这条安装命令（幂等，数据不动）。',
      '',
      `⚠️ 数据目录默认还是 ${dataDir}：同时起"仓库里的 daemon"和这份副本会抢同一个`,
      '   store 与同一个端口。同时用就给其中一个换（技能也是两个根，一并换掉才是真隔离）：',
      `     ${path.basename(launcher)} --port 4519 \\`,
      '       --data-dir ~/.agentdeck/data-dev --work-root ~/agentdeck-workspace-dev \\',
      '       --skills-root ~/.agentdeck/skills-dev --skills-mine-root ~/.agentdeck/skills-mine-dev',
    ].join('\n'),
  )
}

// 只在**直接运行**时干活（被测试 import 时不要装东西）。
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
