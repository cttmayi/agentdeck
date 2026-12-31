import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 安装页那**两张统一目录表**（技能 / 智能体）的形状（D452）。
 *
 * ⚠️ 2026-12：安装从技能页搬到了**独立一页**（`Install.svelte`，见使用者立项），
 *    这些表跟着搬走；技能页只剩已安装列表的两张表（主表 / 本机目录）。
 *
 * 为什么读源码判而不是只靠探针：这两件事都是**结构**：
 *   · 名字格只有一处 `{e.name}`；
 *   · 这些表都走紧凑档（`tableClass="table--tight"`）。
 * 它们退化的样子恰恰都是"多写一行/少传一个属性"，源码看得见、也拦得住。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKILLS = join(ROOT, 'apps/web/src/views/Skills.svelte')
const INSTALL = join(ROOT, 'apps/web/src/views/Install.svelte')

test('★★ 统一目录的名字格只印一次名字（D452：D236 改名留下的重复行不许回来）', () => {
  /**
   * 使用者原话："名字重复，比如 frontend-design 下面还有一个 frontend-design"。
   * 起因：D236 之前那一格是 `<code>{e.slug}</code>` + `<div>{e.name}</div>`
   * （机器名 + 中文标题）；D236 把 slug 与 name 合并成一个字段之后，两行成了
   * **同一个值印两遍**，而第二行没人删。
   *
   * 判据按"名字格这一段里 `{e.name}` 只出现一次"来写：换别的字段顶上也算过
   * （比如将来真把清单里的中文标题传下来），但**同一份名字不许出现两次**。
   * ⚠️ 2026-12：本地与远端目录合并后仍沿用同一判据。
   */
  const text = readFileSync(INSTALL, 'utf8')
  const start = text.indexOf('{#each skillCatalog as item (item.key)}')
  assert.ok(start > 0, '找不到统一技能目录的行：`{#each skillCatalog as item (item.key)}`')
  const end = text.indexOf('{:else}', start)
  const row = text.slice(start, end > 0 ? end : start + 4000)
  const rowStart = row.indexOf('<tr data-catalog-item')
  const cellTag = /<td(?:\s[^>]*)?>/.exec(row.slice(rowStart))
  const cellStart = cellTag ? rowStart + cellTag.index : -1
  const cellEnd = cellStart >= 0 ? row.indexOf('</td>', cellStart) : -1
  assert.ok(rowStart >= 0 && cellStart >= 0 && cellEnd > cellStart, '名字格边界找不到')
  const cell = row.slice(cellStart, cellEnd).replace(/<!--[\s\S]*?-->/g, '')
  const visibleText = cell.replace(/<[^>]*>/g, '')
  const hits = (visibleText.match(/\{item\.name\}/g) ?? []).length
  assert.equal(hits, 1, `名字格出现了 ${hits} 次 {item.name}——同一个名字被印了多遍`)
})

test('★★ 安装页两张统一目录表 + 技能页两张表都走紧凑档（D452：行高 47px 而不是 55px）', () => {
  /**
   * 使用者原话："高度太高，不紧凑"。主表与「本机目录里的技能」早就用
   * `tableClass="table--tight"`（D431 紧凑变体：单元格竖内距 8px），
   * 唯独这些安装清单表还是默认的 12px——同页两张表两种行高。
   *
   * 2026-12 起本地与远端按「装什么」合并成两张目录表；
   * 技能页只剩已安装列表两张（主表 / 本机目录）。
   */
  const tablesOf = (path: string) =>
    [...readFileSync(path, 'utf8').matchAll(/<Table\b[\s\S]*?>/g)].map((m) => m[0])
  const installTables = tablesOf(INSTALL)
  assert.equal(
    installTables.length,
    2,
    `安装页应该有 2 张表（统一技能目录 / 统一智能体目录），实得 ${installTables.length}`,
  )
  const hasTightClass = (table: string) =>
    /tableClass="(?:[^"]*\s)?table--tight(?:\s[^"]*)?"/.test(table)
  const withoutTightInstall = installTables.filter((table) => !hasTightClass(table))
  assert.deepEqual(
    withoutTightInstall,
    [],
    '安装页这张表没走紧凑档：' + withoutTightInstall.map((t) => t.slice(0, 80)).join(' | '),
  )
  const skillsTables = tablesOf(SKILLS)
  assert.equal(
    skillsTables.length,
    2,
    `技能页应该有 2 张表（主表 / 本机目录），实得 ${skillsTables.length}`,
  )
  const withoutTightSkills = skillsTables.filter((table) => !hasTightClass(table))
  assert.deepEqual(
    withoutTightSkills,
    [],
    '技能页这张表没走紧凑档：' + withoutTightSkills.map((t) => t.slice(0, 80)).join(' | '),
  )
})
