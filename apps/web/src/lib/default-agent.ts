import type { Agent } from './api.ts'
import { hasEntry } from './members.ts'

export function resolveEffectiveDefaultAgentId(
  agents: readonly Agent[],
  preferred: string | null,
): string | null {
  const executors = agents.filter((agent) => hasEntry(agent, 'task') && hasEntry(agent, 'chat'))
  if (preferred && executors.some((agent) => agent.id === preferred)) return preferred
  return executors[0]?.id ?? null
}
