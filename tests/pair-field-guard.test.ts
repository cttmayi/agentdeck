import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
// @ts-expect-error 本地 .mjs 附加检查没有单独生成声明文件
import { scanComponentSource, scanSharedCss } from '../tools/lint/checks/pair-field.mjs'

describe('pair-field guard', () => {
  test('rejects the historical trigger template pair that copied a two-column grid', () => {
    const findings = scanComponentSource(`
      <div class="template-pair">
        <div class="field"><textarea rows="6"></textarea></div>
        <div class="field"><textarea rows="4"></textarea></div>
      </div>
      <style>
        .template-pair {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          align-items: stretch;
        }
      </style>
    `, 'apps/web/src/views/Schedules.svelte')

    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.rule, 'agentdeck/pair-field')
    assert.match(findings[0]?.message ?? '', /\.pair-field/)
  })

  test('rejects the historical form-grid and field-pair duplicates', () => {
    const formGrid = scanComponentSource(`
      <div class="form-grid">
        <div class="field grid-full"></div>
        <div class="field"></div>
      </div>
      <style>.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }</style>
    `, 'apps/web/src/views/Schedules.svelte')
    const fieldPair = scanComponentSource(`
      <div class="field-pair">
        <div class="field"></div>
        <div class="field"></div>
      </div>
      <style>.field-pair { display: grid; grid-template-columns: 1fr 1fr; }</style>
    `, 'apps/web/src/views/Schedules.svelte')

    assert.equal(formGrid.length, 1)
    assert.equal(fieldPair.length, 1)
  })

  test('allows the shared pair-field class and legitimate non-field grids', () => {
    const shared = scanComponentSource(`
      <div class="pair-field">
        <div class="field"></div>
        <div class="field"></div>
      </div>
      <div class="schedule-source-layout">
        <div class="schedule-controls"></div>
        <div class="schedule-result"></div>
      </div>
      <style>
        .pair-field > .field { min-width: 0; }
        .schedule-source-layout { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      </style>
    `, 'apps/web/src/views/Schedules.svelte')

    assert.deepEqual(shared, [])
  })

  test('rejects the historical agent card copying its own two-column grid', () => {
    const findings = scanComponentSource(`
      <section class="card agent-card">
        <label class="cell"></label>
        <label class="cell"></label>
      </section>
      <style>
        .agent-card { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      </style>
    `, 'apps/web/src/components/AgentForm.svelte')

    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.rule, 'agentdeck/pair-field')
    assert.match(findings[0]?.message ?? '', /\.pair-field/)
  })

  test('rejects component-local overrides that break the shared equal-height contract', () => {
    const container = scanComponentSource(`
      <div class="pair-field"><div class="field"></div><div class="field"></div></div>
      <style>.pair-field { align-items: start; }</style>
    `, 'apps/web/src/views/Fixture.svelte')
    const field = scanComponentSource(`
      <div class="pair-field"><div class="field"></div><div class="field"></div></div>
      <style>.pair-field > .field { align-self: start; max-height: 8rem; }</style>
    `, 'apps/web/src/views/Fixture.svelte')
    const prompt = scanComponentSource(`
      <div class="pair-field">
        <div class="field"><div class="field-prompt"><textarea></textarea></div></div>
        <div class="field"><div class="field-prompt"><textarea></textarea></div></div>
      </div>
      <style>
        .pair-field .field-prompt { display: block; }
        .pair-field .field-prompt textarea { height: 8rem; max-height: 8rem; }
      </style>
    `, 'apps/web/src/views/Fixture.svelte')

    assert.ok(container.some((one: { message: string }) => one.message.includes('同高')))
    assert.ok(field.some((one: { message: string }) => one.message.includes('等高')))
    assert.ok(prompt.some((one: { message: string }) => one.message.includes('PromptField')))
    assert.ok(prompt.some((one: { message: string }) => one.message.includes('textarea')))
  })

  test('allows responsive collapse and vertical form stacks around pair-field', () => {
    const findings = scanComponentSource(`
      <div class="schedule-form-stack">
        <div class="field"></div>
        <div class="pair-field"><div class="field"></div><div class="field"></div></div>
        <div class="field"></div>
      </div>
      <style>
        .schedule-form-stack { display: flex; flex-direction: column; gap: var(--sp-4); }
        .pair-field > .field { min-width: 0; }
        @container (max-width: 600px) {
          .schedule-form-stack .pair-field { grid-template-columns: 1fr; }
        }
      </style>
    `, 'apps/web/src/views/Fixture.svelte')

    assert.deepEqual(findings, [])
  })

  test('locks the shared pair-field contract against the historical start alignment', () => {
    const findings = scanSharedCss(`
      .pair-field {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--sp-3);
        align-items: start;
      }
      .pair-field > :only-child { grid-column: 1 / -1; }
      .pair-field > .field { display: flex; flex-direction: column; min-width: 0; }
      .pair-field > .field > .field-prompt { display: flex; flex: 1 1 auto; }
      .pair-field > .field > .field-prompt > textarea { flex: 1 1 auto; height: auto; }
      @media (width < 60rem) { .pair-field { grid-template-columns: 1fr; } }
    `)

    assert.ok(findings.some((one: { message: string }) => one.message.includes('同高')))
  })

  test('rejects a shared contract that stops stretching prompt controls', () => {
    const findings = scanSharedCss(`
      .pair-field {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--sp-3);
        align-items: stretch;
      }
      .pair-field > :only-child { grid-column: 1 / -1; }
      .pair-field > .field { display: flex; flex-direction: column; min-width: 0; }
      .pair-field > .field > .field-prompt { display: flex; }
      .pair-field > .field > .field-prompt > textarea { height: 8rem; }
      @media (width < 60rem) { .pair-field { grid-template-columns: 1fr; } }
    `)

    assert.ok(findings.some((one: { message: string }) => one.message.includes('PromptField')))
  })

  test('accepts the complete shared pair-field contract', () => {
    const findings = scanSharedCss(`
      .pair-field {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--sp-3);
        align-items: stretch;
      }
      .pair-field > :only-child { grid-column: 1 / -1; }
      .pair-field > .field { display: flex; flex-direction: column; min-width: 0; }
      .pair-field > .field > .field-prompt { display: flex; flex: 1 1 auto; }
      .pair-field > .field > .field-prompt > textarea { flex: 1 1 auto; height: auto; }
      @media (width < 60rem) { .pair-field { grid-template-columns: 1fr; } }
    `)

    assert.deepEqual(findings, [])
  })
})
