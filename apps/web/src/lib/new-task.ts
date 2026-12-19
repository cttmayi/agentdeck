import { api, newRunId, type Agent, type Issue } from './api.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { loadIssues, loadRuns, loadWorkbench } from './stores.ts'

export type NewTaskTarget =
  | { kind: 'agent'; agent: Agent }
  | { kind: 'workflow'; workflowId: string }

export interface NewTaskCommand {
  title: string
  description: string
  prompt: string
  workDir: string | null
  target: NewTaskTarget
}

export type NewTaskResult =
  | { ok: true; issue: Issue; warning: string | null }
  | { ok: false; stage: 'create'; error: string }
  | { ok: false; stage: 'start'; issue: Issue; error: string; warning: string | null }

export type NewTaskRequest = <T>(path: string, init?: RequestInit) => Promise<T>

interface NewTaskDependencies {
  request: NewTaskRequest
  loadIssues: () => Promise<RemoteLoadResult>
  loadRuns: () => Promise<RemoteLoadResult>
  loadWorkbench: () => Promise<RemoteLoadResult>
  newRunId: () => string
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function refresh(
  loaders: Array<{ name: string; load: () => Promise<RemoteLoadResult> }>,
): Promise<string | null> {
  const results = await Promise.all(
    loaders.map(async ({ name, load }) => {
      try {
        const result = await load()
        return result.ok ? null : `${name}: ${result.error}`
      } catch (error) {
        return `${name}: ${message(error)}`
      }
    }),
  )
  const warnings = results.filter((item): item is string => item !== null)
  return warnings.length === 0 ? null : warnings.join('; ')
}

export function createNewTaskCommand(dependencies: NewTaskDependencies) {
  return async function startNewTask(command: NewTaskCommand): Promise<NewTaskResult> {
    let issue: Issue
    try {
      issue = await dependencies.request<Issue>('/api/issues', {
        method: 'POST',
        body: JSON.stringify({
          title: command.title,
          description: command.description,
          assignee:
            command.target.kind === 'agent'
              ? { type: 'agent', id: command.target.agent.id }
              : null,
        }),
      })
    } catch (error) {
      return { ok: false, stage: 'create', error: message(error) }
    }

    try {
      if (command.target.kind === 'workflow') {
        await dependencies.request(`/api/issues/${encodeURIComponent(issue.id)}/run-workflow`, {
          method: 'POST',
          body: JSON.stringify({
            workflowId: command.target.workflowId,
            ...(command.workDir ? { workDir: command.workDir } : {}),
          }),
        })
      } else {
        const agent = command.target.agent
        await dependencies.request(`/api/issues/${encodeURIComponent(issue.id)}/runs`, {
          method: 'POST',
          body: JSON.stringify({
            runId: dependencies.newRunId(),
            kind: 'execute',
            agentRef: { id: agent.id, name: agent.name, instructions: agent.instructions },
            subject: { type: 'issue', id: issue.id },
            prompt: command.prompt,
            ...(command.workDir ? { workDir: command.workDir } : {}),
            limits: { maxTurns: null, timeoutMs: null },
          }),
        })
      }
    } catch (error) {
      return {
        ok: false,
        stage: 'start',
        issue,
        error: message(error),
        warning: await refresh([
          { name: 'issues', load: dependencies.loadIssues },
          { name: 'workbench', load: dependencies.loadWorkbench },
        ]),
      }
    }

    return {
      ok: true,
      issue,
      warning: await refresh([
        { name: 'issues', load: dependencies.loadIssues },
        { name: 'runs', load: dependencies.loadRuns },
        { name: 'workbench', load: dependencies.loadWorkbench },
      ]),
    }
  }
}

export const startNewTask = createNewTaskCommand({
  request: api,
  loadIssues,
  loadRuns,
  loadWorkbench,
  newRunId,
})
