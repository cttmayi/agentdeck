import type { Issue, IssueSource, RunId, RunTrigger, WorkspaceId } from '@agentdeck/protocol'
import type { Page, Store } from '@agentdeck/domain'
import type { Schedule } from './schedules.ts'
import { sourceOf } from './trigger-model.ts'

type TriggerIssueSource = Exclude<IssueSource, { kind: 'workflow' | 'service' }>
type TriggerRunTrigger = Extract<RunTrigger, 'schedule' | 'directory' | 'webhook'>

/** 触发器创建的 issue 来源与直接提交 run 的 trigger 必须来自同一份判断。 */
export interface TriggerOrigin {
  issueSource: TriggerIssueSource
  runTrigger: TriggerRunTrigger
}

export function triggerOriginOf(
  trigger: Pick<Schedule, 'id' | 'name' | 'source' | 'cron'>,
): TriggerOrigin {
  const source = sourceOf(trigger)
  switch (source.kind) {
    case 'schedule':
      return {
        issueSource: {
          kind: 'schedule',
          scheduleId: trigger.id,
          scheduleName: trigger.name,
        },
        runTrigger: 'schedule',
      }
    case 'directory':
      return {
        issueSource: {
          kind: 'directory',
          triggerId: trigger.id,
          triggerName: trigger.name,
        },
        runTrigger: 'directory',
      }
    case 'webhook':
      return {
        issueSource: {
          kind: 'webhook',
          triggerId: trigger.id,
          triggerName: trigger.name,
        },
        runTrigger: 'webhook',
      }
    default: {
      const unreachable: never = source
      throw new Error(`未知的触发源：${JSON.stringify(unreachable)}`)
    }
  }
}

export interface TriggerOriginRepair {
  issues: number
  runs: number
}

const ISSUE_PAGE_SIZE = 200

/**
 * 修复旧版本把目录 / Webhook 触发写成了定时来源的持久化记录。
 *
 * issue 来源仍以触发器当前 kind 为准；名称沿用 issue 里已有的快照，不追改触发器后来
 * 的改名。run 只修触发器记录明确指向的那几条，人工继续执行产生的 assignment 不动。
 */
export async function repairTriggerOrigins(
  store: Store,
  workspaceId: WorkspaceId,
  triggers: readonly Schedule[],
): Promise<TriggerOriginRepair> {
  const scopedTriggers = triggers.filter((trigger) => trigger.workspaceId === workspaceId)
  const triggersById = new Map(scopedTriggers.map((trigger) => [trigger.id, trigger]))
  let issues = 0
  let cursor: string | null = null

  do {
    const page: Page<Issue> = cursor === null
      ? await store.listIssues({ workspaceId, limit: ISSUE_PAGE_SIZE })
      : await store.listIssues({ workspaceId, limit: ISSUE_PAGE_SIZE, cursor })
    for (const issue of page.items) {
      const current = issue.source
      if (current?.kind !== 'schedule') continue
      const trigger = triggersById.get(current.scheduleId)
      if (!trigger) continue
      const expected = triggerOriginOf(trigger).issueSource
      if (expected.kind === 'schedule') continue
      const nextSource: TriggerIssueSource = {
        ...expected,
        triggerName: current.scheduleName,
      }
      await store.insertIssue({ ...issue, source: nextSource })
      issues += 1
    }
    cursor = page.nextCursor
  } while (cursor !== null)

  let runs = 0
  for (const trigger of scopedTriggers) {
    const expected = triggerOriginOf(trigger).runTrigger
    if (expected === 'schedule') continue
    const recordedRuns = new Map<RunId, string | null>()
    for (const record of trigger.records ?? []) {
      if (record.runId !== null && !recordedRuns.has(record.runId)) {
        recordedRuns.set(record.runId, record.issueId)
      }
    }
    for (const [runId, issueId] of recordedRuns) {
      const run = await store.getRun(runId)
      if (!run || run.workspaceId !== workspaceId || run.trigger !== 'schedule') continue
      if (
        issueId !== null &&
        (run.subject.type !== 'issue' || run.subject.id !== issueId)
      ) {
        continue
      }
      await store.insertRun({ ...run, trigger: expected })
      runs += 1
    }
  }

  return { issues, runs }
}
