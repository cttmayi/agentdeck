import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { MAX_STEPS, rehearseWorkflowCode } from './workflow-rehearsal.ts'

/**
 * ★★ D396：**预演**（真引擎 + 假 hooks，不碰 CLI）。
 *
 * 它回答静态检查回答不了的那类："编译得过、一跑就炸"：
 *   · 代码自己抛错（字段用错、undefined）；
 *   · `agent('X')` 构造了却没 await/没 run ⇒ 那一步**根本不会执行**（引擎的惰性语义）；
 *   · `await` 型死循环（超过 `MAX_STEPS` 就中断）。
 *
 * ⚠️ 不验证真实产出（假回复不写文件）；纯同步死循环拦不住（与真跑暴露面相同，
 *    见 `workflow-rehearsal.ts` 头注释第 ② 条）。
 */
describe('★★ D396：编排预演（真引擎 + 假 hooks）', () => {
  test('正常编排：跑完、步骤登记、没有"构造了没跑"的人', async () => {
    const r = await rehearseWorkflowCode(
      [
        "const 写作 = agent('写作员')",
        "const 审校 = agent('审校员')",
        "await flow([写作, 审校], '{{task}}')",
        '',
      ].join('\n'),
    )
    assert.equal(r.status, 'ok', JSON.stringify(r))
    // ⚠️ `flow` 登记的是**一个容器步骤**（两个人的名字都在 label 里），不是两步——
    //    别按"代码里有几个 agent 就几步"去断言（第一版就是这么写红的）
    assert.equal(r.stepCount, 1)
    assert.ok(r.steps[0]!.label.includes('写作员') && r.steps[0]!.label.includes('审校员'), r.steps[0]!.label)
    assert.deepEqual(r.neverRan, [])
  })

  test('★★ `agent()` 构造了却没 await/没 run ⇒ 那一步根本不会执行（预演要说出来）', async () => {
    const r = await rehearseWorkflowCode(
      [
        "const 写作 = agent('写作员')",
        "const 没人用 = agent('孤零零')",
        "await flow([写作], '{{task}}')",
        '',
      ].join('\n'),
    )
    assert.equal(r.status, 'ok', JSON.stringify(r))
    assert.deepEqual(r.neverRan, ['孤零零'], '惰性语义：构造不等于执行，这是最容易犯的错')
  })

  test('带把关循环：判定函数拿到"通过"⇒ 一轮就过', async () => {
    const r = await rehearseWorkflowCode(
      [
        "const 写作 = agent('写作员')",
        "const 审校 = agent('审校员', (意见) => (String(意见).includes('不通过') ? { result: 'fail', message: String(意见) } : { result: 'pass', message: String(意见) }))",
        "await loop(写作, 审校, '{{task}}', { maxRounds: 2 })",
        '',
      ].join('\n'),
    )
    assert.equal(r.status, 'ok', JSON.stringify(r))
    assert.deepEqual(r.loopVerdicts, ['pass'], '假回复含「通过」⇒ 判定函数应当放行')
  })

  test('代码自己抛错 ⇒ failed，并带上原因', async () => {
    const r = await rehearseWorkflowCode("const x = undefined\nawait x.run('oops')\n")
    assert.equal(r.status, 'failed')
    assert.ok(r.error, '要把抛错原因带回来（不然使用者不知道炸在哪）')
  })

  test('★ `await` 型死循环 ⇒ 超过步数上限就中断（不是永远挂着）', async () => {
    const r = await rehearseWorkflowCode(
      ["const 写作 = agent('写作员')", 'while (true) {', "  await 写作.run('再来一次')", '}', ''].join(
        '\n',
      ),
    )
    assert.equal(r.status, 'failed')
    assert.ok(
      r.error !== null && r.error.includes(String(MAX_STEPS)),
      `要说是步数上限拦下的（现在：${r.error ?? 'null'}）`,
    )
  })

  test('空代码 ⇒ no-code（不是 failed，别把"还没写"说成"跑不了"）', async () => {
    const r = await rehearseWorkflowCode('  \n')
    assert.equal(r.status, 'no-code')
  })
})
