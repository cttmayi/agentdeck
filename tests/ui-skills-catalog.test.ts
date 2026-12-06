import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 技能页那两张**安装清单表**（从本地清单 / 远端目录）的形状（D452）。
 *
 * 为什么读源码判而不是只靠探针：这两张表要**点进页签、还要展开一个类别**才渲染，
 * 探针那条路（先切页签再点折叠）成本高又不稳；而这里要钉的两件事都是**结构**：
 *   · 名字格只有一处 `{e.name}`；
 *   · 两张表都走紧凑档（`tableClass="table--tight"`）。
 * 它们退化的样子恰恰都是"多写一行/少传一个属性"，源码看得见、也拦得住。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKILLS = join(ROOT, 'apps/web/src/views/Skills.svelte')

test('★★ 本地清单的名字格只印一次名字（D452：D236 改名留下的重复行不许回来）', () => {
  /**
   * 使用者原话："名字重复，比如 frontend-design 下面还有一个 frontend-design"。
   * 起因：D236 之前那一格是 `<code>{e.slug}</code>` + `<div>{e.name}</div>`
   * （机器名 + 中文标题）；D236 把 slug 与 name 合并成一个字段之后，两行成了
   * **同一个值印两遍**，而第二行没人删。
   *
   * 判据按"名字格这一段里 `{e.name}` 只出现一次"来写：换别的字段顶上也算过
   * （比如将来真把清单里的中文标题传下来），但**同一份名字不许出现两次**。
   */
  const text = readFileSync(SKILLS, 'utf8')
  const start = text.indexOf('{#each group.entries as e (e.name)}')
  assert.ok(start > 0, '找不到本地清单的行：`{#each group.entries as e (e.name)}`')
  const end = text.indexOf('{:else}', start)
  const row = text.slice(start, end > 0 ? end : start + 4000)
  const codeAt = row.indexOf('<code>{e.name}</code>')
  assert.ok(codeAt > 0, '名字格里应该有 `<code>{e.name}</code>`')
  // 只取**这一格**：往前找最近的 `<td>`，往后找它的 `</td>`——`{#each ... (e.name)}` 的
  // 键与 `{@const … === e.name}` 都在格外面，把窗口放宽会把它们算进来（第一版就报 2）
  const tdStart = row.lastIndexOf('<td>', codeAt)
  const tdEnd = row.indexOf('</td>', codeAt)
  assert.ok(tdStart >= 0 && tdEnd > tdStart, '名字格边界找不到')
  // 注释里引用 `{e.name}` 是**说明**、不是渲染——先把 `<!-- … -->` 抹掉再数
  const cell = row.slice(tdStart, tdEnd).replace(/<!--[\s\S]*?-->/g, '')
  const hits = (cell.match(/\{e\.name\}/g) ?? []).length
  assert.equal(hits, 1, `名字格附近出现了 ${hits} 次 {e.name}——同一个名字被印了多遍`)
})

test('★★ 两张安装清单表都走紧凑档（D452：与技能主表同一口径，行高 47px 而不是 55px）', () => {
  /**
   * 使用者原话："高度太高，不紧凑"。主表与「本机目录里的技能」早就用
   * `tableClass="table--tight"`（D431 紧凑变体：单元格竖内距 8px），
   * 唯独这两张安装清单表还是默认的 12px——同页两张表两种行高。
   */
  const text = readFileSync(SKILLS, 'utf8')
  const tables = [...text.matchAll(/<Table\b[\s\S]*?>/g)].map((m) => m[0])
  assert.equal(tables.length, 4, `技能页应该有 4 张表（主表 / 远端目录 / 本地清单 / 本机目录），实得 ${tables.length}`)
  const withoutTight = tables.filter((t) => !t.includes('tableClass="table--tight"'))
  assert.deepEqual(withoutTight, [], '这张表没走紧凑档：' + withoutTight.map((t) => t.slice(0, 80)).join(' | '))
})
