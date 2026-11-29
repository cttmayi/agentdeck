import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { renderText, webText } from '@agentdeck/i18n'
import { deleteConfirmMessage, type DeletePreview, type WorkDirPlanView } from './chat-delete-confirm.ts'

/**
 * **删对话的确认框说什么**（D375）。
 *
 * 使用者报的是：「我点删除对话，为什么提示我会删除。我明明在另外一个对话中引用了此目录」。
 * 根因是那句话是个**条件句**（"没有产出就把目录一起删掉"），而条件句在真要删的那一刻
 * 等于什么都没说——人不知道自己这一次的目录会怎样，于是要么白怕一次，要么以为没事、
 * 结果目录没了。
 *
 * 所以这组判据钉的是**四种真实结果各自对应哪句话**，外加"拿不到预告时不许猜"：
 *
 *   ① 别的对话在用 ⇒ 说清是谁、且承诺"不会动它"；
 *   ② 没有产出 ⇒ 说清"连目录一起删"；
 *   ③ 有产出 ⇒ 说清"几项保留、目录留着"；
 *   ④ 自己指定的 ⇒ 说清"不会被删"；
 *   ⑤ 拿不到预告 ⇒ 只说不承诺的那句（**不出现"会删掉"**）。
 *
 * ⚠️ 断言落在**渲染出来的中文**上，不只是键名：词条写坏了（比如 {name} 丢了、
 *    或者句子又变回条件句）这里会红。
 */
const t: Parameters<typeof deleteConfirmMessage>[0] = (key, params) =>
  renderText(webText, key, 'zh', params)

function plan(overrides: Partial<WorkDirPlanView> = {}): WorkDirPlanView {
  return {
    workDir: '/Users/ling/agentdeck-workspace/chat-01M8K2GYJ6X50YP9H4Q1RRZEC2',
    exists: true,
    auto: true,
    sharedWith: [],
    platformPaths: ['.agentdeck'],
    outputs: [],
    willRemoveDir: true,
    skipped: null,
    ...overrides,
  }
}

const preview = (...plans: WorkDirPlanView[]): DeletePreview => ({ auto: true, plans })

describe('删对话确认框：按真实结果说话', () => {
  test('★★★ 别的对话把它当 workDir ⇒ 点名 + 承诺不动它（使用者报的那一次）', () => {
    const message = deleteConfirmMessage(
      t,
      preview(plan({ sharedWith: [{ id: 'conv-b', title: '引用它的' }], willRemoveDir: false })),
    )
    assert.ok(message.includes('还被「引用它的」用作工作目录'), message)
    assert.ok(message.includes('不会动它'), message)
    assert.ok(message.includes('chat-01M8K2GYJ6X50YP9H4Q1RRZEC2'), '要说是哪个目录')
    assert.ok(!message.includes('一起删掉'), '★ 不许再说"会删掉"——它根本不删')
  })

  test('★★ 没有产出 ⇒ 说清"连目录一起删"', () => {
    const message = deleteConfirmMessage(t, preview(plan()))
    assert.ok(message.includes('没有任何产出'), message)
    assert.ok(message.includes('一起删掉'), message)
  })

  test('★★ 有产出 ⇒ 说清"几项保留、目录留着"', () => {
    const message = deleteConfirmMessage(
      t,
      preview(plan({ willRemoveDir: false, outputs: ['index.html', 'src'] })),
    )
    assert.ok(message.includes('2 项产出保留'), message)
    assert.ok(message.includes('目录留着'), message)
    assert.ok(!message.includes('一起删掉'), message)
  })

  test('★★ 自己指定的目录 ⇒ 不承诺删、明确说不动', () => {
    const message = deleteConfirmMessage(
      t,
      preview(
        plan({
          auto: false,
          willRemoveDir: false,
          outputs: [],
          skipped: '使用者指定的工作目录，原样不动',
        }),
      ),
    )
    assert.ok(message.includes('是你自己指定的'), message)
    assert.ok(message.includes('不会被删'), message)
  })

  test('★ 目录不存在 ⇒ 说"目前不存在"（不是"会被删"）', () => {
    const message = deleteConfirmMessage(
      t,
      preview(plan({ exists: false, willRemoveDir: false, skipped: '目录不存在' })),
    )
    assert.ok(message.includes('目前不存在'), message)
    assert.ok(!message.includes('一起删掉'), message)
  })

  test('★ 拿不到预告 ⇒ 只说不承诺的那句（不猜"会删/不会删")', () => {
    const message = deleteConfirmMessage(t, null)
    assert.ok(message.includes('你的产出保留'), message)
    assert.ok(!message.includes('一起删掉'), message)
    assert.ok(!message.includes('目录留着'), message)
  })
})
