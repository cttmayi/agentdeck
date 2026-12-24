import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import {
  compareReleaseVersions,
  downloadReleasePackage,
  fetchReleaseManifest,
  githubRequestUrl,
  parseReleaseManifest,
  parseReleaseVersion,
  releaseDownloadBase,
  releaseTag,
  resolveGithubProxy,
  verifyReleaseFile,
} from './github-release-source.mjs'

function tempDir() {
  const root = path.join(process.cwd(), '.cache', 'test-tmp')
  fs.mkdirSync(root, { recursive: true })
  return fs.mkdtempSync(path.join(root, 'github-release-source-'))
}

function manifestFor(bytes, version = '0.8.0') {
  return {
    schemaVersion: 1,
    version,
    tag: `v${version}`,
    package: `agentdeck-${version}.tgz`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.byteLength,
  }
}

const releaseKeyPair = generateKeyPairSync('ed25519')
const TEST_RELEASE_KEY_ID = 'agentdeck-test-release'
const TEST_TRUSTED_KEYS = [
  {
    keyId: TEST_RELEASE_KEY_ID,
    publicKeyPem: releaseKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  },
]

function signedReleaseFetch(manifest, options = {}) {
  const signedManifestText = options.signedManifestText ?? JSON.stringify(manifest, null, 2)
  const manifestText = options.manifestText ?? signedManifestText
  const signatureText = JSON.stringify({
    schemaVersion: 1,
    algorithm: 'ed25519',
    keyId: TEST_RELEASE_KEY_ID,
    signature: sign(null, Buffer.from(signedManifestText), releaseKeyPair.privateKey).toString('base64'),
  })
  return async (url) =>
    new Response(url.endsWith('latest.json.sig') ? signatureText : manifestText, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
}

describe('Release 版本与地址', () => {
  test('接受带 v 的版本，按语义化版本比较预发布版', () => {
    assert.deepEqual(parseReleaseVersion('v1.2.3-rc.2'), {
      version: '1.2.3-rc.2',
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['rc', '2'],
    })
    assert.equal(compareReleaseVersions('0.10.0', '0.9.9') > 0, true)
    assert.equal(compareReleaseVersions('1.0.0', '1.0.0-rc.1') > 0, true)
    assert.equal(compareReleaseVersions('1.0.0-rc.2', '1.0.0-rc.1') > 0, true)
    assert.equal(compareReleaseVersions('1.0.0-rc.10', '1.0.0-rc.2') > 0, true)
  })

  test('最新版和指定版分别走 GitHub 的 latest/download 与 releases/download', () => {
    assert.equal(releaseTag('v0.8.0'), 'v0.8.0')
    assert.equal(
      releaseDownloadBase(),
      'https://github.com/cttmayi/agentdeck/releases/latest/download',
    )
    assert.equal(
      releaseDownloadBase('0.8.0'),
      'https://github.com/cttmayi/agentdeck/releases/download/v0.8.0',
    )
  })

  test('默认直连；显式开关才走第三方加速器，且只代理 GitHub 主机', () => {
    assert.equal(resolveGithubProxy({}), null)
    assert.equal(resolveGithubProxy({ flagValue: true }), 'https://gh-proxy.org')
    assert.equal(resolveGithubProxy({ flagValue: 'off', envValue: 'https://gh-proxy.org' }), null)
    assert.equal(
      resolveGithubProxy({ flagValue: 'https://mirror.example/base/' }),
      'https://mirror.example/base',
    )
    assert.equal(
      githubRequestUrl('https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json', 'https://mirror.example'),
      'https://mirror.example/https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json',
    )
    assert.equal(githubRequestUrl('https://example.com/file', 'https://mirror.example'), 'https://example.com/file')
  })
})

describe('Release 清单与下载校验', () => {
  test('清单必须与请求版本、tag、包名、大小和哈希一致', () => {
    const good = manifestFor(Buffer.from('release-bytes'))
    assert.deepEqual(parseReleaseManifest(good, '0.8.0'), good)
    assert.throws(() => parseReleaseManifest({ ...good, tag: 'v0.9.0' }), /tag/)
    assert.throws(() => parseReleaseManifest({ ...good, package: 'other.tgz' }), /package/)
    assert.throws(() => parseReleaseManifest({ ...good, sha256: 'bad' }), /sha256/)
    assert.throws(() => parseReleaseManifest({ ...good, size: 0 }), /size/)
    assert.throws(() => parseReleaseManifest(good, '0.9.0'), /不一致/)
  })

  test('latest 与指定版本请求到不同地址，代理只包在 GitHub URL 外面', async () => {
    const bytes = Buffer.from('manifest')
    const manifest = manifestFor(Buffer.from('package-bytes'))
    const seen = []
    const signedFetch = signedReleaseFetch(manifest)
    const fetchImpl = async (url, init) => {
      seen.push({ url, headers: init.headers })
      return signedFetch(url)
    }
    const latest = await fetchReleaseManifest({ trustedKeys: TEST_TRUSTED_KEYS, fetchImpl })
    await fetchReleaseManifest({
      version: 'v0.8.0',
      proxy: 'https://mirror.example',
      trustedKeys: TEST_TRUSTED_KEYS,
      fetchImpl,
    })
    assert.equal(seen[0].url, 'https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json')
    assert.equal(
      seen[1].url,
      'https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json.sig',
    )
    assert.equal(
      seen[2].url,
      'https://mirror.example/https://github.com/cttmayi/agentdeck/releases/download/v0.8.0/latest.json',
    )
    assert.equal(
      seen[3].url,
      'https://mirror.example/https://github.com/cttmayi/agentdeck/releases/download/v0.8.0/latest.json.sig',
    )
    assert.equal(seen[2].headers.authorization, undefined)
    assert.equal(latest.signingKeyId, TEST_RELEASE_KEY_ID)
    assert.ok(bytes.byteLength > 0)
  })

  test('manifest 或签名被篡改、缺少签名时拒绝解析清单', async () => {
    const manifest = manifestFor(Buffer.from('package-bytes'))
    const signedFetch = signedReleaseFetch(manifest, {
      manifestText: JSON.stringify({ ...manifest, size: manifest.size + 1 }, null, 2),
    })
    await assert.rejects(
      () => fetchReleaseManifest({ trustedKeys: TEST_TRUSTED_KEYS, fetchImpl: signedFetch }),
      /签名校验失败/,
    )
    const validFetch = signedReleaseFetch(manifest)
    await assert.rejects(
      () =>
        fetchReleaseManifest({
          trustedKeys: TEST_TRUSTED_KEYS,
          fetchImpl: async (url) =>
            url.endsWith('latest.json.sig')
              ? new Response(
                  JSON.stringify({
                    schemaVersion: 1,
                    algorithm: 'ed25519',
                    signature: Buffer.alloc(64).toString('base64'),
                  }),
                  { status: 200 },
                )
              : validFetch(url),
        }),
      /缺少 keyId/,
    )
    await assert.rejects(
      () =>
        fetchReleaseManifest({
          trustedKeys: TEST_TRUSTED_KEYS,
          fetchImpl: async (url) =>
            url.endsWith('latest.json.sig')
              ? new Response('missing', { status: 404 })
              : validFetch(url),
        }),
      /找不到 Release 清单签名/,
    )
  })

  test('下载后落盘、校验缓存命中，--force 会重新下载', async () => {
    const dir = tempDir()
    const bytes = Buffer.from('verified-release-package')
    const manifest = manifestFor(bytes)
    const destination = path.join(dir, manifest.package)
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      return new Response(bytes, { status: 200 })
    }
    const first = await downloadReleasePackage({
      manifest,
      assetUrl: 'https://github.com/cttmayi/agentdeck/releases/download/v0.8.0/agentdeck-0.8.0.tgz',
      destination,
      fetchImpl,
    })
    assert.equal(first.cached, false)
    assert.equal(calls, 1)
    assert.equal(await verifyReleaseFile(destination, manifest), true)

    const second = await downloadReleasePackage({
      manifest,
      assetUrl: 'https://example.invalid/ignored',
      destination,
      fetchImpl: async () => assert.fail('有效缓存不应再次下载'),
    })
    assert.equal(second.cached, true)

    const forced = await downloadReleasePackage({
      manifest,
      assetUrl: 'https://example.invalid/forced',
      destination,
      force: true,
      fetchImpl,
    })
    assert.equal(forced.cached, false)
    assert.equal(calls, 2)
  })

  test('哈希或大小不符时失败，不把坏包留在目标路径', async () => {
    const dir = tempDir()
    const bytes = Buffer.from('good-bytes')
    const manifest = manifestFor(bytes)
    const destination = path.join(dir, manifest.package)
    await assert.rejects(
      downloadReleasePackage({
        manifest,
        assetUrl: 'https://example.invalid/bad-hash',
        destination,
        fetchImpl: async () => new Response(Buffer.from('evil-bytes'), { status: 200 }),
      }),
      /SHA-256/,
    )
    assert.equal(fs.existsSync(destination), false)
    await assert.rejects(
      downloadReleasePackage({
        manifest,
        assetUrl: 'https://example.invalid/too-large',
        destination,
        fetchImpl: async () => new Response(Buffer.from('larger-than-good'), { status: 200 }),
      }),
      /超过 Release 清单声明的大小/,
    )
    assert.equal(fs.existsSync(destination), false)
  })
})
