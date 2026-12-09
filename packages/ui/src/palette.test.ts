import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PALETTE_IDS, normalizePalette } from './palette.ts'

/**
 * 配色预设（D495）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这组测试要挡住的错
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **陌生的值不许悄悄换成别的配色**：`localStorage` 里那串字可能来自旧版本、来自
 *    手改、来自别的分支——认不出就回 `classic`（"就是不生效"比"变成另一种配色"
 *    好排查：前者一眼可见，后者会被当成"设置没保存成功"）。
 * ② **每个非 `classic` 的预设都必须在 `app.css` 里有亮、暗两块**：这是最容易漏的一步——
 *    `palette.ts` 认得这个词、设置页也列了它，而 CSS 里没有那块 ⇒ 选了跟没选一样，
 *    界面上看不出任何问题，只有使用者会说"我点了没反应"。
 */

describe('配色：认得的取值', () => {
  test('四个预设都认得（顺序就是设置页里的顺序）', () => {
    assert.deepEqual([...PALETTE_IDS], ['classic', 'converge', 'warm', 'indigo'])
    for (const id of PALETTE_IDS) assert.equal(normalizePalette(id), id)
  })

  test('认不出的值一律回 classic（不猜成别的配色）', () => {
    // null = 从没选过（localStorage 里没有那个键）
    assert.equal(normalizePalette(null), 'classic')
    assert.equal(normalizePalette(''), 'classic')
    assert.equal(normalizePalette('Classic'), 'classic', '大小写不认——写错就是写错')
    assert.equal(normalizePalette('solarized'), 'classic', '旧版本/别的分支可能留下的名字')
    assert.equal(normalizePalette(' warm '), 'classic', '带空格也不认，不做"贴心的" trim')
  })
})

describe('配色：CSS 里真的有那几块', () => {
  // 路径从**仓库根**算：`import.meta.url` 在 `packages/ui/src/` 下
  const css = readFileSync(
    new URL('../../../packages/ui/src/styles/app.css', import.meta.url),
    'utf8',
  ).replace(/\/\*[^]*?\*\//g, '')

  for (const id of PALETTE_IDS) {
    if (id === 'classic') continue
    test(`${id}：亮、暗两块都在 app.css 里`, () => {
      assert.match(css, new RegExp(`:root\\[data-palette='${id}'\\]\\s*\\{`), `缺亮色块`)
      assert.match(
        css,
        new RegExp(`:root\\[data-palette='${id}'\\]\\[data-theme='dark'\\]\\s*\\{`),
        `缺暗色块`,
      )
    })
  }

  test('classic 不挂属性（界面上"没有 data-palette"就是现在这一套）', () => {
    assert.doesNotMatch(css, /:root\[data-palette='classic'\]/)
  })

  /**
   * ★ 顺序是**语义**，不是排版：`:root[data-palette='x']` 与 `:root[data-theme='dark']`
   *   特异性相同（0,2,0），后写的赢。于是亮色预设必须排在暗色块**前面**（否则暗色主题
   *   下亮色预设会盖掉暗色值——界面会变成"暗色主题 + 亮色底色"），暗色预设排在**后面**。
   *   哪天有人把它们"按预设分组整理"到一起，这条会红。
   */
  test('亮色预设写在暗色块之前、暗色预设写在之后（特异性相同，靠源序决胜）', () => {
    const darkAt = css.search(/\n:root\[data-theme='dark'\]\s*\{/)
    assert.ok(darkAt > 0, 'app.css 里找不到暗色块')
    for (const id of PALETTE_IDS) {
      if (id === 'classic') continue
      const lightAt = css.search(new RegExp(`\\n:root\\[data-palette='${id}'\\]\\s*\\{`))
      const darkBlockAt = css.search(
        new RegExp(`\\n:root\\[data-palette='${id}'\\]\\[data-theme='dark'\\]\\s*\\{`),
      )
      assert.ok(lightAt > 0 && lightAt < darkAt, `${id} 的亮色块必须在暗色块之前`)
      assert.ok(darkBlockAt > darkAt, `${id} 的暗色块必须在暗色块之后`)
    }
  })
})
