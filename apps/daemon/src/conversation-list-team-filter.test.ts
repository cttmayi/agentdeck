import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agentId,
  makeAgent,
  makeConversation,
  makeTeamState,
} from '@agentdeck/domain/testing'
import type { ConversationId, TeamState } from '@agentdeck/protocol'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function memberSegment(
  index: number,
  conversation: ConversationId,
  status: 'ready' | 'retired',
): TeamState['segments'][number] {
  return {
    id: `member-segment-${index}` as never,
    memberId: `member-${index}` as never,
    generation: index,
    profileRevisionId: `profile-${index}` as never,
    agentId: agentId(`worker-agent-${index}`),
    conversationId: conversation,
    workDir: `/tmp/member-${index}`,
    runtimeKey: 'claude',
    model: null,
    provider: null,
    effort: null,
    fast: false,
    worktreeId: null,
    status,
    createdAt: index,
    retiredAt: status === 'retired' ? index + 100 : null,
  }
}

test('普通对话列表只显示用户对话与 Lead 对话，隐藏当前和历史 Worker 会话', async () => {
  const dataDir = await makeTempDir('conversation-list-team-filter-data')
  const workRoot = await makeTempDir('conversation-list-team-filter-work')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      workRoot,
      port: 0,
      fsync: false,
      backend: {
        key: 'claude',
        protocol: 'stream-json',
        rejectDetectable: true,
        async probe() {
          return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
        },
        async execute() {
          throw new Error('本测试只检查对话列表，不执行 run')
        },
      } as never,
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: () => {},
    })
    const [workspaceId] = await daemon.store.listWorkspaceIds()
    assert.ok(workspaceId)

    const leadAgent = makeAgent({ id: 'filter-lead-agent', workspaceId })
    const workerAgent = makeAgent({ id: 'filter-worker-agent', workspaceId })
    await daemon.store.insertAgent(leadAgent)
    await daemon.store.insertAgent(workerAgent)

    const normalConversation = makeConversation({
      id: 'conv-filter-normal',
      workspaceId,
      agentId: workerAgent.id,
      title: '普通对话',
    })
    const leadConversation = makeConversation({
      id: 'conv-filter-lead',
      workspaceId,
      agentId: leadAgent.id,
      title: 'Lead 对话',
    })
    const activeWorkerConversation = makeConversation({
      id: 'conv-filter-worker-active',
      workspaceId,
      agentId: workerAgent.id,
      title: '当前 Worker',
    })
    const retiredWorkerConversation = makeConversation({
      id: 'conv-filter-worker-retired',
      workspaceId,
      agentId: workerAgent.id,
      title: '历史 Worker',
    })
    for (const conversation of [
      normalConversation,
      leadConversation,
      activeWorkerConversation,
      retiredWorkerConversation,
    ]) {
      await daemon.store.insertConversation(conversation)
    }

    await daemon.store.insertTeamState(
      makeTeamState({
        id: 'team-filter-worker-conversations',
        workspaceId,
        proposal: {
          leadConversationId: leadConversation.id,
          leadAgentId: leadAgent.id,
        },
        segments: [
          memberSegment(1, activeWorkerConversation.id, 'ready'),
          memberSegment(2, retiredWorkerConversation.id, 'retired'),
        ],
      }),
    )

    const response = await fetch(`${daemon.url}/api/conversations`)
    assert.equal(response.status, 200)
    const body = (await response.json()) as { items: Array<{ id: string }> }
    const ids = new Set(body.items.map((item) => item.id))

    assert.ok(ids.has(normalConversation.id), '普通用户对话应保留')
    assert.ok(ids.has(leadConversation.id), 'Lead 对话应保留')
    assert.equal(ids.has(activeWorkerConversation.id), false, '当前 Worker 会话不应进入普通对话列表')
    assert.equal(ids.has(retiredWorkerConversation.id), false, '历史 Worker 会话也不应进入普通对话列表')
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
    await cleanup(workRoot)
  }
})
