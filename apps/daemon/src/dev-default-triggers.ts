import type { Schedule } from './schedules.ts'

const LEGACY_DEFAULT_TRIGGER_ID = 'dev-default-test-trigger'
const LEGACY_DEFAULT_TRIGGER_NAME = '开发版测试触发器'
const LEGACY_DEFAULT_TRIGGER_TASK =
  '这是开发版默认测试触发器。\n\n请只回复“触发器执行成功”，不要修改任何文件。'
const PREVIOUS_SERVICE_DEFAULT_TRIGGER_IDS = new Set([
  'dev-default-directory-trigger',
  'dev-default-webhook-trigger',
])

function legacyUntouchedTrigger(schedule: Schedule): boolean {
  return (
    schedule.id === LEGACY_DEFAULT_TRIGGER_ID &&
    schedule.name === LEGACY_DEFAULT_TRIGGER_NAME &&
    schedule.enabled === false &&
    schedule.cron === '0 9 * * *' &&
    schedule.source?.kind === 'schedule' &&
    schedule.source.cron === '0 9 * * *' &&
    schedule.source.collector === null &&
    schedule.taskText === LEGACY_DEFAULT_TRIGGER_TASK &&
    schedule.titleTemplate === null &&
    schedule.workDirMode === 'auto'
  )
}

export function legacyDevDefaultTriggerIds(existing: readonly Schedule[]): string[] {
  return existing
    .filter((schedule) =>
      PREVIOUS_SERVICE_DEFAULT_TRIGGER_IDS.has(schedule.id) || legacyUntouchedTrigger(schedule),
    )
    .map((schedule) => schedule.id)
}
