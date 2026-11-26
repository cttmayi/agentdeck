import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'

import { CLI_OPTIONS, DEFAULT_PORT } from '../apps/daemon/src/cli.ts'

/*
 * ★ 2026-11（D302）：**部署手册的参数表与端口必须真的和代码一致**。
 *
 * 为什么值得一条判据：运维文档漂移的代价比开发文档更贵——照着它写进 systemd 单元的旗标
 * 如果已经改名/删了，**那条命令会默默落在默认值上**（`parseArgs` 是 `strict: false`，
 * 不认识的选项不报错），于是服务"起来了"、用的却是另一套参数。这正是 `cli.ts` 自己那段
 * 「`--` 必须明确拒绝」注释在防的同一件事，只是这里换了入口。
 *
 * 判据三件：
 *   ① 手册 §3 的参数表与 `CLI_OPTIONS` 的键**逐个相同**（多一个 = 教人写会失效的旗标；
 *      少一个 = 读者以为不能配）；
 *   ② 手册里写的 daemon 端口与 `DEFAULT_PORT` 相同；
 *   ③ 手册里写的 remote 端口与 `apps/remote/src/cli.ts` 的 `DEFAULT_REMOTE_PORT` 相同。
 */

const ROOT = path.resolve(import.meta.dirname, '..')
const DOC = path.join(ROOT, 'docs', 'reference', 'deployment.md')
const REMOTE_CLI = path.join(ROOT, 'apps', 'remote', 'src', 'cli.ts')

/** 手册 §3 的参数表第一格：`| \`-p\`, \`--port <端口>\` | …` —— 取所有 `--xxx` 形式的旗标。 */
function documentedFlags(md: string): string[] {
  const section = md.slice(md.indexOf('## 3. daemon 的参数表'), md.indexOf('### remote 的参数面'))
  const out = new Set<string>()
  for (const line of section.split('\n')) {
    if (!line.trim().startsWith('|')) continue
    /*
     * ⚠️ 表格里合法的转义竖线（`<none\|workdir-write>`）也是 `|`，直接 `split('|')` 会把
     * 第一格切断、`--sandbox` 因此"看起来没写"。先把它换掉再切（第一版就是这么漏的）。
     */
    const first = line.replace(/\\\|/g, '\u0000').split('|')[1] ?? ''
    for (const m of first.matchAll(/`--([a-z-]+)(?:\s*<[^>]*>|\s*\[[^\]]*\])?`/g)) {
      out.add(m[1] as string)
    }
  }
  return [...out]
}

describe('★ 部署手册（docs/reference/deployment.md）', () => {
  const md = fs.readFileSync(DOC, 'utf8')
  const docFlags = documentedFlags(md)
  /** `CLI_OPTIONS` 里 `help` 是内置的帮助旗标，手册把它写在参数表里也算对。 */
  const codeFlags = Object.keys(CLI_OPTIONS)
  // 手册可能把 `--no-open` / `--serve-only` 这类缩写一并写出，这里按名字对齐即可
  const strip = (f: string): string => f.replace(/\s+/g, '')

  test('抽出来的参数数量像那么回事（防"抽了个空"的假绿）', () => {
    assert.ok(docFlags.length >= 12, `只从手册抽到 ${docFlags.length} 个旗标（预期 ≥ 12）`)
  })

  test('手册的参数表里没有代码里不存在的旗标', () => {
    const ghost = docFlags.filter((f) => !codeFlags.includes(strip(f)))
    assert.deepEqual(
      ghost,
      [],
      `手册写了代码里没有的旗标（照着写进 systemd 会**静默落在默认值上**）：${ghost.join(', ')}。` +
        '`parseArgs` 是 `strict: false`，不认识的选项不报错——所以只能靠这条判据。',
    )
  })

  test('代码里的每个旗标手册都写了', () => {
    const missing = codeFlags.filter((f) => !docFlags.includes(f))
    assert.deepEqual(
      missing,
      [],
      `手册漏了这些旗标（读者会以为不能配）：${missing.join(', ')}`,
    )
  })

  test('手册里的端口与代码里的缺省端口相同', () => {
    assert.equal(DEFAULT_PORT, 4517, 'CLI 的缺省端口变了——手册 §2 的表格要跟着改')
    assert.match(
      md,
      new RegExp(`\\*\\*${String(DEFAULT_PORT)}\\*\\*`),
      `手册里没有把 daemon 的缺省端口写成 **${String(DEFAULT_PORT)}**（加粗的写法是"这是代码里的值"的记号）`,
    )
    const remoteSrc = fs.readFileSync(REMOTE_CLI, 'utf8')
    const remotePort = /const DEFAULT_REMOTE_PORT = (\d+)/.exec(remoteSrc)?.[1]
    assert.ok(remotePort, 'remote 的 cli.ts 里找不到 `DEFAULT_REMOTE_PORT`')
    assert.match(
      md,
      new RegExp(`\\*\\*${remotePort}\\*\\*`),
      `手册里没有把 remote 的缺省端口写成 **${remotePort}**`,
    )
  })
})
