/**
 * 任务列表分组纯函数的单测（2026-11，使用者拍板 demo v3）。
 *
 * 探针量界面交互；**分组/排序规则在这里钉死**：
 * · 同一来源实体一组（类型 + id 作为组键）、手动（无 source）一组；
 * · 组间按组内最新任务时间倒排，**手动组参与排序**（不固定压底）；
 * · 组内保持传入顺序（不重排）；
 * · `source` 缺失（老数据 = undefined）与 `null` 一样归「手动创建」。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultGroupOpen,
  groupTasks,
  MANUAL_GROUP_KEY,
  RECENT_WINDOW_MS,
  splitByAge,
} from './task-groups.ts'
import type { Issue } from '../lib/api.ts'

function item(
  id: string,
  createdAt: number,
  source: Issue['source'],
): { issue: Pick<Issue, 'id' | 'source' | 'createdAt'> } {
  return { issue: { id, source, createdAt } }
}

describe('task-groups', () => {
  it('同一定时任务的任务归一组，手动（无来源）归「手动创建」', () => {
    const groups = groupTasks(
      [
        item('a', 3, { kind: 'schedule', scheduleId: 's1', scheduleName: '每日巡检' }),
        item('b', 2, null),
        item('c', 1, { kind: 'schedule', scheduleId: 's1', scheduleName: '每日巡检' }),
        item('d', 0, undefined as unknown as Issue['source']), // 老数据缺键
      ],
      '手动创建',
    )
    assert.equal(groups.length, 2)
    const s1 = groups.find((g) => g.key === 'schedule:s1')
    assert.ok(s1)
    assert.equal(s1.name, '每日巡检')
    assert.deepEqual(s1.items.map((x) => x.issue.id), ['a', 'c']) // 组内保持传入顺序
    const manual = groups.find((g) => g.key === MANUAL_GROUP_KEY)
    assert.ok(manual)
    assert.equal(manual.name, '手动创建')
    assert.deepEqual(manual.items.map((x) => x.issue.id), ['b', 'd']) // undefined 也归手动
  })

  it('组间按组内最新任务时间倒排，手动组参与排序（不固定压底）', () => {
    // 手动组有最新任务（13:42）→ 排第一；每日巡检最新（09:00）→ 第二
    const groups = groupTasks(
      [
        item('sched-new', 900, { kind: 'schedule', scheduleId: 's1', scheduleName: '每日巡检' }),
        item('sched-old', 100, { kind: 'schedule', scheduleId: 's1', scheduleName: '每日巡检' }),
        item('manual-new', 1300, null),
        item('manual-old', 800, null),
        item('other', 500, { kind: 'schedule', scheduleId: 's2', scheduleName: '周报' }),
      ],
      '手动创建',
    )
    assert.deepEqual(
      groups.map((g) => g.key),
      [MANUAL_GROUP_KEY, 'schedule:s1', 'schedule:s2'], // 手动组最新（1300）→ 每日巡检（900）→ 周报（500）
    )
    assert.equal(groups[0]?.latest, 1300)
    assert.equal(groups[1]?.latest, 900)
  })

  it('编排任务按编排分组（组头 = 编排名）', () => {
    const groups = groupTasks(
      [
        item('w1', 7, { kind: 'workflow', workflowId: 'wf1', workflowName: '日报流水线' }),
        item('m', 5, null),
        item('w2', 3, { kind: 'workflow', workflowId: 'wf1', workflowName: '日报流水线' }),
      ],
      '手动创建',
    )
    assert.equal(groups.length, 2)
    const wf = groups.find((g) => g.key === 'workflow:wf1')
    assert.ok(wf)
    assert.equal(wf.name, '日报流水线')
    assert.deepEqual(wf.items.map((x) => x.issue.id), ['w1', 'w2'])
    const manual = groups.find((g) => g.key === MANUAL_GROUP_KEY)
    assert.ok(manual)
    assert.deepEqual(manual.items.map((x) => x.issue.id), ['m'])
  })

  it('目录、Webhook、定时和编排即使 id 相同也各成一组', () => {
    const groups = groupTasks(
      [
        item('dir', 40, { kind: 'directory', triggerId: 'same', triggerName: '收件目录' }),
        item('hook', 30, { kind: 'webhook', triggerId: 'same', triggerName: '客户端接入' }),
        item('sched', 20, { kind: 'schedule', scheduleId: 'same', scheduleName: '每日巡检' }),
        item('wf', 10, { kind: 'workflow', workflowId: 'same', workflowName: '日报流水线' }),
      ],
      '手动创建',
    )
    assert.deepEqual(
      groups.map((group) => [group.key, group.name]),
      [
        ['directory:same', '收件目录'],
        ['webhook:same', '客户端接入'],
        ['schedule:same', '每日巡检'],
        ['workflow:same', '日报流水线'],
      ],
    )
  })

  it('空列表 → 空组', () => {
    assert.deepEqual(groupTasks([], '手动创建'), [])
  })
})

it('★★ splitByAge：组内按 3 天切成"一级（最近）/ 二级（更早）"，边界含 3 天整', () => {
  /**
   * D458（使用者："3 天内有任务在第一级展开中，超过 3 天的在第二级展开中"）。
   * 这条纯函数是两级展开的全部判据——界面只负责"一级摊开、二级收在卡片里"。
   */
  const now = 1_700_000_000_000
  const mk = (id: string, agoMs: number) => ({
    issue: { id, createdAt: now - agoMs },
  })
  const items = [
    mk('a', 0),                     // 刚刚
    mk('b', RECENT_WINDOW_MS),      // 恰好 3 天整 —— 一级（边界含）
    mk('c', RECENT_WINDOW_MS + 1),  // 3 天多 1ms —— 二级
    mk('d', 30 * 24 * 3600_000),    // 30 天前
  ]
  const { recent, older } = splitByAge(items, now)
  assert.deepEqual(
    recent.map((x) => x.issue.id),
    ['a', 'b'],
    '3 天内（含恰好 3 天）算一级',
  )
  assert.deepEqual(
    older.map((x) => x.issue.id),
    ['c', 'd'],
    '超过 3 天算二级',
  )
  // 组内顺序不变（调用方已按时间倒序排好，这里不许重排）
  assert.deepEqual([...recent, ...older].map((x) => x.issue.id), ['a', 'b', 'c', 'd'])
})

it('★ splitByAge：全部是新的 ⇒ 二级为空；全部是旧的 ⇒ 一级为空（不外泄假行）', () => {
  const now = 1_700_000_000_000
  const fresh = [{ issue: { createdAt: now - 1000 } }, { issue: { createdAt: now } }]
  const stale = [{ issue: { createdAt: now - 90 * 24 * 3600_000 } }]
  assert.equal(splitByAge(fresh, now).older.length, 0)
  assert.equal(splitByAge(stale, now).recent.length, 0)
})

it('★★ defaultGroupOpen：一级有内容才默认展开（D459，全是老任务的组默认收拢）', () => {
  /**
   * 使用者："默认进入页面展开第一级，但如果第一级没有内容，默认不展开"。
   * 这条是那条规则的**唯一判据**——界面只拿它当"用户没点过时的初始态"。
   */
  const now = 1_700_000_000_000
  const old = { issue: { createdAt: now - 10 * 24 * 3600_000 } }
  const fresh = { issue: { createdAt: now - 3600_000 } }
  // 混合（哪怕只有一条新的）⇒ 展开
  assert.equal(defaultGroupOpen([old, fresh], now), true)
  // 全是新的 ⇒ 展开
  assert.equal(defaultGroupOpen([fresh], now), true)
  // 全是老的 ⇒ 收拢（展开会是一整片空，接着才是组底那张卡片）
  assert.equal(defaultGroupOpen([old], now), false)
})
