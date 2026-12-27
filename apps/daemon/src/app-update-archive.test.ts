import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  AppUpdateArchiveError,
  extractAppPackage,
  sha256File,
} from './app-update-archive.ts'
import { appPackageEntries, writeTgz } from './testing/app-update.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function archiveError(code: string) {
  return (err: unknown) => err instanceof AppUpdateArchiveError && err.code === code
}

describe('app update archive', () => {
  test('合法安装包会解出并验证包名、版本、入口和资源目录', async () => {
    const dir = await makeTempDir('app-update-archive-ok')
    try {
      const tgz = join(dir, 'agentdeck-0.8.1.tgz')
      await writeTgz(tgz, appPackageEntries('0.8.1'))
      const extracted = await extractAppPackage(tgz, join(dir, 'stage'))
      assert.equal(extracted.manifest.name, 'agentdeck')
      assert.equal(extracted.manifest.version, '0.8.1')
      assert.match(
        await readFile(join(extracted.packageRoot, 'dist/agentdeck.mjs'), 'utf8'),
        /daemon/,
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('拒绝路径穿越、绝对路径、反斜杠和链接条目', async () => {
    const dir = await makeTempDir('app-update-archive-unsafe')
    try {
      const cases: Array<{ name: string; code: string }> = [
        { name: 'package/../outside.txt', code: 'unsafe_path' },
        { name: '/tmp/agentdeck.txt', code: 'unsafe_path' },
        { name: 'package\\evil.txt', code: 'unsafe_path' },
      ]
      for (const [index, item] of cases.entries()) {
        const tgz = join(dir, `unsafe-${String(index)}.tgz`)
        await writeTgz(tgz, [
          ...appPackageEntries('0.8.1'),
          { name: item.name, content: 'evil' },
        ])
        await assert.rejects(
          () => extractAppPackage(tgz, join(dir, `stage-${String(index)}`)),
          archiveError(item.code),
        )
      }

      const linkTgz = join(dir, 'link.tgz')
      await writeTgz(linkTgz, [
        ...appPackageEntries('0.8.1'),
        { name: 'package/link', type: 'symlink', linkname: '../outside' },
      ])
      await assert.rejects(
        () => extractAppPackage(linkTgz, join(dir, 'link-stage')),
        archiveError('unsupported_entry'),
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('拒绝重复文件、超出条目上限和超出解压体积上限', async () => {
    const dir = await makeTempDir('app-update-archive-limits')
    try {
      const duplicate = join(dir, 'duplicate.tgz')
      await writeTgz(duplicate, [
        ...appPackageEntries('0.8.1'),
        { name: 'package/dist/index.html', content: 'duplicate' },
      ])
      await assert.rejects(
        () => extractAppPackage(duplicate, join(dir, 'duplicate-stage')),
        archiveError('duplicate_entry'),
      )

      const entries = join(dir, 'entries.tgz')
      await writeTgz(entries, appPackageEntries('0.8.1'))
      await assert.rejects(
        () => extractAppPackage(entries, join(dir, 'entries-stage'), { maxEntries: 2 }),
        archiveError('too_many_entries'),
      )

      const large = join(dir, 'large.tgz')
      await writeTgz(large, appPackageEntries('0.8.1'))
      await assert.rejects(
        () => extractAppPackage(large, join(dir, 'large-stage'), { maxExtractedBytes: 10 }),
        archiveError('too_large'),
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('package.json 缺失或关键资源缺失会拒绝安装包', async () => {
    const dir = await makeTempDir('app-update-archive-invalid')
    try {
      const missing = join(dir, 'missing.tgz')
      await writeTgz(missing, [{ name: 'package/readme.txt', content: 'x' }])
      await assert.rejects(
        () => extractAppPackage(missing, join(dir, 'missing-stage')),
        archiveError('invalid_package'),
      )

      const noCatalog = join(dir, 'no-catalog.tgz')
      await writeTgz(noCatalog, [
        ...appPackageEntries('0.8.1').filter((entry) => !entry.name.includes('/catalog/')),
      ])
      await assert.rejects(
        () => extractAppPackage(noCatalog, join(dir, 'no-catalog-stage')),
        archiveError('invalid_package'),
      )

      const noMcp = join(dir, 'no-mcp.tgz')
      await writeTgz(noMcp, [
        ...appPackageEntries('0.8.1').filter((entry) => !entry.name.endsWith('agentdeck-mcp.mjs')),
      ])
      await assert.rejects(
        () => extractAppPackage(noMcp, join(dir, 'no-mcp-stage')),
        archiveError('invalid_package'),
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('流式计算文件 SHA-256 与大小', async () => {
    const dir = await makeTempDir('app-update-sha')
    try {
      const file = join(dir, 'file.bin')
      await mkdir(dir, { recursive: true })
      await writeFile(file, 'hello')
      const actual = await sha256File(file)
      assert.equal(actual.size, 5)
      assert.equal(actual.sha256, createHash('sha256').update('hello').digest('hex'))
    } finally {
      await cleanup(dir)
    }
  })
})
