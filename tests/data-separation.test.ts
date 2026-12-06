import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 数据与代码分离（D460）。
 *
 * 使用者：「我想把数据从代码中分离出来，不放在主代码中，比如从本地清单安装技能等，
 * 让主程序到本仓库的某位置去拿信息。」
 *
 * 这份数据（技能安装清单）现在住在仓库根的 `data/catalog/`，主程序不再从自己的包里读它。
 * 这条判据钉的是**分离本身**：数据在 `data/` 那边、并且**只剩一份**。
 *
 * 为什么"只剩一份"值得一条机器检查：多留一份"备份/兜底副本"，就会有两个事实源，
 * 迟早出现"界面上装的是老的那份"。使用者为此明确说了不要本地备份显示。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('★★ 技能安装清单在 data/ 下（不在主程序包里），并且只有这一份', () => {
  const dataPath = join(ROOT, 'data', 'catalog', 'skills.json')
  assert.ok(existsSync(dataPath), `清单应该住在仓库根：${dataPath}`)
  assert.ok(
    !existsSync(join(ROOT, 'apps', 'daemon', 'catalog', 'skills.json')),
    '主程序的包里不该再有这份数据（D460：它已经搬去 data/catalog/）',
  )

  // 内容仍要是能解析的清单：搬完家格式坏了同样是事故
  const parsed = JSON.parse(readFileSync(dataPath, 'utf8')) as { schema?: string; items?: unknown[] }
  assert.ok(typeof parsed.schema === 'string' && parsed.schema !== '', '缺 schema')
  assert.ok(Array.isArray(parsed.items) && parsed.items.length > 0, '清单不该是空的')
})

test('★ 数据目录带说明（谁改、怎么加条目）——否则下一个人只能靠猜', () => {
  const readme = join(ROOT, 'data', 'catalog', 'README.md')
  assert.ok(existsSync(readme), 'data/catalog/ 该有一份 README.md')
  const text = readFileSync(readme, 'utf8')
  // 两件最容易被忘的事：怎么验证一条能装、加完跑什么
  assert.match(text, /SKILL\.md/, 'README 要说清"目录里必须有 SKILL.md"')
  assert.match(text, /pnpm run check/, 'README 要说清加完跑什么')
})
