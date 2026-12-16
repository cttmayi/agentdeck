import { api, readApi } from './api.ts'
import {
  combineWarnings,
  errorMessage,
  refreshResources,
  type CommandRequest,
  type CommandResult,
} from './command.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { loadAgents, loadRuns } from './stores.ts'

export type MemoryKind = 'preference' | 'fact' | 'lesson' | 'commitment'

export const MEMORY_DIRECTIONS = ['human', 'correction', 'doc', 'success', 'refresh'] as const
export type MemoryDirection = (typeof MEMORY_DIRECTIONS)[number]

export type MemoryEvidenceSource = 'human' | 'doc' | 'practice'

export interface MemoryEvidenceCitation {
  id: string
  label: string
  locator: string | null
  quote: string
  truncated: boolean
}

export interface MemoryEvidenceSummary {
  humanMessages: number
  docSources: number
  docSegments: number
  practiceEvents: number
  failures: number
  missingOriginal: number
  truncated: number
  existingMemory: number
  omitted: number
}

export interface MemoryAnalysisOptions {
  directions: MemoryDirection[]
  focusMaxChars: number
  summary: MemoryEvidenceSummary
}

export interface MemoryEntryInput {
  text: string
  kind: MemoryKind
  evidence?: string
  replaces?: string[]
  source?: string
}

export interface MemoryWriteResult {
  entries: Array<{ id: string }>
  skipped: Array<{ text: string; existingId: string }>
  replaced?: string[]
}

export interface MemoryRemoveResult {
  removed: string[]
  failed: Array<{ id: string; error: string }>
}

export interface MemoryPreview {
  text: string
  memoryUsed?: number
  memoryChars?: number
  memoryPinned?: number
}

export type MemoryAnalysisTarget =
  | { mode: 'tidy'; conversationId: string }
  | { mode: 'consolidate'; agentId: string }

export interface MemoryAnalysisCandidate {
  kind: MemoryKind
  text: string
  source: MemoryEvidenceSource | 'memory'
  quote: string | null
  evidence: MemoryEvidenceCitation | null
  from: string | null
  grounded: boolean
  subjectSpecific: boolean
  subjectTerm: string | null
  alreadyExists: boolean
  replacesIds: string[]
  replacesTexts: string[]
  forgetId: string | null
  forgetText: string | null
  sameSourceCount: number
  sameSourceTexts: string[]
  why?: string | null
}

export type MemoryAnalysisAnswer =
  | {
      status: string
      candidates: null
      dropped: []
      parsed: false
      directions?: MemoryDirection[] | null
      focus?: string | null
      summary?: MemoryEvidenceSummary | null
    }
  | {
      status: string
      candidates: MemoryAnalysisCandidate[]
      dropped: Array<{ text: string; reason: string }>
      parsed: boolean
      failure?: string | null
      directions?: MemoryDirection[] | null
      focus?: string | null
      summary?: MemoryEvidenceSummary | null
    }

interface MemoryDependencies {
  request: CommandRequest
  read: <T>(path: string) => Promise<T>
  loadAgents: () => Promise<RemoteLoadResult>
  loadRuns: () => Promise<RemoteLoadResult>
}

export interface MemoryCommands {
  save: (
    agentId: string,
    change: { entries?: MemoryEntryInput[]; forget?: string[] },
  ) => Promise<CommandResult<MemoryWriteResult>>
  remove: (agentId: string, ids: readonly string[]) => Promise<CommandResult<MemoryRemoveResult>>
  previewAgentPrompt: (agentId: string) => Promise<MemoryPreview>
  startAnalysis: (
    target: MemoryAnalysisTarget,
    options?: { directions?: readonly MemoryDirection[]; focus?: string | null },
  ) => Promise<CommandResult<{ runId: string }>>
  loadOptions: (target: MemoryAnalysisTarget) => Promise<MemoryAnalysisOptions>
  loadAnalysis: (target: MemoryAnalysisTarget, runId: string) => Promise<MemoryAnalysisAnswer>
}

function analysisUrl(target: MemoryAnalysisTarget): string {
  return target.mode === 'consolidate'
    ? `/api/agents/${encodeURIComponent(target.agentId)}/memory-consolidate`
    : `/api/conversations/${encodeURIComponent(target.conversationId)}/memory-tidy`
}

export function createMemoryCommands(dependencies: MemoryDependencies): MemoryCommands {
  async function refreshAgents(): Promise<string | null> {
    return refreshResources([{ name: 'agents', load: dependencies.loadAgents }])
  }

  async function refreshAgentsAndRuns(): Promise<string | null> {
    return refreshResources([
      { name: 'agents', load: dependencies.loadAgents },
      { name: 'runs', load: dependencies.loadRuns },
    ])
  }

  async function save(
    agentId: string,
    change: { entries?: MemoryEntryInput[]; forget?: string[] },
  ): Promise<CommandResult<MemoryWriteResult>> {
    let result: MemoryWriteResult
    try {
      result = await dependencies.request<MemoryWriteResult>(
        `/api/agents/${encodeURIComponent(agentId)}/memory`,
        {
          method: 'POST',
          body: JSON.stringify({
            entries: change.entries ?? [],
            ...(change.forget === undefined || change.forget.length === 0
              ? {}
              : { forget: change.forget }),
          }),
        },
      )
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    return { ok: true, value: result, warning: await refreshAgents() }
  }

  async function remove(
    agentId: string,
    ids: readonly string[],
  ): Promise<CommandResult<MemoryRemoveResult>> {
    const removed: string[] = []
    const failed: Array<{ id: string; error: string }> = []
    for (const id of ids) {
      try {
        await dependencies.request(
          `/api/agents/${encodeURIComponent(agentId)}/memory/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
        )
        removed.push(id)
      } catch (error) {
        failed.push({ id, error: errorMessage(error) })
      }
    }
    const refreshWarning = await refreshAgents()
    const removeWarning =
      failed.length === 0 ? null : `remove: ${failed.map((item) => item.error).join('; ')}`
    return {
      ok: true,
      value: { removed, failed },
      warning: combineWarnings(removeWarning, refreshWarning),
    }
  }

  async function previewAgentPrompt(agentId: string): Promise<MemoryPreview> {
    return dependencies.request<MemoryPreview>('/api/first-sentence/preview', {
      method: 'POST',
      body: JSON.stringify({ kind: 'execute', block: 'setting', agentId }),
    })
  }

  async function startAnalysis(
    target: MemoryAnalysisTarget,
    options?: { directions?: readonly MemoryDirection[]; focus?: string | null },
  ): Promise<CommandResult<{ runId: string }>> {
    let result: { tidyRunId?: string; consolidateRunId?: string }
    try {
      result = await dependencies.request(analysisUrl(target), {
        method: 'POST',
        ...(options === undefined
          ? {}
          : {
              body: JSON.stringify({
                ...(options.directions === undefined
                  ? {}
                  : { directions: [...options.directions] }),
                ...(options.focus === undefined ? {} : { focus: options.focus }),
              }),
            }),
      })
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    const runId = result.tidyRunId ?? result.consolidateRunId ?? ''
    if (runId === '') {
      return { ok: false, error: '服务端没有返回分析 run id' }
    }
    return { ok: true, value: { runId }, warning: await refreshAgentsAndRuns() }
  }

  function loadAnalysis(target: MemoryAnalysisTarget, runId: string): Promise<MemoryAnalysisAnswer> {
    return dependencies.read<MemoryAnalysisAnswer>(`${analysisUrl(target)}/${encodeURIComponent(runId)}`)
  }

  function loadOptions(target: MemoryAnalysisTarget): Promise<MemoryAnalysisOptions> {
    return dependencies.read<MemoryAnalysisOptions>(analysisUrl(target))
  }

  return { save, remove, previewAgentPrompt, startAnalysis, loadOptions, loadAnalysis }
}

const commands = createMemoryCommands({ request: api, read: readApi, loadAgents, loadRuns })

export const saveMemories = commands.save
export const removeMemories = commands.remove
export const previewAgentMemoryPrompt = commands.previewAgentPrompt
export const startMemoryAnalysis = commands.startAnalysis
export const loadMemoryAnalysisOptions = commands.loadOptions
export const loadMemoryAnalysis = commands.loadAnalysis
