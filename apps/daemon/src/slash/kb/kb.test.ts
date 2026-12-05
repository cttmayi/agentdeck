import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { kbCommand, parseExtensions } from './index.ts'
import { KB_DEFAULT_EXTENSIONS, renderKbPrompt } from './template.ts'

const CTX = { workDir: '/Users/x/notes' }

/*
 * `/kb` 这个命令的两件事：后缀怎么解析、那段话里必须有什么。
 *
 * ⚠️ 这里**不碰文件系统**：命令展开是纯拼字符串（理由见 `index.ts` 里那段）。
 *   所以测试也不需要临时目录，只要断言文本。
 */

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

describe('renderKbPrompt：那段话的内容', () => {
  const text = renderKbPrompt({ workDir: '/Users/x/notes', extensions: ['md', 'txt'] })

  test('带上目标目录与后缀（智能体靠这两样才知道去哪、看什么）', () => {
    assert.match(text, /\/Users\/x\/notes/)
    assert.match(text, /\.md、\.txt/)
  })

  /*
   * ★ 三条相位判据必须**字面**在文案里：智能体只能按文字做决定，
   *   而这三条决定它是"读全部"还是"只读变化"（后者才是省钱的全部机制）。
   */
  test('两种相位都写清：没有索引就建库、有索引就只读变化', () => {
    assert.match(text, /\.agentdeck\/kb\/INDEX\.md/)
    assert.match(text, /建库/)
    assert.match(text, /只读"新增"和"变更"/)
  })

  test('指纹的格式写在文案里（否则"变了"这件事没法算）', () => {
    assert.match(text, /sha256 前 8 位/)
    assert.match(text, /·/)
  })

  /* 五条页头是硬要求，缺一行这页就不能算合格 */
  test('页头五行齐全', () => {
    for (const field of ['Topic:', 'Summary:', 'Sources:', 'Witnessed:', 'Updated:']) {
      assert.ok(text.includes(`> ${field}`), `页头缺少 ${field}`)
    }
  })

  /*
   * ⚠️ 这几条是那次实验（86/132 篇照抄）之后写进去的硬规矩，属于本功能存在
   *   理由的一部分：没有它们，产出就是一份"原文的副本 + 一份假索引"。
   */
  test('反照抄的三条硬规矩在文案里', () => {
    assert.match(text, /不是一份资料一页/)
    assert.match(text, /不许抄原文的首句/)
    assert.match(text, /不许把原文整段搬进来/)
  })

  test('出处写相对目标目录、不许越界', () => {
    assert.match(text, /相对目标目录/)
    assert.match(text, /不写 `\.\.\/`/)
  })

  test('没有变化时要说出来（不许为了有产出而动东西）', () => {
    assert.match(text, /本轮没有文件变化/)
  })

  /* 知识库目录是使用者的地盘：智能体不许删 */
  test('明确不许删知识库目录（重建是使用者的决定）', () => {
    assert.match(text, /你不要删 \.agentdeck\/kb\//)
  })
})

describe('kbCommand：命令本体', () => {
  test('命令词与用法', () => {
    assert.equal(kbCommand.name, 'kb')
    assert.equal(kbCommand.usage, '/kb [后缀]')
  })

  test('不带参数时按默认后缀展开', async () => {
    const text = await kbCommand.build('', CTX)
    assert.ok(text.includes('/Users/x/notes'))
    assert.match(text, /\.md。/)
  })

  test('带参数时按参数展开', async () => {
    const text = await kbCommand.build('md,txt', CTX)
    assert.match(text, /\.md、\.txt/)
  })

  /*
   * ★ 命令展开永不抛错：它返回一段话，剩下的事（目录不存在、没权限）由智能体
   *   在工作过程中如实报出来——展开失败不能让"发送"被拦住。
   */
  test('空目录也照样返回一段可发送的话', async () => {
    const text = await kbCommand.build('', { workDir: '' })
    assert.ok(text.length > 0)
  })
})
