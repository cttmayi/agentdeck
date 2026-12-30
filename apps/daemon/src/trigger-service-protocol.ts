import type { RunId } from '@agentdeck/protocol'
import { isAbsolutePathInput, normalizePathInput } from './path-input.ts'
import type {
  TriggerDelivery,
  TriggerDeliveryState,
  TriggerServiceRequest,
} from './trigger-service-model.ts'

export const TRIGGER_SERVICE_PROTOCOL_VERSION = 1 as const
export const TRIGGER_SERVICE_PROTOCOL_VERSIONS = [TRIGGER_SERVICE_PROTOCOL_VERSION] as const
export type TriggerServiceProtocolVersion = typeof TRIGGER_SERVICE_PROTOCOL_VERSION
export type TriggerServiceParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface TriggerServiceHeartbeat {
  state: 'starting' | 'running' | 'degraded'
  message: string | null
  metrics: Record<string, unknown>
  lastCheckCompletedAt: number | null
  nextCheckAt: number | null
}

export interface TriggerServiceResponse {
  deliveryId: string
  state: TriggerDeliveryState
  taskId: string | null
  runId: RunId | null
  queueReason: string | null
  skipReason: string | null
  duplicate?: true
}

export interface TriggerServiceProtocol {
  readonly version: TriggerServiceProtocolVersion
  parseRequest(raw: unknown): TriggerServiceParseResult<TriggerServiceRequest>
  parseHeartbeat(raw: unknown): TriggerServiceParseResult<TriggerServiceHeartbeat>
  encodeResponse(delivery: TriggerDelivery, duplicate?: boolean): TriggerServiceResponse
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== 'string') throw new Error(`${field} 必须是字符串`)
  if (value.trim() === '') throw new Error(`${field} 不能为空`)
  if (value.length > maxLength) throw new Error(`${field} 不能超过 ${maxLength} 个字符`)
  return value
}

function optionalTimestamp(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value)
  throw new Error(`${field} 必须是 ISO 时间或毫秒时间戳`)
}

const EXECUTOR_FIELDS = [
  'executor',
  'executorId',
  'executorType',
  'agent',
  'workflow',
  'workflowId',
  'binding',
  'bindingId',
  'groupId',
  'trigger',
  'triggerKey',
  'slot',
  'slotId',
]

const REQUEST_EXECUTION_FIELDS = new Set([
  'agentId',
  'workDir',
  'whenBusy',
])

const REQUEST_FIELDS = new Set([
  'requestId',
  'occurredAt',
  'taskKey',
  'title',
  'task',
  'data',
  'execution',
])

export function parseTriggerServiceRequestV1(
  raw: unknown,
): TriggerServiceParseResult<TriggerServiceRequest> {
  try {
    if (!isRecord(raw)) throw new Error('请求体必须是 JSON 对象')
    if ('agentId' in raw || 'workDir' in raw || 'whenBusy' in raw) {
      throw new Error('智能体和工作目录等执行参数必须放在 execution 对象内')
    }
    if ('correlationKey' in raw) {
      throw new Error('correlationKey 已移除；需要续接同一任务时请改用 taskKey')
    }
    if ('resumeMode' in raw) {
      throw new Error('resumeMode 已移除；传入 taskKey 会续接该稳定业务对象对应的任务')
    }
    const forbidden = EXECUTOR_FIELDS.filter((field) => field in raw)
    if (forbidden.length > 0) {
      throw new Error(`触发请求不支持旧执行者或触发入口字段：${forbidden.join('、')}`)
    }
    const extra = Object.keys(raw).filter((field) => !REQUEST_FIELDS.has(field))
    if (extra.length > 0) throw new Error(`触发请求不支持字段：${extra.join('、')}`)
    const requestId = text(raw['requestId'], 'requestId', 200)
    const occurredAt = text(raw['occurredAt'], 'occurredAt', 80)
    if (!Number.isFinite(Date.parse(occurredAt))) throw new Error('occurredAt 必须是 ISO 8601 时间')
    const taskKey =
      raw['taskKey'] === undefined
        ? undefined
        : text(raw['taskKey'], 'taskKey', 500).trim()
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
    if (!isRecord(raw['execution'])) throw new Error('execution 必须是 JSON 对象')
    if ('resumeMode' in raw['execution']) {
      throw new Error('execution.resumeMode 已移除；传入 taskKey 会续接该稳定业务对象对应的任务')
    }
    const executionExtra = Object.keys(raw['execution']).filter(
      (key) => !REQUEST_EXECUTION_FIELDS.has(key),
    )
    if (executionExtra.length > 0) throw new Error(`execution 不支持字段：${executionExtra.join('、')}`)
    const agentId = text(raw['execution']['agentId'], 'execution.agentId', 200)
    let workDir: string | undefined
    if (raw['execution']['workDir'] !== undefined) {
      const candidate = text(raw['execution']['workDir'], 'execution.workDir', 4000).trim()
      const normalized = normalizePathInput(candidate)
      if (!isAbsolutePathInput(normalized)) {
        throw new Error('execution.workDir 必须是完整绝对路径')
      }
      workDir = normalized
    }
    const whenBusy = raw['execution']['whenBusy']
    if (whenBusy !== undefined && whenBusy !== 'skip' && whenBusy !== 'queue') {
      throw new Error('execution.whenBusy 只能是 skip 或 queue')
    }
    const execution: TriggerServiceRequest['execution'] = {
      agentId,
      ...(workDir === undefined ? {} : { workDir }),
      ...(whenBusy === undefined ? {} : { whenBusy }),
    }
    return {
      ok: true,
      value: {
        requestId,
        occurredAt,
        ...(taskKey === undefined ? {} : { taskKey }),
        title,
        task,
        ...(data === undefined ? {} : { data }),
        execution,
      },
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function parseTriggerServiceHeartbeatV1(
  raw: unknown,
): TriggerServiceParseResult<TriggerServiceHeartbeat> {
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
    return {
      ok: true,
      value: {
        state,
        message,
        metrics: structuredClone(metrics),
        lastCheckCompletedAt: optionalTimestamp(raw['lastCheckCompletedAt'], 'lastCheckCompletedAt'),
        nextCheckAt: optionalTimestamp(raw['nextCheckAt'], 'nextCheckAt'),
      },
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function encodeTriggerServiceResponseV1(
  delivery: TriggerDelivery,
  duplicate = false,
): TriggerServiceResponse {
  return {
    deliveryId: delivery.id,
    state: delivery.state,
    taskId: delivery.issueId,
    runId: delivery.runId,
    queueReason: delivery.queueReason,
    skipReason: delivery.skipReason,
    ...(duplicate ? { duplicate: true } : {}),
  }
}

const protocols = new Map<number, TriggerServiceProtocol>([
  [TRIGGER_SERVICE_PROTOCOL_VERSION, {
    version: TRIGGER_SERVICE_PROTOCOL_VERSION,
    parseRequest: parseTriggerServiceRequestV1,
    parseHeartbeat: parseTriggerServiceHeartbeatV1,
    encodeResponse: encodeTriggerServiceResponseV1,
  }],
])

export function parseTriggerServiceProtocolVersion(raw: unknown): TriggerServiceProtocolVersion {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || !protocols.has(raw)) {
    throw new Error(
      `manifest.protocolVersion 必须是当前支持的协议版本：${TRIGGER_SERVICE_PROTOCOL_VERSIONS.join('、')}`,
    )
  }
  return raw as TriggerServiceProtocolVersion
}

export function triggerServiceProtocol(version: number): TriggerServiceProtocol {
  const protocol = protocols.get(version)
  if (protocol === undefined) {
    throw new Error(`当前平台不支持触发服务协议版本 ${version}；请升级 AgentDeck 或重新生成服务包`)
  }
  return protocol
}
