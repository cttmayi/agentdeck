import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type {
  Schedule,
  ScheduleWorkDirMode,
  TriggerSource,
} from './schedules.ts'
import {
  cronOfTriggerSource,
  defaultTriggerPolicyForSource,
} from './trigger-source-definitions.ts'

export interface TriggerEvent {
  id: string
  sourceId: string
  type: string
  receivedAt: number
  occurredAt: number
  correlationKey?: string
  contentFingerprint?: string
  dedupeKey?: string
  payload: Record<string, unknown>
}

export interface TriggerEventDraft {
  eventId?: string
  type: string
  occurredAt?: number
  correlationKey?: string
  contentFingerprint?: string
  dedupeKey?: string
  payload?: Record<string, unknown>
}

export function sourceOf(
  trigger: Pick<Schedule, 'source' | 'cron'>,
): TriggerSource {
  const source = trigger.source ?? { kind: 'schedule', cron: trigger.cron, collector: null }
  return source.kind === 'schedule'
    ? { ...source, collector: source.collector ?? null }
    : source
}

export function cronOf(trigger: Pick<Schedule, 'source' | 'cron'>): string | null {
  return cronOfTriggerSource(sourceOf(trigger))
}

export function normalizeCorrelationKey(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ')
}

export function threadIdFor(correlationKey: string): string {
  const normalized = normalizeCorrelationKey(correlationKey) || 'default'
  return createHash('sha256').update(normalized).digest('hex').slice(0, 24)
}

export function isScheduleWorkDirMode(value: unknown): value is ScheduleWorkDirMode {
  return value === 'fixed' || value === 'auto' || value === 'trigger-directory'
}

/** 旧配置没有 workDirMode 时，保留原来“有目录即固定、无目录首次分配”的行为。 */
export function scheduleWorkDirModeOf(
  value: unknown,
  workDir: string | null | undefined,
): ScheduleWorkDirMode {
  if (isScheduleWorkDirMode(value)) return value
  return workDir?.trim() ? 'fixed' : 'auto'
}

export function stableEventId(
  sourceId: string,
  draft: Pick<
    TriggerEventDraft,
    'eventId' | 'dedupeKey' | 'contentFingerprint' | 'type' | 'correlationKey'
  >,
): string {
  const identity =
    draft.dedupeKey ??
    draft.eventId ??
    (draft.contentFingerprint
      ? `${draft.type}:${draft.correlationKey ?? ''}:${draft.contentFingerprint}`
      : null)
  if (identity === null || identity === '') {
    return `evt_${createHash('sha256')
      .update(`${sourceId}:${draft.type}:${Date.now()}:${Math.random()}`)
      .digest('hex')
      .slice(0, 24)}`
  }
  return `evt_${createHash('sha256').update(`${sourceId}:${identity}`).digest('hex').slice(0, 24)}`
}

function lookupPath(context: unknown, path: string): unknown {
  if (path === '') return context
  let cursor: unknown = context
  for (const part of path.split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    if (Array.isArray(cursor)) {
      const index = Number(part)
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return undefined
      cursor = cursor[index]
      continue
    }
    if (typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return cursor
}

function stringifyValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return null
  }
}

/** 解析模板；任一占位符没有值时返回 null。用于关联键等不允许猜测的字段。 */
export function resolveTemplate(template: string, context: Record<string, unknown>): string | null {
  let missing = false
  const resolved = template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, rawPath: string) => {
    const value = stringifyValue(lookupPath(context, rawPath))
    if (value === null || value.trim() === '') {
      missing = true
      return ''
    }
    return value
  })
  return missing ? null : resolved
}

/** 渲染任务正文；未知或为空的值替换成空串，避免把模板占位符直接交给模型。 */
export function renderTriggerTemplate(
  template: string,
  context: Record<string, unknown>,
): string {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, rawPath: string) => {
    return stringifyValue(lookupPath(context, rawPath)) ?? ''
  })
}

export function eventTemplateContext(
  event: TriggerEvent,
  values: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...event.payload,
    ...values,
    eventId: event.id,
    eventType: event.type,
    correlationKey: event.correlationKey ?? '',
    payload: event.payload,
    body: event.payload,
  }
}

export function verifyHmacSha256(
  secret: string,
  rawBody: string,
  signature: string | null,
): boolean {
  if (signature === null || signature.trim() === '') return false
  const supplied = signature.trim().replace(/^sha256=/i, '')
  if (!/^[0-9a-f]{64}$/i.test(supplied)) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex')
  const left = Buffer.from(supplied.toLowerCase(), 'hex')
  const right = Buffer.from(expected, 'hex')
  return left.length === right.length && timingSafeEqual(left, right)
}

export function parseScriptEvents(raw: string, sourceId: string): TriggerEvent[] {
  const text = raw.trim()
  if (text === '') return []
  let values: unknown[]
  try {
    const parsed = JSON.parse(text) as unknown
    values = Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    values = []
    for (const [index, line] of raw.split('\n').entries()) {
      const item = line.trim()
      if (item === '') continue
      try {
        values.push(JSON.parse(item) as unknown)
      } catch {
        throw new Error(`采集脚本第 ${index + 1} 行不是合法 JSON`)
      }
    }
  }
  if (values.length > 1000) throw new Error('一次采集最多返回 1000 条事件')
  const receivedAt = Date.now()
  return values.map((value, index) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`采集脚本第 ${index + 1} 条事件不是对象`)
    }
    const draft = value as Record<string, unknown>
    const type = typeof draft['type'] === 'string' ? draft['type'].trim() : ''
    if (type === '') throw new Error(`采集脚本第 ${index + 1} 条事件缺少 type`)
    const payloadValue = draft['payload']
    const payload =
      payloadValue !== null && typeof payloadValue === 'object' && !Array.isArray(payloadValue)
        ? (payloadValue as Record<string, unknown>)
        : {}
    const eventId = typeof draft['eventId'] === 'string' ? draft['eventId'] : undefined
    const dedupeKey = typeof draft['dedupeKey'] === 'string' ? draft['dedupeKey'] : undefined
    const correlationKey =
      typeof draft['correlationKey'] === 'string' ? draft['correlationKey'] : undefined
    const contentFingerprint =
      typeof draft['contentFingerprint'] === 'string'
        ? draft['contentFingerprint']
        : undefined
    const occurredAt = typeof draft['occurredAt'] === 'number' ? draft['occurredAt'] : undefined
    const draftEvent: Pick<
      TriggerEventDraft,
      'eventId' | 'dedupeKey' | 'type' | 'correlationKey' | 'contentFingerprint'
    > = {
      type,
      ...(eventId !== undefined ? { eventId } : {}),
      ...(dedupeKey !== undefined ? { dedupeKey } : {}),
      ...(correlationKey !== undefined ? { correlationKey } : {}),
      ...(contentFingerprint !== undefined ? { contentFingerprint } : {}),
    }
    return {
      id: stableEventId(sourceId, draftEvent),
      sourceId,
      type,
      receivedAt,
      occurredAt: occurredAt ?? receivedAt,
      payload,
      ...(correlationKey !== undefined ? { correlationKey } : {}),
      ...(dedupeKey !== undefined ? { dedupeKey } : {}),
      ...(contentFingerprint !== undefined ? { contentFingerprint } : {}),
    }
  })
}

function escapeRegex(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
}

function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, '/').trim()
  let pattern = ''
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index]!
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        index += 1
        if (normalized[index + 1] === '/') {
          index += 1
          pattern += '(?:.*/)?'
        } else {
          pattern += '.*'
        }
      } else {
        pattern += '[^/]*'
      }
    } else if (char === '?') {
      pattern += '[^/]'
    } else {
      pattern += escapeRegex(char)
    }
  }
  const hasSlash = normalized.includes('/')
  return new RegExp(`^${hasSlash ? '' : '(?:.*/)?'}${pattern}$`)
}

function expandBraces(glob: string): string[] {
  const open = glob.indexOf('{')
  if (open === -1) return [glob]
  const close = glob.indexOf('}', open + 1)
  if (close === -1) return [glob]
  const before = glob.slice(0, open)
  const after = glob.slice(close + 1)
  return glob
    .slice(open + 1, close)
    .split(',')
    .flatMap((option) => expandBraces(`${before}${option}${after}`))
}

export function isIgnoredDirectoryPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/')
  const segments = normalized.split('/').filter((segment) => segment !== '')
  if (segments.some((segment) => segment.startsWith('.'))) return true
  const name = segments.at(-1) ?? ''
  return (
    name.endsWith('.tmp') ||
    name.endsWith('.partial') ||
    name.endsWith('.crdownload') ||
    name.endsWith('~') ||
    name.endsWith('.swp') ||
    name.startsWith('#')
  )
}

export function matchesDirectoryInclude(
  relativePath: string,
  include: readonly string[],
): boolean {
  const normalized = relativePath.replace(/\\/g, '/')
  if (isIgnoredDirectoryPath(normalized)) return false
  return include.some((pattern) =>
    expandBraces(pattern).some((expanded) => globToRegExp(expanded).test(normalized)),
  )
}

/** 根目录文件的任务线键。'.' 不会与扫描到的目录名冲突（隐藏路径会被忽略）。 */
export const ROOT_DIRECTORY_CORRELATION_KEY = '.'

export function directoryRelativeDirectoryFor(
  relativePath: string,
  groupBy: 'top-directory' | 'file',
): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (groupBy === 'top-directory') {
    const slash = normalized.indexOf('/')
    return slash === -1 ? '' : normalized.slice(0, slash)
  }
  const slash = normalized.lastIndexOf('/')
  return slash === -1 ? '' : normalized.slice(0, slash)
}

export function directoryCorrelationKey(
  relativePath: string,
  groupBy: 'top-directory' | 'file',
): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (groupBy === 'file') return normalized
  const relativeDirectory = directoryRelativeDirectoryFor(normalized, groupBy)
  return relativeDirectory === '' ? ROOT_DIRECTORY_CORRELATION_KEY : relativeDirectory
}

export function correlationKeyFromContext(
  trigger: Pick<Schedule, 'source' | 'cron' | 'correlationKey'>,
  context: Record<string, unknown>,
): string | null {
  const source = sourceOf(trigger)
  const policy = defaultTriggerPolicyForSource(source)
  if (source.kind === 'webhook') return policy.correlationKey
  const template = trigger.correlationKey?.trim() || policy.correlationKey
  const resolved = resolveTemplate(template, context)
  if (resolved === null) return null
  const normalized = normalizeCorrelationKey(resolved)
  return normalized === '' ? null : normalized
}
