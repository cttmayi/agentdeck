import { createHash } from 'node:crypto'
import { access, chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type {
  Agent,
  ChatTurn,
  Conversation,
  ConversationId,
  Run,
  RunId,
  RunTrigger,
  SubmitRunRequest,
  Team,
  TeamActionReceipt,
  TeamAvailableAgent,
  TeamChange,
  TeamChangeId,
  TeamGroupId,
  TeamId,
  TeamMcpContextResponse,
  TeamMemberId,
  TeamMessage,
  TeamMessageId,
  TeamProposal,
  TeamProposalConfig,
  TeamState,
  TeamWorkerPermissionMode,
  RequestTeamChangeRequest,
  UpdateTeamProposalRequest,
  WorkspaceId,
} from '@agentdeck/protocol'
import {
  TeamProposalConfig as TeamProposalConfigSchema,
  SendTeamInstructionRequest,
  SendTeamReportRequest,
  AddTeamMemberRequest,
  EndTeamRequest,
  RequestTeamChangeRequest as RequestTeamChangeRequestSchema,
  isTerminalRunStatus,
  ulid,
} from '@agentdeck/protocol'
import type { ApproveTeamChangeInput, Store } from '@agentdeck/domain'
import {
  TeamRuleError,
  acceptLeadTeamMessage,
  activateTeamMember,
  addTeamMember,
  approveTeamChange,
  appendTeamNoReportReminder,
  appendTeamReport,
  cancelTeamMessage,
  cancelTeamProposal,
  claimTeamMessage,
  closeTeam,
  confirmTeamMessageUndelivered,
  confirmTeamProposal,
  createPendingTeamState,
  declineTeamChange,
  enqueueTeamInstruction,
  markTeamMessageDeliveryUnknown,
  recordTeamWorktree,
  releaseTeamRunMember,
  requeueClaimedTeamMessage,
  requeueLeadTeamMessage,
  requestTeamChange,
  resolveTeamMessageDeliveryKnown,
  isTeamRuntimeSupported,
  updateTeamProposal,
} from '@agentdeck/domain'
import type { SubmitOutcome } from './executor.ts'
import type { InternalRunOptions, TeamPreparedRun } from './team-run.ts'
import { TeamTokenRegistry, type LeadTeamTokenIdentity, type TeamTokenIdentity, type WorkerTeamTokenIdentity } from './team-tokens.ts'
import { renderTeamEnvelope } from './team-envelope.ts'
import {
  TeamWorktreeError,
  ensureTeamWorktree,
  inspectTeamRepository,
} from './team-worktree.ts'
import { effectiveInstructions } from './builtin-drafter.ts'
import { loadInjectableSkills, skillSourcesOfAgent } from './agent-injectable-skills.ts'
import { repoFile } from './repo-root.ts'
import { canJoinTeam } from './platform-member.ts'

function runtimePermissionModeFor(mode: TeamWorkerPermissionMode): string | undefined {
  if (mode === 'auto') return 'auto'
  if (mode === 'bypass') return 'bypassPermissions'
  return undefined
}

interface TeamMcpInvocation {
  command: string
  args: readonly string[]
}

export interface TeamServiceDeps {
  store: Store
  workspaceId?: WorkspaceId
  workRoot: string
  teamMcpConfigRoot: string
  defaultRuntimeKey: string
  now?: () => number
  daemonUrl: () => Promise<string>
  submitRun: (
    request: SubmitRunRequest,
    trigger: RunTrigger,
    options?: InternalRunOptions,
  ) => Promise<SubmitOutcome>
  cancelRun: (runId: RunId) => Promise<boolean>
  mcpInvocation?: () => Promise<TeamMcpInvocation>
  warn?: (message: string) => void
  info?: (message: string) => void
  idleReleaseMs?: number
  endTeamWaitMs?: number
}

export interface SendInstructionInput {
  recipient: SendTeamInstructionRequest['recipient']
  body: string
  delivery?: SendTeamInstructionRequest['delivery']
  replyToMessageId?: TeamMessageId
  correlationId?: string
  summary?: string
  attachmentRefs?: string[]
  taskAccess?: SendTeamInstructionRequest['taskAccess']
  clientMessageId?: string
}

function worktreeReadinessReason(error: unknown): string {
  if (error instanceof TeamWorktreeError) {
    switch (error.code) {
      case 'missing-work-dir':
        return '工作目录不存在或不可读'
      case 'source-is-linked-worktree':
        return '工作目录本身已经是 Git worktree，不能继续嵌套创建'
      case 'worktree-path-conflict':
        return '平台准备 worktree 的位置已经被其他内容占用'
      case 'worktree-branch-conflict':
        return '平台准备的工作分支已经存在，但无法确认属于这次协作'
      case 'invalid-path':
        return '当前工作目录或平台工作区路径不能用于独立 worktree'
      case 'not-git-repository':
        return '当前目录还不是可用的 Git 仓库，或仓库里还没有已提交的基线'
      case 'git-command-failed':
        return 'Git 工作区检查或准备失败'
    }
  }
  return error instanceof Error ? error.message : String(error)
}

export class TeamServiceError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 409) {
    super(message)
    this.name = 'TeamServiceError'
    this.code = code
    this.status = status
  }
}

/**
 * 动态多 Agent 团队的服务层。
 *
 * 所有持久状态变更都走 TeamState 的 CAS；进程内再按团队/团队对话串行，避免同一轮
 * 并发派发把池内两个成员同时领到同一任务。Token 只存在进程内注册表与 0600 临时
 * Claude MCP 配置文件中，不进入 prompt、Run、argv 或日志。
 */
export class TeamService {
  readonly tokens = new TeamTokenRegistry()
  readonly #deps: TeamServiceDeps
  readonly #now: () => number
  readonly #teamQueues = new Map<string, Promise<void>>()
  readonly #conversationQueues = new Map<string, Promise<void>>()
  readonly #endingTeams = new Set<string>()
  #closing = false

  constructor(deps: TeamServiceDeps) {
    this.#deps = deps
    this.#now = deps.now ?? (() => Date.now())
  }

  /** 与服务端聊天写入共用，保证普通消息与团队时间线的 seq 不并发撞号。 */
  async withConversationWrite<T>(conversationId: ConversationId, work: () => Promise<T>): Promise<T> {
    return await this.#serial(this.#conversationQueues, conversationId, work)
  }

  /** 停止接受新派发；已在执行的 Run 仍可提交汇报并完成收口。 */
  beginShutdown(): void {
    this.#closing = true
  }

  /** 等已排队的服务操作收尾，再清掉进程内团队凭据。 */
  async close(): Promise<void> {
    this.beginShutdown()
    for (let pass = 0; pass < 4; pass += 1) {
      const pending = [...this.#teamQueues.values(), ...this.#conversationQueues.values()]
      if (pending.length === 0) break
      await Promise.allSettled(pending)
    }
    this.tokens.clear()
  }

  async listConversationTeams(conversationId: ConversationId): Promise<TeamState[]> {
    const conversation = await this.#deps.store.getConversation(conversationId)
    if (!conversation) return []
    if (this.#deps.workspaceId !== undefined && conversation.workspaceId !== this.#deps.workspaceId) {
      return []
    }
    const states = await this.#deps.store.listTeamStates(conversation.workspaceId)
    return states.filter((state) => state.proposal.leadConversationId === conversationId)
  }

  async getTeam(teamId: TeamId): Promise<TeamState | null> {
    const state = await this.#deps.store.getTeamState(teamId)
    if (!state) return null
    if (this.#deps.workspaceId !== undefined && state.workspaceId !== this.#deps.workspaceId) return null
    return state
  }

  async mcpContext(identity: TeamTokenIdentity): Promise<TeamMcpContextResponse> {
    this.#assertTokenWorkspace(identity)
    if (identity.kind === 'worker') {
      await this.#assertRunActive(identity.runId)
      const state = await this.#requireTeam(identity.teamId)
      this.#assertWorkerIdentity(state, identity)
      return {
        role: 'worker',
        workspaceId: state.workspaceId,
        teamId: identity.teamId,
        memberId: identity.memberId,
        segmentId: identity.segmentId,
        runId: identity.runId,
        state,
      }
    }
    await this.#assertRunActive(identity.runId)
    const conversation = await this.#deps.store.getConversation(identity.conversationId)
    if (!conversation) {
      throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)
    }
    const state = await this.#leadState(identity, null)
    return {
      role: 'lead',
      workspaceId: conversation.workspaceId,
      conversationId: identity.conversationId,
      ...(state ? { teamId: state.id } : {}),
      runId: identity.runId,
      state,
    }
  }

  async proposeTeam(identity: LeadTeamTokenIdentity, configInput: TeamProposalConfig): Promise<TeamState> {
    this.#assertAcceptingWork()
    await this.#assertLead(identity)
    const config = TeamProposalConfigSchema.parse(configInput)
    const conversation = await this.#deps.store.getConversation(identity.conversationId)
    if (!conversation) throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)

    const agent = await this.#deps.store.getAgentById(conversation.agentId)
    if (!agent) throw new TeamServiceError('agent_missing', '当前对话的执行者不存在', 404)
    if ((await this.#effectiveRuntimeKey(agent)) !== 'claude') {
      throw new TeamServiceError('team_runtime_unsupported', '团队协作一期只支持 Claude runtime', 400)
    }

    return await this.#serial(this.#conversationQueues, conversation.id, async () => {
      // 同一 Run 对同一配置的重试得到同一个标识；提案取消后原样重试也不会再造一份。
      const stableKey = `${identity.runId}:${canonicalJson(config)}`
      const teamId = `team-${hashId(stableKey)}` as TeamId
      const existingById = await this.getTeam(teamId)
      if (existingById) return existingById

      const states = await this.listConversationTeams(conversation.id)
      const live = states.find(
        (state) => state.proposal.status === 'pending' || state.team?.status === 'active',
      )
      if (live) {
        throw new TeamServiceError(
          'team_already_exists',
          '当前对话已有待确认或进行中的协作方案；请修改或结束原方案后再新建',
        )
      }

      const now = this.#now()
      const proposal: TeamProposal = {
        id: `proposal-${hashId(teamId)}` as TeamProposal['id'],
        workspaceId: conversation.workspaceId,
        teamId,
        leadConversationId: conversation.id,
        leadAgentId: conversation.agentId,
        ...config,
        status: 'pending',
        createdAt: now,
        confirmedAt: null,
        cancelledAt: null,
      }
      const state = createPendingTeamState(proposal)
      await this.#deps.store.insertTeamState(state)
      return state
    })
  }

  async updateProposal(
    identity: LeadTeamTokenIdentity,
    teamId: TeamId,
    patch: UpdateTeamProposalRequest,
  ): Promise<TeamState> {
    this.#assertAcceptingWork()
    await this.#assertLead(identity)
    return await this.#mutateTeam(teamId, (state) => {
      this.#assertLeadOwns(identity, state)
      if (
        patch.title === undefined &&
        patch.summary === undefined &&
        patch.groups === undefined &&
        patch.tasks === undefined &&
        patch.workerPermissionMode === undefined &&
        patch.maxConcurrentMembers === undefined
      ) {
        return { state, value: state }
      }
      const next = updateTeamProposal(state, {
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.summary === undefined ? {} : { summary: patch.summary }),
        ...(patch.groups === undefined ? {} : { groups: patch.groups }),
        ...(patch.tasks === undefined ? {} : { tasks: patch.tasks }),
        ...(patch.workerPermissionMode === undefined
          ? {}
          : { workerPermissionMode: patch.workerPermissionMode }),
        ...(patch.maxConcurrentMembers === undefined
          ? {}
          : { maxConcurrentMembers: patch.maxConcurrentMembers }),
        now: this.#now(),
      })
      const same =
        next.proposal.title === state.proposal.title &&
        next.proposal.summary === state.proposal.summary &&
        canonicalJson(next.proposal.groups) === canonicalJson(state.proposal.groups) &&
        canonicalJson(next.proposal.tasks) === canonicalJson(state.proposal.tasks) &&
        next.proposal.workerPermissionMode === state.proposal.workerPermissionMode &&
        next.proposal.maxConcurrentMembers === state.proposal.maxConcurrentMembers
      return { state: same ? state : next, value: same ? state : next }
    })
  }

  async makePendingProposalReadOnly(teamId: TeamId): Promise<TeamState> {
    this.#assertAcceptingWork()
    return await this.#mutateTeam(teamId, (state) => {
      if (state.proposal.status !== 'pending' || state.team !== null) {
        throw new TeamServiceError(
          'team_proposal_not_pending',
          '只有待确认的协作方案可以改为只读',
          409,
        )
      }
      const groups = state.proposal.groups.map((group) => ({
        ...group,
        access: 'read-only' as const,
        worktreePolicy: group.worktreePolicy === 'git-worktree'
          ? 'inherit' as const
          : group.worktreePolicy,
      }))
      const tasks = state.proposal.tasks.map((task) => ({
        ...task,
        access: 'read-only' as const,
      }))
      const same =
        canonicalJson(groups) === canonicalJson(state.proposal.groups) &&
        canonicalJson(tasks) === canonicalJson(state.proposal.tasks)
      if (same) return { state, value: state }
      const next = updateTeamProposal(state, {
        groups,
        tasks,
        now: this.#now(),
      })
      return { state: next, value: next }
    })
  }

  async pendingProposalWorktreeReadiness(
    teamId: TeamId,
  ): Promise<{ ready: boolean; reason: string | null }> {
    const state = await this.#deps.store.getTeamState(teamId)
    if (!state) {
      throw new TeamServiceError('team_missing', '团队不存在', 404)
    }
    if (state.proposal.status !== 'pending' || state.team !== null) {
      return { ready: true, reason: null }
    }
    const conversation = await this.#deps.store.getConversation(state.proposal.leadConversationId)
    if (!conversation) {
      throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)
    }
    try {
      await this.#assertWorktreesReady(conversation, state.proposal.groups)
      return { ready: true, reason: null }
    } catch (error) {
      if (error instanceof TeamServiceError && error.code === 'team_worktree_not_ready') {
        return { ready: false, reason: error.message }
      }
      throw error
    }
  }

  async cancelProposal(identity: LeadTeamTokenIdentity, teamId: TeamId): Promise<TeamState> {
    await this.#assertLead(identity)
    return await this.#cancelProposalState(teamId, identity)
  }

  async cancelPendingTeam(teamId: TeamId): Promise<TeamState> {
    return await this.#cancelProposalState(teamId, null)
  }

  async #cancelProposalState(
    teamId: TeamId,
    identity: LeadTeamTokenIdentity | null,
  ): Promise<TeamState> {
    return await this.#mutateTeam(teamId, (current) => {
      if (identity) this.#assertLeadOwns(identity, current)
      if (current.proposal.status === 'cancelled') return { state: current, value: current }
      if (current.proposal.status === 'confirmed') {
        throw new TeamServiceError('team_already_confirmed', '方案已经确认；要停止协作请使用“结束协作”')
      }
      const next = cancelTeamProposal(current, this.#now())
      return { state: next, value: next }
    })
  }

  async confirmTeam(teamId: TeamId): Promise<TeamState> {
    this.#assertAcceptingWork()
    let state = await this.#requireTeam(teamId)
    if (state.proposal.status === 'cancelled') {
      throw new TeamServiceError('proposal_cancelled', '协作方案已取消，不能再确认')
    }
    if (state.proposal.status === 'pending') {
      const conversation = await this.#deps.store.getConversation(state.proposal.leadConversationId)
      if (!conversation) throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)
      if (conversation.collaboration !== true) {
        throw new TeamServiceError('collaboration_required', '只有协作对话可以确认协作方案', 403)
      }
      const leadAgent = await this.#deps.store.getAgentById(state.proposal.leadAgentId)
      if (!leadAgent) throw new TeamServiceError('agent_missing', '当前对话的执行者不存在', 404)
      if (leadAgent.id !== conversation.agentId) {
        throw new TeamServiceError('lead_run_mismatch', '协作方案的负责人不是当前对话执行者', 403)
      }
      if ((await this.#effectiveRuntimeKey(leadAgent)) !== 'claude') {
        throw new TeamServiceError('team_runtime_unsupported', '团队协作一期只支持 Claude runtime', 400)
      }

      const agents: Record<string, {
        id: Agent['id']
        name: string
        runtimeKey: string
        model: string | null
        workDir: string | null
        teamMemberEnabled: boolean
      }> = {}
      for (const group of state.proposal.groups) {
        if (agents[group.agentId]) continue
        const agent = await this.#deps.store.getAgentById(group.agentId)
        if (!agent || agent.workspaceId !== state.workspaceId) {
          throw new TeamServiceError(
            'agent_missing',
            `协作方案引用了不存在的智能体：${group.agentId}`,
            400,
          )
        }
        if (!canJoinTeam(agent)) {
          throw new TeamServiceError(
            'agent_cannot_be_member',
            `智能体「${agent.name}」没有「协作成员」入口`,
            400,
          )
        }
        const runtimeKey = await this.#effectiveRuntimeKey(agent)
        if (!isTeamRuntimeSupported(runtimeKey)) {
          throw new TeamServiceError(
            'team_runtime_unsupported',
            `智能体「${agent.name}」使用的 runtime「${runtimeKey}」暂不支持协作`,
            400,
          )
        }
        agents[group.agentId] = {
          id: agent.id,
          name: agent.name,
          runtimeKey,
          model: agent.model,
          workDir: conversation.workDir ?? agent.workDir,
          teamMemberEnabled: canJoinTeam(agent),
        }
      }
      await this.#assertWorktreesReady(conversation, state.proposal.groups)
      state = await this.#mutateTeam(teamId, (current) => {
        if (current.proposal.status === 'confirmed') return { state: current, value: current }
        if (current.proposal.status === 'cancelled') {
          throw new TeamServiceError('proposal_cancelled', '协作方案已取消，不能再确认')
        }
        const next = confirmTeamProposal(current, {
          now: this.#now(),
          agents,
          ...(this.#deps.idleReleaseMs === undefined ? {} : { idleReleaseMs: this.#deps.idleReleaseMs }),
        })
        return { state: next, value: next }
      })
    }

    await this.#provisionTeam(teamId)
    await this.#mirrorTeamMessages(teamId)
    await this.#dispatchWorkers(teamId)
    return (await this.#deps.store.getTeamState(teamId)) ?? state
  }

  async requestChange(
    identity: LeadTeamTokenIdentity,
    teamId: TeamId,
    input: RequestTeamChangeRequest,
  ): Promise<{ state: TeamState; change: TeamChange }> {
    this.#assertAcceptingWork()
    await this.#assertLead(identity)
    const parsed = RequestTeamChangeRequestSchema.parse(input)
    if (parsed.workerPermissionMode !== undefined) {
      throw new TeamServiceError(
        'team_permission_change_unsupported',
        '这一版协作变更暂不支持调整 Worker 权限；请在创建协作方案时选择权限范围',
        400,
      )
    }
    const state = await this.#requireTeam(teamId)
    this.#assertLeadOwns(identity, state)
    if (state.team?.status !== 'active') {
      throw new TeamServiceError('team_not_active', '协作已经结束，不能继续申请范围变更')
    }
    const agents = await this.#changeAgents(state, {
      groups: parsed.groups,
      members: parsed.members,
    })
    const changeId = `change-${hashId(
      `${teamId}:${identity.runId}:${canonicalJson(parsed)}`,
    )}` as TeamChangeId
    const updated = await this.#mutateTeam(teamId, (current) => {
      this.#assertLeadOwns(identity, current)
      if (current.team?.status !== 'active') {
        throw new TeamServiceError('team_not_active', '协作已经结束，不能继续申请范围变更')
      }
      const next = requestTeamChange(current, {
        id: changeId,
        reason: parsed.reason,
        summary: parsed.summary,
        groups: parsed.groups,
        groupPatches: parsed.groupPatches,
        members: parsed.members,
        ...(parsed.maxConcurrentMembers === undefined
          ? {}
          : { maxConcurrentMembers: parsed.maxConcurrentMembers }),
        ...(parsed.instruction === undefined ? {} : { instruction: parsed.instruction }),
        now: this.#now(),
      })
      return { state: next, value: next }
    })
    const change = updated.changes?.find((candidate) => candidate.id === changeId)
    if (!change) throw new TeamServiceError('team_change_missing', '协作变更没有成功创建', 500)
    return { state: updated, change }
  }

  async approveChange(
    teamId: TeamId,
    changeId: TeamChangeId,
  ): Promise<{ state: TeamState; change: TeamChange }> {
    this.#assertAcceptingWork()
    const state = await this.#requireTeam(teamId)
    if (state.team?.status !== 'active') {
      throw new TeamServiceError('team_not_active', '协作已经结束，不能批准范围变更')
    }
    const pending = state.changes?.find((candidate) => candidate.id === changeId)
    if (!pending) {
      throw new TeamServiceError('team_change_missing', '待确认的协作变更不存在', 404)
    }
    if (pending.status !== 'pending') {
      throw new TeamServiceError('team_change_resolved', '这项协作变更已经处理过了', 409)
    }
    const conversation = await this.#deps.store.getConversation(state.proposal.leadConversationId)
    if (!conversation) throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)
    const patchById = new Map(pending.groupPatches.map((patch) => [patch.groupId, patch]))
    const finalGroups = [
      ...state.groups.map((group) => ({
        name: group.name,
        agentId: group.agentId,
        worktreePolicy: patchById.get(group.id)?.worktreePolicy ?? group.worktreePolicy,
      })),
      ...pending.groups.map((group) => ({
        name: group.name,
        agentId: group.agentId,
        worktreePolicy: group.worktreePolicy,
      })),
    ]
    await this.#assertWorktreesReady(conversation, finalGroups)
    const agents = await this.#changeAgents(state, pending)
    const approved = await this.#mutateTeam(teamId, (current) => {
      if (current.team?.status !== 'active') {
        throw new TeamServiceError('team_not_active', '协作已经结束，不能批准范围变更')
      }
      const next = approveTeamChange(current, {
        changeId,
        agents,
        now: this.#now(),
      })
      return { state: next, value: next }
    })

    await this.#provisionTeam(teamId)
    await this.#mirrorTeamMessages(teamId)
    await this.#dispatchWorkers(teamId)
    const latest = (await this.#deps.store.getTeamState(teamId)) ?? approved
    const change = latest.changes?.find((candidate) => candidate.id === changeId)
    if (!change) throw new TeamServiceError('team_change_missing', '已批准的协作变更记录缺失', 500)
    return { state: latest, change }
  }

  async declineChange(
    teamId: TeamId,
    changeId: TeamChangeId,
  ): Promise<{ state: TeamState; change: TeamChange }> {
    this.#assertAcceptingWork()
    const state = await this.#requireTeam(teamId)
    if (state.team?.status !== 'active') {
      throw new TeamServiceError('team_not_active', '协作已经结束，不能拒绝范围变更')
    }
    const pending = state.changes?.find((candidate) => candidate.id === changeId)
    if (!pending) {
      throw new TeamServiceError('team_change_missing', '待确认的协作变更不存在', 404)
    }
    if (pending.status !== 'pending') {
      throw new TeamServiceError('team_change_resolved', '这项协作变更已经处理过了', 409)
    }
    const updated = await this.#mutateTeam(teamId, (current) => {
      if (current.team?.status !== 'active') {
        throw new TeamServiceError('team_not_active', '协作已经结束，不能拒绝范围变更')
      }
      const next = declineTeamChange(current, { changeId, now: this.#now() })
      return { state: next, value: next }
    })
    const change = updated.changes?.find((candidate) => candidate.id === changeId)
    if (!change) throw new TeamServiceError('team_change_missing', '已拒绝的协作变更记录缺失', 500)
    return { state: updated, change }
  }

  async confirmTeamMessageUndelivered(
    teamId: TeamId,
    messageId: TeamMessageId,
  ): Promise<TeamState> {
    this.#assertAcceptingWork()
    let state = await this.#requireTeam(teamId)
    if (!state.team || state.team.status !== 'active') {
      throw new TeamServiceError('team_not_active', '协作已经结束，不能再重新投递')
    }
    let message = state.messages.find((candidate) => candidate.id === messageId)
    if (!message) {
      throw new TeamServiceError('message_missing', `团队消息不存在：${messageId}`, 404)
    }
    if (message.state !== 'delivery_unknown') return state

    // 用户确认前再核对一次：只要 Run 已经出现，就恢复为已送达，绝不创建重复投递。
    if (message.acceptedRunId) {
      try {
        const run = await this.#deps.store.getRun(message.acceptedRunId)
        if (run) {
          const runId = message.acceptedRunId
          await this.#mutateTeam(teamId, (current) => {
            const target = current.messages.find((candidate) => candidate.id === messageId)
            if (!target || target.state !== 'delivery_unknown' || target.acceptedRunId !== runId) {
              return { state: current, value: current }
            }
            const next = resolveTeamMessageDeliveryKnown(current, {
              messageId,
              runId,
              now: this.#now(),
            })
            return { state: next, value: next }
          })
          await this.#mirrorTeamMessages(teamId)
          if (isTerminalRunStatus(run.status)) await this.runFinished(run)
          return (await this.#deps.store.getTeamState(teamId)) ?? state
        }
      } catch (error) {
        this.#deps.warn?.(
          `核对团队 ${teamId} 的消息 ${messageId} 时仍无法读取 Run ${message.acceptedRunId}：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    const changed = await this.#mutateTeam(teamId, (current) => {
      const target = current.messages.find((candidate) => candidate.id === messageId)
      if (!target || target.state !== 'delivery_unknown') {
        return { state: current, value: false }
      }
      const next = confirmTeamMessageUndelivered(current, {
        messageId,
        reason: '用户已确认上次投递未送达，平台将创建一次新的投递',
        now: this.#now(),
      })
      return { state: next, value: true }
    })
    if (!changed) return (await this.#deps.store.getTeamState(teamId)) ?? state

    await this.#mirrorTeamMessages(teamId)
    await this.#dispatchWorkers(teamId)
    await this.#dispatchLead(teamId)
    return (await this.#deps.store.getTeamState(teamId)) ?? state
  }

  async addMember(
    identity: LeadTeamTokenIdentity,
    teamId: TeamId,
    input: AddTeamMemberRequest,
  ): Promise<TeamState> {
    this.#assertAcceptingWork()
    await this.#assertLead(identity)
    const parsed = AddTeamMemberRequest.parse(input)
    const state = await this.#requireTeam(teamId)
    this.#assertLeadOwns(identity, state)
    const agent = await this.#deps.store.getAgentById(parsed.agentId)
    if (!agent || agent.workspaceId !== state.workspaceId) {
      throw new TeamServiceError('agent_missing', `智能体不存在：${parsed.agentId}`, 404)
    }
    const group = state.groups.find((candidate) => candidate.id === parsed.groupId)
    const activeInGroup = state.members.filter(
      (member) => member.status !== 'archived' && member.groupId === parsed.groupId,
    ).length
    if (group && activeInGroup >= group.capacity) {
      const requested = await this.requestChange(identity, teamId, {
        reason: `工作组「${group.name}」已满，需要扩大成员范围`,
        summary: `将「${agent.name}」加入工作组「${group.name}」，并将成员容量从 ${group.capacity} 增加到 ${activeInGroup + 1}`,
        groups: [],
        groupPatches: [],
        members: [
          {
            agentId: parsed.agentId,
            groupId: parsed.groupId,
            count: 1,
            ...(parsed.displayName ? { displayName: parsed.displayName } : {}),
            ...(parsed.role ? { role: parsed.role } : {}),
            ...(parsed.label ? { label: parsed.label } : {}),
          },
        ],
      })
      return requested.state
    }
    const conversation = await this.#deps.store.getConversation(state.proposal.leadConversationId)
    const runtimeKey = await this.#effectiveRuntimeKey(agent)
    await this.#mutateTeam(teamId, (current) => {
      if (current.team?.status !== 'active') {
        throw new TeamServiceError('team_not_active', '协作已经结束，不能再加入成员')
      }
      const next = addTeamMember(current, {
        agent: {
          id: agent.id,
          name: agent.name,
          runtimeKey,
          model: agent.model,
          workDir: conversation?.workDir ?? agent.workDir,
          teamMemberEnabled: canJoinTeam(agent),
        },
        groupId: parsed.groupId,
        ...(parsed.displayName ? { displayName: parsed.displayName } : {}),
        ...(parsed.role ? { role: parsed.role } : {}),
        ...(parsed.label ? { label: parsed.label } : {}),
        now: this.#now(),
      })
      return { state: next, value: next }
    })
    return await this.#provisionAndReturn(teamId)
  }

  async sendInstruction(
    identity: LeadTeamTokenIdentity,
    teamId: TeamId,
    input: SendInstructionInput,
  ): Promise<{ state: TeamState; receipt: TeamActionReceipt }> {
    this.#assertAcceptingWork()
    await this.#assertLead(identity)
    const parsed = SendTeamInstructionRequest.parse({
      recipient: input.recipient,
      body: input.body,
      delivery: input.delivery ?? 'queue',
      ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.attachmentRefs ? { attachmentRefs: input.attachmentRefs } : {}),
      ...(input.taskAccess ? { taskAccess: input.taskAccess } : {}),
    })
    const clientMessageId =
      input.clientMessageId ??
      `mcp-send:${hashId(`${teamId}:${identity.runId}:${canonicalJson(parsed)}`)}`
    return await this.#sendInstructionLocked(teamId, parsed, clientMessageId, identity)
  }

  async #sendInstructionLocked(
    teamId: TeamId,
    parsed: SendTeamInstructionRequest,
    clientMessageId: string,
    owner: LeadTeamTokenIdentity | null,
  ): Promise<{ state: TeamState; receipt: TeamActionReceipt }> {
    const messageId = `msg-${hashId(`${teamId}:${clientMessageId}`)}` as TeamMessageId
    const result = await this.#mutateTeam<
      { kind: 'change'; changeId: TeamChangeId } | { kind: 'message'; messageId: TeamMessageId }
    >(teamId, (current) => {
      if (owner) this.#assertLeadOwns(owner, current)
      if (current.team?.status !== 'active') {
        throw new TeamServiceError('team_not_active', '协作已经结束，不能再派发任务')
      }
      const recipient = this.#defaultReplyRecipient(
        current,
        parsed.recipient,
        parsed.replyToMessageId,
      )
      const group = this.#instructionTargetGroup(current, recipient)
      if (
        parsed.taskAccess === 'write' &&
        group !== null &&
        (group.access !== 'write' || group.worktreePolicy !== 'git-worktree')
      ) {
        const changeId = `change-${hashId(`${teamId}:scope:${clientMessageId}`)}` as TeamChangeId
        const excerpt = (parsed.summary?.trim() || parsed.body.trim().replace(/\s+/g, ' ')).slice(0, 180)
        const next = requestTeamChange(current, {
          id: changeId,
          reason: `写入任务超出工作组「${group.name}」当前已确认的访问范围`,
          summary: `将工作组「${group.name}」改为可写并启用独立 Git worktree，批准后派发：${excerpt}`.slice(0, 2000),
          groups: [],
          groupPatches: [
            {
              groupId: group.id,
              access: 'write',
              worktreePolicy: 'git-worktree',
            },
          ],
          members: [],
          instruction: {
            recipient,
            body: parsed.body,
            delivery: parsed.delivery,
            ...(parsed.replyToMessageId ? { replyToMessageId: parsed.replyToMessageId } : {}),
            ...(parsed.correlationId ? { correlationId: parsed.correlationId } : {}),
            ...(parsed.summary ? { summary: parsed.summary } : {}),
            ...(parsed.attachmentRefs ? { attachmentRefs: parsed.attachmentRefs } : {}),
            taskAccess: 'write',
          },
          now: this.#now(),
        })
        return {
          state: next,
          value: { kind: 'change' as const, changeId },
        }
      }
      const next = enqueueTeamInstruction(current, {
        id: messageId,
        clientMessageId,
        sender: { kind: 'lead' },
        recipient,
        body: parsed.body,
        delivery: parsed.delivery,
        ...(parsed.replyToMessageId ? { replyToMessageId: parsed.replyToMessageId } : {}),
        ...(parsed.correlationId ? { correlationId: parsed.correlationId } : {}),
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        ...(parsed.attachmentRefs ? { attachmentRefs: parsed.attachmentRefs } : {}),
        ...(parsed.taskAccess ? { taskAccess: parsed.taskAccess } : {}),
        now: this.#now(),
      })
      return { state: next, value: { kind: 'message' as const, messageId } }
    })
    if (result.kind === 'change') {
      const latest = await this.#requireTeam(teamId)
      return {
        state: latest,
        receipt: {
          teamId,
          state: 'pending',
          changeId: result.changeId,
        },
      }
    }

    await this.#mirrorTeamMessages(teamId)
    await this.#dispatchWorkers(teamId)
    const latest = (await this.#deps.store.getTeamState(teamId)) ?? (await this.#requireTeam(teamId))
    const message = latest.messages.find((candidate) => candidate.id === result.messageId)
    return {
      state: latest,
      receipt: this.#receipt(latest, message),
    }
  }

  async report(
    identity: WorkerTeamTokenIdentity,
    input: SendTeamReportRequest,
    clientMessageId?: string,
  ): Promise<{ state: TeamState; receipt: TeamActionReceipt }> {
    await this.#assertRunActive(identity.runId)
    const parsed = SendTeamReportRequest.parse(input)
    const state = await this.#requireTeam(identity.teamId)
    this.#assertWorkerIdentity(state, identity)

    const instruction = state.messages.find(
      (message) =>
        message.messageKind === 'instruction' &&
        message.state === 'accepted' &&
        message.acceptedRunId === identity.runId &&
        message.acceptedSegmentId === identity.segmentId &&
        message.recipient.kind !== 'lead',
    )
    if (!instruction) {
      throw new TeamServiceError('worker_task_missing', '当前 Run 没有已接手的团队任务', 409)
    }
    if (parsed.replyToMessageId && parsed.replyToMessageId !== instruction.id) {
      throw new TeamServiceError('reply_target_mismatch', '汇报只能关联本次 Run 接手的任务', 400)
    }
    const stable = clientMessageId ??
      `mcp-report:${identity.runId}:${hashId(canonicalJson(parsed))}`
    const messageId = `msg-${hashId(`${identity.teamId}:${stable}`)}` as TeamMessageId
    const reportId = `report-${hashId(`${identity.teamId}:${stable}`)}` as TeamState['reports'][number]['id']
    const result = await this.#mutateTeam(identity.teamId, (current) => {
      this.#assertWorkerIdentity(current, identity)
      const appended = appendTeamReport(current, {
        reportId,
        messageId,
        clientMessageId: stable,
        runId: identity.runId,
        segmentId: identity.segmentId,
        memberId: identity.memberId,
        replyToMessageId: instruction.id,
        body: parsed.body,
        bodyFormat: parsed.bodyFormat,
        summary: parsed.summary ?? null,
        outcome: parsed.outcome,
        ...(parsed.attachmentRefs === undefined ? {} : { attachmentRefs: parsed.attachmentRefs }),
        now: this.#now(),
      })
      return { state: appended.state, value: { state: appended.state, message: appended.message } }
    })
    await this.#mirrorTeamMessages(identity.teamId)
    await this.#dispatchLead(identity.teamId)
    const latest = (await this.#deps.store.getTeamState(identity.teamId)) ?? result.state
    return {
      state: latest,
      receipt: this.#receipt(latest, result.message),
    }
  }

  async workerTask(identity: WorkerTeamTokenIdentity): Promise<{
    state: TeamState
    message: TeamMessage
    envelope: string
  }> {
    await this.#assertRunActive(identity.runId)
    const state = await this.#requireTeam(identity.teamId)
    this.#assertWorkerIdentity(state, identity)
    const message = state.messages.find(
      (candidate) =>
        candidate.messageKind === 'instruction' &&
        candidate.state === 'accepted' &&
        candidate.acceptedRunId === identity.runId,
    )
    if (!message) {
      throw new TeamServiceError('worker_task_missing', '当前 Run 没有已接手的团队任务', 404)
    }
    return {
      state,
      message,
      envelope: renderTeamEnvelope({
        origin: {
          kind: 'team',
          teamId: state.id,
          messageId: message.id,
          messageKind: message.messageKind,
          sender: message.sender,
          recipient: message.recipient,
          outcome: message.outcome,
          reportId: message.reportId,
        },
        replyToMessageId: message.replyToMessageId,
        correlationId: message.correlationId,
        body: message.body,
        bodyFormat: message.bodyFormat,
        delivery: message.requestedDelivery,
      }),
    }
  }

  async readReport(identity: TeamTokenIdentity, reportId: string): Promise<TeamState['reports'][number]> {
    await this.#assertRunActive(identity.runId)
    let state: TeamState
    if (identity.kind === 'worker') {
      state = await this.#requireTeam(identity.teamId)
      this.#assertWorkerIdentity(state, identity)
    } else {
      const teamState = await this.#leadState(identity, null)
      if (!teamState) throw new TeamServiceError('team_missing', '当前没有可读取汇报的团队', 404)
      this.#assertLeadOwns(identity, teamState)
      state = teamState
    }
    const report = state.reports.find((candidate) => candidate.id === reportId)
    if (!report) throw new TeamServiceError('report_missing', '汇报不存在', 404)
    return report
  }

  async availableAgents(identity: TeamTokenIdentity): Promise<TeamAvailableAgent[]> {
    await this.#assertRunActive(identity.runId)
    if (identity.kind !== 'lead') {
      throw new TeamServiceError('lead_required', '只有负责人可以查看协作成员候选', 403)
    }
    await this.#assertLead(identity)
    const workspaceId = await this.#workspaceOf(identity)
    const agents = await this.#deps.store.listAgents(workspaceId)
    const out: TeamAvailableAgent[] = []
    for (const agent of agents) {
      const runtimeKey = await this.#effectiveRuntimeKey(agent)
      out.push({
        id: agent.id,
        name: agent.name,
        runtimeKey,
        runtimeSupported: isTeamRuntimeSupported(runtimeKey),
        canJoinTeam: canJoinTeam(agent) && isTeamRuntimeSupported(runtimeKey),
        workDir: agent.workDir,
      })
    }
    return out
  }

  async endTeam(
    teamId: TeamId,
    input: EndTeamRequest,
    caller?: TeamTokenIdentity,
  ): Promise<TeamState> {
    const parsed = EndTeamRequest.parse(input)
    let state = await this.#requireTeam(teamId)
    if (caller) {
      await this.#assertRunActive(caller.runId)
      if (caller.kind !== 'lead') {
        throw new TeamServiceError('lead_required', '只有负责人可以结束协作', 403)
      }
      this.#assertLeadOwns(caller, state)
    }
    if (!state.team) throw new TeamServiceError('team_not_confirmed', '协作方案尚未确认')
    if (state.team.status !== 'active') return state

    this.#endingTeams.add(teamId)
    try {
      // 先停止新派发，再把排队消息取消；已受理的 Run 交给 executor 取消并等待钩子收口。
      state = await this.#mutateTeam(teamId, (current) => {
        if (!current.team || current.team.status !== 'active') return { state: current, value: current }
        let next = current
        for (const message of current.messages) {
          if (message.state === 'queued' || message.state === 'held') {
            next = cancelTeamMessage(next, { messageId: message.id, now: this.#now() })
          }
        }
        return { state: next, value: next }
      })

      const runIds = new Set<RunId>()
      for (const message of state.messages) {
        if (message.acceptedRunId && message.acceptedRunId !== caller?.runId) {
          const run = await this.#deps.store.getRun(message.acceptedRunId)
          if (run && !isTerminalRunStatus(run.status)) runIds.add(run.id)
        }
      }
      await Promise.all([...runIds].map((runId) => this.#deps.cancelRun(runId).catch(() => false)))

      const deadline = Date.now() + (this.#deps.endTeamWaitMs ?? 5_000)
      let stillRunning = true
      while (Date.now() < deadline) {
        const refreshed = await this.#requireTeam(teamId)
        const activeRuns = await Promise.all(
          refreshed.messages
            .map((message) => message.acceptedRunId)
            .filter((runId): runId is RunId => runId !== null)
            .map(async (runId) => {
              const run = await this.#deps.store.getRun(runId)
              return run !== null && !isTerminalRunStatus(run.status)
            }),
        )
        stillRunning = refreshed.members.some((member) => member.status === 'running') || activeRuns.some(Boolean)
        if (!stillRunning) {
          break
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 50))
      }

      if (stillRunning) {
        throw new TeamServiceError(
          'team_stop_pending',
          '已停止后续派发，但仍有成员正在收尾；请稍后再次结束协作',
          409,
        )
      }

      state = await this.#mutateTeam(teamId, (current) => {
        if (!current.team) throw new TeamServiceError('team_not_confirmed', '协作方案尚未确认')
        if (current.team.status !== 'active') return { state: current, value: current }
        const next = closeTeam(current, {
          status: 'cancelled',
          reason: parsed.reason,
          now: this.#now(),
        })
        return { state: next, value: next }
      })
      return state
    } finally {
      this.#endingTeams.delete(teamId)
    }
  }

  async currentLeadTeamId(identity: LeadTeamTokenIdentity): Promise<TeamId> {
    await this.#assertLead(identity)
    const state = await this.#leadState(identity, null)
    if (!state) throw new TeamServiceError('team_missing', '当前对话没有协作方案或进行中的团队', 404)
    return state.id
  }

  /** 把用户从公开页面发出的补充要求转成 Lead 的持久派发。 */
  async sendUserInstruction(
    teamId: TeamId,
    input: SendInstructionInput,
  ): Promise<{ state: TeamState; receipt: TeamActionReceipt }> {
    this.#assertAcceptingWork()
    const state = await this.#requireTeam(teamId)
    if (state.team?.status !== 'active') {
      throw new TeamServiceError('team_not_active', '协作已经结束，不能再派发任务')
    }
    const parsed = SendTeamInstructionRequest.parse({
      recipient: input.recipient,
      body: input.body,
      delivery: input.delivery ?? 'queue',
      ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.attachmentRefs ? { attachmentRefs: input.attachmentRefs } : {}),
      ...(input.taskAccess ? { taskAccess: input.taskAccess } : {}),
    })
    const base = input.clientMessageId ??
      `user-send:${hashId(`${teamId}:${ulid(this.#now())}`)}`
    return await this.#sendInstructionLocked(teamId, parsed, base, null)
  }

  async prepareRun(run: Run): Promise<TeamPreparedRun | null> {
    if (run.teamSource) {
      const role = await this.#teamRunRole(run)
      if (!role) {
        throw new TeamServiceError('team_run_untrusted', `Run ${run.id} 的团队消息来源无法验证`, 409)
      }
      return role === 'worker'
        ? await this.#prepareWorkerRun(run, run.teamSource.teamMessageId)
        : await this.#prepareLeadTeamRun(run, run.teamSource.teamMessageId)
    }
    if (run.subject.type === 'conversation') {
      return await this.#prepareOrdinaryLeadRun(run, run.subject.id as ConversationId)
    }
    return null
  }

  async runFinished(run: Run): Promise<void> {
    this.tokens.revokeRun(run.id)
    // 执行器传入的是终态转换前的快照，绝不能拿它的 status 做判断。
    const latest = await this.#deps.store.getRun(run.id)
    if (!latest || !isTerminalRunStatus(latest.status)) return
    const terminalStatus = latest.status

    if (latest.teamSource) {
      const role = await this.#teamRunRole(latest)
      if (!role) throw new TeamServiceError('team_run_untrusted', `Run ${latest.id} 的团队消息来源无法验证`, 409)
      if (role === 'lead') {
        const teamId = latest.teamSource.origin.teamId
        await this.#bindLeadRunToTurn(teamId, latest.teamSource.teamMessageId, latest.id)
        await this.#dispatchLead(teamId)
        return
      }
      const teamId = latest.teamSource.origin.teamId
      const current = await this.#deps.store.getTeamState(teamId)
      if (!current?.team || current.team.status !== 'active') return
      await this.#settleWorkerRun(teamId, latest.id, terminalStatus)
      await this.#dispatchWorkers(teamId)
      await this.#dispatchLead(teamId)
      return
    }
    // 普通 Lead 对话 Run 结束：如果运行过程中产生了提案/团队，继续推进该对话的队列。
    if (latest.subject.type === 'conversation') {
      const states = await this.listConversationTeams(latest.subject.id as ConversationId)
      const active = states.find((state) => state.team?.status === 'active')
      if (active) {
        await this.#dispatchWorkers(active.id)
        await this.#dispatchLead(active.id)
      }
    }
  }

  async #settleWorkerRun(
    teamId: TeamId,
    runId: RunId,
    terminalStatus: 'completed' | 'failed' | 'cancelled',
  ): Promise<void> {
    await this.#mutateTeam(teamId, (state) => {
      if (!state.team || state.team.status !== 'active') return { state, value: state }
      let next = releaseTeamRunMember(state, {
        runId,
        outcome: terminalStatus,
        now: this.#now(),
      })
      if (terminalStatus === 'completed' || terminalStatus === 'failed') {
        next = appendTeamNoReportReminder(next, {
          messageId: `msg-${hashId(`${teamId}:no-report:${runId}`)}` as TeamMessageId,
          clientMessageId: `no-report:${runId}`,
          runId,
          now: this.#now(),
        }).state
      }
      return { state: next, value: next }
    })
    await this.#mirrorTeamMessages(teamId)
  }

  async recover(workspaceId: WorkspaceId): Promise<void> {
    if (this.#closing) return
    this.tokens.clear()
    await this.#cleanupStaleMcpConfigs()
    const states = await this.#deps.store.listTeamStates(workspaceId)
    for (const state of states) {
      if (!state.team || state.team.status !== 'active') continue
      await this.#recoverAcceptedMessages(state.id)
      await this.#provisionTeam(state.id, true)
      await this.#mirrorTeamMessages(state.id)
      await this.#dispatchWorkers(state.id)
      await this.#dispatchLead(state.id)
    }
  }

  async #recoverAcceptedMessages(teamId: TeamId): Promise<void> {
    const state = await this.#requireTeam(teamId)
    for (const message of state.messages) {
      if (message.state === 'delivery_unknown' && message.acceptedRunId) {
        let run: Run | null
        try {
          run = await this.#deps.store.getRun(message.acceptedRunId)
        } catch (error) {
          this.#deps.warn?.(
            `恢复时无法核对团队 ${teamId} 的未知投递 ${message.id}：${error instanceof Error ? error.message : String(error)}`,
          )
          continue
        }
        if (!run) continue
        await this.#mutateTeam(teamId, (current) => {
          const target = current.messages.find((candidate) => candidate.id === message.id)
          if (
            !target ||
            target.state !== 'delivery_unknown' ||
            target.acceptedRunId !== run.id
          ) {
            return { state: current, value: current }
          }
          const next = resolveTeamMessageDeliveryKnown(current, {
            messageId: message.id,
            runId: run.id,
            now: this.#now(),
          })
          return { state: next, value: next }
        })
        if (isTerminalRunStatus(run.status)) await this.runFinished(run)
        continue
      }
      if (message.state !== 'accepted' || !message.acceptedRunId) continue
      const run = await this.#deps.store.getRun(message.acceptedRunId)
      if (!run) {
        await this.#mutateTeam(teamId, (current) => {
          const target = current.messages.find((candidate) => candidate.id === message.id)
          if (!target || target.state !== 'accepted' || target.acceptedRunId !== message.acceptedRunId) {
            return { state: current, value: current }
          }
          const next = target.recipient.kind === 'lead'
            ? requeueLeadTeamMessage(current, {
                messageId: target.id,
                runId: message.acceptedRunId!,
                reason: '上次受理后没有创建 Run，消息已安全重新排队',
                now: this.#now(),
              })
            : requeueClaimedTeamMessage(current, {
                messageId: target.id,
                runId: message.acceptedRunId!,
                reason: '上次受理后没有创建 Run，任务已安全重新排队',
                now: this.#now(),
              })
          return { state: next, value: next }
        })
        continue
      }
      if (isTerminalRunStatus(run.status)) await this.runFinished(run)
    }
  }

  async #provisionAndReturn(teamId: TeamId): Promise<TeamState> {
    await this.#provisionTeam(teamId)
    await this.#dispatchWorkers(teamId)
    return await this.#requireTeam(teamId)
  }

  async #assertWorktreesReady(
    conversation: Conversation,
    groups: readonly {
      name: string
      agentId: Agent['id']
      worktreePolicy: TeamProposalConfig['groups'][number]['worktreePolicy']
    }[],
  ): Promise<void> {
    for (const group of groups) {
      if (group.worktreePolicy !== 'git-worktree') continue
      let sourceWorkDir = conversation.workDir
      if (sourceWorkDir === null) {
        const agent = await this.#deps.store.getAgentById(group.agentId)
        sourceWorkDir = agent?.workDir ?? null
      }
      if (sourceWorkDir === null) {
        throw new TeamServiceError(
          'team_worktree_not_ready',
          `工作组「${group.name}」需要独立 Git worktree，但当前对话和智能体都没有工作目录`,
          409,
        )
      }
      try {
        await inspectTeamRepository(sourceWorkDir)
      } catch (error) {
        throw new TeamServiceError(
          'team_worktree_not_ready',
          `工作组「${group.name}」需要独立 Git worktree，但${worktreeReadinessReason(error)}。` +
            `工作目录：${sourceWorkDir}`,
          409,
        )
      }
    }
  }

  async #provisionTeam(teamId: TeamId, bestEffort = false): Promise<void> {
    if (this.#closing) return
    await this.#serial(this.#teamQueues, `provision:${teamId}`, async () => {
      await this.#provisionTeamLocked(teamId, bestEffort)
    })
  }

  async #provisionTeamLocked(teamId: TeamId, bestEffort = false): Promise<void> {
    let state = await this.#requireTeam(teamId)
    if (!state.team || state.team.status !== 'active') return
    const teamTitle = state.team.title
    const leadConversation = await this.#deps.store.getConversation(state.proposal.leadConversationId)
    if (!leadConversation) {
      throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)
    }

    for (const member of state.members) {
      if (member.status === 'archived') continue
      const current = await this.#deps.store.getTeamState(teamId)
      if (!current) return
      const freshMember = current.members.find((candidate) => candidate.id === member.id)
      if (!freshMember || freshMember.status === 'archived') continue
      const group = current.groups.find((candidate) => candidate.id === freshMember.groupId)
      if (!group) throw new TeamServiceError('group_missing', '成员所属工作组不存在')
      const segment = current.segments.find((candidate) => candidate.id === freshMember.currentSegmentId)
      const needsWorktree = group.worktreePolicy === 'git-worktree'
      const segmentWorktree = segment === undefined
        ? null
        : segment.worktreeId === null
          ? null
          : current.worktrees.find((candidate) => candidate.id === segment.worktreeId) ?? null
      const aligned =
        segment?.status === 'ready' &&
        (needsWorktree
          ? segmentWorktree !== null &&
            segmentWorktree.status !== 'failed' &&
            segmentWorktree.status !== 'removed'
          : segment.worktreeId === null)
      if (aligned) continue
      if (segment?.status === 'ready' && freshMember.status === 'running') {
        throw new TeamServiceError(
          'member_running',
          `成员「${freshMember.displayName}」正在执行任务，不能在运行时切换工作区`,
          409,
        )
      }

      try {
        const agent = await this.#deps.store.getAgentById(freshMember.agentId)
        if (!agent) throw new TeamServiceError('agent_missing', `成员智能体不存在：${freshMember.agentId}`)

        let workDir: string
        let worktreeId: string | null = null
        if (group.worktreePolicy === 'git-worktree') {
          const sourceWorkDir = leadConversation.workDir ?? agent.workDir
          if (!sourceWorkDir) {
            throw new TeamServiceError(
              'team_worktree_not_ready',
              `工作组成员「${freshMember.displayName}」需要独立 Git worktree，但当前对话和智能体都没有工作目录`,
              409,
            )
          }
          const prior = current.worktrees.find((candidate) => candidate.memberId === freshMember.id)
          let worktree: TeamState['worktrees'][number]
          try {
            worktree = await ensureTeamWorktree({
              workRoot: this.#deps.workRoot,
              teamId: current.id,
              memberId: freshMember.id,
              sourceWorkDir,
              ...(prior ? { baseCommit: prior.baseCommit } : {}),
              now: this.#now(),
            })
          } catch (error) {
            if (error instanceof TeamWorktreeError) {
              throw new TeamServiceError(
                'team_worktree_not_ready',
                `工作组成员「${freshMember.displayName}」需要独立 Git worktree，但` +
                  `${worktreeReadinessReason(error)}。工作目录：${sourceWorkDir}`,
                409,
              )
            }
            throw error
          }
          const recorded = await this.#mutateTeam(teamId, (latest) => {
            const next = recordTeamWorktree(latest, worktree)
            return { state: next, value: next }
          })
          worktreeId = worktree.id
          workDir = worktree.path
          state = recorded
        } else {
          workDir = leadConversation.workDir ?? agent.workDir ??
            resolve(this.#deps.workRoot, `team-${hashId(`${current.id}:${freshMember.id}`)}`)
          await mkdir(workDir, { recursive: true })
        }

        const priorSegments = current.segments.filter(
          (candidate) => candidate.memberId === freshMember.id,
        )
        const generation = Math.max(0, ...priorSegments.map((candidate) => candidate.generation)) + 1
        const conversationId = (priorSegments.length === 0
          ? `conv-${hashId(`${current.id}:${freshMember.id}`)}`
          : `conv-${hashId(`${current.id}:${freshMember.id}:segment-${generation}`)}`) as ConversationId
        const existingConversation = await this.#deps.store.getConversation(conversationId)
        if (existingConversation) {
          if (
            existingConversation.agentId !== freshMember.agentId ||
            existingConversation.workspaceId !== current.workspaceId
          ) {
            throw new TeamServiceError(
              'member_conversation_conflict',
              `成员「${freshMember.displayName}」的确定性对话编号与现有对话冲突`,
            )
          }
          if (existingConversation.workDir && resolve(existingConversation.workDir) !== resolve(workDir)) {
            throw new TeamServiceError(
              'member_workdir_conflict',
              `成员「${freshMember.displayName}」的对话目录与已登记工作区不一致`,
            )
          }
        } else {
          const now = this.#now()
          const conversation: Conversation = {
            id: conversationId,
            workspaceId: current.workspaceId,
            agentId: freshMember.agentId,
            skillIds: [],
            title: `${freshMember.displayName} · ${current.team?.title ?? teamTitle}`.slice(0, 200),
            workDir,
            createdAt: now,
            updatedAt: now,
            lastTurnAt: null,
            lastSeenTerminalTurnId: null,
            pinnedAt: null,
            turnCount: 0,
          }
          await this.#deps.store.insertConversation(conversation)
        }

        await this.#mutateTeam(teamId, (latest) => {
          const next = activateTeamMember(latest, {
            memberId: freshMember.id,
            conversationId,
            workDir,
            worktreeId,
            now: this.#now(),
          })
          return { state: next, value: next }
        })
      } catch (error) {
        if (!bestEffort) throw error
        this.#deps.warn?.(
          `团队 ${teamId} 的成员 ${freshMember.id} 恢复准备失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    state = await this.#requireTeam(teamId)
    if (!state.team || state.team.status !== 'active') return
    for (const task of state.proposal.tasks) {
      const group = state.groups.find((candidate) => candidate.id === task.targetGroupId)
      if (!group) continue
      const clientMessageId = `proposal-task:${task.id}`
      const id = `msg-${hashId(`${teamId}:${clientMessageId}`)}` as TeamMessageId
      await this.#mutateTeam(teamId, (current) => {
        const next = enqueueTeamInstruction(current, {
          id,
          clientMessageId,
          sender: { kind: 'lead' },
          recipient: { kind: 'group', groupId: task.targetGroupId },
          body: task.instruction,
          delivery: task.delivery,
          summary: task.title,
          taskAccess: task.access,
          now: this.#now(),
        })
        return { state: next, value: next }
      })
    }
  }

  async #dispatchWorkers(teamId: TeamId): Promise<void> {
    if (this.#endingTeams.has(teamId) || this.#closing) return
    await this.#serial(this.#teamQueues, `dispatch-worker:${teamId}`, async () => {
      const attempted = new Set<TeamMessageId>()
      for (;;) {
        const state = await this.#deps.store.getTeamState(teamId)
        if (!state?.team || state.team.status !== 'active' || this.#endingTeams.has(teamId) || this.#closing) return
        const queued = state.messages
          .filter(
            (message) =>
              message.messageKind === 'instruction' &&
              message.state === 'queued' &&
              message.recipient.kind !== 'lead',
          )
          .sort((left, right) => left.queuePosition - right.queuePosition || left.id.localeCompare(right.id))
        // 某个工作组并发满只应等待该组，不能把后面其他组可执行的任务一起堵住。
        const message = queued.find((candidate) => !attempted.has(candidate.id))
        if (!message) return
        attempted.add(message.id)

        const candidate = await this.#availableTeamRunId(teamId, message.id, message.revision)
        if (candidate.activeRun) {
          this.#deps.warn?.(
            `团队 ${teamId} 的任务 ${message.id} 已由活跃 Run ${candidate.runId} 接手，跳过重复派发`,
          )
          continue
        }
        const runId = candidate.runId

        const claim = await this.#claimWorkerMessage(teamId, message.id, runId)
        if (!claim) continue
        if (claim.kind === 'waiting') continue

        const claimed = claim
        try {
          const request = await this.#workerRunRequest(claimed.state, claimed.messageId, claimed.memberId, claimed.segmentId, claimed.runId)
          const outcome = await this.#deps.submitRun(request, 'team', {
            teamSource: {
              origin: {
                kind: 'team',
                teamId,
                messageId: claimed.messageId,
                messageKind: 'instruction',
                sender: { kind: 'lead' },
                recipient: message.recipient,
                outcome: null,
                reportId: null,
              },
              teamMessageId: claimed.messageId,
              executionProfileRevisionId: requestExecutionProfileId(claimed.state, claimed.segmentId),
            },
          })
          if (outcome.kind === 'rejected') {
            await this.#mutateTeam(teamId, (current) => {
              if (!current.messages.some((candidate) => candidate.id === claimed.messageId && candidate.acceptedRunId === runId)) {
                return { state: current, value: current }
              }
              const next = requeueClaimedTeamMessage(current, {
                messageId: claimed.messageId,
                runId,
                reason: `执行容量暂满，稍后自动重试（${outcome.retryAfterMs}ms）`,
                now: this.#now(),
              })
              return { state: next, value: next }
            })
            // 这一项被容量拒绝后先留在队列里；同一次扫描仍应尝试其他工作组，
            // 不能因为一个组暂时满额就把整支团队的派发停住。
            continue
          }
        } catch (error) {
          const lookup = await this.#runAfterSubmitFailure(runId)
          if (lookup.kind === 'missing') {
            await this.#mutateTeam(teamId, (current) => {
              if (!current.messages.some((candidate) => candidate.id === claimed.messageId && candidate.acceptedRunId === runId)) {
                return { state: current, value: current }
              }
              const next = requeueClaimedTeamMessage(current, {
                messageId: claimed.messageId,
                runId,
                reason: `提交失败，已重新排队：${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
                now: this.#now(),
              })
              return { state: next, value: next }
            })
          } else if (lookup.kind === 'found' && isTerminalRunStatus(lookup.run.status)) {
            await this.#settleWorkerRun(teamId, lookup.run.id, lookup.run.status)
            await this.#dispatchLead(teamId)
          } else if (lookup.kind === 'found') {
            this.#deps.warn?.(
              `团队 ${teamId} 的任务 ${claimed.messageId} 提交返回异常，但 Run ${runId} 已创建并保持 ${lookup.run.status}；不会重复派发`,
            )
          } else {
            await this.#markDeliveryUnknown(
              teamId,
              claimed.messageId,
              runId,
              `提交返回异常，且暂时无法核对 Run：${error instanceof Error ? error.message : String(error)}`,
            )
            this.#deps.warn?.(
              `团队 ${teamId} 的任务 ${claimed.messageId} 提交返回异常，且暂时无法核对 Run ${runId}；已标记为投递结果未知，绝不自动重投`,
            )
          }
          this.#deps.warn?.(
            `团队 ${teamId} 派发任务 ${claimed.messageId} 失败：${error instanceof Error ? error.message : String(error)}`,
          )
          continue
        }
      }
    })
  }

  async #dispatchLead(teamId: TeamId): Promise<void> {
    if (this.#endingTeams.has(teamId) || this.#closing) return
    let dispatchNext = false
    await this.#serial(this.#teamQueues, `dispatch-lead:${teamId}`, async () => {
      const state = await this.#deps.store.getTeamState(teamId)
      if (!state?.team || state.team.status !== 'active' || this.#endingTeams.has(teamId) || this.#closing) return
      const conversationId = state.team.leadConversationId
      // Lead 对话同一时刻只能有一条活跃 Run；普通聊天正在跑时，团队消息继续排队。
      const active = await this.#conversationHasActiveRun(conversationId)
      if (active) return
      const message = state.messages
        .filter(
          (candidate) =>
            candidate.recipient.kind === 'lead' &&
            candidate.state === 'queued' &&
            candidate.messageKind !== 'instruction',
        )
        .sort((left, right) => left.queuePosition - right.queuePosition || left.id.localeCompare(right.id))[0]
      if (!message) return

      const candidate = await this.#availableTeamRunId(teamId, message.id, message.revision)
      if (candidate.activeRun) {
        await this.#bindLeadRunToTurn(teamId, message.id, candidate.runId)
        this.#deps.warn?.(
          `团队 ${teamId} 的负责人消息 ${message.id} 已由活跃 Run ${candidate.runId} 接手，跳过重复派发`,
        )
        return
      }
      const runId = candidate.runId
      const claim = await this.#mutateTeam(teamId, (current) => {
        const target = current.messages.find((candidate) => candidate.id === message.id)
        if (!target || target.state !== 'queued') return { state: current, value: current }
        const next = acceptLeadTeamMessage(current, {
          messageId: message.id,
          runId,
          now: this.#now(),
        })
        return { state: next, value: next }
      })
      const accepted = claim.messages.find((candidate) => candidate.id === message.id)
      if (!accepted || accepted.acceptedRunId !== runId) return

      try {
        const request = await this.#leadTeamRunRequest(state, message, runId)
        const outcome = await this.#deps.submitRun(request, 'team', {
          teamSource: {
            origin: {
              kind: 'team',
              teamId,
              messageId: message.id,
              messageKind: message.messageKind,
              sender: message.sender,
              recipient: message.recipient,
              outcome: message.outcome,
              reportId: message.reportId,
            },
            teamMessageId: message.id,
            executionProfileRevisionId: null,
          },
        })
        if (outcome.kind !== 'rejected') {
          await this.#bindLeadRunToTurn(teamId, message.id, runId)
        }
        if (outcome.kind === 'rejected') {
          await this.#mutateTeam(teamId, (current) => {
            if (!current.messages.some((candidate) => candidate.id === message.id && candidate.acceptedRunId === runId)) {
              return { state: current, value: current }
            }
            const next = requeueLeadTeamMessage(current, {
              messageId: message.id,
              runId,
              reason: `执行容量暂满，稍后自动重试（${outcome.retryAfterMs}ms）`,
              now: this.#now(),
            })
            return { state: next, value: next }
          })
        }
      } catch (error) {
        const lookup = await this.#runAfterSubmitFailure(runId)
        if (lookup.kind === 'missing') {
          await this.#mutateTeam(teamId, (current) => {
            if (!current.messages.some((candidate) => candidate.id === message.id && candidate.acceptedRunId === runId)) {
              return { state: current, value: current }
            }
            const next = requeueLeadTeamMessage(current, {
              messageId: message.id,
              runId,
              reason: `提交失败，已重新排队：${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
              now: this.#now(),
            })
            return { state: next, value: next }
          })
        } else if (lookup.kind === 'found' && isTerminalRunStatus(lookup.run.status)) {
          await this.#bindLeadRunToTurn(teamId, message.id, runId)
          dispatchNext = true
          this.#deps.warn?.(
            `团队 ${teamId} 的负责人消息 ${message.id} 提交返回异常，但 Run ${runId} 已终态（${lookup.run.status}）；继续派发下一条`,
          )
        } else if (lookup.kind === 'found') {
          await this.#bindLeadRunToTurn(teamId, message.id, runId)
          this.#deps.warn?.(
            `团队 ${teamId} 的负责人消息 ${message.id} 提交返回异常，但 Run ${runId} 已存在（${lookup.run.status}）；不会重复派发`,
          )
        } else {
          await this.#markDeliveryUnknown(
            teamId,
            message.id,
            runId,
            `提交返回异常，且暂时无法核对 Run：${error instanceof Error ? error.message : String(error)}`,
          )
          this.#deps.warn?.(
            `团队 ${teamId} 的负责人消息 ${message.id} 提交返回异常，且暂时无法核对 Run ${runId}；已标记为投递结果未知，绝不自动重投`,
          )
        }
      }
    })
    if (dispatchNext) await this.#dispatchLead(teamId)
  }

  async #markDeliveryUnknown(
    teamId: TeamId,
    messageId: TeamMessageId,
    runId: RunId,
    reason: string,
  ): Promise<void> {
    await this.#mutateTeam(teamId, (current) => {
      const target = current.messages.find(
        (candidate) => candidate.id === messageId && candidate.acceptedRunId === runId,
      )
      if (!target || target.state !== 'accepted') return { state: current, value: current }
      const next = markTeamMessageDeliveryUnknown(current, {
        messageId,
        runId,
        reason,
        now: this.#now(),
      })
      return { state: next, value: next }
    })
  }

  async #availableTeamRunId(
    teamId: TeamId,
    messageId: TeamMessageId,
    startAttempt: number,
  ): Promise<{ runId: RunId; activeRun: Run | null }> {
    for (let attempt = Math.max(1, startAttempt); attempt < Math.max(1, startAttempt) + 100; attempt += 1) {
      const runId = teamRunId(teamId, messageId, attempt)
      const existing = await this.#deps.store.getRun(runId)
      if (!existing) return { runId, activeRun: null }
      if (!isTerminalRunStatus(existing.status)) return { runId, activeRun: existing }
    }
    throw new TeamServiceError('team_run_id_exhausted', `任务 ${messageId} 无法分配新的 Run 编号`)
  }

  async #runAfterSubmitFailure(
    runId: RunId,
  ): Promise<{ kind: 'missing' } | { kind: 'found'; run: Run } | { kind: 'unknown' }> {
    try {
      const run = await this.#deps.store.getRun(runId)
      return run === null ? { kind: 'missing' } : { kind: 'found', run }
    } catch (error) {
      this.#deps.warn?.(
        `提交异常后无法查询 Run ${runId} 是否已创建：${error instanceof Error ? error.message : String(error)}；标记为投递结果未知，绝不盲目重投`,
      )
      return { kind: 'unknown' }
    }
  }

  async #prepareWorkerRun(run: Run, messageId: TeamMessageId): Promise<TeamPreparedRun | null> {
    const source = run.teamSource
    if (!source) return null
    const teamId = source.origin.teamId
    const state = await this.#requireTeam(teamId)
    if (!state.team) {
      throw new TeamServiceError('team_not_active', `Run ${run.id} 不属于已确认的协作团队`)
    }
    const message = state.messages.find(
      (candidate) =>
        candidate.id === messageId &&
        candidate.state === 'accepted' &&
        candidate.acceptedRunId === run.id,
    )
    if (!message || !message.acceptedSegmentId) {
      throw new TeamServiceError('team_claim_mismatch', `Run ${run.id} 找不到可信的团队任务领取记录`)
    }
    const segment = state.segments.find((candidate) => candidate.id === message.acceptedSegmentId)
    const member = state.members.find((candidate) => candidate.id === segment?.memberId)
    if (!segment || !member || member.status === 'archived') {
      throw new TeamServiceError('team_member_missing', `Run ${run.id} 对应的团队成员不存在`)
    }
    const token = this.tokens.issue({
      kind: 'worker',
      workspaceId: state.workspaceId,
      teamId,
      memberId: member.id,
      segmentId: segment.id,
      runId: run.id,
    })
    const access = message.taskAccess ??
      state.groups.find((candidate) => candidate.id === member.groupId)?.access ??
      'read-only'
    try {
      const config = await this.#writeMcpConfig(token.token, run.id)
      const runtimePermissionMode = runtimePermissionModeFor(state.team.workerPermissionMode)
      const envelope = renderTeamEnvelope({
        origin: source.origin,
        replyToMessageId: message.replyToMessageId,
        correlationId: message.correlationId,
        body: message.body,
        bodyFormat: message.bodyFormat,
        delivery: message.requestedDelivery,
      })
      return {
        team: { role: 'worker', readOnly: access === 'read-only' },
        prompt: envelope,
        env: {},
        managedAppend: ['--strict-mcp-config', '--mcp-config', config.path],
        ...(runtimePermissionMode === undefined
          ? {}
          : { runtimePermissionMode }),
        ...(access === 'read-only'
          ? { sharedReadOnly: true, sandbox: { mode: 'read-only' as const } }
          : {}),
        cleanup: config.cleanup,
      }
    } catch (error) {
      this.tokens.revokeToken(token.token)
      throw error
    }
  }

  async #prepareLeadTeamRun(run: Run, messageId: TeamMessageId): Promise<TeamPreparedRun | null> {
    const source = run.teamSource
    if (!source) return null
    const state = await this.#requireTeam(source.origin.teamId)
    const message = state.messages.find(
      (candidate) =>
        candidate.id === messageId &&
        candidate.recipient.kind === 'lead' &&
        candidate.state === 'accepted' &&
        candidate.acceptedRunId === run.id,
    )
    if (!message || !state.team) {
      throw new TeamServiceError('lead_claim_mismatch', `Run ${run.id} 找不到可信的负责人消息领取记录`)
    }
    await this.#bindLeadRunToTurn(state.id, messageId, run.id)
    const token = this.tokens.issue({
      kind: 'lead',
      workspaceId: state.workspaceId,
      conversationId: state.team.leadConversationId,
      runId: run.id,
      teamId: state.id,
    })
    try {
      const config = await this.#writeMcpConfig(token.token, run.id)
      return {
        team: { role: 'lead' },
        prompt: renderTeamEnvelope({
          origin: source.origin,
          replyToMessageId: message.replyToMessageId,
          correlationId: message.correlationId,
          body: message.body,
          bodyFormat: message.bodyFormat,
          delivery: message.requestedDelivery,
        }),
        env: {},
        managedAppend: ['--strict-mcp-config', '--mcp-config', config.path],
        cleanup: config.cleanup,
      }
    } catch (error) {
      this.tokens.revokeToken(token.token)
      throw error
    }
  }

  async #prepareOrdinaryLeadRun(run: Run, conversationId: ConversationId): Promise<TeamPreparedRun | null> {
    const conversation = await this.#deps.store.getConversation(conversationId)
    if (!conversation || conversation.workspaceId !== run.workspaceId) return null
    if (conversation.collaboration !== true) return null
    const agent = await this.#deps.store.getAgentById(run.agentId)
    if (!agent || agent.id !== conversation.agentId) return null
    if ((await this.#effectiveRuntimeKey(agent)) !== 'claude') return null
    const state = await this.#leadStateForConversation(conversation)
    const token = this.tokens.issue({
      kind: 'lead',
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      runId: run.id,
      teamId: state?.team?.status === 'active' || state?.proposal.status === 'pending'
        ? state.id
        : null,
    })
    try {
      const config = await this.#writeMcpConfig(token.token, run.id)
      return {
        team: { role: 'lead' },
        prompt: null,
        env: {},
        managedAppend: ['--strict-mcp-config', '--mcp-config', config.path],
        cleanup: config.cleanup,
      }
    } catch (error) {
      this.tokens.revokeToken(token.token)
      throw error
    }
  }

  async #workerRunRequest(
    state: TeamState,
    messageId: TeamMessageId,
    memberId: TeamMemberId,
    segmentId: TeamState['segments'][number]['id'],
    runId: RunId,
  ): Promise<SubmitRunRequest> {
    const message = state.messages.find((candidate) => candidate.id === messageId)
    const member = state.members.find((candidate) => candidate.id === memberId)
    const segment = state.segments.find((candidate) => candidate.id === segmentId)
    if (!message || !member || !segment) {
      throw new TeamServiceError('team_claim_mismatch', '团队任务领取记录不完整')
    }
    const agent = await this.#deps.store.getAgentById(member.agentId)
    if (!agent) throw new TeamServiceError('agent_missing', `成员智能体不存在：${member.agentId}`)
    const conversation = await this.#deps.store.getConversation(segment.conversationId)
    const previous = await this.#lastResumableWorkerRun(
      state.workspaceId,
      agent.id,
      segment.conversationId,
      state.id,
    )
    return {
      runId,
      kind: 'execute',
      agentRef: {
        id: agent.id,
        name: agent.name,
        instructions: effectiveInstructions(agent),
      },
      skills: await loadInjectableSkills(storeOf(this.#deps), skillSourcesOfAgent(agent, conversation?.skillIds ?? [])),
      subject: { type: 'conversation', id: segment.conversationId },
      prompt: message.body,
      workDir: segment.workDir,
      limits: { maxTurns: null, timeoutMs: null },
      ...(previous ? { resumeFromRunId: previous.id } : {}),
    }
  }

  async #leadTeamRunRequest(state: TeamState, message: TeamMessage, runId: RunId): Promise<SubmitRunRequest> {
    const conversation = await this.#deps.store.getConversation(state.proposal.leadConversationId)
    if (!conversation) throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)
    const agent = await this.#deps.store.getAgentById(conversation.agentId)
    if (!agent) throw new TeamServiceError('agent_missing', 'Lead 智能体不存在', 404)
    const previous = await this.#lastResumableWorkerRun(
      state.workspaceId,
      agent.id,
      state.proposal.leadConversationId,
      state.id,
    )
    return {
      runId,
      kind: 'execute',
      agentRef: {
        id: agent.id,
        name: agent.name,
        instructions: effectiveInstructions(agent),
      },
      skills: await loadInjectableSkills(storeOf(this.#deps), skillSourcesOfAgent(agent, conversation.skillIds ?? [])),
      subject: { type: 'conversation', id: state.proposal.leadConversationId },
      prompt: message.body,
      workDir: conversation.workDir ?? resolve(this.#deps.workRoot, `chat-${state.proposal.leadConversationId}`),
      limits: { maxTurns: null, timeoutMs: null },
      ...(previous ? { resumeFromRunId: previous.id } : {}),
    }
  }

  async #lastResumableWorkerRun(
    workspaceId: WorkspaceId,
    agentId: Agent['id'],
    conversationId: ConversationId,
    teamId: TeamId | null = null,
  ): Promise<Run | null> {
    const page = await this.#deps.store.listRuns({
      workspaceId,
      agentId,
      limit: 500,
      order: 'desc',
    })
    return page.items.find(
      (candidate) =>
        candidate.subject.type === 'conversation' &&
        candidate.subject.id === conversationId &&
        candidate.sessionId !== null &&
        candidate.sessionId !== '' &&
        (candidate.teamSource === undefined || candidate.teamSource.origin.teamId === teamId),
    ) ?? null
  }

  async #mirrorTeamMessages(teamId: TeamId): Promise<void> {
    const state = await this.#deps.store.getTeamState(teamId)
    if (!state) return
    const conversationId = state.proposal.leadConversationId
    await this.withConversationWrite(conversationId, async () => {
      const latest = await this.#deps.store.getTeamState(teamId)
      if (!latest) return
      const turns = await this.#deps.store.listChatTurns(conversationId)
      const seen = new Set(
        turns
          .map((turn) => (turn.origin.kind === 'team' ? turn.origin.messageId as string : null))
          .filter((messageId): messageId is string => messageId !== null),
      )
      let seq = turns.reduce((max, turn) => Math.max(max, turn.seq), 0)
      for (const message of latest.messages) {
        if (seen.has(message.id)) continue
        seq += 1
        const turn: ChatTurn = {
          id: `team-turn-${hashId(`${latest.id}:${message.id}`)}` as ChatTurn['id'],
          workspaceId: latest.workspaceId,
          conversationId,
          seq,
          origin: {
            kind: 'team',
            teamId: latest.id,
            messageId: message.id,
            messageKind: message.messageKind,
            sender: message.sender,
            recipient: message.recipient,
            outcome: message.outcome,
            reportId: message.reportId,
          },
          teamMessageId: message.id,
          runId: null,
          createdAt: message.createdAt,
          error: null,
        }
        await this.#deps.store.insertChatTurn(turn)
        seen.add(message.id)
      }
      if (seq > turns.reduce((max, turn) => Math.max(max, turn.seq), 0)) {
        const conversation = await this.#deps.store.getConversation(conversationId)
        if (conversation) {
          const now = this.#now()
          await this.#deps.store.updateConversation(conversationId, {
            lastTurnAt: now,
            updatedAt: now,
            turnCount: seq,
          })
        }
      }
    })
  }

  async #bindLeadRunToTurn(teamId: TeamId, messageId: TeamMessageId, runId: RunId): Promise<void> {
    try {
      const state = await this.#deps.store.getTeamState(teamId)
      if (!state) return
      const message = state.messages.find(
        (candidate) =>
          candidate.id === messageId &&
          candidate.recipient.kind === 'lead' &&
          candidate.state === 'accepted' &&
          candidate.acceptedRunId === runId,
      )
      if (!message) return
      const conversationId = state.proposal.leadConversationId
      await this.#mirrorTeamMessages(teamId)
      await this.withConversationWrite(conversationId, async () => {
        const turns = await this.#deps.store.listChatTurns(conversationId)
        const turn = turns.find(
          (candidate) =>
            candidate.origin.kind === 'team' && candidate.origin.messageId === messageId,
        )
        if (!turn || turn.runId === runId) return
        await this.#deps.store.insertChatTurn({ ...turn, runId })
      })
    } catch (error) {
      this.#deps.warn?.(
        `团队 ${teamId} 的负责人消息 ${messageId} 无法关联到聊天轮次 ${runId}：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async #writeMcpConfig(token: string, runId: RunId): Promise<{ path: string; cleanup: () => Promise<void> }> {
    const daemonUrl = await this.#deps.daemonUrl()
    const invocation = await this.#mcpInvocation()
    const root = this.#deps.teamMcpConfigRoot
    await mkdir(root, { recursive: true, mode: 0o700 })
    const dir = await mkdtemp(join(root, `run-${hashId(runId)}-`))
    await chmod(dir, 0o700)
    const path = join(dir, 'mcp.json')
    const config = {
      mcpServers: {
        agentdeck: {
          command: invocation.command,
          args: [...invocation.args, '--daemon-url', daemonUrl],
          env: { AGENTDECK_TEAM_TOKEN: token },
        },
      },
    }
    await writeFile(path, JSON.stringify(config), { encoding: 'utf8', mode: 0o600 })
    await chmod(path, 0o600)
    let cleaned = false
    return {
      path,
      cleanup: async () => {
        if (cleaned) return
        cleaned = true
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      },
    }
  }

  async #cleanupStaleMcpConfigs(): Promise<void> {
    const root = this.#deps.teamMcpConfigRoot
    let entries: string[]
    try {
      entries = await readdir(root)
    } catch {
      return
    }
    await Promise.all(entries.map((entry) => rm(join(root, entry), { recursive: true, force: true }).catch(() => undefined)))
  }

  async #mcpInvocation(): Promise<TeamMcpInvocation> {
    if (this.#deps.mcpInvocation) return await this.#deps.mcpInvocation()
    const current = process.argv[1]
    if (current) {
      const sibling = resolve(dirname(current), 'agentdeck-mcp.mjs')
      if (await pathExists(sibling)) return { command: process.execPath, args: [sibling] }
    }
    const entry = repoFile('apps/mcp/src/cli.ts')
    if (!(await pathExists(entry))) {
      throw new TeamServiceError(
        'mcp_entry_missing',
        `找不到 AgentDeck MCP 入口：${entry}`,
        500,
      )
    }
    const shim = repoFile('scripts/node-entry.mjs')
    const args = (await pathExists(shim)) ? [shim, entry] : [entry]
    return { command: process.execPath, args }
  }

  async #mutateTeam<T>(
    teamId: TeamId,
    mutate: (state: TeamState) => { state: TeamState; value: T },
  ): Promise<T> {
    return await this.#serial(this.#teamQueues, `state:${teamId}`, async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const state = await this.#requireTeam(teamId)
        const outcome = mutate(state)
        if (outcome.state === state || outcome.state.revision === state.revision) return outcome.value
        if (await this.#deps.store.updateTeamState(teamId, state.revision, outcome.state)) {
          return outcome.value
        }
      }
      throw new TeamServiceError('team_state_busy', '团队状态被并发更新，稍后重试')
    })
  }

  async #claimWorkerMessage(
    teamId: TeamId,
    messageId: TeamMessageId,
    runId: RunId,
  ): Promise<ReturnType<typeof claimTeamMessage> | null> {
    return await this.#mutateTeam(teamId, (current) => {
      const target = current.messages.find((candidate) => candidate.id === messageId)
      if (!target || target.state !== 'queued') return { state: current, value: null }
      const outcome = claimTeamMessage(current, { messageId, runId, now: this.#now() })
      return outcome.kind === 'waiting' && !outcome.changed
        ? { state: current, value: outcome }
        : { state: outcome.state, value: outcome }
    })
  }

  async #requireTeam(teamId: TeamId): Promise<TeamState> {
    const state = await this.#deps.store.getTeamState(teamId)
    if (!state || (this.#deps.workspaceId !== undefined && state.workspaceId !== this.#deps.workspaceId)) {
      throw new TeamServiceError('team_missing', `团队不存在：${teamId}`, 404)
    }
    return state
  }

  async #leadState(identity: LeadTeamTokenIdentity, requestedTeamId: TeamId | null): Promise<TeamState | null> {
    if (identity.teamId) {
      const bound = await this.getTeam(identity.teamId)
      if (bound && bound.proposal.leadConversationId === identity.conversationId) return bound
    }
    if (requestedTeamId) {
      const requested = await this.getTeam(requestedTeamId)
      if (requested && requested.proposal.leadConversationId === identity.conversationId) return requested
      return null
    }
    const conversation = await this.#deps.store.getConversation(identity.conversationId)
    if (!conversation) return null
    return await this.#leadStateForConversation(conversation)
  }

  async #leadStateForConversation(conversation: Conversation): Promise<TeamState | null> {
    const states = await this.listConversationTeams(conversation.id)
    return (
      [...states].reverse().find((state) => state.team?.status === 'active') ??
      [...states].reverse().find((state) => state.proposal.status === 'pending') ??
      null
    )
  }

  async #assertLead(identity: LeadTeamTokenIdentity): Promise<void> {
    await this.#assertRunActive(identity.runId)
    const run = await this.#deps.store.getRun(identity.runId)
    if (
      !run ||
      run.agentId === undefined ||
      run.workspaceId !== identity.workspaceId ||
      run.subject.type !== 'conversation' ||
      run.subject.id !== identity.conversationId
    ) {
      throw new TeamServiceError('lead_run_mismatch', '团队凭据与当前负责人对话不匹配', 403)
    }
    const conversation = await this.#deps.store.getConversation(identity.conversationId)
    if (!conversation || conversation.collaboration !== true) {
      throw new TeamServiceError('collaboration_required', '只有协作对话可以使用协作工具', 403)
    }
    if (run.agentId !== conversation.agentId) {
      throw new TeamServiceError('lead_run_mismatch', '团队凭据与当前负责人对话不匹配', 403)
    }
  }

  #assertLeadOwns(identity: LeadTeamTokenIdentity, state: TeamState): void {
    if (
      state.workspaceId !== identity.workspaceId ||
      state.proposal.leadConversationId !== identity.conversationId
    ) {
      throw new TeamServiceError('team_forbidden', '当前 Lead 不能操作其他对话的团队', 403)
    }
  }

  async #teamRunRole(run: Run): Promise<'lead' | 'worker' | null> {
    if (!run.teamSource) return null
    const state = await this.#deps.store.getTeamState(run.teamSource.origin.teamId)
    const message = state?.messages.find(
      (candidate) =>
        candidate.id === run.teamSource!.teamMessageId &&
        candidate.acceptedRunId === run.id,
    )
    if (!message) return null
    return message.recipient.kind === 'lead' ? 'lead' : 'worker'
  }

  async #assertRunActive(runId: RunId): Promise<Run> {
    const run = await this.#deps.store.getRun(runId)
    if (!run) throw new TeamServiceError('run_missing', '团队凭据对应的 Run 不存在', 401)
    if (isTerminalRunStatus(run.status)) {
      throw new TeamServiceError('run_finished', '团队凭据对应的 Run 已经结束', 401)
    }
    return run
  }

  #assertWorkerIdentity(state: TeamState, identity: WorkerTeamTokenIdentity): void {
    const message = state.messages.find(
      (candidate) =>
        candidate.state === 'accepted' &&
        candidate.acceptedRunId === identity.runId &&
        candidate.acceptedSegmentId === identity.segmentId &&
        candidate.recipient.kind !== 'lead',
    )
    if (
      state.id !== identity.teamId ||
      state.workspaceId !== identity.workspaceId ||
      !message ||
      !state.segments.some(
        (segment) =>
          segment.id === identity.segmentId &&
          segment.memberId === identity.memberId &&
          segment.status === 'ready',
      )
    ) {
      throw new TeamServiceError('worker_forbidden', 'Worker 凭据与当前任务不匹配', 403)
    }
  }

  async #conversationHasActiveRun(conversationId: ConversationId): Promise<boolean> {
    const conversation = await this.#deps.store.getConversation(conversationId)
    if (!conversation) return false
    const summaries = await this.#deps.store.listConversationRunSummaries(conversation.workspaceId)
    return summaries.some((summary) => summary.conversationId === conversationId && summary.running)
  }

  async #workspaceOf(identity: TeamTokenIdentity): Promise<WorkspaceId> {
    if (identity.kind === 'worker') return identity.workspaceId
    return identity.workspaceId
  }

  #assertAcceptingWork(): void {
    if (this.#closing) {
      throw new TeamServiceError('team_service_closing', '服务正在关闭，暂不接受新的协作操作', 503)
    }
  }

  #assertTokenWorkspace(identity: TeamTokenIdentity): void {
    if (this.#deps.workspaceId !== undefined && identity.workspaceId !== this.#deps.workspaceId) {
      throw new TeamServiceError('team_unit_forbidden', '团队凭据不属于当前工作区', 403)
    }
  }

  async #effectiveRuntimeKey(agent: Agent): Promise<string> {
    let key = agent.runtimeKey ?? 'default'
    if (key === 'default') {
      const workspace = await this.#deps.store.getWorkspace(agent.workspaceId)
      const configured = workspace?.defaultRuntimeKey?.trim() ?? ''
      key = configured || this.#deps.defaultRuntimeKey
    }
    return key
  }

  async #changeAgents(
    state: TeamState,
    change: Pick<TeamChange, 'groups' | 'members'>,
  ): Promise<ApproveTeamChangeInput['agents']> {
    const conversation = await this.#deps.store.getConversation(state.proposal.leadConversationId)
    if (!conversation) throw new TeamServiceError('conversation_missing', 'Lead 对话不存在', 404)
    const agentIds = new Set<string>()
    for (const group of change.groups) agentIds.add(group.agentId)
    for (const member of change.members) agentIds.add(member.agentId)
    const agents: Record<string, ApproveTeamChangeInput['agents'][string]> = {}
    for (const agentId of agentIds) {
      const agent = await this.#deps.store.getAgentById(agentId as Agent['id'])
      if (!agent || agent.workspaceId !== state.workspaceId) {
        throw new TeamServiceError('agent_missing', `智能体不存在：${agentId}`, 400)
      }
      if (!canJoinTeam(agent)) {
        throw new TeamServiceError(
          'agent_cannot_be_member',
          `智能体「${agent.name}」没有「协作成员」入口`,
          400,
        )
      }
      const runtimeKey = await this.#effectiveRuntimeKey(agent)
      if (!isTeamRuntimeSupported(runtimeKey)) {
        throw new TeamServiceError(
          'team_runtime_unsupported',
          `智能体「${agent.name}」使用的 runtime「${runtimeKey}」暂不支持协作；一期只支持 Claude`,
          400,
        )
      }
      agents[agentId] = {
        id: agent.id,
        name: agent.name,
        runtimeKey,
        model: agent.model,
        workDir: conversation.workDir ?? agent.workDir,
        teamMemberEnabled: true,
      }
    }
    return agents
  }

  #instructionTargetGroup(
    state: TeamState,
    recipient: SendTeamInstructionRequest['recipient'],
  ): TeamState['groups'][number] | null {
    if (recipient.kind === 'group') {
      return state.groups.find((group) => group.id === recipient.groupId) ?? null
    }
    const member = state.members.find((candidate) => candidate.id === recipient.memberId)
    if (!member?.groupId) return null
    return state.groups.find((group) => group.id === member.groupId) ?? null
  }

  #defaultReplyRecipient(
    state: TeamState,
    requested: SendTeamInstructionRequest['recipient'],
    replyToMessageId?: TeamMessageId,
  ): SendTeamInstructionRequest['recipient'] {
    if (requested.kind === 'member' || replyToMessageId === undefined) return requested
    const replied = state.messages.find((candidate) => candidate.id === replyToMessageId)
    if (!replied?.acceptedSegmentId) return requested
    const segment = state.segments.find((candidate) => candidate.id === replied.acceptedSegmentId)
    if (!segment) return requested
    const member = state.members.find((candidate) => candidate.id === segment.memberId && candidate.archivedAt === null)
    return member ? { kind: 'member', memberId: member.id } : requested
  }

  #receipt(state: TeamState, message: TeamMessage | undefined): TeamActionReceipt {
    if (!message) {
      return { teamId: state.id, state: state.team?.status === 'active' ? 'queued' : 'completed' }
    }
    const outcome = message.state === 'accepted'
      ? state.members.find(
          (member) => member.id === state.segments.find((segment) => segment.id === message.acceptedSegmentId)?.memberId,
        )?.status === 'running'
        ? 'running'
        : 'accepted'
      : message.state === 'failed'
        ? 'failed'
        : message.state === 'cancelled'
          ? 'cancelled'
          : message.recipient.kind === 'lead'
            ? 'queued'
            : 'waiting'
    return {
      teamId: state.id,
      state: outcome,
      messageId: message.id,
      ...(message.acceptedRunId ? { runId: message.acceptedRunId } : {}),
      ...(message.reportId ? { reportId: message.reportId } : {}),
      ...(message.queuePosition > 0 ? { queuePosition: message.queuePosition } : {}),
      queueReason: message.queueReason ?? null,
    }
  }

  async #serial<T>(
    map: Map<string, Promise<void>>,
    key: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = map.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const tail = previous.catch(() => undefined).then(() => gate)
    map.set(key, tail)
    await previous.catch(() => undefined)
    try {
      return await work()
    } finally {
      release()
      if (map.get(key) === tail) map.delete(key)
    }
  }
}

export function teamRunId(teamId: TeamId, messageId: TeamMessageId, attempt = 1): RunId {
  return `teamrun-${hashId(`${teamId}:${messageId}:${attempt}`)}` as RunId
}

function hashId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`
}

function requestExecutionProfileId(
  state: TeamState,
  segmentId: TeamState['segments'][number]['id'],
): TeamState['profiles'][number]['id'] | null {
  return state.segments.find((segment) => segment.id === segmentId)?.profileRevisionId ?? null
}

function storeOf(deps: TeamServiceDeps): Store {
  return deps.store
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}
