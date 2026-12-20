import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cronOfTriggerSource,
  defaultTriggerPolicy,
  defaultTriggerPolicyForSource,
  describeTriggerSource,
  parseTriggerSource,
} from './trigger-source-definitions.ts'

test('三种触发源共用一份默认策略；采集器使用独立的定时默认值', () => {
  assert.deepEqual(defaultTriggerPolicy('schedule'), {
    correlationKey: 'schedule',
    whenBusy: 'skip',
    resumeMode: 'fresh',
  })
  assert.deepEqual(defaultTriggerPolicy('directory'), {
    correlationKey: '{{relativeDirectory}}',
    whenBusy: 'queue',
    resumeMode: 'fresh',
  })
  assert.deepEqual(defaultTriggerPolicy('webhook'), {
    correlationKey: 'webhook',
    whenBusy: 'queue',
    resumeMode: 'fresh',
  })
  assert.deepEqual(
    defaultTriggerPolicyForSource({
      kind: 'schedule',
      cron: '0 9 * * *',
      collector: { command: 'node', args: [], timeoutMs: 30_000, cwd: null },
    }),
    {
      correlationKey: '{{correlationKey}}',
      whenBusy: 'queue',
      resumeMode: 'fresh',
    },
  )
  assert.deepEqual(
    defaultTriggerPolicyForSource({ kind: 'schedule', cron: '0 9 * * *', collector: null }),
    defaultTriggerPolicy('schedule'),
  )
  assert.equal(
    cronOfTriggerSource({ kind: 'schedule', cron: '0 9 * * *', collector: null }),
    '0 9 * * *',
  )
  assert.equal(
    describeTriggerSource({ kind: 'schedule', cron: '0 9 * * *', collector: null }),
    '每天 09:00',
  )
  assert.equal(
    describeTriggerSource({
      kind: 'schedule',
      cron: '0 9 * * *',
      collector: { command: 'node', args: [], timeoutMs: 30_000, cwd: null },
    }),
    '采集脚本 · 每天 09:00',
  )
  assert.equal(
    cronOfTriggerSource({
      kind: 'webhook',
      eventHeader: '',
      deliveryHeader: '',
      signatureHeader: '',
      secretEnv: null,
    }),
    null,
  )
  assert.equal(
    describeTriggerSource(
      { kind: 'webhook', eventHeader: '', deliveryHeader: '', signatureHeader: '', secretEnv: null },
      'abc',
    ),
    'Webhook · POST /api/webhooks/abc',
  )
})

test('外部输入按来源一次完成归一化与必填校验', () => {
  const legacy = parseTriggerSource(undefined, { legacyCron: ' 0 9 * * 1 ' })
  assert.equal(legacy.error, null)
  assert.deepEqual(legacy.source, { kind: 'schedule', cron: '0 9 * * 1', collector: null })

  const scheduleWithCollector = parseTriggerSource({
    kind: 'schedule',
    cron: '*/30 * * * *',
    collector: {
      command: ' node ',
      args: ['scripts/monitor.mjs'],
      timeoutMs: 500,
      cwd: ' ~/monitor ',
    },
  })
  assert.deepEqual(scheduleWithCollector.source, {
    kind: 'schedule',
    cron: '*/30 * * * *',
    collector: {
      command: 'node',
      args: ['scripts/monitor.mjs'],
      timeoutMs: 1000,
      cwd: '~/monitor',
    },
  })

  const legacyScript = parseTriggerSource({
    kind: 'script',
    command: ' node ',
    args: ['collect.mjs'],
    cron: '0 9 * * *',
    timeoutMs: 5000,
    cwd: null,
  })
  assert.deepEqual(legacyScript.source, {
    kind: 'schedule',
    cron: '0 9 * * *',
    collector: { command: 'node', args: ['collect.mjs'], timeoutMs: 5000, cwd: null },
  })

  const badScriptCron = parseTriggerSource({ kind: 'script', command: 'node', cron: 'bad' })
  assert.equal(badScriptCron.source, null)
  assert.match(badScriptCron.error, /cron 表达式不合法/)

  const badArgs = parseTriggerSource({
    kind: 'schedule',
    cron: '0 9 * * *',
    collector: { command: 'node', args: 'not-an-array' },
  })
  assert.equal(badArgs.source, null)
  assert.match(badArgs.error, /参数必须是字符串数组/)

  const missingCommand = parseTriggerSource({ kind: 'script', cron: '0 9 * * *' })
  assert.equal(missingCommand.source, null)
  assert.match(missingCommand.error, /采集命令不能为空/)
})

test('目录与 Webhook 输入保持各自的必填字段和默认值', () => {
  const directory = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
    include: ['**/*.log'],
    settleMs: -5,
    pollMs: 10,
  })
  assert.deepEqual(directory.source, {
    kind: 'directory',
    root: '~/inbox',
    include: ['**/*.log'],
    actions: ['added', 'changed', 'removed'],
    groupBy: 'top-subdirectory',
    settleMs: 0,
    pollMs: 50,
  })

  const defaulted = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
    include: ['**/*.log'],
  })
  assert.equal(
    defaulted.source?.kind === 'directory' ? defaulted.source.settleMs : null,
    30_000,
  )
  assert.equal(defaulted.source?.kind === 'directory' && 'pollMs' in defaulted.source, false)

  const anyFile = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
    include: [],
  })
  assert.deepEqual(anyFile.source?.kind === 'directory' && anyFile.source.include, [])

  const missingInclude = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
  })
  assert.deepEqual(
    missingInclude.source?.kind === 'directory' && missingInclude.source.include,
    [],
  )

  const invalidInclude = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
    include: '*.log',
  })
  assert.equal(invalidInclude.source, null)
  assert.match(invalidInclude.error, /文件匹配必须是字符串数组/)

  const missingRoot = parseTriggerSource({ kind: 'directory', include: [] })
  assert.equal(missingRoot.source, null)
  assert.match(missingRoot.error, /目录监听需要监听目录/)

  const changedOnly = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
    include: ['**/*.log'],
    actions: ['removed', 'changed', 'changed'],
  })
  assert.deepEqual(changedOnly.source?.kind === 'directory' && changedOnly.source.actions, [
    'changed',
    'removed',
  ])

  const noActions = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
    include: ['**/*.log'],
    actions: [],
  })
  assert.equal(noActions.source, null)
  assert.match(noActions.error, /至少选择一个监控动作/)

  const badAction = parseTriggerSource({
    kind: 'directory',
    root: '~/inbox',
    include: ['**/*.log'],
    actions: ['moved'],
  })
  assert.equal(badAction.source, null)
  assert.match(badAction.error, /不支持的监控动作/)

  const webhook = parseTriggerSource({ kind: 'webhook' })
  assert.deepEqual(webhook.source, {
    kind: 'webhook',
    eventHeader: 'x-event-type',
    deliveryHeader: 'x-delivery-id',
    signatureHeader: 'x-hub-signature-256',
    secretEnv: null,
  })
})

test('磁盘解析可保留 cron 兼容语义，同时仍要求 webhook 请求头显式存在', () => {
  const stored = parseTriggerSource(
    { kind: 'webhook' },
    { errorPrefix: 't1/trigger.json', requireWebhookHeaders: true, validateCron: false },
  )
  assert.equal(stored.source, null)
  assert.equal(stored.error, 't1/trigger.json：webhook 来源缺少请求头配置')

  const schedule = parseTriggerSource(
    { kind: 'schedule', cron: 'legacy' },
    { validateCron: false },
  )
  assert.deepEqual(schedule.source, { kind: 'schedule', cron: 'legacy', collector: null })
})
