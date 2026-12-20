import assert from 'node:assert/strict'
import { get } from 'svelte/store'
import { describe, test } from 'node:test'
import type { ScheduleCreateInput, ScheduleView } from './api.ts'
import { createSchedules, type ScheduleRequest } from './schedules.ts'
import type { RemoteLoadResult } from './remote-resource.ts'

const input: ScheduleCreateInput = {
  name: 'daily',
  cron: '0 9 * * *',
  executorType: 'agent',
  executorId: 'a1',
  taskText: 'run',
  continueTaskText: null,
  workDir: null,
  workDirMode: 'auto',
  resumeMode: 'fresh',
}

const saved: ScheduleView = {
  id: 's1',
  workspaceId: 'w1',
  enabled: true,
  sourceKind: 'schedule',
  source: { kind: 'schedule', cron: '0 9 * * *', collector: null },
  humanCron: '每天 09:00',
  nextRunAt: 1,
  createdAt: 1,
  updatedAt: 1,
  triggerCount: 0,
  lastRunId: null,
  lastTriggerAt: null,
  correlationKey: 'schedule',
  whenBusy: 'skip',
  titleTemplate: null,
  webhookUrl: null,
  records: [],
  continueTaskText: null,
  ...input,
  workDirMode: input.workDirMode ?? 'auto',
}

function setup(
  options: {
    triggerError?: Error
    refresh?: RemoteLoadResult
    allocateError?: Error
    allocatedPath?: string
  } = {},
) {
  const calls: string[] = []
  const dependents: string[] = []
  const request = (async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${path}`)
    if (method === 'POST' && path.endsWith('/trigger')) {
      if (options.triggerError) throw options.triggerError
      return { ok: true }
    }
    if (method === 'POST' && path === '/api/workdirs/allocate') {
      if (options.allocateError) throw options.allocateError
      return { path: options.allocatedPath ?? '/work/issue-1' }
    }
    if (method === 'GET' && path === '/api/triggers') return { items: [saved] }
    return saved
  }) as ScheduleRequest
  const load = (name: string) => async (): Promise<RemoteLoadResult> => {
    dependents.push(name)
    return options.refresh ?? { ok: true }
  }
  const schedules = createSchedules({
    request,
    loadIssues: load('issues'),
    loadRuns: load('runs'),
    loadWorkbench: load('workbench'),
  })
  return { schedules, calls, dependents }
}

describe('schedule commands own refresh', () => {
  test('create and trigger refresh schedules, issues, runs and the workbench', async () => {
    const { schedules, calls, dependents } = setup()
    const result = await schedules.save({ kind: 'create', input, trigger: true })

    assert.equal(result.ok, true)
    assert.equal(result.ok && result.value.schedule.id, 's1')
    assert.deepEqual(calls, ['POST /api/triggers', 'POST /api/triggers/s1/trigger', 'GET /api/triggers'])
    assert.deepEqual(dependents, ['issues', 'runs', 'workbench'])
    assert.deepEqual(get(schedules.state).data, [saved])
  })

  test('a failed trigger does not turn a saved schedule into a failed save', async () => {
    const { schedules, dependents } = setup({ triggerError: new Error('trigger offline') })
    const result = await schedules.save({ kind: 'update', id: 's1', input, trigger: true })

    assert.equal(result.ok, true)
    assert.equal(result.ok && result.value.triggered, false)
    assert.match(result.ok ? (result.warning ?? '') : '', /trigger offline/)
    assert.deepEqual(dependents, [])
  })

  test('a refresh failure keeps a successful trigger successful and reports the stale list', async () => {
    const { schedules } = setup({ refresh: { ok: false, error: 'read offline' } })
    const result = await schedules.trigger('s1')

    assert.equal(result.ok, true)
    assert.equal(result.ok && result.value, undefined)
    assert.match(result.ok ? (result.warning ?? '') : '', /issues: read offline/)
    assert.match(result.ok ? (result.warning ?? '') : '', /runs: read offline/)
    assert.match(result.ok ? (result.warning ?? '') : '', /workbench: read offline/)
  })

  test('allocate work directory returns the created path', async () => {
    const { schedules, calls } = setup({ allocatedPath: '/work/issue-42' })
    const result = await schedules.allocateWorkDir()

    assert.deepEqual(result, { ok: true, value: '/work/issue-42', warning: null })
    assert.deepEqual(calls, ['POST /api/workdirs/allocate'])
  })

  test('allocate work directory reports daemon errors', async () => {
    const { schedules } = setup({ allocateError: new Error('disk full') })
    const result = await schedules.allocateWorkDir()

    assert.equal(result.ok, false)
    assert.match(result.ok ? '' : result.error, /disk full/)
  })
})
