import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { startDaemon, type DaemonHandle } from './server.ts'
import { verifyDataBackup } from './data-backup.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function unavailableBackend(): unknown {
  return {
    key: 'generic',
    protocol: 'stream-json',
    rejectDetectable: false,
    async probe() {
      return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
    },
    async execute() {
      throw new Error('这个用例不启动任务')
    },
  }
}

test('GET /api/maintenance/backup 返回可校验的完整数据包', async () => {
  const root = await makeTempDir('data-backup-api')
  const dataDir = join(root, 'data')
  const workRoot = join(root, 'work')
  let daemon: DaemonHandle | null = null
  try {
    daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: unavailableBackend() as never,
      installVendorSkills: false,
      onWarn: () => {},
      onInfo: () => {},
    })
    const response = await fetch(`${daemon.url}/api/maintenance/backup`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /application\/gzip/)
    assert.match(response.headers.get('content-disposition') ?? '', /agentdeck-data-/)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.ok(bytes.length > 0)
    const archive = join(root, 'download.tar.gz')
    await writeFile(archive, bytes)
    const manifest = await verifyDataBackup(archive, join(root, 'verified'))
    assert.ok(manifest.files.some((file) => file.path === 'meta.json'))
    assert.ok(manifest.files.some((file) => file.path.startsWith('db/')))
    assert.equal(manifest.files.some((file) => file.path === 'lock' || file.path.startsWith('tmp/')), false)
  } finally {
    if (daemon !== null) await daemon.close()
    await cleanup(root)
  }
})
