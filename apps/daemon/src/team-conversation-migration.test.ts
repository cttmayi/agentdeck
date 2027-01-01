import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FileStore } from '@agentdeck/store-file'
import {
  conversationId,
  makeConversation,
  makeTeamState,
  wsId,
} from '@agentdeck/domain/testing'
import { migrateCollaborationConversations } from './team-conversation-migration.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { ensureTestWorkspace } from './testing/test-workspace.ts'

const WS = wsId('ws-team-conversation-migration')
const OTHER_WS = wsId('ws-team-conversation-migration-other')

test('已有协作方案的 Lead 对话迁移为协作对话，普通对话不受影响', async () => {
  const dir = await makeTempDir('team-conversation-migration')
  const store = await FileStore.open({ dataDir: dir, fsync: false })
  await ensureTestWorkspace(store, WS)
  try {
    const leadConversationId = conversationId('legacy-lead')
    const ordinaryConversationId = conversationId('ordinary')
    await store.insertConversation(
      makeConversation({
        id: leadConversationId,
        workspaceId: WS,
      }),
    )
    await store.insertConversation(
      makeConversation({
        id: ordinaryConversationId,
        workspaceId: WS,
      }),
    )
    await store.insertTeamState(
      makeTeamState({
        id: 'legacy-team',
        workspaceId: WS,
        proposal: { leadConversationId },
      }),
    )

    const migrated = await migrateCollaborationConversations(store, WS)
    assert.equal(migrated, 1)

    const lead = await store.getConversation(leadConversationId)
    assert.equal(lead?.collaboration, true)
    const ordinary = await store.getConversation(ordinaryConversationId)
    assert.equal(ordinary?.collaboration, undefined)

    const again = await migrateCollaborationConversations(store, WS)
    assert.equal(again, 0, '第二遍不再写')
  } finally {
    await store.close()
    await cleanup(dir)
  }
})

test('多个协作方案指向同一 Lead 对话时只标记一次', async () => {
  const dir = await makeTempDir('team-conversation-migration-shared')
  const store = await FileStore.open({ dataDir: dir, fsync: false })
  await ensureTestWorkspace(store, WS)
  try {
    const leadConversationId = conversationId('shared-lead')
    await store.insertConversation(
      makeConversation({
        id: leadConversationId,
        workspaceId: WS,
      }),
    )
    for (const id of ['first-team', 'second-team']) {
      await store.insertTeamState(
        makeTeamState({
          id,
          workspaceId: WS,
          proposal: { leadConversationId },
        }),
      )
    }

    const migrated = await migrateCollaborationConversations(store, WS)
    assert.equal(migrated, 1)
    const lead = await store.getConversation(leadConversationId)
    assert.equal(lead?.collaboration, true)
  } finally {
    await store.close()
    await cleanup(dir)
  }
})

test('当前工作区的团队状态误指向其他工作区对话时，不跨工作区修改', async () => {
  const dir = await makeTempDir('team-conversation-migration-workspace')
  const store = await FileStore.open({ dataDir: dir, fsync: false })
  await ensureTestWorkspace(store, WS)
  await ensureTestWorkspace(store, OTHER_WS)
  try {
    const leadConversationId = conversationId('other-workspace-lead')
    await store.insertConversation(
      makeConversation({
        id: leadConversationId,
        workspaceId: OTHER_WS,
      }),
    )
    await store.insertTeamState(
      makeTeamState({
        id: 'workspace-team-with-other-conversation',
        workspaceId: WS,
        proposal: { leadConversationId },
      }),
    )

    const migrated = await migrateCollaborationConversations(store, WS)
    assert.equal(migrated, 0)
    const lead = await store.getConversation(leadConversationId)
    assert.equal(lead?.collaboration, undefined)
  } finally {
    await store.close()
    await cleanup(dir)
  }
})
