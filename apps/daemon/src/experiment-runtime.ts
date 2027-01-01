import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnProcessTree, type ProcessHandle } from '@agentdeck/agent-core'
import { ulid } from '@agentdeck/protocol'
import { ensureDir } from '@agentdeck/store-file'
import { resolvePathInput } from './path-input.ts'
import {
  ExperimentInputError,
  parseExperimentAgentRun,
  parseExperimentFinish,
  parseExperimentFlow,
  parseExperimentRecordCreate,
  parseExperimentRecordFinish,
  parseExperimentRecordPatch,
  type ExperimentRecord,
  type ExperimentRuntimeContext,
} from './experiment-runtime-model.ts'
import {
  ExperimentStore,
  ExperimentStoreError,
  type ExperimentAuthorization,
} from './experiment-runtime-store.ts'
import { initializeExperimentWorkspace } from './experiment-workspace.ts'

export interface ExperimentAgentRunHandle {
  runId: string
}

export interface ExperimentAgentRunStatus {
  state: 'queued' | 'running' | 'completed' | 'failed'
  output?: string
  error?: string
}

export interface ExperimentAgentRunGateway {
  start(input: {
    experimentId: string
    executionId: string
    agentId: string
    task: string
    workDir: string
  }): Promise<ExperimentAgentRunHandle>
  inspect(runId: string): Promise<ExperimentAgentRunStatus>
}

export class ExperimentRuntimeError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 503
  readonly code: string

  constructor(status: 400 | 401 | 403 | 404 | 409 | 422 | 503, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
    this.name = 'ExperimentRuntimeError'
  }
}

interface ActiveProcess {
  experimentId: string
  executionId: string
  child: ProcessHandle
  logStream: WriteStream
  stopping: boolean
  spawnError: string | null
  termination: Promise<void> | null
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function trimTrailingSlashes(input: string): string {
  const slash = String.fromCharCode(47)
  let value = input
  while (value.endsWith(slash)) value = value.slice(0, -1)
  return value
}

export class ExperimentRuntime {
  readonly store: ExperimentStore
  private readonly options: {
    workRoot: string
    controlUrl: string
    platform?: NodeJS.Platform
  }
  private readonly processes = new Map<string, ActiveProcess>()
  private closing = false

  constructor(
    store: ExperimentStore,
    options: {
      workRoot: string
      controlUrl: string
      platform?: NodeJS.Platform
    },
  ) {
    this.store = store
    this.options = options
  }

  async reconcileInterrupted(): Promise<void> {
    for (const experiment of this.store.list()) {
      const active = experiment.executions.find((execution) => execution.status === 'running')
      if (active === undefined || this.processes.has(active.id)) continue
      await this.store.terminateExecution({
        id: experiment.id,
        executionId: active.id,
        status: 'interrupted',
        failure: 'daemon_restarted',
        now: Date.now(),
      })
    }
  }

  async createExperiment(rawTitle: unknown): Promise<NonNullable<ReturnType<ExperimentStore['get']>>> {
    if (typeof rawTitle !== 'string' || rawTitle.trim() === '' || rawTitle.trim().length > 500) {
      throw new ExperimentInputError('invalid_title', 'title 必须是 1 到 500 个字符的字符串')
    }
    const root = join(this.options.workRoot, 'experiments')
    await ensureDir(root)
    const workDir = await mkdirCandidate(root)
    const title = rawTitle.trim()
    await initializeExperimentWorkspace(workDir, title)
    return this.store.createExperiment({ title, workDir, now: Date.now() })
  }

  async setFlow(id: string, rawFlow: unknown): Promise<ReturnType<ExperimentStore['get']>> {
    const flow = parseExperimentFlow(rawFlow)
    const updated = await this.store.setFlow(id, flow, Date.now())
    if (updated === null) throw new ExperimentRuntimeError(404, 'experiment_not_found', '实验不存在')
    return updated
  }

  async start(id: string): Promise<{
    experimentId: string
    executionId: string
    flowVersion: number
    resume: boolean
    startedAt: number
  }> {
    const experiment = this.store.get(id)
    if (experiment === null) throw new ExperimentRuntimeError(404, 'experiment_not_found', '实验不存在')
    const flow = experiment.flowVersions.at(-1)
    if (flow === undefined) throw new ExperimentRuntimeError(409, 'flow_missing', '请先为实验配置流程')
    if (this.store.activeExecutionFor(id) !== null) {
      throw new ExperimentRuntimeError(409, 'experiment_running', '实验已经在运行')
    }
    const staleProcesses = [...this.processes.values()].filter((active) => active.experimentId === id)
    await Promise.all(staleProcesses.map((active) => this.terminateProcess(active)))
    const executionId = ulid()
    const token = randomBytes(32).toString('hex')
    const execution = await this.store.beginExecution({
      id,
      executionId,
      tokenHash: hashToken(token),
      now: Date.now(),
    })
    const executionDir = join(this.store.root, id, 'executions')
    await ensureDir(executionDir)
    const configPath = join(executionDir, `config-v${execution.flowVersion}.json`)
    await writeFile(configPath, `${JSON.stringify(flow.config ?? {}, null, 2)}\n`, 'utf8')
    await mkdir(experiment.workDir, { recursive: true })
    const current = this.store.get(id)?.executions.find((item) => item.id === execution.id)
    if (current?.status !== 'running' || this.closing) {
      if (this.closing && current?.status === 'running') {
        await this.store.terminateExecution({
          id,
          executionId: execution.id,
          status: 'interrupted',
          failure: 'daemon_stopped',
          now: Date.now(),
        })
      }
      throw new ExperimentRuntimeError(409, 'execution_not_running', '这次执行在启动前已经结束')
    }
    const logPath = join(executionDir, `${executionId}.log`)
    const logStream = createWriteStream(logPath, { flags: 'a' })
    const appendLog = (line: string): void => {
      if (!logStream.writableEnded) logStream.write(`${line}\n`)
    }
    let child: ProcessHandle
    try {
      child = spawnProcessTree({
        command: flow.command[0]!,
        args: flow.command.slice(1),
        cwd: experiment.workDir,
        env: {
          ...process.env,
          AGENTDECK_CONTROL_URL: trimTrailingSlashes(this.options.controlUrl),
          AGENTDECK_RUNTIME_TOKEN: token,
          AGENTDECK_EXPERIMENT_ID: id,
          AGENTDECK_EXECUTION_ID: execution.id,
          AGENTDECK_FLOW_VERSION: String(execution.flowVersion),
          AGENTDECK_RESUME: execution.resume ? '1' : '0',
          AGENTDECK_CONFIG: configPath,
        },
        onStdoutLine: appendLog,
        onStderrLine: appendLog,
      })
    } catch (error) {
      logStream.end()
      await this.store.terminateExecution({
        id,
        executionId: execution.id,
        status: 'failed',
        failure: errorMessage(error),
        exitCode: null,
        now: Date.now(),
      })
      throw new ExperimentRuntimeError(503, 'start_failed', `实验程序启动失败：${errorMessage(error)}`)
    }
    child.endStdin()
    const active: ActiveProcess = {
      experimentId: id,
      executionId: execution.id,
      child,
      logStream,
      stopping: false,
      spawnError: null,
      termination: null,
    }
    this.processes.set(execution.id, active)
    child.process.once('error', (error: Error) => {
      active.spawnError = error.message
    })
    void child.exited.then(async ({ code }) => {
      if (this.processes.get(execution.id) === active) this.processes.delete(execution.id)
      logStream.end()
      if (active.stopping || this.closing) return
      const failure = active.spawnError
        ?? (code === 0 ? 'exited_without_finish' : `exited_with_code_${String(code)}`)
      await this.store.terminateExecution({
        id,
        executionId: execution.id,
        status: 'failed',
        failure,
        exitCode: code,
        now: Date.now(),
      })
    })
    return {
      experimentId: id,
      executionId: execution.id,
      flowVersion: execution.flowVersion,
      resume: execution.resume,
      startedAt: execution.startedAt,
    }
  }

  async stop(id: string): Promise<ReturnType<ExperimentStore['get']>> {
    const experiment = this.store.get(id)
    if (experiment === null) throw new ExperimentRuntimeError(404, 'experiment_not_found', '实验不存在')
    const activeExecution = this.store.activeExecutionFor(id)
    if (activeExecution !== null) {
      await this.store.terminateExecution({
        id,
        executionId: activeExecution.id,
        status: 'interrupted',
        failure: 'stopped_by_user',
        now: Date.now(),
      })
    }
    const active = activeExecution === null ? undefined : this.processes.get(activeExecution.id)
    if (active !== undefined) {
      await this.terminateProcess(active)
    }
    return this.store.get(id)
  }

  async shutdown(): Promise<void> {
    this.closing = true
    const entries = [...this.processes.entries()]
    await Promise.all(entries.map(async ([id, active]) => {
      const execution = this.store.activeExecutionFor(id)
      if (execution !== null && execution.id === active.executionId) {
        await this.store.terminateExecution({
          id,
          executionId: execution.id,
          status: 'interrupted',
          failure: 'daemon_stopped',
          now: Date.now(),
        })
      }
      await this.terminateProcess(active)
      active.logStream.end()
    }))
    this.processes.clear()
  }

  async releaseFinishedProcess(experimentId: string, executionId: string): Promise<void> {
    const active = this.processes.get(executionId)
    if (active === undefined || active.experimentId !== experimentId) return
    await new Promise<void>((resolve) => setImmediate(resolve))
    await this.terminateProcess(active)
  }

  private terminateProcess(active: ActiveProcess): Promise<void> {
    active.stopping = true
    active.termination ??= active.child.terminate().catch(() => undefined)
    return active.termination
  }

  private authorize(token: string | null): ExperimentAuthorization {
    if (token === null || token === '') {
      throw new ExperimentRuntimeError(401, 'unauthorized', '缺少实验运行时令牌')
    }
    const result = this.store.authorizeToken(hashToken(token))
    if (result.kind === 'invalid') {
      throw new ExperimentRuntimeError(401, 'unauthorized', '实验运行时令牌无效')
    }
    if (result.kind === 'stale') {
      throw new ExperimentRuntimeError(409, 'stale_execution', '这次实验执行已经结束')
    }
    return result.authorization
  }

  runtimeContext(token: string | null): ExperimentRuntimeContext {
    return this.store.runtimeContext(this.authorize(token))
  }

  async createRecord(token: string | null, raw: unknown): Promise<{
    record: ExperimentRecord
    created: boolean
  }> {
    const authorization = this.authorize(token)
    const input = parseExperimentRecordCreate(raw)
    try {
      return await this.store.createRecord({ authorization, ...input, now: Date.now() })
    } catch (error) {
      throw this.mapStoreError(error)
    }
  }

  async updateRecord(
    token: string | null,
    recordId: string,
    raw: unknown,
  ): Promise<ExperimentRecord> {
    const authorization = this.authorize(token)
    const input = parseExperimentRecordPatch(raw)
    try {
      return await this.store.updateRecord({
        authorization,
        recordId,
        ...input,
        now: Date.now(),
      })
    } catch (error) {
      throw this.mapStoreError(error)
    }
  }

  async finishRecord(
    token: string | null,
    recordId: string,
    raw: unknown,
  ): Promise<ExperimentRecord> {
    const authorization = this.authorize(token)
    const context = this.store.runtimeContext(authorization)
    const input = parseExperimentRecordFinish(raw, context.experiment.workDir)
    try {
      return await this.store.finishRecord({
        authorization,
        recordId,
        ...input,
        now: Date.now(),
      })
    } catch (error) {
      throw this.mapStoreError(error)
    }
  }

  async finishExperiment(token: string | null, raw: unknown): Promise<{
    experimentId: string
    executionId: string
    interruptedRecords: ExperimentRecord[]
  }> {
    const authorization = this.authorize(token)
    const input = parseExperimentFinish(raw)
    try {
      const interruptedRecords = await this.store.finishExperiment({
        authorization,
        ...input,
        now: Date.now(),
      })
      return {
        experimentId: authorization.experimentId,
        executionId: authorization.executionId,
        interruptedRecords,
      }
    } catch (error) {
      throw this.mapStoreError(error)
    }
  }

  async createAgentRun(
    token: string | null,
    raw: unknown,
    gateway: ExperimentAgentRunGateway | null,
  ): Promise<{ runId: string; state: ExperimentAgentRunStatus['state'] }> {
    const authorization = this.authorize(token)
    const context = this.store.runtimeContext(authorization)
    const input = parseExperimentAgentRun(raw, context.experiment.workDir)
    if (gateway === null) {
      throw new ExperimentRuntimeError(503, 'agent_runs_unavailable', '智能体运行设施尚未就绪')
    }
    const workDir =
      input.cwd === ''
        ? context.experiment.workDir
        : resolvePathInput(input.cwd, {
            base: context.experiment.workDir,
            ...(this.options.platform === undefined ? {} : { platform: this.options.platform }),
          })
    await mkdir(workDir, { recursive: true })
    let started: ExperimentAgentRunHandle
    try {
      started = await gateway.start({
        experimentId: authorization.experimentId,
        executionId: authorization.executionId,
        agentId: input.agentId,
        task: input.task,
        workDir,
      })
    } catch (error) {
      throw new ExperimentRuntimeError(422, 'agent_run_failed', errorMessage(error))
    }
    try {
      await this.store.addAgentRun({
        authorization,
        runId: started.runId,
        agentId: input.agentId,
        task: input.task,
        cwd: input.cwd,
        now: Date.now(),
      })
    } catch (error) {
      throw this.mapStoreError(error)
    }
    return { runId: started.runId, state: 'queued' }
  }

  async inspectAgentRun(
    token: string | null,
    runId: string,
    gateway: ExperimentAgentRunGateway | null,
  ): Promise<ExperimentAgentRunStatus> {
    const authorization = this.authorize(token)
    if (this.store.agentRun(authorization, runId) === null) {
      throw new ExperimentRuntimeError(404, 'agent_run_not_found', '智能体运行不存在')
    }
    if (gateway === null) {
      throw new ExperimentRuntimeError(503, 'agent_runs_unavailable', '智能体运行设施尚未就绪')
    }
    return gateway.inspect(runId)
  }

  async readLog(id: string, executionId: string): Promise<string | null> {
    const experiment = this.store.get(id)
    if (experiment === null || !experiment.executions.some((execution) => execution.id === executionId)) {
      return null
    }
    const path = join(this.store.root, id, 'executions', `${executionId}.log`)
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  private mapStoreError(error: unknown): unknown {
    if (error instanceof ExperimentStoreError) {
      return new ExperimentRuntimeError(error.status, error.code, error.message)
    }
    return error
  }
}

async function mkdirCandidate(root: string): Promise<string> {
  for (;;) {
    const candidate = join(root, `experiment-${Date.now()}-${randomBytes(4).toString('hex')}`)
    try {
      await mkdir(candidate)
      return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}
