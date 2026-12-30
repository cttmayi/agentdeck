import type { RunId } from '@agentdeck/protocol'
import {
  parseTriggerServiceProtocolVersion,
  type TriggerServiceProtocolVersion,
} from './trigger-service-protocol.ts'

export const TRIGGER_SERVICE_MANIFEST_VERSION = 5

export type TriggerServiceRuntimeKind = 'node' | 'python'

export const TRIGGER_SERVICE_ENTRYPOINTS: Record<TriggerServiceRuntimeKind, string> = {
  node: 'src/index.mjs',
  python: 'src/main.py',
}

export type TriggerServiceDependencyState =
  | 'none'
  | 'required'
  | 'installing'
  | 'ready'
  | 'failed'

export interface TriggerServiceEnvironment {
  dependencyState: TriggerServiceDependencyState
  dependencyFile: string | null
  installedAt: number | null
  lastError: string | null
  logTail: string
}

export interface TriggerServiceManifest {
  schemaVersion: 5
  protocolVersion: TriggerServiceProtocolVersion
  id: string
  name: string
  version: string
  description: string
  configSchema: string
  runtime: TriggerServiceRuntimeKind
  permissions: {
    network: string[]
    secrets: string[]
    filesystem: 'service-data'
  }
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
  'x-agentdeck'?: {
    kind: 'agent'
  }
}

export interface TriggerAgentConfigField {
  key: string
  label: string
  schema: TriggerConfigSchema
}

export type TriggerDeliveryState = 'queued' | 'accepted' | 'skipped' | 'failed'

export interface TriggerServiceRequest {
  requestId: string
  occurredAt: string
  taskKey?: string
  title: string
  task: string
  data?: Record<string, unknown>
  execution: {
    agentId: string
    workDir?: string
    whenBusy?: 'skip' | 'queue'
  }
}

export interface TriggerTaskLink {
  workspaceId: string
  taskKey: string
  issueId: string
  workDir: string
  createdAt: number
  updatedAt: number
}

export interface TriggerDelivery {
  id: string
  serviceId: string
  requestId: string
  idempotencyKey: string
  receivedAt: number
  request: TriggerServiceRequest
  agentId: string
  agentName: string
  state: TriggerDeliveryState
  issueId: string | null
  runId: RunId | null
  error: string | null
  queueReason: string | null
  skipReason: string | null
  attempts: number
  updatedAt: number
}

export interface TriggerService {
  id: string
  manifest: TriggerServiceManifest
  protocolVersion: TriggerServiceProtocolVersion
  schema: TriggerConfigSchema
  migrationError: string | null
  installedAt: number
  updatedAt: number
  enabled: boolean
  configRevision: number
  config: Record<string, unknown>
  rollbackConfig: Record<string, unknown> | null
  environment: TriggerServiceEnvironment
}

export type TriggerConfiguredAgentResolution =
  | { ok: true; field: TriggerAgentConfigField; agentId: string }
  | { ok: false; code: 'agent_field_invalid' | 'agent_not_configured'; error: string }

export function triggerAgentConfigFields(
  schema: TriggerConfigSchema,
): TriggerAgentConfigField[] {
  return Object.entries(schema.properties ?? {}).flatMap(([key, field]) => (
    isTriggerAgentConfigField(field)
      ? [{ key, label: field.title ?? key, schema: field }]
      : []
  ))
}

export function resolveTriggerConfiguredAgent(
  service: Pick<TriggerService, 'schema' | 'config'>,
  fieldKey: string,
): TriggerConfiguredAgentResolution {
  const field = triggerAgentConfigFields(service.schema).find((item) => item.key === fieldKey)
  if (field === undefined) {
    return {
      ok: false,
      code: 'agent_field_invalid',
      error: `配置项「${fieldKey}」不是服务声明的智能体配置项`,
    }
  }
  const value = service.config[fieldKey]
  if (typeof value !== 'string' || value.trim() === '') {
    return {
      ok: false,
      code: 'agent_not_configured',
      error: `请先在配置项「${field.label}」中选择智能体`,
    }
  }
  return { ok: true, field, agentId: value.trim() }
}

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

function isTriggerAgentConfigField(schema: TriggerConfigSchema): boolean {
  return schema['x-agentdeck']?.kind === 'agent'
}

function validateAgentConfigExtensions(schema: TriggerConfigSchema, path: string): void {
  if (schema['x-agentdeck'] !== undefined) {
    if (!isRecord(schema['x-agentdeck'])) {
      throw new Error(`${path}.x-agentdeck 必须是对象`)
    }
    if (schema['x-agentdeck']['kind'] !== 'agent') {
      throw new Error(`${path}.x-agentdeck.kind 只能是 agent`)
    }
    if (!schemaTypes(schema).includes('string')) {
      throw new Error(`${path} 声明为智能体配置项时 type 必须是 string`)
    }
  }
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    validateAgentConfigExtensions(property, `${path}.properties.${key}`)
  }
  if (schema.items !== undefined) validateAgentConfigExtensions(schema.items, `${path}.items`)
}

function triggerRuntime(value: unknown): TriggerServiceRuntimeKind {
  if (value !== 'node' && value !== 'python') {
    throw new Error('manifest.runtime 只能是 node 或 python')
  }
  return value
}

export function triggerServiceEntrypoint(runtime: TriggerServiceRuntimeKind): string {
  return TRIGGER_SERVICE_ENTRYPOINTS[runtime]
}

export function parseTriggerServiceManifest(raw: unknown): TriggerServiceManifest {
  if (!isRecord(raw)) throw new Error('manifest.json 必须是 JSON 对象')
  if ('executors' in raw || 'triggers' in raw) {
    throw new Error('manifest.json 不再支持 executors 或 triggers；请在 config.schema.json 中声明智能体配置项')
  }
  const allowed = new Set([
    'schemaVersion',
    'protocolVersion',
    'id',
    'name',
    'version',
    'description',
    'configSchema',
    'runtime',
    'permissions',
  ])
  const extra = Object.keys(raw).filter((key) => !allowed.has(key))
  if (extra.length > 0) throw new Error(`manifest.json 不支持字段：${extra.join('、')}`)
  const schemaVersion = raw['schemaVersion']
  if (schemaVersion !== TRIGGER_SERVICE_MANIFEST_VERSION) {
    throw new Error(`manifest.schemaVersion 必须是 ${TRIGGER_SERVICE_MANIFEST_VERSION}；旧版服务包请重新生成`)
  }
  const protocolVersion = parseTriggerServiceProtocolVersion(raw['protocolVersion'])
  const runtime = triggerRuntime(raw['runtime'])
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
  return {
    schemaVersion: TRIGGER_SERVICE_MANIFEST_VERSION,
    protocolVersion,
    id,
    name,
    version,
    description,
    configSchema,
    runtime,
    permissions,
  }
}

export function parseTriggerConfigSchema(raw: unknown): TriggerConfigSchema {
  if (!isRecord(raw)) throw new Error('config.schema.json 必须是 JSON 对象')
  if (raw['type'] !== 'object' && !Array.isArray(raw['type'])) {
    throw new Error('config.schema.json 顶层 type 必须是 object')
  }
  const schema = raw as TriggerConfigSchema
  validateAgentConfigExtensions(schema, '$')
  return schema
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
