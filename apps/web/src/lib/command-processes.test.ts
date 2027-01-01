import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { commandProcessLogTarget, commandProcessPreview } from './command-processes.ts'

describe('聊天命令输出', () => {
  test('小窗预览只保留最后几行', () => {
    const preview = commandProcessPreview(
      {
        preview: 'one\ntwo\nthree\nfour',
        stdout: '',
        stderr: '',
      },
      2,
    )
    assert.equal(preview, 'three\nfour')
  })

  test('旧响应没有 preview 时回落到 stdout 与 stderr 尾部', () => {
    const preview = commandProcessPreview({
      preview: '',
      stdout: 'first\nsecond\n',
      stderr: 'third\n',
    })
    assert.equal(preview, 'first\nsecond\nthird')
  })

  test('完整日志始终映射到进程自己的只读文件', () => {
    const target = commandProcessLogTarget('abc 123')
    assert.equal(target.base, `/api/command-processes/${encodeURIComponent('abc 123')}/log`)
    assert.equal(target.entry.path, 'output.log')
    assert.equal(target.entry.kind, 'file')
  })
})
