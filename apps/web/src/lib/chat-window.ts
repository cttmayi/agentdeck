/**
 * 长对话只挂载视口附近的消息轮次，其余轮次用等高占位保留滚动范围。
 *
 * 这里刻意不按固定行高计算：一轮可能只有一句用户消息，也可能包含 Markdown、附件和
 * 很长的回复。界面把已经量到的真实高度写回来，未量到的轮次才使用保守估算值。这样
 * 242 轮对话不再创建 242 份完整的消息 DOM，同时“加载更早”和按对话恢复滚动位置仍
 * 能看见稳定的内容长度。
 */

export const CHAT_TURN_ESTIMATED_HEIGHT = 180
export const CHAT_TURN_WINDOW_OVERSCAN = 600
export const CHAT_TURN_WINDOW_MIN_COUNT = 8
export const CHAT_TURN_WINDOW_GAP = 16

export interface ChatTurnWindowInput {
  count: number
  scrollTop: number
  viewportHeight: number
  heightAt: (index: number) => number | undefined
  pinnedAt?: (index: number) => boolean
  overscanPx?: number
  minCount?: number
  estimatedHeight?: number
  gap?: number
  /** 高度缓存版本。值变化时让 Svelte 的遗留 `$:` 重新计算。 */
  revision?: number
}

export interface ChatTurnWindow {
  mounted: boolean[]
  heights: number[]
  mountedCount: number
}

function finiteNonNegative(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : fallback
}

function positive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback
  return value
}

export function chatTurnWindow(input: ChatTurnWindowInput): ChatTurnWindow {
  const count = Math.max(0, Math.trunc(input.count))
  if (count === 0) return { mounted: [], heights: [], mountedCount: 0 }

  const estimatedHeight = positive(input.estimatedHeight, CHAT_TURN_ESTIMATED_HEIGHT)
  const gap = finiteNonNegative(input.gap ?? CHAT_TURN_WINDOW_GAP, CHAT_TURN_WINDOW_GAP)
  const overscan = finiteNonNegative(
    input.overscanPx ?? CHAT_TURN_WINDOW_OVERSCAN,
    CHAT_TURN_WINDOW_OVERSCAN,
  )
  const minimum = Math.min(
    count,
    Math.max(1, Math.trunc(input.minCount ?? CHAT_TURN_WINDOW_MIN_COUNT)),
  )
  const scrollTop = finiteNonNegative(input.scrollTop, 0)
  const viewportHeight = finiteNonNegative(input.viewportHeight, 0)
  const heights = new Array<number>(count)

  for (let index = 0; index < count; index += 1) {
    const measured = input.heightAt(index)
    heights[index] = positive(measured, estimatedHeight)
  }

  const from = Math.max(0, scrollTop - overscan)
  const to = scrollTop + viewportHeight + overscan
  let start = count
  let end = -1
  let offset = 0

  for (let index = 0; index < count; index += 1) {
    const itemEnd = offset + heights[index]!
    if (itemEnd >= from && offset <= to) {
      if (end < 0) start = index
      end = index
    }
    offset = itemEnd + gap
  }

  if (end < 0) {
    const last = scrollTop > 0 ? count - 1 : 0
    start = last
    end = last
  }

  while (end - start + 1 < minimum) {
    if (end + 1 < count) end += 1
    else if (start > 0) start -= 1
    else break
  }

  const mounted = new Array<boolean>(count).fill(false)
  for (let index = start; index <= end; index += 1) mounted[index] = true
  if (input.pinnedAt !== undefined) {
    for (let index = 0; index < count; index += 1) {
      if (input.pinnedAt(index)) mounted[index] = true
    }
  }

  let mountedCount = 0
  for (const value of mounted) if (value) mountedCount += 1
  return { mounted, heights, mountedCount }
}
