import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  CHAT_TURN_WINDOW_GAP,
  CHAT_TURN_WINDOW_MIN_COUNT,
  chatTurnWindow,
} from './chat-window.ts'

describe('长聊天轮次窗口', () => {
  test('只挂载视口与上下缓冲内的轮次，按真实高度定位', () => {
    const heights = Array.from({ length: 200 }, (_, index) => (index < 100 ? 100 : 300))
    const state = chatTurnWindow({
      count: heights.length,
      scrollTop: 100 * (100 + CHAT_TURN_WINDOW_GAP) + 50,
      viewportHeight: 600,
      heightAt: (index) => heights[index],
      overscanPx: 300,
      minCount: 4,
    })

    const mounted = state.mounted.flatMap((value, index) => (value ? [index] : []))
    assert.ok(mounted.includes(100), '视口第一轮必须挂载')
    assert.ok(mounted.includes(101), '视口内下一轮也必须挂载')
    assert.ok(!state.mounted[0], '很早的历史轮次不应挂进 DOM')
    assert.ok(!state.mounted[199], '很远的尾部轮次不应挂进 DOM')
    assert.ok(state.mountedCount <= 8)
  })

  test('滚到中间和尾部时窗口跟着移动，且至少保留最小轮数', () => {
    const middle = chatTurnWindow({
      count: 200,
      scrollTop: 100 * 200,
      viewportHeight: 400,
      heightAt: () => 200,
      overscanPx: 0,
      minCount: CHAT_TURN_WINDOW_MIN_COUNT,
    })
    assert.equal(middle.mounted[0], false)
    assert.ok(middle.mounted[99] || middle.mounted[100])
    assert.equal(middle.mountedCount, CHAT_TURN_WINDOW_MIN_COUNT)

    const tail = chatTurnWindow({
      count: 200,
      scrollTop: 199 * 216,
      viewportHeight: 400,
      heightAt: () => 200,
      overscanPx: 0,
      minCount: 4,
    })
    assert.equal(tail.mounted.at(-1), true)
    assert.equal(tail.mounted[0], false)
  })

  test('运行中的旧轮次即使离开视口也保持挂载', () => {
    const state = chatTurnWindow({
      count: 80,
      scrollTop: 60 * 220,
      viewportHeight: 500,
      heightAt: () => 200,
      pinnedAt: (index) => index === 5,
      overscanPx: 0,
      minCount: 3,
    })

    assert.equal(state.mounted[5], true)
    assert.ok(state.mountedCount > 3)
  })

  test('空对话与隐藏容器的非法数值都得到稳定结果', () => {
    assert.deepEqual(
      chatTurnWindow({
        count: 0,
        scrollTop: 0,
        viewportHeight: 0,
        heightAt: () => undefined,
      }),
      { mounted: [], heights: [], mountedCount: 0 },
    )
    const hidden = chatTurnWindow({
      count: 30,
      scrollTop: Number.NaN,
      viewportHeight: Number.NaN,
      heightAt: () => Number.NaN,
      minCount: 4,
    })
    assert.equal(hidden.mountedCount, 4)
    assert.equal(hidden.heights.every((height) => height > 0), true)
  })

  test('多轮对话不再挂载全部 Markdown；窗口数量随视口而不是历史长度增长', () => {
    const count = 242
    const state = chatTurnWindow({
      count,
      scrollTop: count * 450,
      viewportHeight: 900,
      heightAt: () => 420,
    })
    assert.equal(state.mountedCount < 20, true)
    assert.equal(state.mounted.at(-1), true)
  })
})
