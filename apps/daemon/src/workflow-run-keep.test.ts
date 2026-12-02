/**
 * **`keepInterruptedWorkflows`：夹具 daemon 启动时不对账（D415 的反面口子）。**
 *
 * ⚠️ 这条判据存在的理由是**一条真实的红**：布局探针要量「等人确认」那一帧的 GateCard
 * （`tasks.wfRunGateCard`），而它只能先往 `workflow-runs/` 落一条 `waiting-human` 的
 * 夹具、再重启 daemon 让新进程读进来。D415 的启动对账恰好在那一刻把这条记录标成
 * `failed`（理由写着"daemon 重启时这条编排正停在「等人确认」…"）⇒ **夹具被自己的重启
 * 杀掉**，那条探针判据从 D415 落地起就一直红，而 D415 本身完全正确。
 *
 * 所以给夹具 daemon 一个开关：带 `keepInterruptedWorkflows: true` 时启动不碰这些记录。
 * 这条判据钉两件事：
 *   ① **带开关**：`waiting-human` 原样留着（盘上也不许被改写）——探针的 GateCard 才能画出来；
 *   ② **不带开关**（默认）：照 D415 标成 `failed` 并写清理由——否则"给探针开的口子"
 *      会变成"重启对账其实可以不做"。
 *
 * 顺带钉一件诚实的事：状态留着**不等于**能继续。那条 gate 的等待器在夹具 daemon 里
 * 从来不存在，所以点「通过」必须被拒（`400`），而不是假成功。
 *
 * ⚠️ 假后端（NFR-T-01：测试绝不调真 CLI）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { WorkflowRun } from '@agentdeck/orchestration'
import type { Workflow } from './workflows.ts'
import { saveWorkflow, saveWorkflowRun, workflowRunPath } from './workflows.ts'
import { startDaemon, type DaemonHandle } from './server.ts'
import { stubRuntimeBackend } from './testing/stub-runtime.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const GATE_TEXT = '文章已完成，请过目'

/** 造一条"上个进程留下的、停在 gate"的运行（形状与 D316 真机现场一致）。 */
function interruptedRun(id: string, workflowId: string): WorkflowRun {
  return {
    id,
    issueId: 'iss-keep-1',
    workflowId,
    workDir: null,
    status: 'waiting-human',
    steps: [
      {
        seq: 0,
        kind: 'loop',
        label: `把关循环 · 探针用的目录执行者 ⇄ 等人确认`,
        nodeId: null,
        prompt: '{{task}}',
        gateText: GATE_TEXT,
        runIds: [],
        status: 'waiting-human',
        startedAt: 1000,
        finishedAt: null,
        rounds: [{ runIds: [], gate: null }],
      },
    ],
    gateFeedback: null,
    taskAppend: null,
    error: null,
    createdAt: 1000,
    updatedAt: 2000,
  }
}

const workflow: Workflow = {
  id: 'wf-keep-1',
  workspaceId: 'ws-keep' as never,
  name: '夹具编排',
  code: `await gate('${GATE_TEXT}')`,
  source: 'manual',
  templateKey: null,
  inlineAgents: [],
  createdAt: 1,
  updatedAt: 1,
}

async function boot(
  tag: string,
  opts: { keep: boolean },
): Promise<{ dir: string; handle: DaemonHandle }> {
  const dir = await makeTempDir(`workflow-run-keep-${tag}`)
  await saveWorkflow(dir, workflow)
  await saveWorkflowRun(dir, interruptedRun(`wfrun-${tag}`, workflow.id))
  const handle = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    backend: stubRuntimeBackend('claude'),
    ...(opts.keep ? { keepInterruptedWorkflows: true } : {}),
    onWarn: () => {},
    onInfo: () => {},
  })
  return { dir, handle }
}

let kept: { dir: string; handle: DaemonHandle }
let reconciled: { dir: string; handle: DaemonHandle }

before(async () => {
  kept = await boot('kept', { keep: true })
  reconciled = await boot('reconciled', { keep: false })
})

after(async () => {
  await kept?.handle.close()
  await reconciled?.handle.close()
  await cleanup(kept.dir)
  await cleanup(reconciled.dir)
})

async function runOf(base: string, id: string): Promise<WorkflowRun> {
  const res = await fetch(`${base}/api/workflow-runs/${id}`)
  const body = (await res.json().catch(() => null)) as { run?: WorkflowRun } | null
  return body?.run as WorkflowRun
}

describe('★★★ 夹具 daemon 不对账（`keepInterruptedWorkflows`）', () => {
  test('★★ 带这个开关：`waiting-human` 原样留着，盘上也不被改写（探针的 GateCard 靠它）', async () => {
    const run = await runOf(kept.handle.url, 'wfrun-kept')
    assert.equal(run.status, 'waiting-human', '夹具就是要这一态；被标成 failed 就没得量了')
    assert.equal(run.steps[0]!.status, 'waiting-human')
    assert.equal(run.error, null, '没有被对账，就不该多出一个失败理由')
    const onDisk = JSON.parse(await readFile(workflowRunPath(kept.dir, 'wfrun-kept'), 'utf8')) as
      | WorkflowRun
      | undefined
    assert.equal(onDisk?.status, 'waiting-human', '对账的写盘发生在启动期，这里必须一个字都没动')
  })

  test('★★★ 不带（默认）：照 D415 标成 failed 并写清理由——这个口子不许变成"重启可以不对账"', async () => {
    const run = await runOf(reconciled.handle.url, 'wfrun-reconciled')
    assert.equal(run.status, 'failed')
    assert.match(String(run.error), /daemon 重启时/)
    assert.equal(run.steps[0]!.status, 'failed')
  })

  test('★ 状态留着也不算"能继续"：那条 gate 的等待器从来不存在 ⇒ 点「通过」被拒', async () => {
    const res = await fetch(`${kept.handle.url}/api/workflow-runs/wfrun-kept/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(
      res.status,
      400,
      `没有在等的 gate 就不许假成功（假成功会把记录改成 running，然后一步都不动）`,
    )
    assert.equal((await runOf(kept.handle.url, 'wfrun-kept')).status, 'waiting-human')
  })
})
