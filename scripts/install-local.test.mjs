/**
 * `scripts/install-local.mjs` 里那几个**纯函数**（D537）。
 *
 * 为什么不测整条安装流程：它会拷 1500 个文件、跑一次 `pnpm install`、再跑一次前端构建
 * ——那种测试跑一次就把仓库搅一遍（还依赖网络）。真正需要"每次都一模一样"的是这五件事：
 * 目标目录怎么判、什么时候允许覆盖、git 输出怎么切、标记怎么写、启动脚本怎么拼。
 *
 * ⚠️ 这个文件**不许**真的执行 `main()`：脚本自己有"只在直接运行时才跑"的判断，
 *    而这里 import 它就是在替那条判断做验证（与 `release.test.mjs` 同一条纪律）。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  checkTarget,
  decideInstall,
  defaultTarget,
  launcherScript,
  markerJson,
  splitNul,
} from './install-local.mjs'

const REPO = '/Users/someone/job/agentdeck'

describe('★ D537：装到哪里（三条安全线）', () => {
  test('正常目标放行', () => {
    assert.deepEqual(checkTarget('/Users/someone/.agentdeck/app', REPO), { ok: true })
  })

  test('★ 装进仓库自己 / 仓库子目录 ⇒ 拒（那会把源码与产物搅在一起）', () => {
    assert.equal(checkTarget(REPO, REPO).ok, false)
    assert.equal(checkTarget(`${REPO}/app`, REPO).ok, false)
    assert.equal(checkTarget(`${REPO}/.cache/install`, REPO).ok, false)
  })

  test('★★ 仓库在目标里 ⇒ 拒（`rm -rf` 的靶子变成仓库的祖先，手滑就没了）', () => {
    assert.equal(checkTarget('/Users/someone', REPO).ok, false)
    assert.equal(checkTarget('/Users/someone/job', REPO).ok, false)
  })

  test('★ 只差一个字符的兄弟目录不算"在仓库里"（防止路径前缀误判）', () => {
    assert.deepEqual(checkTarget('/Users/someone/job/agentdeck-next', REPO), { ok: true })
  })

  test('默认目标在 ~/.agentdeck 下、且与数据目录并列（不是 -dev 那种临时名）', () => {
    assert.equal(defaultTarget('/home/u'), '/home/u/.agentdeck/app')
  })
})

describe('★ D537：什么时候允许覆盖', () => {
  test('不存在 ⇒ install', () => {
    assert.equal(decideInstall({ exists: false, hasMarker: false, force: false }), 'install')
  })

  test('★ 我们装过（有标记）⇒ replace（再跑一次就是更新，幂等）', () => {
    assert.equal(decideInstall({ exists: true, hasMarker: true, force: false }), 'replace')
  })

  test('★★ 存在但不是我们装的 ⇒ refuse；给了 --force 才 replace（不问就删是事故）', () => {
    assert.equal(decideInstall({ exists: true, hasMarker: false, force: false }), 'refuse')
    assert.equal(decideInstall({ exists: true, hasMarker: false, force: true }), 'replace')
  })
})

describe('★ D537：文件清单与标记', () => {
  test('`git ls-files -z` 的输出按 NUL 切，空串丢掉', () => {
    assert.deepEqual(splitNul('a.ts\0b/c.md\0'), ['a.ts', 'b/c.md'])
    assert.deepEqual(splitNul(''), [])
  })

  test('标记里记着版本、提交、时间与来源（"这份副本是哪来的"要答得出）', () => {
    const text = markerJson({
      version: '0.6.0',
      commit: 'abc1234',
      installedAt: '2026-12-14T00:00:00.000Z',
      source: REPO,
    })
    const parsed = JSON.parse(text)
    assert.equal(parsed.kind, 'local-install')
    assert.equal(parsed.version, '0.6.0')
    assert.equal(parsed.commit, 'abc1234')
    assert.equal(parsed.source, REPO)
  })
})

describe('★ D537：启动脚本', () => {
  test('用**这份副本**的绝对路径拼入口（不能在当前目录里找 apps/daemon）', () => {
    const script = launcherScript('/opt/agentdeck')
    assert.ok(script.startsWith('#!/bin/sh'))
    assert.ok(script.includes('SELF="/opt/agentdeck"'))
    assert.ok(script.includes('"$SELF/scripts/node-entry.mjs"'))
    assert.ok(script.includes('"$SELF/apps/daemon/src/cli.ts"'))
    // 参数原样转给 CLI（`--port` / `--data-dir` 这些才轮得到 daemon 解释）
    assert.ok(script.includes('"$@"'))
  })
})
