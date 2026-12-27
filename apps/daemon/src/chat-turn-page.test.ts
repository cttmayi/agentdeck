import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  MAX_CHAT_TURN_PAGE_SIZE,
  parseChatTurnPageQuery,
  selectChatTurnPage,
} from './chat-turn-page.ts'

const turns = Array.from({ length: 70 }, (_, index) => ({ seq: index + 1 }))

describe('对话轮次分页', () => {
  test('不带参数时保持旧接口行为，返回全部轮次', () => {
    assert.deepEqual(selectChatTurnPage(turns, { limit: null, beforeSeq: null }), {
      turns,
      hasEarlier: false,
      totalTurns: 70,
      earlierBeforeSeq: null,
    })
  })

  test('limit 取最近 N 轮，并说明前面还有历史', () => {
    const page = selectChatTurnPage(turns, { limit: 30, beforeSeq: null })
    assert.deepEqual(page.turns.map((turn) => turn.seq), Array.from({ length: 30 }, (_, i) => i + 41))
    assert.equal(page.hasEarlier, true)
    assert.equal(page.totalTurns, 70)
    assert.equal(page.earlierBeforeSeq, 41)
  })

  test('最新一页始终带回最近一次 run 的结果，并保留正确的向前翻页游标', () => {
    const withRun = turns.map((turn, index) => ({
      ...turn,
      runId: index === 7 ? 'run-latest-output' : null,
    }))
    const page = selectChatTurnPage(withRun, { limit: 30, beforeSeq: null })
    assert.deepEqual(page.turns.map((turn) => turn.seq), [
      8,
      ...Array.from({ length: 30 }, (_, index) => index + 41),
    ])
    assert.equal(page.hasEarlier, true)
    assert.equal(page.earlierBeforeSeq, 41)

    const earlier = selectChatTurnPage(withRun, {
      limit: 30,
      beforeSeq: page.earlierBeforeSeq!,
    })
    assert.deepEqual(
      earlier.turns.map((turn) => turn.seq),
      Array.from({ length: 30 }, (_, index) => index + 11),
    )
    assert.equal(earlier.earlierBeforeSeq, 11)
  })

  test('beforeSeq 严格向前翻页，游标本身不重复返回', () => {
    const first = selectChatTurnPage(turns, { limit: 30, beforeSeq: null })
    const second = selectChatTurnPage(turns, { limit: 30, beforeSeq: first.turns[0]!.seq })
    assert.deepEqual(second.turns.map((turn) => turn.seq), Array.from({ length: 30 }, (_, i) => i + 11))
    assert.equal(second.hasEarlier, true)

    const last = selectChatTurnPage(turns, { limit: 30, beforeSeq: second.turns[0]!.seq })
    assert.deepEqual(last.turns.map((turn) => turn.seq), Array.from({ length: 10 }, (_, i) => i + 1))
    assert.equal(last.hasEarlier, false)
  })

  test('游标位于最早一轮时返回空页且没有更早轮次', () => {
    assert.deepEqual(selectChatTurnPage(turns, { limit: 30, beforeSeq: 1 }), {
      turns: [],
      hasEarlier: false,
      totalTurns: 70,
      earlierBeforeSeq: null,
    })
  })
})

describe('对话轮次分页参数', () => {
  test('缺省参数保持全量读取', () => {
    assert.deepEqual(parseChatTurnPageQuery(new URLSearchParams()), {
      ok: true,
      value: { limit: null, beforeSeq: null },
    })
  })

  test('合法正整数被解析', () => {
    assert.deepEqual(parseChatTurnPageQuery(new URLSearchParams('limit=30&beforeSeq=71')), {
      ok: true,
      value: { limit: 30, beforeSeq: 71 },
    })
  })

  test('小数、零、负数和过大 limit 都被拒绝', () => {
    for (const raw of ['1.5', '0', '-1', 'abc', String(MAX_CHAT_TURN_PAGE_SIZE + 1)]) {
      assert.equal(parseChatTurnPageQuery(new URLSearchParams({ limit: raw })).ok, false)
    }
    for (const raw of ['0', '-1', '1.5']) {
      assert.equal(parseChatTurnPageQuery(new URLSearchParams({ beforeSeq: raw })).ok, false)
    }
  })
})
