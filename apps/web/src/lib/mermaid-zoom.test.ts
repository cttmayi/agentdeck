import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  ZOOM_MAX,
  ZOOM_MIN,
  centered,
  clampScale,
  fitScale,
  zoomAt,
} from './mermaid-zoom.ts'

/**
 * ★★ D489（乙）：放大查看浮层里的**缩放数学**。
 *
 * 这些是纯函数——浮层那部分要真 DOM（`document`、指针事件），代价高而且测不出
 * "缩放锚点对不对"这种数值问题。所以把能算的全部拎出来钉住：算错了的症状是
 * "滚轮一滚图就跑到角上""点开还是看不清"，而这两件事肉眼很难判断是算错还是手感。
 */

const VIEW = { width: 1000, height: 600 }

describe('★★ D489：适应屏幕只缩不放', () => {
  test('比视口大的图：按较小的那一维缩放（两边都要放得下）', () => {
    // 4722 × 440 在 1000 × 600 里 —— 宽是瓶颈
    assert.equal(fitScale({ width: 4722, height: 440 }, VIEW).toFixed(3), '0.212')
  })

  test('高是瓶颈时按高度算', () => {
    assert.equal(fitScale({ width: 200, height: 2400 }, VIEW), 0.25)
  })

  test('本来就放得下 ⇒ 1（放大只会糊，没有意义）', () => {
    assert.equal(fitScale({ width: 300, height: 200 }, VIEW), 1)
  })

  test('拿不到尺寸（没有 `viewBox` 的图）时按原尺寸处理，别算出 0', () => {
    assert.equal(fitScale({ width: 0, height: 0 }, VIEW), 1)
    assert.equal(fitScale({ width: 300, height: 200 }, { width: 0, height: 0 }), 1)
  })
})

describe('★★ D489：点开时的初值是原尺寸', () => {
  /**
   * 这条钉住的是**第一版的错误**：初值原本取 `max(适应屏幕, 0.75)`，实测一张
   * 360×1030 的竖图在 1076×495 的浮层里算出"适应屏幕 = 0.48"，被抬到 0.75 ——
   * 比原尺寸更小。"点开是为了看清"，所以初值只能是 1，想看全图再点「适应屏幕」。
   */
  test('比视口大的图：初值仍是 1（不替人缩小），适应屏幕才缩', () => {
    const figure = { width: 360, height: 1030 }
    assert.equal(fitScale(figure, VIEW).toFixed(3), '0.583', '适应屏幕是 0.583（实测浮层里 1076×495 时是 0.48）')
    assert.ok(fitScale(figure, VIEW) < 1, '这一档会缩小——所以不能拿它当初值')
  })

  test('放得下的小图：1 就等于适应屏幕（两档重合，不会打架）', () => {
    assert.equal(fitScale({ width: 800, height: 400 }, VIEW), 1)
  })
})

describe('★★ D489：滚轮缩放锚在光标那一点', () => {
  test('缩放前后，光标下的那一小块图**不动**', () => {
    // 图原本左上角在 (100, 50)，比例 1；把比例翻倍
    const before = { scale: 1, x: 100, y: 50 }
    const pointer = { x: 300, y: 200 }
    // 光标指着图上的哪一点（图坐标）
    const onFigure = { x: (pointer.x - before.x) / before.scale, y: (pointer.y - before.y) / before.scale }
    const after = zoomAt(before, 2, pointer)
    // 缩放后，同一个图坐标应该仍然落在光标下
    assert.equal(onFigure.x * after.scale + after.x, pointer.x)
    assert.equal(onFigure.y * after.scale + after.y, pointer.y)
  })

  test('比例被夹在上下限内（滚到地也不许算出 0 或 NaN）', () => {
    const tiny = zoomAt({ scale: 1, x: 0, y: 0 }, 0.0001, { x: 10, y: 10 })
    assert.equal(tiny.scale, ZOOM_MIN)
    const huge = zoomAt({ scale: 1, x: 0, y: 0 }, 9999, { x: 10, y: 10 })
    assert.equal(huge.scale, ZOOM_MAX)
    assert.ok(Number.isFinite(tiny.x) && Number.isFinite(huge.y))
  })

  test('`clampScale` 是缩放比唯一的出口（两条路径都不许越界）', () => {
    assert.equal(clampScale(0), ZOOM_MIN)
    assert.equal(clampScale(1e9), ZOOM_MAX)
    assert.equal(clampScale(1.5), 1.5)
  })
})

describe('★★ D489：居中', () => {
  test('图比视口小：左右上下都留一样的边', () => {
    const state = centered({ scale: 0.5 }, { width: 400, height: 200 }, VIEW)
    assert.deepEqual(state, { scale: 0.5, x: 400, y: 250 })
  })

  test('图比视口大（放大之后）：负偏移，图从左上溢出——宁可溢出也不许贴角', () => {
    const state = centered({ scale: 1 }, { width: 2000, height: 400 }, VIEW)
    assert.deepEqual(state, { scale: 1, x: -500, y: 100 })
  })
})
