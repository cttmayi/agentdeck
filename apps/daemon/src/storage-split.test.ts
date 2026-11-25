/**
 * ★ D281：**功能数据与日志分两棵树**（使用者："功能和日志分开存储，不要混在一起，也不能把
 * 功能需要的东西放 log 目录下"；"我指的日志主要是为软件 DEBUG 用的"）。
 *
 * 这份测试钉的是**分层的两条判据**，而不是某个实现细节：
 *
 *   ① **形状**：`db/` 里是集合与每条 run 的结果摘要；`logs/` 里只许有消息流与审计
 *      （多一个文件就红——"别再把功能塞进 logs/"是这条的全部意义）；
 *   ② **删得掉**：把整个 `logs/` 删掉之后，**功能侧照样给得出东西**——任务详情的
 *      `output`、对话里的回复、起草的 ③ 任务块都来自 `result.json`，不是流水。
 *
 * ⚠️ 为什么必须是一条 e2e（而不是只测 `readRunOutcome`）：这条 bug 的本质是
 *   "功能**读到**了日志里的东西"，只有真跑一条 run、真删掉日志、再真去读接口，
 *   才能证明那条路已经改道。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { access, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AsyncQueue } from '@agentdeck/agent-core'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 假后端：吐一句文本就收工（NFR-T-01：测试绝不调真 CLI）。
 *
 * 形状照 `AgentBackend.execute` 的契约：返回一个 `AgentSession`
 * （`messages` 异步序列 + `result` promise），**不是**直接返回 async iterable。
 */
function textBackend(text: string): unknown {
  return {
    key: 'generic',
    protocol: 'stream-json',
    rejectDetectable: false,
    async probe() {
      return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
    },
    async execute() {
      const queue = new AsyncQueue<{ type: string; content: string; tool: string | null }>()
      queue.push({ type: 'status', content: '会话已启动', tool: null })
      queue.push({ type: 'text', content: text, tool: null })
      queue.close()
      return {
        messages: queue,
        result: Promise.resolve({
          status: 'completed' as const,
          output: text,
          error: null,
          durationMs: 5,
          sessionId: 'fake-split-1',
          usage: null,
          exitCode: 0,
        }),
        async cancel() {
          queue.close()
        },
        lastActivityAt: () => Date.now(),
      }
    },
  }
}

const exists = (p: string): Promise<boolean> => access(p).then(() => true).catch(() => false)

test('★★★ 一条 run 跑完：结果进 db/、流水进 logs/，删掉 logs/ 之后功能仍然读得回来', async () => {
  const dataDir = await makeTempDir('split-data')
  const workRoot = await makeTempDir('split-work')
  const FINAL = '这是这次跑出来的结论：三条都验过了。'
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: textBackend(FINAL) as never,
      // 随包技能与这件事无关 ⇒ 关掉，别让夹具库多出两条（判据只看 run）
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: () => {},
    })
    const json = async <T>(path: string, init?: RequestInit): Promise<T> =>
      (await (await fetch(`${daemon!.url}${path}`, init)).json()) as T

    // ── 先聊一句：对话里 agent 的回复**过去只存在流水里**，是这次改动的核心一条 ──
    // 对话要指定执行者：取库里那条内置「助手」（唯一一个能聊天的平台成员）
    const agents = await json<{ agents: Array<{ id: string; name: string; entries?: string[] }> }>(
      '/api/agents',
    )
    const chatAgent = agents.agents.find((a) => (a.entries ?? []).includes('chat'))
    assert.ok(chatAgent, '要有一个能聊天的智能体（内置助手）')
    const conv = await json<{ conversation?: { id: string }; id?: string }>('/api/conversations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: chatAgent.id, text: '在吗？', title: '分层验证对话' }),
    })
    const convId = String(conv.conversation?.id ?? conv.id ?? '')
    assert.notEqual(convId, '', `要建出一条对话（回执：${JSON.stringify(conv).slice(0, 200)}）`)

    // ── 跑一条真任务（走 task 一条龙：建任务 + 提交 + 等终态）──
    const started = await fetch(`${daemon.url}/api/task`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // `/api/task` 只收"干什么"（prompt / workDir / agent / maxTurns / wait）
      body: JSON.stringify({ prompt: '分层验证：随便看看', wait: 30 }),
    })
    const payload = (await started.json()) as { runId?: string; output?: string | null }
    const runId = String(payload['runId'] ?? '')
    assert.notEqual(runId, '', `要跑出一条 run（回执：${JSON.stringify(payload).slice(0, 200)}）`)
    assert.equal(payload['output'], FINAL, '功能侧（payload.output）要拿到终稿')

    // ── ① 形状：db/ 与 logs/ 各就各位 ──
    const wsId = (await json<{ collections: Array<{ workspaceId: string }> }>(
      '/api/maintenance/storage',
    )).collections[0]!.workspaceId
    const dbRuns = join(dataDir, 'db', 'workspaces', wsId, 'runs')
    const collections = join(dataDir, 'db', 'workspaces', wsId, 'collections')
    const logRuns = join(dataDir, 'logs', 'workspaces', wsId, 'runs')

    assert.ok(await exists(join(dbRuns, `${runId}.json`)), '结果摘要要在 db/ 里（功能数据）')
    assert.ok(await exists(join(collections, 'run.jsonl')), '集合在 db/ 里（它们是库，不是日志）')
    assert.ok(await exists(join(logRuns, `${runId}.jsonl`)), '消息流在 logs/ 里（排查用）')
    assert.ok(
      await exists(join(dataDir, 'logs', 'workspaces', wsId, 'audit', 'audit.jsonl')),
      '审计在 logs/ 里（删了不影响功能）',
    )

    // 内容也对：摘要里有终稿，流水里有那些只有排查才要的行
    const outcome = JSON.parse(await readFile(join(dbRuns, `${runId}.json`), 'utf8')) as {
      finalText: string | null
      taskBlock: string | null
    }
    assert.equal(outcome.finalText, FINAL)
    assert.ok((outcome.taskBlock ?? '').length > 0, '③ 任务块也要进摘要（起草页靠它）')
    const stream = await readFile(join(logRuns, `${runId}.jsonl`), 'utf8')
    assert.match(stream, /工作目录：|第一句话/, '流水里该有那些排查行')

    // ── ② logs/ 只许有消息流与审计（这条是"别再把功能塞进 logs/"的唯一判据）──
    const stale = (await readdir(join(dataDir, 'logs', 'workspaces', wsId), { recursive: true }))
      .filter((p) => typeof p === 'string' && p.endsWith('.jsonl'))
      // `readdir(recursive)` 给的是相对路径（`runs/x.jsonl`），别写成绝对路径的正则
      .filter((p) => !/^runs\/[^/]+\.jsonl$/.test(p) && p !== 'audit/audit.jsonl')
    assert.deepEqual(stale, [], `logs/ 里出现了不认识的文件：${stale.join('、')}`)

    // ── ③ 删掉整个 logs/：功能照样读得回来 ──
    await daemon.close()
    daemon = null
    await rm(join(dataDir, 'logs'), { recursive: true, force: true })

    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: textBackend(FINAL) as never,
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: () => {},
    })
    const again = async <T>(path: string): Promise<T> =>
      (await (await fetch(`${daemon!.url}${path}`)).json()) as T
    const afterPayload = await again<{ output: string | null; transcript: string }>(
      `/api/task/${runId}`,
    )
    assert.equal(afterPayload.output, FINAL, '日志删了，「最后结果/payload.output」仍然要在（读 result.json）')
    assert.equal(afterPayload.transcript, '', '全文流水确实没了（它本来就该随日志走）')
    const messages = await again<{ messages: unknown[] }>(`/api/runs/${runId}/messages`)
    assert.deepEqual(messages.messages, [], '流水确实被删干净了')
    // ⚠️ 列表里的字段是 `runId`（摘要形状），不是 `id`
    /*
     * 对话视图（`GET /api/conversations/:id`）：回复**过去只存在流水里**，现在走结果摘要。
     * 日志被删掉之后，这里仍然要说得出来 agent 回了什么。
     */
    const chat = await again<{ turns: Array<{ userText: string; output: string | null }> }>(
      `/api/conversations/${convId}`,
    )
    const firstTurn = chat.turns[0]
    assert.ok(firstTurn, '对话要有一轮')
    assert.equal(firstTurn.userText, '在吗？', '你说的话在功能数据里（chat-turn）')
    assert.equal(
      firstTurn.output,
      FINAL,
      '日志删了，对话里 agent 的回复仍然要在（读 result.json，不读流水）',
    )
    const runs = await again<{ runs: Array<{ runId: string; status: string }> }>('/api/runs')
    const mine = runs.runs.find((r) => r.runId === runId)
    assert.ok(mine, `run 记录（功能数据）还在（回答：${JSON.stringify(runs).slice(0, 200)}）`)
    assert.equal(mine.status, 'completed', 'run 的状态也要还在（集合在 db/）')
  } finally {
    if (daemon !== null) await daemon.close()
    await cleanup(dataDir)
    await cleanup(workRoot)
  }
})

/**
 * ★ D281 的另一半：**旧 run 也要补上结果摘要**。
 *
 * 不补的话，"删掉 logs/ 不影响功能"这句只对**新** run 成立——老历史一删就空，
 * 而那正是这次要拆掉的那种半截承诺。这条测试造一条"没有摘要但有流水"的 run
 * （D281 之前跑出来的形状），走一次启动对账，再删 logs/ 验证功能仍然读得回来。
 */
test('★★★ 旧 run（只有流水、没有 result.json）⇒ 启动对账补上摘要；之后删 logs/ 仍读得回来', async () => {
  const dataDir = await makeTempDir('backfill-data')
  const workRoot = await makeTempDir('backfill-work')
  const FINAL = '老 run 的结论：那份摘要是补出来的。'
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: textBackend(FINAL) as never,
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: () => {},
    })
    const json = async <T>(path: string, init?: RequestInit): Promise<T> =>
      (await (await fetch(`${daemon!.url}${path}`, init)).json()) as T
    const started = await fetch(`${daemon.url}/api/task`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '补摘要验证', wait: 30 }),
    })
    const runId = String(((await started.json()) as { runId?: string }).runId ?? '')
    assert.notEqual(runId, '', '要跑出一条 run')

    // 把摘要删掉，伪装成"这条 run 是 D281 之前跑的"（流水留着）
    await daemon.close()
    daemon = null
    const wsIds = await readdir(join(dataDir, 'db', 'workspaces'))
    const wsId = wsIds[0]!
    const outcomePath = join(dataDir, 'db', 'workspaces', wsId, 'runs', `${runId}.json`)
    await rm(outcomePath, { force: true })

    // 再起一次：启动对账应当把它补回来
    const infos: string[] = []
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: textBackend(FINAL) as never,
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: (m) => infos.push(m),
    })
    assert.ok(
      infos.some((m) => m.includes('旧 run 的结果摘要已补齐')),
      `启动日志要说清补了几条（实际：${infos.join(' | ')}）`,
    )
    const again = async <T>(path: string): Promise<T> =>
      (await (await fetch(`${daemon!.url}${path}`)).json()) as T
    // 摘要真写回去了
    const raw = JSON.parse(await readFile(outcomePath, 'utf8')) as { finalText: string | null }
    assert.equal(raw.finalText, FINAL, '补出来的摘要里要有终稿')

    // 删掉 logs/ 之后，功能侧仍然拿得到那段文本
    await daemon.close()
    daemon = null
    await rm(join(dataDir, 'logs'), { recursive: true, force: true })
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: textBackend(FINAL) as never,
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: () => {},
    })
    const after = await again<{ output: string | null }>(`/api/task/${runId}`)
    assert.equal(after.output, FINAL, '补过摘要的旧 run：删了日志也照样读得回来')
    void json
  } finally {
    if (daemon !== null) await daemon.close()
    await cleanup(dataDir)
    await cleanup(workRoot)
  }
})
