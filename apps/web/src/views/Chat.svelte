<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import ListPane from '../components/ListPane.svelte'
  import MainArea from '../components/MainArea.svelte'
  import ListRow from '../components/ListRow.svelte'
  import EntityId from '../components/EntityId.svelte'
  import RunLog from '../components/RunLog.svelte'
  // ★ 分批第 194 批：气泡形状抽到 `@agentdeck/ui`（沉淀页共用同一份，见 ChatBubble 头注释）
  // ★ 分批第 197 批：输入条抽成共享组件（`ChatComposer`）；2026-12 起「工作目录的文件」
  //   不再用栏脚折叠面板，改用与任务页同一个 `WorkDirTree`（右侧一列）
  import { ChatBubble, ChatComposer } from '@agentdeck/ui/components'
  import WorkDirTree from '../components/WorkDirTree.svelte'
  import VoiceButton from '../components/VoiceButton.svelte'
  import { AUTO_SEND_SECONDS, shouldAutoSend, type VoiceOutputMode } from '../lib/auto-send.ts'
  import {
    ChatScrollPositions,
    chatScrollBottom,
    isChatScrollAtBottom,
    type ChatScrollMetrics,
  } from '../lib/chat-scroll.ts'
  import { ChatRenderCache } from '../lib/chat-render-cache.ts'
  import { isTerminalRunStatus } from '../lib/run-status.ts'
  import {
    cancelCommandProcess,
    commandProcessLogTarget,
    commandProcessPreview,
    loadCommandProcess,
    openCommandProcessManager,
    startCommandProcess,
    type CommandProcessLogTarget,
    type CommandProcessView,
  } from '../lib/command-processes.ts'
  import { humanSize } from '../lib/workdir-view.ts'
  import {
    chatTurnWindow as computeChatTurnWindow,
    type ChatTurnWindow,
  } from '../lib/chat-window.ts'
  import { paneResize } from '../lib/pane-resize.ts'
  import FileViewer from '../components/FileViewer.svelte'
  import DirPicker from '../components/DirPicker.svelte'
  import ChatMemoryTidy from '../components/ChatMemoryTidy.svelte'
  import ChatSettings from '../components/ChatSettings.svelte'
  import ChatAgentCandidates from '../components/ChatAgentCandidates.svelte'
  import ChatWorkflowCandidates from '../components/ChatWorkflowCandidates.svelte'
  import ChatSkillCandidates from '../components/ChatSkillCandidates.svelte'
  import ChatTriggerCandidates from '../components/ChatTriggerCandidates.svelte'
  import ChatTeamProposal from '../components/ChatTeamProposal.svelte'
  import ChatTeamChange from '../components/ChatTeamChange.svelte'
  import ChatTeamMessage from '../components/ChatTeamMessage.svelte'
  import ChatTeamRail from '../components/ChatTeamRail.svelte'
  import AttachmentChips from '../components/AttachmentChips.svelte'
  import ChatExternalPaths from '../components/ChatExternalPaths.svelte'
  import {
    ApiError,
    readApi,
    scanSkillCandidates,
    type Agent,
    type Attachment,
    type ChatTurnView,
    type Conversation,
    type SkillCandidate,
    type SystemChatTurnView,
    type TeamChatTurnView,
    type WorkDirFile,
  } from '../lib/api.ts'
  import { t, tx } from '../lib/i18n.ts'
  import { candidateFilePaths, renderMarkdown } from '../lib/markdown.ts'
  import { enhanceMarkdownAction } from '../lib/markdown-enhance.ts'
  import { markdownHtmlMode } from '../lib/markdown-html.ts'
  import { clearPageActions, setPageActions } from '../lib/page-actions.ts'
  import {
    agentMemoryEnabled,
    applyChoice,
    canChatAgent,
    chatDraftForm,
    chatFilesState,
    chatRailTabs,
    chatActivationAction,
    conversationListStatus,
    effectiveChatRailMode,
    executorChoices,
    isTurnRunning,
    latestTerminalTurnId,
    skillsHeldBackByDaemon,
    stripMemoryPrefix,
    type ChatRailMode,
    type DraftPick,
  } from '../lib/chat.ts'
  import {
    platformDesignTargetLabelKey,
    platformManagerAgentId,
    platformManagerDraftIntent,
    platformManagerPlaceholderKey,
    takePlatformManagerDraftIntent,
    type PlatformDesignTarget,
  } from '../lib/platform-manager.ts'
  import { memberLabel } from '../lib/members.ts'
  /*
   * ★ 2026-12：内置斜杠命令（`/kb` 这类）的**界面侧纯逻辑**。
   *   前端只管"弹不弹 / 选中谁 / Enter 算发送还是选中"；那句话怎么展开由 daemon 决定
   *   （`apps/daemon/src/slash/`），界面**不硬编码命令名**——清单走 `GET /api/slash`。
   */
  import {
    insertSlashCommand,
    normalizeSlashPrefix,
    slashSuggestions,
    slashWordComplete,
    type SlashCommandInfo,
  } from '../lib/slash.ts'
  import { get } from 'svelte/store'
  import { openPlatformManager, showToast } from '../lib/view.ts'
  import { DRAFT_NEW, clearDraft, readDraft, writeDraft } from '../lib/chat-draft.ts'
  import { setFocusIntent } from '../lib/focus-intent.ts'
  import { absolutePathForReveal, fileKindOf, runMarkdownHrefUrl } from '../lib/file-view.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { absoluteTime, relativeTime } from '../lib/time.ts'
  import type { WebTextId } from '@agentdeck/i18n'
  import type { QuotedConversation } from '../lib/api.ts'
  import { deleteConfirmMessage, type DeletePreview } from '../lib/chat-delete-confirm.ts'
  import { workDirUsageNote, type WorkDirUser } from '../lib/workdir-usage.ts'
  import { cancelRun } from '../lib/tasks.ts'
  import {
    saveMemories,
    removeMemories,
    type MemoryEntryInput,
  } from '../lib/memory.ts'
  import { attachConversation, type ConversationAttachmentInput } from '../lib/chat-actions.ts'
  import { openFileByPlan, openTerminal, revealPath } from '../lib/file-actions.ts'
  import {
    approveTeamChange,
    cancelTeam,
    confirmTeam,
    confirmTeamMessageUndelivered,
    declineTeamChange,
    endTeam,
    fetchConversationTeams,
    fetchTeam,
    fetchTeamWorktreeReadiness,
    latestEndedTeamState,
    makeTeamProposalReadOnly,
    pendingTeamChange,
    pendingTeamState,
    teamGroupStats,
    teamLeadReplyNeedsBinding,
    teamNeedsPolling,
    teamNeedsWorkspaceRecovery,
    teamPendingTaskCount,
    teamProposalDecisionSignature,
    visibleTeamState,
    type TeamState,
  } from '../lib/team.ts'
  import { Modal } from '@agentdeck/ui/components'
  import {
    addConversationExternalPath,
    activeConversationId,
    agents,
    chatCandidates,
    chatDetail,
    chatLiveRunId,
    conversations,
    deleteConversation,
    effectiveDefaultAgentId,
    // ★ 2026-12：斜杠命令的清单与展开（两个请求各自 fail-open，见 `stores.ts`）
    expandSlashTurn,
    identity,
    loadConversations,
    loadChatCandidates,
    loadEarlierConversation,
    loadError,
    loadSlashCommands,
    loading,
    markConversationSeen,
    openConversation,
    refreshConversation,
    removeConversationExternalPath,
    renameConversation,
    sendChatTurn,
    setConversationExternalPathMode,
    setConversationPinned,
    skills,
    startConversation,
    startExperimentConversation,
  } from '../lib/stores.ts'

  /** 当前是否展示在用户面前。App 让聊天页常驻，隐藏时保留状态但停止页面级副作用。 */
  export let active = true

  /**
   * 聊天 —— 闭环的**旁路**。
   *
   * ══════════════════════════════════════════════════════════════════
   * 这个页面里没有、也不会有"动作"
   * ══════════════════════════════════════════════════════════════════
   *
   * 产品的脊柱是「派活 → 审核 → 判决 → 才动手」，而**判决是动作唯一的门槛**。
   * 聊天不产出判决（报告摄取只认 issue/report/run，聊天那一轮的 subject 是
   * conversation），所以这里触发不了任何登记过的动作——这不是"我们没做"，
   * 是这条路上没有那个门。
   *
   * ⚠️ 2026-10 按要求**去掉了"派发任务"**（原来有两个按钮：「把整个对话派出去」与
   *   每轮次上的「用这个去派活」，它们把内容预填进「新建任务」）。
   *   所以现在这一页与本闭环**完全不相通**：想动手就去「新建任务」写，
   *   聊天这边不提供那条路（要带内容过去，自己复制粘贴——不再有隐藏的预填）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 一轮对话 = 一条 run
   * ══════════════════════════════════════════════════════════════════
   *
   * 所以这里所有"正在跑"的能力都是白拿的：流式（复用 `RunLog` 的 SSE，
   * 与任务详情页同一个组件）、停止（`POST /api/runs/:id/cancel`）、
   * 刷新之后还在跑（状态在服务端那条 run 上，不在这个页面里）。
   *
   * 正在跑的那一轮显示**实时日志**，跑完了才变成一段 Markdown——与任务详情页
   * 同一套：跑的时候你会想看见它到底在干什么，跑完了你只想知道它说了什么。
   */

  // ── 本地状态 ──
  /** 正在"起一个新对话"（还没说第一句话，所以服务端还没有这条对话）。 */
  let drafting = false
  /**
   * ★★ D220：正在**创建这条空对话**（按钮 loading 用；也防连点建出两条）。
   * 与 `drafting` 分开：`drafting` = "还没建"，`creating` = "正在建"。
   */
  let creating = false
  /**
   * 栏头带的搜索（D63）：与任务/智能体同款。只过滤**标题**——对话没有别的
   * 可搜的正文（轮数/相对时间是元信息，不是检索词）。
   */
  let chatFilter = ''
  $: visibleConversations = $conversations.filter((c) => {
    if (!chatFilter.trim()) return true
    return c.title.trim().toLowerCase().includes(chatFilter.trim().toLowerCase())
  })
  $: conversationStatuses = new Map(
    $conversations.map((conversation) => [
      conversation.id,
      conversationListStatus(conversation),
    ]),
  )

  let runPollTimer: ReturnType<typeof setTimeout> | null = null
  let chatPageDestroyed = false
  let seenAttempt = ''

  function scheduleRunPolling(): void {
    if (!active || chatPageDestroyed || runPollTimer !== null) return
    if (!get(conversations).some((conversation) => conversation.running)) return
    runPollTimer = setTimeout(() => {
      runPollTimer = null
      void loadConversations().finally(scheduleRunPolling)
    }, 2000)
  }

  $: if (active && $conversations.some((conversation) => conversation.running)) {
    scheduleRunPolling()
  } else if (runPollTimer !== null) {
    clearTimeout(runPollTimer)
    runPollTimer = null
  }

  async function markActiveConversationSeen(): Promise<void> {
    if (
      !active ||
      streamEl === null ||
      !stickToBottom ||
      document.visibilityState !== 'visible' ||
      !document.hasFocus()
    ) {
      return
    }
    const detail = get(chatDetail)
    if (detail === null || detail.conversation.id !== $activeConversationId) return
    const turnId = latestTerminalTurnId(detail.turns)
    if (turnId === null || detail.conversation.lastSeenTerminalTurnId === turnId) return
    const attempt = `${detail.conversation.id}:${turnId}`
    if (seenAttempt === attempt) return
    seenAttempt = attempt
    try {
      await markConversationSeen(detail.conversation.id, turnId)
    } catch {
      if (seenAttempt === attempt) seenAttempt = ''
    }
  }

  async function refreshConversationList(): Promise<void> {
    await loadConversations()
    scheduleRunPolling()
  }

  function onChatWindowFocus(): void {
    if (!active) return
    void refreshConversationList()
    void markActiveConversationSeen()
    if (teamConversationId !== '') void refreshTeams(teamConversationId)
  }

  function onChatVisibilityChange(): void {
    if (!active || document.visibilityState !== 'visible') return
    void refreshConversationList()
    void markActiveConversationSeen()
    if (teamConversationId !== '') void refreshTeams(teamConversationId)
  }

  function clearTeamPolling(): void {
    if (teamPollTimer !== null) {
      clearTimeout(teamPollTimer)
      teamPollTimer = null
    }
  }

  function isTeamTurn(turn: ChatTurnView): turn is TeamChatTurnView {
    return turn.origin?.kind === 'team'
  }

  function isSystemTurn(turn: ChatTurnView): turn is SystemChatTurnView {
    return turn.origin?.kind === 'system'
  }

  function isLeadTeamReply(turn: ChatTurnView): turn is TeamChatTurnView {
    return isTeamTurn(turn) && turn.origin.recipient.kind === 'lead' && turn.runId !== null
  }

  interface ChatRenderRow {
    key: string
    team: boolean
    turns: ChatTurnView[]
  }

  function buildChatRenderRows(turns: ChatTurnView[]): ChatRenderRow[] {
    const rows: ChatRenderRow[] = []
    for (let index = 0; index < turns.length; index += 1) {
      const turn = turns[index]!
      if (!isTeamTurn(turn)) {
        rows.push({ key: turn.id, team: false, turns: [turn] })
        continue
      }
      const grouped = [turn]
      let cursor = index + 1
      while (cursor < turns.length) {
        const candidate = turns[cursor]!
        if (!isTeamTurn(candidate) || candidate.origin.teamId !== turn.origin.teamId) break
        grouped.push(candidate)
        cursor += 1
      }
      rows.push({ key: `team-process:${turn.id}`, team: true, turns: grouped })
      index = cursor - 1
    }
    return rows
  }

  function scheduleTeamPolling(): void {
    if (!teamSupported || !active || chatPageDestroyed || teamPollTimer !== null || teamRequestInFlight) return
    if (teamConversationId === '' || !teamNeedsPolling(teamStates)) return
    teamPollTimer = setTimeout(() => {
      teamPollTimer = null
      void refreshTeams(teamConversationId)
    }, 2000)
  }

  function syncTeamConversation(conversationId: string): void {
    if (conversationId === teamConversationId) return
    teamConversationId = conversationId
    railModeTeamId = ''
    railMode = 'files'
    collaborationRailOpen = false
    teamLoadedConversation = ''
    teamStates = []
    teamLoadError = ''
    teamActionBusyId = ''
    teamActionKind = ''
    teamDeliveryBusyId = ''
    teamErrors = {}
    teamWorktreeIssues = {}
    teamReadOnlyReviews = {}
    teamWorktreePreflightKeys = {}
    teamChangeBusyId = ''
    teamChangeAction = ''
    teamChangeErrors = {}
    teamEndingId = ''
    teamRelaunchBusyId = ''
    viewedEndedTeamId = ''
    teamRequestConversation = ''
    teamRequestInFlight = false
    teamChatRefreshQueuedFor = ''
    teamRequestSeq += 1
    clearTeamPolling()
  }

  function teamStateSignature(states: TeamState[]): string {
    return states
      .map((state) => `${state.id}:${state.revision}:${state.team?.status ?? state.proposal.status}`)
      .sort()
      .join('|')
  }

  async function refreshTeamTimeline(conversationId: string): Promise<void> {
    if (conversationId === '' || conversationId !== teamConversationId || !active) return
    if (teamChatRefreshRunning) {
      teamChatRefreshQueuedFor = conversationId
      return
    }
    teamChatRefreshRunning = true
    try {
      await refreshConversation(conversationId)
    } finally {
      teamChatRefreshRunning = false
      const queued = teamChatRefreshQueuedFor
      teamChatRefreshQueuedFor = ''
      if (queued !== '' && queued === teamConversationId && active) {
        void refreshTeamTimeline(queued)
      }
    }
  }

  function replaceTeamState(updated: TeamState): void {
    teamRequestSeq += 1
    teamRequestConversation = ''
    teamRequestInFlight = false
    clearTeamPolling()
    const existing = teamStates.some((state) => state.id === updated.id)
    teamStates = existing
      ? teamStates.map((state) => (state.id === updated.id ? updated : state))
      : [...teamStates, updated]
    teamLoadedConversation = teamConversationId
    scheduleTeamPolling()
  }

  async function refreshTeams(conversationId = teamConversationId): Promise<void> {
    if (!teamSupported) {
      teamStates = []
      teamLoadError = ''
      teamLoadedConversation = conversationId
      return
    }
    if (
      conversationId === '' ||
      conversationId !== teamConversationId ||
      !active ||
      chatPageDestroyed ||
      (teamRequestInFlight && teamRequestConversation === conversationId)
    ) {
      return
    }
    const seq = ++teamRequestSeq
    teamRequestConversation = conversationId
    teamRequestInFlight = true
    try {
      const previousSignature = teamStateSignature(teamStates)
      const next = await fetchConversationTeams(conversationId)
      if (
        seq !== teamRequestSeq ||
        conversationId !== teamConversationId ||
        !active ||
        chatPageDestroyed
      ) {
        return
      }
      const timelineChanged = previousSignature !== teamStateSignature(next)
      teamStates = next
      const pending = pendingTeamState(next)
      if (pending !== null) void preflightTeamWorktree(pending)
      const firstLoad = teamLoadedConversation !== conversationId
      const preferred = visibleTeamState(next)
      if (firstLoad || (preferred?.id ?? '') !== railModeTeamId) {
        railModeTeamId = preferred?.id ?? ''
        if (
          preferred !== null &&
          (preferred.proposal.status === 'pending' || preferred.team?.status === 'active')
        ) {
          railMode = 'collaboration'
          collaborationRailOpen = preferred.team === null
        } else if (preferred === null) {
          railMode = activeConversation?.collaboration === true ? 'collaboration' : 'files'
          collaborationRailOpen = activeConversation?.collaboration === true
        }
      }
      teamLoadedConversation = conversationId
      teamLoadError = ''
      if (
        timelineChanged ||
        teamLeadReplyNeedsBinding(next, get(chatDetail)?.turns ?? [])
      ) {
        void refreshTeamTimeline(conversationId)
      }
    } catch (err) {
      if (seq === teamRequestSeq && conversationId === teamConversationId && active) {
        teamLoadError = err instanceof Error ? err.message : String(err)
      }
    } finally {
      if (seq === teamRequestSeq) {
        teamRequestInFlight = false
        scheduleTeamPolling()
      }
    }
  }

  function teamErrorText(error: unknown, stop = false): string {
    if (stop && error instanceof ApiError) {
      const code = (error.body as { code?: unknown } | null)?.code
      if (code === 'team_stop_pending') return $t('chat.team.endPending')
    }
    return error instanceof Error ? error.message : String(error)
  }

  function teamErrorCode(error: unknown): string {
    if (!(error instanceof ApiError)) return ''
    const code = (error.body as { code?: unknown } | null)?.code
    return typeof code === 'string' ? code : ''
  }

  function teamStateForMessage(messageId: string): TeamState | null {
    return (
      teamStates.find((state) => state.messages.some((message) => message.id === messageId)) ?? null
    )
  }

  type WorkspaceFixResult = { ok: true } | { ok: false; message: string }

  async function sendWorkspaceFixToLead(
    title: string,
    error: unknown,
    mode: 'prepare' | 'inspect' = 'inspect',
  ): Promise<WorkspaceFixResult> {
    if (runningTurn !== null || sending) {
      return { ok: false, message: $t('chat.team.worktreeFixBusy') }
    }
    if (input.trim() !== '' || pending.length > 0) {
      return { ok: false, message: $t('chat.team.worktreeFixDraft') }
    }

    const conversationId = get(activeConversationId)
    if (conversationId === null) {
      return { ok: false, message: teamErrorText(error) }
    }
    const prompt = $t(mode === 'prepare'
      ? 'chat.team.worktreePreparePrompt'
      : 'chat.team.worktreeFixPrompt', {
      title,
      reason: teamErrorText(error),
    })
    teamActionKind = mode === 'prepare' ? 'prepare' : 'inspect'
    input = prompt
    await send()
    if (errorText !== '' || get(activeConversationId) !== conversationId || input === prompt) {
      if (get(activeConversationId) === conversationId && input === prompt) input = ''
      return {
        ok: false,
        message: errorText !== '' ? errorText : $t('chat.team.worktreeFixUnresolved'),
      }
    }
    const runId = get(chatLiveRunId)
    if (runId === null || !(await waitForRun(runId, conversationId))) {
      return { ok: false, message: $t('chat.team.worktreeFixUnresolved') }
    }
    return { ok: true }
  }

  async function confirmTeamProposal(state: TeamState): Promise<void> {
    if (teamActionBusyId !== '' || teamEndingId !== '' || teamDeliveryBusyId !== '') return
    teamActionBusyId = state.id
    teamActionKind = 'confirm'
    teamErrors = { ...teamErrors, [state.id]: '' }
    teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: '' }
    try {
      replaceTeamState(await confirmTeam(state.id))
      teamReadOnlyReviews = { ...teamReadOnlyReviews, [state.id]: false }
      await refresh()
    } catch (err) {
      if (teamErrorCode(err) === 'team_worktree_not_ready') {
        teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: teamErrorText(err) }
      } else {
        teamErrors = { ...teamErrors, [state.id]: teamErrorText(err) }
      }
      void refreshTeams(teamConversationId)
    } finally {
      if (teamActionBusyId === state.id) {
        teamActionBusyId = ''
        teamActionKind = ''
      }
    }
  }

  async function preflightTeamWorktree(state: TeamState, force = false): Promise<void> {
    if (state.proposal.status !== 'pending' || state.team !== null) return
    const key = `${state.id}:${state.revision}`
    if (!force && teamWorktreePreflightKeys[key] !== undefined) return
    teamWorktreePreflightKeys = { ...teamWorktreePreflightKeys, [key]: 'checking' }
    try {
      const readiness = await fetchTeamWorktreeReadiness(state.id)
      const current = teamStates.find((candidate) => candidate.id === state.id)
      if (current?.revision !== state.revision) return
      teamWorktreePreflightKeys = {
        ...teamWorktreePreflightKeys,
        [key]: readiness.ready ? 'ready' : 'blocked',
      }
      if (!readiness.ready) {
        teamWorktreeIssues = {
          ...teamWorktreeIssues,
          [state.id]: readiness.reason ?? $t('chat.team.worktreeStalled'),
        }
      } else {
        teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: '' }
      }
    } catch {
      teamWorktreePreflightKeys = Object.fromEntries(
        Object.entries(teamWorktreePreflightKeys).filter(([candidate]) => candidate !== key),
      )
    }
  }

  async function prepareTeamProposalWorktree(state: TeamState): Promise<void> {
    if (teamActionBusyId !== '' || teamEndingId !== '' || teamDeliveryBusyId !== '') return
    const reason = teamWorktreeIssues[state.id] ?? $t('chat.team.worktreeStalled')
    const approved = await askConfirm({
      title: $t('chat.team.worktreePrepareConfirmTitle'),
      message: $t('chat.team.worktreePrepareConfirmMessage'),
      confirmLabel: $t('chat.team.worktreePrepareConfirmLabel'),
    })
    if (!approved) return

    teamActionBusyId = state.id
    teamActionKind = 'prepare'
    teamErrors = { ...teamErrors, [state.id]: '' }
    const before = teamProposalDecisionSignature(state)
    try {
      const fix = await sendWorkspaceFixToLead(state.proposal.title, reason, 'prepare')
      if (!fix.ok) {
        teamErrors = { ...teamErrors, [state.id]: fix.message }
        return
      }
      const updated = await fetchTeam(state.id)
      replaceTeamState(updated)
      if (teamProposalDecisionSignature(updated) !== before) {
        teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: '' }
        teamReadOnlyReviews = { ...teamReadOnlyReviews, [state.id]: false }
        teamErrors = { ...teamErrors, [state.id]: $t('chat.team.worktreeChanged') }
        return
      }
      if (updated.proposal.status !== 'pending' || updated.team !== null) return
      try {
        replaceTeamState(await confirmTeam(state.id))
        teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: '' }
        teamReadOnlyReviews = { ...teamReadOnlyReviews, [state.id]: false }
        await refresh()
      } catch (err) {
        if (teamErrorCode(err) === 'team_worktree_not_ready') {
          teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: teamErrorText(err) }
        } else {
          teamErrors = { ...teamErrors, [state.id]: teamErrorText(err) }
        }
        void refreshTeams(teamConversationId)
      }
    } catch (err) {
      teamErrors = { ...teamErrors, [state.id]: teamErrorText(err) }
      void refreshTeams(teamConversationId)
    } finally {
      if (teamActionBusyId === state.id) {
        teamActionBusyId = ''
        teamActionKind = ''
      }
    }
  }

  async function inspectTeamWorkspace(state: TeamState, reason?: string): Promise<void> {
    if (teamActionBusyId !== '' || teamEndingId !== '' || teamDeliveryBusyId !== '') return
    teamActionBusyId = state.id
    teamActionKind = 'inspect'
    teamErrors = { ...teamErrors, [state.id]: '' }
    const before = teamProposalDecisionSignature(state)
    try {
      const fix = await sendWorkspaceFixToLead(
        state.proposal.title,
        reason ?? teamWorktreeIssues[state.id] ?? $t('chat.team.worktreeStalled'),
        'inspect',
      )
      if (!fix.ok) {
        teamErrors = { ...teamErrors, [state.id]: fix.message }
        return
      }
      const updated = await fetchTeam(state.id)
      replaceTeamState(updated)
      if (teamProposalDecisionSignature(updated) !== before) {
        teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: '' }
        teamReadOnlyReviews = { ...teamReadOnlyReviews, [state.id]: false }
        teamErrors = { ...teamErrors, [state.id]: $t('chat.team.worktreeChanged') }
      } else {
        await preflightTeamWorktree(updated, true)
      }
      await refresh()
    } catch (err) {
      teamErrors = { ...teamErrors, [state.id]: teamErrorText(err) }
      void refreshTeams(teamConversationId)
    } finally {
      if (teamActionBusyId === state.id) {
        teamActionBusyId = ''
        teamActionKind = ''
      }
    }
  }

  async function makeProposalReadOnly(state: TeamState): Promise<void> {
    if (teamActionBusyId !== '' || teamEndingId !== '' || teamDeliveryBusyId !== '') return
    teamActionBusyId = state.id
    teamActionKind = 'readonly'
    teamErrors = { ...teamErrors, [state.id]: '' }
    try {
      replaceTeamState(await makeTeamProposalReadOnly(state.id))
      teamWorktreeIssues = { ...teamWorktreeIssues, [state.id]: '' }
      teamReadOnlyReviews = { ...teamReadOnlyReviews, [state.id]: true }
      await refresh()
      showToast($t('chat.team.worktreeReadOnlyDone'))
    } catch (err) {
      teamErrors = { ...teamErrors, [state.id]: teamErrorText(err) }
      void refreshTeams(teamConversationId)
    } finally {
      if (teamActionBusyId === state.id) {
        teamActionBusyId = ''
        teamActionKind = ''
      }
    }
  }

  async function cancelTeamProposal(state: TeamState): Promise<void> {
    if (teamActionBusyId !== '' || teamEndingId !== '' || teamDeliveryBusyId !== '') return
    teamActionBusyId = state.id
    teamActionKind = 'cancel'
    teamErrors = { ...teamErrors, [state.id]: '' }
    try {
      replaceTeamState(await cancelTeam(state.id))
      await refresh()
    } catch (err) {
      teamErrors = { ...teamErrors, [state.id]: teamErrorText(err) }
      void refreshTeams(teamConversationId)
    } finally {
      if (teamActionBusyId === state.id) {
        teamActionBusyId = ''
        teamActionKind = ''
      }
    }
  }

  async function resolveTeamChange(
    state: TeamState,
    changeId: string,
    action: 'approve' | 'decline',
  ): Promise<void> {
    if (teamChangeBusyId !== '') return
    teamChangeBusyId = changeId
    teamChangeAction = action
    teamChangeErrors = { ...teamChangeErrors, [changeId]: '' }
    try {
      const updated = action === 'approve'
        ? await approveTeamChange(state.id, changeId)
        : await declineTeamChange(state.id, changeId)
      replaceTeamState(updated)
      await refresh()
      showToast($t(action === 'approve'
        ? 'chat.team.changeApproved'
        : 'chat.team.changeDeclined'))
    } catch (err) {
      teamChangeErrors = {
        ...teamChangeErrors,
        [changeId]: teamErrorCode(err) === 'team_worktree_not_ready'
          ? $t('chat.team.worktreeChangeBlocked')
          : teamErrorText(err),
      }
      void refreshTeams(teamConversationId)
    } finally {
      if (teamChangeBusyId === changeId) {
        teamChangeBusyId = ''
        teamChangeAction = ''
      }
    }
  }

  async function endActiveTeam(state: TeamState): Promise<void> {
    if (teamEndingId !== '' || teamActionBusyId !== '' || teamDeliveryBusyId !== '') return
    const approved = await askConfirm({
      title: $t('chat.team.endConfirmTitle'),
      message: $t('chat.team.endConfirmMessage'),
      confirmLabel: $t('chat.team.endConfirmLabel'),
      danger: true,
    })
    if (!approved) return
    teamEndingId = state.id
    teamErrors = { ...teamErrors, [state.id]: '' }
    try {
      replaceTeamState(await endTeam(state.id))
      viewedEndedTeamId = ''
      railMode = 'files'
      collaborationRailOpen = false
      await refresh()
      showToast($t('chat.team.ended'))
    } catch (err) {
      teamErrors = { ...teamErrors, [state.id]: teamErrorText(err, true) }
      void refreshTeams(teamConversationId)
    } finally {
      if (teamEndingId === state.id) teamEndingId = ''
    }
  }

  function viewEndedTeam(state: TeamState): void {
    viewedEndedTeamId = state.id
    railMode = 'collaboration'
    collaborationRailOpen = true
  }

  async function relaunchTeam(state: TeamState): Promise<void> {
    if (runningTurn !== null || sending) {
      showToast($t('chat.team.relaunchBusyToast'))
      return
    }
    if (input.trim() !== '' || pending.length > 0) {
      showToast($t('chat.team.relaunchDraftToast'))
      return
    }
    const conversationId = get(activeConversationId)
    if (conversationId === null) return
    const prompt = $t('chat.team.relaunchPrompt', { title: state.proposal.title })
    teamRelaunchBusyId = state.id
    input = prompt
    try {
      await send()
      const failed =
        get(activeConversationId) !== conversationId || input === prompt || errorText !== ''
      if (failed) {
        if (input === prompt) input = ''
        showToast($t('chat.team.relaunchFailed'))
      }
    } finally {
      if (teamRelaunchBusyId === state.id) teamRelaunchBusyId = ''
    }
  }

  async function confirmUndelivered(messageId: string): Promise<void> {
    if (teamActionBusyId !== '' || teamDeliveryBusyId !== '' || teamEndingId !== '') return
    const approved = await askConfirm({
      title: $t('chat.team.deliveryConfirmTitle'),
      message: $t('chat.team.deliveryConfirmMessage'),
      confirmLabel: $t('chat.team.deliveryConfirmLabel'),
      danger: true,
    })
    if (!approved) return
    if (teamActionBusyId !== '' || teamDeliveryBusyId !== '' || teamEndingId !== '') return
    const state = teamStateForMessage(messageId)
    const before = state?.messages.find((message) => message.id === messageId)
    if (state === null || before?.state !== 'delivery_unknown') {
      void refreshTeams(teamConversationId)
      return
    }
    teamDeliveryBusyId = messageId
    teamErrors = { ...teamErrors, [state.id]: '' }
    try {
      const updated = await confirmTeamMessageUndelivered(state.id, messageId)
      const after = updated.messages.find((message) => message.id === messageId)
      const restored =
        before.acceptedRunId !== null && after?.acceptedRunId === before.acceptedRunId
      replaceTeamState(updated)
      await refresh()
      showToast($t(restored ? 'chat.team.deliveryRestored' : 'chat.team.deliveryRetried'))
    } catch (err) {
      teamErrors = { ...teamErrors, [state.id]: teamErrorText(err) }
      showToast(teamErrorText(err))
      void refreshTeams(teamConversationId)
    } finally {
      if (teamDeliveryBusyId === messageId) teamDeliveryBusyId = ''
    }
  }
  /**
   * 下拉里当前选的那一项，值是 `agent:<id>` / `skill:<id>`。
   *
   * ⚠️ 存"选了什么"而不是"选了谁"：选项里有两类东西（执行者、以及每一条 skill），
   *    而使用者点的那一项目前必须原样留在框里——直接把 agentId 绑上去的话，选完
   *    skill 之后框里会跳成某个执行者的名字，看起来像点错了。
   */
  let draftChoice = ''
  let draftingExperiment = false
  let draftingCollaboration = false
  $: draftForm = chatDraftForm(
    draftingExperiment ? 'experiment' : draftingCollaboration ? 'collaboration' : 'conversation',
  )
  /**
   * 这一项**实际**意味着什么：绑谁 + 额外带哪条 skill。
   *
   * 由 `applyChoice` 算（纯函数、有测试），界面不写第二份判断。
   */
  let draftPick: DraftPick = { agentId: '', skillId: '' }
  let draftDesignTarget: PlatformDesignTarget | null = null
  // ── 右栏底部那一栏「工作目录的文件」──
  /** 默认**收起**：头部那一行常驻并写出条数，值不值得点开由使用者判断。 */
  /**
   * ★ 2026-12（使用者："我想要类似任务页中的『工作目录的文件』的样式"，随后又定了三件事：
   *   头别挤、可以收起来/展开、附件三颗在右侧底部）：那一栏从**栏脚的折叠面板**改成
   *   **右侧一列**，形状照任务页（`.result-grid` + `.col-head` + `WorkDirTree`）。
   *
   *   · 默认展开；`»` 收起成一条 2.25rem 的**竖条**（写着这一栏叫什么 + 几项），点它展开；
   *   · 收/展记在 localStorage：它是"我这一屏怎么排"，与主题一样属于偏好，不该每次重开都忘；
   *   · 附件三颗（引用对话 / 传文件 / 传目录）住**右栏底部**——栏里是"这个目录现在有什么"，
   *     三颗是"再往里加点什么"，同一件事；右栏收起时它们落回输入条上方（加材料的入口不能消失）。
   */
  let filesRailOpen = true
  const FILES_RAIL_KEY = 'agentdeck.chat.files-rail'
  function readFilesRail(): boolean {
    try {
      return localStorage.getItem(FILES_RAIL_KEY) !== '0'
    } catch {
      return true
    }
  }
  function setFilesRail(open: boolean): void {
    filesRailOpen = open
    try {
      localStorage.setItem(FILES_RAIL_KEY, open ? '1' : '0')
    } catch {
      // 隐私模式存不上：本次会话仍然生效
    }
  }
  /** 手动「刷新」与"一轮跑完"都靠它触发重取（它进 reloadKey）。 */
  let filesTick = 0
  /** 顶层有几项——由 `WorkDirTree` 报上来（列表住在它那里）。 */
  let filesCount = 0

  // ── 动态团队：聊天时间线与右侧协作面板 ──
  let teamStates: TeamState[] = []
  let teamConversationId = ''
  let teamLoadedConversation = ''
  let teamPollTimer: ReturnType<typeof setTimeout> | null = null
  let teamRequestSeq = 0
  let teamRequestConversation = ''
  let teamRequestInFlight = false
  let teamChatRefreshRunning = false
  let teamChatRefreshQueuedFor = ''
  let teamLoadError = ''
  let teamActionBusyId = ''
  let teamActionKind: 'confirm' | 'prepare' | 'inspect' | 'readonly' | 'cancel' | '' = ''
  let teamDeliveryBusyId = ''
  let teamErrors: Record<string, string> = {}
  let teamWorktreeIssues: Record<string, string> = {}
  let teamReadOnlyReviews: Record<string, boolean> = {}
  let teamWorktreePreflightKeys: Record<string, string> = {}
  let teamChangeBusyId = ''
  let teamChangeAction: 'approve' | 'decline' | 'fix' | '' = ''
  let teamChangeErrors: Record<string, string> = {}
  let teamEndingId = ''
  let teamRelaunchBusyId = ''
  let railMode: ChatRailMode = 'files'
  let railModeTeamId = ''
  let viewedEndedTeamId = ''
  let collaborationRailOpen = false
  let workspaceRecoveryPromptedTeamId = ''
  let railNeedsWorkspaceRecovery = false
  $: railHasExperiment = activeConversation?.experimentId !== undefined
  let teamSupported = false
  /**
   * ★★ D463（使用者："里面有很多路径……只显示路径，不能点击打开，有点不方便"）：
   * 正文里点一个文件路径 ⇒ 用**应用内的** `FileViewer` 打开它（不是浏览器新标签页）。
   *
   * 为什么不用新标签页：markdown 链接那条老路已经能点（`/api/runs/:id/file?path=`），
   * 但那是"把原文当网页发出去"，看得到、改不了、也回不来。文件树点文件名进的是
   * `FileViewer`（能看能改能存），正文里的路径应当是同一个去处。
   *
   * `null` = 关着。`base` 用 `actualWorkDir`：相对路径从工作目录解析，绝对路径与
   * `~` 原样交给 daemon；能否读取和保存都由 daemon 的打开计划决定。
   */
  let pathViewer: WorkDirFile | null = null
  let commandLogViewer: CommandProcessLogTarget | null = null
  /** ★ D467：这次点进来的路径带的行号（`null` = 不跳）。 */
  let pathViewerLine: number | null = null
  /** HTML 链接里的页面片段；只有渲染页会用到它。 */
  let pathViewerFragment: string | null = null
  let openingPath = ''
  /**
   * ★★ D466：正文里那些路径**到底在不在工作目录里**。
   *
   * 渲染期只做形状判断（不碰文件系统）。存在性由这里**事后批量问一次**：
   * 一条消息里的候选路径攒成一个请求（去抖 400ms，流式输出时不会每帧都发），
   * 回来之后不存在的那些在正文里**淡化、变成不可点**——省得"看着能点、点了才知道没有"。
   *
   * 键 = `对话 id | 相对路径`（换对话不会串），值 = 存在与否。
   * `pathVerifyTick` 只用来**触发重渲染**（渲染是纯函数，结果变了得让它重跑）。
   */
  const pathExists = new Map<string, boolean>()
  let pathVerifyTick = 0
  let pathVerifyTimer: ReturnType<typeof setTimeout> | null = null
  let pathVerifyPending = false
  const markdownCache = new ChatRenderCache((input) => {
    const hrefOf = (href: string): string =>
      /^https?:/i.test(href) ? href : `/api/runs/${input.runId}/file?path=${encodeURIComponent(href)}`
    const fileHrefOf = (href: string): string =>
      input.runId === null ? hrefOf(href) : runMarkdownHrefUrl(input.runId, href)
    return renderMarkdown(input.source, {
      html: input.htmlMode,
      resolveAsset: (href: string): string =>
        fileKindOf('text/plain', href) === 'markdown' ? fileHrefOf(href) : hrefOf(href),
      filePaths: { href: fileHrefOf, missing: isMissingPath },
    })
  })

  /** 这些路径里，哪个已知**不存在**（只答"确认没有"的那种；没查过的照旧可点）。 */
  function isMissingPath(rel: string): boolean {
    // 让模板/渲染对 `pathVerifyTick` 产生依赖（legacy 反应式看不见 Map 的变化）
    void pathVerifyTick
    if (activeConversation === null) return false
    return pathExists.get(`${activeConversation.id}|${rel}`) === false
  }

  /**
   * 攒一攒再问：把所有轮次正文里**还没查过**的路径合成一次请求。
   *
   * ⚠️ 不能每条路径各发一次：一条长回答能有几十个路径（使用者那个 vault 对话就是），
   * 几十个请求会把"只是看一眼回答"变成一串网络往返。
   */
  function schedulePathVerify(): void {
    if (activeConversation === null) return
    if (pathVerifyTimer !== null) clearTimeout(pathVerifyTimer)
    pathVerifyTimer = setTimeout(() => {
      pathVerifyTimer = null
      void runPathVerify()
    }, 400)
  }

  async function runPathVerify(): Promise<void> {
    const conversation = activeConversation
    if (conversation === null || pathVerifyPending) return
    const wanted: string[] = []
    for (const turn of activeTurns) {
      if (!turn.output) continue
      for (const rel of candidateFilePaths(turn.output)) {
        if (!pathExists.has(`${conversation.id}|${rel}`)) wanted.push(rel)
      }
    }
    if (wanted.length === 0) return
    pathVerifyPending = true
    try {
      const qs = wanted.map((rel) => `path=${encodeURIComponent(rel)}`).join('&')
      const answer = await readApi<{ paths: Record<string, boolean> }>(
        `/api/conversations/${conversation.id}/exists?${qs}`,
      )
      for (const [rel, ok] of Object.entries(answer.paths)) {
        pathExists.set(`${conversation.id}|${rel}`, ok)
      }
      pathVerifyTick += 1
    } catch {
      // 查不到就当"没查过"（路径照旧可点）——这条只是锦上添花，不该因此报错打断阅读
    } finally {
      pathVerifyPending = false
    }
  }
  let input = ''
  let sending = false
  /**
   * ★★ D493（使用者："输入框是每个对话共享的，这样不合理，我没有办法切换了"）：
   * 草稿按**对话**分开存——切走时存、切回来时取回。
   *
   * 原来这里是**整页一个 `input`**，而 `select()` 切对话时清了别的状态、唯独没清它。
   * 后果第二条是正确性问题：在 A 打的字，在 B 里按回车就**发给了 B**，而界面上没有任何
   * 东西提示"这是 A 的草稿"。
   *
   * `inputOwner` = 这一框文字属于谁（对话 id，或起草态的 `new`）。它跟着
   * `drafting` / `$activeConversationId` 变；一变就先存旧的、再取新的。
   */
  let inputOwner = ''
  let draftTimer: ReturnType<typeof setTimeout> | null = null

  $: nextOwner = drafting ? DRAFT_NEW : ($activeConversationId ?? '')
  $: if (nextOwner !== inputOwner) {
    // 先把**上一份**存起来（空串会自动删键），再把新的取出来
    writeDraft(inputOwner, input)
    inputOwner = nextOwner
    input = nextOwner === '' ? '' : readDraft(nextOwner)
    // 弹层可见性是由内容算出来的，换框时"上次按 Esc 关掉"那个标记不该跟过来
    slashDismissed = ''
    slashIndex = 0
  }
  /** 打字时顺手存（防抖 300ms：每敲一个字都写一次 localStorage 太吵）。 */
  $: if (inputOwner !== '') {
    const owner = inputOwner
    const text = input
    if (draftTimer !== null) clearTimeout(draftTimer)
    draftTimer = setTimeout(() => {
      writeDraft(owner, text)
    }, 300)
  }

  /**
   * ── 内置斜杠命令（`/kb` 这类，2026-12）──
   *
   * 三条约定，全部写在这里而不是散在模板里（这个仓库的界面判断只有一处出处）：
   *   · 命令清单来自 daemon（`GET /api/slash`），**前端不硬编码命令名**；
   *   · 弹层只在**已建对话**时出现：命令展开要拿这个对话的工作目录，起草态还没有；
   *   · 弹层可见性**由输入框内容算出来**（不是开关状态）——输入一变它就自己开合，
   *     不会出现"状态说开着、字已经删了"这种两边不一致的场面。
   */
  let slashCommands: SlashCommandInfo[] = []
  /** 弹层里高亮第几行（↑↓ 改它）。 */
  let slashIndex = 0
  /**
   * 按 Esc 关掉的那一次：记下"当时的输入"。
   *
   * 可见性是算出来的，所以要挡住它只能记一个"这一份输入我不弹"的标记；输入一变
   * （人继续打字）标记就对不上，弹层照常回来。
   */
  let slashDismissed = ''

  /** 这个 daemon 有没有斜杠命令接口（旧 daemon 上没有 ⇒ 不弹、也不发那个请求）。 */
  $: slashSupported = ($identity?.capabilities ?? []).includes('slash-commands')
  /** 现在该弹哪几行。 */
  $: slashItems =
    slashSupported && activeConversation !== null ? slashSuggestions(input, slashCommands) : []
  /**
   * 弹层开不开。**名字敲完整就收起来**（`/kb` 之后按 Enter 应该直接发送，
   * 而不是先插入一个空格再要人按第二次）。
   */
  $: slashOpen =
    slashItems.length > 0 && !slashWordComplete(input, slashCommands) && input !== slashDismissed
  $: slashActiveIndex = Math.min(slashIndex, Math.max(slashItems.length - 1, 0))

  /**
   * ★★ D520：命令多到 60+ 条时，菜单有高度上限、自己在滚——于是**键盘移动高亮**必须把它
   *   滚进视野，否则按 ↑↓ 走到可视区外，屏幕上看不出选中了哪一条。
   */
  async function scrollActiveSlashIntoView(): Promise<void> {
    await tick()
    document
      .querySelector('[data-slash-menu] button.active')
      ?.scrollIntoView({ block: 'nearest' })
  }
  $: if (slashOpen && slashActiveIndex >= 0) void scrollActiveSlashIntoView()

  /**
   * 弹层打开时接管键盘：↑↓ 换行、Enter/Tab 选中、Esc 收起。
   *
   * ⚠️ 必须挂在**捕获阶段**（外层 `onkeydowncapture`）：`ChatComposer` 自己的
   *   "Enter 发送"挂在 textarea 上，冒泡到外面时**那一轮已经发出去了**。
   * ⚠️ 输入法组合期间一律不抢（中文输入时回车是"上屏"，不是"选中/发送"）——
   *   与 `ChatComposer` 里那条 `isComposing` 是同一个理由。
   */
  function onSlashKeydown(event: KeyboardEvent): void {
    if (!slashOpen) return
    if (event.isComposing) return
    const items = slashItems
    if (items.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      const step = event.key === 'ArrowDown' ? 1 : -1
      slashIndex = (slashActiveIndex + step + items.length) % items.length
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const picked = items[slashActiveIndex]
      if (picked === undefined) return
      event.preventDefault()
      event.stopPropagation()
      input = insertSlashCommand(input, picked.name)
      slashIndex = 0
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      slashDismissed = input
    }
  }

  /**
   * 清单是**每个执行者不同的**（★ D513：内置命令 + 这个执行者带的技能），所以它跟着
   * 对话走：换对话就重取一次。`slashCommandsFor` 记住"给哪个对话取的"，避免重复请求。
   */
  let slashCommandsFor = ''
  /**
   * 拿命令清单。**只在能力标志在时**发这个请求（旧 daemon 上这个路径是 404，
   * "撞一次 404 再自己吞掉"正是本仓库最讨厌的那种"看起来正常"）。
   *
   * ⚠️ 必须**跟随** `slashSupported`，不能写成 `onMount` 里只判一次：首屏那批请求
   *   （`App.svelte` 里 `loadIdentity()` 与它并行发）到得比本组件挂载晚，挂载那一刻
   *   `$identity` 还是 null ⇒ 一次性判断当场返回，而且**再也不会回来**。
   *   实测（真 daemon + 真浏览器）：开着聊天页首次加载，敲 `/` 什么都不弹；
   *   去任务页再回聊天页就好了——正是本仓库最熟悉的那类缺陷："弹层在，但没有代码
   *   路径让它出现"。
   */
  $: if (slashSupported && activeConversation !== null && slashCommandsFor !== activeConversation.id) {
    slashCommandsFor = activeConversation.id
    void (async () => {
      const id = activeConversation === null ? '' : activeConversation.id
      const items = await loadSlashCommands(id)
      // 换对话时可能已经有更新的请求在飞——只认"当前这个对话"的结果
      if (id === '') slashCommands = []
      else slashCommands = items
    })()
  }

  /**
   * 刚发出去、服务端还没确认的那一句。
   *
   * ⚠️ **全仓唯一一处乐观更新**（别处一律"先请求再重取"）。理由是这个界面
   *    的性质：输入框会在发送那一刻清空，如果屏幕上什么都不出现，那一瞬间
   *    使用者面对的是一个空聊天框——他无法区分"发出去了"和"刚才那句没了"。
   *    代价是它可能与服务端回来的那一轮短暂并存，所以取回数据后**必须**清掉。
   */
  let pendingText = ''
  let errorText = ''
  let renaming = false
  let renameValue = ''
  /**
   * 「新对话」界面上的工作目录设定（2026-10 起只在建对话时设一次；
   * 详情页只读）。空字符串 = 平台自动分配。
   */
  let draftWorkDir = ''
  let draftEphemeral = false
  /** 「浏览…」那颗按钮开的目录选择框（分批第 229 批；与输入框共享一个值，见模板）。 */
  let dirPickerOpen = false
  /**
   * ★★ D381：**这个目录已经是谁的工作目录**（填的时候就说，不等删的时候才发现）。
   *
   * 使用者昨天把它填成了另一个对话的目录，界面一个字都没说。现在输入框一变就去问
   * `/api/workdirs/usage`（防抖 300ms，只认最后一次输入：中途的响应回来晚了要丢掉，
   * 否则会把旧目录的占用说到新目录头上）。
   * ⚠️ 只是**提示**，不拦 —— 共用目录有时是有意的。
   */
  let workDirUsage: WorkDirUser[] = []
  let workDirUsageSeq = 0
  let workDirUsageTimer: ReturnType<typeof setTimeout> | null = null
  function refreshWorkDirUsage(path: string): void {
    if (workDirUsageTimer !== null) clearTimeout(workDirUsageTimer)
    const trimmed = path.trim()
    if (trimmed === '') {
      workDirUsage = []
      return
    }
    workDirUsageTimer = setTimeout(() => {
      const seq = ++workDirUsageSeq
      void readApi<{ users: WorkDirUser[] }>(
        `/api/workdirs/usage?path=${encodeURIComponent(trimmed)}`,
      )
        .then((out) => {
          // 只认最后一次：见上面那条注释
          if (seq === workDirUsageSeq) workDirUsage = out.users ?? []
        })
        .catch(() => {
          if (seq === workDirUsageSeq) workDirUsage = []
        })
    }, 300)
  }
  $: refreshWorkDirUsage(draftWorkDir)

  /**
   * ★ 分批第 240 批：**记忆**（聊天里的两个写入口）。
   *
   * 触发词是**全局一份**（设置在设置抽屉的「记忆」一节），来自身份接口——
   * 页面启动就有，聊天页不多一次请求。
   *
   * 两个入口都只写"人打的字"：
   *   ① **前缀触发**：输入框以触发词开头 ⇒ 发送前出现一枚 chip（可改 / 可不记）；
   *   ② **整理成记忆**：手动打开，把这段对话里"你说过的判断句"挑出来勾。
   */
  $: memPrefixes = $identity?.memoryPrefixes ?? []

  // ★ 分批第 281 批：语音的输出方式（`input` / `via-skill`）
  onMount(() => {
    if (!($identity?.capabilities ?? []).includes('voice-dictation')) return
    void (async () => {
      try {
        const res = await readApi<{ settings: { outputMode?: VoiceOutputMode } }>('/api/voice/vocab')
        voiceMode = res.settings.outputMode === 'via-skill' ? 'via-skill' : 'input'
      } catch {
        // 读不到就按默认（只回填）——这个方向永远是安全的
      }
    })()
  })
  /**
   * ★ 「改」按下去之后的**手动模式**（分批第 241 批修）。
   *
   * ⚠️ 第一版「改」只是 `input = memCandidate.text` —— 前缀被剥掉了，于是下一帧
   *    `stripMemoryPrefix` 返回 `null`，chip 消失、发送时**什么都不记**。
   *    也就是说那颗按钮看起来"改好了一句记忆"，实际把记忆改没了（静默丢数据，
   *    本仓库最忌讳的那种缺陷：界面上一切正常，只是没发生）。
   *    现在的语义是：改 = "这句我留着，但要换个说法再记"——手动模式下候选就是
   *    **输入框里的字本身**，改到哪记到哪，直到发出去或按「不记」。
   */
  let memForced = false
  /** 这一句要记的内容；`null` = 这不像"要记住"的一句话。 */
  $: memCandidate =
    !memEnabled
      ? null
      : memForced && input.trim() !== ''
        ? { text: input.trim(), prefix: '' }
        : stripMemoryPrefix(input, memPrefixes)
  /** 被「不记」跳过的那个候选（输入一变就复位）。 */
  let memSkip = ''
  let memLastInput = input
  $: if (input !== memLastInput) {
    memLastInput = input
    memSkip = ''
  }
  /**
   * ⚠️ D427（使用者："「已记进它的记忆 已记进它的记忆 1 条 撤销」这句话不需要，去掉"）：
   *   这里原来有 `memNotes`（turnId → 刚写进去的那几条 + 文案），用来在对话里挂一行
   *   常驻的「已记进它的记忆 · 撤销」。那一行现在换成 **toast**（5 秒后自己消失），
   *   "撤销"跟着搬进 toast 里——所以这一页不再需要记住"哪一轮写了什么"。
   */
  let tidyOpen = false
  /**
   * ★ 2026-11 设计定稿（§3.6）：「确认生成智能体」面板。
   * 按钮按条件出现（`hasAgentDraft`），不搞置灰——没有岗位卡时置灰按钮是一种半开的门。
   */
  /** 编排生成者的采纳面板（D135）。 */
  /**
   * 聊天页自己的「设置」抽屉（分批第 242 批）。
   *
   * 里面是**记忆触发词**：它管"你在聊天里怎么说话会被记住"，所以入口在这一页。
   * 第一版把它塞在全局 App 设置里，使用者的原话是「聊天有个设置，里面有触发词的设置」
   * ——配置找不着就等于没有（配置本身仍是全局一份，见 `ChatSettings.svelte` 头注释）。
   */
  let chatSettingsOpen = false
  /*
   * ★ 这里原来还有 `tidyNote`（整理记忆那一批的回执，挂在对话末尾那一行）。
   *   D427 起整理的回执也走 toast —— 与单轮那条是**同一句话、同一个去处**，
   *   两种"记进去了"的回执不该长得像两样东西。
   */
  /** 正在聊的那个智能体（记忆写进谁）。 */
  $: memAgentId = drafting ? draftPick.agentId : (activeConversation?.agentId ?? '')
  /**
   * ★ 分批第 245 批：**这个智能体的记忆功能开着吗**。
   *
   * 关着的时候三处一起消失：前缀 chip（"将记进它的记忆"）、写入口、「整理成记忆」那颗
   * 顶栏按钮。缺省 = 开（`!== false`）——老记录里没有这个键，而它们的记忆一直在用。
   *
   * ⚠️ 界面只是第一道：`POST /memory` 与 `memory-tidy` 在后端也各拒一遍
   *    （`memory_disabled`），否则缓存过的旧 bundle 还能往里写。
   */
  $: memEnabled = agentMemoryEnabled(memAgentId, $agents)

  /** 把一句（或多句）写成记忆；失败只说一句，不打断对话。 */
  async function captureMemory(
    agentId: string,
    entries: MemoryEntryInput[],
    forget?: string[],
  ): Promise<void> {
    if (agentId === '' || (entries.length === 0 && (forget ?? []).length === 0)) return
    const result = await saveMemories(agentId, { entries, ...(forget === undefined ? {} : { forget }) })
    if (!result.ok) {
      showToast(result.error)
      return
    }
    const ids = result.value.entries.map((entry) => entry.id)
    if (entries.length > 0) {
      /**
       * ★★ D427：回执是 **toast**，5 秒后自己消失（使用者定的）。
       *
       *   · 一句话说清**记了什么**：一条就是那句原话，一批就是条数；
       *   · 「撤销」放进 toast 里——它是这句话的第二件事，而"能撤的那几秒"正好就是这个
       *     toast 活着的那几秒（撤 = 把刚写的那几条删掉，软删，记录留在日志里）。
       *     ⚠️ 撤销**不能**跟着那一行一起删掉：`DELETE /api/agents/:id/memory/:id`
       *        会变成一个没有界面可点的路由（硬约束 5）。
       *   ⚠️ 时长给 5 秒（不是别的 toast 的 4 秒）：这一条**带一个动作**，得给人反应时间。
       */
      const savedMessage =
        entries.length === 1
          ? tx('chat.memorySavedOne', { text: entries[0]?.text ?? '' })
          : tx('chat.memorySavedMany', { n: String(entries.length) })
      showToast(result.warning === null ? savedMessage : `${savedMessage}；${result.warning}`, {
          ms: 5_000,
          action: {
            label: tx('chat.memoryUndo'),
            run: () => void deleteMemories(agentId, ids),
          },
        })
    } else if (result.warning !== null) {
      showToast(result.warning)
    }
  }

  /** 撤销那一次写入：把那几条删掉（软删——记录留在日志里）。 */
  async function deleteMemories(agentId: string, ids: string[]): Promise<void> {
    const result = await removeMemories(agentId, ids)
    if (!result.ok) showToast(result.error)
    else if (result.warning !== null) showToast(result.warning)
  }

  /*
   * ★★ D327：`adoptWorkflow()` / `adoptSkill()` 搬进各自那张卡片
   * （`ChatWorkflowCandidates.svelte` / `ChatSkillCandidates.svelte`）——按钮长在候选旁边，
   * 状态也跟着住进组件；页面只决定"落库之后跳哪一页"。
   */

  /**
   * 打开「整理成记忆」。
   *
   * ★ 分批第 243 批：这一页**不再自己拼候选**。整理的内容由一条分析 run 产出
   *   （`POST /api/conversations/{id}/memory-tidy`），对话框自己发起、自己轮询、
   *   自己把候选摆出来——使用者的要求是"分析整段对话"，而"人说过的话逐字列出"
   *   只是摘录，不是分析（agent 说过的判断根本不在里面）。
   */
  function openTidy(): void {
    tidyOpen = true
  }

  /**
   * 执行者名字（对话只存 id）。
   *
   * ⚠️ `$:` 先算成一张表，而**不是**在模板里调一个读 store 的函数：模板里的
   *    函数只跟踪表达式里看得见的标识符，函数体里读的 store 它看不见——
   *    表现是"agent 改了名，这一页不动"，而且没有任何报错。
   */
  /*
   * 名字表：**内置成员的显示名带「（内置）」**（D165，使用者要求）。
   * ⚠️ 一处定义、所有显示点共用（下拉、对话抬头、起草提示）——各写一份就会出现
   *   "下拉里有后缀、抬头里没有"这种半吊子。
   */
  $: agentNames = new Map(
    $agents.map((a) => [a.id as string, memberLabel(a, $t('agents.builtinNameSuffix'))]),
  )
  $: detail = $chatDetail
  /**
   * ★ 2026-11（D260）：**「收进编排库」在顶栏**（使用者："要放在顶栏，默认置灰，
   *   有检查到生成才可以用"）。
   *
   * 这页的动作是登记制（`setPageActions`），所以候选一变，这条登记会跟着重算：
   *   · 没有候选 ⇒ 那颗按钮**在、但置灰**（不拿掉——位置不动、语义明确，D214）；
   *   · 有候选但体检不过（`error` 级问题）⇒ 同样置灰（收了也会被服务端拒，卡片上写着原因）；
   *   · 可以收 ⇒ 点它 = 收**最新那条**（候选按新到旧排，卡片第一张就是它）。
   */
  /**
   * ★★ D324：**候选技能**（技能生成者在聊天里写下的 `skills-draft/<技能名>/`）。
   * 与候选编排同一套：卡片画"写成了什么"，顶栏那颗按钮才是动作。
   */
  $: skCandidates = $chatCandidates.skillCandidates

  /**
   * ★★ D492：**扫描出来的候选**（人点「扫描技能」才有）。
   *
   * 与上面那份 `skCandidates` 是两种来源，**故意分开**：
   *   · `skCandidates` = `skills-draft/`（生成者的产物，每轮自动出现，只有生成者能收）；
   *   · `skScanned` = 任意位置（判据是"目录里有 SKILL.md"，谁都能收）。
   * 分开的好处是老路一个字都不用改；界面仍是同一张候选卡片。
   */
  let skScanned: SkillCandidate[] = []
  let skScanBusy = false

  /** 扫描当前工作目录（只读；只报"扫到几个 / 撞没撞上限"，不解析文案）。 */
  async function scanSkills(announce = true): Promise<boolean> {
    if (skScanBusy) return false
    const id = $activeConversationId ?? ''
    if (id === '') return false
    skScanBusy = true
    try {
      const out = await scanSkillCandidates(id)
      if (get(activeConversationId) !== id) return false
      skScanned = out.candidates
      /*
       * ★★ D492（使用者："不需要提示『这个目录里没有 SKILL.md（扫了 0 个目录）』在聊天页，
       *   用 toast 的方式比较好"）：扫描结果**只用 toast 说**，不在消息流里留一行。
       *
       * 为什么 toast：那一行是**一次动作的回执**，不是内容——留在流里会跟真正的消息混在
       * 一起，还得跟着滚动走；而它的信息量只有"扫到几个"。卡片本身已经把"扫到了什么"
       * 说清了，所以"几个 / 空 / 撞上限"三件事都塞进 toast。
       */
      const okCount = out.candidates.filter((c) => !c.problems.some((p) => p.level === 'error')).length
      const base =
        out.candidates.length === 0
          ? $t('chat.skScanEmpty', { n: String(out.scanned.dirs) })
          : $t('chat.skScanResult', { n: String(out.candidates.length), ok: String(okCount) })
      const limit =
        out.scanned.hitLimit === null
          ? ''
          : $t('chat.skScanLimit', {
              limit: $t(`chat.skScanLimit.${out.scanned.hitLimit}` as 'chat.skScanLimit.depth'),
            })
      if (announce) showToast(`${base}${limit}`)
      return true
    } catch (err) {
      // 扫描失败 ≠ 没有技能：如实说一句（否则那颗按钮看起来像坏了）
      if (get(activeConversationId) === id) skScanned = []
      showToast(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      skScanBusy = false
    }
  }

  /** 换对话就把扫描结果清掉（它是"那一个目录"的派生视图，跟着对话走）。 */
  $: if ($activeConversationId !== undefined) {
    skScanned = []
  }

  $: wfCandidates = $chatCandidates.workflowCandidates
  $: triggerCandidates = $chatCandidates.triggerCandidates
  /**
   * ★ 2026-11（D263，使用者："聊天中不会自动往下滚动呢（建议如果滚动条在最下面，
   *   有新消息就要自动往下滚动）"）：**贴着底就走，滚上去了就别抢**。
   *
   * 判据是"**你**在哪儿"：滚动条离底 ≤8px 视为贴底（新内容进来就跟到底）；
   * 一旦你往上滚开，后续内容不再动你的位置——只有你**自己**滚回底部才重新贴上。
   *
   * ⚠️ 这些**不能用 runes**：本组件是 Svelte 5 的**遗留模式**（全文件 `$:`），
   *   `$state` / `$effect` / `$bindable` 一出现就整块报 "runes mode" 错（踩过两次）。
   *   所以：状态用 `let`，跟随用观察者，换对话用 `$:`。
   *
   * 回复是**流式**的（同一条气泡里的文字一直在长），store 只在轮次开始/结束变——
   * 所以还要观察消息流自身的变动，不能只盯 store。
   *
   * ★ 滚动位置和贴底意图都按对话保存：列表只有一个 DOM 节点，会话切换时浏览器会
   *   沿用同一个 `scrollTop`。不按对话存，就会把 A 的位置带到 B，再带回 A。
   */
  let streamEl: HTMLElement | null = null
  /** 现在是不是"贴底"（决定新内容进来要不要跟）。 */
  let stickToBottom = true
  let scrollConversation: string | null = null
  let restoreConversation: string | null = null
  let scrollRestoreVersion = 0
  let streamWatchersFor: HTMLElement | null = null
  let streamWatchersOff: (() => void) | null = null
  let refreshWhenVisible = false
  const scrollPositions = new ChatScrollPositions()

  /*
   * 长对话窗口化（242 轮不再挂 242 份完整内容 DOM）。
   *
   * 数据仍然全部留在 store 里，界面只为视口附近创建消息节点；其余轮次是等高占位，
   * 所以“加载更早”、滚动位置和搜索都还是以完整列表为坐标。已经挂载过的轮次会记下
   * 真实高度，下一次经过同一段时占位不会从 180px 跳成另一种估算值。
   *
   * 运行中的轮次由纯逻辑强制挂载：`RunLog` 卸载会断开它的 SSE，不能把“滚走看旧消息”
   * 变成“停止观察仍在执行的日志”。
   */
  let chatTurnListEl: HTMLElement | null = null
  let chatTurnScrollTop = 0
  let chatTurnViewportHeight = 0
  let chatTurnHeightRevision = 0
  let chatTurnWindowFrame: number | null = null
  let chatTurnWindowTimer: number | null = null
  let chatTurnSizeObserver: ResizeObserver | null = null
  let chatTurnWindowState: ChatTurnWindow = { mounted: [], heights: [], mountedCount: 0 }
  const chatTurnHeights = new Map<string, number>()
  const chatTurnObservedIds = new Map<Element, string>()

  function recordChatTurnHeight(id: string, height: number): void {
    if (id === '' || !Number.isFinite(height) || height <= 0) return
    const previous = chatTurnHeights.get(id)
    if (previous !== undefined && Math.abs(previous - height) < 0.5) return
    chatTurnHeights.delete(id)
    chatTurnHeights.set(id, height)
    while (chatTurnHeights.size > 2000) {
      const oldest = chatTurnHeights.keys().next().value
      if (oldest === undefined) break
      chatTurnHeights.delete(oldest)
    }
    chatTurnHeightRevision += 1
    // 轮次被 Markdown / 图片异步撑高后，容器相对列表的滚动位置也变了；同一帧重新采样，
    // 否则窗口会拿旧的 scrollTop 计算，跳一段后误把视口内的轮次换成占位。
    scheduleChatTurnWindow()
  }

  function measureChatTurn(node: HTMLElement, initialId: string) {
    let currentId = initialId
    const measure = (): void => {
      recordChatTurnHeight(currentId, node.getBoundingClientRect().height)
    }
    if (typeof ResizeObserver === 'undefined') {
      measure()
      return {
        update(nextId: string) {
          currentId = nextId
          measure()
        },
        destroy() {},
      }
    }
    if (chatTurnSizeObserver === null) {
      chatTurnSizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const id = chatTurnObservedIds.get(entry.target)
          if (id !== undefined) recordChatTurnHeight(id, entry.target.getBoundingClientRect().height)
        }
      })
    }
    chatTurnObservedIds.set(node, currentId)
    chatTurnSizeObserver.observe(node)
    measure()
    return {
      update(nextId: string) {
        currentId = nextId
        chatTurnObservedIds.set(node, nextId)
        measure()
      },
      destroy() {
        chatTurnSizeObserver?.unobserve(node)
        chatTurnObservedIds.delete(node)
      },
    }
  }

  function refreshChatTurnWindow(): void {
    if (chatTurnWindowFrame !== null) cancelAnimationFrame(chatTurnWindowFrame)
    if (chatTurnWindowTimer !== null) clearTimeout(chatTurnWindowTimer)
    chatTurnWindowFrame = null
    chatTurnWindowTimer = null
    if (!active || streamEl === null || chatTurnListEl === null) return
    const containerTop = streamEl.getBoundingClientRect().top
    const listTop = chatTurnListEl.getBoundingClientRect().top
    chatTurnScrollTop = Math.max(0, containerTop - listTop)
    chatTurnViewportHeight = Math.max(0, streamEl.clientHeight)
  }

  function scheduleChatTurnWindow(): void {
    if (!active || chatTurnWindowFrame !== null || chatTurnWindowTimer !== null) return
    chatTurnWindowFrame = requestAnimationFrame(refreshChatTurnWindow)
    chatTurnWindowTimer = setTimeout(refreshChatTurnWindow, 50)
  }

  function scrollMetrics(el: HTMLElement): ChatScrollMetrics {
    return {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }
  }

  function rememberStreamScroll(id: string, stick: boolean): void {
    const el = streamEl
    if (id === '' || el === null || restoreConversation === id) return
    scrollPositions.remember(id, scrollMetrics(el), stick)
  }

  function onStreamScroll(): void {
    const el = streamEl
    if (!active || el === null || restoreConversation !== null) return
    const id = el.dataset.chatConversationId ?? ''
    if (id === '' || id !== scrollConversation) return
    const current = scrollMetrics(el)
    stickToBottom = isChatScrollAtBottom(current)
    scrollPositions.remember(id, current, stickToBottom)
    scheduleChatTurnWindow()
    if (stickToBottom) void markActiveConversationSeen()
  }

  /** 落到底（只在真的没到底时写 `scrollTop`：每帧写同一个值会让滚动位置发抖）。 */
  function scrollStreamToBottom(): void {
    const el = streamEl
    if (el === null) return
    const bottom = chatScrollBottom(scrollMetrics(el))
    if (bottom - el.scrollTop > 1) el.scrollTop = bottom
  }

  function nextScrollFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()))
  }

  async function restoreScrollForConversation(id: string, version: number): Promise<void> {
    await tick()
    let settled = false
    let stableFrames = 0
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (version !== scrollRestoreVersion) return
      const el = streamEl
      if (
        el === null ||
        !active ||
        (el.dataset.chatConversationId ?? '') !== id ||
        get(chatDetail)?.conversation.id !== id
      ) {
        stableFrames = 0
        await nextScrollFrame()
        continue
      }
      const current = scrollMetrics(el)
      if (!Number.isFinite(current.clientHeight) || current.clientHeight <= 0) {
        stableFrames = 0
        await nextScrollFrame()
        continue
      }
      const target = scrollPositions.restore(id, current)
      stickToBottom = target.stickToBottom
      if (Math.abs(el.scrollTop - target.top) > 1) el.scrollTop = target.top
      if (!target.pending && Math.abs(el.scrollTop - target.top) <= 1) {
        stableFrames += 1
      } else {
        stableFrames = 0
      }
      if (stableFrames >= 2) {
        settled = true
        break
      }
      await nextScrollFrame()
    }
    if (version !== scrollRestoreVersion) return
    restoreConversation = null
    const el = streamEl
    if (settled && el !== null && (el.dataset.chatConversationId ?? '') === id) {
      scrollPositions.remember(id, scrollMetrics(el), stickToBottom)
      refreshChatTurnWindow()
      if (stickToBottom) void markActiveConversationSeen()
    }
  }

  function restoreConversationScroll(id: string): void {
    const version = ++scrollRestoreVersion
    stickToBottom = scrollPositions.state(id)?.stickToBottom ?? true
    restoreConversation = id
    void restoreScrollForConversation(id, version)
  }

  function switchScrollConversation(nextId: string | null): void {
    const renderedId = streamEl?.dataset.chatConversationId ?? scrollConversation
    if (renderedId !== null) rememberStreamScroll(renderedId, stickToBottom)
    scrollConversation = nextId
    if (nextId === null) {
      scrollRestoreVersion += 1
      restoreConversation = null
      stickToBottom = true
      return
    }
    restoreConversationScroll(nextId)
  }

  /**
   * 绑定三个观察者（元素由 `MainArea` 渲染，`bind:bodyEl` 绑出来）。
   *
   * ⚠️ 为什么不止一个：真机上量到过"第四条消息没跟上"（差 67px）——那 67px 不是消息
   *   **内容**长出来的，是**容器**变矮了（一轮结束后栏脚那排从「停止」变回输入条）。
   *   三种变化各由一个观察者负责，缺一个就会漏：
   *   · `scroll`：你自己滚没滚（贴底判据）；
   *   · `MutationObserver`：流式回复——**同一条气泡里的字在长**（不会触发 store 变化）；
   *   · `ResizeObserver`：容器自身尺寸变化（栏脚变高/变矮、窗口缩放）。
   */
  $: if (streamEl !== streamWatchersFor) {
    streamWatchersOff?.()
    streamWatchersOff = null
    streamWatchersFor = streamEl
    if (streamEl !== null) {
      const el = streamEl
      const followIfStuck = (): void => {
        if (!active || restoreConversation !== null || !stickToBottom) return
        if ((el.dataset.chatConversationId ?? '') !== scrollConversation) return
        scrollStreamToBottom()
      }
      const observer = new MutationObserver(followIfStuck)
      observer.observe(el, { childList: true, subtree: true, characterData: true })
      const resizeObserver = new ResizeObserver(() => {
        followIfStuck()
        scheduleChatTurnWindow()
      })
      resizeObserver.observe(el)
      el.addEventListener('scroll', onStreamScroll, { passive: true })
      streamWatchersOff = () => {
        observer.disconnect()
        resizeObserver.disconnect()
        el.removeEventListener('scroll', onStreamScroll)
      }
    }
  }

  /**
   * 换对话时先保存旧会话的位置，再恢复新会话自己的位置；第一次打开仍落到底。
   * 这个块在 DOM 替换之前运行，所以此刻从 `streamEl` 读到的是上一条对话。
   */
  $: if ((detail?.conversation.id ?? null) !== scrollConversation) {
    switchScrollConversation(detail?.conversation.id ?? null)
  }

  $: if (!active) {
    const id = streamEl?.dataset.chatConversationId ?? ''
    if (id !== '' && id === scrollConversation) rememberStreamScroll(id, stickToBottom)
  }

  /** 隐藏期间浏览器会把尺寸收成 0；重新显示后按该对话自己的状态恢复位置。 */
  async function resumeVisibleChat(): Promise<void> {
    if (refreshWhenVisible) {
      refreshWhenVisible = false
      filesTick += 1
      await refresh()
      await refreshTeams(teamConversationId)
    }
    await tick()
    if (!active) return
    const id = detail?.conversation.id ?? null
    if (id !== null && id === scrollConversation) restoreConversationScroll(id)
  }
  $: if (active) void resumeVisibleChat()

  /*
   * ★★ D327（使用者："都改成卡片，不再在对话顶栏"）：`wfAdopting` / `wfAdoptErrors` /
   * `skAdopting` / `skAdoptErrors` 与 `wfAdoptTarget` / `skAdoptTarget` 一并退场——
   * 动作与它的状态都住进各自那张卡片（"正在收哪条 / 错在哪条"不该跑两层）。
   * 页面这边只剩"落库之后跳哪一页"：卡片回调 `onadopted`。
   */
  $: activeTurns = detail?.turns ?? []
  $: chatRenderRows = buildChatRenderRows(activeTurns)
  $: chatTurnWindowState = computeChatTurnWindow({
    count: chatRenderRows.length,
    scrollTop: chatTurnScrollTop,
    viewportHeight: chatTurnViewportHeight,
    heightAt: (index) => chatTurnHeights.get(chatRenderRows[index]?.key ?? ''),
    pinnedAt: (index) => {
      const row = chatRenderRows[index]
      return row !== undefined && row.turns.some((turn) => isTurnRunning(turn))
    },
    revision: chatTurnHeightRevision,
  })
  $: if (active && chatRenderRows.length > 0) scheduleChatTurnWindow()
  $: activeConversation = detail?.conversation ?? null
  $: teamSupported = ($identity?.capabilities ?? []).includes('team-collaboration')
  $: activeTeamState = visibleTeamState(teamStates)
  $: latestEndedTeam = latestEndedTeamState(teamStates)
  $: if (activeTeamState !== null && viewedEndedTeamId !== '') viewedEndedTeamId = ''
  $: railDisplayTeam =
    activeTeamState ??
    (viewedEndedTeamId === ''
      ? null
      : teamStates.find((state) => state.id === viewedEndedTeamId) ?? null)
  $: railNeedsWorkspaceRecovery =
    activeTeamState !== null && teamNeedsWorkspaceRecovery(activeTeamState, Date.now())
  $: if (
    activeTeamState !== null &&
    railNeedsWorkspaceRecovery &&
    workspaceRecoveryPromptedTeamId !== activeTeamState.id
  ) {
    workspaceRecoveryPromptedTeamId = activeTeamState.id
    railMode = 'collaboration'
    collaborationRailOpen = true
  }
  $: if (
    workspaceRecoveryPromptedTeamId !== '' &&
    (activeTeamState === null ||
      activeTeamState.members.every((member) => member.status !== 'provisioning'))
  ) {
    workspaceRecoveryPromptedTeamId = ''
  }
  $: pendingTeam = pendingTeamState(teamStates)
  $: if (pendingTeam !== null && viewedEndedTeamId !== '') viewedEndedTeamId = ''
  $: pendingChange =
    activeTeamState !== null && activeTeamState.team?.status === 'active'
      ? pendingTeamChange(activeTeamState)
      : null
  $: railHasTeam = activeConversation?.collaboration === true
  $: railTeamGroupCount =
    railDisplayTeam === null
      ? 0
      : railDisplayTeam.groups.length || railDisplayTeam.proposal.groups.length
  $: railTeamGroup =
    railDisplayTeam !== null && railTeamGroupCount === 1
      ? railDisplayTeam.groups[0] ?? railDisplayTeam.proposal.groups[0] ?? null
      : null
  $: railPendingCount =
    railDisplayTeam === null
      ? 0
      : railTeamGroup !== null
        ? teamGroupStats(railDisplayTeam, railTeamGroup.id).waiting
        : teamPendingTaskCount(railDisplayTeam)
  $: pendingTeamAnchorTurnId =
    pendingTeam === null
      ? ''
      : ([...activeTurns]
          .reverse()
          .find((turn) => turn.origin?.kind !== 'team' && turn.origin?.kind !== 'system')?.id ?? '')
  $: liveTurn = activeTurns.find((turn) => turn.runId === $chatLiveRunId) ?? null
  $: runningTurn =
    activeTurns.find((turn) => isTurnRunning(turn)) ?? null
  /*
   * ⚠️ D333：这里原来有一对 `crystallizeRunId` / `crystallizeEnabled` 派生值——对话头那颗
   *   「沉淀技能」按钮的可用条件与源 run。沉淀退场 ⇒ 按钮、派生值、`goCrystallize` 一起删；
   *   造技能现在统一走各页「AI 生成…」→ 平台管理者 → 卡片上「收进技能库」。
   */

  /*
   * ══════════════════════════════════════════════════════════════════
   * 引用其他对话（D320）
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者：「我们先回过头来看『沉淀』……在聊天页增加一个加载其他聊天内容的操作」。
   *
   * 它是**素材**，不是把别人的话搬进这个对话：选中的轮次由服务端落成工作目录里的
   * `material/quoted/<标题-短id>/<轮次>.md`，这一轮的第一句话只多一行指针
   * （"这些不是你在这个对话里说过的"）。
   *
   * ⚠️ 为什么不能"直接并进这一句的文字"：记忆整理核对出处用的是 `userText`——
   *    并进去，**别人说的原话**会被核成"你在这个对话里说过的"，然后写进你的记忆。
   *    出处必须是结构化的（`ChatTurn.quotedTurns`），见协议里那段注释。
   */
  /**
   * 引用范围（D336）：整段 / 最近 10 轮 / 只带使用者原话。
   * 与协议里 `QuotedConversation.mode` 同三个值。
   */
  type QuoteScope = 'all' | 'recent' | 'userOnly'

  /**
   * ★★ D351（使用者："CLI 的答复目前只显示最后的结果，我想在气泡中增加一个点击按钮，
   *   可以弹出显示来让用户查看细节"）：**这一轮的过程**。
   *
   * 气泡里显示的一直只是 `run.finalText`（服务端 `finalTextOf`：结果摘要里的最后一段
   * 非空 text）。而这条 run 的流水（思考 / 每次工具调用带命令与输出 / 中间那几段话）
   * **一直在库里**——它只在"正在跑"的时候被 `RunLog` 显示，一轮结束就跟着卸载了。
   * 所以这更像"跑完把过程弄丢了"，不是"从来没打算给看"。
   *
   * 弹出的就是同一个 `RunLog`（它对**已经跑完**的 run 也会从 `since=-1` 补发全部历史、
   * 收到终态就收流），所以这里没有第二个渲染器、也没有新接口。
   */
  let detailRunId = ''

  /** 弹窗开着没有。 */
  let quoting = false
  let quoteError = ''
  /**
   * ★★ D336（使用者："选择对话的时候，不需要那么细，还要挑选轮次"）：**选择回到对话级**。
   *
   * 以前是"勾对话 → 展开逐轮勾"。轮次是数据模型的细节、不是人要操心的事，而且
   * 勾到第几轮才够根本说不清。现在：勾一段对话 = 带上它**此刻的全部轮次**；
   * 想少一点就换「范围」（整段 / 最近 10 轮 / 只带我的原话）。
   *
   * 选择里**不再带 `seqs`**：那一刻的轮次快照由服务端算（它本来就拿着库）。
   * 界面为了显示"这段有 4 轮"只需要 `turnCount`（列表里已有），不必先把轮次读一遍。
   */
  let quoteSel: Array<{ conversationId: string; title: string; mode: QuoteScope }> = []
  /** 所有选中的对话共用同一个范围（一个一个设是没必要的细）。 */
  let quoteMode: QuoteScope = 'all'
  /**
   * **还没发出去的那几项附件**（★ D344）。
   *
   * D337 那版是"选完立刻落盘"；使用者 2026-11 要求改回来：「不应该立刻执行上传，
   * 还是需要在人发送消息后再执行，不然我无法通过上面的那个显示取消」——
   * 立刻落盘时 chip 上点 × 只是"这一轮不带了"，盘上那份还在，取消不是真取消。
   * 现在：选完只进这个数组（**一个字节都不落盘**），点「发送」时才落盘（`commitPending`）。
   */
  type QuotePick = { conversationId: string; title: string; mode: QuoteScope }
  type PendingAttachment =
    | { id: string; kind: 'quote'; label: string; refs: QuotePick[] }
    | { id: string; kind: 'file' | 'dir'; label: string; files: File[] }
  let pending: PendingAttachment[] = []
  /** 正在上传（材料区栏头那三颗入口置灰、传文件那颗改「上传中…」）。 */
  let attaching = false
  /**
   * 隐藏的文件输入（★ D339：入口在材料区栏头，input 与它同处）。
   * ⚠️ 用普通 `let` 而不是 `$state`：这一页是**legacy 模式**（通篇 `$:`），
   *    写一个 `$state` 会把整个组件切成 runes 模式、`$:` 当场报错。
   */
  let fileInput: HTMLInputElement | null = null
  let dirInput: HTMLInputElement | null = null

  /** 选完就传（不懒加载）：把 `File[]` 交给 `attachFiles`。 */
  function onPickedFiles(event: Event, kind: 'file' | 'dir'): void {
    const input = event.currentTarget as HTMLInputElement | null
    const files = [...(input?.files ?? [])]
    // 清空 value：再选同一个文件时 `change` 才会再触发
    if (input) input.value = ''
    if (files.length > 0) void attachFiles(files, kind)
  }
  $: quoteTotal = quoteSel.length
  /** 能在弹窗里挑的：**别的**对话，且有轮次（空对话勾了也没东西可引用）。 */
  $: quoteCandidates = $conversations.filter(
    (c) => c.id !== $activeConversationId && c.turnCount > 0,
  )

  /*
   * ★★ D535（使用者：「增加一个过滤（按智能体进行过滤），方便用户选择。还缺少一个全选。
   *   注意，如果过滤，全选只包括过滤出来的」）：
   *
   * 对话一多，挑选器就是一长条谁也认不出谁的行——"按智能体过滤"是这件事最自然的
   * 那把尺子（每条对话本来就属于一个执行者，不用另建标签）。
   *
   * 三条派生值（模板只读它们，不在模板里调函数：D322 那条教训——模板里的函数
   * 编译器看不见它读了什么，状态变了不重算）：
   *   · `quoteAgentOptions`：**候选里真的出现过**的执行者（没对话的智能体不列，
   *     否则选出来是一屏空）；名字与左栏同一份 `agentNames`；
   *   · `quoteVisible`：过掉当前那一条之后剩下的候选——**全选/取消全选只作用于它**；
   *   · `quoteAllVisibleSelected`：可见的那几段是不是**都已经勾上了**（按钮据此
   *     在「全选 / 取消全选」之间切换）。
   */
  let quoteFilter = ''
  $: quoteAgentOptions = (() => {
    const ids = [...new Set(quoteCandidates.map((c) => c.agentId))]
    return ids
      .map((id) => ({ id, name: agentNames.get(id) ?? id }))
      .sort((a, b) => a.name.localeCompare(b.name))
  })()
  /*
   * ⚠️ 过滤值指向的智能体可能已经不在候选里了（那条对话被删、或切了对话之后
   *   `quoteCandidates` 变了）⇒ 回落成"全部"，而不是给一个空列表。
   */
  $: quoteFilterSafe = quoteAgentOptions.some((o) => o.id === quoteFilter) ? quoteFilter : ''
  $: quoteVisible =
    quoteFilterSafe === ''
      ? quoteCandidates
      : quoteCandidates.filter((c) => c.agentId === quoteFilterSafe)
  $: quoteAllVisibleSelected =
    quoteVisible.length > 0 && quoteVisible.every((c) => quoteSelById[c.id] !== undefined)

  function selOf(conversationId: string): { conversationId: string } | undefined {
    return quoteSel.find((ref) => ref.conversationId === conversationId)
  }

  /**
   * ★★ D322：模板里**不要再调 `selOf()`**——`{#if selOf(c.id) !== undefined}` 这种写法
   *   的依赖是**编译期**认的：`selOf` 只是个普通函数，编译器不知道它读了 `quoteSel`，
   *   于是 `quoteSel` 变了模板**不会重算**（点勾选框 → 状态确实变了、底栏按钮也亮了，
   *   但那一行的轮次列表永远不出现；使用者看到的正是"勾了没反应、什么都看不到"）。
   *   改成读一个派生变量（它的依赖是 `quoteSel`，编译器认）。
   *   ⚠️ 踩过的坑：D320 那版就是这么写的，探针只量了"行在不在"，所以一直绿着。
   */
  $: quoteSelById = quoteSel.reduce<Record<string, { conversationId: string }>>((map, ref) => {
    map[ref.conversationId] = ref
    return map
  }, {})

  /** 勾/取消一段对话（带上它**此刻的全部轮次**——少带多少由「范围」决定）。 */
  function toggleQuoteConversation(c: { id: string; title: string }): void {
    if (selOf(c.id) !== undefined) {
      quoteSel = quoteSel.filter((ref) => ref.conversationId !== c.id)
      return
    }
    quoteSel = [...quoteSel, { conversationId: c.id, title: c.title, mode: quoteMode }]
  }

  /** 换范围：所有已选中的对话一起换（一个一个设是没必要的细）。 */
  function setQuoteMode(next: QuoteScope): void {
    quoteMode = next
    quoteSel = quoteSel.map((ref) => ({ ...ref, mode: next }))
  }

  /**
   * ★★ D535：全选 / 取消全选——**只作用于当前过滤出来的那几段**（使用者：
   *   「如果过滤，全选只包括过滤出来的」）。
   *
   * 已经全勾上了再点 = 取消（去掉的也只有可见的那几段；被过滤器藏起来的勾选不动，
   * 否则"我明明选着的那段"会凭空消失）。新勾上的沿用当前「范围」（`quoteMode`），
   * 与一段一段手勾是同一条路。
   */
  function toggleQuoteSelectAll(): void {
    if (quoteAllVisibleSelected) {
      const visible = new Set(quoteVisible.map((c) => c.id))
      quoteSel = quoteSel.filter((ref) => !visible.has(ref.conversationId))
      return
    }
    const taken = new Set(quoteSel.map((ref) => ref.conversationId))
    const added = quoteVisible
      .filter((c) => !taken.has(c.id))
      .map((c) => ({ conversationId: c.id, title: c.title, mode: quoteMode }))
    if (added.length > 0) quoteSel = [...quoteSel, ...added]
  }

  function openQuote(): void {
    quoting = true
    quoteError = ''
    /*
     * 再加一段引用时从**空的**开始：已经加进去的那些已经是附件（chips 里看得见），
     * 这里再勾一遍只会加出重复的一份。过滤也一起回到「全部智能体」——上一次挑到
     * 某个执行者，不等于这次也只看它（那会让人以为"对话少了一半"）。
     */
    quoteMode = 'all'
    quoteFilter = ''
    quoteSel = []
  }

  /*
   * ★★ D321：**附件跟着对话跑**。它是"这一条对话的下一句要带的材料"，切到另一条
   * 对话时必须清掉——留着就会被误挂到那条对话的消息上。
   * ⚠️ 清的是**界面上的那几项**，盘上那几份文件不动（删文件是不可逆动作，见 D337）。
   */
  let quoteOwner = ''
  $: if ($activeConversationId !== quoteOwner) {
    quoteOwner = $activeConversationId ?? ''
    pending = []
    quoteSel = []
  }

  /** 关掉弹窗 = 取消这次挑选（已加进去的附件不动：它们属于下一条消息）。 */
  function closeQuote(): void {
    quoting = false
  }

  /**
   * 确认引用 ⇒ **立刻**交给服务端落盘（D337：「不要懒加载，立刻上传」）。
   *
   * 客户端只发 `{ conversationId, mode }`：那一刻的轮次快照由服务端按库算，
   * 界面不必先把整段轮次读一遍（D336）。返回的就是带真实路径的附件。
   */
  function confirmQuote(): void {
    if (quoteSel.length === 0) {
      quoting = false
      return
    }
    const scope = (mode: QuoteScope | undefined): string =>
      mode === 'userOnly'
        ? $t('chat.quoteScopeUserOnly')
        : mode === 'recent'
          ? $t('chat.quoteScopeRecent', { n: '10' })
          : $t('chat.quoteScopeAll')
    pending = [
      ...pending,
      {
        id: `pending-quote-${String(Date.now())}-${String(pending.length)}`,
        kind: 'quote',
        label: quoteSel.map((r) => `《${r.title}》${scope(r.mode)}`).join('、'),
        refs: quoteSel.map((r) => ({ ...r })),
      },
    ]
    quoting = false
  }

  /** 从待发清单里移除一项 = **取消**（★ D344：什么都没落盘，点一下就是没发生）。 */
  function removeAttachment(id: string): void {
    pending = pending.filter((a) => a.id !== id)
  }

  /**
   * 选了文件 / 目录 ⇒ **立刻**上传（同一个端点、按 kind 分支）。
   *
   * 目录用 `webkitRelativePath`（`设计稿/sub/a.md`），服务端按"目录名/子路径"整棵落盘
   * （使用者 2026-11：dir 保留子目录，不拍平）。
   */
  /**
   * 选了文件 / 目录 ⇒ 只记住"这一次选了什么"（★ D344：**先不落盘**）。
   *
   * 字节留在内存的 `File[]` 上，点「发送」时才读成 base64 交给服务端（`commitPending`）。
   * 好处正是使用者要的那条：发送之前点 × 取消，一切都没发生过（没有孤儿文件）。
   */
  function attachFiles(files: File[], kind: 'file' | 'dir'): void {
    if (files.length === 0) return
    const label =
      kind === 'dir'
        ? (() => {
            const top = (files[0]?.webkitRelativePath || files[0]?.name || '目录').split('/')[0] ?? '目录'
            return `${top}/（${String(files.length)} 个文件）`
          })()
        : files.map((f) => f.name).join('、')
    pending = [
      ...pending,
      {
        id: `pending-${kind}-${String(Date.now())}-${String(pending.length)}`,
        kind,
        label,
        files: [...files],
      },
    ]
  }

  /**
   * **点「发送」那一刻才落盘**（★ D344）：把待发清单逐项交给
   * `POST /api/conversations/:id/attachments`（引用=转换、文件/目录=复制），
   * 拿回带真实路径的 `Attachment[]`，再随这一轮交给服务端。
   *
   * ⚠️ 任一项失败就**整轮不发送**（抛出去，输入框会把话还给你）：带上一半比没带上更难查。
   */
  async function commitPending(conversationId: string): Promise<Attachment[]> {
    if (pending.length === 0) return []
    const toBase64 = async (file: File): Promise<string> =>
      arrayBufferToBase64(await file.arrayBuffer())
    const committed: Attachment[] = []
    attaching = true
    try {
      for (const item of pending) {
        const body: ConversationAttachmentInput =
          item.kind === 'quote'
            ? { kind: 'quote', refs: item.refs }
            : item.kind === 'dir'
              ? {
                  kind: 'dir',
                  files: await Promise.all(
                    item.files.map(async (f) => ({
                      relPath: f.webkitRelativePath || f.name,
                      base64: await toBase64(f),
                    })),
                  ),
                }
              : {
                  kind: 'file',
                  files: await Promise.all(
                    item.files.map(async (f) => ({ name: f.name, base64: await toBase64(f) })),
                  ),
                }
        committed.push(...(await attachConversation(conversationId, body)))
      }
    } finally {
      attaching = false
    }
    return committed
  }

  /**
   * 「第 n 轮」。
   * ⚠️ 单独一个函数是因为 Svelte 5 **只允许在组件顶层作用域订阅 store**：模板里
   *    内层直接用 `$t(...)` 会被判成"非顶层订阅"（`store_invalid_scoped_subscription`）。
   */
  function quoteTurnText(seq: number): string {
    return $t('chat.quoteTurnLine', { n: String(seq) })
  }

  /**
   * 「整段，4 轮」/「第 1、2、3 轮」——连续的就说"整段"（更好读），不连续就列出来。
   * ★ D336：这是挂件条与历史记录块共用的唯一一处拼法。
   */
  function quoteSeqsText(seqs: readonly number[]): string {
    const sorted = [...seqs].sort((a, b) => a - b)
    const contiguous = sorted.every((s, i) => i === 0 || s === sorted[i - 1]! + 1)
    if (contiguous && sorted.length > 1) return `整段，${String(sorted.length)} 轮`
    return sorted.map((s) => quoteTurnText(s)).join('、')
  }

  /**
   * 「《A》（整段，4 轮）·《B》（只带原话）」——挂件与历史块共用同一份说法。
   *
   * ★ D336：说"整段"还是要数轮次，取决于记录里那份 `seqs`：
   *   · 连续的若干轮 ⇒ 「整段，N 轮」（"整段"比"第 1–4 轮"更好读）；
   *   · 不连续（老记录、或指定了几轮）⇒ 老实列出来。
   * 没有 `seqs` 的（还没发出去的那份挂件）只按「范围」说。
   */
  function quoteLabel(refs: readonly QuotedConversation[]): string {
    return refs
      .map((ref) => {
        const scope =
          ref.mode === 'userOnly'
            ? $t('chat.quoteScopeUserOnly')
            : ref.mode === 'recent'
              ? $t('chat.quoteScopeRecent', { n: String(ref.seqs.length || 10) })
              : ref.seqs.length === 0
                ? $t('chat.quoteScopeAll')
                : quoteSeqsText(ref.seqs)
        return `《${ref.title}》${scope}`
      })
      .join(' · ')
  }
  /*
   * ⚠️ 2026-11（S4，D127）：判据从 `role === 'executor'` 换成"不是平台内置岗位"。
   *   用户建的 agent 一律能聊天；内置的只有「智能体生成者」放行（那在
   *   `executorChoices` 里判，见下）。
   */
  /*
   * ★ 2026-11（D152）：判据从 `builtinKind === undefined` 换成 `canChatAgent()`
   *   ——"能不能当对话执行者"现在只有一处定义（接入点里有没有 `chat`）。
   */
  $: executors = $agents.filter(canChatAgent)
  /**
   * 下拉的全部选项：执行者 + **每一条装着的 skill**。
   *
   * ★ 传的是**全部 agent**、不是上面那个 `executors`：那条"只有执行者能被选来
   *   聊天"的规则在 `executorChoices` 里，由 `chat.test.ts` 钉住——放两处就迟早
   *   只对一处。
   */
  /**
   * ★ 这个 daemon 认不认 `Conversation.skillIds`。
   *
   * 没有它时**没人挂的 skill 不给选项**：那种 skill 只能由对话自己带着，而旧
   * daemon 会静默忽略那个字段——界面却会写着"将使用它 + 这条 skill"。宁可少给
   * 一个选项，也不能给一个兑现不了的承诺（与「换人审 / 不审」「人工裁决」同一规矩）。
   */
  $: skillsCarrySupported = ($identity?.capabilities ?? []).includes('conversation-skills')
  $: draftChoices = executorChoices(
    $agents,
    $skills,
    $effectiveDefaultAgentId ?? null,
    skillsCarrySupported,
  )
  $: draftPlatformManagerId = platformManagerAgentId($agents)
  $: draftIsPlatformManager =
    draftPick.agentId !== '' && draftPick.agentId === draftPlatformManagerId
  $: composerPlaceholderKey =
    drafting && draftingExperiment
      ? ('chat.experiment.placeholder' as const)
      : drafting && draftIsPlatformManager
      ? platformManagerPlaceholderKey(draftDesignTarget)
      : ('chat.placeholder' as const)
  /** 被这个旧 daemon 挡住、因此没进选项的那些 skill（页面上要点名说出来）。 */
  $: heldBackSkills = skillsHeldBackByDaemon($agents, $skills, skillsCarrySupported)
  $: agentChoices = draftChoices.filter((c) => c.kind === 'agent')
  /*
   * ⚠️ 2026-11（D165）：这里原来有一组「不能选、但显示出来并置灰」的平台成员
   *   （D145 定的）。使用者改了口径："沉淀起草者不应该显示出来（入口没有勾对话）" ⇒
   *   下拉里**只出现真能当对话执行者的那些**，不再有 disabled 选项，也就不需要这份清单。
   */
  $: skillChoices = draftChoices.filter((c) => c.kind === 'skill')
  $: draftOption = draftChoices.find((c) => c.value === draftChoice) ?? null
  /** 选中的 skill（没有就 null）。 */
  $: draftSkill = draftOption?.kind === 'skill' ? draftOption.skill : null
  /** 它有没有主人：有 ⇒ 这次是在跟"挂着它的那个执行者"说话。 */
  $: draftSkillOwned = draftOption?.kind === 'skill' && draftOption.agentId !== ''
  /**
   * 选了什么就要把"这到底意味着什么"说出来。
   *
   * 不显示的话，使用者以为选的只是能力包，而实际上执行者也可能被一起换了——
   * 这种"没告诉他的替换"是这一页最能骗人的地方。
   */
  $: activeSkillNames = ((activeConversation?.skillIds ?? []) as string[])
    .map((id) => $skills.find((s) => s.id === id)?.name)
    .filter((name): name is string => typeof name === 'string')
  $: agentOfActive = $agents.find((a) => a.id === activeConversation?.agentId) ?? null
  /**
   * 那个 daemon 认不认「对话的工作目录」那条接口。
   *
   * 不认时**不让它去撞 404**，而是直接说明原因（重启之后就有）——理由见
   * `chat.ts` 里 `chatFilesState` 的注释：任务页那次实测把失败画成了骨架屏，
   * "取不到"与"还在加载"长得一模一样。
   */
  $: conversationFilesSupported = ($identity?.capabilities ?? []).includes('conversation-files')
  $: filesState = chatFilesState({
    drafting,
    conversationId: activeConversation?.id ?? null,
    capability: conversationFilesSupported,
  })
  /**
   * 什么时候重取那一栏。
   *
   * 三样东西任一变了就重取：换了对话、改了它的工作目录、**一轮跑完**（`filesTick`）。
   * ⚠️ 跑的过程中**不自动轮询**：消息流已经在给实时日志（那回答"它在干什么"），
   *    这一栏回答的是"现在有什么"；让它自己抖动起来，两个都会变得不可信。
   *    跑的时候按钮照旧可点，旁边写明了为什么值得点。
   */
  $: filesReloadKey = [
    activeConversation?.id ?? '',
    activeConversation?.workDir ?? '',
    String(filesTick),
  ].join('\u0000')
  // ⚠️ 分批第 231 批：这里原来有一个 `canSend`，**从来没有人用**——"能不能发"的判据
  //    一直只在 `ChatComposer` 里（它自己算 `canSend`）。留着它等于第二处规则，
  //    而它已经和组件里的那个漂了（少了"跑着不能发"）。死变量删掉。
  /** 相对时间的「现在」——每次响应式更新重算一遍（列表刷新时跟着走）。 */
  $: now = Date.now()
  $: actualWorkDir = detail?.workDir ?? null
  // ★ D466：正文一变（流式输出/重新拉取）就排一次"这些路径存在吗"
  $: if (activeTurns.length > 0) schedulePathVerify()
  /** 右栏有没有"可以说话的地方"：草稿态（还没说第一句）也算。 */
  $: activeOrDrafting = drafting || activeConversation !== null
  /**
   * 右栏这一刻的形态：
   *   · `none`——设置面板占着主区；
   *   · `full`——展开（默认）；
   *   · `tab`——收起成一条竖条（点它再展开）。
   *   三个页签本身不随内容出现或消失；没有内容的页签由 `railTabs` 置灰并禁用。
   */
  $: railTabs = chatRailTabs({
    filesState,
    hasCollaboration: railHasTeam,
    hasExperiment: railHasExperiment,
  })
  $: effectiveRailMode = effectiveChatRailMode(railMode, railTabs)
  $: railExpanded =
    railHasTeam && effectiveRailMode === 'collaboration'
      ? collaborationRailOpen
      : filesRailOpen
  $: showFilesRail =
    !chatSettingsOpen
      ? railExpanded
        ? 'full'
        : 'tab'
      : 'none'

  let chatMounted = false
  let chatInitialized = false
  let chatDraftIntentLoading = false

  $: if (chatMounted) {
    const conversationId = activeConversation?.id ?? ''
    if (conversationId !== teamConversationId) syncTeamConversation(conversationId)
  }
  $: if (
    chatMounted &&
    active &&
    teamSupported &&
    teamConversationId !== '' &&
    teamLoadedConversation !== teamConversationId &&
    !teamRequestInFlight
  ) {
    void refreshTeams(teamConversationId)
  }
  $: if (chatMounted && active && teamSupported && teamConversationId !== '') scheduleTeamPolling()

  /** 常驻但隐藏时不加载；再次显示时仍优先消费「AI 生成…」的一次性意图。 */
  function initializeChat(hasDraftIntent: boolean): void {
    const action = chatActivationAction({
      mounted: chatMounted,
      active,
      initialized: chatInitialized,
      hasDraftIntent,
    })
    if (action === 'none') return
    chatInitialized = true
    if (action === 'draft-intent') {
      if (chatDraftIntentLoading) return
      chatDraftIntentLoading = true
      void (async () => {
        try {
          if ($conversations.length === 0) await loadConversations()
          if (active) startDrafting()
        } finally {
          chatDraftIntentLoading = false
        }
      })()
      return
    }
    void (async () => {
      if ($conversations.length === 0) await loadConversations()
      const current = $activeConversationId
      if (current && $conversations.some((c) => c.id === current)) {
        await openConversation(current)
        await tick()
        await markActiveConversationSeen()
      } else if ($conversations.length > 0) {
        await openConversation($conversations[0]!.id)
        await tick()
        await markActiveConversationSeen()
      } else {
        startDrafting()
      }
    })()
  }

  onMount(() => {
    window.addEventListener('focus', onChatWindowFocus)
    document.addEventListener('visibilitychange', onChatVisibilityChange)
    /* 右栏收/展是显示偏好：记着上次的（与主题、栏宽同一个口径）。 */
    filesRailOpen = readFilesRail()
    chatMounted = true
    initializeChat(get(platformManagerDraftIntent) !== null)
  })

  $: if (chatMounted && active) initializeChat($platformManagerDraftIntent !== null)

  /**
   * ★★ D220：**建出这条 item，不发第一句**。
   *
   * 使用者："建立对话的时候，只是新建一个 Item，不需要发送第一句话，等到了聊天的页，
   * 用户再敲第一句话"。所以这里只调 `startConversation`（不带 `text`）：
   *   · 后端建一条**空对话**（标题为空 = 还没命名）；
   *   · 前端立刻进那条对话（`startConversation` 里已经 `openConversation`），
   *   · 输入条随对话出现，第一句话在那里敲；它就是标题（daemon 只补空标题，
   *     改了名之后不再覆盖）。
   */
  async function createDraftConversation(): Promise<void> {
    if (creating) return
    if (draftPick.agentId === '') {
      errorText = $t('chat.noExecutor')
      return
    }
    creating = true
    errorText = ''
    try {
      if (draftingExperiment) {
        await startExperimentConversation({
          agentId: draftPick.agentId,
          title: $t('chat.experiment.untitled'),
        })
        railMode = 'experiments'
        setFilesRail(true)
      } else if (draftingCollaboration) {
        await startConversation({
          agentId: draftPick.agentId,
          collaboration: true,
          ...(draftWorkDir.trim() === '' ? {} : { workDir: draftWorkDir.trim() }),
        })
        railMode = 'collaboration'
        collaborationRailOpen = true
        setFilesRail(true)
      } else {
        await startConversation({
          agentId: draftPick.agentId,
          ...(draftWorkDir.trim() === '' ? {} : { workDir: draftWorkDir.trim() }),
          ...(draftPick.skillId === '' ? {} : { skillIds: [draftPick.skillId] }),
          ...(draftEphemeral ? { ephemeral: true } : {}),
        })
      }
      drafting = false
      draftingExperiment = false
      draftingCollaboration = false
      input = ''
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err)
    } finally {
      creating = false
    }
  }

  function startExperimentDrafting(): void {
    startDrafting()
    draftingExperiment = true
    draftingCollaboration = false
    const preferred =
      executors.find((agent) => agent.id === $effectiveDefaultAgentId) ?? executors[0]
    draftChoice = preferred === undefined ? '' : `agent:${preferred.id}`
    draftPick = { agentId: preferred?.id ?? '', skillId: '' }
    draftDesignTarget = null
    draftWorkDir = ''
    draftEphemeral = false
  }

  function startCollaborationDrafting(): void {
    startDrafting()
    draftingExperiment = false
    draftingCollaboration = true
    draftDesignTarget = null
  }

  function startDrafting(): void {
    chatSettingsOpen = false
    drafting = true
    draftingExperiment = false
    draftingCollaboration = false
    errorText = ''
    /*
     * ⚠️ D493：这里原来有一句 `input = ''`。草稿改成按对话存之后它必须**删掉**——
     *   顺序是"先把上一份存进旧对话、再取起草态那份"，而这句话会先把 `input` 清空，
     *   于是"存进旧对话"的变成空串（= 删键），使用者在旧对话里打了一半的字就没了。
     *   现在交给下面那个 `$: nextOwner !== inputOwner` 的切换块统一处理。
     */
    pendingText = ''
    draftWorkDir = ''
    // ★ 2026-11（使用者报"跑着一个 CLI 时新建聊天，发送点不动"）：起草态是**没有当前
    //   对话**的状态，但这里原来没清 `chatDetail`——旧对话的 turns 还在 detail 里，
    //   `runningTurn` 沿用了旧对话正在跑的 run，把新对话的输入条锁住了（发送键置灰、
    //   `send()` 也拦）。对话由第一句话诞生：起草那一刻就该清掉"上一个对话"，
    //   连同它的 live run 一起（与 `select()` 切对话时清 `chatLiveRunId` 同一规矩）。
    chatDetail.set(null)
    chatLiveRunId.set(null)
    const intent = takePlatformManagerDraftIntent()
    const managerId = intent === null ? null : platformManagerAgentId($agents)
    const first = managerId ?? $effectiveDefaultAgentId ?? executors[0]?.id ?? ''
    draftChoice = first === '' ? '' : `agent:${first}`
    draftPick = { agentId: first, skillId: '' }
    draftDesignTarget = managerId === null ? null : (intent?.target ?? null)
    draftWorkDir = intent?.workDir ?? ''
    draftEphemeral = intent?.ephemeral === true
  }

  /**
   * 顶栏那一排动作（机制见 `lib/page-actions.ts`）。
   *
   * ★ 「新对话」是**整页的主线动作**（它不是"左栏的新对话"，而是这一页唯一一个
   *   开始新事情的方式），所以它上了顶栏；正在起草时它**不该再出现**——那一刻
   *   右侧已经在填新对话了，再给一个「新对话」只会让人以为要点第二下。
   *   这一点靠"登记时决定要不要放进去"表达（每次登记都是整体覆盖）。
   *
   * ⚠️ 卸载时收回来（登记里存的是抓着这一页状态的闭包）。
   */
  $: if (active) setPageActions('chat', [
    /**
     * ★★ D214：起草时顶栏那颗**禁用**（原来是"整颗拿掉"）。
     * 拿掉的代价是**顶栏格子会挪位**，而且与另外四个页面（任务 / 智能体 / 定时任务 / 编排）
     * 的做法不一致——它们都是禁用。现在统一成禁用：位置不动、语义明确（"你已经在这一步了"）。
     * 它仍然不是 `active`：`active` 在这排里专指"现在是哪种呈现方式"。
     */
    {
      id: 'new',
      label: $t('chat.newConversation'),
      kind: 'primary' as const,
      icon: 'plus' as const,
      disabled: drafting,
      onActivate: startDrafting,
    },
    {
      id: 'new-experiment',
      label: $t('chat.experiment.new'),
      kind: 'secondary' as const,
      disabled: drafting,
      onActivate: startExperimentDrafting,
    },
    {
      id: 'new-collaboration',
      label: $t('chat.collaboration.new'),
      kind: 'secondary' as const,
      disabled: drafting,
      onActivate: startCollaborationDrafting,
    },
    // 聊天页自己的全局入口：进入平台管理者新建对话。
    {
      id: 'platform-manager',
      label: $t('chat.platformManager.entry'),
      kind: 'secondary' as const,
      onActivate: () => {
        openPlatformManager()
      },
    },
    /**
     * ★ 分批第 262 批（使用者："把『整理成记忆』的按钮移动到『沉淀技能』的左侧"）：
     *   「整理成记忆…」**从顶栏挪到对话头那一排**（`.pane-actions`），紧挨在
     *   「沉淀技能&智能体」左边——两件事都是"拿这段对话做点什么"，本来就该在一处。
     *
     * ⚠️ 顶栏那一排是**整页**的动作（新建对话 / 设置），而整理是**这一段对话**上的动作；
     *   它原来挂在整页那一排，是位置错位（与第 242 批把触发词从全局设置挪到聊天页同一个道理：
     *   动作要挂在它真正作用的那一级上）。
     */
    /**
     * ★ 分批第 242 批：**聊天页自己的「设置」**（记忆触发词在里面）。
     *   起草时也给：触发词是"这一页怎么用"的配置，与有没有正在打的草稿无关。
     */
    {
      id: 'settings',
      label: $t('chat.settingsAction'),
      kind: 'secondary' as const,
      // ★ 295 批：**再点一次就回去**（设置现在是主区面板，右栏被它换掉；
      //   顶栏这颗是最顺手的开关，不必非得去点面板里的返回）
      onActivate: () => {
        chatSettingsOpen = !chatSettingsOpen
      },
    },
  ])
  onDestroy(() => {
    // ★ 281 批：页面走了就别再按期发出去（那颗定时器不该在别的页面里开火）
    cancelPendingVoiceSend()
    chatPageDestroyed = true
    window.removeEventListener('focus', onChatWindowFocus)
    document.removeEventListener('visibilitychange', onChatVisibilityChange)
    if (runPollTimer !== null) {
      clearTimeout(runPollTimer)
      runPollTimer = null
    }
    if (chatTurnWindowFrame !== null) cancelAnimationFrame(chatTurnWindowFrame)
    if (chatTurnWindowTimer !== null) clearTimeout(chatTurnWindowTimer)
    chatTurnSizeObserver?.disconnect()
    chatTurnObservedIds.clear()
    streamWatchersOff?.()
    clearTeamPolling()
    teamRequestSeq += 1
    teamRequestInFlight = false
    clearPageActions('chat')
  })

  /**
   * 换了下拉里那一项。
   *
   * 判断全在 `applyChoice` 里（纯函数、有测试）；这里只负责把结果落到状态上。
   * ⚠️ 特意用 `onchange` 而不是 `bind:value`：`applyChoice` 需要**上一次的**
   *    pick 才能做到"选了一条没主的 skill 时不动你已经选好的执行者"，而
   *    `bind:value` 会把新值先写进去、旧值就没了。
   */
  function onDraftChoice(event: Event): void {
    const value = (event.currentTarget as HTMLSelectElement).value
    draftChoice = value
    const next = applyChoice(value, draftChoices, draftPick, $effectiveDefaultAgentId ?? null)
    draftPick = next
    if (next.agentId !== draftPlatformManagerId) draftDesignTarget = null
  }

  async function refresh(): Promise<void> {
    if ($activeConversationId) {
      await refreshConversation($activeConversationId)
      await tick()
      await markActiveConversationSeen()
      await loadConversations()
    }
  }

  async function loadEarlierTurns(): Promise<void> {
    const current = get(chatDetail)
    const first = current?.turns[0]
    if (
      current === null ||
      first === undefined ||
      current.conversation.id !== $activeConversationId ||
      current.hasEarlier !== true ||
      $loading.chatEarlier
    ) {
      return
    }
    const previousHeight = streamEl?.scrollHeight ?? 0
    const previousTop = streamEl?.scrollTop ?? 0
    stickToBottom = false
    if (streamEl !== null) {
      scrollPositions.remember(current.conversation.id, scrollMetrics(streamEl), false)
    }
    const loaded = await loadEarlierConversation(
      current.conversation.id,
      current.earlierBeforeSeq ?? first.seq,
    )
    if (!loaded) return
    await tick()
    if (streamEl !== null && get(chatDetail)?.conversation.id === current.conversation.id) {
      streamEl.scrollTop = previousTop + (streamEl.scrollHeight - previousHeight)
      scrollPositions.remember(current.conversation.id, scrollMetrics(streamEl), false)
      refreshChatTurnWindow()
    }
  }

  function reportExternalPathScan(scan?: { added: string[]; missing: string[] }): void {
    if (scan === undefined) return
    const added = scan.added.length
    const missing = scan.missing.length
    if (added > 0 && missing > 0) {
      showToast($t('files.externalPathScanAddedAndMissing', { added, missing }))
    } else if (added > 0) {
      showToast($t('files.externalPathScanAdded', { count: added }))
    } else if (missing > 0) {
      showToast($t('files.externalPathScanMissing', { count: missing }))
    }
  }

  async function send(): Promise<void> {
    const text = input.trim()
    if (text === '' || sending) return
    /**
     * ★ 分批第 240 批：这一句是不是"要记住"的（前缀触发）。
     *   `memSkip` 是「不记」那一下——它只对**这一个候选**有效。
     *   ⚠️ 要在清空输入框**之前**算：发送之后 `input` 就没了。
     */
    const memoryPick =
      memCandidate !== null && memSkip !== memCandidate.text && memAgentId !== ''
        ? memCandidate
        : null
    /**
     * 这一句的**原文**（含触发词）——记忆的 `source` 记它。
     * ⚠️ 要在 `input = ''` 之前取；它同时也是"同一句话被反复记"的查重键。
     */
    const memCandidateRaw = memoryPick === null ? '' : input.trim()
    // 手动模式只管这一句：发出去（或下面 return 掉）就复位，免得下一句被顺带记住
    memForced = false
    /**
     * ★ 分批第 231 批：**一轮没跑完不发第二句**这道门禁放在这里，不只放在组件里。
     *   组件那一层只挡住"点按钮 / 按 Enter"，而 `send()` 还有别的入口能到
     *   （草稿态提交、脚本化调用、以及"刚跑完那一刻"的竞态）。写在一处、看得见。
     *   注意：**输入框里的字不清**——那是人刚写下来的，跑完就能直接发出去。
     */
    if (runningTurn !== null) return
    errorText = ''

    if (drafting) {
      if (draftPick.agentId === '') {
        errorText = $t('chat.noExecutor')
        return
      }
      if (draftingExperiment) {
        sending = true
        try {
          const out = await startExperimentConversation({ agentId: draftPick.agentId, text })
          drafting = false
          draftingExperiment = false
          draftingCollaboration = false
          railMode = 'experiments'
          setFilesRail(true)
          input = ''
          reportExternalPathScan(out.externalPathScan)
          chatLiveRunId.set(out.runId)
          if (out.runId === null) errorText = out.turn?.error ?? $t('chat.turnFailed')
        } catch (err) {
          errorText = err instanceof Error ? err.message : String(err)
        } finally {
          sending = false
        }
        return
      }
      /**
       * ★ 2026-12：起草态里也可能敲出斜杠命令——而 `/kb` 往往**就是新对话的第一句**
       *   （使用者的流程是"选一个日常目录进聊天页，然后敲一条命令"）。
       *
       * 这时**先把对话建出来、再展开**，而不是就拿 `draftWorkDir` 去展开：那段话里
       * 写的是"这个对话的工作目录"，而对话还没建——工作目录留空时由平台分配
       * 一间屋，**建好之前算不出来**（D496 起名字是创建时间戳，更不可能猜）。
       * 文案里写一个错的目录，比多一次往返贵得多（人会照着那句话去一个空目录里找知识库）。
       */
      const isCommand = slashSupported && text.startsWith('/')
      sending = true
      try {
        const out = await startConversation({
          agentId: draftPick.agentId,
          // 命令这一句先不投递：它要等对话建好、展开成那段话之后，作为第一句再发出去
          ...(isCommand ? {} : { text }),
          ...(draftingCollaboration
            ? { collaboration: true }
            : { skillIds: draftPick.skillId === '' ? [] : [draftPick.skillId] }),
          // 空 = 平台自动分配：**不传** `workDir`（`exactOptionalPropertyTypes`
          // 下显式传 undefined 是非法的；省略才是"没设"）。
          ...(draftWorkDir.trim() === '' ? {} : { workDir: draftWorkDir.trim() }),
          ...(draftEphemeral ? { ephemeral: true } : {}),
        })
        if (draftingCollaboration) {
          railMode = 'collaboration'
          collaborationRailOpen = true
          setFilesRail(true)
        }
        drafting = false
        draftingCollaboration = false
        input = ''
        reportExternalPathScan(out.externalPathScan)
        if (isCommand) {
          const expanded = await expandSlashTurn(out.conversation.id, text)
          if (expanded.name !== null && expanded.prompt === '') {
            /*
             * 命令自己把事做完（不需要智能体）：这条对话留着、但没有第一句——
             * 与"没敲"一样安静。⚠️ 这句 toast 不能省：静默成功会被当成没生效。
             */
            showToast($t('chat.slashExecuted', { name: expanded.name }))
            return
          }
          /*
           * 展开失败/不是命令（`/usr/bin/env` 这种）⇒ `name` 为 null，那句话本来就是
           * 第一句，原样发。命令那一句**不进记忆**（是平台文案，不是使用者的判断句）。
           */
          const body = expanded.name === null ? text : expanded.prompt
          const turn = await sendChatTurn(out.conversation.id, body)
          reportExternalPathScan(turn.externalPathScan)
          chatLiveRunId.set(turn.runId)
          if (turn.runId === null) errorText = turn.turn.error ?? $t('chat.turnFailed')
          await refresh()
          return
        }
        chatLiveRunId.set(out.runId)
        /**
         * ★ D220：`startConversation` 的 `turn` 现在可能是 `null`（只建 item、不发第一句）。
         *   这条老路径（起草态里直接打第一句）一定带 `text` ⇒ 后端一定会跑一轮，
         *   所以这里 `turn` 不会是 null；用可选链把类型收紧，同时保住"万一没有 turn
         *   就别去碰记忆"这条语义。
         */
        if (out.runId === null) errorText = out.turn?.error ?? ''
        if (memoryPick !== null && out.turn !== null) {
          await captureMemory(
            out.conversation.agentId,
            [
              {
                text: memoryPick.text,
                kind: 'fact',
                // ★ 分批第 252 批：来源原话 = 人打的那一整句（含触发词）——下次按它查重
                source: memCandidateRaw,
                ...(out.runId === null ? {} : { evidence: out.runId }),
              },
            ],
          )
        }
      } catch (err) {
        errorText = err instanceof Error ? err.message : String(err)
      } finally {
        sending = false
      }
      return
    }

    const id = $activeConversationId
    if (!id) return

    /**
     * ── ★ 2026-12：这句话是一条斜杠命令吗 ──
     *
     * 三个变量各自的作用，**别合并**（合并过一次，结果是把"展开失败"与"命令执行完了"
     * 当成了同一件事，那句话就被吞了）：
     *   · `typed`     = 使用者打的**原文**——展开失败或发送失败时还给输入框的就是它；
     *   · `toSend`    = 真正要投递的那句话（命令展开后是那段长文案，否则就是原文）；
     *   · `slashName` = 命中的命令词；null 就说明这句话跟命令无关。
     *
     * ⚠️ 展开失败**一律按"不是命令"处理**（`expandSlashTurn` 内部吞掉异常返回
     *   `name: null`）：网络抖一下、daemon 恰好没有这条路由，都不该让使用者的那句话
     *   消失——命令是锦上添花，不能变成"发不出去"的理由。
     */
    const typed = text
    let toSend = typed
    let slashName: string | null = null
    if (slashSupported && typed.startsWith('/')) {
      // 展开也是一次往返：先挡住重复发送（`sending` 是这一页唯一的那道门）
      sending = true
      try {
        const expanded = await expandSlashTurn(id, typed)
        slashName = expanded.name
        if (slashName !== null && expanded.prompt === '') {
          /*
           * ★ 命令自己在本机把事做完、不需要智能体：这一轮**不建 run、什么都不发**。
           *   但界面必须说一句"已执行"——静默成功会让人以为没生效、再去点第二次
           *   （本仓库为这种"看起来没反应"反复付过代价）。
           */
          input = ''
          showToast($t('chat.slashExecuted', { name: slashName }))
          return
        }
        if (slashName !== null) toSend = expanded.prompt
      } finally {
        sending = false
      }
    }
    /*
     * 命令展开出来的那段话**不进记忆**：它是平台的固定文案，不是使用者的判断句。
     * （前缀触发那套看的是人打的字，命令这一句显然不是。）
     */
    const memoryToSave = slashName === null ? memoryPick : null

    /*
     * 走到这里 `toSend` 一定非空：空串是"这一轮没有任务"，不该被当成"发一句空话"。
     */
    if (toSend === '') return

    sending = true
    input = ''
    // 乐观插入：这一句立刻出现在屏幕上（见 `pendingText` 的说明）。
    // ⚠️ 插的是 `toSend`（真正投递的那句话），不是 `typed`——屏幕上的气泡必须与
    //   投递内容逐字相同，否则人看到的是一句、发出去的是另一段。
    pendingText = toSend
    try {
      /*
       * ★ D337：这一轮的**附件**交给服务端（它们早就落好盘了，这里只带路径）。
       *   发出去之后清空——附件属于那一轮，不属于这条对话（下一句不该被顺带带上）；
       *   盘上那几份文件不动（删文件是不可逆动作）。
       */
      /*
       * ★★ D344：「发送」做两件事——先把待发的附件**落盘**（`commitPending`），
       *   再把落好的路径随这一轮交上去。落盘失败就整轮不发（异常往下走、输入框把话还你）。
       */
      const committed = await commitPending(id)
      if (committed.length > 0) filesTick += 1
      const out = await sendChatTurn(id, toSend, committed)
      reportExternalPathScan(out.externalPathScan)
      pending = []
      chatLiveRunId.set(out.runId)
      if (out.runId === null) {
        errorText = out.turn.error ?? $t('chat.turnFailed')
      }
      if (memoryToSave !== null) {
        await captureMemory(
          memAgentId,
          [
            {
              text: memoryToSave.text,
              kind: 'fact',
              source: memCandidateRaw,
              ...(out.runId === null ? {} : { evidence: out.runId }),
            },
          ],
        )
      }
      await refresh()
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err)
      // 失败时**把那句话还给输入框**：它是使用者打的字，而屏幕上那条占位
      // 马上会被清掉——不还回去的话，他得重新打一遍。
      // ⚠️ 还的是 `typed`（原文），不是展开后的那段长文案：人打的是 `/kb`，
      //   他改一个字符再发，重打的代价才可控。
      input = typed
      await refresh()
    } finally {
      pendingText = ''
      sending = false
    }
  }

  async function waitForRun(runId: string, conversationId: string): Promise<boolean> {
    while (get(activeConversationId) === conversationId) {
      try {
        const run = await readApi<{ status?: string }>(
          `/api/runs/${encodeURIComponent(runId)}`,
        )
        if (isTerminalRunStatus(run.status)) {
          return get(activeConversationId) === conversationId
        }
      } catch {
        // 网络抖动时继续等，不能把仍在运行的助手当成已经结束。
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return false
  }

  async function fixSkillCandidate(
    prompt: string,
    source: 'draft' | 'scan',
  ): Promise<boolean> {
    if (runningTurn !== null || sending) {
      showToast($t('chat.skFixBusy'))
      return false
    }
    if (input.trim() !== '') {
      showToast($t('chat.skFixDraft'))
      return false
    }
    const conversationId = get(activeConversationId)
    if (conversationId === null) return false
    input = prompt
    await send()
    if (errorText !== '' || get(activeConversationId) !== conversationId) return false
    const runId = get(chatLiveRunId)
    if (runId === null) return false
    if (!(await waitForRun(runId, conversationId))) return false
    return source === 'scan'
      ? await scanSkills(false)
      : await loadChatCandidates(conversationId)
  }

  /**
   * ★ 分批第 278 批：把**识别出来的文字**放进输入框。
   *
   * 三条口径（每条都对应一次具体的选择）：
   *   ① **只回填，不发送**——识别是一回事，发出去是另一回事，中间必须有人看一眼
   *      （离线 ASR 认错一个词就可能把话说反了）；
   *   ② **接在已有的字后面**，不覆盖：人可能已经写了一半，那些字是他写的；
   *   ③ 补一个空格再拼：中文与英文之间、两句话之间都需要它，`normalizeText` 已经把
   *      段内的空格收拾干净了，这里只管"接缝"。
   *
   * ⚠️ 回复焦点给输入框：接着改字是这个动作**唯一**的下一步，要人再点一次输入框
   *   是无谓的一步（与"识别完就该能继续编辑"这件事直接相关）。
   */
  /**
   * 上一次口述识别出来的文本（只用来判断"人后来改了没有"）。
   *
   * ⚠️ 它原来还兼着"改前/改后提一条词典规则"那条路（`suggestRule`）——词典整层退场之后
   *   （使用者："替换没用"）那条路一起删了，所以这个变量现在只剩一个用处：`insertDictation`
   *   之后的自动发送要判断"这一句还是不是原样"。
   */
  let dictatedText = ''

  /**
   * ★ 分批第 281 批：`via-skill` 模式下的**自动发送**（识别完替你按回车）。
   *
   * 三条自我保护（判断本身在 `lib/auto-send.ts`，有单测）：
   *   · 只有模式是 `via-skill` 才算（默认仍是"只回填"）；
   *   · 输入框**原本有字**时不自动发——那份字是人写的，自动发会把他的话一起送出去；
   *   · 这一轮还在跑时不发（框架不让连发，硬发会被静默丢掉）。
   * 再加上这 3 秒倒计时 + 一枚「撤销」：一次识别错误不该直接进对话（更不该被上层
   * skill 记进 wiki）。
   */
  let voiceMode: VoiceOutputMode = 'input'
  let pendingVoiceSend: { text: string } | null = null
  let pendingVoiceTimer: ReturnType<typeof setTimeout> | null = null
  let voiceButton: VoiceButton | null = null
  let finishingVoiceForSend = false

  /** 清掉待发送的定时器（撤销 / 改字 / 卸载都走它，免得两颗定时器同时到点）。 */
  function cancelPendingVoiceSend(): void {
    if (pendingVoiceTimer !== null) {
      clearTimeout(pendingVoiceTimer)
      pendingVoiceTimer = null
    }
  }

  /**
   * 撤销自动发送。
   *
   * ★ **一个字都不丢**：只是"别自动发"，那段识别结果仍留在输入框里，人改完自己发
   *   （把它清掉是最糟的做法——他会以为识别失败了，得再说一遍）。
   */
  function undoPendingVoiceSend(): void {
    cancelPendingVoiceSend()
    pendingVoiceSend = null
    showToast($t('chat.voiceAutoSendCancelled'))
  }

  /** 倒计时到点：真的发出去（发之前再确认一次"这一轮没在跑"）。 */
  async function commitPendingVoiceSend(): Promise<void> {
    const pending = pendingVoiceSend
    pendingVoiceSend = null
    pendingVoiceTimer = null
    if (pending === null) return
    if (runningTurn !== null) {
      // 这一轮还没跑完：字留着，告诉人为什么没发（不静默丢弃）
      showToast($t('chat.voiceAutoSendBlocked'))
      return
    }
    await send()
  }

  /**
   * 人一动笔就撤销自动发送：他开始改字，说明这一句还没准备好发出去。
   */
  $: if (pendingVoiceSend !== null && input !== pendingVoiceSend.text) {
    cancelPendingVoiceSend()
    pendingVoiceSend = null
  }

  /**
   * ══════════════ 语音：边录边把字长进输入框 ══════════════
   *
   * ★ 换引擎之后 daemon 能在录音期间就给出文本（流式的"当前这句" + 离线的"已定稿"，
   *   见 `apps/daemon/src/voice/session.ts`）。所以输入框可以**跟着说**长字——这是
   *   使用者要"实时"的全部意义：说错了一眼就能看出来，不必等整段结束。
   *
   * ⚠️ 三条纪律（每条都对着一种会让人骂人的错法）：
   *   ① **预览期间不写"真实草稿"的语义**——只是渲染，`voiceBase` 记着这次开始之前输入
   *      框原本是什么；定稿时把预览整段换成结果，绝不二次追加（否则同一句话出现两遍）。
   *   ② **人中途动过笔就不覆盖**：录音中他若自己改了输入框（`input !== voiceRendered`），
   *      定稿时改走"追加"这条路——他改了的东西不能被我们悄悄撤掉。
   *   ③ 预览是**整段重写**的：`committed + partial` 每次都可能不同（流式会改后半句），
   *      只把变化的那一段拼上去是拼不准的。
   */
  let voiceBase = ''
  let voiceRendered = ''
  let voiceLiveActive = false

  /** 录音中：把 `base + 已定稿 + 当前这句` 渲染进输入框（幂等，可反复调用）。 */
  function applyVoiceLive(live: { committed: string; partial: string }): void {
    if (!voiceLiveActive) {
      voiceLiveActive = true
      // 记下"这次开始之前输入框长什么样"：预览要叠在它上面
      voiceBase = input.replace(/[ \t]+$/, '')
    }
    const tail = `${live.committed}${live.partial}`
    const rendered = tail === '' ? voiceBase : voiceBase === '' ? tail : `${voiceBase} ${tail}`
    if (rendered === input) return
    input = rendered
    voiceRendered = rendered
  }

  /** 预览结束（结束/取消/连接断）：把预览撤掉，交给 `insertDictation` 走定稿那条路。 */
  function clearVoiceLive(): void {
    if (!voiceLiveActive) return
    voiceLiveActive = false
    // 只在**预览还是我们最后写的那份**时才回滚；人改过就原样留着
    if (input === voiceRendered) input = voiceBase
    voiceRendered = ''
  }

  function insertDictation(text: string): void {
    const addition = text.trim()
    if (addition === '') return
    // ⚠️ 在填入**之前**记下输入框原本是不是空的：自动发送只在这种情况才安排
    const composerWasEmpty = input.trim() === ''
    const base = input.replace(/[ \t]+$/, '')
    input = base === '' ? addition : `${base} ${addition}`
    // 记下"这次填入的是什么"：之后人一改，就拿它当"改前"的基准
    dictatedText = input
    /**
     * ★ 281 批：`via-skill` 模式下安排一次自动发送（3 秒后，可撤销）。
     *   判断本身在 `lib/auto-send.ts`（有四条自我保护，带单测）。
     */
    cancelPendingVoiceSend()
    if (
      shouldAutoSend({
        mode: voiceMode,
        composerWasEmpty,
        turnRunning: runningTurn !== null,
        text: input,
      })
    ) {
      pendingVoiceSend = { text: input }
      pendingVoiceTimer = setTimeout(() => void commitPendingVoiceSend(), AUTO_SEND_SECONDS * 1000)
    }
    // 光标移到末尾再聚焦：`focus()` 会把光标放在末尾（这里正是想要的位置）
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>('.pane-foot [data-composer] textarea')
      box?.focus()
    })
  }

  /**
   * 从输入条发送：语音还没收尾时，先把停止和定稿做完，再发送合并后的草稿。
   *
   * 这一段必须放在 `send()` 外面：`send()` 也被斜杠命令和技能修复等路径调用，
   * 那些程序化发送不需要等一次与它们无关的口述。输入条上的点击与 Enter 都走这里。
   */
  async function sendFromComposer(): Promise<void> {
    if (sending || finishingVoiceForSend) return
    const voice = voiceButton
    if (voice === null) {
      await send()
      return
    }
    finishingVoiceForSend = true
    try {
      // 手动发送优先：先取消上一段口述留下的自动发送，避免定稿后再发第二次。
      cancelPendingVoiceSend()
      pendingVoiceSend = null
      await voice.finish()
      // 定稿回调可能刚为这次口述排了自动发送；这次要立刻发，倒计时不该再留一轮。
      cancelPendingVoiceSend()
      pendingVoiceSend = null
      await send()
    } finally {
      finishingVoiceForSend = false
    }
  }

  /*
   * ⚠️ D337：这里原来有一个 `uploading` 状态与一段"上传到 `uploads/`"的说明。
   *   上传现在只是**附件的一种 kind**，走 `attachments` 那一条（见上面 `attachFiles`）：
   *   落点是 `attachments/files/`，并且**有清单**（第 ④ 块会告诉模型这一轮新加了什么）。
   *   `uploads/` 是 D337 之前的落点，老对话里那些文件不迁、也不再被宣告。
   */
  /**
   * ★ 分批第 234 批：「工作目录的文件」栏头那颗「打开」——把这一栏指向的目录交给
   *   系统文件管理器（`POST /api/fs/reveal`；三个平台的差异在 daemon 的 `reveal.ts` 里）。
   *
   * ⚠️ 只在**已经知道真实路径**时才画这颗按钮（`actualWorkDir`）；草稿态还没有目录，
   *   而"自动分配"那种情况 daemon 会在受理时把真路径写回来，届时按钮自己出现。
   */
  async function revealWorkDir(dir: string): Promise<void> {
    if (dir === '') return
    try {
      await revealPath(dir)
    } catch (err) {
      // 打不开就说清楚为什么（没有桌面环境 / 目录已经没了），不要静默
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  async function openWorkDirTerminal(dir: string): Promise<void> {
    if (dir === '') return
    try {
      await openTerminal(dir)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }


  /** `ArrayBuffer` → base64（浏览器里没有 Buffer）。 */
  function arrayBufferToBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf)
    let binary = ''
    const CHUNK = 0x8000
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
    }
    return btoa(binary)
  }

  function onKeydown(event: KeyboardEvent): void {
    // ★ Enter 发送 / Shift+Enter 换行 —— 与「新建任务」的「任务内容」**正好相反**
    //   （那边 Enter 换行）。聊天是回合制的输入框，这里是通行惯例；两处的差别
    //   都写在各自的输入框下面，靠位置猜是不负责任的。
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      void send()
    }
  }

  async function stop(runId: string): Promise<void> {
    const result = await cancelRun(runId)
    errorText = result.ok ? (result.warning ?? '') : result.error
    chatLiveRunId.set(null)
    await refresh()
  }

  function renderedFor(turn: ChatTurnView, verifyTick = 0): string {
    void verifyTick // 存在性查完要重渲染（legacy 反应式看不见函数体内的 Map）
    if (!turn.output) return ''
    /**
     * 相对路径一律指到 `/api/runs/:id/file?path=`（老行为），但**点击由页面接管**
     * （`onBubbleClick` 拦下来，改用 `FileViewer` 打开）——所以这里的 `href` 只是
     * 一个"看起来像真链接"的兜底（右键复制、或 JS 没跑起来时仍然有意义）。
     */
    return markdownCache.get(`${turn.conversationId}:${turn.id}`, {
      source: turn.output,
      runId: turn.runId,
      htmlMode: $markdownHtmlMode,
      pathVerifyVersion: verifyTick,
    })
  }

  /**
   * 气泡里点了文件链接 ⇒ 开 `FileViewer`（D463）。
   *
   * 事件委托而不是给每个链接挂监听：气泡内容是 `{@html}` 渲染的字符串，
   * 没有组件边界可挂。只认 `[data-file-path]`（渲染器打的标记），
   * `http(s)` 外链照旧走浏览器。
   */
  function onBubbleClick(event: MouseEvent): void {
    const target = event.target as Element | null
    const commandButton = target?.closest('[data-command-run]') as HTMLButtonElement | null
    if (commandButton !== null) {
      event.preventDefault()
      void runDisplayedCommand(commandButton)
      return
    }
    const link = target?.closest('[data-file-path]') as HTMLElement | null
    if (link === null) return
    const rel = link.dataset['filePath'] ?? ''
    // ⚠️ 守卫用 activeConversation（打开靠 `/api/conversations/<id>/file`），
    //    不用 actualWorkDir——第一版拿它当守卫，草稿态/目录还没回来时就点不动。
    if (rel === '' || activeConversation === null) return
    event.preventDefault()
    /*
     * ★ 2026-12（使用者："有个链接 pstack-zh，无效"）：**目录链接**走另一条路。
     *
     * 目录没有"原文"可看——`/file` 会对它答"不是一个文件"（实测 400），所以点开
     * 文件查看器只会是一句错误。它该做的事是**在系统文件管理器里打开这个子目录**：
     * 路径 = 工作目录 + 相对路径（绝对路径是 `/api/fs/reveal` 的硬要求）。
     * 工作目录还不知道（草稿态/还没回来）时退回原来的打开方式，至少不会"点了没反应"。
     */
    if (link.dataset['fileDir'] === '1') {
      const abs = absolutePathForReveal(actualWorkDir ?? '', rel)
      if (abs !== '') {
        void revealPath(abs)
          .then(() => showToast($t('chat.openedDir', { dir: rel })))
          /*
           * ★★ D504：**打不开就回落到查看器**，别只剩一条 toast。
           *
           * 目录链接的判据是"最后一段没有扩展名"（`pstack-repo/pstack` 这种写法常常
           * 没有结尾斜杠，见 `markdown.ts`），而 `Makefile` / `LICENSE` 这类**没有扩展名
           * 的文件**也会命中它。真按文件打开时 `/api/fs/reveal` 会答"不是目录"，此时
           * 回落到 `FileViewer` 正好——**两条路都不会变成死点击**。
           */
          .catch(() => void openPath(link, rel))
        return
      }
    }
    void openPath(link, rel)
  }

  function commandStatusText(process: CommandProcessView): string {
    if (process.status === 'running') return $t('markdown.runCommandRunning')
    if (process.status === 'succeeded') return $t('markdown.runCommandDone')
    if (process.status === 'cancelled') return $t('markdown.runCommandCancelled')
    if (process.status === 'timed-out') return $t('markdown.runCommandTimedOut')
    return $t('markdown.runCommandFailed')
  }

  function createCommandResultView(container: HTMLDivElement, initial: CommandProcessView) {
    container.textContent = ''
    const summary = document.createElement('div')
    summary.className = 'code-command-summary'
    const status = document.createElement('span')
    status.className = 'code-command-status'
    const activity = document.createElement('span')
    activity.className = 'code-command-activity'
    activity.setAttribute('aria-live', 'polite')
    summary.append(status, activity)

    const detail = document.createElement('div')
    detail.className = 'code-command-error'
    const preview = document.createElement('pre')
    preview.className = 'code-command-preview'
    const warning = document.createElement('div')
    warning.className = 'code-command-warning'
    const actions = document.createElement('div')
    actions.className = 'code-command-actions'
    const stop = document.createElement('button')
    stop.type = 'button'
    stop.className = 'btn btn--secondary btn--sm'
    const fullLog = document.createElement('button')
    fullLog.type = 'button'
    fullLog.className = 'btn btn--link btn--sm'
    fullLog.textContent = $t('shell.processesViewLog')
    const manage = document.createElement('button')
    manage.type = 'button'
    manage.className = 'btn btn--link btn--sm'
    manage.textContent = $t('markdown.runCommandOpenManager')
    actions.append(stop, fullLog, manage)
    container.append(summary, detail, preview, warning, actions)

    let current = initial
    let pollError = ''
    let stopError = ''
    let stopping = false
    let previewAtBottom = true

    preview.addEventListener('scroll', () => {
      previewAtBottom = preview.scrollHeight - preview.scrollTop - preview.clientHeight <= 4
    })

    function apply(process: CommandProcessView): void {
      current = process
      container.dataset['state'] =
        process.status === 'succeeded'
          ? 'success'
          : process.status === 'running'
            ? 'running'
            : 'failed'
      status.textContent = `${commandStatusText(process)}${
        process.exitCode === null
          ? ''
          : ` · ${$t('markdown.runCommandExit', { code: process.exitCode })}`
      }`
      const outputLines = process.outputLines ?? 0
      activity.textContent =
        outputLines > 0
          ? $t('shell.processesOutputLines', { count: outputLines })
          : process.status === 'running'
            ? $t('shell.processesWaiting')
            : process.status === 'succeeded'
              ? $t('markdown.runCommandNoOutput')
              : ''
      const detailText = [process.error ?? '', pollError, stopError]
        .filter((part) => part !== '')
        .join('\n')
      detail.textContent = detailText
      detail.hidden = detailText === ''
      const previewText = commandProcessPreview(process, 8)
      preview.textContent = previewText
      preview.hidden = previewText === ''
      if (!preview.hidden && previewAtBottom) {
        requestAnimationFrame(() => {
          if (preview.isConnected) preview.scrollTop = preview.scrollHeight
        })
      }
      const warnings: string[] = []
      if (process.logTruncated) {
        warnings.push(
          $t('shell.processesLogTruncated', {
            size: humanSize(process.logLimitBytes ?? 0),
          }),
        )
      }
      if (typeof process.logError === 'string' && process.logError !== '') {
        warnings.push($t('shell.processesLogError', { error: process.logError }))
      }
      warning.textContent = warnings.join('\n')
      warning.hidden = warnings.length === 0
      const running = process.status === 'running'
      stop.hidden = !running
      stop.disabled = !running || stopping
      stop.textContent = $t(
        stopping ? 'markdown.runCommandStopping' : 'markdown.runCommandStop',
      )
      fullLog.hidden = process.logAvailable !== true
      fullLog.disabled = process.logAvailable !== true
    }

    const update = (process: CommandProcessView): void => {
      pollError = ''
      apply(process)
    }

    stop.addEventListener('click', () => {
      if (current.status !== 'running' || stopping) return
      stopping = true
      stopError = ''
      apply(current)
      void (async () => {
        try {
          const cancelled = await cancelCommandProcess(current.id)
          stopping = false
          update(cancelled)
        } catch (error) {
          stopping = false
          stopError = error instanceof Error ? error.message : String(error)
          apply(current)
        }
      })()
    })
    fullLog.addEventListener('click', () => {
      if (current.logAvailable) commandLogViewer = commandProcessLogTarget(current.id)
    })
    manage.addEventListener('click', () => openCommandProcessManager(current.id))

    update(initial)
    return {
      update,
      setError(message: string) {
        pollError = message
        apply(current)
      },
    }
  }

  async function runDisplayedCommand(button: HTMLButtonElement): Promise<void> {
    const conversation = activeConversation
    const bar = button.parentElement
    const block = bar?.closest('.code-command-block') ?? null
    const pre = bar?.previousElementSibling
    const code = pre?.querySelector('code')
    const command = code?.textContent?.trim() ?? ''
    const shell = button.dataset['commandRun']
    if (
      conversation === null ||
      bar === null ||
      block === null ||
      command === '' ||
      (shell !== 'shell' && shell !== 'powershell' && shell !== 'cmd') ||
      button.dataset['commandState'] === 'running'
    ) {
      return
    }
    block.querySelector('.code-command-result')?.remove()
    const resultView = document.createElement('div')
    resultView.className = 'code-command-result'
    block.append(resultView)
    button.dataset['commandState'] = 'running'
    button.disabled = true
    button.textContent = $t('markdown.runCommandRunning')
    let result: ReturnType<typeof createCommandResultView> | null = null
    try {
      let process = await startCommandProcess(conversation.id, command, shell)
      result = createCommandResultView(resultView, process)
      while (process.status === 'running' && block.isConnected) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_000))
        if (!block.isConnected) break
        try {
          process = await loadCommandProcess(process.id)
          result.update(process)
        } catch (error) {
          result.setError(error instanceof Error ? error.message : String(error))
          break
        }
      }
    } catch (error) {
      if (result !== null) result.setError(error instanceof Error ? error.message : String(error))
      else {
        resultView.dataset['state'] = 'failed'
        resultView.textContent = `${$t('markdown.runCommandFailed')}\n\n${
          error instanceof Error ? error.message : String(error)
        }`
      }
    } finally {
      if (button.isConnected) {
        button.disabled = false
        button.textContent = $t('markdown.runCommand')
        button.dataset['commandState'] = 'done'
      }
    }
  }

  /** 按 daemon 给出的打开计划处理一条相对路径；进入查看器时带行号照旧跳行。 */
  async function openPath(link: HTMLElement, rel: string): Promise<void> {
    const conversation = activeConversation
    if (conversation === null || openingPath !== '') return
    openingPath = rel
    try {
      const lineRaw = link.dataset['fileLine']
      const line = lineRaw === undefined ? null : Number.parseInt(lineRaw, 10)
      const fragmentRaw = link.dataset['fileFragment'] ?? ''
      const base = `/api/conversations/${conversation.id}`
      const plan = await openFileByPlan(base, rel, () => {
        if (activeConversation?.id !== conversation.id) return
        pathViewerLine = Number.isInteger(line) && line !== null && line > 0 ? line : null
        pathViewerFragment = fragmentRaw.startsWith('#') ? fragmentRaw : null
        pathViewer = {
          path: rel,
          name: rel.split('/').pop() ?? rel,
          kind: 'file',
          sizeBytes: 0,
          modifiedAt: 0,
          hasChildren: false,
          managed: false,
        }
      })
      if (activeConversation?.id !== conversation.id || plan.action === 'viewer') return
      const name = rel.split('/').pop() ?? rel
      showToast(
        $t(plan.action === 'default-app' ? 'files.openedDefault' : 'files.revealedInFileManager', {
          name,
        }),
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      openingPath = ''
    }
  }

  /** ★ 2026-11（使用者报的）：改名入口从「改名」按钮改成**点标题**——按钮在长标题下
   *   会被挤到第二行、栏头整体变 3 行（根因见下面 CSS 那段注释）。现在标题本身可点
   *   （`role="button"` + tabindex 让键盘也能进：Enter / 空格），悬浮提示是"能点"的暗示。 */
  function startRename(): void {
    if (renaming || activeConversation === null) return
    renameValue = activeConversation.title
    renaming = true
  }

  /** 进改名时聚焦 + 全选：直接打字就替换整段旧标题，不用先删（Svelte 5 的 action）。 */
  function focusSelect(node: HTMLInputElement): void {
    node.focus()
    node.select()
  }

  async function saveTitle(): Promise<void> {
    const id = $activeConversationId
    const title = renameValue.trim()
    renaming = false
    if (!id || title === '' || title === activeConversation?.title) return
    try {
      await renameConversation(id, title)
      // ★ 保存成功要有反馈：其它每一处保存（智能体详情、新建智能体、工作区设置）
      //   都弹一句，这里原来**什么都不说**——而"改了名之后界面还是旧名字"
      //   （列表刷新慢一拍）看起来就是没保存上。
      showToast($t('chat.renamed'))
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err)
    }
  }

  async function remove(id: string): Promise<void> {
    if (!id) return
    /*
     * ★★ D375：先问服务端"删这个对话会动到什么"，再让确认框按**真实结果**说话
     * （目录里还有几项产出 / 会不会连目录删 / 有没有别的对话在用）。
     * 原来这里是一句静态的条件句，使用者当场被它吓到过（他的原话：
     * 「我点删除对话，为什么提示我会删除。我明明在另外一个对话中引用了此目录」）。
     * 拿不到预告就退化成不承诺的那句——那是 lib 里的事，这里只管传进去。
     */
    let preview: DeletePreview | null = null
    try {
      preview = await readApi<DeletePreview>(
        `/api/conversations/${encodeURIComponent(id)}/delete-preview`,
      )
    } catch {
      preview = null
    }
    // ★ 平台自己的确认框（居中），不是 `window.confirm`——理由见 `lib/confirm.ts`
    if (
      !(await askConfirm({
        title: $t('chat.delete'),
        message: deleteConfirmMessage((key, params) => $t(key, params), preview),
        confirmLabel: $t('chat.deleteConfirmYes'),
        danger: true,
      }))
    )
      return
    try {
      await deleteConversation(id)
      showToast($t('chat.deleted'))
      // ★ D493：对话没了，它的草稿也不该留着（否则 localStorage 会攒一堆孤儿条目）
      clearDraft(id)
      // 删的是当前正在看的对话：落到列表第一个，或直接开始新对话
      if (id === $activeConversationId) {
        if ($conversations.length > 0) await openConversation($conversations[0]!.id)
        else startDrafting()
      }
      scrollPositions.forget(id)
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err)
    }
  }

  async function togglePin(id: string, pinned: boolean): Promise<void> {
    try {
      await setConversationPinned(id, !pinned)
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err)
    }
  }

  async function select(id: string): Promise<void> {
    if (id === $activeConversationId && !drafting) return
    drafting = false
    draftingExperiment = false
    draftingCollaboration = false
    pendingText = ''
    errorText = ''
    chatLiveRunId.set(null)
    await openConversation(id)
    await tick()
    await markActiveConversationSeen()
  }

</script>

{#snippet agentReply(turn: ChatTurnView)}
  {#if turn.runId !== null}
    {#if isTurnRunning(turn)}
      <div class="who faint fs-xs">
        {agentOfActive?.name ?? '—'} · {$t('chat.running')}
        <button type="button" class="btn btn--ghost stop" onclick={() => void stop(turn.runId!)}>
          {$t('chat.stop')}
        </button>
      </div>
      <RunLog
        runId={turn.runId}
        {active}
        onterminal={() => {
          if (active) {
            filesTick += 1
            void refresh()
            void refreshTeams(teamConversationId)
          } else {
            refreshWhenVisible = true
          }
        }}
      />
    {:else}
      <div class="who faint fs-xs">
        {agentOfActive?.name ?? '—'}
        {#if turn.toolCount > 0}· {$t('chat.toolsUsed', { count: turn.toolCount })}{/if}
        {#if turn.durationMs !== null}
          · {$t('chat.duration', { seconds: Math.round(turn.durationMs / 1000) })}
        {/if}
        <button
          type="button"
          class="btn btn--link btn--quiet"
          data-turn-detail={turn.id}
          onclick={() => (detailRunId = turn.runId ?? '')}
        >{$t('chat.turnDetail')}</button>
      </div>
      {#if turn.output}
        <div
          class="bubble-link-host"
          data-command-execution="1"
          use:enhanceMarkdownAction={pathVerifyTick}
          onclick={onBubbleClick}
        >
          <ChatBubble role="agent" html={renderedFor(turn, pathVerifyTick)} />
        </div>
      {:else if turn.status !== null && turn.status !== 'completed'}
        <p class="notice bad">
          {$t(`term.runStatus.${turn.status}` as WebTextId)}
        </p>
      {:else}
        <p class="faint fs-xs">{$t('chat.noOutput')}</p>
      {/if}
    {/if}
  {/if}
{/snippet}

{#snippet regularTurn(turn: ChatTurnView)}
  {#if isSystemTurn(turn)}
    <section class="card team-system-turn" data-system-turn={turn.id}>
      <div class="team-system-turn-head">
        <span class="badge badge--outline">{$t('chat.systemNotice')}</span>
        <span class="faint fs-xs">{turn.origin.component}</span>
      </div>
      <p>{turn.systemText}</p>
    </section>
  {:else}
    <!--
      ★★ D343（使用者：气泡内顶部）：**这一轮带了哪些料**做成气泡里的**引用块**——
      像微信/Telegram 的引用回复：先"引用了什么"，再是你的原话。
      ★ D320：它必须看得见，否则"它怎么会知道别的对话里的事"在回看时无从对号。
      ⚠️ 位置沿革：D320/D321 在气泡之上 → D342 挪到气泡之下 → D343 挪进气泡顶部。
        三次都是"同一条信息该摆在哪儿"的判断，最后落在"它属于这条消息"。
      ⚠️ 这一块是**平台写的注脚**：`user-select: none`（不能被拖选复制成"你说的话"）。
    -->
    <ChatBubble role="user" who={$t('chat.you')} text={turn.userText ?? ''}>
      {#snippet head()}
      {#if (turn.attachments ?? []).length > 0}
        <p class="quoted-note" data-quoted-note>
          <span class="quoted-note-k">{$t('chat.quotedBlock')}</span>
          <span class="quoted-note-t">
            {#each turn.attachments ?? [] as att (att.id)}
              {#if att.kind === 'quote' && att.source.conversationId !== undefined}
                {#if $conversations.some((c) => c.id === att.source.conversationId)}
                  <button
                    type="button"
                    class="btn btn--link btn--quiet"
                    data-quoted-jump={att.source.conversationId}
                    onclick={() => void select(att.source.conversationId ?? '')}
                  >{att.label}</button>
                {:else}
                  <span data-quoted-gone>{att.label}{$t('chat.quotedSourceGone')}</span>
                {/if}
              {:else}
                <span data-attachment-name>{att.label}</span>
              {/if}
            {/each}
          </span>
        </p>
      {/if}
      {/snippet}
    </ChatBubble>

    {#if turn.error !== null}
      <p class="notice warn">
        <strong>{$t('chat.turnFailed')}</strong>
        — {turn.error}
      </p>
    {/if}

    {@render agentReply(turn)}
    {#if pendingTeam !== null && turn.id === pendingTeamAnchorTurnId}
      <ChatTeamProposal
        state={pendingTeam}
        agents={$agents}
        busyAction={teamActionBusyId === pendingTeam.id ? teamActionKind : ''}
        error={teamErrors[pendingTeam.id] ?? ''}
        worktreeIssue={teamWorktreeIssues[pendingTeam.id] ?? ''}
        readOnlyReview={teamReadOnlyReviews[pendingTeam.id] ?? false}
        onconfirm={() => void confirmTeamProposal(pendingTeam)}
        onprepare={() => void prepareTeamProposalWorktree(pendingTeam)}
        onreadonly={() => void makeProposalReadOnly(pendingTeam)}
        oninspect={() => void inspectTeamWorkspace(pendingTeam)}
        oncancel={() => void cancelTeamProposal(pendingTeam)}
      />
    {/if}
  {/if}
{/snippet}

<div
  class="split-layout"
  data-list-key="chat"
  data-list-label={$t('shell.resizeList')}
  use:paneResize
>
  <!-- ══════════ 左：对话列表（D66：栏头带 + 五态壳在 ListPane 里）══════════ -->
  <ListPane
    countLabel={$t('chat.listCount', { count: visibleConversations.length })}
    searchPlaceholder={$t('chat.search')}
    filter={chatFilter}
    onFilter={(v) => (chatFilter = v)}
    loading={($loading.conversations && $conversations.length === 0) ?? false}
    loadError={$loadError.conversations ?? null}
    onRetry={() => void loadConversations()}
    retryLabel={$t('common.retry')}
    empty={$conversations.length === 0}
    emptyTitle={$t('chat.empty')}
    emptyHint={$t('chat.emptyHint')}
    onEmptyAction={startDrafting}
    emptyActionLabel={$t('chat.startAction')}
    emptyFiltered={visibleConversations.length === 0}
    emptyFilteredTitle={$t('chat.emptyFiltered')}
    emptyFilteredHint={$t('chat.emptyFilteredHint')}
    onClearFiltered={() => (chatFilter = '')}
    clearFilteredLabel={$t('common.clearFilter')}
  >
    {#snippet rows()}
      <ul class="list-stack conv-list">
        {#each visibleConversations as conversation (conversation.id)}
          <ListRow
            rowClass="conv-row"
            active={!drafting && conversation.id === $activeConversationId}
            onclick={() => void select(conversation.id)}
          >
            {#snippet children()}
              <span
                class="conv-title-row"
                data-chat-status={conversationStatuses.get(conversation.id) ?? 'read'}
              >
                {#if conversationStatuses.get(conversation.id) === 'running'}
                  <span
                    class="conv-status conv-status--running"
                    role="img"
                    aria-label={$t('chat.statusRunning')}
                    title={$t('chat.statusRunning')}
                  ></span>
                {:else if conversationStatuses.get(conversation.id) === 'completed-unread'}
                  <span
                    class="conv-status conv-status--completed"
                    role="img"
                    aria-label={$t('chat.statusUnread')}
                    title={$t('chat.statusUnread')}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <circle cx="8" cy="8" r="7" fill="currentColor" />
                      <path
                        d="m4.7 8.2 2.1 2.1 4.5-4.6"
                        fill="none"
                        stroke="var(--on-accent)"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        stroke-width="1.8"
                      />
                    </svg>
                  </span>
                {:else if conversationStatuses.get(conversation.id) === 'failed-unread'}
                  <span
                    class="conv-status conv-status--failed"
                    role="img"
                    aria-label={$t('chat.statusFailed')}
                    title={$t('chat.statusFailed')}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <circle cx="8" cy="8" r="7" fill="currentColor" />
                      <path
                        d="M8 4.1v4.8"
                        fill="none"
                        stroke="var(--on-accent)"
                        stroke-linecap="round"
                        stroke-width="1.8"
                      />
                      <circle cx="8" cy="11.4" r="1" fill="var(--on-accent)" />
                    </svg>
                  </span>
                {/if}
                <!-- ★ `title` 必须有：这一格是单行省略的，没有它标题一长就**永远看不全**
                   （任务列表、技能/工具的名称列都有） -->
                <!-- ★ D220：空标题 = 还没命名（新建的空对话）⇒ 显示「未命名对话」 -->
                <span
                  class="conv-title ellipsis"
                  title={conversation.title || $t('chat.untitled')}
                  >{conversation.title || $t('chat.untitled')}</span
                >
                {#if conversation.pinnedAt != null}
                  <span class="conv-pinned-badge">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        d="M16 3a1 1 0 0 1 1 1v1h1a2 2 0 0 1 1.8 2.9l-3.1 6.2a2 2 0 0 1-1.8 1.1H15v4a1 1 0 0 1-2 0v-4H9.1a2 2 0 0 1-1.8-1.1l-3.1-6.2A2 2 0 0 1 6 5h1V4a1 1 0 0 1 1-1z"
                      />
                    </svg>
                    {$t('chat.pinned')}
                  </span>
                {/if}
              </span>
              <!-- ★ 「N 轮 · 最近 X 分钟前」：轮数说明它有多重，相对时间说明
                   它有多旧——两者一起才是「这一条还值不值得点开」的答案。
                   ⚠️ 这句用的是 `chat.summary`，它**一直存在却没人用**：原本就
                   打算显示，只是没接上（`relativeTime` 同样是死导入）。
                   准确时间在 `title` 里（列表只需要量级）。 -->
              <span
                class="list-row-sub conv-sub faint fs-xs"
                title={conversation.lastTurnAt === null
                  ? $t('chat.neverUsed')
                  : absoluteTime(conversation.lastTurnAt)}
              >
                <span class="ellipsis"
                  >{agentNames.get(conversation.agentId) ?? '—'} ·
                  {conversation.turnCount === 0 || conversation.lastTurnAt === null
                    ? $t('chat.neverUsed')
                    : $t('chat.summary', {
                        turns: conversation.turnCount,
                        when: relativeTime(conversation.lastTurnAt, now),
                      })}</span
                >
                <!-- ★ D289：短 id（点一下复制完整 id）——使用者要能"说一个聊天"给我分析 -->
                <EntityId id={conversation.id} />
              </span>
            {/snippet}
            {#snippet action()}
              <button
                type="button"
                class="list-row-action conv-pin"
                data-row-action="pin"
                class:pinned={conversation.pinnedAt != null}
                title={conversation.pinnedAt != null ? $t('chat.unpin') : $t('chat.pin')}
                aria-label={conversation.pinnedAt != null ? $t('chat.unpin') : $t('chat.pin')}
                aria-pressed={conversation.pinnedAt != null}
                onclick={() => void togglePin(conversation.id, conversation.pinnedAt != null)}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 17v5" />
                  <path
                    d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="list-row-action"
                data-row-action="delete"
                title={$t('chat.delete')}
                aria-label={$t('chat.delete')}
                onclick={() => void remove(conversation.id)}
              >
                ×
              </button>
            {/snippet}
          </ListRow>
        {/each}
      </ul>
    {/snippet}
  </ListPane>

  <!-- ══════════ 右：消息流（沉淀已搬到独立一页，聊天只留入口按钮） ══════════ -->
  <!-- ★ 右主区（D69.15）：壳 / 栏头 / 空态统一在 MainArea。
       聊天三态：草稿（简单栏头+表单）/ 没选中（空态）/ 对话（chat-head 改名形态
       + 工作目录 + 消息流 + 文件树 + 输入条）。栏头与输入条都是**特殊情况**：
       · 栏头走 head snippet（改名输入要替换 h2、pane-actions 是兄弟元素，塞不进
         结构化 back/title/sub/actions）；
         · 输入条在草稿与对话**两支都在**（D46/D58 的教训：新对话选完执行者必须
           能说第一句话），走 foot snippet 且在空态不渲染。 -->
    <MainArea
      empty={!chatSettingsOpen && !drafting && activeConversation === null}
      emptyTitle={$t('chat.noSelection')}
      bodyClass={chatSettingsOpen ? 'detail-scroll settings-body' : activeConversation !== null ? 'chat-split' : ''}
    >
      {#snippet head()}
        {#if chatSettingsOpen}
          <!-- ★ 295 批：设置进了主区 ⇒ 右栏整块换成面板，它自己带栏头（不给双栏头） -->
        {:else if drafting}
          <!--
            ★★ D220（使用者："建立对话的时候只是新建一个 Item，不需要发送第一句话"）：
              右边那颗「创建对话」按下去直接建出一条**空对话**，进对话页再敲第一句话
              （标题由那句话命名）。输入条照旧在（打第一句就建对话那条老路仍然可用）。
            ★ D250：栏头从 `.pane-head` 换成 **`.detail-head`**——这一屏是
              **④ 新建视图**（`ui-style.md` §2.4.2），骨架就那一份：标题「新建 X」在左、
              主操作在右侧 `.detail-actions` 里（D243 定的规矩，"新建视图没有例外"）。
              原来用旧类名只是为了探针按类名认"起草态"——那是把判据写进实现的坏示范，
              现在探针改认 `[data-chat-create]`（这一屏唯一的钩子）。
            ★ 顺带补一颗「取消」：`head` snippet 会**整个接管**栏头，`MainArea` 的窄屏返回
              按钮因此不渲染——窄屏进起草态原先没有任何出口。取消 = 回空态（不建对话）。
          -->
          <div class="detail-head">
            <div class="detail-head-main">
              <h2>{draftingExperiment
                  ? $t('chat.experiment.new')
                  : draftingCollaboration
                    ? $t('chat.collaboration.new')
                    : $t('chat.newConversation')}</h2>
              {#if !draftingExperiment && draftIsPlatformManager}
                <p
                  class="detail-sub"
                  data-platform-manager-target={draftDesignTarget ?? 'any'}
                >
                  {#if draftDesignTarget === null}
                    {$t('chat.platformManager.targetUnset')}
                  {:else}
                    {$t('chat.platformManager.target', {
                      target: $t(platformDesignTargetLabelKey(draftDesignTarget)),
                    })}
                  {/if}
                </p>
              {/if}
            </div>
            <div class="detail-actions">
              <button
                type="button"
                class="btn btn--primary"
                data-chat-create
                disabled={creating || draftPick.agentId === ''}
                title={draftingExperiment
                  ? $t('chat.experiment.newHint')
                  : draftingCollaboration
                    ? $t('chat.collaboration.newHint')
                    : $t('chat.createHint')}
                onclick={() => void createDraftConversation()}
              >
                {creating
                  ? $t('common.creating')
                  : draftingExperiment
                    ? $t('chat.experiment.create')
                    : draftingCollaboration
                      ? $t('chat.collaboration.create')
                    : $t('chat.createConversation')}
              </button>
              <button
                type="button"
                class="btn btn--ghost"
                data-chat-cancel
                onclick={() => {
                  drafting = false
                  draftingExperiment = false
                  draftingCollaboration = false
                }}
              >{$t('common.cancel')}</button>
            </div>
          </div>
        {:else if activeConversation !== null}
      <div class="detail-head chat-head">
        <div class="chat-head-main">
          {#if renaming}
            <input
              class="rename-input"
              bind:value={renameValue}
              autocomplete="off"
              aria-label={$t('chat.rename')}
              use:focusSelect
              onkeydown={(e) => {
                if (e.key === 'Enter') void saveTitle()
                if (e.key === 'Escape') renaming = false
              }}
            />
            <!--
              ★ D251：与智能体编辑页同一条判据——**没改动时主操作置灰**（改名框一打开
              里面就是当前标题，此时「改名保存」点了也不会有事发生，那是假按钮）。
            -->
            <button
              type="button"
              class="btn btn--primary"
              disabled={renameValue.trim() === '' || renameValue.trim() === (activeConversation.title ?? '')}
              onclick={() => void saveTitle()}
            >{$t('chat.renameSave')}</button>
            <button type="button" class="btn btn--ghost" onclick={() => (renaming = false)}>{$t('chat.renameCancel')}</button>
          {:else}
            <!-- ★ 2026-11（使用者报的）：标题太长会把「改名」按钮挤到第二行 ⇒ 栏头整体 3 行。
                 干脆删掉按钮：标题本身可点（悬浮提示 + 光标变化），点一下就地进改名。 -->
            <!-- ★ D190：截断走全局 `.ellipsis`（flex / display / cursor 留在这条规则里） -->
            <h2
              class="ellipsis"
              role="button"
              tabindex="0"
              title={$t('chat.renameHint')}
              onclick={startRename}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  startRename()
                }
              }}
            >{activeConversation.title || $t('chat.untitled')}</h2>
          {/if}
          <span class="detail-sub chat-head-meta">
            <span class="chat-head-fact ellipsis">{agentOfActive?.name ?? '—'} ·</span>
            <span class="chat-head-turn" data-chat-turn-count
              >{activeConversation.turnCount === 0
                ? $t('chat.neverUsed')
                : $t('chat.turnCount', { count: activeConversation.turnCount })}</span
            >
            {#if actualWorkDir !== null}
              · <span
                class="chat-head-workdir mono ellipsis"
                data-chat-workdir={actualWorkDir}
                title={actualWorkDir}>{actualWorkDir}</span
              >
              <button
                type="button"
                class="btn btn--mini chat-head-workdir-action"
                data-chat-workdir-reveal
                title={`${$t('dirs.revealTitle')}：${actualWorkDir}`}
                onclick={() => void revealWorkDir(actualWorkDir)}>{$t('dirs.reveal')}</button
              >
              <button
                type="button"
                class="btn btn--mini chat-head-workdir-action"
                data-chat-workdir-terminal
                title={`${$t('dirs.terminalTitle')}：${actualWorkDir}`}
                onclick={() => void openWorkDirTerminal(actualWorkDir)}>{$t('dirs.terminal')}</button
              >
            {/if}
            {#if activeSkillNames.length > 0}
              <span class="chat-head-fact ellipsis">· {activeSkillNames.join(' + ')}</span>
            {/if}
            <EntityId id={activeConversation.id} />
          </span>
        </div>
        <!--
          ★★ D324：**改名态下这一排整个收起来**。
          改名时栏头第 1 列要装下「输入框 + 保存 + 取消」，而动作那一列是 `auto`（按内容长）。
          多出「收进技能库」之后这一列宽了 100 多像素，第 1 列被挤窄 ⇒ 改名输入框与
          保存/取消**折成两排**（探针 `chat.renameByClickTitle` 当场红了，D324 实测）。
          收起是符合语义的：改名是这一页的**编辑态**，那一刻唯一有意义的两颗就是保存/取消。
          ⚠️ 不是"删掉动作"：退出改名它们原样回来（与 D214 那条"置灰别拿掉"不冲突——
             那条说的是"能不能点"，这条说的是"现在是不是在改名"）。
        -->
        {#if !renaming}
        <div class="detail-actions pane-actions">
          <!--
            ★ 分批第 262 批：「整理成记忆…」在「沉淀技能」**左侧**（使用者定的位置）。
            两者都是"拿这段对话做点什么"，排在同一个位置列里。

            ★★ 分批第 263 批：**两种"不能用"都用置灰 + 说明表达，不隐藏**。
            这块位置翻过一次车：261 批置灰 → 使用者说"关着就不该有这颗按钮" → 262 批改成
            关着就不渲染 → 使用者回头问"为什么不见了，刚才那样置灰挺好的呀"。
            结论记在这里，别再翻：**关着就置灰并说清去哪儿打开**——一颗不出现的按钮不会
            告诉你它为什么不在，而"关掉记忆"这件事本身是使用者的配置，不是故障。
          -->
          <button
            type="button"
            class="btn btn--ghost"
            data-chat-tidy
            disabled={!memEnabled || activeTurns.length === 0}
            title={!memEnabled
              ? $t('chat.tidyMemoryOffTitle')
              : activeTurns.length === 0
                ? $t('chat.tidyDisabledHint')
                : ''}
            onclick={openTidy}
          >
            {$t('chat.tidyAction')}
          </button>
          <!--
            ★★ D327（使用者："都改成卡片，不再在对话顶栏"）：这里原来有两颗——
            「收进编排库」（D260）与「收进技能库」（D324）。现在都长在各自的候选卡片上
            （动作的主语是"这条候选"），对话头这一排回到"拿这段对话做点什么"
            （整理成记忆 / 沉淀 / 引用 / 删除）。
          -->
          <!--
            ⚠️ D333：这里原来是会话级「沉淀技能」按钮（D80，`goCrystallize` 跳到沉淀页）。
            沉淀整条退场 ⇒ 按钮删掉，这一排只剩「整理成记忆 / 引用其他对话 / 删除」三颗
            （D327 之后"收进编排库 / 收进技能库"已经在各自的候选卡片上）。
          -->
          <!--
            ★★ D339（使用者："顶栏的『引用对话』就不需要了吧"）：这一排那颗**撤掉**。
            它挪到了**材料区栏头**（「工作目录的文件」那一行、「打开」的后面）——
            引用与上传都是"给这个目录/这一轮带材料"，与"打开这个目录"是同一件事的两半。
            ⚠️ 撤的是**位置**不是功能：动作还在，只是不再站在"拿这段对话做点什么"那一排里。
          -->
          <!--
            ★★ D492：**扫描当前工作目录里的技能**（只读；结果用同一张候选卡片渲染）。
            位置：对话头这一排（「拿这段对话做点什么」），**排在「整理成记忆」之后**——
            ① 它跟"文件树列不列得出来"无关，而放在栏脚那颗会被 `filesState === 'hidden'`
               整块吞掉（那是我上一版的缺陷，不是用户的错觉）；
            ② 它产出的是**候选技能卡片**（出现在消息流里），与「打开/引用/传文件」那种
               "给这一轮带材料"不是一级；
            ③ 必须排在「整理成记忆」**之后**：探针钉着那颗是这一排的第一颗（D262）。
          -->
          <button
            type="button"
            class="btn btn--ghost"
            data-skill-scan
            disabled={skScanBusy || $activeConversationId === null}
            onclick={() => void scanSkills()}
          >{skScanBusy ? $t('chat.skScanBusy') : $t('chat.skScan')}</button>
          <!--
            ★ 2026-11（D135）：编排生成者写完草稿（`workflow-draft/workflow-draft.md`）
            才出现「确认采纳编排」——与上面那颗同一模式：**按条件出现**，不置灰。
          -->
          <button type="button" class="btn btn--danger" onclick={() => void remove($activeConversationId ?? '')}>
            {$t('chat.delete')}
          </button>
        </div>
        {/if}
      </div>

      <!--
        ★ 分批第 222 批（使用者定）：**工作目录的路径搬到栏脚那一栏的标题行右侧**。
        使用者：「顶上有一个「工作目录」的路径，我想统一移动到下面的「工作目录的文件」的右侧」。
        它属于"这一栏说的是哪个目录"，本来却挂在页头、隔着一整片消息区；现在两页共用一个位置
        （现在住右栏那一条 `files-rail-path`），本页传 `actualWorkDir`。
      -->
        {/if}
      {/snippet}
      {#snippet body()}
        {#if chatSettingsOpen}
          <ChatSettings onclose={() => (chatSettingsOpen = false)} />
        {:else if drafting}
        <div class="field field--flush">
          <label for="chat-agent">{draftingCollaboration
              ? $t('chat.collaboration.leadLabel')
              : $t('chat.agentLabel')}</label>
          <select id="chat-agent" class="select--full" value={draftChoice} onchange={onDraftChoice}>
            <optgroup label={$t('chat.agentGroup')}>
              {#each agentChoices as choice (choice.value)}
                <!-- ★ 2026-11（D165）：内置成员在下拉里补「（内置）」标识（使用者要求）；
                     而没有 chat 入口的根本不出现（原来是显示 + 置灰，本批改回不显示）。 -->
                <option value={choice.value}
                  >{agentNames.get(choice.agentId) ?? '—'}</option
                >
              {/each}
            </optgroup>
            {#if draftForm.showSkills && skillChoices.length > 0}
              <optgroup label={$t('chat.skillGroup')}>
                {#each skillChoices as choice (choice.value)}
                  <option value={choice.value}>
                    {choice.agentId === ''
                      ? $t('chat.skillOptionSelf', { skill: choice.skill?.name ?? '' })
                      : $t('chat.skillOptionOwned', {
                          skill: choice.skill?.name ?? '',
                          agent: agentNames.get(choice.agentId) ?? '—',
                        })}
                  </option>
                {/each}
              </optgroup>
            {/if}
          </select>
        </div>
        {#if executors.length === 0}
          <p class="notice warn">{$t('chat.noExecutor')}</p>
        {/if}
        {#if draftingExperiment}
          <p class="hint">{$t('chat.experiment.newHint')}</p>
        {:else if draftingCollaboration}
          <p class="hint">{$t('chat.collaboration.newHint')}</p>
        {/if}
        {#if draftForm.showWorkDir}
        {#if draftForm.showConversationHelp}
          {#if heldBackSkills.length > 0}
            <p class="hint" data-skills-need-restart>
              {$t('chat.skillsNeedRestart', {
                skills: heldBackSkills.map((s) => s.name).join(', '),
              })}
            </p>
          {/if}
          <p class="hint">{$t('chat.agentHint')}</p>
        {/if}
        <!--
          工作目录（2026-10 起**只在这里设**）：建对话时定一次，之后详情页只读。
          留空 = 平台自动分配（`conversation.workDir = null`）；填了 = 接进你的
          仓库。风险披露在下面那行，不藏。

          ★ 分批第 229 批：旁边多了「浏览…」——手打路径是门槛最高的一件事（要知道
          绝对路径怎么写），而"接进你的仓库"恰恰是最需要看准的一步。输入框留着：
          选择框打不通的地方（隐藏目录、网络盘）手打仍然是退路。
        -->
        <div class="field field--flush">
          <label for="chat-draft-workdir">{$t('chat.draftWorkDirLabel')}</label>
          <div class="field-row">
            <input
              id="chat-draft-workdir"
              class="draft-workdir-input"
              bind:value={draftWorkDir}
              placeholder={$t('chat.workDirAuto')}
              autocomplete="off"
              spellcheck="false"
            />
            <button
              type="button"
              class="btn btn--ghost"
              data-chat-workdir-browse
              onclick={() => (dirPickerOpen = true)}
            >{$t('dirs.browse')}</button>
          </div>
          <DirPicker bind:open={dirPickerOpen} bind:value={draftWorkDir} />
        </div>
        <p class="hint">{$t('chat.workDirAutoHint')}</p>
        {#each workDirUsage as user (user.kind + user.id)}
          <p class="hint bad" data-workdir-used>{workDirUsageNote($t, user)}</p>
        {/each}
        <p class="hint">{$t('chat.workDirWarning')}</p>
        {#if draftForm.showSkills}
        {#if draftSkill !== null}
          <p class="hint" data-skill-owner>
            {draftSkillOwned
              ? $t('chat.skillOwner', {
                  agent: agentNames.get(draftPick.agentId) ?? '—',
                  skill: draftSkill.name,
                })
              : $t('chat.skillSelfCarried', {
                  agent: agentNames.get(draftPick.agentId) ?? '—',
                  skill: draftSkill.name,
                })}
          </p>
        {/if}
        {/if}
        {/if}
        {#if errorText !== ''}
          <p class="notice bad">{errorText}</p>
        {/if}
        {:else if activeConversation !== null}
        <!--
          ★ 2026-12（使用者："「发送」应该是整个底行，不应该被右侧推动"）：
            右栏与消息流是**并列的两块**，而输入条在 `.pane-foot` 里、**整行宽**。
            做法：正文里再包一层滚动容器（`chat-split` → `chat-split-main`），
            右栏是它的兄弟。`streamEl`（贴底跟读那两个观察者认的元素）也从
            `.pane-body` 挪到这一层——滚动的是它，不是整块 pane-body。
        -->
        <div
          class="chat-split-main"
          data-chat-conversation-id={activeConversation.id}
          bind:this={streamEl}
        >
        {#if $loadError.chatDetail}
          <p class="notice bad">{$loadError.chatDetail}</p>
        {/if}
        {#if detail?.hasEarlier}
          <div class="chat-earlier">
            <button
              type="button"
              class="btn btn--ghost"
              data-load-earlier
              disabled={$loading.chatEarlier}
              onclick={() => void loadEarlierTurns()}
            >{$loading.chatEarlier ? $t('chat.loadingEarlier') : $t('chat.loadEarlier')}</button>
          </div>
          {#if $loadError.chatEarlier}
            <p class="notice bad">{$loadError.chatEarlier}</p>
          {/if}
        {/if}
        <div class="chat-turn-list" bind:this={chatTurnListEl}>
        {#each chatRenderRows as row, rowIndex (row.key)}
          <div
            class="chat-turn-slot"
            style:height={chatTurnWindowState.mounted[rowIndex]
              ? undefined
              : `${chatTurnWindowState.heights[rowIndex] ?? 180}px`}
          >
          {#if chatTurnWindowState.mounted[rowIndex]}
            {#if row.team}
              <article class="turn team-process-row" use:measureChatTurn={row.key}>
                <section
                  class="team-process-section"
                  data-team-process-section={row.key}
                  aria-label={$t('chat.team.executionProcess')}
                >
                  <div class="team-process-overline">{$t('chat.team.executionProcess')}</div>
                  <div class="team-process-steps">
                    <ChatTeamMessage
                      turns={row.turns.filter(isTeamTurn)}
                      states={teamStates}
                      deliveryBusyId={teamDeliveryBusyId}
                      onconfirmundelivered={(messageId) => void confirmUndelivered(messageId)}
                    />
                  </div>
                </section>
                {#each row.turns as replyTurn (replyTurn.id)}
                  {#if isLeadTeamReply(replyTurn)}
                    <div class="team-process-reply">
                      {@render agentReply(replyTurn)}
                    </div>
                  {/if}
                {/each}
              </article>
            {:else}
              {@const turn = row.turns[0]!}
              <article class="turn" use:measureChatTurn={row.key}>
                {@render regularTurn(turn)}
              </article>
            {/if}
          {:else}
            <span class="turn-placeholder" data-chat-turn-placeholder={row.key} aria-hidden="true"></span>
          {/if}
          </div>
        {/each}
        {#if pendingTeam !== null && pendingTeamAnchorTurnId === ''}
          <ChatTeamProposal
            state={pendingTeam}
            agents={$agents}
            busyAction={teamActionBusyId === pendingTeam.id ? teamActionKind : ''}
            error={teamErrors[pendingTeam.id] ?? ''}
            worktreeIssue={teamWorktreeIssues[pendingTeam.id] ?? ''}
            readOnlyReview={teamReadOnlyReviews[pendingTeam.id] ?? false}
            onconfirm={() => void confirmTeamProposal(pendingTeam)}
            onprepare={() => void prepareTeamProposalWorktree(pendingTeam)}
            onreadonly={() => void makeProposalReadOnly(pendingTeam)}
            oninspect={() => void inspectTeamWorkspace(pendingTeam)}
            oncancel={() => void cancelTeamProposal(pendingTeam)}
          />
        {/if}
        {#if pendingChange !== null && activeTeamState !== null}
          <ChatTeamChange
            state={activeTeamState}
            change={pendingChange}
            agents={$agents}
            busyAction={teamChangeBusyId === pendingChange.id ? teamChangeAction : ''}
            error={teamChangeErrors[pendingChange.id] ?? ''}
            onapprove={() => void resolveTeamChange(activeTeamState, pendingChange.id, 'approve')}
            ondecline={() => void resolveTeamChange(activeTeamState, pendingChange.id, 'decline')}
          />
        {/if}
        </div>

        {#if pendingText !== ''}
          <article class="turn">
            <div class="who faint fs-xs">{$t('chat.you')}</div>
            <ChatBubble role="user" pending text={pendingText} />
            <p class="faint fs-xs">{$t('chat.sending')}</p>
          </article>
        {/if}
        <!--
          ★ D255：**候选编排卡片**（编排生成者把存储形状写进工作目录之后出现）。
          它替代了原来栏头那颗「确认采纳编排」按钮 + 一份可改草稿的面板：
          产物是文件，人要看着文件决定收不收；点「收进编排库」直接入库并跳到编排编辑页。
        -->
        <!--
          ★ D256：**候选智能体卡片**（智能体生成者把存储形状写进工作目录之后出现）。
          替代原来栏头那颗「确认生成智能体」按钮 + 可改的岗位卡面板：产物是文件，
          人要看着文件决定收不收；点「生成智能体」直接入库并跳到智能体编辑页。
        -->
        {#if $chatCandidates.agentCandidates.length > 0}
          <ChatAgentCandidates
            conversationId={$activeConversationId ?? ''}
            candidates={$chatCandidates.agentCandidates}
            onadopted={(a) => {
              // 一次性意图：智能体页挂载时拿它选中刚生成的那条
              setFocusIntent('agents', a.id)
              location.hash = '#/agents'
            }}
          />
        {/if}

        <!-- ★ D260：卡片只管"它写成了什么"；动作在顶栏（`page-actions` 的 adopt-workflow） -->
        {#if wfCandidates.length > 0}
          <ChatWorkflowCandidates
            conversationId={$activeConversationId ?? ''}
            candidates={wfCandidates}
            onadopted={(w) => {
              // 一次性意图：编排页挂载时拿它选中刚入库的那条
              setFocusIntent('workflows', w.id)
              location.hash = '#/workflows'
            }}
          />
        {/if}
        {#if skCandidates.length > 0}
          <ChatSkillCandidates
            conversationId={$activeConversationId ?? ''}
            candidates={skCandidates}
            onfix={(prompt) => fixSkillCandidate(prompt, 'draft')}
            onadopted={(sk) => {
              // 一次性意图：技能页挂载时拿它展开刚入库的那一行
              setFocusIntent('skills', sk.id)
              location.hash = '#/skills'
            }}
          />
        {/if}
        {#if triggerCandidates.length > 0}
          <ChatTriggerCandidates
            conversationId={$activeConversationId ?? ''}
            candidates={triggerCandidates}
            onadopted={(service) => {
              setFocusIntent('triggers', service.id)
              location.hash = '#/triggers'
            }}
          />
        {/if}
        <!--
          ★★ D492：扫描出来的候选（`via="scan"` ⇒ 入库传 path、库名取 frontmatter）。
          ⚠️ 只在**扫到了东西**时挂：空结果 / 撞上限的回执走 toast，不在消息流里留一行。
        -->
        {#if skScanned.length > 0}
          <ChatSkillCandidates
            conversationId={$activeConversationId ?? ''}
            candidates={skScanned}
            via="scan"
            onfix={(prompt) => fixSkillCandidate(prompt, 'scan')}
            onadopted={(sk) => {
              setFocusIntent('skills', sk.id)
              location.hash = '#/skills'
            }}
          />
        {/if}
        </div>
                <!--
      ══════════ 最右：「工作目录的文件」一列（2026-12）══════════
      形状照**任务页**那一栏（`.result-grid` 的右列 + `.col-head` + `WorkDirTree`）——
      两页同一个组件、同一套头部，不再一页折叠面板、一页右栏。

      三条来自使用者的要求，逐条对上：
        · 「头有点挤」⇒ 头部只有标题 + 两颗动作；**路径单独一行**（mono 小字、中间省略）；
        · 「可以收起来和展开」⇒ `»` 收起成一条 2.25rem 的竖条（写着栏名 + 几项），点它展开；
        · 「附件三颗在右侧底部」⇒ 住这一栏的底部（`margin-top: auto`），放不下自动折行。
      ⚠️ 只有**展开**时才挂 `WorkDirTree`：收起成竖条时那一列只有 2.25rem 宽，
         没有东西可列（条数由 `filesCount` 留着，竖条上照旧显示）。
    -->
    {#if showFilesRail !== 'none'}
      <aside
        class="files-rail"
        class:collapsed={showFilesRail === 'tab'}
        data-files-rail
        data-files-workdir={actualWorkDir ?? ''}
        title={$t('common.dropFilesHint')}
        ondragover={(e) => { if (e.dataTransfer?.types.includes('Files') === true) e.preventDefault() }}
        ondrop={(e) => {
          e.preventDefault()
          const files = [...((e.dataTransfer?.files ?? []) as unknown as File[])]
          if (files.length > 0) void attachFiles(files, 'file')
        }}
      >
        {#if showFilesRail === 'tab'}
          <button
            type="button"
            class="files-tab"
            data-files-rail-open
            data-rail-collapsed-mode={effectiveRailMode}
            title={railNeedsWorkspaceRecovery
              ? $t('chat.team.worktreeStalled')
              : effectiveRailMode === 'collaboration' && railDisplayTeam !== null
                ? railTeamGroup !== null
                  ? $t('chat.team.taskPendingCountTitle', {
                      group: railTeamGroup.name,
                      count: String(railPendingCount),
                    })
                  : $t('chat.team.railPendingTitle', { count: String(railPendingCount) })
              : $t('files.railExpand')}
            onclick={() => {
              if (railNeedsWorkspaceRecovery) {
                railMode = 'collaboration'
                collaborationRailOpen = true
              } else if (railHasTeam && effectiveRailMode === 'collaboration') {
                collaborationRailOpen = true
              } else {
                setFilesRail(true)
              }
            }}
          >
            {#if effectiveRailMode === 'collaboration' && railDisplayTeam !== null}
              <span class="files-tab-text ellipsis">‹ {railTeamGroup?.name ?? $t('chat.team.tabCollaboration')}</span>
              <span
                class="files-tab-count"
                class:files-tab-count--warn={railNeedsWorkspaceRecovery}
              >{railNeedsWorkspaceRecovery ? '!' : railPendingCount}</span>
            {:else}
              <span class="files-tab-text ellipsis">
                ‹ {#if railHasTeam}
                  {$t('chat.team.tabFiles')}{#if filesCount > 0} · {filesCount}{/if}
                {:else}
                  {$t('chat.workDirHeading')}{#if filesCount > 0} · {filesCount}{/if}
                {/if}
              </span>
              {#if railNeedsWorkspaceRecovery}
                <span class="files-tab-count files-tab-count--warn">!</span>
              {/if}
            {/if}
          </button>
        {:else}
          <div class="col-head">
            <div class="rail-mode-switch" role="tablist" aria-label={$t('chat.railTitle')}>
              <button
                type="button"
                role="tab"
                class="btn {effectiveRailMode === 'files' ? 'btn--secondary' : 'btn--ghost'} btn--sm"
                data-rail-mode="files"
                aria-selected={effectiveRailMode === 'files'}
                disabled={!railTabs.files.available}
                onclick={() => {
                  railMode = 'files'
                  setFilesRail(true)
                }}
              >{$t('chat.team.tabFiles')}</button>
              <button
                type="button"
                role="tab"
                class="btn {effectiveRailMode === 'collaboration' ? 'btn--secondary' : 'btn--ghost'} btn--sm"
                data-rail-mode="collaboration"
                aria-selected={effectiveRailMode === 'collaboration'}
                disabled={!railTabs.collaboration.available}
                onclick={() => {
                  railMode = 'collaboration'
                  collaborationRailOpen = true
                }}
              >{$t('chat.team.tabCollaboration')}</button>
              <button
                type="button"
                role="tab"
                class="btn {effectiveRailMode === 'experiments' ? 'btn--secondary' : 'btn--ghost'} btn--sm"
                data-rail-mode="experiments"
                aria-selected={effectiveRailMode === 'experiments'}
                disabled={!railTabs.experiments.available}
                onclick={() => {
                  railMode = 'experiments'
                  setFilesRail(true)
                }}
              >{$t('chat.team.tabExperiments')}</button>
            </div>
            <div class="files-rail-acts">
              {#if effectiveRailMode === 'files'}
                {#if latestEndedTeam !== null && pendingTeam === null}
                  <button
                    type="button"
                    class="btn btn--ghost btn--sm"
                    data-team-view-history={latestEndedTeam.id}
                    onclick={() => viewEndedTeam(latestEndedTeam)}
                  >{$t('chat.team.historyEntry')}</button>
                {/if}
                <button type="button" class="btn btn--ghost btn--sm" data-files-refresh onclick={() => (filesTick += 1)}>
                  {$t('files.refresh')}
                </button>
              {/if}
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                data-files-rail-close
                title={$t('files.railCollapse')}
                onclick={() => {
                  if (railHasTeam && effectiveRailMode === 'collaboration') {
                    collaborationRailOpen = false
                  } else {
                    setFilesRail(false)
                  }
                }}>»</button
              >
            </div>
          </div>
          {#if effectiveRailMode === 'collaboration' && railDisplayTeam !== null}
            <ChatTeamRail
              state={railDisplayTeam}
              agents={$agents}
              ending={activeTeamState !== null && teamEndingId === activeTeamState.id}
              preparing={activeTeamState !== null && teamActionBusyId === activeTeamState.id}
              error={teamErrors[railDisplayTeam.id] ?? ''}
              loadError={teamLoadError}
              canRelaunch={activeTeamState === null &&
                teamSupported &&
                activeConversation?.collaboration === true}
              relaunching={teamRelaunchBusyId === railDisplayTeam.id}
              onend={() => {
                if (activeTeamState !== null) void endActiveTeam(activeTeamState)
              }}
              onprepare={() => {
                if (activeTeamState !== null) void inspectTeamWorkspace(activeTeamState)
              }}
              onrelaunch={() => void relaunchTeam(railDisplayTeam)}
              onretry={() => void refreshTeams(teamConversationId)}
            />
          {:else if effectiveRailMode === 'collaboration'}
            <p class="hint" data-collaboration-empty>{$t('chat.collaboration.empty')}</p>
          {:else if effectiveRailMode === 'files'}
            {#if runningTurn !== null}
              <p class="hint" data-files-running>{$t('chat.filesRunningHint')}</p>
            {/if}
            <div class="files-rail-tree">
              <WorkDirTree
                base={`/api/conversations/${activeConversation?.id ?? ''}`}
                reloadKey={filesReloadKey}
                bind:count={filesCount}
              />
            </div>
          {:else if effectiveRailMode === 'experiments'}
            <div class="files-rail-tree" data-experiment-rail>
              <p class="hint">{$t('chat.experiment.draftStatus')}</p>
              <p class="hint">{$t('chat.experiment.nextStep')}</p>
            </div>
          {:else if filesState === 'unsupported'}
            <p class="hint" data-files-need-restart>{$t('chat.filesNeedRestart')}</p>
          {/if}
          {#if effectiveRailMode !== null}
          {#if activeConversation !== null}
            <ChatExternalPaths
              paths={activeConversation?.externalPaths ?? []}
              onchange={(path, mode) =>
                setConversationExternalPathMode(activeConversation?.id ?? '', path, mode).then(
                  () => undefined,
                )}
              onadd={(path) =>
                addConversationExternalPath(activeConversation?.id ?? '', path)
              }
              onremove={(path) =>
                removeConversationExternalPath(activeConversation?.id ?? '', path)
              }
            />
          {/if}
          <!--
            ★ 栏底只留三颗「往里加材料」的入口（「打开」已搬到上面路径那一行）。
              D339 的原话（"『打开』后面紧跟着『引用对话』"）说的是它们**是一组**——
              现在这一组是这三颗，打开与路径同组。
          -->
          <div class="files-rail-foot">
            <button type="button" class="btn btn--ghost btn--sm" data-attach-quote disabled={attaching} onclick={openQuote}>
              {$t('chat.attachQuote')}
            </button>
            <button type="button" class="btn btn--ghost btn--sm" data-attach-file disabled={attaching} onclick={() => fileInput?.click()}>
              {attaching ? $t('chat.attaching') : $t('chat.attachFile')}
            </button>
            <button type="button" class="btn btn--ghost btn--sm" data-attach-dir disabled={attaching} onclick={() => dirInput?.click()}>
              {$t('chat.attachDir')}
            </button>
            <input bind:this={fileInput} type="file" multiple hidden onchange={(e) => onPickedFiles(e as unknown as Event, 'file')} />
            <input bind:this={dirInput} type="file" webkitdirectory multiple hidden onchange={(e) => onPickedFiles(e as unknown as Event, 'dir')} />
          </div>
          {/if}
        {/if}
      </aside>
    {/if}
        {/if}
      {/snippet}
      {#snippet foot()}
        <!-- ★ 295 批：设置面板占着右栏时，栏脚（附件 + 输入条）一起让位 -->
        {#if !chatSettingsOpen}
        <!--
          ★ 2026-12：附件三颗的落点。

          使用者定的顺序是三步：①「这些还是应该在右侧底部吧」→ ② 右栏可收/展 →
          ③ 收起之后不能让"加材料"这件事消失。所以：
            · 右栏**展开**时，三颗住右栏底部（栏里是"这个目录现在有什么"，它们是"再往里加点什么"）；
            · 右栏**收起**时，它们落回输入条上方——同一个时刻只有一处，不是两处都能点。
          ⚠️ 隐藏的文件输入跟着按钮走（`fileInput` / `dirInput` 与它们同源），
             "按钮在这、input 在别处"是这仓库踩过的坑。
        -->
        {#if showFilesRail === 'tab'}
          <div class="attach-fallback">
            <button type="button" class="btn btn--ghost" data-attach-quote disabled={attaching} onclick={openQuote}>
              {$t('chat.attachQuote')}
            </button>
            <button type="button" class="btn btn--ghost" data-attach-file disabled={attaching} onclick={() => fileInput?.click()}>
              {attaching ? $t('chat.attaching') : $t('chat.attachFile')}
            </button>
            <button type="button" class="btn btn--ghost" data-attach-dir disabled={attaching} onclick={() => dirInput?.click()}>
              {$t('chat.attachDir')}
            </button>
            <input bind:this={fileInput} type="file" multiple hidden onchange={(e) => onPickedFiles(e as unknown as Event, 'file')} />
            <input bind:this={dirInput} type="file" webkitdirectory multiple hidden onchange={(e) => onPickedFiles(e as unknown as Event, 'dir')} />
          </div>
        {/if}
        <!--
          ★ D463：正文里点开的文件（与文件树点文件名同一个去处）。
          ⚠️ **`base` 必须是接口基址，不是磁盘路径**——`FileViewer` 直接拼 `${base}/file?path=`。
             第一版写的是 `actualWorkDir`（`/Users/…/chat-<id>`），于是请求打到
             `/api/Users/…/file` ⇒ 404 ⇒ "点了打不开"（使用者当场报的）。
             这里用与文件树**同一个**基址（`/api/conversations/<id>`）。
        -->
        {#if pathViewer !== null && activeConversation !== null}
          <FileViewer
            base={`/api/conversations/${activeConversation.id}`}
            entry={pathViewer}
            focusLine={pathViewerLine}
            focusFragment={pathViewerFragment}
            workDir={actualWorkDir ?? ''}
            onclose={() => {
              pathViewer = null
              pathViewerLine = null
              pathViewerFragment = null
            }}
          />
        {/if}
        {#if commandLogViewer !== null}
          <FileViewer
            base={`/api/command-processes/${encodeURIComponent(commandLogViewer.processId)}/log`}
            entry={commandLogViewer.entry}
            workDir=""
            onclose={() => (commandLogViewer = null)}
          ></FileViewer>
        {/if}
        {#if drafting || activeConversation !== null}
      {#if errorText !== ''}
        <p class="notice bad">{errorText}</p>
      {/if}
      <!--
        ★ 分批第 240 批：前缀触发的 chip。**发送前**就告诉你"这句会被记住"——
          发送照常（这句话既是给它的消息，也是一条记忆）；「改」就地改成
          "下次也成立"的说法，「不记」这一次不写。
      -->
      <!--
        ★ 分批第 280 批：**从手改里提词典规则**。
        人把识别错的那个词改对了 ⇒ 直接问"记进词典吗"（下次就不再错）。
        一条建议只在"这次口述"里问一次，而且只在**一处改动**时才出现——
        重写了半句话的情况不该变成全局替换（见 `lib/dictation.ts` 的说明）。
      -->
      <!--
        ★ 分批第 281 批：`via-skill` 模式下的**自动发送倒计时**。
        为什么不是"直接发"：一次识别错误不该直接进对话（更不该被上层 skill 记进 wiki）。
        这 3 秒是给眼睛与手留的窗口——撤销之后字**一个字都不丢**（仍在输入框里）。
      -->
      {#if pendingVoiceSend !== null}
        <div class="mem-chip" data-voice-autosend>
          <span class="mem-chip-k">{$t('chat.voiceAutoSendLabel', { s: String(AUTO_SEND_SECONDS) })}</span>
          <span class="mem-chip-t ellipsis" data-voice-autosend-text>「{pendingVoiceSend.text}」</span>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-voice-autosend-undo
            onclick={undoPendingVoiceSend}>{$t('chat.voiceAutoSendUndo')}</button
          >
        </div>
      {/if}
      {#if memCandidate !== null && memSkip !== memCandidate.text && memAgentId !== ''}
        <div class="mem-chip" data-mem-chip>
          <span class="mem-chip-k">{$t('chat.memoryChipLabel')}</span>
          <span class="mem-chip-t ellipsis" data-mem-chip-text>「{memCandidate.text}」</span>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-mem-chip-edit
            title={$t('chat.memoryChipEditTitle')}
            onclick={() => {
              // 只改输入框；记忆的候选改成"输入框里的字本身"（见 `memForced` 的说明）
              input = memCandidate.text
              memForced = true
            }}>{$t('chat.memoryChipEdit')}</button
          >
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-mem-chip-skip
            onclick={() => (memSkip = memCandidate.text)}>{$t('chat.memoryChipSkip')}</button
          >
        </div>
      {/if}
      <!--
        ★★ D220：起草态**保留输入条**（这是原有的"打第一句就建对话"那条路），
          但同时栏头多了一颗「创建对话」——先建 item、再进对话页敲第一句。
          两条路并存是**故意的**：想马上说就用输入条，想先建再说就按「创建对话」。
      -->
      <!--
        ★ D320：还没发出去的那份引用挂在输入条**上方**，可以点「不用了」撤掉。
        放在输入条之外而不是塞进它的 extra：那一条的高度由输入框决定（见下面那段
        关于"一行只放单行控件"的规矩）。
      -->
      <!--
        ★ D337：附件条。**只在已建对话时出现**——起草态（新建对话页）本次刻意不支持
          附件（使用者 2026-11：「算了，新建对话先不可加文件了」），要带料就先「创建对话」。
        三种来源同一个条：引用对话 / 传文件 / 传目录，选完**立刻**上传（不懒加载）。
      -->
      {#if activeConversation !== null}
        <AttachmentChips
          items={pending.map((p) => ({ id: p.id, kind: p.kind, label: p.label }))}
          onremove={removeAttachment}
        />
      {/if}
        <!--
          ★ D337：回形针撤掉——上传归附件条（那里还能选目录、且选完会变成 chip）。
          留两个入口会出现"这里传了看不到 chip"的分叉。
        -->
      <!--
        ★ 2026-12：斜杠命令（`/kb` 这类）的弹层贴在输入条**上方**。
        · 外面这一圈只干两件事：给弹层当定位锚（`position: relative`）、以及在**捕获
          阶段**先拿到回车——`ChatComposer` 自己的"Enter 发送"挂在 textarea 上，等它
          冒泡到外面，那一轮已经发出去了。
        · 弹层的内容与可见性都由 `slashItems` / `slashOpen` 算出来（见上面那段状态
          说明），模板里不写第二份判断。
      -->
      <div class="composer-slash-wrap" onkeydowncapture={onSlashKeydown}>
        <!--
          ★★ D513：钉住的技能（跨轮常驻）。一个对话同时只有几行，所以是**一行徽标**，
          不是一个面板：它的作用只是"提醒这之后每一轮都按它办"，以及一个取消的出口。
        -->
        {#if slashOpen}
          <div
            class="page-menu page-menu--up"
            data-slash-menu
            role="listbox"
            aria-label={$t('chat.slashMenuLabel')}
          >
            {#each slashItems as c, i (c.name)}
              <button
                type="button"
                class:active={i === slashActiveIndex}
                role="option"
                aria-selected={i === slashActiveIndex}
                title={c.description ?? c.usage}
                onmousedown={(e) => e.preventDefault()}
                onmouseenter={() => (slashIndex = i)}
                onclick={() => {
                  input = insertSlashCommand(input, c.name)
                  slashIndex = 0
                }}>{c.usage}</button
              >
            {/each}
          </div>
        {/if}
          <ChatComposer
            bind:value={input}
            placeholder={$t(composerPlaceholderKey)}
            disabled={runningTurn !== null || finishingVoiceForSend}
            sendLabel={$t('chat.send')}
            sendDisabledTitle={runningTurn !== null
              ? $t('chat.sendWhileRunning')
              : finishingVoiceForSend
                ? $t('chat.voiceTranscribingTitle')
                : $t('chat.sendNotReady')}
            normalize={normalizeSlashPrefix}
            onsend={() => void sendFromComposer()}
          >
          <!--
            ★ 分批第 278 批：**语音按钮**走输入条的 `extra`（右边那一组里，紧挨着回形针
            与「发送」）。用 `extra` 而不是另开一行：一行只放单行控件那条规矩（见
            `tools/layout-probe/README.md` 的坑清单）——输入条的高度由输入框决定，
            塞第二行会让栏脚凭空长高一行。
            ⚠️ 只有 daemon 报出 `voice-dictation` 能力时才画它（旧 daemon 上
              `/api/voice/*` 是 404，画出来就是一颗点了没反应的按钮）。
          -->
          {#snippet extra()}
            <!--
              ★ 换引擎之后**不再传 conversationId**：那条"从对话里抽词喂识别提示"的路随
                `initialPrompt` 一起退场了（引擎不接受提示词，见 `voice/vocab.ts` 文件头）。
              ★ onlive：录音期间把"已定稿 + 当前这句"实时交给输入框（边录边长字）。
            -->
            <VoiceButton
              bind:this={voiceButton}
              onlive={(live) => (live === null ? clearVoiceLive() : applyVoiceLive(live))}
              ontext={(text) => insertDictation(text)}
            />
          {/snippet}
          </ChatComposer>
      </div>
        {/if}
        {/if}
      {/snippet}
    </MainArea>


    <!--
      ★ D320：「引用其他对话」对话框。★ D337：确认之后**立刻**交给服务端落盘
      （`POST …/attachments`），返回值变成附件条上的一个 chip——不再是"挂在输入条上
      等发送"（那时落盘 = 懒加载，使用者明确不要）。
    -->
    <!--
      ★★ D351：**这一轮的过程**弹窗。`size="wide"` 与引用挑选器同一档（要装得下
      "调用工具 + 命令 + 输出"那种长行）。里面的 `RunLog` 用 `fill`：它吃满这一层
      的高度、自己内部滚动——给固定 max-height 会让弹窗里出现**两个**滚动条
      （任务详情页为这件事改过一次，D69.12）。
    -->
    <Modal
      open={detailRunId !== ''}
      title={$t('chat.turnDetailTitle')}
      size="full"
      fillBody
      closeLabel={$t('common.close')}
      ariaLabel={$t('chat.turnDetailTitle')}
      onclose={() => (detailRunId = '')}
    >
      <div class="turn-detail" data-turn-detail-body>
        {#if detailRunId !== ''}
          <RunLog runId={detailRunId} fill />
        {/if}
      </div>
    </Modal>

    <Modal
      bind:open={quoting}
      title={$t('chat.quoteTitle')}
      subtitle={$t('chat.quoteHint')}
      size="wide"
      closeLabel={$t('common.close')}
      ariaLabel={$t('chat.quoteTitle')}
      onclose={closeQuote}
    >
      <div class="quote-pick" data-quote-picker>
        {#if quoteError !== ''}
          <p class="notice bad">{quoteError}</p>
        {/if}
        <!--
          ★★ D535（使用者：「对话框宽度可以再宽，另外增加一个过滤（按智能体进行过滤）……
             还缺少一个全选」）：挑选器顶部一条工具行：「智能体」下拉 + 全选/取消全选。
          · 宽度：`size="wide"`（74rem / 96vw）——与「这一轮的过程」那一档同一个尺寸，
            **不新开一档**。一行要装"标题 + 智能体名 · N 轮"，42rem 那档把标题挤成
            两三个字，看不出是哪段对话。
          · 过滤走 `<select>`（界面风格里单行控件就那几样，不另开 chip 组）；选项只列
            **候选里真出现过的**执行者，选出来不会是空屏。
          · 全选/取消全选**只作用于过滤出来的那几段**（使用者那条要求）。它放在**列表
            上方**而不是底栏：底栏那三样是"这一轮怎么带"（范围/取消/确认），而它改的是
            列表里勾了谁——同一个动作的两个阶段不放同一条轨道上。
        -->
        <div class="quote-tools">
          <label class="quote-filter">
            <span class="faint fs-xs">{$t('chat.quoteFilterLabel')}</span>
            <select
              value={quoteFilter}
              data-quote-filter
              onchange={(e) => (quoteFilter = (e.currentTarget as HTMLSelectElement).value)}
            >
              <option value="">{$t('chat.quoteFilterAll')}</option>
              {#each quoteAgentOptions as o (o.id)}
                <option value={o.id}>{o.name}</option>
              {/each}
            </select>
          </label>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-quote-select-all
            disabled={quoteVisible.length === 0}
            onclick={toggleQuoteSelectAll}
            >{quoteAllVisibleSelected
              ? $t('chat.quoteSelectNone')
              : $t('chat.quoteSelectAll')}</button
          >
        </div>
        <!--
          ★ D321：候选是**全部**对话（`$conversations`），不是左栏那份 `visibleConversations`
          ——那份被搜索框过滤过，聊天列表里打了字，别的对话就从候选里消失了。
          没有轮次的空对话不列：勾了它也没东西可带。
          ★ D336：一行 = 一段对话（勾它就是带上整段）。
          ★★ D534（使用者："每个项需要显示智能体名，不需要显示对话的内容在里面"）：
          副行那段"第一句 → 最后一句"（`digest`）撤了。一行现在是
          **标题 + 智能体名 · N 轮**——挑哪一段靠"这是谁在聊的、聊了多久"，
          不靠把别人说过的话再摊一遍在挑选框里。
          ★★ D535：列表画的是 `quoteVisible`（过掉当前过滤之后的那几段）。
        -->
        {#if quoteCandidates.length === 0}
          <p class="hint">{$t('chat.quoteEmpty')}</p>
        {:else if quoteVisible.length === 0}
          <p class="hint">{$t('chat.quoteFilterEmpty')}</p>
        {/if}
        {#each quoteVisible as c (c.id)}
          <!--
            ⚠️ 不用 `{@const}`：它会把块体变成函数作用域，里面的 `$t(...)` 就变成
            "在非顶层作用域订阅 store"（Svelte 5 直接报错）。所以这里读派生变量
            `quoteSelById[c.id]`，不套 `{@const}`。
          -->
          <!-- ★★ D535：`data-quote-agent-id` 是给探针认"这一行属于哪个执行者"用的
               （探针要把过滤下拉设成同一个 id，再验全选只勾这几行）——界面上不显示，
               但它让判据不必去解析"名字 · N 轮"那串文字。 -->
          <label class="quote-row" data-quote-row={c.id} data-quote-agent-id={c.agentId}>
            <input
              type="checkbox"
              checked={quoteSelById[c.id] !== undefined}
              onchange={() => toggleQuoteConversation({ id: c.id, title: c.title })}
            />
            <span class="quote-row-body">
              <span class="quote-row-head">
                <span class="quote-row-title ellipsis">{c.title || $t('chat.untitled')}</span>
                <!-- ★★ D534：智能体名。名字表是派生的 `agentNames`（与左栏那一行同一份
                     ——执行者改了名，这里跟着变；不认识这个 id 就写「—」，不编一个）。 -->
                <span class="quote-row-agent faint fs-xs" data-quote-agent
                  >{agentNames.get(c.agentId) ?? '—'} ·
                  {$t('chat.turnCount', { count: c.turnCount })}</span
                >
              </span>
            </span>
          </label>
        {/each}
      </div>
      <svelte:fragment slot="foot">
        <!--
          ★ D336：「范围」一次管所有选中的对话（一个一个设是没必要的细）。
          ⚠️ 这是个 `<select>`：界面风格里单行控件就那几样（`ui-style.md` §2），
            不另开一套 chip 组。
        -->
        <label class="quote-scope" data-quote-scope-wrap>
          <span class="faint fs-xs">{$t('chat.quoteScopeLabel')}</span>
          <select
            value={quoteMode}
            onchange={(e) => setQuoteMode((e.currentTarget as HTMLSelectElement).value as QuoteScope)}
            data-quote-scope
          >
            <option value="all">{$t('chat.quoteScopeAll')}</option>
            <option value="recent">{$t('chat.quoteScopeRecent', { n: '10' })}</option>
            <option value="userOnly">{$t('chat.quoteScopeUserOnly')}</option>
          </select>
        </label>
        <button type="button" class="btn btn--ghost" onclick={closeQuote}>{$t('common.cancel')}</button>
        <button
          type="button"
          class="btn btn--primary"
          data-quote-confirm
          disabled={quoteTotal === 0}
          title={quoteTotal === 0 ? $t('chat.quoteNoneSelected') : ''}
          onclick={confirmQuote}
        >
          {$t('chat.quoteConfirm', { n: String(quoteTotal) })}
        </button>
      </svelte:fragment>
    </Modal>

    <!--
      ★ 分批第 240 批：「整理成记忆」对话框（**手动**打开）。
      勾完之后由这一页落库（对话框自己不发请求），并在对话里留一行可撤销的回执。
    -->


    <ChatMemoryTidy
      bind:open={tidyOpen}
      conversationId={activeConversation?.id ?? ''}
      onconfirm={(items, forget) => {
        void (async () => {
          await captureMemory(
            memAgentId,
            items.map((it) => ({
              text: it.text,
              kind: it.kind,
              ...(it.evidence === undefined ? {} : { evidence: it.evidence }),
              // ★ 分批第 251 批：整理想说"这条是某条旧记忆的新版"时，平台先加新的再删旧的
              ...(it.replaces === undefined ? {} : { replaces: it.replaces }),
              // ★ 分批第 252 批：这条的**来源原话**（下次整理按它查重，不看措辞）
              ...(it.source === undefined ? {} : { source: it.source }),
            })),
            forget,
          )
        })()
      }}
      oncancel={() => {}}
    />

    <!-- ★ 2026-11 设计定稿（§3.5）：「确认生成智能体」面板（岗位卡 + 配套技能审阅） -->

</div>

<style>
  /**
   * ★ D463：气泡外面那层**只为事件委托**的容器。
   * `display: contents` = 它自己不生成盒子，排版与"直接放只 ChatBubble"完全一致
   * （否则多一层 div 会跟着父级的 gap/尺寸变）。
   */
  .bubble-link-host {
    display: contents;
  }


  /* ⚠️ D427：`.mem-note` / `.mem-note-k` / `.mem-note-t` 三条随那条常驻回执一起删了
     （"已记进它的记忆 · 撤销"现在是一层 toast，不再是对话里的一行）。 */
  /*
   * ★ D320：「这一轮引用了…」那一行旁注。
   *
   * ★★ D341（使用者：「颜色有问题」）：原来这里是
   *   `background: var(--accent-dim)` + `border-left: 2px solid var(--accent)`。
   *   **那是错的**：`--accent-dim` 在**亮色主题**下就等于 `--accent`（`#2560ba` 实心蓝），
   *   只配 `--on-accent`（白字）用——`app.css` 里所有正当用法都成对出现（`.btn--primary`、
   *   页签 active 那一格…）。而这一行写的是 `--text-dim`/`--text-faint` 的小字、
   *   标签还用了 `--accent` ⇒ **标签和底色是同一个色值，直接看不见**，其余字也糊在蓝底上。
   *
   *   现在是一条不填色、不加竖线的小字旁注（紧跟气泡，同位置的两条旁注该长得一样）。
   *   ⚠️ D427：原来这里写着"与隔壁那条「已记进它的记忆 · 撤销」（`.mem-note`）同一副形状"
   *      ——那个隔壁已经搬进 toast 了，这句话只留作历史依据。
   *   ⚠️ `.quoted-attached` 那半个选择器随 D339 的 chips 一起没了，一并删（死选择器）。
   */
  /*
   * ★★ D343（使用者：气泡内顶部）：它是气泡里的**引用块**，形状照微信/Telegram 的引用回复——
   * 左边一条 2px 的 accent 竖线 + 一行 `--fs-xs` 淡字，然后才是你的原话。
   *
   * 三条硬要求（都量过）：
   *   · **`user-select: none`**：这是平台写的注脚，不能被拖选复制成"你说过的话"
   *     （`ChatTurn.userText` 是记忆整理核对你原话的依据，D320 的纪律）；
   *   · **不填底色**：`--accent-dim` 是**实心强调底**（亮色下等于 `--accent`，D341 那次
   *     就是把它当淡底用、标签和底色同色看不见）；要强调就靠这条左竖线；
   *   · 颜色在气泡底（`--surface-2`）上实测：`--text-faint` 4.66:1、`--accent` 4.88:1（都过 4.5）。
   * 分隔靠"竖线 + 下内距"，不画发丝线：`--line` 在气泡底上只有 1.15:1，画上去等于没画。
   */
  .quoted-note {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-2);
    padding-left: var(--sp-2);
    border-left: 2px solid var(--accent);
    font-size: var(--fs-xs);
    color: var(--text-faint);
    user-select: none;
  }
  .quoted-note-k {
    color: var(--accent);
    white-space: nowrap;
  }
  .quoted-note-t {
    min-width: 0;
  }
  /*
   * 弹窗里的挑选器：**一行一段对话**（勾它 = 带上整段，范围在底栏选）。
   * ★ D336：原来是"一块 = 一段对话 + 下面展开它的轮次逐轮勾选"，现在没有第二层了。
   */
  .quote-pick {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  /*
   * ★ D322：使用者说"每个 item 为什么那么高，看起来怪怪的"。一行的高度只该由**一行字**
   *   决定（约 21px）+ 上下各 4px 内距；竖向内距给 12px 时每条都胖成 39px。
   */
  .quote-row {
    display: flex;
    /* ★ D336：勾选框在左、文字在右（D322 那版是上下堆） */
    flex-direction: row;
    align-items: flex-start;
    gap: var(--sp-2);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
  }
  /*
   * ★★ D322（使用者："引用对话，列表的的名字都没有出来，完全看不到是什么"）：
   *   全局 `input { width: 100% }`（单行输入框那条规矩）**也会作用到勾选框**——
   *   实测勾选框被撑到 562px，把名字挤成 0px（文字在、宽度 0，看上去就是一片空白）。
   *   这里把勾选框按"原生大小"放回去（`width:auto` + `flex:0 0 auto`）。
   *   ⚠️ 与 `AgentForm` 的 `.entry-option input { width: auto }` 同一做法：这是**这一行
   *      自己的排布**，不是重新定义控件的长相（后者只在 `app.css`）。
   */
  .quote-row input {
    /* 勾选框的长相已在 `app.css` 归位（D322），这里只管它在**这一行**里别多出上外边距 */
    margin: 0;
  }

  /*
   * 裸 `label` 不带全局表单边距（`agentdeck/label-layout` 守着）；这里仍显式清零并恢复
   * 正文色，让这一行只受自己的 flex 布局约束。
   */
  .quote-row {
    margin: 0;
    color: var(--text);
    cursor: pointer;
  }
  /*
   * 右半边：★★ D534 起只有一行——"标题 + 智能体名 · N 轮"（原先第二行那句
   * "第一句 → 最后一句"撤了）。所以是横向一条、不是上下两层：`body` 仍留成
   *   flex 容器（它是标题与元信息的分界，模板结构没变），但只装这一行。
   */
  .quote-row-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .quote-row-head {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    min-width: 0;
  }
  .quote-row-title {
    min-width: 0;
    flex: 1;
  }
  /* ★★ D534：智能体名 · N 轮——标题旁边那一小截元信息，**不换行也不被压没**
     （`flex-shrink: 0`：名字宁可挤掉标题的省略号，也不能自己先没）。
     ⚠️ 字色/字号**不在这里写**：那一档是全局的 `.faint fs-xs`（与左栏
        `list-row-sub` 同一档）——页面里再写一遍颜色，就是第二处定义。 */
  .quote-row-agent {
    flex-shrink: 0;
    white-space: nowrap;
  }
  /*
   * 底栏那个「范围」下拉：与前后的按钮同一行高度。
   *
   * ★★ D535 实测的一处：全局 `select` 曾经固定 `width: 100%`，放进这种"淡字标签 +
   *   下拉"的横排里会吃满整行、把中文标签压成两行。现在共享默认按内容取宽；这里只留
   *   标签的防折行约束（`flex: 0 0 auto` + `nowrap`），不再在页面里重写下拉宽度。
   *   `.quote-filter` 与 `.quote-scope` 是同一个配方，所以规矩写在两处共用的选择器上。
   */
  .quote-scope,
  .quote-filter {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .quote-scope {
    margin: 0 auto 0 0;
  }
  .quote-scope > span,
  .quote-filter > span {
    flex: 0 0 auto;
    white-space: nowrap;
  }
  .quote-scope > select,
  .quote-filter > select {
    /* 横排只由 `align-items: center` 对齐，不允许祖先给 select 添上边距。 */
    margin-top: 0;
  }
  /*
   * ★★ D535：列表上方那条工具行——「智能体」下拉在左、全选在右（`space-between`：
     两件事各管一头，不与下面的行挤在一起）。
   */
  .quote-tools {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  /* 与底栏 `.quote-scope` 同一个配方（横排规矩见上面那条注释） */
  .quote-filter {
    margin: 0;
  }
  /* 记忆 chip（分批第 240 批）：贴在输入条上方，一眼看出"这一句会被记住" */
  /*
   * ★ 2026-12：斜杠命令弹层的位置锚。
   *
   * 它只做两件事：给上面的 `.page-menu` 当定位锚（`position: relative`）、以及
   * **捕获阶段**先拿到键盘（说明见 `onSlashKeydown`）。
   * ⚠️ 自己不画边框 / 底色 / 内距——输入条的 `.pane-foot` 仍由它自己画，外面这一层
   *   看不出来，所以栏脚的高度与留白与以前逐像素相同（改过布局要跑 `probe:layout`）。
   *   弹层的形状（圆角、边框、行高）全部来自全局的 `.page-menu`（`app.css` 一处定义）。
   */
  .composer-slash-wrap {
    position: relative;
    flex-shrink: 0;
  }

  /*
   * ★★ D513：钉住的技能那一行（输入条上方）。
   * 只是一行提示 + 取消出口，所以刻意做得很轻：一条淡字 + 几个等宽名字，不是面板。
   */
  .pinned-skills {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }

  .pinned-chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    padding: 0 var(--sp-2);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-pill);
    background: var(--surface);
    font-size: var(--fs-xs);
  }

  .mem-chip {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-2);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--line));
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
    border-radius: var(--radius);
    font-size: var(--fs-xs);
  }
  .mem-chip-k {
    color: var(--accent);
    font-weight: 600;
    white-space: nowrap;
  }
  .mem-chip-t {
  /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    flex: 1 1 auto;
    min-width: 0;
    color: var(--text-dim);
  }







  /* 展开箭头定宽：不定宽时，标题会随着 ▸/▾ 的宽度差左右抖 */


  /*
    ★ 2026-10（紧凑性）：原来 `.list-pane` 有 `max-width: 22rem`，而 `.split-layout`
      的 grid 第一列是 `minmax(20rem, 26rem)`——宽窗口下列是 416px，列表栏却只
      画到 352px，右侧空出一整条 64px 的 grid 列（实测左栏右缘 592、右栏左缘 656）。
      选中框因此看起来"宽度不够"。去掉 max-width，让列表栏占满自己的列（与
      Agents/Tasks 同一档 416px）。
  */
  /* ⚠️ 2026-11：`.conv-list` 自己的重置**删了**（重置 + 行距现在只在
     `app.css` 的 `.list-stack` 里，markup 是 `class="list-stack conv-list"`）。
     六个列表页各写一份同样的六行 = 第六份迟早只改了一半。 */

  /* ★ 整行可点 + 右侧独立删除按钮（与「智能体」那栏的 `.agent-row` 同形）。
       按钮里套按钮是非法结构，所以容器是 `li`，里面放主按钮 + 兄弟删除按钮。 */
  /* ★ 选中框画在**容器 `li`** 上（背景 + `--accent` 描边），与任务页
     `.task-row` / 智能体页 `.agent-row` 完全同形：三项列表的"当前选中"长得
     一模一样，连"框把右边的删除按钮一起圈进去"这一点都一致。
     ⚠️ 描边色原来写在里面的按钮上、用的是 `--line-strong`（灰）——那是**唯一**
     一处这样写的，于是聊天栏的选中框与另外两栏不一样（颜色不同、范围也不同）。 */
  /* 删除按钮：默认几乎不可见，hover 才露出危险色——扫列表时不该被一排 × 吵到 */
  .conv-title {
    /* D65：标题与任务/智能体同一档（`--fs-base` 继承 + 600）——原来 fs-sm/常规，
       三页标题字号字重各不一样（实测 13/400、14/600、14/700）。 */
    font-weight: 600;
    color: var(--text);
    /* ★ 310 批（使用者报的：标题被拉成两行，末尾却还带省略号）：行内元素上
       `overflow`/`text-overflow` **不生效**——`nowrap` 只挡住换行点的算法，
       长中文在窄栏里仍会被父级按钮的宽度顶出去、看起来像两行。必须 `display: block`
       + `max-width: 100%`，省略号才有"盒子"可裁。
       ★ D190：那句话是对的，**但它对每一处块级标题都成立**——所以那四行搬进了全局
       `.ellipsis`（app.css），这里只留 `display: block`（行内元素必须先变成盒子）。 */
    display: block;
  }

  .conv-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .conv-title-row .conv-title {
    flex: 0 1 auto;
    min-width: 0;
  }

  .conv-title-row[data-chat-status='completed-unread'] .conv-title,
  .conv-title-row[data-chat-status='failed-unread'] .conv-title {
    font-weight: 700;
  }

  .conv-status {
    display: inline-grid;
    flex: 0 0 auto;
    width: 14px;
    height: 14px;
    place-items: center;
  }

  .conv-status svg {
    display: block;
    width: 100%;
    height: 100%;
  }

  .conv-status--running {
    border: 2px solid color-mix(in srgb, var(--accent) 24%, transparent);
    border-top-color: var(--accent);
    border-right-color: var(--accent);
    border-radius: 50%;
    animation: conv-list-spin 0.8s linear infinite;
  }

  .conv-status--completed {
    color: var(--good);
  }

  .conv-status--failed {
    color: var(--bad);
  }

  @keyframes conv-list-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .conv-status--running {
      animation: none;
    }
  }

  .conv-pinned-badge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
    padding: 1px 6px;
    border-radius: var(--radius-pill);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    font-size: var(--fs-2xs);
    font-weight: 700;
    line-height: 1.4;
    white-space: nowrap;
  }

  .conv-pinned-badge svg {
    width: 10px;
    height: 10px;
    fill: currentColor;
  }

  .list-row-action.conv-pin {
    margin-right: 0;
    padding: 0;
    opacity: 0;
  }

  .list-row-action.conv-pin svg {
    width: 15px;
    height: 15px;
    display: block;
  }

  .list-row-action.conv-pin.pinned {
    opacity: 1;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }

  .list-row-action.conv-pin.pinned svg {
    fill: color-mix(in srgb, var(--accent) 20%, transparent);
  }

  :global(.list-row:hover) .conv-pin,
  :global(.list-row:focus-within) .conv-pin {
    opacity: 1;
  }

  .list-row-action.conv-pin:hover {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    color: var(--accent);
  }

  /* ⚠️ 2026-11（D142）：`.conv-sub` 的声明删了——行的第二行统一走 app.css 的
     `.list-row-sub`（基线对齐 + 字号字色显式写）。这一页没有额外形状。 */

  /* ★ 313 批：栏头改用 `.detail-head` 那套 grid 骨架（标题左列 / 动作右列 /
     元信息自动落到第二行）。原来这里是 `.pane-head` + 自己写的 flex，与任务、
     智能体两页的头**根本不是同一套**——使用者说的"风格没统一"就是这个。
     本组件只保留"聊天特有"的东西（标题里的改名输入框）。 */

  /* ★ 311/312 批（"标题被拉成两行"）：栏头一行里是标题 + 「改名」按钮，
     辅助信息独占第二行——做法是允许换行、副题 `flex: 0 0 100%`、
     标题 `flex: 1 1 auto; min-width: 0` 单行省略。
     ⚠️ 2026-11 被使用者报的 bug 推翻：「改名」按钮已删，标题本身可点进改名
     （按钮在长标题下会被挤到第二行 ⇒ 栏头 3 行，根因写在 h2 那条的注释里）。 */
  .chat-head-main {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-1) var(--sp-2);
    min-width: 0;
  }

  /* 辅助信息（执行者 · 轮数 · 技能）：强制换到第二行 */
  .chat-head-main > .detail-sub {
  /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    flex: 0 0 100%;
    min-width: 0;
  }

  .chat-head-meta {
    width: 100%;
  }

  .chat-head-fact {
    flex: 0 1 auto;
    min-width: 0;
  }

  .chat-head-turn {
    flex: none;
    white-space: nowrap;
  }

  .chat-head-workdir {
    flex: 1 1 0;
    min-width: 0;
  }

  .chat-head-workdir-action {
    flex: none;
  }

  .chat-head-main > h2 {

  /* D190：截断四行收进全局 `.ellipsis`（markup 里已经带上） */
    /* ★ 2026-11（使用者报的：标题太长把「改名」挤到第二行、整体 3 行）：
       **flex-basis 必须是 0，不能是 auto**。`auto` 时 basis = 整段标题的内容宽
       （headless Chrome 实测：1258px 的标题 + 444px 的容器），flex-wrap 里它
       自己占满第一行、同排的按钮只能换行。basis 0 + grow 1 = 先让同排的按钮
       坐下、再占满剩余宽度省略——删掉按钮后 h2 独行，宽窄窗都稳定两行。 */
    flex: 1 1 0;
    min-width: 0;
    display: block;
    /* 标题本身可点进改名（按钮已删）：光标与悬浮下划线给出"能点"的暗示 */
    cursor: pointer;
  }
  .chat-head-main > h2:hover {
    text-decoration: underline;
  }

  /* 改名输入框与「保存/取消」：`.chat-head-main > button` 已把按钮钉成
     `flex: 0 0 auto; white-space: nowrap`（按钮永远不换行、不被压扁）。 */
  .chat-head-main > button {
    flex: 0 0 auto;
    white-space: nowrap;
  }

  .rename-input {
    /* ★ 2026-11：输入框也要 `flex: 1 1 0`（能缩能长），与「保存/取消」同排——
       原来 `min-width: 14rem` 在窄栏里会把整排顶出右缘（同一条 flex-basis 的坑）。 */
    flex: 1 1 0;
    min-width: 8rem;
  }

  /* D69.15.2 栏头标题对齐：默认的 ghost 按钮（垂直 padding 8px×2，高 38px）和
     input（自带内边距，高 ~31px）在 baseline 对齐里是**行里最高的**，把 h2 往下
     顶（实测标题 top 75 vs 任务/智能体的 68——"Title 高度不一样"的第二个出处）。
     压到与标题同高（竖 padding 归零、input 字号对齐 fs-lg），行高=标题高，标题
     回到栏头顶部 16px 那一档。 */
  .chat-head-main .btn--ghost {
    padding-top: 0;
    padding-bottom: 0;
  }
  .rename-input {
    padding-top: 0;
    padding-bottom: 0;
    font-size: var(--fs-lg);
  }

  /**
   * ★ 2026-12（使用者："「发送」应该是整个底行，不应该被右侧推动"）：正文分成两块——
   *   左边消息流（**它自己滚**）、右边「工作目录的文件」。输入条在 `.pane-foot` 里，
   *   于是在两块**下面**、整行宽。
   *
   * ⚠️ 滚动容器从 `.pane-body` 换成了这里的 `.chat-split-main`：贴底跟读那两个观察者
   *   认的是 `streamEl`，现在绑在它身上（原来绑在 `.pane-body` 上——不换的话，
   *   消息会长到 pane 外面、而"跟到底"跟的是那个不滚的盒子）。
   */
  :global(.chat-split) {
    display: flex;
    flex-direction: row;
    padding: 0;
    overflow: hidden;
  }
  .chat-split-main {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: var(--pad-frame-body);
  }

  .chat-earlier {
    display: flex;
    justify-content: center;
  }

  .turn {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }

  .chat-turn-list {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }

  .chat-turn-slot {
    flex: 0 0 auto;
    min-width: 0;
  }

  .team-process-section {
    position: relative;
    min-width: 0;
  }

  .team-process-overline {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
    color: var(--text-faint);
    font-size: var(--fs-xs);
    font-weight: 700;
    letter-spacing: 0.04em;
    line-height: 1.35;
  }

  .team-process-steps {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: var(--sp-3);
  }

  .team-process-reply {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: var(--sp-1);
    margin-top: var(--sp-2);
  }

  .team-system-turn {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3);
  }

  .team-system-turn-head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }

  .team-system-turn p {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .rail-mode-switch {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
  }

  .turn-placeholder {
    display: block;
    width: 100%;
  }

  .who {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }

  /* ★ 分批第 194 批：`.bubble*` 那一族样式搬进了 `@agentdeck/ui` 的 `ChatBubble`
     （沉淀页共用同一份）。这里只剩 `.turn` / `.who` 的布局——它们管的是"谁+气泡"这一层的
     排布，而气泡自己的观感（圆角令牌、user 靠右 85%、agent 满宽、Markdown 内边距）
     只有一个出处。 */

  .stop {
    margin-left: auto;
  }

  /**
   * ★ D351：弹窗里那一层的高度。
   *
   * 为什么**必须**给一个确定高度：里面的 `RunLog` 用 `fill`（`flex: 1` + 内部滚动），
   * 而 flex 的高度要由外部给定——不给它就会拿内容高度，于是"弹窗里两个滚动条"
   * （`modal-body` 自己也在滚）。任务详情页为这件事改过一次（D69.12），同一个坑。
   */
  .turn-detail {
    display: flex;
    flex-direction: column;
    /* ★★ D353：**不再自己定高**（D352 写的是 `min(76vh, 46rem)`，而那个 `46rem` 上限
       在任何高于 968px 的窗口里都先到 —— 于是窗口再高，框也只有 736px 高，看起来
       "只有整屏一半"，正是使用者报的样子）。
       现在由弹窗给确定高度（`.modal.full` = 84vh），这一层吃剩下的全部：
       `flex: 1` + `min-height: 0` 是标准写法，`Modal fillBody` 负责把正文变成 flex 容器。
       ⚠️ 里面的 `.log` 才是唯一滚的那个；这一层和 `.modal-body` 都不许滚。 */
    flex: 1;
    min-height: 0;
  }






</style>
