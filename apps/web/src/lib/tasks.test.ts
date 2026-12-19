import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Issue } from './api.ts'
import type { CommandRequest } from './command.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { createTaskCommands, type TaskCommands } from './tasks.ts'

const resultIssue = {
  id: 'issue-1',
  title: 'task',
  description: '',
  status: 'todo',
  assignee: null,
  labels: [],
  createdAt: 1,
  updatedAt: 1,
  source: null,
  lastSeenExecuteRunId: 'run-1',
  confirmedExecuteRunId: 'run-1',
  confirmedAt: 1,
} as Issue

function setup(options: { writeError?: Error; refresh?: RemoteLoadResult } = {}) {
  const calls: string[] = []
  const refreshes: string[] = []
  const request = (async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`)
    if (options.writeError) throw options.writeError
    if (path.includes('/result/')) return { issue: resultIssue }
    return {}
  }) as CommandRequest
  const load = (name: string) => async (): Promise<RemoteLoadResult> => {
    refreshes.push(name)
    return options.refresh ?? { ok: true }
  }
  const commands = createTaskCommands({
    request,
    loadIssues: load('issues'),
    loadRuns: load('runs'),
    loadWorkbench: load('workbench'),
    newRunId: () => 'r1',
  })
  return { commands, calls, refreshes }
}

describe('task commands own writes and dependent lists', () => {
  test('cancelling a run refreshes the run list', async () => {
    const { commands, calls, refreshes } = setup()
    const result = await commands.cancelRun('run-1')

    assert.equal(result.ok, true)
    assert.deepEqual(calls, ['POST /api/runs/run-1/cancel'])
    assert.deepEqual(refreshes, ['runs', 'workbench'])
  })

  test('abandon and reopen refresh both issues and the runs cancelled alongside them', async () => {
    const { commands, calls, refreshes } = setup()

    assert.equal((await commands.setAbandoned('issue-1', true)).ok, true)
    assert.equal((await commands.setAbandoned('issue-1', false)).ok, true)
    assert.deepEqual(calls, [
      'POST /api/issues/issue-1/abandon',
      'POST /api/issues/issue-1/reopen',
    ])
    assert.deepEqual(refreshes, [
      'issues',
      'runs',
      'workbench',
      'issues',
      'runs',
      'workbench',
    ])
  })

  test('follow-up keeps the previous run as the resume source and returns the created id', async () => {
    const { commands, calls, refreshes } = setup()
    const result = await commands.followUp({
      issueId: 'issue-1',
      agent: { id: 'a1', name: 'writer', instructions: 'write' },
      prompt: 'revise it',
      resumeFromRunId: 'run-old',
    })

    assert.deepEqual(result, { ok: true, value: { runId: 'r1' }, warning: null })
    assert.deepEqual(calls, ['POST /api/issues/issue-1/runs'])
    assert.deepEqual(refreshes, ['issues', 'runs', 'workbench'])
  })

  test('viewed and confirm POST their run id and refresh issues plus workbench', async () => {
    const { commands, calls, refreshes } = setup()

    const viewed = await commands.markResultViewed('issue-1', 'run-1')
    const confirmed = await commands.confirmResult('issue-1', 'run-1')

    assert.deepEqual(viewed, { ok: true, value: resultIssue, warning: null })
    assert.deepEqual(confirmed, { ok: true, value: resultIssue, warning: null })
    assert.deepEqual(calls, [
      'POST /api/issues/issue-1/result/viewed',
      'POST /api/issues/issue-1/result/confirm',
    ])
    assert.deepEqual(refreshes, [
      'issues',
      'workbench',
      'issues',
      'workbench',
    ])
  })

  test('a refresh failure keeps a successful write successful and names the stale list', async () => {
    const { commands } = setup({ refresh: { ok: false, error: 'offline' } })
    const result = await commands.cancelRun('run-1')

    assert.equal(result.ok, true)
    assert.equal(result.ok ? result.warning : null, 'runs: offline; workbench: offline')
  })

  test('a failed write does not refresh a list as if it changed', async () => {
    const { commands, refreshes } = setup({ writeError: new Error('busy') })
    const result = await commands.cancelRun('run-1')

    assert.deepEqual(result, { ok: false, error: 'busy' })
    assert.deepEqual(refreshes, [])
  })

  test('a failed result write does not refresh anything', async () => {
    const { commands, refreshes } = setup({ writeError: new Error('not current') })
    const result = await commands.confirmResult('issue-1', 'run-1')

    assert.deepEqual(result, { ok: false, error: 'not current' })
    assert.deepEqual(refreshes, [])
  })
})
