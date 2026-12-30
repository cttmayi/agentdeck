import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, rename, stat, writeFile } from 'node:fs/promises'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { spawnProcessTree, type ProcessHandle } from '@agentdeck/agent-core'
import { join } from 'node:path'
import { ensureDir } from '@agentdeck/store-file'
import type { TriggerServiceStore } from './trigger-services-store.ts'
import { triggerServiceEntrypoint } from './trigger-service-model.ts'
import {
  TriggerPythonInterpreter,
  isolatedTriggerServiceEnvironment,
  triggerServiceEnvironmentPresent,
  triggerServicePythonExecutable,
} from './trigger-service-environment.ts'

export type TriggerServiceProcessState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'degraded'
  | 'warning'
  | 'restarting'
  | 'failed'

export interface TriggerServiceRuntimeView {
  serviceId: string
  state: TriggerServiceProcessState
  runId: string | null
  pid: number | null
  startedAt: number | null
  lastHeartbeatAt: number | null
  lastCheckCompletedAt: number | null
  nextCheckAt: number | null
  reportedState: string | null
  message: string | null
  metrics: Record<string, unknown>
  missedHeartbeats: number
  restartCount: number
  autoRecoveryCount: number
  consecutiveStartFailures: number
  nextRestartAt: number | null
  lastExitCode: number | null
  lastError: string | null
  logTail: string
}

interface RuntimeEntry extends TriggerServiceRuntimeView {
  token: string | null
  child: ProcessHandle | null
  logStream: WriteStream | null
  generation: number
  intentionalStop: boolean
  healthyOnce: boolean
  restartTimer: NodeJS.Timeout | null
}

interface RuntimeOptions {
  store: TriggerServiceStore
  controlUrl: string
  nodePath?: string
  pythonPath?: string
  pythonInterpreter?: TriggerPythonInterpreter
  platform?: NodeJS.Platform
  heartbeatIntervalMs?: number
  startupGraceMs?: number
  monitorIntervalMs?: number
  restartBackoffMs?: number[]
}

export type TriggerServiceAuthorization = {
  ok: true
  runId: string
} | {
  ok: false
  status: 401 | 409
  code: 'unauthorized' | 'stale_run' | 'service_unavailable'
  error: string
}

function emptyEntry(serviceId: string): RuntimeEntry {
  return {
    serviceId,
    state: 'stopped',
    runId: null,
    pid: null,
    startedAt: null,
    lastHeartbeatAt: null,
    lastCheckCompletedAt: null,
    nextCheckAt: null,
    reportedState: null,
    message: null,
    metrics: {},
    missedHeartbeats: 0,
    restartCount: 0,
    autoRecoveryCount: 0,
    consecutiveStartFailures: 0,
    nextRestartAt: null,
    lastExitCode: null,
    lastError: null,
    logTail: '',
    token: null,
    child: null,
    logStream: null,
    generation: 0,
    intentionalStop: false,
    healthyOnce: false,
    restartTimer: null,
  }
}

function constantTimeEquals(expected: string, actual: string): boolean {
  const left = Buffer.from(expected)
  const right = Buffer.from(actual)
  return left.length === right.length && timingSafeEqual(left, right)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalTimestamp(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value)
  throw new Error(`${field} 必须是 ISO 时间或毫秒时间戳`)
}

async function closeWriteStream(stream: WriteStream | null): Promise<void> {
  if (stream === null || stream.closed) return
  await new Promise<void>((resolve) => {
    stream.once('close', resolve)
    stream.end()
  })
}

export class TriggerServiceRuntime {
  private readonly store: TriggerServiceStore
  private readonly controlUrl: string
  private readonly nodePath: string
  private readonly platform: NodeJS.Platform
  private readonly pythonInterpreter: TriggerPythonInterpreter
  private readonly heartbeatIntervalMs: number
  private readonly startupGraceMs: number
  private readonly monitorIntervalMs: number
  private readonly restartBackoffMs: number[]
  private readonly entries = new Map<string, RuntimeEntry>()
  private monitorTimer: NodeJS.Timeout | null = null
  private closing = false

  constructor(options: RuntimeOptions) {
    this.store = options.store
    this.controlUrl = options.controlUrl.replace(/\/+$/, '')
    this.nodePath = options.nodePath ?? process.execPath
    this.platform = options.platform ?? process.platform
    this.pythonInterpreter = options.pythonInterpreter
      ?? new TriggerPythonInterpreter(
        options.pythonPath === undefined ? {} : { pythonPath: options.pythonPath },
      )
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000
    this.startupGraceMs = options.startupGraceMs ?? Math.max(45_000, this.heartbeatIntervalMs * 3)
    this.monitorIntervalMs = options.monitorIntervalMs ?? 1_000
    this.restartBackoffMs = options.restartBackoffMs ?? [2_000, 10_000, 30_000]
  }

  private entry(serviceId: string): RuntimeEntry {
    let current = this.entries.get(serviceId)
    if (current === undefined) {
      current = emptyEntry(serviceId)
      this.entries.set(serviceId, current)
    }
    return current
  }

  private view(entry: RuntimeEntry): TriggerServiceRuntimeView {
    const {
      token: _token,
      child: _child,
      logStream: _logStream,
      generation: _generation,
      intentionalStop: _intentionalStop,
      healthyOnce: _healthyOnce,
      restartTimer: _restartTimer,
      ...view
    } = entry
    void _token
    void _child
    void _logStream
    void _generation
    void _intentionalStop
    void _healthyOnce
    void _restartTimer
    return structuredClone(view)
  }

  get(serviceId: string): TriggerServiceRuntimeView {
    return this.view(this.entry(serviceId))
  }

  list(serviceIds: readonly string[]): TriggerServiceRuntimeView[] {
    return serviceIds.map((id) => this.get(id))
  }

  async startAll(): Promise<void> {
    if (this.monitorTimer === null) {
      this.monitorTimer = setInterval(() => this.monitor(), this.monitorIntervalMs)
      this.monitorTimer.unref()
    }
    await this.sync()
  }

  async sync(): Promise<void> {
    const services = this.store.list()
    const activeIds = new Set(services.map((service) => service.id))
    for (const id of this.entries.keys()) {
      if (!activeIds.has(id)) await this.stop(id)
    }
    for (const service of services) {
      if (service.enabled) await this.start(service.id)
      else await this.stop(service.id)
    }
  }

  private async prepareLog(serviceId: string): Promise<string> {
    const dir = join(this.store.serviceDir(serviceId), 'logs')
    await ensureDir(dir)
    const path = join(dir, 'runtime.log')
    const current = await stat(path).catch(() => null)
    if (current !== null && current.size > 1024 * 1024) {
      await rename(path, join(dir, 'runtime.1.log')).catch(() => undefined)
      await writeFile(path, '')
    }
    return path
  }

  async start(serviceId: string): Promise<void> {
    if (this.closing) return
    const service = this.store.get(serviceId)
    if (service === null || !service.enabled) return
    const entry = this.entry(serviceId)
    if (entry.child !== null || entry.restartTimer !== null) return
    if (entry.state === 'failed') return
    const packageDir = this.store.packageDir(serviceId)
    const environmentReady = await triggerServiceEnvironmentPresent(
      packageDir,
      service.manifest,
      service.environment,
      this.platform,
    )
    if (!environmentReady) {
      const missingInstalledEnvironment = service.environment.dependencyState === 'ready'
      const message = missingInstalledEnvironment
        ? '服务独立依赖环境已缺失或损坏，请重新安装依赖'
        : service.environment.dependencyState === 'failed'
          ? service.environment.lastError ?? '运行依赖安装失败，请重新安装依赖'
          : '运行依赖尚未安装，请先在触发器页安装依赖'
      if (missingInstalledEnvironment) {
        await this.store.updateEnvironment(serviceId, {
          ...service.environment,
          dependencyState: 'failed',
          installedAt: null,
          lastError: message,
        })
      }
      this.failBeforeStart(entry, message)
      return
    }
    const runId = `svr_${randomUUID()}`
    const token = `svt_${randomBytes(32).toString('base64url')}`
    const runDir = join(this.store.serviceDir(serviceId), 'runs', runId)
    const dataDir = join(this.store.serviceDir(serviceId), 'data')
    await ensureDir(runDir)
    await ensureDir(dataDir)
    const configPath = join(runDir, 'config.json')
    await writeFile(configPath, `${JSON.stringify(service.config, null, 2)}\n`, { mode: 0o600 })
    const logPath = await this.prepareLog(serviceId)
    const logStream = createWriteStream(logPath, { flags: 'a', mode: 0o600 })
    const entryGeneration = entry.generation + 1
    entry.generation = entryGeneration
    entry.runId = runId
    entry.token = token
    entry.state = 'starting'
    entry.pid = null
    entry.startedAt = Date.now()
    entry.lastHeartbeatAt = null
    entry.lastCheckCompletedAt = null
    entry.nextCheckAt = null
    entry.reportedState = null
    entry.message = null
    entry.metrics = {}
    entry.missedHeartbeats = 0
    entry.nextRestartAt = null
    entry.lastExitCode = null
    entry.lastError = null
    entry.logTail = ''
    entry.intentionalStop = false
    entry.healthyOnce = false
    entry.logStream = logStream
    const append = (text: string): void => {
      logStream.write(text)
      entry.logTail = `${entry.logTail}${text}`.slice(-12_000)
    }
    let command: string
    let args: string[]
    try {
      if (service.manifest.runtime === 'node') {
        command = this.nodePath
        args = [triggerServiceEntrypoint('node')]
      } else {
        command = service.environment.dependencyState === 'ready'
          ? triggerServicePythonExecutable(packageDir, this.platform)
          : await this.pythonInterpreter.resolve()
        args = [triggerServiceEntrypoint('python')]
      }
    } catch (error) {
      logStream.end()
      entry.logStream = null
      this.failBeforeStart(entry, error instanceof Error ? error.message : String(error))
      return
    }
    const processEnvironment = isolatedTriggerServiceEnvironment({
      AGENTDECK_SERVICE_ID: serviceId,
      AGENTDECK_SERVICE_TOKEN: token,
      AGENTDECK_SERVICE_RUN_ID: runId,
      AGENTDECK_CONTROL_URL: this.controlUrl,
      AGENTDECK_HEARTBEAT_INTERVAL_MS: String(this.heartbeatIntervalMs),
      AGENTDECK_SERVICE_CONFIG: configPath,
      AGENTDECK_SERVICE_DATA_DIR: dataDir,
    })
    let child: ProcessHandle
    try {
      child = spawnProcessTree({
        command,
        args,
        cwd: packageDir,
        env: processEnvironment,
        onStdoutLine: (line) => append(`${line}\n`),
        onStderrLine: (line) => append(`${line}\n`),
      })
    } catch (error) {
      logStream.end()
      entry.logStream = null
      await this.startFailed(entry, error)
      return
    }
    entry.child = child
    child.endStdin()
    entry.pid = child.pid ?? null
    child.process.once('error', (error: Error) => {
      entry.lastError = error.message
    })
    void child.exited.then(({ code }) => {
      if (entry.generation !== entryGeneration) return
      entry.child = null
      entry.pid = null
      entry.runId = null
      entry.token = null
      entry.lastExitCode = code
      entry.logStream?.end()
      entry.logStream = null
      if (this.closing || entry.intentionalStop || entry.state === 'failed') {
        entry.state = entry.intentionalStop ? 'stopped' : entry.state
        return
      }
      if (!entry.healthyOnce) {
        entry.consecutiveStartFailures += 1
        if (entry.consecutiveStartFailures >= 3) {
          entry.state = 'failed'
          entry.lastError = `连续 3 次启动失败${code === null ? '' : `（退出码 ${code}）`}`
          return
        }
      }
      this.scheduleRestart(entry)
    })
  }

  private async startFailed(entry: RuntimeEntry, error: unknown): Promise<void> {
    entry.consecutiveStartFailures += 1
    entry.lastError = error instanceof Error ? error.message : String(error)
    entry.state = entry.consecutiveStartFailures >= 3 ? 'failed' : 'restarting'
    if (entry.state === 'restarting') this.scheduleRestart(entry)
  }

  private failBeforeStart(entry: RuntimeEntry, message: string): void {
    entry.state = 'failed'
    entry.consecutiveStartFailures = 3
    entry.lastError = message
  }

  private scheduleRestart(entry: RuntimeEntry, reason?: string): void {
    if (this.closing || entry.restartTimer !== null) return
    const service = this.store.get(entry.serviceId)
    if (service === null || !service.enabled) {
      entry.state = 'stopped'
      return
    }
    const index = Math.min(entry.restartCount, this.restartBackoffMs.length - 1)
    const delay = this.restartBackoffMs[index] ?? 30_000
    entry.restartCount += 1
    entry.autoRecoveryCount += 1
    entry.state = 'restarting'
    entry.nextRestartAt = Date.now() + delay
    if (reason !== undefined) entry.lastError = reason
    const generation = entry.generation
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = null
      entry.nextRestartAt = null
      if (entry.generation !== generation || this.closing) return
      void this.start(entry.serviceId)
    }, delay)
    entry.restartTimer.unref()
  }

  async stop(serviceId: string): Promise<void> {
    const entry = this.entries.get(serviceId)
    if (entry === undefined) return
    entry.intentionalStop = true
    entry.state = 'stopped'
    entry.runId = null
    entry.token = null
    entry.nextRestartAt = null
    if (entry.restartTimer !== null) clearTimeout(entry.restartTimer)
    entry.restartTimer = null
    const logStream = entry.logStream
    entry.logStream = null
    const child = entry.child
    if (child === null) {
      entry.child = null
      entry.pid = null
      await closeWriteStream(logStream)
      return
    }
    await child.terminate(5_000)
    if (entry.child === child) entry.child = null
    entry.pid = null
    await closeWriteStream(logStream)
  }

  async restart(serviceId: string, reason = '手动重启'): Promise<void> {
    const service = this.store.get(serviceId)
    if (service === null || !service.enabled) {
      await this.stop(serviceId)
      return
    }
    const entry = this.entry(serviceId)
    entry.restartCount = 0
    entry.consecutiveStartFailures = 0
    entry.state = 'restarting'
    entry.lastError = reason
    await this.stop(serviceId)
    entry.intentionalStop = false
    entry.state = 'stopped'
    await this.start(serviceId)
  }

  private monitor(): void {
    if (this.closing) return
    const now = Date.now()
    for (const entry of this.entries.values()) {
      if (entry.child === null || entry.runId === null || entry.startedAt === null) continue
      if (['stopped', 'failed', 'restarting'].includes(entry.state)) continue
      if (now < entry.startedAt + this.startupGraceMs) continue
      const anchor = entry.lastHeartbeatAt ?? entry.startedAt
      const missed = Math.floor((now - anchor) / this.heartbeatIntervalMs)
      if (missed <= entry.missedHeartbeats) continue
      entry.missedHeartbeats = Math.min(3, missed)
      if (entry.missedHeartbeats >= 3) {
        entry.state = 'restarting'
        entry.runId = null
        entry.token = null
        entry.lastError = '连续 3 个心跳周期没有收到服务心跳，正在重启'
        entry.restartCount = 0
        void this.stop(entry.serviceId).then(() => {
          entry.intentionalStop = false
          entry.state = 'stopped'
          this.scheduleRestart(entry, entry.lastError ?? '心跳超时')
        })
        continue
      }
      if (entry.missedHeartbeats >= 2) entry.state = 'warning'
    }
  }

  authorize(serviceId: string, token: string, runId: string): TriggerServiceAuthorization {
    const entry = this.entries.get(serviceId)
    if (entry === undefined || !['starting', 'running', 'degraded', 'warning'].includes(entry.state)) {
      return { ok: false, status: 409, code: 'service_unavailable', error: '触发服务当前没有运行' }
    }
    if (entry.token === null || !constantTimeEquals(entry.token, token)) {
      return { ok: false, status: 401, code: 'unauthorized', error: '服务运行 token 无效' }
    }
    if (entry.runId === null || entry.runId !== runId) {
      return { ok: false, status: 409, code: 'stale_run', error: '这是旧服务进程的请求，当前运行已被替换' }
    }
    return { ok: true, runId: entry.runId }
  }

  heartbeat(
    serviceId: string,
    token: string,
    runId: string,
    raw: unknown,
  ): { ok: true; view: TriggerServiceRuntimeView } | { ok: false; status: 400 | 401 | 409; code: string; error: string } {
    const authorized = this.authorize(serviceId, token, runId)
    if (!authorized.ok) return authorized
    try {
      if (!isRecord(raw)) throw new Error('心跳必须是 JSON 对象')
      const state = raw['state']
      if (state !== 'starting' && state !== 'running' && state !== 'degraded') {
        throw new Error('state 只能是 starting、running 或 degraded')
      }
      const message = raw['message'] === undefined || raw['message'] === null
        ? null
        : typeof raw['message'] === 'string'
          ? raw['message'].slice(0, 2000)
          : (() => { throw new Error('message 必须是字符串') })()
      const metrics = raw['metrics'] === undefined ? {} : raw['metrics']
      if (!isRecord(metrics) || JSON.stringify(metrics).length > 16 * 1024) {
        throw new Error('metrics 必须是小于 16 KiB 的 JSON 对象')
      }
      const entry = this.entry(serviceId)
      const now = Date.now()
      entry.lastHeartbeatAt = now
      entry.lastCheckCompletedAt = optionalTimestamp(raw['lastCheckCompletedAt'], 'lastCheckCompletedAt')
      entry.nextCheckAt = optionalTimestamp(raw['nextCheckAt'], 'nextCheckAt')
      entry.reportedState = state
      entry.message = message
      entry.metrics = structuredClone(metrics)
      entry.missedHeartbeats = 0
      entry.nextRestartAt = null
      if (!entry.healthyOnce) {
        entry.healthyOnce = true
        entry.consecutiveStartFailures = 0
        entry.restartCount = 0
      }
      entry.state = state === 'degraded' ? 'degraded' : 'running'
      entry.lastError = null
      return { ok: true, view: this.get(serviceId) }
    } catch (error) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_heartbeat',
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async close(): Promise<void> {
    this.closing = true
    if (this.monitorTimer !== null) clearInterval(this.monitorTimer)
    this.monitorTimer = null
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id)))
  }
}
