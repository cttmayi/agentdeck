import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * ★ D294：**终态那一列只能有两份**（协议一份、Web 一份），且必须逐项相同。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这是 §14 里唯一被点名"现在被破"的那条不变量（INV-18 终态状态集）
 * ══════════════════════════════════════════════════════════════════
 *
 * D294 之前 `'completed' / 'failed' / 'cancelled'` 这个三元组在仓库里写了**五遍**：
 *
 *   `packages/protocol/src/enums.ts`          官方那份（还配了一个 `isTerminalRunStatus()`）
 *   `apps/daemon/src/server.ts`               自己一份 `readonly string[]`
 *   `apps/daemon/src/crystallize.ts`          一份 `TERMINAL_EXEC_STATUSES`（注释写"与 server 同一份"）
 *   `apps/web/src/lib/pipeline.ts`            一个 `Set`
 *   `apps/web/src/lib/chat.ts`                一个只读数组 + `isTurnTerminal`
 *   `apps/web/src/lib/workflow-cards.ts`      一个只读数组 + 自己的 `isRunTerminal`
 *   `apps/web/src/lib/draft-live.ts`          一个私有 `TERMINAL`
 *
 * 值是同一批，所以**谁都没出错**——这正是它危险的地方：改协议那一天没有任何机制让
 * 这些联动，症状会是"某个页面的卡片永远显示『正在跑』"这种没人会往常量上想的形状。
 * 更刺眼的是协议自己那个 `isTerminalRunStatus()` 当时**零引用**（配套函数没人用，
 * 于是下一个人以为判定本来就该在 daemon 里手写一份）。
 *
 * D294 之后的面貌：Web 侧全站只从 `lib/run-status.ts` 取（前端不 import protocol，
 * 理由见 `apps/web/src/lib/api.ts` 顶部，所以那一份"抄"是没法避免的），daemon 直接
 * import 协议的判定。这份测试钉三件事：
 *
 *   ① 除那几处之外，**再没有第三个地方**写着这个三元组（新增即红，并点名文件）；
 *   ② 那两处**逐项相同**（抄一份不钉住，才是真正危险的那种抄）；
 *   ③ 协议那个判定函数**有真实调用点**（不许再退回"零引用"）。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 扫描范围：真正进产物的源码（`dist/`、`node_modules`、`.cache` 都不在里面）。 */
const SCAN_ROOTS = ['apps', 'packages', 'tools']

/** 这三个字面量就是"终态"。判定与顺序无关。 */
const TERMINAL_WORDS = ['completed', 'failed', 'cancelled'] as const

/**
 * 允许写这个三元组的地方，每一处都有它非写不可的理由。
 *
 * ⚠️ 这张表**只是"这些不是缺陷"的说明**，不是"随便往里加"的名单：
 *   加一处就等于又立了第二个真相，请先问"能不能从这两份取"。
 */
const ALLOWED: ReadonlyMap<string, string> = new Map([
  ['packages/protocol/src/enums.ts', '官方定义（daemon 与所有后端包从这里取）'],
  ['apps/web/src/lib/run-status.ts', 'Web 侧唯一一份（前端不 import protocol，见 api.ts 顶部）'],
  [
    'packages/domain/src/state/run.ts',
    '状态机的**转移表**：列"从 running 能到哪儿"，它本身就是转移的权威，不是终态清单的抄本',
  ],
])

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) await walk(abs, out)
    else if (/\.(ts|svelte)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(abs)
  }
  return out
}

/** 去掉注释，免得"注释里引用了旧写法"被判红（界面那几条判据踩过这个坑）。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 从一段字面量里读出状态名。 */
function wordsOf(literal: string): string[] {
  return [...literal.matchAll(/'([a-z_]+)'|"([a-z_]+)"/g)].map((m) => (m[1] ?? m[2])!)
}

/**
 * 找出"内容**恰好**是这三个字"的方括号字面量（`new Set([...])` 的内层也算）。
 *
 * "恰好"是关键：状态机里 `dispatched: [... 'completed' ...]` 这种转移表**包含**但不
 * **等于**终态集，不该判红；而"另起一份终态集合"必然是这三项不多不少。
 */
function exactTerminalLiterals(source: string): string[] {
  return [...stripComments(source).matchAll(/\[[^[\]]{0,300}\]/g)]
    .map((m) => m[0])
    .filter((lit) => {
      const words = wordsOf(lit)
      return words.length === TERMINAL_WORDS.length && TERMINAL_WORDS.every((w) => words.includes(w))
    })
}

/** 从某个文件的 `export const NAME = [...]` 声明里读出取值（不许靠"找第一个方括号"）。 */
async function declarationWords(rel: string, name: string): Promise<string[]> {
  const code = stripComments(await readFile(join(ROOT, rel), 'utf8'))
  const m = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(code)
  assert.ok(m, `${rel} 里找不到 \`${name} = [...]\` 的声明`)
  return wordsOf(m[1]!)
}

describe('D294：终态那一列只有两处（且两处逐项相同）', () => {
  test('★★★ 除那几处之外，没有第二个写着终态三元组的地方', async () => {
    /*
     * ⚠️ 测试文件**不在**扫描范围内：那里出现这个三元组通常是"等它跑完"的轮询条件
     *   （`['completed','failed','cancelled'].includes(status)`，用完就扔），
     *   不是"能被 import 的第二份定义"。这条判据要拦的是后者。
     */
    const offenders: string[] = []
    for (const root of SCAN_ROOTS) {
      for (const file of await walk(join(ROOT, root))) {
        const rel = relative(ROOT, file).split(sep).join('/')
        if (rel.endsWith('.test.ts') || ALLOWED.has(rel)) continue
        const lits = exactTerminalLiterals(await readFile(file, 'utf8'))
        if (lits.length > 0) offenders.push(`${rel} → ${lits[0]!.replace(/\s+/g, ' ')}`)
      }
    }
    assert.deepEqual(
      offenders,
      [],
      '终态三元组只允许出现在：\n' +
        [...ALLOWED].map(([rel, why]) => `  · ${rel}（${why}）`).join('\n') +
        `\n现在多出来的：\n${offenders.map((o) => `  ✗ ${o}`).join('\n')}\n` +
        '（要终态判定请用 `isTerminalRunStatus`：daemon 从 protocol 取，Web 从 `lib/run-status.ts` 取）',
    )
  })

  test('★★★ 两处**逐项相同**（抄一份而钉不住，才是真正危险的那种抄）', async () => {
    const protocol = (await declarationWords('packages/protocol/src/enums.ts', 'TERMINAL_RUN_STATUSES')).sort()
    const web = (await declarationWords('apps/web/src/lib/run-status.ts', 'TERMINAL_RUN_STATUSES')).sort()
    assert.deepEqual(protocol, [...TERMINAL_WORDS].sort(), '协议里那个三元组的取值变了')
    assert.deepEqual(web, protocol, 'Web 那份与协议不一致了——两边必须逐项相同')
  })

  test('★★ 协议的 `isTerminalRunStatus()` 有真实调用点（不许退回"零引用"）', async () => {
    const callers: string[] = []
    for (const root of SCAN_ROOTS) {
      for (const file of await walk(join(ROOT, root))) {
        const rel = relative(ROOT, file).split(sep).join('/')
        if (rel === 'packages/protocol/src/enums.ts') continue
        // 只算**调用**（`isTerminalRunStatus(`），不算注释里提到它
        if (/isTerminalRunStatus\s*\(/.test(stripComments(await readFile(file, 'utf8')))) callers.push(rel)
      }
    }
    assert.ok(
      callers.length > 0,
      '协议的 `isTerminalRunStatus()` 没有任何真实调用点——D294 之前它就是这样零引用的。' +
        '那种"配套函数没人用"的状态会让下一个人以为判定只有 daemon 里手写的那一份。',
    )
  })
})
