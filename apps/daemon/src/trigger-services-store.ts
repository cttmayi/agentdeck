import { cp, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isPathWithinDirectory } from '@agentdeck/path-containment'
import { atomicWrite, ensureDir, readJsonOrNull } from '@agentdeck/store-file'
import type { RunId } from '@agentdeck/protocol'
import {
  parseTriggerConfigSchema,
  parseTriggerServiceManifest,
  TRIGGER_SERVICE_MANIFEST_VERSION,
  triggerConfigDefaults,
  triggerServiceEntrypoint,
  validateTriggerConfig,
  type TriggerConfigSchema,
  type TriggerDelivery,
  type TriggerService,
  type TriggerServiceEnvironment,
  type TriggerServiceRequest,
  type TriggerTaskLink,
} from './trigger-service-model.ts'
import {
  TRIGGER_SERVICE_PROTOCOL_VERSIONS,
  TRIGGER_SERVICE_PROTOCOL_VERSION,
  type TriggerServiceProtocolVersion,
} from './trigger-service-protocol.ts'
import { detectTriggerServiceEnvironment } from './trigger-service-environment.ts'

const MAX_DELIVERIES = 200

export class TriggerServiceValidationError extends Error {}

interface PersistedService {
  id: string
  manifest: unknown
  protocolVersion?: TriggerServiceProtocolVersion
  schema: unknown
  installedAt: number
  updatedAt: number
  enabled: boolean
  configRevision: number
  environment?: TriggerServiceEnvironment
}

const PACKAGE_ENV_ENTRIES = new Set([
  'node_modules',
  '.venv',
  '.npm-cache',
  '.pip-cache',
  '__pycache__',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function manifestIncompatibility(
  value: unknown,
  persistedProtocolVersion: unknown,
): string | null {
  if (!isRecord(value)) return null
  if (
    value['schemaVersion'] !== TRIGGER_SERVICE_MANIFEST_VERSION
    || 'executors' in value
    || 'triggers' in value
    || persistedProtocolVersion === undefined
  ) {
    return '旧版触发服务与新协议不兼容，已停用；请重新生成并安装服务包。'
  }
  const protocolVersion = value['protocolVersion']
  if (protocolVersion !== persistedProtocolVersion) {
    return '服务包声明的协议版本与安装记录不一致，已停用；请重新安装服务包。'
  }
  if (
    typeof protocolVersion !== 'number'
    || !TRIGGER_SERVICE_PROTOCOL_VERSIONS.includes(protocolVersion as TriggerServiceProtocolVersion)
  ) {
    return `当前平台不支持触发服务协议版本 ${String(protocolVersion)}，已停用；请升级 AgentDeck 或重新生成服务包。`
  }
  return null
}

function incompatibleManifestForDisplay(value: unknown): unknown {
  if (!isRecord(value)) return value
  const { executors: _executors, triggers: _triggers, ...manifest } = value
  void _executors
  void _triggers
  return {
    ...manifest,
    schemaVersion: TRIGGER_SERVICE_MANIFEST_VERSION,
    protocolVersion: TRIGGER_SERVICE_PROTOCOL_VERSION,
    runtime: manifest['runtime'] === 'python' ? 'python' : 'node',
  }
}

function persistedEnvironment(value: unknown): TriggerServiceEnvironment | null {
  if (!isRecord(value)) return null
  const state = value['dependencyState']
  if (state !== 'none' && state !== 'required' && state !== 'installing'
    && state !== 'ready' && state !== 'failed') return null
  const file = value['dependencyFile']
  if (file !== null && typeof file !== 'string') return null
  const installedAt = value['installedAt']
  if (installedAt !== null && (typeof installedAt !== 'number' || !Number.isFinite(installedAt))) return null
  const lastError = value['lastError']
  if (lastError !== null && typeof lastError !== 'string') return null
  const logTail = typeof value['logTail'] === 'string' ? value['logTail'] : ''
  return {
    dependencyState: state === 'installing' ? 'required' : state,
    dependencyFile: file,
    installedAt,
    lastError,
    logTail,
  }
}

async function copyPackageContents(sourceDir: string, targetDir: string): Promise<void> {
  await ensureDir(targetDir)
  const entries = await readdir(sourceDir, { withFileTypes: true })
  for (const entry of entries) {
    if (PACKAGE_ENV_ENTRIES.has(entry.name)) continue
    await cp(join(sourceDir, entry.name), join(targetDir, entry.name), {
      recursive: true,
      force: true,
    })
  }
}

interface InstallDefaults {
  enabled?: boolean
  config?: Record<string, unknown>
}

interface NewDelivery {
  serviceId: string
  request: TriggerServiceRequest
  idempotencyKey: string
  agentId: string
  agentName: string
}

function isService(value: unknown): value is TriggerService {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<TriggerService>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.enabled === 'boolean' &&
    typeof candidate.configRevision === 'number' &&
    typeof candidate.config === 'object' &&
    candidate.config !== null
  )
}

export class TriggerServiceStore {
  readonly root: string
  private readonly services = new Map<string, TriggerService>()
  private readonly deliveries = new Map<string, TriggerDelivery[]>()
  private readonly taskLinks = new Map<string, TriggerTaskLink[]>()
  private readonly queues = new Map<string, Promise<void>>()
  private loaded = false

  constructor(dataDir: string) {
    this.root = join(dataDir, 'trigger-services')
  }

  serviceDir(id: string): string {
    return join(this.root, id)
  }

  packageDir(id: string): string {
    return join(this.serviceDir(id), 'package')
  }

  configPath(id: string): string {
    return join(this.serviceDir(id), 'config.json')
  }

  async init(): Promise<void> {
    if (this.loaded) return
    await ensureDir(this.root)
    const entries = await readdir(this.root, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const service = await this.readService(entry.name)
      if (service === null) continue
      this.services.set(service.id, service)
      this.deliveries.set(service.id, await this.readDeliveries(service.id))
      this.taskLinks.set(service.id, await this.readTaskLinks(service.id))
    }
    this.loaded = true
  }

  private async readService(id: string): Promise<TriggerService | null> {
    try {
      const persisted = await readJsonOrNull<PersistedService>(join(this.serviceDir(id), 'service.json'))
      if (persisted === null) return null
      const incompatibility = manifestIncompatibility(
        persisted.manifest,
        persisted.protocolVersion,
      )
      const manifest = parseTriggerServiceManifest(
        incompatibility === null
          ? persisted.manifest
          : incompatibleManifestForDisplay(persisted.manifest),
      )
      if (manifest.id !== id) throw new Error('service.json 的身份与目录不一致')
      const schema = parseTriggerConfigSchema(persisted.schema)
      const config = await readJsonOrNull<Record<string, unknown>>(this.configPath(id))
      if (config === null) throw new Error('config.json 缺失')
      const rollbackConfig = await readJsonOrNull<Record<string, unknown>>(join(this.serviceDir(id), 'rollback.json'))
      const environment = persistedEnvironment(persisted.environment)
        ?? await detectTriggerServiceEnvironment(this.packageDir(id), manifest.runtime)
      const loaded: TriggerService = {
        id: persisted.id,
        manifest,
        protocolVersion: manifest.protocolVersion,
        schema,
        migrationError: incompatibility,
        installedAt: persisted.installedAt,
        updatedAt: persisted.updatedAt,
        enabled: incompatibility === null ? persisted.enabled : false,
        configRevision: persisted.configRevision,
        config,
        rollbackConfig,
        environment,
      }
      if (!isService(loaded)) return null
      return loaded
    } catch {
      return null
    }
  }

  list(): TriggerService[] {
    return [...this.services.values()]
      .map((service) => structuredClone(service))
      .sort((left, right) => left.installedAt - right.installedAt || left.id.localeCompare(right.id))
  }

  get(id: string): TriggerService | null {
    const service = this.services.get(id)
    return service ? structuredClone(service) : null
  }

  private serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.queues.set(key, next.then(() => undefined, () => undefined))
    return next
  }

  private async persistService(service: TriggerService): Promise<void> {
    const dir = this.serviceDir(service.id)
    await ensureDir(dir)
    const persisted: PersistedService = {
      id: service.id,
      manifest: service.manifest,
      protocolVersion: service.protocolVersion,
      schema: service.schema,
      installedAt: service.installedAt,
      updatedAt: service.updatedAt,
      enabled: service.enabled,
      configRevision: service.configRevision,
      environment: service.environment,
    }
    await atomicWrite(join(dir, 'service.json'), `${JSON.stringify(persisted, null, 2)}\n`)
    await atomicWrite(this.configPath(service.id), `${JSON.stringify(service.config, null, 2)}\n`)
    await atomicWrite(
      join(dir, 'rollback.json'),
      `${JSON.stringify(service.rollbackConfig, null, 2)}\n`,
    )
  }

  async installPackage(
    sourceDir: string,
    defaults: InstallDefaults = {},
    options: { replace?: boolean; preserveDeliveries?: boolean } = {},
  ): Promise<{ service: TriggerService; installed: boolean; updated: boolean }> {
    const manifestRaw = JSON.parse(await readFile(join(sourceDir, 'manifest.json'), 'utf8')) as unknown
    const manifest = parseTriggerServiceManifest(manifestRaw)
    const schemaPath = join(sourceDir, manifest.configSchema)
    if (!isPathWithinDirectory(sourceDir, schemaPath)) {
      throw new TriggerServiceValidationError('配置 schema 必须位于服务包内')
    }
    const schema = parseTriggerConfigSchema(JSON.parse(await readFile(schemaPath, 'utf8')) as unknown)
    const entryRelative = triggerServiceEntrypoint(manifest.runtime)
    const entry = join(sourceDir, entryRelative)
    const entryStat = await stat(entry).catch(() => null)
    if (entryStat === null || !entryStat.isFile()) {
      throw new TriggerServiceValidationError(`服务包缺少固定入口 ${entryRelative}`)
    }
    const environment = await detectTriggerServiceEnvironment(sourceDir, manifest.runtime)
      .catch((error: unknown) => {
        throw new TriggerServiceValidationError(
          `依赖声明无效：${error instanceof Error ? error.message : String(error)}`,
        )
      })
    const existing = this.get(manifest.id)
    const legacyExisting = existing?.migrationError != null
    const reusable = legacyExisting ? null : existing
    if (existing !== null && !legacyExisting && options.replace !== true) {
      return { service: existing, installed: false, updated: false }
    }
    const defaultConfig = defaults.config === undefined
      ? triggerConfigDefaults(schema)
      : { ...triggerConfigDefaults(schema), ...structuredClone(defaults.config) }
    const config = reusable === null
      ? defaultConfig
      : { ...defaultConfig, ...structuredClone(reusable.config) }
    if (reusable === null && defaults.config !== undefined) {
      const errors = validateTriggerConfig(schema, config)
      if (errors.length > 0) throw new TriggerServiceValidationError(errors.join('；'))
    }
    if (reusable !== null) {
      const errors = validateTriggerConfig(schema, config)
      if (errors.length > 0) {
        throw new TriggerServiceValidationError(
          `新版配置与当前设置不兼容，请先调整现有配置：${errors.join('；')}`,
        )
      }
    }
    const requestedEnabled = reusable?.enabled ?? defaults.enabled ?? false
    const environmentReady = environment.dependencyState === 'none'
      || environment.dependencyState === 'ready'
    const service: TriggerService = {
      id: manifest.id,
      manifest,
      protocolVersion: manifest.protocolVersion,
      schema,
      migrationError: null,
      installedAt: existing?.installedAt ?? Date.now(),
      updatedAt: Date.now(),
      enabled: requestedEnabled && environmentReady,
      configRevision: reusable?.configRevision ?? 1,
      config: structuredClone(config),
      rollbackConfig: reusable === null ? null : structuredClone(reusable.rollbackConfig),
      environment,
    }
    await this.serialize(manifest.id, async () => {
      const dir = this.serviceDir(manifest.id)
      if (existing === null) {
        const staged = `${dir}.installing-${randomUUID()}`
        await ensureDir(staged)
        try {
          await copyPackageContents(sourceDir, join(staged, 'package'))
          await rm(dir, { recursive: true, force: true })
          await rename(staged, dir)
          await this.persistService(service)
        } catch (error) {
          await rm(staged, { recursive: true, force: true })
          throw error
        }
      } else {
        await ensureDir(dir)
        const staged = join(dir, `.package-staged-${randomUUID()}`)
        const active = join(dir, 'package')
        const backup = join(dir, `.package-backup-${randomUUID()}`)
        await copyPackageContents(sourceDir, staged)
        try {
          await rename(active, backup)
          await rename(staged, active)
          await this.persistService(service)
          await rm(backup, { recursive: true, force: true })
        } catch (error) {
          await rm(staged, { recursive: true, force: true })
          const backupExists = await stat(backup).then(() => true).catch(() => false)
          if (backupExists) {
            await rm(active, { recursive: true, force: true }).catch(() => undefined)
            await rename(backup, active).catch(() => undefined)
          }
          throw error
        }
      }
      this.services.set(service.id, service)
      if (options.preserveDeliveries !== true) this.deliveries.set(service.id, [])
    })
    return {
      service: this.get(manifest.id)!,
      installed: existing === null || legacyExisting,
      updated: existing !== null,
    }
  }

  async setAllEnabled(enabled: boolean): Promise<TriggerService[]> {
    const services = this.list()
    if (enabled) {
      const blockers = services
        .filter((service) => !service.enabled)
        .flatMap((service) => {
          const errors = validateTriggerConfig(service.schema, service.config)
          const issues = [...errors]
          if (service.environment.dependencyState === 'required'
            || service.environment.dependencyState === 'installing'
            || service.environment.dependencyState === 'failed') {
            issues.push('请先安装运行依赖')
          }
          return issues.length === 0 ? [] : [`${service.manifest.name}：${issues.join('；')}`]
        })
      if (blockers.length > 0) {
        throw new TriggerServiceValidationError(`有服务配置不完整，未开启任何服务：${blockers.join(' | ')}`)
      }
    }
    const originals = services.map((service) => structuredClone(service))
    try {
      for (const service of services) {
        if (service.enabled !== enabled) await this.patchService(service.id, { enabled })
      }
    } catch (error) {
      for (const original of originals) {
        const current = this.get(original.id)
        if (current !== null && current.enabled !== original.enabled) {
          await this.patchService(original.id, { enabled: original.enabled }).catch(() => undefined)
        }
      }
      throw error
    }
    return this.list()
  }

  async removeService(id: string): Promise<void> {
    await this.serialize(id, async () => {
      if (!this.services.has(id)) throw new TriggerServiceValidationError('触发服务不存在')
      await rm(this.serviceDir(id), { recursive: true, force: true })
      this.services.delete(id)
      this.deliveries.delete(id)
      this.taskLinks.delete(id)
    })
  }

  async patchService(id: string, patch: {
    enabled?: boolean
    config?: unknown
    rollback?: boolean
  }): Promise<TriggerService> {
    return this.serialize(id, async () => {
      const current = this.services.get(id)
      if (current === undefined) throw new TriggerServiceValidationError('触发服务不存在')
      if (current.migrationError !== null) throw new TriggerServiceValidationError(current.migrationError)
      const next = structuredClone(current)
      if (patch.config !== undefined) {
        if (patch.config === null || typeof patch.config !== 'object' || Array.isArray(patch.config)) {
          throw new TriggerServiceValidationError('config 必须是 JSON 对象')
        }
        const errors = validateTriggerConfig(next.schema, patch.config)
        if (errors.length > 0) throw new TriggerServiceValidationError(errors.join('；'))
        next.rollbackConfig = structuredClone(current.config)
        next.config = structuredClone(patch.config as Record<string, unknown>)
        next.configRevision = current.configRevision + 1
      } else if (patch.rollback === true) {
        if (current.rollbackConfig === null) throw new TriggerServiceValidationError('没有可回滚的配置')
        next.config = structuredClone(current.rollbackConfig)
        next.rollbackConfig = structuredClone(current.config)
        next.configRevision = current.configRevision + 1
      }
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw new TriggerServiceValidationError('enabled 必须是布尔值')
        if (patch.enabled) {
          const errors = validateTriggerConfig(next.schema, next.config)
          if (errors.length > 0) throw new TriggerServiceValidationError(errors.join('；'))
          if (next.environment.dependencyState === 'required'
            || next.environment.dependencyState === 'installing'
            || next.environment.dependencyState === 'failed') {
            throw new TriggerServiceValidationError('请先安装运行依赖，再启用服务')
          }
        }
        next.enabled = patch.enabled
      }
      next.updatedAt = Date.now()
      await this.persistService(next)
      this.services.set(id, next)
      return this.get(id)!
    })
  }

  async updateEnvironment(
    id: string,
    environment: TriggerServiceEnvironment,
  ): Promise<TriggerService> {
    return this.serialize(id, async () => {
      const current = this.services.get(id)
      if (current === undefined) throw new TriggerServiceValidationError('触发服务不存在')
      const next = structuredClone(current)
      next.environment = structuredClone(environment)
      next.updatedAt = Date.now()
      await this.persistService(next)
      this.services.set(id, next)
      return this.get(id)!
    })
  }

  private deliveryPath(id: string): string {
    return join(this.serviceDir(id), 'deliveries.json')
  }

  private taskLinksPath(id: string): string {
    return join(this.serviceDir(id), 'task-links.json')
  }

  private async readDeliveries(id: string): Promise<TriggerDelivery[]> {
    const raw = await readJsonOrNull<unknown>(this.deliveryPath(id)).catch(() => null)
    return Array.isArray(raw)
      ? (raw as TriggerDelivery[]).map((item) => ({ ...item, skipReason: item.skipReason ?? null }))
      : []
  }

  private async persistDeliveries(id: string): Promise<void> {
    const values = this.deliveries.get(id) ?? []
    const queued = values.filter((item) => item.state === 'queued')
    const finished = values
      .filter((item) => item.state !== 'queued')
      .sort((left, right) => right.receivedAt - left.receivedAt)
      .slice(0, MAX_DELIVERIES)
    const retained = [...queued, ...finished].sort((left, right) => right.receivedAt - left.receivedAt)
    this.deliveries.set(id, retained)
    await atomicWrite(this.deliveryPath(id), `${JSON.stringify(retained, null, 2)}\n`)
  }

  private async readTaskLinks(id: string): Promise<TriggerTaskLink[]> {
    const raw = await readJsonOrNull<unknown>(this.taskLinksPath(id)).catch(() => null)
    if (!Array.isArray(raw)) return []
    return raw.filter((item): item is TriggerTaskLink => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return false
      const link = item as Partial<TriggerTaskLink>
      return typeof link.workspaceId === 'string'
        && typeof link.taskKey === 'string'
        && typeof link.issueId === 'string'
        && typeof link.workDir === 'string'
        && typeof link.createdAt === 'number'
        && typeof link.updatedAt === 'number'
    })
  }

  private async persistTaskLinks(id: string): Promise<void> {
    await atomicWrite(
      this.taskLinksPath(id),
      `${JSON.stringify(this.taskLinks.get(id) ?? [], null, 2)}\n`,
    )
  }

  listDeliveries(id: string): TriggerDelivery[] {
    return (this.deliveries.get(id) ?? []).map((item) => structuredClone(item))
  }

  getTaskLink(serviceId: string, workspaceId: string, taskKey: string): TriggerTaskLink | null {
    const found = (this.taskLinks.get(serviceId) ?? []).find(
      (item) => item.workspaceId === workspaceId && item.taskKey === taskKey,
    )
    return found ? structuredClone(found) : null
  }

  async saveTaskLink(serviceId: string, link: TriggerTaskLink): Promise<TriggerTaskLink> {
    return this.serialize(`task-links:${serviceId}`, async () => {
      const values = this.taskLinks.get(serviceId) ?? []
      const index = values.findIndex(
        (item) => item.workspaceId === link.workspaceId && item.taskKey === link.taskKey,
      )
      if (index === -1) values.push(structuredClone(link))
      else values[index] = structuredClone(link)
      this.taskLinks.set(serviceId, values)
      await this.persistTaskLinks(serviceId)
      return structuredClone(link)
    })
  }

  async deleteTaskLink(serviceId: string, workspaceId: string, taskKey: string): Promise<void> {
    await this.serialize(`task-links:${serviceId}`, async () => {
      const values = this.taskLinks.get(serviceId) ?? []
      const next = values.filter(
        (item) => item.workspaceId !== workspaceId || item.taskKey !== taskKey,
      )
      if (next.length === values.length) return
      this.taskLinks.set(serviceId, next)
      await this.persistTaskLinks(serviceId)
    })
  }

  getDelivery(id: string, deliveryId: string): TriggerDelivery | null {
    const found = (this.deliveries.get(id) ?? []).find((item) => item.id === deliveryId)
    return found ? structuredClone(found) : null
  }

  findDelivery(serviceId: string, requestId: string): TriggerDelivery | null {
    const found = (this.deliveries.get(serviceId) ?? []).find(
      (item) => item.requestId === requestId,
    )
    return found ? structuredClone(found) : null
  }

  listQueuedDeliveries(): TriggerDelivery[] {
    return [...this.deliveries.values()]
      .flat()
      .filter((item) => item.state === 'queued')
      .map((item) => structuredClone(item))
  }

  listAcceptedDeliveries(): TriggerDelivery[] {
    return [...this.deliveries.values()]
      .flat()
      .filter((item) => item.state === 'accepted' && item.runId !== null)
      .map((item) => structuredClone(item))
  }

  async appendDelivery(input: NewDelivery): Promise<TriggerDelivery> {
    return this.serialize(`deliveries:${input.serviceId}`, async () => {
      const existing = this.findDelivery(input.serviceId, input.request.requestId)
      if (existing !== null) return existing
      const now = Date.now()
      const delivery: TriggerDelivery = {
        id: `svd_${randomUUID()}`,
        serviceId: input.serviceId,
        requestId: input.request.requestId,
        idempotencyKey: input.idempotencyKey,
        receivedAt: now,
        request: structuredClone(input.request),
        agentId: input.agentId,
        agentName: input.agentName,
        state: 'queued',
        issueId: null,
        runId: null,
        error: null,
        queueReason: '等待平台派发',
        skipReason: null,
        attempts: 0,
        updatedAt: now,
      }
      this.deliveries.set(input.serviceId, [delivery, ...(this.deliveries.get(input.serviceId) ?? [])])
      await this.persistDeliveries(input.serviceId)
      return structuredClone(delivery)
    })
  }

  async updateDelivery(
    serviceId: string,
    deliveryId: string,
    patch: Partial<Pick<TriggerDelivery,
      'state' | 'issueId' | 'runId' | 'error' | 'queueReason' | 'skipReason' | 'attempts'
    >>,
  ): Promise<TriggerDelivery> {
    return this.serialize(`deliveries:${serviceId}`, async () => {
      const values = this.deliveries.get(serviceId) ?? []
      const index = values.findIndex((item) => item.id === deliveryId)
      if (index === -1) throw new TriggerServiceValidationError('投递记录不存在')
      const next: TriggerDelivery = { ...values[index]!, ...patch, updatedAt: Date.now() }
      values[index] = next
      this.deliveries.set(serviceId, values)
      await this.persistDeliveries(serviceId)
      return structuredClone(next)
    })
  }
}
