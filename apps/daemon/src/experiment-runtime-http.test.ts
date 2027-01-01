import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const slash = String.fromCharCode(47)

function route(...segments: string[]): string {
  return ['', ...segments].join(slash)
}

interface ExperimentPayload {
  id: string
  status: string
  workDir: string
  records: Array<{
    id: string
    kind: string
    status: string
    outputs: Array<{ path: string; label?: string }>
  }>
  executions: Array<{ id: string; status: string; failure?: string }>
}

async function call<T>(base: string, requestPath: string, init?: RequestInit): Promise<{
  status: number
  body: T
}> {
  const response = await fetch(`${base}${requestPath}`, init)
  return { status: response.status, body: (await response.json()) as T }
}

function json(method: string, body?: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 8_000
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() >= deadline) throw new Error('等待实验状态超时')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function startExperiment(base: string, title: string, command: string[]): Promise<{
  id: string
  executionId: string
}> {
  const created = await call<ExperimentPayload>(base, route('api', 'experiments'), json('POST', { title }))
  assert.equal(created.status, 201)
  const flow = await call<ExperimentPayload>(
    base,
    route('api', 'experiments', created.body.id, 'flow'),
    json('PUT', { command }),
  )
  assert.equal(flow.status, 200)
  const started = await call<{ executionId: string }>(
    base,
    route('api', 'experiments', created.body.id, 'start'),
    json('POST'),
  )
  assert.equal(started.status, 202)
  return { id: created.body.id, executionId: started.body.executionId }
}

const backend = {
  key: 'claude',
  protocol: 'stream-json',
  rejectDetectable: true,
  async probe() {
    return { available: false, command: 'claude', cliVersion: null }
  },
  async execute() {
    throw new Error('实验运行时接口测试不执行智能体任务')
  },
} as never

async function withDaemon(fn: (base: string) => Promise<void>): Promise<void> {
  const root = await makeTempDir('experiment-runtime-http')
  const daemon = await startDaemon({
    dataDir: join(root, 'data'),
    workRoot: join(root, 'work'),
    port: 0,
    fsync: false,
    backend,
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    await fn(daemon.url)
  } finally {
    await daemon.close()
    await cleanup(root)
  }
}

function completedScript(): string {
  return [
    'const s = String.fromCharCode(47)',
    'const base = process.env.AGENTDECK_CONTROL_URL',
    'const token = process.env.AGENTDECK_RUNTIME_TOKEN',
    'const contextPath = s + "runtime" + s + "context"',
    'const recordsPath = s + "runtime" + s + "records"',
    'const finishPath = s + "runtime" + s + "finish"',
    'const call = async (path, method, body, auth = true) => {',
    '  const headers = auth ? { authorization: "Bearer " + token } : {}',
    '  if (body !== undefined) headers["content-type"] = "application/json"',
    '  return fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })',
    '}',
    ';(async () => {',
    '  if ((await call(contextPath, "GET", undefined, false)).status !== 401) throw new Error("missing auth accepted")',
    '  if ((await call(contextPath, "GET")).status !== 200) throw new Error("context failed")',
    '  const owned = await call(recordsPath, "POST", { kind: "验证 #1", title: "策略", id: "external" })',
    '  if (owned.status !== 400) throw new Error("platform field accepted")',
    '  const createdResponse = await call(recordsPath, "POST", { key: "validation:1", kind: "验证 #1", title: "策略", summary: "运行中" })',
    '  if (createdResponse.status !== 201) throw new Error("record create failed")',
    '  const created = await createdResponse.json()',
    '  const traversal = await call(recordsPath + s + created.record.id + s + "finish", "POST", { outcome: { label: "通过", tone: "positive" }, outputs: [{ path: "../escape.html", label: "报告" }] })',
    '  if (traversal.status !== 400) throw new Error("escaping output accepted")',
    '  const report = ["reports", "validation.html"].join(s)',
    '  const finished = await call(recordsPath + s + created.record.id + s + "finish", "POST", { outcome: { label: "通过", tone: "positive" }, outputs: [{ path: report, label: "报告" }] })',
    '  if (finished.status !== 200) throw new Error("record finish failed")',
    '  if ((await call(finishPath, "POST", { outcome: { label: "目标达到", tone: "positive" }, summary: "完成" })).status !== 200) throw new Error("experiment finish failed")',
    '  process.exit(0)',
    '})().catch((error) => { console.error(error); process.exit(1) })',
  ].join('\n')
}

function lingeringScript(): string {
  return [
    'const s = String.fromCharCode(47)',
    'const base = process.env.AGENTDECK_CONTROL_URL',
    'const token = process.env.AGENTDECK_RUNTIME_TOKEN',
    'const headers = { authorization: "Bearer " + token, "content-type": "application/json" }',
    'const context = await (await fetch(base + s + "runtime" + s + "context", { headers })).json()',
    'const { join } = await import("node:path")',
    'const { writeFileSync } = await import("node:fs")',
    'writeFileSync(join(context.experiment.workDir, "runner.pid"), String(process.pid))',
    'const response = await fetch(base + s + "runtime" + s + "finish", {',
    '  method: "POST", headers, body: JSON.stringify({ outcome: { label: "目标达到", tone: "positive" } }),',
    '})',
    'if (response.status !== 200) process.exit(1)',
    'setInterval(() => {}, 1000)',
  ].join('\n')
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

describe('experiment runtime HTTP', () => {
  test('实验子进程凭自己的令牌写记录并正常结束', async () => {
    await withDaemon(async (base) => {
      const unauthorized = await call<{ code: string }>(base, route('runtime', 'context'))
      assert.equal(unauthorized.status, 401)
      assert.equal(unauthorized.body.code, 'unauthorized')
      const badToken = await call<{ code: string }>(
        base,
        route('runtime', 'context'),
        { headers: { authorization: 'Bearer wrong' } },
      )
      assert.equal(badToken.status, 401)
      const foreignOrigin = await call<{ code: string }>(
        base,
        route('api', 'experiments'),
        json('POST', { title: '不应创建' }, { origin: 'https://example.invalid' }),
      )
      assert.equal(foreignOrigin.status, 403)
      assert.equal(foreignOrigin.body.code, 'origin_not_allowed')

      const started = await startExperiment(base, '验证实验', [process.execPath, '-e', completedScript()])
      const escapedLog = await call<{ code: string }>(
        base,
        route('api', 'experiments', started.id, 'executions', '%2e%2e%2foutside', 'log'),
      )
      assert.equal(escapedLog.status, 404)
      const finished = await waitFor(
        async () => (await call<ExperimentPayload>(base, route('api', 'experiments', started.id))).body,
        (experiment) => experiment.status === 'completed',
      )
      assert.equal(finished.executions[0]?.status, 'completed')
      assert.equal(finished.records[0]?.kind, '验证 #1')
      assert.equal(finished.records[0]?.status, 'completed')
      assert.deepEqual(finished.records[0]?.outputs.map((output) => output.path), ['reports/validation.html'])
      assert.equal(JSON.stringify(finished).includes('tokenHash'), false)
    })
  })

  test('零退出但没有调用结束接口仍记为失败', async () => {
    await withDaemon(async (base) => {
      const started = await startExperiment(base, '缺少结束信号', [process.execPath, '-e', 'process.exit(0)'])
      const failed = await waitFor(
        async () => (await call<ExperimentPayload>(base, route('api', 'experiments', started.id))).body,
        (experiment) => experiment.status === 'failed',
      )
      assert.equal(failed.executions[0]?.failure, 'exited_without_finish')
    })
  })

  test('正常结束响应写出后，平台终止拒绝退出的实验进程', async () => {
    await withDaemon(async (base) => {
      const started = await startExperiment(base, '结束后退出', [
        process.execPath,
        '--input-type=module',
        '-e',
        lingeringScript(),
      ])
      const finished = await waitFor(
        async () => (await call<ExperimentPayload>(base, route('api', 'experiments', started.id))).body,
        (experiment) => experiment.status === 'completed',
      )
      const pid = Number(await readFile(join(finished.workDir, 'runner.pid'), 'utf8'))
      assert.ok(Number.isInteger(pid) && pid > 0)
      await waitFor(async () => processAlive(pid), (alive) => !alive)
      const current = (await call<ExperimentPayload>(base, route('api', 'experiments', started.id))).body
      assert.equal(current.status, 'completed')
    })
  })

  test('停止会终止进程并把未收尾记录标为中断', async () => {
    await withDaemon(async (base) => {
      const script = [
        'const s = String.fromCharCode(47)',
        'const base = process.env.AGENTDECK_CONTROL_URL',
        'const response = await fetch(base + s + "runtime" + s + "records", {',
        '  method: "POST",',
        '  headers: { authorization: "Bearer " + process.env.AGENTDECK_RUNTIME_TOKEN, "content-type": "application/json" },',
        '  body: JSON.stringify({ kind: "训练", title: "第 1 轮", summary: "进行中" }),',
        '})',
        'if (response.status !== 201) process.exit(1)',
        'setInterval(() => {}, 1000)',
      ].join('\n')
      const started = await startExperiment(base, '可停止实验', [process.execPath, '--input-type=module', '-e', script])
      const running = await waitFor(
        async () => (await call<ExperimentPayload>(base, route('api', 'experiments', started.id))).body,
        (experiment) => experiment.records.some((record) => record.status === 'active'),
      )
      assert.equal(running.status, 'running')
      const stopped = await call<ExperimentPayload>(
        base,
        route('api', 'experiments', started.id, 'stop'),
        json('POST'),
      )
      assert.equal(stopped.status, 200)
      assert.equal(stopped.body.status, 'interrupted')
      assert.equal(stopped.body.records[0]?.status, 'interrupted')
    })
  })
})
