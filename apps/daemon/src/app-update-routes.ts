import type { IncomingMessage, ServerResponse } from 'node:http'
import { AppUpdateRequestError, type AppUpdateManager } from './app-update.ts'
import { readJsonBody, sendJson } from './http-io.ts'

export interface AppUpdateRouteContext {
  req: IncomingMessage
  res: ServerResponse
  path: string
  manager: AppUpdateManager | null
  onRestartError: (error: unknown) => void
}

export async function handleAppUpdateRoutes(context: AppUpdateRouteContext): Promise<boolean> {
  const { req, res, path, manager, onRestartError } = context
  if (!path.startsWith('/api/app-update')) return false

  if (manager === null) {
    sendJson(res, 404, { error: '这个 daemon 没有启用应用内升级。' })
    return true
  }

  const token = req.headers['x-agentdeck-update-token']
  const operationToken = Array.isArray(token) ? token[0] : token
  const sendUpdateError = (error: AppUpdateRequestError): void => {
    sendJson(res, error.status, {
      ...manager.getState(),
      error: { code: error.code, message: error.message },
    })
  }
  const restartAfterResponse = (): void => {
    let requested = false
    const request = (): void => {
      if (requested) return
      requested = true
      clearTimeout(fallback)
      try {
        manager.requestRestart()
      } catch (error) {
        onRestartError(error)
      }
    }
    const fallback = setTimeout(request, 1_000)
    fallback.unref()
    res.once('finish', request)
    res.once('close', request)
  }

  if (req.method === 'GET' && path === '/api/app-update') {
    sendJson(res, 200, manager.getState())
    return true
  }

  if (req.method === 'POST' && path === '/api/app-update/check') {
    try {
      sendJson(res, 200, await manager.check(operationToken))
    } catch (error) {
      if (error instanceof AppUpdateRequestError) sendUpdateError(error)
      else throw error
    }
    return true
  }

  if (req.method === 'POST' && path === '/api/app-update/install') {
    try {
      const state = await manager.install(operationToken)
      restartAfterResponse()
      sendJson(res, 202, state)
    } catch (error) {
      if (error instanceof AppUpdateRequestError) sendUpdateError(error)
      else throw error
    }
    return true
  }

  if (req.method === 'POST' && path === '/api/app-update/install-local') {
    try {
      const body = (await readJsonBody(req)) as { path?: unknown }
      if (typeof body.path !== 'string') {
        sendJson(res, 400, {
          ...manager.getState(),
          error: { code: 'archive_invalid', message: '需要 path' },
        })
        return true
      }
      const state = await manager.installLocal(body.path, operationToken)
      restartAfterResponse()
      sendJson(res, 202, state)
    } catch (error) {
      if (error instanceof AppUpdateRequestError) sendUpdateError(error)
      else throw error
    }
    return true
  }

  sendJson(res, 405, { error: '不支持的方法' })
  return true
}
