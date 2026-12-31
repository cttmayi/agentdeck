import {
  AsyncQueue,
  detectVersion,
  ServiceBackendBase,
  loadRuntimeDescriptor,
  probeCommand,
  cliStateDir,
  describeSpawnError,
  planSandbox,
  spawnProcessTree,
  type AgentBackend,
  type AgentMessage,
  type AgentResult,
  type AgentSession,
  type ExecOptions,
  type ProcessHandle,
  type RpcDeliveryNote,
  type RuntimeDescriptor,
} from '@agentdeck/agent-core'
import type { RuntimeProtocol } from '@agentdeck/protocol'
import { CODEX_SERVER_FACTS } from './codex-descriptor.ts'
import { JsonRpcServerError, JsonRpcTransport } from './jsonrpc-transport.ts'
import { classifyCodexFailure, CodexStreamParser, type CodexFailure } from './stream-parser.ts'

/**
 * Codex（app-server 形式）的适配器——**第一个 service 形状的 runtime**。
 *
 * 与前两个适配器的职责边界一致（拼启动、起进程、送 prompt、解析输出、报终态），
 * 但"run"的形状不同：不起一次性 CLI，而是起 `codex app-server`，走 JSON-RPC：
 *
 *   initialize 握手 → thread/start（或 thread/resume）→ turn/start（B 档 prompt
 *   作为 text input）→ 流式 item/* 通知 → turn/completed 终止 → 关进程。
 *
 * ⚠️ 协议形状已按真实 app-server（0.144.0-alpha.4，本机 local 模型端点）实测核对
 *    （见 `codex-descriptor.ts` 与 docs/runtime/codex-runtime-design.md §7）：握手、线程、
 *    turn、item 载荷、tokenUsage、中断、恢复拒绝（-32600）全部对上，证据等级
 *    升为 `verified`。工具类 item（commandExecution 等）本机模型未触发 shell，
 *    形状仍按源码/文档，属于残余未验证项。
 */

export interface CodexBackendOptions {
  descriptor: RuntimeDescriptor
  /** 覆盖可执行文件路径；不给则自动探测。测试用假 app-server 时走这条。 */
  executablePath?: string
  /** 不静默出口：丢弃 / 无法执行的东西（customArgs、maxTurns）从这里说。 */
  onWarn?: (message: string) => void
  /** 缓存探测结果。测试里关掉。 */
  useProbeCache?: boolean
  /** JSON-RPC 请求超时（缺省 60s；测试用小值，避免用例挂住）。 */
  rpcTimeoutMs?: number
  /** -32001 背压重试上限（缺省 3；测试可设 0）。 */
  rpcMaxRetries?: number
  /** 背压重试的起始延迟 ms（缺省 250；测试可设 0）。 */
  rpcRetryDelayMs?: number
}

/** interrupt 后等 `turn/completed(interrupted)` 到达的宽限时间。 */
const INTERRUPT_GRACE_MS = 2000

/**
 * ★ D414：同一份受管 home 下，「进程启动 → `initialize` 回话」这一段必须**串行**。
 *
 * 现场（真机 `01M8S29HNHNCVD2WGN1YF7E3NS` / `01M8S2P6EHACTXYMBTZFJ1GHSA`）：编排的
 * 第一段是「同一个调查员并行两支」，D412 之后两支共用一份受管 home（`CODEX_HOME`），
 * 而 codex 的 sqlite 状态库（`state_5` / `logs_2` / `thread_history_1` …）是它**自己**
 * 在这个目录里建的——**首次建库不能两个进程同时干**：谁先抢到谁活，另一个直接
 *
 *   Error: failed to initialize sqlite state runtime under <home>: …
 *
 * 然后退出。实测（真 codex 0.157.1，绕开 AgentDeck 直接起 app-server）：
 *   · 空 home + 两支同时起 ⇒ 8 轮里 5 轮有一支死；三支同时起 ⇒ 一次死两支；
 *   · 空 home + 把第二支的启动挪到第一支 `initialize` 回话之后 ⇒ 5/5 全绿；
 *   · 已建过库的 home + 两支同时起 ⇒ 8/8 全绿。
 * 所以毛病只在**首次建库那一下**，而且它发生在"进程启动到第一次 `initialize` 回复"
 * 之间（失败那支的 stderr 是启动后 250ms 出来的，不是我们发 RPC 的时候）——临界区
 * 因此是 `spawnProcessTree` 之前拿锁、`initialize` 回来立刻放，**不是**整个 run。
 *
 * 为什么锁在适配器里而不是 daemon 里：这是 codex 进程自己的毛病（claude 没有这个
 * 东西），平台不该知道；键也就是它自己的 `CODEX_HOME`。
 *
 * 覆盖范围：同一个 daemon 进程内的并发 run。受管 home 建在 daemon 的数据目录下，
 * 同一个 home 只可能被同一个 daemon 用，所以不需要跨进程锁。
 */
const initGates = new Map<string, Promise<unknown>>()

/**
 * 拿这一格 home 的"启动锁"：**等到轮到自己**，再交回一个"放行下一位"的函数。
 *
 * 与 `withInitGate` 是同一套排队，只是把 `await` 拆成两半——因为临界区中间夹着
 * `spawnProcessTree`（同步起进程）与后面的 `initialize`（另一次 await），
 * 用回调包不住。**调用方必须在所有出口调用交回来的函数**，否则这份 home 后面的
 * run 会一直排队。
 */
async function acquireInitGate(home: string): Promise<() => void> {
  const prev = initGates.get(home) ?? Promise.resolve()
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  initGates.set(
    home,
    prev.then(
      () => held,
      () => held,
    ),
  )
  return prev.then(
    () => release,
    () => release,
  )
}

/**
 * 这一格 home 的键：`CODEX_HOME` 的真实路径；没注入（关掉隔离）时所有人共用
 * `~/.codex`，同样要串行——不能因为"没有显式 home"就不加锁。
 */
function initGateKeyOf(env: Record<string, string> | undefined): string {
  const home = env?.['CODEX_HOME']
  return typeof home === 'string' && home !== '' ? home : '<default-codex-home>'
}

/** JSON-RPC 帧的防御性字段读取（载荷形状 [未验证]，拿不到就降级不抛）。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * ★ 分批第 46 批：从**真的写进 stdin 的那一行**里，把发出去的正文抠出来上报。
 *
 * 使用者原话：「还是需要把给 CLI 的内容打印出来，尽量在发送的位置直接打，保证真实性」。
 *
 * 为什么不能直接用 `opts.prompt`：那是"我们打算发的那份"。这一整条日志存在的意义，
 * 恰恰是要证明"它收到的 == 日志里写的"。所以这里坚持两步：
 *
 *   ① `JSON.stringify` 出**要写进 stdin 的那一行**（调用方先写，再把这一行交进来）；
 *   ② 只从**这一行**里 `JSON.parse` 出 `params.input[...].text` 上报。
 *
 * 抠不出来（帧形状变了、不是 `turn/start`、input 里有多段）就**不说**——
 * 宁可少一行，也不写一句没有字节支撑的话。
 *
 * ⚠️ 多段 input 时只报"段数"，不拼起来：拼起来就是我们在**造**一份没被发出去的内容。
 */
function reportSentTurnInput(
  frame: unknown,
  line: string,
  opts: { onRpcFrame?: (note: RpcDeliveryNote) => void },
): void {
  if (opts.onRpcFrame === undefined) return
  const method = (frame as { method?: unknown } | null)?.method
  if (method !== 'turn/start') return
  let parsed: { params?: { input?: unknown } }
  try {
    // ⚠️ 解析的是**写出去的那一行**，不是 `frame` 对象本身（后者只证明"想发什么"）
    parsed = JSON.parse(line) as { params?: { input?: unknown } }
  } catch {
    return
  }
  const input = parsed.params?.input
  if (!Array.isArray(input)) return
  const texts = input
    .map((item) => (item as { type?: unknown; text?: unknown } | null))
    .filter((item): item is { type: string; text: string } =>
      item !== null && item.type === 'text' && typeof item.text === 'string',
    )
    .map((item) => item.text)
  if (texts.length !== 1) {
    opts.onRpcFrame({
      direction: 'out',
      method: 'turn/start',
      // ★ D363：这条是"为什么没打正文"的说明，跟着 `→ turn/start` 那行走，不单独成行
      headline:
        `（input 有 ${String(input.length)} 段，只有 1 段时才把正文打出来；` +
        `整帧 ${String(Buffer.byteLength(line, 'utf8'))} 字节）`,
    })
    return
  }
  const text = texts[0] ?? ''
  opts.onRpcFrame({
    direction: 'out',
    method: 'turn/start',
    /*
     * ★★ D363（使用者："B 按你建议"）：这条 headline **不再进日志**——它原来和
     *   `→ turn/start（…）` 说的是同一件事（这一帧带了多少）。字节数并进
     *   "已写入 CLI stdin 的原文"那一行的标题里，信息不丢、行数少一条。
     */
    headline: '',
    quiet: true,
    sentText: text,
    sentBytes: Buffer.byteLength(line, 'utf8'),
  })
}

export class CodexBackend extends ServiceBackendBase {
  /**
   * ★ 已实测（0.144.0-alpha.4）：`thread/resume` 对不存在的线程（格式非法 /
   *    rollout 不存在 / 已归档）一律回 JSON-RPC error（code=-32600）。
   *   "恢复被拒"**可检测** ⇒ true（设计稿 §5.4 / §7 清单第 5 条，已核对）。
   *   被拒时后端回退新线程继续 + resumeRejected=true（FR-CLI-06 语义）。
   *
   * ⚠️ service 基类默认给 `false`（"这类运行时不靠恢复探测"），codex 是**例外**，
   *    所以在这里显式覆盖——差异写在子类里，不是基类里的 if。
   */
  override readonly rejectDetectable = true

  readonly #descriptor: RuntimeDescriptor
  readonly #options: CodexBackendOptions

  constructor(options: CodexBackendOptions) {
    super(options)
    // service 形状：`loadRuntimeDescriptor` 只要求 baseArgs（启动参数）非空，
    // cli-only 字段缺省即合法（见 `RuntimeDescriptor.kind`）。
    this.#descriptor = loadRuntimeDescriptor(options.descriptor)
    this.#options = options
  }

  /** 找不到可执行文件时怎么说（codex 的措辞：点了 evidence 等级与 `--executable`）。 */
  protected override missingExecutableMessage(): string {
    return (
      `找不到 ${this.#descriptor.command} 可执行文件。` +
      `本 runtime 已在 0.144.0-alpha.4 上实测（verified），` +
      `若你确认已安装，很可能是描述表里的命令名与该 CLI 实际的名字不一致，` +
      `或它不在 PATH 里（可用 --executable 指定路径）。`
    )
  }

  /** 证据等级（拼进"跑不了"的诊断）。 */
  protected override evidenceNote(): string {
    return '本 runtime 已在 0.144.0-alpha.4 上实测（verified）。'
  }

  /**
   * ★ codex 的差异点（分批第 66 批）：沙箱里除 CLI 状态目录外，还要放行
   *   `CODEX_HOME`（平台注入的受管配置目录）——codex 要往那里写线程 rollout / 日志，
   *   不放行时平台沙箱会把它的会话状态写挡掉。
   */
  protected override extraWritableDirs(opts: ExecOptions): string[] {
    return [
      ...super.extraWritableDirs(opts),
      ...(typeof opts.env?.['CODEX_HOME'] === 'string' ? [opts.env['CODEX_HOME']] : []),
    ]
  }



  async execute(opts: ExecOptions): Promise<AgentSession> {
    // ★ service 形状：没有 run 级 argv，不拼 buildArgv——baseArgs 就是启动参数。
    const launchArgs = [
      ...this.#descriptor.baseArgs,
      ...(typeof opts.env?.['CODEX_HOME'] === 'string' ? ['--enable', 'hooks'] : []),
    ]

    // ★ customArgs 对 service 没有语义（设计稿 §3.4）：收到就警告，不得静默。
    if (opts.customArgs && opts.customArgs.length > 0) {
      this.#options.onWarn?.(
        `runtime ${this.#descriptor.key} 是 service 形状，自定义 CLI 参数进不了任何地方：` +
          `${opts.customArgs.join(' ')}（已忽略——本 runtime 没有 run 级 argv）`,
      )
    }
    // ★ app-server 没有 turn 上限（设计稿 §2.8）：收到 maxTurns 就警告，不静默。
    if (opts.maxTurns !== null && opts.maxTurns !== undefined && opts.maxTurns > 0) {
      this.#options.onWarn?.(
        `runtime ${this.#descriptor.key}（app-server）没有 turn 上限概念，` +
          `maxTurns=${opts.maxTurns} 无法执行——超时由平台的 idle 看门狗兜底。`,
      )
    }

    const queue = new AsyncQueue<AgentMessage>()
    const parser = new CodexStreamParser({ onMessage: (m) => queue.push(m) })

    let stderrTail = ''
    let spawnError: unknown = null
    const startedAt = Date.now()

    /**
     * ★ 分批第 66 批：解析可执行文件 → "真能跑吗" → 沙箱规划，收进基类的 `prepareLaunch()`
     *   （与 generic 共用同一份 `isRunnableFile` / `describeMissingCommand`）。
     *   codex 的差异只有"沙箱里还要放行 CODEX_HOME"，由 `extraWritableDirs()` 覆盖表达。
     */
    const { executablePath, plan } = await this.prepareLaunch(opts, launchArgs)

    let handle: ProcessHandle | null = null
    const transport = new JsonRpcTransport(
      {
        onNotification: (method, params) => parser.handleNotification(method, params),
        onUnparsableLine: (line) => parser.handleUnparsable(line),
        // ★ 防御性审批响应（设计稿 §2.5）：approvalPolicy:'never' 下本不应出现；
        //   出现就 decline + 大声说明。不回应的后果是 turn 挂死——最糟的静默。
        onServerRequest: (id, method) => {
          this.#options.onWarn?.(
            `收到服务端请求「${method}」，但本 run 是无人值守策略` +
              `（approvalPolicy: ${CODEX_SERVER_FACTS.approvalPolicy}）——已拒绝。` +
              `请检查为什么 never 没生效（见设计稿 §7 清单第 2 条）。`,
          )
          transport.respond(id, { decision: 'decline' })
        },
        // exactOptionalPropertyTypes：显式 undefined 会把"没传"变成"传了 undefined"
        ...(this.#options.rpcMaxRetries !== undefined ? { maxRetries: this.#options.rpcMaxRetries } : {}),
        ...(this.#options.rpcRetryDelayMs !== undefined
          ? { retryDelayMs: this.#options.rpcRetryDelayMs }
          : {}),
      },
      /**
       * ★ 分批第 46 批：**在发送点**把正文报出去（使用者的要求：「尽量在发送的位置直接打，
       * 保证真实性」）。
       *
       * 45 批那一版是在 `rpc('turn/start', …)` 返回**之后**拿 `opts.prompt` 报的——
       * 内容是"我们打算发的那份"，不是"字节里实际写着的那份"。两者一般情况下相同，
       * 但"一般情况下相同"正是日志最不该依赖的东西：要证明的恰恰是"它收到的就是我看到的"。
       *
       * 所以改成：**先序列化、写进 stdin，再从写出去的那一行里把正文抠出来上报**。
       * 于是日志里的那段文字，与 CLI 在 stdin 上读到的字节是同一份（同一行 JSON 里的
       * `params.input[0].text`）——真实性由"读回来的那一行"保证，而不是由"我记得发的是它"。
       */
      (frame) => {
        const line = `${JSON.stringify(frame)}\n`
        handle?.writeStdin(line)
        reportSentTurnInput(frame, line, opts)
      },
    )

    // ★ D414：先排到这一格 home 的队首，再起进程——**首次建 sqlite 库不能并发**
    //   （见文件头 `initGates` 的说明）。临界区到此为止只到 `initialize` 回话，
    //   之后（thread/start、turn/start、整个 turn）两支照旧并行。
    const releaseInitGate = await acquireInitGate(initGateKeyOf(opts.env))
    let initGateReleased = false
    const releaseGateOnce = (): void => {
      if (initGateReleased) return
      initGateReleased = true
      releaseInitGate()
    }

    try {
      // 如实的**最终**命令行与**沙箱状态**（脱敏逻辑只能有一份，见 ExecOptions）
      opts.onCommandLine?.({
        argv: [plan.command, ...plan.args],
        sandboxDescription: plan.appliedDescription,
      })

      handle = spawnProcessTree({
        command: plan.command,
        args: plan.args,
        cwd: opts.workDir,
        env: { ...process.env, ...(opts.env ?? {}) },
        onStdoutLine: (line) => transport.push(line),
        onStderrLine: (line) => {
          stderrTail = `${stderrTail}\n${line}`.slice(-4000)
          opts.onStderrLine?.(line)
        },
        onActivity: opts.onActivity ?? (() => {}),
        taskSession: true,
        taskProtection: {
          ...(this.#options.onWarn
            ? { onWarning: (message) => this.#options.onWarn?.(message) }
            : {}),
        },
      })
      // 异步 `'error'` 事件（spawn 失败走 Node 常规路径）——捞回来给 #buildResult
      handle.process.once('error', (err: Error) => {
        spawnError = err
      })
      /**
       * ★ D414：进程没了 ⇒ 在途请求**立刻**失败，别等 60 秒超时。
       *
       * 与上面那条串行锁是同一件事的两半：真机上那支死掉时进程 250ms 就退了，
       * 而传输层只在超时才拒绝 ⇒ 白等满 60 秒，报「超时——服务端没有响应」，
       * 真原因（stderr 那句 `failed to initialize sqlite state runtime`）被埋掉。
       * 退出码与 stderr 尾巴在这里拼进错误消息，于是 run 日志、界面、交付员写下的
       * 未通过文件里都是真原因。
       *
       * 正常收尾时这里也会触发一次，但那时没有在途请求 ⇒ 空操作（不会误报）。
       */
      void handle.exited.then((exit) => {
        const lastStderrLine = stderrTail.trim().split('\n').filter(Boolean).at(-1) ?? ''
        transport.rejectAll(
          new Error(
            `codex 服务进程提前退出（exitCode=${String(exit.code ?? 'null')}）：` +
              `${lastStderrLine === '' ? 'stderr 一个字都没有' : lastStderrLine}`,
          ),
        )
      })
    } catch (err) {
      // 起进程这一步必须翻译成可读错误并抛出（= "run 根本没开始"，daemon 按
      // infra 错误处理）。与 generic 同一套理由（见 generic-backend 的注释）。
      releaseGateOnce()
      queue.close()
      throw new Error(describeSpawnError(err, this.#descriptor.command, executablePath))
    }

    /**
     * 建线程的参数（**唯一出处**：首建与"恢复被拒后重建"两处共用）。
     *
     * ★ 分批第 74 批：①② 挂在线程上（`thread/start.baseInstructions`），不是每轮塞进
     *   `turn/start` 的 input。
     *
     *   为什么（实测 0.157.1，用**暗号**判）：建线程时给 `baseInstructions`，问模型
     *   「暗号是什么」答得出；`thread/resume` 之后**不再发指令**再问，仍答得出（线程带
     *   着它）；对照组（不给指令）答 "UNKNOWN"。所以恢复过的轮次重发 ①② 是纯冗余
     *   ——原先 B 档每轮把三块合成一段塞进 input，聊天里 ①② 占了 96%（实测
     *   120 + 37 字符 vs ③ 的 7 字符）。
     *
     * ⚠️ 恢复**被拒**时走的是这条路的第二个调用点：新线程同样带上 ①②，所以
     *   "上下文没了"不等于"连身份都没了"。
     *
     * ⚠️ 传了系统提示而这个 runtime 没有线程级通道 ⇒ **抛错**，不静默丢
     *   （与 claude 那边 `--append-system-prompt` 缺失旗标时的处置一致：
     *   "规则与身份没送到，而两边都不报错"是这个仓库反复在防的形状）。
     */
    /** 这一轮要挂到线程上的指令（空串 / 未给 ⇒ null）。日志与参数共用这一处判据。 */
    const threadInstructionsOf = (opts: ExecOptions): string | null =>
      opts.systemPrompt !== undefined && opts.systemPrompt !== '' ? opts.systemPrompt : null
    /**
     * ★★ D542：**每线程的策略参数**（`thread/start` 与 `thread/resume` 共用这一份）。
     *
     * 为什么必须共用（这是踩出来的）：`thread/resume` 原来只发 `{ threadId }`，于是恢复的线程
     * **退回 `config.toml` 的默认值**——用户那份是 `sandbox_mode = "workspace-write"`，而
     * workspace-write 下 `.git` 只读 ⇒ `git add` / `commit` 直接
     * `Unable to create '.git/index.lock': Operation not permitted`，提交全废（实测：一个对话
     * 第 1 轮 `thread/start` 正常，第 2、3 轮恢复后就这样翻车）。
     * 同一个机制我们先前只修了一半（设计稿第 412 行记着"恢复的线程 approvalPolicy 会退回
     * on-request ⇒ turn/start 显式传 never"）——**sandbox 那一半漏了**。
     * 所以现在把"要带哪些策略字段"收成这一处：改一次 start 与 resume 同时变，不会再漂。
     *
     * ⚠️ `model` / `cwd` 也带上：resume 的 schema（0.157.1 实测 `generate-json-schema`）
     *   里 `ThreadResumeParams` 有 `cwd` / `model` / `approvalPolicy` / `sandbox` 等 18 个字段，
     *   `model` 的说明就是"Configuration overrides for the resumed thread"。原来那句
     *   "`thread/resume` 改不了 cwd（参数只有 threadId）"是错的，一并订正。
     */
    const threadPolicyParams = (opts: ExecOptions): Record<string, unknown> => ({
      model: opts.model ?? undefined,
      cwd: opts.workDir,
      approvalPolicy: CODEX_SERVER_FACTS.approvalPolicy,
      sandbox: CODEX_SERVER_FACTS.sandbox,
    })
    const threadStartParams = (opts: ExecOptions): Record<string, unknown> => {
      const instructions = threadInstructionsOf(opts)
      const param = this.#descriptor.threadInstructions?.param ?? null
      if (instructions !== null && param === null) {
        throw new Error(
          `runtime「${this.#descriptor.key}」没有线程级指令通道（描述表里 threadInstructions 是 null），` +
            `所以不能把 ①② 两块挂到线程上。调用方该退回 B 档（三块合成一段）。`,
        )
      }
      return {
        ...threadPolicyParams(opts),
        ...(instructions !== null && param !== null ? { [param]: instructions } : {}),
      }
    }
    /** 建线程那一行的日志尾巴：要说清指令有没有挂上去、多大。 */
    const threadStartNote = (opts: ExecOptions): string => {
      const n = opts.systemPrompt !== undefined ? opts.systemPrompt.length : 0
      return (
        `cwd=${opts.workDir}，model=${opts.model ?? '（CLI 默认）'}，` +
        `approvalPolicy=${CODEX_SERVER_FACTS.approvalPolicy}` +
        // ★ D368：参数名用**协议里的那个**（`baseInstructions` 是这一帧的字段名），
        //   而不是"线程级指令"这种描述——"函数 + 参数"读起来才对得上
        (n > 0 ? `，baseInstructions=${String(n)} 字符` : '，baseInstructions=无')
      )
    }

    // ── 对话阶段：握手 → 线程 → turn ─────────────────────────────
    // ★ 这里的失败**不是** "run 没开始"：server 已经起来了，只是对话失败。
    //   统一收成 failed run（agent_error），让结果流正常走完、审计有真相。
    const timeoutMs = this.#options.rpcTimeoutMs ?? 60_000
    let threadId: string | null = null
    let turnId: string | null = null
    // ★ CLI 报告的模型（thread/start 响应的 model）——不是请求值；拿不到就 null。
    let activeModel: string | null = null
    // ★ 恢复被拒的判定（FR-CLI-06）：null/未请求 ⇒ undefined；成功 ⇒ false；
    //   被拒回退新线程 ⇒ true。
    let resumeRejected: boolean | undefined

    /**
     * ★ 分批第 44 批：**service 形状的 runtime 必须把"发了什么"报进日志**。
     *
     * 使用者报过：「日志里有『命令行：/opt/homebrew/bin/codex app-server --stdio』，
     * 后面应该有发给它的命令，没有打印出来」。他说得对：cli 形状（claude / generic）
     * 的第一句话拼在 argv 里，所以"命令行"那一行顺带把内容也显示了；而 codex 的
     * 内容全在 JSON-RPC 帧里，走 stdin ⇒ 日志里一个字节都没有。
     *
     * 这里只报**摘要**（方法名 + 关键字段 + 耗时），`turn/start` 额外把 `input` 原文
     * 用 `sentText` 交出去——由调用方（executor）与"第一句话"逐字比对，于是
     * "日志里看到的"与"CLI 收到的"是同一件事。
     */
    const rpc = async <T>(
      method: string,
      params: unknown,
      headline: string,
      /**
       * ★★ D361：这一帧**挂上去的指令原文**（只有 `thread/start` 有）。
       *   与 `turn/start` 的 `sentText` 同一套用法：调用方拿它打原文 + 逐字比对。
       */
      extra: { sentSystemText?: string } = {},
    ): Promise<T> => {
      opts.onRpcFrame?.({ direction: 'out', method, headline, ...extra })
      const startedAt = Date.now()
      try {
        const res = await transport.request<T>(method, params, { timeoutMs })
        opts.onRpcFrame?.({
          direction: 'in',
          method,
          // ★★ D368：只报状态与耗时；`→ method(…)` 那半截由执行器拼（合成一行时不重复方法名）
          headline: `成功（${String(Date.now() - startedAt)}ms）`,
        })
        return res
      } catch (err) {
        const msg = err instanceof JsonRpcServerError ? `code ${String(err.code)}：${err.message}` : String(err)
        opts.onRpcFrame?.({
          direction: 'in',
          method,
          headline: `失败（${String(Date.now() - startedAt)}ms）：${msg}`,
        })
        throw err
      }
    }

    try {
      await rpc(
        'initialize',
        { clientInfo: { name: CODEX_SERVER_FACTS.clientName, title: 'agentdeck', version: '0.0.0' } },
        // ★★ D368（使用者："把 thread/start 当做函数，其他都是参数"）：
        //   一次调用 = 一行 `method(参数, 参数)`，与调用栈/日志的常见读法一致
        `initialize（clientInfo.name=${CODEX_SERVER_FACTS.clientName}，version=0.0.0）`,
      )
      // ★ D414：`initialize` 回来了 ⇒ 库已经建好/打开完毕，后面的人可以进来了
      releaseGateOnce()
      transport.notify('initialized')

      if (opts.resumeSessionId) {
        // 恢复是一等公民（§2.4）：thread/resume。失败形状已实测——一律是
        // JSON-RPC error（-32600）。被拒时回退**新线程**继续跑 + resumeRejected=true：
        // 与 claude 的语义一致（FR-CLI-06：继续跑了但没有上文，要大声说，不能悄悄跑偏）。
        try {
          const res = await rpc<Record<string, unknown>>(
            'thread/resume',
            { threadId: opts.resumeSessionId, ...threadPolicyParams(opts) },
            // ★★ D542：日志里写清**沙箱**——它是"这次能干什么"的一部分，不许看不见
            `thread/resume（threadId=${opts.resumeSessionId}，sandbox=${CODEX_SERVER_FACTS.sandbox}）`,
          )
          threadId = asString(asRecord(asRecord(res)?.['thread'])?.['id']) ?? opts.resumeSessionId
          activeModel = asString(asRecord(res)?.['model']) ?? null
          resumeRejected = false
          // ══════════════════════════════════════════════════════════════════
          // ⚠️ 线程带着**它自己**的工作目录（`thread/start` 时定的），而本次 run 的目录
          //    可能不是同一个（沉淀返工就是这样：v2 在自己的小屋里干活，而 resume 的是
          //    v1 的线程）。
          //    ★★ D542 订正：这里原来写着"`thread/resume` **改不了**线程的 cwd（参数只有
          //    threadId）"——**那是错的**：0.157.1 的 `ThreadResumeParams` 有 `cwd`（以及
          //    `model` / `sandbox` / `approvalPolicy`）。所以现在 resume 就把 cwd 带上
          //    （见 `threadPolicyParams`），本轮 `turn/start` 也照旧显式带（双保险）；
          //    下面那条"目录对不上"的告警留着当**哨兵**——它本该不再触发，一旦触发就说明
          //    "resume 的 cwd 没生效"，比重新猜一遍强。
          //
          //    这一段是**使用者提问量出来的**：他看到日志里那句"工作目录已切换到新任务"，
          //    问"这说明工作目录有变化？为什么需要变化呢"。查下来发现 `turn/start` 一直
          //    没带 cwd（文档里它标着"可选，thread 已带"——而"thread 已带"恰恰是 resume
          //    这一路上的坑：带的是**旧**目录）。
          const resumedCwd = asString(asRecord(res)?.['cwd'])
          if (resumedCwd !== null && resumedCwd !== opts.workDir) {
            this.#options.onWarn?.(
              `会话 ${opts.resumeSessionId} 的工作目录是 ${resumedCwd}，` +
                `本次 run 的目录是 ${opts.workDir}——` +
                `已在本轮的 turn 里显式指定 ${opts.workDir}（线程里的上文来自另一个目录，` +
                `它的记忆里可能有那边的路径）。`,
            )
          }
        } catch (err) {
          if (!(err instanceof JsonRpcServerError)) throw err
          this.#options.onWarn?.(
            `会话恢复被 codex 服务端拒绝：${err.message}（code=${err.code}）。` +
              `回退到新线程继续本次 run——它缺少上文，产出可能接不上（FR-CLI-06）。`,
          )
          resumeRejected = true
          const res = await rpc<Record<string, unknown>>(
            'thread/start',
            threadStartParams(opts),
            `thread/start（${threadStartNote(opts)}，重新建线程）`,
            { ...(threadInstructionsOf(opts) === null ? {} : { sentSystemText: threadInstructionsOf(opts)! }) },
          )
          const t = asRecord(res)
          const tId = asString(asRecord(t?.['thread'])?.['id'])
          if (!tId) {
            throw new Error('thread/start 响应里没有 thread.id —— 服务端行为与预期不符')
          }
          threadId = tId
          activeModel = asString(t?.['model']) ?? null
        }
      } else {
        const res = await rpc<Record<string, unknown>>(
          'thread/start',
          threadStartParams(opts),
          `thread/start（${threadStartNote(opts)}）`,
          { ...(threadInstructionsOf(opts) === null ? {} : { sentSystemText: threadInstructionsOf(opts)! }) },
        )
        const t = asRecord(res)
        const tId = asString(asRecord(t?.['thread'])?.['id'])
        if (!tId) {
          throw new Error('thread/start 响应里没有 thread.id —— 服务端行为与预期不符')
        }
        threadId = tId
        // ★ 实际激活的模型（审计要"CLI 报告的"）
        activeModel = asString(t?.['model']) ?? null
      }

      const turnRes = await rpc<Record<string, unknown>>(
        'turn/start',
        {
          threadId,
          // ★ 实测：恢复的线程 approvalPolicy 会退回 on-request——turn/start 也必须
          //   显式传 never，否则无人值守策略不成立（§7 清单第 2 条的补充结论）。
          approvalPolicy: CODEX_SERVER_FACTS.approvalPolicy,
          // ★★ 每一轮都显式给 cwd（分批第 15 批补的）。
          //
          //    文档里这个参数标着"可选，thread 已带"——**"thread 已带"在 resume 那一路上是错的**：
          //    线程带的是它自己创建时的目录，而本次 run 的目录可能不同（沉淀返工的 v2 在自己的
          //    小屋里干活，resume 的却是 v1 的线程）。不显式给，这一轮到底在哪个目录里执行就
          //    取决于服务端如何取舍"线程的 cwd"与"进程的 cwd"——那是**没量过**的行为，
          //    而它决定了起草者读到的 `skill/` 是哪一版、写回去的文件又落在哪间小屋。
          cwd: opts.workDir,
          // prompt 已是 B 档三段合成的一段（deliveryModeFor 在 daemon 侧判定）
          input: [{ type: 'text', text: opts.prompt }],
        },
        // ★ D368：正文就紧跟在下面，所以这一行只给"参数"本身（不再报字符数）
        `turn/start（threadId=${threadId}，input 1 项，cwd=${opts.workDir}）`,
      )

      const turnObj = asRecord(asRecord(turnRes)?.['turn'])
      const tId = asString(turnObj?.['id'])
      if (!tId) {
        throw new Error('turn/start 响应里没有 turn.id —— 服务端行为与预期不符')
      }
      turnId = tId
    } catch (err) {
      // ★ D414：握手失败（含"进程退了没回话"）也要放锁——否则这份 home 后面的
      //   run 会永远排队（一次失败不该把别人一起卡死）。
      releaseGateOnce()
      const msg =
        err instanceof JsonRpcServerError
          ? `codex 服务端拒绝了请求：${err.message}（code=${err.code}）`
          : `codex 对话阶段失败：${err instanceof Error ? err.message : String(err)}`
      parser.markFailed(msg)
    }

    const abortListener = (): void => {
      void handle?.terminate()
    }
    opts.signal?.addEventListener('abort', abortListener, { once: true })

    // ── 结果：等到"终止帧"或"进程先退出"，然后收掉 per-run server ──
    const result: Promise<AgentResult> = (async () => {
      try {
        const end = await Promise.race([
          parser.turnEnd.then((e) => ({ kind: 'end' as const, end: e })),
          handle!.exited.then((exit) => ({ kind: 'exit' as const, exit })),
        ])
        let exit: { code: number | null; signal: NodeJS.Signals | null }
        if (end.kind === 'end') {
          // 正常路径：turn 结束了，把 per-run 服务进程收掉
          await handle!.terminate()
          // ★ 2026-11（Windows 沉淀失败的现场）：turn/completed **先到**时，退出码是
          //   **我们收进程的产物**，不是 CLI 的失败——Unix 上 SIGTERM 让 exitCode=null，
          //   Windows 上 taskkill /T /F 强杀却留下 exitCode=1，同一份成功产出在 Windows
          //   上被记成 infra_error（skill 都写好了还报失败）。正常结束路径一律不读退出码
          //   （classifyCodexFailure 同样按"有明确结局就不拿退出码判失败"）——run 记录里
          //   exitCode=null，和 Unix 行为对齐。
          exit = { code: null, signal: null }
        } else {
          // 进程**先于**终止帧退出：退出码是它自己的，如实记
          exit = end.exit
        }
        return this.#buildResult({
          parser,
          exit,
          startedAt,
          stderrTail,
          opts,
          spawnError,
          executablePath,
          threadId,
          activeModel,
          resumeRejected,
        })
      } finally {
        opts.signal?.removeEventListener('abort', abortListener)
        queue.close()
      }
    })()

    return {
      messages: queue,
      result,
      async cancel() {
        // 先干净地 interrupt（让服务端收尾、发 turn/completed(interrupted)），
        // 再兜底 terminate——interrupted 因此不会被误判为异常（parser 记了标记）。
        if (handle && threadId && turnId) {
          parser.noteInterruptRequested()
          await transport
            .request('turn/interrupt', { threadId, turnId }, { timeoutMs: 2000 })
            .catch(() => undefined)
          await Promise.race([parser.turnEnd, sleep(INTERRUPT_GRACE_MS)])
        }
        await handle?.terminate()
      },
      lastActivityAt: () => handle?.lastActivityAt() ?? startedAt,
    }
  }

  #buildResult(input: {
    parser: CodexStreamParser
    exit: { code: number | null; signal: NodeJS.Signals | null }
    startedAt: number
    stderrTail: string
    opts: ExecOptions
    /** 起进程失败时的原始错误（异步 `'error'` 事件捞回来的）。 */
    spawnError: unknown
    executablePath: string
    threadId: string | null
    activeModel: string | null
    /** 恢复被拒：undefined=未请求/无法判断；false=恢复成功；true=被拒回退新线程。 */
    resumeRejected: boolean | undefined
  }): AgentResult {
    const {
      parser,
      exit,
      startedAt,
      stderrTail,
      opts,
      spawnError,
      executablePath,
      threadId,
      activeModel,
      resumeRejected,
    } = input
    const durationMs = Date.now() - startedAt

    const failure = classifyCodexFailure({
      recognizedEvents: parser.recognizedEvents,
      resultSeen: parser.resultSeen,
      parserIsError: parser.isError,
      exitCode: exit.code,
      // ★ 分批第 78 批：这一轮有没有任何产出（话或工具调用），以及终止帧的状态
      sawAssistantOutput: parser.sawAssistantOutput,
      turnEndStatus: parser.turnEndStatus,
    })

    const base = {
      durationMs,
      // ★ 会话凭据 = thread_id：下次 run 用它 thread/resume
      sessionId: threadId,
      usage: parser.usage,
      model: activeModel,
      exitCode: exit.code,
      // ★ rejectDetectable=true 后语义成立（FR-CLI-06）：true=被拒（缺上文），
      //   false=恢复成功，undefined=没请求恢复或对话阶段就失败了。
      resumeRejected,
    }

    if (failure !== null) {
      return {
        ...base,
        status: 'failed',
        output: parser.finalText ?? '',
        // 起进程失败优先报（原因更接近事实）；否则用 CLI 自己的原话
        error: spawnError
          ? describeSpawnError(spawnError, this.#descriptor.command, executablePath)
          : describeCodexFailure(failure, {
              command: this.#descriptor.command,
              exitCode: exit.code,
              unparsableLines: parser.unparsableLines,
              stderrTail,
              cliErrorText: parser.errorText ?? parser.finalText,
            }),
      }
    }

    return {
      ...base,
      status: 'completed',
      output: parser.finalText ?? '',
      error: null,
    }
  }
}

/** 把分类结果翻成人看得懂、且指出下一步动作的错误文本（generic 那份的同构版）。 */
function describeCodexFailure(
  failure: Exclude<CodexFailure, null>,
  ctx: {
    command: string
    exitCode: number | null
    unparsableLines: number
    stderrTail: string
    /** CLI 自己报的错误文本——它比我们的推断更具体，优先用它。 */
    cliErrorText: string | null
  },
): string {
  const stderr = ctx.stderrTail.trim()
  const suffix = stderr ? `\nstderr: ${stderr.slice(-500)}` : ''

  if (failure === 'cli_unparsable_output') {
    return (
      `${ctx.command}（app-server）的输出无法解析为 JSON-RPC 帧` +
      `（exit=${ctx.exitCode ?? 'null'}，不可解析行 ${ctx.unparsableLines} 行）。` +
      `这类失败以前会表现为"agent 什么都没说"——现在它是明确失败。` +
      `常见原因：codex 版本升级改了协议形状，或该可执行文件根本不是 app-server。` +
      `本 runtime 在 0.144.0-alpha.4 上实测过（verified），升级 codex 前请先` +
      `核对 unverifiedFields() 里的残余未验证项。` +
      suffix
    )
  }

  if (failure === 'empty_response') {
    return (
      `codex 报告这一轮**已完成**，但**没有任何产出**（一句话也没有、也没有工具调用）——` +
      `所以这次不算跑完。` +
      `最常见的原因：模型端点拒绝了这次请求并回了一个空响应。` +
      `实测过的一种具体情形（2026-10-29）：会话历史里带了一张图片（\`input_image\`），` +
      `而网关（responses→chat 翻译层）不支持这种条目 ⇒ 422 \`unknown variant input_image\`，` +
      `codex 把这当成"模型什么都没说"照常结束。` +
      `排查方向：看 codex 的网关/代理日志（HTTP 状态与错误体），` +
      `或先**新开一个对话/任务**（不带那段含图片的历史）再跑一次。` +
      suffix
    )
  }

  return (
    ctx.cliErrorText ??
    `${ctx.command}（app-server）报告运行失败（exit=${ctx.exitCode ?? 'null'}）。${suffix}`
  )
}

/**
 * ⚠️ 分批第 226 批：这里原来**各留了一份** `isRunnableFile` 与 `describeMissingCommand`
 * （从 agent-generic 抄来的），注释还写着"与 generic 共用同一份"。实际共用的那份早就
 * 搬进 `@agentdeck/agent-core/executable-check.ts`（分批第 66 批），而且**真正在跑的是那一份**
 * （经 `ServiceBackendBase.assertRunnable`）。留下的这两份是**死代码**，而且还经
 * `index.ts` 导出到包外——正好是 `executable-check.ts` 头注释里点名要消灭的那种
 * "同一件事两个判据、改的时候要一起改"的安排。删掉。
 */
