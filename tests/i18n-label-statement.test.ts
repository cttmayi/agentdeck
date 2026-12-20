import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import i18nLabelStatement from '../tools/lint/rules/i18n-label-statement.mjs'

const linter = new Linter()

function lint(source: string, filename = 'packages/i18n/src/web/Fixture.ts') {
  return linter.verify(
    source,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser, sourceType: 'module' },
        plugins: { agentdeck: { rules: { 'i18n-label-statement': i18nLabelStatement } } },
        rules: { 'agentdeck/i18n-label-statement': 'error' },
      },
    ],
    { filename },
  )
}

describe('i18n label statement guard', () => {
  test('rejects a Chinese question used as a field label', () => {
    const messages = lint(`
      export default {
        'newtask.titleLabel': { zh: '要做什么', en: 'Task' },
      }
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/i18n-label-statement')
    assert.match(messages[0]?.message ?? '', /newtask\.titleLabel.*zh/)
  })

  test('rejects an English interrogative used as a field label', () => {
    const messages = lint(`
      export default {
        'agents.runtimeFieldLabel': { zh: 'CLI', en: 'Which CLI' },
      }
    `)

    assert.equal(messages.length, 1)
    assert.match(messages[0]?.message ?? '', /agents\.runtimeFieldLabel.*en/)
  })

  test('accepts declarative names and confirmation questions', () => {
    const messages = lint(`
      export default {
        'newtask.pickTitle': { zh: '执行者', en: 'Executor' },
        'newtask.agentLabel': { zh: '智能体或编排', en: 'Agent or workflow' },
        'tasks.leaveCreateTitle': { zh: '放弃这条还没建的任务？', en: 'Discard this unsaved task?' },
      }
    `)

    assert.deepEqual(messages, [])
  })

  test('leaves explanatory text and non-catalog files alone', () => {
    const explanatory = lint(`
      export default {
        'chat.exampleHint': { zh: '为什么这样做？', en: 'Why do it this way?' },
      }
    `)
    const outside = lint(
      `export default { 'newtask.titleLabel': { zh: '要做什么', en: 'What needs doing' } }`,
      'apps/web/src/Fixture.ts',
    )

    assert.deepEqual(explanatory, [])
    assert.deepEqual(outside, [])
  })
})
