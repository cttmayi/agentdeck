import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { acquireLock } from '@agentdeck/store-file'
import {
  DATA_BACKUP_MANIFEST,
  DataBackupError,
  createDataBackup,
  restoreDataBackup,
  verifyDataBackup,
} from './data-backup.ts'
import { writeTgz } from './testing/app-update.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function backupError(code: string) {
  return (error: unknown) => error instanceof DataBackupError && error.code === code
}

function manifestEntry(files: Array<{ path: string; content: string }>): string {
  return JSON.stringify({
    format: 'agentdeck-data-backup',
    formatVersion: 1,
    createdAt: 1,
    applicationVersion: '0.9.6',
    excluded: ['lock', 'tmp/'],
    skipped: [],
    files: files.map((file) => ({
      path: file.path,
      size: Buffer.byteLength(file.content),
      sha256: createHash('sha256').update(file.content).digest('hex'),
      mode: 0o600,
      mtimeMs: 0,
    })),
    totalBytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
  })
}

describe('data backup', () => {
  test('备份整个数据目录，排除 lock/tmp，并写入可校验清单', async () => {
    const root = await makeTempDir('data-backup-create')
    try {
      const dataDir = join(root, 'data')
      await mkdir(join(dataDir, 'db'), { recursive: true })
      await mkdir(join(dataDir, 'tmp'), { recursive: true })
      await writeFile(join(dataDir, 'db', 'state.json'), '{"ok":true}\n')
      await writeFile(join(dataDir, 'meta.json'), '{"version":1}\n')
      await writeFile(join(dataDir, 'lock'), '{"pid":1}\n')
      await writeFile(join(dataDir, 'tmp', 'scratch'), 'ignore\n')
      await symlink(join(dataDir, 'meta.json'), join(dataDir, 'meta-link'))

      const archive = join(root, 'backup.tar.gz')
      const summary = await createDataBackup({
        dataDir,
        archivePath: archive,
        applicationVersion: '0.9.6',
        createdAt: 123,
      })
      assert.equal(summary.fileCount, 2)
      assert.deepEqual(summary.skipped, [{ path: 'meta-link', reason: 'symlink' }])
      assert.match(summary.archiveSha256, /^[a-f0-9]{64}$/)

      const staged = join(root, 'verified')
      const manifest = await verifyDataBackup(archive, staged)
      assert.deepEqual(manifest.files.map((file) => file.path), ['db/state.json', 'meta.json'])
      assert.equal(manifest.applicationVersion, '0.9.6')
      assert.equal(await readFile(join(staged, 'db', 'state.json'), 'utf8'), '{"ok":true}\n')
    } finally {
      await cleanup(root)
    }
  })

  test('恢复前完整校验，恢复后保留原数据目录用于回退', async () => {
    const root = await makeTempDir('data-backup-restore')
    try {
      const source = join(root, 'source')
      await mkdir(join(source, 'agents'), { recursive: true })
      await writeFile(join(source, 'meta.json'), '{"from":"backup"}\n')
      await writeFile(join(source, 'agents', 'a.md'), 'agent\n')
      const archive = join(root, 'backup.tar.gz')
      await createDataBackup({ dataDir: source, archivePath: archive, applicationVersion: '0.9.6' })

      const target = join(root, 'data')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'meta.json'), '{"from":"current"}\n')
      const restored = await restoreDataBackup({ archivePath: archive, dataDir: target })
      assert.equal(restored.restoredFiles, 2)
      assert.equal(await readFile(join(target, 'meta.json'), 'utf8'), '{"from":"backup"}\n')
      assert.equal(await readFile(join(target, 'agents', 'a.md'), 'utf8'), 'agent\n')
      assert.ok(restored.previousDataDir !== null)
      assert.equal(
        await readFile(join(restored.previousDataDir!, 'meta.json'), 'utf8'),
        '{"from":"current"}\n',
      )
    } finally {
      await cleanup(root)
    }
  })

  test('校验失败时拒绝恢复，且不改动当前数据', async () => {
    const root = await makeTempDir('data-backup-invalid')
    try {
      const archive = join(root, 'bad.tar.gz')
      const content = 'actual'
      const manifest = JSON.parse(manifestEntry([{ path: 'meta.json', content }])) as {
        files: Array<{ sha256: string }>
      }
      manifest.files[0]!.sha256 = '0'.repeat(64)
      await writeTgz(archive, [
        { name: DATA_BACKUP_MANIFEST, content: JSON.stringify(manifest) },
        { name: 'meta.json', content },
      ])

      const target = join(root, 'data')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'meta.json'), 'current')
      await assert.rejects(
        () => restoreDataBackup({ archivePath: archive, dataDir: target }),
        backupError('checksum_mismatch'),
      )
      assert.equal(await readFile(join(target, 'meta.json'), 'utf8'), 'current')
    } finally {
      await cleanup(root)
    }
  })

  test('拒绝穿越路径、链接、重复项、超额条数和未登记文件', async () => {
    const root = await makeTempDir('data-backup-unsafe')
    try {
      const cases: Array<{ name: string; entries: Parameters<typeof writeTgz>[1]; code: string; limits?: { maxEntries: number } }> = [
        {
          name: 'traversal',
          entries: [
            { name: DATA_BACKUP_MANIFEST, content: manifestEntry([]) },
            { name: '../outside', content: 'x' },
          ],
          code: 'unsafe_path',
        },
        {
          name: 'symlink',
          entries: [
            { name: DATA_BACKUP_MANIFEST, content: manifestEntry([]) },
            { name: 'link', type: 'symlink', linkname: '../outside' },
          ],
          code: 'unsupported_entry',
        },
        {
          name: 'duplicate',
          entries: [
            { name: DATA_BACKUP_MANIFEST, content: manifestEntry([{ path: 'a', content: 'a' }]) },
            { name: 'a', content: 'a' },
            { name: 'a', content: 'a' },
          ],
          code: 'duplicate_entry',
        },
        {
          name: 'unlisted',
          entries: [
            { name: DATA_BACKUP_MANIFEST, content: manifestEntry([]) },
            { name: 'extra', content: 'x' },
          ],
          code: 'invalid_manifest',
        },
        {
          name: 'entries',
          entries: [{ name: DATA_BACKUP_MANIFEST, content: manifestEntry([]) }],
          code: 'too_many_entries',
          limits: { maxEntries: 0 },
        },
      ]
      for (const item of cases) {
        const archive = join(root, `${item.name}.tar.gz`)
        await writeTgz(archive, item.entries)
        await assert.rejects(
          () => verifyDataBackup(archive, join(root, `stage-${item.name}`), item.limits),
          backupError(item.code),
        )
      }
    } finally {
      await cleanup(root)
    }
  })

  test('daemon 持锁时拒绝恢复', async () => {
    const root = await makeTempDir('data-backup-locked')
    try {
      const source = join(root, 'source')
      await mkdir(source, { recursive: true })
      await writeFile(join(source, 'meta.json'), '{}\n')
      const archive = join(root, 'backup.tar.gz')
      await createDataBackup({ dataDir: source, archivePath: archive })

      const target = join(root, 'data')
      await mkdir(target, { recursive: true })
      const release = await acquireLock(target)
      try {
        await assert.rejects(
          () => restoreDataBackup({ archivePath: archive, dataDir: target }),
          backupError('data_dir_in_use'),
        )
      } finally {
        await release()
      }
    } finally {
      await cleanup(root)
    }
  })
})
