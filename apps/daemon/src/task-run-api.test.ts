import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

class CompletingBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(_options: ExecOptions): Promise<AgentSession> {
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '完成。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed' as const,
        output: '完成。',
        error: null,
        durationMs: 1,
        sessionId: 'fake-task-run-session',
        usage: null,
        exitCode: 0,
      }),
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

async function withDaemon<T>(fn: (url: string) => Promise<T>): Promise<T> {
  const dataDir = await makeTempDir('task-run-api')
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend: new CompletingBackend(),
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    return await fn(daemon.url)
  } finally {
    await daemon.close()
    await cleanup(dataDir)
  }
}

interface ListedRun {
  runId: string
  kind: string
  status: string
  trigger?: string
  inputText?: string
  subject: { type: string; id: string }
  startedAt?: number | null
  finishedAt: number | null
  failureReason: string | null
  failureMessage?: string | null
}

async function requestJson(
  url: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${url}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

async function createIssue(url: string): Promise<string> {
  const res = await requestJson(url, '/api/issues', { title: '任务时间线测试' })
  assert.equal(res.status, 201)
  return String(res.json['id'])
}

async function runById(url: string, runId: string): Promise<ListedRun | undefined> {
  const res = await requestJson(url, '/api/runs')
  assert.equal(res.status, 200)
  return (res.json['runs'] as ListedRun[]).find((run) => run.runId === runId)
}

async function waitForCompletedRun(url: string, runId: string): Promise<ListedRun> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const run = await runById(url, runId)
    if (run?.status === 'completed') return run
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`run ${runId} did not complete in time`)
}

function runBody(issueId: string, prompt: string): Record<string, unknown> {
  return {
    kind: 'execute',
    agentRef: { id: 'agent-1', name: '执行者', instructions: '' },
    subject: { type: 'issue', id: issueId },
    prompt,
    limits: { maxTurns: null, timeoutMs: null },
  }
}

describe('task run API', () => {
  test('task endpoint owns issue, kind, source, and input snapshot', async () => {
    await withDaemon(async (url) => {
      const issueId = await createIssue(url)
      const runId = `run-${Date.now()}-assignment`
      const res = await requestJson(url, `/api/issues/${issueId}/runs`, {
        ...runBody(issueId, '真正的任务输入'),
        runId,
        kind: 'review',
        subject: { type: 'issue', id: 'another-issue' },
        taskId: 'forged-shared-lock',
        trigger: 'chat',
        inputText: '伪造的输入',
      })
      assert.equal(res.status, 202)

      const run = await waitForCompletedRun(url, runId)
      assert.equal(run.kind, 'execute')
      assert.equal(run.subject.type, 'issue')
      assert.equal(run.subject.id, issueId)
      assert.equal(run.trigger, 'assignment')
      assert.equal(run.inputText, '真正的任务输入')
      assert.equal(typeof run.startedAt, 'number')
      assert.equal(typeof run.finishedAt, 'number')
      assert.equal(run.failureReason, null)
      assert.equal(run.failureMessage, null)
    })
  })

  test('task endpoint rejects non-object JSON with 400 instead of 500', async () => {
    await withDaemon(async (url) => {
      const issueId = await createIssue(url)
      const res = await fetch(`${url}/api/issues/${issueId}/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'null',
      })
      assert.equal(res.status, 400)
    })
  })

  test('generic run endpoint records API as the source and cannot self-report another one', async () => {
    await withDaemon(async (url) => {
      const issueId = await createIssue(url)
      const runId = `run-${Date.now()}-api`
      const res = await requestJson(url, '/api/runs', {
        ...runBody(issueId, '通过 API 提交'),
        runId,
        trigger: 'schedule',
        inputText: '伪造的输入',
      })
      assert.equal(res.status, 202)

      const run = await waitForCompletedRun(url, runId)
      assert.equal(run.trigger, 'api')
      assert.equal(run.inputText, '通过 API 提交')
    })
  })
})
