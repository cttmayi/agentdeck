/**
 * `scripts/bundle-package.mjs` 里那几个**纯函数**（D538）。
 *
 * 为什么不测整条打包：它会跑一次 `build:web`（30 秒）、一次 esbuild（3 秒）、拷 200 个文件，
 * 再调 `npm pack`——那种测试跑一次就把 `.cache/package-stage` 搅一遍。真正需要"每次都一样"
 * 的是三件事：**包里有哪些文件、摆在哪**、包里那份 `package.json` 长什么样、哪些依赖不 bundle。
 *
 * ⚠️ 这个文件**不许**真的执行 `main()`：脚本自己有"只在直接运行时才跑"的判断。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { EXTERNALS, bundleTargets, packageManifest, stagedResources } from './bundle-package.mjs'

describe('★★ D538：资源怎么摆（包里不能是仓库目录树的镜像）', () => {
  /**
   * 包里那套相对布局是**为 `import.meta.url` 服务的**：bundle 落在 `<包>/dist/agentdeck.mjs`，
   * 于是代码里 `../catalog/…`、`./pre-tool-use.py`、`../dist/`（界面产物）与
   * `repoFile('docs','guide',…)` 全都自然指对。这条判据红了 = 装出来的包会在运行时报
   * "资源找不到"，而源仓库里一切正常（最难查的那种）。
   */
  test('六个资源按包内相对路径摆，不是仓库里的原路径', () => {
    const items = stagedResources()
    const byTo = new Map(items.map((i) => [i.to, i.from]))
    assert.equal(byTo.get('dist'), 'apps/web/dist', '界面产物 → <包>/dist/（web 服务读 ../dist/）')
    assert.equal(
      byTo.get('dist/pre-tool-use.py'),
      'apps/daemon/src/run-hooks/pre-tool-use.py',
      'Claude 钩子脚本 → <包>/dist/（inject 读 ./pre-tool-use.py）',
    )
    assert.equal(
      byTo.get('dist/codex-pre-tool-use.py'),
      'apps/daemon/src/run-hooks/codex-pre-tool-use.py',
      'Codex 钩子脚本 → <包>/dist/（inject 读 ./codex-pre-tool-use.py）',
    )
    assert.equal(
      byTo.get('dist/hook_policy.py'),
      'apps/daemon/src/run-hooks/hook_policy.py',
      '共享路径策略 → <包>/dist/（两个 adapter 都 import 它）',
    )
    assert.equal(byTo.get('catalog'), 'apps/daemon/catalog', 'material/vendor → <包>/catalog/')
    assert.equal(byTo.get('docs/guide'), 'docs/guide', '使用指南 → <包>/docs/guide/')
    assert.equal(items.length, 6)
  })

  test('每一项都指明是目录还是文件（拷错类型不会静默成功）', () => {
    for (const item of stagedResources()) {
      assert.ok(item.kind === 'dir' || item.kind === 'file', `${item.to} 缺 kind`)
    }
  })

  /**
   * ⚠️ 反面判据：**不许**把仓库里的源码目录（apps/ 与 packages/）摆进包里。真塞进去
   * 也不一定报错——只是 tarball 从 2.7 MB 变成 20 MB，而装完谁也不会读它们。
   */
  test('包外的东西不进包（源码树、data/catalog、docs/ 正文都不该在）', () => {
    const froms = stagedResources().map((i) => i.from)
    assert.ok(!froms.some((f) => f === 'apps/daemon/src' || f === 'packages'))
    assert.ok(!froms.some((f) => f.startsWith('data/')))
    assert.ok(!froms.some((f) => f === 'docs'))
  })
})

describe('★★ D538：包里那份 package.json', () => {
  const manifest = packageManifest({ version: '0.6.0', description: '本机 AI 工作台' })

  test('是可安装的：bin 指向 bundle、files 只列四类资源、engines 与仓库一致', () => {
    assert.equal(manifest.name, 'agentdeck')
    assert.equal(manifest.version, '0.6.0')
    assert.equal(manifest.type, 'module')
    assert.deepEqual(manifest.bin, {
      agentdeck: 'dist/agentdeck.mjs',
      'agentdeck-mcp': 'dist/agentdeck-mcp.mjs',
    })
    assert.equal(manifest.engines.node, '>=22.6', '与仓库根同一条：node 要能跑 .ts')
    for (const f of ['dist', 'catalog', 'docs/guide', 'README.md']) {
      assert.ok(manifest.files.includes(f), `files 里缺少 ${f}`)
    }
  })

  test('★ 没有 private：这份就是给出安装用的（仓库根那份才是 private）', () => {
    assert.equal(manifest.private, undefined)
  })

  test('★★ 原生/重依赖只放 optionalDependencies（装不上只是语音不可用，不该让安装失败）', () => {
    assert.deepEqual(Object.keys(manifest.optionalDependencies).sort(), [...EXTERNALS].sort())
    assert.equal(manifest.dependencies, undefined, '纯 JS 依赖已 bundle 进去，不该再列依赖')
  })
})

describe('应用内更新：安装包里必须带自包含助手', () => {
  test('daemon、MCP 与更新助手分别 bundle 到 dist 下', () => {
    assert.deepEqual(bundleTargets(), [
      { entry: 'apps/daemon/src/cli.ts', outfile: 'dist/agentdeck.mjs' },
      { entry: 'apps/mcp/src/cli.ts', outfile: 'dist/agentdeck-mcp.mjs' },
      { entry: 'apps/daemon/src/app-update-helper.ts', outfile: 'dist/agentdeck-update.mjs' },
    ])
  })
})

describe('★ D538：哪些依赖不 bundle', () => {
  test('只有原生模块（bundle 不进去，装的时候才解析）', () => {
    assert.deepEqual([...EXTERNALS].sort(), ['decibri', 'sherpa-onnx-node'])
  })
})
