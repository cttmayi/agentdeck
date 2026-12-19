import {
  api,
  type ScheduleCreateInput,
  type SchedulePreview,
  type ScheduleView,
} from './api.ts'
import {
  createRemoteResource,
  type RemoteLoadResult,
  type RemoteResourceState,
} from './remote-resource.ts'
import { loadIssues, loadRuns, loadWorkbench } from './stores.ts'
import type { Readable } from 'svelte/store'

export type ScheduleRequest = <T>(path: string, init?: RequestInit) => Promise<T>

export type ScheduleCommandResult<T> =
  | { ok: true; value: T; warning: string | null }
  | { ok: false; error: string }

export type SaveSchedule =
  | { kind: 'create'; input: ScheduleCreateInput; trigger: boolean }
  | { kind: 'update'; id: string; input: ScheduleCreateInput; trigger: boolean }

export interface SavedSchedule {
  schedule: ScheduleView
  triggered: boolean
}

interface ScheduleDependencies {
  request: ScheduleRequest
  loadIssues: () => Promise<RemoteLoadResult>
  loadRuns: () => Promise<RemoteLoadResult>
  loadWorkbench: () => Promise<RemoteLoadResult>
}

export interface Schedules {
  state: Readable<RemoteResourceState<ScheduleView[]>>
  load: () => Promise<RemoteLoadResult>
  save: (command: SaveSchedule) => Promise<ScheduleCommandResult<SavedSchedule>>
  setEnabled: (id: string, enabled: boolean) => Promise<ScheduleCommandResult<void>>
  remove: (id: string) => Promise<ScheduleCommandResult<void>>
  trigger: (id: string) => Promise<ScheduleCommandResult<void>>
  allocateWorkDir: () => Promise<ScheduleCommandResult<string>>
  preview: (cron: string) => Promise<SchedulePreview>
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

export function createSchedules(dependencies: ScheduleDependencies): Schedules {
  const resource = createRemoteResource<ScheduleView[]>(
    [],
    async () => (await dependencies.request<{ items: ScheduleView[] }>('/api/triggers')).items ?? [],
  )

  async function scheduledRefresh(): Promise<string | null> {
    const result = await resource.load()
    return result.ok ? null : `schedules: ${result.error}`
  }

  async function dependentRefresh(): Promise<string | null> {
    return refresh([
      { name: 'issues', load: dependencies.loadIssues },
      { name: 'runs', load: dependencies.loadRuns },
      { name: 'workbench', load: dependencies.loadWorkbench },
    ])
  }

  function warning(...items: Array<string | null>): string | null {
    const values = items.filter((item): item is string => item !== null)
    return values.length === 0 ? null : values.join('; ')
  }

  async function save(command: SaveSchedule): Promise<ScheduleCommandResult<SavedSchedule>> {
    let schedule: ScheduleView
    try {
      schedule =
        command.kind === 'create'
          ? await dependencies.request<ScheduleView>('/api/triggers', {
              method: 'POST',
              body: JSON.stringify(command.input),
            })
          : await dependencies.request<ScheduleView>(
              `/api/triggers/${encodeURIComponent(command.id)}`,
              { method: 'PATCH', body: JSON.stringify(command.input) },
            )
    } catch (error) {
      return { ok: false, error: message(error) }
    }

    let triggerWarning: string | null = null
    let triggered = false
    if (command.trigger) {
      try {
        await dependencies.request(`/api/triggers/${encodeURIComponent(schedule.id)}/trigger`, {
          method: 'POST',
          body: JSON.stringify({}),
        })
        triggered = true
      } catch (error) {
        triggerWarning = message(error)
      }
    }

    const writes = warning(await scheduledRefresh(), triggered ? await dependentRefresh() : null)
    return {
      ok: true,
      value: { schedule, triggered },
      warning: warning(triggerWarning === null ? null : `trigger: ${triggerWarning}`, writes),
    }
  }

  async function setEnabled(id: string, enabled: boolean): Promise<ScheduleCommandResult<void>> {
    try {
      await dependencies.request(`/api/triggers/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return { ok: true, value: undefined, warning: await scheduledRefresh() }
  }

  async function remove(id: string): Promise<ScheduleCommandResult<void>> {
    try {
      await dependencies.request(`/api/triggers/${encodeURIComponent(id)}`, { method: 'DELETE' })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return { ok: true, value: undefined, warning: await scheduledRefresh() }
  }

  async function trigger(id: string): Promise<ScheduleCommandResult<void>> {
    try {
      await dependencies.request(`/api/triggers/${encodeURIComponent(id)}/trigger`, {
        method: 'POST',
      })
    } catch (error) {
      return { ok: false, error: message(error) }
    }
    return {
      ok: true,
      value: undefined,
      warning: warning(await scheduledRefresh(), await dependentRefresh()),
    }
  }

  async function allocateWorkDir(): Promise<ScheduleCommandResult<string>> {
    try {
      const allocated = await dependencies.request<{ path: string }>('/api/workdirs/allocate', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      return { ok: true, value: allocated.path, warning: null }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  }

  function preview(cron: string): Promise<SchedulePreview> {
    return dependencies.request<SchedulePreview>('/api/triggers/preview', {
      method: 'POST',
      body: JSON.stringify({ cron }),
    })
  }

  return {
    state: resource.state,
    load: resource.load,
    save,
    setEnabled,
    remove,
    trigger,
    allocateWorkDir,
    preview,
  }
}

const schedules = createSchedules({
  request: api,
  loadIssues,
  loadRuns,
  loadWorkbench,
})

export const scheduleList = schedules.state
export const loadSchedules = schedules.load
export const saveSchedule = schedules.save
export const setScheduleEnabled = schedules.setEnabled
export const deleteSchedule = schedules.remove
export const triggerSchedule = schedules.trigger
export const allocateScheduleWorkDir = schedules.allocateWorkDir
export const previewSchedule = schedules.preview
