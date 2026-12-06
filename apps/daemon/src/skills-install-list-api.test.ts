import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { DEFAULT_SKILL_LIST_URL, SKILL_LIST_SCHEMA } from './skill-list.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * `GET /api/skills/install-list`（本地安装清单接口）。
 *
 * ★★ D460（数据从主代码分离）：清单**缺省从 GitHub 取**（本仓库的
 *   `data/catalog/skills.json`），所以这个测试**必须注入假 fetch**——测试里绝不许
 *   真连网（NFR-T-01）。假 fetch 返回仓库里那份真文件的内容，于是"缺省来源"这条
 *   判据仍然在量真东西：**默认地址对不对、拿到的内容能不能解析**。
 *
 * 覆盖五件事：**缺省来源（URL + 内容）**、**一个 daemon 只取一次 / `?refresh=1` 重取**、
 * **取不到 ⇒ 明确报错（不是空表）**、**`--skills-catalog` 覆盖生效**、**清单坏掉 ⇒ 报错**。
 */

async function withDaemon<T>(
  fn: (url: string) => Promise<T>,
  opts: { skillListPath?: string; fetchImpl?: typeof fetch } = {},
): Promise<T> {
  const dir = await makeTempDir('install-list-api')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    workRoot: join(dir, 'work'),
    ...(opts.skillListPath ? { skillListPath: opts.skillListPath } : {}),
    // ★ D460：缺省来源是网络地址 ⇒ 一律注入假 fetch（测试绝不真连网）
    skillListFetch: opts.fetchImpl ?? fakeCatalogFetch(),
    backend: {
      key: 'claude',
      protocol: 'stream-json',
      rejectDetectable: true,
      async probe() {
        return { available: false, command: 'claude', cliVersion: null }
      },
      async execute() {
        throw new Error('这个测试不该执行任何 run')
      },
    } as never,
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    return await fn(d.url)
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

interface Entry {
  name: string
  source: { kind: 'url' | 'path'; value: string }
}

async function getList(url: string): Promise<{ status: number; entries: Entry[]; skipped: unknown[] }> {
  const res = await fetch(`${url}/api/skills/install-list`)
  const body = (await res.json()) as { entries?: Entry[]; skipped?: unknown[] }
  return { status: res.status, entries: body.entries ?? [], skipped: body.skipped ?? [] }
}

/**
 * 假 fetch：把仓库里那份**真清单**当远端内容返回，并记下被调了几次、用的什么地址。
 *
 * 为什么读真文件而不是手写一份小 JSON：这条要量的正是"默认地址 + 真实内容能不能解析"。
 * 手写一份的话，清单里哪天出现格式问题（比如 D456 的 `categories`）这里也发现不了。
 */
function fakeCatalogFetch(options: { body?: string; status?: number } = {}): typeof fetch {
  const body =
    options.body ??
    readFileSync(join(import.meta.dirname, '..', '..', '..', 'data', 'catalog', 'skills.json'), 'utf8')
  const calls: string[] = []
  const impl = (async (input: string | URL | Request) => {
    calls.push(String(input))
    return new Response(body, {
      status: options.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  // 把调用记录挂在函数上，测试里断言"取了几次、走的哪个地址"
  ;(impl as unknown as { calls: string[] }).calls = calls
  return impl
}

describe('★ 本地安装清单接口', () => {
  test('缺省：从 GitHub 取仓库那份清单，条目能解析出来（D460）', async () => {
    const fake = fakeCatalogFetch()
    await withDaemon(
      async (url) => {
        const { status, entries } = await getList(url)
        assert.equal(status, 200)
        assert.ok(entries.length > 0, '清单不该是空的')
        for (const e of entries) {
          assert.ok(e.name, '每条都要有 daemon 算出来的 name')
          assert.ok(['url', 'path'].includes(e.source.kind))
          assert.ok(e.source.value, '每条都要有一个来源值')
        }
        // 默认地址就是仓库那份数据的 raw 地址（换数据源可 --skills-catalog）
        assert.deepEqual(
          (fake as unknown as { calls: string[] }).calls,
          [DEFAULT_SKILL_LIST_URL],
          '缺省应当去取 data/catalog/skills.json 的 raw 地址',
        )
      },
      { fetchImpl: fake },
    )
  })

  test('★★ 一个 daemon 只取一次；`?refresh=1` 才重取（D460：进页取一次 + 刷新按钮）', async () => {
    const fake = fakeCatalogFetch()
    await withDaemon(
      async (url) => {
        const calls = (fake as unknown as { calls: string[] }).calls
        await getList(url)
        await getList(url)
        await getList(url)
        assert.equal(calls.length, 1, '没点刷新就不该重复取（使用者：切页签不取）')
        await fetch(`${url}/api/skills/install-list?refresh=1`)
        assert.equal(calls.length, 2, '点了刷新才再取一次')
      },
      { fetchImpl: fake },
    )
  })

  test('★★ 取不到 ⇒ 明确报错（不是空表）：地址在错误里、并提示换源', async () => {
    const fake = fakeCatalogFetch({ status: 404 })
    await withDaemon(
      async (url) => {
        const res = await fetch(`${url}/api/skills/install-list`)
        assert.equal(res.status, 500)
        const text = await res.text()
        assert.match(text, /清单取不到/)
        assert.match(text, /data\/catalog\/skills\.json/, '要说出取的是哪个地址')
      },
      { fetchImpl: fake },
    )
  })

  test('★ `--skills-catalog` 覆盖生效：返回的是指定的那份', async () => {
    const dir = await makeTempDir('install-list-override')
    try {
      const manifest = join(dir, 'custom.json')
      await writeFile(
        manifest,
        JSON.stringify({
          schema: SKILL_LIST_SCHEMA,
          items: [{ name: '自定', url: 'https://github.com/acme/custom-skill' }],
        }),
        'utf8',
      )
      await withDaemon(
        async (url) => {
          const { entries } = await getList(url)
          assert.deepEqual(entries.map((e) => e.name), ['custom-skill'])
        },
        { skillListPath: manifest },
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 清单本身坏掉 ⇒ 明确报错（500），而不是回一张空表', async () => {
    const dir = await makeTempDir('install-list-broken')
    try {
      const manifest = join(dir, 'broken.json')
      await writeFile(manifest, '{ 这不是 json', 'utf8')
      await withDaemon(
        async (url) => {
          const res = await fetch(`${url}/api/skills/install-list`)
          assert.equal(res.status, 500, '"清单读不了"不该被显示成"清单是空的"')
        },
        { skillListPath: manifest },
      )
    } finally {
      await cleanup(dir)
    }
  })
})
