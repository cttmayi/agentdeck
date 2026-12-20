import type { Store } from '@agentdeck/domain'
import type { RunId } from '@agentdeck/protocol'
import { lastTextOf, toolCountOf } from './run-text.ts'

export interface ChatTurnSummary {
  output: string | null
  toolCount: number
}

/** 对话回看所需的 run 摘要；完整结果优先，老记录缺字段时才读取消息流。 */
export async function readChatTurnSummary(
  store: Pick<Store, 'readRunOutcome' | 'listRunMessages'>,
  runId: RunId,
): Promise<ChatTurnSummary> {
  const outcome = await store.readRunOutcome(runId)
  const settledToolCount = typeof outcome?.toolCount === 'number' ? outcome.toolCount : null
  if (outcome !== null && settledToolCount !== null) {
    return { output: outcome.finalText, toolCount: settledToolCount }
  }

  const messages = await store.listRunMessages(runId)
  return {
    output: outcome === null ? lastTextOf(messages) : outcome.finalText,
    toolCount: settledToolCount ?? toolCountOf(messages),
  }
}
