/**
 * **暂停（取消）的那一轮也必须留下 sessionId**，且下一轮必须还能接上上文（D491）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这是怎么发现的
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者报：「发现我暂停后，遗忘之前的沟通了」。查那条 chat 的四轮记录：
 *
 *   第 1 轮 completed，sessionId=01a2…abd4
 *   第 2 轮 completed，恢复同一会话（答对"你上一句说的是「你是谁」"）
 *   第 3 轮 **cancelled**（`cancelled_by_user`），`sessionId=null`  ← 使用者点了暂停
 *   第 4 轮 **全新 thread**，日志写着"上一次 run 没有留下 sessionId，无从恢复"
 *          ⇒ agent 只看到这一句，回"你在我这儿只说过这一句"
 *
 * 根因在执行器的取消分支：`#finish(runId, 'cancelled', null, {...})` **没传 sessionId**
 * （成功分支与失败分支都传了——D487 那一批给失败分支补过一次，取消分支漏在外），
 * 于是"一次暂停 = 整段上文永久切断"。而平台其实**早就知道**那个 id：这一轮正在
 * 恢复 `resume.sessionId`，CLI 也可能已经回过 thread/start。
 *
 * ══════════════════════════════════════════════════════════════════
 * 两层修复，各自有判据
 * ══════════════════════════════════════════════════════════════════
 *
 *   ① 执行器：取消分支也落 `sessionId`（`result.sessionId ?? resume.sessionId`）；
 *   ② 聊天：回溯到**最近一条真的带 sessionId 的 run**，而不是死盯"上一条 run"
 *      —— 兜住"某条 run 在 CLI 报出会话之前就结束"这种更早的漏洞。
 *
 * ⚠️ 用假后端（NFR-T-01）：它像真后端一样**先报 sessionId，然后一直不结束**，
 *    好让测试有机会去取消它。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type ExecOptions,
  type AgentSession,
} from '@agentdeck/agent-core'
import { ulid, type Run, type RunId } from '@agentdeck/protocol'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 假后端：`hold` 指定的那几次执行**永不结束**（等被取消），其余正常完成。
 * 每次都上报 sessionId——真实 CLI 在 turn 一开始就有会话 id。
 */
class HoldThenReplyBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true
  readonly seenResume: Array<string | null> = []
  #holds: boolean[]
  #executeGate: Promise<void> | undefined
  sessionId = 'sess-from-cli'

  constructor(holds: boolean[], executeGate?: Promise<void>) {
    this.#holds = [...holds]
    this.#executeGate = executeGate
  }

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    await this.#executeGate
    this.seenResume.push(opts.resumeSessionId ?? null)
    const hold = this.#holds.shift() ?? false
    const queue = new AsyncQueue<AgentMessage>()
    let cancel = (): void => {}
    if (!hold) {
      queue.push({ type: 'text', content: '好。' })
      queue.close()
    }
    return {
      messages: queue,
      result: new Promise((resolve) => {
        cancel = () => {
          queue.close()
          /*
           * ⚠️ 后端结果的 `status` 只有 completed / failed 两种（协议就是这么定的）：
           *   "这一轮是被使用者取消的"由执行器从 `cancellationRequested` 判，
           *   不靠后端自报。这里按真实形状返回 failed + 非 0 退出码。
           */
          resolve({
            status: 'failed' as const,
            output: '',
            error: '使用者取消了这次执行',
            durationMs: 5,
            // ★ 关键：取消时也报会话 id（真实 CLI 中途被杀时同样有）
            sessionId: this.sessionId,
            exitCode: 143,
          })
        }
        if (!hold) {
          resolve({
            status: 'completed' as const,
            output: '好。',
            error: null,
            durationMs: 5,
            sessionId: this.sessionId,
            exitCode: 0,
          })
        }
      }),
      async cancel() {
        cancel()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

async function withDaemon<T>(
  holds: boolean[],
  fn: (url: string, backend: HoldThenReplyBackend) => Promise<T>,
  executeGate?: Promise<void>,
): Promise<T> {
  const dataDir = await makeTempDir('resume-after-cancel')
  const backend = new HoldThenReplyBackend(holds, executeGate)
  const d = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend,
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    return await fn(d.url, backend)
  } finally {
    await d.close()
    await cleanup(dataDir)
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

async function waitTerminal(url: string, runId: string): Promise<Run> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const run = (await (await fetch(`${url}/api/runs/${runId}`)).json()) as Run
    if (['completed', 'failed', 'cancelled'].includes(run.status)) return run
    if (Date.now() > deadline) throw new Error(`run ${runId} 没有在限时内到终态（${run.status}）`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** 等这条 run 真的进到 running（不然取消会打在"还没开始"上，测不到取消分支）。 */
async function waitRunning(url: string, runId: string): Promise<void> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const run = (await (await fetch(`${url}/api/runs/${runId}`)).json()) as Run
    if (run.status === 'running') return
    if (['completed', 'failed', 'cancelled'].includes(run.status)) return
    if (Date.now() > deadline) throw new Error(`run ${runId} 没有进 running（${run.status}）`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** 建一条执行者（D161：首启不再播种普通智能体，随便传个 id 会 400）。 */
async function createAgent(url: string, name: string): Promise<string> {
  const res = await fetch(`${url}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, instructions: '' }),
  })
  const body = (await res.json()) as { id: string }
  if (res.status !== 201) throw new Error(`建执行者失败：${res.status} ${JSON.stringify(body)}`)
  return body.id
}

describe('★★★ D491：暂停之后必须还能接上上文', () => {
  test('★★★ running 状态已出现、会话还没建好时，取消也要成功并生效', async () => {
    let releaseExecute = (): void => {}
    const executeGate = new Promise<void>((resolve) => {
      releaseExecute = resolve
    })

    await withDaemon(
      [true],
      async (url) => {
        const agentId = await createAgent(url, '取消夹具')
        const created = await postJson(url, '/api/conversations', { agentId, text: '' })
        const conversationId = (created.body as { conversation: { id: string } }).conversation.id
        const turn = await postJson(url, `/api/conversations/${conversationId}/turns`, {
          text: '取消我',
        })
        const runId = (turn.body as { runId: string }).runId as RunId

        await waitRunning(url, runId)
        try {
          const cancelled = await postJson(url, `/api/runs/${runId}/cancel`, {})
          assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))

          releaseExecute()
          const run = await waitTerminal(url, runId)
          assert.equal(run.status, 'cancelled')
        } finally {
          releaseExecute()
        }
      },
      executeGate,
    )
  })

  test('★★★ 被取消的那一轮也要把 sessionId 落库（不然一次暂停就永久断上文）', async () => {
    await withDaemon([true], async (url) => {
      const agentId = await createAgent(url, '暂停夹具')
      const created = await postJson(url, '/api/conversations', {
        agentId,
        text: '',
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const conversationId = (created.body as { conversation: { id: string } }).conversation.id
      const turn = await postJson(url, `/api/conversations/${conversationId}/turns`, { text: '你是谁' })
      assert.equal(turn.status, 202, JSON.stringify(turn.body))
      const runId = (turn.body as { runId: string }).runId as RunId

      await waitRunning(url, runId)
      const cancelled = await postJson(url, `/api/runs/${runId}/cancel`, {})
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))

      const run = await waitTerminal(url, runId)
      assert.equal(run.status, 'cancelled', '前提：这次真的被取消了')
      assert.equal(run.failureReason, 'cancelled_by_user')
      assert.equal(
        run.sessionId,
        'sess-from-cli',
        '★ 取消也要存下 sessionId —— 取消不改变"这次对话在哪个会话里"，丢掉它等于扔掉整段上文',
      )
    })
  })

  test('★★★ 暂停之后再问一句：CLI 真的收到了 resume 的会话 id（不是全新开始）', async () => {
    await withDaemon([false, true, false], async (url, backend) => {
      const agentId = await createAgent(url, '暂停夹具')
      const created = await postJson(url, '/api/conversations', { agentId, text: '' })
      const conversationId = (created.body as { conversation: { id: string } }).conversation.id

      // 第 1 轮：正常完成，建立会话
      const first = await postJson(url, `/api/conversations/${conversationId}/turns`, { text: '你是谁' })
      const firstRunId = (first.body as { runId: string }).runId as RunId
      await waitTerminal(url, firstRunId)

      // 第 2 轮：卡住 ⇒ 使用者点暂停
      const second = await postJson(url, `/api/conversations/${conversationId}/turns`, { text: '你看看' })
      const secondRunId = (second.body as { runId: string }).runId as RunId
      await waitRunning(url, secondRunId)
      await postJson(url, `/api/runs/${secondRunId}/cancel`, {})
      const cancelled = await waitTerminal(url, secondRunId)
      assert.equal(cancelled.status, 'cancelled', '前提：第 2 轮真的被取消')

      // 第 3 轮：必须**接着上次说**
      const third = await postJson(url, `/api/conversations/${conversationId}/turns`, {
        text: '上一句我说的是什么',
      })
      const thirdRunId = (third.body as { runId: string }).runId as RunId
      await waitTerminal(url, thirdRunId)

      assert.deepEqual(
        backend.seenResume,
        [null, 'sess-from-cli', 'sess-from-cli'],
        '★ 第 2 轮该恢复第 1 轮的会话；**第 3 轮该恢复同一个会话**——' +
          '一条 null 就意味着"暂停之后从零开始"，那正是使用者报的"忘了之前的沟通"',
      )
    })
  })
})
