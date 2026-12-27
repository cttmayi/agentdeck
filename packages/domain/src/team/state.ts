import { createHash } from 'node:crypto'
import type {
  AgentId,
  ConversationId,
  RunId,
  Team,
  TeamChange,
  TeamChangeGroupPatch,
  TeamChangeInstruction,
  TeamChangeMember,
  TeamExecutionProfileRevision,
  TeamGroup,
  TeamGroupId,
  TeamMember,
  TeamMemberId,
  TeamMemberSegment,
  TeamMessage,
  TeamMessageDelivery,
  TeamMessageId,
  TeamMessageOutcome,
  TeamParty,
  TeamProposal,
  TeamProposalGroup,
  TeamProposalTask,
  TeamReport,
  TeamReportBodyFormat,
  TeamReportId,
  TeamState,
  TeamStatus,
  TeamTaskAccess,
  TeamWorktree,
} from '@agentdeck/protocol'
import {
  TeamChange as TeamChangeSchema,
  TeamProposal as TeamProposalSchema,
} from '@agentdeck/protocol'
import { IllegalTransitionError, TeamRuleError } from '../errors.ts'

const DEFAULT_IDLE_RELEASE_MS = 30 * 60 * 1000
export const TEAM_MEMBER_HARD_LIMIT = 64
const TEAM_RUNTIME_KEYS = new Set(['claude'])

export function isTeamRuntimeSupported(runtimeKey: string): boolean {
  return TEAM_RUNTIME_KEYS.has(runtimeKey)
}

export interface TeamAgentProfileInput {
  id: AgentId
  name: string
  runtimeKey: string
  model: string | null
  provider?: string | null
  effort?: string | null
  fast?: boolean | 'ultrafast'
  workDir: string | null
  teamMemberEnabled?: boolean
}

export interface ConfirmTeamProposalInput {
  now: number
  agents: Readonly<Record<string, TeamAgentProfileInput>>
  idleReleaseMs?: number
}

export interface UpdateTeamProposalInput {
  title?: string
  summary?: string
  groups?: readonly TeamProposalGroup[]
  tasks?: readonly TeamProposalTask[]
  workerPermissionMode?: TeamProposal['workerPermissionMode']
  maxConcurrentMembers?: number
  now: number
}

export interface AddTeamMemberInput {
  memberId?: TeamMemberId
  agent: TeamAgentProfileInput
  groupId: TeamGroupId
  displayName?: string
  role?: string
  label?: string
  now: number
}

export interface RequestTeamChangeInput {
  id: TeamChange['id']
  reason: string
  summary: string
  groups?: readonly TeamProposalGroup[]
  groupPatches?: readonly TeamChangeGroupPatch[]
  members?: readonly TeamChangeMember[]
  maxConcurrentMembers?: number
  workerPermissionMode?: TeamChange['workerPermissionMode']
  instruction?: TeamChangeInstruction | null
  now: number
}

export interface ResolveTeamChangeInput {
  changeId: TeamChange['id']
  now: number
}

export interface ApproveTeamChangeInput extends ResolveTeamChangeInput {
  agents: Readonly<Record<string, TeamAgentProfileInput>>
}

export interface ActivateTeamMemberInput {
  memberId: TeamMemberId
  conversationId: ConversationId
  workDir: string
  worktreeId: string | null
  now: number
}

export interface EnqueueTeamInstructionInput {
  id: TeamMessageId
  clientMessageId: string
  sender: TeamParty
  recipient: TeamParty
  body: string
  delivery: TeamMessageDelivery
  replyToMessageId?: TeamMessageId | null
  correlationId?: string | null
  summary?: string | null
  attachmentRefs?: readonly string[]
  taskAccess?: TeamTaskAccess
  now: number
}

export interface ClaimTeamMessageInput {
  messageId: TeamMessageId
  runId: RunId
  now: number
}

export type ClaimTeamMessageOutcome =
  | {
      kind: 'claimed'
      state: TeamState
      messageId: TeamMessageId
      memberId: TeamMemberId
      segmentId: TeamMemberSegment['id']
      groupId: TeamGroupId | null
      runId: RunId
    }
  | {
      kind: 'waiting'
      state: TeamState
      messageId: TeamMessageId
      reason: string
      changed: boolean
    }

export interface AppendTeamReportInput {
  reportId: TeamReportId
  messageId: TeamMessageId
  clientMessageId: string
  runId: RunId
  segmentId: TeamMemberSegment['id']
  memberId: TeamMemberId
  replyToMessageId: TeamMessageId
  body: string
  bodyFormat?: TeamReportBodyFormat
  summary?: string | null
  outcome: TeamMessageOutcome
  attachmentRefs?: readonly string[]
  now: number
}

export function createPendingTeamState(proposalInput: TeamProposal): TeamState {
  const proposal = checkedProposal(proposalInput)
  if (proposal.status !== 'pending') {
    throw new TeamRuleError('proposal-must-start-pending', '新协作方案必须从待确认状态开始')
  }
  return {
    id: proposal.teamId,
    workspaceId: proposal.workspaceId,
    revision: 1,
    proposal,
    team: null,
    groups: [],
    members: [],
    profiles: [],
    segments: [],
    worktrees: [],
    messages: [],
    reports: [],
    changes: [],
  }
}

export function updateTeamProposal(
  state: TeamState,
  input: UpdateTeamProposalInput,
): TeamState {
  if (state.proposal.status !== 'pending' || state.team !== null) {
    throw new IllegalTransitionError('team proposal', state.proposal.status, 'updated')
  }
  const proposal = checkedProposal({
    ...state.proposal,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.summary === undefined ? {} : { summary: input.summary }),
    ...(input.groups === undefined ? {} : { groups: [...input.groups] }),
    ...(input.tasks === undefined ? {} : { tasks: [...input.tasks] }),
    ...(input.workerPermissionMode === undefined
      ? {}
      : { workerPermissionMode: input.workerPermissionMode }),
    ...(input.maxConcurrentMembers === undefined
      ? {}
      : { maxConcurrentMembers: input.maxConcurrentMembers }),
    status: 'pending',
    confirmedAt: null,
    cancelledAt: null,
    createdAt: state.proposal.createdAt,
  })
  return {
    ...state,
    revision: state.revision + 1,
    proposal,
  }
}

export function cancelTeamProposal(state: TeamState, now: number): TeamState {
  if (state.proposal.status !== 'pending' || state.team !== null) {
    throw new IllegalTransitionError('team proposal', state.proposal.status, 'cancelled')
  }
  return {
    ...state,
    revision: state.revision + 1,
    proposal: {
      ...state.proposal,
      status: 'cancelled',
      cancelledAt: now,
    },
  }
}

export function confirmTeamProposal(
  state: TeamState,
  input: ConfirmTeamProposalInput,
): TeamState {
  if (state.proposal.status !== 'pending' || state.team !== null) {
    throw new IllegalTransitionError('team proposal', state.proposal.status, 'confirmed')
  }

  const proposal = checkedProposal(state.proposal)
  const groups: TeamGroup[] = []
  const members: TeamMember[] = []
  const profiles: TeamExecutionProfileRevision[] = []
  let memberOrdinal = 0

  proposal.groups.forEach((planned, groupOrdinal) => {
    const agent = input.agents[planned.agentId]
    if (!agent) {
      throw new TeamRuleError(
        'unknown-agent',
        `协作方案引用了不存在的智能体：${planned.agentId}`,
        { agentId: planned.agentId },
      )
    }
    if (agent.teamMemberEnabled === false) {
      throw new TeamRuleError(
        'agent-cannot-be-member',
        `智能体「${agent.name}」没有开启“可作为成员参与协作”`,
        { agentId: planned.agentId },
      )
    }
    if (!TEAM_RUNTIME_KEYS.has(agent.runtimeKey)) {
      throw new TeamRuleError(
        'team-runtime-unsupported',
        `智能体「${agent.name}」使用的 runtime「${agent.runtimeKey}」暂不支持协作成员；一期只支持 Claude MCP`,
        { agentId: planned.agentId, runtimeKey: agent.runtimeKey },
      )
    }

    const group: TeamGroup = {
      id: planned.id,
      teamId: state.id,
      name: planned.name,
      agentId: planned.agentId,
      capacity: planned.memberCount,
      concurrencyLimit: planned.concurrencyLimit,
      access: planned.access,
      worktreePolicy: planned.worktreePolicy,
      createdAt: input.now,
    }
    groups.push(group)

    const profileId = `profile-${state.id}-${groupOrdinal + 1}` as TeamExecutionProfileRevision['id']
    profiles.push({
      id: profileId,
      teamId: state.id,
      agentId: planned.agentId,
      source: 'agent',
      runtimeKey: agent.runtimeKey,
      model: agent.model,
      provider: agent.provider ?? null,
      effort: agent.effort ?? null,
      fast: agent.fast ?? false,
      permissionMode: proposal.workerPermissionMode,
      worktreePolicy: planned.worktreePolicy,
      workDir: agent.workDir,
      createdAt: input.now,
    })

    for (let slot = 0; slot < planned.memberCount; slot += 1) {
      memberOrdinal += 1
      members.push({
        id: teamMemberId(state.id, memberOrdinal),
        teamId: state.id,
        agentId: planned.agentId,
        groupId: group.id,
        displayName: `${agent.name} ${slot + 1}`.slice(0, 64),
        role: group.name.slice(0, 32),
        label: `g${groupOrdinal + 1}m${slot + 1}`,
        status: 'provisioning',
        currentSegmentId: null,
        focused: false,
        queuePaused: false,
        idleSince: null,
        archivedAt: null,
        createdAt: input.now,
        updatedAt: input.now,
      })
    }
  })

  const team: Team = {
    id: state.id,
    workspaceId: state.workspaceId,
    leadConversationId: state.proposal.leadConversationId,
    title: proposal.title,
    status: 'active',
    workerPermissionMode: proposal.workerPermissionMode,
    softLimit: proposal.maxConcurrentMembers,
    hardLimit: proposal.maxConcurrentMembers,
    idleReleaseMs: input.idleReleaseMs ?? DEFAULT_IDLE_RELEASE_MS,
    createdAt: input.now,
    endedAt: null,
    endReason: null,
  }

  return {
    ...state,
    revision: state.revision + 1,
    proposal: {
      ...proposal,
      status: 'confirmed',
      confirmedAt: input.now,
    },
    team,
    groups,
    members,
    profiles,
  }
}

export function teamMemberId(teamId: TeamState['id'], ordinal: number): TeamMemberId {
  return `member-${teamId}-${ordinal}` as TeamMemberId
}

export function addTeamMember(state: TeamState, input: AddTeamMemberInput): TeamState {
  assertTeamActive(state)
  const group = state.groups.find((candidate) => candidate.id === input.groupId)
  if (!group) {
    throw new TeamRuleError('unknown-group', '要加入的工作组不存在', { groupId: input.groupId })
  }
  if (input.agent.id !== group.agentId) {
    throw new TeamRuleError(
      'group-agent-mismatch',
      `成员只能使用工作组「${group.name}」的同一个基础智能体`,
      { groupId: group.id, expectedAgentId: group.agentId, actualAgentId: input.agent.id },
    )
  }
  if (input.agent.teamMemberEnabled === false) {
    throw new TeamRuleError(
      'agent-cannot-be-member',
      `智能体「${input.agent.name}」没有开启“可作为成员参与协作”`,
      { agentId: input.agent.id },
    )
  }
  if (!TEAM_RUNTIME_KEYS.has(input.agent.runtimeKey)) {
    throw new TeamRuleError(
      'team-runtime-unsupported',
      `智能体「${input.agent.name}」使用的 runtime「${input.agent.runtimeKey}」暂不支持协作成员；一期只支持 Claude MCP`,
      { agentId: input.agent.id, runtimeKey: input.agent.runtimeKey },
    )
  }
  const activeMembers = state.members.filter((member) => member.status !== 'archived')
  if (activeMembers.length >= TEAM_MEMBER_HARD_LIMIT) {
    throw new TeamRuleError(
      'team-member-limit',
      `团队最多容纳 ${TEAM_MEMBER_HARD_LIMIT} 名未归档成员`,
    )
  }
  const groupMembers = activeMembers.filter((member) => member.groupId === group.id)
  if (groupMembers.length >= group.capacity) {
    throw new TeamRuleError(
      'group-capacity-full',
      `工作组「${group.name}」已满（${group.capacity} 人）`,
      { groupId: group.id, capacity: group.capacity },
    )
  }

  let ordinal = state.members.length + 1
  const usedIds = new Set(state.members.map((member) => member.id as string))
  let id = input.memberId ?? teamMemberId(state.id, ordinal)
  while (!input.memberId && usedIds.has(id as string)) {
    ordinal += 1
    id = teamMemberId(state.id, ordinal)
  }
  if (usedIds.has(id as string)) {
    throw new TeamRuleError('member-id-conflict', '成员编号已经存在', { memberId: id })
  }

  const label = input.label?.trim() || `m${ordinal}`
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(label)) {
    throw new TeamRuleError('invalid-member-label', '成员标签只能包含字母、数字、连字符和下划线')
  }
  if (
    state.members.some(
      (member) => member.status !== 'archived' && member.label.toLowerCase() === label.toLowerCase(),
    )
  ) {
    throw new TeamRuleError('member-label-conflict', `成员标签「${label}」已被占用`, { label })
  }

  const profile = state.profiles.find(
    (candidate) => candidate.agentId === input.agent.id && candidate.worktreePolicy === group.worktreePolicy,
  )
  const profiles = profile
    ? state.profiles
    : [
        ...state.profiles,
        {
          id: `profile-${state.id}-${state.profiles.length + 1}` as TeamExecutionProfileRevision['id'],
          teamId: state.id,
          agentId: input.agent.id,
          source: 'agent' as const,
          runtimeKey: input.agent.runtimeKey,
          model: input.agent.model,
          provider: input.agent.provider ?? null,
          effort: input.agent.effort ?? null,
          fast: input.agent.fast ?? false,
          permissionMode: state.team.workerPermissionMode,
          worktreePolicy: group.worktreePolicy,
          workDir: input.agent.workDir,
          createdAt: input.now,
        },
      ]

  return {
    ...state,
    revision: state.revision + 1,
    profiles,
    members: [
      ...state.members,
      {
        id,
        teamId: state.id,
        agentId: input.agent.id,
        groupId: group.id,
        displayName: (input.displayName?.trim() || input.agent.name).slice(0, 64),
        role: (input.role?.trim() || group.name).slice(0, 32),
        label,
        status: 'provisioning',
        currentSegmentId: null,
        focused: false,
        queuePaused: false,
        idleSince: null,
        archivedAt: null,
        createdAt: input.now,
        updatedAt: input.now,
      },
    ],
  }
}

export function requestTeamChange(state: TeamState, input: RequestTeamChangeInput): TeamState {
  assertTeamActive(state)
  const changes = state.changes ?? []
  const duplicate = changes.find((change) => change.id === input.id)
  if (duplicate) return state
  if (changes.some((change) => change.status === 'pending')) {
    throw new TeamRuleError(
      'team-change-pending',
      '当前协作已有一项范围变更等待确认，请先确认或拒绝它',
    )
  }

  const activeMembers = state.members.filter((member) => member.status !== 'archived')
  const activeByGroup = new Map<TeamGroupId, number>()
  for (const member of activeMembers) {
    if (member.groupId === null) continue
    activeByGroup.set(member.groupId, (activeByGroup.get(member.groupId) ?? 0) + 1)
  }

  const requestedGroups = [...(input.groups ?? [])]
  const requestedGroupIds = new Set<string>()
  for (const group of requestedGroups) {
    if (state.groups.some((candidate) => candidate.id === group.id) || requestedGroupIds.has(group.id)) {
      throw new TeamRuleError('team-change-group-conflict', `新增工作组编号冲突：${group.id}`, {
        groupId: group.id,
      })
    }
    requestedGroupIds.add(group.id)
  }

  const requestedPatches = new Map<TeamGroupId, TeamChangeGroupPatch>()
  for (const patch of input.groupPatches ?? []) {
    if (!state.groups.some((group) => group.id === patch.groupId)) {
      throw new TeamRuleError('unknown-group', '要调整的工作组不存在', { groupId: patch.groupId })
    }
    if (requestedPatches.has(patch.groupId)) {
      throw new TeamRuleError('team-change-group-duplicate', '同一个工作组只能出现一条调整')
    }
    requestedPatches.set(patch.groupId, patch)
  }

  const requestedMembers = [...(input.members ?? [])]
  const additionByGroup = new Map<TeamGroupId, number>()
  for (const addition of requestedMembers) {
    const group = state.groups.find((candidate) => candidate.id === addition.groupId)
    if (!group) {
      throw new TeamRuleError('unknown-group', '要加入成员的工作组不存在', { groupId: addition.groupId })
    }
    if (addition.agentId !== group.agentId) {
      throw new TeamRuleError(
        'group-agent-mismatch',
        `成员只能使用工作组「${group.name}」的同一个基础智能体`,
        { groupId: group.id, expectedAgentId: group.agentId, actualAgentId: addition.agentId },
      )
    }
    additionByGroup.set(
      addition.groupId,
      (additionByGroup.get(addition.groupId) ?? 0) + addition.count,
    )
  }

  const normalizedPatches: TeamChangeGroupPatch[] = []
  const finalGroups: TeamGroup[] = state.groups.map((group) => {
    const patch = requestedPatches.get(group.id)
    const currentActive = activeByGroup.get(group.id) ?? 0
    if (patch?.capacity !== undefined && patch.capacity < currentActive) {
      throw new TeamRuleError(
        'group-capacity-below-members',
        `工作组「${group.name}」当前已有 ${currentActive} 名成员，容量不能降到 ${patch.capacity}`,
        { groupId: group.id, capacity: patch.capacity, memberCount: currentActive },
      )
    }
    const requestedCapacity = patch?.capacity ?? group.capacity
    const requiredCapacity = Math.max(requestedCapacity, currentActive + (additionByGroup.get(group.id) ?? 0))
    if (requiredCapacity > 16) {
      throw new TeamRuleError(
        'group-capacity-limit',
        `工作组「${group.name}」最多容纳 16 名成员；请新增一个工作组`,
        { groupId: group.id, capacity: requiredCapacity },
      )
    }
    const next: TeamGroup = {
      ...group,
      ...(patch?.capacity === undefined && requiredCapacity === group.capacity
        ? {}
        : { capacity: requiredCapacity }),
      ...(patch?.concurrencyLimit === undefined
        ? {}
        : { concurrencyLimit: patch.concurrencyLimit }),
      ...(patch?.access === undefined ? {} : { access: patch.access }),
      ...(patch?.worktreePolicy === undefined
        ? {}
        : { worktreePolicy: patch.worktreePolicy }),
    }
    assertValidTeamGroup(next)
    const policyChanged =
      next.access !== group.access ||
      next.worktreePolicy !== group.worktreePolicy
    if (policyChanged) {
      assertNoRunningMembersInGroup(activeMembers, group.id, group.name)
    }
    if (
      next.capacity !== group.capacity ||
      next.concurrencyLimit !== group.concurrencyLimit ||
      next.access !== group.access ||
      next.worktreePolicy !== group.worktreePolicy
    ) {
      normalizedPatches.push({
        groupId: group.id,
        ...(next.capacity === group.capacity ? {} : { capacity: next.capacity }),
        ...(next.concurrencyLimit === group.concurrencyLimit
          ? {}
          : { concurrencyLimit: next.concurrencyLimit }),
        ...(next.access === group.access ? {} : { access: next.access }),
        ...(next.worktreePolicy === group.worktreePolicy
          ? {}
          : { worktreePolicy: next.worktreePolicy }),
      })
    }
    return next
  })

  for (const group of requestedGroups) {
    if (group.concurrencyLimit > group.memberCount) {
      throw new TeamRuleError(
        'team-change-concurrency',
        `新增工作组「${group.name}」的并发上限不能超过成员数`,
      )
    }
    if (group.access === 'write' && group.worktreePolicy !== 'git-worktree') {
      throw new TeamRuleError(
        'team-write-needs-worktree',
        `可写工作组「${group.name}」必须使用独立 Git worktree`,
      )
    }
    finalGroups.push({
      id: group.id,
      teamId: state.id,
      name: group.name,
      agentId: group.agentId,
      capacity: group.memberCount,
      concurrencyLimit: group.concurrencyLimit,
      access: group.access,
      worktreePolicy: group.worktreePolicy,
      createdAt: input.now,
    })
  }

  const addedMembers = requestedMembers.reduce((total, member) => total + member.count, 0)
  const addedGroupMembers = requestedGroups.reduce((total, group) => total + group.memberCount, 0)
  const finalMemberCount = activeMembers.length + addedMembers + addedGroupMembers
  if (finalMemberCount > TEAM_MEMBER_HARD_LIMIT) {
    throw new TeamRuleError(
      'team-member-limit',
      `团队最多容纳 ${TEAM_MEMBER_HARD_LIMIT} 名未归档成员`,
      { memberCount: finalMemberCount },
    )
  }

  const finalConcurrency = input.maxConcurrentMembers ?? state.team.softLimit
  if (finalConcurrency > finalMemberCount) {
    throw new TeamRuleError(
      'team-concurrency-limit',
      `并发上限 ${finalConcurrency} 不能超过成员总数 ${finalMemberCount}`,
    )
  }

  const instruction = input.instruction ?? null
  if (instruction) {
    assertChangeInstructionTargets(finalGroups, activeMembers, requestedGroups, instruction)
  }

  const maxConcurrentChanged = finalConcurrency !== state.team.softLimit
  const permissionChanged =
    input.workerPermissionMode !== undefined &&
    input.workerPermissionMode !== state.team.workerPermissionMode
  if (
    requestedGroups.length === 0 &&
    normalizedPatches.length === 0 &&
    requestedMembers.length === 0 &&
    !maxConcurrentChanged &&
    !permissionChanged &&
    instruction === null
  ) {
    throw new TeamRuleError('team-change-empty', '这次请求没有改变任何协作范围')
  }

  const seenGroupIds = new Set<string>()
  for (const patch of normalizedPatches) {
    if (seenGroupIds.has(patch.groupId)) {
      throw new TeamRuleError('team-change-group-duplicate', '工作组调整出现重复项')
    }
    seenGroupIds.add(patch.groupId)
  }

  const change = TeamChangeSchema.parse({
    id: input.id,
    teamId: state.id,
    status: 'pending',
    reason: input.reason.trim(),
    summary: input.summary.trim(),
    groups: requestedGroups,
    groupPatches: normalizedPatches,
    members: requestedMembers,
    ...(maxConcurrentChanged ? { maxConcurrentMembers: finalConcurrency } : {}),
    ...(permissionChanged ? { workerPermissionMode: input.workerPermissionMode } : {}),
    instruction,
    createdAt: input.now,
    resolvedAt: null,
  })
  return {
    ...state,
    revision: state.revision + 1,
    changes: [...changes, change],
  }
}

export function approveTeamChange(
  state: TeamState,
  input: ApproveTeamChangeInput,
): TeamState {
  assertTeamActive(state)
  const changes = state.changes ?? []
  const change = changes.find((candidate) => candidate.id === input.changeId)
  if (!change) {
    throw new TeamRuleError('team-change-missing', '待确认的协作变更不存在', {
      changeId: input.changeId,
    })
  }
  if (change.status !== 'pending') {
    throw new IllegalTransitionError('team change', change.status, 'approved')
  }

  const patchById = new Map(change.groupPatches.map((patch) => [patch.groupId, patch]))
  const finalGroups: TeamGroup[] = state.groups.map((group) => {
    const patch = patchById.get(group.id)
    if (!patch) return group
    const next = {
      ...group,
      ...(patch.capacity === undefined ? {} : { capacity: patch.capacity }),
      ...(patch.concurrencyLimit === undefined ? {} : { concurrencyLimit: patch.concurrencyLimit }),
      ...(patch.access === undefined ? {} : { access: patch.access }),
      ...(patch.worktreePolicy === undefined ? {} : { worktreePolicy: patch.worktreePolicy }),
    }
    const activeMembers = state.members.filter((member) => member.status !== 'archived')
    const currentActive = activeMembers.filter((member) => member.groupId === group.id).length
    if (patch.capacity !== undefined && patch.capacity < currentActive) {
      throw new TeamRuleError(
        'group-capacity-below-members',
        `工作组「${group.name}」当前已有 ${currentActive} 名成员，容量不能降到 ${patch.capacity}`,
        { groupId: group.id, capacity: patch.capacity, memberCount: currentActive },
      )
    }
    if (next.access !== group.access || next.worktreePolicy !== group.worktreePolicy) {
      assertNoRunningMembersInGroup(activeMembers, group.id, group.name)
    }
    return next
  })
  for (const group of change.groups) {
    if (finalGroups.some((candidate) => candidate.id === group.id)) {
      throw new TeamRuleError('team-change-group-conflict', `新增工作组编号冲突：${group.id}`)
    }
    finalGroups.push({
      id: group.id,
      teamId: state.id,
      name: group.name,
      agentId: group.agentId,
      capacity: group.memberCount,
      concurrencyLimit: group.concurrencyLimit,
      access: group.access,
      worktreePolicy: group.worktreePolicy,
      createdAt: input.now,
    })
  }
  finalGroups.forEach(assertValidTeamGroup)

  const proposalGroups: TeamProposalGroup[] = finalGroups.map((group) => ({
    id: group.id,
    name: group.name,
    agentId: group.agentId,
    memberCount: group.capacity,
    concurrencyLimit: group.concurrencyLimit,
    access: group.access,
    worktreePolicy: group.worktreePolicy,
  }))
  const concurrency = change.maxConcurrentMembers ?? state.team.softLimit
  let next: TeamState = {
    ...state,
    groups: finalGroups,
    proposal: {
      ...state.proposal,
      groups: proposalGroups,
      workerPermissionMode: change.workerPermissionMode ?? state.proposal.workerPermissionMode,
      maxConcurrentMembers: concurrency,
    },
    team: {
      ...state.team,
      workerPermissionMode: change.workerPermissionMode ?? state.team.workerPermissionMode,
      softLimit: concurrency,
      hardLimit: concurrency,
    },
  }
  next = ensureProfilesForActiveMembers(next, input.now)

  for (const group of change.groups) {
    const agent = input.agents[group.agentId]
    if (!agent) {
      throw new TeamRuleError('unknown-agent', `新增工作组引用了不存在的智能体：${group.agentId}`)
    }
    for (let slot = 0; slot < group.memberCount; slot += 1) {
      next = addTeamMember(next, {
        agent,
        groupId: group.id,
        displayName: `${agent.name} ${slot + 1}`.slice(0, 64),
        role: group.name.slice(0, 32),
        now: input.now,
      })
    }
  }

  for (const addition of change.members) {
    const agent = input.agents[addition.agentId]
    if (!agent) {
      throw new TeamRuleError('unknown-agent', `待加入成员引用了不存在的智能体：${addition.agentId}`)
    }
    for (let index = 0; index < addition.count; index += 1) {
      const label =
        addition.label && index === 0
          ? addition.label
          : addition.label && (addition.count > 1 || index > 0)
            ? `${addition.label}-${index + 1}`.slice(0, 32)
            : undefined
      next = addTeamMember(next, {
        agent,
        groupId: addition.groupId,
        ...(addition.displayName
          ? { displayName: `${addition.displayName}${addition.count > 1 ? ` ${index + 1}` : ''}`.slice(0, 64) }
          : {}),
        ...(addition.role ? { role: addition.role } : {}),
        ...(label ? { label } : {}),
        now: input.now,
      })
    }
  }

  if (change.instruction) {
    const instruction = change.instruction
    const clientMessageId = `team-change:${change.id}`
    next = enqueueTeamInstruction(next, {
      id: `msg-${hashText(`${state.id}:${clientMessageId}`)}` as TeamMessageId,
      clientMessageId,
      sender: { kind: 'lead' },
      recipient: instruction.recipient,
      body: instruction.body,
      delivery: instruction.delivery,
      ...(instruction.replyToMessageId ? { replyToMessageId: instruction.replyToMessageId } : {}),
      ...(instruction.correlationId ? { correlationId: instruction.correlationId } : {}),
      ...(instruction.summary ? { summary: instruction.summary } : {}),
      ...(instruction.attachmentRefs ? { attachmentRefs: instruction.attachmentRefs } : {}),
      ...(instruction.taskAccess ? { taskAccess: instruction.taskAccess } : {}),
      now: input.now,
    })
  }

  return {
    ...next,
    revision: next.revision + 1,
    changes: changes.map((candidate) =>
      candidate.id === change.id
        ? { ...candidate, status: 'approved' as const, resolvedAt: input.now }
        : candidate,
    ),
  }
}

export function declineTeamChange(
  state: TeamState,
  input: ResolveTeamChangeInput,
): TeamState {
  assertTeamActive(state)
  const changes = state.changes ?? []
  const change = changes.find((candidate) => candidate.id === input.changeId)
  if (!change) {
    throw new TeamRuleError('team-change-missing', '待确认的协作变更不存在', {
      changeId: input.changeId,
    })
  }
  if (change.status !== 'pending') {
    throw new IllegalTransitionError('team change', change.status, 'declined')
  }
  return {
    ...state,
    revision: state.revision + 1,
    changes: changes.map((candidate) =>
      candidate.id === change.id
        ? { ...candidate, status: 'declined' as const, resolvedAt: input.now }
        : candidate,
    ),
  }
}

export function activateTeamMember(state: TeamState, input: ActivateTeamMemberInput): TeamState {
  const member = state.members.find((candidate) => candidate.id === input.memberId)
  if (!member) {
    throw new TeamRuleError('unknown-member', '要激活的团队成就不存在', { memberId: input.memberId })
  }
  if (member.status === 'archived') {
    throw new TeamRuleError('member-archived', '已归档成员不能重新激活', { memberId: member.id })
  }
  const current = state.segments.find((segment) => segment.id === member.currentSegmentId)
  if (
    current &&
    current.status === 'ready' &&
    current.conversationId === input.conversationId &&
    current.workDir === input.workDir &&
    current.worktreeId === input.worktreeId
  ) {
    return state
  }
  if (!member.groupId) {
    throw new TeamRuleError('member-without-group', '一期成员必须属于一个工作组', { memberId: member.id })
  }
  const group = state.groups.find((candidate) => candidate.id === member.groupId)
  const profile = state.profiles.find(
    (candidate) => candidate.agentId === member.agentId && candidate.worktreePolicy === group?.worktreePolicy,
  )
  if (!group || !profile) {
    throw new TeamRuleError('member-profile-missing', '成员缺少执行档或所属工作组', { memberId: member.id })
  }

  const generation = Math.max(
    0,
    ...state.segments.filter((segment) => segment.memberId === member.id).map((segment) => segment.generation),
  ) + 1
  const segment: TeamMemberSegment = {
    id: `segment-${member.id}-${generation}` as TeamMemberSegment['id'],
    memberId: member.id,
    generation,
    profileRevisionId: profile.id,
    agentId: member.agentId,
    conversationId: input.conversationId,
    workDir: input.workDir,
    runtimeKey: profile.runtimeKey,
    model: profile.model,
    provider: profile.provider,
    effort: profile.effort,
    fast: profile.fast,
    worktreeId: input.worktreeId,
    status: 'ready',
    createdAt: input.now,
    retiredAt: null,
  }
  const oldReady = member.currentSegmentId
  return {
    ...state,
    revision: state.revision + 1,
    segments: [
      ...state.segments.map((candidate) =>
        candidate.id === oldReady && candidate.status === 'ready'
          ? { ...candidate, status: 'retired' as const, retiredAt: input.now }
          : candidate,
      ),
      segment,
    ],
    members: state.members.map((candidate) =>
      candidate.id === member.id
        ? {
            ...candidate,
            status: 'idle' as const,
            currentSegmentId: segment.id,
            idleSince: input.now,
            updatedAt: input.now,
          }
        : candidate,
    ),
  }
}

export function recordTeamWorktree(state: TeamState, worktree: TeamWorktree): TeamState {
  if (worktree.teamId !== state.id) {
    throw new TeamRuleError('worktree-team-mismatch', 'worktree 不属于当前团队', {
      expectedTeamId: state.id,
      actualTeamId: worktree.teamId,
    })
  }
  if (!state.members.some((member) => member.id === worktree.memberId)) {
    throw new TeamRuleError('worktree-member-missing', 'worktree 所属成员不存在', {
      memberId: worktree.memberId,
    })
  }
  const existing = state.worktrees.find((candidate) => candidate.id === worktree.id)
  if (existing && existing.path === worktree.path && existing.status === worktree.status) return state
  return {
    ...state,
    revision: state.revision + 1,
    worktrees: [
      ...state.worktrees.filter((candidate) => candidate.id !== worktree.id && candidate.memberId !== worktree.memberId),
      worktree,
    ],
  }
}

export function enqueueTeamInstruction(
  state: TeamState,
  input: EnqueueTeamInstructionInput,
): TeamState {
  assertTeamActive(state)
  if (input.sender.kind === 'member') {
    throw new TeamRuleError('worker-cannot-delegate', 'Worker 不能创建或向下委派任务')
  }
  if (input.sender.kind === 'group') {
    throw new TeamRuleError('group-cannot-send', '工作组不能作为发送者')
  }
  assertRecipientExists(state, input.recipient)
  if (input.body.trim() === '') {
    throw new TeamRuleError('empty-message', '任务正文不能为空')
  }
  const existing = state.messages.find(
    (message) => message.clientMessageId === input.clientMessageId && sameParty(message.sender, input.sender),
  )
  if (existing) {
    if (existing.messageKind !== 'instruction') {
      throw new TeamRuleError('message-id-conflict', '同一个 clientMessageId 已被其他类型的消息占用')
    }
    return state
  }
  const queued = state.messages.filter((message) => message.state === 'queued')
  const message: TeamMessage = {
    id: input.id,
    clientMessageId: input.clientMessageId,
    teamId: state.id,
    sender: input.sender,
    recipient: input.recipient,
    messageKind: 'instruction',
    outcome: null,
    replyToMessageId: input.replyToMessageId ?? null,
    correlationId: input.correlationId ?? null,
    body: input.body,
    bodyFormat: 'text/markdown',
    summary: input.summary ?? null,
    reportId: null,
    ...(input.taskAccess === undefined ? {} : { taskAccess: input.taskAccess }),
    attachmentRefs: [...(input.attachmentRefs ?? [])],
    requestedDelivery: input.delivery,
    state: 'queued',
    queuePosition: queued.length + 1,
    revision: 1,
    acceptedRunId: null,
    acceptedSegmentId: null,
    queueReason: null,
    claimToken: null,
    claimExpiresAt: null,
    createdAt: input.now,
    acceptedAt: null,
    cancelledAt: null,
    failedAt: null,
  }
  return {
    ...state,
    revision: state.revision + 1,
    messages: [...state.messages, message],
  }
}

export function claimTeamMessage(
  state: TeamState,
  input: ClaimTeamMessageInput,
): ClaimTeamMessageOutcome {
  assertTeamActive(state)
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message || message.messageKind !== 'instruction') {
    throw new TeamRuleError('instruction-missing', '要派发的任务消息不存在', { messageId: input.messageId })
  }
  if (message.state !== 'queued') {
    throw new TeamRuleError('message-not-queued', '这条任务消息已经不在队列中', {
      messageId: message.id,
      state: message.state,
    })
  }

  const directMemberId = message.recipient.kind === 'member' ? message.recipient.memberId : null
  const groupId = message.recipient.kind === 'group'
    ? message.recipient.groupId
    : message.recipient.kind === 'member'
      ? state.members.find((member) => member.id === directMemberId)?.groupId ?? null
      : null
  const group = groupId === null ? null : state.groups.find((candidate) => candidate.id === groupId) ?? null
  if (message.recipient.kind === 'group' && !group) {
    throw new TeamRuleError('unknown-group', '任务目标工作组不存在')
  }

  const teamRunning = state.members.filter((member) => member.status === 'running').length
  if (state.team && teamRunning >= state.team.hardLimit) {
    return waiting(state, message, '团队已达到并发上限，等待已有成员结束当前任务')
  }
  if (group) {
    const groupRunning = state.members.filter(
      (member) => member.groupId === group.id && member.status === 'running',
    ).length
    if (groupRunning >= group.concurrencyLimit) {
      return waiting(
        state,
        message,
        `工作组「${group.name}」已达到并发上限 ${group.concurrencyLimit}，任务正在排队`,
      )
    }
  }

  const candidates = [...state.members]
    .filter((member) => member.groupId === groupId)
    .filter((member) => directMemberId === null || member.id === directMemberId)
    .filter((member) => !member.archivedAt && !member.queuePaused && member.status !== 'archived')
    .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))

  if (candidates.length === 0) {
    return waiting(state, message, '工作组里没有可用成员')
  }

  const ready = candidates.filter((member) => {
    const segment = state.segments.find((candidate) => candidate.id === member.currentSegmentId)
    return segment?.status === 'ready'
  })
  if (ready.length === 0) {
    return waiting(state, message, '成员正在创建独立对话与工作区，请稍候')
  }

  const idle = ready.filter((member) => member.status !== 'running')
  if (idle.length === 0) {
    const reason = directMemberId === null
      ? '工作组成员都在执行其他任务，当前任务已进入等待队列'
      : `成员「${ready[0]!.displayName}」正在执行上一项任务`
    return waiting(state, message, reason)
  }

  const access = message.taskAccess ?? group?.access ?? 'read-only'
  const eligible = idle.filter((member) => {
    if (access !== 'write') return true
    return state.worktrees.some(
      (worktree) =>
        worktree.memberId === member.id &&
        worktree.status !== 'failed' &&
        worktree.status !== 'removed',
    )
  })
  if (eligible.length === 0) {
    return waiting(state, message, '等待可用的独立 Git worktree；可写任务不会退回共享目录并发执行')
  }

  const selected = eligible[0]!
  const segment = state.segments.find((candidate) => candidate.id === selected.currentSegmentId)!
  const acceptedAt = input.now
  const messages = state.messages.map((candidate) =>
    candidate.id === message.id
      ? {
          ...candidate,
          state: 'accepted' as const,
          revision: candidate.revision + 1,
          acceptedRunId: input.runId,
          acceptedSegmentId: segment.id,
          queueReason: null,
          acceptedAt,
        }
      : candidate,
  )
  return {
    kind: 'claimed',
    state: {
      ...state,
      revision: state.revision + 1,
      members: state.members.map((member) =>
        member.id === selected.id
          ? {
              ...member,
              status: 'running' as const,
              currentSegmentId: segment.id,
              focused: true,
              idleSince: null,
              updatedAt: acceptedAt,
            }
          : member,
      ),
      messages: normalizeQueuePositions(messages),
    },
    messageId: message.id,
    memberId: selected.id,
    segmentId: segment.id,
    groupId,
    runId: input.runId,
  }
}

export function requeueClaimedTeamMessage(
  state: TeamState,
  input: { messageId: TeamMessageId; runId: RunId; reason: string; now: number },
): TeamState {
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message || message.acceptedRunId !== input.runId) {
    throw new TeamRuleError('claim-mismatch', '要退回的消息并不属于这条 Run')
  }
  const memberId = memberIdForSegment(state, message.acceptedSegmentId)
  const queued = state.messages
    .filter((candidate) => candidate.id !== message.id && candidate.state === 'queued')
    .sort(compareMessages)
  const nextPosition = queued.length + 1
  return {
    ...state,
    revision: state.revision + 1,
    members: state.members.map((member) =>
      member.id === memberId
        ? { ...member, status: 'idle' as const, focused: false, idleSince: input.now, updatedAt: input.now }
        : member,
    ),
    messages: normalizeQueuePositions(
      state.messages.map((candidate) =>
        candidate.id === message.id
          ? {
              ...candidate,
              state: 'queued' as const,
              revision: candidate.revision + 1,
              acceptedRunId: null,
              acceptedSegmentId: null,
              acceptedAt: null,
              queuePosition: nextPosition,
              queueReason: input.reason,
            }
          : candidate,
      ),
    ),
  }
}

export function markTeamMessageDeliveryUnknown(
  state: TeamState,
  input: { messageId: TeamMessageId; runId: RunId; reason: string; now: number },
): TeamState {
  assertTeamActive(state)
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message || message.acceptedRunId !== input.runId) {
    throw new TeamRuleError('claim-mismatch', '投递结果未知的消息并不属于这条 Run')
  }
  if (message.state === 'delivery_unknown') return state
  if (message.state !== 'accepted') {
    throw new TeamRuleError('message-not-accepted', '只有已受理的消息才能标记为投递结果未知', {
      messageId: message.id,
      state: message.state,
    })
  }
  return {
    ...state,
    revision: state.revision + 1,
    messages: state.messages.map((candidate) =>
      candidate.id === message.id
        ? {
            ...candidate,
            state: 'delivery_unknown' as const,
            revision: candidate.revision + 1,
            queuePosition: 0,
            queueReason: input.reason.slice(0, 500),
          }
        : candidate,
    ),
  }
}

export function resolveTeamMessageDeliveryKnown(
  state: TeamState,
  input: { messageId: TeamMessageId; runId: RunId; now: number },
): TeamState {
  assertTeamActive(state)
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message || message.acceptedRunId !== input.runId) {
    throw new TeamRuleError('claim-mismatch', '要核对的消息并不属于这条 Run')
  }
  if (message.state === 'accepted') return state
  if (message.state !== 'delivery_unknown') {
    throw new TeamRuleError('message-delivery-not-unknown', '这条消息当前不在投递结果未知状态', {
      messageId: message.id,
      state: message.state,
    })
  }
  return {
    ...state,
    revision: state.revision + 1,
    messages: state.messages.map((candidate) =>
      candidate.id === message.id
        ? {
            ...candidate,
            state: 'accepted' as const,
            revision: candidate.revision + 1,
            queueReason: null,
            acceptedAt: candidate.acceptedAt ?? input.now,
          }
        : candidate,
    ),
  }
}

export function confirmTeamMessageUndelivered(
  state: TeamState,
  input: { messageId: TeamMessageId; reason: string; now: number },
): TeamState {
  assertTeamActive(state)
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message) {
    throw new TeamRuleError('message-missing', '要重新投递的团队消息不存在')
  }
  if (message.state !== 'delivery_unknown') {
    throw new TeamRuleError('message-delivery-not-unknown', '只有投递结果未知的消息才能由用户确认未送达', {
      messageId: message.id,
      state: message.state,
    })
  }
  const memberId = memberIdForSegment(state, message.acceptedSegmentId)
  const queued = state.messages
    .filter((candidate) => candidate.id !== message.id && candidate.state === 'queued')
    .sort(compareMessages)
  return {
    ...state,
    revision: state.revision + 1,
    members: state.members.map((member) =>
      member.id === memberId &&
      member.status === 'running' &&
      member.currentSegmentId === message.acceptedSegmentId
        ? { ...member, status: 'idle' as const, focused: false, idleSince: input.now, updatedAt: input.now }
        : member,
    ),
    messages: normalizeQueuePositions(
      state.messages.map((candidate) =>
        candidate.id === message.id
          ? {
              ...candidate,
              state: 'queued' as const,
              revision: candidate.revision + 1,
              queuePosition: queued.length + 1,
              acceptedRunId: null,
              acceptedSegmentId: null,
              acceptedAt: null,
              queueReason: input.reason.slice(0, 500),
            }
          : candidate,
      ),
    ),
  }
}

export function releaseTeamRunMember(
  state: TeamState,
  input: { runId: RunId; outcome: 'completed' | 'failed' | 'cancelled'; now: number },
): TeamState {
  const message = state.messages.find((candidate) => candidate.acceptedRunId === input.runId)
  if (!message) return state
  const memberId = memberIdForSegment(state, message.acceptedSegmentId)
  if (memberId === null) return state
  const member = state.members.find((candidate) => candidate.id === memberId)
  if (!member || member.status !== 'running') return state
  const latestAccepted = state.messages
    .filter(
      (candidate) =>
        candidate.messageKind === 'instruction' &&
        candidate.state === 'accepted' &&
        candidate.acceptedRunId !== null &&
        candidate.acceptedSegmentId !== null &&
        memberIdForSegment(state, candidate.acceptedSegmentId) === memberId,
    )
    .sort(
      (left, right) =>
        (right.acceptedAt ?? 0) - (left.acceptedAt ?? 0) ||
        right.createdAt - left.createdAt ||
        right.id.localeCompare(left.id),
    )[0]
  if (!latestAccepted || latestAccepted.acceptedRunId !== input.runId) return state
  const terminalReport = [...state.messages]
    .reverse()
    .find(
      (candidate) =>
        candidate.messageKind === 'report' &&
        candidate.replyToMessageId === message.id &&
        candidate.sender.kind === 'member' &&
        candidate.sender.memberId === memberId &&
        candidate.outcome !== null &&
        candidate.outcome !== 'progress',
    )
  const status = input.outcome === 'failed'
    ? 'error'
    : terminalReport?.outcome === 'failed'
      ? 'error'
      : 'idle'
  return {
    ...state,
    revision: state.revision + 1,
    members: state.members.map((member) =>
      member.id === memberId
        ? {
            ...member,
            status,
            focused: false,
            idleSince: input.now,
            updatedAt: input.now,
          }
        : member,
    ),
    messages: state.messages.map((candidate) =>
      candidate.id === message.id
        ? {
            ...candidate,
            acceptedRunOutcome: input.outcome,
            revision: candidate.revision + 1,
            ...(input.outcome === 'cancelled' && terminalReport === undefined
              ? { state: 'cancelled' as const, cancelledAt: input.now }
              : {}),
          }
        : candidate,
    ),
  }
}

export function appendTeamReport(
  state: TeamState,
  input: AppendTeamReportInput,
): { state: TeamState; report: TeamReport; message: TeamMessage; changed: boolean } {
  assertTeamActive(state)
  const member = state.members.find((candidate) => candidate.id === input.memberId)
  if (!member) {
    throw new TeamRuleError('unknown-member', '提交汇报的成员不存在', { memberId: input.memberId })
  }
  if (member.status === 'archived') {
    throw new TeamRuleError('member-archived', '已归档成员不能提交汇报', { memberId: member.id })
  }
  const reply = state.messages.find((candidate) => candidate.id === input.replyToMessageId)
  if (!reply || reply.messageKind !== 'instruction') {
    throw new TeamRuleError('reply-target-missing', '汇报必须关联一条已派发的任务消息')
  }
  if (reply.state !== 'accepted') {
    throw new TeamRuleError('reply-target-not-accepted', '只能汇报已经被成员接手执行的完整任务')
  }
  if (!instructionTargetsMember(reply, member)) {
    throw new TeamRuleError('reply-target-mismatch', '成员只能汇报分配给自己的任务')
  }
  if (reply.acceptedRunId !== input.runId) {
    throw new TeamRuleError('report-run-mismatch', '汇报凭证不属于触发该任务的 Run', {
      expectedRunId: reply.acceptedRunId,
      actualRunId: input.runId,
    })
  }
  if (reply.acceptedSegmentId !== input.segmentId) {
    throw new TeamRuleError('report-segment-mismatch', '汇报凭证不属于执行该任务的成员 Segment', {
      expectedSegmentId: reply.acceptedSegmentId,
      actualSegmentId: input.segmentId,
    })
  }
  const segment = state.segments.find((candidate) => candidate.id === input.segmentId)
  if (!segment || segment.memberId !== member.id) {
    throw new TeamRuleError('report-segment-mismatch', '汇报 Segment 不属于当前成员', {
      memberId: member.id,
      segmentId: input.segmentId,
    })
  }
  const duplicate = state.messages.find(
    (candidate) =>
      candidate.clientMessageId === input.clientMessageId &&
      candidate.sender.kind === 'member' &&
      candidate.sender.memberId === member.id,
  )
  if (duplicate) {
    const report = duplicate.reportId === null
      ? undefined
      : state.reports.find((candidate) => candidate.id === duplicate.reportId)
    if (report) return { state, report, message: duplicate, changed: false }
  }

  const body = input.body.trim()
  if (body === '') {
    throw new TeamRuleError('empty-report', '汇报正文不能为空')
  }
  const report: TeamReport = {
    id: input.reportId,
    teamId: state.id,
    memberId: member.id,
    messageId: input.messageId,
    body,
    bodyFormat: input.bodyFormat ?? 'text/markdown',
    byteLength: new TextEncoder().encode(body).byteLength,
    sha256: createHash('sha256').update(body).digest('hex'),
    createdAt: input.now,
  }
  const inline = input.summary?.trim() || (body.length <= 2000 ? body : `${body.slice(0, 1900)}…\n\n（完整汇报见 reportId）`)
  const queued = state.messages.filter((candidate) => candidate.state === 'queued')
  const message: TeamMessage = {
    id: input.messageId,
    clientMessageId: input.clientMessageId,
    teamId: state.id,
    sender: { kind: 'member', memberId: member.id },
    recipient: { kind: 'lead' },
    messageKind: 'report',
    outcome: input.outcome,
    replyToMessageId: reply.id,
    correlationId: reply.correlationId,
    body: inline.slice(0, 1_000_000),
    bodyFormat: input.bodyFormat ?? 'text/markdown',
    summary: input.summary?.trim().slice(0, 2000) || inline.slice(0, 2000),
    reportId: report.id,
    ...(reply.taskAccess === undefined ? {} : { taskAccess: reply.taskAccess }),
    attachmentRefs: [...(input.attachmentRefs ?? [])],
    requestedDelivery: 'queue',
    state: 'queued',
    queuePosition: queued.length + 1,
    revision: 1,
    acceptedRunId: null,
    acceptedSegmentId: segment.id,
    queueReason: null,
    claimToken: null,
    claimExpiresAt: null,
    createdAt: input.now,
    acceptedAt: null,
    cancelledAt: null,
    failedAt: null,
  }
  return {
    state: {
      ...state,
      revision: state.revision + 1,
      reports: [...state.reports, report],
      messages: [...state.messages, message],
    },
    report,
    message,
    changed: true,
  }
}

export function appendTeamNoReportReminder(
  state: TeamState,
  input: { messageId: TeamMessageId; clientMessageId: string; runId: RunId; now: number },
): { state: TeamState; message: TeamMessage | null; changed: boolean } {
  assertTeamActive(state)
  const instruction = state.messages.find(
    (candidate) => candidate.messageKind === 'instruction' && candidate.acceptedRunId === input.runId,
  )
  if (!instruction) return { state, message: null, changed: false }
  const memberId = memberIdForSegment(state, instruction.acceptedSegmentId)
  if (memberId === null) return { state, message: null, changed: false }
  const terminalReport = state.messages.some(
    (candidate) =>
      candidate.messageKind === 'report' &&
      candidate.replyToMessageId === instruction.id &&
      candidate.sender.kind === 'member' &&
      candidate.sender.memberId === memberId &&
      candidate.outcome !== null &&
      candidate.outcome !== 'progress',
  )
  if (terminalReport) return { state, message: null, changed: false }

  const duplicate = state.messages.find(
    (candidate) =>
      candidate.clientMessageId === input.clientMessageId &&
      candidate.messageKind === 'system' &&
      candidate.sender.kind === 'system',
  )
  if (duplicate) return { state, message: duplicate, changed: false }

  const member = state.members.find((candidate) => candidate.id === memberId) ?? null
  const queued = state.messages.filter((candidate) => candidate.state === 'queued')
  const message: TeamMessage = {
    id: input.messageId,
    clientMessageId: input.clientMessageId,
    teamId: state.id,
    sender: { kind: 'system', component: 'team-host' },
    recipient: { kind: 'lead' },
    messageKind: 'system',
    outcome: null,
    replyToMessageId: instruction.id,
    correlationId: instruction.correlationId,
    body:
      `成员「${member?.displayName ?? memberId}」运行已结束，但没有提交终态汇报。` +
      '这只能说明该次运行结束，不能视为任务已完成；请核对运行日志与工作区，必要时重新派发或向用户说明。',
    bodyFormat: 'text/markdown',
    summary: '成员运行结束，但没有终态汇报',
    reportId: null,
    attachmentRefs: [],
    requestedDelivery: 'queue',
    state: 'queued',
    queuePosition: queued.length + 1,
    revision: 1,
    acceptedRunId: null,
    acceptedSegmentId: null,
    queueReason: null,
    claimToken: null,
    claimExpiresAt: null,
    createdAt: input.now,
    acceptedAt: null,
    cancelledAt: null,
    failedAt: null,
  }
  return {
    state: {
      ...state,
      revision: state.revision + 1,
      messages: [...state.messages, message],
    },
    message,
    changed: true,
  }
}

export function acceptLeadTeamMessage(
  state: TeamState,
  input: { messageId: TeamMessageId; runId: RunId; now: number },
): TeamState {
  assertTeamActive(state)
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message || message.recipient.kind !== 'lead') {
    throw new TeamRuleError('lead-message-missing', '要投递给负责人的团队消息不存在')
  }
  if (message.state !== 'queued') {
    throw new TeamRuleError('message-not-queued', '负责人消息已经不在队列中', { state: message.state })
  }
  return {
    ...state,
    revision: state.revision + 1,
    messages: normalizeQueuePositions(
      state.messages.map((candidate) =>
        candidate.id === message.id
          ? {
              ...candidate,
              state: 'accepted' as const,
              revision: candidate.revision + 1,
              acceptedRunId: input.runId,
              acceptedAt: input.now,
              queueReason: null,
            }
          : candidate,
      ),
    ),
  }
}

export function requeueLeadTeamMessage(
  state: TeamState,
  input: { messageId: TeamMessageId; runId: RunId; reason: string; now: number },
): TeamState {
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message || message.recipient.kind !== 'lead' || message.acceptedRunId !== input.runId) {
    throw new TeamRuleError('claim-mismatch', '要退回的负责人消息并不属于这条 Run')
  }
  const queued = state.messages
    .filter((candidate) => candidate.id !== message.id && candidate.state === 'queued')
    .sort(compareMessages)
  return {
    ...state,
    revision: state.revision + 1,
    messages: normalizeQueuePositions(
      state.messages.map((candidate) =>
        candidate.id === message.id
          ? {
              ...candidate,
              state: 'queued' as const,
              revision: candidate.revision + 1,
              acceptedRunId: null,
              acceptedSegmentId: null,
              acceptedAt: null,
              queuePosition: queued.length + 1,
              queueReason: input.reason,
            }
          : candidate,
      ),
    ),
  }
}


export function cancelTeamMessage(
  state: TeamState,
  input: { messageId: TeamMessageId; now: number },
): TeamState {
  const message = state.messages.find((candidate) => candidate.id === input.messageId)
  if (!message || message.state === 'cancelled') return state
  if (message.state === 'accepted') {
    throw new TeamRuleError('message-already-accepted', '已开始执行的消息需先停止对应 Run')
  }
  return {
    ...state,
    revision: state.revision + 1,
    messages: normalizeQueuePositions(
      state.messages.map((candidate) =>
        candidate.id === message.id
          ? {
              ...candidate,
              state: 'cancelled' as const,
              revision: candidate.revision + 1,
              cancelledAt: input.now,
            }
          : candidate,
      ),
    ),
  }
}

export function closeTeam(
  state: TeamState,
  input: { status: Exclude<TeamStatus, 'active'>; reason: string; now: number },
): TeamState {
  if (!state.team) throw new TeamRuleError('team-not-confirmed', '协作方案尚未确认')
  if (state.team.status !== 'active') {
    throw new IllegalTransitionError('team', state.team.status, input.status)
  }
  if (state.members.some((member) => member.status === 'running')) {
    throw new TeamRuleError('team-has-running-members', '仍有成员在执行任务，不能直接结束协作')
  }
  const reason = input.reason.trim().slice(0, 500)
  return {
    ...state,
    revision: state.revision + 1,
    team: {
      ...state.team,
      status: input.status,
      endedAt: input.now,
      endReason: reason === '' ? null : reason,
    },
    members: state.members.map((member) => ({
      ...member,
      status: 'archived' as const,
      focused: false,
      archivedAt: member.archivedAt ?? input.now,
      updatedAt: input.now,
    })),
    messages: normalizeQueuePositions(
      state.messages.map((message) =>
        message.state === 'queued' || message.state === 'held'
          ? {
              ...message,
              state: 'cancelled' as const,
              revision: message.revision + 1,
              cancelledAt: input.now,
            }
          : message,
      ),
    ),
    ...(state.changes === undefined
      ? {}
      : {
          changes: state.changes.map((change) =>
            change.status === 'pending'
              ? { ...change, status: 'cancelled' as const, resolvedAt: input.now }
              : change,
          ),
        }),
  }
}

function waiting(
  state: TeamState,
  message: TeamMessage,
  reason: string,
): ClaimTeamMessageOutcome {
  if (message.queueReason === reason) {
    return { kind: 'waiting', state, messageId: message.id, reason, changed: false }
  }
  return {
    kind: 'waiting',
    state: {
      ...state,
      revision: state.revision + 1,
      messages: state.messages.map((candidate) =>
        candidate.id === message.id
          ? {
              ...candidate,
              revision: candidate.revision + 1,
              queueReason: reason,
              failedAt: candidate.failedAt,
            }
          : candidate,
      ),
    },
    messageId: message.id,
    reason,
    changed: true,
  }
}

function assertTeamActive(state: TeamState): asserts state is TeamState & { team: Team } {
  if (!state.team) {
    throw new TeamRuleError('team-not-confirmed', '协作方案尚未确认，不能创建成员任务')
  }
  if (state.team.status !== 'active') {
    throw new TeamRuleError('team-not-active', `团队状态为 ${state.team.status}，不能继续派发或汇报`)
  }
}

function assertRecipientExists(state: TeamState, party: TeamParty): void {
  if (party.kind === 'lead' || party.kind === 'system') return
  if (party.kind === 'group') {
    if (!state.groups.some((group) => group.id === party.groupId)) {
      throw new TeamRuleError('unknown-group', '消息目标工作组不存在')
    }
    return
  }
  if (!state.members.some((member) => member.id === party.memberId)) {
    throw new TeamRuleError('unknown-member', '消息目标成员不存在')
  }
}

function sameParty(left: TeamParty, right: TeamParty): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'member' && right.kind === 'member') return left.memberId === right.memberId
  if (left.kind === 'group' && right.kind === 'group') return left.groupId === right.groupId
  if (left.kind === 'system' && right.kind === 'system') return left.component === right.component
  return true
}

function normalizeQueuePositions(messages: readonly TeamMessage[]): TeamMessage[] {
  const queued = messages.filter((message) => message.state === 'queued').sort(compareMessages)
  const positions = new Map(queued.map((message, index) => [message.id, index + 1]))
  return messages.map((message) => {
    const position = positions.get(message.id)
    return position === undefined || message.queuePosition === position
      ? message
      : { ...message, queuePosition: position }
  })
}

function compareMessages(left: TeamMessage, right: TeamMessage): number {
  return left.queuePosition - right.queuePosition || left.createdAt - right.createdAt || left.id.localeCompare(right.id)
}

function memberIdForSegment(state: TeamState, segmentId: TeamMemberSegment['id'] | null): TeamMemberId | null {
  if (segmentId === null) return null
  return state.segments.find((segment) => segment.id === segmentId)?.memberId ?? null
}

function instructionTargetsMember(message: TeamMessage, member: TeamMember): boolean {
  if (message.recipient.kind === 'member') return message.recipient.memberId === member.id
  return message.recipient.kind === 'group' && message.recipient.groupId === member.groupId
}

function assertValidTeamGroup(group: TeamGroup): void {
  if (group.concurrencyLimit > group.capacity) {
    throw new TeamRuleError(
      'team-change-concurrency',
      `工作组「${group.name}」的并发上限不能超过容量 ${group.capacity}`,
      { groupId: group.id },
    )
  }
  if (group.access === 'write' && group.worktreePolicy !== 'git-worktree') {
    throw new TeamRuleError(
      'team-write-needs-worktree',
      `可写工作组「${group.name}」必须使用独立 Git worktree`,
      { groupId: group.id },
    )
  }
}

function assertChangeInstructionTargets(
  groups: readonly TeamGroup[],
  members: readonly TeamMember[],
  newGroups: readonly TeamProposalGroup[],
  instruction: TeamChangeInstruction,
): void {
  const recipient = instruction.recipient
  let group: TeamGroup | undefined
  if (recipient.kind === 'group') {
    group =
      groups.find((candidate) => candidate.id === recipient.groupId) ??
      (() => {
        const planned = newGroups.find((candidate) => candidate.id === recipient.groupId)
        if (!planned) return undefined
        return {
          id: planned.id,
          teamId: '' as TeamState['id'],
          name: planned.name,
          agentId: planned.agentId,
          capacity: planned.memberCount,
          concurrencyLimit: planned.concurrencyLimit,
          access: planned.access,
          worktreePolicy: planned.worktreePolicy,
          createdAt: 0,
        } satisfies TeamGroup
      })()
  } else {
    const member = members.find((candidate) => candidate.id === recipient.memberId)
    if (!member) {
      throw new TeamRuleError('unknown-member', '待执行任务引用了不存在的成员')
    }
    group = member.groupId === null
      ? undefined
      : groups.find((candidate) => candidate.id === member.groupId)
  }
  if (!group) {
    throw new TeamRuleError('unknown-group', '待执行任务引用了不存在的工作组')
  }
  if (
    instruction.taskAccess === 'write' &&
    (group.access !== 'write' || group.worktreePolicy !== 'git-worktree')
  ) {
    throw new TeamRuleError(
      'team-write-needs-worktree',
      '等待确认的任务需要写入权限，但目标工作组还没有可写 worktree 范围',
    )
  }
}

function assertNoRunningMembersInGroup(
  members: readonly TeamMember[],
  groupId: TeamGroupId,
  groupName: string,
): void {
  if (members.some((member) => member.groupId === groupId && member.status === 'running')) {
    throw new TeamRuleError(
      'team-change-group-running',
      `工作组「${groupName}」仍有成员正在执行任务；请等当前任务结束后再调整访问权限或工作区策略`,
      { groupId },
    )
  }
}

function ensureProfilesForActiveMembers(state: TeamState, now: number): TeamState {
  if (!state.team) return state
  let profiles = [...state.profiles]
  const usedIds = new Set(profiles.map((profile) => profile.id as string))
  let nextOrdinal = profiles.length + 1
  for (const member of state.members) {
    if (member.status === 'archived' || member.groupId === null) continue
    const group = state.groups.find((candidate) => candidate.id === member.groupId)
    if (!group) continue
    if (
      profiles.some(
        (profile) =>
          profile.agentId === member.agentId &&
          profile.worktreePolicy === group.worktreePolicy,
      )
    ) continue
    const source = [...profiles].reverse().find((profile) => profile.agentId === member.agentId)
    if (!source) continue
    let id = `profile-${state.id}-${nextOrdinal}` as TeamExecutionProfileRevision['id']
    while (usedIds.has(id as string)) {
      nextOrdinal += 1
      id = `profile-${state.id}-${nextOrdinal}` as TeamExecutionProfileRevision['id']
    }
    usedIds.add(id as string)
    nextOrdinal += 1
    profiles = [
      ...profiles,
      {
        ...source,
        id,
        permissionMode: state.team.workerPermissionMode,
        worktreePolicy: group.worktreePolicy,
        createdAt: now,
      },
    ]
  }
  return profiles.length === state.profiles.length ? state : { ...state, profiles }
}

function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

function checkedProposal(input: TeamProposal): TeamProposal {
  let proposal: TeamProposal
  try {
    proposal = TeamProposalSchema.parse(input)
  } catch (err) {
    throw new TeamRuleError(
      'invalid-proposal',
      `协作方案不合法：${err instanceof Error ? err.message : String(err)}`,
    )
  }
  const memberCount = proposal.groups.reduce((total, group) => total + group.memberCount, 0)
  if (memberCount > TEAM_MEMBER_HARD_LIMIT) {
    throw new TeamRuleError(
      'team-member-limit',
      `协作方案最多包含 ${TEAM_MEMBER_HARD_LIMIT} 名成员，当前为 ${memberCount}`,
      { memberCount },
    )
  }
  if (proposal.maxConcurrentMembers > memberCount) {
    throw new TeamRuleError(
      'team-concurrency-limit',
      `并发上限 ${proposal.maxConcurrentMembers} 不能超过方案成员总数 ${memberCount}`,
      { maxConcurrentMembers: proposal.maxConcurrentMembers, memberCount },
    )
  }
  for (const task of proposal.tasks) {
    if (task.access !== 'write') continue
    const group = proposal.groups.find((candidate) => candidate.id === task.targetGroupId)
    if (!group || group.worktreePolicy !== 'git-worktree') {
      throw new TeamRuleError(
        'team-write-needs-worktree',
        '可写任务必须派给使用独立 Git worktree 的工作组',
        { taskId: task.id, groupId: task.targetGroupId },
      )
    }
  }
  return proposal
}
