import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RunId, WorkspaceId } from '@agentdeck/protocol'
import type { RunOutcome } from '@agentdeck/protocol'
import { backfillRunOutcomes, drainRunOutcomeBackfill } from './run-outcome-backfill.ts'

test('启动对账只给老结果摘要补工具次数，保留已有正文与写入时间', async () => {
  const workspaceId = 'ws-backfill' as WorkspaceId
  const outcomes = new Map<RunId, RunOutcome | undefined>([
    [
      'run-legacy' as RunId,
      {
        finalText: '已有正文',
        taskBlock: null,
        savedAt: 123,
      } as never,
    ],
    [
      'run-complete' as RunId,
      { finalText: '新正文', taskBlock: null, toolCount: 0, savedAt: 456 },
    ],
  ])
  const readMessages: RunId[] = []
  const writes: Array<{ runId: RunId; outcome: RunOutcome }> = []
  let fullScans = 0

  const result = await backfillRunOutcomes(
    {
      listRuns: async () => {
        fullScans += 1
        throw new Error('启动对账不该全量拉取 run')
      },
      listRunsNeedingOutcome: async () =>
        (['run-legacy'] as RunId[]).map((id) => ({ id })) as never,
      readRunOutcome: async (runId: RunId) => outcomes.get(runId) ?? null,
      listRunMessages: async (runId: RunId) => {
        readMessages.push(runId)
        return [
          { seq: 0, type: 'text', content: '消息流正文' },
          { seq: 1, type: 'tool_use', content: '' },
          { seq: 2, type: 'tool_use', content: '' },
        ] as never
      },
      writeRunOutcome: async (runId: RunId, outcome: RunOutcome) => {
        writes.push({ runId, outcome })
      },
    } as never,
    workspaceId,
  )

  assert.deepEqual(readMessages, ['run-legacy' as RunId])
  assert.deepEqual(writes, [
    {
      runId: 'run-legacy' as RunId,
      outcome: { finalText: '已有正文', taskBlock: null, toolCount: 2, savedAt: 123 },
    },
  ])
  assert.deepEqual(result, {
    backfilled: 1,
    failed: 0,
    remaining: 0,
    lastRunId: 'run-legacy' as RunId,
  })
  assert.equal(fullScans, 0)
})

test('启动对账按批限制补齐数量，并明确告诉调用方还有下一批', async () => {
  const workspaceId = 'ws-backfill-limit' as WorkspaceId
  const ids = ['run-a', 'run-b', 'run-c'] as RunId[]
  const writes: RunId[] = []

  const result = await backfillRunOutcomes(
    {
      listRunsNeedingOutcome: async (_workspaceId: WorkspaceId, limit: number) =>
        ids.slice(0, limit).map((id) => ({ id })) as never,
      readRunOutcome: async () => null,
      listRunMessages: async () => [{ seq: 0, type: 'text', content: '正文' }] as never,
      writeRunOutcome: async (runId: RunId) => {
        writes.push(runId)
      },
    } as never,
    workspaceId,
    { limit: 2, now: () => 100 },
  )

  assert.deepEqual(writes, ['run-a' as RunId, 'run-b' as RunId])
  assert.deepEqual(result, {
    backfilled: 2,
    failed: 0,
    remaining: 1,
    lastRunId: 'run-b' as RunId,
  })
})

test('启动对账会按游标跨多批收敛，不会停在第一批 500 条', async () => {
  const workspaceId = 'ws-backfill-drain' as WorkspaceId
  const ids = Array.from(
    { length: 1200 },
    (_, index) => `run-${String(index).padStart(4, '0')}` as RunId,
  )
  const written = new Set<RunId>()
  let yields = 0

  const result = await drainRunOutcomeBackfill(
    {
      listRunsNeedingOutcome: async (
        _workspaceId: WorkspaceId,
        limit: number,
        afterRunId?: RunId,
      ) =>
        ids
          .filter((id) => afterRunId === undefined || id > afterRunId)
          .slice(0, limit)
          .map((id) => ({ id })) as never,
      readRunOutcome: async () => null,
      listRunMessages: async () =>
        [{ seq: 0, type: 'text', content: '正文' }] as never,
      writeRunOutcome: async (runId: RunId) => {
        written.add(runId)
      },
    } as never,
    workspaceId,
    {
      limit: 500,
      yieldBetweenBatches: async () => {
        yields += 1
      },
    },
  )

  assert.deepEqual(result, { backfilled: 1200, failed: 0, batches: 3 })
  assert.equal(written.size, 1200)
  assert.equal(yields, 2)
})

test('第一批里的失败候选也会推进游标，不会堵住后面的 run', async () => {
  const workspaceId = 'ws-backfill-failed-cursor' as WorkspaceId
  const ids = ['run-a', 'run-b', 'run-c'] as RunId[]
  const readMessages: RunId[] = []
  const writes: RunId[] = []

  const result = await drainRunOutcomeBackfill(
    {
      listRunsNeedingOutcome: async (
        _workspaceId: WorkspaceId,
        limit: number,
        afterRunId?: RunId,
      ) =>
        ids
          .filter((id) => afterRunId === undefined || id > afterRunId)
          .slice(0, limit)
          .map((id) => ({ id })) as never,
      readRunOutcome: async () => null,
      listRunMessages: async (runId: RunId) => {
        readMessages.push(runId)
        if (runId === ('run-a' as RunId)) throw new Error('日志被清理')
        return [{ seq: 0, type: 'text', content: '正文' }] as never
      },
      writeRunOutcome: async (runId: RunId) => {
        writes.push(runId)
      },
    } as never,
    workspaceId,
    { limit: 1, yieldBetweenBatches: async () => undefined },
  )

  assert.deepEqual(readMessages, ['run-a', 'run-b', 'run-c'] as RunId[])
  assert.deepEqual(writes, ['run-b', 'run-c'] as RunId[])
  assert.deepEqual(result, { backfilled: 2, failed: 1, batches: 3 })
})

test('关闭信号在当前候选处理完后停止，不会继续读下一批', async () => {
  const workspaceId = 'ws-backfill-abort' as WorkspaceId
  const ids = ['run-a', 'run-b', 'run-c'] as RunId[]
  const controller = new AbortController()
  const reads: RunId[] = []

  const result = await backfillRunOutcomes(
    {
      listRunsNeedingOutcome: async () => ids.map((id) => ({ id })) as never,
      readRunOutcome: async () => null,
      listRunMessages: async (runId: RunId) => {
        reads.push(runId)
        controller.abort()
        return [{ seq: 0, type: 'text', content: '正文' }] as never
      },
      writeRunOutcome: async () => undefined,
    } as never,
    workspaceId,
    { signal: controller.signal },
  )

  assert.deepEqual(reads, ['run-a'] as RunId[])
  assert.deepEqual(result, {
    backfilled: 1,
    failed: 0,
    remaining: 1,
    lastRunId: 'run-a' as RunId,
  })
})
