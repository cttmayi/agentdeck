import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { WORKFLOW_TEMPLATES, executeWorkflow } from './workflows.ts'
import type { EngineHooks, WorkflowRun, WorkflowStep } from '@agentdeck/orchestration'

/** 资料的源（模板里那些"照抄"的段落必须与它逐字相同）。 */
const MATERIAL = fileURLToPath(new URL('../../../docs/material/orchestration/api.md', import.meta.url))

/**
 * 从 `api.md` §3.2 里取**判定函数那一段**（从 `const 判定 = (意见) => {` 到顶格的那个 `}`）。
 *
 * 为什么按行取而不是正则：`api.md` 里那段代码块前后都是说明文字，正则容易把 markdown 的
 * 引号/星号一起吞进来（第一版就这么取错过一次）。
 */
function 判定段(材料: string): string {
  const 行 = 材料.split('\n')
  const 起 = 行.findIndex((l) => l.startsWith('const 判定 = (意见) => {'))
  assert.ok(起 >= 0, 'api.md 里找不到判定函数的开头（§3.2 那段被改了？）')
  const 尾 = 行.findIndex((l, i) => i > 起 && l === '}')
  assert.ok(尾 > 起, 'api.md 里判定函数没有顶格的收尾 `}`')
  return 行.slice(起, 尾 + 1).join('\n')
}

/**
 * 「从模板」那一批模板的质量关（2026-11）。
 *
 * 使用者："『单组流程，顺序流水线，并行派活，评审返工，路由分流，协调者，人机把关』
 * 这些都是简单编排，并没有实际用途，建议给实际有用的编排。"
 *
 * 复查旧的那批还发现两条**是坏的**：`flow('inline:协调智能体')` 传字符串，而 `flow`
 * 的入参是 `Handle[]`（内部 `agents.map`）⇒ 一跑就炸。所以这里钉三件事：
 *   ① 每条都**语法合法**（用与引擎同一条构造路径 `AsyncFunction` 只编译不执行）；
 *   ② 不许出现**已经退场的写法**（`inline:` 字符串参数、组名、`groupA` 占位）；
 *   ③ 每条都得说清"它是干什么的"（`summary` 非空）——模板是给人挑的，不是给人读的。
 */

/**
 * 假 hooks：`submit` 是假函数（**不 spawn 任何 CLI**，NFR-T-01）。
 *
 * 每条 run 都回「结论：通过」——机器把关的判定函数读的就是这句。
 */
function 假hooks(output = '结论：通过'): EngineHooks {
  return {
    submit: async (_step: WorkflowStep, _prompt: string) => ({
      ok: true,
      runId: 'r-stub' as never,
      output,
    }),
    waitForGateConfirm: async (step: WorkflowStep) => {
      step.status = 'done'
      step.finishedAt = 0
      return { kind: 'passed' as const }
    },
    persist: async () => {},
    waitIfPaused: async () => {},
  }
}

function 空run(): WorkflowRun {
  return {
    id: 'gan-1',
    issueId: 'gan-issue-1',
    workflowId: 'gan-wf-1',
    workDir: '/tmp/ad-probe-gan',
    status: 'queued',
    steps: [],
    gateFeedback: null,
    taskAppend: null,
    error: null,
    createdAt: 0,
    updatedAt: 0,
  }
}

/** 与引擎同一个构造方式：只编译，不执行（不产生任何 run，NFR-T-01）。 */
function compiles(code: string): { ok: true } | { ok: false; error: string } {
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {})
      .constructor as new (...args: string[]) => unknown
    // eslint-disable-next-line no-new -- 只构造不调用：语法错误在这一步抛
    new AsyncFunction('agent', 'gate', 'flow', 'parallel', 'loop', 'route', code)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

describe('编排模板：能跑、说人话、没有退场写法', () => {
  test('至少三条（少了不像"可选模板"，多了没人看）', () => {
    assert.ok(WORKFLOW_TEMPLATES.length >= 3, `只有 ${WORKFLOW_TEMPLATES.length} 条`)
  })

  test('★ 每条都语法合法（与引擎同一条构造路径，只编译不执行）', () => {
    for (const tpl of WORKFLOW_TEMPLATES) {
      const r = compiles(tpl.code)
      assert.equal(r.ok, true, `模板「${tpl.name}」语法不合法：${r.ok ? '' : r.error}`)
    }
  })

  /*
   * ★★ 2026-11（D318 复查）：**每条模板都要真的能跑通**。
   *
   * 只"编译通过"是不够的：模板里一大堆东西是**运行时**才成立的——`reuseOutput` 要有
   * 执行者的 `lastOutput`、`result === 'fail'` 的分支要能取到 `guard.message`、
   * 裸 `await gate(…)` 被否决时要返回 `fail` 而不是抛错。这些都属于"语法合法但跑起来炸"，
   * 也正是模板最不该有的东西（使用者照着它的形状改）。
   * ⚠️ `submit` 是假函数（回一句「结论：通过」），不 spawn 任何 CLI（NFR-T-01）。
   */
  test('★★★ 每条模板都能真的跑完（假 hooks，不碰真 CLI）', async () => {
    for (const tpl of WORKFLOW_TEMPLATES) {
      const 结束 = await executeWorkflow(空run(), tpl.code, 假hooks())
      assert.equal(结束.status, 'done', `模板「${tpl.name}」跑完的状态是 ${结束.status}（${结束.error ?? ''}）`)
      assert.ok(结束.steps.length > 0, `模板「${tpl.name}」一个步骤都没登记`)
      for (const st of 结束.steps) {
        assert.equal(st.status, 'done', `模板「${tpl.name}」的步骤「${st.label}」停在了 ${st.status}`)
      }
    }
  })

  test('★★ 不许出现已经退场的写法：`inline:` 字符串参数 / 组名占位', () => {
    for (const tpl of WORKFLOW_TEMPLATES) {
      assert.ok(
        !/flow\(\s*['"]inline:/.test(tpl.code) && !/['"]inline:[^'"]*['"]/.test(tpl.code),
        `模板「${tpl.name}」用了 inline: 字符串——那会被当成字符串传给 flow（agents.map 炸）`,
      )
      assert.ok(
        !/group[AB]|组A|组B|allowedActions/.test(tpl.code),
        `模板「${tpl.name}」里还有已退场的概念（组 / 动作权限）`,
      )
    }
  })

  test('★ 每条都得说清它做什么（summary 非空、name 不重复）', () => {
    const names = new Set<string>()
    for (const tpl of WORKFLOW_TEMPLATES) {
      assert.ok(tpl.summary.trim() !== '', `模板「${tpl.name}」没有 summary`)
      assert.ok(!names.has(tpl.name), `模板名重复：${tpl.name}`)
      names.add(tpl.name)
    }
  })

  test('★ 至少一条演示「人放行用 reuseOutput」（那是我们最想让人看到的写法）', () => {
    assert.ok(
      WORKFLOW_TEMPLATES.some((t) => t.code.includes('reuseOutput')),
      '没有人放行的真实写法，模板就不算"有用"',
    )
  })

  /*
   * ★★ 2026-11（D318 之后复查模板时补的三条）：模板是"照抄再改"的**起点**，
   *    它给错的写法，使用者就会一路错下去——而且错法是**静默**的（不报错、跑得通）。
   *
   *   ① 判定函数必须与 `api.md` §3.2 **逐字相同**。模板原来给的是一句缩写
   *      `意见.includes('不通过')`，实测五份样例里判反三份，最坏的一份是
   *      `['结论：不通过']`（把关员分几段输出时 `message` 就是数组）——
   *      它判 **pass**，也就是**坏稿放行**。同一件事两个真相正是本仓库最怕的那种缺陷。
   */
  test('★★ 模板里的判定函数与 api.md §3.2 逐字相同（不许自己缩写）', () => {
    const 段 = 判定段(readFileSync(MATERIAL, 'utf8'))
    const 带判定的 = WORKFLOW_TEMPLATES.filter((t) => t.code.includes('const 判定'))
    assert.ok(带判定的.length >= 1, '没有一个模板演示机器把关——那 §3.2 那段就没人照抄了')
    for (const tpl of 带判定的) {
      assert.ok(
        tpl.code.includes(段),
        `模板「${tpl.name}」的判定函数与 api.md §3.2 不一致（照抄它，别自己缩写）`,
      )
    }
  })

  /*
   *   ② 机器把关的模板里，**把关句柄必须显式写 `resume: false`**（D318 的约定）：
   *      句柄默认续会话，把关者不写就会带着自己上一轮的结论与前一版稿子重新判。
   *      模板不给这条，生成者与使用者照抄出来的把关者就都是"续会话"的。
   */
  test('★★ 机器把关的把关句柄显式写 `resume: false`（D318：把关者每轮新会话）', () => {
    for (const tpl of WORKFLOW_TEMPLATES.filter((t) => t.code.includes('const 判定'))) {
      assert.match(
        tpl.code,
        /agent\('[^']*',\s*判定,\s*\{\s*resume:\s*false\s*\}\)/,
        `模板「${tpl.name}」把判定函数绑上去了，但没写 { resume: false }——把关者会续会话`,
      )
    }
  })

  /*
   *   ③ 每条模板的交付物都要**落成工作目录里的文件**（原则 1）。模板原来五条全是
   *      "某一步的对话文本"，而真机事故就是"跑完以后人在工作目录里找不到文章"。
   *      判据最松的那一档：代码里既要出现"写到/写入"，也要出现一个 `.md` 文件名。
   */
  test('★ 每条模板的交付物都落成工作目录里的文件（原则 1：写到 + 一个 .md 文件名）', () => {
    for (const tpl of WORKFLOW_TEMPLATES) {
      const 会写 = /写到|写入/.test(tpl.code)
      const 有文件名 = /[^\s'"]*\.md(?![a-z])/i.test(tpl.code)
      assert.ok(
        会写 && 有文件名,
        `模板「${tpl.name}」没有把交付物落成文件（会写=${会写} 有文件名=${有文件名}）`,
      )
    }
  })
})
