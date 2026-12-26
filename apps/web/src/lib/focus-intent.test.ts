import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { get } from 'svelte/store'
import { focusIntent, resetFocusIntent, setFocusIntent, takeFocusIntent } from './focus-intent.ts'

/**
 * **一次性意图：切到某一页并选中 / 展开那一条**（2026-11，D330）。
 *
 * 钉住的是那条最容易漏的纪律——**读一次就清**：三处从前各自写过一遍（编排页返回、
 * 智能体页选中、技能页展开），漏一句 `.set(null)` 就变成"持久设置"（下次手点进那一页
 * 还会被它抢走选中态），而且没有任何测试会替你发现。所以现在只有一处实现、一份判据。
 */

describe('一次性意图：读一次就清', () => {
  beforeEach(() => resetFocusIntent())

  test('★★ 第一次读到，第二次是 null（否则人下次手点进那一页会被它抢走选中态）', () => {
    setFocusIntent('agents', 'A1')
    assert.equal(takeFocusIntent('agents'), 'A1')
    assert.equal(takeFocusIntent('agents'), null)
    assert.equal(get(focusIntent), null)
  })

  test('没写过 ⇒ null（不能"凭空选中一条"）', () => {
    assert.equal(takeFocusIntent('skills'), null)
  })

  test('★ 另一页来读：拿不到 id，也**不清掉**（否则那一页还没挂载，它的定位就静默丢了）', () => {
    setFocusIntent('triggers', 'T1')
    assert.equal(takeFocusIntent('agents'), null)
    assert.equal(takeFocusIntent('skills'), null)
    // 还是那一份，目标页来了照样读得到
    assert.equal(takeFocusIntent('workflows'), null)
    assert.equal(takeFocusIntent('triggers'), 'T1')
  })

  test('安装页回来的远端目录意图也只消费一次', () => {
    setFocusIntent('install', 'remote')
    assert.equal(takeFocusIntent('install'), 'remote')
    assert.equal(takeFocusIntent('install'), null)
  })

  test('再写一次覆盖旧的（一格就是一份意图，人一次只从一处跳过来）', () => {
    setFocusIntent('agents', 'A1')
    setFocusIntent('skills', 'S1')
    assert.equal(takeFocusIntent('agents'), null)
    assert.equal(takeFocusIntent('skills'), 'S1')
  })
})
