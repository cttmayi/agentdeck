import type { WebTextId } from '@agentdeck/i18n'
import type {
  ScheduleBusyPolicy,
  ScheduleDirectoryGroupBy,
  ScheduleResumeMode,
  ScheduleSourceKind,
} from './api.ts'

interface TriggerSourceDefaults {
  whenBusy: ScheduleBusyPolicy
  resumeMode: ScheduleResumeMode
}

export interface TriggerSourceUiDefinition {
  kind: ScheduleSourceKind
  labelKey: WebTextId
  usesCron: boolean
  defaults: TriggerSourceDefaults
}

export interface TriggerTemplateVariable {
  name: string
  hint: string
}

/** 新任务模板的默认内容；任务标题另由新任务标题模板生成。 */
export const DEFAULT_TRIGGER_TASK_TEMPLATE = '{{name}}'

/** 目录触发器的界面以秒输入，接口仍以毫秒保存。 */
export const DEFAULT_DIRECTORY_SETTLE_SECONDS = 30

/** 文件匹配默认为空，表示监听根目录内的任意有效文件。 */
export const DEFAULT_DIRECTORY_INCLUDE_TEXT = ''

export function parseDirectoryIncludeInput(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

export function millisecondsToSecondsInput(ms: number): number {
  return Math.max(0, ms) / 1000
}

export function secondsInputToMilliseconds(
  seconds: number,
  minimumMs: number,
  fallbackSeconds: number,
): number {
  const safe = Number.isFinite(seconds) ? seconds : fallbackSeconds
  return Math.max(minimumMs, Math.round(Math.max(0, safe) * 1000))
}

export const TRIGGER_SOURCE_DEFINITIONS: readonly TriggerSourceUiDefinition[] = [
  {
    kind: 'schedule',
    labelKey: 'schedules.sourceSchedule',
    usesCron: true,
    defaults: { whenBusy: 'skip', resumeMode: 'fresh' },
  },
  {
    kind: 'directory',
    labelKey: 'schedules.sourceDirectory',
    usesCron: false,
    defaults: { whenBusy: 'queue', resumeMode: 'fresh' },
  },
  {
    kind: 'webhook',
    labelKey: 'schedules.sourceWebhook',
    usesCron: false,
    defaults: { whenBusy: 'queue', resumeMode: 'fresh' },
  },
]

export type TriggerTitleVariable = 'name' | 'sub' | 'time'

export interface DefaultTriggerTitleOptions {
  kind: ScheduleSourceKind
  groupBy?: ScheduleDirectoryGroupBy
  resumeMode: ScheduleResumeMode
  hasSub?: boolean
}

const COMMON_TRIGGER_VARIABLES: readonly TriggerTemplateVariable[] = [
  { name: 'date', hint: '2026-11-16' },
  { name: 'time', hint: '09:00' },
  { name: 'weekday', hint: '周一' },
]

const DIRECTORY_TRIGGER_VARIABLES: readonly TriggerTemplateVariable[] = [
  { name: 'relativeDirectory', hint: '本组文件所在目录，如 BUG-1042' },
  { name: 'changes', hint: '本次文件变化摘要：新增 / 修改 / 删除' },
  { name: 'added', hint: '本次新增文件列表' },
  { name: 'changed', hint: '本次修改文件列表' },
  { name: 'removed', hint: '本次删除文件列表' },
  { name: 'files', hint: '本组当前匹配的文件列表' },
]

const EVENT_TRIGGER_VARIABLES: readonly TriggerTemplateVariable[] = [
  { name: 'eventType', hint: '本次事件类型' },
  { name: 'eventId', hint: '本次事件 ID' },
]

const DEFINITIONS_BY_KIND = new Map(
  TRIGGER_SOURCE_DEFINITIONS.map((definition) => [definition.kind, definition]),
)

export function triggerSourceDefinition(kind: ScheduleSourceKind): TriggerSourceUiDefinition {
  return DEFINITIONS_BY_KIND.get(kind) ?? TRIGGER_SOURCE_DEFINITIONS[0]!
}

export function triggerSourceDefaults(
  kind: ScheduleSourceKind,
  collectorEnabled = false,
): TriggerSourceDefaults {
  const defaults = triggerSourceDefinition(kind).defaults
  return kind === 'schedule' && collectorEnabled
    ? { ...defaults, whenBusy: 'queue' }
    : defaults
}

/** 旧配置的 top-directory 表示第一级子目录分组；缺失值也沿用这条兼容规则。 */
export function normalizeDirectoryGroupBy(value: unknown): ScheduleDirectoryGroupBy {
  if (value === 'all' || value === 'top-subdirectory' || value === 'file') return value
  return 'top-subdirectory'
}

export function directoryGroupProducesSub(groupBy: ScheduleDirectoryGroupBy): boolean {
  return normalizeDirectoryGroupBy(groupBy) !== 'all'
}

export function triggerTitleVariables(
  kind: ScheduleSourceKind,
  groupBy: ScheduleDirectoryGroupBy = 'top-subdirectory',
): readonly TriggerTitleVariable[] {
  return kind === 'directory' && directoryGroupProducesSub(groupBy)
    ? ['name', 'sub', 'time']
    : ['name', 'time']
}

/** 新任务标题的动态默认模板；内部保存使用双花括号。 */
export function defaultTriggerTitleTemplate(options: DefaultTriggerTitleOptions): string {
  const directorySub =
    options.kind === 'directory' && options.groupBy !== undefined
      ? (options.hasSub ?? directoryGroupProducesSub(options.groupBy))
      : false
  const parts = ['{{name}}']
  if (directorySub) parts.push('{{sub}}')
  if (options.resumeMode === 'fresh') parts.push('{{time}}')
  return parts.join(' - ')
}

export function triggerTitleTemplateToUi(template: string): string {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, '{$1}')
}

export function triggerTitleTemplateFromUi(template: string): string {
  return template
    .replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, name: string) => `\u0000${name}\u0000`)
    .replace(/\{\s*([^{}]+?)\s*\}/g, (_match, name: string) => `{{${name}}}`)
    .replace(/\u0000([^\u0000]+)\u0000/g, (_match, name: string) => `{{${name}}}`)
}

export function triggerTemplateVariables(
  kind: ScheduleSourceKind,
  collectorEnabled = false,
): readonly TriggerTemplateVariable[] {
  if (kind === 'directory') {
    return [...COMMON_TRIGGER_VARIABLES, ...DIRECTORY_TRIGGER_VARIABLES]
  }
  if (kind === 'webhook' || (kind === 'schedule' && collectorEnabled)) {
    return [...COMMON_TRIGGER_VARIABLES, ...EVENT_TRIGGER_VARIABLES]
  }
  return COMMON_TRIGGER_VARIABLES
}

/** 默认模板在界面里显示为空，由占位文字说明默认值。 */
export function triggerTaskTemplateToUi(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' || trimmed === DEFAULT_TRIGGER_TASK_TEMPLATE ? '' : value ?? ''
}

export function triggerTaskPlaceholderKey(
  kind: ScheduleSourceKind,
  collectorEnabled = false,
): WebTextId {
  if (kind === 'directory') return 'schedules.taskPlaceholderDirectory'
  if (kind === 'webhook' || (kind === 'schedule' && collectorEnabled)) {
    return 'schedules.taskPlaceholderEvent'
  }
  return 'schedules.taskPlaceholder'
}
