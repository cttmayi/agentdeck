import type { WebTextId } from '@agentdeck/i18n'
import type { RunMessage, RunSummary } from './api.ts'
import { isTerminalRunStatus } from './run-status.ts'

type SourceFields = Pick<RunSummary, 'trigger' | 'inputText'>
type DurationFields = Pick<RunSummary, 'queuedAt' | 'startedAt' | 'finishedAt'>

const SOURCE_KEYS: Record<string, WebTextId | null> = {
  assignment: null,
  mention: 'tasks.sourceMention',
  chat: 'tasks.sourceChat',
  schedule: 'tasks.sourceSchedule',
  workflow: 'tasks.sourceWorkflow',
  api: 'tasks.sourceApi',
  internal: 'tasks.sourceInternal',
  third_party: 'tasks.sourceThirdParty',
  verdict_action: 'tasks.sourceVerdictAction',
}

export function taskRunSourceKey(run: SourceFields): WebTextId | null {
  if (run.inputText === undefined) return 'tasks.sourceUnknown'
  if (run.trigger === undefined) return 'tasks.sourceUnknown'
  if (!Object.prototype.hasOwnProperty.call(SOURCE_KEYS, run.trigger)) return 'tasks.sourceUnknown'
  return SOURCE_KEYS[run.trigger] ?? null
}

export function taskRunDurationMs(run: DurationFields): number | null {
  if (run.finishedAt === null) return null
  return Math.max(0, run.finishedAt - (run.startedAt ?? run.queuedAt))
}

export function taskRunToolCount(messages: readonly Pick<RunMessage, 'type'>[]): number {
  return messages.filter((message) => message.type === 'tool_use').length
}

export function taskRunLastText(
  messages: readonly Pick<RunMessage, 'type' | 'content'>[],
): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.type === 'text' && message.content.trim() !== '') return message.content
  }
  return ''
}

export function hasRunningExecute(runs: readonly Pick<RunSummary, 'kind' | 'status'>[]): boolean {
  return runs.some((run) => run.kind === 'execute' && !isTerminalRunStatus(run.status))
}

export function latestRunWithWorkDir(
  runs: readonly Pick<RunSummary, 'runId' | 'workDir'>[],
): string | null {
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const workDir = runs[index]!.workDir
    if (workDir !== null && workDir !== '') return runs[index]!.runId
  }
  return null
}
