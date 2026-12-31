import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  insertSlashCommand,
  normalizeSlashPrefix,
  slashQuery,
  slashSuggestions,
  slashWordComplete,
  type SlashCommandInfo,
} from './slash.ts'

/*
 * 斜杠命令的界面侧判断（弹不弹、弹什么、按回车算什么）。
 *
 * ⚠️ 这些断言全是"防误弹 / 防误吞"的性质：聊天框里 `/usr/bin/env`、`/kbx` 这类
 *   文本一点都不少见，弹错一次就挡在输入框上面；而 Enter 判错一次，人要发的
 *   那句话就变成了一条命令。
 */

const CMDS: readonly SlashCommandInfo[] = [
  { name: 'kb', usage: '/kb [后缀]' },
  { name: 'note', usage: '/note [标题]' },
]

describe('normalizeSlashPrefix：中文标点模式下的句首顿号', () => {
  test('只把句首的顿号变成斜杠', () => {
    assert.equal(normalizeSlashPrefix('、'), '/')
    assert.equal(normalizeSlashPrefix('、kb'), '/kb')
    assert.equal(normalizeSlashPrefix('、kb md'), '/kb md')
  })

  test('正文中间、前面有空白、已经是斜杠时都不改', () => {
    assert.equal(normalizeSlashPrefix('我、你'), '我、你')
    assert.equal(normalizeSlashPrefix(' 、kb'), ' 、kb')
    assert.equal(normalizeSlashPrefix('/kb'), '/kb')
  })

  test('归一后直接进入现有的命令识别与提示', () => {
    assert.equal(slashQuery(normalizeSlashPrefix('、kb')), 'kb')
    assert.deepEqual(
      slashSuggestions(normalizeSlashPrefix('、k'), CMDS).map((c) => c.name),
      ['kb'],
    )
  })
})

describe('slashQuery：现在是不是在敲命令词', () => {
  test('句首斜杠 + 一个没打完的词 ⇒ 就是这个词', () => {
    assert.equal(slashQuery('/'), '')
    assert.equal(slashQuery('/k'), 'k')
    assert.equal(slashQuery('/kb'), 'kb')
    assert.equal(slashQuery('  /kb'), 'kb', '前面有空白也认（粘贴常常带空格）')
  })

  /* ★ 打了空格就开始敲参数，弹层必须收起来——它正好挡在你打字的地方 */
  test('出现空白 ⇒ 不再是命令词', () => {
    assert.equal(slashQuery('/kb '), null)
    assert.equal(slashQuery('/kb md,txt'), null)
    assert.equal(slashQuery('/kb\nmd'), null, '换行之后的不是命令的一部分')
  })

  test('不在句首 ⇒ 不是命令', () => {
    assert.equal(slashQuery('我记住：/k'), null)
    assert.equal(slashQuery('请 /kb'), null)
   assert.equal(slashQuery(''), null)
    assert.equal(slashQuery('普通一句话'), null)
  })
})

describe('slashSuggestions：弹哪几行', () => {
  test('刚敲斜杠 ⇒ 全部列出（人就是想看有什么命令）', () => {
    assert.deepEqual(
      slashSuggestions('/', CMDS).map((c) => c.name),
      ['kb', 'note'],
    )
  })

  test('前缀过滤', () => {
    assert.deepEqual(
      slashSuggestions('/k', CMDS).map((c) => c.name),
      ['kb'],
    )
    assert.deepEqual(
      slashSuggestions('/n', CMDS).map((c) => c.name),
      ['note'],
    )
  })

  /*
   * ★ 一条都不匹配 ⇒ 空数组，界面**什么都不画**。
   *   画一行"没有匹配的命令"是多余的：人敲的可能是路径、也可能是随手打的斜杠，
   *   而那一行字只能挡在输入框上。
   */
  test('不匹配 ⇒ 空（界面不写"没有匹配"这类话）', () => {
    assert.deepEqual(slashSuggestions('/zzz', CMDS), [])
    assert.deepEqual(slashSuggestions('/kb md', CMDS), [])
    assert.deepEqual(slashSuggestions('普通一句话', CMDS), [])
  })

  test('大小写不分（与 daemon 同一口径）', () => {
    assert.deepEqual(
      slashSuggestions('/KB', CMDS).map((c) => c.name),
      ['kb'],
    )
  })

  test('技能包命令用 `包:技能` 作为完整命令词', () => {
    const packCommands: readonly SlashCommandInfo[] = [
      {
        name: 'superpowers:brainstorming',
        usage: '/superpowers:brainstorming',
        kind: 'skill',
      },
    ]
    assert.deepEqual(
      slashSuggestions('/superpowers:', packCommands).map((command) => command.name),
      ['superpowers:brainstorming'],
    )
    assert.equal(slashWordComplete('/superpowers:brainstorming', packCommands), true)
    assert.equal(insertSlashCommand('/superpowers:b', 'superpowers:brainstorming'), '/superpowers:brainstorming ')
  })
})

describe('slashWordComplete：这一下回车算发送还是算选中', () => {
  /*
   * ★ 名字敲完整 ⇒ 弹层收起、Enter 回到"发送"。
   *   反例（这条挡的就是它）：一直弹着 ⇒ `/kb` + Enter 先插入一个空格，
   *   还要再按一次才发出去。
   */
  test('名字完整 ⇒ true', () => {
    assert.equal(slashWordComplete('/kb', CMDS), true)
    assert.equal(slashWordComplete('/KB', CMDS), true)
  })

    test('没打完、不匹配、或已经在打参数 ⇒ false（Enter 照常发送）', () => {
    assert.equal(slashWordComplete('/k', CMDS), false)
    assert.equal(slashWordComplete('/zzz', CMDS), false)
    assert.equal(slashWordComplete('/kb md', CMDS), false)
    assert.equal(slashWordComplete('普通一句话', CMDS), false)
  })
})

describe('insertSlashCommand：选中之后输入框长什么样', () => {
  test('插入带一个空格（选完就能接着打参数）', () => {
    assert.equal(insertSlashCommand('/k', 'kb'), '/kb ')
    assert.equal(insertSlashCommand('/', 'kb'), '/kb ')
  })

  test('保留句首的空白（粘贴带来的缩进不要吃掉）', () => {
    assert.equal(insertSlashCommand('  /k', 'kb'), '  /kb ')
  })

  /* ★ 后面已经写了东西也接回去：丢字是这仓库最不能接受的一种错 */
  test('后面若还有字，接回去而不是丢掉', () => {
    assert.equal(insertSlashCommand('/k md,txt', 'kb'), '/kb md,txt')
  })
})
