import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const backend = {
  key: 'claude',
  protocol: 'stream-json',
  rejectDetectable: true,
  async probe() {
    return { available: false, command: 'claude', cliVersion: null }
  },
  async execute() {
    throw new Error('这个测试不执行任务')
  },
} as never

async function start(dataDir: string): Promise<DaemonHandle> {
  return startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend,
    onWarn: () => {},
    onInfo: () => {},
  })
}

async function put(url: string, body: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

test('全局触发并发上限默认 3、校验范围并跨重启保留', async () => {
  const dataDir = await makeTempDir('trigger-concurrency-setting')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await start(dataDir)
    const readLimit = async (): Promise<number> => {
      const identity = (await (await fetch(`${daemon!.url}/api/identity`)).json()) as {
        triggerMaxConcurrentRuns?: number
      }
      assert.equal(typeof identity.triggerMaxConcurrentRuns, 'number')
      return identity.triggerMaxConcurrentRuns!
    }
    assert.equal(await readLimit(), 3)

    for (const invalid of [0, 101, 1.5, '3']) {
      const rejected = await put(`${daemon.url}/api/workspace/trigger-concurrency`, { limit: invalid })
      assert.equal(rejected.status, 400, JSON.stringify(rejected.body))
    }

    const saved = await put(`${daemon.url}/api/workspace/trigger-concurrency`, { limit: 7 })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.deepEqual(saved.body, { limit: 7 })
    assert.equal(await readLimit(), 7)

    await daemon.close()
    daemon = null
    daemon = await start(dataDir)
    assert.equal(await readLimit(), 7)
  } finally {
    await daemon?.close()
    await cleanup(dataDir)
  }
})
