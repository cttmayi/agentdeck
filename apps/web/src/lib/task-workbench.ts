import type { TaskWorkbenchItem } from './api.ts'

export type TaskWorkbenchStatus =
  | 'unread'
  | 'review'
  | 'failed'
  | 'running'
  | 'queued'
  | 'done'
  | 'abandoned'

export type TaskWorkbenchFilter = 'all' | 'running' | 'unread' | 'review' | 'failed' | 'done'
export type TaskWorkbenchTimeRange = 'today' | '7d' | 'all'
export type TaskWorkbenchGroupKey = 'attention' | 'active' | 'completed'

export interface TaskWorkbenchTask extends TaskWorkbenchItem {
  status: TaskWorkbenchStatus
  activityAt: number
}

export interface TaskWorkbenchGroup {
  key: TaskWorkbenchGroupKey
  tasks: TaskWorkbenchTask[]
  collapsed: boolean
  canCollapse: boolean
  statusCounts: Record<TaskWorkbenchStatus, number>
  timeFilteredOutCount: number
}

export interface TaskWorkbenchView {
  visibleTasks: TaskWorkbenchTask[]
  groups: TaskWorkbenchGroup[]
  filterCounts: Record<TaskWorkbenchFilter, number>
  workingCount: number
}

export interface TaskWorkbenchViewInput {
  items: readonly TaskWorkbenchItem[]
  filter: TaskWorkbenchFilter
  timeRange: TaskWorkbenchTimeRange
  search: string
  now: number
  doneCollapsed: boolean
  agentNames?: ReadonlyMap<string, string>
}

export const TASK_WORKBENCH_STATUS_ORDER: readonly TaskWorkbenchStatus[] = [
  'unread',
  'review',
  'failed',
  'running',
  'queued',
  'done',
  'abandoned',
]

export const TASK_WORKBENCH_GROUPS: readonly {
  key: TaskWorkbenchGroupKey
  statuses: readonly TaskWorkbenchStatus[]
}[] = [
  { key: 'attention', statuses: ['unread', 'review', 'failed'] },
  { key: 'active', statuses: ['running', 'queued'] },
  { key: 'completed', statuses: ['done', 'abandoned'] },
]

export const DEFAULT_TASK_WORKBENCH_TIME_RANGE: TaskWorkbenchTimeRange = '7d'

const DAY_MS = 24 * 60 * 60 * 1000

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function activityAtOf(item: Pick<TaskWorkbenchItem, 'issue' | 'latestExecuteRun'>): number {
  const run = item.latestExecuteRun
  return run?.finishedAt ?? run?.startedAt ?? run?.queuedAt ?? item.issue.updatedAt
}

/** 工作台状态只由任务状态、最新 execute run 与结果游标推出。 */
export function taskWorkbenchStatus(
  item: Pick<TaskWorkbenchItem, 'issue' | 'latestExecuteRun'>,
): TaskWorkbenchStatus {
  if (item.issue.status === 'cancelled') return 'abandoned'
  const run = item.latestExecuteRun
  if (!run) return 'queued'

  if (run.status === 'deferred' || run.status === 'queued' || run.status === 'waiting_local_directory') {
    return 'queued'
  }
  if (run.status === 'dispatched' || run.status === 'running') return 'running'
  if (run.status === 'failed' || run.status === 'cancelled') return 'failed'
  if (run.status === 'completed') {
    if (item.issue.confirmedExecuteRunId === run.runId) return 'done'
    if (item.issue.lastSeenExecuteRunId === run.runId) return 'review'
    return 'unread'
  }
  return 'queued'
}

export function deriveTaskWorkbenchTasks(
  items: readonly TaskWorkbenchItem[],
): TaskWorkbenchTask[] {
  const statusOrder = new Map(
    TASK_WORKBENCH_STATUS_ORDER.map((status, index) => [status, index] as const),
  )
  return items
    .map((item) => ({
      ...item,
      status: taskWorkbenchStatus(item),
      activityAt: activityAtOf(item),
    }))
    .sort((left, right) => {
      const byStatus = (statusOrder.get(left.status) ?? 0) - (statusOrder.get(right.status) ?? 0)
      if (byStatus !== 0) return byStatus
      if (left.activityAt !== right.activityAt) return right.activityAt - left.activityAt
      return compareAscii(left.issue.id, right.issue.id)
    })
}

export function isWithinTaskWorkbenchTimeRange(
  activityAt: number,
  timeRange: TaskWorkbenchTimeRange,
  now: number,
): boolean {
  if (timeRange === 'all') return true
  const limit = timeRange === 'today' ? DAY_MS : 7 * DAY_MS
  return activityAt >= now - limit
}

function matchesFilter(status: TaskWorkbenchStatus, filter: TaskWorkbenchFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'done') return status === 'done' || status === 'abandoned'
  return status === filter
}

function matchesSearch(
  task: TaskWorkbenchTask,
  query: string,
  agentNames?: ReadonlyMap<string, string>,
): boolean {
  if (query === '') return true
  const agentIds = new Set<string>()
  if (task.issue.assignee?.id) agentIds.add(task.issue.assignee.id)
  if (task.latestExecuteRun?.agentId) agentIds.add(task.latestExecuteRun.agentId)
  const agentText = [...agentIds].flatMap((id) => [id, agentNames?.get(id) ?? '']).join(' ')
  return [task.issue.title, task.issue.description, task.preview ?? '', agentText]
    .join('\n')
    .toLowerCase()
    .includes(query)
}

function statusCounts(tasks: readonly TaskWorkbenchTask[]): Record<TaskWorkbenchStatus, number> {
  const counts: Record<TaskWorkbenchStatus, number> = {
    unread: 0,
    review: 0,
    failed: 0,
    running: 0,
    queued: 0,
    done: 0,
    abandoned: 0,
  }
  for (const task of tasks) counts[task.status] += 1
  return counts
}

export function buildTaskWorkbenchView(input: TaskWorkbenchViewInput): TaskWorkbenchView {
  const tasks = deriveTaskWorkbenchTasks(input.items)
  const inTimeRange = tasks.filter((task) =>
    isWithinTaskWorkbenchTimeRange(task.activityAt, input.timeRange, input.now),
  )
  const query = input.search.trim().toLowerCase()
  const visibleTasks = inTimeRange.filter(
    (task) =>
      matchesFilter(task.status, input.filter) &&
      matchesSearch(task, query, input.agentNames),
  )

  const filterCounts: Record<TaskWorkbenchFilter, number> = {
    all: inTimeRange.length,
    running: 0,
    unread: 0,
    review: 0,
    failed: 0,
    done: 0,
  }
  for (const task of inTimeRange) {
    if (task.status === 'running') filterCounts.running += 1
    else if (task.status === 'unread') filterCounts.unread += 1
    else if (task.status === 'review') filterCounts.review += 1
    else if (task.status === 'failed') filterCounts.failed += 1
    else if (task.status === 'done' || task.status === 'abandoned') filterCounts.done += 1
  }

  const groups: TaskWorkbenchGroup[] = []
  for (const definition of TASK_WORKBENCH_GROUPS) {
    const groupTasks = visibleTasks.filter((task) => definition.statuses.includes(task.status))
    if (groupTasks.length === 0) continue
    const canCollapse =
      definition.key === 'completed' && input.filter !== 'done' && query === ''
    const collapsed = canCollapse && input.doneCollapsed
    const timeFilteredOutCount =
      definition.key === 'completed'
        ? tasks.filter(
            (task) =>
              definition.statuses.includes(task.status) &&
              !isWithinTaskWorkbenchTimeRange(task.activityAt, input.timeRange, input.now),
          ).length
        : 0
    groups.push({
      key: definition.key,
      tasks: groupTasks,
      collapsed,
      canCollapse,
      statusCounts: statusCounts(groupTasks),
      timeFilteredOutCount,
    })
  }

  return {
    visibleTasks,
    groups,
    filterCounts,
    workingCount: tasks.filter((task) => task.status === 'running').length,
  }
}

/** 当前筛选视图里的下一条待处理任务；“完成并看下一项”也走这条规则。 */
export function nextAttentionTask(
  visibleTasks: readonly TaskWorkbenchTask[],
  currentIssueId: string | null,
): TaskWorkbenchTask | null {
  return (
    visibleTasks.find(
      (task) =>
        task.issue.id !== currentIssueId &&
        (task.status === 'unread' || task.status === 'review' || task.status === 'failed'),
    ) ?? null
  )
}
