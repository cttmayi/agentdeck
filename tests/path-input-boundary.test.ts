import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import pathInputBoundary from '../tools/lint/rules/path-input-boundary.mjs'

const linter = new Linter()

function lint(code: string, filename = 'apps/daemon/src/fixture.ts') {
  return linter.verify(
    code,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser, sourceType: 'module' },
        plugins: {
          agentdeck: {
            rules: { 'path-input-boundary': pathInputBoundary },
          },
        },
        rules: { 'agentdeck/path-input-boundary': 'error' },
      },
    ],
    { filename },
  )
}

describe('外部路径输入 lint 护栏', () => {
  test('D545 的 /api/workdirs/usage 旧写法会红，并指向 path-input.ts 的替代入口', () => {
    const messages = lint(`
      import { resolve } from 'node:path'
      const raw = (new URL(request.url).searchParams.get('path') ?? '').trim()
      const target = resolve(raw)
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/path-input-boundary')
    assert.equal(messages[0]?.messageId, 'rawPathOperation')
    assert.match(messages[0]?.message ?? '', /apps\/daemon\/src\/path-input\.ts/)
    assert.match(messages[0]?.message ?? '', /resolvePathInput/)
  })

  test('D482/D484 的入口旧写法会把请求路径直接交给 isAbsolute', () => {
    const messages = lint(`
      import { isAbsolute } from 'node:path'
      const asked = input.path.trim()
      if (!isAbsolute(asked)) return
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.messageId, 'rawPathOperation')
    assert.match(messages[0]?.message ?? '', /isAbsolutePathInput/)
  })

  test('请求字段直接进入 resolve 也会红', () => {
    const messages = lint(`
      import { resolve } from 'node:path'
      const target = resolve(input.path)
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.messageId, 'rawPathOperation')
  })

  test('默认导入 path 不能绕过统一入口', () => {
    const messages = lint(`
      import path from 'node:path'
      const raw = (new URL(request.url).searchParams.get('path') ?? '').trim()
      const target = path.resolve(raw)
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/path-input-boundary')
    assert.equal(messages[0]?.messageId, 'rawPathOperation')
    assert.match(messages[0]?.message ?? '', /path-input\.ts/)
  })

  test('命名空间导入 node:path 不能绕过统一入口', () => {
    const messages = lint(`
      import * as nodePath from 'node:path'
      if (!nodePath.isAbsolute(input.path.trim())) return
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.messageId, 'rawPathOperation')
    assert.match(messages[0]?.message ?? '', /isAbsolutePathInput/)
  })

  test('D506 的 ~ 展开不能在其他入口复制', () => {
    const messages = lint(`
      export function expand(input: string, home: string) {
        if (input === '~') return home
        if (input.startsWith('~/') || input.startsWith('~\\\\')) return home + input.slice(2)
        return input
      }
    `)

    assert.deepEqual(
      messages.map((message) => message.messageId),
      ['duplicateHomeExpansion', 'duplicateHomeExpansion', 'duplicateHomeExpansion'],
    )
  })

  test('Windows 盘符前缀归一只能留在 path-input.ts', () => {
    const messages = lint(`
      export function fix(input: string) {
        return input.replace(/^[\\\\/]+(?=[A-Za-z]:[\\\\/])/, '')
      }
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.messageId, 'duplicateWindowsPrefix')
  })

  test('统一入口与内部 containment 计算都允许', () => {
    const messages = lint(`
      import { isAbsolute, relative, resolve } from 'node:path'
      import {
        isAbsolutePathInput,
        normalizeUserPathInput,
        resolvePathInput,
      } from './path-input.ts'

      export function open(input: { path: string }, raw: string, base: string, rel: string) {
        const prepared = normalizeUserPathInput(input.path.trim())
        if (!isAbsolutePathInput(prepared)) return null
        const target = resolvePathInput(raw)
        const internal = resolve(base, rel)
        const inside = relative(resolve(base), internal)
        return isAbsolute(inside) ? target : prepared
      }
    `)

    assert.deepEqual(messages, [])
  })

  test('默认导入与命名空间导入只拦外部输入，内部 resolve 继续允许', () => {
    const messages = lint(`
      import path from 'node:path'
      import * as nodePath from 'node:path'

      export function joinInternal(base: string, rel: string) {
        return [path.resolve(base, rel), nodePath.resolve(base, rel)]
      }
    `)

    assert.deepEqual(messages, [])
  })

  test('path-input.ts 本身与 daemon 外的文件不受规则阻挡', () => {
    const home = lint(
      `export const fn = (input: string) => input.startsWith('~/')`,
      'apps/daemon/src/path-input.ts',
    )
    const web = lint(
      `const raw = input.trim(); resolve(raw)`,
      'apps/web/src/example.ts',
    )

    assert.deepEqual(home, [])
    assert.deepEqual(web, [])
  })
})
