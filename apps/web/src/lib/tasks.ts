import { api, newRunId, type Agent } from './api.ts'
import {
  errorMessage,
  refreshResources,
  type CommandRequest,
  type CommandResult,
} from './command.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { loadIssues, loadRuns } from './stores.ts'

export interface TaskFollowUp {
  issueId: string
  agent: Pick<Agent, 'id' | 'name' | 'instructions'>
  prompt: string
  resumeFromRunId: string
}

interface TaskCommandDependencies {
  request: CommandRequest
  loadIssues: () => Promise<RemoteLoadResult>
  loadRuns: () => Promise<RemoteLoadResult>
  newRunId: () => string
}

export interface TaskCommands {
  cancelRun: (runId: string) => Promise<CommandResult<void>>
  setAbandoned: (issueId: string, abandoned: boolean) => Promise<CommandResult<void>>
  followUp: (command: TaskFollowUp) => Promise<CommandResult<{ runId: string }>>
}

async function refreshRuns(loadRuns: () => Promise<RemoteLoadResult>): Promise<string | null> {
  return refreshResources([{ name: 'runs', load: loadRuns }])
}

async function refreshTask(loaders: {
  loadIssues: () => Promise<RemoteLoadResult>
  loadRuns: () => Promise<RemoteLoadResult>
}): Promise<string | null> {
  return refreshResources([
    { name: 'issues', load: loaders.loadIssues },
    { name: 'runs', load: loaders.loadRuns },
  ])
}

export function createTaskCommands(dependencies: TaskCommandDependencies): TaskCommands {
  async function cancelRun(runId: string): Promise<CommandResult<void>> {
    try {
      await dependencies.request(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
      })
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    return {
      ok: true,
      value: undefined,
      warning: await refreshRuns(dependencies.loadRuns),
    }
  }

  async function setAbandoned(issueId: string, abandoned: boolean): Promise<CommandResult<void>> {
    try {
      await dependencies.request(
        `/api/issues/${encodeURIComponent(issueId)}/${abandoned ? 'abandon' : 'reopen'}`,
        { method: 'POST' },
      )
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    return { ok: true, value: undefined, warning: await refreshTask(dependencies) }
  }

  async function followUp(command: TaskFollowUp): Promise<CommandResult<{ runId: string }>> {
    const runId = dependencies.newRunId()
    try {
      await dependencies.request(`/api/issues/${encodeURIComponent(command.issueId)}/runs`, {
        method: 'POST',
        body: JSON.stringify({
          runId,
          kind: 'execute',
          agentRef: {
            id: command.agent.id,
            name: command.agent.name,
            instructions: command.agent.instructions,
          },
          subject: { type: 'issue', id: command.issueId },
          prompt: command.prompt,
          resumeFromRunId: command.resumeFromRunId,
          limits: { maxTurns: null, timeoutMs: null },
        }),
      })
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    return {
      ok: true,
      value: { runId },
      warning: await refreshTask(dependencies),
    }
  }

  return { cancelRun, setAbandoned, followUp }
}

const commands = createTaskCommands({ request: api, loadIssues, loadRuns, newRunId })

export const cancelRun = commands.cancelRun
export const setIssueAbandoned = commands.setAbandoned
export const followUpTask = commands.followUp
