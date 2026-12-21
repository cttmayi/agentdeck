import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  CHAT_SCROLL_BOTTOM_GAP,
  ChatScrollPositions,
  chatScrollBottom,
  isChatScrollAtBottom,
  type ChatScrollMetrics,
} from './chat-scroll.ts'

const metrics = (
  scrollTop: number,
  scrollHeight = 2400,
  clientHeight = 600,
): ChatScrollMetrics => ({ scrollTop, scrollHeight, clientHeight })

describe('聊天滚动位置按对话独立', () => {
  test('首次进入某条对话落在底部', () => {
    const positions = new ChatScrollPositions()
    const restored = positions.restore('conv-a', metrics(0))
    assert.deepEqual(restored, {
      top: 1800,
      stickToBottom: true,
      known: false,
      pending: false,
    })
  })

  test('两个对话各自保存位置，切回时互不覆盖', () => {
    const positions = new ChatScrollPositions()
    positions.remember('conv-a', metrics(240), false)
    positions.remember('conv-b', metrics(1320), false)

    assert.deepEqual(positions.restore('conv-a', metrics(0)), {
      top: 240,
      stickToBottom: false,
      known: true,
      pending: false,
    })
    assert.deepEqual(positions.restore('conv-b', metrics(0)), {
      top: 1320,
      stickToBottom: false,
      known: true,
      pending: false,
    })
  })

  test('贴底的对话离开后来了新内容，回来仍跟到新的底部', () => {
    const positions = new ChatScrollPositions()
    positions.remember('conv-a', metrics(1800), true)

    assert.deepEqual(positions.restore('conv-a', metrics(0, 3000, 600)), {
      top: 2400,
      stickToBottom: true,
      known: true,
      pending: false,
    })
  })

  test('非贴底位置在内容变矮时钳到合法范围，且不擅自改为贴底', () => {
    const positions = new ChatScrollPositions()
    positions.remember('conv-a', metrics(1800), false)

    assert.deepEqual(positions.restore('conv-a', metrics(0, 1000, 600)), {
      top: 400,
      stickToBottom: false,
      known: true,
      pending: true,
    })
  })

  test('内容还没渲染到保存高度时等待布局，不把临时钳位当成恢复成功', () => {
    const positions = new ChatScrollPositions()
    positions.remember('conv-a', metrics(1800), false)

    const early = positions.restore('conv-a', metrics(0, 600, 600))
    assert.deepEqual(early, {
      top: 0,
      stickToBottom: false,
      known: true,
      pending: true,
    })

    const ready = positions.restore('conv-a', metrics(0, 3000, 600))
    assert.deepEqual(ready, {
      top: 1800,
      stickToBottom: false,
      known: true,
      pending: false,
    })
  })

  test('隐藏容器量到的 0 尺寸不会覆盖已经保存的位置', () => {
    const positions = new ChatScrollPositions()
    positions.remember('conv-a', metrics(520), false)
    positions.remember('conv-a', metrics(0, 0, 0), true)

    assert.deepEqual(positions.state('conv-a'), { top: 520, stickToBottom: false })
  })

  test('到底判据统一使用同一个阈值', () => {
    const bottom = chatScrollBottom(metrics(0))
    assert.equal(isChatScrollAtBottom(metrics(bottom - CHAT_SCROLL_BOTTOM_GAP)), true)
    assert.equal(isChatScrollAtBottom(metrics(bottom - CHAT_SCROLL_BOTTOM_GAP - 1)), false)
  })

  test('删除对话时可以一起清掉它的滚动记录', () => {
    const positions = new ChatScrollPositions()
    positions.remember('conv-a', metrics(520), false)
    positions.forget('conv-a')

    assert.equal(positions.state('conv-a'), undefined)
  })
})
