/**
 * ★ D281：**功能数据与日志分两棵树**——测试里取路径也照这个口径，别再写死 `log/`。
 *
 *  · `db/workspaces/<ws>/collections/<集合>.jsonl`  —— 集合（= 库）
 *  · `logs/workspaces/<ws>/runs/<runId>.jsonl`      —— 消息流（debug 流水）
 *  · `db/workspaces/<ws>/runs/<runId>.json`         —— 这条 run 的结果摘要（功能）
 */
const wsCollections = (d: string, ws: string): string => join(d, 'db', 'workspaces', ws, 'collections')
const wsCollection = (d: string, ws: string, name: string): string =>
  join(wsCollections(d, ws), `${name}.jsonl`)
const wsLogsDir = (d: string, ws: string): string => join(d, 'logs', 'workspaces', ws)
const runLogPath = (d: string, ws: string, runId: string): string =>
  join(wsLogsDir(d, ws), 'runs', `${runId}.jsonl`)

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { IllegalTransitionError } from '@agentdeck/domain'
import {
  agentId,
  chatTurnId,
  conversationId,
  issueId,
  makeAgent,
  makeChatTurn,
  makeConversation,
  makeIssue,
  makeRun,
  makeSkill,
  runId,
  skillId,
  wsId,
} from '@agentdeck/domain/testing'
import type {
  ActionId,
  Artifact,
  AuditRecord,
  BlobRef,
  Issue,
  RunId,
} from '@agentdeck/protocol'
import { FileStore } from './file-store.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

let dir: string
let store: FileStore

const WS = wsId('ws-1')

before(async () => {
  dir = await makeTempDir('store')
  store = await FileStore.open({ dataDir: dir, fsync: false })
  await store.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: '默认', createdAt: Date.now(), updatedAt: Date.now() })
})

after(async () => {
  await store.close()
  await cleanup(dir)
})

/**
 * ★★ D379：**孤儿消息流**（`logs/…/runs/<runId>.jsonl` 里 run 记录已经不在的那些）。
 *
 * 为什么会有这种东西：删 run 时会连带删掉它的消息流（`#deleteRunUnlocked` ④），
 * 但真机上仍然攒出了 **377 个文件 / 103.7 MB** 对不上任何 run 记录的文件——它们
 * 来自更早的删除路径（那会儿还没有这一步）。消息流是"看那一轮发生了什么"的流水，
 * run 记录都没了就没有任何界面会去读它，所以这里补一个**只回收字节**的入口。
 *
 * 判据钉三件事：
 *   ① 记录在的 run 的消息流**一个都不许删**（正在跑的更不许）；
 *   ② run 记录**不许动**（成本统计与审计还要用）；
 *   ③ `dryRun` 只数不删（界面先报"能省多少"）。
 */
describe('★★ D379：孤儿消息流', () => {
  test('★★★ 只删 run 记录已经不在的消息流；记录在的一条都不动，dryRun 只数不删', async () => {
    const alive = makeRun({ id: 'r-alive', workspaceId: WS, agentId: 'a1' })
    await store.insertRun(alive)
    await store.appendRunMessage(alive.id, {
      seq: 0,
      at: Date.now(),
      type: 'status',
      tool: null,
      content: 'ok',
    } as never)

    // 造两个"历史孤儿"：有文件、没有 run 记录（模拟更早的删除路径留下的）
    for (const name of ['r-gone-1', 'r-gone-2']) {
      const path = runLogPath(dir, String(WS), name)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, '{"seq":0}\n', 'utf8')
    }

    const dry = await store.pruneOrphanMessageLogs({ dryRun: true })
    assert.equal(dry.files, 2)
    assert.ok(dry.bytes > 0)
    await access(runLogPath(dir, String(WS), 'r-gone-1')) // dryRun 不删

    const out = await store.pruneOrphanMessageLogs()
    assert.equal(out.files, 2)
    assert.equal(out.bytes, dry.bytes)
    // ① 记录在的 run 的消息流还在
    await access(runLogPath(dir, String(WS), String(alive.id)))
    // ② run 记录一条没动
    assert.ok(await store.getRun(alive.id))
    // 孤儿文件真的没了
    await assert.rejects(() => access(runLogPath(dir, String(WS), 'r-gone-1')))
    await assert.rejects(() => access(runLogPath(dir, String(WS), 'r-gone-2')))
    // ③ 再扫一遍：0 个
    assert.equal((await store.pruneOrphanMessageLogs({ dryRun: true })).files, 0)
  })
})

describe('启动对账的结果摘要候选', () => {
  test('只返回缺失、损坏或老格式的摘要；完整摘要直接跳过', async () => {
    const d = await makeTempDir('outcome-repair')
    const W = wsId('ws-outcome-repair')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({
        executeTemplate: '',
        reviewTemplate: '',
        chatTemplate: '',
        defaultAgentId: null,
        locale: 'zh',
        id: W,
        name: 'w',
        createdAt: 1,
        updatedAt: 1,
      })
      for (const id of ['r-complete', 'r-corrupt', 'r-legacy', 'r-missing']) {
        await s.insertRun(makeRun({ id, workspaceId: W, agentId: 'a1', status: 'completed' }))
      }
      await s.insertRun(makeRun({ id: 'r-active', workspaceId: W, agentId: 'a1', status: 'running' }))
      await s.writeRunOutcome(runId('r-complete'), {
        finalText: '完整',
        taskBlock: null,
        toolCount: 2,
        savedAt: 1,
      })
      await s.writeRunOutcome(runId('r-legacy'), {
        finalText: '老格式',
        taskBlock: null,
        savedAt: 2,
      } as never)
      const runsDir = join(d, 'db', 'workspaces', String(W), 'runs')
      await mkdir(runsDir, { recursive: true })
      await writeFile(join(runsDir, 'r-corrupt.json'), '{', 'utf8')

      assert.deepEqual(
        (await s.listRunsNeedingOutcome(W, 10)).map((run) => run.id),
        ['r-corrupt', 'r-legacy', 'r-missing'],
      )
      assert.deepEqual(
        (await s.listRunsNeedingOutcome(W, 2)).map((run) => run.id),
        ['r-corrupt', 'r-legacy'],
      )
      assert.deepEqual(
        (await s.listRunsNeedingOutcome(W, 10, runId('r-corrupt'))).map((run) => run.id),
        ['r-legacy', 'r-missing'],
      )
      assert.deepEqual(
        (await s.listRunsNeedingOutcome(W, 10, runId('r-legacy'))).map((run) => run.id),
        ['r-missing'],
      )
      await s.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('工作台结果游标', () => {
  function legacyIssue(id: string, over: Partial<Issue> = {}): Issue {
    return {
      id: id as Issue['id'],
      workspaceId: WS,
      title: '历史任务',
      description: '',
      status: 'todo',
      priority: 'none',
      assignee: null,
      labels: [],
      createdAt: 1,
      updatedAt: 4242,
      source: null,
      workDir: null,
      ...over,
    } as Issue
  }

  test('viewed / confirm 写入游标、幂等，并保留 status 与 updatedAt', async () => {
    const d = await makeTempDir('issue-cursor')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await s.insertIssue(
        makeIssue({ id: 'i-cursor', workspaceId: WS, status: 'in_progress', updatedAt: 4242 }),
      )
      await s.insertRun(
        makeRun({
          id: 'r-old',
          workspaceId: WS,
          agentId: 'a1',
          status: 'completed',
          queuedAt: 100,
          finishedAt: 150,
          subject: { type: 'issue', id: 'i-cursor' },
        }),
      )
      await s.insertRun(
        makeRun({
          id: 'r-new',
          workspaceId: WS,
          agentId: 'a1',
          status: 'completed',
          queuedAt: 200,
          finishedAt: 250,
          subject: { type: 'issue', id: 'i-cursor' },
        }),
      )

      assert.equal(await s.markIssueResultViewed('i-cursor' as never, 'r-old' as never), null)
      const seen = await s.markIssueResultViewed('i-cursor' as never, 'r-new' as never)
      assert.equal(seen?.lastSeenExecuteRunId, 'r-new')
      assert.equal(seen?.status, 'in_progress')
      assert.equal(seen?.updatedAt, 4242)
      assert.equal((await s.getIssue('i-cursor' as never))?.updatedAt, 4242)

      const seenAgain = await s.markIssueResultViewed('i-cursor' as never, 'r-new' as never)
      assert.equal(seenAgain?.lastSeenExecuteRunId, 'r-new')
      assert.equal(seenAgain?.updatedAt, 4242)

      const confirmed = await s.confirmIssueResult('i-cursor' as never, 'r-new' as never, 777)
      assert.equal(confirmed?.lastSeenExecuteRunId, 'r-new')
      assert.equal(confirmed?.confirmedExecuteRunId, 'r-new')
      assert.equal(confirmed?.confirmedAt, 777)

      const confirmedAgain = await s.confirmIssueResult(
        'i-cursor' as never,
        'r-new' as never,
        999,
      )
      assert.equal(confirmedAgain?.confirmedAt, 777)

      const after = await s.getIssue('i-cursor' as never)
      assert.equal(after?.status, 'in_progress')
      assert.equal(after?.updatedAt, 4242)
      assert.equal(after?.confirmedExecuteRunId, 'r-new')
      assert.equal(after?.confirmedAt, 777)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('最新 execute 未完成时拒绝确认更早的 completed run', async () => {
    const d = await makeTempDir('issue-cursor-running')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await s.insertIssue(makeIssue({ id: 'i-running', workspaceId: WS }))
      await s.insertRun(
        makeRun({
          id: 'r-done',
          workspaceId: WS,
          agentId: 'a1',
          status: 'completed',
          queuedAt: 100,
          finishedAt: 150,
          subject: { type: 'issue', id: 'i-running' },
        }),
      )
      await s.insertRun(
        makeRun({
          id: 'r-running',
          workspaceId: WS,
          agentId: 'a1',
          status: 'running',
          queuedAt: 200,
          subject: { type: 'issue', id: 'i-running' },
        }),
      )

      assert.equal(await s.markIssueResultViewed('i-running' as never, 'r-done' as never), null)
      assert.equal(
        await s.confirmIssueResult('i-running' as never, 'r-done' as never, 100),
        null,
      )
      assert.equal((await s.getIssue('i-running' as never))?.lastSeenExecuteRunId, null)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('启动迁移按最新 completed execute run 写基线，不改变状态与更新时间', async () => {
    const d = await makeTempDir('issue-cursor-migrate')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await a.insertIssue(
        legacyIssue('i-legacy-done', { status: 'in_progress', updatedAt: 4242 }),
      )
      await a.insertRun(
        makeRun({
          id: 'r-done',
          workspaceId: WS,
          agentId: 'a1',
          status: 'completed',
          queuedAt: 100,
          finishedAt: 150,
          subject: { type: 'issue', id: 'i-legacy-done' },
        }),
      )
      await a.insertRun(
        makeRun({
          id: 'r-open',
          workspaceId: WS,
          agentId: 'a1',
          status: 'running',
          queuedAt: 200,
          subject: { type: 'issue', id: 'i-legacy-done' },
        }),
      )
      await a.insertIssue(legacyIssue('i-legacy-none', { status: 'todo', updatedAt: 5555 }))
      await a.insertRun(
        makeRun({
          id: 'r-none',
          workspaceId: WS,
          agentId: 'a1',
          status: 'running',
          queuedAt: 100,
          subject: { type: 'issue', id: 'i-legacy-none' },
        }),
      )
      await a.close()

      const b = await FileStore.open({ dataDir: d, fsync: false })
      const done = await b.getIssue('i-legacy-done' as never)
      assert.equal(done?.lastSeenExecuteRunId, 'r-done')
      assert.equal(done?.confirmedExecuteRunId, 'r-done')
      assert.equal(done?.confirmedAt, 150)
      assert.equal(done?.status, 'in_progress')
      assert.equal(done?.updatedAt, 4242)

      const none = await b.getIssue('i-legacy-none' as never)
      assert.equal(none?.lastSeenExecuteRunId, null)
      assert.equal(none?.confirmedExecuteRunId, null)
      assert.equal(none?.confirmedAt, null)
      assert.equal(none?.status, 'todo')
      assert.equal(none?.updatedAt, 5555)
      await b.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('Conversation 置顶', () => {
  test('★★ 置顶持久化、多个置顶按 pinnedAt 倒序排最前，取消后回到普通排序', async () => {
    const d = await makeTempDir('conv-pin')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await s.insertConversation(
        makeConversation({ id: 'c-old', workspaceId: WS, createdAt: 100 }),
      )
      await s.insertConversation(
        makeConversation({ id: 'c-talked', workspaceId: WS, createdAt: 100, lastTurnAt: 500 }),
      )
      await s.insertConversation(
        makeConversation({ id: 'c-pin-1', workspaceId: WS, createdAt: 200 }),
      )
      await s.insertConversation(
        makeConversation({ id: 'c-pin-2', workspaceId: WS, createdAt: 300 }),
      )
      assert.deepEqual(
        (await s.listConversations(WS)).map((c) => c.id),
        ['c-talked', 'c-pin-2', 'c-pin-1', 'c-old'],
      )

      // 同一毫秒置顶两项：置顶时间相同时继续按普通排序键（lastTurnAt ?? createdAt）倒序
      await s.updateConversation(conversationId('c-pin-1'), { pinnedAt: 1000 })
      await s.updateConversation(conversationId('c-pin-2'), { pinnedAt: 1000 })
      assert.deepEqual(
        (await s.listConversations(WS)).map((c) => c.id),
        ['c-pin-2', 'c-pin-1', 'c-talked', 'c-old'],
      )

      // 更晚置顶的排到最前
      await s.updateConversation(conversationId('c-old'), { pinnedAt: 2000 })
      assert.deepEqual(
        (await s.listConversations(WS)).map((c) => c.id),
        ['c-old', 'c-pin-2', 'c-pin-1', 'c-talked'],
      )

      // 取消置顶 = pinnedAt 清成 null，回到原来的普通位置
      await s.updateConversation(conversationId('c-old'), { pinnedAt: null })
      assert.deepEqual(
        (await s.listConversations(WS)).map((c) => c.id),
        ['c-pin-2', 'c-pin-1', 'c-talked', 'c-old'],
      )
      await s.close()

      // 重开后置顶状态与顺序都还在
      const reopened = await FileStore.open({ dataDir: d, fsync: false })
      try {
        assert.equal((await reopened.getConversation(conversationId('c-pin-2')))?.pinnedAt, 1000)
        assert.equal((await reopened.getConversation(conversationId('c-old')))?.pinnedAt, null)
        assert.deepEqual(
          (await reopened.listConversations(WS)).map((c) => c.id),
          ['c-pin-2', 'c-pin-1', 'c-talked', 'c-old'],
        )
      } finally {
        await reopened.close()
      }
    } finally {
      await cleanup(d)
    }
  })
})

describe('基本 CRUD 与持久化', () => {
  test('写入 agent / skill / issue 后可读回', async () => {
    const agent = makeAgent({ id: 'a1', workspaceId: WS, skillIds: [makeSkill({ id: 's1' }).id] })
    const skill = makeSkill({ id: 's1', workspaceId: WS, name: 'sec-vuln' })
    const issue = makeIssue({ id: 'i1', workspaceId: WS, title: '改一下' })

    await store.insertAgent(agent)
    await store.insertSkill(skill)
    await store.insertIssue(issue)

    assert.equal((await store.getAgentById(agentId('a1')))?.id, 'a1')
    assert.equal((await store.getSkill(skill.id))?.name, 'sec-vuln')
    assert.equal((await store.getIssue(issue.id))?.title, '改一下')
  })

  test('★ 关闭后重开，数据仍在（append-only 日志回放）', async () => {
    const reopenDir = await makeTempDir('reopen')
    try {
      const a = await FileStore.open({ dataDir: reopenDir, fsync: false })
      await a.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await a.insertAgent(makeAgent({ id: 'persist-me', workspaceId: WS }))
      await a.close()

      const b = await FileStore.open({ dataDir: reopenDir, fsync: false })
      assert.equal((await b.getAgentById(agentId('persist-me')))?.id, 'persist-me')
      await b.close()
    } finally {
      await cleanup(reopenDir)
    }
  })

  test('列表按 id 排序并支持游标分页', async () => {
    const d = await makeTempDir('page')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      for (let i = 0; i < 5; i++) {
        await s.insertIssue(makeIssue({ id: `issue-${i}`, workspaceId: WS }))
      }

      const p1 = await s.listIssues({ workspaceId: WS, limit: 2 })
      assert.equal(p1.items.length, 2)
      assert.notEqual(p1.nextCursor, null)

      const p2 = await s.listIssues({ workspaceId: WS, limit: 2, cursor: p1.nextCursor })
      assert.equal(p2.items.length, 2)
      assert.notEqual(p2.items[0]?.id, p1.items[0]?.id)

      const last = await s.listIssues({ workspaceId: WS, limit: 10 })
      assert.equal(last.nextCursor, null)
      assert.equal(last.items.length, 5)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★ 游标不在结果集里时，翻页必须继续而不是重放第一页', async () => {
    const d = await makeTempDir('cursor-gone')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      // id 有序，于是排序 = id 升序，翻页位置是可预期的
      for (const id of ['a', 'b', 'c', 'd', 'e']) {
        await s.insertIssue(makeIssue({ id, workspaceId: WS }))
      }

      const p1 = await s.listIssues({ workspaceId: WS, limit: 2 })
      assert.deepEqual(p1.items.map((i) => i.id), ['a', 'b'])
      assert.equal(p1.nextCursor, 'b')

      // ⚠️ 这一条**曾经是个假测试**，必须记下来。
      //
      //    原先这里只写了 `transitionIssue('b','todo','done')`，然后照旧
      //    **不带过滤**地翻页。但改状态并没有把 'b' 从列表里拿掉，于是
      //    旧实现（`findIndex(id === 'b') = 1` ⇒ start = 2）同样给出
      //    ['c','d']——**bug 还在，测试照样绿**。
      //
      //    真正能咬住旧实现的形态是"**游标不在候选集里**"。端口没有删除
      //    操作，所以最贴近的可达形态就是加一个把游标排除掉的过滤：
      //    过滤后是 ['a','c','d','e']，旧实现找 'b' 得 -1 ⇒ 起点 0
      //    ⇒ 返回 ['a','c']，正是"回头重放"。
      await s.transitionIssue(issueId('b'), 'todo', 'done')

      const p2 = await s.listIssues({
        workspaceId: WS,
        status: ['todo'],
        limit: 2,
        cursor: 'b',
      })
      assert.deepEqual(
        p2.items.map((i) => i.id),
        ['c', 'd'],
        '必须从游标原本的位置继续，而不是回头重来',
      )
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★ 垃圾游标要么返回空、要么返回全部，绝不静默回头重放', async () => {
    const d = await makeTempDir('cursor-junk')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      for (const id of ['a', 'b', 'c']) {
        await s.insertIssue(makeIssue({ id, workspaceId: WS }))
      }

      // 大于全部 ⇒ 没有"之后"了，返回空并终止翻页
      const beyond = await s.listIssues({ workspaceId: WS, cursor: 'zzzz', limit: 2 })
      assert.deepEqual(beyond.items, [])
      assert.equal(beyond.nextCursor, null, '必须终止，否则调用方会一直问下去')

      // 小于全部 ⇒ 全部都在它之后
      const before = await s.listIssues({ workspaceId: WS, cursor: '0', limit: 2 })
      assert.deepEqual(before.items.map((i) => i.id), ['a', 'b'])
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('issue 支持状态过滤与子串检索（目录管理，FR-ISSUE-09/10）', async () => {
    const d = await makeTempDir('query')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await s.insertIssue(makeIssue({ id: 'i-a', workspaceId: WS, title: '依赖漏洞', status: 'todo' }))
      await s.insertIssue(makeIssue({ id: 'i-b', workspaceId: WS, title: '文档错别字', status: 'done' }))

      const todo = await s.listIssues({ workspaceId: WS, status: ['todo'] })
      assert.deepEqual(todo.items.map((i) => i.id), ['i-a'])

      const searched = await s.listIssues({ workspaceId: WS, search: '漏洞' })
      assert.deepEqual(searched.items.map((i) => i.id), ['i-a'])

      const byAssignee = await s.listIssues({
        workspaceId: WS,
        assigneeId: 'nobody',
      })
      assert.equal(byAssignee.items.length, 0)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })
})

/**
 * 工具包（D40）的读写。
 *
 * 与 skill 是同一套形状（装进来、列出来、按 id 批量取、卸载），所以用例也
 * 逐条对齐；不同的只有两条**工具特有的语义**，都单独钉住了：
 *   · name 只在**一个 workspace 内**唯一 ⇒ 同名 name 跨工作区各有一份是合法的；
 *   · 包内文件与清单**就在记录里**（`files` / `manifest`），所以"重开后还在"
 *     必须连它们一起验，否则会漏掉"只把 id 与 name 存对了"这种半截持久化。
 */
/*
 * ⚠️ 2026-11（D123）：这里原来整块是「工具包（D40）：CRUD 与卸载」——insertTool /
 *   getTool / listTools / listToolsByIds / getToolByName / deleteTool 六条端口在两个
 *   适配器上的行为（同名取一条、跨 workspace、卸载一律放行……）。
 *   工具包随动作能力退场，端口删了，这组用例没有对象，整块删。
 */


describe('★ D226：workspace 登记表是普通 JSON（不是日志）', () => {
  /** 一个最小可用的 workspace 记录。 */
  const ws = (id: string, name = 'w'): Parameters<FileStore['insertWorkspace']>[0] =>
    ({
      executeTemplate: '',
      reviewTemplate: '',
      chatTemplate: '',
      defaultAgentId: null,
      locale: 'zh',
      id: id as never,
      name,
      createdAt: 1,
      updatedAt: 1,
    }) as never

  test('★★ 写的是 workspaces.json（一个数组）；同一条存两次不追加第二行', async () => {
    const d = await makeTempDir('ws-json')
    try {
      const st = await FileStore.open({ dataDir: d, fsync: false })
      await st.insertWorkspace(ws('ws-a', '甲'))
      await st.insertWorkspace(ws('ws-a', '甲改名'))
      await st.close()

      const raw = await readFile(join(d, 'db', 'workspaces.json'), 'utf8')
      const list = JSON.parse(raw) as Array<{ id: string; name: string }>
      assert.equal(list.length, 1, '同一条两次写 ⇒ 文件里仍是一条（覆盖，不是追加）')
      assert.equal(list[0]!.name, '甲改名', '后写的赢')
      // 老的 .jsonl 不该再生成
      await assert.rejects(() => readFile(join(d, 'workspaces.jsonl'), 'utf8'))
    } finally {
      await cleanup(d)
    }
  })

  test('★★ 老 workspaces.jsonl ⇒ 回放成最后状态、迁成 .json，核对通过后**删掉老文件**', async () => {
    const d = await makeTempDir('ws-legacy')
    try {
      await mkdir(join(d, 'workspaces'), { recursive: true })
      /**
       * 老日志的三条：put（首版）→ patch（改 locale）→ put（整条重写）。
       * 回放必须按顺序应用：最后结果 = 最后那条 put。
       */
      const lines = [
        { seq: 1, at: 1, op: 'put', id: 'ws-a', value: ws('ws-a', '首版') },
        { seq: 2, at: 2, op: 'patch', id: 'ws-a', patch: { locale: 'en' } },
        { seq: 3, at: 3, op: 'put', id: 'ws-a', value: { ...ws('ws-a', '最后版本'), locale: 'ja' } },
      ]
      await writeFile(
        join(d, 'workspaces.jsonl'),
        lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
        'utf8',
      )

      const st = await FileStore.open({ dataDir: d, fsync: false })
      const got = await st.getWorkspace('ws-a' as never)
      assert.equal(got?.name, '最后版本')
      assert.equal(got?.locale, 'ja')
      assert.deepEqual(await st.listWorkspaceIds(), ['ws-a'])
      await st.close()

      /*
       * ★ D227：老文件**删掉**（使用者："migrated 文件也清掉"）。删的前提是
       * 新文件回读核对通过——所以这里同时断言"新文件里是最后状态"。
       */
      await assert.rejects(() => readFile(join(d, 'workspaces.jsonl'), 'utf8'))
      await assert.rejects(() => readFile(join(d, 'workspaces.jsonl.migrated'), 'utf8'))
      const list = JSON.parse(await readFile(join(d, 'db', 'workspaces.json'), 'utf8')) as unknown[]
      assert.equal(list.length, 1)
    } finally {
      await cleanup(d)
    }
  })

  test('★★★ 登记表丢了 ⇒ 按 workspaces/ 目录自愈（数据不会"看起来消失"）', async () => {
    const d = await makeTempDir('ws-heal')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace(ws('ws-a', '甲'))
      await a.insertAgent(makeAgent({ id: 'heal-me', workspaceId: 'ws-a' as never }))
      await a.close()

      // 手工删掉登记表：模拟"这份文件丢了/坏了"
      await rm(join(d, 'db', 'workspaces.json'), { force: true })

      const b = await FileStore.open({ dataDir: d, fsync: false })
      /*
       * 不修的话，daemon 会以为"还没有工作区"⇒ 新建一个新 id ⇒ 界面一片空白。
       * 自愈之后：登记表按目录重建，老数据仍然可读（名称回到默认名）。
       */
      assert.deepEqual(await b.listWorkspaceIds(), ['ws-a'])
      assert.equal((await b.getAgentById(agentId('heal-me')))?.id, 'heal-me', '老数据仍然读得到')
      assert.equal((await b.getWorkspace('ws-a' as never))?.name, '默认工作区')
      await b.close()
      // 重建结果已经落盘
      assert.equal(
        (JSON.parse(await readFile(join(d, 'db', 'workspaces.json'), 'utf8')) as unknown[]).length,
        1,
      )
    } finally {
      await cleanup(d)
    }
  })

  test('★ 登记表只坏了一半（盘上还有别的目录）⇒ 缺的那条也补上', async () => {
    const d = await makeTempDir('ws-partial')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace(ws('ws-a', '甲'))
      await a.close()
      // 造一个"盘上有、登记表里没有"的目录（比如另一份数据被拷进来）
      // ★ D281：工作区目录现在在 `db/workspaces/` 下（老位置由启动迁移搬过去）
      await mkdir(join(d, 'db', 'workspaces', 'ws-b'), { recursive: true })

      const b = await FileStore.open({ dataDir: d, fsync: false })
      assert.deepEqual((await b.listWorkspaceIds()).sort(), ['ws-a', 'ws-b'])
      await b.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('★ D227：日志回收（compact 终于有调用点）与迁移留档清理', () => {
  test('★★ 日志"状态少、历史多"时，开库自动压缩一次（只增不减的老毛病）', async () => {
    const d = await makeTempDir('auto-compact')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({
        executeTemplate: '', reviewTemplate: '', chatTemplate: '',
        defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1,
      })
      // 同一个 id 写 250 版：`pendingOps` 250，远大于 max(200, 3×1)
      for (let i = 0; i < 250; i += 1) {
        await a.insertSkill(makeSkill({ id: 's1', workspaceId: WS, name: 'bloat' }))
      }
      await a.close()

      const logs: string[] = []
      const b = await FileStore.open({ dataDir: d, fsync: false, onInfo: (m) => logs.push(m) })
      assert.ok(
        logs.some((l) => l.includes('日志已压缩') && l.includes('skill.jsonl')),
        `开库应当压缩 skill 日志，实际日志：${logs.join(' / ')}`,
      )
      // 物化之后：状态还在（最后一版），快照文件在
      assert.equal((await b.getSkill(skillId('s1')))?.name, 'bloat')
      await access(`${wsCollection(d, String(WS), 'skill')}.snapshot`)
      await b.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★★ `compactNow()`：按一下就能压（给 `POST /api/maintenance/compact` 用），返回省了多少', async () => {
    const d = await makeTempDir('compact-now')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({
        executeTemplate: '', reviewTemplate: '', chatTemplate: '',
        defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1,
      })
      for (let i = 0; i < 250; i += 1) {
        await a.insertSkill(makeSkill({ id: 's1', workspaceId: WS, name: 'bloat' }))
      }
      /*
       * ⚠️ 这一步是这条判据的关键：自动压缩只在**开库时**跑，而现在这个 store 还活着
       *   ——所以这里量的是"运行中能不能安全地压"（活着的 JsonlLog 自己关句柄、写快照、
       *   删日志）。外部脚本改文件会让句柄指向已删除的 inode，那是另一回事。
       */
      const report = await a.compactNow()
      assert.equal(report.length, 1)
      assert.equal(report[0]!.name, 'skill')
      assert.ok(report[0]!.before > 0)
      assert.equal(report[0]!.after, 0, '增量日志被丢弃')
      assert.equal(report[0]!.records, 1, '快照里是 1 条现存记录')
      // 压完还能读能写（句柄自动重建）
      assert.equal((await a.getSkill(skillId('s1')))?.name, 'bloat')
      await a.insertSkill(makeSkill({ id: 's2', workspaceId: WS, name: 'after' }))
      assert.equal((await a.getSkill(skillId('s2')))?.name, 'after')
      // 再按一次：没有可压的了（幂等）
      assert.deepEqual(await a.compactNow(), [])
      await a.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★ 迁移留下的 `.migrated` 档案在开库时清掉（agents/.migrated 是标记，不许动）', async () => {
    const d = await makeTempDir('drop-migrated')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({
        executeTemplate: '', reviewTemplate: '', chatTemplate: '',
        defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1,
      })
      await a.close()
      // 造两份"历史留档" + 一份**标记**（标记必须留着：它挡着重复迁移）
      await writeFile(join(d, 'workflows.json.migrated'), '[]', 'utf8')
      await writeFile(join(d, 'schedules.json.migrated-123'), '[]', 'utf8')
      await mkdir(join(d, 'agents'), { recursive: true })
      await writeFile(join(d, 'agents', '.migrated'), '{"v":1}', 'utf8')

      const logs: string[] = []
      const b = await FileStore.open({ dataDir: d, fsync: false, onInfo: (m) => logs.push(m) })
      await b.close()
      assert.ok(logs.some((l) => l.includes('已清理迁移留档')))
      await assert.rejects(() => readFile(join(d, 'workflows.json.migrated'), 'utf8'))
      await assert.rejects(() => readFile(join(d, 'schedules.json.migrated-123'), 'utf8'))
      // 标记还在
      assert.match(await readFile(join(d, 'agents', '.migrated'), 'utf8'), /v/)
    } finally {
      await cleanup(d)
    }
  })
})

describe('★ D231：目录名 = 名字的 name（id 仍是身份）', () => {
  test('★★ 建目录按名字；`getAgentById` 走索引仍然取得到；改名字不改 id', async () => {
    const d = await makeTempDir('agent-dir-name')
    try {
      const store2 = await FileStore.open({ dataDir: d, fsync: false })
      await store2.insertAgent(
        makeAgent({ id: 'a-1' as never, workspaceId: WS, name: '智能体生成者' }),
      )
      const { readdir } = await import('node:fs/promises')
      const dirs = async (): Promise<string[]> =>
        (await readdir(join(d, 'agents'))).filter((n) => !n.startsWith('.'))
      assert.deepEqual(await dirs(), ['智能体生成者'], '目录名 = 名字')

      // 按 id 取：走内存索引（目录名不再是 id）
      const got = await store2.getAgentById('a-1' as never)
      assert.equal(got?.name, '智能体生成者')
      assert.equal(got?.id, 'a-1', 'id 仍是 ULID（身份没变）')

      // 按名字取：可用的句柄
      const byName = await store2.getAgentByName('智能体生成者')
      assert.equal(byName.kind, 'found')
      assert.equal(byName.kind === 'found' ? byName.agent.id : null, 'a-1')
      assert.equal((await store2.getAgentByName('没这个人')).kind, 'none')

      // 改名 = 只改 name 字段（这一轮还没做目录 rename，所以目录名先不变——由 #dirNameOf 读到旧名）
      await store2.insertAgent(
        makeAgent({ id: 'a-1' as never, workspaceId: WS, name: '改过的名字' }),
      )
      const renamed = await store2.getAgentById('a-1' as never)
      assert.equal(renamed?.name, '改过的名字')
      await store2.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★★ 老盘上的 `agents/<ULID>/` ⇒ 开库时改成 `agents/<名字>/`，**引用一个不动**', async () => {
    const d = await makeTempDir('agent-dir-migrate')
    try {
      const { mkdir, writeFile } = await import('node:fs/promises')
      const legacyId = '01LEGACYULID000000000000000'
      // 造"改之前"的形状：目录名 = ULID
      await mkdir(join(d, 'agents', legacyId), { recursive: true })
      await writeFile(
        join(d, 'agents', legacyId, 'agent.json'),
        JSON.stringify({
          id: legacyId,
          workspaceId: String(WS),
          name: '老写作员',
          skillIds: [],
          env: {},
          createdAt: 1,
          updatedAt: 1,
        }),
        'utf8',
      )
      await writeFile(join(d, 'agents', legacyId, 'instructions.md'), '老指令', 'utf8')

      const infos: string[] = []
      const s1 = await FileStore.open({ dataDir: d, fsync: false, onInfo: (m) => infos.push(m) })
      const { readdir } = await import('node:fs/promises')
      const dirs = async (): Promise<string[]> =>
        (await readdir(join(d, 'agents'))).filter((n) => !n.startsWith('.'))
      assert.deepEqual(await dirs(), ['老写作员'], '目录名变成名字')
      assert.ok(
        infos.some((m) => m.includes('智能体目录名已改为名字')),
        `要打日志：${infos.join(' / ')}`,
      )
      // ★ 关键：id 没变 ⇒ 按 id 仍能取到（历史/槽位/执行者里存的就是它）
      const got = await s1.getAgentById(legacyId as never)
      assert.equal(got?.name, '老写作员')
      assert.equal(got?.instructions, '老指令', 'instructions.md 跟着目录一起搬过去了')
      await s1.close()

      // 幂等：再开一次不再迁（账本记着）
      const s2 = await FileStore.open({ dataDir: d, fsync: false })
      assert.deepEqual(await dirs(), ['老写作员'])
      await s2.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★★ 改名 = 目录跟着搬（D232）：id 不变、旧目录没了、引用解析照旧', async () => {
    const d = await makeTempDir('agent-rename')
    try {
      const infos: string[] = []
      const s1 = await FileStore.open({ dataDir: d, fsync: false, onInfo: (m) => infos.push(m) })
      await s1.insertAgent(makeAgent({ id: 'a-r' as never, workspaceId: WS, name: '甲' }))
      const { readdir } = await import('node:fs/promises')
      const dirs = async (): Promise<string[]> =>
        (await readdir(join(d, 'agents'))).filter((n) => !n.startsWith('.'))
      assert.deepEqual(await dirs(), ['甲'])

      // 改名：同一条记录、只换 name
      await s1.insertAgent(makeAgent({ id: 'a-r' as never, workspaceId: WS, name: '乙' }))
      assert.deepEqual(await dirs(), ['乙'], '目录跟着名字搬')
      assert.equal((await s1.getAgentById('a-r' as never))?.name, '乙')
      assert.equal((await s1.getAgentByName('乙')).kind, 'found')
      assert.equal((await s1.getAgentByName('甲')).kind, 'none', '旧名字不再能查到')
      assert.ok(
        infos.some((m) => m.includes('智能体目录已跟着改名')),
        `改名要说出来：${infos.join(' / ')}`,
      )

      // 关掉重开：索引从磁盘重建，仍然对得上
      await s1.close()
      const s2 = await FileStore.open({ dataDir: d, fsync: false })
      assert.equal((await s2.getAgentById('a-r' as never))?.name, '乙')
      await s2.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★★ 对账：目录名与名字对不上 ⇒ **只报不改**（允许 -2 后缀）', async () => {
    const d = await makeTempDir('agent-reconcile')
    try {
      const s1 = await FileStore.open({ dataDir: d, fsync: false })
      await s1.insertAgent(makeAgent({ id: 'a-x' as never, workspaceId: WS, name: '甲' }))
      await s1.close()

      const { rename } = await import('node:fs/promises')
      await rename(join(d, 'agents', '甲'), join(d, 'agents', '外面改的名字'))

      const infos: string[] = []
      const s2 = await FileStore.open({ dataDir: d, fsync: false, onInfo: (m) => infos.push(m) })
      assert.ok(
        infos.some((m) => m.includes('目录名与名字对不上')),
        `要对账报出来：${infos.join(' / ')}`,
      )
      // 只报不改：目录名原样（数据照旧读得到）
      const { readdir } = await import('node:fs/promises')
      assert.deepEqual(
        (await readdir(join(d, 'agents'))).filter((n) => !n.startsWith('.')),
        ['外面改的名字'],
      )
      assert.equal((await s2.getAgentById('a-x' as never))?.name, '甲')
      await s2.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★ 索引 miss 时自愈：外部把目录改名，按 id 仍然找得到', async () => {
    const d = await makeTempDir('agent-dir-heal')
    try {
      const s1 = await FileStore.open({ dataDir: d, fsync: false })
      await s1.insertAgent(makeAgent({ id: 'a-h' as never, workspaceId: WS, name: '甲' }))
      await s1.close()

      // 外部手改目录名（索引是启动时的缓存，已经过时）
      const { rename } = await import('node:fs/promises')
      await rename(join(d, 'agents', '甲'), join(d, 'agents', '外面改的名字'))

      const s2 = await FileStore.open({ dataDir: d, fsync: false })
      assert.equal((await s2.getAgentById('a-h' as never))?.name, '甲', '靠重扫找回')
      await s2.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('★ D230：迁移账本（`migrations.json`）——判据贵的迁移不再每次启动都扫', () => {
  /** 造一个"老名字"的独有技能目录（大写 SKILL），模拟 D229 之前的盘。 */
  async function plantUpperSkillDir(dir: string, id: string): Promise<void> {
    await mkdir(join(dir, 'agents', id, 'SKILL', 'legacy-skill'), { recursive: true })
    await writeFile(join(dir, 'agents', id, 'SKILL', 'legacy-skill', 'SKILL.md'), '# 老的\n', 'utf8')
    await writeFile(
      join(dir, 'agents', id, 'agent.json'),
      JSON.stringify({ id, workspaceId: String(WS), name: '老', skillIds: [], env: {}, createdAt: 1, updatedAt: 1 }),
      'utf8',
    )
  }
  const hasUpper = (dir: string, id: string): Promise<boolean> =>
    readFile(join(dir, 'agents', id, 'SKILL', 'legacy-skill', 'SKILL.md'), 'utf8').then(
      () => true,
      () => false,
    )

  test('★★ 跑过一次就记账；账本在 ⇒ 第二次启动**不再扫**（新冒出来的老目录也不会被改）', async () => {
    const d = await makeTempDir('mig-ledger')
    try {
      await plantUpperSkillDir(d, 'a-1')
      const infos: string[] = []
      const a = await FileStore.open({ dataDir: d, fsync: false, onInfo: (m) => infos.push(m) })
      await a.close()
      assert.ok(infos.some((m) => m.includes('独有技能目录已改为小写')), '第一次要真的迁')
      assert.equal(await hasUpper(d, 'a-1'), false, '已经改小写')

      const ledger = JSON.parse(await readFile(join(d, 'migrations.json'), 'utf8')) as Record<
        string,
        { v: number; at: number }
      >
      assert.equal(ledger['exclusive-skills-dir-case']?.v, 1, '账本里要有这条')

      /*
       * ★ 这条量的是"跳过"：账本说跑过了，就**不再扫** agents 目录。
       *   所以事后冒出来的 `SKILL/` 不会被改——这正是"启动成本与迁移条数脱钩"的代价，
       *   要重跑就删掉 migrations.json（迁移本身幂等，见下一条）。
       */
      await plantUpperSkillDir(d, 'a-2')
      const b = await FileStore.open({ dataDir: d, fsync: false })
      await b.close()
      assert.equal(await hasUpper(d, 'a-2'), true, '账本说跑过了 ⇒ 不再扫（这条迁移被门住了）')
    } finally {
      await cleanup(d)
    }
  })

  test('★★ 账本被删/坏掉 ⇒ 当作没记过，迁移重跑一遍（幂等是正确性来源，账本只是加速）', async () => {
    const d = await makeTempDir('mig-ledger-lost')
    try {
      await plantUpperSkillDir(d, 'a-1')
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.close()

      // 删掉账本 + 再造一个"老目录"（模拟从备份恢复回来的老数据）
      await rm(join(d, 'migrations.json'), { force: true })
      await plantUpperSkillDir(d, 'a-3')
      const b = await FileStore.open({ dataDir: d, fsync: false })
      await b.close()
      assert.equal(await hasUpper(d, 'a-3'), false, '账本没了 ⇒ 迁移照跑')
      // 账本被重建
      const rebuilt = JSON.parse(await readFile(join(d, 'migrations.json'), 'utf8')) as Record<
        string,
        { v: number }
      >
      assert.equal(rebuilt['exclusive-skills-dir-case']?.v, 1)

      // 坏掉的账本：当空处理 + 要说话，不能让存储打不开
      await writeFile(join(d, 'migrations.json'), '{坏', 'utf8')
      const infos: string[] = []
      const c = await FileStore.open({ dataDir: d, fsync: false, onInfo: (m) => infos.push(m) })
      await c.close()
      assert.ok(
        infos.some((m) => m.includes('迁移账本')),
        `账本坏了要报出来：${infos.join(' / ')}`,
      )
    } finally {
      await cleanup(d)
    }
  })

  test('★★ 判据便宜的迁移**不门住**：账本跑过之后，老数据仍然会被迁（备份恢复的场景）', async () => {
    const d = await makeTempDir('mig-cheap-not-gated')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({
        executeTemplate: '', reviewTemplate: '', chatTemplate: '',
        defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1,
      })
      await a.close()
      assert.ok(await readFile(join(d, 'migrations.json'), 'utf8').then(() => true, () => false),
        '第一次开库会写账本（D229 那条）')

      /*
       * 模拟"账本已经记过之后，又出现一条老格式技能记录"（备份恢复/手工放回）。
       * `skills-to-disk` 的判据是内存里看记录有没有 body——便宜，所以**不门住**，
       * 它应该照常把正文落盘。这条与上一条成对：贵的不扫、便宜的照跑。
       */
      const logDir = wsCollections(d, String(WS))
      await mkdir(logDir, { recursive: true })
      await writeFile(
        join(logDir, 'skill.jsonl'),
        JSON.stringify({
          seq: 1,
          at: 1,
          op: 'put',
          id: 'late-legacy',
          value: {
            id: 'late-legacy',
            workspaceId: String(WS),
            name: 'late-legacy',
            description: '',
            body: '# 迟到的老技能\n',
            source: 'local',
            sourceRef: null,
            verdictSchemaVersion: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        }) + '\n',
        'utf8',
      )
      const b = await FileStore.open({
        dataDir: d,
        fsync: false,
        // 正文落盘：用默认 skillsRoot（<dataDir>/skills）
      })
      const body = await readFile(join(d, 'skills', 'late-legacy', 'SKILL.md'), 'utf8').catch(() => null)
      assert.equal(body, '# 迟到的老技能\n', '便宜判据的迁移不门住 ⇒ 迟到的老记录仍会落盘')
      await b.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('★ 分批第 72 批：listRuns 的 order（"最近的一页"）', () => {
  /*
   * 这个方向是**被一个真 bug 逼出来的**：翻页是"按 id 升序取前 limit 条"，而 run 的
   * id 是 ULID（字典序 = 时间序）⇒ `GET /api/runs`（limit 100）拿到的是**最老的**
   * 100 条。本机实测某工作区 445 条 run：接口返回的最新一条是 45 天前的，最近 45 天
   * 一条都没有；任务看板因此把最近建的任务一律显示成「执行中」。
   *
   * 判据只钉两件事：① desc 给的是**新的那几条**；② desc **不给游标**（它的序是
   * queuedAt，而游标的语义建立在 id 上——混用就会"翻页翻到最老"）。
   */
  const W = wsId('ws-order')

  test('★★★ desc = 新→旧（而 asc 默认仍是老→新，两种都在）', async () => {
    const dir = await makeTempDir('order-desc')
    try {
      const s = await FileStore.open({ dataDir: dir, fsync: false })
      await s.insertWorkspace({
        executeTemplate: '',
        reviewTemplate: '',
        defaultAgentId: null,
        locale: 'zh',
        id: W,
        name: 'W',
        createdAt: 1,
        updatedAt: 1,
      })
      // 故意让 id 与 queuedAt 的顺序**相反**：只按 id 排的实现会把 r-3 当成最新的
      await s.insertRun(makeRun({ id: 'r-1', workspaceId: W, agentId: 'a1', queuedAt: 300 }))
      await s.insertRun(makeRun({ id: 'r-2', workspaceId: W, agentId: 'a1', queuedAt: 200 }))
      await s.insertRun(makeRun({ id: 'r-3', workspaceId: W, agentId: 'a1', queuedAt: 100 }))

      const desc = await s.listRuns({ workspaceId: W, limit: 2, order: 'desc' })
      assert.deepEqual(
        desc.items.map((r) => r.id),
        ['r-1', 'r-2'],
        'desc 必须按 queuedAt 取最新的两条',
      )
      assert.equal(desc.nextCursor, null, 'desc 不翻页（理由见 RunQuery.order）')

      const asc = await s.listRuns({ workspaceId: W, limit: 2 })
      assert.deepEqual(
        asc.items.map((r) => r.id),
        ['r-1', 'r-2'],
        'asc 是 id 升序（现有翻页语义不变）——它与 desc 的差别是判据，不是巧合',
      )
      await s.close()
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 超过 limit 时 desc 给的是**最近的**那几条（这正是 bug 的形状）', async () => {
    const dir = await makeTempDir('order-trunc')
    try {
      const s = await FileStore.open({ dataDir: dir, fsync: false })
      await s.insertWorkspace({
        executeTemplate: '',
        reviewTemplate: '',
        defaultAgentId: null,
        locale: 'zh',
        id: W,
        name: 'W',
        createdAt: 1,
        updatedAt: 1,
      })
      for (let i = 0; i < 150; i += 1) {
        // id 递增 = 时间递增（ULID 的样子），最老的是 r-000
        const id = `r-${String(i).padStart(3, '0')}`
        await s.insertRun(makeRun({ id, workspaceId: W, agentId: 'a1', queuedAt: 1000 + i }))
      }
      const desc = await s.listRuns({ workspaceId: W, limit: 100, order: 'desc' })
      assert.equal(desc.items.length, 100)
      assert.equal(desc.items[0]!.id, 'r-149', '第一条必须是最新的那条')
      assert.ok(
        !desc.items.some((r) => r.id === 'r-000'),
        '★ 最老的那条不该在"最近 100 条"里——旧实现恰恰相反：它只给最老的那些',
      )
      await s.close()
    } finally {
      await cleanup(dir)
    }
  })
})

describe('CAS 状态转移（端口的支点）', () => {
  const RID = runId('run-cas')

  test('前态匹配 ⇒ 转移成功', async () => {
    await store.insertRun(makeRun({ id: 'run-cas', workspaceId: WS, agentId: 'a1' }))
    assert.equal(await store.transitionRun(RID, 'queued', 'dispatched'), true)
    assert.equal((await store.getRun(RID))?.status, 'dispatched')
  })

  test('★ 前态不匹配 ⇒ 返回 false，且**不写入**', async () => {
    assert.equal(await store.transitionRun(RID, 'queued', 'dispatched'), false)
    assert.equal((await store.getRun(RID))?.status, 'dispatched', '状态不应被改动')
  })

  test('可以携带 patch（绝对赋值）', async () => {
    assert.equal(
      await store.transitionRun(RID, 'dispatched', 'running', {
        startedAt: 123,
        workDir: '/tmp/x',
      }),
      true,
    )
    const run = await store.getRun(RID)
    assert.equal(run?.startedAt, 123)
    assert.equal(run?.workDir, '/tmp/x')
  })

  test('★ 非法转移当场抛错，而不是写进一个非法状态', async () => {
    await assert.rejects(
      () => store.transitionRun(RID, 'running', 'queued'),
      (err: unknown) => {
        assert.ok(err instanceof IllegalTransitionError)
        return true
      },
    )
    assert.equal((await store.getRun(RID))?.status, 'running', '状态不应被改动')
  })

  test('终态没有出边——重试必须新建 run（DR-3）', async () => {
    assert.equal(await store.transitionRun(RID, 'running', 'completed', { finishedAt: 200 }), true)
    await assert.rejects(() => store.transitionRun(RID, 'completed', 'running'))
  })

  test('不存在的 run ⇒ false（不抛）', async () => {
    assert.equal(await store.transitionRun(runId('nope'), 'queued', 'dispatched'), false)
  })
})

describe('工作目录串行化（D20）', () => {
  test('★ 同一目录被占用时可被查出——这是 waiting_local_directory 的依据', async () => {
    const d = await makeTempDir('workdir')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await s.insertRun(
        makeRun({ id: 'r-hold', workspaceId: WS, agentId: 'a1', status: 'running', workDir: '/repo' }),
      )

      const held = await s.findRunHoldingWorkDir('/repo')
      assert.equal(held?.id, 'r-hold')

      // 排除自己时不算占用（自己当然占着）
      assert.equal(await s.findRunHoldingWorkDir('/repo', runId('r-hold')), null)
      // 别的目录不算
      assert.equal(await s.findRunHoldingWorkDir('/other'), null)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('已终态的 run 不再占用目录', async () => {
    const d = await makeTempDir('workdir2')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await s.insertRun(
        makeRun({ id: 'r-done', workspaceId: WS, agentId: 'a1', status: 'completed', workDir: '/repo' }),
      )
      assert.equal(await s.findRunHoldingWorkDir('/repo'), null)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('同一 (subject, agent) 不自竞争（INV-17）', () => {
  test('查出仍在进行的 run', async () => {
    const d = await makeTempDir('selfrace')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await s.insertRun(
        makeRun({
          id: 'r1',
          workspaceId: WS,
          agentId: 'a1',
          status: 'running',
          subject: { type: 'issue', id: 'i1' },
        }),
      )

      const found = await s.findActiveRunForSubjectAgent(
        { type: 'issue', id: 'i1' },
        agentId('a1'),
      )
      assert.equal(found?.id, 'r1')

      // 不同 agent 不算自竞争
      assert.equal(
        await s.findActiveRunForSubjectAgent({ type: 'issue', id: 'i1' }, agentId('a2')),
        null,
      )
      // 不同对象不算
      assert.equal(
        await s.findActiveRunForSubjectAgent({ type: 'issue', id: 'i2' }, agentId('a1')),
        null,
      )
      await s.close()
    } finally {
      await cleanup(d)
    }
  })
})

/*
 * ⚠️ 2026-11（D125）：这里原来有一整组「report 去重键（FR-REPORT-03 —— 平台侧的
 *   正确性保证）」用例（两条：同去重键第二次写入返回 false、去重索引重开后仍有效）。
 *   报告摄取整条链退场 ⇒ store 上不再有 report 的写入/去重，整组删掉。
 */


/*
 * ⚠️ 2026-11（D123）：这里原来整块是「动作幂等键（FR-ACTION-03）」——同一判决重放时
 *   同一动作不重复执行（`findActionIdByIdempotency` / `rememberIdempotency`）。
 *   动作记录退场之后没有要幂等的东西，端口与方法一起删，用例整块删。
 */


describe('消息流（FR-BRIDGE-18）', () => {
  test('★ seq 单调递增，since 补齐不依赖时间戳', async () => {
    const d = await makeTempDir('messages')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      const rid = runId('r-msg')
      await s.insertRun(makeRun({ id: 'r-msg', workspaceId: WS, agentId: 'a1' }))

      for (let seq = 0; seq < 5; seq++) {
        await s.appendRunMessage(rid, {
          seq,
          type: 'text',
          tool: null,
          content: `m${seq}`,
          input: null,
          output: null,
          outputTruncated: false,
          at: 1000, // ★ 故意用同一时间戳：补齐必须靠 seq，不能靠时间
        })
      }

      assert.equal(await s.lastRunMessageSeq(rid), 4)
      const all = await s.listRunMessages(rid)
      assert.deepEqual(all.map((m) => m.content), ['m0', 'm1', 'm2', 'm3', 'm4'])

      const tail = await s.listRunMessages(rid, 2)
      assert.deepEqual(tail.map((m) => m.content), ['m3', 'm4'])
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('重开后 lastSeq 被正确恢复', async () => {
    const d = await makeTempDir('messages2')
    try {
      const rid = runId('r-msg2')
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await a.insertRun(makeRun({ id: 'r-msg2', workspaceId: WS, agentId: 'a1' }))
      await a.appendRunMessage(rid, {
        seq: 7,
        type: 'status',
        tool: null,
        content: 'x',
        input: null,
        output: null,
        outputTruncated: false,
        at: 1,
      })
      await a.close()

      const b = await FileStore.open({ dataDir: d, fsync: false })
      assert.equal(await b.lastRunMessageSeq(rid), 7)
      await b.close()
    } finally {
      await cleanup(d)
    }
  })

  test('给不存在的 run 追加消息 ⇒ 报错（不静默丢弃）', async () => {
    await assert.rejects(() => store.lastRunMessageSeq(runId('ghost')))
  })
})

describe('内容寻址 blob', () => {
  test('★ 同一内容重复写入得到同一个引用（天然幂等）', async () => {
    const enc = new TextEncoder()
    const ref1 = await store.putBlob(enc.encode('hello'))
    const ref2 = await store.putBlob(enc.encode('hello'))
    assert.equal(ref1, ref2)
    assert.match(ref1, /^sha256:[0-9a-f]{64}$/)

    const ref3 = await store.putBlob(enc.encode('world'))
    assert.notEqual(ref1, ref3)
  })

  test('读回内容一致，未知引用返回 null', async () => {
    const enc = new TextEncoder()
    const text = '内容 with utf8 ✨'
    const ref = await store.putBlob(enc.encode(text))
    const back = await store.getBlob(ref)
    assert.equal(back && Buffer.from(back).toString('utf8'), text)
    assert.equal(await store.hasBlob(ref), true)

    const ghost = `sha256:${'0'.repeat(64)}` as typeof ref
    assert.equal(await store.getBlob(ghost), null)
    assert.equal(await store.hasBlob(ghost), false)
  })

  /*
   * ⚠️ 2026-11（D125）：这里原来有一条「report 的快照可直接按内容寻址取回」。
   *   报告本身退场了，但它守的那件事（`blobRef` 指向的内容能取回）**属于 blob
   *   层**，与 report 无关——上面那条 `getBlob` / `hasBlob` 的用例仍在守它。
   */
})

describe('审计链（FR-AUDIT-01）', () => {
  test('按 run 取回审计记录，且不含 skill 指纹字段', async () => {
    const d = await makeTempDir('audit')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      const rid = runId('r-audit')
      await s.insertRun(makeRun({ id: 'r-audit', workspaceId: WS, agentId: 'a1' }))

      await s.appendAudit({
        id: 'aud-1' as never,
        workspaceId: WS,
        runId: rid,
        subject: { type: 'issue', id: 'i1' },
        inputBlobRefs: [],
        skillRefs: [{ id: makeSkill({ id: 's1' }).id, name: 'sec-vuln', source: 'local' }],
        runtimeDescriptorKey: 'claude',
        cliVersion: '2.1.220',
        modelId: 'claude-sonnet-4-5',
        promptHash: 'abc',
        argvRedacted: ['claude', '-p', '--output-format', 'stream-json'],
        verdictId: null,
        actionIds: [],
        queuedAt: 1,
        startedAt: 2,
        finishedAt: 3,
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          costUsdMicros: 1234,
          costSource: 'provider',
        },
      })

      const audits = await s.listAuditsByRun(rid)
      assert.equal(audits.length, 1)
      assert.equal(audits[0]?.skillRefs[0]?.name, 'sec-vuln')
      // 成本用整数微美元，避免浮点漂移
      assert.equal(audits[0]?.usage?.costUsdMicros, 1234)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('压缩（compaction）', () => {
  test('★ 压缩后重开，数据完整——先落快照再丢日志', async () => {
    const d = await makeTempDir('compact')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      for (let i = 0; i < 5; i++) {
        await a.insertIssue(makeIssue({ id: `ci-${i}`, workspaceId: WS }))
      }
      await a.transitionIssue(
        (await a.listIssues({ workspaceId: WS })).items[0]!.id,
        'todo',
        'in_progress',
      )
      await a.compact()
      await a.close()

      const b = await FileStore.open({ dataDir: d, fsync: false })
      const all = await b.listIssues({ workspaceId: WS })
      assert.equal(all.items.length, 5)
      assert.equal(all.items.filter((i) => i.status === 'in_progress').length, 1)
      await b.close()
    } finally {
      await cleanup(d)
    }
  })

  test('压缩后继续写入，再重开仍完整', async () => {
    const d = await makeTempDir('compact2')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      await a.insertIssue(makeIssue({ id: 'before', workspaceId: WS }))
      await a.compact()
      await a.insertIssue(makeIssue({ id: 'after', workspaceId: WS }))
      await a.close()

      const b = await FileStore.open({ dataDir: d, fsync: false })
      const all = await b.listIssues({ workspaceId: WS })
      assert.deepEqual(
        all.items.map((i) => i.id).sort(),
        ['after', 'before'],
      )
      await b.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('deleteRun：删掉一条 run 连同它派生的一切', () => {
  /** 造一条"完整"的 run：有消息流、有引用它的对话轮次、有 verdict/action/artifact/audit。 */
  async function seedFullRun(s: FileStore, id: string) {
    const rid = runId(id)
    const agent = makeAgent({ id: 'a1', workspaceId: WS })
    await s.insertAgent(agent)
    await s.insertRun(makeRun({ id, workspaceId: WS, agentId: 'a1', status: 'completed' }))
    // 消息流：先写一条再读，保证 `runs/<id>/messages.jsonl` 真的落盘
    await s.appendRunMessage(rid, {
      seq: 0,
      type: 'text',
      tool: null,
      content: 'm0',
      input: null,
      output: null,
      outputTruncated: false,
      at: 1000,
    })
    // 对话：两个轮次，只有一个引用这条 run
    const convId = conversationId('c1')
    await s.insertConversation(makeConversation({ id: 'c1', workspaceId: WS, turnCount: 2 }))
    await s.insertChatTurn(
      makeChatTurn({ id: 't1', conversationId: 'c1', workspaceId: WS, seq: 1, runId: rid }),
    )
    await s.insertChatTurn(
      makeChatTurn({ id: 't2', conversationId: 'c1', workspaceId: WS, seq: 2, runId: null }),
    )
    // ⚠️ 2026-11（D125）：这里原来还插一条**判决记录**（`insertVerdict`），用来
    //    验证"删 run 会连带删判决"。判决退场之后端口上没有判决，`deleteRun` 也
    //    不再动那份老日志（见实现处说明）——这一行随之删。
    // ⚠️ 2026-11（D123）：更早之前这里还插过一条**动作记录**（`insertAction`）。
    await s.insertArtifact({
      id: 'art1' as Artifact['id'],
      workspaceId: WS,
      runId: rid,
      kind: 'document',
      summary: '产出',
      blobRef: `sha256:${'a'.repeat(64)}` as BlobRef,
      createdAt: 1,
    })
    // 审计：**必须保留**（可追溯性是"发生过什么"的不可变历史）
    await s.appendAudit({
      id: 'aud1' as AuditRecord['id'],
      workspaceId: WS,
      runId: rid,
      subject: { type: 'issue', id: 'i1' },
      inputBlobRefs: [],
      skillRefs: [],
      runtimeDescriptorKey: 'claude',
      cliVersion: '1',
      modelId: null,
      promptHash: null,
      argvRedacted: ['claude'],
      verdictId: null,
      actionIds: [],
      queuedAt: 1,
      startedAt: null,
      finishedAt: null,
      usage: null,
    })
    return { rid, convId }
  }

  test('删掉一条孤立 run：返回 true、记录没了、消息流文件没了；再删一次返回 false（幂等，不是错误）', async () => {
    const d = await makeTempDir('delrun-1')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      const rid = runId('r-iso')
      await s.insertRun(makeRun({ id: 'r-iso', workspaceId: WS, agentId: 'a1', status: 'failed' }))
      await s.appendRunMessage(rid, {
        seq: 0,
        type: 'text',
        tool: null,
        content: 'm0',
        input: null,
        output: null,
        outputTruncated: false,
        at: 1000,
      })

      assert.equal(await s.deleteRun(rid), true)
      assert.equal(await s.getRun(rid), null)
      // run 已不存在：listRunMessages 在 run 缺失时抛错（与"run 还在但没消息"区分）
      await assert.rejects(() => s.listRunMessages(rid), /找不到 run/)
      // 消息流文件真的从磁盘上没了
      await assert.rejects(
        access(runLogPath(d, String(WS), 'r-iso')),
        (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
      )
      // 第二次删：本来就没有，不是错误
      assert.equal(await s.deleteRun(rid), false)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★ 连带删除：引用它的对话轮次删掉、另一个轮次与对话保留、turnCount 重算', async () => {
    const { rid, convId } = await seedFullRun(store, 'r-full')
    assert.equal((await store.getConversation(convId))?.turnCount, 2)

    assert.equal(await store.deleteRun(rid), true)

    // run 本体没了
    assert.equal(await store.getRun(rid), null)
    // 引用它的那轮没了、没引用它的那轮还在
    const turns = await store.listChatTurns(convId)
    assert.deepEqual(
      turns.map((t) => t.id),
      [chatTurnId('t2')],
    )
    // turnCount 重算成 1（冗余字段不许留在旧值上）
    assert.equal((await store.getConversation(convId))?.turnCount, 1)
  })

  test('★ 连带删除：artifact 删掉；审计记录保留', async () => {
    const { rid } = await seedFullRun(store, 'r-full2')
    assert.equal(await store.deleteRun(rid), true)

    /*
     * ⚠️ 2026-11（D125）：这里原来还有一条 `listVerdictsByRun(rid) === []`——判决
     *   随 run 一起删。判决退场之后端口上没有它，那份老日志也不再被打开（见
     *   `deleteRun` 的实现注释：老判决留在磁盘上，但没有读者会遇到悬空引用）。
     */
    assert.deepEqual(await store.listArtifactsByRun(rid), [])
    // 审计是"发生过什么"的不可变历史：run 删了它也得读得到
    const audits = await store.listAuditsByRun(rid)
    assert.equal(audits.length, 1)
    assert.equal(audits[0]!.id, 'aud1')
  })

  test('★ 孤立对话（没有轮次引用这条 run）不受影响', async () => {
    const d = await makeTempDir('delrun-2')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })
      const rid = runId('r-orphan')
      await s.insertRun(makeRun({ id: 'r-orphan', workspaceId: WS, agentId: 'a1', status: 'completed' }))
      const convId = conversationId('c2')
      await s.insertConversation(makeConversation({ id: 'c2', workspaceId: WS, turnCount: 1 }))
      await s.insertChatTurn(
        makeChatTurn({ id: 't3', conversationId: 'c2', workspaceId: WS, seq: 1, runId: runId('other') }),
      )

      await s.deleteRun(rid)
      // 不引用这条 run 的对话原样保留
      assert.deepEqual(
        (await s.listChatTurns(convId)).map((t) => t.id),
        [chatTurnId('t3')],
      )
      assert.equal((await s.getConversation(convId))?.turnCount, 1)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })
})

describe('deleteIssue：删掉一条任务连同挂它名下的一切', () => {
  test('★ 删任务 = 执行 run + 审核链 run + 评论 + issue 本体一起删；审计保留；聊天 run 不碰', async () => {
    const d = await makeTempDir('delissue-1')
    try {
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({ executeTemplate: '', reviewTemplate: '', chatTemplate: '', defaultAgentId: null, locale: 'zh', id: WS, name: 'w', createdAt: 1, updatedAt: 1 })

      // 任务 + 评论
      await s.insertIssue(makeIssue({ id: 'i-del', workspaceId: WS, title: '要删的任务' }))
      await s.insertComment({
        id: 'c1' as never,
        workspaceId: WS,
        issueId: 'i-del' as never,
        authorType: 'member' as const,
        authorId: 'me',
        type: 'comment' as const,
        content: '评论',
        createdAt: 1,
      })

      // 执行 run（subject = issue）→ 审核 run（subject = 执行 run）
      const execId = runId('r-exec')
      await s.insertRun(
        makeRun({
          id: 'r-exec',
          workspaceId: WS,
          agentId: 'a1',
          status: 'completed',
          subject: { type: 'issue', id: 'i-del' },
          trigger: 'assignment',
        }),
      )
      await s.appendRunMessage(execId, {
        seq: 0,
        type: 'text',
        tool: null,
        content: 'm0',
        input: null,
        output: null,
        outputTruncated: false,
        at: 1000,
      })
      await s.insertRun(
        makeRun({
          id: 'r-review',
          workspaceId: WS,
          agentId: 'a1',
          status: 'completed',
          subject: { type: 'run', id: 'r-exec' },
          trigger: 'assignment',
          kind: 'review',
        }),
      )

      // 聊天 run（subject = conversation）——删任务**不能**碰它
      await s.insertRun(
        makeRun({
          id: 'r-chat',
          workspaceId: WS,
          agentId: 'a1',
          status: 'completed',
          subject: { type: 'conversation', id: 'c-chat' },
          trigger: 'chat',
        }),
      )

      // 审计（挂在执行 run 上）：保留
      await s.appendAudit({
        id: 'aud-del' as AuditRecord['id'],
        workspaceId: WS,
        runId: execId,
        subject: { type: 'issue', id: 'i-del' },
        inputBlobRefs: [],
        skillRefs: [],
        runtimeDescriptorKey: 'claude',
        cliVersion: '1',
        modelId: null,
        promptHash: null,
        argvRedacted: ['claude'],
        verdictId: null,
        actionIds: [],
        queuedAt: 1,
        startedAt: null,
        finishedAt: null,
        usage: null,
      })

      assert.equal(await s.deleteIssue(issueId('i-del')), true)

      assert.equal(await s.getIssue(issueId('i-del')), null)
      assert.deepEqual(await s.listComments(issueId('i-del')), [])
      assert.equal(await s.getRun(execId), null)
      assert.equal(await s.getRun(runId('r-review')), null)
      // 消息流文件也删了
      await assert.rejects(
        access(runLogPath(d, String(WS), 'r-exec')),
        (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
      )
      // 聊天 run 安然无恙
      assert.ok(await s.getRun(runId('r-chat')))
      // 审计保留
      assert.equal((await s.listAuditsByRun(execId)).length, 1)
      await s.close()
    } finally {
      await cleanup(d)
    }
  })

  test('★ 不存在的任务返回 false（幂等，不是错误）', async () => {
    assert.equal(await store.deleteIssue(issueId('nope')), false)
  })
})

// ══════════════════════════════════════════════════════════════════
// 技能内容落盘（2026-10）
// ══════════════════════════════════════════════════════════════════
//
// 改动的要点：技能正文 + 支持文件**存成真文件**放在 `<skillsRoot>/<name>/`，
// `skill.jsonl` 退化成索引（只留元数据）。**磁盘为准**——改文件就生效。
// ⚠️ **没有例外**（2026-10）：`localdir:` 那类也一律落盘（那条例外已随"本地技能
//    目录改成显式安装"撤掉，见 D73）。
describe('技能内容落盘：正文与支持文件存成真文件', () => {
  const WS2 = wsId('ws-skilldisk')
  const skillLogPath = (d: string): string => wsCollection(d, WS2, 'skill')

  async function openStore(): Promise<{ d: string; s: FileStore }> {
    const d = await makeTempDir('skilldisk')
    const s = await FileStore.open({ dataDir: d, fsync: false })
    await s.insertWorkspace({
      executeTemplate: '',
      reviewTemplate: '',
      chatTemplate: '',
      defaultAgentId: null,
      locale: 'zh',
      id: WS2,
      name: 'w',
      createdAt: 1,
      updatedAt: 1,
    })
    return { d, s }
  }

  async function exists(p: string): Promise<boolean> {
    try {
      await access(p)
      return true
    } catch {
      return false
    }
  }

  /** 从 skill.jsonl 里取某条 id **最后一次** put 的 value（索引记录）。 */
  async function rawRecord(d: string, id: string): Promise<Record<string, unknown>> {
    const raw = await readFile(skillLogPath(d), 'utf8')
    const rec = raw
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { op: string; id: string; value?: Record<string, unknown> })
      .filter((e) => e.op === 'put' && e.id === id)
      .at(-1)?.value
    assert.ok(rec, `skill.jsonl 里应有 ${id} 的 put 记录`)
    return rec
  }

  test('★ 装一条 ⇒ 文件真落在 <skillsRoot>/<name>/，记录里没有 body/files', async () => {
    const { d, s } = await openStore()
    try {
      await s.insertSkill(
        makeSkill({
          id: 'sk1',
          workspaceId: WS2,
          name: 'pptx',
          body: '# 幻灯片\n正文',
          files: { 'ref/note.md': '支持文件' },
        }),
      )

      assert.equal(await readFile(join(d, 'skills', 'pptx', 'SKILL.md'), 'utf8'), '# 幻灯片\n正文')
      assert.equal(await readFile(join(d, 'skills', 'pptx', 'ref', 'note.md'), 'utf8'), '支持文件')

      const rec = await rawRecord(d, 'sk1')
      assert.equal(rec['body'], undefined, '索引记录不该留正文')
      assert.equal(rec['files'], undefined, '索引记录不该留支持文件')
      assert.equal(rec['name'], 'pptx', '元数据仍在记录里')
    } finally {
      await s.close()
      await cleanup(d)
    }
  })

  test('读回：正文与支持文件从磁盘补回来（getSkill 与 listSkills 都是）', async () => {
    const { d, s } = await openStore()
    try {
      const skill = makeSkill({
        id: 'sk2',
        workspaceId: WS2,
        name: 'research',
        body: '正文A',
        files: { 'a.md': 'x' },
      })
      await s.insertSkill(skill)

      const got = await s.getSkill(skill.id)
      assert.equal(got?.body, '正文A')
      assert.deepEqual(got?.files, { 'a.md': 'x' })

      const listed = (await s.listSkills(WS2)).find((x) => x.id === 'sk2')
      assert.equal(listed?.body, '正文A')
      assert.deepEqual(listed?.files, { 'a.md': 'x' })
    } finally {
      await s.close()
      await cleanup(d)
    }
  })

  test('★★ 磁盘为准：手改 SKILL.md ⇒ 再读回来是改后的内容', async () => {
    const { d, s } = await openStore()
    try {
      const skill = makeSkill({ id: 'sk3', workspaceId: WS2, name: 'editme', body: '旧内容' })
      await s.insertSkill(skill)
      // 直接改盘上的文件——这正是"使用者改技能"的路径
      await writeFile(join(d, 'skills', 'editme', 'SKILL.md'), '新内容', 'utf8')
      assert.equal((await s.getSkill(skill.id))?.body, '新内容')
    } finally {
      await s.close()
      await cleanup(d)
    }
  })

  test('卸载 ⇒ 记录与目录都没了', async () => {
    const { d, s } = await openStore()
    try {
      const skill = makeSkill({ id: 'sk4', workspaceId: WS2, name: 'gone', body: 'x' })
      await s.insertSkill(skill)
      assert.ok(await exists(join(d, 'skills', 'gone')))

      assert.equal(await s.deleteSkill(skill.id), true)
      assert.equal(await s.getSkill(skill.id), null)
      assert.equal(await exists(join(d, 'skills', 'gone')), false, '目录也要删掉')
    } finally {
      await s.close()
      await cleanup(d)
    }
  })

  test('★ 老记录（带 body、盘上无目录）⇒ open 时迁移落盘并重写成索引', async () => {
    const d = await makeTempDir('skilldisk')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({
        executeTemplate: '',
        reviewTemplate: '',
        chatTemplate: '',
        defaultAgentId: null,
        locale: 'zh',
        id: WS2,
        name: 'w',
        createdAt: 1,
        updatedAt: 1,
      })
      await a.close()

      // 直接写一条**老式**记录（正文藏在记录里、盘上没有目录）——模拟升级前的数据
      const old = makeSkill({ id: 'sk-old', workspaceId: WS2, name: 'legacy', body: '# 老正文' })
      await mkdir(dirname(skillLogPath(d)), { recursive: true })
      await writeFile(
        skillLogPath(d),
        `${JSON.stringify({ seq: 1, at: 1, op: 'put', id: old.id, value: old })}\n`,
        'utf8',
      )

      const b = await FileStore.open({ dataDir: d, fsync: false })
      try {
        // 迁移：正文落盘 + 记录重写
        assert.equal(await readFile(join(d, 'skills', 'legacy', 'SKILL.md'), 'utf8'), '# 老正文')
        assert.equal((await rawRecord(d, 'sk-old'))['body'], undefined, '迁移后记录不该留正文')
        // 再读走磁盘
        assert.equal((await b.getSkill(skillId('sk-old')))?.body, '# 老正文')
      } finally {
        await b.close()
      }

      // 幂等：再开一次不再改（记录里已无正文，直接跳过）
      const c = await FileStore.open({ dataDir: d, fsync: false })
      try {
        assert.equal((await c.getSkill(skillId('sk-old')))?.body, '# 老正文')
      } finally {
        await c.close()
      }
    } finally {
      await cleanup(d)
    }
  })

  test('★★ 老的 `localdir:` 记录（带 body）⇒ 迁移落盘、记录转索引（不再有例外）', async () => {
    const d = await makeTempDir('skilldisk-localdir-legacy')
    try {
      const a = await FileStore.open({ dataDir: d, fsync: false })
      await a.insertWorkspace({
        executeTemplate: '',
        reviewTemplate: '',
        chatTemplate: '',
        defaultAgentId: null,
        locale: 'zh',
        id: WS2,
        name: 'w',
        createdAt: 1,
        updatedAt: 1,
      })
      await a.close()

      // 直接写一条**老式**记录：`localdir:` 来源，正文藏在记录里、盘上没有目录
      // ——模拟"本地技能目录改成显式安装"之前落库的数据。
      const old = makeSkill({
        id: 'sk-l',
        workspaceId: WS2,
        name: 'local-one',
        source: 'local',
        sourceRef: 'localdir:/home/u/.claude/skills/local-one',
        body: '本地正文',
      })
      await mkdir(dirname(skillLogPath(d)), { recursive: true })
      await writeFile(
        skillLogPath(d),
        `${JSON.stringify({ seq: 1, at: 1, op: 'put', id: old.id, value: old })}\n`,
        'utf8',
      )

      const b = await FileStore.open({ dataDir: d, fsync: false })
      try {
        // ★ 迁移：`localdir:` 不再例外，正文落盘 + 记录重写成索引
        assert.equal(
          await readFile(join(d, 'skills', 'local-one', 'SKILL.md'), 'utf8'),
          '本地正文',
          '★ localdir 记录也要落盘（改动前它是不落盘的）',
        )
        assert.equal((await rawRecord(d, 'sk-l'))['body'], undefined, '迁移后记录不该留正文')
        assert.equal((await b.getSkill(skillId('sk-l')))?.body, '本地正文', '读回走磁盘')
      } finally {
        await b.close()
      }
    } finally {
      await cleanup(d)
    }
  })

  test('手删目录 ⇒ 读回正文空（由注入侧守卫把它变成响亮失败）', async () => {
    const { d, s } = await openStore()
    try {
      const skill = makeSkill({ id: 'sk5', workspaceId: WS2, name: 'deleted', body: 'x' })
      await s.insertSkill(skill)
      await rm(join(d, 'skills', 'deleted'), { recursive: true, force: true })
      // 记录还在、内容没了 ⇒ 正文空；不在这里报错（读路径无副作用），
      // 由 agent-core 的 writeSkill 空正文守卫拦下
      assert.equal((await s.getSkill(skill.id))?.body, '')
    } finally {
      await s.close()
      await cleanup(d)
    }
  })
})

// ─────────────────────────────────────────────────────────────
// 双根（D80）：`source: 'mine'` 落提炼根 `skills-mine/`，与安装根物理分离
// ─────────────────────────────────────────────────────────────
//
// 设计定稿（`docs/design/skill-crystallization.md` §1.1）：
// "不应该把安装的 skill 和我自己提炼的 skill 混在一起"——提炼的落
// `<skillsMineRoot>/<name>/`，读回走同一个根，删除也走同一个根。
// 安装根（`skillsRoot`）不受影响：安装的照旧落那边。
describe('技能双根（D80）：mine 落提炼根，与安装根分离', () => {
  const WS3 = wsId('ws-mine')
  const mineLogPath = (d: string): string => wsCollection(d, WS3, 'skill')

  async function openStore(): Promise<{ d: string; s: FileStore }> {
    const d = await makeTempDir('mine-root')
    const s = await FileStore.open({ dataDir: d, fsync: false })
    await s.insertWorkspace({
      executeTemplate: '',
      reviewTemplate: '',
      chatTemplate: '',
      defaultAgentId: null,
      locale: 'zh',
      id: WS3,
      name: 'w',
      createdAt: 1,
      updatedAt: 1,
    })
    return { d, s }
  }

  test('★ mine 落 skills-mine/，安装的落 skills/，两个根互不干扰', async () => {
    const { d, s } = await openStore()
    try {
      await s.insertSkill(
        makeSkill({
          id: 'mine1',
          workspaceId: WS3,
          name: 'my-review-flow',
          body: '# 我的流程\n提炼的正文',
          source: 'mine',
        }),
      )
      await s.insertSkill(
        makeSkill({
          id: 'inst1',
          workspaceId: WS3,
          name: 'general-review',
          body: '# 通用审核\n安装的正文',
          source: 'remote',
        }),
      )

      // mine → skills-mine/；安装 → skills/
      assert.equal(await readFile(join(d, 'skills-mine', 'my-review-flow', 'SKILL.md'), 'utf8'), '# 我的流程\n提炼的正文')
      assert.equal(await readFile(join(d, 'skills', 'general-review', 'SKILL.md'), 'utf8'), '# 通用审核\n安装的正文')

      // 读回：正文从各自的根补回来
      assert.equal((await s.getSkill(skillId('mine1')))?.body, '# 我的流程\n提炼的正文')
      assert.equal((await s.getSkill(skillId('inst1')))?.body, '# 通用审核\n安装的正文')
    } finally {
      await s.close()
      await cleanup(d)
    }
  })

  test('★ 同 name 两条（mine + 安装）并存：索引按 id、磁盘按来源分流', async () => {
    const { d, s } = await openStore()
    try {
      // 设计 §1.1：提炼的与安装的可以同 name 并存（mine 遮蔽安装的）
      await s.insertSkill(
        makeSkill({ id: 'a', workspaceId: WS3, name: 'pptx', body: '我的版本', source: 'mine' }),
      )
      await s.insertSkill(
        makeSkill({ id: 'b', workspaceId: WS3, name: 'pptx', body: '安装版本', source: 'remote' }),
      )

      assert.equal(
        await readFile(join(d, 'skills-mine', 'pptx', 'SKILL.md'), 'utf8'),
        '我的版本',
        'mine 落在提炼根',
      )
      assert.equal(
        await readFile(join(d, 'skills', 'pptx', 'SKILL.md'), 'utf8'),
        '安装版本',
        '安装的落在安装根',
      )
      const list = await s.listSkills(WS3)
      assert.equal(list.length, 2, '两条记录都在（按 id 区分）')
      const mine = list.find((x) => (x.id as string) === 'a')
      assert.equal(mine?.source, 'mine')
      assert.equal(mine?.body, '我的版本', 'mine 从提炼根读回')
      const installed = list.find((x) => (x.id as string) === 'b')
      assert.equal(installed?.body, '安装版本', '安装的从安装根读回')
    } finally {
      await s.close()
      await cleanup(d)
    }
  })

  test('删除：mine 只删提炼根里的文件，安装根的同 name 不受影响', async () => {
    const { d, s } = await openStore()
    try {
      await s.insertSkill(
        makeSkill({ id: 'c', workspaceId: WS3, name: 'pptx', body: '我的版本', source: 'mine' }),
      )
      await s.insertSkill(
        makeSkill({ id: 'd', workspaceId: WS3, name: 'pptx', body: '安装版本', source: 'remote' }),
      )
      assert.equal(await s.deleteSkill(skillId('c')), true)
      // mine 目录被删、安装目录还在
      const mineExists = await readFile(join(d, 'skills-mine', 'pptx', 'SKILL.md'), 'utf8').then(
        () => true,
        () => false,
      )
      assert.equal(mineExists, false, 'mine 的文件被删')
      assert.equal(
        await readFile(join(d, 'skills', 'pptx', 'SKILL.md'), 'utf8'),
        '安装版本',
        '安装的同 name 原样保留',
      )
      assert.equal((await s.getSkill(skillId('d')))?.body, '安装版本')
    } finally {
      await s.close()
      await cleanup(d)
    }
  })
  /*
   * ★★ D236 的兼容判据：名字那一栏合并了。
   *
   * 老 `skill.jsonl` 记录里有两个字段——`slug`（= 目录名）与 `name`（显示标签）。
   * 现在只有一个 `name`，而它必须是目录名 ⇒ **老记录以 `slug` 为准**（磁盘赢），
   * 显示标签丢掉。读出来的记录里也不许再留 `slug`（留着就是第二个真相）。
   */
  test('★★ 老记录里叫 slug 的名字 ⇒ 读回成 name，且记录里不再留 slug', async () => {
    const d = await makeTempDir('skill-name-compat')
    try {
      const ws = 'ws-c' as never
      const s = await FileStore.open({ dataDir: d, fsync: false })
      await s.insertWorkspace({
        executeTemplate: '', reviewTemplate: '', chatTemplate: '',
        defaultAgentId: null, locale: 'zh', id: ws, name: 'w', createdAt: 1, updatedAt: 1,
      })
      await s.close()

      // 直接往日志里写一条"改之前形状"的记录（正文在磁盘上，索引里只有元数据）
      const { mkdir, writeFile } = await import('node:fs/promises')
      await mkdir(join(d, 'skills', 'research'), { recursive: true })
      await writeFile(join(d, 'skills', 'research', 'SKILL.md'), '# 正文', 'utf8')
      const legacy = {
        id: 'sk-legacy',
        workspaceId: ws,
        slug: 'research',
        name: '研究',
        description: null,
        verdictSchemaVersion: 1,
        source: 'local',
        sourceRef: 'local:research',
        version: null,
        createdAt: 1,
        updatedAt: 1,
      }
      await mkdir(wsCollections(d, String(ws)), { recursive: true })
      await writeFile(
        wsCollection(d, String(ws), 'skill'),
        `${JSON.stringify({ seq: 1, at: 1, op: 'put', id: 'sk-legacy', value: legacy })}\n`,
        'utf8',
      )

      const s2 = await FileStore.open({ dataDir: d, fsync: false })
      const got = await s2.getSkill(skillId('sk-legacy'))
      assert.ok(got !== null, '老记录要照常读得回来')
      assert.equal(got.name, 'research', '老记录以 slug 为准——它就是磁盘上的目录名')
      assert.equal(got.body, '# 正文', '正文照旧从磁盘补齐')
      const rec = got as unknown as Record<string, unknown>
      assert.equal('slug' in rec, false, '读出来的记录里不许再留 slug（第二个真相）')
      await s2.close()

      /*
       * 名字那一栏彻底缺失时也读得出名字（更老的形状）——直接用 slug。
       * ⚠️ 顺序要紧：**先写盘、再开库**（库里那份日志是启动时读进内存的，
       *   开库后再改文件，它看不到）。
       */
      await writeFile(
        wsCollection(d, String(ws), 'skill'),
        `${JSON.stringify({ seq: 1, at: 1, op: 'put', id: 'sk-legacy', value: legacy })}\n` +
          `${JSON.stringify({
            seq: 2,
            at: 2,
            op: 'put',
            id: 'sk-only-slug',
            value: { ...legacy, id: 'sk-only-slug', name: '' },
          })}\n`,
        'utf8',
      )
      const s4 = await FileStore.open({ dataDir: d, fsync: false })
      assert.equal((await s4.getSkill(skillId('sk-only-slug')))?.name, 'research')
      await s4.close()
    } finally {
      await cleanup(d)
    }
  })
})
