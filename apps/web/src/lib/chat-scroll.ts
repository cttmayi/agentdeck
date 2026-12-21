export const CHAT_SCROLL_BOTTOM_GAP = 8

export interface ChatScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface ChatScrollState {
  top: number
  stickToBottom: boolean
}

export interface ChatScrollRestore extends ChatScrollState {
  known: boolean
  pending: boolean
}

export function chatScrollBottom(metrics: ChatScrollMetrics): number {
  const height = Number.isFinite(metrics.scrollHeight) ? Math.max(0, metrics.scrollHeight) : 0
  const viewport = Number.isFinite(metrics.clientHeight) ? Math.max(0, metrics.clientHeight) : 0
  return Math.max(0, height - viewport)
}

export function isChatScrollAtBottom(metrics: ChatScrollMetrics): boolean {
  return chatScrollBottom(metrics) - metrics.scrollTop <= CHAT_SCROLL_BOTTOM_GAP
}

function hasScrollViewport(metrics: ChatScrollMetrics): boolean {
  return (
    Number.isFinite(metrics.scrollTop) &&
    Number.isFinite(metrics.scrollHeight) &&
    Number.isFinite(metrics.clientHeight) &&
    metrics.clientHeight > 0
  )
}

export class ChatScrollPositions {
  private readonly byConversation = new Map<string, ChatScrollState>()

  remember(id: string, metrics: ChatScrollMetrics, stickToBottom: boolean): void {
    if (id === '' || !hasScrollViewport(metrics)) return
    this.byConversation.set(id, {
      top: Math.max(0, metrics.scrollTop),
      stickToBottom,
    })
  }

  restore(id: string, metrics: ChatScrollMetrics): ChatScrollRestore {
    const saved = this.byConversation.get(id)
    const bottom = chatScrollBottom(metrics)
    if (saved === undefined) {
      return { top: bottom, stickToBottom: true, known: false, pending: false }
    }
    if (saved.stickToBottom) {
      return { top: bottom, stickToBottom: true, known: true, pending: false }
    }
    const requestedTop = Math.max(0, saved.top)
    return {
      top: Math.min(requestedTop, bottom),
      stickToBottom: false,
      known: true,
      pending: requestedTop > bottom + 1,
    }
  }

  state(id: string): ChatScrollState | undefined {
    const saved = this.byConversation.get(id)
    return saved === undefined ? undefined : { ...saved }
  }

  forget(id: string): void {
    this.byConversation.delete(id)
  }
}
