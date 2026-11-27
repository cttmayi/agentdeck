import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { highlightJs } from './code-highlight.ts'

/**
 * 编排代码高亮（`code-highlight.ts`）。
 *
 * 钉三件事：
 *   ① **顺序**：先转义再包标签——代码里的 `<` 不许变成真的标签（XSS）；
 *   ② **逐字**：把标签剥掉之后必须与原文**完全相同**（高亮只加颜色，不动字符）；
 *   ③ 该上色的上色：注释 / 字符串 / 数字 / 关键字 / 六个原语。
 */

/** 剥掉我们自己加的 `<span class="tok-…">` 与转义，还原成原文。 */
function plain(html: string): string {
  return html
    .replace(/<span class="tok-[a-z]+">/g, '')
    .replace(/<\/span>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

describe('编排代码高亮', () => {
  const CODE = [
    '// 周报：先取数再成稿',
    "const 取数 = agent('数据员')",
    'const 报告 = await flow([取数], "写一份 {{task}}")',
    'if (报告.message.length > 0) {',
    '  await gate(`这版可以发了吗`)',
    '}',
  ].join('\n')

  test('★★ 剥掉标签之后与原文逐字相同（高亮只上色，不动一个字）', () => {
    assert.equal(plain(highlightJs(CODE)), CODE)
  })

  test('★★ 代码里的 HTML 被转义：不许变成真标签（XSS 入口）', () => {
    const html = highlightJs("const x = '<script>alert(1)</script>'")
    assert.ok(!html.includes('<script>'), '尖括号必须被转义')
    assert.match(html, /&lt;script&gt;/)
    // 剥标签后原文还在
    assert.ok(plain(html).includes("'<script>alert(1)</script>'"))
  })

  test('★ 该上色的上色了：注释 / 字符串 / 数字 / 关键字 / 原语', () => {
    const html = highlightJs(CODE)
    assert.match(html, /tok-comment">\/\/ 周报/, '行注释')
    assert.match(html, /tok-string">'数据员'</, '单引号字符串')
    assert.match(html, /tok-string">"写一份 \{\{task\}\}"/, '双引号字符串（占位符原样）')
    assert.match(html, /tok-string">`这版可以发了吗`</, '模板串')
    assert.match(html, /tok-keyword">const</, '关键字')
    assert.match(html, /tok-keyword">await</, '关键字 await')
    assert.match(html, /tok-primitive">agent</, '原语 agent')
    assert.match(html, /tok-primitive">gate</, '原语 gate')
    assert.match(html, /tok-number">0</, '数字')
  })

  /*
   * ★★ D313：**正则字面量里有一个反引号**——第一版把它当成模板串的开头，一路找到下一个反引号
   * 才收尾，中间十几行全画成字符串。使用者原话："代码高亮显示有异常在如下这段，发生在'`'之后"
   * （贴的是 `AI调研者` 那条编排的判定函数，下一行就是 `.replace(/[*_`]/g, '')`）。
   *
   * ⚠️ 为什么原有那两条判据全绿：字符一个没丢，只错颜色——**"逐字相同"这条判据看得见丢字，
   * 看不见"颜色跨了十几行"**。所以这里必须量"颜色跑没跑出去"：
   *   ① 反引号那一段之后的东西**不许**还在 `tok-string` 里（具体：任何 `tok-string` 的
   *      文本里都不许出现 `末次` / `return` ——它们都在这段后面）；
   *   ② 正则自己要被认出来（`tok-regex`），并且那一行照样有关键字色。
   */
  test('★★ 正则里的反引号不许被当成模板串开头（颜色不许跑出这一行）', () => {
    const CODE = [
      'const 判定 = (意见) => {',
      "  const 全文 = String(意见 ?? '').replace(/[*_`]/g, '')",
      '  const 末次 = [...全文.matchAll(/结论\\s*:/g)].at(-1)?.[1]',
      '  if (末次 === undefined) {',
      "    return { result: 'fail', message: '没找到「结论」' }",
      '  }',
      '  return { result: 末次 }',
      '}',
    ].join('\n')
    const html = highlightJs(CODE)
    // ① 逐字仍然不许丢（这条是底线，不是重点）
    assert.equal(plain(html), CODE)
    /*
     * ② 正则被单独认出来了。
     *   ⚠️ 这里**不要**用正则字面量去比对（第一版写成 `/tok-regex">\/[*_`]\/g</`，
     *   结果 `[*_`]` 被当成"一个字符的字符类"、永远匹配不上，红了一次还看不出原因）。
     *   比"包含这段字"最直接。
     */
    assert.ok(html.includes('tok-regex">/[*_`]/g</span>'), '`/[*_`]/g` 要整体画成正则')
    // ③ 关键：字符串色的 token 里不许出现后面那些东西
    const strings = [...html.matchAll(/<span class="tok-string">([^<]*)<\/span>/g)].map((m) => m[1] ?? '')
    for (const tok of strings) {
      assert.ok(!tok.includes('末次'), `字符串色跑出去了：${JSON.stringify(tok)}`)
      assert.ok(!tok.includes('return'), `字符串色跑到了 return：${JSON.stringify(tok)}`)
    }
    // ④ 那一行之后的关键字照样上色（高亮没被打乱）
    assert.match(html, /tok-keyword">if</, 'if 是关键字')
    assert.match(html, /tok-keyword">return</, 'return 是关键字')
    // 这段代码里有**两处**正则（`/[*_`]/g` 与 `/结论\s*:/g`），两处都要画出来
    assert.equal(html.match(/tok-regex/g)?.length, 2, '两处正则都认出来了')
  })

  /*
   * ★ 除号不是正则：`a / b` 里的 `/` 不许被当正则开头（那样会把后面的代码当正则体）。
   * 反向的一侧也要量——只量"正则被认出来"的话，把每个 `/` 都当正则也能绿。
   */
  test('★ 除号不当正则；转义斜杠与 flags 都吃得下', () => {
    assert.equal(plain(highlightJs('const a = b / c')), 'const a = b / c')
    assert.ok(!highlightJs('const a = b / c').includes('tok-regex'), '`b / c` 里没有正则')
    // 真的除号（两边是标识符）：`total / 2` —— 不许被当正则
    assert.ok(!highlightJs('const avg = total / 2').includes('tok-regex'), '标识符中间的 `/` 是除号')
    // 对照那一侧：`=` 后面**确实**是正则开头（少了这条，"把每个 `/` 都当除号"也能绿）
    assert.ok(highlightJs('const re = /x/').includes('tok-regex'), '`=` 后面的是正则')
    // 真正的正则：转义斜杠 + flags（整段一个 token）
    const html = highlightJs('const re = /a\\/b/gi')
    assert.equal(plain(html), 'const re = /a\\/b/gi')
    assert.ok(html.includes('tok-regex">/a\\/b/gi</span>'), '转义斜杠与 flags 都在同一个 token 里')
  })

  test('没闭合的字符串 / 注释不许把整段吞掉（宁可整段灰掉，也不要循环或丢字）', () => {
    assert.equal(plain(highlightJs("const a = 'abc")), "const a = 'abc")
    assert.equal(plain(highlightJs('/* 没闭合')), '/* 没闭合')
    assert.equal(plain(highlightJs('')), '')
  })
})
