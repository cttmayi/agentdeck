import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { agentCandidateView, readAgentCandidate, readAgentCandidates } from './agent-candidate.ts'

/**
 * **候选智能体预检**（2026-11，D256）。
 *
 * 与候选编排同一张图纸：产物写成存储形状（`agent-draft/<岗位名>/`），平台读它、校验它，
 * 界面据此画卡片。判据的选择理由：
 *   · **确定错的一定拒**：缺正文 / 名字不合法 / 技能 frontmatter 缺项 / 技能名不是 kebab-case
 *     —— 这些到了落库那一步只会换成一句更难懂的错误；
 *   · **正常形态一律放行**：没有 `agent.json`（名字 = 目录名）、没有 `skills/`（0 条配套技能）
 *     都是合法写法，不许拦（"不值得抽就 0 条"是使用者拍板的口径）。
 */

/** 铺一个候选；`mutate` 里给 `null` 表示"这个文件不要"。 */
async function makeCandidate(mutate: {
  dir?: string
  agentJson?: string | null
  instructions?: string | null
  skills?: Array<{ name: string; body: string | null; files?: Record<string, string> }>
} = {}): Promise<{ root: string; workDir: string; dir: string }> {
  const root = await makeTempDir('agent-candidate')
  const workDir = join(root, 'chat-x')
  const dir = mutate.dir ?? '会议纪要助理'
  const base = join(workDir, 'agent-draft', dir)
  await mkdir(base, { recursive: true })
  const json = mutate.agentJson === undefined ? JSON.stringify({ name: dir, runtimeKey: 'default' }) : mutate.agentJson
  if (json !== null) await writeFile(join(base, 'agent.json'), json, 'utf8')
  const instructions = mutate.instructions === undefined ? '你是会议纪要助理。\n\n## 边界（不能碰）\n- 只在工作目录写。\n' : mutate.instructions
  if (instructions !== null) await writeFile(join(base, 'instructions.md'), instructions, 'utf8')
  for (const s of mutate.skills ?? []) {
    await mkdir(join(base, 'skills', s.name), { recursive: true })
    if (s.body !== null) await writeFile(join(base, 'skills', s.name, 'SKILL.md'), s.body, 'utf8')
    for (const [rel, text] of Object.entries(s.files ?? {})) {
      await mkdir(join(base, 'skills', s.name, rel, '..'), { recursive: true })
      await writeFile(join(base, 'skills', s.name, rel), text, 'utf8')
    }
  }
  return { root, workDir, dir }
}

const GOOD_SKILL = [
  '---',
  'name: meeting-notes-format',
  'description: 会议纪要的固定形状（探针）',
  '---',
  '',
  '# 纪要格式',
  '',
  '结论 → 待办 → 未决。',
].join('\n')

/**
 * ★★ D393：**智能体的配套技能也能带脚本**。
 *
 * 以前这里只读 `SKILL.md` 的正文——生成者在 `skills/<名>/scripts/` 下写的脚本，
 * 预检看不见、入库也写不下去（`writeExclusiveSkill` 只收了 body）。而库技能与
 * 编排内建智能体的技能一直都能带（D288 整目录搬），差得没有理由。
 * 这条判据红了，说明"智能体放不了脚本"又回来了。
 */
describe('★★ D393：配套技能的支持文件（脚本）要一起收进来', () => {
  test('脚本落进 files（预检看得见，入库才写得了）', async () => {
    const { workDir, dir } = await makeCandidate({
      skills: [
        {
          name: 'meeting-notes-format',
          body: GOOD_SKILL,
          files: {
            'scripts/pick.mjs': 'console.log("pick")\n',
            'references/notes.md': '# 参考\n',
          },
        },
      ],
    })
    const out = await readAgentCandidate(workDir, dir)
    assert.equal(out.skills.length, 1)
    assert.deepEqual(Object.keys(out.skills[0]!.files).sort(), ['references/notes.md', 'scripts/pick.mjs'])
    assert.equal(out.skills[0]!.files['scripts/pick.mjs'], 'console.log("pick")\n')
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0)
  })

  test('★ 带不上的文件（二进制）要提示，不静默吞掉', async () => {
    const { workDir, dir } = await makeCandidate({
      skills: [
        { name: 'meeting-notes-format', body: GOOD_SKILL, files: { 'logo.png': '\u0000\u0001binary' } },
      ],
    })
    const out = await readAgentCandidate(workDir, dir)
    assert.equal(out.skills[0]!.files['logo.png'], undefined, '二进制不进文本树')
    assert.ok(
      out.problems.some((p) => p.level === 'warn' && p.message.includes('logo.png')),
      '没带上要让人看见（否则生成者以为脚本跟着走了）',
    )
  })
})

describe('候选智能体预检（agent-candidate）', () => {
  test('★ 正常形态：没有 agent.json 也可以（名字 = 目录名），没有配套技能也可以', async () => {
    const { root, workDir, dir } = await makeCandidate({ agentJson: null })
    const out = await readAgentCandidate(workDir, dir)
    assert.equal(out.name, dir)
    assert.equal(out.runtimeKey, 'default')
    assert.deepEqual(out.skills, [])
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0, JSON.stringify(out.problems))
    assert.ok(out.instructionsChars > 0)
    assert.equal(basename(out.absDir), dir)
    assert.equal(basename(dirname(out.absDir)), 'agent-draft')
    await cleanup(root)
  })

  test('★★ 四条硬错各拒一条：缺正文 / 名字与目录不一致 / 技能缺 frontmatter / 技能名不是 kebab', async () => {
    {
      const { root, workDir, dir } = await makeCandidate({ instructions: null })
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('instructions.md')))
      await cleanup(root)
    }
    {
      const { root, workDir, dir } = await makeCandidate({ agentJson: JSON.stringify({ name: '别的名字' }) })
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('两者要一致')))
      await cleanup(root)
    }
    {
      const { root, workDir, dir } = await makeCandidate({
        skills: [{ name: 'meeting-notes-format', body: '# 没有 frontmatter' }],
      })
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('frontmatter')))
      await cleanup(root)
    }
    {
      const { root, workDir, dir } = await makeCandidate({
        skills: [
          {
            name: '纪要格式',
            body: '---\nname: 纪要格式\ndescription: 中文名字\n---\n\n正文。\n',
          },
        ],
      })
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('kebab-case')))
      await cleanup(root)
    }
  })

  test('★ 合格的配套技能会被列出来（名字 / 描述 / 正文）', async () => {
    const { root, workDir, dir } = await makeCandidate({
      skills: [{ name: 'meeting-notes-format', body: GOOD_SKILL }],
    })
    const out = await readAgentCandidate(workDir, dir)
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0, JSON.stringify(out.problems))
    assert.equal(out.skills.length, 1)
    assert.equal(out.skills[0]?.name, 'meeting-notes-format')
    assert.ok((out.skills[0]?.description ?? '').includes('会议纪要'))
    await cleanup(root)
  })

  test('★ 一个候选都没有 ⇒ 空数组（不是报错）', async () => {
    const root = await makeTempDir('agent-candidate-empty')
    await mkdir(join(root, 'chat-x'), { recursive: true })
    assert.deepEqual(await readAgentCandidates(join(root, 'chat-x')), [])
    await cleanup(root)
  })
})

/**
 * ★★ D536（使用者：「定位可以改一下」＋「我现在想要的是"生成者能造多技能智能体"」）：
 *
 * 智能体生成者原来只会写"岗位卡 + 0~2 条技能"那一档。现在它还要能把**一整套现成东西**
 * 搬成一个智能体（pstack 那类：几十条技能、几百个支持文件、自带的 subagent 定义）。
 * 这一组判据钉的就是"搬进来的东西不会在路上悄悄掉"：
 *
 *   · `agents/*.toml|md` 要**读得到、进得了候选**（以前这一节连读都不读——自带定义整段消失，
 *     卡片上一个字都不提，这是最坏的一种成功）；
 *   · 单文件上限 64 KiB → 1 MiB（真实技能的语料/参考文档很容易过 64 KiB，实测 pstack
 *     60 条技能里 9 个文本文件超线，最大 257 KiB）；
 *   · 可执行位要跟着候选走（`scripts/*.sh` 落库后是 644 ⇒ 模型 `./x.sh` permission denied）；
 *   · 技能条数不再"超过 5 条就说你抽得太细"（那是岗位卡时代的口径）。
 */
describe('★★ D536：多技能智能体（自带 subagent 定义 / 大文件 / 可执行位 / 条数口径）', () => {
  /** 往候选里补一个平铺文件。 */
  async function writeExtra(base: string, rel: string, text: string): Promise<void> {
    const abs = join(base, rel)
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, text, 'utf8')
  }

  test('agents/<名>.toml|md 会被读进来（两种扩展名都认）', async () => {
    const { root, workDir, dir } = await makeCandidate()
    const base = join(workDir, 'agent-draft', dir)
    await writeExtra(base, 'agents/poteto-agent.toml', 'name = "poteto-agent"\n')
    await writeExtra(base, 'agents/comment-sicko.md', '---\nname: comment-sicko\n---\n正文\n')
    const out = await readAgentCandidate(workDir, dir)
    assert.deepEqual(
      out.subagents.map((s) => s.fileName).sort(),
      ['comment-sicko.md', 'poteto-agent.toml'],
    )
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0, JSON.stringify(out.problems))
    await cleanup(root)
  })

  test('★ 平铺才认：子目录 / 别的扩展名 / 空文件都当场拒（CLI 也不会读它们）', async () => {
    // 子目录
    {
      const { root, workDir, dir } = await makeCandidate()
      const base = join(workDir, 'agent-draft', dir)
      await writeExtra(base, 'agents/nested/x.toml', 'name = "x"\n')
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(
        out.problems.some((p) => p.level === 'error' && p.message.includes('平铺')),
        JSON.stringify(out.problems),
      )
      await cleanup(root)
    }
    // 扩展名不认识
    {
      const { root, workDir, dir } = await makeCandidate()
      const base = join(workDir, 'agent-draft', dir)
      await writeExtra(base, 'agents/x.json', '{}\n')
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('扩展名')))
      await cleanup(root)
    }
    // 空定义
    {
      const { root, workDir, dir } = await makeCandidate()
      const base = join(workDir, 'agent-draft', dir)
      await writeExtra(base, 'agents/x.toml', '   \n')
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(out.problems.some((p) => p.level === 'error' && p.message.includes('空的')))
      await cleanup(root)
    }
  })

  test('★★ 单文件上限放到 1 MiB：200 KiB 的支持文件要带上（64 KiB 时代会被丢）', async () => {
    const big = 'x'.repeat(200 * 1024)
    const { root, workDir, dir } = await makeCandidate({
      skills: [{ name: 'meeting-notes-format', body: GOOD_SKILL, files: { 'references/big.md': big } }],
    })
    const out = await readAgentCandidate(workDir, dir)
    assert.equal(out.problems.filter((p) => p.level === 'error').length, 0, JSON.stringify(out.problems))
    assert.equal(out.skills[0]?.files['references/big.md']?.length, big.length)
    assert.ok(
      !out.problems.some((p) => p.message.includes('references/big.md')),
      '200 KiB 现在应当带得上，不该再出现"没带上"',
    )
    await cleanup(root)
  })

  test('★ 超 1 MiB 的支持文件不带（如实记一条"没带上"，不是静默丢）', async () => {
    const { root, workDir, dir } = await makeCandidate({
      skills: [
        { name: 'meeting-notes-format', body: GOOD_SKILL, files: { 'references/huge.md': 'y'.repeat(1024 * 1024 + 10) } },
      ],
    })
    const out = await readAgentCandidate(workDir, dir)
    assert.equal(out.skills[0]?.files['references/huge.md'], undefined)
    assert.ok(out.problems.some((p) => p.level === 'warn' && p.message.includes('没带上')))
    await cleanup(root)
  })

  test('★★ 可执行位：源目录 +x 的脚本进 executable（落库才不会变成 644）', async () => {
    const { root, workDir, dir } = await makeCandidate({
      skills: [
        {
          name: 'meeting-notes-format',
          body: GOOD_SKILL,
          files: { 'scripts/run.sh': '#!/bin/sh\necho hi\n', 'references/notes.md': '# 参考\n' },
        },
      ],
    })
    const base = join(workDir, 'agent-draft', dir, 'skills', 'meeting-notes-format')
    await chmod(join(base, 'scripts/run.sh'), 0o755)
    const out = await readAgentCandidate(workDir, dir)
    const ex = out.skills[0]?.executable ?? []
    assert.ok(ex.includes('scripts/run.sh'), JSON.stringify(ex))
    assert.ok(!ex.includes('references/notes.md'), JSON.stringify(ex))
    await cleanup(root)
  })

  test('★★ 技能条数：20 条不提示，21 条才提示（且说的是"每轮清单变长"，不是"抽得太细"）', async () => {
    const mk = (n: number): Array<{ name: string; body: string }> =>
      Array.from({ length: n }, (_, i) => ({
        name: `skill-${String(i)}`,
        body: GOOD_SKILL.replace('name: meeting-notes-format', `name: skill-${String(i)}`),
      }))
    // 20 条：静默
    {
      const { root, workDir, dir } = await makeCandidate({ skills: mk(20) })
      const out = await readAgentCandidate(workDir, dir)
      assert.equal(out.skills.length, 20)
      assert.ok(
        !out.problems.some((p) => p.message.includes('条配套技能')),
        `20 条不该提示条数：${JSON.stringify(out.problems)}`,
      )
      await cleanup(root)
    }
    // 21 条：提示一次，且话术是成本事实
    {
      const { root, workDir, dir } = await makeCandidate({ skills: mk(21) })
      const out = await readAgentCandidate(workDir, dir)
      const note = out.problems.find((p) => p.message.includes('条配套技能'))
      assert.ok(note, JSON.stringify(out.problems))
      assert.ok(!note!.message.includes('抽得太细'), '不该再劝退')
      assert.ok(note!.message.includes('清单'), '要说的是"每轮清单会变长"这个事实')
      await cleanup(root)
    }
  })

  test('★ runtime 明确不读 subagent 定义时如实提示（generic）；default 不猜', async () => {
    // generic：带定义 ⇒ 一条 warn
    {
      const { root, workDir, dir } = await makeCandidate({ agentJson: JSON.stringify({ name: '会议纪要助理', runtimeKey: 'generic' }) })
      await writeExtra(join(workDir, 'agent-draft', dir), 'agents/x.toml', 'name = "x"\n')
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(
        out.problems.some((p) => p.level === 'warn' && p.message.includes('不读 subagent 定义')),
        JSON.stringify(out.problems),
      )
      await cleanup(root)
    }
    // default：那一刻还不知道跑哪个 runtime，不许猜
    {
      const { root, workDir, dir } = await makeCandidate()
      await writeExtra(join(workDir, 'agent-draft', dir), 'agents/x.toml', 'name = "x"\n')
      const out = await readAgentCandidate(workDir, dir)
      assert.ok(!out.problems.some((p) => p.message.includes('不读 subagent 定义')))
      await cleanup(root)
    }
  })
})

/**
 * ★★ D536：**在线形状**（`agentCandidateView`）——正文与支持文件内容不过网。
 *
 * 为什么单独钉：多技能智能体的候选（pstack：60 条技能 / 609 文件 / 5.2 MB）如果整份
 * 进对话详情，每次打开对话都要传 5 MB，而卡片只用得到「名字 / 描述 / 文件数」。
 * 入库时 `agent-adopt` 会自己重读磁盘，所以正文没必要过网——这条红了就说明又发出去了。
 */
describe('★★ D536：候选的在线形状（正文不过网）', () => {
  test('skills 只剩 name/description/fileCount，subagents 只剩 fileName', async () => {
    const { root, workDir, dir } = await makeCandidate({
      skills: [
        {
          name: 'meeting-notes-format',
          body: GOOD_SKILL,
          files: { 'scripts/a.mjs': 'console.log(1)\n', 'references/b.md': '# b\n' },
        },
      ],
    })
    const base = join(workDir, 'agent-draft', dir)
    await mkdir(join(base, 'agents'), { recursive: true })
    await writeFile(join(base, 'agents', 'x.toml'), 'name = "x"\n', 'utf8')
    const full = await readAgentCandidate(workDir, dir)
    assert.ok(full.skills[0]!.body.length > 0, '磁盘那一份当然带正文（入库要用）')

    const view = agentCandidateView(full)
    assert.equal(view.skills[0]!.fileCount, 2)
    assert.ok(!('body' in view.skills[0]!), '线上没有正文')
    assert.ok(!('files' in view.skills[0]!), '线上没有支持文件内容')
    assert.deepEqual(view.subagents, [{ fileName: 'x.toml' }])
    assert.equal(view.problems.length, full.problems.length)
    // 整份 JSON 里不该出现**正文**的痕迹（比字段抽查更狠：嵌套漏出去也抓得住）。
    // ⚠️ `description` 除外——它是卡片要显示的那一行，本来就该在线上。
    assert.ok(!JSON.stringify(view).includes('结论 → 待办 → 未决'), '正文一个字都不该过网')
    await cleanup(root)
  })
})
