import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { assertRealCliAllowed, isRealCliLookup, isTestProcess } from './real-cli-guard.ts'

/*
 * ★ 2026-11（D304）：NFR-T-01 的护栏自己也要有判据。
 *
 * 最有价值的两条是**反向**的那两条：
 *   · 真实 daemon 里**不许**拦（拦了就是"`pnpm run daemon` 起不来"，比原问题更糟）；
 *   · 给了 `executablePath` 时**不许**拦（拦了就会把**正确的写法**堵死，
 *     下一个人为了能跑测试只能把护栏删掉——护栏被杀掉的原因通常就是它误伤）。
 */

const TEST_ENV = { NODE_TEST_CONTEXT: 'child-v8' }
const PROD_ENV = {}

describe('★ NFR-T-01 护栏（real-cli-guard）', () => {
  test('测试进程的认定：看 NODE_TEST_CONTEXT（node --test 会给每个测试文件子进程设它）', () => {
    assert.equal(isTestProcess(TEST_ENV), true)
    assert.equal(isTestProcess(PROD_ENV), false)
    assert.equal(isTestProcess({ NODE_TEST_CONTEXT: '' }), false)
    // 本文件自己就带着它——这也是"护栏在测试里真的会生效"的证据
    assert.equal(isTestProcess(), true)
  })

  test('"是不是在找使用者自己的 CLI"只看注入的 executablePath', () => {
    assert.equal(isRealCliLookup(undefined), true)
    assert.equal(isRealCliLookup(null), true, '空串/空值都算"没给"，不能只认 undefined')
    assert.equal(isRealCliLookup(''), true)
    assert.equal(isRealCliLookup('/tmp/fake-claude'), false)
  })

  test('★★ 测试进程 + 没给 executablePath ⇒ 抛错，且报错信息里给出两条合法写法', () => {
    assert.throws(
      () => assertRealCliAllowed({ command: 'claude', operation: '解析可执行文件', env: TEST_ENV }),
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        assert.match(message, /NFR-T-01/, '报错要能被搜到：这条纪律有编号')
        assert.match(message, /backend/, '要给第一条合法写法：注入假 backend')
        assert.match(message, /executablePath/, '要给第二条合法写法：测试自己造的执行文件路径')
        assert.match(message, /claude/, '要说清是哪个 CLI（很多人同时装了 claude 与 codex）')
        return true
      },
    )
  })

  test('★★ 反向：真实 daemon（非测试进程）里绝不拦——否则 daemon 直接起不来', () => {
    assert.equal(
      assertRealCliAllowed({ command: 'claude', operation: '解析可执行文件', env: PROD_ENV }),
      undefined,
    )
    assert.doesNotThrow(() =>
      assertRealCliAllowed({ command: 'codex', operation: '起一次 run', env: PROD_ENV }),
    )
  })

  test('★★ 反向：给了 executablePath 就放行——那是测试自己造的假 CLI', () => {
    assert.doesNotThrow(() =>
      assertRealCliAllowed({
        command: 'claude',
        operation: '解析可执行文件',
        executablePath: '/tmp/fake-claude',
        env: TEST_ENV,
      }),
    )
  })
})
