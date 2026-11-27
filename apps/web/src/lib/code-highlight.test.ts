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
 *
 * ★ 2026-11（D314）末尾那条**对照判据**：把同一段代码同时喂给 `highlight.js`（仓库里
 *   本来就有、文件查看器在用），**只在这个测试里**当 oracle——它说是正则/字符串/注释/数字的地方，
 *   我们必须也落在对应的 token 上。
 *
 *   为什么不干脆把运行时换成 hljs（量过：同一份 88 行编排，它 12.7ms、我们 0.25ms，
 *   而且它把 `agent`/`loop` 当普通函数名，六原语的强调色就没了）：**自写的代价是"永远可能
 *   还有下一个边角"**（D313 那个反引号就是），用一个成熟语法当对照，比换掉运行时划算得多。
 *   所以 hljs **只出现在测试里**，别把它搬进 `code-highlight.ts`。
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

/* ══════════════════════════════════════════════════════════════════
 * 对照 oracle（只在测试里用）：highlight.js
 * ══════════════════════════════════════════════════════════════════ */

interface 区间 {
  start: number
  end: number
  cls: string
}

/** 解 HTML 实体（我们与 hljs 各转各的，要比就得先都还原成原文）。 */
function 反转义(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_m, n: string) => {
    if (n === 'amp') return '&'
    if (n === 'lt') return '<'
    if (n === 'gt') return '>'
    if (n === 'quot') return '"'
    return "'"
  })
}

/**
 * 把 `<span class="…">` 包出来的 HTML 拆成**原文 + 每段 token 的字符区间**。
 *
 * 为什么要区间而不是"数几个 token"：要判"两边说的是**同一段字**"，只有偏移量能判。
 * 两边的类名先统一成一套：我们的是 `tok-regex`，hljs 的是 `hljs-regexp` / `hljs-string` …
 * 其余 hljs 类统一成 `other`（我们不强求跟它同一种着色，只要求该认出来的认出来）。
 */
function 拆区间(html: string): { text: string; tok: 区间[] } {
  const tok: 区间[] = []
  const 栈: 区间[] = []
  let text = ''
  let i = 0
  const tag = /<span class="([^"]*)">|<\/span>/g
  const 归一 = (raw: string): string => {
    if (raw.startsWith('tok-')) return raw.slice(4)
    if (raw.startsWith('hljs-regexp')) return 'regexp'
    if (raw.startsWith('hljs-string')) return 'string'
    if (raw.startsWith('hljs-comment')) return 'comment'
    if (raw.startsWith('hljs-number')) return 'number'
    return 'other'
  }
  for (const m of html.matchAll(tag)) {
    const at = m.index ?? 0
    text += 反转义(html.slice(i, at))
    i = at + m[0].length
    // 先把当前长度同步给所有还开着的 span（含马上要收尾的这个），顺序错了 end 会短一截
    for (const 开 of 栈) 开.end = text.length
    if (m[1] === undefined) {
      栈.pop()
    } else {
      const 段: 区间 = { start: text.length, end: text.length, cls: 归一(m[1]) }
      栈.push(段)
      tok.push(段)
    }
  }
  text += 反转义(html.slice(i))
  for (const 开 of 栈) 开.end = text.length
  return { text, tok }
}

/** 某个字符区间是否整段落在某一类 token 里。 */
function 命中(tok: 区间[], start: number, end: number, cls: string): boolean {
  return tok.some((t) => t.cls === cls && t.start <= start && t.end >= end)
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

  /*
   * ★★★ D314：**对照判据**——同一段代码，我们和 `highlight.js` 必须对"这几段字是什么"有同一套说法。
   *
   * 为什么需要它：D313 那个坑（正则字符类里的反引号被当成模板串）**原有判据全绿**，
   * 因为"剥标签逐字相同"看得见丢字、看不见"颜色跨了十几行"。这类缺陷靠人肉看是不行的，
   * 得有个**独立实现**在旁边对着说。hljs 成熟、认全 JS，正好当这个 oracle。
   *
   * 量四件事（都按**字符区间**比，不是数个数）：
   *   ① 正则：hljs 说是 `regexp` 的地方我们必须是 `regex`，我们说是 `regex` 的地方它也必须是
   *      `regexp`——**两个方向都量**（只量一个方向的话，"全当正则"或"全不当正则"都能蒙过一边）；
   *   ② 字符串 / ③ 注释 / ④ 数字：要求**包含**（hljs 的区间要落在我们对应 token 里）。
   *      用包含而不是相等：hljs 会把模板串里的 `${…}` 再套一层 `hljs-subst`，
   *      我们只画一整段 `tok-string`——那是**更粗**但同样正确的说法，不该判红。
   */
  test('★★★ 与 highlight.js 对照：正则/字符串/注释/数字四种说法不许打架', async () => {
    const core = (await import('highlight.js/lib/core')) as unknown as {
      default: {
        registerLanguage: (n: string, l: unknown) => void
        highlight: (c: string, o: unknown) => { value: string }
      }
    }
    const js = (await import('highlight.js/lib/languages/javascript')) as unknown as { default: unknown }
    core.default.registerLanguage('javascript', js.default)

    /*
     * 语料：真机上撞过的形状 + 材料里的五份例子。
     *   ⚠️ 用的是**仓库里的**材料，不读使用者的数据目录（测试不许依赖本机装了什么）。
     */
    const 片段 = [
      // D313 现场：字符类里的反引号
      "const 全文 = String(意见 ?? '').replace(/[*_`]/g, '')",
      'const 末次 = [...全文.matchAll(/结论\\s*:/g)].at(-1)?.[1]',
      // 除号 / 正则的边界
      'const avg = total / 2',
      'const re = /a\\/b/gi',
      'if (/fail/.test(全文)) await 收尾.run(`重写：${全文}`)',
      // 注释里带引号、字符串里带 //、
      "// 别写成 '/结论[：:]\\s*(通过)/'（会把 **通过** 判成不通过）",
      "const u = 'http://example.com/a/b'",
      'const 模板 = `第一段 ${日期} 第二段`',
      'const n = 1500_000 + 0.5e3 + 0x1f + 0b1010 + 2n',
    ]
    const 材料 = await (async () => {
      const { readdir, readFile } = await import('node:fs/promises')
      const { join } = await import('node:path')
      const dir = new URL('../../../../docs/material/orchestration/examples/', import.meta.url)
      const 名 = (await readdir(dir)).filter((n) => n.endsWith('.js')).sort()
      return Promise.all(名.map((n) => readFile(join(dir.pathname, n), 'utf8')))
    })()
    const 全语料 = [...片段, ...材料]

    let 比过 = 0
    for (const code of 全语料) {
      const 我们 = 拆区间(highlightJs(code))
      const 它 = 拆区间(core.default.highlight(code, { language: 'javascript', ignoreIllegals: true }).value)
      // 底线：两边还原的原文都必须逐字相同（谁多一个字，后面的区间就没法比）
      assert.equal(我们.text, code, '我们还原的原文必须逐字相同')
      assert.equal(它.text, code, 'hljs 还原的原文也必须逐字相同')

      // ① 正则：两个方向
      for (const t of 它.tok.filter((x) => x.cls === 'regexp')) {
        assert.ok(
          命中(我们.tok, t.start, t.end, 'regex'),
          `hljs 说是正则、我们没说：${JSON.stringify(code.slice(t.start, t.end))}\n代码：${code}`,
        )
      }
      for (const t of 我们.tok.filter((x) => x.cls === 'regex')) {
        assert.ok(
          t.start === t.end || 命中(它.tok, t.start, t.end, 'regexp'),
          `我们说是正则、hljs 没说：${JSON.stringify(code.slice(t.start, t.end))}\n代码：${code}`,
        )
      }
      // ②③④ 包含
      for (const cls of ['string', 'comment', 'number'] as const) {
        for (const t of 它.tok.filter((x) => x.cls === cls)) {
          assert.ok(
            命中(我们.tok, t.start, t.end, cls),
            `hljs 说是 ${cls}、我们漏了：${JSON.stringify(code.slice(t.start, t.end))}\n代码：${code}`,
          )
        }
      }
      比过 += 1
    }
    assert.ok(比过 >= 9, `语料至少 9 段（现在 ${比过}）`)
  })

  test('没闭合的字符串 / 注释不许把整段吞掉（宁可整段灰掉，也不要循环或丢字）', () => {
    assert.equal(plain(highlightJs("const a = 'abc")), "const a = 'abc")
    assert.equal(plain(highlightJs('/* 没闭合')), '/* 没闭合')
    assert.equal(plain(highlightJs('')), '')
  })
})
