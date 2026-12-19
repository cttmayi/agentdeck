import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cronOfTriggerSource,
  defaultTriggerPolicy,
  describeTriggerSource,
  parseTriggerSource,
} from './trigger-source-definitions.ts'

test('四种触发源共用一份默认策略与展示定义', () => {
  assert.deepEqual(defaultTriggerPolicy('schedule'), {
    correlationKey: 'schedule',
    titleTemplate: '{{name}} - {{time}}',
    whenBusy: 'skip',
    resumeMode: 'fresh',
  })
  assert.deepEqual(defaultTriggerPolicy('directory'), {
    correlationKey: '{{relativeDirectory}}',
    titleTemplate: '{{name}} - {{time}}',
    whenBusy: 'queue',
    resumeMode: 'fresh',
  })
  assert.deepEqual(defaultTriggerPolicy('webhook'), {
    correlationKey: 'webhook',
    titleTemplate: '{{name}} - {{time}}',
    whenBusy: 'queue',
    resumeMode: 'fresh',
  })
  assert.deepEqual(defaultTriggerPolicy('script'), {
    correlationKey: '{{correlationKey}}',
    titleTemplate: '{{name}} - {{time}}',
    whenBusy: 'queue',
    resumeMode: 'fresh',
  })
  assert.equal(cronOfTriggerSource({ kind: 'schedule', cron: '0 9 * * *' }), '0 9 * * *')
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
  assert.deepEqual(legacy.source, { kind: 'schedule', cron: '0 9 * * 1' })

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
    groupBy: 'top-directory',
    settleMs: 0,
    pollMs: 50,
  })

  const script = parseTriggerSource({ kind: 'script', command: ' node collect.mjs ', cron: 'bad' })
  assert.equal(script.source, null)
  assert.match(script.error, /cron 表达式不合法/)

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
  assert.deepEqual(schedule.source, { kind: 'schedule', cron: 'legacy' })
})
