import { spawnProcessTree } from '@agentdeck/agent-core'

export type ChatCommandShell = 'shell' | 'powershell' | 'cmd'

export interface ChatCommandResult {
  command: string
  shell: ChatCommandShell
  cwd: string
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  error: string | null
  timedOut: boolean
  truncated: boolean
  durationMs: number
}

export interface RunChatCommandOptions {
  command: string
  cwd: string
  shell?: ChatCommandShell
  timeoutMs?: number
  maxOutputChars?: number
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

export interface ChatCommandInvocation {
  command: string
  args: string[]
}

function invocationFor(
  shell: ChatCommandShell,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): ChatCommandInvocation | { error: string } {
  if (shell === 'powershell') {
    return platform === 'win32'
      ? { command: 'powershell.exe', args: ['-NoProfile', '-Command'] }
      : { command: 'pwsh', args: ['-NoProfile', '-Command'] }
  }
  if (shell === 'cmd') {
    if (platform !== 'win32') {
      return { error: 'cmd 命令只能在 Windows 上执行' }
    }
    return {
      command: env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe',
      args: ['/d', '/s', '/c'],
    }
  }
  if (platform === 'win32') {
    return {
      command: env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe',
      args: ['/d', '/s', '/c'],
    }
  }
  return { command: '/bin/sh', args: ['-lc'] }
}

function appendTail(current: string, addition: string, limit: number): {
  text: string
  truncated: boolean
} {
  const joined = current + addition
  if (joined.length <= limit) return { text: joined, truncated: false }
  return { text: joined.slice(joined.length - limit), truncated: true }
}

export async function runChatCommand(options: RunChatCommandOptions): Promise<ChatCommandResult> {
  const startedAt = Date.now()
  const shell = options.shell ?? 'shell'
  const cwd = options.cwd
  const command = options.command
  const timeoutMs = options.timeoutMs ?? 120_000
  const maxOutputChars = options.maxOutputChars ?? 64 * 1024
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const base = {
    command,
    shell,
    cwd,
    exitCode: null,
    signal: null,
    stdout: '',
    stderr: '',
    error: null,
    timedOut: false,
    truncated: false,
    durationMs: 0,
  } satisfies ChatCommandResult

  const invocation = invocationFor(shell, platform, env)
  if ('error' in invocation) {
    return { ...base, error: invocation.error, durationMs: Date.now() - startedAt }
  }

  let stdout = ''
  let stderr = ''
  let truncated = false
  let spawnError: string | null = null
  let child: ReturnType<typeof spawnProcessTree>
  try {
    child = spawnProcessTree({
      command: invocation.command,
      args: [...invocation.args, command],
      cwd,
      env,
      onStdoutLine: (line) => {
        const next = appendTail(stdout, `${line}\n`, maxOutputChars)
        stdout = next.text
        truncated ||= next.truncated
      },
      onStderrLine: (line) => {
        const next = appendTail(stderr, `${line}\n`, maxOutputChars)
        stderr = next.text
        truncated ||= next.truncated
      },
    })
  } catch (error) {
    return {
      ...base,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    }
  }

  child.endStdin()
  child.process.once('error', (error: Error) => {
    spawnError = error.message
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void child.terminate(5_000)
  }, timeoutMs)
  timer.unref()
  const exited = await child.exited
  clearTimeout(timer)

  return {
    ...base,
    exitCode: exited.code,
    signal: exited.signal,
    stdout,
    stderr,
    error: spawnError ?? (timedOut ? `命令超过 ${String(Math.ceil(timeoutMs / 1000))} 秒，已停止` : null),
    timedOut,
    truncated,
    durationMs: Date.now() - startedAt,
  }
}
