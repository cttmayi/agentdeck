/**
 * **预演**：用真引擎 + 假 hooks 把候选的 `main.js` 跑一遍（D396）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它回答"跑得完跑不完"，不碰任何 CLI
 * ══════════════════════════════════════════════════════════════════
 *
 * 静态检查（`checkStaticConventions` / `checkCandidateCode`）只能回答"写错了没有"；
 * 有一整类问题是**编译得过、静态全绿、一跑就炸**：
 *   · `await 写作.run()` 之后用错字段（`r.message` 其实是 undefined）；
 *   · `loop` 的 guard 抓不到 `reviewTaskText` 里的结论 ⇒ 一直打回，撞满 `maxRounds`；
 *   · `agent('写作员')` **构造了却没 await/没 run** ⇒ 那一步根本不会执行；
 *   · 分支条件写反、`flow` 中途少 await。
 *
 * 引擎（`@agentdeck/orchestration` 的 `executeWorkflow`）本来就是钩子注入的
 * （`EngineHooks`：submit / waitForGateConfirm / persist / waitIfPaused），
 * 所以给它一副**假的 hooks** 就能在进程内跑完整条编排：不 spawn CLI、不写库、不花额度。
 * 假 submit 返回一段固定文本（含「通过」，让只认"通过"的判定函数能过），
 * 假 gate 一律放行。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三条边界（写清楚，免得被当成"试运行"）
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **不验证真实产出**：假回复不会写文件，所以"工作目录里有没有作品"它答不了
 *    （那要靠真跑，或者以后做假后端预演）。
 * ② **有超时与步数上限**：`await` 型死循环会在 `MAX_STEPS` 处被拦下；但**纯同步**
 *    死循环（`while(true){}`）拦不住——与真跑时的暴露面相同（引擎是进程内执行，
 *    没有 vm 沙箱），这一点如实记在报告里，不假装安全。
 * ③ **判定没通过 ≠ 写错了**：假回复是固定文本，可能匹配不上作者写的判定函数
 *    （比如作者要求 `结论：通过`，而回复里没这个格式）。这种情况只提示"把关循环
 *    超轮，可能只是预演回复不匹配"，不当错误。
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { executeWorkflow } from '@agentdeck/orchestration'
import type { EngineHooks, WorkflowRun, WorkflowStep } from '@agentdeck/orchestration'
import { ulid } from '@agentdeck/protocol'

/** 预演最多跑多少步（防 `await` 型死循环；超过就中断并如实说）。 */
export const MAX_STEPS = 200
/** 预演最多跑多久（毫秒）。超时后引擎还在后台跑，但结论已经给了。 */
export const REHEARSAL_TIMEOUT_MS = 2000

/** 假执行的固定产出：含「通过」，让"只认通过/不通过"的判定函数能过。 */
const CANNED_OUTPUT = '结论：通过\n\n（预演：这一步的产出由平台假执行给出，不代表真实内容）'

export interface RehearsalStep {
  kind: string
  label: string
  verdict: string | null
}

export interface RehearsalResult {
  /** `ok` 跑完了 · `failed` 中途抛错 · `timeout` 超时 · `no-code` 没代码可跑。 */
  status: 'ok' | 'failed' | 'timeout' | 'no-code'
  /** 跑了几步。 */
  stepCount: number
  /** 步骤序列（最多前 20 条，报告里太长没人看）。 */
  steps: RehearsalStep[]
  /** 等人确认（gate）过了几次。 */
  gates: number
  /** 把关循环的最终判定（引擎写在步骤的 `verdict` 上）。 */
  loopVerdicts: Array<'pass' | 'fail'>
  /** 代码里出现过、但一次都没被执行的 agent 名字（"构造了没 await"那类）。 */
  neverRan: string[]
  /** 抛错原因（`failed` 时有）。 */
  error: string | null
}

/** 把引擎跑出来的步骤链摘成报告用的形状（只留前 20 条）。 */
function snapshot(run: WorkflowRun): RehearsalStep[] {
  return run.steps.slice(0, 20).map((s) => ({
    kind: s.kind,
    label: s.label,
    verdict: s.verdict ?? null,
  }))
}

/** 把关循环的最终判定（引擎记在步骤的 `verdict` 上）。 */
function loopVerdictsOf(run: WorkflowRun): Array<'pass' | 'fail'> {
  return run.steps
    .filter((s) => s.kind === 'loop' && (s.verdict === 'pass' || s.verdict === 'fail'))
    .map((s) => s.verdict as 'pass' | 'fail')
}

/** 从一个候选目录读出代码（读不到返回空串）。 */
export async function readCandidateCode(absDir: string): Promise<string> {
  try {
    return await readFile(join(absDir, 'main.js'), 'utf8')
  } catch {
    return ''
  }
}

/** `agent('名字')` 的字面量引用（与 `checkCandidateCode` 同一套正则口径）。 */
function literalAgentNames(code: string): string[] {
  const out: string[] = []
  for (const m of code.matchAll(/agent\s*\(\s*(['"])([^'"]*)\1/g)) {
    const name = (m[2] ?? '').trim()
    if (name !== '' && !out.includes(name)) out.push(name)
  }
  return out
}

/**
 * 跑一遍候选代码（真引擎 + 假 hooks）。
 *
 * 失败**不抛**——预演是提示，不是拦截；结果里如实写发生了什么。
 */
export async function rehearseWorkflowCode(code: string): Promise<RehearsalResult> {
  if (code.trim() === '') {
    return {
      status: 'no-code',
      stepCount: 0,
      steps: [],
      gates: 0,
      loopVerdicts: [],
      neverRan: [],
      error: null,
    }
  }

  const run: WorkflowRun = {
    id: ulid(),
    issueId: 'rehearsal',
    workflowId: 'rehearsal',
    workDir: null,
    status: 'running',
    steps: [],
    gateFeedback: null,
    taskAppend: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }

  let submitted = 0
  let gates = 0
  const ranAgents: string[] = []

  const hooks: EngineHooks = {
    async submit(step: WorkflowStep, _prompt: string, opts) {
      submitted += 1
      if (submitted > MAX_STEPS) {
        // `await` 型死循环的兜底：超过上限就中断（引擎会把它当成这一步失败）
        throw new Error(`预演超过 ${MAX_STEPS} 步还没完——很可能是死循环（检查 while / loop 的出口）`)
      }
      if (opts?.agentName !== undefined && !ranAgents.includes(opts.agentName)) {
        ranAgents.push(opts.agentName)
      }
      return { ok: true, runId: ulid() as never, output: CANNED_OUTPUT }
    },
    async waitForGateConfirm() {
      gates += 1
      // 假 gate 一律放行（人要判的东西预演判不了）
      return { kind: 'passed' }
    },
    async persist() {
      // 不落库：预演只是内存里看一眼
    },
    async waitIfPaused() {
      // 没有暂停这回事
    },
  }

  let timer: ReturnType<typeof setTimeout> | null = null
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), REHEARSAL_TIMEOUT_MS)
  })
  try {
    const outcome = await Promise.race([
      executeWorkflow(run, code, hooks).then(() => 'done' as const),
      timedOut,
    ])
    if (outcome === 'timeout') {
      return {
        status: 'timeout',
        stepCount: run.steps.length,
        steps: snapshot(run),
        gates,
        loopVerdicts: loopVerdictsOf(run),
        neverRan: literalAgentNames(code).filter((n) => !ranAgents.includes(n)),
        error: null,
      }
    }
    return {
      status: run.status === 'failed' ? 'failed' : 'ok',
      stepCount: run.steps.length,
      steps: snapshot(run),
      gates,
      loopVerdicts: loopVerdictsOf(run),
      neverRan: literalAgentNames(code).filter((n) => !ranAgents.includes(n)),
      error: run.error,
    }
  } catch (err) {
    // 代码自己抛的错（TypeError、死循环上限…）：如实带回去
    return {
      status: 'failed',
      stepCount: run.steps.length,
      steps: snapshot(run),
      gates,
      loopVerdicts: loopVerdictsOf(run),
      neverRan: literalAgentNames(code).filter((n) => !ranAgents.includes(n)),
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}
