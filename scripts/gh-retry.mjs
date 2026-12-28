#!/usr/bin/env node
/**
 * 给 `gh` 命令增加有限网络重试，供 GitHub Actions 的发布步骤使用。
 *
 * 用法：`node scripts/gh-retry.mjs release upload ...`。只重试临时网络错误；认证、
 * 权限、参数和资产校验失败保持原退出码立即失败。
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { retryOperation } from './retry.mjs'
import { spawnCommand } from './run-command.mjs'

function oneLine(value) {
  return String(value ?? '').trim().split(/\r?\n/, 1)[0] ?? ''
}

function isExistingReleaseCreate(args, detail) {
  return (
    args[0] === 'release' &&
    args[1] === 'create' &&
    /already[ _-]?exists|same tag name already exists/i.test(detail)
  )
}

export function runGithubCli(args, { command = 'gh', env = process.env } = {}) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const child = spawnCommand(command, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve({ ...result, stdout, stderr })
    }
    child.on('error', (error) => {
      finish({ exitCode: null, signal: null, error })
    })
    child.on('close', (exitCode, signal) => {
      finish({ exitCode: exitCode ?? 1, signal, error: null })
    })
  })
}

export async function runGithubCliWithRetry(args, options = {}) {
  if (!Array.isArray(args) || args.length === 0) throw new TypeError('缺少 gh 参数')
  const run = options.run ?? runGithubCli
  const command = options.command ?? 'gh'
  const env = options.env ?? process.env
  const writeStdout = options.writeStdout ?? ((text) => process.stdout.write(text))
  const writeStderr = options.writeStderr ?? ((text) => process.stderr.write(text))
  const callerRetryOptions = options.retryOptions ?? {}
  const retryOptions = {
    ...callerRetryOptions,
    onRetry:
      callerRetryOptions.onRetry ??
      (({ error, nextAttempt, maxAttempts, delayMs }) => {
        const reason = oneLine(error instanceof Error ? error.message : String(error))
        writeStderr(
          `GitHub 网络请求失败，${String(Math.ceil(delayMs / 1000))} 秒后重试` +
            `（下一次 ${String(nextAttempt)}/${String(maxAttempts)}）：${reason}\n`,
        )
      }),
  }

  return retryOperation(async () => {
    const result = await run(args, { command, env })
    if (result.exitCode === 0) {
      if (result.stdout !== '') writeStdout(result.stdout)
      if (result.stderr !== '') writeStderr(result.stderr)
      return result
    }
    const detail = [
      result.stderr?.trim(),
      result.stdout?.trim(),
      result.error instanceof Error ? result.error.message.trim() : '',
    ]
      .filter((part) => part !== undefined && part !== '')
      .join('\n')
    if (isExistingReleaseCreate(args, detail)) {
      writeStderr(`Release 已存在，继续上传资产：${args[2] ?? '(当前 tag)'}\n`)
      return { ...result, exitCode: 0, signal: null, error: null, stderr: '' }
    }
    const error = new Error(
      detail === ''
        ? `gh ${args[0] ?? ''} 失败（退出码 ${String(result.exitCode ?? 'unknown')}）`
        : detail,
    )
    error.exitCode = result.exitCode
    error.stdout = result.stdout
    error.stderr = result.stderr
    error.cause = result.error ?? undefined
    throw error
  }, retryOptions)
}

async function main(argv) {
  if (argv.length === 0) {
    process.stderr.write('用法：node scripts/gh-retry.mjs <gh 子命令与参数...>\n')
    return 2
  }
  try {
    await runGithubCliWithRetry(argv)
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`✗ ${message}\n`)
    return typeof error?.exitCode === 'number' && error.exitCode !== 0 ? error.exitCode : 1
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
