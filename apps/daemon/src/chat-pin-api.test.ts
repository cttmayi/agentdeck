/**
 * 聊天列表置顶：HTTP 边界。
 *
 * 这一层只钉接口契约：`pinned` 必须是严格布尔值，置顶写 `pinnedAt`，重复置顶
 * 保持原时间（幂等，不打乱置顶顺序），取消置顶清成 `null`。排序由存储适配器
 * 的用例各自钉住。
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

let dataDir: string
let workRoot: string
let daemon: DaemonHandle
let agentId: string

async function call<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${daemon.url}${path}`, init)
  return { status: res.status, body: (await res.json()) as T }
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

before(async () => {
  dataDir = await makeTempDir('chat-pin-api-data')
  workRoot = await makeTempDir('chat-pin-api-work')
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
        throw new Error('本测试只建空对话，不执行 run')
      },
    } as never,
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
  })
  const created = await call<{ id: string }>(
    '/api/agents',
    jsonInit('POST', { name: '置顶测试执行者', instructions: '' }),
  )
  assert.equal(created.status, 201, JSON.stringify(created.body))
  agentId = created.body.id
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
  await cleanup(workRoot)
})

test('★ PATCH /api/conversations/:id：严格布尔校验、置顶幂等、取消置顶回 null', async () => {
  const created = await call<{ conversation: { id: string; pinnedAt: number | null } }>(
    '/api/conversations',
    jsonInit('POST', { agentId, text: '' }),
  )
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const id = created.body.conversation.id
  assert.equal(created.body.conversation.pinnedAt, null, '新对话默认未置顶')

  const patch = (body: unknown) =>
    call<{ id?: string; pinnedAt?: number | null; code?: string }>(
      `/api/conversations/${id}`,
      jsonInit('PATCH', body),
    )

  for (const bad of ['true', 1, null, {}]) {
    const res = await patch({ pinned: bad })
    assert.equal(res.status, 400, `pinned=${JSON.stringify(bad)} 必须拒绝`)
    assert.equal(res.body.code, 'pinned_invalid')
  }
  const unchanged = await call<{ conversation: { pinnedAt: number | null } }>(
    `/api/conversations/${id}`,
  )
  assert.equal(unchanged.body.conversation.pinnedAt, null, '被拒绝的 PATCH 不能留下置顶状态')

  const first = await patch({ pinned: true })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(typeof first.body.pinnedAt, 'number')
  const pinnedAt = first.body.pinnedAt!
  assert.ok(pinnedAt > 0)

  await new Promise((resolve) => setTimeout(resolve, 5))
  const again = await patch({ pinned: true })
  assert.equal(again.status, 200)
  assert.equal(again.body.pinnedAt, pinnedAt, '重复置顶保持原时间，避免顺序被重试打乱')

  const unpinned = await patch({ pinned: false })
  assert.equal(unpinned.status, 200)
  assert.equal(unpinned.body.pinnedAt, null)

  const afterUnpin = await call<{ conversation: { pinnedAt: number | null } }>(
    `/api/conversations/${id}`,
  )
  assert.equal(afterUnpin.status, 200)
  assert.equal(afterUnpin.body.conversation.pinnedAt, null)
})
