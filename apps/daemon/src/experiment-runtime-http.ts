import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ExperimentAgentRunGateway, ExperimentRuntime } from './experiment-runtime.ts'
import { ExperimentRuntimeError } from './experiment-runtime.ts'
import { ExperimentInputError } from './experiment-runtime-model.ts'
import { ExperimentStoreError } from './experiment-runtime-store.ts'
import { readJsonBody, sendJson } from './http-io.ts'

const slash = String.fromCharCode(47)

function pathOf(...segments: string[]): string {
  return ['', ...segments].join(slash)
}

const experimentsPath = pathOf('api', 'experiments')
const runtimePath = pathOf('runtime')

function tokenOf(req: IncomingMessage): string | null {
  const value = req.headers.authorization
  if (typeof value !== 'string') return null
  const parts = value.trim().split(' ')
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || parts[1] === '') return null
  return parts[1]!
}

function segmentOf(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

export function isLoopbackOrigin(origin: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  return parsed.protocol === 'http:'
    && parsed.username === ''
    && parsed.password === ''
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
}

function errorResponse(error: unknown): { status: number; body: { code: string; error: string } } | null {
  if (error instanceof ExperimentRuntimeError) {
    return { status: error.status, body: { code: error.code, error: error.message } }
  }
  if (error instanceof ExperimentInputError) {
    return { status: 400, body: { code: error.code, error: error.message } }
  }
  if (error instanceof ExperimentStoreError) {
    return { status: error.status, body: { code: error.code, error: error.message } }
  }
  if (error instanceof SyntaxError) {
    return { status: 400, body: { code: 'invalid_json', error: '请求体不是合法的 JSON' } }
  }
  return null
}

export async function handleExperimentHttp(input: {
  req: IncomingMessage
  res: ServerResponse
  requestPath: string
  runtime: ExperimentRuntime | null
  agentRuns: ExperimentAgentRunGateway | null
}): Promise<boolean> {
  const { req, res, requestPath, runtime, agentRuns } = input
  const isExperiment = requestPath === experimentsPath || requestPath.startsWith(`${experimentsPath}${slash}`)
  const isRuntime = requestPath === runtimePath || requestPath.startsWith(`${runtimePath}${slash}`)
  if (!isExperiment && !isRuntime) return false

  res.setHeader('Cache-Control', 'no-store')
  try {
    if (runtime === null) {
      sendJson(res, 503, { code: 'experiments_unavailable', error: '实验运行设施尚未就绪' })
      return true
    }

    if (isExperiment && typeof req.headers.origin === 'string' && req.headers.origin !== ''
      && !isLoopbackOrigin(req.headers.origin)) {
      sendJson(res, 403, { code: 'origin_not_allowed', error: '实验管理接口只允许本机页面访问' })
      return true
    }

    if (isRuntime) {
      const segments = requestPath.slice(runtimePath.length + 1).split(slash).filter(Boolean)
      const token = tokenOf(req)
      if (segments.length === 1 && segments[0] === 'context') {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        sendJson(res, 200, runtime.runtimeContext(token))
        return true
      }
      if (segments.length === 1 && segments[0] === 'finish') {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        const finished = await runtime.finishExperiment(token, await readJsonBody(req))
        sendJson(res, 200, finished)
        await runtime.releaseFinishedProcess(finished.experimentId, finished.executionId)
        return true
      }
      if (segments[0] === 'records') {
        if (segments.length === 1) {
          if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
          sendJson(res, 201, await runtime.createRecord(token, await readJsonBody(req)))
          return true
        }
        const recordId = segmentOf(segments[1] ?? '')
        if (recordId === null) throw new ExperimentInputError('invalid_record_id', '记录 ID 编码不合法')
        if (segments.length === 2) {
          if (req.method !== 'PATCH') return methodNotAllowed(res, 'PATCH')
          sendJson(res, 200, await runtime.updateRecord(token, recordId, await readJsonBody(req)))
          return true
        }
        if (segments.length === 3 && segments[2] === 'finish') {
          if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
          sendJson(res, 200, await runtime.finishRecord(token, recordId, await readJsonBody(req)))
          return true
        }
      }
      if (segments[0] === 'agent-runs') {
        if (segments.length === 1) {
          if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
          sendJson(res, 202, await runtime.createAgentRun(token, await readJsonBody(req), agentRuns))
          return true
        }
        const runId = segmentOf(segments[1] ?? '')
        if (runId === null) throw new ExperimentInputError('invalid_run_id', '运行 ID 编码不合法')
        if (segments.length === 2) {
          if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
          sendJson(res, 200, await runtime.inspectAgentRun(token, runId, agentRuns))
          return true
        }
      }
      sendJson(res, 404, { code: 'runtime_route_not_found', error: '运行时接口不存在' })
      return true
    }

    if (requestPath === experimentsPath) {
      if (req.method === 'GET') {
        sendJson(res, 200, { experiments: runtime.store.list() })
        return true
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req)
        const title = body !== null && typeof body === 'object' && !Array.isArray(body)
          ? (body as Record<string, unknown>)['title']
          : undefined
        sendJson(res, 201, await runtime.createExperiment(title))
        return true
      }
      return methodNotAllowed(res, 'GET, POST')
    }

    const segments = requestPath.slice(experimentsPath.length + 1).split(slash).filter(Boolean)
    const id = segmentOf(segments[0] ?? '')
    if (id === null) throw new ExperimentInputError('invalid_experiment_id', '实验 ID 编码不合法')
    if (segments.length === 1) {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      const experiment = runtime.store.get(id)
      if (experiment === null) throw new ExperimentRuntimeError(404, 'experiment_not_found', '实验不存在')
      sendJson(res, 200, experiment)
      return true
    }
    if (segments.length === 2 && segments[1] === 'flow') {
      if (req.method !== 'PUT') return methodNotAllowed(res, 'PUT')
      sendJson(res, 200, await runtime.setFlow(id, await readJsonBody(req)))
      return true
    }
    if (segments.length === 2 && segments[1] === 'start') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      sendJson(res, 202, await runtime.start(id))
      return true
    }
    if (segments.length === 2 && segments[1] === 'stop') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      sendJson(res, 200, await runtime.stop(id))
      return true
    }
    if (segments.length === 4 && segments[1] === 'executions' && segments[3] === 'log') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      const executionId = segmentOf(segments[2] ?? '')
      if (executionId === null) throw new ExperimentInputError('invalid_execution_id', '执行 ID 编码不合法')
      const content = await runtime.readLog(id, executionId)
      if (content === null) sendJson(res, 404, { code: 'log_not_found', error: '执行日志不存在' })
      else sendJson(res, 200, { executionId, content })
      return true
    }
    sendJson(res, 404, { code: 'experiment_route_not_found', error: '实验接口不存在' })
    return true
  } catch (error) {
    const response = errorResponse(error)
    if (response === null) throw error
    sendJson(res, response.status, response.body)
    return true
  }
}

function methodNotAllowed(res: ServerResponse, allowed: string): true {
  res.setHeader('Allow', allowed)
  sendJson(res, 405, { code: 'method_not_allowed', error: `这个接口只接受 ${allowed}` })
  return true
}
