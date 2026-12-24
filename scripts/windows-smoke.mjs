#!/usr/bin/env node

import fs from 'node:fs'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DirectoryWatchRuntime } from '../apps/daemon/src/directory-watch.ts'
import { revealCommandFor } from '../apps/daemon/src/reveal.ts'
import { spawnCommand } from './run-command.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const START_TIMEOUT_MS = 45_000
const WATCH_TIMEOUT_MS = 20_000
const WATCH_SETTLE_MS = 300

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function windowsDaemonArgs({ root, port, executable }) {
  const scanRoots = ['claude', 'codex', 'agents'].map((name) => path.join(root, 'scan', name))
  return [
    '--port',
    String(port),
    '--no-open',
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
    '--skills-catalog',
    path.join(ROOT, 'data', 'catalog', 'skills.json'),
    '--skill-scan-dirs',
    `claude=${scanRoots[0]},codex=${scanRoots[1]},agents=${scanRoots[2]}`,
    '--runtime-key',
    'generic',
    '--executable',
    executable,
  ]
}

export function windowsWatchSource(root) {
  return {
    kind: 'directory',
    root,
    include: ['**/*.txt'],
    actions: ['added', 'changed', 'removed'],
    groupBy: 'all',
    settleMs: WATCH_SETTLE_MS,
  }
}

export function listingFailures(listing, expectedRoot, childName) {
  if (!listing || typeof listing !== 'object') return ['目录接口没有返回对象']
  const failures = []
  if (listing.path !== expectedRoot) {
    failures.push(`当前路径不一致：${String(listing.path)} != ${expectedRoot}`)
  }
  const child = Array.isArray(listing.entries)
    ? listing.entries.find((entry) => entry?.name === childName)
    : undefined
  if (!child) {
    failures.push(`子目录没有出现在列表里：${childName}`)
    return failures
  }
  if (child.kind !== 'dir') failures.push(`子目录类型不对：${String(child.kind)}`)
  if (child.path !== path.join(expectedRoot, childName)) {
    failures.push(`子目录绝对路径不一致：${String(child.path)}`)
  }
  return failures
}

export function revealConstraintFailures(actual, dir) {
  const failures = []
  if (actual?.command !== 'explorer.exe') {
    failures.push(`reveal 命令不是 explorer.exe：${String(actual?.command)}`)
  }
  const expectedArgs = ['/n,', dir]
  if (JSON.stringify(actual?.args) !== JSON.stringify(expectedArgs)) {
    failures.push(`reveal 参数不是新建窗口形式：${JSON.stringify(actual?.args)}`)
  }
  return failures
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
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

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck windows & 目录 smoke-'))
}

function startDaemon(root, port) {
  const state = { exited: false, exitCode: null, logs: '' }
  const child = spawnCommand(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'node-entry.mjs'),
      path.join(ROOT, 'apps', 'daemon', 'src', 'cli.ts'),
      ...windowsDaemonArgs({ root, port, executable: process.execPath }),
    ],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const append = (chunk) => {
    state.logs = `${state.logs}${String(chunk)}`.slice(-64 * 1024)
  }
  child.stdout?.on('data', append)
  child.stderr?.on('data', append)
  child.on('error', (error) => append(`spawn error: ${error.message}\n`))
  child.on('exit', (code) => {
    state.exited = true
    state.exitCode = code
  })
  return { child, state }
}

async function stopChild(child, state) {
  if (state.exited) return
  child.kill()
  const deadline = Date.now() + 10_000
  while (!state.exited && Date.now() < deadline) await sleep(100)
  if (!state.exited) {
    child.kill('SIGKILL')
    const killDeadline = Date.now() + 5_000
    while (!state.exited && Date.now() < killDeadline) await sleep(100)
  }
}

async function waitForDaemon(baseUrl, service) {
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (service.state.exited) {
      throw new Error(`daemon 提前退出（exit=${String(service.state.exitCode)}）\n${service.state.logs}`)
    }
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) })
      if (response.ok) return
    } catch {
      // Startup is intentionally retried until the listener is ready.
    }
    await sleep(200)
  }
  throw new Error(`daemon 没有在 ${String(START_TIMEOUT_MS / 1000)} 秒内就绪\n${service.state.logs}`)
}

async function verifyDirectoryListing(baseUrl, root, expectedRoot, childName) {
  const url = new URL('/api/fs/dirs', baseUrl)
  url.searchParams.set('path', expectedRoot)
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) {
    throw new Error(`目录接口返回 ${String(response.status)}：${await response.text()}`)
  }
  const listing = await response.json()
  const failures = listingFailures(listing, expectedRoot, childName)
  if (failures.length > 0) throw new Error(`目录列表不符合预期：${failures.join('；')}`)

  const childUrl = new URL('/api/fs/dirs', baseUrl)
  childUrl.searchParams.set('path', path.join(expectedRoot, childName))
  const childResponse = await fetch(childUrl, { signal: AbortSignal.timeout(10_000) })
  if (!childResponse.ok) {
    throw new Error(`子目录接口返回 ${String(childResponse.status)}：${await childResponse.text()}`)
  }
  const childListing = await childResponse.json()
  if (childListing?.path !== path.join(expectedRoot, childName)) {
    throw new Error(`子目录接口路径不一致：${String(childListing?.path)}`)
  }

  const placedFile = '普通 文件 & 示例.txt'
  await writeFile(path.join(root, childName, placedFile), 'windows smoke\n')
  const fileResponse = await fetch(childUrl, { signal: AbortSignal.timeout(10_000) })
  const fileListing = await fileResponse.json()
  const file = fileListing?.entries?.find((entry) => entry?.name === placedFile)
  if (!file || file.kind !== 'file' || file.path !== path.join(expectedRoot, childName, placedFile)) {
    throw new Error(`中文与 & 文件名没有正确列出：${JSON.stringify(file ?? null)}`)
  }
}

async function waitForDelta(deltas, startIndex, predicate, label) {
  const deadline = Date.now() + WATCH_TIMEOUT_MS
  while (Date.now() < deadline) {
    const found = deltas.slice(startIndex).find(predicate)
    if (found !== undefined) return found
    await sleep(100)
  }
  throw new Error(`目录监听没有在超时前观察到${label}`)
}

async function verifyDirectoryWatch(watchRoot, stateDir) {
  const deltas = []
  let lockTail = Promise.resolve()
  const runExclusive = (work) => {
    const next = lockTail.then(work, work)
    lockTail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
  const runtime = new DirectoryWatchRuntime({
    dataDir: stateDir,
    triggerId: 'windows-smoke',
    source: windowsWatchSource(watchRoot),
    watchEnabled: true,
    runExclusive,
    onDelta: async () => {},
    afterCommit: async (delta) => {
      deltas.push(delta)
    },
  })
  try {
    await runtime.start()
    if (runtime.status().state !== 'watching') {
      throw new Error(`目录监听没有进入 watching：${JSON.stringify(runtime.status())}`)
    }

    const watchedFile = path.join(watchRoot, '大 文件 & watch.txt')
    let cursor = deltas.length
    await writeFile(watchedFile, 'first\n')
    await waitForDelta(
      deltas,
      cursor,
      (delta) => delta.added.some((file) => file.relativePath === '大 文件 & watch.txt'),
      '新增文件',
    )

    cursor = deltas.length
    await writeFile(watchedFile, 'first\nsecond\n')
    await waitForDelta(
      deltas,
      cursor,
      (delta) => delta.changed.some((file) => file.relativePath === '大 文件 & watch.txt'),
      '文件修改',
    )

    cursor = deltas.length
    await rm(watchedFile)
    await waitForDelta(
      deltas,
      cursor,
      (delta) => delta.removed.includes('大 文件 & watch.txt'),
      '文件删除',
    )
  } finally {
    runtime.stop()
  }
}

async function main() {
  if (process.platform !== 'win32') {
    console.log(`跳过 Windows 真 OS 冒烟：当前平台是 ${process.platform}`)
    return
  }

  const tempRoot = makeTempRoot()
  const serviceRoot = path.join(tempRoot, 'service')
  const listingRoot = path.join(tempRoot, '列表 & 目录')
  const childName = '子目录 & folder'
  const watchRoot = path.join(tempRoot, '监听 & 目录')
  for (const dir of [
    serviceRoot,
    listingRoot,
    path.join(listingRoot, childName),
    watchRoot,
    ...['claude', 'codex', 'agents'].map((name) => path.join(serviceRoot, 'scan', name)),
  ]) {
    await mkdir(dir, { recursive: true })
  }
  await writeFile(path.join(serviceRoot, 'settings.json'), '{}\n')

  let service = null
  try {
    const port = await freePort()
    const baseUrl = `http://127.0.0.1:${String(port)}`
    service = startDaemon(serviceRoot, port)
    await waitForDaemon(baseUrl, service)

    const expectedListingRoot = await realpath(listingRoot)
    await verifyDirectoryListing(baseUrl, listingRoot, expectedListingRoot, childName)

    const revealFailures = revealConstraintFailures(revealCommandFor('win32', watchRoot), watchRoot)
    if (revealFailures.length > 0) {
      throw new Error(`Windows 打开目录命令不符合约束：${revealFailures.join('；')}`)
    }

    await verifyDirectoryWatch(watchRoot, path.join(serviceRoot, 'watch-state'))
    console.log(`Windows 真 OS 冒烟通过：目录列表、真实目录监听、Explorer 命令约束`)
  } finally {
    if (service !== null) await stopChild(service.child, service.state)
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    } catch (error) {
      console.warn(`临时目录清理失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
