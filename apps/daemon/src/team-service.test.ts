import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { FileStore } from '@agentdeck/store-file'
import {
  agentId,
  conversationId,
  makeAgent,
  makeConversation,
  makeRun,
  runId,
  wsId,
} from '@agentdeck/domain/testing'
import {
  requeueClaimedTeamMessage,
  TeamRuleError,
} from '@agentdeck/domain'
import type {
  Agent,
  Conversation,
  Run,
  RunId,
  SubmitRunRequest,
  TeamChangeId,
  TeamGroupId,
  TeamId,
  TeamProposalConfig,
} from '@agentdeck/protocol'
import { TeamService, TeamServiceError, type TeamServiceDeps } from './team-service.ts'
import type { LeadTeamTokenIdentity, WorkerTeamTokenIdentity } from './team-tokens.ts'
import { readChatTurnSummary } from './chat-turn-summary.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { ensureTestWorkspace } from './testing/test-workspace.ts'
import { initializeGitRepository } from './testing/git.ts'

const WORKSPACE_ID = wsId('ws-team-service')
const LEAD_AGENT_ID = agentId('lead-agent')
const WORKER_AGENT_ID = agentId('worker-agent')
const OTHER_AGENT_ID = agentId('other-agent')
const LEAD_CONVERSATION_ID = conversationId('lead-conversation')
const LEAD_RUN_ID = runId('lead-run')
const GROUP_ID = 'execution-group' as TeamGroupId

interface ServiceHarness {
  dir: string
  store: FileStore
  service: TeamService
  leadAgent: Agent
  workerAgent: Agent
  otherAgent: Agent
  leadConversation: Conversation
  leadIdentity: LeadTeamTokenIdentity
}

function proposal(
  over: Partial<TeamProposalConfig> = {},
): TeamProposalConfig {
  return {
    title: '并行实现与验证',
    summary: '验证动态团队服务层的队列、恢复与执行边界。',
    groups: [
      {
        id: GROUP_ID,
        name: '执行组',
        agentId: WORKER_AGENT_ID,
        memberCount: 2,
        concurrencyLimit: 1,
        access: 'read-only',
        worktreePolicy: 'inherit',
      },
    ],
    tasks: [],
    workerPermissionMode: 'inherit',
    maxConcurrentMembers: 2,
    ...over,
  }
}

async function createHarness(
  options: {
    submitRun?: TeamServiceDeps['submitRun']
    storeWrap?: (store: FileStore) => TeamServiceDeps['store']
    leadWorkDir?: string
  } = {},
): Promise<ServiceHarness> {
  const dir = await makeTempDir('team-service')
  const store = await FileStore.open({ dataDir: join(dir, 'data'), fsync: false })
  await ensureTestWorkspace(store, WORKSPACE_ID)

  const leadAgent = makeAgent({
    id: LEAD_AGENT_ID,
    workspaceId: WORKSPACE_ID,
    name: '负责人助手',
    runtimeKey: 'claude',
    entries: ['chat'],
  })
  const workerAgent = makeAgent({
    id: WORKER_AGENT_ID,
    workspaceId: WORKSPACE_ID,
    name: '执行助手',
    runtimeKey: 'claude',
    entries: ['chat', 'team-member'],
  })
  const otherAgent = makeAgent({
    id: OTHER_AGENT_ID,
    workspaceId: WORKSPACE_ID,
    name: '其他助手',
    runtimeKey: 'claude',
    entries: ['chat', 'team-member'],
  })
  await store.insertAgent(leadAgent)
  await store.insertAgent(workerAgent)
  await store.insertAgent(otherAgent)

  const leadConversation = makeConversation({
    id: LEAD_CONVERSATION_ID,
    workspaceId: WORKSPACE_ID,
    agentId: LEAD_AGENT_ID,
    collaboration: true,
    workDir: options.leadWorkDir ?? null,
  })
  await store.insertConversation(leadConversation)
  await store.insertRun(
    makeRun({
      id: LEAD_RUN_ID,
      workspaceId: WORKSPACE_ID,
      agentId: LEAD_AGENT_ID,
      status: 'running',
      trigger: 'chat',
      subject: { type: 'conversation', id: LEAD_CONVERSATION_ID },
      startedAt: 1,
    }),
  )

  let submitCount = 0
  const defaultSubmit: TeamServiceDeps['submitRun'] = async (request) => {
    submitCount += 1
    return {
      kind: 'accepted',
      runId: request.runId,
      acceptedAt: submitCount,
      deduplicated: false,
    }
  }
  const service = new TeamService({
    store: options.storeWrap ? options.storeWrap(store) : store,
    workspaceId: WORKSPACE_ID,
    workRoot: join(dir, 'work'),
    teamMcpConfigRoot: join(dir, 'team-mcp'),
    defaultRuntimeKey: 'claude',
    daemonUrl: async () => 'http://127.0.0.1:1',
    submitRun: options.submitRun ?? defaultSubmit,
    cancelRun: async () => true,
    mcpInvocation: async () => ({ command: process.execPath, args: ['-e', ''] }),
    warn: () => {},
    info: () => {},
    now: () => 10_000,
  })
  const { identity } = service.tokens.issue({
    kind: 'lead',
    workspaceId: WORKSPACE_ID,
    conversationId: LEAD_CONVERSATION_ID as never,
    runId: LEAD_RUN_ID as RunId,
    teamId: null,
  })

  return {
    dir,
    store,
    service,
    leadAgent,
    workerAgent,
    otherAgent,
    leadConversation,
    leadIdentity: identity as LeadTeamTokenIdentity,
  }
}

async function disposeHarness(harness: ServiceHarness): Promise<void> {
  await harness.service.close()
  await harness.store.close()
  await cleanup(harness.dir)
}

function submittedRun(
  request: SubmitRunRequest,
  teamSource: NonNullable<Run['teamSource']>,
  status: Run['status'] = 'queued',
): Run {
  return makeRun({
    id: request.runId,
    workspaceId: WORKSPACE_ID,
    agentId: request.agentRef.id,
    status,
    trigger: 'team',
    subject: request.subject,
    workDir: request.workDir ?? null,
    teamSource,
    queuedAt: 10_000,
    startedAt: status === 'running' ? 10_001 : null,
    finishedAt: status === 'completed' || status === 'failed' || status === 'cancelled'
      ? 10_002
      : null,
  })
}

test('确认前不创建成员；确认与重复确认保持幂等', async () => {
  const harness = await createHarness()
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal({
      tasks: [
        {
          id: 'task-1' as never,
          targetGroupId: GROUP_ID,
          title: '检查页面',
          instruction: '检查页面结构并汇报',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
    }))
    assert.equal(pending.proposal.status, 'pending')
    assert.equal(pending.members.length, 0)
    assert.equal(pending.groups.length, 0)

    const confirmed = await harness.service.confirmTeam(pending.id)
    assert.equal(confirmed.proposal.status, 'confirmed')
    assert.equal(confirmed.members.length, 2)
    assert.equal(confirmed.members.filter((member) => member.status === 'running').length, 1)
    assert.equal(confirmed.messages.filter((message) => message.messageKind === 'instruction').length, 1)

    const membersBefore = confirmed.members.map((member) => member.id)
    const again = await harness.service.confirmTeam(pending.id)
    assert.deepEqual(again.members.map((member) => member.id), membersBefore)
    assert.equal(again.messages.filter((message) => message.messageKind === 'instruction').length, 1)
  } finally {
    await disposeHarness(harness)
  }
})

test('成员准备失败后保留已确认状态，重试可恢复且不重复创建', async () => {
  let failOnce = true
  let harness: ServiceHarness | null = null
  harness = await createHarness({
    storeWrap: (store) =>
      new Proxy(store, {
        get(target, property, receiver) {
          if (property === 'insertConversation' && failOnce) {
            return async () => {
              failOnce = false
              throw new Error('模拟磁盘暂时不可写')
            }
          }
          const value = Reflect.get(target, property, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
  })
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    await assert.rejects(() => harness!.service.confirmTeam(pending.id), /模拟磁盘暂时不可写/)
    const interrupted = await harness.store.getTeamState(pending.id)
    assert.equal(interrupted?.proposal.status, 'confirmed')
    assert.equal(interrupted?.messages.length, 0)

    const recovered = await harness.service.confirmTeam(pending.id)
    assert.equal(recovered.proposal.status, 'confirmed')
    assert.equal(recovered.members.length, 2)
    assert.ok(recovered.members.every((member) => member.status === 'idle'))
    const conversations = await harness.store.listConversations(WORKSPACE_ID)
    assert.equal(
      conversations.filter((conversation) => conversation.id !== LEAD_CONVERSATION_ID).length,
      2,
    )
  } finally {
    await disposeHarness(harness)
  }
})

test('需要 worktree 时在确认前检查 Git 基线，修复后可继续确认', async () => {
  const harness = await createHarness()
  try {
    const workDir = join(harness.dir, 'workspace')
    await mkdir(workDir, { recursive: true })
    await harness.store.updateConversation(LEAD_CONVERSATION_ID, { workDir })
    const pending = await harness.service.proposeTeam(
      harness.leadIdentity,
      proposal({
        groups: [
          {
            id: GROUP_ID,
            name: '执行组',
            agentId: WORKER_AGENT_ID,
            memberCount: 2,
            concurrencyLimit: 1,
            access: 'write',
            worktreePolicy: 'git-worktree',
          },
        ],
      }),
    )

    const blockedReadiness = await harness.service.pendingProposalWorktreeReadiness(pending.id)
    assert.equal(blockedReadiness.ready, false)
    assert.match(blockedReadiness.reason ?? '', /执行组/)

    await assert.rejects(
      () => harness.service.confirmTeam(pending.id),
      (error: unknown) =>
        error instanceof TeamServiceError &&
        error.code === 'team_worktree_not_ready' &&
        error.message.includes('执行组') &&
        error.message.includes(workDir),
    )
    const blocked = await harness.store.getTeamState(pending.id)
    assert.equal(blocked?.proposal.status, 'pending')
    assert.equal(blocked?.team, null)
    assert.equal(blocked?.members.length, 0)

    await initializeGitRepository(workDir)
    assert.deepEqual(
      await harness.service.pendingProposalWorktreeReadiness(pending.id),
      { ready: true, reason: null },
    )
    const confirmed = await harness.service.confirmTeam(pending.id)
    assert.equal(confirmed.proposal.status, 'confirmed')
    assert.equal(confirmed.worktrees.length, 2)
  } finally {
    await disposeHarness(harness)
  }
})

test('用户显式把待确认方案改为只读时，不会自动确认，并清除 worktree 要求', async () => {
  const harness = await createHarness()
  try {
    const workDir = join(harness.dir, 'workspace')
    await mkdir(workDir, { recursive: true })
    await harness.store.updateConversation(LEAD_CONVERSATION_ID, { workDir })
    const pending = await harness.service.proposeTeam(
      harness.leadIdentity,
      proposal({
        groups: [
          {
            id: GROUP_ID,
            name: '执行组',
            agentId: WORKER_AGENT_ID,
            memberCount: 2,
            concurrencyLimit: 1,
            access: 'write',
            worktreePolicy: 'git-worktree',
          },
        ],
        tasks: [
          {
            id: 'task-1' as never,
            targetGroupId: GROUP_ID,
            title: '修改页面',
            instruction: '修改页面并汇报结果',
            access: 'write',
            delivery: 'queue',
          },
        ],
      }),
    )

    const readOnly = await harness.service.makePendingProposalReadOnly(pending.id)
    assert.equal(readOnly.proposal.status, 'pending')
    assert.equal(readOnly.team, null)
    assert.equal(readOnly.proposal.groups[0]?.access, 'read-only')
    assert.equal(readOnly.proposal.groups[0]?.worktreePolicy, 'inherit')
    assert.equal(readOnly.proposal.tasks[0]?.access, 'read-only')

    const again = await harness.service.makePendingProposalReadOnly(pending.id)
    assert.equal(again.revision, readOnly.revision)

    const confirmed = await harness.service.confirmTeam(pending.id)
    assert.equal(confirmed.proposal.status, 'confirmed')
    await assert.rejects(
      () => harness.service.makePendingProposalReadOnly(pending.id),
      (error: unknown) =>
        error instanceof TeamServiceError && error.code === 'team_proposal_not_pending',
    )
  } finally {
    await disposeHarness(harness)
  }
})

test('批准需要 worktree 的协作变更前检查 Git 基线，修复前保持待批准', async () => {
  const harness = await createHarness()
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    await harness.service.confirmTeam(pending.id)
    const requested = await harness.service.sendInstruction(
      harness.leadIdentity,
      pending.id as TeamId,
      {
        recipient: { kind: 'group', groupId: GROUP_ID },
        body: '修改页面并验证结果',
        summary: '修改页面',
        taskAccess: 'write',
      },
    )
    const changeId = requested.receipt.changeId as TeamChangeId
    assert.ok(changeId)

    await assert.rejects(
      () => harness.service.approveChange(pending.id as TeamId, changeId),
      (error: unknown) =>
        error instanceof TeamServiceError &&
        error.code === 'team_worktree_not_ready' &&
        error.message.includes('执行组'),
    )
    const blocked = await harness.store.getTeamState(pending.id)
    assert.equal(
      blocked?.changes?.find((candidate) => candidate.id === changeId)?.status,
      'pending',
    )
    assert.equal(blocked?.groups[0]?.worktreePolicy, 'inherit')
    assert.equal(blocked?.worktrees.length, 0)

    const repo = join(harness.dir, 'repo')
    await initializeGitRepository(repo)
    await harness.store.updateConversation(LEAD_CONVERSATION_ID, { workDir: repo })
    const approved = await harness.service.approveChange(pending.id as TeamId, changeId)
    assert.equal(approved.change.status, 'approved')
    assert.equal(approved.state.groups[0]?.worktreePolicy, 'git-worktree')
    assert.equal(approved.state.worktrees.length, 2)
  } finally {
    await disposeHarness(harness)
  }
})

test('submitRun 抛错但 Run 已创建时保留受理状态，不重复排队', async () => {
  const calls: RunId[] = []
  const harness = await createHarness({
    submitRun: async (request, _trigger, options) => {
      calls.push(request.runId)
      if (!options?.teamSource) throw new Error('缺少可信团队来源')
      await harness.store.insertRun(submittedRun(request, options.teamSource, 'queued'))
      throw new Error('模拟响应丢失')
    },
  })
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal({
      tasks: [
        {
          id: 'task-1' as never,
          targetGroupId: GROUP_ID,
          title: '执行任务',
          instruction: '执行并汇报',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
    }))
    const state = await harness.service.confirmTeam(pending.id)
    const instruction = state.messages.find((message) => message.messageKind === 'instruction')
    assert.ok(instruction)
    assert.equal(instruction.state, 'accepted')
    assert.ok(instruction.acceptedRunId)
    assert.equal(calls.length, 1)
    assert.ok(await harness.store.getRun(instruction.acceptedRunId))
    assert.equal(state.members.filter((member) => member.status === 'running').length, 1)
  } finally {
    await disposeHarness(harness)
  }
})

test('提交与核对都失败时持久标记未知，恢复不重投，用户确认后只创建一次新投递', async () => {
  const calls: RunId[] = []
  let failRunLookup = false
  let harness: ServiceHarness | null = null
  harness = await createHarness({
    submitRun: async (request, _trigger, options) => {
      calls.push(request.runId)
      if (!options?.teamSource) throw new Error('缺少可信团队来源')
      if (calls.length === 1) {
        failRunLookup = true
        throw new Error('模拟提交响应丢失')
      }
      await harness!.store.insertRun(submittedRun(request, options.teamSource, 'queued'))
      return {
        kind: 'accepted',
        runId: request.runId,
        acceptedAt: 10_000 + calls.length,
        deduplicated: false,
      }
    },
    storeWrap: (store) =>
      new Proxy(store, {
        get(target, property, receiver) {
          if (property === 'getRun' && failRunLookup) {
            return async () => {
              failRunLookup = false
              throw new Error('模拟无法读取 Run')
            }
          }
          const value = Reflect.get(target, property, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
  })
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal({
      tasks: [
        {
          id: 'task-unknown' as never,
          targetGroupId: GROUP_ID,
          title: '不可重复执行的任务',
          instruction: '执行一次并汇报',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
    }))
    const state = await harness.service.confirmTeam(pending.id)
    const message = state.messages.find((candidate) => candidate.messageKind === 'instruction')
    assert.ok(message)
    assert.equal(message.state, 'delivery_unknown')
    assert.ok(message.acceptedRunId)
    assert.equal(state.members.filter((member) => member.status === 'running').length, 1)
    assert.equal(calls.length, 1)

    await harness.service.recover(WORKSPACE_ID)
    const afterRecover = await harness.store.getTeamState(pending.id)
    assert.equal(
      afterRecover?.messages.find((candidate) => candidate.id === message.id)?.state,
      'delivery_unknown',
    )
    assert.equal(calls.length, 1, '恢复不得把结果未知的投递自动重排')

    const recovered = await harness.service.confirmTeamMessageUndelivered(pending.id, message.id)
    const retried = recovered.messages.find((candidate) => candidate.id === message.id)
    assert.equal(retried?.state, 'accepted')
    assert.ok(retried?.acceptedRunId)
    assert.notEqual(retried.acceptedRunId, message.acceptedRunId)
    assert.equal(calls.length, 2)
    assert.ok(await harness.store.getRun(retried.acceptedRunId))
  } finally {
    if (harness) await disposeHarness(harness)
  }
})

test('负责人对汇报的运行绑定到对应团队轮次，完成后正文可随对话回看', async () => {
  let harness: ServiceHarness | null = null
  harness = await createHarness({
    submitRun: async (request, _trigger, options) => {
      if (!options?.teamSource) throw new Error('缺少可信团队来源')
      await harness!.store.insertRun(submittedRun(request, options.teamSource, 'running'))
      return {
        kind: 'accepted',
        runId: request.runId,
        acceptedAt: 10_000,
        deduplicated: false,
      }
    },
  })
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal({
      tasks: [
        {
          id: 'task-report' as never,
          targetGroupId: GROUP_ID,
          title: '检查目录',
          instruction: '检查后向负责人汇报',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
    }))
    const active = await harness.service.confirmTeam(pending.id)
    assert.equal(
      await harness.store.transitionRun(LEAD_RUN_ID, 'running', 'completed', { finishedAt: 9_000 }),
      true,
    )

    const instruction = active.messages.find((message) => message.messageKind === 'instruction')
    assert.ok(instruction?.acceptedRunId && instruction.acceptedSegmentId)
    const segment = active.segments.find((candidate) => candidate.id === instruction.acceptedSegmentId)
    assert.ok(segment)
    const { identity } = harness.service.tokens.issue({
      kind: 'worker',
      workspaceId: WORKSPACE_ID,
      teamId: active.id,
      memberId: segment.memberId,
      segmentId: segment.id,
      runId: instruction.acceptedRunId,
    })
    const reported = await harness.service.report(
      identity as WorkerTeamTokenIdentity,
      { body: '目录为空，没有发现需要修改的文件。', outcome: 'done', bodyFormat: 'text/markdown' },
      'empty-directory-report',
    )
    const reportMessage = reported.state.messages.find(
      (message) => message.messageKind === 'report' && message.sender.kind === 'member',
    )
    assert.ok(reportMessage?.acceptedRunId)
    const leadRunId = reportMessage.acceptedRunId

    let turns = await harness.store.listChatTurns(LEAD_CONVERSATION_ID)
    const reportTurn = turns.find(
      (turn) => turn.origin.kind === 'team' && turn.origin.messageId === reportMessage.id,
    )
    assert.ok(reportTurn)
    assert.equal(reportTurn.runId, leadRunId)
    assert.equal(
      turns.filter((turn) => turn.origin.kind === 'team' && turn.origin.messageId === reportMessage.id).length,
      1,
    )

    // 模拟旧数据或中途崩溃时只落了报告、没有完成轮次关联；负责人运行收口应幂等补齐。
    await harness.store.insertChatTurn({ ...reportTurn, runId: null })
    const beforeFinish = (await harness.store.listChatTurns(LEAD_CONVERSATION_ID)).length
    assert.equal(
      await harness.store.transitionRun(leadRunId, 'running', 'completed', { finishedAt: 10_900 }),
      true,
    )
    await harness.store.writeRunOutcome(leadRunId, {
      finalText: '已检查空目录并整理 3 条后续建议。',
      taskBlock: null,
      toolCount: 2,
      savedAt: 10_900,
    })
    const finishedRun = await harness.store.getRun(leadRunId)
    assert.ok(finishedRun)
    await harness.service.runFinished(finishedRun)
    await harness.service.runFinished(finishedRun)

    turns = await harness.store.listChatTurns(LEAD_CONVERSATION_ID)
    assert.equal(turns.length, beforeFinish, '补齐关联不能重复创建聊天轮次')
    const rebound = turns.find(
      (turn) => turn.origin.kind === 'team' && turn.origin.messageId === reportMessage.id,
    )
    assert.equal(rebound?.runId, leadRunId)
    const summary = await readChatTurnSummary(harness.store, leadRunId)
    assert.equal(summary.output, '已检查空目录并整理 3 条后续建议。')
    assert.equal(summary.toolCount, 2)
  } finally {
    if (harness) await disposeHarness(harness)
  }
})

test('旧 Run 已终态时新的派发不会复用编号并得到 deduplicated 假受理', async () => {
  const submitted: RunId[] = []
  const harness = await createHarness({
    submitRun: async (request, _trigger, options) => {
      submitted.push(request.runId)
      if (!options?.teamSource) throw new Error('缺少可信团队来源')
      await harness.store.insertRun(
        submittedRun(
          request,
          options.teamSource,
          submitted.length === 1 ? 'completed' : 'queued',
        ),
      )
      return {
        kind: 'accepted',
        runId: request.runId,
        acceptedAt: 10_000 + submitted.length,
        deduplicated: false,
      }
    },
  })
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal({
      tasks: [
        {
          id: 'task-1' as never,
          targetGroupId: GROUP_ID,
          title: '执行任务',
          instruction: '执行并汇报',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
    }))
    const state = await harness.service.confirmTeam(pending.id)
    const message = state.messages.find((candidate) => candidate.messageKind === 'instruction')
    assert.ok(message?.acceptedRunId)
    const firstRunId = message.acceptedRunId

    const requeued = requeueClaimedTeamMessage(state, {
      messageId: message.id,
      runId: firstRunId,
      reason: '模拟恢复后重新派发',
      now: 10_010,
    })
    assert.equal(await harness.store.updateTeamState(state.id, state.revision, requeued), true)

    await harness.service.recover(WORKSPACE_ID)
    assert.equal(submitted.length, 2)
    assert.notEqual(submitted[1], firstRunId)
    assert.ok(await harness.store.getRun(submitted[1]!))
  } finally {
    await disposeHarness(harness)
  }
})

test('向已有工作组加入不同基础智能体时明确拒绝', async () => {
  const harness = await createHarness()
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    await harness.service.confirmTeam(pending.id)
    await assert.rejects(
      () => harness.service.addMember(harness.leadIdentity, pending.id as TeamId, {
        agentId: OTHER_AGENT_ID,
        groupId: GROUP_ID,
      }),
      (error: unknown) => {
        assert.ok(error instanceof TeamRuleError)
        assert.equal(error.details['rule'], 'group-agent-mismatch')
        return true
      },
    )
  } finally {
    await disposeHarness(harness)
  }
})

test('只读任务准备为共享检出并启用可执行的只读沙箱', async () => {
  let harness: ServiceHarness | null = null
  harness = await createHarness({
    submitRun: async (request, _trigger, options) => {
      if (!options?.teamSource) throw new Error('缺少可信团队来源')
      await harness!.store.insertRun(submittedRun(request, options.teamSource, 'queued'))
      return {
        kind: 'accepted',
        runId: request.runId,
        acceptedAt: 10_000,
        deduplicated: false,
      }
    },
  })
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal({
      tasks: [
        {
          id: 'task-1' as never,
          targetGroupId: GROUP_ID,
          title: '只读检查',
          instruction: '检查但不得修改共享工作区',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
    }))
    const state = await harness.service.confirmTeam(pending.id)
    const message = state.messages.find((candidate) => candidate.messageKind === 'instruction')
    assert.ok(message?.acceptedRunId)
    const run = await harness.store.getRun(message.acceptedRunId)
    assert.ok(run)

    const prepared = await harness.service.prepareRun(run)
    assert.ok(prepared)
    assert.deepEqual(prepared.team, { role: 'worker', readOnly: true })
    assert.equal(prepared.sharedReadOnly, true)
    assert.deepEqual(prepared.sandbox, { mode: 'read-only' })
    await prepared.cleanup()
  } finally {
    await disposeHarness(harness)
  }
})

test('协作对话的 Lead 运行获得协作工具，但不会直接拼接提示词', async () => {
  const harness = await createHarness()
  try {
    const run = await harness.store.getRun(LEAD_RUN_ID)
    assert.ok(run)
    const prepared = await harness.service.prepareRun(run)
    assert.ok(prepared)
    assert.deepEqual(prepared.team, { role: 'lead' })
    assert.equal(prepared.prompt, null)
    await prepared.cleanup()
  } finally {
    await disposeHarness(harness)
  }
})

test('成员候选分别报告入口和运行时资格，只有两者都满足才可加入', async () => {
  const harness = await createHarness()
  try {
    const codexAgent = makeAgent({
      id: agentId('candidate-codex'),
      workspaceId: WORKSPACE_ID,
      name: 'Codex 成员',
      runtimeKey: 'codex',
      entries: ['chat', 'team-member'],
    })
    const noEntryAgent = makeAgent({
      id: agentId('candidate-no-team-entry'),
      workspaceId: WORKSPACE_ID,
      name: '没有协作入口',
      runtimeKey: 'claude',
      entries: ['chat'],
    })
    await harness.store.insertAgent(codexAgent)
    await harness.store.insertAgent(noEntryAgent)

    const candidates = await harness.service.availableAgents(harness.leadIdentity)
    const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]))
    assert.equal(byId.get(WORKER_AGENT_ID)?.canJoinTeam, true)
    assert.equal(byId.get(codexAgent.id)?.runtimeSupported, false)
    assert.equal(byId.get(codexAgent.id)?.canJoinTeam, false, '入口存在但 runtime 不支持，仍不能加入')
    assert.equal(byId.get(noEntryAgent.id)?.runtimeSupported, true)
    assert.equal(byId.get(noEntryAgent.id)?.canJoinTeam, false, 'runtime 支持但没有入口，仍不能加入')
  } finally {
    await disposeHarness(harness)
  }
})

test('普通对话即使执行者没有协作限制，也不会获得 Lead 工具', async () => {
  const harness = await createHarness()
  try {
    const ordinaryConversationId = conversationId('ordinary-conversation')
    const ordinaryRunId = runId('ordinary-run')
    await harness.store.insertConversation(
      makeConversation({
        id: ordinaryConversationId,
        workspaceId: WORKSPACE_ID,
        agentId: LEAD_AGENT_ID,
      }),
    )
    await harness.store.insertRun(
      makeRun({
        id: ordinaryRunId,
        workspaceId: WORKSPACE_ID,
        agentId: LEAD_AGENT_ID,
        status: 'running',
        trigger: 'chat',
        subject: { type: 'conversation', id: ordinaryConversationId },
        startedAt: 1,
      }),
    )
    const run = await harness.store.getRun(ordinaryRunId)
    assert.ok(run)
    assert.equal(await harness.service.prepareRun(run), null)
  } finally {
    await disposeHarness(harness)
  }
})

test('普通对话的 Lead 凭据不能调用协作工具', async () => {
  const harness = await createHarness()
  try {
    const ordinaryConversationId = conversationId('ordinary-conversation-with-token')
    const ordinaryRunId = runId('ordinary-run-with-token')
    await harness.store.insertConversation(
      makeConversation({
        id: ordinaryConversationId,
        workspaceId: WORKSPACE_ID,
        agentId: LEAD_AGENT_ID,
      }),
    )
    await harness.store.insertRun(
      makeRun({
        id: ordinaryRunId,
        workspaceId: WORKSPACE_ID,
        agentId: LEAD_AGENT_ID,
        status: 'running',
        trigger: 'chat',
        subject: { type: 'conversation', id: ordinaryConversationId },
        startedAt: 1,
      }),
    )
    const { identity } = harness.service.tokens.issue({
      kind: 'lead',
      workspaceId: WORKSPACE_ID,
      conversationId: ordinaryConversationId,
      runId: ordinaryRunId,
      teamId: null,
    })

    await assert.rejects(
      () => harness.service.proposeTeam(identity as LeadTeamTokenIdentity, proposal()),
      (error: unknown) => {
        assert.ok(error instanceof TeamServiceError)
        assert.equal(error.code, 'collaboration_required')
        return true
      },
    )
  } finally {
    await disposeHarness(harness)
  }
})

test('Lead 凭据必须绑定当前对话的执行者 Run', async () => {
  const harness = await createHarness()
  try {
    const wrongRunId = runId('lead-conversation-wrong-agent-run')
    await harness.store.insertRun(
      makeRun({
        id: wrongRunId,
        workspaceId: WORKSPACE_ID,
        agentId: WORKER_AGENT_ID,
        status: 'running',
        trigger: 'chat',
        subject: { type: 'conversation', id: LEAD_CONVERSATION_ID },
        startedAt: 1,
      }),
    )
    const { identity } = harness.service.tokens.issue({
      kind: 'lead',
      workspaceId: WORKSPACE_ID,
      conversationId: LEAD_CONVERSATION_ID,
      runId: wrongRunId,
      teamId: null,
    })

    await assert.rejects(
      () => harness.service.proposeTeam(identity as LeadTeamTokenIdentity, proposal()),
      (error: unknown) => {
        assert.ok(error instanceof TeamServiceError)
        assert.equal(error.code, 'lead_run_mismatch')
        return true
      },
    )
  } finally {
    await disposeHarness(harness)
  }
})

test('清理过期 MCP 配置时不会影响其他 daemon 正在使用的配置', async () => {
  let first: ServiceHarness | null = null
  first = await createHarness({
    submitRun: async (request, _trigger, options) => {
      if (!options?.teamSource) throw new Error('缺少可信团队来源')
      await first!.store.insertRun(submittedRun(request, options.teamSource, 'queued'))
      return {
        kind: 'accepted',
        runId: request.runId,
        acceptedAt: 10_000,
        deduplicated: false,
      }
    },
  })
  const second = await createHarness()
  try {
    const pending = await first.service.proposeTeam(first.leadIdentity, proposal({
      tasks: [
        {
          id: 'task-mcp-root' as never,
          targetGroupId: GROUP_ID,
          title: '准备 MCP 配置',
          instruction: '读取自己的 MCP 配置',
          access: 'read-only',
          delivery: 'queue',
        },
      ],
    }))
    const confirmed = await first.service.confirmTeam(pending.id)
    const message = confirmed.messages.find((candidate) => candidate.messageKind === 'instruction')
    assert.ok(message?.acceptedRunId)
    const run = await first.store.getRun(message.acceptedRunId)
    assert.ok(run)
    const prepared = await first.service.prepareRun(run)
    assert.ok(prepared)
    const flag = prepared.managedAppend?.indexOf('--mcp-config') ?? -1
    assert.ok(flag >= 0)
    const configPath = prepared.managedAppend?.[flag + 1]
    assert.ok(configPath)

    await second.service.recover(WORKSPACE_ID)

    const config = JSON.parse(await readFile(configPath, 'utf8')) as {
      mcpServers?: { agentdeck?: unknown }
    }
    assert.ok(config.mcpServers?.agentdeck)
    await prepared.cleanup()
  } finally {
    await disposeHarness(first)
    await disposeHarness(second)
  }
})

for (const [workerPermissionMode, expected] of [
  ['inherit', undefined],
  ['auto', 'auto'],
  ['bypass', 'bypassPermissions'],
] as const) {
  test(`Worker 权限模式 ${workerPermissionMode} 写入运行准备结果`, async () => {
    let harness: ServiceHarness | null = null
    harness = await createHarness({
      submitRun: async (request, _trigger, options) => {
        if (!options?.teamSource) throw new Error('缺少可信团队来源')
        await harness!.store.insertRun(submittedRun(request, options.teamSource, 'queued'))
        return {
          kind: 'accepted',
          runId: request.runId,
          acceptedAt: 10_000,
          deduplicated: false,
        }
      },
    })
    try {
      const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal({
        workerPermissionMode,
        tasks: [
          {
            id: 'task-permission' as never,
            targetGroupId: GROUP_ID,
            title: '检查权限模式',
            instruction: '执行并汇报',
            access: 'read-only',
            delivery: 'queue',
          },
        ],
      }))
      const state = await harness.service.confirmTeam(pending.id)
      const message = state.messages.find((candidate) => candidate.messageKind === 'instruction')
      assert.ok(message?.acceptedRunId)
      const run = await harness.store.getRun(message.acceptedRunId)
      assert.ok(run)

      const prepared = await harness.service.prepareRun(run)
      assert.ok(prepared)
      assert.equal(prepared.runtimePermissionMode, expected)
      await prepared.cleanup()
    } finally {
      await disposeHarness(harness)
    }
  })
}

test('工作组满员时加成员先生成变更，批准后才创建成员并扩容', async () => {
  const harness = await createHarness()
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    const confirmed = await harness.service.confirmTeam(pending.id)
    assert.equal(confirmed.members.length, 2)

    const requested = await harness.service.addMember(
      harness.leadIdentity,
      pending.id as TeamId,
      {
        agentId: WORKER_AGENT_ID,
        groupId: GROUP_ID,
        displayName: '第三位成员',
        label: 'worker-third',
      },
    )
    assert.equal(requested.members.length, 2, '批准前不能创建成员')
    assert.equal(requested.groups[0]?.capacity, 2, '批准前不能扩大容量')
    const change = requested.changes?.find((candidate) => candidate.status === 'pending')
    assert.ok(change)
    assert.equal(change.groupPatches[0]?.capacity, 3)
    assert.equal(change.members.length, 1)

    const approved = await harness.service.approveChange(
      pending.id as TeamId,
      change.id,
    )
    assert.equal(approved.change.status, 'approved')
    assert.equal(approved.state.members.length, 3)
    assert.equal(approved.state.groups[0]?.capacity, 3)
    const added = approved.state.members.find((member) => member.displayName === '第三位成员')
    assert.ok(added)
    assert.equal(added.status, 'idle')
    assert.ok(added.currentSegmentId)
  } finally {
    await disposeHarness(harness)
  }
})

test('拒绝协作变更保留原成员、容量与任务队列', async () => {
  const harness = await createHarness()
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    const confirmed = await harness.service.confirmTeam(pending.id)
    const early = await harness.service.requestChange(
      harness.leadIdentity,
      pending.id as TeamId,
      {
        reason: '补充一个验证工作组',
        summary: '增加只读验证组，用于后续独立检查',
        groups: [
          {
            id: 'verification-group' as TeamGroupId,
            name: '验证组',
            agentId: WORKER_AGENT_ID,
            memberCount: 1,
            concurrencyLimit: 1,
            access: 'read-only',
            worktreePolicy: 'inherit',
          },
        ],
        groupPatches: [],
        members: [],
      },
    )
    assert.equal(early.state.groups.length, confirmed.groups.length)
    assert.equal(early.state.members.length, confirmed.members.length)

    const declined = await harness.service.declineChange(
      pending.id as TeamId,
      early.change.id,
    )
    assert.equal(declined.change.status, 'declined')
    assert.deepEqual(
      declined.state.groups.map((group) => group.id),
      confirmed.groups.map((group) => group.id),
    )
    assert.deepEqual(
      declined.state.members.map((member) => member.id),
      confirmed.members.map((member) => member.id),
    )
    assert.deepEqual(
      declined.state.messages.map((message) => message.id),
      confirmed.messages.map((message) => message.id),
    )
  } finally {
    await disposeHarness(harness)
  }
})

test('只读组收到写任务先生成变更，批准后切换新 worktree 与会话段再派发', async () => {
  let harness: ServiceHarness | null = null
  harness = await createHarness()
  try {
    const repo = join(harness.dir, 'repo')
    await initializeGitRepository(repo)
    await harness.store.updateConversation(LEAD_CONVERSATION_ID, { workDir: repo })

    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    const confirmed = await harness.service.confirmTeam(pending.id)
    const oldSegments = confirmed.segments.map((segment) => segment.id)
    assert.equal(confirmed.groups[0]?.access, 'read-only')
    assert.ok(confirmed.segments.every((segment) => segment.worktreeId === null))

    const requested = await harness.service.sendInstruction(
      harness.leadIdentity,
      pending.id as TeamId,
      {
        recipient: { kind: 'group', groupId: GROUP_ID },
        body: '修改页面并验证结果',
        summary: '修改页面',
        taskAccess: 'write',
      },
    )
    assert.equal(requested.receipt.state, 'pending')
    assert.ok(requested.receipt.changeId)
    assert.equal(requested.state.members.length, 2)
    assert.equal(
      requested.state.messages.filter((message) => message.messageKind === 'instruction').length,
      0,
      '批准前不能把写任务入队',
    )
    const change = requested.state.changes?.find(
      (candidate) => candidate.id === requested.receipt.changeId,
    )
    assert.ok(change)
    assert.deepEqual(change.groupPatches[0], {
      groupId: GROUP_ID,
      access: 'write',
      worktreePolicy: 'git-worktree',
    })
    assert.equal(change.instruction?.taskAccess, 'write')

    const approved = await harness.service.approveChange(
      pending.id as TeamId,
      change.id as TeamChangeId,
    )
    const group = approved.state.groups.find((candidate) => candidate.id === GROUP_ID)
    assert.equal(group?.access, 'write')
    assert.equal(group?.worktreePolicy, 'git-worktree')
    assert.equal(approved.state.worktrees.length, 2)
    assert.ok(group !== undefined && approved.state.members.every((member) => {
      const segment = approved.state.segments.find((candidate) => candidate.id === member.currentSegmentId)
      return segment !== undefined && oldSegments.includes(segment.id) === false && segment.worktreeId !== null
    }))
    assert.ok(
      approved.state.segments
        .filter((segment) => oldSegments.includes(segment.id))
        .every((segment) => segment.status === 'retired'),
    )
    const instruction = approved.state.messages.find((message) => message.messageKind === 'instruction')
    assert.ok(instruction)
    assert.equal(instruction.taskAccess, 'write')
    assert.equal(instruction.state, 'accepted')
    assert.equal(approved.state.members.filter((member) => member.status === 'running').length, 1)
  } finally {
    if (harness) await disposeHarness(harness)
  }
})

test('协作变更拒绝非 Claude 运行时、没有成员入口的智能体和动态权限调整', async () => {
  const harness = await createHarness()
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    await harness.service.confirmTeam(pending.id)

    const codexAgent = makeAgent({
      id: 'codex-agent',
      workspaceId: WORKSPACE_ID,
      name: 'Codex 助手',
      runtimeKey: 'codex',
      entries: ['chat', 'team-member'],
    })
    const disabledAgent = makeAgent({
      id: 'disabled-agent',
      workspaceId: WORKSPACE_ID,
      name: '无成员入口',
      runtimeKey: 'claude',
      entries: ['chat'],
    })
    await harness.store.insertAgent(codexAgent)
    await harness.store.insertAgent(disabledAgent)

    await assert.rejects(
      () => harness.service.requestChange(harness.leadIdentity, pending.id as TeamId, {
        reason: '增加 Codex 成员',
        summary: '增加 Codex 工作组',
        groups: [{
          id: 'codex-group' as TeamGroupId,
          name: 'Codex 组',
          agentId: codexAgent.id,
          memberCount: 1,
          concurrencyLimit: 1,
          access: 'read-only',
          worktreePolicy: 'inherit',
        }],
        groupPatches: [],
        members: [],
      }),
      (error: unknown) => {
        assert.ok(error instanceof TeamServiceError)
        assert.equal(error.code, 'team_runtime_unsupported')
        return true
      },
    )
    await assert.rejects(
      () => harness.service.requestChange(harness.leadIdentity, pending.id as TeamId, {
        reason: '增加禁用成员',
        summary: '增加禁用成员所在的工作组',
        groups: [{
          id: 'disabled-group' as TeamGroupId,
          name: '禁用组',
          agentId: disabledAgent.id,
          memberCount: 1,
          concurrencyLimit: 1,
          access: 'read-only',
          worktreePolicy: 'inherit',
        }],
        groupPatches: [],
        members: [],
      }),
      (error: unknown) => {
        assert.ok(error instanceof TeamServiceError)
        assert.equal(error.code, 'agent_cannot_be_member')
        return true
      },
    )
    await assert.rejects(
      () => harness.service.requestChange(harness.leadIdentity, pending.id as TeamId, {
        reason: '修改 Worker 权限',
        summary: '将成员权限调整为自动确认',
        groups: [],
        groupPatches: [],
        members: [],
        workerPermissionMode: 'auto',
      }),
      (error: unknown) => {
        assert.ok(error instanceof TeamServiceError)
        assert.equal(error.code, 'team_permission_change_unsupported')
        return true
      },
    )
    const after = await harness.store.getTeamState(pending.id)
    assert.equal(after?.changes?.filter((change) => change.status === 'pending').length ?? 0, 0)
  } finally {
    await disposeHarness(harness)
  }
})

test('确认方案时再次检查成员入口，提议后被取消入口的智能体不能成为成员', async () => {
  const harness = await createHarness()
  try {
    const pending = await harness.service.proposeTeam(harness.leadIdentity, proposal())
    await harness.store.insertAgent({ ...harness.workerAgent, entries: ['chat'] })
    await assert.rejects(
      () => harness.service.confirmTeam(pending.id),
      (error: unknown) => {
        assert.ok(error instanceof TeamServiceError)
        assert.equal(error.code, 'agent_cannot_be_member')
        return true
      },
    )
  } finally {
    await disposeHarness(harness)
  }
})
