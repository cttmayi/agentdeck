import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentMessage, ExecOptions } from '@agentdeck/agent-core'
import { CodexBackend } from './codex-backend.ts'
import { codexDescriptor, unverifiedFields } from './codex-descriptor.ts'
import {
  descriptorFor,
  makeFakeAppServer,
  readRpcEcho,
  type FakeAppServer,
} from './testing/fake-app-server-helpers.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 后端测试：整条链在**假 app-server** 上跑通（NFR-T-01，不调真实 codex）。
 *
 * 剧本、协议形状、RPC 回显的约定见 `testing/fake-app-server.ts`。所有
 * JSON-RPC 时序参数（超时、背压重试）都设成对测试友好的小值，避免用例挂住。
 */

let fake: FakeAppServer
let tmp: string

before(async () => {
  tmp = await makeTempDir('codex-backend')
  fake = await makeFakeAppServer(tmp)
})

after(async () => {
  await cleanup(tmp)
})

function makeBackend(
  overrides: {
    scenario?: string
    extraEnv?: Record<string, string>
    /** 后端级别的告警出口（`onWarn` 是**构造**参数，不是 ExecOptions 的）。 */
    onWarn?: (message: string) => void
  } = {},
) {
  const echoFile = join(fake.dataDir, `rpc-${Math.random().toString(36).slice(2)}.json`)
  return {
    echoFile,
    backend: new CodexBackend({
      descriptor: descriptorFor(),
      executablePath: fake.executablePath,
      useProbeCache: false,
      // 测试友好：超时短、背压重试关
      rpcTimeoutMs: 5000,
      rpcMaxRetries: 0,
      rpcRetryDelayMs: 0,
      ...(overrides.onWarn === undefined ? {} : { onWarn: overrides.onWarn }),
    }),
    env: {
      ...fake.env(overrides.scenario ?? 'ok', { FAKE_RPC_ECHO_FILE: echoFile }),
      ...(overrides.extraEnv ?? {}),
    },
  }
}

/**
 * ★★ D360/D361：设定块（原 ① 框架 + ② 身份）的夹具——**两块之后只有两条块名**。
 * 放在模块级：`thread/start` 那条用例要用它断言"挂上去的指令逐字相同"。
 */
const SETTING_FIXTURE =
  '===== ① 设定 =====\n\n你在一个聊天窗口里和一个人说话。\n\n你是一个严谨的协作者。'

function execOpts(
  overrides: Partial<ExecOptions> & { workDir: string; env: Record<string, string> },
): ExecOptions {
  return {
    prompt: '把 a.txt 读完',
    model: 'gpt-5.3-codex',
    onCommandLine: () => {},
    onStderrLine: () => {},
    ...overrides,
  }
}

/** 跑一次完整 run：收完流、等终态。 */
async function run(backend: CodexBackend, opts: ExecOptions) {
  const messages: AgentMessage[] = []
  const session = await backend.execute(opts)
  for await (const m of session.messages) messages.push(m)
  const result = await session.result
  return { messages, result }
}

/**
 * ★★★ 2026-11 真机 P0（D120）：**恢复响应里带 U+2028 / U+2029，也必须能解析**。
 *
 * 现场：9 条 run 全死在 `codex 对话阶段失败：JSON-RPC 请求 thread/resume（id=2）
 * 超时（60000ms）`，run 日志里同时堆着 119 条「JSON-RPC 帧不可解析」。
 * 量下来是 `process-tree` 用 `readline` 切行——Node 的 readline 把 U+2028/U+2029
 * 当成行结束（ECMAScript 的 LineTerminator），而 JSON-RPC over stdio 是 NDJSON，
 * 只认 `\n`。真机那份 resume 响应 1,649,749 字节里有 **118 个 U+2028**，于是整帧
 * 被撕成 119 段，那条请求永远等不到响应。
 *
 * 这条判据落在**协议层**（不是只测切行函数）：假 app-server 发一份带 U+2028/U+2029
 * 的 resume 响应，run 必须完整跑完、并且**一条「帧不可解析」都不许出现**。
 * 它红的样子正是真机的样子：5 秒超时（测试把 rpcTimeoutMs 调短了）而不是 refused。
 */
describe('★★★ D120：恢复响应里的 U+2028/U+2029 不能把帧撕碎', () => {
  test('resume 响应带 U+2028/U+2029 ⇒ run 正常完成，且没有"帧不可解析"', async () => {
    const { backend, env, echoFile } = makeBackend({
      scenario: 'ok',
      extraEnv: { FAKE_RESUME_HISTORY_TEXT: 'A practical \u2028guide to \u2029building agents' },
    })
    const workDir = await makeTempDir('codex-resume-u2028')
    try {
      const { messages, result } = await run(
        backend,
        execOpts({ workDir, env, resumeSessionId: 'thr_existing' }),
      )
      assert.equal(
        result.status,
        'completed',
        'resume 的响应被撕碎时这条是 failed（超时），真机那 9 条 run 就是 failed',
      )
      assert.equal(result.output, '完成了：hello', '产出还得是正常那一份')
      const echo = await readRpcEcho(echoFile)
      assert.ok(
        echo.requests.some((r) => r.method === 'thread/resume'),
        '前提：这一轮确实走了 resume',
      )
      const unparsable = messages.filter(
        (m) => m.type === 'log' && m.content.includes('帧不可解析'),
      )
      assert.equal(
        unparsable.length,
        0,
        `一帧被撕碎就会留下成片"帧不可解析"（真机 119 条）：${JSON.stringify(unparsable.slice(0, 2))}`,
      )
    } finally {
      await cleanup(workDir)
    }
  })
})

/**
 * ★ 分批第 74 批：①② 挂在线程上（`thread/start.developerInstructions`），每轮只发 ③。
 *
 * 起因：使用者报「在 codex CLI 情况下，每次沟通，都会发送完整的『框架+身份+任务』」。
 * 量下来一句聊天是 271 字符，其中 ① 120 + ② 37、③ 只有 7 —— 96% 是每轮重复。
 * 而 codex 的线程本身就带着上文（`thread/resume` 之后 ①② 仍在，实测 0.157.1 用暗号验过），
 * 所以恢复过的轮次重发它们是纯冗余。
 *
 * 判据落在**协议参数**上（假 app-server 会把收到的请求原样回显到文件）：
 *   · 建线程那次 `thread/start` 必须带 `developerInstructions` = ①②；
 *   · 每轮 `turn/start` 的 input 必须**只有** ③（不含 ①）；
 *   · 恢复那次 `thread/resume` 不重发指令（线程带着）；
 *   · 恢复被拒后**重建线程**时**也要**带 `developerInstructions`（上文没了 ≠ 身份也没了）。
 */
describe('★ 分批第 74 批：线程级指令（thread/start.developerInstructions）', () => {
  // ★★ D360：三块并成两块——夹具也跟着只有两条块名（设定 + 任务）
  const INSTR =
    '===== ① 设定 =====\n\n你在一个聊天窗口里和一个人说话。\n\n你是一个严谨的协作者。'

  test('★★★ 建线程带 developerInstructions；这一轮的 input 只有 ③', async () => {
    const { backend, env, echoFile } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-instr')
    try {
      await run(
        backend,
        execOpts({ workDir, env, prompt: '你是 claude 还是 codex？', systemPrompt: INSTR }),
      )
      const echo = await readRpcEcho(echoFile)
      const start = echo.requests.find((r) => r.method === 'thread/start')
      assert.ok(start, '要发出 thread/start')
      assert.equal(start!.params['developerInstructions'], INSTR, '★ ①② 必须作为线程级指令送进去')
      const turn = echo.requests.find((r) => r.method === 'turn/start')
      const input = turn!.params['input'] as Array<{ text: string }>
      assert.equal(
        input[0]!.text,
        '你是 claude 还是 codex？',
        '★ 每轮的 input 只该是 ③，不许再把 ①② 塞回来',
      )
    } finally {
      await cleanup(workDir)
    }
  })

  test('★★★ 恢复时不重发指令（线程带着）；恢复被拒后重建线程**仍带**', async () => {
    // ① 恢复成功：thread/resume 的参数里不许出现 developerInstructions
    {
      const { backend, env, echoFile } = makeBackend({ scenario: 'ok' })
      const workDir = await makeTempDir('codex-instr-resume')
      try {
        await run(
          backend,
          execOpts({
            workDir,
            env,
            prompt: '接着上次说',
            systemPrompt: INSTR,
            resumeSessionId: 'thr_existing',
          }),
        )
        const echo = await readRpcEcho(echoFile)
        const resume = echo.requests.find((r) => r.method === 'thread/resume')
        assert.ok(resume, '要发出 thread/resume')
        for (const key of ['developerInstructions', 'baseInstructions']) {
          assert.equal(
            key in resume!.params,
            false,
            `★ 恢复那一跳不该带 ${key}：线程里本来就有；而且实测 resume 上带这两个参数` +
              `**会被 codex 忽略**（0.157.1），发出去只会让人以为"改了身份"。`,
          )
        }
        assert.equal(echo.requests.some((r) => r.method === 'thread/start'), false, '恢复成功就不该建新线程')
      } finally {
        await cleanup(workDir)
      }
    }
    // ② 恢复被拒（假 server 的 `resume-missing` 剧本回 -32600）⇒ 重建线程，且必须带指令
    {
      const { backend, env, echoFile } = makeBackend({ scenario: 'resume-missing' })
      const workDir = await makeTempDir('codex-instr-rejected')
      try {
        await run(
          backend,
          execOpts({
            workDir,
            env,
            prompt: '接着上次说',
            systemPrompt: INSTR,
            resumeSessionId: 'thr_missing',
          }),
        )
        const echo = await readRpcEcho(echoFile)
        const start = echo.requests.find((r) => r.method === 'thread/start')
        assert.ok(start, '恢复被拒要回退建新线程')
        assert.equal(
          start!.params['developerInstructions'],
          INSTR,
          '★ 上文没了不等于身份也没了——重建线程同样要带上 ①②',
        )
      } finally {
        await cleanup(workDir)
      }
    }
  })

  test('★★ 没有系统提示时**不加**这个参数（空串不该变成"空指令"）', async () => {
    const { backend, env, echoFile } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-instr-none')
    try {
      await run(backend, execOpts({ workDir, env }))
      const echo = await readRpcEcho(echoFile)
      const start = echo.requests.find((r) => r.method === 'thread/start')
      assert.equal('developerInstructions' in start!.params, false, '没给 ①② 就不要凭空塞一个空字段')
    } finally {
      await cleanup(workDir)
    }
  })
})


/**
 * ★ 分批第 78 批：完成但**零产出** ⇒ failed（`empty_response`）。
 *
 * 现场（2026-10-29，使用者报「反馈没有被执行，都是立刻结束」）：他的任务第一轮跑了 223 秒、
 * 期间用 `view_image` 看过一张自己生成的 PNG ⇒ 会话历史里留下了 `input_image` 条目；
 * 之后每次「反馈」都会 `thread/resume` 并把整段历史重放给模型，而网关（responses→chat
 * 翻译层）不支持这个条目，回 **422 `unknown variant input_image`**；codex 把这当成
 * "模型什么都没说"，仍然发 `turn/completed`（status completed、`last_agent_message: null`、
 * 用量全 0）。平台原来据此记成 **completed** —— 界面上"完成"、一个字没有，
 * 使用者只能说"感觉没执行"。
 *
 * 判据：零产出的"完成"必须是 failed，且文案要指向网关的 HTTP 状态。
 */
describe('★ 分批第 78 批：空响应（完成但零产出）', () => {
  test('★★★ 判 failed，文案说清"不算跑完"并指向网关', async () => {
    const { backend, env } = makeBackend({ scenario: 'empty-turn' })
    const workDir = await makeTempDir('codex-empty-turn')
    try {
      const { result } = await run(backend, execOpts({ workDir, env }))
      assert.equal(result.status, 'failed', '零产出的"完成"不能算成功')
      assert.match(result.error ?? '', /没有任何产出/u, `文案要说清零产出：${result.error ?? ''}`)
      assert.match(result.error ?? '', /网关/u, '要给出排查方向（网关/代理的 HTTP 状态）')
    } finally {
      await cleanup(workDir)
    }
  })
})


describe('★ 分批第 44 批：JSON-RPC 摘要要报给调用方（service 形状的"发了什么"）', () => {
  /**
   * 使用者报过：「日志里有『命令行：/opt/homebrew/bin/codex app-server --stdio』，
   * 后面应该有发给它的命令，没有打印出来」。
   *
   * 这条用例量的是**后端有没有把这些帧交出去**（日志怎么落地是 executor 的事，
   * 那一条在 `apps/daemon/src/rpc-log.test.ts` 与 e2e 里）。
   */
  test('★★★ initialize / thread/start / turn/start 的出场顺序与内容都对，且 turn/start 带 sentText', async () => {
    const { backend, env } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-rpc-log')
    try {
      const notes: Array<{
        direction: string
        method: string
        headline: string
        sentText?: string
        /** ★ D361：`thread/start` 挂上去的指令原文 */
        sentSystemText?: string
        /** ★ D363：这一帧的 headline 不进日志（只承载正文），以及整帧字节数 */
        quiet?: boolean
        sentBytes?: number
      }> = []
      const opts = execOpts({
        workDir,
        env,
        // ★ D361：带上设定，才量得到"挂到线程上的指令原文"
        systemPrompt: SETTING_FIXTURE,
        onRpcFrame: (n) => notes.push(n),
      })
      await run(backend, opts)

      const outMethods = notes.filter((n) => n.direction === 'out').map((n) => n.method)
      assert.ok(outMethods.includes('initialize'), `出站要有 initialize：${outMethods.join(',')}`)
      assert.ok(outMethods.includes('thread/start'), `出站要有 thread/start：${outMethods.join(',')}`)
      assert.ok(outMethods.includes('turn/start'), `出站要有 turn/start：${outMethods.join(',')}`)
      // ★ 顺序：initialize 一定在最前（协议要求握手先来）
      assert.equal(outMethods[0], 'initialize')

      const inMethods = notes.filter((n) => n.direction === 'in').map((n) => n.method)
      assert.ok(inMethods.includes('initialize'), '入站也要有（失败时"是它没回"要看得出来）')
      assert.ok(
        notes.some((n) => n.direction === 'in' && n.method === 'turn/start' && n.headline.includes('成功')),
        '入站摘要要带上成功/失败与耗时——排查时要分清"没回"与"回了错"',
      )

      /*
       * ★★★ D361（使用者："「设定」在输入 codex CLI 的时候是怎么输入的，建议在输入点上，
       *   可以看到。当前是提前打印的"）：**挂到线程上的指令**（① 设定）也要在输入点交给
       *   调用方——`turn/start` 的正文早就有 `sentText`，而 `thread/start` 只有字符数。
       */
      const sysSent = notes.filter((n) => n.sentSystemText !== undefined)
      assert.equal(sysSent.length, 1, `只该有 thread/start 带指令原文，实际 ${String(sysSent.length)} 条`)
      assert.equal(sysSent[0]?.method, 'thread/start')
      assert.equal(
        sysSent[0]?.sentSystemText,
        SETTING_FIXTURE,
        '★ 必须与真正挂上去的那一份**逐字相同**（不是另拼一遍）',
      )
      assert.ok((sysSent[0]?.sentSystemText ?? '').includes('严谨的协作者'), '设定里那句话要在')

      // ★★ 真正发出去的正文必须交给调用方（它是"我看到的输入是不是它收到的输入"的唯一凭据）
      const sent = notes.filter((n) => n.sentText !== undefined)
      assert.equal(sent.length, 1, `只该有 turn/start 带正文，实际 ${String(sent.length)} 条`)
      assert.equal(sent[0]?.method, 'turn/start')
      assert.equal(sent[0]?.sentText, '把 a.txt 读完', 'sentText 必须是**原样**的 input 文本')
      /*
       * ★ 分批第 46 批（使用者：「尽量在发送的位置直接打，保证真实性」）：正文必须是
       *   **从写进 stdin 的那一行字节里**抠出来的，而不是"我们打算发的那份"。
       * ★★ D363（使用者："B 按你建议"）：这一帧的 headline **不再进日志**（它与
       *   `→ turn/start（…）` 重复），改由 `quiet` 标记 + `sentBytes` 承载：
       *   整帧字节数并进"已写入 CLI stdin 的原文"那一行的标题里。
       */
      assert.equal(sent[0]?.quiet, true, '这一帧只是承载正文的载体，headline 不进日志')
      assert.ok(
        typeof sent[0]?.sentBytes === 'number' && sent[0]!.sentBytes! > 0,
        `要带上整帧字节数（能对上"发出去的确实是这一帧"）：${String(sent[0]?.sentBytes)}`,
      )
    } finally {
      await cleanup(workDir)
    }
  })

  test('★★ 服务端拒绝时，入站摘要要写明是哪个方法 + code（不然只剩一句"对话阶段失败"）', async () => {
    // 用假 server 真有的剧本：`resume-missing` 对 `thread/resume` 回 -32600
    const { backend, env } = makeBackend({ scenario: 'resume-missing' })
    const workDir = await makeTempDir('codex-rpc-fail')
    try {
      const notes: Array<{ direction: string; method: string; headline: string }> = []
      await run(
        backend,
        execOpts({ workDir, env, resumeSessionId: 'thr_missing', onRpcFrame: (n) => notes.push(n) }),
      )
      const failed = notes.filter((n) => n.direction === 'in' && n.headline.includes('失败'))
      assert.ok(failed.length > 0, `要有一条"失败"的入站摘要：${JSON.stringify(notes)}`)
      assert.match(failed[0]?.headline ?? '', /code [0-9-]+/, '要带上 JSON-RPC 错误码')
    } finally {
      await cleanup(workDir)
    }
  })
})

describe('CodexBackend（codex app-server 适配器，假 server 上整链跑通）', () => {
  test('受管 CODEX_HOME 启动时显式启用 hooks，覆盖用户配置里的关闭项', async () => {
    const workDir = await makeTempDir('codex-enable-hooks')
    const { backend, env } = makeBackend({
      scenario: 'ok',
      extraEnv: { CODEX_HOME: join(workDir, 'managed-codex-home') },
    })
    try {
      const argvReported: string[] = []
      await run(
        backend,
        execOpts({
          workDir,
          env,
          onCommandLine: ({ argv }) => argvReported.push(...argv),
        }),
      )
      assert.deepEqual(argvReported, [
        fake.executablePath,
        'app-server',
        '--stdio',
        '--enable',
        'hooks',
      ])
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ ok：completed、流式消息、CLI 报告的模型、用量、会话 id、命令行如实上报', async () => {
    const { backend, env, echoFile } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-work')
    try {
      const argvReported: string[] = []
      let sandboxDescription = ''
      const opts = execOpts({
        workDir,
        env,
        onCommandLine: ({ argv, sandboxDescription: sd }) => {
          argvReported.push(...argv)
          sandboxDescription = sd
        },
      })
      const { messages, result } = await run(backend, opts)

      assert.equal(result.status, 'completed')
      assert.equal(result.output, '完成了：hello')
      assert.equal(result.sessionId, 'thr_fake-1', '会话凭据 = thread_id')
      assert.equal(result.model, 'fake-model', '用 thread/start 响应的 model（CLI 报告的）')
      assert.equal(result.usage?.inputTokens, 100)
      assert.equal(result.usage?.costSource, 'estimated')
      assert.equal(result.exitCode, null)

      // 流式消息齐了
      const types = messages.map((m) => m.type)
      assert.ok(types.includes('tool_use'))
      assert.ok(types.includes('tool_result'))
      assert.ok(types.includes('thinking'))
      assert.ok(messages.some((m) => m.type === 'text' && m.content === '完成了：hello'))

      // ★ 命令行是"最终"的：启动参数来自描述表 baseArgs
      assert.deepEqual(argvReported, [fake.executablePath, 'app-server', '--stdio'])
      assert.match(sandboxDescription, /未启用沙箱/, '没开沙箱也要明说')

      // ★ 进程实际收到的 RPC：thread/start 参数、turn/start 的 input 文本
      const echo = await readRpcEcho(echoFile)
      const threadStart = echo.requests.find((r) => r.method === 'thread/start')
      assert.ok(threadStart, '应该调用 thread/start')
      assert.equal((threadStart!.params as Record<string, unknown>)['approvalPolicy'], 'never')
      // ★ macOS 上 workspace-write 的 seatbelt 断网（#10390，实测 502）——
      //   codex 任务必须 danger-full-access 才能连模型端点（见 codex-descriptor.ts）
      assert.equal((threadStart!.params as Record<string, unknown>)['sandbox'], 'danger-full-access')
      assert.equal((threadStart!.params as Record<string, unknown>)['model'], 'gpt-5.3-codex')
      assert.equal((threadStart!.params as Record<string, unknown>)['cwd'], workDir)
      const turnStart = echo.requests.find((r) => r.method === 'turn/start')
      assert.ok(turnStart, '应该调用 turn/start')
      // ★ 实测（0.144.0-alpha.4）：恢复的线程 approvalPolicy 会退回 on-request，
      //   所以 turn/start 也必须显式传 never（不只是 thread/start）
      assert.equal((turnStart!.params as Record<string, unknown>)['approvalPolicy'], 'never')
      // ★ 每一轮都显式给 cwd（分批第 15 批）：thread 的 cwd 只在创建时定、resume 改不了它，
      //   所以"thread 已带"不成立——不带的话，这一轮在哪执行取决于服务端怎么取舍（没量过）。
      assert.equal((turnStart!.params as Record<string, unknown>)['cwd'], workDir)
      const input = (turnStart!.params as { input?: Array<{ type: string; text: string }> })['input']
      assert.equal(input?.[0]?.type, 'text')
      assert.equal(input?.[0]?.text, '把 a.txt 读完', 'prompt 原样作为 text input（B 档三段已合成）')
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ resume：给了 resumeSessionId 就走 thread/resume，而不是 thread/start', async () => {
    const { backend, env, echoFile } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-work')
    try {
      const { result } = await run(backend, execOpts({ workDir, env, resumeSessionId: 'thr_fake-1' }))
      assert.equal(result.status, 'completed')
      assert.equal(result.resumeRejected, false, '恢复成功 = 明确没被拒（rejectDetectable=true 的收益）')
      const echo = await readRpcEcho(echoFile)
      const methods = echo.requests.map((r) => r.method)
      assert.ok(methods.includes('thread/resume'), '应该走 thread/resume')
      assert.ok(!methods.includes('thread/start'), '不应再开新线程')
      const resume = echo.requests.find((r) => r.method === 'thread/resume')!
      assert.equal((resume.params as Record<string, unknown>)['threadId'], 'thr_fake-1')
      // ★★ resume 那一路才是 cwd 的要害：线程是**别处**建的（沉淀返工：resume 的是上一版的
      //    线程，而这一版在自己的新小屋里干活）。thread/resume 改不了线程的 cwd（参数只有
      //    threadId）⇒ 只能靠本轮显式指定。这条断言就是"别把 cwd 省掉"的钉子。
      const turnStartOnResume = echo.requests.find((r) => r.method === 'turn/start')!
      assert.equal(
        (turnStartOnResume.params as Record<string, unknown>)['cwd'],
        workDir,
        'resume 的那一轮必须显式带 cwd（线程带的可能是旧目录）',
      )
      // thread/resume 响应不带 model ⇒ CLI 未报告 ⇒ null（不拿请求值顶替）
      assert.equal(result.model, null)
      assert.equal(result.sessionId, 'thr_fake-1')
    } finally {
      await cleanup(workDir)
    }
  })

  test('★★ resume 的线程带着**别的**工作目录 ⇒ 告警说清楚，且本轮仍用本轮的目录', async () => {
    // 这一条是**使用者提问量出来的**：他看到日志里"工作目录已切换到新任务"，问"这说明工作目录
    // 有变化？为什么需要变化呢"。查下来发现 `turn/start` 一直没带 cwd，而 resume 的线程带的 cwd
    // 是它**创建时**那个（沉淀返工就是这样：v2 在自己的小屋里干活，resume 的是 v1 的线程）。
    // 两条一起量：① 说清楚"两者不一致"；② 本轮显式用**本轮**的目录。
    const otherDir = await makeTempDir('codex-other-work')
    const workDir = await makeTempDir('codex-work')
    const warnings: string[] = []
    const { backend, env, echoFile } = makeBackend({
      scenario: 'ok',
      extraEnv: { FAKE_RESUME_CWD: otherDir },
      onWarn: (m) => warnings.push(m),
    })
    try {
      const { result } = await run(backend, execOpts({ workDir, env, resumeSessionId: 'thr_fake-1' }))
      assert.equal(result.status, 'completed')
      assert.ok(
        warnings.some((w) => w.includes(otherDir) && w.includes(workDir)),
        `该告警说清"线程的目录 vs 本轮的目录"，实际：${JSON.stringify(warnings)}`,
      )
      const echo = await readRpcEcho(echoFile)
      const turnStart = echo.requests.find((r) => r.method === 'turn/start')!
      assert.equal(
        (turnStart.params as Record<string, unknown>)['cwd'],
        workDir,
        '本轮必须在**本轮**的目录里执行（不是线程带的那个）',
      )
    } finally {
      await cleanup(workDir)
      await cleanup(otherDir)
    }
  })

  test('★ resume 的目标线程不存在 → 服务端拒绝（-32600）→ 回退新线程继续 + resumeRejected=true', async () => {
    const { env, echoFile } = makeBackend({ scenario: 'resume-missing' })
    const workDir = await makeTempDir('codex-work')
    const warnings: string[] = []
    try {
      const messages: AgentMessage[] = []
      const session = await new CodexBackend({
        descriptor: descriptorFor(),
        executablePath: fake.executablePath,
        useProbeCache: false,
        rpcTimeoutMs: 5000,
        rpcMaxRetries: 0,
        rpcRetryDelayMs: 0,
        onWarn: (m) => warnings.push(m),
      }).execute(execOpts({ workDir, env, resumeSessionId: 'thr_missing' }))
      for await (const m of session.messages) messages.push(m)
      const result = await session.result

      // ★ 与 claude 的语义一致（FR-CLI-06）：被拒 → 新线程继续 + 大声标记缺上文
      assert.equal(result.status, 'completed')
      assert.equal(result.resumeRejected, true)
      assert.equal(result.sessionId, 'thr_fake-1', '回退的新线程成为下次 resume 的凭据')
      assert.ok(warnings.some((w) => /会话恢复被 codex 服务端拒绝/.test(w)), '必须大声说明缺上文')
      assert.ok(warnings.some((w) => /缺少上文/.test(w)))
      const echo = await readRpcEcho(echoFile)
      const methods = echo.requests.map((r) => r.method)
      assert.ok(methods.includes('thread/resume'), '先试恢复')
      assert.ok(methods.includes('thread/start'), '被拒后回退开新线程')
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ turn failed（TurnError 带 codexErrorInfo）→ failed run，错误文本保留原话', async () => {
    const { backend, env } = makeBackend({ scenario: 'failed-turn' })
    const workDir = await makeTempDir('codex-work')
    try {
      const { result } = await run(backend, execOpts({ workDir, env }))
      assert.equal(result.status, 'failed')
      assert.match(result.error ?? '', /Usage limit exceeded/)
      assert.match(result.error ?? '', /UsageLimitExceeded/)
      assert.equal(result.output, '我试了但不行')
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ 输出里混了不可解析行但 turn 正常结束 → 宽容通过（log 可见 + 计数）', async () => {
    const { backend, env } = makeBackend({ scenario: 'garbled' })
    const workDir = await makeTempDir('codex-work')
    try {
      const { messages, result } = await run(backend, execOpts({ workDir, env }))
      assert.equal(result.status, 'completed', '零星坏行不该把成功的 run 判成失败')
      assert.ok(messages.some((m) => m.type === 'log' && /不可解析/.test(m.content)))
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ 什么都没说（零事件、进程干净退出）→ cli_unparsable_output', async () => {
    const { backend, env } = makeBackend({ scenario: 'empty' })
    const workDir = await makeTempDir('codex-work')
    try {
      const { result } = await run(backend, execOpts({ workDir, env }))
      assert.equal(result.status, 'failed')
      assert.match(result.error ?? '', /无法解析为 JSON-RPC 帧/)
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ 有内容但没有终止帧（没有 turn/completed）→ cli_unparsable_output', async () => {
    const { backend, env } = makeBackend({ scenario: 'no-turn-end' })
    const workDir = await makeTempDir('codex-work')
    try {
      const { result } = await run(backend, execOpts({ workDir, env }))
      assert.equal(result.status, 'failed')
      assert.match(result.error ?? '', /无法解析为 JSON-RPC 帧/)
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ 审批请求（approvalPolicy:never 下不应出现）→ 回 decline + 大声警告，run 仍完成', async () => {
    const { env, echoFile } = makeBackend({ scenario: 'approval' })
    const workDir = await makeTempDir('codex-work')
    const warnings: string[] = []
    try {
      const messages: AgentMessage[] = []
      const session = await new CodexBackend({
        descriptor: descriptorFor(),
        executablePath: fake.executablePath,
        useProbeCache: false,
        rpcTimeoutMs: 5000,
        rpcMaxRetries: 0,
        rpcRetryDelayMs: 0,
        onWarn: (m) => warnings.push(m),
      }).execute(execOpts({ workDir, env }))
      for await (const m of session.messages) messages.push(m)
      const result = await session.result

      assert.equal(result.status, 'completed')
      assert.ok(warnings.some((w) => /收到服务端请求/.test(w)), '必须大声说明收到了审批请求')
      assert.ok(warnings.some((w) => /无人值守策略/.test(w)))
      // 假 server 收到我们的 decline 并记了下来
      const echo = await readRpcEcho(echoFile)
      assert.deepEqual(echo.approvalDecision, { decision: 'decline' })
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ customArgs 对 service 没有语义 → 警告 + 不静默', async () => {
    const { backend, env } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-work')
    const warnings: string[] = []
    try {
      const session = await new CodexBackend({
        descriptor: descriptorFor(),
        executablePath: fake.executablePath,
        useProbeCache: false,
        rpcTimeoutMs: 5000,
        rpcMaxRetries: 0,
        rpcRetryDelayMs: 0,
        onWarn: (m) => warnings.push(m),
      }).execute(execOpts({ workDir, env, customArgs: ['--verbose'] }))
      for await (const _ of session.messages) void _
      await session.result
      assert.ok(warnings.some((w) => /service 形状/.test(w) && /自定义 CLI 参数/.test(w)))
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ maxTurns 无上限可执行 → 警告 + 不静默', async () => {
    const { backend, env } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-work')
    const warnings: string[] = []
    try {
      const session = await new CodexBackend({
        descriptor: descriptorFor(),
        executablePath: fake.executablePath,
        useProbeCache: false,
        rpcTimeoutMs: 5000,
        rpcMaxRetries: 0,
        rpcRetryDelayMs: 0,
        onWarn: (m) => warnings.push(m),
      }).execute(execOpts({ workDir, env, maxTurns: 8 }))
      for await (const _ of session.messages) void _
      await session.result
      assert.ok(warnings.some((w) => /没有 turn 上限/.test(w)))
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ cancel：turn/interrupt → turn/completed(interrupted) → 进程被收掉，结果正常收尾', async () => {
    const { backend, env } = makeBackend({ scenario: 'slow' })
    const workDir = await makeTempDir('codex-work')
    try {
      const session = await backend.execute(execOpts({ workDir, env }))
      await new Promise((r) => setTimeout(r, 80)) // 让 turn 跑一会儿
      await session.cancel()
      const result = await session.result
      // interrupted 且平台已请求取消 ⇒ 不算异常
      assert.equal(result.status, 'completed')
    } finally {
      await cleanup(workDir)
    }
  })

  test('★ probe：可用、命令名对、版本来自假 server', async () => {
    const { backend } = makeBackend()
    const probe = await backend.probe()
    assert.equal(probe.available, true)
    assert.equal(probe.command, 'codex-app-server-fake')
    assert.match(probe.cliVersion ?? '', /fake/)
  })

  test('★ 描述符证据等级是 verified，且残余核对清单仍在（数据，不是注释）', () => {
    assert.equal(codexDescriptor().evidence, 'verified')
    assert.equal(codexDescriptor().versions?.verifiedWith?.[0], '0.144.0-alpha.4')
    assert.ok(unverifiedFields().length >= 1, '残余未验证项清单不能消失')
  })
})

/**
 * ★★★ D414：同一份受管 home 的「首次建库」不能并发。
 *
 * 真机现场（`01M8S29HNHNCVD2WGN1YF7E3NS` / `01M8S2P6EHACTXYMBTZFJ1GHSA`）：编排第一段是
 * 「同一个调查员并行两支」，D412 之后两支共用一份受管 home（`CODEX_HOME`），而 codex 的
 * sqlite 状态库是它自己在那个目录里建的——首次建库两个进程同时干，谁慢谁死：
 *
 *   Error: failed to initialize sqlite state runtime under <home>: …
 *
 * 并且当时进程 250ms 就退出了，平台却白等满 60 秒超时、只报「没响应」，真原因被埋掉。
 *
 * 这里的两条判据都落在**跨进程的时间先后**上（假 app-server 把"启动"与"回 initialize"
 * 各记一行时间戳到同一个文件）：
 *   · 同一个 home 的两支 ⇒ 第二支的启动**不早于**第一支的 initialize 回话；
 *   · 不同 home 的两支 ⇒ 仍然并行（第二支的启动早于第一支的回话）——这条防的是
 *     "为了省事做成全局串行"，那会把所有 codex run 排成队。
 */
describe('★★★ D414：同一受管 home 的启动要串行（首次建库不能并发）', () => {
  interface TimelineLine {
    pid: number
    tag: string
    at: number
  }

  async function readTimeline(path: string): Promise<TimelineLine[]> {
    const text = await readFile(path, 'utf8')
    return text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as TimelineLine)
  }

  /**
   * 起两支并发 run，返回第一支（启动更早那个进程）的"启动/回话"与第二支的"启动"。
   *
   * 假 app-server 每起一个进程写一行 `start`、回 initialize 时写一行 `initialize`；
   * 两行用同一个 `pid` 串起来。
   */
  async function twoRunsTimeline(sameHome: boolean) {
    const homeA = await makeTempDir('codex-gate-home-a')
    const homeB = sameHome ? homeA : await makeTempDir('codex-gate-home-b')
    const timelineFile = join(fake.dataDir, `timeline-${Math.random().toString(36).slice(2)}.jsonl`)
    const workDirA = await makeTempDir('codex-gate-work-a')
    const workDirB = await makeTempDir('codex-gate-work-b')
    try {
      const { backend, env } = makeBackend({
        scenario: 'ok',
        extraEnv: {
          FAKE_TIMELINE_FILE: timelineFile,
          ...(sameHome
            ? { FAKE_INIT_DELAY_MS: '1000' }
            : { FAKE_INIT_WAIT_FOR_STARTS: '2' }),
        },
      })
      const optsA = execOpts({ workDir: workDirA, env: { ...env, CODEX_HOME: homeA } })
      const optsB = execOpts({ workDir: workDirB, env: { ...env, CODEX_HOME: homeB } })
      const [, runB] = await Promise.all([run(backend, optsA), run(backend, optsB)])
      assert.equal(runB.result.status, 'completed', '两支都该跑完（串行只影响启动先后）')
      const lines = await readTimeline(timelineFile)
      const starts = lines.filter((l) => l.tag === 'start').sort((x, y) => x.at - y.at)
      const inits = lines.filter((l) => l.tag === 'initialize')
      assert.equal(starts.length, 2, `该有两个进程启动：${JSON.stringify(lines)}`)
      const first = starts[0]!
      const second = starts[1]!
      const firstInit = inits.find((l) => l.pid === first.pid)
      assert.ok(firstInit !== undefined, '第一支该回过 initialize')
      return { firstStart: first.at, firstInit: firstInit.at, secondStart: second.at }
    } finally {
      await cleanup(workDirA)
      await cleanup(workDirB)
      await cleanup(homeA)
      if (!sameHome) await cleanup(homeB)
    }
  }

  test('★★ 同一个 CODEX_HOME：第二支要等第一支 initialize 回话之后才启动', async () => {
    const t = await twoRunsTimeline(true)
    assert.ok(
      t.secondStart >= t.firstInit,
      `第二支起得太早了（第二支启动 ${String(t.secondStart)}，第一支回话 ${String(t.firstInit)}）：` +
        '两支同时建库正是真机上那支死掉的原因',
    )
  })

  test('★★ 不同的 CODEX_HOME：仍然并行（锁按 home 分，不是全局串行）', async () => {
    const t = await twoRunsTimeline(false)
    assert.ok(
      t.secondStart < t.firstInit,
      `两份不同的 home 不该互相等（第二支启动 ${String(t.secondStart)}，第一支回话 ${String(t.firstInit)}）：` +
        '全局串行会把所有 codex run 排成队',
    )
  })

  /**
   * ★★ 进程在握手期间就退出 ⇒ 立刻失败并带出真原因。
   *
   * 真机上那支 250 毫秒就死了，平台却等满 60 秒超时、只报「服务端没有响应」，
   * 交付员把"超时"原样写进了未通过文件——误导的正是最该看清的那一行。
   */
  test('★★ 握手期间进程退出 ⇒ 立刻失败，报错里要有 stderr 的真原因（不是"超时"）', async () => {
    const { backend, env } = makeBackend({ scenario: 'init-crash' })
    const workDir = await makeTempDir('codex-init-crash')
    try {
      const startedAt = Date.now()
      const { result } = await run(backend, execOpts({ workDir, env }))
      const elapsed = Date.now() - startedAt
      assert.equal(result.status, 'failed')
      const text = JSON.stringify(result)
      assert.match(
        text,
        /failed to initialize sqlite state runtime/,
        `真原因要在结果里（真机日志里那句）：${text.slice(0, 400)}`,
      )
      assert.doesNotMatch(text, /超时/, '进程都已经退出了，不该再说"超时/没有响应"')
      assert.ok(elapsed < 3000, `该立刻失败，实际等了 ${String(elapsed)}ms（原来要等满 60 秒超时）`)
    } finally {
      await cleanup(workDir)
    }
  })
})

/**
 * ★★ D542：**恢复的线程要带上策略（沙箱 / 审批 / cwd / model）**。
 *
 * 现场（使用者报「提交失败」）：一个对话第 1 轮 `thread/start`（`sandbox: danger-full-access`）
 * 一切正常；第 2、3 轮走 `thread/resume`，而 resume 当时**只发 `{ threadId }`** ⇒ 恢复的线程
 * 退回用户 `~/.codex/config.toml` 的默认 `sandbox_mode = "workspace-write"` ⇒ workspace-write 下
 * `.git` 只读 ⇒ agent 跑 `git add` 拿到
 * `Unable to create '.git/index.lock': Operation not permitted`，提交全废。
 *
 * 同一个机制先前只修了一半（设计稿记着"恢复的线程 approvalPolicy 会退回 on-request ⇒
 * turn/start 显式传 never"），**sandbox 那一半漏了**。所以这条判据钉死：
 * `thread/resume` 必须与 `thread/start` 带**同一套策略字段**（而且两处共用
 * `threadPolicyParams`，改一处同时变）。
 */
describe('★★ D542：thread/resume 必须带策略（沙箱/审批/cwd/model）', () => {
  test('★★★ resume 帧里有 sandbox / approvalPolicy / cwd / model（与 thread/start 同源）', async () => {
    const { backend, env, echoFile } = makeBackend({ scenario: 'ok' })
    const workDir = await makeTempDir('codex-resume-policy')
    try {
      await run(
        backend,
        execOpts({ workDir, env, prompt: '提交', resumeSessionId: 'thr_existing', model: 'gpt-5.9' }),
      )
      const echo = await readRpcEcho(echoFile)
      const resume = echo.requests.find((r) => r.method === 'thread/resume')
      assert.ok(resume, '要发出 thread/resume')
      const p = resume!.params
      assert.equal(
        p['sandbox'],
        'danger-full-access',
        '★★ 沙箱必须显式带：不带就退回 config.toml 的 workspace-write —— 而它把 .git 变只读，' +
          '于是 git add/commit 直接挂（这就是那次「提交失败」的根因）',
      )
      assert.equal(p['approvalPolicy'], 'never', '审批策略同理：恢复的线程会退回 on-request')
      assert.equal(p['cwd'], workDir, 'cwd 也带上（0.157.1 的 ThreadResumeParams 有它）')
      assert.equal(p['model'], 'gpt-5.9', 'model 同理（schema：Configuration overrides for the resumed thread）')
      assert.equal(p['threadId'], 'thr_existing')
    } finally {
      await cleanup(workDir)
    }
  })

  test('★★ start 与 resume 的策略字段**完全一致**（一份实现，不会只改一边）', async () => {
    // ⚠️ `cwd` 不在这张对照表里：两跳用的是**两个不同的临时目录**（各自 run 的 workDir），
    //    要比的是"策略字段同源"，不是"两个目录相等"。cwd 各自被单测断言过了。
    const keys = ['sandbox', 'approvalPolicy', 'model']
    // 新线程那一跳
    const a = makeBackend({ scenario: 'ok' })
    const dirA = await makeTempDir('codex-policy-start')
    let startParams: Record<string, unknown> = {}
    try {
      await run(a.backend, execOpts({ workDir: dirA, env: a.env, prompt: '开始', model: 'gpt-5.9' }))
      const echo = await readRpcEcho(a.echoFile)
      startParams = echo.requests.find((r) => r.method === 'thread/start')!.params
    } finally {
      await cleanup(dirA)
    }
    // 恢复那一跳
    const b = makeBackend({ scenario: 'ok' })
    const dirB = await makeTempDir('codex-policy-resume')
    let resumeParams: Record<string, unknown> = {}
    try {
      await run(
        b.backend,
        execOpts({ workDir: dirB, env: b.env, prompt: '继续', model: 'gpt-5.9', resumeSessionId: 'thr_x' }),
      )
      const echo = await readRpcEcho(b.echoFile)
      resumeParams = echo.requests.find((r) => r.method === 'thread/resume')!.params
    } finally {
      await cleanup(dirB)
    }
    for (const key of keys) {
      assert.equal(
        resumeParams[key],
        startParams[key],
        `★ 策略字段 ${key} 在 start 与 resume 上必须一致（这里共用 threadPolicyParams）`,
      )
    }
    // 反向：指令那两样**只**在 start 上（resume 不重发——0.157.1 上带了也会被忽略）
    assert.equal('developerInstructions' in resumeParams, false)
    assert.equal('baseInstructions' in resumeParams, false)
  })
})
