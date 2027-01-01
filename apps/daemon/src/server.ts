import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { spawn } from 'node:child_process'
import { Cron } from 'croner'
import { isIPv4, type AddressInfo } from 'node:net'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isPathWithinDirectory } from '@agentdeck/path-containment'
import {
  ALL_KINDS,
  BLOCK_LABELS,
  buildBlocks,
  checkVersionSupport,
  DEFAULT_TEMPLATES,
  getRuntimeDescriptor,
  migrateTemplate,
  rankMemory,
  renderFirstSentence,
  SAMPLE_FIRST_SENTENCE_INPUTS,
  settingOf,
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
  executeRunsForIssue,
  exportAudit,
  isExecuteRunForIssue,
  type Store,
} from '@agentdeck/domain'
import { installSkillPackPayloads, installSkillPayloads } from './skill-install.ts'
import {
  ChatCommandManager,
  runChatCommand,
  type ChatCommandShell,
} from './chat-command.ts'
import {
  canUpdateSkill,
  SkillUpdateError,
  updateSkillFromSource,
} from './skill-update.ts'
import {
  LOCAL_DIR_SOURCE_PREFIX,
  localSkillDirCandidates,
  scanSkillDir,
  sourceDirOf,
  type LocalSkillDirCandidate,
  type LocalSkillScanEntry,
  type LocalSkillScanPayload,
} from './local-skill-dirs.ts'
import {
  LOCAL_PROTOCOL_VERSION,
  Capability,
  FileOpenPolicy,
  defaultFileOpenPolicy,
  normalizeFileOpenPolicy,
  isTerminalRunStatus,
  humanTextOf,
  isHumanChatTurn,
  ulid,
  type Agent,
  type AgentId,
  type InboxItem,
  type Issue,
  type IssueId,
  type BlobRef,
  type Run,
  type RunId,
  type RunTrigger,
  type RunMessage,
  type RunEvent,
  type Conversation,
  type ConversationListItem,
  type ConversationId,
  type ChatTurn,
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
  loadSchedules,
  MAX_RECORDS,
  nextRunAt,
  removeSchedule,
  renderScheduleTask,
  saveSchedule,
  saveScheduleRuntime,
  scheduleVarsFor,
  triggersRoot,
  validateCron,
  type Schedule,
  type ScheduleRecord,
  type TriggerBusyPolicy,
  type TriggerCollector,
  type TriggerSource,
  type TriggerTrace,
} from './schedules.ts'
import { legacyDevDefaultTriggerIds } from './dev-default-triggers.ts'
import { ensureDevDefaultTriggerServices } from './dev-default-trigger-services.ts'
import { TriggerServiceRuntime } from './trigger-service-runtime.ts'
import { TriggerServiceStore, TriggerServiceValidationError } from './trigger-services-store.ts'
import { TriggerDependencyManager } from './trigger-service-environment.ts'
import { ExperimentRuntime, type ExperimentAgentRunGateway } from './experiment-runtime.ts'
import { handleExperimentHttp, isLoopbackOrigin } from './experiment-runtime-http.ts'
import { ExperimentStore } from './experiment-runtime-store.ts'
import {
  type TriggerService,
  type TriggerServiceRequest,
} from './trigger-service-model.ts'
import { triggerServiceProtocol } from './trigger-service-protocol.ts'
import {
  DirectoryWatchRuntime,
  directoryWorkDirFor,
  expandUserPath,
  type DirectoryDelta,
} from './directory-watch.ts'
import {
  correlationKeyFromContext,
  cronOf,
  defaultTriggerTitleTemplate,
  directoryGroupFor,
  eventSubName,
  eventTemplateContext,
  isScheduleWorkDirMode,
  normalizeTriggerTaskTemplate,
  parseScriptEvents,
  renderTriggerTemplate,
  scheduleWorkDirModeOf,
  sourceOf,
  stableEventId,
  threadIdFor,
  verifyHmacSha256,
  type TriggerEvent,
} from './trigger-model.ts'
import {
  cronOfTriggerSource,
  defaultTriggerPolicyForSource,
  describeTriggerSource,
  parseTriggerSource,
} from './trigger-source-definitions.ts'
import { triggerOriginOf } from './trigger-origin.ts'
import {
  listThreadCheckpoints,
  listPendingEvents,
  pendingEventExists,
  readThreadBinding,
  readThreadCheckpoint,
  removePendingEvent,
  savePendingEvent,
  writeThreadBinding,
  writeThreadCheckpoint,
  type PendingTriggerEvent,
} from './trigger-runtime.ts'
import {
  WORKFLOW_TEMPLATES,
  checkReviewable,
  executeWorkflow,
  loadWorkflowRuns,
  loadWorkflows,
  reconcileInterruptedWorkflowRun,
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
import { MEMORY_EVIDENCE_FILE, MEMORY_EXISTING_MEMORY_FILE, MEMORY_TRANSCRIPT_FILE } from './platform-actions.ts'
import { resolveWorkflowAgent } from './workflow-agents.ts'
import { dirOfScope, listScope, parseScope, writeScopeFile } from './fs-scope.ts'
import { readCandidate, readCandidates } from './workflow-candidate.ts'
import {
  agentCandidateView,
  readAgentCandidate,
  readAgentCandidates,
} from './agent-candidate.ts'
import { adoptAgentCandidate } from './agent-adopt.ts'
import {
  AgentPackageError,
  installAgentPackage,
} from './agent-package.ts'
import {
  AgentPackageUpdateError,
  checkAgentPackageUpdate,
} from './agent-package-update.ts'
import {
  listRemoteDirectory,
  readRemoteAgentPackage,
  readRemoteSkillPackage,
} from './remote-directory.ts'
import { adoptCandidate } from './workflow-adopt.ts'
// ★ D324：技能生成者在聊天里产出的候选（工作目录 `skills-draft/<技能名>/`）
import {
  readSkillCandidate,
  readSkillCandidateAtPath,
  readSkillCandidates,
  scanSkillCandidates,
} from './skill-candidate.ts'
import { adoptSkillCandidate } from './skill-adopt.ts'
// ⚠️ D333：这里原来还 import 了 `seedDrafterMaterial`——它唯一的调用点是已删除的
//   `/api/crystallize/draft`（沉淀起草 run 起之前并排落资料）。调用点没了、只剩测试在用
//   ⇒ 按硬约束 5（不留死接口）一起删，测试改成直接调 `seedMaterial({ packs: ['skill'] })`。
import { bundledMaterialVersion } from './material-seed.ts'
// ★ D278：内置智能体要用的第三方技能**随包 vendor**（不联网现装）
import { VENDORED_DRAFT_SKILL_NAMES } from './vendor-skills.ts'
import { slugForAgentName } from '@agentdeck/store-file'
import { builtinAccountingRows, reconcileStartup } from './startup-reconcile.ts'
import { drainRunOutcomeBackfill } from './run-outcome-backfill.ts'
import {
  SLOT_LABELS,
  legacySlotOf,
  loadSlotTable,
  platformMemberOf,
  resolveSlot,
  slotOf,
  slotOfAgent,
  type PlatformSlot,
} from './platform-slots.ts'
import {
  readTriggerCandidate,
  readTriggerCandidates,
  triggerCandidateView,
} from './trigger-draft.ts'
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
import type { ModelState } from './voice/models.ts'
import type { CaptureFactory } from './voice/capture.ts'
import type { SessionLimits } from './voice/session.ts'
import type { VoiceEngineLoader } from './voice/transcriber.ts'
import { submitChatTurn, titleFromText } from './chat.ts'
import { externalPathKey, pathExists } from './external-paths.ts'
import { resolveQuotedTurns } from './quoted-material.ts'
import {
  attachmentsOf,
  verifyAttachments,
  writeAttachment,
  type AttachmentRequest,
} from './attachments.ts'
import { lastTextOf, taskBlockOf } from './run-text.ts'
import { readChatTurnSummary } from './chat-turn-summary.ts'
import { parseChatTurnPageQuery, selectChatTurnPage } from './chat-turn-page.ts'
import { diffFileSets } from './text-diff.ts'
import { removeWorkDirOrphans, scanWorkDirOrphans } from './workdir-orphans.ts'
import {
  applyWorkDirCleanup,
  planWorkDirCleanup,
  type WorkDirPlan,
  type WorkDirUser,
} from './workdir-cleanup.ts'
import {
  commitMine,
  compareMineRevisions,
  ensureMineRepo,
  listMineHistory,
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
// ★ 分批第 203 批：上传文件到工作目录（沉淀页与聊天页共用一份实现，见该模块头注释）
// ★ 分批第 136 批（§12.42 第 ② 步）：自动返工循环已删，`rework-guard.ts` 随之删除
//   （它只服务那条循环的"收敛闸门"）。
// ⚠️ 2026-11（D124）：任务线的审核返工（D45）也退场了——平台不再派生任何返工 run
//   （详见 `docs/srs/requirements.md` 的 D124）。
// ⚠️ D333：这里原来 import 了 `checkTermCoverage` / `requirementTerms`（`user-requirements.ts`）——
//   它们只在**沉淀**那条链里被调用（“要求的专名有没有落到 skill 正文里”，是起审核之前的一道检查）。
//   那条链退场后它们**没有调用点了**（只剩测试在用）⇒ 按硬约束 5（不留死接口）
//   模块与测试一起删，这行 import 也删。
// ★ 分批第 20 批：可执行性定检（平台侧、不花 LLM 额度，见 `skill-exec-check.ts` 头注）
import {
  execCheckFailures,
  execCheckHasFailure,
  runSkillExecCheckOnFiles,
  summarizeExecCheck,
} from './skill-exec-check.ts'
import { RunExecutor } from './executor.ts'
import { TeamService } from './team-service.ts'
import { handleTeamRoutes } from './team-routes.ts'
import { reconcileInterruptedRuns } from './reconcile.ts'
import { checkEnvironment, renderEnvironmentReport } from './environment.ts'
import { fallbackSkillsRoot, fallbackWorkRoot } from './workdir.ts'
import {
  MEDIA_FILE_HEADERS,
  UnsafePathError,
  WORK_FILE_HEADERS,
  MAX_EXISTS,
  decodeWorkFileRoutePath,
  existingReadPaths,
  listWorkDir,
  inspectWorkFile,
  parseByteRange,
  fileOpenBlockedMessage,
  resolveHomePath,
  type ManagedPaths,
  managedPathsFor,
} from './workdir-files.ts'
import { WorkFileLinesError, readWorkFileLines } from './workdir-lines.ts'
import {
  isAbsolutePathInput,
  normalizePathInput,
  normalizeUserPathInput,
  resolvePathInput,
} from './path-input.ts'
import { allocateWorkDir, isPlatformAllocatedWorkDir, resolveWorkDir } from './workdir.ts'
import { readVersionInfo } from './version-info.ts'
import { readJsonBody, readRawBody, sendJson } from './http-io.ts'
import { handleMaintenanceRoutes } from './maintenance-routes.ts'
import { handleAppUpdateRoutes } from './app-update-routes.ts'
import { handleGuideRoutes } from './guide-routes.ts'
import { probeGit } from './environment.ts'
import { collectHealthReport } from './health-report.ts'
import { handleHealthRoutes } from './health-routes.ts'
import { handleVoiceRoutes } from './voice-routes.ts'
import {
  createAppUpdateManager,
  type AppUpdateManager,
  type DaemonAppUpdateOptions,
} from './app-update.ts'
// ★ 2026-12：内置斜杠命令（展开器，见 `slash/index.ts` 文件头）
import { SLASH_COMMANDS, matchCommand, skillCommand, slashWord, type SlashCommand } from './slash/index.ts'
import { listDir } from './fs-browse.ts'
import {
  buildTidyEvidence,
  buildConsolidatePrompt,
  buildTidyPrompt,
  DEFAULT_MEMORY_DIRECTIONS,
  MEMORY_FOCUS_MAX_CHARS,
  parseMemoryAnalysisSnapshot,
  parseMemoryDirectionRequest,
  parseTidyOutput,
  renderExistingMemory,
  renderTidyEvidence,
  renderTidyTranscript,
  type MemoryAnalysisSnapshot,
  type MemoryDirection,
  type TidyEvidenceSnapshot,
  type TidyEvidenceTurn,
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
  redactSecrets,
  removeMemoryEntry,
  setMemoryPinned,
} from './memory.ts'
import {
  openTerminalAt,
  openWithDefaultApp,
  revealFileInFileManager,
  revealInFileManager,
} from './reveal.ts'
import { RunRegistry, replayMessagesSince } from './registry.ts'
import { createRuntimeBackend, knownRuntimeAdapters } from './runtime-registry.ts'
import { Semaphore } from './semaphore.ts'
import { WorkDirLocks } from './workdir-locks.ts'
import { DEFAULT_SKILL_LIST_URL, fetchSkillList, loadSkillList } from './skill-list.ts'
import {
  SkillSourceError,
  describeSource,
  resolveLocalPath,
  resolvePayloadEntry,
  resolveSkillPackSource,
  resolveSkillSource,
  assertValidSkillName,
  type GitExec,
  type ResolvedSkillSource,
  type SkillPackSourceSpec,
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

function memoryAnalysisSnapshotPath(dir: string, runId: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(runId)) return null
  return join(dir, `memory-analysis-${runId}.json`)
}

async function readMemoryAnalysisSnapshot(
  dir: string,
  runId: string,
): Promise<MemoryAnalysisSnapshot | null> {
  const path = memoryAnalysisSnapshotPath(dir, runId)
  if (path === null) return null
  try {
    return parseMemoryAnalysisSnapshot(JSON.parse(await readFile(path, 'utf8')) as unknown)
  } catch {
    return null
  }
}

async function writeMemoryAnalysisSnapshot(
  dir: string,
  runId: string,
  snapshot: MemoryAnalysisSnapshot,
): Promise<void> {
  const path = memoryAnalysisSnapshotPath(dir, runId)
  if (path === null) throw new Error('非法的分析 run id')
  await writeFile(path, JSON.stringify(snapshot), 'utf8')
}

function sameMemoryAnalysisRequest(
  snapshot: MemoryAnalysisSnapshot,
  directions: readonly MemoryDirection[],
  focus: string | null,
): boolean {
  return (
    snapshot.focus === focus &&
    snapshot.directions.length === directions.length &&
    snapshot.directions.every((direction, index) => direction === directions[index])
  )
}

function emptyTidyEvidence(existingMemory: number): TidyEvidenceSnapshot {
  return {
    items: [],
    summary: {
      humanMessages: 0,
      docSources: 0,
      docSegments: 0,
      practiceEvents: 0,
      failures: 0,
      missingOriginal: 0,
      truncated: 0,
      existingMemory,
      omitted: 0,
    },
  }
}

async function collectConversationTidyEvidence(
  store: Store,
  turns: readonly ChatTurn[],
  existingMemory: number,
): Promise<TidyEvidenceSnapshot> {
  const evidenceTurns: TidyEvidenceTurn[] = await Promise.all(
    turns.filter(isHumanChatTurn).map(async (turn) => ({
      seq: turn.seq,
      userText: turn.userText,
      messages: turn.runId === null ? [] : await store.listRunMessages(turn.runId),
    })),
  )
  return buildTidyEvidence(evidenceTurns, existingMemory)
}

/*
 * ⚠️ 2026-11（D124）：这里原来是 `MAX_REWORKS = 100`（任务级返工次数的上限，与
 *   协议 schema 的上限必须同数）。返工退场 ⇒ 没有这条预算，常量一并删。
 *   （它当年存在的理由值得记住：schema 管协议层、这里管"HTTP 入口早拒"，两处不
 *   一致时宽的那个才是实际生效的，而它会是没人审过的那个。）
 */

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

/** 工作台一次翻页读多少条；接口内部翻完，调用方只拿完整结果。 */
const WORKBENCH_PAGE_LIMIT = 500
const WORKBENCH_PREVIEW_CHARS = 240

/** 供 `/api/runs` 与任务工作台共用的 run 投影，保证两个入口的形状一致。 */
function runSummaryOf(run: Run) {
  return {
    runId: run.id,
    kind: run.kind,
    status: run.status,
    agentId: run.agentId,
    trigger: run.trigger,
    ...(run.inputText !== undefined ? { inputText: run.inputText } : {}),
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
    startedAt: run.startedAt,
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
  }
}

/** 翻完整份 issue 列表；工作台不能依赖 `/api/issues` 的单页 200 条。 */
async function listAllIssues(store: Store, workspaceId: WorkspaceId): Promise<Issue[]> {
  const items: Issue[] = []
  let cursor: string | null = null
  for (;;) {
    const page = await store.listIssues({
      workspaceId,
      limit: WORKBENCH_PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
    })
    items.push(...page.items)
    if (!page.nextCursor || page.nextCursor === cursor) break
    cursor = page.nextCursor
  }
  return items
}

/** 翻完整份 run 列表；不用 `order: 'desc'`，因为那个模式刻意不翻页。 */
async function listAllRuns(store: Store, workspaceId: WorkspaceId): Promise<Run[]> {
  const items: Run[] = []
  let cursor: string | null = null
  for (;;) {
    const page = await store.listRuns({
      workspaceId,
      limit: WORKBENCH_PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
    })
    items.push(...page.items)
    if (!page.nextCursor || page.nextCursor === cursor) break
    cursor = page.nextCursor
  }
  return items
}

/** 工作台卡片里的短结果：只读结果摘要，不回落日志；空白折叠后最多 240 字。 */
async function workbenchPreview(store: Store, run: Run | null): Promise<string | null> {
  if (!run) return null
  let finalText: string | null = null
  try {
    finalText = (await store.readRunOutcome(run.id))?.finalText ?? null
  } catch {
    finalText = null
  }
  const raw = finalText?.trim() ? finalText : run.failureMessage
  if (!raw) return null
  const flat = raw.replace(/\s+/g, ' ').trim()
  if (!flat) return null
  return flat.length > WORKBENCH_PREVIEW_CHARS
    ? `${flat.slice(0, WORKBENCH_PREVIEW_CHARS - 1)}…`
    : flat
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
  /** 启动频道；只有 dev 频道会补装开发版默认触发器。 */
  profile?: string
  /** 仅 remote 频道可用：监听局域网，但只开放只读远端目录。 */
  allowLan?: boolean
  /**
   * 跑脚本动作时用的 **node 解释器路径**（D40）。
   *
   * 默认是 daemon 自己那个（`process.execPath`）。留这个口子有两个用途：
   * 测试里钉死一个已知解释器；部署上把解释器与 daemon 分开钉。
   */
  scriptRuntimePath?: string
  /** 跑 Python 触发服务时使用的 Python 3.11+；缺省自动查找 python3 / python。 */
  pythonRuntimePath?: string
  port: number
  fsync?: boolean
  /** 覆盖可执行文件路径（测试用）。 */
  executablePath?: string
  /**
   * **夹具专用**：启动时**不对账**上个进程留下的编排运行（`running` / `paused` /
   * `waiting-human` 原样留着）。默认关 = 照 D415 全部标成失败。
   *
   * ⚠️ 为什么需要这个口子（一条真实的红判据）：布局探针要量「等人确认」那一帧的
   *   GateCard，而它只能**先往 `workflow-runs/` 写一条 `waiting-human` 的记录、再重启
   *   daemon 让它读进来**——而 D415 的启动对账正是在那一刻把这条记录标成失败（理由还
   *   写着"daemon 重启时这条编排正停在等人确认"），于是 `tasks.wfRunGateCard` 从 D415
   *   落地起就一直红：夹具被自己的重启杀掉。
   *   真实 daemon 永远不带它：那些记录本来就只可能存在于上一个进程里，标失败是对的。
   */
  keepInterruptedWorkflows?: boolean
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
   * ★ D406：排队等同一工作目录的上限（毫秒）。**缺省 0 = 不限**；只给测试/部署调。
   */
  workDirWaitMs?: number
  /** ★ D406：排队心跳间隔（毫秒）。缺省 5 分钟；测试可调小。 */
  workDirHeartbeatMs?: number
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
   * 不给 = 直连 GitHub。给 = GitHub 请求（含语音模型 release）都转给这个第三方主机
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
   * ★ D349：**调试视图**——界面上要不要显示短 id（`#XXXXXXXX`，D289）。
   *
   * 缺省关。短 id 存在的理由只是"跟你说一个东西"；日常靠名字与时间认东西，那一格是噪声。
   * 但删掉就把"说一个 id 让你去挖"这条路断了，所以做成开关：`--debug` 起 daemon 才显示。
   *
   * ⚠️ 界面**只认这一个来源**（`/api/identity` 里的 `debug`）——不许页面自己猜端口、猜端口
   * 之上的什么约定，否则"我以为在调试模式"与"界面真的在调试模式"会分叉。
   */
  debug?: boolean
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
  /** 注入引擎加载器（测试用假引擎，绝不加载真实模型）。 */
  voiceEngineLoader?: VoiceEngineLoader
  /** 注入模型下载用的 fetch（测试绝不联网）。 */
  voiceFetchImpl?: typeof fetch
  /** 会话的几条闸（测试调小，别真的等 8 秒）。 */
  voiceLimits?: Partial<SessionLimits>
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
    engine: { ok: boolean; detail: string }
  }
  voiceModelStateOf?: (asrRoot: string, modelId: string) => Promise<ModelState | null>
  /**
   * 「安装清单」在哪：**url 或本地路径**（安装页「从目录安装」读取的本地来源 JSON）。
   *
   * ★★ D460：缺省是**仓库根 `data/catalog/skills.json` 的 GitHub raw 地址**
   * （`DEFAULT_SKILL_LIST_URL`）——数据从主代码里分离出去了，daemon 不再从包内读它。
   * 给了就用给的、**不回落**：地址写错时接口明确报错，而不是悄悄改用默认那份。
   * 开发/测试传一个本地路径即可（**不联网**，见 NFR-T-01）。
   */
  skillListPath?: string
  /**
   * 取清单用的 `fetch`（D460 注入点）。
   *
   * 为什么要有它：清单现在默认从网络取，而**测试绝不许真连网**（NFR-T-01）。
   * 不给 = 用全局 `fetch`。
   */
  skillListFetch?: typeof fetch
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
   * 注入 git 执行器，供"从 GitHub 安装 skill/实体包"使用（2026-12 起 GitHub
   * 抓取走 **git 部分检出**，见 `skill-source` 的 `gitCheckoutTree`）。
   *
   * ★ 存在的理由是 **NFR-T-01**：测试**绝不能联网**。不注入的话，任何一条
   *   覆盖 GitHub 安装路径的测试都会真的去 clone GitHub——既不可重复、又会
   *   被网络/限额卡住、还会在没网的机器上失败。
   */
  gitExec?: GitExec
  /**
   * git 环境探测（「关于」页显示；2026-12 起 GitHub 安装走 git 部分检出，
   * 没装 git 时界面要能说出"GitHub 安装需要它"）。
   *
   * 测试可注入桩（断言形状用）；缺省 daemon 启动时真跑一次 `git --version`
   * （本地命令、无网络、快——不碰 NFR-T-01 的"agent CLI"那条线）。
   */
  gitProbe?: () => Promise<{ available: boolean; version: string | null }>
  /** GitHub 令牌（可选）。缺省读环境变量 AGENTDECK_GITHUB_TOKEN。 */
  githubToken?: string | null
  /**
   * 应用内升级配置。CLI 会传；嵌入式测试不传时，相关路由与能力标志都不存在。
   */
  appUpdate?: DaemonAppUpdateOptions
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
  policy: FileOpenPolicy,
): Promise<void> {
  try {
    const file = await inspectWorkFile(workDir, relPath, policy)

    if (file.plan.action !== 'viewer') {
      sendJson(res, file.plan.reason === 'too-large' ? 413 : 409, {
        error: fileOpenBlockedMessage(file.plan),
        code: 'file_open_blocked',
        plan: file.plan,
      })
      return
    }
    if (file.plan.viewerMode === 'readonly-lines') {
      sendJson(res, 409, {
        error: '这个大文件需要使用只读按行接口打开，不能整份下载。',
        code: 'file_requires_line_reader',
        plan: file.plan,
      })
      return
    }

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

async function sendWorkFileLines(
  res: ServerResponse,
  query: URLSearchParams,
  workDir: string,
  relPath: string,
  policy: FileOpenPolicy,
): Promise<void> {
  if (relPath.trim() === '') {
    sendJson(res, 400, { error: '需要 path', code: 'path_required' })
    return
  }
  try {
    const page = await readWorkFileLines(
      workDir,
      relPath,
      query.get('start'),
      query.get('count'),
      policy,
    )
    sendJson(res, 200, page)
  } catch (err) {
    if (err instanceof WorkFileLinesError) {
      sendJson(res, err.status, {
        error: err.message,
        code: err.code,
        ...(err.plan === null ? {} : { plan: err.plan }),
      })
      return
    }
    if (err instanceof UnsafePathError) {
      sendJson(res, 400, { error: err.message, code: 'unsafe_path' })
      return
    }
    throw err
  }
}

async function sendFileOpenPlan(
  res: ServerResponse,
  workDir: string,
  relPath: string,
  policy: FileOpenPolicy,
  options: { allowWrite?: boolean } = {},
): Promise<void> {
  if (relPath.trim() === '') {
    sendJson(res, 400, { error: '需要 path', code: 'path_required' })
    return
  }
  try {
    const file = await inspectWorkFile(workDir, relPath, policy, options)
    sendJson(res, 200, file.plan)
  } catch (err) {
    if (err instanceof UnsafePathError) {
      sendJson(res, 400, { error: err.message, code: 'unsafe_path' })
      return
    }
    throw err
  }
}

/**
 * 执行一次打开/定位。默认打开会重新查 category，不能由前端用 mode 绕过可执行文件
 * 的安全限制；两种动作都走与 FileViewer 相同的可读路径解析。
 */
async function performFileOpenAction(
  req: IncomingMessage,
  res: ServerResponse,
  workDir: string,
  policy: FileOpenPolicy,
): Promise<void> {
  const raw = (await readJsonBody(req)) as { path?: unknown; mode?: unknown }
  const rel = typeof raw?.path === 'string' ? raw.path.trim() : ''
  if (rel === '') {
    sendJson(res, 400, { error: '需要 path', code: 'path_required' })
    return
  }
  const mode = raw.mode === undefined ? 'default' : raw.mode
  if (mode !== 'default' && mode !== 'reveal') {
    sendJson(res, 400, { error: 'mode 只能是 default 或 reveal', code: 'bad_mode' })
    return
  }
  let file
  try {
    file = await inspectWorkFile(workDir, rel, policy)
  } catch (err) {
    if (err instanceof UnsafePathError) {
      sendJson(res, 400, { error: err.message, code: 'unsafe_path' })
      return
    }
    throw err
  }

  if (mode === 'default' && !file.plan.canOpenDefault) {
    sendJson(res, 400, {
      error: '这个类型不会交给系统默认应用；请在文件管理器中定位它。',
      code: 'not_safe_for_default_app',
    })
    return
  }

  const result =
    mode === 'reveal'
      ? await revealFileInFileManager({ path: file.path })
      : await openWithDefaultApp({ path: file.path, category: file.category })
  if (!result.ok) {
    const status = result.code === 'not_found' ? 404 : result.code === 'no_opener' ? 409 : 400
    sendJson(res, status, { error: result.error, code: result.code })
    return
  }
  sendJson(res, 200, { ok: true, path: result.path })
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
    if (body !== undefined && typeof body !== 'string') {
      return { ok: false, error: 'source.body 必须是字符串' }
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
    const executable = obj['executable']
    if (
      executable !== undefined &&
      executable !== null &&
      (!Array.isArray(executable) || executable.some((value) => typeof value !== 'string'))
    ) {
      return { ok: false, error: 'source.executable 必须是字符串数组' }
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
        ...(typeof body === 'string' ? { body } : {}),
        ...(files ? { files: files as Record<string, string> } : {}),
        ...(Array.isArray(executable) ? { executable: executable as string[] } : {}),
        sourceRef: typeof sourceRef === 'string' && sourceRef ? sourceRef : `remote:${name.trim()}`,
        version: typeof version === 'string' ? version : null,
      },
    }
  }

  return { ok: false, error: 'source.kind 必须是 path / url / payload 之一' }
}

function isLoopbackPageOrigin(origin: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'http:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  )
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
  /** 程序化触发服务全局同时运行上限。 */
  triggerMaxConcurrentRuns: number
  /** ★ 分批第 187 批：GitHub 加速器（空串 = 直连）。 */
  githubProxy: string
  /** 审核者能不能**真跑**草稿里的脚本（§10.5 第 ③ 条）。老数据 ⇒ 默认开。 */
  allowReviewerScriptRun: boolean
  /** 新建智能体时预填的「默认工作守则」（分批第 47 批）；空串 = 不预填。 */
  defaultAgentConduct: string
  /** ★ 分批第 240 批：记忆触发词。`undefined` = 没设过（用平台默认），`[]` = 关掉。 */
  memoryPrefixes?: string[] | undefined
  fileOpenPolicy: FileOpenPolicy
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
    triggerMaxConcurrentRuns: workspace?.triggerMaxConcurrentRuns ?? 3,
    // 老数据没有这个键 ⇒ 开（与 `webSearchEnabled` 同一条规矩）
    allowReviewerScriptRun: workspace?.allowReviewerScriptRun ?? true,
    // ★ 分批第 187 批：GitHub 加速器（空串 = 直连）
    githubProxy: workspace?.githubProxy ?? '',
    // 老数据没有这个键 ⇒ 平台默认守则（与"什么都不改"同义）
    defaultAgentConduct: workspace?.defaultAgentConduct ?? GENERAL_WORK_CONDUCT,
    memoryPrefixes: workspace?.memoryPrefixes,
    fileOpenPolicy: normalizeFileOpenPolicy(workspace?.fileOpenPolicy),
  }
}

function fileOpenPolicyOf(workspace: Workspace | null): FileOpenPolicy {
  return normalizeFileOpenPolicy(workspace?.fileOpenPolicy)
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

/** ★ D360：只有两块（① 设定 / ② 任务）——名字与日志/B 档共用 `BLOCK_LABELS`。 */
function blockNameForApi(block: TemplateBlock): string {
  return BLOCK_LABELS[block]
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
  if (options.allowLan && options.profile !== 'remote') {
    throw new Error('allowLan 只能用于 remote 频道')
  }
  const startedAt = Date.now()
  const warn = options.onWarn ?? ((m: string) => console.warn(`[warn] ${m}`))
  const info = options.onInfo ?? ((m: string) => console.log(m))

  // 技能内容的落点（2026-10）：正文 + 支持文件存成真文件放在这里，`skill.jsonl`
  // 退化成索引。兜底在数据目录之内（不碰家目录），可见的默认值由 CLI 给出。
  const skillsRoot = options.skillsRoot ?? fallbackSkillsRoot(options.dataDir)
  // 使用者提炼技能（D80）的落点：与安装根**物理分离**（`skills-mine`），
  // 且这个根是 git 仓库（平台自动 commit）。兜底同样在数据目录之内。
  const skillsMineRoot = options.skillsMineRoot ?? join(options.dataDir, 'skills-mine')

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
   * git 环境探测（「关于」页显示；GitHub 安装走 git 部分检出，缺 git 时要能说清）。
   * 启动时跑一次并缓存——identity 是页面加载即调的常用端点，每次 spawn 没必要。
   */
  const gitEnv = await (options.gitProbe ?? probeGit)()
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

  const voice = new VoiceService({
    asrRoot: voiceRoot,
    ...(options.asrModelBase === undefined ? {} : { modelBaseUrl: options.asrModelBase }),
    ...(options.githubProxy ? { githubProxy: options.githubProxy } : {}),
    ...(options.voiceCaptureFactory === undefined
      ? {}
      : { captureFactory: options.voiceCaptureFactory }),
    ...(options.voiceEngineLoader === undefined ? {} : { engineLoader: options.voiceEngineLoader }),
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
  const triggerServiceStore = new TriggerServiceStore(options.dataDir)
  await triggerServiceStore.init()
  const experimentStore = new ExperimentStore(options.dataDir)
  await experimentStore.init()
  let experimentRuntime: ExperimentRuntime | null = null
  let experimentAgentRunGateway: ExperimentAgentRunGateway | null = null
  /*
   * 迁移与读盘的问题要说出来。旧实现是 `catch { return [] }`——文件坏了就表现为
   * "一条定时任务都没有"，而**定时任务没了 = 到点什么都不再发生**：
   * 那种静默比"少显示一行"严重得多，所以这里逐条报。
   */
  if (schLoaded.migrated) {
    const m = schLoaded.migrated
    info(
      `触发器存储已迁移到一实体一目录：${m.migrated} 条迁入 ${triggersRoot(options.dataDir)}` +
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

  /**
   * ★ D415：**先把上个进程留下的"还活着"的运行标成失败**（`running` / `paused` /
   *   `waiting-human`）——引擎与 gate 等待器都是进程内的，重启后它们已经没了。
   *
   * 不对账的后果（使用者 2026-12-01 撞到）：运行画面照旧显示「等你确认」，点了接口
   * 还回 200、把记录改成"已通过 / 运行中"，而谁也不会被唤醒——那条编排永远停在
   * 自相矛盾的状态里。理由与判据见 `workflows.ts` 的 `reconcileInterruptedWorkflowRun`。
   */
  const interruptedRuns: WorkflowRun[] = []
  if (options.keepInterruptedWorkflows === true) {
    // 夹具/演示 daemon：这些记录不是"被重启打断的"，它们本来就没活着过（见选项的注释）
    warn('启动对账已跳过（--keep-interrupted-workflows）：留着上个进程留下的编排运行')
  } else {
    for (const r of workflowRuns) {
      if (reconcileInterruptedWorkflowRun(r, Date.now())) interruptedRuns.push(r)
    }
  }
  for (const r of interruptedRuns) {
    await saveWorkflowRun(options.dataDir, r)
    warn(`编排运行 ${r.id} 被 daemon 重启打断，已标成失败：${String(r.error)}`)
  }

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
  /** 分析启动的短串行区：只保护"查重 → 写输入 → 提交 run"，不覆盖 run 本身。 */
  const memoryAnalysisStartTails = new Map<string, Promise<void>>()

  async function withMemoryAnalysisStart<T>(key: string, start: () => Promise<T>): Promise<T> {
    const previous = memoryAnalysisStartTails.get(key) ?? Promise.resolve()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => held)
    memoryAnalysisStartTails.set(key, tail)
    await previous
    try {
      return await start()
    } finally {
      release()
      if (memoryAnalysisStartTails.get(key) === tail) memoryAnalysisStartTails.delete(key)
    }
  }


  /** 已注册的 croner job（按 schedule id）；启停/更新/删除时同步。 */
  const scheduleJobs = new Map<string, Cron>()
  /** 同一触发器的 watcher 稳定检查、手动检查和事件投递共用这把锁串行。 */
  const triggerLocks = new Map<string, Promise<void>>()
  const directoryRuntimes = new Map<string, DirectoryWatchRuntime>()
  let triggerPendingDrainRunning = false
  let triggerPendingDrainTask: Promise<void> | null = null
  let triggerPendingDrainRef: (() => Promise<void>) | undefined
  let startDirectoryRuntimesRef: (() => Promise<void>) | undefined
  let triggersClosing = false
  let triggerSourceRef: ((s: Schedule, opts?: { manual?: boolean }) => Promise<void>) | undefined
  let triggerServiceRuntime: TriggerServiceRuntime | null = null
  let triggerServiceDependencies: TriggerDependencyManager | null = null
  let triggerServiceDrainRef: (() => Promise<void>) | undefined
  let triggerServiceDrainRunning = false
  let triggerServiceDrainRequested = false

  /** 让某个 schedule 的 croner job 与它当前状态一致（新建/启停/更新后调用）。 */
  function syncScheduleJob(s: Schedule): void {
    const existing = scheduleJobs.get(s.id)
    if (existing) {
      existing.stop()
      scheduleJobs.delete(s.id)
    }
    if (!s.enabled) return
    const cron = cronOf(s)
    if (cron === null) return
    // ⚠️ `protect: true`：上次触发还没跑完就不并发触发下一条——定时任务是
    //    无人值守的，两条同时跑会烧双份额度而且互相踩工作目录。
    const job = new Cron(cron, { protect: true }, () =>
      void (triggerSourceRef?.(s) ?? Promise.resolve()),
    )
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
   * 一个对话**实际会用到**哪些工作目录（D374 / D375）。
   *
   * 两个来源：
   *   · 现在算出来的那个（`resolveWorkDir`，与出 run 时同一个函数）；
   *   · 历史 root：`workRoot` 换过（升级 / 换机器）时老目录在别处，最后一条 run 记录里记着它。
   *     只认**名字是平台起的**（`chat-<ULID>` 或 D496 起的 `chat-<时间戳>`）——
   *     换成别的一律不碰。（D496 之前这里要求"名字 == `chat-<本对话 id>`"，
   *     新名字里没有 id，那条等式对它们永远不成立。）
   *
   * `auto` = 这个目录是**平台自己分配**的（`workDir` 为 null，或恰好等于默认路径）。
   * 只有这种目录才允许"清空即删"。
   */
  /**
   * ★★ D496：一条**新记录**的工作目录——有显式的就用它，没有就当场分配。
   *
   * 分配必须发生在**建记录的那一刻**（而不是等第一次 run）：D496 把自动目录的名字从
   * "对象 id"换成"创建时间到毫秒"之后，名字**推导不回来**了，所以路径只能记在记录上。
   * 反过来说，"这条任务/对话在哪儿干活"从此是一个**存下来的事实**，不再是每次现算的
   * 结论——换个 `--work-root` 也不会让老记录的目录突然飘到别处。
   *
   * 定时触发器只在自动分配模式下绑定新任务：每个新任务第一次开始执行时才分配目录，
   * 不写回触发器配置；延续同一个任务则始终沿用原任务已经绑定的目录。
   */
  const issueWorkDirFor = async (explicit: string | null, now: number): Promise<string> =>
    explicit ?? (await allocateWorkDir({ workRoot, subjectType: 'issue', now })).path

  const chatWorkDirsOf = async (
    conversation: Conversation,
  ): Promise<Array<{ dir: string; auto: boolean }>> => {
    const dir = resolveWorkDir({
      requested: conversation.workDir,
      subject: { type: 'conversation', id: conversation.id },
      fallbackId: conversation.id,
      workRoot,
    }).path
    /*
     * ★ D376：`auto` 判的**不是**"等不等于我这个对话的默认路径"，而是
     * "这个路径是不是平台自己起的名字"（`<workRoot>/chat-<ULID>` / `issue-<ULID>`）。
     * 反例（使用者实测）：B 的 workDir 非 null，但填的是 A 的自动目录 ⇒ 按"非 null
     * = 你指定的"判，A、B 都删完之后那间空屋会永远留着，还得人再去清单里删一遍。
     */
    const out = [{ dir, auto: isPlatformAllocatedWorkDir(dir, workRoot) }]
    if (conversation.workDir === null || out[0]!.auto) {
      const lastTurn = await store.lastChatTurnWithRun(conversation.id).catch(() => null)
      const lastRun = lastTurn?.runId ? await store.getRun(lastTurn.runId).catch(() => null) : null
      const ranDir = lastRun?.workDir
      /*
       * 历史 root：换过 `--work-root`（升级 / 换机器）时老目录在别处，最后一条 run
       * 记着它。认它的判据是**名字形状是平台起的**（`chat-<ULID>` 或 `chat-<时间戳>`），
       * 而不再要求"等于 `chat-<本对话 id>`"——D496 之后名字里已经没有 id 了，
       * 那条等式对新记录永远不成立。
       * 会不会因此把**别人的家**算进来？不会：`workDirUsersOf` 会把"另一个对话把它
       * 当自己的工作目录"如实报成 `sharedWith`，那种目录一个字节都不会动。
       */
      if (ranDir && ranDir !== dir && isPlatformAllocatedWorkDir(ranDir, workRoot)) {
        out.push({ dir: ranDir, auto: true })
      }
    }
    return out
  }

  /**
   * 所有对话此刻**实际在用**的工作目录（绝对路径，去重）。
   *
   * ★ D375：两个地方要它——孤儿目录清单（别把别人的家列成孤儿）、
   *   以及删孤儿时的守卫（别把别人的家删掉）。
   */
  const conversationUsedWorkDirs = async (): Promise<string[]> => {
    const set = new Set<string>()
    for (const other of await store.listConversations(workspaceId).catch(() => [])) {
      set.add(
        resolve(
          resolveWorkDir({
            requested: other.workDir,
            subject: { type: 'conversation', id: other.id },
            fallbackId: other.id,
            workRoot,
          }).path,
        ),
      )
    }
    /*
     * ★★ D496：**任务也要收进来**。改之前孤儿判据靠"从目录名里解出 id，再查这个实体
     *   还在不在"——任务那一支就是那样护住的。现在新目录名是时间戳（里面没有 id），
     *   那条判据对它们失效，只剩"这份活跃集合"能说明"这间屋还有人用"。
     *   漏掉任务的后果是**清单劝人删掉一个还在用的任务目录**，所以在这里补齐。
     */
    for (const issue of (await store.listIssues({ workspaceId, limit: 10_000 }).catch(() => null))
      ?.items ?? []) {
      set.add(
        resolve(
          resolveWorkDir({
            requested: issue.workDir,
            subject: { type: 'issue', id: issue.id },
            fallbackId: issue.id as string,
            workRoot,
          }).path,
        ),
      )
    }
    return [...set]
  }

  /**
   * 这个任务**实际用到**哪些目录（D380/D383）：它自己的目录（D496 起存在记录里，
   * 老记录按 `issue-<id>` 推导）+ 它名下每条 run 的 `workDir`（**可能不是它自己的目录**
   * ——使用者那个任务唯一那条 run 就落在另一个任务的自动目录里；这就是"目录被别的任务
   * 复用"的来源）。
   */
  const issueWorkDirsOf = async (issue: Issue): Promise<string[]> => {
    const dirs = new Set<string>()
    dirs.add(
      resolveWorkDir({
        // ★ D496：新任务把目录记在记录里；老任务（workDir 为 null）照旧按 id 推导
        requested: issue.workDir,
        subject: { type: 'issue', id: issue.id },
        fallbackId: issue.id as string,
        workRoot,
      }).path,
    )
    const page = await store.listRuns({ workspaceId, limit: 10_000 }).catch(() => null)
    for (const run of page?.items ?? []) {
      if (run.workDir === null || run.workDir === undefined) continue
      if (await runBelongsToIssue(store, run, issue.id)) dirs.add(run.workDir)
    }
    return [...dirs]
  }

  /**
   * ★★ D380/D383：删这个任务时，它的目录**会变成什么样**（只看，不动手）。
   *
   * `dirs` 由调用方给（DELETE 那边在删 run 之前就把 run.workDir 收集好了；
   * 预告那边自己算一遍）。返回的 plans 与对话侧同一个形状，界面按同一套话术说。
   */
  const issueCleanupPlansOf = async (
    issue: Issue,
    dirs: Iterable<string>,
  ): Promise<WorkDirPlan[]> => {
    const agent =
      issue.assignee?.type === 'agent'
        ? await store.getAgentById(issue.assignee.id as Agent['id']).catch(() => null)
        : null
    const managed = await managedPathsOf(agent)
    const plans: WorkDirPlan[] = []
    for (const dir of new Set(dirs)) {
      plans.push(
        await planWorkDirCleanup({
          workDir: dir,
          managed,
          auto: isPlatformAllocatedWorkDir(dir, workRoot),
          sharedWith: await workDirUsersOf(dir, { issueId: issue.id as string }),
        }),
      )
    }
    return plans
  }

  /**
   * ★★★ D383：**一个目录被谁用着**——对话的 `workDir` 指着它，或者**别的 run** 用过它。
   *
   * 为什么必须有第二类：使用者报的那个任务（「LLM 应用与 Agentic 系统 - 19」）唯一那条 run
   * 的 `workDir` 是 `issue-01M7B0CA…`——**另一个任务的自动目录**，而那间屋还被另外 7 条
   * run（任务 13–18）用着。只看对话的话，这里会判成"平台分配的、没别人用" ⇒ 清残留、
   * 甚至把整个目录删掉，把另外 7 个任务的家连锅端。
   *
   * `exclude` = 正在被删的那个对象（它自己的 run / 它自己的 workDir 不算"别人在用"）。
   */
  const workDirUsersOf = async (
    dir: string,
    exclude: { conversationId?: string; issueId?: string },
  ): Promise<WorkDirUser[]> => {
    const users: WorkDirUser[] = []
    const seen = new Set<string>()
    const push = (id: string, title: string, kind: string): void => {
      const key = `${kind}:${id}`
      if (seen.has(key)) return
      seen.add(key)
      users.push({ id, title })
    }
    for (const other of await store.listConversations(workspaceId).catch(() => [])) {
      if (other.id === exclude.conversationId) continue
      const otherDir = resolveWorkDir({
        requested: other.workDir,
        subject: { type: 'conversation', id: other.id },
        fallbackId: other.id,
        workRoot,
      }).path
      if (resolve(otherDir) === resolve(dir)) push(other.id, other.title, 'conversation')
    }
    const page = await store.listRuns({ workspaceId, limit: 10_000 }).catch(() => null)
    for (const run of page?.items ?? []) {
      if (run.workDir === null || run.workDir === undefined) continue
      if (resolve(run.workDir) !== resolve(dir)) continue
      const owner = await runOwnerOf(run)
      if (owner === null) continue
      if (owner.kind === 'issue' && owner.id === exclude.issueId) continue
      if (owner.kind === 'conversation' && owner.id === exclude.conversationId) continue
      push(owner.id, owner.title, owner.kind)
    }
    /*
     * ⚠️ 名字形状本身就是答案的那一类：`issue-<ULID>` 是**那个任务**的家。
     * 只靠 run 找不够——一条 run 都还没跑过的任务也有自己的目录（`ensureWorkDir`
     * 在受理时就建了），它照样算"有人在用"。
     */
    /*
     * ⚠️ D496：这里原来是 `/^issue-(<ULID>)$/` 解出 id 再查任务。新目录名是时间戳
     *   （里面没有 id），那条正则对新任务永远不成立——所以改成**按记录比对**：
     *   每个任务解析出它自己的目录，和这个路径比。老任务仍走 id 推导那一支，
     *   同一个循环里两种形状都覆盖。
     */
    for (const issue of (await store.listIssues({ workspaceId, limit: 10_000 }).catch(() => null))
      ?.items ?? []) {
      if (issue.id === exclude.issueId) continue
      const issueDir = resolveWorkDir({
        requested: issue.workDir,
        subject: { type: 'issue', id: issue.id },
        fallbackId: issue.id as string,
        workRoot,
      }).path
      if (resolve(issueDir) === resolve(dir)) push(issue.id as string, issue.title, 'issue')
    }
    return users
  }

  /**
   * 一条 run 的**所有者**（顺着 `derivedFrom` 链找到那个任务/对话的标题）。
   *
   * 审核/返工那条链上的 run，subject 是上一条 run 的 id——按"文件名/目录名"看它像
   * 独立的东西，其实是同一条任务的一部分。D383 的占用判定要按**所有者**算，否则
   * "同一条任务自己的一串 run"会被当成"别人在用"。
   */
  const runOwnerOf = async (run: Run): Promise<{ kind: 'issue' | 'conversation'; id: string; title: string } | null> => {
    let cursor: Run | null = run
    for (let depth = 0; depth < 3 && cursor; depth += 1) {
      const subject: Run['subject'] = cursor.subject
      if (subject.type === 'issue') {
        const issue = await store.getIssue(subject.id as Issue['id']).catch(() => null)
        return issue ? { kind: 'issue', id: issue.id as string, title: issue.title } : null
      }
      if (subject.type === 'conversation') {
        const conv = await store.getConversation(subject.id as ConversationId).catch(() => null)
        return conv ? { kind: 'conversation', id: conv.id as string, title: conv.title } : null
      }
      if (subject.type !== 'run') return null
      cursor = await store.getRun(subject.id as Run['id']).catch(() => null)
    }
    return null
  }

  /**
   * ★★ D375：删这个对话时，那些目录**会变成什么样**（只看，不动手）。
   *
   * 为什么要先算：确认框要把真实结果说出来——"里面还有 3 项产出，会留着" /
   * "没有产出，连目录一起删" / "另一个对话还在用它，原样不动"。念一句条件句
   * （"没有产出就删掉"）在真要删的那一刻等于什么都没说，而使用者恰好就是被
   * 那句话吓到的（他的原话：「我点删除对话，为什么提示我会删除」——那个目录其实
   * 是另一个对话的 workDir）。
   */
  const cleanupPlansOf = async (
    conversation: Conversation,
  ): Promise<{ auto: boolean; plans: WorkDirPlan[] }> => {
    if (conversation.experimentId !== undefined) return { auto: false, plans: [] }
    const dirs = await chatWorkDirsOf(conversation)
    const agent = await store.getAgentById(conversation.agentId).catch(() => null)
    const managed = await managedPathsOf(agent)
    const plans: WorkDirPlan[] = []
    for (const { dir, auto } of dirs) {
      // ★ D383：占用判定统一走 `workDirUsersOf`（对话的 workDir + 别的 run 的所有者）
      const sharedWith = await workDirUsersOf(dir, { conversationId: conversation.id })
      plans.push(await planWorkDirCleanup({ workDir: dir, managed, auto, sharedWith }))
    }
    return { auto: plans.length > 0 ? plans[0]!.auto : false, plans }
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
   * ★★ D523：这个 agent 的技能**会不会落到某个目录**？
   *
   * 判据只有一个：它实际用的那个 runtime 在描述表里有没有技能发现机制
   * （`RuntimeDescriptor.skills.kind !== 'none'`）。`generic` 声明的是 `'none'`
   * （我们没在真实 CLI 上验证过任何技能扫描形状，所以干脆不写文件）。
   *
   * 为什么要问这一句：`/名字` 命令与"钉住"都**承诺"正文在本次注入的技能目录里"**，
   * 而在 `'none'` 的 runtime 上一个文件都不会写——于是模型被告知去读一份根本不存在的
   * 文件（它要么白找一圈，要么凭印象编）。这不是"功能没做全"，是**说了做不到的话**。
   *
   * ⚠️ 解析不出来时按"会"处理：宁可多列一条（大不了那一条指空），也不要把一个能用
   *   的功能入口藏起来——解析不出来本来就是配置问题，而配置问题应该报在配置那一步。
   */
  async function agentSkillsReachable(agent: Agent | null | undefined): Promise<boolean> {
    if (agent === null || agent === undefined) return false
    const key = await effectiveRuntimeKeyOf(agent)
    try {
      return getRuntimeDescriptor(key).skills.kind !== 'none'
    } catch {
      return true
    }
  }

  /**
   * ★★ D524：这个对话的**全部命令**——一张表，清单与展开共用。
   *
   * 旧的写法是两条路由各算一遍"技能有哪些"（`listSkills` + `listExclusiveSkillNames`
   * + 去重），代码两份、迟早分叉；现在抽到这里，内置与技能收进同一个数组，
   * 每条都是同一个 `SlashCommand` 接口（`/kb` 是 `kind: 'builtin'`，技能是
   * `skillCommand()` 造的 `kind: 'skill'`）。
   *
   * ⚠️ 技能命令**不进** `SLASH_COMMANDS` 全局表（那是纯函数匹配用的、不读会话；
   *   技能命令必须读会话才知道有哪些）。这张表是"这个对话"的——所以：
   *   · 读不到执行者（agent 为 null）⇒ 只有内置；
   *   · D523（runtime 不落地技能文件）⇒ 只有内置；
   *   · 技能与内置撞名 ⇒ 技能不进表（内置优先，列了也发不出去）。
   *
   * ⚠️ 读 SKILL.md 取 `description` 的代价在这里付**一次**（清单和展开共享结果）。
   */
  async function commandsFor(agent: Agent | null | undefined): Promise<SlashCommand[]> {
    const builtin = [...SLASH_COMMANDS]
    if (agent === null || agent === undefined) return builtin
    if (!(await agentSkillsReachable(agent))) return builtin
    const taken = new Set(builtin.map((c) => c.name.toLowerCase()))
    const fromLibrary = (await store.listSkills(agent.workspaceId)).filter((s) =>
      agent.skillIds.includes(s.id),
    )
    const owner = agentSkillOwner(agent.id)
    const exclusiveNames = await store.listExclusiveSkillNames(owner)
    const exclusive = await Promise.all(
      exclusiveNames.map(async (name) => {
        const body = (await store.getExclusiveSkill(owner, name)) ?? ''
        return { name, description: extractSkillMeta(body).description ?? null, skillPack: undefined }
      }),
    )
    const seen = new Set<string>()
    const skills = [...fromLibrary, ...exclusive].filter((s) => {
      const key = s.name.toLowerCase()
      if (taken.has(key) || seen.has(key)) return false
      seen.add(key)
      return true
    })
    return [
      ...builtin,
      ...skills.map((s) => skillCommand(s.name, s.description, s.skillPack?.id)),
    ]
  }

  /**
   * ★★ D524：命令表 → 弹层清单的形状（`GET /api/slash` 的 `items`）。
   * kind 随条目自带（`'builtin'` / `'skill'`），description 只在有值时带出去。
   */
  function itemShape(commands: readonly SlashCommand[]): Array<{
    name: string
    usage: string
    kind: 'builtin' | 'skill'
    description?: string
  }> {
    return commands.map((c) => ({
      name: c.name,
      usage: c.usage,
      kind: c.kind,
      ...(c.description ? { description: c.description } : {}),
    }))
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

  /*
   * 「本地安装清单」的来源：给了 `--skills-catalog` 就用给的，否则用**仓库那份的
   * GitHub raw 地址**（D460：数据不在包里了）。
   *
   * ★ 取一次就够（使用者："切换到页面只去远端拿一次……多一个刷新按钮，用户点了才刷新"）：
   *   这里缓存第一次的结果，`?refresh=1` 才重取。缓存放在进程内而不是磁盘上——
   *   "不做本地兜底"是同一条决定的另一半。
   * ⚠️ 本地路径（开发/测试）**不缓存**：清单是使用者会手改的文件，缓存它只会让改动看不见。
   */
  const skillListSource: string = options.skillListPath ?? DEFAULT_SKILL_LIST_URL
  const skillListIsUrl = /^https?:\/\//i.test(skillListSource)
  let skillListCached: Awaited<ReturnType<typeof loadSkillList>> | null = null
  async function readSkillList(refresh: boolean): Promise<Awaited<ReturnType<typeof loadSkillList>>> {
    if (skillListIsUrl) {
      if (!refresh && skillListCached !== null) return skillListCached
      const fetched = await fetchSkillList({
        url: skillListSource,
        githubProxy: options.githubProxy ?? null,
        ...(options.skillListFetch ? { fetchImpl: options.skillListFetch } : {}),
      })
      skillListCached = fetched
      return fetched
    }
    return loadSkillList(skillListSource)
  }

  const registry = new RunRegistry()
  const locks = new WorkDirLocks()
  const semaphore = new Semaphore(options.maxConcurrentRuns ?? 20)
  let resolveTeamDaemonUrl!: (url: string) => void
  const teamDaemonUrl = new Promise<string>((resolveUrl) => {
    resolveTeamDaemonUrl = resolveUrl
  })
  const teamRuntime: {
    service: TeamService | null
    prepareRun: (run: Run) => Promise<Awaited<ReturnType<TeamService['prepareRun']>>>
    runFinished: (run: Run) => Promise<void>
  } = {
    service: null,
    prepareRun: async (run) => (teamRuntime.service ? await teamRuntime.service.prepareRun(run) : null),
    runFinished: async (run) => {
      if (teamRuntime.service) await teamRuntime.service.runFinished(run)
    },
  }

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

  const executor = new RunExecutor(
    {
      store,
      dataDir: options.dataDir,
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
    ...(options.sandboxMode && options.sandboxMode !== 'none'
      ? { sandbox: { mode: options.sandboxMode } }
      : {}),
    teamHooks: teamRuntime,
    onWarn: warn,
    },
    {
      ...(options.workDirWaitMs === undefined ? {} : { workDirWaitMs: options.workDirWaitMs }),
      ...(options.workDirHeartbeatMs === undefined
        ? {}
        : { workDirHeartbeatMs: options.workDirHeartbeatMs }),
    },
  )
  /**
   * S1 的自动串接：执行完成后找一个**不同的** agent 来审。
   *
   * 两条约束在这里落地：
   *   - **reviewer ≠ executor**（INV-1~3）：找审核者时直接排除执行者；
   *   - **回路边界**（INV-14）：链路深度超限就不再派生，避免
   *     "改 → 审 → 再改 → 再审" 无限循环烧 token。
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
  const teamService = new TeamService({
    store,
    workspaceId,
    workRoot,
    teamMcpConfigRoot: join(options.dataDir, 'team-mcp'),
    defaultRuntimeKey: runtimeKey,
    daemonUrl: async () => await teamDaemonUrl,
    submitRun: async (request, trigger, internalOptions) =>
      await executor.submit(request, trigger, internalOptions),
    cancelRun: async (runId) => await executor.cancel(runId),
    warn,
    info,
  })
  teamRuntime.service = teamService


  // ══════════════════════════════════════════════════════════════════
  /**
   * 分批第 137 批（§12.42 第 ③ 步）删掉了「起一轮审核」的唯一实现（`startDraftAudit`）
   * 与两份审核任务书；D333 之后连沉淀这条线本身也退了场，这里不再留任何东西。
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

  // ══════════════════════════════════════════════════════════════════
  // ★ 先收口上次遗留的 run，**再**跑启动对账（FR-RUNTIME-11）
  // ══════════════════════════════════════════════════════════════════
  //
  // 顺序不能反：结果摘要只给终态 run 补；上次留下 running 等陈旧状态的 run 必须先
  // 被标成 failed，才会进入后面按游标推进的候选集。收口与对账都在起 HTTP 服务前完成。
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
   * ★ 2026-11（D149）：八段"每次启动都要做一次"的事收进了一个函数（`reconcileStartup`）。
   *
   * 为什么：它们原来散在两百行里，而**顺序**只写在注释里——最要命的那条是
   * "`owner`/`entries` 写回必须排老字段清理之后"（反了会让清理"没东西可清"，日志里
   * 那句"清了谁"随之消失，`agent-legacy-cleanup.test.ts` 当场抓过）。现在顺序是
   * **数据**（`RECONCILE_PLAN` 的 `needs`），有判据、也有运行时自检。
   */
  const reconcileResult = await reconcileStartup({
    store,
    workspaceId,
    triggers: schedules,
    workflows,
    info,
    warn,
    ...(options.installVendorSkills === undefined ? {} : { installVendorSkills: options.installVendorSkills }),
  })

  if (options.profile === 'dev') {
    const workspace = await store.getWorkspace(workspaceId)
    const defaultAgentId = workspace?.defaultAgentId ?? null
    const preferred =
      defaultAgentId === null
        ? null
        : await store.getAgentById(defaultAgentId as Agent['id']).catch(() => null)
    const executor =
      preferred !== null && canBeDispatched(preferred)
        ? preferred
        : await platformMemberOf(store, workspaceId, 'assistant')
    if (executor === null || !canBeDispatched(executor)) {
      warn('开发版默认触发器未安装：没有可派发任务的默认智能体')
    } else {
      const ensured = await ensureDevDefaultTriggerServices({
        profile: options.profile,
        dataDir: options.dataDir,
        executorId: executor.id,
        store: triggerServiceStore,
      })
      for (const id of ensured.installedIds) {
        const installed = triggerServiceStore.get(id)
        if (installed !== null) info(`已安装开发版触发服务「${installed.manifest.name}」`)
      }
      for (const id of legacyDevDefaultTriggerIds(schedules)) {
        const index = schedules.findIndex((schedule) => schedule.id === id)
        if (index === -1) continue
        schedules.splice(index, 1)
        scheduleJobs.get(id)?.stop()
        scheduleJobs.delete(id)
        directoryRuntimes.get(id)?.stop()
        directoryRuntimes.delete(id)
        await removeSchedule(options.dataDir, id)
        info('已移除改用程序触发服务的旧版开发默认触发器')
      }
    }
  }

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

  const appUpdateManager: AppUpdateManager | null = options.appUpdate
    ? await createAppUpdateManager({
        ...options.appUpdate,
        dataDir: options.dataDir,
        protectedPaths: [
          workRoot,
          skillsRoot,
          skillsMineRoot,
          voiceRoot,
          ...(options.appUpdate.protectedPaths ?? []),
        ],
        activeRunCount: options.appUpdate.activeRunCount ?? (() => executor.activeCount),
      })
    : null

  const chatCommands = new ChatCommandManager({
    logDir: join(options.dataDir, 'logs', 'commands'),
  })

  // ── Host 校验：防 DNS rebinding ──
  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      warn(`请求处理失败：${String(err)}`)
      if (!res.headersSent) sendJson(res, 500, { error: String(err) })
      else res.end()
    })
  })

  /**
   * ★ D426：「本机目录里的技能」扫描结果的短缓存。
   *
   * 为什么需要：这个一进来就要扫 3 个目录的地方从"页签切过来才扫"变成了**技能页
   * 一打开就扫**（列表下方那一段与目录开关都在同一屏）。扫描本身是只读浅扫（最多
   * 两层、上限 200 条），但它在网络盘/挂载目录上会真的慢，而这一页每次挂载都会读一遍。
   *
   * 三条规矩：
   *   · 键 = workspace + 可见目录集合 + 候选表路径 —— 三者任一变了就是另一份数据；
   *   · 活 5 秒 —— 使用者在 Finder 里放了新技能，最多等这一下；
   *   · **装/卸载技能立刻失效** —— 装完那一条本来要立刻从这一段消失，等 5 秒会被
   *     当成"装了没生效"（这个仓库最怕的那种"界面不跟数据走"）。
   *
   * ⚠️ 变量在 daemon 工厂里而不是模块级：同一个测试进程里会起好几个 daemon
   *   （不同数据目录/不同夹具目录），模块级缓存会让它们互相喂对方的数据。
   */
  let localSkillScanCache: {
    key: string
    at: number
    payload: LocalSkillScanPayload
  } | null = null
  const LOCAL_SKILL_SCAN_TTL_MS = 5_000

  const TRIGGER_RUNTIME_BOOTSTRAP = Symbol('trigger-runtime-bootstrap')

  async function handle(req: typeof TRIGGER_RUNTIME_BOOTSTRAP): Promise<void>
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  async function handle(
    req: IncomingMessage | typeof TRIGGER_RUNTIME_BOOTSTRAP,
    res?: ServerResponse,
  ): Promise<void> {
    if (req === TRIGGER_RUNTIME_BOOTSTRAP) {
      triggerSourceRef = runTriggerSource
      triggerPendingDrainRef = drainAllTriggerPending
      startDirectoryRuntimesRef = startDirectoryRuntimes
      triggerServiceDrainRef = drainTriggerServiceDeliveries
      experimentAgentRunGateway = {
        start: startExperimentAgentRun,
        inspect: inspectExperimentAgentRun,
      }
      return
    }
    if (res === undefined) throw new Error('请求处理缺少响应对象')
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

        /**
         * ★★ D384：**用一条既有任务起一次编排运行**（"任务 → 编排"的两个入口共用：
         * `POST /api/workflows/:id/run` 新建任务后用它，`POST /api/issues/:id/run-workflow`
         * 则拿一条已经存在的任务用它）。
         *
         * 为什么必须收成一处：编排运行的身份是 `issueId`——`{{task}}`、节点 run 的
         * subject、运行画面按任务反查，全都指着它。两处各拼一次，迟早在"任务从哪来"
         * 这件事上分叉（一处建 issue、一处不建，或者 subject 挂错）。
         */
        async function startWorkflowRunForIssue(
          wf: Workflow,
          issue: Issue,
          workDir: string | null,
        ): Promise<WorkflowRun> {
          const nowMs = Date.now()
          const run: WorkflowRun = {
            id: ulid() as WorkflowRun['id'],
            issueId: issue.id as string,
            workflowId: wf.id,
            workDir,
            status: 'queued',
            steps: [],
            gateFeedback: null,
            taskAppend: null,
            error: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          }
          workflowRuns.push(run)
          await persistWorkflowRun(run)
          // 后台执行（不 await——请求立即返回；前端轮询 run 状态看进度）
          void launchWorkflowRun(run)
          return run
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
          /*
           * ★★ D384：任务可能**只写了标题**（`description` 为空）——「新建任务」里
           * 一句话会被 `splitRequest` 拆成标题 + 描述，短句子描述就是空的。
           * 编排里的 `{{task}}` 若拿到空串，agent 收到的就是"任务是：（空）"，
           * 而界面上一点异常都没有（静默的错）。所以空描述回落成标题。
           */
          const taskPrompt =
            (taskIssue?.description ?? '').trim() !== ''
              ? (taskIssue?.description ?? '')
              : (taskIssue?.title ?? '')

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
              // ★ D404：编排声明"允许同目录并行"时，节点 run 也带这个标记
              // ★ D405：编排节点 run 带上"这次编排运行"的 id ⇒ 同一任务的并行分支共享锁
              taskId: run.id,
              limits: { maxTurns: null, timeoutMs: null },
            }, 'workflow')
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
    const requestPath = url.pathname
    const remoteDirectoryPath =
      requestPath === '/api/remote-directory' || requestPath.startsWith('/api/remote-directory/')
    if (
      options.allowLan === true &&
      !isAllowedLanPeerRequest(req.socket.remoteAddress, requestPath)
    ) {
      sendJson(res, 403, {
        error: '开启 --allow-lan 后，其他机器只允许访问远端下载目录',
      })
      return
    }
    const allowLanRemoteDirectory =
      options.allowLan === true && options.profile === 'remote' && remoteDirectoryPath

    // 只有本机来源可用。攻击者能让域名解析到 127.0.0.1，但改不了 Host。
    if (
      !isAllowedHost(host, server.address() as AddressInfo | null) &&
      !(allowLanRemoteDirectory && isAllowedLanHost(host, server.address() as AddressInfo | null))
    ) {
      sendJson(res, 403, {
        error: `拒绝访问：Host 头 ${JSON.stringify(host)} 不在允许列表内${
          allowLanRemoteDirectory ? '（只接受回环或局域网私有 IPv4 地址）' : '（只接受回环地址）'
        }`,
      })
      return
    }

    if (
      req.method === 'POST' &&
      requestPath === ['', 'api', 'experiments', 'conversations'].join(String.fromCharCode(47))
    ) {
      res.setHeader('Cache-Control', 'no-store')
      const origin = req.headers.origin
      if (typeof origin === 'string' && origin !== '' && !isLoopbackOrigin(origin)) {
        sendJson(res, 403, { code: 'origin_not_allowed', error: '实验管理接口只允许本机页面访问' })
        return
      }
      if (experimentRuntime === null) {
        sendJson(res, 503, { code: 'experiments_unavailable', error: '实验运行设施尚未就绪' })
        return
      }
      const runtime = experimentRuntime
      const body = (await readJsonBody(req)) as {
        title?: unknown
        agentId?: unknown
        text?: unknown
      }
      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      const agentId = typeof body.agentId === 'string' ? body.agentId : ''
      if (title.length > 200) {
        sendJson(res, 400, { code: 'invalid_title', error: '标题不能超过 200 个字符' })
        return
      }
      const agent = await store.getAgentById(agentId as Agent['id'])
      if (!agent || agent.workspaceId !== workspaceId) {
        sendJson(res, 400, { code: 'agent_not_found', error: '执行者不存在' })
        return
      }
      if (!canChat(agent)) {
        sendJson(res, 400, { code: 'agent_no_chat', error: `「${agent.name}」不参与对话` })
        return
      }
      const experimentTitle =
        title !== '' ? title : text === '' ? '未命名实验' : titleFromText(text)
      const experiment = await runtime.createExperiment(experimentTitle)
      const now = Date.now()
      const conversation: Conversation = {
        id: ulid() as ConversationId,
        workspaceId,
        agentId: agent.id,
        skillIds: [],
        title: title !== '' ? title : text === '' ? '' : titleFromText(text),
        workDir: experiment.workDir,
        experimentId: experiment.id,
        createdAt: now,
        updatedAt: now,
        lastTurnAt: null,
        lastSeenTerminalTurnId: null,
        pinnedAt: null,
        externalPaths: [],
        turnCount: 0,
      }
      try {
        await store.insertConversation(conversation)
      } catch (error) {
        await runtime.store.discardDraft(experiment.id).catch(() => undefined)
        throw error
      }
      if (text === '') {
        sendJson(res, 201, { experiment, conversation, turn: null, runId: null, failure: null })
        return
      }
      const out = await teamService.withConversationWrite(conversation.id, () =>
        submitChatTurn(store, executor, conversation, agent, text, now, workRoot, {
          dataDir: options.dataDir,
          experiment: {
            id: experiment.id,
            status: experiment.status,
            flowVersion: null,
          },
        }),
      )
      sendJson(res, 201, { experiment, ...out })
      return
    }

    if (await handleExperimentHttp({
      req,
      res,
      requestPath,
      runtime: experimentRuntime,
      agentRuns: experimentAgentRunGateway,
    })) return

    // 触发器是定时任务的上位模型；新界面走 `/api/triggers`，旧接口与旧客户端
    // 继续走 `/api/schedules`。两条地址只在这里归一，下面只有一套路由实现。
    const path =
      requestPath === '/api/triggers'
        ? '/api/schedules'
        : requestPath.startsWith('/api/triggers/')
          ? `/api/schedules/${requestPath.slice('/api/triggers/'.length)}`
          : requestPath

    if (
      options.profile === 'remote' &&
      (requestPath === '/api/remote-directory' ||
        requestPath.startsWith('/api/remote-directory/'))
    ) {
      const origin = req.headers.origin
      if (
        typeof origin === 'string' &&
        origin !== '' &&
        !isLoopbackPageOrigin(origin) &&
        !(options.allowLan === true && isLanPageOrigin(origin))
      ) {
        sendJson(res, 403, {
          error:
            options.allowLan === true
              ? '远端下载目录只允许本机或局域网页面访问'
              : '远端下载目录只允许本机页面访问',
        })
        return
      }
      if (typeof origin === 'string' && origin !== '') {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
      }
      res.setHeader('Cache-Control', 'no-store')
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
        res.statusCode = 204
        res.end()
        return
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: '远端下载目录只接受 GET' })
        return
      }
      if (requestPath === '/api/remote-directory') {
        sendJson(res, 200, await listRemoteDirectory(store, workspaceId))
        return
      }
      const match = /^\/api\/remote-directory\/(skills|agents)\/(.+)$/.exec(requestPath)
      if (match === null) {
        sendJson(res, 404, { error: '远端目录条目不存在' })
        return
      }
      let entryName: string
      try {
        entryName = decodeURIComponent(match[2]!)
      } catch {
        sendJson(res, 400, { error: '条目名编码不合法' })
        return
      }
      const item =
        match[1] === 'skills'
          ? await readRemoteSkillPackage(store, workspaceId, entryName)
          : await readRemoteAgentPackage(store, workspaceId, entryName)
      if (item === null) {
        sendJson(res, 404, { error: '远端目录条目不存在或不可下载' })
        return
      }
      sendJson(res, 200, item)
      return
    }

    if (requestPath === '/api/trigger-services' || requestPath.startsWith('/api/trigger-services/')) {
      await handleTriggerServiceRoutes(req, res, requestPath, url)
      return
    }

    const webhookMatch = /^\/api\/webhooks\/([^/]+)$/.exec(path)
    if (webhookMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'Webhook 入口只接受 POST' })
        return
      }
      const triggerId = decodeURIComponent(webhookMatch[1]!)
      const trigger = schedules.find((item) => item.id === triggerId)
      const source = trigger ? sourceOf(trigger) : null
      if (
        !trigger ||
        source?.kind !== 'webhook' ||
        !trigger.enabled ||
        trigger.workspaceId !== workspaceId
      ) {
        sendJson(res, 404, { error: 'Webhook 触发器不存在或已停用' })
        return
      }
      let raw: Buffer
      try {
        raw = await readRawBody(req)
      } catch (error) {
        sendJson(res, 413, { error: String(error instanceof Error ? error.message : error) })
        return
      }
      if (source.secretEnv !== null) {
        const secret = process.env[source.secretEnv]
        if (!secret) {
          sendJson(res, 503, {
            error: `Webhook 凭据环境变量 ${source.secretEnv} 未设置`,
            code: 'webhook_secret_unavailable',
          })
          return
        }
        const signatureValue = req.headers[source.signatureHeader.toLowerCase()]
        const signature = Array.isArray(signatureValue) ? signatureValue[0] ?? null : signatureValue ?? null
        if (!verifyHmacSha256(secret, raw.toString('utf8'), signature)) {
          sendJson(res, 401, { error: 'Webhook 签名校验失败', code: 'webhook_signature_invalid' })
          return
        }
      }
      let body: Record<string, unknown>
      try {
        const parsed = raw.length === 0 ? {} : (JSON.parse(raw.toString('utf8')) as unknown)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('请求体必须是 JSON 对象')
        }
        body = parsed as Record<string, unknown>
      } catch (error) {
        sendJson(res, 400, { error: `Webhook 请求体不合法：${String(error)}` })
        return
      }
      const headerValue = (name: string): string | null => {
        const value = req.headers[name.toLowerCase()]
        if (Array.isArray(value)) return value[0] ?? null
        return value ?? null
      }
      const eventType =
        headerValue(source.eventHeader)?.trim() ||
        (typeof body['type'] === 'string' ? body['type'].trim() : '') ||
        (typeof body['action'] === 'string' ? body['action'].trim() : '') ||
        'webhook.received'
      const deliveryId =
        headerValue(source.deliveryHeader)?.trim() ||
        (typeof body['id'] === 'string' ? body['id'].trim() : '') ||
        createHash('sha256').update(raw).digest('hex')
      const context = {
        event: { type: eventType, deliveryId },
        body,
        ...body,
      }
      const correlationKey = correlationKeyFromContext(trigger, context)
      if (correlationKey === null) {
        sendJson(res, 422, {
          error: '关联键模板缺少字段，事件未执行',
          code: 'webhook_correlation_missing',
        })
        return
      }
      const event: PendingTriggerEvent = {
        id: stableEventId(trigger.id, {
          dedupeKey: deliveryId,
          type: eventType,
          correlationKey,
        }),
        sourceId: trigger.id,
        type: eventType,
        receivedAt: Date.now(),
        occurredAt: Date.now(),
        correlationKey,
        dedupeKey: deliveryId,
        payload: body,
        queuedAt: Date.now(),
        attempts: 0,
      }
      if (await pendingEventExists(options.dataDir, trigger.id, event.id)) {
        await recordIgnoredTriggerEvent(
          trigger,
          event,
          'duplicate-pending',
          '同一 Webhook 投递已在待处理队列中，未重复入队',
        )
        sendJson(res, 202, { accepted: false, duplicate: true, eventId: event.id })
        return
      }
      const processed = await listThreadCheckpoints(options.dataDir, trigger.id)
      const alreadyProcessed = [...processed.values()].some((entry) =>
        entry.checkpoint.processedEventIds.includes(event.id),
      )
      if (alreadyProcessed) {
        await recordIgnoredTriggerEvent(
          trigger,
          event,
          'duplicate-processed',
          '同一 Webhook 投递此前已经处理，未重复触发',
        )
        sendJson(res, 202, { accepted: false, duplicate: true, eventId: event.id })
        return
      }
      event.trace = {
        source: 'webhook',
        receivedAt: event.receivedAt,
        dedupe: 'accepted',
      }
      await savePendingEvent(options.dataDir, trigger.id, event)
      queueMicrotask(() => void triggerSourceRef?.(trigger))
      sendJson(res, 202, { accepted: true, eventId: event.id, correlationKey })
      return
    }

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

    if (await handleTeamRoutes(req, res, path, { service: teamService })) return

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
     * 目录由 `fs-scope.ts` 算。FileViewer 读取允许本机任意路径；**写入**才要求真实
     * 路径落在 scope 内，并且只收 UTF-8 文本、256 KB 上限、JSON 可 parse、原子写。
     */
    // scope 里可能带 `/`（`wf-agent:<wid>/<aid>`），所以用贪婪前缀、只把最后一段当动作
    const fsMatch = /^\/api\/fs\/(.+)\/(files|file-lines|file|exists|open-plan|open)$/.exec(path)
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
      const policy = fileOpenPolicyOf(await store.getWorkspace(workspaceId))
      if (fsMatch[2] === 'files' && req.method === 'GET') {
        try {
          sendJson(res, 200, await listScope(dir, url.searchParams.get('dir') ?? ''))
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
        }
        return
      }
      if (fsMatch[2] === 'open-plan' && req.method === 'GET') {
        await sendFileOpenPlan(res, dir, url.searchParams.get('path') ?? '', policy, {
          allowWrite: true,
        })
        return
      }
      if (fsMatch[2] === 'open' && req.method === 'POST') {
        await performFileOpenAction(req, res, dir, policy)
        return
      }
      if (fsMatch[2] === 'file' && req.method === 'GET') {
        await sendWorkFile(res, req, dir, url.searchParams.get('path') ?? '', policy)
        return
      }
      if (fsMatch[2] === 'file-lines' && req.method === 'GET') {
        await sendWorkFileLines(res, url.searchParams, dir, url.searchParams.get('path') ?? '', policy)
        return
      }
      /*
       * ★★ D507：同上，但按**一个 fs scope**（技能目录 / 智能体目录）问——查看器在那两处
       * 也能打开文件，判据必须一样，否则同一条路径在两处一蓝一灰。
       */
      if (fsMatch[2] === 'exists' && req.method === 'GET') {
        const raw = url.searchParams.getAll('path')
        if (raw.length > MAX_EXISTS) {
          sendJson(res, 400, { error: `一次最多查 ${MAX_EXISTS} 条路径` })
          return
        }
        sendJson(res, 200, { paths: await existingReadPaths(dir, raw) })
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
      const result = await revealInFileManager({ path: resolveHomePath(asked) ?? asked })
      if (!result.ok) {
        const status = result.code === 'no_opener' ? 409 : result.code === 'not_found' ? 404 : 400
        sendJson(res, status, { error: result.error, code: result.code })
        return
      }
      sendJson(res, 200, { ok: true, path: result.path })
      return
    }

    if (req.method === 'POST' && path === '/api/fs/terminal') {
      const raw = (await readJsonBody(req)) as { path?: unknown }
      const asked = typeof raw?.path === 'string' ? raw.path : ''
      if (asked.trim() === '') {
        sendJson(res, 400, { error: '需要 path', code: 'path_required' })
        return
      }
      const result = await openTerminalAt({ path: resolveHomePath(asked) ?? asked })
      if (!result.ok) {
        const status = result.code === 'no_opener' ? 409 : result.code === 'not_found' ? 404 : 400
        sendJson(res, status, { error: result.error, code: result.code })
        return
      }
      sendJson(res, 200, { ok: true, path: result.path })
      return
    }

    if (
      await handleHealthRoutes({
        req,
        res,
        path,
        collect: async () => {
          const versionInfo = await readVersionInfo()
          return collectHealthReport({
            backend,
            descriptor,
            store,
            dataDir: options.dataDir,
            workDir: options.workRoot ?? fallbackWorkRoot(options.dataDir),
            skillsDir: skillsRoot,
            protocolVersion: LOCAL_PROTOCOL_VERSION,
            version: versionInfo.version,
            commit: versionInfo.commit,
            webBuild: await webBuildId(),
            sandboxMode: options.sandboxMode ?? 'none',
            activeRunCount: executor.activeCount,
            startedAt,
            debug: options.debug === true,
            appUpdate: appUpdateManager?.getState() ?? null,
            ...(options.gitProbe === undefined ? {} : { gitProbe: options.gitProbe }),
          })
        },
      })
    ) {
      return
    }

    if (
      await handleMaintenanceRoutes({
        req,
        res,
        path,
        dataDir: options.dataDir,
        activeRunCount: () => executor.activeCount,
        store,
      })
    ) {
      return
    }

    if (req.method === 'POST' && path === '/api/workdirs/allocate') {
      const allocated = await allocateWorkDir({
        workRoot,
        subjectType: 'issue',
        now: Date.now(),
      })
      sendJson(res, 200, { path: allocated.path })
      return
    }

    /**
     * ★★ D381：**这个目录已经是谁的工作目录**（新建对话时填目录的即时提示）。
     *
     * 使用者昨天正是这样撞上的：把 A 的目录填进了 B（B 的 `workDir` 非 null 指向
     * `chat-<A id>`）。当时界面一个字都没说，直到删 A 的时候才发现那间屋是 B 的家。
     * 这条只读接口把"谁在用"如实列出来；界面在输入框下面提示一句，**不拦**。
     *
     * 判据与"删对话/删任务"那两处同一个函数（`resolveWorkDir`），所以"界面说的"
     * 与"真删时认的"不会分叉。任务那一侧没有 `workDir` 字段——它的目录是
     * `<workRoot>/issue-<id>`（判据同 `isPlatformAllocatedWorkDir`）。
     */
    if (req.method === 'GET' && path === '/api/workdirs/usage') {
      const usageUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const raw = (usageUrl.searchParams.get('path') ?? '').trim()
      if (raw === '') {
        sendJson(res, 400, { error: '需要 path（绝对路径）' })
        return
      }
      const target = resolvePathInput(raw)
      const users: Array<{ kind: 'conversation' | 'issue'; id: string; title: string }> = []
      for (const other of await store.listConversations(workspaceId).catch(() => [])) {
        const dir = resolveWorkDir({
          requested: other.workDir,
          subject: { type: 'conversation', id: other.id },
          fallbackId: other.id,
          workRoot,
        }).path
        if (resolve(dir) === target) users.push({ kind: 'conversation', id: other.id, title: other.title })
      }
      const issuesPage = await store.listIssues({ workspaceId, limit: 200 }).catch(() => null)
      for (const issue of issuesPage?.items ?? []) {
        if (resolve(join(workRoot, `issue-${issue.id}`)) === target) {
          users.push({ kind: 'issue', id: issue.id as string, title: issue.title })
        }
      }
      sendJson(res, 200, { path: target, users })
      return
    }

    /**
     * ★★ D494：**使用指南**（只读，两条）。
     *
     *   GET /api/docs        → 目录清单（每篇的 slug / 标题 / 摘要；目录不在就如实说）
     *   GET /api/docs/{slug} → 一篇的正文（markdown 原文，界面用自己的渲染器画）
     *
     * 为什么由 daemon 发而不是打进前端产物：正文住在 `docs/guide/*.md`（**单一来源**，
     * GitHub 上也能读），打进构建产物就等于多了一份要同步的副本。只读、无副作用，
     * 所以不需要权限校验（与静态产物同级）。
     */
    if (await handleGuideRoutes({ req, res, path })) return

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
            // ★ D530：这个 runtime 认哪种 subagent 定义格式（界面据此警告
            //   "智能体自带的定义在这个 runtime 上用不上"）。`dir`/`runtimeHomeSubdir`
            //   是内部投递细节，界面只要知道"认哪个扩展名"。
            subagents:
              desc.subagents.kind === 'files'
                ? { kind: 'files', extension: desc.subagents.extension }
                : { kind: 'none' },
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
        // ★ 2026-12（git 部分检出）：git 在不在，界面上要能说清——GitHub 安装
        //   整条路都依赖它（sparse checkout），缺了它装 GitHub 技能/智能体只会
        //   得到一个"git 命令失败"的错误，不如「关于」页直接讲明白。
        git: gitEnv,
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
        // ★ D349：调试视图开关（默认关）。页面据此决定**显示不显示短 id**——
        //   这一格只有"跟我说一个东西"时才有用，日常是噪声。
        debug: options.debug === true,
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
        // 设置页据此显示全局触发任务并发上限；所有触发服务共用这一份额度。
        triggerMaxConcurrentRuns: settings.triggerMaxConcurrentRuns,
        // §10.5 第 ③ 条：界面上要能看到并关掉"审核者真执行草稿脚本"
        allowReviewerScriptRun: settings.allowReviewerScriptRun,
        // ★ 分批第 187 批：设置页要能读到当前值（空串 = 直连）
        githubProxy: settings.githubProxy,
        // 文件打开策略：设置页据此渲染每类文件是否进入 FileViewer 及大小上限。
        fileOpenPolicy: settings.fileOpenPolicy,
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
        /**
         * ★★ D497：**这一版软件是什么版本**（使用者："增加版本号管理，并在设置中显示"）。
         *
         * 与上面两条的分工写清楚，免得三个"版本"混成一个：
         *   · `protocolVersion` = **接口协议**的版本（客户端与 daemon 的约定）；
         *   · `webBuild`       = **这一版界面**（构建产物名，回答"你刷新过没有"）；
         *   · `version`        = **这个产品**的版本（根 `package.json`，由 `pnpm run release` 维护）。
         * `commit` 是它的补充（当前检出的提交，前 7 位）；整包分发没有 `.git` 时是 `null`，
         * 那时界面**不显示那一截**——而不是写"未知"（没有提交号不是缺陷）。
         */
        ...(await readVersionInfo()),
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
          // ★ 2026-12：内置斜杠命令（`/api/slash*`）。界面靠它决定弹不弹"/ 提示"——
          //   旧 daemon 上这两个路径是 404，没有标志的话界面只能撞一次再自己吞掉，
          //   那正是"失败了却看起来一切正常"的形状（见 `Capability.ConversationFiles`）。
          Capability.SlashCommands,
          // ★ 2026-12：任务工作台（完整列表 + 已读/确认游标）。旧 daemon 没有这两组路由，
          //   界面继续用旧看板，且不发工作台请求。
          Capability.IssueWorkbench,
          Capability.DataBackup,
          Capability.SystemHealth,
          Capability.TeamCollaboration,
          ...(appUpdateManager ? [Capability.AppUpgrade] : []),
        ],
      })
      return
    }

    if (
      await handleAppUpdateRoutes({
        req,
        res,
        path,
        manager: appUpdateManager,
        onRestartError: (error) => warn(`请求重启以应用更新失败：${String(error)}`),
      })
    ) return

    if (await handleVoiceRoutes({ req, res, path, voice })) return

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
      /*
       * ★★ D335（使用者："技能生成者提示 2 个技能，怀疑之前第 3 方的 skill 还没有删除"）：
       *   那行小字原来数的是 `skillIds.length`——**引用条数**，不是"它身上真有几条技能"。
       *   老工作区里技能生成者的 `skillIds` 指着两条早已删掉的 vendor 记录 ⇒ 界面写 2，
       *   点开一条也勾不着，而它实际挂着三条独有技能（distilly / skill-creator / grilling）。
       *
       *   现在算的是**真挂着的**：库里还在的引用 + 独有技能。两个数都算好给界面：
       *   · `skillCount`：总数（列表行用）；
       *   · `exclusiveSkillCount`：独有那一半（详情栏头在编辑时数 `draft.skillIds.length + 它`，
       *     否则编辑者一边勾一边看，那个数字不动）。
       */
      const libraryIds = new Set((await store.listSkills(workspaceId)).map((s) => s.id as string))
      const skillCounts = new Map<string, { total: number; exclusive: number }>()
      for (const a of agents) {
        const live = a.skillIds.filter((id) => libraryIds.has(id as string)).length
        const exclusive = (await store.listExclusiveSkillNames(agentSkillOwner(a.id))).length
        skillCounts.set(a.id as string, { total: live + exclusive, exclusive })
      }
      const withMemory = await Promise.all(
        agents.map(async (a) => ({
          ...a,
          ...(() => {
            const c = skillCounts.get(a.id as string) ?? { total: 0, exclusive: 0 }
            return { skillCount: c.total, exclusiveSkillCount: c.exclusive }
          })(),
          // ★ 2026-11（D111）：界面拿到的指令是**组装后**的最终指令（内置 = 身份 +
          //   平台守则）——与模型真正读到的一致，不然详情页展示的"指令"和实际生效的
          //   不是同一份。
          instructions: effectiveInstructions(a),
          memoryCount: memoryCount.get(a.id as string) ?? 0,
          // ★ D530：自带 subagent 定义的文件名（编辑页据此警告"这些定义在某个
          //   runtime 上用不上"——界面拿它 + identity 里各 runtime 的 subagents
          //   能力算冲突，切 runtime 时警告跟着变）。
          subagentFiles: await store.listExclusiveSubagentNames(agentSkillOwner(a.id)),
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
        })),
      )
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

    if (req.method === 'PUT' && path === '/api/workspace/trigger-concurrency') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const limit = body['limit']
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        sendJson(res, 400, { error: '触发任务并发上限必须是 1 到 100 的整数' })
        return
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      await store.insertWorkspace({
        ...workspace,
        triggerMaxConcurrentRuns: limit,
        updatedAt: Date.now(),
      })
      void drainTriggerServiceDeliveries()
      sendJson(res, 200, { limit })
      return
    }

    /**
     * ★ D373：**孤儿工作目录**（对话/任务已删、目录还在磁盘上）。
     *
     * 删对话 / 删任务**不动工作目录**是刻意的（那里是 agent 写出来的产出），
     * 代价是 `~/agentdeck-workspace` 下会攒下一批没有入口的目录。这里把
     * "哪些是孤儿 + 多大"如实报出来，删不删由使用者勾——平台不替人删文件。
     *
     * `POST` 是递归删除，所以 daemon 侧会**再问一次实体在不在**（清单可能是
     * 几秒前扫的），并把拒掉的名字连原因一起返回，不静默吞。
     */
    if (req.method === 'GET' && path === '/api/workspace/workdir-orphans') {
      sendJson(
        res,
        200,
        await scanWorkDirOrphans({
          workRoot,
          store,
          usedDirs: await conversationUsedWorkDirs(),
        }),
      )
      return
    }

    if (req.method === 'POST' && path === '/api/workspace/workdir-orphans/delete') {
      const body = (await readJsonBody(req)) as { names?: unknown }
      if (!Array.isArray(body.names)) {
        sendJson(res, 400, {
          error: '需要 names（目录名字符串数组）',
          code: 'names_required',
        })
        return
      }
      sendJson(
        res,
        200,
        await removeWorkDirOrphans({
          workRoot,
          names: body.names,
          store,
          usedDirs: await conversationUsedWorkDirs(),
        }),
      )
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

    if (path === '/api/workspace/file-open-policy') {
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      if (req.method === 'GET') {
        sendJson(res, 200, { policy: fileOpenPolicyOf(workspace) })
        return
      }
      if (req.method === 'PUT') {
        const body = (await readJsonBody(req)) as { policy?: unknown }
        const parsed = FileOpenPolicy.safeParse(body?.policy)
        if (!parsed.success) {
          sendJson(res, 400, {
            error: '文件打开策略不合法：每类都需要布尔开关和 1 字节到 1 TB 之间的整数上限。',
            code: 'bad_file_open_policy',
          })
          return
        }
        await store.insertWorkspace({
          ...workspace,
          fileOpenPolicy: parsed.data,
          updatedAt: Date.now(),
        })
        sendJson(res, 200, { policy: parsed.data })
        return
      }
      sendJson(res, 405, { error: '不支持的方法' })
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
      /*
       * ★★ D360：① 设定框 = 老的「框架框」+「身份框」拼起来（`settingOf`，唯一出处）。
       *   两块合并之后 `…IdentityTemplate` 不再是独立的框，但库里可能存着内容——
       *   读的时候拼回去，**界面显示的与真的投递的是同一份**。
       */
      const flat: Record<FirstSentenceKind, { setting: string; task: string }> = {
        execute: {
          setting: settingOf(stored.executeTemplate, stored.executeIdentityTemplate),
          task: stored.executeTaskTemplate,
        },
        /*
         * ⚠️ 2026-11（D131）：「编排」那一档（`workflowTemplate` 三键）并进 execute，
         *   不再出现在这个响应里。老 workspace 里存过的内容原样留在库里、不被投递。
         *
         * ⚠️ 更早（D125）这里还整档删过 `review`（审核模版）。
         */
        chat: {
          setting: settingOf(stored.chatTemplate, stored.chatIdentityTemplate),
          task: stored.chatTaskTemplate,
        },
      }
      /**
       * 迁移某一条链路的三块，逐块报告"摘了什么、哪几行成了空标题"。
       * `removed` / `orphanLines` 只可能来自**框架框**（身份/任务框是新字段，
       * 老数据里没有）；但接口按 kind × block 给形状，界面据此逐块显示。
       */
      const migrateKind = (
        t: { setting: string; task: string },
      ): {
        next: BlockTemplates
        perBlock: Record<TemplateBlock, { removed: string[]; orphanLines: string[] }>
      } => {
        const setting = migrateTemplate(t.setting)
        const task = migrateTemplate(t.task)
        return {
          next: { setting: setting.next, task: task.next },
          perBlock: {
            setting: { removed: setting.removed, orphanLines: setting.orphanLines },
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
      // 请求体：{ execute?: { setting?, task? }, chat?: { setting?, task? } }
      // 未传的块 = 别动它；空串 / null = 回到平台默认。
      // ★★ D360：两块了。**设定框**写进老键 `executeTemplate` / `chatTemplate`
      //   （改名会弄丢老 workspace 里已存的内容），同时把老的「身份框」
      //   （`…IdentityTemplate`）**清空**——它的内容已经被并进设定框，
      //   不清的话读的时候 `settingOf` 会把它拼第二遍。
      const TEMPLATE_KEYS: Record<
        FirstSentenceKind,
        Record<TemplateBlock, keyof Workspace>
      > = {
        execute: {
          setting: 'executeTemplate',
          task: 'executeTaskTemplate',
        },
        /*
         * ⚠️ 2026-11（D131）：`workflow` 那一档并进 execute ⇒ 不再有任何代码写
         * `workflowTemplate` / `workflowIdentityTemplate` / `workflowTaskTemplate`。
         * 协议里那三个字段与 `review*` 一样留着：**删字段等于让老数据整条读不出来**。
         */
        chat: {
          setting: 'chatTemplate',
          task: 'chatTaskTemplate',
        },
      }
      /**
       * ★ D360：设定框对应的那些**老的独立身份框**——写设定的时候一起清空。
       *   留一张表而不是散在 if 里：将来任何"合并掉的块"都从这里走。
       */
      const CLEARED_ON_SETTING_WRITE: Record<FirstSentenceKind, Array<keyof Workspace>> = {
        execute: ['executeIdentityTemplate'],
        chat: ['chatIdentityTemplate'],
      }
      const patch: Record<string, string> = {}
      for (const kind of ALL_KINDS) {
        const kindBody = body[kind]
        if (kindBody === undefined || kindBody === null) continue
        if (typeof kindBody !== 'object' || Array.isArray(kindBody)) {
          sendJson(res, 400, { error: `${kindNameForApi(kind)}的模版必须是对象（{ setting, task }）` })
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
          if (parsed.value !== undefined) {
            patch[TEMPLATE_KEYS[kind][block]] = parsed.value
            /*
             * ★★ D360：写设定框时，把老的独立「身份框」一起清空——它的内容已经被
             *   并进设定框（读的时候 `settingOf` 会拼），不清就会拼两遍。
             *   只在**真的写了设定框**时清（没传 = 别动它）。
             */
            if (block === 'setting') {
              for (const key of CLEARED_ON_SETTING_WRITE[kind]) patch[key] = ''
            }
          }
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
      // ★ 2026-10 / ★★ D360：预览指定**哪一块**（① 设定 / ② 任务）。只渲染那一块——
      //   作者想看的就是"我的设定框会变成什么"，不是把两块拼起来再看。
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
      const rendered = buildBlocks({ // first-sentence-allow: 只渲染给「第一句话预览」看，不投递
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
        'teamMemberEnabled',
        'teamLeadEnabled',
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

      for (const key of ['teamMemberEnabled', 'teamLeadEnabled'] as const) {
        if (body[key] !== undefined && typeof body[key] !== 'boolean') {
          sendJson(res, 400, { error: `${key} 必须是 true / false` })
          return
        }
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
        teamMemberEnabled: body['teamMemberEnabled'] !== false,
        teamLeadEnabled: body['teamLeadEnabled'] === true,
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

    // ── 智能体实体包安装（catalog v2 的 kind=agent 条目 + 手输链接/路径）──
    //
    // 一条新的安装路（2026-12，v2）：从 GitHub / 本地目录取回一个**智能体实体包**
    // （agent.json + instructions.md + skills/），校验后落成本机 `agents/<slug>/`。
    // 与 `POST /api/skills/install` 同一套取包边界（`skill-source` 的出网白名单与
    // 限额），差别只在"装成什么"：技能进技能库，智能体进智能体目录。
    //
    if (req.method === 'POST' && path === '/api/agents/install') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const source = parseInstallSource(body['source'])
      if (!source.ok) {
        sendJson(res, 400, { error: source.error })
        return
      }
      const pkgSource =
        source.spec.kind === 'payload'
          ? {
              kind: 'payload' as const,
              value: source.spec.sourceRef,
              files: source.spec.files ?? {},
              ...(source.spec.executable ? { executable: source.spec.executable } : {}),
            }
          : source.spec.kind === 'url'
            ? { kind: 'url' as const, value: source.spec.url }
            : { kind: 'path' as const, value: source.spec.path }
      // 清单条目声明的名字（可选）：给了就与包里的 agent.json.name 对账
      // （名字即身份，界面拿它判断"装没装过"，装出来的名字必须与它逐字相同）。
      let declaredName: string | null = null
      const rawName = body['name']
      if (rawName !== undefined && rawName !== null && rawName !== '') {
        if (typeof rawName !== 'string') {
          sendJson(res, 400, { error: 'name 必须是字符串' })
          return
        }
        declaredName = rawName.trim()
      }
      try {
        // ★ 2026-12（使用者拍板 A）：git 下载/更新也走工作区的加速器（前缀模式，
        //   与清单抓取同一份设置；`agent-package.ts` 里判空）。
        const wsForProxy = await store.getWorkspace(workspaceId)
        const outcome = await installAgentPackage({
          store,
          workspaceId,
          source: pkgSource,
          declaredName,
          overwrite: body['overwrite'] === true,
          ...(options.gitExec ? { gitExec: options.gitExec } : {}),
          githubToken: options.githubToken ?? process.env['AGENTDECK_GITHUB_TOKEN'] ?? null,
          githubProxy: wsForProxy?.githubProxy ?? '',
        })
        sendJson(res, outcome.overwritten ? 200 : 201, outcome)
      } catch (err) {
        // `name_taken` 不是"装错了"：是本机已有同目录智能体，界面要弹确认（拒绝/覆盖）
        if (err instanceof AgentPackageError) {
          sendJson(res, err.code === 'name_taken' ? 409 : 400, {
            error: err.message,
            code: err.code,
          })
          return
        }
        if (err instanceof SkillSourceError) {
          sendJson(res, 400, { error: err.message, code: err.code, detail: err.detail })
          return
        }
        throw err
      }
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

    // ── 智能体实体包「检查更新」（2026-12：来源可追溯）──
    //
    // 只比不写：照 `packageRef` 记的来源**再取一次**、逐文件比包内容（agent.json
    // 的 name、instructions.md、skills/**），报「新增/改动/删除」；有变化由界面弹
    // 确认后走覆盖安装（`POST /api/agents/install` overwrite，保留记忆）。
    // 与技能 D429 同一思路；为什么这次不跟 D515 一起撤，见 `agent-package-update.ts`
    // 文件头的边界说明。
    const agentPackageCheckMatch = /^\/api\/agents\/([^/]+)\/package\/check-update$/.exec(path)
    if (agentPackageCheckMatch) {
      const agentId = decodeURIComponent(agentPackageCheckMatch[1]!) as Agent['id']
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '这个地址只接受 POST' })
        return
      }
      const agent = await store.getAgentById(agentId)
      if (!agent) {
        sendJson(res, 404, { error: `agent 不存在：${agentId}` })
        return
      }
      try {
        // ★ 检查更新与装包同一条路：同样带工作区加速器（前缀模式）。
        const wsForProxy = await store.getWorkspace(agent.workspaceId)
        const outcome = await checkAgentPackageUpdate({
          store,
          agent,
          deps: {
            ...(options.gitExec ? { gitExec: options.gitExec } : {}),
            githubToken: options.githubToken ?? process.env['AGENTDECK_GITHUB_TOKEN'] ?? null,
            githubProxy: wsForProxy?.githubProxy ?? '',
          },
        })
        sendJson(res, 200, outcome)
      } catch (err) {
        // 没装过实体包 / 来源读不到 / 来源包坏了——都是"输入不对"，如实报、不猜。
        if (err instanceof AgentPackageUpdateError) {
          sendJson(res, 400, { error: err.message, code: err.code })
          return
        }
        throw err
      }
      return
    }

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
      /*
       * ★★ D513：**列表不再读正文与支持文件**。
       *
       * 原来这里走 `listExclusiveSkills`——它为每条技能读一遍 `SKILL.md` 正文**与全部
       * 支持文件**（无深度/体积上限）。装上 pstack 那种 60 条、5.2 MB 的包之后，进一次
       * 智能体详情页就要把 5 MB 读进内存，而这一页要的只是"有哪些技能"。
       *
       * 现在：名字来自 `listExclusiveSkillNames`（只 readdir + 看有没有 `SKILL.md`），
       * 描述单独读 `SKILL.md`（几 KB）。正文改成点开那一条时才取（`GET …/skills/<名字>`）。
       */
      const owner = agentSkillOwner(agentId)
      const names = await store.listExclusiveSkillNames(owner)
      const skills = await Promise.all(
        names.map(async (name) => {
          const body = (await store.getExclusiveSkill(owner, name)) ?? ''
          const meta = extractSkillMeta(body)
          return { name, ...(meta.description ? { description: meta.description } : {}) }
        }),
      )
      sendJson(res, 200, { skills })
      return
    }

    const agentSkillsMatch = /^\/api\/agents\/([^/]+)\/skills\/([^/]+)$/.exec(path)
    if (agentSkillsMatch) {
      const agentId = decodeURIComponent(agentSkillsMatch[1]!) as Agent['id']
      const skillName = decodeURIComponent(agentSkillsMatch[2]!)
      if (req.method === 'GET') {
        // ★ D513：正文按需取（列表不再带正文；编辑那一下才需要它）
        const agent = await store.getAgentById(agentId)
        if (!agent) {
          sendJson(res, 404, { error: `agent 不存在：${agentId}` })
          return
        }
        const body = await store.getExclusiveSkill(agentSkillOwner(agentId), skillName)
        if (body === null) {
          sendJson(res, 404, { error: `这个智能体没有独有技能「${skillName}」` })
          return
        }
        sendJson(res, 200, { name: skillName, body })
        return
      }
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
          /*
           * ★ D335：与列表**同一口径**的技能数（库里还在的引用 + 独有技能）。
           *   详情页要它，是因为栏头副题那句「CLI：… · N 个技能」原来数的是
           *   `draft.skillIds.length` —— 内置成员一个库引用都没有，那句就永远写 0，
           *   而下面「独有技能」那一栏明明列着三条。
           */
          ...(await (async () => {
            const known = new Set((await store.listSkills(workspaceId)).map((x) => x.id as string))
            const exclusive = await store.listExclusiveSkillNames(agentSkillOwner(agent.id))
            return {
              skillCount: agent.skillIds.filter((id) => known.has(id as string)).length + exclusive.length,
              exclusiveSkillCount: exclusive.length,
            }
          })()),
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
          'teamMemberEnabled',
          'teamLeadEnabled',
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

        for (const key of ['teamMemberEnabled', 'teamLeadEnabled'] as const) {
          if (body[key] !== undefined && typeof body[key] !== 'boolean') {
            sendJson(res, 400, { error: `${key} 必须是 true / false` })
            return
          }
        }
        if (body['teamMemberEnabled'] !== undefined) patch.teamMemberEnabled = body['teamMemberEnabled'] as boolean
        if (body['teamLeadEnabled'] !== undefined) patch.teamLeadEnabled = body['teamLeadEnabled'] as boolean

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
        const liveTeams = (await store.listTeamStates(workspaceId)).filter(
          (state) =>
            (state.proposal.status === 'pending' && state.team === null) ||
            state.team?.status === 'active',
        )
        const blockingTeam = liveTeams.find(
          (state) =>
            state.proposal.groups.some((group) => group.agentId === agentId) ||
            state.members.some((member) => member.agentId === agentId),
        )
        if (blockingTeam) {
          sendJson(res, 409, {
            error: `「${current.name}」正在参与协作「${blockingTeam.proposal.title}」——先结束或取消这次协作，再删除智能体。`,
            code: 'agent_in_team',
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
      const existing = await listActiveMemory(store, workspaceId, agentId)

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
        const snapshot = await readMemoryAnalysisSnapshot(dir, run.id)
        const directions = snapshot?.directions ?? (['refresh'] as const)
        if (!isTerminalRunStatus(run.status)) {
          sendJson(res, 200, {
            status: run.status,
            candidates: null,
            dropped: [],
            parsed: false,
            directions,
            focus: snapshot?.focus ?? null,
            summary: snapshot?.evidence.summary ?? null,
          })
          return
        }
        // ★ D281：整理记忆的输入是"那次 run 的结论"——走结果摘要，不依赖日志
        const parsed = parseTidyOutput((await finalTextOf(run.id)) ?? '', [], [], {
          directions,
          evidence: snapshot?.evidence.items ?? [],
        })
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
          directions,
          focus: snapshot?.focus ?? null,
          summary: snapshot?.evidence.summary ?? null,
        })
        return
      }

      if (req.method === 'GET' && runId === null) {
        sendJson(res, 200, {
          directions: ['refresh'],
          focusMaxChars: MEMORY_FOCUS_MAX_CHARS,
          summary: emptyTidyEvidence(existing.length).summary,
        })
        return
      }

      if (req.method !== 'POST' || runId !== null) {
        sendJson(res, 405, {
          error: '这个地址只接受 GET 或 POST（读结果用 GET .../memory-consolidate/<runId>）',
        })
        return
      }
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
      await withMemoryAnalysisStart(`consolidate:${agentId}`, async () => {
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
        await writeMemoryAnalysisSnapshot(dir, newRunId, {
          version: 1,
          directions: ['refresh'],
          focus: null,
          evidence: emptyTidyEvidence(existing.length),
          subjectTexts: [],
          createdAt: Date.now(),
        })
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
        }, 'internal')
        if (outcome.kind === 'rejected') {
          res.setHeader('retry-after', String(Math.ceil((outcome.retryAfterMs ?? 2000) / 1000)))
          sendJson(res, 429, { error: '没有空闲的执行位，合并没有开始。稍后再试。', code: 'no_capacity' })
          return
        }
        sendJson(res, 202, { consolidateRunId: newRunId, entries: existing.length })
      })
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

    /**
     * 任务工作台的一份完整快照。
     *
     * 不能复用 `GET /api/issues` 的单页 200 条，也不能靠 `order: 'desc'` 的
     * `/api/runs` 最近页：工作台卡片会影响"待查看 / 待确认"通知，漏一条就是
     * 静默谎报。这里在服务端翻完 issue 与 run，再按任务的 execute 时间线归组。
     */
    if (req.method === 'GET' && path === '/api/task-workbench') {
      const [issues, runs] = await Promise.all([
        listAllIssues(store, workspaceId),
        listAllRuns(store, workspaceId),
      ])
      const items = await Promise.all(
        issues.map(async (issue) => {
          const executeRuns = executeRunsForIssue(issue.id, runs)
          const latestExecuteRun = executeRuns.at(-1) ?? null
          return {
            issue,
            latestExecuteRun: latestExecuteRun ? runSummaryOf(latestExecuteRun) : null,
            executeRunCount: executeRuns.length,
            preview: await workbenchPreview(store, latestExecuteRun),
          }
        }),
      )
      sendJson(res, 200, { items })
      return
    }

    if (req.method === 'GET' && path === '/api/issues') {
      const page = await store.listIssues({ workspaceId, limit: 200 })
      sendJson(res, 200, page)
      return
    }

    const issueResultMatch = /^\/api\/issues\/([^/]+)\/result\/(viewed|confirm)$/.exec(path)
    if (issueResultMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '这个地址只接受 POST' })
        return
      }
      const issueId = decodeURIComponent(issueResultMatch[1]!) as IssueId
      const action = issueResultMatch[2] as 'viewed' | 'confirm'

      let raw: unknown
      try {
        raw = await readJsonBody(req)
      } catch {
        sendJson(res, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        sendJson(res, 400, { error: '请求体必须是 JSON 对象' })
        return
      }
      const runIdRaw = (raw as Record<string, unknown>)['runId']
      if (typeof runIdRaw !== 'string' || runIdRaw.trim() === '') {
        sendJson(res, 400, { error: 'runId 必须是非空字符串' })
        return
      }
      const runId = runIdRaw as RunId

      const issue = await store.getIssue(issueId)
      if (!issue || issue.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }

      const run = await store.getRun(runId)
      if (
        !run ||
        run.workspaceId !== workspaceId ||
        !isExecuteRunForIssue(run, issueId)
      ) {
        sendJson(res, 409, {
          error: '这条执行记录不是该任务当前可确认的结果',
          code: 'result_run_not_current',
        })
        return
      }

      const updated =
        action === 'viewed'
          ? await store.markIssueResultViewed(issueId, runId)
          : await store.confirmIssueResult(issueId, runId, Date.now())
      if (!updated) {
        sendJson(res, 409, {
          error: '只有最新的已完成执行结果才能推进游标',
          code: 'result_run_not_current',
        })
        return
      }
      sendJson(res, 200, { issue: updated })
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
    /**
     * ★★★ D383：**删这条任务会动到什么**（确认框用）。
     *
     * 原来任务侧的确认文案是**写死的**：「平台分配的工作目录（~/agentdeck-workspace/
     * issue-<任务 id>/）…」——使用者那条任务的 run 实际落在**另一个任务的**目录里
     * （`issue-01M7B0CA…`，还被另外 7 条 run 共用），这句话把他说懵了，而且按那句话
     * 去理解会以为"这是它的家、删了没事"。现在与对话侧同一个做法：先算预告，
     * 界面按**真实结果**说话（谁的目录、有没有别人在用、会不会连目录删）。
     */
    const issuePreviewMatch = /^\/api\/issues\/([^/]+)\/delete-preview$/.exec(path)
    if (req.method === 'GET' && issuePreviewMatch) {
      const previewId = decodeURIComponent(issuePreviewMatch[1]!) as IssueId
      const previewIssue = await store.getIssue(previewId)
      if (!previewIssue || previewIssue.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }
      const dirs = await issueWorkDirsOf(previewIssue)
      sendJson(res, 200, { plans: await issueCleanupPlansOf(previewIssue, dirs) })
      return
    }

    const issueDeleteMatch = /^\/api\/issues\/([^/]+)$/.exec(path)
    if (issueDeleteMatch && req.method === 'DELETE') {
      const issueId = issueDeleteMatch[1] as IssueId
      const issue = await store.getIssue(issueId)
      if (!issue || issue.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }
      // ★ 先取消还在跑的 run，再删（与 abandon 同一处副作用、同一句解释）。
      for (const run of (await store.listRuns({ workspaceId, limit: 10_000 })).items) {
        if (isTerminalRunStatus(run.status)) continue
        if (!(await runBelongsToIssue(store, run, issueId))) continue
        await executor.cancel(run.id)
      }
      /*
       * ★ 分批第 61 批：删之前把这条任务用到的目录都记下来（删完 run 就查不到了）。
       * 一条 run 都没跑过时目录也可能已经建出来了（`ensureWorkDir` 在受理时就建），
       * 所以默认的 `issue-<id>` 也一并算上。
       */
      const issueWorkDirs = await issueWorkDirsOf(issue)
      /**
       * ★★ D380：**删任务也清平台自己写的**（与对话侧 D374/D376 同一套规则）。
       * ★★★ D383：占用判定走 `workDirUsersOf`——使用者的任务唯一那条 run 的 workDir
       *   是**另一个任务的**目录（那间屋还被另外 7 条 run 用着），只看对话会把它当
       *   "平台分配、没别人用"⇒ 连锅端。
       */
      const plans = await issueCleanupPlansOf(issue, issueWorkDirs)
      await store.deleteIssue(issueId)
      for (const dir of issueWorkDirs) await forgetRuntimeConfig(dir)
      const cleaned: Array<{ workDir: string; dirRemoved: boolean; removed: string[]; kept: number; skipped: string | null }> = []
      for (const plan of plans) {
        const result = await applyWorkDirCleanup(plan)
        if (result.removed.length > 0 || result.dirRemoved) {
          info(
            `删任务 ${issueId} 时清了它的工作目录：` +
              `删掉 ${result.removed.join('、') || '（无）'}` +
              (result.dirRemoved ? '，目录整个删掉了' : `，留着 ${String(result.kept.length)} 项产出`),
          )
        }
        cleaned.push({
          workDir: result.workDir,
          dirRemoved: result.dirRemoved,
          removed: result.removed,
          kept: result.kept.length,
          skipped: result.skipped,
        })
      }
      sendJson(res, 200, { ok: true, workDirCleanup: { dirs: cleaned } })
      return
    }

    /**
     * 在一条任务上提交下一轮执行。
     *
     * 与 `POST /api/runs` 的区别不是请求体，而是**调用语义**：这里明确是任务页
     * 的用户动作，所以服务端把 subject 和来源收口为这条 issue 与 `assignment`；
     * 裸 `/api/runs` 则属于通用 API，来源记为 `api`。外部请求无法从请求体自报
     * 成任务页或者其他内部来源。
     */
    const issueRunMatch = /^\/api\/issues\/([^/]+)\/runs$/.exec(path)
    if (issueRunMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '这个地址只接受 POST' })
        return
      }
      const issueId = issueRunMatch[1] as IssueId
      const issue = await store.getIssue(issueId)
      if (!issue || issue.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }
      const raw = await readJsonBody(req)
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        sendJson(res, 400, { error: '请求体必须是 JSON 对象' })
        return
      }
      const { kind: _kind, subject: _subject, taskId: _taskId, ...input } = raw as SubmitRunRequest & {
        taskId?: unknown
      }
      void _kind
      void _subject
      void _taskId
      const submitted = await submitRunRequest(
        { ...input, kind: 'execute', subject: { type: 'issue', id: issueId } },
        'assignment',
      )
      for (const [name, value] of submitted.headers) res.setHeader(name, value)
      sendJson(res, submitted.status, submitted.body)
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
       * 判据与界面下拉、默认执行者用的是同一句：`canBeDispatched`。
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
        // ★ D496：这条任务的家当场定下来（`issue-<本地时间到毫秒>`）并记在记录里
        workDir: await issueWorkDirFor(null, now),
        lastSeenExecuteRunId: null,
        confirmedExecuteRunId: null,
        confirmedAt: null,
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
    const scheduleView = (s: Schedule): Record<string, unknown> => {
      const source = sourceOf(s)
      const cron = cronOf(s)
      const policy = defaultTriggerPolicyForSource(source)
      return {
        ...s,
        workDirMode: scheduleWorkDirModeOf(s.workDirMode, s.workDir),
        sourceKind: source.kind,
        source,
        correlationKey: s.correlationKey ?? policy.correlationKey,
        titleTemplate: s.titleTemplate ?? null,
        whenBusy: s.whenBusy ?? policy.whenBusy,
        continueTaskText: s.continueTaskText ?? null,
        humanCron: describeTriggerSource(source, s.id),
        nextRunAt: s.enabled && cron !== null ? nextRunAt(cron) : null,
        webhookUrl:
          source.kind === 'webhook' ? `/api/webhooks/${encodeURIComponent(s.id)}` : null,
        directoryWatch:
          source.kind === 'directory' ? (directoryRuntimes.get(s.id)?.status() ?? null) : null,
      }
    }

    const triggerPendingCount = async (s: Schedule): Promise<number> => {
      const pending = await listPendingEvents(options.dataDir, s.id)
      return pending.events.length
    }

    const sourceFromBody = (
      body: Record<string, unknown>,
      fallback: Schedule | null,
    ) => parseTriggerSource(body['source'], {
      fallback: fallback === null ? null : sourceOf(fallback),
      legacyCron: body['cron'],
    })

    const customTitleTemplateFromBody = (value: unknown): string | null =>
      typeof value === 'string' && value.trim() !== '' ? value.trim() : null

    const persistNewSchedule = async (schedule: Schedule): Promise<void> => {
      schedules.push(schedule)
      syncScheduleJob(schedule)
      await saveSchedule(options.dataDir, schedule)
      try {
        await syncDirectoryRuntime(schedule)
      } catch (error) {
        warn(`触发器 ${schedule.id} 的目录监听启动失败：${String(error)}`)
      }
    }

    const conversationUsesAnySlot = async (
      conversationId: ConversationId,
      allowed: readonly PlatformSlot[],
    ): Promise<boolean> => {
      const conversation = await store.getConversation(conversationId)
      if (conversation === null || conversation.workspaceId !== workspaceId) return false
      const table = await loadSlotTable(store, workspaceId)
      for (const slot of allowed) {
        const agent = await resolveSlot(store, workspaceId, table, slot)
        if (agent !== null && agent.id === conversation.agentId) return true
      }
      return false
    }

    if (req.method === 'GET' && path === '/api/schedules') {
      sendJson(res, 200, {
        items: await Promise.all(
          schedules.map(async (s) => ({
            ...scheduleView(s),
            pendingEventCount: await triggerPendingCount(s),
          })),
        ),
      })
      return
    }
    // ★ 表单里「下次」行的实时预览（2026-11 v8 定型）：前端把当前 cron 发来，
    //   daemon 用 croner 算下次触发 + 人话描述 + 校验。前端 debounce 调用。
    if (req.method === 'POST' && path === '/api/schedules/preview') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const parsedSource = sourceFromBody(body, null)
      if (parsedSource.source === null) {
        sendJson(res, 400, {
          error: parsedSource.error,
          code: 'schedule_cron_invalid',
        })
        return
      }
      const source = parsedSource.source
      const cron = cronOfTriggerSource(source)
      sendJson(res, 200, {
        cron,
        humanCron: describeTriggerSource(source),
        nextRunAt: cron === null ? null : nextRunAt(cron),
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
      sendJson(res, 200, {
        schedule: { ...scheduleView(s), pendingEventCount: await triggerPendingCount(s) },
        records: s.records,
      })
      return
    }
    if (req.method === 'POST' && path === '/api/schedules') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (name === '') {
        sendJson(res, 400, { error: '名字必填', code: 'schedule_name_missing' })
        return
      }
      const parsedSource = sourceFromBody(body, null)
      if (parsedSource.source === null) {
        sendJson(res, 400, {
          error: parsedSource.error,
          code: 'schedule_source_invalid',
        })
        return
      }
      const source = parsedSource.source
      const taskText = normalizeTriggerTaskTemplate(
        typeof body.taskText === 'string' ? body.taskText : null,
      )
      const continueTaskText =
        typeof body.continueTaskText === 'string' && body.continueTaskText.trim() !== ''
          ? body.continueTaskText.trim()
          : null
      const executorType =
        body.executorType === 'agent' ||
        body.executorType === 'group' ||
        body.executorType === 'workflow'
          ? body.executorType
          : null
      if (!executorType) {
        sendJson(res, 400, {
          error: '执行者类型必须是 agent、group 或 workflow',
          code: 'schedule_executor_type_invalid',
        })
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
      // ★ D384：执行者也可以是**一条编排**（触发时起一次编排运行）
      if (executorType === 'workflow' && !workflowById(executorId)) {
        sendJson(res, 400, { error: '执行编排不存在', code: 'schedule_workflow_not_found' })
        return
      }
      /*
       * ⚠️ 2026-11（S3）：这里原来还接受 `executorType === 'group'`（定时任务挂一个组）。
       *   组退场 ⇒ 只接受具体的 agent 或 workflow。
       */
      if (executorType !== 'agent' && executorType !== 'workflow') {
        sendJson(res, 400, {
          error: '定时任务的执行者必须是一个具体智能体或一条编排（智能体组已退场）',
          code: 'schedule_executor_type_invalid',
        })
        return
      }
      const now = Date.now()
      const rawWorkDirMode = body.workDirMode
      if (rawWorkDirMode !== undefined && !isScheduleWorkDirMode(rawWorkDirMode)) {
        sendJson(res, 400, {
          error: 'workDirMode 必须是 fixed、auto 或 trigger-directory',
          code: 'schedule_workdir_mode_invalid',
        })
        return
      }
      const requestedWorkDirMode = isScheduleWorkDirMode(rawWorkDirMode)
        ? rawWorkDirMode
        : undefined
      if (body.workDir !== undefined && typeof body.workDir !== 'string' && body.workDir !== null) {
        sendJson(res, 400, {
          error: 'workDir 必须是字符串或 null',
          code: 'schedule_workdir_invalid',
        })
        return
      }
      const workDirInput =
        typeof body.workDir === 'string' && body.workDir.trim() !== ''
          ? body.workDir.trim()
          : null
      if (source.kind !== 'directory' && requestedWorkDirMode === 'trigger-directory') {
        sendJson(res, 400, {
          error: '只有目录触发器可以跟随触发目录',
          code: 'schedule_workdir_mode_invalid',
        })
        return
      }
      // 新目录触发器默认跟随事件目录；显式传 workDir 的旧客户端仍按固定目录处理。
      const workDirMode: NonNullable<Schedule['workDirMode']> =
        requestedWorkDirMode ??
        (source.kind === 'directory'
          ? workDirInput !== null
            ? 'fixed'
            : 'trigger-directory'
          : workDirInput !== null
            ? 'fixed'
            : 'auto')
      if (workDirMode === 'fixed' && workDirInput === null) {
        sendJson(res, 400, {
          error: '固定工作目录不能为空',
          code: 'schedule_workdir_invalid',
        })
        return
      }
      const workDir = workDirMode === 'fixed' ? workDirInput : null
      // 启动方式只保留两档；旧客户端的 fresh-same-dir 归一为 fresh。
      const policy = defaultTriggerPolicyForSource(source)
      const resumeMode: Schedule['resumeMode'] =
        body.resumeMode === 'resume'
          ? 'resume'
          : body.resumeMode === 'fresh' || body.resumeMode === 'fresh-same-dir'
            ? 'fresh'
            : policy.resumeMode
      const correlationKey =
        typeof body.correlationKey === 'string' && body.correlationKey.trim() !== ''
          ? body.correlationKey.trim()
          : policy.correlationKey
      const whenBusy: Schedule['whenBusy'] =
        body.whenBusy === 'queue' || body.whenBusy === 'skip'
          ? body.whenBusy
          : policy.whenBusy
      const titleTemplate =
        customTitleTemplateFromBody(body.titleTemplate)
      const schedule: Schedule = {
        id: ulid(),
        workspaceId,
        name,
        enabled: body.enabled === undefined ? true : body.enabled === true,
        cron: cronOfTriggerSource(source) ?? '',
        source,
        correlationKey,
        whenBusy,
        titleTemplate,
        executorType,
        executorId,
        taskText,
        continueTaskText,
        workDir,
        workDirMode,
        resumeMode,
        createdAt: now,
        updatedAt: now,
        triggerCount: 0,
        lastRunId: null,
        lastTriggerAt: null,
        records: [],
      }
      await persistNewSchedule(schedule)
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
      let nextSource: Schedule['source'] | undefined
      if (body.source !== undefined) {
        const parsed = sourceFromBody(body, s)
        if (parsed.source === null) {
          sendJson(res, 400, {
            error: parsed.error,
            code: 'schedule_cron_invalid',
          })
          return
        }
        nextSource = parsed.source
      }
      const rawWorkDirMode = body.workDirMode
      if (rawWorkDirMode !== undefined && !isScheduleWorkDirMode(rawWorkDirMode)) {
        sendJson(res, 400, {
          error: 'workDirMode 必须是 fixed、auto 或 trigger-directory',
          code: 'schedule_workdir_mode_invalid',
        })
        return
      }
      const requestedWorkDirMode = isScheduleWorkDirMode(rawWorkDirMode)
        ? rawWorkDirMode
        : undefined
      const effectiveSourceKind = (nextSource ?? sourceOf(s)).kind
      if (requestedWorkDirMode === 'trigger-directory' && effectiveSourceKind !== 'directory') {
        sendJson(res, 400, {
          error: '只有目录触发器可以跟随触发目录',
          code: 'schedule_workdir_mode_invalid',
        })
        return
      }
      // 字段在不在 = 改不改（与其它写入口同一套三态纪律：省略不动）
      if (body.name !== undefined) {
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (name === '') {
          sendJson(res, 400, { error: '名字不能为空', code: 'schedule_name_missing' })
          return
        }
        s.name = name
      }
      if (body.cron !== undefined && sourceOf(s).kind === 'schedule') {
        const cron = typeof body.cron === 'string' ? body.cron.trim() : ''
        const cronError = validateCron(cron)
        if (cronError) {
          sendJson(res, 400, { error: cronError, code: 'schedule_cron_invalid' })
          return
        }
        const currentSource = sourceOf(s)
        s.cron = cron
        s.source =
          currentSource.kind === 'schedule'
            ? { ...currentSource, cron }
            : { kind: 'schedule', cron, collector: null }
      }
      if (nextSource !== undefined) {
        s.source = nextSource
        s.cron = cronOfTriggerSource(nextSource) ?? ''
        if (body.correlationKey === undefined) {
          s.correlationKey = defaultTriggerPolicyForSource(nextSource).correlationKey
        }
      }
      if (body.taskText !== undefined) {
        s.taskText = normalizeTriggerTaskTemplate(
          typeof body.taskText === 'string' ? body.taskText : null,
        )
      }
      if (body.continueTaskText !== undefined) {
        s.continueTaskText =
          typeof body.continueTaskText === 'string' && body.continueTaskText.trim() !== ''
            ? body.continueTaskText.trim()
            : null
      }
      if (body.executorType !== undefined || body.executorId !== undefined) {
        const executorType =
          body.executorType === 'group' ||
          body.executorType === 'agent' ||
          body.executorType === 'workflow'
            ? body.executorType
            : s.executorType
        const executorId = typeof body.executorId === 'string' && body.executorId !== '' ? body.executorId : s.executorId
        if (executorType === 'agent' && !(await store.getAgentById(executorId as AgentId))) {
          sendJson(res, 400, { error: '执行智能体不存在', code: 'schedule_agent_not_found' })
          return
        }
        if (executorType === 'workflow' && !workflowById(executorId)) {
          sendJson(res, 400, { error: '执行编排不存在', code: 'schedule_workflow_not_found' })
          return
        }
        if (executorType !== 'agent' && executorType !== 'workflow') {
          sendJson(res, 400, {
            error: '定时任务的执行者必须是一个具体智能体或一条编排（智能体组已退场）',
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
      // 启动方式与工作目录同样三态（省略不动）；旧值 fresh-same-dir 归一为 fresh。
      if (body.resumeMode !== undefined) {
        s.resumeMode = body.resumeMode === 'resume' ? 'resume' : 'fresh'
      }
      if (body.correlationKey !== undefined) {
        s.correlationKey =
          typeof body.correlationKey === 'string' && body.correlationKey.trim() !== ''
            ? body.correlationKey.trim()
            : defaultTriggerPolicyForSource(sourceOf(s)).correlationKey
      }
      if (body.whenBusy !== undefined) {
        s.whenBusy =
          body.whenBusy === 'queue' || body.whenBusy === 'skip'
            ? body.whenBusy
            : defaultTriggerPolicyForSource(sourceOf(s)).whenBusy
      }
      if (body.titleTemplate !== undefined) {
        s.titleTemplate = customTitleTemplateFromBody(body.titleTemplate)
      }
      const currentWorkDirMode = scheduleWorkDirModeOf(s.workDirMode, s.workDir)
      const hasWorkDir = body.workDir !== undefined
      if (hasWorkDir && typeof body.workDir !== 'string' && body.workDir !== null) {
        sendJson(res, 400, {
          error: 'workDir 必须是字符串或 null',
          code: 'schedule_workdir_invalid',
        })
        return
      }
      const nextWorkDir = hasWorkDir
        ? typeof body.workDir === 'string' && body.workDir.trim() !== ''
          ? body.workDir.trim()
          : null
        : s.workDir
      let nextWorkDirMode: NonNullable<Schedule['workDirMode']> =
        requestedWorkDirMode ??
        (hasWorkDir ? (nextWorkDir !== null ? 'fixed' : 'auto') : currentWorkDirMode)
      if (sourceOf(s).kind !== 'directory' && nextWorkDirMode === 'trigger-directory') {
        nextWorkDirMode = nextWorkDir !== null ? 'fixed' : 'auto'
      }
      if (nextWorkDirMode === 'fixed' && nextWorkDir === null) {
        sendJson(res, 400, {
          error: '固定工作目录不能为空',
          code: 'schedule_workdir_invalid',
        })
        return
      }
      s.workDirMode = nextWorkDirMode
      if (nextWorkDirMode === 'fixed') {
        s.workDir = nextWorkDir
      } else {
        s.workDir = null
      }
      s.updatedAt = Date.now()
      syncScheduleJob(s)
      await saveSchedule(options.dataDir, s)
      try {
        await syncDirectoryRuntime(s)
      } catch (error) {
        warn(`触发器 ${s.id} 的目录监听更新失败：${String(error)}`)
      }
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
      directoryRuntimes.get(removed.id)?.stop()
      directoryRuntimes.delete(removed.id)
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
      await (triggerSourceRef?.(s, { manual: true }) ?? fireSchedule(s))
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
      // ★ D496：这一次运行要用哪个目录（显式给的优先），并把它记成这条任务的家
      const fireWorkDir = await issueWorkDirFor(
        typeof body.workDir === 'string' && body.workDir.trim() !== '' ? body.workDir.trim() : null,
        now,
      )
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
        workDir: fireWorkDir,
        lastSeenExecuteRunId: null,
        confirmedExecuteRunId: null,
        confirmedAt: null,
      }
      await store.insertIssue(issue)
      const run = await startWorkflowRunForIssue(wf, issue, fireWorkDir)
      sendJson(res, 201, { run, issueId: issue.id })
      return
    }

    /**
     * ★★ D384：**用编排跑一条既有任务**（「新建任务」里选"用编排"就走这条）。
     *
     * 与 `POST /api/workflows/:id/run` 的差别只有一处：那边**新建**一条任务，
     * 这边用**已有**的那条（任务里写的就是这次要做什么，`{{task}}` 拿它）。
     * 其余（运行实例形状、节点 run 的 subject、后台执行、任务收口）完全一样——
     * 所以两条路由共用 `startWorkflowRunForIssue`。
     *
     * ⚠️ 编排里写了 `{{task}}` 而任务一个字都没有 ⇒ 400：那会让 agent 收到空任务，
     *   界面上却像成功（`/api/workflows/:id/run` 同一条判据）。任务标题本身恒非空，
     *   所以实际触发它的只会是"接口侧硬塞的空任务"。
     */
    const issueRunWorkflow = /^\/api\/issues\/([^/]+)\/run-workflow$/.exec(path)
    if (req.method === 'POST' && issueRunWorkflow) {
      const issueId = decodeURIComponent(issueRunWorkflow[1]!) as IssueId
      const issue = await store.getIssue(issueId)
      if (!issue || issue.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }
      const body = (await readJsonBody(req)) as { workflowId?: unknown; workDir?: unknown }
      const wfId = typeof body.workflowId === 'string' ? body.workflowId.trim() : ''
      if (wfId === '') {
        sendJson(res, 400, { error: '要指定用哪条编排（workflowId）', code: 'workflow_required' })
        return
      }
      const wf = workflowById(wfId)
      if (!wf) {
        sendJson(res, 404, { error: '编排不存在', code: 'workflow_not_found' })
        return
      }
      /*
       * `{{task}}` 的内容：任务描述优先、空描述回落标题（`launchWorkflowRun` 同一套）。
       * 这里只做**空**的拦截——"任务 id 在、但一个字都没有"等于给 agent 一句空任务。
       */
      const taskText = (issue.description ?? '').trim() !== '' ? issue.description : issue.title
      if (resolveTaskInput(wf).mode === 'required' && (taskText ?? '').trim() === '') {
        sendJson(res, 400, {
          error: `这条编排需要「任务描述」（代码里用了 \`{{task}}\`）——这条任务里什么都没有`,
          code: 'task_required',
        })
        return
      }
      /*
       * 任务的来源：还是空的时候记成"来自编排"（任务列表按它分组、任务卡显示编排徽标）。
       * ⚠️ 已经有来源（比如来自定时任务）**不覆盖**——"这条任务是哪个定时任务建的"
       * 是一条比"它后来被谁跑过"更长久的事实，覆盖掉就再也查不到了。
       */
      if (issue.source === null) {
        await store.insertIssue({
          ...issue,
          source: { kind: 'workflow', workflowId: wf.id, workflowName: wf.name },
          updatedAt: Date.now(),
        })
      }
      // ★ D496：没显式指定就用**这条任务自己的目录**（记录里那个），不再现算
      const workDir =
        typeof body.workDir === 'string' && body.workDir.trim() !== ''
          ? body.workDir.trim()
          : issue.workDir
      const run = await startWorkflowRunForIssue(wf, issue, workDir)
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
        /**
         * ★ **有人等着才算数**：光有 `waiting-human` 的步骤不等于这条 gate 还在等。
         *   D415 的现场正是"记录还挂着、等待器随进程没了"——那时把记录改成
         *   `running` + 步骤 `done` 再回 200，就是**假成功**：界面说通过了，实际上
         *   一步都不会动（引擎没被唤醒）。启动对账把这种记录标成 `failed` 是第一道闸；
         *   这里是第二道：**没有等待器就当场拒绝**，一个字段都不改。
         *   （夹具 daemon 带 `--keep-interrupted-workflows` 时记录会活着——正是靠这一条，
         *   点「通过」才会如实被拒，而不是假成功。）
         */
        const release = gateWaiters.get(run.id)
        if (!release) {
          sendJson(res, 400, {
            error:
              '这条 gate 没有在等这个进程（重启或夹具留下的记录），点「通过」也不会让谁继续。' +
              '要接着做请重新发起一次编排。',
            code: 'workflow_gate_not_waiting',
          })
          return
        }
        gateStep.status = 'done'
        gateStep.finishedAt = Date.now()
        run.status = 'running'
        run.updatedAt = Date.now()
        await persistWorkflowRun(run)
        gateWaiters.delete(run.id)
        release({ kind: 'passed' })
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
        /**
         * ★ 与 `confirm` 同一个闸：**没有等待器就没有"打回"这回事**（见上面那段注释）。
         *   否则记录会被改成 `running` + 写下 `gateFeedback`，而引擎谁也没被唤醒。
         */
        const release = gateWaiters.get(run.id)
        if (!release) {
          sendJson(res, 400, {
            error:
              '这条 gate 没有在等这个进程（重启或夹具留下的记录），打回也不会重跑任何东西。' +
              '要接着做请重新发起一次编排。',
            code: 'workflow_gate_not_waiting',
          })
          return
        }
        run.gateFeedback = feedback
        run.status = 'running'
        run.updatedAt = Date.now()
        await persistWorkflowRun(run)
        gateWaiters.delete(run.id)
        release({ kind: 'rejected', feedback })
        sendJson(res, 200, { ok: true, run })
        return
      }
      if (action === 'retry-step') {
        /*
         * 重试：**重新执行整段编排代码**。
         *
         * ★ D417（使用者："代码停了一定要重新跑"）：这里原来还要把 `failed` 步骤重置成
         *   `pending`——因为引擎会"按 seq 复用 done 步骤、只重跑没 done 的那一步"。那个
         *   "跳过"层已经删掉（它让重跑看起来像接续，而且复用出来的产出是空串），现在
         *   `executeWorkflow()` 自己在开始处清空步骤链、每一步真跑。所以这里只做两件事：
         *   确认它是失败状态（活着的运行不许被重试顶掉）、把状态拨回 running 再起引擎。
         *
         *   ⚠️ 代价要说清：重试 = 整条重跑（之前的 run 仍留在历史里，但这条运行记录
         *   只描述这一次执行）。所以它**不是**"从这里接着跑"的按钮。
         */
        if (run.status !== 'failed') {
          sendJson(res, 400, { error: '只有失败的编排能重试步骤', code: 'workflow_run_not_failed' })
          return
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
          /**
           * ★ D429（使用者："技能页，安装的技能缺少一个更新按钮，目前只有卸载"）：
           *   这一行能不能「更新」——**由这里算，界面不自己按 `sourceRef` 前缀猜**。
           *   猜错的后果很具体：界面画了一颗按钮、点下去却是 400（"没有可更新的来源"），
           *   或者反过来——能更新的技能没有按钮。
           *   `mine:`（自己提炼/平台生成）没有外部来源 ⇒ false ⇒ 界面上不画按钮
           *   （使用者定："不画按钮"）。
           */
          updatable: canUpdateSkill(skill),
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
      // `?refresh=1` = 使用者点了表头那颗「刷新」（其余情况走进程内缓存，只取一次）
      const refreshParam = new URL(req.url ?? '/', 'http://localhost').searchParams.get('refresh')
      sendJson(res, 200, await readSkillList(refreshParam === '1'))
      return
    }

    // ── 「本机目录里的技能」（技能页主列表下方那一段）──
    //
    // 扫内置的候选目录（claude / codex / agents），把里面发现的技能列出来，由使用者
    // **逐条显式安装**（走 `POST /api/skills/install`）。智能体那边勾一条磁盘技能时走的
    // 也是这条安装路（保存时先装、再挂，见 `AgentForm.svelte` 的 `installPendingLocal()`）。
    //
    // ★ 这条接口**只读、无副作用**（除了那张 5 秒扫描缓存）。2026-10 之前它是"勾上
    //   目录 ⇒ 每次读列表自动把里面的技能对账读进库"；那套已撤，见 D73。装不装由使用者
    //   点（或由智能体的勾选触发），扫只负责"现在有什么"。
    //
    // ★★ D426 改了它的**形状与口径**（使用者："技能列表中看见这些目录里的 skill，而且
    //   可以设定可以看到哪些目录；智能体选中之后自动复制到 .agentdeck 目录中"）：
    //   · 按 `Workspace.hiddenSkillDirs` 过滤（空 = 全看），但**目录表永远是全的**——
    //     否则关掉一个目录之后，连那个开关都从界面上消失，再也打不开；
    //   · **库里已有同名的整条不列**（使用者定："agentdeck 下有同名，就不用显示其他
    //     目录下的内容了"）。于是这一段只包含"库里还没有的"，装完那一条就消失
    //     （不需要"已安装/禁用"那种半状态）；
    //   · **同名跨目录合成一条**，装的是**最近改过的那一份**（`updatedAt` = `SKILL.md`
    //     的 mtime），其余目录写进 `alsoIn`。为什么合成：同名两条在界面上就是两个长得
    //     一样、点哪个都不知道差别在哪的行，而使用者真正要的是"就装它"。
    //
    // 候选目录是**内置表**，只给路径与 id：显示名在界面词表里（`skills.dirsTool*`）
    // ——daemon 的字符串不翻译，把中文写在这里等于让这个功能只有一种语言。
    if (req.method === 'GET' && path === '/api/skills/local-dirs') {
      const candidates = (options.skillDirCandidates ?? localSkillDirCandidates)()
      const workspace = await store.getWorkspace(workspaceId)
      const hiddenIds = new Set(workspace?.hiddenSkillDirs ?? [])
      const cacheKey = [
        workspaceId as string,
        [...hiddenIds].sort().join(','),
        candidates.map((c) => `${c.id}=${c.path}`).join(','),
      ].join('|')
      const scannedAt = Date.now()
      const cached = localSkillScanCache
      if (cached && cached.key === cacheKey && scannedAt - cached.at < LOCAL_SKILL_SCAN_TTL_MS) {
        sendJson(res, 200, cached.payload)
        return
      }

      const installed = new Set((await store.listSkills(workspaceId)).map((s) => s.name))
      const dirs: LocalSkillScanPayload['dirs'] = []
      /**
       * 同名候选先攒在一起，**全部目录扫完再定"首选那一份"**。
       *
       * ⚠️ 不能边扫边定：首选是跨目录比较 mtime 得出的，第 2 个目录里可能有更新的一份，
       *   而第 1 个目录先扫到。
       */
      const byName = new Map<string, LocalSkillScanEntry[]>()
      const skipped: LocalSkillScanPayload['skipped'] = []

      for (const candidate of candidates) {
        const visible = !hiddenIds.has(candidate.id)
        const scan = await scanSkillDir(candidate.path)
        dirs.push({
          id: candidate.id,
          path: candidate.path,
          // ★ 不可见的目录也要列出来（界面靠这个字段画开关），只是不扫它里面的东西。
          visible,
          // ★ D434：`exists` 只表示"这个目录在、而且能扫"——不存在的候选它给 false，
          //   界面靠它**不画开关**。（原来这里写 `error === null`，而"不存在"那时被当成
          //   错误 ⇒ 不存在的目录既没有开关、又弹一条"读不了"的警告。）
          exists: !scan.missing && scan.error === null,
          // 真读不了（权限 / 不是目录）⇒ 说清是哪个目录、为什么；**不存在**时是 null
          error: scan.error,
        })
        if (!visible) continue
        // ★ 「看到但没当成技能」的东西要跟着走，而且**要一直跟着**：实测
        //   `~/.claude/skills` 里有一个没有 SKILL.md 的空目录，界面上要是只说
        //   "这里 1 个技能"，使用者打开 Finder 数出两个，就会去查权限、查扫描是不是
        //   坏了——真正的原因（"那个没有 SKILL.md，所以它不是技能"）一个字都没说。
        //   ★ D426：现在它带着**是哪个目录**（列表不再按目录分组，没有那一层可依赖）。
        for (const s of scan.skipped) {
          // ★ D433：`kind` 一路带到界面上（界面按种类筛，不按中文文案筛）
          skipped.push({ dir: candidate.path, rel: s.rel, reason: s.reason, kind: s.kind })
        }
        for (const found of scan.found) {
          // ★ 每个发现的技能都走**安装同一条解析**（`resolveLocalPath`）来拿 name 与
          //   description——不能在这儿自己算一遍 name：那样"扫描显示的 name"和
          //   "装进来后的 name"就各有一处规则，迟早分叉（界面显示装 A，库里出现 B）。
          try {
            const resolved = await resolveLocalPath(found.dir)
            const group = byName.get(resolved.name) ?? []
            group.push({
              name: resolved.name,
              description: extractSkillMeta(resolved.body).description ?? null,
              dir: found.dir,
              rel: found.rel,
              sourceRef: `${LOCAL_DIR_SOURCE_PREFIX}${found.dir}`,
              updatedAt: found.updatedAt,
              alsoIn: [],
            })
            byName.set(resolved.name, group)
          } catch (err) {
            // 解析不了 ⇒ 如实说出来（"看到了但装不了"），不静默略过
            skipped.push({
              dir: candidate.path,
              rel: found.rel,
              reason: err instanceof SkillSourceError ? err.message : String(err),
              // ★ D433："看到了但解析不了"是**真问题**（读不了、不是普通文件…），
              //   界面必须显示 ⇒ 归到 `unreadable`。
              kind: 'unreadable',
            })
          }
        }
      }

      const skills: LocalSkillScanEntry[] = []
      for (const [name, group] of byName) {
        // 库里已有同名 ⇒ 整条不列（D426，使用者定）
        if (installed.has(name)) continue
        /**
         * 「最近改过的那一份」：`updatedAt` 大者优先；**同一时刻**（夹具里常见，因为
         * 文件是一次写出来的）就用目录路径排序兜底——这条规则的全部价值是**确定性**，
         * 不能变成"谁的 readdir 先回来就选谁"。
         */
        const byRecency = [...group].sort(
          (a, b) => b.updatedAt - a.updatedAt || a.dir.localeCompare(b.dir),
        )
        const chosen = byRecency[0]!
        const alsoIn = byRecency
          .slice(1)
          .map((one) => ({
            dir: one.dir,
            rel: one.rel,
            sourceRef: one.sourceRef,
            updatedAt: one.updatedAt,
          }))
        skills.push({ ...chosen, alsoIn })
      }
      skills.sort((a, b) => a.name.localeCompare(b.name))

      const payload: LocalSkillScanPayload = { dirs, skills, skipped }
      localSkillScanCache = { key: cacheKey, at: scannedAt, payload }
      sendJson(res, 200, payload)
      return
    }

    // ── 可见目录设置（D426）──
    //
    // `PUT /api/workspace/skill-dirs { hidden: string[] }` —— 技能页那一段「本机目录里的
    // 技能」不看哪几个目录。
    //
    // ★ 写**藏起来**的而不是"看哪些"：空数组 = 全看（老工作区的行为），"一个都不看" =
    //   三个 id 全在里面。反过来存"看哪些"时，空数组到底是"全看"还是"全不看"说不清。
    //
    // ⚠️ 校验严格（与 `--sandbox` / `PUT /api/workspace/github-proxy` 同一口径）：不认识的
    //   id 一律 400 并把认识的列出来——一个拼错的 id 静默存进去，等于"关了却照样显示"。
    if (req.method === 'PUT' && path === '/api/workspace/skill-dirs') {
      const body = (await readJsonBody(req)) as Record<string, unknown>
      const raw = body['hidden']
      if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string')) {
        sendJson(res, 400, { error: `hidden 必须是字符串数组（收到 ${JSON.stringify(raw)}）` })
        return
      }
      const candidates = (options.skillDirCandidates ?? localSkillDirCandidates)()
      const known = new Set(candidates.map((c) => c.id))
      const hidden = [...new Set((raw as string[]).map((v) => v.trim()).filter((v) => v !== ''))]
      const unknown = hidden.find((id) => !known.has(id))
      if (unknown !== undefined) {
        sendJson(res, 400, {
          error: `不认识的目录 id：${unknown}（可用的：${[...known].join(', ')}）`,
        })
        return
      }
      const workspace = await store.getWorkspace(workspaceId)
      if (!workspace) {
        sendJson(res, 404, { error: `workspace 不存在：${workspaceId}` })
        return
      }
      await store.insertWorkspace({ ...workspace, hiddenSkillDirs: hidden, updatedAt: Date.now() })
      // 目录集合变了 ⇒ 刚才那份扫描结果不再是这一屏的数据（别让 5 秒缓存撑着旧口径）
      localSkillScanCache = null
      sendJson(res, 200, { hidden })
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
    //   - 与 FR-REG-03 一致：**不做版本管理、不回滚、不记内容指纹**。
    //     ⚠️ D429 起"不检查更新"这一句只对**这条接口**成立：技能页主列表每行有
    //     「更新」（`POST /api/skills/:id/update`），它照 `sourceRef` 再取一次、
    //     逐文件比内容——比的是"来源此刻"与"库里此刻"，不落哈希、也不写版本号。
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
      // ★ D426：装进来的技能若本来列在「本机目录里的技能」那一段，它必须**立刻**从
      //   那一段消失（缓存不失效就会撑着旧口径，看起来像"点了装但没生效"）。
      localSkillScanCache = null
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
    //   ③ 这里只比 git 里的版本与"库里现在这份"（`current`）。（D333：从前还有一条
    //      「草稿 vs 当前版本」在 `/api/crystallize/diff`，随沉淀退场一起删了。）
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
      // ★ D426：卸掉之后那条若还躺在某个本机目录里，它要重新出现在「本机目录里的技能」
      //   那一段（同样不能等缓存自然过期）。
      localSkillScanCache = null
      sendJson(res, 200, { removed, name: skill.name })
      return
    }

    if (req.method === 'POST' && path === '/api/skill-packs/install') {
      const raw = (await readJsonBody(req)) as Record<string, unknown>
      const source = parseInstallSource(raw['source'])
      if (!source.ok) {
        sendJson(res, 400, { error: source.error })
        return
      }
      if (source.spec.kind === 'payload') {
        sendJson(res, 400, { error: '技能包必须从 GitHub 或本机目录安装' })
        return
      }

      const packId = typeof raw['packId'] === 'string' ? raw['packId'].trim() : ''
      const packName = typeof raw['name'] === 'string' ? raw['name'].trim() : packId
      if (packId === '' || packName === '' || packName.length > 100) {
        sendJson(res, 400, { error: '技能包需要 packId，以及非空且不超过 100 字符的 name' })
        return
      }
      try {
        assertValidSkillName(packId, `技能包 ID「${packId}」不合规。`)
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
        return
      }

      try {
        const workspace = await store.getWorkspace(workspaceId)
        const resolved = await resolveSkillPackSource(source.spec as SkillPackSourceSpec, {
          ...(options.gitExec ? { gitExec: options.gitExec } : {}),
          githubToken: options.githubToken ?? process.env['AGENTDECK_GITHUB_TOKEN'] ?? null,
          ...(workspace?.githubProxy ? { githubProxy: workspace.githubProxy } : {}),
        })
        const outcome = await installSkillPackPayloads({
          store,
          workspaceId,
          payloads: resolved.skills.map((skill) => ({
            name: skill.name,
            description: extractSkillMeta(skill.body).description ?? null,
            body: skill.body,
            files: skill.files,
            ...(skill.executable && skill.executable.length > 0
              ? { executable: skill.executable }
              : {}),
            source: 'local',
            sourceRef: skill.sourceRef,
            version: null,
          })),
          pack: { id: packId, name: packName },
          overwrite: raw['overwrite'] === true,
          now: Date.now(),
        })

        if (outcome.installed.length === 0 && outcome.skipped.length > 0) {
          sendJson(res, 409, {
            error: outcome.skipped.map((item) => `${item.name}：${item.reason}`).join('；'),
            code: 'skill_pack_conflict',
            installed: [],
            skipped: outcome.skipped,
          })
          return
        }

        localSkillScanCache = null
        sendJson(res, 201, {
          ...outcome,
          resolvedFrom: resolved.resolvedFrom,
          source: 'local',
          sourceRef: resolved.sourceRef,
          included: resolved.skills.flatMap((skill) =>
            skill.included.map((file) => ({
              path: `${skill.name}/${file.path}`,
              bytes: file.bytes,
            })),
          ),
          ignored: resolved.ignored,
        })
      } catch (err) {
        if (err instanceof SkillSourceError) {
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
      // ★ 2026-12（D531 订正）：git 下载/更新也走加速器（**前缀模式**，与清单抓取同一份
      //   设置）——原来"D525 订正：加速器不代理 git 协议"是当 HTTP 代理用（CONNECT 400）；
      //   前缀模式是普通 HTTP 转发，gh-proxy 家族部分实例支持 git clone。
      let resolved: ResolvedSkillSource
      let outcome: Awaited<ReturnType<typeof installSkillPayloads>>
      try {
        const wsForProxy = await store.getWorkspace(workspaceId)
        resolved = await resolveSkillSource(
          source.spec,
          { name: nameOverride },
          {
            ...(options.gitExec ? { gitExec: options.gitExec } : {}),
            githubToken: options.githubToken ?? process.env['AGENTDECK_GITHUB_TOKEN'] ?? null,
            ...(wsForProxy?.githubProxy ? { githubProxy: wsForProxy.githubProxy } : {}),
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
              // ★ 可执行位随安装一起落库（见 `Skill.executable`）：`resolveSkillSource`
              //   已经算好（本地目录 stat 到的 + 扩展名兜底），这里只是传下去。
              ...(resolved.executable && resolved.executable.length > 0
                ? { executable: resolved.executable }
                : {}),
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
      // ★ D426：装/卸之后「本机目录里的技能」那一段要立刻跟着变（见另一处同名字的那行）。
      localSkillScanCache = null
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
    // 技能「更新」（D429）
    // ══════════════════════════════════════════════════════════════════
    //
    // 使用者的原话："技能页，安装的技能缺少一个更新按钮，目前只有卸载"。
    //
    // 语义只有一条：**照这条技能记录的 `sourceRef` 再取一次，不一样就覆盖**。
    // 所以这个接口是 POST（它写盘），没有确认框（使用者定："直接覆盖，用 toast 说一句"）。
    //
    // ⚠️ 它复用的正是"安装"那条解析链（`resolveSkillSource`）——不是另写一套取包规则。
    //   差别只在**来源是算出来的**（从 `sourceRef` 反推，见 `skill-update.ts`），
    //   而不是页面交进来的。
    //
    // ⚠️ 没来源的（`mine:` 自己提炼的）不走这里：界面上根本没有那颗按钮（
    //   `/api/skills` 的 `updatable` 为 false）。真被 curl 调到时给 400 + 原因，
    //   而不是 500——那是"这东西没有来源"，不是"服务坏了"。
    const skillUpdateMatch = /^\/api\/skills\/([^/]+)\/update$/.exec(path)
    if (skillUpdateMatch && req.method === 'POST') {
      const skillId = decodeURIComponent(skillUpdateMatch[1]!)
      const skill = (await store.listSkills(workspaceId)).find(
        (sk) => (sk.id as string) === skillId,
      )
      if (!skill) {
        sendJson(res, 404, { error: `技能不存在：${skillId}`, code: 'skill_not_found' })
        return
      }
      try {
        const outcome = await updateSkillFromSource({
          store,
          workspaceId,
          skill,
          apply: true,
          now: Date.now(),
          deps: {
            ...(options.gitExec ? { gitExec: options.gitExec } : {}),
            githubToken: options.githubToken ?? process.env['AGENTDECK_GITHUB_TOKEN'] ?? null,
            // ★ 与安装同一句：顶层非标准目录"SKILL.md 提到才下载"。更新必须与安装
            //   **收同一个集合**，否则更新会把安装时没收的目录补上、或者把有的删掉
            //   ——"更新完内容变多了"是最难解释的一种差异。
            onlyMentionedTopDirs: true,
          },
        })
        // ★ 更新之后「本机目录里的技能」那一段要立刻跟着变（与装/卸同一句）：
        //   库里那份的内容/时间变了，扫描缓存不能还拿旧的。
        localSkillScanCache = null
        sendJson(res, 200, outcome)
      } catch (err) {
        // 两种错分开：`SkillUpdateError` = 这条技能没有来源 / 来源没了（400）；
        // `SkillSourceError` = 取包那一关的规矩（也是 400，带 code 与 detail）。
        if (err instanceof SkillUpdateError) {
          sendJson(res, 400, { error: err.message, code: err.code })
          return
        }
        if (err instanceof SkillSourceError) {
          sendJson(res, 400, {
            error: err.message,
            code: err.code,
            detail: err.detail ?? null,
          })
          return
        }
        throw err
      }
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
    /**
     * ══════════════════════════════════════════════════════════════════
     * 内置斜杠命令（`/kb` 这类，2026-12）
     * ══════════════════════════════════════════════════════════════════
     *
     * 两个接口，都只干一件小事：**把一句话换成另一句话**。
     *
     *   · `GET  /api/slash`         —— 命令清单（界面靠它弹"/ 提示"）
     *   · `POST /api/slash/expand`  —— 展开：命中就给那段话，不命中原样返回
     *
     * ⚠️ 这里**不扫目录、不读写工作目录里的任何文件**：命令只拼文本，真正的活
     *   （扫、建索引、写知识页）归智能体（使用者 2026-12 定："不要收归平台，
     *   交给 agent 来做"）。想在这里顺手读一眼 `.agentdeck/kb/index.md` 是很有
     *   诱惑力的，但那就是第二份判断的起点。
     *
     * ⚠️ 不命中**不是错误**：返回 `{ name: null, prompt: '' }`，前端照原句发出去。
     *   聊天框里 `/usr/bin/env` 这种文本一点都不少见，把它当 400 会让"发一句普通
     *   消息"变成一次失败——而它本来跟这个功能毫无关系。
     */
    if (req.method === 'GET' && path === '/api/slash') {
      /*
       * ★★ D513（第三步）：**技能也是命令**。清单 = 内置命令 + 这个对话的执行者带的所有技能
       * （库技能的 name ∪ 独有技能的目录名）。
       *
       * 为什么要 `conversationId`：命令清单是**每个智能体不同的**——列表里列着一条它根本
       * 没带的技能，点下去就是一次注定失败的发送。没给对话 id 时只回内置命令（老客户端不变）。
       */
      const wantedId = url.searchParams.get('conversationId') ?? ''
      /*
       * ★★ D524：清单 = `commandsFor(agent)` 那张表直接 map。
       * 读不到对话/执行者、或 runtime 不落地技能（D523）时，那张表本来就只剩内置——
       * 所以下面不再有"回退到 base"的分支，也没有第二份"技能有哪些"。
       */
      if (wantedId === '') {
        sendJson(res, 200, { items: itemShape([...SLASH_COMMANDS]) })
        return
      }
      const conversation = await store.getConversation(wantedId as ConversationId)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 200, { items: itemShape([...SLASH_COMMANDS]) })
        return
      }
      const agent = await store.getAgentById(conversation.agentId)
      const commands = await commandsFor(agent)
      sendJson(res, 200, { items: itemShape(commands) })
      return
    }
    if (req.method === 'POST' && path === '/api/slash/expand') {
      const body = (await readJsonBody(req)) as { text?: unknown; conversationId?: unknown }
      const text = typeof body?.text === 'string' ? body.text : ''
      /*
       * 先用纯函数判"是不是命令"：不是就直接返回，**不必读会话**。
       * 绝大多数消息都不是命令，这条早退让它们只多一次极轻的往返、不碰任何存储。
       *
       * ★ D513：判据从"是不是**内置**命令"放宽到"句首有没有一个 `/<词>`"——
       *   技能命令（`/poteto-mode …`）要先知道是哪个执行者才能认，但**长得像命令**
       *   这件事仍然纯函数就能判。写成 `matchSlashCommand` 的话，技能命令会在这一步
       *   就被当成"不是命令"直接返回（实测就是这么坏的：清单里有、展开却 name=null）。
       */
      if (slashWord(text) === null) {
        sendJson(res, 200, { name: null, prompt: '' })
        return
      }
      const conversationId = typeof body?.conversationId === 'string' ? body.conversationId : ''
      const conversation = await store.getConversation(conversationId as ConversationId)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      /*
       * 工作目录用**与出 run 时同一个函数**（`resolveWorkDir`）：界面显示的那个目录、
       * 这一轮真正干活的目录、命令文案里写的那个目录，必须是同一个路径。
       * 三处各算一次迟早分叉，而分叉的表现是"知识库建在了别的地方"。
       */
      const dir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      /*
       * ★★ D524：内置与技能收进**同一张表**（`commandsFor`），展开只剩一个动作：
       * 在这张表里 `matchCommand`，命中就 `command.build(args, ctx)`——
       * `/kb` 与 `/技能名` 走同一个调用路径（D522 的"只点名、不读正文"在
       * `skillCommand.build` 内部，见 `slash/index.ts`）。
       *
       * ⚠️ 简单版（使用者拍板）：展开时**每次都构建完整表**（含 description）——
       * 以 `/` 开头的消息本来就要读会话，多读技能名清单的代价是本地毫秒级；
       * 真到要省的那天，把 description 拆成"清单才读"即可，接口不用动。
       */
      const agent = await store.getAgentById(conversation.agentId)
      const commands = await commandsFor(agent)
      const match = matchCommand(text, commands)
      if (match === null) {
        sendJson(res, 200, { name: null, prompt: '' })
        return
      }
      const prompt = await match.command.build(match.args, { workDir: dir })
      sendJson(res, 200, { name: match.command.name, prompt })
      return
    }

    if (req.method === 'GET' && path === '/api/conversations') {
      const [conversations, runSummaries, teamStates] = await Promise.all([
        store.listConversations(workspaceId),
        store.listConversationRunSummaries(workspaceId),
        store.listTeamStates(workspaceId),
      ])
      const memberConversationIds = new Set(
        teamStates.flatMap((state) =>
          state.segments.map((segment) => segment.conversationId),
        ),
      )
      const visibleConversations = conversations.filter(
        (conversation) =>
          conversation.ephemeral !== true && !memberConversationIds.has(conversation.id),
      )
      const summaries = new Map(runSummaries.map((summary) => [summary.conversationId, summary]))
      const items: ConversationListItem[] = visibleConversations.map((conversation) => {
        const summary = summaries.get(conversation.id)
        const terminalTurnId = summary?.latestTerminalTurnId ?? null
        const terminalStatus = summary?.latestTerminalStatus ?? null
        const seenTurnId = conversation.lastSeenTerminalTurnId
        const unread =
          terminalTurnId !== null &&
          terminalStatus !== null &&
          terminalStatus !== 'cancelled' &&
          terminalTurnId !== seenTurnId
        return {
          ...conversation,
          running: summary?.running ?? false,
          unreadResult: unread
            ? { turnId: terminalTurnId, succeeded: terminalStatus === 'completed' }
            : null,
        }
      })
      /*
       * ★★ D534：这里原来**每一段对话读一遍轮次**拼 `digest`（第一句 → 最后一句），
       *   只为引用弹窗那一行副标题。使用者看了那一眼就要它走：「不需要显示对话的
       *   内容在里面」。随之一起撤掉的还有那条 N+1 读（列表一次 = 每段对话一次
       *   `listChatTurns`）——它换来的那行字已经没人要了。
       *   现在弹窗每行显示的是**智能体名**，那是 `Conversation.agentId` 自带的，
       *   不需要服务端多算任何东西。
       */
      sendJson(res, 200, { items })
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
        ephemeral?: unknown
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
      /*
       * ★★ D496：**这个对话的家在开门那一刻就定下来**（`chat-<本地时间到毫秒>`），
       * 不填就当场分配并写进记录。以前是 null = 每次按 id 现算，那也是它能"换一种
       * 名字方案"的唯一障碍（名字一旦推导不回来，就必须存下来）。
       */
      const chatWorkDir =
        typeof body.workDir === 'string' && body.workDir.trim() !== ''
          ? body.workDir.trim()
          : (await allocateWorkDir({ workRoot, subjectType: 'conversation', now })).path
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
        workDir: chatWorkDir,
        ...(body.ephemeral === true ? { ephemeral: true } : {}),
        createdAt: now,
        updatedAt: now,
        lastTurnAt: null,
        lastSeenTerminalTurnId: null,
        pinnedAt: null,
        externalPaths: [],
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
      const experiment =
        conversation.experimentId === undefined
          ? null
          : experimentStore.get(conversation.experimentId)
      const out = await teamService.withConversationWrite(conversation.id, () =>
        submitChatTurn(store, executor, conversation, agent, text, now, workRoot, {
          dataDir: options.dataDir,
          ...(experiment === null
            ? {}
            : {
                experiment: {
                  id: experiment.id,
                  status: experiment.status,
                  flowVersion: experiment.flowVersions.at(-1)?.version ?? null,
                },
              }),
        }),
      )
      sendJson(res, 201, out)
      return
    }

    if (path === '/api/command-processes' && req.method === 'GET') {
      sendJson(res, 200, {
        items: chatCommands.list(),
        runningCount: chatCommands.runningCount(),
      })
      return
    }

    if (path === '/api/command-processes' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as {
        conversationId?: unknown
        command?: unknown
        shell?: unknown
      }
      const conversationId = typeof body.conversationId === 'string' ? body.conversationId : ''
      const command = typeof body.command === 'string' ? body.command.trim() : ''
      if (conversationId === '') {
        sendJson(res, 400, { error: '需要 conversationId', code: 'conversation_id_required' })
        return
      }
      if (command === '') {
        sendJson(res, 400, { error: '需要 command', code: 'command_required' })
        return
      }
      const conversation = await store.getConversation(conversationId as ConversationId)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const shell: ChatCommandShell =
        body.shell === 'powershell' || body.shell === 'cmd' ? body.shell : 'shell'
      const cwd = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      sendJson(
        res,
        202,
        chatCommands.start({
          conversationId: conversation.id,
          conversationTitle: conversation.title,
          command,
          shell,
          cwd,
        }),
      )
      return
    }

    const commandLogParts = path.split(String.fromCharCode(47))
    const commandLogSub = commandLogParts[5] ?? ''
    if (
      commandLogParts.length === 6 &&
      commandLogParts[1] === 'api' &&
      commandLogParts[2] === 'command-processes' &&
      commandLogParts[4] === 'log' &&
      (commandLogSub === 'open-plan' ||
        commandLogSub === 'file' ||
        commandLogSub === 'file-lines' ||
        commandLogSub === 'exists' ||
        commandLogSub === 'open')
    ) {
      const processId = commandLogParts[3] ?? ''
      if (commandLogSub === 'open') {
        sendJson(res, 409, { error: '命令日志只能在 FileViewer 中只读查看' })
        return
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: '这个地址只接受 GET' })
        return
      }
      const requestedPaths = commandLogSub === 'exists' ? url.searchParams.getAll('path') : []
      if (requestedPaths.length > MAX_EXISTS) {
        sendJson(res, 400, { error: `一次最多查 ${MAX_EXISTS} 条路径` })
        return
      }
      const handled = await chatCommands.withLogFile(processId, async (logPath) => {
        const logDirectory = dirname(logPath)
        const logName = basename(logPath)
        if (commandLogSub === 'exists') {
          const paths = Object.fromEntries(
            requestedPaths.map((requested) => [requested, requested === logName]),
          )
          sendJson(res, 200, { paths })
          return true
        }
        if (url.searchParams.get('path') !== logName) {
          sendJson(res, 404, { error: '日志文件不存在' })
          return true
        }
        const policy = defaultFileOpenPolicy()
        if (commandLogSub === 'open-plan') {
          await sendFileOpenPlan(res, logDirectory, logName, policy)
          return true
        }
        if (commandLogSub === 'file-lines') {
          await sendWorkFileLines(res, url.searchParams, logDirectory, logName, policy)
          return true
        }
        await sendWorkFile(res, req, logDirectory, logName, policy)
        return true
      })
      if (handled === null) sendJson(res, 404, { error: '日志不存在' })
      return
    }

    const commandProcessMatch = /^\/api\/command-processes\/([^/]+)(?:\/(cancel))?$/.exec(path)
    if (commandProcessMatch) {
      const processId = commandProcessMatch[1] as string
      if (commandProcessMatch[2] === 'cancel') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: '这个地址只接受 POST' })
          return
        }
        const cancelled = await chatCommands.cancel(processId)
        if (cancelled === null) {
          sendJson(res, 404, { error: '进程不存在' })
          return
        }
        sendJson(res, 200, cancelled)
        return
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: '这个地址只接受 GET' })
        return
      }
      const process = chatCommands.get(processId)
      if (process === null) {
        sendJson(res, 404, { error: '进程不存在' })
        return
      }
      sendJson(res, 200, process)
      return
    }

    const conversationCommandMatch = /^\/api\/conversations\/([^/]+)\/command$/.exec(path)
    if (req.method === 'POST' && conversationCommandMatch) {
      const id = conversationCommandMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const body = (await readJsonBody(req)) as { command?: unknown; shell?: unknown }
      const command = typeof body.command === 'string' ? body.command.trim() : ''
      if (command === '') {
        sendJson(res, 400, { error: '需要 command', code: 'command_required' })
        return
      }
      const shell: ChatCommandShell =
        body.shell === 'powershell' || body.shell === 'cmd' ? body.shell : 'shell'
      const cwd = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      sendJson(res, 200, await runChatCommand({ command, cwd, shell }))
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
    const conversationFilesMatch =
      /^\/api\/conversations\/([^/]+)\/(?:(files|file-lines|file|open-plan|open)|file\/(.+))$/.exec(path)
    if (conversationFilesMatch) {
      const id = conversationFilesMatch[1] as ConversationId
      const routedPath = conversationFilesMatch[3]
      const sub = routedPath === undefined ? conversationFilesMatch[2] : 'file'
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
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: '不支持的方法' })
          return
        }
        const agent = await store.getAgentById(conversation.agentId as Agent['id'])
        // ★ 分批第 40 批：三级解析 + 降级（原来 `agent?.runtimeKey ?? 'claude'` ⇒ 'default' 直接 500）
        const managed = await managedPathsOf(agent)
        await sendWorkDirListing(res, dir, url.searchParams.get('dir') ?? '', managed)
        return
      }
      const policy = fileOpenPolicyOf(await store.getWorkspace(workspaceId))
      if (sub === 'file-lines') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: '不支持的方法' })
          return
        }
        await sendWorkFileLines(res, url.searchParams, dir, url.searchParams.get('path') ?? '', policy)
        return
      }
      if (sub === 'file') {
        if (req.method === 'PUT') {
          const body = (await readJsonBody(req)) as { path?: unknown; text?: unknown }
          const rel =
            routedPath === undefined
              ? typeof body.path === 'string'
                ? body.path
                : ''
              : decodeWorkFileRoutePath(routedPath)
          const text = typeof body.text === 'string' ? body.text : null
          if (rel === null || rel.trim() === '' || text === null) {
            sendJson(res, 400, { error: '需要 path 与 text', code: 'bad_input' })
            return
          }
          try {
            await writeScopeFile(dir, rel, text)
            sendJson(res, 200, { ok: true })
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
          }
          return
        }
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: '不支持的方法' })
          return
        }
        const relPath =
          routedPath === undefined
            ? url.searchParams.get('path') ?? ''
            : decodeWorkFileRoutePath(routedPath)
        if (relPath === null) {
          sendJson(res, 400, { error: '文件路径编码不合法' })
          return
        }
        await sendWorkFile(res, req, dir, relPath, policy)
        return
      }
      if (sub === 'open-plan') {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: '不支持的方法' })
          return
        }
        await sendFileOpenPlan(res, dir, url.searchParams.get('path') ?? '', policy, {
          allowWrite: true,
        })
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '不支持的方法' })
        return
      }
      await performFileOpenAction(req, res, dir, policy)
      return
    }

    /**
     * ── 这一批路径在工作目录里**存在吗**（★ D466）────────────────────────────
     *
     * 为什么要它：界面上"看起来像路径"的文字会被渲染成可点（D463），但那只是**形状
     * 判断**——渲染期不碰文件系统（长回答里几十个路径 × 每次重渲染 = 几十次 stat）。
     * 于是"存在性"只能事后问一次：这一条消息里的路径**批量**发过来，一次答完，
     * 界面据此把不存在的那些淡化、变成不可点——"看着能点、点了才知道没有"正是
     * 使用者报的那个体验。
     *
     * 判据与 `…/file` 那条**同一条路**（`resolveReadablePath`）：存在 ⇔ 那个端点会 200。
     * 用同一个函数是刻意的——两处各写一套判断，迟早出现"这里说存在、点开却 404"。
     *
     * 上限 200 条：一次请求对应一条消息，正常远远用不到；给了上限是为了不让这个
     * 端点成为一个"随便 stat 任意多路径"的入口。
     */
    const existsMatch = /^\/api\/conversations\/([^/]+)\/exists$/.exec(path)
    if (req.method === 'GET' && existsMatch) {
      const id = existsMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const raw = url.searchParams.getAll('path')
      if (raw.length > MAX_EXISTS) {
        sendJson(res, 400, { error: `一次最多查 ${MAX_EXISTS} 条路径` })
        return
      }
      const dir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      // 与 `/file` 使用同一个解析器：绝对路径、`~`、`..` 都交给 daemon 统一判定。
      sendJson(res, 200, { paths: await existingReadPaths(dir, raw) })
      return
    }

    /**
     * ── **加附件**到这段对话（★ D337：引用 / 文件 / 目录，一条通道）─────────────
     *
     * 使用者 2026-11：「我要设计一个通用的上传逻辑，包括引用对话，和上传文件」，
     * 并且「不要懒加载，立刻上传，而不是等 CLI 执行的时候」——所以**这个端点一返回，
     * 文件就已经在盘上了**（`attachments/…`）。发送那一轮时客户端只把路径带回来。
     *
     * 三种 kind，**两种准备动作**（其余完全一样）：
     *   · `quote` = **转换**：按引用记录从库里读那几轮 → 可读版 + raw（`quoted-material.ts`）；
     *   · `file` / `dir` = **复制**：按字节写进 `attachments/files/`（目录递归、保留子路径）。
     *
     * ⚠️ 客户端不决定落点：落点由服务端算（`attachments.ts`），路径守卫也在那儿。
     */
    const attachMatch = /^\/api\/conversations\/([^/]+)\/attachments$/.exec(path)
    if (req.method === 'POST' && attachMatch) {
      const id = decodeURIComponent(attachMatch[1]!) as ConversationId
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
      const raw = (await readJsonBody(req)) as Record<string, unknown>
      const kind = raw['kind']
      let request: AttachmentRequest
      if (kind === 'quote') {
        /*
         * 引用的校验仍然走 `resolveQuotedTurns`（引用自己 / 对话不在 / 轮次缺 / 范围写错
         * 都点名）——它吐出来的 `refs` 才是"哪几轮"的事实。
         */
        const resolved = await resolveQuotedTurns(store, workspaceId, conversation.id, raw['refs'])
        if (!resolved.ok) {
          sendJson(res, 400, { error: resolved.error, code: resolved.code })
          return
        }
        request = { kind: 'quote', refs: resolved.refs }
      } else if (kind === 'file') {
        const files = Array.isArray(raw['files']) ? raw['files'] : []
        request = {
          kind: 'file',
          files: files
            .map((f) => f as { name?: unknown; base64?: unknown })
            .filter((f) => typeof f?.base64 === 'string')
            .map((f) => ({
              name: typeof f.name === 'string' ? f.name : 'file',
              base64: f.base64 as string,
            })),
        }
      } else if (kind === 'dir') {
        const files = Array.isArray(raw['files']) ? raw['files'] : []
        request = {
          kind: 'dir',
          files: files
            .map((f) => f as { relPath?: unknown; base64?: unknown })
            .filter((f) => typeof f?.base64 === 'string')
            .map((f) => ({
              relPath: typeof f.relPath === 'string' ? f.relPath : '',
              base64: f.base64 as string,
            })),
        }
      } else {
        sendJson(res, 400, { error: '附件 kind 只能是 quote / file / dir', code: 'attach_bad' })
        return
      }
      await mkdir(dir, { recursive: true }).catch(() => {})
      const written = await writeAttachment({ workDir: dir, store, workRoot, request })
      if (written.ok !== true) {
        sendJson(res, 400, { error: written.error, code: written.code })
        return
      }
      info(
        `加附件（对话 ${conversation.id.slice(-8)}，${request.kind}）：` +
          written.attachments.map((a) => a.label).join('、'),
      )
      sendJson(res, 201, { attachments: written.attachments })
      return
    }

    /**
     * ★★ D375：**删这个对话会动到什么**（确认框用）。
     *
     * 只读：把"哪些目录、里面有多少产出、会不会连目录一起删、有没有别的对话在用"
     * 如实报出来。界面据此在确认框里说真话，而不是念一句"可能会删"。
     *
     * ⚠️ 它只是**预告**：真正的决定在 `DELETE` 那一侧重算一次（两次之间使用者可能
     *    又建了一个对话 / 又往目录里写了东西），所以预告与执行允许不一致，
     *    但执行那一侧永远以当时的真实状态为准。
     */
    const deletePreviewMatch = /^\/api\/conversations\/([^/]+)\/delete-preview$/.exec(path)
    if (req.method === 'GET' && deletePreviewMatch) {
      const previewId = decodeURIComponent(deletePreviewMatch[1]!) as ConversationId
      const previewConversation = await store.getConversation(previewId)
      if (!previewConversation || previewConversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      const { auto, plans } = await cleanupPlansOf(previewConversation)
      sendJson(res, 200, { auto, plans })
      return
    }

    const externalPathsMatch = /^\/api\/conversations\/([^/]+)\/external-paths$/.exec(path)
    if (
      externalPathsMatch &&
      (req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE')
    ) {
      const id = decodeURIComponent(externalPathsMatch[1]!) as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }

      if (req.method === 'POST') {
        const body = (await readJsonBody(req)) as { path?: unknown }
        if (typeof body?.path !== 'string' || body.path.trim() === '') {
          sendJson(res, 400, { error: 'path 必须是非空的完整路径', code: 'external_path_invalid' })
          return
        }
        const rawPath = body.path.trim()
        const normalizedPath = normalizeUserPathInput(rawPath)
        if (!isAbsolutePathInput(normalizedPath)) {
          sendJson(res, 400, { error: 'path 必须是绝对路径', code: 'external_path_invalid' })
          return
        }
        const target = resolvePathInput(rawPath)
        const dir = resolveWorkDir({
          requested: conversation.workDir,
          subject: { type: 'conversation', id: conversation.id },
          fallbackId: conversation.id,
          workRoot,
        }).path
        if (isPathWithinDirectory(dir, target)) {
          sendJson(res, 400, {
            error: '这个路径已经在工作目录里，不需要加入外部路径',
            code: 'external_path_inside_workdir',
          })
          return
        }
        if (!(await pathExists(target))) {
          sendJson(res, 422, {
            error: '路径不存在，未加入白名单。',
            code: 'external_path_missing',
          })
          return
        }
        const existing = conversation.externalPaths ?? []
        if (existing.some((item) => externalPathKey(item.path) === externalPathKey(target))) {
          sendJson(res, 200, { conversation, added: false })
          return
        }
        const updated = await store.updateConversation(id, {
          externalPaths: [...existing, { path: target, mode: 'read' }],
          updatedAt: Date.now(),
        })
        if (!updated) {
          sendJson(res, 404, { error: '对话不存在' })
          return
        }
        sendJson(res, 201, { conversation: updated, added: true })
        return
      }

      if (req.method === 'DELETE') {
        const body = (await readJsonBody(req)) as { path?: unknown }
        if (typeof body?.path !== 'string' || !isAbsolutePathInput(body.path)) {
          sendJson(res, 400, { error: 'path 必须是绝对路径', code: 'external_path_invalid' })
          return
        }
        const targetKey = externalPathKey(resolvePathInput(body.path))
        const existing = conversation.externalPaths ?? []
        const next = existing.filter((item) => externalPathKey(item.path) !== targetKey)
        if (next.length === existing.length) {
          sendJson(res, 200, { conversation, removed: false })
          return
        }
        const updated = await store.updateConversation(id, {
          externalPaths: next,
          updatedAt: Date.now(),
        })
        if (!updated) {
          sendJson(res, 404, { error: '对话不存在' })
          return
        }
        sendJson(res, 200, { conversation: updated, removed: true })
        return
      }

      const body = (await readJsonBody(req)) as { path?: unknown; mode?: unknown }
      if (typeof body?.path !== 'string' || !isAbsolutePathInput(body.path)) {
        sendJson(res, 400, { error: 'path 必须是绝对路径', code: 'external_path_invalid' })
        return
      }
      const requestedMode = body?.mode
      if (requestedMode !== 'read' && requestedMode !== 'write') {
        sendJson(res, 400, { error: 'mode 只能是 read 或 write', code: 'external_mode_invalid' })
        return
      }
      const mode: 'read' | 'write' = requestedMode
      const target = resolvePathInput(body.path)
      const targetKey = externalPathKey(target)
      const existing = conversation.externalPaths ?? []
      if (!existing.some((item) => externalPathKey(item.path) === targetKey)) {
        sendJson(res, 404, { error: '这个路径还没有被当前对话引用', code: 'external_path_unknown' })
        return
      }
      const next = existing.map((item) =>
        externalPathKey(item.path) === targetKey ? { ...item, mode } : item,
      )
      const updated = await store.updateConversation(id, {
        externalPaths: next,
        updatedAt: Date.now(),
      })
      if (!updated) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      sendJson(res, 200, updated)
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
         * 回看一个对话的一页：把轮次连同**那一条 run 的结果**一起给出去。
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
         *
         * 不带 `limit` 仍按旧接口返回全部；带 `limit` 时先切页，再只读这一页的
         * run 摘要，避免一打开长对话就把全部历史重新拼一遍。
         */
        const pageQuery = parseChatTurnPageQuery(url.searchParams)
        if (!pageQuery.ok) {
          sendJson(res, 400, { error: pageQuery.error, code: 'chat_turn_page_invalid' })
          return
        }
        const allTurns = await store.listChatTurns(id)
        const page = selectChatTurnPage(allTurns, pageQuery.value)
        const turns = page.turns
        const view = []
        let lastRun: Run | null = null
        for (const turn of turns) {
          /*
           * ★ D337：**读兼容**放在这里一处——有 `attachments` 就用它；老记录只有
           *   `quotedTurns` 的，映射成 `kind:'quote'` 的附件（回看时那一块
           *   「这一轮引用了…」必须照样显示）。界面只认 `attachments`。
           */
          const attachments = attachmentsOf(turn)
          if (!turn.runId) {
            view.push({
              ...turn,
              attachments,
              output: null,
              status: null,
              toolCount: 0,
              durationMs: null,
            })
            continue
          }
          const run = await store.getRun(turn.runId)
          if (run !== null) lastRun = run
          const { output, toolCount } = await readChatTurnSummary(store, turn.runId)
          view.push({
            ...turn,
            attachments,
            output,
            status: run?.status ?? null,
            toolCount,
            // `Run` 上没有 durationMs（那是 AgentResult 上的），用两个时间戳算。
            durationMs:
              run?.startedAt && run.finishedAt ? run.finishedAt - run.startedAt : null,
          })
        }
        if (lastRun === null) {
          const lastTurnWithRun = await store.lastChatTurnWithRun(id)
          lastRun = lastTurnWithRun?.runId ? await store.getRun(lastTurnWithRun.runId) : null
        }
        /**
         * 这个对话**实际**在哪个目录里跑。
         *
         * `conversation.workDir` 为 null 表示"让平台分配"，此时真正的目录是
         * 执行器按 subject 算出来的 `chat-<对话 id>`。这里**不去猜**：直接报
         * 最近那一轮 run 的真实 workDir，没有就报 null（界面显示"还没跑过"）。
         */
        sendJson(res, 200, {
          conversation,
          turns: view,
          hasEarlier: page.hasEarlier,
          totalTurns: page.totalTurns,
          earlierBeforeSeq: page.earlierBeforeSeq,
          workDir: conversation.workDir ?? lastRun?.workDir ?? null,
        })
        return
      }

      if (req.method === 'PATCH') {
        const body = (await readJsonBody(req)) as {
          title?: unknown
          workDir?: unknown
          pinned?: unknown
          lastSeenTerminalTurnId?: unknown
        }
        const patch: {
          title?: string
          workDir?: string | null
          lastSeenTerminalTurnId?: Conversation['lastSeenTerminalTurnId']
          pinnedAt?: number | null
          updatedAt: number
        } = { updatedAt: Date.now() }
        if (body?.lastSeenTerminalTurnId !== undefined) {
          const seen = body.lastSeenTerminalTurnId
          if (seen !== null && (typeof seen !== 'string' || seen.trim() === '')) {
            sendJson(res, 400, {
              error: 'lastSeenTerminalTurnId 只能是非空轮次 id 或 null',
              code: 'last_seen_terminal_turn_invalid',
            })
            return
          }
          if (seen !== null) {
            const conversation = await store.getConversation(id)
            if (!conversation) {
              sendJson(res, 404, { error: '对话不存在' })
              return
            }
            const turns = await store.listChatTurns(id)
            const turn = turns.find((item) => item.id === seen)
            if (!turn) {
              sendJson(res, 400, {
                error: '这个轮次不属于当前对话',
                code: 'last_seen_terminal_turn_invalid',
              })
              return
            }
            const hasRun = turn.runId !== null && turn.runId !== ''
            const run = hasRun ? await store.getRun(turn.runId!) : null
            const terminal =
              (hasRun &&
                run !== null &&
                run.subject.type === 'conversation' &&
                run.subject.id === turn.conversationId &&
                isTerminalRunStatus(run.status)) ||
              (!hasRun && turn.error !== null)
            if (!terminal) {
              sendJson(res, 400, {
                error: '只能把已经结束的轮次标为已读',
                code: 'last_seen_terminal_turn_not_terminal',
              })
              return
            }
            const currentSeen = conversation.lastSeenTerminalTurnId
            const currentSeenTurn =
              currentSeen === null || currentSeen === undefined
                ? null
                : turns.find((item) => item.id === currentSeen) ?? null
            if (
              currentSeen !== seen &&
              currentSeenTurn !== null &&
              currentSeenTurn.seq > turn.seq
            ) {
              patch.lastSeenTerminalTurnId = currentSeen
            } else {
              patch.lastSeenTerminalTurnId = seen as Conversation['lastSeenTerminalTurnId']
            }
          }
        }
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
          const current = await store.getConversation(id)
          if (current?.experimentId !== undefined) {
            sendJson(res, 409, {
              error: '实验对话的工作目录由实验固定，不能在这里更换。',
              code: 'experiment_workdir_locked',
            })
            return
          }
          if (body.workDir !== null && typeof body.workDir !== 'string') {
            sendJson(res, 400, { error: 'workDir 只能是字符串或 null' })
            return
          }
          const dir = typeof body.workDir === 'string' ? body.workDir.trim() : ''
          // ★ 明确区分两个意思：`null` = 「让平台分配」，空串 = 调用方搞错了。
          //   收下空串会得到一个"设了但等于没设"的目录。
          if (typeof body.workDir === 'string' && dir === '') {
            sendJson(res, 400, {
              error: 'workDir 不能是空串。要回到平台分配就传 null。',
              code: 'workdir_empty',
            })
            return
          }
          /*
           * ★★ D496：`null` 不再是"记成 null、以后按 id 推导"——那会把它送回
           *   `chat-<对话 id>`（D496 之前的形状），而这个对话本来是另一间屋，
           *   于是"恢复默认"变成了"换了一个谁都不认识的地方"。
           *   现在当场分配一间新的时间戳目录：**平台分配**的意思就是"平台给一间屋"。
           */
          patch.workDir =
            typeof body.workDir === 'string'
              ? dir
              : (await allocateWorkDir({ workRoot, subjectType: 'conversation', now: Date.now() }))
                  .path
        }
        if (body?.pinned !== undefined) {
          if (typeof body.pinned !== 'boolean') {
            sendJson(res, 400, { error: 'pinned 只能是布尔值', code: 'pinned_invalid' })
            return
          }
          if (body.pinned) {
            /*
             * ★ 重复置顶是幂等的：已经置顶就保留原来的时间，避免一次重试
             *   或连点把它顶到别的置顶项前面。
             */
            const current = await store.getConversation(id)
            patch.pinnedAt = current?.pinnedAt ?? Date.now()
          } else {
            patch.pinnedAt = null
          }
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
        const liveTeams = (await store.listTeamStates(conversation.workspaceId)).filter(
          (state) =>
            (state.proposal.status === 'pending' && state.team === null) ||
            state.team?.status === 'active',
        )
        const blockingTeam = liveTeams.find(
          (state) =>
            state.proposal.leadConversationId === id ||
            state.segments.some((segment) => segment.conversationId === id),
        )
        if (blockingTeam) {
          sendJson(res, 409, {
            error: `这个对话正在用于协作「${blockingTeam.proposal.title}」——先结束或取消这次协作，再删除对话。`,
            code: 'conversation_in_team',
          })
          return
        }
        /**
         * ★ 分批第 61 批：删之前**先把工作目录算出来**（对话记录里可能没存 workDir，
         * 走与出 run 时同一个 `resolveWorkDir`），删完再顺手清掉它那份 CODEX_HOME
         * ——那份目录里有 auth.json 的真实 key 副本，实体删了不该留着。
         *
         * ★★ D374：删完之后再清**平台自己写进工作目录的东西**（`.agentdeck/`、
         *   `attachments/`、`material/`、注入物），agent 的产出一个不动；清了之后
         *   如果什么都不剩，那个目录是平台分配的 ⇒ 整个删掉（否则它一定变成 D373
         *   那张孤儿清单里的一行，多一个人工步骤）。
         *
         * ★★ D375：**先算计划、再删、最后照计划清理**——
         *   · 别的对话把这个目录当 workDir ⇒ 一个字节都不动（使用者报的正是这种：
         *     被删的那个对话是"自动分配"的，但那间屋其实是另一个对话的）；
         *   · 使用者自己指定的目录 ⇒ 同样不动。
         */
        const preview = await cleanupPlansOf(conversation)
        const done = await store.deleteConversation(id)
        let cleanup: {
          auto: boolean
          dirs: Array<{
            workDir: string
            dirRemoved: boolean
            removed: string[]
            kept: number
            skipped: string | null
          }>
        } = { auto: preview.auto, dirs: [] }
        if (done) {
          for (const plan of preview.plans) await forgetRuntimeConfig(plan.workDir)
          const dirs = []
          for (const plan of preview.plans) {
            const result = await applyWorkDirCleanup(plan)
            if (result.removed.length > 0 || result.dirRemoved) {
              info(
                `删对话 ${conversation.id} 时清了它的工作目录：` +
                  `删掉 ${result.removed.join('、') || '（无）'}` +
                  (result.dirRemoved
                    ? '，目录整个删掉了'
                    : `，留着 ${String(result.kept.length)} 项产出`),
              )
            }
            dirs.push({
              workDir: result.workDir,
              dirRemoved: result.dirRemoved,
              removed: result.removed,
              kept: result.kept.length,
              skipped: result.skipped,
            })
          }
          cleanup = { auto: preview.auto, dirs }
        }
        // ★ 说清"本来就没有"，而不是回 200 假装删成功：界面据此刷新列表，
        //   而一个静默成功的空操作会让人以为刚才那次点击没生效。
        sendJson(res, done ? 200 : 404, done ? { ok: true, workDirCleanup: cleanup } : { error: '对话不存在' })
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
     *   GET  …/agent-candidates   预检（聊天页打开/刷新对话时按需取）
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
      // ★★ D536：同上——出去的是卡片视图（正文不过网）
      sendJson(res, 200, {
        candidates: (await readAgentCandidates(dir)).map(agentCandidateView),
      })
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
      if (!(await conversationUsesAnySlot(id, ['platform-manager', 'agent-maker']))) {
        sendJson(res, 400, {
          error: '只有「平台管理者」或旧「智能体生成者」的对话能生成智能体',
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
            candidate: agentCandidateView(adopted.candidate),
          })
        } else {
          sendJson(res, 500, { error: adopted.message, code: 'agent_adopt_failed' })
        }
        return
      }
      info(
        `生成智能体「${adopted.agent.name}」（独有技能 ${adopted.exclusiveNames.length} 条、` +
          `subagent 定义 ${adopted.subagentFiles.length} 个）——来源：对话 ${conversation.id.slice(-8)}`,
      )
      // 界面跟着数据走：会话详情里的候选清单要在下一次打开时消失（目录已被收走？不——目录留着，
      // 只是同名会被拒；所以这里不改磁盘，只回结果）
      sendJson(res, 201, {
        agent: adopted.agent,
        exclusiveNames: adopted.exclusiveNames,
        // ★★ D536：随包落下的 subagent 定义（0 条是常态）
        subagentFiles: adopted.subagentFiles,
      })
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
     *   GET  …/workflow-candidates   预检（聊天页打开/刷新对话时按需取）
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
      if (!(await conversationUsesAnySlot(id, ['platform-manager', 'workflow-maker']))) {
        sendJson(res, 400, {
          error: '只有「平台管理者」或旧「编排生成者」的对话能收编排',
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
     *   GET  …/skill-candidates   预检（聊天页打开/刷新对话时按需取）
     *   POST …/skill-adopt        { dir, overwrite?, existingId? } —— 校验 + 落库 + git
     *
     * ⚠️ 只有「技能生成者」的对话能入库（判据是**槽位表**，与智能体生成者/编排生成者同一条）：
     *   别的 agent 往工作目录里放一个同名目录不是"生成技能"，这条接口不替它背书。
     */
    /**
     * ★★ D492：**扫描当前工作目录里的技能**（人点按钮才走这条）。
     *
     * 与上面的 `skill-candidates` 是两件事，**故意分开**：
     *   · 上面那条只读 `skills-draft/`（生成者的产物，每轮自动出现）；
     *   · 这条读**任意位置**（第三方 skill 爱写哪写哪），判据是"目录里有 `SKILL.md`"。
     *
     * 只读：扫描与预检都不写盘。上限撞上了如实带回（`scanned.hitLimit`），
     * 由界面说清"可能还有没扫到的"。
     */
    const skillScanMatch = /^\/api\/conversations\/([^/]+)\/skill-scan$/.exec(path)
    if (req.method === 'GET' && skillScanMatch) {
      const id = skillScanMatch[1] as ConversationId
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
      const scratchDir = join(options.dataDir, 'tmp')
      const scanned = await scanSkillCandidates(dir, { scratchDir }).catch(() => ({
        candidates: [],
        scanned: { dirs: 0, hitLimit: null },
      }))
      sendJson(res, 200, scanned)
      return
    }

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
      sendJson(res, 200, {
        candidates: await readSkillCandidates(dir, { scratchDir: join(options.dataDir, 'tmp') }),
      })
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
      const body = (await readJsonBody(req)) as {
        dir?: unknown
        path?: unknown
        via?: unknown
        overwrite?: unknown
        existingId?: unknown
      }
      /*
       * ★★ D492：两条来源，**门槛不同是有理由的**：
       *   · `draft`（`skills-draft/`，生成者的产物）：仍然只认「技能生成者」的对话——
       *     平台不替 agent 背书；
       *   · `scan`（人点「扫描当前目录」发现的）：**不查 drafter**——扫描与收进都是
       *     **使用者的动作**，理由不成立；校验与机械定检照旧全跑。
       */
      const via: 'draft' | 'scan' = body?.via === 'scan' ? 'scan' : 'draft'
      if (via === 'draft') {
        if (!(await conversationUsesAnySlot(id, ['platform-manager', 'drafter']))) {
          sendJson(res, 400, {
            error: '只有「平台管理者」或旧「技能生成者」的对话能收技能',
            code: 'skill_adopt_not_maker',
          })
          return
        }
      }
      const dirName = typeof body?.dir === 'string' ? body.dir : ''
      const pathName = typeof body?.path === 'string' ? body.path : ''
      if (via === 'scan' && pathName.trim() === '') {
        sendJson(res, 400, {
          error: '需要 path（扫描到的技能目录，相对工作目录）',
          code: 'skill_candidate_required',
        })
        return
      }
      if (via === 'draft' && dirName.trim() === '') {
        sendJson(res, 400, { error: '需要 dir（候选目录名）', code: 'skill_candidate_required' })
        return
      }
      const workDir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      const candidate =
        via === 'scan'
          ? await readSkillCandidateAtPath(workDir, pathName)
          : await readSkillCandidate(workDir, dirName)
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
        ...(via === 'scan' ? { path: pathName, via: 'scan' as const } : { dir: dirName }),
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

    /*
     * 平台管理者（统一生成）：触发器候选 → 采纳为停用触发器。
     *
     *   GET  …/trigger-candidates   预检（聊天页打开/刷新对话时按需取）
     *   POST …/trigger-adopt        { dir } —— 重新校验并走统一创建路径
     *
     * 草稿里的 enabled 一律忽略：采纳只创建对象，启用仍由用户明确操作。
     */
    const triggerCandidatesMatch = /^\/api\/conversations\/([^/]+)\/trigger-candidates$/.exec(path)
    if (req.method === 'GET' && triggerCandidatesMatch) {
      const id = triggerCandidatesMatch[1] as ConversationId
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
      const candidates = await readTriggerCandidates(dir)
      sendJson(res, 200, { candidates: candidates.map(triggerCandidateView) })
      return
    }

    const triggerAdoptMatch = /^\/api\/conversations\/([^/]+)\/trigger-adopt$/.exec(path)
    if (req.method === 'POST' && triggerAdoptMatch) {
      const id = triggerAdoptMatch[1] as ConversationId
      const conversation = await store.getConversation(id)
      if (!conversation || conversation.workspaceId !== workspaceId) {
        sendJson(res, 404, { error: '对话不存在' })
        return
      }
      if (!(await conversationUsesAnySlot(id, ['platform-manager']))) {
        sendJson(res, 400, {
          error: '只有「平台管理者」的对话能采纳触发器草稿',
          code: 'trigger_adopt_not_manager',
        })
        return
      }
      const body = (await readJsonBody(req)) as { dir?: unknown }
      const dirName = typeof body?.dir === 'string' ? body.dir : ''
      if (dirName.trim() === '') {
        sendJson(res, 400, {
          error: '需要 dir（候选目录名）',
          code: 'trigger_candidate_required',
        })
        return
      }
      const workDir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      const candidate = await readTriggerCandidate(workDir, dirName)
      const draft = candidate.draft
      if (draft === null || candidate.problems.some((problem) => problem.level === 'error')) {
        sendJson(res, 400, {
          error: '这条触发器草稿还收不了',
          code: 'trigger_candidate_invalid',
          problems: candidate.problems,
          candidate: triggerCandidateView(candidate),
        })
        return
      }
      const installed = await triggerServiceStore.installPackage(
        draft.packageDir,
        { enabled: false },
        { replace: triggerServiceStore.get(draft.manifest.id) !== null },
      )
      if (installed.updated && triggerServiceRuntime !== null) {
        await triggerServiceRuntime.restart(installed.service.id, '服务包已更新')
      }
      sendJson(res, installed.updated ? 200 : 201, {
        service: triggerServicePayload(installed.service, false),
        updated: installed.updated,
      })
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
      const body = (await readJsonBody(req)) as { text?: unknown; attachments?: unknown }
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      if (text === '') {
        sendJson(res, 400, { error: '缺少 text', code: 'text_required' })
        return
      }
      /*
       * ★★ D337：这一轮**新加的附件**（引用对话 / 文件 / 目录）。
       *
       * 内容早就在 attach 那一刻落好了（`POST …/attachments`），这里只收**路径**并校验：
       *   ① 形状（kind / files）；② **每一条都真的在 `attachments/` 下且在盘上存在**。
       *
       * 为什么必须校验：不校验的话客户端能写任意路径进记录，而第 ④ 块会把它当成
       * "这一轮带的料"交给模型——那等于开了一个"让模型去读任意文件"的口子。
       */
      const turnDir = resolveWorkDir({
        requested: conversation.workDir,
        subject: { type: 'conversation', id: conversation.id },
        fallbackId: conversation.id,
        workRoot,
      }).path
      const attached = await verifyAttachments(turnDir, body?.attachments)
      if (attached.ok !== true) {
        sendJson(res, 400, { error: attached.error, code: attached.code })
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
      const experiment =
        conversation.experimentId === undefined
          ? null
          : experimentStore.get(conversation.experimentId)
      const out = await teamService.withConversationWrite(conversation.id, () =>
        submitChatTurn(
          store,
          executor,
          conversation,
          agent,
          text,
          Date.now(),
          workRoot,
          {
            dataDir: options.dataDir,
            // ★ D337：这一轮的附件（已在上面的 `verifyAttachments` 校验过）
            attachments: attached.attachments,
            ...(experiment === null
              ? {}
              : {
                  experiment: {
                    id: experiment.id,
                    status: experiment.status,
                    flowVersion: experiment.flowVersions.at(-1)?.version ?? null,
                  },
                }),
            // ★ D273：现场清单/资料写失败要说得出来（静默失败是本仓库最防的一类）
            log: { info: (m) => info(m), warn: (m) => warn(m) },
          },
        ),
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
        const snapshot = await readMemoryAnalysisSnapshot(tidyDir, run.id)
        if (!isTerminalRunStatus(run.status)) {
          sendJson(res, 200, {
            status: run.status,
            candidates: null,
            dropped: [],
            parsed: false,
            directions: snapshot?.directions ?? null,
            focus: snapshot?.focus ?? null,
            summary: snapshot?.evidence.summary ?? null,
          })
          return
        }
        /**
         * 核对出处要用**人说过的话**（分批第 244 批）：候选里 `from` 那段原话必须能在
         * 某一句人的发言里找到，否则标成"对不上"（界面默认不勾）。
         */
        const liveHumanTexts = (await store.listChatTurns(conversationId))
          .map(humanTextOf)
          .filter((text): text is string => text !== null)
        const humanTexts = snapshot
          ? snapshot.evidence.items.filter((item) => item.source === 'human').map((item) => item.text)
          : liveHumanTexts
        /**
         * ★ 分批第 248 批：把**这段对话的对象**（标题）也交给解析器——候选正文里出现了
         *   标题里的专名，就标成"只对这次成立"（界面默认不勾）。
         *   使用者两次打回的都是这种：调研 Distilly 的对话里整理出「Distilly 本体就是一个 Skill」。
         */
        // ★ D281：终稿是功能数据（结果摘要）——`messages` 只剩下面 `transcript` 那份全文要用
        const parsed = parseTidyOutput(
          (await finalTextOf(run.id)) ?? '',
          humanTexts,
          snapshot?.subjectTexts ?? [conversation.title, ...liveHumanTexts.slice(0, 1)],
          snapshot === null
            ? {}
            : { directions: snapshot.directions, evidence: snapshot.evidence.items },
        )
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
          directions: snapshot?.directions ?? null,
          focus: snapshot?.focus ?? null,
          summary: snapshot?.evidence.summary ?? null,
        })
        return
      }

      if (req.method === 'GET' && tidyRunId === null) {
        if (!memoryEnabledOf(await store.getAgentById(conversation.agentId))) {
          sendJson(res, 409, { error: MEMORY_DISABLED_MESSAGE, code: 'memory_disabled' })
          return
        }
        const owner = await store.getAgentById(conversation.agentId)
        const existing = owner ? await listActiveMemory(store, workspaceId, owner.id) : []
        const evidence = await collectConversationTidyEvidence(
          store,
          await store.listChatTurns(conversationId),
          existing.length,
        )
        sendJson(res, 200, {
          directions: [...DEFAULT_MEMORY_DIRECTIONS],
          focusMaxChars: MEMORY_FOCUS_MAX_CHARS,
          summary: evidence.summary,
        })
        return
      }

      if (req.method !== 'POST' || tidyRunId !== null) {
        sendJson(res, 405, {
          error: '这个地址只接受 GET 或 POST（读结果用 GET .../memory-tidy/<runId>）',
        })
        return
      }

      const request = parseMemoryDirectionRequest(await readJsonBody(req))
      if (!request.ok) {
        sendJson(res, 400, { error: request.error, code: request.code })
        return
      }
      const { directions, focus } = request.value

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

      await withMemoryAnalysisStart(`tidy:${conversationId}`, async () => {
        const owner = await store.getAgentById(conversation.agentId)
        const existing = owner ? await listActiveMemory(store, workspaceId, owner.id) : []

        // 相同参数重复提交 ⇒ 复用；方向和重点不同 ⇒ 不拿旧运行冒充这次请求。
        const all = await store.listRuns({ workspaceId, limit: 5_000 })
        const running = all.items.find(
          (r) =>
            r.subject.type === 'memory-tidy' &&
            r.subject.id === (conversationId as string) &&
            !isTerminalRunStatus(r.status),
        )
        if (running) {
          const snapshot = await readMemoryAnalysisSnapshot(tidyDir, running.id)
          if (snapshot === null) {
            sendJson(res, 409, {
              error: '已有一条旧版分析正在运行，无法确认它的方向和重点；等它完成后再开始。',
              code: 'memory_analysis_busy',
            })
            return
          }
          if (!sameMemoryAnalysisRequest(snapshot, directions, focus)) {
            sendJson(res, 409, {
              error: '已有一次方向或重点不同的分析在运行；请等它完成，或按它原来的设置查看结果。',
              code: 'memory_analysis_busy',
            })
            return
          }
          sendJson(res, 200, {
            tidyRunId: running.id,
            reused: true,
            directions: snapshot.directions,
            focus: snapshot.focus,
            summary: snapshot.evidence.summary,
          })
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
        const humanTurns = turns.filter(isHumanChatTurn)
        const tidyTurns = []
        for (const turn of humanTurns) {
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
        const evidence = await collectConversationTidyEvidence(store, turns, existing.length)
        await mkdir(tidyDir, { recursive: true })
        await writeFile(join(tidyDir, MEMORY_TRANSCRIPT_FILE), transcript.text, 'utf8')
        await writeFile(
          join(tidyDir, MEMORY_EVIDENCE_FILE),
          renderTidyEvidence(evidence, directions, focus),
          'utf8',
        )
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
          renderExistingMemory(existing),
          'utf8',
        )

        const newRunId = ulid() as RunId
        await writeMemoryAnalysisSnapshot(tidyDir, newRunId, {
          version: 1,
          directions,
          focus,
          evidence,
          subjectTexts: [
            conversation.title,
            ...humanTurns.slice(0, 1).map((turn) => turn.userText),
          ].map(
            redactSecrets,
          ),
          createdAt: Date.now(),
        })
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
          prompt: buildTidyPrompt({ directions, focus }),
          workDir: tidyDir,
          limits: { maxTurns: null, timeoutMs: null },
          // `null` = 这一次明确不自动审（整理不是任务，没有什么可审的）
          /*
           * ⚠️ 2026-11（D125）：这里原来是 `reviewerAgentId: null`（"这一次明确不自动审"，
           *   协议三态里那一个）。审核 run 退场 ⇒ 没有任何自动审核会被派生，这条声明不再需要。
           */
        }, 'internal')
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
          directions,
          focus,
          summary: evidence.summary,
        })
      })
      return
    }

  /** 提交 run 的统一校验与提交：只返回结果、不写 HTTP。 */
  function triggerServiceJsonObject(raw: unknown): Record<string, unknown> {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TriggerServiceValidationError('请求体必须是 JSON 对象')
    }
    return raw as Record<string, unknown>
  }

  function triggerServiceHeader(req: IncomingMessage, name: string): string | null {
    const value = req.headers[name.toLowerCase()]
    return Array.isArray(value) ? value[0] ?? null : value ?? null
  }

  function serviceRuntimeView(serviceId: string) {
    return triggerServiceRuntime?.get(serviceId) ?? {
      serviceId,
      state: 'stopped' as const,
      runId: null,
      pid: null,
      startedAt: null,
      lastHeartbeatAt: null,
      lastCheckCompletedAt: null,
      nextCheckAt: null,
      reportedState: null,
      message: null,
      metrics: {},
      missedHeartbeats: 0,
      restartCount: 0,
      consecutiveStartFailures: 0,
      nextRestartAt: null,
      lastExitCode: null,
      lastError: null,
      logTail: '',
    }
  }

  function triggerServicePayload(service: TriggerService, includeDeliveries: boolean) {
    const deliveries = triggerServiceStore.listDeliveries(service.id)
    const latestDelivery = deliveries[0]
    const runtime = serviceRuntimeView(service.id)
    return {
      ...service,
      runtime,
      lastDeliveryAt: latestDelivery?.receivedAt ?? null,
      recentError:
        service.migrationError
          ?? (latestDelivery?.state === 'failed'
          ? latestDelivery.error ?? '最近一次投递失败'
          : runtime.lastError),
      ...(includeDeliveries ? { deliveries: deliveries.slice(0, 100) } : {}),
    }
  }

  function serviceAuthorization(req: IncomingMessage, serviceId: string) {
    const runtime = triggerServiceRuntime
    if (runtime === null) {
      return {
        ok: false as const,
        status: 409 as const,
        code: 'service_unavailable' as const,
        error: '触发服务运行时尚未就绪',
      }
    }
    const authorization = triggerServiceHeader(req, 'authorization') ?? ''
    if (!authorization.startsWith('Bearer ')) {
      return {
        ok: false as const,
        status: 401 as const,
        code: 'unauthorized' as const,
        error: '缺少服务运行 token',
      }
    }
    const runId = triggerServiceHeader(req, 'x-agentdeck-run-id')
    if (runId === null || runId.trim() === '') {
      return {
        ok: false as const,
        status: 409 as const,
        code: 'stale_run' as const,
        error: '缺少 X-AgentDeck-Run-Id',
      }
    }
    return runtime.authorize(serviceId, authorization.slice('Bearer '.length), runId)
  }

  async function resolveTriggerAgentSelection(agentId: string) {
    const agent = await store.getAgentById(agentId as AgentId)
    if (agent === null || !canBeDispatched(agent)) {
      return {
        ok: false as const,
        status: 409 as const,
        code: 'agent_unavailable' as const,
        error: `触发请求指定的智能体「${agentId}」不存在或不可派发`,
      }
    }
    return {
      ok: true as const,
      agentId: agent.id,
      agentName: agent.name,
    }
  }

  function triggerServiceRequestWorkDir(requested: string | undefined): string | null {
    if (requested === undefined) return null
    const normalized = normalizePathInput(requested.trim())
    if (!isAbsolutePathInput(normalized)) {
      throw new TriggerServiceValidationError('execution.workDir 必须是完整绝对路径')
    }
    return resolvePathInput(normalized)
  }

  function triggerServiceWorkDirConflict(
    requested: string | undefined,
    existing: string | null,
  ): boolean {
    if (requested === undefined || existing === null) return false
    return triggerServiceRequestWorkDir(requested) !== resolvePathInput(existing)
  }

  async function triggerIssueHasActiveRun(issueId: Issue['id']): Promise<boolean> {
    for (const run of await listAllRuns(store, workspaceId)) {
      if (!isTerminalRunStatus(run.status) && await runBelongsToIssue(store, run, issueId)) return true
    }
    return false
  }

  async function drainTriggerServiceDelivery(deliveryId: string): Promise<void> {
    const initial = triggerServiceStore.listQueuedDeliveries().find((item) => item.id === deliveryId)
    if (initial === undefined) return
    await withTriggerLock('trigger-service-dispatch:global', async () => {
      const queued = triggerServiceStore.listQueuedDeliveries().find((item) => item.id === deliveryId)
      if (queued === undefined) return
      const service = triggerServiceStore.get(queued.serviceId)
      if (service === null || !service.enabled) {
        await triggerServiceStore.updateDelivery(queued.serviceId, queued.id, {
          state: 'failed',
          error: '触发服务已停用',
          queueReason: null,
        })
        return
      }
      const selected = await resolveTriggerAgentSelection(queued.request.execution?.agentId ?? queued.agentId)
      if (!selected.ok) {
        await triggerServiceStore.updateDelivery(queued.serviceId, queued.id, {
          state: 'failed',
          error: selected.error,
          queueReason: null,
        })
        return
      }
      const limit = (await readWorkspaceSettings(store, workspaceId)).triggerMaxConcurrentRuns
      let active = 0
      for (const item of triggerServiceStore.listAcceptedDeliveries()) {
        if (item.id === queued.id || item.runId === null) continue
        const run = await store.getRun(item.runId)
        if (run !== null && !isTerminalRunStatus(run.status)) active += 1
        if (active >= limit) break
      }
      if (active >= limit) {
        if (queued.request.execution?.whenBusy === 'skip') {
          await triggerServiceStore.updateDelivery(service.id, queued.id, {
            state: 'skipped',
            error: null,
            queueReason: null,
            skipReason: `全局触发并发上限 ${limit} 已满，按触发请求策略跳过`,
          })
          return
        }
        await triggerServiceStore.updateDelivery(service.id, queued.id, {
          queueReason: `全局触发并发上限 ${limit} 已满，等待空闲执行位`,
        })
        return
      }
      const agent = await store.getAgentById(selected.agentId as AgentId)
      if (agent === null) return
      const now = Date.now()
      let issue = queued.issueId === null ? null : await store.getIssue(queued.issueId as Issue['id'])
      const taskKey = queued.request.taskKey
      let taskLink = taskKey === undefined
        ? null
        : triggerServiceStore.getTaskLink(service.id, workspaceId, taskKey)
      if (taskLink !== null) {
        issue = await store.getIssue(taskLink.issueId as Issue['id'])
      }
      if (taskLink !== null && (issue === null || issue.workspaceId !== workspaceId)) {
        await triggerServiceStore.deleteTaskLink(service.id, workspaceId, taskKey!)
        taskLink = null
        issue = null
      }
      if (
        taskKey !== undefined
        && issue !== null
        && triggerServiceWorkDirConflict(queued.request.execution?.workDir, issue.workDir)
      ) {
        await triggerServiceStore.updateDelivery(service.id, queued.id, {
          state: 'failed',
          issueId: issue.id,
          error: `task_workdir_mismatch：任务 ${issue.id} 已固定工作目录 ${issue.workDir}`,
          queueReason: null,
          skipReason: null,
        })
        return
      }
      if (taskKey !== undefined && issue !== null && await triggerIssueHasActiveRun(issue.id)) {
        if (queued.request.execution?.whenBusy === 'skip') {
          await triggerServiceStore.updateDelivery(service.id, queued.id, {
            state: 'skipped',
            issueId: issue.id,
            error: null,
            queueReason: null,
            skipReason: '该任务仍有运行，按触发请求策略跳过',
          })
          return
        }
        await triggerServiceStore.updateDelivery(service.id, queued.id, {
          issueId: issue.id,
          queueReason: '该任务仍有运行，等待上一轮结束',
          skipReason: null,
        })
        return
      }
      let workDir: string
      try {
        workDir = issue?.workDir
          ?? triggerServiceRequestWorkDir(queued.request.execution?.workDir)
          ?? await issueWorkDirFor(null, now)
        await mkdir(workDir, { recursive: true })
      } catch (error) {
        await triggerServiceStore.updateDelivery(service.id, queued.id, {
          state: 'failed',
          error: error instanceof Error ? error.message : String(error),
          queueReason: null,
        })
        return
      }
      const runId = queued.runId ?? (ulid() as RunId)
      if (issue === null) {
        issue = {
          id: ulid() as Issue['id'],
          workspaceId,
          title: queued.request.title.slice(0, 500),
          description: queued.request.task,
          status: 'todo',
          priority: 'none',
          assignee: { type: 'agent', id: agent.id },
          labels: [],
          createdAt: now,
          updatedAt: now,
          source: {
            kind: 'service',
            serviceId: service.id,
            serviceName: service.manifest.name,
          },
          workDir,
          lastSeenExecuteRunId: null,
          confirmedExecuteRunId: null,
          confirmedAt: null,
        }
        await store.insertIssue(issue)
      }
      if (taskKey !== undefined) {
        await triggerServiceStore.saveTaskLink(service.id, {
          workspaceId,
          taskKey,
          issueId: issue.id,
          workDir,
          createdAt: taskLink?.createdAt ?? now,
          updatedAt: now,
        })
      }
      if (
        issue.assignee === null
        || issue.assignee.type !== 'agent'
        || issue.assignee.id !== agent.id
      ) {
        await store.transitionIssue(issue.id, issue.status, issue.status, {
          assignee: { type: 'agent', id: agent.id },
        })
      }
      await triggerServiceStore.updateDelivery(service.id, queued.id, {
        issueId: issue.id,
        runId,
        attempts: queued.attempts + 1,
        queueReason: null,
        skipReason: null,
        error: null,
      })
      const submitted = await submitRunRequest({
        runId,
        kind: 'execute',
        agentRef: { id: agent.id, name: agent.name, instructions: agent.instructions },
        subject: { type: 'issue', id: issue.id },
        prompt: queued.request.task,
        workDir,
        limits: { maxTurns: null, timeoutMs: null },
      }, 'service')
      if (submitted.status >= 200 && submitted.status < 300) {
        await triggerServiceStore.updateDelivery(service.id, queued.id, {
          state: 'accepted',
          issueId: issue.id,
          runId,
          error: null,
          queueReason: null,
          skipReason: null,
        })
        return
      }
      await triggerServiceStore.updateDelivery(service.id, queued.id, {
        state: submitted.status === 429 ? 'queued' : 'failed',
        issueId: issue.id,
        runId,
        error: submitted.status === 429 ? null : `提交失败（${submitted.status}）：${extractSubmitError(submitted.body)}`,
        queueReason: submitted.status === 429 ? '平台当前没有执行位，等待重试' : null,
        skipReason: null,
      })
    })
  }

  async function drainTriggerServiceDeliveries(): Promise<void> {
    if (triggersClosing) return
    if (triggerServiceDrainRunning) {
      triggerServiceDrainRequested = true
      return
    }
    triggerServiceDrainRunning = true
    try {
      do {
        triggerServiceDrainRequested = false
        for (const delivery of triggerServiceStore.listQueuedDeliveries()) {
          await drainTriggerServiceDelivery(delivery.id).catch((error: unknown) => {
            warn(`触发服务投递 ${delivery.id} 派发失败：${String(error)}`)
          })
        }
      } while (triggerServiceDrainRequested && !triggersClosing)
    } finally {
      triggerServiceDrainRunning = false
    }
  }

  async function handleTriggerServiceRoutes(
    req: IncomingMessage,
    res: ServerResponse,
    requestPath: string,
    url: URL,
  ): Promise<void> {
    try {
      if (requestPath === '/api/trigger-services') {
        if (req.method === 'GET') {
          return sendJson(res, 200, {
            services: triggerServiceStore.list().map((service) => triggerServicePayload(service, false)),
          })
        }
        if (req.method === 'PATCH') {
          const body = triggerServiceJsonObject(await readJsonBody(req))
          const extra = Object.keys(body).filter((key) => key !== 'enabled')
          if (extra.length > 0) {
            return sendJson(res, 400, { error: `不支持更新字段：${extra.join('、')}` })
          }
          if (typeof body['enabled'] !== 'boolean') {
            return sendJson(res, 400, { error: 'enabled 必须是布尔值' })
          }
          const enabled = body['enabled']
          await triggerServiceStore.setAllEnabled(enabled)
          if (triggerServiceRuntime !== null) await triggerServiceRuntime.sync()
          return sendJson(res, 200, {
            services: triggerServiceStore.list().map((service) => triggerServicePayload(service, false)),
          })
        }
        return sendJson(res, 405, { error: '这个地址只接受 GET 或 PATCH' })
      }
      const match = /^\/api\/trigger-services\/([^/]+)(?:\/(heartbeat|requests|restart|rollback|dependencies\/install))?$/.exec(requestPath)
      if (match === null) return sendJson(res, 404, { error: '未知的触发服务路径' })
      const serviceId = decodeURIComponent(match[1]!)
      const action = match[2]
      const service = triggerServiceStore.get(serviceId)
      if (service === null) return sendJson(res, 404, { error: '触发服务不存在' })

      if (req.method === 'GET' && action === undefined) {
        return sendJson(res, 200, triggerServicePayload(service, true))
      }
      if (action === 'dependencies/install') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: '这个操作只接受 POST' })
        if (service.environment.dependencyFile === null) {
          return sendJson(res, 409, { code: 'no_dependencies', error: '这个服务没有声明需要安装的依赖' })
        }
        if (triggerServiceDependencies === null) {
          return sendJson(res, 503, { error: '触发服务依赖管理尚未就绪' })
        }
        const wasEnabled = service.enabled
        if (wasEnabled) await triggerServiceStore.patchService(serviceId, { enabled: false })
        if (triggerServiceRuntime !== null) await triggerServiceRuntime.stop(serviceId)
        try {
          await triggerServiceDependencies.install(serviceId, { force: true })
          if (wasEnabled) {
            await triggerServiceStore.patchService(serviceId, { enabled: true })
            if (triggerServiceRuntime !== null) {
              await triggerServiceRuntime.restart(serviceId, '依赖安装完成，重新启动服务')
            }
          }
          return sendJson(res, 200, triggerServicePayload(triggerServiceStore.get(serviceId)!, true))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (triggerServiceRuntime !== null) await triggerServiceRuntime.sync()
          return sendJson(res, 422, {
            code: 'dependency_install_failed',
            error: message,
            service: triggerServicePayload(triggerServiceStore.get(serviceId)!, true),
          })
        }
      }
      if (req.method === 'DELETE' && action === undefined) {
        if (triggerServiceRuntime !== null) await triggerServiceRuntime.stop(serviceId)
        await triggerServiceStore.removeService(serviceId)
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'PATCH' && action === undefined) {
        const body = triggerServiceJsonObject(await readJsonBody(req))
        const allowed = new Set(['enabled', 'config', 'rollback'])
        const extra = Object.keys(body).filter((key) => !allowed.has(key))
        if (extra.length > 0) {
          return sendJson(res, 400, { error: `不支持更新字段：${extra.join('、')}` })
        }
        const patch: Parameters<TriggerServiceStore['patchService']>[1] = {
          ...(body['enabled'] === undefined ? {} : { enabled: body['enabled'] as boolean }),
          ...(body['config'] === undefined ? {} : { config: body['config'] }),
          ...(body['rollback'] === true ? { rollback: true } : {}),
        }
        await triggerServiceStore.patchService(serviceId, patch)
        if (triggerServiceRuntime !== null) {
          if (body['config'] !== undefined || body['rollback'] === true) {
            await triggerServiceRuntime.restart(serviceId, '配置已保存，服务已重启')
          } else {
            await triggerServiceRuntime.sync()
          }
        }
        return sendJson(res, 200, triggerServicePayload(triggerServiceStore.get(serviceId)!, true))
      }

      if (action === 'heartbeat') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: '心跳只接受 POST' })
        const authorized = serviceAuthorization(req, serviceId)
        if (!authorized.ok) return sendJson(res, authorized.status, { code: authorized.code, error: authorized.error })
        const token = (triggerServiceHeader(req, 'authorization') ?? '').slice('Bearer '.length)
        const runId = triggerServiceHeader(req, 'x-agentdeck-run-id') ?? ''
        const result = triggerServiceRuntime!.heartbeat(serviceId, token, runId, await readJsonBody(req))
        return result.ok
          ? sendJson(res, 200, { ok: true, runtime: result.view })
          : sendJson(res, result.status, { code: result.code, error: result.error })
      }

      if (action === 'requests') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: '触发请求只接受 POST' })
        const authorized = serviceAuthorization(req, serviceId)
        if (!authorized.ok) return sendJson(res, authorized.status, { code: authorized.code, error: authorized.error })
        let protocol: ReturnType<typeof triggerServiceProtocol>
        try {
          protocol = triggerServiceProtocol(authorized.protocolVersion)
        } catch (error) {
          return sendJson(res, 409, {
            code: 'unsupported_protocol',
            error: error instanceof Error ? error.message : String(error),
          })
        }
        const parsed = protocol.parseRequest(await readJsonBody(req))
        if (!parsed.ok) return sendJson(res, 422, { code: 'invalid_request', error: parsed.error })
        const request = parsed.value
        const idempotencyKey = triggerServiceHeader(req, 'idempotency-key')
        if (idempotencyKey === null || idempotencyKey.trim() === '' || idempotencyKey !== request.requestId) {
          return sendJson(res, 422, {
            code: 'invalid_request',
            error: 'Idempotency-Key 必须存在且与 requestId 相同',
          })
        }
        const existing = triggerServiceStore.findDelivery(serviceId, request.requestId)
        if (existing !== null) {
          return sendJson(res, 200, protocol.encodeResponse(existing, true))
        }
        if (!service.enabled) {
          return sendJson(res, 409, { code: 'service_disabled', error: '触发服务已停用' })
        }
        if (request.taskKey !== undefined && request.execution.workDir !== undefined) {
          const taskLink = triggerServiceStore.getTaskLink(serviceId, workspaceId, request.taskKey)
          if (taskLink !== null) {
            const linkedIssue = await store.getIssue(taskLink.issueId as Issue['id'])
            if (linkedIssue === null || linkedIssue.workspaceId !== workspaceId) {
              await triggerServiceStore.deleteTaskLink(serviceId, workspaceId, request.taskKey)
            } else if (triggerServiceWorkDirConflict(request.execution.workDir, linkedIssue.workDir)) {
              return sendJson(res, 409, {
                code: 'task_workdir_mismatch',
                error: `taskKey 对应的任务已固定工作目录 ${linkedIssue.workDir}`,
              })
            }
          }
        }
        const selected = await resolveTriggerAgentSelection(request.execution.agentId)
        if (!selected.ok) {
          return sendJson(res, selected.status, { code: selected.code, error: selected.error })
        }
        const delivery = await triggerServiceStore.appendDelivery({
          serviceId,
          request,
          idempotencyKey,
          agentId: selected.agentId,
          agentName: selected.agentName,
        })
        await drainTriggerServiceDelivery(delivery.id)
        const fresh = triggerServiceStore.getDelivery(serviceId, delivery.id) ?? delivery
        if (fresh.state === 'failed' && fresh.error?.startsWith('task_workdir_mismatch：')) {
          return sendJson(res, 409, {
            code: 'task_workdir_mismatch',
            error: fresh.error.replace(/^task_workdir_mismatch：/, ''),
          })
        }
        return sendJson(res, 202, protocol.encodeResponse(fresh))
      }

      if (action === 'restart' || action === 'rollback') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: '这个操作只接受 POST' })
        if (action === 'rollback') {
          await triggerServiceStore.patchService(serviceId, { rollback: true })
        }
        if (triggerServiceRuntime !== null) {
          await triggerServiceRuntime.restart(serviceId, action === 'rollback' ? '配置已回滚，服务已重启' : '手动重启服务')
        }
        return sendJson(res, 200, triggerServicePayload(triggerServiceStore.get(serviceId)!, true))
      }

      return sendJson(res, 405, { error: '不支持的方法' })
    } catch (error) {
      if (error instanceof TriggerServiceValidationError) {
        return sendJson(res, 422, { code: 'invalid_request', error: error.message })
      }
      return sendJson(res, 500, { error: `触发服务操作失败：${error instanceof Error ? error.message : String(error)}` })
    }
  }

  async function startExperimentAgentRun(input: {
    experimentId: string
    executionId: string
    agentId: string
    task: string
    workDir: string
  }): Promise<{ runId: string }> {
    const agent = await store.getAgentById(input.agentId as Agent['id'])
    if (agent === null) throw new Error(`智能体不存在：${input.agentId}`)
    if (!canBeDispatched(agent)) throw new Error(`「${agent.name}」不能执行智能体运行`)
    const now = Date.now()
    const issueId = ulid() as Issue['id']
    const runId = ulid() as RunId
    const issue: Issue = {
      id: issueId,
      workspaceId,
      title: `实验运行 · ${agent.name}`,
      description: input.task,
      status: 'todo',
      priority: 'none',
      assignee: { type: 'agent', id: agent.id },
      labels: [],
      createdAt: now,
      updatedAt: now,
      source: null,
      workDir: input.workDir,
      lastSeenExecuteRunId: null,
      confirmedExecuteRunId: null,
      confirmedAt: null,
    }
    await store.insertIssue(issue)
    const submitted = await submitRunRequest({
      runId,
      kind: 'execute',
      agentRef: {
        id: agent.id,
        name: agent.name,
        instructions: agent.instructions ?? '',
      },
      subject: { type: 'issue', id: issueId },
      prompt: input.task,
      workDir: input.workDir,
      limits: { maxTurns: null, timeoutMs: null },
    }, 'api')
    if (submitted.status !== 202) {
      throw new Error(`智能体运行提交失败：${extractSubmitError(submitted.body)}`)
    }
    return { runId }
  }

  async function inspectExperimentAgentRun(runId: string): Promise<{
    state: 'queued' | 'running' | 'completed' | 'failed'
    output?: string
    error?: string
  }> {
    const run = await store.getRun(runId as RunId)
    if (run === null) return { state: 'failed', error: '智能体运行不存在' }
    if (run.status === 'completed') {
      return { state: 'completed', output: (await finalTextOf(run.id)) ?? '' }
    }
    if (run.status === 'failed' || run.status === 'cancelled') {
      return {
        state: 'failed',
        error: run.failureMessage ?? run.failureReason ?? `运行状态：${run.status}`,
      }
    }
    if (run.status === 'deferred' || run.status === 'queued') return { state: 'queued' }
    return { state: 'running' }
  }

  async function submitRunRequest(
    body: SubmitRunRequest,
    trigger: RunTrigger,
  ): Promise<{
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
      const outcome = await executor.submit({ ...body, skills: resolvedSkills }, trigger)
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

  /** 找到这条触发器某个线程绑定的任务；旧记录只为定时任务的默认线程兜底。 */
  async function boundIssueForTrigger(s: Schedule, threadId: string): Promise<Issue | null> {
    let taskId: string | null = null
    try {
      taskId = (await readThreadBinding(options.dataDir, s.id, threadId))?.taskId ?? null
    } catch (err) {
      warn(`触发器 ${s.id} 的线程绑定读不出来：${String(err)}`)
    }
    if (threadId === 'default') {
      taskId ??= s.records.find((record) => record.issueId !== null)?.issueId ?? null
    }
    if (taskId === null) return null
    const issue = await store.getIssue(taskId as Issue['id'])
    return issue && issue.workspaceId === workspaceId ? issue : null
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
  interface TriggerFireResult {
    status: 'triggered' | 'queued' | 'skipped' | 'failed'
    issueId: string | null
    runId: RunId | null
    workflowRunId: string | null
  }

  function triggerResult(
    status: TriggerFireResult['status'],
    values: Partial<Pick<TriggerFireResult, 'issueId' | 'runId' | 'workflowRunId'>> = {},
  ): TriggerFireResult {
    return {
      status,
      issueId: values.issueId ?? null,
      runId: values.runId ?? null,
      workflowRunId: values.workflowRunId ?? null,
    }
  }

  function triggerEventRecordFields(
    event: TriggerEvent | undefined,
    source: TriggerSource['kind'],
    dispatchStartedAt: number,
    attempt = 1,
  ): Partial<Pick<ScheduleRecord, 'eventId' | 'eventType' | 'correlationKey' | 'trace'>> {
    const trace: TriggerTrace = {
      ...(event?.trace ?? {}),
      source,
      receivedAt: event?.receivedAt ?? dispatchStartedAt,
      attempt,
      dispatchDurationMs: Math.max(0, Date.now() - dispatchStartedAt),
    }
    if (event === undefined) return { trace }
    return {
      eventId: event.id,
      eventType: event.type,
      ...(event.correlationKey !== undefined ? { correlationKey: event.correlationKey } : {}),
      trace,
    }
  }

  async function triggerThreadBusy(
    s: Schedule,
    threadId: string,
    binding: Awaited<ReturnType<typeof readThreadBinding>>,
  ): Promise<{ busy: boolean; lastRun: Run | null }> {
    const candidates = new Set<string>()
    if (binding?.lastRunId) candidates.add(binding.lastRunId)
    const recordIssueId = s.records.find((record) => record.issueId !== null)?.issueId ?? null
    if (threadId === 'default' && s.lastRunId) candidates.add(s.lastRunId)

    if (s.executorType === 'workflow') {
      for (const workflowRunId of candidates) {
        const run = workflowRuns.find((item) => item.id === workflowRunId)
        if (
          run &&
          run.status !== 'done' &&
          run.status !== 'failed'
        ) {
          return { busy: true, lastRun: null }
        }
      }
      const taskId = binding?.taskId ?? (threadId === 'default' ? recordIssueId : null)
      if (taskId) {
        const run = [...workflowRuns]
          .reverse()
          .find(
            (item) =>
              item.issueId === taskId &&
              item.status !== 'done' &&
              item.status !== 'failed',
          )
        if (run) return { busy: true, lastRun: null }
      }
      return { busy: false, lastRun: null }
    }

    let lastRun: Run | null = null
    for (const runId of candidates) {
      const run = await store.getRun(runId as RunId)
      if (!run) continue
      lastRun ??= run
      if (!isTerminalRunStatus(run.status)) return { busy: true, lastRun: run }
    }
    return { busy: false, lastRun }
  }

  async function priorScheduleWorkDir(
    s: Schedule,
    threadId: string,
    binding: Awaited<ReturnType<typeof readThreadBinding>>,
    previousIssue: Issue | null,
    lastRun: Run | null,
  ): Promise<string | null> {
    const issueDir = previousIssue?.workDir?.trim()
    if (issueDir) return issueDir
    const lastRunDir = lastRun?.workDir?.trim()
    if (lastRunDir) return lastRunDir

    const taskIds = new Set<string>()
    if (previousIssue) taskIds.add(previousIssue.id)
    if (binding?.taskId) taskIds.add(binding.taskId)
    if (threadId === 'default') {
      const recordIssueId = s.records.find((record) => record.issueId !== null)?.issueId
      if (recordIssueId) taskIds.add(recordIssueId)
    }
    if (taskIds.size === 0) return null

    const workflowDir = [...workflowRuns]
      .reverse()
      .find((run) => taskIds.has(run.issueId) && run.workDir?.trim())
      ?.workDir?.trim()
    if (workflowDir) return workflowDir

    const runIds = new Set<string>()
    if (binding?.lastRunId) runIds.add(binding.lastRunId)
    if (threadId === 'default') {
      if (s.lastRunId) runIds.add(s.lastRunId)
      for (const record of s.records) {
        if (record.runId) runIds.add(record.runId)
      }
    }
    for (const runId of runIds) {
      const run = await store.getRun(runId as RunId).catch(() => null)
      const runDir = run?.workDir?.trim()
      if (runDir) return runDir
    }

    const page = await store.listRuns({ workspaceId, limit: 10_000 }).catch(() => null)
    const historicalRun = page?.items.find(
      (run) =>
        run.subject.type === 'issue' &&
        taskIds.has(run.subject.id) &&
        run.workDir !== null &&
        run.workDir !== undefined &&
        run.workDir.trim() !== '',
    )
    return historicalRun?.workDir?.trim() ?? null
  }

  async function fireSchedule(
    s: Schedule,
    event?: TriggerEvent | PendingTriggerEvent,
  ): Promise<TriggerFireResult> {
    const now = Date.now()
    const source = sourceOf(s)
    const attempt =
      event !== undefined && 'attempts' in event && typeof event.attempts === 'number'
        ? event.attempts + 1
        : 1
    const recordEventFields = (): Partial<
      Pick<ScheduleRecord, 'eventId' | 'eventType' | 'correlationKey' | 'trace'>
    > => triggerEventRecordFields(event, source.kind, now, attempt)
    const origin = triggerOriginOf(s)
    const directSchedule = source.kind === 'schedule' && source.collector === null
    const correlationKey = directSchedule
      ? 'schedule'
      : (event?.correlationKey ?? 'default')
    const threadId = directSchedule ? 'default' : threadIdFor(correlationKey)
    const previousBinding = await readThreadBinding(options.dataDir, s.id, threadId).catch(
      (err: unknown) => {
        warn(`触发器 ${s.id} 的线程绑定读不出来：${String(err)}`)
        return null
      },
    )
    const previousIssue = await boundIssueForTrigger(s, threadId)
    const busy = await triggerThreadBusy(s, threadId, previousBinding)
    if (busy.busy) {
      const policy = s.whenBusy ?? defaultTriggerPolicyForSource(source).whenBusy
      if (policy === 'queue') return triggerResult('queued', { issueId: previousBinding?.taskId ?? null })
      pushScheduleRecord(s, {
        triggeredAt: now,
        runId: null,
        issueId: previousBinding?.taskId ?? null,
        status: 'skipped',
        note: '同一任务线程的上一次运行仍在进行，本次按策略跳过',
        ...recordEventFields(),
      })
      s.updatedAt = now
      await saveScheduleRuntime(options.dataDir, s)
      return triggerResult('skipped', { issueId: previousBinding?.taskId ?? null })
    }

    const previousRunId =
      busy.lastRun?.id ??
      (s.executorType === 'workflow' ? previousBinding?.lastRunId ?? null : null)
    const runId = ulid() as RunId
    const continuationIssue = s.resumeMode === 'resume' ? previousIssue : null
    const workDirMode = scheduleWorkDirModeOf(s.workDirMode, s.workDir)
    let taskWorkDir: string
    if (continuationIssue) {
      taskWorkDir =
        (await priorScheduleWorkDir(
          s,
          threadId,
          previousBinding,
          continuationIssue,
          busy.lastRun,
        )) ?? (await issueWorkDirFor(null, now))
    } else if (workDirMode === 'fixed' && s.workDir?.trim()) {
      taskWorkDir = s.workDir.trim()
    } else if (workDirMode === 'trigger-directory' && source.kind === 'directory') {
      const relativeDirectory =
        typeof event?.payload['relativeDirectory'] === 'string'
          ? event.payload['relativeDirectory']
          : ''
      const eventWorkDir = directoryWorkDirFor(source.root, relativeDirectory)
      if (eventWorkDir === null) {
        pushScheduleRecord(s, {
          triggeredAt: now,
          runId: null,
          issueId: previousIssue?.id ?? null,
          status: 'failed',
          note: '无法从触发事件计算工作目录',
          ...recordEventFields(),
        })
        s.updatedAt = now
        await saveScheduleRuntime(options.dataDir, s)
        return triggerResult('failed', { issueId: previousIssue?.id ?? null })
      }
      taskWorkDir = eventWorkDir
    } else {
      taskWorkDir = await issueWorkDirFor(null, now)
    }
    const taskTemplate =
      continuationIssue && s.continueTaskText?.trim()
        ? s.continueTaskText
        : normalizeTriggerTaskTemplate(s.taskText)
    const scheduleVars = scheduleVarsFor(
      now,
      s.triggerCount + 1,
      runId,
      busy.lastRun?.id ?? previousRunId ?? null,
    )
    const sub = eventSubName(source, event)
    const vars = eventTemplateContext(event ?? {
      id: '',
      sourceId: s.id,
      type: 'schedule',
      receivedAt: now,
      occurredAt: now,
      payload: {},
    }, { ...scheduleVars, name: s.name, sub: sub ?? '' })
    const prompt = renderTriggerTemplate(taskTemplate, vars)
    const titleTemplateOptions = {
      kind: source.kind,
      ...(source.kind === 'directory' ? { groupBy: source.groupBy } : {}),
      resumeMode: s.resumeMode,
      hasSub: sub !== null,
    }
    const titleTemplate =
      s.titleTemplate?.trim() || defaultTriggerTitleTemplate(titleTemplateOptions)
    const renderedTitle = renderTriggerTemplate(titleTemplate, vars).trim()
    const fallbackTitle = renderTriggerTemplate(
      defaultTriggerTitleTemplate(titleTemplateOptions),
      vars,
    ).trim()
    const issueTitle = renderedTitle !== '' ? renderedTitle : fallbackTitle || s.name
    try {
      if (s.executorType === 'workflow') {
        const wf = workflowById(s.executorId)
        if (!wf) {
          const note = '这条定时任务指向的编排不存在或已被删除'
          pushScheduleRecord(s, {
            triggeredAt: now,
            runId: null,
            issueId: continuationIssue?.id ?? null,
            status: 'failed',
            note,
            ...recordEventFields(),
          })
          s.updatedAt = now
          await saveScheduleRuntime(options.dataDir, s)
          return triggerResult('failed')
        }

        const workflowIssueDir = taskWorkDir
        if (continuationIssue && continuationIssue.status === 'done') {
          await store.transitionIssue(continuationIssue.id, 'done', 'todo')
        }
        const issue: Issue =
          continuationIssue ??
          {
            id: ulid() as Issue['id'],
            workspaceId,
            title: issueTitle,
            description: prompt,
            status: 'todo',
            priority: 'none',
            assignee: null,
            labels: [],
            createdAt: now,
            updatedAt: now,
            source: origin.issueSource,
            workDir: workflowIssueDir,
            lastSeenExecuteRunId: null,
            confirmedExecuteRunId: null,
            confirmedAt: null,
          }
        if (!continuationIssue) await store.insertIssue(issue)
        const workflowRun = await startWorkflowRunForIssue(wf, issue, workflowIssueDir)
        await writeThreadBinding(options.dataDir, s.id, threadId, {
          taskId: issue.id,
          correlationKey,
          lastRunId: workflowRun.id,
          closedAt: null,
          updatedAt: now,
        })
        pushScheduleRecord(s, {
          triggeredAt: now,
          runId: null,
          issueId: issue.id,
          status: 'triggered',
          note: `${continuationIssue ? '延续' : '新建'} · 编排「${wf.name}」`,
          ...recordEventFields(),
        })
        s.triggerCount += 1
        s.lastRunId = null
        s.lastTriggerAt = now
        s.updatedAt = now
        await saveScheduleRuntime(options.dataDir, s)
        return triggerResult('triggered', { issueId: issue.id, workflowRunId: workflowRun.id })
      }

      const agent = await store.getAgentById(s.executorId as AgentId)
      if (!agent) {
        const note =
          s.executorType === 'group'
            ? '这个定时任务指向一个智能体组——组已退场，请在编辑里改选一个具体智能体'
            : '执行智能体不存在或已被删除'
        pushScheduleRecord(s, {
          triggeredAt: now,
          runId: null,
          issueId: continuationIssue?.id ?? null,
          status: 'failed',
          note,
          ...recordEventFields(),
        })
        s.updatedAt = now
        await saveScheduleRuntime(options.dataDir, s)
        return triggerResult('failed', { issueId: continuationIssue?.id ?? null })
      }
      const agentRef: SubmitRunRequest['agentRef'] = {
        id: agent.id,
        name: agent.name,
        instructions: agent.instructions,
      }
      const scheduleWorkDir = taskWorkDir
      if (continuationIssue && continuationIssue.status === 'done') {
        await store.transitionIssue(continuationIssue.id, 'done', 'todo')
      }
      const issue: Issue =
        continuationIssue ??
        {
          id: ulid() as Issue['id'],
          workspaceId,
          title: issueTitle,
          description: prompt,
          status: 'todo',
          priority: 'none',
          assignee: { type: 'agent', id: agentRef.id },
          labels: [],
          createdAt: now,
          updatedAt: now,
          source: origin.issueSource,
          workDir: scheduleWorkDir,
          lastSeenExecuteRunId: null,
          confirmedExecuteRunId: null,
          confirmedAt: null,
        }
      if (!continuationIssue) await store.insertIssue(issue)
      await writeThreadBinding(options.dataDir, s.id, threadId, {
        taskId: issue.id,
        correlationKey,
        lastRunId: previousRunId ?? null,
        closedAt: null,
        updatedAt: now,
      })

      const resumeFromRunId =
        s.resumeMode === 'resume' && busy.lastRun ? busy.lastRun.id : undefined
      const out = await submitRunRequest({
        runId,
        kind: 'execute',
        agentRef,
        subject: { type: 'issue', id: issue.id },
        prompt,
        workDir: scheduleWorkDir,
        ...(resumeFromRunId !== undefined ? { resumeFromRunId } : {}),
        limits: { maxTurns: null, timeoutMs: null },
      }, origin.runTrigger)
      const accepted = out.status >= 200 && out.status < 300
      pushScheduleRecord(s, {
        triggeredAt: now,
        runId: accepted ? runId : null,
        issueId: issue.id,
        status: accepted ? 'triggered' : 'failed',
        note: accepted
          ? null
          : `提交失败（${out.status}）：${extractSubmitError(out.body)}`,
        ...recordEventFields(),
      })
      s.triggerCount += 1
      if (accepted) {
        s.lastRunId = runId
        await writeThreadBinding(options.dataDir, s.id, threadId, {
          taskId: issue.id,
          correlationKey,
          lastRunId: runId,
          closedAt: null,
          updatedAt: now,
        })
      }
      s.lastTriggerAt = now
      s.updatedAt = now
      await saveScheduleRuntime(options.dataDir, s)
      return accepted
        ? triggerResult('triggered', { issueId: issue.id, runId })
        : triggerResult('failed', { issueId: issue.id })
    } catch (err) {
      const note = String(err instanceof Error ? err.message : err)
      pushScheduleRecord(s, {
        triggeredAt: now,
        runId: null,
        issueId: continuationIssue?.id ?? null,
        status: 'failed',
        note,
        ...recordEventFields(),
      })
      s.updatedAt = now
      await saveScheduleRuntime(options.dataDir, s)
      return triggerResult('failed', { issueId: continuationIssue?.id ?? null })
    }
  }

  async function eventAlreadyProcessed(s: Schedule, event: TriggerEvent): Promise<boolean> {
    const correlationKey = event.correlationKey ?? 'default'
    const checkpoints = await listThreadCheckpoints(options.dataDir, s.id)
    const entry = checkpoints.get(correlationKey)
    return entry?.checkpoint.processedEventIds.includes(event.id) ?? false
  }

  async function enqueueTriggerEvent(
    s: Schedule,
    event: TriggerEvent,
  ): Promise<'queued' | 'ignored'> {
    const pendingDuplicate = await pendingEventExists(options.dataDir, s.id, event.id)
    const processedDuplicate = pendingDuplicate ? false : await eventAlreadyProcessed(s, event)
    if (pendingDuplicate || processedDuplicate) {
      await recordIgnoredTriggerEvent(
        s,
        event,
        pendingDuplicate ? 'duplicate-pending' : 'duplicate-processed',
        pendingDuplicate
          ? '同一事件已在待处理队列中，未重复入队'
          : '同一事件此前已经处理并写入检查点，未重复触发',
      )
      return 'ignored'
    }
    const source = sourceOf(s)
    const pending: PendingTriggerEvent = {
      ...event,
      trace: {
        ...(event.trace ?? {}),
        source: source.kind,
        receivedAt: event.receivedAt,
        dedupe: 'accepted',
      },
      queuedAt: Date.now(),
      attempts: 0,
    }
    await savePendingEvent(options.dataDir, s.id, pending)
    return 'queued'
  }

  async function recordIgnoredTriggerEvent(
    s: Schedule,
    event: TriggerEvent,
    dedupe: 'duplicate-pending' | 'duplicate-processed',
    note: string,
  ): Promise<void> {
    const now = Date.now()
    const source = sourceOf(s)
    pushScheduleRecord(s, {
      triggeredAt: now,
      runId: null,
      issueId: null,
      status: 'ignored',
      note,
      eventId: event.id,
      eventType: event.type,
      ...(event.correlationKey !== undefined ? { correlationKey: event.correlationKey } : {}),
      trace: {
        ...(event.trace ?? {}),
        source: source.kind,
        receivedAt: event.receivedAt,
        dedupe,
      },
    })
    s.updatedAt = now
    await saveScheduleRuntime(options.dataDir, s)
  }

  async function pendingSubmissionOutcome(
    pending: PendingTriggerEvent,
  ): Promise<'waiting' | 'succeeded' | 'failed'> {
    if (pending.submittedWorkflowRunId) {
      const workflowRun = workflowRuns.find((run) => run.id === pending.submittedWorkflowRunId)
      if (!workflowRun) return 'failed'
      if (workflowRun.status === 'done') return 'succeeded'
      if (workflowRun.status === 'failed') return 'failed'
      return 'waiting'
    }
    if (pending.submittedRunId) {
      const run = await store.getRun(pending.submittedRunId as RunId)
      if (!run || isTerminalRunStatus(run.status)) {
        return run?.status === 'completed' ? 'succeeded' : 'failed'
      }
      return 'waiting'
    }
    return 'waiting'
  }

  async function completePendingEvent(s: Schedule, pending: PendingTriggerEvent): Promise<void> {
    const correlationKey = pending.correlationKey ?? 'default'
    const threadId = threadIdFor(correlationKey)
    const checkpoint = await readThreadCheckpoint(
      options.dataDir,
      s.id,
      threadId,
      correlationKey,
    )
    const nextFiles = pending.payload['nextFiles']
    if (nextFiles !== null && typeof nextFiles === 'object' && !Array.isArray(nextFiles)) {
      checkpoint.files = Object.fromEntries(
        Object.entries(nextFiles as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    }
    checkpoint.processedEventIds = [
      ...checkpoint.processedEventIds.filter((eventId) => eventId !== pending.id),
      pending.id,
    ].slice(-1000)
    checkpoint.updatedAt = Date.now()
    await writeThreadCheckpoint(options.dataDir, s.id, threadId, checkpoint)
    await removePendingEvent(options.dataDir, s.id, pending.id)
  }

  async function drainTriggerPending(s: Schedule): Promise<void> {
    const listed = await listPendingEvents(options.dataDir, s.id)
    for (const error of listed.errors) warn(`触发器 ${s.id} 的待处理事件读不出来：${error}`)
    for (const pending of listed.events) {
      if (pending.submittedRunId || pending.submittedWorkflowRunId) {
        const outcome = await pendingSubmissionOutcome(pending)
        if (outcome === 'waiting') continue
        if (outcome === 'succeeded') {
          await completePendingEvent(s, pending)
          continue
        }
        delete pending.submittedRunId
        delete pending.submittedWorkflowRunId
        pending.attempts += 1
        pending.lastError = '上次执行失败，保留事件等待重试'
        pending.nextAttemptAt = Date.now() + Math.min(300_000, 1000 * 2 ** Math.min(pending.attempts, 8))
        await savePendingEvent(options.dataDir, s.id, pending)
        continue
      }
      if (pending.nextAttemptAt !== undefined && pending.nextAttemptAt > Date.now()) continue

      const result = await fireSchedule(s, pending)
      if (result.status === 'queued') continue
      if (result.status === 'triggered') {
        pending.attempts += 1
        if (result.runId) pending.submittedRunId = result.runId
        if (result.workflowRunId) pending.submittedWorkflowRunId = result.workflowRunId
        delete pending.nextAttemptAt
        delete pending.lastError
        await savePendingEvent(options.dataDir, s.id, pending)
        continue
      }
      if (result.status === 'skipped') {
        await completePendingEvent(s, pending)
        continue
      }
      pending.attempts += 1
      pending.lastError = s.records[0]?.note ?? '触发失败'
      pending.nextAttemptAt = Date.now() + Math.min(300_000, 1000 * 2 ** Math.min(pending.attempts, 8))
      await savePendingEvent(options.dataDir, s.id, pending)
    }
  }

  function directoryEventPayload(
    source: Extract<TriggerSource, { kind: 'directory' }>,
    delta: DirectoryDelta,
  ): Record<string, unknown> {
    const samplePath = delta.files[0]?.relativePath ?? delta.removed[0] ?? ''
    const group = directoryGroupFor(samplePath, source.groupBy)
    return {
      sub: group.sub,
      relativeDirectory: group.relativeDirectory,
      files: delta.files.map((file) => file.relativePath),
      added: delta.added.map((file) => file.relativePath),
      changed: delta.changed.map((file) => file.relativePath),
      removed: delta.removed,
      changes: [
        delta.added.length > 0 ? `新增：${delta.added.map((file) => file.relativePath).join('、')}` : '',
        delta.changed.length > 0 ? `修改：${delta.changed.map((file) => file.relativePath).join('、')}` : '',
        delta.removed.length > 0 ? `删除：${delta.removed.join('、')}` : '',
      ].filter((part) => part !== '').join('\n'),
      previousFingerprint: delta.previousFingerprint,
      contentFingerprint: delta.contentFingerprint,
      nextFiles: delta.nextFiles,
    }
  }

  async function legacyDirectoryGroups(
    s: Schedule,
  ): Promise<Record<string, Record<string, string>>> {
    const groups: Record<string, Record<string, string>> = {}
    const checkpoints = await listThreadCheckpoints(options.dataDir, s.id)
    for (const [correlationKey, entry] of checkpoints) {
      groups[correlationKey] = { ...entry.checkpoint.files }
    }
    const pending = await listPendingEvents(options.dataDir, s.id)
    for (const event of pending.events) {
      const correlationKey = event.correlationKey
      const nextFiles = event.payload['nextFiles']
      if (
        correlationKey === undefined ||
        nextFiles === null ||
        typeof nextFiles !== 'object' ||
        Array.isArray(nextFiles)
      ) {
        continue
      }
      groups[correlationKey] = Object.fromEntries(
        Object.entries(nextFiles as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    }
    return groups
  }

  async function publishDirectoryDelta(s: Schedule, delta: DirectoryDelta): Promise<void> {
    const source = sourceOf(s)
    if (source.kind !== 'directory') return
    const receivedAt = Date.now()
    const event: TriggerEvent = {
      id: stableEventId(s.id, {
        dedupeKey: `${delta.generation}:${delta.correlationKey}:${delta.revision}`,
        type: 'directory.files.stable',
        correlationKey: delta.correlationKey,
        contentFingerprint: delta.contentFingerprint,
      }),
      sourceId: s.id,
      type: 'directory.files.stable',
      receivedAt,
      occurredAt: delta.detectedAt,
      correlationKey: delta.correlationKey,
      contentFingerprint: delta.contentFingerprint,
      trace: {
        source: 'directory',
        receivedAt,
        detectedAt: delta.detectedAt,
        stableAt: delta.stableAt,
        stabilityWaitMs: delta.stabilityWaitMs,
        scanDurationMs: delta.scanDurationMs,
        listener: delta.listener,
      },
      payload: {
        ...directoryEventPayload(source, delta),
        stableRevision: delta.revision,
        stableGeneration: delta.generation,
        stableAt: delta.stableAt,
      },
    }
    await enqueueTriggerEvent(s, event)
  }

  async function createDirectoryRuntime(s: Schedule): Promise<DirectoryWatchRuntime | null> {
    const source = sourceOf(s)
    if (source.kind !== 'directory') return null
    const legacyGroups = await legacyDirectoryGroups(s)
    return new DirectoryWatchRuntime({
      dataDir: options.dataDir,
      triggerId: s.id,
      source,
      watchEnabled: s.enabled,
      legacyGroups,
      runExclusive: (work) => withTriggerLock(s.id, work),
      onDelta: (delta) => publishDirectoryDelta(s, delta),
      afterCommit: async () => {
        await drainTriggerPending(s)
      },
    })
  }

  async function syncDirectoryRuntime(s: Schedule): Promise<void> {
    directoryRuntimes.get(s.id)?.stop()
    directoryRuntimes.delete(s.id)
    const runtime = await createDirectoryRuntime(s)
    if (runtime === null) return
    directoryRuntimes.set(s.id, runtime)
    if (s.enabled) await runtime.start()
  }

  async function startDirectoryRuntimes(): Promise<void> {
    for (const s of schedules) {
      if (sourceOf(s).kind !== 'directory') continue
      try {
        await syncDirectoryRuntime(s)
      } catch (error) {
        warn(`触发器 ${s.id} 的目录监听启动失败：${String(error)}`)
      }
    }
  }

  async function runCollectorSource(s: Schedule, collector: TriggerCollector): Promise<void> {
    const output = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolvePromise, rejectPromise) => {
        const child = spawn(collector.command, collector.args, {
          cwd: collector.cwd ? expandUserPath(collector.cwd) : undefined,
          env: process.env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        const chunks: Buffer[] = []
        let outputBytes = 0
        let stderr = ''
        let settled = false
        const finish = (callback: () => void): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          callback()
        }
        const timer = setTimeout(() => {
          child.kill('SIGTERM')
          finish(() => rejectPromise(new Error(`采集脚本超过 ${collector.timeoutMs} ms，已终止`)))
        }, collector.timeoutMs)
        timer.unref()
        child.stdout.on('data', (chunk: Buffer) => {
          outputBytes += chunk.length
          if (outputBytes > 4 * 1024 * 1024) {
            child.kill('SIGTERM')
            finish(() => rejectPromise(new Error('采集脚本输出超过 4 MiB')))
            return
          }
          chunks.push(chunk)
        })
        child.stderr.on('data', (chunk: Buffer) => {
          if (stderr.length < 4096) stderr += chunk.toString('utf8')
        })
        child.on('error', (error) => {
          finish(() => rejectPromise(error))
        })
        child.on('close', (code) => {
          finish(() =>
            resolvePromise({
              code,
              stdout: Buffer.concat(chunks).toString('utf8'),
              stderr,
            }),
          )
        })
      },
    )
    if (output.code !== 0) {
      throw new Error(
        `采集脚本退出码 ${String(output.code)}${output.stderr.trim() === '' ? '' : `：${output.stderr.trim()}`}`,
      )
    }
    const events = parseScriptEvents(output.stdout, s.id)
    for (const parsed of events) {
      const context = eventTemplateContext(parsed)
      const correlationKey =
        parsed.correlationKey ?? correlationKeyFromContext(s, context) ?? 'default'
      const event = { ...parsed, correlationKey }
      await enqueueTriggerEvent(s, event)
    }
    await drainTriggerPending(s)
  }

  async function runTriggerSource(
    s: Schedule,
    opts: { manual?: boolean } = {},
  ): Promise<void> {
    if (triggersClosing) return
    if (!s.enabled && opts.manual !== true) return
    const source = sourceOf(s)
    if (source.kind === 'directory') {
      let runtime = directoryRuntimes.get(s.id)
      if (!runtime) {
        runtime = (await createDirectoryRuntime(s)) ?? undefined
        if (runtime) directoryRuntimes.set(s.id, runtime)
      }
      await runtime?.checkNow()
      await withTriggerLock(s.id, async () => {
        if (triggersClosing) return
        await drainTriggerPending(s)
      })
      return
    }
    await withTriggerLock(s.id, async () => {
      if (triggersClosing) return
      await runTriggerSourceLocked(s, opts)
    })
  }

  async function runTriggerSourceLocked(
    s: Schedule,
    opts: { manual?: boolean } = {},
  ): Promise<void> {
    const source = sourceOf(s)
    if (source.kind === 'schedule') {
      if (source.collector === null) {
        await fireSchedule(s)
        return
      }
      try {
        await runCollectorSource(s, source.collector)
      } catch (error) {
        pushScheduleRecord(s, {
          triggeredAt: Date.now(),
          runId: null,
          issueId: null,
          status: 'failed',
          note: String(error instanceof Error ? error.message : error),
        })
        s.updatedAt = Date.now()
        await saveScheduleRuntime(options.dataDir, s)
        await drainTriggerPending(s)
      }
      return
    }
    await drainTriggerPending(s)
  }

  async function withTriggerLock<T>(triggerId: string, work: () => Promise<T>): Promise<T> {
    const previous = triggerLocks.get(triggerId) ?? Promise.resolve()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => held)
    triggerLocks.set(triggerId, tail)
    await previous
    try {
      return await work()
    } finally {
      release()
      if (triggerLocks.get(triggerId) === tail) triggerLocks.delete(triggerId)
    }
  }

  async function drainAllTriggerPending(): Promise<void> {
    if (triggerPendingDrainRunning || triggersClosing) return
    triggerPendingDrainRunning = true
    try {
      for (const s of schedules) {
        if (triggersClosing) break
        if (!s.enabled) continue
        await withTriggerLock(s.id, async () => {
          if (triggersClosing) return
          await drainTriggerPending(s)
        }).catch((error: unknown) => {
          warn(`触发器 ${s.id} 待办事件处理失败：${String(error)}`)
        })
      }
    } finally {
      triggerPendingDrainRunning = false
    }
  }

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

    if (req.method === 'POST' && path === '/api/runs') {
      const body = (await readJsonBody(req)) as SubmitRunRequest
      /*
       * ★ D405：`taskId` 是 **daemon 内部字段**，HTTP 入口一律丢掉。
       *   留着它等于让外部客户自己填一个相同的值 ⇒ 两条不同任务"共享"一把锁 ⇒
       *   绕过"同一目录不同任务串行"这条保证（而它防的正是两个任务同时写同一批文件）。
       */
      const {
        taskId: _ignoredTaskId,
        teamSource: _ignoredTeamSource,
        ...safeBody
      } = body as SubmitRunRequest & { teamSource?: unknown }
      void _ignoredTaskId
      void _ignoredTeamSource
      const submitted = await submitRunRequest(safeBody, 'api')
      for (const [name, value] of submitted.headers) res.setHeader(name, value)
      sendJson(res, submitted.status, submitted.body)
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
      const runs = page.items.map(runSummaryOf)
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
      /^\/api\/runs\/([^/]+)(?:\/(events|cancel|artifacts|messages|files|file-lines|file|exists|open-plan|open)|\/file\/(.+))?$/.exec(path)
    if (runMatch) {
      const runId = runMatch[1] as RunId
      const routedPath = runMatch[3]
      const sub = runMatch[2] ?? (routedPath === undefined ? undefined : 'file')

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
        if (!run || run.workspaceId !== workspaceId) return sendJson(res, 404, { error: 'run 不存在' })
        if (!run.workDir) return sendJson(res, 404, { error: '这条 run 没有工作目录' })

        const policy = fileOpenPolicyOf(await store.getWorkspace(workspaceId))
        const relPath =
          routedPath === undefined
            ? url.searchParams.get('path') ?? ''
            : decodeWorkFileRoutePath(routedPath)
        if (relPath === null) {
          sendJson(res, 400, { error: '文件路径编码不合法' })
          return
        }
        await sendWorkFile(res, req, run.workDir, relPath, policy)
        return
      }

      if (req.method === 'GET' && sub === 'file-lines') {
        const run = await store.getRun(runId)
        if (!run || run.workspaceId !== workspaceId) return sendJson(res, 404, { error: 'run 不存在' })
        if (!run.workDir) return sendJson(res, 404, { error: '这条 run 没有工作目录' })
        const policy = fileOpenPolicyOf(await store.getWorkspace(workspaceId))
        await sendWorkFileLines(res, url.searchParams, run.workDir, url.searchParams.get('path') ?? '', policy)
        return
      }

      if (sub === 'open-plan' || sub === 'open') {
        const wantsPlan = sub === 'open-plan' ? req.method === 'GET' : req.method === 'POST'
        if (!wantsPlan) {
          sendJson(res, 405, { error: '不支持的方法' })
          return
        }
        const run = await store.getRun(runId)
        if (!run || run.workspaceId !== workspaceId) {
          sendJson(res, 404, { error: 'run 不存在' })
          return
        }
        if (!run.workDir) {
          sendJson(res, 404, { error: '这条 run 没有工作目录' })
          return
        }
        const policy = fileOpenPolicyOf(await store.getWorkspace(workspaceId))
        if (sub === 'open-plan') {
          await sendFileOpenPlan(res, run.workDir, url.searchParams.get('path') ?? '', policy)
        } else {
          await performFileOpenAction(req, res, run.workDir, policy)
        }
        return
      }

      /*
       * ★★ D507：**这条 run 的工作目录里有这些路径吗**（与对话那条同一个判据）。
       *
       * 查看器（`FileViewer`）是在这里打开的：文档里那些"看起来像路径"的文字要能判断
       * 真假——不存在的就淡化、不可点（D466 的规矩）。以前只有对话有这条端点，所以
       * 从任务页打开的文档里，一条点开必然 404 的路径照样是蓝色的。
       */
      if (req.method === 'GET' && sub === 'exists') {
        const run = await store.getRun(runId)
        if (!run) return sendJson(res, 404, { error: 'run 不存在' })
        if (!run.workDir) return sendJson(res, 404, { error: '这条 run 没有工作目录' })
        const raw = url.searchParams.getAll('path')
        if (raw.length > MAX_EXISTS) {
          sendJson(res, 400, { error: `一次最多查 ${MAX_EXISTS} 条路径` })
          return
        }
        sendJson(res, 200, { paths: await existingReadPaths(run.workDir, raw) })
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

  await handle(TRIGGER_RUNTIME_BOOTSTRAP)

  try {
    await startDirectoryRuntimesRef?.()
  } catch (error) {
    warn(`目录监听初始化失败：${String(error)}`)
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
      server.listen(options.port, options.allowLan ? '0.0.0.0' : '127.0.0.1')
    })
  } catch (err) {
    // 起不来就得把已经占下的资源还回去——主要是数据目录的**单进程锁**。
    // 不还的话，使用者改个端口重启会撞上"数据已被另一个进程占用"，
    // 而那个"另一个进程"其实正是刚刚失败的自己。错误信息会把人带偏。
    teamService.beginShutdown()
    await executor.shutdown(0).catch(() => undefined)
    await teamService.close().catch(() => undefined)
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
  experimentRuntime = new ExperimentRuntime(experimentStore, {
    workRoot,
    controlUrl: url,
  })
  await experimentRuntime.reconcileInterrupted()
  resolveTeamDaemonUrl(url)
  triggerServiceDependencies = new TriggerDependencyManager(
    triggerServiceStore,
    options.pythonRuntimePath === undefined ? {} : { pythonPath: options.pythonRuntimePath },
  )
  triggerServiceRuntime = new TriggerServiceRuntime({
    store: triggerServiceStore,
    controlUrl: url,
    nodePath: options.scriptRuntimePath ?? process.execPath,
    pythonInterpreter: triggerServiceDependencies.pythonInterpreter(),
  })
  try {
    await triggerServiceRuntime.startAll()
  } catch (error) {
    warn(`触发服务启动失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const triggerServiceDrainTimer = setInterval(() => {
    if (!triggerServiceDrainRef) return
    void triggerServiceDrainRef()
  }, 1_000)
  triggerServiceDrainTimer.unref()
  try {
    await teamService.recover(workspaceId)
  } catch (error) {
    warn(`恢复团队协作状态失败：${error instanceof Error ? error.message : String(error)}`)
  }
  let outcomeBackfillAbort: AbortController | null = null
  let outcomeBackfillTask: Promise<void> | null = null
  if (reconcileResult.runOutcomeBackfill.remaining > 0) {
    const controller = new AbortController()
    outcomeBackfillAbort = controller
    outcomeBackfillTask = drainRunOutcomeBackfill(store, workspaceId, {
      ...(reconcileResult.runOutcomeBackfill.lastRunId === null
        ? {}
        : { afterRunId: reconcileResult.runOutcomeBackfill.lastRunId }),
      signal: controller.signal,
    })
      .then((result) => {
        if (result.backfilled > 0) {
          info(
            `后台已补齐旧 run 的结果摘要：${String(result.backfilled)} 条` +
              `（${String(result.batches)} 批）`,
          )
        }
        if (result.failed > 0) {
          warn(
            `${String(result.failed)} 条旧 run 的结果摘要仍没补上` +
              '（它们的最后结果仍要靠日志读）',
          )
        }
      })
      .catch((err) => {
        warn(`后台补齐旧 run 结果摘要失败：${String(err)}`)
      })
  }
  const triggerPendingDrainTimer = setInterval(() => {
    if (triggersClosing || triggerPendingDrainTask || !triggerPendingDrainRef) return
    const task = triggerPendingDrainRef().finally(() => {
      if (triggerPendingDrainTask === task) triggerPendingDrainTask = null
    })
    triggerPendingDrainTask = task
  }, 500)
  triggerPendingDrainTimer.unref()

  return {
    url,
    port: address.port,
    store,
    workRoot,
    skillsRoot,
    skillsMineRoot,
    asrRoot: voiceRoot,
    async close() {
      outcomeBackfillAbort?.abort()
      triggersClosing = true
      teamService.beginShutdown()
      // 先停定时任务的 croner job：它们的内部 interval 挂着会让进程退出等
      // 不到"所有定时器清空"（node:test 会报 Promise pending、CLI 停止会卡住）。
      for (const job of scheduleJobs.values()) job.stop()
      scheduleJobs.clear()
      for (const runtime of directoryRuntimes.values()) runtime.stop()
      directoryRuntimes.clear()
      clearInterval(triggerServiceDrainTimer)
      await triggerServiceRuntime?.close()
      clearInterval(triggerPendingDrainTimer)
      if (triggerPendingDrainTask) await triggerPendingDrainTask
      while (triggerLocks.size > 0) {
        await Promise.allSettled([...triggerLocks.values()])
      }
      await chatCommands.close()
      // 先断开所有连接：`server.close()` 会等现有连接自然结束，而页面的
      // keep-alive 与 SSE 长连接可能挂很久——那会让"停止 daemon"看起来卡住。
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))

      await experimentRuntime?.shutdown()

      // ★ 关停执行器**必须**在关 store 之前，而且必须等它结束。
      //   顺序反过来的话，run 会在 store 已关之后继续写——写不进去，
      //   或者更糟：进程退出时留下一个"看起来在执行"的 run。
      await executor.shutdown()
      await teamService.close()
      if (outcomeBackfillTask !== null) await outcomeBackfillTask

      // ★ 分批第 277 批：把麦克风与两个语音引擎（流式 + 离线）一起放掉——sherpa 的识别器
      //   与它映射进来的 ONNX 权重合计两百多 MiB，不等进程退出才还：daemon 是"随时可停
      //   可起"的东西，留着它们等于每次都要等一遍退出才释放（也让"再起一次"立刻吃满内存）。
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

function isPrivateIpv4(hostname: string): boolean {
  if (!isIPv4(hostname)) return false
  const [a, b] = hostname.split('.').map(Number)
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b !== undefined && b >= 64 && b <= 127)
  )
}

function isAllowedLanHost(host: string, address: AddressInfo | null): boolean {
  const bare = host.replace(/:\d+$/, '')
  if (!isPrivateIpv4(bare)) return false
  if (address?.port === undefined) return true
  const hostPort = host.match(/:(\d+)$/)?.[1]
  return hostPort === undefined || Number(hostPort) === address.port
}

function isLanPageOrigin(origin: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'http:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    isPrivateIpv4(parsed.hostname)
  )
}

export function isLoopbackSocketAddress(address: string | undefined): boolean {
  if (address === undefined) return false
  if (address === '::1' || address === '::ffff:127.0.0.1') return true
  return isIPv4(address) && address.startsWith('127.')
}

export function isAllowedLanPeerRequest(remoteAddress: string | undefined, requestPath: string): boolean {
  if (remoteAddress === undefined || remoteAddress === '') return false
  if (isLoopbackSocketAddress(remoteAddress)) return true
  return requestPath === '/api/remote-directory' || requestPath.startsWith('/api/remote-directory/')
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
