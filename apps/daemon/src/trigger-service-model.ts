import type { RunId } from '@agentdeck/protocol'
import { isAbsolutePathInput, normalizePathInput } from './path-input.ts'

export const TRIGGER_SERVICE_MANIFEST_VERSION = 2

export interface TriggerServiceManifestExecutor {
  key: string
  name: string
  description: string
}

export interface TriggerServiceManifestTrigger {
  key: string
  name: string
  description: string
  executor: string
}

export interface TriggerServiceManifest {
  schemaVersion: 2
  id: string
  name: string
  version: string
  description: string
  configSchema: string
  permissions: {
    network: string[]
    secrets: string[]
    filesystem: 'service-data'
  }
  executors: TriggerServiceManifestExecutor[]
  triggers: TriggerServiceManifestTrigger[]
}

export interface TriggerConfigSchema {
  [key: string]: unknown
  type?: string | string[]
  title?: string
  description?: string
  properties?: Record<string, TriggerConfigSchema>
  required?: string[]
  additionalProperties?: boolean
  items?: TriggerConfigSchema
  enum?: unknown[]
}

export interface TriggerExecutorBinding {
  id: string
  name: string
  agentId: string
  enabled: boolean
}

export interface TriggerPointState {
  key: string
  enabled: boolean
  bindingId: string | null
}

export type TriggerDeliveryState = 'queued' | 'accepted' | 'failed'

export interface TriggerServiceRequest {
  requestId: string
  triggerKey: string
  occurredAt: string
  correlationKey?: string
  title: string
  task: string
  data?: Record<string, unknown>
  execution?: {
    workDir?: string
    resumeMode?: 'new' | 'resume'
    whenBusy?: 'skip' | 'queue'
  }
}

export interface TriggerDelivery {
  id: string
  serviceId: string
  triggerKey: string
  requestId: string
  idempotencyKey: string
  receivedAt: number
  request: TriggerServiceRequest
  bindingId: string
  bindingName: string
  agentId: string
  state: TriggerDeliveryState
  issueId: string | null
  runId: RunId | null
  error: string | null
  queueReason: string | null
  attempts: number
  updatedAt: number
}

export interface TriggerService {
  id: string
  manifest: TriggerServiceManifest
  schema: TriggerConfigSchema
  installedAt: number
  updatedAt: number
  enabled: boolean
  configRevision: number
  config: Record<string, unknown>
  rollbackConfig: Record<string, unknown> | null
  bindings: TriggerExecutorBinding[]
  triggers: TriggerPointState[]
}

export function resolveTriggerExecutorBinding(
  service: Pick<TriggerService, 'manifest' | 'bindings'>,
  triggerKey: string,
): TriggerExecutorBinding | null {
  const trigger = service.manifest.triggers.find((item) => item.key === triggerKey)
  if (trigger === undefined) return null
  return service.bindings.find(
    (binding) => binding.id === trigger.executor && binding.enabled,
  ) ?? null
}

export type TriggerServiceParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(
  value: unknown,
  field: string,
  maxLength: number,
  allowEmpty = false,
): string {
  if (typeof value !== 'string') throw new Error(`${field} 必须是字符串`)
  const trimmed = value.trim()
  if (!allowEmpty && trimmed === '') throw new Error(`${field} 不能为空`)
  if (value.length > maxLength) throw new Error(`${field} 不能超过 ${maxLength} 个字符`)
  return value
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${field} 必须是字符串数组`)
  }
  return value.map((item) => item as string)
}

function safeServiceId(value: unknown): string {
  const id = text(value, 'manifest.id', 100)
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || id.includes('..')) {
    throw new Error('manifest.id 只能使用小写字母、数字、点、下划线和连字符')
  }
  return id
}

export function parseTriggerServiceManifest(raw: unknown): TriggerServiceManifest {
  if (!isRecord(raw)) throw new Error('manifest.json 必须是 JSON 对象')
  const allowed = new Set([
    'schemaVersion',
    'id',
    'name',
    'version',
    'description',
    'configSchema',
    'permissions',
    'executors',
    'triggers',
  ])
  const extra = Object.keys(raw).filter((key) => !allowed.has(key))
  if (extra.length > 0) throw new Error(`manifest.json 不支持字段：${extra.join('、')}`)
  const schemaVersion = raw['schemaVersion']
  if (schemaVersion !== 1 && schemaVersion !== TRIGGER_SERVICE_MANIFEST_VERSION) {
    throw new Error(`manifest.schemaVersion 必须是 ${TRIGGER_SERVICE_MANIFEST_VERSION}`)
  }
  const id = safeServiceId(raw['id'])
  const name = text(raw['name'], 'manifest.name', 100)
  const version = text(raw['version'], 'manifest.version', 40)
  const description = text(raw['description'], 'manifest.description', 2000)
  const configSchema = text(raw['configSchema'], 'manifest.configSchema', 200)
  if (configSchema.includes('..') || /^[\\/]/.test(configSchema)) {
    throw new Error('manifest.configSchema 必须是服务包内的相对路径')
  }
  const permissionsRaw = isRecord(raw['permissions']) ? raw['permissions'] : {}
  const permissionExtra = Object.keys(permissionsRaw).filter(
    (key) => !['network', 'secrets', 'filesystem'].includes(key),
  )
  if (permissionExtra.length > 0) {
    throw new Error(`manifest.permissions 不支持字段：${permissionExtra.join('、')}`)
  }
  const permissions = {
    network: stringArray(permissionsRaw['network'] ?? [], 'manifest.permissions.network'),
    secrets: stringArray(permissionsRaw['secrets'] ?? [], 'manifest.permissions.secrets'),
    filesystem: permissionsRaw['filesystem'] === 'service-data' ? 'service-data' as const : 'service-data' as const,
  }
  if (permissionsRaw['filesystem'] !== undefined && permissionsRaw['filesystem'] !== 'service-data') {
    throw new Error('manifest.permissions.filesystem 第一版只能是 service-data')
  }
  const legacy = schemaVersion === 1
  const executors: TriggerServiceManifestExecutor[] = []
  if (legacy) {
    executors.push({
      key: 'default',
      name: '默认执行者',
      description: '服务声明的默认执行者。',
    })
  } else {
    if (!Array.isArray(raw['executors']) || raw['executors'].length === 0) {
      throw new Error('manifest.executors 至少需要声明一个执行者')
    }
    const seenExecutors = new Set<string>()
    for (const [index, item] of raw['executors'].entries()) {
      if (!isRecord(item)) throw new Error(`manifest.executors[${index}] 必须是对象`)
      const executorExtra = Object.keys(item).filter(
        (key) => !['key', 'name', 'description'].includes(key),
      )
      if (executorExtra.length > 0) {
        throw new Error(`manifest.executors[${index}] 不支持字段：${executorExtra.join('、')}`)
      }
      const key = text(item['key'], `manifest.executors[${index}].key`, 100)
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key)) {
        throw new Error(`执行者 key「${key}」只能使用字母、数字、点、下划线和连字符`)
      }
      if (seenExecutors.has(key)) throw new Error(`执行者 key「${key}」重复`)
      seenExecutors.add(key)
      executors.push({
        key,
        name: text(item['name'], `manifest.executors[${index}].name`, 100),
        description: text(
          item['description'] ?? '',
          `manifest.executors[${index}].description`,
          1000,
          true,
        ),
      })
    }
  }
  if (!Array.isArray(raw['triggers']) || raw['triggers'].length === 0) {
    throw new Error('manifest.triggers 至少需要声明一个触发点')
  }
  const seen = new Set<string>()
  const executorKeys = new Set(executors.map((executor) => executor.key))
  const referencedExecutors = new Set<string>()
  const triggers = raw['triggers'].map((item, index): TriggerServiceManifestTrigger => {
    if (!isRecord(item)) throw new Error(`manifest.triggers[${index}] 必须是对象`)
    const triggerExtra = Object.keys(item).filter(
      (key) => !['key', 'name', 'description', 'executor'].includes(key),
    )
    if (triggerExtra.length > 0) {
      throw new Error(`manifest.triggers[${index}] 不支持字段：${triggerExtra.join('、')}`)
    }
    const key = text(item['key'], `manifest.triggers[${index}].key`, 100)
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key)) {
      throw new Error(`触发点 key「${key}」只能使用字母、数字、点、下划线和连字符`)
    }
    if (seen.has(key)) throw new Error(`触发点 key「${key}」重复`)
    seen.add(key)
    const rawExecutor = item['executor']
    let executor: string
    if (legacy) {
      executor = 'default'
    } else {
      if (typeof rawExecutor !== 'string' || rawExecutor.trim() === '') {
        throw new Error(`manifest.triggers[${index}].executor 必须是服务声明的执行者 key`)
      }
      executor = rawExecutor.trim()
      if (!executorKeys.has(executor)) {
        throw new Error(`触发点「${key}」引用了未声明的执行者「${executor}」`)
      }
    }
    referencedExecutors.add(executor)
    return {
      key,
      name: text(item['name'], `manifest.triggers[${index}].name`, 100),
      description: text(item['description'], `manifest.triggers[${index}].description`, 1000),
      executor,
    }
  })
  if (!legacy) {
    const unused = executors.filter((executor) => !referencedExecutors.has(executor.key))
    if (unused.length > 0) {
      throw new Error(`manifest.executors 中的执行者没有被触发点使用：${unused.map((item) => item.key).join('、')}`)
    }
  }
  return {
    schemaVersion: 2,
    id,
    name,
    version,
    description,
    configSchema,
    permissions,
    executors,
    triggers,
  }
}

export function parseTriggerConfigSchema(raw: unknown): TriggerConfigSchema {
  if (!isRecord(raw)) throw new Error('config.schema.json 必须是 JSON 对象')
  if (raw['type'] !== 'object' && !Array.isArray(raw['type'])) {
    throw new Error('config.schema.json 顶层 type 必须是 object')
  }
  return raw as TriggerConfigSchema
}

export function triggerConfigDefaults(schema: TriggerConfigSchema): Record<string, unknown> {
  const config: Record<string, unknown> = {}
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    if ('default' in property) {
      config[key] = structuredClone(property.default)
      continue
    }
    if (property.type === 'object' && property.properties !== undefined) {
      const nested = triggerConfigDefaults(property)
      if (Object.keys(nested).length > 0) config[key] = nested
    }
  }
  return config
}

function schemaTypes(schema: TriggerConfigSchema): string[] {
  if (typeof schema.type === 'string') return [schema.type]
  if (Array.isArray(schema.type)) return schema.type.filter((item): item is string => typeof item === 'string')
  return []
}

function typeMatches(value: unknown, type: string): boolean {
  if (type === 'null') return value === null
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return isRecord(value)
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  return typeof value === type
}

export function validateTriggerConfig(
  schema: TriggerConfigSchema,
  value: unknown,
  path = '$',
): string[] {
  const errors: string[] = []
  const acceptedTypes = schemaTypes(schema)
  if (acceptedTypes.length > 0 && !acceptedTypes.some((type) => typeMatches(value, type))) {
    return [`${path} 类型应为 ${acceptedTypes.join(' 或 ')}`]
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => Object.is(item, value))) {
    errors.push(`${path} 不在允许的选项内`)
  }
  if (typeof value === 'string') {
    const minLength = typeof schema.minLength === 'number' ? schema.minLength : null
    const maxLength = typeof schema.maxLength === 'number' ? schema.maxLength : null
    if (minLength !== null && value.length < minLength) errors.push(`${path} 至少需要 ${minLength} 个字符`)
    if (maxLength !== null && value.length > maxLength) errors.push(`${path} 不能超过 ${maxLength} 个字符`)
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern, 'u').test(value)) errors.push(`${path} 格式不符合要求`)
      } catch {
        errors.push(`${path} 的 schema.pattern 无效`)
      }
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(`${path} 不能小于 ${schema.minimum}`)
    if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(`${path} 不能大于 ${schema.maximum}`)
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) errors.push(`${path} 至少需要 ${schema.minItems} 项`)
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errors.push(`${path} 不能超过 ${schema.maxItems} 项`)
    if (schema.items !== undefined) {
      value.forEach((item, index) => errors.push(...validateTriggerConfig(schema.items!, item, `${path}[${index}]`)))
    }
  }
  if (isRecord(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !(key in value)) errors.push(`${path}.${key} 为必填项`)
      }
    }
    const properties = isRecord(schema.properties) ? schema.properties as Record<string, TriggerConfigSchema> : {}
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in value) errors.push(...validateTriggerConfig(propertySchema, value[key], `${path}.${key}`))
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) errors.push(`${path}.${key} 不是允许的配置项`)
      }
    }
  }
  return errors
}

const EXECUTOR_FIELDS = [
  'executor',
  'executorId',
  'executorType',
  'agent',
  'agentId',
  'workflow',
  'workflowId',
  'binding',
  'bindingId',
  'groupId',
]

function parseTriggerServiceRequest(raw: unknown): TriggerServiceParseResult<TriggerServiceRequest> {
  try {
    if (!isRecord(raw)) throw new Error('请求体必须是 JSON 对象')
    const forbidden = EXECUTOR_FIELDS.filter((field) => field in raw)
    if (forbidden.length > 0) {
      throw new Error(`触发请求不能指定执行者：${forbidden.join('、')}`)
    }
    const requestId = text(raw['requestId'], 'requestId', 200)
    const triggerKey = text(raw['triggerKey'], 'triggerKey', 100)
    const occurredAt = text(raw['occurredAt'], 'occurredAt', 80)
    if (!Number.isFinite(Date.parse(occurredAt))) throw new Error('occurredAt 必须是 ISO 8601 时间')
    const correlationKey =
      raw['correlationKey'] === undefined
        ? undefined
        : text(raw['correlationKey'], 'correlationKey', 500)
    const title = text(raw['title'], 'title', 500)
    const task = text(raw['task'], 'task', 100_000)
    const data =
      raw['data'] === undefined
        ? undefined
        : (() => {
            if (!isRecord(raw['data'])) throw new Error('data 必须是 JSON 对象')
            if (JSON.stringify(raw['data']).length > 256 * 1024) throw new Error('data 不能超过 256 KiB')
            return raw['data']
          })()
    let execution: TriggerServiceRequest['execution']
    if (raw['execution'] !== undefined) {
      if (!isRecord(raw['execution'])) throw new Error('execution 必须是 JSON 对象')
      const extra = Object.keys(raw['execution']).filter(
        (key) => !['workDir', 'resumeMode', 'whenBusy'].includes(key),
      )
      if (extra.length > 0) throw new Error(`execution 不支持字段：${extra.join('、')}`)
      let workDir: string | undefined
      if (raw['execution']['workDir'] !== undefined) {
        const candidate = text(raw['execution']['workDir'], 'execution.workDir', 4000).trim()
        const normalized = normalizePathInput(candidate)
        if (!isAbsolutePathInput(normalized)) {
          throw new Error('execution.workDir 必须是完整绝对路径')
        }
        workDir = normalized
      }
      const resumeMode = raw['execution']['resumeMode']
      if (resumeMode !== undefined && resumeMode !== 'new' && resumeMode !== 'resume') {
        throw new Error('execution.resumeMode 只能是 new 或 resume')
      }
      const whenBusy = raw['execution']['whenBusy']
      if (whenBusy !== undefined && whenBusy !== 'skip' && whenBusy !== 'queue') {
        throw new Error('execution.whenBusy 只能是 skip 或 queue')
      }
      execution = {
        ...(workDir === undefined ? {} : { workDir }),
        ...(resumeMode === undefined ? {} : { resumeMode }),
        ...(whenBusy === undefined ? {} : { whenBusy }),
      }
    }
    return {
      ok: true,
      value: {
        requestId,
        triggerKey,
        occurredAt,
        ...(correlationKey === undefined ? {} : { correlationKey }),
        title,
        task,
        ...(data === undefined ? {} : { data }),
        ...(execution === undefined ? {} : { execution }),
      },
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export { parseTriggerServiceRequest }
