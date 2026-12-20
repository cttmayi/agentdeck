/**
 * **任务 / 定时任务 → 编排**（D384）。
 *
 * 使用者的要求：「先在任务和定时任务 加上编排，后面我们再讨论去重方案」。
 *
 * 这条链路以前是**单向**的：只有「发起一条编排」会在后台顺手建一条任务
 * （`POST /api/workflows/:id/run` ⇒ 建 issue + 运行实例）。反向的两个入口都不存在——
 * 手动建的任务只能用**一个 agent** 跑（`POST /api/runs`），定时任务也只能挂一个 agent。
 *
 * 现在补上两个入口，共用同一个「用既有任务起一次编排」的实现：
 *   · `POST /api/issues/:id/run-workflow`（「新建任务」里选"用编排"就走它）；
 *   · 定时任务的 `executorType: 'workflow'`（触发时建任务 + 起编排）。
 *
 * 这一组判据钉五件事：
 *   ① 运行实例**挂在那条任务上**（`issueId`）——`{{task}}`、节点 run 的 subject、
 *      运行画面按任务反查，全都指着它；
 *   ② `{{task}}` 拿到的是**这条任务的描述**（空描述回落标题——短句子本来就没有描述，
 *      空串交给 agent 是静默的错）；
 *   ③ 任务的来源变成"来自编排"（任务列表按它分组），但**已有的来源不被覆盖**
 *      （"这条任务是哪个定时任务建的"比"后来被谁跑过"更长久）；
 *   ④ 编排跑完，任务跟着到 `done`；
 *   ⑤ 定时任务挂编排：建任务 + 起编排；上次还在跑 ⇒ 本次跳过（无人值守不许并发）。
 *
 * ⚠️ 假后端（NFR-T-01：测试绝不调真 CLI）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import type { Issue } from '@agentdeck/protocol'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/** 假后端：吐一句话就收工（每次节点 run 都用它）。 */
class InstantBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(_opts: ExecOptions): Promise<AgentSession> {
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '编排节点产出。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: '编排节点产出。',
        durationMs: 1,
        sessionId: 'wf-task-session',
        usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 100, costSource: 'provider' },
        exitCode: 0,
      }),
      async cancel() {
        queue.close()
      },
      lastActivityAt: () => Date.now(),
    }
  }
}

let dataDir: string
let daemon: DaemonHandle

const json = async (path: string, init?: RequestInit): Promise<{ status: number; body: any }> => {
  const res = await fetch(`${daemon.url}${path}`, init)
  return { status: res.status, body: await res.json().catch(() => null) }
}
const postJson = (path: string, body: unknown): Promise<{ status: number; body: any }> =>
  json(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

/** 轮询直到条件成立（编排是后台跑的，接口只回 201）。 */
async function until<T>(
  read: () => Promise<T>,
  ok: (value: T) => boolean,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (ok(value)) return value
    if (Date.now() > deadline) throw new Error(`等到超时：最后一次读到 ${JSON.stringify(value)}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const workflowRun = (id: string): Promise<{ run: any }> =>
  json(`/api/workflow-runs/${id}`).then((r) => r.body as { run: any })

before(async () => {
  dataDir = await makeTempDir('workflow-from-task')
  daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend: new InstantBackend(),
    onWarn: () => {},
    onInfo: () => {},
  })
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
})

/** 造一个执行者 + 一条编排（节点 = 那个执行者，任务书 = `{{task}}`）。 */
async function makeWorkflow(name: string): Promise<{ agentId: string; workflowId: string }> {
  const agent = (await postJson('/api/agents', { name: `${name}执行者` })).body as { id: string }
  const wf = (
    await postJson('/api/workflows', {
      name,
      code: `await flow([agent('${name}执行者')], '{{task}}')`,
    })
  ).body as { workflow: { id: string } }
  return { agentId: agent.id, workflowId: wf.workflow.id }
}

describe('★★★ D384：用编排跑一条既有任务', () => {
  test('★★★ 任务 → 编排：{{task}} 是任务描述、运行挂在这条任务上、跑完任务变 done', async () => {
    const { workflowId } = await makeWorkflow('任务编排')
    const issue = (
      await postJson('/api/issues', {
        title: '今天的选题',
        description: '写一篇关于上下文缓存的文章',
      })
    ).body as Issue

    const started = await postJson(`/api/issues/${issue.id}/run-workflow`, { workflowId })
    assert.equal(started.status, 201, JSON.stringify(started.body))
    const wfRun = started.body.run as { id: string; issueId: string; workflowId: string }
    assert.equal(wfRun.issueId, issue.id, '运行实例要挂在这条任务上')
    assert.equal(wfRun.workflowId, workflowId)

    // ① 节点 run 的 prompt 里是任务描述（`{{task}}` 被换成它）
    const step = await until(
      async () => (await workflowRun(wfRun.id)).run,
      (run) => run.steps.length > 0 && run.steps[0].runIds.length > 0,
    )
    assert.ok(
      String(step.steps[0].prompt).includes('写一篇关于上下文缓存的文章'),
      `第一步的任务书要带任务描述，实际：${String(step.steps[0].prompt)}`,
    )

    // ② 跑完：编排 done、任务 done（与编排自己建的任务同一套收口）
    await until(
      async () => (await workflowRun(wfRun.id)).run,
      (run) => run.status === 'done',
    )
    const after = await until(
      () => daemon.store.getIssue(issue.id as never),
      (row) => row !== null && row.status === 'done',
    )
    assert.equal(after?.status, 'done')
    // ③ 来源变成"来自编排"（任务列表按它分组）
    assert.deepEqual(after?.source, {
      kind: 'workflow',
      workflowId,
      workflowName: '任务编排',
    })
  })

  test('★★ 只有标题（没有描述）⇒ `{{task}}` 回落标题，不是空串', async () => {
    const { workflowId } = await makeWorkflow('标题兜底')
    const issue = (await postJson('/api/issues', { title: '只有标题的一句话' })).body as Issue
    assert.equal(issue.description, '', '前提：这条任务没有描述')
    const started = await postJson(`/api/issues/${issue.id}/run-workflow`, { workflowId })
    assert.equal(started.status, 201)
    const wfRun = started.body.run as { id: string }
    const step = await until(
      async () => (await workflowRun(wfRun.id)).run,
      (run) => run.steps.length > 0,
    )
    assert.ok(
      String(step.steps[0].prompt).includes('只有标题的一句话'),
      `空描述要回落标题（空串交给 agent 是静默的错），实际：${String(step.steps[0].prompt)}`,
    )
  })

  test('★★ 已有的来源不被覆盖（来自定时任务的任务，跑完编排仍记着那个定时任务）', async () => {
    const { workflowId } = await makeWorkflow('保留来源')
    const issue = (
      await postJson('/api/issues', {
        title: '来自定时任务的一条',
        description: '接着做',
        // ★ 用 POST /api/issues 直接给 source 不被接受（只有平台自己写），所以这里
        //   先用 store 写一条带 schedule 来源的任务——模拟"定时任务建出来的那条"。
      })
    ).body as Issue
    await daemon.store.insertIssue({
      ...(await daemon.store.getIssue(issue.id as never))!,
      source: { kind: 'schedule', scheduleId: 's-1', scheduleName: '日报' },
    })
    assert.equal((await postJson(`/api/issues/${issue.id}/run-workflow`, { workflowId })).status, 201)
    const after = await daemon.store.getIssue(issue.id as never)
    assert.deepEqual(after?.source, { kind: 'schedule', scheduleId: 's-1', scheduleName: '日报' })
  })

  test('★ 校验：缺 workflowId ⇒ 400；编排不存在 ⇒ 404；任务不存在 ⇒ 404', async () => {
    const issue = (await postJson('/api/issues', { title: '校验用' })).body as Issue
    assert.equal((await postJson(`/api/issues/${issue.id}/run-workflow`, {})).status, 400)
    assert.equal(
      (await postJson(`/api/issues/${issue.id}/run-workflow`, { workflowId: 'no-such-wf' })).status,
      404,
    )
    assert.equal(
      (await postJson('/api/issues/no-such-issue/run-workflow', { workflowId: 'x' })).status,
      404,
    )
  })
})

describe('★★★ D384：定时任务挂编排', () => {
  test('★★★ 触发 ⇒ 建任务（名字 - 时间）+ 起编排；记录里点出是哪条编排', async () => {
    const { workflowId } = await makeWorkflow('定时编排')
    const created = await postJson('/api/schedules', {
      name: '每天的日报',
      cron: '0 9 * * *',
      executorType: 'workflow',
      executorId: workflowId,
      taskText: '{{date}} 写一篇今天的日报',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const scheduleId = created.body.id as string

    const triggered = await postJson(`/api/schedules/${scheduleId}/trigger`, {})
    assert.equal(triggered.status, 200, JSON.stringify(triggered.body))
    const record = triggered.body.records[0] as {
      status: string
      issueId: string | null
      runId: string | null
      note: string | null
    }
    assert.equal(record.status, 'triggered')
    assert.ok(record.issueId, '要记下这次触发建的任务')
    assert.equal(record.runId, null, '编排没有单一 run id（一次运行派生多条）')
    assert.ok(
      String(record.note).includes('定时编排'),
      `记录要说出是哪条编排：${String(record.note)}`,
    )

    // 任务：标题「名字 - 时间」、来源=定时任务、跑完 done
    const issue = await until(
      () => daemon.store.getIssue(record.issueId as never),
      (row) => row !== null && row.status === 'done',
    )
    assert.match(issue?.title ?? '', /^每天的日报 - \d{2}:\d{2}$/)
    assert.deepEqual((issue?.source as any)?.kind, 'schedule')
    // 运行实例挂在同一条任务上
    const runs = (await json('/api/workflow-runs')).body as { items: Array<{ issueId: string; status: string }> }
    assert.ok(
      runs.items.some((r) => r.issueId === record.issueId && r.status === 'done'),
      `这条任务要有一次跑完的编排运行：${JSON.stringify(runs.items.map((r) => [r.issueId, r.status]))}`,
    )
  })

  test('★★★ Webhook 驱动编排：任务来源仍是 Webhook，不会写成定时', async () => {
    const { workflowId } = await makeWorkflow('Webhook 编排')
    const created = await postJson('/api/triggers', {
      name: 'Webhook 编排入口',
      source: {
        kind: 'webhook',
        eventHeader: 'x-event-type',
        deliveryHeader: 'x-delivery-id',
        signatureHeader: 'x-hub-signature-256',
        secretEnv: null,
      },
      executorType: 'workflow',
      executorId: workflowId,
      taskText: '处理 {{eventType}}',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const trigger = created.body as { id: string; webhookUrl: string }
    const delivered = await fetch(`${daemon.url}${trigger.webhookUrl}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-event-type': 'build.failed',
        'x-delivery-id': 'workflow-webhook-delivery-1',
      },
      body: JSON.stringify({ message: 'boom' }),
    })
    assert.equal(delivered.status, 202)

    type TriggerRecord = { issueId: string | null; runId: string | null }
    const record = await until<TriggerRecord | null>(
      async () => {
        const body = (await json(`/api/triggers/${trigger.id}`)).body as {
          schedule?: { records?: TriggerRecord[] }
        }
        return body.schedule?.records?.find((item) => item.issueId !== null) ?? null
      },
      (item) => item !== null,
    )
    assert.ok(record?.issueId)
    const issue = await daemon.store.getIssue(record.issueId as never)
    assert.deepEqual(issue?.source, {
      kind: 'webhook',
      triggerId: trigger.id,
      triggerName: 'Webhook 编排入口',
    })
  })

  test('★★ 编排按启动方式新建或复用任务：新任务独立分配目录，延续任务沿用原目录', async () => {
    const { workflowId } = await makeWorkflow('原目录编排')
    /**
     * 这一次触发里，节点 run 实际用的工作目录。
     *
     * ⚠️ 不能"取 run 列表最后一条"：那个接口的排序不是提交顺序，而且别的用例的
     *   run 也在里面（实测踩到：两次触发读到同一条，于是"新启动"那条假红）。
     *   按**这次的 issueId** 反查编排运行的步骤链，才指得准。
     */
    const firedDir = async (issueId: string, completedRuns: number): Promise<string> => {
      const runs = (await json('/api/workflow-runs')).body as {
        items: Array<{
          issueId: string
          createdAt: number
          status: string
          steps: Array<{ runIds: string[] }>
        }>
      }
      const matching = runs.items
        .filter((r) => r.issueId === issueId && r.status === 'done')
        .sort((left, right) => right.createdAt - left.createdAt)
      assert.ok(matching.length >= completedRuns, `issue ${issueId} 应有 ${completedRuns} 个已完成运行`)
      const run = matching[0]
      const runId = run?.steps.flatMap((st) => st.runIds)[0]
      assert.ok(runId, `这次触发要有节点 run（issue ${issueId}）`)
      const detail = (await json(`/api/runs/${runId}`)).body as { workDir: string | null }
      assert.ok(detail.workDir, '节点 run 要有工作目录')
      return detail.workDir
    }
    const triggerTwice = async (
      resumeMode: 'fresh' | 'resume',
    ): Promise<{ dirs: [string, string]; issues: [string, string] }> => {
      const created = await postJson('/api/schedules', {
        name: `编排-${resumeMode}`,
        cron: '0 9 * * *',
        executorType: 'workflow',
        executorId: workflowId,
        taskText: '写一篇',
        resumeMode,
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const scheduleId = created.body.id as string
      const dirs: string[] = []
      const issues: string[] = []
      for (let i = 0; i < 2; i += 1) {
        const t = await postJson(`/api/schedules/${scheduleId}/trigger`, {})
        assert.equal(t.status, 200, JSON.stringify(t.body))
        const record = t.body.records[0] as { status: string; issueId: string | null }
        assert.equal(record.status, 'triggered', JSON.stringify(t.body.records[0]))
        assert.ok(record.issueId)
        const issueId = record.issueId
        const expectedRuns = resumeMode === 'resume' ? i + 1 : 1
        await until(
          async () => (await json('/api/workflow-runs')).body as {
            items: Array<{ issueId: string; status: string }>
          },
          (page) =>
            page.items.filter((r) => r.issueId === issueId && r.status === 'done').length >=
            expectedRuns,
        )
        issues.push(issueId)
        dirs.push(await firedDir(issueId, expectedRuns))
      }
      return { dirs: [dirs[0]!, dirs[1]!], issues: [issues[0]!, issues[1]!] }
    }

    const fresh = await triggerTwice('fresh')
    assert.notEqual(fresh.dirs[1], fresh.dirs[0], '每次新建必须为每个任务独立分配目录')
    assert.notEqual(fresh.issues[1], fresh.issues[0], '每次新建必须创建新任务')

    const resume = await triggerTwice('resume')
    assert.equal(resume.dirs[1], resume.dirs[0], '延续模式必须沿用原任务目录')
    assert.equal(resume.issues[1], resume.issues[0], '延续模式必须复用同一个任务')
  })

  test('★★ 执行者编排不存在 ⇒ 创建定时任务就 400（不等到触发才静默失败）', async () => {
    const bad = await postJson('/api/schedules', {
      name: '坏编排',
      cron: '0 9 * * *',
      executorType: 'workflow',
      executorId: 'no-such-workflow',
      taskText: 'x',
    })
    assert.equal(bad.status, 400)
    assert.equal((bad.body as { code: string }).code, 'schedule_workflow_not_found')
  })

  test('★★ 上次那次编排还挂着（等人确认）⇒ 本次跳过，不并发烧钱', async () => {
    const agent = (await postJson('/api/agents', { name: '等待执行者' })).body as { id: string }
    const wf = (
      await postJson('/api/workflows', {
        name: '要人确认的编排',
        code: `await gate('请确认')`,
      })
    ).body as { workflow: { id: string } }
    void agent
    const created = await postJson('/api/schedules', {
      name: '等人确认的定时任务',
      cron: '0 9 * * *',
      executorType: 'workflow',
      executorId: wf.workflow.id,
      taskText: '跑一次',
    })
    assert.equal(created.status, 201)
    const scheduleId = created.body.id as string
    const first = await postJson(`/api/schedules/${scheduleId}/trigger`, {})
    assert.equal((first.body.records[0] as { status: string }).status, 'triggered')
    // 第一次停在 gate（waiting-human）——再触发一次必须跳过
    const second = await postJson(`/api/schedules/${scheduleId}/trigger`, {})
    assert.equal(
      (second.body.records[0] as { status: string }).status,
      'skipped',
      JSON.stringify(second.body.records[0]),
    )
  })
})
