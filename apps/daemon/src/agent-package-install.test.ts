import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * 智能体实体包安装（catalog v2 的 kind=agent 条目走的那条路，`POST /api/agents/install`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里钉的是三件事（每件都有"坏法"）
 * ══════════════════════════════════════════════════════════════════
 *
 *   1. **包形状缺一不可**：agent.json（名字即身份）+ instructions.md（空身份装
 *      进来不干活）。缺哪个都当场 400 说清，不许装一半。
 *   2. **名字对账**：清单声明的 name 与包里的 agent.json.name 不一致 ⇒ 拒绝。
 *      界面拿声明名判断"装没装过"，装出来的名字对不上会假绿（已装显示成未装）。
 *   3. **冲突按目录 slug 判**（D231：目录名 = 名字的 slug；slug 多对一）：有冲突
 *      不覆盖 ⇒ 409（界面弹确认）；覆盖 ⇒ 替换内容、**记忆保留**。
 *
 * 测试绝不联网（NFR-T-01）：GitHub 那条路注入假 fetch，本地路径那条直接写目录。
 */

/** 假 GitHub：一张 `路径 → 内容` 的表，按 contents/raw 两个协议来假装。 */
function fakeGithub(files: Record<string, string>): typeof fetch {
  return (async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const contents = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/(.*?)(?:\?|$)/.exec(url)
    if (contents) {
      const dir = contents[1] ?? ''
      const names = new Map<string, { type: 'file' | 'dir'; path: string; size: number }>()
      for (const path of Object.keys(files)) {
        if (dir !== '' && !path.startsWith(`${dir}/`)) continue
        const rest = dir === '' ? path : path.slice(dir.length + 1)
        const [head, ...tail] = rest.split('/')
        if (!head) continue
        const full = dir === '' ? head : `${dir}/${head}`
        if (tail.length > 0) names.set(head, { type: 'dir', path: full, size: 0 })
        else {
          names.set(head, {
            type: 'file',
            path: full,
            size: Buffer.byteLength(files[path]!, 'utf8'),
          })
        }
      }
      const entries = [...names.entries()].map(([name, e]) => ({
        name,
        path: e.path,
        type: e.type,
        ...(e.type === 'file'
          ? { size: e.size, download_url: `https://raw.githubusercontent.com/o/r/main/${e.path}` }
          : {}),
      }))
      return new Response(JSON.stringify(entries), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const raw = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(.*)$/.exec(url)
    if (raw) {
      const content = files[raw[1]!]
      if (content === undefined) return new Response('not found', { status: 404 })
      return new Response(content, { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
}

const PACKAGE = {
  'agents/writer/agent.json': '{"name":"写作员"}',
  'agents/writer/instructions.md': '你是写作员。',
  'agents/writer/skills/plan/SKILL.md': '# 计划\n\n先搭骨架再填肉。',
  'agents/writer/skills/plan/template.md': '模板',
  'agents/writer/scripts/run.sh': 'echo hi',
  'agents/writer/memory.jsonl': '{"seq":1,"at":1,"op":"put","id":"x","value":"别人的记忆"}',
}

async function withDaemon<T>(fn: (url: string, dir: string) => Promise<T>): Promise<T> {
  const dir = await makeTempDir('agent-package-install')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    workRoot: join(dir, 'work'),
    skillsRoot: join(dir, 'skills'),
    fetchImpl: fakeGithub(PACKAGE),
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
    return await fn(d.url, dir)
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

async function installAgent(
  url: string,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${url}/api/agents/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('★ 智能体实体包安装（GitHub url 路）', () => {
  test('★★★ 装成一个完整智能体：名字/指令/独有技能落盘，本机字段在装的时候填', async () => {
    await withDaemon(async (url, dir) => {
      const res = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
      })
      assert.equal(res.status, 201)
      const agent = res.body['agent'] as Record<string, unknown>
      assert.equal(agent['name'], '写作员')
      // ★ 不随包的字段在装的时候填（见 agent-package.ts 文件头）
      assert.equal(agent['runtimeKey'], 'default', '跟随全局默认 CLI')
      assert.equal(agent['memoryEnabled'], false, '与「新建的智能体」同一默认')
      assert.equal(agent['model'], null)
      assert.equal(agent['workDir'], null)
      assert.equal(agent['builtin'], undefined, '不是内置')
      assert.equal(
        Array.isArray(agent['skillIds']) ? (agent['skillIds'] as unknown[]).length : -1,
        0,
        '独有技能是文件资产，不进 skillIds',
      )

      // 磁盘形状与 D231 逐字相同：agents/<slug>/agent.json + instructions.md
      const agentJson = JSON.parse(
        await readFile(join(dir, 'agents', '写作员', 'agent.json'), 'utf8'),
      ) as { name: string }
      assert.equal(agentJson.name, '写作员')
      const instructions = await readFile(join(dir, 'agents', '写作员', 'instructions.md'), 'utf8')
      assert.equal(instructions, '你是写作员。')

      // 包内技能落成独有技能（含支持文件；脚本带可执行位名单）
      const planMd = await readFile(
        join(dir, 'agents', '写作员', 'skills', 'plan', 'SKILL.md'),
        'utf8',
      )
      assert.match(planMd, /先搭骨架/)
      // 支持文件随包落盘（D288：只有 SKILL.md 的技能是坏的，坏得很安静）
      assert.equal(
        await readFile(join(dir, 'agents', '写作员', 'skills', 'plan', 'template.md'), 'utf8'),
        '模板',
      )
      // ★ 包里的 memory.jsonl 不许落盘（记忆是本机专属）——进 ignored
      await assert.rejects(() =>
        readFile(join(dir, 'agents', '写作员', 'memory.jsonl'), 'utf8'),
      )
      const ignored = res.body['ignored'] as Array<{ path: string }>
      assert.ok(ignored.some((i) => i.path === 'memory.jsonl'), 'memory.jsonl 要如实说明没装')
      const included = res.body['includedSkills'] as Array<{ name: string }>
      assert.deepEqual(included, [{ name: 'plan' }])
    })
  })

  test('★★★ 清单声明的名字与包里的名字不一致 ⇒ 400 name_mismatch（对账，不假绿）', async () => {
    await withDaemon(async (url) => {
      const res = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '别的人',
      })
      assert.equal(res.status, 400)
      assert.equal(res.body['code'], 'name_mismatch')
    })
  })

  test('★ 链接指向不存在的目录 ⇒ 400（GitHub 404，取包那关的规矩）', async () => {
    await withDaemon(async (url) => {
      const res = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/nope' },
        name: '写作员',
      })
      assert.equal(res.status, 400)
    })
  })

  test('★ 冲突不覆盖 ⇒ 409 name_taken；确认覆盖 ⇒ 200，内容替换、记忆保留', async () => {
    await withDaemon(async (url, dir) => {
      // 先装一次（201）
      const first = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
      })
      assert.equal(first.status, 201)
      const firstId = (first.body['agent'] as { id: string }).id
      // 模拟"使用者的记忆"：往目录里放一份 memory.jsonl（覆盖后必须原样留着）
      await writeFile(join(dir, 'agents', '写作员', 'memory.jsonl'), '使用者的记忆\n')

      // 再装一次：不覆盖 ⇒ 409
      const clash = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
      })
      assert.equal(clash.status, 409)
      assert.equal(clash.body['code'], 'name_taken')

      // 确认覆盖 ⇒ 200，新 id，记忆原样
      const overwritten = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
        overwrite: true,
      })
      assert.equal(overwritten.status, 200)
      const secondId = (overwritten.body['agent'] as { id: string }).id
      assert.notEqual(secondId, firstId, '覆盖 = 换了一条新记录')
      assert.equal(
        await readFile(join(dir, 'agents', '写作员', 'memory.jsonl'), 'utf8'),
        '使用者的记忆\n',
        '记忆永远不动（它是使用者的数据，不是包的内容）',
      )
    })
  })
})

describe('★ 智能体实体包安装（本地 path 路）', () => {
  test('★★★ 本地目录即包：校验 + 落盘，缺 instructions.md ⇒ 400 说清', async () => {
    const dir = await makeTempDir('agent-package-local')
    const pkgDir = join(dir, 'agents', 'writer')
    await mkdir(join(pkgDir, 'skills', 'plan'), { recursive: true })
    await writeFile(join(pkgDir, 'agent.json'), '{"name":"写作员"}')
    await writeFile(join(pkgDir, 'skills', 'plan', 'SKILL.md'), '# 计划')
    const d = await startDaemon({
      dataDir: join(dir, 'data'),
      port: 0,
      fsync: false,
      workRoot: join(dir, 'work'),
      skillsRoot: join(dir, 'skills'),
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
      // 缺 instructions.md ⇒ 400，说清缺的是什么
      const missing = await installAgent(d.url, { source: { kind: 'path', path: pkgDir } })
      assert.equal(missing.status, 400)
      assert.equal(missing.body['code'], 'missing_instructions')

      // 补上 instructions.md ⇒ 201
      await writeFile(join(pkgDir, 'instructions.md'), '你是写作员。')
      const ok = await installAgent(d.url, { source: { kind: 'path', path: pkgDir } })
      assert.equal(ok.status, 201)
      const agent = ok.body['agent'] as Record<string, unknown>
      assert.equal(agent['name'], '写作员')
      assert.equal(
        await readFile(join(dir, 'data', 'agents', '写作员', 'instructions.md'), 'utf8'),
        '你是写作员。',
      )
      // 包内技能落盘
      assert.equal(
        await readFile(join(dir, 'data', 'agents', '写作员', 'skills', 'plan', 'SKILL.md'), 'utf8'),
        '# 计划',
      )
    } finally {
      await d.close()
      await cleanup(dir)
    }
  })
})
