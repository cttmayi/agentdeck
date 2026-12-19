import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Capability } from '@agentdeck/protocol'
import { startDaemon } from './server.ts'
import { appPackageEntries, writeTgz } from './testing/app-update.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const backend = {
  key: 'claude',
  protocol: 'stream-json',
  rejectDetectable: true,
  async probe() {
    return { available: false, command: 'claude', cliVersion: null }
  },
  async execute() {
    throw new Error('应用更新测试不执行智能体任务')
  },
} as never

async function call<T>(base: string, path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${path}`, init)
  return { status: response.status, body: (await response.json()) as T }
}

function post(token?: string): RequestInit {
  return {
    method: 'POST',
    headers: token === undefined ? {} : { 'x-agentdeck-update-token': token },
  }
}

describe('app update HTTP boundary', () => {
  test('没有 appUpdate 配置时不下发能力标志，路由也不存在', async () => {
    const root = await makeTempDir('app-update-api-off')
    const daemon = await startDaemon({
      dataDir: join(root, 'data'),
      workRoot: join(root, 'work'),
      port: 0,
      fsync: false,
      backend,
      installVendorSkills: false,
      onWarn: () => {},
    })
    try {
      const identity = await call<{ capabilities: string[] }>(daemon.url, '/api/identity')
      assert.equal(identity.body.capabilities.includes(Capability.AppUpgrade), false)
      const update = await call<{ error: string }>(daemon.url, '/api/app-update')
      assert.equal(update.status, 404)
    } finally {
      await daemon.close()
      await cleanup(root)
    }
  })

  test('源码运行模式保留能力标志，但明确拒绝检查和安装', async () => {
    const root = await makeTempDir('app-update-api-dev')
    const daemon = await startDaemon({
      dataDir: join(root, 'data'),
      workRoot: join(root, 'work'),
      port: 0,
      fsync: false,
      backend,
      installVendorSkills: false,
      onWarn: () => {},
      appUpdate: {
        currentVersion: '0.8.0',
        mode: 'development',
        requestRestart: () => {},
      },
    })
    try {
      const identity = await call<{ capabilities: string[] }>(daemon.url, '/api/identity')
      assert.equal(identity.body.capabilities.includes(Capability.AppUpgrade), true)
      const state = await call<{ supported: boolean; error: { code: string } }>(daemon.url, '/api/app-update')
      assert.equal(state.body.supported, false)
      assert.equal(state.body.error.code, 'development')
      const denied = await call<{ error: { code: string } }>(daemon.url, '/api/app-update/check', post())
      assert.equal(denied.status, 409)
      assert.equal(denied.body.error.code, 'development')
    } finally {
      await daemon.close()
      await cleanup(root)
    }
  })

  test('检查需要令牌；运行中任务禁止安装；成功后返回 restarting 并请求重启', async () => {
    const root = await makeTempDir('app-update-api-installed')
    const installRoot = join(root, 'install')
    const dataDir = join(root, 'data')
    await mkdir(installRoot, { recursive: true })
    await mkdir(dataDir, { recursive: true })
    const tgz = join(root, 'agentdeck-0.8.1.tgz')
    await writeTgz(tgz, appPackageEntries('0.8.1'))
    const archive = await readFile(tgz)
    const digest = createHash('sha256').update(archive).digest('hex')
    let running = 0
    let restartRequested = false

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('latest.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            version: '0.8.1',
            tag: 'v0.8.1',
            package: 'agentdeck-0.8.1.tgz',
            sha256: digest,
            size: archive.byteLength,
          }),
          { status: 200 },
        )
      }
      return new Response(archive, { status: 200 })
    }

    const daemon = await startDaemon({
      dataDir,
      workRoot: join(root, 'work'),
      port: 0,
      fsync: false,
      backend,
      installVendorSkills: false,
      onWarn: () => {},
      appUpdate: {
        currentVersion: '0.8.0',
        mode: 'installed',
        installRoot,
        feedUrl: 'https://updates.example/latest.json',
        fetchImpl,
        activeRunCount: () => running,
        requestRestart: () => {
          restartRequested = true
        },
        launchHelper: async () => {},
      },
    })
    try {
      const initial = await call<{ operationToken: string; state: string }>(daemon.url, '/api/app-update')
      assert.equal(initial.status, 200)
      assert.equal(initial.body.state, 'idle')

      const noToken = await call<{ error: { code: string } }>(
        daemon.url,
        '/api/app-update/check',
        post(),
      )
      assert.equal(noToken.status, 403)
      assert.equal(noToken.body.error.code, 'invalid_token')

      const checked = await call<{ state: string; operationToken: string; latestVersion: string }>(
        daemon.url,
        '/api/app-update/check',
        post(initial.body.operationToken),
      )
      assert.equal(checked.status, 200)
      assert.equal(checked.body.state, 'available')
      assert.equal(checked.body.latestVersion, '0.8.1')

      running = 1
      const busy = await call<{ error: { code: string } }>(
        daemon.url,
        '/api/app-update/install',
        post(checked.body.operationToken),
      )
      assert.equal(busy.status, 409)
      assert.equal(busy.body.error.code, 'tasks_running')

      running = 0
      const installed = await call<{ state: string; operationToken: string }>(
        daemon.url,
        '/api/app-update/install',
        post(checked.body.operationToken),
      )
      assert.equal(installed.status, 202)
      assert.equal(installed.body.state, 'restarting')
      assert.notEqual(installed.body.operationToken, checked.body.operationToken)
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(restartRequested, true)
    } finally {
      await daemon.close()
      await cleanup(root)
    }
  })
})
