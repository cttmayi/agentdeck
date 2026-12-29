/**
 * 任务列表**分组**（2026-11，使用者立项，demo v3 拍板）。
 *
 * 同一来源的任务一组（定时 / 目录 / Webhook 触发器按触发器、编排按编排），
 * 手动创建（无 `source`）一组。
 *
 * 规则（拍板定稿，探针与单测一起钉住）：
 * · 组间按「组内最新任务时间」倒排——**手动创建组也参与**（不固定压底），
 *   哪组最近有产出哪组靠前；
 * · 组内保持传入顺序（调用方已按时间倒序排好——分组**不重排**行）；
 * · 老数据（`source` 缺失 = undefined）与 `source: null` 一样归「手动创建」，
 *   不猜、不误归。
 *
 * 纯函数是为了单测可及：探针量界面交互，这条分组/排序逻辑在这里钉死。
 */
import type { Issue } from '../lib/api.ts'

export interface TaskGroup<I> {
  /** 'manual' 或「来源类型:id」。 */
  key: string
  /** 组头显示的名字（手动组由调用方给词条翻译名）。 */
  name: string
  /** 完整元素（如 `{ issue, info }`）——组内保持传入顺序，不重排。 */
  items: I[]
  /** 组内最新任务的创建时间（组间排序用）。 */
  latest: number
}

/** 手动组（无来源任务）的 key——不能与任何 scheduleId 冲突的保留字。 */
export const MANUAL_GROUP_KEY = 'manual'

function groupOfSource(
  source: Issue['source'] | undefined,
): { key: string; name: string } | null {
  if (source === null || source === undefined) return null
  switch (source.kind) {
    case 'schedule':
      return { key: `schedule:${source.scheduleId}`, name: source.scheduleName }
    case 'directory':
      return { key: `directory:${source.triggerId}`, name: source.triggerName }
    case 'webhook':
      return { key: `webhook:${source.triggerId}`, name: source.triggerName }
    case 'service':
      return { key: `service:${source.serviceId}`, name: source.serviceName }
    case 'workflow':
      return { key: `workflow:${source.workflowId}`, name: source.workflowName }
    default: {
      const unreachable: never = source
      throw new Error(`未知的任务来源：${JSON.stringify(unreachable)}`)
    }
  }
}

export function groupTasks<I extends { issue: Pick<Issue, 'source' | 'createdAt'> }>(
  staged: ReadonlyArray<I>,
  manualName: string,
): TaskGroup<I>[] {
  const byKey = new Map<string, TaskGroup<I>>()
  for (const item of staged) {
    const sourceGroup = groupOfSource(item.issue.source)
    const key = sourceGroup?.key ?? MANUAL_GROUP_KEY
    const name = sourceGroup?.name ?? manualName
    const g = byKey.get(key)
    if (g) {
      g.items.push(item)
      g.latest = Math.max(g.latest, item.issue.createdAt)
    } else {
      byKey.set(key, { key, name, items: [item], latest: item.issue.createdAt })
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : 0,
  )
}

/**
 * 组内的**两级展开**（D458，使用者："展开分 2 级……3 天内有任务在第一级展开中，
 * 超过 3 天的在第二级展开中"）。
 *
 * 为什么切在这条线上：分组视图一进页面就把每个来源组**整组摊开**，一个跑了几周的
 * 定时任务能摊出几十行，"最近在做什么"反而看不见。于是组内按创建时间切成两段：
 *   · 一级（3 天内）——默认展开，这是"最近"；
 *   · 二级（更早）——收在组底那张卡片里，点开才出来。
 *
 * 边界（都写死在这里，方便单测）：
 *   · 恰好 3 天前算**一级**（`<=`）——"3 天内"这句话在中文里含边界，别让人为了
 *     一条几秒之差的任务去点开二级；
 *   · 组内顺序**不变**（调用方已按时间倒序排好），两段各自保持原序。
 */
export const RECENT_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

export interface TaskGroupSplit<I> {
  /** 3 天内的（一级，默认展开）。 */
  recent: I[]
  /** 更早的（二级，收在组底那张卡片里）。 */
  older: I[]
}

export function splitByAge<I extends { issue: Pick<Issue, 'createdAt'> }>(
  items: readonly I[],
  now: number,
  windowMs: number = RECENT_WINDOW_MS,
): TaskGroupSplit<I> {
  const recent: I[] = []
  const older: I[] = []
  for (const item of items) {
    // 未来的时间（时钟漂移）也按一级算——它"在 3 天内"这件事成立
    if (now - item.issue.createdAt <= windowMs) recent.push(item)
    else older.push(item)
  }
  return { recent, older }
}

/**
 * 这个分组**默认展开吗**（D459，使用者："默认进入页面展开第一级，但如果第一级没有内容，
 * 默认不展开"）。
 *
 * 规则只有一句：**一级（3 天内）有内容才默认展开**。
 * 为什么不是"总是展开"：一个只有老任务的组（比如一周前停掉的定时任务）展开后是一整片空，
 * 接着才是组底那张卡片——看起来像"这一组坏了"。
 */
export function defaultGroupOpen<I extends { issue: Pick<Issue, 'createdAt'> }>(
  items: readonly I[],
  now: number,
  windowMs: number = RECENT_WINDOW_MS,
): boolean {
  return splitByAge(items, now, windowMs).recent.length > 0
}
