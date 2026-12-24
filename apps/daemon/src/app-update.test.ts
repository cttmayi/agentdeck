import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, test } from 'node:test'
import {
  AppUpdateManager,
  AppUpdateManifestError,
  AppUpdateRequestError,
  compareSemver,
  detectInstallLayout,
  fetchAppUpdateManifest,
  isNewerVersion,
  parseAppUpdateManifest,
  parseSemver,
  type AppUpdateManagerConfig,
  type PreparedAppUpdateHelper,
} from './app-update.ts'
import {
  appPackageEntries,
  createSignedReleaseFeed,
  signedReleaseResponse,
  TEST_RELEASE_TRUSTED_KEYS,
  writeTgz,
} from './testing/app-update.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function managerConfig(root: string, overrides: Partial<AppUpdateManagerConfig> = {}): AppUpdateManagerConfig {
  return {
    currentVersion: '0.8.0',
    mode: 'installed',
    installRoot: join(root, 'install'),
    dataDir: join(root, 'data'),
    protectedPaths: [],
    activeRunCount: () => 0,
    trustedReleaseKeys: TEST_RELEASE_TRUSTED_KEYS,
    requestRestart: () => {},
    ...overrides,
  }
}

function isUpdateError(code: string) {
  return (err: unknown) => err instanceof AppUpdateRequestError && err.code === code
}

function feedFor(url: string, version: string, sha256: string, size: number): Response {
  const response = signedReleaseResponse(url, createSignedReleaseFeed(version, sha256, size))
  if (response === null) throw new Error(`测试更新请求不该访问：${url}`)
  return response
}

describe('app update core', () => {
  test('语义化版本比较区分正式版与预发布版', () => {
    assert.deepEqual(parseSemver('v1.2.3-beta.1+build'), {
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', '1'],
    })
    assert.equal(parseSemver('01.2.3'), null)
    assert.equal(compareSemver('0.10.0', '0.9.9'), 1)
    assert.equal(compareSemver('1.0.0', '1.0.0-rc.1'), 1)
    assert.equal(compareSemver('1.0.0-alpha', '1.0.0-beta'), -1)
    assert.equal(isNewerVersion('0.8.1', '0.8.0'), true)
    assert.equal(isNewerVersion('0.8.0', '0.8.0'), false)
  })

  test('latest.json 只接受固定 schema、版本、包名、哈希和大小', () => {
    const manifest = parseAppUpdateManifest({
      schemaVersion: 1,
      version: '0.8.1',
      tag: 'v0.8.1',
      package: 'agentdeck-0.8.1.tgz',
      sha256: 'a'.repeat(64),
      size: 42,
    })
    assert.equal(manifest.version, '0.8.1')
    assert.throws(
      () => parseAppUpdateManifest({ ...manifest, package: 'other.tgz' }),
      AppUpdateManifestError,
    )
    assert.throws(() => parseAppUpdateManifest({ ...manifest, sha256: 'bad' }), AppUpdateManifestError)
    assert.throws(() => parseAppUpdateManifest({ ...manifest, size: 0 }), AppUpdateManifestError)
  })

  test('更新源请求沿 --github-proxy，安装包 URL 固定在更新源同目录', async () => {
    const requested: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      requested.push(url)
      return feedFor(url, '0.8.1', 'a'.repeat(64), 100)
    }
    const result = await fetchAppUpdateManifest({
      feedUrl: 'https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json',
      githubProxy: 'https://proxy.example',
      fetchImpl,
      trustedReleaseKeys: TEST_RELEASE_TRUSTED_KEYS,
    })
    assert.equal(
      requested[0],
      'https://proxy.example/https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json',
    )
    assert.equal(
      requested[1],
      'https://proxy.example/https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json.sig',
    )
    assert.equal(
      result.assetUrl,
      'https://github.com/cttmayi/agentdeck/releases/latest/download/agentdeck-0.8.1.tgz',
    )
  })

  test('更新清单在解析前验证签名，篡改、未知密钥和缺签名都拒绝', async () => {
    const original = createSignedReleaseFeed('0.8.1', 'a'.repeat(64), 100)
    const fetchSigned = (
      feed: ReturnType<typeof createSignedReleaseFeed>,
      signatureStatus = 200,
    ): typeof fetch => async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('latest.json.sig') && signatureStatus !== 200) {
        return new Response('missing', { status: signatureStatus })
      }
      return signedReleaseResponse(url, feed) ?? assert.fail(`不认识的测试 URL：${url}`)
    }
    const verified = await fetchAppUpdateManifest({
      feedUrl: 'https://updates.example/latest.json',
      fetchImpl: fetchSigned(original),
      trustedReleaseKeys: TEST_RELEASE_TRUSTED_KEYS,
    })
    assert.equal(verified.manifest.version, '0.8.1')
    assert.equal(verified.signingKeyId, 'agentdeck-test-release')

    const tamperedManifest = await fetchAppUpdateManifest({
      feedUrl: 'https://updates.example/latest.json',
      fetchImpl: fetchSigned({ ...original, manifestText: original.manifestText.replace('100', '101') }),
      trustedReleaseKeys: TEST_RELEASE_TRUSTED_KEYS,
    }).then(
      () => assert.fail('篡改后的清单不应通过验签'),
      (error: unknown) => error,
    )
    assert.ok(tamperedManifest instanceof AppUpdateManifestError)
    assert.match(tamperedManifest.message, /签名校验失败/)

    const signature = JSON.parse(original.signatureText) as { signature: string }
    signature.signature = `${signature.signature.startsWith('A') ? 'B' : 'A'}${signature.signature.slice(1)}`
    const tamperedSignature = await fetchAppUpdateManifest({
      feedUrl: 'https://updates.example/latest.json',
      fetchImpl: fetchSigned({ ...original, signatureText: JSON.stringify(signature) }),
      trustedReleaseKeys: TEST_RELEASE_TRUSTED_KEYS,
    }).then(
      () => assert.fail('篡改后的签名不应通过验签'),
      (error: unknown) => error,
    )
    assert.ok(tamperedSignature instanceof AppUpdateManifestError)
    assert.match(tamperedSignature.message, /签名校验失败/)

    await assert.rejects(
      () =>
        fetchAppUpdateManifest({
          feedUrl: 'https://updates.example/latest.json',
          fetchImpl: fetchSigned(createSignedReleaseFeed('0.8.1', 'a'.repeat(64), 100, { keyId: 'unknown' })),
          trustedReleaseKeys: TEST_RELEASE_TRUSTED_KEYS,
        }),
      /不受信任的签名密钥/,
    )
    await assert.rejects(
      () =>
        fetchAppUpdateManifest({
          feedUrl: 'https://updates.example/latest.json',
          fetchImpl: fetchSigned(original, 404),
          trustedReleaseKeys: TEST_RELEASE_TRUSTED_KEYS,
        }),
      /缺少 latest\.json\.sig/,
    )
  })

  test('开发版、目录重叠、坏令牌和运行中任务都在写操作前被拒绝', async () => {
    const root = await makeTempDir('app-update-guards')
    try {
      await mkdir(join(root, 'install'), { recursive: true })
      await mkdir(join(root, 'data'), { recursive: true })

      const development = new AppUpdateManager(managerConfig(root, { mode: 'development' }))
      assert.equal(development.getState().supported, false)
      assert.equal(development.getState().error?.code, 'development')

      const overlap = new AppUpdateManager(
        managerConfig(root, {
          dataDir: join(root, 'install', 'data'),
          protectedPaths: [join(root, 'work')],
        }),
      )
      assert.equal(overlap.getState().supported, false)
      assert.equal(overlap.getState().error?.code, 'unsafe_layout')

      let runs = 0
      const manager = new AppUpdateManager(
        managerConfig(root, { activeRunCount: () => runs }),
      )
      await assert.rejects(
        () => manager.check('wrong-token'),
        isUpdateError('invalid_token'),
      )
      const fetchImpl: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        return feedFor(url, '0.8.1', 'a'.repeat(64), 100)
      }
      const withFetch = new AppUpdateManager(
        managerConfig(root, { fetchImpl, activeRunCount: () => runs }),
      )
      const checked = await withFetch.check(withFetch.getState().operationToken)
      assert.equal(checked.state, 'available')
      runs = 1
      await assert.rejects(
        () => withFetch.install(checked.operationToken),
        isUpdateError('tasks_running'),
      )
    } finally {
      await cleanup(root)
    }
  })

  test('检查、下载、解包后把可信计划交给助手，且状态进入 restarting', async () => {
    const root = await makeTempDir('app-update-install')
    try {
      await mkdir(join(root, 'install'), { recursive: true })
      await mkdir(join(root, 'data'), { recursive: true })
      const tgz = join(root, 'agentdeck-0.8.1.tgz')
      await writeTgz(tgz, appPackageEntries('0.8.1'))
      const archive = await readFile(tgz)
      const digest = createHash('sha256').update(archive).digest('hex')
      const fetchImpl: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        return (
          signedReleaseResponse(url, createSignedReleaseFeed('0.8.1', digest, archive.byteLength)) ??
          new Response(archive, { status: 200 })
        )
      }
      const capture: { value: PreparedAppUpdateHelper | null } = { value: null }
      const manager = new AppUpdateManager(
        managerConfig(root, {
          fetchImpl,
          feedUrl: 'https://updates.example/releases/latest.json',
          launchHelper: async (value) => {
            capture.value = value
          },
        }),
      )
      const checked = await manager.check(manager.getState().operationToken)
      assert.equal(checked.state, 'available')
      assert.equal(checked.latestVersion, '0.8.1')

      const installed = await manager.install(checked.operationToken)
      assert.equal(installed.state, 'restarting')
      assert.equal(installed.latestVersion, '0.8.1')
      assert.notEqual(installed.operationToken, checked.operationToken)
      await assert.rejects(
        () => manager.check(installed.operationToken),
        isUpdateError('busy'),
      )
      await assert.rejects(
        () => manager.install(installed.operationToken),
        isUpdateError('busy'),
      )
      await assert.rejects(
        () => manager.installLocal(tgz, installed.operationToken),
        isUpdateError('busy'),
      )
      assert.ok(capture.value !== null)
      assert.equal(capture.value!.plan.oldVersion, '0.8.0')
      assert.equal(capture.value!.plan.targetVersion, '0.8.1')
      assert.equal(capture.value!.plan.pid, process.pid)
      assert.match(capture.value!.plan.args.join(' '), /--no-open/)
      const stagedManifest = JSON.parse(
        await readFile(join(capture.value!.plan.stagedPackageRoot, 'package.json'), 'utf8'),
      ) as { version: string }
      assert.equal(stagedManifest.version, '0.8.1')
    } finally {
      await cleanup(root)
    }
  })

  test('下载期间启动任务时，在交给助手前再次拒绝安装', async () => {
    const root = await makeTempDir('app-update-race')
    try {
      await mkdir(join(root, 'install'), { recursive: true })
      await mkdir(join(root, 'data'), { recursive: true })
      const tgz = join(root, 'agentdeck-0.8.1.tgz')
      await writeTgz(tgz, appPackageEntries('0.8.1'))
      const archive = await readFile(tgz)
      const digest = createHash('sha256').update(archive).digest('hex')
      let running = 0
      let launched = false
      const fetchImpl: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const feed = signedReleaseResponse(
          url,
          createSignedReleaseFeed('0.8.1', digest, archive.byteLength),
        )
        if (feed !== null) return feed
        running = 1
        return new Response(archive, { status: 200 })
      }
      const manager = new AppUpdateManager(
        managerConfig(root, {
          fetchImpl,
          activeRunCount: () => running,
          launchHelper: async () => {
            launched = true
          },
        }),
      )
      const checked = await manager.check(manager.getState().operationToken)
      await assert.rejects(() => manager.install(checked.operationToken), isUpdateError('tasks_running'))
      assert.equal(launched, false)
      assert.equal(manager.getState().state, 'available')
    } finally {
      await cleanup(root)
    }
  })

  test('下载大小或 SHA-256 与清单不符时拒绝并支持重试', async () => {
    const root = await makeTempDir('app-update-mismatch')
    try {
      await mkdir(join(root, 'install'), { recursive: true })
      await mkdir(join(root, 'data'), { recursive: true })
      const tgz = join(root, 'agentdeck-0.8.1.tgz')
      await writeTgz(tgz, appPackageEntries('0.8.1'))
      const archive = await readFile(tgz)

      for (const mismatch of ['size', 'checksum'] as const) {
        const fetchImpl: typeof fetch = async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          const feed = signedReleaseResponse(
            url,
            createSignedReleaseFeed(
              '0.8.1',
              mismatch === 'checksum'
                ? 'f'.repeat(64)
                : createHash('sha256').update(archive).digest('hex'),
              mismatch === 'size' ? archive.byteLength + 1 : archive.byteLength,
            ),
          )
          return feed ?? new Response(archive, { status: 200 })
        }
        const manager = new AppUpdateManager(managerConfig(root, { fetchImpl }))
        const checked = await manager.check(manager.getState().operationToken)
        await assert.rejects(
          () => manager.install(checked.operationToken),
          isUpdateError(mismatch === 'size' ? 'size_mismatch' : 'checksum_mismatch'),
        )
        const failed = manager.getState()
        assert.equal(failed.state, 'available')
        assert.equal(failed.error?.code, mismatch === 'size' ? 'size_mismatch' : 'checksum_mismatch')
      }
    } finally {
      await cleanup(root)
    }
  })

  test('安装根识别只看包名；源码工作区不提供应用内更新', async () => {
    const root = await makeTempDir('app-update-layout')
    try {
      const installed = join(root, 'installed')
      await mkdir(join(installed, 'dist'), { recursive: true })
      await writeFile(
        join(installed, 'package.json'),
        JSON.stringify({ name: 'agentdeck', version: '0.8.0' }),
      )
      await writeFile(join(installed, 'dist/agentdeck.mjs'), '')
      assert.deepEqual(detectInstallLayout(pathToFileURL(join(installed, 'dist/agentdeck.mjs')).href), {
        mode: 'installed',
        installRoot: installed,
      })

      await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n')
      const source = join(root, 'apps/daemon/src')
      await mkdir(source, { recursive: true })
      assert.deepEqual(detectInstallLayout(pathToFileURL(join(source, 'cli.ts')).href), {
        mode: 'development',
        installRoot: null,
      })
    } finally {
      await cleanup(root)
    }
  })
})
