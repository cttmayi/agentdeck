import type { WebTextId } from '@agentdeck/i18n'
import type {
  ScheduleBusyPolicy,
  ScheduleResumeMode,
  ScheduleSourceKind,
} from './api.ts'

export interface TriggerSourceUiDefinition {
  kind: ScheduleSourceKind
  labelKey: WebTextId
  usesCron: boolean
  defaults: {
    correlationKey: string
    whenBusy: ScheduleBusyPolicy
    resumeMode: ScheduleResumeMode
  }
}

export const TRIGGER_SOURCE_DEFINITIONS: readonly TriggerSourceUiDefinition[] = [
  {
    kind: 'schedule',
    labelKey: 'schedules.sourceSchedule',
    usesCron: true,
    defaults: { correlationKey: 'schedule', whenBusy: 'skip', resumeMode: 'fresh' },
  },
  {
    kind: 'directory',
    labelKey: 'schedules.sourceDirectory',
    usesCron: false,
    defaults: { correlationKey: '{{relativeDirectory}}', whenBusy: 'queue', resumeMode: 'resume' },
  },
  {
    kind: 'webhook',
    labelKey: 'schedules.sourceWebhook',
    usesCron: false,
    defaults: { correlationKey: '{{event.deliveryId}}', whenBusy: 'queue', resumeMode: 'resume' },
  },
  {
    kind: 'script',
    labelKey: 'schedules.sourceScript',
    usesCron: true,
    defaults: { correlationKey: '{{correlationKey}}', whenBusy: 'queue', resumeMode: 'resume' },
  },
]

const DEFINITIONS_BY_KIND = new Map(
  TRIGGER_SOURCE_DEFINITIONS.map((definition) => [definition.kind, definition]),
)

export function triggerSourceDefinition(kind: ScheduleSourceKind): TriggerSourceUiDefinition {
  return DEFINITIONS_BY_KIND.get(kind) ?? TRIGGER_SOURCE_DEFINITIONS[0]!
}
