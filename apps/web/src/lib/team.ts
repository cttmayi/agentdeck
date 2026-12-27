import { api, readApi, type TeamParty } from './api.ts'

export type TeamProposalStatus = 'pending' | 'confirmed' | 'cancelled'
export type TeamStatus = 'active' | 'completed' | 'cancelled' | 'failed'
export type TeamChangeStatus = 'pending' | 'approved' | 'declined' | 'cancelled'
export type TeamTaskAccess = 'read-only' | 'write'
export type TeamWorkerPermissionMode = 'inherit' | 'auto' | 'bypass'
export type TeamWorktreePolicy = 'inherit' | 'explicit' | 'git-worktree'
export type TeamMemberStatus = 'provisioning' | 'idle' | 'running' | 'done' | 'error' | 'archived'
export type TeamMessageState =
  | 'held'
  | 'queued'
  | 'delivering'
  | 'accepted'
  | 'cancelled'
  | 'failed'
  | 'delivery_unknown'
export type TeamMessageKind = 'instruction' | 'report' | 'system'

export interface TeamProposalGroup {
  id: string
  name: string
  agentId: string
  memberCount: number
  concurrencyLimit: number
  access: TeamTaskAccess
  worktreePolicy: TeamWorktreePolicy
}

export interface TeamProposalTask {
  id: string
  targetGroupId: string
  title: string
  instruction: string
  access: TeamTaskAccess
  delivery: 'queue' | 'steer'
}

export interface TeamChangeGroupPatch {
  groupId: string
  capacity?: number
  concurrencyLimit?: number
  access?: TeamTaskAccess
  worktreePolicy?: TeamWorktreePolicy
}

export interface TeamChangeMember {
  agentId: string
  groupId: string
  count: number
  displayName?: string
  role?: string
  label?: string
}

export interface TeamChangeInstruction {
  recipient:
    | { kind: 'group'; groupId: string }
    | { kind: 'member'; memberId: string }
  body: string
  delivery: 'queue' | 'steer'
  replyToMessageId?: string
  correlationId?: string
  summary?: string
  attachmentRefs?: string[]
  taskAccess?: TeamTaskAccess
}

export interface TeamChange {
  id: string
  teamId: string
  status: TeamChangeStatus
  reason: string
  summary: string
  groups: TeamProposalGroup[]
  groupPatches: TeamChangeGroupPatch[]
  members: TeamChangeMember[]
  maxConcurrentMembers?: number
  workerPermissionMode?: TeamWorkerPermissionMode
  instruction: TeamChangeInstruction | null
  createdAt: number
  resolvedAt: number | null
}

export interface TeamProposal {
  id: string
  teamId: string
  leadConversationId: string
  leadAgentId: string
  title: string
  summary: string
  groups: TeamProposalGroup[]
  tasks: TeamProposalTask[]
  workerPermissionMode: TeamWorkerPermissionMode
  maxConcurrentMembers: number
  status: TeamProposalStatus
  createdAt: number
  confirmedAt: number | null
  cancelledAt: number | null
}

export interface TeamRecord {
  id: string
  title: string
  status: TeamStatus
  workerPermissionMode: TeamWorkerPermissionMode
  softLimit: number
  hardLimit: number
  createdAt: number
  endedAt: number | null
  endReason: string | null
}

export interface TeamGroup {
  id: string
  name: string
  agentId: string
  capacity: number
  concurrencyLimit: number
  access: TeamTaskAccess
  worktreePolicy: TeamWorktreePolicy
}

export interface TeamMember {
  id: string
  agentId: string
  groupId: string | null
  displayName: string
  role: string
  label: string
  status: TeamMemberStatus
  currentSegmentId: string | null
  queuePaused: boolean
}

export interface TeamMemberSegment {
  id: string
  memberId: string
  agentId: string
  conversationId: string
  workDir: string
  worktreeId: string | null
  status: 'provisioning' | 'ready' | 'retired' | 'failed'
  createdAt: number
  retiredAt: number | null
}

export interface TeamWorktree {
  id: string
  memberId: string
  repoRoot: string
  path: string
  branch: string
  dirty: boolean
  status?: 'ready' | 'removed' | 'failed'
}

export interface TeamMessage {
  id: string
  teamId: string
  sender: TeamParty
  recipient: TeamParty
  messageKind: TeamMessageKind
  outcome: 'progress' | 'done' | 'failed' | 'blocked' | null
  replyToMessageId: string | null
  body: string
  summary: string | null
  reportId: string | null
  requestedDelivery: 'queue' | 'steer'
  state: TeamMessageState
  queuePosition: number
  queueReason?: string | null
  acceptedRunId: string | null
  acceptedSegmentId: string | null
  acceptedRunOutcome?: 'completed' | 'failed' | 'cancelled'
  createdAt: number
  acceptedAt: number | null
  cancelledAt: number | null
  failedAt: number | null
}

export interface TeamReport {
  id: string
  memberId: string
  messageId: string
  body: string
  bodyFormat: 'text/markdown' | 'application/json'
  createdAt: number
}

export interface TeamState {
  id: string
  workspaceId: string
  revision: number
  proposal: TeamProposal
  team: TeamRecord | null
  groups: TeamGroup[]
  members: TeamMember[]
  segments: TeamMemberSegment[]
  worktrees: TeamWorktree[]
  messages: TeamMessage[]
  reports: TeamReport[]
  changes?: TeamChange[]
}

export interface TeamActionReceipt {
  teamId: string
  state: string
  messageId?: string
  runId?: string
  reportId?: string
  changeId?: string
  queuePosition?: number
  queueReason?: string | null
}

export interface TeamInstructionResult {
  state: TeamState
  receipt: TeamActionReceipt
}

export interface TeamWorktreeReadiness {
  ready: boolean
  reason: string | null
}

export interface TeamInstructionInput {
  recipient:
    | { kind: 'group'; groupId: string }
    | { kind: 'member'; memberId: string }
  body: string
  delivery?: 'queue' | 'steer'
  replyToMessageId?: string
  correlationId?: string
  summary?: string
  attachmentRefs?: string[]
  taskAccess?: TeamTaskAccess
}

export type TeamTaskStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  | 'blocked'
  | 'cancelled'
  | 'unknown'

export interface TeamGroupTask {
  message: TeamMessage
  status: TeamTaskStatus
  acceptedMember: TeamMember | null
  report: TeamMessage | null
}

export interface TeamGroupStats {
  members: TeamMember[]
  running: number
  idle: number
  waiting: number
  completed: number
  tasks: TeamGroupTask[]
}

export interface TeamMessageLookup {
  state: TeamState
  message: TeamMessage
  report: TeamReport | null
  acceptedMember: TeamMember | null
}

export interface TeamMemberLocation {
  segment: TeamMemberSegment | null
  worktree: TeamWorktree | null
}

export interface TeamPartyDescription {
  kind: TeamParty['kind']
  party: TeamParty
  member: TeamMember | null
  group: TeamGroup | null
  agentId: string | null
  name: string
}

export interface TeamMessageView {
  lookup: TeamMessageLookup
  body: string
  sender: TeamPartyDescription
  recipient: TeamPartyDescription
  acceptedGroup: TeamGroup | null
  reportMember: TeamMember | null
  task: TeamMessage | null
  taskStatus: TeamTaskStatus
}

export interface TeamTaskThreadEntry {
  message: TeamMessage
  view: TeamMessageView
}

export interface TeamTaskThreadView {
  id: string
  root: TeamMessage
  rootEntry: TeamTaskThreadEntry
  instructions: TeamTaskThreadEntry[]
  reports: TeamTaskThreadEntry[]
  entries: TeamTaskThreadEntry[]
  latestInstruction: TeamTaskThreadEntry
  latestReport: TeamTaskThreadEntry | null
  status: TeamTaskStatus
  group: TeamGroup | null
  member: TeamMember | null
  members: TeamMember[]
  eventAt: number
  eventKind: 'completed' | 'started' | 'created'
}

function latestFirst(states: readonly TeamState[]): TeamState[] {
  return [...states].sort(
    (left, right) =>
      right.proposal.createdAt - left.proposal.createdAt || right.revision - left.revision,
  )
}

/** 当前已经确认并正在进行的协作；待确认方案只留在对话中的提案卡里。 */
export function visibleTeamState(states: readonly TeamState[]): TeamState | null {
  return latestFirst(states).find((state) => state.team?.status === 'active') ?? null
}

/** 已确认并结束的最近一次协作；只用于对话流里的结束摘要，不默认占右侧。 */
export function latestEndedTeamState(states: readonly TeamState[]): TeamState | null {
  return (
    latestFirst(states).find(
      (state) => state.team !== null && state.team.status !== 'active',
    ) ?? null
  )
}

/** 时间线只挂尚待用户决定的方案；已确认或已取消的方案由团队面板保留历史。 */
export function pendingTeamState(states: readonly TeamState[]): TeamState | null {
  return (
    latestFirst(states).find(
      (state) => state.proposal.status === 'pending' && state.team === null,
    ) ?? null
  )
}

export function pendingTeamChanges(state: TeamState): TeamChange[] {
  return (state.changes ?? []).filter((change) => change.status === 'pending')
}

export function pendingTeamChange(state: TeamState): TeamChange | null {
  return pendingTeamChanges(state)[0] ?? null
}

export function teamStateNeedsPolling(state: TeamState): boolean {
  return state.proposal.status === 'pending' || state.team?.status === 'active'
}

export function teamNeedsPolling(states: readonly TeamState[]): boolean {
  return states.some(teamStateNeedsPolling)
}

export function teamProposalDecisionSignature(state: TeamState): string {
  return JSON.stringify({
    title: state.proposal.title,
    summary: state.proposal.summary,
    workerPermissionMode: state.proposal.workerPermissionMode,
    maxConcurrentMembers: state.proposal.maxConcurrentMembers,
    groups: state.proposal.groups.map((group) => ({
      id: group.id,
      name: group.name,
      agentId: group.agentId,
      memberCount: group.memberCount,
      concurrencyLimit: group.concurrencyLimit,
      access: group.access,
      worktreePolicy: group.worktreePolicy,
    })),
    tasks: state.proposal.tasks.map((task) => ({
      id: task.id,
      targetGroupId: task.targetGroupId,
      title: task.title,
      instruction: task.instruction,
      access: task.access,
      delivery: task.delivery,
    })),
  })
}

/** 活动协作长时间停在“准备中”时，给用户一个重新交给助手检查的入口。 */
export function teamNeedsWorkspaceRecovery(
  state: TeamState,
  now: number,
  staleAfterMs = 15_000,
): boolean {
  if (state.team?.status !== 'active' || now - state.team.createdAt < staleAfterMs) return false
  return state.members.some((member) => {
    if (member.status !== 'provisioning') return false
    const segment = state.segments.find((candidate) => candidate.id === member.currentSegmentId)
    return segment?.status !== 'ready'
  })
}

export interface TeamReplyTurnSnapshot {
  runId: string | null
  origin?: { kind: string; messageId?: string }
}

/**
 * 当前活动团队最近一次交给负责人的消息，是否已经接到聊天时间线上的对应轮次。
 *
 * 后端写入团队领取记录和聊天轮次绑定不是同一个存储对象；轮询可能恰好落在两步之间，
 * 这时团队 revision 不再变化，但时间线仍是旧的 `runId: null`。页面需要再取一次对话，
 * 否则负责人 Run 虽然已经跑完，用户仍只会看到 Worker 的汇报卡。
 */
export function teamLeadReplyNeedsBinding(
  states: readonly TeamState[],
  turns: readonly TeamReplyTurnSnapshot[],
): boolean {
  let latest: TeamMessage | null = null
  for (const state of states) {
    if (state.team?.status !== 'active') continue
    for (const message of state.messages) {
      if (
        message.recipient.kind !== 'lead' ||
        message.state !== 'accepted' ||
        message.acceptedRunId === null
      ) {
        continue
      }
      if (
        latest === null ||
        (message.acceptedAt ?? message.createdAt) > (latest.acceptedAt ?? latest.createdAt) ||
        ((message.acceptedAt ?? message.createdAt) === (latest.acceptedAt ?? latest.createdAt) &&
          message.id > latest.id)
      ) {
        latest = message
      }
    }
  }
  if (latest === null || latest.acceptedRunId === null) return false
  return !turns.some(
    (turn) =>
      turn.origin?.kind === 'team' &&
      turn.origin.messageId === latest.id &&
      turn.runId === latest.acceptedRunId,
  )
}

export function teamRunningCount(state: TeamState): number {
  return state.members.filter((member) => member.status === 'running').length
}

export function teamQueueCount(state: TeamState): number {
  return state.messages.filter(
    (message) =>
      message.state === 'held' ||
      message.state === 'queued' ||
      message.state === 'delivering' ||
      message.state === 'delivery_unknown',
  ).length
}

function acceptedMemberForTask(
  state: TeamState,
  message: TeamMessage,
  report: TeamMessage | null,
): TeamMember | null {
  const segment =
    message.acceptedSegmentId === null
      ? null
      : state.segments.find((candidate) => candidate.id === message.acceptedSegmentId) ?? null
  const segmentMember =
    segment === null
      ? null
      : state.members.find((candidate) => candidate.id === segment.memberId) ?? null
  if (segmentMember !== null) return segmentMember
  if (report?.sender.kind === 'member') {
    const reportMemberId = report.sender.memberId
    return state.members.find((candidate) => candidate.id === reportMemberId) ?? null
  }
  return null
}

function terminalReportForTask(state: TeamState, message: TeamMessage): TeamMessage | null {
  return (
    state.messages
      .filter(
        (candidate) =>
          candidate.messageKind === 'report' &&
          candidate.replyToMessageId === message.id &&
          candidate.outcome !== null &&
          candidate.outcome !== 'progress',
      )
      .sort(
        (left, right) =>
          right.createdAt - left.createdAt || right.id.localeCompare(left.id),
      )[0] ?? null
  )
}

function teamTaskStatus(
  state: TeamState,
  message: TeamMessage,
  report: TeamMessage | null,
  acceptedMember: TeamMember | null,
): TeamTaskStatus {
  if (message.state === 'held' || message.state === 'queued' || message.state === 'delivering') {
    return 'pending'
  }
  if (message.state === 'cancelled') return 'cancelled'
  if (message.state === 'failed') return 'failed'
  if (report?.outcome === 'done') return 'done'
  if (report?.outcome === 'failed') return 'failed'
  if (report?.outcome === 'blocked') return 'blocked'
  if (message.state === 'accepted') {
    if (message.acceptedRunOutcome === 'failed') return 'failed'
    if (message.acceptedRunOutcome === 'cancelled') return 'cancelled'
    if (message.acceptedRunOutcome === 'completed') return 'unknown'
    return acceptedMember?.status === 'running' ? 'running' : 'unknown'
  }
  return 'unknown'
}

function instructionGroupId(state: TeamState, message: TeamMessage): string | null {
  if (message.recipient.kind === 'group') return message.recipient.groupId
  if (message.recipient.kind === 'member') {
    const recipientMemberId = message.recipient.memberId
    const recipient = state.members.find((member) => member.id === recipientMemberId)
    if (recipient && recipient.groupId !== null) return recipient.groupId
  }
  const segment =
    message.acceptedSegmentId === null
      ? null
      : state.segments.find((candidate) => candidate.id === message.acceptedSegmentId) ?? null
  return state.members.find((member) => member.id === segment?.memberId)?.groupId ?? null
}

function groupTaskRank(status: TeamTaskStatus): number {
  if (status === 'pending') return 0
  if (status === 'running' || status === 'unknown') return 1
  if (status === 'failed' || status === 'blocked') return 2
  if (status === 'done') return 3
  return 4
}

export function teamGroupTasks(state: TeamState, groupId: string): TeamGroupTask[] {
  return state.messages
    .filter(
      (message) =>
        message.messageKind === 'instruction' && instructionGroupId(state, message) === groupId,
    )
    .map((message) => {
      const report = terminalReportForTask(state, message)
      const acceptedMember = acceptedMemberForTask(state, message, report)
      return {
        message,
        status: teamTaskStatus(state, message, report, acceptedMember),
        acceptedMember,
        report,
      }
    })
    .sort((left, right) => {
      const rank = groupTaskRank(left.status) - groupTaskRank(right.status)
      if (rank !== 0) return rank
      return (
        left.message.queuePosition - right.message.queuePosition ||
        right.message.createdAt - left.message.createdAt ||
        right.message.id.localeCompare(left.message.id)
      )
    })
}

export function teamPendingTaskCount(state: TeamState): number {
  return state.messages.filter(
    (message) =>
      message.messageKind === 'instruction' &&
      (message.state === 'held' || message.state === 'queued' || message.state === 'delivering'),
  ).length
}

export function teamCompletedTaskCount(state: TeamState): number {
  return state.messages.filter(
    (message) =>
      message.messageKind === 'instruction' &&
      terminalReportForTask(state, message)?.outcome === 'done',
  ).length
}

export function teamGroupStats(state: TeamState, groupId: string): TeamGroupStats {
  const members = state.members.filter((member) => member.groupId === groupId)
  const tasks = teamGroupTasks(state, groupId)
  return {
    members,
    running: members.filter((member) => member.status === 'running').length,
    idle: members.filter((member) => member.status === 'idle' || member.status === 'done').length,
    waiting: tasks.filter((task) => task.status === 'pending').length,
    completed: tasks.filter((task) => task.status === 'done').length,
    tasks,
  }
}

export function teamMemberQueueCount(state: TeamState, memberId: string): number {
  return state.messages.filter(
    (message) =>
      (message.state === 'held' || message.state === 'queued' || message.state === 'delivering') &&
      message.recipient.kind === 'member' &&
      message.recipient.memberId === memberId,
  ).length
}

export function teamMemberLocation(state: TeamState, member: TeamMember): TeamMemberLocation {
  const segment =
    state.segments.find((candidate) => candidate.id === member.currentSegmentId) ??
    [...state.segments]
      .filter((candidate) => candidate.memberId === member.id)
      .sort((left, right) => right.createdAt - left.createdAt)[0] ??
    null
  const worktree =
    segment?.worktreeId === null || segment === null
      ? null
      : state.worktrees.find((candidate) => candidate.id === segment.worktreeId) ?? null
  return { segment, worktree }
}

export function teamMessageLookup(
  states: readonly TeamState[],
  messageId: string,
): TeamMessageLookup | null {
  for (const state of latestFirst(states)) {
    const message = state.messages.find((candidate) => candidate.id === messageId)
    if (!message) continue
    const report =
      message.reportId === null
        ? null
        : state.reports.find((candidate) => candidate.id === message.reportId) ?? null
    const acceptedMember =
      message.acceptedSegmentId === null
        ? null
        : state.members.find(
            (member) =>
              state.segments.find((segment) => segment.id === message.acceptedSegmentId)?.memberId ===
              member.id,
          ) ?? null
    return { state, message, report, acceptedMember }
  }
  return null
}

export function teamPartyKind(party: TeamParty): TeamParty['kind'] {
  return party.kind
}

export function describeTeamParty(state: TeamState, party: TeamParty): TeamPartyDescription {
  if (party.kind === 'lead') {
    return {
      kind: party.kind,
      party,
      member: null,
      group: null,
      agentId: state.proposal.leadAgentId,
      name: '',
    }
  }
  if (party.kind === 'member') {
    const member = state.members.find((candidate) => candidate.id === party.memberId) ?? null
    const group =
      member?.groupId === null || member?.groupId === undefined
        ? null
        : state.groups.find((candidate) => candidate.id === member.groupId) ?? null
    return {
      kind: party.kind,
      party,
      member,
      group,
      agentId: member?.agentId ?? null,
      name: member?.displayName ?? party.memberId,
    }
  }
  if (party.kind === 'group') {
    const group = state.groups.find((candidate) => candidate.id === party.groupId) ?? null
    return {
      kind: party.kind,
      party,
      member: null,
      group,
      agentId: group?.agentId ?? null,
      name: group?.name ?? party.groupId,
    }
  }
  return {
    kind: party.kind,
    party,
    member: null,
    group: null,
    agentId: null,
    name: party.component,
  }
}

export function teamMemberName(state: TeamState, memberId: string): string {
  return state.members.find((member) => member.id === memberId)?.displayName ?? memberId
}

export function teamGroupName(state: TeamState, groupId: string): string {
  return state.groups.find((group) => group.id === groupId)?.name ?? groupId
}

export function teamMessageView(
  states: readonly TeamState[],
  messageId: string,
): TeamMessageView | null {
  const lookup = teamMessageLookup(states, messageId)
  if (lookup === null) return null
  const { state, message, report, acceptedMember } = lookup
  const task =
    message.replyToMessageId === null
      ? null
      : state.messages.find((candidate) => candidate.id === message.replyToMessageId) ?? null
  const linkedReport =
    message.messageKind === 'instruction'
      ? terminalReportForTask(state, message)
      : message.messageKind === 'report'
        ? message
        : null
  const resolvedMember =
    message.messageKind === 'instruction'
      ? acceptedMemberForTask(state, message, linkedReport)
      : task !== null && message.messageKind === 'report'
        ? acceptedMemberForTask(state, task, message)
        : acceptedMember
  const resolvedTaskStatus = (() => {
    if (message.messageKind === 'instruction') {
      return teamTaskStatus(state, message, linkedReport, resolvedMember)
    }
    if (task !== null && message.messageKind === 'report') {
      return teamTaskStatus(state, task, message, resolvedMember)
    }
    return teamTaskStatus(state, message, linkedReport, resolvedMember)
  })()
  const acceptedGroup =
    resolvedMember?.groupId === null || resolvedMember?.groupId === undefined
      ? null
      : state.groups.find((group) => group.id === resolvedMember.groupId) ?? null
  const linkedReportMemberId =
    message.messageKind === 'instruction' && linkedReport?.sender.kind === 'member'
      ? linkedReport.sender.memberId
      : null
  const reportMember =
    linkedReportMemberId !== null
      ? state.members.find((member) => member.id === linkedReportMemberId) ?? resolvedMember
      : report === null
      ? null
      : state.members.find((member) => member.id === report.memberId) ?? resolvedMember
  return {
    lookup: { ...lookup, acceptedMember: resolvedMember },
    body: report?.body ?? message.body,
    sender: describeTeamParty(state, message.sender),
    recipient: describeTeamParty(state, message.recipient),
    acceptedGroup,
    reportMember,
    task,
    taskStatus: resolvedTaskStatus,
  }
}

function messageTimestamp(message: TeamMessage): number {
  return message.createdAt
}

function compareTaskMessages(left: TeamMessage, right: TeamMessage): number {
  return messageTimestamp(left) - messageTimestamp(right) || left.id.localeCompare(right.id)
}

export function teamTaskRootId(state: TeamState, messageId: string): string | null {
  const byId = new Map(state.messages.map((message) => [message.id, message]))
  let current = byId.get(messageId) ?? null
  let rootId = current?.messageKind === 'instruction' ? current.id : null
  const visited = new Set<string>()
  while (current !== null && current.replyToMessageId !== null && !visited.has(current.id)) {
    visited.add(current.id)
    current = byId.get(current.replyToMessageId) ?? null
    if (current?.messageKind === 'instruction') rootId = current.id
  }
  return rootId
}

export function teamTaskThread(state: TeamState, rootMessageId: string): TeamTaskThreadView | null {
  const root = state.messages.find((message) => message.id === rootMessageId)
  if (root?.messageKind !== 'instruction') return null
  const entries = state.messages
    .filter((message) => teamTaskRootId(state, message.id) === rootMessageId)
    .sort(compareTaskMessages)
    .flatMap((message) => {
      const view = teamMessageView([state], message.id)
      return view === null ? [] : [{ message, view }]
    })
  const instructions = entries.filter((entry) => entry.message.messageKind === 'instruction')
  if (instructions.length === 0) return null
  const reports = entries.filter((entry) => entry.message.messageKind === 'report')
  const latestInstruction = instructions[instructions.length - 1]!
  const terminalReports = reports.filter(
    (entry) => entry.message.outcome !== null && entry.message.outcome !== 'progress',
  )
  const latestReport = terminalReports[terminalReports.length - 1] ?? reports[reports.length - 1] ?? null
  const members: TeamMember[] = []
  const seenMembers = new Set<string>()
  for (const entry of entries) {
    const sender = entry.message.sender
    const candidates = [
      entry.view.reportMember,
      entry.view.lookup.acceptedMember,
      sender.kind === 'member'
        ? state.members.find((member) => member.id === sender.memberId) ?? null
        : null,
    ]
    for (const member of candidates) {
      if (member === null || seenMembers.has(member.id)) continue
      seenMembers.add(member.id)
      members.push(member)
    }
  }
  const targetGroupId = instructionGroupId(state, latestInstruction.message)
  const memberGroupId = latestInstruction.view.acceptedGroup?.id ??
    latestInstruction.view.reportMember?.groupId ??
    null
  const groupId = targetGroupId ?? memberGroupId
  const group = groupId === null ? null : state.groups.find((candidate) => candidate.id === groupId) ?? null
  const member = latestInstruction.view.reportMember ?? latestInstruction.view.lookup.acceptedMember ?? null
  const status = latestInstruction.view.taskStatus
  const terminalReport = terminalReports[terminalReports.length - 1] ?? null
  const eventKind: TeamTaskThreadView['eventKind'] =
    status === 'done' || status === 'failed' || status === 'blocked'
      ? 'completed'
      : status === 'running'
        ? 'started'
        : 'created'
  const eventAt = eventKind === 'completed'
    ? terminalReport?.message.createdAt ??
      latestInstruction.message.failedAt ??
      latestInstruction.message.cancelledAt ??
      latestInstruction.message.createdAt
    : eventKind === 'started'
      ? latestInstruction.message.acceptedAt ?? latestInstruction.message.createdAt
      : latestInstruction.message.createdAt
  return {
    id: rootMessageId,
    root,
    rootEntry: instructions[0]!,
    instructions,
    reports,
    entries,
    latestInstruction,
    latestReport,
    status,
    group,
    member,
    members,
    eventAt,
    eventKind,
  }
}

export async function fetchConversationTeams(conversationId: string): Promise<TeamState[]> {
  const response = await readApi<{ states?: TeamState[] }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/teams`,
  )
  return response.states ?? []
}

export async function fetchTeam(teamId: string): Promise<TeamState> {
  return (await readApi<{ state: TeamState }>(`/api/teams/${encodeURIComponent(teamId)}`)).state
}

export async function fetchTeamWorktreeReadiness(
  teamId: string,
): Promise<TeamWorktreeReadiness> {
  return await readApi<TeamWorktreeReadiness>(
    `/api/teams/${encodeURIComponent(teamId)}/proposal/worktree-readiness`,
  )
}

export async function confirmTeam(teamId: string): Promise<TeamState> {
  return (
    await api<{ state: TeamState }>(`/api/teams/${encodeURIComponent(teamId)}/confirm`, {
      method: 'POST',
    })
  ).state
}

export async function makeTeamProposalReadOnly(teamId: string): Promise<TeamState> {
  return (
    await api<{ state: TeamState }>(
      `/api/teams/${encodeURIComponent(teamId)}/proposal/read-only`,
      { method: 'POST' },
    )
  ).state
}

export async function cancelTeam(teamId: string): Promise<TeamState> {
  return (
    await api<{ state: TeamState }>(`/api/teams/${encodeURIComponent(teamId)}/cancel`, {
      method: 'POST',
    })
  ).state
}

export async function confirmTeamMessageUndelivered(
  teamId: string,
  messageId: string,
): Promise<TeamState> {
  return (
    await api<{ state: TeamState }>(
      `/api/teams/${encodeURIComponent(teamId)}/messages/${encodeURIComponent(messageId)}/confirm-undelivered`,
      { method: 'POST' },
    )
  ).state
}

export async function approveTeamChange(teamId: string, changeId: string): Promise<TeamState> {
  return (
    await api<{ state: TeamState }>(
      `/api/teams/${encodeURIComponent(teamId)}/changes/${encodeURIComponent(changeId)}/approve`,
      { method: 'POST' },
    )
  ).state
}

export async function declineTeamChange(teamId: string, changeId: string): Promise<TeamState> {
  return (
    await api<{ state: TeamState }>(
      `/api/teams/${encodeURIComponent(teamId)}/changes/${encodeURIComponent(changeId)}/decline`,
      { method: 'POST' },
    )
  ).state
}

export async function endTeam(teamId: string, reason?: string): Promise<TeamState> {
  return (
    await api<{ state: TeamState }>(`/api/teams/${encodeURIComponent(teamId)}/end`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    })
  ).state
}

export async function sendTeamInstruction(
  teamId: string,
  input: TeamInstructionInput,
): Promise<TeamInstructionResult> {
  return api<TeamInstructionResult>(
    `/api/teams/${encodeURIComponent(teamId)}/instructions`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
}

export async function fetchTeamReport(teamId: string, reportId: string): Promise<TeamReport> {
  return (
    await readApi<{ report: TeamReport }>(
      `/api/teams/${encodeURIComponent(teamId)}/reports/${encodeURIComponent(reportId)}`,
    )
  ).report
}
