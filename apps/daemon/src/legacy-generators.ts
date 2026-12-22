import type { Store } from '@agentdeck/domain'
import type { Agent, AgentId, WorkspaceId } from '@agentdeck/protocol'
import {
  PLATFORM_SLOTS,
  loadSlotTable,
  resolveSlot,
  saveSlotTable,
  type SlotTable,
} from './platform-slots.ts'

export const RETIRED_GENERATOR_SLOTS = ['drafter', 'agent-maker', 'workflow-maker'] as const
export type RetiredGeneratorSlot = (typeof RETIRED_GENERATOR_SLOTS)[number]

export type RetiredGenerator = {
  slot: RetiredGeneratorSlot
  agentId: AgentId
  name: string
}

export function isRetiredGeneratorSlot(value: string): value is RetiredGeneratorSlot {
  return (RETIRED_GENERATOR_SLOTS as readonly string[]).includes(value)
}

export async function retireLegacyGeneratorAgents(
  store: Store,
  workspaceId: WorkspaceId,
): Promise<{ removed: RetiredGenerator[] }> {
  const table: SlotTable = await loadSlotTable(store, workspaceId)
  const manager = await resolveSlot(store, workspaceId, table, 'platform-manager')
  if (manager === null) return { removed: [] }

  const protectedIds = new Set(
    PLATFORM_SLOTS.filter((slot) => !isRetiredGeneratorSlot(slot))
      .map((slot) => table[slot])
      .filter((id): id is string => id !== undefined),
  )
  const removed: RetiredGenerator[] = []
  let changed = false
  for (const slot of RETIRED_GENERATOR_SLOTS) {
    const agent: Agent | null = await resolveSlot(store, workspaceId, table, slot)
    if (agent !== null && !protectedIds.has(agent.id)) {
      const deleted = await store.deleteAgent(agent.id)
      if (!deleted) continue
      removed.push({ slot, agentId: agent.id, name: agent.name })
      changed = true
    }
    if (table[slot] !== undefined) {
      delete table[slot]
      changed = true
    }
  }

  if (changed) await saveSlotTable(store, workspaceId, table)
  return { removed }
}
