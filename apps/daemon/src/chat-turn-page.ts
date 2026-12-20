export const MAX_CHAT_TURN_PAGE_SIZE = 200

export interface ChatTurnPageQuery {
  limit: number | null
  beforeSeq: number | null
}

export type ChatTurnPageQueryResult =
  | { ok: true; value: ChatTurnPageQuery }
  | { ok: false; error: string }

export interface ChatTurnPage<T> {
  turns: T[]
  hasEarlier: boolean
  totalTurns: number
}

function parsePositiveInteger(raw: string | null): number | null | 'invalid' {
  if (raw === null) return null
  if (!/^[1-9]\d*$/.test(raw)) return 'invalid'
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : 'invalid'
}

export function parseChatTurnPageQuery(search: URLSearchParams): ChatTurnPageQueryResult {
  const limit = parsePositiveInteger(search.get('limit'))
  if (limit === 'invalid') {
    return { ok: false, error: `limit 必须是 1 到 ${MAX_CHAT_TURN_PAGE_SIZE} 的整数` }
  }
  if (limit !== null && limit > MAX_CHAT_TURN_PAGE_SIZE) {
    return { ok: false, error: `limit 必须是 1 到 ${MAX_CHAT_TURN_PAGE_SIZE} 的整数` }
  }

  const beforeSeq = parsePositiveInteger(search.get('beforeSeq'))
  if (beforeSeq === 'invalid') {
    return { ok: false, error: 'beforeSeq 必须是正整数' }
  }

  return { ok: true, value: { limit, beforeSeq } }
}

export function selectChatTurnPage<T extends { seq: number }>(
  turns: readonly T[],
  query: ChatTurnPageQuery,
): ChatTurnPage<T> {
  const candidates =
    query.beforeSeq === null ? turns : turns.filter((turn) => turn.seq < query.beforeSeq!)
  const start = query.limit === null ? 0 : Math.max(0, candidates.length - query.limit)
  return {
    turns: candidates.slice(start),
    hasEarlier: start > 0,
    totalTurns: turns.length,
  }
}
