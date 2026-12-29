import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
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
import {
  DEV_DIRECTORY_SERVICE_ID,
  DEV_TIMER_SERVICE_ID,
  devDefaultDirectoryRoot,
} from './dev-default-trigger-services.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

interface ServiceView {
  id: string
  enabled: boolean
  manifest: { name: string; triggers: Array<{ key: string; name: string }> }
  bindings: Array<{ id: string; agentId: string }>
  triggers: Array<{ key: string; enabled: boolean; bindingId: string | null }>
  config: Record<string, unknown>
  runtime: { state: string; runId: string | null; lastHeartbeatAt: number | null }
  deliveries?: Array<{ state: string; issueId: string | null; runId: string | null; requestId?: string }>
}

function fakeBackend(): AgentBackend {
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
      return {
        messages: queue,
        result: Promise.resolve({
          status: 'completed',
          output: '已收到。',
          durationMs: 1,
          sessionId: `service-${String(Date.now())}`,
          usage: { inputTokens: 1, outputTokens: 1, costUsdMicros: 0, costSource: 'provider' },
          exitCode: 0,
        }),
        async cancel() {
          queue.close()
        },
        lastActivityAt: () => Date.now(),
      }
    },
  } as never
}

async function startTestDaemon(dataDir: string, profile?: string): Promise<DaemonHandle> {
  return startDaemon({
    dataDir,
    ...(profile === undefined ? {} : { profile }),
    port: 0,
    fsync: false,
    backend: fakeBackend(),
    onWarn: () => {},
    onInfo: () => {},
  })
}

async function request(
  daemon: DaemonHandle,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${daemon.url}${path}`, init)
  return { status: response.status, body: await response.json().catch(() => null) }
}

async function listServices(daemon: DaemonHandle): Promise<ServiceView[]> {
  const response = await request(daemon, '/api/trigger-services')
  assert.equal(response.status, 200)
  return response.body.services as ServiceView[]
}

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value !== null) return value
    if (Date.now() > deadline) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

test('dev 启动安装定时器与目录监控两个程序触发服务，并替换旧测试触发器', async () => {
  const dataDir = await makeTempDir('dev-default-trigger-services')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    const agents = await request(daemon, '/api/agents')
    assert.equal(agents.status, 200)
    const defaultAgentId = agents.body.defaultAgentId as string
    const services = await listServices(daemon)
    assert.deepEqual(services.map((item) => item.id).sort(), [DEV_DIRECTORY_SERVICE_ID, DEV_TIMER_SERVICE_ID])
    const timer = services.find((item) => item.id === DEV_TIMER_SERVICE_ID)!
    const directory = services.find((item) => item.id === DEV_DIRECTORY_SERVICE_ID)!
    assert.equal(timer.enabled, true)
    assert.equal(directory.enabled, true)
    assert.deepEqual(timer.manifest.triggers.map((item) => item.key), ['tick'])
    assert.deepEqual(directory.manifest.triggers.map((item) => item.key), ['files-changed'])
    assert.equal(timer.bindings[0]?.agentId, defaultAgentId)
    assert.equal(directory.bindings[0]?.agentId, defaultAgentId)
    assert.equal('workDir' in timer.bindings[0]!, false)
    assert.equal('workDir' in directory.bindings[0]!, false)
    assert.equal(directory.config['directory'], devDefaultDirectoryRoot(dataDir))
    assert.equal((await request(daemon, '/api/triggers')).body.items.length, 0)

    const running = await waitFor(async () => {
      const current = await listServices(daemon!)
      return current.every((item) => item.runtime.state === 'running' && item.runtime.lastHeartbeatAt !== null)
        ? current
        : null
    })
    assert.equal(new Set(running.map((item) => item.runtime.runId)).size, 2)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('非 dev 频道不自动安装测试触发服务', async () => {
  const dataDir = await makeTempDir('non-dev-trigger-services')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir)
    assert.deepEqual(await listServices(daemon), [])
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('触发服务整体开关可以一次暂停并恢复全部服务', async () => {
  const dataDir = await makeTempDir('bulk-trigger-services')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    await waitFor(async () => {
      const current = await listServices(daemon!)
      return current.every((item) => item.runtime.state === 'running' && item.runtime.lastHeartbeatAt !== null)
        ? current
        : null
    })

    const paused = await request(daemon, '/api/trigger-services', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    assert.equal(paused.status, 200)
    assert.ok((paused.body.services as ServiceView[]).every((item) => item.enabled === false && item.runtime.state === 'stopped'))

    const resumed = await request(daemon, '/api/trigger-services', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    assert.equal(resumed.status, 200)
    assert.ok((resumed.body.services as ServiceView[]).every((item) => item.enabled === true))
    await waitFor(async () => {
      const current = await listServices(daemon!)
      return current.every((item) => item.runtime.state === 'running' && item.runtime.lastHeartbeatAt !== null)
        ? current
        : null
    })
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('触发服务卸载后会停止进程并从列表移除', async () => {
  const dataDir = await makeTempDir('uninstall-trigger-service')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    await waitFor(async () => {
      const current = await listServices(daemon!)
      return current.every((item) => item.runtime.state === 'running') ? current : null
    })
    const removed = await request(daemon, `/api/trigger-services/${DEV_TIMER_SERVICE_ID}`, {
      method: 'DELETE',
    })
    assert.equal(removed.status, 204)
    const remaining = await listServices(daemon)
    assert.equal(remaining.some((item) => item.id === DEV_TIMER_SERVICE_ID), false)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('模拟触发通过 manifest 指定槽位选择执行者并进入任务页，投递保留关联', async () => {
  const dataDir = await makeTempDir('simulate-trigger-service')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    const simulated = await request(
      daemon,
      `/api/trigger-services/${DEV_TIMER_SERVICE_ID}/simulate/tick`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '模拟定时任务', task: '请确认模拟服务已触发。' }),
      },
    )
    assert.equal(simulated.status, 202)
    assert.equal(simulated.body.state, 'accepted')
    assert.ok(simulated.body.issueId)
    assert.ok(simulated.body.runId)
    const detail = await request(daemon, `/api/trigger-services/${DEV_TIMER_SERVICE_ID}`)
    assert.equal(detail.status, 200)
    const delivery = (detail.body.deliveries as ServiceView['deliveries'])?.[0]
    assert.equal(delivery?.state, 'accepted')
    assert.equal(delivery?.issueId, simulated.body.issueId)
    const issues = await request(daemon, '/api/issues')
    assert.equal(issues.status, 200)
    const issue = (issues.body.items as Array<{ id: string; source: unknown }>).find(
      (item) => item.id === simulated.body.issueId,
    )
    assert.deepEqual(issue?.source, {
      kind: 'service',
      serviceId: DEV_TIMER_SERVICE_ID,
      serviceName: '开发版定时测试',
      triggerKey: 'tick',
    })
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})

test('目录监控服务真的观察文件变化并产生已接受投递', async () => {
  const dataDir = await makeTempDir('directory-trigger-service')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startTestDaemon(dataDir, 'dev')
    await waitFor(async () => {
      const service = (await listServices(daemon!)).find((item) => item.id === DEV_DIRECTORY_SERVICE_ID)
      return service?.runtime.state === 'running' ? service : null
    })
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    await writeFile(join(devDefaultDirectoryRoot(dataDir), 'trigger-me.txt'), 'hello')
    const delivery = await waitFor(async () => {
      const detail = await request(daemon!, `/api/trigger-services/${DEV_DIRECTORY_SERVICE_ID}`)
      const found = (detail.body.deliveries as Array<{ state: string; requestId: string; issueId: string | null }>)
        ?.find((item) => item.state === 'accepted' && item.issueId !== null)
      return found ?? null
    }, 12_000)
    assert.match(delivery.requestId, /^directory-/)
    const issues = await request(daemon!, '/api/issues')
    const issue = (issues.body.items as Array<{ id: string; workDir: string | null }>).find(
      (item) => item.id === delivery.issueId,
    )
    assert.equal(issue?.workDir, devDefaultDirectoryRoot(dataDir))
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})
