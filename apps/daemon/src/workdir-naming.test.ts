/**
 * ★★ D496：**自动工作目录的名字是"创建时间到毫秒"，并且在开门那一刻就记进记录**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这条要端到端钉
 * ══════════════════════════════════════════════════════════════════
 *
 * 改之前目录名是 `<前缀>-<对象 id>`（ULID），**每次现算**：`workDir` 为 null 就按 id
 * 推导。这条"能推导"的性质被四处依赖（删对话预览、引用素材算原对话目录、孤儿扫描、
 * 附件），所以换个名字方案时最容易出的错不是"名字不好看"，而是**某处还在按 id 推导**
 * ——那种错在界面上表现为"同一个对话有两个目录"，而两处都不报错。
 *
 * 所以这里量的是**三件事**：
 *   ① 名字形状是 `chat-<17 位数字>` / `issue-<17 位数字>`（`ls` 一眼看得出是哪天开的）；
 *   ② 记录里**存着**那个路径（`conversation.workDir` / `issue.workDir` 非 null），
 *      而且磁盘上真的建出来了（撞名判据就是 `mkdir` 的 `EEXIST`）；
 *   ③ **run 真正干活的目录 = 记录里那个**（不是推导出来的 `chat-<id>`），
 *      第二轮（重试/续聊）仍在同一间屋——"重试能接着做"这条语义不许丢。
 *
 * ⚠️ 假后端（NFR-T-01）：不起任何真 CLI。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { stat } from 'node:fs/promises'
import { basename, isAbsolute, relative } from 'node:path'
import type {
  AgentBackend,
  AgentMessage,
  AgentSession,
  ExecOptions,
} from '@agentdeck/agent-core'
import { AsyncQueue } from '@agentdeck/agent-core'
import type { Run } from '@agentdeck/protocol'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/** 假后端：一句话就完成。测试要的是"目录落在哪儿"，不是模型说什么。 */
class ReplyBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true
  readonly seenWorkDirs: string[] = []

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    this.seenWorkDirs.push(opts.workDir)
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '好。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed' as const,
        output: '好。',
        error: null,
        durationMs: 1,
        sessionId: 'sess-fake',
        exitCode: 0,
      }),
      async cancel() {},
      lastActivityAt: () => Date.now(),
    }
  }
}

interface Ctx {
  url: string
  workRoot: string
  backend: ReplyBackend
}

async function withDaemon(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
  const dataDir = await makeTempDir('workdir-naming')
  const workRoot = await makeTempDir('workdir-naming-work')
  const backend = new ReplyBackend()
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    workRoot,
    backend,
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    await fn({ url: daemon.url, workRoot, backend })
  } finally {
    await daemon.close()
    await cleanup(dataDir)
    await cleanup(workRoot)
  }
}

async function postJson(
  url: string,
  path: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text === '' ? null : JSON.parse(text) }
}

/** 找一个能聊天的执行者（daemon 首启会播种「智能体生成者」）。 */
async function anyChatAgent(url: string): Promise<string> {
  const body = (await (await fetch(`${url}/api/agents`)).json()) as {
    agents: Array<{ id: string; name: string }>
  }
  const agent = body.agents.find((a) => a.name === '智能体生成者') ?? body.agents[0]
  assert.ok(agent, '夹具里应当至少有一个可聊天的执行者')
  return agent.id
}

/**
 * 等 run 落定。
 * ⚠️ 必须等：`/api/runs/:id` 一建好就能读到（那时 `workDir` 已经写进去了），但**后端
 *    还没被调用**——不等就断言"CLI 拿到哪个目录"会读到 undefined（第一次就这么红的）。
 */
async function waitTerminal(url: string, runId: string): Promise<Run> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const run = (await (await fetch(`${url}/api/runs/${runId}`)).json()) as Run
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
      return run
    }
    if (Date.now() > deadline) throw new Error(`run ${runId} 在 10s 内没有落定`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

const STAMP_NAME = /^chat-\d{17}$/
const ISSUE_NAME = /^issue-\d{17}$/

describe('★★ D496：自动目录的名字与归属', () => {
  test('新建对话：名字是创建时间戳、目录建出来了、路径记在记录里', async () => {
    await withDaemon(async ({ url, workRoot }) => {
      const agentId = await anyChatAgent(url)
      const created = await postJson(url, '/api/conversations', { agentId, text: '' })
      assert.equal(created.status, 201)
      const conversation = (created.body as { conversation: { id: string; workDir: string | null } })
        .conversation
      assert.ok(conversation.workDir, 'D496：自动分配的目录也要落库（不再靠 id 推导）')
      const name = basename(conversation.workDir)
      assert.match(name, STAMP_NAME, `目录名应当是 chat-<17 位数字>，实际 ${name}`)
      // ⚠️ 反过来钉住"没在按 id 推导"：名字里不许出现对话 id
      assert.ok(!name.includes(conversation.id), '名字里不该再有对象 id')
      assert.equal((await stat(conversation.workDir)).isDirectory(), true)
      const rel = relative(workRoot, conversation.workDir)
      assert.ok(rel !== '' && !rel.startsWith('..') && !isAbsolute(rel))
    })
  })

  test('★ 两个对话同时开：两间屋，绝不共用（撞名要退让）', async () => {
    await withDaemon(async ({ url }) => {
      const agentId = await anyChatAgent(url)
      const dirs = new Set<string>()
      for (let i = 0; i < 5; i += 1) {
        const created = await postJson(url, '/api/conversations', { agentId, text: '' })
        const conversation = (created.body as { conversation: { workDir: string | null } }).conversation
        assert.ok(conversation.workDir)
        dirs.add(conversation.workDir)
      }
      assert.equal(dirs.size, 5, '五个对话必须是五个目录（撞名就往后挪一毫秒）')
    })
  })

  test('★ 聊一轮：run 真正干活的地方 = 记录里的那个目录；第二轮还是同一间屋', async () => {
    await withDaemon(async ({ url, backend }) => {
      const agentId = await anyChatAgent(url)
      const created = await postJson(url, '/api/conversations', { agentId, text: '' })
      const conversation = (created.body as { conversation: { id: string; workDir: string | null } })
        .conversation
      const dir = conversation.workDir
      assert.ok(dir)

      const first = await postJson(url, `/api/conversations/${conversation.id}/turns`, {
        text: '第一轮',
      })
      assert.equal(first.status, 202)
      const firstRunId = (first.body as { runId: string }).runId
      const firstRun = await waitTerminal(url, firstRunId)
      assert.equal(firstRun.workDir, dir, 'run 的目录必须就是记录里那个（不是 chat-<id>）')
      assert.deepEqual(backend.seenWorkDirs.at(-1), dir, 'CLI 真正拿到的目录也要是它')

      const second = await postJson(url, `/api/conversations/${conversation.id}/turns`, {
        text: '第二轮',
      })
      const secondRunId = (second.body as { runId: string }).runId
      const secondRun = await waitTerminal(url, secondRunId)
      assert.equal(secondRun.workDir, dir, '第二轮（重试/续聊）还在同一间屋——D27 的语义不许丢')

      // 记录也没被改写
      const after = (await (await fetch(`${url}/api/conversations/${conversation.id}`)).json()) as {
        workDir: string | null
      }
      assert.equal(after.workDir, dir)
    })
  })

  test('★ 新建任务：`issue-<时间戳>`，同样落库并建出来', async () => {
    await withDaemon(async ({ url }) => {
      const created = await postJson(url, '/api/issues', { title: '一个任务' })
      assert.equal(created.status, 201)
      const issue = created.body as { id: string; workDir: string | null }
      assert.ok(issue.workDir, 'D496：任务也把目录记下来（`Issue.workDir`）')
      const name = basename(issue.workDir)
      assert.match(name, ISSUE_NAME, `目录名应当是 issue-<17 位数字>，实际 ${name}`)
      assert.equal((await stat(issue.workDir)).isDirectory(), true)
    })
  })

  test('★ 使用者指定的目录不受影响（显式优先，并且原样记下来）', async () => {
    await withDaemon(async ({ url }) => {
      const mine = await makeTempDir('workdir-naming-mine')
      try {
        const agentId = await anyChatAgent(url)
        const created = await postJson(url, '/api/conversations', {
          agentId,
          text: '',
          workDir: mine,
        })
        const conversation = (created.body as { conversation: { workDir: string | null } })
          .conversation
        assert.equal(conversation.workDir, mine, '显式指定的目录不许被换成平台分配的那个')
      } finally {
        await cleanup(mine)
      }
    })
  })
})
