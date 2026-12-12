import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/*
 * ★★ D513（第三、四步）：装进智能体的技能包**怎么用起来**。
 *
 * 三件事必须一起对，少一件都会变成"看起来有、其实没用"：
 *   ① `/技能名 任务` 是命令（点名叫它，余下原文照旧）；
 *   ② **没有**这条技能的智能体不该列出它的命令（列了就是一次注定失败的发送）；
 *   ③ 钉住（常驻）只收这个执行者真的带着的技能名，且更新的判断方式能说出"变了没有"。
 */
async function withDaemon<T>(fn: (url: string) => Promise<T>): Promise<T> {
  const dir = await makeTempDir('skill-commands')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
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
    installVendorSkills: false,
  })
  try {
    return await fn(d.url)
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

const json = async (url: string, path: string, init?: RequestInit) => {
  const res = await fetch(`${url}${path}`, init)
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null }
}
const post = (url: string, path: string, payload: unknown) =>
  json(url, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })

const BODY = (name: string): string => `---\nname: ${name}\ndescription: ${name} 的说明\n---\n正文\n`

async function makePackage(parent: string, version = '1.0.0'): Promise<string> {
  const root = join(parent, 'pkg')
  await mkdir(join(root, 'skills', 'poteto-mode'), { recursive: true })
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ name: 'pstack-like', version }))
  await writeFile(join(root, 'skills', 'poteto-mode', 'SKILL.md'), BODY('poteto-mode'))
  return root
}

/** 新建智能体 + 一个对话（对话的执行者就是它）。 */
async function seedAgentAndConversation(
  url: string,
  /** ⚠️ 名字必须不同：同名的智能体建不出来（那条规则是刻意的），于是第二个对话也建不出来。 */
  label = '命令持有者',
): Promise<{ agentId: string; conversationId: string }> {
  const agent = await post(url, '/api/agents', { name: label, instructions: '你是助手。' })
  const agentId = String(agent.body?.id ?? '')
  const conv = await post(url, '/api/conversations', { agentId })
  const conversationId = String((conv.body as { conversation?: { id?: string } })?.conversation?.id ?? '')
  return { agentId, conversationId }
}

describe('★★ D513：技能即命令 + 常驻 + 更新检查', () => {
  test('★★ 装了技能 ⇒ 清单里有它；`/技能名 任务` 展开成"点名 + 余下原文"', async () => {
    await withDaemon(async (url) => {
      const src = await makeTempDir('cmd-src')
      try {
        const pkg = await makePackage(src)
        const { agentId, conversationId } = await seedAgentAndConversation(url)
        assert.notEqual(conversationId, '')
        await post(url, `/api/agents/${agentId}/skills/install`, { path: pkg })

        const list = await json(url, `/api/slash?conversationId=${conversationId}`)
        const items = (list.body?.items ?? []) as Array<{ name: string; kind?: string }>
        assert.ok(items.some((i) => i.kind === 'builtin'), '内置命令照旧在')
        assert.ok(items.some((i) => i.name === 'poteto-mode' && i.kind === 'skill'), '技能也在清单里')

        const expanded = await post(url, '/api/slash/expand', {
          conversationId,
          text: '/poteto-mode 修掉这个偶发 bug',
        })
        assert.equal(expanded.body?.name, 'poteto-mode')
        assert.match(String(expanded.body?.prompt), /按技能 `poteto-mode` 的那套走/)
        assert.match(String(expanded.body?.prompt), /修掉这个偶发 bug/, '余下的话原样接回去')

        // 没有这条技能的对话：清单里没有它，展开也不命中（原样发送）
        const other = await seedAgentAndConversation(url, '没带技能的持有者')
        const list2 = await json(url, `/api/slash?conversationId=${other.conversationId}`)
        assert.equal(
          ((list2.body?.items ?? []) as Array<{ name: string }>).some((i) => i.name === 'poteto-mode'),
          false,
          '没带这条技能的执行者不该看到它的命令',
        )
        const miss = await post(url, '/api/slash/expand', {
          conversationId: other.conversationId,
          text: '/poteto-mode x',
        })
        assert.equal(miss.body?.name, null, '不命中 ⇒ 原样发送')
      } finally {
        await cleanup(src)
      }
    })
  })

  test('★★ 常驻：只收执行者真的带着的技能名；写进去之后读得回来', async () => {
    await withDaemon(async (url) => {
      const src = await makeTempDir('pin-src')
      try {
        const pkg = await makePackage(src)
        const { agentId, conversationId } = await seedAgentAndConversation(url)
        await post(url, `/api/agents/${agentId}/skills/install`, { path: pkg })

        const bad = await json(url, `/api/conversations/${conversationId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pinnedSkills: ['不存在的技能'] }),
        })
        assert.equal(bad.status, 400, '写一条它没有的技能必须拒（否则每轮都点名一个不存在的东西）')
        assert.equal(bad.body?.code, 'unknown_skill')

        const ok = await json(url, `/api/conversations/${conversationId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pinnedSkills: ['poteto-mode'] }),
        })
        assert.equal(ok.status, 200)
        assert.deepEqual((ok.body as { pinnedSkills?: string[] })?.pinnedSkills ?? [], ['poteto-mode'])
      } finally {
        await cleanup(src)
      }
    })
  })

  test('★★ 检查更新：刚装完是"最新"；改了源头内容 ⇒ 说出改了几条；源头没了 ⇒ 如实报', async () => {
    await withDaemon(async (url) => {
      const src = await makeTempDir('upd-src')
      try {
        const pkg = await makePackage(src)
        const { agentId } = await seedAgentAndConversation(url)
        await post(url, `/api/agents/${agentId}/skills/install`, { path: pkg })

        const first = await post(url, `/api/agents/${agentId}/skills/check-update`, {})
        assert.equal(first.status, 200)
        assert.equal(first.body?.upToDate, true, '刚装完必须是最新')

        // 上游改了内容（版本号没动——这正是只比版本号会漏掉的情况）
        await writeFile(join(pkg, 'skills', 'poteto-mode', 'SKILL.md'), BODY('poteto-mode') + '多出来的一段\n')
        const second = await post(url, `/api/agents/${agentId}/skills/check-update`, {})
        assert.equal(second.body?.upToDate, false)
        assert.deepEqual(second.body?.changed, ['poteto-mode'])

        // 源头被挪走 ⇒ 明说"读不到来源"，不报"已是最新"
        const gone = await post(url, '/api/agents/' + agentId + '/skills/check-update', {
          path: join(src, 'nowhere'),
        })
        assert.equal(gone.status, 400)
        assert.equal(gone.body?.code, 'source_gone')
      } finally {
        await cleanup(src)
      }
    })
  })
})
