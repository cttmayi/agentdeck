import { spawnProcessTree, type ProcessHandle } from '@agentdeck/agent-core'
import { ulid } from '@agentdeck/protocol'
import { mkdir, open, rm, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DEFAULT_IDLE_TIMEOUT_MS } from './idle-watchdog.ts'

const DEFAULT_OUTPUT_CHARS = 64 * 1024
const DEFAULT_PREVIEW_CHARS = 8 * 1024
const DEFAULT_LOG_MAX_BYTES = 20 * 1024 * 1024
const COMMAND_LOG_NAME = 'output.log'
const ANSI_ESCAPE_SEQUENCE = new RegExp(
  '\\u001b(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)|[PX^_][^\\u001b]*(?:\\u001b\\\\)|[@-_])',
  'g',
)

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
  outputLines: number
  logAvailable: boolean
  logTruncated: boolean
  logLimitBytes: number | null
}

export interface ChatCommandProcessView extends ChatCommandProcessSummary {
  stdout: string
  stderr: string
  preview: string
  error: string | null
  timedOut: boolean
  truncated: boolean
  logError: string | null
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
  previewChars: number
  termination: 'cancel' | 'timeout' | null
  logDirectory: string | null
  logHandle: FileHandle | null
  logBytes: number
  logWriteChain: Promise<void>
}

export interface ChatCommandManagerOptions {
  maxHistory?: number
  logDir?: string
  maxLogBytes?: number
  previewChars?: number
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

function normalizeTerminalLine(line: string): string {
  const withoutAnsi = line.replace(ANSI_ESCAPE_SEQUENCE, '')
  if (!withoutAnsi.includes('\r')) return withoutAnsi
  const segments = withoutAnsi.split('\r')
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]
    if (segment !== undefined && segment !== '') return segment
  }
  return ''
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
    outputLines: record.outputLines,
    logAvailable: record.logAvailable,
    logTruncated: record.logTruncated,
    logLimitBytes: record.logLimitBytes,
  }
}

function viewOf(record: ManagedChatCommand): ChatCommandProcessView {
  return {
    ...summaryOf(record),
    stdout: record.stdout,
    stderr: record.stderr,
    preview: record.preview,
    error: record.error,
    timedOut: record.timedOut,
    truncated: record.truncated,
    logError: record.logError,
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
  readonly #logDir: string | null
  readonly #maxLogBytes: number
  readonly #previewChars: number
  readonly #logPreparation: Promise<void>

  constructor(options: ChatCommandManagerOptions = {}) {
    this.#maxHistory = Math.max(1, options.maxHistory ?? 40)
    this.#logDir = options.logDir === undefined || options.logDir.trim() === '' ? null : resolve(options.logDir)
    this.#maxLogBytes = Math.max(1, options.maxLogBytes ?? DEFAULT_LOG_MAX_BYTES)
    this.#previewChars = Math.max(1, options.previewChars ?? DEFAULT_PREVIEW_CHARS)
    this.#logPreparation = this.#logDir === null
      ? Promise.resolve()
      : rm(this.#logDir, { recursive: true, force: true }).catch(() => undefined)
  }

  start(input: ChatCommandProcessInput): ChatCommandProcessView {
    const startedAt = Date.now()
    const shell = input.shell ?? 'shell'
    const id = ulid()
    const logDirectory = this.#logDir === null ? null : join(this.#logDir, id)
    const record: ManagedChatCommand = {
      id,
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
      outputLines: 0,
      stdout: '',
      stderr: '',
      preview: '',
      error: null,
      timedOut: false,
      truncated: false,
      logAvailable: logDirectory !== null,
      logTruncated: false,
      logLimitBytes: logDirectory === null ? null : this.#maxLogBytes,
      logError: null,
      handle: null,
      done: Promise.resolve(),
      timer: null,
      idleTimeoutMs: input.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
      maxOutputChars: Math.max(
        1,
        input.maxOutputChars ?? (logDirectory === null ? DEFAULT_OUTPUT_CHARS : DEFAULT_PREVIEW_CHARS),
      ),
      previewChars: this.#previewChars,
      termination: null,
      logDirectory,
      logHandle: null,
      logBytes: 0,
      logWriteChain: Promise.resolve(),
    }
    this.#records.set(record.id, record)
    this.#prune()
    if (logDirectory !== null) this.#queueLogOpen(record)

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
          this.#appendOutput(record, 'stdout', line)
        },
        onStderrLine: (line) => {
          this.#appendOutput(record, 'stderr', line)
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
    record.done = handle.exited.then(async ({ code, signal }) => {
      this.#finish(record, code, signal)
      await record.logWriteChain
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

  async withLogFile<T>(id: string, read: (path: string) => Promise<T>): Promise<T | null> {
    const record = this.#records.get(id)
    if (record === undefined || record.logDirectory === null) return null
    const directory = record.logDirectory
    const result = record.logWriteChain.then(async () => {
      if (this.#records.get(id) !== record || !record.logAvailable) return null
      return await read(join(directory, COMMAND_LOG_NAME))
    })
    record.logWriteChain = result.then(
      () => undefined,
      () => undefined,
    )
    return await result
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
    this.#queueLogClose(record)
    this.#prune()
  }

  #prune(): void {
    const running = [...this.#records.values()].filter((record) => record.status === 'running')
    const finished = [...this.#records.values()]
      .filter((record) => record.status !== 'running')
      .sort((left, right) => (right.endedAt ?? right.startedAt) - (left.endedAt ?? left.startedAt))
    const finishedSlots = Math.max(0, this.#maxHistory - running.length)
    for (const record of finished.slice(finishedSlots)) {
      this.#records.delete(record.id)
      const directory = record.logDirectory
      if (directory !== null) {
        void record.logWriteChain
          .then(() => rm(directory, { recursive: true, force: true }))
          .catch(() => undefined)
      }
    }
  }

  #appendOutput(record: ManagedChatCommand, channel: 'stdout' | 'stderr', line: string): void {
    const normalized = normalizeTerminalLine(line)
    const addition = `${normalized}\n`
    const merged = channel === 'stderr' ? `[stderr] ${normalized}\n` : addition
    record.outputLines += 1
    record.preview = appendTail(record.preview, merged, record.previewChars).text
    const next = appendTail(record[channel], addition, record.maxOutputChars)
    record[channel] = next.text
    record.truncated ||= next.truncated
    this.#queueLogWrite(record, merged)
  }

  #queueLogOpen(record: ManagedChatCommand): void {
    const directory = record.logDirectory
    if (directory === null) return
    record.logWriteChain = this.#logPreparation.then(async () => {
      try {
        await mkdir(directory, { recursive: true })
        record.logHandle ??= await open(join(directory, COMMAND_LOG_NAME), 'a')
      } catch (error) {
        record.logAvailable = false
        record.logError = error instanceof Error ? error.message : String(error)
      }
    })
  }

  #queueLogWrite(record: ManagedChatCommand, text: string): void {
    const directory = record.logDirectory
    if (directory === null || !record.logAvailable || record.logTruncated) return
    const encoded = Buffer.from(text, 'utf8')
    const remaining = this.#maxLogBytes - record.logBytes
    if (remaining <= 0) {
      record.logTruncated = true
      return
    }
    const write = encoded.length > remaining ? encoded.subarray(0, remaining) : encoded
    if (write.length < encoded.length) record.logTruncated = true
    record.logBytes += write.length
    record.logWriteChain = record.logWriteChain.then(async () => {
      if (!record.logAvailable) return
      try {
        record.logHandle ??= await open(join(directory, COMMAND_LOG_NAME), 'a')
        await record.logHandle.write(write)
      } catch (error) {
        record.logAvailable = false
        record.logError = error instanceof Error ? error.message : String(error)
      }
    })
  }

  #queueLogClose(record: ManagedChatCommand): void {
    record.logWriteChain = record.logWriteChain.then(async () => {
      const handle = record.logHandle
      record.logHandle = null
      if (handle === null) return
      try {
        await handle.close()
      } catch (error) {
        record.logAvailable = false
        record.logError = error instanceof Error ? error.message : String(error)
      }
    })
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
