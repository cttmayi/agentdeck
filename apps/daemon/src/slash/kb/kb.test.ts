import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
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

/**
 * 一份最小的事实集合（模板测试不该为了看一句话而去造一整个目录）。
 *
 * ⚠️ D443 之后只有两件事：相位与后缀。清单与差集搬进了 `platform/scan.mjs` 的报告，
 *   所以它们**不该**再出现在这段字里（下面的判据钉着这一点）。
 */
function facts(overrides: Partial<KbFacts> = {}): KbFacts {
  return { phase: 'build', extensions: ['md'], ...overrides }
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

describe('renderKbPrompt：那段话只说相位、后缀与那条命令', () => {
  /*
   * ★★ D443：扫目录 / 算差集 / 写快照全搬进了 `platform/scan.mjs`。那段话因此不再背
   *   "口径内 N 份""新增 1 / 变更 1""逐条清单"——**那些事实现在住在脚本的报告里**。
   *   这里钉住三件事：这条命令与平台判出来的口径逐字一致、相位说法正确、不出现绝对路径。
   */
  test('★★ 建库那份：说建库、给出那条确切的命令（带 --ext）', () => {
    const text = renderKbPrompt(facts())
    assert.match(text, /这次是\*\*建库\*\*/)
    assert.match(text, /index\.md 现在还不存在（平台已经查过）/)
    assert.ok(text.includes('node .agentdeck/kb/platform/scan.mjs --ext md'), '命令行要逐字给出')
    assert.match(text, /全部算成"新增"/)
    assert.ok(!text.includes('这次是**更新**'), '建库那份不许讲更新相位')
  })

  test('★ 更新那份：说更新、只读新增与变更', () => {
    const text = renderKbPrompt(facts({ phase: 'update' }))
    assert.match(text, /这次是\*\*更新\*\*/)
    assert.ok(text.includes('node .agentdeck/kb/platform/scan.mjs --ext md'))
    assert.match(text, /只读"新增"和"变更"的那几份/)
  })

  test('★★ 多份后缀进命令行：与平台的口径逐字一致（逗号分隔、不带点）', () => {
    const text = renderKbPrompt(facts({ extensions: ['md', 'txt'] }))
    assert.ok(text.includes('scan.mjs --ext md,txt'))
    assert.match(text, /只看这些后缀的文件：\.md、\.txt/)
  })

  test('★★ 清单与差集不在那段话里（它们搬进了脚本的报告，别在两边各写一份）', () => {
    const text = renderKbPrompt(facts({ phase: 'update' }))
    assert.ok(!text.includes('口径内共'), '份额是脚本报的')
    assert.ok(!text.includes('新增 1 / 变更'), '差集是脚本报的')
    assert.ok(!/^ {4}- 2019/m.test(text), '逐条清单是脚本报的')
  })

  test('★ 全部路径写相对形式：没有绝对路径、都以 .agentdeck/kb 起头', () => {
    const text = renderKbPrompt(facts({ phase: 'update' }))
    const at = [...text.matchAll(/\.agentdeck\/kb\/[^\s`）)]+/g)].map((m) => m[0] ?? '')
    assert.ok(at.length >= 4, '要真的提到平台文件')
    for (const one of at) assert.ok(one.startsWith('.agentdeck/kb/'), one)
  })

  /*
   * ★★ 长度上限是**防回升**的栅栏（不是目标）：D443 之后两种相位几乎同样长（清单与差集
   *   都不在这段话里了，实测 build 1,287 / update 1,289）。超过这条线说明又有人在往那段话里
   *   塞细节——那些东西该进 `guide.md` 或某个脚本的报告。
   */
  test('★★ 那段话短了：建库 / 更新都 ≤ 1,350 字符', () => {
    for (const phase of ['build', 'update'] as const) {
      const text = renderKbPrompt(facts({ phase }))
      assert.ok(text.length <= 1_350, `${phase} 那段话 ${text.length} 字符，超了`)
    }
  })

  test('★★ 说明书没写进目录 ⇒ 全文贴在那段话里兜底', () => {
    const text = renderKbPrompt({ ...facts(), guideWritten: false })
    assert.ok(!text.includes('先读 `.agentdeck/kb/platform/guide.md`'), '不许留悬空引用')
    assert.match(text, /说明书全文附在这段话的最后/)
    assert.ok(text.includes('# 知识库说明书'), '全文要在末尾')
  })

  test('收尾那三步都在，且顺序是 stamp → mark → check', () => {
    const text = renderKbPrompt(facts())
    const stampAt = text.indexOf('stamp.mjs`')
    const markAt = text.indexOf('mark.mjs --run')
    const checkAt = text.indexOf('check.mjs`')
    assert.ok(stampAt > 0 && markAt > stampAt && checkAt > markAt, '收尾顺序：先盖章、再记账、后自检')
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
  test('空目录 ⇒ 建库那份 + 那条扫目录命令，且不泄露绝对路径', async () => {
    const dir = await workspace('kb-command-build')
    const text = await kbCommand.build('', { workDir: dir })
    assert.match(text, /这次是\*\*建库\*\*/)
    assert.ok(text.includes('node .agentdeck/kb/platform/scan.mjs --ext md'), '要给确切的命令行')
    assert.ok(!text.includes(dir), '文案里不该有绝对路径')
    /* D443：清单归脚本（真跑一次看它报出那一份） */
    assert.ok(existsSync(join(dir, '.agentdeck/kb/platform/scan.mjs')), '扫目录脚本要落进目录')
    const out = execFileSync(process.execPath, [join(dir, '.agentdeck/kb/platform/scan.mjs'), '--ext', 'md'], {
      encoding: 'utf8',
    })
    assert.match(out, /新增 1 \/ 变更 0 \/ 删除 0/)
    assert.ok(out.includes('201903/a.md'))
  })

  /*
   * ★★ 这一条是整件事的关键：**同一句 `/kb`、只因为盘上多了/改了文件，说法就变**。
   *   建库那一趟之后（智能体写出了 index.md，平台也记下了账），再跑一次应该是
   *   "没有变化"；改一份是"变更 1"；删一份是"删除 1"。中间全部由代码算出来。
   */
  /*
   * ★★ 相位是**代码判**的：同一句 `/kb`，只因为盘上多了 `wiki/index.md`，说法就变。
   *   （差集落到哪一步，D443 起归 `platform/scan.mjs`，判据在 `platform-files.test.ts`。）
   */
  test('★★ 建库 → 更新（同一句命令，相位由盘上的索引决定）', async () => {
    const dir = await workspace('kb-command-phase')
    const first = await kbCommand.build('', { workDir: dir })
    assert.match(first, /这次是\*\*建库\*\*/)

    await markBuilt(dir) /* 智能体写出 index.md */
    const second = await kbCommand.build('', { workDir: dir })
    assert.match(second, /这次是\*\*更新\*\*/)
    assert.match(second, /只读"新增"和"变更"的那几份/)
  })

  test('后缀参数真的进了那条命令行（筛文件的是脚本，不是文案）', async () => {
    const dir = await workspace('kb-command-ext')
    await writeFile(join(dir, '201903/a.txt'), 'txt\n', 'utf8')
    await writeFile(join(dir, '201903/b.md'), '# b\n', 'utf8')
    const md = await kbCommand.build('md', { workDir: dir })
    assert.match(md, /只看这些后缀的文件：\.md/)
    assert.ok(md.includes('scan.mjs --ext md'))
    const txt = await kbCommand.build('txt', { workDir: dir })
    assert.ok(txt.includes('scan.mjs --ext txt'))
    const both = await kbCommand.build('md,txt', { workDir: dir })
    assert.ok(both.includes('scan.mjs --ext md,txt'))
    /* 真跑那条命令：它只收口径内的那些 */
    const scanAt = join(dir, '.agentdeck/kb/platform/scan.mjs')
    const out = execFileSync(process.execPath, [scanAt, '--ext', 'md'], { encoding: 'utf8' })
    assert.match(out, /口径内 2 份/, 'workspace 自带 a.md，加上刚写的 b.md')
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

    // ① 显式点名 txt（句末那个点只是句号）⇒ 命令行里就是 --ext txt
    const first = await kbCommand.build('txt.', { workDir: dir })
    assert.match(first, /只看这些后缀的文件：\.txt/)
    assert.ok(first.includes('scan.mjs --ext txt'))

    /*
     * 智能体做完：写出 index.md（内容平台不看）→ **真跑扫目录脚本**（D443 起由它写账本，
     * 平台展开时不再记账）→ 记账。
     */
    await markBuilt(dir)
    const scanAt = join(dir, '.agentdeck/kb/platform/scan.mjs')
    execFileSync(process.execPath, [scanAt, '--ext', 'txt'], { encoding: 'utf8' })
    await markIngested(dir, ['201903/a.txt'])

    // ② 换成一句"什么都没带"的 `/kb ,` ⇒ 沿用 txt
    const second = await kbCommand.build(',', { workDir: dir })
    assert.match(second, /只看这些后缀的文件：\.txt/, '第二次必须仍是 txt')
    assert.ok(second.includes('scan.mjs --ext txt'), '命令行也要跟着粘住')
    const sticky = execFileSync(process.execPath, [scanAt, '--ext', 'txt'], { encoding: 'utf8' })
    assert.match(sticky, /新增 0 \/ 变更 0 \/ 删除 0/, '记过账的 txt 不该再算新增')
    assert.ok(!sticky.includes('b.md'), 'md 那份不该出现')

    // ③ 明说换口径才会换 ⇒ 命令行变成 md；真跑一遍看它怎么分（md 新增 / txt 范围外）
    const third = await kbCommand.build('md', { workDir: dir })
    assert.match(third, /只看这些后缀的文件：\.md/)
    assert.ok(third.includes('scan.mjs --ext md'))
    const switched = execFileSync(process.execPath, [scanAt, '--ext', 'md'], { encoding: 'utf8' })
    assert.match(switched, /新增 2 \/ 变更 0 \/ 删除 0/, 'md 两份都没进过库')
    assert.match(switched, /范围外（1 份在盘上、但不在这次的后缀里/)
    assert.ok(switched.includes('a.txt'), '范围外要列出来（说明它没被算成删除）')
  })
})
