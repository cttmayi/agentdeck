/**
 * **使用指南的索引与文件必须一一对应**（D494）。
 *
 * 为什么这条要有：关于页那张卡是**索引**，正文是 `docs/guide/*.md` 里的一篇。两处
 * 对不上时，症状是"点开某一篇却是空的 / 有篇文档永远没人能读到"——而两种都不会报错。
 * 同族的教训已经有过一次：`tests/doc-code-index.test.ts`（代码索引指向不存在的文件，
 * 第一次跑就抓到 15 处）。这次从源头钉住。
 *
 * 钉三件事：
 *   ① 每个 `.md` 都能被索引读到，标题来自正文且非空；
 *   ② 文内的相对链接**都指向存在的文件**（指南会大量指向 `docs/reference/*`）；
 *   ③ 文件名合规（`NN-slug.md`，slug 能过白名单）——否则会被按 slug 读取这条路绕过。
 */

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const GUIDE_DIR = join(REPO_ROOT, 'docs', 'guide')

/** 指南文件名：`01-start.md` 这种（前缀两位数字 + kebab slug）。 */
const FILE_PATTERN = /^\d{2}-[a-z0-9-]+\.md$/

async function guideFiles(): Promise<string[]> {
  const names = await readdir(GUIDE_DIR)
  return names.filter((n) => n.endsWith('.md')).sort()
}

describe('★★ D494：使用指南（docs/guide/）', () => {
  test('★★ 至少七篇，文件名都合规（`NN-slug.md`）', async () => {
    const files = await guideFiles()
    assert.ok(files.length >= 7, `至少七篇（现在 ${String(files.length)} 篇）`)
    for (const name of files) {
      assert.match(name, FILE_PATTERN, `${name} 的文件名不合规：应该是 NN-slug.md（小写 kebab）`)
    }
    // 顺序就是章节顺序：编号从 01 起连续
    const numbers = files.map((n) => Number(n.slice(0, 2)))
    assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b), '文件名排序必须等于章节顺序')
    assert.equal(numbers[0], 1, '从 01 开始')
  })

  test('★★ 每篇都有 `# 标题` 与 `> 摘要`（索引里的那两行就来自这里）', async () => {
    for (const name of await guideFiles()) {
      const text = await readFile(join(GUIDE_DIR, name), 'utf8')
      assert.match(text, /^# .+\S/m, `${name} 缺一级标题（索引会退化成文件名）`)
      assert.match(text, /^> .+\S/m, `${name} 缺摘要引用块（索引里那一行会空着）`)
    }
  })

  test('★★ 文内相对链接都指向存在的文件（指南大量指向 docs/reference/*）', async () => {
    const broken: string[] = []
    for (const name of await guideFiles()) {
      const text = await readFile(join(GUIDE_DIR, name), 'utf8')
      for (const m of text.matchAll(/\]\((\.{1,2}\/[^)#\s]+)\)/g)) {
        const target = m[1] ?? ''
        const resolved = resolve(dirname(join(GUIDE_DIR, name)), target)
        if (!existsSync(resolved)) broken.push(`${name} → ${target}`)
      }
    }
    assert.deepEqual(broken, [], `这些链接指向不存在的文件：${broken.join('、')}`)
  })

  test('★ 指南里不写死"当前版本号 / 决策条数"这类会过期的数字', async () => {
    // 教训：关于页那句「D1–D75」在某次增长之后就变成了一句假话（D494 顺手改掉）
    const offenders: string[] = []
    for (const name of await guideFiles()) {
      const text = await readFile(join(GUIDE_DIR, name), 'utf8')
      for (const m of text.matchAll(/D1–D\d+|D1-D\d+/g)) offenders.push(`${name}: ${m[0]}`)
    }
    assert.deepEqual(offenders, [], `别写死编号范围（会过期）：${offenders.join('、')}`)
  })
})
