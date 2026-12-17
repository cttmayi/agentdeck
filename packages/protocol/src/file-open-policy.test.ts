import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  DEFAULT_FILE_OPEN_POLICY,
  classifyFileOpen,
  defaultFileOpenPolicy,
  normalizeFileOpenPolicy,
  planFileOpen,
} from './file-open-policy.ts'

const text = new TextEncoder().encode('plain text\n')
const nul = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])

describe('文件打开策略：分类', () => {
  test('无后缀与未知后缀的文本不是二进制', () => {
    assert.equal(classifyFileOpen({ path: 'LICENSE', contentType: 'text/plain', head: text }), 'text')
    assert.equal(classifyFileOpen({ path: 'notes.qqq', contentType: 'text/plain', head: text }), 'text')
    assert.equal(classifyFileOpen({ path: 'README.md', contentType: 'text/plain', head: text }), 'document')
  })

  test('二进制、办公文档、可执行文件先于文本兜底', () => {
    assert.equal(classifyFileOpen({ path: 'blob.bin', contentType: 'application/octet-stream', head: nul }), 'binary')
    assert.equal(classifyFileOpen({ path: 'report.pptx', contentType: 'application/octet-stream' }), 'office')
    assert.equal(classifyFileOpen({ path: 'run.command', contentType: 'text/plain', head: text }), 'executable')
    assert.equal(classifyFileOpen({ path: 'payload', contentType: 'text/plain', executableMode: true }), 'executable')
    assert.equal(
      classifyFileOpen({
        path: 'script-with-shebang',
        contentType: 'text/plain',
        head: new TextEncoder().encode('#!/bin/sh\n'),
        executableMode: false,
      }),
      'text',
    )
    assert.equal(classifyFileOpen({ path: 'fake.py', contentType: 'text/plain', head: nul }), 'binary')
  })
})

describe('文件打开策略：决定去向', () => {
  test('默认按大小进入 FileViewer；正好等于上限仍可进入', () => {
    const policy = defaultFileOpenPolicy()
    assert.equal(planFileOpen('text', policy.text.maxBytes, policy).action, 'viewer')
    assert.deepEqual(
      { action: planFileOpen('text', policy.text.maxBytes + 1, policy).action, reason: 'too-large' },
      { action: 'default-app', reason: 'too-large' },
    )
  })

  test('关闭 FileViewer：普通文件回退默认应用，二进制只定位', () => {
    const policy = defaultFileOpenPolicy()
    policy.document.useViewer = false
    policy.binary.useViewer = false
    assert.equal(planFileOpen('document', 10, policy).action, 'default-app')
    assert.equal(planFileOpen('binary', 10, policy).action, 'reveal')
  })

  test('办公文档固定默认应用；可执行文件永不交给默认应用', () => {
    const policy = defaultFileOpenPolicy()
    const office = planFileOpen('office', 1_000_000_000, policy)
    assert.equal(office.action, 'default-app')
    assert.equal(office.canOpenDefault, true)
    const exe = planFileOpen('executable', 1, policy)
    assert.equal(exe.action, 'reveal')
    assert.equal(exe.canOpenDefault, false)
    assert.equal(planFileOpen('binary', 1, policy).canOpenDefault, false)
  })
})

test('旧数据和局部损坏数据补齐默认策略，且不共享可变默认对象', () => {
  assert.deepEqual(normalizeFileOpenPolicy(undefined), DEFAULT_FILE_OPEN_POLICY)
  const partial = normalizeFileOpenPolicy({ text: { useViewer: false, maxBytes: 1024 }, binary: { maxBytes: -1 } })
  assert.deepEqual(partial.text, { useViewer: false, maxBytes: 1024 })
  assert.deepEqual(partial.binary, DEFAULT_FILE_OPEN_POLICY.binary)
  const first = defaultFileOpenPolicy()
  first.text.maxBytes = 1
  assert.notEqual(DEFAULT_FILE_OPEN_POLICY.text.maxBytes, 1)
})
