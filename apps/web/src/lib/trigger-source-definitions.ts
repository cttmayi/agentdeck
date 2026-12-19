import type { WebTextId } from '@agentdeck/i18n'
import type {
  ScheduleBusyPolicy,
  ScheduleResumeMode,
  ScheduleSourceKind,
} from './api.ts'

interface TriggerSourceDefaults {
  titleTemplate: string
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

export const TRIGGER_SOURCE_DEFINITIONS: readonly TriggerSourceUiDefinition[] = [
  {
    kind: 'schedule',
    labelKey: 'schedules.sourceSchedule',
    usesCron: true,
    defaults: { titleTemplate: '{{name}} - {{time}}', whenBusy: 'skip', resumeMode: 'fresh' },
  },
  {
    kind: 'directory',
    labelKey: 'schedules.sourceDirectory',
    usesCron: false,
    defaults: { titleTemplate: '{{name}} - {{time}}', whenBusy: 'queue', resumeMode: 'fresh' },
  },
  {
    kind: 'webhook',
    labelKey: 'schedules.sourceWebhook',
    usesCron: false,
    defaults: { titleTemplate: '{{name}} - {{time}}', whenBusy: 'queue', resumeMode: 'fresh' },
  },
]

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

export function triggerTemplateVariables(
  kind: ScheduleSourceKind,
): readonly TriggerTemplateVariable[] {
  return kind === 'directory'
    ? [...COMMON_TRIGGER_VARIABLES, ...DIRECTORY_TRIGGER_VARIABLES]
    : COMMON_TRIGGER_VARIABLES
}
