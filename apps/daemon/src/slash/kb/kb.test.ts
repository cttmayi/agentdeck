import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { cleanup, makeTempDir } from '../../testing/tmp.ts'
import { hasKnowledgeBase, kbCommand, kbPhaseOf, parseExtensions, resolveExtensions, type KbFacts } from './index.ts'
import {
  KB_DEFAULT_EXTENSIONS,
  KB_DIR,
  KB_INDEX_FILE,
  KB_PLATFORM_DIR,
  KB_WIKI_DIR,
  renderKbGuide,
  renderKbPrompt,
} from './template.ts'
import { KB_CHECK_REL, KB_GUIDE_REL } from './platform-files.ts'

/*
 * `/kb` 的四件事：后缀怎么解析、**相位怎么判**（代码判）、**那句文案里必须有什么 /
 * 不许有什么**、以及"建库→更新→再更新"这一串在盘上真的换说法。
 *
 * ⚠️ 相位与差集是真的碰盘（`existsSync` + 走目录 + 算 `sha256`），所以这里用仓库内的
 *   临时目录夹具（`testing/tmp.ts`，落点 `.cache/test-tmp`；测试里不许用系统 tmp）。
 */

/** 一份最小的事实集合（模板测试不该为了看一句话而去造一整个目录）。 */
function facts(overrides: Partial<KbFacts> = {}): KbFacts {
  return {
    phase: 'build',
    extensions: ['md'],
    files: {
      '201903/a.md': { size: 10, fp: '2025-03-14T10:22:31 · 1a2b3c4d' },
      '201904/b.md': { size: 20, fp: '2025-03-15T11:33:44 · deadbeef' },
    },
    diff: { added: ['201903/a.md', '201904/b.md'], changed: [], deleted: [], outOfScope: [] },
    skipped: [],
    truncated: false,
    ...overrides,
  }
}

describe('parseExtensions：后缀参数怎么解析', () => {
  /*
   * ★ 空参数**不在这里给默认值**：空只代表"这一次没说要看哪些"。默认值/沿用上一次
   *   的判断在 `resolveExtensions`（下面那一组），因为那件事要看账本。
   */
  test('不给参数 ⇒ 空数组（"没说要哪些"，不是"要 md"）', () => {
    assert.deepEqual(parseExtensions(''), [])
    assert.deepEqual(parseExtensions('   '), [])
  })

  /* 句末顺手打个句号：`txt.` 就是 `txt` */
  test('尾随点也剔掉（`txt.` ≡ `txt`）', () => {
    assert.deepEqual(parseExtensions('txt.'), ['txt'])
    assert.deepEqual(parseExtensions('md, txt.'), ['md', 'txt'])
  })

  test('逗号、空格、换行都是分隔符', () => {
    assert.deepEqual(parseExtensions('md,txt'), ['md', 'txt'])
    assert.deepEqual(parseExtensions('.md .txt'), ['md', 'txt'])
    assert.deepEqual(parseExtensions('md\ntxt'), ['md', 'txt'])
  })

  test('前导点可有可无、大小写不分', () => {
    assert.deepEqual(parseExtensions('.MD'), ['md'])
    assert.deepEqual(parseExtensions('Md, JSON'), ['md', 'json'])
  })

  test('去重保留顺序', () => {
    assert.deepEqual(parseExtensions('txt,md,txt'), ['txt', 'md'])
  })

  /*
   * ★ 清理后为空的项要丢掉，全空才退回默认。
   *   反例（这条挡的就是它）：`/kb ,txt` 被当成"md + 空"或把逗号当成后缀。
   */
  test('垃圾项丢掉；全是垃圾 ⇒ 空数组（交给 resolveExtensions 决定）', () => {
    assert.deepEqual(parseExtensions(',txt'), ['txt'])
    assert.deepEqual(parseExtensions(',,,, '), [])
  })

  /* 后缀会拼进那段话（随后还要用它筛文件），不许带着路径/引号这类字符过去 */
  test('只留字母数字：斜杠、点点、引号一律剔掉', () => {
    assert.deepEqual(parseExtensions('../../etc/passwd'), ['etcpasswd'])
    assert.deepEqual(parseExtensions('"md"'), ['md'])
  })
})

describe('resolveExtensions：空参数要"粘"住上一次的口径（使用者 2026-12 那个问题）', () => {
  /*
   * ★★ 场景原话：`/kb txt.` 之后再来一句 `/kb ,` ——「我期待第二次是保持 txt 的」。
   *   反例（这条挡的就是它）：空参数直接回默认 `md` ⇒ 口径静默换掉，整个 md 树变"新增"、
   *   上次那批 txt 变"删除"（页会被标过时）。
   */
  test('带了参数 ⇒ 就是它', () => {
    assert.deepEqual(resolveExtensions('txt', null), ['txt'])
    assert.deepEqual(resolveExtensions('txt.', null), ['txt'])
    assert.deepEqual(resolveExtensions('MD, txt', ['csv']), ['md', 'txt'], '明说的口径覆盖上一次')
  })

  test('没带（或全是逗号）⇒ 沿用上一次', () => {
    assert.deepEqual(resolveExtensions('', ['txt']), ['txt'])
    assert.deepEqual(resolveExtensions(',', ['txt']), ['txt'])
    assert.deepEqual(resolveExtensions('   ', ['txt']), ['txt'])
    assert.deepEqual(resolveExtensions(',,,,', ['md', 'txt']), ['md', 'txt'])
  })

  test('从来没记过（第一次用 / 账本被删）⇒ 默认 md', () => {
    assert.deepEqual(resolveExtensions('', null), [...KB_DEFAULT_EXTENSIONS])
    assert.deepEqual(resolveExtensions(',', null), [...KB_DEFAULT_EXTENSIONS])
    assert.deepEqual(resolveExtensions('', []), [...KB_DEFAULT_EXTENSIONS])
  })
})

describe('kbPhaseOf：建库还是更新（代码判，不看模型）', () => {
  const dirs: string[] = []
  after(async () => {
    for (const dir of dirs) await cleanup(dir)
  })
  const tmp = async (name: string): Promise<string> => {
    const dir = await makeTempDir(name)
    dirs.push(dir)
    return dir
  }

  test('还没有 index.md ⇒ 建库', async () => {
    assert.equal(kbPhaseOf(await tmp('kb-phase-empty')), 'build')
  })

  /* 只有目录、没有那份文件 ⇒ 仍然算"没有库"（不许把空目录当成库） */
  /*
   * ★ D436：投递层问"这个目录有没有库"用的就是这一条——判据与相位**同一条**，
   *   两处各写一份就会出现"命令认为有库、投递层认为没有"。
   */
  test('★ D436：hasKnowledgeBase 与相位同一条判据', async () => {
    const dir = await makeTempDir('kb-has')
    dirs.push(dir)
    assert.equal(hasKnowledgeBase(dir), false, '空目录 ⇒ 没有库')
    await mkdir(join(dir, '.agentdeck/kb'), { recursive: true })
    assert.equal(hasKnowledgeBase(dir), false, '只有目录、没有索引 ⇒ 还不算有库')
    await mkdir(join(dir, KB_DIR, KB_WIKI_DIR), { recursive: true })
    await writeFile(join(dir, KB_DIR, KB_INDEX_FILE), '# 知识库索引\n', 'utf8')
    assert.equal(hasKnowledgeBase(dir), true, '索引在 ⇒ 有库')
    /*
     * ⚠️ 大小写有个反直觉的事实（写下来免得以后有人"修"这一条）：macOS / Windows 的默认
     *   文件系统**不分大小写**，盘上的 `INDEX.md` 会被 `index.md` 这几次 `existsSync`
     *   直接命中——旧库在 macOS 上其实**照旧可用**，只是名字看着还是大写。只有**区分大小写**
     *   的文件系统（Linux）才会把它判成"没建过库"。
     *   所以这里不写死"旧名字一定不算数"：判据只有一个名字，命中与否交给文件系统。
     */
    await rm(join(dir, KB_DIR, KB_INDEX_FILE))
    await writeFile(join(dir, KB_DIR, KB_WIKI_DIR, 'INDEX.md'), '# 旧名字\n', 'utf8')
    const caseInsensitive = existsSync(join(dir, KB_DIR, KB_INDEX_FILE))
    assert.equal(hasKnowledgeBase(dir), caseInsensitive)
  })

  test('有 .agentdeck/kb 目录但没有 index.md ⇒ 仍然建库', async () => {
    const dir = await tmp('kb-phase-dir-only')
    await mkdir(join(dir, KB_DIR), { recursive: true })
    assert.equal(kbPhaseOf(dir), 'build')
  })

  test('有了 wiki/index.md ⇒ 更新', async () => {
    const dir = await tmp('kb-phase-has-index')
    await mkdir(join(dir, KB_DIR, KB_WIKI_DIR), { recursive: true })
    await writeFile(join(dir, KB_DIR, KB_INDEX_FILE), '# 知识库\n', 'utf8')
    assert.equal(kbPhaseOf(dir), 'update')
  })

  /*
   * ★★ 使用者 2026-12：「有 2 个 index，外面那个是不是就没有用了、以前是用来检查的」——
   *   **对**。索引搬进 `wiki/` 之后，相位判据也跟着放宽：**索引漏写、但页已经在** ⇒ 仍然算
   *   "有库"（判 update，这一轮先把索引补出来）。
   *
   *   ⚠️ 这一条赔的是真金白银：少了它，一个 39 页的库（页都在、只是没有 `wiki/index.md`）
   *   会被判成"没建过" ⇒ 整库重写一遍。
   */
  test('★★ 没有 wiki/index.md、但 wiki/ 下已经有页 ⇒ 仍然算更新（不重建）', async () => {
    const dir = await tmp('kb-phase-pages-no-index')
    await mkdir(join(dir, KB_DIR, KB_WIKI_DIR, 'health-fitness'), { recursive: true })
    await writeFile(join(dir, KB_DIR, KB_WIKI_DIR, 'health-fitness', 'running.md'), '# 跑步\n', 'utf8')
    assert.equal(kbPhaseOf(dir), 'update')
    /* 空 wiki 目录（只有 .keep 之类不算页）⇒ 还是建库 */
    const empty = await tmp('kb-phase-wiki-empty')
    await mkdir(join(empty, KB_DIR, KB_WIKI_DIR), { recursive: true })
    await writeFile(join(empty, KB_DIR, KB_WIKI_DIR, 'log.md'), '# 日志\n', 'utf8')
    assert.equal(kbPhaseOf(empty), 'build', '只有日志不算有库')
  })

  /*
   * ⚠️ 判相位**不读内容**：空文件、写坏了的表都算"有库"。内容对不对是智能体的事
   *   （平台不校验产出）；这里只回答"这一趟该建还是该更"。
   */
  test('index.md 内容是什么都不影响判定（平台不校验产出）', async () => {
    const dir = await tmp('kb-phase-garbage')
    await mkdir(join(dir, KB_DIR, KB_WIKI_DIR), { recursive: true })
    await writeFile(join(dir, KB_DIR, KB_INDEX_FILE), '这不是一张表\n', 'utf8')
    assert.equal(kbPhaseOf(dir), 'update')
  })

  test('目录根本不存在 / 路径为空 ⇒ 建库（判相位绝不许把展开拦下来）', async () => {
    assert.equal(kbPhaseOf('/definitely/not/here/kb-test'), 'build')
    assert.equal(kbPhaseOf(''), 'build')
    assert.equal(kbPhaseOf('   '), 'build')
  })
})

describe('renderKbPrompt：三个相位各说各的', () => {
  /* ★ 发出去的那一份**只讲这一轮该怎么做**，不写另一支的做法 */
  /*
   * ★★ D439：建库那一轮的清单**只给路径**。按使用者 398 份的真实规模算过：带指纹是 56
   *   字符/行（22,180），不带是 28 字符/行（≈11,200）——指纹由 `stamp.mjs` 按账本盖上去，
   *   所以智能体不再需要照抄它（那也正是它最容易抄错的一件事）。
   */
  test('★★ 建库那份：说建库、给全量清单（只给路径、不给指纹），不讲更新相位', () => {
    const text = renderKbPrompt(facts())
    assert.match(text, /这次是\*\*建库\*\*/)
    assert.match(text, /口径内共 \*\*2 份\*\*/)
    assert.match(text, /201903\/a\.md/, '清单要有这一份')
    assert.ok(!text.includes('1a2b3c4d'), '建库那份**不该**再列指纹（收尾的 stamp 会盖）')
    assert.match(text, /指纹不用你抄/)
    assert.ok(!text.includes('「变更」里的'), '建库那份不该带更新相位的做法')
  })

  test('更新且有变化那份：三类清单 + 指纹', () => {
    const text = renderKbPrompt(
      facts({
        phase: 'update',
        diff: {
          added: ['201904/b.md'],
          changed: ['201903/a.md'],
          deleted: ['201905/c.md'],
          outOfScope: [],
        },
      }),
    )
    assert.match(text, /这次是\*\*更新\*\*/)
    assert.match(text, /新增 1 \/ 变更 1 \/ 删除 1/)
    assert.ok(text.includes('新增（这些是新的，要读、要建页'))
    assert.ok(text.includes('变更（这些要重读、更新对应的页）'))
    /* 变更那份仍然带指纹：判断"这页是不是更过了"要用它 */
    assert.match(text, /201903\/a\.md  \(2025-03-14T10:22:31 · 1a2b3c4d\)/)
    /* 新增那份不带（交给 stamp） */
    assert.ok(!/201904\/b\.md  \(/.test(text), '新增清单不该带指纹')
    assert.ok(text.includes('删除（这些在磁盘上没了'))
    assert.ok(text.includes('201905/c.md'))
    assert.ok(text.includes('201903/a.md  (2025-03-14T10:22:31 · 1a2b3c4d)'))
    assert.match(text, /只读"新增"和"变更"的那几份/)
  })

  test('更新但没有变化那份：直说没变化，别为了有产出去动东西', () => {
    const text = renderKbPrompt(facts({ phase: 'update', diff: { added: [], changed: [], deleted: [], outOfScope: [] } }))
    assert.match(text, /本轮没有文件变化/)
    assert.match(text, /新增 0 \/ 变更 0 \/ 删除 0/)
    assert.ok(!text.includes('新增（这些是新的'), '没有变化就别列清单')
  })

  /*
   * ★★ 安全阀：`state.json` 只是平台的账，**"做过没做过"以页头 `Sources` / `Witnessed` 为准**。
   *   上一轮被打断时平台账上已经记了那批文件 ⇒ 差集是空的，可页里根本没有提到它们。
   *   这几句要是被删掉，"被打断一次"就会变成"那批资料永远不进库"。
   */
  /*
   * ★★ D442：账本基线从"上次扫描"改成"已进库"，这条安全阀的含义也随之变了——
   *   从前是"平台账本可能超前，你按页推理"；现在是"账本可能**落后**（漏跑记账），
   *   你按页把账补上"。后者是个具体动作（`mark.mjs --files`），不是让模型自己推理。
   */
  test('安全阀：做过的别再重读，但要把它记上账（mark --files）', () => {
    const withChanges = renderKbPrompt(
      facts({
        phase: 'update',
        diff: { added: ['201904/b.md'], changed: [], deleted: [], outOfScope: [] },
      }),
    )
    assert.match(withChanges, /差集比的是\*\*账本里的"已进库"\*\*/)
    assert.match(withChanges, /已经出现在某一页 `Sources` 里\*\*：别重读/)
    assert.ok(withChanges.includes('mark.mjs --files'), '要把"补账"这条动作说清')
    assert.match(withChanges, /某页 `Witnessed` \*\*已经等于\*\*/)
    const noChanges = renderKbPrompt(
      facts({ phase: 'update', diff: { added: [], changed: [], deleted: [], outOfScope: [] } }),
    )
    assert.match(noChanges, /账本里的"已进库"\*\*算的/)
    assert.match(noChanges, /记了假账/)
  })

  /*
   * ★★ D441：清单是**数据**，不是口径 ⇒ 长了就只说数量（那段话同时是聊天里显示的那条消息）。
   *   398 份真实规模：17,176 字符里 16,024 是清单。
   */
  test('★★ 大库（超过 40 份）不再逐条列清单，改成指路到 list.mjs', () => {
    const many: KbFacts['files'] = {}
    for (let i = 0; i < 398; i++) many[`2019${String(i % 100).padStart(2, '0')}/第${i}篇.md`] = { size: 1, fp: 'x' }
    const text = renderKbPrompt(facts({ files: many }))
    assert.ok(text.length < 1_600, `建库那段话还是太长：${text.length}`)
    assert.match(text, /口径内共 \*\*398 份\*\*/)
    assert.match(text, /清单太长（398 份）/)
    assert.match(text, /platform\/list\.mjs --files/)
    assert.ok(!text.includes('    - 201900/第0篇.md'), '不该逐条列')
  })

  test('★★ 小库（≤ 40 份）照旧逐条列（不为省字把信息丢掉）', () => {
    const text = renderKbPrompt(facts())
    assert.match(text, /    - 201903\/a\.md/)
    assert.ok(!text.includes('清单太长'))
  })

  test('撞到上限要如实说，不假装列全了', () => {
    const many: KbFacts['files'] = {}
    for (let i = 0; i < 500; i++) many[`f/${i}.md`] = { size: 1, fp: '2025-01-01T00:00:00 · aaaaaaaa' }
    const text = renderKbPrompt(facts({ files: many, truncated: true }))
    /* D441：500 份 > MAX_INLINE_ROWS ⇒ 不逐条列，改成指路（清单还得拿得到） */
    assert.match(text, /清单太长（500 份）/)
    assert.match(text, /list\.mjs --files/)
    assert.match(text, /没走完/)
    assert.match(text, /5000 份/)
  })

  test('跳过的逐条给原因（最多 20 条，超过了也说清）', () => {
    const skipped = Array.from({ length: 25 }, (_, i) => ({ rel: `x${i}.md`, reason: '太大（9000 KB），没有算指纹' }))
    const text = renderKbPrompt(facts({ skipped }))
    assert.match(text, /平台没算指纹的/)
    assert.ok(text.includes('x0.md：太大'))
    assert.match(text, /还有 5 份同样的原因/)
  })

  /*
   * ★ 使用者那条修订的另一半：「尽量用相对逻辑而不是绝对路径」。
   *   这条判据盯的是**它真的做到了**——文案里没有绝对路径，一切路径都从 `.agentdeck/kb` 起头。
   */
  test('全部路径写相对形式：没有绝对路径、都以 .agentdeck/kb 起头', () => {
    const texts = [
      renderKbPrompt(facts()),
      renderKbPrompt(
        facts({
          phase: 'update',
          diff: { added: ['201904/b.md'], changed: [], deleted: [], outOfScope: [] },
        }),
      ),
      renderKbPrompt(facts({ phase: 'update', diff: { added: [], changed: [], deleted: [], outOfScope: [] } })),
    ]
    for (const text of texts) {
      assert.ok(!/(^|[\s`（])\/(Users|Volumes|home|tmp|var|private|opt|mnt|root)\//.test(text), '出现了绝对路径')
      assert.ok(!/[A-Z]:\\/.test(text), '出现了 Windows 绝对路径')
      assert.ok(text.includes(KB_DIR), '知识库目录要写成相对形式')
    }
  })

  test('后缀进文案（默认 .md，多份用顿号连）', () => {
    assert.match(renderKbPrompt(facts()), /\.md。/)
    const two = renderKbPrompt(facts({ extensions: ['md', 'txt'] }))
    assert.ok(two.includes('.md、.txt'))
  })

  /*
   * ★ 指纹**只去页头 `Witnessed`**（使用者 2026-12：索引不承担"是否变化"）：
   *   索引里再抄一份，就是让平台和智能体各记一份"变化的依据"，早晚分叉。
   */
  /*
   * ══════════════════════════════════════════════════════════════════
   * 到这里往下判的都是**说明书**（`.agentdeck/kb/platform/guide.md`）
   * ══════════════════════════════════════════════════════════════════
   *
   * ★ 2026-12（使用者：「可以复制一下文件到工作目录中…让返回 prompt 变得简单」）：
   *   口径细节整段搬进说明书，所以下面这些判据的对象从 `renderKbPrompt` 变成了
   *   `renderKbGuide`。**判据一条都没有删**——细节还在，只是换了存放位置。
   */
  const guide = (): string => renderKbGuide()

  /*
   * ★★ 反向的那一条（这条比上面所有都重要）：**那段话里不许再出现细则**。
   *   同一个规矩写在两个地方，早晚分叉——那时"文档说 A、模型做 B"，谁也对不上。
   */
  test('★★ 细则只在说明书里：那段话不再重复它们', () => {
    const texts = [
      renderKbPrompt(facts()),
      renderKbPrompt(facts({ phase: 'update' })),
      renderKbPrompt(
        facts({ phase: 'update', diff: { added: ['201904/b.md'], changed: [], deleted: [], outOfScope: [] } }),
      ),
    ]
    for (const text of texts) {
      for (const detail of ['按主题分组', 'See Also', 'do not force an article', '处置判断', 'sha256 前 8 位', '[MISSING]', '- 处置：']) {
        assert.ok(!text.includes(detail), `细则又跑回那段话了：${detail}`)
      }
      assert.ok(text.includes(KB_GUIDE_REL), '那段话必须指明说明书在哪')
      assert.ok(text.includes(KB_CHECK_REL), '那段话必须指明自检脚本在哪')
    }
  })

  /* ★★ 短了多少：口径搬走之前，空目录那一轮是 3,007 字符；现在同一输入的清单只占 40 来字节。 */
  test('★★ 那段话短了：建库 ≤ 1,400 字符、更新 ≤ 1,600（口径搬进说明书之前是 3,000+）', () => {
    assert.ok(renderKbPrompt(facts()).length <= 1_400, `建库那段话还是太长：${renderKbPrompt(facts()).length}`)
    const update = renderKbPrompt(
      facts({ phase: 'update', diff: { added: ['201903/a.md'], changed: [], deleted: [], outOfScope: [] } }),
    )
    assert.ok(update.length <= 1_600, `更新那段话还是太长：${update.length}`)
    assert.ok(guide().length > 2_000, '说明书里得真有东西（不然就是把口径删了而不是搬了）')
  })

  /*
   * ★★ 说明书没落盘 ⇒ **把全文贴在那段话的最后**，不许留一个悬空引用
   *   （"去读 platform/guide.md"、而那儿什么都没有——正是本仓库最恨的那类不一致）。
   */
  test('★★ 说明书没写进目录 ⇒ 全文贴在那段话里兜底', () => {
    const text = renderKbPrompt({ ...facts(), guideWritten: false })
    assert.match(text, /没能把/)
    assert.ok(!text.includes('**先读'), '这时不该再说"先去读"')
    const firstLine = guide().split('\n')[0] ?? ''
    assert.ok(firstLine.length > 0)
    assert.ok(text.includes(firstLine), '说明书的第一行要在兜底里出现')
    assert.ok(text.includes('说明书全文到此'))
    /* 正常那份反过来：不该把两屏细则贴在聊天里 */
    assert.ok(!renderKbPrompt(facts()).includes(firstLine))
  })

  /*
   * ★ 指纹**只去页头 `Witnessed`**（使用者 2026-12：索引不承担"是否变化"）：
   *   索引里再抄一份，就是让平台和智能体各记一份"变化的依据"，早晚分叉。
   */
  test('指纹只进页头 Witnessed，索引里不记指纹', () => {
    const text = guide()
    assert.match(text, /sha256 前 8 位/)
    assert.ok(text.includes('·'))
    assert.ok(text.includes('由 platform/stamp.mjs 按平台账本盖上去，你别自己写'), '说明书要说明 Witnessed 由脚本盖')
    assert.match(text, /不要自己算、也不要自己编/, '说明书要说清指纹别自己写')
    /* ★ 索引（`wiki/index.md`）连"原始资料"都不列：指纹只活在页头 */
    assert.match(text, /也不列原始资料/)
    assert.ok(text.includes('根下再放一个'), '只准有一份索引（不许在库根下再放一个）')
  })

  /* 五条页头是硬要求，缺一行这页就不能算合格（那段话里只留"必须齐"，五行在说明书） */
  test('页头五行齐全', () => {
    for (const field of ['Topic:', 'Summary:', 'Sources:', 'Witnessed:', 'Updated:']) {
      assert.ok(guide().includes(`> ${field}`), `说明书里的页头缺少 ${field}`)
    }
    assert.ok(renderKbPrompt(facts()).includes('页头五行必须齐'), '那段话要提一句"页头必须齐"')
  })

  /*
   * ⚠️ 这几条是那次实验（86/132 篇照抄）之后写进去的硬规矩，属于本功能存在理由的一
   *   部分：没有它们，产出就是"原文的副本 + 一份假索引"。
   */
  test('反照抄的三条硬规矩在说明书里', () => {
    const text = guide()
    assert.match(text, /不是一份资料一页/)
    assert.match(text, /Summary 不许抄原文的首句/)
    assert.match(text, /不许把原文整段搬进来/)
  })

  test('出处写相对资料根目录、不许越界（说明书里）', () => {
    const text = guide()
    assert.match(text, /Sources 只写相对资料根目录的路径/)
    assert.match(text, /不写 `\.\.\/`、不写绝对路径/)
    assert.match(text, /必须真的存在/)
  })

  /*
   * ★★★ 索引的形状：**照上游 LLM wiki**——索引住在 `wiki/` 里、按主题分组、一行一篇页
   *   （`Article | Summary | Updated`）、链接相对 `wiki/`。
   */
  test('★★★ 索引在 wiki/ 里、按主题分组、一行一篇页（照上游）', () => {
    const text = guide()
    assert.ok(text.includes(`${KB_WIKI_DIR}/index.md —— 库的`), '说明书要指明索引是 wiki/index.md')
    assert.match(text, /\*\*按主题分组\*\*/)
    assert.ok(text.includes('页 | 一句话 | 更新于'), '页表就是上游那三列')
    assert.match(text, /相对 `wiki\/` 的链接/)
    assert.ok(!text.includes('「目录结构」'), '上游的索引里没有"目录结构"这一段')
    assert.ok(!text.includes('| 大小 |'), '索引里不该有「大小」列')
    assert.match(text, /不记指纹、不记大小\/修改时间、也不列原始资料/)
    assert.match(text, /只许\*\*一层\*\*主题目录/)
  })

  test('两个"不许动"都写着：platform/ 与 state.json', () => {
    const text = renderKbPrompt(facts())
    assert.ok(text.includes(`${KB_DIR}/${KB_PLATFORM_DIR}/`), '那段话要点名 platform/ 是平台的')
    assert.match(text, /只看、不写、不删/)
    assert.match(text, /state\.json 是平台的/)
    assert.match(guide(), /说明书与脚本（`guide\.md`、`stamp\.mjs`、`mark\.mjs`、`list\.mjs`、`check\.mjs`）\*\*不要改\*\*/)
  })

  test('★★ 每份新增资料先处置判断，且「无新知识」是正经结局（说明书里）', () => {
    const text = guide()
    assert.match(text, /处置判断/)
    assert.match(text, /全文搜一遍 `wiki\/`/)
    assert.match(text, /没带来新知识\*\* ⇒ 保留资料、\*\*只记运行日志、不建页/)
    assert.match(text, /do not force an article out of a thin source/)
  })

  test('★★ 日志结构：处置要落盘（「无新知识」那几份是唯一痕迹）', () => {
    const text = guide()
    assert.match(text, /只追加/)
    assert.match(text, /- 处置：/)
    assert.match(text, /「无新知识」那几份\*\*必须\*\*记在这里/)
  })

  /*
   * ★★ 自检从"口径"变成**脚本**（2026-12）：说明书只说"跑它、报告分三档"，四条能确定的
   *   在脚本里（`check-script.ts`）；那条脚本自己也有判据（跑真脚本、看真报告）。
   */
  test('★★ 说明书写清怎么用自检脚本（四档口径，含覆盖对账）', () => {
    const text = guide()
    assert.match(text, /四个脚本（盖章 \/ 记账 \/ 取清单 \/ 自检）/)
    assert.ok(text.includes('platform/stamp.mjs'), '说明书要提到盖章脚本')
    assert.match(text, /「必须修」「建议修」「还没进库」「需你判断」/)
    assert.ok(text.includes('[MISSING]'), '说明书要提到 [MISSING]')
    assert.ok(text.includes('别删那一行'), '索引里缺文件的那一行不许删')
    assert.match(text, /以页头为准/)
    assert.match(text, /恰好一处就改对路径/)
    assert.match(text, /改完\*\*再跑一次\*\*/)
    assert.ok(renderKbPrompt(facts()).includes('按它报的「必须修」改'), '那段话也要说一句"怎么用报告"')
  })

  test('收尾自报在两个相位都在', () => {
    assert.match(guide(), /知识库说明书/)
    for (const text of [renderKbPrompt(facts()), renderKbPrompt(facts({ phase: 'update' }))]) {
      assert.match(text, /收尾：① 先跑/)
      assert.ok(text.includes('stamp.mjs'), '收尾要先盖章')
    }
  })
})

describe('kbCommand：命令本体（真的碰盘的那一串）', () => {
  const dirs: string[] = []
  after(async () => {
    for (const dir of dirs) await cleanup(dir)
  })
  async function workspace(name: string): Promise<string> {
    const dir = await makeTempDir(name)
    dirs.push(dir)
    await mkdir(join(dir, '201903'), { recursive: true })
    await writeFile(join(dir, '201903/a.md'), '# a\n', 'utf8')
    return dir
  }
  async function markBuilt(root: string): Promise<void> {
    await mkdir(join(root, KB_DIR, KB_WIKI_DIR), { recursive: true })
    await writeFile(join(root, KB_DIR, KB_INDEX_FILE), '# 知识库\n', 'utf8')
  }

  /**
   * 模拟智能体干完活记账（D442）：把 `ingested` 按**当前快照的指纹**记上。
   * 真身是 `platform/mark.mjs`（那边有真跑它的判据）；这里只测"记了账之后差集怎么变"。
   */
  async function markIngested(root: string, rels: readonly string[]): Promise<void> {
    const statePath = join(root, '.agentdeck/kb/state.json')
    const state = JSON.parse(await readFile(statePath, 'utf8')) as {
      files: Record<string, { fp: string }>
      ingested?: Record<string, { fp: string; at: string }>
    }
    state.ingested = state.ingested ?? {}
    for (const rel of rels) {
      const fp = state.files[rel]?.fp ?? ''
      if (fp.length > 0) state.ingested[rel] = { fp, at: '2026-01-01T00:00:00' }
    }
    await writeFile(statePath, JSON.stringify(state, null, 2), 'utf8')
  }

  test('命令词与用法', () => {
    assert.equal(kbCommand.name, 'kb')
    assert.equal(kbCommand.usage, '/kb [后缀]')
  })

  /*
   * ★ 端到端的第一跳：空目录 ⇒ 拿到"建库"那份、清单里有那一份（**只给路径**，D439），
   *   而且**文案里不出现这个绝对路径**（工作目录不进文案）。
   */
  test('空目录 ⇒ 建库那份 + 清单里有那一份（路径，不带指纹），且不泄露绝对路径', async () => {
    const dir = await workspace('kb-command-build')
    const text = await kbCommand.build('', { workDir: dir })
    assert.match(text, /这次是\*\*建库\*\*/)
    assert.match(text, /口径内共 \*\*1 份\*\*/)
    assert.match(text, /201903\/a\.md/)
    assert.ok(!text.includes(dir), '文案里不该有绝对路径')
  })

  /*
   * ★★ 这一条是整件事的关键：**同一句 `/kb`、只因为盘上多了/改了文件，说法就变**。
   *   建库那一趟之后（智能体写出了 index.md，平台也记下了账），再跑一次应该是
   *   "没有变化"；改一份是"变更 1"；删一份是"删除 1"。中间全部由代码算出来。
   */
  test('★★ 建库 → 没有变化 → 变更 → 删除（差集一次一次落到位）', async () => {
    const dir = await workspace('kb-command-diff')

    // ① 建库（这时平台把账本记下：1 份）
    const first = await kbCommand.build('', { workDir: dir })
    assert.match(first, /这次是\*\*建库\*\*/)

    /*
     * 智能体"做完"了：写出 index.md（这里只造一个文件，内容平台不看）**并用 mark.mjs 记账**。
     * ★ D442：不记账 ⇒ 下一趟还会说"新增 1"（平台看到过 ≠ 进库过）。这一条先钉住那个真相，
     *   再钉住"记了账之后就没变化"。
     */
    await markBuilt(dir)
    const unmarked = await kbCommand.build('', { workDir: dir })
    assert.match(unmarked, /新增 1 \/ 变更 0 \/ 删除 0/, '没记账 ⇒ 仍算新增（账本落后只会多花，不会漏）')
    await markIngested(dir, ['201903/a.md'])

    // ② 记过账、什么都没动 ⇒ 本轮没有文件变化
    const second = await kbCommand.build('', { workDir: dir })
    assert.match(second, /这次是\*\*更新\*\*/)
    assert.match(second, /本轮没有文件变化/)

    // ③ 改一份 ⇒ 变更 1（时间与内容一起变，指纹才变）
    await writeFile(join(dir, '201903/a.md'), '# a（改过）\n', 'utf8')
    await utimes(join(dir, '201903/a.md'), new Date(), new Date())
    const third = await kbCommand.build('', { workDir: dir })
    assert.match(third, /新增 0 \/ 变更 1 \/ 删除 0/)
    assert.ok(third.includes('变更（这些要重读'))

    // ④ 删一份 ⇒ 删除 1
    await rm(join(dir, '201903/a.md'))
    const fourth = await kbCommand.build('', { workDir: dir })
    assert.match(fourth, /新增 0 \/ 变更 0 \/ 删除 1/)
    assert.ok(fourth.includes('201903/a.md'))
  })

  test('后缀参数真的会筛文件（而不是只写进文案）', async () => {
    const dir = await workspace('kb-command-ext')
    await writeFile(join(dir, '201903/a.txt'), 'txt\n', 'utf8')
    const md = await kbCommand.build('md', { workDir: dir })
    assert.match(md, /只看这些后缀的文件：\.md/)
    assert.match(md, /口径内共 \*\*1 份\*\*/)
    const txt = await kbCommand.build('txt', { workDir: dir })
    assert.match(txt, /只看这些后缀的文件：\.txt/)
    assert.match(txt, /口径内共 \*\*1 份\*\*/)
    const both = await kbCommand.build('md,txt', { workDir: dir })
    assert.match(both, /只看这些后缀的文件：\.md、\.txt/)
    assert.match(both, /口径内共 \*\*2 份\*\*/)
  })

  /*
   * ★★ 使用者 2026-12 的原场景：`/kb txt.` 然后 `/kb ,`
   *
   *   他的期待是"第二次继续保持 txt"。这一条把整条链钉住：
   *     ① `/kb txt.` ⇒ 只看 txt（句末那个点不算后缀的一部分）；
   *     ② 智能体做完（写出 index.md）之后，`/kb ,` ⇒ **口径还是 txt**：
   *        既不把 md 说成新增，也不把 txt 说成删除，而且"本轮没有文件变化"。
   *     ③ 明说 `/kb md` ⇒ 才是换口径：md 那份变新增，txt 那份是**范围外**（不是删除）。
   */
  test('★★ `/kb txt.` 之后 `/kb ,` ⇒ 口径仍粘在 txt；只有明说才会换', async () => {
    const dir = await workspace('kb-command-sticky')
    await writeFile(join(dir, '201903/a.txt'), 'txt\n', 'utf8')
    await writeFile(join(dir, '201903/b.md'), '# b\n', 'utf8')

    // ① 显式点名 txt（句末那个点只是句号）
    const first = await kbCommand.build('txt.', { workDir: dir })
    assert.match(first, /只看这些后缀的文件：\.txt/)
    assert.match(first, /口径内共 \*\*1 份\*\*/)

    // 智能体做完：写出 index.md（内容平台不看）并记账
    await markBuilt(dir)
    await markIngested(dir, ['201903/a.txt'])

    // ② 换成一句"什么都没带"的 `/kb ,` ⇒ 沿用 txt
    const second = await kbCommand.build(',', { workDir: dir })
    assert.match(second, /只看这些后缀的文件：\.txt/, '第二次必须仍是 txt')
    assert.match(second, /本轮没有文件变化/)
    assert.ok(!second.includes('b.md'), 'md 那份不该出现在清单里')
    assert.ok(!second.includes('a.txt'), 'txt 那份更不该被说成删除')

    // ③ 明说换口径才会换：md 那两份算新增（`workspace()` 自带 a.md，加上 b.md），
    //    txt 那份算"范围外"
    const third = await kbCommand.build('md', { workDir: dir })
    assert.match(third, /只看这些后缀的文件：\.md/)
    assert.match(third, /新增 2 \/ 变更 0 \/ 删除 0/)
    assert.match(third, /范围外（1 份在盘上、但不在这次的后缀里/)
    assert.ok(third.includes('a.txt'), '范围外要列出来（说明它没被算成删除）')
    assert.ok(!third.includes('删除（这些在磁盘上没了'), '它还在盘上，不是删除')
  })
})
