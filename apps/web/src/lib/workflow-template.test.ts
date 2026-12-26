import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { extractAgentSlots, replaceAgentSlot } from './workflow-template.ts'

describe('workflow-template agent slots', () => {
  test('只提取 agent() 的实际调用，忽略注释、gate 与普通字符串', () => {
    const code = `
      // 把 agent('注释里的名字') 换成真实智能体
      const note = "agent('字符串里的名字')"
      const first = agent('数据员')
      const review = agent("代码审查员", judge, { resume: false })
      await gate('gate 里的文本')
      await first.run('再次使用 agent(\\'数据员\\') 不是调用')
      const last = agent('数据员')
    `
    assert.deepEqual(extractAgentSlots(code), ['数据员', '代码审查员'])
  })

  test('替换同一槽位的全部调用，保留引号与其它调用', () => {
    const code = `
      const a = agent('记录员')
      const b = agent("记录员")
      const c = agent('数据员')
      await gate('记录员')
    `
    assert.equal(
      replaceAgentSlot(code, '记录员', '我的记录员'),
      `
      const a = agent('我的记录员')
      const b = agent("我的记录员")
      const c = agent('数据员')
      await gate('记录员')
    `,
    )
  })

  test('所选名字含引号或反斜杠时仍生成合法字符串字面量', () => {
    assert.equal(
      replaceAgentSlot("agent('记录员')", '记录员', String.raw`a'b\c`),
      String.raw`agent('a\'b\\c')`,
    )
  })
})
