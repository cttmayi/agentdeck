import type { Issue, IssueId, Run, RunId } from '@agentdeck/protocol'

/** 判定任务结果状态所需的最小 run 投影。 */
export type IssueResultRun = Pick<
  Run,
  'id' | 'kind' | 'status' | 'subject' | 'queuedAt' | 'finishedAt'
>

export type IssueResultAction = 'viewed' | 'confirm'

export type IssueResultCursorPatch = {
  lastSeenExecuteRunId: RunId | null
  confirmedExecuteRunId: RunId | null
  confirmedAt: number | null
}

/** run id 的稳定字节序，不能用 localeCompare。 */
export function compareRunIds(left: RunId | string, right: RunId | string): number {
  const a = String(left)
  const b = String(right)
  return a < b ? -1 : a > b ? 1 : 0
}

/** 任务时间线的唯一顺序：queuedAt 升序，同毫秒按 run id 的 ASCII 序。 */
export function compareRunChronology(
  left: Pick<IssueResultRun, 'id' | 'queuedAt'>,
  right: Pick<IssueResultRun, 'id' | 'queuedAt'>,
): number {
  return left.queuedAt - right.queuedAt || compareRunIds(left.id, right.id)
}

export function isExecuteRunForIssue(
  run: Pick<Run, 'kind' | 'subject'>,
  issueId: IssueId,
): boolean {
  return run.kind === 'execute' && run.subject.type === 'issue' && run.subject.id === issueId
}

/** 某条任务的全部 execute run，按时间线升序。 */
export function executeRunsForIssue<T extends IssueResultRun>(
  issueId: IssueId,
  runs: readonly T[],
): T[] {
  return runs.filter((run) => isExecuteRunForIssue(run, issueId)).sort(compareRunChronology)
}

/** 最新一条 execute run（不要求终态）。 */
export function latestExecuteRunForIssue<T extends IssueResultRun>(
  issueId: IssueId,
  runs: readonly T[],
): T | null {
  return executeRunsForIssue(issueId, runs).at(-1) ?? null
}

/** 最新一条已完成 execute run。 */
export function latestCompletedExecuteRunForIssue<T extends IssueResultRun>(
  issueId: IssueId,
  runs: readonly T[],
): T | null {
  return (
    executeRunsForIssue(issueId, runs)
      .filter((run) => run.status === 'completed')
      .at(-1) ?? null
  )
}

function cursorRun<T extends IssueResultRun>(
  issueId: IssueId,
  runId: RunId | null,
  runs: readonly T[],
): T | null {
  if (runId === null) return null
  return executeRunsForIssue(issueId, runs).find((run) => run.id === runId) ?? null
}

/**
 * 计算工作台游标的下一次值。
 *
 * - 只接受该任务最新且 completed 的 execute run；
 * - 游标指向的 run 仍在时，拒绝回退到更早的 run；
 * - 游标指向的 run 已删除时，允许推进到当前最新 run；
 * - confirm 同时推进已读游标，重复 confirm 保留首次 confirmedAt。
 */
export function nextIssueResultCursor<T extends IssueResultRun>(
  issue: Pick<
    Issue,
    'id' | 'lastSeenExecuteRunId' | 'confirmedExecuteRunId' | 'confirmedAt'
  >,
  runs: readonly T[],
  runId: RunId,
  action: IssueResultAction,
  confirmedAt: number,
): IssueResultCursorPatch | null {
  const latest = latestExecuteRunForIssue(issue.id, runs)
  if (!latest || latest.id !== runId || latest.status !== 'completed') return null

  const currentSeen = cursorRun(issue.id, issue.lastSeenExecuteRunId, runs)
  const currentConfirmed = cursorRun(issue.id, issue.confirmedExecuteRunId, runs)
  const target = executeRunsForIssue(issue.id, runs).find((run) => run.id === runId) ?? null
  if (!target) return null
  if (currentSeen && compareRunChronology(target, currentSeen) < 0) return null
  if (currentConfirmed && compareRunChronology(target, currentConfirmed) < 0) return null

  if (action === 'viewed') {
    return {
      lastSeenExecuteRunId: runId,
      confirmedExecuteRunId: issue.confirmedExecuteRunId,
      confirmedAt: issue.confirmedAt,
    }
  }

  const alreadyConfirmed = issue.confirmedExecuteRunId === runId && issue.confirmedAt !== null
  return {
    lastSeenExecuteRunId: runId,
    confirmedExecuteRunId: runId,
    confirmedAt: alreadyConfirmed ? issue.confirmedAt : confirmedAt,
  }
}
