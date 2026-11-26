import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'

import { COMMANDS } from '../apps/cli/src/commands.ts'

/*
 * ★ 2026-11（D301）：**命令行手册里的命令表必须真的和代码一致**。
 *
 * 为什么单独立一条而不是并进 `apps/cli/src/cli.test.ts`：那边守的是**代码自身**的一致性
 * （命令集不越权、`USAGE` 与 `COMMANDS` 相同），这份手册是**给人和 agent 读的第三方文档**
 * ——它可以离代码很远、也没人会在改命令时想起它。而这里的漂移代价和 D297 那次一样：
 * 照着文档调用一条已经不存在的命令（`reports` 退场那次就是这么来的），
 * 或者反过来——**文档漏了一条，读者以为平台没有这个能力**。
 *
 * 判据三件：
 *   ① 手册 §3 那张表里的每一条命令都在 `COMMANDS` 里（多出来的 = 文档在教人调 404）；
 *   ② `COMMANDS` 里每一条都在手册里（漏掉的 = 读者以为没有这个能力）；
 *   ③ 手册里的退出码表与 `main.ts` 的 `EXIT` 逐项相同（脚本靠退出码分支，错一位就是静默跑飞）。
 */

const ROOT = path.resolve(import.meta.dirname, '..')
const DOC = path.join(ROOT, 'docs', 'reference', 'cli.md')
const MAIN = path.join(ROOT, 'apps', 'cli', 'src', 'main.ts')

/** 手册 §3 的命令表：`| \`status\` | …`——第一格是反引号里的命令名（带旗标也算）。 */
function documentedCommands(md: string): string[] {
  const section = md.slice(md.indexOf('## 3. 命令表'), md.indexOf('## 4. 输出'))
  const out: string[] = []
  for (const line of section.split('\n')) {
    if (!line.trim().startsWith('|')) continue
    const first = line.split('|')[1] ?? ''
    const m = /^`([a-z][a-z-]*)/.exec(first.trim())
    if (m) out.push(m[1] as string)
  }
  return out
}

describe('★ 命令行手册（docs/reference/cli.md）', () => {
  const md = fs.readFileSync(DOC, 'utf8')
  const docNames = documentedCommands(md)
  const codeNames = COMMANDS.map((c) => c.name)

  test('抽出来的命令数量像那么回事（防"抽了个空"的假绿）', () => {
    /*
     * ⚠️ 同 `tests/doc-code-index.test.ts` 那条：段落切错、正则没匹配上时，
     * 下面两条"逐个相同"会在**空列表**上互相通过。给一个明显偏低的门槛。
     */
    assert.ok(docNames.length >= 10, `只从手册抽到 ${docNames.length} 条命令（预期 ≥ 10）`)
  })

  test('手册里没有代码里不存在的命令', () => {
    const ghost = docNames.filter((n) => !codeNames.includes(n))
    assert.deepEqual(
      ghost,
      [],
      `手册写了代码里没有的命令（照着调会 404）：${ghost.join(', ')}。` +
        '命令退场时这份表要跟着删，或者写明"已退场"并移出命令表。',
    )
  })

  test('代码里的每条命令手册都写了', () => {
    const missing = codeNames.filter((n) => !docNames.includes(n))
    assert.deepEqual(
      missing,
      [],
      `手册漏了这些命令（读者会以为平台没有这个能力）：${missing.join(', ')}`,
    )
  })

  test('手册里的退出码与 main.ts 的 EXIT 逐项相同', () => {
    /*
     * `main.ts` 是入口脚本（import 就会执行 `main()`），所以这里**读源码而不是 import**：
     * 从 `const EXIT = { … }` 那一段里抠 `名字: 数字`。
     */
    const src = fs.readFileSync(MAIN, 'utf8')
    const start = src.indexOf('const EXIT = {')
    assert.ok(start > 0, 'main.ts 里找不到 `const EXIT = {` 那一段')
    const block = src.slice(start, src.indexOf('} as const', start))
    const codeExits = [...block.matchAll(/([a-z]+):\s*(\d+)/g)].map((m) => [m[1], m[2]] as const)
    assert.ok(codeExits.length >= 4, `EXIT 里只抠到 ${codeExits.length} 项，判据本身可能失效`)

    // 手册 §5 的表格：`| \`0\` | 成功 | …`
    const section = md.slice(md.indexOf('## 5. 退出码'), md.indexOf('## 6. 改这条命令行的规矩'))
    const docExitCodes = [...section.matchAll(/^\|\s*`(\d+)`\s*\|/gm)].map((m) => m[1])
    const codeExitCodes = codeExits.map(([, code]) => code)
    assert.deepEqual(
      [...docExitCodes].sort(),
      [...codeExitCodes].sort(),
      `退出码不一致（手册：${docExitCodes.join('/')}；代码：${codeExitCodes.join('/')}）` +
        '——脚本靠退出码分支，少一个或多一个都是静默的分支跑飞',
    )
  })
})
