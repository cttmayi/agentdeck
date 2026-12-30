import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon, type DaemonOptions } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const backend = {
  key: 'claude',
  protocol: 'stream-json',
  rejectDetectable: true,
  async probe() {
    return { available: false, command: 'claude', cliVersion: null }
  },
  async execute() {
    throw new Error('远端目录测试不执行智能体任务')
  },
} as never

async function start(root: string, profile?: string) {
  const options: DaemonOptions = {
    dataDir: join(root, 'data'),
    workRoot: join(root, 'work'),
    port: 0,
    fsync: false,
    backend,
    installVendorSkills: false,
    onWarn: () => {},
    onInfo: () => {},
    ...(profile === undefined ? {} : { profile }),
  }
  return startDaemon(options)
}

describe('remote directory HTTP boundary', () => {
  test('the route exists only in the remote profile', async () => {
    const root = await makeTempDir('remote-directory-off')
    const daemon = await start(root)
    try {
      const response = await fetch(`${daemon.url}/api/remote-directory`)
      assert.equal(response.status, 404)
    } finally {
      await daemon.close()
      await cleanup(root)
    }
  })

  test('remote profile serves loopback pages and rejects other origins', async () => {
    const root = await makeTempDir('remote-directory-on')
    const daemon = await start(root, 'remote')
    try {
      const allowed = await fetch(`${daemon.url}/api/remote-directory`, {
        headers: { Origin: 'http://127.0.0.1:4517' },
      })
      assert.equal(allowed.status, 200)
      assert.equal(
        allowed.headers.get('access-control-allow-origin'),
        'http://127.0.0.1:4517',
      )
      assert.equal(allowed.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await allowed.json(), { schemaVersion: 1, skills: [], agents: [] })

      const preflight = await fetch(`${daemon.url}/api/remote-directory`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:4517',
          'Access-Control-Request-Method': 'GET',
        },
      })
      assert.equal(preflight.status, 204)
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:4517')

      for (const origin of ['https://example.com', 'http://127.0.0.1.evil.example']) {
        const denied = await fetch(`${daemon.url}/api/remote-directory`, {
          headers: { Origin: origin },
        })
        assert.equal(denied.status, 403)
        assert.equal(denied.headers.get('access-control-allow-origin'), null)
      }
    } finally {
      await daemon.close()
      await cleanup(root)
    }
  })
})
