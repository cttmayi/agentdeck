import assert from 'node:assert/strict'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { dirOfScope, parseScope, writeScopeFile } from './fs-scope.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * **按 scope 读/写一个文件：发的是文件本身的字节**（2026-11，D254）。
 *
 * 使用者报的原话：「智能体存储的 `instructions.md` 不是真 md，而是 json」——
 * 他在智能体编辑页的「目录」里点开 `instructions.md`，看到的是：
 *
 *     {"text":"你是一个严格的审核者。逐条核查……","bytes":204}
 *
 * 磁盘上的文件其实是好 markdown。出问题的是 D245 那条路由：
 *
 *     const buf = await readScopeFile(dir, rel)
 *     sendJson(res, 200, { text: buf.toString('utf8'), bytes: buf.byteLength })   // ← 信封
 *
 * 而查看器（`FileViewer`）是 `res.arrayBuffer()` 之后按 UTF-8 解码——**信封被当成了
 * 正文**。工作目录那条路（`sendWorkFile`）一直是"`content-type` + 原始字节 + 那组
 * 防 XSS 的响应头"，这条新路由当时另起了一套。
 *
 * 所以这条用例钉三件事：
 *   ① `content-type` 按后缀给（`text/plain` 之类），**不是** `application/json`；
 *   ② 响应体**就是文件本身**（不含 `"bytes"` 那种信封字段）；
 *   ③ 那组安全响应头（`X-Content-Type-Options: nosniff` 与带 sandbox 的 CSP）还在
 *      ——这些目录里的文件同样是 agent 写的，不能因为换了个 scope 就少一层。
 *
 * 另外顺带钉住写：`PUT` 之后 `GET` 能读到刚写进去的正文（保存写回磁盘那条路）。
 */
describe('★ D254：scope 的文件接口发原始字节', () => {
  test('触发器服务解析到它自己的完整存储目录', async () => {
    const scope = parseScope('trigger-service:timer')
    assert.deepEqual(scope, { kind: 'trigger-service', triggerId: 'timer' })
    const dir = await dirOfScope(scope!, {
      dataDir: '/data',
      skillsRoot: '/skills',
      agentDirNameOf: async () => null,
      workflowAgent: async () => null,
    })
    assert.equal(dir, join('/data', 'trigger-services', 'timer'))
  })

  test('★★ GET 发文件本身（不是 {text,bytes} 信封）＋带 nosniff/CSP；PUT 后读得回', async () => {
    const dataDir = await makeTempDir('fs-scope-file')
    const workRoot = await makeTempDir('fs-scope-file-work')
    const wsId = '01WSSCOPEFILE000000000000001'
    await mkdir(join(dataDir, 'workspaces', wsId, 'log'), { recursive: true })
    const agentDir = join(dataDir, 'agents', '审核员')
    await mkdir(agentDir, { recursive: true })
    const agentId = '01AGENTSCOPEFILE00000000001'
    await writeFile(
      join(agentDir, 'agent.json'),
      JSON.stringify({ id: agentId, workspaceId: wsId, name: '审核员', skillIds: [] }, null, 2),
      'utf8',
    )
    const md = '# 审核员\n\n逐条核查，每条结论都要有依据。\n'
    await writeFile(join(agentDir, 'instructions.md'), md, 'utf8')

    const daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: {
        key: 'generic',
        protocol: 'stream-json',
        rejectDetectable: false,
        async probe() {
          return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
        },
        async execute() {
          return { async *[Symbol.asyncIterator]() {}, sessionId: null, exitCode: 0 }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const base = `${daemon.url}/api/fs/agent:${agentId}`

      // ① 目录列表：这个文件在
      const listed = (await (await fetch(`${base}/files`)).json()) as {
        entries: Array<{ path: string }>
      }
      assert.ok(
        listed.entries.some((e) => e.path === 'instructions.md'),
        '目录列表里要有 instructions.md',
      )

      // ② 读：正文就是 markdown，头也是文本类型
      const res = await fetch(`${base}/file?path=${encodeURIComponent('instructions.md')}`)
      assert.equal(res.status, 200)
      const ctype = res.headers.get('content-type') ?? ''
      assert.ok(
        !ctype.includes('json'),
        `content-type 不能是 json（查看器按 UTF-8 解码原始字节）：${ctype}`,
      )
      assert.ok(ctype.startsWith('text/'), `content-type 要是文本类：${ctype}`)
      const body = await res.text()
      assert.equal(body, md, '响应体就是磁盘上的那份正文')
      assert.ok(!body.includes('"bytes"'), '不许把 {text,bytes} 信封当正文发出去')

      // ③ 安全头：这些文件是 agent 写的，与工作目录那条路由同一套
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      assert.match(
        res.headers.get('content-security-policy') ?? '',
        /sandbox/,
        'CSP 要带 sandbox（不许 allow-same-origin）',
      )
      assert.ok(
        !(res.headers.get('content-security-policy') ?? '').includes('allow-same-origin'),
        '绝不要 allow-same-origin',
      )

      /*
       * ★ D507：同一个 scope 也要能问"这些路径在不在"——查看器在技能/智能体目录里
       *   也能打开文件，判据必须与 `/file` 一致，否则同一条路径在两处一蓝一灰。
       */
      const qs = ['instructions.md', 'nope.md'].map((p) => `path=${encodeURIComponent(p)}`).join('&')
      const exists = (await (await fetch(`${base}/exists?${qs}`)).json()) as {
        paths: Record<string, boolean>
      }
      assert.equal(exists.paths['instructions.md'], true)
      assert.equal(exists.paths['nope.md'], false)

      // ④ 写：改过的正文能落盘、能读回（目录里就是给人改的）
      const next = '# 审核员（改过）\n\n新的一句。\n'
      const put = await fetch(`${base}/file`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'instructions.md', text: next }),
      })
      assert.equal(put.status, 200)
      const after = await (
        await fetch(`${base}/file?path=${encodeURIComponent('instructions.md')}`)
      ).text()
      assert.equal(after, next, 'PUT 之后读回来的是新正文')

      /*
       * ★★ D308：**认不出的后缀要看内容，不能一律判成二进制。**
       *
       * 使用者的原话是"文件显示有些不合理"，提示是「这不是文本（application/octet-stream）,
       * 所以没有「渲染」这一面」。根因是服务端只查一张很小的扩展名表，认不出就当二进制——
       * 于是一个**纯文本**的 `.qqq`（或者 `.toml` / `Makefile` / `.env`）被画成一屏十六进制。
       *
       * 这两条判据成对：同样的后缀，内容含 NUL 或非法 UTF-8 才是二进制，否则是文本。
       * 只量其中一条的话，"一律当文本"或"一律当二进制"都能通过。
       */
      const putText = await fetch(`${base}/file`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'notes.qqq', text: '纯文本内容，没有 NUL。\n' }),
      })
      assert.equal(putText.status, 200)
      const textRes = await fetch(`${base}/file?path=${encodeURIComponent('notes.qqq')}`)
      const textType = textRes.headers.get('content-type') ?? ''
      assert.ok(textType.startsWith('text/'), `认不出的后缀 + 纯文本内容 ⇒ 文本类，实际是：${textType}`)
      assert.equal(await textRes.text(), '纯文本内容，没有 NUL。\n')

      const outside = join(workRoot, 'outside-open-plan.txt')
      await writeFile(outside, 'scope 外的文件\n', 'utf8')
      const insidePlan = (await (
        await fetch(`${base}/open-plan?path=instructions.md`)
      ).json()) as { canWrite?: boolean }
      const outsidePlanRes = await fetch(
        `${base}/open-plan?path=${encodeURIComponent(outside)}`,
      )
      const outsidePlan = (await outsidePlanRes.json()) as { action?: string; canWrite?: boolean }
      assert.equal(outsidePlanRes.status, 200)
      assert.equal(insidePlan.canWrite, true, 'scope 内、走可写入口的文件才允许编辑')
      assert.equal(outsidePlan.action, 'viewer')
      assert.equal(outsidePlan.canWrite, false, 'scope 外文件可读但不可写')
      const outsideRead = await fetch(`${base}/file?path=${encodeURIComponent(outside)}`)
      assert.equal(outsideRead.status, 200)
      assert.equal(await outsideRead.text(), 'scope 外的文件\n')

      const putBin = await fetch(`${base}/file`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        // 同样的 `.qqq`，但内容带 NUL 字节 —— 真二进制的判据就是这个
        body: JSON.stringify({ path: 'blob.qqq', text: 'PNG\u0000\u0000rest' }),
      })
      assert.equal(putBin.status, 200)
      const binRes = await fetch(`${base}/file?path=${encodeURIComponent('blob.qqq')}`)
      assert.equal(
        binRes.headers.get('content-type'),
        'application/octet-stream',
        '带 NUL 字节 ⇒ 二进制，界面会给十六进制那一面',
      )

      await writeFile(join(agentDir, 'legacy-text.qqq'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))
      const invalidUtf8Res = await fetch(
        `${base}/file?path=${encodeURIComponent('legacy-text.qqq')}`,
      )
      assert.equal(
        invalidUtf8Res.headers.get('content-type'),
        'application/octet-stream',
        '没有 NUL、但不是合法 UTF-8 的字节也必须按二进制处理',
      )

      await writeFile(
        join(agentDir, 'huge.log'),
        Buffer.concat([
          Buffer.from('scope-first\nscope-second\n'),
          Buffer.alloc(8 * 1024 * 1024, 0x61),
          Buffer.from('\nscope-last'),
        ]),
      )
      const lines = await fetch(`${base}/file-lines?path=huge.log&start=1&count=2`)
      const linesText = await lines.text()
      assert.equal(lines.status, 200, linesText)
      const page = JSON.parse(linesText) as {
        lines: Array<{ number: number; text: string }>
        totalLines: number
      }
      assert.deepEqual(
        page.lines.map((line) => ({ number: line.number, text: line.text })),
        [
          { number: 1, text: 'scope-first' },
          { number: 2, text: 'scope-second' },
        ],
      )
      assert.equal(page.totalLines, 4)
      const whole = await fetch(`${base}/file?path=huge.log`)
      assert.equal(whole.status, 409)
      assert.equal(((await whole.json()) as { code?: string }).code, 'file_requires_line_reader')

      // ⑤ 认不出来的 scope / 不存在的实体：如实报错，不是 200 空文
      const badScope = await fetch(`${daemon.url}/api/fs/nope:whatever/file?path=x`)
      assert.equal(badScope.status, 400)
      const missing = await fetch(
        `${daemon.url}/api/fs/agent:01NOSUCHAGENT0000000000000/file?path=instructions.md`,
      )
      assert.equal(missing.status, 404)
    } finally {
      await daemon.close()
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })
})

describe('★ D544：scope 写入继续以真实路径为边界', () => {
  test('scope 外、绝对路径、软链父目录与软链目标都拒绝；正常新建与覆盖保留', async () => {
    const base = await makeTempDir('fs-scope-write')
    const root = join(base, 'scope')
    const outside = join(base, 'outside')
    try {
      await mkdir(root, { recursive: true })
      await mkdir(outside, { recursive: true })

      await assert.rejects(
        () => writeScopeFile(root, '../escape.txt', 'x'),
        /路径/,
      )
      await assert.rejects(
        () => writeScopeFile(root, join(outside, 'absolute.txt'), 'x'),
        /相对路径/,
      )

      await symlink(outside, join(root, 'linked-dir'))
      await assert.rejects(
        () => writeScopeFile(root, 'linked-dir/escape.txt', 'x'),
        /符号链接|目录外/,
      )

      const outsideFile = join(outside, 'target.txt')
      await writeFile(outsideFile, '原内容', 'utf8')
      await symlink(outsideFile, join(root, 'linked-file.txt'))
      await assert.rejects(
        () => writeScopeFile(root, 'linked-file.txt', '被改写'),
        /符号链接|目录外/,
      )
      assert.equal(await readFile(outsideFile, 'utf8'), '原内容', '盘外目标一个字都不能改')

      await writeScopeFile(root, 'nested/new.txt', '新文件')
      assert.equal(await readFile(join(root, 'nested', 'new.txt'), 'utf8'), '新文件')
      await writeFile(join(root, 'existing.txt'), '旧', 'utf8')
      await writeScopeFile(root, 'existing.txt', '新')
      assert.equal(await readFile(join(root, 'existing.txt'), 'utf8'), '新')
    } finally {
      await cleanup(base)
    }
  })
})
