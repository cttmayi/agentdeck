import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  DEFAULT_MEMORY_PREFIXES,
  MEMORY_LIMIT,
  MEMORY_TEXT_MAX,
  addMemoryEntry,
  applyMemoryDelta,
  effectiveMemoryPrefixes,
  listActiveMemory,
  removeMemoryEntry,
  setMemoryPinned,
  normalizeMemoryText,
  memoryEnabledOf,
  migrateMemoryEnabledDefaults,
} from './memory.ts'
import type { MemoryEntry, MemoryEntryId, WorkspaceId, AgentId } from '@agentdeck/protocol'
import type { Store } from '@agentdeck/domain'
import { deliveredText } from './testing/delivered.ts'
import { MEMORY_FOCUS_MAX_CHARS } from './memory-tidy.ts'

/**
 * 智能体记忆（分批第 240 批）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这一层要守住的三件事
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **上限满了明确拒绝**，绝不自动驱逐——系统偷偷删掉它自己的记忆，
 *    人不会知道它什么时候忘的。
 * ② **改 = 新增 + 删掉旧的**：所以这里没有"更新正文"这条路，只有 add / remove / pin；
 *    删是**打时间戳**（记录留着，可查"这条什么时候被换掉的"）。
 * ③ **触发词是全局的一份**：缺省 = 平台默认，**空数组 = 关**（不是"每句都算"）。
 */

const WS = 'ws-1' as WorkspaceId
const AGENT = 'agent-1' as AgentId

/** 只实现记忆这一块的假 store（真 store 的行为由 file-store / sqlite 的测试钉着）。 */
function fakeStore(initial: MemoryEntry[] = []) {
  const rows = [...initial]
  const store = {
    async listMemoryEntries(_ws: WorkspaceId, agentId?: AgentId) {
      return agentId === undefined ? [...rows] : rows.filter((r) => r.agentId === agentId)
    },
    async insertMemoryEntry(entry: MemoryEntry) {
      rows.push(entry)
    },
    async updateMemoryEntry(entry: MemoryEntry) {
      const i = rows.findIndex((r) => r.id === entry.id)
      if (i < 0) return false
      rows[i] = entry
      return true
    },
  }
  return { store: store as unknown as Store, rows }
}

let seq = 0
function idGen(): () => string {
  return () => `mem-${++seq}`
}

describe('记忆：加一条', () => {
  test('★ 正常加一条：类型、正文、出处、置顶都落下来', async () => {
    const { store, rows } = fakeStore()
    const res = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '  这个仓库跑测试用 pnpm  ',
      evidence: 'run-1',
      pinned: true,
      newId: idGen(),
      now: () => 1000,
    })
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.equal(res.entry.text, '这个仓库跑测试用 pnpm', '首尾空白要去掉')
    assert.equal(res.entry.evidence, 'run-1')
    assert.equal(res.entry.pinned, true)
    assert.equal(res.entry.useCount, 0, '新条目还没被用过')
    assert.equal(res.entry.removedAt, null)
    assert.equal(rows.length, 1)
  })

  test('★★ 类型不认识 ⇒ `kind_invalid`（不猜）', async () => {
    const { store } = fakeStore()
    const res = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'opinion',
      text: 'x',
      newId: idGen(),
    })
    assert.equal(res.ok, false)
    if (!res.ok) assert.equal(res.code, 'kind_invalid')
  })

  test('★ 空正文 / 全是空白 ⇒ `text_empty`', async () => {
    const { store } = fakeStore()
    for (const text of ['', '   ', '\n\t ']) {
      const res = await addMemoryEntry(store, {
        workspaceId: WS,
        agentId: AGENT,
        kind: 'fact',
        text,
        newId: idGen(),
      })
      assert.equal(res.ok, false, JSON.stringify(text))
      if (!res.ok) assert.equal(res.code, 'text_empty')
    }
  })

  test('★ 超长 ⇒ `text_too_long`，而且错误里说得出上限与现在多少字', async () => {
    const { store } = fakeStore()
    const res = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: 'x'.repeat(MEMORY_TEXT_MAX + 1),
      newId: idGen(),
    })
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.code, 'text_too_long')
      assert.match(res.error, new RegExp(String(MEMORY_TEXT_MAX)))
    }
  })

  test('★★ 满了（上限 ${MEMORY_LIMIT} 条，第 267 批起是 100）⇒ `limit_reached`，**不驱逐**最旧的那条', async () => {
    const seed: MemoryEntry[] = Array.from({ length: MEMORY_LIMIT }, (_, i) => ({
      id: `seed-${i}` as MemoryEntryId,
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact' as const,
      text: `第 ${i} 条`,
      pinned: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: i,
      removedAt: null,
    }))
    const { store, rows } = fakeStore(seed)
    const res = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '再加一条',
      newId: idGen(),
    })
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.code, 'limit_reached')
      assert.match(res.error, /满了/, '错误里要说清"满了"，并指出下一步是删几条')
    }
    assert.equal(rows.length, MEMORY_LIMIT, '被拒之后条数不变（没有偷偷删一条给新的腾地方）')
  })

  test('★ 删掉的**不占名额**（上限按活着的那几条算）', async () => {
    const seed: MemoryEntry[] = Array.from({ length: MEMORY_LIMIT }, (_, i) => ({
      id: `seed-${i}` as MemoryEntryId,
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact' as const,
      text: `第 ${i} 条`,
      pinned: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: i,
      removedAt: i === 0 ? 999 : null,
    }))
    const { store } = fakeStore(seed)
    const res = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '腾出来的名额',
      newId: idGen(),
    })
    assert.equal(res.ok, true)
  })
})

describe('记忆：改 = 新增 + 删掉旧的', () => {
  test('★★ 删是**打时间戳**：记录留着、不再出现在"活着的"里面', async () => {
    const { store, rows } = fakeStore()
    const added = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'lesson',
      text: '原来的说法',
      newId: idGen(),
      now: () => 100,
    })
    assert.equal(added.ok, true)
    if (!added.ok) return

    const removed = await removeMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      entryId: added.entry.id as string,
      now: () => 500,
    })
    assert.equal(removed.ok, true)
    assert.equal(rows.length, 1, '记录还在日志里（可查"什么时候被换掉的"）')
    assert.equal(rows[0]?.removedAt, 500)
    assert.deepEqual(await listActiveMemory(store, WS, AGENT), [])
  })

  test('★ 删两次是幂等的（第二次 `alreadyRemoved`，不是错误）', async () => {
    const { store } = fakeStore()
    const added = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: 'A',
      newId: idGen(),
    })
    assert.equal(added.ok, true)
    if (!added.ok) return
    const first = await removeMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      entryId: added.entry.id as string,
    })
    const second = await removeMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      entryId: added.entry.id as string,
    })
    assert.equal(first.ok && first.alreadyRemoved, false)
    assert.equal(second.ok && second.alreadyRemoved, true)
  })

  test('★★ 不存在的条目 ⇒ `entry_not_found`（"它已经没了"与"删失败"分开）', async () => {
    const { store } = fakeStore()
    const res = await removeMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      entryId: 'nope',
    })
    assert.equal(res.ok, false)
    if (!res.ok) assert.equal(res.code, 'entry_not_found')
  })

  test('★★ 差量：一次"改"就是 add 一条 + remove 旧的（界面上的「改」）', async () => {
    const { store, rows } = fakeStore()
    const old = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '旧说法',
      newId: idGen(),
    })
    assert.equal(old.ok, true)
    if (!old.ok) return

    const applied = await applyMemoryDelta(store, {
      workspaceId: WS,
      agentId: AGENT,
      delta: {
        add: [{ kind: 'fact', text: '新说法' }],
        remove: [old.entry.id as string],
      },
      newId: idGen(),
      now: () => 777,
    })
    assert.equal(applied.ok, true)
    if (!applied.ok) return
    assert.equal(applied.added.length, 1)
    assert.deepEqual(applied.removed, [old.entry.id as string])
    const active = await listActiveMemory(store, WS, AGENT)
    assert.deepEqual(
      active.map((e) => e.text),
      ['新说法'],
      '活着的只剩新的那条（旧的打上时间戳留在日志里）',
    )
    assert.equal(rows.length, 2, '两条记录都在（append-only）')
  })

  test('★ 差量里的置顶开关：改成 ★ / 取消 ★', async () => {
    const { store } = fakeStore()
    const added = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'commitment',
      text: '报告不出现"赋能"',
      newId: idGen(),
    })
    assert.equal(added.ok, true)
    if (!added.ok) return

    const on = await setMemoryPinned(store, {
      workspaceId: WS,
      agentId: AGENT,
      entryId: added.entry.id as string,
      pinned: true,
    })
    assert.equal(on.ok, true)
    if (on.ok) assert.equal(on.entry.pinned, true)

    const applied = await applyMemoryDelta(store, {
      workspaceId: WS,
      agentId: AGENT,
      delta: { pin: [{ id: added.entry.id as string, pinned: false }] },
    })
    assert.equal(applied.ok, true)
    const active = await listActiveMemory(store, WS, AGENT)
    assert.equal(active[0]?.pinned, false)
  })

  test('★★ 差量里加一条失败 ⇒ 整次保存返回失败，**不静默**（说明停在第几条）', async () => {
    const { store } = fakeStore()
    const applied = await applyMemoryDelta(store, {
      workspaceId: WS,
      agentId: AGENT,
      delta: {
        add: [
          { kind: 'fact', text: '第一条没问题' },
          { kind: 'fact', text: '' },
        ],
      },
      newId: idGen(),
    })
    assert.equal(applied.ok, false)
    if (!applied.ok) {
      assert.equal(applied.code, 'text_empty')
      assert.match(applied.error, /第 2 条/, '错误里要说清是第几条')
    }
  })

  test('★ 置顶一条不存在的（另一端刚删了）**不让整次保存失败**', async () => {
    const { store } = fakeStore()
    const applied = await applyMemoryDelta(store, {
      workspaceId: WS,
      agentId: AGENT,
      delta: { pin: [{ id: 'gone', pinned: true }] },
    })
    assert.equal(applied.ok, true)
    if (applied.ok) assert.deepEqual(applied.pinned, [])
  })
})

describe('记忆：顺序与置顶上限', () => {
  test('★★ 列表按**注入顺序**返回：置顶在前、然后 约定>偏好>事实>教训、同类最近用过的在前', async () => {
    const { store } = fakeStore()
    const add = async (kind: string, text: string, pinned = false) =>
      addMemoryEntry(store, {
        workspaceId: WS,
        agentId: AGENT,
        kind,
        text,
        ...(pinned ? { pinned: true } : {}),
        newId: idGen(),
      })
    await add('lesson', '教训甲')
    await add('fact', '事实甲')
    await add('commitment', '约定甲')
    await add('preference', '偏好甲')
    await add('lesson', '置顶的教训', true)

    const listed = (await listActiveMemory(store, WS, AGENT)).map((e) => e.text)
    assert.deepEqual(
      listed,
      ['置顶的教训', '约定甲', '偏好甲', '事实甲', '教训甲'],
      '界面从上到下就是它们进第一句话的顺序——顺序必须与第一句话一致',
    )
  })

  test('★★ 最多 3 条可置顶；第 4 条被拒，并说清已经钉了几条', async () => {
    const { store } = fakeStore()
    const ids: string[] = []
    for (let i = 0; i < 4; i += 1) {
      const res = await addMemoryEntry(store, {
        workspaceId: WS,
        agentId: AGENT,
        kind: 'fact',
        text: `第 ${i} 条`,
        newId: idGen(),
      })
      assert.equal(res.ok, true)
      if (res.ok) ids.push(res.entry.id as string)
    }
    for (let i = 0; i < 3; i += 1) {
      const r = await setMemoryPinned(store, {
        workspaceId: WS,
        agentId: AGENT,
        entryId: ids[i]!,
        pinned: true,
      })
      assert.equal(r.ok, true, `第 ${i + 1} 条应当能钉`)
    }
    const fourth = await setMemoryPinned(store, {
      workspaceId: WS,
      agentId: AGENT,
      entryId: ids[3]!,
      pinned: true,
    })
    assert.equal(fourth.ok, false)
    if (!fourth.ok) {
      assert.equal(fourth.code, 'pin_limit')
      assert.match(fourth.error, /最多置顶 3 条/)
    }
    // 取消一条之后又能钉了
    await setMemoryPinned(store, { workspaceId: WS, agentId: AGENT, entryId: ids[0]!, pinned: false })
    const retry = await setMemoryPinned(store, {
      workspaceId: WS,
      agentId: AGENT,
      entryId: ids[3]!,
      pinned: true,
    })
    assert.equal(retry.ok, true)
  })

  test('★★ 差量里的置顶超限要**说出来**（不能静默跳过：界面上 ★ 亮着而库里没钉上）', async () => {
    const { store } = fakeStore()
    const ids: string[] = []
    for (let i = 0; i < 4; i += 1) {
      const res = await addMemoryEntry(store, {
        workspaceId: WS,
        agentId: AGENT,
        kind: 'fact',
        text: `第 ${i} 条`,
        newId: idGen(),
      })
      if (res.ok) ids.push(res.entry.id as string)
    }
    const applied = await applyMemoryDelta(store, {
      workspaceId: WS,
      agentId: AGENT,
      delta: {
        pin: ids.map((id) => ({ id, pinned: true })),
      },
    })
    assert.equal(applied.ok, false)
    if (!applied.ok) assert.equal(applied.code, 'pin_limit')
  })
})

describe('记忆：不许把凭据抄进来（分批第 241 批）', () => {
  test('★★ 像密钥的正文被拒，并给出"写变量名"的替代说法', async () => {
    const { store } = fakeStore()
    const cases = [
      '部署用 sk-abcdefghijklmnopqrstuvwx 这个 key',
      '记住 ghp_0123456789abcdefghijABCDEFGHIJ',
      'password=SuperSecret123456',
      'token: abcdefghijklmnop123',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345',
      '-----BEGIN RSA PRIVATE KEY-----',
    ]
    for (const text of cases) {
      const res = await addMemoryEntry(store, {
        workspaceId: WS,
        agentId: AGENT,
        kind: 'fact',
        text,
        newId: idGen(),
      })
      assert.equal(res.ok, false, `应当拒绝：${text}`)
      if (!res.ok) {
        assert.equal(res.code, 'looks_like_secret')
        assert.match(res.error, /变量名/, '错误里要说清"写变量名、别写值"')
      }
    }
  })

  test('★★ 但"写变量名"本身是允许的（这正是我们想要的行为）', async () => {
    const { store } = fakeStore()
    for (const text of [
      '部署用 $GITHUB_TOKEN（不要把它写进任何文件）',
      'token 从环境变量 GITHUB_TOKEN 里取',
      '这个仓库的 API key 放在 1Password 里，不在这里写',
    ]) {
      const res = await addMemoryEntry(store, {
        workspaceId: WS,
        agentId: AGENT,
        kind: 'fact',
        text,
        newId: idGen(),
      })
      assert.equal(res.ok, true, `不该拒绝：${text}`)
    }
  })
})

describe('触发词（全局的一份）', () => {
  test('★ 没设过 ⇒ 平台默认那三个', () => {
    assert.deepEqual(effectiveMemoryPrefixes(null), [...DEFAULT_MEMORY_PREFIXES])
    assert.deepEqual(effectiveMemoryPrefixes({}), [...DEFAULT_MEMORY_PREFIXES])
    assert.deepEqual(effectiveMemoryPrefixes({ memoryPrefixes: undefined }), [...DEFAULT_MEMORY_PREFIXES])
  })

  test('★★ 空数组 = **关掉**（不是"每句都算"）', () => {
    assert.deepEqual(effectiveMemoryPrefixes({ memoryPrefixes: [] }), [])
  })

  test('★ 设过的照它来', () => {
    assert.deepEqual(effectiveMemoryPrefixes({ memoryPrefixes: ['记得', '别忘了'] }), ['记得', '别忘了'])
  })
})

describe('记忆接口（HTTP 层）', () => {
  async function withDaemon<T>(fn: (url: string, agentId: string) => Promise<T>): Promise<T> {
    const dir = await makeTempDir('memory-api')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: false, command: 'claude', cliVersion: null }
        },
        async execute() {
          throw new Error('这个测试不该执行任何 run')
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '记忆测试',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      return await fn(d.url, agent.id)
    } finally {
      await d.close()
      await cleanup(dir)
    }
  }

  test('★★ 详情带记忆；加一条之后列表的 `memoryCount` 跟着变', async () => {
    await withDaemon(async (url, agentId) => {
      const before = (await (await fetch(`${url}/api/agents/${agentId}`)).json()) as {
        memory?: unknown[]
      }
      assert.deepEqual(before.memory, [], '新 agent 没有记忆（空数组，不是缺字段）')

      const res = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: '这个仓库用 pnpm' }),
      })
      assert.equal(res.status, 201, await res.clone().text())
      const { entries } = (await res.json()) as { entries: Array<{ id: string; builtin?: boolean }> }
      assert.equal(entries.length, 1)

      const after = (await (await fetch(`${url}/api/agents/${agentId}`)).json()) as {
        memory: Array<{ text: string }>
      }
      assert.deepEqual(
        after.memory.map((e) => e.text),
        ['这个仓库用 pnpm'],
      )

      const list = (await (await fetch(`${url}/api/agents`)).json()) as {
        agents: Array<{ id: string; memoryCount?: number }>
      }
      assert.equal(list.agents.find((a) => a.id === agentId)?.memoryCount, 1)
    })
  })

  test('★★ 详情页保存：差量里"改"= 加一条 + 删旧的，保存返回最新的记忆', async () => {
    await withDaemon(async (url, agentId) => {
      const created = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'lesson', text: '旧教训' }),
      })
      const { entries } = (await created.json()) as { entries: Array<{ id: string; builtin?: boolean }> }
      const oldId = entries[0]!.id

      const patched = await fetch(`${url}/api/agents/${agentId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          memory: { add: [{ kind: 'lesson', text: '新教训' }], remove: [oldId] },
        }),
      })
      assert.equal(patched.status, 200, await patched.clone().text())
      const body = (await patched.json()) as { memory: Array<{ text: string }> }
      assert.deepEqual(
        body.memory.map((e) => e.text),
        ['新教训'],
      )
    })
  })

  test('★ 撤销（DELETE）之后不再出现在记忆里', async () => {
    await withDaemon(async (url, agentId) => {
      const created = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: '记错了' }),
      })
      const { entries } = (await created.json()) as { entries: Array<{ id: string; builtin?: boolean }> }
      const del = await fetch(`${url}/api/agents/${agentId}/memory/${entries[0]!.id}`, {
        method: 'DELETE',
      })
      assert.equal(del.status, 200)
      const after = (await (await fetch(`${url}/api/agents/${agentId}`)).json()) as {
        memory: unknown[]
      }
      assert.deepEqual(after.memory, [])
    })
  })

  test('★★ 触发词写入口：空数组 = 关；去重；身份接口跟着变', async () => {
    await withDaemon(async (url) => {
      const identity = (await (await fetch(`${url}/api/identity`)).json()) as {
        memoryPrefixes?: string[]
      }
      assert.deepEqual(identity.memoryPrefixes, [...DEFAULT_MEMORY_PREFIXES], '没设过 = 平台默认')

      const saved = await fetch(`${url}/api/workspace/memory-prefixes`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefixes: ['记得', '记得', ' 别忘了 '] }),
      })
      assert.equal(saved.status, 200, await saved.clone().text())
      const after = (await (await fetch(`${url}/api/identity`)).json()) as {
        memoryPrefixes?: string[]
      }
      assert.deepEqual(after.memoryPrefixes, ['记得', '别忘了'], '去重 + 去首尾空白')

      await fetch(`${url}/api/workspace/memory-prefixes`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefixes: [] }),
      })
      const off = (await (await fetch(`${url}/api/identity`)).json()) as {
        memoryPrefixes?: string[]
      }
      assert.deepEqual(off.memoryPrefixes, [], '空数组就是关（不是回落到默认）')
    })
  })

  test('★ 触发词非法（空串 / 超长 / 不是数组）逐条说清', async () => {
    await withDaemon(async (url) => {
      for (const body of [{ prefixes: [''] }, { prefixes: ['x'.repeat(33)] }, { prefixes: 'no' }]) {
        const res = await fetch(`${url}/api/workspace/memory-prefixes`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        assert.equal(res.status, 400, JSON.stringify(body))
      }
    })
  })
})

/**
 * ★ 端到端：记忆**真的进了第一句话**，而且"用过"被记了一笔。
 *
 * 这一条把三处串起来：接口写进去 → 执行器组装第一句话（`buildBlocks`）→ 记账
 * （`useCount`）。任何一处断了，界面上都会看起来正常（记忆列表有、跑得也正常），
 * 只是它从没被用上——那正是最需要一条端到端断言的地方。
 */
describe('「整理成记忆」：真的分析整段对话（分批第 243 批）', () => {
  test('★★★ 起一条分析 run（读整段对话）→ 解析出候选 → 人确认才写进记忆', async () => {
    const dir = await makeTempDir('memory-tidy-e2e')
    /** 它收到的第一句话（含 transcript 的内容说明）——用来断言"整段对话被交过去了"。 */
    const prompts: string[] = []
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
        },
        async execute(opts: { prompt?: string; systemPrompt?: string | null }) {
          prompts.push(deliveredText(opts as never))
          const { AsyncQueue } = await import('@agentdeck/agent-core')
          const queue = new AsyncQueue<never>()
          /**
           * ⚠️ 产出要**当一条 `text` 消息**推进队列，而不是只填 `result.output`：
           *    daemon 只把流里的消息落进 `messages.jsonl`，`result.output` 不进记录
           *    （真 adapter 也是靠流吐 text 的）。第一版只填了 `output`，于是平台
           *    读到的"最后一段正文"是空的 ⇒ 解析必然失败（而 run 是 completed，
           *    看起来一切正常）。
           */
          queue.push({
            type: 'text',
            content:
              '我读了整段对话：\n```json\n[' +
              // 出处能在人的话里找到 ⇒ grounded
              '{"kind":"fact","text":"这个仓库用 pnpm","from":"这个仓库用 pnpm，别用 npm"},' +
              // 出处对不上 ⇒ 仍然列出来，但 grounded=false（界面默认不勾）
              '{"kind":"fact","text":"distilly 用 python 写","from":"我说过 distilly 用 python"},' +
              '{"kind":"opinion","text":"我觉得还行"},' +
              '{"kind":"fact","text":"token 是 sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF"}' +
              ']\n```',
          } as never)
          queue.close()
          /**
           * 假 CLI 的"产出"：一个带围栏的 JSON（模型最常见的写法）。
           * ⚠️ 里面有一条**看起来像密钥**的，一条类型不认识的——它们必须被剔掉，
           *    而且界面要能说出剔了几条。
           */
          terminalState.push('completed')
          return {
            messages: queue,
            result: Promise.resolve({
              status: 'completed',
              output:
                '我读了整段对话：\n```json\n[' +
                '{"kind":"fact","text":"这个仓库用 pnpm"},' +
                '{"kind":"preference","text":"说话短一点"},' +
                '{"kind":"opinion","text":"我觉得还行"},' +
                '{"kind":"fact","text":"token 是 sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF"}' +
                ']\n```',
              durationMs: 1,
              sessionId: 'tidy',
              usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0, costSource: 'provider' },
              exitCode: 0,
            }),
            async cancel() {
              queue.close()
            },
            lastActivityAt: () => Date.now(),
          }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    const terminalState: string[] = []
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '整理执行者',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }

      // 先有一段对话（否则"没有内容可整理"）
      const conv = await fetch(`${d.url}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: agent.id, text: '这个仓库用 pnpm，别用 npm' }),
      })
      assert.equal(conv.status, 201, await conv.clone().text())
      const conversation = (await conv.json()) as { conversation: { id: string } }
      const conversationId = conversation.conversation.id

      // 等第一轮跑完（分析要读它的产出）
      const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
      const waitRuns = async (): Promise<void> => {
        const deadline = Date.now() + 8000
        for (;;) {
          const runs = (await (await fetch(`${d.url}/api/runs`)).json()) as {
            runs: Array<{ status: string }>
          }
          if (runs.runs.length > 0 && runs.runs.every((r) => TERMINAL.has(r.status))) return
          if (Date.now() > deadline) throw new Error('等 run 结束超时')
          await new Promise((r) => setTimeout(r, 25))
        }
      }
      await waitRuns()

      // ── ① 起整理 ──
      const start = await fetch(`${d.url}/api/conversations/${conversationId}/memory-tidy`, {
        method: 'POST',
      })
      assert.equal(start.status, 202, await start.clone().text())
      const { tidyRunId } = (await start.json()) as { tidyRunId: string }
      assert.ok(tidyRunId !== '')
      await waitRuns()

      // ── ② 读结果：解析成候选，坏的两条被剔掉 ──
      const got = await fetch(
        `${d.url}/api/conversations/${conversationId}/memory-tidy/${tidyRunId}`,
      )
      assert.equal(got.status, 200)
      const answer = (await got.json()) as {
        status: string
        candidates: Array<{
          kind: string
          text: string
          from: string | null
          grounded: boolean
          alreadyExists: boolean
        }>
        dropped: Array<{ reason: string }>
        parsed: boolean
      }
      assert.equal(answer.parsed, true)
      assert.deepEqual(
        answer.candidates.map((c) => `${c.kind}:${c.text}`),
        ['fact:这个仓库用 pnpm', 'fact:distilly 用 python 写'],
      )
      /**
       * ★★ 分批第 244 批：**出处由平台核对**，不是它说了算。
       *
       * 使用者的例子：他只说了一句「分析 https://…，让我理解其做法和功能」，平台却
       * 整理出了记忆——那是它自己查到的。所以"有没有人的原话"这件事不能只靠提示词，
       * 平台要自己核一遍：对得上的标 `grounded`，对不上的照样列出来（决定权在人），
       * 但界面上默认不勾。
       */
      assert.deepEqual(
        answer.candidates.map((c) => c.grounded),
        [true, false],
        '★ 第一条的出处能在人的话里找到，第二条找不到',
      )
      assert.deepEqual(
        answer.dropped.map((x) => x.reason).sort(),
        ['kind_invalid', 'looks_like_secret'],
        '★ 类型不认识与像密钥的都要剔掉并报出来',
      )

      // ── ③ 那条分析 run 读的是**整段对话**（transcript 落进了它的工作目录）──
      const runs = (await (await fetch(`${d.url}/api/runs`)).json()) as {
        runs: Array<{ runId: string; subject: { type: string; id: string } }>
      }
      const tidyRun = runs.runs.find((r) => r.subject.type === 'memory-tidy')
      assert.ok(tidyRun, '有一条 subject 是 memory-tidy 的 run')
      assert.equal(tidyRun.subject.id, conversationId, 'subject id 是对话 id（不是 run id）')
      const runDetail = (await (await fetch(`${d.url}/api/runs/${tidyRun.runId}`)).json()) as {
        workDir: string
      }
      const transcript = await readFile(`${runDetail.workDir}/transcript.md`, 'utf8')
      assert.match(transcript, /这个仓库用 pnpm，别用 npm/, '★ 人的话在正文里')
      assert.match(transcript, /## 第 1 轮/)

      // ── ④ **人确认之后**才写进记忆（分析本身没有写权限）──
      const before = (await (await fetch(`${d.url}/api/agents/${agent.id}`)).json()) as {
        memory: unknown[]
      }
      assert.equal(before.memory.length, 0, '分析完还没有记忆')
      /**
       * ★ 分批第 250 批：**第一次整理时，候选都没有"已经记过"**。
       *   （"同一条对话再整理一次"由下面的 HTTP 用例覆盖，这里只要这一半。）
       */
      assert.deepEqual(
        answer.candidates.map((c) => c.alreadyExists),
        [false, false],
        '第一次整理：都还没记过',
      )
      const write = await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // 界面上只会把**勾中的**交过来（默认勾的是 grounded 那些）——这里照那个语义走
        body: JSON.stringify({
          entries: answer.candidates
            .filter((c) => c.grounded)
            .map((c) => ({ kind: c.kind, text: c.text, evidence: tidyRunId })),
        }),
      })
      assert.equal(write.status, 201, await write.clone().text())
      const after = (await (await fetch(`${d.url}/api/agents/${agent.id}`)).json()) as {
        memory: Array<{ text: string; evidence: string | null }>
      }
      assert.equal(after.memory.length, 1, '只有"有出处"的那一条被交上去')
      assert.equal(after.memory[0]?.evidence, tidyRunId, '出处记的是这次整理那条 run')
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })

  test('★★★ 方向与重点进入真实分析；证据、快照先脱敏；并发提交只起一条 run', async () => {
    const dir = await makeTempDir('memory-tidy-directions-e2e')
    const secret = 'sk-ant-api03-DDDDBBBBCCCCDDDDEEEEFFFFGGGG'
    const humanText = `部署用 ${secret}，汇报先给结论`
    const prompts: string[] = []
    const analysisWorkDirs: string[] = []
    const releases: Array<() => void> = []
    let markTidyEntered!: () => void
    let markConsolidateEntered!: () => void
    const tidyEntered = new Promise<void>((resolve) => {
      markTidyEntered = resolve
    })
    const consolidateEntered = new Promise<void>((resolve) => {
      markConsolidateEntered = resolve
    })

    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
        },
        async execute(opts: { prompt?: string; systemPrompt?: string | null; workDir?: string }) {
          const workDir = opts.workDir ?? ''
          const workDirName = workDir.split(/[\\/]/).at(-1) ?? ''
          prompts.push(deliveredText(opts as never))
          const { AsyncQueue } = await import('@agentdeck/agent-core')
          const queue = new AsyncQueue<never>()
          const isTidy = workDirName.startsWith('memory-tidy-')
          const isConsolidate = workDirName.startsWith('memory-consolidate-')
          if (isTidy || isConsolidate) {
            analysisWorkDirs.push(workDir)
            if (isTidy) markTidyEntered()
            else markConsolidateEntered()
            const output = isTidy
              ? JSON.stringify([
                  {
                    kind: 'lesson',
                    text: '共享状态只能有一个写入者',
                    source: 'doc',
                    quote: '共享状态只能有一个写入者',
                    evidence: 'D1',
                  },
                ])
              : '[]'
            queue.push({ type: 'text', content: output } as never)
            queue.close()
            const result = new Promise<never>((resolve) => {
              releases.push(() =>
                resolve({
                  status: 'completed',
                  output,
                  durationMs: 1,
                  sessionId: isTidy ? 'tidy-directions' : 'consolidate-directions',
                  usage: {
                    inputTokens: 0,
                    outputTokens: 0,
                    costUsdMicros: 0,
                    costSource: 'provider',
                  },
                  exitCode: 0,
                } as never),
              )
            })
            return {
              messages: queue,
              result,
              async cancel() {
                queue.close()
              },
              lastActivityAt: () => Date.now(),
            }
          }

          queue.push({ type: 'status', content: '会话已启动' } as never)
          queue.push({
            type: 'tool_use',
            tool: 'Read',
            content: '调用工具 Read',
            input: { file_path: 'docs/concurrency.md' },
          } as never)
          queue.push({
            type: 'tool_result',
            tool: null,
            content: '共享状态只能有一个写入者',
            output: '共享状态只能有一个写入者',
            outputTruncated: false,
          } as never)
          queue.push({
            type: 'tool_use',
            tool: 'Bash',
            content: '调用工具 Bash',
            input: { command: 'pnpm test' },
          } as never)
          queue.push({
            type: 'tool_result',
            tool: null,
            content: 'tests passed',
            output: 'tests passed',
            outputTruncated: false,
          } as never)
          queue.push({ type: 'text', content: '我会先给结论。' } as never)
          queue.close()
          return {
            messages: queue,
            result: Promise.resolve({
              status: 'completed',
              output: '我会先给结论。',
              durationMs: 1,
              sessionId: 'chat-before-tidy',
              usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0, costSource: 'provider' },
              exitCode: 0,
            } as never),
            async cancel() {
              queue.close()
            },
            lastActivityAt: () => Date.now(),
          }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const waitFor = async (check: () => Promise<boolean>, what: string): Promise<void> => {
        const deadline = Date.now() + 10_000
        for (;;) {
          if (await check()) return
          if (Date.now() > deadline) throw new Error(`等待超时：${what}`)
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
      }
      const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted'])
      const runOf = async (runId: string): Promise<{ status: string; workDir: string }> =>
        (await (await fetch(`${d.url}/api/runs/${runId}`)).json()) as {
          status: string
          workDir: string
        }
      const waitRun = async (runId: string): Promise<{ status: string; workDir: string }> => {
        await waitFor(async () => terminal.has((await runOf(runId)).status), `run ${runId}`)
        return runOf(runId)
      }

      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '方向验收执行者',
          instructions: '你是干活的',
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      const conv = await fetch(`${d.url}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: agent.id, text: humanText }),
      })
      assert.equal(conv.status, 201, await conv.clone().text())
      const conversation = (await conv.json()) as { conversation: { id: string } }
      const conversationId = conversation.conversation.id
      await waitFor(async () => {
        const { runs } = (await (await fetch(`${d.url}/api/runs`)).json()) as {
          runs: Array<{ status: string }>
        }
        return runs.length > 0 && runs.every((run) => terminal.has(run.status))
      }, '第一轮对话结束')

      const tidyUrl = `${d.url}/api/conversations/${conversationId}/memory-tidy`
      const preflight = await fetch(tidyUrl)
      assert.equal(preflight.status, 200)
      assert.deepEqual(await preflight.json(), {
        directions: ['human', 'correction', 'doc'],
        focusMaxChars: MEMORY_FOCUS_MAX_CHARS,
        summary: {
          humanMessages: 1,
          docSources: 1,
          docSegments: 1,
          practiceEvents: 1,
          failures: 0,
          missingOriginal: 0,
          truncated: 0,
          existingMemory: 0,
          omitted: 0,
        },
      })

      for (const [body, code] of [
        [{ directions: [] }, 'directions_required'],
        [{ directions: ['unknown'] }, 'directions_invalid'],
        [{ focus: 'x'.repeat(MEMORY_FOCUS_MAX_CHARS + 1) }, 'focus_too_long'],
      ] as const) {
        const bad = await fetch(tidyUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        assert.equal(bad.status, 400, JSON.stringify(body))
        assert.equal(((await bad.json()) as { code: string }).code, code)
      }

      const directionBody = JSON.stringify({
        directions: ['doc', 'success', 'refresh'],
        focus: `并发安全 ${secret}`,
      })
      const [first, second] = await Promise.all([
        fetch(tidyUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: directionBody,
        }),
        fetch(tidyUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: directionBody,
        }),
      ])
      assert.deepEqual([first.status, second.status].sort(), [200, 202])
      const firstBody = (await first.json()) as {
        tidyRunId: string
        reused?: boolean
        directions: string[]
        focus: string | null
        summary: Record<string, number>
      }
      const secondBody = (await second.json()) as typeof firstBody
      assert.equal(firstBody.tidyRunId, secondBody.tidyRunId, '同参数并发提交复用同一条 run')
      assert.equal([firstBody, secondBody].filter((item) => item.reused === true).length, 1)
      const tidyRunId = firstBody.tidyRunId
      const expectedFocus = firstBody.focus
      assert.ok(expectedFocus !== null)
      assert.match(expectedFocus, /并发安全/)
      assert.equal(expectedFocus.includes(secret), false)
      for (const item of [firstBody, secondBody]) {
        assert.deepEqual(item.directions, ['doc', 'success', 'refresh'])
        assert.equal(item.focus, expectedFocus)
        assert.equal(item.summary.docSources, 1)
        assert.equal(item.summary.practiceEvents, 1)
      }
      await tidyEntered

      const conflict = await fetch(tidyUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ directions: ['human'] }),
      })
      assert.equal(conflict.status, 409)
      assert.equal(((await conflict.json()) as { code: string }).code, 'memory_analysis_busy')

      const poll = (await (await fetch(`${tidyUrl}/${tidyRunId}`)).json()) as {
        candidates: unknown
        directions: string[]
        focus: string | null
        summary: Record<string, number>
      }
      assert.equal(poll.candidates, null)
      assert.deepEqual(poll.directions, ['doc', 'success', 'refresh'])
      assert.equal(poll.focus, expectedFocus)
      assert.equal(poll.summary.docSources, 1)

      const runDetail = await runOf(tidyRunId)
      const evidence = await readFile(`${runDetail.workDir}/evidence.md`, 'utf8')
      assert.match(evidence, /source="doc"/)
      assert.match(evidence, /source="practice"/)
      assert.doesNotMatch(evidence, /汇报先给结论/, '未选 human 方向时不把人的发言带入证据文件')
      assert.match(evidence, /凭据已隐去/)
      assert.equal(evidence.includes(secret), false)
      const transcript = await readFile(`${runDetail.workDir}/transcript.md`, 'utf8')
      assert.equal(transcript.includes(secret), false, 'transcript 的标题与人的发言都先脱敏')
      const snapshotRaw = await readFile(
        `${runDetail.workDir}/memory-analysis-${tidyRunId}.json`,
        'utf8',
      )
      assert.equal(snapshotRaw.includes(secret), false, '运行快照不能留下标题或重点里的凭据')
      assert.match(snapshotRaw, /凭据已隐去/)

      const tidyPrompt = prompts.find((prompt) => prompt.includes('本轮方向：'))
      assert.ok(tidyPrompt, '分析 run 真的收到了任务书')
      assert.match(tidyPrompt, /从资料学到的通用方法/)
      assert.match(tidyPrompt, /从成功任务总结的做法/)
      assert.match(tidyPrompt, /检查旧记忆是否要改/)
      assert.equal(tidyPrompt.includes(secret), false)
      assert.match(tidyPrompt, /凭据已隐去/)

      assert.equal(
        analysisWorkDirs.filter(
          (path) => (path.split(/[\\/]/).at(-1) ?? '').startsWith('memory-tidy-'),
        ).length,
        1,
      )
      assert.equal(releases.length, 1)
      releases.shift()!()
      await waitRun(tidyRunId)
      const answer = (await (await fetch(`${tidyUrl}/${tidyRunId}`)).json()) as {
        parsed: boolean
        candidates: Array<{ source: string; grounded: boolean }>
        directions: string[]
        focus: string | null
      }
      assert.equal(answer.parsed, true)
      assert.deepEqual(answer.candidates.map((candidate) => [candidate.source, candidate.grounded]), [
        ['doc', true],
      ])
      assert.deepEqual(answer.directions, ['doc', 'success', 'refresh'])
      assert.equal(answer.focus, expectedFocus)

      for (const text of ['汇报先给结论', '文章先给结论']) {
        const added = await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'preference', text }),
        })
        assert.equal(added.status, 201, await added.clone().text())
      }

      const consolidateUrl = `${d.url}/api/agents/${agent.id}/memory-consolidate`
      const [consolidateFirst, consolidateSecond] = await Promise.all([
        fetch(consolidateUrl, { method: 'POST' }),
        fetch(consolidateUrl, { method: 'POST' }),
      ])
      assert.deepEqual(
        [consolidateFirst.status, consolidateSecond.status].sort(),
        [200, 202],
      )
      const consolidateA = (await consolidateFirst.json()) as {
        consolidateRunId: string
        reused?: boolean
      }
      const consolidateB = (await consolidateSecond.json()) as typeof consolidateA
      assert.equal(consolidateA.consolidateRunId, consolidateB.consolidateRunId)
      assert.equal(
        [consolidateA, consolidateB].filter((item) => item.reused === true).length,
        1,
      )
      const consolidateRunId = consolidateA.consolidateRunId
      await consolidateEntered
      assert.equal(
        analysisWorkDirs.filter(
          (path) => (path.split(/[\\/]/).at(-1) ?? '').startsWith('memory-consolidate-'),
        ).length,
        1,
      )
      const consolidateDetail = await runOf(consolidateRunId)
      const consolidateSnapshot = JSON.parse(
        await readFile(
          `${consolidateDetail.workDir}/memory-analysis-${consolidateRunId}.json`,
          'utf8',
        ),
      ) as {
        directions: string[]
        focus: string | null
        evidence: { summary: { existingMemory: number } }
      }
      assert.deepEqual(consolidateSnapshot.directions, ['refresh'])
      assert.equal(consolidateSnapshot.focus, null)
      assert.equal(consolidateSnapshot.evidence.summary.existingMemory, 2)
      const consolidatePoll = (await (
        await fetch(`${consolidateUrl}/${consolidateRunId}`)
      ).json()) as { directions: string[]; focus: string | null }
      assert.deepEqual(consolidatePoll.directions, ['refresh'])
      assert.equal(consolidatePoll.focus, null)

      assert.equal(releases.length, 1)
      releases.shift()!()
      await waitRun(consolidateRunId)
    } finally {
      for (const release of releases.splice(0)) release()
      await d.close()
      await cleanup(dir)
    }
  })
})

describe('记忆总开关：关掉之后**不带入**第一句话（分批第 245 批）', () => {
  test('★★★ 关掉 ⇒ 第一句话里没有「经验」块；打开 ⇒ 又有（同一条记忆）', async () => {
    const dir = await makeTempDir('memory-switch-prompt')
    const prompts: string[] = []
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
        },
        async execute(opts: { prompt?: string; systemPrompt?: string | null }) {
          prompts.push(deliveredText(opts as never))
          const { AsyncQueue } = await import('@agentdeck/agent-core')
          const queue = new AsyncQueue<never>()
          queue.close()
          return {
            messages: queue,
            result: Promise.resolve({
              status: 'completed',
              output: '好',
              durationMs: 1,
              sessionId: 'mem',
              usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0, costSource: 'provider' },
              exitCode: 0,
            }),
            async cancel() {
              queue.close()
            },
            lastActivityAt: () => Date.now(),
          }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '开关执行者',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: '这个仓库用 pnpm' }),
      })
      // 关掉记忆，再起一个对话（第一句话就是这一轮的全部内容）
      await fetch(`${d.url}/api/agents/${agent.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memoryEnabled: false }),
      })
      await fetch(`${d.url}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: agent.id, text: '第一问' }),
      })
      const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
      const waitRuns = async (): Promise<void> => {
        const deadline = Date.now() + 8000
        for (;;) {
          const runs = (await (await fetch(`${d.url}/api/runs`)).json()) as {
            runs: Array<{ status: string }>
          }
          if (runs.runs.length > 0 && runs.runs.every((r) => TERMINAL.has(r.status))) return
          if (Date.now() > deadline) throw new Error('等 run 结束超时')
          await new Promise((r) => setTimeout(r, 25))
        }
      }
      await waitRuns()
      const off = prompts.join('\n=== NEXT ===\n')
      assert.doesNotMatch(off, /过去记下的经验/, '关掉之后第一句话里不许有「经验」块')
      assert.doesNotMatch(off, /这个仓库用 pnpm/)

      // 再打开：同一条记忆要回来（不是被删了，只是不用）
      prompts.length = 0
      await fetch(`${d.url}/api/agents/${agent.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memoryEnabled: true }),
      })
      await fetch(`${d.url}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: agent.id, text: '第二问' }),
      })
      await waitRuns()
      const on = prompts.join('\n=== NEXT ===\n')
      assert.match(on, /过去记下的经验/, '打开之后「经验」块回来')
      assert.match(on, /这个仓库用 pnpm/)
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })
})

describe('记忆：真的进了第一句话（端到端）', () => {
  test('★★★ 一轮对话的第一句话里有那几条记忆，跑完之后 useCount 变成 1', async () => {
    const dir = await makeTempDir('memory-prompt')
    const prompts: string[] = []
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
        },
        async execute(opts: { prompt?: string; systemPrompt?: string | null }) {
          // ⚠️ 用 `deliveredText`：A 档下 ①② 在 systemPrompt 里、③ 在 prompt 里——
          //    只读 `opts.prompt` 会漏掉身份（而记忆就挂在身份那一块里）。
          prompts.push(deliveredText(opts as never))
          const { AsyncQueue } = await import('@agentdeck/agent-core')
          const queue = new AsyncQueue<never>()
          queue.close()
          return {
            messages: queue,
            result: Promise.resolve({
              status: 'completed',
              output: '好',
              durationMs: 1,
              sessionId: 'mem',
              usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0, costSource: 'provider' },
              exitCode: 0,
            }),
            async cancel() {
              queue.close()
            },
            lastActivityAt: () => Date.now(),
          }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '记忆执行者',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'commitment', text: '报告里不许出现"赋能"这类词' }),
      })

      const conv = await fetch(`${d.url}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: agent.id, text: '帮我写一份周报' }),
      })
      assert.equal(conv.status, 201, await conv.clone().text())

      /**
       * 等这一轮跑到**终态**。
       *
       * ⚠️ 判据要用白名单（终态三种），不能只排除 `running`/`queued`：那一轮在真正
       *    执行前还经过 `dispatched` 这类中间态，只排除两个会让循环**在它跑起来之前**
       *    就退出——第一版就是这么拿到空 `prompts` 的（断言说的是"第一句话里没有记忆"，
       *    而真正的原因是"还没跑"）。
       */
      const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
      const deadline = Date.now() + 8000
      for (;;) {
        const runs = (await (await fetch(`${d.url}/api/runs`)).json()) as {
          runs: Array<{ status: string }>
        }
        if (runs.runs.length > 0 && runs.runs.every((r) => TERMINAL.has(r.status))) break
        if (Date.now() > deadline) throw new Error('等 run 结束超时')
        await new Promise((r) => setTimeout(r, 25))
      }

      const delivered = prompts.join('\n=== NEXT ===\n')
      assert.match(delivered, /过去记下的经验/, '★ 第一句话里要有「经验」这一块')
      assert.match(delivered, /- \[约定\] 报告里不许出现"赋能"这类词/, '★ 具体那一条也在')
      assert.match(
        delivered,
        /你是干活的[\s\S]*过去记下的经验/,
        '顺序：人设 → 经验（记忆排在身份之后）',
      )

      const after = (await (await fetch(`${d.url}/api/agents/${agent.id}`)).json()) as {
        memory: Array<{ useCount: number; lastUsedAt: number | null }>
      }
      assert.equal(after.memory[0]?.useCount, 1, '跑完之后记了一次"用上了"')
      assert.equal(typeof after.memory[0]?.lastUsedAt, 'number', '最近使用时间跟着写')
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })
})

/**
 * 记忆功能的总开关（分批第 245 批）。
 *
 * 使用者原话：「智能体的配置页面里面，建议有一个选项，表示是否使能记忆功能。如果没有被
 * 开启，就不应该有"整理成记忆的按钮"，同时也不能手动添加记忆」。
 *
 * 这一组量的是**后端那一道**（界面是第一道，不是唯一一道）：关掉之后三个写入口都拒
 * `memory_disabled`，而**删/撤销照样能走**（关掉不该让已经记下的东西卡死在里面）。
 */
describe('来源原话：记下来、按它查重（分批第 252 批）', () => {
  test('★★ 写进去时带上 `source`，详情接口原样带出（下次整理按它比对）', async () => {
    const dir = await makeTempDir('memory-source-api')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: false, command: 'claude', cliVersion: null }
        },
        async execute() {
          throw new Error('这个测试不该执行任何 run')
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '来源测试',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          entries: [
            {
              kind: 'preference',
              text: '文章要短、图要少',
              source: '文章要短一点，图少一点，别搞那么多配图',
            },
          ],
        }),
      })
      const detail = (await (await fetch(`${d.url}/api/agents/${agent.id}`)).json()) as {
        memory: Array<{ text: string; source?: string }>
      }
      assert.equal(detail.memory.length, 1)
      assert.equal(detail.memory[0]?.source, '文章要短一点，图少一点，别搞那么多配图')
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })
})

describe('忘掉 / 合并：`forget` 与多条 `replaces`（分批第 260 批）', () => {
  async function withAgent<T>(fn: (url: string, agentId: string) => Promise<T>): Promise<T> {
    const dir = await makeTempDir('memory-forget')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
        },
        async execute() {
          throw new Error('这个测试不该执行任何 run')
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '忘掉测试', instructions: '你是干活的', memoryEnabled: true }),
      })
      const agent = (await created.json()) as { id: string }
      return await fn(d.url, agent.id)
    } finally {
      await d.close()
      await cleanup(dir)
    }
  }

  test('★★★ `forget`：只删不增（删除建议确认后的落库）', async () => {
    await withAgent(async (url, agentId) => {
      const first = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          entries: [
            { kind: 'fact', text: '这个仓库用 npm' },
            { kind: 'fact', text: '这个仓库用 pnpm' },
          ],
        }),
      })
      const { entries } = (await first.json()) as {
        entries: Array<{ id: string; text: string }>
      }
      const stale = entries.find((e) => e.text.includes('npm'))!
      // 人确认"忘掉"那一条（没有 entries，只有 forget）
      const res = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ forget: [stale.id] }),
      })
      assert.equal(res.status, 201, await res.clone().text())
      const body = (await res.json()) as { entries: unknown[]; replaced?: string[] }
      assert.deepEqual(body.entries, [], '只删不增')
      assert.deepEqual(body.replaced, [stale.id])
      const detail = (await (await fetch(`${url}/api/agents/${agentId}`)).json()) as {
        memory: Array<{ text: string }>
      }
      assert.deepEqual(
        detail.memory.map((m) => m.text),
        ['这个仓库用 pnpm'],
      )
    })
  })

  test('★★★ `replaces` 收多条：合并同类 = 加一条新的 + 删掉那几条旧的', async () => {
    await withAgent(async (url, agentId) => {
      const first = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          entries: [
            { kind: 'preference', text: '文章要短、图要少' },
            { kind: 'preference', text: '技术文章要控制篇幅、减少配图' },
          ],
        }),
      })
      const { entries } = (await first.json()) as { entries: Array<{ id: string; builtin?: boolean }> }
      const ids = entries.map((e) => e.id)
      const res = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          entries: [
            {
              kind: 'preference',
              text: '写技术文章要控制篇幅、图要少，优先保留流程图',
              replaces: ids,
            },
          ],
        }),
      })
      assert.equal(res.status, 201, await res.clone().text())
      const body = (await res.json()) as { entries: Array<{ text: string }>; replaced?: string[] }
      assert.equal(body.replaced?.length, 2, '两条旧的都被删掉')
      const detail = (await (await fetch(`${url}/api/agents/${agentId}`)).json()) as {
        memory: Array<{ text: string }>
      }
      assert.deepEqual(
        detail.memory.map((m) => m.text),
        ['写技术文章要控制篇幅、图要少，优先保留流程图'],
        '库里只剩合并后的那一条',
      )
    })
  })

  test('★ 记忆不足两条 ⇒ 「合并同类」直接拒（一条没什么可并的）', async () => {
    await withAgent(async (url, agentId) => {
      await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: '只有一条' }),
      })
      const res = await fetch(`${url}/api/agents/${agentId}/memory-consolidate`, {
        method: 'POST',
      })
      assert.equal(res.status, 400)
      assert.equal(((await res.json()) as { code: string }).code, 'not_enough_memory')
    })
  })
})

describe('替换：`replaces` = 旧记忆的新版（分批第 251 批）', () => {
  test('★★★ 先加新的、再删旧的（同一个请求里完成；删是打时间戳）', async () => {
    const dir = await makeTempDir('memory-replace-api')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: false, command: 'claude', cliVersion: null }
        },
        async execute() {
          throw new Error('这个测试不该执行任何 run')
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '替换测试',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      const first = await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'preference', text: '文章要控制篇幅、减少配图' }),
      })
      const old = (await first.json()) as { entries: Array<{ id: string; builtin?: boolean }> }
      const oldId = old.entries[0]!.id
      // 整理给了"更准的一版"，并点名要替换旧的
      const second = await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          entries: [
            {
              kind: 'preference',
              text: '文章要短、图要少，优先保留流程图',
              replaces: oldId,
            },
          ],
        }),
      })
      assert.equal(second.status, 201, await second.clone().text())
      const body = (await second.json()) as { replaced?: string[] }
      assert.deepEqual(body.replaced, [oldId], '旧的被删掉了')
      const detail = (await (await fetch(`${d.url}/api/agents/${agent.id}`)).json()) as {
        memory: Array<{ text: string }>
      }
      assert.deepEqual(
        detail.memory.map((m) => m.text),
        ['文章要短、图要少，优先保留流程图'],
        '★ 库里只剩新版那一条（不是两条）',
      )
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })
})

describe('重复：整理两次 / 手工重复提交（分批第 250 批）', () => {
  test('★★★ 同一句写两遍 ⇒ 第二遍返回 201 但 `skipped` 里点出它（不重复落库）', async () => {
    const dir = await makeTempDir('memory-dup-api')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: false, command: 'claude', cliVersion: null }
        },
        async execute() {
          throw new Error('这个测试不该执行任何 run')
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '重复测试',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      const post = (entries: unknown) =>
        fetch(`${d.url}/api/agents/${agent.id}/memory`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ entries }),
        })
      const first = await post([{ kind: 'fact', text: '这个仓库用 pnpm' }])
      assert.equal(first.status, 201)
      // 第二次：一条重复（只差句号）+ 一条新的
      const second = await post([
        { kind: 'fact', text: '这个仓库用 pnpm。' },
        { kind: 'lesson', text: '别直接改 dist' },
      ])
      assert.equal(second.status, 201, await second.clone().text())
      const body = (await second.json()) as {
        entries: Array<{ text: string }>
        skipped: Array<{ text: string; existingId: string }>
      }
      assert.deepEqual(
        body.entries.map((e) => e.text),
        ['别直接改 dist'],
        '只加了新的那条',
      )
      assert.equal(body.skipped.length, 1)
      assert.equal(body.skipped[0]?.text, '这个仓库用 pnpm。')
      const detail = (await (await fetch(`${d.url}/api/agents/${agent.id}`)).json()) as {
        memory: Array<{ text: string }>
      }
      assert.equal(detail.memory.length, 2, '库里只有两条（没有第三条重复的）')
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })
})

describe('记忆总开关：关掉之后写不进去、但删得掉', () => {
  async function withAgent<T>(
    memoryEnabled: boolean,
    fn: (url: string, agentId: string) => Promise<T>,
  ): Promise<T> {
    const dir = await makeTempDir('memory-switch')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: false, command: 'claude', cliVersion: null }
        },
        async execute() {
          throw new Error('这个测试不该执行任何 run')
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '开关测试',
          instructions: '你是干活的',
          // ★ 新默认：记忆**关**（分批第 259 批）⇒ 这些用例要显式打开
          memoryEnabled: true,
        }),
      })
      const agent = (await created.json()) as { id: string }
      if (!memoryEnabled) {
        const res = await fetch(`${d.url}/api/agents/${agent.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ memoryEnabled: false }),
        })
        assert.equal(res.status, 200, await res.clone().text())
      }
      return await fn(d.url, agent.id)
    } finally {
      await d.close()
      await cleanup(dir)
    }
  }

  test('★★ 关掉 ⇒ 手写被拒（409 memory_disabled，并说清去哪儿打开）', async () => {
    await withAgent(false, async (url, agentId) => {
      const res = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: '这个仓库用 pnpm' }),
      })
      assert.equal(res.status, 409)
      const body = (await res.json()) as { code: string; error: string }
      assert.equal(body.code, 'memory_disabled')
      assert.match(body.error, /启用记忆/)
    })
  })

  test('★★ 关掉 ⇒ 详情页保存里的记忆差量也被拒（同一个码）', async () => {
    await withAgent(false, async (url, agentId) => {
      const res = await fetch(`${url}/api/agents/${agentId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memory: { add: [{ kind: 'fact', text: 'x' }] } }),
      })
      assert.equal(res.status, 409)
      assert.equal(((await res.json()) as { code: string }).code, 'memory_disabled')
    })
  })

  test('★★ 关掉 ⇒ 「整理成记忆」那条分析 run 起不来', async () => {
    await withAgent(false, async (url, agentId) => {
      const conv = await fetch(`${url}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId, text: '你好' }),
      })
      const { conversation } = (await conv.json()) as { conversation: { id: string } }
      const res = await fetch(`${url}/api/conversations/${conversation.id}/memory-tidy`, {
        method: 'POST',
      })
      assert.equal(res.status, 409)
      assert.equal(((await res.json()) as { code: string }).code, 'memory_disabled')
    })
  })

  test('★★★ 关掉之后**删得掉**（关掉不该让已经记下的东西卡死在里面）', async () => {
    await withAgent(true, async (url, agentId) => {
      const added = await fetch(`${url}/api/agents/${agentId}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: '先记一条' }),
      })
      const { entries } = (await added.json()) as { entries: Array<{ id: string; builtin?: boolean }> }
      // 关掉它
      await fetch(`${url}/api/agents/${agentId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memoryEnabled: false }),
      })
      const del = await fetch(`${url}/api/agents/${agentId}/memory/${entries[0]!.id}`, {
        method: 'DELETE',
      })
      assert.equal(del.status, 200, '删不受开关影响')
      const detail = (await (await fetch(`${url}/api/agents/${agentId}`)).json()) as {
        memory: unknown[]
        memoryEnabled?: boolean
      }
      assert.deepEqual(detail.memory, [])
      assert.equal(detail.memoryEnabled, false, '详情接口要如实带出开关的值')
    })
  })

  test('★★★ 新建的智能体 ⇒ 记忆**默认关**（分批第 259 批）', async () => {
    /**
     * 使用者："除了助手，启用记忆的默认值需要是关闭，包括新建的智能体。"
     *
     * 默认关而不是默认开：记忆会**改变它每一次的回答**，而新建一个智能体时人多半还
     * 不知道要用它干什么。代价也是单向的——关着时只是少一样东西，开着时多一样人没预期的影响。
     */
    const dir = await makeTempDir('memory-default-off')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: false, command: 'claude', cliVersion: null }
        },
        async execute() {
          throw new Error('这个测试不该执行任何 run')
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const created = await fetch(`${d.url}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '默认关测试', instructions: '你是干活的' }),
      })
      const agent = (await created.json()) as { id: string }
      const detail = (await (await fetch(`${d.url}/api/agents/${agent.id}`)).json()) as {
        memoryEnabled?: boolean
      }
      assert.equal(detail.memoryEnabled, false, '新建 ⇒ 记忆关')
      const res = await fetch(`${d.url}/api/agents/${agent.id}/memory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'fact', text: '关着的时候写不进去' }),
      })
      assert.equal(res.status, 409)
      // ★ 例外：首启播种的那条「助手」是开着的（它是天天用的那个）
      const list = (await (await fetch(`${d.url}/api/agents`)).json()) as {
        agents: Array<{ name: string; memoryEnabled?: boolean }>
      }
      const assistant = list.agents.find((a) => a.name === '助手')
      assert.equal(assistant?.memoryEnabled, true, '「助手」保持开')
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })

  test('★★ 老记录（没有这个键）读作**开**——迁移只补一次，之后不再有这种记录', async () => {
    const { store } = fakeStore()
    assert.equal(memoryEnabledOf({}), true, '没有字段 = 开（老工作区不许静默失忆）')
    assert.equal(memoryEnabledOf({ memoryEnabled: false }), false)
    assert.equal(memoryEnabledOf({ memoryEnabled: true }), true)
    // 假的 store 没有 agent 接口，这里只钉"判据本身"，迁移见下面那组
    void store
  })

  test('★★★ 迁移：没字段的显式写成关，但「助手」（默认智能体）保持开，改过的不碰', async () => {
    type Row = { id: string; memoryEnabled?: boolean }
    const rows: Row[] = [
      { id: 'a-assistant' }, // 默认智能体 ⇒ 保持原样（读作开）
      { id: 'a-reviewer' }, // 没有字段 ⇒ 写成关
      { id: 'a-mine', memoryEnabled: true }, // 人自己开的 ⇒ 一个字节都不动
      { id: 'a-off', memoryEnabled: false }, // 已经关了 ⇒ 不动
    ]
    const fake = {
      async getWorkspace() {
        return { id: WS, defaultAgentId: 'a-assistant' }
      },
      async listAgents() {
        return rows as never
      },
      async insertAgent(agent: Row) {
        const i = rows.findIndex((r) => r.id === agent.id)
        if (i >= 0) rows[i] = agent
      },
    } as unknown as Store
    const out = await migrateMemoryEnabledDefaults(fake, WS)
    assert.deepEqual(out.switched, ['a-reviewer'])
    assert.deepEqual(out.keptOn, ['a-assistant'])
    assert.equal(rows.find((r) => r.id === 'a-assistant')?.memoryEnabled, undefined)
    assert.equal(rows.find((r) => r.id === 'a-reviewer')?.memoryEnabled, false)
    assert.equal(rows.find((r) => r.id === 'a-mine')?.memoryEnabled, true)
    // 幂等：再跑一次什么都不做
    const again = await migrateMemoryEnabledDefaults(fake, WS)
    assert.deepEqual(again.switched, [])
  })
})

/**
 * 重复记忆（分批第 250 批）。
 *
 * 使用者问："有检查重复吗？如果之前这项对话有被保存过，还可以被重复保存吗？"
 * 在此之前**可以**——同一段对话整理两次、或手写一条已有的，都会多出一条一模一样的，
 * 把 40 条的预算白白吃掉（而预算就是"还能记住多少件有用的事"）。
 *
 * 三条口径：
 *   ① 归一化只抹**排版差异**（首尾/连续空白、结尾标点），不抹内容；
 *   ② 单条写重复 ⇒ 拒 `duplicate` 并说出**哪一条**已经有了；
 *   ③ 批量/差量里重复 ⇒ **跳过、不整批失败**，但如实报出来（`skipped`）。
 */
describe('重复记忆：同一条不许记两次', () => {
  test('★★ 归一化只抹排版：空白与结尾标点算同一条，换词不算', () => {
    assert.equal(normalizeMemoryText('  这个仓库用 pnpm。 '), normalizeMemoryText('这个仓库用  pnpm'))
    assert.equal(normalizeMemoryText('报告要短！'), normalizeMemoryText('报告要短'))
    assert.notEqual(normalizeMemoryText('用 pnpm'), normalizeMemoryText('用 yarn'))
  })

  test('★★ 写第二遍 ⇒ 拒 duplicate，并带上库里那一条', async () => {
    const { store } = fakeStore()
    const first = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '这个仓库用 pnpm',
      newId: idGen(),
    })
    assert.equal(first.ok, true)
    // 只差排版：多一个句号、多几个空格
    const again = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '  这个仓库用 pnpm。',
      newId: idGen(),
    })
    assert.equal(again.ok, false)
    if (!again.ok) {
      assert.equal(again.code, 'duplicate')
      assert.match(again.error, /已经在/)
      assert.equal(again.existing?.text, '这个仓库用 pnpm')
    }
  })

  test('★★ 删掉的旧条目不挡新的一条（删 = 打时间戳，不是"还占着查重"）', async () => {
    const { store, rows } = fakeStore()
    const first = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '这个仓库用 pnpm',
      newId: idGen(),
    })
    assert.ok(first.ok)
    if (!first.ok) return
    await store.updateMemoryEntry({ ...first.entry, removedAt: 5 })
    const again = await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '这个仓库用 pnpm',
      newId: idGen(),
    })
    assert.equal(again.ok, true, '删过的可以重新记')
    assert.equal(rows.filter((r) => r.removedAt === null).length, 1)
  })

  test('★★★ 差量里重复 ⇒ **跳过而不失败**，并报出 skipped（详情页保存不会因此整次失败）', async () => {
    const { store } = fakeStore()
    await addMemoryEntry(store, {
      workspaceId: WS,
      agentId: AGENT,
      kind: 'fact',
      text: '这个仓库用 pnpm',
      newId: idGen(),
    })
    const applied = await applyMemoryDelta(store, {
      workspaceId: WS,
      agentId: AGENT,
      delta: {
        add: [
          { kind: 'fact', text: '这个仓库用 pnpm。' },
          { kind: 'lesson', text: '别直接改 dist' },
        ],
      },
      newId: idGen(),
    })
    assert.equal(applied.ok, true, '整次保存成功')
    if (!applied.ok) return
    assert.equal(applied.added.length, 1, '只加进去新的那条')
    assert.deepEqual(applied.skipped, ['这个仓库用 pnpm。'])
  })
})
