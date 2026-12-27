import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  approveTeamChange,
  cancelTeam,
  confirmTeam,
  declineTeamChange,
  describeTeamParty,
  endTeam,
  fetchConversationTeams,
  fetchTeam,
  fetchTeamWorktreeReadiness,
  fetchTeamReport,
  latestEndedTeamState,
  makeTeamProposalReadOnly,
  pendingTeamChange,
  pendingTeamChanges,
  pendingTeamState,
  sendTeamInstruction,
  teamCompletedTaskCount,
  teamGroupName,
  teamGroupStats,
  teamGroupTasks,
  teamLeadReplyNeedsBinding,
  teamMemberLocation,
  teamMemberName,
  teamMemberQueueCount,
  teamMessageView,
  teamNeedsPolling,
  teamNeedsWorkspaceRecovery,
  teamPendingTaskCount,
  teamPartyKind,
  teamProposalDecisionSignature,
  teamQueueCount,
  teamRunningCount,
  teamTaskRootId,
  teamTaskThread,
  visibleTeamState,
  type TeamChange,
  type TeamMessage,
  type TeamState,
} from './team.ts'

function message(overrides: Partial<TeamMessage> = {}): TeamMessage {
  return {
    id: 'msg-1',
    teamId: 'team-1',
    sender: { kind: 'lead' },
    recipient: { kind: 'group', groupId: 'group-1' },
    messageKind: 'instruction',
    outcome: null,
    replyToMessageId: null,
    body: '实现登录页',
    summary: null,
    reportId: null,
    requestedDelivery: 'queue',
    state: 'queued',
    queuePosition: 1,
    queueReason: null,
    acceptedRunId: null,
    acceptedSegmentId: null,
    createdAt: 10,
    acceptedAt: null,
    cancelledAt: null,
    failedAt: null,
    ...overrides,
  }
}

function state(
  id: string,
  options: {
    proposalStatus?: 'pending' | 'confirmed' | 'cancelled'
    teamStatus?: 'active' | 'completed' | 'cancelled' | 'failed' | null
    createdAt?: number
    revision?: number
    changes?: TeamState['changes']
  } = {},
): TeamState {
  const proposalStatus = options.proposalStatus ?? 'pending'
  const teamStatus = options.teamStatus === undefined ? null : options.teamStatus
  return {
    id,
    workspaceId: 'workspace-1',
    revision: options.revision ?? 1,
    proposal: {
      id: `proposal-${id}`,
      teamId: id,
      leadConversationId: 'conversation-lead',
      leadAgentId: 'agent-lead',
      title: `协作 ${id}`,
      summary: '并行完成实现与验证',
      groups: [
        {
          id: `group-${id}`,
          name: '前端研发组',
          agentId: 'agent-frontend',
          memberCount: 2,
          concurrencyLimit: 1,
          access: 'write',
          worktreePolicy: 'git-worktree',
        },
      ],
      tasks: [],
      workerPermissionMode: 'inherit',
      maxConcurrentMembers: 2,
      status: proposalStatus,
      createdAt: options.createdAt ?? 1,
      confirmedAt: proposalStatus === 'confirmed' ? 2 : null,
      cancelledAt: proposalStatus === 'cancelled' ? 2 : null,
    },
    team:
      teamStatus === null
        ? null
        : {
            id,
            title: `协作 ${id}`,
            status: teamStatus,
            workerPermissionMode: 'inherit',
            softLimit: 2,
            hardLimit: 4,
            createdAt: 2,
            endedAt: null,
            endReason: null,
          },
    groups: [
      {
        id: `group-${id}`,
        name: '前端研发组',
        agentId: 'agent-frontend',
        capacity: 2,
        concurrencyLimit: 1,
        access: 'write',
        worktreePolicy: 'git-worktree',
      },
    ],
    members: [
      {
        id: `member-a-${id}`,
        agentId: 'agent-frontend',
        groupId: `group-${id}`,
        displayName: '前端研发 A',
        role: '实现',
        label: 'front-a',
        status: 'running',
        currentSegmentId: `segment-${id}`,
        queuePaused: false,
      },
      {
        id: `member-b-${id}`,
        agentId: 'agent-frontend',
        groupId: `group-${id}`,
        displayName: '前端研发 B',
        role: '实现',
        label: 'front-b',
        status: 'idle',
        currentSegmentId: null,
        queuePaused: false,
      },
    ],
    segments: [
      {
        id: `segment-${id}`,
        memberId: `member-a-${id}`,
        agentId: 'agent-frontend',
        conversationId: `conversation-member-${id}`,
        workDir: '/tmp/worktree',
        worktreeId: `worktree-${id}`,
        status: 'ready',
        createdAt: 3,
        retiredAt: null,
      },
    ],
    worktrees: [
      {
        id: `worktree-${id}`,
        memberId: `member-a-${id}`,
        repoRoot: '/tmp/repo',
        path: '/tmp/worktree',
        branch: 'team/agent-a',
        dirty: false,
        status: 'ready',
      },
    ],
    messages: [
      message({ id: `group-msg-${id}`, recipient: { kind: 'group', groupId: `group-${id}` } }),
      message({
        id: `member-msg-${id}`,
        recipient: { kind: 'member', memberId: `member-a-${id}` },
        state: 'held',
      }),
    ],
    reports: [],
    ...(options.changes === undefined ? {} : { changes: options.changes }),
  }
}

function change(
  id: string,
  status: 'pending' | 'approved' | 'declined' | 'cancelled',
): TeamChange {
  return {
    id,
    teamId: 'team',
    status,
    reason: '需要新增验证工作区',
    summary: '增加一个只读验证工作组',
    groups: [],
    groupPatches: [],
    members: [],
    instruction: null,
    createdAt: 10,
    resolvedAt: status === 'pending' ? null : 20,
  }
}

describe('团队状态的界面纯逻辑', () => {
  test('自动重试前能识别方案权限和分工是否发生变化', () => {
    const original = state('original', { proposalStatus: 'pending', teamStatus: null })
    const unchanged = {
      ...original,
      revision: original.revision + 1,
      proposal: { ...original.proposal },
    }
    assert.equal(
      teamProposalDecisionSignature(unchanged),
      teamProposalDecisionSignature(original),
    )

    const readOnly = {
      ...unchanged,
      proposal: {
        ...unchanged.proposal,
        groups: unchanged.proposal.groups.map((group) => ({
          ...group,
          access: 'read-only' as const,
          worktreePolicy: 'inherit' as const,
        })),
      },
    }
    assert.notEqual(
      teamProposalDecisionSignature(readOnly),
      teamProposalDecisionSignature(original),
    )
  })

  test('待确认方案不占用右侧协作栏，确认后才显示进行中的协作', () => {
    const pending = state('pending', { createdAt: 3 })
    const active = state('active', { proposalStatus: 'confirmed', teamStatus: 'active', createdAt: 1 })
    const history = state('history', { proposalStatus: 'confirmed', teamStatus: 'completed', createdAt: 2 })
    assert.equal(visibleTeamState([pending, history, active])?.id, 'active')
    assert.equal(visibleTeamState([pending, history]), null)
    assert.equal(visibleTeamState([pending]), null)
    assert.equal(visibleTeamState([history]), null)
    assert.equal(visibleTeamState([]), null)
    assert.equal(pendingTeamState([pending, history])?.id, 'pending')
    assert.equal(latestEndedTeamState([pending, history, active])?.id, 'history')
    assert.equal(latestEndedTeamState([pending, active]), null)
  })

  test('活动协作长时间停在准备中时提供重新处理入口，已就绪成员不会误报', () => {
    const active = state('active', {
      proposalStatus: 'confirmed',
      teamStatus: 'active',
      createdAt: 1,
    })
    active.team = { ...active.team!, createdAt: 1_000 }
    active.segments = []
    active.members = active.members.map((member) => ({
      ...member,
      status: 'provisioning',
      currentSegmentId: null,
    }))

    assert.equal(teamNeedsWorkspaceRecovery(active, 15_999), false)
    assert.equal(teamNeedsWorkspaceRecovery(active, 16_000), true)

    const readyMember = state('ready', {
      proposalStatus: 'confirmed',
      teamStatus: 'active',
    })
    readyMember.team = { ...readyMember.team!, createdAt: 1_000 }
    readyMember.members[0]!.status = 'provisioning'
    assert.equal(teamNeedsWorkspaceRecovery(readyMember, 20_000), false)

    const completed = state('completed', {
      proposalStatus: 'confirmed',
      teamStatus: 'completed',
    })
    assert.equal(teamNeedsWorkspaceRecovery(completed, 20_000), false)
  })

  test('只有尚未确认的方案进入时间线，并优先最新方案', () => {
    const older = state('older', { createdAt: 1 })
    const newer = state('newer', { createdAt: 2 })
    const confirmed = state('confirmed', { proposalStatus: 'confirmed', teamStatus: 'active' })
    assert.equal(pendingTeamState([older, confirmed, newer])?.id, 'newer')
    assert.equal(pendingTeamState([confirmed]), null)
  })

  test('待确认和活动团队需要轮询，已结束团队不再轮询', () => {
    assert.equal(teamNeedsPolling([state('pending')]), true)
    assert.equal(
      teamNeedsPolling([state('active', { proposalStatus: 'confirmed', teamStatus: 'active' })]),
      true,
    )
    assert.equal(
      teamNeedsPolling([state('done', { proposalStatus: 'confirmed', teamStatus: 'completed' })]),
      false,
    )
  })

  test('负责人回复尚未接入时间线时要求补刷新，绑定后停止', () => {
    const team = state('team', { proposalStatus: 'confirmed', teamStatus: 'active' })
    team.messages = [
      message({
        id: 'msg-report',
        sender: { kind: 'member', memberId: 'member-a-team' },
        recipient: { kind: 'lead' },
        messageKind: 'report',
        outcome: 'done',
        state: 'accepted',
        acceptedAt: 30,
        acceptedRunId: 'lead-run',
        acceptedSegmentId: 'segment-team',
      }),
    ]
    assert.equal(teamLeadReplyNeedsBinding([team], []), true)
    assert.equal(
      teamLeadReplyNeedsBinding([team], [
        { runId: null, origin: { kind: 'team', messageId: 'msg-report' } },
      ]),
      true,
    )
    assert.equal(
      teamLeadReplyNeedsBinding([team], [
        { runId: 'lead-run', origin: { kind: 'team', messageId: 'msg-report' } },
      ]),
      false,
    )
    team.team = { ...team.team, status: 'completed' } as TeamState['team']
    assert.equal(teamLeadReplyNeedsBinding([team], []), false)
  })

  test('协作变更只把 pending 项留在当前操作区，已处理项保留为历史', () => {
    const team = state('team', {
      proposalStatus: 'confirmed',
      teamStatus: 'active',
      changes: [
        change('old-approved', 'approved'),
        change('current', 'pending'),
        change('old-declined', 'declined'),
      ],
    })
    assert.deepEqual(pendingTeamChanges(team).map((item) => item.id), ['current'])
    assert.equal(pendingTeamChange(team)?.id, 'current')
    assert.equal(pendingTeamChange({ ...team, changes: [] }), null)
    const legacy = { ...team }
    delete legacy.changes
    assert.equal(pendingTeamChange(legacy), null)
  })

  test('运行、队列、工作组和成员统计一致', () => {
    const team = state('team', { proposalStatus: 'confirmed', teamStatus: 'active' })
    assert.equal(teamRunningCount(team), 1)
    assert.equal(teamQueueCount(team), 2)
    assert.deepEqual(
      {
        members: teamGroupStats(team, 'group-team').members.length,
        running: teamGroupStats(team, 'group-team').running,
        waiting: teamGroupStats(team, 'group-team').waiting,
      },
      { members: 2, running: 1, waiting: 2 },
    )
    assert.equal(teamMemberQueueCount(team, 'member-a-team'), 1)
    assert.equal(teamMemberName(team, 'member-a-team'), '前端研发 A')
    assert.equal(teamGroupName(team, 'group-team'), '前端研发组')
  })

  test('工作组任务池按任务状态统计，任务完成不会写成成员状态', () => {
    const team = state('team', { proposalStatus: 'confirmed', teamStatus: 'active' })
    team.members[0]!.status = 'done'
    team.members[1]!.status = 'idle'
    const task = message({
      id: 'task-done',
      recipient: { kind: 'group', groupId: 'group-team' },
      state: 'accepted',
      acceptedSegmentId: 'segment-team',
      acceptedAt: 20,
      createdAt: 18,
    })
    const report = message({
      id: 'report-done',
      sender: { kind: 'member', memberId: 'member-a-team' },
      recipient: { kind: 'lead' },
      messageKind: 'report',
      outcome: 'done',
      replyToMessageId: task.id,
      state: 'queued',
      createdAt: 21,
    })
    team.messages = [...team.messages, task, report]

    const stats = teamGroupStats(team, 'group-team')
    const completedTask = teamGroupTasks(team, 'group-team').find(
      (candidate) => candidate.message.id === task.id,
    )
    assert.equal(stats.running, 0)
    assert.equal(stats.idle, 2)
    assert.equal(stats.waiting, 2)
    assert.equal(stats.completed, 1)
    assert.equal(completedTask?.status, 'done')
    assert.equal(completedTask?.acceptedMember?.id, 'member-a-team')
    assert.equal(teamPendingTaskCount(team), 2)
    assert.equal(teamCompletedTaskCount(team), 1)
    assert.equal(teamGroupTasks(team, 'other-group').length, 0)
  })

  test('任务状态矩阵区分等待、运行、完成、失败与待核对', () => {
    const scenarios = [
      { name: '排队任务', state: 'queued', member: 'idle', report: null, run: null, expected: 'pending' },
      { name: '成员执行中', state: 'accepted', member: 'running', report: null, run: null, expected: 'running' },
      { name: '已汇报完成但 Run 尚未收尾', state: 'accepted', member: 'running', report: 'done', run: null, expected: 'done' },
      { name: '正常结束但没有终态汇报', state: 'accepted', member: 'idle', report: null, run: 'completed', expected: 'unknown' },
      { name: 'Run 失败且没有终态汇报', state: 'accepted', member: 'error', report: null, run: 'failed', expected: 'failed' },
      { name: '汇报失败', state: 'accepted', member: 'error', report: 'failed', run: 'completed', expected: 'failed' },
      { name: '汇报受阻', state: 'accepted', member: 'idle', report: 'blocked', run: 'completed', expected: 'blocked' },
      { name: '任务取消', state: 'cancelled', member: 'idle', report: null, run: 'cancelled', expected: 'cancelled' },
      { name: '投递结果未知', state: 'delivery_unknown', member: 'running', report: null, run: null, expected: 'unknown' },
    ] as const

    for (const scenario of scenarios) {
      const team = state('matrix', { proposalStatus: 'confirmed', teamStatus: 'active' })
      team.members[0]!.status = scenario.member
      const task = message({
        id: `task-${scenario.name}`,
        recipient: { kind: 'group', groupId: 'group-matrix' },
        state: scenario.state,
        acceptedSegmentId: scenario.state === 'queued' ? null : 'segment-matrix',
        acceptedRunId: scenario.state === 'queued' ? null : 'run-matrix',
        acceptedAt: scenario.state === 'queued' ? null : 20,
        ...(scenario.run === null ? {} : { acceptedRunOutcome: scenario.run }),
      })
      const report = scenario.report === null
        ? null
        : message({
            id: `report-${scenario.name}`,
            sender: { kind: 'member', memberId: 'member-a-matrix' },
            recipient: { kind: 'lead' },
            messageKind: 'report',
            outcome: scenario.report,
            replyToMessageId: task.id,
            state: 'queued',
            createdAt: 21,
          })
      team.messages = report === null ? [task] : [task, report]

      assert.equal(
        teamGroupTasks(team, 'group-matrix').find((item) => item.message.id === task.id)?.status,
        scenario.expected,
        scenario.name,
      )
      assert.equal(teamGroupStats(team, 'group-matrix').waiting, scenario.expected === 'pending' ? 1 : 0, scenario.name)
      assert.equal(teamPendingTaskCount(team), scenario.expected === 'pending' ? 1 : 0, scenario.name)
    }
  })

  test('成员接下一项任务后，旧任务不会跟着成员的新状态变化', () => {
    const team = state('reused-member', { proposalStatus: 'confirmed', teamStatus: 'active' })
    team.members[0]!.status = 'running'
    const completed = message({
      id: 'task-completed',
      recipient: { kind: 'group', groupId: 'group-reused-member' },
      state: 'accepted',
      acceptedSegmentId: 'segment-reused-member',
      acceptedRunId: 'run-completed',
      acceptedRunOutcome: 'completed',
      acceptedAt: 20,
      createdAt: 18,
    })
    const current = message({
      id: 'task-current',
      recipient: { kind: 'group', groupId: 'group-reused-member' },
      state: 'accepted',
      acceptedSegmentId: 'segment-reused-member',
      acceptedRunId: 'run-current',
      acceptedAt: 23,
      createdAt: 22,
    })
    team.messages = [completed, current]

    const whileRunning = teamGroupTasks(team, 'group-reused-member')
    assert.equal(whileRunning.find((item) => item.message.id === completed.id)?.status, 'unknown')
    assert.equal(whileRunning.find((item) => item.message.id === current.id)?.status, 'running')

    team.members[0]!.status = 'error'
    current.acceptedRunOutcome = 'failed'
    const afterFailure = teamGroupTasks(team, 'group-reused-member')
    assert.equal(afterFailure.find((item) => item.message.id === completed.id)?.status, 'unknown')
    assert.equal(afterFailure.find((item) => item.message.id === current.id)?.status, 'failed')
  })

  test('成员位置同时解析当前 segment 与 worktree', () => {
    const team = state('team', { proposalStatus: 'confirmed', teamStatus: 'active' })
    const location = teamMemberLocation(team, team.members[0]!)
    assert.equal(location.segment?.id, 'segment-team')
    assert.equal(location.worktree?.branch, 'team/agent-a')
    assert.equal(teamMemberLocation(team, team.members[1]!).segment, null)
  })

  test('Party 可还原到真实成员、工作组、智能体和系统组件', () => {
    const team = state('team', { proposalStatus: 'confirmed', teamStatus: 'active' })
    assert.equal(teamPartyKind({ kind: 'group', groupId: 'group-team' }), 'group')
    const member = describeTeamParty(team, { kind: 'member', memberId: 'member-a-team' })
    assert.equal(member.name, '前端研发 A')
    assert.equal(member.agentId, 'agent-frontend')
    assert.equal(member.group?.id, 'group-team')
    const group = describeTeamParty(team, { kind: 'group', groupId: 'group-team' })
    assert.equal(group.name, '前端研发组')
    assert.equal(group.agentId, 'agent-frontend')
    const lead = describeTeamParty(team, { kind: 'lead' })
    assert.equal(lead.agentId, 'agent-lead')
    assert.equal(describeTeamParty(team, { kind: 'system', component: 'daemon' }).name, 'daemon')
  })

  test('团队消息时间线优先完整汇报正文，并保留实际接手成员和所属组', () => {
    const team = state('team', { proposalStatus: 'confirmed', teamStatus: 'active' })
    const instruction = message({
      id: 'msg-task',
      recipient: { kind: 'group', groupId: 'group-team' },
      state: 'accepted',
      acceptedSegmentId: 'segment-team',
    })
    const reportMessage = message({
      id: 'msg-report',
      sender: { kind: 'member', memberId: 'member-a-team' },
      recipient: { kind: 'lead' },
      messageKind: 'report',
      outcome: 'done',
      replyToMessageId: 'msg-task',
      body: '摘要正文',
      reportId: 'report-1',
      state: 'accepted',
      acceptedSegmentId: 'segment-team',
    })
    team.messages = [instruction, reportMessage]
    team.reports = [
      {
        id: 'report-1',
        memberId: 'member-a-team',
        messageId: 'msg-report',
        body: '完整汇报正文',
        bodyFormat: 'text/markdown',
        createdAt: 20,
      },
    ]
    const view = teamMessageView([team], 'msg-report')
    assert.equal(view?.body, '完整汇报正文')
    assert.equal(view?.sender.member?.id, 'member-a-team')
    assert.equal(view?.recipient.kind, 'lead')
    assert.equal(view?.lookup.acceptedMember?.id, 'member-a-team')
    assert.equal(view?.acceptedGroup?.id, 'group-team')
    assert.equal(view?.reportMember?.id, 'member-a-team')
    assert.equal(view?.task?.id, 'msg-task')
    assert.equal(view?.taskStatus, 'done')
    const taskView = teamMessageView([team], 'msg-task')
    assert.equal(taskView?.taskStatus, 'done')
    assert.equal(taskView?.lookup.acceptedMember?.id, 'member-a-team')
    assert.equal(taskView?.reportMember?.id, 'member-a-team')
    assert.equal(teamMessageView([team], 'missing'), null)
  })

  test('同一任务的补充指令、汇报和提醒归并到一个任务线程', () => {
    const team = state('thread', { proposalStatus: 'confirmed', teamStatus: 'active' })
    const root = message({
      id: 'task-root',
      recipient: { kind: 'group', groupId: 'group-thread' },
      summary: '实现登录页',
      state: 'accepted',
      acceptedSegmentId: 'segment-thread',
      acceptedAt: 20,
      createdAt: 10,
    })
    const firstReport = message({
      id: 'report-first',
      sender: { kind: 'member', memberId: 'member-a-thread' },
      recipient: { kind: 'lead' },
      messageKind: 'report',
      outcome: 'done',
      replyToMessageId: root.id,
      body: '第一轮完成',
      state: 'queued',
      createdAt: 30,
    })
    const followUp = message({
      id: 'task-follow-up',
      recipient: { kind: 'group', groupId: 'group-thread' },
      summary: '补充错误提示',
      replyToMessageId: root.id,
      body: '补充错误提示',
      state: 'accepted',
      acceptedSegmentId: 'segment-thread',
      acceptedAt: 40,
      createdAt: 35,
    })
    const finalReport = message({
      id: 'report-final',
      sender: { kind: 'member', memberId: 'member-a-thread' },
      recipient: { kind: 'lead' },
      messageKind: 'report',
      outcome: 'done',
      replyToMessageId: followUp.id,
      body: '补充也完成',
      state: 'queued',
      createdAt: 50,
    })
    const reminder = message({
      id: 'thread-reminder',
      sender: { kind: 'system', component: 'daemon' },
      recipient: { kind: 'lead' },
      messageKind: 'system',
      replyToMessageId: followUp.id,
      body: '等待后续检查',
      state: 'cancelled',
      createdAt: 45,
    })
    team.messages = [root, firstReport, followUp, reminder, finalReport]

    assert.equal(teamTaskRootId(team, root.id), root.id)
    assert.equal(teamTaskRootId(team, firstReport.id), root.id)
    assert.equal(teamTaskRootId(team, followUp.id), root.id)
    assert.equal(teamTaskRootId(team, finalReport.id), root.id)

    const thread = teamTaskThread(team, root.id)
    assert.equal(thread?.instructions.length, 2)
    assert.equal(thread?.reports.length, 2)
    assert.equal(thread?.entries.length, 5)
    assert.equal(thread?.status, 'done')
    assert.equal(thread?.group?.name, '前端研发组')
    assert.equal(thread?.member?.displayName, '前端研发 A')
    assert.equal(thread?.latestReport?.message.id, finalReport.id)
    assert.equal(thread?.eventKind, 'completed')
    assert.equal(thread?.eventAt, 50)
  })
})

describe('团队命令接口', () => {
  async function capture(
    invoke: () => Promise<unknown>,
  ): Promise<{ url: string; method: string; body: unknown }> {
    const original = globalThis.fetch
    let seen: { url: string; method: string; body: unknown } | null = null
    globalThis.fetch = async (input, init) => {
      seen = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      }
      return new Response(JSON.stringify({ states: [], state: { id: 'team-1' }, report: { id: 'report-1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    try {
      await invoke()
      assert.ok(seen !== null)
      return seen
    } finally {
      globalThis.fetch = original
    }
  }

  test('查询命令使用编码后的路径和 GET', async () => {
    assert.deepEqual(await capture(() => fetchConversationTeams('conversation / 1')), {
      url: '/api/conversations/conversation%20%2F%201/teams',
      method: 'GET',
      body: null,
    })
    assert.deepEqual(await capture(() => fetchTeam('team / 1')), {
      url: '/api/teams/team%20%2F%201',
      method: 'GET',
      body: null,
    })
    assert.deepEqual(await capture(() => fetchTeamWorktreeReadiness('team / 1')), {
      url: '/api/teams/team%20%2F%201/proposal/worktree-readiness',
      method: 'GET',
      body: null,
    })
    assert.deepEqual(await capture(() => fetchTeamReport('team-1', 'report / 1')), {
      url: '/api/teams/team-1/reports/report%20%2F%201',
      method: 'GET',
      body: null,
    })
  })

  test('确认、取消、结束和补充要求都走对应 POST', async () => {
    assert.deepEqual(await capture(() => confirmTeam('team-1')), {
      url: '/api/teams/team-1/confirm',
      method: 'POST',
      body: null,
    })
    assert.deepEqual(await capture(() => makeTeamProposalReadOnly('team-1')), {
      url: '/api/teams/team-1/proposal/read-only',
      method: 'POST',
      body: null,
    })
    assert.deepEqual(await capture(() => cancelTeam('team-1')), {
      url: '/api/teams/team-1/cancel',
      method: 'POST',
      body: null,
    })
    assert.deepEqual(await capture(() => endTeam('team-1', '用户结束')), {
      url: '/api/teams/team-1/end',
      method: 'POST',
      body: { reason: '用户结束' },
    })
    const input = {
      recipient: { kind: 'group' as const, groupId: 'group-1' },
      body: '补一份测试',
      delivery: 'queue' as const,
      replyToMessageId: 'msg-1',
    }
    assert.deepEqual(await capture(() => sendTeamInstruction('team-1', input)), {
      url: '/api/teams/team-1/instructions',
      method: 'POST',
      body: input,
    })
    assert.deepEqual(await capture(() => approveTeamChange('team-1', 'change / 1')), {
      url: '/api/teams/team-1/changes/change%20%2F%201/approve',
      method: 'POST',
      body: null,
    })
    assert.deepEqual(await capture(() => declineTeamChange('team-1', 'change / 1')), {
      url: '/api/teams/team-1/changes/change%20%2F%201/decline',
      method: 'POST',
      body: null,
    })
  })
})
