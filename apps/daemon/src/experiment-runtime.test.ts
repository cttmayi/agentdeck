import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  ExperimentInputError,
  parseExperimentAgentRun,
  parseExperimentFlow,
  parseExperimentRecordCreate,
  parseExperimentRecordFinish,
} from './experiment-runtime-model.ts'
import { ExperimentStore } from './experiment-runtime-store.ts'
import { ExperimentRuntime } from './experiment-runtime.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

test('flow and runtime requests reject fields the platform owns', () => {
  assert.throws(
    () => parseExperimentFlow({ command: ['node'], configSchema: {} }),
    (error: unknown) => error instanceof ExperimentInputError && error.code === 'unknown_field',
  )
  assert.throws(
    () => parseExperimentRecordCreate({ kind: '验证', title: '第一轮', flowVersion: 2 }),
    (error: unknown) => error instanceof ExperimentInputError && error.code === 'unknown_field',
  )
  const workDir = join(process.cwd(), '.cache', 'experiment-test-work')
  assert.throws(
    () => parseExperimentRecordFinish({ id: 'platform-id' }, workDir),
    (error: unknown) => error instanceof ExperimentInputError && error.code === 'unknown_field',
  )
})

test('record outputs stay inside the experiment work directory', () => {
  const workDir = join(process.cwd(), '.cache', 'experiment-test-work')
  assert.deepEqual(
    parseExperimentRecordFinish({
      outcome: { label: '通过', tone: 'positive' },
      outputs: [{ path: 'reports/validation-1.html', label: '验证报告' }],
    }, workDir),
    {
      outcome: { label: '通过', tone: 'positive' },
      outputs: [{ path: 'reports/validation-1.html', label: '验证报告' }],
    },
  )
  const slash = String.fromCharCode(47)
  const absolute = slash + ['tmp', 'work', 'report.html'].join(slash)
  for (const path of ['../secret', 'reports/../secret', absolute, 'C:\\work\\report.html']) {
    assert.throws(
      () => parseExperimentRecordFinish({ outputs: [{ path }] }, workDir),
      (error: unknown) => error instanceof ExperimentInputError && error.code === 'invalid_path',
    )
  }
  assert.deepEqual(
    parseExperimentAgentRun({ agentId: 'a', task: '实现候选', cwd: 'candidates/a' }, workDir),
    { agentId: 'a', task: '实现候选', cwd: 'candidates/a' },
  )
})

test('record keys are idempotent across resumed executions and titles stay opaque', async () => {
  const root = await makeTempDir('experiment-store')
  const store = new ExperimentStore(join(root, 'data'))
  try {
    await store.init()
    const experiment = await store.createExperiment({
      title: '不被平台解释的实验',
      workDir: join(root, 'work'),
      now: 100,
    })
    await store.setFlow(experiment.id, {
      command: ['node', 'runner.mjs'],
      config: { dataset: 'v3' },
    }, 101)
    const first = await store.beginExecution({
      id: experiment.id,
      executionId: 'execution-1',
      tokenHash: hash('token-1'),
      now: 102,
    })
    assert.equal(first.resume, false)
    const created = await store.createRecord({
      authorization: { experimentId: experiment.id, executionId: 'execution-1' },
      key: 'validation:1',
      kind: '验证 #1',
      title: '开发集 v3 + 策略集 v1',
      summary: '',
      now: 103,
    })
    assert.equal(created.created, true)
    await store.finishRecord({
      authorization: { experimentId: experiment.id, executionId: 'execution-1' },
      recordId: created.record.id,
      outcome: { label: '通过', tone: 'positive' },
      outputs: [{ path: 'reports/validation-1.html' }],
      now: 104,
    })
    await store.finishExperiment({
      authorization: { experimentId: experiment.id, executionId: 'execution-1' },
      outcome: { label: '目标达到', tone: 'positive' },
      now: 105,
    })

    await store.setFlow(experiment.id, {
      command: ['node', 'runner.mjs'],
      config: { dataset: 'v4' },
    }, 106)
    const second = await store.beginExecution({
      id: experiment.id,
      executionId: 'execution-2',
      tokenHash: hash('token-2'),
      now: 107,
    })
    assert.equal(second.resume, true)
    const duplicate = await store.createRecord({
      authorization: { experimentId: experiment.id, executionId: 'execution-2' },
      key: 'validation:1',
      kind: '验证 #1',
      title: '恢复时重复提交',
      summary: '',
      now: 108,
    })
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.record.id, created.record.id)
    assert.equal(duplicate.record.flowVersion, 1)

    const reloaded = new ExperimentStore(join(root, 'data'))
    await reloaded.init()
    const view = reloaded.get(experiment.id)
    assert.equal(view?.flowVersions.length, 2)
    assert.equal(view?.executions.length, 2)
    assert.equal('tokenHash' in (view?.executions[0] ?? {}), false)
  } finally {
    await cleanup(root)
  }
})

test('the active execution alone can mutate its unfinished record', async () => {
  const root = await makeTempDir('experiment-lifecycle')
  const store = new ExperimentStore(join(root, 'data'))
  try {
    await store.init()
    const experiment = await store.createExperiment({
      title: '生命周期',
      workDir: join(root, 'work'),
      now: 200,
    })
    await store.setFlow(experiment.id, { command: ['node'] }, 201)
    await store.beginExecution({
      id: experiment.id,
      executionId: 'execution-1',
      tokenHash: hash('token-1'),
      now: 202,
    })
    const first = await store.createRecord({
      authorization: { experimentId: experiment.id, executionId: 'execution-1' },
      kind: '训练',
      title: '第一次训练',
      summary: '运行中',
      now: 203,
    })
    await assert.rejects(
      () => store.createRecord({
        authorization: { experimentId: experiment.id, executionId: 'execution-1' },
        kind: '训练',
        title: '并行写入第二条',
        summary: '',
        now: 204,
      }),
      (error: unknown) => error instanceof Error && error.message.includes('未结束的记录'),
    )
    await store.terminateExecution({
      id: experiment.id,
      executionId: 'execution-1',
      status: 'interrupted',
      failure: 'stopped_by_user',
      now: 205,
    })
    const current = store.get(experiment.id)
    assert.equal(current?.status, 'interrupted')
    assert.equal(current?.records[0]?.status, 'interrupted')
    assert.equal(current?.records[0]?.id, first.record.id)
    assert.equal(store.authorizeToken(hash('token-1')).kind, 'stale')
    await assert.rejects(
      () => store.updateRecord({
        authorization: { experimentId: experiment.id, executionId: 'execution-1' },
        recordId: first.record.id,
        summary: '结束后继续写',
        now: 206,
      }),
      (error: unknown) => error instanceof Error && error.message.includes('已经结束'),
    )
  } finally {
    await cleanup(root)
  }
})

test('ending an experiment with an open record leaves it interrupted, never completed', async () => {
  const root = await makeTempDir('experiment-finish')
  const store = new ExperimentStore(join(root, 'data'))
  try {
    await store.init()
    const experiment = await store.createExperiment({
      title: '正常结束',
      workDir: join(root, 'work'),
      now: 300,
    })
    await store.setFlow(experiment.id, { command: ['node'] }, 301)
    await store.beginExecution({
      id: experiment.id,
      executionId: 'execution-1',
      tokenHash: hash('token-1'),
      now: 302,
    })
    await store.createRecord({
      authorization: { experimentId: experiment.id, executionId: 'execution-1' },
      kind: '检查',
      title: '忘记收尾的记录',
      summary: '',
      now: 303,
    })
    const interrupted = await store.finishExperiment({
      authorization: { experimentId: experiment.id, executionId: 'execution-1' },
      outcome: { label: '目标达到', tone: 'positive' },
      now: 304,
    })
    const current = store.get(experiment.id)
    assert.equal(interrupted.length, 1)
    assert.equal(current?.status, 'completed')
    assert.equal(current?.executions[0]?.status, 'completed')
    assert.equal(current?.records[0]?.status, 'interrupted')
    assert.equal(current?.records[0]?.interruptionReason, 'experiment_finished')
  } finally {
    await cleanup(root)
  }
})

test('daemon restart turns a persisted running execution into an interruption', async () => {
  const root = await makeTempDir('experiment-reconcile')
  const store = new ExperimentStore(join(root, 'data'))
  try {
    await store.init()
    const experiment = await store.createExperiment({
      title: '重启对账',
      workDir: join(root, 'work'),
      now: 400,
    })
    await store.setFlow(experiment.id, { command: ['node'] }, 401)
    await store.beginExecution({
      id: experiment.id,
      executionId: 'execution-before-restart',
      tokenHash: hash('old-token'),
      now: 402,
    })
    await store.createRecord({
      authorization: { experimentId: experiment.id, executionId: 'execution-before-restart' },
      kind: '训练',
      title: '收到停止前的记录',
      summary: '进行中',
      now: 403,
    })
    const restartedStore = new ExperimentStore(join(root, 'data'))
    await restartedStore.init()
    const runtime = new ExperimentRuntime(restartedStore, {
      workRoot: join(root, 'work'),
      controlUrl: 'http://127.0.0.1:1',
    })
    await runtime.reconcileInterrupted()
    const reconciled = restartedStore.get(experiment.id)
    assert.equal(reconciled?.status, 'interrupted')
    assert.equal(reconciled?.executions[0]?.failure, 'daemon_restarted')
    assert.equal(reconciled?.records[0]?.status, 'interrupted')
  } finally {
    await cleanup(root)
  }
})

test('agent runs reuse the platform gateway and stay bound to the current execution token', async () => {
  const root = await makeTempDir('experiment-agent-run')
  const store = new ExperimentStore(join(root, 'data'))
  try {
    await store.init()
    const experiment = await store.createExperiment({
      title: '智能体候选',
      workDir: join(root, 'work'),
      now: 500,
    })
    await store.setFlow(experiment.id, { command: ['node'] }, 501)
    await store.beginExecution({
      id: experiment.id,
      executionId: 'execution-agent',
      tokenHash: hash('agent-token'),
      now: 502,
    })
    const runtime = new ExperimentRuntime(store, {
      workRoot: join(root, 'work'),
      controlUrl: 'http://127.0.0.1:1',
    })
    let startedWorkDir = ''
    const gateway = {
      async start(input: { workDir: string }) {
        startedWorkDir = input.workDir
        return { runId: 'run-1' }
      },
      async inspect() {
        return { state: 'completed' as const, output: '候选改进完成' }
      },
    }
    const created = await runtime.createAgentRun('agent-token', {
      agentId: 'agent-1',
      task: '实现候选 A',
      cwd: 'candidates/a',
    }, gateway)
    assert.equal(created.runId, 'run-1')
    assert.equal(startedWorkDir, join(experiment.workDir, 'candidates', 'a'))
    assert.deepEqual(await runtime.inspectAgentRun('agent-token', 'run-1', gateway), {
      state: 'completed',
      output: '候选改进完成',
    })
    await assert.rejects(
      () => runtime.inspectAgentRun('wrong-token', 'run-1', gateway),
      (error: unknown) => error instanceof Error && error.message.includes('令牌无效'),
    )
  } finally {
    await cleanup(root)
  }
})
