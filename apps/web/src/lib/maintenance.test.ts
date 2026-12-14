import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { CommandRequest } from './command.ts'
import {
  createMaintenanceCommands,
  type LogStorage,
  type WorkDirOrphanScan,
} from './maintenance.ts'

const storage: LogStorage = {
  collections: [],
  logBytes: 120,
  snapshotBytes: 30,
  totalBytes: 150,
}

const orphans: WorkDirOrphanScan = {
  workRoot: '/workspace/work',
  items: [],
  totalBytes: 0,
  truncated: false,
}

function setup(options: { writeError?: Error; readError?: Error } = {}) {
  const calls: string[] = []
  const request = (async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`)
    if (options.writeError) throw options.writeError
    if (path.endsWith('/prune-streams')) return { files: 2, bytes: 40 }
    if (path.endsWith('/compact')) return { freed: 20, compacted: [] }
    return { deleted: ['chat-1'], refused: [], freedBytes: 12 }
  }) as CommandRequest
  const read = async <T>(path: string): Promise<T> => {
    calls.push(`GET ${path}`)
    if (options.readError) throw options.readError
    if (path.endsWith('/storage')) return storage as T
    return orphans as T
  }
  const commands = createMaintenanceCommands({ request, read })
  return { commands, calls }
}

describe('maintenance commands reread the state changed by their write', () => {
  test('prune, compact and orphan deletion return the write result with the refreshed state', async () => {
    const { commands, calls } = setup()

    const pruned = await commands.pruneStreams()
    const compacted = await commands.compactLogs()
    const deleted = await commands.deleteOrphans(['chat-1'])

    assert.deepEqual(pruned, {
      ok: true,
      value: { result: { files: 2, bytes: 40 }, refreshed: storage },
      warning: null,
    })
    assert.deepEqual(compacted, {
      ok: true,
      value: { result: { freed: 20, compacted: [] }, refreshed: storage },
      warning: null,
    })
    assert.deepEqual(deleted, {
      ok: true,
      value: {
        result: { deleted: ['chat-1'], refused: [], freedBytes: 12 },
        refreshed: orphans,
      },
      warning: null,
    })
    assert.deepEqual(calls, [
      'POST /api/maintenance/prune-streams',
      'GET /api/maintenance/storage',
      'POST /api/maintenance/compact',
      'GET /api/maintenance/storage',
      'POST /api/workspace/workdir-orphans/delete',
      'GET /api/workspace/workdir-orphans',
    ])
  })

  test('a failed reread keeps the write successful and reports which state is stale', async () => {
    const { commands } = setup({ readError: new Error('disk busy') })

    const storageResult = await commands.pruneStreams()
    const orphanResult = await commands.deleteOrphans(['chat-1'])

    assert.equal(storageResult.ok, true)
    assert.equal(storageResult.ok ? storageResult.value.refreshed : null, null)
    assert.equal(storageResult.ok ? storageResult.warning : null, 'storage: disk busy')
    assert.equal(orphanResult.ok, true)
    assert.equal(orphanResult.ok ? orphanResult.value.refreshed : null, null)
    assert.equal(orphanResult.ok ? orphanResult.warning : null, 'orphans: disk busy')
  })

  test('a failed write does not reread state as if it changed', async () => {
    const { commands, calls } = setup({ writeError: new Error('permission denied') })

    const result = await commands.compactLogs()

    assert.deepEqual(result, { ok: false, error: 'permission denied' })
    assert.deepEqual(calls, ['POST /api/maintenance/compact'])
  })
})
