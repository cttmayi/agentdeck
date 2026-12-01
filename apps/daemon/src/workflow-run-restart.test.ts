/**
 * **daemon 重启打断的编排：启动对账 + 唯一恢复正常出口（D415）。**
 *
 * 使用者的现场（2026-12-01）：编排停在 gate 等人确认 → 重启 daemon → 再点「否决」。
 * 以前发生的事：接口回 200、记录被改成 `running` + `gateFeedback: NO`，然后**一步都没动**
 * ——引擎 `executeWorkflow()` 与等 gate 的 `gateWaiters` 都在旧进程的内存里，重启后
 * 谁也不会被唤醒；而启动时只是把 `workflow-runs/*.json` 原样读回来，连"它已经不可能
 * 继续"这句话都没人说。运行画面于是长期停在自相矛盾的 `running` + `waiting-human`。
 *
 * 这一组判据从**真 daemon**上看三件事：
 *   ① 启动对账：那条运行被标成 `failed`，理由说清是重启打断、下一步按重试；
 *   ② 假成功没了：对已被打断的运行点「通过」不再 200（没有在等的 gate）；
 *   ③ 重试真能救回来：`retry-step` 重新起引擎，这次 gate 是**活的**，通过之后编排跑完。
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

let dataDir: string
let daemon: DaemonHandle

const RUN_ID = 'wfrun-interrupted-1'
const WORKFLOW_ID = 'wf-interrupted-1'

const GATE_TEXT = '文章已完成，请过目'

const json = async (path: string, init?: RequestInit): Promise<{ status: number; body: any }> => {
  const res = await fetch(`${daemon.url}${path}`, init)
  return { status: res.status, body: await res.json().catch(() => null) }
}
const post = (path: string): Promise<{ status: number; body: any }> =>
  json(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
const runOf = async (): Promise<WorkflowRun> =>
  (await json(`/api/workflow-runs/${RUN_ID}`)).body.run as WorkflowRun

/** 轮询直到条件成立（编排是后台跑的）。 */
async function until(ok: (run: WorkflowRun) => boolean, timeoutMs = 8000): Promise<WorkflowRun> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const run = await runOf()
    if (ok(run)) return run
    if (Date.now() > deadline) throw new Error(`等到超时：最后一次读到 ${JSON.stringify(run)}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

before(async () => {
  dataDir = await makeTempDir('workflow-run-restart')

  /*
   * 落一条**看起来还活着**的运行（模拟上一个 daemon 进程留下的：
   * 停在 gate 等人确认），再落它引用的那条编排——全部写在 daemon 启动之前，
   * 因为对账发生在读盘之后、对外服务之前。
   */
  const workflow: Workflow = {
    id: WORKFLOW_ID,
    workspaceId: 'ws-restart' as never,
    name: '重启测试编排',
    code: `await gate('${GATE_TEXT}')`,
    source: 'manual',
    templateKey: null,
    inlineAgents: [],
    createdAt: 1,
    updatedAt: 1,
  }
  await saveWorkflow(dataDir, workflow)

  const run: WorkflowRun = {
    id: RUN_ID,
    issueId: 'iss-restart-1',
    workflowId: WORKFLOW_ID,
    workDir: null,
    status: 'waiting-human',
    steps: [
      {
        seq: 0,
        kind: 'gate',
        label: `确认 · ${GATE_TEXT}`,
        nodeId: null,
        prompt: null,
        gateText: GATE_TEXT,
        runIds: [],
        status: 'waiting-human',
        startedAt: 1000,
        finishedAt: null,
      },
    ],
    gateFeedback: null,
    taskAppend: null,
    error: null,
    createdAt: 1000,
    updatedAt: 2000,
  }
  await saveWorkflowRun(dataDir, run)

  daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    /*
     * 假后端：NFR-T-01。这条编排一步 agent 都没有（只有 gate），但这个桩还兼着
     * "别去探测使用者真实安装的 claude"那件事（注入 backend 的夹具 daemon 不再探测）。
     */
    backend: stubRuntimeBackend('claude'),
    onWarn: () => {},
    onInfo: () => {},
  })
})

after(async () => {
  await daemon?.close()
  await cleanup(dataDir)
})

describe('★★★ D415：重启打断的编排（停在 gate）', () => {
  test('★★ 启动对账：那条运行被标成 failed，理由说清是重启打断 + 下一步按重试', async () => {
    const run = await runOf()
    assert.equal(run.status, 'failed', '还挂着 waiting-human 就是在骗人：引擎已经没了')
    assert.match(String(run.error), /daemon 重启时/)
    assert.match(String(run.error), /等人确认/)
    assert.match(String(run.error), /重试步骤/, '要指明唯一出口')
    assert.equal(run.steps[0]!.status, 'failed', '停在等待的步骤也要收口（否则卡片还画着"等你确认"）')
    // 落盘也得是这份（重启两次不该又变回 waiting-human）
    const onDisk = JSON.parse(await readFile(workflowRunPath(dataDir, RUN_ID), 'utf8')) as WorkflowRun
    assert.equal(onDisk.status, 'failed', '对账结果要落盘，否则下次启动又"活"了')
  })

  test('★★ 假成功没了：对已打断的运行点「通过」不再回 200', async () => {
    const res = await post(`/api/workflow-runs/${RUN_ID}/confirm`)
    assert.equal(
      res.status,
      400,
      `没有在等的 gate 就不许说成功（以前会 200 + 把记录改成运行中）：${JSON.stringify(res.body)}`,
    )
    assert.equal(res.body.error !== undefined, true)
    assert.equal((await runOf()).status, 'failed', '被拒之后状态不许被改写')
  })

  test('★★ 重试真能救回来：retry-step 重起引擎 → 这次 gate 是活的 → 通过后编排跑完', async () => {
    const retried = await post(`/api/workflow-runs/${RUN_ID}/retry-step`)
    assert.equal(retried.status, 200, JSON.stringify(retried.body))
    // 引擎重新跑到 gate：状态回到"等人确认"（这一次等待器在内存里，是真的）
    await until((r) => r.status === 'waiting-human')
    const confirmed = await post(`/api/workflow-runs/${RUN_ID}/confirm`)
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
    const done = await until((r) => r.status === 'done' || r.status === 'failed')
    assert.equal(done.status, 'done', `放行之后该跑完：${JSON.stringify(done.error)}`)
    assert.equal(done.steps[0]!.status, 'done')
    assert.equal(done.error, null, '救回来之后不该还留着"被打断"那句')
  })
})
