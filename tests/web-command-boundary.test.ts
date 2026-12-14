import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
// 规则本身是 ESLint 直接加载的纯 JS；这里只需要它的运行时 RuleModule 形状。
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import webCommandBoundary from '../tools/lint/rules/web-command-boundary.mjs'

const linter = new Linter()

function lint(code: string, filename = 'apps/web/src/views/Fixture.svelte') {
  return linter.verify(
    code,
    [
      {
        files: ['**/*.svelte', '**/*.ts'],
        languageOptions: { parser: tsParser, sourceType: 'module' },
        plugins: {
          agentdeck: {
            rules: { 'web-command-boundary': webCommandBoundary },
          },
        },
        rules: { 'agentdeck/web-command-boundary': 'error' },
      },
    ],
    { filename },
  )
}

describe('web command boundary lint', () => {
  test('the old page-level api import is rejected and names the replacement', () => {
    const messages = lint(`
      import { api } from '../lib/api.ts'
      await api('/api/voice/sessions', { method: 'POST' })
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/web-command-boundary')
    assert.match(messages[0]?.message ?? '', /readApi.*lib\/<领域>\.ts/)
  })

  test('fetch and EventSource cannot reappear inside a page', () => {
    const messages = lint(`
      const response = await fetch('/api/voice/sessions')
      const stream = new EventSource('/api/runs/r1/events')
    `)

    assert.deepEqual(messages.map((message) => message.messageId), [
      'directFetch',
      'directNetwork',
    ])
  })

  test('readApi and type-only api imports remain valid in pages', () => {
    const messages = lint(`
      import { ApiError, readApi, type Agent } from '../lib/api.ts'
      await readApi<Agent[]>('/api/agents')
      const error: ApiError | null = null
    `)

    assert.deepEqual(messages, [])
  })

  test('domain modules keep the implementation path for writes and raw reads', () => {
    const messages = lint(
      `
        import { api } from './api.ts'
        await fetch('/api/runs')
        await api('/api/agents/a1/memory', { method: 'POST' })
      `,
      'apps/web/src/lib/memory.ts',
    )

    assert.deepEqual(messages, [])
  })
})
