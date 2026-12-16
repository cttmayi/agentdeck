import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'

const WINDOWS_SPAWNABLE_EXTENSIONS = ['.exe', '.com', '.cmd', '.bat']

function envValue(env, name) {
  const direct = env[name]
  if (direct !== undefined) return direct
  const lower = name.toLowerCase()
  const match = Object.keys(env).find((key) => key.toLowerCase() === lower)
  return match === undefined ? undefined : env[match]
}

function windowsCandidateExtensions(pathext) {
  const declared = (pathext ?? '')
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext !== '' && WINDOWS_SPAWNABLE_EXTENSIONS.includes(ext))
  for (const ext of WINDOWS_SPAWNABLE_EXTENSIONS) {
    if (!declared.includes(ext)) declared.push(ext)
  }
  return [...new Set([...declared, ''])]
}

function resolveWindowsCommand(command, env, exists) {
  const hasDirectory = command.includes('\\') || command.includes('/')
  const bases = hasDirectory
    ? [command]
    : (envValue(env, 'PATH') ?? '')
        .split(';')
        .map((directory) => directory.trim().replace(/^"(.*)"$/, '$1'))
        .filter((directory) => directory !== '')
        .map((directory) => `${directory.replace(/[\\/]+$/, '')}\\${command}`)
  for (const base of bases) {
    for (const ext of windowsCandidateExtensions(envValue(env, 'PATHEXT'))) {
      const candidate = `${base}${ext}`
      if (exists(candidate)) return candidate
    }
  }
  return command
}

export function quoteForCmd(arg) {
  if (arg === '') return '""'
  if (/["%\r\n]/.test(arg)) return null
  return /[\s&|<>^()]/.test(arg) ? `"${arg}"` : arg
}

export function buildCmdLine(command, args) {
  if (quoteForCmd(command) === null) {
    throw new Error(
      `Windows 无法安全地通过 cmd.exe 执行含 "、% 或换行的路径：${command}。` +
        '请把仓库、pnpm/npm 和安装前缀放到不含这些字符的位置。',
    )
  }
  const parts = [`"${command}"`]
  for (const arg of args) {
    const quoted = quoteForCmd(arg)
    if (quoted === null) {
      throw new Error(
        `Windows 无法安全地通过 cmd.exe 传递含 "、% 或换行的参数：${JSON.stringify(arg)}。` +
          '请把相关路径放到不含这些字符的位置。',
      )
    }
    parts.push(quoted)
  }
  return `"${parts.join(' ')}"`
}

/**
 * Windows 不能直接 exec 名为 `pnpm`、`npm` 的 `.cmd` 垫片（Node 会抛 EINVAL），
 * 所以先按 PATH/PATHEXT 找到真实文件；`.cmd`/`.bat` 交给 cmd.exe，并让 Node 原样传入
 * 已经拼好的命令行。规则与 `packages/agent-core/src/spawn-target.ts` 保持一致。
 */
export function commandPlan(command, args, input = {}) {
  const platform = input.platform ?? process.platform
  const direct = { command, args: [...args], verbatim: false, via: 'direct' }
  if (platform !== 'win32') return direct

  const env = input.env ?? process.env
  const exists = input.exists ?? existsSync
  const resolved = win32.extname(command) === '' ? resolveWindowsCommand(command, env, exists) : command
  const ext = win32.extname(resolved).toLowerCase()
  if (ext !== '.cmd' && ext !== '.bat') return { ...direct, command: resolved }

  return {
    command: envValue(env, 'COMSPEC') ?? 'cmd.exe',
    args: ['/d', '/s', '/c', buildCmdLine(resolved, args)],
    verbatim: true,
    via: 'cmd',
  }
}

export function runCommand(command, args, options = {}, runtime = {}) {
  const invocation = invocationFor(command, args, options, runtime)
  const exec = runtime.exec ?? execFileSync
  return exec(invocation.command, invocation.args, invocation.options)
}

export function spawnCommandSync(command, args, options = {}, runtime = {}) {
  const invocation = invocationFor(command, args, options, runtime)
  const exec = runtime.exec ?? spawnSync
  return exec(invocation.command, invocation.args, invocation.options)
}

export function spawnCommand(command, args, options = {}, runtime = {}) {
  const invocation = invocationFor(command, args, options, runtime)
  const exec = runtime.exec ?? spawn
  return exec(invocation.command, invocation.args, invocation.options)
}

function invocationFor(command, args, options, runtime) {
  const env = runtime.env ?? options.env ?? process.env
  const plan = commandPlan(command, args, {
    platform: runtime.platform,
    env,
    exists: runtime.exists,
  })
  return {
    command: plan.command,
    args: plan.args,
    options: {
      ...options,
      windowsVerbatimArguments: plan.verbatim,
    },
  }
}
