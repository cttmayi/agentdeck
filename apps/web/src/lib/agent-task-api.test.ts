import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Agent } from './api.ts'
import { agentTaskApiState, buildAgentTaskApiExamples } from './agent-task-api.ts'

const baseAgent: Agent = {
  id: '01M8K2GYJ6X50YP9H4Q1RRZEC2',
  name: '代码审查员',
  instructions: '检查改动',
  workDir: null,
  skillIds: [],
  model: null,
  runtimeKey: 'default',
  reviewStandard: null,
  memoryEnabled: false,
}

describe('智能体详情 · 用代码发送任务', () => {
  test('有任务入口的智能体可调用', () => {
    assert.equal(agentTaskApiState({ ...baseAgent, entries: ['chat', 'task'] }), 'callable')
  })

  test('没有任务入口的自建智能体显示开启方法', () => {
    assert.equal(agentTaskApiState({ ...baseAgent, owner: 'user', entries: ['chat'] }), 'disabled')
  })

  test('没有任务入口的平台内置智能体显示不可调用', () => {
    assert.equal(
      agentTaskApiState({ ...baseAgent, owner: 'platform', entries: ['chat'] }),
      'platform',
    )
  })

  test('内置「助手」有任务入口时同样可调用', () => {
    assert.equal(
      agentTaskApiState({ ...baseAgent, owner: 'platform', entries: ['chat', 'task', 'workflow'] }),
      'callable',
    )
  })

  test('代码示例带入当前地址和智能体 ID', () => {
    const examples = buildAgentTaskApiExamples('http://127.0.0.1:4517', baseAgent.id)
    assert.match(examples.curl, /http:\/\/127\.0\.0\.1:4517\/api\/task/)
    assert.match(examples.curl, /01M8K2GYJ6X50YP9H4Q1RRZEC2/)
    assert.match(examples.javascript, /http:\/\/127\.0\.0\.1:4517\/api\/task/)
    assert.match(examples.javascript, /01M8K2GYJ6X50YP9H4Q1RRZEC2/)
  })
})
