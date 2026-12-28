import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { runGithubCliWithRetry } from './gh-retry.mjs'

function noWaitRetryOptions(overrides = {}) {
  return {
    maxAttempts: 3,
    baseDelayMs: 10,
    maxDelayMs: 100,
    random: () => 0,
    sleep: async () => {},
    ...overrides,
  }
}

describe('gh-retry 发布命令包装', () => {
  test('HTTP2 framing 临时失败后重试，并只输出最终成功结果', async () => {
    const results = [
      { exitCode: 1, signal: null, error: null, stdout: '', stderr: 'Error in the HTTP2 framing layer' },
      { exitCode: 0, signal: null, error: null, stdout: 'uploaded\n', stderr: '' },
    ]
    let calls = 0
    let stdout = ''
    let stderr = ''
    const result = await runGithubCliWithRetry(['release', 'upload', 'v1.0.0'], {
      run: async () => {
        calls += 1
        return results.shift()
      },
      retryOptions: noWaitRetryOptions(),
      writeStdout: (text) => {
        stdout += text
      },
      writeStderr: (text) => {
        stderr += text
      },
    })
    assert.equal(result.exitCode, 0)
    assert.equal(calls, 2)
    assert.equal(stdout, 'uploaded\n')
    assert.match(stderr, /下一次 2\/3/)
    assert.match(stderr, /HTTP2 framing layer/)
  })

  test('权限错误立即失败，不吞掉 gh 的原始输出', async () => {
    let calls = 0
    await assert.rejects(
      runGithubCliWithRetry(['release', 'edit', 'v1.0.0'], {
        run: async () => {
          calls += 1
          return {
            exitCode: 4,
            signal: null,
            error: null,
            stdout: '',
            stderr: 'HTTP 401: Bad credentials',
          }
        },
        retryOptions: noWaitRetryOptions(),
        writeStdout: () => {},
        writeStderr: () => {},
      }),
      (error) => error?.exitCode === 4 && /Bad credentials/.test(error.message),
    )
    assert.equal(calls, 1)
  })

  test('启动命令本身失败（ENOENT）属于确定性错误，不重试', async () => {
    let calls = 0
    await assert.rejects(
      runGithubCliWithRetry(['release', 'view', 'v1.0.0'], {
        run: async () => {
          calls += 1
          return {
            exitCode: null,
            signal: null,
            error: Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }),
            stdout: '',
            stderr: '',
          }
        },
        retryOptions: noWaitRetryOptions(),
        writeStdout: () => {},
        writeStderr: () => {},
      }),
      /spawn gh ENOENT/,
    )
    assert.equal(calls, 1)
  })

  test('create 首次成功但响应丢失时，重试遇到已存在按幂等成功继续发布', async () => {
    const results = [
      { exitCode: 1, signal: null, error: null, stdout: '', stderr: 'Empty reply from server' },
      {
        exitCode: 1,
        signal: null,
        error: null,
        stdout: '',
        stderr: 'a release with the same tag name already exists: v1.0.0 (already_exists)',
      },
    ]
    let calls = 0
    let stderr = ''
    const result = await runGithubCliWithRetry(
      ['release', 'create', 'v1.0.0', '--draft', '--title', 'v1.0.0'],
      {
        run: async () => {
          calls += 1
          return results.shift()
        },
        retryOptions: noWaitRetryOptions(),
        writeStdout: () => {},
        writeStderr: (text) => {
          stderr += text
        },
      },
    )
    assert.equal(result.exitCode, 0)
    assert.equal(calls, 2)
    assert.match(stderr, /Release 已存在，继续上传资产：v1\.0\.0/)
  })
})
