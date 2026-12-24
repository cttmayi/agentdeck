import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  DEFAULT_FILE_OPEN_POLICY,
  FileOpenPolicy,
  FILE_VIEWER_FULL_TEXT_MAX_BYTES,
  StoredFileOpenPolicy,
  classifyFileOpen,
  defaultFileOpenPolicy,
  isProbablyUtf8Text,
  normalizeFileOpenPolicy,
  planFileOpen,
} from './file-open-policy.ts'

const text = new TextEncoder().encode('plain text\n')
const nul = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])
const invalidUtf8 = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])

describe('文件打开策略：分类', () => {
  test('无后缀与未知后缀的文本不是二进制', () => {
    assert.equal(classifyFileOpen({ path: 'LICENSE', contentType: 'text/plain', head: text }), 'text')
    assert.equal(classifyFileOpen({ path: 'notes.qqq', contentType: 'text/plain', head: text }), 'text')
    assert.equal(classifyFileOpen({ path: 'README.md', contentType: 'text/plain', head: text }), 'document')
  })

  test('★ 文本声明也不能掩盖非 UTF-8 二进制：NUL 或非法序列都按二进制', () => {
    assert.equal(isProbablyUtf8Text(text), true)
    assert.equal(isProbablyUtf8Text(nul), false)
    assert.equal(isProbablyUtf8Text(invalidUtf8), false)
    assert.equal(
      classifyFileOpen({ path: 'notes.txt', contentType: 'text/plain', head: invalidUtf8 }),
      'binary',
    )
    assert.equal(
      classifyFileOpen({ path: 'large.log', contentType: 'text/plain', head: invalidUtf8 }),
      'binary',
    )
  })

  test('二进制、办公文档、可执行文件先于文本兜底', () => {
    assert.equal(classifyFileOpen({ path: 'blob.bin', contentType: 'application/octet-stream', head: nul }), 'binary')
    assert.equal(classifyFileOpen({ path: 'report.pptx', contentType: 'application/octet-stream' }), 'office')
    assert.equal(classifyFileOpen({ path: 'run.command', contentType: 'text/plain', head: text }), 'executable')
    assert.equal(classifyFileOpen({ path: 'payload', contentType: 'text/plain', executableMode: true }), 'executable')
    assert.equal(classifyFileOpen({ path: 'scripts/run.sh', contentType: 'text/plain', head: text, executableMode: true }), 'text')
    assert.equal(classifyFileOpen({ path: 'scripts/run.bash', contentType: 'text/x-shellscript', head: text }), 'text')
    assert.equal(classifyFileOpen({ path: 'tools/run.py', contentType: 'text/plain', head: text, executableMode: true }), 'text')
    assert.equal(classifyFileOpen({ path: 'scripts/run.sh', contentType: 'text/plain', head: nul }), 'binary')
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

  test('文本超过 8 MB 进入只读按行模式；总上限与回退设置仍然生效', () => {
    const policy = defaultFileOpenPolicy()
    const atBoundary = planFileOpen('text', FILE_VIEWER_FULL_TEXT_MAX_BYTES, policy)
    assert.equal(atBoundary.action, 'viewer')
    assert.equal(atBoundary.viewerMode, 'full')

    const readonly = planFileOpen('text', FILE_VIEWER_FULL_TEXT_MAX_BYTES + 1, policy)
    assert.deepEqual(
      { action: readonly.action, viewerMode: readonly.viewerMode, reason: readonly.reason },
      { action: 'viewer', viewerMode: 'readonly-lines', reason: 'viewer' },
    )

    policy.text.largeFileMode = 'default-app'
    const external = planFileOpen('text', FILE_VIEWER_FULL_TEXT_MAX_BYTES + 1, policy)
    assert.deepEqual(
      { action: external.action, reason: external.reason, viewerMode: external.viewerMode },
      { action: 'default-app', reason: 'large-file', viewerMode: null },
    )

    policy.text.maxBytes = FILE_VIEWER_FULL_TEXT_MAX_BYTES
    policy.text.largeFileMode = 'viewer-readonly'
    const tooLarge = planFileOpen('text', FILE_VIEWER_FULL_TEXT_MAX_BYTES + 1, policy)
    assert.equal(tooLarge.action, 'default-app')
    assert.equal(tooLarge.reason, 'too-large')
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

  test('脚本源码可进 FileViewer，但带执行位或 Shell 脚本仍不交给默认应用', () => {
    const policy = defaultFileOpenPolicy()
    const shell = planFileOpen('text', 100, policy, {
      path: 'scripts/run.sh',
      executableMode: false,
    })
    assert.deepEqual(
      { action: shell.action, canOpenDefault: shell.canOpenDefault },
      { action: 'viewer', canOpenDefault: false },
    )

    const executablePython = planFileOpen('text', 100, policy, {
      path: 'tools/run.py',
      executableMode: true,
    })
    assert.deepEqual(
      { action: executablePython.action, canOpenDefault: executablePython.canOpenDefault },
      { action: 'viewer', canOpenDefault: false },
    )

    const plainPython = planFileOpen('text', 100, policy, {
      path: 'tools/run.py',
      executableMode: false,
    })
    assert.equal(plainPython.canOpenDefault, true, '普通 .py 保持原来的默认应用能力')

    policy.text.useViewer = false
    assert.equal(
      planFileOpen('text', 100, policy, { path: 'scripts/run.sh' }).action,
      'reveal',
      '关闭 FileViewer 后，受保护脚本也只能定位，不能回退默认应用',
    )

    const largePolicy = defaultFileOpenPolicy()
    largePolicy.text.largeFileMode = 'default-app'
    assert.equal(
      planFileOpen('text', FILE_VIEWER_FULL_TEXT_MAX_BYTES + 1, largePolicy, {
        path: 'scripts/run.sh',
      }).action,
      'reveal',
      '大文件回退也不能把脚本交给默认应用',
    )
  })

  test('纯策略默认不可写；写权限必须由 daemon 按入口与真实路径另行授予', () => {
    const policy = defaultFileOpenPolicy()
    for (const category of ['text', 'document', 'imagePdf', 'media', 'binary', 'office'] as const) {
      assert.equal(planFileOpen(category, 10, policy).canWrite, false, category)
    }
  })
})

test('旧数据和局部损坏数据补齐默认策略，且不共享可变默认对象', () => {
  assert.deepEqual(normalizeFileOpenPolicy(undefined), DEFAULT_FILE_OPEN_POLICY)
  const partial = normalizeFileOpenPolicy({ text: { useViewer: false, maxBytes: 1024 }, binary: { maxBytes: -1 } })
  assert.deepEqual(partial.text, {
    useViewer: false,
    maxBytes: 1024,
    largeFileMode: 'viewer-readonly',
  })
  assert.deepEqual(partial.binary, DEFAULT_FILE_OPEN_POLICY.binary)
  assert.deepEqual(
    normalizeFileOpenPolicy({ text: { largeFileMode: 'default-app' } }).text.largeFileMode,
    'default-app',
  )
  const first = defaultFileOpenPolicy()
  first.text.maxBytes = 1
  assert.notEqual(DEFAULT_FILE_OPEN_POLICY.text.maxBytes, 1)
})

test('旧持久化策略允许缺少 largeFileMode，写入策略仍要求完整字段', () => {
  const legacy = {
    text: { useViewer: true, maxBytes: 1024 },
    document: { useViewer: true, maxBytes: 1024 },
    imagePdf: { useViewer: true, maxBytes: 1024 },
    media: { useViewer: true, maxBytes: 1024 },
    binary: { useViewer: true, maxBytes: 1024 },
  }
  assert.equal(StoredFileOpenPolicy.safeParse(legacy).success, true)
  assert.equal(FileOpenPolicy.safeParse(legacy).success, false)
  assert.equal(
    normalizeFileOpenPolicy(StoredFileOpenPolicy.parse(legacy)).text.largeFileMode,
    'viewer-readonly',
  )
})
