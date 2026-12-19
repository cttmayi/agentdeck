import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Linter } from 'eslint'
import svelteParser from 'svelte-eslint-parser'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import fieldHead from '../tools/lint/rules/field-head.mjs'

const linter = new Linter()

function lint(markup: string) {
  return linter.verify(
    markup,
    [
      {
        files: ['**/*.svelte'],
        languageOptions: { parser: svelteParser },
        plugins: { agentdeck: { rules: { 'field-head': fieldHead } } },
        rules: { 'agentdeck/field-head': 'error' },
      },
    ],
    { filename: 'Fixture.svelte' },
  )
}

describe('field head guard', () => {
  test('rejects the historical Schedules markup that stacked label, control, and hint', () => {
    const messages = lint(`
      <div class="field grid-full">
        <label>{\$t('schedules.taskLabel')}</label>
        <PromptField bind:value={formTaskText} rows={6} />
        <p class="hint">{\$t('schedules.varsHint')}</p>
      </div>
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/field-head')
    assert.match(messages[0]?.message ?? '', /field-head/)
  })

  test('rejects the same shape when the hint is selected by a conditional', () => {
    const messages = lint(`
      <div class="field">
        <label for="prompt">Prompt</label>
        <textarea id="prompt"></textarea>
        {#if hint !== ''}
          <p class="hint">{hint}</p>
        {:else}
          <p class="hint">Default hint</p>
        {/if}
      </div>
    `)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.ruleId, 'agentdeck/field-head')
  })

  test('accepts the shared field-head layout', () => {
    const messages = lint(`
      <div class="field">
        <div class="field-head">
          <label for="prompt">Prompt</label>
          <p class="hint">Default hint</p>
        </div>
        <textarea id="prompt"></textarea>
      </div>
    `)

    assert.deepEqual(messages, [])
  })

  test('allows validation and status hints after the control', () => {
    const messages = lint(`
      <div class="field">
        <label for="name">Name</label>
        <input id="name" />
        <p class="hint bad">Required</p>
        <p class="hint summary-line">Current value</p>
      </div>
    `)

    assert.deepEqual(messages, [])
  })
})
