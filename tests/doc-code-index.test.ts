import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'

/*
 * ★ 2026-11（D297）：**代码索引不许指向不存在的文件**。
 *
 * 为什么需要这条机器判据：`docs/design/architecture.md` §13「想改 X，去哪」与 §13.1
 * 「谁钉住了什么」是**唯一一处**把"改哪段代码 → 去哪几个文件 / 跑哪几个测试"写在
 * 一张表里的地方（CLAUDE.md 也这么指着）。但它是**手写的**：每次退场（D122–D129 那
 * 一批、D295 删 `review-standard.ts`、D297 删 `routing/kind.ts`）都得有人记得回来
 * 改它。没人记得的时候，读者按表去 `apps/daemon/src/review.ts` 会扑空——而"扑空"
 * 不会报错，只会让人以为是自己找错了地方，于是再花十分钟翻目录树。
 *
 * 这条判据第一次跑就抓到了 15 处（`review.ts` / `actions.ts` / `script-executor.ts` /
 * `loop/bounds.ts` / `routing/kind.ts` / `rework-e2e.test.ts` / `tool-action-e2e.test.ts`
 * / `AgentDetail.svelte` / `termd 里的 verdict.ts` …），全都不是"作者写错"，而是
 * **退场之后没人回来改**。
 *
 * 判据只认**本仓库内的路径**，并且有三条刻意的豁免：
 *   ① 整行划掉（第一格带 `~~`）的行 = 已退场的条目，里面的文件名**就该是不存在的**
 *      ——它记录的是"这里原来是什么"，是历史，不是承诺；
 *   ② 只认以 `apps/` `packages/` `tools/` `tests/` `scripts/` `docs/` 开头的反引号
 *      路径：形如 `workdir-files.ts` 这种"同一行里省略了目录前缀"的简写（
 *      `apps/daemon/src/workdir.ts` / `workdir-files.ts`）不是独立路径，不能拿去判；
 *   ③ `{a,b}` 花括号展开先展开再逐项判（`state/{run,verdict,action}.ts`）；
 *   ④ 通配（`…/lib/*.test.ts`）与**行内划掉**（`~~apps/…/x.ts~~`）的 token 也跳过——
 *      后者是"活行里点名说'这个文件退场了'"的写法，与整行划掉同一语义。
 *
 * ⚠️ 它**不**扫整份 architecture.md：§4.3 与历史叙述里满是"这里原来是 X"的句子，
 *   那些提到已删文件是对的。范围收在 §13 一节（从 `## 13.` 到 `## 14.`），因为那一节
 *   的语义就是"照着去"。
 */

const ROOT = path.resolve(import.meta.dirname, '..')
const DOC = path.join(ROOT, 'docs', 'design', 'architecture.md')

/** 反引号里的路径 token（允许花括号展开）。 */
const TICKED = /`([^`\n]+)`/g
/** 只有这些根开头的才算"仓库内路径"。 */
const ROOTS = ['apps/', 'packages/', 'tools/', 'tests/', 'scripts/', 'docs/']

/** `state/{run,verdict}.ts` → ['state/run.ts', 'state/verdict.ts']；没有花括号就原样。 */
function expandBraces(token: string): string[] {
  const m = /^([^{]*)\{([^{}]*)\}(.*)$/.exec(token)
  if (!m) return [token]
  const head = m[1] ?? ''
  const tail = m[3] ?? ''
  return (m[2] ?? '')
    .split(',')
    .map((mid) => `${head}${mid.trim()}${tail}`)
}

/** 表格一行是不是"已退场"（第一格划掉）。 */
function isRetiredRow(line: string): boolean {
  const cells = line.split('|')
  const first = cells[1] ?? ''
  return first.includes('~~')
}

/**
 * 从 §13 一节的文本里抽出所有"承诺存在"的路径。
 *
 * 返回 `{ want, line }` 列表——带着行号，红了才能点名。
 */
function committedPaths(text: string): { want: string; line: number }[] {
  const out: { want: string; line: number }[] = []
  const lines = text.split('\n')
  for (const [i, line] of lines.entries()) {
    if (isRetiredRow(line)) continue
    for (const m of line.matchAll(TICKED)) {
      const token = (m[1] ?? '').trim().replace(/[，。；、]$/, '')
      // 一行里可能同时有 "`apps/daemon/src/x.ts` 的 `f()`"——只认像路径的那些
      if (!ROOTS.some((r) => token.startsWith(r))) continue
      /*
       * 两类"不是承诺"的 token，两家都必须跳过，否则判据会逼着人把真话改掉：
       *   · 通配（`apps/web/src/lib/*.test.ts`）——它指的是一批文件，不是一条路径；
       *   · 活行里提到"某个已经删掉的文件"时写成划掉的样子（`~~apps/…/x.ts~~`）——
       *     它与整行划掉是同一个意思："这里原来是什么"，不是"照着去"。
       */
      if (token.includes('*') || token.includes('~~')) continue
      for (const want of expandBraces(token)) {
        out.push({ want, line: i + 1 })
      }
    }
  }
  return out
}

/** 路径在磁盘上存在（文件或目录都算；`views/` 这种以 `/` 结尾的只认目录）。 */
function exists(want: string): boolean {
  const abs = path.join(ROOT, want.replace(/\/+$/, ''))
  return fs.existsSync(abs)
}

describe('★ §13 代码索引（想改 X，去哪）', () => {
  const md = fs.readFileSync(DOC, 'utf8')
  const start = md.indexOf('\n## 13.')
  const end = md.indexOf('\n## 14.')
  assert.ok(start > 0, 'architecture.md 里找不到 `## 13.` 这一节标题')
  assert.ok(end > start, 'architecture.md 里找不到 `## 14.` 这一节标题（§13 的结束边界）')

  const section = md.slice(start, end)
  const wanted = committedPaths(section)

  test('抽出来的路径数量像那么回事（防"抽了个空"的假绿）', () => {
    /*
     * ⚠️ 这条是为了防**假绿**：如果段落切错了（比如标题改了措辞）、或者正则没匹配上，
     * 下面那条"逐个存在"会在**空列表**上通过——一条什么也不检查的判据比没有更糟。
     * 实测这一节有 40+ 条路径；给一个明显偏低的门槛，将来条目只会变多。
     */
    assert.ok(
      wanted.length >= 30,
      `只从 §13 抽到 ${wanted.length} 条路径（预期 ≥ 30）——判据本身可能已经失效`,
    )
  })

  test('§13 里提到的每一个路径都真实存在', () => {
    const missing = wanted.filter((p) => !exists(p.want))
      // 去重后点名（同一条路径在多行出现时只报一次，但行号全列）
      .reduce<Map<string, number[]>>((acc, p) => {
        const list = acc.get(p.want) ?? []
        list.push(p.line)
        acc.set(p.want, list)
        return acc
      }, new Map())
    const report = [...missing]
      .map(([want, lines]) => `  ${want}（§13 第 ${lines.join('、')} 行）`)
      .join('\n')
    assert.equal(
      missing.size,
      0,
      `§13 引用了不存在的路径（退场之后没回来改索引，或者路径改了名）：\n${report}\n` +
        '—— 已退场的条目请把那行第一格划掉（`~~…~~`），判据就不再看它。',
    )
  })

  test('已退场的条目要说明它为什么没了', () => {
    /*
     * 划掉是豁免，但"划掉"本身不能变成偷懒的橡皮擦：退场条目必须写清理由（含日期与
     * 决策号），否则一年后没人知道"它为什么被划掉、还会不会回来"。这条判据很轻，
     * 但它把豁免的那扇门收窄到"必须留痕"。
     */
    const retiredRows = section
      .split('\n')
      .filter((l) => isRetiredRow(l) && l.trim().startsWith('|'))
    assert.ok(retiredRows.length > 0, '§13 里一条已退场条目都没有——这一节不该是这个样子')
    const weak = retiredRows.filter((l) => !/已退场/.test(l) || !/D\d+/.test(l))
    assert.deepEqual(
      weak.map((l) => l.slice(0, 60)),
      [],
      '已退场的条目必须写明"已退场"与决策号（例：`⚠️ **已退场（2026-11，D123）**：…`）',
    )
  })
})
