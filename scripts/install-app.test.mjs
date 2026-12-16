/**
 * `scripts/install-app.mjs` 里那几个**纯函数**（D539）。
 *
 * 为什么不测整条安装：它会建 worktree、`pnpm install`、bundle、`npm i -g`——一次几十秒
 * 还会**真的动全局 npm 前缀**。需要"每次都一样"的只有三件事：版本号怎么归一、
 * "最新 tag"按什么排（按字符串排会把 `v0.10.0` 排到 `v0.9.0` 后面）、参数怎么解析。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  installedCommandHint,
  normalizeTag,
  pickLatestTag,
  planSource,
  resolveInstallPrefix,
} from './install-app.mjs'

describe('★ D539：--tag 的写法', () => {
  test('`v0.6.0` 原样、`0.6.0` 补 `v`（git 只认带 v 的那个）', () => {
    assert.equal(normalizeTag('v0.6.0'), 'v0.6.0')
    assert.equal(normalizeTag('0.6.0'), 'v0.6.0')
    assert.equal(normalizeTag('  0.5.2  '), 'v0.5.2', '两头的空白不算内容')
  })

  test('★ 不像版本号的原样放行（允许指分支 / commit——那是使用者的自由）', () => {
    assert.equal(normalizeTag('main'), 'main')
    assert.equal(normalizeTag('HEAD~1'), 'HEAD~1')
  })

  test('空串当场拒（不然会静默装成"最新"）', () => {
    assert.throws(() => normalizeTag(''), /不能是空的/)
    assert.throws(() => normalizeTag('   '), /不能是空的/)
  })
})

describe('★★ D539：哪个 tag 算"最新"', () => {
  test('按**语义化版本**排，不是按字符串', () => {
    assert.equal(pickLatestTag(['v0.9.0', 'v0.10.0', 'v0.2.0']), 'v0.10.0', '0.10.0 > 0.9.0')
    assert.equal(pickLatestTag(['v1.0.0', 'v0.99.9']), 'v1.0.0')
  })

  test('★ 预发布排在正式版之前（`0.6.0-rc.1` 不是最新）', () => {
    assert.equal(pickLatestTag(['v0.6.0-rc.1', 'v0.6.0']), 'v0.6.0')
    assert.equal(pickLatestTag(['v0.6.0-rc.2', 'v0.6.0-rc.1']), 'v0.6.0-rc.2')
  })

  test('★ 非版本形态的 tag 一律跳过（`demo` / `wip` 不是发布信号）', () => {
    assert.equal(pickLatestTag(['demo', 'v0.3.0', 'wip', 'nightly-2026']), 'v0.3.0')
  })

  test('一个版本 tag 都没有 ⇒ null（调用方据此去 fetch 或报错，而不是瞎装一个）', () => {
    assert.equal(pickLatestTag([]), null)
    assert.equal(pickLatestTag(['demo', 'wip']), null)
  })

  test('不带 v 的也认（同一个排序口径）', () => {
    assert.equal(pickLatestTag(['0.4.0', '0.12.0']), '0.12.0')
  })
})

describe('★★ D539 订正：git 不是前提', () => {
  test('有 git + 没点名 tag ⇒ 取最新 tag', () => {
    assert.equal(planSource({ gitAvailable: true, local: false, tag: null }).kind, 'latest')
  })

  test('有 git + 点名 tag ⇒ 就用那个 tag', () => {
    const plan = planSource({ gitAvailable: true, local: false, tag: 'v0.7.1' })
    assert.equal(plan.kind, 'tag')
    assert.equal(plan.kind === 'tag' && plan.tag, 'v0.7.1')
  })

  test('★★ 没有 git ⇒ **装当前工作区**（不是失败；使用者：「不用一定依赖 git」）', () => {
    assert.equal(planSource({ gitAvailable: false, local: false, tag: null }).kind, 'local-no-git')
  })

  test('★ 没有 git 又要指定 tag ⇒ 明确报错（别假装能装到那一版）', () => {
    const plan = planSource({ gitAvailable: false, local: false, tag: 'v0.7.1' })
    assert.equal(plan.kind, 'error')
    assert.ok(plan.kind === 'error' && plan.message.includes('当前工作区'))
  })

  test('--local 永远压过其它（哪怕有 git、哪怕点了 tag）', () => {
    assert.equal(planSource({ gitAvailable: true, local: true, tag: 'v0.7.1' }).kind, 'local')
    assert.equal(planSource({ gitAvailable: false, local: true, tag: null }).kind, 'local')
  })
})

describe('安装后的命令提示', () => {
  test('Windows 显式 --prefix 的可执行文件位于前缀根目录，扩展名为 .cmd', () => {
    const hint = installedCommandHint('C:\\Users\\张三\\agentdeck-bin', 'win32')
    assert.equal(hint.command, 'C:\\Users\\张三\\agentdeck-bin\\agentdeck.cmd')
    assert.equal(hint.directory, 'C:\\Users\\张三\\agentdeck-bin')
  })

  test('Unix 显式 --prefix 仍位于 bin/ 且不带 .cmd', () => {
    const hint = installedCommandHint('/tmp/agentdeck-bin', 'linux')
    assert.equal(hint.command, '/tmp/agentdeck-bin/bin/agentdeck')
    assert.equal(hint.directory, '/tmp/agentdeck-bin/bin')
  })

  test('默认全局安装直接打印命令名，不伪造一个目录提示', () => {
    assert.deepEqual(installedCommandHint(null, 'win32'), { command: 'agentdeck', directory: null })
  })

  test('Windows 前缀按 Windows 路径规则解析', () => {
    assert.equal(resolveInstallPrefix('C:\\Tools\\agentdeck', 'win32'), 'C:\\Tools\\agentdeck')
  })
})
