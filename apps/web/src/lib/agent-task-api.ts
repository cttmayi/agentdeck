import type { Agent } from './api.ts'
import { hasEntry, isPlatformMember } from './members.ts'

export type AgentTaskApiState = 'callable' | 'disabled' | 'platform'

export function agentTaskApiState(agent: Agent): AgentTaskApiState {
  if (hasEntry(agent, 'task')) return 'callable'
  return isPlatformMember(agent) ? 'platform' : 'disabled'
}

export interface AgentTaskApiExamples {
  curl: string
  javascript: string
}

export function buildAgentTaskApiExamples(origin: string, agentId: string): AgentTaskApiExamples {
  const endpoint = `${origin}/api/task`
  const prompt = '检查当前改动，找出可能出错的边界'
  const body = JSON.stringify({ agent: agentId, prompt }, null, 2)

  return {
    curl: `curl '${endpoint}' \\
  -H 'Content-Type: application/json' \\
  -d '${body}'`,
    javascript: `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    agent: "${agentId}",
    prompt: "${prompt}",
  }),
});

const task = await response.json();
console.log(task.output ?? task);`,
  }
}
