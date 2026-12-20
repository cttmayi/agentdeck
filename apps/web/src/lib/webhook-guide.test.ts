import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { describe, test } from 'node:test'
import type { ScheduleView } from './api.ts'
import { buildWebhookGuideModel } from './webhook-guide.ts'

function webhookTrigger(overrides: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id: '01WEBHOOKTRIGGER0000000000',
    workspaceId: 'workspace-1',
    name: '构建完成通知',
    enabled: true,
    sourceKind: 'webhook',
    source: {
      kind: 'webhook',
      eventHeader: 'x-event-type',
      deliveryHeader: 'x-delivery-id',
      signatureHeader: 'x-hub-signature-256',
      secretEnv: null,
    },
    cron: '',
    humanCron: 'Webhook · POST /api/webhooks/01WEBHOOKTRIGGER0000000000',
    nextRunAt: null,
    executorType: 'agent',
    executorId: 'agent-1',
    taskText: '{{name}}',
    continueTaskText: null,
    workDir: null,
    workDirMode: 'auto',
    resumeMode: 'fresh',
    createdAt: 1,
    updatedAt: 1,
    triggerCount: 0,
    lastRunId: null,
    lastTriggerAt: null,
    correlationKey: 'webhook',
    whenBusy: 'queue',
    titleTemplate: null,
    webhookUrl: '/api/webhooks/01WEBHOOKTRIGGER0000000000',
    directoryWatch: null,
    records: [],
    ...overrides,
  }
}

describe('Webhook 详情 · 触发脚本', () => {
  test('地址按当前页面来源补全，文件名带稳定短 id', () => {
    const model = buildWebhookGuideModel('http://127.0.0.1:4517', webhookTrigger())
    assert.ok(model)
    assert.equal(model.endpoint, 'http://127.0.0.1:4517/api/webhooks/01WEBHOOKTRIGGER0000000000')
    assert.equal(model.scripts.shell.fileName, 'webhook-01WEBHOO.sh')
    assert.equal(model.scripts.node.fileName, 'webhook-01WEBHOO.mjs')
    assert.equal(model.scripts.python.fileName, 'webhook-01WEBHOO.py')
  })

  test('非 Webhook 触发器不生成指南', () => {
    const model = buildWebhookGuideModel(
      'http://127.0.0.1:4517',
      webhookTrigger({ sourceKind: 'schedule', webhookUrl: null }),
    )
    assert.equal(model, null)
  })

  test('三个脚本都带入地址和当前事件、投递请求头', () => {
    const model = buildWebhookGuideModel(
      'http://127.0.0.1:4517',
      webhookTrigger({
        source: {
          kind: 'webhook',
          eventHeader: 'x-custom-event',
          deliveryHeader: 'x-custom-delivery',
          signatureHeader: 'x-custom-signature',
          secretEnv: null,
        },
      }),
    )
    assert.ok(model)

    for (const script of Object.values(model.scripts)) {
      assert.match(script.code, /http:\/\/127\.0\.0\.1:4517\/api\/webhooks\/01WEBHOOKTRIGGER0000000000/)
      assert.match(script.code, /x-custom-event/)
      assert.match(script.code, /x-custom-delivery/)
      assert.doesNotMatch(script.code, /x-custom-signature/)
    }
    assert.match(
      model.scripts.shell.code,
      /curl "\$\{args\[@\]\}" "\$endpoint" --data-binary/,
    )
  })

  test('未配置密钥环境变量时不生成签名分支', () => {
    const model = buildWebhookGuideModel('http://127.0.0.1:4517', webhookTrigger())
    assert.ok(model)
    for (const script of Object.values(model.scripts)) {
      assert.doesNotMatch(script.code, /secretEnv|WEBHOOK_SECRET|sha256=/)
      assert.doesNotMatch(script.code, /createHmac|hashlib|hmac\.new|openssl/)
    }
  })

  test('配置密钥环境变量后三种脚本都从环境读取并计算原始请求体签名', () => {
    const model = buildWebhookGuideModel(
      'http://127.0.0.1:4517',
      webhookTrigger({
        source: {
          kind: 'webhook',
          eventHeader: 'x-event-type',
          deliveryHeader: 'x-delivery-id',
          signatureHeader: 'x-signature',
          secretEnv: 'BUILD_WEBHOOK_SECRET',
        },
      }),
    )
    assert.ok(model)
    assert.match(model.scripts.shell.code, /secret_env='BUILD_WEBHOOK_SECRET'/)
    assert.match(model.scripts.shell.code, /openssl dgst -sha256 -hmac "\$secret" -hex < "\$body_file"/)
    assert.match(model.scripts.node.code, /process\.env\[secretEnv\]/)
    assert.match(model.scripts.node.code, /createHmac\("sha256", secret\)\.update\(body\)/)
    assert.match(model.scripts.python.code, /os\.environ\.get\(secret_env\)/)
    assert.match(model.scripts.python.code, /hmac\.new\(/)
    for (const script of Object.values(model.scripts)) {
      assert.match(script.code, /BUILD_WEBHOOK_SECRET/)
      assert.match(script.code, /x-signature/)
      assert.match(script.code, /sha256=/)
    }
  })

  test('模板引用的请求体字段进入示例，内置变量不进入', () => {
    const model = buildWebhookGuideModel(
      'http://127.0.0.1:4517',
      webhookTrigger({
        titleTemplate: '{{name}} - {{time}} - {{repo}}',
        taskText: '检查 {{payload.commit.sha}}，事件 {{eventType}}',
        continueTaskText: '继续 {{body.repo}}',
      }),
    )
    assert.ok(model)
    assert.deepEqual(JSON.parse(model.sampleBody), {
      type: 'example.event',
      id: 'delivery-001',
      summary: 'Replace with your event payload',
      repo: 'example',
      commit: { sha: 'example' },
    })
  })

  test('自定义请求头中的引号不会破坏三种脚本的字面量', () => {
    const model = buildWebhookGuideModel(
      'http://127.0.0.1:4517',
      webhookTrigger({
        source: {
          kind: 'webhook',
          eventHeader: "x-event'type",
          deliveryHeader: 'x-delivery-id',
          signatureHeader: 'x-hub-signature-256',
          secretEnv: null,
        },
      }),
    )
    assert.ok(model)
    assert.match(model.scripts.shell.code, /event_header='x-event'\\''type'/)
    assert.match(model.scripts.node.code, /"x-event'type"/)
    assert.match(model.scripts.python.code, /"x-event'type"/)
  })

  test('生成的 Node 脚本能通过语法检查', () => {
    const model = buildWebhookGuideModel(
      'http://127.0.0.1:4517',
      webhookTrigger({
        source: {
          kind: 'webhook',
          eventHeader: 'x-event-type',
          deliveryHeader: 'x-delivery-id',
          signatureHeader: 'x-hub-signature-256',
          secretEnv: 'WEBHOOK_SECRET',
        },
      }),
    )
    assert.ok(model)
    const checked = spawnSync(process.execPath, ['--check', '--input-type=module', '-'], {
      input: model.scripts.node.code,
      encoding: 'utf8',
    })
    assert.equal(checked.status, 0, checked.stderr)
  })
})
