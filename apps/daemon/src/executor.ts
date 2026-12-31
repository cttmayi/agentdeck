import { createHash } from 'node:crypto'
// ★ 分批第 22 批：返工额度按**链**数（原来按"同一来源"，在真机上被邻链撑爆 ⇒ 自动返工从没触发）
import type { Workspace } from '@agentdeck/protocol'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  removeInjectedSkills,
  removeInjectedSubagents,
  migrateTemplate,
  renderDelivery,
  deliveredBytes,
  deliveryModeFor,
  settingOf,
  firstSentenceKindFor,
  isBlankBlock,
  blockBanner,
  BLOCK_ORDER,
  type Delivery,
  SkillCollisionError,
  SkillTooLargeError,
  syncInjectedSkills,
  syncInjectedSubagents,
  SubagentCollisionError,
  type AgentBackend,
  type RuntimeDescriptor,
  type SkillBrief,
  type BlockTemplates,
  type FirstSentenceKind,
  type SubagentFileInput,
} from '@agentdeck/agent-core'
import { assertRunTransition, buildAuditRecord, redactArgv, agentSkillOwner, type Store } from '@agentdeck/domain'
import type { SandboxOptions } from '@agentdeck/agent-core'
import {
  ulid,
  type ConversationId,
  type Issue,
  type Run,
  type RunFailure,
  type RunId,
  type RunResult,
  type RunTrigger,
  type SubmitRunRequest,
  type TokenUsage,
} from '@agentdeck/protocol'
import { startIdleWatchdog, type IdleWatchdog } from './idle-watchdog.ts'
import { syncClaudeConfigDir } from './run-hooks/claude-config.ts'
import {
  hostSkillsFor,
  isIsolatedRuntime,
  pruneRuntimeConfigHomes,
  syncRuntimeConfig,
} from './run-hooks/runtime-config.ts'
import { defaultIsolationDeps, isolationRootFor, profileFor } from './run-hooks/runtime-profile.ts'
import { homeKeyForAgent } from './run-hooks/managed-home.ts'
import { DEFAULT_LOCALE } from '@agentdeck/i18n'
import { bundledMaterialRoot } from './material-seed.ts'
import { slotOf } from './platform-slots.ts'
import { externalPathPolicyEnv } from './external-paths.ts'

/**
 * 语言在 prompt 里的**显示名**（D39）。
 *
 * 用语言自己的写法（`简体中文` / `English`）：模型读到哪个都能照做，而写
 * "Chinese" 反而可能在"中文 vs 简体中文"这种要求上含糊。
 */
const LANGUAGE_NAME: Record<'zh' | 'en', string> = {
  zh: '简体中文',
  en: 'English',
}
import { checkEnvironment } from './environment.ts'
import { attachmentViewsOf } from './attachments.ts'
import { hasKnowledgeBase } from './slash/kb/index.ts'
import { lastTextOf, toolCountOf } from './run-text.ts'
import { ensureWorkDir, resolveWorkDir } from './workdir.ts'
import {
  listActiveMemory,
  memoryEnabledOf,
  pickedMemoryFor,
  recordMemoryUse,
} from './memory.ts'
import { verifySentText } from './rpc-log.ts'
import type { RunRegistry } from './registry.ts'
import type { Semaphore } from './semaphore.ts'
import type { InternalRunOptions, TeamPreparedRun, TeamRuntimeHooks } from './team-run.ts'
import type { WorkDirLocks } from './workdir-locks.ts'

/**
 * Run 执行器 —— 打通"受理 → 执行 → 回传 → 终态"的整条路。
 *
 * ══════════════════════════════════════════════════════════════════
 * 顺序上有三条不能颠倒的地方
 * ══════════════════════════════════════════════════════════════════
 *
 * **① 先落盘、再返回受理**（FR-BRIDGE-06）
 *   如果先执行再落盘，页面在收到响应前崩溃就会让这次 run 失去记录——
 *   使用者看到的是"点了没反应，但 token 被花了"。
 *
 * **② 注入失败要让 run 失败**（FR-CLI-41）
 *   技能与上下文没写下去时 agent 会以为自己没有那个能力，于是**绕路**。
 *   静默的缺能力比直接报错糟得多：它不报错，只让结果悄悄变差。
 *
 * **③ 清理必须在 finally 里**（FR-CLI-27/29）
 *   失败路径同样不能在使用者目录里留下痕迹。这条最容易漏——
 *   正常路径有人测，失败路径往往没人看。
 */

export interface SubmitAccepted {
  kind: 'accepted'
  runId: RunId
  acceptedAt: number
  deduplicated: boolean
}

export interface SubmitRejected {
  kind: 'rejected'
  reason: 'no_capacity'
  retryAfterMs: number
}

export type SubmitOutcome = SubmitAccepted | SubmitRejected

export interface ExecutorDeps {
  store: Store
  /** daemon 数据目录；平台管理者需要读取其中生成的现场清单。 */
  dataDir?: string
  /** 自动分配工作目录时的根（D27）。 */
  workRoot: string
  /**
   * 按 runtimeKey 解析要用的 backend 与描述符（D28）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 这个槽位存在的理由：agent 的 runtimeKey 原来**根本没被消费**
   * ══════════════════════════════════════════════════════════════════
   *
   * 在这之前，执行器用的是 daemon 级的 `backend` 与 `descriptor`——也就是说
   * 所有 agent 实际上都跑在同一个 CLI 上，而 agent 记录里的 `runtimeKey`
   * 只是一个**没人读的字段**。界面上能选、审计里会记，行为上不存在。
   *
   * 那正是这个项目反复在防的那类东西：**接口接受了，行为上不存在**。
   * 让人以为配了就生效，比不支持更糟。
   *
   * 现在按 run 解析：一个 run 用哪个 CLI，由它所属 agent 的 runtimeKey 决定。
   */
  resolveRuntime?: (runtimeKey: string) => { backend: AgentBackend; descriptor: RuntimeDescriptor }
  /**
   * 启动时**侦测到的**那个 runtime（`'default'` 的最后一级兜底）。
   * 缺省 = daemon 自己那条 backend（它就是启动时探测/选中的那个）。
   */
  defaultRuntimeKey?: string
  /**
   * ★ D241：**编排内建智能体**（`inline:<编排id>/<id>`）的配置查询。
   *
   * 它们不在智能体库里（`store.getAgentById` 查不到），所以执行器原来对它们一律
   * 回落 daemon 默认 CLI——界面上那块「用哪个 CLI」也就只能是假的，只能藏掉。
   * 现在由 daemon 注入这张"内建智能体 → 它的 runtimeKey"的查询：
   * 先查库（账号智能体），查不到再看这里（内建智能体），两者都没有才回落。
   */
  inlineAgentOf?: (agentId: string) => { name: string; runtimeKey: string } | null
  registry: RunRegistry
  backend: AgentBackend
  descriptor: RuntimeDescriptor
  semaphore: Semaphore
  locks: WorkDirLocks
  /*
   * ⚠️ 2026-11（D125）：这里原来是两个可选依赖——`reviewCoordinator`（把 review run
   *   的输出收口成一条判决）与 `autoChainReview`（执行完成后自动接一次审核）。
   *   **审核 run 与判决一起退场** ⇒ 执行器不再有"跑完接审核"这一步，两个依赖
   *   与它们的所有调用点一并删。
   *
   *   ⚠️ 留下来的那件事是 `rounds/`：执行任务与执行结果**按轮次落盘**（多轮不
   *   覆盖），见下面那段。它原来是给审核 run 当材料用的，但它的价值与审核无关
   *   ——人要看"上次那一版到底写了什么"，编排要读上一轮的产出。
   */
  /**
   * 一条执行 run **正常跑完之后**的收尾钩子（可选）。
   *
   * ★ 2026-11（D125）：这个位置原来是 `autoChainReview`（跑完自动串一条审核 run）。
   *   审核 run 退场之后它没有对象了，但**同一位置**还有一件真事要做：起草 run
   *   跑完 ⇒ 把这一版登记进 `.versions.json` 并抹掉"人改过"的标记
   *   （那段逻辑原来写在 `autoChainReview` 里面，跟着那个函数一起被删过一次——
   *   症状是"按意见改一版"永远等不到下一版，因为版本表不再增长）。
   *
   * ⚠️ 为什么留在执行器这一层而不是返回值里：它是"跑完之后平台顺手要做的账"，
   *   与这次 run 的产出无关，也不该影响成败——钩子抛错只记日志，不改 run 状态。
   */
  onRunFinished?: (run: Run) => Promise<void>
  /** 多 Agent 团队运行钩子：可信身份、受管 MCP 配置与终态收口。 */
  teamHooks?: TeamRuntimeHooks
  /**
   * 可选沙箱（M4）。缺省 = 不包装。
   *
   * ★ 这是**整个 daemon 一个开关**，不是每个 agent 一份。
   *   做成 per-agent 会让人以为"给这个 agent 开了就它被保护了"，
   *   而实际上一旦某个 agent 关着，通过它跑的东西就是裸的——
   *   那种安全感是假的。要么全开，要么全不开。
   */
  sandbox?: SandboxOptions
  now?: () => number
  onWarn?: (message: string) => void
  /**
   * claude 个人配置的受管目录（D78）。claude run 时设 `CLAUDE_CONFIG_DIR`
   * 指向它——用户级 skill/MCP（`~/.claude/skills/`、`~/.claude.json` 的
   * mcpServers）从此不可见，只剩项目级。缺省 = 不隔离（保持旧行为）。
   *
   * ★ 位置约束见 `run-hooks/claude-config.ts` 头注释：必须在 daemon 数据
   *   目录下（agent 不可见），**绝不放任务工作目录**（key 会漏给 agent）。
   */
  claudeConfigDir?: string
  /**
   * copy env 的源：`~/.claude/settings.json`。做成可注入是为了测试——
   * 测试绝不读使用者的真实配置（NFR-T-01 的精神）。缺省 = 使用者主目录。
   */
  claudeSettingsSource?: string
  /**
   * codex 个人配置的受管目录（2026-10，D78 的 codex 版）。codex run 时设
   * `CODEX_HOME` 指向它——用户级 skill（`~/.codex/skills/`）从此不可见，
   * 只剩项目级。缺省 = 不隔离（保持旧行为）。
   *
   * ★ 位置约束同 claude 版（见 `run-hooks/codex-config.ts` 头注释）：必须在
   *   daemon 数据目录下（agent 不可见），**绝不放任务工作目录**。
   */
  codexConfigDir?: string
  /**
   * copy 认证/端点的源：`~/.codex/`。做成可注入是为了测试——测试绝不读
   * 使用者的真实配置。缺省 = 使用者主目录。
   */
  codexConfigSource?: string
  /**
   * 宿主级技能根的覆盖（测试注入用；缺省 `$HOME/.agents/skills`）。
   *
   * 与 `claudeSettingsSource` / `codexConfigSource` 同一条规矩：测试绝不读使用者的真实家目录。
   */
  hostSkillRoots?: string[]
}

/*
 * ⚠️ 2026-11（D125）：这里原来是 `describeDecision`——把一份判决结果（advisory /
 *   escalate / retry / downgrade …）写成一句进 run 日志的人话。
 *
 *   判决退场 ⇒ 没有判决可描述，函数删。
 *
 *   ⚠️ 它那六种走法里最值钱的一条：**降级与不合规是最需要被看见的两种**，因为
 *   它们意味着"模型给的东西没法直接用"——而它们与"一切正常"在日志里长得一样，
 *   正是最容易被静默吞掉的。
 */


/** 哈希只显示前 12 位：够用来对照，又不至于把一行撑爆。 */
function shortHash(hash: string | null): string {
  return hash === null ? '无' : `${hash.slice(0, 12)}…`
}

export interface RunExecutorOptions {
  /**
   * 排队时最多等多久才放弃（毫秒）。**0 / 缺省 = 不限**（D406）。
   *
   * 为什么默认不限：排队本身不损坏任何东西，而**持有者可以合法地跑很久**——
   * 空闲看门狗管的是"30 分钟没输出"，不是总时长；一次 20–40 分钟的编排很常见。
   * 以前默认 10 分钟，等于在"固定工作目录 + 长任务"这个用法上埋了一个必炸的雷
   * （定时任务上一次还没跑完，下一次触发等 10 分钟就 failed，原因还写成"环境坏了"）。
   */
  workDirWaitMs?: number
  /** 排队心跳：每这么久写一条"还在等谁"（毫秒）。缺省 5 分钟。 */
  workDirHeartbeatMs?: number
}

/** 缺省：**不限**（0）。要硬上限就显式传 `workDirWaitMs`。 */
const DEFAULT_WORKDIR_WAIT_MS = 0
/** 排队时每 5 分钟一条心跳。 */
const DEFAULT_WORKDIR_HEARTBEAT_MS = 5 * 60 * 1000

/**
 * 调用方没给 `limits.timeoutMs` 时的**平台默认空闲上限**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么必须有一个默认值（而不是 null = 永不超时）
 * ══════════════════════════════════════════════════════════════════
 *
 * 实测踩到过：执行者用 CLI 的 **Bash 后台任务**（"Command running in
 * background with ID: …"）跑了个永远不完的截图/监听，Claude Code 会**在还有
 * 未完成的后台任务时不让会话结束**——CLI 进程一直活着，run 于是永远停在
 * `running`。而界面新建任务**永远**发 `timeoutMs: null`（NewTask.svelte 写死），
 * 看门狗因此从没被开过——"会自己卡死、且没人看得出来"是最糟的形态。
 *
 * 用**空闲**而不是墙钟是对的：耗时长不等于出问题，卡住才是。这个默认值给得
 * 够宽（30 分钟没有任何输出），正常任务不会碰到；真卡住了，它把 run 判成
 * `idle_timeout` 收掉而不是永远挂着——使用者看得见，能去查那个后台任务。
 *
 * 调用方给了值就**用它的**；只有缺省时才落到这里，并且要在日志里说清用的是
 * 默认（"没给上限 ⇒ 用平台默认"这种话必须说出来，不然会有人当成是 bug）。
 */
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000

/**
 * 关停宽限期。
 *
 * 5 秒的依据：正常取消走的是"终止进程树"（Unix 整组 / Windows 进程树），
 * 通常远快于此。给太短会在慢机器上误报，给太长则让 Ctrl-C 看起来卡住。
 * 超时不会强杀——只**如实告警**，避免把"没停下来"伪装成"停下来了"。
 */
const DEFAULT_SHUTDOWN_GRACE_MS = 5_000

/**
 * stderr 最多往日志里写多少行。
 *
 * 有的 CLI 在 stderr 上很吵（进度条、重试日志）。不设上限的话，一次 run 的
 * 日志会被噪声淹没，而**淹没的日志等于没有日志**——恰恰违反了"加它是为了
 * 方便 debug"这个初衷。
 *
 * 超限时**明说截断了多少行**：静默截断会让人以为"它只说了这些"。
 */
const MAX_STDERR_LOG_LINES = 200

/**
 * ★★ D362（使用者："我想去掉冗余信息"）：**stderr 只留看得出有事的行**。
 *
 * 真机量到：60 条 run 有 200 行 stderr / 63.6 KB，绝大多数是 codex 自己的
 * 带 ANSI 的日志与 `ignoring 2 unrecognized configuration settings`——
 * 每轮一模一样、又不指向要动手的事。留的是**错误类**（error / failed /
 * panic / permission denied …）；其余按行数汇总成一条，不静默丢。
 */
const STDERR_KEEP =
  /\b(error|failed|failure|fatal|panic|warn|warning|deprecat|denied|refused|EPERM|EACCES|ENOSPC|timed out)\b/i

/**
 * 注入的工具包在工作目录里的位置（D42）。
 *
 * 与技能不同，CLI **不会**自动发现这个目录——工具靠**模型自己读**：第一句话里
 * 列了"有哪些、在哪儿"，模型去读 `TOOL.md`、决定怎么调脚本。放在
 * `.agentdeck/` 下是与上下文副本（`.agentdeck/context/`）同一族的"平台
 * 放的东西"，一眼可辨、不会冒充 agent 的产出。
 */

export class RunExecutor {
  readonly #deps: ExecutorDeps
  readonly #now: () => number
  readonly #running = new Map<string, { cancel: () => Promise<void> }>()
  /**
   * 已受理 run 的**生命周期 Promise**。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么必须留住这个 Promise
   * ══════════════════════════════════════════════════════════════════
   *
   * `submit` 是"先落盘、再返回受理"，真正的执行是 fire-and-forget 的
   * `void this.#run(...)`。如果不留住它，**没有任何东西能等一次执行结束**：
   *
   *   - `close()` 会在 run 还在写工作目录时就返回，调用方随后清理数据目录
   *     就会撞上 `ENOTEMPTY`（这曾是一个真实复现的偶发失败）；
   *   - 更严重的是真实场景：使用者按 Ctrl-C，进程退出，而子进程还在跑、
   *     还在改文件——"已停止"是假的。
   */
  readonly #tasks = new Map<string, Promise<void>>()
  /** 关闭中：不再受理新的 run。 */
  #closing = false
  readonly #workDirWaitMs: number
  readonly #workDirHeartbeatMs: number
  /** ★ D412：每个受管 home 上活跃的 run 数（>0 ⇒ 新来的 run 不重新同步）。 */
  readonly #homeActive = new Map<string, number>()
  /** ★ D412：进入 home 的短串行锁（只覆盖"计数判定 + 自增"）。 */
  readonly #homeChain = new Map<string, Promise<void>>()
  /*
   * ⚠️ 2026-11（D125）：这里原来是 `#invalidAttempts`——"判决不合规重试过几次"
   *   （按 subject 记，避免无限重试）。判决退场 ⇒ 没有重试计数，字段删。
   */

  constructor(deps: ExecutorDeps, options: RunExecutorOptions = {}) {
    this.#deps = deps
    this.#now = deps.now ?? (() => Date.now())
    this.#workDirWaitMs = options.workDirWaitMs ?? DEFAULT_WORKDIR_WAIT_MS
    this.#workDirHeartbeatMs = options.workDirHeartbeatMs ?? DEFAULT_WORKDIR_HEARTBEAT_MS
  }

  get activeCount(): number {
    return this.#running.size
  }

  /** 幂等：同一个 `runId` 重复提交只受理一次（FR-BRIDGE-07）。 */
  async submit(
    req: SubmitRunRequest,
    trigger: RunTrigger,
    options?: InternalRunOptions,
  ): Promise<SubmitOutcome> {
    const { store, registry, semaphore } = this.#deps
    const now = this.#now()

    // ★ 工作目录在这里**统一决定**（D27）。
    //
    //   放在执行器而不是各个调用点，是因为调用点有五个（页面建任务、动作派生、
    //   自动串接审核、重试、报告摄取）——任意一处忘了给目录，就会退化成
    //   "所有任务挤在同一个目录里"，而且没有任何报错。
    const resolved = resolveWorkDir({
      requested: req.workDir ?? null,
      // ★ 审核 run 用**被审那条 run 的**工作目录（见 workdir.ts 里的说明）。
      //
      //   解析放在这里、而不是在"自动串接审核"那个调用点补一个 workDir：
      //   提交 review 的路径不止一条（自动串接、报告摄取、判决不合规的重试），
      //   任意一处忘了就会让审核者落进一间空屋子——而那种错**不会报任何错**，
      //   只会让审核结论变得没有依据。
      inheritFrom: await this.#inheritWorkDir(req),
      agentDefault: req.agentDefaultWorkDir ?? null,
      workRoot: this.#deps.workRoot,
      subject: req.subject,
      fallbackId: req.runId,
    })
    // 受理时就建好：使用者提交后立刻能看到目录，而不是等跑起来才知道
    await ensureWorkDir(resolved.path)

    // 关闭中不再受理：否则"关闭"永远等不完（判决派生的 run 会源源不断进来）。
    if (this.#closing) {
      return { kind: 'rejected', reason: 'no_capacity', retryAfterMs: 0 }
    }

    const existing = await store.getRun(req.runId)
    if (existing) {
      return { kind: 'accepted', runId: req.runId, acceptedAt: existing.queuedAt, deduplicated: true }
    }

    if (!semaphore.tryAcquire()) {
      return { kind: 'rejected', reason: 'no_capacity', retryAfterMs: 2000 }
    }

    const run: Run = {
      id: req.runId,
      workspaceId: await this.#defaultWorkspaceId(),
      kind: req.kind,
      status: 'queued',
      agentId: req.agentRef.id,
      /*
       * ⚠️ 2026-11（D125）：这里原来落 `reviewerAgentId`（三态原样，`undefined` =
       *   跟随、`null` = 这次不审、id = 换人）。审核 run 退场 ⇒ 不落。
       */

      /*
       * ⚠️ 2026-11（S3）：这里原来落 `groupId`（"这条 run 是哪队人"）。组退场 ⇒ 不落。
       */
      // ⚠️ 2026-11（D123）：这里原来把请求里的 `allowedActions` / `actionParams` /
      //    `debugActions` 抄到 run 上（"这一次允许触发哪些动作"三态语义）。动作能力
      //    退场，run 上不再有这三个字段，三段一并删。

      /*
       * ⚠️ D333：这里原来还落两个随沉淀起草走的字段——`crystallizeTarget`（新建 / 更新
       *   哪条技能，"恢复进行中的起草"按它还原目标）与 `revisedFrom`（"按意见改一版"来的
       *   上一版 run id，审阅时新旧并列对比靠它）。沉淀这条线退场 ⇒ 没有生产者，
       *   两段一并删。协议里两个字段**留着**：历史 run 记录里有它们，删字段会让那些
       *   记录读不出来（与 `CrystallizeTargetRef` 只读兼容同一个理由）。
       */
      /*
       * ⚠️ 2026-11（D125）：这里原来给审核 run 落两份材料（`materialRefs` 落盘文件 /
       *   `reportBody` 报告正文），供"判决不合规重试"取。审核 run 退场 ⇒ 删。
       */

      subject: req.subject,
      // 来源由服务端入口决定并显式传入；这里不再猜，也不接受外部请求体自报。
      trigger,
      ...(options?.teamSource === undefined
        ? { inputText: req.prompt }
        : { teamSource: options.teamSource }),
      derivedFrom: (req.derivedFrom ?? null) as Run['derivedFrom'],
      chainDepth: req.chainDepth ?? 0,
      skillRefs: (req.skills ?? []).map((s) => s.ref),
      workDir: resolved.path,
      waitReason: null,
      sessionId: null,
      attempt: 1,
      maxAttempts: 2,
      failureReason: null,
      usage: null,
      queuedAt: now,
      dispatchedAt: null,
      startedAt: null,
      finishedAt: null,
    }

    await store.insertRun(run)

    registry.create({
      runId: req.runId,
      kind: req.kind,
      agentId: req.agentRef.id,
      workDir: resolved.path,
      startedAt: now,
    })

    /*
     * ★★★ D364（使用者对着一条 run 逐行数："0 行的信息后面有呢"）：**默认不再报这一行**。
     *
     *   后面 `#run` 里有两处补：
     *   · **cli 形状**（claude / generic）的帧里没有 cwd ⇒ 那里照旧报一行（否则看不出它跑哪儿）；
     *   · **service 形状**（codex）每帧都写着 `cwd=…` ⇒ 那里不再报（这正是使用者看到的那条）。
     *   这里只留"**有人选过**一个不寻常目录"的情形：继承 / agent 默认目录——
     *   那是人会想知道的意外，而且解释只有这里拿得到（`resolved.explanation`）。
     */
    if (resolved.origin === 'inherited' || resolved.origin === 'agent-default') {
      await this.#note(req.runId, `工作目录：${resolved.path}（${resolved.explanation}）`)
    }

    // ★ 继承与"agent 默认目录"冲突时，**明说**。
    //
    //   静默忽略操作者配过的目录是不可接受的：他会以为自己那个设置生效了，
    //   而实际上审核跑在别的目录里。所以冲突进日志（也就是进界面）。
    const agentDefaultDir = req.agentDefaultWorkDir?.trim()
    if (resolved.origin === 'inherited' && agentDefaultDir && agentDefaultDir !== resolved.path) {
      await this.#note(
        req.runId,
        `该 agent 配了默认工作目录 ${agentDefaultDir}，但审核必须在被审那条 run 的` +
          `目录里进行（否则看不到它留下的产出），所以本次用的是 ${resolved.path}`,
      )
    }

    // ★ 留住这次执行的生命周期，让 `shutdown()` 有东西可等。
    const task = this.#run(req, run)
      .catch((err: unknown) => {
        this.#deps.onWarn?.(`run ${req.runId} 执行失败：${String(err)}`)
      })
      .finally(() => {
        this.#tasks.delete(req.runId)
      })
    this.#tasks.set(req.runId, task)

    return { kind: 'accepted', runId: req.runId, acceptedAt: now, deduplicated: false }
  }

  /**
   * 决定这次 run 要不要、以及用哪个 sessionId 去恢复。
   *
   * ══════════════════════════════════════════════════════════════════
   * 三种 sessionState 各自的后果（FR-CLI-06）
   * ══════════════════════════════════════════════════════════════════
   *
   * - `'stateful'` → 允许恢复；拿得到上文 sessionId 就传下去，
   *   并**准备好判定"恢复被拒"**；
   * - `'stateless'` → 绝不恢复。不是"暂时没实现"，是这个 CLI 没有会话；
   * - `'unknown'` → 同样不恢复，但理由不同（没验证过），所以要说出来。
   *
   * 后两者的外部行为一样（都不恢复），但**记录的措辞必须不同**：
   * 一个需要人去核对真实 CLI，另一个什么都不用做。混成一句
   * "不支持恢复"会把待办事项悄悄抹掉。
   */
  async #resolveResume(
    req: SubmitRunRequest,
    run: Run,
    descriptor: RuntimeDescriptor,
  ): Promise<{ sessionId: string | null; reason: string }> {
    const state = descriptor.sessionState

    if (!req.resumeFromRunId) {
      return { sessionId: null, reason: '这不是重试，没有可恢复的上文' }
    }

    if (state !== 'stateful') {
      const why =
        state === 'stateless'
          ? `${descriptor.key} 是无状态 CLI，不存在会话可恢复`
          : `${descriptor.key} 能不能接着上次的会话，我们还没核对过，` +
            `因此不尝试恢复——拿没核对过的能力去跑，出问题时无从判断`
      this.#deps.onWarn?.(`run ${run.id} 不恢复会话：${why}`)
      return { sessionId: null, reason: why }
    }

    const previous = await this.#deps.store.getRun(req.resumeFromRunId as RunId)
    if (!previous) {
      return { sessionId: null, reason: `要恢复的 run ${req.resumeFromRunId} 不存在` }
    }
    if (!previous.sessionId) {
      // 上一次就没留下会话（比如它自己也是第一次跑）——不是错误，但要说清
      return {
        sessionId: null,
        reason: `上一次 run ${previous.id} 没有留下 sessionId，无从恢复`,
      }
    }
    return { sessionId: previous.sessionId, reason: `恢复自 run ${previous.id}` }
  }

  /**
   * 解析这次 run 该用哪个 backend 与描述符。
   *
   * 三级回退，每一级的理由不同：
   *
   * 1. 没有 `resolveRuntime`（测试或未装配）⇒ 用 daemon 级的那一套；
   * 2. agent 找不到（例如动作派生时传了个不存在的 id）⇒ 同样回退并告警；
   * 3. runtimeKey 未知 ⇒ 回退到 daemon 级并**告警**，而不是让 run 直接失败。
   *
   * 第 3 条是刻意的：一个配错了 runtime 的 agent 如果让所有任务都跑不起来，
   * 那是个很难查的故障（错误会出现在"进程启动失败"上）。回退 + 告警
   * 至少让事情能继续，而告警把"你配错了"说出来。
   */
  /**
   * 探测到的 CLI 版本——每个 runtime 只探一次。
   *
   * 为什么在这里缓存：审计每次都要一个版本号，而 `probe()` 会起一个进程
   * （`claude --version`）。探针本身有缓存，但"版本"是探测的第 2 步，
   * 再记一层能保证**每个 runtime 一生只起一次**。
   *
   * 读不到就如实记 `null`：**不要**用描述表里声明的范围去顶替——
   * 那是"我们希望它是什么版本"，不是"它是什么版本"。
   */
  readonly #cliVersions = new Map<string, string | null>()

  async #cliVersion(descriptor: RuntimeDescriptor, backend: AgentBackend): Promise<string | null> {
    const known = this.#cliVersions.get(descriptor.key)
    if (known !== undefined) return known
    let version: string | null = null
    try {
      version = (await backend.probe()).cliVersion
    } catch (err) {
      this.#deps.onWarn?.(`探测 ${descriptor.key} 的 CLI 版本失败：${String(err)}`)
    }
    this.#cliVersions.set(descriptor.key, version)
    return version
  }

  async #runtimeFor(run: Run): Promise<{ backend: AgentBackend; descriptor: RuntimeDescriptor }> {
    const fallback = { backend: this.#deps.backend, descriptor: this.#deps.descriptor }
    if (!this.#deps.resolveRuntime) return fallback

    const agent = await this.#deps.store.getAgentById(run.agentId as never)
    /*
     * ★ D241：库里查不到 ⇒ 可能是**编排内建智能体**（`inline:<编排id>/<id>`）。
     *   它有自己的 `runtimeKey`（落在 `workflows/<id>/agents/<名字>/agent.json`），
     *   所以这里问一下 daemon 注入的那张表；两者都没有才是真的没有（回落 daemon 默认）。
     */
    const inline = agent === null ? (this.#deps.inlineAgentOf?.(String(run.agentId)) ?? null) : null
    if (!agent && !inline) return fallback

    // ★ `'default'` = **跟随全局默认**（2026-10）。三级解析：
    //   agent 的值 ⇒ workspace.defaultRuntimeKey ⇒ 启动时侦测到的那个（`#deps` 里带的）。
    //   ⚠️ workspace 那层**每次现读**（不缓存）：它是使用者随时能改的设定，缓存住的
    //      表现是"改了不生效、重启才生效"，而界面上看不出来。
    let key = agent !== null ? agent.runtimeKey : (inline?.runtimeKey ?? 'default')
    if (key === 'default') {
      const ws = await this.#deps.store.getWorkspace(run.workspaceId as never)
      const configured = ws?.defaultRuntimeKey?.trim() ?? ''
      key = configured !== '' ? configured : (this.#deps.defaultRuntimeKey ?? this.#deps.descriptor.key)
    }

    try {
      return this.#deps.resolveRuntime(key)
    } catch (err) {
      this.#deps.onWarn?.(
        `agent ${agent?.name ?? inline?.name ?? '（未知）'} 的 runtimeKey（${key}）无法解析，` +
          `本次回退到 ${this.#deps.descriptor.key}：${err instanceof Error ? err.message : String(err)}`,
      )
      return fallback
    }
  }

  /**
   * 往 run 的消息流里写一行**状态**。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么要专门有这么一个方法
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者看得最多的地方是**执行日志**，而不是运行记录里的字段。所以
   * "这次用了哪些 skill""环境有没有问题"这类事实如果只写进记录、
   * 不写进日志，使用者就得靠猜——而他会猜错：
   *
   *   Claude Code 启动时自己会报一句"会话已启动（25 个工具可用）"，
   *   那是**它内置工具的数量**，与我们的 skill 无关。使用者看到它，
   *   很自然会以为"用的还是 Claude 默认的那套"——因为日志里**没有任何
   *   地方说我们注入了什么**。
   *
   * 我们确实注入了（`.claude/skills/<name>/SKILL.md` 与 `CLAUDE.md` 都在
   * 工作目录里），但"确实做了"和"看得出来做了"是两件事。
   */
  async #note(runId: RunId, text: string): Promise<void> {
    const event = this.#deps.registry.emit(runId, {
      t: 'message',
      message: {
        type: 'status',
        tool: null,
        content: text,
        input: null,
        output: null,
        outputTruncated: false,
        at: this.#now(),
      },
    })
    if (event?.t === 'message') await this.#deps.store.appendRunMessage(runId, event.message)
  }

  /**
   * 审核 run 要继承哪个目录（没有可继承的就返回 null）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么是"继承"而不是"按 subject 重新算一个"
   * ══════════════════════════════════════════════════════════════════
   *
   * 按 subject 重新算会得到一个**不同的**目录：审核 run 的 subject 是
   * `{type:'run', id: 被审的runId}`（D28 那条链就是这么接的），于是自动
   * 分配给出 `run-<被审的runId>`，而执行者用的是 `issue-<任务id>`。
   *
   * 而执行者的工作目录**不一定**等于按 subject 算出来的那个：需求里给了
   * 显式目录、或者 agent 配了默认目录时，它会是别的路径。所以只有"读那条
   * run 上真实记着的 workDir"才是对的——重算等于在猜。
   *
   * report 类型的 subject **不继承**：那条路径的产出是第三方送来的报告
   * （`Report` 里除 `meta` 外没有指回我们任何 run/id 的字段），没有"同一间
   * 屋子"可言，给它一个自己的目录反而干净。
   */
  async #inheritWorkDir(req: SubmitRunRequest): Promise<string | null> {
    if (req.kind !== 'review') return null
    if (req.subject?.type !== 'run') return null
    const reviewed = await this.#deps.store.getRun(req.subject.id as RunId)
    return reviewed?.workDir ?? null
  }

  /**
   * 进入一个受管 home（D412）：同一份 home 上"谁先到，谁负责同步"。
   *
   * 返回 `true` = 这条 run 是**第一个**（该 home 之前没有活跃 run）⇒ 它负责同步；
   * 返回 `false` = 已有 run 在跑 ⇒ **不重新同步**（`resume` 与并发都靠这条）。
   *
   * 用一把**很短的**串行锁：只覆盖"读计数 → 决定 → 计数 +1"这一段，不覆盖 run。
   * 进程内就够——一个数据目录只允许一个 daemon（NFR-D-05）。
   */
  /**
   * 这次 run 的运行时配置隔离**可用**吗（D405：任务内并行的前提——没有它就得降级成串行）。
   */
  async #isolationAvailable(run: Run, runtime: { descriptor: { key: string } }): Promise<boolean> {
    const key = runtime.descriptor.key
    if (!isIsolatedRuntime(key)) return false
    const root =
      key === 'claude'
        ? (this.#deps.claudeConfigDir ?? null)
        : key === 'codex'
          ? (this.#deps.codexConfigDir ?? null)
          : null
    return root !== null
  }

  /** ★ D412：这个 home 上现在有几条活跃 run（技能剪枝要靠它避让）。 */
  #activeOnHome(homeKey: string): number {
    return this.#homeActive.get(homeKey) ?? 0
  }

  /** ★ D412：离开这个 home（并发计数 -1）。 */
  #leaveHome(homeKey: string): void {
    const count = this.#homeActive.get(homeKey) ?? 0
    if (count <= 1) this.#homeActive.delete(homeKey)
    else this.#homeActive.set(homeKey, count - 1)
  }

  async #defaultWorkspaceId(): Promise<Run['workspaceId']> {
    const ids = await this.#deps.store.listWorkspaceIds()
    const first = ids[0]
    if (!first) throw new Error('没有可用的 workspace——daemon 尚未完成初始化')
    return first
  }

  async #run(req: SubmitRunRequest, run: Run): Promise<void> {
    // ★ 按这个 run 所属的 runtime 取 backend 与描述符（D28）。
    //
    //   解析放在 `#run` 开头而不是 `submit`：`submit` 要保持"先落盘、再返回
    //   受理"这条快路径尽量短，而解析 backend 可能涉及探测（新装了一个 CLI
    //   时）。落盘失败要早报，探测慢不该拖住受理。
    const runtime = await this.#runtimeFor(run)


    const { store, registry, locks, semaphore, teamHooks } = this.#deps
    const runId = run.id

    let prepared: TeamPreparedRun | null = null
    if (teamHooks) {
      try {
        prepared = await teamHooks.prepareRun(run)
      } catch (err) {
        await this.#finish(runId, 'failed', null, {
          reason: 'infra_error',
          message: err instanceof Error ? err.message : String(err),
        })
        semaphore.release()
        return
      }
    }

    const cleanupPrepared = async (): Promise<void> => {
      if (!prepared) return
      try {
        await prepared.cleanup()
      } catch (err) {
        this.#deps.onWarn?.(`run ${runId} 的团队运行清理失败：${String(err)}`)
      }
    }

    /*
     * ★★ D405（使用者："还是应该 run 的时候去持锁，记录一个任务 ID，如果有相同 ID 的 run
     *   进来 ⇒ 持锁 +1，但可以通行"）：锁改成**按任务共享**。
     *
     *   · 同一个目录、**不同的任务** ⇒ 排队（等目录）——这条保证不变，它防的是两个任务
     *     同时写同一批文件；
     *   · 同一个目录、**同一个任务的几条 run**（编排的并行分支 / 串行步骤 / 返工轮）⇒
     *     共享这把锁，直接放行。平台侧该分开的东西已经按 run 分开了（D404 的受管 home），
     *     工作目录里的文件冲突由编排作者负责——所以不再有 `shareDir` 那个显式开关。
     *
     * `taskId` 由调用方给（编排节点 = 这次编排运行的 id）；没给就是这条 run 自己
     * （各自算一个任务：两次手动重跑、同一目录的两个对话、定时任务两次触发都会排队）。
     *
     * ⚠️ **隔离不可用时降级成 run id**：那时技能会退回 `<工作目录>/.claude/skills`、
     *   配置也不再是每 run 一份，任务内并行会互相踩 ⇒ 强制串行（自动降级，不是开关）。
     */
    const isolationOn = await this.#isolationAvailable(run, runtime)
    const taskId = isolationOn ? (req.taskId ?? (runId as string)) : (runId as string)
    if (!isolationOn && req.taskId !== undefined) {
      await this.#note(
        runId,
        '这次没有运行时配置隔离 ⇒ 本任务的并行分支改为串行（技能/配置会共用到工作目录）',
      )
    }
    let lockHeld = false
    const lock = prepared?.sharedReadOnly
      ? null
      : locks.acquire(run.workDir!, taskId, runId)
    const waitedFrom = this.#now()
    if (lock?.acquired) lockHeld = true
    if (lock && !lock.acquired) {
      /*
       * ★ 排队也要说一声。原来这条路径**完全静默**（只有状态变了）：
       *   使用者看到 run 卡在那儿不动，日志里却一句话都没有。
       *
       * ★★ D406：默认**不会**因为等太久而失败（`workDirWaitMs` 缺省 0 = 不限）——
       *   排队不损坏任何东西，而持有者可以合法地跑很久；改成**心跳**：每 5 分钟一条
       *   "还在等谁（哪个任务、哪几条 run、等了多久）"，人能看到进度，想放弃就取消。
       */
      const waitCapText =
        this.#workDirWaitMs > 0
          ? `最多等 ${Math.round(this.#workDirWaitMs / 1000)} 秒`
          : '不设上限'
      await this.#note(
        runId,
        `工作目录被**别的任务**占用，排队等待（${waitCapText}）：${run.workDir}` +
          '（同一个任务的并行分支不排队）',
      )
      await store.transitionRun(runId, 'queued', 'dispatched', { dispatchedAt: this.#now() })
      await store.transitionRun(runId, 'dispatched', 'waiting_local_directory', {
        waitReason: run.workDir,
      })
      registry.emit(runId, { t: 'status', status: 'waiting_local_directory', at: this.#now() })

      const describeWaiters = (): string => {
        const holders = locks.holdersOf(run.workDir!)
        if (holders.length === 0) return '（目录马上空出来）'
        const parts = holders.map((h) => {
          const runs = h.runIds.slice(0, 2).join('、')
          return `${h.runIds.length} 条 run（${runs}${h.runIds.length > 2 ? '…' : ''}）`
        })
        return parts.join('；')
      }
      const beat = setInterval(() => {
        // ⚠️ 心跳不能把异常漏成 unhandledRejection：daemon 关闭 / run 被删的瞬间，
        //    `appendRunMessage` 会抛"找不到 run"——那不是使用者的错，也不该让进程响。
        void this.#note(
          runId,
          `仍在排队（已等 ${Math.round((this.#now() - waitedFrom) / 1000)} 秒）：占用者 ${describeWaiters()}` +
            '。不想等就取消这条 run。',
        ).catch(() => undefined)
      }, this.#workDirHeartbeatMs)
      beat.unref?.()

      const acquiredPromise = lock.waiting!.then(() => 'acquired' as const)
      let outcome: 'acquired' | 'timeout'
      try {
        outcome =
          this.#workDirWaitMs > 0
            ? await Promise.race([
                acquiredPromise,
                new Promise<'timeout'>((resolve) => {
                  const t = setTimeout(() => resolve('timeout'), this.#workDirWaitMs)
                  t.unref?.()
                }),
              ])
            : await acquiredPromise
      } finally {
        // 正常拿到、超时、或者抛错（daemon 关闭）⇒ 心跳都要停，否则会在关闭之后继续打日志
        clearInterval(beat)
      }

      if (outcome === 'timeout') {
        locks.cancelWaiting(run.workDir!, runId)
        await this.#finish(runId, 'failed', null, {
          reason: 'infra_error',
          message:
            `等待同一工作目录超过 ${Math.round(this.#workDirWaitMs / 1000)} 秒（占用者仍在跑：` +
            `${describeWaiters()}）。这个上限是**配置出来的**（缺省不限）——可稍后重试，` +
            '或者取消排队中的这条 run。',
        })
        await cleanupPrepared()
        semaphore.release()
        return
      }
      lockHeld = true
      await store.transitionRun(runId, 'waiting_local_directory', 'queued')
      await this.#note(
        runId,
        `已拿到工作目录，开始执行（排队 ${Math.round((this.#now() - waitedFrom) / 1000)} 秒）`,
      )
    }

    /**
     * 空闲看门狗。
     *
     * 声明在 `try` **外面**是必须的——`finally` 里要兜底停表，而
     * `try` 内部声明的变量在 `finally` 里看不到。
     */
    let watchdog: IdleWatchdog | null = null
    let cleaned = false

    /**
     * 这次 run 注入过哪些技能——给 `cleanup()` 收尾用。
     *
     * ⚠️ 两个要点：
     *   1. 它只是"要收哪几个"的**候选**；能不能删由**落盘清单**决定
     *      （见 `removeInjectedSkills`），所以这个数组错了也删不到使用者的东西；
     *   2. 它声明在 `try` **外面**：`cleanup()` 是闭包，而 `try` 里面再声明
     *      一个同名变量会**遮蔽**这一个——于是收尾拿到的是空数组，
     *      **技能静默地不会被收掉**（这个错我在改这份代码时刚犯过一次）。
     */
    let injectedSkills: string[] = []

    /**
     * 这次 run **实际**执行的命令行（含沙箱包装）——由后端如实上报。
     *
     * ★ 审计原来记的是 `[descriptor.command, ...descriptor.baseArgs]`：那**不是**
     *   实际跑的那条（没有 `--model`、没有 `--resume`、也没有沙箱包装）。
     *   审计回答的问题应该是"到底执行了什么"，记一条拼出来的大概样子，
     *   比空着更糟——它看起来像事实。
     *
     * 这里存**原始** argv，脱敏交给 `buildAuditRecord`（`redactArgv` 只有一份，
     * 在 domain 里）；日志那一行用同一份实现脱敏后显示。
     */
    let actualArgv: readonly string[] = []
    /**
     * ★ 分批第 64 批：这次 run 要注入的"运行时配置环境变量"（claude 是 CLAUDE_CONFIG_DIR +
     * CLAUDE_CODE_DISABLE_BUNDLED_SKILLS，codex 是 CODEX_HOME），null = 不注入。
     * 由 `syncRuntimeConfig()` **一处**算出来——原来 claude / codex 各有一行 env，
     * 加了新变量就容易只加一边。
     *
     * 声明在 `try` 外面：设置它的是上面的"配置隔离"块，读它的是下面的 env 组装，
     * 两处都在同一个 `#run` 里但分属不同分支——放里面会遮蔽（这一族坑踩过：
     * `injectedSkills` 那条注释记着同款）。
     */
    let runtimeConfigEnv: Record<string, string> | null = null
    /** 这次 run 的受管运行时 home（隔离成功才有）；技能落点要用它。 */
    let managedRuntimeHome: string | null = null
    /** 这次 run 技能写到了哪（注入时定，收尾照着它删）。 */
    let injectedSkillTarget: { base: string; sub: string } | null = null
    /** 这次 run 的 subagent 定义写到了哪（D530：注入时定，收尾照着它删）。 */
    let injectedSubagentTarget: { base: string; sub: string } | null = null
    /** 这次 run 注入过的 subagent 定义文件名（收尾只删清单里记着的）。 */
    let injectedSubagents: string[] = []
    /**
     * ★★ D522：技能正文的**根目录**（绝对路径），交给第一句话里的 `{{skillRoot}}`。
     *
     * 为什么由执行器算：只有它知道这一轮技能**到底落在哪儿**——隔离生效时是受管
     * 运行时目录（`<受管 home>/skills`），没生效时退回工作目录的子目录。展开
     * （`/api/slash/expand`）发生在发送前，那时这两件事都还不知道，所以"正文在哪"
     * 只能由这里给（见 `buildSkillPrompt` 的说明）。
     */
    let skillRootDir: string | null = null

    /**
     * 清理注入物。**幂等**——正常路径与 finally 都会调它。
     *
     * ⚠️ 调用时机很关键：必须在**发出 terminal 事件之前**完成，否则页面收到
     * "跑完了"时磁盘上还留着我们的东西，而使用者可能正好那时打开文件看结果。
     *
     * ★ 现在只还原**上下文块**（CLAUDE.md 是使用者自己的文件，必须逐字节复原）。
     *   **技能不再删**：工作目录是这个任务的产物之一，使用者会进去看"它是在
     *   什么标准下干活的"。技能的去留由 `syncInjectedSkills` 按**落盘的归属
     *   清单**对账（摘掉的会消失、崩溃残渣会自愈、使用者的同名技能绝不覆盖），
     *   见那个函数的说明。
     */
    const cleanup = async (): Promise<void> => {
      if (cleaned) return
      cleaned = true
      // ★ 技能收掉（使用者放弃了"保留技能"那条要求）。
      //
      //   原来的规矩是"保留"，理由是"跑完进工作目录看，要能看出它是在什么标准
      //   下干活的"；而那条要求已经被放弃，改由**每次 run 的上下文记录**承担
      //   （带着技能清单；审核那次还带着标准全文）。工作目录于是回到"只装
      //   agent 的产出"。
      //
      //   ⚠️ 删除的依据仍然是**落盘的归属清单而不是这个数组**——
      //      `removeInjectedSkills` 只删清单里记着的，所以这里即使传错也删不到
      //      使用者的东西。而这正是当初"跑完就删"危险的原因（删除依据在内存里，
      //      daemon 一崩就永久留残渣），那一半已经由清单解决了。
      try {
        // ★ 即使这次一个技能都没注入也要走一遍。
        //
        //   同步那一步**总会**写一份归属清单（哪怕内容是空的），所以只在
        //   "注入了东西"时才收尾，会在一个没挂技能的 run 之后留下一份空清单
        //   （`.claude/skills/.agentdeck-managed.json`）——工作目录里于是
        //   多出一个不是产出的东西，正是这次改动要清掉的那类残留。
        // ★ 分批第 75 批：收尾必须用**注入时那个落点**（技能可能写进了受管 home）。
        //   恒用 `run.workDir` 的话，隔离生效时这里会去一个空目录里"删技能"——
        //   看起来什么都没删，而受管 home 里那一份一直留着（下一轮由 sync 对账，
        //   于是"这次用了什么"就说不清了）。
        const swept =
          injectedSkillTarget !== null
            ? await removeInjectedSkills(
                injectedSkillTarget.base,
                injectedSkillTarget.sub,
                injectedSkills,
              )
            : { removed: [] as string[], kept: [] as string[] }
        /*
         * ★★ D362（使用者："我想去掉冗余信息"）：**收尾那条不再进日志**。
         *
         *   它原来写「已移除本次注入的 skill：grilling（…跑完同样收走…）」——那是一条
         *   **清理记录**：注入那条已经把"这次用了什么"说清了，收尾只是确认打扫干净了，
         *   回看时没有任何信息量（真机 55 行 / 15.4 KB，占 status 字节 2%）。
         *   ⚠️ 失败仍然要说（下面的 catch 走 onWarn），"删不掉"与"删掉了"不是一回事。
         */
        void swept
        // ★ D530：subagent 定义同款收尾（只删清单里记着的——见 `removeInjectedSubagents`）
        const subagentSwept =
          injectedSubagentTarget !== null
            ? await removeInjectedSubagents(
                injectedSubagentTarget.base,
                injectedSubagentTarget.sub,
                injectedSubagents,
              )
            : { removed: [] as string[], kept: [] as string[] }
        void subagentSwept
      } catch (err) {
        this.#deps.onWarn?.(`移除注入的技能失败：${String(err)}`)
      }

      await cleanupPrepared()

      // 任务隔离 hook 的收尾**没有了**（分批第 76 批）：它现在常驻在受管
      // `CLAUDE_CONFIG_DIR/settings.json` 里，工作目录里从来没有它，自然也不用摘。
    }

    try {
      await store.transitionRun(runId, 'queued', 'dispatched', { dispatchedAt: this.#now() })

      // 环境预检放在注入之前：如果 CLI 连自己的状态目录都写不了，
      // 这次 run 的产出是不可信的，越早说越好（而清理注入物的开销也省下了）
      const envCheck = await checkEnvironment([{ descriptor: runtime.descriptor, available: true }])

      /**
       * ── 运行时配置隔离（分批第 64 批：claude 与 codex 走**同一条**逻辑）──
       *
       * 这里原来是一段 claude + 一段 codex 的并列 if，各自拼 note、各自注入 env——
       * 两份实现迟早不同步（这个仓库踩过好几次同款）。现在流程收进
       * `run-hooks/runtime-config.ts` 的 `syncRuntimeConfig()`：
       * 「解析受管目录 → 同步 → 产出 notes + env」，两个 runtime 的差异退化成策略表里的数据。
       *
       * ⚠️ 唯一的差异是"受管目录按不按工作目录分"（codex 按、claude 不按，理由写在那张表上）。
       */
      /*
       * ★★ D362：空闲上限是**环境**的一部分，并进下面那一行摘要；值每轮都写出来
       *   （卡死兜底是安全事实，不能为了省字让它消失）。
       */
      const idleFact =
        req.limits.timeoutMs === null
          ? `空闲上限：默认 ${Math.round(DEFAULT_IDLE_TIMEOUT_MS / 60_000)} 分钟`
          : `空闲上限：${Math.round(req.limits.timeoutMs / 60_000)} 分钟（这次显式给的）`
      if (isIsolatedRuntime(runtime.descriptor.key)) {
        const runtimeKey = runtime.descriptor.key
        /**
         * ★ 分批第 67 批：受管根 / 源路径的差异放在 `RuntimeProfile` 子类里
         *   （`isolationPlanOf` 问 profile），executor 这里只剩"取依赖、交下去"。
         */
        const deps = defaultIsolationDeps({
          runtimeKey,
          // ★ 分批第 67 批：受管根按 runtime 取的逻辑只有一处（`isolationRootFor`）
          rootDir: isolationRootFor(runtimeKey, {
            claude: this.#deps.claudeConfigDir ?? null,
            codex: this.#deps.codexConfigDir ?? null,
          }),
          ...(this.#deps.claudeSettingsSource !== undefined
            ? { settingsSource: this.#deps.claudeSettingsSource }
            : {}),
          ...(this.#deps.codexConfigSource !== undefined
            ? { codexSource: this.#deps.codexConfigSource }
            : {}),
          ...(this.#deps.hostSkillRoots !== undefined
            ? { hostSkillRoots: this.#deps.hostSkillRoots }
            : {}),
        })
        const plan = profileFor(runtimeKey)?.isolation(deps) ?? null
        const rootDir = plan?.rootDir ?? null
        if (rootDir === null) {
          // ★ 分批第 75 批：**跳过也要说一声**。原来这里静默不做，于是"隔离没生效"
          //   与"隔离生效但复制失败"在日志里长得一样（都只剩别的 note），排查时
          //   第一件事就是怀疑这条通道到底跑没跑。
          await this.#note(
            runId,
            `运行时配置隔离：跳过——\`${runtimeKey}\` 没有受管目录（daemon 没给 ${runtimeKey}ConfigDir）`,
          )
        }
        if (rootDir !== null) {
          const sourcePath = plan?.sourcePath ?? ''
          /**
           * 宿主级技能（`$HOME/.agents/skills`，跨 agent 的全局目录）——要不要扫由 profile 决定
           * （codex 扫、claude 实测不读），`hostSkillsFor()` 只是执行那个决定。
           */
          const hostSkills = await hostSkillsFor(runtimeKey, deps.hostSkillRoots)
          /*
           * ★★ D412（使用者："同一个 agent 共有配置""任务开始后不管中间变化"）：
           *   home 键 = **（工作目录, agent）**——同一个 agent 在同一个目录永远共用一份
           *   （定时任务反复触发也不会多出一份）；`resume` 也就稳了（会话状态就在这份里）。
           *
           *   每次 run 都会走同步，但**内容相同就不写**（`writeIfChanged` / `copyIfChanged`，
           *   都是 tmp+rename 原子替换）：同一个 agent 的并发 run 因此互相是 no-op，
           *   既不会重写正在被读的文件，也不会把"改过的配置"冲掉。
           */
          // ★ D413：编排内建智能体的 id 是 `inline:<编排id>/<id>`（含 `:` 与 `/`），
          //   不能直接当目录名——`homeKeyForAgent` 会把它哈希成 `inl-<16位>`。
          const homeKey = homeKeyForAgent(run.agentId as string)
          this.#homeActive.set(homeKey, (this.#homeActive.get(homeKey) ?? 0) + 1)
          const sync = await syncRuntimeConfig({
            runtimeKey,
            rootDir,
            workDir: run.workDir ?? null,
            homeKey,
            sourcePath,
            hostSkills,
          })
          runtimeConfigEnv = sync.env
          // ★ 分批第 75 批：隔离成功时记下受管 home——**技能要写到它下面**
          //   （`<CODEX_HOME>/skills`，见 `skillTargetOf`）。失败时保持 null ⇒
          //   技能退回工作目录（绝不写使用者真实的 ~/.codex）。
          if (sync.ok) managedRuntimeHome = sync.home
          /*
           * ★★ D362（使用者："我想去掉冗余信息"）：正常态的环境说明收成**一行**
           *   （`sync.summary`），只有**异常**才额外单独成行（`sync.notes`）。
           *   原来这里是"五行逐条打"——真机上占 status 字节的 18%，且每轮一字不差。
           *   为什么不改成"只在变化时打"：跨 run 记忆会让**单条 run 的日志孤立看时
           *   缺环境信息**，而排查时打开的就是单条 run。
           */
          for (const note of sync.notes) await this.#note(runId, note)
          await this.#note(runId, `环境：${sync.summary} · ${idleFact}`)
          // 顺手清理太旧的受管目录（只有"按工作目录分"的策略才有意义）
          await pruneRuntimeConfigHomes(runtimeKey, rootDir, sync.home).catch(() => [])
        }
      }

      // ── 注入技能（按 agent 求解的**子集**，D22）──
      //
      // ★ 先问**这个 runtime 有没有技能发现机制**。
      //
      //   描述表允许声明 `{ kind: 'none' }`（见 `RuntimeDescriptor.skills`）。
      //   遇到它时我们**一个文件都不写**：写进一个"CLI 不读"的目录，等于把
      //   "这个 runtime 不支持技能"伪装成"技能已经到位了"——使用者会去查
      //   prompt、查 skill 内容，而问题根本不在那儿（FR-CLI-40 那一类）。
      //   所以这里改成**明说**。
      const skillDelivery = runtime.descriptor.skills
      const mountedSkills = req.skills ?? []
      const skillsBrief: SkillBrief[] = []

      if (skillDelivery.kind === 'none') {
        await this.#note(
          runId,
          (mountedSkills.length > 0
            ? `⚠️ 本次没有注入技能：这个 agent 挂了 ${mountedSkills.length} 个 skill` +
              `（${mountedSkills.map((s) => s.ref.name).join('、')}），`
            : '本次没有注入技能：') +
            `但 runtime \`${runtime.descriptor.key}\` 没有技能发现机制。` +
            `原因：${skillDelivery.reason}`,
        )
      } else {
        // ⚠️ 注入失败要让 run 失败——静默的缺能力比报错糟得多。
        //    同名撞上使用者自己的技能也会在这里抛（`SkillCollisionError`）：
        //    覆盖它等于改写使用者的文件，所以宁可这次 run 失败并说清楚。
        // ★ 分批第 75 批：技能落点 = 隔离生效时的**受管 home**，否则退回工作目录。
        //
        //   `runtimeHomeSubdir` 是描述表声明的（claude 与 codex 都有：`<受管 home>/skills`
        //   实测都会被当成技能根——claude 那一行是分批第 77 批在 2.1.302 上实测后补的）。
        //   不声明它的 runtime（如 generic 声明"没有技能发现机制"）才退回工作目录。
        //
        //   ⚠️ 为什么不能无条件写受管 home：隔离**没生效**时根本没有受管 home
        //   （复制失败 ⇒ 自动退回，`managedRuntimeHome` 保持 null），那时若硬写
        //   `~/.codex/skills` 就是写**使用者的文件**（D29 禁止）。
        const skillTarget =
          managedRuntimeHome !== null && skillDelivery.runtimeHomeSubdir !== undefined
            ? { base: managedRuntimeHome, sub: skillDelivery.runtimeHomeSubdir }
            : { base: run.workDir!, sub: skillDelivery.dir }
        injectedSkillTarget = skillTarget
        skillRootDir = join(skillTarget.base, skillTarget.sub)
        const skillSync = await syncInjectedSkills(
          skillTarget.base,
          skillTarget.sub,
          mountedSkills.map((skill) => ({
            name: skill.ref.name,
            content: skill.body,
            // ★ 描述必须一起写进 frontmatter：CLI 自己的技能清单是描述驱动的，
            //   而我们的第一句话只列 name——描述是唯一的用途信号。
            ...(skill.description ? { description: skill.description } : {}),
            // 支持文件也要一起写下去。只写 SKILL.md 的话，技能里引用的脚本/
            // 参考文档在运行时根本不存在——技能"装上了"却干不了活，而且
            // 从日志上看不出为什么（CLI 只会说找不到文件）。
            ...(skill.files && Object.keys(skill.files).length > 0 ? { files: skill.files } : {}),
            // ★ 脚本的可执行位（见 `Skill.executable`）：payload 里带了就照它 chmod，
            //   没带时注入侧按扩展名兜底（`.sh` / `.bash` / `.command`）。
            ...(skill.executable && skill.executable.length > 0
              ? { executable: skill.executable }
              : {}),
          })),
          // ★ D412：同一个 home 上还有别的 run 在跑 ⇒ **不剪**（只增不删）
          { prune: this.#activeOnHome(homeKeyForAgent(run.agentId as string)) <= 1 },
        )
        injectedSkills = skillSync.written
        // 对账结果要进日志：被摘掉的技能消失了、以及规范化改了什么，
        // 都是使用者需要知道的事（FR-CLI-40：写下去了 ≠ 被读了，至少要看得见）
        if (skillSync.pruned.length > 0) {
          await this.#note(
            runId,
            `已从工作目录移除不再挂载的 skill：${skillSync.pruned.join('、')}`,
          )
        }
        for (const { name, note } of skillSync.notes) {
          await this.#note(runId, `skill ${name}：${note}`)
        }
      }

      // ── 注入 subagent 定义（D530：智能体自带的预先写好的 subagent）──
      //
      // 与技能同一套形状纪律：先问这个 runtime 有没有 subagent 发现机制
      // （`SubagentDelivery`）。`none` ⇒ 一个文件都不写，并把"这个 agent 带了
      // 定义但注入不了"说清楚——宁可不支持，也不要假装支持（FR-CLI-40 那一类）。
      //
      // 格式按扩展名分流：`.toml` 是 codex 的 custom agent、`.md` 是 claude 的
      // subagent——描述表用 `extension` 声明这个 runtime 认哪种，这里只把认的
      // 那种挂进受管 `agents/`，另一种明说"没注入（格式不匹配）"。
      const subagentDelivery = runtime.descriptor.subagents
      const subagentOwner = agentSkillOwner(run.agentId)
      const subagentNames = await this.#deps.store.listExclusiveSubagentNames(subagentOwner)

      if (subagentDelivery.kind === 'none') {
        if (subagentNames.length > 0) {
          await this.#note(
            runId,
            `⚠️ 本次没有注入 subagent 定义：这个 agent 带了 ${subagentNames.length} 个` +
              `（${subagentNames.join('、')}），但 runtime \`${runtime.descriptor.key}\` 没有` +
              `subagent 发现机制。原因：${subagentDelivery.reason}`,
          )
        }
      } else if (subagentNames.length > 0) {
        const wanted: SubagentFileInput[] = []
        const skipped: string[] = []
        for (const fileName of subagentNames) {
          const content = await this.#deps.store.getExclusiveSubagent(subagentOwner, fileName)
          if (content === null) continue // 磁盘与清单不一致 ⇒ 跳过（读不该让整个 run 失败）
          if (!fileName.endsWith(`.${subagentDelivery.extension}`)) {
            skipped.push(fileName)
            continue
          }
          wanted.push({ fileName, content })
        }
        // 落点与技能同款：隔离生效 ⇒ 受管 home 的 agents 子目录；否则退回工作目录。
        //   ⚠ 隔离没生效时**没有受管 home**（复制失败 ⇒ 自动退回），那时写工作目录的
        //   `.codex/agents` / `.claude/agents`——这是描述表声明的兜底位置。
        const target =
          managedRuntimeHome !== null
            ? { base: managedRuntimeHome, sub: subagentDelivery.runtimeHomeSubdir }
            : { base: run.workDir!, sub: subagentDelivery.dir }
        injectedSubagentTarget = target
        const subagentSync = await syncInjectedSubagents(
          target.base,
          target.sub,
          wanted,
          // ★ D412 同款：同一个 home 上还有别的 run 在跑 ⇒ 不剪（只增不删）
          { prune: this.#activeOnHome(homeKeyForAgent(run.agentId)) <= 1 },
        )
        injectedSubagents = subagentSync.written
        if (subagentSync.pruned.length > 0) {
          await this.#note(
            runId,
            `已从受管目录移除不再携带的 subagent 定义：${subagentSync.pruned.join('、')}`,
          )
        }
        if (skipped.length > 0) {
          await this.#note(
            runId,
            `subagent 定义未注入（格式不匹配 \`${subagentDelivery.extension}\`）：` +
              `${skipped.join('、')}（.toml 是 codex 的格式、.md 是 claude 的格式，各自只认自己那份）`,
          )
        }
        await this.#note(
          runId,
          wanted.length === 0
            ? '本次没有注入 subagent 定义（该 agent 带的全是另一种 runtime 的格式）'
            : `已注入 subagent 定义：${wanted.map((w) => w.fileName).join('、')}` +
                (target.base !== run.workDir
                  ? `（写入受管运行时目录的 ${target.sub}/——工作目录里不写平台的东西，CLI 会自己扫它）`
                  : `（写入工作目录的 ${target.sub}/，CLI 会自己扫这个目录）`),
        )
      }

      /**
       * ★ 分批第 41 批：workspace 的读**提前到这里**了。
       *
       * 它原来在下面（第一句话模版那一段）才读，而"运行时要怎么拿配置"（隔离开关）
       * 与"WebSearch 开关"都挂在 workspace 上、都要在**起进程之前**知道：
       * 早读一次与晚读一次拿到的是同一行数据，两个读点迟早会分叉（一个用新值、
       * 一个用旧值），而分叉的表现是"设置改了，run 的行为只变一半"。
       */
      const workspace = await this.#deps.store.getWorkspace(run.workspaceId)

      // ── 任务隔离 hook：**不再往工作目录注入**（分批第 76 批）──
      //
      // 原来这里写 `.claude/settings.json` + `.agentdeck/hooks/pre-tool-use.py`，
      // 每次 run 注入、跑完摘掉。两件坏事一起存在：注入失败就是"这次没有拦截"
      // （静默降级的同款），而平台的东西又留在使用者的工作目录里。
      //
      // 现在它跟着**受管 `CLAUDE_CONFIG_DIR`** 走：`syncClaudeConfigDir` 把
      // `env` / `enabledPlugins` / `hooks` 一次写进受管 `settings.json`（唯一写点）。
      // 代价说清：隔离没生效（复制失败 ⇒ 自动退回用你自己的配置）时，这套 hook
      // 也不存在——那条 note 会明说"本次没有任务隔离拦截"。

      // 技能清单（进上下文块/第一句话）与"写没写文件"无关：它是**平台能控制的
      // 那一份**清单，即使这个 runtime 不扫目录也要告诉模型"有哪些标准可用"。
      for (const skill of mountedSkills) {
        skillsBrief.push({
          name: skill.ref.name,
          body: skill.body,
          // ★★ D521：一句话说明也进清单（路由信号；没有技能发现机制的 runtime 只靠它）
          ...(skill.description ? { description: skill.description } : {}),
          // ★ D513：只许点名启用的不进清单（文件照旧写进受管 `skills/`）
          ...(skill.manualOnly === true ? { manualOnly: true } : {}),
        })
      }

      // ⚠️⚠️ 这里原来是「注入工具包」（D42：执行者挂载的工具 → 工作目录）：
      //     读 agent 的 `toolIds` → 把那些包的脚本与 TOOL.md 写进工作目录 →
      //     再把清单塞进第一句话。**整段删掉了**，连同 `#mountedTools`、
      //     `syncInjectedTools` / `removeInjectedTools` 与 `INJECTED_TOOLS_DIR`。
      //
      // 挂载能力撤掉之后它**永远不会写出任何东西**：`toolIds` 这个字段已经不在
      // 协议里了，没有任何入口能给它赋值。留着的话每次 run 都白读一遍工具表、
      // 白跑一遍注入与回收，还会让读代码的人以为执行者能拿到工具包。
      //
      // ⚠️ 第一句话里那个 `{{tools}}` **变量留着没删**（见 `first-sentence.ts`）：
      //    删掉它会让**已经存下来的**、用到 `{{tools}}` 的自定义模版在渲染时抛错
      //    （`validateTemplate` 不认的名字，渲染时会报错）。它现在恒为空字符串，
      //    所以 `{{#tools}}…{{/tools}}` 那段永远不出现——效果与"没有工具"一致。

      // ★ 环境预检的问题必须出现在**这份日志里**。
      //
      //   实测踩到过：daemon 跑在限制家目录写入的环境里（容器 / 专用用户 /
      //   沙箱），于是 Claude Code 建不了自己的 `~/.claude/session-env/`，
      //   它的 **Bash 工具全程 EPERM**，agent 还会自己琢磨着绕
      //   （日志里出现"maybe with dangerouslyDisableSandbox"）。
      //
      //   启动时 daemon 已经在警告了、身份接口也报了、智能体页也显示了——
      //   但使用者在看的是**这一份日志**。只在那儿说，等于没说。
      if (!envCheck.ok) {
        await this.#note(
          runId,
          `⚠️ 环境有问题：${envCheck.issues.map((i) => i.summary).join('；')}`,
        )
        await this.#note(
          runId,
          `   影响：CLI 的 Bash 等工具可能全程失败，本次产出不可信。` +
            `修法：${envCheck.issues[0]?.action ?? ''}`,
        )
      }

      // ★ 把**输入**也写进日志。
      //
      //   排查时最先要回答的两个问题是"给了它什么"与"它做了什么"。
      //   后者原本只有工具名（没有参数，见界面那边的修复），而**前者
      //   完全不在日志里**——prompt 只存在于内存与上下文块里。
      //
      //   长 prompt（报告正文可能上万字）要截断，并**明说截断了**——
      //   静默截断会让人以为"它就收到这些"。
      // ★ 把注入结果写进日志。
      //
      //   不写的话，使用者在日志里只看到 Claude 自己报的"25 个工具可用"，
      //   而那说的是**它的内置工具**——于是很自然会以为我们的 skill 没生效。
      //   事实是它生效了，只是**看不出来**。
      await this.#note(
        runId,
        mountedSkills.length === 0
          ? `本次没有注入任何 skill（该 agent 没挂 skill）——agent 将按它自己的默认行为工作`
          : skillDelivery.kind === 'directory'
            ? `已注入 ${mountedSkills.length} 个 skill：${mountedSkills.map((s) => s.ref.name).join('、')}` +
              // ★ 分批第 75 批：写进哪儿要说实话——隔离生效时它写的是**受管运行时目录**
              //   （codex 的 `<CODEX_HOME>/skills`），工作目录里一个字都不写；
              //   隔离没生效时才退回描述表声明的那个工作目录子目录。
              (injectedSkillTarget !== null && injectedSkillTarget.base !== run.workDir
                ? `（写入受管运行时目录的 ${injectedSkillTarget.sub}/——工作目录里不写平台的东西，CLI 会自己扫它）`
                : `（写入工作目录的 ${skillDelivery.dir}/，CLI 会自己扫这个目录）`)
            : `⚠️ 挂了 ${mountedSkills.length} 个 skill 但一个都没写下去：` +
              `runtime \`${runtime.descriptor.key}\` 没有技能发现机制（原因见上一行）——` +
              `本次它们只作为「审核标准 / 参考」出现在上下文里`,
      )

      // ══════════════════════════════════════════════════════════════════
      // ── 组装「第一句话」，并留一份副本（D29）──
      // ══════════════════════════════════════════════════════════════════
      //
      // ★ 这是这次 run 交给 CLI 的**唯一**一段文本：身份、材料、技能清单、
      //   护栏、判决契约全在里面（顺序见 `first-sentence.ts` 的说明）。
      //
      //   以前是两处：stdin 上一句 + 写进使用者 `CLAUDE.md` 的受管块。那个
      //   设计让**硬契约**（判决 schema 与围栏）走在唯一没被验证过的通道上
      //   （FR-CLI-40 至今空着），还要为"写别人的文件"付出一整类风险
      //   （截断事故、逐字节还原、共享目录里摘掉别人正在用的块）。
      // ★ agent 的配置（模型 / 环境变量 / **指令**）在这里取一次。
      //
      //   取在这里而不是等下面拼命令行时再取，是因为「指令」现在要进第一句话
      //   ——而它此前**从来没被送达过**（`ExecOptions` 里没有这个通道）：
      //   界面上能填、能存、能显示，运行时被丢掉。
      const agentConfig = await this.#deps.store.getAgentById(run.agentId as never)
      /*
       * ★★ D234：**编排内建智能体不在智能体库里**（它的 `agentId` 是 `inline:<编排id>/<id>`），
       *   所以 `agentConfig` 是 null——这时身份从**这次提交带上的 `agentRef` 快照**里取。
       *
       *   为什么快照是对的而不是兜底：那份 `agentRef` 就是平台在提交那一刻组装好、
       *   准备投递的身份（`{id,name,instructions}`）。用它比"跑起来之后再去库里查"更准
       *   ——agent 在排队期间被改了指令的话，这条 run 该用它被提交时的版本。
       */
      const submittedInstructions = req.agentRef.instructions
      const agentInstructions =
        submittedInstructions.trim() !== ''
          ? submittedInstructions
          : (agentConfig?.instructions ?? null)
      const platformManagerReadRoots =
        agentConfig !== null &&
        (await slotOf(store, run.workspaceId, agentConfig)) === 'platform-manager'
          ? [
              bundledMaterialRoot(),
              ...(this.#deps.dataDir === undefined
                ? []
                : [join(this.#deps.dataDir, 'runtime', 'platform-manager', run.workspaceId)]),
            ]
          : []
      const externalPathPolicies =
        run.subject.type === 'conversation'
          ? (
              (await store.getConversation(run.subject.id as ConversationId))?.externalPaths ?? []
            )
          : []
      const teamTemplateContext = prepared?.team ?? null
      const deliveryPrompt = prepared?.prompt ?? req.prompt

      // ★ 第一句话的模版是**全局配置**（D32），挂在 workspace 上：一次设定，
      //   所有 agent 都按它来。空 = 平台默认。
      //
      //   store 不做 schema 迁移，加字段之前建的 workspace 读回来没有这两个键，
      //   所以在 `?? ''` 这一层补齐——**与界面上显示的那份走同一段代码**
      //   （`readFirstSentenceTemplates` 也这么读），否则"界面显示的"与
      //   "真的投递的"会分叉。
      //
      // ⚠️ `workspace` 本身在上面就读了（分批第 41 批把它提前到隔离块之前）——
      //    这里**不要**再读一次：两个读点会分别拿到不同时刻的设定。
      /*
       * ★★ D360：每条链路**两块**模版各一份（① 设定 / ② 任务）。
       *   `executeTemplate` / `chatTemplate` 这两个老键仍是**设定框**（原 ① 框架；
       *   改名会弄丢老 workspace 里已存的内容），任务框是 `…TaskTemplate`。
       *
       *   ⚠️ 原来还有一对 `…IdentityTemplate`（② 身份框）。两块合并之后它**不再是
       *   独立的框**——但库里可能存着内容，所以读的时候**拼回设定框**（`settingOf`），
       *   顺序与原投递一致（框架的话在前、身份整块在后）。界面保存时会把它并进
       *   `…Template` 并把这一格清空，见 server.ts 的模板写入口。
       */
      const templates: Record<FirstSentenceKind, BlockTemplates> = {
        execute: {
          setting: settingOf(workspace?.executeTemplate, workspace?.executeIdentityTemplate),
          task: workspace?.executeTaskTemplate ?? '',
        },
        // 聊天那一份（2026-09 加的）。老 workspace 里没有这些键 ⇒ 空 = 平台默认。
        chat: {
          setting: settingOf(workspace?.chatTemplate, workspace?.chatIdentityTemplate),
          task: workspace?.chatTaskTemplate ?? '',
        },
        /*
         * ⚠️ 2026-11（D131）：「编排」那一份（`workflowTemplate` 三键）并进 execute，
         *   这里**不再读**它们。老 workspace 里存过的内容原样留在库里、不被投递
         *   （见 `FirstSentenceKind` 上面那段与 D131）。
         */
      }
      // ★ 回答语言（D39）：界面语言决定模型用什么语言答复。**prompt 本身不翻译**，
      //   只加一条"请用 X 回答"的指令——使用者看不懂中文答复，但判决契约与材料
      //   标记这些硬东西一个字都不能动。
      const language = LANGUAGE_NAME[workspace?.locale ?? DEFAULT_LOCALE]

      /*
       * ⚠️ 2026-11（D125）：这里原来算的是**审核者的合成身份**——agent 的「指令」＋
       *   （老数据里的）审核标准正文（`reviewerIdentity`，D37 起"标准并进指令"）。
       *   审核 run 退场 ⇒ 没有审核者，② 就只是 agent 的「指令」，这段删。
       *
       *   ⚠️ 那条设计仍然成立：**"你是谁"与"你按什么判"不该拆成两个输入框**——
       *   拆开之后人会在两个框之间来回搬文字，而最终被送进去的只有其中一份。
       */

      // ⚠️ 2026-11（D123）：这里原来还要算**这次允许哪些动作**（
      //    `#reviewActions`：白名单 + 已安装工具包 ⇒ 合同里的动作清单），
      //    两个消费者分别是"渲染判决契约"和"收口时校验判决里的动作"。
      //    动作能力退场之后两个消费者都没了，这一段连同方法一起删掉。

      // ★★ 对话那一轮**不套模版**：投递出去的就是 `req.prompt`（使用者那句话）。
      //
      //   在**这里**分岔，而不是在 `chat.ts` 里拼一段"看起来没有模版"的文字：
      //   模版是在执行器里套上去的，所以在执行器里决定套不套，才只有一处规矩。
      //   判据用 `subject.type`——它本来就是"这条 run 在做什么"的唯一出处，
      //   而「对话不是任务」这件事正由它担着（`chat.ts` 里写的就是它）。
      //   副作用是：谁拿 `POST /api/runs` 建一条 conversation 对象的 run，也会
      //   走这条路——那是**对的**，对话对象就该按对话办。
      //
      //   ⚠️ 与它配套：`Agent.instructions` 在这条路上不投递（见 `chat.ts` 里那段）。
      /**
       * ★ 老模版**读出来就迁移**（2026-09 三块组装；2026-10 起三块各有一个模版框）。
       *
       * 六个变量退役了（`{{instructions}}` / `{{prompt}}` / `{{standards}}` /
       * `{{tools}}` / `{{material}}` / `{{materialTitle}}`）——它们的内容现在由平台
       * 组装进 ②③，模版里想摆放那两块用 `{{identity}}` / `{{task}}`。老模版里还写着
       * 它们，而 `validateTemplate` 会把它们当"退役变量"拒掉。
       *
       * 两条路都不能走：**拒绝**会让使用者已经存下来的模版当场跑不起来（那不是他做错
       * 了什么）；**静默摘掉**又会让他以为模版还生效。所以：摘掉，**并且留痕**——
       * 摘了什么写进这次 run 的日志（内容一个字不丢，只是位置改由平台定）。
       * 每个框都迁移一遍（身份/任务框是新字段，防御性处理）。
       */
      const migratedBlocks = (t: BlockTemplates): BlockTemplates => ({
        setting: migrateTemplate(t.setting ?? '').next,
        task: migrateTemplate(t.task ?? '').next,
      })
      const migrated: Record<FirstSentenceKind, BlockTemplates> = {
        execute: migratedBlocks(templates.execute),
        chat: migratedBlocks(templates.chat),
      }
      // 只有设定框（原框架框）里可能出现退役变量（任务框是新字段）
      const retiredSeen = [...new Set(migrateTemplate(templates.execute.setting ?? '').removed)]
      if (retiredSeen.length > 0) {
        await this.#note(
          runId,
          `第一句话模版里有已退役的变量（${retiredSeen.join('、')}），已按新规矩摘掉：` +
            // ⚠️ 这句进**运行日志**（纯文本显示）：不写"② 身份 / ③ 任务"这种我们自己
            //    拼装投递文本时的编号，也不留 markdown 记号（2026-09）。
            `它们的内容现在由平台自己组装，一个字没丢。` +
            `想让模版本身也更新，去「设置」里保存一次（或点「填入默认模版」）。`,
        )
      }

      /**
       * ★ 投递档：runtime 声明了系统提示的旗标就 A，否则 B（见 `deliveryModeFor`）。
       *
       * 这一档要**记在这条 run 上**（下面那条日志会写明），因为同一个模版在两个
       * runtime 上投递形状不同——而"两边都不报错"正是这个仓库被咬过三次的形状。
       */
      const mode = deliveryModeFor(runtime.descriptor)
      /**
       * ★ 把这一档**写进 run**（不只是写日志）：同一个模版在两个 runtime 上投递形状
       *   不同，而"两边都不报错"是这个仓库被咬过三次的形状。记下来之后，"这条 run
       *   当时是怎么送的"是可查的事实。
       */
      if (run.deliveryMode !== mode) {
        /**
         * ⚠️ **必须重新读一次再写**：`run` 是这次执行开头那份快照，而在这之间
         *    派发路径可能已经把它推到 `dispatched` 了。拿旧快照整条覆盖回去，等于
         *    把状态**回退**成 `queued`——接着那句 `dispatched → running` 的转换就会
         *    失败，run 永远停在"还没跑"，而报出来的只是"等不到 running"。
         *    （实测踩过：一条"放弃会取消还在跑的 run"的 e2e 因此超时。）
         */
        const fresh = await store.getRun(runId)
        if (fresh && fresh.deliveryMode !== mode) {
          await store.insertRun({ ...fresh, deliveryMode: mode })
        }
      }

      /** 三块怎么投递由 `mode` 决定（A：①② 进系统提示；B：三块合一段）。 */
      /**
       * ★ 用哪一份模版**只在 `firstSentenceKindFor` 里判**（分批第 210 批）。
       *
       * 这里从前写的是 `usesChatTemplates = conversation || skill-draft`：一个按
       * subject 类型列名单的特例，看起来像"沉淀还有一份自己的模版，只是暂时借聊天
       * 的来用"。它不是特例——沉淀就是"跟装着技能的智能体说话"，与对话同一条路。
       * 判据收在 agent-core（与 `DEFAULT_TEMPLATES` 同一个文件），执行器只问它，
       * 于是"哪份模版"这件事只有一个答案。
       */
      /**
       * ★ 分批第 240 批：这个 agent 的**记忆**（「经验」块）。
       *
       * 取在组装之前、投递之后记账：投递失败就不该记成"用过"。
       * 审核那条路用的是审核者自己的记忆（`run.agentId` 就是审核者）——一个 agent
       * 一条记忆，与它在这次是执行还是审核无关。
       */
      /**
       * ★ 分批第 245 批：**记忆功能关着就不带入**。
       *
       * 关掉之后三处一起关（不带入 / 不能手写 / 不能整理），缺一不可——只关写入口的
       * 话，"关了记忆"却还记得，等于没关；只关带入的话，人会以为关掉了却还在被
       * 那些条目影响行为。
       *
       * ⚠️ 判据是 `memoryEnabledOf`（`!== false`）：老记录没有这个键 ⇒ 照旧开。
       */
      const memoryAgent = await this.#deps.store.getAgentById(run.agentId as never)
      const memoryItems = memoryEnabledOf(memoryAgent)
        ? await listActiveMemory(
            this.#deps.store,
            run.workspaceId as never,
            run.agentId as never,
          )
        : []
      /*
       * ⚠️ 2026-11（D131）：这里原来有一段"这个 run 是不是编排发起的"判定
       *   （`sourceKindOfRun` + `workflowSource`：顺着 issue / run 查
       *   `source.kind === 'workflow'`），用途只有一个——让编排的 run 用**编排模版**。
       *   两档合并（编排并进「任务」）之后它算出来的东西没人用了 ⇒ 整段删。
       *
       *   ⚠️ 那两年的两个坑仍然值得记：
       *     · 编排的**审核** run 的 subject 是 `run`（被审那条执行 run），只查 issue
       *       会漏掉它 ⇒ 审核员收到组跑模版、输出判决 JSON（真实缺陷）；
       *     · 空模版的默认也要跟着换，否则会落回执行默认（# 任务）——使用者实测踩过。
       *   现在没有第二份默认可回落，这两个坑一起消失。
       */
      // ⚠️ 2026-11（D125）：`req.kind` 只剩 `'execute'` 一种（审核 run 退场），
      //   判据仍由 `firstSentenceKindFor` 一处给出。
      const templateKind = firstSentenceKindFor({ kind: 'execute', subject: req.subject })
      const delivery: Delivery =
        templateKind === 'chat'
          ? // ★ 对话 / 沉淀：**①②③ 都发**（2026-09 的决定）——
            //   ① 是聊天**自己**那份框架（任务那份含 run/对象头、"报告"要求与判决
            //   契约，灌进聊天是错的）；② 是 agent 的「指令」（在此之前它在聊天里
            //   **静默失效**，而技能照旧注入——同一个 agent 在两条路上性格不同）；
            //   ③ 是使用者那句话，**逐字**。
            renderDelivery({
              kind: 'chat',
              runId,
              subject: req.subject,
              prompt: deliveryPrompt,
              skills: skillsBrief,
              // ★★ D522：技能正文根目录（模型要靠它去读 SKILL.md，见 first-sentence 那段注释）
              skillRoot: skillRootDir,
              instructions: agentInstructions,
              team: teamTemplateContext,
              memory: memoryItems,
              language,
              /*
               * ★★ D337：**这一轮新加的附件**交给投递层，由第 ④ 块渲染成清单。
               *   ⚠️ 漏了这一行就是"列了但没送出去"——附件在盘上、记录里也有，
               *   而模型拿到的第一句话里一个字都没有（最坏的那种静默失败）。
               */
              attachments: attachmentViewsOf(req.attachments),
              /*
               * ★ D436：这个工作目录里有没有知识库 ⇒ 聊天 ① 里多两句（有才出现）。
               *   ⚠️ 必须有这一行：`knowledgeBase` 是一个"只有传了才生效"的字段，
               *   忘了传就是"模版里写着条件段、永远不渲染"——那个失败形状正是本仓库
               *   最常见的缺陷（字段/接口都在，就是没有代码路径让它发生）。
               *   代价是一次 `existsSync`（`kbPhaseOf` 同一条判据）。
               */
              knowledgeBase:
                run.workDir !== null &&
                run.workDir !== undefined &&
                hasKnowledgeBase(run.workDir),
              template: migrated.chat,
            }, mode)
          : renderDelivery({
              kind: 'execute',
              runId,
              subject: req.subject,
              prompt: deliveryPrompt,
              skills: skillsBrief,
              // ★★ D522：技能正文根目录（模型要靠它去读 SKILL.md，见 first-sentence 那段注释）
              skillRoot: skillRootDir,
              instructions: agentInstructions,
              team: teamTemplateContext,
              memory: memoryItems,
              language,
              // ★ D337：附件清单（第 ④ 块）——任务的 run 也走同一条投递
              attachments: attachmentViewsOf(req.attachments),
              // 派活全用**同一份**模版（任务 / 定时任务 / 编排的每个节点，含把关者）。
              // ⚠️ 2026-11（D131）：这里原来还有一个"编排用 `migrated.workflow` + 传
              //   `defaultKind = 'workflow'`（空模板回落到 # 编排任务）"的分支，随两档
              //   合并一起删了。
              template: migrated.execute,
            }, mode)

      // ★ 全文进日志，**不截断**。
      //
      //   使用者投诉过「日志打印不完整，导致我不知道第一句话到底是什么」。
      //   这是那次 run 的输入本身——唯一不可变的事实；截断它等于把
      //   "它被交代了什么"变成要去别处拼的东西。
      // ★ 审计里的"输入哈希"要哈希**真正投递出去的那段文本**（就是这一段），
      //   而不是 `req.prompt`。改版前哈希的是 `req.prompt`——对审核 run 来说
      //   那甚至是**没被送出去**的那句指令，于是哈希与输入对不上，
      //   "可追溯"就成了空话。
      // 口径只有一处：`deliveredBytes()`（两块 + 一个不会出现在文本里的分隔符）
      const deliveredHash = createHash('sha256').update(deliveredBytes(delivery), 'utf8').digest('hex')

      /**
       * ★ 分批第 240 批：把**真的带进去了的那几条**记一次账（`useCount` / `lastUsedAt`）。
       *
       * 位置在投递之后：那一段文本已经拼好了，说明它们确实会进上下文。
       * `pickedMemoryFor` 与第一句话里用的是**同一个纯函数、同一份预算**，所以
       * "记了账的"与"进了文本的"是同一批（不会出现"记了三条例，带进去两条"）。
       * 记账失败不打断 run（`recordMemoryUse` 自己吞掉错误）。
       */
      const usedMemory = pickedMemoryFor(memoryItems)
      if (usedMemory.length > 0) {
        await recordMemoryUse(this.#deps.store, usedMemory)
      }

      /**
       * ★ 日志要说清**用哪一档投递的**（同一个模版在两个 runtime 上形状不同，
       *   而"两边都不报错"是这个仓库被咬过三次的形状）。
       */
      // ★ 分批第 74 批：A 档有**两条**通道，日志必须说清走的是哪条——
      //   否则"①② 到底每轮重发还是挂在线程上"只能靠翻适配器代码才知道。
      const threadChannel = runtime.descriptor.threadInstructions?.param ?? null
      /*
       * ★★★ D363：**这个 runtime 会不会在输入点把正文回显出来**（codex 会：`thread/start`
       *   的指令与 `turn/start` 的 input 都有专门一行原文；claude / generic 不会）。
       *   决定了"开头还要不要那份块原文"——见下面那段长注释。
       */
      const echoesAtInputPoint = runtime.descriptor.kind === 'service'
      // ★ D363：任务块直接留给收尾写摘要（不再从日志里捞，见 `#taskBlocks` 的说明）
      this.#taskBlocks.set(runId, delivery.blocks.task)
      const modeLabel =
        delivery.mode === 'A'
          ? threadChannel === null
            ? `投递档 A：① 设定走系统提示（${delivery.system.length} 字符，每轮重发），② 任务走用户消息`
            : `投递档 A：① 设定走线程级指令（${delivery.system.length} 字符，建线程时一次），② 任务走用户消息`
          : `投递档 B：两块合成一段（${delivery.user.length} 字符）`
      /*
       * ★★★ D364（"3 行 感觉也不需要"）：**service 形状不再打这一行**。
       *
       *   它的作用是"说清用哪一档投递、各多少字符"；而 codex 的每次输入都在日志里
       *   逐帧写着（`→ thread/start（… 线程级指令 177 字符）`、`→ turn/start（… 6 字符）`），
       *   这一行纯属重复。cli 形状的 runtime 仍然要打——它们的正文不进 JSON-RPC 帧，
       *   这一行是"用哪一档"的唯一出处。
       */
      if (!echoesAtInputPoint) {
        // ★ D364：cli 形状没有帧、也就没有 cwd ⇒ 这一行必须打（解释语在 submit() 那边
        //   对"不寻常来源"另有一句，这里只报位置）
        if (run.workDir !== null) await this.#note(runId, `工作目录：${run.workDir}`)
        await this.#note(
          runId,
          req.subject.type === 'conversation'
            ? `这一轮是对话：交给 CLI 的就是使用者那句话（${delivery.user.length} 字符，没套任何模版）｜${modeLabel}`
            /*
             * ⚠️ D333：这里原来还有一档 `subject.type === 'skill-draft'`（"这一轮是沉淀"）。
             *   沉淀退场 ⇒ 没有 run 会带着这个类型产生（协议枚举留着只为读历史记录），
             *   那一档日志**永远不会打印**，删掉。
             */
            : `第一句话（${modeLabel}，以下就是交给 CLI 的全部内容）：`,
        )
      }
      // ★ 三块**分开、带名字**进日志（2026-09 的决定；使用者投诉过"只看到框架和
      //   身份、看不到任务"——A 档 ③ 是一条无标签的单行，夹在状态行里认不出来）。
      //   与 B 档（两块合成一段时本来就用 `===== N =====`）同一套标签：日志不
      //   分档长得一样，头行说明投递档位。块名与顺序来自 `BLOCK_LABELS` /
      //   `BLOCK_ORDER`（first-sentence.ts 的单一出口），改名只动那一处。
      //
      // ⚠️ 展示归展示、投递归投递：这里记的是三块**分开**的原文，而真正交给 CLI
      //   的仍是 system/user 两块（见头行）。审计哈希照旧只认 `deliveredBytes()`，
      //   与这三条日志无关。
      /*
       * ★★★ D363（使用者："A 留第二遍，开头那个也不需要"）：**开头不再打块原文**。
       *
       * 原来这里按 `BLOCK_ORDER` 把两块各自带标签打一遍，而它们在**真正的输入点**
       * （codex 的 `thread/start` / `turn/start`）又被原样打一遍——同一段文字在一条 run
       * 的日志里出现两次，占 status 字节的 51%（60 条 run 量到 426 KB / 829 KB）。
       *
       * 现在留**输入点那一遍**（它是"真的发出去了"的证据，还带逐字比对），开头只留
       * 上一行那句"投递档 + 去向"。
       *
       * ⚠️ **例外：cli 形状的 runtime 仍然在这里打**。它们的正文不进 JSON-RPC 帧：
       *   · claude：prompt 走 stdin 的 stream-json，适配器不回显；
       *   · generic：prompt 是命令行参数（在 `命令行：` 那行里，但和 flag 糊在一起）。
       *   对这些 runtime 删掉这一遍 = **日志里再也看不到"它被交代了什么"**，
       *   而那正是 D29 立下的硬约束。所以判据是"这个 runtime 会不会在输入点回显"。
       */
      if (!echoesAtInputPoint) {
        for (const key of BLOCK_ORDER) {
          const block = delivery.blocks[key]
          if (isBlankBlock(block)) continue
          await this.#note(runId, `${blockBanner(key)}\n\n${block}`)
        }
      }

      await store.transitionRun(runId, 'dispatched', 'running', { startedAt: this.#now() })
      registry.emit(runId, { t: 'status', status: 'running', at: this.#now() })

      // ★ 会话恢复（FR-CLI-06）。
      //
      //   在此之前这里是写死的 `resumeSessionId: null`——也就是说**平台
      //   从来不恢复会话**，尽管两个适配器、描述表、以及"恢复被拒"的探测
      //   全都实现好了。整条能力差最后这一段接线。
      //
      //   恢复与否**由描述表的 sessionState 决定**，不是由"有没有 sessionId"
      //   决定：一个 `'unknown'` 的 runtime（没验证过有没有会话）即便历史里
      //   留了个 sessionId，也不该拿去恢复——那是在替真实 CLI 回答一个
      //   我们答不上来的问题。
      const resume = await this.#resolveResume(req, run, runtime.descriptor)
      // ★ 会话是"接着上次说"还是"从头开始"，是理解产出的一等事实。
      //   原来只有**被拒/无法判断**时才有话，正常路径上完全看不出来。
      await this.#note(
        runId,
        `会话：${resume.sessionId ? `恢复 ${resume.sessionId}` : '全新开始'}——${resume.reason}`,
      )

      // ★ 命令行与 stderr 进日志（方便 debug）。
      //
      //   命令行的**脱敏**走 domain 的 `redactArgv` —— 与审计记录用的是
      //   同一份实现。适配器依赖不到 domain，所以由它上报事实、这里负责
      //   脱敏：安全逻辑只有一份，不会漂。
      let stderrLines = 0
      let stderrTruncated = 0
      /** ★ D362：被"只留错误类"这条规则收起来的行数（跑完汇总成一条）。 */
      let stderrSuppressed = 0
      // ══════════════════════════════════════════════════════════════════
      // ★ agent 的**模型**与**环境变量**：在这里解析，不在各个调用点传
      // ══════════════════════════════════════════════════════════════════
      //
      // 这两个值原来被写死成 `model: null` 与 `env: {}`。而 agent 上明明有
      // 这两个字段，界面上「模型」还是可填的（AgentDetail）：
      //
      //   - 使用者填了模型 → 存进库 → 界面上显示出它 → **执行时被丢掉**，
      //     CLI 永远用它自己的默认模型。填 `claude-opus-4` 跑的还是默认那个，
      //     而且**不会报错**；
      //   - `argv.ts` 里 `--model` 的拼装、后端里的透传**全都实现好了**，
      //     只差这里把值取出来。
      //
      // 解析放在执行器里而不是各调用点，理由与工作目录同源（见 `submit` 里
      // 那段）：提交 run 的路径有五条（页面建任务、动作派生、自动串接审核、
      // 重试、报告摄取），任意一处忘了带就会被静默丢掉——**而这正是已经发生的事**。
      /*
       * ★ D364：攒着"出站那一行"，等回执到了合成一行打（`→ method（…） · 成功 72ms`）。
       *   `flushPendingRpc` 在收尾兜底——回执没来（进程死了 / 超时）也必须把
       *   "发出去了什么"留在日志里，那是排查时最要紧的一行。
       */
      /**
       * ★ D368：**这一次调用的那一行**（`→ thread/start（…）`）。正文帧到达时才打——
       *   `turn/start` 的调用行与它的正文是**两个帧**（先 headline、后 payload），
       *   攒着才能打成一整块"调用 + 参数值"。
       */
      let pendingCall: string | null = null
      /** 有没有"已出站、还没回执"的调用（收尾时用它补一句"没收到回执"）。 */
      let pendingCallSeen = false

      /**
       * ★ D368：把一帧的正文取出来（没有正文 ⇒ null）。
       *
       * 两种：`sentSystemText`（`thread/start` 的 `baseInstructions`，也就是 ① 设定）与
       * `sentText`（`turn/start` 的 `input[0].text`，也就是 ② 任务）。
       * 正文**原样**打，不加 `=====` 横幅——横幅是"丑"的主要来源（使用者原话）。
       */
      const payloadBodyOf = (note: {
        sentText?: string
        sentSystemText?: string
      }): string | null => {
        if (note.sentSystemText !== undefined) return note.sentSystemText
        if (note.sentText !== undefined) return note.sentText
        return null
      }

      /**
       * ★ D368：正文与投递的那一份**不一致**时才给一行警告（一致是常态，不必每轮念）。
       */
      const mismatchWarningOf = (note: {
        sentText?: string
        sentSystemText?: string
      }): string | null => {
        const part = note.sentSystemText !== undefined ? 'system' : 'user'
        const declared = part === 'system' ? delivery.system : delivery.user
        const sent = note.sentSystemText ?? note.sentText ?? ''
        const verdict = verifySentText(declared, sent, part)
        return verdict.identical ? null : verdict.headline
      }

      /** 收尾兜底：出站了但没收到回执 ⇒ 说一句（"发出去了什么"不能消失）。 */
      const flushPendingRpc = async (): Promise<void> => {
        if (!pendingCallSeen) return
        const method = pendingCall === null ? '最后一次调用' : pendingCall
        await this.#note(runId, `${method} · ⚠️ 没有收到回执`)
        pendingCall = null
        pendingCallSeen = false
      }
      const session = await runtime.backend.execute({
        // ★ 发的是**组装好的第一句话**，不是原始的 req.prompt：身份、材料、
        //   技能清单、护栏、判决契约都在里面（见 `first-sentence.ts`）。
        prompt: delivery.user,
        // ★ ①② 两块单独送（只在该 runtime 声明支持时；`delivery.system` 为空
        //   就表示走的是 B 档，两块已经在 user 里了）
        ...(delivery.system === '' ? {} : { systemPrompt: delivery.system }),
        workDir: run.workDir!,
        // 使用者在这个 agent 上选的模型。留空 = 用 CLI 自己的默认（CLI 支持
        // "不给这个参数"这个语义，所以 null 是**如实**表达，不是兜底）
        model: agentConfig?.model ?? null,
        maxTurns: req.limits.maxTurns,
        resumeSessionId: resume.sessionId,
        ...(prepared?.runtimePermissionMode === undefined
          ? {}
          : { runtimePermissionMode: prepared.runtimePermissionMode }),
        // ★ D77：workspace 关掉 WebSearch 时把 WebSearch/WebFetch 禁掉（服务端
        //   工具在第三方端点会幻觉）。缺省（没这个字段 / 老数据）= 开 = 不禁。
        disallowOptionalTools: workspace?.webSearchEnabled === false,
        // agent 的自定义环境变量。后端是 `{...process.env, ...opts.env}`，
        // **合并**而不是替换——所以给 `{}` 与不给都不影响 CLI 拿到 PATH
        //
        // ★ D78：claude 的 `CLAUDE_CONFIG_DIR` 在这里注入（指向受管配置
        //   目录，见上面的隔离块）。平台最后写 → 覆盖 agent 自己同名 env
        //   ——隔离是平台强制的，不能由 agent 自定义环境变量关掉。
        //   ★ codex 的 `CODEX_HOME` 同款注入（D78 的 codex 版）。
        env: {
          ...(agentConfig?.env ?? {}),
          ...(prepared?.env ?? {}),
          /**
           * ★ 分批第 64 批：**一份**取值（`syncRuntimeConfig()` 算出来的），不再按 runtime 各写一行——
           * 两行分开写时的失败模式是"claude 加了新 env、codex 那行忘了加"。
           */
          ...(runtimeConfigEnv ?? {}),
          AGENTDECK_PLATFORM_READ_ROOTS:
            platformManagerReadRoots.length === 0 ? '' : JSON.stringify(platformManagerReadRoots),
          AGENTDECK_EXTERNAL_PATH_POLICIES:
            externalPathPolicyEnv(externalPathPolicies),
        },
        ...(prepared && prepared.managedAppend.length > 0
          ? { managedAppend: prepared.managedAppend }
          : {}),
        /**
         * ★ 分批第 44 批：把 service 形状 runtime 的 JSON-RPC 摘要写进运行日志。
         *
         * 使用者报过「日志里有『命令行：/opt/homebrew/bin/codex app-server --stdio』，
         * 后面应该有发给它的命令，没有打印出来」——cli 形状的"命令行"顺带把第一句话
         * 显示出来了，而 codex 的内容全在 JSON-RPC 帧里、走 stdin，日志里一个字节都没有。
         *
         * 这里只落两件事：① 帧摘要（方法名 + 关键字段 + 耗时）；
         * ② `turn/start` 的**正文**与上面「第一句话」逐字比对的结果。
         * 一致就一行话；**不一致才打全文**——那才是需要全文的异常现场。
         */
        onRpcFrame: (note) => {
          /*
           * ★★★ D368（使用者给了目标形状："thread/start 变成一行，就像一个函数调用一样；
           *   时间或许不重要也可以不要了"）：
           *
           * ```
           * → thread/start（cwd=…，model=（CLI 默认），approvalPolicy=never）
           *
           * <正文：就是这次调用带的那个参数>
           * ```
           *
           * 三条规矩：
           *   ① **一次调用 = 一行**（`method（参数, 参数）`），正文**紧跟在它下面**，
           *      中间一个空行——"调用 + 它的参数值"，与读一个函数调用一致。
           *   ② **成功不打回执**（成功是常态）；**失败单独一行** `← method 失败（Nms）：…`
           *      ——失败时才需要耗时与原因。
           *   ③ 正文与投递的那一份**不一致**时才补一行警告（一致是常态，不必每轮念一遍）。
           *
           * ⚠️ 回执一直不来（进程死了 / 超时）时，收尾补一句"没有收到回执"——
           *    "发出去了但没回"是最要紧的现场（见 `flushPendingRpc`）。
           */
          if (note.direction === 'out') {
            if (note.quiet !== true && note.headline !== '') pendingCall = `→ ${note.headline}`
            pendingCallSeen = true
            const body = payloadBodyOf(note)
            if (body === null) {
              // 没有正文：调用行立刻打（参数本身就是全部信息）
              if (note.quiet !== true && note.headline !== '') {
                void this.#note(runId, `→ ${note.headline}`)
                pendingCall = null
              }
              return
            }
            /*
             * 有正文：调用行 + 空行 + 正文，合成**一条**消息（读起来是"调用与它的参数值"）。
             *
             * ★★ D369（使用者："turn/start 同理去改呀"）：`thread/start` 是**一个帧**带
             *   调用行 + 正文，`turn/start` 是**两个帧**（先 headline、后 payload）。
             *   所以正文帧到达时 `pendingCall` 可能已经是 null（调用行已经打过了）——
             *   那一支只打正文，不能再补一行"（见正文）"。
             */
            if (pendingCall !== null) {
              void this.#note(runId, `${pendingCall}\n\n${body}`)
              pendingCall = null
            } else {
              void this.#note(runId, body)
            }
            const warn = mismatchWarningOf(note)
            if (warn !== null) void this.#note(runId, warn)
            return
          }
          // 回执：成功不打；失败单独一行（耗时与原因只有这时才有用）
          if (note.headline.startsWith('失败')) {
            void this.#note(runId, `← ${note.method} ${note.headline}`)
          }
          pendingCall = null
          pendingCallSeen = false
        },
        onCommandLine: ({ argv, sandboxDescription }) => {
          actualArgv = argv
          void this.#note(runId, `命令行：${redactArgv(argv).join(' ')}`)
          // ★ 沙箱状态单独一行，**由后端如实上报**而不是从命令行反推。
          //
          //   只报命令的话，日志里一条 `claude -p …` 看过去分不清
          //   "沙箱没开"还是"沙箱开了但没生效"——两者的排查方向完全不同。
          void this.#note(runId, `沙箱：${sandboxDescription}`)
        },
        onStderrLine: (line) => {
          const text = line.trimEnd()
          if (text === '') return
          /*
           * ★★ D362：**只留看得出有事的行**。其余按行数计数，跑完汇总成一条
           *   （"另有 N 行"），不静默丢——静默丢会让人以为它只说了这些。
           */
          if (!STDERR_KEEP.test(text)) {
            stderrSuppressed += 1
            return
          }
          if (stderrLines < MAX_STDERR_LOG_LINES) {
            stderrLines += 1
            void this.#note(runId, `stderr: ${text}`)
          } else {
            // 静默截断会让人以为"它只说了这些"——所以数着并明说
            stderrTruncated += 1
          }
        },
        ...(
          prepared?.sandbox
            ? {
                sandbox: {
                  ...prepared.sandbox,
                  extraWritableDirs: [
                    ...(prepared.sandbox.extraWritableDirs ?? []),
                    ...(managedRuntimeHome === null ? [] : [managedRuntimeHome]),
                  ],
                },
              }
            : this.#deps.sandbox
              ? { sandbox: this.#deps.sandbox }
              : {}
        ),
      })

      let sessionCancellation: Promise<void> | null = null
      const cancelSession = (): Promise<void> => {
        sessionCancellation ??= session.cancel()
        return sessionCancellation
      }
      this.#running.set(runId, { cancel: cancelSession })
      if (registry.get(runId)?.cancellationRequested === true) await cancelSession()

      if (stderrTruncated > 0) {
        await this.#note(
          runId,
          `（stderr 还有 ${stderrTruncated} 行没有写进日志——上限 ${MAX_STDERR_LOG_LINES} 行，` +
            `完整内容见运行记录里的失败信息或本地重跑）`,
        )
      }
      if (stderrSuppressed > 0) {
        await this.#note(
          runId,
          `（stderr 另有 ${stderrSuppressed} 行普通日志没有写进运行日志——只留 error / failed 这类）`,
        )
      }

      // ★ 空闲看门狗（FR-RUN-08）。
      //
      //   `limits.timeoutMs` 此前是**接受但完全忽略**的参数。现在把它接上，
      //   而且按需求的原意做成**空闲**超时而不是墙钟超时：
      //   耗时长不等于出问题，卡住才是。
      //
      //   ★ 调用方没给（`null`）⇒ 用平台默认（`DEFAULT_IDLE_TIMEOUT_MS`）。
      //     实测踩过"CLI 的后台任务吊住会话、run 永远 running"的静默卡死，
      //     而界面从来不发 timeoutMs——缺省值就是那道兜底（见那个常量的说明）。
      let idleTimedOut = false
      const idleTimeoutMs = req.limits.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
      /*
       * ★★ D362：空闲上限**不再单独占一行**，而是并进上面那条「环境」行
       *   （`idleFactOf`）——它本来就是"这台机器怎么配的"的一部分。
       *   值仍然每轮都写出来：卡死兜底是安全事实，不能因为省字而消失。
       */
      watchdog =
        startIdleWatchdog({
          session,
          idleTimeoutMs,
          onIdle: (idleMs) => {
            idleTimedOut = true
            // 先记下来再取消：取消会让消息流结束，走到下面的失败分级时
            // 需要知道"这次失败是我们主动掐的"，而不是 CLI 自己挂了。
            this.#deps.onWarn?.(
              `run ${runId} 已空闲 ${Math.round(idleMs / 1000)} 秒（上限 ${Math.round(idleTimeoutMs / 1000)} 秒），判定卡住并终止`,
            )
            void session.cancel().catch(() => undefined)
          },
        })

      let collected = ''
      for await (const message of session.messages) {
        if (message.type === 'text') collected += `${message.content}\n`
        const event = registry.emit(runId, {
          t: 'message',
          message: {
            type: message.type,
            tool: message.tool ?? null,
            content: message.content,
            input: message.input ?? null,
            output: message.output ?? null,
            outputTruncated: message.outputTruncated ?? false,
            at: this.#now(),
          },
        })
        if (event?.t === 'message') await store.appendRunMessage(runId, event.message)
      }

      const result = await session.result
      watchdog?.stop()
      // ★ D364：回执没来的那些出站帧也要留在日志里（"发出去了什么"是最要紧的现场）
      await flushPendingRpc()

      // ★ 退出码也进日志：它是"进程到底怎么结束的"最直接的证据，
      //   而原来它只在失败时以一句话的形式出现
      /*
       * ★★ D363（使用者："B 按你建议"）：退出码与用量**并成一行**。
       *
       *   原来这是两条（`进程结束：status=… 耗时 N 秒` 与 `用量：输入 … / 输出 …`），
       *   而它们本来就是"这一次怎么收尾的"同一件事的两半。合并后仍以
       *   `进程结束：` 开头——那个锚点在判据里用着，且它是最自然的行首。
       */
      const usageFact = result.usage
        ? `${String(result.usage.inputTokens)}→${String(result.usage.outputTokens)} token` +
          ` · $${(result.usage.costUsdMicros / 1_000_000).toFixed(4)}` +
          `（${result.usage.costSource === 'provider' ? 'CLI 上报' : '本地估算'}）`
        : '用量：CLI 没有报告（界面上的用量会是空的，那不是平台漏记）'
      await this.#note(
        runId,
        // ⚠️ `status=` 这个前缀有判据在用（`waitForText(/进程结束：status=/)`），别改
        `进程结束：status=${result.status}` +
          (result.exitCode !== undefined && result.exitCode !== null
            ? ` exitCode=${result.exitCode}`
            : '') +
          ` · ${Math.round(result.durationMs / 1000)} 秒 · ${usageFact}`,
      )
      if (result.usage) registry.emit(runId, { t: 'usage', usage: result.usage })

      // ★ 「恢复被拒绝」必须与「无法判断」分开报（FR-CLI-06）。
      //
      //   `resumeRejected === undefined` 的含义是**测不出来**，不是"没被拒"。
      //   把这两者混起来，会让"恢复其实没生效"看起来像"恢复得很好"——
      //   而 agent 是在**没有上文**的情况下继续干活的，产出会悄悄跑偏。
      if (resume.sessionId !== null) {
        if (result.resumeRejected === true) {
          this.#deps.onWarn?.(
            `run ${runId} 的会话恢复被 CLI 拒绝（${runtime.descriptor.key}）：` +
              `这次执行缺少上文，产出可能与预期不符`,
          )
          await store.appendInboxItem({
            id: ulid(),
            workspaceId: run.workspaceId,
            type: 'run.resume_rejected',
            severity: 'attention',
            title: '会话恢复被拒绝，这次执行缺了上文',
            body:
              `CLI 明确拒绝了恢复会话 ${resume.sessionId}。` +
              `本次 run 是在没有前文的情况下跑的，结论未必接得上。`,
            issueId: run.subject.type === 'issue' ? (run.subject.id as Issue['id']) : null,
            runId,
            read: false,
            createdAt: this.#now(),
          })
        } else if (result.resumeRejected === undefined) {
          // 各 runtime 的判定能力不同（cli 形状看描述表；service 形状由适配器
          // 声明）——这个 undefined 是**不可信的**，不能当成"恢复成功"
          this.#deps.onWarn?.(
            `run ${runId} 请求了会话恢复，但 ${runtime.descriptor.key} 无法判断` +
              `是否被拒绝——不能当成"恢复成功"`,
          )
        }
      }

      /*
       * ★ 跑完之后平台顺手要做的账（目前只有一件：起草 run ⇒ 登记版本）。
       *
       * ⚠️ 钩子抛错**不能让执行本身变成失败**（它已经跑完了），但必须可见——
       *   账没记上的后果是"下一版接不上上一版"，而那个症状出现在很远的地方。
       */
      if (result.status === 'completed') {
        try {
          await this.#deps.onRunFinished?.(run)
        } catch (err) {
          this.#deps.onWarn?.(`run ${runId} 的收尾钩子失败：${String(err)}`)
        }
      }

      // ★ 先清理自己的痕迹，**再**去串接审核。
      //
      //   反过来（先串接、后清理）会开一个真实的窗口：审核 run 是**并发**开始的
      //   （`submit` 受理后立刻跑，不等人），它会把同一个目录里的上下文块换成
      //   自己那份——而这时执行 run 才走到清理，就可能把审核的块摘掉。
      //   顺序调过来之后，审核 run 拿到的是一间已经收拾干净的工作目录。
      await cleanup()

      /*
       * ★★★ D372（使用者查完之后的决定："A：聊天不再写 .agentdeck/rounds + B：任务侧一起停掉"）：
       *
       * **`<工作目录>/.agentdeck/rounds/` 整个停写。** 原来这里在 run 正常跑完后落两份文件
       * （`<轮次>-task.md` = 这一轮收到的任务、`<轮次>-result.md` = 这一轮的产出），理由是
       * "人要看上次那一版写了什么、编排要读上一轮的产出"。查下来**这两个理由都不成立**：
       *
       *   · **没有读者**：`grep` 全仓库没有任何代码读它们；唯一的读者曾是**审核 run**
       *     （用文件引用当材料代替内联），而审核随 D122–D129 退场了。
       *   · **对聊天完全重复**：那两份内容就是 db 里的 `ChatTurn.userText` 与
       *     `turn.output`（气泡、结果摘要用的都是 db 那份）。
       *   · **"多轮不覆盖"从未生效**：轮次 = `chainDepth + 1`，而聊天每轮 `chainDepth` 恒 0
       *     ⇒ 永远写 `1-task.md` / `1-result.md`，**每轮覆盖**。真机上 152 个工作目录
       *     全是这两个文件（合计 ~2.2 MB）。
       *
       * ⚠️ 存量文件**不删**（使用者选"先不动"）：那是磁盘上的历史，删它要单独点头。
       *    工作目录里从此**不再有平台自己写的文件**（`attachments/` 除外——那是这一轮
       *    递进来的材料，见 attachments.ts）。
       */

      // ══════════════════════════════════════════════════════════════
      // ★ 被使用者取消的 run 不能记成 infra_error
      // ══════════════════════════════════════════════════════════════
      //
      // 取消会让会话以"失败"收场，于是失败分级把它归到 `infra_error`——
      // 而那是"环境坏了"的意思。**错误原因指向了完全错误的地方**：
      // 有人会去查 CLI 装没装好、权限对不对，而真相是"你（或某个脚本）
      // 点了取消"。
      //
      // 取消是**使用者的动作**，就该记成使用者的动作：状态 `cancelled`、
      // 原因 `cancelled_by_user`。审计与看板上这是两个完全不同的问题。
      const cancelledByUser = registry.get(runId)?.cancellationRequested === true
      if (cancelledByUser) {
        await cleanup()
        // ⚠️ 这里原来传的是 `null`：**原因码没被写下去**，于是
        //    `cancelled_by_user` 这个枚举成员在生产代码里从来没有出现过，
        //    而紧挨着的注释却写着"原因 `cancelled_by_user`"——注释与实现对不上。
        //    状态 `cancelled` 已经表达了大部分意思，但原因码是给程序看的
        //    （分级、统计），空着等于让下游去猜。
        /*
         * ★★ D491（使用者报的那条：**暂停之后忘了之前的沟通**）：
         *   这里原来**不传 sessionId**，于是被取消的 run 记录里 `sessionId` 恒为 null。
         *   而下一条 run 靠 `resumeFromRunId` → 上一条的 `sessionId` 接上文 ⇒
         *   一次暂停就把整个对话的上文永久切断：日志只说"上一次 run 没有留下
         *   sessionId，无从恢复"，看起来像 CLI 的问题，其实是平台丢了一个**它早就知道**
         *   的 id（这一轮要么是恢复别人、要么 CLI 已经报过 thread/start 的回执）。
         *
         *   `result.sessionId ?? resume.sessionId`：优先用 CLI 这次报的（可能是新会话），
         *   没有就用这次**本来就在恢复**的那个——取消不改变"这次对话在哪个会话里"。
         */
        await this.#finish(
          runId,
          'cancelled',
          null,
          {
            reason: 'cancelled_by_user',
            message: '使用者取消了这次执行',
          },
          result.usage ?? undefined,
          result.sessionId ?? resume.sessionId ?? undefined,
        )
        return
      }

      /*
       * ★ 审计：**每次执行收口都落一条**（成功与失败都落）。
       *
       * 位置在这里而不是更早：此刻 `actualArgv`（后端如实上报的那条）与终态
       * 都已确定；而 `#finish` 之后 `run` 的状态已经变了，写进去的
       * `startedAt/finishedAt` 会对不上"这次执行"本身。
       */
      await this.#appendAudit({
        run,
        req,
        descriptor: runtime.descriptor,
        backend: runtime.backend,
        modelId: result.model ?? null,
        promptHash: deliveredHash,
        argv: actualArgv,
        usage: result.usage ?? null,
      })

      if (result.status === 'completed') {
        await this.#finish(
          runId,
          'completed',
          {
            artifactRefs: [],
            summary: (result.output || collected).slice(0, 500),
            workDir: run.workDir!,
            sessionId: result.sessionId ?? null,
          },
          null,
          result.usage ?? undefined,
          result.sessionId ?? undefined,
        )
      } else {
        await this.#finish(runId, 'failed', null, {
          // ★ 空闲超时要用它自己的原因码，不能混进 infra_error：
          //   "卡住了"与"环境坏了"的处置完全不同（前者该看看 agent 在等什么，
          //   后者该去查 CLI 装没装好）。`idle_timeout` 这个枚举值本来就在，
          //   一直没人产生它。
          reason: idleTimedOut
            ? 'idle_timeout'
            : result.exitCode === 0
              ? 'agent_error'
              : 'infra_error',
          message: idleTimedOut
            ? `已空闲超过 ${Math.round((req.limits.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS) / 1000)} 秒没有任何输出，判定卡住并终止`
            : (result.error ?? '运行失败'),
        },
          // ★ 分批第 73 批：失败也把**用量与会话 id** 记下来。
          //
          //   这两个参数原来只有成功分支传，于是失败 run 的 `sessionId` 恒为 null——
          //   而"接着上次说"（聊天下一轮 / 任务重试 / 返工）全部靠
          //   `resumeFromRunId` → 上一条 run 的 `sessionId`。后果：**一次失败就把
          //   上下文永久切断**，下一轮从零开始，日志只写"上一次 run 没有留下
          //   sessionId，无从恢复"——像是 CLI 的问题，其实是平台把 CLI 已经报给
          //   我们的 id 丢了。（Windows 上先被发现，因为那边 run 更容易失败。）
          //
          //   用量同理：失败不等于没花钱，CLI 报了就记账（不报就是 undefined，不编）。
          result.usage ?? undefined,
          result.sessionId ?? undefined,
        )
      }
    } catch (err) {
      // ⚠️ 这里原来**一律**记 `infra_error`。而"注入失败"（同名技能撞车、
      //    技能超过大小上限）是**使用者自己就能修好**的问题：改个目录名、换个小点
      //    的技能。把它记成"环境/基础设施问题"，会把人往查 CLI 与权限的方向带
      //    ——`injection_failed` 这个枚举成员因此从没被写过。
      //
      // ⚠️ 这里原来还有第三个分支 `ToolCollisionError`（工具包撞上使用者的同名
      //    目录）。工具注入撤掉之后那个错误类不存在了，一并删掉。
      const isInjection =
        err instanceof SkillCollisionError ||
        err instanceof SkillTooLargeError ||
        // ★ D530：subagent 定义撞上使用者/别的智能体的同名文件——与技能同一类
        //   "使用者自己就能修好"（改个名/移走），所以同样记 `injection_failed`
        err instanceof SubagentCollisionError
      await this.#finish(runId, 'failed', null, {
        reason: isInjection ? 'injection_failed' : 'infra_error',
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      // 兜底停表：`finally` 是唯一能保证走到的位置。漏掉的后果不是"少停一个
      // 定时器"，而是**进程里留着一个永不结束的定时器**——它会拖住事件循环，
      // 让测试进程与使用者退出都卡住，而症状出现在离原因很远的地方。
      watchdog?.stop()
      // 兜底：失败路径同样不能在使用者目录里留下痕迹（FR-CLI-27/29）
      await cleanup()
      this.#running.delete(runId)
      if (lockHeld) locks.release(run.workDir!, taskId, runId)
      semaphore.release()
    }
  }

  /**
   * 给这条 run 落一条**审计记录**。
   *
   * ══════════════════════════════════════════════════════════════════
   * ★ 2026-11（D125）：审计的写入点从"审核收口"搬到了"每次执行收口"
   * ══════════════════════════════════════════════════════════════════
   *
   * 在这之前，**唯一**写审计的地方是 `ReviewCoordinator`（审核 run 收口时）。
   * 审核 run 与判决一起退场之后，那条路没有了——如果就这么删，审计链会**整根
   * 消失**：磁盘上不再产生任何 `AuditRecord`，而"这次到底怎么跑的"（runtime /
   * CLI 版本 / 实际命令行 / 输入哈希 / 模型 / 用量）就再也查不到了。
   *
   * 审计回答的从来不是"判决是什么"，而是**这条 run 是怎么跑起来的**——那是执行
   * 自己的事实，所以它该挂在执行收口这里。审核只是当时顺手写在了一起。
   *
   * ⚠️ 几条从旧实现里**一字不改**带过来的纪律（它们都是踩出来的）：
   *   · **不许写死** runtime / cliVersion / argv。写死不是"空着"，是**说错了**：
   *     换一个 runtime，审计仍然声称用的是 claude，而审计是事后唯一的依据；
   *   · **模型**记 CLI 自己报告的那个；它不报告就空着——宁可空着，也不要拿请求值
   *     顶替，那会让审计看起来比事实更确定；
   *   · argv 存**原始**字符串，脱敏交给 `buildAuditRecord`（`redactArgv` 只有一份，
   *     在 domain 里）；
   *   · 失败也要落审计。"没跑成"同样是"发生过的事"，而且是最需要复盘的那一类。
   */
  async #appendAudit(input: {
    run: Run
    req: SubmitRunRequest
    descriptor: RuntimeDescriptor
    backend: AgentBackend
    modelId: string | null
    promptHash: string
    argv: readonly string[]
    usage: TokenUsage | null
  }): Promise<void> {
    const { store } = this.#deps
    try {
      const audit = buildAuditRecord({
        workspaceId: input.run.workspaceId,
        runId: input.run.id,
        subject: input.run.subject,
        inputBlobRefs: [],
        skillRefs: (input.req.skills ?? []).map((s) => s.ref),
        runtimeDescriptorKey: input.descriptor.key,
        cliVersion: await this.#cliVersion(input.descriptor, input.backend),
        modelId: input.modelId,
        promptHash: input.promptHash,
        argv: input.argv,
        /* 审计的这一栏服务历史：旧记录里可能非空（那个年代判决会触发动作）。 */
        verdictId: null,
        actionIds: [],
        queuedAt: input.run.queuedAt,
        startedAt: input.run.startedAt,
        finishedAt: this.#now(),
        usage: input.usage,
      })
      await store.appendAudit(audit)
    } catch (err) {
      // 审计写不进去**不能让 run 变成失败**（它已经跑完了），但必须可见：
      // 一条悄悄丢掉的审计，比没有审计更糟——它让人以为"那次没发生什么"。
      this.#deps.onWarn?.(`run ${input.run.id} 的审计落库失败：${String(err)}`)
    }
  }

  /*
   * ⚠️ 2026-11（D125）：这里原来是 `#handleReview`——把一条 review run 的输出交给
   *   `ReviewCoordinator` 收口成判决（解析 → 校验 → 分流 → 写判决与审计）。
   *   审核 run 与判决一起退场 ⇒ 这个方法整体删（审计搬进了 `#appendAudit`，见上）。
   */


  /**
   * ★★★ D363：**这次 run 的 ② 任务块原文**（执行期算好，收尾时直接写进结果摘要）。
   *
   * 为什么不再从日志里反着捞（`taskBlockOf(messages)`）：
   *   · D363 之后"开头那份块原文"只在 cli 形状的 runtime 上才有了，service 形状
   *     （codex）的日志里**没有** `===== ② 任务 =====` 这个锚点——继续捞会捞到空；
   *   · 更重要的是：`taskBlock` 是**功能数据**（起草页靠它显示"这一轮被交代了什么"），
   *     而 D281 的教训正是"功能数据不该靠 logs/ 反推"——日志清掉就一起变空。
   *   手上本来就有 `delivery.blocks.task`，直接传是最省也最不容易错的做法。
   */
  readonly #taskBlocks = new Map<RunId, string>()

  async #finish(
    runId: RunId,
    terminal: 'completed' | 'failed' | 'cancelled',
    result: RunResult | null,
    error: RunFailure | null,
    usage?: TokenUsage | undefined,
    sessionId?: string | undefined,
  ): Promise<void> {
    const { store, registry } = this.#deps
    const run = await store.getRun(runId)

    /*
     * ★ D281：**把功能要的那几段文本落成结果摘要**（`result.json` / sqlite 的 run_outcome）。
     *
     * 为什么在这里、且只在这里：`#finish` 是 run 唯一的收尾点，此刻消息流已经写完。
     * 从此**功能读摘要，排查读流水**——清掉 `logs/` 不会再连累任务详情、对话回复、
     * 记忆整理、起草任务块。
     *
     * ⚠️ 失败了只 warn：run 已经跑完，摘要写不进去不该把它变成失败（同 `#appendAudit`）。
     */
    try {
      const messages = await store.listRunMessages(runId)
      await store.writeRunOutcome(runId, {
        finalText: lastTextOf(messages),
        taskBlock: this.#taskBlocks.get(runId) ?? null,
        toolCount: toolCountOf(messages),
        savedAt: this.#now(),
      })
    } catch (err) {
      this.#deps.onWarn?.(`run ${runId} 的结果摘要落库失败（功能不受影响，但清日志后那段文本会丢）：${String(err)}`)
    } finally {
      // ★ D363：用完即删——这张表只服务"这一次收尾"，留着就是一个没人清的泄漏点。
      this.#taskBlocks.delete(runId)
    }

    if (run && run.status !== terminal) {
      let current = run.status
      const path: Run['status'][] = []
      if (current === 'waiting_local_directory') path.push('queued', 'dispatched', 'running')
      else if (current === 'queued') path.push('dispatched', 'running')
      else if (current === 'dispatched') path.push('running')

      for (const next of path) {
        try {
          assertRunTransition(current, next)
          await store.transitionRun(runId, current, next)
          current = next
        } catch {
          break
        }
      }
      try {
        assertRunTransition(current, terminal)
        await store.transitionRun(runId, current, terminal, {
          finishedAt: this.#now(),
          ...(usage ? { usage } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(error ? { failureReason: error.reason } : {}),
          // ★ 具体原因必须和原因码一起落库：只写 `failureReason` 的话，
          //   `RunFailure.message`（CLI 的原话、退出码、stderr 尾部）在
          //   `#finish` 这一层被丢掉——界面只剩「环境坏了」，真凶永远看不见。
          ...(error ? { failureMessage: error.message } : {}),
        })
      } catch (err) {
        this.#deps.onWarn?.(`run ${runId} 终态写入失败：${String(err)}`)
      }
    }

    registry.emit(runId, { t: 'terminal', status: terminal, result, error })
    if (run && this.#deps.teamHooks) {
      try {
        await this.#deps.teamHooks.runFinished(run)
      } catch (err) {
        this.#deps.onWarn?.(`run ${runId} 的团队终态收口失败：${String(err)}`)
      }
    }
  }

  /** 取消。终止进程树（Unix 整组、Windows 进程树）。 */
  async cancel(runId: RunId): Promise<boolean> {
    const { registry, locks, store } = this.#deps
    const cancellationRequested = registry.requestCancellation(runId)

    const running = this.#running.get(runId)
    if (running) {
      await running.cancel()
      return true
    }

    const run = await store.getRun(runId)
    if (run?.status === 'waiting_local_directory' && run.workDir) {
      locks.cancelWaiting(run.workDir, runId)
      await this.#finish(runId, 'cancelled', null, null)
      return true
    }
    if (run?.status === 'queued' || run?.status === 'dispatched') {
      await this.#finish(runId, 'cancelled', null, null)
      return true
    }
    if (run?.status === 'running' && cancellationRequested) return true

    return false
  }

  /** 生成一个 ULID 形式的 runId（供测试与本地触发使用）。 */
  static newRunId(): RunId {
    return ulid() as RunId
  }

  /**
   * 关停：停收新 run、取消进行中的、等它们真的结束。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么"关闭"必须是一个屏障
   * ══════════════════════════════════════════════════════════════════
   *
   * 早先 `close()` 只关 HTTP server 与 store，**不等执行中的 run**。
   * 后果有两个，都不是理论问题：
   *
   *   - 真实使用：Ctrl-C 之后子进程还在跑、还在改工作目录里的文件——
   *     使用者以为停了，其实没有；
   *   - 测试里：`close()` 后立刻清理数据目录，撞上 `ENOTEMPTY`
   *     （运行中的 run 正往里写）。这个偶发失败曾以约 40% 的概率复现。
   *
   * 宽限期存在的理由：取消是**请求**不是保证。给了时间还结束不了的 run
   * 必须被**如实报告**，而不是无限等下去把关闭变成挂起。
   */
  async shutdown(graceMs: number = DEFAULT_SHUTDOWN_GRACE_MS): Promise<void> {
    this.#closing = true
    const deadline = Date.now() + graceMs

    for (;;) {
      const tasks = [...this.#tasks.entries()]
      if (tasks.length === 0) return

      // 反复请求取消：派生出的新 run 会被下一轮带上。
      for (const [runId] of tasks) {
        await this.cancel(runId as RunId).catch(() => undefined)
      }

      const grace = deadline - Date.now()
      await Promise.race([
        Promise.allSettled(tasks.map(([, t]) => t)),
        new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, Math.min(100, grace)))),
      ])

      if (Date.now() >= deadline) {
        const stuck = [...this.#tasks.keys()]
        if (stuck.length > 0) {
          this.#deps.onWarn?.(
            `关闭宽限期（${graceMs}ms）内仍有 ${stuck.length} 个 run 未结束：${stuck.join(', ')}`,
          )
        }
        return
      }
    }
  }
}
