import { api, newRunId, type Agent, type Issue } from './api.ts'
import {
  errorMessage,
  refreshResources,
  type CommandRequest,
  type CommandResult,
} from './command.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { loadIssues, loadRuns, loadWorkbench } from './stores.ts'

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
  loadWorkbench: () => Promise<RemoteLoadResult>
  newRunId: () => string
}

export interface TaskCommands {
  cancelRun: (runId: string) => Promise<CommandResult<void>>
  setAbandoned: (issueId: string, abandoned: boolean) => Promise<CommandResult<void>>
  followUp: (command: TaskFollowUp) => Promise<CommandResult<{ runId: string }>>
  markResultViewed: (issueId: string, runId: string) => Promise<CommandResult<Issue>>
  confirmResult: (issueId: string, runId: string) => Promise<CommandResult<Issue>>
}

async function refreshRuns(
  loadRuns: () => Promise<RemoteLoadResult>,
  loadWorkbench: () => Promise<RemoteLoadResult>,
): Promise<string | null> {
  return refreshResources([
    { name: 'runs', load: loadRuns },
    { name: 'workbench', load: loadWorkbench },
  ])
}

async function refreshTask(loaders: {
  loadIssues: () => Promise<RemoteLoadResult>
  loadRuns: () => Promise<RemoteLoadResult>
  loadWorkbench: () => Promise<RemoteLoadResult>
}): Promise<string | null> {
  return refreshResources([
    { name: 'issues', load: loaders.loadIssues },
    { name: 'runs', load: loaders.loadRuns },
    { name: 'workbench', load: loaders.loadWorkbench },
  ])
}

async function refreshResult(loaders: {
  loadIssues: () => Promise<RemoteLoadResult>
  loadWorkbench: () => Promise<RemoteLoadResult>
}): Promise<string | null> {
  return refreshResources([
    { name: 'issues', load: loaders.loadIssues },
    { name: 'workbench', load: loaders.loadWorkbench },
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
      warning: await refreshRuns(dependencies.loadRuns, dependencies.loadWorkbench),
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

  async function updateResult(
    issueId: string,
    runId: string,
    action: 'viewed' | 'confirm',
  ): Promise<CommandResult<Issue>> {
    let response: { issue: Issue }
    try {
      response = await dependencies.request<{ issue: Issue }>(
        `/api/issues/${encodeURIComponent(issueId)}/result/${action}`,
        {
          method: 'POST',
          body: JSON.stringify({ runId }),
        },
      )
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    return {
      ok: true,
      value: response.issue,
      warning: await refreshResult(dependencies),
    }
  }

  async function markResultViewed(issueId: string, runId: string): Promise<CommandResult<Issue>> {
    return updateResult(issueId, runId, 'viewed')
  }

  async function confirmResult(issueId: string, runId: string): Promise<CommandResult<Issue>> {
    return updateResult(issueId, runId, 'confirm')
  }

  return { cancelRun, setAbandoned, followUp, markResultViewed, confirmResult }
}

const commands = createTaskCommands({
  request: api,
  loadIssues,
  loadRuns,
  loadWorkbench,
  newRunId,
})

export const cancelRun = commands.cancelRun
export const setIssueAbandoned = commands.setAbandoned
export const followUpTask = commands.followUp
export const markResultViewed = commands.markResultViewed
export const confirmResult = commands.confirmResult
