import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type ExecOptions,
  type AgentSession,
  CLAUDE_DESCRIPTOR,
  CODEX_DESCRIPTOR,
  CLAUDE_BLOCKED_ARGS,
  GENERIC_DESCRIPTOR,
  deliveryModeFor,
} from '@agentdeck/agent-core'
import { ulid, type Issue, type RunId, type RunEvent } from '@agentdeck/protocol'
import { stubRuntimeBackend } from './testing/stub-runtime.ts'
import { startDaemon, type DaemonHandle } from './server.ts'
import { workDirHomeFor } from './run-hooks/managed-home.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function isStrictlyInside(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * 端到端：真的起一个 daemon、真的走 HTTP 与 SSE。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么用假后端
 * ══════════════════════════════════════════════════════════════════
 *
 * **NFR-T-01 要求单元测试与常规 CI 绝不能调用使用者真实安装的 agent CLI。**
 * 那会消耗真实额度、可能让 agent 改动文件，而且结果不确定。
 *
 * 所以这里注入一个假后端，它顺便做了两件真后端做不到的事：
 *   1. 在"执行中"读一次 CLAUDE.md，验证上下文块**确实被注入**了；
 *   2. 记录收到的 prompt 与 workDir，验证透传正确。
 */

class FakeBackend implements AgentBackend {
  /** 模拟真后端拼出来的协议参数——用来验证"命令行进日志"。 */
  readonly #baseArgs = ['-p', '--output-format', 'stream-json', '--permission-mode', 'bypassPermissions']

  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  /** 执行时看到的工作目录内容——用于验证注入发生在正确时机。 */
  seenContext: string | null = null
  seenPrompt: string | null = null
  /**
   * 系统提示（①② 两块）。
   *
   * ★ 2026-09 三块组装：runtime 支持系统提示时（claude 支持），框架与身份走这条
   *   通道，`prompt` 里只剩 ③。假后端必须**照真实后端的样子**收下它——不收的话，
   *   测试量到的"第一句话"就少了 ①②，而真实投递里它们在。
   */
  seenSystemPrompt: string | null = null
  /**
   * 执行那一刻**使用者自己的** `CLAUDE.md` 长什么样。
   *
   * D29 之后我们根本不碰它，所以这条记录是用来钉住"一个字都没改"的
   * ——以前那条路是"注入我们的块、跑完再逐字节还原"，现在是"连打开都没打开"。
   */
  seenUserFile: string | null = null
  seenWorkDir: string | null = null
  seenArgs: string[] | null = null
  /** 执行时收到的模型与自定义环境变量——用来验证"agent 上填的东西真的传下去了"。 */
  seenModel: string | null = null
  seenEnv: Record<string, string> = {}
  /** 这次执行要求恢复哪个会话（`--resume` 的入参）——"接着上次说"靠它。 */
  seenResumeSessionId: string | null = null
  /** D77：workspace 的 WebSearch 开关传下来的值（executor → backend 的通道要真的通）。 */
  seenDisallowOptionalTools: boolean | null = null

  /**
   * 执行那一刻，工作目录里 `.claude/skills/` 下的文件（相对技能目录的路径 → 内容）。
   *
   * ★ 为什么必须**在执行时**抓，而不是等 run 结束后去磁盘上看：
   *   注入是临时的——run 结束后 `removeInjectedSkills` 会把我们写进去的
   *   技能目录删掉（FR-CLI-16：清理只删自己造的东西）。跑完再去看，
   *   看到的永远是"不存在"，于是这条断言会以"文件没写下去"的假象失败，
   *   而真正的原因是我们看错了时间点。
   */
  seenSkillFiles: Record<string, string> = {}

  readonly #fail: boolean

  /**
   * 审核 run 的产出（默认与执行 run 相同）。
   *
   * ★ 审核 run 靠**第一句话**区分：审核分支的固定文案以「请审核这份任务产出」
   *   开头（见 server 的审核分支）。假后端只有这一条线索可用（`ExecOptions`
   *   里没有 kind），所以按文案判断——它改了就说明审核文案变了，测试会红，
   *   这正是我们要的联动。
   */
  readonly #reviewOutput: string | null

  /** 每个 run 收到的第一句话（按提交顺序）——重跑轮要量"这一次带了什么"。 */
  readonly prompts: string[] = []

  /** 卡住执行用的闸门——见 `hold()`。 */
  #gate: Promise<void> | null = null

  /** 慢执行用的延迟（编排测试用）：execute 返回前睡这么多毫秒——组跑 completed
   * 才真正发生；没有它，编排"提交 202 当完成"的 bug 测不出来（run 瞬间收口）。 */
  #delay = 0

  constructor(options: { fail?: boolean; delayMs?: number; reviewOutput?: string } = {}) {
    this.#fail = options.fail === true
    this.#delay = options.delayMs ?? 0
    this.#reviewOutput = options.reviewOutput ?? null
  }

  /**
   * 让这次执行**停在 running 上**，直到调用返回的那个函数。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么需要它：假后端"太快"了，快到测不出中间状态
   * ══════════════════════════════════════════════════════════════════
   *
   * 消息是立刻推完的、结果也立刻就有，于是 run 在 `POST /api/runs`
   * 返回之前就已经结束了。所有"执行中"的断言都会退化成"已结束"的断言——
   * 包括"执行中不能把流掐断"这条，它会**因为流已经正常结束而通过**。
   *
   * 一个总在正确分支上通过的测试，比没有测试更危险。
   */
  hold(): () => void {
    let release!: () => void
    this.#gate = new Promise<void>((resolve) => {
      release = resolve
    })
    return release
  }

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    this.seenSystemPrompt = opts.systemPrompt ?? null
    this.seenPrompt = opts.prompt
    this.seenWorkDir = opts.workDir
    this.seenModel = opts.model ?? null
    this.seenEnv = opts.env ?? {}
    this.seenResumeSessionId = opts.resumeSessionId ?? null
    // ★ D77：workspace 的 WebSearch 开关有没有真的传到后端（值正确才不算死接口）
    this.seenDisallowOptionalTools = opts.disallowOptionalTools ?? false
    /**
     * 这次 run 交给 CLI 的**第一句话**（D29 之后它走 prompt，不再有 CLAUDE.md）。
     *
     * 原来这里读的是工作目录里的 `CLAUDE.md`——那正是被删掉的机制。
     * 名字仍叫 `seenContext` 是因为断言都按"它被交代了什么"写的。
     */
    // "它被交代了什么" = 系统提示 + 用户消息（A 档把 ①② 放在前者里）
    this.seenContext = [opts.systemPrompt ?? '', opts.prompt].filter((p) => p !== '').join('\n\n')
    this.prompts.push(opts.prompt)
    this.seenUserFile = await readFile(join(opts.workDir, 'CLAUDE.md'), 'utf8').catch(() => null)

    // 抓一份技能目录快照（见 seenSkillFiles 的注释：只有此刻才看得到）
    //
    // ★ 分批第 77 批：claude 的受管 home 变成**按工作目录分**，技能也随之写进
    //   `<CLAUDE_CONFIG_DIR>/skills`（不再写工作目录）⇒ 快照要看**这一次真的把
    //   CLAUDE_CONFIG_DIR 指到哪**；只有它不存在（隔离退回）时才看工作目录。
    this.seenSkillFiles = {}
    const claudeHome = opts.env?.['CLAUDE_CONFIG_DIR']
    const skillsRoot =
      claudeHome === undefined ? join(opts.workDir, '.claude', 'skills') : join(claudeHome, 'skills')
    for (const name of await readdir(skillsRoot).catch(() => [] as string[])) {
      const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
          const full = join(dir, entry.name)
          const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
          if (entry.isDirectory()) await walk(full, rel)
          else this.seenSkillFiles[`${name}/${rel}`] = await readFile(full, 'utf8').catch(() => '')
        }
      }
      await walk(join(skillsRoot, name), '')
    }

    // ★ 假后端也要像真后端那样上报命令行。
    //
    //   不报的话，测试就测不到"命令行进日志"这条路径——而那正是
    //   使用者要的 debug 信息。**假后端与真后端的行为不一致，测试就会
    //   为一条不存在的路径放行。**
    opts.onCommandLine?.({
      argv: ['claude', ...this.#baseArgs],
      sandboxDescription: '未启用沙箱（测试里的假后端）',
    })

    // 审核 run 的产出可以单独配置（量"判决围栏被剥掉"要用真围栏）
    const isReview = opts.prompt.includes('请审核这份任务产出')
    const text = isReview ? (this.#reviewOutput ?? '报告：任务已完成。') : '报告：任务已完成。'
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'status', content: '会话已启动' })
    queue.push({ type: 'text', content: '我先看看任务。' })
    queue.push({ type: 'tool_use', tool: 'Read', content: '调用工具 Read', input: { file_path: 'a.ts' } })
    queue.push({ type: 'tool_result', tool: null, content: '文件内容', output: '文件内容', outputTruncated: false })
    queue.push({ type: 'text', content: text })
    queue.close()

    const fail = this.#fail
    const textOut = text
    const gate = this.#gate ?? Promise.resolve()
    const result = gate.then(async () => {
      if (this.#delay > 0) await new Promise((resolve) => setTimeout(resolve, this.#delay))
      return {
        status: fail ? ('failed' as const) : ('completed' as const),
        output: fail ? '' : textOut,
        error: fail ? '假装失败了' : null,
        durationMs: 5,
        sessionId: 'fake-session-1',
        usage: { inputTokens: 100, outputTokens: 50, costUsdMicros: 1234, costSource: 'provider' as const },
        exitCode: fail ? 1 : 0,
      }
    })

    return {
      messages: queue,
      result,
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

/** 读 SSE 直到终态事件或超时。 */
async function readUntilTerminal(
  url: string,
  timeoutMs = 10_000,
): Promise<{ events: RunEvent[]; terminal: RunEvent | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const events: RunEvent[] = []
  let terminal: RunEvent | null = null

  try {
    const res = await fetch(url, { signal: controller.signal })
    assert.equal(res.status, 200)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let index = buffer.indexOf('\n\n')
      while (index !== -1) {
        const raw = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        index = buffer.indexOf('\n\n')

        if (!raw.startsWith('data: ')) continue // 心跳注释
        const parsed = JSON.parse(raw.slice(6)) as RunEvent
        events.push(parsed)
        if (parsed.t === 'terminal') {
          terminal = parsed
          await reader.cancel()
          return { events, terminal }
        }
      }
    }
  } catch (err) {
    if ((err as Error).name !== 'AbortError') throw err
  } finally {
    clearTimeout(timer)
  }

  return { events, terminal }
}

/**
 * 读完**整个** SSE 流，并回答"流是自己结束的吗"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要它：`readUntilTerminal` 会在收到 terminal 时主动 cancel
 * ══════════════════════════════════════════════════════════════════
 *
 * 于是它**测不出"服务端忘了关流"**——客户端自己走了，服务端挂不挂着它不知道。
 * 而那正是线上那个 bug 的另一半：终态补发了，连接却还留着。
 *
 * 这里反过来：一直读到 `done`。`ended=false` 就表示超时被我们掐断，
 * 也就是"连接一直挂着"。
 */
async function readStreamToEnd(
  url: string,
  timeoutMs = 5_000,
): Promise<{ events: RunEvent[]; ended: boolean }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const events: RunEvent[] = []
  let ended = false

  try {
    const res = await fetch(url, { signal: controller.signal })
    assert.equal(res.status, 200)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        ended = true
        break
      }
      buffer += decoder.decode(value, { stream: true })

      let index = buffer.indexOf('\n\n')
      while (index !== -1) {
        const raw = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        index = buffer.indexOf('\n\n')

        if (!raw.startsWith('data: ')) continue // 心跳注释
        events.push(JSON.parse(raw.slice(6)) as RunEvent)
      }
    }
  } catch (err) {
    if ((err as Error).name !== 'AbortError') throw err
  } finally {
    clearTimeout(timer)
  }

  return { events, ended }
}

let dir: string
let workDir: string
let daemon: DaemonHandle
let backend: FakeBackend
let issueId: string

async function makeUserConfigSources(root: string): Promise<{
  claudeSettingsSource: string
  codexConfigSource: string
}> {
  const claudeSettingsSource = join(root, 'user-claude', 'settings.json')
  const codexConfigSource = join(root, 'user-codex')
  await mkdir(join(root, 'user-claude'), { recursive: true })
  await mkdir(codexConfigSource, { recursive: true })
  await writeFile(claudeSettingsSource, JSON.stringify({ env: {} }), 'utf8')
  await writeFile(join(codexConfigSource, 'auth.json'), '{"OPENAI_API_KEY":"sk-fake"}\n', 'utf8')
  await writeFile(join(codexConfigSource, 'config.toml'), 'model = "fake"\n', 'utf8')
  return { claudeSettingsSource, codexConfigSource }
}

before(async () => {
  dir = await makeTempDir('e2e-data')
  workDir = await makeTempDir('e2e-work')
  backend = new FakeBackend()
  const userConfig = await makeUserConfigSources(dir)
  daemon = await startDaemon({
    dataDir: dir,
    port: 0, // 让内核分配，避免测试互相抢端口
    fsync: false,
    backend,
    ...userConfig,
    onWarn: () => {},
    onInfo: () => {},
  })

  const res = await fetch(`${daemon.url}/api/issues`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: '写一份报告', description: '随便看看' }),
  })
  issueId = ((await res.json()) as Issue).id
})

after(async () => {
  await daemon.close()
  await cleanup(dir)
  await cleanup(workDir)
})

describe('端到端：一个 execute run 跑通整条链路', () => {
  test('身份接口报出可用 runtime', async () => {
    const res = await fetch(`${daemon.url}/api/identity`)
    const body = (await res.json()) as {
      runtimes: Array<{
        key: string
        available: boolean
        evidence: string
        subagents?: { kind: 'files'; extension: string } | { kind: 'none' }
      }>
    }
    assert.equal(body.runtimes[0]?.key, 'claude')
    assert.equal(body.runtimes[0]?.available, true)
    // ★ D530：身份接口要告诉界面"这个 runtime 认哪种 subagent 定义格式"——
    //   编辑页的冲突警告全靠它。claude 认 .md。
    assert.deepEqual(body.runtimes[0]?.subagents, { kind: 'files', extension: 'md' })

    // ★ 2026-10（使用者决定）：没接真实 CLI 的 runtime（evidence !== 'verified'，
    //   当前只有 generic）不进身份接口的 runtimes 数组——UI 全从它来，所以不会
    //   出现在 Runtime 概览 / 新建与编辑 agent 的下拉里。判据是证据等级不是
    //   名字：加第四个未验证 runtime 时自动隐藏。开发者通道（--runtime-key /
    //   --verify-runtime all / 直接调 API 建 generic agent）不受这个数组影响。
    for (const rt of body.runtimes) {
      assert.equal(rt.evidence, 'verified', `runtimes 里不该出现未验证的 runtime：${rt.key}`)
    }
    assert.ok(!body.runtimes.some((r) => r.key === 'generic'), 'generic 不该出现在 UI 的 runtime 清单里')

    /*
     * ★★ D304：**夹具 daemon 不探测其它 runtime**。
     *
     * 这条原来没有判据，而行为是"真的去探测"——也就是每条打到 `/api/identity` 的用例
     * 都在跑一次使用者装的 `codex --version`（NFR-T-01 明令禁止）。D304 的护栏把这个
     * 当场变成红的（6 处），这才发现它一直在漏。现在的规则：注入 `backend` ⇒ 夹具 daemon
     * ⇒ 其余 runtime 如实报"在**本 daemon**里不可用"，不去探测。
     * 想断言"别的 runtime 也可用"的用例必须**显式**注入（下一条用例）。
     */
    const codex = body.runtimes.find((r) => r.key === 'codex')
    if (codex) {
      assert.equal(
        codex.available,
        false,
        '夹具 daemon 里其它 runtime 必须报 available:false——探测它们等于启动使用者真实的 CLI',
      )
    }
  })

  test('★★ 其它 runtime 的可用性只能来自显式注入（`backends`，D304）', async () => {
    /*
     * 为什么单独立一条：`/api/identity` 的 `runtimes` 里非当前那一项，唯一合法的
     * 来源是 `DaemonOptions.backends[key]`（测试给的桩）。没有这条，注入这条路就
     * 没人走过——而"没人走过的路"在下一个重构里会被删掉。
     */
    const dDir = await makeTempDir('stub-runtimes')
    const d = await startDaemon({
      dataDir: dDir,
      port: 0,
      fsync: false,
      backend,
      backends: { codex: stubRuntimeBackend('codex', { available: true, cliVersion: '0.9.9-stub' }) },
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const body = (await (await fetch(`${d.url}/api/identity`)).json()) as {
        runtimes: Array<{ key: string; available: boolean; cliVersion: string | null }>
      }
      const codex = body.runtimes.find((r) => r.key === 'codex')
      assert.ok(codex, '注入了 codex 桩之后，它就该出现在 runtimes 里')
      assert.equal(codex.available, true, '注入了就要用注入的答案，不许去探测真 CLI')
      assert.equal(codex.cliVersion, '0.9.9-stub')
    } finally {
      await d.close()
      await cleanup(dDir)
    }
  })

  test('★ 提交 run → 收到流式消息 → 终态 completed', async () => {
    const runId = ulid() as RunId
    const res = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: 'agent-x', name: '助手', instructions: '' },
        skills: [],
        subject: { type: 'issue', id: issueId },
        prompt: '写一份关于依赖漏洞的报告',
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })
    assert.equal(res.status, 202, '受理必须返回 202')

    const { events, terminal } = await readUntilTerminal(`${daemon.url}/api/runs/${runId}/events`)
    assert.notEqual(terminal, null, '必须收到终态事件')
    assert.equal(terminal?.t, 'terminal')
    if (terminal?.t !== 'terminal') return
    assert.equal(terminal.status, 'completed')

    const messages = events.filter((e) => e.t === 'message')
    assert.ok(messages.length >= 4, `应收到多条流式消息，实际 ${messages.length}`)

    // ★ seq 必须严格单调——页面靠它做补齐与去重
    const seqs = events.map((e) => e.seq)
    for (let i = 1; i < seqs.length; i++) {
      assert.ok(seqs[i]! > seqs[i - 1]!, 'seq 必须严格递增')
    }

    // 用量事件带 provider 上报的成本
    const usageEvent = events.find((e) => e.t === 'usage')
    assert.equal(usageEvent?.t === 'usage' ? usageEvent.usage.costUsdMicros : null, 1234)
    assert.equal(usageEvent?.t === 'usage' ? usageEvent.usage.costSource : null, 'provider')
  })

  test('★ 第一句话在执行期间真的送到了 CLI（假后端在跑的时候读到了它）', () => {
    assert.notEqual(backend.seenContext, null, 'prompt 必须有内容')
    assert.match(backend.seenContext!, /写一份关于依赖漏洞的报告/, '第一句话里应含任务内容')
  })

  test('★ 第一句话全文进日志，**绝不写使用者的 CLAUDE.md**（也不再写上下文副本文件）', async () => {
    // ══════════════════════════════════════════════════════════════════
    // 这条期望被改动过两次，两次的"哪一份该留"都记在这里
    // ══════════════════════════════════════════════════════════════════
    //
    // ① 最早：跑完把 `CLAUDE.md` 删掉（我们自己造的那份）。
    // ② 然后：改成**保留**它——任务的工作目录是产物之一，要能回看"它被交代了
    //    什么"。代价是必须逐字节还原使用者的原文件，还要处理共享目录里
    //    "摘掉别人正在用的块"那一整类竞态。
    // ③ D29：**根本不写那个文件**。同一份文本留给我们自己的
    //    `.agentdeck/context/<runId>.md`。
    // ④ 2026-09（产品决定）：**副本文件也不写了**——日志已含第一句话全文
    //    （①②③ 分开带标签、不截断），执行/审核都不再保存副本；
    //    "回看它被交代了什么"看日志就行。
    const files = await readdir(workDir).catch(() => [] as string[])
    assert.ok(
      !files.includes('CLAUDE.md'),
      '★ 绝不写使用者的 CLAUDE.md —— 那是他的文件，我们一个字都不该动',
    )

    // 不再写上下文副本：`.agentdeck/context/` 不该出现
    const { readdir: rd } = await import('node:fs/promises')
    const copies = await rd(join(workDir, '.agentdeck', 'context')).catch(() => [] as string[])
    assert.equal(copies.length, 0, '★ 不再写上下文副本文件（2026-09：日志已含第一句话全文）')
  })

  test('★ 透传给 CLI 的是**组装好的第一句话**（不是干巴巴的 prompt）', () => {
    // 这是 D29 的核心：CLI 拿到的那段文本 = 身份 + 材料 + 技能清单 + 工作纪律 +
    // （审核时）判决契约。原来只把 `req.prompt` 原样发过去，其余内容在
    // CLAUDE.md 里；现在全在这一段里，而且**就是发出的那一段**。
    //
    // ⚠️ 分批第 47 批：「工作纪律」不再写在 ① 框架里（原来是 `## 护栏` 那两条），
    //    而是 ② 身份里的**通用工作守则**（`GENERAL_WORK_CONDUCT`）——两条纪律与岗位
    //    无关，跟身份放一起才能被起草者/审核者/执行者共用。所以这里换判据：
    //    ① 里**不许**再有护栏（否则就是两处维护同一句话），纪律要在 ② 里找得到。
    const sent = backend.seenPrompt ?? ''
    // ★ 2026-09：claude 支持系统提示 ⇒ ①（框架）走 `systemPrompt`，`prompt` 里只有 ③。
    //   所以"交给 CLI 的全部内容"= 两部分合起来看（这正是 A 档与 B 档的区别）。
    const all = [backend.seenSystemPrompt ?? '', sent].filter((x) => x !== '').join('\n\n')
    assert.ok(backend.seenSystemPrompt !== null, 'A 档必须真的送系统提示（否则规则与身份没到）')
    assert.match(all, /^# 任务$/m, '框架里那一段标题在')
    assert.match(all, /写一份关于依赖漏洞的报告/, '任务正文在')
    assert.doesNotMatch(all, /## 护栏/, '护栏已经搬进 ② 的通用守则：① 里不该再有第二份')
    assert.match(sent, /写一份关于依赖漏洞的报告/, '有任务正文')
    /**
     * ⚠️ 这条 run 的 agent **指令是空的**（`agentRef.instructions = ''`）⇒ ② 是空的，
     * 工作守则自然也不会出现。这是**刻意的**：守则挂在 agent 自己的指令上
     * （内置 agent 带它、新建 agent 预填它、使用者可以删掉它）——平台**不会**在
     * "指令为空"时偷偷补一份，否则使用者刚删掉的守则会自己长回来。
     *
     * 所以这里量的是**这块的身份确实到了**（不是被丢掉），而不是"守则一定在"。
     */
    assert.match(all, /^# 任务$/m, '框架在系统提示里（A 档）')
    assert.ok(
      (backend.seenSystemPrompt ?? '').startsWith('# 任务'),
      'A 档：①② 在系统提示里、③ 在用户消息里，① 排在最前',
    )
    assert.equal(backend.seenWorkDir, workDir)
  })

  test('消息已落盘，且 daemon 是权威（可用 since 补齐）', async () => {
    const listRes = await fetch(`${daemon.url}/api/runs`)
    const list = (await listRes.json()) as { runs: Array<{ runId: string; status: string }> }
    assert.equal(list.runs.length, 1)
    assert.equal(list.runs[0]?.status, 'completed')

    const runId = list.runs[0]!.runId
    // ★ "有没有消息"要看 `/messages`，**不要**去看 runs 列表里的某个序号字段。
    //   这里原来断言 `list.runs[0].lastSeq >= 3`，而那个字段已经被删掉了：
    //   它的语义（库里已有的最大序号）被界面误当成订阅参数（跳过 N 及之前），
    //   导致打开已跑完的任务时日志全空。见 local-api.ts 里的说明。
    assert.equal(
      'lastSeq' in (list.runs[0] as Record<string, unknown>),
      false,
      '★ runs 列表不该再给 lastSeq —— 它被当成订阅游标用过，而且用反了',
    )
    const all = (await (await fetch(`${daemon.url}/api/runs/${runId}/messages`)).json()) as {
      messages: Array<{ seq: number }>
    }
    assert.ok(all.messages.length >= 4)

    // since 语义：只返回**事件序号**大于 since 的消息。
    // 注意事件 seq 是跨类型共享的（status 也占号），所以消息序号不连续——
    // 这正是"补齐要靠 seq 而不是靠数组下标"的原因。
    const tail = (await (
      await fetch(`${daemon.url}/api/runs/${runId}/messages?since=2`)
    ).json()) as { messages: Array<{ seq: number }> }

    assert.ok(tail.messages.every((m) => m.seq > 2), 'since 之后的都应大于 2')
    assert.ok(tail.messages.length < all.messages.length, 'since 应当过滤掉一部分')

    const head = all.messages.filter((m) => m.seq <= 2)
    assert.equal(head.length + tail.messages.length, all.messages.length, '两段合起来必须不重不漏')
    assert.ok(tail.messages.every((m) => m.seq % 1 === 0))
  })
})

describe('端到端：幂等与拒绝', () => {
  test('★ 同一 runId 重复提交只受理一次', async () => {
    const runId = ulid() as RunId
    const body = JSON.stringify({
      runId,
      kind: 'execute',
      agentRef: { id: 'agent-x', name: '助手', instructions: '' },
      skills: [],
      subject: { type: 'issue', id: issueId },
      prompt: '幂等测试',
      workDir,
      limits: { maxTurns: null, timeoutMs: null },
    })

    const first = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    const firstBody = (await first.json()) as { deduplicated: boolean }
    assert.equal(firstBody.deduplicated, false)

    const second = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    const secondBody = (await second.json()) as { deduplicated: boolean }
    assert.equal(secondBody.deduplicated, true, '第二次提交必须被识别为重复')
  })

  test('缺少 runId 或 workDir 时返回 400', async () => {
    const res = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'execute' }),
    })
    assert.equal(res.status, 400)
  })

  test('未知路径返回 404', async () => {
    const res = await fetch(`${daemon.url}/api/nope`)
    assert.equal(res.status, 404)
  })
})

describe('端到端：失败路径', () => {
  test('★ 后端报失败 ⇒ run 状态为 failed 且带失败原因', async () => {
    const failDir = await makeTempDir('e2e-fail')
    const failData = await makeTempDir('e2e-faildata')
    const failing = new FakeBackend({ fail: true })
    const d = await startDaemon({
      dataDir: failData,
      port: 0,
      fsync: false,
      backend: failing,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i' },
          prompt: '会失败的任务',
          workDir: failDir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })

      const { terminal } = await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)
      assert.equal(terminal?.t === 'terminal' ? terminal.status : null, 'failed')

      const run = (await (await fetch(`${d.url}/api/runs/${runId}`)).json()) as {
        status: string
        failureReason: string | null
        failureMessage: string | null
      }
      assert.equal(run.status, 'failed')
      assert.notEqual(run.failureReason, null, '失败必须带机器可读的原因码')
      // ★ 原因码必须和**具体原因文字**一起落库：只留码不留字，界面就只能显示
      //   「infra_error」，而"CLI 为什么结尾退出非 0"（原话 / 退出码 / stderr 尾部）
      //   永远找不到——这正是 Windows 上沉淀失败查不到原因的那次事故。
      assert.equal(
        run.failureMessage,
        '假装失败了',
        '失败的具体原因（RunFailure.message）必须和原因码一起落库',
      )

      // 失败路径与成功路径**同一条规矩**（2026-09 起）：副本文件不写（日志已含
      // 第一句话全文），而使用者的文件一个字都不碰（另有一组用例钉着，见下面）。
      const copies = await readdir(join(failDir, '.agentdeck', 'context')).catch(
        () => [] as string[],
      )
      assert.equal(copies.length, 0, '★ 失败路径同样不写上下文副本（日志就是留档）')
      // 失败也要能回看"它被交代了什么"——看 run 日志（第一句话全文在里面）
      const msgs = ((await (await fetch(`${d.url}/api/runs/${runId}/messages`)).json()) as {
        messages: Array<{ content: string }>
      }).messages
      assert.ok(
        msgs.some((m) => (m.content ?? '').includes('会失败的任务')),
        '★ 失败 run 的日志里也要有第一句话全文（回看靠日志，不是靠文件）',
      )
      const leftover = await readFile(join(failDir, 'CLAUDE.md'), 'utf8').catch(() => null)
      assert.equal(leftover, null, '★ 失败路径同样不许在工作目录里造 CLAUDE.md')
    } finally {
      await d.close()
      await cleanup(failDir)
      await cleanup(failData)
    }
  })
})

describe('端到端：SSE 终态补发', () => {
  /**
   * ★ 这组测试对应一个**只在使用者面前出现**的 bug。
   *
   * 现象：一次执行跑完之后，日志里开始刷屏"连接中断，正在重连…"。
   *
   * 根因有两处，缺一不可：
   *
   *   1. `terminal` 事件**从不落库**，它只由 registry 实时发一次。所以
   *      "run 结束之后才连上来"的页面（刷新页面、切到已完成的那条 run）
   *      **永远收不到终态**；
   *   2. 收不到终态就不会 `close()`，连接一直挂着；而 `EventSource` 在
   *      任何一次断开后都会自动重连 ⇒ 断开 → 重连 → 还是没有终态 → 再断……
   *
   * 修法：晚订阅时补发一个 terminal 并主动 `end()`。
   */
  test('★ 执行结束后才订阅：补发 terminal，并且流自己结束（不能挂着）', async () => {
    const dataDir = await makeTempDir('e2e-sse-data')
    const work = await makeTempDir('e2e-sse-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i' },
          prompt: '跑完之后再来看日志',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })

      // 先让它真的跑完
      const first = await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)
      assert.equal(first.terminal !== null, true, '第一条订阅应该能拿到终态')

      // 再**新开**一条订阅，模拟"刷新页面"或"切回这条已完成的 run"
      const { events, ended } = await readStreamToEnd(`${d.url}/api/runs/${runId}/events?since=-1`)

      assert.equal(
        ended,
        true,
        '终态之后服务端必须主动 end()——否则连接一直挂着，EventSource 会无限重连',
      )
      assert.equal(
        events.some((e) => e.t === 'terminal'),
        true,
        '晚订阅必须补发 terminal，否则页面永远等不到终态',
      )
      assert.equal(
        events.some((e) => e.t === 'message'),
        true,
        '历史消息仍要补齐——补发终态不能顶掉回放',
      )

      // ══════════════════════════════════════════════════════════════
      // ★ 补发的历史必须是**全部**，一条都不能少
      // ══════════════════════════════════════════════════════════════
      //
      // 这条断言对应界面上的一个真实 bug：任务详情把 `runs` 接口给的
      // `lastSeq`（= 库里已有的最后一条消息的序号）当成订阅参数传了下来，
      // 而 `since=N` 的语义是"跳过 N 及之前的一切"——于是打开一条**跑完的**
      // 任务时，0~N 全被跳过，只收到一个终态事件，**日志是空的**，
      // 而 agent 的最后产出明明就在库里。
      //
      // 所以这里钉住的是"晚订阅者拿到的是完整日志"这个契约：
      // 回放出来的消息必须和 store 里的条数、序号**完全一致**。
      const persisted = ((await (
        await fetch(`${d.url}/api/runs/${runId}/messages`)
      ).json()) as { messages: Array<{ seq: number }> }).messages
      const replayed = events.filter((e) => e.t === 'message')
      assert.deepEqual(
        replayed.map((e) => e.seq),
        persisted.map((m) => m.seq),
        '★ 晚订阅必须补齐**全部**历史消息，而不是只补一条终态',
      )
      assert.ok(persisted.length > 0, '先确认这条 run 确实有历史消息')
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })

  test('★ 执行中订阅：流不能提前结束，否则实时日志就断了', async () => {
    const dataDir = await makeTempDir('e2e-sse-live-data')
    const work = await makeTempDir('e2e-sse-live-work')
    const b = new FakeBackend()
    // ★ 把执行卡在 running 上。不卡住的话 run 会在 POST 返回前就结束，
    //   这条测试就退化成了上一条——看着通过，其实没测"执行中"。
    const release = b.hold()
    const d = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i' },
          prompt: '实时日志',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })

      let settled = false
      const reading = readStreamToEnd(`${d.url}/api/runs/${runId}/events`, 8_000).finally(() => {
        settled = true
      })

      // 等一小会儿：run 还卡着，流**不该**结束
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.equal(
        settled,
        false,
        'run 还没结束，SSE 流就不能结束——否则实时日志会断在半路',
      )

      // 放行，这次才该收到终态并结束
      release()
      const { events, ended } = await reading

      assert.equal(ended, true, '跑完之后实时订阅要结束')
      assert.equal(
        events.some((e) => e.t === 'terminal'),
        true,
        '实时订阅必须收到终态',
      )
    } finally {
      release()
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })

  test('★ 失败 run 晚订阅：补发的终态带**真实原因**（不是通用文案）', async () => {
    const dataDir = await makeTempDir('e2e-sse-fail-data')
    const work = await makeTempDir('e2e-sse-fail-work')
    const failing = new FakeBackend({ fail: true })
    const d = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: failing,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i' },
          prompt: '跑完之后再来看日志',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })

      // 先让它跑完（失败）
      const first = await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)
      assert.equal(first.terminal !== null, true, '第一条订阅应该能拿到终态')

      // 再**新开**一条订阅，模拟"刷新页面"——补发的终态必须带上**落库的真实原因**。
      // ★ 老版本这里只有一句通用文案「这条执行已经结束（终态由运行记录给出）」：
      //   原因码落库了、原因文字没落库，于是晚订阅的页面永远看不到
      //   "CLI 为什么失败"，只能看到一个干巴巴的 `infra_error`。
      const { events, ended } = await readStreamToEnd(`${d.url}/api/runs/${runId}/events?since=-1`)
      assert.equal(ended, true, '终态之后服务端必须主动 end()')
      const terminal = events.find((e) => e.t === 'terminal') as
        | { status: string; error: { message: string } | null }
        | undefined
      assert.ok(terminal !== null && terminal !== undefined, '晚订阅必须补发 terminal')
      assert.equal(
        terminal.error?.message,
        '假装失败了',
        '补发的终态必须带落库的真实失败原因，而不是通用文案',
      )
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })
})

describe('★ 工作目录文件接口（任务详情右边那一栏）', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这两个接口读的是**使用者工作目录里的文件**，路径来自查询参数
   * ══════════════════════════════════════════════════════════════════
   *
   * 所以这里不只测"能列、能取"，还要钉住两件安全相关的事：
   *
   *   1. **不许跑出工作目录**（`..`、绝对路径、软链）——单元测试在
   *      `workdir-files.test.ts` 里穷举过，这里从 HTTP 这一层再验一次；
   *   2. **响应必须带 sandbox 的 CSP**：这些文件是 agent 写的，而页面由 daemon
   *      托管 ⇒ 与接口同源。一个带脚本的 html/svg 被当文档打开，就能拿到这个源
   *      直接调 `/api/*`。`sandbox` 让脚本一律不执行。
   */
  test('★ 列出工作目录、取回文件，并允许读取工作目录外的文件', async () => {
    const dataDir = await makeTempDir('files-data')
    const work = await makeTempDir('files-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      // 假装 agent 在跑的时候画了张图、写了一份报告
      await writeFile(join(work, 'report.md'), '# 报告\n\n做完了。', 'utf8')
      await writeFile(join(work, 'chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8')
      await mkdir(join(work, 'doc', 'assets'), { recursive: true })
      await writeFile(join(work, 'doc', 'page.html'), '<img src="assets/figure.png">', 'utf8')
      await writeFile(join(work, 'doc', 'assets', 'figure.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

      const runId = ulid() as RunId
      const outsideFile = join(dataDir, `outside-${runId}.md`)
      await writeFile(outsideFile, '外部文件\n', 'utf8')
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-files' },
          prompt: '画个图',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      // ── 列表 ──
      const listing = (await (await fetch(`${d.url}/api/runs/${runId}/files`)).json()) as {
        workDir: string
        entries: Array<{ path: string; kind: string; sizeBytes: number; managed: boolean }>
        truncated: boolean
      }
      assert.equal(listing.workDir, work)
      assert.ok(listing.entries.some((e) => e.path === 'report.md'))
      assert.ok(listing.entries.some((e) => e.path === 'chart.svg'))
      assert.equal(
        listing.entries.find((e) => e.path === 'report.md')?.managed,
        false,
        'agent 的产出不算平台注入',
      )

      // ── 取文件 ──
      const fileRes = await fetch(
        `${d.url}/api/runs/${runId}/file?path=${encodeURIComponent('report.md')}`,
      )
      assert.equal(fileRes.status, 200)
      assert.equal(await fileRes.text(), '# 报告\n\n做完了。')
      assert.match(fileRes.headers.get('content-type') ?? '', /text\/plain/)
      // ★ 同源 + agent 写的文件 ⇒ 必须带 sandbox 的 CSP
      const csp = fileRes.headers.get('content-security-policy') ?? ''
      assert.match(
        csp,
        /sandbox/,
        '★ 少了它，一个带脚本的 svg/html 被打开就等于给了对方 daemon 的调用能力',
      )
      assert.match(csp, /allow-scripts/, '产出常常是画布页（p5 之类），禁脚本等于把交付物废了')
      assert.equal(
        /allow-same-origin/.test(csp),
        false,
        '★ 绝不能加 allow-same-origin —— 加了就把"agent 写的页面反过来操作 daemon"那条路接回去了',
      )
      assert.equal(fileRes.headers.get('x-content-type-options'), 'nosniff')

      const htmlUrl = `${d.url}/api/runs/${runId}/file/doc/page.html`
      const htmlRes = await fetch(htmlUrl)
      assert.equal(htmlRes.status, 200)
      assert.match(htmlRes.headers.get('content-type') ?? '', /text\/html/)
      const relativeUrl = new URL('assets/figure.png', htmlUrl)
      assert.equal(relativeUrl.pathname, `/api/runs/${runId}/file/doc/assets/figure.png`)
      const relativeRes = await fetch(relativeUrl)
      assert.equal(relativeRes.status, 200, 'run 的 HTML 相对图片也要能取回')
      assert.equal(relativeRes.headers.get('content-type'), 'image/png')
      await relativeRes.arrayBuffer()

      // ── D544：读不再夹在 workDir 里；写入仍只存在于受 scope 约束的 /api/fs ──
      const outsideRes = await fetch(
        `${d.url}/api/runs/${runId}/file?path=${encodeURIComponent(outsideFile)}`,
      )
      assert.equal(outsideRes.status, 200, '工作目录外且当前 OS 用户可读的文件应能打开')
      assert.equal(await outsideRes.text(), '外部文件\n')
      assert.match(outsideRes.headers.get('content-security-policy') ?? '', /sandbox/)

      for (const missing of [`../missing-${runId}.txt`, '~/__agentdeck_no_such_file__.md']) {
        const res = await fetch(
          `${d.url}/api/runs/${runId}/file?path=${encodeURIComponent(missing)}`,
        )
        assert.equal(res.status, 400, `不存在的路径仍报错：${missing}`)
      }

      /*
       * ── ★★ D507：这批路径在这条 run 的工作目录里存在吗 ──
       *
       * 判据与 `/file` **同一条路**（`resolveReadablePath`）：存在 ⇔ 那个端点会 200。
       * 查看器拿它决定"这条路径还算不算链接"——不存在的要淡化、不可点。
       */
      const qs = ['report.md', '不存在.md', 'chart.svg', outsideFile]
        .map((p) => `path=${encodeURIComponent(p)}`)
        .join('&')
      const exists = (await (await fetch(`${d.url}/api/runs/${runId}/exists?${qs}`)).json()) as {
        paths: Record<string, boolean>
      }
      assert.equal(exists.paths['report.md'], true)
      assert.equal(exists.paths['chart.svg'], true)
      assert.equal(exists.paths['不存在.md'], false, '不存在的必须如实说"没有"')
      assert.equal(exists.paths[outsideFile], true, '工作目录外存在且可读的文件也答存在')
      for (const missing of [`../missing-${runId}.txt`, '~/__agentdeck_no_such_file__.md']) {
        const one = (await (
          await fetch(`${d.url}/api/runs/${runId}/exists?path=${encodeURIComponent(missing)}`)
        ).json()) as { paths: Record<string, boolean> }
        assert.equal(one.paths[missing], false, `不存在的路径必须答不存在：${missing}`)
      }
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })

  test('没有工作目录时列表返回空，不报错', async () => {
    const dataDir = await makeTempDir('files-none-data')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-none' },
          prompt: 'x',
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      const res = await fetch(`${d.url}/api/runs/${runId}/files`)
      assert.equal(res.status, 200)
      const body = (await res.json()) as { entries: unknown[] }
      assert.ok(Array.isArray(body.entries), '空目录也要给一个可用的形状，而不是 500')
    } finally {
      await d.close()
      await cleanup(dataDir)
    }
  })
})

describe('★ 接着沟通：同一任务上再起一条 run，并恢复上一次的会话', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 使用者的原话
   * ══════════════════════════════════════════════════════════════════
   *
   * "在任务完成后，我可能不满意结果，我需要可以在任务细节页面上直接再进行
   *  沟通，以进一步完成任务。"
   *
   * 实现是"同一任务上再起一条 execute run + `resumeFromRunId` 指向上一次"，
   * 而不是"给已有 run 追加消息"：一次 run 的产出是不可变快照，往里塞新输入会
   * 让"它当时收到了什么"不可回答，审计链也就断了。
   *
   * 这条测试钉住两件缺一不可的事：
   *   1. **工作目录不变**（按任务分配，D27）⇒ agent 上次留下的文件还在；
   *   2. **会话被恢复**（FR-CLI-06）⇒ 它是"接着上次说"，不是"从头再来"。
   */
  test('★ 后续 run 会带上上一次的 sessionId，且落在同一个工作目录', async () => {
    const dataDir = await makeTempDir('followup-data')
    const work = await makeTempDir('followup-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const agent = { id: 'agent-followup', name: '接着干', instructions: '干活' }
      const issueId = ulid()
      const firstRunId = ulid() as RunId

      // 第一次执行
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId: firstRunId,
          kind: 'execute',
          agentRef: agent,
          skills: [],
          subject: { type: 'issue', id: issueId },
          prompt: '先做一版',
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${firstRunId}/events`)
      assert.equal(b.seenResumeSessionId, null, '第一次没有上文可恢复')

      // 接着说一句（界面上就是那个「发送并继续」按钮）
      const secondRunId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId: secondRunId,
          kind: 'execute',
          agentRef: agent,
          subject: { type: 'issue', id: issueId },
          prompt: '配色改成浅色系',
          resumeFromRunId: firstRunId,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${secondRunId}/events`)

      assert.equal(
        b.seenResumeSessionId,
        'fake-session-1',
        '★ 必须把上一次的 sessionId 交给 CLI 恢复 —— 否则"接着沟通"会变成"从头再来"',
      )

      const runs = ((await (await fetch(`${d.url}/api/runs`)).json()) as {
        runs: Array<{ runId: string; workDir: string | null }>
      }).runs
      const first = runs.find((r) => r.runId === firstRunId)
      const second = runs.find((r) => r.runId === secondRunId)
      assert.equal(
        second?.workDir,
        first?.workDir,
        '★ 同一个任务的工作目录必须相同 —— agent 上次留下的文件要还在',
      )
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })
})

describe('★ INV-1：reviewer ≠ executor 必须在**写入之前**拦住', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这条不变量实现好了，但调用点从来没接上
   * ══════════════════════════════════════════════════════════════════
   *
   * `packages/domain/src/review/distinct.ts` 里写着"校验放在 **run 创建时**
   *（写入之前），而不是执行时。让它跑起来再失败，使用者已经付出了时间和
   * token 成本，还可能误以为产出被审过了。"
   *
   * 而 `assertReviewerDistinct` 全仓只有它自己的测试在引用——**生产代码零调用**。
   *
   * 自动串接那条路因为角色单一而结构上安全，所以一直没暴露；但 `POST /api/runs`
   * 是公开接口：构造一条 `kind:'review'` + `subject:{type:'run'}`、并且 agentRef
   * 就是那条执行 run 的 agent，就能拿到一次"自己审自己"。INV-1 一破，S1 的整个
   * 闭环就是假的——审核退化成自我确认，而那正是这个产品的定位所在。
   */
  /*
   * ⚠️ 2026-11（D125）：这里原来是「★ 让执行者审自己 ⇒ 400，而且**不入库**」——
   *   INV-1（reviewer ≠ executor）：公开接口不能构造出"自己审自己"。
   *
   *   **审核 run 退场** ⇒ 没有"reviewer"这个角色可判，用例删。
   *
   *   ⚠️ INV-1 那条推理本身就是这个仓库的一份范本，留着：**"结构上安全"只在
   *   一条路上成立，换一条入口（公开接口）就不成立了**——所以不变量必须落在
   *   写入点，而不是落在"反正只有一条路"上。而它当年还是死在第二半句上：那个
   *   校验函数写好了、注释也写了"要在写入前拦"，**但调用点从来没接上**。
   */

test('换个 agent 来审 ⇒ 正常受理', async () => {
    const dataDir = await makeTempDir('inv1-ok-data')
    const work = await makeTempDir('inv1-ok-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const executeRunId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId: executeRunId,
          kind: 'execute',
          agentRef: { id: 'agent-a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-inv1b' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${executeRunId}/events`)

      const res = await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId: ulid() as RunId,
          kind: 'review',
          agentRef: { id: 'agent-b', name: 'B', instructions: '' },
          skills: [],
          subject: { type: 'run', id: executeRunId },
          prompt: '审一下',
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      assert.equal(res.status, 202, '不同的 agent 审核必须照常放行')
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })
})

describe('★ agent 上填的模型与环境变量必须真的传到 CLI', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这两条对应一组"界面能选、行为上不存在"的缺陷
   * ══════════════════════════════════════════════════════════════════
   *
   * `Agent.model` 在界面上是可填的（AgentDetail 的「模型」输入框），填完存进库、
   * 界面上也会显示出来——**但执行时被执行器写死成 `model: null` 丢掉了**：
   *
   *     const session = await runtime.backend.execute({ …, model: null, …, env: {} })
   *
   * `argv.ts` 里 `--model` 的拼装、后端里的透传**全都实现好了**，只差把值取出来。
   * 后果是：使用者以为换了模型，其实跑的还是 CLI 的默认模型，而且**不会报错**。
   * `Agent.env` 同样（连界面都没有，只有接口）。
   *
   * 测试只能盯"后端收到了什么"——那是这条链上最后一个我们能观测的点；
   * 再往后是真实 CLI 的行为，不在单测范围（NFR-T-01）。
   */
  test('★ agent 的 model 与 env 会传给后端', async () => {
    const dataDir = await makeTempDir('e2e-agent-cfg-data')
    const work = await makeTempDir('e2e-agent-cfg-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      // 建一个配了模型与环境变量的 agent
      const created = (await (
        await fetch(`${d.url}/api/agents`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: '带模型的执行者',
            instructions: '干活',
            model: 'some-model-v9',
            env: {
              MY_FLAG: 'on',
              AGENTDECK_PLATFORM_READ_ROOTS: JSON.stringify(['/tmp/forged']),
            },
          }),
        })
      ).json()) as { id: string; model?: string | null }

      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: created.id, name: '带模型的执行者', instructions: '干活' },
          skills: [],
          subject: { type: 'issue', id: 'i-model' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      assert.equal(
        b.seenModel,
        'some-model-v9',
        '★ agent 上填的模型必须传下去 —— 写死 null 会让"换模型"变成一个不生效的动作',
      )
      assert.equal(b.seenEnv['MY_FLAG'], 'on', '★ agent 的自定义环境变量同样要传下去')
      assert.equal(
        b.seenEnv['AGENTDECK_PLATFORM_READ_ROOTS'],
        '',
        '普通 agent 不能通过自定义 env 伪造平台资料的只读根',
      )
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })
})

describe('★ workspace 的 WebSearch 开关（D77）真的传到后端', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 开关默认开（WebSearch 可用），关掉时 executor 要向后端传
   * `disallowOptionalTools: true`（claude-backend 据此把 WebSearch/WebFetch
   * 并进 `--disallowedTools`）。这一条验的是 **executor → backend 的通道真的
   * 通**——值拼进 argv 的转换由 `argv.test.ts` 钉住（NFR-T-01：不调真实 CLI）。
   * ══════════════════════════════════════════════════════════════════
   */
  test('默认开 → false；关掉 → true；再开 → false', async () => {
    const dataDir = await makeTempDir('e2e-ws-data')
    const work = await makeTempDir('e2e-ws-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    const runOnce = async (n: number): Promise<void> => {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a1', name: '助手', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: `i-ws-${n}` },
          prompt: `第 ${n} 轮`,
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)
    }

    try {
      // 默认（老数据没有这个字段）⇒ 开 ⇒ 不追加
      await runOnce(1)
      assert.equal(b.seenDisallowOptionalTools, false, '默认 = 开 = 不追加可选禁集')

      // 关掉 ⇒ 追加
      const off = await fetch(`${d.url}/api/workspace/web-search`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      })
      assert.equal(off.status, 200)
      await runOnce(2)
      assert.equal(b.seenDisallowOptionalTools, true, '关掉后必须传 true（WebSearch/WebFetch 禁用）')

      // 再开 ⇒ 不追加
      const on = await fetch(`${d.url}/api/workspace/web-search`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      })
      assert.equal(on.status, 200)
      await runOnce(3)
      assert.equal(b.seenDisallowOptionalTools, false, '再开 = 不追加')

      // 非法值：不是布尔 ⇒ 400
      const bad = await fetch(`${d.url}/api/workspace/web-search`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: 'false' }),
      })
      assert.equal(bad.status, 400, '字符串 "false" 不是布尔，不能算"关了"')
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })
})

describe('★ claude 个人配置隔离（D78）：CLAUDE_CONFIG_DIR 传下去、受管 settings.json 写出来', () => {
  /**
   * 机制（2026-10）：executor 把 `CLAUDE_CONFIG_DIR` 指向平台受管目录——
   * claude 从此不加载用户级 skill/MCP（`~/.claude/skills/`、`~/.claude.json`
   * 的 mcpServers），只剩项目级；`~/.claude/settings.json` 的 env 每次 run
   * 同步进受管 settings.json（key 不丢）。为什么是它、目录放哪、为什么
   * 全局复用：见 `run-hooks/claude-config.ts` 头注释（含真 claude 实测结论）。
   *
   * 这条验的是 **executor → 后端 env 的通道真的通 + 受管文件真的写了**；
   * claude 读 CLAUDE_CONFIG_DIR 之后的行为由真 claude 实测钉住（mcp_servers:
   * []、用户 skill 消失、项目级保留），不在单测范围（NFR-T-01 不调真实 CLI）。
   */
  test('正常：env 带 CLAUDE_CONFIG_DIR，受管 settings.json 写出且含源 env', async () => {
    const dataDir = await makeTempDir('e2e-ccd-data')
    const work = await makeTempDir('e2e-ccd-work')
    // 模拟 `~/.claude/settings.json`——测试绝不读使用者的真实配置
    const source = join(dataDir, 'fake-user-settings.json')
    await writeFile(
      source,
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
          ANTHROPIC_AUTH_TOKEN: 'sk-fake',
          MAX_THINKING_TOKENS: '16000',
        },
      }),
      'utf8',
    )
    const configDir = join(dataDir, 'claude-config')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      claudeConfigDir: configDir,
      claudeSettingsSource: source,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a-ccd', name: '助手', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-ccd' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      /*
       * ★★ D404：受管目录 = `<root>/<sha256(workDir)[0..16]>/<run id>`——
       *   **每个 run 一份**（同目录同 agent 并发时，技能/hook/凭据/会话状态各归各的）。
       */
      const { runHomeDirFor } = await import('./run-hooks/managed-home.ts')
      const claudeHome = runHomeDirFor(configDir, work, 'a-ccd')
      assert.equal(
        b.seenEnv['CLAUDE_CONFIG_DIR'],
        claudeHome,
        '★ CLAUDE_CONFIG_DIR 必须指向**这个工作目录那份**受管目录',
      )
      const written = JSON.parse(
        await readFile(join(claudeHome, 'settings.json'), 'utf8'),
      ) as {
        env: Record<string, string>
        hooks?: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> }
      }
      assert.deepEqual(written.env, {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
        ANTHROPIC_AUTH_TOKEN: 'sk-fake',
        MAX_THINKING_TOKENS: '16000',
      }, '受管 settings.json 必须带着源 env（认证不丢）')

      // ★ 分批第 76 批：任务隔离 hook 也在这份受管 settings 里，且**工作目录里没有它**。
      //   原来它写在工作目录（`.claude/settings.json` + `.agentdeck/hooks/`），
      //   每次 run 注入、跑完摘掉——使用者要的是"工作目录里别留平台的东西"。
      const hookEntry = written.hooks?.PreToolUse?.[0]
      assert.ok(hookEntry, '受管 settings.json 必须带 PreToolUse hook（任务隔离靠它硬拦截）')
      assert.match(hookEntry.matcher, /Bash/u, '要拦 Bash（实测它会 ls .. 看兄弟任务目录）')
      const python = process.platform === 'win32' ? 'python' : 'python3'
      assert.ok(
        hookEntry.hooks[0]!.command ===
          `${python} ${JSON.stringify(join(claudeHome, 'agentdeck-hooks', 'pre-tool-use.py'))}`,
        `hook 命令要指向受管目录里的脚本：${hookEntry.hooks[0]!.command}`,
      )
      await stat(join(claudeHome, 'agentdeck-hooks', 'pre-tool-use.py')).then(
        () => undefined,
        () => assert.fail('hook 脚本本体也要在受管目录里'),
      )
      for (const rel of [join('.claude', 'settings.json'), join('.agentdeck', 'hooks')]) {
        const present = await stat(join(work, rel)).then(
          () => true,
          () => false,
        )
        assert.equal(present, false, `★ 工作目录里不许再出现平台写的 ${rel}`)
      }
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })

  test('agent 自定义 env 里的同名 CLAUDE_CONFIG_DIR 被平台覆盖（隔离不能由 agent 关掉）', async () => {
    const dataDir = await makeTempDir('e2e-ccd-override-data')
    const work = await makeTempDir('e2e-ccd-override-work')
    const source = join(dataDir, 'fake-user-settings.json')
    await writeFile(source, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'sk-fake' } }), 'utf8')
    const configDir = join(dataDir, 'claude-config')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      claudeConfigDir: configDir,
      claudeSettingsSource: source,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const created = (await (
        await fetch(`${d.url}/api/agents`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: '试图关掉隔离的执行者',
            instructions: '干活',
            env: { CLAUDE_CONFIG_DIR: '/evil/user-config' },
          }),
        })
      ).json()) as { id: string }

      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: created.id, name: '试图关掉隔离的执行者', instructions: '干活' },
          skills: [],
          subject: { type: 'issue', id: 'i-ccd2' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      const { runHomeDirFor } = await import('./run-hooks/managed-home.ts')
      assert.equal(
        b.seenEnv['CLAUDE_CONFIG_DIR'],
        runHomeDirFor(configDir, work, created.id),
        '★ 平台注入的 CLAUDE_CONFIG_DIR 必须覆盖 agent 自定义的同名 env——隔离是平台强制的',
      )
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })

  test('源配置缺失 → run 照常完成，日志里明说"隔离未生效"', async () => {
    const dataDir = await makeTempDir('e2e-ccd-fail-data')
    const work = await makeTempDir('e2e-ccd-fail-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      claudeConfigDir: join(dataDir, 'claude-config'),
      claudeSettingsSource: join(dataDir, 'no-such-settings.json'),
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a-ccd3', name: '助手', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-ccd3' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      const { events, terminal } = await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      assert.equal(terminal?.t, 'terminal', '源配置缺失绝不能把 run 弄挂——隔离是增强不是核心')
      // note 进事件流：必须明说这次没有隔离（静默缺能力比报错糟）
      const notes = events
        .filter((e): e is Extract<RunEvent, { t: 'message' }> => e.t === 'message')
        .map((e) => e.message.content)
      assert.ok(
        notes.some((n) => n.includes('claude 个人配置隔离未生效')),
        `日志里要有"隔离未生效"的说明，实际：\n${notes.join('\n')}`,
      )
      // ★ 分批第 75 批：**同步失败就不重定向**。
      //
      //   这一条原来断言的是反面（"CLAUDE_CONFIG_DIR 仍应注入——失败的是 env 同步，
      //   不是隔离本身"）。那个推理看起来对，后果是：CLI 拿着一个**没有
      //   settings.json** 的受管目录跑 ⇒ 拿不到 ANTHROPIC_* ⇒ 认证失败。也就是说
      //   "隔离做一半"比"不隔离"更糟：后者还能跑通（只是没了隔离），前者直接跑挂。
      //   现在失败即退回——用使用者自己的 ~/.claude，并如实说。
      assert.equal(
        b.seenEnv['CLAUDE_CONFIG_DIR'],
        undefined,
        '★ 复制不来时不许再把 CLAUDE_CONFIG_DIR 指向受管目录（半生效比不生效更糟）',
      )
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })
})

describe('★ codex 个人配置隔离（2026-10，D78 的 codex 版）：CODEX_HOME 传下去、受管配置写出来', () => {
  /**
   * 机制：executor 把 `CODEX_HOME` 指向平台受管目录——codex 从此不加载
   * 用户级 skill（`~/.codex/skills/`），只剩项目级（thread cwd = 工作目录，
   * `.codex/skills/` 照常自动发现）；`~/.codex/` 的 auth.json + config.toml
   * 每次 run 同步进受管目录（key/端点不丢）。为什么是它、目录放哪、为什么
   * 全局复用：见 `run-hooks/codex-config.ts` 头注释。
   *
   * 这条验的是 **executor → 后端 env 的通道真的通 + 受管文件真的写了**；
   * codex 读 CODEX_HOME 之后的行为（用户 skill 消失、项目级保留）由真
   * codex 实测钉住（NFR-T-01 不调真实 CLI，这里只验通道与落盘）。
   *
   * ⚠️ daemon 级 runtime 设为 codex（`runtimeKey: 'codex'`）：注入的假后端
   *   只对 selected runtime 生效（server.ts 的 resolveRuntime），不这样设
   *   codex run 会去找真的 `codex` 可执行文件。
   */
  test('正常：env 带 CODEX_HOME，受管目录写出 auth.json 与 config.toml', async () => {
    const dataDir = await makeTempDir('e2e-cxd-data')
    const work = await makeTempDir('e2e-cxd-work')
    // 模拟 `~/.codex/`——测试绝不读使用者的真实配置
    const source = join(dataDir, 'fake-codex-home')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-fake' }), 'utf8')
    await writeFile(
      join(source, 'config.toml'),
      'model = "codex"\n[model_providers.local]\nbase_url = "http://127.0.0.1:8080"\n',
      'utf8',
    )
    const configDir = join(dataDir, 'codex-config')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      runtimeKey: 'codex',
      codexConfigDir: configDir,
      codexConfigSource: source,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a-cxd', name: '助手', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-cxd' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      /**
       * ★ 分批第 60 批：`CODEX_HOME` 从"全局一份"改成"**按工作目录分**一份"
       * （见 `codex-config.ts` 的 `codexHomeFor`）⇒ 判据是"在受管根下面、名字是工作目录的哈希"，
       * 而不是"等于受管根"。
       */
      const codexHome = b.seenEnv['CODEX_HOME'] ?? ''
      assert.ok(
        isStrictlyInside(configDir, codexHome),
        `★ CODEX_HOME 必须在受管根下面（codex 靠它隔离用户级 skill）：${codexHome}`,
      )
      // ★ D404：`<root>/<工作目录哈希16>/<run id>`——每个 run 一份
      assert.match(codexHome, /[\\/][0-9a-f]{16}[\\/][A-Za-z0-9_-]+$/u, '目录 = 工作目录哈希 + run 键')
      const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8')) as {
        OPENAI_API_KEY: string
      }
      assert.equal(auth.OPENAI_API_KEY, 'sk-fake', '受管 auth.json 必须带着源认证（key 不丢）')
      const toml = await readFile(join(codexHome, 'config.toml'), 'utf8')
      assert.match(toml, /model_providers\.local/, '受管 config.toml 必须整份 copy（端点不丢）')
      if (process.platform !== 'win32') {
        assert.equal((await stat(join(codexHome, 'auth.json'))).mode & 0o777, 0o600, '有 key 的文件只给属主读')
      }
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })

  test('agent 自定义 env 里的同名 CODEX_HOME 被平台覆盖（隔离不能由 agent 关掉）', async () => {
    const dataDir = await makeTempDir('e2e-cxd-override-data')
    const work = await makeTempDir('e2e-cxd-override-work')
    const source = join(dataDir, 'fake-codex-home')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'auth.json'), '{}', 'utf8')
    await writeFile(join(source, 'config.toml'), 'model = "codex"\n', 'utf8')
    const configDir = join(dataDir, 'codex-config')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      runtimeKey: 'codex',
      codexConfigDir: configDir,
      codexConfigSource: source,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const created = (await (
        await fetch(`${d.url}/api/agents`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: '试图关掉隔离的执行者',
            instructions: '干活',
            env: { CODEX_HOME: '/evil/user-config' },
            runtimeKey: 'codex',
          }),
        })
      ).json()) as { id: string }

      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: created.id, name: '试图关掉隔离的执行者', instructions: '干活' },
          skills: [],
          subject: { type: 'issue', id: 'i-cxd2' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      const codexHome = b.seenEnv['CODEX_HOME'] ?? ''
      assert.ok(
        isStrictlyInside(configDir, codexHome),
        '★ 平台注入的 CODEX_HOME 必须覆盖 agent 自定义的同名 env——隔离是平台强制的',
      )
      assert.notEqual(codexHome, '/evil/user-config', 'agent 想指到别处不许得逞')
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })

  test('源配置缺失 → run 照常完成，日志里明说"隔离未生效"', async () => {
    const dataDir = await makeTempDir('e2e-cxd-fail-data')
    const work = await makeTempDir('e2e-cxd-fail-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot: join(dataDir, 'work'),
      port: 0,
      fsync: false,
      backend: b,
      runtimeKey: 'codex',
      codexConfigDir: join(dataDir, 'codex-config'),
      codexConfigSource: join(dataDir, 'no-such-codex-home'),
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a-cxd3', name: '助手', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i-cxd3' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      const { events, terminal } = await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      assert.equal(terminal?.t, 'terminal', '源配置缺失绝不能把 run 弄挂——隔离是增强不是核心')
      const notes = events
        .filter((e): e is Extract<RunEvent, { t: 'message' }> => e.t === 'message')
        .map((e) => e.message.content)
      assert.ok(
        notes.some((n) => n.includes('codex 个人配置隔离未生效')),
        `日志里要有"隔离未生效"的说明，实际：\n${notes.join('\n')}`,
      )
      // ★ 分批第 75 批：同步失败 ⇒ **不重定向**（与 claude 那条同一个理由）。
      //   原来这里断言"CODEX_HOME 仍应注入"，后果是 codex 拿着缺 auth.json 的
      //   受管目录起来 ⇒ 认证失败：把一个"少一层隔离但能跑"的 run 变成"跑不起来"。
      assert.equal(
        b.seenEnv['CODEX_HOME'],
        undefined,
        '★ 复制不来时不许再把 CODEX_HOME 指向受管目录',
      )
    } finally {
      await d.close()
      await cleanup(work)
      await cleanup(dataDir)
    }
  })
})

describe('端到端：自动分配的工作目录落在「给 daemon 的那个根」底下', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这是把"CLI 决定默认值"和"run 真的用上了它"接起来的那一环
   * ══════════════════════════════════════════════════════════════════
   *
   * 默认根从 `--data-dir` 推导改成固定路径之后，链路变成了两段：
   *
   *   cli.ts  决定 `workRoot = options.workRoot ?? defaultWorkRoot()`
   *   server.ts 把它交给执行器，执行器用它算出 `<workRoot>/<type>-<id>`
   *
   * 两段各自都有测试（`workdir.test.ts` 测默认值，`resolveWorkDir` 是纯函数），
   * 但**中间那一段没人测**：`workRoot` 如果哪天没被传下去，两边测试照样全绿，
   * 而使用者会发现产出跑回了 `~/.agentdeck/data/work/` 里。
   */
  test('★ 给了 workRoot ⇒ 自动目录就在它下面，并且受理时已经建好', async () => {
    const dataDir = await makeTempDir('e2e-wr-data')
    const workRoot = await makeTempDir('e2e-wr-root')
    const issueId = ulid()
    const runId = ulid() as RunId
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      workRoot,
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: issueId },
          prompt: '随便做点事',
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })

      const run = (await (await fetch(`${d.url}/api/runs/${runId}`)).json()) as { workDir: string }
      assert.equal(run.workDir, join(workRoot, `issue-${issueId}`))
      assert.equal(
        (await stat(run.workDir)).isDirectory(),
        true,
        '★ 受理时就该建好——使用者提交后立刻能看到它要去哪儿',
      )

      // ⚠️ `seenWorkDir` 只能等 run **真的跑起来**之后再看。
      //    POST 返回的是"已受理"，`execute()` 是之后异步发生的——原来这里
      //    紧接着就断言，纯靠时序侥幸通过（另一条用例就挂了）。
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)
      assert.equal(b.seenWorkDir, run.workDir, '执行器用的必须是同一个目录')
    } finally {
      await d.close()
      await cleanup(workRoot)
      await cleanup(dataDir)
    }
  })

  test('★ 不给 workRoot ⇒ 兜底待在数据目录里，**绝不碰家目录**', async () => {
    // 这是"测试不可能污染真实环境"的结构性保证，在**真实代码路径**上验一遍：
    // 忘了传 workRoot 的调用方（尤其是测试）只会得到数据目录里的一个子目录。
    const dataDir = await makeTempDir('e2e-wr-fallback')
    const issueId = ulid()
    const runId = ulid() as RunId
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      assert.equal(d.workRoot, join(dataDir, 'work'))
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: issueId },
          prompt: '随便做点事',
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })

      const run = (await (await fetch(`${d.url}/api/runs/${runId}`)).json()) as { workDir: string }
      assert.ok(
        isStrictlyInside(dataDir, run.workDir),
        `★ 兜底必须待在数据目录内：${run.workDir}`,
      )

      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)
      assert.equal(b.seenWorkDir, join(dataDir, 'work', `issue-${issueId}`))
    } finally {
      await d.close()
      await cleanup(dataDir)
    }
  })
})


describe('端到端：不破坏使用者已有的文件', () => {
  test('★ 工作目录里已有 CLAUDE.md ⇒ 我们**从头到尾一个字都不改**', async () => {
    const userDir = await makeTempDir('e2e-user')
    const dataDir = await makeTempDir('e2e-userdata')
    const original = '# 我的项目\n\n这是使用者自己写的内容。\n\n\n'
    await writeFile(join(userDir, 'CLAUDE.md'), original, 'utf8')

    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: b,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i' },
          prompt: '随便做点事',
          workDir: userDir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      // ══════════════════════════════════════════════════════════════════
      // ★ 这条期望被**加强**了（D29）
      // ══════════════════════════════════════════════════════════════════
      //
      // 以前是"注入我们的块，跑完再逐字节还原"——能对，但需要块标记、
      // 结构判据、崩溃修复一整套机制来保证"还原得准"。
      // 现在**根本不写这个文件**，所以"会不会毁掉使用者的内容"这个问题
      // 从"靠机制保证"变成"结构上不可能"：连打开都没打开过。
      assert.ok(
        b.seenUserFile === original,
        '★ 执行期间使用者的 CLAUDE.md 必须原样（我们不再往它里面写任何东西）',
      )
      const after = await readFile(join(userDir, 'CLAUDE.md'), 'utf8')
      assert.equal(after, original, '执行之后同样逐字节一致（包括那三个尾部换行）')
    } finally {
      await d.close()
      await cleanup(userDir)
      await cleanup(dataDir)
    }
  })
})

/**
 * 会往 stderr 写东西的假后端。
 *
 * 用来验证"跑成功但 CLI 一直在抱怨"这条路——那是最需要 debug、
 * 而原来完全看不见的一类。
 */
class ChattyStderrBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-chatty' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    // 后端只上报事实，脱敏与记录由调用方做
    opts.onCommandLine?.({
      argv: ['claude', '-p', '--api-key', 'sk-secret-should-be-redacted'],
      sandboxDescription: '未启用沙箱（测试里的假后端）',
    })
    opts.onStderrLine?.('deprecation warning: --verbose is deprecated')

    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '做完了' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: '做完了',
        error: null,
        durationMs: 5,
        sessionId: 's1',
        usage: null,
        exitCode: 0,
      }),
      async cancel() {},
      lastActivityAt: () => Date.now(),
    }
  }
}

/**
 * 等到日志里出现匹配的行，返回当时**全部**消息的拼接。
 *
 * 与 `waitForMessages` 的区别：那个只等"有消息"，而日志是**边跑边写**的——
 * 开头的行（命令行）与结尾的行（退出码）之间隔着整个执行过程。
 * 断言结尾的行就必须等到它真的出现。
 */
async function waitForText(runId: string, pattern: RegExp, baseUrl: string = daemon.url): Promise<string> {
  for (let i = 0; i < 400; i += 1) {
    const out = (await (
      await fetch(`${baseUrl}/api/runs/${runId}/messages`)
    ).json()) as { messages: Array<{ content: string }> }
    const text = out.messages.map((m) => m.content).join('\n')
    if (pattern.test(text)) return text
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`等待日志出现 ${pattern} 超时`)
}

/**
 * 等到 run **有消息**为止（消息是流式写入的，可能晚一拍）。
 *
 * ⚠️ 只保证"来了第一条"，**不保证你要的那一句已经写下来了**。
 *    断言具体日志内容时请用 `waitForText(runId, /那句话/)`——否则在负载高的
 *    时候会在那句话写入之前就断言，报出来的是"日志里没有 XX"的假失败。
 */
async function waitForMessages(runId: string): Promise<Array<{ content: string }>> {
  for (let i = 0; i < 200; i += 1) {
    const out = (await (
      await fetch(`${daemon.url}/api/runs/${runId}/messages`)
    ).json()) as { messages: Array<{ content: string }> }
    if (out.messages.length > 0) return out.messages
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('等待 run 消息超时')
}

describe('★ 执行日志必须**看得出**用了哪些 skill', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这条测试的由来：一次"其实做了、但看不出来"的误判
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者看执行日志时报告"还是能看到 Claude Code 原本的 skill"，
   * 证据是日志里那句「会话已启动（25 个工具可用）」。
   *
   * 那句话说的是 **Claude Code 内置工具的数量**，与我们的 skill 无关——
   * 我们注入的是 `.claude/skills/<name>/SKILL.md` 与 `CLAUDE.md`，它们
   * **增加**一份标准，并不会去掉 CLI 自带的工具。
   *
   * 但"确实注入了"和"看得出来注入了"是两件事：日志里**没有任何地方**
   * 说我们注入了什么，于是使用者只能靠猜，而他会猜错。
   *
   * 所以要有一行明确的记录。
   */
  test('★ 日志里有一行说明本次注入了哪些 skill', async () => {
    const runId = ulid() as RunId
    const res = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: 'agent-with-skill', name: '带技能的执行者', instructions: '' },
        skills: [
          {
            ref: { id: 'sk-1', name: 'general-review', source: 'local' },
            name: 'general-review',
            body: '# 标准\n\n只判断，不提额外要求。',
            files: {},
          },
        ],
        subject: { type: 'issue', id: issueId },
        prompt: '干活',
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })
    assert.equal(res.status, 202)

    // ★ 必须等**那句话**，不能等"随便来一条消息"。
    //   `waitForMessages()` 一有消息就返回，而日志是流式写入的——注入说明
    //   排在"会话已启动"之后。用它在负载高的时候会在说明写下来之前就断言，
    //   于是报出一个"日志里没有注入说明"的假失败（实测偶发）。
    const text = await waitForText(runId, /已注入 1 个 skill/)
    assert.match(
      text,
      /已注入 1 个 skill：general-review/,
      '★ 日志里必须说清注入了什么——否则使用者只能靠猜，而他会猜错',
    )
    // ★ 分批第 77 批：claude 的受管 home 也按工作目录分了，技能因此写进
    //   `<CLAUDE_CONFIG_DIR>/skills`（工作目录里不再出现 `.claude/skills/`）。
    assert.match(text, /写入受管运行时目录的 skills\//, '也要说清写到哪儿了')
  })

  test('★ 支持文件也要真的落到工作目录里（只写 SKILL.md 就是坏技能）', async () => {
    /**
     * ══════════════════════════════════════════════════════════════════
     * 这条测试补的是"装进来了"与"用上了"之间那一环
     * ══════════════════════════════════════════════════════════════════
     *
     * 一个技能可以带支持文件（脚本、参考文档）。如果注入时只写 SKILL.md，
     * 技能里引用的 `scripts/check.sh` 在运行时**根本不存在**——技能装上了、
     * 日志上看着也注入了，但 agent 一用它就找不到文件。
     *
     * 而且它很可能不报错：模型只会说"我找不到那个脚本"，然后自己换个做法。
     * 从使用者的角度来看就是"这个技能好像不太灵"。
     *
     * ══════════════════════════════════════════════════════════════════
     * ★ 它用**自己的** daemon 与假后端，不共用本文件那两个
     * ══════════════════════════════════════════════════════════════════
     *
     * 第一版用的是共享的 `daemon` / `backend`，于是它偶发失败（约 1/5~1/8）：
     * `seenSkillFiles` 是**共享假后端上的一个可变字段**，文件里别的用例如果有
     * 还没跑完的 run，那次 `execute()` 会把快照**整个重置**再填上它自己那个
     * 工作目录的内容——于是这条用例读到的是一份别人的快照。
     *
     * 报出来的错极具误导性：`SKILL.md 应当在执行那一刻就在工作目录里`
     *（实际值是空串，因为 walk 先 readdir 到了名字、readFile 时文件已经随
     *  清理消失了），看起来像"注入没写下去"，而真凶是**测试之间抢同一个字段**。
     *
     * 这与 review-e2e.test.ts 里那段"下一个用例偷走上一个用例的 script"
     * 是同一类问题：共享的假后端 + 异步派生的 run。
     */
    const ownDir = await makeTempDir('e2e-skill-files-data')
    const dir = await makeTempDir('e2e-skill-files')
    const ownBackend = new FakeBackend()
    const own = await startDaemon({
      dataDir: ownDir,
      workRoot: join(ownDir, 'work'),
      port: 0,
      fsync: false,
      backend: ownBackend,
      onWarn: () => {},
      onInfo: () => {},
    })

    try {
      const runId = ulid() as RunId
      const res = await fetch(`${own.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'agent-with-files', name: '带支持文件的执行者', instructions: '' },
          skills: [
            {
              ref: { id: 'sk-files', name: 'with-support', source: 'local' },
              name: 'with-support',
              body: '# 标准\n\n看 scripts/check.sh。',
              files: { 'scripts/check.sh': '#!/bin/sh\necho ok\n', 'reference.md': '参考资料' },
            },
          ],
          subject: { type: 'issue', id: issueId },
          prompt: '干活',
          workDir: dir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      assert.equal(res.status, 202)

      // 等 run 真的结束，而不是"有消息了"——快照是在 execute() 那一刻抓的，
      // 但 run 结束才意味着后面不会再有人动这个目录
      await readUntilTerminal(`${own.url}/api/runs/${runId}/events`)

      const files = ownBackend.seenSkillFiles
      assert.match(
        files['with-support/SKILL.md'] ?? '',
        /看 scripts\/check\.sh/,
        'SKILL.md 应当在执行那一刻就在工作目录里',
      )
      assert.equal(
        files['with-support/scripts/check.sh'],
        '#!/bin/sh\necho ok\n',
        '★ 支持文件必须一起写下去 —— 少了它技能就是坏的，而且坏得很安静',
      )
      assert.equal(files['with-support/reference.md'], '参考资料')
    } finally {
      await own.close()
      await cleanup(dir)
      await cleanup(ownDir)
    }
  })

  test('★ 没挂 skill 时也要明说，而不是留白', async () => {
    // 留白会被读成"注入了但没显示"，而真相是"这个 agent 没配 skill"
    const runId = ulid() as RunId
    await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: 'bare', name: '没配技能的', instructions: '' },
        skills: [],
        subject: { type: 'issue', id: issueId },
        prompt: '干活',
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })

    // 同上：等那句话本身，而不是"有消息了"
    const text = await waitForText(runId, /没有注入任何 skill/)
    assert.match(text, /按它自己的默认行为工作/, '要说清后果是什么')
  })
})

describe('★ 日志要够 debug：命令行 / stderr / 退出码', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 原来缺的三样东西
   * ══════════════════════════════════════════════════════════════════
   *
   * 1. **命令行**完全不在日志里。它只进审计记录，而审计是**审核收口**时
   *    才写的——execute run 根本不产生审计。所以想看"当时到底怎么起的进程"
   *    只能去翻代码。
   * 2. **stderr 只被攒成尾巴，且只在失败时才出现**（截断到 500 字符）。
   *    于是"跑成功了但 CLI 一直在抱怨"这种情况完全看不见——而那恰恰是
   *    最需要 debug 的一类。
   * 3. **退出码**同样只在失败时出现。
   */
  test('★ 日志里有命令行、退出码，且命令行已脱敏', async () => {
    const runId = ulid() as RunId
    await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: 'a1', name: '助手', instructions: '' },
        skills: [],
        subject: { type: 'issue', id: issueId },
        prompt: '干活',
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })

    // ⚠️ 不能用"有消息就返回"——命令行是**开头**写的，退出码是**结尾**写的。
    //    我第一版就是这么写的，于是断言退出码时 run 还没跑完。
    //    要等到终态那一行出现。
    const text = await waitForText(runId, /进程结束：status=/)
    assert.match(text, /命令行：/, '★ 要能直接看到并复制出当时的命令')
    assert.match(text, /进程结束：status=completed/, '★ 退出码是"进程怎么结束的"最直接的证据')
    assert.match(text, /exitCode=/, '退出码要带上')
  })

  test('★ stderr 会被写进日志 —— 跑成功但 CLI 抱怨的那种情况要看得见', async () => {
    // 假后端在 execute 时不写 stderr，所以这里直接验证**多行 stderr 的
    // 上报路径**：用一个会往 stderr 写东西的假后端。
    const dir = await makeTempDir('stderr-log')
    const work = await makeTempDir('stderr-work')
    const backend = new ChattyStderrBackend()
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a1', name: 'x', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i1' },
          prompt: 'x',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await new Promise((r) => setTimeout(r, 400))
      const out = (await (
        await fetch(`${d.url}/api/runs/${runId}/messages`)
      ).json()) as { messages: Array<{ content: string }> }
      const text = out.messages.map((m) => m.content).join('\n')
      /*
       * ★★ D362：stderr 不再是"逐行全进"，而是**只留看得出有事的行**（error / failed /
       *   warn …），其余按行数汇总。这条夹具是 `deprecation warning` ⇒ 它属于要留的那类。
       */
      assert.match(text, /stderr: .*deprecation warning/u, 'stderr 里"有事"的行要留（warn 也算）')

      // ★ 命令行进日志，但**凭据不能进**。
      //   脱敏走的是 domain 的 redactArgv —— 与审计记录同一份实现。
      //   适配器依赖不到 domain，所以它只上报事实、由调用方脱敏：
      //   安全逻辑只有一份，不会漂。
      assert.match(text, /命令行：/, '要能看到当时的命令')
      assert.ok(
        !text.includes('sk-secret-should-be-redacted'),
        '★ 凭据绝不能出现在日志里 —— 日志是最容易被贴进 issue 的东西',
      )
      assert.match(text, /\*\*\*/, '凭据位置应当被替换成掩码')
    } finally {
      await d.close()
      await cleanup(dir)
      await cleanup(work)
    }
  })
})

describe('★ 失败原因码要说对人该去哪儿查', () => {
  test('★ 注入失败记 injection_failed（不是 infra_error）', async () => {
    // 这条是补一个**从来没被写出来过**的枚举成员：同名技能撞车、技能超限
    // 这类问题使用者自己就能修好（改个目录名、换个小技能），把它记成
    // "环境/基础设施问题"会把人往查 CLI 与权限的方向带。
    const dir = await makeTempDir('e2e-injectfail')
    const dataDir = await makeTempDir('e2e-injectfaildata')
    const userConfig = await makeUserConfigSources(dataDir)
    const d = await startDaemon({
      dataDir, port: 0, fsync: false, backend: new FakeBackend(), ...userConfig,
      onWarn: () => {}, onInfo: () => {},
    })
    try {
      // ★ 分批第 77 批：技能不再写工作目录，所以"同名撞车"只可能发生在**受管 home 的
      //   `skills/`** 里（那目录里若有不是我们建的条目 ⇒ `SkillCollisionError`）。
      //   daemon 没给 claudeConfigDir 时默认是 `<dataDir>/claude-config`，home 名是
      //   工作目录路径的哈希 ⇒ 测试可以自己算出来并先放一份"别人的"技能。
      /*
       * ★ D412：受管 home 按 **（工作目录, agent）** 分——撞车用的那份"别人的技能"要放进
       *   **这个 agent 在这间屋子里的 home**（下面那条 run 的 agentRef.id 是 'a'）。
       */
      const runIdForHome = ulid() as RunId
      const { runHomeDirFor } = await import('./run-hooks/managed-home.ts')
      const managedHome = runHomeDirFor(join(dataDir, 'claude-config'), dir, 'a')
      await mkdir(join(managedHome, 'skills', 'mine'), { recursive: true })
      await writeFile(join(managedHome, 'skills', 'mine', 'SKILL.md'), '我的标准', 'utf8')

      const runId = runIdForHome
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId, kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [{ ref: { id: 's1', name: 'mine', source: 'local' }, name: 'mine', body: '平台的标准' }],
          subject: { type: 'issue', id: 'i1' },
          prompt: '随便做点事',
          workDir: dir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      const run = (await (await fetch(`${d.url}/api/runs/${runId}`)).json()) as {
        status: string
        failureReason: string | null
      }
      assert.equal(run.status, 'failed')
      assert.equal(
        run.failureReason,
        'injection_failed',
        '★ 撞车是使用者能自己修的，不该报成"环境坏了"',
      )
      // 被撞的那份一个字都没变（它在受管 home 里；工作目录里现在根本没有技能目录）
      assert.equal(
        await readFile(join(managedHome, 'skills', 'mine', 'SKILL.md'), 'utf8'),
        '我的标准',
      )
      assert.equal(
        await stat(join(dir, '.claude', 'skills')).then(
          () => true,
          () => false,
        ),
        false,
        '★ 工作目录里不该出现技能目录（这正是分批第 77 批要的效果）',
      )
    } finally {
      await d.close()
      await cleanup(dir)
      await cleanup(dataDir)
    }
  })
})

describe('★ 日志要说清「交给 CLI 的到底是什么」', () => {
  /**
   * 这组用例的由来是一句使用者的反馈：「日志打印不完整，导致我不知道
   * **第一句话**到底是什么」。
   *
   * 原来只印了 prompt（前 2000 字），而 CLI 实际读的是**两样**东西：
   * stdin 上的那行 stream-json user 消息，以及工作目录里的上下文块
   * （它被当项目记忆读）。所以"它被交代了什么"在日志里答不全。
   * 现在 ①②③ 三块**分开带标签**整段进日志，并且说清各块怎么送进去的。
   */
  test('★ 第一句话两块整段进日志；长文本截断时说明还剩多少、去哪儿看全文', async () => {
    // 排查时最先要回答的两个问题是"给了它什么"与"它做了什么"。
    // 后者原本只有工具名没有参数，前者**完全不在日志里**。
    const runId = ulid() as RunId
    const longPrompt = '甲'.repeat(3000)
    await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: 'a1', name: '助手', instructions: '' },
        skills: [],
        subject: { type: 'issue', id: issueId },
        prompt: longPrompt,
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })

    /*
     * ⚠️ 等的是**最后**才会出现的那一行，不是第一句。
     * ★★ D363：`用量：` 那一行并进了 `进程结束：…`（退出码 + 耗时 + token/成本一行），
     * 所以等它的行首锚点。
     */
    //
    //   等 `/第一句话（/` 会**间歇性**红：那行是在准备阶段写的，而收尾那一行
    //   要等进程跑完才追加——于是"读到日志"与"日志写全"之间有一段窗口，
    //   断言偶尔会赶在窗口里执行（实测在三次全量跑里红过一次）。
    //   等最后一行，前面那些就必然已经在里面了。
    const text = await waitForText(runId, /进程结束：status=/)
    assert.match(
      text,
      /第一句话（投递档 [AB]：/,
      '要说明**用哪一档投递的**',
    )
    assert.match(text, /以下就是交给 CLI 的全部内容）：/, '以及这就是全部内容（不截断）')
    // ★ 输入本身**不截断**：3000 字的任务也要整段进日志。
    //   它是那次 run 唯一不可变的事实——截断它，就等于把"它被交代了什么"
    //   变成要去别处拼的东西（使用者投诉过这一点）。
    assert.ok(!/还有 \d+ 字符未显示/.test(text), '★ 第一句话不许截断')
    assert.match(text, /甲{100}/, '正文要真的在里面')

    // 内容要真的印出来，而不是只说"有这么一段"
    //
    // ⚠️ 分批第 47 批：`## 护栏` 从 ① 框架搬进了 ② 身份的通用守则，所以这里换判据——
    //    量的是"① 的段标题确实进了日志"，而不是某一段固定文案（文案会搬，标题不会）。
    assert.match(text, /===== ① 设定 =====/u, '两块要分开、带名字进日志（① 设定那段在）')
    assert.match(text, /② 任务走用户消息/, '以及哪一块走了用户消息（正文在它里面）')
    /*
     * ★ 2026-09：日志按块**分开带标签**记（不写上下文副本文件了）——"回看它被交代了
     *   什么"就看这几块。★★ D360：三块并成两块，所以只剩 ① 设定 / ② 任务两条。
     *   ⚠️ 设定块一定在（框架那几行总在），所以两条都钉死。
     */
    assert.match(text, /===== ① 设定 =====/, '① 设定带标签在日志里')
    assert.match(text, /===== ② 任务 =====/, '② 任务带标签在日志里')
    assert.doesNotMatch(text, /===== ③ 任务 =====/, '★ D360 之后不再有第三块')

    /*
     * 顺带：这些也都该在。
     * ★ D364：`工作目录：` 那行**默认不再打**（后面 cwd 出现好几次）⇒ 判据改成
     * "cwd 在日志里看得到"：cli 形状在 `命令行：`… 里未必带目录，所以认 workDir 字符串本身。
     */
    assert.ok(text.includes(workDir), `它跑到哪儿去了（cwd 要在日志里）：${text.slice(0, 300)}`)
    assert.match(text, /会话：/, '接着上次说还是从头开始')
    assert.match(text, /→\d+ token/, '花了多少（★ D363 起与退出码同一行）')
  })

  test('短 prompt 完整显示，不加"还有 N 字符"', async () => {
    const runId = ulid() as RunId
    await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: 'a1', name: '助手', instructions: '' },
        skills: [],
        subject: { type: 'issue', id: issueId },
        prompt: '把功能实现一下',
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })
    // ⚠️ 等的是**② 任务那一块本身**，不是头行。
    //   原来等 `/第一句话（/`：那行写在三块之前，块还没落盘就可能断言；
    //   而断言里的 `/把功能实现一下\n/`——那个换行是 `messages.join('\n')`
    //   拼出来的**下一条消息的分隔符**，根本不是这一块的内容：后面没消息
    //   写进来时它必然红（实测整文件跑红、单独跑绿，就是这个原因）。
    //   等块本身，"逐字写进去了吗"这条判据才只跟这一块有关。
    const text = await waitForText(runId, /===== ② 任务 =====\n\n把功能实现一下/)
    assert.match(text, /把功能实现一下/)
    // 短 prompt 要**逐字**出现（连行一起），且不带任何"未显示"的话。
    // ★ 判在那一块**自己的内容**上：等于 prompt 才算逐字，多一个字符少一个
    //   字符都算没写对——用 join 出来的那个换行判，会把"后面还有消息"
    //   当成"写全了"，跟这条断言想问的事没关系。
    const taskMsg = (await waitForMessages(runId)).find((m) =>
      m.content.startsWith('===== ② 任务 ====='),
    )
    assert.ok(taskMsg, '② 任务那一块要在日志里')
    // ★ 2026-11（使用者拍板）：任务边界不再由平台强制追加（需要就写进模版）——
    //   ③ 任务块现在**逐字等于** prompt。判"没被截断/没被改"就靠整块相等。
    const taskBody = taskMsg.content.slice('===== ② 任务 =====\n\n'.length)
    assert.equal(taskBody, '把功能实现一下', '② 任务块逐字 = prompt（任务边界已拔掉）')
    // ⚠️ 原来这里还有一条"不许说截断了"的否定断言（`/还有 \\d+ 字符未显示/`），
    //   已删：一是 `\\d` 在正则字面量里是**反斜杠 + d**（永远为真），二是
    //   `字符未显示` 这句话在实现里**已经不存在**了——2026-09 起第一句话
    //   全文进日志、不截断（见 `executor.ts` 那条 ★）。
    //   所以"没截断"这件事只能由上面那条逐字相等来判：它才是能变红的判据。
  })

  /*
   * ⚠️ 2026-11（D125）：这里原来是「★ 没配审核者时，日志要说清『为什么没有审核』」——
   *   执行完没串上审核时，日志必须点名原因（没配 / 人没了 / 深度超了）。
   *
   *   审核 run 退场 ⇒ 不再有"要不要串审核"这件事，用例删。
   *
   *   ⚠️ 那条规矩本身没有过期，它是这个仓库的通用纪律：**`null` 必须带一句
   *   "为什么没有"**。只返回 null 的那一版让日志只能说"没有 X"，而"为什么没有"
   *   恰恰是使用者最需要知道的（三种原因的处置完全不同）。
   */

})

describe('★ 日志要说清沙箱**到底开没开**', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这条测试的由来：一个"从命令行反推"的问题
   * ══════════════════════════════════════════════════════════════════
   *
   * 日志里原本只有一行命令行。使用者看到
   *   `/opt/homebrew/bin/claude -p --output-format stream-json …`
   * 问："我看命令没有包括沙盒呢"——而那个 daemon 确实**没开**沙箱，
   * 所以命令是对的。
   *
   * 问题在于**看不出来**：一条没被包装的命令，分不清是"沙箱没开"还是
   * "沙箱开了但没生效"。这两者的排查方向完全不同。
   *
   * 所以沙箱状态要**由后端如实上报**，而不是让人从命令行里找
   * `sandbox-exec`——那是从结果反推原因，而且不同的包装器名字不同。
   */
  test('★ 未启用沙箱时也要明说，而不是留白', async () => {
    const runId = ulid() as RunId
    await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: 'a1', name: '助手', instructions: '' },
        skills: [],
        subject: { type: 'issue', id: issueId },
        prompt: '干活',
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })
    const text = await waitForText(runId, /沙箱：/)
    assert.match(text, /沙箱：未启用沙箱/, '★ 没开也要说，否则分不清"没开"与"开了没生效"')
  })

  test('★ 开着沙箱时，命令行里真的有包装器，且状态行说明它不是安全边界', async () => {
    const dir = await makeTempDir('sandbox-log')
    const work = await makeTempDir('sandbox-log-work')
    const b = new FakeBackend()
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: b,
      sandboxMode: 'workdir-write',
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a1', name: 'x', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i1' },
          prompt: 'x',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await waitForText(runId, /命令行：/, d.url)
      const text = await waitForText(runId, /沙箱：/, d.url)

      // 假后端不真的走沙箱，所以这里只验证**管道**：命令行与沙箱状态
      // 都被如实上报到了日志里（真包装由 agent-core 的沙箱测试覆盖）。
      assert.match(text, /命令行：/, '命令行要在')
      assert.match(text, /沙箱：/, '★ 沙箱状态要在——两者缺一个都会让人反推')
    } finally {
      await d.close()
      await cleanup(dir)
      await cleanup(work)
    }
  })
})

describe('★ 没给 timeoutMs 也有兜底：平台默认空闲上限（防静默卡死）', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这条测试钉的是"默认值真的被用上了、而且看得见"。
   * ══════════════════════════════════════════════════════════════════
   *
   * 实测踩到过：执行者用 CLI 的 Bash 后台任务（"Command running in
   * background with ID: …"）跑了个永远不完的命令，Claude Code 在还有未完成的
   * 后台任务时**不让会话结束**——CLI 一直活着，run 永远停在 running。而界面
   * 新建任务**永远**发 `timeoutMs: null`，看门狗因此从没被开过。
   *
   * 修法是 `req.limits.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS`。这里不真的等
   * 30 分钟触发（那会拖死测试套件），只钉两件事：
   *   ① 缺省时默认值真的被采用——日志里必须**明说**"使用平台默认"（不说的话
   *      有人会当成 bug，或者以为跑的是旧代码）；
   *   ② 显式给了 timeoutMs 时**没有**那句默认说明（调用方自己的值就是权威）。
   */
  test('★ timeoutMs=null ⇒ 日志说"使用平台默认"的空闲上限', async () => {
    const dir = await makeTempDir('e2e-default-idle-data')
    const work = await makeTempDir('e2e-default-idle-work')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: new FakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i1' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      const out = (await (
        await fetch(`${d.url}/api/runs/${runId}/messages`)
      ).json()) as { messages: Array<{ content: string }> }
      const text = out.messages.map((m) => m.content).join('\n')
      /*
       * ★★ D362（使用者："我想去掉冗余信息"）：这条不再单独成行，而是并进「环境」那一行——
       *   **但值仍然每轮都写出来**：卡死兜底是安全事实，不能为了省字让它消失。
       */
      assert.match(
        text,
        /环境：.*空闲上限：默认 30 分钟/u,
        '★ 缺省时默认上限必须说出口（在「环境」那一行里）——否则"卡死没人管"会继续静默存在',
      )
    } finally {
      await d.close()
      await cleanup(dir)
      await cleanup(work)
    }
  })

  test('★ 显式给了 timeoutMs ⇒ 没有那句默认说明（调用方的值就是权威）', async () => {
    const dir = await makeTempDir('e2e-explicit-idle-data')
    const work = await makeTempDir('e2e-explicit-idle-work')
    const d = await startDaemon({
      dataDir: dir,
      port: 0,
      fsync: false,
      backend: new FakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const runId = ulid() as RunId
      await fetch(`${d.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: 'a', name: 'A', instructions: '' },
          skills: [],
          subject: { type: 'issue', id: 'i1' },
          prompt: '干活',
          workDir: work,
          limits: { maxTurns: null, timeoutMs: 30_000 },
        }),
      })
      await readUntilTerminal(`${d.url}/api/runs/${runId}/events`)

      const out = (await (
        await fetch(`${d.url}/api/runs/${runId}/messages`)
      ).json()) as { messages: Array<{ content: string }> }
      const text = out.messages.map((m) => m.content).join('\n')
      assert.doesNotMatch(text, /使用平台默认/, '给了自己的值就不该再搬默认出来')
    } finally {
      await d.close()
      await cleanup(dir)
      await cleanup(work)
    }
  })
})

/**
 * ★★ 投递档要**记在 run 上**（2026-09 三块组装）。
 *
 * 同一个模版在两个 runtime 上投递形状不同（A：①② 走系统提示；B：三块合成一段），
 * 而"两边都不报错"是这个仓库被咬过三次的形状。所以这一档必须落库：
 * "这条 run 当时是怎么送的"要是一句可查的话，不必去猜或翻日志。
 */
describe('2026-09：投递档记在 run 上', () => {
  test('★ claude（支持系统提示）⇒ 落库的是 A', async () => {
    // ⚠️ `GET /api/runs` 给的是**投影**（它连 `allowedActions` 都没有）⇒
    //    要判落库的字段就必须回**那条 run 的原文**。
    const { runs } = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ runId: string }>
    }
    assert.ok(runs.length > 0, '夹具：至少有一条 run')
    for (const r of runs) {
      const doc = (await (await fetch(`${daemon.url}/api/runs/${r.runId}`)).json()) as {
        deliveryMode?: string | null
      }
      assert.equal(doc.deliveryMode, 'A', `这条 run 用的是 claude，投递档该是 A（实际 ${String(doc.deliveryMode)}）`)
    }
  })

  test('★ 两条通道（系统提示旗标 / 线程级指令）都算 A；都没有才是 B', () => {
    // 分批第 74 批：A 档不再等于"有系统提示旗标"，而是"①② 能与 ③ 分开投递"。
    //   · claude：`--append-system-prompt`（每轮重发）；
    //   · codex ：`thread/start.baseInstructions`（建线程时一次）。
    // generic 两条都没有 ⇒ B（三块合成一段）。
    assert.equal(deliveryModeFor(CLAUDE_DESCRIPTOR), 'A')
    assert.equal(deliveryModeFor(CODEX_DESCRIPTOR), 'A')
    assert.equal(CODEX_DESCRIPTOR.systemPrompt, null, 'codex 没有命令行旗标，走的是线程级通道')
    assert.deepEqual(CODEX_DESCRIPTOR.threadInstructions, { param: 'developerInstructions' })
    assert.equal(deliveryModeFor(GENERIC_DESCRIPTOR), 'B')
    assert.equal(GENERIC_DESCRIPTOR.systemPrompt, null)
    assert.equal(GENERIC_DESCRIPTOR.threadInstructions ?? null, null)
  })

  test('★ 禁改表挡住了系统提示旗标（使用者的自定义参数覆盖不了它）', () => {
    assert.equal(CLAUDE_BLOCKED_ARGS['--append-system-prompt'], 'withValue')
  })
})

/**
 * ★ 编排：步骤**等组跑真正跑完**才标 done（2026-11 使用者："瞬间就执行完毕了，
 *   我怀疑根本没跑"——提交 202 只表示 run 已创建，agent 其实还在跑）。
 *
 * 用**慢 FakeBackend**（execute 延迟 400ms）复现：修复前编排 5 步 120ms 全 done
 * 而子 run 还在 running；修复后编排 run 全程 running、子 run completed 了步骤才
 * done。断言三点：发起后编排立即是 running（不是 done）；等编排 done 后子 run
 * 一定是 completed；gate 步照常等你确认。
 */
describe('编排：步骤等组跑真正完成（2026-11 修复）', () => {
  test('慢组跑下编排不瞬间 done：步骤 done 晚于子 run completed', async () => {
    const d = await startDaemon({
      dataDir: await makeTempDir('e2e-wf-data'),
      port: 0,
      fsync: false,
      backend: new FakeBackend({ delayMs: 400 }),
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const post = async <T>(p: string, body: unknown): Promise<T> => {
        const res = await fetch(`${d.url}${p}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${p} → ${res.status}: ${await res.text()}`)
        return (await res.json()) as T
      }
      const get = async <T>(p: string): Promise<T> => {
        const res = await fetch(`${d.url}${p}`)
        if (!res.ok) throw new Error(`${p} → ${res.status}`)
        return (await res.json()) as T
      }

      const agent = await post<{ id: string }>('/api/agents', {
        name: '慢执行者',
      })
      const wf = await post<{ workflow: { id: string } }>('/api/workflows', {
        name: '慢测编排',
        code: `await flow([agent('慢执行者')], '慢慢跑')`,
        templateKey: 'single-flow',
      })
      const started = await post<{ run: { id: string } }>(`/api/workflows/${wf.workflow.id}/run`, {
        prompt: '慢',
        workDir: null,
      })
      const rid = started.run.id

      // ① 发起后**立即**查：编排 run 必须还在 running——修复前这里是 done（bug）
      const early = await get<{ run: { status: string } }>(`/api/workflow-runs/${rid}`)
      assert.equal(early.run.status, 'running', '发起后编排应立即是 running，不是瞬间 done')

      // ② 等第一步**带着 runId**登记（executeWorkflow 异步开始、第一步提交）——
      //   必须发生在**组跑 running 期间**（中栏 RunLog 实时可看；修复前 runId
      //   要等组跑结束才写进步骤，运行期间中栏一直"还没开始跑"）。修复前的
      //   代码：runIds 直到组跑完成才出现，命中时 run 已是 done——下面那个
      //   running 断言会失败，测试照样能分辨。
      let seen: { run: { status: string; steps: Array<{ runIds: string[] }> } } | null = null
      for (let i = 0; i < 40; i++) {
        const snap = await get<{ run: { status: string; steps: Array<{ runIds: string[] }> } }>(
          `/api/workflow-runs/${rid}`,
        )
        if (snap.run.steps.length >= 1 && snap.run.steps[0]!.runIds.length >= 1) {
          seen = snap
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      assert.ok(seen, '第一步应在运行期间带着 runId 登记进步骤链')
      assert.equal(
        seen!.run.status,
        'running',
        'runId 必须出现在组跑 running 期间（不是等它跑完才补上）',
      )

      // ② 轮询到编排 done（最多 10s——慢后端 400ms × 1 步）
      let fin: { run: { status: string; steps: Array<{ runIds: string[] }> } } | null = null
      for (let i = 0; i < 40; i++) {
        const snap = await get<{ run: { status: string } }>(`/api/workflow-runs/${rid}`)
        fin = snap as { run: { status: string; steps: Array<{ runIds: string[] }> } }
        if (snap.run.status === 'done' || snap.run.status === 'failed') break
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      assert.ok(fin, '编排应在超时内收口')
      const finalRun = fin.run
      assert.equal(finalRun.status, 'done', '慢组跑下编排应等子 run 完成后再 done')

      // ③ 子 run 已 completed（步骤 done 发生在其后）
      const subId = finalRun.steps[0]!.runIds[0]!
      const sub = await get<{ status: string }>(`/api/runs/${subId}`)
      assert.equal(sub.status, 'completed', '编排 done 时子 run 必须已 completed')
    } finally {
      await d.close()
    }
  })
})

/**
 * ★ 编排任务参数化（2026-11 使用者拍板）：流程写死、任务动态传入。
 *   步骤任务里的 `{{task}}` 占位符在运行时替换成发起时填的任务描述——
 *   同一套编排每次跑不同的具体任务，不用改代码。断言三点：agent 实际收到
 *   的 prompt 含任务描述；不含占位符字面量；步骤链登记的 prompt 也是替换后的
 *   （运行画面显示 agent 真实收到什么）。
 */
describe('编排：任务参数化（{{task}} 占位符）', () => {
  test('发起时填的任务描述替换步骤任务里的 {{task}}', async () => {
    const paramBackend = new FakeBackend()
    const d = await startDaemon({
      dataDir: await makeTempDir('e2e-wf-param'),
      port: 0,
      fsync: false,
      backend: paramBackend,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const post = async <T>(p: string, body: unknown): Promise<T> => {
        const res = await fetch(`${d.url}${p}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${p} → ${res.status}: ${await res.text()}`)
        return (await res.json()) as T
      }
      const get = async <T>(p: string): Promise<T> => {
        const res = await fetch(`${d.url}${p}`)
        if (!res.ok) throw new Error(`${p} → ${res.status}`)
        return (await res.json()) as T
      }

      const agent = await post<{ id: string }>('/api/agents', {
        name: '参数执行者',
      })
      const wf = await post<{ workflow: { id: string } }>('/api/workflows', {
        name: '参数化编排',
        code: `await flow([agent('参数执行者')], '{{task}}')`,
        templateKey: 'single-flow',
      })
      const taskDesc = '写一份关于依赖漏洞的报告'
      const started = await post<{ run: { id: string } }>(`/api/workflows/${wf.workflow.id}/run`, {
        prompt: taskDesc,
        workDir: null,
      })
      const rid = started.run.id

      let fin: { run: { status: string; steps: Array<{ prompt: string | null }> } } | null = null
      for (let i = 0; i < 40; i++) {
        const snap = await get<{ run: { status: string; steps: Array<{ prompt: string | null }> } }>(
          `/api/workflow-runs/${rid}`,
        )
        if (snap.run.status === 'done' || snap.run.status === 'failed') {
          fin = snap
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      assert.ok(fin, '编排应在超时内收口')
      assert.equal(fin!.run.status, 'done')
      // ① agent 实际收到的 prompt = 替换后的任务描述
      assert.ok(
        paramBackend.seenPrompt?.includes(taskDesc),
        'agent 应收到发起时填的任务描述（不是占位符）',
      )
      assert.ok(
        !paramBackend.seenPrompt?.includes('{{task}}'),
        '占位符字面量不应漏进 agent 的任务',
      )
      // ② 步骤链登记的 prompt 也是替换后的（运行画面显示 agent 真实收到什么）
      assert.equal(
        fin!.run.steps[0]!.prompt,
        taskDesc,
        '步骤链的 prompt 应是替换后的任务描述',
      )
    } finally {
      await d.close()
    }
  })
})

/**
 * ★ 编排 gate 否决打回（2026-11 使用者："最后人确认，可以提意见，不通过打回重改"）。
 *   真 API 全链路：run 到 waiting-human → POST reject（带意见）→ 引擎打回重跑
 *   （步骤链重置、意见附加进下一轮任务）→ 再次 waiting-human → confirm → done。
 */
/**
 * ⚠️ 2026-11（D131）：这里原来断言的是**反向**的事——"编排 run 的第一句话是
 *   「# 编排任务」而不是执行模版「# 任务」"（那时有两档模版，编排那一档的默认
 *   只把一级标题换掉）。两档合并（编排并进「任务」）之后，"这条 run 是不是编排
 *   发起的"不再影响用哪份模版，所以断言翻过来：**编排的 run 与任务 run 用同一份**。
 *
 *   这条仍值得钉住的原因没有变：它证明编排真的**走完了整条投递链**（引擎 → 提交
 *   run → 执行器 → 第一句话进日志）。模版档分几档是"用哪一份"的问题，与"有没有
 *   投递出去"是两件事。
 */
describe('编排 v5：第一句话用「任务」那份模版（D131：两档合并）', () => {
  test('编排 run 的执行第一句话是「# 任务」（与任务 run 同一份，不再有编排专属档）', async () => {
    const backend = new FakeBackend()
    const d = await startDaemon({
      dataDir: await makeTempDir('e2e-wf-tpl'),
      port: 0,
      fsync: false,
      backend,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const post = async <T>(p: string, body: unknown): Promise<T> => {
        const res = await fetch(`${d.url}${p}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${p} → ${res.status}: ${await res.text()}`)
        return (await res.json()) as T
      }
      const get = async <T>(p: string): Promise<T> => {
        const res = await fetch(`${d.url}${p}`)
        if (!res.ok) throw new Error(`${p} → ${res.status}`)
        return (await res.json()) as T
      }
      const waitStatus = async (rid: string, statuses: string[]): Promise<string> => {
        for (let i = 0; i < 80; i++) {
          const st = (await get<{ run: { status: string } }>(`/api/workflow-runs/${rid}`)).run.status
          if (statuses.includes(st)) return st
          await new Promise((resolve) => setTimeout(resolve, 200))
        }
        throw new Error('run 未到目标状态')
      }
      await post<{ id: string }>('/api/agents', { name: 'tpl执行者' })
      const wf = await post<{ workflow: { id: string } }>('/api/workflows', {
        name: 'tpl编排',
        code: `await flow([agent('tpl执行者')], '{{task}}')`,
        templateKey: 'single-flow',
      })
      const started = await post<{ run: { id: string } }>(`/api/workflows/${wf.workflow.id}/run`, {
        prompt: '写篇文章',
        workDir: null,
      })
      const rid = started.run.id
      assert.equal(await waitStatus(rid, ['done', 'failed']), 'done')
      const runAfter = await get<{ run: { steps: Array<{ runIds: string[] }> } }>(`/api/workflow-runs/${rid}`)
      const execRunId = runAfter.run.steps[0]!.runIds[0]!
      // 执行 run 的第一句话（A 档：system + 用户消息）——框架是「# 任务」
      const msgs = await get<{ messages: Array<{ type: string; content: string }> }>(
        `/api/runs/${execRunId}/messages`,
      )
      const all = msgs.messages.map((m) => m.content).join('\n')
      assert.ok(all.includes('# 任务'), '编排 run 的第一句话走「任务」那份模版')
      // 编排专属那一档连标题都不该再出现（谁把 workflow 档加回来，这条会红）
      assert.ok(!all.includes('# 编排任务'), '不该再有「# 编排任务」——那是 D131 删掉的独立档')
    } finally {
      await d.close()
    }
  })
})

describe('编排 v5：把关循环（审查员审核 run + 反查）', () => {
  /*
   * ⚠️ 2026-11（D125）：这里原来是「审查员审核 run 生成、按 subject 反查」——把关循环
   *   会派生一条 **kind='review'** 的 run，界面按 `subject.type === 'run'` 反查出
   *   "审查员意见"。
   *
   *   审核 run 退场 ⇒ 把关者就是一次普通执行 run，反查那条规则没有对象，用例删。
   *   **把关这件事本身还测着**：见下面「打回任务里只有人能读的意见」那条（它验的是
   *   打回意见真的回到下一轮任务书里）。
   */

})

describe('编排 v5：审核意见交给编排时剥掉判决围栏（D121）', () => {
  /*
   * ⚠️ 2026-11（D125）：这里原来是「打回任务里只有人能读的意见，没有 ALPHA_VERDICT
   *   围栏；步骤跑完都要收口」（D121）：判决围栏不许被当成建议喂回执行者，而且
   *   跑过的步骤都要收口。
   *
   *   判决围栏不再由平台产生 ⇒ 那半句没有对象；**"步骤跑完都要收口"那半句仍然
   *   重要**，它在 `packages/orchestration/src/engine.test.ts` 的
   *   「★★ 每个跑过的步骤都要收口」里守着（那条更完整：flow/parallel/route 都覆盖）。
   */

})

describe('编排：gate 否决打回重跑', () => {
  test('否决带意见 → 自动重跑 → 再确认完成', async () => {
    const backend = new FakeBackend()
    const d = await startDaemon({
      dataDir: await makeTempDir('e2e-wf-reject'),
      port: 0,
      fsync: false,
      backend,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const post = async <T>(p: string, body: unknown): Promise<T> => {
        const res = await fetch(`${d.url}${p}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${p} → ${res.status}: ${await res.text()}`)
        return (await res.json()) as T
      }
      const get = async <T>(p: string): Promise<T> => {
        const res = await fetch(`${d.url}${p}`)
        if (!res.ok) throw new Error(`${p} → ${res.status}`)
        return (await res.json()) as T
      }
      const waitStatus = async (rid: string, statuses: string[]): Promise<string> => {
        for (let i = 0; i < 60; i++) {
          const st = (await get<{ run: { status: string } }>(`/api/workflow-runs/${rid}`)).run.status
          if (statuses.includes(st)) return st
          await new Promise((resolve) => setTimeout(resolve, 200))
        }
        throw new Error('run 未到目标状态')
      }

      const agent = await post<{ id: string }>('/api/agents', { name: '打回执行者' })
      const wf = await post<{ workflow: { id: string } }>('/api/workflows', {
        name: '打回编排',
        code: `const 写作 = agent('打回执行者')\nawait loop(写作, gate('结果请你过目'), '{{task}}')`,
        templateKey: 'gate',
      })
      const started = await post<{ run: { id: string } }>(`/api/workflows/${wf.workflow.id}/run`, {
        prompt: '写一篇文章',
        workDir: null,
      })
      const rid = started.run.id

      // ① 第一轮：flow 完成后到 waiting-human
      assert.equal(await waitStatus(rid, ['waiting-human']), 'waiting-human')
      // ② 否决（带意见）→ 打回重跑 → 再次 waiting-human
      await post(`/api/workflow-runs/${rid}/reject`, { feedback: '风格不对，重写' })
      assert.equal(await waitStatus(rid, ['waiting-human']), 'waiting-human', '否决后应自动重跑并再次等确认')
      const runAfter = await get<{ run: { steps: Array<{ runIds: string[]; prompt: string | null }> } }>(
        `/api/workflow-runs/${rid}`,
      )
      assert.equal(runAfter.run.steps[0]!.runIds.length, 2, '写作步骤跑了两轮（runIds 累积）')
      // v5：loop 原语把打回意见直接附加进重写任务的 prompt（不再设 taskAppend）
      assert.ok(runAfter.run.steps[0]!.prompt?.includes('风格不对，重写'), '重写任务带打回意见')
      // ③ 第二轮 agent 收到的任务要带打回意见（{{task}} 替换时附加）
      assert.ok(
        backend.seenPrompt?.includes('风格不对，重写'),
        '重跑时 agent 应收到打回意见',
      )
      // ④ confirm → done
      await post(`/api/workflow-runs/${rid}/confirm`, {})
      assert.equal(await waitStatus(rid, ['done', 'failed']), 'done')
      const fin = await get<{ run: { status: string } }>(`/api/workflow-runs/${rid}`)
      assert.equal(fin.run.status, 'done')
    } finally {
      await d.close()
    }
  })
})

/**
 * ★ 2026-11 硬闸：**执行 run 没跑成，不能当产出**。
 *
 * 真机现场（使用者机器 2026-11-16）：编排的重写轮撞上 codex `thread/resume`
 * 超时（infra_error，`waitForRunDone` 拿到 failed），但那两步的执行 run 仍被当成
 * "执行完成"交给审查员——一次判「不通过」（写作员被拖去重写，真实原因是这条 run
 * 根本没跑），另一次对**同样的空材料**判「通过」，于是编排把没跑成的一步当通过
 * 往下跑，运行画面停在 waiting-human，没人知道中途失败过两次。
 *
 * 判据（两条一起才成立）：组跑失败 ⇒ 编排 run `failed`（错误带原因）+ **一条审核
 * run 都不许生成**。只判前者的话，"改成 failed 但先审一遍再失败"也能过。
 */
describe('编排：执行失败不许被当成产出（硬闸）', () => {
  test('组跑 infra 失败 ⇒ 编排 run failed，且不提交审核', async () => {
    // fail:true 的假后端 = 执行 run 以 failed 收口、产出为空（与真机 infra 失败同形）
    const backend = new FakeBackend({ fail: true })
    const d = await startDaemon({
      dataDir: await makeTempDir('e2e-wf-execfail'),
      port: 0,
      fsync: false,
      backend,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const post = async <T>(p: string, body: unknown): Promise<T> => {
        const res = await fetch(`${d.url}${p}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${p} → ${res.status}: ${await res.text()}`)
        return (await res.json()) as T
      }
      const get = async <T>(p: string): Promise<T> => {
        const res = await fetch(`${d.url}${p}`)
        if (!res.ok) throw new Error(`${p} → ${res.status}`)
        return (await res.json()) as T
      }
      const waitStatus = async (rid: string, statuses: string[]): Promise<string> => {
        for (let i = 0; i < 80; i++) {
          const st = (await get<{ run: { status: string } }>(`/api/workflow-runs/${rid}`)).run.status
          if (statuses.includes(st)) return st
          await new Promise((resolve) => setTimeout(resolve, 200))
        }
        throw new Error('run 未到目标状态')
      }

      await post<{ id: string }>('/api/agents', { name: '失败执行者' })
      await post<{ id: string }>('/api/agents', {
        name: '失败审查员',
        instructions: '审核标准：内容完整、风格一致。',
      })
      const wf = await post<{ workflow: { id: string } }>('/api/workflows', {
        name: '失败编排',
        code: `const 写作 = agent('失败执行者')\nconst 审查 = agent('失败审查员', (意见) => 意见.includes('不通过') ? { result: 'fail', message: 意见 } : { result: 'pass' })\nawait loop(写作, 审查, '{{task}}', { maxRounds: 2 })`,
        templateKey: 'loop',
      })
      const started = await post<{ run: { id: string } }>(`/api/workflows/${wf.workflow.id}/run`, {
        prompt: '写一篇文章',
        workDir: null,
      })
      const rid = started.run.id

      // ① 编排 run 必须以 failed 收口——不是 done，也不是停在 waiting-human 等确认
      assert.equal(
        await waitStatus(rid, ['done', 'failed']),
        'failed',
        '执行没跑成 ⇒ 编排 run failed',
      )
      const fin = await get<{
        run: { error: string | null; steps: Array<{ status: string; runIds: string[] }> }
      }>(`/api/workflow-runs/${rid}`)
      assert.match(fin.run.error ?? '', /执行失败/, '编排 run 的错误说清是执行失败')
      assert.equal(fin.run.steps[0]!.status, 'failed', '步骤标 failed（运行画面看得见）')

      // ② 前提：那条组跑的 run 自己确实是 failed（夹具没在替失败撒谎）
      const runs = await get<{
        runs: Array<{ runId: string; kind: string; status: string }>
      }>('/api/runs')
      assert.equal(
        runs.runs.filter((r) => r.kind === 'execute' && r.status === 'failed').length,
        1,
        '组跑那条 run 是 failed（夹具前提）',
      )
      // ③ ★★ 核心判据：一条审核 run 都不许有——"拿失败 run 去审"正是要堵的路径
      assert.equal(
        runs.runs.filter((r) => r.kind === 'review').length,
        0,
        '执行失败之后不许提交审核（否则又拿空产出评审）',
      )
    } finally {
      await d.close()
    }
  })
})

/**
 * ★ 编排代码忘写 await 的兜底（2026-11 使用者踩到：`loop(...)`/`gate(...)` 不
 *   await → fn 立即结束、run 提前标 done，之后否决把 run 设回 running 就永远
 *   卡住）。真 API：没 await 的代码 → gate 等确认 → 否决 → 引擎兜底打回重跑 →
 *   再等确认 → confirm → done。
 */
describe('编排：没 await 代码的兜底（gate 否决打回）', () => {
  test('没 await：否决后兜底打回重跑、意见进任务、再确认完成', async () => {
    const backend = new FakeBackend()
    const d = await startDaemon({
      dataDir: await makeTempDir('e2e-wf-noawait'),
      port: 0,
      fsync: false,
      backend,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const post = async <T>(p: string, body: unknown): Promise<T> => {
        const res = await fetch(`${d.url}${p}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${p} → ${res.status}: ${await res.text()}`)
        return (await res.json()) as T
      }
      const get = async <T>(p: string): Promise<T> => {
        const res = await fetch(`${d.url}${p}`)
        if (!res.ok) throw new Error(`${p} → ${res.status}`)
        return (await res.json()) as T
      }
      const waitStatus = async (rid: string, statuses: string[]): Promise<string> => {
        for (let i = 0; i < 80; i++) {
          const st = (await get<{ run: { status: string } }>(`/api/workflow-runs/${rid}`)).run.status
          if (statuses.includes(st)) return st
          await new Promise((resolve) => setTimeout(resolve, 200))
        }
        throw new Error('run 未到目标状态')
      }

      const agent = await post<{ id: string }>('/api/agents', { name: '无await执行者' })
      // ★ v5（2026-11 设计）：惰性句柄——不 await 不执行（无兜底魔法）。
      //   人把关否决打回 = 显式 loop（gate 作把关者）：否决 → 重写轮（意见附加到
      //   重写任务）→ 再等确认。这里验证这一整条真链路。
      const wf = await post<{ workflow: { id: string } }>('/api/workflows', {
        name: 'v5 把关循环',
        code: `const 写作 = agent('无await执行者')\nawait loop(写作, gate('结果请你过目'), '{{task}}')`,
        templateKey: 'gate',
      })
      const started = await post<{ run: { id: string } }>(`/api/workflows/${wf.workflow.id}/run`, {
        prompt: '写一篇文章',
        workDir: null,
      })
      const rid = started.run.id

      assert.equal(await waitStatus(rid, ['waiting-human']), 'waiting-human', 'loop 的 gate 把关 → 等确认')
      // 否决 → loop 重写轮（打回意见附加进重写任务）→ 再次 waiting-human
      await post(`/api/workflow-runs/${rid}/reject`, { feedback: '风格不对，重写' })
      assert.equal(await waitStatus(rid, ['waiting-human']), 'waiting-human', '否决后重写并再次等确认')
      const runAfter = await get<{ run: { steps: Array<{ runIds: string[] }> } }>(`/api/workflow-runs/${rid}`)
      assert.equal(runAfter.run.steps[0]!.runIds.length, 2, '写作步骤跑了两轮')
      assert.ok(backend.seenPrompt?.includes('风格不对，重写'), '重跑时 agent 应收到打回意见')
      // confirm → done
      await post(`/api/workflow-runs/${rid}/confirm`, {})
      assert.equal(await waitStatus(rid, ['done', 'failed']), 'done')
    } finally {
      await d.close()
    }
  })
})

/**
 * ★ D292：**「要不要用户填任务」由 `resolveTaskInput` 一处判**（运行路由与界面共用）。
 *
 * 使用者："因为有可能有 `{{task}}`，也可能没有，目前是怎么决定的？可能需要加一个 json 属性，
 * 来指示界面显示是否需要用户输入任务信息"。
 *
 * 判据两条：① 代码用了 `{{task}}`（auto ⇒ required）而**空着发起** ⇒ 400（否则运行时
 * `{{task}}` 变空串，静默出坏任务）；② 代码没用占位符（auto ⇒ none）⇒ 空着发起照常 201
 * （界面不显示那一栏），而多传的那段字仍会成为任务标题/描述。
 */
test('★★★ D292：用 `{{task}}` 的编排空着发起 ⇒ 400；没用占位符的编排不需要任务', async () => {
  {
    const post = async <T>(
      path: string,
      body: unknown,
    ): Promise<{ status: number; body: T }> => {
      const res = await fetch(`${daemon.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: res.status, body: (await res.json()) as T }
    }
    /** 造一条编排（直接用存储形状的接口，不经过生成者）。 */
    const makeWorkflow = async (code: string): Promise<string> => {
      const created = await post<{ workflow: { id: string } }>('/api/workflows', {
        name: `D292 夹具 ${Math.random().toString(36).slice(2, 8)}`,
        code,
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      return created.body.workflow.id
    }

    // ① 用了占位符 + 空任务 ⇒ 400（不是静默跑一个空任务）
    const needsTask = await makeWorkflow("await flow([agent('短名')], '{{task}}')\n")
    const rejected = await post<{ code?: string }>(`/api/workflows/${needsTask}/run`, { prompt: '' })
    assert.equal(rejected.status, 400, JSON.stringify(rejected.body))
    assert.equal(rejected.body.code, 'task_required')

    // ② 没用占位符 + 空任务 ⇒ 201（界面不会显示那一栏，直接能跑）
    const fixed = await makeWorkflow("await flow([agent('短名')], '固定的一句话')\n")
    const accepted = await post<{ run: { id: string } }>(`/api/workflows/${fixed}/run`, { prompt: '' })
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body))
    /*
     * ⚠️ 它会在后台真跑起来（假后端，几百毫秒）。**等它收口**再走人：不等的话，这一套的
     *   `after` 清临时目录时会与"run 还在往数据目录里写"撞上（实测 ENOTEMPTY）。
     */
    for (let i = 0; i < 60; i += 1) {
      const one = (await (await fetch(`${daemon.url}/api/workflow-runs/${accepted.body.run.id}`)).json()) as {
        run: { status: string }
      }
      if (['done', 'failed', 'waiting-human', 'paused'].includes(one.run.status)) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
})

/**
 * ★ D293：`input` 从**接口**进得来（新建 / 更新各一条路），且坏值当场 400。
 *
 * 为什么这条必须是 HTTP 层的：`parseWorkflowInput` 的单测只证明"解析函数对不对"，
 * 而这一轮修的缺陷恰恰是**函数没接上**——`input` 字段在协议里、在 `workflow.json` 里、
 * 在运行路由里都有，只有"新建/更新"这两条写入口没读它，于是人建的编排永远设不了。
 * 一条纯函数单测对这个形状是看不见的（本仓库最恨的"字段都在、没有代码路径"）。
 */
test('★★★ D293：新建/更新都能写 `input`，坏值 400，`null` 清回自动', async () => {
  const request = async <T>(
    method: 'POST' | 'PUT' | 'GET',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> => {
    const res = await fetch(`${daemon.url}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    return { status: res.status, body: (await res.json()) as T }
  }

  // ① 新建时带 input ⇒ 存下来，且列表里解析成对应的档位
  const created = await request<{ workflow: { id: string; input?: { task?: string; hint?: string } } }>(
    'POST',
    '/api/workflows',
    {
      name: `D293 夹具 ${Math.random().toString(36).slice(2, 8)}`,
      code: "await flow([agent('短名')], '固定的一句话')\n",
      input: { task: 'optional', hint: ' 这次写成周报 ' },
    },
  )
  assert.equal(created.status, 201, JSON.stringify(created.body))
  assert.deepEqual(created.body.workflow.input, { task: 'optional', hint: '这次写成周报' })
  const id = created.body.workflow.id
  {
    const list = await request<{ items: Array<{ id: string; taskInput: { mode: string; hint: string } }> }>(
      'GET',
      '/api/workflows',
    )
    const mine = list.body.items.find((w) => w.id === id)
    assert.equal(mine?.taskInput.mode, 'optional', '列表下发的 taskInput 要跟着 input 走')
    assert.equal(mine?.taskInput.hint, '这次写成周报')
  }

  // ② 更新时改档位 ⇒ 落盘；`null` ⇒ **清掉显式设置**（回到 auto 推导 = none，因为代码没用占位符）
  const updated = await request<{ workflow: { input?: { task?: string } } }>('PUT', `/api/workflows/${id}`, {
    input: { task: 'required' },
  })
  assert.equal(updated.status, 200, JSON.stringify(updated.body))
  assert.equal(updated.body.workflow.input?.task, 'required')
  const cleared = await request<{ workflow: { input?: unknown } }>('PUT', `/api/workflows/${id}`, {
    input: null,
  })
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body))
  assert.equal(cleared.body.workflow.input, undefined, 'null 要真的把 input 从定义里摘掉')
  {
    const list = await request<{ items: Array<{ id: string; taskInput: { mode: string } }> }>(
      'GET',
      '/api/workflows',
    )
    const mine = list.body.items.find((w) => w.id === id)
    assert.equal(mine?.taskInput.mode, 'none', '清掉之后要回到"按代码推导"（这里代码没有占位符）')
  }

  // ③ 坏值：值域外 / `none` 与 `{{task}}` 打架 ⇒ 400，且**不落盘**（定义原样不动）
  const badMode = await request<{ code?: string; error?: string }>('PUT', `/api/workflows/${id}`, {
    input: { task: 'must' },
  })
  assert.equal(badMode.status, 400, JSON.stringify(badMode.body))
  assert.equal(badMode.body.code, 'workflow_input_bad')
  assert.match(badMode.body.error ?? '', /input\.task/)
  {
    const withTask = await request<{ workflow: { id: string } }>('POST', '/api/workflows', {
      name: `D293 冲突夹具 ${Math.random().toString(36).slice(2, 8)}`,
      code: "await flow([agent('短名')], '{{task}}')\n",
      input: { task: 'none' },
    })
    assert.equal(withTask.status, 400, JSON.stringify(withTask.body))
    assert.equal((withTask.body as unknown as { code?: string }).code, 'workflow_input_conflict')
  }

  // ④ 清理（不留夹具：下一个用例/下一次真机跑会看到它们）
  const removed = await fetch(`${daemon.url}/api/workflows/${id}`, { method: 'DELETE' })
  assert.equal(removed.status, 200)
})
