import { createHash } from 'node:crypto'
import { readFile, readdir, stat, writeFile, mkdir, rename } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const serviceId = process.env.AGENTDECK_SERVICE_ID
const token = process.env.AGENTDECK_SERVICE_TOKEN
const runId = process.env.AGENTDECK_SERVICE_RUN_ID
const controlUrl = process.env.AGENTDECK_CONTROL_URL
const configPath = process.env.AGENTDECK_SERVICE_CONFIG
const dataDir = process.env.AGENTDECK_SERVICE_DATA_DIR
const heartbeatIntervalMs = Number(process.env.AGENTDECK_HEARTBEAT_INTERVAL_MS ?? '15000')

if (!serviceId || !token || !runId || !controlUrl || !configPath || !dataDir) {
  console.error('缺少 AgentDeck 注入的服务运行信息')
  process.exit(1)
}

const config = JSON.parse(await readFile(configPath, 'utf8'))
const settleMs = Number(config.settleSeconds) * 1000
const pollMs = Number(config.pollSeconds) * 1000
const statePath = join(dataDir, 'directory-state.json')
let baseline = {}
let candidate = null
let candidateSince = 0
let pending = null
let initialized = false
let lastCheckCompletedAt = null
let lastError = null

await mkdir(dataDir, { recursive: true })
try {
  const saved = JSON.parse(await readFile(statePath, 'utf8'))
  if (saved && typeof saved.files === 'object' && saved.files !== null) baseline = saved.files
  if (saved?.pending && typeof saved.pending.requestId === 'string') pending = saved.pending
  initialized = saved?.initialized === true
} catch {}

async function saveState() {
  const target = `${statePath}.tmp`
  await writeFile(target, `${JSON.stringify({ initialized, files: baseline, pending }, null, 2)}\n`)
  await rename(target, statePath)
}

async function post(path, body, extraHeaders = {}) {
  const response = await fetch(`${controlUrl.replace(/\/+$/, '')}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-agentdeck-run-id': runId,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
  const text = await response.text()
  let payload = null
  try { payload = text ? JSON.parse(text) : null } catch {}
  return { response, payload }
}

async function heartbeat() {
  try {
    const { response, payload } = await post(`/api/trigger-services/${encodeURIComponent(serviceId)}/heartbeat`, {
      state: lastError ? 'degraded' : 'running',
      lastCheckCompletedAt,
      nextCheckAt: Date.now() + pollMs,
      message: lastError,
      metrics: { watchedFiles: Object.keys(baseline).length, pending: pending !== null },
    })
    if (!response.ok) console.error('心跳被拒绝', response.status, payload)
  } catch (error) {
    console.error('心跳发送失败', error instanceof Error ? error.message : String(error))
  }
}

function extensionAllowed(path) {
  const configured = Array.isArray(config.includeExtensions) ? config.includeExtensions : []
  if (configured.length === 0) return true
  const lower = path.toLowerCase()
  return configured.some((item) => lower.endsWith(String(item).toLowerCase()))
}

async function scanDirectory(root, recursive, ignoreHidden, result, prefix = '') {
  const entries = await readdir(join(root, prefix), { withFileTypes: true })
  for (const entry of entries) {
    if (ignoreHidden && entry.name.startsWith('.')) continue
    const rel = prefix ? join(prefix, entry.name) : entry.name
    const full = join(root, rel)
    if (entry.isDirectory()) {
      if (recursive) await scanDirectory(root, recursive, ignoreHidden, result, rel)
      continue
    }
    if (!entry.isFile() || !extensionAllowed(rel)) continue
    const info = await stat(full, { bigint: true }).catch(() => null)
    if (info === null) continue
    const normalized = sep === '/' ? rel : rel.split(sep).join('/')
    result[normalized] = {
      fingerprint: `${info.size}:${info.mtimeNs}`,
      size: Number(info.size),
      mtimeMs: Number(info.mtimeNs / 1000000n),
    }
  }
}

function snapshotKey(snapshot) {
  return Object.keys(snapshot).sort().map((path) => `${path}:${snapshot[path].fingerprint}`).join('|')
}

function diffSnapshots(before, after) {
  const changes = []
  for (const [path, info] of Object.entries(after)) {
    if (!(path in before)) changes.push({ action: 'added', path, fingerprint: info.fingerprint })
    else if (before[path].fingerprint !== info.fingerprint) changes.push({ action: 'changed', path, fingerprint: info.fingerprint })
  }
  for (const path of Object.keys(before)) {
    if (!(path in after)) changes.push({ action: 'removed', path, fingerprint: 'removed' })
  }
  return changes.sort((left, right) => left.path.localeCompare(right.path))
}

function render(template, files) {
  return String(template).replaceAll('{{files}}', files)
}

async function deliverPending() {
  if (pending === null) return
  const configuredWorkDir = String(config.directory ?? '').trim()
  if (!isAbsolute(configuredWorkDir)) {
    lastError = '监听目录必须是完整绝对路径'
    console.error(lastError)
    return
  }
  const workDir = resolve(configuredWorkDir)
  const files = pending.changes.map((change) => `${change.action}:${change.path}`).join('\n')
  try {
    const { response, payload } = await post(
      `/api/trigger-services/${encodeURIComponent(serviceId)}/requests`,
      {
        requestId: pending.requestId,
        triggerKey: 'files-changed',
        occurredAt: pending.occurredAt,
        correlationKey: config.correlationKey || 'directory',
        title: render(config.title, files),
        task: render(config.task, files || '（没有文件名）'),
        data: { directory: config.directory, changes: pending.changes },
        execution: { workDir },
      },
      { 'idempotency-key': pending.requestId },
    )
    if (response.ok) {
      for (const change of pending.changes) {
        if (change.action === 'removed') delete baseline[change.path]
        else if (pending.after[change.path]) baseline[change.path] = pending.after[change.path]
      }
      candidate = null
      pending = null
      lastError = null
      lastCheckCompletedAt = Date.now()
      await saveState()
      return
    }
    lastError = `平台拒绝目录触发（${response.status}）：${payload?.error ?? '未知错误'}`
    console.error(lastError)
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      pending = null
      await saveState()
    }
  } catch (error) {
    lastError = `平台暂时不可达：${error instanceof Error ? error.message : String(error)}`
    console.error(lastError)
  }
}

async function checkOnce() {
  if (pending !== null) {
    await deliverPending()
    if (pending !== null) return
  }
  const current = {}
  try {
    await scanDirectory(config.directory, Boolean(config.recursive), Boolean(config.ignoreHidden), current)
    lastCheckCompletedAt = Date.now()
    lastError = null
    if (!initialized) {
      initialized = true
      baseline = current
      await saveState()
      return
    }
    const changes = diffSnapshots(baseline, current)
    if (changes.length === 0) {
      candidate = null
      return
    }
    if (candidate === null || snapshotKey(candidate) !== snapshotKey(current)) {
      candidate = current
      candidateSince = Date.now()
      return
    }
    if (Date.now() - candidateSince < settleMs) return
    const stableChanges = diffSnapshots(baseline, candidate || current)
    if (stableChanges.length === 0) {
      candidate = null
      return
    }
    const digest = createHash('sha256')
      .update(JSON.stringify(stableChanges.map((change) => [change.action, change.path, change.fingerprint])))
      .digest('hex')
      .slice(0, 24)
    pending = {
      requestId: `directory-${digest}`,
      occurredAt: new Date().toISOString(),
      changes: stableChanges,
      after: structuredClone(candidate || current),
    }
    await saveState()
    await deliverPending()
  } catch (error) {
    lastError = `目录检查失败：${error instanceof Error ? error.message : String(error)}`
  }
}

await heartbeat()
const heartbeatTimer = setInterval(heartbeat, heartbeatIntervalMs)
const checkTimer = setInterval(() => { void checkOnce() }, pollMs)
void checkOnce()

async function shutdown() {
  clearInterval(heartbeatTimer)
  clearInterval(checkTimer)
  await saveState().catch(() => undefined)
  process.exit(0)
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
