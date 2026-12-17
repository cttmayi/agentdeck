import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeChatTurn, makeConversation, makeRun } from '@agentdeck/domain/testing'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

type ListedConversation = {
  id: string
  lastSeenTerminalTurnId?: string | null
  unreadResult: { turnId: string; succeeded: boolean } | null
}

async function startTestDaemon(dataDir: string, workRoot: string): Promise<DaemonHandle> {
  return startDaemon({
    dataDir,
    workRoot,
    port: 0,
    fsync: false,
    backend: {
      key: 'claude',
      protocol: 'stream-json',
      rejectDetectable: true,
      async probe() {
        return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
      },
      async execute() {
        throw new Error('本测试只写入夹具，不执行 run')
      },
    } as never,
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
  })
}

async function listConversation(daemon: DaemonHandle, id: string): Promise<ListedConversation> {
  const response = await fetch(`${daemon.url}/api/conversations`)
  assert.equal(response.status, 200)
  const body = (await response.json()) as { items: ListedConversation[] }
  const item = body.items.find((entry) => entry.id === id)
  assert.ok(item)
  return item
}

test('重启后旧对话不会被误标未读，新终态和已有未读都会保留', async () => {
  const dataDir = await makeTempDir('chat-unread-restart-data')
  const workRoot = await makeTempDir('chat-unread-restart-work')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, workRoot)
    const [workspaceId] = await daemon.store.listWorkspaceIds()
    assert.ok(workspaceId)
    const conversation = makeConversation({ id: 'conv-restart', workspaceId })
    const oldRun = makeRun({
      id: 'run-restart-old',
      workspaceId,
      agentId: conversation.agentId,
      status: 'completed',
      subject: { type: 'conversation', id: conversation.id },
    })
    const oldTurn = makeChatTurn({
      id: 'turn-restart-old',
      workspaceId,
      conversationId: conversation.id,
      runId: oldRun.id,
    })

    await daemon.store.insertConversation(conversation)
    // 模拟未读字段上线前的原始存储：绕过新写入契约，故意删掉这个键。
    await daemon.store.updateConversation(conversation.id, {
      lastSeenTerminalTurnId: undefined,
    } as never)
    await daemon.store.insertRun(oldRun)
    await daemon.store.insertChatTurn(oldTurn)
    await daemon.close()

    daemon = await startTestDaemon(dataDir, workRoot)
    const baseline = await listConversation(daemon, conversation.id)
    assert.equal(baseline.lastSeenTerminalTurnId, oldTurn.id)
    assert.equal(baseline.unreadResult, null)

    const newRun = makeRun({
      id: 'run-restart-new',
      workspaceId,
      agentId: conversation.agentId,
      status: 'failed',
      subject: { type: 'conversation', id: conversation.id },
    })
    const newTurn = makeChatTurn({
      id: 'turn-restart-new',
      workspaceId,
      conversationId: conversation.id,
      seq: 2,
      runId: newRun.id,
    })
    await daemon.store.insertRun(newRun)
    await daemon.store.insertChatTurn(newTurn)
    assert.deepEqual((await listConversation(daemon, conversation.id)).unreadResult, {
      turnId: newTurn.id,
      succeeded: false,
    })
    await daemon.close()

    daemon = await startTestDaemon(dataDir, workRoot)
    assert.deepEqual((await listConversation(daemon, conversation.id)).unreadResult, {
      turnId: newTurn.id,
      succeeded: false,
    })
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
    await cleanup(workRoot)
  }
})
