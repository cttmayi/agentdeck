import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { checkStaticConventions } from './workflow-candidate.ts'

/**
 * ★★ D397：**生成者自己调的自查工具**（`material/orchestration/tools/check.mjs`）。
 *
 * 使用者的要求：「编排生成者自己去调用静态检查工具和动态模拟执行来检查错误，然后直接修复」
 * ——所以它不是"平台生成一份报告"，而是随资料注入到工作目录里的一个命令，模型自己跑。
 *
 * 这一组判据钉两件事：
 *   ① **工具真的能跑**（拿真 node 跑夹具目录）：干净 ⇒ 退出码 0；绝对路径 ⇒ 退出码 1
 *      且点名那条路径；`agent()` 构造了没 await ⇒ 提示"等于不存在"；语法错 ⇒ 不算崩溃；
 *   ② **它与平台那套静态判据不许漂**：同一份夹具上，工具的发现要和
 *      `checkStaticConventions` 的发现对得上（两处实现，必须由判据盯着——这是本仓库
 *      最恨的"两处权威"）。
 */
const TOOL = fileURLToPath(
  new URL('../../../docs/material/orchestration/tools/check.mjs', import.meta.url),
)

interface RunResult {
  code: number
  out: string
}

/** 在工作目录里铺一个候选（不建 workflow.json：工具只认 main.js + agents/）。 */
async function makeDraft(
  workDir: string,
  dir: string,
  files: { mainJs?: string; agents?: Record<string, string>; withAgentJson?: boolean },
): Promise<void> {
  const base = join(workDir, 'workflow-draft', dir)
  await mkdir(base, { recursive: true })
  if (files.mainJs !== undefined) await writeFile(join(base, 'main.js'), files.mainJs, 'utf8')
  for (const [name, instructions] of Object.entries(files.agents ?? {})) {
    await mkdir(join(base, 'agents', name), { recursive: true })
    await writeFile(join(base, 'agents', name, 'instructions.md'), instructions, 'utf8')
    if (files.withAgentJson === true) {
      await writeFile(join(base, 'agents', name, 'agent.json'), JSON.stringify({ name }), 'utf8')
    }
  }
}

function runTool(cwd: string, args: string[]): RunResult {
  try {
    const out = execFileSync(process.execPath, [TOOL, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, out }
  } catch (err) {
    const e = err as { status?: number; stdout?: string }
    return { code: e.status ?? -1, out: String(e.stdout ?? '') }
  }
}

describe('★★ D397：编排自查工具（生成者自己跑的那个命令）', () => {
  test('干净的候选 ⇒ 退出码 0，并说明预演跑了', async () => {
    const root = await makeTempDir('check-tool')
    try {
      await makeDraft(root, 'clean', {
        mainJs:
          "const 写作 = agent('写作员')\nawait flow([写作], '{{task}}')\n",
        agents: { 写作员: '你是写作员。\n\n落盘：终稿-2026-11-23.md\n' },
      })
      const r = runTool(root, ['workflow-draft/clean'])
      assert.equal(r.code, 0, r.out)
      assert.ok(r.out.includes('预演'), r.out)
      assert.ok(r.out.includes('没查出问题'), r.out)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 绝对路径 ⇒ 退出码 1 并点名那条路径（最贵的一类错）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      await makeDraft(root, 'abs', {
        mainJs: "const 写作 = agent('写作员')\nawait 写作.run('写到 /Users/ling/agentdeck-workspace/wf/a.md')\n",
        agents: { 写作员: '你是写作员。\n\n落盘：终稿.md\n' },
      })
      const r = runTool(root, ['workflow-draft/abs'])
      assert.equal(r.code, 1, r.out)
      assert.ok(r.out.includes('/Users/ling/agentdeck-workspace/wf/a.md'), r.out)
      assert.ok(r.out.includes('相对路径'), '要给出改法' )
    } finally {
      await cleanup(root)
    }
  })

  test('★★ `agent()` 构造了没 await ⇒ 提示"等于不存在"（惰性语义）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      const lazyDir = join(root, 'workflow-draft', 'lazy')
      await makeDraft(root, 'lazy', {
        mainJs:
          "const 写作 = agent('写作员')\nconst 孤零零 = agent('孤儿')\nawait flow([写作], '{{task}}')\n",
        agents: { 写作员: '写。\n落盘：终稿.md\n', 孤儿: '没人用的那个人。' },
      })
      // 没有内置情景了 ⇒ 想预演就得自己写 mock；缺一个 agent 会另报"情景不完整"
      await mkdir(lazyDir, { recursive: true })
      await writeFile(join(lazyDir, 'mock.json'), JSON.stringify({ scenarios: { 顺利: { 写作员: ['写好了'], 孤儿: ['孤儿的产出'] } } }), 'utf8')
      const r = runTool(root, ['workflow-draft/lazy'])
      assert.ok(r.out.includes("agent('孤儿')"), r.out)
      assert.ok(r.out.includes('一次都没被执行'), r.out)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ `parallel(...)` 没 await ⇒ 一支都没跑（引擎的 parallel 是 thenable 数组）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      const pd = join(root, 'workflow-draft', 'parallel-no-await')
      await makeDraft(root, 'parallel-no-await', {
        mainJs:
          "const 采集 = agent('采集员')\nparallel(采集, ['一个', '两个'])\nawait flow([], '{{task}}')\n",
        agents: { 采集员: '采集。\n落盘：raw.md\n' },
      })
      await mkdir(pd, { recursive: true })
      await writeFile(join(pd, 'mock.json'), JSON.stringify({ scenarios: { 顺利: { 采集员: ['采集好了'] } } }), 'utf8')
      const r = runTool(root, ['workflow-draft/parallel-no-await'])
      assert.ok(r.out.includes("agent('采集员')"), r.out)
      assert.ok(r.out.includes('一次都没被执行') || r.out.includes('一次都没'), r.out)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 顶层 return 提示、**判定函数里的 return 不提示**（D261 的口径，别误伤）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      // 判定函数体里的 return 是它自己的返回值——正常写法
      await makeDraft(root, 'guard-return', {
        mainJs:
          "const 审校 = agent('审校员', (意见) => { return { result: 'pass', message: String(意见) } })\nconst 写作 = agent('写作员')\nawait loop(写作, 审校, '{{task}}', { maxRounds: 2 })\n",
        agents: { 审校员: '审。\n落盘：a.md\n', 写作员: '写。\n' },
      })
      const ok = runTool(root, ['workflow-draft/guard-return'])
      assert.equal(ok.code, 0, ok.out)
      // ⚠️ 别用 `out.includes('return')`：目录名 `guard-return` 本身就带这个词（第一版就这么红的）
      assert.equal(
        ok.out.includes('返回值不会出现在任何地方'),
        false,
        `判定函数里的 return 不该被提示：\n${ok.out}`,
      )

      // 顶层的 return：死代码（返回值没人看），要提示
      await makeDraft(root, 'top-return', {
        mainJs: "const 写作 = agent('写作员')\nconst r = await flow([写作], 'x')\nreturn r.message\n",
        agents: { 写作员: '写。\n落盘：终稿.md\n' },
      })
      const bad = runTool(root, ['workflow-draft/top-return'])
      assert.ok(bad.out.includes('顶层'), `顶层 return 要提示：\n${bad.out}`)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 工具里**没有内置情景**：没有 mock.json 就跳过预演（静态照做）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      await makeDraft(root, 'nomock', {
        mainJs: "const 写作 = agent('写作员')\nawait flow([写作], '{{task}}')\n",
        agents: { 写作员: '写。\n落盘：终稿.md\n' },
      })
      const r = runTool(root, ['workflow-draft/nomock'])
      assert.equal(r.code, 0, r.out)
      assert.ok(r.out.includes('跳过预演'), `要说清"没有 mock 就没预演"：\n${r.out}`)
      assert.equal(r.out.includes('预演（通过）'), false, '不该再有内置情景')
      assert.equal(r.out.includes('一次都没被执行'), false, '没预演就别拿"没被执行"当结论')
    } finally {
      await cleanup(root)
    }
  })

  test('★★ mock.json 可以写**多个**具名情景，含异常态回复', async () => {
    const root = await makeTempDir('check-tool')
    try {
      const dir = join(root, 'workflow-draft', 'mocked')
      await makeDraft(root, 'mocked', {
        mainJs:
          "const 写作 = agent('写作员')\nconst 审校 = agent('审校员', (意见) => (String(意见).includes('不通过') ? { result: 'fail', message: String(意见) } : { result: 'pass', message: String(意见) }))\nawait loop(写作, 审校, '{{task}}', { maxRounds: 3 })\n",
        agents: { 写作员: '写。\n落盘：终稿.md\n', 审校员: '审。\n' },
      })
      await writeFile(
        join(dir, 'mock.json'),
        JSON.stringify({
          scenarios: {
            返工后通过: { 审校员: ['不通过：第一轮要改', '结论：通过'] },
            执行失败: { 写作员: [{ ok: false, error: '模拟这一步挂了' }] },
          },
        }),
        'utf8',
      )
      const r = runTool(root, ['workflow-draft/mocked'])
      assert.ok(r.out.includes('预演（返工后通过）'), r.out)
      assert.ok(r.out.includes('把关循环 1/1 通过'), `返工后应当通过：\n${r.out}`)
      assert.ok(r.out.includes('预演（执行失败）'), r.out)
      assert.ok(r.out.includes('模拟这一步挂了'), `异常态要原样带出来：\n${r.out}`)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ mock.json：生成者自己定 agent 的回复序列，工具按它模拟（相当于测试夹具）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      const dir = join(root, 'workflow-draft', 'mocked')
      await makeDraft(root, 'mocked', {
        mainJs:
          "const 写作 = agent('写作员')\nconst 审校 = agent('审校员', (意见) => (String(意见).includes('不通过') ? { result: 'fail', message: String(意见) } : { result: 'pass', message: String(意见) }))\nawait loop(写作, 审校, '{{task}}', { maxRounds: 3 })\n",
        agents: { 写作员: '写。\n落盘：终稿.md\n', 审校员: '审。\n' },
      })
      // 第 1 轮打回、第 2 轮通过 ⇒ mock 情景应当是"跑了 2 轮执行"
      await writeFile(
        join(dir, 'mock.json'),
        JSON.stringify({ replies: { 审校员: ['不通过：第一轮要改', '结论：通过'] } }),
        'utf8',
      )
      const r = runTool(root, ['workflow-draft/mocked'])
      assert.ok(r.out.includes('预演（mock.json）'), r.out)
      assert.ok(r.out.includes('把关循环 1/1 通过'), `返工后应当通过：\n${r.out}`)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ 情景缺 agent ⇒ 点名提示（夹具写不全，结论不可信）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      const dir = join(root, 'workflow-draft', 'incomplete')
      await makeDraft(root, 'incomplete', {
        mainJs: "const 甲 = agent('甲')\nconst 乙 = agent('乙')\nawait flow([甲, 乙], '{{task}}')\n",
        agents: { 甲: '甲。\n落盘：a.md\n', 乙: '乙。\n' },
      })
      // 只写一个人的回复：另一个会静默退回默认 ⇒ 必须点名
      await writeFile(join(dir, 'mock.json'), JSON.stringify({ scenarios: { 一半: { 甲: ['甲的输出'] } } }), 'utf8')
      const r = runTool(root, ['workflow-draft/incomplete'])
      assert.ok(r.out.includes('情景「一半」'), r.out)
      assert.ok(r.out.includes('「乙」'), `缺的那个人要点名：\n${r.out}`)
      assert.ok(r.out.includes('不是你以为的那条路'), `要说清后果：\n${r.out}`)
    } finally {
      await cleanup(root)
    }
  })

  test('★★ `--scaffold` 把每个 agent 都列出来（先列全，再逐个填）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      await makeDraft(root, 'scaffold', {
        mainJs: "const 甲 = agent('甲')\nconst 乙 = agent('乙')\nawait flow([甲, 乙], '{{task}}')\n",
        agents: { 甲: '甲。\n落盘：a.md\n', 乙: '乙。\n' },
      })
      const r = runTool(root, ['--scaffold', 'workflow-draft/scaffold'])
      assert.ok(r.out.includes('2 个 agent'), r.out)
      const written = JSON.parse(
        await readFile(join(root, 'workflow-draft', 'scaffold', 'mock.json'), 'utf8'),
      ) as { scenarios: Record<string, Record<string, string[]>> }
      const names = Object.keys(written.scenarios['正常'] ?? {}).sort()
      assert.deepEqual(names, ['乙', '甲'], '骨架里每个 agent 都要有一行')
    } finally {
      await cleanup(root)
    }
  })

  test('★ mock.json 写坏了 ⇒ 忽略并提示，不让工具崩', async () => {
    const root = await makeTempDir('check-tool')
    try {
      const dir = join(root, 'workflow-draft', 'badmock')
      await makeDraft(root, 'badmock', {
        mainJs: "const 写作 = agent('写作员')\nawait flow([写作], 'x')\n",
        agents: { 写作员: '写。\n落盘：终稿.md\n' },
      })
      await writeFile(join(dir, 'mock.json'), '[1, 2]', 'utf8')
      const r = runTool(root, ['workflow-draft/badmock'])
      assert.equal(r.code, 0, r.out)
      assert.ok(r.out.includes('mock.json'), r.out)
    } finally {
      await cleanup(root)
    }
  })

  test('★ 列表形式的 `- 落盘：x.md` 也算写明了交付物（真实生成结果就是这种形状）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      await makeDraft(root, 'bullet', {
        mainJs: "const 写作 = agent('写作员')\nawait flow([写作], '{{task}}')\n",
        agents: { 写作员: '步骤：\n- 写周报\n- 落盘：终稿-2026-11-23.md\n' },
      })
      const r = runTool(root, ['workflow-draft/bullet'])
      assert.equal(r.code, 0, r.out)
      assert.equal(r.out.includes('没有任何人写'), false, `列表形式应当算写明：\n${r.out}`)
    } finally {
      await cleanup(root)
    }
  })

  test('语法错 ⇒ 报 ❌ 且工具自己别崩（退出码 1）', async () => {
    const root = await makeTempDir('check-tool')
    try {
      await makeDraft(root, 'broken', { mainJs: 'await flow([' })
      const r = runTool(root, ['workflow-draft/broken'])
      assert.equal(r.code, 1, r.out)
      assert.ok(r.out.includes('语法错误'), r.out)
    } finally {
      await cleanup(root)
    }
  })

  test('★ 与平台判据不许漂：同一份夹具，两边的发现对得上', async () => {
    const cases: Array<{ dir: string; mainJs: string; agents: Record<string, string> }> = [
      {
        dir: 'abs',
        mainJs: "await agent('写作员').run('写到 /home/me/x.md')\n",
        agents: { 写作员: '写。\n落盘：终稿.md\n' },
      },
      {
        dir: 'promise',
        mainJs: "await agent('选材').run('选')\n",
        agents: { 选材: '每期选一篇不重复的。\n落盘：选题.md\n' },
      },
      {
        dir: 'two-deliverables',
        mainJs: "await agent('甲').run('x')\n",
        agents: { 甲: '落盘：a.md\n', 乙: '落盘：b.md\n' },
      },
    ]
    for (const c of cases) {
      const root = await makeTempDir('check-tool-drift')
      try {
        await makeDraft(root, c.dir, { mainJs: c.mainJs, agents: c.agents })
        const tool = runTool(root, [`workflow-draft/${c.dir}`])
        const platform = checkStaticConventions({
          code: c.mainJs,
          agents: Object.entries(c.agents).map(([name, text]) => ({ name, text })),
        })
        const platformHasError = platform.some((p) => p.level === 'error')
        const platformHasWarn = platform.some((p) => p.level === 'warn')
        assert.equal(tool.code === 1, platformHasError, `${c.dir}：工具退出码与平台 error 判级要一致\n${tool.out}`)
        if (platformHasWarn) {
          assert.ok(tool.out.includes('⚠️'), `${c.dir}：平台有 warn，工具也该提\n${tool.out}`)
        }
      } finally {
        await cleanup(root)
      }
    }
  })
})
