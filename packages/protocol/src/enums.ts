import { z } from 'zod'

/**
 * 所有**闭合枚举**的唯一定义处。
 *
 * 约定（requirements §5、INV-18）：
 * - 枚举只在这里定义，其他包不得重复定义；
 * - 新增取值 = 改本文件 + 升协议版本，这是**刻意制造的摩擦**，
 *   逼作者想清楚"这真的是一类新东西吗"。
 */

// ─────────────────────────────────────────────────────────────
// Run
// ─────────────────────────────────────────────────────────────

/** Run 状态机（八态）。见 requirements §10.1 */
export const RunStatus = z.enum([
  'deferred',
  'queued',
  'dispatched',
  'waiting_local_directory',
  'running',
  'completed',
  'failed',
  'cancelled',
])
export type RunStatus = z.infer<typeof RunStatus>

export const TERMINAL_RUN_STATUSES = ['completed', 'failed', 'cancelled'] as const
export type TerminalRunStatus = (typeof TERMINAL_RUN_STATUSES)[number]
export const TerminalRunStatusSchema = z.enum(TERMINAL_RUN_STATUSES)

export const isTerminalRunStatus = (s: RunStatus): s is TerminalRunStatus =>
  (TERMINAL_RUN_STATUSES as readonly string[]).includes(s)

/** execute = 执行；review = 审核。两者的终止契约不同。 */
export const RunKind = z.enum(['execute', 'review'])
export type RunKind = z.infer<typeof RunKind>

/** Run 的触发来源。 */
export const RunTrigger = z.enum([
  'assignment', // 在任务页提交或继续一条任务
  'mention', // 评论里 @
  'chat', // 对话
  'team', // 多 Agent 团队消息
  'schedule', // 定时
  'directory', // 目录触发
  'webhook', // Webhook 触发
  'service', // 程序化触发服务
  'workflow', // 编排节点
  'api', // 外部 HTTP 接口
  'internal', // 平台内部的整理 / 维护任务
  'third_party', // 第三方查询取回
  'verdict_action', // 上一步判决触发的动作派生
])
export type RunTrigger = z.infer<typeof RunTrigger>

// ─────────────────────────────────────────────────────────────
// Team
// ─────────────────────────────────────────────────────────────

export const TeamStatus = z.enum(['active', 'completed', 'cancelled', 'failed'])
export type TeamStatus = z.infer<typeof TeamStatus>

export const TeamProposalStatus = z.enum(['pending', 'confirmed', 'cancelled'])
export type TeamProposalStatus = z.infer<typeof TeamProposalStatus>

export const TeamChangeStatus = z.enum(['pending', 'approved', 'declined', 'cancelled'])
export type TeamChangeStatus = z.infer<typeof TeamChangeStatus>

export const TeamTaskAccess = z.enum(['read-only', 'write'])
export type TeamTaskAccess = z.infer<typeof TeamTaskAccess>

export const TeamWorkerPermissionMode = z.enum(['inherit', 'auto', 'bypass'])
export type TeamWorkerPermissionMode = z.infer<typeof TeamWorkerPermissionMode>

export const TeamMemberStatus = z.enum([
  'provisioning',
  'idle',
  'running',
  'done',
  'error',
  'archived',
])
export type TeamMemberStatus = z.infer<typeof TeamMemberStatus>

export const TeamMemberSegmentStatus = z.enum(['provisioning', 'ready', 'retired', 'failed'])
export type TeamMemberSegmentStatus = z.infer<typeof TeamMemberSegmentStatus>

export const TeamWorktreePolicy = z.enum(['inherit', 'explicit', 'git-worktree'])
export type TeamWorktreePolicy = z.infer<typeof TeamWorktreePolicy>

export const TeamMessageKind = z.enum(['instruction', 'report', 'system'])
export type TeamMessageKind = z.infer<typeof TeamMessageKind>

export const TeamMessageOutcome = z.enum(['progress', 'done', 'failed', 'blocked'])
export type TeamMessageOutcome = z.infer<typeof TeamMessageOutcome>

export const TeamMessageDelivery = z.enum(['queue', 'steer'])
export type TeamMessageDelivery = z.infer<typeof TeamMessageDelivery>

export const TeamMessageState = z.enum([
  'held',
  'queued',
  'delivering',
  'accepted',
  'cancelled',
  'failed',
  'delivery_unknown',
])
export type TeamMessageState = z.infer<typeof TeamMessageState>

export const TeamReportBodyFormat = z.enum(['text/markdown', 'application/json'])
export type TeamReportBodyFormat = z.infer<typeof TeamReportBodyFormat>

export const DeliveryReceiptKind = z.enum([
  'create',
  'send',
  'steer',
  'interrupt',
  'queue-control',
  'archive',
])
export type DeliveryReceiptKind = z.infer<typeof DeliveryReceiptKind>

export const DeliveryReceiptOutcome = z.enum(['ok', 'queued', 'steered', 'rejected', 'unknown'])
export type DeliveryReceiptOutcome = z.infer<typeof DeliveryReceiptOutcome>

// ─────────────────────────────────────────────────────────────
/*
 * ⚠️ 2026-11（D125）：这一节原来放着判决的四个闭合枚举——
 *   `VerdictConclusion`（pass / fail / needs_human）、`ReasonCode`（19 个理由码）、
 *   `Severity`、`VerdictStatus`（生命周期）、`InvalidVerdictResolution`。
 *
 *   审核 run 与判决一起退场 ⇒ 没有判决可写，五个枚举全部删。
 *
 *   ⚠️ 但**老记录里还留着 `VerdictStatus` 的字符串**：`AuditRecord.verdictId` 指向
 *   的那条老记录（磁盘上原样躺着，没有代码再解析它），以及通知里有过的
 *   `verdict.*` 类型。删枚举不影响磁盘数据——那一段没有 reader。
 *   `ReasonCode` 最后一个成员 `human_decision` 的教训值得留一句话：**人工通过
 *   与审核者按标准通过的证据强度完全不同**，合并成一个统计口径之后，"通过率"
 *   这个数字就不再回答任何问题。
 */

// ─────────────────────────────────────────────────────────────
// Action
// ─────────────────────────────────────────────────────────────

/**
 * 动作的执行端。**由注册表决定，不由 verdict 决定**（INV-13）——
 * 这样本地动作将来迁移到远端时，不需要改动历史判决的结构。
 */
/* ⚠️ 2026-11（D123）：`ActionPlane`（'local' | 'remote'）随 `Action` 实体删掉。 */

/**
 * ⚠️ **平台不内置任何动作**（D41）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里原来是一个六项的闭合枚举，已经删掉了
 * ══════════════════════════════════════════════════════════════════
 *
 * 那六项是 `comment.create` / `issue.update_status` / `issue.add_label` /
 * `issue.create` / `issue.assign_agent` / `notify.emit`——平台的"内置动作"，
 * 实现在 daemon 的一个 `switch` 里。使用者的决定是：**全部移除**，动作只能来自
 * 装进来的工具包（`<包 slug>.<动作名>`）。
 *
 * 于是"平台能做什么"不再由平台自己规定，而由**装了哪些包**决定：
 *
 *   · 动作的定义来自工具包的清单（`ToolManifest.actions`）；
 *   · 名字的形状只有 `<包 slug>.<动作名>` 一种，**没有裸名**；
 *   · "存在不存在"由运行时按已安装的包解析（`resolveActionDefinition`）——
 *     "未声明即拒绝"这条规矩不变，只是判据从"在不在那张表里"变成"装没装"。
 *
 * ⚠️ 后果是刻意承担的：平台**不再自带**评论、改状态、打标签、建 issue、指派、
 *    发通知这六种处置能力——装什么才能做什么。而工具脚本也改不了平台自己的数据
 *    （它没有平台 API），所以若想让"审核结论落成一条评论"回来，得先给工具脚本
 *    一条受控的本地接口，或者把这类动作做成**随平台发布的标准工具包**（用同一套
 *    清单 + 脚本机制，而不是硬编码回 daemon 里）。
 */

/**
 * 第三方动作名（D40）：`<工具包 slug>.<动作名>`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么它住在 `enums.ts`，而不是和工具清单放在一起
 * ══════════════════════════════════════════════════════════════════
 *
 * 因为**用它的人比工具包多**：判决 schema（`verdict.ts` 的 `ActionRef.type`）
 * 与审核标准的白名单（`entities.ts` 的 `ReviewStandard.allowedActions`）都要
 * 接受这个形状，而这两处都**不能** import `tools.ts`——`tools.ts` 要从
 * `entities.ts` 取 `EpochMs`，反向引用会成环（模块求值时直接 TDZ 崩）。
 *
 * 名字的**形状**是契约基本件（和动作枚举放在一起），工具包的**清单**才是
 * `tools.ts` 的事。分开之后两边都只依赖 `enums.ts`，环就没了。
 */
export const NamespacedActionType = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}\.[a-z][a-z0-9-]{0,62}$/, '动作名必须是 <包 slug>.<动作名>')

/**
 * 判决与白名单里允许出现的动作名：**只有** `<包 slug>.<动作名>` 一种形状。
 *
 * ⚠️ 它**只是形状**。"这个动作到底存不存在、装没装、允不允许"是运行时的事
 *    （daemon 按工作区已安装的工具解析）——"未声明即拒绝"这条规矩不变。
 *    类型名保留 `ActionRefType`（而不是换成 `NamespacedActionType`）：判决 schema、
 *    白名单与实体的字段名说的都还是"动作引用"，与它长什么样无关。
 */
export const ActionRefType = NamespacedActionType
export type ActionRefType = z.infer<typeof ActionRefType>

/*
 * ⚠️ 2026-11（D123）：这里原来是**动作的生命周期**那一组——`ActionStatus`
 *   （proposed / auto_approved / awaiting_approval / executing / executed /
 *   failed / rolled_back / skipped）、`TERMINAL_ACTION_STATUSES` 与
 *   `isTerminalActionStatus`。`Action` 实体随动作能力退场删掉之后，它们没有
 *   任何使用对象（留一个没人能构造的联合类型，下一个人会以为它还在生效），整段删。
 */


// ─────────────────────────────────────────────────────────────
// Issue
// ─────────────────────────────────────────────────────────────

export const IssueStatus = z.enum([
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'blocked',
  'cancelled',
])
export type IssueStatus = z.infer<typeof IssueStatus>

export const IssuePriority = z.enum(['urgent', 'high', 'medium', 'low', 'none'])
export type IssuePriority = z.infer<typeof IssuePriority>

export const CommentType = z.enum(['comment', 'status_change', 'progress_update', 'system'])
export type CommentType = z.infer<typeof CommentType>

export const AuthorType = z.enum(['member', 'agent'])
export type AuthorType = z.infer<typeof AuthorType>

// ─────────────────────────────────────────────────────────────
// Artifact
// ─────────────────────────────────────────────────────────────

/**
 * 产出物的种类。**没有 `diff`**——本项目不存在"改代码"这条线，
 * 执行 run 的产出都是报告形态（D20）。
 */
export const ArtifactKind = z.enum(['report', 'scorecard', 'document', 'other'])
export type ArtifactKind = z.infer<typeof ArtifactKind>

// ─────────────────────────────────────────────────────────────
// 失败原因（机器可读）
// ─────────────────────────────────────────────────────────────

/** Run 的失败原因码。闭合。 */
export const RunFailureReason = z.enum([
  'daemon_restarted',
  'idle_timeout',
  'cli_unparsable_output',
  'injection_failed',
  'agent_error',
  'infra_error',
  'cancelled_by_user',
  'verdict_schema_invalid',
])
export type RunFailureReason = z.infer<typeof RunFailureReason>

// ─────────────────────────────────────────────────────────────
// 注册表键（用于扩展位）
// ─────────────────────────────────────────────────────────────

/** 插件能力类型。首版两类。 */
export const PluginCapability = z.enum(['login', 'third-party'])
export type PluginCapability = z.infer<typeof PluginCapability>

/** runtime 协议族。首版只有 stream-json。 */
export const RuntimeProtocol = z.enum(['stream-json', 'acp', 'jsonrpc'])
export type RuntimeProtocol = z.infer<typeof RuntimeProtocol>
