#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SCRATCH = path.join(ROOT, '.cache', 'browser-core-probe')
const PROBE_NAME = '_browser-core-probe.html'
const START_TIMEOUT_MS = 45_000
const PROBE_TIMEOUT_MS = Number(process.env['CORE_PROBE_TIMEOUT_MS'] ?? 120_000)

export const DAEMON_ROUTES = [
  'chat',
  'tasks',
  'agents',
  'skills',
  'install',
  'triggers',
  'workflows',
  'settings',
  'about',
]
export const REMOTE_ROUTES = ['skills', 'tools']
export const CORE_WIDTHS = [1280, 760]

const green = (text) => `\x1b[32m${text}\x1b[0m`
const red = (text) => `\x1b[31m${text}\x1b[0m`
const dim = (text) => `\x1b[2m${text}\x1b[0m`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function decodeHtml(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

export function parseProbeOutput(dom) {
  const matched = /<pre id="out">([\s\S]*?)<\/pre>/i.exec(dom)
  if (!matched) return null
  const raw = decodeHtml(matched[1] ?? '').trim()
  if (raw === '' || raw === 'running') return null
  const parsed = JSON.parse(raw)
  return parsed?.done === true ? parsed : null
}

function routeFailure(facts, route, index, width, predicate, description) {
  const item = (facts.routes ?? []).find((entry) => entry.route === route && entry.width === width)
  if (!item) return `${width}px/${route} 缺少量测结果`
  if (predicate(item)) return null
  return `${width}px/${route} ${description}（${JSON.stringify(item)}）`
}

function allRouteFailures(facts, routes, predicate, description) {
  const failures = []
  for (const width of CORE_WIDTHS) {
    for (const [index, route] of routes.entries()) {
      const failure = routeFailure(facts, route, index, width, predicate, description)
      if (failure !== null) failures.push(failure)
    }
  }
  return failures
}

function makeCheck(name, failures) {
  return {
    name,
    ok: failures.length === 0,
    detail: failures.length === 0 ? '' : failures.slice(0, 4).join('；'),
  }
}

export function evaluateDaemonFacts(facts) {
  if (!facts || typeof facts !== 'object' || typeof facts.probeError === 'string') {
    return [makeCheck('daemon 探针内部无异常', [facts?.probeError ?? '没有收到探针事实'])]
  }
  const expectedCount = CORE_WIDTHS.length * DAEMON_ROUTES.length
  const routeFacts = Array.isArray(facts.routes) ? facts.routes : []
  const missing = [...DAEMON_ROUTES.keys()].flatMap((index) =>
    CORE_WIDTHS.flatMap((width) => {
      const route = DAEMON_ROUTES[index]
      return routeFacts.some((entry) => entry.width === width && entry.route === route)
        ? []
        : [`${width}px/${route}`]
    }),
  )
  return [
    makeCheck('daemon 页面挂载且全部路由可见', [
      ...(facts.appFilled === true ? [] : ['#app 没有内容']),
      ...(routeFacts.length === expectedCount ? [] : [`只量到 ${routeFacts.length}/${expectedCount} 个路由`]),
      ...(missing.length === 0 ? [] : [`缺少 ${missing.join(', ')}`]),
      ...allRouteFailures(
        facts,
        DAEMON_ROUTES,
        (item) => item.navCount === DAEMON_ROUTES.length && item.activeIndex === item.expectedIndex && item.pageVisible === true,
        '没有挂到对应侧栏项或主区不可见',
      ),
    ]),
    makeCheck('daemon 每个页面恰好一个 h1，且与侧栏选中项一致', allRouteFailures(
      facts,
      DAEMON_ROUTES,
      (item) => item.h1Count === 1 && item.pageName !== '' && item.pageName === item.navLabel,
      '页名与侧栏不一致',
    )),
    makeCheck('daemon 宽窄视口均无页面级横向溢出', allRouteFailures(
      facts,
      DAEMON_ROUTES,
      (item) => item.documentOverflow <= 2 && item.mainOverflow !== null && item.mainOverflow <= 2,
      '横向溢出',
    )),
    makeCheck('daemon 顶栏保持单行、控件尺寸紧凑', allRouteFailures(
      facts,
      DAEMON_ROUTES,
      (item) =>
        item.topbar?.present === true &&
        item.topbar.overflow <= 1 &&
        item.topbar.singleRow === true &&
        item.topbar.controls.every((control) => control.height > 0 && control.height <= 36 && control.width > 0 && control.width <= 220),
      '顶栏换行、溢出或控件过大',
    )),
    makeCheck('daemon 聊天页切换后保留原 DOM', [
      ...(facts.chat?.tested === true ? [] : ['没有找到聊天页节点']),
      ...(facts.chat?.preservedWhileAway === true ? [] : ['离开聊天页后节点被销毁']),
      ...(facts.chat?.hiddenOnOtherPage === true ? [] : ['非聊天页仍显示聊天页']),
      ...(facts.chat?.reactivated === true ? [] : ['返回后聊天页没有重新激活']),
      ...(facts.chat?.preservedAfterReturn === true ? [] : ['返回聊天页后不是原来的节点']),
    ]),
    makeCheck('daemon 242 轮聊天完整加载但仍只挂载视口附近轮次', [
      ...(facts.chatWindow?.ready === true ? [] : ['242 轮聊天夹具没有就绪']),
      ...(facts.chatWindow?.full?.slots === 242 ? [] : [`只加载了 ${facts.chatWindow?.full?.slots ?? 0}/242 轮`]),
      ...(facts.chatWindow?.full?.hasEarlier === false ? [] : ['加载完后仍声称还有更早轮次']),
      ...(facts.chatWindow?.full?.mounted > 0 && facts.chatWindow.full.mounted <= 24
        ? []
        : [`实际挂载 ${facts.chatWindow?.full?.mounted ?? 0} 轮，窗口应限制在 1–24 轮`]),
      ...(facts.chatWindow?.full?.placeholders > 0 ? [] : ['剩余轮次没有使用占位节点']),
    ]),
    makeCheck('daemon 加载更早聊天轮次时保持滚动锚点', (() => {
      const steps = Array.isArray(facts.chatWindow?.loadEarlier) ? facts.chatWindow.loadEarlier : []
      const failures = []
      if (steps.length !== 8) failures.push(`应分 8 次加载完全部轮次，实际 ${steps.length} 次`)
      for (const [index, step] of steps.entries()) {
        if (step.loaded !== true) failures.push(`第 ${index + 1} 次没有完成`)
        if (typeof step.anchorDelta !== 'number' || step.anchorDelta > 24) {
          failures.push(`第 ${index + 1} 次锚点跳动 ${String(step.anchorDelta)}px`)
        }
      }
      return failures
    })()),
    makeCheck('daemon 242 轮聊天在顶部、中部、底部都按窗口切换', [1, 121, 242].flatMap((seq) => {
      const item = facts.chatWindow?.positions?.[String(seq)]
      const failures = []
      if (item?.scrolled !== true) failures.push(`第 ${seq} 轮滚动未完成`)
      if (item?.position?.mounted !== true || item?.position?.visible !== true) {
        failures.push(`第 ${seq} 轮没有进入可见窗口`)
      }
      if (typeof item?.mounted !== 'number' || item.mounted > 24) {
        failures.push(`第 ${seq} 轮位置挂载 ${String(item?.mounted)} 轮`)
      }
      return failures
    })),
    makeCheck('daemon 聊天切页返回后恢复该对话的滚动位置', [
      ...(facts.chatWindow?.crossPage?.restored === true ? [] : ['滚动位置没有恢复']),
      ...(typeof facts.chatWindow?.crossPage?.topDelta === 'number' && facts.chatWindow.crossPage.topDelta <= 4
        ? []
        : [`scrollTop 偏差 ${String(facts.chatWindow?.crossPage?.topDelta)}px`]),
      ...(typeof facts.chatWindow?.crossPage?.offsetDelta === 'number' && facts.chatWindow.crossPage.offsetDelta <= 8
        ? []
        : [`第 121 轮视口偏移 ${String(facts.chatWindow?.crossPage?.offsetDelta)}px`]),
    ]),
    makeCheck('daemon 浏览器运行期间没有探针错误', Array.isArray(facts.errors) && facts.errors.length === 0
      ? []
      : [`errors=${JSON.stringify(facts.errors ?? null)}`]),
  ]
}

export function evaluateRemoteFacts(facts) {
  if (!facts || typeof facts !== 'object' || typeof facts.probeError === 'string') {
    return [makeCheck('remote 探针内部无异常', [facts?.probeError ?? '没有收到探针事实'])]
  }
  const expectedCount = CORE_WIDTHS.length * REMOTE_ROUTES.length
  const routeFacts = Array.isArray(facts.routes) ? facts.routes : []
  const missing = [...REMOTE_ROUTES.keys()].flatMap((index) =>
    CORE_WIDTHS.flatMap((width) => {
      const route = REMOTE_ROUTES[index]
      return routeFacts.some((entry) => entry.width === width && entry.route === route)
        ? []
        : [`${width}px/${route}`]
    }),
  )
  const skillsRoutes = routeFacts.filter((item) => item.route === 'skills')
  const installFailure = skillsRoutes.some(
    (item) => item.installFormPresent === true && item.installUrlPresent === true,
  ) && skillsRoutes.length === CORE_WIDTHS.length
    ? []
    : ['宽窄视口下都找不到安装表单']
  return [
    makeCheck('remote 页面挂载且全部路由可见', [
      ...(facts.appFilled === true ? [] : ['#app 没有内容']),
      ...(routeFacts.length === expectedCount ? [] : [`只量到 ${routeFacts.length}/${expectedCount} 个路由`]),
      ...(missing.length === 0 ? [] : [`缺少 ${missing.join(', ')}`]),
      ...allRouteFailures(
        facts,
        REMOTE_ROUTES,
        (item) => item.navCount === REMOTE_ROUTES.length && item.activeIndex === item.expectedIndex && item.pageVisible === true,
        '没有挂到对应侧栏项或主区不可见',
      ),
    ]),
    makeCheck('remote 每个页面恰好一个 h1，且与侧栏选中项一致', allRouteFailures(
      facts,
      REMOTE_ROUTES,
      (item) => item.h1Count === 1 && item.pageName !== '' && item.pageName === item.navLabel,
      '页名与侧栏不一致',
    )),
    makeCheck('remote 宽窄视口均无页面级横向溢出', allRouteFailures(
      facts,
      REMOTE_ROUTES,
      (item) => item.documentOverflow <= 2 && item.mainOverflow !== null && item.mainOverflow <= 2,
      '横向溢出',
    )),
    makeCheck('remote 顶栏保持单行、控件尺寸紧凑', allRouteFailures(
      facts,
      REMOTE_ROUTES,
      (item) =>
        item.topbar?.present === true &&
        item.topbar.overflow <= 1 &&
        item.topbar.singleRow === true &&
        item.topbar.controls.every((control) => control.height > 0 && control.height <= 36 && control.width > 0 && control.width <= 220),
      '顶栏换行、溢出或控件过大',
    )),
    makeCheck('remote 安装表单存在', installFailure),
    makeCheck('remote 页面没有未翻译键名', allRouteFailures(
      facts,
      REMOTE_ROUTES,
      (item) => Array.isArray(item.untranslatedKeys) && item.untranslatedKeys.length === 0,
      '出现 remote.* 原文',
    )),
    makeCheck('remote 浏览器运行期间没有探针错误', Array.isArray(facts.errors) && facts.errors.length === 0
      ? []
      : [`errors=${JSON.stringify(facts.errors ?? null)}`]),
  ]
}

export function findChrome(env = process.env, platform = process.platform, exists = fs.existsSync) {
  if (env['CHROME']) return exists(env['CHROME']) ? env['CHROME'] : null
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  if (platform === 'win32') {
    const pf = env['ProgramFiles'] ?? 'C:\\Program Files'
    const pf86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const local = env['LOCALAPPDATA'] ?? ''
    candidates.push(
      `${pf}\\Google Chrome\\Application\\chrome.exe`,
      `${pf86}\\Google Chrome\\Application\\chrome.exe`,
      ...(local === '' ? [] : [`${local}\\Google Chrome\\Application\\chrome.exe`]),
      `${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`,
    )
  }
  return candidates.find((candidate) => exists(candidate)) ?? null
}

function newestSourceMtime() {
  let newest = 0
  let newestFile = ''
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|svelte|css)$/.test(entry.name)) {
        const mtime = fs.statSync(full).mtimeMs
        if (mtime > newest) {
          newest = mtime
          newestFile = path.relative(ROOT, full)
        }
      }
    }
  }
  for (const relative of ['apps/web/src', 'apps/remote/web/src', 'packages/ui/src', 'packages/i18n/src']) {
    walk(path.join(ROOT, relative))
  }
  return { newest, newestFile }
}

function checkBuildFreshness(allowStale) {
  const { newest, newestFile } = newestSourceMtime()
  for (const relative of ['apps/web/dist/index.html', 'apps/remote/web/dist/index.html']) {
    const file = path.join(ROOT, relative)
    if (!fs.existsSync(file)) throw new Error(`${relative} 不存在；先运行 pnpm run build:web`)
    if (!allowStale && fs.statSync(file).mtimeMs < newest) {
      throw new Error(`${relative} 比源码旧（最新源码：${newestFile}）；先运行 pnpm run build:web`)
    }
  }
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

function startNodeEntry(label, entry, args, logPath) {
  const descriptor = fs.openSync(logPath, 'w')
  const child = spawn(
    process.execPath,
    [path.join(ROOT, 'scripts', 'node-entry.mjs'), path.join(ROOT, entry), ...args],
    { cwd: ROOT, stdio: ['ignore', descriptor, descriptor] },
  )
  fs.closeSync(descriptor)
  const state = { exited: false, exitCode: null }
  child.on('exit', (code) => {
    state.exited = true
    state.exitCode = code
  })
  child.on('error', (error) => {
    fs.appendFileSync(logPath, `\nspawn error: ${error.message}\n`)
  })
  return { label, child, state, logPath }
}

async function stopChild(child, state) {
  if (state.exited) return
  child.kill('SIGTERM')
  const deadline = Date.now() + 8_000
  while (!state.exited && Date.now() < deadline) await sleep(100)
  if (!state.exited) {
    child.kill('SIGKILL')
    const killDeadline = Date.now() + 3_000
    while (!state.exited && Date.now() < killDeadline) await sleep(100)
  }
}

async function waitForHealth(url, service) {
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (service.state.exited) {
      const log = fs.existsSync(service.logPath) ? fs.readFileSync(service.logPath, 'utf8') : ''
      throw new Error(`${service.label} 提前退出（exit=${String(service.state.exitCode)}）\n${log}`)
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) })
      if (response.ok) return
    } catch {
      // Startup probes intentionally retry until the service begins listening.
    }
    await sleep(200)
  }
  const log = fs.existsSync(service.logPath) ? fs.readFileSync(service.logPath, 'utf8') : ''
  throw new Error(`${service.label} 没在 ${String(START_TIMEOUT_MS / 1000)} 秒内就绪\n${log}`)
}

async function runChromeSuite({ suite, chrome, baseUrl, distDir, profileDir }) {
  const probePath = path.join(distDir, PROBE_NAME)
  const domPath = path.join(SCRATCH, `${suite}.dom.html`)
  const stderrPath = path.join(SCRATCH, `${suite}.chrome.err`)
  fs.copyFileSync(path.join(HERE, 'probe.html'), probePath)
  fs.rmSync(domPath, { force: true })
  fs.rmSync(stderrPath, { force: true })
  fs.mkdirSync(profileDir, { recursive: true })
  const outDescriptor = fs.openSync(domPath, 'w')
  const errDescriptor = fs.openSync(stderrPath, 'w')
  let chromeChild = null
  try {
    chromeChild = spawn(
      chrome,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--metrics-recording-only',
        '--enable-logging=stderr',
        '--window-size=1400,2200',
        `--user-data-dir=${profileDir}`,
        '--virtual-time-budget=60000',
        '--dump-dom',
        `${baseUrl}/${PROBE_NAME}?suite=${suite}`,
      ],
      { stdio: ['ignore', outDescriptor, errDescriptor] },
    )
    fs.closeSync(outDescriptor)
    fs.closeSync(errDescriptor)
    const deadline = Date.now() + PROBE_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (fs.existsSync(domPath)) {
        const dom = fs.readFileSync(domPath, 'utf8')
        const parsed = parseProbeOutput(dom)
        if (parsed !== null) return { facts: parsed, domPath, stderrPath }
      }
      await sleep(250)
    }
    const stderr = fs.existsSync(stderrPath) ? fs.readFileSync(stderrPath, 'utf8') : ''
    throw new Error(`${suite} 探针没有在超时前产出结果\n${stderr}`)
  } finally {
    if (chromeChild !== null) {
      chromeChild.kill('SIGTERM')
      await sleep(250)
      try {
        chromeChild.kill('SIGKILL')
      } catch {
        // Chrome may already have exited; cleanup must not hide the probe result.
      }
    }
    fs.rmSync(probePath, { force: true })
  }
}

async function runDaemonSuite(chrome) {
  const serviceRoot = path.join(SCRATCH, 'daemon')
  const dataDir = path.join(serviceRoot, 'data')
  const workRoot = path.join(serviceRoot, 'workspaces')
  const skillsRoot = path.join(serviceRoot, 'skills')
  const skillsMineRoot = path.join(serviceRoot, 'skills-mine')
  const asrRoot = path.join(serviceRoot, 'asr')
  const scanRoots = ['claude', 'codex', 'agents'].map((name) => path.join(serviceRoot, 'scan', name))
  for (const dir of [dataDir, workRoot, skillsRoot, skillsMineRoot, asrRoot, ...scanRoots]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const settingsPath = path.join(serviceRoot, 'settings.json')
  fs.writeFileSync(settingsPath, '{}\n')
  const seeded = spawnSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'node-entry.mjs'),
      path.join(ROOT, 'tools', 'browser-core-probe', 'seed-chat.ts'),
      dataDir,
    ],
    { cwd: ROOT, encoding: 'utf8' },
  )
  if (seeded.status !== 0) {
    throw new Error(
      `242 轮聊天夹具写入失败（exit=${String(seeded.status)}）\n` +
        `${seeded.stderr ?? ''}${seeded.stdout ?? ''}`,
    )
  }
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${String(port)}`
  const service = startNodeEntry(
    'daemon',
    'apps/daemon/src/cli.ts',
    [
      '--port', String(port),
      '--no-open',
      '--data-dir', dataDir,
      '--work-root', workRoot,
      '--skills-root', skillsRoot,
      '--skills-mine-root', skillsMineRoot,
      '--asr-root', asrRoot,
      '--settings', settingsPath,
      '--skills-catalog', path.join(ROOT, 'data', 'catalog', 'skills.json'),
      '--skill-scan-dirs', `claude=${scanRoots[0]},codex=${scanRoots[1]},agents=${scanRoots[2]}`,
      '--runtime-key', 'generic',
      '--executable', process.execPath,
    ],
    path.join(SCRATCH, 'daemon.log'),
  )
  try {
    await waitForHealth(`${baseUrl}/health`, service)
    return await runChromeSuite({
      suite: 'daemon',
      chrome,
      baseUrl,
      distDir: path.join(ROOT, 'apps', 'web', 'dist'),
      profileDir: path.join(SCRATCH, 'daemon-chrome-profile'),
    })
  } finally {
    await stopChild(service.child, service.state)
  }
}

async function runRemoteSuite(chrome) {
  const serviceRoot = path.join(SCRATCH, 'remote')
  const dataDir = path.join(serviceRoot, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const syncTool = path.join(serviceRoot, 'fake-sync-tool.mjs')
  fs.writeFileSync(syncTool, "console.log('core-probe-fake-sync')\n")
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${String(port)}`
  const service = startNodeEntry(
    'remote',
    'apps/remote/src/cli.ts',
    ['--port', String(port), '--data-dir', dataDir, '--sync-tool', syncTool],
    path.join(SCRATCH, 'remote.log'),
  )
  try {
    await waitForHealth(`${baseUrl}/api/health`, service)
    return await runChromeSuite({
      suite: 'remote',
      chrome,
      baseUrl,
      distDir: path.join(ROOT, 'apps', 'remote', 'web', 'dist'),
      profileDir: path.join(SCRATCH, 'remote-chrome-profile'),
    })
  } finally {
    await stopChild(service.child, service.state)
  }
}

function printChecks(checks) {
  let failed = 0
  for (const check of checks) {
    if (check.ok) {
      console.log(`${green('✓')} ${check.name}`)
    } else {
      failed += 1
      console.log(`${red('✗')} ${red(check.name)} ${dim(check.detail)}`)
    }
  }
  return failed
}

async function main() {
  const argv = process.argv.slice(2)
  const allowStale = argv.includes('--allow-stale')
  const chrome = findChrome()
  if (chrome === null) {
    throw new Error('找不到 Chrome / Chromium；可用 CHROME=/path/to/chrome 指定')
  }
  checkBuildFreshness(allowStale)
  fs.rmSync(SCRATCH, { recursive: true, force: true })
  fs.mkdirSync(SCRATCH, { recursive: true })

  const suites = { daemon: null, remote: null }
  const infrastructureErrors = []
  const checks = []

  try {
    suites.daemon = await runDaemonSuite(chrome)
    checks.push(...evaluateDaemonFacts(suites.daemon.facts))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    infrastructureErrors.push(`daemon: ${message}`)
    checks.push({ name: 'daemon 浏览器核心冒烟启动', ok: false, detail: message })
  }
  try {
    suites.remote = await runRemoteSuite(chrome)
    checks.push(...evaluateRemoteFacts(suites.remote.facts))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    infrastructureErrors.push(`remote: ${message}`)
    checks.push({ name: 'remote 浏览器核心冒烟启动', ok: false, detail: message })
  }

  const reportPath = path.join(SCRATCH, 'report.json')
  fs.writeFileSync(
    reportPath,
    JSON.stringify({ at: new Date().toISOString(), checks, infrastructureErrors, suites }, null, 2),
  )
  const failed = printChecks(checks)
  console.log(dim(`报告：${path.relative(ROOT, reportPath)}`))
  if (failed === 0 && infrastructureErrors.length === 0) {
    console.log(green(`全部通过：${checks.length} 项`))
    return
  }
  console.log(red(`✗ ${failed} 项没过（共 ${checks.length} 项）`))
  process.exitCode = infrastructureErrors.length > 0 ? 2 : 1
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`${red('✗')} ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  })
}
