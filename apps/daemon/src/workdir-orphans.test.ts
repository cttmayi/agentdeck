/**
 * **孤儿工作目录**（D373）：列出 + 人勾着删。
 *
 * 这一组判据钉四件事（每条都反着验过）：
 *   ① **实体就在的目录不算孤儿**：`chat-<还在的对话>` 绝不能出现在清单里，
 *      更不能被删——这是这个功能唯一的红线（删错 = 使用者产出没了）；
 *   ② **只认 `chat-<ULID>` / `issue-<ULID>`**：手搓名、别的 subject 前缀、
 *      同名的普通文件，一律不列；
 *   ③ **删除每一道闸都独立生效**：名字不合法 / 不是目录 / 实体又出现了 /
 *      软链接，各拒各的，且拒因要能显示给使用者；
 *   ④ 大小是**普通文件字节和**，不跟软链接（删完报的 freedBytes 才对得上）。
 *
 * ⚠️ 真文件系统（仓库内 `.cache/test-tmp`），不碰任何 CLI（NFR-T-01）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { scanWorkDirOrphans, removeWorkDirOrphans } from './workdir-orphans.ts'
import { startDaemon } from './server.ts'
import { FileStore } from '@agentdeck/store-file'
import { wsId } from '@agentdeck/domain/testing'
import type { Store } from '@agentdeck/domain'
import { ulid } from '@agentdeck/protocol'

const WORKSPACE = wsId('ws-orphans')
let base = ''
let workRoot = ''
let store: Store

before(async () => {
  base = await makeTempDir('orphans')
  workRoot = join(base, 'work')
  await mkdir(workRoot, { recursive: true })
  store = (await FileStore.open({ dataDir: join(base, 'state'), fsync: false })) as unknown as Store
})
after(async () => {
  await cleanup(base)
})

/** 建一条**还在的**对话（它的目录不该被当成孤儿）。 */
async function makeConversation(): Promise<string> {
  const id = ulid()
  await store.insertConversation({
    id: id as never,
    workspaceId: WORKSPACE,
    agentId: 'agt-1' as never,
    skillIds: [],
    title: '还在的对话',
    workDir: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastTurnAt: null,
    lastSeenTerminalTurnId: null,
    pinnedAt: null,
    turnCount: 0,
  })
  return id
}

/** 建一条**还在的**任务。 */
async function makeIssue(): Promise<string> {
  const id = ulid()
  await store.insertIssue({
    id: id as never,
    workspaceId: WORKSPACE,
    title: '还在的任务',
    description: '',
    status: 'todo',
    priority: 'normal',
    assignee: null,
    labels: [],
    source: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastSeenExecuteRunId: null,
    confirmedExecuteRunId: null,
    confirmedAt: null,
  } as never)
  return id
}

/** 建一个目录，塞进指定字节数的文件（名字随便，数量可控）。 */
async function makeDir(name: string, files: Record<string, number>): Promise<void> {
  const dir = join(workRoot, name)
  await mkdir(dir, { recursive: true })
  for (const [file, bytes] of Object.entries(files)) {
    const p = join(dir, file)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, 'x'.repeat(bytes), 'utf8')
  }
}

describe('扫描：只列孤儿', () => {
  test('★★ 实体还在的目录不列；孤儿列出来并带大小；别的形状一律不列', async () => {
    const conv = await makeConversation()
    const issue = await makeIssue()
    const orphanChat = ulid()
    const orphanIssue = ulid()

    await makeDir(`chat-${conv}`, { 'a.md': 10 })
    await makeDir(`issue-${issue}`, { 'b.md': 10 })
    await makeDir(`chat-${orphanChat}`, { 'c.md': 100, 'sub/d.md': 50 })
    await makeDir(`issue-${orphanIssue}`, { 'e.md': 7 })
    // ↓ 这些都不是"孤儿工作目录"，一个都不许进清单
    await makeDir('chat-not-a-ulid', { 'f.md': 1 })
    await makeDir(`run-${ulid()}`, { 'g.md': 1 })
    await writeFile(join(workRoot, `chat-${ulid()}`), '我是文件不是目录', 'utf8')

    const scan = await scanWorkDirOrphans({ workRoot, store })
    const names = scan.items.map((i) => i.name).sort()
    assert.deepEqual(names, [`chat-${orphanChat}`, `issue-${orphanIssue}`].sort())

    const chat = scan.items.find((i) => i.name === `chat-${orphanChat}`)
    assert.ok(chat)
    assert.equal(chat.kind, 'chat')
    assert.equal(chat.id, orphanChat)
    assert.equal(chat.files, 2)
    assert.equal(chat.bytes, 150, '大小应当是普通文件字节和（子目录里的也算）')
    assert.equal(scan.totalBytes, 157)
    assert.equal(scan.truncated, false)
  })

  test('★★ D378：`skill-draft-<run id>` 与 `memory-tidy-<对话 id>` 也要列（各有明确的所有者）', async () => {
    const draftRunId = ulid()
    const orphanDraftRunId = ulid()
    const tidyConv = await makeConversation()
    const orphanTidy = ulid()
    // 一条**还在的**起草 run：它的目录不是孤儿
    await store.insertRun({
      id: draftRunId as never,
      workspaceId: WORKSPACE,
      kind: 'execute',
      subject: { type: 'skill-draft', id: draftRunId },
      status: 'done',
      agentId: 'agt-1' as never,
      workDir: join(workRoot, `skill-draft-${draftRunId}`),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedAt: Date.now(),
      finishedAt: Date.now(),
    } as never)

    await makeDir(`skill-draft-${draftRunId}`, { 'a.md': 5 })
    await makeDir(`skill-draft-${orphanDraftRunId}`, { 'b.md': 7 })
    await makeDir(`memory-tidy-${tidyConv}`, { 'transcript.md': 9 })
    await makeDir(`memory-tidy-${orphanTidy}`, { 'c.md': 11 })

    const scan = await scanWorkDirOrphans({ workRoot, store })
    const names = scan.items.map((i) => i.name)
    assert.ok(!names.includes(`skill-draft-${draftRunId}`), '起草 run 还在 ⇒ 不是孤儿')
    assert.ok(names.includes(`skill-draft-${orphanDraftRunId}`), '起草 run 已删 ⇒ 是孤儿')
    assert.ok(!names.includes(`memory-tidy-${tidyConv}`), '对话还在 ⇒ 不是孤儿')
    assert.ok(names.includes(`memory-tidy-${orphanTidy}`), '对话已删 ⇒ 是孤儿')
    // 前缀按已知的那些试、不按第一个 `-` 拆（否则 `skill` + `draft-<id>` ⇒ 一个都不列）
    const byName = new Map(scan.items.map((i) => [i.name, i]))
    assert.equal(byName.get(`skill-draft-${orphanDraftRunId}`)?.kind, 'skill-draft')
    assert.equal(byName.get(`memory-tidy-${orphanTidy}`)?.kind, 'memory-tidy')
  })

  test('★★★ 别的对话把它当工作目录 ⇒ 既不列出来、也不许删（D375）', async () => {
    const id = ulid()
    const dirName = `chat-${id}`
    await makeDir(dirName, { 'keep.md': 3 })

    // 没有 usedDirs：它看起来就是"孤儿"（对话记录真的不在了）
    const before = await scanWorkDirOrphans({ workRoot, store })
    assert.ok(before.items.some((i) => i.name === dirName))

    // 有人在用：清单里就该没有它
    const usedDirs = [join(workRoot, dirName)]
    const after = await scanWorkDirOrphans({ workRoot, store, usedDirs })
    assert.ok(!after.items.some((i) => i.name === dirName))

    const out = await removeWorkDirOrphans({ workRoot, names: [dirName], store, usedDirs })
    assert.deepEqual(out.deleted, [])
    assert.ok(out.refused.some((r) => r.why.includes('还有对话')))
    assert.ok((await readdir(workRoot)).includes(dirName))
  })

  test('★ workRoot 不存在 ⇒ 空清单，不抛错（设置页的一块不该整页报错）', async () => {
    const scan = await scanWorkDirOrphans({ workRoot: join(base, 'nope'), store })
    assert.deepEqual(scan.items, [])
    assert.equal(scan.totalBytes, 0)
  })
})

describe('删除：每道闸独立生效', () => {
  test('★★ 拒绝的四种情形：不是工作目录名 / 实体还在 / 不是目录 / 软链接', async () => {
    const conv = await makeConversation()
    await makeDir(`chat-${conv}`, { 'keep.md': 1 })
    const plain = ulid()
    await writeFile(join(workRoot, `chat-${plain}`), 'file', 'utf8')
    const linked = ulid()
    await mkdir(join(base, 'elsewhere'), { recursive: true })
    await symlink(join(base, 'elsewhere'), join(workRoot, `chat-${linked}`))

    const out = await removeWorkDirOrphans({
      workRoot,
      names: ['../etc', 'chat-not-a-ulid', `chat-${conv}`, `chat-${plain}`, `chat-${linked}`, 42],
      store,
    })
    assert.deepEqual(out.deleted, [])
    assert.equal(out.refused.length, 6)
    const reasons = out.refused.map((r) => `${r.name}:${r.why}`)
    assert.ok(reasons.some((r) => r.startsWith('../etc:名称不合法')))
    assert.ok(reasons.some((r) => r.startsWith('chat-not-a-ulid:不是工作目录名')))
    assert.ok(reasons.some((r) => r.startsWith(`chat-${conv}:对话还在`)))
    assert.ok(reasons.some((r) => r.startsWith(`chat-${plain}:不是普通目录`)))
    assert.ok(reasons.some((r) => r.startsWith(`chat-${linked}:不是普通目录`)))
    // 软链接**本身**还在、它指向的目录也还在（删链接 ≠ 删目标，何况我们拒了）
    assert.ok((await readdir(base)).includes('elsewhere'))
  })

  test('★★ 真孤儿：删干净，freedBytes 与扫描报的大小一致', async () => {
    const orphan = ulid()
    await makeDir(`chat-${orphan}`, { 'a.txt': 30, 'sub/b.txt': 40 })
    const before = await scanWorkDirOrphans({ workRoot, store })
    const row = before.items.find((i) => i.name === `chat-${orphan}`)
    assert.ok(row)

    const out = await removeWorkDirOrphans({ workRoot, names: [`chat-${orphan}`], store })
    assert.deepEqual(out.deleted, [`chat-${orphan}`])
    assert.equal(out.refused.length, 0)
    assert.equal(out.freedBytes, row.bytes)
    assert.ok(!(await readdir(workRoot)).includes(`chat-${orphan}`))
    // 再扫一次：它不在了
    const afterScan = await scanWorkDirOrphans({ workRoot, store })
    assert.ok(!afterScan.items.some((i) => i.name === `chat-${orphan}`))
  })
})

describe('HTTP 接口：GET 清单 + POST 删除', () => {
  test('★★ 两个接口通电：清单来自真目录，删除走守卫（坏名字被拒、好名字真删）', async () => {
    const dataDir = await makeTempDir('orphans-http')
    const httpWorkRoot = await makeTempDir('orphans-http-work')
    const orphan = ulid()
    await mkdir(join(httpWorkRoot, `chat-${orphan}`), { recursive: true })
    await writeFile(join(httpWorkRoot, `chat-${orphan}`, 'out.md'), 'xxxxx', 'utf8')
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot: httpWorkRoot,
      backend: {
        key: 'generic',
        protocol: 'stream-json',
        rejectDetectable: false,
        async probe() {
          return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
        },
        async execute() {
          return { async *[Symbol.asyncIterator]() {}, sessionId: null, exitCode: 0 }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const scan = (await (await fetch(`${daemon.url}/api/workspace/workdir-orphans`)).json()) as {
        items: Array<{ name: string; bytes: number }>
        totalBytes: number
      }
      assert.deepEqual(
        scan.items.map((i) => i.name),
        [`chat-${orphan}`],
      )
      assert.equal(scan.totalBytes, 5)

      const bad = await fetch(`${daemon.url}/api/workspace/workdir-orphans/delete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ names: 'not-an-array' }),
      })
      assert.equal(bad.status, 400)

      const res = (await (
        await fetch(`${daemon.url}/api/workspace/workdir-orphans/delete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ names: [`chat-${orphan}`, '../x'] }),
        })
      ).json()) as { deleted: string[]; refused: Array<{ name: string; why: string }>; freedBytes: number }
      assert.deepEqual(res.deleted, [`chat-${orphan}`])
      assert.equal(res.freedBytes, 5)
      assert.deepEqual(
        res.refused.map((r) => r.name),
        ['../x'],
      )
      const again = (await (await fetch(`${daemon.url}/api/workspace/workdir-orphans`)).json()) as {
        items: unknown[]
      }
      assert.deepEqual(again.items, [])
    } finally {
      await daemon.close()
    }
  })
})

/**
 * ★★ D496：**新名字（时间戳）也能判、也必须判对**。
 *
 * 时间戳名字里没有对象 id，所以"这间屋还有人用吗"只能靠**活跃集合**（服务器把每个
 * 对话/任务记录的目录算成一份传进来）。这一组挡的是两种相反的错：
 *   · 把**还在用**的目录列成孤儿 ⇒ 清单劝人删掉别人的家（最坏）；
 *   · 把**已经不在了**的目录漏掉 ⇒ 清单少列，使用者以为清完了。
 */
describe('★★ D496：时间戳名字（没有 id，只能按活跃集合判）', () => {
  /*
   * ⚠️ 用**自己的** workRoot：上面那些用例共用文件级的那一个，且它们留下的目录
   *    会混进清单（第一次写这组时就撞上了，报"多了 5 个 ULID 名字"）。
   */
  async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
    const root = await makeTempDir('orphans-stamp')
    try {
      await fn(root)
    } finally {
      await cleanup(root)
    }
  }

  test('在活跃集合里的不列；不在的列出来（id 为 null，形状仍然认）', async () => {
    await withRoot(async (root) => {
      const liveStamp = '20261210003434512'
      const deadStamp = '20261210010101999'
      const liveDir = join(root, `chat-${liveStamp}`)
      await mkdir(liveDir, { recursive: true })
      await writeFile(join(liveDir, 'a.md'), 'xxxxxxxxxxxx', 'utf8')
      const deadDir = join(root, `issue-${deadStamp}`)
      await mkdir(deadDir, { recursive: true })
      await writeFile(join(deadDir, 'b.md'), 'xxx', 'utf8')

      const scan = await scanWorkDirOrphans({ workRoot: root, store, usedDirs: [liveDir] })
      assert.deepEqual(
        scan.items.map((i) => i.name),
        [`issue-${deadStamp}`],
        '活跃集合里的那间屋不许出现在清单里',
      )
      const row = scan.items[0]
      assert.equal(row?.kind, 'issue')
      assert.equal(row?.id, null, '时间戳名字里没有 id —— 这里如实是 null，不许瞎填')
      assert.equal(row?.bytes, 3)
    })
  })

  test('★ 删除闸同样认活跃集合：还在用的拒掉，且拒因说得出口', async () => {
    await withRoot(async (root) => {
      const stamp = '20261210020304567'
      const dir = join(root, `chat-${stamp}`)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'keep.md'), 'x', 'utf8')
      const out = await removeWorkDirOrphans({
        workRoot: root,
        names: [`chat-${stamp}`],
        store,
        usedDirs: [dir],
      })
      assert.deepEqual(out.deleted, [])
      assert.match(out.refused[0]?.why ?? '', /还有对话或任务把它当自己的工作目录/)
      assert.ok(await readdir(root).then((xs) => xs.includes(`chat-${stamp}`)), '目录必须还在')
    })
  })
})
