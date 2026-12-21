import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { test } from 'node:test'
import { startDaemon, type DaemonHandle } from './server.ts'
import {
  DEV_DEFAULT_DIRECTORY_TASK,
  DEV_DEFAULT_DIRECTORY_TRIGGER_ID,
  DEV_DEFAULT_DIRECTORY_TRIGGER_NAME,
  DEV_DEFAULT_WEBHOOK_TASK,
  DEV_DEFAULT_WEBHOOK_TRIGGER_ID,
  DEV_DEFAULT_WEBHOOK_TRIGGER_NAME,
  devDefaultDirectoryRoot,
} from './dev-default-triggers.ts'
import { stubRuntimeBackend } from './testing/stub-runtime.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

interface TriggerView {
  id: string
  name: string
  enabled: boolean
  sourceKind: string
  source: Record<string, unknown>
  executorType: string
  executorId: string
  taskText: string
  titleTemplate: string | null
  workDirMode: string
  createdAt: number
  webhookUrl: string | null
}

async function startTestDaemon(
  dataDir: string,
  profile?: string,
): Promise<DaemonHandle> {
  return startDaemon({
    dataDir,
    ...(profile === undefined ? {} : { profile }),
    port: 0,
    fsync: false,
    backend: stubRuntimeBackend('claude'),
    onWarn: () => {},
    onInfo: () => {},
  })
}

async function request(
  daemon: DaemonHandle,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${daemon.url}${path}`, init)
  return { status: response.status, body: await response.json().catch(() => null) }
}

async function listTriggers(daemon: DaemonHandle): Promise<TriggerView[]> {
  const response = await request(daemon, '/api/triggers')
  assert.equal(response.status, 200)
  return (response.body as { items: TriggerView[] }).items
}

function triggerById(triggers: readonly TriggerView[], id: string): TriggerView {
  const trigger = triggers.find((item) => item.id === id)
  assert.ok(trigger, `缺少默认触发器 ${id}`)
  return trigger
}

test('dev 启动安装目录和 Webhook 默认触发器，不安装定时默认项', async () => {
  const dataDir = await makeTempDir('dev-default-triggers')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    const agents = await request(daemon, '/api/agents')
    assert.equal(agents.status, 200)
    const defaultAgentId = (agents.body as { defaultAgentId: string }).defaultAgentId
    const installed = await listTriggers(daemon)
    assert.equal(installed.length, 2)
    assert.equal(installed.some((item) => item.sourceKind === 'schedule'), false)

    const directory = triggerById(installed, DEV_DEFAULT_DIRECTORY_TRIGGER_ID)
    assert.equal(directory.name, DEV_DEFAULT_DIRECTORY_TRIGGER_NAME)
    assert.equal(directory.enabled, true)
    assert.equal(directory.sourceKind, 'directory')
    assert.equal(directory.executorType, 'agent')
    assert.equal(directory.executorId, defaultAgentId)
    assert.equal(directory.taskText, DEV_DEFAULT_DIRECTORY_TASK)
    assert.equal(directory.titleTemplate, null)
    assert.equal(directory.workDirMode, 'trigger-directory')
    assert.equal(directory.source['root'], devDefaultDirectoryRoot(dataDir))
    assert.deepEqual(directory.source['include'], [])
    assert.deepEqual(directory.source['actions'], ['added', 'changed', 'removed'])
    assert.equal(directory.source['groupBy'], 'top-subdirectory')
    assert.equal(directory.source['settleMs'], 30_000)
    assert.equal((await stat(devDefaultDirectoryRoot(dataDir))).isDirectory(), true)

    const webhook = triggerById(installed, DEV_DEFAULT_WEBHOOK_TRIGGER_ID)
    assert.equal(webhook.name, DEV_DEFAULT_WEBHOOK_TRIGGER_NAME)
    assert.equal(webhook.enabled, true)
    assert.equal(webhook.sourceKind, 'webhook')
    assert.equal(webhook.executorType, 'agent')
    assert.equal(webhook.executorId, defaultAgentId)
    assert.equal(webhook.taskText, DEV_DEFAULT_WEBHOOK_TASK)
    assert.equal(webhook.titleTemplate, null)
    assert.equal(webhook.workDirMode, 'auto')
    assert.equal(webhook.source['eventHeader'], 'x-event-type')
    assert.equal(webhook.source['deliveryHeader'], 'x-delivery-id')
    assert.equal(webhook.source['signatureHeader'], 'x-hub-signature-256')
    assert.equal(webhook.source['secretEnv'], null)
    assert.equal(webhook.webhookUrl, `/api/webhooks/${DEV_DEFAULT_WEBHOOK_TRIGGER_ID}`)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('dev 默认触发器保留修改，已有记录不会被重启覆盖', async () => {
  const dataDir = await makeTempDir('dev-default-trigger-modify')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    const installed = await listTriggers(daemon)
    const directoryCreatedAt = triggerById(installed, DEV_DEFAULT_DIRECTORY_TRIGGER_ID).createdAt
    const webhookCreatedAt = triggerById(installed, DEV_DEFAULT_WEBHOOK_TRIGGER_ID).createdAt

    await daemon.close()
    daemon = await startTestDaemon(dataDir, 'dev')
    let kept = await listTriggers(daemon)
    assert.equal(kept.length, 2)
    assert.equal(
      triggerById(kept, DEV_DEFAULT_DIRECTORY_TRIGGER_ID).createdAt,
      directoryCreatedAt,
      '已存在的默认触发器不能重复写入',
    )
    assert.equal(
      triggerById(kept, DEV_DEFAULT_WEBHOOK_TRIGGER_ID).createdAt,
      webhookCreatedAt,
      '已存在的默认触发器不能重复写入',
    )

    const renamed = await request(daemon, `/api/triggers/${DEV_DEFAULT_DIRECTORY_TRIGGER_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '我改过的目录触发器' }),
    })
    assert.equal(renamed.status, 200)
    await daemon.close()

    daemon = await startTestDaemon(dataDir, 'dev')
    kept = await listTriggers(daemon)
    assert.equal(kept.length, 2)
    assert.equal(
      triggerById(kept, DEV_DEFAULT_DIRECTORY_TRIGGER_ID).name,
      '我改过的目录触发器',
    )
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('单个默认触发器删除后当次不补装，dev 重启只补回缺失的那一条', async () => {
  const dataDir = await makeTempDir('dev-default-trigger-delete')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    const originalDirectory = triggerById(
      await listTriggers(daemon),
      DEV_DEFAULT_DIRECTORY_TRIGGER_ID,
    )
    const removed = await request(daemon, `/api/triggers/${DEV_DEFAULT_WEBHOOK_TRIGGER_ID}`, {
      method: 'DELETE',
    })
    assert.equal(removed.status, 200)
    assert.equal(
      (await listTriggers(daemon)).some((item) => item.id === DEV_DEFAULT_WEBHOOK_TRIGGER_ID),
      false,
    )
    await daemon.close()

    daemon = await startTestDaemon(dataDir, 'dev')
    const reinstalled = await listTriggers(daemon)
    assert.equal(reinstalled.length, 2)
    assert.equal(
      triggerById(reinstalled, DEV_DEFAULT_WEBHOOK_TRIGGER_ID).name,
      DEV_DEFAULT_WEBHOOK_TRIGGER_NAME,
    )
    assert.equal(
      triggerById(reinstalled, DEV_DEFAULT_DIRECTORY_TRIGGER_ID).createdAt,
      originalDirectory.createdAt,
    )
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('default 与其他频道不安装开发版默认触发器', async () => {
  for (const profile of [undefined, 'custom'] as const) {
    const dataDir = await makeTempDir('non-dev-default-trigger')
    let daemon: DaemonHandle | null = null
    try {
      daemon = await startTestDaemon(dataDir, profile)
      const triggers = await listTriggers(daemon)
      assert.equal(triggers.some((item) => item.id === DEV_DEFAULT_DIRECTORY_TRIGGER_ID), false)
      assert.equal(triggers.some((item) => item.id === DEV_DEFAULT_WEBHOOK_TRIGGER_ID), false)
    } finally {
      await daemon?.close()
      await cleanup(dataDir)
    }
  }
})
