import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
// @ts-expect-error 本地 .mjs 附加检查没有单独生成声明文件
import { scanComponentSource, scanSharedCss } from '../tools/lint/checks/select-sizing.mjs'

describe('select sizing guard', () => {
  test('rejects the historical fixed width that clipped the memory type options', () => {
    const findings = scanComponentSource(`
      <div class="tidy-row"></div>
      <style>
        .tidy-row select { width: 5.2em; }
      </style>
    `, 'ChatMemoryTidy.svelte')

    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.rule, 'agentdeck/select-sizing')
    assert.match(findings[0]?.message ?? '', /select--full/)
  })

  test('rejects the global 100% default that squeezed the adjacent Chinese label', () => {
    const findings = scanSharedCss('input, select { width: 100%; }')

    assert.ok(findings.some((one: { message: string }) => one.message.includes('基础规则必须按内容取宽')))
  })

  test('rejects inline and class-based select widths', () => {
    const inline = scanComponentSource('<select style="width: 5rem"></select>')
    const byClass = scanComponentSource(`
      <select class="narrow"></select>
      <style>.narrow { width: 5rem; }</style>
    `)

    assert.equal(inline.length, 1)
    assert.equal(byClass.length, 1)
  })

  test('allows neutral container constraints and the supported full-width class', () => {
    const component = scanComponentSource(`
      <select class="select--full"></select>
      <style>select { min-width: 0; max-width: 100%; }</style>
    `)
    const shared = scanSharedCss(`
      input { width: 100%; }
      select { width: max-content; max-width: 100%; }
      .field > select { width: 100%; }
      .field-row > select { width: auto; min-width: 0; }
      .select--full { width: 100%; }
    `)

    assert.deepEqual(component, [])
    assert.deepEqual(shared, [])
  })
})
