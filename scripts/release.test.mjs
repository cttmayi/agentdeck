/**
 * `scripts/release.mjs` 里那几个**纯函数**（D497 / D498）。
 *
 * 为什么不测整条发版流程：它会改 18 个 `package.json`、提交、打 tag，还会跑一次 60 秒的
 * 全量验证——那种测试跑一次就把仓库搅一遍。真正需要"每次都一模一样"的是这四件事：
 * 版本号怎么涨、CHANGELOG 怎么插、验证输出怎么读、以及"读不出来就抛"这条纪律。
 *
 * ⚠️ 这个文件**不许**真的执行 `main()`：脚本自己有"只在直接运行时才跑"的判断，
 *    而这里 import 它就是在替那条判断做验证。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  SEMVER,
  bump,
  insertSection,
  parseCheckSummary,
  parseProbeCount,
  verifyLine,
} from './release.mjs'

describe('★ D497：版本号怎么涨', () => {
  test('三档递进', () => {
    assert.equal(bump('0.1.0', 'patch'), '0.1.1')
    assert.equal(bump('0.1.9', 'patch'), '0.1.10', '按数字加，不是字符串拼接')
    assert.equal(bump('0.1.9', 'minor'), '0.2.0', 'minor 之后 patch 归零')
    assert.equal(bump('0.9.9', 'minor'), '0.10.0')
    assert.equal(bump('0.9.9', 'major'), '1.0.0')
  })

  test('显式版本号原样用；预发布号不把 major/minor 抬上去', () => {
    assert.equal(bump('0.1.0', '2.0.0-rc.1'), '2.0.0-rc.1')
    // `1.0.0-rc.1` 的下一版 patch 仍是 1.0.0 那一族（rc 是同一版的前缀，不是新的一版）
    assert.equal(bump('1.0.0-rc.1', 'patch'), '1.0.0')
    assert.equal(bump('1.0.0-rc.1', 'minor'), '1.1.0')
  })

  test('当前版本号坏了就抛（不猜）', () => {
    assert.throws(() => bump('v1.2.3', 'patch'))
    assert.throws(() => bump('1.2', 'patch'))
  })

  test('SEMVER 只认不带 `v` 前缀的三段式', () => {
    assert.equal(SEMVER.test('0.2.0'), true)
    assert.equal(SEMVER.test('1.0.0-rc.1'), true)
    assert.equal(SEMVER.test('v0.2.0'), false, 'tag 才带 v，版本号本身不带')
    assert.equal(SEMVER.test('0.2'), false)
    assert.equal(SEMVER.test('01.2.3'), false, '前导零不是合法语义化版本')
  })
})

describe('★ D497：CHANGELOG 怎么插', () => {
  const section = '## [0.2.0] - 2026-12-10\n\n**验证**：…\n\n- 改了 X'

  test('新段插在最上面（读的人先看最新那版）', () => {
    const old = '# 变更记录\n\n抬头\n\n## [0.1.0] - 2026-12-01\n\n- 第一版\n'
    const out = insertSection(old, section)
    assert.ok(out.indexOf('[0.2.0]') < out.indexOf('[0.1.0]'), '新的要在旧的前面')
    assert.ok(out.indexOf('# 变更记录') < out.indexOf('[0.2.0]'), '抬头还要在最上面')
    assert.ok(out.includes('- 第一版'), '旧段不许丢')
    // ⚠️ 两个 `##` 段之间必须空一行（v0.1.1 那版只写了单个换行，两段顶在一起）
    assert.ok(out.includes('\n\n## [0.1.0]'), '新段的末尾与旧段之间要留一个空行')
    assert.ok(out.endsWith('\n'), '末尾换行要在（不然 diff 里多一行提示）')
  })

  test('文件是空的 / 只有抬头 ⇒ 接在抬头后面，并且不把抬头写两遍', () => {
    const empty = insertSection('', section)
    assert.ok(empty.includes('[0.2.0]'))
    assert.equal(empty.match(/# 变更记录/g)?.length, 1, '抬头只出现一次')

    const headerOnly = insertSection('# 变更记录\n\n说明\n\n', section)
    assert.equal(headerOnly.match(/# 变更记录/g)?.length, 1)
    assert.ok(headerOnly.indexOf('[0.2.0]') > headerOnly.indexOf('说明'))
  })
})

describe('★★ D498：验证结论怎么读、怎么记', () => {
  test('从 `pnpm run check` 的输出里读三个数', () => {
    const out = ['…几千行…', 'ℹ tests 2606', 'ℹ pass 2606', 'ℹ fail 0', 'ℹ cancelled 0'].join('\n')
    assert.deepEqual(parseCheckSummary(out), { tests: 2606, pass: 2606, fail: 0 })
  })

  test('★★ 读不出来就抛——不许把"没读到"当成"通过了"', () => {
    assert.throws(() => parseCheckSummary('lint 通过\nsvelte-check found 0 errors'))
    assert.throws(() => parseCheckSummary('ℹ tests 2606'), '只有一半也算读不出来')
  })

  test('★★ 探针那一项也读得出来（输出带 ANSI 颜色码）；读不到就抛', () => {
    const withColor = '…\n\u001b[32m全部通过：533 项\u001b[0m\n…'
    assert.equal(parseProbeCount(withColor), 533)
    // 探针半路挂掉时输出里没有这一行 ⇒ 不许当成通过
    assert.throws(() => parseProbeCount('✗ 探针没在超时前给出结果'))
  })

  test('记下来的是能核实的（命令 + 条数），不是"已充分验证"这种判断', () => {
    const line = verifyLine({
      command: 'pnpm run check + build:web',
      summary: { tests: 2606, pass: 2606, fail: 0 },
      probe: null,
    })
    assert.match(line, /`pnpm run check \+ build:web` 全绿/)
    assert.match(line, /\*\*2606\*\* 条测试/)
    assert.ok(!line.includes('探针'), '没跑探针就不许提探针')

    const withProbe = verifyLine({
      command: 'pnpm run check + probe:layout + build:web',
      summary: { tests: 2606, pass: 2606, fail: 0 },
      probe: 533,
    })
    assert.match(withProbe, /\*\*533\/533\*\*/)
  })
})
