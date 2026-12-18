import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { CommandRequest } from './command.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { createTaskCommands, type TaskCommands } from './tasks.ts'

function setup(options: { writeError?: Error; refresh?: RemoteLoadResult } = {}) {
  const calls: string[] = []
  const refreshes: string[] = []
  const request = (async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`)
    if (options.writeError) throw options.writeError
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
    assert.deepEqual(refreshes, ['runs'])
  })

  test('abandon and reopen refresh both issues and the runs cancelled alongside them', async () => {
    const { commands, calls, refreshes } = setup()

    assert.equal((await commands.setAbandoned('issue-1', true)).ok, true)
    assert.equal((await commands.setAbandoned('issue-1', false)).ok, true)
    assert.deepEqual(calls, [
      'POST /api/issues/issue-1/abandon',
      'POST /api/issues/issue-1/reopen',
    ])
    assert.deepEqual(refreshes, ['issues', 'runs', 'issues', 'runs'])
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
    assert.deepEqual(refreshes, ['issues', 'runs'])
  })

  test('a refresh failure keeps a successful write successful and names the stale list', async () => {
    const { commands } = setup({ refresh: { ok: false, error: 'offline' } })
    const result = await commands.cancelRun('run-1')

    assert.equal(result.ok, true)
    assert.equal(result.ok ? result.warning : null, 'runs: offline')
  })

  test('a failed write does not refresh a list as if it changed', async () => {
    const { commands, refreshes } = setup({ writeError: new Error('busy') })
    const result = await commands.cancelRun('run-1')

    assert.deepEqual(result, { ok: false, error: 'busy' })
    assert.deepEqual(refreshes, [])
  })
})
