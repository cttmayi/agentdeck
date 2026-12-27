import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ConversationId, RunId, TeamId, TeamMemberId, WorkspaceId } from '@agentdeck/protocol'
import { TeamTokenRegistry } from './team-tokens.ts'

describe('Team 短期 token', () => {
  test('token 不可猜且只能解析到签发时绑定的身份', () => {
    const registry = new TeamTokenRegistry()
    const issued = registry.issue({
      kind: 'lead',
      workspaceId: 'ws-1' as WorkspaceId,
      conversationId: 'conv-1' as ConversationId,
      runId: 'run-1' as RunId,
      teamId: null,
    })
    assert.match(issued.token, /^adt_[A-Za-z0-9_-]{43}$/)
    assert.deepEqual(registry.resolve(issued.token), issued.identity)
    assert.equal(registry.resolve(`${issued.token}x`), null)
  })

  test('Run 结束时撤销该 Run 的全部凭据，重启等价于 clear', () => {
    const registry = new TeamTokenRegistry()
    const lead = registry.issue({
      kind: 'lead',
      workspaceId: 'ws-1' as WorkspaceId,
      conversationId: 'conv-1' as ConversationId,
      runId: 'run-1' as RunId,
      teamId: 'team-1' as TeamId,
    })
    const worker = registry.issue({
      kind: 'worker',
      workspaceId: 'ws-1' as WorkspaceId,
      teamId: 'team-1' as TeamId,
      memberId: 'member-1' as TeamMemberId,
      segmentId: 'segment-1' as never,
      runId: 'run-2' as RunId,
    })
    assert.equal(registry.revokeRun('run-1' as RunId), 1)
    assert.equal(registry.resolve(lead.token), null)
    assert.deepEqual(registry.resolve(worker.token), worker.identity)
    registry.clear()
    assert.equal(registry.size, 0)
    assert.equal(registry.resolve(worker.token), null)
  })
})
