/**
 * 短 id（D289）——判据很少，但每一条都对得上一个真实的用错方式。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SHORT_ID_LEN, shortId, shortIdLabel, shortIdsVisible } from './short-id.ts'

test('★ 取后 8 位（ULID 的随机部分），不是前 8 位（那是时间前缀，同一秒会撞）', () => {
  const id = '01M2BK765DFY6N007DBF6QWDP4'
  assert.equal(SHORT_ID_LEN, 8)
  assert.equal(shortId(id), id.slice(-8))
  assert.notEqual(shortId(id), id.slice(0, 8), '取前 8 位会和同一秒建的东西撞')
})

test('★★ 同一秒建的两个 id：前缀相同、短 id 不同（这正是取后 8 位的理由）', () => {
  const a = '01M2BK765DFY6N007DBF6QWDP4'
  const b = '01M2BK765DFY6N007DBF6QWDQ7'
  assert.equal(a.slice(0, 10), b.slice(0, 10), '前 10 位（时间前缀）一样')
  assert.notEqual(shortId(a), shortId(b), '后 8 位不一样 ⇒ 短 id 分得开')
})

test('★ 本来就短的 id 原样返回（别把夹具 / 手造数据截成看不懂的东西）', () => {
  assert.equal(shortId('abc'), 'abc')
  assert.equal(shortId('01234567'), '01234567')
  assert.equal(shortId(''), '')
})

test('★ 显示带 `#` 前缀（它是 id，不是地址）', () => {
  const id = '01M2BK765DFY6N007DBF6QWDP4'
  assert.equal(shortIdLabel(id), `#${id.slice(-8)}`)
})

test('★★ 短 id 默认不显示：只有 daemon 的 `--debug` 打开才显示（D349）', () => {
  // 三个"关"的写法都必须关：没设 / false / 老 daemon 不带这个键（undefined）
  assert.equal(shortIdsVisible(undefined), false, '老 daemon 不带这个键 ⇒ 按关处理')
  assert.equal(shortIdsVisible(false), false)
  assert.equal(shortIdsVisible(true), true)
})
