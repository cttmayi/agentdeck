import type { Store } from '@agentdeck/domain'
import type { ConversationId, WorkspaceId } from '@agentdeck/protocol'

export async function migrateCollaborationConversations(
  store: Store,
  workspaceId: WorkspaceId,
): Promise<number> {
  const leadConversationIds = new Set(
    (await store.listTeamStates(workspaceId)).map(
      (state) => state.proposal.leadConversationId as ConversationId,
    ),
  )
  let migrated = 0
  for (const conversationId of leadConversationIds) {
    const conversation = await store.getConversation(conversationId)
    if (
      !conversation ||
      conversation.workspaceId !== workspaceId ||
      conversation.collaboration === true
    ) {
      continue
    }
    await store.updateConversation(conversationId, { collaboration: true })
    migrated += 1
  }
  return migrated
}
