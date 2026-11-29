import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  SELFCHECK_FILE,
  SELFCHECK_PACK,
  renderWorkflowSelfCheck,
  writeWorkflowSelfCheck,
} from './candidate-inspection.ts'
import type { WorkflowCandidate } from './workflow-candidate.ts'
import type { RehearsalResult } from './workflow-rehearsal.ts'

/**
 * ★★ D395：**生成者看得见的自检报告**（`material/orchestration/selfcheck.md`）。
 *
 * 使用者的要求：「这个检查我希望智能体可以看见，通过迭代去修正」。所以报告要满足三件事：
 *   · **在它本来就会读的目录里**（`material/orchestration/`，与 D273 的 `available.md`
 *     同一位置、同一时机）——不往聊天首句里塞，那会给聊天开特殊路径；
 *   · **永远反映此刻**：每次起跑前重算覆盖写（`chat.ts` 在 `seedMaterial` **之后**写）；
 *   · **没有候选时也要有一句**，否则资料里指向它的那一行会指空。
 */

function candidate(over: { dir: string } & Partial<WorkflowCandidate>): WorkflowCandidate {
  const { dir, name, problems, ...rest } = over
  return {
    dir,
    name: name ?? dir,
    summary: '',
    agents: [],
    problems: problems ?? [],
    absDir: '/tmp/x',
    codeLines: 0,
    ...rest,
  }
}

describe('★★ D395：自检报告渲染', () => {
  test('没有候选 ⇒ 明说"还没有候选"，不让指向它的那一行指空', () => {
    const text = renderWorkflowSelfCheck([])
    assert.ok(text.includes('还没有候选'), text)
    assert.ok(text.includes('workflow-draft/'), '要告诉它候选写哪儿')
  })

  test('有候选 ⇒ 逐条列 ❌ / ⚠️，并写清这是"静态"检查', () => {
    const text = renderWorkflowSelfCheck([
      candidate({
        dir: '周报流水线',
        problems: [
          { level: 'error', message: '出现了绝对路径 /Users/x/y（改成相对路径）' },
          { level: 'warn', message: '承诺了跨期去重，但没有状态文件' },
        ],
      }),
    ])
    assert.ok(text.includes('`workflow-draft/周报流水线/`'), text)
    assert.ok(text.includes('❌ 出现了绝对路径'), text)
    assert.ok(text.includes('⚠️ 承诺了跨期去重'), text)
    assert.ok(text.includes('1 条 ❌ 与 1 条 ⚠️'), '要有总数，方便一眼判断要不要改')
    assert.ok(text.includes('静态'), '要写清它回答不了"跑得完跑不完"')
  })

  test('干净候选 ⇒ ✅', () => {
    const text = renderWorkflowSelfCheck([candidate({ dir: '干净流程' })])
    assert.ok(text.includes('✅ 1 条候选都没有查出问题'), text)
  })
})

/**
 * ★★ D396：预演那一段。它回答的是静态检查回答不了的："跑得完跑不完"。
 * 三种结果各有各的话：跑完 / 超时（多半死循环）/ 跑不完（带原因），
 * 外加"构造了没执行"的人（惰性语义下这一步等于不存在）。
 */
describe('★★ D396：自检里的预演那一段', () => {
  const base: RehearsalResult = {
    status: 'ok',
    stepCount: 3,
    steps: [],
    gates: 0,
    loopVerdicts: [],
    neverRan: [],
    error: null,
  }

  test('跑完了：说清几步、把关循环过没过、并声明"不验证真实产出"', () => {
    const text = renderWorkflowSelfCheck(
      [candidate({ dir: '干净流程' })],
      new Map([['干净流程', { ...base, loopVerdicts: ['pass'] }]]),
    )
    assert.ok(text.includes('预演'), text)
    assert.ok(text.includes('跑了 3 步'), text)
    assert.ok(text.includes('把关循环 1 个都通过了'), text)
    assert.ok(text.includes('不验证真实产出'), '假回复不写文件，必须说清这条边界')
  })

  test('★★ 构造了没执行的人 ⇒ 单独提示（惰性语义最容易犯的错）', () => {
    const text = renderWorkflowSelfCheck(
      [candidate({ dir: '干净流程' })],
      new Map([['干净流程', { ...base, neverRan: ['孤零零'] }]]),
    )
    assert.ok(text.includes("agent('孤零零')"), text)
    assert.ok(text.includes('等于不存在'), text)
  })

  test('超时与抛错各有各的话（不混成一句"跑不了"）', () => {
    const timeout = renderWorkflowSelfCheck(
      [candidate({ dir: 'a' })],
      new Map([['a', { ...base, status: 'timeout' as const }]]),
    )
    assert.ok(timeout.includes('超时'), timeout)
    assert.ok(timeout.includes('死循环'), timeout)

    const failed = renderWorkflowSelfCheck(
      [candidate({ dir: 'a' })],
      new Map([['a', { ...base, status: 'failed' as const, error: 'x is not defined' }]]),
    )
    assert.ok(failed.includes('跑不完'), failed)
    assert.ok(failed.includes('x is not defined'), '要把原因带出来')
  })
})

describe('★★ D395：自检报告落盘', () => {
  test('写到 material/orchestration/selfcheck.md；目录不存在时自己建', async () => {
    const root = await makeTempDir('selfcheck')
    try {
      const workDir = join(root, 'chat-x')
      const written = await writeWorkflowSelfCheck({
        workDir,
        candidates: [candidate({ dir: 'a', problems: [{ level: 'error', message: '有绝对路径' }] })],
      })
      assert.equal(written, true)
      const path = join(workDir, 'material', SELFCHECK_PACK, SELFCHECK_FILE)
      assert.ok(existsSync(path), '报告要落在 material/orchestration/selfcheck.md')
      assert.ok((await readFile(path, 'utf8')).includes('有绝对路径'))
    } finally {
      await cleanup(root)
    }
  })

  test('★ 落盘时会真的预演一遍：候选的 main.js 能被跑起来，报告里会出现"预演"', async () => {
    const root = await makeTempDir('selfcheck-rehearse')
    try {
      const workDir = join(root, 'chat-x')
      const dir = join(workDir, 'workflow-draft', '能跑的')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'main.js'), "const 写作 = agent('写作员')\nawait 写作.run('{{task}}')\n", 'utf8')
      const written = await writeWorkflowSelfCheck({
        workDir,
        candidates: [candidate({ dir: '能跑的', absDir: dir })],
      })
      assert.equal(written, true)
      const text = await readFile(join(workDir, 'material', SELFCHECK_PACK, SELFCHECK_FILE), 'utf8')
      assert.ok(text.includes('预演'), text)
      assert.ok(text.includes('跑完了'), text)
    } finally {
      await cleanup(root)
    }
  })
})
