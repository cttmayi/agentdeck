import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ApiError } from './api.ts'
import {
  appUpdateStateFromError,
  createAppUpdateCommands,
  formatByteCount,
  isAppUpdateState,
  updateProgressPercent,
  waitForRestartedVersion,
  type AppUpdateState,
} from './app-update.ts'

const ready: AppUpdateState = {
  state: 'available',
  currentVersion: '0.8.0',
  latestVersion: '0.8.1',
  mode: 'installed',
  supported: true,
  operationToken: 'token-1',
  progress: null,
  error: null,
}

describe('app update web commands', () => {
  test('状态形状需要 operationToken；服务端错误正文仍恢复成状态', () => {
    assert.equal(isAppUpdateState(ready), true)
    assert.equal(isAppUpdateState({ ...ready, operationToken: undefined }), false)
    const failed = { ...ready, state: 'error', error: { code: 'feed_failed', message: 'offline' } }
    const err = new ApiError('conflict', 409, failed)
    assert.deepEqual(appUpdateStateFromError(err), failed)
  })

  test('检查、在线安装、本地安装使用各自路径，并带一次性令牌', async () => {
    const calls: Array<{ path: string; init?: RequestInit }> = []
    const commands = createAppUpdateCommands({
      read: async <T>(path: string) => {
        calls.push({ path })
        return ready as T
      },
      request: async <T>(path: string, init?: RequestInit) => {
        calls.push({ path, ...(init === undefined ? {} : { init }) })
        return ready as T
      },
    })
    await commands.get()
    await commands.check('token-1')
    await commands.install('token-2')
    await commands.installLocal('/tmp/agentdeck-0.8.1.tgz', 'token-3')
    assert.deepEqual(
      calls.map((call) => call.path),
      [
        '/api/app-update',
        '/api/app-update/check',
        '/api/app-update/install',
        '/api/app-update/install-local',
      ],
    )
    assert.equal(calls[1]?.init?.method, 'POST')
    assert.equal(new Headers(calls[1]?.init?.headers).get('x-agentdeck-update-token'), 'token-1')
    assert.equal(calls[3]?.init?.body, JSON.stringify({ path: '/tmp/agentdeck-0.8.1.tgz' }))
    assert.equal(new Headers(calls[3]?.init?.headers).get('x-agentdeck-update-token'), 'token-3')
  })

  test('HTTP 409 的领域错误返回最新状态，网络错误继续抛出', async () => {
    const failed = {
      ...ready,
      state: 'available' as const,
      error: { code: 'tasks_running', message: 'still running' },
    }
    const domainError = createAppUpdateCommands({
      read: async <T>() => ready as T,
      request: async <T>() => {
        throw new ApiError('tasks running', 409, failed)
      },
    })
    assert.deepEqual(await domainError.install('token-1'), failed)

    const networkError = createAppUpdateCommands({
      read: async <T>() => ready as T,
      request: async <T>() => {
        throw new Error('daemon unavailable')
      },
    })
    await assert.rejects(() => networkError.install('token-1'), /daemon unavailable/)
  })

  test('进度百分比夹在 0–100，字节格式稳定', () => {
    assert.equal(updateProgressPercent({ received: 5, total: 10 }), 50)
    assert.equal(updateProgressPercent({ received: 20, total: 10 }), 100)
    assert.equal(updateProgressPercent(null), null)
    assert.equal(formatByteCount(512), '512 B')
    assert.equal(formatByteCount(1536), '1.5 KB')
    assert.equal(formatByteCount(1024 * 1024 * 2), '2.0 MB')
  })

  test('重启等待区分新版上线、旧版恢复与超时', async () => {
    let now = 0
    const advance = async (ms: number) => {
      now += ms
    }
    assert.deepEqual(
      await waitForRestartedVersion({
        currentVersion: '0.8.0',
        targetVersion: '0.8.1',
        pollMs: 100,
        now: () => now,
        sleep: advance,
        readVersion: async () => '0.8.1',
      }),
      { status: 'updated', version: '0.8.1' },
    )

    now = 0
    const versions: Array<string | Error> = [
      new Error('down'),
      new Error('down'),
      '0.8.0',
    ]
    assert.deepEqual(
      await waitForRestartedVersion({
        currentVersion: '0.8.0',
        targetVersion: '0.8.1',
        pollMs: 100,
        graceMs: 200,
        now: () => now,
        sleep: advance,
        readVersion: async () => {
          const value = versions.shift()
          if (value instanceof Error) throw value
          return value ?? null
        },
      }),
      { status: 'restored_old', version: '0.8.0' },
    )

    now = 0
    assert.deepEqual(
      await waitForRestartedVersion({
        currentVersion: '0.8.0',
        targetVersion: '0.8.1',
        pollMs: 100,
        timeoutMs: 250,
        now: () => now,
        sleep: advance,
        readVersion: async () => {
          throw new Error('down')
        },
      }),
      { status: 'timeout' },
    )
  })
})
