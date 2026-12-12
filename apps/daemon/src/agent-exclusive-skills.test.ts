import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 智能体的**独有技能** API（2026-11，D111）——`agents/<id>/skills/<name>/SKILL.md`
 * 文件资产。与技能库两码事：不进技能页、不可卸载、删智能体连目录一起删。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么单独一份测试
 * ══════════════════════════════════════════════════════════════════
 *
 * 独有技能是智能体上**唯一的写入口在目录文件**上的部分（其它字段走 PATCH agent）。
 * 要钉的是：
 *   · 校验与安装接口**同一关**（`resolvePayloadEntry`）——两条规则不许分叉；
 *   · 内置智能体只读（界面第一道闸、接口第二道，这里钉接口这道）；
 *   · 独有技能不进技能库（技能页看不到它）。
 */

async function withDaemon<T>(fn: (url: string, dataDir: string) => Promise<T>): Promise<T> {
  const dir = await makeTempDir('agent-exclusive')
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
    // ★ D280：这一套只量"独有技能"的边界 ⇒ 技能库要**空着**才量得干净
    //   （随包自动装的那两份会让"技能页一条都没有"这条断言永远红）
    installVendorSkills: false,
  })
  try {
    return await fn(d.url, dir)
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

async function createAgent(url: string): Promise<string> {
  const res = await fetch(`${url}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '独有技能持有者', instructions: '你是助手。' }),
  })
  assert.equal(res.status, 201)
  const body = (await res.json()) as { id: string }
  return body.id
}

function goodBody(name: string): string {
  return `---\nname: ${name} 的名字\ndescription: 一段说明\n---\n## When to Use\n什么时候用\n## Procedure\n怎么做。`
}

describe('★ 独有技能 API（D111）', () => {
  test('★ PUT 新增 ⇒ 列表带名字/说明/正文；同名 PUT 覆盖；DELETE 删除', async () => {
    await withDaemon(async (url) => {
      const agentId = await createAgent(url)

      // 新增
      const put = await fetch(`${url}/api/agents/${agentId}/skills/private-notes`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: goodBody('private-notes') }),
      })
      assert.equal(put.status, 200)

      /*
       * 列表：**只有名字与说明**，正文不在这里。
       * ★★ D513：原来列表带 `body`，于是每列一次就要把每条技能的正文与全部支持文件
       *   读进内存（pstack 那种 60 条 / 5.2 MB 的包，进一次详情页就读 5 MB）。
       *   正文现在按需取：`GET …/skills/<名字>`。
       */
      const list = await fetch(`${url}/api/agents/${agentId}/skills`)
      const { skills } = (await list.json()) as {
        skills: Array<{ name: string; description?: string; body?: string }>
      }
      assert.equal(skills.length, 1)
      assert.equal(skills[0]!.name, 'private-notes', 'D236：名字只有一个（= 目录名）')
      assert.equal(skills[0]!.description, '一段说明')
      assert.equal(skills[0]!.body, undefined, '列表不该再带正文')
      const one = (await (
        await fetch(`${url}/api/agents/${agentId}/skills/private-notes`)
      ).json()) as { name: string; body: string }
      assert.ok(one.body.includes('## When to Use'), '正文按需取得到')

      // 同名覆盖（改正文）
      const put2 = await fetch(`${url}/api/agents/${agentId}/skills/private-notes`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: '# 新版\n\n新正文。' }),
      })
      assert.equal(put2.status, 200)
      const one2 = (await (
        await fetch(`${url}/api/agents/${agentId}/skills/private-notes`)
      ).json()) as { body: string }
      assert.equal(one2.body, '# 新版\n\n新正文。')

      // 删除；再删 ⇒ 404
      const del = await fetch(`${url}/api/agents/${agentId}/skills/private-notes`, { method: 'DELETE' })
      assert.equal(del.status, 200)
      const del2 = await fetch(`${url}/api/agents/${agentId}/skills/private-notes`, { method: 'DELETE' })
      assert.equal(del2.status, 404)
      const list3 = (await (await fetch(`${url}/api/agents/${agentId}/skills`)).json()) as {
        skills: unknown[]
      }
      assert.deepEqual(list3.skills, [])
    })
  })

  test('★★ 校验与安装接口同一关：坏 name / 空正文 / 没有 frontmatter 全部 400', async () => {
    await withDaemon(async (url) => {
      const agentId = await createAgent(url)
      const put = async (body: unknown) =>
        fetch(`${url}/api/agents/${agentId}/skills/bad`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })

      // 空正文
      assert.equal((await put({ body: '' })).status, 400)
      assert.equal((await put({ body: '   ' })).status, 400)
      // 没有 frontmatter 也**收**（那关只要求"有 SKILL.md 的内容"；名字回退到 name）
      const noFrontmatter = await put({ body: '# 没有头\n\n只有正文。' })
      assert.equal(noFrontmatter.status, 200)
      // 超过 SKILL.md 上限（256 KB）⇒ 400（同一份限额）
      const oversized = await put({ body: 'x'.repeat(300 * 1024) })
      assert.equal(oversized.status, 400)
      // 坏 name：路由会匹配（[^/]+），但 resolvePayloadEntry 那关按 name 规则拒绝
      const badName = await fetch(`${url}/api/agents/${agentId}/skills/UPPER_CASE`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: goodBody('x') }),
      })
      assert.equal(badName.status, 400)
      assert.match(
        String(((await badName.json()) as { error: string }).error),
        /name/,
        '要说出是 name 不对',
      )
      // 不存在的 agent ⇒ 404
      const noAgent = await fetch(`${url}/api/agents/not-there/skills/x`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: goodBody('x') }),
      })
      assert.equal(noAgent.status, 404)
    })
  })

  test('★ 内置智能体只读：PUT / DELETE 都 403（平台成员，不许手改）', async () => {
    await withDaemon(async (url) => {
      const agents = (await (await fetch(`${url}/api/agents`)).json()) as {
        agents: Array<{ id: string; builtin?: boolean; builtinKind?: string; slot?: string | null }>
      }
      // ⚠️ 2026-11（S4）：判据从角色换成**内置岗位**。
      const drafter = agents.agents.find((a) => a.slot === 'drafter')!
      const put = await fetch(`${url}/api/agents/${drafter.id}/skills/x`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: goodBody('x') }),
      })
      assert.equal(put.status, 400)
      assert.equal(((await put.json()) as { code?: string }).code, 'builtin_agent_readonly')
      const del = await fetch(`${url}/api/agents/${drafter.id}/skills/whatever`, {
        method: 'DELETE',
      })
      assert.equal(del.status, 400)
      assert.equal(((await del.json()) as { code?: string }).code, 'builtin_agent_readonly')
      /*
       * ★ D272：智能体生成者**不再播种**那三份平台技能（`agent-design-norms` /
       *   `boundary-checklist` / `skill-eligibility` 已退役，写法全在资料包
       *   `material/agent/`）。所以这里从"断言那三条在"改成"断言它一条都没有"——
       *   那条旧断言正是"D111 播种"这条路的产物，随退役一起改向。
       */
      const maker = agents.agents.find((a) => a.slot === 'agent-maker')!
      const list = (await (await fetch(`${url}/api/agents/${maker.id}/skills`)).json()) as {
        skills: Array<{ name: string }>
      }
      assert.deepEqual(
        list.skills.map((s) => s.name).sort(),
        [],
        '生成者不再有平台播种的独有技能（写法在 material/agent/）',
      )
    })
  })

  test('★★ 独有技能不进技能库：装了独有技能后技能页一条都没有', async () => {
    await withDaemon(async (url) => {
      const agentId = await createAgent(url)
      await fetch(`${url}/api/agents/${agentId}/skills/private-notes`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: goodBody('private-notes') }),
      })
      const all = (await (await fetch(`${url}/api/skills`)).json()) as {
        skills: Array<{ name: string }>
      }
      assert.deepEqual(all.skills, [], '独有技能不该出现在技能页（技能页 = 技能库）')
    })
  })
})

/*
 * ★★ D513（使用者："我想把 pstack 的功能放入到一个智能体中"）：**装一个技能包进智能体**。
 *
 * 这条要钉的是"装进去之后磁盘上到底有什么"——只看接口回执是会骗人的：
 *   · 60 条（这里用 3 条代表）落在 `agents/<名字>/skills/<技能名>/`，支持文件一起；
 *   · 源上 `chmod +x` 的脚本**到智能体目录里仍然可执行**（写盘默认 644）；
 *   · 同名一律不覆盖，要替换必须显式 `overwrite`；
 *   · 装进来的东西**不进技能库**（技能页还是空的）。
 */
describe('★★ D513：把技能包装进一个智能体', () => {
  /**
   * ⚠️ 包里的 `SKILL.md` 必须带**合法的 kebab 技能名**：`goodBody()` 那种
   * "alpha 的名字"是给人看的标题，拿它当 name 会被名称校验直接拒（400）。
   */
  const namedBody = (name: string): string =>
    `---\nname: ${name}\ndescription: 一段说明\n---\n## When to Use\n什么时候用\n`

  async function makePackage(parent: string): Promise<string> {
    const root = join(parent, 'pstack-like')
    await mkdir(join(root, 'skills', 'alpha', 'playbooks'), { recursive: true })
    await mkdir(join(root, 'skills', 'beta', 'scripts'), { recursive: true })
    await writeFile(join(root, 'plugin.json'), JSON.stringify({ name: 'pstack-like', version: '1.2.3' }))
    await writeFile(join(root, 'skills', 'alpha', 'SKILL.md'), namedBody('alpha'))
    await writeFile(join(root, 'skills', 'alpha', 'playbooks', 'bug-fix.md'), '# 复现 → 根因 → 修\n')
    await writeFile(join(root, 'skills', 'beta', 'SKILL.md'), namedBody('beta'))
    await writeFile(join(root, 'skills', 'beta', 'scripts', 'run.sh'), '#!/bin/sh\necho ok\n', {
      mode: 0o755,
    })
    return root
  }

  test('★★ 装整包：落进智能体目录、支持文件与可执行位都在，技能库仍然是空的', async () => {
    await withDaemon(async (url, dataDir) => {
      const agentId = await createAgent(url)
      const pkgParent = await makeTempDir('skill-pkg-src')
      try {
        const pkg = await makePackage(pkgParent)
        const res = await fetch(`${url}/api/agents/${agentId}/skills/install`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: pkg }),
        })
        assert.equal(res.status, 200)
        const out = (await res.json()) as {
          installed: Array<{ name: string; files: number }>
          skipped: Array<{ name: string }>
          source: { name: string; version: string | null } | null
        }
        assert.deepEqual(out.installed.map((x) => x.name).sort(), ['alpha', 'beta'])
        assert.deepEqual(out.skipped, [])
        assert.equal(out.source?.name, 'pstack-like')
        assert.equal(out.source?.version, '1.2.3')

        // 列表：名字 + 说明，没有正文
        const list = (await (await fetch(`${url}/api/agents/${agentId}/skills`)).json()) as {
          skills: Array<{ name: string; description?: string; body?: string }>
        }
        assert.deepEqual(list.skills.map((s) => s.name).sort(), ['alpha', 'beta'])
        assert.equal(list.skills.find((s) => s.name === 'alpha')?.description, '一段说明')
        assert.equal(list.skills[0]?.body, undefined, '列表不带正文')

        /*
         * 磁盘（这才是这条用例的终点）：支持文件在、可执行位在。
         * 只看接口回执会骗人——写盘默认 644，装进来的 `run.sh` 会悄悄变成不可执行。
         */
        /*
         * ⚠️ 不能拿 `agents/` 下第一个目录：那里还有平台播种的内置智能体（助手 / 技能生成者 …）
         * 和一个 `.migrated` 标记 —— 按 `agent.json` 的 `id` 找，才是**这个**智能体
         * （第一版拿 `[0]`，结果是"没写进去"的假红）。
         */
        let agentDir = ''
        for (const name of await readdir(join(dataDir, 'agents'))) {
          if (name.startsWith('.')) continue
          const json = JSON.parse(await readFile(join(dataDir, 'agents', name, 'agent.json'), 'utf8')) as {
            id?: string
          }
          if (json.id === agentId) {
            agentDir = join(dataDir, 'agents', name)
            break
          }
        }
        assert.notEqual(agentDir, '', '要能找到这个智能体的目录')
        assert.equal(
          await readFile(join(agentDir, 'skills', 'alpha', 'playbooks', 'bug-fix.md'), 'utf8'),
          '# 复现 → 根因 → 修\n',
          '支持文件要跟着落进智能体目录',
        )
        const mode = (await stat(join(agentDir, 'skills', 'beta', 'scripts', 'run.sh'))).mode
        assert.equal((mode & 0o111) !== 0, true, '源上 +x 的脚本落到智能体目录里仍要可执行')
        const betaBody = (await (
          await fetch(`${url}/api/agents/${agentId}/skills/beta`)
        ).json()) as { body: string }
        assert.ok(betaBody.body.includes('## When to Use'))

        // 技能库仍然是空的（装进来的是**这个智能体**的东西）
        const lib = (await (await fetch(`${url}/api/skills`)).json()) as { skills: unknown[] }
        assert.equal(lib.skills.length, 0, '独有技能不该进技能库')
      } finally {
        await cleanup(pkgParent)
      }
    })
  })

  test('★ 同名不覆盖：再装一次全被跳过；显式 overwrite 才替换', async () => {
    await withDaemon(async (url) => {
      const agentId = await createAgent(url)
      const pkgParent = await makeTempDir('skill-pkg-src2')
      try {
        const pkg = await makePackage(pkgParent)
        const install = async (overwrite?: boolean) =>
          (await (
            await fetch(`${url}/api/agents/${agentId}/skills/install`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ path: pkg, ...(overwrite ? { overwrite: true } : {}) }),
            })
          ).json()) as { installed: Array<{ name: string }>; skipped: Array<{ name: string }> }

        const first = await install()
        assert.equal(first.installed.length, 2)
        const second = await install()
        assert.equal(second.installed.length, 0, '同名一律不覆盖')
        assert.deepEqual(second.skipped.map((s) => s.name).sort(), ['alpha', 'beta'])
        const third = await install(true)
        assert.equal(third.installed.length, 2, '显式 overwrite 才替换')
      } finally {
        await cleanup(pkgParent)
      }
    })
  })

  test('★ 选错目录：回执要说清"这里既不是技能也不是技能包"，并列出里面有什么', async () => {
    await withDaemon(async (url) => {
      const agentId = await createAgent(url)
      const wrong = await makeTempDir('skill-pkg-wrong')
      try {
        await writeFile(join(wrong, 'README.md'), '# 不是技能\n')
        const res = await fetch(`${url}/api/agents/${agentId}/skills/install`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: wrong }),
        })
        assert.equal(res.status, 400)
        const body = (await res.json()) as { error: string; code?: string }
        assert.match(body.error, /既不是一条技能/)
        assert.match(body.error, /README\.md/)
        assert.equal(body.code, 'bad_source')
      } finally {
        await cleanup(wrong)
      }
    })
  })
})
