import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
// @ts-expect-error 本地 .mjs 附加检查没有单独生成声明文件
import { scanComponentSource, scanSharedCss } from '../tools/lint/checks/label-layout.mjs'

describe('label layout guard', () => {
  test('rejects the historical global label spacing that shifted the FileViewer toolbar', () => {
    const findings = scanSharedCss(`
      label {
        display: block;
        margin-bottom: var(--sp-3);
      }
      label > input,
      label > textarea,
      label > select { margin-top: var(--sp-1); }
    `)

    assert.equal(findings.length, 4)
    assert.ok(findings.every((one: { rule: string }) => one.rule === 'agentdeck/label-layout'))
    assert.ok(findings.some((one: { message: string }) => one.message.includes('.field')))
    assert.ok(findings.some((one: { message: string }) => one.message.includes('gap')))
  })

  test('rejects the same leak through an unscoped :global selector', () => {
    const findings = scanComponentSource(`
      <style>
        :global(label) { margin-block-end: 12px; }
      </style>
    `)

    assert.equal(findings.length, 1)
    assert.match(findings[0]?.message ?? '', /\.field/)
  })

  test('allows zero resets and scoped component label layout', () => {
    const shared = scanSharedCss(`
      label { margin: 0; }
      label > select { margin-top: 0; }
      .toolbar label { margin-bottom: 12px; }
    `)
    const component = scanComponentSource(`
      <style>
        label { margin-bottom: 12px; }
        .toolbar label { margin-top: 4px; }
      </style>
    `)

    assert.deepEqual(shared, [])
    assert.deepEqual(component, [])
  })

  test('current shared styles contain no bare-label form spacing', () => {
    const css = readFileSync(
      join(import.meta.dirname, '..', 'packages/ui/src/styles/app.css'),
      'utf8',
    )

    assert.deepEqual(scanSharedCss(css), [])
  })
})
