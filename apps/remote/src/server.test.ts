import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { RemoteService, isLoopbackOrigin } from './server.ts'
import { loadPlugins } from './plugins.ts'
import { loadCatalogSkills } from './catalog.ts'

/**
 * 这些测试打的是**协议与语义**，不是实现细节：
 * 401 与 400 的区别、第三方查询不落盘、插件失败隔离。
 */

let service: RemoteService
let base: string
let dir: string

async function call(
  path: string,
  init: RequestInit & { token?: string } = {},
): Promise<{ status: number; body: unknown }> {
  const { token, ...rest } = init
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...((rest.headers as Record<string, string> | undefined) ?? {}),
  }
  if (token) headers['authorization'] = `Bearer ${token}`
  const res = await fetch(`${base}${path}`, { ...rest, headers })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

describe('远端服务（M3）', () => {
  before(async () => {
    dir = await makeTempDir('alpha-remote')
    service = new RemoteService({ port: 0, dataDir: dir })
    service.loadPluginManifests([
      {
        manifest: {
          apiVersion: 1,
          name: 'acme-sso',
          capability: 'login',
          version: '1.0.0',
          scopes: ['account:identify'],
        },
        impl: {},
      },
      {
        manifest: {
          apiVersion: 1,
          name: 'weather',
          capability: 'third-party',
          version: '1.0.0',
          scopes: ['thirdparty:query'],
        },
        impl: {
          query: async (params: Record<string, unknown>) => ({
            city: params['city'],
            tempC: 21,
          }),
        },
      },
      {
        manifest: {
          apiVersion: 1,
          name: 'broken-login',
          capability: 'login',
          version: '1.0.0',
          scopes: ['fs:write'],
        },
        impl: {},
      },
    ])
    const port = await service.start()
    base = `http://127.0.0.1:${port}`
  })

  after(async () => {
    await service.close()
    await cleanup(dir)
  })

  it('健康检查不需要登录', async () => {
    const { status, body } = await call('/api/health')
    assert.equal(status, 200)
    assert.deepEqual(body, { ok: true, apiVersion: 1 })
  })

  it('未登录访问受保护端点返回 401 且带 unauthenticated 码', async () => {
    const { status, body } = await call('/api/me')
    assert.equal(status, 401)
    assert.equal((body as { code: string }).code, 'unauthenticated')
  })

  it('注册 → 登录 → 取自身信息', async () => {
    const reg = await call('/api/accounts/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    assert.equal(reg.status, 201)
    assert.equal((reg.body as { email: string }).email, 'a@example.com')

    const login = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    assert.equal(login.status, 200)
    const token = (login.body as { token: string }).token
    assert.ok(token.length > 20)

    const me = await call('/api/me', { token })
    assert.equal(me.status, 200)
    assert.equal((me.body as { account: { email: string } }).account.email, 'a@example.com')
  })

  it('口令错误返回 401，且提示不区分"邮箱不存在"与"口令错误"', async () => {
    const wrongPass = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'wrongwrongwrong' }),
    })
    const noSuchUser = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrongwrongwrong' }),
    })
    assert.equal(wrongPass.status, 401)
    assert.equal(noSuchUser.status, 401)
    assert.equal(
      (wrongPass.body as { error: string }).error,
      (noSuchUser.body as { error: string }).error,
    )
  })

  it('口令过短被拒绝', async () => {
    const { status } = await call('/api/accounts/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'b@example.com', password: 'short' }),
    })
    assert.equal(status, 400)
  })

  it('非法 token 返回 401 而不是 500', async () => {
    const { status } = await call('/api/me', { token: 'deadbeef' })
    assert.equal(status, 401)
  })

  it('目录公开可用，且内置口令登录与插件登录方式同时列出', async () => {
    const { status, body } = await call('/api/catalog')
    assert.equal(status, 200)
    const b = body as {
      skills: { name: string }[]
      loginMethods: { name: string }[]
    }
    // ★ D38 的那条规矩**仍然成立**：公共目录里**不该有审核标准**（`general-review`
    //   那一类）——标准内联在每个审核者身上，属于 daemon 侧的东西。
    //
    //   ⚠️ 但断言不能写成"数组为空"（2026-10，D50）：目录里现在**可以有技能**
    //   （推荐清单抓下来的），那时"数组为空"会红得莫名其妙，而它想守的东西
    //   （标准不许进目录）根本没被守住——一条会被无关变化弄红的断言，等于没有。
    //   所以这里断言的是**意图**：没有一个条目是审核标准。
    assert.equal(
      b.skills.some((s) => s.name === 'general-review'),
      false,
      '审核标准不该出现在公共目录里',
    )
    /*
     * ⚠️ 2026-11（D123）：这里原来还有一整段**工具包目录**的断言——目录列的是
     *   "包"（一个目录 = 一个包 = 一组动作），范例包 `hello-tool` / `example-notify`
     *   / `example-llm` / `example-issue` 要随包带入口脚本与 TOOL.md，且
     *   `example-notify` 要覆盖四种开放参数类型（给参数测试当样例）。
     *
     *   工具包随动作能力退场：`/api/catalog` 不再有 `tools` 这一节，
     *   那四个范例包也一起删了 ⇒ 这一段整块删。
     */

    const names = b.loginMethods.map((m) => m.name)
    assert.ok(names.includes('password'), '内置口令登录必须始终可用')
    assert.ok(names.includes('acme-sso'), '启用的 login 插件应出现在登录方式里')
    assert.ok(!names.includes('broken-login'), '被拒绝的插件不能出现在登录方式里')
  })

  it('插件加载失败隔离：坏插件不影响口令登录', async () => {
    const login = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    assert.equal(login.status, 200)
    const broken = service.plugins.find((p) => p.manifest.name === 'broken-login')
    assert.equal(broken?.enabled, false)
    assert.match(broken?.error ?? '', /fs:write/)
  })

  it('用户设定可读可合并写', async () => {
    const login = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    const token = (login.body as { token: string }).token

    assert.deepEqual((await call('/api/settings', { token })).body, {})

    await call('/api/settings', {
      method: 'PUT',
      token,
      body: JSON.stringify({ theme: 'dark' }),
    })
    const merged = await call('/api/settings', {
      method: 'PUT',
      token,
      body: JSON.stringify({ locale: 'zh-CN' }),
    })
    // 合并而非覆盖——页面可能只提交改动的字段。
    assert.deepEqual(merged.body, { theme: 'dark', locale: 'zh-CN' })

    /*
     * ★ D306：设置页那个「上报给远端」开关写的就是这个字段，所以它必须是**布尔**——
     * 某次序列化里变成字符串 "false" 的话，页面里 `reportingEnabled !== false` 这条判据
     * 会把它读成"开"，于是使用者刚点了"关"，界面却显示"开"（下一次照样上报）。
     * 这条判据盯的是那个**类型**，不是"存进去了"。
     */
    // 用**另一个账号**：这一段所在的用例共用 a@example.com 的设定，
    // 而"重启后设定还在"那条用例会把整份设定逐字段比对——别去污染它。
    const email2 = 'switch@example.com'
    await call('/api/accounts/register', {
      method: 'POST',
      body: JSON.stringify({ email: email2, password: 'hunter2hunter2' }),
    })
    const login2 = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: email2, password: 'hunter2hunter2' }),
    })
    const token2 = (login2.body as { token: string }).token
    const off = await call('/api/settings', {
      method: 'PUT',
      token: token2,
      body: JSON.stringify({ reportingEnabled: false }),
    })
    assert.equal((off.body as Record<string, unknown>).reportingEnabled, false)
    assert.equal(typeof (off.body as Record<string, unknown>).reportingEnabled, 'boolean')
    const readBack = await call('/api/settings', { token: token2 })
    assert.equal((readBack.body as Record<string, unknown>).reportingEnabled, false, '回读必须是关')
  })

  it('第三方查询经插件转发', async () => {
    const login = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    const token = (login.body as { token: string }).token
    const { status, body } = await call('/api/third-party/query', {
      method: 'POST',
      token,
      body: JSON.stringify({ plugin: 'weather', params: { city: '上海' } }),
    })
    assert.equal(status, 200)
    assert.deepEqual(body, { city: '上海', tempC: 21 })
  })

  it('查询未启用的插件是明确错误，不是空结果', async () => {
    const login = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    const token = (login.body as { token: string }).token
    const { status, body } = await call('/api/third-party/query', {
      method: 'POST',
      token,
      body: JSON.stringify({ plugin: 'nope', params: {} }),
    })
    assert.equal(status, 400)
    assert.match((body as { error: string }).error, /nope/)
  })

  it('记录接收只存摘要，统计按账号隔离', async () => {
    const login = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    const token = (login.body as { token: string }).token

    const accepted = await call('/api/records', {
      method: 'POST',
      token,
      body: JSON.stringify({
        records: [
          { kind: 'verdict', digest: 'd1', conclusion: 'pass', occurredAt: '2024-01-01T00:00:00.000Z' },
          { kind: 'verdict', digest: 'd2', conclusion: 'fail', occurredAt: '2024-01-02T00:00:00.000Z' },
          { kind: 'action', digest: 'd3', actionType: 'issue.update_status', occurredAt: '2024-01-03T00:00:00.000Z' },
        ],
      }),
    })
    assert.equal(accepted.status, 202)
    assert.deepEqual(accepted.body, { accepted: 3 })

    const retried = await call('/api/records', {
      method: 'POST',
      token,
      body: JSON.stringify({
        records: [
          { kind: 'verdict', digest: 'd1', conclusion: 'pass', occurredAt: '2024-01-01T00:00:00.000Z' },
          { kind: 'verdict', digest: 'd2', conclusion: 'fail', occurredAt: '2024-01-02T00:00:00.000Z' },
        ],
      }),
    })
    assert.equal(retried.status, 202)
    assert.deepEqual(retried.body, { accepted: 0 }, '响应丢失后的重试不能重复计数')

    const stats = await call('/api/stats', { token })
    const s = stats.body as {
      total: number
      byKind: Record<string, number>
      byConclusion: Record<string, number>
      byActionType: Record<string, number>
    }
    assert.equal(s.total, 3)
    assert.deepEqual(s.byKind, { verdict: 2, action: 1 })
    assert.deepEqual(s.byConclusion, { pass: 1, fail: 1 })
    assert.deepEqual(s.byActionType, { 'issue.update_status': 1 })
  })

  it('重启后账号、token 与设定都还在（持久化不丢）', async () => {
    const reopened = new RemoteService({ port: 0, dataDir: dir })
    const port = await reopened.start()
    try {
      const login = await fetch(`http://127.0.0.1:${port}/api/accounts/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
      })
      assert.equal(login.status, 200)
      const { token } = (await login.json()) as { token: string }

      const settings = await fetch(`http://127.0.0.1:${port}/api/settings`, {
        headers: { authorization: `Bearer ${token}` },
      })
      assert.deepEqual(await settings.json(), { theme: 'dark', locale: 'zh-CN' })
    } finally {
      await reopened.close()
    }
  })

  it('未知端点是 404 而不是静默成功', async () => {
    const login = await call('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@example.com', password: 'hunter2hunter2' }),
    })
    const token = (login.body as { token: string }).token
    const { status, body } = await call('/api/nope', { token })
    assert.equal(status, 404)
    assert.match((body as { error: string }).error, /nope/)
  })

  it('未登录访问未知端点返回 401 —— 认证门在前，不泄露端点是否存在', async () => {
    const { status } = await call('/api/nope')
    assert.equal(status, 401)
  })
})

describe('远端服务：第三方查询不留存（D-远端无状态）', () => {
  it('同一个查询调用两次都会真的打到插件，不做缓存', async () => {
    let calls = 0
    const svc = new RemoteService({
      port: 0,
      plugins: loadPlugins([
        {
          manifest: {
            apiVersion: 1,
            name: 'counter',
            capability: 'third-party',
            version: '1.0.0',
            scopes: ['thirdparty:query'],
          },
          impl: {
            query: async () => {
              calls += 1
              return { calls }
            },
          },
        },
      ]),
    })
    const port = await svc.start()
    try {
      const first = await svc.queryThirdParty('counter', {})
      const second = await svc.queryThirdParty('counter', {})
      assert.deepEqual(first, { calls: 1 })
      assert.deepEqual(second, { calls: 2 })
      assert.equal(calls, 2)
      assert.ok(port > 0)
    } finally {
      await svc.close()
    }
  })
})

describe('回环来源判定（M3：远端是全链路里唯一需要 CORS 的一环）', () => {
  it('放行回环来源——发起方是跑在本机浏览器里的页面', () => {
    for (const origin of [
      'http://127.0.0.1:4517',
      'http://localhost:4517',
      'http://127.0.0.1:8080',
      'https://localhost:443',
      'http://[::1]:4517',
    ]) {
      assert.equal(isLoopbackOrigin(origin), true, origin)
    }
  })

  it('★ 拒绝公网来源——否则任何网页都能拿着用户的 token 打远端', () => {
    for (const origin of [
      'https://evil.example.com',
      'http://127.0.0.1.evil.com', // 前缀伪装：hostname 不是 127.0.0.1
      'http://localhost.evil.com',
      'https://example.com/?x=http://127.0.0.1',
      'file://',
      'null',
      '',
    ]) {
      assert.equal(isLoopbackOrigin(origin), false, origin)
    }
  })

  it('缺失或畸形的 Origin 一律不放行，且不抛异常', () => {
    assert.equal(isLoopbackOrigin(undefined), false)
    assert.equal(isLoopbackOrigin('not a url'), false)
    assert.equal(isLoopbackOrigin('ftp://127.0.0.1'), false)
  })
})

describe('远端服务：预检与 CORS 头（带 Authorization 的跨源请求必经此路）', () => {
  let svc: RemoteService
  let origin: string

  before(async () => {
    svc = new RemoteService({ port: 0 })
    const port = await svc.start()
    origin = `http://127.0.0.1:${port}`
  })

  after(async () => {
    await svc.close()
  })

  it('★ 回环来源的预检被正确应答，否则带 token 的请求在浏览器里根本发不出去', async () => {
    const res = await fetch(`${origin}/api/me`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://127.0.0.1:4517',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    })
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4517')
    assert.match(res.headers.get('access-control-allow-headers') ?? '', /authorization/)
  })

  it('★ 公网来源拿不到 CORS 头——浏览器会据此拦下真正的请求', async () => {
    const res = await fetch(`${origin}/api/health`, {
      headers: { origin: 'https://evil.example.com' },
    })
    assert.equal(res.headers.get('access-control-allow-origin'), null)
  })

  it('无 Origin 的同机调用（curl、测试）照常工作', async () => {
    const res = await fetch(`${origin}/api/health`)
    assert.equal(res.status, 200)
  })
})

describe('★ 插件清单必须如实（FR-PLUGIN-10）', () => {
  test('★ 加载失败的插件不能显示成"已启用"——清单是排查问题的唯一入口', async () => {
    const svc = new RemoteService({ port: 0 })
    // 这是**加载器**给出的结果：manifest 合法，但代码求值失败了。
    // 早先这里会把 report.plugins 折成 {manifest, impl} 再喂给 loadPluginManifests，
    // 而后者重新校验 manifest、看不到加载器的失败 ⇒ 显示成 enabled: true。
    // 实测就是这样：一个 entry 越界的插件在清单里是"已启用"。
    svc.setPlugins([
      {
        manifest: {
          apiVersion: 1,
          name: 'broken',
          capability: 'third-party',
          version: '1.0.0',
          scopes: ['thirdparty:query'],
        },
        enabled: false,
        error: 'entry 越出了插件目录：../../etc/hosts',
        impl: null,
      },
      {
        manifest: {
          apiVersion: 1,
          name: 'fine',
          capability: 'third-party',
          version: '1.0.0',
          scopes: ['thirdparty:query'],
        },
        enabled: true,
        error: null,
        impl: { query: async () => ({ ok: true }) },
      },
    ])

    const port = await svc.start()
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/me`, {
        headers: { authorization: 'Bearer nope' },
      })
      // 未登录也拿不到清单——这里换成直接检查服务内部状态，
      // 因为清单端点在认证门之后，不适合为了断言而放宽认证。
      assert.equal(res.status, 401)

      const plugins = svc.plugins
      const broken = plugins.find((p) => p.manifest.name === 'broken')
      assert.equal(broken?.enabled, false, '坏插件不能显示成已启用')
      assert.match(broken?.error ?? '', /越出/)

      const fine = plugins.find((p) => p.manifest.name === 'fine')
      assert.equal(fine?.enabled, true)
    } finally {
      await svc.close()
    }
  })

  test('被拒绝的第三方插件查询是明确错误，不是空结果', async () => {
    const svc = new RemoteService({ port: 0 })
    svc.setPlugins([
      {
        manifest: {
          apiVersion: 1,
          name: 'broken',
          capability: 'third-party',
          version: '1.0.0',
          scopes: ['thirdparty:query'],
        },
        enabled: false,
        error: '坏了',
        impl: { query: async () => ({ should: 'not run' }) },
      },
    ])
    // 错误措辞改进了：从这里只报"没有可用的第三方插件"，改成**点名 + 带原因**。
    // 笼统的一句会让人以为插件没装，而实际是它坏了——下一步动作完全不同。
    await assert.rejects(
      () => svc.queryThirdParty('broken', {}),
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        assert.match(message, /broken/, '要点名是哪个插件')
        assert.match(message, /坏了/, '要带出**失败原因**，否则不知道该去查什么')
        return true
      },
    )
  })
})

describe('★ 插件停用必须真的生效（FR-PLUGIN-09）', () => {
  /** 造一个"真能查"的第三方插件。 */
  async function serviceWithEcho(dir: string | null) {
    const svc = new RemoteService({ port: 0, dataDir: dir })
    svc.setPlugins([
      {
        manifest: {
          apiVersion: 1,
          name: 'echo',
          capability: 'third-party',
          version: '1.0.0',
          scopes: ['thirdparty:query'],
        },
        enabled: true,
        error: null,
        impl: { query: async () => ({ from: 'echo-plugin' }) },
      },
    ] as never)
    return svc
  }

  test('★ 停用之后查询必须被挡住 —— 只改显示字段是最容易犯的错', async () => {
    const svc = await serviceWithEcho(null)

    // 停用之前能用
    assert.deepEqual(await svc.queryThirdParty('echo', {}), { from: 'echo-plugin' })

    await svc.pluginStore.setEnabled('echo', false)

    // ★ 界面显示"已停用"而查询照旧走那个插件，是这类需求最典型的失败形态：
    //   使用者以为自己关掉了它，实际上没有。
    await assert.rejects(
      () => svc.queryThirdParty('echo', {}),
      /已被停用/,
      '停用必须在**调用路径**上生效，不能只是一个显示字段',
    )

    // 重新启用后恢复
    await svc.pluginStore.setEnabled('echo', true)
    assert.deepEqual(await svc.queryThirdParty('echo', {}), { from: 'echo-plugin' })
  })

  test('★ 清单里"加载成功"与"使用者启用"是两个字段，不能混成一个布尔', async () => {
    const svc = await serviceWithEcho(null)
    await svc.pluginStore.setEnabled('echo', false)

    const [entry] = await svc.pluginInventory()
    assert.equal(entry?.loaded, true, '代码加载是成功的')
    assert.equal(entry?.enabled, false, '但使用者把它停用了')
    // 混成一个布尔就分不清"加载失败"和"加载成功但被关掉"——
    // 而这两件事的下一步动作完全不同。
  })

  test('★ 清单只列出密钥的**键名**，绝不回值', async () => {
    const svc = await serviceWithEcho(null)
    await svc.pluginStore.setSecret('echo', 'apiKey', 'super-secret')

    const [entry] = await svc.pluginInventory()
    assert.deepEqual(entry?.secretKeys, ['apiKey'])
    assert.ok(
      !JSON.stringify(entry).includes('super-secret'),
      '清单是页面要渲染的东西，密钥绝不能出现在里面',
    )
  })

  test('停用一个插件不影响其他插件', async () => {
    const svc = new RemoteService({ port: 0 })
    svc.setPlugins([
      {
        manifest: { apiVersion: 1, name: 'a', capability: 'third-party', version: '1.0.0', scopes: [] },
        enabled: true,
        error: null,
        impl: { query: async () => ({ which: 'a' }) },
      },
      {
        manifest: { apiVersion: 1, name: 'b', capability: 'third-party', version: '1.0.0', scopes: [] },
        enabled: true,
        error: null,
        impl: { query: async () => ({ which: 'b' }) },
      },
    ] as never)

    await svc.pluginStore.setEnabled('a', false)
    await assert.rejects(() => svc.queryThirdParty('a', {}), /已被停用/)
    assert.deepEqual(await svc.queryThirdParty('b', {}), { which: 'b' })
  })

  test('查询一个加载失败的插件，错误里要带出**失败原因**，不是笼统的"没有可用插件"', async () => {
    const svc = new RemoteService({ port: 0 })
    svc.setPlugins([
      {
        manifest: { apiVersion: 1, name: 'broken', capability: 'third-party', version: '1.0.0', scopes: [] },
        enabled: false,
        error: 'entry 越出了插件目录',
        impl: null,
      },
    ] as never)
    await assert.rejects(() => svc.queryThirdParty('broken', {}), /entry 越出了插件目录/)
  })
})

describe('远端服务：技能目录（内容由独立工具写，本服务只读）', () => {
  let svc: RemoteService
  let origin: string
  let dataDir: string

  before(async () => {
    dataDir = await makeTempDir('remote-catalog-skills')

    // ★ 夹具是**手写**的，这是刻意的：要钉的正是那条缝——抓取工具与服务之间
    //   **没有代码依赖**，只有一份「目录布局」的约定（`tools/skill-catalog-sync/
    //   README.md` 的"目录布局"一节）。如果这一侧的测试去 import 那个工具，
    //   就等于把 2026-10 刚拆开的耦合又接回来了。
    //
    //   ⚠️ 代价是键名可能漂移（工具改了字段，这边的手写夹具不会红）。所以两边的
    //   测试各钉一份**键表**：工具那边断言它写出来的键（`skills-sync.test.ts`），
    //   这边断言它读得进去的键。任何一边改字段，都会有一条测试说出另一边。
    const root = join(dataDir, 'catalog-skills')
    await mkdir(join(root, 'pptx', 'scripts'), { recursive: true })
    await writeFile(join(root, 'pptx', 'SKILL.md'), '---\nname: PPTX\n---\n\n正文', 'utf8')
    await writeFile(join(root, 'pptx', 'scripts', 'make.py'), 'print(1)\n', 'utf8')

    // 第二条：索引里写了、目录却不在（有人手删过 / 上一次同步被中断的残留）。
    // 它**不该**被列成"可装"，也不该让整个目录 500。
    await writeFile(
      join(root, '.sync.json'),
      JSON.stringify(
        {
          schema: 'agentdeck/recommended-skills-sync@1',
          syncedAt: '2026-10-05T00:00:00.000Z',
          items: [
            {
              url: 'https://github.com/anthropics/skills/tree/main/skills/pptx',
              title: 'PowerPoint 生成',
              category: '文档',
              origin: 'official',
              summary: '生成 pptx',
              fills: '能出稿',
              needs: '装完还得自己配 python-pptx',
              name: 'pptx',
              sourceRef: 'github:anthropics/skills@main:skills/pptx',
              version: 'abc1234',
              fetchedAt: '2026-10-05T00:00:00.000Z',
              files: ['SKILL.md', 'scripts/make.py'],
              // 清单里声明排除、**没有装进来**的东西（2026-10 起索引里有这个字段）
              excluded: ['docs/'],
            },
            {
              url: 'https://github.com/o/r/tree/main/skills/gone',
              title: '目录不在的那条',
              category: 'other',
              origin: 'community',
              summary: '',
              fills: null,
              needs: null,
              name: 'gone',
              sourceRef: 'github:o/r@main:skills/gone',
              version: null,
              fetchedAt: '2026-10-05T00:00:00.000Z',
              files: ['SKILL.md'],
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    )

    svc = new RemoteService({ port: 0, dataDir })
    const port = await svc.start()
    origin = `http://127.0.0.1:${port}`
  })

  after(async () => {
    await svc.close()
    await cleanup(dataDir)
  })

  it('★ 工具写下的目录 ⇒ /api/catalog 里列得出来，且**来源指回 GitHub**（不是 remote:）', async () => {
    const res = await fetch(`${origin}/api/catalog`)
    assert.equal(res.status, 200)
    const body = (await res.json()) as {
      skills: Array<{
        name: string
        version: string | null
        content: string
        files: Record<string, string>
        sourceRef: string
        needs: string | null
        excluded: string[]
      }>
    }

    const pptx = body.skills.find((s) => s.name === 'pptx')
    assert.ok(pptx, '工具写下的技能要出现在公共目录里（只读那个目录，不联网）')
    assert.equal(pptx.sourceRef, 'github:anthropics/skills@main:skills/pptx')
    // ★ 溯源指回上游，不是 `remote:pptx`：远端是中转，不是出处——落库记录与
    //   审计链要靠它。
    assert.ok(!pptx.sourceRef.startsWith('remote:'), '不许把中转站当成出处')
    assert.equal(pptx.version, 'abc1234', '版本原样带下去（界面靠它说"可更新"）')
    assert.match(pptx.content, /正文/, ' SKILL.md 的正文要带上（列表里就要能看）')
    assert.equal(pptx.files['scripts/make.py'], 'print(1)\n', '支持文件要随列表一起给')
    assert.equal(pptx.needs, '装完还得自己配 python-pptx', '装之前就要说清还要配什么')
    // ★ 「内容不完整」也要一路传到界面上：维持者声明了排除 ⇒ 条目如实带上
    assert.deepEqual(pptx.excluded, ['docs/'], '被清单排除的东西要在接口里看得见')
    // ★ D236：清单里那句中文标题单独一栏（`name` 是技能名 = 目录名）
    assert.equal((pptx as unknown as { title: string }).title, 'PowerPoint 生成')
  })

  it('★ 索引里有、内容却读不出来 ⇒ 跳过它**并说出原因**，而不是列出半条', async () => {
    const loaded = await loadCatalogSkills(join(dataDir, 'catalog-skills'))

    assert.deepEqual(
      loaded.skills.map((s) => s.name),
      ['pptx'],
      '目录不在的那条不许被列成"可装"',
    )
    assert.equal(loaded.skipped.length, 1, '跳过就要给出原因，不能静默少一条')
    assert.match(loaded.skipped[0]!.path, /gone/)
    assert.match(loaded.skipped[0]!.reason, /内容读不出来/)
  })

  /*
   * ★★ D236 的兼容判据：索引里技能名那一栏**以前叫 `slug`**。远端目录是"工具写、
   *   本服务读"的跨进程契约，不认老键就等于远端目录整页空——而那个失效没有任何报错。
   */
  it('★★ 老索引（技能名那一栏叫 `slug`）照样列得出来', async () => {
    const root = await makeTempDir('remote-legacy-index')
    try {
      const dir = join(root, 'catalog-skills', 'old-skill')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'SKILL.md'), '---\nname: old-skill\n---\n\n老索引里的技能\n', 'utf8')
      await writeFile(
        join(root, 'catalog-skills', '.sync.json'),
        JSON.stringify({
          items: [
            {
              url: 'https://github.com/o/r/tree/main/skills/old-skill',
              slug: 'old-skill',
              title: '老的',
              sourceRef: 'github:o/r@main:skills/old-skill',
              version: null,
              fetchedAt: '2026-10-01T00:00:00.000Z',
            },
          ],
        }),
        'utf8',
      )
      const loaded = await loadCatalogSkills(join(root, 'catalog-skills'))
      assert.deepEqual(loaded.skills.map((s) => s.name), ['old-skill'])
      assert.deepEqual(loaded.skipped, [])
    } finally {
      await cleanup(root)
    }
  })

  it('★ 还没同步过（没有 .sync.json）⇒ 空目录是**真话**，不是错误', async () => {
    const empty = await makeTempDir('remote-no-skills')
    try {
      const loaded = await loadCatalogSkills(join(empty, 'catalog-skills'))
      assert.deepEqual(loaded.skills, [])
      assert.deepEqual(loaded.skipped, [], '目录压根不存在不算"有东西没读出来"')
    } finally {
      await cleanup(empty)
    }
  })
})
