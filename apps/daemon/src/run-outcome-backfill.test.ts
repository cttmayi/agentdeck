import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RunId, WorkspaceId } from '@agentdeck/protocol'
import type { RunOutcome } from '@agentdeck/protocol'
import { backfillRunOutcomes } from './run-outcome-backfill.ts'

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

  const result = await backfillRunOutcomes(
    {
      listRuns: async () => ({
        items: (['run-legacy', 'run-complete'] as RunId[]).map((id) => ({ id })),
        nextCursor: null,
      }),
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
  assert.deepEqual(result, { backfilled: 1, failed: 0, remaining: 0 })
})
