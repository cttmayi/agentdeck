import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FileStore } from '@agentdeck/store-file'
import { makeIssue, makeRun, wsId } from '@agentdeck/domain/testing'
import type { Schedule } from './schedules.ts'
import { RECONCILE_PLAN, reconcileStartup } from './startup-reconcile.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { ensureTestWorkspace } from './testing/test-workspace.ts'

/**
 * **启动对账**（2026-11，D149）。
 *
 * 这组判据钉三件事，每件都对应一次真实的、或几乎发生的故障：
 *
 *   ① **计划与实现一一对应**：`RECONCILE_PLAN` 里写了、实现里没有 = 死接口
 *      （用户点开日志以为做了，其实什么都没做——本仓库最怕的那一类）。
 *   ② **顺序是数据且真的被遵守**：`needs` 声明的依赖必须在前面。最要命的一条是
 *      "老字段清理 → `owner`/`entries` 写回"：反了会让清理"没东西可清"，日志里那句
 *      "清了谁"随之消失（这个顺序曾经真的写错过，`agent-legacy-cleanup.test.ts` 抓到）。
 *   ③ **跑一遍之后数据真的齐了**：内置成员都在、`owner`/`entries` 都写进了记录
 *      ——判据落在**库里的事实**上，不是"函数返回了一个好看的数组"。
 */

const WS = wsId('ws-reconcile')

async function withStore<T>(fn: (store: FileStore) => Promise<T>): Promise<T> {
  const dir = await makeTempDir('startup-reconcile')
  const store = await FileStore.open({ dataDir: dir, fsync: false })
  // ★ 2026-11（D154）：槽位表挂在工作区上（`Workspace.platformSlots`）⇒ 先有工作区
  await ensureTestWorkspace(store, WS)
  try {
    return await fn(store)
  } finally {
    await store.close()
    await cleanup(dir)
  }
}

describe('★ 计划本身：所有步骤都在，依赖都指向前面的步骤', () => {
  test('十步一个不少，id 不重复', () => {
    const ids = RECONCILE_PLAN.map((s) => s.id)
    assert.deepEqual(ids, [
      // ★ D281：旧 run 补结果摘要（功能不再依赖日志）——放最前，它只碰 store 与日志
      'run-outcome-backfill',
      'trigger-issue-sources',
      'memory-defaults',
      'builtin-agents',
      // ★ D288：随包技能对齐成技能生成者的独有技能（并退役库里的同名旧条目）
      'builtin-exclusive-skills',
      'agent-maker-skill-retire',
      'workflow-maker-skill-retire',
      'agent-legacy-cleanup',
      'platform-member-fields',
      'workflow-refs-scan',
    ])
    assert.equal(new Set(ids).size, ids.length)
  })

  test('★ 每一步的 `needs` 都必须排在它**前面**（顺序写错在这里就红，不用等启动）', () => {
    const seen = new Set<string>()
    for (const step of RECONCILE_PLAN) {
      for (const need of step.needs) {
        assert.ok(seen.has(need), `「${step.id}」依赖「${need}」，但后者排在它后面或压根没有`)
      }
      seen.add(step.id)
    }
  })

  test('★★ 三条关键顺序各有一个判据（它们各自对应一次真事故或真不变量）', () => {
    const pos = (id: string) => RECONCILE_PLAN.findIndex((s) => s.id === id)
    assert.ok(pos('agent-legacy-cleanup') < pos('platform-member-fields'), '老字段清理必须在属性写回之前')
    // ★ D288：独有技能要写在"技能生成者"身上 ⇒ 成员必须先建出来
    assert.ok(pos('builtin-agents') < pos('builtin-exclusive-skills'), '成员还没建，独有技能没处写')
    assert.ok(pos('platform-member-fields') < pos('workflow-refs-scan'), '引用扫描读的就是那两个属性')
  })

  test('每一步都说得出"在补什么"（日志与报错都要用它）', () => {
    for (const step of RECONCILE_PLAN) {
      assert.ok(step.what.trim() !== '', `${step.id} 没说清这一步做什么`)
    }
  })
})

describe('★★ 真跑一遍：内置成员齐了、owner/entries 写进了数据', () => {
  test('★ 返回的步骤顺序 = 计划顺序（没有偷偷跳过哪一步）', async () => {
    await withStore(async (store) => {
      const result = await reconcileStartup({
        store,
        workspaceId: WS,
        triggers: [],
        workflows: [],
        info: () => {},
        warn: () => {},
      })
      assert.deepEqual([...result.steps], RECONCILE_PLAN.map((s) => s.id))
    })
  })

  test('★ 四个内置成员都在，而且都带上了 owner + entries', async () => {
    await withStore(async (store) => {
      await reconcileStartup({ store, workspaceId: WS, triggers: [], workflows: [], info: () => {}, warn: () => {} })
      const agents = await store.listAgents(WS)
      const platform = agents.filter((a) => a.owner === 'platform')
      assert.equal(platform.length, 5, `平台成员该有 5 个（含助手），实际 ${platform.map((a) => a.name).join('、')}`)
      for (const a of platform) {
        assert.ok(Array.isArray(a.entries), `${String(a.name)} 没有 entries`)
        assert.ok((a.entries ?? []).length > 0, `${String(a.name)} 一个接入点都没有`)
        /*
         * ⚠️ 2026-11（D161）：「助手」是唯一**没有** `action:` 接入点的成员（它不做平台
         *   发起的动作，它就是"默认那个干活的"）⇒ 对它单独钉"三项全开"。
         */
        if (String(a.name) === '助手') {
          assert.deepEqual(
            [...(a.entries ?? [])].sort(),
            ['chat', 'task', 'workflow'],
            '助手：三项入口全开（唯一一个）',
          )
          continue
        }
        /*
         * ⚠️ D333：「技能生成者」现在也**没有** `action:` 了——沉淀起草那条动作退场，
         *   它只剩 `chat`（造技能在聊天里，收进去走 `/api/conversations/:id/skill-adopt`）。
         *   于是"没有 action"从一个例外变成两个例外，这里按名字点名，其余仍旧必须有。
         */
        if (String(a.name) === '技能生成者') {
          assert.deepEqual([...(a.entries ?? [])].sort(), ['chat'], '技能生成者：只有聊天入口')
          continue
        }
        assert.ok(
          (a.entries ?? []).some((e) => e.startsWith('action:')),
          `${String(a.name)} 的接入点里没有它自己的动作`,
        )
      }
    })
  })

  test('★★ 幂等：跑两遍不会长出第二份内置成员、日志也不重复动手', async () => {
    await withStore(async (store) => {
      const first: string[] = []
      await reconcileStartup({
        store,
        workspaceId: WS,
        triggers: [],
        workflows: [],
        info: (m) => first.push(m),
        warn: () => {},
      })
      const countAfterFirst = (await store.listAgents(WS)).length
      const second: string[] = []
      await reconcileStartup({
        store,
        workspaceId: WS,
        triggers: [],
        workflows: [],
        info: (m) => second.push(m),
        warn: () => {},
      })
      assert.equal((await store.listAgents(WS)).length, countAfterFirst, '第二遍不该再建人')
      // 第二遍仍然会报"起草者挂了"这类**现状**，但不该再报"已建立 / 已写入"
      assert.equal(
        second.some((m) => m.includes('已建立') || m.includes('已写入')),
        false,
        `第二遍不该再说"建了/写了"：${second.join(' | ')}`,
      )
    })
  })

  /**
   * ★★ 2026-11（D155）：**平台成员的接入点跟着注册表走**。
   *
   * 由来：`agent-draft` 是一个死接口（没有任何代码产出那种 run），删掉之后注册表变了，
   * 而老记录里的 `entries` 还留着 `action:agent-draft`——不修的话界面上老成员多一枚
   * "没人认的动作"徽标、新成员没有，同一页两种样子。
   *
   * 判据两半：**平台成员被对齐**，而**用户智能体的 entries 一个字都不动**（那是使用者勾的）。
   */
  test('★★ 启动对账把平台成员的 entries 对齐注册表；用户的 entries 不碰', async () => {
    await withStore(async (store) => {
      await reconcileStartup({ store, workspaceId: WS, triggers: [], workflows: [], info: () => {}, warn: () => {} })
      const maker = (await store.listAgents(WS)).find((a) => a.name === '智能体生成者')!
      // 造一份"过期"的接入点（老版本写进去的，含已删除的 agent-draft）
      await store.insertAgent({ ...maker, entries: ['chat', 'action:agent-draft', 'action:agent-commit'] })
      // 用户智能体：他自己勾的，绝不能被"对齐"掉
      const mine = {
        ...maker,
        id: 'mine-1' as typeof maker.id,
        name: '我的智能体',
        owner: 'user' as const,
        entries: ['chat'],
      }
      await store.insertAgent(mine)

      await reconcileStartup({ store, workspaceId: WS, triggers: [], workflows: [], info: () => {}, warn: () => {} })
      const after = await store.listAgents(WS)
      assert.deepEqual(
        after.find((a) => a.id === maker.id)!.entries,
        ['chat', 'action:agent-commit'],
        '平台成员的接入点要对齐注册表（agent-draft 已经删了）',
      )
      assert.deepEqual(
        after.find((a) => a.id === mine.id)!.entries,
        ['chat'],
        '用户智能体的接入点是使用者勾的，一个字都不许动',
      )
    })
  })

  test('★ 编排引用了平台成员时要**点名**（只报不改）', async () => {
    await withStore(async (store) => {
      const warnings: string[] = []
      // ⚠️ 编排**不在 store 里**（它是数据目录下**自己的目录**，由 `loadWorkflows` 读：
      //    `workflows/<id>/workflow.json` + `main.js`，D224），所以这里传一份数组进去，
      //    并断言它**一个字节都没被动过**——"只报不改"。
      const workflows = [
        // ★ D267：用**当前**默认名（内置成员不可被编排引用 ⇒ 必须被点名）
        { name: '老编排', code: "await flow([agent('技能生成者')], '{{task}}')" },
      ]
      const snapshot = JSON.stringify(workflows)
      await reconcileStartup({
        store,
        workspaceId: WS,
        triggers: [],
        workflows,
        info: () => {},
        warn: (m) => warnings.push(m),
      })
      const hit = warnings.find((m) => m.includes('引用了平台成员'))
      assert.ok(hit, `该报一条引用告警，实际：${warnings.join(' | ')}`)
      assert.match(hit, /老编排/, '要点名是哪条编排')
      assert.equal(JSON.stringify(workflows), snapshot, '扫描不许改编排内容（只报不改）')
    })
  })

  test('★ 启动对账实际修复旧版触发器写错的任务来源与 run trigger', async () => {
    await withStore(async (store) => {
      const issue = makeIssue({
        id: 'issue-dir',
        workspaceId: WS,
        source: { kind: 'schedule', scheduleId: 'trig-dir', scheduleName: '收件目录' },
      })
      const run = makeRun({
        id: 'run-dir',
        workspaceId: WS,
        agentId: 'agent-1',
        subject: { type: 'issue', id: issue.id },
        trigger: 'schedule',
      })
      await store.insertIssue(issue)
      await store.insertRun(run)

      const directoryTrigger: Schedule = {
        id: 'trig-dir',
        workspaceId: WS,
        name: '收件目录',
        enabled: true,
        cron: '',
        executorType: 'agent',
        executorId: 'agent-1',
        taskText: 'x',
        workDir: null,
        resumeMode: 'fresh',
        createdAt: 1,
        updatedAt: 1,
        triggerCount: 0,
        lastRunId: null,
        lastTriggerAt: null,
        records: [{
          triggeredAt: 10,
          runId: run.id,
          issueId: issue.id,
          status: 'triggered',
          note: null,
        }],
        source: {
          kind: 'directory',
          root: '/tmp/inbox',
          include: [],
          actions: ['added'],
          groupBy: 'all',
          settleMs: 0,
        },
      }

      await reconcileStartup({
        store,
        workspaceId: WS,
        triggers: [directoryTrigger],
        workflows: [],
        info: () => {},
        warn: () => {},
      })

      assert.deepEqual((await store.getIssue(issue.id))?.source, {
        kind: 'directory',
        triggerId: 'trig-dir',
        triggerName: '收件目录',
      })
      assert.equal((await store.getRun(run.id))?.trigger, 'directory')
    })
  })
})
