import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

async function writeTriggerDraft(
  workDir: string,
  dir: string,
  value: Record<string, unknown>,
): Promise<void> {
  const base = join(workDir, 'trigger-draft', dir)
  await mkdir(base, { recursive: true })
  await writeFile(join(base, 'trigger.json'), JSON.stringify(value), 'utf8')
}

describe('平台管理者触发器候选：预检、采纳与停用', () => {
  test('合法草稿可采纳为停用触发器，非平台管理者与非法草稿都不能入库', async () => {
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

      await writeTriggerDraft(workDir, 'daily', {
        name: '每日巡检',
        enabled: true,
        source: { kind: 'schedule', cron: '0 9 * * *' },
        executorType: 'agent',
        executorId: assistant.id,
        titleTemplate: '{{name}} - {{time}}',
      })

      const detail = (await (
        await fetch(`${daemon.url}/api/conversations/${conversationId}`)
      ).json()) as Record<string, unknown>
      assert.equal('triggerCandidates' in detail, false)
      const candidates = ((await (
        await fetch(`${daemon.url}/api/conversations/${conversationId}/trigger-candidates`)
      ).json()) as {
        candidates: Array<Record<string, unknown>>
      }).candidates
      assert.equal(candidates.length, 1)
      assert.equal(candidates[0]?.['dir'], 'daily')
      assert.equal(candidates[0]?.['enabled'], false)
      assert.equal(candidates[0]?.['sourceKind'], 'schedule')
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
      const adopted = JSON.parse(adoptBody) as {
        schedule: {
          id: string
          name: string
          enabled: boolean
          sourceKind: string
          workDirMode: string
          titleTemplate: string | null
        }
      }
      assert.equal(adopted.schedule.name, '每日巡检')
      assert.equal(adopted.schedule.enabled, false, '草稿里的 enabled 必须被忽略')
      assert.equal(adopted.schedule.sourceKind, 'schedule')
      assert.equal(adopted.schedule.workDirMode, 'auto')
      assert.equal(adopted.schedule.titleTemplate, '{{name}} - {{time}}')

      const listed = (await (await fetch(`${daemon.url}/api/triggers`)).json()) as {
        items: Array<{ id: string; name: string; enabled: boolean }>
      }
      const saved = listed.items.find((item) => item.id === adopted.schedule.id)
      assert.ok(saved, '采纳后的触发器应出现在触发器列表')
      assert.equal(saved.name, '每日巡检')
      assert.equal(saved.enabled, false)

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

      await writeTriggerDraft(workDir, 'bad', {
        name: '坏草稿',
        source: { kind: 'webhook', secretEnv: 'super-secret-value' },
        executorType: 'agent',
        executorId: assistant.id,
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
      assert.ok(
        invalidBody.problems?.some((problem) => problem.message.includes('只能写环境变量名')),
      )

      const afterInvalid = (await (await fetch(`${daemon.url}/api/triggers`)).json()) as {
        items: Array<{ name: string }>
      }
      assert.equal(
        afterInvalid.items.filter((item) => item.name === '坏草稿').length,
        0,
        '非法草稿不能留下半条记录',
      )
    } finally {
      await daemon.close()
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })
})
