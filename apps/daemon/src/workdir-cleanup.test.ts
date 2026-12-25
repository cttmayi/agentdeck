/**
 * **删对话时清掉平台自己写进工作目录的东西**（D374 / D375）。
 *
 * 这一组判据钉五件事（每条都反着验过）：
 *   ① **agent 的产出一个不动**——这是唯一的红线；
 *   ② 平台写的（`.agentdeck/`、`attachments/`、`material/`、注入物）清干净；
 *   ③ **没有产出 ⇒ 整间屋删掉**（只在"平台自己分配的目录"上这么做）；
 *   ④ **使用者指定的目录原样不动**——那里 `attachments/`、`.claude/` 可能是他自己的；
 *   ⑤ ★ D375 **别的对话把它当 workDir ⇒ 一个字节都不动**（使用者报的正是这种：
 *      被删的那个对话是"自动分配"的，但那间屋其实是另一个对话的）。
 *
 * 另外钉住 D374 的另一半：`managedPathsFor()` 必须把 `attachments/` 与 `material/`
 * 算成平台注入物（否则文件栏会把它们当成 agent 的产出显示）。
 *
 * ⚠️ 真文件系统（仓库内 `.cache/test-tmp`），不碰任何 CLI（NFR-T-01）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { applyWorkDirCleanup, planWorkDirCleanup, platformPathsIn } from './workdir-cleanup.ts'
import { managedPathsFor } from './workdir-files.ts'
import { getRuntimeDescriptor } from '@agentdeck/agent-core'
import { startDaemon } from './server.ts'

const CLAUDE_MANAGED = managedPathsFor(getRuntimeDescriptor('claude'))

let base = ''
before(async () => {
  base = await makeTempDir('workdir-cleanup')
})
after(async () => {
  await cleanup(base)
})

async function makeWorkDir(name: string, files: readonly string[]): Promise<string> {
  const dir = join(base, name)
  await mkdir(dir, { recursive: true })
  for (const rel of files) {
    const p = join(dir, rel)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, 'x', 'utf8')
  }
  return dir
}

const exists = (p: string): Promise<boolean> =>
  lstat(p).then(
    () => true,
    () => false,
  )

describe('managedPathsFor：平台写的路径清单', () => {
  test('★★ attachments / material / .agentdeck 都算平台注入物（不是 agent 的产出）', () => {
    const paths = platformPathsIn(CLAUDE_MANAGED)
    for (const must of ['attachments', 'material', '.agentdeck', '.claude/skills', '.claude']) {
      assert.ok(paths.includes(must), `${must} 应当算平台注入物，实际：${paths.join(', ')}`)
    }
  })
})

describe('计划（只看）', () => {
  test('★★ 有产出 ⇒ 只清平台残留；计划里就写明"目录留着"', async () => {
    const dir = await makeWorkDir('plan-with-output', [
      '.agentdeck/rounds/1-task.md',
      'attachments/报告.md',
      'material/agent-maker/api.md',
      '.claude/skills/probe/SKILL.md',
      '.DS_Store',
      'index.html',
      'src/main.js',
    ])
    const plan = await planWorkDirCleanup({ workDir: dir, managed: CLAUDE_MANAGED, auto: true })
    assert.equal(plan.exists, true)
    assert.equal(plan.skipped, null)
    assert.equal(plan.willRemoveDir, false)
    assert.deepEqual(plan.outputs, ['index.html', 'src'], '.DS_Store 不算产出')
    assert.deepEqual(
      [...plan.platformPaths].sort(),
      ['.agentdeck', '.claude', '.claude/skills', 'attachments', 'material'].sort(),
    )
  })

  test('★★ 没有产出 ⇒ 计划里就写明"连目录一起删"', async () => {
    const dir = await makeWorkDir('plan-only-platform', ['.agentdeck/rounds/1-result.md', '.DS_Store'])
    const plan = await planWorkDirCleanup({ workDir: dir, managed: CLAUDE_MANAGED, auto: true })
    assert.equal(plan.outputs.length, 0)
    assert.equal(plan.willRemoveDir, true)
  })

  test('★★★ 别的对话在用 ⇒ 计划里就说清是谁，且一个字节都不动', async () => {
    const dir = await makeWorkDir('plan-shared', ['.agentdeck/rounds/1-task.md', 'a.md'])
    const plan = await planWorkDirCleanup({
      workDir: dir,
      managed: CLAUDE_MANAGED,
      auto: true,
      sharedWith: [{ id: 'conv-b', title: '另一个对话' }],
    })
    assert.equal(plan.exists, true, '目录是在的——"存在"与"不动"是两件事')
    assert.ok(plan.skipped?.includes('另一个对话'))
    assert.equal(plan.willRemoveDir, false)
    assert.deepEqual(plan.platformPaths, [])
    const result = await applyWorkDirCleanup(plan)
    assert.deepEqual(result.removed, [])
    assert.equal(result.dirRemoved, false)
    assert.equal(await exists(join(dir, '.agentdeck', 'rounds', '1-task.md')), true)
    assert.equal(await exists(join(dir, 'a.md')), true)
  })

  test('★ 目录不存在 / 不是普通目录 ⇒ 说清原因（exists 照实报）', async () => {
    const missing = await planWorkDirCleanup({
      workDir: join(base, 'nope'),
      managed: CLAUDE_MANAGED,
      auto: true,
    })
    assert.equal(missing.exists, false)
    assert.equal(missing.skipped, '目录不存在')

    const target = await makeWorkDir('link-target', ['a.txt'])
    const link = join(base, 'link-dir')
    await symlink(target, link)
    const linked = await planWorkDirCleanup({ workDir: link, managed: CLAUDE_MANAGED, auto: true })
    assert.equal(linked.skipped, '不是普通目录')
  })
})

describe('执行', () => {
  test('★★ 平台写的清掉、agent 的产出一动没动', async () => {
    const dir = await makeWorkDir('apply-with-output', [
      '.agentdeck/rounds/1-task.md',
      'attachments/报告.md',
      'material/agent-maker/api.md',
      '.claude/skills/probe/SKILL.md',
      '.DS_Store',
      'index.html',
      'src/main.js',
    ])
    const plan = await planWorkDirCleanup({ workDir: dir, managed: CLAUDE_MANAGED, auto: true })
    const out = await applyWorkDirCleanup(plan)
    assert.equal(out.dirRemoved, false)
    assert.deepEqual(out.kept, ['index.html', 'src'], '剩下的就是 agent 的产出')
    for (const gone of ['.agentdeck', 'attachments', 'material', '.claude']) {
      assert.equal(await exists(join(dir, gone)), false, `${gone} 应当被清掉`)
    }
    /*
     * `.DS_Store` 是 macOS 的窗口元数据，不是我们的也不是 agent 的：目录还要留着时
     * 不去动它（删掉系统还会生成），只有"目录整个删掉"那条路才顺带清掉。
     */
    assert.equal(await exists(join(dir, '.DS_Store')), true)
    assert.equal(await exists(join(dir, 'index.html')), true, 'agent 的产出一个都不许动')
    assert.equal(await exists(join(dir, 'src', 'main.js')), true)
  })

  test('★★ 没有 agent 产出（只剩平台的东西 / .DS_Store）⇒ 整间屋删掉', async () => {
    const dir = await makeWorkDir('apply-only-platform', [
      '.agentdeck/rounds/1-result.md',
      '.DS_Store',
    ])
    const plan = await planWorkDirCleanup({ workDir: dir, managed: CLAUDE_MANAGED, auto: true })
    const out = await applyWorkDirCleanup(plan)
    assert.equal(out.dirRemoved, true)
    assert.equal(await exists(dir), false)
  })

  test('★★★ 使用者指定的目录**原样不动**（那里可能就是他自己的仓库）', async () => {
    const dir = await makeWorkDir('user-repo', [
      'attachments/我的附件.md',
      '.agentdeck/rounds/1-task.md',
      '.claude/skills/我自己的技能/SKILL.md',
    ])
    const plan = await planWorkDirCleanup({ workDir: dir, managed: CLAUDE_MANAGED, auto: false })
    const out = await applyWorkDirCleanup(plan)
    assert.deepEqual(out.removed, [])
    assert.equal(out.dirRemoved, false)
    assert.ok(out.skipped && out.skipped.includes('原样不动'))
    assert.equal(await exists(join(dir, 'attachments', '我的附件.md')), true)
    assert.equal(await exists(join(dir, '.claude', 'skills', '我自己的技能', 'SKILL.md')), true)
  })

  test('★★ 描述表里出现越界路径（`../` / 绝对路径）⇒ 不删（纵深防御）', async () => {
    const dir = await makeWorkDir('hostile', ['keep.txt'])
    await writeFile(join(base, 'outside.txt'), 'x', 'utf8')
    const plan = await planWorkDirCleanup({
      workDir: dir,
      managed: { dirs: ['../outside.txt', '/etc/hosts', '..'], files: [] },
      auto: true,
    })
    const out = await applyWorkDirCleanup(plan)
    assert.deepEqual(out.removed, [])
    assert.equal(await exists(join(base, 'outside.txt')), true)
    assert.deepEqual(out.kept, ['keep.txt'])
  })
})

describe('HTTP：预告 + 真删', () => {
  /** 起一个夹具 daemon（与其它路由用例同一个 helper）。 */
  async function withDaemon(
    fn: (ctx: { url: string; workRoot: string }) => Promise<void>,
  ): Promise<void> {
    const dataDir = await makeTempDir('workdir-cleanup-http')
    const workRoot = await makeTempDir('workdir-cleanup-http-work')
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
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
      await fn({ url: daemon.url, workRoot })
    } finally {
      await daemon.close()
    }
  }

  /**
   * 建一个对话，返回它的 id **与它的工作目录**。
   *
   * ⚠️ D496：目录名是创建时间戳（`chat-20261210003434512`），**拼不出来**——
   *    测试必须用接口回给的那个 `workDir`，不能自己拿 id 拼（那正是改名前的老形状）。
   */
  async function createConversation(
    url: string,
    workDir: string | null,
    title = '清理用例',
  ): Promise<{ id: string; dir: string }> {
    const agents = (await (await fetch(`${url}/api/agents`)).json()) as {
      agents: Array<{ id: string; name: string }>
    }
    const agent = agents.agents.find((a) => a.name === '智能体生成者') ?? agents.agents[0]
    assert.ok(agent, '夹具里应当有可以聊天的执行者')
    const res = (await (
      await fetch(`${url}/api/conversations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // `text: ''` ⇒ 只建记录、不起 run（D220）
        body: JSON.stringify({ agentId: agent.id, text: '', title, workDir }),
      })
    ).json()) as { conversation?: { id: string; workDir: string | null } }
    const id = res.conversation?.id
    assert.ok(id, `建对话失败：${JSON.stringify(res)}`)
    const dir = res.conversation?.workDir
    assert.ok(dir, `对话必须带一个工作目录（D496 之后自动目录也落库）：${JSON.stringify(res)}`)
    return { id, dir }
  }

  type PlanView = {
    workDir: string
    exists: boolean
    willRemoveDir: boolean
    outputs: string[]
    skipped: string | null
    sharedWith: Array<{ id: string; title: string }>
  }

  test('★★ 预告说的是真话：有产出 ⇒ 目录留着；没产出 ⇒ 连目录删', async () => {
    await withDaemon(async ({ url, workRoot }) => {
      const withOutput = await createConversation(url, null, '有产出')
      const outDir = withOutput.dir
      const rel = relative(workRoot, outDir)
      assert.ok(
        rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel),
        '自动分配的那个目录应该在 workRoot 下面',
      )
      await mkdir(join(outDir, 'attachments'), { recursive: true })
      await writeFile(join(outDir, 'attachments', 'a.md'), 'x', 'utf8')
      await writeFile(join(outDir, 'report.html'), 'x', 'utf8')
      const preview1 = (await (
        await fetch(`${url}/api/conversations/${withOutput.id}/delete-preview`)
      ).json()) as { auto: boolean; plans: PlanView[] }
      assert.equal(preview1.auto, true, '`chat-<时间戳>` 与老名字一样是平台起的名字')
      assert.deepEqual(preview1.plans[0]?.outputs, ['report.html'])
      assert.equal(preview1.plans[0]?.willRemoveDir, false)

      const empty = await createConversation(url, null, '没产出')
      const emptyDir = empty.dir
      await mkdir(join(emptyDir, '.agentdeck'), { recursive: true })
      await writeFile(join(emptyDir, '.agentdeck', 'x.md'), 'x', 'utf8')
      const preview2 = (await (
        await fetch(`${url}/api/conversations/${empty.id}/delete-preview`)
      ).json()) as { plans: PlanView[] }
      assert.equal(preview2.plans[0]?.willRemoveDir, true)

      // 真删：按预告的结局收场
      const del = (await (
        await fetch(`${url}/api/conversations/${empty.id}`, { method: 'DELETE' })
      ).json()) as { workDirCleanup: { dirs: Array<{ dirRemoved: boolean }> } }
      assert.equal(del.workDirCleanup.dirs[0]?.dirRemoved, true)
      assert.equal(await exists(emptyDir), false)
    })
  })

  test('★★★ 另一个对话把它当 workDir ⇒ 预告点名 + 真删时一个字节都不动', async () => {
    await withDaemon(async ({ url, workRoot }) => {
      const owner = await createConversation(url, null, '被删的')
      const ownerDir = owner.dir
      // 使用者报的那种情形：B 把 workDir 填成了 A 的自动目录
      const user = await createConversation(url, ownerDir, '引用它的')
      await mkdir(join(ownerDir, '.agentdeck'), { recursive: true })
      await writeFile(join(ownerDir, '.agentdeck', 'x.md'), 'x', 'utf8')
      await writeFile(join(ownerDir, 'a.md'), 'x', 'utf8')

      const preview = (await (
        await fetch(`${url}/api/conversations/${owner.id}/delete-preview`)
      ).json()) as { plans: PlanView[] }
      assert.equal(preview.plans[0]?.exists, true)
      assert.deepEqual(
        preview.plans[0]?.sharedWith.map((u) => u.id),
        [user.id],
      )
      assert.ok(preview.plans[0]?.skipped?.includes('引用它的'))

      const del = (await (
        await fetch(`${url}/api/conversations/${owner.id}`, { method: 'DELETE' })
      ).json()) as {
        workDirCleanup: {
          dirs: Array<{ dirRemoved: boolean; removed: string[]; skipped: string | null }>
        }
      }
      assert.deepEqual(del.workDirCleanup.dirs[0]?.removed, [])
      assert.equal(del.workDirCleanup.dirs[0]?.dirRemoved, false)
      // 连"清平台残留"都没做：`.agentdeck/` 原样在（那是另一个对话的家）
      assert.deepEqual((await readdir(ownerDir)).sort(), ['.agentdeck', 'a.md'])
    })
  })

  test('★★★ 使用者的原始顺序：先删 A、再删 B，第二次才把 A 那间空屋删掉（D376）', async () => {
    await withDaemon(async ({ url, workRoot }) => {
      const a = await createConversation(url, null, 'A')
      const aDir = a.dir
      // 使用者报的现场：B 把 workDir 填成了 A 的自动目录，目录里一个文件都没有
      const b = await createConversation(url, aDir, 'B')
      await mkdir(aDir, { recursive: true })

      // ① 删 A：B 还在用 ⇒ 目录留着
      const previewA = (await (
        await fetch(`${url}/api/conversations/${a.id}/delete-preview`)
      ).json()) as { plans: PlanView[] }
      assert.equal(previewA.plans[0]?.willRemoveDir, false)
      assert.deepEqual(
        previewA.plans[0]?.sharedWith.map((u) => u.id),
        [b.id],
      )
      await fetch(`${url}/api/conversations/${a.id}`, { method: 'DELETE' })
      assert.equal(await exists(aDir), true)

      // ② 删 B：它的 workDir 虽然**不是 null**，但那是平台起的名字 ⇒ 空屋该删
      const previewB = (await (
        await fetch(`${url}/api/conversations/${b.id}/delete-preview`)
      ).json()) as { auto: boolean; plans: PlanView[] }
      assert.equal(previewB.plans[0]?.exists, true)
      assert.equal(previewB.plans[0]?.willRemoveDir, true, 'D376：这是平台起的名字，空屋该删')
      assert.equal(previewB.plans[0]?.skipped, null, '不许再说"你自己指定的，不会被删"')

      const del = (await (
        await fetch(`${url}/api/conversations/${b.id}`, { method: 'DELETE' })
      ).json()) as { workDirCleanup: { dirs: Array<{ dirRemoved: boolean }> } }
      assert.equal(del.workDirCleanup.dirs[0]?.dirRemoved, true)
      assert.equal(await exists(aDir), false)
    })
  })

  test('★★ 同一间屋是**任务的**家（`issue-<id>`）⇒ 对话删了也不许动', async () => {
    await withDaemon(async ({ url, workRoot }) => {
      const issue = (await (
        await fetch(`${url}/api/issues`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: '还在的任务' }),
        })
      ).json()) as { id: string; workDir: string | null }
      const issueId = issue.id
      assert.ok(issueId, `建任务失败：${JSON.stringify(issue)}`)
      // ★ D496：任务的家也在建的那一刻分配好并落库（`issue-<时间戳>`）
      const issueDir = issue.workDir
      assert.ok(
        typeof issueDir === 'string' && issueDir.startsWith(join(workRoot, 'issue-')),
        `任务目录应当是平台形状：${String(issueDir)}`,
      )
      await mkdir(issueDir, { recursive: true })

      const id = await createConversation(url, issueDir, '借任务目录的对话')
      const preview = (await (
        await fetch(`${url}/api/conversations/${id.id}/delete-preview`)
      ).json()) as { plans: PlanView[] }
      assert.deepEqual(
        preview.plans[0]?.sharedWith.map((u) => u.title),
        ['还在的任务'],
      )
      await fetch(`${url}/api/conversations/${id.id}`, { method: 'DELETE' })
      assert.equal(await exists(issueDir), true)
    })
  })

  test('★★ 使用者指定的目录：删对话之后一个字节都没动', async () => {
    const userRepo = await makeTempDir('workdir-cleanup-repo')
    await mkdir(join(userRepo, 'attachments'), { recursive: true })
    await writeFile(join(userRepo, 'attachments', '我的附件.md'), 'x', 'utf8')
    await writeFile(join(userRepo, 'README.md'), 'x', 'utf8')
    await withDaemon(async ({ url }) => {
      const id = await createConversation(url, userRepo)
      const res = (await (
        await fetch(`${url}/api/conversations/${id.id}`, { method: 'DELETE' })
      ).json()) as {
        workDirCleanup: { auto: boolean; dirs: Array<{ skipped: string | null }> }
      }
      assert.equal(res.workDirCleanup.auto, false)
      assert.ok(res.workDirCleanup.dirs[0]?.skipped?.includes('原样不动'))
      assert.deepEqual((await readdir(userRepo)).sort(), ['README.md', 'attachments'])
    })
    await cleanup(userRepo)
  })
})
