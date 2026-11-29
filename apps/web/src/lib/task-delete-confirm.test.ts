import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { renderText, webText } from '@agentdeck/i18n'
import { taskDeleteConfirmMessage } from './task-delete-confirm.ts'
import type { DeletePreview, WorkDirPlanView } from './delete-preview.ts'

/**
 * **删任务的确认框说什么**（D383）。
 *
 * 使用者报的原话：「我要删除任务 01M8JDEJPD7652MVC39E9KJM53，提示『…平台分配的工作目录
 * （~/agentdeck-workspace/issue-<任务 id>/）里…』，有问题吧，这个目录是其他任务复用的哟」。
 *
 * 查实：那条任务唯一一条 run 的 workDir 是 `issue-01M7B0CA…`——**另一个任务的**自动目录，
 * 还被另外 7 条 run 共用。写死的那句文案两处都错：把"别人的目录"说成"它的"，
 * 又不提"被占着"这件事（而那种情况下平台应当什么都不动）。
 *
 * 所以这里钉的就是那个场景 + 另外两种结局（有产出 / 没产出），以及"拿不到预告不猜"。
 * 断言落在**渲染出来的中文**上：词条写坏了、顺序搞错了（先报产出、后报共用）这里会红。
 */
const t: Parameters<typeof taskDeleteConfirmMessage>[0] = (key, params) =>
  renderText(webText, key, 'zh', params)

function plan(overrides: Partial<WorkDirPlanView> = {}): WorkDirPlanView {
  return {
    workDir: '/Users/ling/agentdeck-workspace/issue-01M7B0CAMN4HNPHGQCPD2QD1JA',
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

describe('删任务确认框：按真实结果说话', () => {
  test('★★★ 目录是**别的任务**的、还被用着 ⇒ 点名 + 承诺不动（使用者报的那一次）', () => {
    const message = taskDeleteConfirmMessage(
      t,
      preview(
        plan({
          sharedWith: [{ id: 'i-owner', title: 'LLM 应用与 Agentic 系统 - 13' }],
          willRemoveDir: false,
        }),
      ),
    )
    assert.ok(message.includes('删除后，这条任务的执行记录'), '先说删什么（基础那句还在）')
    assert.ok(message.includes('还被「LLM 应用与 Agentic 系统 - 13」用作工作目录'), message)
    assert.ok(message.includes('不会动它'), message)
    assert.ok(message.includes('issue-01M7B0CAMN4HNPHGQCPD2QD1JA'), '要说是哪个目录，不是"issue-<任务 id>"')
    // ⚠️ 基础那句里有「执行记录会一起删掉」——所以这里钉的是**目录**那一句的措辞
    assert.ok(!message.includes('删完这个目录也一起删掉'), '★ 不许说会删目录——它根本不删')
    assert.ok(!message.includes('issue-<任务 id>'), '★ 写死的那种说法必须消失')
  })

  test('★★ 自己的目录、没有产出 ⇒ 说清"连目录一起删"', () => {
    const message = taskDeleteConfirmMessage(t, preview(plan()))
    assert.ok(message.includes('没有任何产出'), message)
    assert.ok(message.includes('删完这个目录也一起删掉'), message)
  })

  test('★★ 自己的目录、有产出 ⇒ 说清"几项保留、目录留着"', () => {
    const message = taskDeleteConfirmMessage(
      t,
      preview(plan({ willRemoveDir: false, outputs: ['doc/agent.md'] })),
    )
    assert.ok(message.includes('1 项产出保留'), message)
    assert.ok(message.includes('目录留着'), message)
    assert.ok(!message.includes('删完这个目录也一起删掉'), message)
  })

  test('★ 自己指定的目录 ⇒ 不会被删', () => {
    const message = taskDeleteConfirmMessage(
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
  })

  test('★ 拿不到预告 ⇒ 只说不承诺的那句（不猜"会删/不会删"）', () => {
    const message = taskDeleteConfirmMessage(t, null)
    assert.ok(message.includes('你的产出保留'), message)
    assert.ok(!message.includes('删完这个目录也一起删掉'), message)
    assert.ok(!message.includes('目录留着'), message)
  })
})
