#!/usr/bin/env node
/**
 * **打成可安装的包**（D538）：`npm pack` 出一个 `agentdeck-<版本>.tgz`，装法就是官方那套
 * ——`npm i -g ./agentdeck-<版本>.tgz`（或 `npm i -g .` 之外的标准流程）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要一个"打包"步骤
 * ══════════════════════════════════════════════════════════════════
 *
 * 本仓库是 pnpm monorepo，18 个内部包的依赖全是 `workspace:*`——`npm pack` 出来的
 * tarball 装到别人机器上时，`@agentdeck/domain` 这些名字一个也解析不了。官方做法只有
 * 一条：**把内部包 bundle 成单文件**，连同运行时要读的资源一起装进包里。
 *
 * 代价也要说清（D538 记着）：**发布产物有构建步骤**；**开发路径不变**——
 * `pnpm run daemon` 仍然是把 `.ts` 直接交给 node（类型擦除），没有编译。
 *
 * ══════════════════════════════════════════════════════════════════
 * 包里的相对布局是"故意的"
 * ══════════════════════════════════════════════════════════════════
 *
 * 代码里读资源用的是 `import.meta.url` 的相对路径（`../catalog/material/`、
 * `./pre-tool-use.py`、`../dist/` 的界面产物、`repoFile('docs/guide/…')`）。bundle 落在
 * `<包>/dist/agentdeck.mjs`，所以让资源按**同样的相对位置**摆好，这些代码一行都不用改：
 *
 *   <包>/dist/agentdeck.mjs        ← bundle（入口）
 *   <包>/dist/pre-tool-use.py      ← `inject.ts` 的 `./pre-tool-use.py`
 *   <包>/dist/codex-pre-tool-use.py ← Codex PreToolUse adapter
 *   <包>/dist/hook_policy.py       ← 两个 adapter 共用的目录策略
 *   <包>/dist/index.html|assets/** ← `apps/web/server` 的 `../dist/`
 *   <包>/catalog/{material,vendor} ← `../catalog/…`
 *   <包>/docs/guide/**             ← `repoFile('docs','guide',…)`
 *   <包>/package.json              ← `repoFile('package.json')` 与 `name === 'agentdeck'` 的根判定
 *
 * 唯一需要知道"根在哪"的是 `apps/daemon/src/repo-root.ts`（D538 里加了包根探测）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不把整个仓库塞进 tarball
 * ══════════════════════════════════════════════════════════════════
 *
 * 那样会带进 `apps/**`（0.5 MB 源码）、`packages/**`、`tools/`、`data/catalog/`（5 MB 的
 * pstack 实体示例）与整本 `docs/`——装完没人读，而 `--frozen-lockfile` 也解决不了
 * `workspace:*` 装不上的问题。**只装运行时要用的东西**。
 *
 * 用法：
 *
 *   pnpm run bundle:package             # 构建界面 → bundle → 拷资源 → npm pack
 *   pnpm run bundle:package --no-pack    # 只准备目录（调试布局时用）
 *   pnpm run bundle:package --skip-web   # 界面产物已经是最新的（省 30 秒）
 */

import { buildSync } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCommand } from './run-command.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
/** 打包的临时舞台（不进版本库：`.cache/` 已忽略）。 */
const STAGE = path.join(ROOT, '.cache', 'package-stage')
const PKG = path.join(STAGE, 'package')

/**
 * 保持**外部**（不 bundle 进去）的只有原生模块：它们要么带二进制、要么要现场编译，
 * bundle 进来既装不下也跑不了。其余纯 JS 依赖（zod / croner / tar-stream / unbzip2-stream
 * / mustache / yaml）全都 bundle 进单文件——装的时候**没有必需依赖**要解析（离线也装得上）。
 *
 * ⚠️ 这两个在代码里是**懒加载**（`createRequire` 现取、取不到就报一句能照着做的错），
 *   所以缺了它们只是"语音不可用"，不影响 daemon 起。
 */
export const EXTERNALS = ['decibri', 'sherpa-onnx-node']

/**
 * 资源怎么摆（`from` 是仓库里的相对路径，`to` 是包里的相对路径；纯函数，有测试）。
 *
 * ⚠️ `to` 与 `from` **故意不同**：包里的相对布局是给 `import.meta.url` 那几处读资源
 *   用的（见文件头），不是仓库目录树的镜像。
 */
export function stagedResources() {
  return [
    { from: 'apps/web/dist', to: 'dist', kind: 'dir' },
    { from: 'apps/daemon/src/run-hooks/pre-tool-use.py', to: 'dist/pre-tool-use.py', kind: 'file' },
    {
      from: 'apps/daemon/src/run-hooks/codex-pre-tool-use.py',
      to: 'dist/codex-pre-tool-use.py',
      kind: 'file',
    },
    {
      from: 'apps/daemon/src/run-hooks/hook_policy.py',
      to: 'dist/hook_policy.py',
      kind: 'file',
    },
    { from: 'apps/daemon/catalog', to: 'catalog', kind: 'dir' },
    { from: 'docs/guide', to: 'docs/guide', kind: 'dir' },
  ]
}

/**
 * 需要 bundle 的三个 Node 入口。更新助手必须和 daemon 一样是**自包含单文件**：
 * 它要在旧安装被移走之后运行，不能依赖安装目录或仓库里的任何模块。
 */
export function bundleTargets() {
  return [
    { entry: 'apps/daemon/src/cli.ts', outfile: 'dist/agentdeck.mjs' },
    { entry: 'apps/mcp/src/cli.ts', outfile: 'dist/agentdeck-mcp.mjs' },
    { entry: 'apps/daemon/src/app-update-helper.ts', outfile: 'dist/agentdeck-update.mjs' },
  ]
}

/**
 * 包里那份 `package.json`（纯函数，有测试）。
 *
 * 与仓库根那份**不是**同一份：根是 `private: true`（开发用的 workspace 根，不许发），
 * 这份才是可安装的产物。`bin` 指向 bundle，`files` 只列真正要装的四类东西。
 */
export function packageManifest({ version, description }) {
  return {
    name: 'agentdeck',
    version,
    description,
    type: 'module',
    license: 'Apache-2.0',
    bin: {
      agentdeck: 'dist/agentdeck.mjs',
      'agentdeck-mcp': 'dist/agentdeck-mcp.mjs',
    },
    files: ['dist', 'catalog', 'docs/guide', 'README.md', 'LICENSE'],
    engines: { node: '>=22.6' },
    /**
     * 原生/重依赖放 optional：装不上（没编译器 / 平台不支持）只是"语音不可用"，
     * 不该让整个安装失败。`npm i -g --omit=optional` 也能装出纯 daemon。
     */
    optionalDependencies: {
      decibri: '^5.8.0',
      'sherpa-onnx-node': '2.0.3',
    },
  }
}

function parseArgs(argv) {
  const out = { pack: true, web: true }
  for (const arg of argv) {
    if (arg === '--') continue
    if (arg === '--no-pack') out.pack = false
    else if (arg === '--skip-web') out.web = false
    else throw new Error(`不认识的参数：${arg}`)
  }
  return out
}

function copyInto(from, to) {
  const absFrom = path.join(ROOT, from)
  const absTo = path.join(PKG, to)
  if (!fs.existsSync(absFrom)) throw new Error(`缺资源：${from}（先跑 pnpm run build:web？）`)
  fs.mkdirSync(path.dirname(absTo), { recursive: true })
  fs.cpSync(absFrom, absTo, {
    recursive: true,
    // 保住可执行位（钩子脚本 / 目录里的 .sh）
    preserveTimestamps: true,
  })
}

function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const version = rootPkg.version
  const commit = (() => {
    try {
      return runCommand('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
    } catch {
      return 'unknown'
    }
  })()
  console.log(`打包 AgentDeck ${version}（${commit}）`)

  // ── ① 界面产物（daemon 托管的那份静态文件）──
  if (args.web) {
    console.log('  build:web …')
    runCommand('pnpm', ['run', 'build:web'], { cwd: ROOT, stdio: 'inherit' })
  }

  // ── ② 舞台目录 ──
  fs.rmSync(STAGE, { recursive: true, force: true })
  fs.mkdirSync(path.join(PKG, 'dist'), { recursive: true })

  // ── ③ bundle：daemon 入口和更新助手入口（后者替换安装时还要继续运行）──
  console.log('  esbuild bundle …')
  const targets = bundleTargets()
  for (const target of targets) {
    buildSync({
      absWorkingDir: ROOT,
      entryPoints: [path.join(ROOT, target.entry)],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: path.join(PKG, target.outfile),
      // 可读的堆栈：这是个本机工具，出错要能看懂，不为体积压到不可读
      logLevel: 'warning',
      external: [...EXTERNALS],
      /*
       * ⚠️ **不要**再加 banner shebang：两个入口自己第一行都是 shebang，
       *   esbuild 会把它原样保留在 bundle 顶部；再加一条就成了两行 shebang。
       */
    })
    /*
     * ⚠️ **必须给 ESM 产物补一个真的 `require`**：bundle 进来的第三方依赖里还有 CommonJS
     *   （例如 `yaml` 的 `composer.js` 会 `require('process')`），而 esbuild 在 ESM 产物里
     *   把它变成自己的 `__require` 垫片，那个垫片在没有 `require` 时**直接抛**
     *   「Dynamic require of "process" is not supported」（实测）。
     *   esbuild 的垫片是 `typeof require !== 'undefined' ? require : …`，所以在文件顶部给
     *   一个用 `createRequire(import.meta.url)` 造出来的 `require` 就够了。
     *   ⚠️ 不能用 `--banner:js` 塞：banner 会被放到入口自带的 shebang **之前**，于是出现
     *   **两行 shebang**（第 2 行是语法错误）。所以这里在 esbuild 之后自己插到 shebang 后面。
     */
    const bundlePath = path.join(PKG, target.outfile)
    const SHIM =
      "import { createRequire as __agentdeckCreateRequire } from 'node:module';\n" +
      'const require = __agentdeckCreateRequire(import.meta.url);\n'
    const lines = fs.readFileSync(bundlePath, 'utf8').split('\n')
    const hasShebang = lines[0]?.startsWith('#!') === true
    const out = hasShebang
      ? [lines[0], SHIM.trimEnd(), ...lines.slice(1)]
      : ['#!/usr/bin/env node', SHIM.trimEnd(), ...lines]
    fs.writeFileSync(bundlePath, out.join('\n'), 'utf8')
    fs.chmodSync(bundlePath, 0o755)
  }
  const bundleBytes = targets.reduce(
    (total, target) => total + fs.statSync(path.join(PKG, target.outfile)).size,
    0,
  )
  console.log(`  bundles ${(bundleBytes / 1024 / 1024).toFixed(1)} MB`)

  // ── ④ 资源（按包里那套相对布局，不是仓库目录树的镜像）──
  for (const item of stagedResources()) copyInto(item.from, item.to)
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(PKG, 'README.md'))
  if (fs.existsSync(path.join(ROOT, 'LICENSE'))) {
    fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(PKG, 'LICENSE'))
  }

  // ── ⑤ 包里那份 package.json ──
  fs.writeFileSync(
    path.join(PKG, 'package.json'),
    `${JSON.stringify(packageManifest({ version, description: rootPkg.description ?? '' }), null, 2)}\n`,
    'utf8',
  )

  // ── ⑥ npm pack（官方那一步：产出 tarball，之后 `npm i -g` 它）──
  if (!args.pack) {
    console.log(`\n只准备好了目录：${PKG}（--no-pack）`)
    return
  }
  /*
   * ⚠️ `--cache` 指到**仓库自己的**临时目录：`npm pack` 默认用 `~/.npm/_cacache`，
   *   那台机器上它可能被 root 写过（实测 EPERM：`Your cache folder contains root-owned
   *   files`）——本工具不该因为使用者 npm 缓存的所有权而失败，也不该往那里写东西。
   */
  const npmCache = path.join(STAGE, '.npm-cache')
  fs.mkdirSync(npmCache, { recursive: true })
  runCommand('npm', ['pack', '--pack-destination', STAGE, '--cache', npmCache], {
    cwd: PKG,
    stdio: 'inherit',
    env: { ...process.env, npm_config_cache: npmCache },
  })
  const tgz = fs
    .readdirSync(STAGE)
    .filter((f) => f.endsWith('.tgz'))
    .map((f) => path.join(STAGE, f))[0]
  if (tgz === undefined) {
    console.error('✗ npm pack 没有产出 tarball')
    process.exit(1)
  }
  const tgzBytes = fs.statSync(tgz).size
  console.log(
    [
      '',
      `✓ ${path.relative(ROOT, tgz)}（${(tgzBytes / 1024 / 1024).toFixed(1)} MB）`,
      '',
      '安装（npm 的标准做法，装完是一条独立命令）：',
      `  npm i -g ${path.relative(process.cwd(), tgz)}`,
      '  agentdeck --help',
      '',
      '它和当前这份代码已经脱开：装的是 bundle + 资源，不引用仓库里的任何路径。',
    ].join('\n'),
  )
}

// 只在**直接运行**时干活（被测试 import 时不要打包）。
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
