import type { RuntimeProtocol, TokenUsage } from '@agentdeck/protocol'
import type { SandboxOptions } from './sandbox.ts'

/**
 * Agent CLI 适配器的契约。
 *
 * 这个接口**刻意只有一件事**：跑一个 prompt，拿回流式结果。
 * 所有复杂度都被推到实现里（参数怎么拼、输出怎么解析、会话怎么恢复），
 * 因为那些差异是上游 CLI 的，不是我们的。
 *
 * 设计依据：`ref/multica-25-backends-flattening.md` —— 把 N 个后端摊平成
 * 一条接口的价值不在于"支持了几个 CLI"，而在于**新增一个 CLI 只需回答
 * 同样几个问题**（FR-RUNTIME-06）。
 */

/** 一条执行消息。类型归一化到这几个值，屏蔽各家 CLI 的差异。 */
export interface AgentMessage {
  type: 'text' | 'thinking' | 'tool_use' | 'tool_result' | 'status' | 'error' | 'log'
  /** 工具名（tool_use / tool_result 时）。 */
  tool?: string | null
  content: string
  /** 结构化输入（tool_use 时）。 */
  input?: Record<string, unknown> | null
  /** 工具输出（tool_result 时）。 */
  output?: string | null
  outputTruncated?: boolean
}

/**
 * 一帧 JSON-RPC 的**可读摘要**（分批第 44 批）。
 *
 * `headline` 进日志一行；`sentText` 只有"真的把内容发出去了"的那一帧才有
 * （目前是 `turn/start` 的 `input[0].text`）——调用方拿它跟"第一句话"逐字比对，
 * 于是"日志里看到的"与"CLI 收到的"成了同一件事，而不是两个都可能是真的说法。
 */
export interface RpcDeliveryNote {
  direction: 'out' | 'in'
  /** 方法名（入站时是它回应的那个方法）。 */
  method: string
  /** 一行摘要，直接进运行日志。 */
  headline: string
  /** 这一帧携带的**正文**（`turn/start` 的 input）；其余帧没有。 */
  sentText?: string
  /**
   * ★★ D361：这一帧**挂到线程上的指令原文**（`thread/start` 的 `baseInstructions`，
   *   也就是「① 设定」那一块）；其余帧没有。
   *
   * 为什么要单独给：`turn/start` 的正文（② 任务）一直会在输入点原样打出来，
   * 而**① 设定**只在日志开头提前打印过一遍——到了真正输入的那一行（`thread/start`）
   * 只剩一个字符数。使用者："建议在输入点上，可以看到。当前是提前打印的"。
   * 于是 `thread/start` 与 `turn/start` 在日志里长得一样：**先原文、再逐字比对的结论**。
   */
  sentSystemText?: string
  /**
   * ★★ D363：这一帧的 `headline` **不用进日志**（它只是承载 `sentText` 的载体）。
   *
   * `turn/start` 的正文原来要两条说明：`→ turn/start（…）` 与
   * `↓ 已写入 codex stdin：整帧 N 字节…`——同一件事说两遍。现在前者留着（它带
   * method / 字符数 / cwd），后者的**字节数**并进"已写入 CLI stdin 的原文"那一行的
   * 标题里，headline 本身不再打。
   */
  quiet?: boolean
  /** ★ D363：整帧字节数（`turn/start` 的那一帧），并进原文标题。 */
  sentBytes?: number
}

export interface ExecOptions {
  /**
   * 用户消息（③ 任务那一块）。
   *
   * ⚠️ 2026-09 起**它不再是"全部内容"**：① 框架与 ② 身份走 `systemPrompt`（如果
   *    runtime 支持），或者由调用方把它们并进这段文本（见 `first-sentence.ts` 的
   *    A/B 两档）。谁送来什么，这里照发，后端不做任何拼装。
   */
  prompt: string
  /**
   * 系统提示（①② 两块）。**空 / 缺省 = 不发这个参数。**
   *
   * ★ 用不用它由调用方按 runtime 能力决定（`RuntimeDescriptor.systemPrompt`）。
   *   实测（claude 2.0.14）：系统提示**活不过 `--resume`** ⇒ 支持它的 runtime 必须
   *   **每轮都带**，否则第二轮起就没有规则与身份了（而两边都不报错）。
   */
  systemPrompt?: string
  /** ★ 使用者指定的工作目录；平台不做仓库检出（D20）。 */
  workDir: string
  model?: string | null
  maxTurns?: number | null
  /** 会话恢复。恢复失败要能被识别出来（FR-CLI-06）。 */
  resumeSessionId?: string | null
  /**
   * 平台受管的 runtime 权限模式。缺省沿用 runtime 描述表中的基础参数；
   * 当前由团队 Worker 的权限选择写入。
   */
  runtimePermissionMode?: string
  /** 额外环境变量（在任务级覆盖之后应用）。 */
  env?: Record<string, string>
  /**
   * 用户自定义参数（会被禁改表过滤）。
   *
   * ⚠️ **只有 `kind: 'cli'` 的 runtime 才有语义**：它们拼进 run 级 argv。
   *    `kind: 'service'` 的 runtime（如 codex app-server）没有 run 级 argv——
   *    这个字段对它们**无处安放**。按约定：适配器收到非空 customArgs 时
   *    **警告 + 忽略**（不得静默），核心不做校验（daemon 今天没有写入口，
   *    无从校验；详见 `docs/runtime/codex-runtime-design.md` §3.4）。
   */
  customArgs?: readonly string[]
  /**
   * 平台受管追加参数。与用户 customArgs 分开，最后写入 argv，不能由用户配置覆盖。
   * 当前用于 Team 运行的 `--mcp-config` 与 `--strict-mcp-config`。
   */
  managedAppend?: readonly string[]
  /**
   * ★ 是否把 runtime 声明在 `disallowedToolsOptional` 里的工具一并禁掉
   * （2026-10，D77：workspace 的 WebSearch 开关，`webSearchEnabled === false`）。
   * 只有声明了那个字段的 cli runtime（目前只有 claude）有语义，其它忽略。
   */
  disallowOptionalTools?: boolean
  signal?: AbortSignal
  /** 子进程输出一行时的回调（用于活动性判定，FR-RUN-08）。 */
  onActivity?: () => void
  /**
   * 最终的**命令行**（含沙箱包装）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么由后端报给调用方，而不是后端自己写日志
   * ══════════════════════════════════════════════════════════════════
   *
   * 因为**脱敏是安全逻辑，只能有一份**。它现在在 `domain/audit/record.ts`
   * 的 `redactArgv` 里（审计记录也用它），而适配器包依赖不到 domain
   *（依赖方向：domain ← agent-core ← agent-claude）。
   *
   * 让适配器各写一份脱敏，就等于有两份安全逻辑——它们迟早会漂，而漂的
   * 那一次就是把令牌写进了日志。所以后端只负责**如实上报事实**，
   * 由调用方决定怎么脱敏、怎么记。
   */
  onCommandLine?: (info: {
    /**
     * **最终**要执行的命令行——含沙箱包装（如果启用了）。
     *
     * ⚠️ 判定沙箱有没有生效**不要**去看这个数组里有没有 `sandbox-exec`：
     *    那是在从结果反推原因，而不同的包装器名字不同、将来还可能变。
     *    用下面的 `sandboxDescription`，那是权威说明。
     */
    argv: readonly string[]
    /**
     * 沙箱的**实际状态**，一句话说清。
     *
     * 这个字段是补上来的：一开始只报了命令行，于是日志里一条
     * `/opt/homebrew/bin/claude -p …` 看过去，**分不清"沙箱没开"还是
     * "沙箱开了但没生效"**——两者的排查方向完全不同。而"确实做了"与
     * "看得出来做了"是两件事，这个项目已经在别处栽过一次。
     */
    sandboxDescription: string
  }) => void
  /**
   * stderr 的每一行。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么 stderr 必须进日志
   * ══════════════════════════════════════════════════════════════════
   *
   * 原来 stderr 只被攒成一个尾巴，**且只在失败时**才出现在错误信息里
   *（截断到 500 字符）。于是"跑成功了但 CLI 一直在抱怨什么"这种情况，
   * 使用者什么都看不到——而那恰恰是最需要 debug 的一类。
   *
   * CLI 的警告、弃用提示、认证问题大多走 stderr。把它们放进日志，
   * 排查时就不用去猜"它当时到底说了什么"。
   */
  onStderrLine?: (line: string) => void

  /**
   * ★ 分批第 44 批：**service 形状**的 runtime 要把"这次真的发了什么"报上来。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么需要它（使用者报的原话）
   * ══════════════════════════════════════════════════════════════════
   *
   * 「我在日志中有看到『命令行：/opt/homebrew/bin/codex app-server --stdio』，
   *   后面应该有发给它的命令，没有打印出来」。
   *
   * 一句话都不假：claude / generic 是 **cli 形状**，第一句话就拼在 argv 里
   *（`claude -p "<第一句话>"`），于是"命令行"那一行**顺带**把"发了什么"也显示了。
   * codex 是 **service 形状**：命令行只有启动参数（`app-server --stdio`），
   * 真正的内容（`initialize` / `thread/start` / `turn/start` 的 JSON-RPC 帧）
   * 走 stdin——**日志里一个字节都看不见**。
   *
   * 后果不是"少看一行"：Windows 上排查"codex 起不来"时，看不到 frame 就分不清
   * "没发出去""发出去的形状不对""服务端拒了哪一个"，只能靠猜。
   *
   * ⚠️ 只报**帧层的摘要**（方法名、id、耗时、关键字段），不做全量参数 dump：
   *    `turn/start` 的 `input` 单独用 `sentText` 报（那是"发给它的内容"本身）。
   */
  onRpcFrame?: (note: RpcDeliveryNote) => void

  /**
   * 可选沙箱（M4）。缺省 = 不做任何包装。
   *
   * ★ 放在 `ExecOptions` 而不是某个后端的私有配置里：这是**平台**的决定，
   *   所有 runtime 都要遵守同一条。如果每个适配器各自实现一套，
   *   "换一个 CLI 就没有沙箱了"这件事会悄无声息地发生。
   *
   * 由后端在拼好 argv 之后、spawn 之前调用 `planSandbox()` 应用。
   * 沙箱不可用时 `planSandbox` 会抛——**后端不得吞掉这个异常**，
   *   否则使用者会在以为自己被保护着的情况下裸奔。
   */
  sandbox?: SandboxOptions
}

export interface AgentResult {
  status: 'completed' | 'failed'
  /** 最终产出文本。 */
  output: string
  error?: string | null
  durationMs: number
  /** 用于下次 resume。 */
  sessionId?: string | null
  usage?: TokenUsage | null
  /**
   * 会话恢复被拒绝。
   *
   * `true` = 确认被拒；`false` = **没被拒或无法判断**。
   * 后者很重要：有些 CLI 根本不报告这件事，把"测不出来"当成"没被拒"
   * 会导致语义悄悄跑偏。`rejectDetectable: false` 的 runtime 必须让调用方
   * 知道这个 false 是不可信的（FR-CLI-06）。
   */
  resumeRejected?: boolean | undefined
  /** 退出码（便于诊断）。 */
  exitCode?: number | null
  /**
   * **CLI 自己报告的**模型标识。
   *
   * ★ 与 `ExecOptions.model`（我们**要求**它用的那个）是两件事，两个都要留：
   *   请求的那个说明使用者的意图，CLI 报告的这个说明**实际跑的是什么**——
   *   而审计要的是后者。CLI 不报告时（比如某个 runtime 的输出里没有它）
   *   这里是 null，绝不拿请求值去顶替：那会让审计记录看起来比事实更确定。
   */
  model?: string | null
}

export interface AgentSession {
  /** 流式消息。消费到结尾后再 await `result`。 */
  readonly messages: AsyncIterable<AgentMessage>
  /** 终态。 */
  readonly result: Promise<AgentResult>
  /** 终止进程树。 */
  cancel(): Promise<void>
  /** 最近一次输出活动的时间戳，用于活性判定。 */
  lastActivityAt(): number
}

export interface AgentBackend {
  /** provider 键，如 `claude`。 */
  readonly key: string
  readonly protocol: RuntimeProtocol
  /** 该 CLI 是否支持检测"恢复被拒绝"。 */
  readonly rejectDetectable: boolean
  /** 探测二进制是否存在并返回版本。 */
  probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }>
  /** 执行。实现负责参数拼装、进程管理与输出解析。 */
  execute(opts: ExecOptions): Promise<AgentSession>
}
