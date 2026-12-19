import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Issue, RunSummary, TaskWorkbenchItem } from './api.ts'
import {
  buildTaskWorkbenchView,
  deriveTaskWorkbenchTasks,
  isWithinTaskWorkbenchTimeRange,
  nextAttentionTask,
  taskWorkbenchStatus,
  type TaskWorkbenchFilter,
} from './task-workbench.ts'

function makeIssue(over: Partial<Issue> = {}): Issue {
  return {
    id: 'i1',
    title: '任务',
    description: '',
    status: 'todo',
    assignee: null,
    labels: [],
    createdAt: 1,
    updatedAt: 1,
    source: null,
    lastSeenExecuteRunId: null,
    confirmedExecuteRunId: null,
    confirmedAt: null,
    ...over,
  }
}

function makeRun(over: Partial<RunSummary> = {}): RunSummary {
  return {
    runId: 'r1',
    kind: 'execute',
    status: 'completed',
    agentId: 'a1',
    subject: { type: 'issue', id: 'i1' },
    workDir: '/w',
    queuedAt: 100,
    startedAt: 100,
    finishedAt: 200,
    failureReason: null,
    chainDepth: 0,
    ...over,
  }
}

function makeItem(
  id: string,
  over: {
    issue?: Partial<Issue>
    run?: Partial<RunSummary> | null
    preview?: string | null
    executeRunCount?: number
  } = {},
): TaskWorkbenchItem {
  return {
    issue: makeIssue({ id, ...over.issue }),
    latestExecuteRun:
      over.run === null ? null : makeRun({ runId: `${id}-run`, subject: { type: 'issue', id }, ...over.run }),
    executeRunCount: over.executeRunCount ?? (over.run === null ? 0 : 1),
    preview: over.preview ?? null,
  }
}

const NOW = 10 * 24 * 60 * 60 * 1000

describe('task workbench status', () => {
  test('abandoned wins, then run lifecycle, then result cursor', () => {
    assert.equal(
      taskWorkbenchStatus(
        makeItem('i1', { issue: { status: 'cancelled' }, run: { status: 'completed' } }),
      ),
      'abandoned',
    )
    assert.equal(taskWorkbenchStatus(makeItem('i1', { run: null })), 'queued')
    for (const status of ['deferred', 'queued', 'waiting_local_directory'] as const) {
      assert.equal(taskWorkbenchStatus(makeItem('i1', { run: { status } })), 'queued', status)
    }
    for (const status of ['dispatched', 'running'] as const) {
      assert.equal(taskWorkbenchStatus(makeItem('i1', { run: { status } })), 'running', status)
    }
    for (const status of ['failed', 'cancelled'] as const) {
      assert.equal(taskWorkbenchStatus(makeItem('i1', { run: { status } })), 'failed', status)
    }

    assert.equal(
      taskWorkbenchStatus(
        makeItem('i1', {
          run: { runId: 'r1', status: 'completed' },
          issue: { confirmedExecuteRunId: 'r1' },
        }),
      ),
      'done',
    )
    assert.equal(
      taskWorkbenchStatus(
        makeItem('i1', {
          run: { runId: 'r1', status: 'completed' },
          issue: { lastSeenExecuteRunId: 'r1' },
        }),
      ),
      'review',
    )
    assert.equal(
      taskWorkbenchStatus(makeItem('i1', { run: { runId: 'r1', status: 'completed' } })),
      'unread',
    )
    assert.equal(
      taskWorkbenchStatus(
        makeItem('i1', {
          run: { runId: 'r2', status: 'completed' },
          issue: { lastSeenExecuteRunId: 'r1', confirmedExecuteRunId: 'r1' },
        }),
      ),
      'unread',
    )
  })

  test('activityAt falls back from finishedAt to startedAt to queuedAt to issue.updatedAt', () => {
    const tasks = deriveTaskWorkbenchTasks([
      makeItem('i-finished', { run: { finishedAt: 900, startedAt: 800, queuedAt: 700 }, issue: { updatedAt: 100 } }),
      makeItem('i-started', { run: { finishedAt: null, startedAt: 800, queuedAt: 700 }, issue: { updatedAt: 100 } }),
      makeItem('i-queued', { run: { finishedAt: null, startedAt: null, queuedAt: 700 }, issue: { updatedAt: 100 } }),
      makeItem('i-issue', { run: null, issue: { updatedAt: 600 } }),
    ])
    const byId = new Map(tasks.map((task) => [task.issue.id, task.activityAt]))
    assert.equal(byId.get('i-finished'), 900)
    assert.equal(byId.get('i-started'), 800)
    assert.equal(byId.get('i-queued'), 700)
    assert.equal(byId.get('i-issue'), 600)
  })
})

describe('task workbench ordering, grouping, and filters', () => {
  test('orders by status priority, newest activity, then ASCII issue id', () => {
    const tasks = deriveTaskWorkbenchTasks([
      makeItem('z-done', { issue: { confirmedExecuteRunId: 'z-done-run' }, run: { finishedAt: 500 } }),
      makeItem('b-failed', { run: { status: 'failed', finishedAt: 500 } }),
      makeItem('a-failed', { run: { status: 'failed', finishedAt: 500 } }),
      makeItem('unread-old', { run: { finishedAt: 100 } }),
      makeItem('unread-new', { run: { finishedAt: 900 } }),
      makeItem('running', { run: { status: 'running', finishedAt: null, startedAt: 800 } }),
      makeItem('queued', { run: null, issue: { updatedAt: 700 } }),
    ])
    assert.deepEqual(
      tasks.map((task) => task.issue.id),
      ['unread-new', 'unread-old', 'a-failed', 'b-failed', 'running', 'queued', 'z-done'],
    )
  })

  test('groups attention, active, and completed; abandoned stays in completed', () => {
    const view = buildTaskWorkbenchView({
      items: [
        makeItem('unread', { run: { finishedAt: NOW - 10 } }),
        makeItem('failed', { run: { status: 'failed', finishedAt: NOW - 20 } }),
        makeItem('running', { run: { status: 'running', finishedAt: null, startedAt: NOW - 30 } }),
        makeItem('done', {
          issue: { confirmedExecuteRunId: 'done-run' },
          run: { finishedAt: NOW - 40 },
        }),
        makeItem('abandoned', {
          issue: { status: 'cancelled' },
          run: { finishedAt: NOW - 50 },
        }),
      ],
      filter: 'all',
      timeRange: '7d',
      search: '',
      now: NOW,
      doneCollapsed: true,
    })

    assert.deepEqual(view.groups.map((group) => group.key), ['attention', 'active', 'completed'])
    const attention = view.groups.find((group) => group.key === 'attention')
    assert.equal(attention?.statusCounts.unread, 1)
    assert.equal(attention?.statusCounts.failed, 1)
    assert.equal(attention?.collapsed, false)

    const completed = view.groups.find((group) => group.key === 'completed')
    assert.deepEqual(completed?.tasks.map((task) => task.issue.id).sort(), ['abandoned', 'done'])
    assert.equal(completed?.collapsed, true)
    assert.equal(completed?.canCollapse, true)
    assert.equal(completed?.statusCounts.done, 1)
    assert.equal(completed?.statusCounts.abandoned, 1)
  })

  test('completed group expands for filter=done or non-empty search', () => {
    const items = [
      makeItem('done', {
        issue: { confirmedExecuteRunId: 'done-run' },
        run: { finishedAt: NOW - 10 },
      }),
    ]
    const byDoneFilter = buildTaskWorkbenchView({
      items,
      filter: 'done',
      timeRange: '7d',
      search: '',
      now: NOW,
      doneCollapsed: true,
    })
    assert.equal(byDoneFilter.groups[0]?.collapsed, false)
    assert.equal(byDoneFilter.groups[0]?.canCollapse, false)

    const bySearch = buildTaskWorkbenchView({
      items,
      filter: 'all',
      timeRange: '7d',
      search: '任务',
      now: NOW,
      doneCollapsed: true,
    })
    assert.equal(bySearch.groups[0]?.collapsed, false)
    assert.equal(bySearch.groups[0]?.canCollapse, false)
  })

  test('time ranges use injected now and filter counts follow the selected range', () => {
    assert.equal(isWithinTaskWorkbenchTimeRange(NOW - 60 * 60 * 1000, 'today', NOW), true)
    assert.equal(isWithinTaskWorkbenchTimeRange(NOW - 2 * 24 * 60 * 60 * 1000, 'today', NOW), false)
    assert.equal(isWithinTaskWorkbenchTimeRange(NOW - 2 * 24 * 60 * 60 * 1000, '7d', NOW), true)
    assert.equal(isWithinTaskWorkbenchTimeRange(NOW - 8 * 24 * 60 * 60 * 1000, '7d', NOW), false)

    const items = [
      makeItem('today-unread', { run: { finishedAt: NOW - 60 * 60 * 1000 } }),
      makeItem('week-done', {
        issue: { confirmedExecuteRunId: 'week-done-run' },
        run: { finishedAt: NOW - 2 * 24 * 60 * 60 * 1000 },
      }),
      makeItem('old-failed', { run: { status: 'failed', finishedAt: NOW - 10 * 24 * 60 * 60 * 1000 } }),
    ]
    const today = buildTaskWorkbenchView({
      items,
      filter: 'all',
      timeRange: 'today',
      search: '',
      now: NOW,
      doneCollapsed: false,
    })
    assert.equal(today.visibleTasks.length, 1)
    assert.deepEqual(today.filterCounts, {
      all: 1,
      running: 0,
      unread: 1,
      review: 0,
      failed: 0,
      done: 0,
    })

    const week = buildTaskWorkbenchView({
      items,
      filter: 'all',
      timeRange: '7d',
      search: '',
      now: NOW,
      doneCollapsed: false,
    })
    assert.equal(week.filterCounts.all, 2)
    assert.equal(week.filterCounts.unread, 1)
    assert.equal(week.filterCounts.done, 1)
    assert.equal(week.groups.find((group) => group.key === 'completed')?.timeFilteredOutCount, 0)

    const all = buildTaskWorkbenchView({
      items,
      filter: 'failed',
      timeRange: 'all',
      search: '',
      now: NOW,
      doneCollapsed: false,
    })
    assert.deepEqual(all.visibleTasks.map((task) => task.issue.id), ['old-failed'])
  })

  test('every filter selects its exact status, while done includes abandoned', () => {
    const items = [
      makeItem('unread', { run: { finishedAt: NOW - 1 } }),
      makeItem('review', { issue: { lastSeenExecuteRunId: 'review-run' }, run: { finishedAt: NOW - 2 } }),
      makeItem('failed', { run: { status: 'failed', finishedAt: NOW - 3 } }),
      makeItem('running', { run: { status: 'running', finishedAt: null, startedAt: NOW - 4 } }),
      makeItem('queued', { run: null, issue: { updatedAt: NOW - 5 } }),
      makeItem('done', { issue: { confirmedExecuteRunId: 'done-run' }, run: { finishedAt: NOW - 6 } }),
      makeItem('abandoned', { issue: { status: 'cancelled' }, run: { finishedAt: NOW - 7 } }),
    ]
    const expected: Record<TaskWorkbenchFilter, string[]> = {
      all: ['unread', 'review', 'failed', 'running', 'queued', 'done', 'abandoned'],
      running: ['running'],
      unread: ['unread'],
      review: ['review'],
      failed: ['failed'],
      done: ['done', 'abandoned'],
    }
    for (const filter of Object.keys(expected) as TaskWorkbenchFilter[]) {
      const view = buildTaskWorkbenchView({
        items,
        filter,
        timeRange: 'all',
        search: '',
        now: NOW,
        doneCollapsed: false,
      })
      assert.deepEqual(
        view.visibleTasks.map((task) => task.issue.id),
        expected[filter],
        filter,
      )
    }
  })

  test('search covers title, description, agent name, and preview', () => {
    const agentNames = new Map([['agent-42', '小美']])
    const items = [
      makeItem('by-title', {
        issue: { title: '整理竞品动态', description: 'elsewhere' },
        run: { agentId: 'agent-1' },
        preview: 'nothing',
      }),
      makeItem('by-description', {
        issue: { title: '周报', description: '包含客户续约风险' },
        run: { agentId: 'agent-2' },
        preview: 'nothing',
      }),
      makeItem('by-agent', {
        issue: { title: '材料', assignee: { type: 'agent', id: 'agent-42' } },
        run: { agentId: 'agent-42' },
        preview: 'nothing',
      }),
      makeItem('by-preview', {
        issue: { title: '账单' },
        run: { agentId: 'agent-3' },
        preview: '发现一条需要人工确认的记录',
      }),
    ]

    const cases: Array<[string, string]> = [
      ['竞品', 'by-title'],
      ['续约风险', 'by-description'],
      ['小美', 'by-agent'],
      ['人工确认', 'by-preview'],
    ]
    for (const [query, expectedId] of cases) {
      const view = buildTaskWorkbenchView({
        items,
        filter: 'all',
        timeRange: 'all',
        search: query,
        now: NOW,
        doneCollapsed: false,
        agentNames,
      })
      assert.deepEqual(view.visibleTasks.map((task) => task.issue.id), [expectedId], query)
    }
  })

  test('working count is global, while next attention follows the filtered view', () => {
    const items = [
      makeItem('running-old', { run: { status: 'running', finishedAt: null, startedAt: NOW - 20 * 60 * 60 * 1000 } }),
      makeItem('unread-new', { run: { finishedAt: NOW - 10 } }),
      makeItem('review', { issue: { lastSeenExecuteRunId: 'review-run' }, run: { finishedAt: NOW - 20 } }),
      makeItem('failed', { run: { status: 'failed', finishedAt: NOW - 30 } }),
      makeItem('done', { issue: { confirmedExecuteRunId: 'done-run' }, run: { finishedAt: NOW - 40 } }),
    ]
    const view = buildTaskWorkbenchView({
      items,
      filter: 'all',
      timeRange: 'today',
      search: '',
      now: NOW,
      doneCollapsed: false,
    })
    assert.equal(view.workingCount, 1)
    assert.equal(nextAttentionTask(view.visibleTasks, 'unread-new')?.issue.id, 'review')
    assert.equal(nextAttentionTask(view.visibleTasks, 'review')?.issue.id, 'unread-new')
    assert.equal(nextAttentionTask(view.visibleTasks, null)?.issue.id, 'unread-new')
  })
})
