import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ulid } from '@agentdeck/protocol'
import { atomicWrite, ensureDir, readJsonOrNull } from '@agentdeck/store-file'
import {
  experimentFlowsEqual,
  type Experiment,
  type ExperimentAgentRun,
  type ExperimentExecution,
  type ExperimentExecutionStatus,
  type ExperimentFlow,
  type ExperimentOutcome,
  type ExperimentRecord,
  type ExperimentRuntimeContext,
  type ExperimentState,
} from './experiment-runtime-model.ts'

export class ExperimentStoreError extends Error {
  readonly status: 403 | 404 | 409
  readonly code: string

  constructor(status: 403 | 404 | 409, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
    this.name = 'ExperimentStoreError'
  }
}

export interface ExperimentAuthorization {
  experimentId: string
  executionId: string
}

function isState(value: unknown): value is ExperimentState {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const state = value as Partial<ExperimentState>
  return (
    state.schemaVersion === 1 &&
    typeof state.id === 'string' &&
    typeof state.title === 'string' &&
    typeof state.workDir === 'string' &&
    typeof state.status === 'string' &&
    Array.isArray(state.flowVersions) &&
    Array.isArray(state.executions) &&
    Array.isArray(state.records) &&
    Array.isArray(state.agentRuns)
  )
}

function withoutToken(execution: ExperimentExecution): Omit<ExperimentExecution, 'tokenHash'> {
  const { tokenHash: _tokenHash, ...view } = execution
  void _tokenHash
  return view
}

export class ExperimentStore {
  readonly root: string
  private readonly states = new Map<string, ExperimentState>()
  private readonly tokenIndex = new Map<string, ExperimentAuthorization>()
  private readonly queues = new Map<string, Promise<void>>()
  private loaded = false

  constructor(dataDir: string) {
    this.root = join(dataDir, 'experiments')
  }

  async init(): Promise<void> {
    if (this.loaded) return
    await ensureDir(this.root)
    const entries = await readdir(this.root, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const state = await readJsonOrNull<unknown>(this.path(entry.name)).catch(() => null)
      if (!isState(state) || state.id !== entry.name) continue
      this.states.set(state.id, state)
      for (const execution of state.executions) {
        this.tokenIndex.set(execution.tokenHash, {
          experimentId: state.id,
          executionId: execution.id,
        })
      }
    }
    this.loaded = true
  }

  private path(id: string): string {
    return join(this.root, id, 'experiment.json')
  }

  private serialize<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.queues.set(id, next.then(() => undefined, () => undefined))
    return next
  }

  private raw(id: string): ExperimentState {
    const state = this.states.get(id)
    if (state === undefined) {
      throw new ExperimentStoreError(404, 'experiment_not_found', '实验不存在')
    }
    return structuredClone(state)
  }

  private activeExecution(state: ExperimentState): ExperimentExecution {
    const execution = state.executions.find((item) => item.status === 'running')
    if (execution === undefined) {
      throw new ExperimentStoreError(409, 'experiment_not_running', '实验当前没有运行中的执行')
    }
    return execution
  }

  private currentExecution(state: ExperimentState, executionId: string): ExperimentExecution {
    const execution = state.executions.find((item) => item.id === executionId)
    if (execution === undefined) {
      throw new ExperimentStoreError(403, 'execution_mismatch', '这次执行不属于当前实验')
    }
    if (execution.status !== 'running') {
      throw new ExperimentStoreError(409, 'execution_not_running', '这次执行已经结束')
    }
    return execution
  }

  private async save(state: ExperimentState): Promise<void> {
    await ensureDir(join(this.root, state.id))
    await atomicWrite(this.path(state.id), `${JSON.stringify(state, null, 2)}\n`)
    this.states.set(state.id, state)
  }

  private mutate<T>(id: string, work: (state: ExperimentState) => T, now: number): Promise<T> {
    return this.serialize(id, async () => {
      const state = this.raw(id)
      const result = work(state)
      state.updatedAt = now
      await this.save(state)
      return structuredClone(result)
    })
  }

  async createExperiment(input: {
    title: string
    workDir: string
    now: number
  }): Promise<ReturnType<ExperimentStore['view']>> {
    let id = ulid()
    while (this.states.has(id)) id = ulid()
    const state: ExperimentState = {
      schemaVersion: 1,
      id,
      title: input.title,
      workDir: input.workDir,
      status: 'draft',
      createdAt: input.now,
      updatedAt: input.now,
      flowVersions: [],
      executions: [],
      records: [],
      agentRuns: [],
    }
    await this.save(state)
    return this.view(state)
  }

  discardDraft(id: string): Promise<void> {
    return this.serialize(id, async () => {
      const state = this.states.get(id)
      if (state === undefined) return
      if (state.executions.length > 0 || state.flowVersions.length > 0) {
        throw new ExperimentStoreError(409, 'experiment_not_draft', '只能撤回尚未保存流程的实验')
      }
      await rm(join(this.root, id), { recursive: true, force: true })
      this.states.delete(id)
    })
  }

  get(id: string): ReturnType<ExperimentStore['view']> | null {
    const state = this.states.get(id)
    return state === undefined ? null : this.view(state)
  }

  list(): Array<ReturnType<ExperimentStore['view']>> {
    return [...this.states.values()]
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((state) => this.view(state))
  }

  view(state: ExperimentState): Omit<ExperimentState, 'executions'> & {
    executions: Array<Omit<ExperimentExecution, 'tokenHash'>>
  } {
    return {
      ...structuredClone(state),
      executions: state.executions.map((execution) => structuredClone(withoutToken(execution))),
    }
  }

  async setFlow(id: string, flow: ExperimentFlow, now: number): Promise<ReturnType<ExperimentStore['view']>> {
    return this.mutate(
      id,
      (state) => {
        if (state.executions.some((execution) => execution.status === 'running')) {
          throw new ExperimentStoreError(409, 'experiment_running', '请先停止实验，再修改流程')
        }
        const previous = state.flowVersions.at(-1)
        if (previous !== undefined && experimentFlowsEqual(previous, flow)) return state
        state.flowVersions.push({
          ...structuredClone(flow),
          version: (previous?.version ?? 0) + 1,
          createdAt: now,
        })
        state.status = 'draft'
        delete state.outcome
        delete state.summary
        return state
      },
      now,
    ).then((state) => this.view(state))
  }

  async beginExecution(input: {
    id: string
    executionId: string
    tokenHash: string
    now: number
  }): Promise<ExperimentExecution> {
    const execution = await this.mutate(
      input.id,
      (state) => {
        if (state.executions.some((item) => item.status === 'running')) {
          throw new ExperimentStoreError(409, 'experiment_running', '实验已经在运行')
        }
        const flow = state.flowVersions.at(-1)
        if (flow === undefined) {
          throw new ExperimentStoreError(409, 'flow_missing', '请先为实验配置流程')
        }
        const next: ExperimentExecution = {
          id: input.executionId,
          flowVersion: flow.version,
          status: 'running',
          resume: state.executions.length > 0,
          startedAt: input.now,
          finishedAt: null,
          tokenHash: input.tokenHash,
        }
        state.executions.push(next)
        state.status = 'running'
        delete state.outcome
        delete state.summary
        return next
      },
      input.now,
    )
    this.tokenIndex.set(execution.tokenHash, {
      experimentId: input.id,
      executionId: execution.id,
    })
    return execution
  }

  authorizeToken(tokenHash: string): {
    kind: 'active'
    authorization: ExperimentAuthorization
  } | {
    kind: 'stale'
  } | {
    kind: 'invalid'
  } {
    const authorization = this.tokenIndex.get(tokenHash)
    if (authorization === undefined) return { kind: 'invalid' }
    const state = this.states.get(authorization.experimentId)
    const execution = state?.executions.find((item) => item.id === authorization.executionId)
    if (execution?.status !== 'running') return { kind: 'stale' }
    return { kind: 'active', authorization }
  }

  runtimeContext(authorization: ExperimentAuthorization): ExperimentRuntimeContext {
    const state = this.raw(authorization.experimentId)
    const execution = this.currentExecution(state, authorization.executionId)
    const flow = state.flowVersions.find((item) => item.version === execution.flowVersion)
    if (flow === undefined) {
      throw new ExperimentStoreError(409, 'flow_missing', '这次执行的流程版本不存在')
    }
    return {
      experiment: {
        id: state.id,
        title: state.title,
        workDir: state.workDir,
        status: state.status,
        ...(state.outcome === undefined ? {} : { outcome: state.outcome }),
        ...(state.summary === undefined ? {} : { summary: state.summary }),
      },
      execution: {
        id: execution.id,
        flowVersion: execution.flowVersion,
        resume: execution.resume,
        startedAt: execution.startedAt,
      },
      flow: structuredClone(flow),
      records: structuredClone(state.records),
    }
  }

  flowVersion(id: string, version: number): ExperimentFlow | null {
    const flow = this.states.get(id)?.flowVersions.find((item) => item.version === version)
    return flow === undefined ? null : structuredClone(flow)
  }

  activeExecutionFor(id: string): ExperimentExecution | null {
    const state = this.states.get(id)
    if (state === undefined) return null
    const execution = state.executions.find((item) => item.status === 'running')
    return execution === undefined ? null : structuredClone(execution)
  }

  async createRecord(input: {
    authorization: ExperimentAuthorization
    key?: string
    kind: string
    title: string
    summary: string
    now: number
  }): Promise<{ record: ExperimentRecord; created: boolean }> {
    return this.mutate(
      input.authorization.experimentId,
      (state) => {
        const execution = this.currentExecution(state, input.authorization.executionId)
        if (input.key !== undefined) {
          const previous = state.records.find((record) => record.key === input.key)
          if (previous !== undefined) return { record: previous, created: false }
        }
        if (state.records.some((record) => record.executionId === execution.id && record.status === 'active')) {
          throw new ExperimentStoreError(409, 'active_record', '当前执行已经有一条未结束的记录')
        }
        const record: ExperimentRecord = {
          id: ulid(),
          ...(input.key === undefined ? {} : { key: input.key }),
          sequence: Math.max(0, ...state.records.map((item) => item.sequence)) + 1,
          kind: input.kind,
          title: input.title,
          summary: input.summary,
          outputs: [],
          flowVersion: execution.flowVersion,
          executionId: execution.id,
          status: 'active',
          startedAt: input.now,
          finishedAt: null,
        }
        state.records.push(record)
        return { record, created: true }
      },
      input.now,
    )
  }

  async updateRecord(input: {
    authorization: ExperimentAuthorization
    recordId: string
    summary: string
    now: number
  }): Promise<ExperimentRecord> {
    return this.mutate(
      input.authorization.experimentId,
      (state) => {
        this.currentExecution(state, input.authorization.executionId)
        const record = state.records.find((item) => item.id === input.recordId)
        if (record === undefined) {
          throw new ExperimentStoreError(404, 'record_not_found', '实验记录不存在')
        }
        if (record.executionId !== input.authorization.executionId) {
          throw new ExperimentStoreError(409, 'record_from_other_execution', '这条记录属于之前的执行')
        }
        if (record.status !== 'active') {
          throw new ExperimentStoreError(409, 'record_finished', '这条记录已经结束')
        }
        record.summary = input.summary
        return record
      },
      input.now,
    )
  }

  async finishRecord(input: {
    authorization: ExperimentAuthorization
    recordId: string
    outcome?: ExperimentOutcome
    outputs: Array<{ path: string; label?: string }>
    now: number
  }): Promise<ExperimentRecord> {
    return this.mutate(
      input.authorization.experimentId,
      (state) => {
        this.currentExecution(state, input.authorization.executionId)
        const record = state.records.find((item) => item.id === input.recordId)
        if (record === undefined) {
          throw new ExperimentStoreError(404, 'record_not_found', '实验记录不存在')
        }
        if (record.executionId !== input.authorization.executionId) {
          throw new ExperimentStoreError(409, 'record_from_other_execution', '这条记录属于之前的执行')
        }
        if (record.status !== 'active') {
          throw new ExperimentStoreError(409, 'record_finished', '这条记录已经结束')
        }
        record.status = 'completed'
        record.finishedAt = input.now
        record.outputs = structuredClone(input.outputs)
        if (input.outcome !== undefined) record.outcome = structuredClone(input.outcome)
        return record
      },
      input.now,
    )
  }

  async finishExperiment(input: {
    authorization: ExperimentAuthorization
    outcome?: ExperimentOutcome
    summary?: string
    now: number
  }): Promise<ExperimentRecord[]> {
    return this.mutate(
      input.authorization.experimentId,
      (state) => {
        const execution = this.currentExecution(state, input.authorization.executionId)
        const interrupted: ExperimentRecord[] = []
        for (const record of state.records) {
          if (record.executionId === execution.id && record.status === 'active') {
            record.status = 'interrupted'
            record.finishedAt = input.now
            record.interruptionReason = 'experiment_finished'
            interrupted.push(record)
          }
        }
        execution.status = 'completed'
        execution.finishedAt = input.now
        state.status = 'completed'
        if (input.outcome !== undefined) state.outcome = structuredClone(input.outcome)
        else delete state.outcome
        if (input.summary !== undefined) state.summary = input.summary
        else delete state.summary
        return interrupted
      },
      input.now,
    )
  }

  async terminateExecution(input: {
    id: string
    executionId: string
    status: Exclude<ExperimentExecutionStatus, 'running' | 'completed'>
    failure?: string
    exitCode?: number | null
    now: number
  }): Promise<boolean> {
    return this.mutate(
      input.id,
      (state) => {
        const execution = state.executions.find((item) => item.id === input.executionId)
        if (execution === undefined || execution.status !== 'running') return false
        execution.status = input.status
        execution.finishedAt = input.now
        if (input.failure !== undefined) execution.failure = input.failure
        if (input.exitCode !== undefined) execution.exitCode = input.exitCode
        for (const record of state.records) {
          if (record.executionId === execution.id && record.status === 'active') {
            record.status = 'interrupted'
            record.finishedAt = input.now
            record.interruptionReason = input.status
          }
        }
        state.status = input.status
        return true
      },
      input.now,
    )
  }

  async addAgentRun(input: {
    authorization: ExperimentAuthorization
    runId: string
    agentId: string
    task: string
    cwd: string
    now: number
  }): Promise<ExperimentAgentRun> {
    return this.mutate(
      input.authorization.experimentId,
      (state) => {
        const execution = this.currentExecution(state, input.authorization.executionId)
        const link: ExperimentAgentRun = {
          runId: input.runId,
          sequence: state.agentRuns.length + 1,
          agentId: input.agentId,
          task: input.task,
          cwd: input.cwd,
          flowVersion: execution.flowVersion,
          executionId: execution.id,
          createdAt: input.now,
        }
        state.agentRuns.push(link)
        return link
      },
      input.now,
    )
  }

  agentRun(
    authorization: ExperimentAuthorization,
    runId: string,
  ): ExperimentAgentRun | null {
    const state = this.states.get(authorization.experimentId)
    if (state === undefined) return null
    const link = state.agentRuns.find(
      (item) => item.runId === runId && item.executionId === authorization.executionId,
    )
    return link === undefined ? null : structuredClone(link)
  }
}
