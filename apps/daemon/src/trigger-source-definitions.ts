import { describeCron, validateCron } from './trigger-cron.ts'
import type {
  Schedule,
  TriggerBusyPolicy,
  TriggerSource,
  TriggerSourceKind,
} from './schedules.ts'

export interface TriggerSourcePolicy {
  correlationKey: string
  titleTemplate: string
  whenBusy: TriggerBusyPolicy
  resumeMode: Schedule['resumeMode']
}

export interface TriggerSourceDefinition {
  kind: TriggerSourceKind
  usesCron: boolean
  policy: TriggerSourcePolicy
}

export const TRIGGER_SOURCE_DEFINITIONS: readonly TriggerSourceDefinition[] = [
  {
    kind: 'schedule',
    usesCron: true,
    policy: {
      correlationKey: 'schedule',
      titleTemplate: '{{name}} - {{time}}',
      whenBusy: 'skip',
      resumeMode: 'fresh',
    },
  },
  {
    kind: 'directory',
    usesCron: false,
    policy: {
      correlationKey: '{{relativeDirectory}}',
      titleTemplate: '{{name}} - {{time}}',
      whenBusy: 'queue',
      resumeMode: 'fresh',
    },
  },
  {
    kind: 'webhook',
    usesCron: false,
    policy: {
      correlationKey: 'webhook',
      titleTemplate: '{{name}} - {{time}}',
      whenBusy: 'queue',
      resumeMode: 'fresh',
    },
  },
  {
    kind: 'script',
    usesCron: true,
    policy: {
      correlationKey: '{{correlationKey}}',
      titleTemplate: '{{name}} - {{time}}',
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
    value === 'webhook' ||
    value === 'script'
  )
}

export function triggerSourceDefinition(kind: TriggerSourceKind): TriggerSourceDefinition {
  return DEFINITIONS_BY_KIND[kind]
}

export function defaultTriggerPolicy(kind: TriggerSourceKind): TriggerSourcePolicy {
  return triggerSourceDefinition(kind).policy
}

export function cronOfTriggerSource(source: TriggerSource): string | null {
  return source.kind === 'schedule' || source.kind === 'script' ? source.cron : null
}

export function describeTriggerSource(source: TriggerSource, webhookId = '<id>'): string {
  if (source.kind === 'schedule') return describeCron(source.cron)
  if (source.kind === 'directory') return `目录监听 · ${source.root}`
  if (source.kind === 'webhook') return `Webhook · POST /api/webhooks/${webhookId}`
  return `脚本 · ${describeCron(source.cron)}`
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
      ? { source: { kind: 'schedule', cron }, error: null }
      : failure(options, error)
  }

  const source = raw as Record<string, unknown>
  const kind = source['kind']
  if (!isTriggerSourceKind(kind)) {
    return failure(options, `不支持的触发器来源：${String(kind)}`)
  }

  if (kind === 'schedule') {
    const cron = trimmedString(source['cron']) ?? trimmedString(options.legacyCron) ?? ''
    if (cron === '') return failure(options, 'cron 不能为空')
    const error = options.validateCron === false ? null : validateCron(cron)
    return error === null
      ? { source: { kind, cron }, error: null }
      : failure(options, error)
  }

  if (kind === 'directory') {
    const root = trimmedString(source['root']) ?? ''
    const include = stringArray(source['include'])
    if (root === '' || include === null || include.length === 0) {
      return failure(options, '目录监听需要目录和至少一条包含规则')
    }
    return {
      source: {
        kind,
        root,
        include,
        groupBy: source['groupBy'] === 'file' ? 'file' : 'top-directory',
        settleMs: integerAtLeast(source['settleMs'], 2000, 0),
        pollMs: integerAtLeast(source['pollMs'], 5000, 50),
      },
      error: null,
    }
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

  const command = trimmedString(source['command']) ?? ''
  if (command === '') return failure(options, '采集命令不能为空')
  const cron = trimmedString(source['cron']) ?? trimmedString(options.legacyCron) ?? ''
  if (cron === '') return failure(options, 'cron 不能为空')
  if (options.validateCron !== false) {
    const cronError = validateCron(cron)
    if (cronError !== null) return failure(options, cronError)
  }
  return {
    source: {
      kind,
      command,
      args: stringArray(source['args']) ?? [],
      cron,
      timeoutMs: integerAtLeast(source['timeoutMs'], 30_000, 1000),
      cwd: trimmedString(source['cwd']) || null,
    },
    error: null,
  }
}
