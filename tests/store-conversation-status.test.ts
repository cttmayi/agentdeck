import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  makeChatTurn,
  makeConversation,
  makeRun,
  wsId,
} from '../packages/domain/src/testing/fixtures.ts'
import type { Store } from '../packages/domain/src/ports/store.ts'
import { FileStore } from '../packages/store-file/src/file-store.ts'
import { SqliteStore } from '../packages/store-sqlite/src/sqlite-store.ts'
import { cleanup, makeTempDir } from '../packages/store-file/src/testing/tmp.ts'

type OpenStore = (dir: string) => Promise<Store & { close(): Promise<void> }>

const adapters: Array<{ name: string; open: OpenStore }> = [
  { name: 'file', open: (dataDir) => FileStore.open({ dataDir, fsync: false }) },
  { name: 'sqlite', open: (dataDir) => SqliteStore.open({ dataDir, fsync: false }) },
]

for (const adapter of adapters) {
  test(`${adapter.name}：对话运行摘要按同一口径取 running 与最新终态`, async () => {
    const dir = await makeTempDir(`conversation-status-${adapter.name}`)
    const store = await adapter.open(dir)
    try {
      const workspace = wsId('ws-status')
      await store.insertWorkspace({
        executeTemplate: '',
        reviewTemplate: '',
        chatTemplate: '',
        defaultAgentId: null,
        locale: 'zh',
        id: workspace,
        name: '状态测试',
        createdAt: 1,
        updatedAt: 1,
      })

      const active = makeConversation({ id: 'conv-a', workspaceId: workspace })
      const noRun = makeConversation({ id: 'conv-b', workspaceId: workspace })
      const cancelledConversation = makeConversation({ id: 'conv-c', workspaceId: workspace })
      for (const conversation of [active, noRun, cancelledConversation]) {
        await store.insertConversation(conversation)
      }

      const completedRun = makeRun({
        id: 'run-completed',
        workspaceId: workspace,
        agentId: active.agentId,
        status: 'completed',
        subject: { type: 'conversation', id: active.id },
      })
      const runningRun = makeRun({
        id: 'run-running',
        workspaceId: workspace,
        agentId: active.agentId,
        status: 'running',
        subject: { type: 'conversation', id: active.id },
      })
      const failedRun = makeRun({
        id: 'run-failed',
        workspaceId: workspace,
        agentId: noRun.agentId,
        status: 'failed',
        subject: { type: 'conversation', id: noRun.id },
      })
      const cancelledRun = makeRun({
        id: 'run-cancelled',
        workspaceId: workspace,
        agentId: cancelledConversation.agentId,
        status: 'cancelled',
        subject: { type: 'conversation', id: cancelledConversation.id },
      })
      for (const run of [completedRun, runningRun, failedRun, cancelledRun]) {
        await store.insertRun(run)
      }

      const completedTurn = makeChatTurn({
        id: 'turn-completed',
        workspaceId: workspace,
        conversationId: active.id,
        seq: 1,
        runId: completedRun.id,
      })
      const runningTurn = makeChatTurn({
        id: 'turn-running',
        workspaceId: workspace,
        conversationId: active.id,
        seq: 2,
        runId: runningRun.id,
      })
      const failedTurn = makeChatTurn({
        id: 'turn-failed',
        workspaceId: workspace,
        conversationId: noRun.id,
        seq: 1,
        runId: failedRun.id,
      })
      const noRunFailure = makeChatTurn({
        id: 'turn-no-run-failure',
        workspaceId: workspace,
        conversationId: noRun.id,
        seq: 2,
        error: '没有空闲的执行位',
      })
      const cancelledTurn = makeChatTurn({
        id: 'turn-cancelled',
        workspaceId: workspace,
        conversationId: cancelledConversation.id,
        seq: 1,
        runId: cancelledRun.id,
      })
      for (const turn of [
        completedTurn,
        runningTurn,
        failedTurn,
        noRunFailure,
        cancelledTurn,
      ]) {
        await store.insertChatTurn(turn)
      }

      assert.deepEqual(await store.listConversationRunSummaries(workspace), [
        {
          conversationId: active.id,
          running: true,
          latestTerminalTurnId: completedTurn.id,
          latestTerminalStatus: 'completed',
        },
        {
          conversationId: noRun.id,
          running: false,
          latestTerminalTurnId: noRunFailure.id,
          latestTerminalStatus: 'failed',
        },
        {
          conversationId: cancelledConversation.id,
          running: false,
          latestTerminalTurnId: cancelledTurn.id,
          latestTerminalStatus: 'cancelled',
        },
      ])

      await store.updateConversation(active.id, { lastSeenTerminalTurnId: completedTurn.id })
      assert.equal(
        (await store.getConversation(active.id))?.lastSeenTerminalTurnId,
        completedTurn.id,
      )
    } finally {
      await store.close()
      await cleanup(dir)
    }
  })

  test(`${adapter.name}：旧对话首次打开时以已有终态作为已读基线`, async () => {
    const dir = await makeTempDir(`conversation-seen-baseline-${adapter.name}`)
    const workspace = wsId('ws-seen-baseline')
    const oldConversation = makeConversation({ id: 'conv-old', workspaceId: workspace })
    const emptyConversation = makeConversation({ id: 'conv-empty', workspaceId: workspace })
    const oldRun = makeRun({
      id: 'run-old',
      workspaceId: workspace,
      agentId: oldConversation.agentId,
      status: 'completed',
      subject: { type: 'conversation', id: oldConversation.id },
    })
    const oldTurn = makeChatTurn({
      id: 'turn-old',
      workspaceId: workspace,
      conversationId: oldConversation.id,
      seq: 1,
      runId: oldRun.id,
    })

    const beforeUpgrade = await adapter.open(dir)
    try {
      await beforeUpgrade.insertWorkspace({
        executeTemplate: '',
        reviewTemplate: '',
        chatTemplate: '',
        defaultAgentId: null,
        locale: 'zh',
        id: workspace,
        name: '旧数据',
        createdAt: 1,
        updatedAt: 1,
      })
      await beforeUpgrade.insertConversation(oldConversation)
      await beforeUpgrade.insertConversation(emptyConversation)
      // 模拟未读字段上线前的原始存储：绕过新写入契约，故意删掉这个键。
      await beforeUpgrade.updateConversation(oldConversation.id, {
        lastSeenTerminalTurnId: undefined,
      } as never)
      await beforeUpgrade.updateConversation(emptyConversation.id, {
        lastSeenTerminalTurnId: undefined,
      } as never)
      await beforeUpgrade.insertRun(oldRun)
      await beforeUpgrade.insertChatTurn(oldTurn)
    } finally {
      await beforeUpgrade.close()
    }

    const reopened = await adapter.open(dir)
    try {
      assert.equal(
        (await reopened.getConversation(oldConversation.id))?.lastSeenTerminalTurnId,
        oldTurn.id,
      )
      assert.equal(
        (await reopened.getConversation(emptyConversation.id))?.lastSeenTerminalTurnId,
        null,
      )
    } finally {
      await reopened.close()
      await cleanup(dir)
    }
  })
}
