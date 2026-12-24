import type { IncomingMessage, ServerResponse } from 'node:http'
import { readGuideDoc, readGuideIndex } from './guide-docs.ts'
import { sendJson } from './http-io.ts'

export interface GuideRouteContext {
  req: IncomingMessage
  res: ServerResponse
  path: string
}

export async function handleGuideRoutes(context: GuideRouteContext): Promise<boolean> {
  const { req, res, path } = context
  if (req.method === 'GET' && path === '/api/docs') {
    sendJson(res, 200, await readGuideIndex())
    return true
  }
  const match = /^\/api\/docs\/([^/]+)$/.exec(path)
  if (req.method !== 'GET' || match === null) return false
  const slug = decodeURIComponent(match[1] ?? '')
  const doc = await readGuideDoc(slug)
  if (doc === null) {
    sendJson(res, 404, {
      error: `没有这篇指南：${slug}`,
      code: 'guide_doc_missing',
    })
    return true
  }
  sendJson(res, 200, doc)
  return true
}
