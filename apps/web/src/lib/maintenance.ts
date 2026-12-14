import { api, readApi } from './api.ts'
import {
  errorMessage,
  type CommandRequest,
  type CommandResult,
} from './command.ts'

export interface LogStorage {
  orphanStreams?: { files: number; bytes: number }
  collections: Array<{
    workspaceId: string
    name: string
    kind: 'data' | 'log'
    logBytes: number
    snapshotBytes: number
  }>
  logBytes: number
  snapshotBytes: number
  totalBytes: number
  treeBytes?: { data: number; logs: number }
}

export interface PruneStreamsResult {
  files: number
  bytes: number
}

export interface CompactLogsResult {
  freed: number
  compacted: unknown[]
}

export interface WorkDirOrphan {
  name: string
  path: string
  kind: 'chat' | 'issue'
  id: string
  bytes: number
  files: number
  mtimeMs: number
}

export interface WorkDirOrphanScan {
  workRoot: string
  items: WorkDirOrphan[]
  totalBytes: number
  truncated: boolean
}

export interface DeleteOrphanResult {
  deleted: string[]
  refused: Array<{ name: string; why: string }>
  freedBytes: number
}

interface MaintenanceDependencies {
  request: CommandRequest
  read: <T>(path: string) => Promise<T>
}

export interface MaintenanceCommands {
  loadStorage: () => Promise<LogStorage>
  loadOrphans: () => Promise<WorkDirOrphanScan>
  pruneStreams: () => Promise<
    CommandResult<{ result: PruneStreamsResult; refreshed: LogStorage | null }>
  >
  compactLogs: () => Promise<
    CommandResult<{ result: CompactLogsResult; refreshed: LogStorage | null }>
  >
  deleteOrphans: (
    names: readonly string[],
  ) => Promise<CommandResult<{ result: DeleteOrphanResult; refreshed: WorkDirOrphanScan | null }>>
}

async function readAfterWrite<T>(
  name: string,
  read: () => Promise<T>,
): Promise<{ value: T | null; warning: string | null }> {
  try {
    return { value: await read(), warning: null }
  } catch (error) {
    return { value: null, warning: `${name}: ${errorMessage(error)}` }
  }
}

export function createMaintenanceCommands(
  dependencies: MaintenanceDependencies,
): MaintenanceCommands {
  const loadStorage = (): Promise<LogStorage> =>
    dependencies.read<LogStorage>('/api/maintenance/storage')
  const loadOrphans = (): Promise<WorkDirOrphanScan> =>
    dependencies.read<WorkDirOrphanScan>('/api/workspace/workdir-orphans')

  async function pruneStreams(): Promise<
    CommandResult<{ result: PruneStreamsResult; refreshed: LogStorage | null }>
  > {
    let result: PruneStreamsResult
    try {
      result = await dependencies.request<PruneStreamsResult>('/api/maintenance/prune-streams', {
        method: 'POST',
      })
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    const refreshed = await readAfterWrite('storage', loadStorage)
    return {
      ok: true,
      value: { result, refreshed: refreshed.value },
      warning: refreshed.warning,
    }
  }

  async function compactLogs(): Promise<
    CommandResult<{ result: CompactLogsResult; refreshed: LogStorage | null }>
  > {
    let result: CompactLogsResult
    try {
      result = await dependencies.request<CompactLogsResult>('/api/maintenance/compact', {
        method: 'POST',
      })
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    const refreshed = await readAfterWrite('storage', loadStorage)
    return {
      ok: true,
      value: { result, refreshed: refreshed.value },
      warning: refreshed.warning,
    }
  }

  async function deleteOrphans(
    names: readonly string[],
  ): Promise<
    CommandResult<{ result: DeleteOrphanResult; refreshed: WorkDirOrphanScan | null }>
  > {
    let result: DeleteOrphanResult
    try {
      result = await dependencies.request<DeleteOrphanResult>(
        '/api/workspace/workdir-orphans/delete',
        { method: 'POST', body: JSON.stringify({ names }) },
      )
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    const refreshed = await readAfterWrite('orphans', loadOrphans)
    return {
      ok: true,
      value: { result, refreshed: refreshed.value },
      warning: refreshed.warning,
    }
  }

  return { loadStorage, loadOrphans, pruneStreams, compactLogs, deleteOrphans }
}

const commands = createMaintenanceCommands({ request: api, read: readApi })

export const loadMaintenanceStorage = commands.loadStorage
export const loadWorkDirOrphans = commands.loadOrphans
export const pruneOrphanStreams = commands.pruneStreams
export const compactLogs = commands.compactLogs
export const deleteWorkDirOrphans = commands.deleteOrphans
