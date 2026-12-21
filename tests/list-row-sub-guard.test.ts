import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Linter } from 'eslint'
import svelteParser from 'svelte-eslint-parser'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import listRowSub from '../tools/lint/rules/list-row-sub.mjs'
// @ts-expect-error 本地 .mjs 附加检查没有单独生成声明文件
import { scanComponentSource, scanSharedCss } from '../tools/lint/checks/list-row-sub.mjs'

const linter = new Linter()

function lint(markup: string) {
  return linter.verify(
    markup,
    [
      {
        files: ['**/*.svelte'],
        languageOptions: { parser: svelteParser },
        plugins: { agentdeck: { rules: { 'list-row-sub': listRowSub } } },
        rules: { 'agentdeck/list-row-sub': 'error' },
      },
    ],
    { filename: 'Fixture.svelte' },
  )
}

describe('list-row-sub guard', () => {
  test('rejects the historical schedule row that let long cron and time text overlap', () => {
    const messages = lint(`
      <span class="list-row-sub sched-sub">
        <span class="badge">定时</span>
        <span class="sched-cron">{humanCron}</span>
        <span class="sched-next">下次 {time}</span>
        <span class="sched-last">
          <span>最近 {time}</span>
          <span class="badge">失败</span>
        </span>
        <EntityId id={id} />
      </span>
    `)

    assert.equal(messages.length, 3)
    assert.ok(messages.every((message) => message.ruleId === 'agentdeck/list-row-sub'))
    assert.ok(messages.every((message) => /\.ellipsis/.test(message.message)))
  })

  test('rejects raw text directly inside a list-row-sub, as in the old chat row', () => {
    const messages = lint(`
      <span class="list-row-sub conv-sub faint fs-xs">
        {agentName} · {summary}
        <EntityId id={conversation.id} />
      </span>
    `)

    assert.ok(messages.length >= 1)
    assert.ok(messages.some((message) => message.messageId === 'rawText'))
    assert.match(messages[0]?.message ?? '', /span class="ellipsis"/)
  })

  test('rejects an unclassified metadata cluster such as the old agent-notes-meta', () => {
    const messages = lint(`
      <span class="list-row-sub agent-notes">
        <span class="agent-notes-trunc ellipsis">intro</span>
        <span class="agent-notes-meta">2 个技能</span>
      </span>
    `)

    assert.equal(messages.length, 1)
    assert.match(messages[0]?.message ?? '', /list-row-sub-fixed/)
  })

  test('accepts fixed metadata, clipped text, EntityId, and shared composite groups', () => {
    const messages = lint(`
      <span class="list-row-sub">
        <span class="badge">定时</span>
        <span class="ellipsis">{humanCron}</span>
        <span class="list-row-sub-fixed">2 个技能</span>
        <EntityId id={id} />
        <span class="list-row-sub-group">
          <span class="ellipsis">最近 {time}</span>
          <span class="badge">失败</span>
        </span>
        {#if ready}
          <span class="ellipsis">ready</span>
        {:else}
          <span class="badge">等待中</span>
        {/if}
      </span>
    `)

    assert.deepEqual(messages, [])
  })

  test('rejects the historical shared CSS that made badges shrink with long text', () => {
    const findings = scanSharedCss(`
      .list-row-sub {
        display: flex;
        align-items: baseline;
        overflow: hidden;
        white-space: nowrap;
      }
      .list-row-sub > * { min-width: 0; }
    `)

    assert.ok(findings.length > 0)
    assert.ok(findings.every((item: { rule: string }) => item.rule === 'agentdeck/list-row-sub'))
    assert.ok(findings.some((item: { message: string }) => /\.badge/.test(item.message)))
  })

  test('locks the complete shared list-row-sub contract', () => {
    const findings = scanSharedCss(`
      .list-row-sub {
        display: flex;
        align-items: baseline;
        overflow: hidden;
        white-space: nowrap;
      }
      .list-row-sub > * { min-width: 0; }
      .list-row-sub .badge,
      .list-row-sub .entity-id,
      .list-row-sub > .list-row-sub-fixed { flex-shrink: 0; }
      .list-row-sub > .list-row-sub-group {
        display: inline-flex;
        min-width: 0;
      }
    `)

    assert.deepEqual(findings, [])
  })

  test('rejects component CSS that makes a fixed list-row item shrink again', () => {
    const findings = scanComponentSource(`
      <span class="list-row-sub"><span class="badge">定时</span></span>
      <style>
        .list-row-sub .badge { flex-shrink: 1; }
      </style>
    `, 'apps/web/src/views/Fixture.svelte')

    assert.equal(findings.length, 1)
    assert.match(findings[0]?.message ?? '', /list-row-sub/)
  })

  test('current shared styles keep the list-row-sub contract', () => {
    const css = readFileSync(
      join(import.meta.dirname, '..', 'packages/ui/src/styles/app.css'),
      'utf8',
    )

    assert.deepEqual(scanSharedCss(css), [])
  })
})
