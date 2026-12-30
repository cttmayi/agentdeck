import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Agent } from './api.ts'
import {
  hasPlatformManagerDraftIntent,
  isPlatformManagerAgent,
  platformDesignTargetLabelKey,
  platformManagerAgentId,
  platformManagerDraftIntent,
  platformManagerPlaceholderKey,
  resetPlatformManagerDraftIntent,
  setPlatformManagerDraftIntent,
  takePlatformManagerDraftIntent,
} from './platform-manager.ts'

function agent(id: string, patch: Partial<Agent> = {}): Agent {
  return { id, name: id, skillIds: [], ...patch } as unknown as Agent
}

describe('平台管理者入口', () => {
  test('四类设计目标共用一套名称与输入提示', () => {
    assert.equal(platformDesignTargetLabelKey('skill'), 'chat.platformManager.targetSkill')
    assert.equal(platformDesignTargetLabelKey('agent'), 'chat.platformManager.targetAgent')
    assert.equal(platformDesignTargetLabelKey('workflow'), 'chat.platformManager.targetWorkflow')
    assert.equal(platformDesignTargetLabelKey('trigger'), 'chat.platformManager.targetTrigger')
    assert.equal(
      platformManagerPlaceholderKey(null),
      'chat.platformManager.placeholderAny',
    )
    assert.equal(
      platformManagerPlaceholderKey('trigger'),
      'chat.platformManager.placeholderTrigger',
    )
  })

  test('入口意图携带设计目标，并且只消费一次', () => {
    resetPlatformManagerDraftIntent()
    setPlatformManagerDraftIntent('trigger')
    assert.equal(hasPlatformManagerDraftIntent(), true)
    assert.deepEqual(takePlatformManagerDraftIntent(), { target: 'trigger' })
    assert.equal(hasPlatformManagerDraftIntent(), false)
    assert.equal(takePlatformManagerDraftIntent(), null)
  })

  test('常驻聊天页订阅意图变化，重复点击聊天页入口也能再次进入起草态', () => {
    resetPlatformManagerDraftIntent()
    const seen: Array<{ target: string | null } | null> = []
    const unsubscribe = platformManagerDraftIntent.subscribe((intent) => {
      seen.push(intent)
    })
    setPlatformManagerDraftIntent()
    setPlatformManagerDraftIntent('trigger')
    resetPlatformManagerDraftIntent()
    unsubscribe()

    assert.deepEqual(seen, [null, { target: null }, { target: 'trigger' }, null])
  })

  test('聊天页入口没有指定目标时仍会进入平台管理者新建态', () => {
    resetPlatformManagerDraftIntent()
    setPlatformManagerDraftIntent()
    assert.equal(hasPlatformManagerDraftIntent(), true)
    assert.deepEqual(takePlatformManagerDraftIntent(), { target: null })
  })

  test('AI 编辑意图携带存储目录与临时会话标记', () => {
    resetPlatformManagerDraftIntent()
    setPlatformManagerDraftIntent('agent', {
      workDir: '/tmp/agents/a1',
      ephemeral: true,
    })
    assert.deepEqual(takePlatformManagerDraftIntent(), {
      target: 'agent',
      workDir: '/tmp/agents/a1',
      ephemeral: true,
    })
  })

  test('优先按新槽位识别平台管理者，老 daemon 缺槽位时回退岗位字段', () => {
    const manager = agent('manager', { slot: 'platform-manager', owner: 'platform' })
    const legacy = agent('legacy', { builtin: true, builtinKind: 'platform-manager' })
    const wrongSlot = agent('wrong', { slot: 'drafter', builtinKind: 'platform-manager' })
    assert.equal(isPlatformManagerAgent(manager), true)
    assert.equal(isPlatformManagerAgent(legacy), true)
    assert.equal(isPlatformManagerAgent(wrongSlot), false)
    assert.equal(platformManagerAgentId([wrongSlot, legacy, manager]), 'legacy')
  })
})
