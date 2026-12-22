import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FileStore } from '@agentdeck/store-file'
import { wsId } from '@agentdeck/domain/testing'
import type { Agent } from '@agentdeck/protocol'
import {
  ensureBuiltinAgentMaker,
  ensureBuiltinAgents,
  ensureBuiltinDrafter,
  ensureBuiltinWorkflowMaker,
} from './builtin-drafter.ts'
import { retireLegacyGeneratorAgents } from './legacy-generators.ts'
import { loadSlotTable } from './platform-slots.ts'
import { ensureTestWorkspace } from './testing/test-workspace.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

async function withStore(run: (store: FileStore, workspaceId: ReturnType<typeof wsId>) => Promise<void>) {
  const dir = await makeTempDir('legacy-generators')
  const store = await FileStore.open({ dataDir: dir, fsync: false })
  const workspaceId = wsId('ws-legacy-generators')
  await ensureTestWorkspace(store, workspaceId)
  try {
    await run(store, workspaceId)
  } finally {
    await store.close()
    await cleanup(dir)
  }
}

describe('retireLegacyGeneratorAgents', () => {
  test('删除已并入平台管理者的三个内置生成器，并清掉对应槽位', async () => {
    await withStore(async (store, workspaceId) => {
      await ensureBuiltinAgents(store, workspaceId)
      await ensureBuiltinDrafter(store, workspaceId)
      await ensureBuiltinAgentMaker(store, workspaceId)
      await ensureBuiltinWorkflowMaker(store, workspaceId)

      const manager = (await store.listAgents(workspaceId)).find((a) => a.name === '平台管理者')!
      await store.insertAgent({
        ...manager,
        id: 'user-with-retired-name' as Agent['id'],
        name: '智能体生成者',
        owner: 'user',
        entries: ['chat'],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })

      const first = await retireLegacyGeneratorAgents(store, workspaceId)
      assert.deepEqual(
        first.removed.map((item) => item.name).sort(),
        ['技能生成者', '智能体生成者', '编排生成者'].sort(),
      )

      const agents = await store.listAgents(workspaceId)
      assert.deepEqual(
        agents
          .filter((a) => a.owner === 'platform')
          .map((a) => a.name)
          .sort(),
        ['助手', '平台管理者', '记忆整理者'].sort(),
      )
      assert.equal(
        agents.some((a) => a.id === 'user-with-retired-name' && a.owner === 'user'),
        true,
        '同名的用户自建智能体不能被顺手删掉',
      )
      assert.deepEqual(Object.keys(await loadSlotTable(store, workspaceId)).sort(), [
        'assistant',
        'memory-tidy',
        'platform-manager',
      ])

      const again = await retireLegacyGeneratorAgents(store, workspaceId)
      assert.deepEqual(again.removed, [], '第二次运行应为空操作')
    })
  })

  test('平台管理者不存在时不删除旧生成器', async () => {
    await withStore(async (store, workspaceId) => {
      await ensureBuiltinDrafter(store, workspaceId)
      const before = (await store.listAgents(workspaceId)).length

      const result = await retireLegacyGeneratorAgents(store, workspaceId)

      assert.deepEqual(result.removed, [])
      assert.equal((await store.listAgents(workspaceId)).length, before)
    })
  })
})
