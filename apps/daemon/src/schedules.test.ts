/**
 * 定时任务（2026-11，使用者立项）。
 *
 * 两层：
 *   · 纯函数层：模板变量渲染、cron 校验/人话描述、存储往返、任务文本切分；
 *   · 整链层（假后端，NFR-T-01）：起真 daemon → 建定时任务 → **手动触发或
 *     croner 到点触发** → 验证 issue + run + 触发记录落库。
 */

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import { startDaemon, type DaemonHandle } from './server.ts'
import {
  describeCron,
  legacySchedulesPath,
  loadSchedules,
  removeSchedule,
  renderScheduleTask,
  saveSchedule,
  scheduleVarsFor,
  triggerDirPath,
  validateCron,
  nextRunAt,
  type Schedule,
} from './schedules.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { savePendingEvent } from './trigger-runtime.ts'


// ────────────────────────────────────────────────────────────────
// 单元：模板变量
// ────────────────────────────────────────────────────────────────

describe('定时任务模板变量（触发时快照）', () => {
  const vars = scheduleVarsFor(new Date(2026, 10, 16, 9, 5, 0).getTime(), 12, 'run-1', 'run-0')

  test('★ scheduleVarsFor：日期/时刻/星期格式正确', () => {
    assert.equal(vars.date, '2026-11-16')
    assert.equal(vars.time, '09:05')
    assert.equal(vars.weekday, '周一')
    assert.equal(vars.count, 12)
    assert.equal(vars.runId, 'run-1')
    assert.equal(vars.lastRunId, 'run-0')
  })

  test('★ 渲染：六个变量全替换，不识别的 {{xxx}} 保留原样', () => {
    const out = renderScheduleTask(
      '{{date}} {{time}} {{weekday}} 第{{count}}期 run={{runId}} 上期={{lastRunId}} {{typo}}',
      vars,
    )
    assert.equal(out, '2026-11-16 09:05 周一 第12期 run=run-1 上期=run-0 {{typo}}')
  })

  test('★ lastRunId 首次为空 ⇒ 替换成空串，不留 {{lastRunId}} 字样', () => {
    const first = scheduleVarsFor(Date.now(), 1, 'run-1', null)
    const out = renderScheduleTask('上次={{lastRunId}}结束', first)
    assert.equal(out, '上次=结束')
  })
})

// ────────────────────────────────────────────────────────────────
// 单元：cron 工具
// ────────────────────────────────────────────────────────────────

describe('定时任务 cron 工具', () => {
  test('★ validateCron：合法返回 null，非法返回人话，空返回空提示', () => {
    assert.equal(validateCron('0 9 * * 1'), null)
    assert.equal(validateCron('*/30 * * * *'), null)
    assert.ok(validateCron('bad expr') !== null)
    assert.ok(validateCron('   ') !== null)
  })

  test('★ describeCron：表单生成的几类有人话描述，手填的复杂表达式显示原文', () => {
    assert.equal(describeCron('0 9 * * *'), '每天 09:00')
    assert.equal(describeCron('0 9 * * 1'), '每周 周一 09:00')
    assert.equal(describeCron('0 9 * * 1,3'), '每周 周一、周三 09:00')
    assert.equal(describeCron('0 9 1 * *'), '每月 1 日 09:00')
    assert.equal(describeCron('*/30 * * * *'), '每 30 分钟')
    assert.equal(describeCron('15 * * * *'), '每小时 15 分')
    // 2026-11 v8 定型新增的两档：工作日（区间 1-5）与每月最后一天（L）
    assert.equal(describeCron('0 9 * * 1-5'), '工作日（周一至周五）09:00')
    assert.equal(describeCron('0 9 L * *'), '每月最后一天 09:00')
    // 自定义模式手填：看不懂就不假装看懂
    assert.equal(describeCron('0 9 * * 1-5/2'), '0 9 * * 1-5/2')
  })

  test('★ nextRunAt：合法表达式给出未来时刻，非法返回 null', () => {
    const from = new Date(2026, 10, 11, 10, 0, 0) // 2026-11-11 周三
    const next = nextRunAt('0 9 * * 1', from)
    assert.ok(next !== null && next > from.getTime())
    // 周一 09:00：11-11 是周三，下一个周一是 11-16
    assert.equal(new Date(next!).getDate(), 16)
    assert.equal(nextRunAt('nope', from), null)
  })
})

// ────────────────────────────────────────────────────────────────
// 单元：存储往返 + 任务文本切分
// ────────────────────────────────────────────────────────────────

/** 一条定时任务夹具（字段与 `Schedule` 一致；正文里带变量，便于断言落点）。 */
function sampleSchedule(): Schedule {
  return {
    id: 'sched-1',
    workspaceId: 'ws' as Schedule['workspaceId'],
    name: '竞品周报',
    enabled: true,
    cron: '0 9 * * 1',
    executorType: 'agent',
    executorId: 'a-1',
    taskText: '{{date}} 竞品周报',
    workDir: null,
    resumeMode: 'fresh',
    createdAt: 1,
    updatedAt: 1,
    triggerCount: 3,
    lastRunId: 'run-9' as Schedule['lastRunId'],
    lastTriggerAt: 2,
    records: [
      { triggeredAt: 2, runId: 'run-9' as Schedule['records'][number]['runId'], issueId: 'i-9', status: 'triggered', note: null },
    ],
  }
}

describe('触发器目录存储', () => {
  test('★★ 一条触发器一个目录：配置、模板与运行态分开存放', async () => {
    const dir = await makeTempDir('schedules-store')
    try {
      await saveSchedule(dir, sampleSchedule())
      const { readFile } = await import('node:fs/promises')
      const base = triggerDirPath(dir, 'sched-1')

      const json = JSON.parse(await readFile(join(base, 'trigger.json'), 'utf8')) as Record<string, unknown>
      assert.equal(json['name'], '竞品周报')
      assert.equal('taskText' in json, false, 'trigger.json 里不许出现 taskText')
      assert.equal('continueTaskText' in json, false, 'trigger.json 里不许出现 continueTaskText')
      assert.equal('records' in json, false, 'trigger.json 里不许出现 records')
      assert.equal('triggerCount' in json, false, 'trigger.json 里不许出现运行计数')

      assert.equal(await readFile(join(base, 'create-task.md'), 'utf8'), '{{date}} 竞品周报')
      const state = JSON.parse(await readFile(join(base, 'runtime', 'state.json'), 'utf8')) as Record<string, unknown>
      assert.equal(state['triggerCount'], 3)
      // 记录一行一条、最老在前
      const lines = (await readFile(join(base, 'runtime', 'records.jsonl'), 'utf8')).trim().split('\n')
      assert.equal(lines.length, 1)
      assert.equal((JSON.parse(lines[0]!) as { status: string }).status, 'triggered')

      // 读回：三份拼成一条完整记录
      const loaded = await loadSchedules(dir)
      assert.equal(loaded.errors.length, 0)
      assert.equal(loaded.schedules.length, 1)
      const back = loaded.schedules[0]!
      assert.equal(back.name, '竞品周报')
      assert.equal(back.triggerCount, 3)
      assert.equal(back.taskText, '{{date}} 竞品周报')
      assert.equal(back.records[0]!.status, 'triggered')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 记录顺序：盘上最老在前、读回最新的在前（界面/接口顺序不变）', async () => {
    const dir = await makeTempDir('schedules-records')
    try {
      // 内存里新的在前（既有约定）；落盘时反着写
      await saveSchedule(dir, {
        ...sampleSchedule(),
        records: [
          { triggeredAt: 3, runId: 'r3' as never, issueId: 'i3', status: 'triggered', note: null },
          { triggeredAt: 2, runId: 'r2' as never, issueId: 'i2', status: 'triggered', note: null },
        ],
      })
      const loaded = await loadSchedules(dir)
      assert.deepEqual(
        loaded.schedules[0]!.records.map((r) => r.triggeredAt),
        [3, 2],
        '读回来仍是"新的在前"',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 一条坏掉不毁全部，而且要报出来（旧的"读成空数组"已删）', async () => {
    const dir = await makeTempDir('schedules-bad')
    try {
      await saveSchedule(dir, sampleSchedule())
      const { mkdir, writeFile } = await import('node:fs/promises')
      const bad = triggerDirPath(dir, 'sched-bad')
      await mkdir(bad, { recursive: true })
      await writeFile(join(bad, 'trigger.json'), '{坏', 'utf8')

      const loaded = await loadSchedules(dir)
      assert.deepEqual(
        loaded.schedules.map((x) => x.id),
        ['sched-1'],
        '好的那条照常读出来',
      )
      assert.equal(loaded.errors.length, 1)
      assert.match(loaded.errors[0]!, /sched-bad/)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 缺 create-task.md：这条照样列出但要说出来；记录坏一行不牵连其余', async () => {
    const dir = await makeTempDir('schedules-partial')
    try {
      await saveSchedule(dir, sampleSchedule())
      const { readFile, rm, writeFile } = await import('node:fs/promises')
      const base = triggerDirPath(dir, 'sched-1')
      await rm(join(base, 'create-task.md'))
      // 再往记录里掺一行坏的
      const good = await readFile(join(base, 'runtime', 'records.jsonl'), 'utf8')
      await writeFile(join(base, 'runtime', 'records.jsonl'), `${good}{坏行\n`, 'utf8')

      const loaded = await loadSchedules(dir)
      assert.equal(loaded.schedules.length, 1, '照样列出（不然使用者会以为它没了）')
      assert.equal(loaded.schedules[0]!.taskText, '')
      assert.equal(loaded.schedules[0]!.records.length, 1, '好的那行照读')
      assert.equal(loaded.errors.length, 2, '缺正文 + 坏一行各报一条')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 删一条 = 删它自己的目录（不牵连别的）', async () => {
    const dir = await makeTempDir('schedules-remove')
    try {
      await saveSchedule(dir, sampleSchedule())
      await saveSchedule(dir, { ...sampleSchedule(), id: 'sched-2', name: '第二条', createdAt: 2 })
      await removeSchedule(dir, 'sched-1')
      const loaded = await loadSchedules(dir)
      assert.deepEqual(
        loaded.schedules.map((x) => x.id),
        ['sched-2'],
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 老的 schedules.json 一次迁进目录；核对通过后**删掉老文件**、幂等', async () => {
    const dir = await makeTempDir('schedules-migrate')
    try {
      const { readFile, writeFile } = await import('node:fs/promises')
      await writeFile(legacySchedulesPath(dir), JSON.stringify([sampleSchedule()]), 'utf8')

      const first = await loadSchedules(dir)
      assert.equal(first.migrated?.migrated, 1)
      assert.equal(first.schedules.length, 1)
      assert.equal(first.schedules[0]!.taskText, '{{date}} 竞品周报')
      assert.equal(first.schedules[0]!.records.length, 1)

      // ★ D227：老文件删掉（核对通过后），也不再产生 `.migrated` 档案
      await assert.rejects(() => readFile(legacySchedulesPath(dir), 'utf8'))
      await assert.rejects(() => readFile(`${legacySchedulesPath(dir)}.migrated`, 'utf8'))

      const second = await loadSchedules(dir)
      assert.equal(second.migrated, null, '已归档 ⇒ 不再迁')
      assert.equal(second.schedules.length, 1)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 没有文件（从没建过）= 空；老文件是坏 JSON ⇒ 报错且不改名不删', async () => {
    const dir = await makeTempDir('schedules-empty')
    try {
      const empty = await loadSchedules(dir)
      assert.deepEqual(empty.schedules, [])
      assert.deepEqual(empty.errors, [])

      const { readFile, writeFile } = await import('node:fs/promises')
      await writeFile(legacySchedulesPath(dir), 'not json{{{', 'utf8')
      const loaded = await loadSchedules(dir)
      assert.deepEqual(loaded.schedules, [])
      assert.equal(loaded.migrated?.errors.length, 1)
      // 迁移不许掩盖坏数据：原文件原样还在
      assert.equal(await readFile(legacySchedulesPath(dir), 'utf8'), 'not json{{{')
    } finally {
      await cleanup(dir)
    }
  })
})

// ────────────────────────────────────────────────────────────────
// 整链（假后端）
// ────────────────────────────────────────────────────────────────

/** 假后端：execute 直接产出结果，不做任何文件操作（定时任务的 run 不需要产物）。 */
class InstantBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    executedOptions.push(opts)
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: '定时任务产出。' })
    queue.close()
    return {
      messages: queue,
      result: Promise.resolve({
        status: 'completed',
        output: '定时任务产出。',
        durationMs: 1,
        sessionId: 'sched-session',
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

const executedOptions: ExecOptions[] = []

let dataDir: string
let daemon: DaemonHandle
let executorAgentId: string

const json = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> => {
  const res = await fetch(`${daemon.url}${path}`, init)
  return { status: res.status, body: await res.json().catch(() => null) }
}

const postJson = (path: string, body: unknown): Promise<{ status: number; body: unknown }> =>
  json(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const patchJson = (path: string, body: unknown): Promise<{ status: number; body: unknown }> =>
  json(path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

async function createWebhookTrigger(
  name: string,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; webhookUrl: string }> {
  const response = await postJson('/api/triggers', {
    name,
    source: {
      kind: 'webhook',
      eventHeader: 'x-event-type',
      deliveryHeader: 'x-delivery-id',
      signatureHeader: 'x-hub-signature-256',
      secretEnv: null,
    },
    whenBusy: 'queue',
    executorType: 'agent',
    executorId: executorAgentId,
    taskText: '处理 Webhook',
    ...overrides,
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body as { id: string; webhookUrl: string }
}

before(async () => {
  dataDir = await makeTempDir('schedules-e2e-data')
  daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend: new InstantBackend(),
    onWarn: () => {},
    onInfo: () => {},
  })
  const agents = await json('/api/agents')
  // ⚠️ 2026-11（S4）：角色退场 ⇒ 首启只播一个通用 agent，直接取它。
  const list = (agents.body as { agents: Array<{ id: string; builtin?: boolean }> }).agents
  executorAgentId = list[0]!.id
})

after(async () => {
  await daemon.close()
  await cleanup(dataDir)
})

describe('定时任务整链（建 → 触发 → run → 记录）', () => {
  test('croner 自动到点：启用、停用、改期后按最新配置调度', async () => {
    let triggerId: string | null = null
    try {
      const created = await postJson('/api/triggers', {
        name: '自动到点调度',
        enabled: false,
        source: { kind: 'schedule', cron: '* * * * * *', collector: null },
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '自动执行 {{time}}',
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      triggerId = (created.body as { id: string }).id
      const readRecords = async (): Promise<Array<{ runId: string | null }>> => {
        const response = await json(`/api/triggers/${triggerId}`)
        const schedule = (response.body as {
          schedule?: { records?: Array<{ runId: string | null }> }
        }).schedule
        return schedule?.records ?? []
      }

      await new Promise((resolve) => setTimeout(resolve, 1200))
      assert.equal((await readRecords()).length, 0, '停用的触发器不能自动到点执行')

      const enabled = await patchJson(`/api/triggers/${triggerId}`, { enabled: true })
      assert.equal(enabled.status, 200, JSON.stringify(enabled.body))
      const first = await waitForTriggerRecord(triggerId, (record) => record.runId !== null)
      const firstRunId = first.records.find((record) => record.runId !== null)!.runId!
      await waitForTerminal(firstRunId)

      const disabled = await patchJson(`/api/triggers/${triggerId}`, { enabled: false })
      assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
      await new Promise((resolve) => setTimeout(resolve, 300))
      const disabledCount = (await readRecords()).length
      await new Promise((resolve) => setTimeout(resolve, 1200))
      assert.equal((await readRecords()).length, disabledCount, '停用后不能再自动触发')

      const future = await patchJson(`/api/triggers/${triggerId}`, {
        enabled: true,
        source: { kind: 'schedule', cron: '0 0 1 1 *', collector: null },
      })
      assert.equal(future.status, 200, JSON.stringify(future.body))
      const futureCount = (await readRecords()).length
      await new Promise((resolve) => setTimeout(resolve, 1200))
      assert.equal((await readRecords()).length, futureCount, '启用到远期 cron 不能立即执行')

      const seenRunIds = new Set(
        (await readRecords())
          .map((record) => record.runId)
          .filter((runId): runId is string => runId !== null),
      )
      const rescheduled = await patchJson(`/api/triggers/${triggerId}`, {
        source: { kind: 'schedule', cron: '* * * * * *', collector: null },
      })
      assert.equal(rescheduled.status, 200, JSON.stringify(rescheduled.body))
      const updated = await waitForTriggerRecord(
        triggerId,
        (record) => record.runId !== null && !seenRunIds.has(record.runId),
      )
      const updatedRunId = updated.records.find(
        (record) => record.runId !== null && !seenRunIds.has(record.runId),
      )!.runId!
      await waitForTerminal(updatedRunId)
    } finally {
      if (triggerId !== null) {
        await patchJson(`/api/triggers/${triggerId}`, { enabled: false }).catch(() => undefined)
      }
    }
  })

  test('★ preview 接口：合法 cron 返回人话 + 下次触发；非法 cron → 400', async () => {
    const ok = await postJson('/api/schedules/preview', { cron: '0 9 * * 1-5' })
    assert.equal(ok.status, 200)
    const out = ok.body as { humanCron: string; nextRunAt: number }
    assert.equal(out.humanCron, '工作日（周一至周五）09:00')
    assert.ok(out.nextRunAt > Date.now())

    const bad = await postJson('/api/schedules/preview', { cron: 'not-a-cron' })
    assert.equal(bad.status, 400)
    const badOut = bad.body as { error: string; code: string }
    assert.equal(badOut.code, 'schedule_cron_invalid')
    assert.ok(badOut.error.length > 0)
  })

  test('★ 创建校验：空名字 / 坏 cron / 不存在的执行者 → 400；空任务模板回退默认值', async () => {
    assert.equal((await postJson('/api/schedules', { name: ' ', cron: '0 9 * * *', executorType: 'agent', executorId: executorAgentId, taskText: 'x' })).status, 400)
    assert.equal((await postJson('/api/schedules', { name: 'a', cron: 'bad', executorType: 'agent', executorId: executorAgentId, taskText: 'x' })).status, 400)
    assert.equal((await postJson('/api/schedules', { name: 'a', cron: '0 9 * * *', executorType: 'agent', executorId: 'no-such-agent', taskText: 'x' })).status, 400)
    const created = await postJson('/api/schedules', { name: 'a', cron: '0 9 * * *', executorType: 'agent', executorId: executorAgentId, taskText: '  ' })
    assert.equal(created.status, 201)
    assert.equal((created.body as { taskText: string }).taskText, '{{name}}')
    const scheduleId = (created.body as { id: string }).id

    await savePendingEvent(dataDir, scheduleId, {
      id: 'evt_pending-count',
      sourceId: scheduleId,
      type: 'recovery.test',
      receivedAt: Date.now(),
      occurredAt: Date.now(),
      correlationKey: 'schedule',
      payload: {},
      queuedAt: Date.now(),
      attempts: 0,
      nextAttemptAt: Date.now() + 60_000,
    })
    const listed = (await json('/api/schedules')).body as {
      items: Array<{ id: string; pendingEventCount: number }>
    }
    assert.equal(listed.items.find((item) => item.id === scheduleId)?.pendingEventCount, 1)
    const pendingDetail = (await json(`/api/schedules/${scheduleId}`)).body as {
      schedule: { pendingEventCount: number }
    }
    assert.equal(pendingDetail.schedule.pendingEventCount, 1)

    const patched = await patchJson(`/api/schedules/${(created.body as { id: string }).id}`, {
      taskText: '',
    })
    assert.equal(patched.status, 200)
    assert.equal((patched.body as { taskText: string }).taskText, '{{name}}')
  })

  test('工作目录来源边界：只有目录触发器可跟随，旧客户端显式目录仍按固定处理', async () => {
    const invalid = await postJson('/api/triggers', {
      name: '非法跟随',
      cron: '0 9 * * *',
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '不应创建',
      workDirMode: 'trigger-directory',
    })
    assert.equal(invalid.status, 400)
    assert.equal(
      (invalid.body as { code?: string }).code,
      'schedule_workdir_mode_invalid',
    )

    const root = await makeTempDir('trigger-explicit-fixed')
    try {
      const created = await postJson('/api/triggers', {
        name: '显式目录兼容',
        source: {
          kind: 'directory',
          root,
          include: ['**/*.log'],
          actions: ['added'],
          groupBy: 'top-subdirectory',
          settleMs: 0,
        },
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '处理日志',
        workDir: root,
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const view = created.body as { workDir: string | null; workDirMode: string }
      assert.equal(view.workDirMode, 'fixed')
      assert.equal(view.workDir, root)
    } finally {
      await cleanup(root)
    }
  })

  test('★ 工作目录：固定目录直接使用，自动分配每个新任务独立目录，延续任务沿用原目录', async () => {
    const wd = await makeTempDir('sched-workdir')
    try {
      const created = await postJson('/api/schedules', {
        name: '续跑任务',
        cron: '0 9 * * 1',
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '继续上次的工作：{{count}}',
        workDir: wd,
        resumeMode: 'resume',
      })
      assert.equal(created.status, 201, `创建失败：${JSON.stringify(created.body)}`)
      const sched = created.body as {
        id: string
        workDir: string | null
        resumeMode: string
      }
      assert.equal(sched.workDir, wd)
      assert.equal(sched.resumeMode, 'resume')

      const runIds: string[] = []
      const issueIds: string[] = []
      for (let i = 0; i < 2; i++) {
        const t = await postJson(`/api/schedules/${sched.id}/trigger`, {})
        assert.equal(t.status, 200, `第 ${i + 1} 次触发失败：${JSON.stringify(t.body)}`)
        const record = (t.body as {
          records: Array<{
            runId: string | null
            issueId: string | null
            status: string
            trace?: { source?: string; attempt?: number; dispatchDurationMs?: number }
          }>
        }).records[0]
        assert.ok(record && record.runId, `第 ${i + 1} 次要产生 run：${JSON.stringify(t.body)}`)
        assert.equal(record.trace?.source, 'schedule')
        assert.equal(record.trace?.attempt, 1)
        assert.ok((record.trace?.dispatchDurationMs ?? -1) >= 0)
        runIds.push(record.runId)
        issueIds.push(record.issueId!)
        await waitForTerminal(record.runId)
      }
      assert.equal(issueIds[1], issueIds[0], '延续同一个任务必须复用同一个任务')
      const resumedIssue = await daemon.store.getIssue(issueIds[0]! as never)
      assert.equal(resumedIssue?.title, '续跑任务', '延续任务默认标题不带时间')
      assert.deepEqual(resumedIssue?.source, {
        kind: 'schedule',
        scheduleId: sched.id,
        scheduleName: '续跑任务',
      })
      const wd1 = (await json(`/api/runs/${runIds[0]}`)).body as {
        workDir: string
        trigger?: string
      }
      const wd2 = (await json(`/api/runs/${runIds[1]}`)).body as { workDir: string }
      assert.equal(wd1.trigger, 'schedule')
      assert.equal(wd1.workDir, wd)
      assert.equal(wd2.workDir, wd)

      // 自动分配 + 每次新建：每个新任务各自分配目录，且不写回触发器配置。
      const createdFresh = await postJson('/api/schedules', {
        name: '每次新建但不换目录',
        cron: '0 9 * * 2',
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '每次新建',
        resumeMode: 'fresh',
      })
      assert.equal(createdFresh.status, 201)
      const freshSchedule = createdFresh.body as {
        id: string
        workDir: string | null
        workDirMode: string
        resumeMode: string
      }
      assert.equal(freshSchedule.workDir, null)
      assert.equal(freshSchedule.workDirMode, 'auto')
      assert.equal(freshSchedule.resumeMode, 'fresh')
      const freshRunIds: string[] = []
      const freshIssueIds: string[] = []
      for (let i = 0; i < 2; i++) {
        const t = await postJson(`/api/schedules/${freshSchedule.id}/trigger`, {})
        const record = (t.body as {
          records: Array<{ runId: string | null; issueId: string | null }>
        }).records[0]
        assert.ok(record && record.runId, `每次新建第 ${i + 1} 次触发失败：${JSON.stringify(t.body)}`)
        freshRunIds.push(record.runId)
        freshIssueIds.push(record.issueId!)
        await waitForTerminal(record.runId)
      }
      assert.notEqual(freshIssueIds[1], freshIssueIds[0], '每次新建必须创建新任务')
      const freshIssue = await daemon.store.getIssue(freshIssueIds[0]! as never)
      assert.match(freshIssue?.title ?? '', /^每次新建但不换目录 - \d{2}:\d{2}$/)
      const freshWd1 = (await json(`/api/runs/${freshRunIds[0]}`)).body as { workDir: string | null }
      const freshWd2 = (await json(`/api/runs/${freshRunIds[1]}`)).body as { workDir: string | null }
      assert.ok(freshWd1.workDir, '第一次触发要有自动分配目录')
      assert.ok(freshWd2.workDir, '第二个新任务也要有自动分配目录')
      assert.notEqual(freshWd2.workDir, freshWd1.workDir, '每个新任务应获得独立目录')
      assert.equal((await stat(freshWd1.workDir)).isDirectory(), true, '分配结果必须是真实目录')
      assert.equal((await stat(freshWd2.workDir!)).isDirectory(), true, '分配结果必须是真实目录')
      const freshView = (await json(`/api/schedules/${freshSchedule.id}`)).body as {
        schedule: { workDir: string | null; workDirMode: string }
      }
      assert.equal(freshView.schedule.workDir, null, '自动分配结果不能写回触发器')
      assert.equal(freshView.schedule.workDirMode, 'auto')
      const persisted = JSON.parse(
        await readFile(join(dataDir, 'triggers', freshSchedule.id, 'trigger.json'), 'utf8'),
      ) as { workDir: string | null; workDirMode: string }
      assert.equal(persisted.workDir, null, '自动分配结果不能写到 trigger.json')
      assert.equal(persisted.workDirMode, 'auto')

      // 自动分配 + 延续：第一次为新任务分配目录，后续复用任务、会话和目录。
      const createdResume = await postJson('/api/schedules', {
        name: '延续且固定目录',
        cron: '0 9 * * 3',
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '延续同一个任务',
        resumeMode: 'resume',
      })
      assert.equal(createdResume.status, 201)
      const resumeSchedule = createdResume.body as { id: string }
      const resumeRunIds: string[] = []
      const resumeIssueIds: string[] = []
      for (let i = 0; i < 2; i++) {
        const t = await postJson(`/api/schedules/${resumeSchedule.id}/trigger`, {})
        const record = (t.body as {
          records: Array<{ runId: string | null; issueId: string | null }>
        }).records[0]
        assert.ok(record && record.runId, `延续第 ${i + 1} 次触发失败：${JSON.stringify(t.body)}`)
        resumeRunIds.push(record.runId)
        resumeIssueIds.push(record.issueId!)
        await waitForTerminal(record.runId)
      }
      assert.equal(resumeIssueIds[1], resumeIssueIds[0], '延续模式必须复用同一个任务')
      const resumeWd1 = (await json(`/api/runs/${resumeRunIds[0]}`)).body as { workDir: string | null }
      const resumeWd2 = (await json(`/api/runs/${resumeRunIds[1]}`)).body as { workDir: string | null }
      assert.ok(resumeWd1.workDir, '延续模式第一次触发也要分配目录')
      assert.equal(resumeWd2.workDir, resumeWd1.workDir, '延续任务必须沿用原任务目录')
      const resumePersisted = JSON.parse(
        await readFile(join(dataDir, 'triggers', resumeSchedule.id, 'trigger.json'), 'utf8'),
      ) as { workDir: string | null }
      assert.equal(resumePersisted.workDir, null)

      // PATCH：改回 fresh + 清空目录，工作目录方式回到自动分配。
      const patched = await patchJson(`/api/schedules/${sched.id}`, {
        resumeMode: 'fresh',
        workDir: null,
      })
      assert.equal(patched.status, 200)
      const after = patched.body as {
        resumeMode: string
        workDir: string | null
        workDirMode: string
      }
      assert.equal(after.resumeMode, 'fresh')
      assert.equal(after.workDir, null)
      assert.equal(after.workDirMode, 'auto')
    } finally {
      await cleanup(wd)
    }
  })

  test('★ 立刻分配接口创建唯一的绝对目录', async () => {
    const first = await postJson('/api/workdirs/allocate', {})
    assert.equal(first.status, 200)
    const firstPath = (first.body as { path: string }).path
    assert.equal(isAbsolute(firstPath), true)
    assert.equal((await stat(firstPath)).isDirectory(), true)

    const second = await postJson('/api/workdirs/allocate', {})
    assert.equal(second.status, 200)
    const secondPath = (second.body as { path: string }).path
    assert.equal(isAbsolute(secondPath), true)
    assert.equal((await stat(secondPath)).isDirectory(), true)
    assert.notEqual(secondPath, firstPath)
  })

  test('★★ 切换工作目录方式不移动已有任务，之后的新任务才使用新设置', async () => {
    const nextDir = await makeTempDir('sched-mode-next')
    const created = await postJson('/api/schedules', {
      name: '切换目录方式',
      cron: '0 9 * * 4',
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '首次任务 {{count}}',
      continueTaskText: '延续任务 {{count}}',
      resumeMode: 'resume',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const scheduleId = (created.body as { id: string }).id
    try {
      const triggerOnce = async (): Promise<{
        issueId: string
        workDir: string
        inputText: string
      }> => {
        const response = await postJson(`/api/schedules/${scheduleId}/trigger`, {})
        assert.equal(response.status, 200, JSON.stringify(response.body))
        const record = (response.body as {
          records: Array<{ runId: string | null; issueId: string | null; status: string }>
        }).records[0]
        assert.ok(record?.runId && record.issueId && record.status === 'triggered')
        await waitForTerminal(record.runId)
        const run = (await json(`/api/runs/${record.runId}`)).body as {
          workDir: string
          inputText: string
        }
        return {
          issueId: record.issueId,
          workDir: run.workDir,
          inputText: run.inputText,
        }
      }

      const first = await triggerOnce()
      const continued = await triggerOnce()
      assert.equal(continued.issueId, first.issueId)
      assert.equal(continued.workDir, first.workDir)
      assert.equal(continued.inputText, '延续任务 2')

      const patched = await patchJson(`/api/schedules/${scheduleId}`, {
        workDirMode: 'fixed',
        workDir: nextDir,
      })
      assert.equal(patched.status, 200, JSON.stringify(patched.body))
      const stillContinued = await triggerOnce()
      assert.equal(stillContinued.issueId, first.issueId, '切换目录方式不能拆走已有任务')
      assert.equal(stillContinued.workDir, first.workDir, '已有任务继续使用已绑定目录')
      assert.equal(stillContinued.inputText, '延续任务 3')

      const freshMode = await patchJson(`/api/schedules/${scheduleId}`, {
        resumeMode: 'fresh',
      })
      assert.equal(freshMode.status, 200)
      const fresh = await triggerOnce()
      assert.notEqual(fresh.issueId, first.issueId, '每次新建才创建新任务')
      assert.equal(fresh.workDir, nextDir, '新任务使用新的固定目录')
      assert.equal(fresh.inputText, '首次任务 4')
    } finally {
      await cleanup(nextDir)
    }
  })

  test('★★ /api/triggers 的延续模式复用同一任务，并使用独立延续模板', async () => {
    const created = await postJson('/api/triggers', {
      name: '日志增量分析',
      cron: '0 9 * * *',
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '首次分析 {{count}}',
      continueTaskText: '分析增量 {{count}}，上次 {{lastRunId}}',
      resumeMode: 'resume',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const trigger = created.body as {
      id: string
      sourceKind: string
      continueTaskText: string | null
    }
    assert.equal(trigger.sourceKind, 'schedule')
    assert.equal(trigger.continueTaskText, '分析增量 {{count}}，上次 {{lastRunId}}')

    const triggerOnce = async (): Promise<{ runId: string; issueId: string }> => {
      const response = await postJson(`/api/triggers/${trigger.id}/trigger`, {})
      assert.equal(response.status, 200, JSON.stringify(response.body))
      const record = (response.body as {
        records: Array<{ runId: string | null; issueId: string | null; status: string }>
      }).records[0]
      assert.ok(record?.runId && record.issueId && record.status === 'triggered')
      await waitForTerminal(record.runId)
      return { runId: record.runId, issueId: record.issueId }
    }

    const first = await triggerOnce()
    const second = await triggerOnce()
    assert.equal(second.issueId, first.issueId, '延续模式必须复用同一个任务')

    const firstRun = (await json(`/api/runs/${first.runId}`)).body as {
      subject: { type: string; id: string }
      inputText?: string
    }
    const secondRun = (await json(`/api/runs/${second.runId}`)).body as {
      subject: { type: string; id: string }
      inputText?: string
    }
    assert.deepEqual(firstRun.subject, { type: 'issue', id: first.issueId })
    assert.deepEqual(secondRun.subject, { type: 'issue', id: first.issueId })
    assert.equal(firstRun.inputText, '首次分析 1')
    assert.equal(secondRun.inputText, `分析增量 2，上次 ${first.runId}`)

    const base = triggerDirPath(dataDir, trigger.id)
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(join(base, 'continue-task.md'), 'utf8'), trigger.continueTaskText)
    assert.equal(
      JSON.parse(await readFile(join(base, 'trigger.json'), 'utf8')).kind,
      'schedule',
    )
  })

  test('★★ 延续模式修改工作目录后仍沿用原任务目录，并继续原会话', async () => {
    const firstDir = await makeTempDir('sched-resume-dir-a')
    const nextDir = await makeTempDir('sched-resume-dir-b')
    try {
      const created = await postJson('/api/triggers', {
        name: '换目录重启',
        cron: '0 9 * * *',
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '首次任务 {{count}}',
        continueTaskText: '延续任务 {{count}}',
        workDir: firstDir,
        resumeMode: 'resume',
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const triggerId = (created.body as { id: string }).id

      const triggerOnce = async (): Promise<{
        runId: string
        issueId: string
        inputText: string
        workDir: string
      }> => {
        const response = await postJson(`/api/triggers/${triggerId}/trigger`, {})
        assert.equal(response.status, 200, JSON.stringify(response.body))
        const record = (response.body as {
          records: Array<{ runId: string | null; issueId: string | null; status: string }>
        }).records[0]
        assert.ok(record?.runId && record.issueId && record.status === 'triggered')
        await waitForTerminal(record.runId)
        const run = (await json(`/api/runs/${record.runId}`)).body as {
          inputText: string
          workDir: string
        }
        return {
          runId: record.runId,
          issueId: record.issueId,
          inputText: run.inputText,
          workDir: run.workDir,
        }
      }

      const first = await triggerOnce()
      const second = await triggerOnce()
      assert.equal(second.issueId, first.issueId)
      assert.equal(second.inputText, '延续任务 2')

      const patched = await patchJson(`/api/triggers/${triggerId}`, { workDir: nextDir })
      assert.equal(patched.status, 200, JSON.stringify(patched.body))

      const restarted = await triggerOnce()
      assert.equal(restarted.issueId, first.issueId, '改配置不能拆走已有任务')
      assert.equal(restarted.workDir, firstDir, '已有任务继续使用原工作目录')
      assert.equal(restarted.inputText, '延续任务 3')
      const restartedExec = executedOptions.find(
        (opts) => opts.workDir === firstDir && opts.prompt === '延续任务 3',
      )
      assert.ok(restartedExec)
      assert.equal(restartedExec.resumeSessionId, 'sched-session')

      const continued = await triggerOnce()
      assert.equal(continued.issueId, restarted.issueId)
      assert.equal(continued.workDir, firstDir)
      assert.equal(continued.inputText, '延续任务 4')
      const continuedExec = executedOptions.find(
        (opts) => opts.workDir === firstDir && opts.prompt === '延续任务 4',
      )
      assert.ok(continuedExec)
      assert.equal(continuedExec.resumeSessionId, 'sched-session')
    } finally {
      await cleanup(firstDir)
      await cleanup(nextDir)
    }
  })

  test('Webhook 验签头之外的整链：按关联键续接任务，重复投递不重复执行', async () => {
    const created = await postJson('/api/triggers', {
      name: 'Webhook 事件分析',
      source: {
        kind: 'webhook',
        eventHeader: 'x-event-type',
        deliveryHeader: 'x-delivery-id',
        signatureHeader: 'x-hub-signature-256',
        secretEnv: null,
      },
      whenBusy: 'queue',
      titleTemplate: '[Webhook] {{repo}}',
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '处理 {{eventType}}：{{title}}',
      resumeMode: 'resume',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const trigger = created.body as { id: string; webhookUrl: string; correlationKey: string }
    assert.equal(trigger.correlationKey, 'webhook')
    const send = (deliveryId: string, title: string, repo: string) =>
      fetch(`${daemon.url}${trigger.webhookUrl}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-event-type': 'issue.updated',
          'x-delivery-id': deliveryId,
        },
        body: JSON.stringify({ id: deliveryId, repo, title }),
      })

    const firstResponse = await send('delivery-1', '第一次', 'agentdeck')
    assert.equal(firstResponse.status, 202)
    const firstBody = (await firstResponse.json()) as { accepted: boolean; eventId: string }
    assert.equal(firstBody.accepted, true)

    const firstState = await waitForTriggerRecord(trigger.id, (record) => record.runId !== null)
    const firstRecord = firstState.records[0]!
    assert.ok(firstRecord.runId)
    await waitForTerminal(firstRecord.runId)
    await new Promise((resolve) => setTimeout(resolve, 700))

    const duplicateResponse = await send('delivery-1', '重复', 'agentdeck')
    assert.equal(duplicateResponse.status, 202)
    const duplicateBody = (await duplicateResponse.json()) as { duplicate?: boolean }
    assert.equal(duplicateBody.duplicate, true)
    const duplicateState = (await json(`/api/triggers/${trigger.id}`)).body as {
      schedule: {
        records: Array<{
          status: string
          eventId?: string
          note?: string | null
          trace?: { source?: string; dedupe?: string }
        }>
      }
    }
    const duplicateRecord = duplicateState.schedule.records.find(
      (record) => record.status === 'ignored',
    )
    assert.ok(duplicateRecord, '重复投递也要在触发记录中留下证据')
    assert.equal(duplicateRecord.eventId, firstBody.eventId)
    assert.equal(duplicateRecord.trace?.source, 'webhook')
    assert.equal(duplicateRecord.trace?.dedupe, 'duplicate-processed')
    assert.match(duplicateRecord.note ?? '', /此前已经处理/)

    const secondResponse = await send('delivery-2', '第二次', 'another-repo')
    assert.equal(secondResponse.status, 202)
    const secondState = await waitForTriggerRecord(
      trigger.id,
      (record) => record.runId !== null && record.runId !== firstRecord.runId,
    )
    const secondRecord = secondState.records[0]!
    assert.ok(secondRecord.runId)
    assert.equal(secondRecord.issueId, firstRecord.issueId, '相同关联键应复用原任务')
    await waitForTerminal(secondRecord.runId)

    const issue = await daemon.store.getIssue(firstRecord.issueId as never)
    assert.equal(issue?.title, '[Webhook] agentdeck')
    assert.deepEqual(issue?.source, {
      kind: 'webhook',
      triggerId: trigger.id,
      triggerName: 'Webhook 事件分析',
    })
    const firstRun = (await json(`/api/runs/${firstRecord.runId}`)).body as { trigger?: string }
    const secondRun = (await json(`/api/runs/${secondRecord.runId}`)).body as { trigger?: string }
    assert.equal(firstRun.trigger, 'webhook')
    assert.equal(secondRun.trigger, 'webhook')
    assert.equal(
      secondState.records.filter((record) => record.status === 'triggered').length,
      2,
      '重复投递不能再次生成运行',
    )
  })

  test('Webhook 停用时返回 404', async () => {
    const trigger = await createWebhookTrigger('停用的 Webhook', { enabled: false })
    const response = await fetch(`${daemon.url}${trigger.webhookUrl}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(response.status, 404)
  })

  test('Webhook 请求体不是 JSON 对象时返回 400', async () => {
    const trigger = await createWebhookTrigger('非法 Webhook')
    const response = await fetch(`${daemon.url}${trigger.webhookUrl}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    assert.equal(response.status, 400)
    const body = (await response.json()) as { error?: string }
    assert.match(body.error ?? '', /请求体不合法/)
  })

  test('Webhook 凭据环境变量缺失时返回 503', async () => {
    const secretEnv = `AGENTDECK_TEST_WEBHOOK_MISSING_${process.pid}_${Date.now()}`
    const previous = process.env[secretEnv]
    delete process.env[secretEnv]
    try {
      const trigger = await createWebhookTrigger('缺少凭据的 Webhook', {
        source: {
          kind: 'webhook',
          eventHeader: 'x-event-type',
          deliveryHeader: 'x-delivery-id',
          signatureHeader: 'x-hub-signature-256',
          secretEnv,
        },
      })
      const response = await fetch(`${daemon.url}${trigger.webhookUrl}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"id":"delivery-missing-secret"}',
      })
      assert.equal(response.status, 503)
      const body = (await response.json()) as { code?: string }
      assert.equal(body.code, 'webhook_secret_unavailable')
    } finally {
      if (previous === undefined) delete process.env[secretEnv]
      else process.env[secretEnv] = previous
    }
  })

  test('Webhook 验签不匹配时返回 401', async () => {
    const secretEnv = `AGENTDECK_TEST_WEBHOOK_BAD_SIGNATURE_${process.pid}_${Date.now()}`
    const previous = process.env[secretEnv]
    process.env[secretEnv] = 'test-webhook-secret'
    try {
      const trigger = await createWebhookTrigger('错误签名的 Webhook', {
        source: {
          kind: 'webhook',
          eventHeader: 'x-event-type',
          deliveryHeader: 'x-delivery-id',
          signatureHeader: 'x-hub-signature-256',
          secretEnv,
        },
      })
      const response = await fetch(`${daemon.url}${trigger.webhookUrl}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
        },
        body: '{"id":"delivery-bad-signature"}',
      })
      assert.equal(response.status, 401)
      const body = (await response.json()) as { code?: string }
      assert.equal(body.code, 'webhook_signature_invalid')
    } finally {
      if (previous === undefined) delete process.env[secretEnv]
      else process.env[secretEnv] = previous
    }
  })

  test('脚本采集整链：stdout 事件进入统一链路并渲染模板', async () => {
    const script = `console.log(JSON.stringify({type:'site.changed',eventId:'site-1',correlationKey:'site:openai',payload:{summary:'新文章'}}))`
    const created = await postJson('/api/triggers', {
      name: '网站更新采集',
      source: {
        kind: 'schedule',
        cron: '0 0 1 1 *',
        collector: {
          command: process.execPath,
          args: ['-e', script],
          timeoutMs: 5000,
          cwd: null,
        },
      },
      titleTemplate: '[站点] {{summary}}',
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '阅读新增内容：{{summary}}',
      resumeMode: 'resume',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const trigger = created.body as { id: string }
    const triggered = await postJson(`/api/triggers/${trigger.id}/trigger`, {})
    assert.equal(triggered.status, 200, JSON.stringify(triggered.body))
    const record = (triggered.body as {
      records: Array<{ runId: string | null; issueId: string | null; status: string }>
    }).records[0]
    assert.equal(record?.status, 'triggered')
    assert.ok(record?.runId && record.issueId)
    await waitForTerminal(record.runId)
    const run = (await json(`/api/runs/${record.runId}`)).body as { inputText?: string }
    assert.equal(run.inputText, '阅读新增内容：新文章')
    const issue = await daemon.store.getIssue(record.issueId as never)
    assert.equal(issue?.title, '[站点] 新文章')
  })

  test('脚本采集失败分支：超时、非零退出和输出超限都记录失败原因', async () => {
    const cases: Array<{
      name: string
      args: string[]
      timeoutMs: number
      expected: RegExp
    }> = [
      {
        name: '采集超时',
        args: ['-e', 'setTimeout(() => {}, 60_000)'],
        timeoutMs: 1000,
        expected: /采集脚本超过 1000 ms，已终止/,
      },
      {
        name: '采集退出码非零',
        args: ['-e', "console.error('collector boom'); process.exit(7)"],
        timeoutMs: 5000,
        expected: /采集脚本退出码 7：collector boom/,
      },
      {
        name: '采集输出超过上限',
        args: ['-e', "process.stdout.write('x'.repeat(4 * 1024 * 1024 + 1))"],
        timeoutMs: 5000,
        expected: /采集脚本输出超过 4 MiB/,
      },
    ]

    for (const item of cases) {
      const created = await postJson('/api/triggers', {
        name: item.name,
        source: {
          kind: 'schedule',
          cron: '0 0 1 1 *',
          collector: {
            command: process.execPath,
            args: item.args,
            timeoutMs: item.timeoutMs,
            cwd: null,
          },
        },
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '不应执行',
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const trigger = created.body as { id: string }
      const triggered = await postJson(`/api/triggers/${trigger.id}/trigger`, {})
      assert.equal(triggered.status, 200, JSON.stringify(triggered.body))
      const record = (triggered.body as {
        records: Array<{ runId: string | null; status: string; note: string | null }>
      }).records[0]
      assert.equal(record?.status, 'failed')
      assert.equal(record?.runId, null)
      assert.match(record?.note ?? '', item.expected)
    }
  })

  test('旧 script 输入归一为定时采集器，单独修改 cron 不会丢采集配置', async () => {
    const created = await postJson('/api/triggers', {
      name: '旧脚本采集',
      source: {
        kind: 'script',
        command: process.execPath,
        args: ['-e', ''],
        cron: '0 0 1 1 *',
        timeoutMs: 5000,
        cwd: null,
      },
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '检查更新',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const trigger = created.body as {
      id: string
      sourceKind: string
      source: unknown
      correlationKey: string
      whenBusy: string
    }
    const collector = {
      command: process.execPath,
      args: ['-e', ''],
      timeoutMs: 5000,
      cwd: null,
    }
    assert.equal(trigger.sourceKind, 'schedule')
    assert.deepEqual(trigger.source, {
      kind: 'schedule',
      cron: '0 0 1 1 *',
      collector,
    })
    assert.equal(trigger.correlationKey, '{{correlationKey}}')
    assert.equal(trigger.whenBusy, 'queue')

    const patched = await patchJson(`/api/triggers/${trigger.id}`, { cron: '0 0 2 1 *' })
    assert.equal(patched.status, 200, JSON.stringify(patched.body))
    assert.deepEqual((patched.body as { source: unknown }).source, {
      kind: 'schedule',
      cron: '0 0 2 1 *',
      collector,
    })
  })

  test('目录监听整链：稳定文件进入统一链路并创建任务', async () => {
    const root = join(dataDir, 'watch-root')
    await mkdir(join(root, 'BUG-7'), { recursive: true })
    const created = await postJson('/api/triggers', {
      name: '日志目录分析',
      source: {
        kind: 'directory',
        root,
        include: ['**/*.log'],
        actions: ['added', 'changed', 'removed'],
        groupBy: 'top-subdirectory',
        settleMs: 0,
      },
      correlationKey: '{{relativeDirectory}}',
      whenBusy: 'queue',
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '分析 {{relativeDirectory}}：{{changes}}；当前文件 {{files}}',
      resumeMode: 'resume',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const trigger = created.body as { id: string }
    await writeFile(join(root, 'BUG-7', 'app.log'), 'line 1\n')
    const state = await waitForTriggerRecord(trigger.id, (record) => record.runId !== null)
    const record = state.records[0]!
    assert.ok(record.runId && record.issueId)
    await waitForTerminal(record.runId)
    const issue = await daemon.store.getIssue(record.issueId as never)
    assert.deepEqual(issue?.source, {
      kind: 'directory',
      triggerId: trigger.id,
      triggerName: '日志目录分析',
    })
    const run = (await json(`/api/runs/${record.runId}`)).body as {
      inputText?: string
      trigger?: string
    }
    assert.equal(run.trigger, 'directory')
    assert.match(run.inputText ?? '', /BUG-7/)
    assert.match(run.inputText ?? '', /app\.log/)
    assert.match(run.inputText ?? '', /新增：BUG-7\/app\.log/)
  })

  test('目录按顶层目录整组：跨子目录保持同一任务和根目录，标题不带子名称', async () => {
    const root = await makeTempDir('trigger-group-all')
    try {
      const created = await postJson('/api/triggers', {
        name: '全部日志',
        source: {
          kind: 'directory',
          root,
          include: ['**/*.log'],
          actions: ['added'],
          groupBy: 'all',
          settleMs: 0,
        },
        correlationKey: '{{relativeDirectory}}',
        whenBusy: 'queue',
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '处理全部日志',
        resumeMode: 'resume',
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const trigger = created.body as { id: string }

      await new Promise((resolve) => setTimeout(resolve, 650))
      const seenRunIds = new Set<string>()
      const triggerAndWait = async (): Promise<{
        issueId: string
        workDir: string
        title: string
      }> => {
        const response = await postJson(`/api/triggers/${trigger.id}/trigger`, {})
        assert.equal(response.status, 200, JSON.stringify(response.body))
        const state = await waitForTriggerRecord(
          trigger.id,
          (item) => item.runId !== null && !seenRunIds.has(item.runId),
        )
        const record = state.records.find(
          (item) => item.runId !== null && !seenRunIds.has(item.runId),
        )
        assert.ok(record?.runId, '目录监听应产生一条新的已触发记录')
        seenRunIds.add(record.runId)
        await waitForTerminal(record.runId)
        const run = (await json(`/api/runs/${record.runId}`)).body as {
          workDir: string
          subject: { id: string }
        }
        const issue = await daemon.store.getIssue(run.subject.id as never)
        return {
          issueId: run.subject.id,
          workDir: run.workDir,
          title: issue?.title ?? '',
        }
      }

      await mkdir(join(root, 'A'), { recursive: true })
      await writeFile(join(root, 'A', 'a.log'), 'a\n')
      const first = await triggerAndWait()
      assert.equal(first.workDir, root)
      assert.equal(first.title, '全部日志', '顶层目录整组不提供子名称')

      await mkdir(join(root, 'B'), { recursive: true })
      await writeFile(join(root, 'B', 'b.log'), 'b\n')
      const second = await triggerAndWait()
      assert.equal(second.issueId, first.issueId)
      assert.equal(second.workDir, root)
      assert.equal(second.title, '全部日志')
    } finally {
      await cleanup(root)
    }
  })

  test('目录触发器默认跟随事件目录，并按顶层目录保持工作目录与任务线稳定', async () => {
    const root = await makeTempDir('trigger-follow-top')
    try {
      const created = await postJson('/api/triggers', {
        name: '日志目录跟随',
        source: {
          kind: 'directory',
          root,
          include: ['**/*.log', '**/*.txt'],
          actions: ['added'],
          groupBy: 'top-subdirectory',
          settleMs: 0,
        },
        correlationKey: '{{relativeDirectory}}',
        whenBusy: 'queue',
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '首次处理 {{relativeDirectory}}',
        continueTaskText: '延续处理 {{relativeDirectory}}',
        resumeMode: 'resume',
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const trigger = created.body as {
        id: string
        workDir: string | null
        workDirMode: string
      }
      assert.equal(trigger.workDirMode, 'trigger-directory')
      assert.equal(trigger.workDir, null)

      // 先让启动对账处理空目录，后续写入由监听和立即检查共同驱动。
      await new Promise((resolve) => setTimeout(resolve, 650))
      const seenRunIds = new Set<string>()
      const triggerAndWait = async (): Promise<{
        issueId: string
        workDir: string
        inputText: string
        title: string
      }> => {
        const response = await postJson(`/api/triggers/${trigger.id}/trigger`, {})
        assert.equal(response.status, 200, JSON.stringify(response.body))
        const state = await waitForTriggerRecord(
          trigger.id,
          (item) => item.runId !== null && !seenRunIds.has(item.runId),
        )
        const record = state.records.find(
          (item) => item.runId !== null && !seenRunIds.has(item.runId),
        )
        assert.ok(record?.runId, '目录监听应产生一条新的已触发记录')
        seenRunIds.add(record.runId)
        await waitForTerminal(record.runId)
        const run = (await json(`/api/runs/${record.runId}`)).body as {
          workDir: string | null
          inputText?: string
          subject: { type: string; id: string }
        }
        assert.ok(run.workDir)
        const issue = await daemon.store.getIssue(run.subject.id as never)
        return {
          issueId: run.subject.id,
          workDir: run.workDir,
          inputText: run.inputText ?? '',
          title: issue?.title ?? '',
        }
      }

      await mkdir(join(root, 'A', 'sub'), { recursive: true })
      await writeFile(join(root, 'A', 'alpha.txt'), 'alpha\n')
      const firstA = await triggerAndWait()
      assert.equal(firstA.workDir, join(root, 'A'))
      assert.equal(firstA.title, '日志目录跟随 - A')

      await writeFile(join(root, 'A', 'sub', 'new.log'), 'nested\n')
      const secondA = await triggerAndWait()
      assert.equal(secondA.issueId, firstA.issueId, '同一顶层目录应延续同一任务线')
      assert.equal(secondA.workDir, join(root, 'A'), '子目录变化不能把工作目录移走')
      assert.equal(secondA.title, '日志目录跟随 - A')
      assert.match(secondA.inputText, /延续处理/)

      await writeFile(join(root, 'app.log'), 'root\n')
      const rootRun = await triggerAndWait()
      assert.equal(rootRun.workDir, root)
      assert.notEqual(rootRun.issueId, firstA.issueId)
      assert.equal(rootRun.title, '日志目录跟随', '根组不提供子名称')

      await mkdir(join(root, 'B'), { recursive: true })
      await writeFile(join(root, 'B', 'beta.txt'), 'beta\n')
      const runB = await triggerAndWait()
      assert.equal(runB.workDir, join(root, 'B'))
      assert.notEqual(runB.issueId, firstA.issueId)
      assert.notEqual(runB.issueId, rootRun.issueId)
      assert.equal(runB.title, '日志目录跟随 - B')

      const configPath = join(triggerDirPath(dataDir, trigger.id), 'trigger.json')
      const config = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
      assert.equal(config['workDir'], null, '派生目录不能写回触发器配置')
      assert.equal(config['workDirMode'], 'trigger-directory')
    } finally {
      await cleanup(root)
    }
  })

  test('文件分组按所在目录派生工作目录；切换方式不移动已有任务，新任务才跟随', async () => {
    const root = await makeTempDir('trigger-follow-file')
    const fixedDir = await makeTempDir('trigger-follow-fixed')
    try {
      const created = await postJson('/api/triggers', {
        name: '文件目录跟随',
        source: {
          kind: 'directory',
          root,
          include: ['**/*.log'],
          actions: ['added', 'changed'],
          groupBy: 'file',
          settleMs: 0,
        },
        correlationKey: '{{relativeDirectory}}',
        whenBusy: 'queue',
        executorType: 'agent',
        executorId: executorAgentId,
        taskText: '首次处理 {{relativeDirectory}}',
        continueTaskText: '延续处理 {{relativeDirectory}}',
        workDir: fixedDir,
        resumeMode: 'resume',
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const trigger = created.body as {
        id: string
        workDir: string | null
        workDirMode: string
      }
      assert.equal(trigger.workDirMode, 'fixed')
      assert.equal(trigger.workDir, fixedDir)

      await new Promise((resolve) => setTimeout(resolve, 650))
      const runIds = new Set<string>()
      const triggerOnce = async (): Promise<{
        runId: string
        issueId: string
        workDir: string
        inputText: string
      }> => {
        const response = await postJson(`/api/triggers/${trigger.id}/trigger`, {})
        assert.equal(response.status, 200, JSON.stringify(response.body))
        const state = await waitForTriggerRecord(
          trigger.id,
          (item) => item.runId !== null && !runIds.has(item.runId),
        )
        const record = state.records.find(
          (item) => item.runId !== null && !runIds.has(item.runId),
        )
        assert.ok(record?.runId)
        runIds.add(record.runId)
        await waitForTerminal(record.runId)
        const run = (await json(`/api/runs/${record.runId}`)).body as {
          workDir: string | null
          inputText?: string
          subject: { id: string }
        }
        assert.ok(run.workDir)
        return {
          runId: record.runId,
          issueId: run.subject.id,
          workDir: run.workDir,
          inputText: run.inputText ?? '',
        }
      }

      const file = join(root, 'nested', 'bug', 'app.log')
      await mkdir(join(root, 'nested', 'bug'), { recursive: true })
      await writeFile(file, 'first\n')
      const first = await triggerOnce()
      assert.equal(first.workDir, fixedDir)
      assert.equal(first.inputText, '首次处理 nested/bug')

      const patched = await patchJson(`/api/triggers/${trigger.id}`, {
        workDirMode: 'trigger-directory',
      })
      assert.equal(patched.status, 200, JSON.stringify(patched.body))
      const modeView = patched.body as { workDir: string | null; workDirMode: string }
      assert.equal(modeView.workDirMode, 'trigger-directory')
      assert.equal(modeView.workDir, null)

      await writeFile(file, 'second\n')
      const second = await triggerOnce()
      const expectedDir = join(root, 'nested', 'bug')
      assert.equal(second.issueId, first.issueId, '切换目录方式不能拆走已有任务')
      assert.equal(second.workDir, fixedDir, '已有任务继续使用原目录')
      assert.equal(second.inputText, '延续处理 nested/bug')
      const continuedExec = executedOptions.find(
        (opts) => opts.workDir === fixedDir && opts.prompt === '延续处理 nested/bug',
      )
      assert.ok(continuedExec)
      assert.equal(continuedExec.resumeSessionId, 'sched-session')

      const freshMode = await patchJson(`/api/triggers/${trigger.id}`, {
        resumeMode: 'fresh',
      })
      assert.equal(freshMode.status, 200, JSON.stringify(freshMode.body))

      await writeFile(file, 'third\n')
      const third = await triggerOnce()
      assert.equal(third.workDir, expectedDir)
      assert.notEqual(third.issueId, first.issueId, '每次新建才按新方式创建任务')
      assert.equal(third.inputText, '首次处理 nested/bug')
      const executed = executedOptions.find(
        (opts) => opts.workDir === expectedDir && opts.prompt === '首次处理 nested/bug',
      )
      assert.ok(executed)
      assert.equal(executed.resumeSessionId ?? null, null)

      const configPath = join(triggerDirPath(dataDir, trigger.id), 'trigger.json')
      const config = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
      assert.equal(config['workDir'], null, '派生目录不能写回触发器配置')
      assert.equal(config['workDirMode'], 'trigger-directory')
    } finally {
      await cleanup(root)
      await cleanup(fixedDir)
    }
  })

  test('目录监听只监控修改时，初始文件只推进基线，后续写入才触发', async () => {
    const root = join(dataDir, 'watch-actions-root')
    await mkdir(join(root, 'BUG-11'), { recursive: true })
    const file = join(root, 'BUG-11', 'app.log')
    await writeFile(file, 'first\n')
    const created = await postJson('/api/triggers', {
      name: '只监控日志修改',
      source: {
        kind: 'directory',
        root,
        include: ['**/*.log'],
        actions: ['changed'],
        groupBy: 'top-subdirectory',
        settleMs: 0,
      },
      correlationKey: '{{relativeDirectory}}',
      whenBusy: 'queue',
      executorType: 'agent',
      executorId: executorAgentId,
      taskText: '处理 {{relativeDirectory}}：{{changes}}',
      resumeMode: 'resume',
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const trigger = created.body as {
      id: string
      source: { actions?: string[] }
    }
    assert.deepEqual(trigger.source.actions, ['changed'])

    const initial = await postJson(`/api/triggers/${trigger.id}/trigger`, {})
    assert.equal(initial.status, 200)
    assert.equal(
      ((initial.body as { records?: Array<{ runId: string | null }> }).records ?? []).some(
        (record) => record.runId !== null,
      ),
      false,
      '初始文件属于新增，不应触发“只监控修改”',
    )

    await writeFile(file, 'second\n')
    await postJson(`/api/triggers/${trigger.id}/trigger`, {})
    const state = await waitForTriggerRecord(trigger.id, (record) => record.runId !== null)
    const record = state.records[0]!
    assert.ok(record.runId && record.issueId)
    await waitForTerminal(record.runId)
    const run = (await json(`/api/runs/${record.runId}`)).body as { inputText?: string }
    assert.match(run.inputText ?? '', /修改：BUG-11\/app\.log/)
    assert.doesNotMatch(run.inputText ?? '', /新增：BUG-11\/app\.log/)
  })

  /*
   * ⚠️ 2026-11（S3）：这里原来是两条"定时任务挂智能体组"的用例——
   *   「不存在的组 ⇒ 创建就 400」与「建组 → 定时任务走组 → run 挂 `groupId`」。
   *   组退场 ⇒ 定时任务只能选一个具体 agent，两条用例删。
   *
   *   ⚠️ 那条"老数据里 `executorType === 'group'` 的怎么办"仍然有答案：触发时找不到
   *   agent ⇒ 记一条 failed 记录并说清"组已退场，请改选具体智能体"（不静默跳过）。
   */

/*
 * ⚠️ 2026-11（S3）：成功路径那条也删（见上一条的说明）。
 */
})

async function waitForTerminal(runId: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { body } = await json(`/api/runs/${runId}`)
    const status = (body as { status?: string } | null)?.status
    if (status !== undefined && ['completed', 'failed', 'cancelled'].includes(status)) return
    if (Date.now() > deadline) throw new Error(`run ${runId} 一直没到终态`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

async function waitForTriggerRecord(
  triggerId: string,
  predicate: (record: { runId: string | null; issueId: string | null; status: string }) => boolean,
  timeoutMs = 8000,
): Promise<{
  records: Array<{ runId: string | null; issueId: string | null; status: string; triggeredAt: number }>
}> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const response = await json(`/api/triggers/${triggerId}`)
    const schedule = (response.body as { schedule?: { records?: Array<{ runId: string | null; issueId: string | null; status: string; triggeredAt: number }> } }).schedule
    const records = schedule?.records ?? []
    if (records.some(predicate)) return { records }
    if (Date.now() > deadline) throw new Error(`trigger ${triggerId} 一直没有满足条件的记录`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
