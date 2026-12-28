import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Linter } from 'eslint'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import pathContainment from '../tools/lint/rules/path-containment.mjs'

const linter = new Linter()

function lint(code: string, filename = 'apps/daemon/src/example.ts') {
  return linter.verify(
    code,
    [
      {
        files: ['**/*.ts', '**/*.mjs'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
        plugins: { agentdeck: { rules: { 'path-containment': pathContainment } } },
        rules: { 'agentdeck/path-containment': 'error' },
      },
    ],
    { filename },
  )
}

describe('目录边界判断的跨平台护栏', () => {
  test('五处旧实现里的 relative(...).startsWith(...) 会红，并指向统一入口', () => {
    const messages = lint(`
      import { isAbsolute, relative, resolve } from 'node:path'
      export function inside(root, candidate) {
        const rel = relative(resolve(root), resolve(candidate))
        return rel === '' || (rel !== '..' && !rel.startsWith('..') && !isAbsolute(rel))
      }
    `)

    assert.ok(messages.length >= 2)
    assert.ok(messages.every((message) => message.ruleId === 'agentdeck/path-containment'))
    assert.match(messages[0]?.message ?? '', /isPathWithinDirectory/)
    assert.match(messages[0]?.message ?? '', /@agentdeck\/path-containment/)
  })

  test('直接对 relative(...) 调用 startsWith 也会红', () => {
    const messages = lint(`
      import * as path from 'node:path'
      export const inside = (root, candidate) =>
        !path.relative(root, candidate).startsWith('..')
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/path-containment')
  })

  test('默认导入 node:path 也不能绕过统一入口', () => {
    const messages = lint(`
      import path from 'node:path'
      export const inside = (root, candidate) =>
        !path.relative(root, candidate).startsWith('..')
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/path-containment')
  })

  test('统一入口、展示路径和测试断言不被误报', () => {
    const useShared = lint(`
      import { isPathWithinDirectory } from '@agentdeck/path-containment'
      export const inside = (root, candidate) => isPathWithinDirectory(root, candidate)
    `)
    const displayPath = lint(`
      import { relative } from 'node:path'
      export const label = (root, file) => relative(root, file).split('\\\\').join('/')
    `)
    const testAssertion = lint(
      `
        import { isAbsolute, relative } from 'node:path'
        const rel = relative(root, candidate)
        assert.ok(!rel.startsWith('..') && !isAbsolute(rel))
      `,
      'apps/daemon/src/example.test.ts',
    )

    assert.deepEqual(useShared, [])
    assert.deepEqual(displayPath, [])
    assert.deepEqual(testAssertion, [])
  })
})
