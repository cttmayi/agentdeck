import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import { startDaemon, type DaemonHandle } from './server.ts'
import { TriggerPythonInterpreter } from './trigger-service-environment.ts'
import { TriggerServiceStore } from './trigger-services-store.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

type Mode =
  | 'idempotent'
  | 'invalid-token'
  | 'missing-run'
  | 'relative'
  | 'task-key'
  | 'task-serial'
  | 'task-skip'
  | 'task-workdir-conflict'
  | 'task-agent-switch'
  | 'busy-skip'
  | 'single'
  | 'invalid-field'
  | 'unconfigured'
  | 'unavailable-agent'
  | 'direct-agent'

const serviceScript = `import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const control = process.env.AGENTDECK_CONTROL_URL
const serviceId = process.env.AGENTDECK_SERVICE_ID
const token = process.env.AGENTDECK_SERVICE_TOKEN
const runId = process.env.AGENTDECK_SERVICE_RUN_ID
const heartbeatMs = Number(process.env.AGENTDECK_HEARTBEAT_INTERVAL_MS ?? 15000)
const dataDir = process.env.AGENTDECK_SERVICE_DATA_DIR
const config = JSON.parse(await readFile(process.env.AGENTDECK_SERVICE_CONFIG, 'utf8'))

async function send(action, body, headers = {}) {
  const response = await fetch(\`\${control}/api/trigger-services/\${serviceId}/\${action}\`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: \`Bearer \${token}\`,
      'x-agentdeck-run-id': runId,
      ...headers,
    },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

await send('heartbeat', { state: 'running', message: '测试服务正常' })
const request = {
  requestId: 'same-request',
  occurredAt: new Date().toISOString(),
  title: '同一请求只创建一个任务',
  task: '请确认这条幂等请求。',
  execution: { agentId: config.agent },
}
const report = []
if (config.mode === 'idempotent') {
  for (let index = 0; index < 2; index += 1) {
    report.push(await send('requests', request, { 'idempotency-key': request.requestId }))
  }
} else if (config.mode === 'invalid-token') {
  report.push(await send('requests', request, {
    'idempotency-key': request.requestId,
    authorization: 'Bearer wrong-token',
  }))
} else if (config.mode === 'missing-run') {
  const response = await fetch(\`\${control}/api/trigger-services/\${serviceId}/requests\`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: \`Bearer \${token}\`,
      'idempotency-key': request.requestId,
    },
    body: JSON.stringify(request),
  })
  report.push({ status: response.status, body: await response.json().catch(() => null) })
} else if (config.mode === 'relative') {
  const next = {
    ...request,
    requestId: 'relative-workdir',
    execution: { agentId: config.agent, workDir: 'relative/path' },
  }
  report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
} else if (config.mode === 'task-key') {
  for (let index = 0; index < 2; index += 1) {
    const next = {
      ...request,
      requestId: \`task-key-\${index}\`,
      taskKey: 'github:acme/app:pr:42',
      execution: { agentId: config.agent },
    }
    report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
  }
} else if (config.mode === 'task-serial') {
  const pending = [0, 1].map((index) => {
    const next = {
      ...request,
      requestId: \`serial-\${index}\`,
      taskKey: 'github:acme/app:pr:42',
      execution: { agentId: config.agent, whenBusy: 'queue' },
    }
    return send('requests', next, { 'idempotency-key': next.requestId })
  })
  report.push(...await Promise.all(pending))
} else if (config.mode === 'task-skip') {
  const pending = [0, 1].map((index) => {
    const next = {
      ...request,
      requestId: \`task-skip-\${index}\`,
      taskKey: 'github:acme/app:pr:42',
      execution: { agentId: config.agent, whenBusy: 'skip' },
    }
    return send('requests', next, { 'idempotency-key': next.requestId })
  })
  report.push(...await Promise.all(pending))
} else if (config.mode === 'task-workdir-conflict') {
  for (let index = 0; index < 2; index += 1) {
    const next = {
      ...request,
      requestId: \`conflict-\${index}\`,
      taskKey: 'github:acme/app:pr:42',
      execution: {
        agentId: config.agent,
        workDir: index === 0 ? config.firstWorkDir : config.secondWorkDir,
      },
    }
    report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
  }
} else if (config.mode === 'task-agent-switch') {
  for (let index = 0; index < 2; index += 1) {
    const next = {
      ...request,
      requestId: \`switch-\${index}\`,
      taskKey: 'github:acme/app:pr:42',
      execution: { agentId: index === 0 ? config.agent : config.secondAgent },
    }
    report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
  }
} else if (config.mode === 'busy-skip') {
  const pending = [0, 1].map((index) => {
    const next = {
      ...request,
      requestId: \`busy-\${index}\`,
      execution: { agentId: config.agent, whenBusy: 'skip' },
    }
    return send('requests', next, { 'idempotency-key': next.requestId })
  })
  report.push(...await Promise.all(pending))
} else if (config.mode === 'single') {
  const next = { ...request, requestId: \`single-\${serviceId}\` }
  report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
} else if (config.mode === 'invalid-field') {
  const next = { ...request, requestId: \`invalid-field-\${serviceId}\`, execution: { agentField: 'missing' } }
  report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
} else if (config.mode === 'unconfigured') {
  const next = { ...request, requestId: \`unconfigured-\${serviceId}\`, execution: {} }
  report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
} else if (config.mode === 'unavailable-agent') {
  const next = { ...request, requestId: \`unavailable-\${serviceId}\` }
  report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
} else if (config.mode === 'direct-agent') {
  const next = {
    ...request,
    requestId: \`direct-\${serviceId}\`,
    execution: { agentId: config.directAgentId },
  }
  report.push(await send('requests', next, { 'idempotency-key': next.requestId }))
}
await writeFile(join(dataDir, 'report.json'), JSON.stringify(report), 'utf8')
setInterval(() => void send('heartbeat', { state: 'running', message: '测试服务正常' }), heartbeatMs)
`

function fakeBackend(delayMs = 0): AgentBackend {
  return {
    key: 'claude',
    protocol: 'stream-json',
    rejectDetectable: true,
    async probe() {
      return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
    },
    async execute(_opts: ExecOptions): Promise<AgentSession> {
      const queue = new AsyncQueue<AgentMessage>()
      queue.push({ type: 'text', content: '已收到。' })
      queue.close()
      const result = {
        status: 'completed' as const,
        output: '已收到。',
        durationMs: delayMs,
        sessionId: `trigger-service-${String(Date.now())}`,
        usage: { inputTokens: 1, outputTokens: 1, costUsdMicros: 0, costSource: 'provider' as const },
        exitCode: 0,
      }
      return {
        messages: queue,
        result: delayMs === 0
          ? Promise.resolve(result)
          : new Promise((resolve) => setTimeout(() => resolve(result), delayMs)),
        async cancel() {
          queue.close()
        },
        lastActivityAt: () => Date.now(),
      }
    },
  } as never
}

function gatedBackend(): { backend: AgentBackend; release: () => void } {
  const pending = new Set<() => void>()
  const backend = {
    key: 'claude',
    protocol: 'stream-json',
    rejectDetectable: true,
    async probe() {
      return { available: true, command: 'claude', cliVersion: '0.0.0-fake' }
    },
    async execute(_opts: ExecOptions): Promise<AgentSession> {
      const queue = new AsyncQueue<AgentMessage>()
      queue.push({ type: 'text', content: '已收到。' })
      queue.close()
      const result = {
        status: 'completed' as const,
        output: '已收到。',
        durationMs: 1,
        sessionId: `trigger-service-${String(Date.now())}`,
        usage: { inputTokens: 1, outputTokens: 1, costUsdMicros: 0, costSource: 'provider' as const },
        exitCode: 0,
      }
      let finish!: () => void
      const settled = new Promise<typeof result>((resolve) => {
        finish = () => resolve(result)
        pending.add(finish)
      })
      return {
        messages: queue,
        result: settled,
        async cancel() {
          queue.close()
          finish()
        },
        lastActivityAt: () => Date.now(),
      }
    },
  } as never
  return {
    backend,
    release() {
      for (const finish of [...pending]) finish()
      pending.clear()
    },
  }
}

async function installService(
  dataDir: string,
  id: string,
  mode: Mode,
  extraConfig: Record<string, unknown> = {},
): Promise<void> {
  const packageDir = join(dataDir, 'test-packages', id)
  await mkdir(join(packageDir, 'src'), { recursive: true })
  await writeFile(
    join(packageDir, 'manifest.json'),
    JSON.stringify({
      schemaVersion: 5,
      protocolVersion: 1,
      id,
      name: `测试服务 ${id}`,
      version: '1.0.0',
      description: '运行时测试。',
      configSchema: 'config.schema.json',
      runtime: 'node',
      permissions: { network: [], secrets: [], filesystem: 'service-data' },
    }),
    'utf8',
  )
  await writeFile(
    join(packageDir, 'config.schema.json'),
    JSON.stringify({
      type: 'object',
      required: ['mode'],
      properties: {
        mode: {
          type: 'string',
          enum: [
            'idempotent',
            'invalid-token',
            'missing-run',
            'relative',
            'task-key',
            'task-serial',
            'task-skip',
            'task-workdir-conflict',
            'task-agent-switch',
            'busy-skip',
            'single',
            'invalid-field',
            'unconfigured',
            'unavailable-agent',
            'direct-agent',
          ],
        },
        agent: { type: 'string', title: '智能体', 'x-agentdeck': { kind: 'agent' } },
        secondAgent: { type: 'string' },
        directAgentId: { type: 'string' },
        firstWorkDir: { type: 'string' },
        secondWorkDir: { type: 'string' },
      },
    }),
    'utf8',
  )
  await writeFile(join(packageDir, 'src', 'index.mjs'), serviceScript, 'utf8')
  const store = new TriggerServiceStore(dataDir)
  await store.init()
  await store.installPackage(packageDir, { enabled: false, config: { mode, ...extraConfig } })
}

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value !== null) return value
    if (Date.now() > deadline) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function patchJson(
  daemon: DaemonHandle,
  path: string,
  body: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${daemon.url}${path}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

async function configureAgent(
  daemon: DaemonHandle,
  id: string,
  agentId: string,
): Promise<{ status: number; body: any }> {
  const detail = await fetch(`${daemon.url}/api/trigger-services/${id}`).then((response) => response.json()) as {
    config: Record<string, unknown>
  }
  return patchJson(daemon, `/api/trigger-services/${id}`, {
    config: { ...detail.config, agent: agentId },
  })
}

async function putJson(
  daemon: DaemonHandle,
  path: string,
  body: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${daemon.url}${path}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

async function readReport(dataDir: string, id: string): Promise<Array<{ status: number; body: any }> | null> {
  const raw = await readFile(
    join(dataDir, 'trigger-services', id, 'data', 'report.json'),
    'utf8',
  ).catch(() => null)
  if (raw === null || raw.trim() === '') return null
  try {
    return JSON.parse(raw) as Array<{ status: number; body: any }>
  } catch {
    return null
  }
}

test('服务请求鉴权拒绝错误 token 与缺失 runId，并保持请求幂等', async () => {
  const dataDir = await makeTempDir('trigger-service-runtime')
  await installService(dataDir, 'idempotent', 'idempotent')
  await installService(dataDir, 'invalid-token', 'invalid-token')
  await installService(dataDir, 'missing-run', 'missing-run')
  await installService(dataDir, 'relative', 'relative')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    const triggerAttempt = await patchJson(daemon, '/api/trigger-services/idempotent', {
      triggers: [{ key: 'tick', enabled: true, bindingId: 'default' }],
    })
    assert.equal(triggerAttempt.status, 400)
    assert.match(triggerAttempt.body.error, /不支持更新字段：triggers/)
    const bindingAttempt = await patchJson(daemon, '/api/trigger-services/idempotent', {
      bindings: [{ id: 'default', agentId: agents.defaultAgentId, enabled: true }],
    })
    assert.equal(bindingAttempt.status, 400)
    assert.match(bindingAttempt.body.error, /不支持更新字段：bindings/)
    for (const id of ['idempotent', 'invalid-token', 'missing-run', 'relative']) {
      const configured = await configureAgent(daemon, id, agents.defaultAgentId)
      assert.equal(configured.status, 200, JSON.stringify(configured.body))
      assert.equal(configured.body.config.agent, agents.defaultAgentId)
      assert.equal('bindings' in configured.body, false)
      assert.equal('triggers' in configured.body, false)
      const patched = await patchJson(daemon, `/api/trigger-services/${id}`, {
        enabled: true,
      })
      assert.equal(patched.status, 200, JSON.stringify(patched.body))
    }

    const report = (id: string) => waitFor(() => readReport(dataDir, id))

    const idempotent = await report('idempotent')
    assert.deepEqual(idempotent.map((item) => item.status), [202, 200])
    assert.equal(idempotent[1]?.body.duplicate, true)
    const issues = (await (await fetch(`${daemon.url}/api/issues`)).json()) as {
      items: Array<{ source: { kind: string; serviceId?: string } | null }>
    }
    assert.equal(
      issues.items.filter((item) => item.source?.kind === 'service' && item.source.serviceId === 'idempotent').length,
      1,
    )

    const invalidToken = await report('invalid-token')
    assert.equal(invalidToken[0]?.status, 401)
    assert.equal(invalidToken[0]?.body.code, 'unauthorized')

    const missingRun = await report('missing-run')
    assert.equal(missingRun[0]?.status, 409)
    assert.equal(missingRun[0]?.body.code, 'stale_run')

    const relative = await report('relative')
    assert.equal(relative[0]?.status, 422)
    assert.match(relative[0]?.body.error, /完整绝对路径/)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('触发请求直接指定智能体，缺失、旧字段和不可用智能体都会明确失败', async () => {
  const dataDir = await makeTempDir('trigger-service-agent-resolution')
  await installService(dataDir, 'invalid-field', 'invalid-field')
  await installService(dataDir, 'unconfigured', 'unconfigured')
  await installService(dataDir, 'unavailable-agent', 'unavailable-agent')
  await installService(dataDir, 'direct-agent', 'direct-agent')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    for (const id of ['invalid-field', 'unconfigured']) {
      assert.equal((await patchJson(daemon, `/api/trigger-services/${id}`, { enabled: true })).status, 200)
    }
    const unavailable = await configureAgent(daemon, 'unavailable-agent', 'agent-does-not-exist')
    assert.equal(unavailable.status, 200, JSON.stringify(unavailable.body))
    assert.equal((await patchJson(daemon, '/api/trigger-services/unavailable-agent', { enabled: true })).status, 200)
    const directConfig = await patchJson(daemon, '/api/trigger-services/direct-agent', {
      config: {
        mode: 'direct-agent',
        agent: 'agent-does-not-exist',
        directAgentId: agents.defaultAgentId,
      },
    })
    assert.equal(directConfig.status, 200, JSON.stringify(directConfig.body))
    assert.equal((await patchJson(daemon, '/api/trigger-services/direct-agent', { enabled: true })).status, 200)

    const invalidField = await waitFor(() => readReport(dataDir, 'invalid-field'))
    assert.equal(invalidField[0]?.status, 422)
    assert.match(invalidField[0]?.body.error, /execution 不支持字段：agentField/)
    const unconfigured = await waitFor(() => readReport(dataDir, 'unconfigured'))
    assert.equal(unconfigured[0]?.status, 422)
    assert.match(unconfigured[0]?.body.error, /execution\.agentId/)
    const unavailableAgent = await waitFor(() => readReport(dataDir, 'unavailable-agent'))
    assert.equal(unavailableAgent[0]?.status, 409)
    assert.equal(unavailableAgent[0]?.body.code, 'agent_unavailable')
    const directAgent = await waitFor(() => readReport(dataDir, 'direct-agent'))
    assert.equal(directAgent[0]?.status, 202, JSON.stringify(directAgent))
    const directDetail = await fetch(`${daemon.url}/api/trigger-services/direct-agent`).then((response) => response.json()) as {
      deliveries: Array<{ agentId: string; agentName: string }>
    }
    assert.equal(directDetail.deliveries[0]?.agentId, agents.defaultAgentId)
    assert.equal(directDetail.deliveries[0]?.agentName, '助手')
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('稳定 taskKey 复用同一任务并追加新的运行', async () => {
  const dataDir = await makeTempDir('trigger-service-task-key')
  await installService(dataDir, 'task-key', 'task-key')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    assert.equal((await configureAgent(daemon, 'task-key', agents.defaultAgentId)).status, 200)
    const patched = await patchJson(daemon, '/api/trigger-services/task-key', {
      enabled: true,
    })
    assert.equal(patched.status, 200, JSON.stringify(patched.body))

    const report = await waitFor(() => readReport(dataDir, 'task-key'))
    assert.deepEqual(report.map((item) => item.status), [202, 202], JSON.stringify(report))
    assert.equal(report[1]?.body.taskId, report[0]?.body.taskId)
    assert.notEqual(report[1]?.body.runId, report[0]?.body.runId)
    await waitFor(async () => {
      const detail = await fetch(`${daemon!.url}/api/trigger-services/task-key`).then((response) => response.json()) as {
        deliveries?: Array<{ state: string }>
      }
      return detail.deliveries?.every((item) => item.state === 'accepted') === true ? true : null
    }, 4_000)

    const issues = (await (await fetch(`${daemon.url}/api/issues`)).json()) as {
      items: Array<{ id: string }>
    }
    const matchingIssues = issues.items.filter((item) => item.id === report[0]?.body.taskId)
    assert.equal(matchingIssues.length, 1)

    const runs = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ subject: { type: string; id: string } }>
    }
    const taskRuns = runs.runs.filter(
      (run) => run.subject.type === 'issue' && run.subject.id === report[0]?.body.taskId,
    )
    assert.equal(taskRuns.length, 2)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('同一 taskKey 的运行串行，前一轮未结束时后续事件等待', async () => {
  const dataDir = await makeTempDir('trigger-service-task-serial')
  await installService(dataDir, 'task-serial', 'task-serial')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(600),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    assert.equal((await configureAgent(daemon, 'task-serial', agents.defaultAgentId)).status, 200)
    assert.equal((await patchJson(daemon, '/api/trigger-services/task-serial', { enabled: true })).status, 200)

    const report = await waitFor(() => readReport(dataDir, 'task-serial'))
    assert.deepEqual(report.map((item) => item.status), [202, 202], JSON.stringify(report))
    assert.deepEqual(report.map((item) => item.body.state).sort(), ['accepted', 'queued'])
    assert.equal(report[0]?.body.taskId, report[1]?.body.taskId)
    const firstRuns = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ trigger: string }>
    }
    assert.equal(firstRuns.runs.filter((run) => run.trigger === 'service').length, 1)

    await waitFor(async () => {
      const detail = await fetch(`${daemon!.url}/api/trigger-services/task-serial`).then((response) => response.json()) as {
        deliveries?: Array<{ state: string }>
      }
      return detail.deliveries?.every((item) => item.state === 'accepted') === true ? true : null
    }, 4_000)
    const secondRuns = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ trigger: string }>
    }
    assert.equal(secondRuns.runs.filter((run) => run.trigger === 'service').length, 2)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('同一任务仍在运行时 whenBusy=skip 会记为 skipped', async () => {
  const dataDir = await makeTempDir('trigger-service-task-skip')
  await installService(dataDir, 'task-skip', 'task-skip')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(800),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    assert.equal((await configureAgent(daemon, 'task-skip', agents.defaultAgentId)).status, 200)
    assert.equal((await patchJson(daemon, '/api/trigger-services/task-skip', { enabled: true })).status, 200)

    const report = await waitFor(() => readReport(dataDir, 'task-skip'))
    assert.deepEqual(report.map((item) => item.status), [202, 202], JSON.stringify(report))
    assert.deepEqual(report.map((item) => item.body.state).sort(), ['accepted', 'skipped'])
    const skipped = report.find((item) => item.body.state === 'skipped')
    assert.match(skipped?.body.skipReason ?? '', /该任务仍有运行/)
    const runs = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ trigger: string }>
    }
    assert.equal(runs.runs.filter((run) => run.trigger === 'service').length, 1)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('同一 taskKey 后续请求不能静默更换工作目录', async () => {
  const dataDir = await makeTempDir('trigger-service-task-workdir')
  const workDir = await makeTempDir('trigger-service-task-workdir-root')
  const firstWorkDir = join(workDir, 'first')
  const secondWorkDir = join(workDir, 'second')
  await installService(dataDir, 'task-workdir-conflict', 'task-workdir-conflict', {
    firstWorkDir,
    secondWorkDir,
  })
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    assert.equal((await configureAgent(daemon, 'task-workdir-conflict', agents.defaultAgentId)).status, 200)
    assert.equal((await patchJson(daemon, '/api/trigger-services/task-workdir-conflict', { enabled: true })).status, 200)

    const report = await waitFor(() => readReport(dataDir, 'task-workdir-conflict'))
    assert.deepEqual(report.map((item) => item.status), [202, 409], JSON.stringify(report))
    assert.equal(report[1]?.body.code, 'task_workdir_mismatch')
    assert.match(report[1]?.body.error, /已固定工作目录/)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
    await cleanup(workDir)
  }
})

test('同一任务可以由不同智能体继续，任务负责人更新为最近执行者', async () => {
  const dataDir = await makeTempDir('trigger-service-task-agent-switch')
  await installService(dataDir, 'task-agent-switch', 'task-agent-switch')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    const created = await fetch(`${daemon.url}/api/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '第二轮执行者' }),
    })
    const secondAgent = await created.json() as { id: string }
    const configured = await patchJson(daemon, '/api/trigger-services/task-agent-switch', {
      config: {
        mode: 'task-agent-switch',
        agent: agents.defaultAgentId,
        secondAgent: secondAgent.id,
      },
    })
    assert.equal(configured.status, 200, JSON.stringify(configured.body))
    assert.equal((await patchJson(daemon, '/api/trigger-services/task-agent-switch', { enabled: true })).status, 200)

    const report = await waitFor(() => readReport(dataDir, 'task-agent-switch'))
    assert.deepEqual(report.map((item) => item.status), [202, 202], JSON.stringify(report))
    assert.equal(report[0]?.body.taskId, report[1]?.body.taskId)
    await waitFor(async () => {
      const detail = await fetch(`${daemon!.url}/api/trigger-services/task-agent-switch`).then((response) => response.json()) as {
        deliveries?: Array<{ state: string }>
      }
      return detail.deliveries?.every((item) => item.state === 'accepted') === true ? true : null
    }, 4_000)
    const issues = (await (await fetch(`${daemon.url}/api/issues`)).json()) as {
      items: Array<{ id: string; assignee: { type: string; id: string } }>
    }
    const issue = issues.items.find((item) => item.id === report[0]?.body.taskId)
    assert.deepEqual(issue?.assignee, { type: 'agent', id: secondAgent.id })
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('达到并发上限时 whenBusy=skip 的触发不会创建第二条运行', async () => {
  const dataDir = await makeTempDir('trigger-service-busy-skip')
  await installService(dataDir, 'busy-skip', 'busy-skip')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(800),
      onWarn: () => {},
      onInfo: () => {},
    })
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    const concurrency = await fetch(`${daemon.url}/api/workspace/trigger-concurrency`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ limit: 1 }),
    })
    assert.equal(concurrency.status, 200)
    assert.equal((await configureAgent(daemon, 'busy-skip', agents.defaultAgentId)).status, 200)
    const patched = await patchJson(daemon, '/api/trigger-services/busy-skip', {
      enabled: true,
    })
    assert.equal(patched.status, 200, JSON.stringify(patched.body))

    const report = await waitFor(() => readReport(dataDir, 'busy-skip'))
    assert.deepEqual(report.map((item) => item.status), [202, 202], JSON.stringify(report))
    assert.deepEqual(
      report.map((item) => item.body.state).sort(),
      ['accepted', 'skipped'],
      JSON.stringify(report),
    )
    const skipped = report.find((item) => item.body.state === 'skipped')
    assert.match(skipped?.body.skipReason ?? '', /并发上限/)
    const runs = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ trigger: string }>
    }
    assert.equal(runs.runs.filter((run) => run.trigger === 'service').length, 1)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('触发服务共享全局并发上限，提高上限后排队投递继续派发', async () => {
  const dataDir = await makeTempDir('trigger-service-global-concurrency')
  await installService(dataDir, 'global-a', 'single')
  await installService(dataDir, 'global-b', 'single')
  const gate = gatedBackend()
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: gate.backend,
      onWarn: () => {},
      onInfo: () => {},
    })
    const limit = await putJson(daemon, '/api/workspace/trigger-concurrency', { limit: 1 })
    assert.equal(limit.status, 200, JSON.stringify(limit.body))
    const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
      defaultAgentId: string
    }
    for (const id of ['global-a', 'global-b']) {
      const configured = await patchJson(daemon, `/api/trigger-services/${id}`, {
        config: { mode: 'single', agent: agents.defaultAgentId },
      })
      assert.equal(configured.status, 200, JSON.stringify(configured.body))
      assert.equal(configured.body.config.agent, agents.defaultAgentId)
      assert.equal('bindings' in configured.body, false)
      assert.equal('triggers' in configured.body, false)
    }
    assert.equal((await patchJson(daemon, '/api/trigger-services/global-a', { enabled: true })).status, 200)
    assert.equal((await patchJson(daemon, '/api/trigger-services/global-b', { enabled: true })).status, 200)

    const [reportA, reportB] = await Promise.all([
      waitFor(() => readReport(dataDir, 'global-a')),
      waitFor(() => readReport(dataDir, 'global-b')),
    ])
    assert.deepEqual(reportA.map((item) => item.status), [202], JSON.stringify(reportA))
    assert.deepEqual(reportB.map((item) => item.status), [202], JSON.stringify(reportB))
    assert.deepEqual(
      [reportA[0]?.body.state, reportB[0]?.body.state].sort(),
      ['accepted', 'queued'],
    )
    const firstRuns = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ trigger: string }>
    }
    assert.equal(firstRuns.runs.filter((run) => run.trigger === 'service').length, 1)

    const raised = await putJson(daemon, '/api/workspace/trigger-concurrency', { limit: 2 })
    assert.equal(raised.status, 200, JSON.stringify(raised.body))
    await waitFor(async () => {
      const [a, b] = (await Promise.all([
        fetch(`${daemon!.url}/api/trigger-services/global-a`).then((res) => res.json()),
        fetch(`${daemon!.url}/api/trigger-services/global-b`).then((res) => res.json()),
      ])) as Array<{ deliveries?: Array<{ state: string }> }>
      return a?.deliveries?.[0]?.state === 'accepted' && b?.deliveries?.[0]?.state === 'accepted'
        ? true
        : null
    }, 3_000)
    const secondRuns = (await (await fetch(`${daemon.url}/api/runs`)).json()) as {
      runs: Array<{ trigger: string }>
    }
    assert.equal(secondRuns.runs.filter((run) => run.trigger === 'service').length, 2)
  } finally {
    gate.release()
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('自动恢复成功后保留累计恢复次数，同时清零当前退避计数', async () => {
  const dataDir = await makeTempDir('trigger-service-auto-recovery')
  const packageDir = await makeTempDir('trigger-service-auto-recovery-package')
  const script = `import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const marker = join(process.env.AGENTDECK_SERVICE_DATA_DIR, 'started-once')
try {
  await readFile(marker)
} catch {
  await writeFile(marker, '1')
  process.exit(1)
}

const control = process.env.AGENTDECK_CONTROL_URL
const serviceId = process.env.AGENTDECK_SERVICE_ID
const token = process.env.AGENTDECK_SERVICE_TOKEN
const runId = process.env.AGENTDECK_SERVICE_RUN_ID
async function heartbeat() {
  await fetch(\`\${control}/api/trigger-services/\${serviceId}/heartbeat\`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: \`Bearer \${token}\`,
      'x-agentdeck-run-id': runId,
    },
    body: JSON.stringify({ state: 'running' }),
  })
}
await heartbeat()
setInterval(() => void heartbeat(), 500)
`
  await mkdir(join(packageDir, 'src'), { recursive: true })
  await writeFile(join(packageDir, 'manifest.json'), JSON.stringify({
    schemaVersion: 5,
    protocolVersion: 1,
    id: 'auto-recovery',
    name: '自动恢复测试',
    version: '1.0.0',
    description: '验证累计恢复次数。',
    configSchema: 'config.schema.json',
    runtime: 'node',
    permissions: { network: [], secrets: [], filesystem: 'service-data' },
  }), 'utf8')
  await writeFile(join(packageDir, 'config.schema.json'), JSON.stringify({
    type: 'object',
    additionalProperties: false,
    properties: {
      agent: { type: 'string', title: '智能体', 'x-agentdeck': { kind: 'agent' } },
    },
  }), 'utf8')
  await writeFile(join(packageDir, 'src', 'index.mjs'), script, 'utf8')
  const store = new TriggerServiceStore(dataDir)
  await store.init()
  await store.installPackage(packageDir)
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const patched = await patchJson(daemon, '/api/trigger-services/auto-recovery', { enabled: true })
    assert.equal(patched.status, 200, JSON.stringify(patched.body))
    const runtime = await waitFor(async () => {
      const response = await fetch(`${daemon!.url}/api/trigger-services/auto-recovery`)
      const detail = await response.json() as {
        runtime: { state: string; autoRecoveryCount: number; restartCount: number; lastHeartbeatAt: number | null }
      }
      return detail.runtime.state === 'running'
        && detail.runtime.lastHeartbeatAt !== null
        && detail.runtime.autoRecoveryCount >= 1
        ? detail.runtime
        : null
    }, 12_000)
    assert.equal(runtime.autoRecoveryCount, 1)
    assert.equal(runtime.restartCount, 0)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})

test('Python 服务没有第三方依赖时直接使用平台解释器启动', async (context) => {
  const pythonPath = await new TriggerPythonInterpreter().resolve().catch(() => null)
  if (pythonPath === null) {
    context.skip('当前环境没有 Python 3.11+')
    return
  }
  const dataDir = await makeTempDir('trigger-service-python-no-deps')
  const packageDir = await makeTempDir('trigger-service-python-no-deps-package')
  await mkdir(join(packageDir, 'src'), { recursive: true })
  await writeFile(join(packageDir, 'manifest.json'), JSON.stringify({
    schemaVersion: 5,
    protocolVersion: 1,
    id: 'python-no-deps',
    name: 'Python 无依赖测试',
    version: '1.0.0',
    description: '验证无依赖 Python 服务启动。',
    configSchema: 'config.schema.json',
    runtime: 'python',
    permissions: { network: [], secrets: [], filesystem: 'service-data' },
  }), 'utf8')
  await writeFile(join(packageDir, 'config.schema.json'), JSON.stringify({
    type: 'object',
    additionalProperties: false,
    properties: {},
  }), 'utf8')
  await writeFile(join(packageDir, 'src', 'main.py'), `
import json
import os
import time
import urllib.request

control = os.environ['AGENTDECK_CONTROL_URL']
service_id = os.environ['AGENTDECK_SERVICE_ID']
token = os.environ['AGENTDECK_SERVICE_TOKEN']
run_id = os.environ['AGENTDECK_SERVICE_RUN_ID']
body = json.dumps({'state': 'running', 'message': 'Python entry active'}).encode()
headers = {
    'content-type': 'application/json',
    'authorization': f'Bearer {token}',
    'x-agentdeck-run-id': run_id,
}
while True:
    request = urllib.request.Request(
        f'{control}/api/trigger-services/{service_id}/heartbeat',
        data=body,
        headers=headers,
        method='POST',
    )
    try:
        urllib.request.urlopen(request, timeout=2).read()
    except Exception:
        pass
    time.sleep(0.5)
`, 'utf8')
  const store = new TriggerServiceStore(dataDir)
  await store.init()
  await store.installPackage(packageDir)
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      pythonRuntimePath: pythonPath,
      onWarn: () => {},
      onInfo: () => {},
    })
    assert.equal((await patchJson(daemon, '/api/trigger-services/python-no-deps', { enabled: true })).status, 200)
    const detail = await waitFor(async () => {
      const response = await fetch(`${daemon!.url}/api/trigger-services/python-no-deps`)
      const value = await response.json() as {
        environment: { dependencyState: string }
        runtime: {
          state: string
          lastHeartbeatAt: number | null
          message: string | null
          lastError: string | null
          logTail: string
        }
      }
      if (value.runtime.state === 'failed' || value.runtime.state === 'restarting') {
        throw new Error(JSON.stringify(value.runtime))
      }
      return value.runtime.state === 'running' && value.runtime.lastHeartbeatAt !== null ? value : null
    })
    assert.equal(detail.environment.dependencyState, 'none')
    assert.equal(detail.runtime.message, 'Python entry active')
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})

test('依赖状态声称已就绪但 .venv 缺失时，运行时明确失败并要求重装', async () => {
  const dataDir = await makeTempDir('trigger-service-missing-venv')
  const packageDir = await makeTempDir('trigger-service-missing-venv-package')
  await mkdir(join(packageDir, 'src'), { recursive: true })
  await writeFile(join(packageDir, 'manifest.json'), JSON.stringify({
    schemaVersion: 5,
    protocolVersion: 1,
    id: 'missing-python-env',
    name: '缺失 Python 环境',
    version: '1.0.0',
    description: '验证缺失虚拟环境。',
    configSchema: 'config.schema.json',
    runtime: 'python',
    permissions: { network: [], secrets: [], filesystem: 'service-data' },
  }), 'utf8')
  await writeFile(join(packageDir, 'config.schema.json'), JSON.stringify({
    type: 'object',
    additionalProperties: false,
    properties: {},
  }), 'utf8')
  await writeFile(join(packageDir, 'requirements.txt'), 'demo==1.0.0\n', 'utf8')
  await writeFile(join(packageDir, 'src', 'main.py'), 'raise SystemExit(1)\n', 'utf8')
  const store = new TriggerServiceStore(dataDir)
  await store.init()
  const installed = await store.installPackage(packageDir)
  await store.updateEnvironment('missing-python-env', {
    ...installed.service.environment,
    dependencyState: 'ready',
    installedAt: Date.now(),
  })
  await store.patchService('missing-python-env', { enabled: true })
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const detail = await fetch(`${daemon.url}/api/trigger-services/missing-python-env`).then((response) => response.json()) as {
      environment: { dependencyState: string; lastError: string | null }
      runtime: { state: string; lastError: string | null }
    }
    assert.equal(detail.runtime.state, 'failed')
    assert.equal(detail.environment.dependencyState, 'failed')
    assert.match(detail.environment.lastError ?? '', /独立依赖环境已缺失或损坏/)
    assert.match(detail.runtime.lastError ?? '', /独立依赖环境已缺失或损坏/)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})

test('依赖安装接口隔离安装，重启启用中的服务且只重装本服务环境', async () => {
  const dataDir = await makeTempDir('trigger-service-install-api')
  const packageDir = await makeTempDir('trigger-service-install-api-package')
  await mkdir(join(packageDir, 'src'), { recursive: true })
  await mkdir(join(packageDir, 'vendor', 'local-library'), { recursive: true })
  await writeFile(join(packageDir, 'manifest.json'), JSON.stringify({
    schemaVersion: 5,
    protocolVersion: 1,
    id: 'install-api',
    name: '依赖安装接口测试',
    version: '1.0.0',
    description: '验证安装接口。',
    configSchema: 'config.schema.json',
    runtime: 'node',
    permissions: { network: [], secrets: [], filesystem: 'service-data' },
  }), 'utf8')
  await writeFile(join(packageDir, 'config.schema.json'), JSON.stringify({
    type: 'object',
    additionalProperties: false,
    properties: {},
  }), 'utf8')
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({
    name: 'install-api',
    private: true,
    dependencies: { 'local-library': 'file:./vendor/local-library' },
  }), 'utf8')
  await writeFile(join(packageDir, 'vendor', 'local-library', 'package.json'), JSON.stringify({
    name: 'local-library',
    version: '1.0.0',
    main: 'index.cjs',
  }), 'utf8')
  await writeFile(
    join(packageDir, 'vendor', 'local-library', 'index.cjs'),
    'module.exports = { message: "isolated dependency" }\n',
    'utf8',
  )
  await writeFile(join(packageDir, 'src', 'index.mjs'), `
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const library = require('local-library')
const control = process.env.AGENTDECK_CONTROL_URL
const serviceId = process.env.AGENTDECK_SERVICE_ID
const token = process.env.AGENTDECK_SERVICE_TOKEN
const runId = process.env.AGENTDECK_SERVICE_RUN_ID
async function heartbeat() {
  await fetch(\`\${control}/api/trigger-services/\${serviceId}/heartbeat\`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: \`Bearer \${token}\`,
      'x-agentdeck-run-id': runId,
    },
    body: JSON.stringify({ state: 'running', message: library.message }),
  })
}
void heartbeat().then(() => setInterval(() => void heartbeat(), 500))
`, 'utf8')
  const store = new TriggerServiceStore(dataDir)
  await store.init()
  await store.installPackage(packageDir)
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      backend: fakeBackend(),
      onWarn: () => {},
      onInfo: () => {},
    })
    const installResponse = await fetch(`${daemon.url}/api/trigger-services/install-api/dependencies/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(installResponse.status, 200)
    const installed = await installResponse.json() as {
      enabled: boolean
      environment: { dependencyState: string }
    }
    assert.equal(installed.enabled, false)
    assert.equal(installed.environment.dependencyState, 'ready')
    assert.equal((await patchJson(daemon, '/api/trigger-services/install-api', { enabled: true })).status, 200)
    const first = await waitFor(async () => {
      const detail = await fetch(`${daemon!.url}/api/trigger-services/install-api`).then((response) => response.json()) as {
        runtime: { state: string; runId: string | null; message: string | null }
      }
      return detail.runtime.state === 'running' && detail.runtime.runId !== null ? detail.runtime : null
    })
    assert.equal(first.message, 'isolated dependency')

    const reinstallResponse = await fetch(`${daemon.url}/api/trigger-services/install-api/dependencies/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(reinstallResponse.status, 200)
    const reinstalled = await reinstallResponse.json() as {
      enabled: boolean
      environment: { dependencyState: string }
    }
    assert.equal(reinstalled.enabled, true)
    assert.equal(reinstalled.environment.dependencyState, 'ready')
    const second = await waitFor(async () => {
      const detail = await fetch(`${daemon!.url}/api/trigger-services/install-api`).then((response) => response.json()) as {
        runtime: { state: string; runId: string | null; message: string | null }
      }
      return detail.runtime.state === 'running'
        && detail.runtime.runId !== null
        && detail.runtime.runId !== first.runId
        ? detail.runtime
        : null
    })
    assert.equal(second.message, 'isolated dependency')
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
    await cleanup(packageDir)
  }
})
