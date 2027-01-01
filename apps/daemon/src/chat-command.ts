import { spawnProcessTree, type ProcessHandle } from '@agentdeck/agent-core'
import { ulid } from '@agentdeck/protocol'
import { DEFAULT_IDLE_TIMEOUT_MS } from './idle-watchdog.ts'

export type ChatCommandShell = 'shell' | 'powershell' | 'cmd'

export type ChatCommandProcessStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed-out'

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
  // 多久没有输出算卡住（毫秒）；缺省 30 分钟，与每一轮运行的默认空闲上限一致。
  idleTimeoutMs?: number
  maxOutputChars?: number
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

export interface ChatCommandProcessInput extends RunChatCommandOptions {
  conversationId: string
  conversationTitle?: string
}

export interface ChatCommandProcessSummary {
  id: string
  conversationId: string
  conversationTitle: string
  command: string
  shell: ChatCommandShell
  cwd: string
  pid: number | null
  status: ChatCommandProcessStatus
  startedAt: number
  endedAt: number | null
  durationMs: number
  exitCode: number | null
  signal: string | null
}

export interface ChatCommandProcessView extends ChatCommandProcessSummary {
  stdout: string
  stderr: string
  error: string | null
  timedOut: boolean
  truncated: boolean
}

export interface ChatCommandInvocation {
  command: string
  args: string[]
}

interface ManagedChatCommand extends ChatCommandProcessView {
  handle: ProcessHandle | null
  done: Promise<void>
  timer: NodeJS.Timeout | null
  idleTimeoutMs: number
  maxOutputChars: number
  termination: 'cancel' | 'timeout' | null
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

function summaryOf(record: ManagedChatCommand): ChatCommandProcessSummary {
  return {
    id: record.id,
    conversationId: record.conversationId,
    conversationTitle: record.conversationTitle,
    command: record.command,
    shell: record.shell,
    cwd: record.cwd,
    pid: record.pid,
    status: record.status,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    durationMs: record.durationMs,
    exitCode: record.exitCode,
    signal: record.signal,
  }
}

function viewOf(record: ManagedChatCommand): ChatCommandProcessView {
  return {
    ...summaryOf(record),
    stdout: record.stdout,
    stderr: record.stderr,
    error: record.error,
    timedOut: record.timedOut,
    truncated: record.truncated,
  }
}

function armIdleTimer(record: ManagedChatCommand): void {
  if (record.timer !== null) {
    clearTimeout(record.timer)
    record.timer = null
  }
  if (record.status !== 'running' || record.termination !== null) return
  record.timer = setTimeout(() => {
    record.timer = null
    if (record.status !== 'running' || record.termination !== null) return
    record.timedOut = true
    record.termination = 'timeout'
    record.error = `已空闲超过 ${Math.round(record.idleTimeoutMs / 1000)} 秒没有任何输出，判定卡住并终止`
    void record.handle?.terminate(5_000)
  }, record.idleTimeoutMs)
  record.timer.unref()
}

export class ChatCommandManager {
  readonly #records = new Map<string, ManagedChatCommand>()
  readonly #maxHistory: number

  constructor(options: { maxHistory?: number } = {}) {
    this.#maxHistory = Math.max(1, options.maxHistory ?? 40)
  }

  start(input: ChatCommandProcessInput): ChatCommandProcessView {
    const startedAt = Date.now()
    const shell = input.shell ?? 'shell'
    const record: ManagedChatCommand = {
      id: ulid(),
      conversationId: input.conversationId,
      conversationTitle: input.conversationTitle ?? '',
      command: input.command,
      shell,
      cwd: input.cwd,
      pid: null,
      status: 'running',
      startedAt,
      endedAt: null,
      durationMs: 0,
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      error: null,
      timedOut: false,
      truncated: false,
      handle: null,
      done: Promise.resolve(),
      timer: null,
      idleTimeoutMs: input.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
      maxOutputChars: input.maxOutputChars ?? 64 * 1024,
      termination: null,
    }
    this.#records.set(record.id, record)
    this.#prune()

    const invocation = invocationFor(shell, input.platform ?? process.platform, input.env ?? process.env)
    if ('error' in invocation) {
      this.#finish(record, null, null, invocation.error)
      return viewOf(record)
    }

    let handle: ProcessHandle
    try {
      handle = spawnProcessTree({
        command: invocation.command,
        args: [...invocation.args, input.command],
        cwd: input.cwd,
        env: input.env ?? process.env,
        onStdoutLine: (line) => {
          const next = appendTail(record.stdout, `${line}\n`, record.maxOutputChars)
          record.stdout = next.text
          record.truncated ||= next.truncated
        },
        onStderrLine: (line) => {
          const next = appendTail(record.stderr, `${line}\n`, record.maxOutputChars)
          record.stderr = next.text
          record.truncated ||= next.truncated
        },
        onActivity: () => {
          armIdleTimer(record)
        },
      })
    } catch (error) {
      this.#finish(record, null, null, error instanceof Error ? error.message : String(error))
      return viewOf(record)
    }

    record.handle = handle
    record.pid = handle.pid ?? null
    handle.endStdin()
    handle.process.once('error', (error: Error) => {
      record.error = error.message
    })
    record.done = handle.exited.then(({ code, signal }) => {
      this.#finish(record, code, signal)
    })
    armIdleTimer(record)
    return viewOf(record)
  }

  list(): ChatCommandProcessSummary[] {
    return [...this.#records.values()]
      .sort((left, right) => right.startedAt - left.startedAt)
      .map(summaryOf)
  }

  runningCount(): number {
    let count = 0
    for (const record of this.#records.values()) {
      if (record.status === 'running') count += 1
    }
    return count
  }

  get(id: string): ChatCommandProcessView | null {
    const record = this.#records.get(id)
    return record ? viewOf(record) : null
  }

  async wait(id: string): Promise<ChatCommandProcessView | null> {
    const record = this.#records.get(id)
    if (record === undefined) return null
    await record.done
    return viewOf(record)
  }

  async cancel(id: string): Promise<ChatCommandProcessView | null> {
    const record = this.#records.get(id)
    if (record === undefined) return null
    if (record.status !== 'running') return viewOf(record)
    if (record.termination === null) record.termination = 'cancel'
    await record.handle?.terminate(5_000)
    await record.done
    return viewOf(record)
  }

  async close(): Promise<void> {
    await Promise.all(
      [...this.#records.values()]
        .filter((record) => record.status === 'running')
        .map((record) => this.cancel(record.id)),
    )
  }

  #finish(
    record: ManagedChatCommand,
    exitCode: number | null,
    signal: string | null,
    explicitError: string | null = null,
  ): void {
    if (record.status !== 'running') return
    if (record.timer !== null) clearTimeout(record.timer)
    const endedAt = Date.now()
    record.endedAt = endedAt
    record.durationMs = endedAt - record.startedAt
    record.exitCode = exitCode
    record.signal = signal
    if (explicitError !== null) record.error = explicitError
    if (record.termination === 'timeout' || record.timedOut) record.status = 'timed-out'
    else if (record.termination === 'cancel') record.status = 'cancelled'
    else if (exitCode === 0 && record.error === null) record.status = 'succeeded'
    else record.status = 'failed'
    this.#prune()
  }

  #prune(): void {
    const finished = [...this.#records.values()]
      .filter((record) => record.status !== 'running')
      .sort((left, right) => (right.endedAt ?? right.startedAt) - (left.endedAt ?? left.startedAt))
    for (const record of finished.slice(this.#maxHistory)) this.#records.delete(record.id)
  }
}

export async function runChatCommand(options: RunChatCommandOptions): Promise<ChatCommandResult> {
  const manager = new ChatCommandManager({ maxHistory: 1 })
  try {
    const started = manager.start({ ...options, conversationId: '' })
    const final = await manager.wait(started.id)
    if (final === null) throw new Error('聊天命令进程记录丢失')
    return {
      command: final.command,
      shell: final.shell,
      cwd: final.cwd,
      exitCode: final.exitCode,
      signal: final.signal,
      stdout: final.stdout,
      stderr: final.stderr,
      error: final.error,
      timedOut: final.timedOut,
      truncated: final.truncated,
      durationMs: final.durationMs,
    }
  } finally {
    await manager.close()
  }
}
