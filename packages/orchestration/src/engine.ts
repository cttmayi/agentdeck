/**
 * 编排引擎（executeWorkflow）——驱动编排代码执行。
 *
 * 与 daemon 解耦：submitStep / 等人确认 / 持久化全部经 EngineHooks 注入。
 * 步骤登记（幂等键 = seq）在这里统一——原语闭包 Env（nextStep/atBoundary）。
 *
 * 惰性语义：构造器返回 Handle（不执行）；`await handle`（thenable）或 run()
 * 才执行。没 await 的句柄不会执行（不登记步骤）——因此**不需要** v2 的
 * "忘 await 兜底"（不 await = 不跑，语义明确）。
 */

import type { WorkflowRun, WorkflowStep, EngineHooks } from './types.ts'
import { makePrimitives, type Env, type Primitives } from './primitives.ts'

/** 一个空步骤（nextStep 模板）。 */
function makeStep(
  seq: number,
  kind: WorkflowStep['kind'],
  label: string,
  nodeId: string | null,
  prompt: string | null,
  gateText: string | null,
): WorkflowStep {
  const now = Date.now()
  return {
    seq,
    kind,
    label,
    nodeId,
    prompt,
    gateText,
    runIds: [],
    status: 'pending',
    startedAt: null,
    finishedAt: null,
  }
}

/**
 * 执行一段编排代码。
 *
 * @param run   运行实例（步骤链/状态写回）
 * @param code  编排代码（JS 字符串——原语注入执行）
 * @param hooks 执行侧交互（提交/等人/持久化/暂停）
 */
export async function executeWorkflow(
  run: WorkflowRun,
  code: string,
  hooks: EngineHooks,
): Promise<WorkflowRun> {
  const now = (): number => Date.now()
  let nextSeq = 0

  const env: Env = {
    run,
    hooks,
    /**
     * 登记步骤：**每次执行都新登记一条**（`seq` 在本次执行内递增）。
     *
     * ★ D417（使用者："没有断点续传，代码停了一定要重新跑"之后的第二刀）：
     *   原来这里按 `seq` 找回**上一次执行**留下的步骤，`done` 的直接复用并跳过
     *   （"幂等续跑"）。两件事让它必须去掉：
     *   ① 它让"重跑"看起来像接续——而引擎根本没有续跑能力（进程内 async 调用，
     *      重启即消失），见 `docs/reference/orchestration-api.md` §3.8；
     *   ② 复用那条路的产出其实是**空串**（`stepOutputCached` 一直返回 `''`），
     *      于是"跳过"的语义是"拿空产出继续跑"——真机上会撞 loop 的硬闸
     *      「执行者这一轮没有产出（空文本），不提交审核」，比不跳过更糟。
     *   现在：一次执行 = 一条干净的步骤链（`run.steps` 在开始处清空），
     *   每一步真的重跑。历史不进这条记录——那些 run 自己还在（`Run` 记录不删）。
     */
    nextStep: async (kind, label, nodeId, prompt, gateText) => {
      const step = makeStep(nextSeq++, kind, label, nodeId, prompt, gateText)
      run.steps.push(step)
      return step
    },
    atBoundary: async () => {
      await hooks.waitIfPaused()
    },
  }

  const primitives = makePrimitives(env)

  /*
   * ★ D417：**这是一个新的执行**——把上一次留下的步骤链清掉。
   *
   * 为什么不是"接着上次的步骤链"：引擎没有续跑能力（见上面 `nextStep` 的说明），
   * 保留旧步骤只会让"这次到底跑了什么"变得要猜（旧 `runIds` 混在新一轮里、
   * 卡片上看起来像同一步跑了两遍）。清空之后这条记录只描述**这一次**执行；
   * 上一次那些 run 本身还在，历史不会丢。
   */
  run.steps = []
  run.status = 'running'
  run.error = null
  await hooks.persist(run)

  try {
    // 用户代码：原语作为参数注入（AsyncFunction——支持 await 编排代码）
    const AsyncFunction = Object.getPrototypeOf(async function () {})
      .constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>
    const fn = new AsyncFunction(
      'agent',
      'gate',
      'flow',
      'parallel',
      'loop',
      'route',
      code,
    )
    await fn(
      primitives.agent,
      primitives.gate,
      primitives.flow,
      primitives.parallel,
      primitives.loop,
      primitives.route,
    )
    // 惰性：没 await 的句柄不执行——无需兜底。执行到的步骤已收口。
    run.status = 'done'
  } catch (err) {
    run.status = 'failed'
    run.error = err instanceof Error ? err.message : String(err)
  } finally {
    run.updatedAt = now()
    await hooks.persist(run)
  }
  return run
}
