import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceId } from '@agentdeck/protocol'
import { removeSchedule, saveSchedule, type Schedule } from './schedules.ts'

export const DEV_DEFAULT_DIRECTORY_TRIGGER_ID = 'dev-default-directory-trigger'
export const DEV_DEFAULT_DIRECTORY_TRIGGER_NAME = '开发版目录测试触发器'
export const DEV_DEFAULT_WEBHOOK_TRIGGER_ID = 'dev-default-webhook-trigger'
export const DEV_DEFAULT_WEBHOOK_TRIGGER_NAME = '开发版 Webhook 测试触发器'
export const DEV_DEFAULT_DIRECTORY_TASK =
  '这是开发版默认目录测试触发器。\n\n本次稳定文件：\n{{files}}\n\n请只回复“目录触发器执行成功”，不要修改任何文件。'
export const DEV_DEFAULT_WEBHOOK_TASK =
  '这是开发版默认 Webhook 测试触发器。\n\n事件类型：{{eventType}}\n事件 ID：{{eventId}}\n\n请只回复“Webhook 触发器执行成功”，不要修改任何文件。'

const LEGACY_DEFAULT_TRIGGER_ID = 'dev-default-test-trigger'
const LEGACY_DEFAULT_TRIGGER_NAME = '开发版测试触发器'
const LEGACY_DEFAULT_TRIGGER_TASK =
  '这是开发版默认测试触发器。\n\n请只回复“触发器执行成功”，不要修改任何文件。'

export function devDefaultDirectoryRoot(dataDir: string): string {
  return join(dataDir, 'dev-trigger-fixtures', 'directory')
}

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

function baseTrigger(input: {
  id: string
  name: string
  workspaceId: WorkspaceId
  executorId: string
  now: number
}): Omit<Schedule, 'source' | 'correlationKey' | 'whenBusy' | 'taskText' | 'workDirMode'> {
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    name: input.name,
    enabled: true,
    cron: '',
    titleTemplate: null,
    executorType: 'agent',
    executorId: input.executorId,
    continueTaskText: null,
    workDir: null,
    resumeMode: 'fresh',
    createdAt: input.now,
    updatedAt: input.now,
    triggerCount: 0,
    lastRunId: null,
    lastTriggerAt: null,
    records: [],
  }
}

export function buildDevDefaultDirectoryTrigger(input: {
  dataDir: string
  workspaceId: WorkspaceId
  executorId: string
  now: number
}): Schedule {
  return {
    ...baseTrigger({
      id: DEV_DEFAULT_DIRECTORY_TRIGGER_ID,
      name: DEV_DEFAULT_DIRECTORY_TRIGGER_NAME,
      workspaceId: input.workspaceId,
      executorId: input.executorId,
      now: input.now,
    }),
    source: {
      kind: 'directory',
      root: devDefaultDirectoryRoot(input.dataDir),
      include: [],
      actions: ['added', 'changed', 'removed'],
      groupBy: 'top-subdirectory',
      settleMs: 30_000,
    },
    correlationKey: '{{relativeDirectory}}',
    whenBusy: 'queue',
    taskText: DEV_DEFAULT_DIRECTORY_TASK,
    workDirMode: 'trigger-directory',
  }
}

export function buildDevDefaultWebhookTrigger(input: {
  workspaceId: WorkspaceId
  executorId: string
  now: number
}): Schedule {
  return {
    ...baseTrigger({
      id: DEV_DEFAULT_WEBHOOK_TRIGGER_ID,
      name: DEV_DEFAULT_WEBHOOK_TRIGGER_NAME,
      workspaceId: input.workspaceId,
      executorId: input.executorId,
      now: input.now,
    }),
    source: {
      kind: 'webhook',
      eventHeader: 'x-event-type',
      deliveryHeader: 'x-delivery-id',
      signatureHeader: 'x-hub-signature-256',
      secretEnv: null,
    },
    correlationKey: 'webhook',
    whenBusy: 'queue',
    taskText: DEV_DEFAULT_WEBHOOK_TASK,
    workDirMode: 'auto',
  }
}

export interface EnsureDevDefaultTriggersResult {
  installed: Schedule[]
  removedIds: string[]
}

export async function ensureDevDefaultTriggers(input: {
  profile: string | undefined
  dataDir: string
  existing: readonly Schedule[]
  workspaceId: WorkspaceId
  executorId: string
  now?: number
}): Promise<EnsureDevDefaultTriggersResult> {
  if (input.profile !== 'dev') return { installed: [], removedIds: [] }

  const installed: Schedule[] = []
  const removedIds: string[] = []
  const existing = new Map(input.existing.map((schedule) => [schedule.id, schedule]))
  const now = input.now ?? Date.now()

  const legacy = existing.get(LEGACY_DEFAULT_TRIGGER_ID)
  if (legacy !== undefined && legacyUntouchedTrigger(legacy)) {
    await removeSchedule(input.dataDir, legacy.id)
    removedIds.push(legacy.id)
  }

  if (!existing.has(DEV_DEFAULT_DIRECTORY_TRIGGER_ID)) {
    await mkdir(devDefaultDirectoryRoot(input.dataDir), { recursive: true })
    const schedule = buildDevDefaultDirectoryTrigger({
      dataDir: input.dataDir,
      workspaceId: input.workspaceId,
      executorId: input.executorId,
      now,
    })
    await saveSchedule(input.dataDir, schedule)
    installed.push(schedule)
  }

  if (!existing.has(DEV_DEFAULT_WEBHOOK_TRIGGER_ID)) {
    const schedule = buildDevDefaultWebhookTrigger({
      workspaceId: input.workspaceId,
      executorId: input.executorId,
      now,
    })
    await saveSchedule(input.dataDir, schedule)
    installed.push(schedule)
  }

  return { installed, removedIds }
}
