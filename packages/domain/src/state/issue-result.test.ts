import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Issue, Run, RunStatus } from '@agentdeck/protocol'
import {
  compareRunChronology,
  compareRunIds,
  executeRunsForIssue,
  latestCompletedExecuteRunForIssue,
  latestExecuteRunForIssue,
  nextIssueResultCursor,
} from './issue-result.ts'

const ISSUE_ID = 'i1' as Issue['id']

function run(
  id: string,
  status: RunStatus,
  queuedAt: number,
  over: Partial<Pick<Run, 'agentId' | 'finishedAt' | 'subject'>> = {},
): Run {
  return {
    id: id as Run['id'],
    workspaceId: 'ws1' as Run['workspaceId'],
    kind: 'execute',
    status,
    agentId: (over.agentId ?? 'a1') as Run['agentId'],
    subject: over.subject ?? { type: 'issue', id: ISSUE_ID },
    trigger: 'assignment',
    derivedFrom: null,
    chainDepth: 0,
    skillRefs: [],
    workDir: null,
    waitReason: null,
    sessionId: null,
    attempt: 1,
    maxAttempts: 2,
    failureReason: null,
    usage: null,
    queuedAt,
    dispatchedAt: null,
    startedAt: null,
    finishedAt: over.finishedAt ?? null,
  }
}

function issue(over: Partial<Issue> = {}): Issue {
  return {
    id: ISSUE_ID as Issue['id'],
    workspaceId: 'ws1' as Issue['workspaceId'],
    title: '任务',
    description: '',
    status: 'todo',
    priority: 'none',
    assignee: null,
    labels: [],
    createdAt: 1,
    updatedAt: 1,
    source: null,
    workDir: null,
    lastSeenExecuteRunId: null,
    confirmedExecuteRunId: null,
    confirmedAt: null,
    ...over,
  }
}

describe('Issue 结果游标', () => {
  test('run id 按 ASCII 比较，不受 locale 影响', () => {
    assert.ok(compareRunIds('r10', 'r2') < 0)
    assert.ok(compareRunIds('r2', 'r10') > 0)
    assert.equal(compareRunIds('r1', 'r1'), 0)
  })

  test('execute run 按 queuedAt 升序，同毫秒按 run id ASCII 兜底', () => {
    const runs = [
      run('r2', 'completed', 100),
      run('r10', 'completed', 100),
      run('r1', 'completed', 50),
    ]
    assert.deepEqual(
      executeRunsForIssue(ISSUE_ID, runs).map((item) => item.id),
      ['r1', 'r10', 'r2'],
    )
    assert.ok(
      compareRunChronology({ id: 'r10' as Run['id'], queuedAt: 100 }, { id: 'r2' as Run['id'], queuedAt: 100 }) < 0,
    )
  })

  test('只收本任务的 execute run，忽略 review 与其他 subject', () => {
    const runs = [
      run('r1', 'completed', 10),
      run('r2', 'completed', 20, { subject: { type: 'issue', id: 'other' } }),
      { ...run('r3', 'completed', 30), kind: 'review' as const },
    ]
    assert.deepEqual(
      executeRunsForIssue(ISSUE_ID, runs).map((item) => item.id),
      ['r1'],
    )
  })

  test('最新 execute 不等于最新 completed：正在跑或失败时不能拿更早的 completed 当最新', () => {
    const running = [run('r1', 'completed', 10), run('r2', 'running', 20)]
    assert.equal(latestExecuteRunForIssue(ISSUE_ID, running)?.id, 'r2')
    assert.equal(latestCompletedExecuteRunForIssue(ISSUE_ID, running)?.id, 'r1')

    const failed = [run('r1', 'completed', 10), run('r2', 'failed', 20)]
    assert.equal(latestExecuteRunForIssue(ISSUE_ID, failed)?.id, 'r2')
    assert.equal(latestCompletedExecuteRunForIssue(ISSUE_ID, failed)?.id, 'r1')
  })

  test('viewed 只接受最新 completed execute run，并幂等', () => {
    const runs = [run('r1', 'completed', 10), run('r2', 'completed', 20)]
    const first = nextIssueResultCursor(issue(), runs, 'r2' as Run['id'], 'viewed', 999)
    assert.deepEqual(first, {
      lastSeenExecuteRunId: 'r2',
      confirmedExecuteRunId: null,
      confirmedAt: null,
    })
    const again = nextIssueResultCursor(issue(first!), runs, 'r2' as Run['id'], 'viewed', 999)
    assert.deepEqual(again, first)
  })

  test('拒绝旧 run、非最新 run 与非 completed run', () => {
    const completed = [run('r1', 'completed', 10), run('r2', 'completed', 20)]
    assert.equal(nextIssueResultCursor(issue(), completed, 'r1' as Run['id'], 'viewed', 1), null)
    assert.equal(
      nextIssueResultCursor(
        issue({ lastSeenExecuteRunId: 'r2' as Run['id'] }),
        completed,
        'r1' as Run['id'],
        'viewed',
        1,
      ),
      null,
    )

    const running = [run('r1', 'completed', 10), run('r2', 'running', 20)]
    assert.equal(nextIssueResultCursor(issue(), running, 'r2' as Run['id'], 'viewed', 1), null)
    assert.equal(nextIssueResultCursor(issue(), running, 'r1' as Run['id'], 'viewed', 1), null)
  })

  test('★ 最新 run 正在跑或失败时，更早的 completed run 也不能推进游标', () => {
    for (const status of ['running', 'failed', 'cancelled'] as const) {
      const runs = [run('r1', 'completed', 10), run('r2', status, 20)]
      assert.equal(
        nextIssueResultCursor(issue(), runs, 'r1' as Run['id'], 'viewed', 1),
        null,
        `最新 execute 为 ${status} 时不得确认旧结果`,
      )
      assert.equal(
        nextIssueResultCursor(issue(), runs, 'r1' as Run['id'], 'confirm', 1),
        null,
        `最新 execute 为 ${status} 时不得确认旧结果`,
      )
    }
  })

  test('游标指向的 run 已被删除时，允许推进到当前最新 run', () => {
    const runs = [run('r2', 'completed', 20)]
    const patch = nextIssueResultCursor(
      issue({
        lastSeenExecuteRunId: 'r1' as Run['id'],
        confirmedExecuteRunId: 'r1' as Run['id'],
        confirmedAt: 5,
      }),
      runs,
      'r2' as Run['id'],
      'viewed',
      10,
    )
    assert.deepEqual(patch, {
      lastSeenExecuteRunId: 'r2',
      confirmedExecuteRunId: 'r1',
      confirmedAt: 5,
    })
  })

  test('confirm 同时推进已读；重复 confirm 保留首次 confirmedAt', () => {
    const runs = [run('r1', 'completed', 10)]
    const first = nextIssueResultCursor(issue(), runs, 'r1' as Run['id'], 'confirm', 100)
    assert.deepEqual(first, {
      lastSeenExecuteRunId: 'r1',
      confirmedExecuteRunId: 'r1',
      confirmedAt: 100,
    })
    const again = nextIssueResultCursor(issue(first!), runs, 'r1' as Run['id'], 'confirm', 200)
    assert.deepEqual(again, {
      lastSeenExecuteRunId: 'r1',
      confirmedExecuteRunId: 'r1',
      confirmedAt: 100,
    })
  })
})
