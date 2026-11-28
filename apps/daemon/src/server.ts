import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Cron } from 'croner'
import type { AddressInfo } from 'node:net'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  ALL_KINDS,
  buildBlocks,
  checkVersionSupport,
  DEFAULT_TEMPLATES,
  getRuntimeDescriptor,
  migrateTemplate,
  rankMemory,
  renderFirstSentence,
  SAMPLE_FIRST_SENTENCE_INPUTS,
  shouldRefuseToRun,
  TEMPLATE_BLOCKS,
  TEMPLATE_VARIABLES,
  validateTemplate,
  extractSkillMeta,
  type AgentBackend,
  type BlockTemplates,
  type FirstSentenceKind,
  type SandboxMode,
  type TemplateBlock,
} from '@agentdeck/agent-core'
import {
  agentSkillOwner,
  aggregateCost,
  exportAudit,
  type Store,
} from '@agentdeck/domain'
import { installSkillPayloads } from './skill-install.ts'
import {
  LOCAL_DIR_SOURCE_PREFIX,
  localSkillDirCandidates,
  scanSkillDir,
  sourceDirOf,
  type LocalSkillDirCandidate,
} from './local-skill-dirs.ts'
import {
  LOCAL_PROTOCOL_VERSION,
  Capability,
  isTerminalRunStatus,
  ulid,
  type Agent,
  type AgentId,
  type InboxItem,
  type Issue,
  type IssueId,
  type BlobRef,
  type Run,
  type RunId,
  type RunStatus,
  type RunMessage,
  type RunEvent,
  type Conversation,
  type ConversationId,
  type Skill,
  type SkillId,
  type SkillPayload,
  type ReviewStandard,
  type SubmitRunRequest,
  type Workspace,
  type WorkspaceId,
  type MemoryEntry,
} from '@agentdeck/protocol'
import { FileStore } from '@agentdeck/store-file'


import {
  describeCron,
  loadSchedules,
  MAX_RECORDS,
  nextRunAt,
  removeSchedule,
  renderScheduleTask,
  saveSchedule,
  scheduleVarsFor,
  schedulesRoot,
  validateCron,
  type Schedule,
  type ScheduleRecord,
} from './schedules.ts'
import {
  WORKFLOW_TEMPLATES,
  checkReviewable,
  executeWorkflow,
  loadWorkflowRuns,
  loadWorkflows,
  resolveTaskInput,
  removeWorkflow,
  saveWorkflow,
  saveWorkflowRun,
  workflowsRoot,
  parseWorkflowInput,
  type EngineHooks,
  type Workflow,
  type GateVerdict,
  type WorkflowInlineAgent,
  type WorkflowRun,
  type WorkflowStep,
} from './workflows.ts'
import { MEMORY_EXISTING_MEMORY_FILE, MEMORY_TRANSCRIPT_FILE } from './platform-actions.ts'
import { resolveWorkflowAgent } from './workflow-agents.ts'
import { dirOfScope, listScope, parseScope, readScopeFile, writeScopeFile } from './fs-scope.ts'
import { readCandidate, readCandidates } from './workflow-candidate.ts'
import { readAgentCandidate, readAgentCandidates } from './agent-candidate.ts'
import { adoptAgentCandidate } from './agent-adopt.ts'
import { adoptCandidate } from './workflow-adopt.ts'
// ★ D324：技能生成者在聊天里产出的候选（工作目录 `skills-draft/<技能名>/`）
import { readSkillCandidate, readSkillCandidates } from './skill-candidate.ts'
import { adoptSkillCandidate } from './skill-adopt.ts'
import { bundledMaterialVersion, seedDrafterMaterial } from './material-seed.ts'
// ★ D278：内置智能体要用的第三方技能**随包 vendor**（不联网现装）
import { VENDORED_DRAFT_SKILL_NAMES } from './vendor-skills.ts'
import { slugForAgentName } from '@agentdeck/store-file'
import { builtinAccountingRows, reconcileStartup } from './startup-reconcile.ts'
import {
  SLOT_LABELS,
  legacySlotOf,
  loadSlotTable,
  platformMemberOf,
  slotOf,
  slotOfAgent,
} from './platform-slots.ts'
import {
  USER_ENTRIES,
  canBeDispatched,
  workflowReferenceableNames,
  canBeReferencedByWorkflow,
  canChat,
  entriesOf,
  isHalfBuiltin,
  migratePlatformMemberFields,
  ownerOf,
  parseUserEntries,
  platformMemberRefsInWorkflows,
} from './platform-member.ts'
import { CONDUCT_MAX_CHARS, GENERAL_WORK_CONDUCT } from './agent-conduct.ts'
import { forgetRuntimeConfigHome, isIsolatedRuntime } from './run-hooks/runtime-config.ts'
import {
  isolationRootFor as isolationRootForShared,
  knownProfileKeys,
  profileFor,
} from './run-hooks/runtime-profile.ts'
import { runAgentLegacyCleanupOnce } from './agent-legacy-cleanup.ts'
import { DEFAULT_LOCALE, isLocale, type Locale } from '@agentdeck/i18n'
import { NOT_BUILT_HINT, isWebBuilt, loadStatic, webBuildId } from '@agentdeck/web'
import { VoiceService } from './voice/service.ts'
import { DEFAULT_ASR_MODEL } from './voice/models.ts'
import { CONTEXT_MESSAGE_LIMIT } from './voice/context-terms.ts'
import type { CaptureFactory } from './voice/capture.ts'
import type { SessionLimits } from './voice/session.ts'
import type { TranscriberLoader } from './voice/transcriber.ts'
import { submitChatTurn, titleFromText } from './chat.ts'
import { resolveQuotedTurns } from './quoted-material.ts'
import {
  buildDraftPrompt,
  crystallizeTargets,
  listCrystallizeDrafts,
  listCrystallizeSources,
  resolveSourceRun,
} from './crystallize.ts'
import { lastTextOf, taskBlockOf } from './run-text.ts'
import { diffFileSets } from './text-diff.ts'
import {
  commitMine,
  compareMineRevisions,
  ensureMineRepo,
  listMineHistory,
  probeGit,
  readMineRevision,
} from './run-hooks/skill-mine.ts'
import { loadInjectableSkills, skillSourcesOfAgent } from './agent-injectable-skills.ts'
import {
  listWorkflowAgents,
  removeWorkflowAgent,
  workflowAgentExclusiveSkillsDir,
  writeWorkflowAgent,
} from './workflows-dirs.ts'
import {
  builtinDefaultsOf,
  describeBuiltinAgent,
  DRAFTER_INSTRUCTIONS,
  DRAFTER_INSTRUCTIONS_BODY,
  DRAFTER_NAME,
  effectiveInstructions,
  ensureBuiltinAgents,
  type EnsureDrafterResult,
  ensureBuiltinDrafter,
  ensureBuiltinMemoryTidy,
  DRAFTER_SKILL_SLUG,
  DRAFTER_SKILL_SLUGS,
} from './builtin-drafter.ts'
import {
  appendMaterial,
  isRemovableMaterialPath,
  noteUploadedInIndex,
  collectBlankMaterial,
  collectMaterial,
  collectSourceWorkdirFiles,
  draftDirName,
  draftRoot,
  isMaterialEmpty,
  listMaterialFiles,
  removeMaterial,
  sourceLabelOf,
  writeMaterial,
  type ExistingSkillSnapshot,
  type MaterialPiece,
  type MaterialStats,
} from './crystallize-material.ts'
// ★ 分批第 157 批（§12.54）：从仓库拉材料——解析/拉取/落盘的边界都在那个文件里
import {
  assembleArtifacts,
  draftVersionSkillDir,
  filesAtSkillRoot,
  findSkillMd,
  readDraftVersions,
  // ★ 分批第 22 批：剔掉版本表里"别的链"的条目（真机上 `9D67DN` 的目录里混着 `H5YM0E` 的 4 条）
  dropForeignVersions,
  clearHumanEditStamp,
  readHumanEditStamp,
  recordDraftVersion,
  resolveDraftTaskDir,
  snapshotDraftSkill,
  writeDraftVersions,
  writeHumanEditStamp,
  readDraftSkillDir,
  validateArtifactFiles,
  writeDraftSkillFiles,
} from './crystallize-artifacts.ts'
// ★★ D329：拆 frontmatter 与读树收进 `skill-draft.ts`（与聊天候选共用一份）
import { parseSkillMd } from './skill-draft.ts'
// ★ 分批第 22 批：链条只认 `revisedFrom`（四处口径统一到一个地方）。
//   原来"同来源 + 同目标"在真机上把两条不相干的任务并成一条：列表一行 18 版、
//   返工额度被邻链撑爆（自动返工一次都没触发）、任务目录可能被搬错内容。
import { chainOf, chainOfRun } from './draft-chain.ts'
// ★ 分批第 203 批：上传文件到工作目录（沉淀页与聊天页共用一份实现，见该模块头注释）
import { writeWorkDirUpload } from './workdir-upload.ts'
// ★ 分批第 136 批（§12.42 第 ② 步）：自动返工循环已删，`rework-guard.ts` 随之删除
//   （它只服务那条循环的"收敛闸门"）。
// ⚠️ 2026-11（D124）：任务线的审核返工（D45）也退场了——平台不再派生任何返工 run
//   （详见 `docs/srs/requirements.md` 的 D124）。
import { checkTermCoverage, requirementTerms } from './user-requirements.ts'
// ★ 分批第 20 批：可执行性定检（平台侧、不花 LLM 额度，见 `skill-exec-check.ts` 头注）
import {
  execCheckFailures,
  execCheckHasFailure,
  runSkillExecCheckOnFiles,
  summarizeExecCheck,
} from './skill-exec-check.ts'
import { RunExecutor } from './executor.ts'
import { reconcileInterruptedRuns } from './reconcile.ts'
import { checkEnvironment, renderEnvironmentReport } from './environment.ts'
import { fallbackSkillsRoot, fallbackWorkRoot } from './workdir.ts'
import {
  MEDIA_FILE_HEADERS,
  UnsafePathError,
  WORK_FILE_HEADERS,
  contentTypeFromBytes,
  SNIFF_BYTES,
  listWorkDir,
  openWorkFile,
  parseByteRange,
  type ManagedPaths,
  managedPathsFor,
} from './workdir-files.ts'
import { resolveWorkDir } from './workdir.ts'
import { listDir } from './fs-browse.ts'
import { memoryRootFor, syncMemoryMirror } from './memory-files.ts'
import {
  buildConsolidatePrompt,
  buildTidyPrompt,
  parseTidyOutput,
  renderExistingMemory,
  renderTidyTranscript,
} from './memory-tidy.ts'
import {
  DEFAULT_MEMORY_PREFIXES,
  addMemoryEntry,
  applyMemoryDelta,
  effectiveMemoryPrefixes,
  listActiveMemory,
  MEMORY_DISABLED_MESSAGE,
  findBySource,
  findDuplicateMemory,
  memoryEnabledOf,
  migrateMemoryEnabledDefaults,
  removeMemoryEntry,
  setMemoryPinned,
} from './memory.ts'
import { revealInFileManager } from './reveal.ts'
import { RunRegistry, replayMessagesSince } from './registry.ts'
import { createRuntimeBackend, knownRuntimeAdapters } from './runtime-registry.ts'
import { Semaphore } from './semaphore.ts'
import { WorkDirLocks } from './workdir-locks.ts'
import { defaultSkillListPath, loadSkillList } from './skill-list.ts'
import {
  SkillSourceError,
  describeSource,
  resolveLocalPath,
  resolvePayloadEntry,
  resolveSkillSource,
  assertValidSkillName,
  type ResolvedSkillSource,
  type SkillSourceSpec,
} from '@agentdeck/skill-source'

/**
 * 本地 daemon 服务。
 *
 * ══════════════════════════════════════════════════════════════════
 * 安全模型：同源之后只剩两条必需项（design §14.2）
 * ══════════════════════════════════════════════════════════════════
 *
 * 因为 Web UI **由本进程托管**，页面与接口同源，所以：
 *
 *   ✗ 不需要 Origin 白名单 —— 同源策略已在浏览器侧生效
 *   ✗ 不需要一次性令牌   —— 没有跨源入口
 *   ✗ 不需要约定握手     —— 页面本来就是从这个端口加载的
 *   ✓ **只绑回环地址**   —— 杜绝局域网内其他机器访问
 *   ✓ **校验 Host 头**   —— 防 DNS rebinding
 *
 * 最后一条是同源架构下剩下的主要威胁：攻击者可以让一个域名解析到
 * 127.0.0.1，但**无法伪造 Host 头**。
 */

/** 请求体上限（FR-BRIDGE-16）。 */
const MAX_BODY_BYTES = 8 * 1024 * 1024

/*
 * ⚠️ 2026-11（D124）：这里原来是 `MAX_REWORKS = 100`（任务级返工次数的上限，与
 *   协议 schema 的上限必须同数）。返工退场 ⇒ 没有这条预算，常量一并删。
 *   （它当年存在的理由值得记住：schema 管协议层、这里管"HTTP 入口早拒"，两处不
 *   一致时宽的那个才是实际生效的，而它会是没人审过的那个。）
 */

// ══════════════════════════════════════════════════════════════════════
// 一次性任务接口（`POST /api/task`，分批第 71 批）的边界值
// ══════════════════════════════════════════════════════════════════════

/**
 * 这些字段**只有**这些——是**白名单**，不是黑名单。
 *
 * 为什么不把 `systemPrompt` / `env` / `skills` / `customArgs` 一个个列进"禁止"：
 * 黑名单的失效方式是**忘记加**（新加一个能改写 agent 行为的字段，这个接口默默就
 * 跟着放行了），而白名单的失效方式是"新字段用不了"——后者当场报错，前者静默。
 * 所以判据是"只认识这几个"，别的全拒。
 */
const TASK_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'prompt',
  'workDir',
  'agent',
  /*
   * ⚠️ 2026-11（S3）：这里原来还有 `groupId`（交给某队人执行）。智能体组退场 ⇒
   *   白名单里去掉它——**白名单的失效方式是"新字段用不了"，当场报错**，这正是它
   *   比黑名单强的地方。
   */
  'maxTurns',
  'wait',
])

/** `wait` 的默认与上限（秒）。默认 30：短任务一次拿到结果，长任务转 202。 */
const TASK_WAIT_DEFAULT_SEC = 30
const TASK_WAIT_MAX_SEC = 120
/** 提示词长度上限：挡住"整个文件塞进 query"那类误用，也给日志一个上限。 */
const TASK_PROMPT_MAX_CHARS = 100_000
/** `maxTurns` 上限（与返工上限同一个量级：防的是"跑飞了"）。 */
const TASK_MAX_TURNS_MAX = 100
/** 自动建的任务标题取提示词前多少字。 */
const TASK_ISSUE_TITLE_CHARS = 60

/**
 * `GET /api/runs` 一次给多少条（分批第 72 批）。
 *
 * 为什么不是 100：任务看板的阶段推导要**每条任务自己的 run**，而那个接口是它唯一的
 * 数据来源（`apps/web/src/lib/pipeline.ts`）。截短了就会让"run 掉出这一页"的任务
 * 一律显示成「执行中」——那是**不报错的谎报**，比慢严重得多。
 *
 * 10_000 与 `/api/costs`、`deleteIssue` 里那几处"把 run 全读出来"用同一个量级：
 * 本地单用户看板里这是一次几十 KB 的响应。真到上万条 run 时，正确的做法是给看板
 * 一个"按 subject 查 run"的接口，而不是把这一页悄悄截短。
 */
const RUNS_LIST_LIMIT = 10_000

/**
 * 幂等键 ⇒ **确定的 runId**。
 *
 * 为什么要确定：幂等键的全部意义是"同一个键第二次来时**不要**再跑一次"。最直接的
 * 做法是"存一张 键→runId 的映射表"，但那是**又多一份状态**（会丢、要清理、要迁移）。
 * 改成从键**派生** id，判据就变成一句话：`getRun(派生的 id)` 有东西 ⇒ 这次是重放。
 *
 * ⚠️ 代价：派生出来的 id **不是 ULID**，读不出时间、也不是时间序（列表本来就按
 *    `queuedAt` 排，所以不影响排序；`runs/<runId>/` 目录名同样只是名字）。
 *   前缀 `task-` 让 `ls` 一眼看出这是 API 建的任务。
 *
 * ⚠️ 键在**工作区范围内**唯一（哈希里带了 workspaceId）：两个工作区各自用 `k1`
 *   互不干扰。
 */
function taskRunIdFromKey(workspaceId: string, key: string): RunId {
  const digest = createHash('sha256')
    .update(`${workspaceId}\u0000${key}`)
    .digest('hex')
    .slice(0, 26)
  return `task-${digest}` as RunId
}

/** 提示词 ⇒ 自动建的任务标题（折行/连续空白压成一个空格，太长截断）。 */
function taskIssueTitle(prompt: string): string {
  const flat = prompt.replace(/\s+/g, ' ').trim()
  const cut = flat.length > TASK_ISSUE_TITLE_CHARS ? `${flat.slice(0, TASK_ISSUE_TITLE_CHARS)}…` : flat
  return `[API] ${cut}`
}

/**
 * run 的终态。
 *
 * 用在 SSE 上：晚订阅（刷新后、或连上时 run 已结束）时**补发一个 terminal
 * 并结束流**。不补的话页面永远收不到终态——既不刷新，也不关闭连接，
 * 而 `EventSource` 每次断开都会自动重连，于是刷屏"连接中断，正在重连…"。
 */
/*
 * ★ D294：这里原来自己写了一份 `['completed','failed','cancelled']`（协议里那份是
 *   官方来源，而它配套的 `isTerminalRunStatus()` 在 D294 之前**零引用**）。
 *   现在直接 import 协议的判定——daemon 本来就依赖 protocol，没有理由再抄一遍。
 */

/**
 * ★ 分批第 191 批：「优化智能体指令」这条沉淀目标已经删了。
 *
 * 两个入口（空白起 / 有来源）各有一条分支回这句话——放在一处，免得两处措辞漂开。
 * 为什么还要**明确拒**而不是当成未知目标：老版本界面/深链还会发 `{kind:'agent'}`，
 * 回一句"要改指令去智能体页"比一句 `target_required` 有用得多（后者会让人以为请求写错了）。
 */
const AGENT_TARGET_REMOVED_MESSAGE =
  '沉淀现在只做 skill（新建 / 更新现有 skill）——「优化智能体指令」这条已经不做；' +
  '要改智能体的指令请在「智能体」页直接改。'

export interface DaemonOptions {
  dataDir: string
  /**
   * 跑脚本动作时用的 **node 解释器路径**（D40）。
   *
   * 默认是 daemon 自己那个（`process.execPath`）。留这个口子有两个用途：
   * 测试里钉死一个已知解释器；部署上把解释器与 daemon 分开钉。
   */
  scriptRuntimePath?: string
  port: number
  fsync?: boolean
  /** 覆盖可执行文件路径（测试用）。 */
  executablePath?: string
  /**
   * 选哪个 runtime 跑任务（FR-CLI-47）。
   *
   * ★ 加这一项的直接后果：daemon 从"只能跑 claude"变成"能跑表里的任何一个"。
   *   刻意**不做静默回退**——写错 key 就报错并列出可用的。回退到 claude 会让
   *   一次配置错误表现成"能跑，只是行为不对"，那种错最难查。
   *
   * 缺省 claude：agent 记录里的 `runtimeKey` 首版全部播种为 claude。
   * 按 agent 选 runtime 是后续步骤；本项先让第二个 runtime **真的能被跑起来**。
   */
  runtimeKey?: string
  /**
   * 注入一个后端实现。
   *
   * ★ 存在的理由是 **NFR-T-01**：单元测试与常规 CI **绝不能调用使用者真实
   *   安装的 agent CLI**——那会消耗真实额度，还可能让 agent 改动文件。
   *   所以测试用假后端，真后端只在真实运行时构造。
   */
  backend?: AgentBackend
  /**
   * ★ D304：**按 runtime key 注入假后端**（`backend` 只覆盖启动时选中的那一个）。
   *
   * 为什么需要这一层：`/api/identity` 会报出**每个已验证 runtime** 的可用性，
   * 而它拿到的方式是**真的去探测**——`adapter.create(...).probe()`，也就是跑一次
   * `<cli> --version`。测试进程里那等于启动使用者装的 codex（NFR-T-01 明令禁止）。
   *
   * 所以规则是：**注入了就只用注入的**，没注入的才去探测。用例要断言"其它 runtime
   * 也可用"时注入一个桩（`apps/daemon/src/testing/stub-runtime.ts`）。
   * 生产永远不传它——那时这一段是空的，行为与从前一模一样。
   */
  backends?: Partial<Record<string, AgentBackend>>
  maxConcurrentRuns?: number
  /**
   * 自动分配的工作目录根（D27）。
   *
   * 缺省是**数据目录之内的 `work/`**（`fallbackWorkRoot`）——一个自洽的兜底，
   * 不碰家目录。CLI 会显式传 `~/agentdeck-workspace`（可见的那一个），
   * 因为"工作目录放哪"是面向使用者的产品决定，属于 CLI 那一层。
   */
  workRoot?: string
  /**
   * 技能内容的落点根（2026-10）。
   *
   * 缺省是**数据目录之内的 `skills/`**（`fallbackSkillsRoot`）——与 `workRoot`
   * 逐字对应的自洽兜底，不碰家目录。CLI 会显式传 `~/.agentdeck/skills`（可见的
   * 那个），因为"技能正文放哪"是面向使用者的产品决定，属于 CLI 那一层。
   */
  skillsRoot?: string
  /**
   * **使用者提炼**技能（D80）的落点根。缺省 = 数据目录内的 `skills-mine/`
   * （`fallbackSkillsRoot` 的对应兜底）；CLI 显式传 `~/.agentdeck/skills-mine`。
   *
   * ★ 这个根是 **git 仓库**（平台自动 commit，可回退，见 `run-hooks/skill-mine.ts`）；
   *   测试可覆盖（指向临时目录，NFR-T-01 的同类理由）。
   */
  skillsMineRoot?: string
  /**
   * ★ 分批第 241 批：**记忆镜像**的落点根（人可读的 `MEMORY.md` + git 历史）。
   * 缺省 = 数据目录内的 `memory/`（测试必须显式传，否则会往真实数据目录里写）。
   */
  memoryRoot?: string
  /**
   * 可选沙箱（M4）。缺省 `'none'`——见 `docs/design/design.md` §14.1 与 NG7：
   * 首版 run 以 daemon 用户的完整权限执行，这一点必须如实披露。
   *
   * ⚠️ 开启后如果平台上拿不到沙箱工具，daemon **会在起 run 时报错**，
   *    而不是静默降级——静默降级会让人在以为自己被保护着的情况下裸奔。
   */
  sandboxMode?: SandboxMode
  /**
   * GitHub **加速器**基址（`parseGithubProxy` 规范化过的，2026-10）。
   *
   * 不给 = 直连 GitHub。给 = 每个 GitHub 请求都转给这个第三方主机
   * （国内直连不稳时用），代价是**它能看也能改内容**——所以只在命令行
   * 显式指定时才启用，而且**不会**把 `githubToken` 交给它（见 `githubRequestTarget`）。
   */
  githubProxy?: string | null
  /**
   * ★ 分批第 190 批（内置 agent 只读）：**测试夹具专用**的口子。
   *
   * 产品行为是"内置 agent 任何字段都改不了"；但探针/夹具需要在一次性的 daemon 上把内置起草者
   * 指向假 CLI（否则"起草中"那一屏根本跑不起来）。所以这个开关**默认关**、只由测试脚手架
   * （`tools/layout-probe/run.mjs` 起的那个 daemon）显式打开——真实 daemon 永远拿不到它。
   */
  allowBuiltinEdits?: boolean
  /**
   * ★ 分批第 277 批：**语音（离线口述）的落点根**。
   *
   * 缺省由 CLI 给出（`~/.agentdeck/asr`）——那里放词表、设置与模型文件。与 `skillsRoot`
   * 同一层次的产品决定：词表是人会去加词的东西，模型是人会去看到底下到哪儿的东西，
   * 都不该藏在数据目录里。
   *
   * ⚠️ 测试必须显式传（否则会写进真实家目录）；探针的 daemon 也传一份临时目录。
   */
  asrRoot?: string
  /** 语音模型的上游基址（国内直连 HF 常常不通，可换镜像）。 */
  asrModelBase?: string
  /** 注入采集（测试用假采集，绝不开真实麦克风）。 */
  voiceCaptureFactory?: CaptureFactory
  /** 注入转写加载器（测试用假转写，绝不加载真实模型）。 */
  voiceTranscriberLoader?: TranscriberLoader
  /** 注入模型下载用的 fetch（测试绝不联网）。 */
  voiceFetchImpl?: typeof fetch
  /** 会话的几条闸（测试调小，别真的等 8 秒）。 */
  voiceLimits?: Partial<SessionLimits>
  /** 注入"从对话取素材"（测试不建真对话也能量到这段管线）。 */
  voiceContextProvider?: (conversationId: string) => Promise<{
    userTexts: readonly string[]
    agentTexts?: readonly string[]
  }>
  /**
   * 注入"原生模块能不能加载"与"模型状态"（测试用）。
   *
   * ⚠️ 为什么测试非要注入这两样，而不是"用真探测看看结果"：真探测的结果取决于
   *   **跑测试这台机器**（有没有预编译包、有没有下过模型）⇒ 同一份测试在 macOS 上
   *   走完会话流程、在 Linux 上"提前 return"——那是最坏的一种测试：**绿得毫无意义**。
   *   注入之后，会话那几条在哪儿跑都一样。
   */
  voiceProbeNative?: () => {
    capture: { ok: boolean; detail: string }
    transcribe: { ok: boolean; detail: string }
  }
  voiceModelStateOf?: (asrRoot: string, modelId: string) => Promise<{
    id: string
    path: string
    present: boolean
    looksValid: boolean
    bytes: number
    hashOk: boolean | null
  } | null>
  /**
   * 「本地安装清单」的路径（技能页「从本地清单安装」读的那份 JSON）。
   *
   * 缺省用仓库自带的那份（`skill-list.ts` 的 `defaultSkillListPath()`）。给了就用
   * 给的——**不回落**：路径写错时接口明确报错，而不是悄悄改用默认那份。
   */
  skillListPath?: string
  /**
   * 「从本地安装」页签扫的那几个目录（内置表：claude / codex / cursor / agents）。
   *
   * 缺省用 `localSkillDirCandidates()`（读当前用户的家目录）。给了就用给的——
   * **测试要指向临时目录**（NFR-T-01 的同类理由：测试不能依赖跑测机器上真的装着
   * Claude Code）。生产代码永远不传它。
   */
  skillDirCandidates?: () => LocalSkillDirCandidate[]
  /**
   * ★ D280：启动对账要不要把**随包 vendor 的技能**（`distilly` / `skill-creator`）自动装进库。
   *
   * 缺省**要**（产品行为：包里的东西不该要人点一次按钮）。关掉它的只有测试夹具——
   * 见 `ReconcileDeps.installVendorSkills` 那段说明。
   */
  installVendorSkills?: boolean
  /**
   * 注入 fetch，供"从 GitHub 安装 skill"使用。
   *
   * ★ 存在的理由是 **NFR-T-01**：测试**绝不能联网**。不注入的话，任何一条
   *   覆盖 GitHub 安装路径的测试都会真的去打 GitHub——既不可重复、又会被
   *   匿名限额卡住、还会在没网的机器上失败。
   */
  fetchImpl?: typeof fetch
  /** GitHub 令牌（可选）。缺省读环境变量 AGENTDECK_GITHUB_TOKEN。 */
  githubToken?: string | null
  /**
   * claude 个人配置的受管目录（D78）。缺省 = `dataDir/claude-config`。
   *
   * ★ 位置约束见 `run-hooks/claude-config.ts` 头注释：必须在 daemon 数据
   *   目录下（agent 不可见），**绝不放任务工作目录**。测试可覆盖（指向
   *   临时目录）。
   */
  claudeConfigDir?: string
  /**
   * copy env 的源 settings.json（D78）。缺省 = 使用者 `~/.claude/settings.json`。
   *
   * 做成可注入是 NFR-T-01 的同类理由：测试**绝不读使用者的真实配置**，
   * 生产代码永远不传它。
   */
  claudeSettingsSource?: string
  /**
   * codex 个人配置的受管目录（2026-10，D78 的 codex 版）。缺省 = 数据目录下
   * 的 `codex-config`（agent 不可见），**绝不放任务工作目录**。测试可覆盖。
   */
  codexConfigDir?: string
  /**
   * copy 认证/端点的源 `~/.codex/`（D78 的 codex 版）。缺省 = 使用者主目录。
   * 做成可注入是 NFR-T-01 的同类理由：测试绝不读使用者的真实配置。
   */
  codexConfigSource?: string
  onWarn?: (message: string) => void
  onInfo?: (message: string) => void
}

export interface DaemonHandle {
  url: string
  port: number
  store: Store
  /** 实际生效的工作目录根——启动横幅要显示它，见 cli.ts。 */
  workRoot: string
  /** 实际生效的技能内容根——同样要印在启动横幅上（技能正文就落在这里）。 */
  skillsRoot: string
  /** 使用者提炼技能（D80）的落点根（git 化）——CLI 横幅一并显示。 */
  skillsMineRoot: string
  /** 语音的落点根（词表 / 设置 / 模型）——同样印在启动横幅上。 */
  asrRoot: string
  close(): Promise<void>
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/**
 * 把某一层工作目录发出去（`GET …/files`）。
 *
 * 抽出来是因为它现在**有两个入口**：任务详情按某次执行问（`/api/runs/:id/files`），
 * 聊天按某个对话问（`/api/conversations/:id/files`）。两处只差"目录从哪来"，
 * 响应形状与错误口径必须一致——各写一份就是迟早只改一处。
 */
async function sendWorkDirListing(
  res: ServerResponse,
  workDir: string,
  dir: string,
  managed: ManagedPaths,
): Promise<void> {
  try {
    sendJson(res, 200, await listWorkDir(workDir, dir, managed))
  } catch (err) {
    // 路径不合法是**使用者输入问题**（400），不是服务坏了
    if (err instanceof UnsafePathError) {
      sendJson(res, 400, { error: err.message })
      return
    }
    throw err
  }
}

/**
 * 把工作目录里的一个文件发出去（`GET …/file?path=`）。
 *
 * ★ 每个响应都带 `nosniff`：这些文件是 **agent 写的**，而页面由 daemon 托管 ⇒
 *   与接口同源。非媒体的响应还带 `WORK_FILE_HEADERS` 里那条 `sandbox` 的 CSP
 *   （挡住 agent 写的 html/svg 在本源里跑脚本）——理由见 `workdir-files.ts`
 *   顶上那两段。
 *
 * ★ 2026-10：**音视频走另一条发法**（`streamable`）——不读进内存、认 `Range`、
 *   回 206。理由见 `workdir-files.ts` 顶上第三段：那条路上"能不能 seek"不是
 *   优化而是能不能用。
 */
async function sendWorkFile(
  res: ServerResponse,
  req: IncomingMessage,
  workDir: string,
  relPath: string,
): Promise<void> {
  try {
    const file = await openWorkFile(workDir, relPath)

    if (!file.streamable) {
      // 非媒体：老路子——整份读出来（查看器的「原文」面要的就是这串字节）
      res.writeHead(200, {
        'content-type': file.contentType,
        'content-length': file.size,
        ...WORK_FILE_HEADERS,
      })
      res.end(await readFile(file.path))
      return
    }

    // ── 媒体：流着发，并且认 Range ──
    //
    // ⚠️ `Range` 越界必须回 **416**（不是"忽略它回 200 整份"）：客户端会以为
    //    自己拿到了要的那一段，而症状是"视频播到某处就卡住/seek 到结尾"。
    const range = parseByteRange(req.headers.range, file.size)
    if (range === 'unsatisfiable') {
      res.writeHead(416, {
        'content-type': file.contentType,
        'content-range': `bytes */${file.size}`,
        ...MEDIA_FILE_HEADERS,
      })
      res.end()
      return
    }

    const start = range === null ? 0 : range.start
    const end = range === null ? Math.max(0, file.size - 1) : range.end
    const length = file.size === 0 ? 0 : end - start + 1
    res.writeHead(range === null ? 200 : 206, {
      'content-type': file.contentType,
      'content-length': length,
      ...(range === null ? {} : { 'content-range': `bytes ${start}-${end}/${file.size}` }),
      ...MEDIA_FILE_HEADERS,
    })
    if (file.size === 0) {
      res.end()
      return
    }
    // 流式发。
    //
    // ⚠️ **断开是常态，不许往上抛**：浏览器放媒体时会自己掐连接（seek 就是"取到要的
    //    那一段就断"，关掉播放器、切走页面同理）。往上抛会落到请求分发那一层的
    //    `请求处理失败：…` 上——使用者拖一次进度条，日志里就多一行像故障的东西，
    //    而真出故障时反而淹在里面。三种 code 都是这件事的不同长相。
    await pipeline(createReadStream(file.path, { start, end }), res).catch((err) => {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'EPIPE' || code === 'ECONNRESET') {
        return
      }
      throw err
    })
  } catch (err) {
    if (err instanceof UnsafePathError) {
      sendJson(res, 400, { error: err.message })
      return
    }
    throw err
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    size += buf.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体超过上限')
    chunks.push(buf)
  }
  if (size === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/*
 * ⚠️ 2026-11（D125）：这里原来是 `canHostHumanVerdict`——"这条 run 能不能承载一条
 *   **人工裁决**"的那套判据（阶段推导只认审核 run 上的判决，所以人工通过必须挂
 *   在**那条审核 run** 上，否则"点了通过、看板一动不动"）。
 *
 *   判决与人工裁决面板一起退场 ⇒ 函数删。人手里的出路只剩两条：**放弃这条任务**
 *   （`POST /issues/{id}/abandon`）与**再派一条任务**（「反馈」）。
 *
 *   ⚠️ 那条教训留着，它是这个仓库最防的失效形状："看起来对、实际错，两边都不报错"。
 *   **凡是"某个动作只对某一类记录生效"的场合，服务端就必须自己校验那类记录，
 *   不能指望界面对了就行**——界面上的锚点会过期（页面开着的时候数据又变了）。
 */

/**
 * 这条 run 是不是**这条任务**的（D47 放弃时用来找出要取消哪些 run）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不能只判 `subject.type === 'issue'`
 * ══════════════════════════════════════════════════════════════════
 *
 * **审核 run 的 subject 是那条执行 run 的 id，不是 issue**（这条链在
 * `pipeline.ts` 顶部解释过一次，`stageOf` 也因此踩过坑）。只按 issue 过滤的
 * 后果是：放弃一条任务时，**正在跑的审核 run 不会被取消**——它继续读产出、
 * 继续调模型、最后写一条判决挂在一条已经放弃的任务上。
 *
 * 所以顺着 subject 往上走：`review → execute → issue`。深度**有界**（只走
 * 两层），因为更长的链在当前实现里不存在，而一个无界递归遇到坏数据会转不出来。
 */
async function runBelongsToIssue(store: Store, run: Run, issueId: IssueId): Promise<boolean> {
  let cursor: Run | null = run
  for (let depth = 0; depth < 3 && cursor; depth++) {
    const subject = cursor.subject
    if (subject.type === 'issue') return subject.id === issueId
    if (subject.type !== 'run') return false
    cursor = await store.getRun(subject.id as RunId)
  }
  return false
}


/**
 * 校验安装来源。**逐字段**校验，因为这是运行时的任意 JSON。
 *
 * 返回 `{ok:false}` 而不是抛异常：来源不对是**使用者输入问题**（400），
 * 不是服务出错（500），两者的处置完全不同。
 */
function parseInstallSource(
  raw: unknown,
): { ok: true; spec: SkillSourceSpec } | { ok: false; error: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '需要 source（对象）' }
  }
  const obj = raw as Record<string, unknown>
  const kind = obj['kind']

  if (kind === 'path') {
    const value = obj['path']
    if (typeof value !== 'string' || value.trim() === '') {
      return { ok: false, error: 'source.kind=path 需要非空的 path（绝对路径）' }
    }
    // 可选来源标识：「从本地安装」页签传 `localdir:<根目录>`，让列表显示得出
    // "来自本地技能目录：…"。不给就是默认的 `path:<技能目录>`。
    const sourceRef = obj['sourceRef']
    if (sourceRef !== undefined && sourceRef !== null && typeof sourceRef !== 'string') {
      return { ok: false, error: 'source.sourceRef 必须是字符串' }
    }
    const ref = typeof sourceRef === 'string' ? sourceRef.trim() : ''
    return {
      ok: true,
      spec: { kind: 'path', path: value.trim(), ...(ref !== '' ? { sourceRef: ref } : {}) },
    }
  }

  if (kind === 'url') {
    const value = obj['url']
    if (typeof value !== 'string' || value.trim() === '') {
      return { ok: false, error: 'source.kind=url 需要非空的 url' }
    }
    return { ok: true, spec: { kind: 'url', url: value.trim() } }
  }

  if (kind === 'payload') {
    const name = obj['name']
    const body = obj['body']
    if (typeof name !== 'string' || name.trim() === '') {
      return { ok: false, error: 'source.kind=payload 需要非空的 name' }
    }
    if (typeof body !== 'string') {
      return { ok: false, error: 'source.kind=payload 需要 body（字符串）' }
    }
    const files = obj['files']
    if (files !== undefined && files !== null) {
      if (typeof files !== 'object' || Array.isArray(files)) {
        return { ok: false, error: 'source.files 必须是 相对路径→内容 的对象' }
      }
      for (const [k, v] of Object.entries(files as Record<string, unknown>)) {
        if (typeof v !== 'string') return { ok: false, error: `source.files['${k}'] 必须是字符串` }
      }
    }
    const sourceRef = obj['sourceRef']
    const version = obj['version']
    if (version !== undefined && version !== null && typeof version !== 'string') {
      return { ok: false, error: 'source.version 必须是字符串或 null' }
    }
    return {
      ok: true,
      spec: {
        kind: 'payload',
        name: name.trim(),
        body,
        ...(files ? { files: files as Record<string, string> } : {}),
        sourceRef: typeof sourceRef === 'string' && sourceRef ? sourceRef : `remote:${name.trim()}`,
        version: typeof version === 'string' ? version : null,
      },
    }
  }

  return { ok: false, error: 'source.kind 必须是 path / url / payload 之一' }
}

/*
 * ⚠️ 2026-11（D123）：这里原来是**工具包的安装层**——`sendToolError`、
 *   `parseToolInstallSource`（来源逐字段校验）、`nameDisagreement`、
 *   `installToolPackage`（name 唯一性 + id/时间 + 写库）、`resolveToolInstall`
 *   （path / payload 两条来源合成一份校验过的包）。工具包与动作能力一起退场：
 *   `POST/DELETE /api/tools` 没了，没有调用方，整段删掉（`tool-source.ts` 同批删）。
 *
 *   顺带说明：这段里最值得记住的教训是"**同一件事只有一个出处**"——来源校验、
 *   清单 schema、入口存在性都只在一处（而不是路由里再写一套），这正是它当年
 *   没长出"远端能装、本地装不了"那类缺陷的原因。删掉之后这个判据跟着
 *   `packages/protocol/src/tools.ts` 一起消失（平台不再有工具包）。
 */

/**
 * 当前生效的 workspace 级设置（D32 的模版 + D36 的默认智能体）。
 *
 * ★ store 是"存什么读什么"，不做 schema 迁移——加字段之前建的 workspace 读回来
 *   那两个键**根本不存在**。类型上写着 `string`、运行时是 `undefined`，这种
 *   "类型在骗人"的状态迟早会漏到某个 `??` 之外。所以在**这里**补成空串：
 *   空 = 平台默认模版 = 与加这个功能之前完全一样。
 *
 * 执行器读的是**同一个函数**——"界面上显示的那份"与"真的投递出去的那份"
 * 必须是同一份，否则这个功能最该防的错觉（看到的不是生效的）就成立了。
 */
/**
 * ★★ 2026-11（D164）：**名字唯一**这一关的唯一实现（新建与改名共用）。
 *
 * 返回"撞上的那条"的可读说明（`平台成员（id）` / `你自己的（id）`），没撞就是 `null`。
 *
 * 三条口径：
 *   · 判据是**去掉首尾空白后逐字相等**——不转小写：对中文没意义，对英文名却会让
 *     `Writer` 与 `writer` 互相打架，那不符合直觉；
 *   · `selfId` 传"正在改的那条"，改名时它当然会撞上自己（那是 no-op，不是冲突）；
 *   · 撞上时**点名是哪一条**：只说"名字重复了"会让人把列表翻一遍。
 */
async function duplicateNameOf(
  store: Store,
  workspaceId: WorkspaceId,
  name: string,
  selfId: string | null,
): Promise<string | null> {
  const wanted = name.trim()
  if (wanted === '') return null
  const all = await store.listAgents(workspaceId)
  const hit = all.find((a) => (a.name as string) === wanted && (a.id as string) !== selfId)
  if (hit === undefined) return null
  return `${ownerOf(hit) === 'platform' ? '平台成员' : '你自己的'}（${hit.id as string}）`
}

async function readWorkspaceSettings(
  store: Store,
  workspaceId: WorkspaceId,
): Promise<{
  executeTemplate: string
  reviewTemplate: string
  chatTemplate: string
  executeIdentityTemplate: string
  executeTaskTemplate: string
  reviewIdentityTemplate: string
  reviewTaskTemplate: string
  chatIdentityTemplate: string
  chatTaskTemplate: string
  defaultAgentId: string | null
  locale: Locale
  /** D77：claude 的 WebSearch/WebFetch 开关。老数据没有这个键 ⇒ 默认开。 */
  webSearchEnabled: boolean
  /** 全局 runtime 默认值（2026-10 第 ⑦ 条）：空串 = 跟随启动时侦测到的那个。 */
  defaultRuntimeKey: string
  /** ★ 分批第 187 批：GitHub 加速器（空串 = 直连）。 */
  githubProxy: string
  /** 审核者能不能**真跑**草稿里的脚本（§10.5 第 ③ 条）。老数据 ⇒ 默认开。 */
  allowReviewerScriptRun: boolean
  /** 新建智能体时预填的「默认工作守则」（分批第 47 批）；空串 = 不预填。 */
  defaultAgentConduct: string
  /** ★ 分批第 240 批：记忆触发词。`undefined` = 没设过（用平台默认），`[]` = 关掉。 */
  memoryPrefixes?: string[] | undefined
}> {
  const workspace = await store.getWorkspace(workspaceId)
  return {
    executeTemplate: workspace?.executeTemplate ?? '',
    reviewTemplate: workspace?.reviewTemplate ?? '',
    chatTemplate: workspace?.chatTemplate ?? '',
    // 2026-10 后加的六个键（② 身份 / ③ 任务框）：老 workspace 没有 ⇒ 空 = 平台默认
    executeIdentityTemplate: workspace?.executeIdentityTemplate ?? '',
    executeTaskTemplate: workspace?.executeTaskTemplate ?? '',
    reviewIdentityTemplate: workspace?.reviewIdentityTemplate ?? '',
    reviewTaskTemplate: workspace?.reviewTaskTemplate ?? '',
    chatIdentityTemplate: workspace?.chatIdentityTemplate ?? '',
    chatTaskTemplate: workspace?.chatTaskTemplate ?? '',
    /*
     * ⚠️ 2026-11（D131）：`workflowTemplate` / `workflowIdentityTemplate` /
     *   `workflowTaskTemplate` 三个键并进 execute，这里**不再读**（老库里存过的
     *   内容原样留着、不被投递）。协议里那三个字段也留着——老 workspace 要读得出来。
     */
    defaultAgentId: workspace?.defaultAgentId ?? null,
    // 老数据没有这个键 ⇒ 中文（本项目的默认语言，也是所有既有数据的语言）
    locale: workspace?.locale ?? DEFAULT_LOCALE,
    webSearchEnabled: workspace?.webSearchEnabled ?? true,
    defaultRuntimeKey: workspace?.defaultRuntimeKey ?? '',
    // 老数据没有这个键 ⇒ 开（与 `webSearchEnabled` 同一条规矩）
    allowReviewerScriptRun: workspace?.allowReviewerScriptRun ?? true,
    // ★ 分批第 187 批：GitHub 加速器（空串 = 直连）
    githubProxy: workspace?.githubProxy ?? '',
    // 老数据没有这个键 ⇒ 平台默认守则（与"什么都不改"同义）
    defaultAgentConduct: workspace?.defaultAgentConduct ?? GENERAL_WORK_CONDUCT,
    memoryPrefixes: workspace?.memoryPrefixes,
  }
}

/**
 * 解析并校验「审核标准」（D37 / D40）。
 *
 * 三种"没给"都算**没有标准**（`value: null`）：字段缺省、显式 `null`、正文为空白。
 * 没有标准的审核者不会拿到审核任务——那是一个**明确的状态**，不是错误
 * （使用者可能正在编辑它）。
 *
 * 校验两件事，每件都有具体的坏结果撑着：
 *
 *   1. **名字与正文非空**：一条没有正文的"标准"等于没有标准，而它会让
 *      "这个审核者能不能用"的判断失效（平台以为它有标准）；
 *   2. **名字不超长**：它要进界面与日志。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里**只收正文**；`allowedActions` 这个名字已经被彻底退场（2026-11，D123）
 * ══════════════════════════════════════════════════════════════════
 *
 * 标准回答"按什么判"。它一度还带一份"判完允许动什么"（`allowedActions`），那份
 * 东西先后搬到 agent 上（D40）、又搬到智能体组上（2026-10），最后随**动作能力
 * 整体退场**（2026-11，D123）消失——现在没有"动作"这件事，也没有任何地方配它。
 *
 * 所以客户端若还按老契约在 `reviewStandard` 里塞 `allowedActions`，那是**老客户端**
 * 的写法：值被忽略（见下面的注释与 `warn`），请求本身不报错。
 */
function parseReviewStandard(
  raw: unknown,
  warn: (message: string) => void,
): { ok: true; value: Agent['reviewStandard'] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'reviewStandard 必须是含 body 的对象或 null' }
  }
  const obj = raw as Record<string, unknown>
  const body = typeof obj['body'] === 'string' ? obj['body'].trim() : ''
  // 正文空 ⇒ 当成"清空标准"（与传 null 等价）：没有标准就拿不到审核任务，
  // 所以"空正文"和"没有标准"是同一件事，不该存成一条空标准。
  if (body === '') return { ok: true, value: null }
  // ⚠️ 老客户端会照旧送 `name` 进来（它以前是必填的）。**刻意忽略**，不报 400：
  //    使用者没做错什么，只是少升了一次级；而收下它等于把一个已经删掉的字段
  //    又写回数据里。与下面 `allowedActions` 那段同一个处置。

  // ⚠️ 老字段 `reviewStandard.allowedActions` 在这里**被刻意忽略**：
  //    它当年随"标准内联在审核者身上"一起存在，2026-10 搬到组上，2026-11（D123）
  //    **整条动作能力退场**——现在没有任何地方会读这份名单，也**没有别处可配**。
  //
  //    这里不报 400（老客户端不该因为"少了一次升级"就整条保存失败），但也不静默：
  //    使用者若还照老模版写这个字段，日志里得有一句"这个能力没有了"，否则他会以为
  //    自己配的动作只是没生效。
  const legacy = obj['allowedActions']
  if (Array.isArray(legacy) && legacy.length > 0) {
    warn(
      '收到 reviewStandard.allowedActions（老契约）。**动作能力已经退场**（2026-11，D123）：' +
        '判决不再触发任何动作，这次的值不会被写入，也没有别处可以配。',
    )
  }

  return { ok: true, value: { body } }
}

/*
 * ⚠️ 2026-11（D123）：这里原来有两个函数——`parseAllowedActions()`（校验"每一项
 *   都是已安装工具包声明的动作"，组配置页 ③ 与建任务时都调它）与
 *   `parseActionParams()`（动作的固定参数，D43）。动作能力退场之后组上、run 上
 *   都没有这两份配置了，两个函数没有调用者，整段删掉。
 */


/*
 * ⚠️ 2026-11（S3）：这里原来是组那一整套辅助函数——
 *   `parseGroupFields`（组字段的解析与校验：名字 / 成员 / enabled / mode）、
 *   `GroupCreateAgentDraft` + `parseGroupCreateAgents`（"私有成员草稿"）、
 *   `createDraftAgents`（建私有 agent，`ownerGroupId = 组 id`）、
 *   `shapeWithDrafts`（把"已有成员 + 草稿角色"算成最终形态再校验）、
 *   `membersOfGroup`（按 `group.members` 查完整 agent，含私有）。
 *
 *   组退场 ⇒ 全部删。
 *
 *   ⚠️ 其中 `shapeWithDrafts` 有个好做法值得留：**先把写入后的最终形态算出来校验，
 *   不对就一个都不建**——而不是"建一半再回滚"。凡是"一次请求要写多条记录、
 *   而且它们必须互相满足一个约束"的场合，都该这么办。
 */


/**
 * 解析并校验一个「第一句话模版」字段（D32）。
 *
 * ★ 它是**全局配置**（挂在 workspace 上），不是每个 agent 一份：那段文字是
 *   "平台怎么把一次 run 交代给模型"的骨架，与"这个 agent 是谁"是两件事。
 *
 * 返回 `value: undefined` 表示**这次没传**（PATCH 语义：别动它）。三种"清空"
 * 都算回到平台默认：不传、传 null、传空串。
 *
 * ⚠️ 校验放在这里，而不是渲染的时候：一条坏模版进了库，要等那次 run 真跑起来
 *    才以"模型乱答"的形式暴露，排查方向会指向模型，而不是那个拼错的变量名。
 *    界面的「新建 / 编辑」两个入口都过这一关。
 */
/**
 * 解析一块模版（某个 kind 的某个 block）。**与预览走同一道关**。
 *
 * ⚠️ 写入口漏掉一条链路的表现是**静默的**：界面上的「聊天」页签照常保存、照常
 *   提示已保存，而库里那个键根本没写（`PUT` 只遍历它认识的那几个 key）——
 *   使用者会以为"聊天那条模版不生效"，而真正生效的是平台默认那份。
 *   所以这里遍历的是 `ALL_KINDS × TEMPLATE_BLOCKS` 的**完整叉积**——加第三条链路
 *   或第三块时，写入口自动就认识它。
 */
function kindNameForApi(kind: FirstSentenceKind): string {
  /*
   * ⚠️ 2026-11（D131）：档名与**界面上那个页签**一致——`execute` 现在叫「任务」
   *   （原叫「执行」）。报错里说"执行模版"、界面上写着"任务"，人会以为说的是两样东西。
   *   `workflow`（编排）与更早的 `review`（审核）都已并进 / 退场。
   */
  return kind === 'execute' ? '任务' : '聊天'
}

function blockNameForApi(block: TemplateBlock): string {
  return block === 'frame' ? '① 框架' : block === 'identity' ? '② 身份' : '③ 任务'
}

function parseTemplateField(
  kind: FirstSentenceKind,
  block: TemplateBlock,
  raw: unknown,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (raw === null) return { ok: true, value: '' }
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: `${kindNameForApi(kind)}的${blockNameForApi(block)}模版必须是字符串（空字符串 = 用平台默认模版）`,
    }
  }
  const text = raw.trim()
  if (text === '') return { ok: true, value: '' }
  const check = validateTemplate(kind, block, text)
  if (!check.ok) return { ok: false, error: check.error }
  return { ok: true, value: text }
}

/**
 * 校验 agent 的自定义环境变量（FR-AGENT-06）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么逐项校验，而不是直接收下
 * ══════════════════════════════════════════════════════════════════
 *
 * 这些值会被**原样传给子进程**（后端做 `{...process.env, ...opts.env}`）。
 * 一个对象或数组传下去只会变成 `"[object Object]"` 这种看不出问题的字符串——
 * 使用者以为设上了，CLI 拿到的是垃圾。所以类型不对就当场报错。
 *
 * ⚠️ 这里**不做白名单**：能否覆盖 `PATH`、`CLAUDE_CONFIG_DIR` 之类由使用者决定，
 *    毕竟这是他自己机器上的 agent 配置。但正因为如此，"设了什么"必须是确定的，
 *    不能靠猜。
 */
function parseEnvMap(
  raw: unknown,
): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: {} }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'env 必须是「键 → 字符串」的对象' }
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.trim() === '') return { ok: false, error: 'env 的键不能为空' }
    if (typeof value !== 'string') {
      return { ok: false, error: `env['${key}'] 必须是字符串（会原样传给子进程）` }
    }
    out[key] = value
  }
  return { ok: true, value: out }
}

/**
 * 安装 skill 的动作配置校验**已经删掉**（D40 收口）。
 *
 * 这里原来有一个 `parseSkillAllowedActions`：它校验安装 skill 时带来的动作子集，
 * 并写进 `Skill.allowedActions`。那个字段与那条路都不存在了——动作权限先是搬到
 * 智能体组、2026-11（D123）又整个退场，而 skill 只剩"正文 + 支持文件"。
 *
 * ⚠️ 别再把它加回来：一旦 skill 又能声明动作，"谁能改状态"就又有了第二个出处。
 */

export async function startDaemon(options: DaemonOptions): Promise<DaemonHandle> {
  const warn = options.onWarn ?? ((m: string) => console.warn(`[warn] ${m}`))
  const info = options.onInfo ?? ((m: string) => console.log(m))

  // 技能内容的落点（2026-10）：正文 + 支持文件存成真文件放在这里，`skill.jsonl`
  // 退化成索引。兜底在数据目录之内（不碰家目录），可见的默认值由 CLI 给出。
  const skillsRoot = options.skillsRoot ?? fallbackSkillsRoot(options.dataDir)
  // 使用者提炼技能（D80）的落点：与安装根**物理分离**（`skills-mine`），
  // 且这个根是 git 仓库（平台自动 commit）。兜底同样在数据目录之内。
  const skillsMineRoot = options.skillsMineRoot ?? join(options.dataDir, 'skills-mine')
  /** 记忆镜像根：`<dataDir>/memory/<agentId>/MEMORY.md`（权威仍是 store，这是给人看的）。 */
  const memoryRoot = memoryRootFor(options.dataDir, options.memoryRoot)

  /**
   * ★ 分批第 277 批：离线口述（语音）。
   *
   * ★ 它**不碰 store、不碰 skill、不碰 run**：只有"音频 → 文本"这一条路。约束里
   *   那几条"不自动记忆 / 不自动建链接 / 保存由上层 SKILL 决定"在代码里就是这一句。
   *
   * ⚠️ 落点缺省在数据目录之内的 `asr/`：那是**测试与嵌入式调用**的兜底。真实使用
   *   的默认值是 CLI 给的 `~/.agentdeck/asr`（与 skills 同一层次，人能直接翻到）。
   */
  const voiceRoot = options.asrRoot ?? join(options.dataDir, 'asr')
  /**
   * ★ 分批第 286 批：从**当前对话**里抽标识符（喂 initialPrompt）。
   *
   * ⚠️ 只读 `ChatTurn.userText`（**你说的话**），不读 agent 的输出：
   *   ① 要识别的是你的嘴，同一个词出现在你嘴里才值得提醒模型；
   *   ② agent 的输出里满是代码片段与路径，进 prompt 只会把偏见拉偏。
   * ⚠️ 只**读** store，一行都不写（这一层的纪律：不写库、不建 run、不建链接）。
   */
  /**
   * ★ D281：**一条 run 的终稿**——功能口径的唯一入口。
   *
   * 顺序：先读**结果摘要**（`RunOutcome.finalText`，跑完时由 executor 从流水里算出并落库），
   * 读不到才回落**流水**（老 run 没有摘要；正在跑的 run 还没收尾）。
   *
   * 为什么要有这个函数：这些文本已经从"日志"变成了"功能数据"，散在七八处各写一遍
   * `lastTextOf(await store.listRunMessages(...))` 就等于**功能仍然依赖日志**——
   * 清掉 `logs/` 之后它们会一起变空，而那是使用者明确不要的（D281）。
   */
  async function finalTextOf(runId: RunId): Promise<string | null> {
    try {
      const outcome = await store.readRunOutcome(runId)
      if (outcome !== null) return outcome.finalText
    } catch {
      // 摘要读不出来（文件坏了/被删）⇒ 回落流水，别让整条路断掉
    }
    return lastTextOf(await store.listRunMessages(runId))
  }

  const voiceContextProvider = async (
    conversationId: string,
  ): Promise<{ userTexts: string[]; agentTexts: string[] }> => {
    const turns = await store.listChatTurns(conversationId as ConversationId)
    const recent = turns.slice(-CONTEXT_MESSAGE_LIMIT)
    const userTexts = recent.map((t) => t.userText)
    /**
     * ★ 287 批（使用者："只有用户会输出错误"）：除了**你说的话**，也读**模型的回复**——
     *   模型已经整理过，所以它出现的全小写词一次就算（你说的话要 ≥2 次）。
     * ⚠️ 只取每轮 run 的**最后一条文本**（`lastTextOf`）：那是它的结论，不是中间过程。
     * ⚠️ 读不到就跳过（那一轮可能没跑起来，或者用户删了 run）——抽词不该因此失败。
     */
    const agentTexts: string[] = []
    for (const turn of recent) {
      if (turn.runId === null) continue
      try {
        const last = await finalTextOf(turn.runId)
        if (last !== null && last !== '') agentTexts.push(last)
      } catch {
        // 这一轮的输出读不出来就算了
      }
    }
    return { userTexts, agentTexts }
  }
  const voice = new VoiceService({
    asrRoot: voiceRoot,
    ...(options.voiceContextProvider === undefined
      ? { contextProvider: voiceContextProvider }
      : { contextProvider: options.voiceContextProvider }),
    ...(options.asrModelBase === undefined ? {} : { modelBaseUrl: options.asrModelBase }),
    ...(options.voiceCaptureFactory === undefined
      ? {}
      : { captureFactory: options.voiceCaptureFactory }),
    ...(options.voiceTranscriberLoader === undefined
      ? {}
      : { transcriberLoader: options.voiceTranscriberLoader }),
    ...(options.voiceFetchImpl === undefined ? {} : { fetchImpl: options.voiceFetchImpl }),
    ...(options.voiceLimits === undefined ? {} : { limits: options.voiceLimits }),
    ...(options.voiceProbeNative === undefined ? {} : { probeNative: options.voiceProbeNative }),
    ...(options.voiceModelStateOf === undefined ? {} : { modelStateOf: options.voiceModelStateOf }),
  })

  const store = await FileStore.open({
    dataDir: options.dataDir,
    fsync: options.fsync ?? true,
    skillsRoot,
    skillsMineRoot,
    /*
     * ★ D228：**独有技能"在哪"的解析**——两种来源各归自己的拥有者：
     *   · `agent` → `agents/<目录名>/skills/`，**由 store-file 自己解析**
     *     （要走它的 `id → 目录名` 索引，形状归 `agent-dirs.ts`）；
     *   · `workflow-agent` → `workflows/<wid>/agents/<名字>/skills/`（形状归
     *     `workflows-dirs.ts`，也就是这个 daemon 自己）。
     *   注入这一层因此只需要一个目录，不需要知道有两类来源（同一份注入实现）。
     *
     * ⚠️ D235：`agent` 那一种**永远到不了这里**（`FileStore.#exclusiveSkillsDirOf`
     *   提前 return 了），所以这里不再有那个分支。改之前它还在，而且传的是
     *   `agentId` 给一个已改吃"目录名"的函数——死代码 + 传错参数，纯靠上游
     *   提前 return 保命。真要有第三种来源，在这里加分支，别让第二种悄悄走错路。
     */
    exclusiveSkillsDir: (owner) => {
      if (owner.kind !== 'workflow-agent') {
        throw new Error(
          `编排这一层不解析 ${owner.kind} 来源的独有技能目录——` +
            '账号智能体的目录由 store-file 自己按 id → 目录名索引解析（D231/D235）',
        )
      }
      return workflowAgentExclusiveSkillsDir(options.dataDir, owner.workflowId, owner.agentId)
    },
  })

  // ══════════════════════════════════════════════════════════════════
  // 定时任务（2026-11，使用者立项）
  // ══════════════════════════════════════════════════════════════════
  //
  // 到点的任务生成器：调度在 daemon 内建（croner 注册的 job），触发时
  // 渲染模板 → 建 issue → 提交执行 run（`submitRunRequest`，组展开/校验/起进程
  // 全部复用）→ 记一条触发记录。触发的 run 是**普通任务**，在任务页看。
  //
  // ★ 2026-11（D225）：存储改成**一实体一目录**（`<dataDir>/schedules/<id>/`：
  //   `schedule.json` 配置 + `task.md` 任务正文 + `records.jsonl` 触发记录），
  //   形状见 `schedules-dirs.ts`；不进 domain store——判据写在 `schedules.ts` 顶部。
  //   内存数组仍是运行期权威（routes 与 fire 都改它），落盘是**逐条**写。
  const schLoaded = await loadSchedules(options.dataDir)
  const schedules: Schedule[] = schLoaded.schedules
  /*
   * 迁移与读盘的问题要说出来。旧实现是 `catch { return [] }`——文件坏了就表现为
   * "一条定时任务都没有"，而**定时任务没了 = 到点什么都不再发生**：
   * 那种静默比"少显示一行"严重得多，所以这里逐条报。
   */
  if (schLoaded.migrated) {
    const m = schLoaded.migrated
    info(
      `定时任务存储已迁移到目录形状：${m.migrated} 条迁入 ${schedulesRoot(options.dataDir)}` +
        (m.skipped > 0 ? `，${m.skipped} 条目录里已有（跳过）` : '') +
        '；老文件已删除（核对通过后才删）',
    )
    for (const e of m.errors) warn(`定时任务迁移：${e}`)
  }
  for (const e of schLoaded.errors) warn(`定时任务读取：${e}`)

  // ══════════════════════════════════════════════════════════════════
  // ── 编排（2026-11，使用者立项）──
  // ══════════════════════════════════════════════════════════════════
  // ★ 2026-11（D224）：存储改成**一实体一目录**（`<dataDir>/workflows/<id>/` +
  //   `<dataDir>/workflow-runs/<runId>.json`），形状见 `workflows-dirs.ts`；不进
  //   domain store——判据写在 `workflows.ts` 顶部。内存数组仍是运行期的唯一权威
  //   （routes 与引擎都改它），但落盘是**逐条**写：改哪条写哪条。
  const wfLoaded = await loadWorkflows(options.dataDir)
  const workflows: Workflow[] = wfLoaded.workflows
  const wrLoaded = await loadWorkflowRuns(options.dataDir)
  const workflowRuns: WorkflowRun[] = wrLoaded.runs

  /*
   * 迁移与读盘的问题**要说出来**（这是这一轮改存储的一半目的）：以前的
   * `catch { return [] }` 让"一个坏文件"表现为"编排页是空的"，日志里什么都没有。
   * 现在启动时逐条报，使用者/我们能知道是哪一条坏了、迁了几条。
   */
  if (wfLoaded.migrated) {
    const m = wfLoaded.migrated
    info(
      `编排存储已迁移到目录形状：${m.migrated} 条迁入 ${workflowsRoot(options.dataDir)}` +
        (m.skipped > 0 ? `，${m.skipped} 条目录里已有（跳过）` : '') +
        '；老文件已删除（核对通过后才删）',
    )
    for (const e of m.errors) warn(`编排迁移：${e}`)
  }
  if (wrLoaded.migrated) {
    const m = wrLoaded.migrated
    info(
      `编排运行记录已迁移到目录形状：${m.migrated} 条` +
        (m.skipped > 0 ? `，${m.skipped} 条已有（跳过）` : ''),
    )
    for (const e of m.errors) warn(`运行记录迁移：${e}`)
  }
  for (const e of wfLoaded.errors) warn(`编排读取：${e}`)
  for (const e of wrLoaded.errors) warn(`运行记录读取：${e}`)

  /** 落盘一条运行记录（引擎每步会调它——只写这一条的那个文件）。 */
  async function persistWorkflowRun(run: WorkflowRun): Promise<void> {
    await saveWorkflowRun(options.dataDir, run)
  }
  function workflowById(id: string): Workflow | undefined {
    return workflows.find((w) => w.id === id)
  }
  function workflowRunById(id: string): WorkflowRun | undefined {
    return workflowRuns.find((r) => r.id === id)
  }

  /** 暂停等待器：pause 时引擎在每个步骤边界挂起；resume 时全部放行。 */
  const resumeWaiters = new Set<() => void>()
  /** gate 等待器：waiting-human 时引擎挂起；confirm/reject 时放行（按 run id）。 */
  const gateWaiters = new Map<string, (verdict: GateVerdict) => void>()


  /** 已注册的 croner job（按 schedule id）；启停/更新/删除时同步。 */
  const scheduleJobs = new Map<string, Cron>()
  // fire 定义在后面（需要 submitRunRequest）；这里先声明占位，避免"注册时
  // 还没定义"的时序问题——函数声明提升本来就能覆盖，但写成显式更清楚。
  let fireScheduleRef: ((s: Schedule) => Promise<void>) | undefined

  /** 让某个 schedule 的 croner job 与它当前状态一致（新建/启停/更新后调用）。 */
  function syncScheduleJob(s: Schedule): void {
    const existing = scheduleJobs.get(s.id)
    if (existing) {
      existing.stop()
      scheduleJobs.delete(s.id)
    }
    if (!s.enabled) return
    // ⚠️ `protect: true`：上次触发还没跑完就不并发触发下一条——定时任务是
    //    无人值守的，两条同时跑会烧双份额度而且互相踩工作目录。
    const job = new Cron(s.cron, { protect: true }, () => void (fireScheduleRef?.(s) ?? Promise.resolve()))
    scheduleJobs.set(s.id, job)
  }
  for (const s of schedules) syncScheduleJob(s)

  // ★ runtime 的选择从"写死 claude"变成"查装配表"（FR-CLI-47）。
  //   表里有几个 runtime，这里就能跑几个——本文件不再认识任何具体 CLI。
  const runtimeKey = options.runtimeKey ?? 'claude'

  /**
   * ★ 分批第 61 批：实体被删时，把它那份 `CODEX_HOME` 一起清掉（使用者提的）。
   *
   * 为什么必须：那份目录里有 `auth.json` 的**真实 key 副本**。任务/对话都删了还留着，
   * 就是"看不见、但一直在"的残留；而且目录名是工作目录路径的哈希，工作目录没了它也对不上号。
   *
   * 安全边界：只认我们自己命名的目录（16 位十六进制，见 `removeCodexHomeFor`），
   * 删不掉只记一条 info（删除实体的路由不该因为清理失败回 500）。
   */
  /** 受管根（claude/codex 各一份；其它 runtime = null）。 */
  const runtimeRoots = {
    claude: options.claudeConfigDir ?? join(options.dataDir, 'claude-config'),
    codex: options.codexConfigDir ?? join(options.dataDir, 'codex-config'),
  }
  const isolationRootFor = (runtimeKey: string): string | null =>
    isolationRootForShared(runtimeKey, runtimeRoots)

  const forgetRuntimeConfig = async (workDir: string | null | undefined): Promise<void> => {
    if (workDir === null || workDir === undefined || workDir === '') return
    /**
     * ★ 分批第 64 批：按**策略**清理，而不是按 runtime 名写 if——
     *   codex 的受管目录是"按工作目录分"的（里面有 auth.json 的 key 副本）⇒ 必须删；
     *   claude 是全局一份 ⇒ `forgetRuntimeConfigHome` 直接返回 false（无操作）。
     *   以后谁把策略改成 perWorkDir，这里自动跟上。
     */
    const cleared: string[] = []
    /**
     * ★ 分批第 67 批：要清哪些 runtime 由 **profile** 派生（不再手写两个名字）——
     *   加一个"按工作目录分"的 runtime 时，这里自动跟上。
     */
    for (const runtimeKey of knownProfileKeys()) {
      if (!isIsolatedRuntime(runtimeKey)) continue
      const profile = profileFor(runtimeKey)
      const root = isolationRootFor(runtimeKey)
      if (root === null) continue
      const plan = profile?.isolation({ rootDir: root, sourcePath: '', hostSkillRoots: [] }) ?? null
      if (plan?.perWorkDir !== true) continue
      if (await forgetRuntimeConfigHome(runtimeKey, root, workDir)) cleared.push(runtimeKey)
    }
    if (cleared.length > 0) info(`已清掉 ${cleared.join('、')} 的受管配置目录（对应的实体被删了）`)
  }

  /**
   * ══════════════════════════════════════════════════════════════════
   * ★ 分批第 40 批：这个 agent **实际**用哪个 runtime —— 三级解析，与执行器同一口径
   * ══════════════════════════════════════════════════════════════════
   *
   * 为什么要抽出来：使用者报了真机上的一处故障——「给智能体选择 CLI 是 Default 的时候，
   * 不能预览工作目录」，报错是 `未知的 runtime：default。当前支持：claude, generic, codex`。
   *
   * 根因是两处列目录的路由各自写了一句 **`agent?.runtimeKey ?? 'claude'`**，那句快捷写法
   * 一次犯了四个错（每一个都单独够坏）：
   *   ① 不认识 `'default'`——那是**合法值**（协议里写着"agent 写 'default' 时用全局默认"），
   *      新建的 agent 记的就是它 ⇒ 恰好是最常见的那一档直接抛；
   *   ② 忽略 `Workspace.defaultRuntimeKey`（三级解析的第二级）；
   *   ③ agent 取不到时**写死 'claude'**——在没有 claude 的机器上直接抛；
   *   ④ 抛出去就是 500，而这条路由只是**读文件列表**：一个用于"标记哪些是平台注入物"的
   *      元数据失败，把整栏文件预览打死。
   *
   * ⚠️ 执行器 `executor.ts` 里早就做对了同一件事（三级 + try/catch 降级 + warn）。两份实现
   *    迟早分叉——分叉的表现就是"run 跑得起来、界面上却看不到它干了什么"。
   */
  async function effectiveRuntimeKeyOf(agent: Agent | null | undefined): Promise<string> {
    let key = agent?.runtimeKey ?? 'default'
    if (key === 'default') {
      // workspace 那层**现读**（不缓存）：它随时能改，缓存住的表现是"改了不生效、重启才生效"
      const ws = agent ? await store.getWorkspace(agent.workspaceId) : null
      const configured = ws?.defaultRuntimeKey?.trim() ?? ''
      key = configured !== '' ? configured : runtimeKey
    }
    return key
  }

  /**
   * 这个 agent 的工作目录里，哪些是**平台注入的**（列目录时要把它们标出来）。
   *
   * 解析不出来就**降级到本机侦测到的那个 runtime**，而不是把整条路由打成 500：
   * 这一栏的用途是"分清哪些是 agent 的产出"，标错一格远好过什么都看不到。
   */
  async function managedPathsOf(agent: Agent | null | undefined): Promise<ManagedPaths> {
    const want = await effectiveRuntimeKeyOf(agent)
    try {
      return managedPathsFor(getRuntimeDescriptor(want))
    } catch (err) {
      warn(
        `agent ${agent?.name ?? '（未知）'} 的 runtimeKey（${want}）解析不出来，` +
          `工作目录里"平台注入物"按本机侦测到的 ${runtimeKey} 标记：` +
          (err instanceof Error ? err.message : String(err)),
      )
      return managedPathsFor(getRuntimeDescriptor(runtimeKey))
    }
  }
  const selected = createRuntimeBackend(runtimeKey, {
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    onWarn: warn,
  })
  const descriptor = selected.descriptor
  const backend = options.backend ?? selected.backend

  // 工作目录的根（D27）：每个任务自动分配一个独立目录。
  //
  // 兜底在数据目录**之内**（绝不碰家目录），可见的那个默认值由 CLI 给出——
  // 见 `fallbackWorkRoot` 的注释。
  const workRoot = options.workRoot ?? fallbackWorkRoot(options.dataDir)

  // 「本地安装清单」的路径：给了 `--skills-catalog` 就用给的，否则用仓库自带那份。
  // 每次请求现读现算（清单是使用者会手改的文件，缓存它只会让改动看不见）。
  const skillListPath = options.skillListPath ?? defaultSkillListPath()

  const registry = new RunRegistry()
  const locks = new WorkDirLocks()
  const semaphore = new Semaphore(options.maxConcurrentRuns ?? 20)

  // ⚠️ 2026-11（D123）：这里原来有三样东西——`createScriptExecutor`（起工具包脚本的
  //   进程）、交给它的 `ActionRunner`（判决触发动作）与包装那两者的装配。**动作能力
  //   退场**之后判决不再触发任何动作，三样都删了：`ActionRunner` 先删（S1-①②），
  //   脚本执行器与工具包安装层在"工具包退场"那一批里一并删（S1-③）。
  /*
   * ⚠️ 2026-11（D125）：这里原来是 `ReviewCoordinator` 的装配（把一条 review run
   *   的输出收口成判决：解析 → 校验 → 分流 → 写判决与审计），以及它那两个"派生
   *   run"的回调 `createRetryRun`（重试的是**审核者**，因为它没按格式输出）与
   *   `createReworkRun`（D124 时已退场）。
   *
   *   **审核 run 与判决一起退场** ⇒ 装配删。执行器不再有 `reviewCoordinator`
   *   这个依赖（连"跑完接审核"这一步都没有了，见 `executor.ts` 的说明）。
   */

  const executor = new RunExecutor({
    store,
    workRoot,
    // ★ D78：claude 个人配置的受管目录（CLAUDE_CONFIG_DIR 指向它）。
    //   缺省放数据目录下（agent 不可见）——绝不放任务工作目录，key 会漏。
    //   `claudeSettingsSource` 只由测试注入（NFR-T-01：测试不读真实配置）。
    claudeConfigDir: options.claudeConfigDir ?? join(options.dataDir, 'claude-config'),
    ...(options.claudeSettingsSource
      ? { claudeSettingsSource: options.claudeSettingsSource }
      : {}),
    // ★ D78 的 codex 版：codex 个人配置的受管目录（CODEX_HOME 指向它）。
    //   同样放数据目录下（agent 不可见）；`codexConfigSource` 只由测试注入。
    codexConfigDir: options.codexConfigDir ?? join(options.dataDir, 'codex-config'),
    ...(options.codexConfigSource
      ? { codexConfigSource: options.codexConfigSource }
      : {}),
    // ★ 按 agent 的 runtimeKey 解析 backend（D28）。
    //   在此之前 agent.runtimeKey 是个没人读的字段——界面上能选、审计里会记，
    //   行为上所有 agent 都跑同一个 CLI。那正是"接口接受了、行为上不存在"。
    // 启动时**侦测到的**那个（= daemon 自己选中的 backend）：`'default'` 的最后一级兜底
    defaultRuntimeKey: runtimeKey,
    /*
     * ★ D241：编排内建智能体不在库里 ⇒ 执行器的 `getAgentById` 查不到它们。
     *   这张表让「用哪个 CLI」对它们也**真的生效**（否则界面上那一格只能是假的）。
     *   现读内存里的 workflows（与路由同一份），不做缓存。
     */
    inlineAgentOf: (id: string) => {
      const m = /^inline:(.+)\/(.+)$/.exec(id)
      if (!m) return null
      const wf = workflows.find((w) => w.id === m[1])
      const hit = (wf?.inlineAgents ?? []).find((a) => a.id === m[2])
      if (!hit) return null
      return { name: hit.name, runtimeKey: hit.runtimeKey ?? 'default' }
    },
    resolveRuntime: (key) => {
      const adapter = knownRuntimeAdapters()[key]
      if (!adapter) {
        throw new Error(`未知的 runtime：${key}。可用的：${Object.keys(knownRuntimeAdapters()).join(', ')}`)
      }
      // ★ 注入了 backend 时**必须**用它。
      //
      //   这是 NFR-T-01 的落点：测试注入一个假后端，就是为了**绝不启动
      //   使用者真实安装的 CLI**（那会消耗真实额度、还可能让 agent 改文件）。
      //   如果这里无条件 `adapter.create()`，注入的假后端就被绕过去了——
      //   测试会开始偷偷跑真 CLI。
      //
      //   这个错误当场就被测试抓到了（S2 的用例集体超时 8 秒），因为假后端
      //   不再被调用、真 CLI 却在等输入。**没有那条测试的话，它只会在使用者
      //   的账单上体现出来。**
      // ★ D304：按 key 注入的优先（测试用），其次才是"启动时选中的那个"。
      const injected = options.backends?.[key]
      if (injected) {
        return { backend: injected, descriptor: adapter.descriptor }
      }
      if (options.backend && key === selected.descriptor.key) {
        return { backend: options.backend, descriptor: adapter.descriptor }
      }
      return {
        backend: adapter.create({
          ...(options.executablePath ? { executablePath: options.executablePath } : {}),
          onWarn: warn,
        }),
        descriptor: adapter.descriptor,
      }
    },
    registry,
    backend,
    descriptor,
    semaphore,
    locks,
    /*
     * ⚠️ 2026-11（D125）：这里原来还传了 `reviewCoordinator`（判决收口器）与
     *   `autoChainReview`（跑完自动串审核）。审核 run 退场 ⇒ 执行器不再有这两个
     *   依赖。
     *
     * ★ 但 `autoChainReview` 里**混着一件别的事**：起草 run 跑完 ⇒ 把这一版登记进
     *   `.versions.json` 并抹掉"人改过"的标记。那件事与审核无关（它是"一个任务
     *   一个目录"之后的版本账），所以它搬进了 `onRunFinished` 钩子——删函数的时候
     *   把账一起删掉，症状是"按意见改一版"永远等不到下一版。
     */
    onRunFinished: async (run) => {
      if (run.subject.type !== 'skill-draft') return
      const dir = await draftTaskDir(run.id as string)
      const human = await readHumanEditStamp(dir)
      await recordDraftVersion(dir, {
        runId: run.id as string,
        at: Date.now(),
        // ⚠️ 标记在 ⇒ 记 `true`：这一版的生命周期里有人动过任务目录。语义上略保守
        //    （动的可能是上一版），但保守在**安全**那一侧：它只会让下一次反馈少接一次会话。
        humanEdited: human !== null,
        snapshot: null,
      })
      if (human !== null) await clearHumanEditStamp(dir)
    },
    ...(options.sandboxMode && options.sandboxMode !== 'none'
      ? { sandbox: { mode: options.sandboxMode } }
      : {}),
    onWarn: warn,
  })

  /**
   * S1 的自动串接：执行完成后找一个**不同的** agent 来审。
   *
   * 两条约束在这里落地：
   *   - **reviewer ≠ executor**（INV-1~3）：找审核者时直接排除执行者；
   *   - **回路边界**（INV-14）：链路深度超限就不再派生，避免
   *     "改 → 审 → 再改 → 再审" 无限循环烧 token。
   */
  /**
   * ══════════════════════════════════════════════════════════════════
   * 一个沉淀任务 = 一个目录（分批第 16 批）
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者的判断：「给意见后点"重新起草"逻辑不好：新增加了一个沉淀任务，而不是在原沉淀任务中执行。
   * 原则上应该叫"反馈"，在原任务中执行；skill 差异对比也应该是原 skill 变化。」
   *
   * 原来是一条 run 一间小屋（`draftRoot(workRoot, runId)`）⇒ 每次反馈都换目录、列表里也多一条。
   * 现在：**首版那条 run 的小屋就是这条链的任务目录**，之后每一版都在同一个目录里改。
   *
   * ⚠️ "每一次反馈仍然起一条新 run"这一点改不掉：run 是终态机（completed/failed/cancelled
   *    不能再开，见 `packages/protocol` 的状态枚举）。变的是"任务"落在哪个目录——使用者看到的
   *    任务 = 目录 + 这条链，不是某一条 run。
   *
   * ⚠️ 老数据（第 16 批之前建的链）最新一版的内容在**它自己**的小屋里，而任务目录里躺着首版 ⇒
   *    读取当前内容/审核/人保存/差异会集体看错一版。`resolveDraftTaskDir` 里做了自愈迁移
   *    （把最新一版搬进任务目录 + 给各版记快照 + 写 `.versions.json`），只做一次。
   */
  /**
   * 已经查过并（必要时）修过 `.versions.json` 的任务目录。
   *
   * 放在闭包里而不是模块级：每个 daemon 实例一份（测试里同进程会起多个 daemon，
   * 模块级的集合会让第二个实例"以为已经修过了"而跳过——那是测试之间的互相污染）。
   */
  const repairedVersionDirs = new Set<string>()

  async function draftTaskDir(draftRunId: string): Promise<string> {
    const dir = await resolveDraftTaskDir({
      workRoot,
      draftRunId,
      draftDirName,
      now: Date.now(),
      getRun: async (id) => {
        const run = await store.getRun(id as RunId)
        return run === null
          ? null
          : {
              id: run.id as string,
              revisedFrom: run.revisedFrom ?? null,
              queuedAt: run.queuedAt,
            }
      },
      // 同一条链 = 沿 `revisedFrom` 上溯到同一个根（见 `draft-chain.ts`）。
      //
      // ⚠️ 原来这里是"同一个来源 + 同一个目标"。真机上撞到过：来源 run `Q2SQ16` 下有两个根，
      //    目标都是 `{"kind":"new"}` ⇒ 两条不相干的任务算成一条链 ⇒ 任务目录的自愈会把
      //    邻链的最新版当成"这一版自己"搬进来（目录里出现别的 skill 的内容）。
      listChain: async (rootRunId) => {
        const root = await store.getRun(rootRunId as RunId)
        if (root === null || root.subject.type !== 'skill-draft') return []
        const page = await store.listRuns({ workspaceId: workspaceId as never, limit: 10_000 })
        const drafts = page.items
          .filter((r) => r.kind === 'execute' && r.subject.type === 'skill-draft')
          .map((r) => ({
            id: r.id as string,
            revisedFrom: r.revisedFrom ?? null,
            queuedAt: r.queuedAt,
          }))
        return chainOf(drafts, rootRunId)
      },
    })
    // ★ 分批第 22 批：清掉"邻链混进来的版本记录"。
    //
    // 真机现场：`9D67DN`（讲追溯原始文献那条链）的任务目录里，`.versions.json` 记着 **14 条**，
    // 其中 4 条属于同一来源下的另一条链 `H5YM0E`（讲 HTML 报告）。那是旧的"同来源+同目标"
    // 口径在自愈时写进去的 ⇒ 目录里"这一任务有几版"与磁盘实际不符，界面的"第几版"也会跟着错。
    // 这里只**删**不属于这条链的条目（缺的条目由老形状自愈那条路补，不在这里编）。
    await repairForeignVersions(dir, draftRunId)
    return dir
  }

  /**
   * 把 `.versions.json` 里**不属于这条链**的条目清掉（每个目录每个进程只查一次）。
   *
   * ⚠️ 为什么要"只查一次"：`draftTaskDir` 在审阅页每次刷新都会被调用，这里每版都要读 run
   *    才能判归属 ⇒ 不能挂在热路径上每回都扫。一次就够：清过之后文件就对了。
   * ⚠️ 为什么敢删：被删的条目对应的 run 都还在 store 里（版本列表从 chain 现算），
   *    删的只是"这条链记了别人的版本"这份**错记录**。日志里写清删了哪几条，可回查。
   */
  /**
   * 专名落点检查：把使用者要求里的专名与 `skill/` 全文对一遍，渲染成一段 Markdown
   * （追加到 `material/exec-check.md` 末尾）。没有要求清单 ⇒ 返回空串（不加噪音）。
   */
  /**
   * 专名落点检查（机械）。
   *
   * `outRel`：产出目录名。skill 草稿是 `skill/`，「沉淀成 Agent」的草稿是 `agent/`
   * （分批第 35 批加的参数）——"使用者的要求有没有落点"这条判据对两者同样成立。
   */
  async function checkRequirementTerms(taskDir: string, outRel = 'skill'): Promise<string> {
    const raw = await readFileSafe(join(taskDir, 'material', 'user-requirements.md'))
    if (raw === null || raw.trim() === '') return ''
    // 清单里每条原文都写成 `1. （turns/002.md）原话` —— 直接从这些行里抽专名
    const quotes = raw
      .split('\n')
      .filter((l) => /^\d+\. （/.test(l))
      .map((l) => l.replace(/^\d+\. （[^）]*）/, ''))
    if (quotes.length === 0) return ''
    const terms = [...new Set(quotes.flatMap((q) => requirementTerms(q)))]
    if (terms.length === 0) return ''
    const texts: string[] = []
    for (const rel of await listSkillFiles(join(taskDir, outRel)).catch(() => [] as string[])) {
      const t = await readFileSafe(join(taskDir, outRel, rel))
      if (t !== null) texts.push(t)
    }
    const coverage = checkTermCoverage(terms, texts)
    const missing = coverage.filter((c) => !c.found)
    const lines = [
      '',
      '## 使用者要求里的专名落点（平台检查）',
      '',
      missing.length === 0
        ? `全部专名都在 \`${outRel}/\` 里出现过。`
        : `⚠️ 这些专名在 \`${outRel}/\` 里**还没出现**：${missing.map((m) => m.term).join('、')}`,
      '',
      ...coverage.map((c) => `- ${c.found ? '通过' : '失败'} ${c.term}`),
      '',
      '⚠️ 只查"有没有出现"：出现了不等于落实对了（那由审核者判），但没出现就一定没落地。',
      '',
    ]
    return lines.join('\n')
  }

  /** 递归列出 `root` 下的相对路径（读不到 ⇒ 抛错，由调用方决定"不判"）。 */
  async function listSkillFiles(root: string): Promise<string[]> {
    const out: string[] = []
    const walk = async (dir: string, prefix: string): Promise<void> => {
      for (const ent of await readdir(dir, { withFileTypes: true })) {
        const rel = prefix === '' ? ent.name : `${prefix}/${ent.name}`
        if (ent.isDirectory()) await walk(join(dir, ent.name), rel)
        else if (ent.isFile()) out.push(rel)
      }
    }
    await walk(root, '')
    return out.sort()
  }

  /** 读文本文件；读不到 ⇒ `null`（"这一侧没有内容"，不是错误）。 */
  async function readFileSafe(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return null
    }
  }

  async function repairForeignVersions(taskDir: string, draftRunId: string): Promise<void> {
    if (repairedVersionDirs.has(taskDir)) return
    repairedVersionDirs.add(taskDir)
    const versions = await readDraftVersions(taskDir)
    if (versions === null) return
    const rootId = await findRootDraftRunIdLoose(draftRunId)
    const page = await store.listRuns({ workspaceId: workspaceId as never, limit: 10_000 })
    const drafts = page.items
      .filter((r) => r.kind === 'execute' && r.subject.type === 'skill-draft')
      .map((r) => ({
        id: r.id as string,
        revisedFrom: r.revisedFrom ?? null,
        queuedAt: r.queuedAt,
      }))
    const chainIds = new Set(chainOf(drafts, rootId).map((r) => r.id))
    const { kept, dropped } = dropForeignVersions(versions, chainIds)
    if (dropped.length === 0) return
    await writeDraftVersions(taskDir, kept)
    warn(
      `草稿目录 ${taskDir} 的 .versions.json 记了 ${dropped.length} 条**别的链**的版本` +
        `（${dropped.map((id) => id.slice(-6)).join('、')}）——已清掉，这条链现在 ${kept.versions.length} 条。` +
        `原因：旧口径把"同来源 + 同目标"当成同一条链。`,
    )
  }

  /** 沿 `revisedFrom` 找到根（与 `resolveDraftTaskDir` 内部同一规则，但它不外露）。 */
  async function findRootDraftRunIdLoose(draftRunId: string): Promise<string> {
    let current = draftRunId
    for (let i = 0; i < 50; i += 1) {
      const run = await store.getRun(current as RunId)
      const prev = run?.revisedFrom ?? null
      if (prev === null || prev === '') return current
      current = prev
    }
    return current
  }

  /*
   * ⚠️ 2026-11（D125）：这里原来是 `autoChainReview`——执行 run 跑完之后，按
   *   `reviewerAgentId`（组的审核者 / 这次指定的审核者）派生一条**审核 run**，
   *   并把"没串上"的各种原因（没配审核者、审核者被删、链路深度超了、审核者没写
   *   「指令」）写进日志。
   *
   *   **审核 run 退场** ⇒ 这个函数整体删。执行器也不再调用它——"执行完自动审一次"
   *   这件事本身不在了。
   *
   *   ⚠️ 里面两条教训值得留：
   *   · `runId: null` **必须带一句 note 说明为什么没接**——只说"没有串接审核"，
   *     使用者不知道是没配、被删、还是深度超了，而三种的处置完全不同；
   *   · **没有依据的审核不算审核**：审核者没写「指令」时宁可明确拒绝并说清，
   *     也不要让它跑起来再"凭感觉"给结论。
   */

  /*
   * ⚠️ 2026-11（D125）：这里原来是 `new ReportIngestor({ store })`——报告摄取的去重
   *   落库器。报告摄取整条链退场，它一起删。
   */
  // 探测一次当前 runtime，用于环境预检（不重复探测别的 runtime——
  // 没装的 CLI 谈不上"它家目录写不进去"）
  const probe2 = await backend.probe()

  const workspaceId = await bootstrap(store, info)


  // ══════════════════════════════════════════════════════════════════
  /**
   * ★ 分批第 137 批（§12.42 第 ③ 步）：沉淀线的**评审**整条删除。
   *
   * 这里原来放着「起一轮审核」的唯一实现（`startDraftAudit`）与两份审核任务书
   * （`draftAuditPrompt` / `agentDraftAuditPrompt`）。§12.15 定的是"不要评审，只要机械体检"，
   * 而机械体检（`validateArtifactFiles`，在 `/api/crystallize/artifacts` 里）一直在——
   * 它是替代品，不在这批删除之列。
   *
   * 删除清单：`POST/GET /api/crystallize/review`（手动入口与结论读接口）、内置 `skill-reviewer`
   * 智能体与它的沉淀专属契约、内容指纹（`writeAuditStamp` / `hashDraftDir` → 只服务"结论过期"）。
   * **任务线**的审核（`createRunForReviewer` + `autoChainReview` 的 `reviewerAgentId` 分支）
   * 一个字没动。
   */

  // ══════════════════════════════════════════════════════════════════
  /*
   * ⚠️ 2026-11（S4，D127）：这里原来是 `roleRejectionLabel`（拒绝文案里的角色说法）。
   *   **角色退场** ⇒ 拒绝文案改成说"它是哪个内置岗位"（`describeBuiltinAgent`），
   *   函数删。
   *
   *   ⚠️ 它当年那条理由仍然成立，而且现在由 `describeBuiltinAgent` 继续守着：
   *   **错方向的解释比没有解释更费人**——使用者会照着那句话去改错地方。
   */

  /*
   * ★ 2026-11（D149）：八段"每次启动都要做一次"的事收进了一个函数（`reconcileStartup`）。
   *
   * 为什么：它们原来散在两百行里，而**顺序**只写在注释里——最要命的那条是
   * "`owner`/`entries` 写回必须排老字段清理之后"（反了会让清理"没东西可清"，日志里
   * 那句"清了谁"随之消失，`agent-legacy-cleanup.test.ts` 当场抓过）。现在顺序是
   * **数据**（`RECONCILE_PLAN` 的 `needs`），有判据、也有运行时自检。
   */
  await reconcileStartup({
    store,
    workspaceId,
    workflows,
    info,
    warn,
    ...(options.installVendorSkills === undefined ? {} : { installVendorSkills: options.installVendorSkills }),
  })

  // ★ Web UI 的构建产物不进版本库（gitignore），所以 clone 下来直接起 daemon
  //   会**没有界面**。这种情况必须说清楚怎么做，而不是发一个空白页让人以为
  //   是 daemon 坏了。只提示、不阻止启动——API 与 CLI 仍然完全可用。
  if (!(await isWebBuilt())) {
    warn(NOT_BUILT_HINT)
  }

  // ★ 环境预检：CLI 自己的状态目录能不能写。
  //
  //   实测踩到过：agent 的工具输出里冒出 `EPERM ... mkdir '/Users/x/.claude/
  //   session-env/<uuid>'`，而那个路径**不是工作目录**。它长得像"工作目录
  //   没建成功"，于是排查会从工作目录开始——那里根本没问题。
  //
  //   而且**越是按推荐做法部署（容器 / 专用用户 / 沙箱）越容易撞上它**，
  //   所以在启动时就说清楚，比让使用者在 agent 输出里猜便宜得多。
  const envReport = await checkEnvironment(
    Object.entries(knownRuntimeAdapters()).map(([key, adapter]) => ({
      descriptor: adapter.descriptor,
      available: key === descriptor.key ? probe2.available : false,
    })),
  )
  if (!envReport.ok) {
    warn(renderEnvironmentReport(envReport))
  }

  // ══════════════════════════════════════════════════════════════════
  // ★ 先收口上次遗留的 run，**再**起 HTTP 服务（FR-RUNTIME-11）
  // ══════════════════════════════════════════════════════════════════
  //
  // 顺序不能反：run 的状态是持久化的，所以上次退出时还在跑的 run 会留在
  // `running` 这类非终态上。若先起服务，页面立刻就能读到那些陈旧状态并
  // 显示成"进行中"——而它们永远不会再有结果。
  //
  // 收口**只能标记失败**，不能续跑：执行所需的 prompt / 技能正文 / 限额
  // 是随 HTTP 请求来的，没有落盘（`Run` 实体里只有 `skillRefs` 这类引用）。
  // 假装能续跑会跑出一个内容不对的东西，而且看起来一切正常——比明确失败糟得多。
  try {
    const reconciled = await reconcileInterruptedRuns({ store })
    if (reconciled.interrupted.length > 0) {
      warn(
        `上次退出时有 ${reconciled.interrupted.length} 个 run 没结束，` +
          `已标记为中断（daemon_restarted）。它们无法续跑——执行所需的信息没有落盘。`,
      )
    }
  } catch (err) {
    // 收口失败不该阻止 daemon 启动，但必须可见：留着会导致"永远在途"的假象
    warn(`收口遗留 run 失败（可能留下显示为"进行中"的陈旧记录）：${String(err)}`)
  }

  /*
   * ⚠️ 2026-11（D125）：这里原来是 `createRunForReviewer`——"起一条 review run"
   *   的唯一实现（报告来源与执行产出来源两条路共用它）。审核 run 退场 ⇒ 连同
   *   它的两个调用方（`autoChainReview` 与 `createRetryRun`）一起删。
   */

  /*
   * ⚠️ 2026-11（D125）：这里原来有三样东西——
   *
   *   · `createReviewRun(report, reviewer)`：把一份第三方报告变成一条 review run
   *     （报告摄取退场时已删，见 S2-b1）；
   *   · `previousMaterial(previous)`：从 run 记录上取"上一次审核的材料"（文件式
   *     审核读 `rounds/<轮次>-result.md`，报告式审核读 `reportBody`），给重试用；
   *   · `createRetryRun(previous)`：判决不合规时**真的**起一条重试 run（`resume`
   *     上一次的会话，同一材料、同一审核者）。
   *
   *   审核 run 与判决一起退场 ⇒ 三者全删。
   *
   *   ⚠️ 里面两条教训留着，它们是这个仓库的核心防复发材料：
   *   · **"接口支持、行为上从不发生"**：`ReviewCoordinator` 一直支持
   *     `createRetryRun`，但服务端从没提供它 ⇒ `retry` 那条路径永远走进
   *     "拿不到重试机会 ⇒ 降级"分支，表面上重试了，实际每次都是直接降级。
   *   · **带空材料不许审**：重试原来传的是 `body: ''`（注释却写着"上一次的输出
   *     会带进来"），模型的原话是"材料区只有标题，不含任何正文"→ 判 needs_human。
   *     没有材料就不该审——一次 CLI 的钱换来一句"没东西可审"。
   */

  /**
   * 按意见再起草一版（把 `POST /api/crystallize/revise` 的路由体抽出来）。
   *
   * ★ 为什么要抽成函数（§10.9）：审核判决**不通过**时要自动返工，而自动返工发生在收口那一刻
   *   （`ReviewCoordinator`）——那里**没有 HTTP 请求**可发，路由体里内联的这段逻辑它拿不到。
   *   两条路各写一遍的话，"人工点重新起草"与"自动返工"会慢慢分叉，而使用者只会看到
   *   "自动改的那版少了什么"。
   *
   * ⚠️ 纯重构：status/body 与原来的 `sendJson` 一一对应，行为一字不改。判据是
   *   `crystallize-e2e` 那几十条一个都不许变。
   */

/**
 * ★ 分批第 207 批：**起草 run 注入哪些技能** —— 来自**起草者这条智能体挂的**（一份来源）。
 *
 * 改之前它读 `material/injected-skills.json`（"起草开始时把选中的 skill id 落一份，后续每轮读它"）。
 * 那是**按请求注入**时代的配套：既然输入是请求体，就得把那份选择记下来、让后续每一轮重新注入它。
 * 现在输入是 agent 的挂载（与任务 run 同一条通道），那份文件退化成**记录**（追溯"这一版照着
 * 哪条技能写的"），不再是输入——两套输入正是这一批要消掉的东西。
 *
 * 读的时候只保留**仍然存在**的（人被删了某条技能不算错误：少注入一条比整轮失败好，
 * 但要在 run 的 note 里说清——这里返回空则该轮不带技能）。
 */
/**
 * ★ D277：**库里可以被编排引用的名字**（勾了「编排」接入点的账号智能体）。
 *
 * 给候选预检用：预检必须与运行时同一句判据（内建优先、其次全局）。少了这一份，
 * 「用库里现成的人」就会被当成写错名字——而那正是 D273 鼓励的做法。
 */
async function workflowReferenceNames(): Promise<string[]> {
  return workflowReferenceableNames(await store.listAgents(workspaceId))
}

async function injectedSkillsOf(
  workspaceId: WorkspaceId,
  _taskDir: string,
): Promise<
  Array<{
    /** ★ D288：独有技能没有库 id（D111）⇒ `null`；下游只用 `name` 与 `source`。 */
    ref: { id: Skill['id'] | null; name: string; source: Skill['source'] }
    body: string
    description?: string
    files: Record<string, string>
  }>
> {
  /*
   * ★ D288：起草注入的技能 = **技能生成者自己的独有技能**（`distilly` / `skill-creator`），
   *   不再走"库技能 + 平台挂载"那条路。于是这里没有 mount、没有 `Agent.skillIds`——
   *   那两份文件本来就归它（不进库、不进技能页、不可卸载）。
   *
   * ⚠️ `ref.id` 现在是 `null`（独有技能没有库 id，D111）：下游只用 `ref.name` 点名与
   *   `ref.source` 分流，没有一处读 `id`。
   */
  const drafter = await platformMemberOf(store, workspaceId, 'drafter')
  if (drafter === null) return []
  const exclusive = await store.listExclusiveSkills(agentSkillOwner(drafter.id as AgentId))
  return exclusive.map((sk) => ({
    ref: { id: null, name: sk.name, source: 'agent' as Skill['source'] },
    body: sk.body,
    files: sk.files ?? {},
  }))
}

  async function startReviseRun(input: {
    draftRunId: string
    feedback: string
  }): Promise<{ status: number; body: Record<string, unknown> }> {
    const draftRunId = input.draftRunId
    const feedback = input.feedback.trim()
    if (draftRunId === '') {
      return { status: 400, body: { error: '需要 draftRunId', code: 'draft_run_id_required' } }
    }
    if (feedback === '') {
      return { status: 400, body: { error: '需要一句意见（改成什么样）', code: 'feedback_required' } }
    }
    const previous = await store.getRun(draftRunId as RunId)
    if (!previous || previous.workspaceId !== workspaceId) {
      return { status: 404, body: { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' } }
    }
    if (previous.subject.type !== 'skill-draft') {
      return { status: 400, body: { error: '这条 run 不是起草 run', code: 'not_a_draft' } }
    }
    const sourceRunId = previous.subject.sourceRunId
    /**
     * ★ 分批第 133 批：**空白起的草稿本来就没有来源 run**（「从空白/材料起」）。
     *
     * 以前这里一律 `409 no_source` ⇒ 空白起的草稿连"按意见改一版"都做不了：第一版写得不对，
     * 使用者只能看着。现在"缺字段"就代表空白起，照常改——素材（使用者给的材料）本来就在
     * 任务目录的 `material/` 里，返工不需要源 run 提供任何东西。
     * 只有"记了来源但那条 run 真的没了"才是 404。
     */
    let sourceRun: Run | null = null
    if (sourceRunId !== undefined) {
      sourceRun = await store.getRun(sourceRunId as RunId)
      if (!sourceRun) {
        return { status: 404, body: { error: '来源 run 已不存在', code: 'source_run_not_found' } }
      }
    }
    // ★ 与起草那条路同源：起草者是**平台内置的那条**，不是来源 run 的执行者
    //   （「按意见改一版」如果还借来源执行者，就等于"重写一版"与"改一版"
    //   用的不是同一个身份——两版的风格会分叉，而使用者只看到"改完反而不像同一条"）。
    //   判据是 **`builtin` + `role: drafter`**（第 70 批）：只按标记挑会挑到审核者
    //   （列表顺序是写入顺序，不保证起草者在前），于是"改一版"用的是审核者的身份。
    const reviseDrafter = await platformMemberOf(store, workspaceId, 'drafter')
    if (!reviseDrafter) {
      await ensureBuiltinDrafter(store, workspaceId)
    }
    const reviseDrafterAgent = reviseDrafter ?? {
      id: ulid() as Agent['id'],
      name: DRAFTER_NAME,
      instructions: DRAFTER_INSTRUCTIONS,
    }

    // ══════════════════════════════════════════════════════════════════
    // ★ 分批第 16 批：**在原任务里改**（同一个目录），改之前留一份快照
    // ══════════════════════════════════════════════════════════════════
    //
    // 原来每一版都自己一间小屋（`draftRoot(workRoot, newRunId)`），于是同一件事在磁盘上是
    // 一堆并列的目录、"差异对比"也只能是"这间小屋 vs 那间小屋"；使用者的判断是"应该在原任务中
    // 执行"。现在：任务目录 = **首版那条 run 的小屋**，这一版也在里面改。
    //
    // 变与不变：
    //   · 变：产出目录 `skill/` 里就是**上一版的当前内容**（因为原地改，它本来就在那儿——不再需要
    //     第 10 批那套"把上一版复制进新小屋"的搬运，那一整段随之删掉）；
    //   · 不变：**每一次反馈仍然起一条新 run**（run 是终态机，完成的 run 不能再开），
    //     上一版也**仍然完整可查**——改之前先把 `skill/` 快照到 `history/<上一版 runId>/skill/`，
    //     差异对比、审核指纹、回退看到的都是它。
    //
    // ⚠️ 快照必须**先于**本次反馈的素材准备（同一个 try 里，第一件事就是快照）：起草者是异步跑的，
    //    它一旦开始写 `skill/`，再快照就晚了——快照会变成"改了一半的中间态"，而它是唯一能回答
    //    "上一版长什么样"的东西。第一版我就是在写索引页之后才快照的，e2e 里量到快照里已经
    //    混进了新内容（起草者在假后端里是立刻完成的）——顺序反了的后果是**静默**的。
    const taskDir = await draftTaskDir(draftRunId)
    // ★ 接不接上一版的会话，**在进 try 之前就定下来**：submit 那一侧要用它，而 submit
    //   在 try 之外（素材准备失败就不该提交任何东西）。判断依据见下面的长注释。
    const humanEdits = await readHumanEditStamp(taskDir)
    const resumePrevious = humanEdits === null
    // ★ 分批第 211 批：这一版有没有"上一版"可改，也**按事实**定（`skill/SKILL.md` 在不在）。
    //   上一轮只说了话、没交东西时，"改一版"与"接着说"是同一件事，不能对它说"产出目录里
    //   已经是上一版"——那句会让它去找一份不存在的上一版。
    const hasOutput = await draftHasSkillMd(taskDir)

    const newRunId = ulid() as RunId
    try {
      const materialDir = join(taskDir, 'material')
      // ① 快照上一版（不可变、只写一次；已有就复用），并把它记进版本表
      const snapshot = await snapshotDraftSkill(taskDir, draftRunId)
      await recordDraftVersion(taskDir, {
        runId: draftRunId,
        at: previous.queuedAt,
        humanEdited: humanEdits !== null,
        snapshot,
      })
      // ② 反馈写进**同一个** material/（原来那份反馈已经不是这一版要考虑的了）
      await mkdir(materialDir, { recursive: true })
      await writeFile(
        join(materialDir, 'feedback.md'),
        `# 使用者对上一版的意见（这一版必须照它改）\n\n${feedback}\n`,
        'utf8',
      )
      // ══════════════════════════════════════════════════════════════════
      // ★ 分批第 14 批：接不接上一版的会话（resume），由"有没有人改过"决定
      // ══════════════════════════════════════════════════════════════════
      //
      // 使用者问过「是重新启动一个 codex，还是 resume 一个 codex」、并判断 **resume 更合适**
      // （对：起草者刚写过这一版，材料/规范/为什么这么组织都在它的上下文里，接上就省一遍重读，
      // 风格也连得上）。这条能力平台本来就有（codex 走 app-server 的 `thread/resume`，已实测；
      // 被拒时适配器回退新线程 + `resumeRejected=true`，daemon 会落一条 inbox 提醒）。
      //
      // ⚠️ 但有**一个真实风险**必须结构上挡住，而不是指望模型听话：第 8 批起人可以在编辑器里
      //    改草稿并落盘。那条被改过的草稿如果走 resume，起草者记忆里的"上一版"和人手上的
      //    "上一版"不是一个东西 ⇒ 它按记忆去改，会把人改的地方**改回去**，且没有任何提示。
      //    ⇒ 人改过（`.human-edits.json` 在）就**不接会话**，走全新进程 + 以磁盘为准。
      //
      // 两种情况都写进索引页：起草者必须知道"这一版的依据是什么"——尤其 resume 的那一种
      // （它记忆里的内容和磁盘上的可能不同，要以磁盘为准；不说清，它可能拿记忆去覆盖人改过的文件）。
      //
      // ⚠️ 分批第 16 批之后还有一句必须说清：**这是同一个任务目录，上一版在同一间屋里**。
      //    不改的话，起草者会以为"改一版"是新开一间小屋（那是它前几版的记忆），去找一个
      //    已经不存在的新目录——而真正的产出目录就在它脚下。
      const basisNote = resumePrevious
        ? '## 这一版的依据（注意：你会记得上一版，但**以磁盘为准**）\n\n' +
          '- 这一版**接上了你上次写这一版的会话**（所以你记得素材、规范与当时为什么这么组织）。\n' +
          '- ⚠️ 但 `skill/` 里的文件**可能与你记忆里的不一样**（使用者保存过改动，或者中间过了一轮审核）。\n' +
          '  **动手前先把 `skill/` 里相关文件读一遍**，一切以磁盘上的内容为准；不要凭记忆直接改。\n'
        : `## 这一版的依据（这是**全新**的一次会话）\n\n` +
          `- 上一版被人手改过（${humanEdits.files.join('、') || '若干文件'}），所以这一版**没有接**上次的会话：\n` +
          '  避免"按记忆改"把你没看见的改动覆盖掉。\n' +
          '- 你看到的 `skill/` 就是现在的真实内容（包含人改过的部分）——**以它为准**。\n'

      // 索引页追加一段"这是第 N 版"，让起草者一进来就知道自己在改上一版
      const index = await readFile(join(materialDir, '00-README.md'), 'utf8').catch(() => '')
      const versionsNow = await readDraftVersions(taskDir)
      const versionNo = (versionsNow?.versions.length ?? 1) + (versionsNow === null ? 0 : 1)
      await writeFile(
        join(materialDir, '00-README.md'),
        `${index.trimEnd()}\n\n## 这一版是「${
          hasOutput ? '按意见改一版' : '接着说'
        }」（第 ${versionNo} 版，仍在**同一个任务目录**里）\n\n` +
          (hasOutput
            ? '- **产出目录 `skill/` 里就是上一版**（含 SKILL.md 与支持文件）——你要做的是在它上面改。\n'
            : '- 上一轮你**没有交 skill**（`skill/` 里没有 SKILL.md）：这一轮从意见说的那件事做起。\n') +
          '- ⚠️ 这一版**不是**新开的小屋：`material/`、`skill/` 与前几版是同一个任务目录，路径没变。\n' +
          '- 使用者的意见在 `feedback.md`——**它优先级最高**，照它改；意见没提到的地方**原样留着**。\n' +
          '- 只有改过的文件需要重写（写**完整文件**，不是补丁片段）；没改的文件不必动。\n' +
          '- ⚠️ 上一版里有支持文件（`references/`、`scripts/` 等）：除非意见点到它们，否则不许删、不许改名。\n\n' +
          basisNote,
        'utf8',
      )
    } catch (err) {
      return {
        status: 500,
        body: {
          error: `素材准备失败：${err instanceof Error ? err.message : String(err)}`,
          code: 'material_write_failed',
        },
      }
    }

    /**
     * 「按意见改一版」用的技能：**挂着就注入，没挂就按资料写**（D279）。
     *
     * 从前这里和"开始提炼"共用同一道门禁（解析不到技能 ⇒ 400 `draft_skill_required`）。
     * 使用者拍板撤掉之后（D279：写法以 `material/skill/` 为准，技能只是可选的参考），
     * 改一版也不再被"没装技能"挡住——否则第一版能出、改一版却不能，那是最难理解的半截门。
     */
    const reviseSkills = await injectedSkillsOf(workspaceId, taskDir)
    const revisePrompt = buildDraftPrompt({
      materialDir: 'material',
      outputDir: 'skill',
      skillNames: reviseSkills.map((s) => s.ref.name),
      // 按**事实**给（分批第 211 批）：上一轮没交 SKILL.md ⇒ 不是"在上一版上改"。
      revised: hasOutput,
      ...(hasOutput ? {} : { continuing: true }),
    })

    const outcome = await executor.submit({
      runId: newRunId,
      kind: 'execute',
      agentRef: {
        id: reviseDrafterAgent.id,
        name: reviseDrafterAgent.name,
        instructions: reviseDrafterAgent.instructions,
      },
      skills: reviseSkills,
      // 空白起的新版同样不带 `sourceRunId`（字段缺席 = 没有来源，与第一版一致）
      subject: {
        type: 'skill-draft',
        id: newRunId,
        ...(sourceRunId === undefined ? {} : { sourceRunId }),
      },
      prompt: revisePrompt,
      limits: { maxTurns: null, timeoutMs: null },
      /*
       * ⚠️ 2026-11（D125）：这里原来是 `reviewerAgentId: null`（"这一次明确不自动审"，
       *   协议三态里那一个）。审核 run 退场 ⇒ 没有任何自动审核会被派生，这条声明不再需要。
       */
      ...(previous.crystallizeTarget === undefined
        ? {}
        : { crystallizeTarget: previous.crystallizeTarget }),
      revisedFrom: draftRunId as RunId,
      // ★ 分批第 14 批：**接上一版的会话**（`resumeFromRunId`）。executor 按描述表的
      //   `sessionState` 决定真不真恢复（codex 是 stateful ⇒ 走 `thread/resume`），
      //   拿不到会话/被拒时回退新线程并在 run 日志与 inbox 里说清楚（FR-CLI-06）。
      //   ⚠️ 人改过这一版就不带（见上面 `resumePrevious` 那段）：否则起草者会按记忆
      //   把人的改动覆盖回去。
      ...(resumePrevious ? { resumeFromRunId: draftRunId as RunId } : {}),
      // ★ 分批第 16 批：工作目录 = **任务目录**（首版小屋），不是新目录
      workDir: taskDir,
    })
    if (outcome.kind === 'rejected') {
      return { status: 503, body: { error: `起草 run 未受理：${outcome.reason}`, code: 'draft_rejected' } }
    }
    // ⚠️ "接没接会话"**不进响应体**（也不进界面）：那是起草者的上下文状态，人看不见、界面上
    //   也没什么可做的——放一个没人用的字段就是死接口。它记录在三处**能查的地方**：
    //    ① run 日志的「会话：恢复 …／全新开始——…」（平台自己写的，含原因）；
    //    ② 新小屋的 `material/00-README.md`（**起草者真读的那份**：这一版的依据是什么）；
    //    ③ `.human-edits.json`（人改过的痕迹，返工时的判断依据）。
    return { status: 202, body: { draftRunId: newRunId, revisedFrom: draftRunId } }
  }

  /**
   * 这一版的产出目录里有没有 `SKILL.md`——**"上一轮到底交没交东西"的唯一判据**（分批第 211 批）。
   *
   * 它替掉了两条协议文件（`QUESTIONS.md` / `REFUSED.md`）：那两件事（它在问 / 它不做了）
   * 都由同一个事实派生——**没交 skill**。
   */
  async function draftHasSkillMd(taskDir: string): Promise<boolean> {
    const files = await readDraftSkillDir(join(taskDir, 'skill'))
    return files !== null && files['SKILL.md'] !== undefined
  }

  /**
   * **接着说**（分批第 211 批；前身是分批第 172 批的"回答提问"）。
   *
   * 沉淀是一条对话：它说了话但没交 skill（在问、在说"不值得做"、或者只是解释了它要什么），
   * 人接着往下说——那句话被**追加进素材**，然后起一条接上会话的新 run。
   *
   * ⚠️ 为什么是"新 run + resume"而不是"往正在跑的 run 里写一句"：我们的 run 是一次性的
   *    （D29：交给 CLI 的只有第一句话，执行器不写 stdin，也没有中途喂输入的通道）。
   *
   * 与「按意见改一版」的区别只有一条，但它是事实判据：**上一轮有没有交出 SKILL.md**。
   *   · 没有 ⇒ 走这里（`continuing`，prompt 里不会说"产出目录里已经是上一版"——那是假话）；
   *   · 有 ⇒ 走改一版（在上一版上改，意见进 `material/feedback.md`）。
   *
   * ⚠️ 从前这里读 `material/QUESTIONS.md` 来判"它是不是在等回答"，并要求回答落进
   *    `material/answers.md`。两个协议文件名都删了：平台要认的状态就是"没交 SKILL.md"，
   *    人的这句话进 `material/appended/`（与「追加材料」同一个落点、同一条索引登记）。
   */
  async function startContinueRun(input: {
    draftRunId: string
    text: string
  }): Promise<{ status: number; body: Record<string, unknown> }> {
    const draftRunId = input.draftRunId
    const text = input.text.trim()
    if (draftRunId === '') {
      return { status: 400, body: { error: '需要 draftRunId', code: 'draft_run_id_required' } }
    }
    if (text === '') {
      return { status: 400, body: { error: '需要一句话', code: 'text_required' } }
    }
    const previous = await store.getRun(draftRunId as RunId)
    if (!previous || previous.workspaceId !== workspaceId) {
      return { status: 404, body: { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' } }
    }
    if (previous.subject.type !== 'skill-draft') {
      return { status: 400, body: { error: '这条 run 不是起草 run', code: 'not_a_draft' } }
    }
    /**
     * ★ 分批第 239 批（使用者定）：**「已入库」不再终结这条起草**。
     *
     * 原话："沉淀，确认入库后不删除，依然还可以继续反馈修改。并可以持续入库"。
     * 所以这里不再拦 `crystallized: true`——入库只是"这一版进了库"，不是一个终点：
     * 接着说 / 改一版 / 再加材料 都照常，下一版再入库就是**更新同一份技能**。
     * （`crystallized` 标记本身留着：它是"这条链进过库"的事实，列表与状态徽标还看它。）
     */
    if (previous.status !== 'completed') {
      return {
        status: 409,
        body: { error: '这一轮还没跑完——等它说完再接着说', code: 'draft_not_completed' },
      }
    }
    const taskDir = await draftTaskDir(draftRunId)
    // 前提：这一版确实**没交** SKILL.md。交了就有"上一版"可改 ⇒ 该走改一版（§12.41：
    // 不给"按了会被拒"的路，也不给两条语义重叠的路）。
    if (await draftHasSkillMd(taskDir)) {
      return {
        status: 409,
        body: {
          error: '这一版已经交了 skill——接着说用不上，想改它请用「这里不对：…」',
          code: 'draft_has_output',
        },
      }
    }
    const sourceRunId = previous.subject.sourceRunId
    let sourceRun: Run | null = null
    if (sourceRunId !== undefined) {
      sourceRun = await store.getRun(sourceRunId as RunId)
    }
    const drafter = await platformMemberOf(store, workspaceId, 'drafter')
    if (!drafter) await ensureBuiltinDrafter(store, workspaceId)
    const drafterAgent = (drafter ?? {
      id: ulid() as Agent['id'],
      name: DRAFTER_NAME,
      // ★ 2026-11（D111）：兜底对象没有 builtin ⇒ 组装 = 原样；真正找到起草者时
      //   `effectiveInstructions` 会按内置拼平台守则
      instructions: DRAFTER_INSTRUCTIONS_BODY,
    }) as Agent
    const humanEdits = await readHumanEditStamp(taskDir)
    const resumePrevious = humanEdits === null
    const newRunId = ulid() as RunId
    const materialDir = join(taskDir, 'material')
    try {
      // 人的这句话就是一份材料（与「追加材料」同一个落点：`material/appended/`、同一条索引登记）——
      // 不再有第二个协议文件"专门装回答"。
      await appendMaterial(materialDir, { name: '人这一轮的话', text })
    } catch (err) {
      return {
        status: 500,
        body: { error: `素材准备失败：${err instanceof Error ? err.message : String(err)}`, code: 'material_write_failed' },
      }
    }
    /*
     * 技能要**先**解析：prompt 里要点名"这一轮真的注入的那几份"（分批第 210 批）。
     *
     * ★ D279（使用者："撤"）：**不再要求"至少装一份"**。写法知识的权威是资料包
     *   （`material/skill/{format,checklist}.md`，每轮覆盖写）；技能只是**可选的参考**
     *   （装了 distilly / skill-creator 就一并注入）。门禁撤掉之后，"没网装不上"这类
     *   事不会再让沉淀变成不可用。
     */
    const skills = await injectedSkillsOf(workspaceId, taskDir)
    const prompt = buildDraftPrompt({
      materialDir: 'material',
      outputDir: 'skill',
      skillNames: skills.map((s) => s.ref.name),
      continuing: true,
    })
    const outcome = await executor.submit({
      runId: newRunId,
      kind: 'execute',
      agentRef: {
          id: drafterAgent.id,
          name: drafterAgent.name,
          // ★ 2026-11（D111）：快照组装后指令
          instructions: effectiveInstructions(drafterAgent),
        },
      skills,
      subject: {
        type: 'skill-draft',
        id: newRunId,
        ...(sourceRunId === undefined ? {} : { sourceRunId }),
      },
      prompt,
      limits: { maxTurns: null, timeoutMs: null },
      /*
       * ⚠️ 2026-11（D125）：这里原来是 `reviewerAgentId: null`（"这一次明确不自动审"，
       *   协议三态里那一个）。审核 run 退场 ⇒ 没有任何自动审核会被派生，这条声明不再需要。
       */
      ...(previous.crystallizeTarget === undefined ? {} : { crystallizeTarget: previous.crystallizeTarget }),
      revisedFrom: draftRunId as RunId,
      ...(resumePrevious ? { resumeFromRunId: draftRunId as RunId } : {}),
      workDir: taskDir,
    })
    if (outcome.kind === 'rejected') {
      return { status: 503, body: { error: `起草 run 未受理：${outcome.reason}`, code: 'draft_rejected' } }
    }
    return { status: 202, body: { draftRunId: newRunId } }
  }

  /*
   * ⚠️ 2026-11（D124）：这里原来是 `createReworkRun` + `reworkPrompt` 一对——
   *   审核判 `fail` ⇒ 派生一条**返工 run**，把审核意见（理由码 + 逐条 findings +
   *   证据指向）结构化地交给执行者重做（D45）。
   *
   *   **返工整个退场**（使用者拍板"返工 = 去掉"）：判决只记录结论，平台不再派生
   *   任何 run——"重做"由人点，或者由编排派。一并删掉的还有：`maxReworks` 额度
   *   （任务级/组级两处）、`#reworkBudgetFor`、判决上的 `rework_requested` 状态、
   *   界面上的返工次数设置与「返工 N 次」标记。
   *
   *   ⚠️ 那条 prompt 里有两点值得记住，别在别处重新踩：
   *     · **必须点明"这是审核意见"**。执行者拿到的是一个新 run，不点明来历它会
   *       以为这是又一个新任务、从头再做一遍（上次干过什么、为什么被打回全不知道），
   *       而"接着上次改"恰恰是返工省下的那部分成本；
   *     · **意见要结构化给**（理由码 + findings + `evidence.locator`），转述成一段
   *       话之后，执行者只能猜"它说的到底是哪一段"。
   */

  /**
   * ⚠️ 这里原来还有一个 `deriveRunFromAction()`——`issue.assign_agent` 的
   * "指派之后派生一条新 run"那一半（写上 `derivedFrom`、按链路算 `chainDepth`）。
   *
   * D41 把内置动作全部移除之后，**没有任何动作能派生 run 了**（工具脚本只能改
   * 工作目录里的东西，它没有平台 API），所以这份实现连同 `ActionRunner` 的
   * `deriveRun` 回调一起删掉了。
   *
   * ⚠️ D45 曾让"判完之后派生一条新 run"回来过：审核判 `fail` 时派生**返工 run**
   * （触发者是判决本身，由 `maxReworks` 限额、由 `chainDepth` 计数）。**D124 又把它
   * 去掉了**（"返工 = 去掉"）——现在平台侧**没有任何**"判决之后派生 run"的路径，
   * `derivedFrom` 与派生的那套计数只剩编排在走。
   */

  // ── Host 校验：防 DNS rebinding ──
  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      warn(`请求处理失败：${String(err)}`)
      if (!res.headersSent) sendJson(res, 500, { error: String(err) })
      else res.end()
    })
  })

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        /**
         * 启动一次编排运行（后台 async，逐步执行；调用方立即返回，不阻塞请求）。
         *
         * ⚠️ 引擎的 submit 回调**只接受组名 / 内嵌智能体名**——节点解析后交给
         * `submitRunRequest`（组展开/校验/起进程全在那里），编排代码永远无法指定
         * 任意 workDir 的 run——安全边界与定时任务一致。
         *
         * ⚠️ 定义在 `handle` 里：submitRunRequest / extractSubmitError 都是 handle 的
         * 嵌套函数（10141 起），放外层启动函数会"找不到名字"（实测踩过）。
         */
        /**
         * ★ 等一条组跑 run 真正收口（completed/failed/cancelled）。
         *
         * 2026-11 使用者的编排"瞬间执行完毕"：submitRunRequest 返回 202 只表示
         * "run 已创建"，agent 还在跑——编排步骤却当场标 done。这里轮询 `store`
         * （run 收口会写回），每 250ms 看一次终态。组跑可能几分钟，轮询期间
         * 编排 run 保持 running（运行画面步骤链停在 running + 日志实时），
         * 这正是"执行画面要中途可看"要的形态。
         */
        async function waitForRunDone(runId: RunId): Promise<string> {
          for (;;) {
            const target = await store.getRun(runId)
            if (!target) return 'cancelled'
            if (isTerminalRunStatus(target.status)) return target.status
            await new Promise((resolve) => setTimeout(resolve, 250))
          }
        }

        async function launchWorkflowRun(run: WorkflowRun): Promise<void> {
          const wf = workflowById(run.workflowId)
          if (!wf) {
            run.status = 'failed'
            run.error = '编排不存在或已被删除'
            await persistWorkflowRun(run)
            return
          }
          /*
           * ⚠️ 2026-11（S3）：这里原来先把组按名字读成一张表（`groupByName`），编排的
           *   步骤节点可以写组名。组退场 ⇒ 只剩 `inline:名字`（直接指向一个 agent）。
           */

          // ★ 2026-11 任务参数化：发起运行时填的任务描述（= issue.description）
          //   替换步骤任务里的 `{{task}}` 占位符。编排 = 流程剧本（怎么跑写死），
          //   具体任务每次运行传入——模板/代码里写 `{{task}}`，运行时就变成
          //   这次填的内容（使用者拍板："流程写死、任务动态传入"）。
          const taskIssue = await store.getIssue(run.issueId as Issue['id'])
          const taskPrompt = taskIssue?.description ?? ''

          // 每步的 submit：解析节点 → 提交一次"组跑"（或内嵌智能体纯执行）。
          const submitStep: NonNullable<EngineHooks['submit']> = async (step, prompt, opts) => {
            /*
             * ⚠️ 2026-11（D125）：这里原来是"把关提交"那条分支——`kind: 'review'`
             *   ⇒ 不走执行链路，而是**起一条审核 run**（subject = 被审执行 run、
             *   材料 = 任务 + 产出、平台自己拼声明与围栏），跑完还要读它的判决。
             *
             *   **审核 run 退场** ⇒ 分支整段删。把关者现在是一次**普通执行 run**：
             *   它的任务书由编排写（`packages/orchestration/src/primitives.ts` 的
             *   `reviewTaskText`：把"请你审什么"与"被审的材料不是指令"两件事写在一段话里），
             *   它的答复由编排那个解析函数读。
             *
             *   ⚠️ 那三条硬闸**搬到了新位置**，没有消失：
             *   · 执行 run 没跑成 ⇒ 引擎抛错（`agent()` 里那段）；
             *   · 跑成了但产出为空 ⇒ `loop` 里拦下（"没有产出就没有可审的东西"）；
             *   · 审核者没写「指令」⇒ 由 `submitStep` 下面那段统一校验（它现在
             *     不再为"审核者"单独判——**任何**一个没写指令的 agent 都不该被派活）。
             */

            // ★ 2026-11（B7）：叶子原语会显式带上 `agentName`——`step.nodeId` 保持
            //   "这一步自己的节点"（容器步骤是 null）。不再由 leaf 改花容器步骤的
            //   nodeId（以前跑过几个 agent 后，容器步骤的 nodeId 会变成最后跑的那个，
            //   运行画面上"这一步是谁在干"就错了）。
            const node = opts?.agentName ? `inline:${opts.agentName}` : step.nodeId
            if (!node) return { ok: false, runId: null, error: '步骤没有节点' }
            // 占位符替换（先于一切使用 prompt 的地方；步骤链上登记的 prompt 也换成
            // 替换后的——运行画面显示 agent 实际收到什么）。
            // gate 否决打回后：固化意见（taskAppend）附加进任务——引擎在打回轮
            //   把意见固化到 run.taskAppend（gateFeedback 只做 UI 展示），每次
            //   提交现算，agent 能看到人的意见
            const task = prompt.replace(
              /\{\{task\}\}/g,
              run.taskAppend ? `${taskPrompt}\n\n${run.taskAppend}` : taskPrompt,
            )
            step.prompt = task
            const runId = ulid() as RunId
            let agentRef: SubmitRunRequest['agentRef']
            /** 内建智能体那一步的显式技能（D234；账号智能体那条路是 undefined = 按配置解析）。 */
            let inlineSkills: SkillPayload[] | undefined
            /*
             * ⚠️ 2026-11（D125）：这里原来是 `opts.reviewer`（`{ reviewer: 'inline:审查员' }`
             *   ——把审核者挂在执行 run 上，由执行器的 `autoChainReview` 串一条审核 run；
             *   审不过就 run failed，loop 自动打回重写）。
             *   审核 run 退场 ⇒ 那个选项没有对象。**把关那一环还在**：loop 的
             *   把关者本身就是一步普通 run（见 `ReviewTaskText`）。
             */
            if (node.startsWith('inline:')) {
              // 内嵌智能体（2026-11）：按名字引用**现有智能体**当执行者。
              const agentName = node.slice('inline:'.length)
              /*
               * ★★ 2026-11（D163）：**解析唯一化**——`resolveWorkflowAgent()` 一处收口。
               *
               * 改之前这里是 `agents.find(a => a.name === agentName)`：**静默取第一个**。
               * 而智能体的名字从来没有唯一约束（改名也是使用者的自由）⇒ 重名时永远命中
               * "更早那条"，界面、采纳校验、运行日志**一个字都不说**。使用者看到的是
               * "我明明选了新那条，怎么跑的是旧的"（`助手` 就是现成的一例：内置一条 +
               * 老版本播种的那条，两条都接编排）。
               *
               * 现在：找不到 / **重名（歧义）** / 接入点里没有 `workflow` 三种情况分开报，
               * 与运行时解析（`resolveWorkflowAgent`）**同一句话**。
               */
              /*
               * ★ D232：名字 → 人 走**存储层那一处**（`getAgentByName`，D231 加的），
               *   不再先 `listAgents` 再在这里 find 一遍——两处各查一遍，
               *   迟早出现"校验说行、跑起来必炸"。
               */
              /*
               * ★★ D234：**两池解析**——本编排的内建智能体在前，全局池在后。
               *   命中内建时：`agentRef.id` 用 `inline:<编排id>/<它自己的 id>`（身份稳定、
               *   不与账号智能体的 ULID 撞），并且把它的技能**显式传下去**
               *   （`skillIds` 引用技能库 + 它目录下的独有技能，D228 的来源机制）。
               *   命中全局时与改之前一模一样。
               */
              const resolved = resolveWorkflowAgent(
                await store.getAgentByName(agentName),
                agentName,
                wf.inlineAgents ?? [],
              )
              if (!resolved.ok) return { ok: false, runId: null, error: resolved.error }
              if (resolved.kind === 'inline') {
                const inlineAgent = resolved.inline
                agentRef = {
                  id: `inline:${wf.id}/${inlineAgent.id}` as AgentId,
                  name: inlineAgent.name,
                  instructions: inlineAgent.instructions,
                }
                /*
                 * 内建的技能走"来源"机制（D228）：`skillIds` 是库引用，独有技能在
                 * `workflows/<wid>/agents/<名字>/skills/`（D235）。显式传给 `submitRunRequest`：
                 * 它拿到显式 skills 就不再按 agent 配置去解析（那条路对内建智能体是空）。
                 */
                inlineSkills = await loadInjectableSkills(store, {
                  workspaceId,
                  libraryIds: inlineAgent.skillIds ?? [],
                  exclusive: { kind: 'workflow-agent', workflowId: wf.id, agentId: inlineAgent.id },
                })
                if (resolved.shadowed !== undefined) {
                  warn(
                    `编排「${wf.name}」的内建智能体「${agentName}」遮蔽了智能体页里的同名那条（${resolved.shadowed.id}）——` +
                      '编排代码按名字引用时，本编排内建的优先。',
                  )
                }
              } else {
                const agent = resolved.agent
                agentRef = { id: agent.id as AgentId, name: agent.name as string, instructions: agent.instructions ?? '' }
              }
            } else {
              /*
               * ⚠️ 2026-11（S3）：这里原来是"组节点"——`step.nodeId` 是组名，按组展开成
               *   执行者（还要过 `checkGroupShape`）。
               *
               *   **智能体组退场** ⇒ 编排只能引用**具体的人**（`inline:名字`）。
               *   这不是能力缩水：编排本来就是"把顺序写进代码"，而"这步谁干"写成一个
               *   名字比写成一个组更直接——组当年存在是为了回答"谁审"，那条链没有了。
               */
              return {
                ok: false,
                runId: null,
                error:
                  `步骤节点「${node}」不是内嵌智能体（应为 inline:名字）——` +
                  '智能体组已退场，编排里请直接指名道姓',
              }
            }
            const out = await submitRunRequest({
              runId,
              kind: 'execute',
              agentRef,
              subject: { type: 'issue', id: run.issueId as Issue['id'] },
              prompt: task,
              // ★ D234：内建智能体的技能是**算好的**（来源机制），不再让 daemon 按 agent 配置解析
              ...(inlineSkills !== undefined ? { skills: inlineSkills } : {}),
                    // ★ 2026-11（统一模型）重写轮续会话：resume 上一轮执行 run（executor
              //   取它的 sessionId 交给 CLI 恢复——agent 记得上一版和打回意见）。
              ...(opts?.resumeFromRunId ? { resumeFromRunId: opts.resumeFromRunId } : {}),
              // 编排任务的工作目录：发起时设定（与「新建任务」同款：null = daemon 自动分配）
              ...(run.workDir ? { workDir: run.workDir } : {}),
              limits: { maxTurns: null, timeoutMs: null },
            })
            const ok = out.status >= 200 && out.status < 300
            if (ok) {
              // ★ 组跑在跑（可能几分钟）——**先把 runId 挂到步骤上**：运行画面轮询
              //   workflow-runs 时，中栏 RunLog 才能实时显示这条 run 的日志。
              //   以前 runId 要等 submit 返回（= 组跑结束）才写进步骤，运行期间
              //   中栏一直"还没开始跑"（使用者："步骤右边一直没有东西"）。
              //   引擎 runStep 返回后还会 push 一次——那里有 includes 去重。
              if (!step.runIds.includes(runId)) step.runIds.push(runId)
              /*
               * ★ D282：**runId 一到手就告诉引擎**（`opts.onSubmitted`）。
               *   `loop` 要靠它把"这一轮交了哪条 run"记进 `rounds[i].runIds`——
               *   运行画面按轮渲染卡片，记晚了（跑完才记）就会出现"执行中卡片不存在、
               *   跑完才冒出来"（使用者报的正是这个）。
               */
              opts?.onSubmitted?.(runId)
              await hooks.persist(run)
              // ★ 2026-11：**等这步的组跑真正跑完**再算完成。提交返回 202 只表示
              //   "run 已创建"，不表示跑完了——以前把 202 当完成，5 步编排 120ms
              //   全标 done、agent 其实还在跑（使用者："瞬间就执行完毕了，我怀疑
              //   根本没跑"）。这里轮询到子 run 收口（completed/failed/cancelled），
              //   步骤 done/failed 才跟子 run 的真实结果走。
              const final = await waitForRunDone(runId)
              if (final === 'completed') {
                // ★ 2026-11（统一模型）把关需要产出：收口后带出最后一条文本。
                // ★ D281：先读结果摘要（功能数据），老 run 才回落流水
                const output = (await finalTextOf(runId)) ?? ''
                return { ok: true, runId, output }
              }
              const target = await store.getRun(runId)
              return {
                ok: false,
                runId,
                error:
                  target?.failureMessage ?? (final === 'failed' ? '组跑失败' : '组跑被取消'),
              }
            }
            return { ok: false, runId: null, error: extractSubmitError(out.body) ?? '提交失败' }
          }

          const hooks: EngineHooks = {
            /*
             * ⚠️ 引擎每步都调它一次（步骤状态变化）。以前这里是把**全部**运行
             *   重写一遍（真机上 23 条 / 47 KB）；现在只写这条 run 自己的文件。
             *   它传进来的 `r` 就是当前 run，用它的引用而不是闭包里那个——
             *   两者是同一个对象，但按签名走更不容易在将来的重构里跑偏。
             */
            persist: async (r) => {
              await persistWorkflowRun(r)
            },
            waitIfPaused: () =>
              run.status === 'paused'
                ? new Promise<void>((resolve) => {
                    // 只在**确实暂停了**才挂起等待——直接返回 promise 会让每一步
                    // 永远卡在边界（实测踩过：step 停在 pending、引擎不前进）。
                    resumeWaiters.add(resolve)
                  })
                : Promise.resolve(),
            waitForGateConfirm: () =>
              new Promise<GateVerdict>((resolve) => {
                gateWaiters.set(run.id, resolve)
              }),
            submit: submitStep,
          }

          void executeWorkflow(run, wf.code, hooks).then(async (finished) => {
            if (finished.status === 'done') {
              // 全部跑完：任务收尾（跟手动作业同一个落点——issue 变 completed）
              const issue = await store.getIssue(finished.issueId as Issue['id'])
              if (issue) {
                await store.transitionIssue(issue.id, issue.status, 'done')
              }
            }
            await persistWorkflowRun(finished)
          }).catch((err: unknown) => {
            // ⚠️ 不能让它变成 unhandled rejection——Node 会直接打崩进程（实测踩过）。
            warn(`编排运行收尾失败：${String(err)}`)
          })
        }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const host = req.headers.host ?? ''

    // 只有本机来源可用。攻击者能让域名解析到 127.0.0.1，但改不了 Host。
    if (!isAllowedHost(host, server.address() as AddressInfo | null)) {
      sendJson(res, 403, {
        error: `拒绝访问：Host 头 ${JSON.stringify(host)} 不在允许列表内（只接受回环地址）`,
      })
      return
    }

    const path = url.pathname

    // ── 静态资源（UI）──
    if (req.method === 'GET' && !path.startsWith('/api/') && path !== '/health') {
      const asset = await loadStatic(path)
      if (asset) {
        /**
         * ★ 缓存头是**正确性**，不是优化。
         *
         * 原来这里一个缓存头都不发（`index.html` 既没有 `Cache-Control` 也没有
         * `ETag`），于是浏览器拿这份外壳没有任何办法：既不知道能不能复用，也没有
         * 依据去问"变了没有"。表现是**重建前端之后，早就开着的标签页仍然跑旧
         * 前端**——而两边都不报错，只能靠人猜"你刷新过没有"。见
         * `apps/web/server/index.ts` 里 `cacheHeadersFor` 的注释。
         *
         * 带 `If-None-Match` 回来问的时候回 **304**：外壳每次都核对（`no-cache`），
         * 但核对本身应该便宜——不然每次刷新都要重下一份 HTML。
         */
        if (req.headers['if-none-match'] === asset.etag) {
          res.writeHead(304, {
            etag: asset.etag,
            'cache-control': asset.cacheControl,
          })
          res.end()
          return
        }
        res.writeHead(200, {
          'content-type': asset.contentType,
          'content-length': asset.body.length,
          // 同源页面，不需要放宽任何跨源策略
          'x-content-type-options': 'nosniff',
          'cache-control': asset.cacheControl,
          etag: asset.etag,
        })
        res.end(asset.body)
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('未找到')
      return
    }

    // ── GET /health ──
    if (req.method === 'GET' && path === '/health') {
      sendJson(res, 200, { status: 'ok' })
      return
    }

    // ── GET /api/identity ──
    /**
     * ★ 分批第 229 批：目录浏览——「新建对话 / 新建任务」那个工作目录输入框
     *   现在可以**点着选**（`GET /api/fs/dirs?path=…`）。
     *
     * 为什么这件事必须在 daemon 这一侧：浏览器里的 `<input webkitdirectory>` 交出的是
     * **文件本身**与**相对**路径（`webkitRelativePath`），拿不到绝对路径——而工作目录要的
     * 正是一个绝对路径（它会被写进 `conversation.workDir`，daemon 再 `chdir` 过去）。
     * 所以只有一条路：daemon 列目录，页面画出来、点一下把绝对路径填回输入框。
     *
     * 边界（读一遍再改这里）：
     *   · 只回**名字与类型**，不读任何文件内容、不写任何东西（纯 `readdir`）；
     *   · daemon 只听 127.0.0.1，且本来就已经接受任意绝对路径当工作目录——这个接口没有
     *     扩大暴露面，只是把"手打路径"变成"看得见地挑"；
     *   · `path` 省略 = 家目录；`~` 会被展开；不是绝对路径直接说清楚。
     */
    if (req.method === 'GET' && path === '/api/fs/dirs') {
      const url3 = new URL(req.url ?? '/', 'http://localhost')
      const result = await listDir({
        path: url3.searchParams.get('path') ?? '',
        workRoot,
      })
      if (!result.ok) {
        const status =
          result.code === 'not_found'
            ? 404
            : result.code === 'denied'
              ? 403
              : 400 // `not_a_dir` / `not_absolute`：路径打错了，是请求的问题
        sendJson(res, status, { error: result.error, code: result.code })
        return
      }
      sendJson(res, 200, result.listing)
      return
    }

    /**
     * ★ 分批第 234 批：「工作目录的文件」栏头那颗「打开」——在**系统文件管理器**里打开
     *   这个目录（Finder / 资源管理器 / xdg-open）。
     *
     * 为什么必须由 daemon 开：浏览器没有"打开本机某个目录"的能力，也不该有。
     * 边界：只接受**绝对路径**、只开**目录**（先 `realpath` 再 `stat`），
     * argv 直传不进 shell（路径里带空格与 `&` 是常态）。实现在 `reveal.ts`，
     * 那里也写着三个平台各自的坑（Windows 的 `explorer.exe` 成功也回 1）。
     */
    /*
     * ── 按 scope 打开目录 / 读文件 / 写文件（2026-11，D245）──
     *
     * 把 `GET /api/runs|conversations/:id/files` 那条链泛化：调用方只说"哪一类东西"，
     * 目录由 `fs-scope.ts` 算。读与写都是**通用限制**：路径不出 scope 目录、
     * 只收 UTF-8 文本、256 KB 上限、`.json`/`.jsonl` 必须能 parse、原子写。
     */
    // scope 里可能带 `/`（`wf-agent:<wid>/<aid>`），所以用贪婪前缀、只把最后一段当动作
    const fsMatch = /^\/api\/fs\/(.+)\/(files|file)$/.exec(path)
    if (fsMatch) {
      const scope = parseScope(decodeURIComponent(fsMatch[1]!))
      if (scope === null) {
        sendJson(res, 400, { error: 'scope 认不出来', code: 'bad_scope' })
        return
      }
      const dir = await dirOfScope(scope, {
        dataDir: options.dataDir,
        skillsRoot,
        // ⚠️ 目录名 = 名字的 slug（D231）。唯一性后缀（`-2`）只在同 slug 撞车时出现，
        //    这里不查盘、不猜；撞车那种情况下面读到"目录不存在"会如实 404。
        agentDirNameOf: async (id) => {
          const a = await store.getAgentById(id as never)
          return a === null ? null : slugForAgentName(String(a.name))
        },
        workflowAgent: async (wid, aid) => {
          const wf = workflowById(wid)
          const hit = (wf?.inlineAgents ?? []).find((a) => a.id === aid)
          return hit ? { dirName: slugForAgentName(hit.name) } : null
        },
        /*
         * ★ D253：技能的目录按**这条技能自己的 source** 解析——提炼的在 `skills-mine/`、
         *   安装的在 `skills/`。两个根都可能出现同名技能，所以不能"哪个存在用哪个"
         *   （那会把使用者带到另一条技能的目录去改）。名字找不到就是 null（如实 404）。
         */
        skillDirOf: async (name) => {
          const all = await store.listSkills(workspaceId)
          const hit = all.find((x) => String(x.name) === name)
          if (!hit) return null
          return hit.source === 'mine' ? join(skillsMineRoot, name) : join(skillsRoot, name)
        },
      })
      if (dir === null) {
        sendJson(res, 404, { error: '这个 scope 指向的东西不存在', code: 'scope_not_found' })
        return
      }
      const url = new URL(req.url ?? '', 'http://127.0.0.1')
      if (fsMatch[2] === 'files' && req.method === 'GET') {
        try {
          sendJson(res, 200, await listScope(dir, url.searchParams.get('dir') ?? ''))
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
        }
        return
      }
      if (fsMatch[2] === 'file' && req.method === 'GET') {
        try {
          const rel = url.searchParams.get('path') ?? ''
          const buf = await readScopeFile(dir, rel)
          /*
           * ★★ D254：**发原始字节，不发 JSON 信封**——与工作目录那条路由一个契约
           *   （`sendWorkFile`：`content-type` + 原始 bytes + `WORK_FILE_HEADERS`）。
           *
           * 原来这里 `sendJson(res, {text, bytes})`，而查看器（`FileViewer`）是
           * `res.arrayBuffer()` 之后按 UTF-8 解码——于是**每个文件打开都显示成
           * `{"text":"…","bytes":204}`**。使用者的原话是"智能体存储的 instructions.md
           * 不是真 md，而是 json"：磁盘上的文件没问题，是这条路由把信封当正文发了出去。
           * ⚠️ 别改回 JSON：查看器的「原文」面要的就是磁盘上那串字节（`FileViewer`
           *   顶上的规矩），信封会让"我看到的 ≠ 磁盘上那个文件"。
           * ⚠️ `WORK_FILE_HEADERS` 里的那条 CSP（`sandbox allow-scripts`，**不加**
           *   `allow-same-origin`）也必须带上：这些目录里的文件同样是 agent 写的。
           */
          res.writeHead(200, {
            /*
             * ★ D308：**用手里这份 `buf` 的开头去判断类型**（`contentTypeFromBytes`），
             *   不再只信扩展名——认不出的后缀要闻一下有没有 NUL 字节。这里不另读盘：
             *   整个文件已经在内存里了。
             */
            'content-type': contentTypeFromBytes(rel, buf.subarray(0, SNIFF_BYTES)),
            'content-length': buf.byteLength,
            ...WORK_FILE_HEADERS,
          })
          res.end(buf)
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
        }
        return
      }
      if (fsMatch[2] === 'file' && req.method === 'PUT') {
        const body = (await readJsonBody(req)) as { path?: unknown; text?: unknown }
        const rel = typeof body.path === 'string' ? body.path : ''
        const text = typeof body.text === 'string' ? body.text : null
        if (rel.trim() === '' || text === null) {
          sendJson(res, 400, { error: '需要 path 与 text', code: 'bad_input' })
          return
        }
        try {
          await writeScopeFile(dir, rel, text)
          sendJson(res, 200, { ok: true })
        } catch (err) {
          // 校验不过 ⇒ 不落盘；原话给界面（JSON 坏在第几行这种）
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
        }
        return
      }
      sendJson(res, 405, { error: '不支持的方法' })
      return
    }

    if (req.method === 'POST' && path === '/api/fs/reveal') {
      const raw = (await readJsonBody(req)) as { path?: unknown }
      const asked = typeof raw?.path === 'string' ? raw.path : ''
      if (asked.trim() === '') {
        sendJson(res, 400, { error: '需要 path', code: 'path_required' })
        return
      }
      const result = await revealInFileManager({ path: asked })
      if (!result.ok) {
        const status = result.code === 'no_opener' ? 409 : result.code === 'not_found' ? 404 : 400
        sendJson(res, status, { error: result.error, code: result.code })
        return
      }
      sendJson(res, 200, { ok: true, path: result.path })
      return
    }

    /*
     * **手动压一次日志**（D227，2026-11）。
     *
     * 为什么有这条：压缩平时只在**开库时**自动跑一次；而"想立刻把这 4 MB 的
     *   `skill.jsonl` 压掉"不该逼人重启 daemon（重启会打断正在跑的 agent）。
     *
     * ⚠️ 只有 daemon 自己能安全地压：它在**活着的 `JsonlLog` 上**调 `compact()`
     *   （关掉追加句柄 → 写快照 → 删日志，之后再写会自动重建文件）。外部脚本直接
     *   改这些文件则会让追加句柄指向已被删除的 inode，重启后数据就没了。
     *
     * 判据与开库时同一套，所以"按一下"不会压本来不该压的集合；返回体把压了哪几个、
     * 省了多少、现存几条都报出来（界面暂时没有按钮，这是运维入口）。
     */
    if (req.method === 'GET' && path === '/api/maintenance/storage') {
      sendJson(res, 200, await store.logStorage())
      return
    }
    if (req.method === 'POST' && path === '/api/maintenance/compact') {
      const compacted = await store.compactNow()
      sendJson(res, 200, {
        ok: true,
        compacted,
        freed: compacted.reduce((n, r) => n + Math.max(0, r.before - r.after), 0),
      })
      return
    }

    if (req.method === 'GET' && path === '/api/identity') {
      const device = await store.getDevice()
      const probe = await backend.probe()

      // ★ runtimes 数组从"只有当前那一个"改成**枚举装配表里的全部**。
      //
      //   原先只报当前 runtime，于是"平台支持哪些 CLI"这件事在接口上
      //   根本看不出来——第二个适配器插上了也没人知道。每一项都带
      //   `evidence`（见 RuntimeDescriptor 的注释）。
      //
      // ⚠️ 2026-10（使用者决定）：**未接真实 CLI 的 runtime 不进这个数组**。
      //   当前只有 generic（`evidence: 'provisional'`，命令名 agent-cli 是猜的、
      //   从未对照真实 CLI 验证过）——它没有实际功能，列出来只会让使用者
      //   以为它可用（"为什么我能选 agent-cli？"）。
      //   判据是**证据等级**而不是 runtime 名字：加第四个未验证 runtime 时
      //   会自动隐藏，不用再来改这一处。
      //   这只影响 UI 能看到的清单；开发者通道不受影响——`--runtime-key
      //   generic`、`--verify-runtime all`、以及直接调 API 建 generic agent
      //   仍然可用（校验在 `resolveRuntimeKey`，与这个数组无关）。
      const adapterEntries = Object.entries(knownRuntimeAdapters()).filter(
        ([, adapter]) => adapter.descriptor.evidence === 'verified',
      )
      const runtimes = await Promise.all(
        adapterEntries.map(async ([key, adapter]) => {
          const isCurrent = key === descriptor.key
          /*
           * ★ D304：非当前 runtime 的可用性**一直是靠真探测**拿的（跑一次
           *   `<cli> --version`）。测试进程里那等于启动使用者装的另一个 CLI
           *   （NFR-T-01）⇒ 注入了 `backends[key]` 就用它，没注入才探测。
           *   生产不传 `backends`，行为与从前一模一样。
           */
          const injected = options.backends?.[key]
          const live = isCurrent
            ? { available: probe.available, cliVersion: probe.cliVersion }
            : injected
              ? await injected.probe()
              : options.backend
                ? /*
                    ★ D304：**夹具 daemon 不探测其它 runtime**。
                    `options.backend` 被注入 ⇒ 这是一个测试/夹具 daemon，它对
                    "这台机器上装没装 codex"这件事**本来就没有答案**；而"去探测一下"
                    = 跑一次 `<cli> --version>` = 启动使用者装的另一个 CLI
                    （NFR-T-01 明令禁止，D304 的护栏现在会当场抛错）。
                    所以这里如实报"这个 runtime 在**本 daemon** 里不可用"。
                    用例想断言别的 runtime 也可用时，用 `backends` 显式注入一个桩
                    （`apps/daemon/src/testing/stub-runtime.ts`）——那是**显式**给出的答案，
                    不是替使用者编出来的。
                  */
                  { available: false, cliVersion: null }
                : await adapter.create({ onWarn: warn }).probe()

          const desc = isCurrent ? descriptor : adapter.descriptor

          // ★ 版本支持判定（FR-CLI-07）必须出现在身份接口里。
          //
          //   "我们验过哪些 CLI 版本"是个会影响信任的事实：一个未声明的
          //   runtime 和一个已实测的 runtime，使用者对它们的预期完全不同。
          //   把它藏在日志里等于没说——身份接口正是页面展示能力的地方。
          const support = checkVersionSupport(desc, live.cliVersion)

          return {
            key,
            command: desc.command,
            available: live.available,
            cliVersion: live.cliVersion,
            evidence: desc.evidence,
            // 未验证的 runtime 要能说清**缺什么证据**：只标"未验证"会让人
            // 以为"再等等就好"，而实际上需要一次真实 CLI 的逐条核对。
            evidenceNote: desc.evidenceNote ?? null,
            // 会话状态：`unknown` 必须与 `stateless` 区分开，
            // 因为前者要人去核对真实 CLI，后者什么都不用做。
            sessionState: desc.sessionState,
            versionSupport: {
              status: support.status,
              range: desc.versions?.range ?? null,
              verifiedWith: support.verifiedWith,
              refusalWouldApply: shouldRefuseToRun(support),
              message: support.message,
            },
          }
        }),
      )

      // 环境问题也要进身份接口：界面据此在智能体页给出提示，
      // 而不是等使用者从 agent 输出里读一句 EPERM
      // ★ 设置只读一次（原来这里每一行各读一次 `readWorkspaceSettings`；`settings` 只是
      //   把那几次重复读收成一次——读的还是同一个函数，不许分叉）。
      const settings = await readWorkspaceSettings(store, workspaceId)
      const env = await checkEnvironment([
        { descriptor, available: probe.available },
      ])

      sendJson(res, 200, {
        environment: { ok: env.ok, issues: env.issues },
        // ★ 关于页（2026-11）：这一台是怎么搭的——Node/平台、工作目录、数据目录、
        //   技能目录。都是运行时事实，由 daemon 下发（界面不猜值）。缺省值用
        //   `fallbackWorkRoot` / `fallbackSkillsRoot`（见 `workdir.ts`）与
        //   `options.dataDir`——真实运行时 CLI 会显式传 `~/agentdeck-workspace`
        //   等可见值，这里如实报出 daemon 实际在用的。
        nodeVersion: process.version,
        platform: process.platform,
        workDir: options.workRoot ?? fallbackWorkRoot(options.dataDir),
        dataDir: options.dataDir,
        skillsDir: options.skillsRoot ?? fallbackSkillsRoot(options.dataDir),
        protocolVersion: LOCAL_PROTOCOL_VERSION,
        deviceId: device?.id ?? 'unknown',
        deviceName: device?.name ?? 'unknown',
        // ★ 界面语言跟着身份一起给：页面启动时就要知道用哪种语言渲染，
        //   而不是先闪一下中文再切过来（D39）
        locale: settings.locale,
        // ★ D77：claude 的 WebSearch/WebFetch 开关（默认开）。设置页据此渲染
        //   那个开关——"界面显示的"与"executor 真的用的"走同一份读（上面的
        //   readWorkspaceSettings），不许分叉。
        webSearchEnabled: settings.webSearchEnabled,
        // ★ 全局 runtime 默认值（第 ⑦ 条）。设置页要显示"当前设的是哪个"，而
        //   空串的语义是**跟随侦测**——界面必须能把这句话说出来，否则使用者会以为
        //   "没设过"等于"没有默认值"。
        defaultRuntimeKey: settings.defaultRuntimeKey,
        // §10.5 第 ③ 条：界面上要能看到并关掉"审核者真执行草稿脚本"
        allowReviewerScriptRun: settings.allowReviewerScriptRun,
        // ★ 分批第 187 批：设置页要能读到当前值（空串 = 直连）
        githubProxy: settings.githubProxy,
        /**
         * ★ 分批第 207 批：**起草者挂的那条技能的 name**（`distilly`）。
         *
         * 界面需要它才能把「未安装」说出来（智能体页那颗灰 chip）——不给的话前端只能把 name
         * 硬编码一份，两处迟早漂。挂载本身仍然只存在 `Agent.skillIds` 上（这里只是"应该挂哪条"）。
         */
        drafterSkillName: DRAFTER_SKILL_SLUG,
        /**
         * ★ D269：应挂的**一组**名字（`distilly` + `skill-creator`）。老字段
         * `drafterSkillName` 留着（历史/兼容），新的按这份读。
         */
        drafterSkillNames: [...DRAFTER_SKILL_SLUGS],
        /**
         * ★ D280：使用者**主动卸掉**的随包技能（`distilly` / `skill-creator` 里哪几份）。
         *   「沉淀设置」靠它把"被卸了"与"还没装"分成两种话——自动装之后，"没装"
         *   这个状态只剩两种成因（人卸了 / vendor 读不出来），不区分就会一直催人装。
         */
        /**
         * ★ 分批第 47 批：新建智能体时会**预填**的守则（设置页那个框读它，
         * 新建表单也用它做初值——否则使用者看到空框、保存后才有内容，像"没预填"）。
         */
        defaultAgentConduct: settings.defaultAgentConduct,
        /**
         * ★ 分批第 240 批：记忆触发词（聊天页那颗 input 要读它，才知道哪些开头的句子
         *   算"要记住"）。跟着身份一起下发——页面启动就有，聊天页不多一次请求。
         */
        memoryPrefixes: effectiveMemoryPrefixes(settings),
        /**
         * ★ 这份界面是哪一版（构建产物文件名）。
         *
         * 添加它的理由是一次真实误判：使用者报"聊天页不工作、任务页正常"，查下来
         * daemon 与当前前端都是好的——他看的是一个**早就开着、没有刷新**的标签页。
         * 这类"两边都不报错"的错位只能靠一句话回答："你现在跑的是哪一版前端"。
         */
        webBuild: await webBuildId(),
        runtimes,
        capabilities: [
          Capability.SseResume,
          Capability.Artifacts,
          /*
           * ⚠️ 2026-11（D123/D125）：这里原来还挂着 `TaskActionWhitelist`（任务级动作
           *   白名单）、`ReviewerOverride`（这一次换人审）与 `HumanVerdict`（人工裁决）
           *   三个能力标志——它们各自对应的字段 / 路由都随动作、审核与判决一起退场了。
           *   留着它们会让界面画出一个它兑现不了的承诺，而那正是这些标志当初存在的理由。
           */
          // ★ D47：放弃任务。它**还在**（它是人的两条出路之一）。
          Capability.IssueAbandon,
          // ★ D49 ⑩：对话自带 skill（`Conversation.skillIds`）。界面据此决定
          //   "没人挂的 skill"给不给选——理由见协议里 `Capability.ConversationSkills`
          //   的注释：旧 daemon 会静默忽略那个字段，而"只重建前端、不重启 daemon"
          //   正是日常做法。
          Capability.ConversationSkills,
          // ★ D49 ⑩ 的第二半：对话级的工作目录（聊天右栏底部那一栏）。与上面
          //   那条分开是**两个字段、两份契约**：那条决定 skill 怎么进去，这条
          //   决定文件怎么看出来。合成一个会漏掉中间态——那时界面画出一栏，
          //   而旧 daemon 上它的接口 404（"取不到"必须说出来，不能安静地空着，
          //   这是任务页那次实测的教训）。
          Capability.ConversationFiles,
          /*
           * ⚠️ 2026-11（S3）：这里原来挂着 `AgentGroups` 与 `AgentGroupsWorkflow`
           *   两个能力标志。智能体组退场 ⇒ 它们各自对应的路由 / 字段都没了，
           *   标志一起删。
           */

          // ★ 分批第 277 批：离线口述（`/api/voice/*`）。旧 daemon 上这条路径 404，
          //   而麦克风按钮"点了没反应"是最难解释的一种失败 ⇒ 界面只在标志在时才画它。
          Capability.VoiceDictation,
        ],
      })
      return
    }

    /**
     * ══════════════════════════════════════════════════════════════════
     * ★ 分批第 277 批：离线口述（语音）的路由
     * ══════════════════════════════════════════════════════════════════
     *
     * 三条纪律，与这一块的其他接口刻意不同：
     *
     * ① **这里没有任何写库的路由**：`POST /api/voice/sessions/{id}/stop` 只把音频变成
     *    文本，**不写 store、不建 run、不碰 skill、不建链接**。使用者定的是"保存与
     *    链接由上层 SKILL 控制"——在代码里就是"这一块不认识 store"。
     * ② **识别结果只回给调用方**，谁都不会替它发送：页面拿到 `text` 之后是回填输入框
     *    还是发给某人，是上层的事（`outputMode` 也在上层）。
     * ③ **音频不落盘**：帧只活在会话对象的内存里，结束就丢。没有"临时 wav"这种
     *    中间文件——那种文件一旦有了，就会有人去读它、忘记删它。
     */
    if (path === '/api/voice/capability' && req.method === 'GET') {
      try {
        sendJson(res, 200, await voice.capability())
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
      }
      return
    }

    if (path === '/api/voice/vocab') {
      if (req.method === 'GET') {
        const [loaded, settings] = await Promise.all([voice.vocab(), voice.settings()])
        // ⚠️ 摊平成 `{promptTerms, rules, problems, settings}`：`problems` 与词表**一起**
        //   发出去，界面才能说"有 2 条格式不对，已跳过"——只发词表的话，人改坏了一条
        //   规则会看到"保存成功"而那一行悄悄不见了。
        sendJson(res, 200, {
          promptTerms: loaded.vocab.promptTerms,
          rules: loaded.vocab.rules,
          problems: loaded.problems,
          settings,
        })
        return
      }
      if (req.method === 'PATCH') {
        const body = await readJsonBody(req)
        const saved = await voice.updateVocab(body)
        sendJson(res, 200, {
          promptTerms: saved.vocab.promptTerms,
          rules: saved.vocab.rules,
          problems: saved.problems,
        })
        return
      }
    }

    if (path === '/api/voice/settings') {
      if (req.method === 'GET') {
        sendJson(res, 200, await voice.settings())
        return
      }
      if (req.method === 'PATCH') {
        sendJson(res, 200, await voice.updateSettings(await readJsonBody(req)))
        return
      }
    }

    /**
     * 模型目录 + 每一档在本地的状态。
     *
     * ★ 为什么单独一条（而不是塞进 capability）：设置页要**列出三档**让人选，而
     *   capability 只回答"当前那一档能不能用"。两件事分开，界面才不必为了画一个下拉
     *   去猜有哪些档。
     */
    if (path === '/api/voice/models' && req.method === 'GET') {
      const settings = await voice.settings()
      sendJson(res, 200, {
        models: await voice.modelCatalog(),
        current: settings.model,
        default: DEFAULT_ASR_MODEL,
      })
      return
    }

    /**
     * ★ 分批第 288 批：「专有名词」设置里那颗**预览**按钮。
     *
     * 它跑的是**和真正录音同一条路**（同一个抽词器、同一份手动词表、同一套预算），
     * 只是不碰麦克风、不转写。所以"预览看到的"就是"录的时候会用的"。
     */
    if (path === '/api/voice/context-terms' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as { conversationId?: unknown } | null
      const conversationId =
        typeof body?.conversationId === 'string' && body.conversationId !== ''
          ? body.conversationId
          : undefined
      sendJson(res, 200, await voice.previewContextTerms(conversationId))
      return
    }

    /**
     * 下载进度（分批第 282 批）。
     *
     * ★ 轮询而不是 SSE：一次下载最多几十秒，而这条要跨过"页面刚打开"与"刚点下载"
     *   两种时刻——轮询不怕丢首帧，也不给 daemon 多条长连接。
     */
    if (path === '/api/voice/models/progress' && req.method === 'GET') {
      sendJson(res, 200, { progress: voice.modelDownloadProgress() })
      return
    }

    if (path === '/api/voice/models/ensure' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as { model?: unknown } | null
      const modelId = typeof body?.model === 'string' ? body.model : undefined
      try {
        const result = await voice.ensureModel(modelId)
        sendJson(res, 200, {
          modelId: result.modelId,
          path: result.path,
          bytes: result.bytes,
          downloaded: result.downloaded,
          hashOk: result.hashOk,
          // 用的是哪条上游（回退到镜像时界面要说出来，别让人以为下的是官方的）
          ...(result.source === undefined ? {} : { source: result.source }),
        })
      } catch (err) {
        // 下载失败是**使用者能修的问题**（换镜像 / 网络），不是 500
        sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) })
      }
      return
    }

    if (path === '/api/voice/sessions' && req.method === 'POST') {
      try {
        /**
         * ★ 286 批：请求体可以带 `context.conversationId`——"这次口述是在哪个对话里说的"。
         *   给了才从那个对话里抽词；不给就是"没有上下文"，录音照常。
         * ⚠️ 这个字段**不是**"把这段对话发给我"，只是让 daemon 去读它自己的库。
         */
        const body = (await readJsonBody(req)) as { context?: { conversationId?: unknown } } | null
        const conversationId =
          typeof body?.context?.conversationId === 'string' ? body.context.conversationId : undefined
        sendJson(
          res,
          201,
          await voice.startSession(conversationId === undefined ? {} : { conversationId }),
        )
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        // 已经在录 ⇒ 409：这是"状态冲突"，不是参数错
        sendJson(res, message.includes('已经有一次录音') ? 409 : 400, { error: message })
      }
      return
    }

    const voiceSessionMatch = /^\/api\/voice\/sessions\/([^/]+)(\/(stop|cancel))?$/.exec(path)
    if (voiceSessionMatch !== null) {
      const sessionId = decodeURIComponent(voiceSessionMatch[1] as string)
      const action = voiceSessionMatch[3]
      if (action === undefined && req.method === 'GET') {
        const snapshot = voice.getSession(sessionId)
        if (snapshot === null) {
          sendJson(res, 404, { error: `没有这个录音会话（${sessionId}）——它可能已经过期了` })
          return
        }
        sendJson(res, 200, snapshot)
        return
      }
      if (action === 'stop' && req.method === 'POST') {
        const snapshot = await voice.stopSession(sessionId)
        if (snapshot === null) {
          sendJson(res, 404, { error: `没有这个录音会话（${sessionId}）` })
          return
        }
        // 202：转写在后台跑，页面接着轮询同一个 id 就会看到 done
        sendJson(res, 202, snapshot)
        return
      }
      if (action === 'cancel' && req.method === 'POST') {
        const snapshot = voice.cancelSession(sessionId)
        if (snapshot === null) {
          sendJson(res, 404, { error: `没有这个录音会话（${sessionId}）` })
          return
        }
        sendJson(res, 200, snapshot)
        return
      }
    }

    // ── agents / issues（M0 看板需要的最小 CRUD）──
    if (req.method === 'GET' && path === '/api/agents') {
      const [allAgents, settings, slotTable] = await Promise.all([
        store.listAgents(workspaceId),
        readWorkspaceSettings(store, workspaceId),
        loadSlotTable(store, workspaceId),
      ])
      /*
       * ⚠️ 2026-11（S3）：这里原来要滤掉**私有智能体**（`ownerGroupId` 有值 = 只属于
       *   某个组、不进全局列表）。组退场 ⇒ 没有"私有"这回事，列表就是全量。
       *
       *   ⚠️ 那条注释里有一句仍然要牢记：**过滤只该发生在路由层**——store 层保持全量，
       *   内部链路按 id 找 agent 时必须找得到。把过滤做到执行链路上，结果就是
       *   "库里有、跑起来找不到"。
       */
      const agents = allAgents
      /**
       * ★ 分批第 240 批：列表带 `memoryCount`（左栏那行小字「记忆 6」）。
       *   一次读整个 workspace 的记忆再按 agent 归并——不按 agent 各查一次。
       */
      const memoryRows = await store.listMemoryEntries(workspaceId)
      const memoryCount = new Map<string, number>()
      for (const row of memoryRows) {
        if (row.removedAt !== null) continue
        memoryCount.set(row.agentId as string, (memoryCount.get(row.agentId as string) ?? 0) + 1)
      }
      const withMemory = agents.map((a) => ({
        ...a,
        // ★ 2026-11（D111）：界面拿到的指令是**组装后**的最终指令（内置 = 身份 +
        //   平台守则）——与模型真正读到的一致，不然详情页展示的"指令"和实际生效的
        //   不是同一份。
        instructions: effectiveInstructions(a),
        memoryCount: memoryCount.get(a.id as string) ?? 0,
        /*
         * ★ 2026-11（D145）：把**两个属性算好再给界面**，界面不再自己按 `builtinKind`
         *   猜"能不能聊天/能不能派活"。半内置（配置残缺）也如实带一个标记，界面据此
         *   显示"配置损坏"而不是把它当成正常智能体。
         */
        owner: ownerOf(a),
        entries: entriesOf(a),
        halfBuiltin: isHalfBuiltin(a),
        /*
         * ★ 2026-11（D154）：**它占哪个槽位**——界面拿它显示"这是哪一条出厂成员"
         *   （列表徽标「沉淀起草」那种）。老工作区还没跑过对账时回退记录上的老字段。
         */
        slot: slotOfAgent(slotTable, a.id as string) ?? legacySlotOf(a),
      }))
      // ★ 默认智能体跟着列表一起给：界面要在卡片上标「默认」，新建任务页要用它
      //   当预选项——两处都拿同一份，不各自猜。
      sendJson(res, 200, { agents: withMemory, defaultAgentId: settings.defaultAgentId })
      return
    }

    /*
     * ⚠️ 2026-11（S3）：这里原来是 `/api/agent-groups` 的整套 CRUD（列表 / 新建 /
     *   详情 / PATCH / DELETE，含"私有成员的草稿"`createAgents`、形态校验
     *   `checkGroupShape`、删组级联删私有成员）。
     *
     *   **智能体组退场**：它存在的全部理由是"回答谁审、判完允许动什么"——审核 run
     *   （D125）与动作能力（D123）退场之后，组上没有任何一件事是别处回答不了的
     *   （`members` 就是几个 agent id，执行者由"这次派谁"直接指定）。
     *
     *   ⚠️ 两处设计值得留：
     *   · **形态校验在写入之前**（恰好 1 执行 + 1 审核）——`checkGroupShape` 是先
     *     算"最终形态对不对"，不对就**一个都不建**，而不是建完再回滚；
     *   · **级联按 `ownerGroupId` 而不是按 `members`**——私有成员"建了一半被移走"
     *     时，按 members 删会漏掉孤儿。
     */

    // ── 指定 / 取消「新建任务的默认智能体」（D36）──
    //
    // 它是**全局单值**（"默认交给谁"就是一个选择），所以入口不是一个新实体，
    // 而是 workspace 上的一个字段 + 这一个接口。
    if (req.method === 'PUT' && path === '/api/agents/default') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const raw = body['agentId']
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }

      // ★ **没有"取消默认"**：必须有一个默认（使用者的要求）。要换就直接设成另一个，
      //   原来那个自动让位——那样"新建任务交给谁"永远是确定的，不会变成一个
      //   每次都要现想的问题。
      if (typeof raw !== 'string' || raw.trim() === '') {
        sendJson(res, 400, {
          error:
            'agentId 必须是某个执行者的 id —— 默认智能体必须有一个（要换就设成另一个，' +
            '原来那个会自动让位）',
        })
        return
      }
      const agent = await store.getAgentById(raw as Agent['id'])
      if (!agent) {
        sendJson(res, 400, { error: `agent 不存在：${raw}` })
        return
      }
      /*
       * ★ 2026-11（S4，D127）：这里原来要求"只有 `role === 'executor'` 能当默认"，
       *   而且对起草者 / 沉淀审核者各给一句"它是干什么的"。
       *
       *   **角色退场**之后只剩一条判据：**不能是平台内置岗位**——它们干的是平台自己的
       *   活（起草 / 整理记忆 / 生成智能体），被派用户任务只会按各自的岗位说明跑偏。
       *   用户建的 agent 一律可以当默认（平台不再声称知道"谁该干活"）。
       */
      /*
       * ★ 2026-11（D145）：判据换成**接入点**（`entries` 里有没有 `task`），不再问"它是
       *   哪个岗位"。同一个判据也用在派活（`POST /api/runs` / `POST /api/issues`）与
       *   任务下拉上——今天那三处各摸一个字段，正是"半内置"能钻过去的原因。
       */
      /*
       * ★★ 2026-11（D161）：默认智能体要**同时**具备「任务」与「聊天」两个接入点。
       *
       * 为什么加后半句（使用者的要求）：默认智能体是"新建任务交给谁"，而那条任务跑起来
       * 之后人还要能**接着跟它聊**（追问、改方向、接着做）。只有 `task` 没有 `chat` 的
       * 记录能接活却聊不了——那是个能配出来、用起来才发现别扭的组合。
       * ⚠️ 与界面同一句话（`AgentDetail` 那颗「设为默认」的出现条件）。
       */
      if (!canBeDispatched(agent) || !canChat(agent)) {
        sendJson(res, 400, {
          error:
            `「${agent.name}」不能当默认执行者——它需要**同时**具备「任务」与「聊天」两个接入点` +
            `（现在：${canBeDispatched(agent) ? '有任务' : '没有任务'}、${canChat(agent) ? '有聊天' : '没有聊天'}）。`,
          code: 'agent_not_dispatchable',
        })
        return
      }
      /*
       * ⚠️ 2026-11（S3）：这里原来是"私有执行者不能当默认"（它只属于某个组，界面上
       *   选不到）。组退场 ⇒ 没有私有成员这回事，这一道删。
       */
      await store.insertWorkspace({
        ...workspace,
        defaultAgentId: agent.id,
        updatedAt: Date.now(),
      })
      sendJson(res, 200, { defaultAgentId: agent.id })
      return
    }

    // ── 第一句话的模版（D32）──
    //
    // 界面上的那一栏要三样东西：两个默认模版（"填入默认模版"用）、变量对照表
    // （写模版时照着填）、以及一个**真的走渲染器**的预览。
    //
    // ★ 预览不放在前端拼：那样迟早与真实投递的东西走偏，而"预览里好好的"
    //   恰恰是模版功能最该防的那种错觉。这里用的是渲染器 + 同一份示例值
    //   （`SAMPLE_FIRST_SENTENCE_INPUTS`，文档里逐字贴的也是它）。
    // ── 界面语言（D39）──
    //
    // 存在 workspace 上，因为 daemon 也要用它渲染第一句话里的语言指令——
    // 浏览器偏好的话，"界面英文、模型仍被要求中文回答"就成了默认结果。
    // ── 全局 runtime 默认值（2026-10，定稿第 ⑦ 条）──
    //
    // 空串 = **跟随侦测**（启动时选中的那个），不是"没设"的错误：使用者想回到
    // "自动"就得能表达它，否则他只能猜一个值填进去。校验收在"已知 runtime ∪ 空串"上：
    // 收到一个拼错的键若静默存下，故障会推迟到某个 run 启动时，表现是"某个 agent
    // 突然回退到了别的 CLI"。
    // ── 「审核者真执行草稿脚本」总开关（§10.5 第 ③ 条）──
    //
    // ⚠️ 它管的是**提示词里那一段**（跑 / 不要跑），不是权限：权限本来就有
    //    （claude 一律 `bypassPermissions`，D76 的钩子只拦越界）。所以这个开关**不能**
    //    当成"关掉就安全了"的保证 —— 它是"别让它去跑"的指示，真正的边界仍然是工作目录。
    if (req.method === 'PUT' && path === '/api/workspace/reviewer-script-run') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const raw = body['allow']
      if (typeof raw !== 'boolean') {
        sendJson(res, 400, { error: `allow 必须是布尔值（收到 ${JSON.stringify(raw)}）` })
        return
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      await store.insertWorkspace({ ...workspace, allowReviewerScriptRun: raw, updatedAt: Date.now() })
      sendJson(res, 200, { allowReviewerScriptRun: raw })
      return
    }

    if (req.method === 'PUT' && path === '/api/workspace/default-runtime') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const raw = body['runtimeKey']
      if (typeof raw !== 'string') {
        sendJson(res, 400, { error: `runtimeKey 必须是字符串（收到 ${JSON.stringify(raw)}）` })
        return
      }
      const trimmed = raw.trim()
      if (trimmed !== '' && !(trimmed in knownRuntimeAdapters())) {
        sendJson(res, 400, {
          error: `未知的 runtime：${trimmed}。可用的：${Object.keys(knownRuntimeAdapters()).join(', ')}（空串 = 跟随自动侦测）`,
        })
        return
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      await store.insertWorkspace({ ...workspace, defaultRuntimeKey: trimmed, updatedAt: Date.now() })
      sendJson(res, 200, { runtimeKey: trimmed, detected: runtimeKey })
      return
    }

    if (req.method === 'PUT' && path === '/api/workspace/locale') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const raw = body['locale']
      if (!isLocale(raw)) {
        sendJson(res, 400, { error: `locale 必须是 'zh' 或 'en'（收到 ${JSON.stringify(raw)}）` })
        return
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      await store.insertWorkspace({ ...workspace, locale: raw, updatedAt: Date.now() })
      sendJson(res, 200, { locale: raw })
      return
    }

    /**
     * ★ 分批第 240 批：记忆触发词（全局设定，一处配置）。
     *
     * `PATCH` 全量替换（它是配置，不是 append-only 的记忆）：传 `{ prefixes: string[] }`，
     * **空数组 = 关掉这个功能**（不是"每句都算"）。
     *
     * 校验为什么这么几条（每一条都对应一次会静默出错的情形）：
     *   · 每一项必须是非空字符串、≤ 32 字：触发词是"开头"，长句只会永远匹配不上；
     *   · 最多 12 个：再多就不是"几个口头习惯"，而是配置灾难；
     *   · 去重（重复的没有意义，而且让它显示两遍会像是两个词）。
     */
    if (req.method === 'PATCH' && path === '/api/workspace/memory-prefixes') {
      const body = (await readJsonBody(req)) as { prefixes?: unknown }
      if (!Array.isArray(body.prefixes)) {
        sendJson(res, 400, { error: '需要 prefixes（字符串数组；空数组 = 关掉这个功能）', code: 'prefixes_required' })
        return
      }
      const cleaned: string[] = []
      for (const raw of body.prefixes) {
        if (typeof raw !== 'string') {
          sendJson(res, 400, { error: 'prefixes 里每一项都必须是字符串', code: 'prefix_invalid' })
          return
        }
        const trimmed = raw.trim()
        if (trimmed === '' || trimmed.length > 32) {
          sendJson(res, 400, {
            error: `触发词必须是 1–32 字的非空串（收到「${raw}」）`,
            code: 'prefix_invalid',
          })
          return
        }
        if (!cleaned.includes(trimmed)) cleaned.push(trimmed)
      }
      if (cleaned.length > 12) {
        sendJson(res, 400, { error: '触发词最多 12 个', code: 'prefix_too_many' })
        return
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      await store.insertWorkspace({ ...workspace, memoryPrefixes: cleaned, updatedAt: Date.now() })
      sendJson(res, 200, { prefixes: cleaned, defaults: [...DEFAULT_MEMORY_PREFIXES] })
      return
    }

    // ── claude 的 WebSearch / WebFetch 开关（D77）──
    //
    // 这两个是服务端工具：官方端点真执行，第三方兼容端点（百炼/DeepSeek）无
    // 执行器会幻觉搜索结果。全局开关默认开（尊重功能）；关掉时 executor 把
    // WebSearch/WebFetch 并进 claude 的 `--disallowedTools`（退化为 Bash+curl
    // 调研）。校验收在**布尔字面量**上：收到字符串 "false" 不算关（前端传
    // JSON 布尔，不会出现那种情况；但接口自己别把"假值"当"关了"）。
    /**
     * ★ 分批第 47 批：「默认工作守则」的写入口（新建智能体时预填）。
     *
     * 允许**空串**（= 不预填，使用者要的就是空身份），不允许超长——它会整份进入
     * 每条新建 agent 的身份块，而身份块每次都随第一句话发出去（D29）。
     */

    if (req.method === 'PUT' && path === '/api/workspace/web-search') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      if (typeof body['enabled'] !== 'boolean') {
        sendJson(res, 400, { error: `enabled 必须是布尔值（收到 ${JSON.stringify(body['enabled'])}）` })
        return
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      await store.insertWorkspace({ ...workspace, webSearchEnabled: body['enabled'], updatedAt: Date.now() })
      sendJson(res, 200, { enabled: body['enabled'] })
      return
    }

    /**
     * ★ 分批第 187 批：**GitHub 加速器**（装技能时用）。空串 = 直连。
     *
     * 为什么做成设置而不是只要启动参数：换地址/开关都要重启 daemon，而它只是"下载走哪条路"，
     * 没有任何理由需要重启。**默认仍然是直连**（它是第三方，不能替使用者拍板）。
     */
    if (req.method === 'PUT' && path === '/api/workspace/github-proxy') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const raw = body['url']
      if (typeof raw !== 'string') {
        sendJson(res, 400, { error: `url 必须是字符串（空串 = 直连，收到 ${JSON.stringify(raw)}）` })
        return
      }
      const url = raw.trim()
      if (url !== '') {
        // 只收"主机地址"：它会被当作前缀拼在原地址前，带路径会把 GitHub 地址拼歪
        let parsed: URL
        try {
          parsed = new URL(url)
        } catch {
          sendJson(res, 400, { error: `看不懂这个地址：${url}（形如 https://gh-proxy.org）` })
          return
        }
        if (parsed.protocol !== 'https:') {
          sendJson(res, 400, { error: '加速器地址必须是 https://' })
          return
        }
        if (parsed.pathname !== '/' && parsed.pathname !== '') {
          sendJson(res, 400, {
            error: '只填主机地址（不要带路径）：形如 https://gh-proxy.org',
          })
          return
        }
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      const proxy = url === '' ? '' : url.replace(/\/+$/, '')
      await store.insertWorkspace({ ...workspace, githubProxy: proxy, updatedAt: Date.now() })
      sendJson(res, 200, { url: proxy })
      return
    }

    if (req.method === 'GET' && path === '/api/first-sentence/templates') {
      const stored = await readWorkspaceSettings(store, workspaceId)
      /**
       * ★ 返回的是**迁移后**的样子（2026-09 三块组装、2026-10 三框改造）。
       *
       * 库里存着的老模版（框架框）里可能还写着退役变量（`{{instructions}}` 那六个）。
       * 执行器渲染前会摘掉它们（内容由平台组装进 ②③），所以**界面必须看到同一份**
       * ——否则使用者在设置里看到的是一份"写了却不起作用"的文本，而真正投递的是
       * 另一份。
       *
       * `adjustments` 按 kind × block 把"调了什么"如实带出去，界面据此告诉他
       * "平台替你调整过，内容一个字没丢"。**不静默**。
       */
      const flat: Record<FirstSentenceKind, { frame: string; identity: string; task: string }> = {
        execute: {
          frame: stored.executeTemplate,
          identity: stored.executeIdentityTemplate,
          task: stored.executeTaskTemplate,
        },
        /*
         * ⚠️ 2026-11（D131）：「编排」那一档（`workflowTemplate` 三键）并进 execute，
         *   不再出现在这个响应里。老 workspace 里存过的内容原样留在库里、不被投递。
         *
         * ⚠️ 更早（D125）这里还整档删过 `review`（审核模版）。
         */
        chat: {
          frame: stored.chatTemplate,
          identity: stored.chatIdentityTemplate,
          task: stored.chatTaskTemplate,
        },
      }
      /**
       * 迁移某一条链路的三块，逐块报告"摘了什么、哪几行成了空标题"。
       * `removed` / `orphanLines` 只可能来自**框架框**（身份/任务框是新字段，
       * 老数据里没有）；但接口按 kind × block 给形状，界面据此逐块显示。
       */
      const migrateKind = (
        t: { frame: string; identity: string; task: string },
      ): {
        next: BlockTemplates
        perBlock: Record<TemplateBlock, { removed: string[]; orphanLines: string[] }>
      } => {
        const frame = migrateTemplate(t.frame)
        const identity = migrateTemplate(t.identity)
        const task = migrateTemplate(t.task)
        return {
          next: { frame: frame.next, identity: identity.next, task: task.next },
          perBlock: {
            frame: { removed: frame.removed, orphanLines: frame.orphanLines },
            identity: { removed: identity.removed, orphanLines: identity.orphanLines },
            task: { removed: task.removed, orphanLines: task.orphanLines },
          },
        }
      }
      const executed = migrateKind(flat.execute)
      const chatted = migrateKind(flat.chat)
      const current = { execute: executed.next, chat: chatted.next }
      sendJson(res, 200, {
        defaults: DEFAULT_TEMPLATES,
        variables: TEMPLATE_VARIABLES,
        // ★ 当前生效的那几份（空 = 平台默认）。它是**全局配置**，
        //   与任何 agent 无关——所以这里不按 agent 分。
        current,
        adjustments: { execute: executed.perBlock, chat: chatted.perBlock },
      })
      return
    }

    // ── 改全局的第一句话模版（D32，2026-10 起三块各一份）──
    //
    // ★ 它挂在 workspace 上，**一次设定对所有 agent 生效**。校验与预览、与
    //   写入口过的是同一道关（`parseTemplateField` → `validateTemplate`）。
    if (req.method === 'PUT' && path === '/api/first-sentence/templates') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      // 请求体：{ execute?: { frame?, identity?, task? }, review?: {...}, chat?: {...} }
      // 未传的块 = 别动它；空串 / null = 回到平台默认。
      // ★ 平面键映射（kind × block → workspace 键）：执行/审核/聊天 × 框架/身份/任务
      //   = 九个键。老键 `executeTemplate` 等就是框架框（改名会弄丢老 workspace 内容）。
      const TEMPLATE_KEYS: Record<
        FirstSentenceKind,
        Record<TemplateBlock, keyof Workspace>
      > = {
        execute: {
          frame: 'executeTemplate',
          identity: 'executeIdentityTemplate',
          task: 'executeTaskTemplate',
        },
        /*
         * ⚠️ 2026-11（D131）：`workflow` 那一档并进 execute ⇒ 不再有任何代码写
         * `workflowTemplate` / `workflowIdentityTemplate` / `workflowTaskTemplate`。
         * 协议里那三个字段与 `review*` 一样留着：**删字段等于让老数据整条读不出来**。
         */
        chat: {
          frame: 'chatTemplate',
          identity: 'chatIdentityTemplate',
          task: 'chatTaskTemplate',
        },
      }
      const patch: Record<string, string> = {}
      for (const kind of ALL_KINDS) {
        const kindBody = body[kind]
        if (kindBody === undefined || kindBody === null) continue
        if (typeof kindBody !== 'object' || Array.isArray(kindBody)) {
          sendJson(res, 400, { error: `${kindNameForApi(kind)}的模版必须是对象（{ frame, identity, task }）` })
          return
        }
        const blocks = kindBody as Record<string, unknown>
        for (const block of TEMPLATE_BLOCKS) {
          /**
           * ★ 存进来时先**迁移**再校验（2026-09）：老模版里那六个退役变量会被摘掉，
           *   摘完再判合不合法。不迁移的话，使用者"原样再存一遍"会得到 400——
           *   而那正是他上次存进去的内容，看起来像界面坏了。
           */
          const raw = blocks[block]
          const seen = typeof raw === 'string' ? migrateTemplate(raw) : null
          const parsed = parseTemplateField(kind, block, seen ? seen.next : raw)
          if (!parsed.ok) {
            sendJson(res, 400, { error: parsed.error })
            return
          }
          // undefined = 这次没传（别动它）；空串 = 回到平台默认
          if (parsed.value !== undefined) patch[TEMPLATE_KEYS[kind][block]] = parsed.value
        }
      }
      if (Object.keys(patch).length > 0) {
        await store.insertWorkspace({ ...workspace, ...patch, updatedAt: Date.now() })
      }
      sendJson(res, 200, await readWorkspaceSettings(store, workspaceId))
      return
    }

    if (req.method === 'POST' && path === '/api/first-sentence/preview') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const kindRaw = body['kind']
      /**
       * ★ 三条链路都能预览（2026-09 加了「聊天」）。
       *
       * ⚠️ 这里写死两条时的表现是**界面上一个按钮直接报错**：设置里第三个页签
       *   （聊天）上点「预览」，得到的是"kind 必须是 execute 或 review"——
       *   而那句话对使用者毫无意义（他点的就是界面上的页签）。判据与写入口同一份：
       *   `ALL_KINDS` 里有什么，这里就收什么。
       */
      if (typeof kindRaw !== 'string' || !(ALL_KINDS as readonly string[]).includes(kindRaw)) {
        sendJson(res, 400, {
          error: `kind 必须是 ${ALL_KINDS.join(' / ')} 之一`,
        })
        return
      }
      const kind = kindRaw as FirstSentenceKind
      // ★ 2026-10：预览指定**哪一块**（框架/身份/任务）。只渲染那一块——作者想看的
      //   就是"我的 ② 身份框会变成什么"，不是把三块拼起来再看。
      const blockRaw = body['block']
      if (typeof blockRaw !== 'string' || !(TEMPLATE_BLOCKS as readonly string[]).includes(blockRaw)) {
        sendJson(res, 400, { error: `block 必须是 ${TEMPLATE_BLOCKS.join(' / ')} 之一` })
        return
      }
      const block = blockRaw as TemplateBlock
      const raw = body['template']
      if (raw !== undefined && raw !== null && typeof raw !== 'string') {
        sendJson(res, 400, { error: 'template 必须是字符串（留空 = 用平台默认模版）' })
        return
      }
      const text = typeof raw === 'string' ? raw.trim() : ''
      // 与保存时同一道关：预览里能过，保存就能过（反之也一样）
      if (text !== '') {
        const check = validateTemplate(kind, block, text)
        if (!check.ok) {
          sendJson(res, 400, { error: check.error })
          return
        }
      }
      const sample = SAMPLE_FIRST_SENTENCE_INPUTS[kind]
      /**
       * ★ 分批第 240 批：可以指定 **agentId**——用**这个 agent** 的指令与记忆来渲染。
       *
       * 用途是智能体详情页的「预览第一句话」：那一屏要回答的正是"我改的这些记忆，
       * 会以什么样子出现在它这一轮的输入里"。给的是**库里已保存的那一份**
       * （不是界面上的草稿）——预览与投递是同一份来源，才谈得上"逐字一致"。
       */
      const previewAgentId = typeof body['agentId'] === 'string' ? body['agentId'] : ''
      const previewAgent =
        previewAgentId === ''
          ? null
          : await store.getAgentById(previewAgentId as Agent['id'])
      if (previewAgentId !== '' && previewAgent === null) {
        sendJson(res, 404, { error: `agent 不存在：${previewAgentId}` })
        return
      }
      const previewMemory =
        previewAgent === null
          ? null
          : await listActiveMemory(store, workspaceId, previewAgent.id)
      /**
       * ★ 分批第 240 批：预览里要能读到"这一轮带了几条、另有几条没带"。
       *   只给渲染好的文本不够——人问的正是"我写的那些都进去了吗"。
       */
      const previewRank =
        previewMemory === null ? null : rankMemory(previewMemory)
      // ★ 只渲染被预览的那一块（其它两块走平台默认，与真实投递一致）
      const rendered = buildBlocks({
        ...sample,
        ...(previewAgent === null ? {} : { instructions: previewAgent.instructions }),
        ...(previewMemory === null ? {} : { memory: previewMemory }),
        template: { [block]: text === '' ? null : text },
      } as never)
      sendJson(res, 200, {
        text: rendered[block],
        ...(previewMemory === null || previewRank === null
          ? {}
          : {
              memoryCount: previewMemory.length,
              // ★ 第 266 批起不再按字数裁 ⇒ `memoryDropped` 永远 0，字段一并删掉
              //   （留着一个恒为 0 的字段，下一个人会以为还有裁剪这回事）
              memoryUsed: previewRank.picked.length,
              memoryChars: previewRank.chars,
              memoryPinned: previewMemory.filter((m) => m.pinned).length,
            }),
      })
      return
    }
    // ── 新建 / 更新 agent ──
    //
    // ══════════════════════════════════════════════════════════════════
    // 这里需要校验，而**不是**"缺什么给个默认值"
    // ══════════════════════════════════════════════════════════════════
    //
    // 原来每个字段都 `?? 默认值`。对 `instructions` 这类"空着也行"的字段
    // 没问题，但对 `name` 不行：它会造出一个叫"新 agent"的家伙，而使用者
    // 明明填了名字——只是字段名写错了。**静默兜底会把一个拼写错误变成一条
    // 脏数据**，而且看起来像成功了。
    //
    // 另外 `skillIds` 与 `kindPatterns` 必须校验**元素类型**：它们是数组，
    // 但客户端完全可能传 `[""]` 或 `[123]`，那会让后续的技能求解与 kind 路由
    // 在很远的地方以莫名其妙的方式失败。
    if (req.method === 'POST' && path === '/api/agents') {
      const body = (await readJsonBody(req)) as Record<string, unknown>

      // ★ 只认识这些字段——未知字段**明确拒绝**（与 PATCH 同一条规矩，2026-10 补上）。
      //
      //   新建这条路原来对未知字段是**静默忽略**的，而 2026-10 撤掉了几个字段
      //   （`reviewerAgentId` / 三个动作字段；⚠️ 2026-11 D124 又撤了 `maxReworks`）：
      //   一个还在照旧发它们的客户端会拿到 201，然后配置**一个字节都没写进去**
      //   ——使用者以为"我给它配了审核者/动作权限"，下次打开发现配置不见了，谁也
      //   说不清是哪一步丢的。拼错字段名（`instruction`）也是同一个后果。
      //   所以这里改成拒绝，并把"可改的有"列出来。
      const allowedKeys = new Set([
        'name',
        'instructions',
        'model',
        'runtimeKey',
        'workDir',
        'skillIds',
        'env',
        /*
         * ⚠️ 2026-11（S4，D127）：这里原来有 `role`（建 agent 时选角色）与
         *   `ownerGroupId`（私有归属，S3 已退场）。**角色退场** ⇒ 两者都不再收：
         *   带了就是"不认识的字段"400（而不是悄悄忽略——那会让使用者以为配上了）。
         */
        'reviewStandard',
        // ★ 分批第 259 批：新建时就能指定记忆开关（缺省**关**）。
        //   ⚠️ 白名单漏了它 ⇒ 带着这个字段的请求会被 400 拒绝（"不认识的字段"），
        //      而界面上看不出原因。这条白名单就是"新建能配什么"的唯一清单。
        'memoryEnabled',
        /*
         * ★ 2026-11（D146）：**接入点**（`chat` / `task` / `workflow`）。
         *   以前它只能由服务端按"是不是内置"推出来，界面上一个字都看不到——
         *   使用者原话：「我新建智能体，怎么没看到选项呢」。现在新建与编辑都能勾。
         *   ⚠️ `owner` **仍然不在**这份白名单里：一期只允许造 `owner: 'user'`，
         *      让请求能声明自己是平台成员等于把只读闸门交给客户端。
         */
        'entries',
      ])
      const unknownKeys = Object.keys(body).filter((k) => !allowedKeys.has(k))
      if (unknownKeys.length > 0) {
        sendJson(res, 400, {
          error: `不认识的字段：${unknownKeys.join(', ')}。可改的有：${[...allowedKeys].join(', ')}`,
        })
        return
      }

      const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
      if (name === '') {
        sendJson(res, 400, { error: 'agent 需要 name（非空字符串）' })
        return
      }
      if (name.length > 100) {
        sendJson(res, 400, { error: 'name 太长了（上限 100 字符）' })
        return
      }
      /*
       * ★★ 2026-11（D164）：**重名在保存时就拒**（使用者："保存时，检查重名"）。
       *
       * 为什么这一关必须在这一层：编排代码按**名字**引用智能体（`agent('撰稿员')`），
       * 而 D163 给重名定了性——运行时是**歧义**，只能报错。与其让人配出一份重名的数据、
       * 等到跑编排时才发现"有两条同名"，不如在落库这一步就说清。
       * 判据是**去掉首尾空白后逐字相等**（不区分大小写对中文没有意义，对英文名则会
       * 让 `Writer` 与 `writer` 互相打架——那反而不符合直觉）。
       */
      const taken = await duplicateNameOf(store, workspaceId, name, null)
      if (taken !== null) {
        sendJson(res, 400, {
          error:
            `已经有同名的智能体「${name}」（${taken}）。名字要唯一——编排按名字引用智能体，` +
            '重名会让它不知道找哪一条。换一个名字吧。',
          code: 'agent_name_taken',
        })
        return
      }

      // ★ 私有归属（第二轮）：`ownerGroupId` 有值 = 这个 agent 属于某个组。
      /*
       * ⚠️ 2026-11（S3）：这里原来接受 `ownerGroupId`（"建一个**私有**智能体，只属于
       *   那个组"）。组退场 ⇒ 没有"私有"这回事，这个键不再接受（当作不认识的字段）。
       */

      const stringArray = (key: string): string[] | { error: string } => {
        const raw = body[key]
        if (raw === undefined || raw === null) return []
        if (!Array.isArray(raw)) return { error: `${key} 必须是数组` }
        const bad = raw.find((v) => typeof v !== 'string' || v.trim() === '')
        if (bad !== undefined) {
          return { error: `${key} 里每一项都必须是非空字符串（收到 ${JSON.stringify(bad)}）` }
        }
        return (raw as string[]).map((v) => v.trim())
      }

      const skillIds = stringArray('skillIds')
      if (!Array.isArray(skillIds)) {
        sendJson(res, 400, { error: skillIds.error })
        return
      }
      // 挂载的 skill 必须真的存在——写了不存在的 id 会让审核在运行时
      // 才失败，而那时错误信息指向的是"没有 skill"，不是"你填错了 id"
      const existing = await store.listSkills(workspaceId)
      const knownSkills = new Set(existing.map((s) => s.id as string))
      const unknownSkill = skillIds.find((id) => !knownSkills.has(id))
      if (unknownSkill !== undefined) {
        sendJson(res, 400, {
          error: `skill 不存在：${unknownSkill}。可用的：${
            existing.map((s) => s.name).join(', ') || '（还没有 skill）'
          }`,
        })
        return
      }

      /*
       * ⚠️ 2026-11（S4）：这里原来校验 `role`（`validateRole`：已下线岗位不能再建）。
       *   **角色退场** ⇒ 没有要校验的，用户建的 agent 就是 agent。
       */

      /*
       * ★ 2026-11（D146）：接入点（不传 = 三项全开，与 `entriesOf()` 对用户记录的回退一致）。
       *   校验规则在 `parseUserEntries` 一处（新建与编辑同一份）：值域封闭、`action:` 拒绝、
       *   一个都不勾拒绝。
       */
      const entriesCheck = parseUserEntries(body['entries'])
      if (!entriesCheck.ok) {
        sendJson(res, 400, { error: entriesCheck.error })
        return
      }

      const runtimeCheck = await resolveRuntimeKey(body['runtimeKey'])
      if (!runtimeCheck.ok) {
        sendJson(res, 400, { error: runtimeCheck.error })
        return
      }

      // 审核标准只收"名字 + 正文"（D40：动作权限不在标准里了，见那个函数）
      const standardCheck = parseReviewStandard(body['reviewStandard'], warn)
      if (!standardCheck.ok) {
        sendJson(res, 400, { error: standardCheck.error })
        return
      }

      // ⚠️ 这里原来校验并写入三样动作配置（`allowedActions` / `actionParams` /
      //    `debugActions`）。agent 上早已没有这些字段（2026-10），动作能力本身也在
      //    2026-11（D123）退场了。所以这里一个字都不收：请求里带了它们就是
      //    "不认识的字段"400，而不是悄悄忽略。

      // 自定义环境变量。原来这里写死 `env: {}`，而 PATCH 的白名单里也没有它
      // ⇒ 这个字段**既写不进也读不到**，是纯装饰。现在两端都通了，
      // 执行器也会把它传给 CLI（见 executor）。
      const envCheck = parseEnvMap(body['env'])
      if (!envCheck.ok) {
        sendJson(res, 400, { error: envCheck.error })
        return
      }


      /**
       * ★ 分批第 47 批：**新建时预填默认工作守则**（只在指令为空时）。
       *
       * 使用者要的是「让它尽量和执行者通用」：内置起草者/审核者已经带上了守则
       * （`GENERAL_WORK_CONDUCT`），但使用者自己新建的执行者不该"什么规矩都没有"。
       *
       * 三条边界（与协议里的注释同一份口径）：
       *   · **预填 = 文本拷贝**：写进这一条 agent 的 `instructions`，此后归它自己；
       *     改设置不会回头改已存在的 agent（那会悄悄覆盖使用者改过的身份）；
       *   · **非空不覆盖**：请求里给了 instructions（哪怕是使用者手打的一段）就用他的；
       *   · **设置为空串 = 不预填**（他要的就是"空身份"）。
       */
      /**
       * ★ 分批第 189 批（使用者："移除「默认工作守则」，新建的智能体不该自动带任何守则
       * ——身份完全自己写"）：请求里没给指令就是**空指令**，平台不再预填任何东西。
       *
       * 原来这里会填 workspace 的 `defaultAgentConduct`（分批第 47 批的"预填"），
       * 现在连同那个设置项一起删掉——身份是一个智能体**自己的**东西，不该由全局配置代笔。
       */
      const prefilledInstructions =
        typeof body['instructions'] === 'string' ? body['instructions'] : ''

      const now = Date.now()
      /**
       * ★ 分批第 259 批（使用者："除了助手，启用记忆的默认值需要是关闭，包括新建的智能体"）：
       *   **新建的智能体默认不带记忆**，要用再在它自己的配置页打开。
       *
       * 为什么默认关而不是默认开：记忆会**改变它每一次的回答**，而新建一个智能体时人多半
       * 还不知道要用它干什么；默认开等于替人决定"这个它该攒经验了"。而代价是单向的：
       * 关着时少一样东西（忘了就忘了），开着时多一样人没预期的影响。
       */
      const agent: Agent = {
        id: ulid() as Agent['id'],
        workspaceId,
        name,
        instructions: prefilledInstructions,
        memoryEnabled: body['memoryEnabled'] === true,
        model: typeof body['model'] === 'string' && body['model'] !== '' ? body['model'] : null,
        // D28：runtime 可由使用者选（它现在真的会被消费，见 executor）
        runtimeKey: runtimeCheck.runtimeKey,
        workDir:
          typeof body['workDir'] === 'string' && body['workDir'].trim() !== ''
            ? body['workDir'].trim()
            : null,
        skillIds: skillIds as Agent['skillIds'],
        env: envCheck.value,
        // D37：审核标准内联在 agent 上（校验在上面）
        reviewStandard: standardCheck.value,
        // ★ 2026-11（D146）：显式落库（不再只靠 `entriesOf()` 的回退把三项还给它）
        entries: entriesCheck.value,
        /*
         * ⚠️ 2026-11（S3）：这里原来落 `ownerGroupId`（私有归属）。组退场 ⇒ 不落。
         */
        createdAt: now,
        updatedAt: now,
      }
      await store.insertAgent(agent)
      sendJson(res, 201, agent)
      return
    }

    /*
     * ⚠️ 2026-11（D164）：这里原来有一条 `POST /api/agents/:id/copy`（D160 加的）。
     *   **删掉了**（使用者定："复制智能体，属于新建状态，点保存才保存"）——复制不是一个
     *   立即落库的动作，而是"用那条的配置**预填**一张新建表单"。于是它根本不需要服务端
     *   接口：预填在前端做，落库走 `POST /api/agents`（连同它自己的校验与重名检查）。
     *
     *   这一改还顺手消掉一个隐患：原来 copy 一按就多一条记录，而**取消**这个念头不存在
     *   （想反悔只能删）。现在它和其它新建一样，点「保存」才写库。
     */

    // ── 改 agent（FR-AGENT-19：可点开看细节并编辑）──
    //
    // 用 PATCH 语义：**只改传了的字段**。整体替换会让"只想改个名字"的请求
    // 顺手把没传的字段清空——那是个很容易踩且很难发现的坑（保存之后
    // 发现指令没了）。

    /**
     * ★ 分批第 191 批：智能体指令的「恢复上一版」整条删掉了。
     *
     * 它是「沉淀成 Agent」的**退路**（入库会覆盖一条正在生产用的指令，所以入库时顺手存一代
     * 快照）。那条功能下线之后，快照就没有写入方了——只有"恢复"自己会存快照，而恢复又要求
     * 先有快照 ⇒ 干净的工作区里这个按钮永远不出现（典型死接口）。使用者 **2026-11 定：整条删掉**
     * （连数据目录里的 `agent-instructions/` 一起不再产出；旧文件原样留着，是使用者的数据）。
     * 要改指令就直接在「智能体」页改——那里本来就能改，「恢复成默认值」仍然在（内置 agent 用）。
     */

    /*
     * ⚠️ 2026-11（D160）：这里原来是「恢复成默认值」（`POST /api/agents/:id/restore-default`）。
     *   **整条删掉**（使用者定）：平台成员是只读的，"回不到平台版本"这件事由
     *   **复制**解决（复制一条自建的去改，原件不动）；而真正被改坏的记录由启动对账修
     *   （空指令、认得出的历史默认版本、旧默认名字），那三种以外的自定义文本**刻意不覆盖**。
     */


    /**
     * 记忆的磁盘镜像同步（分批第 241 批）：三个写入口共用，三件事一起做完。
     *
     * ① **失败不打断保存**：记忆已经落到 store 了，镜像只是给人看的附带产物——
     *    让它把"记忆写进去了"变成"保存报错了"是更坏的交换。
     * ② **降级要说出来**（`versioning.enabled === false`）：结果里的 note 必须有人读，
     *    否则"没有历史可回退"这件事永远只存在于一个没人看的字段里（本仓库的老毛病：
     *    字段在、路径不在）。所以这里 warn 一次，运维日志里能看见。
     * ③ 版本管理关着是**正常状态**（机器没装 git），用 warn 而不是 error。
     */
    const syncMemoryMirrorFor = async (agentId: Agent['id'], agentName: string): Promise<void> => {
      try {
        const result = await syncMemoryMirror({
          store,
          workspaceId,
          agentId,
          agentName,
          root: memoryRoot,
        })
        if (!result.versioning.enabled) {
          warn(`记忆镜像已写但无历史回退：${result.versioning.note ?? ''}（文件：${result.path}）`)
        }
      } catch (err: unknown) {
        warn(`记忆镜像没写成功（不影响保存）：${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // ── 智能体的独有技能（D111：`agents/<id>/skills/<name>/SKILL.md` 文件资产）──
    //
    // 两类技能的分界（设计定稿 `docs/design/agent-directory.md` §4）：
    //   · **独有** = 这个智能体目录里的文件——不进技能库、不进技能页、不可卸载。
    //     这里三条路由管的就是它们；
    //   · **共享** = 技能库里的资产，`skillIds` 引用（`/api/skills` 那一套）。
    //
    // ⚠️ 校验与安装接口**同一关**（`resolvePayloadEntry`）——自建一条不校验的写入口
    //    = 两处规则迟早分叉，而坏的那份技能"装上了却永不生效"。
    const agentSkillsListMatch = /^\/api\/agents\/([^/]+)\/skills$/.exec(path)
    if (agentSkillsListMatch) {
      const agentId = decodeURIComponent(agentSkillsListMatch[1]!) as Agent['id']
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: '这个地址只接受 GET' })
        return
      }
      const agent = await store.getAgentById(agentId)
      if (!agent) {
        sendJson(res, 404, { error: `agent 不存在：${agentId}` })
        return
      }
      const rows = await store.listExclusiveSkills(agentSkillOwner(agentId))
      const skills = rows.map((row) => {
        const meta = extractSkillMeta(row.body)
        return {
          name: row.name,
          ...(meta.description ? { description: meta.description } : {}),
          body: row.body,
        }
      })
      sendJson(res, 200, { skills })
      return
    }

    const agentSkillsMatch = /^\/api\/agents\/([^/]+)\/skills\/([^/]+)$/.exec(path)
    if (agentSkillsMatch) {
      const agentId = decodeURIComponent(agentSkillsMatch[1]!) as Agent['id']
      const skillName = decodeURIComponent(agentSkillsMatch[2]!)
      if (req.method === 'PUT') {
        const agent = await store.getAgentById(agentId)
        if (!agent) {
          sendJson(res, 404, { error: `agent 不存在：${agentId}` })
          return
        }
        if (ownerOf(agent) === 'platform' && options.allowBuiltinEdits !== true) {
          sendJson(res, 400, {
            error: `「${agent.name}」是${describeBuiltinAgent(await slotOf(store, workspaceId, agent))}：它的独有技能由平台播种，不可改。`,
            code: 'builtin_agent_readonly',
          })
          return
        }
        const body = (await readJsonBody(req)) as { body?: unknown }
        const raw = typeof body?.body === 'string' ? body.body : ''
        if (raw.trim() === '') {
          sendJson(res, 400, { error: '缺少正文（body 为空）', code: 'skill_body_required' })
          return
        }
        // ★ 与安装接口同一关：规范化 + 限额检查（name 规则也在里面）。
        //   sourceRef 只用于校验上下文（独有技能没有库记录，不落任何来源字段）。
        //   ⚠️ 校验失败是**使用者的输入问题**（400），不是服务端故障（500）——
        //     安装接口对同一条规则就是这么回答的。
        //   ⚠️ 路径段就是 name：**不静默规范化**（安装接口会对不规范的名字改名，
        //     这里目录名 = 使用者给的机器名，改了会让他找不到自己写的文件），
        //     所以先按 name 规则严格拒绝。
        let validated
        try {
          assertValidSkillName(skillName, `智能体的独有技能 name「${skillName}」。`)
          validated = resolvePayloadEntry({
            name: skillName,
            body: raw,
            sourceRef: `agent:${agentId}`,
          })
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
            code: 'exclusive_skill_invalid',
          })
          return
        }
        await store.writeExclusiveSkill(agentSkillOwner(agentId), skillName, validated.body)
        sendJson(res, 200, { name: skillName })
        return
      }
      if (req.method === 'DELETE') {
        const agent = await store.getAgentById(agentId)
        if (!agent) {
          sendJson(res, 404, { error: `agent 不存在：${agentId}` })
          return
        }
        if (ownerOf(agent) === 'platform' && options.allowBuiltinEdits !== true) {
          sendJson(res, 400, {
            error: `「${agent.name}」是${describeBuiltinAgent(await slotOf(store, workspaceId, agent))}：它的独有技能由平台播种，不可删。`,
            code: 'builtin_agent_readonly',
          })
          return
        }
        const removed = await store.removeExclusiveSkill(agentSkillOwner(agentId), skillName)
        if (!removed) {
          sendJson(res, 404, { error: `这个智能体没有独有技能「${skillName}」` })
          return
        }
        sendJson(res, 200, { removed: true })
        return
      }
      sendJson(res, 405, { error: '这个地址只接受 GET / PUT / DELETE' })
      return
    }

    const agentMatch = /^\/api\/agents\/([^/]+)$/.exec(path)
    if (agentMatch) {
      const agentId = decodeURIComponent(agentMatch[1]!) as Agent['id']

      if (req.method === 'GET') {
        const agent = await store.getAgentById(agentId)
        if (!agent) {
          sendJson(res, 404, { error: `agent 不存在：${agentId}` })
          return
        }
        /**
         * ★ 分批第 240 批：详情**一次往返**带上记忆（已删除的不给）。
         *   详情页是记忆的唯一编辑处，"读 agent + 读记忆"拆两条只会多一次请求和
         *   一个"两边不同步"的窗口。
         */
        const memory = await listActiveMemory(store, workspaceId, agentId)
        // ★ 2026-11（D111）：与列表同一口径——详情拿到的指令是**组装后**的最终指令。
        /*
         * ★ 2026-11（D146）：详情也把**两个属性算好**给界面（与列表同一口径）。
         *   编辑态的「入口」那一格要显示"现在勾着哪几个"，而老记录没有 `entries`
         *   字段——界面自己按 `builtin` 去猜就会猜错（这正是 D145 要消灭的那种分叉）。
         */
        sendJson(res, 200, {
          ...agent,
          instructions: effectiveInstructions(agent),
          /*
           * ★ 2026-11（D164）：**原文**（库里存的那份，不含平台守则）。
           *   复制（= 预填一张新建表单）要用它：拿组装后的全文去预填，会把平台守则
           *   变成"使用者写的"文本，而副本作为自建智能体不会再组装一次。
           */
          rawInstructions: agent.instructions,
          owner: ownerOf(agent),
          entries: entriesOf(agent),
          // ★ 2026-11（D154）：与列表同一口径（详情页要显示"这是哪一条"）
          slot: slotOfAgent(await loadSlotTable(store, workspaceId), agent.id as string) ?? legacySlotOf(agent),
          memory,
        })
        return
      }

      if (req.method === 'PATCH' || req.method === 'PUT') {
        const current = await store.getAgentById(agentId)
        if (!current) {
          sendJson(res, 404, { error: `agent 不存在：${agentId}` })
          return
        }
        const body = (await readJsonBody(req)) as Record<string, unknown>

        // ★ 平台内置的 agent（起草者 / skill 审核者）：只允许改**身份与运行参数**（名字、
        //   指令、CLI、环境变量），不允许改角色/内置标记/挂载的技能。理由不是洁癖：
        //   · 角色一改它就可能被选去干业务活（指令是"你是 skill 作者"）；
        //   · 内置标记一改它就变成"可删的"——而删了沉淀这条链就没有起草者/审核者了；
        //   · 技能挂载对它们**没有任何作用**（起草 run 的技能集合是写死的，第 ③ 条；
        //     审核者按角色挑），允许挂只会让人以为挂了就生效。拒绝比静默忽略好：静默忽略
        //     会让人以为"配上去了"，而他的配置永远不会生效。
        /**
         * ★ 分批第 190 批（使用者定："**把内置智能体全部改成只读**"）：
         * 内置 agent（起草者 / 老工作区里的 skill 审核者）**任何字段都不许改**。
         *
         * 为什么从"锁三个字段"收紧到"全锁"：它的身份现在是平台的一部分（分批第 190 批还把它
         * 压成了"照着你被注入的那份技能干活"），而**写法已经由技能负责**（使用者自己装）。
         * 允许改名字/指令/CLI 时，出问题时没人知道"这条链被改过没有"——而这条链的每一步
         * 都要能对上"平台说的"与"实际跑的"。
         * 要回到原样、或平台升级了默认身份，用「恢复成默认值」（那是重置，不是编辑）。
         */
        if (ownerOf(current) === 'platform' && options.allowBuiltinEdits !== true) {
          sendJson(res, 400, {
            error:
              `「${current.name}」是${describeBuiltinAgent(await slotOf(store, workspaceId, current))}：**只读**（平台内置，` +
              `名字/指令/CLI/环境变量都不能改）。想改它的话，用「复制」做一份你自己的副本。`,
            code: 'builtin_agent_readonly',
          })
          return
        }

        // 只认识这些字段——未知字段**明确拒绝**而不是静默忽略：
        // 拼错 `instructions` 为 `instruction` 时，静默忽略会让人以为保存成功了
        const allowed = new Set([
          'name',
          'instructions',
          'model',
          'workDir',
          'skillIds',
          'role',
          'runtimeKey',
          // FR-AGENT-06：自定义环境变量。它原来不在白名单里 —— 于是"支持为
          // agent 配置环境变量"只存在于协议与实体里，任何入口都改不动它。
          'env',
          // D37：审核标准（内联在 agent 上）
          'reviewStandard',
          // ★ 分批第 240 批：记忆的**差量**（add / remove / pin）。它不是 agent 的字段，
          //   而是一次写操作——`Agent` 上不多一个数组（那样每次保存都要整份覆盖，
          //   而记忆还有别的写入者：聊天里记一条）。
          'memory',
          // ★ 分批第 245 批：记忆功能的总开关（关掉之后不带入、不能手写、不能整理）
          'memoryEnabled',
          /*
           * ★ 2026-11（D146）：接入点可改。
           *   ⚠️ 平台成员在**上面那道只读闸**就被拒了，走不到这里——所以"谁能改自己的
           *      接入点"这件事不需要再单独判一次。
           */
          'entries',
        ])
        // ⚠️ 2026-10：`reviewerAgentId` / `allowedActions` / `actionParams` /
        //    `debugActions` 四个键**从这个白名单里拿掉了**——它们已经从 `Agent` 上
        //    整个撤掉（"谁审"与"判完能做什么"都归**智能体组**）。写了它们的请求会走
        //    下面那条 400（`不认识的字段`），而不是被悄悄忽略：那份配置**改不动**了，
        //    使用者必须知道这件事，而不是以为保存成功了。
        const unknown = Object.keys(body).filter((k) => !allowed.has(k))
        if (unknown.length > 0) {
          sendJson(res, 400, {
            error: `不认识的字段：${unknown.join(', ')}。可改的有：${[...allowed].join(', ')}`,
          })
          return
        }

        const patch: Partial<Agent> = {}

        if (body['name'] !== undefined) {
          const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
          if (name === '') {
            sendJson(res, 400, { error: 'name 不能为空' })
            return
          }
          /*
           * ★ 2026-11（D164）：改名也查重（与新建**同一个函数**）。`selfId` 传自己——
           *   改成同名是 no-op，不该被当成冲突（"我什么都没改却报重复"最让人困惑）。
           */
          const taken = await duplicateNameOf(store, workspaceId, name, current.id as string)
          if (taken !== null) {
            sendJson(res, 400, {
              error:
                `已经有同名的智能体「${name}」（${taken}）。名字要唯一——编排按名字引用智能体。`,
              code: 'agent_name_taken',
            })
            return
          }
          patch.name = name
        }
        if (body['instructions'] !== undefined) {
          if (typeof body['instructions'] !== 'string') {
            sendJson(res, 400, { error: 'instructions 必须是字符串' })
            return
          }
          patch.instructions = body['instructions']
        }

        const stringArray = (key: string): string[] | { error: string } => {
          const raw = body[key]
          if (!Array.isArray(raw)) return { error: `${key} 必须是数组` }
          const bad = raw.find((v) => typeof v !== 'string' || v.trim() === '')
          if (bad !== undefined) {
            return { error: `${key} 里每一项都必须是非空字符串（收到 ${JSON.stringify(bad)}）` }
          }
          return (raw as string[]).map((v) => v.trim())
        }

        if (body['skillIds'] !== undefined) {
          const ids = stringArray('skillIds')
          if (!Array.isArray(ids)) {
            sendJson(res, 400, { error: ids.error })
            return
          }
          // 与新建时同样校验：挂不存在的 skill 会在**运行时**才报"没有 skill"，
          // 而不是"你填错了 id"
          const skills = await store.listSkills(current.workspaceId)
          const known = new Set(skills.map((s) => s.id as string))
          const unknownSkill = ids.find((id) => !known.has(id))
          if (unknownSkill !== undefined) {
            sendJson(res, 400, {
              error: `skill 不存在：${unknownSkill}。可用的：${
                skills.map((s) => s.name).join(', ') || '（还没有 skill）'
              }`,
            })
            return
          }
          patch.skillIds = ids as Agent['skillIds']
        }

        /*
         * ⚠️ 2026-11（S4）：这里原来允许 PATCH `role`（换角色）。**角色退场** ⇒
         *   没有可换的；带了 `role` 就是"不认识的字段"400（见上面白名单那一段）。
         */

        if (body['runtimeKey'] !== undefined) {
          const runtimeCheck = await resolveRuntimeKey(body['runtimeKey'])
          if (!runtimeCheck.ok) {
            sendJson(res, 400, { error: runtimeCheck.error })
            return
          }
          patch.runtimeKey = runtimeCheck.runtimeKey
        }

        if (body['workDir'] !== undefined) {
          if (body['workDir'] !== null && typeof body['workDir'] !== 'string') {
            sendJson(res, 400, { error: 'workDir 必须是字符串或 null' })
            return
          }
          const wd = typeof body['workDir'] === 'string' ? body['workDir'].trim() : ''
          patch.workDir = wd === '' ? null : wd
        }

        if (body['model'] !== undefined) {
          const m = typeof body['model'] === 'string' ? body['model'].trim() : ''
          patch.model = m === '' ? null : m
        }

        if (body['memoryEnabled'] !== undefined) {
          if (typeof body['memoryEnabled'] !== 'boolean') {
            sendJson(res, 400, { error: 'memoryEnabled 必须是 true / false' })
            return
          }
          patch.memoryEnabled = body['memoryEnabled']
        }

        if (body['env'] !== undefined) {
          const envCheck = parseEnvMap(body['env'])
          if (!envCheck.ok) {
            sendJson(res, 400, { error: envCheck.error })
            return
          }
          patch.env = envCheck.value
        }

        /*
         * ★ 2026-11（D146）：接入点。校验与新建**同一个函数**（值域封闭 / `action:` 拒绝 /
         *   一个都不勾拒绝），所以"新建时能选什么"与"编辑时能选什么"不会分叉。
         */
        if (body['entries'] !== undefined) {
          const entriesCheck = parseUserEntries(body['entries'])
          if (!entriesCheck.ok) {
            sendJson(res, 400, { error: entriesCheck.error })
            return
          }
          patch.entries = entriesCheck.value
        }


        if (body['reviewStandard'] !== undefined) {
          // 同新建时：只收名字与正文（动作权限已经不在标准里了，见那个函数）
          const standardCheck = parseReviewStandard(body['reviewStandard'], warn)
          if (!standardCheck.ok) {
            sendJson(res, 400, { error: standardCheck.error })
            return
          }
          patch.reviewStandard = standardCheck.value
        }

        // ⚠️ 这里原来有三块：动作权限（`allowedActions`）、固定参数
        //    （`actionParams`）、调试动作（`debugActions`）的校验与写入，还有一条
        //    "执行者不能有动作权限"的角色一致性检查（`rejectActionsForExecutor`）。
        //    2026-10 起 agent 上不再有这些字段——**动作只属于智能体组**（组页 ③ 行动），
        //    所以那三块与那条检查一起删掉了。请求里带了它们会走白名单那条 400。

        // ★ 审核者不许挂工具（D40）——这条不变量必须在**所有**能改到它的入口上成立。
        //
        // 工具那边（`PUT /api/agents/:id/tools`）已经拒了"给审核者挂工具"，但
        // 角色是可以改的：一个挂着工具的**执行者**，只要把角色改成 reviewer，
        // 就绕过了那条检查，变成一个"既判断又动手"的智能体——那正是审核者不带
        // 工具要防的事（INV-1 的精神：判断的人不碰现场）。
        //
        // 拒的时候要说清下一步：先把工具摘掉（`PUT /api/agents/:id/tools` 传
        // 空数组），再改角色。
        // ⚠️ 只在"**要变成**审核者"时拒：老数据里可能有挂着工具的审核者（它是在
        //    这条规则之前建的）。那种记录该修，而"连改个名字都 400"会让人连修
        //    的入口都找不到。
        //
        // ⚠️ 这里原来还有一道门："挂着工具包的 agent 不能改成审核者"。挂载能力
        //    撤掉之后那个字段不再存在，这道门**没有可判的东西**了，一并删掉
        //    （上面那句"连改个名字都 400"讲的正是这种门要留出路的道理）。

        /**
         * ★★ 保存时**顺手把内联老标准并进「指令」**（2026-09）。
         *
         * ══════════════════════════════════════════════════════════════════
         * 为什么是"保存时"，而不是"等使用者去点那个按钮"
         * ══════════════════════════════════════════════════════════════════
         *
         * 使用者的原话：「还留着老的信息…建议我重新编辑保存后 就应该去掉这些旧资讯」。
         * 他说的是界面上的真实观感：明明已经把判断依据并进「指令」这件事做完了
         * （`reviewStandard` 只剩兼容读取），可只要库里那个老字段还在，详情页就永远
         * 挂着一条"还带着一份老的标准"的警告——**改个名字、写一段指令，那条警告
         * 都不动**。一条只有点另一个按钮才会消失的提示，等于把清理老数据的责任
         * 推给使用者，而他并没有做错什么。
         *
         * 所以：**保存一次就把老字段清掉**。这不是"顺手改数据"，因为这一步
         * **不改变投递出去的那段文字**——`reviewerIdentity` 本来就是
         * `[instructions, reviewStandard.body]`（同一个顺序、同一个空行分隔），
         * 并进来之后算出来的身份与并之前**逐字节相同**（有测试钉着）。
         * 变的只是"这段文字住在哪个字段里"。
         *
         * ⚠️ 三个不收工的地方，每一条都有具体理由：
         *   ① **请求里明确带了 `reviewStandard`** ⇒ 不动它。老客户端照旧能写那个
         *      字段，我们不该在同一次请求里把它写进去又搬走。
         *   ② **指令为空** ⇒ 不并。并进来会把"只有一份老标准、没有身份"的审核者
         *      变成"指令非空"，而**资格判据就是指令非空**（FR-AGENT-25）——那等于
         *      保存一次就悄悄让它开始接审核任务。让他先写身份，那条警告就留着。
         *      （这不是漏做：那种 agent 现在**本来就不审**，警告正好说的是这件事。）
         *   ③ **正文来自挂载的 skill**（`reviewStandard` 是空的、body 从 skill 推出来）
         *      ⇒ 不并。并它必须**清空 `skillIds`**，而"改个名字顺手把我的挂载摘了"
         *      是使用者没同意的改动；那一种仍然走详情页那个按钮（它会说清"挂载也一起摘掉"）。
         */
        const patchedInstructions = patch.instructions ?? current.instructions ?? ''
        const legacyInlineBody = current.reviewStandard?.body?.trim() ?? ''
        /*
         * ⚠️ 2026-11（S4）：判据原来是 `(patch.role ?? current.role) === 'reviewer'`。
         *   **角色退场** ⇒ 换成"这条记录身上**真的还带着**老的内联正文"——那才是
         *   这件事唯一的事实依据（角色只是当年的近似说法）。
         */
        const foldInOnSave =
          body['reviewStandard'] === undefined &&
          legacyInlineBody !== '' &&
          patchedInstructions.trim() !== ''
        if (foldInOnSave) {
          patch.instructions = [patchedInstructions.trim(), legacyInlineBody].join('\n\n')
          patch.reviewStandard = null
          warn(
            `agent「${current.name}」：保存时把老的内联标准并进了「指令」` +
              `（${legacyInlineBody.length} 字，位置改由平台定，投递出去的那段文字一字未变）。`,
          )
        }

        /**
         * ★ 分批第 240 批：先应用记忆差量，再写 agent。
         *
         * 顺序理由：差量失败（超上限 / 正文太长）时**不该已经把 agent 存下去了**——
         * 那会变成"名字改了、记忆没改"，而界面上只会看到一句错误，人不知道哪些成功了。
         * 所以先做会失败的那一半；成功了再写 agent（它只会成功）。
         *
         * ⚠️ 差量里**没有"改正文"**：改一条 = 新增一条 + 删掉旧的（见 `memory.ts`）。
         */
        /** 这次保存里"因为已经有了而没加"的原文（见下面 applyMemoryDelta 的 skipped）。 */
        let memorySkipped: string[] = []
        if (body['memory'] !== undefined) {
          if (!memoryEnabledOf(current)) {
            sendJson(res, 409, { error: MEMORY_DISABLED_MESSAGE, code: 'memory_disabled' })
            return
          }
          const raw = body['memory']
          if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
            sendJson(res, 400, { error: 'memory 必须是 { add?, remove?, pin? }' })
            return
          }
          const delta = raw as { add?: unknown; remove?: unknown; pin?: unknown }
          const applied = await applyMemoryDelta(store, {
            workspaceId,
            agentId,
            delta: {
              ...(Array.isArray(delta.add) ? { add: delta.add as never } : {}),
              ...(Array.isArray(delta.remove)
                ? { remove: delta.remove.filter((x): x is string => typeof x === 'string') }
                : {}),
              ...(Array.isArray(delta.pin)
                ? { pin: delta.pin.filter((x): x is { id: string; pinned: unknown } =>
                    typeof x === 'object' && x !== null && typeof (x as { id?: unknown }).id === 'string',
                  ) }
                : {}),
            },
          })
          if (!applied.ok) {
            sendJson(res, applied.code === 'limit_reached' ? 409 : 400, {
              error: applied.error,
              code: applied.code,
            })
            return
          }
          memorySkipped = applied.skipped
        }

        const updated: Agent = { ...current, ...patch, updatedAt: Date.now() }
        await store.insertAgent(updated)
        /**
         * ★ 分批第 241 批：记忆变了就同步磁盘上那份**人可读的镜像**
         *   （`<memoryRoot>/<agentId>/MEMORY.md`）+ git 提交。
         *   权威仍是 store；镜像只是给人看/能 grep 的副本，写失败**不打断保存**——
         *   否则"记忆写进去了、但保存整份 agent 报错"会让界面以为记忆也丢了。
         */
        if (body['memory'] !== undefined) {
          await syncMemoryMirrorFor(agentId, updated.name)
        }
        // 保存的返回值带上**最新**的记忆：这样"这期间聊天里又记了一条"也能一起画出来
        const memory = await listActiveMemory(store, workspaceId, agentId)
        // ★ 分批第 250 批：因为"已经有了"而没加的那些，如实带回去（界面要说一句）
        sendJson(res, 200, {
          ...updated,
          memory,
          ...(memorySkipped.length > 0 ? { memorySkipped } : {}),
        })
        return
      }

      // ── 删 agent（2026-11：智能体编辑页底部加「删除」按钮）──
      //
      // 两道闸都是"拒绝 + 说清下一步"，不偷偷改别人的配置：
      //   ① 还是某智能体组的成员 ⇒ 组里会悬着一条找不到人的成员 id；
      //   ② 是「新建任务的默认智能体」⇒ 界面强调"必须有一个默认"。
      // 老 run 不挡：run 上带的是**执行时的快照**（`agentRef`），agent 删了
      // 历史任务照常显示（与组删私有成员一路的取舍：删 agent 不删历史）。
      if (req.method === 'DELETE') {
        const current = await store.getAgentById(agentId)
        if (!current) {
          sendJson(res, 404, { error: `agent 不存在：${agentId}` })
          return
        }
        // ★ 平台内置的（沉淀的起草者）**不许删**（定稿第 ② 条）：沉淀这条路必须永远
        //   有起草者，所以不留"删了之后怎么办"这种静默分支（想改它就用「复制」做副本）。
        //   这里要**明确拒绝**，而不是删了再偷偷重建：
        //   偷偷重建的表现是"删了它过一会儿又回来了"，比直接拒绝更难懂。
        //
        // ⚠️ ★ 分批第 192 批：**已下线的内置审核者例外——可以删**。
        //
        //   它（`role: 'skill-reviewer'`）随沉淀线的评审一起下线（第 137 批）：没有任何
        //   链路调用它、它的默认身份也删了。但闸门原来只看 `builtin`，于是它成了**走不掉的
        //   一行**：改不了（只读）、恢复不了（409 `builtin_retired`）、删不了（这句 400）
        //   ——而 409 那句文案还写着"可以在「智能体」页把它删掉"，等于平台在骗人。
        //   现在按 `builtinKindOf` 分开：起草者仍然铁律不可删，retired 的放行。
        //   ⚠️ 不自动删：那是使用者的数据，删不删由他点。
        if (ownerOf(current) === 'platform') {
          sendJson(res, 400, {
            error:
              `「${current.name}」是${describeBuiltinAgent(await slotOf(store, workspaceId, current))}，不能删` +
              '——平台成员缺了会对账重新建回来；要一份能改的，用「复制」做副本。',
            code: 'builtin_agent_not_deletable',
          })
          return
        }
        /*
         * ⚠️ 2026-11（S3）：这里原来是"还被某个组引用就不许删"（点名是哪些组）。
         *   组退场 ⇒ 没有组可引用它，这一道删。
         *
         *   ⚠️ 那条规矩本身是好东西：**删除前先查引用，并点名是谁在引用**——否则
         *   删完才发现"某处少了一个人"，而症状出现在很远的地方。
         */
        const workspace = await store.getWorkspace(current.workspaceId)
        if (workspace?.defaultAgentId === agentId) {
          sendJson(res, 400, {
            error: `「${current.name}」是「新建任务的默认智能体」——先把它换成另一个执行者，再删。`,
          })
          return
        }
        const deleted = await store.deleteAgent(agentId)
        sendJson(res, deleted ? 200 : 404, { ok: deleted })
        return
      }
    }

    /**
     * ══════════════════════════════════════════════════════════════════
     * 「合并同类」（分批第 260 批）
     * ══════════════════════════════════════════════════════════════════
     *
     * 使用者库里 21 条记忆其实是三套同义的话。删 14 条太笨，所以给它一个动作：
     * 让整理者读**它的全部记忆**，把同义的并成一条更抽象的说法（`replaces` 列出那几条），
     * 把过时的列成 `forget`，**摆给人确认**才动库。
     *
     * 与「整理成记忆」同一套机器（同一个分析 run、同一份核对、同一个写入口），
     * 只是**输入从"一段对话"换成"它的记忆"**、任务书换成"合并"。
     */
    const consolidateMatch = /^\/api\/agents\/([^/]+)\/memory-consolidate(?:\/([^/]+))?$/.exec(path)
    if (consolidateMatch) {
      const agentId = decodeURIComponent(consolidateMatch[1]!) as Agent['id']
      const runId = consolidateMatch[2] === undefined ? null : decodeURIComponent(consolidateMatch[2])
      const target = await store.getAgentById(agentId)
      if (!target || target.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '智能体不存在' })
        return
      }
      if (!memoryEnabledOf(target)) {
        sendJson(res, 409, { error: MEMORY_DISABLED_MESSAGE, code: 'memory_disabled' })
        return
      }
      const dir = resolveWorkDir({
        workRoot,
        subject: { type: 'memory-consolidate', id: agentId as string },
        fallbackId: agentId as string,
      }).path

      if (req.method === 'GET' && runId !== null) {
        const run = await store.getRun(runId as RunId)
        if (
          !run ||
          run.workspaceId !== workspaceId ||
          run.subject.type !== 'memory-consolidate' ||
          run.subject.id !== (agentId as string)
        ) {
          sendJson(res, 404, { error: `合并任务不存在（${runId}）` })
          return
        }
        if (!isTerminalRunStatus(run.status)) {
          sendJson(res, 200, { status: run.status, candidates: null, dropped: [], parsed: false })
          return
        }
        const existing = await listActiveMemory(store, workspaceId, agentId)
        // ★ D281：整理记忆的输入是"那次 run 的结论"——走结果摘要，不依赖日志
        const parsed = parseTidyOutput((await finalTextOf(run.id)) ?? '')
        const resolveOld = (texts: readonly string[]): MemoryEntry[] => {
          const out: MemoryEntry[] = []
          for (const t of texts) {
            const hit = findDuplicateMemory(existing, t)
            if (hit !== null && !out.some((e) => (e.id as string) === (hit.id as string))) out.push(hit)
          }
          return out
        }
        const candidates = parsed.candidates.map((c) => {
          const replaced = resolveOld(c.replaces)
          const forgot = c.forget === null ? null : findDuplicateMemory(existing, c.forget)
          return {
            ...c,
            alreadyExists: false,
            existingId: null,
            replacesIds: replaced.map((e) => e.id as string),
            replacesTexts: replaced.map((e) => e.text),
            forgetId: forgot === null ? null : (forgot.id as string),
            forgetText: forgot === null ? null : forgot.text,
            sameSourceCount: 0,
            sameSourceTexts: [],
          }
        })
        sendJson(res, 200, {
          status: run.status,
          candidates,
          dropped: parsed.dropped,
          parsed: parsed.parsed,
          failure: run.failureReason ?? null,
        })
        return
      }

      if (req.method !== 'POST' || runId !== null) {
        sendJson(res, 405, { error: '这个地址只接受 POST（读结果用 GET .../memory-consolidate/<runId>）' })
        return
      }
      const existing = await listActiveMemory(store, workspaceId, agentId)
      if (existing.length < 2) {
        sendJson(res, 400, {
          error: '记忆不足两条，没有可合并的。',
          code: 'not_enough_memory',
        })
        return
      }
      await ensureBuiltinMemoryTidy(store, workspaceId)
      const tidyAgent = await platformMemberOf(store, workspaceId, 'memory-tidy')
      if (!tidyAgent) {
        sendJson(res, 500, { error: '内置的「记忆整理者」不在——重启 daemon 再试。' })
        return
      }
      // 已经有在跑的就直接交回去（重复点两下不该起两条 run）
      const allRuns = await store.listRuns({ workspaceId, limit: 5_000 })
      const running = allRuns.items.find(
        (r) =>
          r.subject.type === 'memory-consolidate' &&
          r.subject.id === (agentId as string) &&
          !isTerminalRunStatus(r.status),
      )
      if (running) {
        sendJson(res, 200, { consolidateRunId: running.id, reused: true })
        return
      }
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, MEMORY_EXISTING_MEMORY_FILE), renderExistingMemory(existing), 'utf8')
      const newRunId = ulid() as RunId
      const outcome = await executor.submit({
        runId: newRunId,
        kind: 'execute',
        agentRef: {
          id: tidyAgent.id,
          name: tidyAgent.name,
          // ★ 2026-11（D111）：快照组装后指令（内置 = 身份 + 平台守则）
          instructions: effectiveInstructions(tidyAgent),
        },
        skills: [],
        subject: { type: 'memory-consolidate', id: agentId as string },
        prompt: buildConsolidatePrompt(),
        workDir: dir,
        limits: { maxTurns: null, timeoutMs: null },
        /*
         * ⚠️ 2026-11（D125）：这里原来是 `reviewerAgentId: null`（"这一次明确不自动审"，
         *   协议三态里那一个）。审核 run 退场 ⇒ 没有任何自动审核会被派生，这条声明不再需要。
         */
      })
      if (outcome.kind === 'rejected') {
        res.setHeader('retry-after', String(Math.ceil((outcome.retryAfterMs ?? 2000) / 1000)))
        sendJson(res, 429, { error: '没有空闲的执行位，合并没有开始。稍后再试。', code: 'no_capacity' })
        return
      }
      sendJson(res, 202, { consolidateRunId: newRunId, entries: existing.length })
      return
    }

    /**
     * ★ 分批第 240 批：聊天里的两个写入口（前缀触发 / 整理这段）走这里。
     *
     * 为什么单独一条而不是复用 PATCH：聊天页没有"整份 agent + 记忆差量"这份数据，
     * 它只有"刚记下的这一句"。**一次一条或一批**，返回写进去的条目（前端拿 id 去撤销）。
     */
    const memoryMatch = /^\/api\/agents\/([^/]+)\/memory(?:\/([^/]+))?$/.exec(path)
    if (memoryMatch) {
      const targetAgentId = decodeURIComponent(memoryMatch[1]!) as Agent['id']
      const entryId = memoryMatch[2] === undefined ? null : decodeURIComponent(memoryMatch[2])
      const target = await store.getAgentById(targetAgentId)
      if (!target) {
        sendJson(res, 404, { error: `agent 不存在：${targetAgentId}` })
        return
      }

      if (req.method === 'POST' && entryId === null) {
        /**
         * ★ 分批第 245 批：记忆功能关着 ⇒ **不能手写**（聊天里的两个入口也走这条）。
         *   删/撤销不受限：关掉不该让已经记下的东西卡死在那里。
         */
        if (!memoryEnabledOf(target)) {
          sendJson(res, 409, { error: MEMORY_DISABLED_MESSAGE, code: 'memory_disabled' })
          return
        }
        const body = (await readJsonBody(req)) as {
          entries?: unknown
          kind?: unknown
          text?: unknown
          evidence?: unknown
          /** ★ 第 260 批：只删不增（"忘掉这几条"），与 `entries` 可以同时出现 */
          forget?: unknown
        }
        // 两种形状：单条（`{kind,text}`）与批量（`{entries:[…]}`）——「整理这段」勾了
        // 好几条时一次性提交，不做 N 次往返。
        /**
         * ⚠️ 第 260 批：`forget`（只删不增）的请求体里**没有** `kind`/`text` —— 那种情况
         * 不能再兜成一个 `{kind: undefined}` 的"单条"，否则走到下面就是 `kind_invalid`
         * （实测：删除建议被自己的兜底分支打成 400）。
         */
        const single =
          Array.isArray(body.entries) || (body.kind === undefined && body.text === undefined)
            ? null
            : [{ kind: body.kind, text: body.text, evidence: body.evidence }]
        const items = Array.isArray(body.entries) ? body.entries : (single ?? [])
        const forgetList = Array.isArray(body.forget)
          ? body.forget.filter((v): v is string => typeof v === 'string' && v !== '')
          : []
        if (items.length === 0 && forgetList.length === 0) {
          sendJson(res, 400, { error: '需要至少一条记忆（entries 为空）', code: 'entries_required' })
          return
        }
        const added = []
        /**
         * ★ 分批第 251 批：`replaces` = "这条是某条旧记忆的新版"。
         *
         * 落法是本平台唯一的改法——**先加新的、再删旧的**（删 = 打时间戳，可追溯）。
         * 顺序不能反：先删后加的话，加失败就把人原来的那条弄没了。
         */
        const replaced: string[] = []
        /** ★ 第 260 批：`forget` = 人确认过的"忘掉这几条"（id 列表）。 */
        const forgotten: string[] = forgetList
        /**
         * ★ 分批第 250 批：**重复的跳过、不整批失败**（同一段对话整理两次时，第二次的
         *   候选基本都是已经记过的——那不该是一次"失败"，只该是一句"这些已经在了"）。
         */
        const skipped: Array<{ text: string; existingId: string }> = []
        for (const [index, item] of items.entries()) {
          const row = item as {
            kind?: unknown
            text?: unknown
            evidence?: unknown
            replaces?: unknown
            source?: unknown
          }
          const result = await addMemoryEntry(store, {
            workspaceId,
            agentId: targetAgentId,
            kind: row.kind,
            text: row.text,
            ...(typeof row.evidence === 'string' && row.evidence !== ''
              ? { evidence: row.evidence }
              : {}),
            // ★ 分批第 252 批：记下"这条是从哪句人话来的"（同源查重与追溯都用它）
            ...(typeof row.source === 'string' && row.source.trim() !== ''
              ? { source: row.source }
              : {}),
          })
          if (!result.ok) {
            if (result.code === 'duplicate') {
              skipped.push({
                text: typeof row.text === 'string' ? row.text : '',
                existingId: (result.existing?.id ?? '') as string,
              })
              continue
            }
            sendJson(res, result.code === 'limit_reached' ? 409 : 400, {
              error: items.length > 1 ? `第 ${index + 1} 条：${result.error}` : result.error,
              code: result.code,
              ...(added.length > 0 ? { added } : {}),
              ...(skipped.length > 0 ? { skipped } : {}),
            })
            return
          }
          added.push(result.entry)
          // `replaces` 收一条或几条（合并同类会一次替换多条）
          if (typeof row.replaces === 'string' && row.replaces !== '') {
            replaced.push(row.replaces)
          } else if (Array.isArray(row.replaces)) {
            for (const id of row.replaces) {
              if (typeof id === 'string' && id !== '') replaced.push(id)
            }
          }
        }
        // 新的都加完了，再删旧的（对不存在的 id 是幂等跳过）
        const removedIds: string[] = []
        for (const id of [...replaced, ...forgotten]) {
          const gone = await removeMemoryEntry(store, {
            workspaceId,
            agentId: targetAgentId,
            entryId: id,
          })
          if (gone.ok) removedIds.push(id)
        }
        // 镜像同理（见 PATCH agent 处的说明）：聊天的两个写入口也要让它跟上
        await syncMemoryMirrorFor(targetAgentId, target.name)
        sendJson(res, 201, {
          entries: added,
          skipped,
          ...(removedIds.length > 0 ? { replaced: removedIds } : {}),
        })
        return
      }

      if (req.method === 'DELETE' && entryId !== null) {
        const result = await removeMemoryEntry(store, {
          workspaceId,
          agentId: targetAgentId,
          entryId,
        })
        if (!result.ok) {
          sendJson(res, 404, { error: result.error, code: result.code })
          return
        }
        await syncMemoryMirrorFor(targetAgentId, target.name)
        sendJson(res, 200, { ok: true, alreadyRemoved: result.alreadyRemoved })
        return
      }

      if (req.method === 'PATCH' && entryId !== null) {
        const body = (await readJsonBody(req)) as { pinned?: unknown }
        const result = await setMemoryPinned(store, {
          workspaceId,
          agentId: targetAgentId,
          entryId,
          pinned: body.pinned === true,
        })
        if (!result.ok) {
          sendJson(res, 404, { error: result.error, code: result.code })
          return
        }
        sendJson(res, 200, { entry: result.entry })
        return
      }

      sendJson(res, 405, { error: '不支持的方法' })
      return
    }

    if (req.method === 'GET' && path === '/api/issues') {
      const page = await store.listIssues({ workspaceId, limit: 200 })
      sendJson(res, 200, page)
      return
    }

    // ── 放弃 / 恢复一条任务（D47）──
    //
    // ★ 两条路由而不是一条 `PUT /api/issues/{id}/status`：**每条路只意味着一件事**。
    //   给一条通用的改状态接口，调用方就能把 issue 设成 `in_progress`、`done`
    //   这类**平台自己不维护**的状态——而那些状态在阶段推导里没有任何位置，
    //   于是会造出一种"看起来设了、看板不认"的记录。这里由服务端决定目标状态
    //   （放弃 ⇒ `cancelled`，恢复 ⇒ `todo`），调用方只说意图。
    // ══════════════════════════════════════════════════════════════════
    // 删除一条任务（任务列表每项右侧的「删除」按钮）
    // ══════════════════════════════════════════════════════════════════
    //
    // 连带范围在 `Store.deleteIssue` 的文档里（该 issue 上的全部 run——含审核
    // 链——逐个走 deleteRun 的连带，再加评论与 issue 本体；审计、通知与 blob
    // 不删）。与 run 的删除不同，这里**没有"运行中不能删"的闸**：任务删除
    // 先把还在跑的 run 取消掉（与「放弃」同一处副作用），再删——否则一条
    // 正在烧 token 的任务会在删除的瞬间变成"看不见的正在跑"。
    const issueDeleteMatch = /^\/api\/issues\/([^/]+)$/.exec(path)
    if (issueDeleteMatch && req.method === 'DELETE') {
      const issueId = issueDeleteMatch[1] as IssueId
      const issue = await store.getIssue(issueId)
      if (!issue || issue.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }
      // ★ 先取消还在跑的 run，再删（与 abandon 同一处副作用、同一句解释）。
      const page = await store.listRuns({ workspaceId, limit: 10_000 })
      const issueWorkDirs = new Set<string>()
      for (const run of page.items) {
        if (!(await runBelongsToIssue(store, run, issueId))) continue
        // ★ 分批第 61 批：删之前把这条任务用到的目录都记下来（删完 run 就查不到了）
        if (run.workDir !== null && run.workDir !== undefined) issueWorkDirs.add(run.workDir)
        if (isTerminalRunStatus(run.status)) continue
        await executor.cancel(run.id)
      }
      // 一条 run 都没跑过时目录也可能已经建出来了（`ensureWorkDir` 在受理时就建）
      issueWorkDirs.add(
        resolveWorkDir({ subject: { type: 'issue', id: issueId }, fallbackId: issueId, workRoot }).path,
      )
      await store.deleteIssue(issueId)
      for (const dir of issueWorkDirs) await forgetRuntimeConfig(dir)
      sendJson(res, 200, { ok: true })
      return
    }

    const issueStatusMatch = /^\/api\/issues\/([^/]+)\/(abandon|reopen)$/.exec(path)
    if (issueStatusMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '这个地址只接受 POST' })
        return
      }
      const issueId = issueStatusMatch[1] as IssueId
      const action = issueStatusMatch[2]
      const target = action === 'abandon' ? 'cancelled' : 'todo'

      const issue = await store.getIssue(issueId)
      // 别的 workspace 的 issue 一律当"不存在"（404）——与 `/api/runs` 同一口径。
      if (!issue || issue.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }
      if (issue.status === target) {
        // ★ 说清"已经是了"，而不是回 200 假装改成功：界面据此把按钮置灰，
        //   而一个静默成功的空操作会让人以为刚才那次点击没生效。
        sendJson(res, 409, {
          error:
            action === 'abandon' ? '这条任务已经放弃过了' : '这条任务没有处于放弃状态',
        })
        return
      }

      // CAS：`expect` 是**刚读到的那一个**状态。中间被别人改过 ⇒ 返回 false，
      // 于是这里回 409 而不是盲目覆盖（`transitionIssue` 的契约就是如此）。
      const ok = await store.transitionIssue(issueId, issue.status, target)
      if (!ok) {
        sendJson(res, 409, { error: '这条任务的状态刚被别处改过，请刷新后重试' })
        return
      }

      // ★ 放弃时**顺手取消还在跑的 run**。
      //
      //   不取消的话，"放弃"只改了看板，而那条 run 还在烧 token、还在往工作
      //   目录里写东西——而"放弃"的意思恰恰是"这条不要再做了"。这是这个功能
      //   唯一的一处副作用，所以它在界面上也写着（见 `tasks.abandonNote`）。
      //
      //   恢复时**不**把 run 拉回来（取消是不可逆的，而且 run 的终态没有出边）；
      //   要接着干就点「反馈」，那会派一条新的 run——与 D45 的返工同一个形状。
      const cancelled: string[] = []
      if (action === 'abandon') {
        const page = await store.listRuns({ workspaceId, limit: 10_000 })
        for (const run of page.items) {
          if (isTerminalRunStatus(run.status)) continue
          // 只碰**这条任务**的 run：review run 的 subject 是执行 run 的 id，
          // 所以要顺着它的 subject 往上找一层，否则会漏掉正在跑的审核。
          if (!(await runBelongsToIssue(store, run, issueId))) continue
          if (await executor.cancel(run.id)) cancelled.push(run.id)
        }
      }

      sendJson(res, 200, {
        issue: (await store.getIssue(issueId)) ?? issue,
        cancelledRunIds: cancelled,
      })
      return
    }

    if (req.method === 'POST' && path === '/api/issues') {
      const body = (await readJsonBody(req)) as Partial<Issue>
      /*
       * ★ 2026-11（D145）：**派活的接口层守卫**。
       *
       * 改之前这里对 assignee 不做任何检查——界面下拉把平台成员过滤掉了，但手写 API
       * 就能把任务派给「沉淀起草者」，它会按"你是 skill 作者"的指令去干业务活。
       * 判据与界面下拉、默认执行者、`POST /api/task` 用的是同一句：`canBeDispatched`。
       */
      const assigneeId = typeof body.assignee === 'string' ? body.assignee : null
      if (assigneeId !== null) {
        const target = await store.getAgentById(assigneeId as Agent['id'])
        if (!target) {
          sendJson(res, 400, { error: `agent 不存在：${assigneeId}`, code: 'agent_not_found' })
          return
        }
        if (!canBeDispatched(target)) {
          sendJson(res, 400, {
            error:
              `「${target.name}」不接业务任务——它的接入点里没有「派任务」` +
              `（平台成员默认不接）。换一个自己建的智能体。`,
            code: 'agent_not_dispatchable',
          })
          return
        }
      }
      const now = Date.now()
      const issue: Issue = {
        id: (body.id ?? (ulid() as Issue['id'])) as Issue['id'],
        workspaceId,
        title: body.title ?? '未命名',
        description: body.description ?? '',
        status: body.status ?? 'todo',
        priority: body.priority ?? 'none',
        assignee: body.assignee ?? null,
        labels: body.labels ?? [],
        createdAt: now,
        updatedAt: now,
        source: null,
      }
      await store.insertIssue(issue)
      sendJson(res, 201, issue)
      return
    }

    // ══════════════════════════════════════════════════════════════
    // ── 定时任务（2026-11，使用者立项）──
    // ══════════════════════════════════════════════════════════════
    //
    // 到点的任务生成器。触发记录在详情里给；列表只给视图（含下次触发时间与
    // 人话调度描述——cron 是内部表示，界面不裸显它，除非是高级模式手填的）。
    const scheduleView = (s: Schedule): Record<string, unknown> => ({
      ...s,
      humanCron: describeCron(s.cron),
      nextRunAt: s.enabled ? nextRunAt(s.cron) : null,
    })

    if (req.method === 'GET' && path === '/api/schedules') {
      sendJson(res, 200, { items: schedules.map(scheduleView) })
      return
    }
    // ★ 表单里「下次」行的实时预览（2026-11 v8 定型）：前端把当前 cron 发来，
    //   daemon 用 croner 算下次触发 + 人话描述 + 校验。前端 debounce 调用。
    if (req.method === 'POST' && path === '/api/schedules/preview') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const cron = typeof body.cron === 'string' ? body.cron.trim() : ''
      const cronError = validateCron(cron)
      if (cronError) {
        sendJson(res, 400, { error: cronError, code: 'schedule_cron_invalid' })
        return
      }
      sendJson(res, 200, {
        cron,
        humanCron: describeCron(cron),
        nextRunAt: nextRunAt(cron),
        valid: true,
      })
      return
    }
    const scheduleDetail = /^\/api\/schedules\/([^/]+)$/.exec(path)
    if (req.method === 'GET' && scheduleDetail) {
      const s = schedules.find((x) => x.id === scheduleDetail[1])
      if (!s) {
        sendJson(res, 404, { error: '定时任务不存在', code: 'schedule_not_found' })
        return
      }
      sendJson(res, 200, { schedule: scheduleView(s), records: s.records })
      return
    }
    if (req.method === 'POST' && path === '/api/schedules') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (name === '') {
        sendJson(res, 400, { error: '名字必填', code: 'schedule_name_missing' })
        return
      }
      const cron = typeof body.cron === 'string' ? body.cron.trim() : ''
      const cronError = validateCron(cron)
      if (cronError) {
        sendJson(res, 400, { error: cronError, code: 'schedule_cron_invalid' })
        return
      }
      const taskText = typeof body.taskText === 'string' ? body.taskText.trim() : ''
      if (taskText === '') {
        sendJson(res, 400, { error: '要做什么必填', code: 'schedule_task_missing' })
        return
      }
      const executorType = body.executorType === 'agent' || body.executorType === 'group' ? body.executorType : null
      if (!executorType) {
        sendJson(res, 400, { error: '执行者类型必须是 agent 或 group', code: 'schedule_executor_type_invalid' })
        return
      }
      const executorId = typeof body.executorId === 'string' ? body.executorId : ''
      if (executorId === '') {
        sendJson(res, 400, { error: '执行者必填', code: 'schedule_executor_missing' })
        return
      }
      // 创建时校验存在性（防手滑）；之后被删了由 fire 记 failed，不拦
      if (executorType === 'agent' && !(await store.getAgentById(executorId as AgentId))) {
        sendJson(res, 400, { error: '执行智能体不存在', code: 'schedule_agent_not_found' })
        return
      }
      /*
       * ⚠️ 2026-11（S3）：这里原来还接受 `executorType === 'group'`（定时任务挂一个组）。
       *   组退场 ⇒ 只接受一个具体的 agent。
       */
      if (executorType !== 'agent') {
        sendJson(res, 400, {
          error: '定时任务的执行者必须是一个具体智能体（智能体组已退场）',
          code: 'schedule_executor_type_invalid',
        })
        return
      }
      const now = Date.now()
      // 2026-11：工作目录可选（null = 自动分配，与 D27「新建任务」同款）；
      // 触发方式 fresh（默认）/ resume（续上上次会话）
      const workDir =
        typeof body.workDir === 'string' && body.workDir.trim() !== ''
          ? body.workDir.trim()
          : null
      // 2026-11 三档：'fresh-same-dir' 与 'resume' 是白名单值；其余（含缺省）落 'fresh'
      const resumeMode: Schedule['resumeMode'] =
        body.resumeMode === 'resume' || body.resumeMode === 'fresh-same-dir'
          ? body.resumeMode
          : 'fresh'
      const schedule: Schedule = {
        id: ulid(),
        workspaceId,
        name,
        enabled: true,
        cron,
        executorType,
        executorId,
        taskText,
        workDir,
        resumeMode,
        createdAt: now,
        updatedAt: now,
        triggerCount: 0,
        lastRunId: null,
        lastTriggerAt: null,
        records: [],
      }
      schedules.push(schedule)
      syncScheduleJob(schedule)
      // ★ D225：落盘是**这一条**（`schedules/<id>/`：配置 + task.md + 记录）
      await saveSchedule(options.dataDir, schedule)
      sendJson(res, 201, scheduleView(schedule))
      return
    }
    if (req.method === 'PATCH' && scheduleDetail) {
      const s = schedules.find((x) => x.id === scheduleDetail[1])
      if (!s) {
        sendJson(res, 404, { error: '定时任务不存在', code: 'schedule_not_found' })
        return
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>
      // 字段在不在 = 改不改（与其它写入口同一套三态纪律：省略不动）
      if (body.name !== undefined) {
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (name === '') {
          sendJson(res, 400, { error: '名字不能为空', code: 'schedule_name_missing' })
          return
        }
        s.name = name
      }
      if (body.cron !== undefined) {
        const cron = typeof body.cron === 'string' ? body.cron.trim() : ''
        const cronError = validateCron(cron)
        if (cronError) {
          sendJson(res, 400, { error: cronError, code: 'schedule_cron_invalid' })
          return
        }
        s.cron = cron
      }
      if (body.taskText !== undefined) {
        const taskText = typeof body.taskText === 'string' ? body.taskText.trim() : ''
        if (taskText === '') {
          sendJson(res, 400, { error: '要做什么不能为空', code: 'schedule_task_missing' })
          return
        }
        s.taskText = taskText
      }
      if (body.executorType !== undefined || body.executorId !== undefined) {
        const executorType = body.executorType === 'group' || body.executorType === 'agent' ? body.executorType : s.executorType
        const executorId = typeof body.executorId === 'string' && body.executorId !== '' ? body.executorId : s.executorId
        if (executorType === 'agent' && !(await store.getAgentById(executorId as AgentId))) {
          sendJson(res, 400, { error: '执行智能体不存在', code: 'schedule_agent_not_found' })
          return
        }
        if (executorType !== 'agent') {
          sendJson(res, 400, {
            error: '定时任务的执行者必须是一个具体智能体（智能体组已退场）',
            code: 'schedule_executor_type_invalid',
          })
          return
        }
        s.executorType = executorType
        s.executorId = executorId
      }
      if (body.enabled !== undefined) {
        s.enabled = body.enabled === true
      }
      // 2026-11：触发方式与工作目录同样三态（省略不动）
      if (body.resumeMode !== undefined) {
        s.resumeMode =
          body.resumeMode === 'resume' || body.resumeMode === 'fresh-same-dir'
            ? body.resumeMode
            : 'fresh'
      }
      if (body.workDir !== undefined) {
        s.workDir =
          typeof body.workDir === 'string' && body.workDir.trim() !== ''
            ? body.workDir.trim()
            : null
      }
      s.updatedAt = Date.now()
      syncScheduleJob(s)
      await saveSchedule(options.dataDir, s)
      sendJson(res, 200, scheduleView(s))
      return
    }
    if (req.method === 'DELETE' && scheduleDetail) {
      const idx = schedules.findIndex((x) => x.id === scheduleDetail[1])
      if (idx === -1) {
        sendJson(res, 404, { error: '定时任务不存在', code: 'schedule_not_found' })
        return
      }
      const removed = schedules[idx]!
      const job = scheduleJobs.get(removed.id)
      if (job) {
        job.stop()
        scheduleJobs.delete(removed.id)
      }
      schedules.splice(idx, 1)
      // 删的是它自己的整个目录（配置 + 任务正文 + 触发记录一起走——它们都属于这条）
      await removeSchedule(options.dataDir, removed.id)
      sendJson(res, 200, { ok: true })
      return
    }
    // 手动触发一次（"立即跑一次"）——与到点触发**同一条 fire**（同一次记录、
    // 同一个 count）。测试也靠它驱动 fire（croner job 的到点触发没法在测试里等）。
    const scheduleTrigger = /^\/api\/schedules\/([^/]+)\/trigger$/.exec(path)
    if (req.method === 'POST' && scheduleTrigger) {
      const s = schedules.find((x) => x.id === scheduleTrigger[1])
      if (!s) {
        sendJson(res, 404, { error: '定时任务不存在', code: 'schedule_not_found' })
        return
      }
      await fireSchedule(s)
      sendJson(res, 200, { ok: true, records: s.records })
      return
    }

    // ══════════════════════════════════════════════════════════════════
    // ── 编排（2026-11，使用者立项："编排用代码控制，节点 = 智能体组"）──
    // ══════════════════════════════════════════════════════════════════
    // 定义 CRUD + 发起运行 + 运行控制（暂停/续跑/确认/重试步骤）。
    // 执行画面在「编排任务页」（独立页面，不破坏现有任务页——使用者拍板）。

    if (req.method === 'GET' && path === '/api/workflows') {
      /*
       * ★ D292：**顺带下发解析后的 `taskInput`**——界面据此决定"运行对话框里要不要
       *   出现任务描述那一栏"。解析只有一处（`resolveTaskInput`），界面不自己再判一遍
       *   （两处各判一次，迟早分叉：界面说不用填、路由却说必填，就是那个样子）。
       */
      sendJson(res, 200, {
        items: workflows.map((w) => ({ ...w, taskInput: resolveTaskInput(w) })),
      })
      return
    }
    /*
     * ── 编排内建智能体（D234）：`workflows/<id>/agents/<名字>/` ──
     *
     * 它们**只在编排里有效**：不进智能体页、不参与聊天/派活/槽位，名字只在本编排内要求唯一
     * （与全局同名**允许**——解析时内建优先，命中时会说出来）。
     *
     * 存储形状与账号智能体同形（`agent.json` 不含指令 + `instructions.md`），
     * 目录名是名字的 name、`agent.json` 里的 `id` 是身份（run 引用 `inline:<wid>/<id>`）。
     */
    const wfAgentsMatch = /^\/api\/workflows\/([^/]+)\/agents$/.exec(path)
    const wfAgentMatch = /^\/api\/workflows\/([^/]+)\/agents\/([^/]+)$/.exec(path)
    if (wfAgentsMatch && (req.method === 'GET' || req.method === 'POST')) {
      const wf = workflowById(wfAgentsMatch[1]!)
      if (!wf) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      if (req.method === 'GET') {
        sendJson(res, 200, { items: wf.inlineAgents ?? [] })
        return
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (name === '') {
        sendJson(res, 400, { error: '名字必填', code: 'wf_agent_name_missing' })
        return
      }
      // 名字在本编排内唯一（与全局同名允许——那是两个池子）
      if ((wf.inlineAgents ?? []).some((a) => a.name === name)) {
        sendJson(res, 409, { error: `本编排里已经有叫「${name}」的内建智能体了`, code: 'wf_agent_name_dup' })
        return
      }
      // ★ D241：`runtimeKey` 与智能体页**同一关**校验（未知的 runtime 当场 400）
      const runtimeCheck = await resolveRuntimeKey(body['runtimeKey'])
      if (!runtimeCheck.ok) {
        sendJson(res, 400, { error: runtimeCheck.error })
        return
      }
      const now = Date.now()
      const agent: WorkflowInlineAgent = {
        id: ulid() as string,
        name,
        instructions: typeof body.instructions === 'string' ? body.instructions : '',
        skillIds: Array.isArray(body.skillIds) ? (body.skillIds as string[]).map(String) : [],
        runtimeKey: runtimeCheck.runtimeKey,
        createdAt: now,
        updatedAt: now,
      }
      await writeWorkflowAgent(options.dataDir, wf.id, agent)
      wf.inlineAgents = await listWorkflowAgents(options.dataDir, wf.id)
      sendJson(res, 201, { agent, workflow: wf })
      return
    }
    /*
     * 内建智能体的**独有技能**（只读，D237）：`workflows/<wid>/agents/<名字>/skills/`。
     *
     * 一期只读（写入口与技能页的独有技能同款，二期接）：编辑页要如实显示"它自己
     * 带着哪几份文件资产"——不显示的话，那几份注入进它的 run 里，而界面上一个字
     * 都没有（"盘上有、界面上没有落点"）。
     */
    const wfAgentSkillsMatch = /^\/api\/workflows\/([^/]+)\/agents\/([^/]+)\/skills$/.exec(path)
    if (wfAgentSkillsMatch && req.method === 'GET') {
      const wf = workflowById(wfAgentSkillsMatch[1]!)
      if (!wf) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      const target = (wf.inlineAgents ?? []).find((a) => a.id === wfAgentSkillsMatch[2])
      if (!target) {
        sendJson(res, 404, { error: '内建智能体不存在', code: 'wf_agent_not_found' })
        return
      }
      const rows = await store.listExclusiveSkills({
        kind: 'workflow-agent',
        workflowId: wf.id,
        agentId: target.id,
      })
      sendJson(res, 200, {
        skills: rows.map((row) => ({
          name: row.name,
          ...(extractSkillMeta(row.body).description
            ? { description: extractSkillMeta(row.body).description }
            : {}),
        })),
      })
      return
    }

    if (wfAgentMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const wf = workflowById(wfAgentMatch[1]!)
      if (!wf) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      const target = (wf.inlineAgents ?? []).find((a) => a.id === wfAgentMatch[2])
      if (!target) {
        sendJson(res, 404, { error: '内建智能体不存在', code: 'wf_agent_not_found' })
        return
      }
      if (req.method === 'DELETE') {
        await removeWorkflowAgent(options.dataDir, wf.id, target.id)
        wf.inlineAgents = await listWorkflowAgents(options.dataDir, wf.id)
        sendJson(res, 200, { ok: true, workflow: wf })
        return
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const name =
        typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : target.name
      if (
        name !== target.name &&
        (wf.inlineAgents ?? []).some((a) => a.id !== target.id && a.name === name)
      ) {
        sendJson(res, 409, { error: `本编排里已经有叫「${name}」的内建智能体了`, code: 'wf_agent_name_dup' })
        return
      }
      const runtimeCheck = await resolveRuntimeKey(body['runtimeKey'] ?? target.runtimeKey ?? 'default')
      if (!runtimeCheck.ok) {
        sendJson(res, 400, { error: runtimeCheck.error })
        return
      }
      const next: WorkflowInlineAgent = {
        ...target,
        name,
        instructions:
          typeof body.instructions === 'string' ? body.instructions : target.instructions,
        skillIds: Array.isArray(body.skillIds)
          ? (body.skillIds as string[]).map(String)
          : target.skillIds,
        runtimeKey: runtimeCheck.runtimeKey,
        updatedAt: Date.now(),
      }
      // 改名 ⇒ 目录跟着搬（`writeWorkflowAgent` 里做，与账号智能体同一套）
      await writeWorkflowAgent(options.dataDir, wf.id, next)
      wf.inlineAgents = await listWorkflowAgents(options.dataDir, wf.id)
      sendJson(res, 200, { agent: next, workflow: wf })
      return
    }

    // 固定模板清单（新建编排「从模板」入口的数据源）。
    if (req.method === 'GET' && path === '/api/workflows/templates') {
      sendJson(res, 200, { items: WORKFLOW_TEMPLATES })
      return
    }
    if (req.method === 'POST' && path === '/api/workflows') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (name === '') {
        sendJson(res, 400, { error: '编排名字必填', code: 'workflow_name_missing' })
        return
      }
      const code = typeof body.code === 'string' ? body.code : ''
      if (code === '') {
        sendJson(res, 400, { error: '编排代码不能为空', code: 'workflow_code_missing' })
        return
      }
      const templateKey = typeof body.templateKey === 'string' ? body.templateKey : null
      /*
       * ★ D293：`input`（这次运行要不要用户填任务）**在新建时就能定**——
       *   以前只有生成者写的那份 `workflow.json` 能带它，人建的编排只能手改磁盘
       *   （"字段都在、界面没有入口"）。校验是严格的那一种（见 `parseWorkflowInput`）。
       */
      const parsedInput = parseWorkflowInput(body['input'], code)
      if (!parsedInput.ok) {
        sendJson(res, 400, { error: parsedInput.error, code: parsedInput.code })
        return
      }
      const now = Date.now()
      const wf: Workflow = {
        id: ulid() as Workflow['id'],
        workspaceId,
        name,
        code,
        source: templateKey ? 'template' : 'manual',
        templateKey,
        // ⚠️ `exactOptionalPropertyTypes`：不能写 `input: undefined`，只能整键不带。
        ...(parsedInput.input === undefined ? {} : { input: parsedInput.input }),
        inlineAgents: [],
        createdAt: now,
        updatedAt: now,
      }
      workflows.push(wf)
      // ★ D224：落盘是**这一条**（`workflows/<id>/workflow.json` + `main.js`）
      await saveWorkflow(options.dataDir, wf)
      sendJson(res, 201, { workflow: wf })
      return
    }
    const workflowDetail = /^\/api\/workflows\/([^/]+)$/.exec(path)
    if (req.method === 'GET' && workflowDetail) {
      const wf = workflowById(workflowDetail[1]!)
      if (!wf) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      sendJson(res, 200, { workflow: wf })
      return
    }
    if (req.method === 'PUT' && workflowDetail) {
      const wf = workflowById(workflowDetail[1]!)
      if (!wf) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>
      if (typeof body.name === 'string' && body.name.trim() !== '') wf.name = body.name.trim()
      /*
       * ⚠️ 顺序要紧：先落 `code`，**再**校验 `input`——`none` 与 `{{task}}` 打架那条
       *   判据吃的是**改过之后**的代码。反过来写的话，"同一次保存里既改了代码又选了
       *   none"会被按旧代码放过，然后下一次运行静默变空串。
       */
      if (typeof body.code === 'string' && body.code !== '') wf.code = body.code
      /*
       * ★ D293：`input` 用 `Object.hasOwn` 区分"没传"与"传了 null"——
       *   没传 = 不动这一项；传 null = **清掉显式设置**（回到 auto 推导）。
       *   UI 上"选回『自动』且说明清空"就发 null，否则那个曾经选过的 `required`
       *   会一直留在 workflow.json 里（界面显示"自动"、实际还是必填）。
       */
      if (Object.hasOwn(body, 'input')) {
        const parsedInput = parseWorkflowInput(body['input'], wf.code)
        if (!parsedInput.ok) {
          sendJson(res, 400, { error: parsedInput.error, code: parsedInput.code })
          return
        }
        if (parsedInput.input === undefined) delete wf.input
        else wf.input = parsedInput.input
      }
      wf.updatedAt = Date.now()
      await saveWorkflow(options.dataDir, wf)
      sendJson(res, 200, { workflow: wf })
      return
    }
    if (req.method === 'DELETE' && workflowDetail) {
      const idx = workflows.findIndex((x) => x.id === workflowDetail[1])
      if (idx < 0) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      const [gone] = workflows.splice(idx, 1)
      /*
       * 删的只有**定义目录**（`workflows/<id>/`）。运行记录是**另一棵目录**
       * （`workflow-runs/<runId>.json`）——刻意不跟着删：历史是历史，而且
       * 任务页里那条 issue 还指着它的运行记录（`Tasks.svelte` 按 issueId 反查）。
       */
      if (gone) await removeWorkflow(options.dataDir, gone.id)
      sendJson(res, 200, { ok: true })
      return
    }
    // 发起运行：建任务（issue）+ 运行实例，后台逐步执行。
    const workflowRunPath = /^\/api\/workflows\/([^/]+)\/run$/.exec(path)
    if (req.method === 'POST' && workflowRunPath) {
      const wf = workflowById(workflowRunPath[1]!)
      if (!wf) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      /*
       * ★ D292：这一条编排**要不要**用户填任务，由 `resolveTaskInput` 一处判（与界面同一句）：
       *   · `required` 而空着 ⇒ 400（空着跑的话 `{{task}}` 会变成空串——那是**静默**的错，
       *     界面上看不出任何异常，只是 agent 收到一句空的"任务是："）；
       *   · `none` 而传了字 ⇒ 400（界面不会显示那一栏，说明调用方在硬塞；静默丢掉等于假装收下）。
       */
      const taskInput = resolveTaskInput(wf)
      if (taskInput.mode === 'required' && prompt === '') {
        return sendJson(res, 400, {
          error: `这条编排需要「任务描述」（代码里用了 \`{{task}}\`）——说清这次要做什么再发起`,
          code: 'task_required',
        })
      }
      /*
       * `mode === 'none'` 时**不拒**多传的那段字：它会成为这条任务的标题与描述（在任务列表里
       * 看得见），只是不会进流程——那是有用的（"这次运行是为谁开的"），不是错误。
       * 界面按 `taskInput.mode` 已经把那一栏藏起来了，所以正常路径根本不会传。
       */
      const title = prompt.split('\n')[0]!.slice(0, 80) || wf.name
      const now = Date.now()
      const issue: Issue = {
        id: ulid() as Issue['id'],
        workspaceId,
        title,
        description: prompt,
        status: 'todo',
        priority: 'none',
        assignee: null,
        labels: [],
        createdAt: now,
        updatedAt: now,
        source: { kind: 'workflow', workflowId: wf.id, workflowName: wf.name },
      }
      await store.insertIssue(issue)
      const run: WorkflowRun = {
        id: ulid() as WorkflowRun['id'],
        issueId: issue.id,
        workflowId: wf.id,
        workDir: typeof body.workDir === 'string' ? body.workDir : null,
        status: 'queued',
        steps: [],
        gateFeedback: null,
        taskAppend: null,
        error: null,
        createdAt: now,
        updatedAt: now,
      }
      workflowRuns.push(run)
      await persistWorkflowRun(run)
      // 后台执行（不 await——请求立即返回；前端轮询 run 状态看进度）
      void launchWorkflowRun(run)
      sendJson(res, 201, { run, issueId: issue.id })
      return
    }

    // ── 编排运行实例（执行画面在「编排任务页」）──
    if (req.method === 'GET' && path === '/api/workflow-runs') {
      sendJson(res, 200, { items: workflowRuns })
      return
    }
    const workflowRunDetail = /^\/api\/workflow-runs\/([^/]+)$/.exec(path)
    if (req.method === 'GET' && workflowRunDetail) {
      const run = workflowRunById(workflowRunDetail[1]!)
      if (!run) {
        sendJson(res, 404, { error: '运行不存在', code: 'workflow_run_not_found' })
        return
      }
      sendJson(res, 200, { run })
      return
    }
    const workflowRunCtrl = /^\/api\/workflow-runs\/([^/]+)\/(pause|resume|confirm|reject|retry-step)$/.exec(path)
    if (req.method === 'POST' && workflowRunCtrl) {
      const run = workflowRunById(workflowRunCtrl[1]!)
      if (!run) {
        sendJson(res, 404, { error: '运行不存在', code: 'workflow_run_not_found' })
        return
      }
      const action = workflowRunCtrl[2]!
      if (action === 'pause') {
        if (run.status !== 'running') {
          sendJson(res, 400, { error: '只能暂停运行中的编排', code: 'workflow_run_not_running' })
          return
        }
        run.status = 'paused'
        run.updatedAt = Date.now()
        await persistWorkflowRun(run)
        sendJson(res, 200, { ok: true, run })
        return
      }
      if (action === 'resume') {
        if (run.status !== 'paused') {
          sendJson(res, 400, { error: '只能恢复已暂停的编排', code: 'workflow_run_not_paused' })
          return
        }
        run.status = 'running'
        run.updatedAt = Date.now()
        await persistWorkflowRun(run)
        // 放行引擎（步骤边界的 waitIfPaused 挂起在这里被解除）
        for (const resolve of resumeWaiters) resolve()
        resumeWaiters.clear()
        sendJson(res, 200, { ok: true, run })
        return
      }
      if (action === 'confirm') {
        // gate 确认：把 waiting-human 的步骤标记 done，放行引擎。★ 2026-11（统一
        //   模型）不限于 kind='gate'——loop 把关的 gate 让 loop 步骤本身挂着
        //   waiting-human（见 workflows.ts 的 loop guard 分支）。
        const gateStep = run.steps.find((x) => x.status === 'waiting-human')
        if (!gateStep) {
          sendJson(res, 400, { error: '没有在等待确认的 gate', code: 'workflow_gate_not_waiting' })
          return
        }
        gateStep.status = 'done'
        gateStep.finishedAt = Date.now()
        run.status = 'running'
        run.updatedAt = Date.now()
        await persistWorkflowRun(run)
        const release = gateWaiters.get(run.id)
        if (release) {
          gateWaiters.delete(run.id)
          release({ kind: 'passed' })
        }
        sendJson(res, 200, { ok: true, run })
        return
      }
      if (action === 'reject') {
        // ★ 2026-11 gate 否决（带意见）：放行引擎 → gate 抛打回信号 → 引擎重置
        //   步骤链从头重跑（意见附加进下一轮任务，见 submitStep）。
        //   ⚠️ 2026-11（统一模型）：loop 把关的 gate（loop 步骤 waiting-human）否决
        //   后由 loop 原语自己走下一轮（执行者 resume 重写）——不重置整个步骤链。
        //   run.gateFeedback 是给 UI 的展示 + 兜底（忘 await 时）的识别标记。
        const verdictBody = (await readJsonBody(req).catch(() => null)) as { feedback?: unknown } | null
        const feedback = typeof verdictBody?.feedback === 'string' ? verdictBody.feedback.trim() : ''
        if (feedback === '') {
          sendJson(res, 400, { error: '否决必须说明意见（打回理由）', code: 'workflow_reject_need_feedback' })
          return
        }
        const gateStep = run.steps.find((x) => x.status === 'waiting-human')
        if (!gateStep) {
          sendJson(res, 400, { error: '没有在等待确认的 gate', code: 'workflow_gate_not_waiting' })
          return
        }
        run.gateFeedback = feedback
        run.status = 'running'
        run.updatedAt = Date.now()
        await persistWorkflowRun(run)
        const release = gateWaiters.get(run.id)
        if (release) {
          gateWaiters.delete(run.id)
          release({ kind: 'rejected', feedback })
        }
        sendJson(res, 200, { ok: true, run })
        return
      }
      if (action === 'retry-step') {
        // 重试失败步骤：把 failed 步骤重置成 pending，重跑代码
        // （幂等：done 步骤跳过；重试的这步从 pending 重新提交）
        if (run.status !== 'failed') {
          sendJson(res, 400, { error: '只有失败的编排能重试步骤', code: 'workflow_run_not_failed' })
          return
        }
        for (const st of run.steps) {
          if (st.status === 'failed') {
            st.status = 'pending'
            st.finishedAt = null
          }
        }
        run.status = 'running'
        run.error = null
        run.updatedAt = Date.now()
        await persistWorkflowRun(run)
        void launchWorkflowRun(run)
        sendJson(res, 200, { ok: true, run })
        return
      }
      sendJson(res, 400, { error: '未知控制动作', code: 'workflow_run_bad_action' })
      return
    }

    // ── 通知中心（FR-ISSUE-07/08）──
    if (req.method === 'GET' && path === '/api/inbox') {
      const unreadOnly = url.searchParams.get('all') !== '1'
      sendJson(res, 200, {
        items: await store.listInboxItems({ workspaceId, unreadOnly, limit: 100 }),
      })
      return
    }
    const inboxRead = /^\/api\/inbox\/([^/]+)\/read$/.exec(path)
    if (req.method === 'POST' && inboxRead) {
      const ok = await store.markInboxItemRead(decodeURIComponent(inboxRead[1]!))
      sendJson(res, ok ? 200 : 404, { ok })
      return
    }

    // ── 成本（M4）──
    //
    // 只读。刻意**不**做成一个"成本报表"页面元素，而是一个能被别处消费的
    // 数据接口——MCP 的 cost_report 与将来的导出都从这里取。
    if (req.method === 'GET' && path === '/api/costs') {
      const page = await store.listRuns({ workspaceId, limit: 10_000 })
      sendJson(
        res,
        200,
        aggregateCost(
          page.items.map((r) => ({
            agentId: r.agentId as string,
            kind: r.kind,
            usage: r.usage,
          })),
        ),
      )
      return
    }

    // ── 审计导出（M4）──
    //
    // `runId` 可选：给了就只导这一条 run 的审计链，不给就导整个工作区。
    // 导出物自带校验和，且把"可追溯但不可复现"这条限制写进文件本身——
    // 因为它会被带出本机，看到它的人未必读过这份设计文档。
    if (req.method === 'GET' && path === '/api/audits/export') {
      const url2 = new URL(req.url ?? '/', 'http://localhost')
      const onlyRun = url2.searchParams.get('runId')
      const doc = await exportAudit(store, {
        workspaceId,
        ...(onlyRun ? { runIds: [onlyRun] } : {}),
      })
      // 下载语义而不是内联渲染：这是一份要被存下来的文件。
      const payload = JSON.stringify(doc, null, 2)
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="agentdeck-audit-${Date.now()}.json"`,
        'content-length': Buffer.byteLength(payload),
      })
      res.end(payload)
      return
    }

    // ── 聊天/任务沉淀 skill（D80）──
    //
    // 两个场景、一套流水线（设计文档 `docs/design/skill-crystallization.md`）：
    // 点按钮 → 沉淀目标面板（新建必填作用描述 / 更新本次加载的）→ 起草 run →
    // 草稿审阅 → 确认入库（skills-mine 根，source:'mine'，git 化）。
    //
    // 三个端点：
    //   · GET  /api/crystallize/targets?runId=…  目标面板信息（加载的 skill、任务是否审核过）
    //   · GET  /api/crystallize/drafts           沉淀任务列表（未入库的起草 run + 来源标签）
    //   · GET  /api/crystallize/artifacts        草稿产出（多文件 + frontmatter 解析 + 校验）
    //   · GET  /api/crystallize/material         素材文件清单与预览（审阅时核对来源）
    //   · POST /api/crystallize/diff             变更集差异（对当前版本 / 上一版草稿）
    //   · POST /api/crystallize/revise           按意见再起草一版（复用同一来源素材）
    //   · GET  /api/crystallize/sources          新建沉淀的来源选择器（对话/达标任务 + 源 runId）
    //   · POST /api/crystallize/draft            打包素材 → 起草 run → 返回 draftRunId
    //   · POST /api/crystallize/discard          放弃一条没入库的起草（列表只增不减的出口）
    //   · POST /api/crystallize/commit           审阅确认 → 落 skills-mine + git commit
    if (req.method === 'GET' && path === '/api/crystallize/drafts') {
      sendJson(res, 200, { items: await listCrystallizeDrafts(store, workspaceId) })
      return
    }

    // 草稿产出（2026-10-19 四轮）。界面不再从"最后一条 text 消息"里拆 frontmatter：
    // 那既丢了多文件，也把"解析规则"复制到了前端。这里给一份**已解析 + 已校验**的结构，
    // 前端只负责画。
    // ★ 分批第 137 批（§12.42 第 ③ 步）：`GET /api/crystallize/review` 已删。
    //   沉淀线不再有评审结论——结论条现在只显示**机械体检**（`GET /api/crystallize/artifacts`
    //   的 `validation`，不花额度、不产生 run）。`stale`（结论过期）也随之消失：
    //   没有"审核时钉下的指纹"，也就没有"过期"这件事。

    // ── 人改草稿：把编辑器里的内容**写回**草稿小屋（分批第 8 批）──
    //
    // 为什么需要一个新路由：编辑器一直都在，但改动只活在浏览器内存里，而审核者读的是
    // 磁盘上的 `skill/` ⇒ 使用者改完点「确认入库」，入库的是改后的内容，而结论条显示的
    // 是磁盘上那一版的判决，谁都不知道这两件事已经不是一个东西了。
    //
    // 这个路由是"人改"这条路的**落盘**那一半；另一半是审核路由写的指纹 + 界面上的
    // 「内容已改、结论已过期」与「重新审核」。
    //
    // ⚠️ 故意**没有**"人改不占自动返工额度"这回事要写：额度是按"同一来源起草过几版"
    //    算的（`executor.ts`），人手改草稿**不起新 run** ⇒ 天然不占额度。这是选"写回同一版"
    //    而不是"人改也算一版"的原因之一。
    if (req.method === 'POST' && path === '/api/crystallize/save-draft') {
      const raw = (await readJsonBody(req)) as {
        draftRunId?: unknown
        files?: unknown
      }
      const draftRunId = typeof raw?.draftRunId === 'string' ? raw.draftRunId : ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const files = raw?.files
      if (typeof files !== 'object' || files === null || Array.isArray(files)) {
        sendJson(res, 400, { error: 'files 必须是一组"相对路径 → 文本"', code: 'files_required' })
        return
      }
      const draft = await store.getRun(draftRunId as RunId)
      if (!draft || draft.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_not_found' })
        return
      }
      if (draft.subject.type !== 'skill-draft') {
        sendJson(res, 400, {
          error: `这条 run 不是起草 run（subject 是 ${draft.subject.type}），没有可存的草稿`,
          code: 'not_a_draft',
        })
        return
      }
      // 只有跑完的草稿才有"产出"可改。跑完之前落盘会与起草者抢同一批文件——
      // 那种"谁最后写谁赢"的结果没法解释，直接拒掉更诚实。
      if (draft.status !== 'completed') {
        sendJson(res, 409, {
          error: '起草还没跑完，没有可存的产出',
          code: 'draft_not_completed',
        })
        return
      }
      const skillDir = join(await draftTaskDir(draftRunId), 'skill')
      const result = await writeDraftSkillFiles(skillDir, files as Record<string, string>)
      if (result.rejected.length > 0) {
        // 整单拒（一份都不写）：半写会让磁盘进入使用者没要求过的中间状态，
        // 而审核紧接着看到的就是它。
        sendJson(res, 400, {
          error: `这些路径不许写在草稿里：${result.rejected.join('、')}`,
          code: 'unsafe_path',
          rejected: result.rejected,
        })
        return
      }
      // ★ 分批第 14 批：记下"这一版被人手改过"。返工要不要**接上一版的 CLI 会话**就看它
      //   （详见 `crystallize-artifacts.ts` 里 `HumanEditStamp` 那段说明：人改过的草稿一旦
      //   走 resume，起草者会按记忆里的内容去改，把人改的地方改回去，而且没人会提示这件事）。
      await writeHumanEditStamp(await draftTaskDir(draftRunId), {
        at: Date.now(),
        files: result.written,
      })
      sendJson(res, 200, {
        ok: true,
        written: result.written,
      })
      return
    }

    // ★ 分批第 211 批：`GET /api/crystallize/questions` 删了。
    //   「它在不在等回答」不再是一条独立状态——`GET artifacts` 的 `mode` 就是答案：
    //   `none` = 这一轮只是说了话（在问 / 说不值得做 / 解释了它要什么），`files` = 交了东西。
    /**
     * ★ 分批第 212 批：**这一轮交给它的任务原文**（第一句话的 ③ 任务块）。
     *
     * 中栏时间线的第一条要显示"你那一轮"到底说了什么。它不只是「新建一份技能：<作用描述>」
     * 那一句——真正投递出去的是平台组装的那段任务书（素材在哪、产出契约、协议语）。
     *
     * ⚠️ **从 run 日志里取，不要在这里重新拼**：executor 每轮都把三块分开记一条
     *    （`===== ③ 任务 =====`），那是**当时真的投递出去的那段**。重新拼会让历史草稿
     *    显示出"按今天文案生成"的字——那就不叫"它当时被交代了什么"了（与审计哈希同一纪律：
     *    只认 `deliveredBytes()`）。
     *
     * 取**最后一条** ③：一条草稿的每一版都是新 run，看的是当前这一版的交代。
     */
    if (req.method === 'GET' && path === '/api/crystallize/request') {
      const draftRunId = url.searchParams.get('draftRunId') ?? ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const draftRun = await store.getRun(draftRunId as RunId)
      if (!draftRun || draftRun.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      /*
       * ★ D281：这块文本是**功能数据**（起草页要靠它显示目的/反馈）⇒ 读结果摘要。
       *   老 run 没有摘要（或者还在跑）⇒ 回落流水，用同一个 `taskBlockOf` 认它——
       *   "写进摘要的那份"与"这里认的那份"必须同一个实现，否则两边会各认一套。
       */
      let task: string | null = (await store.readRunOutcome(draftRun.id))?.taskBlock ?? null
      if (task === null) task = taskBlockOf(await store.listRunMessages(draftRun.id))
      sendJson(res, 200, { task })
      return
    }
    if (req.method === 'GET' && path === '/api/crystallize/artifacts') {
      const draftRunId = url.searchParams.get('draftRunId') ?? ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const draftRun = await store.getRun(draftRunId as RunId)
      if (!draftRun || draftRun.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      const draftDir = await draftTaskDir(draftRunId)
      // ══════════════════════════════════════════════════════════════════
      // ★ 分批第 17 批：**按你问的那一版**给内容
      // ══════════════════════════════════════════════════════════════════
      //
      // 第 16 批改成"一个任务一个目录"之后，目录里躺着的是**最新**那一版；而深链/版本列表可以
      // 指名**旧**的那一版 ⇒ 如果一律读任务目录，界面就会"标题写着第 1 版、内容却是第 3 版"
      // （第 16 批留下的不一致，量到它的方式：`?draftRunId=<v1>` 返回的内容与 v3 相同）。
      // 旧版的内容在快照里（`history/<那一版 runId>/skill/`）⇒ 版本表里查得到就读它。
      //
      // ⚠️ 只有 `snapshot !== null`（= 不是当前版本）时才换：当前版本读任务目录，与"人工保存
      //    落盘即所见"那条路一致（保存写的就是任务目录，读快照会让刚保存的改动看不见）。
      const versionsForRead = await readDraftVersions(draftDir)
      const askedVersion = versionsForRead?.versions.find((v) => v.runId === draftRunId)
      const skillDirOfVersion =
        askedVersion === undefined || askedVersion.snapshot === null
          ? join(draftDir, 'skill')
          : draftVersionSkillDir(draftDir, askedVersion)
      // ★ 分批第 217 批：落点在**读**那一层动态识别（`readDraftSkillDir` 里的
      //   `normalizeSkillLayout`）——磁盘一个字不动，所以这里不需要任何"先归位"的步骤。
      const dirFiles = await readDraftSkillDir(skillDirOfVersion)
      // ★ 分批第 211 批：不再有"文本兜底"——`skill/` 里没有 SKILL.md 就是**这一轮没交**，
      //   它的回话在消息流里（界面直接读 run 的最后一段文本），不假装成一份 SKILL.md。
      const artifacts = assembleArtifacts(dirFiles)

      // 更新场景带上"当前版本"，界面才能算 A/M/D 与对比（P1 的 diff 也吃这份）
      const draftTarget = draftRun.crystallizeTarget
      let baseline: { name: string; files: Record<string, string> } | null = null
      if (draftTarget?.kind === 'update') {
        const mine = await store.listSkills(workspaceId)
        const current = mine.find((s) => (s.id as string) === draftTarget.skillId)
        if (current) {
          baseline = {
            name: current.name,
            files: { 'SKILL.md': current.body, ...((current.files ?? {}) as Record<string, string>) },
          }
        }
      }

      sendJson(res, 200, {
        status: draftRun.status,
        mode: artifacts.mode,
        /** 分批第 217 批：哪一份是 SKILL.md（界面默认选它、编辑器编辑它）。 */
        skillPath: artifacts.skillPath,
        files: artifacts.files,
        skillMd: artifacts.skillMd,
        validation: artifacts.validation,
        target: draftTarget ?? null,
        baseline,
        materialDir: join(draftDir, 'material'),
        // 「按意见改一版」产出的草稿：带着上一版 run id，界面据此给"对比上一版"
        revisedFrom: draftRun.revisedFrom ?? null,
      })
      return
    }

    // 变更集 diff（P1）：对着"当前已入库的版本"或"上一版草稿"算逐文件差异。
    //
    // 前后端谁算的取舍见 `text-diff.ts` 头注释（只此一份）。这里传 `files` 是**当次
    // 编辑后的内容**——使用者在审阅里改了 SKILL.md，diff 必须反映他改完的样子，而不是
    // 磁盘上的原稿。
    if (req.method === 'POST' && path === '/api/crystallize/diff') {
      const raw = (await readJsonBody(req)) as {
        draftRunId?: unknown
        files?: unknown
        against?: unknown
      }
      const draftRunId = typeof raw?.draftRunId === 'string' ? raw.draftRunId : ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const draftRun = await store.getRun(draftRunId as RunId)
      if (!draftRun || draftRun.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }

      // 草稿这边：优先用客户端传的（含编辑），否则读磁盘
      let draftFiles: Record<string, string> | null = null
      const filesIn = raw?.files
      if (typeof filesIn === 'object' && filesIn !== null) {
        const out: Record<string, string> = {}
        for (const [rel, text] of Object.entries(filesIn as Record<string, unknown>)) {
          if (typeof text === 'string') out[rel] = text
        }
        draftFiles = out
      } else {
        draftFiles = await readDraftSkillDir(join(await draftTaskDir(draftRunId), 'skill'))
        if (draftFiles === null) {
          // ★ D281：兜底也读结果摘要——它本身就是"起草 run 的终稿"
          const text = await finalTextOf(draftRun.id)
          draftFiles = text === null ? {} : { 'SKILL.md': text }
        }
      }

      // 基线这边：`previous` = 上一版草稿；`original` = **这个任务开始时的那一份**；
      // 其余 = 当前已入库版本。
      //
      // ★ 分批第 18 批加 `original`：使用者定稿「skill 差异对比也应该是**原 skill** 变化」。
      //   "上一版"只回答"我这轮反馈改了什么"，而人盯着一个新版本时，真正要判断的是
      //   "这份 skill 相对**原来那一份**变成了什么样"（尤其更新场景：原 skill 是库里那一版）。
      const against =
        raw?.against === 'previous'
          ? 'previous'
          : raw?.against === 'original'
            ? 'original'
            : 'current'
      let baselineFiles: Record<string, string> = {}
      let baselineLabel = ''
      /** 实际用上的是哪一条基线——请求里写 `original` 但取不到时，回给界面的必须是**真的那一条**。 */
      let againstResolved: 'previous' | 'original' | 'current' = against
      if (against === 'original') {
        const taskDir = await draftTaskDir(draftRunId)
        const versions = await readDraftVersions(taskDir)
        const target = draftRun.crystallizeTarget
        // 三个候选，按"这一份到底指什么"排：
        //   ① 更新场景：任务开始时抓的 `material/existing-skill/`（要改的那一份的原文）
        //   ② 新建场景：**第一版**的快照（`history/<第一版 runId>/skill/`）——这份 skill 最初的样子
        //   ③ 都没有（首版还没有历史版本、老数据没迁过）⇒ 退回"当前已入库版本"，并如实改标签
        const firstRecord = versions?.versions[0]
        const candidateDirs: Array<{ dir: string; label: string }> = []
        if (target?.kind === 'update') {
          const name = (await store.listSkills(workspaceId)).find(
            (sk) => (sk.id as string) === target.skillId,
          )?.name
          candidateDirs.push({
            dir: join(taskDir, 'material', 'existing-skill'),
            label: name === undefined ? '原 skill（要改的那一份）' : `原 skill（${name}）`,
          })
        }
        if (firstRecord !== undefined && firstRecord.snapshot !== null) {
          candidateDirs.push({
            dir: draftVersionSkillDir(taskDir, firstRecord),
            label: '原 skill（第一版）',
          })
        }
        for (const candidate of candidateDirs) {
          const files = await readDraftSkillDir(candidate.dir)
          if (files !== null && Object.keys(files).length > 0) {
            baselineFiles = files
            baselineLabel = candidate.label
            break
          }
        }
        // 一个候选都没取到 ⇒ 别假装比过了：退回当前版本那条路，标签与 `against` 都说实话
        if (baselineLabel === '') {
          againstResolved = 'current'
        }
      }
      if (baselineLabel === '' && against === 'previous' && draftRun.revisedFrom !== undefined) {
        // ★ 分批第 16 批：上一版不再住在"它自己那间小屋"里，而是任务目录里的**快照**
        //   （`history/<上一版 runId>/skill/`）。做事顺序：先看版本表；表里还没有（比如自愈迁移
        //   刚写完、或者这一版还在跑）就退回"上一版的 runId 当快照目录"，最后才退回老形状的
        //   独立小屋——三层都是**真实存在**的存放位置，不猜。
        const taskDir = await draftTaskDir(draftRunId)
        const versions = await readDraftVersions(taskDir)
        const prevId = draftRun.revisedFrom as string
        const record = versions?.versions.find((v) => v.runId === prevId)
        const candidates =
          record === undefined
            ? [join(taskDir, `history/${prevId}`, 'skill'), join(draftRoot(workRoot, prevId), 'skill')]
            : [draftVersionSkillDir(taskDir, record)]
        for (const dir of candidates) {
          const files = await readDraftSkillDir(dir)
          if (files !== null) {
            baselineFiles = files
            break
          }
        }
        baselineLabel = '上一版草稿'
      } else if (baselineLabel === '') {
        const t = draftRun.crystallizeTarget
        if (t?.kind === 'update') {
          const current = (await store.listSkills(workspaceId)).find(
            (sk) => (sk.id as string) === t.skillId,
          )
          if (current) {
            baselineFiles = {
              'SKILL.md': current.body,
              ...((current.files ?? {}) as Record<string, string>),
            }
            baselineLabel = `${current.name} 的当前版本`
          }
        } else {
          baselineLabel = '空（新建）'
        }
      }

      const diffs = diffFileSets(baselineFiles, draftFiles)
      sendJson(res, 200, {
        // ⚠️ 回的是**实际用上的**那一条（`againstResolved`），不是请求里写的那一条：
        //    请求 `original` 但三个候选都取不到时会退回当前版本，界面得跟着改口，
        //    否则结论条会写着"对比原 skill"、数字却是另一条基线的（第 8 批"结论与内容分叉"那类毛病）。
        against: againstResolved,
        baselineLabel,
        files: diffs,
        totals: {
          added: diffs.reduce((sum, d) => sum + d.added, 0),
          removed: diffs.reduce((sum, d) => sum + d.removed, 0),
          changed: diffs.filter((d) => d.change !== 'same').length,
        },
      })
      return
    }

    // 素材预览：审阅时能核"这句话是从哪一轮来的"。
    // 所以这里也顺带把目录路径给界面（想自己清理时找得到）。
    if (req.method === 'GET' && path === '/api/crystallize/material') {
      const draftRunId = url.searchParams.get('draftRunId') ?? ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const draftRun = await store.getRun(draftRunId as RunId)
      if (!draftRun || draftRun.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      const materialDir = join(await draftTaskDir(draftRunId), 'material')
      const all = await listMaterialFiles(materialDir)
      // 单个文件封顶：一轮对话的消息可能很长，整包塞给浏览器没有意义
      const PER_FILE_CAP = 100 * 1024
      sendJson(res, 200, {
        dir: materialDir,
        items: all.map((f) => {
          const bytes = Buffer.byteLength(f.text, 'utf8')
          // ★ 分批第 205 批：**能不能删由服务端说**（`isRemovableMaterialPath` 一处定义）。
          //   界面拿它决定显示不显示删除钮——不再自己按"是不是 appended/"去猜（上传的文件
          //   现在落在 `material/` 根上，按目录名猜会让它变成"看得见删不掉"）。
          const removable = isRemovableMaterialPath(f.relPath)
          return bytes > PER_FILE_CAP
            ? { relPath: f.relPath, bytes, truncated: true, removable, text: f.text.slice(0, PER_FILE_CAP) }
            : { relPath: f.relPath, bytes, truncated: false, removable, text: f.text }
        }),
      })
      return
    }
    /**
     * ── 上传文件到**工作目录**（分批第 203 批）────────────────────────────────
     *
     * 两个入口、一份实现（`workdir-upload.ts` 的口径）：沉淀页落在 **`material/` 根**
     * （那是"它读的依据"，顺带在素材索引里登记一行），聊天页落在 `uploads/`。
     *
     * 为什么落点由**服务端**写死而不是客户端传：客户端一旦能指定目录，就得为"能不能写进
     * `skill/`、能不能写进 `.agentdeck/`"再写一套判据——而那正是本仓库最容易长出第二份规则的地方。
     * 这里两条路由各给一个固定子目录，检查只有"是不是起草 run / 能不能改"这几条。
     */
    const uploadMatch = /^\/api\/crystallize\/drafts\/([^/]+)\/upload$/.exec(path)
    if (req.method === 'POST' && uploadMatch) {
      const draftRunId = decodeURIComponent(uploadMatch[1]!)
      const draftRun = await store.getRun(draftRunId as RunId)
      if (!draftRun || draftRun.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      if (draftRun.subject.type !== 'skill-draft') {
        sendJson(res, 400, { error: '这条 run 不是起草 run，没有可上传的材料', code: 'not_a_draft' })
        return
      }
      // ★ 分批第 239 批：入库后照样可以加材料（见 `startContinueRun` 那条注释）。
      if (draftRun.status !== 'completed') {
        sendJson(res, 409, {
          error: '起草还没跑完，先别加材料（这一版读到的素材已经定了；跑完再加）',
          code: 'draft_not_completed',
        })
        return
      }
      const raw = (await readJsonBody(req)) as { files?: unknown }
      const files = Array.isArray(raw?.files)
        ? raw.files
            .map((f) => f as { name?: unknown; base64?: unknown })
            .filter((f) => typeof f?.base64 === 'string')
            .map((f) => ({
              name: typeof f.name === 'string' ? f.name : 'file',
              base64: f.base64 as string,
            }))
        : []
      /**
       * ★ 分批第 205 批（使用者定）：上传的文件落在 **`material/` 根上**，不再套一层
       * `appended/`。理由是他的浏览习惯：那一栏的树的顶层就是 `material/`，他要在那儿
       * 一眼看到自己传的文件，而不是点开一层才看到。
       * 索引登记照旧（`noteUploadedInIndex`），只是 relPath 变成 `x.md`。
       */
      const taskDir = await draftTaskDir(draftRunId)
      const materialDir = join(taskDir, 'material')
      /**
       * ★ 分批第 206 批（使用者定）：**与聊天页完全一致**——上传的文件落
       * `<工作目录>/uploads/`，不落 `material/`（也不再落 `material/appended/`）。
       *
       * 两页从此只有一条规则：拖进来的文件都在 `uploads/`。代价是它不再是"素材"（不在
       * `material/` 里），所以索引页要**指一句**，否则起草者翻不到（见下面的登记）。
       */
      const res2 = await writeWorkDirUpload(taskDir, 'uploads', files)
      if (!res2.ok) {
        sendJson(res, 400, { error: res2.error, code: res2.code })
        return
      }
      // 素材索引登记一行（起草者读的第一个文件；二进制要标一句"用工具读"）。
      // ⚠️ 这些文件在 `material/` **之外**（`../uploads/`），索引里要说清路径，否则起草者
      //    按索引去 `material/` 里找会找不到。
      await noteUploadedInIndex(materialDir, res2.files)
      info(`上传材料（草稿 ${draftRunId.slice(-8)}）：${res2.files.length} 个文件 ${res2.bytes} 字节`)
      sendJson(res, 200, { dir: 'uploads', files: res2.files, bytes: res2.bytes })
      return
    }

    /**
     * ── 材料的**目录树**与单文件（分批第 198 批）──────────────────────────────
     *
     * 使用者："中栏 发送框上面不是呈现的类似聊天页工作目录，而是素材罗列"——他要比方那一栏
     * （`WorkDirTree`：按层展开、点开看文件），而不是一条扁平的清单。所以材料目录也走
     * **同一个** `listWorkDir` / `sendWorkDirListing` / `sendWorkFile`（响应形状与错误口径
     * 与任务/聊天那两条完全一致），界面那边就能原样复用同一个组件。
     *
     * 路径式（`/api/crystallize/material/<draftRunId>/files`）而不是查询式：`WorkDirTree`
     * 拼的是 `${base}/files`，把 draftRunId 放进 base 才不用改组件。
     *
     * ⚠️ 目录是 `material/`，不是整个任务目录：`skill/` 是"产出了什么"，它在右栏的编辑器里
     *    （两处各画一份，就会有两个"这一版写成了什么"）。
     */
    const materialFilesMatch = /^\/api\/crystallize\/drafts\/([^/]+)\/(files|file)$/.exec(path)
    if (req.method === 'GET' && materialFilesMatch) {
      const draftRunId = decodeURIComponent(materialFilesMatch[1]!)
      const sub = materialFilesMatch[2]
      const draftRun = await store.getRun(draftRunId as RunId)
      if (!draftRun || draftRun.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      /**
       * ★ 分批第 199 批：**整条草稿的工作目录**（`material/` + `skill/` + 平台自己的
       * `.agentdeck/`），不再是只给 `material/`。
       *
       * 使用者："就是叫「工作目录的文件」，就是整个挂上去，包括 material 和 skill"。
       * 说清楚了就照做：聊天页那一栏挂的是"这一轮干活的目录"，沉淀页对应的是**起草这一轮的
       * 工作目录**——只挂 `material/` 等于把"产出了什么"藏起来（它现在只在右栏的编辑器里）。
       * 两处同时可见不冲突：右栏是"打开来改/对比"，这里是"目录里有什么"。
       */
      const dir = await draftTaskDir(draftRunId)
      // 平台自己的状态目录（`.agentdeck/` 里的 rounds 与上下文副本）照聊天页那套弱化显示
      const managed = managedPathsFor({ skills: { kind: 'none', reason: 'draft' } })
      if (sub === 'files') {
        await sendWorkDirListing(res, dir, url.searchParams.get('dir') ?? '', managed)
        return
      }
      await sendWorkFile(res, req, dir, url.searchParams.get('path') ?? '')
      return
    }
    if (req.method === 'GET' && path === '/api/crystallize/sources') {
      sendJson(res, 200, { items: await listCrystallizeSources(store, workspaceId) })
      return
    }
    /**
     * ★ 分批第 130 批（§12.14 / U3d 第二半）：**追加材料**——把使用者给的一段文本落进
     * `material/appended/`，并登记进索引页 `00-README.md`。
     *
     * 为什么要有写接口：在这之前输入条里的「追加材料：…」只能如实说"没有写接口"（§12.41
     * 的不放假接口原则）。素材是起草者唯一的依据，"随时可补材料"是这个页面最基本的动作之一。
     *
     * 校验为什么是这几条（每一条都对应一次会**静默**出错的情形）：
     *   · 必须是**起草 run**（`not_a_draft`）：拿普通 run 的 id 进来，素材会写进一个没有
     *     起草者的目录，之后没人读、也没人删；
     *   · 必须**跑完**（`draft_not_completed`）：起草者开工时读的素材已经定了，跑着的时候
     *     追加，只会让"它读到的"和"磁盘上的"不是一份（与 `save-draft` 同一条纪律）；
     *   · ~~已入库不给追加~~（**分批第 239 批撤掉**）：使用者定"确认入库后不删除，依然
     *     可以继续反馈修改、并可以持续入库"，所以入库不再是这条起草的终点；
     *   · 空文本（`material_empty`）、超大（`material_too_large`，上限 100 KiB，与界面
     *     单个文件的读取封顶一致）：这两类都是"写进去也读不出来"，不如当场拒绝；
     *   · 名字不合法 ⇒ **不报错**，退回自动命名（`appended-N.md`）——名字是糖，不是契约。
     *
     * 落点见 `crystallize-material.ts` 的 `appendMaterial` 注释（文件 / 索引页 / 下一版天然带上）。
     */
    if (req.method === 'POST' && path === '/api/crystallize/material') {
      const raw = (await readJsonBody(req)) as { draftRunId?: unknown; name?: unknown; text?: unknown }
      const draftRunId = typeof raw?.draftRunId === 'string' ? raw.draftRunId : ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const text = typeof raw?.text === 'string' ? raw.text : ''
      const name = typeof raw?.name === 'string' ? raw.name : ''
      const draft = await store.getRun(draftRunId as RunId)
      if (!draft || draft.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      if (draft.subject.type !== 'skill-draft') {
        sendJson(res, 400, {
          error: `这条 run 不是起草 run（subject 是 ${draft.subject.type}），没有可追加的素材`,
          code: 'not_a_draft',
        })
        return
      }
      // ★ 分批第 239 批：入库后照样可以追加材料（"确认入库后还能继续改"的另一半，
      //   见 `startContinueRun` 那条注释）。
      if (draft.status !== 'completed') {
        sendJson(res, 409, {
          error: '起草还没跑完，先别追加材料（这一版读到的素材已经定了；跑完再追加）',
          code: 'draft_not_completed',
        })
        return
      }
      if (text.trim() === '') {
        sendJson(res, 400, { error: '追加的材料是空的', code: 'material_empty' })
        return
      }
      const bytes = Buffer.byteLength(text, 'utf8')
      const MATERIAL_MAX_BYTES = 100 * 1024
      if (bytes > MATERIAL_MAX_BYTES) {
        sendJson(res, 400, {
          error: `这份材料太大（${bytes} 字节，上限 ${MATERIAL_MAX_BYTES}）——请拆成几份追加`,
          code: 'material_too_large',
        })
        return
      }
      const materialDir = join(await draftTaskDir(draftRunId), 'material')
      const appended = await appendMaterial(materialDir, { name, text })
      info(`追加材料（草稿 ${draftRunId.slice(-8)}）：${appended.relPath}（${appended.bytes} 字节）`)
      sendJson(res, 200, appended)
      return
    }
    /**
     * ★ 分批第 147 批（§12.14）：**删掉一条材料**——只许删 `appended/` 下的（使用者给的）。
     *
     * 为什么校验与「追加材料」几乎一样（草稿 run / 跑完 / 没入库）：
     *   · 起草者开工时读的素材已经定了——跑着的时候删，只会让"它读到的"和磁盘上不是一份；
     *   · 已入库的那一版，材料是"这份技能依据什么生成"的证据（§12.14），再删就是篡改来源。
     * 这与追加是同一条纪律，所以两边用同一组错误码，界面上也对应得起来。
     *
     * 只删 `appended/`（`material_not_removable`）：轨迹/判决/索引页/`meta.json` 是平台从
     * 来源 run 机械切出来的证据，删了它们起草者读到的依据就和来源对不上；要换来源请重新起
     * 一条草稿。理由写在 `crystallize-material.ts` 的 `removeMaterial` 注释里。
     */
    if (req.method === 'DELETE' && path === '/api/crystallize/material') {
      const draftRunId = url.searchParams.get('draftRunId') ?? ''
      const relPath = url.searchParams.get('relPath') ?? ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      if (relPath.trim() === '') {
        sendJson(res, 400, { error: '需要 relPath（要删的是哪一份材料）', code: 'rel_path_required' })
        return
      }
      const draft = await store.getRun(draftRunId as RunId)
      if (!draft || draft.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      if (draft.subject.type !== 'skill-draft') {
        sendJson(res, 400, {
          error: `这条 run 不是起草 run（subject 是 ${draft.subject.type}），没有可删的素材`,
          code: 'not_a_draft',
        })
        return
      }
      // ★ 分批第 239 批：入库后照样可以删材料（同上）。
      if (draft.status !== 'completed') {
        sendJson(res, 409, {
          error: '起草还没跑完，先别删材料（这一版读到的素材已经定了；跑完再删）',
          code: 'draft_not_completed',
        })
        return
      }
      const materialDir = join(await draftTaskDir(draftRunId), 'material')
      const removed = await removeMaterial(materialDir, relPath)
      if (!removed.ok) {
        const status = removed.code === 'material_not_found' ? 404 : 400
        sendJson(res, status, {
          error:
            removed.code === 'material_not_found'
              ? `没有这份材料：${removed.relPath}`
              : `只有使用者给的素材（appended/ 下）能删；${removed.relPath} 是平台从来源 run 切出来的证据` +
                '——要换来源请重新起一条草稿',
          code: removed.code,
        })
        return
      }
      info(
        `删除材料（草稿 ${draftRunId.slice(-8)}）：${removed.relPath}，还剩 ${removed.remaining} 份`,
      )
      sendJson(res, 200, removed)
      return
    }
    // ★ 分批第 201 批：**「从 GitHub 仓库拉材料」整条删掉**（使用者："直接删掉这个功能"）。
    //   删掉的是 `POST /api/crystallize/material/repo` 这条路由 + `crystallize-repo.ts`
    //   整个模块（含它的主机白名单 / 体量封顶 / 递归跳过规则）+ 它那一组判据。
    //   一句话原因：它是"把外部仓库的文本倒进素材"的一条侧门，而这个页面要的是"对话 +
    //   工作目录"——材料从来源 run 切、从输入条追加、从本地拖进来，已经够了。

    /**
     * 放弃一条起草（沉淀任务）。
     *
     * ★ 三轮：起草 run 完成 ≠ 沉淀完成——没入库的草稿会一直躺在左栏（"很多沉淀任务
     * 标注已完成、实际没完成"），而旧版的「放弃」只重置了界面状态，草稿仍在库里。
     * 这里给它一个真实的出口：还在跑就先停，然后打 `discarded: true`，两个列表
     * （沉淀列表、恢复进行中的起草）都不再理它。
     *
     * 已入库的（`crystallized: true`）不给放弃——那是已经发生的事实，应该去技能页删。
     */
    if (req.method === 'POST' && path === '/api/crystallize/discard') {
      const body = (await readJsonBody(req)) as { draftRunId?: unknown }
      const draftRunId = typeof body.draftRunId === 'string' ? body.draftRunId : ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const draftRun = await store.getRun(draftRunId as RunId)
      if (
        !draftRun ||
        draftRun.workspaceId !== workspaceId ||
        draftRun.subject.type !== 'skill-draft'
      ) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      if (draftRun.crystallized === true) {
        sendJson(res, 409, { error: '这条已经入库，不能放弃', code: 'already_crystallized' })
        return
      }
      // ══════════════════════════════════════════════════════════════════
      // ★ 分批第 17 批：放弃的是**整个任务**（它的每一版），不是被点的那一版
      // ══════════════════════════════════════════════════════════════════
      //
      // 列表已经是"一行一个任务"（同一来源 + 同一目标的一条链）⇒ 只在被点的那一版上打
      // `discarded` 会留下**半死不活的链**：列表按"最新那一版"判可见性 ⇒ 行是没了，
      // 但中间几版还活着、还挂在磁盘上，将来任何按链取数据的地方都会再次碰到它们。
      // 而"放弃一个任务"在语义上本来就该是整个任务（使用者点的是那一行，不是那一版）。
      const taskDirForDiscard = await draftTaskDir(draftRunId)
      const versionsForDiscard = await readDraftVersions(taskDirForDiscard)
      const chainIds =
        versionsForDiscard === null
          ? [draftRunId]
          : versionsForDiscard.versions.map((v) => v.runId)
      for (const id of chainIds) {
        const run = id === draftRunId ? draftRun : await store.getRun(id as RunId)
        if (run === null || run === undefined) continue
        // 还在跑就先停掉（否则它跑完又会出现在列表里）
        if (!isTerminalRunStatus(run.status)) {
          await executor.cancel(id as RunId).catch(() => {})
        }
        await store.insertRun({ ...run, discarded: true })
      }
      sendJson(res, 200, { ok: true, discarded: chainIds.length })
      return
    }
    if (req.method === 'GET' && path === '/api/crystallize/targets') {
      const url2 = new URL(req.url ?? '/', 'http://localhost')
      const runId = url2.searchParams.get('runId') ?? ''
      if (runId === '') {
        sendJson(res, 400, { error: '需要 runId', code: 'run_id_required' })
        return
      }
      const run = await store.getRun(runId as RunId)
      if (!run || run.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `run 不存在（${runId}）`, code: 'run_not_found' })
        return
      }
      sendJson(res, 200, await crystallizeTargets(store, run))
      return
    }

    if (req.method === 'POST' && path === '/api/crystallize/draft') {
      const raw = (await readJsonBody(req)) as {
        runId?: unknown
        target?: unknown
        userFeedback?: unknown
        /** ★ 分批第 133 批：`'blank'` = **没有来源 run**（「从空白/材料起」）。 */
        startFrom?: unknown
        /** ★ 分批第 133 批：空白起时使用者一开始就给的材料（`[{ name?, text }]`，可以零份）。 */
        materials?: unknown
        /** ★ 分批第 172 批：起草时注入哪些技能（技能**不预置在仓库里**，由使用者自己装）。 */
        skillIds?: unknown
      }
      /**
       * ★ 分批第 133 批（U3d 第三半）：「从空白/材料起」= **无源 run 的草稿**。
       *
       * 为什么需要它：不是每次沉淀都有一条跑过的 run 可以当素材——"把我知道的做法写成
       * 一个技能"这种事本来就没跑过（demo 里那条 `researcher` 就是"空白起 · 只有我追加的材料"）。
       * 以前唯一的路是随便找一条 run 硬凑素材，那等于给起草者塞一堆无关证据。
       *
       * 边界（这一批刻意收窄的地方）：
       *   · **只能新建**：更新/优化都要有一条已有的东西当"上一版"，空白起没有；
       *   · **材料可以零份**：最常见的用法就是"什么都没有，先按作用描述写一版"——
       *     这与 `empty_material` 不冲突（那条防的是"任务/对话根本没内容"）；
       *   · 落点与「追加材料」同一档（`material/appended/`）：一开始给的、后来追加的，
       *     是同一类东西，界面上也该聚在一起；后续「按意见改一版」天然带着它们。
       */
      const startFromBlank = raw?.startFrom === 'blank'
      const runId = typeof raw?.runId === 'string' ? raw.runId : ''
      if (startFromBlank) {
        if (runId !== '') {
          sendJson(res, 400, {
            error: '「从空白/材料起」与 runId 只能二选一（有来源 run 就不用走空白起）',
            code: 'blank_with_run',
          })
          return
        }
      } else if (runId === '') {
        sendJson(res, 400, { error: '需要 runId（或 startFrom:"blank"）', code: 'run_id_required' })
        return
      }
      let sourceRun: Run | null = null
      if (!startFromBlank) {
        const requestedRun = await store.getRun(runId as RunId)
        if (!requestedRun || requestedRun.workspaceId !== workspaceId) {
          sendJson(res, 404, { error: `run 不存在（${runId}）`, code: 'run_not_found' })
          return
        }
        // 传进来的可能是起草 run 自己（草稿列表点进来）——归一成源 run，
        // 绝不拿草稿的产出当素材（见 crystallize.ts 的 resolveSourceRun）。
        sourceRun = await resolveSourceRun(store, requestedRun)
      }
      // 目标：新建 skill（可带作用描述）/ 更新本次加载的 skill。
      let target: { kind: 'new'; purpose: string } | { kind: 'update'; skillId: string }
      const t = raw?.target as Record<string, unknown> | undefined
      if (startFromBlank) {
        /**
         * ★ 分批第 165 批（§12.58）：空白起现在也支持**更新一份已有技能**。
         *
         * 为什么原来只许新建：那句话是"更新/优化都要有一条已有的东西当上一版，而空白起没有"。
         * 但这对 update 并不成立——"上一版"是**技能库里的那条技能**（`existing-skill/`），
         * 跟有没有来源 run 无关；空白起恰恰是"我手上没有一次跑过的记录，但我知道要改哪个技能"
         * 的用法。
         *
         * ★ 分批第 191 批：原来的第三种目标 `{kind:'agent'}`（优化智能体指令）整条下线，
         * 两种入口（空白起 / 有来源）都不再接受它。
         */
        if (t?.kind === 'new') {
          target = { kind: 'new', purpose: typeof t['purpose'] === 'string' ? t['purpose'].trim() : '' }
        } else if (t?.kind === 'update') {
          const skillId = typeof t['skillId'] === 'string' ? t['skillId'] : ''
          if (skillId === '') {
            sendJson(res, 400, { error: '更新需要 skillId', code: 'skill_id_required' })
            return
          }
          target = { kind: 'update', skillId }
        } else if (t?.kind === 'agent') {
          sendJson(res, 400, { error: AGENT_TARGET_REMOVED_MESSAGE, code: 'agent_target_removed' })
          return
        } else {
          sendJson(res, 400, {
            error: '需要 target（{kind:"new"} / {kind:"update"}）',
            code: 'target_required',
          })
          return
        }
      } else if (t?.kind === 'new') {
        // 作用描述**可选**（2026-10-19 四轮定稿）：留空则由内置技能从素材推断，
        // 审阅时把推断出的 description 摆最上面让人否定。必填的时候每次新建都要
        // 先想一句话，而多数人其实想不清——那反而让 description 变成走过场。
        const purpose = typeof t['purpose'] === 'string' ? t['purpose'].trim() : ''
        target = { kind: 'new', purpose }
      } else if (t?.kind === 'update') {
        const skillId = typeof t['skillId'] === 'string' ? t['skillId'] : ''
        if (skillId === '') {
          sendJson(res, 400, { error: '更新需要 skillId', code: 'skill_id_required' })
          return
        }
        target = { kind: 'update', skillId }
      } else if (t?.kind === 'agent') {
        /**
         * ★ 分批第 191 批（使用者："去掉起草智能体指令的功能，只需要起草新建或者更新现有 skill"）：
         * **沉淀不再产出智能体指令**。这条路整条下线；这里挡在门口，并说清现在能做什么、
         * 以及"要改指令去哪儿"（智能体页直接改）。
         */
        sendJson(res, 400, { error: AGENT_TARGET_REMOVED_MESSAGE, code: 'agent_target_removed' })
        return
      } else {
        sendJson(res, 400, {
          error: '需要 target（{kind:"new"} / {kind:"update"}）',
          code: 'target_required',
        })
        return
      }

      // ── 素材落盘（2026-10-19 四轮：不再把一个巨型文本塞进第一句话）──
      //
      // 顺序很重要：**先落盘再起 run**。素材目录在起草 run 的工作目录里，agent 一启动
      // 就能读；而且落盘失败时我们还没起 run，不会留下一条"素材是空的"的草稿。
      const userFeedback = typeof raw?.userFeedback === 'string' ? raw.userFeedback : undefined
      let collected: { pieces: MaterialPiece[]; stats: MaterialStats }
      if (startFromBlank) {
        // 空白起的材料由使用者一开始给（可以零份）。逐份校验，与 `POST /api/crystallize/material`
        // 同一条上限（100 KiB）——两处写的是同一类东西，不该有两种规矩。
        const list = Array.isArray(raw?.materials) ? raw.materials : []
        const inputs: Array<{ name?: string; text: string }> = []
        for (const entry of list) {
          const m = entry as Record<string, unknown> | null
          const text = typeof m?.['text'] === 'string' ? m['text'] : ''
          if (text.trim() === '') continue
          const bytes = Buffer.byteLength(text, 'utf8')
          if (bytes > 100 * 1024) {
            sendJson(res, 400, {
              error: `这份材料太大（${bytes} 字节，上限 ${100 * 1024}）——请拆成几份`,
              code: 'material_too_large',
            })
            return
          }
          inputs.push({ name: typeof m?.['name'] === 'string' ? (m['name'] as string) : '', text })
        }
        collected = collectBlankMaterial(inputs)
      } else {
        collected = await collectMaterial(store, sourceRun as Run, userFeedback)
        if (isMaterialEmpty(collected)) {
          sendJson(res, 400, { error: '这个 run 没有可沉淀的内容（消息为空）', code: 'empty_material' })
          return
        }
      }

      // ── 参考文件：把来源工作目录里的文件并进素材 ──
      //
      // ★ 2026-11（使用者："对话里让智能体参考某个文件，沉淀时没把目录下的文件
      //   拷过来，沉淀不出合适的内容"）：素材里只有转写，而转写里的工具输出是截断的、
      //   且只有 agent 实际读过的那一段——"参考这份文件"里的**原文件**不在素材里。
      //   这里把来源工作目录里的文本文件拷进 `material/from-workdir/`（上限与
      //   排除规则见 `collectSourceWorkdirFiles` 的注释）。空白起没有来源目录，跳过。
      //
      // ⚠️ 素材判空（上面）在**拷贝之前**：转写为空就是没有可沉淀的内容，文件再多
      //   也不能把"没跑过的东西"变成素材——起草者需要的上下文来自对话/任务本身。
      if (!startFromBlank && sourceRun !== null && sourceRun.workDir !== null) {
        const sourceAgent = await store.getAgentById(sourceRun.agentId as never)
        const wd = await collectSourceWorkdirFiles(sourceRun.workDir, await managedPathsOf(sourceAgent))
        if (wd.pieces.length > 0) {
          collected = { pieces: [...collected.pieces, ...wd.pieces], stats: collected.stats }
        }
        if (wd.skipped.length > 0) {
          // 没拷进来的要**如实说**，不能静默少一块（起草者得知道"参考文件不全"）
          collected.pieces.push({
            relPath: 'from-workdir/00-SKIPPED.md',
            text: `# 未拷贝的文件\n\n${wd.skipped
              .map((s) => `- \`${s.relPath}\` — ${s.reason}`)
              .join('\n')}\n`,
          })
        }
      }

      // ── 现有 skill 列表 + 更新基线 ──
      //
      // ★ 分批第 133 批：空白起**没有来源 run**，也就没有"这次跑过什么"可算 ⇒ `targets` 为 null。
      //   它同时意味着：任务门槛（task_gate）不适用（没有任务）、现有技能清单为空
      //   （空白起本来就不判重，见索引页里那句"空白起"）。
      const targets = startFromBlank ? null : await crystallizeTargets(store, sourceRun as Run)
      /*
       * ⚠️ 2026-11（D125）：这里原来是任务场景的沉淀门槛（设计 §4.3）——"有用户反馈
       *   或者审核过才可沉淀"。两半都没了：审核 run 退场（`reviewed` 再无判据），
       *   而"用户反馈"从来就没有记录机制（`hasUserFeedback` 恒 false，字段位是留给
       *   将来的）。
       *
       *   门槛撤掉的代价与理由：**该不该沉淀现在由人判断**——他在看板上挑哪条任务去
       *   沉淀。平台再替他判一次，只会把"我觉得这条可以"变成一个没人能回答的问题
       *   （判据不存在，于是要么恒拒、要么恒放）。
       */
      // ★ 分批第 165 批：空白起没有 `targets`，但"现有技能清单"（判重 / 更新场景的上下文）
      //   可以照样从库里取——索引页里那一行不该因为起点不同就变成"没有已加载的技能"。
      const existingSkills =
        targets !== null
          ? targets.loadedSkills.map((s) => ({
              name: s.name,
              description: s.description,
            }))
          : (await store.listSkills(workspaceId)).map((s) => ({
              name: s.name,
              description: s.description,
            }))
      // 更新基线：把现有技能**整份**（正文 + 支持文件）摆进素材，agent 才能"修订"
      // 而不是重写。只给正文的话，它会把 references/ 里的东西当不存在。
      let updateSnapshot: ExistingSkillSnapshot | null = null
      // ★ 分批第 191 批：`agentSnapshot`（"优化智能体指令"的上一版）随功能一起删掉了。

      if (target.kind === 'update') {
        const mine = await store.listSkills(workspaceId)
        const skill = mine.find((s) => (s.id as string) === target.skillId)
        if (!skill) {
          sendJson(res, 404, { error: `skill 不存在（${target.skillId}）`, code: 'skill_not_found' })
          return
        }
        updateSnapshot = {
          name: skill.name,
          description: skill.description,
          body: skill.body,
          files: (skill.files ?? {}) as Record<string, string>,
        }
      }

      const draftRunId = ulid() as RunId
      const draftDir = await draftTaskDir(draftRunId)
      try {
        await writeMaterial(join(draftDir, 'material'), collected, {
          scope: targets === null ? 'blank' : targets.scope,
          sourceLabel: sourceRun === null ? '' : await sourceLabelOf(store, sourceRun),
          target:
            updateSnapshot === null
              ? { kind: 'new', purpose: target.kind === 'new' ? target.purpose : '' }
              : { kind: 'update', skill: updateSnapshot },
          existingSkills,
        })
      } catch (err) {
        sendJson(res, 500, {
          error: `素材落盘失败：${err instanceof Error ? err.message : String(err)}`,
          code: 'material_write_failed',
        })
        return
      }

      /*
       * ★ D257：**技能写法资料**（`material/skill/`：格式 + 入库体检项）并排落进素材目录。
       *
       * 与编排/智能体同一张图纸（D255/D256）：写法不进提示词、而是每次覆盖写进工作目录。
       * 放这里而不是 onboarding：起草 run 是**一次性**的，资料跟着它走最新版即可。
       * 失败只告警——素材才是这一轮的依据（资料缺了最多写得糙一点，不挡起草）。
       */
      {
        const ok = await seedDrafterMaterial({ workDir: draftDir }).catch(() => false)
        if (!ok) warn('技能写法资料没有落盘（material/skill）——这一轮照技能自身写')
      }

      // ── 起起草 run（复用执行管道：第一句话投递、日志、收口现成）──
      // ★ 起草者 = **平台内置的那条**（2026-10 定稿 §9），不再借来源 run 的执行者：
      //   从前借它的后果是"起草质量取决于你从哪条 run 发起沉淀"——同一个人同一件事，
      //   从聊天发起与从任务发起，写出来的 skill 结构可能不一样。
      //   找不到（理论上不该发生：启动时对过账）就地补一条并使用默认指令，**不是** 500
      //   ——它是平台自己的东西，自愈比拦下使用者更对。
      //   判据是 **`builtin` + `role: drafter`**（第 70 批）：只按标记挑会挑到审核者，
      //   于是起草 run 拿到的身份是审核者的指令（"你只审 skill"），产出结构就跑了。
      let drafter = await platformMemberOf(store, workspaceId, 'drafter')
      if (!drafter) {
        await ensureBuiltinDrafter(store, workspaceId)
        drafter = await platformMemberOf(store, workspaceId, 'drafter')
      }
      const drafterAgent = (drafter ?? {
        id: ulid() as Agent['id'],
        name: DRAFTER_NAME,
        // ★ 2026-11（D111）：兜底对象没有 builtin ⇒ 组装 = 原样；找到起草者时按内置拼守则
        instructions: DRAFTER_INSTRUCTIONS_BODY,
      }) as Agent
      /*
       * ⚠️ 这里原来是"起草 run 的技能集合 = 起草者挂的库技能"（分批第 207 批），
       *   D288 起改成"它自己的独有技能"——见下面那段。
       * ★ D288（使用者："突然想把 distilly 和 skill-creator 复制到『技能生成者』的
       *   内置技能……不作为安装来使用，这样就存在卸载等问题"）：起草注入的技能就是
       *   **技能生成者的独有技能**（`agents/<目录>/skills/`）——不再走"库技能 + 平台挂载"
       *   那条路。于是这里没有 mount、没有 `Agent.skillIds`、也没有"至少装一份"这道门禁
       *   （D279 已撤）。
       */
      const draftSkills = await injectedSkillsOf(workspaceId, draftDir)
      // ★ D279/D288：没有任何技能也照样起草——prompt 会改成"按 `material/skill/` 的规范写"
      //   （`buildDraftPrompt` 按 skillNames 是否为空分两种话）。
      /**
       * 任务块（③）要在**技能解析之后**才组装：里面点名"照哪份技能写"（分批第 210 批），
       * 点的是这一轮真的会注入到工作目录里的那几份，不是写死的 name。
       */
      const draftPrompt = buildDraftPrompt({
        materialDir: 'material',
        outputDir: 'skill',
        skillNames: draftSkills.map((sk) => sk.ref.name),
      })
      /**
       * 记录（**不是输入**）：这一版照着哪条技能写的。下一轮仍然按**挂载**取，
       * 这份文件只用于追溯（"这条草稿当时用的是哪条技能"）。
       */
      await writeFile(
        join(draftDir, 'material', 'injected-skills.json'),
        `${JSON.stringify({ skillIds: draftSkills.map((sk) => sk.ref.id) }, null, 2)}\n`,
        'utf8',
      ).catch(() => {})

      /**
       * ⚠️ 旧的请求字段 `skillIds` **不再被读取**（这一批起技能集合来自起草者的挂载）。
       * 老前端/缓存 bundle 还会带它——**静默忽略**（不是"按它注入"），并在 run 日志里
       * 留一句，免得"我传了却没用"变成一个查不出来的谜。
       */
      if (Array.isArray(raw?.skillIds) && (raw.skillIds as unknown[]).length > 0) {
        warn(
          '起草请求里带了旧的 skillIds 字段：已忽略（技能集合现在来自起草者这条智能体的挂载）',
        )
      }

      const outcome = await executor.submit({
        runId: draftRunId,
        kind: 'execute',
        agentRef: {
          id: drafterAgent.id,
          name: drafterAgent.name,
          // ★ 2026-11（D111）：快照组装后指令
          instructions: effectiveInstructions(drafterAgent),
        },
        /**
         * ★ 分批第 210 批（使用者定："怎么还在用 writing-skill，不是应该用安装的 distilly 吗"）：
         * 这一轮注入的 = **起草者挂着的那几份技能**，一份不多一份不少。
         *
         * ⚠️ 这里从前是 `skills: []`：技能集合已经改成"读起草者的挂载"（第 207 批），
         * 解析出来的 `draftSkills` 却只用来**过门禁**和写 `injected-skills.json`，**没送进 run**
         * ——于是起草者根本拿不到 distilly，平台只好在 prompt 里内联一份 `writing-skills`
         * 充当写法权威。两处写法权威就是这么来的：一处（技能）没送到，另一处（prompt）补上。
         * 现在只剩一条通道：挂什么注入什么，prompt 只点名。
         *
         * 注入只对"有技能通道的 runtime"生效（描述表的 `skills` 能力），执行器会在日志里
         * 说清"这个 runtime 没有技能发现机制"——那份日志就是"这一轮没拿到写法"的答案。
         */
        skills: draftSkills,
        // ★ 唯一 subject：`skill-draft` 不在闭环里（报告摄取不认它），
        //   也不会被"同 subject 并发"拦（每起草一次一个新 id）。
        //   `sourceRunId` = 它从哪条 run 发起（对话 = 那一轮 run，任务 =
        //   任务执行 run）——"恢复进行中的起草"按它找回这条草稿（§4.1.1）。
        // ⚠️ 空白起**不带** `sourceRunId`（字段缺席，不是空串）：列表/`resolveSourceRun`
        //    都按"缺字段"判，编一个空串会让"来源 run 是空的"看起来像"跑过一条没内容的 run"。
        subject: {
          type: 'skill-draft',
          id: draftRunId,
          ...(startFromBlank ? {} : { sourceRunId: runId }),
        },
        prompt: draftPrompt,
        limits: { maxTurns: null, timeoutMs: null },
        // 起草 run **绝不自动审**（评审在人——审阅界面是它唯一的大门）。
        /*
         * ⚠️ 2026-11（D125）：这里原来是 `reviewerAgentId: null`（"这一次明确不自动审"，
         *   协议三态里那一个）。审核 run 退场 ⇒ 没有任何自动审核会被派生，这条声明不再需要。
         */
        // 沉淀目标随 run 落库：恢复进行中的起草时按它还原（§4.1.1）。
        // ⚠️ purpose 不落库——它只影响起草 prompt，提交时用不到。
        crystallizeTarget:
          target.kind === 'new' ? { kind: 'new' } : { kind: 'update', skillId: target.skillId },
        // 工作目录 = 草稿小屋（2026-10-19 四轮）：`material/` 是素材（平台写）、
        // `skill/` 是产出（agent 写）。素材必须在工作目录里——claude 的
        // PreToolUse 隔离 hook 会 deny 越界路径，放别处 agent 读不到。
        // 不碰源 run 的目录（草稿不进任何工作目录，设计 §5）。
        workDir: draftDir,
      })
      if (outcome.kind === 'rejected') {
        sendJson(res, 503, { error: `起草 run 未受理：${outcome.reason}`, code: 'draft_rejected' })
        return
      }
      sendJson(res, 202, { draftRunId, materialStats: collected.stats })
      return
    }

    // 按意见再起草一版（P1）。
    //
    // 设计要点（2026-10-19 定稿：审阅页写一句意见 → 用同一份素材再起草一轮，新旧并列对比）：
    //   · **不重跑素材收集**：新 run 的 `material/` = 上一版的素材目录（直接复制），
    //     所以"同一份证据"对两版都成立，diff 才有意义；
    //   · 上一版的产出原样放进 `material/previous-draft/`——让起草者知道"上一版长什么样、
    //     要改哪里"，而不是从零再来一遍；
    //   · 使用者的意见单独成 `material/feedback.md`，优先级最高；
    //   · 新 run 记 `revisedFrom`（对比上一版靠它找回产出）。
    if (req.method === 'POST' && path === '/api/crystallize/revise') {
      const raw = (await readJsonBody(req)) as { draftRunId?: unknown; feedback?: unknown }
      const draftRunId = typeof raw?.draftRunId === 'string' ? raw.draftRunId : ''
      const feedback = typeof raw?.feedback === 'string' ? raw.feedback : ''
      const result = await startReviseRun({ draftRunId, feedback })
      sendJson(res, result.status, result.body)
      return
    }

    /**
     * ★ 分批第 211 批：**接着说**（前身是分批第 172 批的「回答提问」）。
     *
     * 它先把人这句话追加成一份素材，再起一条接上会话的新 run（见 `startContinueRun`）。
     * 前身还带两个协议文件名（`QUESTIONS.md` / `answers.md`），现在都没有了：
     * 前提是事实"这一版没交 SKILL.md"，落点是既有的 `material/appended/`。
     */
    if (req.method === 'POST' && path === '/api/crystallize/continue') {
      const raw = (await readJsonBody(req)) as { draftRunId?: unknown; text?: unknown }
      const draftRunId = typeof raw?.draftRunId === 'string' ? raw.draftRunId : ''
      const text = typeof raw?.text === 'string' ? raw.text : ''
      const result = await startContinueRun({ draftRunId, text })
      sendJson(res, result.status, result.body)
      return
    }

    if (req.method === 'POST' && path === '/api/crystallize/commit') {
      const raw = (await readJsonBody(req)) as {
        draftRunId?: unknown
        target?: unknown
        name?: unknown
        /** 整份产出（相对路径 → 文本）。2026-10-19 四轮：**只有这一个内容入口**。 */
        files?: unknown
      }
      const draftRunId = typeof raw?.draftRunId === 'string' ? raw.draftRunId : ''
      if (draftRunId === '') {
        sendJson(res, 400, { error: '需要 draftRunId', code: 'draft_run_id_required' })
        return
      }
      const draftRun = await store.getRun(draftRunId as RunId)
      if (!draftRun || draftRun.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: `起草 run 不存在（${draftRunId}）`, code: 'draft_run_not_found' })
        return
      }
      // 起草 run 必须跑完（completed）才能确认入库——草稿都没出来就入库是幻觉。
      if (draftRun.status !== 'completed') {
        sendJson(res, 409, { error: `起草 run 尚未完成（${draftRun.status}）`, code: 'draft_not_completed' })
        return
      }

      // ★ 分批第 191 批：「沉淀成 Agent」的入库分支已随功能一起删掉。
      //   历史 agent 草稿点进来会在 `draftInfo` 那层就不可见（不进列表），这一层不再需要分叉。

      let target: { kind: 'new' } | { kind: 'update'; skillId: string }
      const t = raw?.target as Record<string, unknown> | undefined
      if (t?.kind === 'new') {
        target = { kind: 'new' }
      } else if (t?.kind === 'update' && typeof t['skillId'] === 'string' && t['skillId'] !== '') {
        target = { kind: 'update', skillId: t['skillId'] }
      } else {
        sendJson(res, 400, { error: '需要 target', code: 'target_required' })
        return
      }

      // ── 入库只认产出文件本身（2026-10-19 四轮）──
      //
      // 改之前：前端把 name / description / name / body 从草稿文本里"拆"出来重传，
      // 于是同一份内容有两个出处（框里的和文件里的），改一处就漂。现在只传 files，
      // name/description 由服务端从 SKILL.md 的 frontmatter 现解析——客户端的界面
      // 只是展示，说的不算。
      const filesIn = raw?.files
      if (typeof filesIn !== 'object' || filesIn === null) {
        sendJson(res, 400, { error: '需要 files（整份产出）', code: 'files_required' })
        return
      }
      const files = filesIn as Record<string, unknown>
      const normalizedFiles: Record<string, string> = {}
      for (const [rel, value] of Object.entries(files)) {
        if (typeof value !== 'string') {
          sendJson(res, 400, { error: `文件 ${rel} 的内容不是字符串`, code: 'invalid_files' })
          return
        }
        normalizedFiles[rel] = value
      }
      /**
       * ★ 分批第 217 批：**入库时按同一套规则重新认一次 SKILL.md 在哪**（不信任客户端说的，
       *   与"体检再算一遍"同一个立场）。它可能在自己那层子目录里（`skill/<dir>/SKILL.md`）——
       *   正文取那一份，路径**不改**：支持文件保持磁盘上的原样相对路径。
       */
      const spot = findSkillMd(normalizedFiles)
      if (spot.path === '') {
        sendJson(res, 400, {
          error:
            spot.others.length > 1
              ? `\`skill/\` 下有多份 SKILL.md（${spot.others.join('、')}）——请只留一份再入库`
              : '缺少 SKILL.md',
          code: spot.others.length > 1 ? 'skill_md_ambiguous' : 'skill_md_required',
          ...(spot.others.length > 1 ? { candidates: spot.others } : {}),
        })
        return
      }
      const skillMdRaw = normalizedFiles[spot.path] ?? ''
      if (skillMdRaw.trim() === '') {
        sendJson(res, 400, { error: `SKILL.md（${spot.path}）是空的`, code: 'skill_md_required' })
        return
      }
      // 与界面同一套规则再算一遍（界面画对了、请求被手工改过也拦得住）
      const check = validateArtifactFiles(normalizedFiles, spot.path)
      if (!check.ok) {
        sendJson(res, 400, {
          error: check.problems.map((p) => (p.file === '' ? p.message : `${p.file}：${p.message}`)).join('；'),
          code: 'invalid_artifacts',
          problems: check.problems,
        })
        return
      }
      const parsed = parseSkillMd(skillMdRaw)
      const name = (typeof raw?.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : parsed.name).toLowerCase()
      if (name === '') {
        sendJson(res, 400, { error: '需要 name（SKILL.md 的 name 为空）', code: 'name_required' })
        return
      }

      /**
       * ★ 2026-11（D258）：**入库这一刻把产出树重挂到技能根**。
       *
       * 磁盘上的形状是 `skill/<技能名>/{SKILL.md, references/…}`（= 入库之后的
       * `skills/<技能名>/…`），而装出来的技能根就是 **SKILL.md 所在那一层**。
       * 少这一步，子目录落点的技能会把支持文件再套一层同名目录
       * （`skills/x/x/references/…`），正文里的 `见 references/…` 全断。
       *
       * 只改**提交上去的映射**：磁盘、编辑器、保存、版本快照仍按原样路径走
       * （`filesAtSkillRoot` 那段说明）。
       */
      const filesAtRoot = filesAtSkillRoot(normalizedFiles, spot)
      // 支持文件 = 那棵树去掉正文（正文单独传给 `resolvePayloadEntry`，再放一份就是重复）。
      const supportFiles = Object.fromEntries(
        Object.entries(filesAtRoot).filter(([rel]) => rel !== 'SKILL.md'),
      )
      // 校验（与安装同一关：`resolvePayloadEntry` 做规范化与限额检查）。
      let validated
      try {
        validated = resolvePayloadEntry({
          name,
          body: skillMdRaw,
          // 正文那一份不进支持文件：装出来的技能里再放一份 SKILL.md 就是重复。
          files: supportFiles,
          sourceRef: `mine:${name}`,
        })
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : String(err),
          code: 'invalid_skill',
        })
        return
      }

      /**
       * ★ 2026-11（D151）：**「确认入库」之前那道机械闸**（设计稿 §4 表 2 的
       *   "「确认入库」→ 机械定检 → 技能库 + git"）。
       *
       * 为什么必须是闸而不是"事后报告"：定检查的全是**确定性**的东西——脚本连语法
       * 都过不了、SKILL.md 引用的文件根本不在、占位符没解释过。这类毛病人眼看不出，
       * 而入库之后它会跟着技能被注入到每一次执行里。
       *
       * 三条边界（每一条都对应一次踩过的坑）：
       *   · **只拦 `fail`**：`skipped`（这台机器没装 python3）是"没查"，不许算不通过；
       *     `note` 只陈述现场，也不拦（`execCheckFailures` 一处收口）。
       *   · **查的是"要入库的那一份"**：用请求里的 `files` 落临时目录再查，不读磁盘上
       *     的草稿目录——人可能在编辑器里改过，两者不一定一致（"两个出处"这件事
       *     本仓库已经栽过好几次）。
       *   · **临时目录用完就删**（`runSkillExecCheckOnFiles` 的 `finally`），落在数据
       *     目录之内，不碰系统 tmp。
       */
      /**
       * ⚠️ 查的必须是**这个技能自己的目录**，不是"提交上来的那棵树"。
       *
       * 起草者把 SKILL.md 写在技能目录里（`skill/<技能名>/SKILL.md`，D258 起这是规范落点；
       * 第 217 批起也认它自己的写入器落点）。于是：
       *   · 直接把整棵树交给定检 ⇒ 根上没有 `SKILL.md` ⇒ `skeleton` 判 fail
       *     ⇒ 一份**完全正常**的技能被拦下来（`crystallize-e2e` 那条"子目录里的
       *     SKILL.md"当场就红了）；
       *   · 所以一律交给重挂到技能根的那份（与入库装出来的形状同一份，`filesAtSkillRoot`）。
       */
      const execCheck = await runSkillExecCheckOnFiles(filesAtRoot, {
        scratchDir: join(options.dataDir, 'tmp'),
      })
      const blocking = execCheckFailures(execCheck)
      if (blocking.length > 0) {
        sendJson(res, 400, {
          error:
            `机械定检没过（${blocking.length} 项），这些都是确定性问题，改好再入库：` +
            blocking.map((it) => `${it.target}：${it.detail}`).join('；'),
          code: 'exec_check_failed',
          items: blocking,
        })
        return
      }
      if (execCheckHasFailure(execCheck)) {
        // 理论上走不到（上面已经 return）——留着是为了让"两处判据"这件事在代码里显式
        throw new Error('机械定检：有 fail 项却没被拦住（判据分叉了）')
      }
      info(summarizeExecCheck(execCheck))

      // ── 文本兜底草稿：不做"整目录替换"（2026-10-19）──
      //
      // 产出形态按**磁盘**判（`skill/` 目录在不在），不信客户端说的：目录在 = 多文件，
      // 目录不在 = 只有一段文本（generic 之类的 runtime 写不出文件）。
      //
      // 为什么这条要紧：`writeSkillFiles` 是"清空目录再写"，所以更新时提交一份只有
      // SKILL.md 的文件集合 = **把目标技能的支持文件全删掉**。文本草稿本来就没抓到
      // 支持文件，那不是"决定了要删"，而是"没看见"——两者不能混为一谈。
      const dirArtifacts = await readDraftSkillDir(join(await draftTaskDir(draftRunId), 'skill'))
      const textMode = dirArtifacts === null
      let incomingFiles = { ...validated.files }
      if (textMode && target.kind === 'update') {
        const targetNow = (await store.listSkills(workspaceId)).find(
          (s) => (s.id as string) === target.skillId,
        )
        const kept = (targetNow?.files ?? {}) as Record<string, string>
        for (const [rel, text] of Object.entries(kept)) {
          if (incomingFiles[rel] === undefined) incomingFiles[rel] = text
        }
      }

      const existing = await store.listSkills(workspaceId)
      let clashMine: Skill | null = null
      let clashInstalled: Skill | null = null
      for (const s of existing) {
        if (s.name !== validated.name) continue
        if (s.source === 'mine') clashMine = s
        else clashInstalled = s
      }
      // 更新目标：提炼的 = 进化（复用原 id 覆盖 + commit）；安装的 = **基于它
      // 创建你的版本**（设计 §4.1 第 1 步：同 name 落 skills-mine 并遮蔽安装版，
      // **安装根原文件不动**——安装的是外部内容，平台不碰）。两者都不允许改 name
      // （改名请走"新建"）。
      if (target.kind === 'update') {
        const targetSkill = existing.find((s) => (s.id as string) === target.skillId)
        if (!targetSkill) {
          sendJson(res, 404, { error: `skill 不存在（${target.skillId}）`, code: 'skill_not_found' })
          return
        }
        if (targetSkill.name !== validated.name) {
          sendJson(res, 400, { error: '更新不允许改 name（改名请新建）', code: 'name_mismatch' })
          return
        }
      } else {
        // 新建撞提炼根已有同 name → 让前端切到"更新"（进化）或改名。
        if (clashMine) {
          sendJson(res, 409, {
            error: `已有你提炼的同名 skill（${clashMine.name}）`,
            code: 'clash_mine',
            existing: { name: clashMine.name, id: clashMine.id },
          })
          return
        }
      }

      const now = Date.now()
      // 落库 id 的决定：
      //   · 新建 → 新 id；
      //   · 更新提炼的 → 复用它的 id（进化，不留孤儿记录）；
      //   · 更新安装的 → **你的版本**：提炼根已有同 name 就复用那条（继续进化你的
      //     遮蔽版），没有就新开一条（基于安装版创建你的版本，设计 §4.1 第 1 步）。
      //     ⚠️ 无论哪种，安装根那条**原样不动**。
      let targetId: Skill['id']
      let targetCreatedAt: number
      if (target.kind === 'update') {
        const targetSkill = existing.find((s) => (s.id as string) === target.skillId)!
        if (targetSkill.source === 'mine') {
          targetId = targetSkill.id
          targetCreatedAt = targetSkill.createdAt
        } else {
          // 安装的 → 落到提炼根（遮蔽）：你的版本优先复用已有 mine 同 name 那条
          targetId = clashMine?.id ?? (ulid() as Skill['id'])
          targetCreatedAt = clashMine?.createdAt ?? now
        }
      } else {
        targetId = ulid() as Skill['id']
        targetCreatedAt = now
      }

      const skill: Skill = {
        id: targetId,
        workspaceId,
        name: validated.name,
        // description 来自 SKILL.md 的 frontmatter（上面现解析的 parsed）；
        // **名字不再取 frontmatter 的 name**——规范要求它与目录名一致，而目录名
        // 就是 `validated.name`（不一致时注入侧也会改写成它，D236）
        description: parsed.description !== '' ? parsed.description : null,
        body: validated.body,
        ...(Object.keys(incomingFiles).length > 0 ? { files: incomingFiles } : {}),
        verdictSchemaVersion: 1,
        source: 'mine',
        sourceRef: `mine:${validated.name}`,
        version: null,
        createdAt: targetCreatedAt,
        updatedAt: now,
      }
      await store.insertSkill(skill)

      // ── git 版本管理（可用性开关：没有 git = 版本管理关闭，沉淀照常）──
      let versioning: { enabled: boolean; note?: string } = { enabled: false }
      const probe = await probeGit()
      if (!probe.available) {
        versioning = {
          enabled: false,
          note: '版本管理未启用（系统无 git），沉淀照常、无历史回退',
        }
      } else {
        const ensure = await ensureMineRepo(skillsMineRoot)
        if (!ensure.ok) {
          versioning = { enabled: false, note: `版本管理未启用：${ensure.reason}` }
        } else {
          const message =
            target.kind === 'update'
              ? `skill ${skill.name} 进化（更新）`
              : `skill ${skill.name} 沉淀（新建）`
          const committed = await commitMine(skillsMineRoot, message)
          if (committed.ok) {
            versioning = { enabled: true }
          } else {
            // 降级兜底：有 git 但坏了 → note 降级，沉淀照常（设计 §7.3.1）。
            versioning = { enabled: false, note: `git 提交失败（已降级）：${committed.reason}` }
          }
        }
      }

      // ★ 标记这条起草 run 已入库（`crystallized: true`）——"恢复进行中的
      //   起草"（targets 的 activeDraft）要跳过已入库的草稿，不然每次重开
      //   流程页都会把上一条沉淀完的草稿再"继续"一遍（§4.1.1）。
      //
      // ══════════════════════════════════════════════════════════════════
      // ⚠️ 必须在 `sendJson` **之前**写（2026-10-21 分批第 11 批修；原来是之后）
      // ══════════════════════════════════════════════════════════════════
      //
      // 原来它写在 `sendJson(201)` 之后，注释的理由是"入库成功是唯一事实，git 降级
      // 不影响它"——那句话本身没错（`versioning` 只是附带信息），但**顺序**错出一个
      // 真实竞态：`sendJson` 一返回客户端就能发下一个请求，而那之后我们才写标记 ⇒
      // **刚入库就点「放弃」能赢过这次写入**（`/api/crystallize/discard` 读到的还是
      // "没入库"⇒ 200 放弃成功），表现是"入库了的东西被放弃掉"，而技能库里那份还在。
      //
      // 量出来的经过：全量跑（`pnpm run check` 并行跑所有测试文件）时
      // 「已入库的不许放弃」这条用例偶发红——`expected 409, actual 200`，
      // 而单跑那条用例、甚至单跑整份文件都是绿的。那是**竞态窗口在负载下变宽**的
      // 典型形状，不是"用例不稳"。（按这个形状（`sendJson` 之后还 `await` 且不 return）扫了一遍
      // 全仓库，只有这一处——不是"大概还有别处"。）
      //
      // 写在这里的代价为零：`versioning` 那几行（git 提交）在它上面，早就跑完了；
      // 而"入库成功"这件事与 `crystallized` 标记本来就该是同一个瞬间。
      /**
       * ══════════════════════════════════════════════════════════════════
       * ★ 分批第 28 批：入库标记要打在**整条链**上（使用者报"被重新拉出来了"）
       * ══════════════════════════════════════════════════════════════════
       *
       * 原来只标 `draftRun`（被入库的那一版）。而「恢复进行中的起草」
       * （`findActiveDraft`）是**逐版**判 `crystallized` 的 ⇒ 同一任务里更早的版本
       * 还"活着"⇒ 从同一来源再进沉淀页时，那些旧版被当成"进行中的起草"拉回界面。
       * 使用者的原话就是这个：「沉淀任务没有了…但没有被完全删除。我重新沉淀的时候，
       * 被重新拉出来了」。
       *
       * 真机上现成的两个受害者（直接读 store 量出来的）：
       *   · 链 `1SJ4XF` 共 5 版、最新已入库，**4 版漏标**；
       *   · 链 `SXFQP8` 共 2 版、最新已入库，**1 版漏标**。
       *
       * 「放弃」那条路早就按整条链标了（分批第 17 批），所以只有**入库**这一路有这个洞。
       * 口径与放弃对齐：入库的是这个**任务**，不是那一版的孤本。
       */
      const taskDirForCommit = await draftTaskDir(draftRun.id as string)
      const versionsForCommit = await readDraftVersions(taskDirForCommit)
      const commitChainIds =
        versionsForCommit === null
          ? [draftRun.id as string]
          : versionsForCommit.versions.map((v) => v.runId)
      for (const id of commitChainIds) {
        if (id === (draftRun.id as string)) {
          await store.insertRun({ ...draftRun, crystallized: true })
          continue
        }
        const run = await store.getRun(id as RunId)
        if (run === null || run === undefined) continue
        // 已经放弃过的不改口径：那条链的可见性由"最新那一版"决定，回填只会制造噪音
        if (run.discarded === true) continue
        await store.insertRun({ ...run, crystallized: true })
      }

      sendJson(res, 201, { skill, versioning })
      return
    }

    // ── 技能（审核模板与自建）──
    //
    // 2026-10 起这条接口**只读、无副作用**：不再对账。以前它读列表时会顺手把
    // `~/.claude/skills` 这类目录里的技能自动读进库（`reconcileLocalSkillDirs`），
    // 那条路已随"本地技能目录改成显式安装"撤掉——装是「从本地安装」页签那条路
    // （`POST /api/skills/install`）的事，读列表就只是"看现在库里有什么"。
    if (req.method === 'GET' && path === '/api/skills') {
      const skills = (await store.listSkills(workspaceId)).map((skill) => {
        return {
          ...skill,
          // ★ 旧记录落库时没有 description（改动前一直 null）。这里**按需补**：
          //   从 SKILL.md frontmatter 解析出作者写的那句用途说明——不补的话，
          //   已经装好的技能列表里永远是"没有说明"，除非重新装一遍。
          //   ⚠️ 这是纯展示层的兜底，不动库（审计是 append-only 的）；
          //   新装的记录在写入时就带上了正确的 description。
          description: skill.description ?? extractSkillMeta(skill.body).description ?? null,
          // 从**本地技能目录**装进来的（null = 手装 / 远端 / 给路径装的）——
          // 界面据此在名字下面显示一行「来源: <路径>」。装完就是一条普通技能了，
          // 这里只是留个来源标记，没有任何"跟随磁盘"的语义。
          // ★ D266：新记录的值 = **那条技能自己的目录**；老记录是扫描的根目录
          //   （界面会补上 `/<名字>`，见 `Skills.svelte` 的 `sourceLineOf`）。
          localDir: sourceDirOf(skill),
        }
      })
      sendJson(res, 200, { skills })
      return
    }

    // ── 「本地安装清单」（技能页「从本地清单安装」）──
    //
    // 读一份**仓库自带**的 JSON（`--skills-catalog` 可换），列出可安装技能的**安装方法**
    // （GitHub 链接 / 本地路径）。它与「远端目录」不同：远端那份是**已经抓好的内容**，
    // 这份是**安装方法**——点一下才由 daemon 现去取（走 `POST /api/skills/install`）。
    //
    // ★ 这条接口**不联网**：只读本地那份 JSON、算 name（`skill-list.ts`），不抓 GitHub。
    //   真正的下载发生在使用者点「安装」之后，由 install 那条路负责（那才是刻意例外）。
    //
    // ⚠️ 清单本身坏掉时**明确报错**（抛 ⇒ 全局 500），而不是回一张空表——"我以为
    //   清单是空的"与"清单读不了"是两件事，悄悄给空表正是这个仓库最防的那种失败。
    if (req.method === 'GET' && path === '/api/skills/install-list') {
      sendJson(res, 200, await loadSkillList(skillListPath))
      return
    }

    // ── 「从本地安装」（技能页页签）──
    //
    // 扫内置的候选目录（claude / codex / cursor / agents），把里面发现的技能列出来，
    // 由使用者**逐条显式安装**（走 `POST /api/skills/install`）。
    //
    // ★ 这条接口**只读、无副作用**。2026-10 之前它是"勾上目录 ⇒ 每次读列表自动把
    //   里面的技能对账读进库"；那套已撤，见 D73。装不装由使用者点，扫只负责"看
    //   现在有什么"——所以它不写库、不改工作区，扫完就返回。
    //
    // 候选目录是**内置表**，只给路径与 id：显示名在界面词表里（`skills.dirTool*`）
    // ——daemon 的字符串不翻译，把中文写在这里等于让这个功能只有一种语言。
    if (req.method === 'GET' && path === '/api/skills/local-dirs') {
      const installed = new Set((await store.listSkills(workspaceId)).map((s) => s.name))
      const candidates = (options.skillDirCandidates ?? localSkillDirCandidates)()
      const dirs = []
      for (const candidate of candidates) {
        const scan = await scanSkillDir(candidate.path)
        const skills = []
        // ★ 「看到但没当成技能」的东西要跟着走，而且**要一直跟着**：实测
        //   `~/.claude/skills` 里有一个没有 SKILL.md 的空目录，界面上要是只说
        //   "这里 1 个技能"，使用者打开 Finder 数出两个，就会去查权限、查扫描是不是
        //   坏了——真正的原因（"那个没有 SKILL.md，所以它不是技能"）一个字都没说。
        const skipped = [...scan.skipped]
        for (const found of scan.found) {
          // ★ 每个发现的技能都走**安装同一条解析**（`resolveLocalPath`）来拿 name 与
          //   description——不能在这儿自己算一遍 name：那样"扫描显示的 name"和
          //   "装进来后的 name"就各有一处规则，迟早分叉（界面显示装 A，库里出现 B）。
          try {
            const resolved = await resolveLocalPath(found.dir)
            skills.push({
              name: resolved.name,
              // 相对根目录的路径（`.system/skill-creator` 这种）——界面按它分组
              rel: found.rel,
              dir: found.dir,
              description: extractSkillMeta(resolved.body).description ?? null,
              // 库里已经有同 name 的 ⇒ 界面显示「已安装」并禁用按钮
              installed: installed.has(resolved.name),
            })
          } catch (err) {
            // 解析不了 ⇒ 如实说出来（"看到了但装不了"），不静默略过
            skipped.push({
              rel: found.rel,
              reason: err instanceof SkillSourceError ? err.message : String(err),
            })
          }
        }
        dirs.push({
          id: candidate.id,
          path: candidate.path,
          // 装的时候原样带回：`source:{kind:'path', path:<技能目录>, sourceRef:<这里>}`
          sourceRef: `${LOCAL_DIR_SOURCE_PREFIX}${candidate.path}`,
          exists: scan.error === null,
          // 目录本身读不了（不存在 / 没权限）⇒ 说清是哪个目录、为什么
          error: scan.error,
          skills,
          skipped,
        })
      }
      sendJson(res, 200, { dirs })
      return
    }
    // ── 安装 skill（FR-AGENT-09/10/11）──
    //
    // ══════════════════════════════════════════════════════════════════
    // 这里此前是一个"能写进去就行"的实现，有两个真问题
    // ══════════════════════════════════════════════════════════════════
    //
    // **① 它把 `source` 写死成 `'local'`。** 而从远端目录下载来的 skill
    //    会被记成"使用者自有的"——于是"本地内容不因远端变化而改变"
    //    （FR-AGENT-10）这条保证在数据上就无从判断，因为根本分不清谁是谁。
    //
    // **② 它没有任何同名处理。** `insertSkill` 是按 **id** 写入的，所以
    //    两个 name 相同、id 不同的 skill 会**同时存在**——同名冲突不是
    //    "被覆盖"，而是"悄悄多出一条"，而 `loadAgentSkills` 只会取到其中
    //    一条。哪种结果都不对，且都没有提示。
    //
    // 现在的规则（确定性 + 绝不静默）：
    //
    //   - 同名一律**拒绝写入**，并在 `skipped` 里说清与谁冲突、对方是哪来的；
    //   - 想换掉必须显式传 `overwrite: true`——那是一个明确的动作，
    //     而不是"下载顺手覆盖了你的东西"；
    //   - 与 FR-REG-03 一致：**不做版本管理、不检查更新、不比较新旧**，
    //     所以远端 skill 之间也不存在"升级"。
    if (req.method === 'POST' && path === '/api/skills') {
      const raw = (await readJsonBody(req)) as {
        skills?: unknown
        batchId?: unknown
        overwrite?: unknown
      }
      if (!Array.isArray(raw.skills)) {
        sendJson(res, 400, { error: '需要 skills（数组）' })
        return
      }
      const outcome = await installSkillPayloads({
        store,
        workspaceId,
        payloads: raw.skills.map((entry) => entry as Partial<Skill> & { name?: string }),
        overwrite: raw.overwrite === true,
        now: Date.now(),
      })
      // ★ D288：技能生成者的那两份是**独有技能** ⇒ 装/卸库技能不再影响它，无需对齐。
      sendJson(res, 201, outcome)
      return
    }

    // ── 从「路径 / GitHub 链接」安装 skill（FR-AGENT-09/11）──
    //
    // ══════════════════════════════════════════════════════════════════
    // 为什么这个接口由 daemon 自己去取内容
    // ══════════════════════════════════════════════════════════════════
    //
    // 别的接口都遵守"daemon 不发对外请求、页面是唯一通道"（D19/D20）。
    // 这条路是**刻意的例外**，理由有两条：
    //
    //   1. **本地目录路径只有 daemon 读得到。** 使用者在自己机器上开发技能，
    //      要装的就是 `/Users/me/dev/my-skill`。页面读不了磁盘；
    //   2. "下载到本地"这件事本来就发生在 daemon 这台机器上。
    //
    // 例外被严格限制在 `skill-source.ts` 里：只允许 GitHub 的三个主机、
    // 只允许 https、每跳都校验主机、限大小/文件数/超时。它**不涉及
    // agentdeck 的远端服务**，D20 那条规则仍然原样成立。
    // ── 卸载一个 skill（D38）──
    //
    // 这是 README 里挂着的那个已知缺口（"装了要删只有改库"）。D38 之后它更有必要：
    // 老数据里可能还留着当年播种的 `general-review`，而使用者要把它清掉。
    //
    // ⚠️ **还挂着它的 agent 会让删除被拒**，并把它们列出来。理由：静默删掉一条
    //    还被引用的东西，症状是"某个 agent 的 skill 突然没了"——那要在很久以后
    //    才被发现（而且看起来像技能求解的 bug）。宁可让使用者先摘掉引用。
    /*
     * ★ D295：这里原来有 `POST /api/agents/:id/review-standard/adopt-from-skills`
     *   ——把老形态的判断依据（内联的 `reviewStandard.body`，或更老的"正文来自
     *   挂载的 skill"）并进「指令」、摘掉挂载、清掉老字段。
     *
     *   它**整条删掉**了，三个理由都是查出来的、不是猜的：
     *   ① 界面上**没有入口**（可以进这个文件的门已经不存在了）：那颗按钮随
     *      2026-10 的改版一起没了，客户端 `stores.ts` 的 `adoptReviewStandard()`
     *      **零调用**，探针/CLI/MCP 也一处都不提它——留下一个"接口活着、界面无入口"
     *      的东西，下一个人只会以为界面坏了。
     *   ② 它唯一的用途是**迁移**：库里那两种老形态现在**已经不会再产生**（新建/
     *      编辑根本不写 `reviewStandard`，挂载 skill 也不再被当成判断依据的正文——
     *      投递那一侧的 `{{standards}}` 变量早就退役了）。
     *   ③ 内联老字段的那一半**已经有别的路径**：`PATCH /api/agents/:id` 保存时会
     *      顺手把它并进「指令」并清掉（`foldInOnSave`），而且那条路径**不改变投递
     *      出去的文字**（有测试逐字节钉着）。也就是说删掉这条端点，使用者的能力
     *      一点没少：他只要在编辑页点一次保存。
     *
     *   ⚠️ 字段本身**没有删**：`Agent.reviewStandard` 仍是冻结的兼容字段（别人的库里
     *      可能还有正文），唯一的清理路径就是上面那个 `foldInOnSave`。删字段的前提
     *      是"库外老数据也不再出现"，不是"我这台机器上恰好都是 null"。
     */

    // ══════════════════════════════════════════════════════════════════
    // 我提炼的技能的 git 历史（P2，§7.4）：三条**只读**接口
    // ══════════════════════════════════════════════════════════════════
    //
    //   GET /api/skills/:id/history                → {available, reason?, entries:[…]}
    //   GET /api/skills/:id/revision?rev=          → 那一版的文件树
    //   GET /api/skills/:id/compare?from=&to=      → 逐文件差异（**后端算**）
    //
    // ⚠️ 三处边界，都是设计里定过的：
    //   ① 只有 `source: 'mine'`（我提炼的）有历史——安装来的技能是**外部内容**，
    //      重新装就行（§「版本管理」那一行）。非 mine 返回 `available:false` +
    //      理由，**不是** 404：这条技能确实在，只是它没有版本这个概念。
    //   ② git 不可用是**正常状态**（§7.3.1）⇒ 同样 `available:false` + 理由，
    //      界面照既有降级叙事显示"版本管理未启用"，其余功能不受影响。
    //   ③ 草稿 vs 当前版本**不在这里**：那条是 `/api/crystallize/diff`（P1），
    //      差异只有一份实现。这里只比 git 里的版本与"库里现在这份"（`current`）。
    const skillSubMatch = /^\/api\/skills\/([^/]+)\/(history|revision|compare)$/.exec(path)
    if (skillSubMatch && req.method === 'GET') {
      const skillId = decodeURIComponent(skillSubMatch[1]!) as Skill['id']
      const sub = skillSubMatch[2]
      const all = await store.listSkills(workspaceId)
      const skill = all.find((sk) => (sk.id as string) === (skillId as string))
      if (!skill) {
        sendJson(res, 404, { error: `技能不存在：${skillId}`, code: 'skill_not_found' })
        return
      }
      if (skill.source !== 'mine') {
        sendJson(res, 200, {
          available: false,
          reason: `「${skill.name}」是安装来的技能（外部内容，重新装就行）——只有「我提炼的」才有 git 历史`,
        })
        return
      }
      if (sub === 'history') {
        sendJson(res, 200, await listMineHistory(skillsMineRoot, skill.name))
        return
      }
      const currentFiles: Record<string, string> = {
        'SKILL.md': skill.body,
        ...((skill.files ?? {}) as Record<string, string>),
      }
      if (sub === 'revision') {
        const rev = (url.searchParams.get('rev') ?? '').trim()
        if (rev === '') {
          sendJson(res, 400, { error: '需要 rev（哪一版）', code: 'rev_required' })
          return
        }
        // `current` = 库里现在这份（界面上的"这一版"有两种来源：git 里的某个提交
        // 与库里此刻的内容——工作区改过还没提交时它们不同，所以两条都要能取）
        if (rev === 'current') {
          sendJson(res, 200, { available: true, rev: 'current', files: currentFiles })
          return
        }
        sendJson(res, 200, await readMineRevision(skillsMineRoot, skill.name, rev))
        return
      }
      // compare
      const fromRaw = (url.searchParams.get('from') ?? '').trim()
      const toRaw = (url.searchParams.get('to') ?? '').trim()
      if (fromRaw === '' || toRaw === '') {
        sendJson(res, 400, { error: '需要 from 与 to（各自是 commit 或 current）', code: 'range_required' })
        return
      }
      // `empty` = 空目录：**首次入库那一版**的对比基线（"对着空目录全部新增"）。
      // 没有它，最早那条提交只能显示成"没有上一版"——而"新建了什么"恰恰是
      // 最该看得见的一眼。
      const side = (raw: string) =>
        raw === 'current' ? { current: currentFiles } : raw === 'empty' ? { current: {} } : { rev: raw }
      sendJson(
        res,
        200,
        await compareMineRevisions(skillsMineRoot, skill.name, side(fromRaw), side(toRaw)),
      )
      return
    }

    const skillMatch = /^\/api\/skills\/([^/]+)$/.exec(path)
    if (skillMatch && req.method === 'DELETE') {
      const skillId = decodeURIComponent(skillMatch[1]!) as Skill['id']
      const skill = await store.getSkill(skillId)
      if (!skill) {
        sendJson(res, 404, { error: `skill 不存在：${skillId}` })
        return
      }
      const agents = await store.listAgents(workspaceId)
      // ★ 2026-11（D154）：槽位表（下面"平台替你挂的那条"要按它认人）
      const slotTable = await loadSlotTable(store, workspaceId)
      /**
       * ★ 分批第 207 批：**平台替起草者挂的那条不算"使用者的引用"**。
       *
       * 起草者现在真的挂着 `distilly`，而它是只读的 ⇒ 若把它也算进"还挂着就拒"，
       * 使用者就**永远卸不掉** distilly（想卸 → 被拒 → 又改不了内置 agent）。
       * 所以这条技能的删除先做一次**平台侧摘挂**（`syncDrafterSkillMount` 在删除后会再对齐一次，
       * 这里只是提前让守卫看不到它），然后照常走下面那套危险检查。
       *
       * ★ 2026-11（D111）：生成者的那 3 条平台技能不再是库技能（是它的**独有技能**，
       *    在 `agents/<id>/skills/` 目录里、不可卸载）——所以这里只剩 distilly 这一条
       *    要提前摘挂；生成者的分支整个删掉（上一版那个"允许卸载、下次启动再装回来"
       *    的特殊处理被统一机制取代了）。
       */
      /*
       * ★ D288：技能生成者的那两份（distilly / skill-creator）**已经不在技能库里**了——
       *   它们是它自己的独有技能（不进库、不在技能页、不可卸载）。所以这里不再有
       *   "平台替起草者挂的那条要先摘挂"这件事：删除路由回到最朴素的一条规矩
       *   （被谁引用就拒）。留 `VENDORED_DRAFT_SKILL_NAMES` 只在"老库里还有同名条目"时兜底。
       */
      const legacyVendorNames: readonly string[] = [...VENDORED_DRAFT_SKILL_NAMES]
      if (legacyVendorNames.includes(skill.name)) {
        /*
         * ⚠️ 2026-11（S4）：这里原来按 `a.role === 'drafter'` 认"平台替你挂的那条"。
         * ★ 2026-11（D154）：再换成**查槽位表**——"我那条起草者"只在表里说。
         */
        const drafterId = slotTable['drafter'] ?? null
        for (const a of agents) {
          if (drafterId !== null && (a.id as string) === drafterId && a.skillIds.includes(skillId)) {
            await store.insertAgent({
              ...a,
              skillIds: a.skillIds.filter((id) => (id as string) !== (skillId as string)) as Agent['skillIds'],
              updatedAt: Date.now(),
            })
          }
        }
      }
      const holdersNow = await store.listAgents(workspaceId)
      const holders = holdersNow.filter((a) => a.skillIds.includes(skillId))
      if (holders.length > 0) {
        /*
         * ⚠️ D295：这里原来还有第二支——"其中 X 还没有自己的判断依据，它现在正拿
         *   这条 skill 当标准，先去详情页点「把这份判断依据并进「指令」」"。那两句
         *   **现在都是假话**：挂载的 skill 早就不再被当成判断依据的正文（`{{standards}}`
         *   变量已退役），而它指向的那个按钮/端点也已经删掉。指向一个不存在的按钮，
         *   比不给提示更糟——使用者会去那一页找一个没有的东西，然后怀疑是界面坏了。
         *   所以只剩一句真话：先摘掉引用，再卸载。
         */
        const names = holders.map((a) => a.name).join('、')
        sendJson(res, 400, {
          error:
            `还有 ${holders.length} 个智能体挂着「${skill.name}」：${names}。` +
            `先在它们的配置里把它摘掉，再卸载` +
            `——静默删掉一条还被引用的东西，症状会在很久以后才出现` +
            `（而且看起来像技能求解坏了）。`,
        })
        return
      }
      const removed = await store.deleteSkill(skillId)
      sendJson(res, 200, { removed, name: skill.name })
      return
    }

    if (req.method === 'POST' && path === '/api/skills/install') {
      const raw = (await readJsonBody(req)) as {
        source?: unknown
        name?: unknown
        overwrite?: unknown
        /**
         * ⚠️ **老契约的字段，不再读**（D40 收口）。
         *
         * 在类型里留着它只是为了说清"它会被忽略"：老客户端（页面还是旧的那版）
         * 会照旧把它送进来，而我们要的既不是"报错"（使用者没做错什么，只是少
         * 升了一次级），也不是"收下"（那会让"判完允许动什么"又有第二个出处）。
         * 而那个第二出处本身也已退场（2026-11，D123）：平台不再有动作。
         */
        allowedActions?: unknown
      }

      // ★ 来源要逐字段校验，而不是信任类型声明——这里是运行时的任意 JSON
      const source = parseInstallSource(raw.source)
      if (!source.ok) {
        sendJson(res, 400, { error: source.error })
        return
      }

      let nameOverride: string | null = null
      if (raw.name !== undefined && raw.name !== null && raw.name !== '') {
        if (typeof raw.name !== 'string') {
          sendJson(res, 400, { error: 'name 必须是字符串' })
          return
        }
        nameOverride = raw.name.trim()
      }

      // ★ 整段（解析 + 参数校验 + 入库）都归同一个 catch 管。
      //
      //   一开始只想给 `resolveSkillSource` 挂 catch，结果"动作表里有不认识的动作"
      //   是**参数不对**（该 400），却因为抛在 catch 外面而以 500 + 内部错误原文
      //   返回——那会让使用者以为服务坏了，而其实是他自己填错了。
      /**
       * ★ 分批第 187 批：加速器优先取**设置里的值**（空串 = 显式直连，会盖掉启动参数）；
       * 没设过（`undefined`）才退回 daemon 启动参数。这样"设置里关掉"能真的关掉。
       */
      const workspaceProxy = (await store.getWorkspace(workspaceId))?.githubProxy
      const githubProxyFromWorkspace: string | null =
        workspaceProxy === undefined || workspaceProxy === '' ? null : workspaceProxy

      let resolved: ResolvedSkillSource
      let outcome: Awaited<ReturnType<typeof installSkillPayloads>>
      try {
        resolved = await resolveSkillSource(
          source.spec,
          { name: nameOverride },
          {
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            githubToken: options.githubToken ?? process.env['AGENTDECK_GITHUB_TOKEN'] ?? null,
            ...(githubProxyFromWorkspace !== null
              ? { githubProxy: githubProxyFromWorkspace }
              : options.githubProxy
                ? { githubProxy: options.githubProxy }
                : {}),
            // ★ 分批第 185 批（使用者定）：顶层非标准目录"SKILL.md 提到才下载"——
            //   只在**人装技能**这条路上启用（同步工具按清单抓取，不适用）。
            onlyMentionedTopDirs: true,
          },
        )

        outcome = await installSkillPayloads({
          store,
          workspaceId,
          payloads: [
            {
              name: resolved.name,
              // ★ 作者在 SKILL.md frontmatter 里写的 description 要落库，
              //   否则列表里永远是"没有说明"（与本地目录扫描同一做法）。
              description: extractSkillMeta(resolved.body).description ?? null,
              body: resolved.body,
              files: resolved.files,
              source: source.spec.kind === 'payload' ? 'remote' : 'local',
              sourceRef: resolved.sourceRef,
              version: source.spec.kind === 'payload' ? source.spec.version : null,
              // ⚠️ 这里原来有 `allowedActions: parseAllowedActions(raw.allowedActions)`。
              //    D40 收口之后 skill **不接受**动作配置（动作权限后来一度属于智能体组，
              //    2026-11（D123）又整体退场），而 skill 是给执行者参考的资料包。
              //    老客户端传进来的那个字段被忽略（不是"装错了"，只是那一项不再
              //    属于 skill），所以它连写库都不该被带上——`Skill` 实体上已经没有
              //    这个字段了。
            } as Partial<Skill> & { name: string },
          ],
          overwrite: raw.overwrite === true,
          now: Date.now(),
        })
      } catch (err) {
        if (err instanceof SkillSourceError) {
          // 400 而不是 500：这是"输入不对"，不是"服务坏了"。
          // code 一并返回，界面可以据此做不同的提示（比如引导去用本地路径）。
          sendJson(res, 400, {
            error: err.message,
            code: err.code,
            detail: err.detail,
            source: describeSource(source.spec),
          })
          return
        }
        throw err
      }

      // ★ D288：同上一处——装/卸库技能不再影响技能生成者（它的是独有技能）。
      sendJson(res, outcome.installed.length > 0 ? 201 : 200, {
        ...outcome,
        // 来源解析的**过程与结果**要如实回报：使用者得知道
        // ① 到底从哪儿读的 ② SKILL.md 在哪 ③ 还有什么没装进来
        source: describeSource(source.spec),
        resolvedFrom: resolved.resolvedFrom,
        sourceRef: resolved.sourceRef,
        included: resolved.included,
        ignored: resolved.ignored,
      })
      return
    }

    // ══════════════════════════════════════════════════════════════════
    // 工具包：安装 / 卸载 / 挂载（D40）
    // ══════════════════════════════════════════════════════════════════
    //
    // 与 skill 那三个接口同形（能装、能卸、卸的时候"还挂着就拒并列出是谁"），
    /*
     * ⚠️ 2026-11（D123）：这里原来是工具包的三条路由——`GET /api/tools`（列表）、
     *   `POST /api/tools`（从本地目录或 payload 装一个包）、`DELETE /api/tools/:id`
     *   （卸载，一律放行）。**全部删掉**：工具包与动作能力一起退场，界面（工具页）
     *   与远端目录都不再有这种条目，没有别的调用方（CLI / MCP 都查过）。
     *
     *   挂载接口（`PUT /api/agents/:id/tools`）在 D40 收口时就随挂载能力删了，
     *   见下面那段说明；这里删的是它之后剩下的"装/卸"两条。
     */

    // ⚠️⚠️ 这里原来是 `PUT /api/agents/:id/tools`（挂载 / 摘挂工具包，D40）：
    //     授权单位是**组**（挂上一个包 = 把整组动作交给这个 agent），语义是整体
    //     替换。**整个接口删掉了。**
    //
    // 撤掉的两步（使用者的决定："不需要，因为我已经移除了此功能"）：
    //   1. 先把界面入口撤掉（智能体详情里那个"可挂载的工具组"勾选栏）；
    //   2. 再把「被哪些执行者挂载」那一列撤掉。
    // 于是这个接口**没有任何调用方**了——界面不调、CLI 不调、MCP 也不调（都查过）。
    // 一条只能被 curl 调用的写入口，留着只会让下一个读代码的人以为挂载还能用。
    //
    // ★ 老数据不需要迁移：`Agent` 是普通 `z.object`（不是 `.strict()`），多出来的
    //   `toolIds` 键在解析时被丢掉。所以这里删的是**写入口**，不是"要清库"。
    //
    // ⚠️ 想恢复这个能力的话，除了把这个接口和 `Agent.toolIds` 加回来，还得把
    //   `executor.ts` 里"把挂载的脚本送进工作目录"那一段一起恢复——那才是它唯一的
    //   用途，也一起删了。
    /*
     * ⚠️ 2026-11（D125）：这里原来是 `POST /api/reports`——第三方报告唯一的入口
     *   （`ReportIngestor` 去重落库 → `routeReportToReviewers` 路由 → 每个审核者
     *   起一条 review run，没人能审就出一条通知）。
     *
     *   它守的那套"逐条校验、报到第几条哪个字段"的纪律仍然对，但**报告这条路
     *   整个不存在了**：报告唯一的归宿是起审核 run，而审核 run 与判决一起退场
     *   （见 `entities.ts` 那段说明）。删掉的不只是这条路由，是整条链：
     *   `ingest.ts`（`ReportIngestor` / `ThirdPartyItemSchema` / `unmatchedReportNotice`）、
     *   `createReviewRun`、CLI 的 `reports` 命令、MCP 的 `submit_report`、
     *   页面轮询远端 `/api/pending` 再把东西推回这里的那一段、远端的 `/api/pending`。
     */

    // ── 审计 ──
    /*
     * ⚠️ 2026-11（D125）：这里原来是 `GET /api/runs/:id/verdicts`——这条 run 的判决
     *   （模型判的 + 人工裁决追加的，按 `createdAt` 排）。判决退场 ⇒ 路由删；
     *   审计那条路由留着（审计是"这次到底怎么跑的"的不可变历史，与判决无关）。
     */
    const auditsMatch = /^\/api\/runs\/([^/]+)\/audits$/.exec(path)
    if (req.method === 'GET' && auditsMatch) {
      sendJson(res, 200, {
        audits: await store.listAuditsByRun(decodeURIComponent(auditsMatch[1]!) as RunId),
      })
      return
    }

    // ── POST /api/runs ──
    // ══════════════════════════════════════════════════════════════════
    // 聊天（`Conversation` / `ChatTurn`）——闭环的**旁路**
    // ══════════════════════════════════════════════════════════════════
    //
    // ★ 一条铁律：聊天**不进闭环**。
    //
    //   产品的脊柱是「派活 → 审核 → 判决 → 才动手」，而它唯一的门是报告摄取
    //   （`POST /api/reports` → `createReviewRun`）。聊天那一轮的 run
    //   `subject.type` 是 `conversation`，报告那条路**根本不认这个 subject**，
    //   所以它**结构上**到不了判决——这不是靠"记得别触发"，是靠没有那条路。
    //
    //   也因此聊天里**不会触发任何登记过的动作**：动作的门槛就是判决。
    //
    //   与任务之间唯一的桥是使用者自己点的那一下（把对话预填进「新建任务」），
    //   平台不替他决定。
    //
    // ★ 第二个决定：一条铁律的代价换一个字段都不加——**一轮对话 = 一条 execute run**。
    //
    //   进程、流式、落盘、SSE、取消、超时、并发槽位、目录锁、成本、审计，
    //   全部白拿。上下文靠 `resumeFromRunId` 接（底层是 `--resume <sessionId>`），
    //   而"这一轮不自动审"用的是协议里**本来就有**的三态：`reviewerAgentId: null`
    //   就是"这一次明确不自动审"。
    if (req.method === 'GET' && path === '/api/conversations') {
      sendJson(res, 200, { items: await store.listConversations(workspaceId) })
      return
    }

    /**
     * ── 新建一个对话 ──
     *
     * ★★ D220（使用者："建立对话的时候，只是新建一个 Item，不需要发送第一句话"）：
     *   **空对话是一个正常状态**——先有这条 item，进到对话页再敲第一句。
     *
     * 标题怎么来（这是当年"刻意不提供空对话"的理由，现在仍然成立，只是换了写法）：
     *   建的时候可传 `title`（界面目前不传）；不传就写**空标题 = 还没命名**，
     *   由**第一句话**来命名——`submitChatTurn` 里只在 `title === ''` 时补，
     *   而改名（`PATCH`）写进去的是非空标题 ⇒ **改了名就不会再被覆盖**。
     *   所以"标题没有出处"这个问题被压到了"从没命名过"这一种情况下。
     */
    // ⚠️ `text` 可以省略 = 只建 item，不跑第一轮。
    if (req.method === 'POST' && path === '/api/conversations') {
      const body = (await readJsonBody(req)) as {
        agentId?: unknown
        title?: unknown
        workDir?: unknown
        text?: unknown
        skillIds?: unknown
      }
      const agentIdRaw = typeof body?.agentId === 'string' ? body.agentId : ''
      if (agentIdRaw === '') {
        sendJson(res, 400, { error: '缺少 agentId', code: 'agent_required' })
        return
      }
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      const agent = await store.getAgentById(agentIdRaw as Agent['id'])
      if (!agent || agent.workspaceId !== workspaceId) {
        sendJson(res, 400, { error: `执行者不存在（${agentIdRaw}）`, code: 'agent_not_found' })
        return
      }
      // ★ 只让**执行者**与**智能体生成者**来聊天。
      //
      // 审核者/起草者/记忆整理者被挡住：审核者的职责是按标准判事，聊天不产出判决，
      // 让一个审核者来闲聊，会让人误以为它说的话带判决的分量；起草者与整理者
      // 是"按素材写文件"的分析角色，聊天对它们没有意义。
      //
      /*
       * 谁能聊天：**任何用户建的 agent**，加上内置的「智能体生成者」。
       *
       * ⚠️ 2026-11（S4，D127）：判据原来是 `role === 'executor' || role === 'agent-maker'`
       *   （当年那条"写等值、不写 `role !== …`"的纪律是对的——不等值会把新角色悄悄
       *   漏进来）。**角色退场**之后，同样的意思用**内置岗位**表达：
       *   `builtinKindOf(agent)` 为 null（不是内置）或 `'agent-maker'`（它天生就是聊天
       *   的那个）⇒ 放行；其余内置岗位（起草者 / 记忆整理 / 沉淀审核）不放行。
       *
       *   ⚠️ 仍然写**等值**：`kind === null || kind === 'agent-maker'`，不写
       *   `kind !== 'drafter'`。
       */
      /*
       * ★ 2026-11（D145）：判据换成**接入点**（`entries` 里有没有 `chat`），不再维护一份
       *   "能聊天的岗位名"白名单——加一条平台成员时不需要改这里。
       */
      if (!canChat(agent)) {
        sendJson(res, 400, {
          error:
            `「${agent.name}」不参与对话——它的接入点里没有「对话」` +
            `（平台自己发起的活不走聊天）。`,
          code: 'agent_no_chat',
        })
        return
      }
      const now = Date.now()
      /**
       * 这个对话额外带的 skill（可选）。
       *
       * 「新对话」那个下拉里，skill 有两种来路，这里是**第二种**：挂在某个执行者
       * 身上的 skill 走"选它 = 选那个人"（这时代码里什么都不用带，执行者自己就有）；
       * 而**没人挂的** skill 只能由对话自己带着——那是使用者的要求（"所有已安装的
       * skill 都要能选"），也是这个字段存在的唯一理由。
       *
       * ⚠️ 校验到"这条 skill 在这个 workspace 里真的存在"为止：不存在 ⇒ 400。
       *    接受一个不存在的 id 会让这个对话**每一轮**都少注一条 skill，而界面上
       *    看不出任何异常——那种"静默少给"是最难查的一类。
       * ⚠️ 去重：同一个 id 传两次不是错误，但存两遍会让注入逻辑看起来像有意的。
       */
      let skillIds: SkillId[] = []
      if (body.skillIds !== undefined) {
        if (!Array.isArray(body.skillIds)) {
          sendJson(res, 400, { error: 'skillIds 必须是数组', code: 'skill_ids_invalid' })
          return
        }
        const known = new Set(
          (await store.listSkills(workspaceId)).map((s) => s.id as string),
        )
        for (const raw of body.skillIds) {
          if (typeof raw !== 'string' || raw === '') {
            sendJson(res, 400, { error: 'skillIds 里只能是不为空的字符串', code: 'skill_ids_invalid' })
            return
          }
          if (!known.has(raw)) {
            sendJson(res, 400, {
              error: `skill 不存在（${raw}）`,
              code: 'skill_not_found',
            })
            return
          }
          if (!skillIds.includes(raw as SkillId)) skillIds.push(raw as SkillId)
        }
      }
      const conversation: Conversation = {
        id: ulid() as ConversationId,
        workspaceId,
        agentId: agent.id,
        skillIds,
        // ★ D220：`text === ''` ⇒ 空标题（未命名），由第一句话来命名
        title:
          typeof body.title === 'string' && body.title.trim() !== ''
            ? body.title.trim().slice(0, 200)
            : text === ''
              ? ''
              : titleFromText(text),
        workDir:
          typeof body.workDir === 'string' && body.workDir.trim() !== ''
            ? body.workDir.trim()
            : null,
        createdAt: now,
        updatedAt: now,
        lastTurnAt: null,
        turnCount: 0,
      }
      await store.insertConversation(conversation)
      /**
       * ★ D220：**没有第一句话就不跑任何 run**——只把这条 item 建出来。
       *   返回的 `turn` 是 `null`：前端据此进入"空对话"（标题显示未命名）。
       */
      if (text === '') {
        sendJson(res, 201, { conversation, turn: null, runId: null, failure: null })
        return
      }
      const out = await submitChatTurn(store, executor, conversation, agent, text, now, workRoot)
      sendJson(res, 201, out)
      return
    }

    // ── 一个对话的工作目录（聊天右栏底部那一栏）──
    //
    // 与「某次执行的工作目录」是同一个东西的两个入口：那边按 run 问，这边按对话
    // 问。后者必须存在，因为一个对话**可能还没有任何 run**（刚建起来，或第一句话
    // 就没跑起来），而它的目录属于**对话**、不属于某一条 run。
    //
    // 守卫、上限、Content-Type、CSP 全在 `workdir-files.ts` 与上面那两个
    // `sendWork*` 里——这条路由只负责回答"这个对话的目录是哪个"。
    const conversationFilesMatch = /^\/api\/conversations\/([^/]+)\/(files|file)$/.exec(path)
    if (req.method === 'GET' && conversationFilesMatch) {
      const id = conversationFilesMatch[1] as ConversationId
      const sub = conversationFilesMatch[2]
      const conversation = await store.getConversation(id)
      // 别的 workspace 的对话一律当"不存在"（404）——与上面那条同一口径。
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      /**
       * ★ 目录用 `resolveWorkDir` 算，与 `submitChatTurn` 出 run 时**同一个
       *   函数、同一套参数**。界面上显示的路径和它真正干活的路径必须是同一个：
       *   两处各算一次迟早分叉，而分叉的表现是"这一栏列的是别的目录里的东西"。
       *
       *   目录还不存在时（对话刚建、第一轮还没跑）`listWorkDir` 会返回
       *   `exists: false` + 空列表——界面据此说"这个目录还不存在"，而不是
       *   "什么都没有"。
       */
      const dir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      if (sub === 'files') {
        const agent = await store.getAgentById(conversation.agentId as Agent['id'])
        // ★ 分批第 40 批：三级解析 + 降级（原来 `agent?.runtimeKey ?? 'claude'` ⇒ 'default' 直接 500）
        const managed = await managedPathsOf(agent)
        await sendWorkDirListing(res, dir, url.searchParams.get('dir') ?? '', managed)
        return
      }
      await sendWorkFile(res, req, dir, url.searchParams.get('path') ?? '')
      return
    }

    /**
     * ── 上传文件到**这段对话的工作目录**（分批第 203 批）────────────────────
     *
     * 与沉淀那条**同一份实现**（`writeWorkDirUpload`）：只差落点——聊天落在 `uploads/`
     * （它没有 `material/` 这一层；agent 在自己的工作目录里 `ls` 就能看到）。
     * 两个目录名不同是刻意的：沉淀那边是"起草者读的依据"（要登记进素材索引），
     * 这边是"这一轮干活的附件"（谁用谁读，不需要索引）。
     */
    const chatUploadMatch = /^\/api\/conversations\/([^/]+)\/upload$/.exec(path)
    if (req.method === 'POST' && chatUploadMatch) {
      const id = decodeURIComponent(chatUploadMatch[1]!) as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const dir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      const raw = (await readJsonBody(req)) as { files?: unknown }
      const files = Array.isArray(raw?.files)
        ? raw.files
            .map((f) => f as { name?: unknown; base64?: unknown })
            .filter((f) => typeof f?.base64 === 'string')
            .map((f) => ({
              name: typeof f.name === 'string' ? f.name : 'file',
              base64: f.base64 as string,
            }))
        : []
      // 目录还不存在（这段对话还没跑过任何一轮）⇒ 先建出来，否则上传必然失败
      await mkdir(dir, { recursive: true }).catch(() => {})
      const up = await writeWorkDirUpload(dir, 'uploads', files)
      if (!up.ok) {
        sendJson(res, 400, { error: up.error, code: up.code })
        return
      }
      info(`上传附件（对话 ${conversation.id.slice(-8)}）：${up.files.length} 个文件 ${up.bytes} 字节`)
      sendJson(res, 200, { dir: 'uploads', files: up.files, bytes: up.bytes })
      return
    }

    // ── 一个对话：读 / 改名改目录 / 删 ──
    const conversationMatch = /^\/api\/conversations\/([^/]+)$/.exec(path)
    if (conversationMatch) {
      const id = conversationMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      // 别的 workspace 的对话一律当"不存在"（404）——与 `/api/issues`、`/api/runs` 同一口径。
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }

      if (req.method === 'GET') {
        /**
         * 回看一个对话：把每一轮连同**那一条 run 的结果**一起给出去。
         *
         * ══════════════════════════════════════════════════════════════════
         * 为什么由服务端拼，而不是让页面自己一轮一轮去拉
         * ══════════════════════════════════════════════════════════════════
         *
         * 智能体的回复不另存一份（它就是那条 run 的 messages，见 `ChatTurn`
         * 上面那段）。所以"回看整个对话"这件事，页面要么发 N 个请求
         * （一轮一个 `/api/runs/:id/messages`），要么由拿着全部数据的这边拼。
         *
         * N 个请求不只是慢：**并发拉 N 条 run 的消息，回来的顺序是不定的**，
         * 而聊天恰恰是**顺序就是内容**的那种界面——拼错了看不出是拼错，
         * 只觉得"它怎么答非所问"。
         *
         * 这里只拼**回看需要的那几样**（最后一段正文、状态、工具次数），
         * 不把 messages 整份塞进来：那是流式的活，界面在看"正在跑的那一轮"时
         * 走的是 SSE（与任务详情页同一套）。
         */
        const turns = await store.listChatTurns(id)
        const view = []
        for (const turn of turns) {
          if (!turn.runId) {
            view.push({ ...turn, output: null, status: null, toolCount: 0, durationMs: null })
            continue
          }
          const run = await store.getRun(turn.runId)
          /*
           * ★ D281：**回复**（`output`）是功能数据 ⇒ 读结果摘要；老 run 才回落流水。
           *   `toolCount` 是过程计数、只在流水里有——日志被清掉之后它归零，
           *   那是"过程正在被清理"的如实表现，不是丢数据。
           */
          const messages = await store.listRunMessages(turn.runId)
          let output: string | null = (await store.readRunOutcome(turn.runId))?.finalText ?? null
          let toolCount = 0
          for (const m of messages) {
            if (output === null && m.type === 'text' && m.content.trim() !== '') output = m.content
            if (m.type === 'tool_use') toolCount += 1
          }
          view.push({
            ...turn,
            output,
            status: run?.status ?? null,
            toolCount,
            // `Run` 上没有 durationMs（那是 AgentResult 上的），用两个时间戳算。
            durationMs:
              run?.startedAt && run.finishedAt ? run.finishedAt - run.startedAt : null,
          })
        }
        /**
         * 这个对话**实际**在哪个目录里跑。
         *
         * `conversation.workDir` 为 null 表示"让平台分配"，此时真正的目录是
         * 执行器按 subject 算出来的 `chat-<对话 id>`。这里**不去猜**：直接报
         * 最近那一轮 run 的真实 workDir，没有就报 null（界面显示"还没跑过"）。
         */
        const last = await store.lastChatTurnWithRun(id)
        const lastRun = last?.runId ? await store.getRun(last.runId) : null
        /**
         * ★ D256：**候选智能体**（工作目录 `agent-draft/<岗位名>/` 里那些，带校验结果）。
         * 界面拿它画聊天里那张卡片（名字 / 配套技能几条 / 能不能收 / 哪一条不对）。
         */
        let agentCandidates: Awaited<ReturnType<typeof readAgentCandidates>> = []
        /**
         * ★★ D255：**候选编排**（工作目录 `workflow-draft/<名字>/` 里那些，带校验结果）。
         *
         * 界面拿它画聊天里那张卡片（名字 / 几个人 / 能不能收 / 哪一条不对），
         * 和旧按钮一样是"按条件出现"，只是条件从"有没有一份 md"变成"有没有候选目录"。
         * ⚠️ 预检只是**省一次往返**：入库那一刻服务端会重新校验（不信任界面）。
         */
        let workflowCandidates: Awaited<ReturnType<typeof readCandidates>> = []
        /**
         * ★ D324：**候选技能**（工作目录 `skills-draft/<技能名>/` 里那些，带校验结果）。
         * 与上面那两份同一套：界面画卡片，入库那一刻服务端重新校验。
         */
        let skillCandidates: Awaited<ReturnType<typeof readSkillCandidates>> = []
        {
          const dir = resolveWorkDir({
            requested: conversation.workDir,
            subject: { type: 'conversation', id: conversation.id },
            fallbackId: conversation.id,
            workRoot,
          }).path
          agentCandidates = await readAgentCandidates(dir).catch(() => [])
          workflowCandidates = await readCandidates(dir, await workflowReferenceNames()).catch(
            () => [],
          )
          skillCandidates = await readSkillCandidates(dir).catch(() => [])
        }
        sendJson(res, 200, {
          conversation,
          turns: view,
          workDir: conversation.workDir ?? lastRun?.workDir ?? null,
          agentCandidates,
          workflowCandidates,
          skillCandidates,
        })
        return
      }

      if (req.method === 'PATCH') {
        const body = (await readJsonBody(req)) as { title?: unknown; workDir?: unknown }
        const patch: {
          title?: string
          workDir?: string | null
          updatedAt: number
        } = { updatedAt: Date.now() }
        if (typeof body?.title === 'string') {
          const title = body.title.trim()
          if (title === '') {
            // 空标题会让列表里出现一条**没有名字**的行，点都没法点。
            sendJson(res, 400, { error: '标题不能为空', code: 'title_required' })
            return
          }
          patch.title = title.slice(0, 200)
        }
        if (body?.workDir !== undefined) {
          if (body.workDir !== null && typeof body.workDir !== 'string') {
            sendJson(res, 400, { error: 'workDir 只能是字符串或 null' })
            return
          }
          const dir = typeof body.workDir === 'string' ? body.workDir.trim() : ''
          // ★ 明确区分两个意思：`null` = 「让平台分配」（回到 `chat-<对话 id>`），
          //   空串 = 调用方搞错了。收下空串会得到一个"设了但等于没设"的目录。
          if (typeof body.workDir === 'string' && dir === '') {
            sendJson(res, 400, {
              error: 'workDir 不能是空串。要回到平台分配就传 null。',
              code: 'workdir_empty',
            })
            return
          }
          patch.workDir = typeof body.workDir === 'string' ? dir : null
        }
        const next = await store.updateConversation(id, patch)
        if (!next) {
          sendJson(res, 404, { error: '对话不存在' })
          return
        }
        sendJson(res, 200, next)
        return
      }

      if (req.method === 'DELETE') {
        /**
         * ★ 分批第 61 批：删之前**先把工作目录算出来**（对话记录里可能没存 workDir，
         * 走与出 run 时同一个 `resolveWorkDir`），删完再顺手清掉它那份 CODEX_HOME
         * ——那份目录里有 auth.json 的真实 key 副本，实体删了不该留着。
         */
        const chatDir = resolveWorkDir({
          requested: conversation.workDir,
          subject: { type: 'conversation', id: conversation.id },
          fallbackId: conversation.id,
          workRoot,
        }).path
        const done = await store.deleteConversation(id)
        if (done) await forgetRuntimeConfig(chatDir)
        // ★ 说清"本来就没有"，而不是回 200 假装删成功：界面据此刷新列表，
        //   而一个静默成功的空操作会让人以为刚才那次点击没生效。
        sendJson(res, done ? 200 : 404, done ? { ok: true } : { error: '对话不存在' })
        return
      }

      sendJson(res, 405, { error: '这个地址只接受 GET / PATCH / DELETE' })
      return
    }

    /*
     * ══════════════════════════════════════════════════════════════════
     * 智能体生成者（D256）：候选 → 生成智能体
     * ══════════════════════════════════════════════════════════════════
     *
     * 与「编排生成者」（D255）同一张图纸：生成者把候选写成**存储的形状**
     * （`agent-draft/<岗位名>/`：`agent.json` + `instructions.md` + `skills/…`），
     * 平台预检、人点一下才入库。
     *
     *   GET  …/agent-candidates   预检（界面刷新用；对话详情里也带一份）
     *   POST …/agent-adopt        { dir } —— 校验 + 建智能体 + 把配套技能落成它的独有技能
     *
     * 旧的 `agent-draft.md`（岗位卡 md）/ `agent-commit`（解析 md 后落库）**已删除**：
     * 产物是目录，解析那一步不再需要（磁盘上老的 `agent-draft.md` 不动、也不再被读）。
     *
     * ⚠️ 只有「智能体生成者」的对话能入库（判据是**槽位表**，D154）。
     */
    const agentCandidatesMatch = /^\/api\/conversations\/([^/]+)\/agent-candidates$/.exec(path)
    if (req.method === 'GET' && agentCandidatesMatch) {
      const id = agentCandidatesMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const dir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      sendJson(res, 200, { candidates: await readAgentCandidates(dir) })
      return
    }

    const agentAdoptMatch = /^\/api\/conversations\/([^/]+)\/agent-adopt$/.exec(path)
    if (req.method === 'POST' && agentAdoptMatch) {
      const id = agentAdoptMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const makerSlots = await loadSlotTable(store, workspaceId)
      const makerAgentId = makerSlots['agent-maker'] ?? null
      if (makerAgentId === null || (conversation.agentId as string) !== makerAgentId) {
        sendJson(res, 400, {
          error: '只有「智能体生成者」的对话能生成智能体（这条对话的执行者不是它）',
          code: 'agent_adopt_not_maker',
        })
        return
      }
      const body = (await readJsonBody(req)) as { dir?: unknown }
      const dirName = typeof body?.dir === 'string' ? body.dir : ''
      if (dirName.trim() === '') {
        sendJson(res, 400, { error: '需要 dir（候选目录名）', code: 'agent_candidate_required' })
        return
      }
      const workDir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      const candidate = await readAgentCandidate(workDir, dirName)
      /*
       * 同名不覆盖：覆盖一条已有的智能体会连带它的记忆/技能一起换掉（风险不对等），
       * 所以这里只如实 409 并**说清怎么办**（改名，或先删旧的）。
       */
      const taken = await duplicateNameOf(store, workspaceId, candidate.name, null)
      if (taken !== null) {
        sendJson(res, 409, {
          error:
            `已经有同名的智能体「${candidate.name}」（${taken}）。名字要唯一——` +
            '给这个岗位改个名，或者先删掉旧的那条。',
          code: 'agent_name_taken',
        })
        return
      }
      // 运行时：候选里写的值过与 `POST /api/agents` **同一关**（未知 runtime 当场 400）
      const runtime = await resolveRuntimeKey(candidate.runtimeKey)
      if (!runtime.ok) {
        sendJson(res, 400, { error: runtime.error, code: 'runtime_unknown' })
        return
      }
      const adopted = await adoptAgentCandidate({
        store,
        workDir,
        dir: dirName,
        workspaceId,
        runtimeKey: runtime.runtimeKey,
      })
      if (!adopted.ok) {
        if (adopted.reason === 'invalid') {
          sendJson(res, 400, {
            error: '这条候选还收不了',
            code: 'agent_candidate_invalid',
            problems: adopted.candidate.problems,
            candidate: adopted.candidate,
          })
        } else {
          sendJson(res, 500, { error: adopted.message, code: 'agent_adopt_failed' })
        }
        return
      }
      info(
        `生成智能体「${adopted.agent.name}」（独有技能 ${adopted.exclusiveNames.length} 条）` +
          `——来源：对话 ${conversation.id.slice(-8)}`,
      )
      // 界面跟着数据走：会话详情里的候选清单要在下一次打开时消失（目录已被收走？不——目录留着，
      // 只是同名会被拒；所以这里不改磁盘，只回结果）
      sendJson(res, 201, { agent: adopted.agent, exclusiveNames: adopted.exclusiveNames })
      return
    }

    /*
     * ══════════════════════════════════════════════════════════════════
     * 编排生成者（D255）：候选 → 收进编排库
     * ══════════════════════════════════════════════════════════════════
     *
     * 使用者定调：「在聊天的工作目录生成**存储的格式**，等人点确认后再入库」
     * ＋「点「收进编排库」→ **直接保存，进入编辑编排页面**（如果有同名，要提示是否覆盖）」。
     *
     * 所以只有两条路：
     *
     *   GET  …/workflow-candidates   预检（界面刷新用；对话详情里也带一份）
     *   POST …/workflow-adopt        { dir, overwrite?, existingId? } —— 校验 + 搬目录 + 补字段
     *
     * 旧的 `workflow-draft`（草稿 md）/ `workflow-commit`（解析 md 后落库）**已删除**：
     * 产物是目录，解析那一步不再需要（旧的 `workflow-draft.md` 文件在磁盘上不动）。
     *
     * ⚠️ 只有「编排生成者」的对话能入库：别的 agent 往工作目录里放一个同名目录不是
     *   "生成编排"，这条接口不替它背书（与岗位卡同一条）。
     */
    const wfCandidatesMatch = /^\/api\/conversations\/([^/]+)\/workflow-candidates$/.exec(path)
    if (req.method === 'GET' && wfCandidatesMatch) {
      const id = wfCandidatesMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const dir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      sendJson(res, 200, { candidates: await readCandidates(dir, await workflowReferenceNames()) })
      return
    }

    const wfAdoptMatch = /^\/api\/conversations\/([^/]+)\/workflow-adopt$/.exec(path)
    if (req.method === 'POST' && wfAdoptMatch) {
      const id = wfAdoptMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      // ★ 只有编排生成者的对话能入库（判据是**槽位表**，D154）
      const wfSlots = await loadSlotTable(store, workspaceId)
      const makerId = wfSlots['workflow-maker'] ?? null
      if (makerId === null || (conversation.agentId as string) !== makerId) {
        sendJson(res, 400, {
          error: '只有「编排生成者」的对话能收编排（这条对话的执行者不是它）',
          code: 'workflow_adopt_not_maker',
        })
        return
      }
      const body = (await readJsonBody(req)) as {
        dir?: unknown
        overwrite?: unknown
        existingId?: unknown
      }
      const dirName = typeof body?.dir === 'string' ? body.dir : ''
      if (dirName.trim() === '') {
        sendJson(res, 400, { error: '需要 dir（候选目录名）', code: 'workflow_candidate_required' })
        return
      }
      const workDir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      /*
       * 同名冲突：**由界面先问人**（用户拍板"如果有同名，要提示是否覆盖"），
       * 所以这里只负责在"没带上覆盖意图"时如实 409，并给出现有那条的 id/name。
       */
      const candidate = await readCandidate(workDir, dirName, await workflowReferenceNames())
      const sameName = workflows.find(
        (w) => w.workspaceId === workspaceId && w.name.trim() === candidate.name.trim(),
      )
      const overwrite = body.overwrite === true
      const existingId = typeof body.existingId === 'string' ? body.existingId : undefined
      if (sameName !== undefined && !(overwrite && existingId === sameName.id)) {
        sendJson(res, 409, {
          error: `库里已有一条同名编排「${sameName.name}」`,
          code: 'workflow_name_taken',
          existing: { id: sameName.id, name: sameName.name },
        })
        return
      }
      const adopted = await adoptCandidate({
        dataDir: options.dataDir,
        workDir,
        dir: dirName,
        workspaceId,
        conversationId: conversation.id,
        // ★ D277：入库时也按"两池"校验，否则"用库里现成的人"会被 400（与预检同一口径）
        availableAgentNames: await workflowReferenceNames(),
        ...(await bundledMaterialVersion('orchestration').then((v) =>
          v === undefined ? {} : { apiVersion: v },
        )),
        ...(overwrite && existingId !== undefined ? { existingId } : {}),
      })
      if (!adopted.ok) {
        if (adopted.reason === 'invalid') {
          sendJson(res, 400, {
            error: '这条候选还收不了',
            code: 'workflow_candidate_invalid',
            problems: adopted.candidate.problems,
            candidate: adopted.candidate,
          })
        } else {
          sendJson(res, 500, { error: adopted.message, code: 'workflow_adopt_failed' })
        }
        return
      }
      // 内存里的清单跟着数据走（覆盖 = 换掉那一条，新建 = 加一条）
      const idx = workflows.findIndex((w) => w.id === adopted.workflow.id)
      if (idx >= 0) workflows[idx] = adopted.workflow
      else workflows.push(adopted.workflow)
      await saveWorkflow(options.dataDir, adopted.workflow)
      sendJson(res, 201, { workflow: adopted.workflow })
      return
    }

    /*
     * ── 技能生成者：候选技能（D324）──
     *
     * 与「候选编排」同一套形状（D255）：生成者把候选写成**存储的形状**（聊天工作目录
     * `skills-draft/<技能名>/`），人看过之后点一次按钮才入库。
     *
     *   GET  …/skill-candidates   预检（界面刷新用；对话详情里也带一份）
     *   POST …/skill-adopt        { dir, overwrite?, existingId? } —— 校验 + 落库 + git
     *
     * ⚠️ 只有「技能生成者」的对话能入库（判据是**槽位表**，与智能体生成者/编排生成者同一条）：
     *   别的 agent 往工作目录里放一个同名目录不是"生成技能"，这条接口不替它背书。
     */
    const skillCandidatesMatch = /^\/api\/conversations\/([^/]+)\/skill-candidates$/.exec(path)
    if (req.method === 'GET' && skillCandidatesMatch) {
      const id = skillCandidatesMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const dir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      sendJson(res, 200, { candidates: await readSkillCandidates(dir) })
      return
    }

    const skillAdoptMatch = /^\/api\/conversations\/([^/]+)\/skill-adopt$/.exec(path)
    if (req.method === 'POST' && skillAdoptMatch) {
      const id = skillAdoptMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const skillSlots = await loadSlotTable(store, workspaceId)
      const makerId = skillSlots['drafter'] ?? null
      if (makerId === null || (conversation.agentId as string) !== makerId) {
        sendJson(res, 400, {
          error: '只有「技能生成者」的对话能收技能（这条对话的执行者不是它）',
          code: 'skill_adopt_not_maker',
        })
        return
      }
      const body = (await readJsonBody(req)) as {
        dir?: unknown
        overwrite?: unknown
        existingId?: unknown
      }
      const dirName = typeof body?.dir === 'string' ? body.dir : ''
      if (dirName.trim() === '') {
        sendJson(res, 400, { error: '需要 dir（候选目录名）', code: 'skill_candidate_required' })
        return
      }
      const workDir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      const candidate = await readSkillCandidate(workDir, dirName)
      // 技能库没有"常驻清单"（列表每次从 store 读），所以同名只在这里查一次
      const skillsNow = await store.listSkills(workspaceId)
      const sameName = skillsNow.find(
        (it) => it.workspaceId === workspaceId && it.name.trim() === candidate.name.trim(),
      )
      const overwrite = body.overwrite === true
      const existingId = typeof body.existingId === 'string' ? body.existingId : undefined
      /*
       * 同名分两种，处置不同（都是从 D80 那条"安装的是外部内容、平台不碰"读出来的）：
       *   · 同名的是一条**安装来的**技能 ⇒ 不许覆盖，请换名字（否则会把外部内容就地改掉）；
       *   · 同名的是一条**你自己的**技能 ⇒ 先问人，再按 `existingId` 原地替换（换内容不换身份）。
       */
      if (sameName !== undefined && sameName.source !== 'mine') {
        sendJson(res, 409, {
          error: `库里已有一条同名的技能「${sameName.name}」（${sameName.source === 'local' ? '从本地装的' : '从远端装的'}），平台不覆盖外部内容`,
          code: 'skill_name_installed',
          existing: { id: sameName.id, name: sameName.name, source: sameName.source },
        })
        return
      }
      if (sameName !== undefined && !(overwrite && existingId === (sameName.id as string))) {
        sendJson(res, 409, {
          error: `库里已有一条同名技能「${sameName.name}」`,
          code: 'skill_name_taken',
          existing: { id: sameName.id, name: sameName.name, source: sameName.source },
        })
        return
      }
      const adopted = await adoptSkillCandidate({
        store,
        dataDir: options.dataDir,
        workDir,
        dir: dirName,
        workspaceId,
        conversationId: conversation.id,
        skillsMineRoot,
        scratchDir: join(options.dataDir, 'tmp'),
        ...(overwrite && existingId !== undefined ? { existingId } : {}),
      })
      if (!adopted.ok) {
        if (adopted.reason === 'invalid') {
          sendJson(res, 400, {
            error: '这条候选还收不了',
            code: 'skill_candidate_invalid',
            problems: adopted.candidate.problems,
            candidate: adopted.candidate,
          })
        } else if (adopted.reason === 'exec_check') {
          sendJson(res, 400, {
            error:
              `机械定检没过（${adopted.items.length} 项），这些都是确定性问题，改好再入库：` +
              adopted.items.map((it) => `${it.target}：${it.detail}`).join('；'),
            code: 'exec_check_failed',
            items: adopted.items,
          })
        } else {
          sendJson(res, 400, { error: adopted.message, code: 'invalid_skill' })
        }
        return
      }
      info(`技能生成者：${adopted.skill.name} 入库（${adopted.checkNote}）`)
      sendJson(res, 201, { skill: adopted.skill, versioning: adopted.versioning })
      return
    }

    // ── 说一轮 ──
    const turnsMatch = /^\/api\/conversations\/([^/]+)\/turns$/.exec(path)
    if (turnsMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '这个地址只接受 POST' })
        return
      }
      const id = turnsMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const body = (await readJsonBody(req)) as { text?: unknown; quotedTurns?: unknown }
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      if (text === '') {
        sendJson(res, 400, { error: '缺少 text', code: 'text_required' })
        return
      }
      /*
       * ★ D320：这一轮**引用的素材**（别的对话里的若干轮）。校验在这里一次做足：
       *   对话要在、轮次要在、不许引用自己、数量有上限——每一种都点名说清是哪一条
       *   （"引用的素材没带上"这种含糊的错，界面上没法处理）。
       */
      const quoted = await resolveQuotedTurns(store, workspaceId, conversation.id, body?.quotedTurns)
      if (!quoted.ok) {
        sendJson(res, 400, { error: quoted.error, code: quoted.code })
        return
      }
      // 执行者可能在这中间被删掉了。**这时候要说清是哪一步坏了**，而不是
      // 静默换一个人接着聊——那会让上文与新 agent 的指令混在一起。
      const agent = await store.getAgentById(conversation.agentId)
      if (!agent) {
        sendJson(res, 409, {
          error: '这个对话的执行者已经被删掉了。换一个执行者要新建对话：' +
            '上文的延续是那个 CLI 的会话，换人接不上。',
          code: 'agent_gone',
        })
        return
      }
      const out = await submitChatTurn(
        store,
        executor,
        conversation,
        agent,
        text,
        Date.now(),
        workRoot,
        {
          // ★ D320：引用的素材（已在上面的 `resolveQuotedTurns` 校验过）
          quotedTurns: quoted.refs,
          // ★ D273：现场清单/资料写失败要说得出来（静默失败是本仓库最防的一类）
          log: { info: (m) => info(m), warn: (m) => warn(m) },
        },
      )
      if (out.failure === 'no_capacity') {
        res.setHeader('retry-after', String(Math.ceil((out.retryAfterMs ?? 2000) / 1000)))
        sendJson(res, 429, out)
        return
      }
      if (out.failure === 'error') {
        sendJson(res, 500, out)
        return
      }
      sendJson(res, 202, out)
      return
    }

    /**
     * ══════════════════════════════════════════════════════════════════
     * 「整理成记忆」（分批第 243 批）
     * ══════════════════════════════════════════════════════════════════
     *
     * 使用者：「类似沉淀技能一样，分析整段对话，然后整理出要添加的记忆」。
     *
     * 所以这里起一条**分析 run**（`subject.type: 'memory-tidy'`，不在闭环里）：
     *   ① 平台把整段对话落成 `transcript.md`（写进这条对话专用的分析小屋）；
     *   ② 让这个对话的**执行者本人**读——它最知道自己在乎什么，而且它只用读文本，
     *      不需要接着聊（**不 resume**：新开一个会话，免得把"整理"与"接着聊"混起来）；
     *   ③ 它只吐一个 JSON 数组；平台解析成候选，**摆给人勾**——写进记忆的仍然只有人
     *      按下那一下（铁律：只有人能写）。
     *
     * 为什么不做成"把我说过的话列出来让人勾"（第 240 版）：原话多半是"这次"的话，
     * 勾了也不是经验；而真正值得记的那句常常夹在长段消息里，还得人自己再读一遍。
     */
    const tidyMatch = /^\/api\/conversations\/([^/]+)\/memory-tidy(?:\/([^/]+))?$/.exec(path)
    if (tidyMatch) {
      const conversationId = decodeURIComponent(tidyMatch[1]!) as ConversationId
      const tidyRunId = tidyMatch[2] === undefined ? null : decodeURIComponent(tidyMatch[2])
      const conversation = await store.getConversation(conversationId)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }

      /** 这个对话的分析小屋：按 subject 自动分配（`<workRoot>/memory-tidy-<对话 id>`）。 */
      const tidyDir = resolveWorkDir({
        workRoot,
        subject: { type: 'memory-tidy', id: conversationId as string },
        fallbackId: conversationId as string,
      }).path

      // ── 读结果：轮询这条用（跑着 ⇒ 只说状态，跑完 ⇒ 给解析出来的候选）──
      if (req.method === 'GET' && tidyRunId !== null) {
        const run = await store.getRun(tidyRunId as RunId)
        if (
          !run ||
          run.workspaceId !== workspaceId ||
          run.subject.type !== 'memory-tidy' ||
          run.subject.id !== (conversationId as string)
        ) {
          sendJson(res, 404, { error: `整理任务不存在（${tidyRunId}）` })
          return
        }
        if (!isTerminalRunStatus(run.status)) {
          sendJson(res, 200, { status: run.status, candidates: null, dropped: [], parsed: false })
          return
        }
        const messages = await store.listRunMessages(run.id)
        /**
         * 核对出处要用**人说过的话**（分批第 244 批）：候选里 `from` 那段原话必须能在
         * 某一句人的发言里找到，否则标成"对不上"（界面默认不勾）。
         */
        const humanTexts = (await store.listChatTurns(conversationId)).map((t) => t.userText)
        /**
         * ★ 分批第 248 批：把**这段对话的对象**（标题）也交给解析器——候选正文里出现了
         *   标题里的专名，就标成"只对这次成立"（界面默认不勾）。
         *   使用者两次打回的都是这种：调研 Distilly 的对话里整理出「Distilly 本体就是一个 Skill」。
         */
        // ★ D281：终稿是功能数据（结果摘要）——`messages` 只剩下面 `transcript` 那份全文要用
        const parsed = parseTidyOutput((await finalTextOf(run.id)) ?? '', humanTexts, [
          conversation.title,
          ...humanTexts.slice(0, 1),
        ])
        /**
         * ★ 分批第 250 批：**已经记过的不必再记一次**（使用者："如果之前这项对话有被保存过，
         *   还可以被重复保存吗？"）。这里逐条比对这条对话那个智能体现有的记忆，比中的标出来
         *   ——界面上默认不勾、写一句"已经记过了"。
         *
         * ⚠️ 只比对**这个对话的执行者**：整理出来的记忆本来就是写给它的。
         */
        const owner = await store.getAgentById(conversation.agentId)
        const existing = owner ? await listActiveMemory(store, workspaceId, owner.id) : []
        /** 把"它说的旧原文"解析成库里的 id（多对少、少对多都如实返回）。 */
        const resolveOld = (texts: readonly string[]): MemoryEntry[] => {
          const out: MemoryEntry[] = []
          for (const t of texts) {
            const hit = findDuplicateMemory(existing, t)
            if (hit !== null && !out.some((e) => (e.id as string) === (hit.id as string))) out.push(hit)
          }
          return out
        }
        const candidates = parsed.candidates.map((c) => {
          const hit = c.text === '' ? null : findDuplicateMemory(existing, c.text)
          /**
           * ★ 分批第 251/260 批：它也可能会说"我想把某几条旧的换成这版"（`replaces` = 旧原文，
           *   一条或几条）。平台**核对**那些原文真的存在（逐字、空白归一）⇒ 解析成 id；
           *   对不上的部分如实告诉界面（"它想替换的那条没找到"）。
           */
          const replaced = resolveOld(c.replaces)
          /**
           * ★ 分批第 260 批：**删除建议**（`forget`）——同样先核对旧条目真的存在。
           *   对不上 ⇒ `forgetId` 为空，界面显示"它建议忘掉的那条没找到"（不写库）。
           */
          const forgot = c.forget === null ? null : findDuplicateMemory(existing, c.forget)
          /**
           * ★ 分批第 252 批（使用者提的做法）：**按"人的原话"查重**。
           *
           * 中文改写之间的字符重合度太低（同义句子 0.17–0.53，与"完全不同"的那一对重合），
           * 按正文查重挡不住"三次整理、三套措辞"。但 `from` 必须**逐字抄自对话**——
           * 同一句话在三次整理里是**同一串字符**。所以拿它当键：
           * 这句原话已经产出过条目 ⇒ 标出来、界面默认不勾。
           *
           * ⚠️ 只标、不硬丢：一句人可以同时说两件事（"用 pnpm，测试前先 git status"），
           *    那两条都该留。
           */
          const sameSource = c.from === null ? [] : findBySource(existing, c.from)
          return {
            ...c,
            alreadyExists: hit !== null,
            existingId: hit === null ? null : hit.id,
            replacesIds: replaced.map((e) => e.id as string),
            replacesTexts: replaced.map((e) => e.text),
            forgetId: forgot === null ? null : (forgot.id as string),
            forgetText: forgot === null ? null : forgot.text,
            sameSourceCount: sameSource.length,
            sameSourceTexts: sameSource.map((e) => e.text),
          }
        })
        sendJson(res, 200, {
          status: run.status,
          candidates,
          dropped: parsed.dropped,
          parsed: parsed.parsed,
          failure: run.failureReason ?? null,
        })
        return
      }

      if (req.method !== 'POST' || tidyRunId !== null) {
        sendJson(res, 405, { error: '这个地址只接受 POST（读结果用 GET .../memory-tidy/<runId>）' })
        return
      }

      /**
       * ★ 分批第 244 批：整理 run 用**平台内置的「记忆整理者」**（使用者要求：
       *   「要和沉淀技能一样，也有一个智能体显示在智能体页面列表中，方便我查看其 prompt」）。
       *
       * 第一版借的是**这段对话的执行者**：于是"挑记忆"这件事的规矩藏在代码里，
       * 使用者看不见也改不了；而它挑出来的东西还会被当成"那个执行者自己挑的"。
       * 现在与起草者同一条路：内置智能体，可见、可编辑、可「恢复成默认值」。
       *
       * ⚠️ 找不到就地补一条（启动时已经对过账；这里是兜底——它是平台自己的东西，
       *    自愈比拦下使用者更对，与起草者那条同一个理由）。
       */
      /**
       * ⚠️ **每次都先对一次账**（不只是"找不到才补"）：内置整理者的规矩（该记什么、
       *   要泛化）就是它的身份，而身份写在 store 里。平台升级了默认规矩、老工作区却
       *   还在用旧的那份——第 248 批就撞过：代码/测试/文档都改了，整理出来的东西
       *   还是老样子，因为**没有一条路把新规矩送进去**。`ensureBuiltinMemoryTidy`
       *   内部是幂等的（使用者自己改过的一字不动），所以每次跑一遍是安全的。
       */
      await ensureBuiltinMemoryTidy(store, workspaceId)
      const tidyAgent = await platformMemberOf(store, workspaceId, 'memory-tidy')
      const agent = tidyAgent
      if (!agent) {
        sendJson(res, 500, {
          error: '内置的「记忆整理者」不在，也没能补上——重启 daemon 再试。',
          code: 'tidy_agent_missing',
        })
        return
      }

      /**
       * ★ 分批第 245 批：记忆功能关着 ⇒ 没有「整理成记忆」（界面不给按钮，接口也拒——
       *   按钮是第一道，不是唯一一道）。
       */
      if (req.method === 'POST' && !memoryEnabledOf(await store.getAgentById(conversation.agentId))) {
        sendJson(res, 409, { error: MEMORY_DISABLED_MESSAGE, code: 'memory_disabled' })
        return
      }

      // 已经在分析 ⇒ 直接把那条 run 交回去（重复点两下不该起两条 run，也不该报错）
      const all = await store.listRuns({ workspaceId, limit: 5_000 })
      const running = all.items.find(
        (r) =>
          r.subject.type === 'memory-tidy' &&
          r.subject.id === (conversationId as string) &&
          !isTerminalRunStatus(r.status),
      )
      if (running) {
        sendJson(res, 200, { tidyRunId: running.id, reused: true })
        return
      }

      // ── 整段对话（人说的 + 它回的，逐字）──
      const turns = await store.listChatTurns(conversationId)
      if (turns.length === 0) {
        sendJson(res, 400, {
          error: '这段对话还没有内容可整理（先聊几句再整理）。',
          code: 'empty_conversation',
        })
        return
      }
      const tidyTurns = []
      for (const turn of turns) {
        let output: string | null = null
        if (turn.runId) {
          // ★ D281：每轮的输出就是那条 run 的终稿（结果摘要），不再读流水
          const text = await finalTextOf(turn.runId)
          output = text === null || text.trim() === '' ? null : text
        }
        tidyTurns.push({ seq: turn.seq, userText: turn.userText, output })
      }
      const transcript = renderTidyTranscript({
        title: conversation.title,
        agentName: agent.name,
        turns: tidyTurns,
      })
      await mkdir(tidyDir, { recursive: true })
      await writeFile(join(tidyDir, MEMORY_TRANSCRIPT_FILE), transcript.text, 'utf8')
      /**
       * ★ 分批第 251 批：**把"它已经记住的"也交给分析 run**。
       *
       * 使用者同一段对话整理三次 ⇒ 21 条里三批几乎是同一件事换着说法。根因不是"没查重"，
       * 而是分析那一轮**只看得到对话**：它每次从头挑一遍，当然挑出同一批。
       * 机械查重救不了中文改写（实测同义句的 bigram Dice 只有 0.17–0.53，与"完全不同"
       * 的那一对重合），所以语义判断只能交给它——而它得先知道有什么。
       */
      await writeFile(
        join(tidyDir, MEMORY_EXISTING_MEMORY_FILE),
        renderExistingMemory(await listActiveMemory(store, workspaceId, agent.id)),
        'utf8',
      )

      const newRunId = ulid() as RunId
      const outcome = await executor.submit({
        runId: newRunId,
        kind: 'execute',
        agentRef: {
          id: agent.id,
          name: agent.name,
          // ★ 2026-11（D111）：快照组装后指令
          instructions: effectiveInstructions(agent),
        },
        /**
         * ⚠️ **不带技能**：这一轮要读的是 `transcript.md`，不是工作目录里的材料；
         *    注入技能只会把这些东西一起塞进上下文，对"挑出该记的句子"没有帮助。
         */
        skills: [],
        subject: { type: 'memory-tidy', id: conversationId as string },
        prompt: buildTidyPrompt(),
        workDir: tidyDir,
        limits: { maxTurns: null, timeoutMs: null },
        // `null` = 这一次明确不自动审（整理不是任务，没有什么可审的）
        /*
         * ⚠️ 2026-11（D125）：这里原来是 `reviewerAgentId: null`（"这一次明确不自动审"，
         *   协议三态里那一个）。审核 run 退场 ⇒ 没有任何自动审核会被派生，这条声明不再需要。
         */
      })
      if (outcome.kind === 'rejected') {
        res.setHeader('retry-after', String(Math.ceil((outcome.retryAfterMs ?? 2000) / 1000)))
        sendJson(res, 429, {
          error: '没有空闲的执行位（同时能跑的 run 有上限），整理没有开始。稍后再试。',
          code: 'no_capacity',
        })
        return
      }
      sendJson(res, 202, {
        tidyRunId: newRunId,
        turns: transcript.included,
        skipped: transcript.skipped,
      })
      return
    }

  /**
   * ★ 分批第 71 批：`POST /api/runs` 的那一整套校验与提交抽成**只返回结果、不写 HTTP**
   * 的函数——因为新加的 `POST /api/task` 必须走**同一套**判据（组展开、INV-1、审核者、
   * 动作白名单、skill 解析）。复制一份的话两条路迟早分叉，而分叉的表现是
   * 「页面上被拦住、API 这边放过去了」。
   *
   * 改动方式是刻意的**零逻辑改动**：原来写 `res` 的两处改成记录，判断顺序、
   * 状态码、每一句文案全部原封不动（那些文案都是踩过坑才写出来的）。
   */
  async function submitRunRequest(body: SubmitRunRequest): Promise<{
    status: number
    body: unknown
    headers: Array<[string, string]>
  }> {
    const out = { status: 202, body: undefined as unknown, headers: [] as Array<[string, string]> }
    const reply = (status: number, payload: unknown): void => {
      out.status = status
      out.body = payload
    }
    await (async (): Promise<void> => {
      // `workDir` 从 D27 起是**可选**的：缺省由 daemon 按任务自动分配。
      // 这个校验漏改过一次，症状是"页面不填目录就提交不了"——而那正是 D27
      // 要消除的动作。
      if (typeof body?.runId !== 'string' || body.runId === '') {
        reply(400, { error: '缺少 runId' })
        return
      }

      /*
       * ⚠️ 2026-11（S3）：这里原来是**智能体组展开**——带 `groupId` 时，把组展开成
       *   `agentRef`（执行者由组决定）与 `reviewerAgentId`，组必须存在、启用、
       *   形态合法（恰好 1 执行 + 1 审核），`agentRef` 与组的执行者不一致则拒。
       *
       *   **组退场** ⇒ 整段删。`SubmitRunRequest.groupId` 也没有了：派活只需
       *   `agentRef`，而"谁审"这件事在 D125 就已经不存在了。
       *
       *   ⚠️ 那段展开有三条做法值得留（都是踩出来的）：
       *   · **在写入之前展开**（而不是执行时现查）——组可能在这之间被删掉/改坏；
       *   · **矛盾的意图要拒，不要猜**（"选了组又手动指定别人执行"）；
       *   · **报错要点名**："组里有 2 个执行者"没有主语时，使用者不知道自己该去改
       *     哪一个（真机上有人回过"我哪来的组"）。
       */

      /*
       * ⚠️ 2026-11（D125）：这里原来是两段围着"谁审"转的**写入前校验**——
       *
       *   · **INV-1（reviewer ≠ executor）**：`kind:'review'` 的 run 不许由被审那条 run
       *     的 agent 自己来审（否则"审核退化成自我确认"，S1 整个闭环是假的）。
       *     它守的那个洞很值得记住：这个不变量在 domain 里实现好了、注释也写明
       *     "校验放在 run 创建时、写入之前"，**但那个调用点从来没被接上**——
       *     `assertReviewerDistinct` 在全仓只有它自己的测试在引用。
       *   · **`reviewerAgentId` 的三态校验**（不存在 / 不是 reviewer 角色 / 与执行者
       *     同一个，三种坏值各自点名，因为三种对应的改法不同）。
       *
       *   审核 run 退场 ⇒ "谁审"这件事没有了，两段删。`assertReviewerDistinct` 与
       *   `review/distinct.ts` 本身也随 S3（智能体组退场）一起走。
       */

      // ⚠️ 2026-11（D123）：这里原来有整整一段「任务级动作配置」的校验——三条判据
      //    （只对执行 run 有意义 / 每个动作都得来自已安装工具包 / 这一次得有审核者
      //    否则配置没有落点），外加 `parseAllowedActions` / `parseActionParams` 两轮解析。
      //    动作能力退场之后 `SubmitRunRequest` 上已经没有这两个字段，整段删掉。
      //
      /*
       * ⚠️ 2026-11（D124）：这里原来是 `maxReworks` 的**早拒**（`0`–`100` 的整数或
       *   `null` = 无限）。它当年留在这一段的理由值得记住：一个 `-1` 或 `99` 若畅通
       *   无阻地进了执行器，"最多再烧几次 CLI 的钱"就没有可拒的时机了。
       *   返工退场 ⇒ 这条预算不存在，整段删掉；请求里带这个键现在是**不认识的字段**
       *   （`SubmitRunRequest` 上已经没有它）。
       */

      // ★ 解析 skill（见 SubmitRunRequest.skills 的说明）。
      //
      //   省略 ⇒ 按该 agent 的配置解析；显式给了就用给的。
      //   显式给空数组而 agent 明明配了 skill ⇒ **警告**，因为那几乎一定是
      //   调用方漏了，而它的后果是"用裸模型跑审核"——正常完成、结果不对。
      let skills = body.skills
      if (skills === undefined || skills.length === 0) {
        const agent = await store.getAgentById(body.agentRef.id as Agent['id'])
        // ★ 2026-11（D111）：按 agent 配置解析 = 共享（skillIds）∪ 独有（目录文件），
        //   与聊天/审核/返工同一份（`agent-injectable-skills.ts`）。
        const configured = agent
          ? await loadInjectableSkills(store, skillSourcesOfAgent(agent))
          : []
        if (skills !== undefined && configured.length > 0) {
          warn(
            `run ${body.runId} 显式传了空 skills，但 agent ${agent?.name ?? body.agentRef.id} ` +
              `配了 ${configured.length} 个 skill。如果这不是有意的，检查调用方是否漏了 skills。`,
          )
        }
        if (skills === undefined) {
          skills = configured
          if (skills.length > 0) {
            info(`run ${body.runId} 按 agent 配置解析到 ${skills.length} 个 skill`)
          }
        }
      }

      // ★ 流分析看不出上面那段已保证非空（undefined 分支在块内赋值了），显式收口。
      const resolvedSkills = skills ?? []
      const outcome = await executor.submit({ ...body, skills: resolvedSkills })
      if (outcome.kind === 'rejected') {
        // 取不到槽位就不返回 202——让页面稍后重试（FR-RUNTIME-04）
        out.headers.push(['retry-after', String(Math.ceil(outcome.retryAfterMs / 1000))])
        reply(429, outcome)
        return
      }
      reply(202, outcome)
      return
    })()
    return out
  }

  /**
   * ══════════════════════════════════════════════════════════════════
   * 定时任务的触发链（2026-11）
   * ══════════════════════════════════════════════════════════════════
   *
   * 到点要做的事，与「新建任务」页面提交的那次**同构**（判据见 NewTaskForm）：
   *   渲染模板 → 建 issue（第一行当标题）→ `submitRunRequest`（组展开/校验/起进程
   *   全部复用，**一个覆盖字段都不带**——省略 = 跟随组/执行者的长期配置）。
   *
   * 与手动提交的差别只有三处：
   *   ① 任务文本是模板（触发时算好 {{date}} 等变量再渲染）；
   *   ② 无人值守：上次触发还在跑 ⇒ **跳过本次**（protect 是保险丝，这里是
   *      明确行为——跳过要留痕，所以记 `skipped` 记录而不是什么都不说）；
   *   ③ 每次触发写一条记录（时间 / issue / runId / 状态），供定时任务页索引，
   *      点开跳任务页那次 run。
   *
   * ⚠️ 失败不留尾巴：建 issue 成功但提交 run 失败（组/执行者被删、组形态被改坏）
   *   也要把 issue 留着（使用者能在任务页看到"它到点建了个任务但没跑起来"，
   *   比"连 issue 都没有"好——那会让人以为它根本没到点）。状态记 `failed`。
   */
  async function fireSchedule(s: Schedule): Promise<void> {
    const now = Date.now()

    // ── 上次触发还在跑 → 跳过（无人值守下的明确行为，留痕）──
    //   last 顺带留给下面「resume 续上次那间屋子」用（同一句读盘）
    let lastRun: Run | null = null
    if (s.lastRunId) {
      lastRun = await store.getRun(s.lastRunId)
      if (lastRun && !isTerminalRunStatus(lastRun.status)) {
        pushScheduleRecord(s, {
          triggeredAt: now,
          runId: null,
          issueId: null,
          status: 'skipped',
          note: '上次触发仍在进行，本次跳过',
        })
        s.updatedAt = now
        await saveSchedule(options.dataDir, s)
        return
      }
    }

    const runId = ulid() as RunId
    const prompt = renderScheduleTask(
      s.taskText,
      scheduleVarsFor(now, s.triggerCount + 1, runId, s.lastRunId),
    )

    try {
      /*
       * 执行者：**只能是一个具体的 agent**。
       *
       * ⚠️ 2026-11（S3）：这里原来还分"组 → 组的执行者"那一档（定时任务可以挂一个组）。
       *   组退场 ⇒ 只剩这一条。老定时任务里 `executorType === 'group'` 的那些会在这个
       *   分支里找不到 agent（`executorId` 是一个已经不存在的组 id）⇒ 记一条 failed
       *   记录并说清，不静默跳过。
       */
      let agentRef: SubmitRunRequest['agentRef']
      {
        const agent = await store.getAgentById(s.executorId as AgentId)
        if (!agent) {
          pushScheduleRecord(s, {
            triggeredAt: now, runId: null, issueId: null, status: 'failed',
            note:
              s.executorType === 'group'
                ? '这个定时任务指向一个智能体组——组已退场，请在编辑里改选一个具体智能体'
                : '执行智能体不存在或已被删除',
          })
          s.updatedAt = now
          await saveSchedule(options.dataDir, s)
          return
        }
        agentRef = { id: agent.id, name: agent.name, instructions: agent.instructions }
      }

      // ── 建 issue（2026-11 使用者："触发的任务名称改成 定时任务名称 - 次数"）──
      //    标题固定 = 「任务名 - 第 N 次」（triggerCount+1 = 这次是第几次）；
      //    prompt 全文进 description（不再拆第一行当标题——第一行仍全文可见，
      //    agent 的 prompt 与改动前一致）。
      const issue: Issue = {
        id: ulid() as Issue['id'],
        workspaceId,
        title: `${s.name} - ${s.triggerCount + 1}`,
        description: prompt,
        status: 'todo',
        priority: 'none',
        assignee: { type: 'agent', id: agentRef.id },
        labels: [],
        createdAt: now,
        updatedAt: now,
        // ★ 2026-11：来源 = 触发它的定时任务（任务列表按此分组显示）。
        source: { kind: 'schedule', scheduleId: s.id, scheduleName: s.name },
      }
      await store.insertIssue(issue)

      // ── 提交执行 run（组展开/校验/起进程全部由 submitRunRequest 完成）──
      // ★ 工作目录（2026-11，使用者确认过语义）：**非 fresh 的两档都续"上一次的
      //   那间屋子"**——显式设了目录就用显式的；没设时自动分配会按**新 issue**
      //   给新目录（每次触发都建新 issue），会话上下文所在目录就断了，所以把上次
      //   run 记着的 workDir 显式传下去（resolveWorkDir 的 requested 分支优先于
      //   auto）。'fresh'（新启动）保持 D27：没设就自动分配。
      const fireWorkDir =
        s.workDir ??
        (s.resumeMode !== 'fresh' && s.lastRunId && lastRun?.workDir
          ? lastRun.workDir
          : null)
      const out = await submitRunRequest({
        runId,
        kind: 'execute',
        agentRef,
        subject: { type: 'issue', id: issue.id },
        // 全文进 prompt（不切）——与「新建任务」同一句判据
        prompt,
        // 2026-11：'resume' 续上上一次触发的会话（FR-CLI-06 同一机制：executor
        // 取上次 run 的 sessionId 按描述表决定是否恢复）；'fresh-same-dir' 是
        // 新会话（不传 resumeFromRunId）但目录保持（上面 fireWorkDir 已处理）
        ...(fireWorkDir ? { workDir: fireWorkDir } : {}),
        ...(s.resumeMode === 'resume' && s.lastRunId
          ? { resumeFromRunId: s.lastRunId as RunId }
          : {}),
        limits: { maxTurns: null, timeoutMs: null },
      })
      const accepted = out.status >= 200 && out.status < 300
      pushScheduleRecord(s, {
        triggeredAt: now,
        runId: accepted ? runId : null,
        issueId: issue.id,
        status: accepted ? 'triggered' : 'failed',
        note: accepted
          ? null
          : `提交失败（${out.status}）：${extractSubmitError(out.body)}`,
      })
      s.triggerCount += 1
      if (accepted) s.lastRunId = runId
      s.lastTriggerAt = now
      s.updatedAt = now
      await saveSchedule(options.dataDir, s)
    } catch (err) {
      pushScheduleRecord(s, {
        triggeredAt: now,
        runId: null,
        issueId: null,
        status: 'failed',
        note: String(err instanceof Error ? err.message : err),
      })
      s.updatedAt = now
      await saveSchedule(options.dataDir, s)
    }
  }
  fireScheduleRef = fireSchedule

  /** 往 schedule 的触发记录头部插一条（截断到 MAX_RECORDS）。 */
  function pushScheduleRecord(s: Schedule, record: ScheduleRecord): void {
    s.records = [record, ...(s.records ?? [])].slice(0, MAX_RECORDS)
  }

  /** 从 submitRunRequest 的响应体里抠出错误文案（记录给使用者看）。 */
  function extractSubmitError(body: unknown): string {
    if (body && typeof body === 'object') {
      const error = (body as { error?: unknown }).error
      if (typeof error === 'string') return error.slice(0, 200)
    }
    return String(body)
  }

  /**
   * 等到这条 run 到终态（最多 `waitSec` 秒），然后**重新读一遍库**。
   *
   * 为什么不是只靠订阅：`wait` 的语义是"我最多等这么久"，而不是"我一定等到底"。
   * 到期就返回当前状态（调用方拿 202 自己收口），这比让 HTTP 连接一直挂着好——
   * 挂着的每一条都占着 daemon 的并发与连接资源，而"客户端 30 秒超时"是常态。
   *
   * ⚠️ 订阅之后再查一次库：run 可能在 `getRun` 与 `subscribe` 之间就结束了，
   *    那时事件早已发完，死等只会白等到超时（这是一个真的会偶发出现的窗口）。
   */
  async function awaitRunTerminal(runId: RunId, waitSec: number): Promise<Run | null> {
    const first = await store.getRun(runId)
    if (first === null) return null
    if (isTerminalRunStatus(first.status)) return first
    if (waitSec <= 0) return first

    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        unsubscribe()
        resolve()
      }
      const timer = setTimeout(finish, waitSec * 1000)
      const unsubscribe = registry.subscribe(runId, (event) => {
        if (event.t === 'terminal') finish()
      })
      // 订阅完再补一次检查（见上面那条注释）
      void store.getRun(runId).then((again) => {
        if (again !== null && isTerminalRunStatus(again.status)) finish()
      })
    })
    return await store.getRun(runId)
  }

  /**
   * 一条 run ⇒ 这个接口的返回体。
   *
   * 事实来源**只有两个**：run 记录本身（状态/用量/失败原因/工作目录）与它的消息流
   * （`output` / `transcript`）。不另造字段、不缓存——否则 API 返的和界面看到会变成
   * 两份事实，而"哪份才是真的"这种问题在这个项目里已经吃过一次了。
   *
   * `output` 与任务详情页**同一口径**（`lastTextOf`：最后一段非空 text）。
   * `transcript` 是全部 text 消息按顺序拼起来——两者都从同一条消息流来。
   */
  async function taskPayloadOf(runId: RunId): Promise<Record<string, unknown>> {
    const run = await store.getRun(runId)
    if (run === null) {
      return { runId, status: 'unknown', error: '这条 run 不存在（可能已经被删掉了）' }
    }
    const messages = await store.listRunMessages(runId)
    const texts = messages
      .filter((m) => m.type === 'text' && m.content.trim() !== '')
      .map((m) => m.content)
    const owner = await store.getAgentById(run.agentId as Agent['id'])

    // 产物 = 工作目录**顶层**的文件（`listWorkDir` 与任务详情右栏同一条判据：
    // 平台注入物不算产出，所以 `managed` 的要排除）。
    // ⚠️ 只列顶层：目录内部靠 `GET /api/runs/{id}/files?dir=` 逐层取，
    //    一次把整棵树拉回来会把"这次到底产出了什么"淹掉。
    let files: Array<{ relPath: string; bytes: number }> = []
    if (run.workDir !== null && run.workDir !== undefined) {
      const managed = await managedPathsOf(owner)
      const listing = await listWorkDir(run.workDir, '', managed).catch(() => null)
      if (listing !== null) {
        files = listing.entries
          .filter((e) => e.kind === 'file' && !e.managed)
          .map((e) => ({ relPath: e.path, bytes: e.sizeBytes }))
      }
    }

    /*
     * ⚠️ 2026-11（D125）：这里原来先按 subject 反查"审这条 run 的审核 run"，再读它
     *   最新那份判决，塞进下面响应里的 `review` 一栏。审核 run 与判决一起退场
     *   ⇒ 那一栏恒为 `null`（见下面）。
     *
     *   ⚠️ 那段注释里有一条**真正值得留的排查教训**：判决住在**审核 run** 上，不是
     *   执行 run 上——按"判决挂在执行 run"去读会量到空数组，于是"传了组却没审"
     *   这个假象把排查方向带偏了一整轮。**结论落到哪条记录上，是同一条链上最容易
     *   想当然的一件事**。
     */

    return {
      runId,
      status: run.status,
      /*
       * ★ D281：`output` 是**功能数据**（结果摘要）——CLI/MCP 拿它当"这次跑出了什么"。
       *   `transcript` 仍是流水的全文拼接（那是排查性质的；日志被清掉就为空，如实反映）。
       */
      output: await finalTextOf(runId),
      transcript: texts.join('\n\n'),
      /**
       * 让它归属的那条任务（自动建的那条）。调用方拿它能在界面里找到这次跑。
       */
      issueId: run.subject.type === 'issue' ? run.subject.id : null,
      workDir: run.workDir ?? null,
      sessionId: run.sessionId ?? null,
      usage: run.usage ?? null,
      failureReason: run.failureReason ?? null,
      files,
      /*
       * ⚠️ 2026-11（D125）：这里原来是 `review`——最后一次审核的判决摘要
       *   （`verdictId` / `status` / `conclusion` / `reasonCode` / `findings` /
       *   `action`）。判决退场 ⇒ 恒为 `null`。
       */
      review: null,
      /** 要实时跟（或 202 之后收口）就用它。 */
      events: `/api/runs/${runId}/events`,
    }
  }

    if (req.method === 'POST' && path === '/api/runs') {
      const body = (await readJsonBody(req)) as SubmitRunRequest
      const submitted = await submitRunRequest(body)
      for (const [name, value] of submitted.headers) res.setHeader(name, value)
      sendJson(res, submitted.status, submitted.body)
      return
    }
    // ══════════════════════════════════════════════════════════════════════
    // ── 一次性任务接口：`POST /api/task` / `GET /api/task/{runId}`（分批第 71 批）──
    // ══════════════════════════════════════════════════════════════════════
    //
    // 一句话：**给一句提示词，跑一次 agent，把结果返回给调用方**。
    //
    // 为什么它可以存在（而不违反 §7.4 那条「不提供提交任意 run」）：
    //   ① 这条面**只能从回环够到**（daemon 只 listen 127.0.0.1 + 上面的 Host 校验），
    //      而回环上任何本机进程本来就能 `POST /api/runs`——**它没有新增执行能力**，
    //      新增的只是"好用"。
    //   ② §7.4 那条边界真正守的是**不给 CLI / MCP**（那两处是 agent 会自己调的东西）。
    //      所以这两条路由**不进 MCP、不加 CLI 命令**，测试里钉着。
    //   ③ 输入是**白名单**：身份、环境变量、技能、系统提示、CLI 参数一律不收——
    //      调用方改不了 agent 的行为，只能说"干什么"。
    //
    // ⚠️ 一旦有人把 daemon 挂到隧道/内网穿透上，这个路由就是**远程代码执行**。
    //    要对外暴露必须先加 token + 单次预算上限，那是另一次决定（D91）。
    if (req.method === 'POST' && path === '/api/task') {
      const raw = (await readJsonBody(req)) as unknown
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        sendJson(res, 400, { error: '请求体必须是一个 JSON 对象', code: 'task_body_invalid' })
        return
      }
      const input = raw as Record<string, unknown>

      // ── 白名单（判据见 `TASK_ALLOWED_KEYS` 的注释）──
      const unknownKeys = Object.keys(input).filter((k) => !TASK_ALLOWED_KEYS.has(k))
      if (unknownKeys.length > 0) {
        sendJson(res, 400, {
          error:
            `这个接口不接受这些字段：${unknownKeys.join('、')}。` +
            `它只接受 ${[...TASK_ALLOWED_KEYS].join('、')}——身份、环境变量、技能、` +
            `系统提示、CLI 参数都由平台决定，调用方只能说"干什么"，不能说"用谁、怎么跑"。`,
          code: 'task_field_not_allowed',
          fields: unknownKeys,
        })
        return
      }

      const prompt = input['prompt']
      if (typeof prompt !== 'string' || prompt.trim() === '') {
        sendJson(res, 400, { error: 'prompt 必填，且不能是空白字符串', code: 'task_prompt_missing' })
        return
      }
      if (prompt.length > TASK_PROMPT_MAX_CHARS) {
        sendJson(res, 400, {
          error: `prompt 太长了（${prompt.length} 字符，上限 ${TASK_PROMPT_MAX_CHARS}）`,
          code: 'task_prompt_too_long',
        })
        return
      }

      const workDirInput = input['workDir']
      if (workDirInput !== undefined) {
        if (typeof workDirInput !== 'string' || workDirInput.trim() === '') {
          sendJson(res, 400, { error: 'workDir 必须是字符串（留空就别传这个字段）', code: 'task_workdir_invalid' })
          return
        }
        // 只收绝对路径：相对路径是**相对 daemon 进程的 cwd**，那是使用者的目录，
        // 不是他以为的那个。要"随便给我一块地"就不传这个字段（D27 自动分配）。
        if (!isAbsolute(workDirInput)) {
          sendJson(res, 400, {
            error: `workDir 必须是绝对路径（收到 ${JSON.stringify(workDirInput)}）。不想指定就别传这个字段，daemon 会分配一间。`,
            code: 'task_workdir_not_absolute',
          })
          return
        }
      }

      const agentInput = input['agent']
      /*
       * ⚠️ 2026-11（S3）：这里原来还收 `groupId`（"交给某队人执行"，与 `agent` 互斥），
       *   并对它做两个校验。**组退场** ⇒ 只认 `agent`；带 `groupId` 的请求现在是
       *   不认识的字段（与其它未知字段同一处置）。
       *
       * ⚠️ 下面这条 `agent` 的类型校验**必须留着**：不带它，`{"agent": 123}` 会一路
       *   走到 `store.getAgentById(123)` 再去猜——那是"接口接受了坏输入、行为上才炸"。
       */
      if (agentInput !== undefined && typeof agentInput !== 'string') {
        sendJson(res, 400, { error: 'agent 必须是字符串 id', code: 'task_agent_invalid' })
        return
      }

      const maxTurnsInput = input['maxTurns']
      if (maxTurnsInput !== undefined) {
        if (
          typeof maxTurnsInput !== 'number' ||
          !Number.isInteger(maxTurnsInput) ||
          maxTurnsInput < 1 ||
          maxTurnsInput > TASK_MAX_TURNS_MAX
        ) {
          sendJson(res, 400, {
            error: `maxTurns 必须是 1 到 ${TASK_MAX_TURNS_MAX} 之间的整数`,
            code: 'task_max_turns_invalid',
          })
          return
        }
      }

      const waitInput = input['wait']
      if (waitInput !== undefined) {
        if (
          typeof waitInput !== 'number' ||
          !Number.isFinite(waitInput) ||
          waitInput < 0 ||
          waitInput > TASK_WAIT_MAX_SEC
        ) {
          sendJson(res, 400, {
            error: `wait 必须是 0 到 ${TASK_WAIT_MAX_SEC} 之间的秒数（0 = 立刻返回 runId）`,
            code: 'task_wait_invalid',
          })
          return
        }
      }
      const waitSec = typeof waitInput === 'number' ? waitInput : TASK_WAIT_DEFAULT_SEC

      // ── 幂等：同键 ⇒ 同一条 run（连 issue 都不再建）──
      const rawKey = req.headers['idempotency-key']
      const idempotencyKey = Array.isArray(rawKey) ? rawKey[0] : rawKey
      if (idempotencyKey !== undefined && idempotencyKey.trim() === '') {
        sendJson(res, 400, { error: 'Idempotency-Key 头不能是空白', code: 'task_key_empty' })
        return
      }
      if (idempotencyKey !== undefined && idempotencyKey.length > 200) {
        sendJson(res, 400, { error: 'Idempotency-Key 太长了（上限 200 字符）', code: 'task_key_too_long' })
        return
      }
      if (idempotencyKey !== undefined) {
        const derived = taskRunIdFromKey(workspaceId as string, idempotencyKey)
        const existing = await store.getRun(derived)
        if (existing !== null) {
          // ★ 同一个键配**不同的内容** ⇒ 409，而不是把上一次的结果当这一次的给你。
          //
          //   这是幂等键最容易出的错法：脚本里把键写死成常量，于是第二次的请求
          //   拿到第一次的产出、还被告知"成功了"。判据用**派生的任务标题**
          //   （它就是 prompt 前 60 字的规范化）——弱，但足以挡住这一类。
          //   任务被删过就跳过这条（那时没有第二份内容可对照）。
          const existingIssue =
            existing.subject.type === 'issue' ? await store.getIssue(existing.subject.id as Issue['id']) : null
          if (existingIssue !== null && existingIssue.title !== taskIssueTitle(prompt)) {
            sendJson(res, 409, {
              error:
                `Idempotency-Key 已经被用在另一次任务上了（run ${derived as string}）。` +
                `同一个键不能配不同的内容——要么换一个键，要么把键做成随内容变化（比如哈希）。`,
              code: 'task_key_conflict',
            })
            return
          }
          const payload = await taskPayloadOf(derived)
          const settled = isTerminalRunStatus(existing.status)
          sendJson(res, settled ? 200 : 202, { ...payload, deduplicated: true })
          return
        }
      }

      // ── 归属：自动建一条任务（判据见 D91）──
      //
      // 为什么不复用某条已存在的任务：一次 API 调用就是一个独立的一次性任务，
      // 它需要自己的工作目录（D27 按 subject 分）、自己的历史、自己的删除入口。
      const now = Date.now()
      const issue: Issue = {
        id: ulid(now) as Issue['id'],
        workspaceId,
        title: taskIssueTitle(prompt),
        description: `由 POST /api/task 创建（分批第 71 批）：一次性任务，结果直接返回给调用方。`,
        status: 'todo',
        priority: 'none',
        assignee: null,
        labels: [],
        createdAt: now,
        updatedAt: now,
        source: null,
      }

      // ── 身份：agent / 默认执行者（⚠️ 2026-11/S3：组退场，`groupId` 那一条没有了）──
      //
      // ⚠️ 身份快照（name/instructions）**从库里取**，不接受调用方内联——
      //    `SubmitRunRequest.agentRef` 本来带着这两项，那是给页面的用法（它手里
      //    有同一份数据）。让 API 也接受内联，这个接口立刻变成"改写 agent 人格"的入口。
      let agentRef: SubmitRunRequest['agentRef'] | null = null
      /*
       * ⚠️ 2026-11（S3）：这里原来先判"给了 `groupId` ⇒ 按组展开执行者"（含
       *   `checkGroupShape` 与两个错误码）。组退场 ⇒ 只剩下面两条：点名 `agent`，
       *   或者用默认执行者。
       */
      if (typeof agentInput === 'string') {
        const agent = await store.getAgentById(agentInput as Agent['id'])
        if (agent === null) {
          sendJson(res, 404, { error: `agent 不存在：${agentInput}`, code: 'task_agent_not_found' })
          return
        }
        /*
         * ⚠️ 2026-11（S4，D127）：这里原来要求 `role === 'executor'`。**角色退场** ⇒
         *   判据换成"它不能是平台内置岗位"（内置的干平台自己的活）。
         */
        // ★ 2026-11（D145）：判据 = 接入点里有没有「派任务」（与默认执行者同一句）。
        if (!canBeDispatched(agent)) {
          sendJson(res, 400, {
            error:
              `「${agent.name}」不接业务任务——它的接入点里没有「派任务」。` +
              `换一个自己建的智能体，或改它的 entries。`,
            code: 'task_agent_not_dispatchable',
          })
          return
        }
        agentRef = { id: agent.id, name: agent.name, instructions: agent.instructions }
      } else {
        // 缺省 = 现有的默认执行者。两条路：工作区设的默认 agent，或唯一的那一个执行者。
        const workspace = await store.getWorkspace(workspaceId)
        const preferred =
          workspace?.defaultAgentId != null
            ? await store.getAgentById(workspace.defaultAgentId as Agent['id'])
            : null
        /*
         * ⚠️ 2026-11（S4）：这里原来按 `role === 'executor'` 挑默认执行者。角色退场 ⇒
         *   判据换成"不是平台内置岗位"（用 `builtinKindOf(a) === null` 的等值写法）。
         */
        // ★ 2026-11（D161）：与 `PUT /api/agents/default` 同一句话——**任务 + 聊天**都要有
        const canBeDefault = (a: Agent): boolean => canBeDispatched(a) && canChat(a)
        const usable =
          preferred !== null && canBeDefault(preferred)
            ? preferred
            : (await store.listAgents(workspaceId)).filter(canBeDefault)[0]
        if (usable === undefined) {
          sendJson(res, 400, {
            error:
              '没有可用的智能体：工作区里除了平台内置的那几个，一个都没有。' +
              '先在「智能体」页建一个，或者在这个请求里用 agent 指定一个。',
            code: 'task_no_executor',
          })
          return
        }
        agentRef = { id: usable.id, name: usable.name, instructions: usable.instructions }
      }
      const runId = (
        idempotencyKey !== undefined ? taskRunIdFromKey(workspaceId as string, idempotencyKey) : ulid(now)
      ) as RunId

      // ── 走**同一个**提交流程（组展开、INV-1、审核者、动作白名单、skill 解析都在里面）──
      const submitBody: SubmitRunRequest = {
        runId,
        kind: 'execute',
        agentRef,
        subject: { type: 'issue', id: issue.id },
        prompt,
        ...(typeof workDirInput === 'string' ? { workDir: workDirInput } : {}),
        limits: {
          maxTurns: typeof maxTurnsInput === 'number' ? maxTurnsInput : null,
          timeoutMs: null,
        },
      }
      // 先落任务、再提交：提交要读 `subject`（工作目录按它分配），而"跑起来了
      // 却没有归属任务"会造出一条查不到出处的 run。所以顺序反过来，被拒就把任务删掉
      // ——拒绝的请求不该在任务列表里留下一条空任务。
      await store.insertIssue(issue)
      const submitted = await submitRunRequest(submitBody)
      if (submitted.status !== 202) {
        // 组/身份那一套判据在 `submitRunRequest` 里还有一遍（权威）。它拒了就照它的说。
        await store.deleteIssue(issue.id).catch(() => {})
        for (const [name, value] of submitted.headers) res.setHeader(name, value)
        sendJson(res, submitted.status, submitted.body)
        return
      }

      await awaitRunTerminal(runId, waitSec)
      const payload = await taskPayloadOf(runId)
      // ⚠️ 这里的 status 是从 JSON payload 里取出来的**字符串**（D91 一次性任务接口），
      //   所以要显式断言成 `RunStatus` 再喂给协议的判定（判定函数收的是协议类型）。
      const settled = isTerminalRunStatus(String(payload['status']) as RunStatus)
      sendJson(res, settled ? 200 : 202, settled ? payload : { ...payload, poll: `/api/task/${runId}` })
      return
    }

    const taskMatch = /^\/api\/task\/([^/]+)$/.exec(path)
    if (taskMatch && req.method === 'GET') {
      const runId = decodeURIComponent(taskMatch[1]!) as RunId
      const run = await store.getRun(runId)
      if (run === null) {
        sendJson(res, 404, { error: `没有这条任务：${runId}`, code: 'task_not_found' })
        return
      }
      const payload = await taskPayloadOf(runId)
      const settled = isTerminalRunStatus(run.status)
      sendJson(res, settled ? 200 : 202, settled ? payload : { ...payload, poll: `/api/task/${runId}` })
      return
    }

    // ── GET /api/runs ──
    if (req.method === 'GET' && path === '/api/runs') {
      // ★ 分批第 72 批：这个列表必须**同时**满足两件事——最近的在里面，**老的也在**。
      //
      //   起因是使用者报的一个 bug：「用 URL 启动的任务在任务列表里一直显示『执行中』」。
      //   量下来的根因：这里原来是 `listRuns({ limit: 100 })`，而翻页实现是
      //   "按 id 升序取前 100 条"——run 的 id 是 ULID（字典序 = 时间序），于是返回的是
      //   **最老的 100 条**（本机那份数据：接口给的最新一条是 45 天前的）。
      //
      //   ⚠️ 只把顺序翻成"最近 100 条"是不够的，我第一版就是这么改的，随后用真实数据
      //   副本量出来：**19/19 条任务的阶段全变**——老的变成了「执行中」（它们的 run
      //   掉出了最近 100 条），新的对了。也就是说截断本身才是病：任务看板的阶段推导
      //   （`apps/web/src/lib/pipeline.ts` 的 `deriveStage`）**每条任务都要看它自己的
      //   run**，而这里给的是全局一页。任何"只给一部分 run"的页都会让另一部分任务说谎。
      //
      //   所以判据改成：**给全**（上限取 10_000，与 `/api/costs`、删任务那几处同一个
      //   数量级），并按 `queuedAt` 新→旧排（新的在前更符合"最近发生了什么事"）。
      //   本机实测 197 条 run 的整份列表 ≈ 60KB，本地单用户看板完全可以接受；
      //   真到上万条再谈游标——那时该做的是给看板一个"按 subject 查 run"的接口，
      //   而不是把这一页悄悄截短。
      //
      // ★ 顺带修一个**死接口**：CLI 的 `runs --limit N` 一直在发 `?limit=N`
      //   （`apps/cli/src/commands.ts`），而这条路由从来没读过它——参数被静默忽略，
      //   永远按写死的数返回。这正是本仓库最怕的那类缺陷（"配置得上，永远不会生效"），
      //   既然这一行要改，就把它接上：越界/非整数 ⇒ 400（不静默夹到边界）。
      const limitRaw = url.searchParams.get('limit')
      let limit = RUNS_LIST_LIMIT
      if (limitRaw !== null) {
        const n = Number(limitRaw)
        if (!Number.isInteger(n) || n < 1 || n > RUNS_LIST_LIMIT) {
          sendJson(res, 400, {
            error: `limit 必须是 1 到 ${RUNS_LIST_LIMIT} 之间的整数（收到 ${JSON.stringify(limitRaw)}）`,
            code: 'runs_limit_invalid',
          })
          return
        }
        limit = n
      }
      const page = await store.listRuns({ workspaceId, limit, order: 'desc' })
      const runs = await Promise.all(
        page.items.map(async (run) => ({
          runId: run.id,
          kind: run.kind,
          status: run.status,
          agentId: run.agentId,
          /**
           * ★ 这条 run 来自哪个**智能体组**（`null` = 没选组，或者它的组已经被删）。
           *
           * ⚠️ 2026-10 加这个字段是为了让页面能说清"审核者**是从哪来的**"：组的
           *    审核者与"这一次单独指定"在库里都只表现为 `reviewerAgentId` 有值
           *    （见下面的 `reviewer`），而这两件事的**后续**完全不同——一个随组走
           *    （改了组，以后的任务跟着变），一个只对那一条任务有效。少了这个字段，
           *    页面只能含糊地说"由某某审"，而使用者分不清"我改了组到底有没有生效"。
           *
           * ⚠️ 组被删之后这里是 `null`（不是原 id）：那个 id 已经不指向任何东西，
           *    留着一个"悬空 id"只会让页面显示出错的信息。
           */
          /**
           * ★ `subject` 必须带上——页面靠它把 run 归到具体的任务上。
           *
           * 少了它，任务详情里永远显示"这个任务还没有执行过"，而实时日志
           * 也就永远出不来：不是日志坏了，是**页面根本不知道该显示哪些 run**。
           * 这类"接口少给一个字段"的缺陷不会报错，只会让功能静默地不工作。
           */
          subject: run.subject,
          workDir: run.workDir,
          // ★ 这里曾经返回 `lastSeq: await store.lastRunMessageSeq(run.id)`，
          //   而页面把它当成了 `?since=` 参数——"跳过 N 及之前的一切"，
          //   于是打开已跑完的任务时日志全空。服务端事实 ≠ 客户端游标，
          //   这个数字没有正当用途，所以不再提供（详见协议里的说明）。
          queuedAt: run.queuedAt,
          finishedAt: run.finishedAt,
          failureReason: run.failureReason,
          // ★ 原因文字和原因码**一起给**：码回答"哪一类"，字回答"到底发生了什么"。
          //   只给码的话，前端渲染时还得为"没给字"再兜一层，而字本来就在记录里。
          failureMessage: run.failureMessage ?? null,
          chainDepth: run.chainDepth,
          /*
           * ⚠️ 2026-11（D125）：这里原来是 `reviewer`——"这一次谁审"的投影
           *   （`assigned` + agentId / `none`）。审核 run 退场 ⇒ 恒为 null。
           */
          reviewer: null,
          /*
           * ⚠️ 2026-11（D125）：这里原来是 `verdict`——这条 run 最新那份判决的投影
           *   （status / conclusion / escalateReason / source），阶段推导读它。
           *   判决退场 ⇒ 恒为 null（`stageOf` 也不再推导「待审查 / 已审查」）。
           */
          verdict: null,
          /*
           * ⚠️ 2026-11（D123）：`action`——"判决触发的动作现在怎么样了"。
           *   动作能力退场之后这一栏恒为 null。
           */
          action: null,
        })),
      )
      sendJson(res, 200, { runs })
      return
    }

    /*
     * ⚠️ 2026-11（D125）：这里原来是 `POST /api/runs/:id/human-verdict`——人在任务
     *   详情页上点「通过」，追加一条 `source: 'human'` 的判决（D46）。
     *
     *   **判决与人工裁决面板一起退场** ⇒ 路由删。人手里的出路只剩两条：
     *   **放弃这条任务**（`POST /issues/{id}/abandon`，还在）与**再派一条任务**
     *   （「反馈」）。
     *
     *   ⚠️ 那三条规矩里有两条**现在仍然成立**，它们是这套东西真正的教训：
     *   · **追加，不是覆盖**（DR-3「历史不得被覆盖」）——"当初被判过 fail、后来被
     *     人判 pass"这件事必须能从记录里读出来；
     *   · **只在有可裁决的结论时允许**，而且**服务端自己校验**：一个"点了通过、
     *     看板却不动"的按钮，比没有这个按钮更糟。
     *   第三条（人只下结论、不触发动作）随动作能力（D123）一起失效了。
     */

    const runMatch =
      /^\/api\/runs\/([^/]+)(?:\/(events|cancel|artifacts|messages|files|file))?$/.exec(path)
    if (runMatch) {
      const runId = runMatch[1] as RunId
      const sub = runMatch[2]

      if (req.method === 'GET' && sub === undefined) {
        const run = await store.getRun(runId)
        if (!run) return sendJson(res, 404, { error: 'run 不存在' })
        sendJson(res, 200, run)
        return
      }

      // ══════════════════════════════════════════════════════════════════
      // 删除一条 run（任务列表每项右侧的「删除」按钮）
      // ══════════════════════════════════════════════════════════════════
      //
      // 连带范围在 `Store.deleteRun` 的文档里（messages / artifacts / 引用它的
      // 对话轮次一起删；**审计与 blob 不删**——可追溯性是"发生过什么"的不可变
      // 历史）。这里只守两道闸：
      //
      //   ① 别的 workspace 的 run 一律当"不存在"（404）；
      //   ② **运行中的不能删**（409）：删了它，正在跑的进程还在写
      //      `runs/<id>/messages.jsonl`，而文件已经没了——留下一个写完就丢、
      //      状态永远卡住的残骸。先「取消」或等它结束再删。
      //
      //   非终态判断复用本文件已有的 `TERMINAL_RUN_STATUSES`（补集就是
      //   `reconcile.ts` 的 `NON_TERMINAL_RUN_STATUSES`——deferred/queued/
      //   dispatched/waiting_local_directory/running）。
      if (req.method === 'DELETE' && sub === undefined) {
        const run = await store.getRun(runId)
        if (!run || run.workspaceId !== workspaceId) {
          sendJson(res, 404, { error: 'run 不存在' })
          return
        }
        if (!isTerminalRunStatus(run.status)) {
          sendJson(res, 409, { error: '这条 run 还在执行中，先取消或等它结束再删除' })
          return
        }
        await store.deleteRun(runId)
        // ★ 分批第 61 批：这条 run 的工作目录对应的 CODEX_HOME 也一起清（里面有 key 副本）
        await forgetRuntimeConfig(run.workDir)
        sendJson(res, 200, { ok: true })
        return
      }

      if (req.method === 'GET' && sub === 'messages') {
        const since = Number(url.searchParams.get('since') ?? '-1')
        sendJson(res, 200, { messages: await store.listRunMessages(runId, since) })
        return
      }

      if (req.method === 'GET' && sub === 'events') {
        await streamEvents(req, res, runId, Number(url.searchParams.get('since') ?? '-1'))
        return
      }

      if (req.method === 'POST' && sub === 'cancel') {
        const ok = await executor.cancel(runId)
        sendJson(res, ok ? 200 : 409, { cancelled: ok })
        return
      }

      // ── 工作目录的文件（任务详情右边那一栏）──
      //
      // 被读的是**使用者工作目录里的文件**，而路径来自查询参数 ⇒ 见
      // workdir-files.ts 里那两道检查（`..`/绝对路径 + 软链），以及为什么
      // 每个响应都要带 sandbox 的 CSP。
      if (req.method === 'GET' && sub === 'files') {
        const run = await store.getRun(runId)
        if (!run) return sendJson(res, 404, { error: 'run 不存在' })
        if (!run.workDir) {
          sendJson(res, 200, { workDir: null, entries: [], truncated: false })
          return
        }
        // ?dir= 列子目录（一次一层）。界面点开一个目录时才请求下一层，
        // 而不是一次把整棵树拉回来 —— 那样一长串嵌套路径会把真正的产出淹掉。
        const dir = url.searchParams.get('dir') ?? ''
        // ★ "哪些是平台注入的"按**这个 run 用的 runtime** 算。
        //   写死 `.claude/` 的版本对别的 CLI 会把注入物当成 agent 的产出显示。
        const owner = await store.getAgentById(run.agentId as never)
        // ★ 分批第 40 批：同上（任务详情右边那一栏与聊天右栏底部那一栏是同一条判据）
        const managed = await managedPathsOf(owner)
        await sendWorkDirListing(res, run.workDir, dir, managed)
        return
      }

      if (req.method === 'GET' && sub === 'file') {
        const run = await store.getRun(runId)
        if (!run) return sendJson(res, 404, { error: 'run 不存在' })
        if (!run.workDir) return sendJson(res, 404, { error: '这条 run 没有工作目录' })

        await sendWorkFile(res, req, run.workDir, url.searchParams.get('path') ?? '')
        return
      }

      if (req.method === 'GET' && sub === 'artifacts') {
        const artifacts = await store.listArtifactsByRun(runId)
        sendJson(res, 200, {
          artifacts: await Promise.all(
            artifacts.map(async (a) => ({
              blobRef: a.blobRef,
              summary: a.summary,
              sizeBytes: (await store.getBlob(a.blobRef))?.length ?? 0,
            })),
          ),
        })
        return
      }
    }

    sendJson(res, 404, { error: `未知路径 ${path}` })
  }

  /**
   * SSE 流。
   *
   * 先用 store 里已落盘的消息补齐（`?since=N`），再挂上实时订阅。
   * 顺序不能反：先订阅再补齐的话，补齐过程中新产生的消息会重复。
   */
  async function streamEvents(
    req: IncomingMessage,
    res: ServerResponse,
    runId: RunId,
    since: number,
  ): Promise<void> {
    const run = await store.getRun(runId)
    if (!run) {
      sendJson(res, 404, { error: 'run 不存在' })
      return
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })

    const write = (event: unknown): void => {
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    }

    // 心跳与清理要先定义：下面的"已结束"分支会提前用到 cleanup
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000)
    heartbeat.unref?.()
    let unsubscribed = false
    let unsubscribe = (): void => {
      unsubscribed = true
    }

    const cleanup = (): void => {
      clearInterval(heartbeat)
      unsubscribe()
    }
    req.on('close', cleanup)
    res.on('close', cleanup)

    /**
     * ★ 分批第 75 批：**先挂订阅、把事件先缓冲起来，再补历史。**
     *
     * 原来的顺序是"先补历史、再挂订阅"，注释里写着"先订阅再补齐的话，补齐过程中
     * 新产生的消息会重复"。防重复是对的，但那条路的代价是**这段时间里的事件全丢**
     * ——`await store.listRunMessages(...)` 与 `registry.subscribe(...)` 之间是一个
     * 真实的时间窗。
     *
     * 这个洞一直在：它不报错、不告警，只是偶尔少一两条日志。第 75 批把它顶到了
     * 必现的位置——隔离那条 note 现在紧跟在"工作目录"之后发出，正好落在这个窗口里，
     * 于是全量跑时那条 note 十次有十次丢（页面/测试都看不到"隔离未生效"）。
     *
     * 现在的顺序：**订阅 → 缓冲 → 补历史 → 回放缓冲（按 seq 去重）**。
     * 既不会丢，也不会重复。
     */
    let replaying = true
    const buffered: RunEvent[] = []
    let ended = false
    /** 历史走到哪一条了：缓冲里的 message 用它去重。 */
    let replayedTo = since

    const finish = (): void => {
      if (ended) return
      ended = true
      res.end()
      cleanup()
    }
    const handle = (event: RunEvent): void => {
      if (event.t === 'terminal') {
        write(event)
        finish()
        return
      }
      if (event.seq > replayedTo) write(event)
    }

    // ① 先挂订阅（事件先进缓冲）
    unsubscribe = registry.subscribe(runId, (event) => {
      if (replaying) {
        buffered.push(event)
        return
      }
      handle(event)
    })

    // ② 再补齐历史（已落盘的消息是权威）
    const persisted = await store.listRunMessages(runId, since)
    for (const message of replayMessagesSince(persisted, since)) {
      replayedTo = Math.max(replayedTo, message.seq)
      write({ t: 'message', seq: message.seq, message })
    }

    // ③ 回放缓冲：与历史重叠的 message 丢掉（防重复），其余照发
    replaying = false
    for (const event of buffered.splice(0)) {
      if (event.t === 'message' && event.seq <= replayedTo) continue
      handle(event)
    }
    if (ended) return

    // ══════════════════════════════════════════════════════════════════
    // ② 已经结束的 run：补发一个 terminal 并**立刻结束流**
    // ══════════════════════════════════════════════════════════════════
    //
    // 这是实测出来的一个 bug。原来这里只补齐历史消息就挂上订阅——而
    // **`terminal` 事件从不落库**，它只由 registry 实时发一次。
    //
    // 后果是晚订阅的页面（刷新后、或者连上时 run 已经结束）：
    //
    //   - **永远收不到终态** ⇒ 既不刷新到最终状态，也不关闭连接；
    //   - 那条连接就这么挂着，靠心跳维持。
    //
    // 而 `EventSource` 在任何一次断开后都会**自动重连**。于是 daemon 一重启
    //（或者网络抖一下），页面就重连 → 拿不到终态 → 再断 → 再重连……
    // 日志里就是刷屏的"连接中断，正在重连…"。
    //
    // 修法：晚订阅时**补发**一个 terminal，然后主动 `end()`。
    // 客户端收到终态就会关掉订阅，重连循环自然停下。
    if (isTerminalRunStatus(run.status)) {
      write({
        t: 'terminal',
        status: run.status,
        result: null,
        error: run.failureReason
          ? {
              reason: run.failureReason,
              // ★ 用**落库的真实原因**，而不是一句通用文案：老记录没有
              //   `failureMessage`（还没有这个字段）才回落到这句兜底。
              message: run.failureMessage ?? '这条执行已经结束（终态由运行记录给出）',
            }
          : null,
      })
      res.end()
      cleanup()
      return
    }

    // ══════════════════════════════════════════════════════════════════
    // 订阅与请求之间有个 await，使用者可能**在这中间就走了**
    // ══════════════════════════════════════════════════════════════════
    //
    // 上一步 `await store.listRunMessages(...)` 之前 `cleanup` 就已经挂上了。
    // 如果在那之后再挂上真实订阅，而 close 早就发生过了，那么这个订阅
    // 就再也没有人去取消——**一个谁也不认识的订阅者会一直收消息**。
    if (unsubscribed) unsubscribe()
  }

  // ══════════════════════════════════════════════════════════════════
  // 监听失败必须变成**可读的错误**，而不是一个未捕获的 'error' 事件
  // ══════════════════════════════════════════════════════════════════
  //
  // 早先这里是 `listen(port, host, resolve)`——**没有挂 error 处理器**。
  // 端口被占用时 `listen` 会 emit `'error'`，而没人接，于是 Node 直接抛出
  // 未捕获异常、打一串栈、进程退出；同时那个 Promise **永远不会 settle**，
  // 所以 cli.ts 里那段写得好好的"端口被占用，可用 --port 指定别的端口"
  // 提示**一行都执行不到**。
  //
  // 这正是"只有真的跑一次才会发现"的那类缺陷：类型检查过得去，
  // 单测（都用 port: 0）也照常通过。
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException): void => {
        server.off('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(options.port, '127.0.0.1')
    })
  } catch (err) {
    // 起不来就得把已经占下的资源还回去——主要是数据目录的**单进程锁**。
    // 不还的话，使用者改个端口重启会撞上"数据已被另一个进程占用"，
    // 而那个"另一个进程"其实正是刚刚失败的自己。错误信息会把人带偏。
    await executor.shutdown(0).catch(() => undefined)
    await store.close().catch(() => undefined)

    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EADDRINUSE') {
      throw new Error(
        `端口 ${options.port} 已被占用。agentdeck 不自动换端口——` +
          `随机端口意味着"重启后地址变了"，而地址会被写进书签与配置里，` +
          `那种漂移比端口冲突难查得多。请先停止占用该端口的进程，` +
          `或用 --port 显式指定另一个端口。`,
      )
    }
    if (code === 'EACCES') {
      throw new Error(`没有权限绑定端口 ${options.port}（1024 以下的端口通常需要更高权限）`)
    }
    throw err
  }

  const address = server.address() as AddressInfo
  const url = `http://127.0.0.1:${address.port}`

  return {
    url,
    port: address.port,
    store,
    workRoot,
    skillsRoot,
    skillsMineRoot,
    asrRoot: voiceRoot,
    async close() {
      // 先停定时任务的 croner job：它们的内部 interval 挂着会让进程退出等
      // 不到"所有定时器清空"（node:test 会报 Promise pending、CLI 停止会卡住）。
      for (const job of scheduleJobs.values()) job.stop()
      scheduleJobs.clear()
      // 先断开所有连接：`server.close()` 会等现有连接自然结束，而页面的
      // keep-alive 与 SSE 长连接可能挂很久——那会让"停止 daemon"看起来卡住。
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))

      // ★ 关停执行器**必须**在关 store 之前，而且必须等它结束。
      //   顺序反过来的话，run 会在 store 已关之后继续写——写不进去，
      //   或者更糟：进程退出时留下一个"看起来在执行"的 run。
      await executor.shutdown()

      // ★ 分批第 277 批：把麦克风与 whisper 模型一起放掉。模型那几十到几百 MiB
      //   不等进程退出才还——daemon 是"随时可停可起"的东西，留着它们等于每次都
      //   要等一遍 GC/退出才释放（也让"再起一次"立刻吃满内存）。
      voice.dispose()

      await store.close()
    },
  }
}

/**
 * Host 校验（FR-BRIDGE-10）。
 *
 * 只接受回环 Host。**不校验就等着被 DNS rebinding 打**：攻击者让自己的域名
 * 解析到 127.0.0.1，用户浏览器就会把请求发到本机 daemon——而 Host 头带的
 * 是攻击者的域名，所以我们能认出来。
 */
export function isAllowedHost(host: string, address: AddressInfo | null): boolean {
  const port = address?.port
  const allowed = ['127.0.0.1', 'localhost', '[::1]', '::1']
  const bare = host.replace(/:\d+$/, '')
  if (!allowed.includes(bare)) return false
  // 端口也必须对得上（避免同机别的服务冒充）
  if (port === undefined) return true
  const hostPort = host.match(/:(\d+)$/)?.[1]
  return hostPort === undefined || Number(hostPort) === port
}

/** 首次启动时准备一个可用的 workspace 与默认 agent。 */
/*
 * ⚠️ 2026-11（S4，D127）：这里原来是 `validateRole`（角色必须是 executor / reviewer）。
 *   **角色退场** ⇒ 没有角色要校验，函数删。
 *
 *   ⚠️ 它最后只剩一条规则这件事本身值得记一笔：**一个校验函数只剩"枚举有两个值"
 *   的时候，说明它守的那个概念已经空了**——继续留着，下一个人会以为角色还在起作用。
 */

/** 校验 runtimeKey：必须是**装了**的那个，否则 run 起不来且错误出现在很远的地方。 */
async function resolveRuntimeKey(
  raw: unknown,
): Promise<{ ok: true; runtimeKey: string } | { ok: false; error: string }> {
  const adapters = knownRuntimeAdapters()
  if (raw === undefined || raw === null || raw === '') {
    // ★ 缺省从写死的 `'claude'` 改成 `'default'`（2026-10）：新 agent/导入的 agent
    //   一律"跟随全局默认"，而不是把当时的默认值**烙**进记录里。烙进去的话，
    //   使用者后来改了全局默认，这些 agent 不会跟着变——而"默认"这个词就变成了谎话。
    return { ok: true, runtimeKey: 'default' }
  }
  // `'default'` 是合法值（= 跟随全局默认，由 executor 三级解析），不是未知 runtime
  if (raw === 'default') return { ok: true, runtimeKey: 'default' }
  if (typeof raw !== 'string' || !(raw in adapters)) {
    return {
      ok: false,
      error: `未知的 runtime：${String(raw)}。可用的：${Object.keys(adapters).join(', ')}`,
    }
  }
  return { ok: true, runtimeKey: raw }
}

async function bootstrap(store: Store, info: (m: string) => void): Promise<Workspace['id']> {
  const existing = await store.listWorkspaceIds()
  const first = existing[0]
  if (first) return first

  const now = Date.now()
  const workspace: Workspace = {
    id: ulid() as Workspace['id'],
    name: '默认工作区',
    // 第一句话模版（D32）：空 = 平台默认。首启不替使用者写模版。
    executeTemplate: '',
    reviewTemplate: '',
    chatTemplate: '',
    // 默认智能体（D36）：首启那一对 agent 就在这里建，顺手把执行者设为默认——
    // "建完就派"的那个流程于是有确定的行为，而不是依赖"列表里第一个是谁"。
    defaultAgentId: null,
    // 界面语言（D39）：中文（本项目的默认语言）
    locale: DEFAULT_LOCALE,
    createdAt: now,
    updatedAt: now,
  }
  await store.insertWorkspace(workspace)

  const device = await store.getDevice()
  if (!device) {
    const { hostname } = await import('node:os')
    await store.upsertDevice({
      id: ulid() as import('@agentdeck/protocol').DeviceId,
      name: hostname(),
      createdAt: now,
      lastSeenAt: now,
    })
  }

  /*
   * ⚠️ 2026-11（S4，D127）：这里原来播种**一对** agent——一个执行的、一个审的
   *   （"审核员"）。
   *
   *   那对 agent 存在的理由从头到尾只有一个：D28 起"审核者"是自动审核链的一环
   *   （报告进来⇒按 `role: 'reviewer'` 路由；执行跑完⇒自动串一条审核 run）。而
   *   **审核 run 随 D125 退场、角色随 D127 退场** ⇒ 那条链没有了，"审核员"也就没有
   *   任何东西会用到它：它只会是一个永远不被选中的第二个人。
   *
   *   所以首启只播一个通用智能体。⚠️ 老工作区里那条「审核员」**不删**（那是使用者的
   *   数据），它现在就是一条普通的 agent 记录。
   */

  /*
   * ★ 2026-11（D161）：这里原来**播种一条普通 agent「助手」**并把它设为默认。
   *   现在「助手」是一条**平台成员**（`ensureBuiltinAssistant`，启动对账里建），
   *   所以引导流程不再造它——造两份只会让列表里出现两条助手，而"哪条是平台的"说不清。
   *   默认智能体也改由对账决定（见 `startup-reconcile.ts` 的 `builtin-agents`：
   *   只在**没有 / 悬空 / 不合格**时才设，不覆盖使用者的选择）。
   */

  /*
   * ⚠️ 2026-11（S3）：这里原来播种一个**智能体组**（"默认组"，把执行者与审核者串起来
   *   ——那个年代"谁审"只有组能回答，不播种的话首启会留下一对永远碰不到一起的人）。
   *
   *   **组退场** ⇒ 不再播种组，也不再播种"审核员"（见下面那段）。
   */

  // ★ 顺便说清"技能库是空的"：使用者打开 Skills 页看到空列表时，不该以为是坏了。
  //   ⚠️ 2026-11（D161）：这里不再提"智能体「助手」"——引导流程已经不造它了，
  //   内置成员由启动对账创建（日志在那边逐项说）。
  info('已初始化工作区。技能库是空的——要装 skill 请去「Skills」页。')
  return workspace.id
}

/** 从 subject 里取 issueId（不是 issue 时为 null）。 */
function issueIdOfSubject(run: Run): Issue['id'] | null {
  return run.subject.type === 'issue' ? (run.subject.id as Issue['id']) : null
}

/*
 * ★ D295：这里原来还有一个 `loadAgentSkills(store, agent)`——"取一个 agent 挂载的
 *   skill 内容（按 agent 求解的子集，D22）"，含 D80 那条同 name 遮蔽规则。
 *   它唯一的调用方是刚删掉的 `adopt-from-skills` 端点（搬移前要知道"正文来自哪几条
 *   skill"）。删掉端点之后它成了**零调用**的死函数，所以一并删。
 *
 *   ⚠️ 那条遮蔽规则**没有丢**：真正注入 skill 的是
 *   `agent-injectable-skills.ts`（它自己算 `mine` 优先，同一份判据），这里那份只是
 *   当年为了"读正文"顺手抄的第二份实现——正是 D294 那种"同一件事两处各写一份"。
 */

/*
 * ⚠️ 2026-11（D125）：这里原来还有一行 `export { parseVerdict }`——把判决解析器转出去，
 *   给"读 run 产出、剥掉判决围栏"的调用方用。判决退场 ⇒ 转出删。
 */
export type { RunMessage }
