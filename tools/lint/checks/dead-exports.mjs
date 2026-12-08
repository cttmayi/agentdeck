/**
 * 附加检查：**死导出**（`agentdeck/dead-export`）——`export` 出来但没有任何人引用。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有它（`CLAUDE.md` 硬约束 5 点名的头号缺陷）
 * ══════════════════════════════════════════════════════════════════
 *
 * "本仓库最常见的缺陷是'字段/接口/界面都在，就是没有代码路径让它发生'。留一处死接口，
 * 早晚有人以为它生效了。" 两次真实事故：
 *
 *   · **D261**：编排资料里写的 `main.js` 的 `return` 是**死代码**——写了、没人读；
 *   · **D384/D385**：编排模式下的「启动方式」是个**死界面**——按钮在、点了没用。
 *
 * 类型检查抓不到它（导出一个没人用的函数完全合法），测试也抓不到（没有代码路径经过它）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不是 ESLint 规则
 * ══════════════════════════════════════════════════════════════════
 *
 * 这需要**全局引用图**（"整个仓库里有没有人提到这个名字"），而 ESLint 的每条规则只看
 * 自己那一个文件。硬塞进规则里就得让规则去读别的文件、自己造一份索引——比独立脚本更绕。
 * 所以它走"附加检查"（`run.mjs` 统一汇总与记基线）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 口径（保守：宁可漏，不许冤枉）
 * ══════════════════════════════════════════════════════════════════
 *
 * 判定"活着"的三种情形：
 *   ① 名字出现在**别的文件**里（导入、使用、字符串里…都算——字符串也算，因为动态拼
 *      出来的用法我们判不出来，宁可放过）；
 *   ② 名字在**本文件**里出现一次以上（定义那一次不算）；
 *   ③ 某个文件 `export * from '<本文件去掉了 .ts>'` ⇒ 本文件的导出全部算活着
 *      （星号再导出之后，真正的使用者从索引文件进来，静态看不出是哪几个）。
 *
 * 不参与判定的：
 *   · **`.svelte` 文件参与"使用"统计但不参与"定义"**：界面里 `use:enhanceMarkdownAction`、
 *     `setMarkdownHtmlMode(...)` 都是真实使用点——只扫 `.ts` 会把它们全判成没人用
 *     （第一次落地就这么误报了 20 多个）；
 *   · `*.test.ts` 的导出（测试夹具/桩，本来就只给同一个测试文件用）；
 *   · `.d.ts`；`main.ts` / `cli.ts` 这类**进程入口**（没有别的文件导入它们是对的）；
 *   · 基线里的存量（历史包袱，见 `tools/lint/baseline.json`）。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import ts from 'typescript'

/**
 * 定义来源：只从这些目录的 `src/` 里找 `export`。
 * （`tools/` 里的工具脚本是 `.mjs`，本来就不导出给别处用。）
 */
const ROOTS = ['apps', 'packages', 'tools']
/**
 * 使用来源：**仓库根的 `tests/` 与 `scripts/` 也要算**——仓库级判据（`tests/ui-style.test.ts`
 * 那一批）会 import 产品模块；不把它们算进来，只在 `tests/` 里用到的导出就会被冤枉成死接口。
 */
const USAGE_ONLY_ROOTS = ['tests', 'scripts']

/** 进程入口：没有别的文件导入它是**正常**的。 */
const ENTRY = new Set(['main.ts', 'cli.ts', 'index.ts'])

let cache = null

function sourceFiles() {
  if (cache !== null) return cache
  const files = []
  for (const root of ROOTS) walk(root, files)
  cache = files
  return files
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '.cache'].includes(entry.name)) continue
      walk(full, out)
      continue
    }
    const isTs = entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')
    const isSvelte = entry.name.endsWith('.svelte')
    if (!isTs && !isSvelte) continue
    // 只扫源码目录：`src/`（`web/src` 也在内），跳过构建产物与 fixtures 里的临时文件
    if (!full.includes('/src/')) continue
    out.push(full)
  }
  return out
}

/** 这个文件里 `export` 了哪些名字（带行号）。 */
function exportsOf(sf, text) {
  const out = []
  const add = (name, node) => {
    if (name === undefined || name === '' || name === 'default') return
    out.push({ name, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 })
  }
  const visit = (node) => {
    const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
    const exported = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true
    if (exported) {
      if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
        add(node.name?.text, node)
      } else if (ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
        add(node.name.text, node)
      } else if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) add(d.name.text, d)
        }
      }
    }
    // `export { a, b as c }`：**被导出的那个名字**才是外部看到的名字
    if (ts.isExportDeclaration(node) && node.exportClause !== undefined && ts.isNamedExports(node.exportClause)) {
      for (const spec of node.exportClause.elements) add((spec.name ?? spec.propertyName)?.text, spec)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** 文件里出现的所有标识符名（不算定义位置也一样算——重在"提到过"）。 */
function identifierCounts(text) {
  const counts = new Map()
  // 用一个宽松的标识符扫描：字符串里出现同名也算（见文件头 ①）
  for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const name = m[0]
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return counts
}

/** `export * from './x'` 指向的模块路径（用来把索引文件的导出整体算活）。 */
function starReexports(sf) {
  const out = []
  const visit = (node) => {
    if (ts.isExportDeclaration(node) && node.exportClause === undefined && node.moduleSpecifier !== undefined) {
      if (ts.isStringLiteral(node.moduleSpecifier)) out.push(node.moduleSpecifier.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** 只贡献"使用"的文件（仓库根 `tests/`、`scripts/`）。 */
function usageOnlyFiles() {
  const out = []
  for (const root of USAGE_ONLY_ROOTS) {
    try {
      walkAll(root, out)
    } catch {
      // 目录不存在（或不在这个 checkout 里）就不是问题
    }
  }
  return out
}

function walkAll(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '.cache'].includes(entry.name)) continue
      walkAll(full, out)
      continue
    }
    if (/\.(ts|svelte|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

export async function check() {
  const files = sourceFiles()
  const perFile = new Map()
  const globalCounts = new Map()
  const starTargets = new Set()

  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const counts = identifierCounts(text)
    for (const [name, n] of counts) globalCounts.set(name, (globalCounts.get(name) ?? 0) + n)
    // `.svelte` 只贡献"使用"，不贡献"定义"（组件里导出符号不是本仓库的写法）
    if (!file.endsWith('.ts')) continue
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    perFile.set(file, { exports: exportsOf(sf, text), counts })
    for (const target of starReexports(sf)) starTargets.add(join(file, '..', target).split('\\').join('/'))
  }

  // 仓库根的 tests / scripts：同一条宽松扫描，只加进"使用"计数
  for (const file of usageOnlyFiles()) {
    const text = readFileSync(file, 'utf8')
    for (const [name, n] of identifierCounts(text)) globalCounts.set(name, (globalCounts.get(name) ?? 0) + n)
  }

  const findings = []
  for (const [file, info] of perFile) {
    if (file.endsWith('.test.ts')) continue
    if (ENTRY.has(basename(file))) continue
    const normalized = file.split('\\').join('/')
    const reexportedByStar = [...starTargets].some((target) => {
      const want = normalized.replace(/\.ts$/, '')
      return target === want || target === `${want}/index`
    })
    if (reexportedByStar) continue
    for (const one of info.exports) {
      const inFile = info.counts.get(one.name) ?? 0
      const everywhere = globalCounts.get(one.name) ?? 0
      // 本文件里：定义占 1 次；出现 ≥2 次说明本文件自己用过
      const usedLocally = inFile >= 2
      // 别的文件里也提到过 ⇒ 就算活着（保守，见文件头 ①）
      const usedElsewhere = everywhere > inFile
      if (usedLocally || usedElsewhere) continue
      findings.push({
        rule: 'agentdeck/dead-export',
        file,
        line: one.line,
        snippet: `export ${one.name}`,
        message:
          `\`${one.name}\` 导出之后没有任何人引用（本文件也没用）→ 删掉它，或者让它的调用方真的用上；` +
          '死接口最坏的地方是"看起来生效了"（CLAUDE.md 硬约束 5，D261/D384 都是它）',
      })
    }
  }
  return findings
}
