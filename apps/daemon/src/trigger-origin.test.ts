import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FileStore } from '@agentdeck/store-file'
import { makeIssue, makeRun, wsId } from '@agentdeck/domain/testing'
import type { Schedule, TriggerSource } from './schedules.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { ensureTestWorkspace } from './testing/test-workspace.ts'
import { repairTriggerOrigins, triggerOriginOf } from './trigger-origin.ts'

const WS = wsId('ws-trigger-origin')

function trigger(input: {
  id: string
  name: string
  source: TriggerSource
  workspaceId?: Schedule['workspaceId']
  records?: Schedule['records']
}): Schedule {
  return {
    id: input.id,
    workspaceId: input.workspaceId ?? WS,
    name: input.name,
    enabled: true,
    cron: input.source.kind === 'schedule' ? input.source.cron : '',
    executorType: 'agent',
    executorId: 'agent-1',
    taskText: 'x',
    workDir: null,
    resumeMode: 'fresh',
    createdAt: 1,
    updatedAt: 1,
    triggerCount: 0,
    lastRunId: null,
    lastTriggerAt: null,
    records: input.records ?? [],
    source: input.source,
  }
}

async function withStore(fn: (store: FileStore) => Promise<void>): Promise<void> {
  const dir = await makeTempDir('trigger-origin')
  const store = await FileStore.open({ dataDir: dir, fsync: false })
  await ensureTestWorkspace(store, WS)
  try {
    await fn(store)
  } finally {
    await store.close()
    await cleanup(dir)
  }
}

describe('trigger-origin', () => {
  test('三种触发源各自映射到正确的 issue 来源与 run trigger', () => {
    assert.deepEqual(
      triggerOriginOf(trigger({
        id: 'trig-schedule',
        name: '每日巡检',
        source: { kind: 'schedule', cron: '0 9 * * *', collector: null },
      })),
      {
        issueSource: { kind: 'schedule', scheduleId: 'trig-schedule', scheduleName: '每日巡检' },
        runTrigger: 'schedule',
      },
    )
    assert.deepEqual(
      triggerOriginOf(trigger({
        id: 'trig-directory',
        name: '收件目录',
        source: {
          kind: 'directory',
          root: '/tmp/inbox',
          include: [],
          actions: ['added'],
          groupBy: 'all',
          settleMs: 0,
        },
      })),
      {
        issueSource: { kind: 'directory', triggerId: 'trig-directory', triggerName: '收件目录' },
        runTrigger: 'directory',
      },
    )
    assert.deepEqual(
      triggerOriginOf(trigger({
        id: 'trig-webhook',
        name: '客户端接入',
        source: {
          kind: 'webhook',
          eventHeader: 'x-event-type',
          deliveryHeader: 'x-delivery-id',
          signatureHeader: 'x-hub-signature-256',
          secretEnv: null,
        },
      })),
      {
        issueSource: { kind: 'webhook', triggerId: 'trig-webhook', triggerName: '客户端接入' },
        runTrigger: 'webhook',
      },
    )
  })

  test('修复旧版错写成定时的任务与 run；人工继续执行和真实定时来源不动，且幂等', async () => {
    await withStore(async (store) => {
      const dirIssue = makeIssue({
        id: 'issue-dir',
        workspaceId: WS,
        source: { kind: 'schedule', scheduleId: 'trig-dir', scheduleName: '旧目录名' },
      })
      const hookIssue = makeIssue({
        id: 'issue-hook',
        workspaceId: WS,
        source: { kind: 'schedule', scheduleId: 'trig-hook', scheduleName: '旧 Webhook 名' },
      })
      const scheduleIssue = makeIssue({
        id: 'issue-sched',
        workspaceId: WS,
        source: { kind: 'schedule', scheduleId: 'trig-sched', scheduleName: '每日巡检' },
      })
      const manualIssue = makeIssue({ id: 'issue-manual', workspaceId: WS, source: null })
      for (const issue of [dirIssue, hookIssue, scheduleIssue, manualIssue]) {
        await store.insertIssue(issue)
      }

      const dirRun = makeRun({
        id: 'run-dir',
        workspaceId: WS,
        agentId: 'agent-1',
        subject: { type: 'issue', id: dirIssue.id },
        trigger: 'schedule',
      })
      const manualRun = makeRun({
        id: 'run-manual',
        workspaceId: WS,
        agentId: 'agent-1',
        subject: { type: 'issue', id: dirIssue.id },
        trigger: 'assignment',
      })
      await store.insertRun(dirRun)
      await store.insertRun(manualRun)

      const dirTrigger = trigger({
        id: 'trig-dir',
        name: '收件目录（已改名）',
        source: {
          kind: 'directory',
          root: '/tmp/inbox',
          include: [],
          actions: ['added'],
          groupBy: 'all',
          settleMs: 0,
        },
        records: [{
          triggeredAt: 10,
          runId: dirRun.id,
          issueId: dirIssue.id,
          status: 'triggered',
          note: null,
        }],
      })
      const hookTrigger = trigger({
        id: 'trig-hook',
        name: '客户端接入（已改名）',
        source: {
          kind: 'webhook',
          eventHeader: 'x-event-type',
          deliveryHeader: 'x-delivery-id',
          signatureHeader: 'x-hub-signature-256',
          secretEnv: null,
        },
      })
      const scheduleTrigger = trigger({
        id: 'trig-sched',
        name: '每日巡检（已改名）',
        source: { kind: 'schedule', cron: '0 9 * * *', collector: null },
      })

      assert.deepEqual(
        await repairTriggerOrigins(store, WS, [dirTrigger, hookTrigger, scheduleTrigger]),
        { issues: 2, runs: 1 },
      )
      assert.deepEqual((await store.getIssue(dirIssue.id))?.source, {
        kind: 'directory',
        triggerId: 'trig-dir',
        triggerName: '旧目录名',
      })
      assert.deepEqual((await store.getIssue(hookIssue.id))?.source, {
        kind: 'webhook',
        triggerId: 'trig-hook',
        triggerName: '旧 Webhook 名',
      })
      assert.deepEqual((await store.getIssue(scheduleIssue.id))?.source, scheduleIssue.source)
      assert.equal((await store.getIssue(manualIssue.id))?.source, null)
      assert.equal((await store.getRun(dirRun.id))?.trigger, 'directory')
      assert.equal((await store.getRun(manualRun.id))?.trigger, 'assignment')

      assert.deepEqual(
        await repairTriggerOrigins(store, WS, [dirTrigger, hookTrigger, scheduleTrigger]),
        { issues: 0, runs: 0 },
      )
    })
  })

  test('对账只使用当前工作区的触发器', async () => {
    await withStore(async (store) => {
      const issue = makeIssue({
        id: 'issue-local',
        workspaceId: WS,
        source: { kind: 'schedule', scheduleId: 'shared-trigger-id', scheduleName: '本地定时' },
      })
      const run = makeRun({
        id: 'run-local',
        workspaceId: WS,
        agentId: 'agent-1',
        subject: { type: 'issue', id: issue.id },
        trigger: 'schedule',
      })
      await store.insertIssue(issue)
      await store.insertRun(run)

      const foreignTrigger = trigger({
        id: 'shared-trigger-id',
        workspaceId: wsId('ws-other'),
        name: '别的工作区的目录触发器',
        source: {
          kind: 'directory',
          root: '/tmp/other-workspace',
          include: [],
          actions: ['added'],
          groupBy: 'all',
          settleMs: 0,
        },
        records: [{
          triggeredAt: 10,
          runId: run.id,
          issueId: issue.id,
          status: 'triggered',
          note: null,
        }],
      })

      assert.deepEqual(await repairTriggerOrigins(store, WS, [foreignTrigger]), {
        issues: 0,
        runs: 0,
      })
      assert.deepEqual((await store.getIssue(issue.id))?.source, issue.source)
      assert.equal((await store.getRun(run.id))?.trigger, 'schedule')
    })
  })
})
