import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import type { WorkspaceId } from '@agentdeck/protocol'
import { startDaemon, type DaemonHandle } from './server.ts'
import {
  listPendingEvents,
  savePendingEvent,
  type PendingTriggerEvent,
} from './trigger-runtime.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

class InstantBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(_opts: ExecOptions): Promise<AgentSession> {
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '恢复事件已处理。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: '恢复事件已处理。',
        durationMs: 1,
        sessionId: 'trigger-recovery-session',
        usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 100, costSource: 'provider' },
        exitCode: 0,
      }),
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

interface TriggerRecord {
  runId: string | null
  issueId: string | null
  status: string
  triggeredAt: number
}

interface ApiResponse {
  status: number
  body: unknown
}

async function api(
  daemon: DaemonHandle,
  path: string,
  init?: RequestInit,
): Promise<ApiResponse> {
  const response = await fetch(`${daemon.url}${path}`, init)
  return { status: response.status, body: await response.json().catch(() => null) }
}

function postJson(daemon: DaemonHandle, path: string, body: unknown): Promise<ApiResponse> {
  return api(daemon, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function startTestDaemon(dataDir: string): Promise<DaemonHandle> {
  return startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend: new InstantBackend(),
    onWarn: () => {},
    onInfo: () => {},
  })
}

async function firstAgentId(daemon: DaemonHandle): Promise<string> {
  const response = await api(daemon, '/api/agents')
  assert.equal(response.status, 200)
  const agents = (response.body as { agents: Array<{ id: string }> }).agents
  return agents[0]!.id
}

async function createFutureTrigger(
  daemon: DaemonHandle,
  executorId: string,
  name: string,
): Promise<{ id: string; workspaceId: WorkspaceId }> {
  const response = await postJson(daemon, '/api/triggers', {
    name,
    source: { kind: 'schedule', cron: '0 0 1 1 *', collector: null },
    executorType: 'agent',
    executorId,
    taskText: '处理 {{title}}',
    titleTemplate: '[恢复] {{title}}',
    resumeMode: 'fresh',
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body as { id: string; workspaceId: WorkspaceId }
}

function pendingEvent(
  triggerId: string,
  id: string,
  overrides: Partial<PendingTriggerEvent> = {},
): PendingTriggerEvent {
  const now = Date.now()
  return {
    id,
    sourceId: triggerId,
    type: 'recovery.test',
    receivedAt: now,
    occurredAt: now,
    correlationKey: 'schedule',
    payload: { title: '重启恢复' },
    queuedAt: now,
    attempts: 0,
    ...overrides,
  }
}

async function readTriggerRecords(
  daemon: DaemonHandle,
  triggerId: string,
): Promise<TriggerRecord[]> {
  const response = await api(daemon, `/api/triggers/${triggerId}`)
  assert.equal(response.status, 200)
  return (
    (response.body as { schedule: { records: TriggerRecord[] } }).schedule.records ?? []
  )
}

async function waitForTriggerRecord(
  daemon: DaemonHandle,
  triggerId: string,
  predicate: (record: TriggerRecord) => boolean,
  timeoutMs = 10_000,
): Promise<TriggerRecord> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const record = (await readTriggerRecords(daemon, triggerId)).find(predicate)
    if (record) return record
    if (Date.now() > deadline) throw new Error(`trigger ${triggerId} 没等到预期触发记录`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function waitForTerminal(daemon: DaemonHandle, runId: string): Promise<void> {
  const deadline = Date.now() + 8000
  for (;;) {
    const response = await api(daemon, `/api/runs/${runId}`)
    const status = (response.body as { status?: string } | null)?.status
    if (status !== undefined && ['completed', 'failed', 'cancelled'].includes(status)) return
    if (Date.now() > deadline) throw new Error(`run ${runId} 没到终态`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function waitForPendingEvents(
  dataDir: string,
  triggerId: string,
  predicate: (events: PendingTriggerEvent[]) => boolean,
  timeoutMs = 8000,
): Promise<PendingTriggerEvent[]> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const listed = await listPendingEvents(dataDir, triggerId)
    if (listed.errors.length > 0) throw new Error(listed.errors.join('; '))
    if (predicate(listed.events)) return listed.events
    if (Date.now() > deadline) throw new Error(`trigger ${triggerId} 的待处理事件没有收敛`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

test('未提交的待处理事件在 daemon 重启后恢复执行，并且只执行一次', async () => {
  const dataDir = await makeTempDir('trigger-recovery-pending')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir)
    const executorId = await firstAgentId(daemon)
    const trigger = await createFutureTrigger(daemon, executorId, '重启恢复待办')
    await daemon.close()
    daemon = null

    const event = pendingEvent(trigger.id, 'evt-recovery-unsubmitted')
    await savePendingEvent(dataDir, trigger.id, event)
    daemon = await startTestDaemon(dataDir)

    const record = await waitForTriggerRecord(daemon, trigger.id, (item) => item.runId !== null)
    await waitForTerminal(daemon, record.runId!)
    const run = await api(daemon, `/api/runs/${record.runId}`)
    assert.match((run.body as { inputText?: string }).inputText ?? '', /重启恢复/)
    await waitForPendingEvents(dataDir, trigger.id, (events) => events.length === 0)
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal((await readTriggerRecords(daemon, trigger.id)).length, 1)
  } finally {
    await daemon?.close().catch(() => undefined)
    await cleanup(dataDir)
  }
})

test('已提交并完成的运行在重启后只完成待办，不重复创建运行', async () => {
  const dataDir = await makeTempDir('trigger-recovery-submitted')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir)
    const executorId = await firstAgentId(daemon)
    const trigger = await createFutureTrigger(daemon, executorId, '重启恢复已提交')
    const triggered = await postJson(daemon, `/api/triggers/${trigger.id}/trigger`, {})
    assert.equal(triggered.status, 200, JSON.stringify(triggered.body))
    const original = (triggered.body as { records: TriggerRecord[] }).records[0]!
    assert.ok(original.runId)
    await waitForTerminal(daemon, original.runId)
    const runsBefore = (
      await daemon.store.listRuns({ workspaceId: trigger.workspaceId, limit: 100 })
    ).items.length
    await daemon.close()
    daemon = null

    await savePendingEvent(
      dataDir,
      trigger.id,
      pendingEvent(trigger.id, 'evt-recovery-completed', {
        attempts: 1,
        submittedRunId: original.runId,
      }),
    )
    daemon = await startTestDaemon(dataDir)

    await waitForPendingEvents(dataDir, trigger.id, (events) => events.length === 0)
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal((await readTriggerRecords(daemon, trigger.id)).length, 1)
    assert.equal(
      (await daemon.store.listRuns({ workspaceId: trigger.workspaceId, limit: 100 })).items.length,
      runsBefore,
      '已完成的提交不能因重启再创建一次运行',
    )
  } finally {
    await daemon?.close().catch(() => undefined)
    await cleanup(dataDir)
  }
})

test('上次提交的运行丢失时按退避时间重试，并最终完成事件', async () => {
  const dataDir = await makeTempDir('trigger-recovery-retry')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir)
    const executorId = await firstAgentId(daemon)
    const trigger = await createFutureTrigger(daemon, executorId, '重启重试')
    await daemon.close()
    daemon = null

    await savePendingEvent(
      dataDir,
      trigger.id,
      pendingEvent(trigger.id, 'evt-recovery-retry', {
        attempts: 1,
        submittedRunId: 'run_missing_after_restart',
      }),
    )
    daemon = await startTestDaemon(dataDir)

    const retrying = await waitForPendingEvents(
      dataDir,
      trigger.id,
      (events) =>
        events.length === 1 &&
        events[0]!.submittedRunId === undefined &&
        typeof events[0]!.nextAttemptAt === 'number',
    )
    assert.ok(retrying[0]!.nextAttemptAt! > Date.now(), '失败提交必须等待退避后再试')
    assert.equal((await readTriggerRecords(daemon, trigger.id)).length, 0)

    const record = await waitForTriggerRecord(daemon, trigger.id, (item) => item.runId !== null)
    await waitForTerminal(daemon, record.runId!)
    await waitForPendingEvents(dataDir, trigger.id, (events) => events.length === 0)
  } finally {
    await daemon?.close().catch(() => undefined)
    await cleanup(dataDir)
  }
})
