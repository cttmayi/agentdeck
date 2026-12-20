import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startDaemon } from './server.ts'
import { stubRuntimeBackend } from './testing/stub-runtime.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

test('已退役的一次性任务路由保持 404', async () => {
  const dataDir = await makeTempDir('retired-task-routes')
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    fsync: false,
    backend: stubRuntimeBackend('claude', { available: false }),
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    const submitted = await fetch(`${daemon.url}/api/task`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '不应再执行' }),
    })
    assert.equal(submitted.status, 404, 'POST /api/task 必须已经退出')

    const polled = await fetch(`${daemon.url}/api/task/01MA0000000000000000000000`)
    assert.equal(polled.status, 404, 'GET /api/task/{runId} 必须已经退出')
  } finally {
    await daemon.close()
    await cleanup(dataDir)
  }
})
