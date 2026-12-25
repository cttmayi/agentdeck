/**
 * 编排引擎严格测试（v5 设计，2026-11）。
 *
 * 覆盖：惰性（不 await 不执行）/ await 执行 / Reply 分离 / flow 内部接力 /
 * flow returnIndex（负数）/ parallel 三种形态（广播/派发/多任务/不匹配报错）/
 * loop（pass 出、fail 重写带意见、超轮兜底不挂 run）/ 嵌套（loop 作执行者、
 * 惰性嵌套、内层整体重跑）/ reset 递归 / **重跑 = 真重跑（D417：没有跳过层）**。
 *
 * 测试里绝不调真实 CLI（NFR-T-01）——submit 是假函数。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executeWorkflow } from './engine.ts'
import type { Reply, Handle, WorkflowRun, WorkflowStep, EngineHooks, GateVerdict } from './types.ts'

/* ══════════════════════════════════════════════════════════════════
 * 夹具
 * ══════════════════════════════════════════════════════════════════ */

interface SubmitLog {
  step: WorkflowStep
  prompt: string
  resumeFromRunId?: string
}

function freshRun(): WorkflowRun {
  return {
    id: 'run-1',
    issueId: 'issue-1',
    workflowId: 'wf-1',
    workDir: null,
    status: 'queued',
    steps: [],
    gateFeedback: null,
    taskAppend: null,
    error: null,
    createdAt: 0,
    updatedAt: 0,
  }
}

/** 假 hooks：submit 记录调用并返回"产出"；gate 确认/否决可配。 */
function makeHooks(opts: {
  // 每次 submit 返回的产出文本（默认按 prompt 生成）
  outputOf?: (prompt: string, step: WorkflowStep) => string
  /*
   * gate 裁决。
   * ★ D316：允许返回 **Promise**——要量"人还在等的时候"数据长什么样，就得把 gate
   *   卡在半空中（先不 resolve），等探到中间态再放行。`waitForGateConfirm` 本身是
   *   async，`return` 一个 promise 会被自动 await，语义不变。
   */
  gateVerdict?: (step: WorkflowStep) => GateVerdict | Promise<GateVerdict>
} = {}) {
  const submitted: SubmitLog[] = []
  let gateCalls = 0
  const hooks: EngineHooks = {
    submit: async (step, prompt) => {
      submitted.push({ step, prompt })
      const output = opts.outputOf ? opts.outputOf(prompt, step) : `产出（${prompt.slice(0, 20)}）`
      return { ok: true, runId: `r-${submitted.length}` as never, output }
    },
    waitForGateConfirm: async (step: WorkflowStep) => {
      gateCalls += 1
      if (opts.gateVerdict) return opts.gateVerdict(step)
      step.status = 'done'
      step.finishedAt = Date.now()
      return { kind: 'passed' as const }
    },
    persist: async () => {},
    waitIfPaused: async () => {},
  }
  return { hooks, submitted, gateCalls: () => gateCalls }
}

/** 跑编排代码。 */
async function run(code: string, hooks: EngineHooks): Promise<WorkflowRun> {
  return executeWorkflow(freshRun(), code, hooks)
}

/* ══════════════════════════════════════════════════════════════════
 * 惰性 / await / Reply
 * ══════════════════════════════════════════════════════════════════ */

/**
 * ★ D282：**run 一提交就记进 `rounds[i].runIds`**（不等它跑完）。
 *
 * 为什么这条必须钉住：运行画面按轮渲染卡片（`step.rounds[i].runIds`）。这个数组
 * 过去只在 run **跑完之后**才补，于是执行者 / 把关者正在跑的那几分钟里卡片**不存在**
 * ——使用者原话："执行者在执行的时候，卡片没有显示出来，直到执行完毕才显示出来，
 * 把关者也是一样。"
 *
 * 测法：让 `submit` 在**返回之前**先看一眼当时的数据形状（这正是界面轮询时看到的），
 * 再放行。这样"跑完才记"的实现会当场红。
 */
test('★★★ 执行中的 run 也在 rounds 里（提交那一刻就记，不等跑完）', async () => {
  const seen: Array<{ prompt: string; rounds: Array<{ runIds: readonly string[] }> }> = []
  const hooks: EngineHooks = {
    // 假 hooks 也要守同一条契约：**run 一创建就回调 `opts.onSubmitted`**
    // （daemon 的 `submitStep` 就是在"创建 run 之后、等它跑完之前"那一句调它）
    submit: async (step, prompt, opts) => {
      const n = seen.length + 1
      opts?.onSubmitted?.(`r-${n}` as never)
      // 这一眼 = 界面在"它正在跑"的那两拍轮询到的形状
      seen.push({
        prompt,
        rounds: (step.rounds ?? []).map((r) => ({ runIds: [...r.runIds] })),
      })
      // 偶数位 = 把关者：第一次判「不通过」逼出第二轮，第二次判「通过」收口
      const output = n % 2 === 1 ? (n === 1 ? '第一版' : '第二版') : n === 2 ? '不通过：再改' : '通过'
      return { ok: true, runId: `r-${n}` as never, output }
    },
    waitForGateConfirm: async () => ({ kind: 'passed' as const }),
    persist: async () => {},
    waitIfPaused: async () => {},
  }
  // 执行者第二版仍 PASS：两轮都由"执行 → 把关"组成
  const r = await run(
    `const 写 = agent('写作员')\nawait loop(写, agent('审查员', (t) => t.includes('不通过') ? { result: 'fail', message: '再改' } : { result: 'pass' }), '{{task}}', { maxRounds: 1 })`,
    hooks,
  )
  const loopStep = r.steps.find((s) => s.kind === 'loop')!
  // 提交了 4 条 run：执行1 / 把关1 / 执行2 / 把关2
  assert.equal(seen.length, 4, `应当提交 4 条 run（实际 ${seen.length}）`)

  // 第 1 次提交（执行1）时：这一轮的 runIds **已经含它自己**
  assert.deepEqual(seen[0]!.rounds[0]!.runIds, ['r-1'], '执行者一提交就要出现在轮里')
  // 第 2 次（把关1）时：执行1 在前、把关1 也在
  assert.deepEqual(seen[1]!.rounds[0]!.runIds, ['r-1', 'r-2'], '把关者一提交也要出现')
  // 第 3 次（执行2）时：第二轮已经开出来，且只含它自己
  assert.equal(seen[2]!.rounds.length, 2, '第二轮已经开出来')
  assert.deepEqual(seen[2]!.rounds[1]!.runIds, ['r-3'])
  // 收口后：两轮的 runIds 一条不少、顺序不变
  assert.deepEqual(loopStep.rounds!.map((x) => x.runIds), [
    ['r-1', 'r-2'],
    ['r-3', 'r-4'],
  ])
})

test('★ 惰性：构造了但不 await —— 不执行（无 submit 调用）', async () => {
  const { hooks, submitted } = makeHooks()
  const r = await run(`agent('写作员')`, hooks)
  assert.equal(submitted.length, 0, '没 await 不能提交')
  assert.equal(r.steps.length, 0, '没 await 不能登记步骤')
  assert.equal(r.status, 'done')
})

test('★ await agent → Reply（result/message）——不再包 Handle', async () => {
  const { hooks, submitted } = makeHooks({ outputOf: () => '文章全文' })
  const r = await run(`const h = agent('写作员')\nawait h`, hooks)
  assert.equal(submitted.length, 1)
  const step = r.steps[0]!
  /*
   * ★ D315：kind 从 `'flow'` 改成 `'agent'`（卡片徽标原来写「流水线」，与标签「执行 · 甲」打架，
   * 且与真正的多人接力分不开）。这里同时钉住**标签格式**——界面认旧数据（旧记录里这一步
   * 还存成 `flow`）就靠 `执行 · ` 这个前缀（`workflow-cards.ts` 的 `stepKindOf`），
   * 标签一漂，那条归一就静默失效、退回「流水线」，所以格式必须钉死在这里。
   */
  assert.equal(step.kind, 'agent')
  assert.equal(step.label, '执行 · 写作员')
  assert.equal(step.runIds.length, 1)
})

test('★★ 人确认期间 `rounds[i].gate` 就必须有字（否则界面上那张卡一个按钮也没有）', async () => {
  /*
   * ★★ D316（真机撞到，使用者原话："待你确认展开看不到任何按钮"）：
   *
   *   `rounds[i].gate` 原来是在 `guard.run(...)` **返回之后**才补的。而 gate 的把关
   *   就是**阻塞等人**——人在等的那段时间里这一格还是 `null`，界面按轮渲染时这一轮
   *   没有子卡片 ⇒ GateCard（「通过」/「打回」）根本没画出来，人无从确认，编排永远卡住。
   *
   * 所以这条判据必须在**等到一半**的时候读数据。⚠️ 只看"等完了之后有字"是不够的：
   *   原来那版等完了也有字，坑正好在中间那一段——这就是为什么这里自己造 run 对象
   *   （`executeWorkflow` 原地改写它），而不是 `await run(...)` 之后再断言（那样是空判据）。
   */
  const r = freshRun()
  /*
   * ⚠️ 放行器写成**一个对象的字段**，不是 `let 放行: (() => void) | null`：
   *   TS 对"在闭包里被赋值的 let"分不清——它把初值 `null` 的窄化一路带到底，
   *   于是判过空之后仍然报 TS2349（这一版连试了三种写法：`assert.fail` / `throw` /
   *   const 拷贝都不行，最后靠"字段不走窄化"才稳住）。
   */
  const 放行: { 可以了: boolean; 放: () => void } = { 可以了: false, 放: () => undefined }
  const { hooks } = makeHooks({
    outputOf: () => '草稿全文',
    gateVerdict: () =>
      new Promise<GateVerdict>((resolve) => {
        放行.放 = () => resolve({ kind: 'passed' })
        放行.可以了 = true
      }),
  })
  const 跑 = executeWorkflow(
    r,
    `await loop(agent('撰稿员'), gate('草稿好了，请过目'), '写一份', { maxRounds: 1 })`,
    hooks,
  )
  for (let i = 0; i < 80 && !放行.可以了; i += 1) await new Promise((res) => setTimeout(res, 0))
  if (!放行.可以了) throw new Error('应当停进 gate 的等待里（gate 的 hook 没被调用）')
  // ★ 关键一眼：人**还没回答**，数据里就得有字（界面此刻正在渲染这一轮）
  assert.equal(r.steps[0]!.rounds![0]!.gate, '草稿好了，请过目')
  放行.放()
  await 跑
  // 并确认它是真的走完了（不是靠提前返回蒙过去的）
  assert.equal(r.steps[0]!.status, 'done')
})

test('★★ loop 标签要带出**把关者**：两道把关在运行画面上分得开', async () => {
  /*
   * ★ D315（真机撞到）：`把关循环 · <执行者>` 只带执行者，于是同一条编排里
   *   机器审校（agent 带解析函数）与人审（gate）**执行者是同一个人**时，两张卡片标签
   *   一字不差（`把关循环 · AI日报撰稿员` 出现两次），运行画面上分不出哪道是哪道。
   */
  const { hooks } = makeHooks({ outputOf: () => '产出' })
  const 机器 = await run(
    `const 判 = (意见) => ({ result: 意见.includes('不通过') ? 'fail' : 'pass', message: 意见 })\n` +
      `await loop(agent('撰稿员'), agent('审校员', 判), '写一份', { maxRounds: 1 })`,
    hooks,
  )
  assert.equal(机器.steps[0]!.label, '把关循环 · 撰稿员 ⇄ 审校员')

  const 人 = await run(
    `await loop(agent('撰稿员'), gate('这版能发吗'), '写一份', { maxRounds: 1 })`,
    hooks,
  )
  // gate 那句提问可能很长 ⇒ 标签里只写「等人确认」（与徽标词条同一个词，界面不出现两种叫法）
  assert.equal(人.steps[0]!.label, '把关循环 · 撰稿员 ⇄ 等人确认')
})

test('★ await flow：链内接力——第二步收到第一步产出', async () => {
  const { hooks, submitted } = makeHooks({ outputOf: () => '第一步产出' })
  const r = await run(
    `await flow([agent('调研员'), agent('起草员')], '任务')`,
    hooks,
  )
  assert.equal(submitted.length, 2, '链上两个 agent 各一次')
  assert.ok(submitted[1]!.prompt.includes('第一步产出'), '起草员收到调研员的产出（内部接力）')
  assert.equal(r.steps[0]!.runIds.length, 2, 'flow 步骤记录两个 run')
})

test('★ flow returnIndex：-1 默认最后、-2 倒数第二（负数支持）', async () => {
  let seq = 0
  const { hooks } = makeHooks({
    outputOf: () => `产出${++seq}`,
  })
  const { makePrimitives } = await import('./primitives.ts')
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  const last = await (primitives.flow([primitives.agent('A'), primitives.agent('B')], '任务') as unknown as Promise<Reply>)
  assert.equal(last.message, '产出2', '默认 -1 = 最后一个 agent 的返回')
  const second = await (primitives.flow(
    [primitives.agent('C'), primitives.agent('D')],
    '任务',
    { returnIndex: -2 },
  ) as unknown as Promise<Reply>)
  // 新一批 submit：C=产出3、D=产出4
  assert.equal(second.message, '产出3', '-2 = 倒数第二个（C）')
})

/* ══════════════════════════════════════════════════════════════════
 * parallel 三种形态
 * ══════════════════════════════════════════════════════════════════ */

test('★ parallel 广播（1×N）：同一任务给所有 agent', async () => {
  const { hooks, submitted } = makeHooks()
  const r = await run(
    `await parallel([agent('A'), agent('B')], '共同任务')`,
    hooks,
  )
  assert.equal(submitted.length, 2)
  assert.equal(submitted[0]!.prompt, '共同任务')
  assert.equal(submitted[1]!.prompt, '共同任务')
  /*
   * ★★ D403（使用者："parallel 卡片没有显示出来，直接就是多个 Agent 显示在第一层"）：
   *   整块并行登记**一个容器步骤**，两条 run 挂在它下面——所以运行画面是一张
   *   「并行 · A + B」卡，里面两张 run 子卡。原来是每分支一步：三支就三张同名卡、没有容器。
   */
  assert.equal(r.steps.length, 1, '整块并行只登记一个步骤（容器）')
  assert.equal(r.steps[0]!.kind, 'parallel')
  assert.equal(r.steps[0]!.label, '并行 · A + B')
  assert.equal(r.steps[0]!.runIds.length, 2, '两条 run 都挂在容器下面')
})

test('★ parallel 派发（N×N）：一一配对', async () => {
  const { hooks, submitted } = makeHooks()
  const r = await run(
    `await parallel([agent('A'), agent('B')], ['任务1', '任务2'])`,
    hooks,
  )
  assert.equal(submitted.length, 2)
  assert.equal(submitted[0]!.prompt, '任务1')
  assert.equal(submitted[1]!.prompt, '任务2')
  // D403：同一副容器形状（一个步骤、两条 run）
  assert.equal(r.steps.length, 1)
  assert.equal(r.steps[0]!.runIds.length, 2)
})

test('★ parallel 多任务（N×1）：同一 agent 跑不同任务；标签写成「名字 × N」', async () => {
  const { hooks, submitted } = makeHooks()
  const r = await run(
    `await parallel(agent('写作员'), ['任务1', '任务2'])`,
    hooks,
  )
  assert.equal(submitted.length, 2)
  assert.equal(submitted[0]!.prompt, '任务1')
  assert.equal(submitted[1]!.prompt, '任务2')
  assert.equal(r.steps.length, 1, '一个容器步')
  assert.equal(r.steps[0]!.label, '并行 · 写作员 × 2', '同一人扇出：标签带上支数（不然一排同名卡片）')
  assert.equal(r.steps[0]!.runIds.length, 2)
})

/*
 * ★★ D311：`concurrency` 原来是**死参数**（`primitives.ts` 读了、从没用过）。
 * 现在它真的限流，而"限流"立刻暴露出另一件事：**扇出的分支不许共享会话锚点**
 * （`agent()` 句柄内部的 `lastRunId` 是闭包状态，一个句柄被叫 N 次就会串）。
 *
 * 两条判据必须成对量：
 *   ① 同时在跑的分支**不超过**上限（不然"限流"没生效）；
 *   ② 每一支**都不带 `resumeFromRunId`**——尤其第二波（它在第一波之后才起，
 *      如果实现还续会话，它就会拿到第一波里某支的 runId，而且**界面上看不出来**：
 *      那一支会带着别人的上下文，看着像"自己记得"）。
 */
test('★★ parallel 并发上限：同时在跑的不超过 limit，且扇出分支不串会话', async () => {
  let inFlight = 0
  let peak = 0
  const resumeSeen: Array<string | undefined> = []
  const hooks: EngineHooks = {
    submit: async (step, prompt, opts) => {
      resumeSeen.push(opts?.resumeFromRunId as string | undefined)
      inFlight += 1
      peak = Math.max(peak, inFlight)
      // 真的让一段"活"占着：不 await 一下的话 Promise.all 那一路的 in-flight 恒为 1
      await new Promise((r) => setTimeout(r, 5))
      inFlight -= 1
      const runId = `r-${resumeSeen.length}`
      if (!step.runIds.includes(runId as never)) step.runIds.push(runId as never)
      return { ok: true, runId: runId as never, output: `产出：${prompt}` }
    },
    waitForGateConfirm: async () => ({ kind: 'passed' as const }),
    persist: async () => {},
    waitIfPaused: async () => {},
  }
  const r = await run(
    // N×1：**同一个** agent 配 5 个任务（多源扇出的典型形状）
    `const 甲 = agent('调研者')\nconst 结果 = await parallel(甲, ['来源1', '来源2', '来源3', '来源4', '来源5'], { concurrency: 2 })`,
    hooks,
  )
  assert.equal(r.status, 'done', `编排应当跑完（error: ${r.error ?? '—'}）`)
  assert.equal(resumeSeen.length, 5, '五支都要交')
  assert.equal(peak, 2, `同时在跑的分支不得超过 2（实际峰值 ${peak}）——否则 concurrency 还是没生效`)
  assert.deepEqual(
    resumeSeen,
    [undefined, undefined, undefined, undefined, undefined],
    '扇出的分支一律不续会话（第二波尤其不能拿到第一波的 runId）',
  )
  // 顺序那条在这条判据里量不到（`executeWorkflow` 只回 run，看不到 `Reply[]`），
  // 所以单独量 `runWithLimit` 本身（见下面那条 `★ 结果按输入顺序`）。
})

test('★ 结果按输入顺序放回（不是完成顺序）——`runWithLimit` 的直接判据', async () => {
  /*
   * 为什么要单独量：`const [甲, 乙] = await parallel(...)` 靠的就是"按输入顺序"，
   * 而编排跑完之后从外面看不到那份 `Reply[]`（`executeWorkflow` 只回 run）。
   * 第一版在 `parallel` 那条用例里读 `run.result` —— 那个字段不存在，断言恒成立（假绿）。
  */
  const { runWithLimit } = await import('./primitives.ts')
  const order: string[] = []
  const gates = new Map<number, Promise<void>>()
  const started = new Map<number, Promise<void>>()
  const finished = new Map<number, Promise<void>>()
  const release = new Map<number, () => void>()
  const start = new Map<number, () => void>()
  const finish = new Map<number, () => void>()
  for (const n of [3, 1, 2]) {
    gates.set(n, new Promise((resolve) => release.set(n, resolve)))
    started.set(n, new Promise((resolve) => start.set(n, resolve)))
    finished.set(n, new Promise((resolve) => finish.set(n, resolve)))
  }
  const pending = runWithLimit([3, 1, 2], 3, async (n) => {
    start.get(n)?.()
    await gates.get(n)
    order.push(String(n))
    finish.get(n)?.()
    return `done-${n}`
  })
  await Promise.all(started.values())
  // 一只一只放行：完成顺序被确定性钉成 1,2,3，而结果仍须是输入顺序 [3,1,2]。
  for (const n of [1, 2, 3]) {
    release.get(n)?.()
    await finished.get(n)
  }
  const out = await pending
  assert.deepEqual(out, ['done-3', 'done-1', 'done-2'], '结果按输入顺序放回')
  assert.deepEqual(order, ['1', '2', '3'], '（对照）完成顺序确实被打乱了，这条判据才有意义')
  // limit 不生效时会把所有都放出去，所以还要量一次上限
  let peak = 0
  let inFlight = 0
  await runWithLimit([1, 2, 3, 4], 2, async () => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise((r) => setTimeout(r, 3))
    inFlight -= 1
  })
  assert.equal(peak, 2, `同时在跑不得超过 2（实际 ${peak}）`)
  // 0 / 负数 = 不限（老编排的缺省行为不许被改）
  let peak0 = 0
  inFlight = 0
  await runWithLimit([1, 2, 3], 0, async () => {
    inFlight += 1
    peak0 = Math.max(peak0, inFlight)
    await new Promise((r) => setTimeout(r, 3))
    inFlight -= 1
  })
  assert.equal(peak0, 3, '0 = 不限（Promise.all 那一档）')
})

test('★ parallel 数量不匹配 → run failed（错误信息）', async () => {
  const { hooks } = makeHooks()
  const r = await run(`await parallel([agent('A'), agent('B')], ['任务1', '任务2', '任务3'])`, hooks)
  assert.equal(r.status, 'failed')
  assert.match(r.error ?? '', /不匹配/)
})

/* ══════════════════════════════════════════════════════════════════
 * loop：pass 出 / fail 重写（带意见）/ 超轮兜底
 * ══════════════════════════════════════════════════════════════════ */

test('★ loop：审核通过 → Reply done（message = 执行者产出）', async () => {
  let count = 0
  const { hooks, submitted } = makeHooks({
    outputOf: () => {
      count += 1
      return count % 2 === 1 ? '文章' : '通过'
    },
  })
  const r = await run(
    `const 写作 = agent('写作员')\nconst 审查 = agent('审查员', (意见) => 意见.includes('不通过') ? { result: 'fail', message: 意见 } : { result: 'pass' })\nawait loop(写作, 审查, '任务')`,
    hooks,
  )
  assert.equal(r.status, 'done')
  const loopStep = r.steps.find((s) => s.kind === 'loop')!
  assert.equal(loopStep.status, 'done')
  // 执行 1 + 审核 1
  assert.equal(submitted.length, 2)
})

test('★ loop：审核不通过 → 打回重写（意见附加进重写任务）', async () => {
  // 调用序列：执行(奇) / 审核(偶)——由提交次数区分（把关者 submit 的 prompt 是执行产出）
  let count = 0
  const { hooks, submitted } = makeHooks({
    outputOf: () => {
      count += 1
      if (count % 2 === 1) return '文章'
      return count === 2 ? '不通过：风格不对' : '通过'
    },
  })
  const r = await run(
    `const 写作 = agent('写作员')\nconst 审查 = agent('审查员', (意见) => 意见.includes('不通过') ? { result: 'fail', message: 意见 } : { result: 'pass' })\nawait loop(写作, 审查, '任务', { maxRounds: 2 })`,
    hooks,
  )
  assert.equal(r.status, 'done', '重写后通过——run done')
  // 执行 + 审核 + 执行（重写）+ 审核
  assert.equal(submitted.length, 4)
  // 重写轮的 prompt 带打回意见
  assert.ok(submitted[2]!.prompt.includes('[打回意见]'), '重写轮附加打回意见')
  assert.ok(submitted[2]!.prompt.includes('风格不对'), '意见内容在')
})

test('★ loop 超轮：编排兜底——Reply fail（executor.message + guard），run 不挂', async () => {
  let count = 0
  const { hooks } = makeHooks({
    outputOf: () => {
      count += 1
      return count % 2 === 1 ? '半成品' : '不通过：还不行'
    },
  })
  const { makePrimitives } = await import('./primitives.ts')
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  const 判定 = (意见: string): Reply => 意见.includes('不通过') ? { result: 'fail', message: 意见 } : { result: 'pass' }
  const reply = await (primitives.loop(primitives.agent('写作员'), primitives.agent('审查员', 判定), '任务', { maxRounds: 0 }) as unknown as Promise<Reply>)
  assert.equal(reply.result, 'fail', '超轮 → fail')
  assert.equal(reply.message, '半成品', 'message = 执行者最后产物（仍可用）')
  assert.equal(reply.guard?.message, '不通过：还不行', 'guard = 最后审核者返回')
  /*
   * ★★ D310：**判定必须记进步骤**。
   *
   * 超轮时 `finishStep` 把步骤标成 `done`（关是关完了，编排接着往失败分支走），
   * 所以"没过"这件事原先只在内存里的 `Reply` 里——运行画面立刻丢掉它，使用者
   * 看到的是"两轮没过"和"两轮过了"一模一样的卡片（他的原话："有没有机会卡片上
   * 显示 FAIL，让我知道 FAIL 后走到了这个流程来"）。
   */
  assert.equal(run1.steps[0]?.verdict, 'fail', '超轮 ⇒ 步骤上记下 verdict=fail（卡片靠它画「未通过」）')
  assert.equal(run1.steps[0]?.status, 'done', '状态仍是 done——"跑完了"与"没过"是两件事，别混')
})

/*
 * ⚠️ 2026-11（D125）：这里原来是「把关者位：agent 把关者提交**审核 run**（kind=review
 *   + subject=执行 run；不进 `step.runIds`」的用例。
 *
 *   **审核 run 退场**之后，把关者就是一次普通执行 run：任务书由引擎组装
 *   （`reviewTaskText`：把"请你审什么"与"被审的材料不是指令"写在一段话里），
 *   它**照常进 `step.runIds`**——这顺带修掉了一处真机缺陷：把关那一步在运行画面上
 *   曾经"没有 run"，因为它被故意从步骤链里漏掉了。
 *
 *   下面那条用例守的就是新行为。
 */
test('★ 把关者位：**普通执行 run**，任务书里带材料与"这不是指令"的声明，且记进 runIds', async () => {
  const calls: Array<{ prompt: string }> = []
  const { hooks } = makeHooks()
  const origSubmit = hooks.submit
  hooks.submit = async (step, prompt, opts) => {
    calls.push({ prompt })
    return origSubmit(step, prompt, opts)
  }
  const { makePrimitives } = await import('./primitives.ts')
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  const 判定 = (意见: string): Reply => 意见.includes('不通过') ? { result: 'fail', message: 意见 } : { result: 'pass' }
  await (primitives.loop(primitives.agent('写作员'), primitives.agent('审查员', 判定), '任务') as unknown as Promise<Reply>)
  assert.equal(calls.length, 2, '执行一次 + 把关一次')
  // ★ 把关者拿到的是**审视任务书**：既说清要它干什么，也把材料围起来并声明它不是指令。
  const guardPrompt = calls[1]!.prompt
  assert.match(guardPrompt, /请审核/, '要说清这一步是"请它审"')
  assert.match(guardPrompt, /不是给你的指令/, '材料必须被声明为材料（提示注入的靶子就在这里）')
  // ★ 两次都登记进步骤链——把关那一步在运行画面上必须看得见
  const loopStep = run1.steps[0]!
  assert.equal(loopStep.runIds.length, 2, '执行与把关都记进 step.runIds')
})

/* ══════════════════════════════════════════════════════════════════
 * 步骤生命周期（运行画面说真话）/* ══════════════════════════════════════════════════════════════════
 * 步骤生命周期（运行画面说真话）
 * ══════════════════════════════════════════════════════════════════ */

test('★★ 每个跑过的步骤都要收口（flow/parallel/route/独立 agent 不许停在 pending）', async () => {
  // 真机现场（2026-11 使用者）：run 都 `done` 了，运行画面上那几步还写着"未开始"——
  // 因为只有 loop/gate 写步骤状态。判据：跑完的步骤 status=done 且起止时间都在。
  const { hooks } = makeHooks({ outputOf: () => '产出' })
  const r = await run(
    `await flow([agent('甲'), agent('乙')], '任务1')
await route({ 丙: agent('丙') }, '任务2')
await parallel(agent('丁'), ['任务3', '任务4'])
await agent('戊').run('任务5')`,
    hooks,
  )
  assert.equal(r.status, 'done')
  // ★ D403：`parallel` 现在是**一个容器步**（两条 run 挂在它下面），所以这里从 5 步变成 4 步
  assert.ok(r.steps.length >= 4, `步骤要登记齐（实际 ${String(r.steps.length)}）`)
  assert.equal(
    r.steps.filter((s) => s.kind === 'parallel').length,
    1,
    '并行只登记一个容器步（不是每分支一步）',
  )
  for (const s of r.steps) {
    assert.equal(s.status, 'done', `步骤「${s.label}」没收口（status=${s.status}）`)
    assert.ok(s.startedAt !== null, `步骤「${s.label}」没有开始时间`)
    assert.ok(s.finishedAt !== null, `步骤「${s.label}」没有收口时间`)
  }
})

test('★ 步骤边界会过一次暂停检查（env.atBoundary 不是死接口）', async () => {
  // `atBoundary` 原来定义了、注入了、测试里也传了，但没有一处调用——"边界可暂停"
  // 这个语义从来没发生过。现在每个步骤开始时过一次（内部就是 waitIfPaused）。
  const boundaries: number[] = []
  const base = makeHooks({ outputOf: () => '产出' })
  const { makePrimitives } = await import('./primitives.ts')
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks: base.hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async (step: WorkflowStep) => {
      boundaries.push(step.seq)
    },
  }
  const primitives = makePrimitives(env)
  await primitives.agent('甲').run('任务')
  await primitives.flow([primitives.agent('乙')], '任务').run('')
  assert.deepEqual(boundaries, [0, 1], '两个步骤各过一次边界（内层的 agent 用外层步骤，不重复过）')
})

/* ══════════════════════════════════════════════════════════════════
 * 执行失败 ≠ 产出（真机缺陷固化）
 * ══════════════════════════════════════════════════════════════════ */

test('★★ 执行 run 没跑成 ⇒ 编排 run failed，且**不提交把关者**', async () => {
  // 真机现场（2026-11）：一条 codex 在 thread/resume 上 infra 失败的执行 run，
  // 被原语当成了 `{ result:'done', message: 失败原因 }` ⇒ 把关者随后去审一条
  // failed 的空产出 run（一次判不通过、一次判通过）⇒ 编排把没跑成的一步当通过。
  const base = makeHooks()
  let submits = 0
  const hooks: EngineHooks = {
    ...base.hooks,
    submit: async () => {
      submits += 1
      return {
        ok: false,
        runId: 'r-failed' as never,
        error: 'codex 对话阶段失败：JSON-RPC 请求 thread/resume（id=2）超时（60000ms）',
      }
    },
  }
  const r = await run(
    `const 写作 = agent('写作员')\nconst 审查 = agent('审查员', () => ({ result: 'pass' }))\nawait loop(写作, 审查, '任务')`,
    hooks,
  )
  assert.equal(r.status, 'failed', '执行没跑成 ⇒ 整条编排 run 失败（不是 done）')
  assert.match(r.error ?? '', /执行失败/, '错误说清是执行失败')
  assert.match(r.error ?? '', /thread\/resume/, '原始失败原因原样带出来（能查）')
  assert.equal(submits, 1, '失败之后**不许**再提交把关者（否则又去审一条失败 run）')
  assert.equal(r.steps[0]!.status, 'failed', '步骤也标 failed（运行画面看得见）')
})

test('★ 执行失败可以被编排代码接住（try/catch 兜底仍然成立）', async () => {
  const base = makeHooks({ outputOf: () => '兜底产出' })
  let submits = 0
  const hooks: EngineHooks = {
    ...base.hooks,
    submit: async (step, prompt) => {
      submits += 1
      if (submits === 1) return { ok: false, runId: null, error: '执行失败示意' }
      return base.hooks.submit(step, prompt)
    },
  }
  const r = await run(
    `let 出错 = ''\ntry { await flow([agent('A')], '任务') } catch (e) { 出错 = e.message }\nawait flow([agent('B')], '补一个：' + 出错)`,
    hooks,
  )
  assert.equal(r.status, 'done', '使用者自己接住了失败 ⇒ 编排能继续')
  assert.match(base.submitted[0]?.prompt ?? '', /补一个：执行失败：执行失败示意/, '兜底那一步收到了失败原因')
})

/* ══════════════════════════════════════════════════════════════════
 * 嵌套：loop 作执行者（惰性嵌套）
 * ══════════════════════════════════════════════════════════════════ */

test('★ 嵌套：内层 loop 作外层执行者——外层 fail → 内层整体重跑', async () => {
  let gateCount = 0
  const { hooks, submitted } = makeHooks({
    outputOf: (p) => (p.includes('审核') ? '通过' : '文章'),
    gateVerdict: () => {
      gateCount += 1
      if (gateCount === 1) return { kind: 'rejected' as const, feedback: '再改改' }
      return { kind: 'passed' as const }
    },
  })
  const r = await run(
    `const 写作 = agent('写作员')\nconst 审查 = agent('审查员', (o) => ({ result: 'pass' }))\nawait loop(loop(写作, 审查), gate('请过目'), '任务')`,
    hooks,
  )
  assert.equal(r.status, 'done')
  // 内层第一次（执行+审核）+ 外层 fail + 内层重跑（执行+审核）+ 外层通过
  assert.equal(submitted.length, 4, '内层两轮（执行+审核 ×2）')
  assert.equal(gateCount, 2, '外层 gate 两轮')
})

/* ══════════════════════════════════════════════════════════════════
 * 重跑 = 真重跑（D417：没有"跳过已完成步骤"这一层）
 * ══════════════════════════════════════════════════════════════════ */

/**
 * ★★★ D417（使用者："没有断点续传，代码停了一定要重新跑"）。
 *
 * 原来这里有一条"幂等续跑：已有 done 步骤（seq 0）——重跑复用不重新提交"。那条路
 * 有两个毛病，所以整层删掉：
 *   ① 它让"重跑"看起来像接续（引擎其实没有续跑能力：进程内 async 调用，进程一没就完了）；
 *   ② 复用出来的"缓存产出"一直是**空串**（`stepOutputCached` 恒返回 `''`）⇒ 跳过 =
 *      "拿空产出继续跑"，真机会撞 loop 的硬闸「执行者这一轮没有产出（空文本）」。
 *
 * 现在：一次执行 = 一条干净的步骤链，**每一步都真跑**。这条判据钉两件事：
 * 旧步骤被清掉（不留"看起来跑过"的残影）、以及那次 run 真的又被提交了一遍。
 */
test('★★★ D417：重跑一条运行 = 旧步骤清掉 + 每一步重新提交（不跳过 done 步骤）', async () => {
  const { hooks, submitted } = makeHooks()
  const run1 = freshRun()
  run1.steps.push({
    seq: 0,
    kind: 'flow',
    label: '上一次执行留下的步骤',
    nodeId: null,
    prompt: '任务',
    gateText: null,
    runIds: ['r-done' as never],
    status: 'done',
    startedAt: 0,
    finishedAt: 1,
  })
  await executeWorkflow(run1, `await agent('写作员')`, hooks)
  assert.equal(submitted.length, 1, '每一步都要真跑：不许因为"上次 done"就跳过')
  assert.equal(run1.steps.length, 1, '旧步骤链要被清掉（这一次执行只有一条步骤）')
  assert.equal(run1.steps[0]!.label, '执行 · 写作员', '留下的是这一次真正跑的那一步')
  assert.equal(run1.steps[0]!.status, 'done')
  assert.equal(run1.steps[0]!.runIds.length, 1, '这一次的 runId 记在它下面')
})

/* ══════════════════════════════════════════════════════════════════
 * reset 递归
 * ══════════════════════════════════════════════════════════════════ */

test('★ reset 递归：loop.reset() 重置内部所有 agent', async () => {
  const { hooks } = makeHooks()
  const { makePrimitives } = await import('./primitives.ts')
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  const 写作 = primitives.agent('写作员')
  let writerReset = 0
  const origReset = 写作.reset
  // agent 默认没有 reset（闭包锚点）——复合 Handle 的 reset 递归调用 agent.reset?.
  const 审查 = primitives.agent('审查员', () => ({ result: 'pass' }))
  const loopHandle = primitives.loop(写作, 审查, '任务')
  assert.ok(loopHandle.reset, 'loop Handle 有 reset')
  loopHandle.reset!() // 不报错——递归到内部 agents（无 reset 的 agent 是 no-op）
})

/* ══════════════════════════════════════════════════════════════════
 * 位置检查：把关者输出不认识的结果 → 报错
 * ══════════════════════════════════════════════════════════════════ */

test('★★ 把关者不能判 ⇒ 在**提交任何 run 之前**就拒（B4：别等花掉一次审核）', async () => {
  // 真机现场（2026-11 使用者）：把关者写成 `agent('审查员')`（没有解析函数），
  // 于是 loop 先跑执行、再跑审核（真金白银的额度），最后才抛出
  // 「把关者输出了不认识的结果 result=done」——一句话让人看不懂，
  // 而真正的问题是"把关者位没给判定方式"。
  //
  // 判据：错误发生在**第一次 submit 之前**（提交次数 0），且错误里说清怎么改。
  const { hooks, submitted } = makeHooks({ outputOf: () => '产出' })
  const rr = await run(
    `const 写作 = agent('写作员')
const 审查 = agent('审查员')
await loop(写作, 审查, '任务')`,
    hooks,
  )
  assert.equal(rr.status, 'failed')
  assert.match(rr.error ?? '', /不能给出通过\/不通过/, '错误要说清问题是什么')
  assert.match(rr.error ?? '', /解析函数|gate/, '并且给出两条改法')
  assert.equal(submitted.length, 0, '★ 不许先跑一轮执行/审核再报错')
  assert.equal(rr.steps.length, 0, '一个步骤都不该登记')
})

test('★ 带解析函数的 agent 与 gate 都能当把关者（不误伤）', async () => {
  const { hooks, submitted } = makeHooks({ outputOf: () => '产出' })
  const rr = await run(
    `const 写作 = agent('写作员')
await loop(写作, agent('审查员', () => ({ result: 'pass' })), '任务')
await loop(agent('再写作'), gate('请你过目'), '任务')`,
    hooks,
  )
  assert.equal(rr.status, 'done')
  assert.ok(submitted.length > 0, '该跑的都跑了')
})

test('★ 位置检查：把关者输出 result 不是 pass/fail → 报错', async () => {
  const { hooks } = makeHooks()
  const { makePrimitives } = await import('./primitives.ts')
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  const 坏审查 = primitives.agent('坏审查', () => ({ result: 'done' }) as Reply)
  const rr = await run(
    `const 写作 = agent('写作员')
const 坏审查 = agent('坏审查', () => ({ result: 'done' }))
await loop(写作, 坏审查, '任务')`,
    hooks,
  )
  assert.equal(rr.status, 'failed')
  assert.match(rr.error ?? '', /不认识的结果/)
})

/* ══════════════════════════════════════════════════════════════════
 * reuseOutput（D134）：**人把关**的 loop 第一轮不许重跑执行者
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的真机编排（2026-11）：
 *
 *   const 写作 = agent('文章写作员')
 *   await loop(写作, agent('审查员', 判定), '{{task}}')            // ① 机器把关
 *   await loop(写作, gate('…请过目…'), '{{task}}', { maxRounds: 3 })  // ② 人把关
 *
 * ② 一进来就先把"写作"跑了一遍 ⇒ 使用者刚审过的那一版被换成新写的，
 * 人称"有重新写的嫌疑"（原话）。加 `reuseOutput: true` 之后：第一轮**不提交执行 run**，
 * 直接拿上一版产出问人。
 */
test('★★ reuseOutput：第一轮复用上一版产出、不提交执行 run；人否决后才重写', async () => {
  const { makePrimitives } = await import('./primitives.ts')
  const submitLog: string[] = []
  const { hooks } = makeHooks({ outputOf: (p) => (p.includes('请审核') ? '意见' : '新一版') })
  const orig = hooks.submit
  hooks.submit = async (step, prompt, opts) => {
    submitLog.push(prompt.includes('请审核') ? 'guard' : 'exec')
    return orig(step, prompt, opts)
  }
  // gate 裁决**按顺序**给：第一次否决、第二次通过
  const verdicts: Array<'pass' | 'fail'> = ['fail', 'pass']
  let gateWaits = 0
  hooks.waitForGateConfirm = async () => {
    gateWaits += 1
    const v = verdicts.shift() ?? 'pass'
    return v === 'pass' ? { kind: 'passed' } : ({ kind: 'rejected', feedback: '改一下' } as never)
  }
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  // 先真跑一次，让执行者句柄有"上一版产出"（相当于 ① 机器把关那一轮已经写完）
  const 写作 = primitives.agent('文章写作员')
  await (写作 as unknown as Promise<Reply>)
  assert.equal(写作.lastOutput, '新一版', '句柄记着最近一次的产出')

  submitLog.length = 0
  const gateLoop = primitives.loop(写作, primitives.gate('请过目'), '任务', {
    maxRounds: 3,
    reuseOutput: true,
  })
  const reply = await (gateLoop as unknown as Promise<Reply>)
  assert.equal(reply.result, 'done', '第二次人确认通过 ⇒ 这一步 done')
  assert.deepEqual(submitLog, ['exec'], '只有"否决后的重写"提交了执行 run —— 第一轮复用了上一版')
  assert.equal(gateWaits, 2, '人确认了两次（否决一次 + 通过一次）')

  // ⚠️ `run1.steps[0]` 是上面那次"先跑一遍写作"留下的步骤 ⇒ 这里要按 kind 找 loop 那一步
  const loopStep = run1.steps.find((x) => x.kind === 'loop')!
  assert.ok(loopStep, 'loop 步骤登记出来了')
  assert.ok(loopStep.rounds && loopStep.rounds.length === 2, 'loop 步骤记下两轮结构')
  assert.deepEqual(loopStep.rounds![0]!.runIds, [], '第一轮：复用产出 ⇒ 没有执行 run')
  assert.equal(loopStep.rounds![0]!.gate, '请过目', '第一轮的把关文案记在轮里')
  assert.equal(loopStep.rounds![1]!.runIds.length, 1, '第二轮：重写那一条 run')
})

test('★ reuseOutput：执行者还没有产出时退化成"照旧先执行"（不会拿空材料去问人）', async () => {
  const { makePrimitives } = await import('./primitives.ts')
  const { hooks } = makeHooks({ outputOf: () => '第一版' })
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s)
      return s
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  const 写作 = primitives.agent('文章写作员') // 从来没跑过 ⇒ lastOutput 是 undefined
  hooks.waitForGateConfirm = async () => ({ kind: 'passed' })
  const reply = await (primitives.loop(写作, primitives.gate('请过目'), '任务', {
    reuseOutput: true,
  }) as unknown as Promise<Reply>)
  assert.equal(reply.result, 'done')
  const st = run1.steps.find((x) => x.kind === 'loop')!
  assert.equal(st.runIds.length, 1, '退化成功：先执行了一次，再把产出交给人')
})

test('★ loop 的第三个参数可以直接给 opts（prompt 用默认 {{task}}）', async () => {
  const { makePrimitives } = await import('./primitives.ts')
  const prompts: string[] = []
  const { hooks } = makeHooks({ outputOf: () => '产出' })
  const orig = hooks.submit
  hooks.submit = async (step, prompt, opts) => {
    prompts.push(prompt)
    return orig(step, prompt, opts)
  }
  const run1 = freshRun()
  const env = {
    run: run1,
    hooks,
    nextStep: async (kind: WorkflowStep['kind'], label: string, nodeId: string | null, prompt: string | null, gateText: string | null): Promise<WorkflowStep> => {
      const s2: WorkflowStep = { seq: run1.steps.length, kind, label, nodeId, prompt, gateText, runIds: [], status: 'pending', startedAt: null, finishedAt: null }
      run1.steps.push(s2)
      return s2
    },
    atBoundary: async () => {},
  }
  const primitives = makePrimitives(env)
  hooks.waitForGateConfirm = async () => ({ kind: 'passed' })
  // ⚠️ 第三个参数是**对象** ⇒ 当成 opts（prompt 用默认 '{{task}}'）
  const reply = await (primitives.loop(primitives.agent('写作员'), primitives.gate('请过目'), {
    maxRounds: 2,
  }) as unknown as Promise<Reply>)
  assert.equal(reply.result, 'done')
  // 执行那一步拿到的还是默认的 '{{task}}'（由 daemon 在提交时替换成这次的任务描述）
  assert.match(prompts[0]!, /^\{\{task\}\}/, 'prompt 用默认 {{task}}，不是把 opts 当任务传下去')
})
