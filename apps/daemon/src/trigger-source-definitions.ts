import { describeCron, validateCron } from './trigger-cron.ts'
import type {
  Schedule,
  TriggerCollector,
  TriggerDirectoryAction,
  TriggerDirectoryGroupBy,
  TriggerBusyPolicy,
  TriggerSource,
  TriggerSourceKind,
} from './schedules.ts'

export interface TriggerSourcePolicy {
  correlationKey: string
  whenBusy: TriggerBusyPolicy
  resumeMode: Schedule['resumeMode']
}

export interface TriggerSourceDefinition {
  kind: TriggerSourceKind
  usesCron: boolean
  policy: TriggerSourcePolicy
}

const COLLECTOR_POLICY: TriggerSourcePolicy = {
  correlationKey: '{{correlationKey}}',
  whenBusy: 'queue',
  resumeMode: 'fresh',
}

export const TRIGGER_SOURCE_DEFINITIONS: readonly TriggerSourceDefinition[] = [
  {
    kind: 'schedule',
    usesCron: true,
    policy: {
      correlationKey: 'schedule',
      whenBusy: 'skip',
      resumeMode: 'fresh',
    },
  },
  {
    kind: 'directory',
    usesCron: false,
    policy: {
      correlationKey: '{{relativeDirectory}}',
      whenBusy: 'queue',
      resumeMode: 'fresh',
    },
  },
  {
    kind: 'webhook',
    usesCron: false,
    policy: {
      correlationKey: 'webhook',
      whenBusy: 'queue',
      resumeMode: 'fresh',
    },
  },
]

const DEFINITIONS_BY_KIND = Object.fromEntries(
  TRIGGER_SOURCE_DEFINITIONS.map((definition) => [definition.kind, definition]),
) as Record<TriggerSourceKind, TriggerSourceDefinition>

const WEBHOOK_HEADER_DEFAULTS = {
  eventHeader: 'x-event-type',
  deliveryHeader: 'x-delivery-id',
  signatureHeader: 'x-hub-signature-256',
} as const

const DIRECTORY_ACTIONS: readonly TriggerDirectoryAction[] = ['added', 'changed', 'removed']

function parseDirectoryActions(
  raw: unknown,
): { actions: TriggerDirectoryAction[]; error: null } | { actions: null; error: string } {
  if (raw === undefined) return { actions: [...DIRECTORY_ACTIONS], error: null }
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
    return { actions: null, error: '监控动作必须是字符串数组' }
  }
  const selected = new Set(raw)
  const unknown = [...selected].filter(
    (item): item is string => !DIRECTORY_ACTIONS.includes(item as TriggerDirectoryAction),
  )
  if (unknown.length > 0) {
    return {
      actions: null,
      error: `不支持的监控动作：${unknown.join('、')}`,
    }
  }
  const actions = DIRECTORY_ACTIONS.filter((action) => selected.has(action))
  if (actions.length === 0) {
    return { actions: null, error: '至少选择一个监控动作' }
  }
  return { actions, error: null }
}

export type ParseTriggerSourceResult =
  | { source: TriggerSource; error: null }
  | { source: null; error: string }

export interface ParseTriggerSourceOptions {
  fallback?: TriggerSource | null
  legacyCron?: unknown
  errorPrefix?: string
  validateCron?: boolean
  requireWebhookHeaders?: boolean
}

export function isTriggerSourceKind(value: unknown): value is TriggerSourceKind {
  return (
    value === 'schedule' ||
    value === 'directory' ||
    value === 'webhook'
  )
}

/** 旧配置的 top-directory 是第一级子目录分组；缺失值也沿用这条兼容规则。 */
export function normalizeDirectoryGroupBy(value: unknown): TriggerDirectoryGroupBy {
  if (value === 'all' || value === 'top-subdirectory' || value === 'file') return value
  return 'top-subdirectory'
}

export function triggerSourceDefinition(kind: TriggerSourceKind): TriggerSourceDefinition {
  return DEFINITIONS_BY_KIND[kind]
}

export function defaultTriggerPolicy(kind: TriggerSourceKind): TriggerSourcePolicy {
  return triggerSourceDefinition(kind).policy
}

/** 定时触发器的两种运行语义共用来源，但默认的关联与并发策略不同。 */
export function defaultTriggerPolicyForSource(source: TriggerSource): TriggerSourcePolicy {
  return source.kind === 'schedule' && source.collector !== null && source.collector !== undefined
    ? COLLECTOR_POLICY
    : defaultTriggerPolicy(source.kind)
}

export function cronOfTriggerSource(source: TriggerSource): string | null {
  return source.kind === 'schedule' ? source.cron : null
}

export function describeTriggerSource(source: TriggerSource, webhookId = '<id>'): string {
  if (source.kind === 'schedule') {
    const cron = describeCron(source.cron)
    return source.collector ? `采集脚本 · ${cron}` : cron
  }
  if (source.kind === 'directory') return `目录监听 · ${source.root}`
  if (source.kind === 'webhook') return `Webhook · POST /api/webhooks/${webhookId}`
  return source
}

function failure(options: ParseTriggerSourceOptions, message: string): ParseTriggerSourceResult {
  return {
    source: null,
    error: options.errorPrefix ? `${options.errorPrefix}：${message}` : message,
  }
}

function trimmedString(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() : null
}

function integerAtLeast(value: unknown, fallback: number, minimum: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(minimum, Math.trunc(value))
    : fallback
}

function stringArray(value: unknown): string[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return null
  return [...value]
}

type ParseCollectorResult =
  | { collector: TriggerCollector | null; error: null }
  | { collector: null; error: string }

function parseCollector(raw: unknown, required: boolean): ParseCollectorResult {
  if (raw === undefined || raw === null) {
    return required
      ? { collector: null, error: '采集命令不能为空' }
      : { collector: null, error: null }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { collector: null, error: '采集脚本配置必须是对象' }
  }
  const command = trimmedString((raw as Record<string, unknown>)['command']) ?? ''
  if (command === '') return { collector: null, error: '采集命令不能为空' }
  const args = stringArray((raw as Record<string, unknown>)['args'])
  if (args === null) return { collector: null, error: '采集脚本参数必须是字符串数组' }
  return {
    collector: {
      command,
      args,
      timeoutMs: integerAtLeast(
        (raw as Record<string, unknown>)['timeoutMs'],
        30_000,
        1000,
      ),
      cwd: trimmedString((raw as Record<string, unknown>)['cwd']) || null,
    },
    error: null,
  }
}

/**
 * 外部 API 与磁盘配置共用的来源解析入口。
 *
 * 每种来源只在这里定义一次形状、默认值和必填约束；调用方只决定错误上下文与
 * 是否需要严格校验 cron。返回值里的 `source: null` 明确表示失败，不靠空对象兜底。
 */
export function parseTriggerSource(
  raw: unknown,
  options: ParseTriggerSourceOptions = {},
): ParseTriggerSourceResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    if (options.fallback && options.legacyCron === undefined) {
      return { source: options.fallback, error: null }
    }
    const cron = trimmedString(options.legacyCron) ?? ''
    if (cron === '') return failure(options, 'cron 不能为空')
    const error = options.validateCron === false ? null : validateCron(cron)
    return error === null
      ? { source: { kind: 'schedule', cron, collector: null }, error: null }
      : failure(options, error)
  }

  const source = raw as Record<string, unknown>
  const kind = source['kind']

  // 旧数据把脚本采集当作第四种来源。读取时统一归一为“定时 + 采集器”，
  // 后续执行与存储只需要理解一套模型。
  if (kind === 'script') {
    const cron = trimmedString(source['cron']) ?? trimmedString(options.legacyCron) ?? ''
    if (cron === '') return failure(options, 'cron 不能为空')
    if (options.validateCron !== false) {
      const cronError = validateCron(cron)
      if (cronError !== null) return failure(options, cronError)
    }
    const collector = parseCollector(source, true)
    if (collector.error !== null) return failure(options, collector.error)
    return {
      source: { kind: 'schedule', cron, collector: collector.collector },
      error: null,
    }
  }

  if (!isTriggerSourceKind(kind)) {
    return failure(options, `不支持的触发器来源：${String(kind)}`)
  }

  if (kind === 'schedule') {
    const cron = trimmedString(source['cron']) ?? trimmedString(options.legacyCron) ?? ''
    if (cron === '') return failure(options, 'cron 不能为空')
    const error = options.validateCron === false ? null : validateCron(cron)
    if (error !== null) return failure(options, error)
    const collector = parseCollector(source['collector'], false)
    if (collector.error !== null) return failure(options, collector.error)
    return { source: { kind, cron, collector: collector.collector }, error: null }
  }

  if (kind === 'directory') {
    const root = trimmedString(source['root']) ?? ''
    const include = stringArray(source['include'])
    if (root === '') return failure(options, '目录监听需要监听目录')
    if (include === null) return failure(options, '文件匹配必须是字符串数组')
    const actions = parseDirectoryActions(source['actions'])
    if (actions.error !== null) return failure(options, actions.error)
    const parsed: Extract<TriggerSource, { kind: 'directory' }> = {
      kind,
      root,
      include,
      actions: actions.actions,
      groupBy: normalizeDirectoryGroupBy(source['groupBy']),
      settleMs: integerAtLeast(source['settleMs'], 30_000, 0),
    }
    const pollMs = source['pollMs']
    if (typeof pollMs === 'number' && Number.isFinite(pollMs)) parsed.pollMs = Math.max(50, Math.trunc(pollMs))
    return { source: parsed, error: null }
  }

  if (kind === 'webhook') {
    const eventHeader = trimmedString(source['eventHeader'])
    const deliveryHeader = trimmedString(source['deliveryHeader'])
    const signatureHeader = trimmedString(source['signatureHeader'])
    if (
      options.requireWebhookHeaders === true &&
      (!eventHeader || !deliveryHeader || !signatureHeader)
    ) {
      return failure(options, 'webhook 来源缺少请求头配置')
    }
    return {
      source: {
        kind,
        eventHeader: eventHeader || WEBHOOK_HEADER_DEFAULTS.eventHeader,
        deliveryHeader: deliveryHeader || WEBHOOK_HEADER_DEFAULTS.deliveryHeader,
        signatureHeader: signatureHeader || WEBHOOK_HEADER_DEFAULTS.signatureHeader,
        secretEnv: trimmedString(source['secretEnv']) || null,
      },
      error: null,
    }
  }

  return failure(options, `不支持的触发器来源：${String(kind)}`)
}
