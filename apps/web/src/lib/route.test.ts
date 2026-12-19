import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { CREATE_HASH, VIEWS, hashFor, parseHash } from './route.ts'

/**
 * 路由：地址 ↔ (视图, 建模式, 沉淀页选中)。
 *
 * ⚠️ 这一组测试存在的理由很具体：这几条分支**错了不会报错**——它只是把人送到
 *    另一个页面上。D58 之前没有任何测试碰过这段判据（`view.ts` 里有 `window`，
 *    `node --test` import 不了），所以"未知地址回落哪儿"这种改动只能靠探针隔着
 *    浏览器看，而探针自己也会写错地址（见 D58 那条记录里的 8 条红）。
 */
describe('parseHash', () => {
  it('★ `#/tasks/new` 是建任务那一栏的正规地址', () => {
    assert.deepEqual(parseHash('#/tasks/new'), { view: 'tasks', creating: true, workflowRun: null, wfAgent: null })
  })

  it('★★ `#/new` 是老地址，仍然直达同一个状态（书签不作废）', () => {
    // D58 之前「新建任务」是一整页、侧栏一项，`#/new` 被写进了文档与探针。
    // 改地址时把它丢掉的表现是"那条链接落到列表上"，而没有人会收到任何提示。
    assert.deepEqual(parseHash('#/new'), { view: 'tasks', creating: true, workflowRun: null, wfAgent: null })
  })

  it('★ 两个地址指向**同一个**状态（不是两个视图）', () => {
    assert.deepEqual(parseHash('#/new'), parseHash('#/tasks/new'))
  })

  it('`#/tasks` 只是任务页，不带建模式（否则"看"和"建"永远说不清）', () => {
    assert.deepEqual(parseHash('#/tasks'), { view: 'tasks', creating: false, workflowRun: null, wfAgent: null })
  })

  /*
   * ⚠️ D333：这里原来有两条——「`#/crystallize/<runId>` 落在沉淀视图」与「`#/chat/crystallize/<id>`
   *   解析成同一状态（syncRoute 重定向）」。沉淀页退场之后，三个地址都成了"不认识的地址"，
   *   判据统一成那条"回落而不是白屏"的（见下面「沉淀的旧地址」那一条）。
   */

  /*
   * ⚠️ D333：这里原来是「`#/crystallize` 只是沉淀页列表，没选中任何一条」。沉淀页退场后
   *   这条地址属于"认不出来"，判据并进了下面那条「沉淀的旧地址一律回落任务」。
   */

  /**
   * ★★ D348（使用者：「http://127.0.0.1:4517/ 的入口现在是 task，改成 chat」）：
   *   空地址（打开根路径）与认不出来的地址都回落**聊天**——首页就是侧栏第一项。
   *   两者用同一条回落：不然"刚打开应用"与"我输错地址了"会落到不同地方。
   */
  it('★★ 空地址与未知地址都回落「聊天」（D348；D58 那条"回落任务"被取代）', () => {
    for (const bogus of ['', '#', '#/', '#/nope', '#/newtask', '#/tasks/board']) {
      assert.deepEqual(
        parseHash(bogus),
        { view: 'chat', creating: false, workflowRun: null, wfAgent: null },
        bogus,
      )
    }
  })

  it('每个视图都认得出自己', () => {
    for (const v of VIEWS) assert.equal(parseHash(`#/${v}`).view, v)
  })

  it('旧地址 #/schedules 仍进入触发器页', () => {
    assert.deepEqual(parseHash('#/schedules'), {
      view: 'triggers',
      creating: false,
      workflowRun: null,
      wfAgent: null,
    })
  })

  it('`new` 不在 VIEWS 里（否则"页面有几个"会有两个答案）', () => {
    assert.ok(!(VIEWS as readonly string[]).includes('new'))
  })
})

describe('hashFor', () => {
  it('★ 与 parseHash 是一对：逐项来回都还原得回来', () => {
    for (const v of VIEWS) {
      const round = parseHash(hashFor(v))
      assert.deepEqual(round, { view: v, creating: false, workflowRun: null, wfAgent: null }, v)
    }
    assert.deepEqual(parseHash(hashFor('tasks', { creating: true })), {
      view: 'tasks',
      creating: true,
      workflowRun: null,
      wfAgent: null,
    })
  })

  /*
   * ⚠️ D333：这里原来有两条"沉淀页选中地址与 parseHash 是一对"的判据。沉淀页整条退场、
   *   视图名删掉之后，那两个地址形态**必须回落**而不是白屏——所以判据改成这条。
   */
  it('★ 沉淀的旧地址（D333 之后）回落**首页**（D348：现在是聊天），不制造白屏视图', () => {
    for (const hash of ['#/crystallize/01M57WHC', '#/chat/crystallize/01M57WHC', '#/tasks/crystallize/01M57WHC']) {
      assert.deepEqual(parseHash(hash), {
        view: 'chat',
        creating: false,
        workflowRun: null,
        wfAgent: null,
      })
    }
  })

  it('建模式只吐正规那个地址（老地址只进不出）', () => {
    assert.equal(hashFor('tasks', { creating: true }), CREATE_HASH)
  })

  it('★ `creating` 只对「任务」成立（别的视图没有这个状态）', () => {
    assert.equal(hashFor('agents', { creating: true }), '#/agents')
  })

  it('★ 编排运行画面地址与 parseHash 是一对（刷新还在、能分享链接的那一页）', () => {
    const round = parseHash(hashFor('workflows', { workflowRun: { runId: '01M57WHC' } }))
    assert.deepEqual(round, {
      view: 'workflows',
      creating: false,
      workflowRun: { runId: '01M57WHC' },
      wfAgent: null,
    })
  })

  it('★ `workflowRun` 只对编排视图成立（别的视图没有这个状态）', () => {
    assert.equal(hashFor('agents', { workflowRun: { runId: 'X' } }), '#/agents')
    assert.equal(hashFor('tasks', { workflowRun: { runId: 'X' } }), '#/tasks')
  })

  /**
   * ⚠️ 2026-11（D132）：「编排任务」页（`workflow-runs`）删掉了——编排的每一次运行都
   *   有一条 issue，它在**任务页**按编排分组列着、点开就是同一个运行画面。所以这里
   *   钉两件事：**旧地址仍然认得**（报错式作废一个地址，等于让书签悄悄落到别处），
   *   且它现在指向**编排视图的运行画面**（正规地址 `#/workflows/run/<id>`）。
   */
  it('★ 旧地址 `#/workflow-runs/<id>` 认得，且解析成编排视图的运行画面（D132）', () => {
    const r = parseHash('#/workflow-runs/01M57WHC')
    assert.deepEqual(r, {
      view: 'workflows',
      creating: false,
      workflowRun: { runId: '01M57WHC' },
      wfAgent: null,
    })
    // 正规地址只有一种形态：`#/workflows/run/<id>`
    assert.equal(hashFor('workflows', { workflowRun: { runId: '01M57WHC' } }), '#/workflows/run/01M57WHC')
    // 与 parseHash 是一对（刷新还在）
    assert.deepEqual(parseHash(hashFor('workflows', { workflowRun: { runId: '01M57WHC' } })), r)
  })

  it('★ `#/workflow-runs`（没有 id 的旧列表地址）回落成**首页**（D348：聊天），不制造白屏视图', () => {
    assert.deepEqual(parseHash('#/workflow-runs'), {
      view: 'chat',
      creating: false,
      workflowRun: null,
      wfAgent: null,
    })
  })

  // ⚠️ D333：原来还有一条"`crystallize` 只对沉淀视图成立"——那个状态和那台视图一起删了。
})
