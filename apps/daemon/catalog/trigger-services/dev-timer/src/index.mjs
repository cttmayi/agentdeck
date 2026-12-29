import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'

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
const everyMs = Number(config.everySeconds) * 1000
const initialDelayMs = Number(config.initialDelaySeconds) * 1000
const startedAt = Date.now()
const statePath = join(dataDir, 'timer-state.json')
let lastCompletedSlot = 0
let pending = null
let lastCheckCompletedAt = null
let lastError = null

await mkdir(dataDir, { recursive: true })
try {
  const saved = JSON.parse(await readFile(statePath, 'utf8'))
  if (Number.isFinite(saved.lastCompletedSlot)) lastCompletedSlot = saved.lastCompletedSlot
  if (saved.pending && typeof saved.pending.requestId === 'string') pending = saved.pending
} catch {}

async function saveState() {
  const target = `${statePath}.tmp`
  await writeFile(target, `${JSON.stringify({ lastCompletedSlot, pending }, null, 2)}\n`)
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
      nextCheckAt: Date.now() + everyMs,
      message: lastError,
      metrics: { intervalSeconds: Number(config.everySeconds), pending: pending !== null },
    })
    if (!response.ok) console.error('心跳被拒绝', response.status, payload)
  } catch (error) {
    console.error('心跳发送失败', error instanceof Error ? error.message : String(error))
  }
}

async function deliverDueTick() {
  const now = Date.now()
  if (now - startedAt < initialDelayMs) {
    lastCheckCompletedAt = now
    return
  }
  if (pending === null) {
    const slot = startedAt + initialDelayMs + Math.floor((now - startedAt - initialDelayMs) / everyMs) * everyMs
    if (slot <= lastCompletedSlot) {
      lastCheckCompletedAt = now
      return
    }
    pending = {
      requestId: `timer-${slot}`,
      slot,
      occurredAt: new Date(slot).toISOString(),
    }
    await saveState()
  }
  try {
    const { response, payload } = await post(
      `/api/trigger-services/${encodeURIComponent(serviceId)}/requests`,
      {
        requestId: pending.requestId,
        occurredAt: pending.occurredAt,
        correlationKey: 'dev-timer',
        title: config.title,
        task: config.task,
        data: { scheduledFor: pending.occurredAt, slot: pending.slot },
        execution: { agentId: config.agent },
      },
      { 'idempotency-key': pending.requestId },
    )
    if (response.ok) {
      lastCompletedSlot = Math.max(lastCompletedSlot, pending.slot)
      pending = null
      lastError = null
      lastCheckCompletedAt = Date.now()
      await saveState()
      return
    }
    lastError = `平台拒绝定时触发（${response.status}）：${payload?.error ?? '未知错误'}`
    console.error(lastError)
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      lastCompletedSlot = Math.max(lastCompletedSlot, pending.slot)
      pending = null
      lastCheckCompletedAt = Date.now()
      await saveState()
    }
  } catch (error) {
    lastError = `平台暂时不可达：${error instanceof Error ? error.message : String(error)}`
    console.error(lastError)
  }
}

await heartbeat()
const heartbeatTimer = setInterval(heartbeat, heartbeatIntervalMs)
const checkTimer = setInterval(() => { void deliverDueTick() }, Math.min(1000, everyMs))
void deliverDueTick()

async function shutdown() {
  clearInterval(heartbeatTimer)
  clearInterval(checkTimer)
  await saveState().catch(() => undefined)
  process.exit(0)
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
