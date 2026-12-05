import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  SLASH_COMMANDS,
  expandSlash,
  matchSlashCommand,
  slashCommandList,
} from './index.ts'

/*
 * 斜杠命令的"认不认"这一层：只认句首、只认整词、参数原样。
 *
 * ⚠️ 这几条全是"防误吞"的性质：聊天框里 `/usr/bin/env`、`/kbx` 这种文本一点都不
 *   少见，把它们当成命令展开，后果是使用者打的字被换成一段四十行的文案——
 *   比"命令没生效"难解释得多。
 */

describe('matchSlashCommand：什么算一条命令', () => {
  test('整词命中：`/kb` 带不带参数都认', () => {
    assert.deepEqual(matchSlashCommand('/kb')?.args, '')
    assert.deepEqual(matchSlashCommand('/kb md,txt')?.args, 'md,txt')
    assert.equal(matchSlashCommand('/kb')?.command.name, 'kb')
  })

  test('只认句首：前面有字就不算', () => {
    assert.equal(matchSlashCommand('我记住：/kb'), null)
    assert.equal(matchSlashCommand('请 /kb 一下'), null)
  })

  /* 句首允许前导空白（粘贴过来的话常常带着空格） */
  test('句首空白不算字', () => {
    assert.equal(matchSlashCommand('   /kb')?.command.name, 'kb')
    assert.equal(matchSlashCommand('\n/kb')?.command.name, 'kb')
  })

  /*
   * ★ 整词相等这一条挡的是**前缀误吞**：`/kbx` 里没有叫 `kbx` 的命令，
   *   所以它不是命令。写成 `startsWith('/kb')` 的话，`/kbx` 会被展开成 `/kb` 的
   *   一段话——使用者打的字凭空被换掉，而且他不会知道为什么。
   */
  test('整词相等：/kbx 与 /kb2 都不算', () => {
    assert.equal(matchSlashCommand('/kbx'), null)
    assert.equal(matchSlashCommand('/kb2'), null)
    assert.equal(matchSlashCommand('/kb.txt'), null)
  })

  test('不认识的就是不认识（一律返回 null，不抛错）', () => {
    assert.equal(matchSlashCommand('/usr/bin/env'), null)
    assert.equal(matchSlashCommand('/'), null)
    assert.equal(matchSlashCommand('/ 随便写'), null)
    assert.equal(matchSlashCommand(''), null)
    assert.equal(matchSlashCommand('普通一句话'), null)
  })

  /*
   * 大小写不分：命令词是几个固定短词，`/KB` 只是输入习惯不同。
   * ⚠️ 认了大小写，界面上弹提示时就还得再列一遍大小写变体——不值。
   */
  test('大小写不分', () => {
    assert.equal(matchSlashCommand('/KB')?.command.name, 'kb')
    assert.deepEqual(matchSlashCommand('/Kb md')?.args, 'md')
  })

  /*
   * ★ 参数是**剩下的原文**：路径里带空格、参数里带逗号都原样交给命令解析。
   *   在这里切词，命令就得再猜一遍使用者的意思（而它其实无从猜起）。
   */
  test('参数原样：不切引号、不切词，只 trim 两头', () => {
    assert.equal(matchSlashCommand('/kb md, txt  ')?.args, 'md, txt')
    assert.equal(matchSlashCommand('/kb   md')?.args, 'md')
  })
})

describe('expandSlash：展开的结果', () => {
  const ctx = { workDir: '/Users/x/notes' }

  /*
   * ★ 没命中 ⇒ `name: null` + 空 prompt，调用方据此**原样发送**。
   *   这一档必须与"命中但返回空串"区分开（后者是"什么都不发"）：
   *   合成一个的话，普通消息会被当成"命令执行完了"而被吞掉。
   */
  test('不是命令 ⇒ name 为 null（原样发）', async () => {
    assert.deepEqual(await expandSlash('普通一句话', ctx), { name: null, prompt: '' })
    assert.deepEqual(await expandSlash('/nope', ctx), { name: null, prompt: '' })
  })

  /*
   * ★ 2026-12：那段话里**不带绝对路径**（相位由代码判，路径一律相对工作目录）——
   *   所以这里断言的是"它给了话、且没有把 workDir 抄进去"。
   */
  test('是命令 ⇒ 带上命令词与那段话（且不泄露工作目录的绝对路径）', async () => {
    const out = await expandSlash('/kb', ctx)
    assert.equal(out.name, 'kb')
    assert.ok(out.prompt.length > 0)
    assert.ok(!out.prompt.includes('/Users/x/notes'))
  })
})

describe('注册表', () => {
  /* 界面靠这个清单弹提示，所以名字必须唯一（重复的话弹层会出现两行一样的） */
  test('命令词唯一', () => {
    const names = SLASH_COMMANDS.map((c) => c.name)
    assert.equal(new Set(names).size, names.length)
  })

  test('清单给的是 name + usage（弹层那一行要能回答"带什么参数"）', () => {
    const list = slashCommandList()
    assert.deepEqual(list, [{ name: 'kb', usage: '/kb [后缀]' }])
  })
})
