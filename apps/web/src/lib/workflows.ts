import { derived, type Readable } from 'svelte/store'
import {
  api,
  type Workflow,
  type WorkflowRun,
} from './api.ts'
import {
  createRemoteResource,
  type RemoteLoadResult,
  type RemoteResourceState,
} from './remote-resource.ts'
import { loadIssues } from './stores.ts'

export type WorkflowRequest = <T>(path: string, init?: RequestInit) => Promise<T>

export type WorkflowCommandError = { ok: false; error: string }

export type WorkflowCommandResult<T = void> =
  | { ok: true; value: T; warning: string | null }
  | WorkflowCommandError

export type SaveWorkflow =
  | {
      kind: 'create'
      name: string
      code: string
      templateKey: string | null
      input: Workflow['input'] | null
    }
  | {
      kind: 'update'
      id: string
      name: string
      code: string
      input: Workflow['input'] | null
    }

export interface StartWorkflowRun {
  workflowId: string
  prompt: string
  workDir: string | null
  definition?: { name: string; code: string; input: Workflow['input'] | null }
}

export type StartRunResult =
  | { ok: true; run: WorkflowRun; warning: string | null }
  | { ok: false; stage: 'save' | 'run'; error: string }

export type WorkflowRunControl = 'pause' | 'resume' | 'confirm' | 'retry-step' | 'reject'

export interface WorkflowInlineAgentInput {
  name: string
  instructions: string
  skillIds: string[]
  runtimeKey: string
}

interface WorkflowDependencies {
  request: WorkflowRequest
  loadIssues: () => Promise<RemoteLoadResult>
}

export interface Workflows {
  state: Readable<RemoteResourceState<Workflow[]>>
  runs: Readable<RemoteResourceState<WorkflowRun[]>>
  load: () => Promise<RemoteLoadResult>
  loadRuns: () => Promise<RemoteLoadResult>
  save: (command: SaveWorkflow) => Promise<WorkflowCommandResult<Workflow>>
  remove: (id: string) => Promise<WorkflowCommandResult>
  start: (command: StartWorkflowRun) => Promise<StartRunResult>
  controlRun: (
    runId: string,
    action: WorkflowRunControl,
    feedback?: string,
  ) => Promise<WorkflowCommandResult>
  createAgent: (
    workflowId: string,
    input: WorkflowInlineAgentInput,
  ) => Promise<WorkflowCommandResult>
  updateAgent: (
    workflowId: string,
    agentId: string,
    input: WorkflowInlineAgentInput,
  ) => Promise<WorkflowCommandResult>
  removeAgent: (workflowId: string, agentId: string) => Promise<WorkflowCommandResult>
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function warning(...items: Array<string | null>): string | null {
  const values = items.filter((item): item is string => item !== null)
  return values.length === 0 ? null : values.join('; ')
}

async function failure(load: () => Promise<RemoteLoadResult>, name: string): Promise<string | null> {
  try {
    const result = await load()
    return result.ok ? null : `${name}: ${result.error}`
  } catch (error) {
    return `${name}: ${message(error)}`
  }
}

function workflowPath(id: string): string {
  return `/api/workflows/${encodeURIComponent(id)}`
}

function agentPath(workflowId: string, agentId?: string): string {
  const base = `${workflowPath(workflowId)}/agents`
  return agentId === undefined ? base : `${base}/${encodeURIComponent(agentId)}`
}

export function createWorkflows(dependencies: WorkflowDependencies): Workflows {
  const resource = createRemoteResource<Workflow[]>(
    [],
    async () => (await dependencies.request<{ items: Workflow[] }>('/api/workflows')).items ?? [],
  )
  const runResource = createRemoteResource<WorkflowRun[]>(
    [],
    async () =>
      (await dependencies.request<{ items: WorkflowRun[] }>('/api/workflow-runs')).items ?? [],
  )

  async function save(command: SaveWorkflow): Promise<WorkflowCommandResult<Workflow>> {
    let workflow: Workflow
    try {
      workflow =
        command.kind === 'create'
          ? (
              await dependencies.request<{ workflow: Workflow }>('/api/workflows', {
                method: 'POST',
                body: JSON.stringify({
                  name: command.name,
                  code: command.code,
                  templateKey: command.templateKey,
                  input: command.input,
                }),
              })
            ).workflow
          : (
              await dependencies.request<{ workflow: Workflow }>(workflowPath(command.id), {
                method: 'PUT',
                body: JSON.stringify({
                  name: command.name,
                  code: command.code,
                  input: command.input,
                }),
              })
            ).workflow
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return { ok: true, value: workflow, warning: await failure(resource.load, 'workflows') }
  }

  async function remove(id: string): Promise<WorkflowCommandResult> {
    try {
      await dependencies.request(workflowPath(id), { method: 'DELETE' })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return { ok: true, value: undefined, warning: await failure(resource.load, 'workflows') }
  }

  async function start(command: StartWorkflowRun): Promise<StartRunResult> {
    let saveWarning: string | null = null
    if (command.definition) {
      try {
        await dependencies.request(workflowPath(command.workflowId), {
          method: 'PUT',
          body: JSON.stringify(command.definition),
        })
      } catch (error) {
        return { ok: false, stage: 'save', error: message(error) }
      }
      saveWarning = await failure(resource.load, 'workflows')
    }

    let run: WorkflowRun
    try {
      run = (
        await dependencies.request<{ run: WorkflowRun }>(`${workflowPath(command.workflowId)}/run`, {
          method: 'POST',
          body: JSON.stringify({ prompt: command.prompt, workDir: command.workDir }),
        })
      ).run
    } catch (error) {
      return { ok: false, stage: 'run', error: message(error) }
    }
    return {
      ok: true,
      run,
      warning: warning(
        saveWarning,
        await failure(runResource.load, 'workflow runs'),
        await failure(dependencies.loadIssues, 'issues'),
      ),
    }
  }

  async function controlRun(
    runId: string,
    action: WorkflowRunControl,
    feedback?: string,
  ): Promise<WorkflowCommandResult> {
    try {
      await dependencies.request(`/api/workflow-runs/${encodeURIComponent(runId)}/${action}`, {
        method: 'POST',
        ...(feedback === undefined
          ? {}
          : {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ feedback }),
            }),
      })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return {
      ok: true,
      value: undefined,
      warning: warning(
        await failure(runResource.load, 'workflow runs'),
        await failure(dependencies.loadIssues, 'issues'),
      ),
    }
  }

  async function createAgent(
    workflowId: string,
    input: WorkflowInlineAgentInput,
  ): Promise<WorkflowCommandResult> {
    try {
      await dependencies.request(agentPath(workflowId), {
        method: 'POST',
        body: JSON.stringify(input),
      })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return { ok: true, value: undefined, warning: await failure(resource.load, 'workflows') }
  }

  async function updateAgent(
    workflowId: string,
    agentId: string,
    input: WorkflowInlineAgentInput,
  ): Promise<WorkflowCommandResult> {
    try {
      await dependencies.request(agentPath(workflowId, agentId), {
        method: 'PATCH',
        body: JSON.stringify(input),
      })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return { ok: true, value: undefined, warning: await failure(resource.load, 'workflows') }
  }

  async function removeAgent(
    workflowId: string,
    agentId: string,
  ): Promise<WorkflowCommandResult> {
    try {
      await dependencies.request(agentPath(workflowId, agentId), { method: 'DELETE' })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return { ok: true, value: undefined, warning: await failure(resource.load, 'workflows') }
  }

  return {
    state: resource.state,
    runs: runResource.state,
    load: resource.load,
    loadRuns: runResource.load,
    save,
    remove,
    start,
    controlRun,
    createAgent,
    updateAgent,
    removeAgent,
  }
}

const workflows = createWorkflows({ request: api, loadIssues })

export const workflowState = workflows.state
export const workflowList: Readable<Workflow[]> = derived(workflowState, (state) => state.data)
export const workflowRunState = workflows.runs
export const workflowRunList: Readable<WorkflowRun[]> = derived(
  workflowRunState,
  (state) => state.data,
)
export const loadWorkflows = workflows.load
export const loadWorkflowRuns = workflows.loadRuns
export const saveWorkflow = workflows.save
export const deleteWorkflow = workflows.remove
export const startWorkflowRun = workflows.start
export const controlWorkflowRun = workflows.controlRun
export const createWorkflowAgent = workflows.createAgent
export const updateWorkflowAgent = workflows.updateAgent
export const deleteWorkflowAgent = workflows.removeAgent
