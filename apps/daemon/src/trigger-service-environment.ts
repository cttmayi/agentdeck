import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnProcessTree, type ProcessHandle } from '@agentdeck/agent-core'
import { ensureDir } from '@agentdeck/store-file'
import type {
  TriggerServiceEnvironment,
  TriggerServiceManifest,
  TriggerServiceRuntimeKind,
} from './trigger-service-model.ts'
import type { TriggerService } from './trigger-service-model.ts'

const MAX_LOG_CHARS = 12_000
const DEFAULT_INSTALL_TIMEOUT_MS = 300_000
const PYTHON_PROBE_TIMEOUT_MS = 5_000

export const TRIGGER_SERVICE_NODE_MODULES = 'node_modules'
export const TRIGGER_SERVICE_PYTHON_ENV = '.venv'

export interface TriggerDependencyCommandResult {
  code: number | null
  signal: NodeJS.Signals | null
  output: string
  error: string | null
}

export interface TriggerDependencyCommandOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
}

export type TriggerDependencyCommandRunner = (
  command: string,
  args: string[],
  options: TriggerDependencyCommandOptions,
) => Promise<TriggerDependencyCommandResult>

export interface TriggerDependencyManagerOptions {
  npmPath?: string
  pythonPath?: string
  platform?: NodeJS.Platform
  timeoutMs?: number
  run?: TriggerDependencyCommandRunner
}

interface TriggerServiceEnvironmentStore {
  get(id: string): TriggerService | null
  packageDir(id: string): string
  updateEnvironment(id: string, environment: TriggerServiceEnvironment): Promise<TriggerService>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function appendTail(current: string, chunk: string): string {
  return `${current}${chunk}`.slice(-MAX_LOG_CHARS)
}

function noDependencyEnvironment(): TriggerServiceEnvironment {
  return {
    dependencyState: 'none',
    dependencyFile: null,
    installedAt: null,
    lastError: null,
    logTail: '',
  }
}

function hasNodeDependencies(raw: unknown): boolean {
  if (!isRecord(raw)) throw new Error('package.json 必须是 JSON 对象')
  return ['dependencies', 'optionalDependencies', 'peerDependencies'].some((field) => {
    const value = raw[field]
    return isRecord(value) && Object.keys(value).length > 0
  })
}

function hasPythonRequirements(value: string): boolean {
  return value.split(/\r?\n/).some((line) => {
    const trimmed = line.trim()
    return trimmed !== '' && !trimmed.startsWith('#')
  })
}

export async function detectTriggerServiceEnvironment(
  packageDir: string,
  runtime: TriggerServiceRuntimeKind,
): Promise<TriggerServiceEnvironment> {
  if (runtime === 'node') {
    const file = join(packageDir, 'package.json')
    const raw = await readFile(file, 'utf8').catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    if (raw === null) return noDependencyEnvironment()
    if (!hasNodeDependencies(JSON.parse(raw) as unknown)) return noDependencyEnvironment()
    return {
      dependencyState: 'required',
      dependencyFile: 'package.json',
      installedAt: null,
      lastError: null,
      logTail: '',
    }
  }

  const raw = await readFile(join(packageDir, 'requirements.txt'), 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (raw === null || !hasPythonRequirements(raw)) return noDependencyEnvironment()
  return {
    dependencyState: 'required',
    dependencyFile: 'requirements.txt',
    installedAt: null,
    lastError: null,
    logTail: '',
  }
}

export function triggerServiceEnvironmentPath(
  packageDir: string,
  runtime: TriggerServiceRuntimeKind,
): string {
  return join(
    packageDir,
    runtime === 'node' ? TRIGGER_SERVICE_NODE_MODULES : TRIGGER_SERVICE_PYTHON_ENV,
  )
}

export function triggerServicePythonExecutable(
  packageDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32'
    ? join(packageDir, TRIGGER_SERVICE_PYTHON_ENV, 'Scripts', 'python.exe')
    : join(packageDir, TRIGGER_SERVICE_PYTHON_ENV, 'bin', 'python')
}

export async function triggerServiceEnvironmentPresent(
  packageDir: string,
  manifest: TriggerServiceManifest,
  environment: TriggerServiceEnvironment,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (environment.dependencyState === 'none') return true
  if (environment.dependencyState !== 'ready') return false
  const target = manifest.runtime === 'python'
    ? triggerServicePythonExecutable(packageDir, platform)
    : triggerServiceEnvironmentPath(packageDir, manifest.runtime)
  const info = await stat(target).catch(() => null)
  return info !== null && (manifest.runtime === 'node' ? info.isDirectory() : info.isFile())
}

export function isolatedTriggerServiceEnvironment(
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  delete env.NODE_PATH
  delete env.NODE_OPTIONS
  delete env.PYTHONPATH
  delete env.PYTHONHOME
  delete env.PYTHONUSERBASE
  delete env.PIP_TARGET
  delete env.PIP_PREFIX
  delete env.PIP_USER
  delete env.VIRTUAL_ENV
  delete env.NPM_CONFIG_PREFIX
  delete env.npm_config_prefix
  env.PYTHONNOUSERSITE = '1'
  return env
}

export async function runTriggerDependencyCommand(
  command: string,
  args: string[],
  options: TriggerDependencyCommandOptions,
): Promise<TriggerDependencyCommandResult> {
  let output = ''
  let error: string | null = null
  const append = (line: string): void => {
    output = appendTail(output, `${line}\n`)
  }
  let child: ProcessHandle
  try {
    child = spawnProcessTree({
      command,
      args,
      cwd: options.cwd,
      env: options.env,
      onStdoutLine: append,
      onStderrLine: append,
    })
  } catch (caught) {
    return { code: null, signal: null, output, error: messageOf(caught) }
  }
  child.endStdin()
  child.process.once('error', (caught: Error) => {
    error = caught.message
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void child.terminate(5_000)
  }, options.timeoutMs)
  timer.unref()
  const exited = await child.exited
  clearTimeout(timer)
  if (timedOut) {
    error = `命令执行超过 ${Math.ceil(options.timeoutMs / 1000)} 秒，已停止`
  }
  return { ...exited, output, error }
}

function commandFailure(
  label: string,
  result: TriggerDependencyCommandResult,
): string {
  if (result.error !== null) return `${label}：${result.error}`
  const tail = result.output.trim().split(/\r?\n/).filter(Boolean).slice(-4).join('；')
  const exit = result.code === null ? '未知退出码' : `退出码 ${result.code}`
  return `${label}（${exit}）${tail === '' ? '' : `：${tail}`}`
}

export class TriggerPythonInterpreter {
  private readonly explicitPath: string | undefined
  private readonly timeoutMs: number
  private readonly run: TriggerDependencyCommandRunner
  private cached: Promise<string> | null = null

  constructor(options: Pick<
    TriggerDependencyManagerOptions,
    'pythonPath' | 'timeoutMs' | 'run'
  > = {}) {
    this.explicitPath = options.pythonPath
    this.timeoutMs = options.timeoutMs ?? PYTHON_PROBE_TIMEOUT_MS
    this.run = options.run ?? runTriggerDependencyCommand
  }

  resolve(): Promise<string> {
    if (this.explicitPath !== undefined) return Promise.resolve(this.explicitPath)
    if (this.cached !== null) return this.cached
    this.cached = this.probe().catch((error: unknown) => {
      this.cached = null
      throw error
    })
    return this.cached
  }

  private async probe(): Promise<string> {
    const failures: string[] = []
    for (const command of ['python3', 'python']) {
      const result = await this.run(command, ['--version'], {
        cwd: process.cwd(),
        env: isolatedTriggerServiceEnvironment(),
        timeoutMs: this.timeoutMs,
      })
      const versionText = `${result.output}${result.error ?? ''}`.trim()
      const match = /Python\s+(\d+)\.(\d+)(?:\.\d+)?/i.exec(versionText)
      if (result.code === 0 && match !== null) {
        const major = Number(match[1])
        const minor = Number(match[2])
        if (major > 3 || (major === 3 && minor >= 11)) return command
        failures.push(`${command} 版本过旧（${match[0]}）`)
        continue
      }
      failures.push(`${command} 不可用`)
    }
    throw new Error(`找不到可用的 Python 3.11+（${failures.join('，')}）`)
  }
}

export class TriggerDependencyManager {
  private readonly store: TriggerServiceEnvironmentStore
  private readonly npmPath: string
  private readonly python: TriggerPythonInterpreter
  private readonly timeoutMs: number
  private readonly run: TriggerDependencyCommandRunner
  private readonly platform: NodeJS.Platform
  private readonly installing = new Map<string, Promise<TriggerService>>()

  constructor(store: TriggerServiceEnvironmentStore, options: TriggerDependencyManagerOptions = {}) {
    this.store = store
    this.npmPath = options.npmPath ?? 'npm'
    this.platform = options.platform ?? process.platform
    this.timeoutMs = options.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS
    this.run = options.run ?? runTriggerDependencyCommand
    this.python = new TriggerPythonInterpreter(options)
  }

  pythonInterpreter(): TriggerPythonInterpreter {
    return this.python
  }

  async install(serviceId: string, options: { force?: boolean } = {}): Promise<TriggerService> {
    const inFlight = this.installing.get(serviceId)
    if (inFlight !== undefined) return inFlight
    const task = this.installInternal(serviceId, options.force === true)
    this.installing.set(serviceId, task)
    try {
      return await task
    } finally {
      if (this.installing.get(serviceId) === task) this.installing.delete(serviceId)
    }
  }

  private async installInternal(serviceId: string, force: boolean): Promise<TriggerService> {
    const service = this.store.get(serviceId)
    if (service === null) throw new Error('触发服务不存在')
    if (service.environment.dependencyFile === null) return service
    if (!force && service.environment.dependencyState === 'ready') return service
    await this.store.updateEnvironment(serviceId, {
      ...service.environment,
      dependencyState: 'installing',
      lastError: null,
      logTail: '',
    })
    try {
      const packageDir = this.store.packageDir(serviceId)
      const logTail = service.manifest.runtime === 'node'
        ? await this.installNode(packageDir)
        : await this.installPython(packageDir)
      return await this.store.updateEnvironment(serviceId, {
        dependencyState: 'ready',
        dependencyFile: service.environment.dependencyFile,
        installedAt: Date.now(),
        lastError: null,
        logTail,
      })
    } catch (error) {
      const message = messageOf(error)
      await this.store.updateEnvironment(serviceId, {
        ...service.environment,
        dependencyState: 'failed',
        lastError: message,
        logTail: error instanceof TriggerDependencyInstallError ? error.logTail : service.environment.logTail,
      }).catch(() => undefined)
      throw error
    }
  }

  private async installNode(packageDir: string): Promise<string> {
    await rm(triggerServiceEnvironmentPath(packageDir, 'node'), { recursive: true, force: true })
    await ensureDir(join(packageDir, '.npm-cache'))
    const result = await this.run(this.npmPath, [
      'install',
      '--omit=dev',
      '--no-audit',
      '--no-fund',
      '--global=false',
    ], {
      cwd: packageDir,
      env: isolatedTriggerServiceEnvironment({
        npm_config_cache: join(packageDir, '.npm-cache'),
        npm_config_update_notifier: 'false',
      }),
      timeoutMs: this.timeoutMs,
    })
    if (result.code !== 0) {
      throw new TriggerDependencyInstallError(commandFailure('依赖安装失败', result), result.output)
    }
    return result.output
  }

  private async installPython(packageDir: string): Promise<string> {
    const python = await this.python.resolve().catch((error: unknown) => {
      throw new TriggerDependencyInstallError(messageOf(error), '')
    })
    const logs: string[] = []
    const env = isolatedTriggerServiceEnvironment({ PIP_CACHE_DIR: join(packageDir, '.pip-cache') })
    await rm(triggerServiceEnvironmentPath(packageDir, 'python'), { recursive: true, force: true })
    const venv = await this.run(python, [
      '-m',
      'venv',
      triggerServiceEnvironmentPath(packageDir, 'python'),
    ], {
      cwd: packageDir,
      env,
      timeoutMs: this.timeoutMs,
    })
    logs.push(venv.output)
    if (venv.code !== 0) {
      throw new TriggerDependencyInstallError(
        commandFailure('Python 环境创建失败', venv),
        logs.join(''),
      )
    }
    const pip = await this.run(
      triggerServicePythonExecutable(packageDir, this.platform),
      ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-r', 'requirements.txt'],
      {
        cwd: packageDir,
        env,
        timeoutMs: this.timeoutMs,
      },
    )
    logs.push(pip.output)
    if (pip.code !== 0) {
      throw new TriggerDependencyInstallError(
        commandFailure('Python 依赖安装失败', pip),
        logs.join(''),
      )
    }
    return logs.join('').slice(-MAX_LOG_CHARS)
  }
}

export class TriggerDependencyInstallError extends Error {
  readonly logTail: string

  constructor(message: string, logTail: string) {
    super(message)
    this.name = 'TriggerDependencyInstallError'
    this.logTail = logTail.slice(-MAX_LOG_CHARS)
  }
}
