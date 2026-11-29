/**
 * ★★★ D372（使用者查完 `.agentdeck/` 之后的决定）：**平台不再往工作目录里写自己的文件**。
 *
 * 背景（都是查实的事实，不是猜测）：
 *   · 原来 run 正常跑完会落 `<工作目录>/.agentdeck/rounds/<轮次>-{task,result}.md`；
 *   · **没有读者**——grep 全仓库没有任何代码读它们；唯一的读者曾是**审核 run**
 *     （拿文件引用当材料），而审核随 D122–D129 退场；
 *   · 对聊天**完全重复**——那两份内容就是 db 里的 `ChatTurn.userText` 与 `turn.output`；
 *   · "多轮不覆盖"从未生效——轮次 = `chainDepth + 1`，聊天每轮恒为 1 ⇒ **每轮覆盖**；
 *     真机 152 个工作目录全是 `1-task.md` / `1-result.md`（合计约 2.2 MB）。
 *
 * 所以这条判据盯的是"**别再长回来**"：一条跑完的 run 之后，工作目录里不该多出
 * `.agentdeck/`（存量文件不删，但新 run 不许再造）。
 *
 * ⚠️ 它同时是一条**反向**判据：将来谁想重新加"往工作目录落盘"，得先让这条红，
 *    然后说清"谁在读它"——这一轮就是因为答不出这个问题才停的。
 */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import { ulid } from '@agentdeck/protocol'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/** 假后端：一条 run 回一段固定文本（不碰真实 CLI，NFR-T-01）。 */
function fakeBackend(): AgentBackend {
  return {
    key: 'claude',
    protocol: 'stream-json',
    rejectDetectable: true,
    async probe() {
      return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
    },
    async execute(opts: ExecOptions): Promise<AgentSession> {
      void opts
      const queue = new AsyncQueue<AgentMessage>()
      queue.push({ type: 'text', content: '干完了。' })
      queue.close()
      return {
        messages: queue,
        result: Promise.resolve({
          status: 'completed',
          output: '干完了。',
          durationMs: 1,
          sessionId: 'no-side-files',
          usage: { inputTokens: 1, outputTokens: 1, costUsdMicros: 0, costSource: 'provider' },
          exitCode: 0,
        }),
        async cancel() {
          queue.close()
        },
        lastActivityAt: () => Date.now(),
      }
    },
  } as never
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

describe('★★★ 平台不再往工作目录里写自己的文件（.agentdeck/ 不再出现）', () => {
  test('★ 一条任务 run 跑完：工作目录里没有 .agentdeck/', async () => {
    const dataDir = await makeTempDir('no-side-files-data')
    const workRoot = await makeTempDir('no-side-files-work')
    const workDir = join(workRoot, 'issue-1')
    const d = await startDaemon({
      dataDir,
      workRoot,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const runId = `run-side-${String(Date.now())}`
      const created = await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a-side', name: '助手', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-side' },
          prompt: '跑一下',
          workDir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      assert.equal(created.status, 202, await created.text())
      for (let i = 0; i < 200; i += 1) {
        const r = (await (await fetch(`${d.url}/api/runs/${runId}`)).json()) as { status?: string }
        if (['completed', 'failed', 'cancelled'].includes(r.status ?? '')) break
        await new Promise((res) => setTimeout(res, 25))
      }
      assert.equal(
        await exists(join(workDir, '.agentdeck')),
        false,
        '★ 工作目录里不该再有平台自己写的 .agentdeck/（D372：没有读者、与 db 重复、且每轮覆盖）',
      )
    } finally {
      await d.close()
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })
})
