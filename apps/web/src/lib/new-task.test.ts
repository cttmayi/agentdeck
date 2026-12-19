import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Agent, Issue } from './api.ts'
import { createNewTaskCommand, type NewTaskRequest } from './new-task.ts'

const issue: Issue = {
  id: 'i1',
  title: 'task',
  description: '',
  status: 'open',
  assignee: null,
  labels: [],
  createdAt: 1,
  updatedAt: 1,
  source: null,
  lastSeenExecuteRunId: null,
  confirmedExecuteRunId: null,
  confirmedAt: null,
}

const agent: Agent = {
  id: 'a1',
  name: 'agent',
  instructions: 'do it',
  workDir: null,
  skillIds: [],
  model: null,
  runtimeKey: 'default',
  reviewStandard: null,
}

function setup(options: { createError?: Error; startError?: Error } = {}) {
  const calls: string[] = []
  const refreshes: string[] = []
  const request = (async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${path}`)
    if (path === '/api/issues' && options.createError) throw options.createError
    if (path === '/api/issues/i1/runs' && options.startError) throw options.startError
    if (path === '/api/issues') return issue
    return { ok: true }
  }) as NewTaskRequest
  const start = createNewTaskCommand({
    request,
    loadIssues: async () => {
      refreshes.push('issues')
      return { ok: true }
    },
    loadRuns: async () => {
      refreshes.push('runs')
      return { ok: true }
    },
    loadWorkbench: async () => {
      refreshes.push('workbench')
      return { ok: true }
    },
    newRunId: () => 'r1',
  })
  return { start, calls, refreshes }
}

const command = {
  title: 'task',
  description: '',
  prompt: 'task details',
  workDir: null,
  target: { kind: 'agent' as const, agent },
}

describe('new task command owns create and start', () => {
  test('create failure does not claim a task exists or refresh lists', async () => {
    const { start, calls, refreshes } = setup({ createError: new Error('validation') })
    const result = await start(command)

    assert.deepEqual(result, { ok: false, stage: 'create', error: 'validation' })
    assert.deepEqual(calls, ['POST /api/issues'])
    assert.deepEqual(refreshes, [])
  })

  test('a workflow task starts the workflow and refreshes both lists', async () => {
    const { start, calls, refreshes } = setup()
    const result = await start({
      ...command,
      target: { kind: 'workflow', workflowId: 'w1' },
    })

    assert.equal(result.ok, true)
    assert.deepEqual(calls, ['POST /api/issues', 'POST /api/issues/i1/run-workflow'])
    assert.deepEqual(refreshes, ['issues', 'runs', 'workbench'])
  })

  test('start failure returns the created issue and refreshes the task list', async () => {
    const { start, calls, refreshes } = setup({ startError: new Error('queue offline') })
    const result = await start(command)

    assert.deepEqual(result, {
      ok: false,
      stage: 'start',
      issue,
      error: 'queue offline',
      warning: null,
    })
    assert.deepEqual(calls, ['POST /api/issues', 'POST /api/issues/i1/runs'])
    assert.deepEqual(refreshes, ['issues', 'workbench'])
  })
})
