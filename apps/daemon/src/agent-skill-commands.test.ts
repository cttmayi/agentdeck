import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/*
 * ★★ D513：智能体自带的技能**怎么用起来**。
 *
 * 三件事必须一起对，少一件都会变成"看起来有、其实没用"：
 *   ① `/技能名 任务` 是命令（点名叫它，余下原文照旧）；
 *   ② **没有**这条技能的智能体不该列出它的命令（列了就是一次注定失败的发送）；
 *   ③ 钉住（常驻）只收这个执行者真的带着的技能名。
 *
 * ⚠️ D515：装包 / 检查更新那两个入口已经撤掉（界面与命令行都不要——让 AI 生成或手工
 *   放文件就够），所以夹具改成直接用 `PUT /api/agents/:id/skills/:名字` 写一条技能，
 *   那才是这条路的基本动作（技能生成者/采纳一直在用它）。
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

/**
 * ⚠️ D515：装包接口已经撤掉（界面与命令行都不要），所以夹具改成**直接写一条独有技能**
 * ——那才是这条路的基本动作（`PUT /api/agents/:id/skills/:名字`，技能生成者/采纳也在用）。
 */
async function addSkill(url: string, agentId: string, name: string): Promise<void> {
  await fetch(`${url}/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: BODY(name) }),
  })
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
      {
        const { agentId, conversationId } = await seedAgentAndConversation(url)
        assert.notEqual(conversationId, '')
        await addSkill(url, agentId, 'poteto-mode')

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
        /*
         * ★★ D522：**正文不进这条消息**。
         *
         * 试过内联（学 Claude Code），实测发现这条消息就是使用者那一轮的话
         * （`ChatTurn` 存它、气泡显示它）：16 KB 的技能正文会变成"用户消息"，
         * 而且正文收尾句紧挨着使用者的任务、边界是糊的。所以正文与"读完整再动手"
         * 的纪律归**第一句话**（`{{skillRoot}}` + 模版那句，见 `first-sentence.ts`），
         * 这里反过来钉住"别再塞回来"：夹具正文是「正文」两个字，它不许出现在展开结果里。
         */
        assert.match(
          String(expanded.body?.prompt),
          /先把它的正文 `poteto-mode\/SKILL\.md` 完整读完/,
          '只点名 + 指到那一份正文',
        )
        assert.match(String(expanded.body?.prompt), /\n\n任务：修掉这个偶发 bug/, '余下原文带「任务：」标签')
        assert.equal(
          String(expanded.body?.prompt).includes('\n正文\n'),
          false,
          '技能正文不进这条消息（它是使用者的话）',
        )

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
      }
    })
  })

  test('★★ 常驻：只收执行者真的带着的技能名；写进去之后读得回来', async () => {
    await withDaemon(async (url) => {
      {
        const { agentId, conversationId } = await seedAgentAndConversation(url)
        await addSkill(url, agentId, 'poteto-mode')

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
      }
    })
  })

})
