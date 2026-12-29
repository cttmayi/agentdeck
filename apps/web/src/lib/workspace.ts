import { api } from './api.ts'
import {
  errorMessage,
  refreshResources,
  type CommandRequest,
  type CommandResult,
} from './command.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { loadIdentity, loadLocalSkillScan } from './stores.ts'
import type { FileOpenPolicy } from './file-open-policy.ts'

interface WorkspaceDependencies {
  request: CommandRequest
  loadIdentity: () => Promise<RemoteLoadResult>
  loadLocalSkillScan: () => Promise<RemoteLoadResult>
}

export interface WorkspaceCommands {
  setMemoryPrefixes: (prefixes: readonly string[]) => Promise<CommandResult<string[]>>
  setDefaultRuntime: (runtimeKey: string) => Promise<CommandResult<string>>
  setHiddenSkillDirs: (hidden: readonly string[]) => Promise<CommandResult<string[]>>
  setFileOpenPolicy: (policy: FileOpenPolicy) => Promise<CommandResult<FileOpenPolicy>>
  setTriggerConcurrency: (limit: number) => Promise<CommandResult<number>>
}

export function createWorkspaceCommands(dependencies: WorkspaceDependencies): WorkspaceCommands {
  async function refreshIdentity(): Promise<string | null> {
    return refreshResources([{ name: 'identity', load: dependencies.loadIdentity }])
  }

  async function setMemoryPrefixes(prefixes: readonly string[]): Promise<CommandResult<string[]>> {
    try {
      const result = await dependencies.request<{ prefixes: string[] }>(
        '/api/workspace/memory-prefixes',
        { method: 'PATCH', body: JSON.stringify({ prefixes }) },
      )
      return { ok: true, value: result.prefixes, warning: await refreshIdentity() }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async function setDefaultRuntime(runtimeKey: string): Promise<CommandResult<string>> {
    try {
      const result = await dependencies.request<{ runtimeKey: string }>(
        '/api/workspace/default-runtime',
        { method: 'PUT', body: JSON.stringify({ runtimeKey }) },
      )
      return { ok: true, value: result.runtimeKey, warning: await refreshIdentity() }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async function setHiddenSkillDirs(hidden: readonly string[]): Promise<CommandResult<string[]>> {
    try {
      const result = await dependencies.request<{ hidden: string[] }>(
        '/api/workspace/skill-dirs',
        { method: 'PUT', body: JSON.stringify({ hidden }) },
      )
      return {
        ok: true,
        value: result.hidden,
        warning: await refreshResources([
          { name: 'localSkillScan', load: dependencies.loadLocalSkillScan },
        ]),
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async function setFileOpenPolicy(
    policy: FileOpenPolicy,
  ): Promise<CommandResult<FileOpenPolicy>> {
    try {
      const result = await dependencies.request<{ policy: FileOpenPolicy }>(
        '/api/workspace/file-open-policy',
        { method: 'PUT', body: JSON.stringify({ policy }) },
      )
      return { ok: true, value: result.policy, warning: await refreshIdentity() }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  async function setTriggerConcurrency(limit: number): Promise<CommandResult<number>> {
    try {
      const result = await dependencies.request<{ limit: number }>(
        '/api/workspace/trigger-concurrency',
        { method: 'PUT', body: JSON.stringify({ limit }) },
      )
      return { ok: true, value: result.limit, warning: await refreshIdentity() }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  return {
    setMemoryPrefixes,
    setDefaultRuntime,
    setHiddenSkillDirs,
    setFileOpenPolicy,
    setTriggerConcurrency,
  }
}

const commands = createWorkspaceCommands({ request: api, loadIdentity, loadLocalSkillScan })

export const setMemoryPrefixes = commands.setMemoryPrefixes
export const setDefaultRuntime = commands.setDefaultRuntime
export const setHiddenSkillDirs = commands.setHiddenSkillDirs
export const setFileOpenPolicy = commands.setFileOpenPolicy
export const setTriggerConcurrency = commands.setTriggerConcurrency
