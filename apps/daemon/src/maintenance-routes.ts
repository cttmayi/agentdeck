import { createReadStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createDataBackup } from './data-backup.ts'
import { sendJson } from './http-io.ts'
import { readVersionInfo } from './version-info.ts'

export interface MaintenanceStore {
  logStorage(): Promise<unknown>
  compactNow(): Promise<Array<{ before: number; after: number }>>
  pruneOrphanMessageLogs(options?: { dryRun?: boolean }): Promise<{ files: number; bytes: number }>
}

export interface MaintenanceRouteContext {
  req: IncomingMessage
  res: ServerResponse
  path: string
  dataDir: string
  activeRunCount: () => number
  store: MaintenanceStore
  now?: () => Date
}

export async function handleMaintenanceRoutes(context: MaintenanceRouteContext): Promise<boolean> {
  const { req, res, path, dataDir, activeRunCount, store } = context

  if (req.method === 'GET' && path === '/api/maintenance/storage') {
    sendJson(res, 200, await store.logStorage())
    return true
  }
  if (req.method === 'POST' && path === '/api/maintenance/compact') {
    const compacted = await store.compactNow()
    sendJson(res, 200, {
      ok: true,
      compacted,
      freed: compacted.reduce((n, result) => n + Math.max(0, result.before - result.after), 0),
    })
    return true
  }
  if (req.method === 'POST' && path === '/api/maintenance/prune-streams') {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const dryRun = url.searchParams.get('dryRun') === '1'
    const result = await store.pruneOrphanMessageLogs({ dryRun })
    sendJson(res, 200, { ok: true, ...result })
    return true
  }
  if (req.method === 'GET' && path === '/api/maintenance/backup') {
    if (activeRunCount() > 0) {
      sendJson(res, 409, {
        error: '仍有任务在运行，请等它们结束后再下载完整备份。',
        code: 'tasks_running',
      })
      return true
    }
    const backupDir = join(dataDir, 'tmp', 'maintenance')
    await mkdir(backupDir, { recursive: true })
    const now = context.now?.() ?? new Date()
    const stamp = now.toISOString().replace(/[:.]/g, '-')
    const version = (await readVersionInfo()).version ?? 'unknown'
    const archivePath = join(backupDir, `agentdeck-data-${version}-${stamp}.tar.gz`)
    const summary = await createDataBackup({
      dataDir,
      archivePath,
      applicationVersion: version,
    })
    res.writeHead(200, {
      'content-type': 'application/gzip',
      'content-length': String(summary.archiveBytes),
      'content-disposition': `attachment; filename="agentdeck-data-${version}-${stamp}.tar.gz"`,
      'cache-control': 'no-store',
      'x-agentdeck-backup-sha256': summary.archiveSha256,
    })
    try {
      await pipeline(createReadStream(summary.archivePath), res)
    } finally {
      await rm(summary.archivePath, { force: true }).catch(() => undefined)
    }
    return true
  }
  return false
}
