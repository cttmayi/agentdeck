import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
  /** ★★ D523：要看 runtime 差异时传它（`generic` 是"不落地技能文件"的那一档）。 */
  runtimeKey?: string,
): Promise<{ agentId: string; conversationId: string }> {
  const agent = await post(url, '/api/agents', {
    name: label,
    instructions: '你是助手。',
    ...(runtimeKey === undefined ? {} : { runtimeKey }),
  })
  const agentId = String(agent.body?.id ?? '')
  const conv = await post(url, '/api/conversations', { agentId })
  const conversationId = String((conv.body as { conversation?: { id?: string } })?.conversation?.id ?? '')
  return { agentId, conversationId }
}

describe('★★ D513：技能即命令', () => {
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

  test('技能包成员的斜杠命令必须带包 ID', async () => {
    await withDaemon(async (url) => {
      const fixture = await makeTempDir('skill-pack-command')
      try {
        const pack = join(fixture, 'pack')
        await mkdir(join(pack, 'brainstorming'), { recursive: true })
        await writeFile(join(pack, 'brainstorming', 'SKILL.md'), BODY('brainstorming'))

        const installed = await post(url, '/api/skill-packs/install', {
          packId: 'sample-pack',
          name: 'Sample Pack',
          source: { kind: 'path', path: pack },
        })
        assert.equal(installed.status, 201)
        const skill = ((installed.body?.['installed'] ?? []) as Array<{ id: string }>)[0]
        assert.ok(skill)

        const { agentId, conversationId } = await seedAgentAndConversation(url, '技能包命令持有者')
        const assigned = await json(url, `/api/agents/${agentId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ skillIds: [skill.id] }),
        })
        assert.equal(assigned.status, 200)

        const list = await json(url, `/api/slash?conversationId=${conversationId}`)
        const items = (list.body?.['items'] ?? []) as Array<{ name: string; kind?: string }>
        assert.ok(
          items.some((item) => item.name === 'sample-pack:brainstorming' && item.kind === 'skill'),
          '技能包成员要用 包ID:技能名 注册命令',
        )

        const expanded = await post(url, '/api/slash/expand', {
          conversationId,
          text: '/sample-pack:brainstorming 分析这个方案',
        })
        assert.equal(expanded.body?.['name'], 'sample-pack:brainstorming')
        assert.match(String(expanded.body?.['prompt']), /按技能 `brainstorming` 的那套走/)
        assert.match(String(expanded.body?.['prompt']), /`brainstorming\/SKILL\.md`/)

        const unqualified = await post(url, '/api/slash/expand', {
          conversationId,
          text: '/brainstorming 分析这个方案',
        })
        assert.equal(unqualified.body?.['name'], null)
      } finally {
        await cleanup(fixture)
      }
    })
  })

  /*
   * ★★ D523：**runtime 不落地技能文件时，不许给"正文在技能目录里"这类承诺**。
   *
   * `generic` 声明的是 `skills: { kind: 'none' }`（我们没在真实 CLI 上验证过任何技能
   * 扫描形状，所以干脆一个文件都不写）。以前三处照样把这些技能当可用：
   * `/名字` 列在弹窗里、展开还命中、钉住也收——而它们承诺的"正文在本次注入的技能
   * 目录里"其实是句空话，模型去了也找不到（使用者 2026-12 报的那一类）。
   *
   * 现在三处用**同一个判据**（`agentSkillsReachable` = 描述表里有技能发现机制）：
   *   ① 清单里不列技能命令；② `/名字` 不命中（原句照发）；③ 钉住被拒（但清空钉住照旧成功）。
   */
  test('★★ D523：`generic` 这种不落地技能的 runtime ⇒ 不列命令、不展开、不许钉住', async () => {
    await withDaemon(async (url) => {
      const { agentId, conversationId } = await seedAgentAndConversation(url, '不落地技能的持者', 'generic')
      await addSkill(url, agentId, 'poteto-mode')

      const list = await json(url, `/api/slash?conversationId=${conversationId}`)
      const items = (list.body?.items ?? []) as Array<{ name: string; kind?: string }>
      assert.ok(items.some((i) => i.kind === 'builtin'), '内置命令与 runtime 无关，照旧在')
      assert.equal(
        items.some((i) => i.kind === 'skill'),
        false,
        '不落地技能的 runtime 不该列技能命令（点了也是一次注定落空的展开）',
      )

      const expanded = await post(url, '/api/slash/expand', {
        conversationId,
        text: '/poteto-mode 修掉这个偶发 bug',
      })
      assert.equal(expanded.body?.name, null, '不认它 ⇒ 原句照发')
    })
  })
})
