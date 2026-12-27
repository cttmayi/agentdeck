import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type {
  AgentId,
  ConversationId,
  RunId,
  TeamChangeId,
  TeamGroupId,
  TeamMessageId,
  TeamProposal,
  TeamProposalId,
  TeamReportId,
  TeamTaskId,
  TeamId,
  WorkspaceId,
} from '@agentdeck/protocol'
import {
  acceptLeadTeamMessage,
  activateTeamMember,
  addTeamMember,
  approveTeamChange,
  appendTeamReport,
  appendTeamNoReportReminder,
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
  requestTeamChange,
  releaseTeamRunMember,
  requeueClaimedTeamMessage,
  resolveTeamMessageDeliveryKnown,
  updateTeamProposal,
} from './state.ts'
import { TeamRuleError } from '../errors.ts'

const NOW = 10_000
const teamId = 'team-1' as TeamId
const workspaceId = 'ws-1' as WorkspaceId
const leadConversationId = 'lead-conv' as ConversationId
const leadAgentId = 'lead-agent' as AgentId
const workerAgentId = 'worker-agent' as AgentId
const groupId = 'frontend' as TeamGroupId

const workerAgents = {
  [workerAgentId]: {
    id: workerAgentId,
    name: '前端助手',
    runtimeKey: 'claude',
    model: null,
    workDir: '/repo',
  },
} as const

function proposal(over: Partial<TeamProposal> = {}): TeamProposal {
  return {
    id: 'proposal-1' as TeamProposalId,
    workspaceId,
    teamId,
    leadConversationId,
    leadAgentId,
    title: '实现订单页',
    summary: '两个人并行，一人一个 worktree',
    groups: [
      {
        id: groupId,
        name: '前端研发',
        agentId: workerAgentId,
        memberCount: 2,
        concurrencyLimit: 1,
        access: 'write',
        worktreePolicy: 'git-worktree',
      },
    ],
    tasks: [
      {
        id: 'task-1' as TeamTaskId,
        targetGroupId: groupId,
        title: '实现表单',
        instruction: '实现订单表单',
        access: 'write',
        delivery: 'queue',
      },
    ],
    workerPermissionMode: 'inherit',
    maxConcurrentMembers: 2,
    status: 'pending',
    createdAt: NOW,
    confirmedAt: null,
    cancelledAt: null,
    ...over,
  }
}

function confirmed() {
  let state = confirmTeamProposal(createPendingTeamState(proposal()), {
    now: NOW + 1,
    agents: {
      [workerAgentId]: {
        id: workerAgentId,
        name: '前端助手',
        runtimeKey: 'claude',
        model: null,
        workDir: '/repo',
      },
    },
  })
  const [first, second] = state.members
  assert.ok(first && second)
  state = activateTeamMember(state, {
    memberId: first.id,
    conversationId: 'member-conv-1' as ConversationId,
    workDir: '/worktrees/member-1',
    worktreeId: 'wt-1',
    now: NOW + 2,
  })
  state = activateTeamMember(state, {
    memberId: second.id,
    conversationId: 'member-conv-2' as ConversationId,
    workDir: '/worktrees/member-2',
    worktreeId: 'wt-2',
    now: NOW + 2,
  })
  for (const [index, member] of state.members.entries()) {
    state = recordTeamWorktree(state, {
      id: `wt-${index + 1}`,
      teamId,
      memberId: member.id,
      repoRoot: '/repo',
      path: `/worktrees/member-${index + 1}`,
      branch: `agentdeck/team-${index + 1}`,
      baseCommit: 'abcdef1',
      dirty: false,
      status: 'ready',
      createdAt: NOW + 3,
    })
  }
  return state
}

function messageId(value: string): TeamMessageId {
  return value as TeamMessageId
}

describe('Team 纯状态机', () => {
  test('方案确认前没有团队、成员、运行或资源', () => {
    const pending = createPendingTeamState(proposal())
    assert.equal(pending.team, null)
    assert.deepEqual(pending.members, [])
    assert.deepEqual(pending.groups, [])
    assert.deepEqual(pending.worktrees, [])

    const cancelled = cancelTeamProposal(pending, NOW + 1)
    assert.equal(cancelled.proposal.status, 'cancelled')
    assert.equal(cancelled.team, null)
    assert.equal(cancelled.members.length, 0)
  })

  test('确认后才按工作组创建成员池和执行档，成员先等待独立对话准备完成', () => {
    const state = confirmTeamProposal(createPendingTeamState(proposal()), {
      now: NOW + 1,
      agents: {
        [workerAgentId]: {
          id: workerAgentId,
          name: '前端助手',
          runtimeKey: 'claude',
          model: null,
          workDir: '/repo',
        },
      },
    })
    assert.equal(state.team?.status, 'active')
    assert.equal(state.groups.length, 1)
    assert.equal(state.members.length, 2)
    assert.ok(state.members.every((member) => member.status === 'provisioning'))
    assert.equal(state.segments.length, 0)
    assert.equal(state.profiles.length, 1)
  })

  test('向工作组派发只选一个成员；同一任务不能在并发上限下重复领取', () => {
    let state = confirmed()
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-1'),
      clientMessageId: 'task-1',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '实现订单表单',
      delivery: 'queue',
      taskAccess: 'write',
      now: NOW + 4,
    })
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-2'),
      clientMessageId: 'task-2',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '实现订单预览',
      delivery: 'queue',
      taskAccess: 'write',
      now: NOW + 5,
    })

    const first = claimTeamMessage(state, {
      messageId: messageId('msg-1'),
      runId: 'run-1' as RunId,
      now: NOW + 6,
    })
    assert.equal(first.kind, 'claimed')
    if (first.kind !== 'claimed') return
    state = first.state
    assert.equal(state.messages.find((message) => message.id === 'msg-1')?.state, 'accepted')
    assert.equal(state.members.filter((member) => member.status === 'running').length, 1)

    const second = claimTeamMessage(state, {
      messageId: messageId('msg-2'),
      runId: 'run-2' as RunId,
      now: NOW + 7,
    })
    assert.equal(second.kind, 'waiting')
    if (second.kind !== 'waiting') return
    assert.match(second.reason, /并发上限/)
    state = second.state

    assert.throws(
      () => claimTeamMessage(state, { messageId: messageId('msg-1'), runId: 'run-duplicate' as RunId, now: NOW + 8 }),
      TeamRuleError,
    )
  })

  test('没有可用 worktree 时，可写任务留在队列而不是退回共享目录', () => {
    let state = confirmTeamProposal(createPendingTeamState(proposal()), {
      now: NOW + 1,
      agents: {
        [workerAgentId]: {
          id: workerAgentId,
          name: '前端助手',
          runtimeKey: 'claude',
          model: null,
          workDir: '/repo',
        },
      },
    })
    for (const [index, member] of state.members.entries()) {
      state = activateTeamMember(state, {
        memberId: member.id,
        conversationId: `member-conv-${index + 1}` as ConversationId,
        workDir: `/shared/${index + 1}`,
        worktreeId: null,
        now: NOW + 2,
      })
    }
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-1'),
      clientMessageId: 'task-write',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '改文件',
      delivery: 'queue',
      taskAccess: 'write',
      now: NOW + 3,
    })
    const claimed = claimTeamMessage(state, {
      messageId: messageId('msg-1'),
      runId: 'run-1' as RunId,
      now: NOW + 4,
    })
    assert.equal(claimed.kind, 'waiting')
    if (claimed.kind === 'waiting') assert.match(claimed.reason, /Git worktree/)
  })

  test('Run 终态释放成员；失败派发可原子退回队列', () => {
    let state = confirmed()
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-1'),
      clientMessageId: 'task-1',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '实现订单表单',
      delivery: 'queue',
      taskAccess: 'write',
      now: NOW + 4,
    })
    const claimed = claimTeamMessage(state, {
      messageId: messageId('msg-1'),
      runId: 'run-1' as RunId,
      now: NOW + 5,
    })
    assert.equal(claimed.kind, 'claimed')
    if (claimed.kind !== 'claimed') return
    state = requeueClaimedTeamMessage(claimed.state, {
      messageId: messageId('msg-1'),
      runId: 'run-1' as RunId,
      reason: '执行位暂时已满',
      now: NOW + 6,
    })
    assert.equal(state.messages[0]?.state, 'queued')
    assert.equal(state.members.filter((member) => member.status === 'running').length, 0)

    const claimedAgain = claimTeamMessage(state, {
      messageId: messageId('msg-1'),
      runId: 'run-2' as RunId,
      now: NOW + 7,
    })
    assert.equal(claimedAgain.kind, 'claimed')
    if (claimedAgain.kind !== 'claimed') return
    state = appendTeamReport(claimedAgain.state, {
      reportId: 'report-release' as TeamReportId,
      messageId: messageId('msg-release-report'),
      clientMessageId: 'release-report',
      runId: 'run-2' as RunId,
      segmentId: claimedAgain.segmentId,
      memberId: claimedAgain.memberId,
      replyToMessageId: messageId('msg-1'),
      body: '已实现订单表单',
      outcome: 'done',
      now: NOW + 8,
    }).state
    state = releaseTeamRunMember(state, {
      runId: 'run-2' as RunId,
      outcome: 'completed',
      now: NOW + 9,
    })
    assert.equal(state.members.filter((member) => member.status === 'running').length, 0)
    assert.equal(
      state.members.find((member) => member.id === claimedAgain.memberId)?.status,
      'idle',
    )
  })

  test('并行成员各自按自己的最新 Run 释放，较早完成的任务不会因其他成员仍在运行而卡住', () => {
    let state = confirmed()
    state = {
      ...state,
      groups: state.groups.map((group) => ({ ...group, concurrencyLimit: 2 })),
    }
    for (const [index, instruction] of [
      { id: 'msg-parallel-1', body: '实现表单' },
      { id: 'msg-parallel-2', body: '实现预览' },
    ].entries()) {
      state = enqueueTeamInstruction(state, {
        id: messageId(instruction.id),
        clientMessageId: `parallel-${index + 1}`,
        sender: { kind: 'lead' },
        recipient: { kind: 'group', groupId },
        body: instruction.body,
        delivery: 'queue',
        taskAccess: 'write',
        now: NOW + 4 + index,
      })
    }

    const first = claimTeamMessage(state, {
      messageId: messageId('msg-parallel-1'),
      runId: 'run-parallel-1' as RunId,
      now: NOW + 6,
    })
    assert.equal(first.kind, 'claimed')
    if (first.kind !== 'claimed') return
    const second = claimTeamMessage(first.state, {
      messageId: messageId('msg-parallel-2'),
      runId: 'run-parallel-2' as RunId,
      now: NOW + 7,
    })
    assert.equal(second.kind, 'claimed')
    if (second.kind !== 'claimed') return

    const afterFirst = releaseTeamRunMember(second.state, {
      runId: 'run-parallel-1' as RunId,
      outcome: 'completed',
      now: NOW + 8,
    })
    assert.equal(
      afterFirst.members.find((member) => member.id === first.memberId)?.status,
      'idle',
    )
    assert.equal(
      afterFirst.members.find((member) => member.id === second.memberId)?.status,
      'running',
    )

    const afterSecond = releaseTeamRunMember(afterFirst, {
      runId: 'run-parallel-2' as RunId,
      outcome: 'completed',
      now: NOW + 9,
    })
    assert.ok(afterSecond.members.every((member) => member.status === 'idle'))
  })

  test('投递结果未知时不释放成员，也不自动重投；核对或用户确认后才继续', () => {
    let state = confirmed()
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-unknown'),
      clientMessageId: 'task-unknown',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '执行一次且只执行一次',
      delivery: 'queue',
      taskAccess: 'write',
      now: NOW + 4,
    })
    const claimed = claimTeamMessage(state, {
      messageId: messageId('msg-unknown'),
      runId: 'run-unknown' as RunId,
      now: NOW + 5,
    })
    assert.equal(claimed.kind, 'claimed')
    if (claimed.kind !== 'claimed') return

    const unknown = markTeamMessageDeliveryUnknown(claimed.state, {
      messageId: messageId('msg-unknown'),
      runId: 'run-unknown' as RunId,
      reason: '提交后无法核对 Run',
      now: NOW + 6,
    })
    assert.equal(unknown.messages[0]?.state, 'delivery_unknown')
    assert.equal(unknown.messages[0]?.queuePosition, 0)
    assert.equal(unknown.members.filter((member) => member.status === 'running').length, 1)

    const delivered = resolveTeamMessageDeliveryKnown(unknown, {
      messageId: messageId('msg-unknown'),
      runId: 'run-unknown' as RunId,
      now: NOW + 7,
    })
    assert.equal(delivered.messages[0]?.state, 'accepted')
    assert.equal(delivered.messages[0]?.queueReason, null)

    const requeued = confirmTeamMessageUndelivered(unknown, {
      messageId: messageId('msg-unknown'),
      reason: '用户确认上次未送达',
      now: NOW + 8,
    })
    assert.equal(requeued.messages[0]?.state, 'queued')
    assert.equal(requeued.messages[0]?.acceptedRunId, null)
    assert.equal(requeued.messages[0]?.acceptedSegmentId, null)
    assert.equal(requeued.members.filter((member) => member.status === 'running').length, 0)
  })

  test('Worker 汇报是不可变报告并排队给 Lead，重复提交保持幂等', () => {
    let state = confirmed()
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-instruction'),
      clientMessageId: 'task-1',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '实现订单表单',
      delivery: 'queue',
      taskAccess: 'write',
      correlationId: 'order-form',
      now: NOW + 4,
    })
    const claimed = claimTeamMessage(state, {
      messageId: messageId('msg-instruction'),
      runId: 'run-1' as RunId,
      now: NOW + 5,
    })
    assert.equal(claimed.kind, 'claimed')
    if (claimed.kind !== 'claimed') return
    state = claimed.state

    const first = appendTeamReport(state, {
      reportId: 'report-1' as TeamReportId,
      messageId: messageId('msg-report'),
      clientMessageId: 'run-1-report',
      runId: 'run-1' as RunId,
      segmentId: claimed.segmentId,
      memberId: claimed.memberId,
      replyToMessageId: messageId('msg-instruction'),
      body: '完成表单与验证',
      summary: '表单已完成',
      outcome: 'done',
      now: NOW + 6,
    })
    assert.equal(first.changed, true)
    assert.match(first.report.sha256, /^[0-9a-f]{64}$/)
    assert.equal(first.message.messageKind, 'report')
    assert.equal(first.message.recipient.kind, 'lead')
    assert.equal(first.message.reportId, 'report-1')
    assert.equal(first.message.queuePosition, 1)

    const duplicate = appendTeamReport(first.state, {
      reportId: 'report-other' as TeamReportId,
      messageId: messageId('msg-report-other'),
      clientMessageId: 'run-1-report',
      runId: 'run-1' as RunId,
      segmentId: claimed.segmentId,
      memberId: claimed.memberId,
      replyToMessageId: messageId('msg-instruction'),
      body: '重复提交不应覆盖原报告',
      outcome: 'done',
      now: NOW + 7,
    })
    assert.equal(duplicate.changed, false)
    assert.equal(duplicate.report.body, '完成表单与验证')

    const accepted = acceptLeadTeamMessage(first.state, {
      messageId: messageId('msg-report'),
      runId: 'lead-run' as RunId,
      now: NOW + 8,
    })
    assert.equal(accepted.messages.find((message) => message.id === 'msg-report')?.state, 'accepted')

    assert.throws(
      () =>
        appendTeamReport(state, {
          reportId: 'report-forged' as TeamReportId,
          messageId: messageId('msg-forged'),
          clientMessageId: 'forged',
          runId: 'other-run' as RunId,
          segmentId: claimed.segmentId,
          memberId: claimed.memberId,
          replyToMessageId: messageId('msg-instruction'),
          body: '冒充另一次运行',
          outcome: 'done',
          now: NOW + 7,
        }),
      TeamRuleError,
    )
    assert.throws(
      () =>
        appendTeamReport(state, {
          reportId: 'report-other-segment' as TeamReportId,
          messageId: messageId('msg-other-segment'),
          clientMessageId: 'other-segment',
          runId: 'run-1' as RunId,
          segmentId: state.segments.find((segment) => segment.id !== claimed.segmentId)!.id,
          memberId: claimed.memberId,
          replyToMessageId: messageId('msg-instruction'),
          body: '冒充另一个执行段',
          outcome: 'done',
          now: NOW + 7,
        }),
      TeamRuleError,
    )
  })

  test('待确认方案可以修改，加入成员遵守容量和标签约束', () => {
    let state = createPendingTeamState(proposal())
    state = updateTeamProposal(state, {
      title: '实现结算页',
      groups: [
        {
          id: groupId,
          name: '前端研发',
          agentId: workerAgentId,
          memberCount: 1,
          concurrencyLimit: 1,
          access: 'write',
          worktreePolicy: 'git-worktree',
        },
      ],
      tasks: [],
      maxConcurrentMembers: 1,
      now: NOW + 1,
    })
    assert.equal(state.proposal.title, '实现结算页')
    assert.equal(state.proposal.groups[0]?.memberCount, 1)

    state = confirmTeamProposal(state, {
      now: NOW + 2,
      agents: {
        [workerAgentId]: {
          id: workerAgentId,
          name: '前端助手',
          runtimeKey: 'claude',
          model: null,
          workDir: '/repo',
        },
      },
    })
    assert.throws(
      () =>
        addTeamMember(state, {
          agent: {
            id: workerAgentId,
            name: '前端助手',
            runtimeKey: 'claude',
            model: null,
            workDir: '/repo',
          },
          groupId,
          label: 'frontend-2',
          now: NOW + 3,
        }),
      TeamRuleError,
    )
  })

  test('向已有工作组加入成员时必须沿用同一个基础智能体', () => {
    let state = createPendingTeamState(proposal())
    state = confirmTeamProposal(state, {
      now: NOW + 2,
      agents: {
        [workerAgentId]: {
          id: workerAgentId,
          name: '前端助手',
          runtimeKey: 'claude',
          model: null,
          workDir: '/repo',
        },
        'other-agent': {
          id: 'other-agent' as AgentId,
          name: '测试助手',
          runtimeKey: 'claude',
          model: null,
          workDir: '/repo',
        },
      },
    })

    assert.throws(
      () =>
        addTeamMember(state, {
          agent: {
            id: 'other-agent' as AgentId,
            name: '测试助手',
            runtimeKey: 'claude',
            model: null,
            workDir: '/repo',
          },
          groupId,
          label: 'tester-1',
          now: NOW + 3,
        }),
      (error: unknown) => {
        assert.ok(error instanceof TeamRuleError)
        assert.equal(error.details['rule'], 'group-agent-mismatch')
        return true
      },
    )
  })

  test('成员运行正常结束但没有终态汇报时生成幂等系统提醒，不伪造汇报', () => {
    let state = confirmed()
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-instruction'),
      clientMessageId: 'task-1',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '实现订单表单',
      delivery: 'queue',
      taskAccess: 'write',
      now: NOW + 4,
    })
    const claimed = claimTeamMessage(state, {
      messageId: messageId('msg-instruction'),
      runId: 'run-1' as RunId,
      now: NOW + 5,
    })
    assert.equal(claimed.kind, 'claimed')
    if (claimed.kind !== 'claimed') return
    state = releaseTeamRunMember(claimed.state, {
      runId: 'run-1' as RunId,
      outcome: 'completed',
      now: NOW + 6,
    })
    const first = appendTeamNoReportReminder(state, {
      messageId: messageId('msg-system'),
      clientMessageId: 'no-report:run-1',
      runId: 'run-1' as RunId,
      now: NOW + 7,
    })
    assert.equal(first.changed, true)
    assert.equal(first.message?.messageKind, 'system')
    assert.match(first.message?.body ?? '', /没有提交终态汇报/)
    assert.equal(first.state.reports.length, 0)
    const duplicate = appendTeamNoReportReminder(first.state, {
      messageId: messageId('msg-system-2'),
      clientMessageId: 'no-report:run-1',
      runId: 'run-1' as RunId,
      now: NOW + 8,
    })
    assert.equal(duplicate.changed, false)
  })

  test('Worker 不能向下委派；结束团队必须先停掉运行并保留全部历史', () => {
    let state = confirmed()
    assert.throws(
      () =>
        enqueueTeamInstruction(state, {
          id: messageId('msg-worker'),
          clientMessageId: 'nested',
          sender: { kind: 'member', memberId: state.members[0]!.id },
          recipient: { kind: 'group', groupId },
          body: '创建下级团队',
          delivery: 'queue',
          now: NOW + 4,
        }),
      TeamRuleError,
    )

    state = enqueueTeamInstruction(state, {
      id: messageId('msg-1'),
      clientMessageId: 'task-1',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '实现订单表单',
      delivery: 'queue',
      taskAccess: 'write',
      now: NOW + 4,
    })
    const claimed = claimTeamMessage(state, {
      messageId: messageId('msg-1'),
      runId: 'run-1' as RunId,
      now: NOW + 5,
    })
    assert.equal(claimed.kind, 'claimed')
    if (claimed.kind !== 'claimed') return
    assert.throws(() => closeTeam(claimed.state, { status: 'cancelled', reason: '用户结束', now: NOW + 6 }), TeamRuleError)
    state = releaseTeamRunMember(claimed.state, { runId: 'run-1' as RunId, outcome: 'cancelled', now: NOW + 6 })
    assert.equal(state.messages.find((message) => message.id === messageId('msg-1'))?.state, 'cancelled')
    state = enqueueTeamInstruction(state, {
      id: messageId('msg-waiting'),
      clientMessageId: 'task-waiting',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '尚未开始的任务',
      delivery: 'queue',
      now: NOW + 7,
    })
    const closed = closeTeam(state, { status: 'cancelled', reason: '用户结束', now: NOW + 8 })
    assert.equal(closed.team?.status, 'cancelled')
    assert.ok(closed.members.every((member) => member.status === 'archived'))
    assert.equal(closed.messages.find((message) => message.id === 'msg-1')?.state, 'cancelled')
    assert.equal(closed.messages.find((message) => message.id === 'msg-waiting')?.state, 'cancelled')
    assert.equal(closed.segments.length, state.segments.length)
  })

  test('Run 终态、模型终态汇报与成员状态按同一张表收口', () => {
    const scenarios = [
      { name: '完成并汇报 done', release: 'completed', report: 'done', expected: 'idle' },
      { name: '完成并汇报 failed', release: 'completed', report: 'failed', expected: 'error' },
      { name: '完成并汇报 blocked', release: 'completed', report: 'blocked', expected: 'idle' },
      { name: '仅汇报 progress 后正常完成', release: 'completed', report: 'progress', expected: 'idle' },
      { name: 'Run 失败且没有终态汇报', release: 'failed', report: null, expected: 'error' },
      { name: '用户取消正在运行的成员', release: 'cancelled', report: null, expected: 'idle' },
    ] as const

    for (const scenario of scenarios) {
      let state = confirmed()
      state = enqueueTeamInstruction(state, {
        id: messageId(`msg-${scenario.name}`),
        clientMessageId: `task-${scenario.name}`,
        sender: { kind: 'lead' },
        recipient: { kind: 'group', groupId },
        body: scenario.name,
        delivery: 'queue',
        taskAccess: 'write',
        now: NOW + 4,
      })
      const claimed = claimTeamMessage(state, {
        messageId: messageId(`msg-${scenario.name}`),
        runId: 'run-matrix' as RunId,
        now: NOW + 5,
      })
      assert.equal(claimed.kind, 'claimed')
      if (claimed.kind !== 'claimed') continue
      state = claimed.state
      if (scenario.report !== null) {
        state = appendTeamReport(state, {
          reportId: 'report-matrix' as TeamReportId,
          messageId: messageId('msg-report-matrix'),
          clientMessageId: 'report-matrix',
          runId: 'run-matrix' as RunId,
          segmentId: claimed.segmentId,
          memberId: claimed.memberId,
          replyToMessageId: claimed.messageId,
          body: scenario.name,
          outcome: scenario.report,
          now: NOW + 6,
        }).state
      }
      state = releaseTeamRunMember(state, {
        runId: 'run-matrix' as RunId,
        outcome: scenario.release,
        now: NOW + 7,
      })
      assert.equal(
        state.members.find((member) => member.id === claimed.memberId)?.status,
        scenario.expected,
        scenario.name,
      )
      assert.equal(
        state.messages.find((message) => message.id === claimed.messageId)?.acceptedRunOutcome,
        scenario.release,
        scenario.name,
      )
    }
  })

  test('容量已满时加成员只生成待确认变更，批准后才创建成员并扩容', () => {
    const initial = confirmed()
    const changeId = 'change-add-member' as TeamChangeId
    const pending = requestTeamChange(initial, {
      id: changeId,
      reason: '工作组已满，需要扩大成员范围',
      summary: '加入第 3 名前端成员',
      members: [{ agentId: workerAgentId, groupId, count: 1, label: 'frontend-3' }],
      now: NOW + 5,
    })

    assert.equal(pending.members.length, initial.members.length)
    assert.equal(pending.groups[0]?.capacity, 2)
    assert.equal(pending.messages.length, initial.messages.length)
    const change = pending.changes?.find((candidate) => candidate.id === changeId)
    assert.equal(change?.status, 'pending')
    assert.equal(change?.groupPatches[0]?.capacity, 3)

    const approved = approveTeamChange(pending, {
      changeId,
      agents: workerAgents,
      now: NOW + 6,
    })
    assert.equal(approved.members.length, 3)
    assert.equal(approved.members.at(-1)?.label, 'frontend-3')
    assert.equal(approved.members.at(-1)?.status, 'provisioning')
    assert.equal(approved.groups[0]?.capacity, 3)
    assert.equal(approved.changes?.find((candidate) => candidate.id === changeId)?.status, 'approved')
  })

  test('拒绝协作变更不改变成员、任务或工作组范围', () => {
    const initial = confirmed()
    const changeId = 'change-decline' as TeamChangeId
    const pending = requestTeamChange(initial, {
      id: changeId,
      reason: '测试拒绝',
      summary: '增加并发',
      maxConcurrentMembers: 1,
      instruction: {
        recipient: { kind: 'group', groupId },
        body: '批准后才执行的任务',
        delivery: 'queue',
      },
      now: NOW + 5,
    })
    assert.equal(pending.messages.filter((message) => message.messageKind === 'instruction').length, 0)

    const declined = declineTeamChange(pending, { changeId, now: NOW + 6 })
    assert.equal(declined.members.length, initial.members.length)
    assert.equal(declined.messages.length, 0)
    assert.equal(declined.changes?.find((candidate) => candidate.id === changeId)?.status, 'declined')
  })

  test('同一团队同时只能有一项待确认变更，且容量不能低于现有成员数', () => {
    const initial = confirmed()
    const first = requestTeamChange(initial, {
      id: 'change-one' as TeamChangeId,
      reason: '增加并发',
      summary: '调整总并发',
      maxConcurrentMembers: 1,
      instruction: {
        recipient: { kind: 'group', groupId },
        body: '第一项',
        delivery: 'queue',
      },
      now: NOW + 5,
    })
    assert.throws(
      () =>
        requestTeamChange(first, {
          id: 'change-two' as TeamChangeId,
          reason: '再调并发',
          summary: '不能并行等待两项确认',
          maxConcurrentMembers: 2,
          now: NOW + 6,
        }),
      (error: unknown) => {
        assert.ok(error instanceof TeamRuleError)
        assert.equal(error.details['rule'], 'team-change-pending')
        return true
      },
    )
    assert.throws(
      () =>
        requestTeamChange(initial, {
          id: 'change-small' as TeamChangeId,
          reason: '缩容',
          summary: '把容量降到 1',
          groupPatches: [{ groupId, capacity: 1 }],
          now: NOW + 6,
        }),
      (error: unknown) => {
        assert.ok(error instanceof TeamRuleError)
        assert.equal(error.details['rule'], 'group-capacity-below-members')
        return true
      },
    )
  })

  test('附带任务在批准前不入队，批准后才入队并可被领取', () => {
    const initial = confirmed()
    const changeId = 'change-instruction' as TeamChangeId
    const pending = requestTeamChange(initial, {
      id: changeId,
      reason: '补充一个独立任务',
      summary: '批准后执行第二轮任务',
      instruction: {
        recipient: { kind: 'group', groupId },
        body: '继续完成第二轮',
        delivery: 'queue',
        taskAccess: 'write',
      },
      now: NOW + 5,
    })
    assert.equal(pending.messages.length, initial.messages.length)

    const approved = approveTeamChange(pending, {
      changeId,
      agents: workerAgents,
      now: NOW + 6,
    })
    const instruction = approved.messages.find((message) => message.messageKind === 'instruction')
    assert.equal(instruction?.body, '继续完成第二轮')
    assert.equal(instruction?.state, 'queued')
    const claimed = claimTeamMessage(approved, {
      messageId: instruction!.id,
      runId: 'run-change' as RunId,
      now: NOW + 7,
    })
    assert.equal(claimed.kind, 'claimed')
  })

  test('只读组改成写入时必须同时使用独立 worktree，运行中不能切换策略', () => {
    const readOnlyProposal = proposal({
      groups: [
        {
          id: groupId,
          name: '前端研发',
          agentId: workerAgentId,
          memberCount: 1,
          concurrencyLimit: 1,
          access: 'read-only',
          worktreePolicy: 'inherit',
        },
      ],
      tasks: [
        {
          id: 'task-read' as TeamTaskId,
          targetGroupId: groupId,
          title: '只读检查',
          instruction: '只读取代码',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
      maxConcurrentMembers: 1,
    })
    let state = confirmTeamProposal(createPendingTeamState(readOnlyProposal), {
      now: NOW + 1,
      agents: workerAgents,
    })
    const member = state.members[0]!
    state = activateTeamMember(state, {
      memberId: member.id,
      conversationId: 'member-readonly-conv' as ConversationId,
      workDir: '/repo',
      worktreeId: null,
      now: NOW + 2,
    })

    assert.throws(
      () =>
        requestTeamChange(state, {
          id: 'change-write-no-worktree' as TeamChangeId,
          reason: '需要写文件',
          summary: '把只读组改成可写',
          groupPatches: [{ groupId, access: 'write' }],
          now: NOW + 3,
        }),
      (error: unknown) => {
        assert.ok(error instanceof TeamRuleError)
        assert.equal(error.details['rule'], 'team-write-needs-worktree')
        return true
      },
    )

    state = enqueueTeamInstruction(state, {
      id: messageId('msg-running'),
      clientMessageId: 'running',
      sender: { kind: 'lead' },
      recipient: { kind: 'group', groupId },
      body: '先读代码',
      delivery: 'queue',
      taskAccess: 'read-only',
      now: NOW + 4,
    })
    const claimed = claimTeamMessage(state, {
      messageId: messageId('msg-running'),
      runId: 'run-running' as RunId,
      now: NOW + 5,
    })
    assert.equal(claimed.kind, 'claimed')
    if (claimed.kind !== 'claimed') return
    assert.throws(
      () =>
        requestTeamChange(claimed.state, {
          id: 'change-running' as TeamChangeId,
          reason: '需要写文件',
          summary: '改成可写和独立 worktree',
          groupPatches: [{ groupId, access: 'write', worktreePolicy: 'git-worktree' }],
          now: NOW + 6,
        }),
      (error: unknown) => {
        assert.ok(error instanceof TeamRuleError)
        assert.equal(error.details['rule'], 'team-change-group-running')
        return true
      },
    )
  })

  test('结束团队会取消尚未处理的协作变更', () => {
    const initial = confirmed()
    const pending = requestTeamChange(initial, {
      id: 'change-cancel' as TeamChangeId,
      reason: '补充任务',
      summary: '批准后派发',
      instruction: {
        recipient: { kind: 'group', groupId },
        body: '不会被派发',
        delivery: 'queue',
      },
      now: NOW + 5,
    })
    const closed = closeTeam(pending, { status: 'cancelled', reason: '用户结束', now: NOW + 6 })
    assert.equal(closed.changes?.find((change) => change.id === 'change-cancel')?.status, 'cancelled')
    assert.equal(closed.messages.length, 0)
  })
})
