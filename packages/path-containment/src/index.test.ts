import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  isPathWithinDirectory,
  isStrictPathWithinDirectory,
  pathsOverlap,
  relativeInsideDirectory,
} from './index.ts'

describe('目录边界判断（平台注入）', () => {
  test('POSIX：相等、子目录、前缀相似目录、父目录与 `..name` 目录', () => {
    assert.equal(relativeInsideDirectory('/work', '/work', 'linux'), '')
    assert.equal(relativeInsideDirectory('/work', '/work/project/file.txt', 'linux'), 'project/file.txt')
    assert.equal(isPathWithinDirectory('/work', '/workspace', 'linux'), false)
    assert.equal(isPathWithinDirectory('/work', '/work/../outside', 'linux'), false)
    assert.equal(isPathWithinDirectory('/work', '/work/..cache/item', 'linux'), true)
  })

  test('Windows：盘符、反斜杠、大小写与不同盘符都按 win32 语义判断', () => {
    assert.equal(relativeInsideDirectory('C:\\work', 'c:\\work\\project\\file.txt', 'win32'), 'project\\file.txt')
    assert.equal(isPathWithinDirectory('C:\\work', 'C:\\workspace', 'win32'), false)
    assert.equal(isPathWithinDirectory('C:\\work', 'C:\\work\\..\\outside', 'win32'), false)
    assert.equal(isPathWithinDirectory('C:\\work', 'D:\\work\\file.txt', 'win32'), false)
    assert.equal(isPathWithinDirectory('C:\\work', 'C:\\work\\..cache\\item', 'win32'), true)
  })

  test('严格子目录不接受目录自身；重叠判断包含两个方向', () => {
    assert.equal(isStrictPathWithinDirectory('/work', '/work', 'linux'), false)
    assert.equal(isStrictPathWithinDirectory('/work', '/work/a', 'linux'), true)
    assert.equal(pathsOverlap('/work/a', '/work', 'linux'), true)
    assert.equal(pathsOverlap('/work/a', '/work/b', 'linux'), false)
  })
})
