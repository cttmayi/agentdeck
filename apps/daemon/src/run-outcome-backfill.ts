/**
 * ★ D281：**给旧 run 补结果摘要**（`db/workspaces/<ws>/runs/<runId>.json`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要它
 * ══════════════════════════════════════════════════════════════════
 *
 * D281 把"功能要的文本"从消息流（日志）里抽成了 `RunOutcome`（终稿 + ③ 任务块），
 * 由 executor 收尾时写。但**在那之前跑过的 run 没有这份摘要**——它们的
 * 「最后结果」「对话里的回复」仍然只能从消息流读。
 *
 * 也就是说：不补的话，"删掉 `logs/` 不影响功能"这句话**只对新的 run 成立**，
 * 老历史一删就空。那正是这次要拆掉的那种半截承诺，所以启动对账里补一次。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三条边界
 * ══════════════════════════════════════════════════════════════════
 *
 *   ① **只补缺字段**：已有摘要保留原值，只给老摘要补上后加的 `toolCount`；
 *   ② **不覆盖正文、不猜正文**：日志已被清理时不伪造回复；已有摘要只补工具次数 0，
 *      与删除日志后的回看结果一致；
 *   ③ **便宜**：候选查询只挑真正缺摘要（或缺后加的 `toolCount`）的 run；补完就
 *      永久 no-op。存储适配器分别用联表查询和摘要目录索引，不再把全部 run 拉出来
 *      逐条读一遍。
 */

import type { Store } from '@agentdeck/domain'
import type { RunId, WorkspaceId } from '@agentdeck/protocol'
import { lastTextOf, taskBlockOf, toolCountOf } from './run-text.ts'

/** 一次最多处理多少条（防止一个巨大的老库在启动时卡太久；剩下的下一轮接着补）。 */
const BATCH_LIMIT = 500

export type BackfillResult = {
  /** 这一轮补上的条数。 */
  backfilled: number
  /** 想补但没补上的条数（消息流读不出来）。 */
  failed: number
  /** 是否还有下一批：1 表示游标之后仍有候选，0 表示已扫完。 */
  remaining: number
  /** 本批实际处理到的最后一条候选；失败候选也会推进到这里，避免永久堵住队列。 */
  lastRunId: RunId | null
}

export type DrainRunOutcomeBackfillResult = {
  backfilled: number
  failed: number
  batches: number
}

export type DrainRunOutcomeBackfillOptions = {
  limit?: number
  now?: () => number
  afterRunId?: RunId
  signal?: AbortSignal
  yieldBetweenBatches?: () => Promise<void>
}

export async function backfillRunOutcomes(
  store: Store,
  workspaceId: WorkspaceId,
  opts: {
    limit?: number
    now?: () => number
    afterRunId?: RunId
    signal?: AbortSignal
  } = {},
): Promise<BackfillResult> {
  const requestedLimit = opts.limit ?? BATCH_LIMIT
  const limit = Number.isFinite(requestedLimit) ? Math.max(0, Math.floor(requestedLimit)) : 0
  if (limit === 0) return { backfilled: 0, failed: 0, remaining: 0, lastRunId: null }
  const now = opts.now ?? Date.now
  // 多取一条只为判断"是否还有下一批"，不把整库 run 连同正文搬进内存。
  const candidates = await store.listRunsNeedingOutcome(workspaceId, limit + 1, opts.afterRunId)
  const batch = candidates.slice(0, limit)
  let backfilled = 0
  let failed = 0
  let processed = 0
  let lastRunId: RunId | null = null
  for (const run of batch) {
    if (opts.signal?.aborted) break
    lastRunId = run.id
    processed += 1
    /*
     * ⚠️ 判"有没有摘要"要看 store 怎么说，而不是自己拼路径：写/读两边必须同一个来源，
     *   否则"看起来缺"与"其实有"会在这里分叉（文件适配器一条路径、sqlite 一张表）。
     */
    const existing = await store.readRunOutcome(run.id).catch(() => null)
    if (existing !== null && typeof existing.toolCount === 'number') continue
    let messages
    try {
      messages = await store.listRunMessages(run.id)
    } catch {
      failed += 1
      continue
    }
    // 消息流已经不在（日志被清理过）：没有摘要时跳过；已有摘要只把缺失的
    // 工具次数记为 0，与删除日志后的回看结果一致，也避免每次启动重复扫描。
    if (messages.length === 0) {
      if (existing !== null) {
        try {
          await store.writeRunOutcome(run.id as RunId, { ...existing, toolCount: 0 })
          backfilled += 1
        } catch {
          failed += 1
        }
        continue
      }
      failed += 1
      continue
    }
    try {
      await store.writeRunOutcome(run.id as RunId, {
        finalText: existing === null ? lastTextOf(messages) : existing.finalText,
        taskBlock: existing === null ? taskBlockOf(messages) : existing.taskBlock,
        toolCount: toolCountOf(messages),
        // 用 run 自己的收尾时间：这份摘要描述的是**那次 run**，不是"现在"
        savedAt: existing?.savedAt ?? run.finishedAt ?? run.queuedAt ?? now(),
      })
      backfilled += 1
    } catch {
      failed += 1
    }
  }
  return {
    backfilled,
    failed,
    remaining: processed < candidates.length ? 1 : 0,
    lastRunId,
  }
}

/**
 * 持续按游标扫完当前工作区的候选。
 *
 * 启动对账先同步处理一批，让最常见的库不增加启动等待；超过一批时由 daemon 在后台
 * 调用这里。批次之间让出事件循环，避免一次大迁移把 HTTP/SSE 卡住；收到关闭信号时
 * 在当前候选处理完后停下。游标只覆盖本轮启动；消息流缺失的失败候选仍会被越过，
 * 下次启动会从头发重新尝试一遍（日志可能已从备份恢复）。
 */
export async function drainRunOutcomeBackfill(
  store: Store,
  workspaceId: WorkspaceId,
  opts: DrainRunOutcomeBackfillOptions = {},
): Promise<DrainRunOutcomeBackfillResult> {
  let afterRunId = opts.afterRunId
  let backfilled = 0
  let failed = 0
  let batches = 0
  const yieldBetweenBatches =
    opts.yieldBetweenBatches ??
    (() => new Promise<void>((resolve) => setImmediate(resolve)))

  while (!isAborted(opts.signal)) {
    const result = await backfillRunOutcomes(store, workspaceId, {
      ...(opts.limit === undefined ? {} : { limit: opts.limit }),
      ...(opts.now === undefined ? {} : { now: opts.now }),
      ...(afterRunId === undefined ? {} : { afterRunId }),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    })
    batches += 1
    backfilled += result.backfilled
    failed += result.failed
    if (result.lastRunId === null || result.remaining === 0) break
    if (lastRunIdUnchanged(afterRunId, result.lastRunId)) break
    afterRunId = result.lastRunId
    if (isAborted(opts.signal)) break
    await yieldBetweenBatches()
  }

  return { backfilled, failed, batches }
}

function lastRunIdUnchanged(afterRunId: RunId | undefined, lastRunId: RunId): boolean {
  return afterRunId !== undefined && String(afterRunId) === String(lastRunId)
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}
