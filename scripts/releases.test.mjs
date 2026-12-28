import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  applyReleaseDeletionPlan,
  deleteGithubRelease,
  fetchLatestRelease,
  listGithubReleases,
  parseReleasesArgs,
  planReleasePrune,
} from './releases.mjs'

function release(version, options = {}) {
  return {
    id: options.id ?? `${version}-id`,
    tag_name: `v${version}`,
    draft: options.draft ?? false,
    prerelease: options.prerelease ?? version.includes('-'),
    published_at: options.publishedAt ?? '2026-01-01T00:00:00Z',
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('releases 参数与保留策略', () => {
  test('默认保留 10 个正式版和 3 个预发布版；prune 默认只预览', () => {
    assert.deepEqual(parseReleasesArgs(['list']), {
      command: 'list',
      keepStable: 10,
      keepPrerelease: 3,
      apply: false,
      keepTags: false,
      help: false,
    })
    const prune = parseReleasesArgs(['prune', '--apply', '--keep-stable=6', '--keep-prerelease', '2', '--keep-tags'])
    assert.equal(prune.apply, true)
    assert.equal(prune.keepStable, 6)
    assert.equal(prune.keepPrerelease, 2)
    assert.equal(prune.keepTags, true)
  })

  test('数量必须合法，list 不允许删除开关，未知参数报错', () => {
    assert.throws(() => parseReleasesArgs(['prune', '--keep-stable', '0']), /至少是 1/)
    assert.throws(() => parseReleasesArgs(['prune', '--keep-prerelease', '-1']), /非负整数/)
    assert.throws(() => parseReleasesArgs(['list', '--apply']), /list 只查看/)
    assert.throws(() => parseReleasesArgs(['rm']), /不认识的子命令/)
  })

  test('正式版与预发布版分别保留，草稿和非版本 tag 永不进入删除清单', () => {
    const releases = [
      ...Array.from({ length: 12 }, (_, index) => release(`0.${index + 1}.0`, { id: `s-${index + 1}` })),
      ...Array.from({ length: 5 }, (_, index) => release(`1.0.0-rc.${index + 1}`, { id: `p-${index + 1}` })),
      release('0.9.0', { id: 'draft', draft: true }),
      { id: 'other', tag_name: 'nightly', draft: false, prerelease: false, published_at: null },
    ]
    const plan = planReleasePrune(releases, {
      keepStable: 10,
      keepPrerelease: 3,
      latestTag: 'v0.12.0',
    })
    assert.deepEqual(plan.stableKept.map((item) => item.version), [
      '0.12.0', '0.11.0', '0.10.0', '0.9.0', '0.8.0',
      '0.7.0', '0.6.0', '0.5.0', '0.4.0', '0.3.0',
    ])
    assert.deepEqual(plan.prereleaseKept.map((item) => item.version), [
      '1.0.0-rc.5', '1.0.0-rc.4', '1.0.0-rc.3',
    ])
    assert.deepEqual(plan.delete.map((item) => item.tag), [
      'v0.1.0', 'v0.2.0', 'v1.0.0-rc.1', 'v1.0.0-rc.2',
    ])
    assert.deepEqual(plan.ignored.map((item) => item.reason), ['draft', 'non-version'])
  })

  test('GitHub 的 latest 指针即使不在语义版本前 N 名也永远保留', () => {
    const releases = [
      release('0.1.0', { id: 'hotfix-latest' }),
      release('0.2.0', { id: 'newer-semver' }),
      release('0.3.0-rc.1', { id: 'candidate', prerelease: true }),
    ]
    const plan = planReleasePrune(releases, {
      keepStable: 1,
      keepPrerelease: 0,
      latestTag: 'v0.1.0',
    })
    assert.equal(plan.protectedLatest.id, 'hotfix-latest')
    assert.deepEqual(plan.stableKept.map((item) => item.tag), ['v0.2.0', 'v0.1.0'])
    assert.deepEqual(plan.delete.map((item) => item.tag), ['v0.3.0-rc.1'])
  })
})

describe('GitHub API 读写边界', () => {
  test('列表分页；有令牌时发送 Bearer，无令牌时仍可匿名读取', async () => {
    const pageOne = Array.from({ length: 100 }, (_, index) => release(`0.${index + 1}.0`, { id: String(index + 1) }))
    const pageTwo = [release('0.101.0', { id: '101' })]
    const seen = []
    const fetchImpl = async (url, init) => {
      seen.push({ url, headers: init.headers })
      return jsonResponse(url.includes('&page=1') ? pageOne : pageTwo)
    }
    const releases = await listGithubReleases({ token: 'secret', fetchImpl })
    assert.equal(releases.length, 101)
    assert.equal(seen[0].headers.authorization, 'Bearer secret')

    await listGithubReleases({
      fetchImpl: async (url, init) => {
        assert.ok(url.startsWith('https://api.github.com/'))
        assert.equal(init.headers.authorization, undefined)
        return jsonResponse([])
      },
    })
  })

  test('没有正式版时 latest 的 404 视为空，而不是管理命令崩溃', async () => {
    const latest = await fetchLatestRelease({ fetchImpl: async () => new Response('', { status: 404 }) })
    assert.equal(latest, null)
  })

  test('临时 5xx 与连接中断会自动重试，重试期间每次都有独立请求', async () => {
    const sleeps = []
    let retries = 0
    let calls = 0
    const latest = await fetchLatestRelease({
      fetchImpl: async () => {
        calls += 1
        if (calls === 1) return new Response('', { status: 503 })
        if (calls === 2) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
        return jsonResponse(release('0.9.20'))
      },
      retryOptions: {
        maxAttempts: 4,
        baseDelayMs: 10,
        maxDelayMs: 100,
        random: () => 0,
        sleep: async (delayMs) => sleeps.push(delayMs),
        onRetry: () => {
          retries += 1
        },
      },
    })
    assert.equal(latest.tag_name, 'v0.9.20')
    assert.equal(calls, 3)
    assert.equal(retries, 2)
    assert.deepEqual(sleeps, [10, 20])
  })

  test('认证错误是确定性失败，不重试也不等待', async () => {
    let calls = 0
    let retries = 0
    await assert.rejects(
      fetchLatestRelease({
        fetchImpl: async () => {
          calls += 1
          return new Response('', { status: 401 })
        },
        retryOptions: {
          maxAttempts: 5,
          onRetry: () => {
            retries += 1
          },
          sleep: async () => {},
        },
      }),
      /HTTP 401/,
    )
    assert.equal(calls, 1)
    assert.equal(retries, 0)
  })

  test('删除先删 Release 再删远端 tag；任何一步失败都上报', async () => {
    const calls = []
    await deleteGithubRelease({
      id: '42',
      tag: 'v0.1.0',
      token: 'secret',
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method, auth: init.headers.authorization })
        return new Response(null, { status: 204 })
      },
    })
    assert.deepEqual(calls.map((call) => call.method), ['DELETE', 'DELETE'])
    assert.match(calls[0].url, /\/releases\/42$/)
    assert.match(calls[1].url, /\/git\/refs\/tags\/v0\.1\.0$/)
    assert.ok(calls.every((call) => call.auth === 'Bearer secret'))

    await assert.rejects(
      deleteGithubRelease({
        id: '42',
        tag: 'v0.1.0',
        token: 'secret',
        fetchImpl: async (url) => {
          if (url.includes('/releases/')) return new Response(null, { status: 204 })
          return new Response(null, { status: 403 })
        },
      }),
      /Release v0\.1\.0 已删除，但 tag 删除失败/,
    )
  })

  test('删除是幂等操作：5xx 后重试，服务端已删除时的 404 也算成功', async () => {
    const statuses = [503, 204, 502, 204]
    const calls = []
    await deleteGithubRelease({
      id: '42',
      tag: 'v0.1.0',
      token: 'secret',
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method })
        return new Response(null, { status: statuses.shift() })
      },
      retryOptions: {
        maxAttempts: 3,
        baseDelayMs: 1,
        maxDelayMs: 1,
        random: () => 0,
        sleep: async () => {},
      },
    })
    assert.equal(calls.length, 4)
    assert.ok(calls.every((call) => call.method === 'DELETE'))
  })

  test('删除计划逐项执行；一项失败不会阻止其余项，也不会碰保留项', async () => {
    const plan = planReleasePrune(
      [release('0.1.0', { id: 'old' }), release('0.2.0', { id: 'keep' })],
      { keepStable: 1, keepPrerelease: 0 },
    )
    const attempted = []
    const result = await applyReleaseDeletionPlan(plan, async (item) => {
      attempted.push(item.id)
      if (item.id === 'old') throw new Error('simulated')
    })
    assert.deepEqual(attempted, ['old'])
    assert.equal(result.deleted.length, 0)
    assert.equal(result.failed.length, 1)
  })
})
