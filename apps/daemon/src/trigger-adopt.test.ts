import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

async function writeServiceDraft(
  workDir: string,
  dir: string,
  options: { manifest?: Record<string, unknown>; entry?: boolean } = {},
): Promise<void> {
  const root = join(workDir, 'trigger-draft', dir)
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(
    join(root, 'manifest.json'),
    JSON.stringify(options.manifest ?? {
      schemaVersion: 2,
      id: 'daily-check',
      name: '每日巡检',
      version: '1.0.0',
      description: '每天检查需要处理的业务。',
      configSchema: 'config.schema.json',
      permissions: { network: ['example.com'], secrets: ['CHECK_TOKEN'], filesystem: 'service-data' },
      executors: [{ key: 'daily-executor', name: '每日执行者', description: '执行每日巡检。' }],
      triggers: [{ key: 'due', name: '到达检查时间', description: '每天提交一次检查。', executor: 'daily-executor' }],
    }),
    'utf8',
  )
  await writeFile(
    join(root, 'config.schema.json'),
    JSON.stringify({
      type: 'object',
      additionalProperties: false,
      required: ['endpoint'],
      properties: {
        endpoint: { type: 'string', title: '检查地址', default: 'https://example.com' },
      },
    }),
    'utf8',
  )
  if (options.entry !== false) {
    await writeFile(join(root, 'src', 'index.mjs'), '// service\n', 'utf8')
  }
}

describe('平台管理者触发服务候选：预检与安装', () => {
  test('合法服务包可安装为停用并暴露 manifest 声明的执行者槽位，非平台管理者与坏包不能安装', async () => {
    const dataDir = await makeTempDir('trigger-adopt')
    const workRoot = await makeTempDir('trigger-adopt-work')
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: {
        key: 'generic',
        protocol: 'stream-json',
        rejectDetectable: false,
        async probe() {
          return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
        },
        async execute() {
          return { async *[Symbol.asyncIterator]() {}, sessionId: null, exitCode: 0 }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
        agents: Array<{ id: string; name: string }>
      }
      const manager = agents.agents.find((agent) => agent.name === '平台管理者')
      const assistant = agents.agents.find((agent) => agent.name === '助手')
      assert.ok(manager, '启动后应当存在平台管理者')
      assert.ok(assistant, '启动后应当存在助手')

      const created = (await (
        await fetch(`${daemon.url}/api/conversations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agentId: manager.id, text: '' }),
        })
      ).json()) as { conversation: { id: string; workDir: string | null } }
      const conversationId = created.conversation.id
      const workDir = created.conversation.workDir
      assert.ok(workDir, '对话应当有工作目录')

      await writeServiceDraft(workDir, 'daily')
      const detail = (await (
        await fetch(`${daemon.url}/api/conversations/${conversationId}`)
      ).json()) as Record<string, unknown>
      assert.equal('triggerCandidates' in detail, false)
      const candidates = ((await (
        await fetch(`${daemon.url}/api/conversations/${conversationId}/trigger-candidates`)
      ).json()) as { candidates: Array<Record<string, unknown>> }).candidates
      assert.equal(candidates.length, 1)
      assert.equal(candidates[0]?.['dir'], 'daily')
      assert.equal(candidates[0]?.['id'], 'daily-check')
      assert.equal(candidates[0]?.['enabled'], false)
      assert.equal((candidates[0]?.['executors'] as unknown[] | undefined)?.length, 1)
      assert.equal('draft' in candidates[0]!, false, '候选视图不暴露内部草稿')

      const adopt = await fetch(
        `${daemon.url}/api/conversations/${conversationId}/trigger-adopt`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir: 'daily' }),
        },
      )
      const adoptBody = await adopt.text()
      assert.equal(adopt.status, 201, adoptBody)
      const installed = JSON.parse(adoptBody) as {
        service: {
          id: string
          enabled: boolean
          bindings: unknown[]
          triggers: Array<{ key: string; bindingId: string | null }>
          config: Record<string, unknown>
        }
      }
      assert.equal(installed.service.id, 'daily-check')
      assert.equal(installed.service.enabled, false)
      assert.deepEqual(installed.service.bindings, [{
        id: 'daily-executor',
        name: '每日执行者',
        agentId: '',
        workDir: '',
        enabled: false,
      }])
      assert.equal(installed.service.triggers[0]?.bindingId, 'daily-executor')
      assert.equal(installed.service.config['endpoint'], 'https://example.com')

      const listed = (await (await fetch(`${daemon.url}/api/trigger-services`)).json()) as {
        services: Array<{ id: string; enabled: boolean }>
      }
      assert.equal(listed.services.find((service) => service.id === 'daily-check')?.enabled, false)

      const updated = await fetch(
        `${daemon.url}/api/conversations/${conversationId}/trigger-adopt`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir: 'daily' }),
        },
      )
      const updatedBody = (await updated.json()) as { updated?: boolean; service?: { id: string } }
      assert.equal(updated.status, 200)
      assert.equal(updatedBody.updated, true)
      assert.equal(updatedBody.service?.id, 'daily-check')

      const other = (await (
        await fetch(`${daemon.url}/api/conversations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agentId: assistant.id, text: '' }),
        })
      ).json()) as { conversation: { id: string } }
      const denied = await fetch(
        `${daemon.url}/api/conversations/${other.conversation.id}/trigger-adopt`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir: 'daily' }),
        },
      )
      assert.equal(denied.status, 400)
      assert.equal(((await denied.json()) as { code?: string }).code, 'trigger_adopt_not_manager')

      await writeServiceDraft(workDir, 'bad', {
        manifest: {
          schemaVersion: 1,
          id: 'bad',
          name: '坏服务',
          version: '1.0.0',
          description: '不能指定执行者。',
          configSchema: 'config.schema.json',
          permissions: [],
          triggers: [{ key: 'due', name: '到点', description: '触发。' }],
          executorId: 'agent-1',
        },
      })
      const invalid = await fetch(
        `${daemon.url}/api/conversations/${conversationId}/trigger-adopt`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir: 'bad' }),
        },
      )
      assert.equal(invalid.status, 400)
      const invalidBody = (await invalid.json()) as {
        code?: string
        problems?: Array<{ message: string }>
      }
      assert.equal(invalidBody.code, 'trigger_candidate_invalid')
      assert.ok(invalidBody.problems?.some((problem) => problem.message.includes('不支持字段')))

      const afterInvalid = (await (await fetch(`${daemon.url}/api/trigger-services`)).json()) as {
        services: Array<{ id: string }>
      }
      assert.equal(afterInvalid.services.some((service) => service.id === 'bad'), false)
    } finally {
      await daemon.close()
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })
})
