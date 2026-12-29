import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  parseTriggerConfigSchema,
  parseTriggerServiceManifest,
  parseTriggerServiceRequest,
  resolveTriggerExecutorBinding,
  triggerConfigDefaults,
  validateTriggerConfig,
} from './trigger-service-model.ts'
import {
  TriggerServiceStore,
  TriggerServiceValidationError,
} from './trigger-services-store.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const manifest = {
  schemaVersion: 2,
  id: 'config-test',
  name: '配置测试服务',
  version: '1.0.0',
  description: '用于验证配置与安装规则。',
  configSchema: 'config.schema.json',
  permissions: { network: [], secrets: [], filesystem: 'service-data' },
  executors: [{ key: 'tick-executor', name: '到点执行者', description: '处理到点任务。' }],
  triggers: [{ key: 'tick', name: '到点', description: '提交一次任务。', executor: 'tick-executor' }],
}

async function writePackage(
  root: string,
  options: { id?: string; version?: string; defaultEndpoint?: boolean } = {},
): Promise<void> {
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'manifest.json'), JSON.stringify({
    ...manifest,
    id: options.id ?? manifest.id,
    version: options.version ?? manifest.version,
  }), 'utf8')
  await writeFile(
    join(root, 'config.schema.json'),
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      required: options.defaultEndpoint === true ? [] : ['endpoint'],
      properties: {
        endpoint: {
          type: 'string',
          minLength: 1,
          title: '服务地址',
          ...(options.defaultEndpoint === true ? { default: 'https://default.example' } : {}),
        },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 60, default: 10 },
      },
    }),
    'utf8',
  )
  await writeFile(join(root, 'src', 'index.mjs'), 'setInterval(() => {}, 1000)\n', 'utf8')
}

test('服务 manifest 与请求不允许携带执行者选择', () => {
  assert.equal(parseTriggerServiceManifest(manifest).id, 'config-test')
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, executorId: 'agent-1' }),
    /不支持字段：executorId/,
  )

  const parsed = parseTriggerServiceRequest({
    requestId: 'req-1',
    triggerKey: 'tick',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
  })
  assert.equal(parsed.ok, true)
  const absoluteWorkDir = process.platform === 'win32' ? 'C:\\work' : '/tmp/work'
  const withAbsoluteWorkDir = parseTriggerServiceRequest({
    requestId: 'req-3',
    triggerKey: 'tick',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    execution: { workDir: absoluteWorkDir },
  })
  assert.equal(withAbsoluteWorkDir.ok, true)
  if (withAbsoluteWorkDir.ok) {
    assert.equal(withAbsoluteWorkDir.value.execution?.workDir, absoluteWorkDir)
  }
  const relativeWorkDir = parseTriggerServiceRequest({
    requestId: 'req-4',
    triggerKey: 'tick',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    execution: { workDir: 'relative/work' },
  })
  assert.equal(relativeWorkDir.ok, false)
  if (!relativeWorkDir.ok) assert.match(relativeWorkDir.error, /完整绝对路径/)
  const rejected = parseTriggerServiceRequest({
    requestId: 'req-2',
    triggerKey: 'tick',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    agentId: 'agent-1',
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.error, /不能指定执行者/)
})

test('每个触发入口只解析到服务声明的唯一执行者槽位', () => {
  const routedManifest = parseTriggerServiceManifest({
    ...manifest,
    executors: [
      { key: 'tick-executor', name: '到点执行者', description: '' },
      { key: 'review-executor', name: '审查执行者', description: '' },
    ],
    triggers: [
      { key: 'tick', name: '到点', description: '提交一次任务。', executor: 'tick-executor' },
      { key: 'review', name: '审查', description: '提交一次审查。', executor: 'review-executor' },
    ],
  })
  const bindings = [
    { id: 'tick-executor', name: '到点执行者', agentId: 'agent-a', enabled: false },
    { id: 'review-executor', name: '审查执行者', agentId: 'agent-b', enabled: true },
  ]
  assert.equal(resolveTriggerExecutorBinding({
    manifest: routedManifest,
    bindings,
  }, 'tick'), null)
  assert.equal(resolveTriggerExecutorBinding({
    manifest: routedManifest,
    bindings,
  }, 'review')?.id, 'review-executor')

  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, executors: [] }),
    /至少需要声明一个执行者/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({
      ...manifest,
      triggers: [{ key: 'tick', name: '到点', description: '提交一次任务。', executor: 'missing' }],
    }),
    /引用了未声明的执行者/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({
      ...manifest,
      triggers: [{ key: 'tick', name: '到点', description: '提交一次任务。', executor: ['tick-executor'] }],
    }),
    /必须是服务声明的执行者 key/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({
      ...manifest,
      executors: [
        ...manifest.executors,
        { key: 'unused', name: '未使用执行者', description: '' },
      ],
    }),
    /没有被触发点使用/,
  )
})

test('旧版 manifest 会迁移为一个 default 执行者槽位', () => {
  const legacy = parseTriggerServiceManifest({
    ...manifest,
    schemaVersion: 1,
    executors: undefined,
    triggers: [{ key: 'tick', name: '到点', description: '提交一次任务。' }],
  })
  assert.equal(legacy.schemaVersion, 2)
  assert.deepEqual(legacy.executors.map((executor) => executor.key), ['default'])
  assert.equal(legacy.triggers[0]?.executor, 'default')
})

test('配置结构校验类型与范围，并能读取 schema 默认值', () => {
  const schema = parseTriggerConfigSchema({
    type: 'object',
    required: ['endpoint'],
    properties: {
      endpoint: { type: 'string', minLength: 1 },
      timeoutSeconds: { type: 'integer', minimum: 1, maximum: 60, default: 10 },
    },
  })
  assert.deepEqual(triggerConfigDefaults(schema), { timeoutSeconds: 10 })
  assert.deepEqual(validateTriggerConfig(schema, {}), ['$.endpoint 为必填项'])
  assert.deepEqual(validateTriggerConfig(schema, { endpoint: 'ok', timeoutSeconds: 0 }), [
    '$.timeoutSeconds 不能小于 1',
  ])
})

test('服务可先安装为停用，启用前必须补全配置，配置可回滚到上一版', async () => {
  const dataDir = await makeTempDir('trigger-service-store')
  const packageDir = await makeTempDir('trigger-service-package')
  try {
    await writePackage(packageDir)
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    const installed = await store.installPackage(packageDir)
    assert.equal(installed.installed, true)
    assert.equal(installed.service.enabled, false)
    assert.deepEqual(installed.service.config, { timeoutSeconds: 10 })
    assert.deepEqual(installed.service.triggers, [{ key: 'tick', enabled: true, bindingId: 'tick-executor' }])
    assert.deepEqual(installed.service.bindings, [{
      id: 'tick-executor',
      name: '到点执行者',
      agentId: '',
      enabled: false,
    }])

    const routed = await store.patchService('config-test', {
      bindings: [{
        id: 'tick-executor',
        name: '界面名称不会覆盖 manifest',
        agentId: 'agent-1',
        enabled: true,
      }],
    })
    assert.deepEqual(routed.triggers, [{ key: 'tick', enabled: true, bindingId: 'tick-executor' }])
    assert.deepEqual(routed.bindings, [{
      id: 'tick-executor',
      name: '到点执行者',
      agentId: 'agent-1',
      enabled: true,
    }])

    await assert.rejects(
      store.patchService('config-test', {
        bindings: [{
          id: 'tick-executor',
          name: '到点执行者',
          agentId: 'agent-1',
          workDir: '/tmp/work',
          enabled: true,
        }],
      }),
      (error: unknown) =>
        error instanceof TriggerServiceValidationError && error.message.includes('不再接受 workDir'),
    )

    await assert.rejects(
      store.patchService('config-test', {
        bindings: [{
          id: 'user-added',
          name: '用户新增槽位',
          agentId: 'agent-1',
          enabled: true,
        }],
      }),
      (error: unknown) =>
        error instanceof TriggerServiceValidationError && error.message.includes('未由服务 manifest 声明'),
    )

    await assert.rejects(
      store.patchService('config-test', { enabled: true }),
      (error: unknown) =>
        error instanceof TriggerServiceValidationError &&
        error.message.includes('endpoint 为必填项'),
    )

    const first = await store.patchService('config-test', {
      config: { endpoint: 'https://one.example', timeoutSeconds: 10 },
    })
    assert.equal(first.configRevision, 2)
    assert.equal(first.rollbackConfig?.['endpoint'], undefined)

    const second = await store.patchService('config-test', {
      config: { endpoint: 'https://two.example', timeoutSeconds: 20 },
    })
    assert.equal(second.configRevision, 3)
    assert.equal(second.rollbackConfig?.['endpoint'], 'https://one.example')

    const rolledBack = await store.patchService('config-test', { rollback: true })
    assert.equal(rolledBack.configRevision, 4)
    assert.equal(rolledBack.config['endpoint'], 'https://one.example')
    assert.equal(rolledBack.rollbackConfig?.['endpoint'], 'https://two.example')

    const enabled = await store.patchService('config-test', { enabled: true })
    assert.equal(enabled.enabled, true)
  } finally {
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})

test('全部开启会先校验全部服务，失败时不会留下半开启状态', async () => {
  const dataDir = await makeTempDir('trigger-service-bulk-store')
  const invalidPackage = await makeTempDir('trigger-service-bulk-invalid')
  const validPackage = await makeTempDir('trigger-service-bulk-valid')
  try {
    await writePackage(invalidPackage)
    await writePackage(validPackage, { id: 'config-valid', defaultEndpoint: true })
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    await store.installPackage(invalidPackage)
    await store.installPackage(validPackage)

    await assert.rejects(
      store.setAllEnabled(true),
      (error: unknown) =>
        error instanceof TriggerServiceValidationError && error.message.includes('未开启任何服务'),
    )
    assert.deepEqual(store.list().map((service) => service.enabled), [false, false])

    await store.patchService('config-test', {
      config: { endpoint: 'https://ready.example', timeoutSeconds: 10 },
    })
    assert.deepEqual((await store.setAllEnabled(true)).map((service) => service.enabled), [true, true])
    await store.removeService('config-valid')
    assert.equal(store.get('config-valid'), null)
  } finally {
    await cleanup(dataDir)
    await cleanup(invalidPackage)
    await cleanup(validPackage)
  }
})

test('重新安装同 id 服务包会更新代码并保留用户配置和启用状态', async () => {
  const dataDir = await makeTempDir('trigger-service-update-store')
  const packageDir = await makeTempDir('trigger-service-update-package')
  try {
    await writePackage(packageDir, { version: '1.0.0' })
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    await store.installPackage(packageDir)
    await store.patchService('config-test', {
      config: { endpoint: 'https://keep.example', timeoutSeconds: 10 },
      enabled: true,
    })

    await writePackage(packageDir, { version: '2.0.0' })
    const updated = await store.installPackage(packageDir, {}, { replace: true })
    assert.equal(updated.updated, true)
    assert.equal(updated.installed, false)
    assert.equal(updated.service.manifest.version, '2.0.0')
    assert.equal(updated.service.enabled, true)
    assert.equal(updated.service.config['endpoint'], 'https://keep.example')
  } finally {
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})
