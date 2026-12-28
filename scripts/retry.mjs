/**
 * GitHub 网络操作的有限重试。
 *
 * 只重试连接中断、超时、DNS 临时失败与 408/429/5xx；认证、权限、版本不一致和
 * 校验失败都是确定性错误，立即返回，避免把真正的配置问题拖成几十秒的等待。
 */

export const DEFAULT_MAX_ATTEMPTS = 5
export const DEFAULT_BASE_DELAY_MS = 2_000
export const DEFAULT_MAX_DELAY_MS = 30_000

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504])
const RETRYABLE_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
])

const RETRYABLE_MESSAGE_PATTERNS = [
  /Error in the HTTP2 framing layer/i,
  /Empty reply from server/i,
  /Bad Gateway/i,
  /Gateway Timeout/i,
  /Service Unavailable/i,
  /Too Many Requests/i,
  /secondary rate limit/i,
  /socket hang up/i,
  /fetch failed/i,
  /failed to connect/i,
  /connection (?:aborted|closed|reset|timed out)/i,
  /connection reset by peer/i,
  /recv failure/i,
  /send failure/i,
  /network is unreachable/i,
  /temporary failure in name resolution/i,
  /TLS handshake timeout/i,
  /i\/o timeout/i,
  /unexpected EOF/i,
  /server closed connection/i,
  /remote end hung up unexpectedly/i,
  /RPC failed/i,
  /stream error/i,
  /\bHTTP\s+(?:408|429|500|502|503|504)\b/i,
]

const DETERMINISTIC_HTTP_PATTERN =
  /\bHTTP\s*(?:[:：]|\s)\s*(?:400|401|403|404|405|409|410|412|413|415|422)\b/i

export function isRetryableHttpStatus(status) {
  return Number.isInteger(status) && RETRYABLE_HTTP_STATUSES.has(status)
}

function matchesRetryableMessage(value) {
  return typeof value === 'string' && RETRYABLE_MESSAGE_PATTERNS.some((pattern) => pattern.test(value))
}

function isRetryableErrorValue(error, depth, seen) {
  if (error === null || error === undefined || depth > 4) return false
  if (typeof error === 'string') {
    return !DETERMINISTIC_HTTP_PATTERN.test(error) && matchesRetryableMessage(error)
  }
  if (typeof error !== 'object' || seen.has(error)) return false
  seen.add(error)

  if (error.retryable === true) return true
  if (isRetryableHttpStatus(error.status) || isRetryableHttpStatus(error.statusCode)) return true
  if (typeof error.code === 'string' && RETRYABLE_ERROR_CODES.has(error.code)) return true
  if (error.name === 'TimeoutError') return true
  const message = `${String(error.name ?? '')} ${String(error.message ?? '')}`
  if (DETERMINISTIC_HTTP_PATTERN.test(message)) return false
  if (matchesRetryableMessage(message)) return true
  return isRetryableErrorValue(error.cause, depth + 1, seen)
}

export function isRetryableNetworkError(error) {
  return isRetryableErrorValue(error, 0, new Set())
}

export function retryDelayMs(
  failedAttempt,
  {
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MAX_DELAY_MS,
    random = Math.random,
  } = {},
) {
  const exponent = Math.min(Math.max(failedAttempt - 1, 0), 10)
  const base = Math.min(maxDelayMs, baseDelayMs * 2 ** exponent)
  const randomValue = Math.min(Math.max(Number(random()) || 0, 0), 1)
  const jitter = Math.floor(base * 0.2 * randomValue)
  return Math.min(maxDelayMs, base + jitter)
}

const defaultSleep = (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs))

export async function retryOperation(operation, options = {}) {
  if (typeof operation !== 'function') throw new TypeError('retryOperation 需要异步操作函数')
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
  const shouldRetry = options.shouldRetry ?? isRetryableNetworkError
  const sleep = options.sleep ?? defaultSleep
  const random = options.random ?? Math.random
  const onRetry = options.onRetry
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError('maxAttempts 必须是至少 1 的整数')
  }
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0 || !Number.isFinite(maxDelayMs) || maxDelayMs < 0) {
    throw new RangeError('重试延迟必须是非负有限数')
  }
  if (typeof shouldRetry !== 'function' || typeof sleep !== 'function' || typeof random !== 'function') {
    throw new TypeError('重试策略、sleep 与 random 必须是函数')
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation({ attempt, maxAttempts })
    } catch (error) {
      if (attempt >= maxAttempts || !shouldRetry(error, { attempt, maxAttempts })) throw error
      const delayMs = retryDelayMs(attempt, { baseDelayMs, maxDelayMs, random })
      if (onRetry !== undefined) {
        if (typeof onRetry !== 'function') throw new TypeError('onRetry 必须是函数')
        await onRetry({ error, attempt, nextAttempt: attempt + 1, maxAttempts, delayMs })
      }
      await sleep(delayMs)
    }
  }
  throw new Error('重试循环意外结束')
}
