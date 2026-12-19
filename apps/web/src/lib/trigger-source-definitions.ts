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
