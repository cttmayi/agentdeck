import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { fileLineWindow, pageStartsForWindow } from './file-lines.ts'

describe('大文件按行视图的窗口计算', () => {
  test('窗口包含可视区与上下缓冲，并按页边界对齐', () => {
    assert.deepEqual(
      fileLineWindow({
        scrollTop: 5000,
        viewportHeight: 600,
        rowHeight: 20,
        totalLines: 10_000,
        pageSize: 200,
        overscan: 40,
      }),
      { start: 201, end: 400 },
    )
  })

  test('接近尾部与空文件都不会越界', () => {
    assert.deepEqual(
      fileLineWindow({
        scrollTop: 19_900,
        viewportHeight: 600,
        rowHeight: 20,
        totalLines: 1000,
        pageSize: 200,
        overscan: 80,
      }),
      { start: 801, end: 1000 },
    )
    assert.deepEqual(
      fileLineWindow({
        scrollTop: 0,
        viewportHeight: 600,
        rowHeight: 20,
        totalLines: 0,
        pageSize: 200,
        overscan: 40,
      }),
      { start: 1, end: 0 },
    )
  })

  test('页列表覆盖窗口且不重复', () => {
    assert.deepEqual(pageStartsForWindow(199, 401, 200), [1, 201, 401])
    assert.deepEqual(pageStartsForWindow(5, 4, 200), [])
  })
})
