import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import type { Issue, Run, RunStatus, WorkspaceId } from '@agentdeck/protocol'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

class NullBackend implements AgentBackend {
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
        status: 'completed',
        output: '完成。',
        error: null,
        durationMs: 1,
        sessionId: 'fake-workbench-session',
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

function makeIssue(
  workspaceId: WorkspaceId,
  id: string,
  over: Partial<Issue> = {},
): Issue {
  return {
    id: id as Issue['id'],
    workspaceId,
    title: `任务 ${id}`,
    description: '',
    status: 'todo',
    priority: 'none',
    assignee: null,
    labels: [],
    createdAt: 1,
    updatedAt: 1,
    source: null,
    workDir: null,
    lastSeenExecuteRunId: null,
    confirmedExecuteRunId: null,
    confirmedAt: null,
    ...over,
  }
}

function makeRun(
  workspaceId: WorkspaceId,
  id: string,
  issueId: string,
  over: Partial<Run> = {},
): Run {
  return {
    id: id as Run['id'],
    workspaceId,
    kind: 'execute',
    status: 'completed',
    agentId: 'agent-1' as Run['agentId'],
    subject: { type: 'issue', id: issueId as Issue['id'] },
    trigger: 'assignment',
    derivedFrom: null,
    chainDepth: 0,
    skillRefs: [],
    workDir: '/tmp/work',
    waitReason: null,
    sessionId: null,
    attempt: 1,
    maxAttempts: 1,
    failureReason: null,
    usage: null,
    queuedAt: 100,
    dispatchedAt: 100,
    startedAt: 100,
    finishedAt: 200,
    ...over,
  }
}

async function withDaemon<T>(
  fn: (context: {
    url: string
    store: Awaited<ReturnType<typeof startDaemon>>['store']
    workspaceId: WorkspaceId
  }) => Promise<T>,
): Promise<T> {
  const dataDir = await makeTempDir('task-workbench-api')
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend: new NullBackend(),
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    const workspaceId = (await daemon.store.listWorkspaceIds())[0] as WorkspaceId
    return await fn({ url: daemon.url, store: daemon.store, workspaceId })
  } finally {
    await daemon.close()
    await cleanup(dataDir)
  }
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

async function postText(
  url: string,
  path: string,
  body: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

interface WorkbenchItem {
  issue: Issue
  latestExecuteRun: { runId: string; status: RunStatus; [key: string]: unknown } | null
  executeRunCount: number
  preview: string | null
}

describe('task workbench API', () => {
  test('identity advertises issue-workbench', async () => {
    await withDaemon(async ({ url }) => {
      const res = await requestJson(url, '/api/identity')
      assert.equal(res.status, 200)
      assert.ok((res.json['capabilities'] as string[]).includes('issue-workbench'))
    })
  })

  test('returns a complete, grouped-by-domain workbench snapshot with safe previews', async () => {
    await withDaemon(async ({ url, store, workspaceId }) => {
      await store.insertIssue(
        makeIssue(workspaceId, 'issue-running', {
          title: '两条执行，最新还在跑',
        }),
      )
      await store.insertIssue(
        makeIssue(workspaceId, 'issue-result', {
          title: '有结果摘要',
          status: 'done',
        }),
      )
      await store.insertIssue(
        makeIssue(workspaceId, 'issue-failed', {
          title: '失败预览',
          status: 'blocked',
        }),
      )
      await store.insertIssue(
        makeIssue(workspaceId, 'issue-empty', {
          title: '还没有执行',
        }),
      )
      await store.insertIssue(
        makeIssue(workspaceId, 'issue-workflow', {
          title: '编排任务',
          source: { kind: 'workflow', workflowId: 'wf1', workflowName: '日报' },
        }),
      )
      await store.insertIssue(
        makeIssue(workspaceId, 'issue-other-workspace' as Issue['id'], {
          workspaceId: 'ws_other' as WorkspaceId,
        }),
      )

      await store.insertRun(
        makeRun(workspaceId, 'run-r10', 'issue-running', {
          status: 'completed',
          queuedAt: 100,
          finishedAt: 150,
        }),
      )
      await store.insertRun(
        makeRun(workspaceId, 'run-r2', 'issue-running', {
          status: 'running',
          queuedAt: 100,
          finishedAt: null,
          startedAt: 120,
        }),
      )
      await store.insertRun(
        makeRun(workspaceId, 'run-result', 'issue-result', {
          status: 'completed',
          queuedAt: 200,
          finishedAt: 250,
        }),
      )
      await store.writeRunOutcome('run-result' as Run['id'], {
        finalText: '  第一行\n\n第二行   有结果  ',
        taskBlock: null,
        toolCount: 0,
        savedAt: 300,
      })
      await store.insertRun(
        makeRun(workspaceId, 'run-failed', 'issue-failed', {
          status: 'failed',
          queuedAt: 300,
          finishedAt: 350,
          failureReason: 'agent_error',
          failureMessage: `  失败原因\n${'很长的说明'.repeat(80)}  `,
        }),
      )
      await store.insertRun(
        makeRun(workspaceId, 'run-other', 'issue-other-workspace' as Issue['id'], {
          workspaceId: 'ws_other' as WorkspaceId,
        }),
      )
      await store.insertRun(
        makeRun(workspaceId, 'run-review', 'issue-empty', {
          kind: 'review',
          subject: { type: 'run', id: 'run-result' as Run['id'] },
        }),
      )

      const res = await requestJson(url, '/api/task-workbench')
      assert.equal(res.status, 200)
      const items = res.json['items'] as WorkbenchItem[]
      assert.equal(items.length, 5)

      const byId = new Map(items.map((item) => [item.issue.id, item]))
      const running = byId.get('issue-running' as Issue['id'])
      assert.equal(running?.executeRunCount, 2)
      assert.equal(running?.latestExecuteRun?.runId, 'run-r2')
      assert.equal(running?.latestExecuteRun?.status, 'running')
      assert.equal(running?.preview, null)

      const result = byId.get('issue-result' as Issue['id'])
      assert.equal(result?.executeRunCount, 1)
      assert.equal(result?.preview, '第一行 第二行 有结果')
      assert.equal(result?.latestExecuteRun?.workDir, '/tmp/work')

      const failed = byId.get('issue-failed' as Issue['id'])
      assert.ok(failed?.preview?.startsWith('失败原因 很长的说明'))
      assert.equal(failed?.preview?.length, 240)
      assert.ok(failed?.preview?.endsWith('…'))

      const empty = byId.get('issue-empty' as Issue['id'])
      assert.equal(empty?.latestExecuteRun, null)
      assert.equal(empty?.executeRunCount, 0)
      assert.equal(empty?.preview, null)

      const workflow = byId.get('issue-workflow' as Issue['id'])
      assert.equal(workflow?.issue.source?.kind, 'workflow')
      assert.equal(workflow?.latestExecuteRun, null)
      assert.equal(workflow?.executeRunCount, 0)
    })
  })

  test('drains every issue and run page instead of truncating at one page', async () => {
    await withDaemon(async ({ url, store, workspaceId }) => {
      const total = 501
      for (let index = 0; index < total; index += 1) {
        const id = `issue-page-${String(index).padStart(4, '0')}`
        await store.insertIssue(makeIssue(workspaceId, id))
      }
      const target = 'issue-page-0500'
      for (let index = 0; index < 501; index += 1) {
        await store.insertRun(
          makeRun(workspaceId, `run-page-${String(index).padStart(4, '0')}`, target, {
            queuedAt: index,
            finishedAt: index + 1,
          }),
        )
      }

      const res = await requestJson(url, '/api/task-workbench')
      assert.equal(res.status, 200)
      const items = res.json['items'] as WorkbenchItem[]
      assert.equal(items.length, total)
      const targetItem = items.find((item) => item.issue.id === target)
      assert.equal(targetItem?.executeRunCount, 501)
      assert.equal(targetItem?.latestExecuteRun?.runId, 'run-page-0500')
    })
  })
})

describe('task result cursor routes', () => {
  test('viewed and confirm advance only the latest completed execute run', async () => {
    await withDaemon(async ({ url, store, workspaceId }) => {
      await store.insertIssue(makeIssue(workspaceId, 'issue-1'))
      await store.insertRun(
        makeRun(workspaceId, 'run-1', 'issue-1', {
          status: 'completed',
          queuedAt: 100,
          finishedAt: 150,
        }),
      )

      const viewed = await requestJson(url, '/api/issues/issue-1/result/viewed', {
        runId: 'run-1',
      })
      assert.equal(viewed.status, 200)
      assert.equal((viewed.json['issue'] as Issue).lastSeenExecuteRunId, 'run-1')
      assert.equal((viewed.json['issue'] as Issue).confirmedExecuteRunId, null)

      const confirmed = await requestJson(url, '/api/issues/issue-1/result/confirm', {
        runId: 'run-1',
      })
      assert.equal(confirmed.status, 200)
      const first = confirmed.json['issue'] as Issue
      assert.equal(first.lastSeenExecuteRunId, 'run-1')
      assert.equal(first.confirmedExecuteRunId, 'run-1')
      assert.equal(typeof first.confirmedAt, 'number')

      await new Promise((resolve) => setTimeout(resolve, 5))
      const again = await requestJson(url, '/api/issues/issue-1/result/confirm', {
        runId: 'run-1',
      })
      assert.equal(again.status, 200)
      assert.equal((again.json['issue'] as Issue).confirmedAt, first.confirmedAt)
    })
  })

  test('invalid bodies return 400 and never mutate the cursor', async () => {
    await withDaemon(async ({ url, store, workspaceId }) => {
      await store.insertIssue(makeIssue(workspaceId, 'issue-1'))
      await store.insertRun(makeRun(workspaceId, 'run-1', 'issue-1'))

      for (const body of ['{', 'null', '[]', '{}', JSON.stringify({ runId: '' }), JSON.stringify({ runId: 7 })]) {
        const res = await postText(url, '/api/issues/issue-1/result/viewed', body)
        assert.equal(res.status, 400, body)
      }
      const current = await store.getIssue('issue-1' as Issue['id'])
      assert.equal(current?.lastSeenExecuteRunId, null)
    })
  })

  test('missing or cross-workspace issues return 404', async () => {
    await withDaemon(async ({ url, store, workspaceId }) => {
      await store.insertRun(makeRun(workspaceId, 'run-1', 'other-workspace'))
      await store.insertIssue(
        makeIssue('ws_other' as WorkspaceId, 'issue-other', {
          workspaceId: 'ws_other' as WorkspaceId,
        }),
      )

      const missing = await requestJson(url, '/api/issues/missing/result/viewed', {
        runId: 'run-1',
      })
      assert.equal(missing.status, 404)

      const other = await requestJson(url, '/api/issues/issue-other/result/viewed', {
        runId: 'run-1',
      })
      assert.equal(other.status, 404)
    })
  })

  test('wrong, non-execute, non-current, or nonterminal runs return result_run_not_current', async () => {
    await withDaemon(async ({ url, store, workspaceId }) => {
      await store.insertIssue(makeIssue(workspaceId, 'issue-1'))
      await store.insertRun(
        makeRun(workspaceId, 'run-old', 'issue-1', {
          status: 'completed',
          queuedAt: 10,
          finishedAt: 20,
        }),
      )
      await store.insertRun(
        makeRun(workspaceId, 'run-current', 'issue-1', {
          status: 'completed',
          queuedAt: 20,
          finishedAt: 30,
        }),
      )
      await store.insertRun(
        makeRun(workspaceId, 'run-running', 'issue-1', {
          status: 'running',
          queuedAt: 30,
          finishedAt: null,
          startedAt: 40,
        }),
      )
      await store.insertRun(makeRun(workspaceId, 'run-wrong-issue', 'issue-2'))
      await store.insertRun(
        makeRun(workspaceId, 'run-review', 'issue-1', {
          kind: 'review',
          subject: { type: 'run', id: 'run-current' as Run['id'] },
        }),
      )
      await store.insertRun(makeRun(workspaceId, 'run-cross-workspace', 'issue-1', {
        workspaceId: 'ws_other' as WorkspaceId,
      }))

      for (const runId of [
        'missing-run',
        'run-old',
        'run-running',
        'run-wrong-issue',
        'run-review',
        'run-cross-workspace',
      ]) {
        const res = await requestJson(url, '/api/issues/issue-1/result/confirm', { runId })
        assert.equal(res.status, 409, runId)
        assert.equal(res.json['code'], 'result_run_not_current')
      }
    })
  })
})
