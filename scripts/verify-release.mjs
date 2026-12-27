#!/usr/bin/env node

import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCommand, spawnCommand } from './run-command.mjs'

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/
const START_TIMEOUT_MS = 45_000
export const REQUIRED_PACKAGE_FILES = [
  'dist/agentdeck.mjs',
  'dist/agentdeck-mcp.mjs',
  'dist/agentdeck-update.mjs',
  'dist/index.html',
]

export function parseVerifyReleaseArgs(argv) {
  const out = { tarball: null, version: null, keep: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') continue
    if (arg === '--tarball') {
      out.tarball = argv[index + 1] ?? null
      index += 1
      continue
    }
    if (arg.startsWith('--tarball=')) {
      out.tarball = arg.slice('--tarball='.length)
      continue
    }
    if (arg === '--version') {
      out.version = argv[index + 1] ?? null
      index += 1
      continue
    }
    if (arg.startsWith('--version=')) {
      out.version = arg.slice('--version='.length)
      continue
    }
    if (arg === '--keep') {
      out.keep = true
      continue
    }
    if (arg === '--help' || arg === '-h') {
      out.help = true
      continue
    }
    throw new Error(`不认识的参数：${arg}`)
  }
  if (!out.help && (out.tarball === null || out.tarball === '')) {
    throw new Error('缺少 --tarball <安装包>')
  }
  return out
}

export function versionFromTarball(tarball) {
  const match = /^agentdeck-(.+)\.tgz$/.exec(path.basename(tarball))
  if (match === null || !SEMVER.test(match[1])) return null
  return match[1]
}

export function installedPackageDirectory(prefix, platform = process.platform) {
  return platform === 'win32'
    ? path.win32.join(prefix, 'node_modules', 'agentdeck')
    : path.posix.join(prefix, 'lib', 'node_modules', 'agentdeck')
}

export function installedCommandPath(prefix, platform = process.platform) {
  return platform === 'win32'
    ? path.win32.join(prefix, 'agentdeck.cmd')
    : path.posix.join(prefix, 'bin', 'agentdeck')
}

export function daemonSmokeArgs({ root, port, executable }) {
  return [
    '--port',
    String(port),
    '--data-dir',
    path.join(root, 'data'),
    '--work-root',
    path.join(root, 'workspaces'),
    '--skills-root',
    path.join(root, 'skills'),
    '--skills-mine-root',
    path.join(root, 'skills-mine'),
    '--asr-root',
    path.join(root, 'asr'),
    '--settings',
    path.join(root, 'settings.json'),
    '--no-open',
    '--runtime-key',
    'generic',
    '--executable',
    executable,
  ]
}

function helpText() {
  return [
    '用法：',
    '  pnpm run verify:release -- --tarball <agentdeck-X.Y.Z.tgz> [--version X.Y.Z] [--keep]',
    '',
    '这个检查只使用临时安装前缀和临时数据目录，不安装到使用者当前环境。',
  ].join('\n')
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : null
      server.close((error) => {
        if (error) reject(error)
        else if (port === null) reject(new Error('没有拿到临时端口'))
        else resolve(port)
      })
    })
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function appendBounded(current, chunk, limit = 64 * 1024) {
  const next = current + String(chunk)
  return next.length <= limit ? next : next.slice(next.length - limit)
}

async function stopChild(child, state) {
  if (state.exited) return
  child.kill('SIGTERM')
  const deadline = Date.now() + 10_000
  while (!state.exited && Date.now() < deadline) await sleep(100)
  if (!state.exited) {
    child.kill('SIGKILL')
    const killDeadline = Date.now() + 5_000
    while (!state.exited && Date.now() < killDeadline) await sleep(100)
  }
}

async function waitForDaemon(baseUrl, child, state) {
  const deadline = Date.now() + START_TIMEOUT_MS
  let lastError = null
  while (Date.now() < deadline) {
    if (state.exited) {
      throw new Error(
        `安装后的 daemon 提前退出（exit=${String(state.exitCode)}）\n` +
          `${state.stderr || state.stdout}`.trim(),
      )
    }
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) })
      if (response.ok) {
        const body = await response.json()
        if (body?.status === 'ok') return
      }
    } catch (error) {
      lastError = error
    }
    await sleep(200)
  }
  throw new Error(
    `安装后的 daemon 没在 ${String(START_TIMEOUT_MS / 1000)} 秒内通过 /health\n` +
      `${state.stderr || state.stdout}\n${lastError instanceof Error ? lastError.message : String(lastError ?? '')}`.trim(),
  )
}

async function verifyStaticWeb(baseUrl) {
  const response = await fetch(`${baseUrl}/`)
  if (!response.ok) throw new Error(`daemon 首页返回 ${String(response.status)}`)
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('text/html')) {
    throw new Error(`daemon 首页 content-type 不是 HTML：${contentType || '(空)'}`)
  }
  const html = await response.text()
  if (!html.includes('<div id="app">') || !html.includes('AgentDeck')) {
    throw new Error('daemon 首页不是完整的 AgentDeck 构建产物')
  }
  const asset = /<script[^>]+src="([^"]+\.js)"/.exec(html)?.[1]
  if (asset === undefined) throw new Error('daemon 首页没有引用构建后的 JS 资源')
  const assetUrl = new URL(asset, `${baseUrl}/`).toString()
  const assetResponse = await fetch(assetUrl)
  if (!assetResponse.ok) throw new Error(`daemon 静态脚本返回 ${String(assetResponse.status)}：${asset}`)
  const bytes = (await assetResponse.arrayBuffer()).byteLength
  if (bytes < 100) throw new Error(`daemon 静态脚本为空：${asset}`)
}

async function main() {
  const args = parseVerifyReleaseArgs(process.argv.slice(2))
  if (args.help) {
    process.stdout.write(`${helpText()}\n`)
    return
  }

  const tarball = path.resolve(args.tarball)
  if (!fs.existsSync(tarball)) throw new Error(`安装包不存在：${tarball}`)
  const expectedVersion = args.version ?? versionFromTarball(tarball)
  if (expectedVersion === null || !SEMVER.test(expectedVersion)) {
    throw new Error('版本号无效；请传 --version 或使用 agentdeck-X.Y.Z.tgz 文件名')
  }
  const filenameVersion = versionFromTarball(tarball)
  if (filenameVersion !== null && filenameVersion !== expectedVersion) {
    throw new Error(`安装包文件名版本 ${filenameVersion} 与期望版本 ${expectedVersion} 不一致`)
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-release-smoke-'))
  const prefix = path.join(root, 'prefix')
  const npmCache = path.join(root, 'npm-cache')
  const home = path.join(root, 'home')
  fs.mkdirSync(prefix, { recursive: true })
  fs.mkdirSync(npmCache, { recursive: true })
  fs.mkdirSync(home, { recursive: true })

  let child = null
  const state = { exited: false, exitCode: null, stdout: '', stderr: '' }
  try {
    console.log(`安装临时副本 ${expectedVersion} …`)
    runCommand(
      'npm',
      [
        'install',
        '--global',
        '--prefix',
        prefix,
        '--omit=optional',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--cache',
        npmCache,
        tarball,
      ],
      {
        cwd: root,
        stdio: 'inherit',
        env: { ...process.env, npm_config_cache: npmCache },
      },
    )

    const packageDir = installedPackageDirectory(prefix)
    const installedManifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'))
    if (installedManifest.name !== 'agentdeck' || installedManifest.version !== expectedVersion) {
      throw new Error(
        `安装后的包身份不对：${String(installedManifest.name)}@${String(installedManifest.version)}`,
      )
    }
    for (const relative of REQUIRED_PACKAGE_FILES) {
      if (!fs.existsSync(path.join(packageDir, relative))) {
        throw new Error(`安装包缺少运行文件：${relative}`)
      }
    }

    const command = installedCommandPath(prefix)
    if (!fs.existsSync(command)) throw new Error(`npm 没有生成可执行入口：${command}`)
    const helpOutput = runCommand(command, ['--help'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (!helpOutput.includes('agentdeck') || !helpOutput.includes('--data-dir')) {
      throw new Error('安装后的 agentdeck --help 输出不完整')
    }

    const port = await freePort()
    const baseUrl = `http://127.0.0.1:${String(port)}`
    const cli = path.join(packageDir, 'dist', 'agentdeck.mjs')
    child = spawnCommand(process.execPath, [cli, ...daemonSmokeArgs({ root, port, executable: process.execPath })], {
      cwd: root,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        XDG_CACHE_HOME: path.join(home, '.cache'),
        XDG_DATA_HOME: path.join(home, '.local', 'share'),
        NO_COLOR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      state.stdout = appendBounded(state.stdout, chunk)
    })
    child.stderr?.on('data', (chunk) => {
      state.stderr = appendBounded(state.stderr, chunk)
    })
    child.on('exit', (code) => {
      state.exited = true
      state.exitCode = code
    })

    await waitForDaemon(baseUrl, child, state)
    await verifyStaticWeb(baseUrl)
    console.log(`✓ 安装、启动与静态界面检查通过：agentdeck ${expectedVersion}（${baseUrl}）`)
  } finally {
    if (child !== null) await stopChild(child, state)
    if (args.keep) console.log(`临时目录已保留：${root}`)
    else fs.rmSync(root, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
