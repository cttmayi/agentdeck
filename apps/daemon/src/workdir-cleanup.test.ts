/**
 * **删对话时清掉平台自己写进工作目录的东西**（D374）。
 *
 * 这一组判据钉四件事（每条都反着验过）：
 *   ① **agent 的产出一个不动**——这是唯一的红线；
 *   ② 平台写的（`.agentdeck/`、`attachments/`、`material/`、注入物）清干净；
 *   ③ **没有产出 ⇒ 整间屋删掉**（只在"平台自己分配的目录"上这么做）；
 *   ④ **使用者指定的目录原样不动**——那里 `attachments/`、`.claude/` 可能是他自己的。
 *
 * 另外钉住 D374 的另一半：`managedPathsFor()` 必须把 `attachments/` 与 `material/`
 * 算成平台注入物（否则文件栏会把它们当成 agent 的产出显示）。
 *
 * ⚠️ 真文件系统（仓库内 `.cache/test-tmp`），不碰任何 CLI（NFR-T-01）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { cleanWorkDirForDelete, platformPathsIn } from './workdir-cleanup.ts'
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
  for (const rel of files) {
    const p = join(dir, rel)
    await mkdir(join(p, '..'), { recursive: true }).catch(() => {})
    await mkdir(dirnameOf(p), { recursive: true })
    await writeFile(p, 'x', 'utf8')
  }
  await mkdir(dir, { recursive: true })
  return dir
}

function dirnameOf(p: string): string {
  return p.slice(0, p.lastIndexOf('/')) || '.'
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

describe('清理一个工作目录', () => {
  test('★★ 平台写的清掉、agent 的产出一动没动', async () => {
    const dir = await makeWorkDir('with-output', [
      '.agentdeck/rounds/1-task.md',
      'attachments/报告.md',
      'material/agent-maker/api.md',
      '.claude/skills/probe/SKILL.md',
      '.DS_Store',
      'index.html',
      'src/main.js',
    ])
    const out = await cleanWorkDirForDelete({ workDir: dir, managed: CLAUDE_MANAGED, auto: true })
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
    const dir = await makeWorkDir('only-platform', ['.agentdeck/rounds/1-result.md', '.DS_Store'])
    const out = await cleanWorkDirForDelete({ workDir: dir, managed: CLAUDE_MANAGED, auto: true })
    assert.equal(out.dirRemoved, true)
    assert.equal(await exists(dir), false)
  })

  test('★★★ 使用者指定的目录**原样不动**（那里可能就是他自己的仓库）', async () => {
    const dir = await makeWorkDir('user-repo', [
      'attachments/我的附件.md',
      '.agentdeck/rounds/1-task.md',
      '.claude/skills/我自己的技能/SKILL.md',
    ])
    const out = await cleanWorkDirForDelete({ workDir: dir, managed: CLAUDE_MANAGED, auto: false })
    assert.deepEqual(out.removed, [])
    assert.equal(out.dirRemoved, false)
    assert.ok(out.skipped && out.skipped.includes('原样不动'))
    assert.equal(await exists(join(dir, 'attachments', '我的附件.md')), true)
    assert.equal(await exists(join(dir, '.claude', 'skills', '我自己的技能', 'SKILL.md')), true)
  })

  test('目录不存在 / 不是普通目录 ⇒ 说清原因，不抛', async () => {
    const missing = await cleanWorkDirForDelete({
      workDir: join(base, 'nope'),
      managed: CLAUDE_MANAGED,
      auto: true,
    })
    assert.equal(missing.skipped, '目录不存在')

    const target = await makeWorkDir('link-target', ['a.txt'])
    const link = join(base, 'link-dir')
    await symlink(target, link)
    const linked = await cleanWorkDirForDelete({ workDir: link, managed: CLAUDE_MANAGED, auto: true })
    assert.equal(linked.skipped, '不是普通目录')
    assert.equal(await exists(join(target, 'a.txt')), true, '软链接指向的目录不许被删')
  })

  test('★★ 描述表里出现越界路径（`../` / 绝对路径）⇒ 不删（纵深防御）', async () => {
    const dir = await makeWorkDir('hostile', ['keep.txt'])
    await writeFile(join(base, 'outside.txt'), 'x', 'utf8')
    const out = await cleanWorkDirForDelete({
      workDir: dir,
      managed: { dirs: ['../outside.txt', '/etc/hosts', '..'], files: [] },
      auto: true,
    })
    assert.deepEqual(out.removed, [])
    assert.equal(await exists(join(base, 'outside.txt')), true)
    assert.deepEqual(out.kept, ['keep.txt'])
  })
})

describe('HTTP：删对话 = 清平台残留（不是删使用者的产出）', () => {
  /** 起一个夹具 daemon（同一个 helper 与其它路由用例一致）。 */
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

  async function createConversation(url: string, workDir: string | null): Promise<string> {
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
        body: JSON.stringify({ agentId: agent.id, text: '', title: '清理用例', workDir }),
      })
    ).json()) as { conversation?: { id: string } }
    const id = res.conversation?.id
    assert.ok(id, `建对话失败：${JSON.stringify(res)}`)
    return id
  }

  test('★★ 平台分配 + 有产出：只清平台残留，目录留着', async () => {
    await withDaemon(async ({ url, workRoot }) => {
      const id = await createConversation(url, null)
      const dir = join(workRoot, `chat-${id}`)
      await mkdir(join(dir, 'attachments'), { recursive: true })
      await mkdir(join(dir, '.agentdeck', 'rounds'), { recursive: true })
      await writeFile(join(dir, 'attachments', 'a.md'), 'x', 'utf8')
      await writeFile(join(dir, '.agentdeck', 'rounds', '1-task.md'), 'x', 'utf8')
      await writeFile(join(dir, 'report.html'), '<html></html>', 'utf8')

      const res = (await (
        await fetch(`${url}/api/conversations/${id}`, { method: 'DELETE' })
      ).json()) as {
        ok: boolean
        workDirCleanup: { auto: boolean; dirs: Array<{ dirRemoved: boolean; kept: number }> }
      }
      assert.equal(res.ok, true)
      assert.equal(res.workDirCleanup.auto, true)
      assert.equal(res.workDirCleanup.dirs[0]?.dirRemoved, false)
      assert.equal(res.workDirCleanup.dirs[0]?.kept, 1)
      assert.deepEqual(await readdir(dir), ['report.html'])
    })
  })

  test('★★ 平台分配 + 没有产出：整间屋删掉（不留孤儿目录）', async () => {
    await withDaemon(async ({ url, workRoot }) => {
      const id = await createConversation(url, null)
      const dir = join(workRoot, `chat-${id}`)
      await mkdir(join(dir, '.agentdeck', 'rounds'), { recursive: true })
      await writeFile(join(dir, '.agentdeck', 'rounds', '1-task.md'), 'x', 'utf8')
      await writeFile(join(dir, '.DS_Store'), 'x', 'utf8')

      const res = (await (
        await fetch(`${url}/api/conversations/${id}`, { method: 'DELETE' })
      ).json()) as { workDirCleanup: { dirs: Array<{ dirRemoved: boolean }> } }
      assert.equal(res.workDirCleanup.dirs[0]?.dirRemoved, true)
      assert.equal(await exists(dir), false)
    })
  })

  test('★★★ 使用者指定的目录：删对话之后一个字节都没动', async () => {
    const userRepo = await makeTempDir('workdir-cleanup-repo')
    await mkdir(join(userRepo, 'attachments'), { recursive: true })
    await writeFile(join(userRepo, 'attachments', '我的附件.md'), 'x', 'utf8')
    await writeFile(join(userRepo, 'README.md'), 'x', 'utf8')
    await withDaemon(async ({ url }) => {
      const id = await createConversation(url, userRepo)
      const res = (await (
        await fetch(`${url}/api/conversations/${id}`, { method: 'DELETE' })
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
