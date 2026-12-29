import type { WebTextId } from '@agentdeck/i18n'
import type { Issue, IssueSource, RunMessage, RunSummary } from './api.ts'
import { isTerminalRunStatus } from './run-status.ts'

type SourceFields = Pick<RunSummary, 'trigger' | 'inputText'>
type DurationFields = Pick<RunSummary, 'queuedAt' | 'startedAt' | 'finishedAt'>

const SOURCE_KEYS: Record<string, WebTextId | null> = {
  assignment: null,
  mention: 'tasks.sourceMention',
  chat: 'tasks.sourceChat',
  schedule: 'tasks.sourceSchedule',
  directory: 'tasks.sourceDirectory',
  webhook: 'tasks.sourceWebhook',
  service: 'tasks.sourceService',
  workflow: 'tasks.sourceWorkflow',
  api: 'tasks.sourceApi',
  internal: 'tasks.sourceInternal',
  third_party: 'tasks.sourceThirdParty',
  verdict_action: 'tasks.sourceVerdictAction',
}

const ISSUE_SOURCE_KEYS: Record<IssueSource['kind'], WebTextId> = {
  schedule: 'tasks.sourceSchedule',
  directory: 'tasks.sourceDirectory',
  webhook: 'tasks.sourceWebhook',
  service: 'tasks.sourceService',
  workflow: 'tasks.sourceWorkflow',
}

function triggerSourceKey(trigger: string | undefined): WebTextId | null {
  if (trigger === undefined) return null
  if (!Object.prototype.hasOwnProperty.call(SOURCE_KEYS, trigger)) return 'tasks.sourceUnknown'
  return SOURCE_KEYS[trigger] ?? null
}

export function taskIssueSourceKey(
  source: IssueSource | null | undefined,
): WebTextId | null {
  return source === null || source === undefined ? null : ISSUE_SOURCE_KEYS[source.kind]
}

export function taskWorkbenchSourceKey(task: {
  issue: Pick<Issue, 'source'>
  latestExecuteRun: Pick<RunSummary, 'trigger'> | null
}): WebTextId {
  const issueKey = taskIssueSourceKey(task.issue.source)
  if (issueKey !== null) return issueKey
  const triggerKey = triggerSourceKey(task.latestExecuteRun?.trigger)
  return triggerKey === null || triggerKey === 'tasks.sourceUnknown'
    ? 'tasks.workbenchSourceManual'
    : triggerKey
}

export function taskRunSourceKey(run: SourceFields): WebTextId | null {
  if (run.inputText === undefined) return 'tasks.sourceUnknown'
  if (run.trigger === undefined) return 'tasks.sourceUnknown'
  return triggerSourceKey(run.trigger)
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
