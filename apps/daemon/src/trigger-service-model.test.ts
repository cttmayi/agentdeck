import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  parseTriggerConfigSchema,
  parseTriggerServiceManifest,
  resolveTriggerConfiguredAgent,
  triggerAgentConfigFields,
  triggerConfigDefaults,
  validateTriggerConfig,
} from './trigger-service-model.ts'
import { parseTriggerServiceRequestV1 } from './trigger-service-protocol.ts'
import {
  TriggerServiceStore,
  TriggerServiceValidationError,
} from './trigger-services-store.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const manifest = {
  schemaVersion: 5,
  protocolVersion: 1,
  id: 'config-test',
  name: '配置测试服务',
  version: '1.0.0',
  description: '用于验证配置与安装规则。',
  configSchema: 'config.schema.json',
  runtime: 'node',
  permissions: { network: [], secrets: [], filesystem: 'service-data' },
}

async function writePackage(
  root: string,
  options: {
    id?: string
    version?: string
    defaultEndpoint?: boolean
    defaultAgent?: boolean
  } = {},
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
      required: ['agent', 'endpoint'],
      properties: {
        agent: {
          type: 'string',
          title: '智能体',
          'x-agentdeck': { kind: 'agent' },
          ...(options.defaultAgent === true ? { default: 'agent-default' } : {}),
        },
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

test('服务 manifest 不接受槽位或触发入口，触发请求直接指定智能体', () => {
  const parsedManifest = parseTriggerServiceManifest(manifest)
  assert.equal(parsedManifest.id, 'config-test')
  assert.equal(parsedManifest.schemaVersion, 5)
  assert.equal(parsedManifest.protocolVersion, 1)
  assert.equal(parsedManifest.runtime, 'node')
  const python = parseTriggerServiceManifest({
    ...manifest,
    runtime: 'python',
  })
  assert.equal(python.runtime, 'python')
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, runtime: undefined }),
    /manifest.runtime 只能是 node 或 python/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, executorId: 'agent-1' }),
    /不支持字段：executorId/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, executors: [] }),
    /不再支持 executors 或 triggers/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, schemaVersion: 2 }),
    /schemaVersion 必须是 5/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, schemaVersion: 4, protocolVersion: undefined }),
    /schemaVersion 必须是 5/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, protocolVersion: undefined }),
    /protocolVersion 必须是当前支持的协议版本：1/,
  )
  assert.throws(
    () => parseTriggerServiceManifest({ ...manifest, protocolVersion: 2 }),
    /protocolVersion 必须是当前支持的协议版本：1/,
  )

  const parsed = parseTriggerServiceRequestV1({
    requestId: 'req-1',
    occurredAt: '2026-12-29T10:00:00.000Z',
    taskKey: 'github:acme/app:pr:42',
    title: '检查任务',
    task: '请检查任务。',
    execution: { agentId: 'agent-1' },
  })
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.value.execution.agentId, 'agent-1')
    assert.equal(parsed.value.taskKey, 'github:acme/app:pr:42')
  }

  const absoluteWorkDir = process.platform === 'win32' ? 'C:\\work' : '/tmp/work'
  const withWorkDir = parseTriggerServiceRequestV1({
    requestId: 'req-3',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    execution: { agentId: 'agent-1', workDir: absoluteWorkDir },
  })
  assert.equal(withWorkDir.ok, true)
  if (withWorkDir.ok) {
    assert.equal(withWorkDir.value.execution.workDir, absoluteWorkDir)
  }

  const relativeWorkDir = parseTriggerServiceRequestV1({
    requestId: 'req-4',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    execution: { agentId: 'agent-1', workDir: 'relative/work' },
  })
  assert.equal(relativeWorkDir.ok, false)
  if (!relativeWorkDir.ok) assert.match(relativeWorkDir.error, /完整绝对路径/)

  const topLevelAgent = parseTriggerServiceRequestV1({
    requestId: 'req-2',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    agentId: 'agent-1',
  })
  assert.equal(topLevelAgent.ok, false)
  if (!topLevelAgent.ok) assert.match(topLevelAgent.error, /必须放在 execution 对象内/)

  const oldTrigger = parseTriggerServiceRequestV1({
    requestId: 'req-5',
    triggerKey: 'tick',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
  })
  assert.equal(oldTrigger.ok, false)
  if (!oldTrigger.ok) assert.match(oldTrigger.error, /不支持旧执行者或触发入口字段/)

  const executionAgent = parseTriggerServiceRequestV1({
    requestId: 'req-6',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    execution: { agentId: 'agent-1', agentField: 'agent' },
  })
  assert.equal(executionAgent.ok, false)
  if (!executionAgent.ok) assert.match(executionAgent.error, /execution 不支持字段：agentField/)

  const oldCorrelation = parseTriggerServiceRequestV1({
    requestId: 'req-7',
    occurredAt: '2026-12-29T10:00:00.000Z',
    correlationKey: 'github:acme/app:pr:42',
    title: '检查任务',
    task: '请检查任务。',
    execution: { agentId: 'agent-1' },
  })
  assert.equal(oldCorrelation.ok, false)
  if (!oldCorrelation.ok) assert.match(oldCorrelation.error, /correlationKey 已移除.*taskKey/)

  const oldResume = parseTriggerServiceRequestV1({
    requestId: 'req-8',
    occurredAt: '2026-12-29T10:00:00.000Z',
    title: '检查任务',
    task: '请检查任务。',
    execution: { agentId: 'agent-1', resumeMode: 'resume' },
  })
  assert.equal(oldResume.ok, false)
  if (!oldResume.ok) assert.match(oldResume.error, /execution\.resumeMode 已移除.*taskKey/)
})

test('schema 用普通配置项声明智能体，解析器从配置值读取实际智能体', () => {
  const schema = parseTriggerConfigSchema({
    type: 'object',
    properties: {
      primaryAgent: {
        type: 'string',
        title: '主智能体',
        'x-agentdeck': { kind: 'agent' },
      },
      reviewAgent: {
        type: 'string',
        title: '复核智能体',
        'x-agentdeck': { kind: 'agent' },
      },
      threshold: { type: 'integer', title: '阈值' },
    },
  })
  assert.deepEqual(
    triggerAgentConfigFields(schema).map((field) => [field.key, field.label]),
    [['primaryAgent', '主智能体'], ['reviewAgent', '复核智能体']],
  )
  const service = { schema, config: { primaryAgent: 'agent-a' } }
  assert.deepEqual(resolveTriggerConfiguredAgent(service, 'primaryAgent'), {
    ok: true,
    field: triggerAgentConfigFields(schema)[0],
    agentId: 'agent-a',
  })
  assert.equal(resolveTriggerConfiguredAgent(service, 'threshold').ok, false)
  assert.equal(resolveTriggerConfiguredAgent(service, 'reviewAgent').ok, false)

  assert.throws(
    () => parseTriggerConfigSchema({
      type: 'object',
      properties: { agent: { type: 'string', 'x-agentdeck': { kind: 'worker' } } },
    }),
    /kind 只能是 agent/,
  )
  assert.throws(
    () => parseTriggerConfigSchema({
      type: 'object',
      properties: { agent: { type: 'integer', 'x-agentdeck': { kind: 'agent' } } },
    }),
    /type 必须是 string/,
  )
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

test('服务配置保存所选智能体，启用前校验完整配置且不暴露槽位或触发入口', async () => {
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
    assert.equal('bindings' in installed.service, false)
    assert.equal('triggers' in installed.service, false)

    await assert.rejects(
      store.patchService('config-test', { enabled: true }),
      (error: unknown) =>
        error instanceof TriggerServiceValidationError &&
        error.message.includes('agent 为必填项') &&
        error.message.includes('endpoint 为必填项'),
    )

    const first = await store.patchService('config-test', {
      config: { agent: 'agent-1', endpoint: 'https://one.example', timeoutSeconds: 10 },
    })
    assert.equal(first.configRevision, 2)
    assert.equal(first.config['agent'], 'agent-1')
    assert.equal(first.rollbackConfig?.['endpoint'], undefined)
    assert.equal('bindings' in first, false)

    const second = await store.patchService('config-test', {
      config: { agent: 'agent-2', endpoint: 'https://two.example', timeoutSeconds: 20 },
    })
    assert.equal(second.configRevision, 3)
    assert.equal(second.rollbackConfig?.['agent'], 'agent-1')

    const rolledBack = await store.patchService('config-test', { rollback: true })
    assert.equal(rolledBack.configRevision, 4)
    assert.equal(rolledBack.config['agent'], 'agent-1')
    assert.equal(rolledBack.config['endpoint'], 'https://one.example')
    assert.equal(rolledBack.rollbackConfig?.['agent'], 'agent-2')

    const enabled = await store.patchService('config-test', { enabled: true })
    assert.equal(enabled.enabled, true)
  } finally {
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})

test('taskKey 任务关联独立持久化，超过投递记录保留上限后仍然存在', async () => {
  const dataDir = await makeTempDir('trigger-service-task-links')
  const packageDir = await makeTempDir('trigger-service-task-links-package')
  try {
    await writePackage(packageDir)
    const store = new TriggerServiceStore(dataDir)
    await store.init()
    await store.installPackage(packageDir)
    await store.saveTaskLink('config-test', {
      workspaceId: 'workspace-1',
      taskKey: 'github:acme/app:pr:42',
      issueId: 'issue-42',
      workDir: process.platform === 'win32' ? 'C:\\work' : '/workspace/app',
      createdAt: 1,
      updatedAt: 1,
    })
    for (let index = 0; index < 205; index += 1) {
      const delivery = await store.appendDelivery({
        serviceId: 'config-test',
        idempotencyKey: `request-${index}`,
        agentId: 'agent-1',
        agentName: '助手',
        request: {
          requestId: `request-${index}`,
          occurredAt: '2026-12-29T10:00:00.000Z',
          taskKey: 'github:acme/app:pr:42',
          title: `事件 ${index}`,
          task: '处理事件。',
          execution: { agentId: 'agent-1' },
        },
      })
      await store.updateDelivery('config-test', delivery.id, {
        state: 'accepted',
        queueReason: null,
      })
    }
    assert.equal(store.listDeliveries('config-test').length, 200)

    const reloaded = new TriggerServiceStore(dataDir)
    await reloaded.init()
    assert.deepEqual(reloaded.getTaskLink('config-test', 'workspace-1', 'github:acme/app:pr:42'), {
      workspaceId: 'workspace-1',
      taskKey: 'github:acme/app:pr:42',
      issueId: 'issue-42',
      workDir: process.platform === 'win32' ? 'C:\\work' : '/workspace/app',
      createdAt: 1,
      updatedAt: 1,
    })
  } finally {
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})

test('旧实验版服务保持可见但停用，重新生成协议 v1 服务包后完成替换', async () => {
  const dataDir = await makeTempDir('trigger-service-legacy')
  const packageDir = await makeTempDir('trigger-service-legacy-package')
  try {
    const legacyDir = join(dataDir, 'trigger-services', 'legacy-service')
    await mkdir(join(legacyDir, 'package'), { recursive: true })
    await writeFile(join(legacyDir, 'service.json'), JSON.stringify({
      id: 'legacy-service',
      manifest: {
        schemaVersion: 4,
        id: 'legacy-service',
        name: '旧版服务',
        version: '1.0.0',
        description: '旧实验协议。',
        configSchema: 'config.schema.json',
        runtime: 'node',
        permissions: { network: [], secrets: [], filesystem: 'service-data' },
      },
      schema: { type: 'object', properties: { endpoint: { type: 'string' } } },
      installedAt: 1,
      updatedAt: 1,
      enabled: true,
      configRevision: 1,
    }), 'utf8')
    await writeFile(join(legacyDir, 'config.json'), JSON.stringify({ endpoint: 'https://old.example' }), 'utf8')

    const store = new TriggerServiceStore(dataDir)
    await store.init()
    const legacy = store.get('legacy-service')
    assert.ok(legacy)
    assert.equal(legacy.enabled, false)
    assert.match(legacy.migrationError ?? '', /旧版触发服务/)
    assert.equal(legacy.protocolVersion, 1)
    await assert.rejects(
      store.patchService('legacy-service', { enabled: true }),
      (error: unknown) => error instanceof TriggerServiceValidationError && error.message.includes('旧版触发服务'),
    )

    await writePackage(packageDir, { id: 'legacy-service' })
    const replaced = await store.installPackage(packageDir, {
      enabled: false,
      config: { agent: 'agent-1', endpoint: 'https://new.example' },
    })
    assert.equal(replaced.installed, true)
    assert.equal(replaced.updated, true)
    assert.equal(replaced.service.migrationError, null)
    assert.equal(replaced.service.manifest.schemaVersion, 5)
    assert.equal(replaced.service.protocolVersion, 1)
    assert.equal(replaced.service.config['agent'], 'agent-1')
    const reloaded = new TriggerServiceStore(dataDir)
    await reloaded.init()
    assert.equal(reloaded.get('legacy-service')?.protocolVersion, 1)
  } finally {
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})

test('安装记录中的未来协议版本保持可见但不会按当前协议运行', async () => {
  const dataDir = await makeTempDir('trigger-service-future-protocol')
  try {
    const serviceDir = join(dataDir, 'trigger-services', 'future-service')
    await mkdir(join(serviceDir, 'package'), { recursive: true })
    await writeFile(join(serviceDir, 'service.json'), JSON.stringify({
      id: 'future-service',
      protocolVersion: 2,
      manifest: {
        schemaVersion: 5,
        protocolVersion: 2,
        id: 'future-service',
        name: '未来协议服务',
        version: '1.0.0',
        description: '需要更新平台才能运行。',
        configSchema: 'config.schema.json',
        runtime: 'node',
        permissions: { network: [], secrets: [], filesystem: 'service-data' },
      },
      schema: { type: 'object', properties: {} },
      installedAt: 1,
      updatedAt: 1,
      enabled: true,
      configRevision: 1,
    }), 'utf8')
    await writeFile(join(serviceDir, 'config.json'), '{}\n', 'utf8')

    const store = new TriggerServiceStore(dataDir)
    await store.init()
    const future = store.get('future-service')
    assert.ok(future)
    assert.equal(future.enabled, false)
    assert.match(future.migrationError ?? '', /不支持触发服务协议版本 2/)
  } finally {
    await cleanup(dataDir)
  }
})

test('全部开启会先校验全部服务，失败时不会留下半开启状态', async () => {
  const dataDir = await makeTempDir('trigger-service-bulk-store')
  const invalidPackage = await makeTempDir('trigger-service-bulk-invalid')
  const validPackage = await makeTempDir('trigger-service-bulk-valid')
  try {
    await writePackage(invalidPackage)
    await writePackage(validPackage, { id: 'config-valid', defaultEndpoint: true, defaultAgent: true })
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
      config: { agent: 'agent-1', endpoint: 'https://ready.example', timeoutSeconds: 10 },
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
      config: { agent: 'agent-1', endpoint: 'https://keep.example', timeoutSeconds: 10 },
      enabled: true,
    })

    await writePackage(packageDir, { version: '2.0.0' })
    const updated = await store.installPackage(packageDir, {}, { replace: true })
    assert.equal(updated.updated, true)
    assert.equal(updated.installed, false)
    assert.equal(updated.service.manifest.version, '2.0.0')
    assert.equal(updated.service.enabled, true)
    assert.equal(updated.service.config['agent'], 'agent-1')
    assert.equal(updated.service.config['endpoint'], 'https://keep.example')
  } finally {
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})
