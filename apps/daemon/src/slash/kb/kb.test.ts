import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { cleanup, makeTempDir } from '../../testing/tmp.ts'
import { kbCommand, kbPhaseOf, parseExtensions } from './index.ts'
import { KB_DEFAULT_EXTENSIONS, KB_DIR, KB_INDEX_FILE, renderKbPrompt } from './template.ts'

/*
 * `/kb` 的三件事：后缀怎么解析、**相位怎么判**（代码判，2026-12 修订）、
 * 以及那段话里必须有什么 / 不许有什么。
 *
 * ⚠️ 相位判断是真的碰盘（一次 `stat`），所以这里用仓库内的临时目录夹具
 *   （`testing/tmp.ts`，落点 `.cache/test-tmp`；测试里不许用系统 tmp）。
 */

const BUILD = renderKbPrompt({ phase: 'build', extensions: ['md'] })
const UPDATE = renderKbPrompt({ phase: 'update', extensions: ['md'] })

describe('parseExtensions：后缀参数怎么解析', () => {
  test('不给参数 ⇒ 默认 md', () => {
    assert.deepEqual(parseExtensions(''), [...KB_DEFAULT_EXTENSIONS])
    assert.deepEqual(parseExtensions('   '), [...KB_DEFAULT_EXTENSIONS])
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
   *   反例（这条测试挡的就是它）：`/kb ,,,` 被当成"一个后缀都没给"⇒ 退回 md；
   *   而 `/kb ,txt` 应该只收 txt，不该把逗号当成"md"。
   */
  test('垃圾项丢掉；全垃圾才退回默认', () => {
    assert.deepEqual(parseExtensions(',txt'), ['txt'])
    assert.deepEqual(parseExtensions(',,,, '), [...KB_DEFAULT_EXTENSIONS])
  })

  /* 后缀会拼进那段话（随后还要筛文件），不许带着路径/引号这类字符过去 */
  test('只留字母数字：斜杠、点点、引号一律剔掉', () => {
    assert.deepEqual(parseExtensions('../../etc/passwd'), ['etcpasswd'])
    assert.deepEqual(parseExtensions('"md"'), ['md'])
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

  test('还没有 INDEX.md ⇒ 建库', async () => {
    const dir = await tmp('kb-phase-empty')
    assert.equal(kbPhaseOf(dir), 'build')
  })

  /* 只有目录、没有那份文件 ⇒ 仍然算"没有库"（不许把空目录当成库） */
  test('有 .agentdeck/kb 目录但没有 INDEX.md ⇒ 仍然建库', async () => {
    const dir = await tmp('kb-phase-dir-only')
    await mkdir(join(dir, KB_DIR), { recursive: true })
    assert.equal(kbPhaseOf(dir), 'build')
  })

  test('有了 INDEX.md ⇒ 更新', async () => {
    const dir = await tmp('kb-phase-has-index')
    await mkdir(join(dir, KB_DIR), { recursive: true })
    await writeFile(join(dir, KB_DIR, KB_INDEX_FILE), '# 知识库\n', 'utf8')
    assert.equal(kbPhaseOf(dir), 'update')
  })

  /*
   * ⚠️ 判相位**不读内容**：一个空文件、一个写坏了的表都算"有库"。
   *   内容对不对是智能体的事（平台不校验产出）；这里只回答"这一趟该建还是该更"。
   */
  test('INDEX.md 内容是什么都不影响判定（平台不校验产出）', async () => {
    const dir = await tmp('kb-phase-garbage')
    await mkdir(join(dir, KB_DIR), { recursive: true })
    await writeFile(join(dir, KB_DIR, KB_INDEX_FILE), '这不是一张表\n', 'utf8')
    assert.equal(kbPhaseOf(dir), 'update')
  })

  test('目录根本不存在 / 路径为空 ⇒ 建库（判相位绝不许把展开拦下来）', async () => {
    assert.equal(kbPhaseOf('/definitely/not/here/kb-test'), 'build')
    assert.equal(kbPhaseOf(''), 'build')
    assert.equal(kbPhaseOf('   '), 'build')
  })
})

describe('renderKbPrompt：两个相位各说各的', () => {
  /*
   * ★ 2026-12 修订的核心：**发出去的那一份只讲这一轮该怎么做**。
   *   反例（第一版就这样）：两段都写着，模型每轮都要先判一次"我在哪一段"，
   *   而且它必然读了用不到的那一半。
   */
  test('建库那份只讲建库', () => {
    assert.match(BUILD, /这次是\*\*建库\*\*/)
    assert.match(BUILD, /全部按"新增"/)
    assert.ok(!BUILD.includes('只读"新增"和"变更"'), '建库那份不该带更新相位的做法')
  })

  test('更新那份只讲更新（只读变化的那几份）', () => {
    assert.match(UPDATE, /这次是\*\*更新\*\*/)
    assert.match(UPDATE, /只读"新增"和"变更"/)
    assert.ok(!UPDATE.includes('全部按"新增"'), '更新那份不该带建库相位的做法')
  })

  /*
   * ★ 使用者同一条修订的另一半：「尽量用相对逻辑而不是绝对路径」。
   *   这条判据盯的是**它真的能做到**——文案里不出现任何绝对路径，
   *   而一切路径都以 `.agentdeck/kb` 起头（执行这一轮的进程 cwd 就是资料根目录）。
   */
  test('全部路径写相对形式：没有绝对路径、都以 .agentdeck/kb 起头', () => {
    for (const text of [BUILD, UPDATE]) {
      assert.ok(!/(^|[\s`（])\/(Users|Volumes|home|tmp|var|private|opt|mnt|root)\//.test(text), '出现了绝对路径')
      assert.ok(!/[A-Z]:\\/.test(text), '出现了 Windows 绝对路径')
      assert.ok(text.includes(KB_DIR), '知识库目录要写成相对形式')
    }
  })

  test('后缀进文案（默认 .md，多份用顿号连）', () => {
    assert.match(BUILD, /\.md。/)
    const two = renderKbPrompt({ phase: 'update', extensions: ['md', 'txt'] })
    assert.ok(two.includes('.md、.txt'))
  })

  test('指纹的格式写在文案里（否则"变了"这件事没法算）', () => {
    for (const text of [BUILD, UPDATE]) {
      assert.match(text, /sha256 前 8 位/)
      assert.ok(text.includes('·'))
    }
  })

  /* 五条页头是硬要求，缺一行这页就不能算合格 */
  test('页头五行齐全', () => {
    for (const field of ['Topic:', 'Summary:', 'Sources:', 'Witnessed:', 'Updated:']) {
      assert.ok(BUILD.includes(`> ${field}`), `页头缺少 ${field}`)
      assert.ok(UPDATE.includes(`> ${field}`), `页头缺少 ${field}`)
    }
  })

  /*
   * ⚠️ 这几条是那次实验（86/132 篇照抄）之后写进去的硬规矩，属于本功能存在
   *   理由的一部分：没有它们，产出就是一份"原文的副本 + 一份假索引"。
   */
  test('反照抄的三条硬规矩在文案里', () => {
    for (const text of [BUILD, UPDATE]) {
      assert.match(text, /不是一份资料一页/)
      assert.match(text, /不许抄原文的首句/)
      assert.match(text, /不许把原文整段搬进来/)
    }
  })

  test('出处写相对资料根目录、不许越界', () => {
    for (const text of [BUILD, UPDATE]) {
      assert.match(text, /相对资料根目录/)
      assert.ok(text.includes('不写 `../`'))
    }
  })

  test('没有变化时要说出来（不许为了有产出而动东西）', () => {
    assert.match(UPDATE, /本轮没有文件变化/)
  })

  /* 知识库目录是使用者的地盘：智能体不许删 */
  test('明确不许删知识库目录（重建是使用者的决定）', () => {
    for (const text of [BUILD, UPDATE]) {
      assert.ok(text.includes(`你不要删 ${KB_DIR}/`))
    }
  })

  test('收尾自报那一节在两个相位都在', () => {
    for (const text of [BUILD, UPDATE]) assert.match(text, /收尾必须自报/)
  })
})

describe('kbCommand：命令本体', () => {
  test('命令词与用法', () => {
    assert.equal(kbCommand.name, 'kb')
    assert.equal(kbCommand.usage, '/kb [后缀]')
  })

  const dirs: string[] = []
  after(async () => {
    for (const dir of dirs) await cleanup(dir)
  })

  /*
   * ★ 端到端的那一跳到这儿收尾：命令自己把相位判出来（不是"要求智能体去判"），
   *   而且**文案里不出现这个绝对路径**。
   */
  test('空目录 ⇒ 拿到"建库"那份，且不泄露绝对路径', async () => {
    const dir = await makeTempDir('kb-command-build')
    dirs.push(dir)
    const text = await kbCommand.build('', { workDir: dir })
    assert.match(text, /这次是\*\*建库\*\*/)
    assert.ok(!text.includes(dir), '文案里不该有绝对路径')
  })

  test('已建过库 ⇒ 拿到"更新"那份', async () => {
    const dir = await makeTempDir('kb-command-update')
    dirs.push(dir)
    await mkdir(join(dir, KB_DIR), { recursive: true })
    await writeFile(join(dir, KB_DIR, KB_INDEX_FILE), '# 知识库\n', 'utf8')
    const text = await kbCommand.build('md,txt', { workDir: dir })
    assert.match(text, /这次是\*\*更新\*\*/)
    assert.ok(text.includes('.md、.txt'))
    assert.ok(!text.includes(dir))
  })
})
