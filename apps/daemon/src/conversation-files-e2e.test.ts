import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultFileOpenPolicy, type FileOpenPolicy } from '@agentdeck/protocol'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 对话级的工作目录（`GET /api/conversations/:id/files` 与 `/file`）——端到端。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要单独有这一份（函数级测试已经有了）
 * ══════════════════════════════════════════════════════════════════
 *
 * `workdir-files.test.ts` 钉住的是"守卫写对了"（`..`、软链、上限、排序、注入物
 * 判定），那些是**函数**的性质。这一份钉的是**这条路由**的性质，而路由上特有的
 * 风险恰好是最容易漏的两条：
 *
 *   1. **目录从哪来**：按 run 问的那条用 `run.workDir`，按对话问的这条要用
 *      `resolveWorkDir`——**与出 run 时同一个函数**。两处各算一次，界面上显示的
 *      路径就会与它真正干活的路径分叉，而分叉的表现是"这一栏列的是别的目录"。
 *   2. **"目录还不存在"要说出来**：聊天第一轮之前正是这一档，而它与"存在但是空的"
 *      都是空列表（`exists` 就是为这件事加的）。
 *
 * 所以这里的用例都尽量走**真 HTTP + 真服务端**，只把 CLI 换成一个假后端。
 */

/** 立刻成功的假后端：这里量的是文件那一栏，不是 agent 说了什么。 */
class QuietBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(_opts: ExecOptions): Promise<AgentSession> {
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '好。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: '好。',
        durationMs: 1,
        sessionId: 'files-session',
        usage: { inputTokens: 1, outputTokens: 1, costUsdMicros: 0, costSource: 'provider' },
        exitCode: 0,
      }),
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

let dataDir: string
let workRoot: string
let daemon: DaemonHandle
let agentId = ''

const json = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> => {
  const res = await fetch(`${daemon.url}${path}`, init)
  const text = await res.text()
  let body: unknown = null
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: res.status, body }
}

const postJson = (path: string, body: unknown) =>
  json(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const putFileOpenPolicy = (policy: FileOpenPolicy) =>
  json('/api/workspace/file-open-policy', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ policy }),
  })

async function waitForTerminal(runId: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { body } = await json(`/api/runs/${runId}`)
    const status = (body as { status?: string } | null)?.status
    if (status !== undefined && ['completed', 'failed', 'cancelled'].includes(status)) return
    if (Date.now() > deadline) throw new Error(`run ${runId} 一直没到终态`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

interface Listing {
  workDir: string
  dir: string
  entries: Array<{
    path: string
    name: string
    kind: 'file' | 'dir'
    sizeBytes: number
    hasChildren: boolean
    managed: boolean
  }>
  truncated: boolean
  exists: boolean
}

/**
 * 建一个对话，并把它的工作目录**拿回来**（用的是接口自己报出来的路径）。
 *
 * ⚠️ 不自己拼 `<workRoot>/chat-<id>`：那样这一份测试就成了"我算的路径等于我算的
 *    路径"，而"界面显示的路径与它真正干活的路径是不是同一个"恰恰是要钉住的事。
 *    这里从**响应**里读路径，再往那个目录里放文件——放进去的东西真的被列出来，
 *    才说明两边算的是同一个目录。
 */
async function makeConversation(): Promise<{ id: string; dir: string; runId: string }> {
  const created = await postJson('/api/conversations', {
    agentId,
    text: '给我一个目录',
    workDir: await makeTempDir('conv-files-wd'),
  })
  assert.equal(created.status, 201, `建对话失败：${JSON.stringify(created.body)}`)
  const conversation = (created.body as { conversation: { id: string } }).conversation
  const turn = (created.body as { turn: { runId: string } }).turn
  await waitForTerminal(turn.runId)
  const listing = await json(`/api/conversations/${conversation.id}/files`)
  assert.equal(listing.status, 200, `列目录失败：${JSON.stringify(listing.body)}`)
  return { id: conversation.id, dir: (listing.body as Listing).workDir, runId: turn.runId }
}

/**
 * ★ 2026-11（D161）：首启**不再播种普通智能体**（「助手」现在是平台成员），所以这些
 *   e2e 原来那句 `list.find((a) => a.builtin !== true)` 已经取不到任何东西。
 *   它们真正需要的是"一个能改指令的执行者" ⇒ 自己建一条（这也是使用者的常规路径）。
 */
async function createExecutor(name: string): Promise<string> {
  const res = await fetch(`${daemon.url}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, instructions: '' }),
  })
  const body = (await res.json()) as { id: string }
  if (res.status !== 201) throw new Error(`建执行者失败：${res.status} ${JSON.stringify(body)}`)
  return body.id
}

before(async () => {
  dataDir = await makeTempDir('conv-files-data')
  workRoot = await makeTempDir('conv-files-root')
  daemon = await startDaemon({
    dataDir,
    workRoot,
    port: 0,
    fsync: false,
    backend: new QuietBackend(),
    onWarn: () => {},
    onInfo: () => {},
  })
  const agents = await json('/api/agents')
  const list = (agents.body as { agents: Array<{ id: string; builtin?: boolean }> }).agents
  agentId = await createExecutor('文件夹具执行者')
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
  await cleanup(workRoot)
})

describe('★ 分批第 40 批：「平台注入物」的判定要认得 `default`（真机上报的那个 500）', () => {
  /**
   * 使用者的原话：「当我给智能体选择 CLI 是 Default 的时候，不能预览工作目录，提示
   * 『取不到工作目录的文件 Error: 未知的 runtime：default。当前支持：claude, generic, codex』」。
   *
   * 根因不是"文件预览坏了"，而是**这一栏顺带用 runtime 决定"哪些是平台注入的"**，
   * 而那句 `agent?.runtimeKey ?? 'claude'` 不认识 `'default'`（它是**合法值**，新建的
   * agent 记的就是它）。于是"列文件"这么一件与 runtime 无关的事被一个元数据抛死。
   */
  const patchAgent = async (id: string, body: Record<string, unknown>) =>
    json(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  const putWorkspaceDefault = async (runtimeKey: string) =>
    json('/api/workspace/default-runtime', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runtimeKey }),
    })

  test('★★★ agent 的 CLI = Default（`default`）⇒ 列目录照样 200，且按本机侦测到的 runtime 标注入物', async () => {
    const res = await patchAgent(agentId, { runtimeKey: 'default' })
    assert.equal(res.status, 200, JSON.stringify(res.body))
    const conv = await makeConversation()
    await mkdir(join(conv.dir, '.claude/skills/x'), { recursive: true })
    await writeFile(join(conv.dir, '.claude/skills/x/SKILL.md'), '# skill\n')
    await writeFile(join(conv.dir, '产出.md'), '# 好\n')

    const listing = await json(`/api/conversations/${conv.id}/files`)
    assert.equal(
      listing.status,
      200,
      `CLI=Default 时列目录不许 500（真机上报过「未知的 runtime：default」）：${JSON.stringify(listing.body)}`,
    )
    const body = listing.body as Listing
    const injected = body.entries.find((e) => e.name === '.claude')
    const produced = body.entries.find((e) => e.name === '产出.md')
    assert.equal(injected?.managed, true, '侦测到 claude ⇒ .claude 仍要标成平台注入')
    assert.equal(produced?.managed, false)
  })

  test('★★ agent = default 且工作区默认设成 codex ⇒ 按 codex 标（三级解析的第二级要真的生效）', async () => {
    await patchAgent(agentId, { runtimeKey: 'default' })
    /**
     * ⚠️ **先建对话、再切工作区默认**（分两批之间量到的一次挂起）。
     *
     * `makeConversation()` 会真跑一轮——而这一轮的 runtime 是三级解析出来的：
     * `agent=default ⇒ workspace.defaultRuntimeKey`。如果**先把默认设成 codex**，
     * 这一轮就会去起**真的 codex CLI**（注入的假后端只绑定在 `claude` 上）：
     *   · 违反 NFR-T-01（测试不许调真实 CLI）；
     *   · 表现是这条用例偶发"run 一直没到终态"（真 CLI 起得来但没人喂它）。
     *
     * 这条用例要量的其实只有**列目录时**的解析结果（`managedPathsOf` 当场读工作区默认），
     * 与"这一轮跑在哪个 runtime 上"无关 ⇒ 所以先跑完这一轮，再切默认。
     */
    const conv = await makeConversation()
    const put = await putWorkspaceDefault('codex')
    assert.equal(put.status, 200, JSON.stringify(put.body))
    try {
      await mkdir(join(conv.dir, '.codex/skills/y'), { recursive: true })
      await writeFile(join(conv.dir, '.codex/skills/y/SKILL.md'), '# skill\n')
      await mkdir(join(conv.dir, '.claude'), { recursive: true })
      const listing = await json(`/api/conversations/${conv.id}/files`)
      assert.equal(listing.status, 200)
      const body = listing.body as Listing
      assert.equal(
        body.entries.find((e) => e.name === '.codex')?.managed,
        true,
        '工作区默认是 codex ⇒ .codex 是注入物',
      )
      assert.equal(
        body.entries.find((e) => e.name === '.claude')?.managed,
        false,
        '这时 .claude 就是 agent 自己的东西——写死 claude 的版本会把它误标成注入物',
      )
    } finally {
      await putWorkspaceDefault('')
    }
  })
})

describe('D49 ⑩：对话的工作目录（聊天右栏底部那一栏）', () => {
  test('★ 身份里认领了这条接口（界面据此决定画不画那一栏）', async () => {
    const { body } = await json('/api/identity')
    const caps = (body as { capabilities?: string[] }).capabilities ?? []
    assert.ok(caps.includes('conversation-files'), `capabilities 里要有它：${caps.join(', ')}`)
  })

  test('★ 列的是**接口报出来的那个目录**（与出 run 时同一个算法，不分叉）', async () => {
    const conv = await makeConversation()
    await writeFile(join(conv.dir, '结论.md'), '# 好\n')
    const { status, body } = await json(`/api/conversations/${conv.id}/files`)
    assert.equal(status, 200)
    const listing = body as Listing
    assert.equal(listing.workDir, conv.dir, '报出来的目录必须就是我往里写文件的目录')
    assert.ok(
      listing.entries.some((e) => e.name === '结论.md'),
      `写进去的文件要被列出来：${listing.entries.map((e) => e.name).join(', ')}`,
    )
    assert.equal(listing.exists, true)
  })

  /**
   * ★★ D466（使用者："路径的显示，你会真实判断文件是否存在吗"）：界面渲染路径时
   * **不碰文件系统**（只判形状），所以存在性是**事后批量问一次**。这条接口就是那一次。
   *
   * 判据必须与 `…/file` **同一条路**——"这里说存在、点开却 404"是这个功能最容易的坏法，
   * 所以这里两边都问一遍，要求答案一致。
   */
  test('★★ 批量存在的判断与 `…/file` 一致：在的答 true、不在的答 false', async () => {
    const conv = await makeConversation()
    await writeFile(join(conv.dir, '在.md'), '# 在\n')
    await mkdir(join(conv.dir, 'sub'), { recursive: true })
    await writeFile(join(conv.dir, 'sub', '也在.md'), '# 也在\n')
    const outsideName = `outside-${conv.id}.md`
    await writeFile(join(conv.dir, '..', outsideName), '# 外面\n')
    const outsideRel = `../${outsideName}`

    const qs = ['在.md', 'sub/也在.md', '不在.md', outsideRel]
      .map((p2) => `path=${encodeURIComponent(p2)}`)
      .join('&')
    const { status, body } = await json(`/api/conversations/${conv.id}/exists?${qs}`)
    assert.equal(status, 200, JSON.stringify(body))
    const answer = (body as { paths: Record<string, boolean> }).paths
    assert.deepEqual(answer, {
      '在.md': true,
      'sub/也在.md': true,
      '不在.md': false,
      [outsideRel]: true,
    })
    // 与真正打开那条路对一遍：说 true 的必须真能读到 200
    const ok = await fetch(`${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('在.md')}`)
    assert.equal(ok.status, 200, '回答 true 的路径，`…/file` 也该是 200')
    const bad = await fetch(`${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('不在.md')}`)
    assert.notEqual(bad.status, 200, '回答 false 的路径，`…/file` 不该是 200')
    const outsideRead = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent(outsideRel)}`,
    )
    assert.equal(outsideRead.status, 200, '工作目录外的文件也能通过 FileViewer 读取')
    assert.equal(await outsideRead.text(), '# 外面\n')
  })

  test('★ 平台注入的（`.claude/**`、`.agentdeck/**`）被标出来', async () => {
    const conv = await makeConversation()
    await mkdir(join(conv.dir, '.claude/skills/x'), { recursive: true })
    await writeFile(join(conv.dir, '.claude/skills/x/SKILL.md'), '# skill\n')
    await mkdir(join(conv.dir, 'out'), { recursive: true })
    await writeFile(join(conv.dir, 'out/a.txt'), 'a\n')

    const { body } = await json(`/api/conversations/${conv.id}/files`)
    const listing = body as Listing
    // ⚠️ 断言的是**性质**、不是一份写死的清单：跑过一轮之后目录里必然还有平台
    //    自己写的东西（`.claude/` 的注入物、`.agentdeck/` 的上下文文件），
    //    写死清单的测试会在平台多写一个目录时红——而那不是这一条要钉的事。
    assert.ok(
      listing.entries.some((e) => e.name === 'out'),
      `产出 out/ 要在列表里：${listing.entries.map((e) => e.name).join(', ')}`,
    )
    assert.ok(
      listing.entries.some((e) => e.name === '.claude'),
      '平台注入的 .claude/ 也要在列表里（它只是应该被弱化，不是被藏起来）',
    )
    assert.equal(listing.entries.find((e) => e.name === 'out')!.managed, false, 'out 是产出')
    assert.equal(listing.entries.find((e) => e.name === '.claude')!.managed, true, '.claude 是注入物')
    // ⚠️ **顺序不在这一层断言**：服务端返回的是目录自己的顺序（这里量到的就是
    //    `.agentdeck, .claude, out`），"产出在前、注入物在后"由界面那边的
    //    `sortWorkDirEntries` 保证（`apps/web/src/lib/workdir-view.test.ts` 里
    //    「产出在前、平台注入在后」那一条）。把顺序也写在这里，等于让两处各自
    //    声称自己负责它——而真正决定使用者看到什么的是界面那一处。
  })

  test('★ 一次只列一层：点开目录才取下一层', async () => {
    const conv = await makeConversation()
    await mkdir(join(conv.dir, 'out/deep'), { recursive: true })
    await writeFile(join(conv.dir, 'out/deep/b.txt'), 'b\n')

    const root = (await json(`/api/conversations/${conv.id}/files`)).body as Listing
    assert.ok(
      !root.entries.some((e) => e.path === 'out/deep/b.txt'),
      `深层的文件不该被一次拉回来：${root.entries.map((e) => e.path).join(', ')}`,
    )
    const out = root.entries.find((e) => e.name === 'out')
    assert.ok(out !== undefined, 'out/ 要在顶层')
    assert.equal(out.hasChildren, true, 'out 里有东西 ⇒ 界面要画展开箭头')

    const child = (
      await json(`/api/conversations/${conv.id}/files?dir=${encodeURIComponent('out/deep')}`)
    ).body as Listing
    assert.deepEqual(
      child.entries.map((e) => e.path),
      ['out/deep/b.txt'],
    )
  })

  test('★★ 目录还不存在 ⇒ exists:false（与"存在但是空的"分开）', async () => {
    const conv = await makeConversation()
    await rm(conv.dir, { recursive: true, force: true })
    const { status, body } = await json(`/api/conversations/${conv.id}/files`)
    assert.equal(status, 200, '目录不在不是错误：界面要说的是"还不存在"，不是一个报错')
    const listing = body as Listing
    assert.deepEqual(listing.entries, [])
    assert.equal(listing.exists, false)
    assert.equal(listing.workDir, conv.dir)
  })

  test('★★ `dir=../..` 被拒（400）——这条路由读的是使用者目录里的文件', async () => {
    const conv = await makeConversation()
    for (const bad of ['../../..', '..', '/etc', '../' + conv.id]) {
      const { status } = await json(
        `/api/conversations/${conv.id}/files?dir=${encodeURIComponent(bad)}`,
      )
      assert.equal(status, 400, `「${bad}」该被拒`)
    }
  })

  test('★★ 软链指向工作目录外 ⇒ 可以读，但打开计划明确不可写', async () => {
    const conv = await makeConversation()
    const outside = join(conv.dir, '..', `outside-${conv.id}.md`)
    await writeFile(outside, '外部内容\n', 'utf8')
    await symlink(outside, join(conv.dir, 'peek'))
    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('peek')}`,
    )
    assert.equal(res.status, 200, '软链跟随后的真实路径在本机存在，可以读取')
    assert.equal(await res.text(), '外部内容\n')

    const plan = await json(
      `/api/conversations/${conv.id}/open-plan?path=${encodeURIComponent(outside)}`,
    )
    assert.equal(plan.status, 200)
    assert.equal((plan.body as { action?: string }).action, 'viewer')
    assert.equal((plan.body as { canWrite?: boolean }).canWrite, false, '指向目录外的软链不能写')
  })

  test('★ 读文件：内容对，而且带着 sandbox 的 CSP（agent 写的 html 不能在这个源里跑脚本）', async () => {
    const conv = await makeConversation()
    await writeFile(join(conv.dir, 'note.txt'), 'hello\n')
    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('note.txt')}`,
    )
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'hello\n')
    const csp = res.headers.get('content-security-policy') ?? ''
    assert.match(csp, /sandbox/, `CSP 要带 sandbox，实际：${csp}`)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  })

  test('★ 从聊天页的文件栏打开后可以保存回原文件', async () => {
    const conv = await makeConversation()
    await writeFile(join(conv.dir, 'note.md'), '# 旧内容\n', 'utf8')
    const plan = await json(`/api/conversations/${conv.id}/open-plan?path=note.md`)
    assert.equal(plan.status, 200)
    assert.equal((plan.body as { canWrite?: boolean }).canWrite, true)

    const saved = await json(`/api/conversations/${conv.id}/file`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'note.md', text: '# 新内容\n' }),
    })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(await readFile(join(conv.dir, 'note.md'), 'utf8'), '# 新内容\n')

    const denied = await json(`/api/conversations/${conv.id}/file`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '../outside.md', text: 'x' }),
    })
    assert.equal(denied.status, 400)
  })

  test('聊天里的命令在对话工作目录执行，并返回完整结果', async () => {
    const conv = await makeConversation()
    await writeFile(
      join(conv.dir, 'command.cjs'),
      "require('node:fs').writeFileSync('command-cwd.txt', 'ok')\n",
      'utf8',
    )
    const ok = await postJson(`/api/conversations/${conv.id}/command`, {
      command: 'node command.cjs',
      shell: 'shell',
    })
    assert.equal(ok.status, 200, JSON.stringify(ok.body))
    const result = ok.body as { exitCode: number | null; cwd: string; stdout: string; stderr: string }
    assert.equal(result.exitCode, 0)
    assert.equal(result.cwd, conv.dir)
    assert.equal(await readFile(join(conv.dir, 'command-cwd.txt'), 'utf8'), 'ok')

    await writeFile(
      join(conv.dir, 'failed.cjs'),
      "console.error('failed-output'); process.exit(3)\n",
      'utf8',
    )
    const failed = await postJson(`/api/conversations/${conv.id}/command`, {
      command: 'node failed.cjs',
      shell: 'shell',
    })
    assert.equal(failed.status, 200)
    assert.equal((failed.body as { exitCode: number | null }).exitCode, 3)
    assert.match((failed.body as { stderr: string }).stderr, /failed-output/)

    assert.equal((await postJson(`/api/conversations/${conv.id}/command`, { command: ' ' })).status, 400)
  })

  test('临时会话不进入聊天列表', async () => {
    const created = await postJson('/api/conversations', {
      agentId,
      ephemeral: true,
      workDir: await makeTempDir('conv-files-ephemeral'),
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const id = (created.body as { conversation: { id: string } }).conversation.id
    const listed = await json('/api/conversations')
    const items = (listed.body as { items: Array<{ id: string }> }).items
    assert.equal(items.some((item) => item.id === id), false)
  })

  test('★★ HTML 走保留目录的地址后，相对图片和 Range 视频都从同目录解析', async () => {
    const conv = await makeConversation()
    await mkdir(join(conv.dir, 'doc', 'assets'), { recursive: true })
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    const video = Buffer.from(Array.from({ length: 32 }, (_, i) => i))
    await writeFile(join(conv.dir, 'doc', 'page.html'), '<img src="assets/figure.png"><video src="assets/demo.mp4"></video>')
    await writeFile(join(conv.dir, 'doc', 'assets', 'figure.png'), image)
    await writeFile(join(conv.dir, 'doc', 'assets', 'demo.mp4'), video)

    const htmlUrl = `${daemon.url}/api/conversations/${conv.id}/file/doc/page.html`
    const page = await fetch(htmlUrl)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') ?? '', /text\/html/)
    const csp = page.headers.get('content-security-policy') ?? ''
    assert.match(csp, /sandbox allow-scripts/)
    assert.equal(/allow-same-origin/.test(csp), false, '目录 URL 也不能放开同源')
    assert.match(csp, /img-src[^;]*http:\/\/127\.0\.0\.1:\*/i, '本地相对图片要获准加载')
    assert.match(csp, /media-src[^;]*http:\/\/127\.0\.0\.1:\*/i, 'HTML 里的本地视频要获准播放')

    const imageUrl = new URL('assets/figure.png', htmlUrl)
    assert.equal(imageUrl.pathname, `/api/conversations/${conv.id}/file/doc/assets/figure.png`)
    const imageRes = await fetch(imageUrl)
    assert.equal(imageRes.status, 200)
    assert.equal(imageRes.headers.get('content-type'), 'image/png')
    assert.ok(Buffer.from(await imageRes.arrayBuffer()).equals(image))

    const videoRes = await fetch(new URL('assets/demo.mp4', htmlUrl), {
      headers: { range: 'bytes=4-11' },
    })
    assert.equal(videoRes.status, 206, '目录 URL 也要复用流式媒体的 Range 路径')
    assert.equal(videoRes.headers.get('content-range'), 'bytes 4-11/32')
    assert.ok(Buffer.from(await videoRes.arrayBuffer()).equals(video.subarray(4, 12)))

    const ambiguous = await fetch(`${daemon.url}/api/conversations/${conv.id}/file/doc%2Fpage.html`)
    assert.equal(ambiguous.status, 400, '编码后的分隔符不能混进一个路径段')
  })

  test('★ 媒体：不带 Range 时回 200 + accept-ranges（浏览器据此知道能 seek）', async () => {
    const conv = await makeConversation()
    // 一段"视频"：内容是不是真视频不影响这条路由的性质（类型按后缀给）
    const bytes = Buffer.alloc(4096, 0x7a)
    await writeFile(join(conv.dir, 'clip.mp4'), bytes)

    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('clip.mp4')}`,
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'video/mp4', '类型要认出来（不然界面当二进制）')
    assert.equal(res.headers.get('accept-ranges'), 'bytes')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(Number(res.headers.get('content-length')), bytes.length)
    const got = Buffer.from(await res.arrayBuffer())
    assert.ok(got.equals(bytes), '整份字节要一模一样')
  })

  test('★ 媒体：Range ⇒ 206 + content-range，而且**只发那一段**', async () => {
    const conv = await makeConversation()
    const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256))
    await writeFile(join(conv.dir, 'clip.webm'), bytes)

    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('clip.webm')}`,
      { headers: { range: 'bytes=100-199' } },
    )
    assert.equal(res.status, 206)
    assert.equal(res.headers.get('content-type'), 'video/webm')
    assert.equal(res.headers.get('content-range'), `bytes 100-199/${bytes.length}`)
    assert.equal(Number(res.headers.get('content-length')), 100)
    const got = Buffer.from(await res.arrayBuffer())
    assert.equal(got.length, 100, '只该发要的那 100 字节')
    assert.ok(got.equals(bytes.subarray(100, 200)), '而且是**那一段**，不是从头开始')
  })

  test('★ 媒体：越界的 Range ⇒ 416（不是"忽略它回 200 整份"）', async () => {
    const conv = await makeConversation()
    await writeFile(join(conv.dir, 'clip.mkv'), Buffer.alloc(50, 3))

    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('clip.mkv')}`,
      { headers: { range: 'bytes=999-1200' } },
    )
    assert.equal(res.status, 416)
    assert.equal(res.headers.get('content-range'), 'bytes */50')
  })

  test('★ 媒体响应**不带**那条 sandbox 的 CSP——带了视频在新标签页里放不出来', async () => {
    const conv = await makeConversation()
    await writeFile(join(conv.dir, 'clip.mp3'), Buffer.alloc(32, 9))

    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('clip.mp3')}`,
    )
    assert.equal(res.headers.get('content-security-policy'), null)
    // 但 nosniff 必须在：那条 CSP 挡的是"当文档执行"，而 nosniff 挡的是"当文档解析"
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    await res.arrayBuffer()
  })

  test('★ 文本文件照旧带 sandbox 的 CSP（这条边界一个字都没松）', async () => {
    const conv = await makeConversation()
    await writeFile(join(conv.dir, 'page.html'), '<script>alert(1)</script>')
    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('page.html')}`,
    )
    assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/)
    await res.text()
  })

  test('★ PDF 照样带 sandbox 的 CSP（D503 放开的是界面那层属性，不是服务端这层）', async () => {
    const conv = await makeConversation()
    // 内容只要「像 PDF」就行——这条判据看的是头，不是字节
    await writeFile(join(conv.dir, 'paper.pdf'), '%PDF-1.4\n%%EOF\n')

    const res = await fetch(
      `${daemon.url}/api/conversations/${conv.id}/file?path=${encodeURIComponent('paper.pdf')}`,
    )
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /application\/pdf/)
    const csp = res.headers.get('content-security-policy') ?? ''
    /*
     * ★ 这一条是 D503 的**另一半**：界面把 PDF 的 iframe `sandbox` 属性去掉了
     *   （不去掉 Chrome 的内置阅读器不启动，点开是一块灰），很容易顺手把服务端
     *   这条 CSP 也一起去掉——那就白白丢了"不透明源"。
     *   量过的因果：只去 iframe 属性 ⇒ 正常渲染；只去服务端 CSP ⇒ 仍然空白。
     *   所以这里钉住：PDF 的 CSP 与其它文档**完全一样**。
     */
    assert.match(csp, /sandbox/, `PDF 的响应也要带 sandbox，实际：${csp}`)
    assert.equal(/allow-same-origin/.test(csp), false, '绝不要 allow-same-origin')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    await res.arrayBuffer()
  })

  test('★ 未知对话 ⇒ 404（别的 workspace 的也当不存在，同一口径）', async () => {
    const { status } = await json('/api/conversations/01NOTACONVERSATION00000000/files')
    assert.equal(status, 404)
  })
})

describe('★ 文件打开策略：设置、计划与读取路由共用同一份决定', () => {
  test('无后缀文本进查看器；关闭或超限后 /file 拒绝；可执行与二进制不许默认打开', async () => {
    const current = await json('/api/workspace/file-open-policy')
    assert.equal(current.status, 200)
    const original = (current.body as { policy: FileOpenPolicy }).policy
    const conv = await makeConversation()
    await writeFile(join(conv.dir, 'LICENSE'), 'plain text\n')
    await writeFile(join(conv.dir, 'note.md'), '# note\n')
    await writeFile(join(conv.dir, 'big.txt'), '1234')
    await writeFile(join(conv.dir, 'blob.bin'), Buffer.from([0x00, 0x01]))
    await writeFile(join(conv.dir, 'report.pptx'), 'fake presentation')
    await writeFile(join(conv.dir, 'run.command'), 'echo hi\n')
    await writeFile(join(conv.dir, 'run.sh'), 'echo hi\n')
    await writeFile(join(conv.dir, 'tool.py'), 'print("hi")\n')
    if (process.platform !== 'win32') {
      await chmod(join(conv.dir, 'run.sh'), 0o755)
      await chmod(join(conv.dir, 'tool.py'), 0o755)
    }
    const base = `/api/conversations/${conv.id}`

    try {
      const licensePlan = await json(`${base}/open-plan?path=LICENSE`)
      assert.equal(licensePlan.status, 200, JSON.stringify(licensePlan.body))
      assert.deepEqual(
        { category: (licensePlan.body as { category: string }).category, action: (licensePlan.body as { action: string }).action },
        { category: 'text', action: 'viewer' },
      )
      for (const path of ['run.sh', 'tool.py']) {
        const scriptPlan = await json(`${base}/open-plan?path=${path}`)
        assert.deepEqual(
          {
            category: (scriptPlan.body as { category: string }).category,
            action: (scriptPlan.body as { action: string }).action,
          },
          { category: 'text', action: 'viewer' },
          `${path} 应进入 FileViewer`,
        )
        assert.equal(
          (scriptPlan.body as { canOpenDefault: boolean }).canOpenDefault,
          path === 'tool.py' && process.platform === 'win32',
          `${path} 仍不能交给系统默认应用`,
        )
      }

      const policy = defaultFileOpenPolicy()
      policy.document.useViewer = false
      const saved = await putFileOpenPolicy(policy)
      assert.equal(saved.status, 200, JSON.stringify(saved.body))
      assert.deepEqual((saved.body as { policy: FileOpenPolicy }).policy, policy)
      const identity = await json('/api/identity')
      assert.deepEqual((identity.body as { fileOpenPolicy?: FileOpenPolicy }).fileOpenPolicy, policy)

      const documentPlan = await json(`${base}/open-plan?path=note.md`)
      assert.equal(documentPlan.status, 200)
      assert.deepEqual(
        {
          action: (documentPlan.body as { action: string }).action,
          reason: (documentPlan.body as { reason: string }).reason,
        },
        { action: 'default-app', reason: 'viewer-disabled' },
      )
      const blocked = await json(`${base}/file?path=note.md`)
      assert.equal(blocked.status, 409)
      assert.equal((blocked.body as { code?: string }).code, 'file_open_blocked')

      policy.text.maxBytes = 3
      assert.equal((await putFileOpenPolicy(policy)).status, 200)
      const tooLarge = await json(`${base}/file?path=big.txt`)
      assert.equal(tooLarge.status, 413)
      assert.equal((tooLarge.body as { plan?: { reason?: string } }).plan?.reason, 'too-large')
      const scriptTooLarge = await json(`${base}/open-plan?path=run.sh`)
      assert.deepEqual(
        {
          action: (scriptTooLarge.body as { action: string }).action,
          reason: (scriptTooLarge.body as { reason: string }).reason,
          canOpenDefault: (scriptTooLarge.body as { canOpenDefault: boolean }).canOpenDefault,
        },
        { action: 'reveal', reason: 'too-large', canOpenDefault: false },
      )

      const officePlan = await json(`${base}/open-plan?path=report.pptx`)
      assert.deepEqual(
        {
          category: (officePlan.body as { category: string }).category,
          action: (officePlan.body as { action: string }).action,
        },
        { category: 'office', action: 'default-app' },
      )

      const executablePlan = await json(`${base}/open-plan?path=run.command`)
      assert.deepEqual(
        {
          category: (executablePlan.body as { category: string }).category,
          action: (executablePlan.body as { action: string }).action,
        },
        { category: 'executable', action: 'reveal' },
      )
      const deniedPaths = ['run.command', 'blob.bin', 'run.sh']
      if (process.platform !== 'win32') deniedPaths.push('tool.py')
      for (const path of deniedPaths) {
        const denied = await json(`${base}/open`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path, mode: 'default' }),
        })
        assert.equal(denied.status, 400, `${path} 不许交给系统默认应用：${JSON.stringify(denied.body)}`)
        assert.equal((denied.body as { code?: string }).code, 'not_safe_for_default_app')
      }
    } finally {
      const restored = await putFileOpenPolicy(original)
      assert.equal(restored.status, 200, '测试结束必须恢复原来的策略')
    }
  })

  test('大文本默认按行只读；对话与 run 路由都不打整份文件，切到默认应用后立即回退', async () => {
    const current = await json('/api/workspace/file-open-policy')
    assert.equal(current.status, 200)
    const original = (current.body as { policy: FileOpenPolicy }).policy
    const conv = await makeConversation()
    const body = Buffer.concat([
      Buffer.from('first\nsecond\n'),
      Buffer.alloc(8 * 1024 * 1024, 0x61),
      Buffer.from('\nlast'),
    ])
    await writeFile(join(conv.dir, 'huge.log'), body)
    const conversationBase = `/api/conversations/${conv.id}`
    const runBase = `/api/runs/${conv.runId}`

    try {
      const plan = await json(`${conversationBase}/open-plan?path=huge.log`)
      assert.equal(plan.status, 200, JSON.stringify(plan.body))
      assert.deepEqual(
        {
          action: (plan.body as { action: string }).action,
          reason: (plan.body as { reason: string }).reason,
          viewerMode: (plan.body as { viewerMode: string | null }).viewerMode,
        },
        { action: 'viewer', reason: 'viewer', viewerMode: 'readonly-lines' },
      )

      const full = await json(`${conversationBase}/file?path=huge.log`)
      assert.equal(full.status, 409)
      assert.equal((full.body as { code?: string }).code, 'file_requires_line_reader')

      for (const base of [conversationBase, runBase]) {
        const page = await json(`${base}/file-lines?path=huge.log&start=1&count=2`)
        assert.equal(page.status, 200, JSON.stringify(page.body))
        assert.deepEqual(
          (page.body as { lines: Array<{ number: number; text: string }> }).lines.map((line) => ({
            number: line.number,
            text: line.text,
          })),
          [
            { number: 1, text: 'first' },
            { number: 2, text: 'second' },
          ],
        )
      }

      const external = defaultFileOpenPolicy()
      external.text.largeFileMode = 'default-app'
      assert.equal((await putFileOpenPolicy(external)).status, 200)
      const fallback = await json(`${conversationBase}/open-plan?path=huge.log`)
      assert.deepEqual(
        {
          action: (fallback.body as { action: string }).action,
          reason: (fallback.body as { reason: string }).reason,
        },
        { action: 'default-app', reason: 'large-file' },
      )
      const blocked = await json(`${runBase}/file-lines?path=huge.log&start=1&count=1`)
      assert.equal(blocked.status, 409)
      assert.equal((blocked.body as { code?: string }).code, 'file_open_blocked')
    } finally {
      assert.equal((await putFileOpenPolicy(original)).status, 200, '测试结束必须恢复原来的策略')
    }
  })
})
