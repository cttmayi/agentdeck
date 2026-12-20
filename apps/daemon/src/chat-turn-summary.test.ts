import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RunId } from '@agentdeck/protocol'
import { readChatTurnSummary } from './chat-turn-summary.ts'

const runId = 'run-chat' as RunId

test('完整结果摘要直接从功能数据返回，不读取消息流', async () => {
  let readMessages = 0
  const summary = await readChatTurnSummary(
    {
      readRunOutcome: async () => ({
        finalText: '最终回复',
        taskBlock: null,
        toolCount: 7,
        savedAt: 1,
      }),
      listRunMessages: async () => {
        readMessages += 1
        throw new Error('不该读取消息流')
      },
    },
    runId,
  )

  assert.deepEqual(summary, { output: '最终回复', toolCount: 7 })
  assert.equal(readMessages, 0)
})

test('老结果摘要缺工具次数时只回退消息流补缺字段', async () => {
  const summary = await readChatTurnSummary(
    {
      readRunOutcome: async () => ({
        finalText: '已保存的最终回复',
        taskBlock: null,
        savedAt: 1,
      }) as never,
      listRunMessages: async () => [
        { seq: 0, type: 'text', content: '较早文本' },
        { seq: 1, type: 'tool_use', content: '' },
        { seq: 2, type: 'tool_use', content: '' },
      ] as never,
    },
    runId,
  )

  assert.deepEqual(summary, { output: '已保存的最终回复', toolCount: 2 })
})

test('没有结果摘要的旧 run 仍从消息流恢复正文和工具次数', async () => {
  const summary = await readChatTurnSummary(
    {
      readRunOutcome: async () => null,
      listRunMessages: async () => [
        { seq: 0, type: 'text', content: '旧回复' },
        { seq: 1, type: 'tool_use', content: '' },
      ] as never,
    },
    runId,
  )

  assert.deepEqual(summary, { output: '旧回复', toolCount: 1 })
})
