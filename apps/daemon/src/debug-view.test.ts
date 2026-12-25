/**
 * **调试视图**开关（D349）——界面上显示短 id（`#XXXXXXXX`，D289）之类只在你我对话时有用的东西。
 *
 * 为什么要有这个开关：短 id 存在的理由**只是**"跟你说一个东西"（"你分析一下 #1SPE68Q3 那段"）。
 * 日常认东西靠名字与时间，多一格小字是噪声；但删掉就把这条路断了。所以做成 `--debug` 起
 * daemon 才显示。
 *
 * 为什么要在这层钉判据（而不是只在界面上加个 `{#if}`）：这是**跨进程的一根线**——
 * 命令行旗标 → `DaemonOptions` → `/api/identity` → 界面。链条断在任何一环，症状都是
 * "我明明带了 --debug，界面却没变"（两边都不报错）。这个文件管前两环，界面那一环由
 * `apps/web/src/lib/short-id.test.ts` 的 `shortIdsVisible` 钉着。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseCliArgs } from './cli.ts'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/** 夹具 daemon 的最小后端：**绝不执行任何 run、绝不探测真实 CLI**（NFR-T-01）。 */
const fixtureBackend = {
  key: 'claude',
  protocol: 'stream-json',
  rejectDetectable: true,
  async probe() {
    return { available: false, command: 'claude', cliVersion: null }
  },
  async execute() {
    throw new Error('这个测试不该执行任何 run')
  },
} as never

async function identityOf(options: { debug?: boolean }): Promise<{ debug?: boolean }> {
  const dir = await makeTempDir('debug-view')
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    backend: fixtureBackend,
    ...(options.debug ? { debug: true } : {}),
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    return (await (await fetch(`${d.url}/api/identity`)).json()) as { debug?: boolean }
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

describe('调试视图开关（D349）', () => {
  test('★ 默认关：不带 --debug 的 daemon 报 `debug: false`', async () => {
    const identity = await identityOf({})
    assert.equal(identity.debug, false, '没带 --debug ⇒ 界面不显示短 id')
  })

  test('★★ 带 --debug 时接口报 true（界面据此显示短 id）', async () => {
    const identity = await identityOf({ debug: true })
    assert.equal(identity.debug, true)
  })

  test('★ 命令行：`--debug` 解析成 true，省略时 false（不给"猜默认值"留口子）', () => {
    assert.equal(parseCliArgs(['--debug']).debug, true)
    assert.equal(parseCliArgs([]).debug, false)
  })
})
