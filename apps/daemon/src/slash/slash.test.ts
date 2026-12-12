import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { SLASH_COMMANDS, matchCommand } from './index.ts'

/*
 * 斜杠命令的"认不认"这一层：只认句首、只认整词、参数原样。
 *
 * ⚠️ 这几条全是"防误吞"的性质：聊天框里 `/usr/bin/env`、`/kbx` 这种文本一点都不
 *   少见，把它们当成命令展开，后果是使用者打的字被换成一段四十行的文案——
 *   比"命令没生效"难解释得多。
 */

describe('matchCommand：什么算一条命令（对全局表）', () => {
  test('整词命中：`/kb` 带不带参数都认', () => {
    assert.deepEqual(matchCommand('/kb', SLASH_COMMANDS)?.args, '')
    assert.deepEqual(matchCommand('/kb md,txt', SLASH_COMMANDS)?.args, 'md,txt')
    assert.equal(matchCommand('/kb', SLASH_COMMANDS)?.command.name, 'kb')
  })

  test('只认句首：前面有字就不算', () => {
    assert.equal(matchCommand('我记住：/kb', SLASH_COMMANDS), null)
    assert.equal(matchCommand('请 /kb 一下', SLASH_COMMANDS), null)
  })

  /* 句首允许前导空白（粘贴过来的话常常带着空格） */
  test('句首空白不算字', () => {
    assert.equal(matchCommand('   /kb', SLASH_COMMANDS)?.command.name, 'kb')
    assert.equal(matchCommand('\n/kb', SLASH_COMMANDS)?.command.name, 'kb')
  })

  /*
   * ★ 整词相等这一条挡的是**前缀误吞**：`/kbx` 里没有叫 `kbx` 的命令，
   *   所以它不是命令。写成 `startsWith('/kb')` 的话，`/kbx` 会被展开成 `/kb` 的
   *   一段话——使用者打的字凭空被换掉，而且他不会知道为什么。
   */
  test('整词相等：/kbx 与 /kb2 都不算', () => {
    assert.equal(matchCommand('/kbx', SLASH_COMMANDS), null)
    assert.equal(matchCommand('/kb2', SLASH_COMMANDS), null)
    assert.equal(matchCommand('/kb.txt', SLASH_COMMANDS), null)
  })

  test('不认识的就是不认识（一律返回 null，不抛错）', () => {
    assert.equal(matchCommand('/usr/bin/env', SLASH_COMMANDS), null)
    assert.equal(matchCommand('/', SLASH_COMMANDS), null)
    assert.equal(matchCommand('/ 随便写', SLASH_COMMANDS), null)
    assert.equal(matchCommand('', SLASH_COMMANDS), null)
    assert.equal(matchCommand('普通一句话', SLASH_COMMANDS), null)
  })

  /*
   * 大小写不分：命令词是几个固定短词，`/KB` 只是输入习惯不同。
   * ⚠️ 认了大小写，界面上弹提示时就还得再列一遍大小写变体——不值。
   */
  test('大小写不分', () => {
    assert.equal(matchCommand('/KB', SLASH_COMMANDS)?.command.name, 'kb')
    assert.deepEqual(matchCommand('/Kb md', SLASH_COMMANDS)?.args, 'md')
  })

  /*
   * ★ 参数是**剩下的原文**：路径里带空格、参数里带逗号都原样交给命令解析。
   *   在这里切词，命令就得再猜一遍使用者的意思（而它其实无从猜起）。
   */
  test('参数原样：不切引号、不切词，只 trim 两头', () => {
    assert.equal(matchCommand('/kb md, txt  ', SLASH_COMMANDS)?.args, 'md, txt')
    assert.equal(matchCommand('/kb   md', SLASH_COMMANDS)?.args, 'md')
  })
})

describe('★ D524：命中之后 —— 同一个 build 调用路径', () => {
  const ctx = { workDir: '/Users/x/notes' }

  /*
   * ★ 没命中 ⇒ `matchCommand` 返回 null，调用方据此**原样发送**。
   *   这一档必须与"命中但返回空串"区分开（后者是"什么都不发"）：
   *   合成一个的话，普通消息会被当成"命令执行完了"而被吞掉。
   */
  test('不是命令 ⇒ null（原样发）', () => {
    assert.equal(matchCommand('普通一句话', SLASH_COMMANDS), null)
    assert.equal(matchCommand('/nope', SLASH_COMMANDS), null)
  })

  /*
   * ★ 2026-12：那段话里**不带绝对路径**（相位由代码判，路径一律相对工作目录）——
   *   所以这里断言的是"它给了话、且没有把 workDir 抄进去"。
   */
  test('是命令 ⇒ 命中后 build 给出那段话（且不泄露工作目录的绝对路径）', async () => {
    const out = matchCommand('/kb', SLASH_COMMANDS)
    assert.ok(out !== null)
    assert.equal(out.command.name, 'kb')
    const prompt = await out.command.build(out.args, ctx)
    assert.ok(prompt.length > 0)
    assert.ok(!prompt.includes('/Users/x/notes'))
  })
})

describe('注册表', () => {
  /* 界面靠这个清单弹提示，所以名字必须唯一（重复的话弹层会出现两行一样的） */
  test('命令词唯一', () => {
    const names = SLASH_COMMANDS.map((c) => c.name)
    assert.equal(new Set(names).size, names.length)
  })

  test('每条自带元数据（★ D524：清单直接从这张表 map，不再单独拼形状）', () => {
    assert.deepEqual(SLASH_COMMANDS.map((c) => ({ name: c.name, usage: c.usage, kind: c.kind })), [
      { name: 'kb', usage: '/kb [后缀]', kind: 'builtin' },
    ])
  })
})
