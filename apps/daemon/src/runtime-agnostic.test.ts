import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import {
  ulid,
  type AuditRecord,
  type Issue,
  type RunId,
} from '@agentdeck/protocol'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * ★ 换一个 runtime：不许再有任何地方写死 claude
 *
 * ══════════════════════════════════════════════════════════════════
 * 这条用例是为一个真实提问写的
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者问：「如果我换 opencode，是否就会不正常？」
 *
 * 查下来：**数据驱动的部分是好的**（技能目录、上下文文件名、状态目录、prompt
 * 投递方式、受管旗标全都从描述表取）。但皮上有四处 claude 形状，而且**都不报错**：
 *
 *   1. 审计里的 `runtimeDescriptorKey` 写死 `'claude'`（外加 `cliVersion` 与
 *      `cliVersion` 恒为 `null`），argv 还是按描述表拼的**大概样子**；
 *   2. 技能投递能力表达不出"这个 CLI 没有技能发现机制"，只能填一个"它不读"的目录；
 *   3. 界面的 runtime 选项写死两项、"未验证"提示按 `=== 'generic'` 判；
 *   4. 文件清单的 `isManaged` 只认 `CLAUDE.md` / `.claude/**`。
 *
 * 前两条已经改了，这条用例是它们的守卫：**整个 daemon 跑在第二个 runtime 上**
 * （`runtimeKey: 'generic'`），然后断言没有任何一处还认为自己在跑 claude。
 *
 * ⚠️ 用第二个 runtime 跑之前，必须把播种出来的 agent 全部改成 generic：
 *    那些 agent 的 `runtimeKey` 是 `'claude'`，而注入的假后端只对**daemon 级
 *    runtime** 生效（见 `server.ts` 的 `resolveRuntime`）——不改的话，它们的 run
 *    会去找真的 `claude` 可执行文件。那既是 NFR-T-01 禁止的，也会让用例挂住。
 */

/** 扮演第二个 CLI：它**没有**技能发现机制（描述表就是这么声明的）。 */
class SecondRuntimeBackend implements AgentBackend {
  readonly key = 'generic'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = false

  /** 假后端照样要**如实上报命令行**——审计记的是这条，不是按描述表拼的。 */
  readonly argv = ['/usr/local/bin/agent-cli', '--non-interactive', '--output', 'ndjson']
  calls = 0

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'agent-cli', cliVersion: '9.9.9-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    this.calls += 1
    opts.onCommandLine?.({ argv: this.argv, sandboxDescription: '未启用沙箱（测试）' })

    /*
     * ⚠️ 2026-11（D125）：这里原来回的是一份**带判决围栏的审核结论**（那正是"第二个
     *   runtime 也能审"的证据）。审核 run 与判决一起退场 ⇒ 一律回执行产出。
     */
    const text = '我的答复：这件事做完了，改动在这个工作目录里。'

    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: text })
    queue.close()

    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: text,
        durationMs: 1,
        sessionId: 'second-runtime-session',
        usage: { inputTokens: 5, outputTokens: 3, costUsdMicros: 7, costSource: 'provider' },
        exitCode: 0,
      }),
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await fn()
    if (value !== null) return value
    if (Date.now() > deadline) throw new Error('等待超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('★ 第二个 runtime：审计、技能投递、日志都不许写死 claude', () => {
  let dataDir: string
  let workRoot: string
  let daemon: DaemonHandle
  let backend: SecondRuntimeBackend

  // 用函数声明而不是泛型箭头：本仓库开 `erasableSyntaxOnly`，而 node 的类型
  // 剥离对 `.ts` 里的泛型箭头写法挑食（`<T,>` 那种）。
  async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${daemon.url}${path}`, init)
    return (await res.json()) as T
  }

  before(async () => {
    dataDir = await makeTempDir('agnostic-data')
    workRoot = await makeTempDir('agnostic-work')
    backend = new SecondRuntimeBackend()
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend,
      // ★ daemon 级 runtime 就是第二个：注入的假后端因此对它生效
      runtimeKey: 'generic',
      workRoot,
      onWarn: () => {},
      onInfo: () => {},
    })

    // 播种出来的 agent 是 claude 的，全部改成第二个 runtime
    // ★ 分批第 190 批（内置 agent 只读）：跳过内置的那几条（它们跟随全局默认，不该也不能被改）
    const { agents } = await api<{
      agents: Array<{ id: string; runtimeKey: string; builtin?: boolean; owner?: string }>
    }>('/api/agents')
    for (const a of agents) {
      if (a.runtimeKey === 'generic' || a.owner === 'platform') continue
      const res = await fetch(`${daemon.url}/api/agents/${a.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runtimeKey: 'generic' }),
      })
      assert.equal(res.status, 200, `把 agent ${a.id} 改成 generic 失败`)
    }
  })

  after(async () => {
    await daemon.close()
    await cleanup(dataDir)
    await cleanup(workRoot)
  })

  test('★ 审计记的是**它自己的** runtime、真版本、真命令行、真块哈希', async () => {
    /*
     * ⚠️ 2026-11（D125）：这条用例原来走**报告摄取**那条路（`POST /api/reports`
     *   会按"所有 role=reviewer 的 agent"起审核 run），拿那条审核 run 的审计当判据。
     *   报告摄取与审核 run 都退场了 ⇒ 改成自己提交一条**执行** run。
     *
     *   ★ 判据一个字没变：审计里记的 runtime 必须是**它真的用的那个**，版本来自
     *     探测，命令行是后端如实上报的那条。换成哪条 run 都一样——这正是这条用例的
     *     价值：它证明"审计不写死 claude"，而不是"审核 run 特别地不写死"。
     */
    /*
     * ⚠️ 2026-11（D125）：审计现在由**执行收口**落（`executor.ts` 的 `#appendAudit`，
     *   在审核 run 退场时从"审核收口"搬过来的——否则审计链整根消失）。
     *   所以这里只要提交一条执行 run，等它跑完，就能读到它自己的审计。
     */
    const agents = (await api<{ agents: Array<{ id: string; builtin?: boolean }> }>('/api/agents'))
      .agents
    const executor = agents.find((a) => a.builtin !== true)
    assert.ok(executor, '播种的执行者要在')

    const issue = await api<Issue>('/api/issues', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '审计 runtime 用例' }),
    })

    const dir = await makeTempDir('agnostic-audit')
    const runId = ulid() as RunId
    const res = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: executor.id, name: 'generic 执行者（审计用）', instructions: '' },
        subject: { type: 'issue', id: issue.id },
        prompt: '随便做点什么',
        workDir: dir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })
    assert.equal(res.status, 202, `应当受理，实得 ${res.status}`)

    // 等这条执行 run 跑完——审计挂在它身上
    await waitFor(async () => {
      const { runs } = await api<{ runs: Array<{ runId: string; status: string }> }>('/api/runs')
      const r = runs.find((x) => x.runId === runId)
      return r && r.status === 'completed' ? true : null
    })

    const { audits } = await api<{ audits: AuditRecord[] }>(`/api/runs/${runId}/audits`)
    assert.equal(audits.length, 1)
    const audit = audits[0]!

    // ① runtime 描述表的键：**这一条以前恒为 'claude'**
    assert.equal(
      audit.runtimeDescriptorKey,
      'generic',
      '★ 审计必须记它真的用的那个 runtime —— 写死的「claude」会让审计在事后说谎',
    )
    // ② CLI 版本来自探测（假后端声明 9.9.9-fake），不是恒 null
    assert.equal(audit.cliVersion, '9.9.9-fake', '★ 版本要来自探测，不是写死的 null')
    // ③ 命令行来自后端**如实上报**的那条（含沙箱状态），不是按描述表拼的大概样子
    assert.deepEqual(
      audit.argvRedacted,
      backend.argv,
      '★ 审计记的必须是实际执行的那条命令行',
    )
    // ④ 输入哈希是真算出来的（受管块删掉之后，输入只剩一处，哈希也只剩一个）
    assert.match(
      String(audit.promptHash),
      /^[0-9a-f]{64}$/,
      '★ 输入哈希要么是真算的，要么是 null；以前 `contextBlockHash` 恒为 null 等于"我们没记"',
    )
  })

  test('★ 声明"没有技能发现机制"⇒ 一个文件都不写，并在日志里明说', async () => {
    const dir = await makeTempDir('agnostic-run')
    try {
      // ⚠️ 夹具自己装一条 skill：D38 之后首启**不再播种** skill（技能库是空的），
      //    而这条用例要测的正是"挂了 skill 但那个 runtime 没有技能发现机制"。
      const installed = await api<{ installed: Array<{ id: string; name: string }> }>('/api/skills', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          skills: [{ name: 'agnostic-skill', body: '# 夹具', source: 'local' }],
        }),
      })
      const skill = installed.installed[0]
      assert.ok(skill, '夹具 skill 要装得上')

      // 不指向审核者的执行者：这条用例只要一个写入者
      const agent = await api<{ id: string }>('/api/agents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '第二个 runtime 的执行者',
          runtimeKey: 'generic',
          skillIds: [skill.id],
        }),
      })

      const issue = await api<Issue>('/api/issues', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '技能投递能力用例' }),
      })

      const runId = ulid() as RunId
      const res = await fetch(`${daemon.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: agent.id, name: '第二个 runtime 的执行者', instructions: '' },
          // ★ 不传 skills：让 daemon 按 agent 的配置解析（挂了一个 skill）
          subject: { type: 'issue', id: issue.id },
          prompt: '随便做点什么',
          workDir: dir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      assert.equal(res.status, 202)

      await waitFor(async () => {
        const { runs } = await api<{ runs: Array<{ runId: string; status: string }> }>('/api/runs')
        const r = runs.find((x) => x.runId === runId)
        return r && r.status === 'completed' ? r : null
      })

      // ① 一个技能文件都没写（描述表说这个 CLI 没有这个机制）
      assert.deepEqual(
        await readdir(join(dir, '.agent')).catch(() => [] as string[]),
        [],
        '★ 声明"没有技能发现机制"时不许往工作目录里写技能文件',
      )
      // ② 而且必须**说出来**：挂了技能却注入不了，是要让人知道的事
      const { messages } = await api<{ messages: Array<{ content: string }> }>(
        `/api/runs/${runId}/messages?since=-1`,
      )
      const text = messages.map((m) => m.content ?? '').join('\n')
      assert.match(text, /没有技能发现机制/, '★ 不写文件这件事必须在 run 日志里说清')
      assert.match(text, /挂了 1 个 skill/, '要说清"不是没挂，而是这个 runtime 送不进去"')
      assert.match(text, new RegExp(skill.name), '并点名是哪个 skill')
    } finally {
      await cleanup(dir)
    }
  })
})

/**
 * ★ service 形状的 runtime：整条 daemon 跑在 codex 上
 *
 * generic 那组用例证明"换一个 **CLI**（cli 形状）不写死 claude"；这组证明
 * **换一种 runtime 形状**（service：常驻服务 + JSON-RPC）也不写死——codex
 * 没有 run 级 argv、没有受管旗标，差异全在描述表（`kind:'service'`）里。
 * 假后端 `CodexServiceBackend` 只声明 `protocol: 'jsonrpc'`：执行 / 审计 /
 * 技能注入路径不该关心这些（FR-CLI-47：差异在表里，不在调用点）。
 *
 * ⚠️ 与 generic 那组同样的规矩：播种出来的 agent 都是 claude 的，必须全部
 *    改成 codex——注入的假后端只对 daemon 级 runtime 生效，不改的话它们的
 *    run 会去找真的 `codex` 可执行文件（NFR-T-01 禁止 + 用例挂住）。
 */
class CodexServiceBackend implements AgentBackend {
  readonly key = 'codex'
  readonly protocol = 'jsonrpc' as const
  readonly rejectDetectable = false

  /** 假后端照样要**如实上报命令行**——service 形状下它就是 app-server 启动行。 */
  readonly argv = ['/usr/local/bin/codex', 'app-server', '--stdio']
  calls = 0
  /**
   * execute 那一刻工作目录 `.codex/skills/` 里的目录名。
   *
   * ★ 注入发生在 execute **之前**、run 结束后的清理在 execute **之后**——
   *    run 完成后再去看文件系统，技能已经按设计被收掉了（"工作目录只留
   *    agent 的产出"）。所以"文件确实写到了描述表声明的目录"只能由假后端
   *    在 execute 时当场快照来证明。
   */
  skillsDirsAtExecute: string[] = []
  /** 这一次技能实际写到的目录（受管 home 或工作目录）——判据用它而不是写死路径。 */
  skillsTargetAtExecute = ''
  /** D530：execute 那一刻受管 `agents/` 目录里的文件名（subagent 定义快照）。 */
  subagentsAtExecute: string[] = []
  /** 这一次 subagent 定义实际写到的目录（受管 home 或工作目录）。 */
  subagentsTargetAtExecute = ''

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'codex', cliVersion: '0.0.0-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    this.calls += 1
    opts.onCommandLine?.({ argv: this.argv, sandboxDescription: '未启用沙箱（测试）' })
    // ★ 分批第 75 批：技能落点不再恒是工作目录——隔离生效时它写在
    //   `<CODEX_HOME>/skills`（实测 codex 把它当技能根）。所以快照要看**这一次
    //   真的把 CODEX_HOME 指到哪**：有它就照它找，没有（隔离退回）才看工作目录。
    const codexHome = opts.env?.['CODEX_HOME']
    this.skillsTargetAtExecute =
      codexHome === undefined ? join(opts.workDir, '.codex', 'skills') : join(codexHome, 'skills')
    this.skillsDirsAtExecute = await readdir(this.skillsTargetAtExecute).catch(() => [] as string[])
    // ★ D530：subagent 定义同款快照——codex 的 `<CODEX_HOME>/agents`（隔离退回时
    //   是工作目录的 `.codex/agents`）。注入与清理都在 execute 前后，只能当场快照。
    this.subagentsTargetAtExecute =
      codexHome === undefined ? join(opts.workDir, '.codex', 'agents') : join(codexHome, 'agents')
    this.subagentsAtExecute = await readdir(this.subagentsTargetAtExecute).catch(() => [] as string[])

    /*
     * ⚠️ 2026-11（D125）：这里原来回的是一份**带判决围栏的审核结论**。审核 run 与
     *   判决一起退场 ⇒ 一律回执行产出。
     */
    const text = '我的答复：这件事做完了，改动在这个工作目录里。'

    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: text })
    queue.close()

    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: text,
        durationMs: 1,
        // service 形状的会话凭据 = thread id（描述表 sessionState:'stateful'）
        sessionId: 'codex-thread-fake',
        usage: { inputTokens: 5, outputTokens: 3, costUsdMicros: 7, costSource: 'estimated' },
        exitCode: 0,
      }),
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

describe('★ 第三个 runtime（service 形状）：整条 daemon 跑在 codex 上', () => {
  let dataDir: string
  let workRoot: string
  let daemon: DaemonHandle
  let backend: CodexServiceBackend

  /** D530：装包用的假 git 检出——造一个带 subagent 定义的智能体包（不联网）。 */
  const SUBAGENT_PACKAGE = {
    'agent.json': '{"name":"带子代理的写手"}',
    'instructions.md': '你是写手。',
    'agents/pr_explorer.toml': 'name = "pr_explorer"\ndescription = "Read-only explorer"\n',
    'agents/reviewer.md': '---\nname: reviewer\n---\n',
  }

  function fakeGitCheckout(
    files: Record<string, string>,
    dir: string,
  ): (args: readonly string[]) => Promise<void> {
    let tmp: string | null = null
    const exec = async (args: readonly string[]): Promise<void> => {
      if (args.includes('clone')) {
        tmp = args[args.length - 1]!
        return
      }
      if (tmp === null) return
      const isSet = args.includes('sparse-checkout')
      const targetDir = isSet ? args[args.length - 1]! : ''
      if (targetDir !== dir) return
      const base = join(tmp, targetDir)
      await mkdir(base, { recursive: true })
      for (const [rel, text] of Object.entries(files)) {
        const full = join(base, rel)
        await mkdir(join(full, '..'), { recursive: true })
        await writeFile(full, text)
      }
    }
    return exec
  }

  async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${daemon.url}${path}`, init)
    return (await res.json()) as T
  }

  before(async () => {
    dataDir = await makeTempDir('service-data')
    workRoot = await makeTempDir('service-work')
    backend = new CodexServiceBackend()
    /**
     * ⚠️ 分批第 75 批补的：这里原来**没有**给 codex 配置源 ⇒ 隔离会去复制使用者真实的
     * `~/.codex`（NFR-T-01 明令测试不许读真实配置）。以前它只是"多读了一份文件"、
     * 看不出来；现在技能落点跟着受管 home 走，这个洞就变成了断言依赖。
     * 所以给一份临时的假源：auth.json + config.toml 由测试自己写。
     */
    const codexSource = await makeTempDir('service-codex-source')
    await writeFile(join(codexSource, 'auth.json'), '{"OPENAI_API_KEY":"sk-fake"}\n', 'utf8')
    await writeFile(join(codexSource, 'config.toml'), 'model = "fake"\n', 'utf8')
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend,
      // ★ daemon 级 runtime 就是 codex：注入的假后端因此对它生效
      runtimeKey: 'codex',
      workRoot,
      codexConfigDir: join(dataDir, 'codex-config'),
      codexConfigSource: codexSource,
      // ★ D530：装包测试要用（包里带 agents/*.toml）——造一份假检出，不联网
      gitExec: fakeGitCheckout(SUBAGENT_PACKAGE, 'agents/writer'),
      onWarn: () => {},
      onInfo: () => {},
    })

    // 播种出来的 agent 是 claude 的，全部改成 codex
    // ★ 分批第 190 批（内置 agent 只读）：**跳过内置的那几条**——它们的 runtime 跟踪全局默认
    //   （`runtimeKey: 'default'`），而"跟随全局默认"本来就等于"用这条 daemon 侦测到的那个"，
    //   所以这里不需要、也不允许改它们。真正要验的是"普通 agent 换成 codex 之后整条跑得通"。
    const { agents } = await api<{
      agents: Array<{ id: string; runtimeKey: string; builtin?: boolean; owner?: string }>
    }>('/api/agents')
    for (const a of agents) {
      if (a.runtimeKey === 'codex' || a.owner === 'platform') continue
      const res = await fetch(`${daemon.url}/api/agents/${a.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runtimeKey: 'codex' }),
      })
      assert.equal(res.status, 200, `把 agent ${a.id} 改成 codex 失败`)
    }
  })

  after(async () => {
    await daemon.close()
    await cleanup(dataDir)
    await cleanup(workRoot)
  })

  test('★ 审计记的是 codex 自己的 runtime、真版本、真命令行（service 形状也没有例外）', async () => {
    /*
     * ⚠️ 2026-11（D125）：与 generic 那条同样改造——审计现在由**执行收口**落
     *   （`executor.ts` 的 `#appendAudit`），所以只要一条执行 run 就够。
     */
    const agents = (await api<{ agents: Array<{ id: string; builtin?: boolean }> }>('/api/agents'))
      .agents
    const executor = agents.find((a) => a.builtin !== true)
    assert.ok(executor, '播种的执行者要在')

    const issue = await api<Issue>('/api/issues', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '审计 runtime 用例（service）' }),
    })

    const dir = await makeTempDir('service-audit')
    const runId = ulid() as RunId
    const res = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId,
        kind: 'execute',
        agentRef: { id: executor.id, name: 'codex 执行者（审计用）', instructions: '' },
        subject: { type: 'issue', id: issue.id },
        prompt: '随便做点什么',
        workDir: dir,
        limits: { maxTurns: null, timeoutMs: null },
      }),
    })
    assert.equal(res.status, 202, `应当受理，实得 ${res.status}`)

    await waitFor(async () => {
      const { runs } = await api<{ runs: Array<{ runId: string; status: string }> }>('/api/runs')
      const r = runs.find((x) => x.runId === runId)
      return r && r.status === 'completed' ? true : null
    })

    const { audits } = await api<{ audits: AuditRecord[] }>(`/api/runs/${runId}/audits`)
    assert.equal(audits.length, 1)
    const audit = audits[0]!

    assert.equal(
      audit.runtimeDescriptorKey,
      'codex',
      '★ 审计必须记它真的用的那个 runtime——service 形状也没有例外',
    )
    assert.equal(audit.cliVersion, '0.0.0-fake', '★ 版本要来自探测，不是写死的 null')
    assert.deepEqual(
      audit.argvRedacted,
      backend.argv,
      '★ 审计记的必须是实际执行的那条命令行（service 形状 = app-server 启动行）',
    )
    assert.match(
      String(audit.promptHash),
      /^[0-9a-f]{64}$/,
      '★ 输入哈希要么是真算的，要么是 null',
    )
  })

  test('★ 技能注入走描述表声明的目录：codex 是 .codex/skills，文件写下去 + 日志明说', async () => {
    const dir = await makeTempDir('service-run')
    try {
      const installed = await api<{ installed: Array<{ id: string; name: string }> }>('/api/skills', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          skills: [{ name: 'service-skill', body: '# 夹具', source: 'local' }],
        }),
      })
      const skill = installed.installed[0]
      assert.ok(skill, '夹具 skill 要装得上')

      const agent = await api<{ id: string }>('/api/agents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'codex 的执行者',
          runtimeKey: 'codex',
          skillIds: [skill.id],
        }),
      })

      const issue = await api<Issue>('/api/issues', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '技能注入（service 形状）' }),
      })

      const runId = ulid() as RunId
      const res = await fetch(`${daemon.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: agent.id, name: 'codex 的执行者', instructions: '' },
          subject: { type: 'issue', id: issue.id },
          prompt: '随便做点什么',
          workDir: dir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      assert.equal(res.status, 202)

      await waitFor(async () => {
        const { runs } = await api<{ runs: Array<{ runId: string; status: string }> }>('/api/runs')
        const r = runs.find((x) => x.runId === runId)
        return r && r.status === 'completed' ? r : null
      })

      // ① 注入发生在 execute 之前：假后端当场快照到了 `<CODEX_HOME>/skills/<name>/`
      assert.ok(
        backend.skillsDirsAtExecute.includes(skill.name),
        `★ execute 时技能目录里应该有 ${skill.name}（实际 ${backend.skillsTargetAtExecute}：` +
          `${backend.skillsDirsAtExecute.join('、')}）`,
      )
      // ★ 分批第 75 批：隔离生效时技能**不写工作目录**（这正是使用者要的那件事）
      assert.match(
        backend.skillsTargetAtExecute,
        // ★ D404：受管 home = `<root>/<工作目录哈希16>/<run 键>`，技能在它下面的 skills/
        /codex-config[\\/][0-9a-f]{16}[\\/][A-Za-z0-9_-]+[\\/]skills$/u,
        `★ 技能该写进受管 CODEX_HOME：${backend.skillsTargetAtExecute}`,
      )
      assert.deepEqual(
        await readdir(join(dir, '.codex', 'skills')).catch(() => [] as string[]),
        [],
        '★ 工作目录里不许出现平台写的 .codex/skills',
      )
      // ② 日志明说完整生命周期：注入到哪（CLI 自己会扫）、跑完收掉
      const { messages } = await api<{ messages: Array<{ content: string }> }>(
        `/api/runs/${runId}/messages?since=-1`,
      )
      const text = messages.map((m) => m.content ?? '').join('\n')
      assert.match(text, /已注入 1 个 skill/, '★ 写下去了就要在日志里说清楚')
      assert.match(
        text,
        /写入受管运行时目录的 skills\//,
        '★ 说清写进哪个目录（现在是受管 CODEX_HOME，不是写死的工作目录）',
      )
      assert.match(text, new RegExp(skill.name), '并点名是哪个 skill')
      /*
       * ★★ D362（使用者："我想去掉冗余信息"）：收尾那条**不再进运行日志**——注入那条
       *   已经把"这次用了什么"说清了，收尾只是确认打扫干净，回看时没有信息量。
       *   "确实收掉了"由下面那条**目录断言**保证（它才是能变红的那个）。
       */
      assert.doesNotMatch(text, /已移除本次注入的 skill/u, '收尾那条不再进日志')
      // ③ 收尾之后受管目录里那份也收干净了（"跑完即清"的设计，不是没写）
      assert.deepEqual(
        await readdir(backend.skillsTargetAtExecute).catch(() => [] as string[]),
        [],
        '★ 清理后技能目录应为空（收尾要照着**注入时那个落点**删，不能恒看工作目录）',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★ D530 subagent 定义注入：装包自带 → run 时按格式分流 → 日志明说 → 跑完收掉', async () => {
    const dir = await makeTempDir('service-subagent-run')
    try {
      // ① 装一个带 subagent 定义的智能体（包里 agents/pr_explorer.toml + reviewer.md）
      const install = await fetch(`${daemon.url}/api/agents/install`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
          name: '带子代理的写手',
        }),
      })
      assert.equal(install.status, 201, `装包应成功，实得 ${install.status}`)
      const installed = (await install.json()) as { agent: { id: string } }

      // ★ D530（编辑页警告的数据源）：列表里这个智能体带着定义文件名——界面拿它 +
      //   identity 里各 runtime 的 subagents 能力算冲突（见 AgentForm 的判定）。
      const { agents } = await api<{
        agents: Array<{ id: string; subagentFiles?: string[] }>
      }>('/api/agents')
      const listed = agents.find((a) => a.id === installed.agent.id)
      assert.deepEqual(
        listed?.subagentFiles?.sort(),
        ['pr_explorer.toml', 'reviewer.md'],
        '列表要给编辑页定义清单（缺了页面无法警告）',
      )

      // ② run（runtime 跟随全局默认 = codex）
      const issue = await api<Issue>('/api/issues', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'subagent 注入（service 形状）' }),
      })
      const runId = ulid() as RunId
      const res = await fetch(`${daemon.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: { id: installed.agent.id, name: '带子代理的写手', instructions: '' },
          subject: { type: 'issue', id: issue.id },
          prompt: '随便做点什么',
          workDir: dir,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
      assert.equal(res.status, 202)
      await waitFor(async () => {
        const { runs } = await api<{ runs: Array<{ runId: string; status: string }> }>('/api/runs')
        const r = runs.find((x) => x.runId === runId)
        return r && r.status === 'completed' ? r : null
      })

      // ③ 注入发生在 execute 之前：假后端当场快照到了 `<CODEX_HOME>/agents/`
      assert.match(
        backend.subagentsTargetAtExecute,
        /codex-config[\\/][0-9a-f]{16}[\\/][A-Za-z0-9_-]+[\\/]agents$/u,
        `★ subagent 定义该写进受管 CODEX_HOME：${backend.subagentsTargetAtExecute}`,
      )
      // .toml 是 codex 的格式 ⇒ 注入；.md 是 claude 的格式 ⇒ 跳过
      // （快照里还有我们自己的归属清单 `.agentdeck-managed.json`——它不算定义）
      assert.deepEqual(
        backend.subagentsAtExecute.filter((n) => !n.startsWith('.')),
        ['pr_explorer.toml'],
        '★ codex run 只收 .toml（.md 是 claude 的格式，不注入）',
      )
      assert.deepEqual(
        await readdir(join(dir, '.codex', 'agents')).catch(() => [] as string[]),
        [],
        '★ 工作目录里不许出现平台写的 .codex/agents',
      )
      // ④ 日志明说：注入到哪（受管目录，CLI 自己会扫）+ 格式不匹配的那个也说清
      const { messages } = await api<{ messages: Array<{ content: string }> }>(
        `/api/runs/${runId}/messages?since=-1`,
      )
      const text = messages.map((m) => m.content ?? '').join('\n')
      assert.match(text, /已注入 subagent 定义：pr_explorer\.toml/, '★ 写下去了就要点名')
      assert.match(
        text,
        /写入受管运行时目录的 agents\//,
        '★ 说清写进哪个目录（受管 CODEX_HOME 的 agents/，不是工作目录）',
      )
      assert.match(text, /格式不匹配.*reviewer\.md/, '★ .md 是 claude 的格式，要明说没注入')
      // ⑤ 收尾之后受管目录里那份也收干净了
      assert.deepEqual(
        await readdir(backend.subagentsTargetAtExecute).catch(() => [] as string[]),
        [],
        '★ 清理后 subagent 目录应为空（收尾要照着**注入时那个落点**删）',
      )
    } finally {
      await cleanup(dir)
    }
  })
})
