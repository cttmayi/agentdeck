/**
 * **使用指南**（D494）：目录清单与单篇读取。
 *
 * 这一族钉的是"指南能不能被界面可靠地读到"，而不是内容好不好——内容由
 * `tests/doc-guide.test.ts` 管（索引与文件一一对应、文内链接都指向存在的文件）。
 *
 * 三条要钉住的：
 *   ① 索引里每一篇的标题/摘要**来自正文**（不是另写一份）；
 *   ② slug 白名单挡住路径穿越（`..`、分隔符、大写）；
 *   ③ 目录不在时**如实说**（`available: false` + 原因），不许静默空表。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { GUIDE_SLUG_PATTERN, readGuideDoc, readGuideIndex } from './guide-docs.ts'

describe('★★ D494：使用指南的读取口径', () => {
  test('★★ 索引里每篇都有标题，顺序按文件名（文件名带 01–07 前缀）', async () => {
    const index = await readGuideIndex()
    assert.equal(index.available, true, `指南目录该在：${index.reason}`)
    assert.ok(index.entries.length >= 7, `至少七篇，实际 ${String(index.entries.length)} 篇`)
    for (const entry of index.entries) {
      assert.match(entry.slug, GUIDE_SLUG_PATTERN, `slug 必须过白名单：${entry.slug}`)
      assert.notEqual(entry.title.trim(), '', `${entry.slug} 的标题不能是空的`)
      assert.notEqual(entry.title, entry.slug, `${entry.slug} 的标题该来自正文的 "# " 那行`)
      assert.notEqual(entry.summary.trim(), '', `${entry.slug} 的摘要该来自正文的 "> " 那行`)
    }
    const slugs = index.entries.map((e) => e.slug)
    assert.deepEqual(slugs, [...slugs].sort(), '顺序必须按文件名（章节顺序）')
  })

  test('★ 单篇能读到正文，且标题与索引里的一致（同一份来源，不会两边打架）', async () => {
    const index = await readGuideIndex()
    const first = index.entries[0]
    assert.ok(first !== undefined)
    const doc = await readGuideDoc(first.slug)
    assert.ok(doc !== null)
    assert.equal(doc!.title, first.title)
    assert.equal(doc!.summary, first.summary)
    assert.ok(doc!.markdown.length > 200, '正文不能是空的')
    assert.ok(doc!.markdown.startsWith('# '), '正文第一行就是标题')
  })

  test('★★ slug 白名单挡住路径穿越（`..` / 分隔符 / 大写 / 空 / 超长）', () => {
    for (const bad of ['../secret', 'a/b', 'A-b', '', 'x'.repeat(65), 'a b', '　']) {
      assert.equal(GUIDE_SLUG_PATTERN.test(bad), false, `该被白名单拒掉：${JSON.stringify(bad)}`)
    }
    assert.equal(GUIDE_SLUG_PATTERN.test('01-start'), true)
  })

  test('★ 非法 slug 一律返回 null（不抛错、也不去读别的地方）', async () => {
    for (const bad of ['../package', 'a/b', 'NOT-EXIST', '']) {
      assert.equal(await readGuideDoc(bad), null, `${JSON.stringify(bad)} 必须读不到`)
    }
  })

  test('不存在但合法的 slug 也是 null（调用方据此回 404，而不是给空文档）', async () => {
    assert.equal(await readGuideDoc('99-not-a-real-chapter'), null)
  })
})
