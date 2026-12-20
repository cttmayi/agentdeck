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
 *   ③ **便宜**：判据是内存里过一遍 run 列表 + 每条一次 stat；补完就永久 no-op。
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
  /** 还有多少条留着下一轮（超过 `BATCH_LIMIT` 时）。 */
  remaining: number
}

export async function backfillRunOutcomes(
  store: Store,
  workspaceId: WorkspaceId,
  opts: { limit?: number; now?: () => number } = {},
): Promise<BackfillResult> {
  const limit = opts.limit ?? BATCH_LIMIT
  const now = opts.now ?? Date.now
  // 全量 run（列表接口是分页的，这里要的就是"所有还缺摘要的"）
  const page = await store.listRuns({ workspaceId, limit: 100_000 })
  let backfilled = 0
  let failed = 0
  let examined = 0
  let remaining = 0
  for (const run of page.items) {
    if (examined >= limit) {
      remaining += 1
      continue
    }
    /*
     * ⚠️ 判"有没有摘要"要看 store 怎么说，而不是自己拼路径：写/读两边必须同一个来源，
     *   否则"看起来缺"与"其实有"会在这里分叉（文件适配器一条路径、sqlite 一张表）。
     */
    const existing = await store.readRunOutcome(run.id).catch(() => null)
    if (existing !== null && typeof existing.toolCount === 'number') continue
    examined += 1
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
  return { backfilled, failed, remaining }
}
