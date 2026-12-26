import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { get } from 'svelte/store'
import { ApiError } from './api.ts'
import {
  adoptCandidate,
  hasBlockingProblem,
  type AdoptEndpoint,
  type AdoptRequest,
} from './adopt.ts'
import { agents, skills } from './stores.ts'
import { scheduleList } from './schedules.ts'
import { workflowList as workflows } from './workflows.ts'

/*
 * ★★ D327：三个 `adopt()` 原先是三份几乎逐字相同的代码，只有**同名策略**不同。
 * 抽出来之后，最值得钉的就是这一段：**同名要能分出两种**，而且成功/失败的结果形状
 * 让调用方不用再判断错误类型。这里用注入的假 request（不碰 fetch，NFR-T-01 同一条纪律）。
 */

/** 造一个假的"发请求"：按调用记录路径与 body，返回给定结果或抛出给定错误。 */
function fakeRequest(outcome: { ok: unknown } | { error: Error }): {
  request: AdoptRequest
  calls: { path: string; body: unknown }[]
} {
  const calls: { path: string; body: unknown }[] = []
  const request: AdoptRequest = async (path, init) => {
    calls.push({ path, body: JSON.parse(init.body) })
    if ('error' in outcome) throw outcome.error
    return outcome.ok
  }
  return { request, calls }
}

const conflictBody = (code: string, existingId: string) => ({
  code,
  existing: { id: existingId, name: '同名的那条' },
})

const okJson = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

/** 临时顶替 `fetch`，跑完恢复——单测不联网（NFR-T-01 同一条纪律）。 */
async function withFetch<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = impl
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

/** 入库成功会自动重拉列表；这些只关心请求形状的用例给它一份空列表。 */
const emptyStores = (async () => okJson({})) as typeof fetch

describe('候选入库的那一下（三张卡片共用的那一段）', () => {
  test('成功：路径按对话 + 端点拼、body 只有 dir（不重复带上覆盖字段）', async () => {
    await withFetch(emptyStores, async () => {
      const { request, calls } = fakeRequest({ ok: { skill: { id: 'S1', name: 'weekly' } } })
      const out = await adoptCandidate<{ skill: { id: string; name: string } }>({
        conversationId: 'C1',
        endpoint: 'skill-adopt',
        dir: 'weekly',
        request,
      })
      assert.deepEqual(calls, [
        { path: '/api/conversations/C1/skill-adopt', body: { dir: 'weekly' } },
      ])
      assert.equal(out.ok, true)
      assert.equal(out.ok && out.body.skill.id, 'S1')
    })
  })

  test('覆盖：带上 `overwrite: true` 与确认过的那条 id', async () => {
    await withFetch(emptyStores, async () => {
      const { request, calls } = fakeRequest({ ok: { workflow: { id: 'W2' } } })
      await adoptCandidate({
        conversationId: 'C 9',
        endpoint: 'workflow-adopt',
        dir: 'pipeline',
        overwriteId: 'W1',
        request,
      })
      // 对话 id 要 encode（它在路径里）
      assert.equal(calls[0]?.path, '/api/conversations/C%209/workflow-adopt')
      assert.deepEqual(calls[0]?.body, { dir: 'pipeline', overwrite: true, existingId: 'W1' })
    })
  })

  test('409「装的东西同名」：把码与那条 id 原样抬出来（调用方据此只显示原话、不问人）', async () => {
    const { request } = fakeRequest({
      error: new ApiError('库里已有一条从远端装的同名技能', 409, conflictBody('skill_name_installed', 'S9')),
    })
    const out = await adoptCandidate({
      conversationId: 'C1',
      endpoint: 'skill-adopt',
      dir: 'x',
      request,
    })
    assert.equal(out.ok, false)
    assert.equal(!out.ok && out.code, 'skill_name_installed')
    assert.equal(!out.ok && out.existingId, 'S9')
    assert.equal(!out.ok && out.status, 409)
    assert.equal(!out.ok && out.message, '库里已有一条从远端装的同名技能')
  })

  test('400 机械定检：逐项问题原样保留，界面不用再拆一长段话', async () => {
    const items = [
      {
        kind: 'referenced_file',
        target: 'templates/post.html',
        status: 'fail' as const,
        detail: 'SKILL.md:26 引用了这个文件，但技能包里没有它。',
      },
    ]
    const { request } = fakeRequest({
      error: new ApiError(
        '机械定检没过（1 项），这些都是确定性问题，改好再入库：templates/post.html：缺少文件',
        400,
        { code: 'exec_check_failed', items },
      ),
    })
    const out = await adoptCandidate({
      conversationId: 'C1',
      endpoint: 'skill-adopt',
      dir: 'html-article',
      request,
    })
    assert.equal(out.ok, false)
    assert.equal(!out.ok && out.code, 'exec_check_failed')
    assert.deepEqual(!out.ok && out.items, items)
  })

  test('409「自己造的同名」：同样是 409，但码不同——两种情形分得开', async () => {
    const { request } = fakeRequest({
      error: new ApiError('同名', 409, conflictBody('skill_name_taken', 'S7')),
    })
    const out = await adoptCandidate({
      conversationId: 'C1',
      endpoint: 'skill-adopt',
      dir: 'x',
      request,
    })
    assert.equal(!out.ok && out.code, 'skill_name_taken')
    assert.equal(!out.ok && out.existingId, 'S7')
  })

  test('校验不过 / 服务端出错：照原话，且没有码与 id（调用方只会显示一句）', async () => {
    const { request } = fakeRequest({ error: new ApiError('缺 instructions.md', 400, { code: null }) })
    const out = await adoptCandidate({
      conversationId: 'C1',
      endpoint: 'agent-adopt',
      dir: 'x',
      request,
    })
    assert.equal(!out.ok && out.status, 400)
    assert.equal(!out.ok && out.code, '')
    assert.equal(!out.ok && out.existingId, '')
    assert.equal(!out.ok && out.message, '缺 instructions.md')
  })

  test('不是 ApiError 的意外（网络断了之类）：也收成同一形状，不让调用方 catch', async () => {
    const { request } = fakeRequest({ error: new TypeError('Failed to fetch') })
    const out = await adoptCandidate({
      conversationId: 'C1',
      endpoint: 'agent-adopt',
      dir: 'x',
      request,
    })
    assert.equal(out.ok, false)
    assert.equal(!out.ok && out.status, null)
    assert.equal(!out.ok && out.message, 'Failed to fetch')
  })
})

describe('★ 写动作成功后的列表重拉（operations-discipline §8.6）', () => {
  const cases: Array<{
    endpoint: AdoptEndpoint
    getPath: string
    payload: unknown
    postBody: unknown
    newId: string
    read: () => readonly { id: string }[]
  }> = [
    {
      endpoint: 'agent-adopt',
      getPath: '/api/agents',
      payload: { agents: [{ id: 'A-NEW', name: '新智能体' }], defaultAgentId: 'A-NEW' },
      postBody: { agent: { id: 'A-NEW' } },
      newId: 'A-NEW',
      read: () => get(agents),
    },
    {
      endpoint: 'workflow-adopt',
      getPath: '/api/workflows',
      payload: { items: [{ id: 'W-NEW', name: '新编排' }] },
      postBody: { workflow: { id: 'W-NEW' } },
      newId: 'W-NEW',
      read: () => get(workflows),
    },
    {
      endpoint: 'skill-adopt',
      getPath: '/api/skills',
      payload: { skills: [{ id: 'S-NEW', name: '新技能' }] },
      postBody: { skill: { id: 'S-NEW' } },
      newId: 'S-NEW',
      read: () => get(skills),
    },
    {
      endpoint: 'trigger-adopt',
      getPath: '/api/triggers',
      payload: { items: [{ id: 'T-NEW', name: '新触发器' }] },
      postBody: { schedule: { id: 'T-NEW' } },
      newId: 'T-NEW',
      read: () => get(scheduleList).data,
    },
  ]

  for (const one of cases) {
    test(`${one.endpoint} ⇒ 成功后 GET ${one.getPath}，列表里有新那条`, async () => {
      const calls: string[] = []
      const fetchFor = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        calls.push(`${init?.method ?? 'GET'} ${path}`)
        return okJson(path === one.getPath ? one.payload : one.postBody)
      }) as typeof fetch
      await withFetch(fetchFor, async () => {
        const out = await adoptCandidate({
          conversationId: 'C1',
          endpoint: one.endpoint,
          dir: 'x',
        })
        assert.equal(out.ok, true)
        assert.deepEqual(calls, [
          `POST /api/conversations/C1/${one.endpoint}`,
          `GET ${one.getPath}`,
        ])
        assert.ok(one.read().some((row) => row.id === one.newId))
      })
    })
  }

  test('失败 ⇒ 不重拉（409 还要等人类确认覆盖，不能把半次动作当成成功）', async () => {
    const calls: string[] = []
    const fetchFor = (async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return okJson({})
    }) as typeof fetch
    await withFetch(fetchFor, async () => {
      const { request } = fakeRequest({
        error: new ApiError('同名', 409, conflictBody('skill_name_taken', 'S7')),
      })
      const out = await adoptCandidate({
        conversationId: 'C1',
        endpoint: 'skill-adopt',
        dir: 'x',
        request,
      })
      assert.equal(out.ok, false)
      assert.deepEqual(calls, [])
    })
  })

  test('重拉失败不把写动作报成失败（load() 把错误记进资源状态，不抛）', async () => {
    const fetchFor = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') return new Response('boom', { status: 500 })
      return okJson({ agent: { id: 'A-KEPT' } })
    }) as typeof fetch
    await withFetch(fetchFor, async () => {
      const out = await adoptCandidate({
        conversationId: 'C1',
        endpoint: 'agent-adopt',
        dir: 'x',
      })
      assert.equal(out.ok, true)
      assert.equal(out.ok && (out.body as { agent: { id: string } }).agent.id, 'A-KEPT')
    })
  })
})

describe('"确定错"的判据（三张卡片同一句）', () => {
  test('只有 error 拦，warn 只是提示', () => {
    assert.equal(hasBlockingProblem([]), false)
    assert.equal(hasBlockingProblem([{ level: 'warn', message: '缺 description' }]), false)
    assert.equal(hasBlockingProblem([{ level: 'error', message: '缺 instructions.md' }]), true)
    assert.equal(
      hasBlockingProblem([
        { level: 'warn', message: '名字与目录不一致' },
        { level: 'error', message: '名字不合规范' },
      ]),
      true,
    )
  })
})
