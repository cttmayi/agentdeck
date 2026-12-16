import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { makeChatTurn, makeRun, wsId } from '@agentdeck/domain/testing'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

type ConversationRecord = { id: string; workspaceId: string; lastSeenTerminalTurnId?: string | null }
type ConversationItem = ConversationRecord & {
  running: boolean
  unreadResult: { turnId: string; succeeded: boolean } | null
}

let dataDir: string
let workRoot: string
let daemon: DaemonHandle
let agentId: string
let sequence = 0

async function call<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${daemon.url}${path}`, init)
  return { status: res.status, body: (await res.json()) as T }
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

async function createConversation(): Promise<ConversationRecord> {
  const created = await call<{ conversation: ConversationRecord }>(
    '/api/conversations',
    jsonInit('POST', { agentId, text: '' }),
  )
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.conversation
}

async function listItem(id: string): Promise<ConversationItem> {
  const listed = await call<{ items: ConversationItem[] }>('/api/conversations')
  assert.equal(listed.status, 200)
  const item = listed.body.items.find((entry) => entry.id === id)
  assert.ok(item, `列表里应当有对话 ${id}`)
  return item
}

async function addTurn(
  conversation: ConversationRecord,
  options: { seq: number; status?: 'running' | 'completed' | 'failed' | 'cancelled'; error?: string },
): Promise<{ turnId: string }> {
  sequence += 1
  let runId: ReturnType<typeof makeRun>['id'] | null = null
  if (options.status !== undefined) {
    const run = makeRun({
      id: `chat-status-run-${sequence}`,
      workspaceId: wsId(conversation.workspaceId),
      agentId,
      status: options.status,
      subject: { type: 'conversation', id: conversation.id },
    })
    await daemon.store.insertRun(run)
    runId = run.id
  }
  const turn = makeChatTurn({
    id: `chat-status-turn-${sequence}`,
    workspaceId: wsId(conversation.workspaceId),
    conversationId: conversation.id,
    seq: options.seq,
    runId,
    error: options.error ?? null,
  })
  await daemon.store.insertChatTurn(turn)
  return { turnId: turn.id }
}

before(async () => {
  dataDir = await makeTempDir('chat-status-api-data')
  workRoot = await makeTempDir('chat-status-api-work')
  daemon = await startDaemon({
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
  const created = await call<{ id: string }>(
    '/api/agents',
    jsonInit('POST', { name: '状态测试执行者', instructions: '' }),
  )
  assert.equal(created.status, 201, JSON.stringify(created.body))
  agentId = created.body.id
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
  await cleanup(workRoot)
})

test('列表从终态结果算出未读；已读游标可持久化且重复写入幂等', async () => {
  const conversation = await createConversation()
  const completed = await addTurn(conversation, { seq: 1, status: 'completed' })

  let item = await listItem(conversation.id)
  assert.equal(item.running, false)
  assert.deepEqual(item.unreadResult, { turnId: completed.turnId, succeeded: true })

  const seen = await call<ConversationRecord>(
    `/api/conversations/${conversation.id}`,
    jsonInit('PATCH', { lastSeenTerminalTurnId: completed.turnId }),
  )
  assert.equal(seen.status, 200, JSON.stringify(seen.body))
  assert.equal(seen.body.lastSeenTerminalTurnId, completed.turnId)
  assert.equal((await listItem(conversation.id)).unreadResult, null)

  const again = await call<ConversationRecord>(
    `/api/conversations/${conversation.id}`,
    jsonInit('PATCH', { lastSeenTerminalTurnId: completed.turnId }),
  )
  assert.equal(again.status, 200)
  assert.equal(again.body.lastSeenTerminalTurnId, completed.turnId)
})

test('没有 run 的 error 轮次按失败未读处理，也可以标为已读', async () => {
  const conversation = await createConversation()
  const failed = await addTurn(conversation, { seq: 1, error: '没有空闲的执行位' })

  assert.deepEqual((await listItem(conversation.id)).unreadResult, {
    turnId: failed.turnId,
    succeeded: false,
  })
  const seen = await call<ConversationRecord>(
    `/api/conversations/${conversation.id}`,
    jsonInit('PATCH', { lastSeenTerminalTurnId: failed.turnId }),
  )
  assert.equal(seen.status, 200, JSON.stringify(seen.body))
  assert.equal((await listItem(conversation.id)).unreadResult, null)
})

test('执行中优先保留 running；cancelled 是终态但不产生未读图标', async () => {
  const active = await createConversation()
  const completed = await addTurn(active, { seq: 1, status: 'completed' })
  await addTurn(active, { seq: 2, status: 'running' })
  const activeItem = await listItem(active.id)
  assert.equal(activeItem.running, true)
  assert.deepEqual(activeItem.unreadResult, { turnId: completed.turnId, succeeded: true })

  const cancelled = await createConversation()
  await addTurn(cancelled, { seq: 1, status: 'cancelled' })
  const cancelledItem = await listItem(cancelled.id)
  assert.equal(cancelledItem.running, false)
  assert.equal(cancelledItem.unreadResult, null)
})

test('PATCH 拒绝不属于本对话或尚未结束的轮次，旧轮次不能把游标写回去', async () => {
  const conversation = await createConversation()
  const other = await createConversation()
  const old = await addTurn(conversation, { seq: 1, status: 'completed' })
  const newer = await addTurn(conversation, { seq: 2, status: 'failed' })
  const running = await addTurn(conversation, { seq: 3, status: 'running' })
  const foreign = await addTurn(other, { seq: 1, status: 'completed' })

  for (const bad of ['', 1, false]) {
    const res = await call<{ code?: string }>(
      `/api/conversations/${conversation.id}`,
      jsonInit('PATCH', { lastSeenTerminalTurnId: bad }),
    )
    assert.equal(res.status, 400)
    assert.equal(res.body.code, 'last_seen_terminal_turn_invalid')
  }

  const foreignRes = await call<{ code?: string }>(
    `/api/conversations/${conversation.id}`,
    jsonInit('PATCH', { lastSeenTerminalTurnId: foreign.turnId }),
  )
  assert.equal(foreignRes.status, 400)
  assert.equal(foreignRes.body.code, 'last_seen_terminal_turn_invalid')

  const runningRes = await call<{ code?: string }>(
    `/api/conversations/${conversation.id}`,
    jsonInit('PATCH', { lastSeenTerminalTurnId: running.turnId }),
  )
  assert.equal(runningRes.status, 400)
  assert.equal(runningRes.body.code, 'last_seen_terminal_turn_not_terminal')

  const marked = await call<ConversationRecord>(
    `/api/conversations/${conversation.id}`,
    jsonInit('PATCH', { lastSeenTerminalTurnId: newer.turnId }),
  )
  assert.equal(marked.status, 200)
  const stale = await call<ConversationRecord>(
    `/api/conversations/${conversation.id}`,
    jsonInit('PATCH', { lastSeenTerminalTurnId: old.turnId }),
  )
  assert.equal(stale.status, 200)
  assert.equal(stale.body.lastSeenTerminalTurnId, newer.turnId)
})
