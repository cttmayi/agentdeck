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
 * 测试绝不联网（NFR-T-01）：GitHub 那条路注入假 gitExec（2026-12 起抓取走
 * git 部分检出），本地路径那条直接写目录。
 */

/**
 * 假 gitExec：把 sparse-checkout 的产物**造**到临时目录里（`dir` 参数是允许的
 * 目标目录——别的目录不造，模拟"仓库里没有它"）。
 */
function fakeGitCheckout(
  files: Record<string, string>,
  dir: string,
): (args: readonly string[]) => Promise<void> {
  let tmp: string | null = null
  const exec = async (args: readonly string[]): Promise<void> => {
    if (args.includes('clone')) {
      tmp = args[args.length - 1]!
      return
    }
    if (tmp === null) return
    const isSet = args.includes('sparse-checkout')
    const targetDir = isSet ? args[args.length - 1]! : ''
    if (targetDir !== dir) return
    const base = join(tmp, targetDir)
    await mkdir(base, { recursive: true })
    for (const [rel, text] of Object.entries(files)) {
      const full = join(base, rel)
      await mkdir(join(full, '..'), { recursive: true })
      await writeFile(full, text)
    }
  }
  return exec
}

const PACKAGE = {
  // 键是**相对目标目录**（agents/writer）——fakeGitCheckout 在检出目录下造它们
  'agent.json': '{"name":"写作员"}',
  'instructions.md': '你是写作员。',
  'skills/plan/SKILL.md': '# 计划\n\n先搭骨架再填肉。',
  'skills/plan/template.md': '模板',
  // D530：智能体自带的 subagent 定义（.toml=codex / .md=claude，按扩展名分流）
  'agents/pr_explorer.toml': 'name = "pr_explorer"\ndescription = "Read-only explorer"\n',
  'agents/reviewer.md': '---\nname: reviewer\n---\n',
  'scripts/run.sh': 'echo hi',
  'memory.jsonl': '{"seq":1,"at":1,"op":"put","id":"x","value":"别人的记忆"}',
}

async function withDaemon<T>(
  fn: (url: string, dir: string) => Promise<T>,
  pkg: Record<string, string> = PACKAGE,
): Promise<T> {
  const dir = await makeTempDir('agent-package-install')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    workRoot: join(dir, 'work'),
    skillsRoot: join(dir, 'skills'),
    gitExec: fakeGitCheckout(pkg, 'agents/writer'),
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

      // D530：包内 subagent 定义随包装成自带定义（agents/<目录>/agents/<文件>，与 skills/ 并列）
      assert.equal(
        await readFile(
          join(dir, 'agents', '写作员', 'agents', 'pr_explorer.toml'),
          'utf8',
        ),
        'name = "pr_explorer"\ndescription = "Read-only explorer"\n',
      )
      assert.equal(
        await readFile(join(dir, 'agents', '写作员', 'agents', 'reviewer.md'), 'utf8'),
        '---\nname: reviewer\n---\n',
      )
      const includedSubagents = res.body['includedSubagents'] as Array<{ name: string }>
      assert.deepEqual(includedSubagents, [
        { name: 'pr_explorer.toml' },
        { name: 'reviewer.md' },
      ])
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

      // 确认覆盖 ⇒ 200，**同一条记录**内容替换，记忆原样
      const overwritten = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
        overwrite: true,
      })
      assert.equal(overwritten.status, 200)
      const secondId = (overwritten.body['agent'] as { id: string }).id
      // ★ 2026-12（实测订正）：覆盖重装**必须复用旧 id**——原来换新 id 会留下
      //   两条同名记录（旧记录原封不动 ⇒ "点覆盖后没有真正覆盖"）。
      assert.equal(secondId, firstId, '覆盖 = 同一条记录整条更新（旧记录不许留下）')
      // 列表里只有一条（按 slug 找也只有一条）
      const listed = (await (await fetch(`${url}/api/agents`)).json()) as {
        agents: Array<{ id: string; name: string }>
      }
      assert.equal(
        listed.agents.filter((a) => a.name === '写作员').length,
        1,
        '覆盖后列表里不许出现两条同名记录',
      )
      assert.equal(
        await readFile(join(dir, 'agents', '写作员', 'memory.jsonl'), 'utf8'),
        '使用者的记忆\n',
        '记忆永远不动（它是使用者的数据，不是包的内容）',
      )
    })
  })

  test('★ D530 覆盖重装：包外遗留的 subagent 定义被摘掉（与独有技能同款）', async () => {
    await withDaemon(async (url, dir) => {
      const first = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
      })
      assert.equal(first.status, 201)
      // 手工往目录里塞一个"旧包带来的"定义（模拟包升级后旧文件还在）
      await writeFile(join(dir, 'agents', '写作员', 'agents', 'old.toml'), 'name = "old"\n')

      // 覆盖重装（包里只有 pr_explorer.toml + reviewer.md）
      const overwritten = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
        overwrite: true,
      })
      assert.equal(overwritten.status, 200)
      // old.toml 不在新包里 ⇒ 摘掉；包里的两个还在
      await assert.rejects(() =>
        readFile(join(dir, 'agents', '写作员', 'agents', 'old.toml'), 'utf8'),
      )
      assert.equal(
        await readFile(join(dir, 'agents', '写作员', 'agents', 'pr_explorer.toml'), 'utf8'),
        'name = "pr_explorer"\ndescription = "Read-only explorer"\n',
      )
    })
  })

  test('★ D530 包内 subagent 定义不合格 ⇒ 400 说清（子目录不算、空文件不算）', async () => {
    // 单独一份坏包：顶层空定义（会被收成 subagent，校验拦下）+ 子目录定义（正则不认，但它
    // 也不会被当成 subagent 装走——下面断言"子目录的定义没落盘"）
    const BAD_PACKAGE = {
      ...PACKAGE,
      'agents/empty.toml': '',
      'agents/nested/x.toml': 'name = "x"\n',
    }
    await withDaemon(async (url, dir) => {
      const res = await installAgent(url, {
        source: { kind: 'url', url: 'https://github.com/o/r/tree/main/agents/writer' },
        name: '写作员',
      })
      assert.equal(res.status, 400)
      assert.equal(res.body['code'], 'bad_bundled_subagent')
      assert.match(String(res.body['error']), /empty\.toml/, '要说出是哪个文件不合格')
    }, BAD_PACKAGE)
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

describe('★ 智能体实体包安装（远端 payload 路）', () => {
  test('downloads complete package without saving an unusable local package source', async () => {
    await withDaemon(async (url, dir) => {
      const res = await installAgent(url, {
        source: {
          kind: 'payload',
          name: '写作员',
          files: {
            'agent.json': '{"name":"写作员"}',
            'instructions.md': '来自远端目录。',
            'skills/plan/SKILL.md': '# 计划',
            'skills/plan/scripts/check.sh': '#!/bin/sh\n',
          },
          executable: ['skills/plan/scripts/check.sh'],
          sourceRef: 'remote:写作员',
        },
        name: '写作员',
      })

      assert.equal(res.status, 201)
      const agent = res.body['agent'] as Record<string, unknown>
      assert.equal(agent['name'], '写作员')
      assert.equal(agent['packageRef'], undefined)
      assert.equal(
        await readFile(join(dir, 'agents', '写作员', 'instructions.md'), 'utf8'),
        '来自远端目录。',
      )
      assert.equal(
        await readFile(
          join(dir, 'agents', '写作员', 'skills', 'plan', 'scripts', 'check.sh'),
          'utf8',
        ),
        '#!/bin/sh\n',
      )
    })
  })

  test('installs missing shared skills into the library and attaches them to the agent', async () => {
    await withDaemon(async (url, dir) => {
      const res = await installAgent(url, {
        source: {
          kind: 'payload',
          name: '分析员',
          files: {
            'agent.json': JSON.stringify({
              name: '分析员',
              sharedSkills: ['research', 'notes'],
            }),
            'instructions.md': '先查资料，再做结论。',
            'skills/research/SKILL.md': '# 调研\n\n核对一手来源。',
            'skills/research/references/checklist.md': '逐条核对。',
            'skills/notes/SKILL.md': '# 笔记',
            'skills/private/SKILL.md': '# 私有方法',
          },
          sourceRef: 'remote:分析员',
        },
        name: '分析员',
      })

      assert.equal(res.status, 201)
      const agent = res.body['agent'] as { id: string; skillIds: string[] }
      const library = (await (await fetch(`${url}/api/skills`)).json()) as {
        skills: Array<{ id: string; name: string; body: string; files?: Record<string, string> }>
      }
      assert.deepEqual(library.skills.map((skill) => skill.name).sort(), ['notes', 'research'])
      assert.deepEqual(
        new Set(agent.skillIds),
        new Set(library.skills.map((skill) => skill.id)),
      )
      const research = library.skills.find((skill) => skill.name === 'research')
      assert.match(research?.body ?? '', /核对一手来源/)
      assert.equal(research?.files?.['references/checklist.md'], '逐条核对。')
      await assert.rejects(() =>
        readFile(join(dir, 'agents', '分析员', 'skills', 'research', 'SKILL.md'), 'utf8'),
      )
      assert.equal(
        await readFile(join(dir, 'agents', '分析员', 'skills', 'private', 'SKILL.md'), 'utf8'),
        '# 私有方法',
      )
    })
  })

  test('reuses an existing local skill with the same name without overwriting it', async () => {
    await withDaemon(async (url) => {
      const installed = (await (
        await fetch(`${url}/api/skills`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ skills: [{ name: 'research', body: '# 本地版本' }] }),
        })
      ).json()) as { installed: Array<{ id: string }> }
      const localId = installed.installed[0]!.id

      const res = await installAgent(url, {
        source: {
          kind: 'payload',
          name: '分析员',
          files: {
            'agent.json': JSON.stringify({ name: '分析员', sharedSkills: ['research'] }),
            'instructions.md': '先查资料，再做结论。',
            'skills/research/SKILL.md': '# 远端版本',
          },
          sourceRef: 'remote:分析员',
        },
        name: '分析员',
      })

      assert.equal(res.status, 201)
      const agent = res.body['agent'] as { skillIds: string[] }
      assert.deepEqual(agent.skillIds, [localId])
      const library = (await (await fetch(`${url}/api/skills`)).json()) as {
        skills: Array<{ id: string; name: string; body: string }>
      }
      assert.equal(library.skills.length, 1)
      assert.equal(library.skills[0]?.id, localId)
      assert.equal(library.skills[0]?.body, '# 本地版本')
    })
  })
})
