import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJsonBody, sendJson } from './http-io.ts'
import type { VoiceService } from './voice/service.ts'

export interface VoiceRouteContext {
  req: IncomingMessage
  res: ServerResponse
  path: string
  voice: VoiceService
}

export async function handleVoiceRoutes(context: VoiceRouteContext): Promise<boolean> {
  const { req, res, path, voice } = context

  if (path === '/api/voice/capability' && req.method === 'GET') {
    try {
      sendJson(res, 200, await voice.capability())
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
    return true
  }

  if (path === '/api/voice/settings') {
    if (req.method === 'GET') {
      sendJson(res, 200, await voice.settings())
      return true
    }
    if (req.method === 'PATCH') {
      sendJson(res, 200, await voice.updateSettings(await readJsonBody(req)))
      return true
    }
  }

  if (path === '/api/voice/models' && req.method === 'GET') {
    sendJson(res, 200, { models: await voice.modelCatalog() })
    return true
  }

  if (path === '/api/voice/models/progress' && req.method === 'GET') {
    sendJson(res, 200, { progress: voice.modelDownloadProgress() })
    return true
  }

  if (path === '/api/voice/models/ensure' && req.method === 'POST') {
    try {
      const results = await voice.ensureModels()
      sendJson(res, 200, {
        models: results.map((result) => ({
          modelId: result.modelId,
          dir: result.dir,
          bytes: result.bytes,
          downloaded: result.downloaded,
          hashOk: result.hashOk,
          ...(result.source === undefined ? {} : { source: result.source }),
        })),
      })
    } catch (error) {
      sendJson(res, 502, { error: error instanceof Error ? error.message : String(error) })
    }
    return true
  }

  if (path === '/api/voice/sessions' && req.method === 'POST') {
    try {
      sendJson(res, 201, await voice.startSession())
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, message.includes('已经有一次录音') ? 409 : 400, { error: message })
    }
    return true
  }

  const sessionMatch = /^\/api\/voice\/sessions\/([^/]+)(\/(stop|cancel))?$/.exec(path)
  if (sessionMatch === null) return false

  const sessionId = decodeURIComponent(sessionMatch[1] as string)
  const action = sessionMatch[3]
  if (action === undefined && req.method === 'GET') {
    const snapshot = voice.getSession(sessionId)
    if (snapshot === null) {
      sendJson(res, 404, { error: `没有这个录音会话（${sessionId}）——它可能已经过期了` })
      return true
    }
    sendJson(res, 200, snapshot)
    return true
  }
  if (action === 'stop' && req.method === 'POST') {
    const snapshot = await voice.stopSession(sessionId)
    if (snapshot === null) {
      sendJson(res, 404, { error: `没有这个录音会话（${sessionId}）` })
      return true
    }
    sendJson(res, 202, snapshot)
    return true
  }
  if (action === 'cancel' && req.method === 'POST') {
    const snapshot = voice.cancelSession(sessionId)
    if (snapshot === null) {
      sendJson(res, 404, { error: `没有这个录音会话（${sessionId}）` })
      return true
    }
    sendJson(res, 200, snapshot)
    return true
  }
  return false
}
