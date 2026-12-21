import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { describe, test } from 'node:test'
import {
  expandHomePathInput,
  isAbsolutePathInput,
  normalizePathInput,
  normalizeUserPathInput,
  resolvePathInput,
} from './path-input.ts'

describe('Windows 路径输入归一', () => {
  test('盘符前多出的分隔符会被去掉', () => {
    assert.equal(normalizePathInput('/C:/work/a.md', 'win32'), 'C:/work/a.md')
    assert.equal(normalizePathInput('\\C:\\work\\a.md', 'win32'), 'C:\\work\\a.md')
    assert.equal(normalizePathInput('//D:/work/a.md', 'win32'), 'D:/work/a.md')
  })

  test('归一后 win32.resolve 不会把盘符重复拼进路径', () => {
    const normalized = normalizePathInput('/C:/work/a.md', 'win32')
    assert.equal(win32.resolve('D:\\repo', normalized), 'C:\\work\\a.md')
  })

  test('正常盘符、UNC 与相对路径不变', () => {
    assert.equal(normalizePathInput('C:\\work\\a.md', 'win32'), 'C:\\work\\a.md')
    assert.equal(normalizePathInput('C:/work/a.md', 'win32'), 'C:/work/a.md')
    assert.equal(normalizePathInput('\\\\server\\share\\a.md', 'win32'), '\\\\server\\share\\a.md')
    assert.equal(normalizePathInput('docs/a.md', 'win32'), 'docs/a.md')
  })

  test('POSIX 保留 /C:/…（它可能是合法目录名）', () => {
    assert.equal(normalizePathInput('/C:/work/a.md', 'darwin'), '/C:/work/a.md')
    assert.equal(normalizePathInput('/C:/work/a.md', 'linux'), '/C:/work/a.md')
  })
})

describe('外部路径输入的单一入口', () => {
  test('盘符绝对路径在注入的 Windows 平台上可判、可拼，不依赖本机平台', () => {
    assert.equal(isAbsolutePathInput('/C:/work/a.md', 'win32'), true)
    assert.equal(isAbsolutePathInput('\\C:\\work\\a.md', 'win32'), true)
    assert.equal(isAbsolutePathInput('docs/a.md', 'win32'), false)
    assert.equal(
      resolvePathInput('/C:/work/a.md', { base: 'D:\\repo', platform: 'win32' }),
      'C:\\work\\a.md',
    )
  })

  test('~ 展开与盘符归一只解释一次，适用于目录浏览、触发器和文件读取', () => {
    assert.equal(
      expandHomePathInput('~', { homeDir: 'C:\\Users\\me', platform: 'win32' }),
      'C:\\Users\\me',
    )
    assert.equal(
      normalizeUserPathInput('~/notes', { homeDir: 'C:\\Users\\me', platform: 'win32' }),
      'C:\\Users\\me\\notes',
    )
    assert.equal(
      normalizeUserPathInput('/C:/work/a.md', { homeDir: '/home/me', platform: 'win32' }),
      'C:/work/a.md',
    )
    assert.equal(
      resolvePathInput('docs/a.md', { base: 'C:\\repo', platform: 'win32' }),
      'C:\\repo\\docs\\a.md',
    )
  })

  test('POSIX 上的相对路径仍按注入的 base 解析，~ 只指向注入的家目录', () => {
    assert.equal(
      normalizeUserPathInput('~/notes', { homeDir: '/Users/me', platform: 'darwin' }),
      '/Users/me/notes',
    )
    assert.equal(
      resolvePathInput('docs/a.md', { base: '/repo', platform: 'darwin' }),
      '/repo/docs/a.md',
    )
    assert.equal(resolvePathInput('~/a.md', { homeDir: '/Users/me', platform: 'darwin' }), '/Users/me/a.md')
  })
})
