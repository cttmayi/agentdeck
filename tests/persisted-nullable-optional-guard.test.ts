import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import tsParser from '@typescript-eslint/parser'
import { Linter } from 'eslint'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import persistedNullableOptional from '../tools/lint/rules/persisted-nullable-optional.mjs'

const linter = new Linter()
const ENTITY_FILE = 'packages/protocol/src/entities.ts'

function lint(code: string, filename = ENTITY_FILE) {
  return linter.verify(
    code,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser, ecmaVersion: 2023, sourceType: 'module' },
        plugins: {
          agentdeck: {
            rules: { 'persisted-nullable-optional': persistedNullableOptional },
          },
        },
        rules: { 'agentdeck/persisted-nullable-optional': 'error' },
      },
    ],
    { filename },
  )
}

describe('persisted nullable optional guard', () => {
  test('rejects the historical declaration that turned every old chat into unread', () => {
    const messages = lint(`
      const Conversation = z.object({
        lastSeenTerminalTurnId: ChatTurnId.nullable().optional(),
      })
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.messageId, 'nullableOptional')
    assert.match(messages[0]?.message ?? '', /store 打开边界/)
    assert.match(messages[0]?.message ?? '', /legacy-null-ok/)
  })

  test('rejects either order of the two modifiers', () => {
    const messages = lint(`const Legacy = z.object({ value: z.string().optional().nullable() })`)

    assert.deepEqual(messages.map((message) => message.messageId), ['nullableOptional'])
  })

  test('allows one empty representation and leaves non-persisted DTOs alone', () => {
    const entity = lint(`
      const Conversation = z.object({
        lastSeenTerminalTurnId: ChatTurnId.nullable(),
        legacyOptional: z.string().optional(),
      })
    `)
    const dto = lint(
      `const Request = z.object({ value: z.string().nullable().optional() })`,
      'packages/protocol/src/local-api.ts',
    )

    assert.deepEqual(entity, [])
    assert.deepEqual(dto, [])
  })

  test('requires a complete, unexpired semantic exemption for equivalent legacy values', () => {
    const valid = lint(`
      const Skill = z.object({
        // legacy-null-ok: 缺省与 null 都表示没有版本；approved-by: operator；expires: 2099-12-31
        version: z.string().nullable().optional(),
      })
    `)
    const invalid = lint(`
      const Skill = z.object({
        // legacy-null-ok: 没有版本；expires: 2099-12-31
        version: z.string().nullable().optional(),
      })
    `)
    const expired = lint(`
      const Skill = z.object({
        // legacy-null-ok: 缺省与 null 同义；approved-by: operator；expires: 2020-01-01
        version: z.string().nullable().optional(),
      })
    `)

    assert.deepEqual(valid, [])
    assert.deepEqual(invalid.map((message) => message.messageId), ['invalidExemption'])
    assert.deepEqual(expired.map((message) => message.messageId), ['expiredExemption'])
  })

  test('the repository entity schemas pass the same lint', () => {
    const source = readFileSync(new URL(`../${ENTITY_FILE}`, import.meta.url), 'utf8')
    assert.deepEqual(lint(source), [])
  })
})
