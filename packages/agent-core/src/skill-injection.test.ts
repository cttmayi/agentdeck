import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile, constants as fsConstants } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'

/** 临时目录沿用工作区内 `.cache/test-tmp` 的约定（不用系统 tmp：受限沙箱里可能不可写）。 */
const TEST_TMP_ROOT = join(process.cwd(), '.cache', 'test-tmp')
async function makeTempDir(prefix: string): Promise<string> {
  await mkdir(TEST_TMP_ROOT, { recursive: true })
  return mkdtemp(join(TEST_TMP_ROOT, `${prefix}-`))
}
async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}
import {
  MAX_SKILL_BYTES,
  SkillTooLargeError,
  normalizeSkillFrontmatter,
  removeInjectedSkills,
  removeInjectedSubagents,
  skillPath,
  splitFrontmatter,
  SkillCollisionError,
  SubagentCollisionError,
  listManagedSkills,
  syncInjectedSkills,
  syncInjectedSubagents,
  extractSkillMeta,
} from './skill-injection.ts'

function frontmatterOf(content: string): Record<string, unknown> {
  const { frontmatter } = splitFrontmatter(content)
  assert.notEqual(frontmatter, null)
  return parseYaml(frontmatter!) as Record<string, unknown>
}

describe('frontmatter 拆分', () => {
  test('正常拆分', () => {
    const r = splitFrontmatter('---\nname: a\n---\n正文')
    assert.equal(r.frontmatter, 'name: a')
    assert.equal(r.body, '正文')
  })

  test('没有 frontmatter ⇒ 整段是正文', () => {
    const r = splitFrontmatter('# 标题\n正文')
    assert.equal(r.frontmatter, null)
    assert.equal(r.body, '# 标题\n正文')
  })

  test('★ 有开始无结束 ⇒ 当作没有 frontmatter，不丢内容（与半个块同源）', () => {
    const r = splitFrontmatter('---\nname: a\n正文没有结束标记')
    assert.equal(r.frontmatter, null)
    assert.equal(r.body, '---\nname: a\n正文没有结束标记')
  })

  test('BOM 被剥离', () => {
    const r = splitFrontmatter('\ufeff---\nname: a\n---\nb')
    assert.equal(r.frontmatter, 'name: a')
  })
})

describe('extractSkillMeta（只读元数据）', () => {
  test('★ 取出作者写的 name 与 description（不改写、不注入）', () => {
    const r = extractSkillMeta('---\nname: 艺术算法\ndescription: 生成算法艺术图\n---\n正文')
    assert.deepEqual(r, { name: '艺术算法', description: '生成算法艺术图' })
  })
  test('只有 description 时只给 description', () => {
    assert.deepEqual(extractSkillMeta('---\ndescription: 只看文档\n---\n正文'), {
      description: '只看文档',
    })
  })
  test('没有 frontmatter ⇒ 空对象（作者没写不是异常）', () => {
    assert.deepEqual(extractSkillMeta('# 标题\n\n正文'), {})
  })
  test('YAML 损坏 ⇒ 空对象，不抛', () => {
    assert.deepEqual(extractSkillMeta('---\nname: [未闭合\ndescription: : :\n---\n正文'), {})
  })
  test('description 为空白 ⇒ null（当作没写）', () => {
    assert.deepEqual(extractSkillMeta('---\ndescription: "  "\n---\n正文'), {})
  })
})

describe('元数据规范化（FR-CLI-20~22）', () => {
  test('name 是权威名：与作者填的名字不一致时按 name 改写', () => {
    const r = normalizeSkillFrontmatter('sec-vuln', '---\nname: 安全审计\ndescription: x\n---\n正文')
    assert.equal(frontmatterOf(r.content)['name'], 'sec-vuln')
    assert.ok(r.notes.some((n) => n.includes('按 name 改写')))
  })

  test('缺少 name ⇒ 注入 name', () => {
    const r = normalizeSkillFrontmatter('doc-review', '---\ndescription: 只看文档\n---\n正文')
    assert.equal(frontmatterOf(r.content)['name'], 'doc-review')
    assert.ok(r.notes.some((n) => n.includes('缺少 name')))
  })

  test('没有 frontmatter ⇒ 注入最小元数据，正文保留', () => {
    const r = normalizeSkillFrontmatter('my-skill', '# 正文标题\n\n内容')
    assert.equal(frontmatterOf(r.content)['name'], 'my-skill')
    assert.match(r.content, /# 正文标题/)
    assert.ok(r.notes.some((n) => n.includes('没有 frontmatter')))
  })

  test('★ 重建时保留其他键——特别是作者用来隐藏技能的那个（丢了等于重新暴露）', () => {
    const original = [
      '---',
      'name: 旧名字',
      'description: 描述',
      'disable-model-invocation: true',
      'allowed-tools: Read, Grep',
      '---',
      '正文',
    ].join('\n')

    const r = normalizeSkillFrontmatter('hidden-skill', original)
    const meta = frontmatterOf(r.content)

    assert.equal(meta['name'], 'hidden-skill', 'name 权威')
    assert.equal(meta['disable-model-invocation'], true, '★ 隐藏开关必须保留')
    assert.equal(meta['description'], '描述')
    assert.equal(meta['allowed-tools'], 'Read, Grep')
  })

  test('★ YAML 损坏 ⇒ 重建，且正文不丢', () => {
    const broken = '---\nname: [未闭合\ndescription: : :\n---\n重要的正文内容'
    const r = normalizeSkillFrontmatter('broken-skill', broken)
    assert.equal(frontmatterOf(r.content)['name'], 'broken-skill')
    assert.match(r.content, /重要的正文内容/, '重建后正文必须还在')
    assert.ok(r.notes.some((n) => n.includes('无法解析')))
  })

  test('frontmatter 是数组等非对象 ⇒ 重建', () => {
    const r = normalizeSkillFrontmatter('s', '---\n- a\n- b\n---\n正文')
    assert.equal(frontmatterOf(r.content)['name'], 's')
    assert.match(r.content, /正文/)
  })

  test('★ 用解析器判定而不是词法扫描：`name:` 无值 与 `name: x` 区别对待', () => {
    // 词法扫描会把两者都当成"没名字"，于是注入第二个 name，
    // 而重复键会让严格 YAML 加载器直接拒掉整个技能文件
    const withEmpty = normalizeSkillFrontmatter('s1', '---\nname:\n---\n正文')
    assert.equal(frontmatterOf(withEmpty.content)['name'], 's1')
    assert.equal(countKeys(withEmpty.content, 'name'), 1, '不能出现重复键')

    const withValue = normalizeSkillFrontmatter('s2', '---\nname: 别的\n---\n正文')
    assert.equal(frontmatterOf(withValue.content)['name'], 's2')
    assert.equal(countKeys(withValue.content, 'name'), 1)
  })

  test('name 与 name 相同 ⇒ 不改动，也不记 note', () => {
    const r = normalizeSkillFrontmatter('same', '---\nname: same\n---\n正文')
    assert.equal(frontmatterOf(r.content)['name'], 'same')
    assert.equal(r.notes.length, 0)
  })

  test('超过大小上限 ⇒ 抛错（FR-CLI-25）', () => {
    const huge = 'x'.repeat(MAX_SKILL_BYTES + 1)
    assert.throws(
      () => normalizeSkillFrontmatter('big', huge),
      (err: unknown) => {
        assert.ok(err instanceof SkillTooLargeError)
        assert.match(err.message, /超过上限/)
        return true
      },
    )
  })

  test('恰好等于上限 ⇒ 允许', () => {
    const body = 'x'.repeat(MAX_SKILL_BYTES - 30)
    assert.doesNotThrow(() => normalizeSkillFrontmatter('edge', body))
  })
})

function countKeys(content: string, key: string): number {
  const { frontmatter } = splitFrontmatter(content)
  if (!frontmatter) return 0
  return frontmatter.split('\n').filter((line) => line.trimStart().startsWith(`${key}:`)).length
}

describe('技能路径', () => {
  test('落在 CLI 原生目录下（靠摆对目录被发现，不靠喂提示词）', () => {
    assert.equal(skillPath('.claude/skills', 'sec-vuln'), join('.claude/skills', 'sec-vuln', 'SKILL.md'))
  })
})

describe('★★ D412：并发共用一份 home 时，技能同步不能互删', () => {
  test('prune: false ⇒ 只增不删（另一条 run 正在用的技能不许被剪掉）', async () => {
    const dir = await makeTempDir('skill-noprune')
    try {
      // 先放两个技能（模拟"上一次同步"留下的状态）
      await syncInjectedSkills(dir, '.claude/skills', [
        { name: 'a', content: '# A' },
        { name: 'b', content: '# B' },
      ])
      // 这次只要 a，但**并发中有别的 run 用着 b** ⇒ 不剪
      const result = await syncInjectedSkills(dir, '.claude/skills', [{ name: 'a', content: '# A' }], {
        prune: false,
      })
      assert.deepEqual(result.pruned, [], 'prune:false 时不许删任何东西')
      // 注入时会给正文补 frontmatter（`name:`），所以只断言"这一份还在、内容没被清空"
      const kept = await readFile(join(dir, '.claude', 'skills', 'b', 'SKILL.md'), 'utf8')
      assert.match(kept, /# B/, 'b 必须还在（并发的那条 run 正在用它）')
      // 对照：默认（prune: true）会把 b 剪掉
      const pruned = await syncInjectedSkills(dir, '.claude/skills', [{ name: 'a', content: '# A' }])
      assert.deepEqual(pruned.pruned, ['b'], '没有并发时照旧剪掉不需要的')
    } finally {
      await cleanup(dir)
    }
  })

  test('内容相同的技能文件不重写（mtime 不变）——并发 run 共用 home 时互相是 no-op', async () => {
    const dir = await makeTempDir('skill-skip')
    try {
      await syncInjectedSkills(dir, '.claude/skills', [{ name: 'a', content: '# A' }])
      const file = join(dir, '.claude', 'skills', 'a', 'SKILL.md')
      const before = (await stat(file)).mtimeMs
      await syncInjectedSkills(dir, '.claude/skills', [{ name: 'a', content: '# A' }])
      assert.equal((await stat(file)).mtimeMs, before, '内容没变 ⇒ 不该重写（mtime 不变）')
    } finally {
      await cleanup(dir)
    }
  })
})

describe('★ 技能在工作目录里的去留：按落盘的归属清单对账', () => {
  /**
   * ══════════════════════════════════════════════════════════════════
   * 三版规则，这里是每一版都要守住的那条底线
   * ══════════════════════════════════════════════════════════════════
   *
   * ① 最早：run 结束就把技能删掉。坏在**删除的依据是进程内的数组**——
   *    daemon 崩溃/被 kill 之后那份记忆就没了，残留的技能文件**会被以后的
   *    run 继续发现**（实测在 `~/.agentdeck-workspace/run-01M2SANDBOX…`
   *    里就躺着这么一个残留的 `general-review`）。
   * ② 中间：改成保留（使用者的要求）。
   * ③ 现在：**还是收掉**（使用者放弃了保留那条要求），但删除的依据是**落盘
   *    的归属清单**，不是内存——①里危险的那一半已经被清单解决了。
   *
   * 无论哪一版，这里的两条底线不变：
   *   - 清单里记着的、这次不要的 ⇒ 删（自愈崩溃残渣）；
   *   - **不在清单里的同名目录 ⇒ 报错/不碰**（那是使用者自己放的）。
   */
  async function tmp(): Promise<string> {
    const dir = await makeTempDir('skill-sync')
    return dir
  }

  test('★ 同名的使用者技能**绝不被覆盖**，而是明确报错', async () => {
    const dir = await tmp()
    try {
      // 使用者自己放了一个技能（不在清单里）
      await mkdir(join(dir, '.claude', 'skills', 'mine'), { recursive: true })
      await writeFile(join(dir, '.claude', 'skills', 'mine', 'SKILL.md'), '我的标准', 'utf8')

      await assert.rejects(
        () =>
          syncInjectedSkills(dir, '.claude/skills', [
            { name: 'mine', content: '# 平台的标准' },
          ]),
        (err: unknown) => err instanceof SkillCollisionError,
        '★ 覆盖使用者的文件比 run 失败糟得多',
      )
      // 他的内容一个字都没变
      assert.equal(
        await readFile(join(dir, '.claude', 'skills', 'mine', 'SKILL.md'), 'utf8'),
        '我的标准',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 空正文 ⇒ 当场失败，绝不写一个空 SKILL.md 出去（2026-10）', async () => {
    const dir = await tmp()
    try {
      // 场景：技能正文存在磁盘上（`<skillsRoot>/<name>/SKILL.md`），使用者手删了
      // 那个目录 ⇒ store 回填出来的正文是空的。不管它就会写一个空 `SKILL.md`
      // 到工作目录——CLI 会发现它、它却什么都没说，一个**静默的坏技能**。
      await assert.rejects(
        () => syncInjectedSkills(dir, '.claude/skills', [{ name: 'empty', content: '  \n' }]),
        /正文是空的/,
      )
      // 坏技能不该留在工作目录里
      const entries = await readdir(join(dir, '.claude', 'skills')).catch(() => [] as string[])
      assert.equal(entries.includes('empty'), false)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 摘掉的技能会从工作目录消失（按清单自愈）', async () => {
    const dir = await tmp()
    try {
      await syncInjectedSkills(dir, '.claude/skills', [
        { name: 'a', content: '# A' },
        { name: 'b', content: '# B' },
      ])
      assert.deepEqual(await listManagedSkills(dir, '.claude/skills'), ['a', 'b'])

      // 下一次这个 agent 只挂 a 了（b 被摘下）
      const result = await syncInjectedSkills(dir, '.claude/skills', [{ name: 'a', content: '# A2' }])
      assert.deepEqual(result.pruned, ['b'], '★ 摘掉的必须消失，否则它会被 CLI 继续发现并使用')
      assert.deepEqual(await listManagedSkills(dir, '.claude/skills'), ['a'])

      const entries = await readdir(join(dir, '.claude', 'skills'))
      assert.equal(entries.includes('b'), false)
      assert.equal(entries.includes('a'), true, '仍然挂着的要留着')
      // 内容被更新了（`writeSkill` 会补上 frontmatter，所以看正文即可）
      assert.match(
        await readFile(join(dir, '.claude', 'skills', 'a', 'SKILL.md'), 'utf8'),
        /# A2/,
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 崩溃残渣能自愈：清单里的 name 下次仍然会被清理', async () => {
    // 模拟"上一次跑完没来得及收拾"：文件在、清单也在
    const dir = await tmp()
    try {
      await syncInjectedSkills(dir, '.claude/skills', [
        { name: 'leftover', content: '# 残留' },
      ])
      // 这次一个技能都不挂了
      const result = await syncInjectedSkills(dir, '.claude/skills', [])
      assert.deepEqual(result.pruned, ['leftover'])
      assert.deepEqual(await readdir(join(dir, '.claude', 'skills')), ['.agentdeck-managed.json'])
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 收尾只收清单里记着的：点名一个别人的目录也不会删', async () => {
    const dir = await tmp()
    try {
      await syncInjectedSkills(dir, '.claude/skills', [{ name: 'ours', content: '# 我们的' }])
      // 使用者自己的（不在清单里）
      await mkdir(join(dir, '.claude', 'skills', 'theirs'), { recursive: true })
      await writeFile(join(dir, '.claude', 'skills', 'theirs', 'SKILL.md'), '别人的', 'utf8')

      // ⚠️ 故意把别人的名字也点进去：调用方给错名单**不该**造成破坏
      const swept = await removeInjectedSkills(dir, '.claude/skills', ['ours', 'theirs', '../逃逸'])

      assert.deepEqual(swept.removed, ['ours'])
      assert.deepEqual(swept.kept, [])
      assert.equal(
        await readFile(join(dir, '.claude', 'skills', 'theirs', 'SKILL.md'), 'utf8'),
        '别人的',
        '★ 能不能删由**落盘清单**决定，不由调用方给的名单决定',
      )
      // 我们那份收干净了，清单也跟着收掉（空了就没有意义）
      assert.deepEqual(await readdir(join(dir, '.claude', 'skills')), ['theirs'])
    } finally {
      await cleanup(dir)
    }
  })

  test('收尾只删点名的那些：清单里还有别的就留着并更新清单', async () => {
    const dir = await tmp()
    try {
      await syncInjectedSkills(dir, '.claude/skills', [
        { name: 'a', content: '# A' },
        { name: 'b', content: '# B' },
      ])
      const swept = await removeInjectedSkills(dir, '.claude/skills', ['a'])
      assert.deepEqual(swept.removed, ['a'])
      assert.deepEqual(swept.kept, ['b'])

      const left = await readdir(join(dir, '.claude', 'skills'))
      assert.ok(left.includes('b') && !left.includes('a'))
      const manifest = JSON.parse(
        await readFile(join(dir, '.claude', 'skills', '.agentdeck-managed.json'), 'utf8'),
      ) as { names: string[] }
      assert.deepEqual(manifest.names, ['b'], '★ 清单要跟着更新，否则残留无从识别')
    } finally {
      await cleanup(dir)
    }
  })

  test('没有清单时收尾什么都不做（宁可少删）', async () => {
    const dir = await tmp()
    try {
      await mkdir(join(dir, '.claude', 'skills', 'theirs'), { recursive: true })
      await writeFile(join(dir, '.claude', 'skills', 'theirs', 'SKILL.md'), '别人的', 'utf8')
      const swept = await removeInjectedSkills(dir, '.claude/skills', ['theirs'])
      assert.deepEqual(swept.removed, [], '★ 没有清单 = 我们什么都没放过 = 一个都不删')
      assert.equal(await readFile(join(dir, '.claude', 'skills', 'theirs', 'SKILL.md'), 'utf8'), '别人的')
    } finally {
      await cleanup(dir)
    }
  })

  /*
   * ★★ D236 的升级判据：老清单写的是 `{ slugs: [...] }`（那时技能名那一栏叫 slug）。
   *   不认老键的后果不是"少删几个目录"，而是下一次 run 把我们自己上一轮放进去的
   *   技能当成**使用者的文件** ⇒ `SkillCollisionError` 让整条 run 失败。
   *   所以在"我们放过的技能被摘掉"这条路上，老清单必须能认出自己人。
   */
  test('★★ 老清单（`{ slugs: [...] }`）照样认得出"这是我们放的"', async () => {
    const dir = await tmp()
    try {
      await mkdir(join(dir, '.claude', 'skills', 'old-one'), { recursive: true })
      await writeFile(join(dir, '.claude', 'skills', 'old-one', 'SKILL.md'), '我们放的', 'utf8')
      await writeFile(
        join(dir, '.claude', 'skills', '.agentdeck-managed.json'),
        JSON.stringify({ slugs: ['old-one'] }),
        'utf8',
      )
      // 这一轮不再需要它 ⇒ 该被摘掉（而不是报"撞上使用者的技能"）
      const result = await syncInjectedSkills(dir, '.claude/skills', [])
      assert.deepEqual(result.pruned, ['old-one'], '老清单里的条目要认得出来')
      assert.deepEqual(await readdir(join(dir, '.claude', 'skills')), ['.agentdeck-managed.json'])
    } finally {
      await cleanup(dir)
    }
  })

  test('清单读不懂时**宁可少删**（当作我们什么都没放过）', async () => {
    const dir = await tmp()
    try {
      await mkdir(join(dir, '.claude', 'skills'), { recursive: true })
      await writeFile(join(dir, '.claude', 'skills', '.agentdeck-managed.json'), '{坏掉的 json', 'utf8')
      await mkdir(join(dir, '.claude', 'skills', 'theirs'), { recursive: true })
      await writeFile(join(dir, '.claude', 'skills', 'theirs', 'SKILL.md'), '别人的', 'utf8')

      const result = await syncInjectedSkills(dir, '.claude/skills', [])
      assert.deepEqual(result.pruned, [], '★ 读不懂清单不能成为删东西的理由')
      assert.equal(
        await readFile(join(dir, '.claude', 'skills', 'theirs', 'SKILL.md'), 'utf8'),
        '别人的',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test(
    '★★ 技能里的脚本注下去要带可执行位（2026-11 真机实测踩过）',
    { skip: process.platform === 'win32' },
    async () => {
      const dir = await tmp()
      try {
        await syncInjectedSkills(dir, '.claude/skills', [
          {
            name: 'with-script',
            content: '# 带脚本',
            files: {
              'scripts/probe.sh': 'echo hi',
              'reference.md': '参考资料',
            },
          },
        ])
        const script = join(dir, '.claude', 'skills', 'with-script', 'scripts', 'probe.sh')
        // ★ 不是"文件在"，是"能直接执行"：真 claude / 真 codex 上都实测过
        //   `./scripts/probe.sh` 报 permission denied（`writeFile` 默认 644），
        //   模型只好改写 `sh scripts/probe.sh`。这一条红了就是那个缺陷回来了。
        await access(script, fsConstants.X_OK)
        const ref = join(dir, '.claude', 'skills', 'with-script', 'reference.md')
        await assert.rejects(() => access(ref, fsConstants.X_OK), '文档不该被标成可执行')
      } finally {
        await cleanup(dir)
      }
    },
  )

  test(
    '★ 名单里点名（作者 chmod +x 过的自定义脚本名）也照办',
    { skip: process.platform === 'win32' },
    async () => {
      const dir = await tmp()
      try {
        await syncInjectedSkills(dir, '.claude/skills', [
          {
            name: 'custom-name',
            content: '# 自定义脚本名',
            files: { 'bin/run-it': '#!/bin/sh\necho ok' },
            executable: ['bin/run-it'],
          },
        ])
        await access(join(dir, '.claude', 'skills', 'custom-name', 'bin', 'run-it'), fsConstants.X_OK)
      } finally {
        await cleanup(dir)
      }
    },
  )
})

// ⚠️ 这里原来还有一整块「工具包在工作目录里的去留（D42）」，连同
//    `syncInjectedTools` / `removeInjectedTools` / `ToolCollisionError` 一起删掉了——
//    挂载能力撤掉之后那一套没有调用方。见 `skill-injection.ts` 末尾那段说明。

// ══════════════════════════════════════════════════════════════════
// subagent 定义注入（D530）——技能注入的**文件级**同款
// ══════════════════════════════════════════════════════════════════
//   格式分流（.toml → codex / .md → claude）是**调用方（executor）**的责任，
//   这里只测注入本身：写、对账、冲突绝不覆盖、跑完收尾。
describe('★ D530：subagent 定义注入（文件级同款）', () => {
  async function tmp(): Promise<string> {
    return makeTempDir('subagent-sync')
  }

  test('写下去 + 内容相同不写（D412 同款）', async () => {
    const dir = await tmp()
    try {
      const first = await syncInjectedSubagents(dir, 'agents', [
        { fileName: 'pr_explorer.toml', content: 'name = "pr_explorer"\n' },
      ])
      assert.deepEqual(first.written, ['pr_explorer.toml'])
      // 内容没变 ⇒ 不写（返回的 written 是空的）
      const again = await syncInjectedSubagents(dir, 'agents', [
        { fileName: 'pr_explorer.toml', content: 'name = "pr_explorer"\n' },
      ])
      assert.deepEqual(again.written, [])
      // 内容变了 ⇒ 覆写
      const changed = await syncInjectedSubagents(dir, 'agents', [
        { fileName: 'pr_explorer.toml', content: 'name = "reviewer"\n' },
      ])
      assert.deepEqual(changed.written, ['pr_explorer.toml'])
      assert.equal(await readFile(join(dir, 'agents', 'pr_explorer.toml'), 'utf8'), 'name = "reviewer"\n')
    } finally {
      await cleanup(dir)
    }
  })

  test('对账：清单里有、这次不要的 ⇒ 删（摘掉的定义不再生效）', async () => {
    const dir = await tmp()
    try {
      await syncInjectedSubagents(dir, 'agents', [
        { fileName: 'a.toml', content: 'x' },
        { fileName: 'b.toml', content: 'y' },
      ])
      const r = await syncInjectedSubagents(dir, 'agents', [{ fileName: 'a.toml', content: 'x' }])
      assert.deepEqual(r.pruned, ['b.toml'])
      await assert.rejects(() => access(join(dir, 'agents', 'b.toml')), 'b 不该还在')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 不在清单里的同名文件 ⇒ SubagentCollisionError，绝不覆盖', async () => {
    const dir = await tmp()
    try {
      await mkdir(join(dir, 'agents'), { recursive: true })
      // 使用者自己放的（没有我们的清单）
      await writeFile(join(dir, 'agents', 'mine.toml'), 'mine')
      await assert.rejects(
        () => syncInjectedSubagents(dir, 'agents', [{ fileName: 'mine.toml', content: 'theirs' }]),
        SubagentCollisionError,
      )
      assert.equal(await readFile(join(dir, 'agents', 'mine.toml'), 'utf8'), 'mine')
    } finally {
      await cleanup(dir)
    }
  })

  test('跑完收尾：只删清单里记着的（使用者自己的文件不动）', async () => {
    const dir = await tmp()
    try {
      await mkdir(join(dir, 'agents'), { recursive: true })
      await writeFile(join(dir, 'agents', 'user.md'), 'user')
      await syncInjectedSubagents(dir, 'agents', [
        { fileName: 'ours.toml', content: 'x' },
        { fileName: 'ours2.toml', content: 'y' },
      ])
      // 收尾只收我们放的那两个——user.md 没有清单记录，不动
      const r = await removeInjectedSubagents(dir, 'agents', ['ours.toml', 'ours2.toml'])
      assert.deepEqual(r.removed.sort(), ['ours.toml', 'ours2.toml'])
      await assert.rejects(() => access(join(dir, 'agents', 'ours.toml')))
      assert.equal(await readFile(join(dir, 'agents', 'user.md'), 'utf8'), 'user')
    } finally {
      await cleanup(dir)
    }
  })

  test('prune: false = 只增不删（并发共用 home 时别的 run 的定义不被摘）', async () => {
    const dir = await tmp()
    try {
      await syncInjectedSubagents(dir, 'agents', [
        { fileName: 'a.toml', content: 'x' },
        { fileName: 'b.toml', content: 'y' },
      ])
      // 另一条 run 正在用 b ⇒ 这次不剪
      const r = await syncInjectedSubagents(
        dir,
        'agents',
        [{ fileName: 'a.toml', content: 'x' }],
        { prune: false },
      )
      assert.deepEqual(r.pruned, [])
      await access(join(dir, 'agents', 'b.toml'))
    } finally {
      await cleanup(dir)
    }
  })
})
