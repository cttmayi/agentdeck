import assert from 'node:assert/strict'
import { get } from 'svelte/store'
import { describe, test } from 'node:test'
import type { Workflow, WorkflowRun } from './api.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { createWorkflows, type WorkflowRequest } from './workflows.ts'

const workflow: Workflow = {
  id: 'w1',
  name: 'flow',
  code: 'return 1',
  source: 'manual',
  templateKey: null,
  inlineAgents: [],
  createdAt: 1,
  updatedAt: 1,
}

const run: WorkflowRun = {
  id: 'r1',
  issueId: 'i1',
  workflowId: 'w1',
  workDir: null,
  status: 'queued',
  steps: [],
  error: null,
  createdAt: 1,
  updatedAt: 1,
}

function setup(options: {
  runError?: Error
  refresh?: RemoteLoadResult
  saveError?: Error
} = {}) {
  const calls: string[] = []
  const dependents: string[] = []
  const request = (async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${path}`)
    if (options.saveError && method === 'PUT') throw options.saveError
    if (options.runError && path.endsWith('/run')) throw options.runError
    if (path === '/api/workflows') return { items: [workflow], workflow }
    if (path === '/api/workflow-runs') return { items: [run] }
    if (path.endsWith('/run')) return { run }
    return { workflow }
  }) as WorkflowRequest
  const workflows = createWorkflows({
    request,
    loadIssues: async () => {
      dependents.push('issues')
      return options.refresh ?? { ok: true }
    },
  })
  return { workflows, calls, dependents }
}

describe('workflow commands own refresh', () => {
  test('save refreshes parsed workflow fields before reporting success', async () => {
    const { workflows, calls } = setup()
    const result = await workflows.save({
      kind: 'update',
      id: 'w1',
      name: 'flow',
      code: 'return 1',
      input: null,
    })

    assert.equal(result.ok, true)
    assert.deepEqual(calls, ['PUT /api/workflows/w1', 'GET /api/workflows'])
    assert.deepEqual(get(workflows.state).data, [workflow])
  })

  test('starting a run refreshes workflow runs and issues', async () => {
    const { workflows, calls, dependents } = setup()
    const result = await workflows.start({ workflowId: 'w1', prompt: '', workDir: null })

    assert.equal(result.ok, true)
    assert.equal(result.ok && result.run.id, 'r1')
    assert.deepEqual(calls, ['POST /api/workflows/w1/run', 'GET /api/workflow-runs'])
    assert.deepEqual(dependents, ['issues'])
  })

  test('controlling a run refreshes workflow runs and issues', async () => {
    const { workflows, calls, dependents } = setup()
    const result = await workflows.controlRun('r1', 'pause')

    assert.equal(result.ok, true)
    assert.deepEqual(calls, ['POST /api/workflow-runs/r1/pause', 'GET /api/workflow-runs'])
    assert.deepEqual(dependents, ['issues'])
  })

  test('a failed definition save is distinct from a failed run', async () => {
    const { workflows } = setup({ saveError: new Error('bad code') })
    const result = await workflows.start({
      workflowId: 'w1',
      prompt: '',
      workDir: null,
      definition: { name: 'flow', code: 'bad', input: null },
    })

    assert.deepEqual(result, { ok: false, stage: 'save', error: 'bad code' })
  })

  test('save success then run failure keeps the failure at the run stage', async () => {
    const { workflows, calls } = setup({ runError: new Error('queue down') })
    const result = await workflows.start({
      workflowId: 'w1',
      prompt: '',
      workDir: null,
      definition: { name: 'flow', code: 'return 2', input: null },
    })

    assert.deepEqual(result, { ok: false, stage: 'run', error: 'queue down' })
    assert.deepEqual(calls, [
      'PUT /api/workflows/w1',
      'GET /api/workflows',
      'POST /api/workflows/w1/run',
    ])
  })
})
