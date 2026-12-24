import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HealthReport } from './health-report.ts'
import { sendJson } from './http-io.ts'

export interface HealthRouteContext {
  req: IncomingMessage
  res: ServerResponse
  path: string
  collect: () => Promise<HealthReport>
}

export async function handleHealthRoutes(context: HealthRouteContext): Promise<boolean> {
  if (context.path !== '/api/maintenance/health') return false
  if (context.req.method !== 'GET') {
    sendJson(context.res, 405, { error: '不支持的方法' })
    return true
  }
  sendJson(context.res, 200, await context.collect())
  return true
}
