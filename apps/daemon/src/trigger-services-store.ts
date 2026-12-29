import { cp, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isPathWithinDirectory } from '@agentdeck/path-containment'
import { atomicWrite, ensureDir, readJsonOrNull } from '@agentdeck/store-file'
import type { RunId } from '@agentdeck/protocol'
import {
  parseTriggerConfigSchema,
  parseTriggerServiceManifest,
  triggerConfigDefaults,
  validateTriggerConfig,
  type TriggerConfigSchema,
  type TriggerDelivery,
  type TriggerExecutorBinding,
  type TriggerPointState,
  type TriggerService,
  type TriggerServiceManifest,
  type TriggerServiceRequest,
} from './trigger-service-model.ts'

const MAX_DELIVERIES = 200

export class TriggerServiceValidationError extends Error {}

interface PersistedService {
  id: string
  manifest: TriggerServiceManifest
  schema: TriggerConfigSchema
  installedAt: number
  updatedAt: number
  enabled: boolean
  configRevision: number
  bindings: TriggerExecutorBinding[]
  triggers: TriggerPointState[]
}

interface InstallDefaults {
  enabled?: boolean
  config?: Record<string, unknown>
  bindings?: TriggerExecutorBinding[]
  triggerBindings?: Record<string, string>
}

interface NewDelivery {
  serviceId: string
  request: TriggerServiceRequest
  idempotencyKey: string
  binding: TriggerExecutorBinding
  workDir: string
}

function isService(value: unknown): value is TriggerService {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<TriggerService>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.enabled === 'boolean' &&
    typeof candidate.configRevision === 'number' &&
    typeof candidate.config === 'object' &&
    candidate.config !== null &&
    Array.isArray(candidate.bindings) &&
    Array.isArray(candidate.triggers)
  )
}

function validateBindings(bindings: unknown): TriggerExecutorBinding[] {
  if (!Array.isArray(bindings)) throw new TriggerServiceValidationError('bindings 必须是数组')
  const seen = new Set<string>()
  return bindings.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new TriggerServiceValidationError(`bindings[${index}] 必须是对象`)
    }
    const value = item as Record<string, unknown>
    const id = typeof value['id'] === 'string' ? value['id'].trim() : ''
    const name = typeof value['name'] === 'string' ? value['name'].trim() : ''
    const agentId = typeof value['agentId'] === 'string' ? value['agentId'].trim() : ''
    const workDir = typeof value['workDir'] === 'string' ? value['workDir'].trim() : ''
    const maxConcurrent = value['maxConcurrent']
    const enabled = value['enabled']
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id)) {
      throw new TriggerServiceValidationError(`bindings[${index}].id 不合规`)
    }
    if (seen.has(id)) throw new TriggerServiceValidationError(`执行者配置 id「${id}」重复`)
    seen.add(id)
    if (name === '' || name.length > 100) throw new TriggerServiceValidationError(`执行者配置「${id}」需要 1 到 100 个字符的名称`)
    if (agentId === '') throw new TriggerServiceValidationError(`执行者配置「${name}」还没有选择执行者`)
    if (workDir === '' || workDir.length > 4000) throw new TriggerServiceValidationError(`执行者配置「${name}」需要有效的工作目录`)
    if (typeof maxConcurrent !== 'number' || !Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 100) {
      throw new TriggerServiceValidationError(`执行者配置「${name}」的并发上限必须是 1 到 100 的整数`)
    }
    if (typeof enabled !== 'boolean') throw new TriggerServiceValidationError(`执行者配置「${name}」的 enabled 必须是布尔值`)
    return { id, name, agentId, workDir, maxConcurrent, enabled }
  })
}

function validateTriggers(
  service: Pick<TriggerService, 'manifest' | 'bindings'>,
  value: unknown,
): TriggerPointState[] {
  if (!Array.isArray(value)) throw new TriggerServiceValidationError('triggers 必须是数组')
  const declared = new Map(service.manifest.triggers.map((trigger) => [trigger.key, trigger]))
  const seen = new Set<string>()
  const bindingIds = new Set(service.bindings.map((binding) => binding.id))
  const states = value.map((item, index): TriggerPointState => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new TriggerServiceValidationError(`triggers[${index}] 必须是对象`)
    }
    const raw = item as Record<string, unknown>
    const key = typeof raw['key'] === 'string' ? raw['key'] : ''
    if (!declared.has(key)) throw new TriggerServiceValidationError(`服务没有声明触发点「${key || '(空)'}」`)
    if (seen.has(key)) throw new TriggerServiceValidationError(`触发点「${key}」重复`)
    seen.add(key)
    if (raw['enabled'] !== undefined && typeof raw['enabled'] !== 'boolean') {
      throw new TriggerServiceValidationError(`触发点「${key}」的 enabled 必须是布尔值`)
    }
    const bindingId = raw['bindingId'] === null || raw['bindingId'] === undefined ? null : String(raw['bindingId'])
    if (bindingId !== null && !bindingIds.has(bindingId)) {
      throw new TriggerServiceValidationError(`触发点「${key}」引用了不存在的执行者配置「${bindingId}」`)
    }
    return { key, enabled: true, bindingId }
  })
  return activeTriggerStates({ ...service, triggers: states })
}

function activeTriggerStates(
  service: Pick<TriggerService, 'manifest' | 'bindings' | 'triggers'>,
): TriggerPointState[] {
  const previous = new Map<string, TriggerPointState>()
  for (const trigger of service.triggers as unknown[]) {
    if (trigger === null || typeof trigger !== 'object' || Array.isArray(trigger)) continue
    const raw = trigger as Record<string, unknown>
    if (typeof raw['key'] === 'string' && !previous.has(raw['key'])) {
      previous.set(raw['key'], {
        key: raw['key'],
        enabled: true,
        bindingId: typeof raw['bindingId'] === 'string' ? raw['bindingId'] : null,
      })
    }
  }
  const bindingIds = new Set(service.bindings.map((binding) => binding.id))
  return service.manifest.triggers.map((trigger) => {
    const bindingId = previous.get(trigger.key)?.bindingId ?? null
    return {
      key: trigger.key,
      enabled: true,
      bindingId: bindingId !== null && bindingIds.has(bindingId) ? bindingId : null,
    }
  })
}

export class TriggerServiceStore {
  readonly root: string
  private readonly services = new Map<string, TriggerService>()
  private readonly deliveries = new Map<string, TriggerDelivery[]>()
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
    }
    this.loaded = true
  }

  private async readService(id: string): Promise<TriggerService | null> {
    try {
      const persisted = await readJsonOrNull<PersistedService>(join(this.serviceDir(id), 'service.json'))
      if (persisted === null) return null
      const manifest = parseTriggerServiceManifest(persisted.manifest)
      if (manifest.id !== id) throw new Error('service.json 的身份与目录不一致')
      const schema = parseTriggerConfigSchema(persisted.schema)
      const config = await readJsonOrNull<Record<string, unknown>>(this.configPath(id))
      if (config === null) throw new Error('config.json 缺失')
      const rollbackConfig = await readJsonOrNull<Record<string, unknown>>(join(this.serviceDir(id), 'rollback.json'))
      const loaded: TriggerService = {
        ...persisted,
        manifest,
        schema,
        config,
        rollbackConfig,
      }
      if (!isService(loaded)) return null
      return { ...loaded, triggers: activeTriggerStates(loaded) }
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
      schema: service.schema,
      installedAt: service.installedAt,
      updatedAt: service.updatedAt,
      enabled: service.enabled,
      configRevision: service.configRevision,
      bindings: service.bindings,
      triggers: service.triggers,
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
    options: { replace?: boolean } = {},
  ): Promise<{ service: TriggerService; installed: boolean; updated: boolean }> {
    const manifestRaw = JSON.parse(await readFile(join(sourceDir, 'manifest.json'), 'utf8')) as unknown
    const manifest = parseTriggerServiceManifest(manifestRaw)
    const schemaPath = join(sourceDir, manifest.configSchema)
    if (!isPathWithinDirectory(sourceDir, schemaPath)) {
      throw new TriggerServiceValidationError('配置 schema 必须位于服务包内')
    }
    const schema = parseTriggerConfigSchema(JSON.parse(await readFile(schemaPath, 'utf8')) as unknown)
    const entry = join(sourceDir, 'src', 'index.mjs')
    const entryStat = await stat(entry).catch(() => null)
    if (entryStat === null || !entryStat.isFile()) {
      throw new TriggerServiceValidationError('服务包缺少固定入口 src/index.mjs')
    }
    const existing = this.get(manifest.id)
    if (existing !== null && options.replace !== true) {
      return { service: existing, installed: false, updated: false }
    }
    const config = existing === null
      ? defaults.config === undefined
        ? triggerConfigDefaults(schema)
        : structuredClone(defaults.config)
      : structuredClone(existing.config)
    if (existing === null && defaults.config !== undefined) {
      const errors = validateTriggerConfig(schema, config)
      if (errors.length > 0) throw new TriggerServiceValidationError(errors.join('；'))
    }
    if (existing !== null) {
      const errors = validateTriggerConfig(schema, config)
      if (errors.length > 0) {
        throw new TriggerServiceValidationError(
          `新版配置与当前设置不兼容，请先调整现有配置：${errors.join('；')}`,
        )
      }
    }
    const bindings = validateBindings(existing?.bindings ?? defaults.bindings ?? [])
    const previousTriggers = new Map((existing?.triggers ?? []).map((trigger) => [trigger.key, trigger]))
    const service: TriggerService = {
      id: manifest.id,
      manifest,
      schema,
      installedAt: existing?.installedAt ?? Date.now(),
      updatedAt: Date.now(),
      enabled: existing?.enabled ?? defaults.enabled ?? false,
      configRevision: existing?.configRevision ?? 1,
      config: structuredClone(config),
      rollbackConfig: existing === null ? null : structuredClone(existing.rollbackConfig),
      bindings,
      triggers: [],
    }
    service.triggers = validateTriggers(service, manifest.triggers.map((trigger) => {
      const previous = previousTriggers.get(trigger.key)
      return {
        key: trigger.key,
        enabled: true,
        bindingId: previous?.bindingId ?? defaults.triggerBindings?.[trigger.key] ?? null,
      }
    }))
    await this.serialize(manifest.id, async () => {
      const dir = this.serviceDir(manifest.id)
      if (existing === null) {
        const staged = `${dir}.installing-${randomUUID()}`
        await ensureDir(staged)
        try {
          await cp(sourceDir, join(staged, 'package'), { recursive: true, force: true })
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
        await cp(sourceDir, staged, { recursive: true, force: true })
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
      this.deliveries.set(service.id, [])
    })
    return {
      service: this.get(manifest.id)!,
      installed: existing === null,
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
          return errors.length === 0 ? [] : [`${service.manifest.name}：${errors.join('；')}`]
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
    })
  }

  async patchService(id: string, patch: {
    enabled?: boolean
    config?: unknown
    bindings?: unknown
    triggers?: unknown
    rollback?: boolean
  }): Promise<TriggerService> {
    return this.serialize(id, async () => {
      const current = this.services.get(id)
      if (current === undefined) throw new TriggerServiceValidationError('触发服务不存在')
      const next = structuredClone(current)
      if (patch.bindings !== undefined) next.bindings = validateBindings(patch.bindings)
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
      if (patch.triggers !== undefined) next.triggers = validateTriggers(next, patch.triggers)
      else if (patch.bindings !== undefined) {
        next.triggers = activeTriggerStates(next)
      }
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw new TriggerServiceValidationError('enabled 必须是布尔值')
        if (patch.enabled) {
          const errors = validateTriggerConfig(next.schema, next.config)
          if (errors.length > 0) throw new TriggerServiceValidationError(errors.join('；'))
        }
        next.enabled = patch.enabled
      }
      next.updatedAt = Date.now()
      await this.persistService(next)
      this.services.set(id, next)
      return this.get(id)!
    })
  }

  private deliveryPath(id: string): string {
    return join(this.serviceDir(id), 'deliveries.json')
  }

  private async readDeliveries(id: string): Promise<TriggerDelivery[]> {
    const raw = await readJsonOrNull<unknown>(this.deliveryPath(id)).catch(() => null)
    return Array.isArray(raw) ? raw as TriggerDelivery[] : []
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

  listDeliveries(id: string): TriggerDelivery[] {
    return (this.deliveries.get(id) ?? []).map((item) => structuredClone(item))
  }

  getDelivery(id: string, deliveryId: string): TriggerDelivery | null {
    const found = (this.deliveries.get(id) ?? []).find((item) => item.id === deliveryId)
    return found ? structuredClone(found) : null
  }

  findDelivery(serviceId: string, triggerKey: string, requestId: string): TriggerDelivery | null {
    const found = (this.deliveries.get(serviceId) ?? []).find(
      (item) => item.triggerKey === triggerKey && item.requestId === requestId,
    )
    return found ? structuredClone(found) : null
  }

  listQueuedDeliveries(): TriggerDelivery[] {
    return [...this.deliveries.values()]
      .flat()
      .filter((item) => item.state === 'queued')
      .map((item) => structuredClone(item))
  }

  async appendDelivery(input: NewDelivery): Promise<TriggerDelivery> {
    return this.serialize(`deliveries:${input.serviceId}`, async () => {
      const existing = this.findDelivery(input.serviceId, input.request.triggerKey, input.request.requestId)
      if (existing !== null) return existing
      const now = Date.now()
      const delivery: TriggerDelivery = {
        id: `svd_${randomUUID()}`,
        serviceId: input.serviceId,
        triggerKey: input.request.triggerKey,
        requestId: input.request.requestId,
        idempotencyKey: input.idempotencyKey,
        receivedAt: now,
        request: structuredClone(input.request),
        bindingId: input.binding.id,
        bindingName: input.binding.name,
        agentId: input.binding.agentId,
        workDir: input.workDir,
        maxConcurrent: input.binding.maxConcurrent,
        state: 'queued',
        issueId: null,
        runId: null,
        error: null,
        queueReason: '等待平台派发',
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
    patch: Partial<Pick<TriggerDelivery, 'state' | 'issueId' | 'runId' | 'error' | 'queueReason' | 'attempts'>>,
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
