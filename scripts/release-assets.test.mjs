import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import {
  buildChecksums,
  buildLatestManifest,
  releaseAssetNames,
  writeReleaseAssets,
} from './release-assets.mjs'

function tempDir() {
  const root = path.join(process.cwd(), '.cache', 'test-tmp')
  fs.mkdirSync(root, { recursive: true })
  return fs.mkdtempSync(path.join(root, 'release-assets-'))
}

describe('release assets', () => {
  test('固定产出三个资产名，latest.json 的 schema 可供应用内更新读取', () => {
    const names = releaseAssetNames('0.8.0')
    assert.deepEqual(names, {
      packageName: 'agentdeck-0.8.0.tgz',
      latestName: 'latest.json',
      checksumsName: 'SHA256SUMS.txt',
    })
    const sha256 = 'a'.repeat(64)
    assert.deepEqual(
      buildLatestManifest({
        version: '0.8.0',
        tag: 'v0.8.0',
        packageName: names.packageName,
        sha256,
        size: 123,
      }),
      {
        schemaVersion: 1,
        version: '0.8.0',
        tag: 'v0.8.0',
        package: 'agentdeck-0.8.0.tgz',
        sha256,
        size: 123,
      },
    )
  })

  test('tag、包名、哈希和大小与版本不一致时拒绝生成清单', () => {
    const base = {
      version: '0.8.0',
      tag: 'v0.8.0',
      packageName: 'agentdeck-0.8.0.tgz',
      sha256: 'b'.repeat(64),
      size: 10,
    }
    assert.throws(() => buildLatestManifest({ ...base, tag: 'v0.9.0' }), /tag/)
    assert.throws(() => buildLatestManifest({ ...base, packageName: 'other.tgz' }), /安装包名/)
    assert.throws(() => buildLatestManifest({ ...base, sha256: 'bad' }), /sha256/)
    assert.throws(() => buildLatestManifest({ ...base, size: 0 }), /大小/)
  })

  test('校验文件包含安装包和 latest.json，且按文件名稳定排序', () => {
    const text = buildChecksums([
      { name: 'latest.json', sha256: '2'.repeat(64) },
      { name: 'agentdeck-0.8.0.tgz', sha256: '1'.repeat(64) },
    ])
    assert.equal(
      text,
      `${'1'.repeat(64)}  agentdeck-0.8.0.tgz\n${'2'.repeat(64)}  latest.json\n`,
    )
  })

  test('写出目录里的 tgz、latest.json 与校验值互相一致', () => {
    const dir = tempDir()
    const tgz = path.join(dir, 'agentdeck-0.8.0.tgz')
    fs.writeFileSync(tgz, 'release-bytes')
    const output = path.join(dir, 'out')
    const written = writeReleaseAssets({ tarball: tgz, output, tag: 'v0.8.0', version: '0.8.0' })
    const sha = createHash('sha256').update('release-bytes').digest('hex')
    const latestText = fs.readFileSync(written.latestTarget, 'utf8')
    const latest = JSON.parse(latestText)
    assert.equal(latest.version, '0.8.0')
    assert.equal(latest.sha256, sha)
    assert.equal(latest.size, Buffer.byteLength('release-bytes'))
    assert.equal(fs.readFileSync(written.packageTarget, 'utf8'), 'release-bytes')
    const checksums = fs.readFileSync(written.checksumsTarget, 'utf8')
    assert.match(checksums, new RegExp(`${sha}  agentdeck-0\\.8\\.0\\.tgz`))
    const latestSha = createHash('sha256').update(latestText).digest('hex')
    assert.match(checksums, new RegExp(`${latestSha}  latest\\.json`))
  })
})
