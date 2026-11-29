import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { renderText, webText } from '@agentdeck/i18n'
import { workDirUsageNote, type WorkDirUser } from './workdir-usage.ts'

/**
 * **"这个目录已经是谁的工作目录"**（D381）。
 *
 * 使用者昨天把它填成了另一个对话的目录，界面一个字都没说——直到删 A 的时候才发现
 * 那间屋是 B 的家。所以填的时候就要说出来，而且要说清**是谁**（"已被占用"没有
 * 名字等于没说：他得知道自己填的是哪条对话/哪个任务）。
 *
 * 断言落在**渲染出来的中文**上：句子写坏了（{title} 丢了、对象说错）这里会红。
 */
const t: Parameters<typeof workDirUsageNote>[0] = (key, params) =>
  renderText(webText, key, 'zh', params)

describe('工作目录占用提示', () => {
  test('★ 被一个对话占着 ⇒ 点名那条对话', () => {
    const user: WorkDirUser = { kind: 'conversation', id: 'c1', title: '你好' }
    assert.equal(workDirUsageNote(t, user), '这个目录已经是对话「你好」的工作目录。')
  })

  test('★ 被一个任务占着 ⇒ 说"任务"，不是"对话"（两件事的出口不一样）', () => {
    const user: WorkDirUser = { kind: 'issue', id: 'i1', title: '发布流程' }
    assert.equal(workDirUsageNote(t, user), '这个目录已经是任务「发布流程」的工作目录。')
  })

  test('★ 空标题 ⇒ "未命名"，不画一对空引号', () => {
    const user: WorkDirUser = { kind: 'conversation', id: 'c2', title: '   ' }
    assert.equal(workDirUsageNote(t, user), '这个目录已经是对话「未命名」的工作目录。')
  })
})
