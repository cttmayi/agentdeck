import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  isRetryableHttpStatus,
  isRetryableNetworkError,
  retryDelayMs,
  retryOperation,
} from './retry.mjs'

describe('网络重试分类', () => {
  test('只把临时连接错误与 408/429/5xx 视为可重试', () => {
    assert.equal(isRetryableHttpStatus(408), true)
    assert.equal(isRetryableHttpStatus(429), true)
    assert.equal(isRetryableHttpStatus(502), true)
    assert.equal(isRetryableHttpStatus(503), true)
    assert.equal(isRetryableHttpStatus(401), false)
    assert.equal(isRetryableHttpStatus(403), false)
    assert.equal(isRetryableHttpStatus(404), false)
    assert.equal(isRetryableHttpStatus(422), false)

    assert.equal(isRetryableNetworkError(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), true)
    assert.equal(isRetryableNetworkError({ status: 503 }), true)
    assert.equal(
      isRetryableNetworkError(new Error('Error in the HTTP2 framing layer')),
      true,
    )
    assert.equal(isRetryableNetworkError(new Error('Empty reply from server')), true)
    assert.equal(
      isRetryableNetworkError(new Error('outer', { cause: Object.assign(new Error('inner'), { code: 'ETIMEDOUT' }) })),
      true,
    )
  })

  test('认证、权限、版本与校验错误不重试', () => {
    assert.equal(isRetryableNetworkError({ status: 401 }), false)
    assert.equal(isRetryableNetworkError(new Error('HTTP 403: Forbidden')), false)
    assert.equal(isRetryableNetworkError(new Error('版本号不一致')), false)
    assert.equal(isRetryableNetworkError(new SyntaxError('Unexpected token')), false)
    assert.equal(isRetryableNetworkError(Object.assign(new Error('missing'), { code: 'ENOENT' })), false)
    assert.equal(isRetryableNetworkError(new Error('RPC failed; HTTP 403')), false)
  })
})

describe('有限重试与退避', () => {
  test('临时失败后成功，提示下一次次数并按指数退避', async () => {
    const sleeps = []
    const retries = []
    let calls = 0
    const result = await retryOperation(
      async () => {
        calls += 1
        if (calls < 3) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
        return 'ok'
      },
      {
        maxAttempts: 5,
        baseDelayMs: 100,
        maxDelayMs: 1_000,
        random: () => 0,
        sleep: async (delayMs) => sleeps.push(delayMs),
        onRetry: (event) => retries.push(event),
      },
    )
    assert.equal(result, 'ok')
    assert.equal(calls, 3)
    assert.deepEqual(sleeps, [100, 200])
    assert.deepEqual(
      retries.map(({ attempt, nextAttempt, maxAttempts }) => [attempt, nextAttempt, maxAttempts]),
      [
        [1, 2, 5],
        [2, 3, 5],
      ],
    )
  })

  test('达到上限后返回最后一次错误，不会无限重试', async () => {
    const sleeps = []
    let calls = 0
    await assert.rejects(
      retryOperation(
        async () => {
          calls += 1
          throw { status: 503, message: 'unavailable' }
        },
        {
          maxAttempts: 3,
          baseDelayMs: 50,
          maxDelayMs: 500,
          random: () => 0,
          sleep: async (delayMs) => sleeps.push(delayMs),
        },
      ),
      (error) => error?.status === 503,
    )
    assert.equal(calls, 3)
    assert.deepEqual(sleeps, [50, 100])
  })

  test('401 立即失败，不消耗重试次数', async () => {
    let calls = 0
    let retries = 0
    await assert.rejects(
      retryOperation(
        async () => {
          calls += 1
          throw Object.assign(new Error('bad credentials'), { status: 401 })
        },
        {
          maxAttempts: 5,
          onRetry: () => {
            retries += 1
          },
          sleep: async () => {},
        },
      ),
      /bad credentials/,
    )
    assert.equal(calls, 1)
    assert.equal(retries, 0)
  })

  test('退避有上限，随机抖动不会突破上限', () => {
    assert.equal(retryDelayMs(1, { baseDelayMs: 2_000, maxDelayMs: 30_000, random: () => 0 }), 2_000)
    assert.equal(retryDelayMs(2, { baseDelayMs: 2_000, maxDelayMs: 30_000, random: () => 0 }), 4_000)
    assert.equal(retryDelayMs(5, { baseDelayMs: 2_000, maxDelayMs: 30_000, random: () => 0 }), 30_000)
    assert.equal(retryDelayMs(5, { baseDelayMs: 2_000, maxDelayMs: 30_000, random: () => 1 }), 30_000)
  })

  test('尝试次数必须有效', async () => {
    await assert.rejects(retryOperation(async () => {}, { maxAttempts: 0 }), /至少 1/)
    await assert.rejects(retryOperation(async () => {}, { maxAttempts: 1.5 }), /至少 1/)
  })
})
