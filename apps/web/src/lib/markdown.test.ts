import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { candidateFilePaths, escapeHtml, renderMarkdown, stripFrontmatter } from './markdown.ts'

/**
 * Markdown 渲染。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这组测试里最要紧的是**不产生可执行的 HTML**
 * ══════════════════════════════════════════════════════════════════
 *
 * 渲染出来的东西会被直接插进页面（`{@html …}`），而输入是 **agent 产出的
 * 一段文本** —— 也就是说，一个被诱导的 agent（或者它读到的某个文件里的内容）
 * 可以决定这段文本是什么。
 *
 * 而页面与 daemon **同源**：一段能执行的脚本就能直接调 `/api/*`（跑任务、
 * 读日志、装 skill）。所以"渲染 Markdown"在这里是一件安全相关的事，不是排版。
 */

describe('★★ 2026-12：目录链接（`[pstack-zh/](pstack-zh/)`）', () => {
  const opts = {
    filePaths: { exists: () => true, href: (p: string) => `#f:${p}`, missing: () => false },
  }

  test('★ 结尾带 `/` 的相对目录**要认成链接**（原来降级成纯文字，看着像坏链接）', () => {
    const html = renderMarkdown('见 [pstack-zh/](pstack-zh/)。', opts)
    // 是 <a>、带 data-file-path、并且**标了这是目录**
    if (!html.includes('<a class="file-link"')) throw new Error(`没渲染成链接：${html}`)
    if (!html.includes('data-file-path="pstack-zh"')) throw new Error(`路径不对：${html}`)
    if (!html.includes('data-file-dir="1"')) throw new Error(`没标成目录：${html}`)
    // 标签按作者写的保留结尾斜杠（人一眼看得出这是目录）
    if (!html.includes('>pstack-zh/</a>')) throw new Error(`标签被改了：${html}`)
  })

  test('★ 多段目录、带空格的目录也认', () => {
    // ⚠️ 目标里有空格时按 CommonMark 得用 `<>` 包（与 D485 同一条规则），不然它根本不是链接
    const html = renderMarkdown('[中文](pstack-zh/docs/zh/) 与 [带空格](<My Dir/sub/>)', opts)
    if (html.match(/data-file-dir="1"/g)?.length !== 2) throw new Error(`没认出两条目录：${html}`)
  })

  test('文件链接照旧（不标目录），外链照旧不动', () => {
    const file = renderMarkdown('[索引](pstack-zh/TRANSLATION-INDEX.md)', opts)
    if (file.includes('data-file-dir')) throw new Error(`文件链接不该标目录：${file}`)
    const ext = renderMarkdown('[外链](https://example.com/a/)', opts)
    if (ext.includes('data-file-dir')) throw new Error(`外链不该被当目录：${ext}`)
    if (!ext.includes('href="https://example.com/a/"')) throw new Error(`外链地址变了：${ext}`)
  })
})

describe('★★ 2026-12（D504）：没有结尾斜杠的目录链接', () => {
  const opts = {
    filePaths: { exists: () => true, href: (p: string) => `#f:${p}`, missing: () => false },
  }

  test('★ `[pstack-repo/pstack](pstack-repo/pstack)` 要认成目录（使用者报的原文）', () => {
    /*
     * 使用者原话：「发现 pstack-repo/pstack 点进去显示 {"error":"不是一个文件：pstack-repo/pstack"}」。
     * 根因：这个目标没有结尾斜杠、也没有扩展名 ⇒ D501 那条只认"结尾 `/`"的分支跳过它，
     * 最后掉进兜底渲染成**普通 `<a>`**，href 指向 `/file?path=…`，点开是浏览器里一页 JSON。
     */
    const html = renderMarkdown('见 [pstack-repo/pstack](pstack-repo/pstack)。', opts)
    if (!html.includes('data-file-dir="1"')) throw new Error(`没标成目录：${html}`)
    if (!html.includes('data-file-path="pstack-repo/pstack"')) throw new Error(`路径不对：${html}`)
    // 标签照作者写的保留（不要自作主张补斜杠）
    if (!html.includes('>pstack-repo/pstack</a>')) throw new Error(`标签被改了：${html}`)
  })

  test('★ 单段目录 `[docs](docs)` 也算目录', () => {
    const html = renderMarkdown('[docs](docs)', opts)
    if (!html.includes('data-file-dir="1"')) throw new Error(`单段目录没认出来：${html}`)
  })

  test('★ 带扩展名的目标**不是**目录（`Node.js` 这类不许被吞成目录链接）', () => {
    const html = renderMarkdown('[Node.js](Node.js)', opts)
    if (html.includes('data-file-dir')) throw new Error(`被误判成目录：${html}`)
    // 文件链接照旧标成文件
    const file = renderMarkdown('[索引](a/b.md)', opts)
    if (file.includes('data-file-dir')) throw new Error(`文件链接不该标目录：${file}`)
  })

  test('★ 绝对路径的目录也认（`/Users/x/proj`）', () => {
    const html = renderMarkdown('[proj](/Users/x/proj)', opts)
    if (!html.includes('data-file-dir="1"')) throw new Error(`绝对路径目录没认出来：${html}`)
  })
})

describe('★★ 2026-12（D508）：行内代码里的**命令**不是文件', () => {
  const opts = {
    filePaths: { exists: () => true, href: (p: string) => `#f:${p}`, missing: () => false },
  }

  test('★ `node scripts/x.mjs` 整段**不加链接**（使用者报的原文）', () => {
    /*
     * 使用者原话：「在 README.md 中，这 node scripts/generate-pstack-harness-trees.mjs
     * 会被当做文件，提示不能点」。整段当路径 ⇒ 查不到 ⇒ 被标成"缺失、不可点"。
     * ⚠️ 也不能"只取参数那一段"：命令里的路径相对**项目根/当前目录**，按文档目录解析
     *    一定查不到，链接还是灰的——猜不准就别猜。
     */
    const html = renderMarkdown('跑 `node scripts/generate-pstack-harness-trees.mjs` 即可。', opts)
    if (html.includes('data-file-path')) throw new Error(`命令被当成路径了：${html}`)
    if (!html.includes('node scripts/generate-pstack-harness-trees.mjs')) {
      throw new Error(`代码文字被改了：${html}`)
    }
  })

  test('★ 没有路径参数的命令整段不是链接（`pnpm run build`）', () => {
    const html = renderMarkdown('然后 `pnpm run build`。', opts)
    if (html.includes('data-file-path')) throw new Error(`命令被当成路径了：${html}`)
    const cd = renderMarkdown('`cd pstack-repo`', opts)
    if (cd.includes('data-file-path')) throw new Error(`cd 到目录不该变成链接：${cd}`)
  })

  test('★ 真·带空格的路径不受影响（D485 那条边界没松）', () => {
    const ppt = renderMarkdown('`E:/u/CR Robot - Auto_Verfiy.pptx`', opts)
    if (!ppt.includes('data-file-path="E:/u/CR Robot - Auto_Verfiy.pptx"')) {
      throw new Error(`带空格的绝对路径被拆了：${ppt}`)
    }
    // 首段不像命令（大写开头）⇒ 整段仍是路径
    const doc = renderMarkdown('`My Doc.md`', opts)
    if (!doc.includes('data-file-path="My Doc.md"')) throw new Error(`带空格的文件名被拆了：${doc}`)
  })
})

describe('★★ 2026-12（D505）：链接目标可以以 `../` 上溯', () => {
  const opts = {
    filePaths: { exists: () => true, href: (p: string) => `#f:${p}`, missing: () => false },
  }

  test('★ `[bug fix](../pstack-repo/pstack/x.md)` 要认成可点的文件链接', () => {
    // README 里就有这种写法（译文档指回原文）。D484 那条"`..` 一律不认"是给
    // **正文裸文字**定的，链接目标有定界符、上溯是作者的明确意图。
    const html = renderMarkdown('[bug fix](../pstack-repo/pstack/skills/a.md)', opts)
    if (!html.includes('data-file-path="../pstack-repo/pstack/skills/a.md"')) {
      throw new Error(`没认成链接（或路径被改了）：${html}`)
    }
    if (html.includes('data-file-dir')) throw new Error(`文件链接不该标目录：${html}`)
  })

  test('★ 上溯的目录链接也认', () => {
    const html = renderMarkdown('[上一级](../../)', opts)
    if (!html.includes('data-file-dir="1"')) throw new Error(`没标成目录：${html}`)
  })

  test('中间夹着 `..` 的路径也交给 daemon 解析', () => {
    const html = renderMarkdown('[x](a/../../x.md)', opts)
    if (!html.includes('data-file-path')) throw new Error(`应当识别为路径链接：${html}`)
  })
})

describe('★ 不产生可执行的 HTML', () => {
  test('★ 原始 HTML 一律被转义，不当标签', () => {
    const html = renderMarkdown('<script>alert(1)</script>')
    assert.equal(html.includes('<script>'), false, '★ 绝不能出现真的 script 标签')
    assert.match(html, /&lt;script&gt;/, '应当原样显示成文字')
  })

  test('★ 单个标签、自闭合标签、事件属性也一样', () => {
    for (const evil of [
      '<img src=x onerror=alert(1)>',
      '<svg/onload=alert(1)>',
      '<iframe src="javascript:alert(1)"></iframe>',
      '<a href="javascript:alert(1)">x</a>',
    ]) {
      const html = renderMarkdown(evil)
      assert.equal(/<(script|img|svg|iframe|a)\b/i.test(html), false, `不该产生标签：${evil}`)
      // ⚠️ 这条断言第一版写成了"输出里含 onerror=" —— 而这几个输入里只有第一个
      //    有 onerror（第二个是 onload），于是用例在为错误的理由失败。
      //    要紧的是"整段被当成文字"：转义后的原文应当原样出现在输出里。
      assert.ok(
        html.includes(escapeHtml(evil)),
        `应当原样显示成文字：${evil} → ${html}`,
      )
    }
  })

  test('★ `javascript:` 链接被丢掉，只留文字', () => {
    const html = renderMarkdown('[点我](javascript:alert(1))')
    assert.equal(html.includes('javascript:'), false)
    assert.match(html, /点我/)
  })

  test('★ 即使 resolveAsset 什么都不检查，`javascript:` 也不能进 href', () => {
    // ⚠️ 上一条用例其实钉不住"协议检查"那道关：没有 resolveAsset 时，
    //    另一个分支（"取不到地址就只留文字"）恰好也把它挡住了。
    //    变异验证发现了这一点 —— 把协议检查删掉，那条用例照样通过。
    //
    //    所以这里给一个**最坏的** resolveAsset：原样返回。此时唯一能挡住
    //    `javascript:` 的就只剩协议检查本身。
    const echo = (s: string): string => s
    for (const evil of ['javascript:alert(1)', 'JavaScript:alert(1)', ' data:text/html,<x>']) {
      const html = renderMarkdown(`[点我](${evil.trim()})`, { resolveAsset: echo })
      assert.equal(
        /href="\s*(javascript|data):/i.test(html),
        false,
        `★ 协议检查必须兜住：${evil} → ${html}`,
      )
    }
  })

  test('`data:` 链接同样被拒（可以承载脚本）', () => {
    const html = renderMarkdown('[x](data:text/html;base64,PHNjcmlwdD4=)')
    assert.equal(html.includes('data:text/html'), false)
  })

  test('正常的 http(s) 与 mailto 链接保留', () => {
    assert.match(renderMarkdown('[a](https://example.com/x)'), /href="https:\/\/example.com\/x"/)
    assert.match(renderMarkdown('[a](mailto:x@example.com)'), /href="mailto:x@example\.com"/)
  })

  test('★ 代码块里的内容也被转义', () => {
    const html = renderMarkdown('```\n<script>alert(1)</script>\n```')
    assert.equal(html.includes('<script>'), false)
    assert.match(html, /&lt;script&gt;/)
  })

  test('★ 行内代码里的内容也被转义', () => {
    const html = renderMarkdown('试试 `<img onerror=x>`')
    assert.equal(html.includes('<img'), false)
    assert.match(html, /&lt;img onerror=x&gt;/)
  })

  test('★ 输出里带 `</p>` 之类闭合标签也不能提前闭合我们的容器', () => {
    // 输入里的 `</p>` 会先被转义，所以不可能真的闭合
    const html = renderMarkdown('</p><script>x</script>')
    assert.equal(html.includes('</p><script>'), false)
  })
})

describe('图片：工作目录里的相对路径要能显示出来', () => {
  test('相对路径交给 resolveAsset 映射', () => {
    const html = renderMarkdown('![流程图](bubble_sort_flowchart.png)', {
      resolveAsset: (src) => `/api/runs/R1/file?path=${encodeURIComponent(src)}`,
    })
    assert.match(html, /<img src="\/api\/runs\/R1\/file\?path=bubble_sort_flowchart\.png"/)
    assert.match(html, /alt="流程图"/)
  })

  test('★ resolveAsset 返回 null 时不渲染成图片（避免给一个取不到的地址）', () => {
    const html = renderMarkdown('![x](secret.png)', { resolveAsset: () => null })
    assert.equal(html.includes('<img'), false)
    assert.match(html, /secret\.png/, '原样显示，让人知道这里本来有张图')
  })

  test('没有 resolveAsset 时不把任意地址塞进 src', () => {
    const html = renderMarkdown('![x](https://evil.example.com/a.png)')
    assert.equal(html.includes('<img'), false)
  })

  test('★ alt 文本里的引号会被转义（不能逃出属性）', () => {
    const html = renderMarkdown('![a" onerror="alert(1)](x.png)', {
      resolveAsset: () => '/x.png',
    })
    // ⚠️ 断言"输出里不含 onerror=" 是错的：它以**文字**形式出现在 alt 的值里，
    //    无害。要紧的是那个引号被转义了，所以 `" onerror="` 这种
    //    "闭合属性再开一个"的形态不可能出现。
    assert.equal(html.includes('" onerror="'), false, '★ 引号必须被转义，逃不出属性')
    assert.match(html, /&quot; onerror=&quot;/)
  })
})

describe('渲染常见语法', () => {
  const opts = { resolveAsset: (s: string) => `/f/${s}` }

  test('标题', () => {
    assert.match(renderMarkdown('## 报告', opts), /<h2>报告<\/h2>/)
    assert.match(renderMarkdown('#### 深层', opts), /<h4>深层<\/h4>/)
  })

  test('粗体 / 斜体 / 删除线', () => {
    assert.match(renderMarkdown('**粗**', opts), /<strong>粗<\/strong>/)
    assert.match(renderMarkdown('*斜*', opts), /<em>斜<\/em>/)
    assert.match(renderMarkdown('~~删~~', opts), /<del>删<\/del>/)
  })

  test('列表（有序 / 无序各配一对标签）', () => {
    const ul = renderMarkdown('- a\n- b', opts)
    assert.match(ul, /<ul>\n<li>a<\/li>\n<li>b<\/li>\n<\/ul>/)
    const ol = renderMarkdown('1. a\n2. b', opts)
    assert.match(ol, /<ol>\n<li>a<\/li>\n<li>b<\/li>\n<\/ol>/)
  })

  test('★ 有序项带续写段落时仍是一个列表，不会每项都从 1 重数', () => {
    const html = renderMarkdown([
      '1. **通知应该直达事项**',
      '   用户读完仍要自己去找。',
      '',
      '   应当直接打开对应任务。',
      '',
      '2. **运行中也能继续写**',
      '   不必等回答结束再输入。',
      '',
      '   可以先写好下一句。',
    ].join('\n'), opts)

    assert.equal((html.match(/<ol>/g) ?? []).length, 1)
    assert.equal((html.match(/<\/ol>/g) ?? []).length, 1)
    assert.equal((html.match(/<li>/g) ?? []).length, 2)
    assert.match(html, /<strong>通知应该直达事项<\/strong>/)
    assert.match(html, /<p>应当直接打开对应任务。<\/p>/)
    assert.match(html, /<strong>运行中也能继续写<\/strong>/)
  })

  test('★ 空行分隔的同型编号项仍连续编号，所有源编号都写 1 也可以', () => {
    const html = renderMarkdown('1. a\n\n1. b\n\n1. c', opts)
    assert.equal((html.match(/<ol>/g) ?? []).length, 1)
    assert.equal((html.match(/<li>/g) ?? []).length, 3)
    assert.equal(html.includes('start='), false)
  })

  test('有序列表保留作者指定的起始编号', () => {
    const html = renderMarkdown('6. 第六项\n7. 第七项', opts)
    assert.match(html, /^<ol start="6">/)
    assert.equal((html.match(/<li>/g) ?? []).length, 2)
  })

  test('★ 连续两段之间列表标签要闭合（不能漏 </ul>）', () => {
    const html = renderMarkdown('- a\n\n普通段落', opts)
    assert.equal((html.match(/<ul>/g) ?? []).length, 1)
    assert.equal((html.match(/<\/ul>/g) ?? []).length, 1)
  })

  test('围栏代码块带语言标记', () => {
    const html = renderMarkdown('```js\nconst a = 1\n```', opts)
    assert.match(html, /<pre><code class="lang-js">const a = 1<\/code><\/pre>/)
  })

  test('引用与水平线', () => {
    assert.match(renderMarkdown('> 引用内容', opts), /<blockquote>引用内容<\/blockquote>/)
    assert.match(renderMarkdown('---', opts), /<hr>/)
  })

  test('表格', () => {
    const html = renderMarkdown('| 文件 | 用途 |\n|---|---|\n| a.mmd | 源文件 |', opts)
    assert.match(html, /<th>文件<\/th>/)
    assert.match(html, /<td>a\.mmd<\/td>/)
  })

  test('★ 表格不会被当成普通段落（分隔行识别）', () => {
    const html = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |', opts)
    assert.equal(html.includes('<table>'), true)
    assert.equal(html.includes('<p>'), false)
  })

  test('普通段落合成一段（软换行）', () => {
    assert.match(renderMarkdown('第一行\n第二行', opts), /<p>第一行\n第二行<\/p>/)
  })

  test('空输入返回空串，不抛', () => {
    assert.equal(renderMarkdown(''), '')
  })

  test('★ 真实产物：冒泡排序那份报告能渲染出表格与图片', () => {
    // 用使用者那次真实产出的一段（原样）
    const source = [
      '已完成。冒泡排序算法的流程图如下（已渲染并人工核对）：',
      '',
      '![冒泡排序算法流程图](bubble_sort_flowchart.png)',
      '',
      '## 报告',
      '',
      '| 文件 | 用途 |',
      '|---|---|',
      '| `bubble_sort_flowchart.mmd` | Mermaid 源文件 |',
      '| `bubble_sort_flowchart.svg` | 矢量图 |',
    ].join('\n')
    const html = renderMarkdown(source, opts)
    assert.match(html, /<img src="\/f\/bubble_sort_flowchart\.png"/)
    assert.match(html, /<h2>报告<\/h2>/)
    assert.match(html, /<code>bubble_sort_flowchart\.mmd<\/code>/)
  })
})

describe('escapeHtml', () => {
  test('五个字符都转', () => {
    assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;')
  })
})

/**
 * ★ 代码块里的换行必须**原样留在输出里**。
 *
 * 起因是一次真实的误判：使用者报「聊天里那段代码的换行没有了」，看上去像模型
 * 没写换行。实测下来渲染器是对的（文字里 10 个换行都在），问题是 CSS 给行内
 * 代码写的 `white-space: nowrap` 被继承进了 `pre>code`，把十行压成一行。
 *
 * 所以这一条钉住"渲染器这一侧的产出"：只要它把换行丢掉，任何样式都救不回来。
 */
/**
 * Markdown 里 HTML 的三档（2026-11 使用者定案："或许可以用一个开关，默认是关
 * （不支持HTML），可以被打开" → 不支持 / 白名单 / 原始）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么白名单档也要测试"页面里不出现真 HTML"
 * ══════════════════════════════════════════════════════════════════
 *
 * 白名单档的承诺是"安全标签翻译成等价渲染、危险标签仍全部转义"——它不是"放
 * 行 HTML"。所以测试钉住两件事：`<br>`/`<b>` 真的生效（否则使用者开了等于没开），
 * 而 `<script>`/事件属性**仍然**以文字出现（否则安全底线被悄悄打开）。
 *
 * `raw` 档是使用者**明示的信任档**（设置页带警告），测试钉住它确实放行——
 * 不然"开了却还是转义"也是另一种骗人。
 */
describe('★ Markdown 里 HTML 的三档', () => {
  test('★ 默认档 = 白名单（2026-11 使用者定）：`<br>` 默认就生效', () => {
    const html = renderMarkdown('第一行<br>第二行')
    assert.match(html, /<p>第一行<br>第二行<\/p>/, `默认档 <br> 要真的换行：${html}`)
  })

  test('★ 显式 off：`<br>` 仍显示成文字（安全底线不动）', () => {
    const html = renderMarkdown('第一行<br>第二行', { html: 'off' })
    assert.equal(html.includes('<br>'), false, 'off 档页面里不该出现 <br>')
    assert.match(html, /&lt;br&gt;/)
  })

  test('★ 白名单：`<br>` 变成渲染器自己的换行标签', () => {
    const html = renderMarkdown('第一行<br>第二行', { html: 'allowlist' })
    assert.match(html, /<p>第一行<br>第二行<\/p>/, `白名单档 <br> 要真的换行：${html}`)
  })

  test('★ 白名单：`<b>/<i>/<s>/<code>/<kbd>/&nbsp;` 翻译成等价渲染', () => {
    const html = renderMarkdown(
      '<b>粗</b> <i>斜</i> <s>删</s> <code>码</code> <kbd>键</kbd> a&nbsp;b',
      { html: 'allowlist' },
    )
    assert.match(html, /<strong>粗<\/strong>/)
    assert.match(html, /<em>斜<\/em>/)
    assert.match(html, /<del>删<\/del>/)
    assert.match(html, /<code>码<\/code>/)
    assert.match(html, /<code>键<\/code>/)
    assert.match(html, /a\u00A0b/, '&nbsp; 要变成不换行空格')
  })

  test('★ 白名单：危险形态仍然全部转义（页面里不出现来自输入的真 HTML）', () => {
    for (const evil of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<a href="javascript:x">点</a>',
      '<div onclick="x()">d</div>',
    ]) {
      const html = renderMarkdown(evil, { html: 'allowlist' })
      assert.equal(html.includes('<script>'), false, `白名单档不许出现真 <script>：${evil}`)
      assert.equal(/<img|<a |<div/.test(html), false, `白名单档不许出现真标签：${evil}`)
    }
  })

  test('★ 白名单：`<br>` 在代码块里保持原样（不被翻译）', () => {
    const html = renderMarkdown('```\n<br> 是字面量\n```', { html: 'allowlist' })
    assert.match(html, /<code[^>]*>&lt;br&gt; 是字面量<\/code>/)
  })

  test('★ 原始（raw）：完全放行（使用者明示的信任档）', () => {
    const html = renderMarkdown('<b>真粗体</b> 与 <br> 换行', { html: 'raw' })
    assert.match(html, /<b>真粗体<\/b>/, 'raw 档输入里的 <b> 原样进页面')
    assert.match(html, /<br>/, 'raw 档输入里的 <br> 原样进页面')
  })

  test('★ 原始（raw）：`<script>` 也放行——测试钉住"它确实放行"', () => {
    const html = renderMarkdown('<script>alert(1)</script>', { html: 'raw' })
    assert.equal(html.includes('<script>alert(1)</script>'), true, 'raw 档确实放行（信任档，设置页有警告）')
  })
})

/**
 * frontmatter 剥离（2026-11 使用者："SKILL.md 的头显示也显示不好，被做成一行了"——
 * 预览工作目录里的 SKILL.md / 岗位卡时，头块不能当普通 markdown 渲染）。
 */
describe('★ stripFrontmatter：预览前剥掉 YAML 头块', () => {
  test('★ 标准头块剥掉，正文原样（换行开头也去掉）', () => {
    const src = '---\nname: 会议纪要格式\ndescription: 三段\n---\n## When to Use\n开会。'
    assert.equal(stripFrontmatter(src), '## When to Use\n开会。')
  })

  test('★ 头块后直接是正文（没有额外空行）', () => {
    const src = '---\nname: x\n---\n第一行。'
    assert.equal(stripFrontmatter(src), '第一行。')
  })

  test('★ 没有头块 = 原样返回（普通 markdown 不误伤）', () => {
    const src = '# 标题\n---\n正文里的横线。'
    assert.equal(stripFrontmatter(src), src)
  })

  test('★ 只有 `---` 没有结束行 = 原样返回', () => {
    const src = '---\nname: x'
    assert.equal(stripFrontmatter(src), src)
  })

  test('★ 渲染结果里不出现 frontmatter 的键值行', () => {
    const html = renderMarkdown(stripFrontmatter('---\nname: x\ndescription: y\n---\n## When to Use\na'))
    assert.equal(html.includes('name: x'), false)
    assert.match(html, /<h2>When to Use<\/h2>/)
  })
})

describe('★ 代码块：换行', () => {
  test('围栏代码块里的换行原样保留（不是合成一段）', () => {
    const out = renderMarkdown('```python\ndef f(a):\n    return a\n```\n')
    const body = /<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/.exec(out)?.[1] ?? ''
    assert.equal(body, 'def f(a):\n    return a', `代码块里的换行被动了：${JSON.stringify(body)}`)
  })

  test('缩进也是内容的一部分（不能被折叠）', () => {
    const out = renderMarkdown('```\n    indented\n\tTAB\n```\n')
    const body = /<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/.exec(out)?.[1] ?? ''
    assert.equal(body, '    indented\n\tTAB')
  })
})

describe('★★ D463：正文里的文件路径可点', () => {
  const opts = (seen: string[]): Parameters<typeof renderMarkdown>[1] => ({
    html: 'off',
    filePaths: {
      href: (rel) => {
        seen.push(rel)
        return `/api/runs/x/file?path=${encodeURIComponent(rel)}`
      },
    },
  })

  test('行内代码里的相对路径 ⇒ 可点（外面仍是 <code>，看着还是路径）', () => {
    const seen: string[] = []
    const out = renderMarkdown('看 `vault/raw/clips/a.md` 这份', opts(seen))
    assert.match(out, /<a class="file-link" [^>]*data-file-path="vault\/raw\/clips\/a\.md"[^>]*><code>vault\/raw\/clips\/a\.md<\/code><\/a>/)
    assert.deepEqual(seen, ['vault/raw/clips/a.md'])
  })

  test('普通文字里的相对路径也可点（agent 不写反引号时仍然能点）', () => {
    const seen: string[] = []
    const out = renderMarkdown('来源：raw/clips/a.md', opts(seen))
    assert.match(out, /data-file-path="raw\/clips\/a\.md"/)
    assert.deepEqual(seen, ['raw/clips/a.md'])
  })

  test('不给 filePaths 时**一个字都不变**（别的页面不受影响）', () => {
    const out = renderMarkdown('看 `vault/raw/clips/a.md` 这份', { html: 'off' })
    assert.doesNotMatch(out, /file-link/)
    assert.match(out, /<code>vault\/raw\/clips\/a\.md<\/code>/)
  })

  test('★ 代码块与 URL 不认；路径里的 `..` 交给 daemon 解析', () => {
    const seen: string[] = []
    // 代码块里的路径是**示例**，改成链接会把代码改坏——不认
    const fenced = renderMarkdown('```\nvault/raw/a.md\n```', opts(seen))
    assert.doesNotMatch(fenced, /file-link/)
    // 相对路径里的 `..` 是合法本机路径；是否存在、能否读取由 daemon 判定。
    const up = renderMarkdown('看 ../etc/passwd.md', opts(seen))
    assert.match(up, /file-link/)
    // URL 里的路径是 URL 的一部分，不是工作目录里的文件
    const url = renderMarkdown('见 https://github.com/a/b/c.md', opts(seen))
    assert.doesNotMatch(url, /file-link/)
    assert.deepEqual(seen, ['../etc/passwd.md'], '只有路径会调用 href')
  })
})

describe('★★ D465：路径带行号后缀时只打开文件本身', () => {
  const opts = (seen: string[]): Parameters<typeof renderMarkdown>[1] => ({
    html: 'off',
    filePaths: {
      href: (rel) => {
        seen.push(rel)
        return `#f=${rel}`
      },
    },
  })

  test('行内代码 `…/SKILL.md:1` ⇒ 打开的是 `…/SKILL.md`（显示仍带 `:1`）', () => {
    /**
     * 使用者："`skills-draft/llm-explainer-video/SKILL.md:1` 这个路径打不开"。
     * 行内代码是整段当路径用的，所以 `:1` 一起进了请求 ⇒ 后端答"文件不存在：
     * …SKILL.md:1"（实测：带 `:1` 400，不带 200）。
     */
    const seen: string[] = []
    const out = renderMarkdown('主技能：`skills-draft/llm-explainer-video/SKILL.md:1`', opts(seen))
    assert.deepEqual(seen, ['skills-draft/llm-explainer-video/SKILL.md'], '地址里不许带行号')
    assert.match(out, /data-file-path="skills-draft\/llm-explainer-video\/SKILL\.md"/)
    assert.match(out, /<code>skills-draft\/llm-explainer-video\/SKILL\.md:1<\/code>/, '显示仍带行号')
  })

  test('`path:12:5` 与 `path#L12-L20` 同样只取文件本身', () => {
    const seen: string[] = []
    renderMarkdown('`a/b.md:12:5` 与 `a/b.md#L12-L20`', opts(seen))
    assert.deepEqual(seen, ['a/b.md', 'a/b.md'])
  })

  test('普通文字里的 `path:1` 不跳源码行，`path:2` 仍跳转', () => {
    const seen: string[] = []
    const out = renderMarkdown(
      '主技能：skills-draft/x/SKILL.md:1；另一处：skills-draft/x/SKILL.md:2',
      opts(seen),
    )
    assert.deepEqual(seen, ['skills-draft/x/SKILL.md', 'skills-draft/x/SKILL.md'])
    const links = [...out.matchAll(/<a[^>]*data-file-path="skills-draft\/x\/SKILL\.md"[^>]*>/g)].map(
      (match) => match[0],
    )
    assert.equal(links.length, 2)
    assert.doesNotMatch(links[0]!, /data-file-line=/)
    assert.match(links[1]!, /data-file-line="2"/)
  })

  test('`path:1` 只去后缀，不再标记为第一行', () => {
    const out = renderMarkdown('`skills-draft/x/SKILL.md:1`', {
      html: 'off',
      filePaths: { href: (rel) => `#${rel}` },
    })
    assert.match(out, /data-file-path="skills-draft\/x\/SKILL\.md"/)
    assert.doesNotMatch(out, /data-file-line=/)
  })
})

describe('★★ D466 / D509：确认不存在的路径不可点', () => {
  test('★ 自动识别的路径确认不存在 ⇒ **原样纯文本**（不链接、不淡化、不提示）', () => {
    /*
     * ★★ D509（使用者："`~/.claude/rules/pstack-models.md` 会提示『工作目录里没有这个文件』，
     *   如果 MD 本身没有提供链接，就不需要这样提示，按正常显示就好了"）。
     * 自动识别是我们**猜**的（长得像路径而已）：`~` 是主目录、命令参数指项目根——
     * 猜错了不该拿平台的口径去批注别人写的文档。
     */
    const out = renderMarkdown('看 `vault/raw/a.md` 这份', {
      html: 'off',
      filePaths: { href: (r) => `#${r}`, missing: (r) => r === 'vault/raw/a.md' },
    })
    assert.doesNotMatch(out, /data-file-path/, '不该有可点的标记')
    assert.doesNotMatch(out, /is-missing/, '也不该淡化——我们只是猜它像路径')
    assert.doesNotMatch(out, /工作目录里没有这个文件/, '更不该替作者下这个断言')
    assert.match(out, /<code>vault\/raw\/a\.md<\/code>/, '原样显示（还是行内代码）')
  })

  test('★ 作者写的链接确认不存在 ⇒ 仍然淡化 + 提示（作者明说这里有个文件）', () => {
    const out = renderMarkdown('看 [这份](vault/raw/a.md)', {
      html: 'off',
      filePaths: { href: (r) => `#${r}`, missing: (r) => r === 'vault/raw/a.md' },
    })
    assert.doesNotMatch(out, /data-file-path/)
    assert.match(out, /class="file-link is-missing"/)
    assert.match(out, /title="工作目录里没有这个文件"/)
  })

  test('没查过（missing 没给 / 返回 false）⇒ 照旧可点', () => {
    const noCheck = renderMarkdown('看 `vault/raw/a.md`', {
      html: 'off',
      filePaths: { href: (r) => `#${r}` },
    })
    assert.match(noCheck, /data-file-path="vault\/raw\/a\.md"/)
    const checked = renderMarkdown('看 `vault/raw/a.md`', {
      html: 'off',
      filePaths: { href: (r) => `#${r}`, missing: () => false },
    })
    assert.match(checked, /data-file-path="vault\/raw\/a\.md"/)
  })
})

describe('★★ D466：候选路径收集（页面据此批量问一次存在性）', () => {
  test('收行内代码与普通文字里的路径，去掉行号后缀、去重、按出现顺序', () => {
    const text = '`a/b/SKILL.md:1` 与 a/b/SKILL.md 以及 raw/clips/x.md'
    assert.deepEqual(candidateFilePaths(text), ['a/b/SKILL.md', 'raw/clips/x.md'])
  })

  test('代码块与 URL 不算候选；相对路径里的 `..` 交给 daemon 判存在性', () => {
    const text = '```\nvault/raw/b.md\n```\n见 https://github.com/a/b/c.md\n还有 ../x.md'
    assert.deepEqual(candidateFilePaths(text), ['../x.md'])
    // 没闭合的代码块：到末尾都算代码（渲染侧也一样）
    assert.deepEqual(candidateFilePaths('```\nvault/raw/c.md'), [])
  })
})

describe('★★ D467：行号随链接一起交给页面（FileViewer 靠它跳行）', () => {
  const opts = { html: 'off' as const, filePaths: { href: (r: string) => `#${r}` } }

  test('`…/SKILL.md:129` ⇒ data-file-line="129"，路径本身不带行号', () => {
    const out = renderMarkdown('`skills-draft/x/SKILL.md:129`', opts)
    assert.match(out, /data-file-path="skills-draft\/x\/SKILL\.md"/)
    assert.match(out, /data-file-line="129"/)
    assert.match(out, /<code>skills-draft\/x\/SKILL\.md:129<\/code>/, '显示原文')
  })

  test('`#L12-L20` 取起始行；没有行号就**不写**这个属性（而不是写 0）', () => {
    assert.match(renderMarkdown('`a/b.md#L12-L20`', opts), /data-file-line="12"/)
    assert.doesNotMatch(renderMarkdown('`a/b.md`', opts), /data-file-line/)
  })

  test('行内代码里的 HTML 锚点保留为渲染页片段', () => {
    const out = renderMarkdown('`link-test.html#section`', opts)
    assert.match(out, /data-file-path="link-test\.html"/)
    assert.match(out, /data-file-fragment="#section"/)
    assert.doesNotMatch(out, /data-file-line=/)
  })

  test('普通文字里的 `path:7` 也带行号（链接只包路径，`:7` 留在外面）', () => {
    const out = renderMarkdown('见 raw/a.md:7', opts)
    assert.match(out, /data-file-line="7"/)
    assert.match(out, /<\/a>:7/)
  })
})

describe('★★ D468：工作目录第一层的文件（路径没有目录部分）也要可点', () => {
  const opts = { html: 'off' as const, filePaths: { href: (r: string) => `#${r}` } }

  test('行内代码里的裸文件名可点（`SKILL.md` / `AGENTS.md`）', () => {
    /**
     * 使用者："在目录第一层的文件没有办法做到跳转到 FileViewer"。
     * 根因：路径规则要求"至少一个 `/`"，而 `SKILL.md`、`AGENTS.md`、`index.md` 正是
     * 工作目录根上的文件——它们从来没被识别成路径。
     */
    for (const name of ['SKILL.md', 'AGENTS.md', 'index.md']) {
      const out = renderMarkdown(`看 \`${name}\``, opts)
      assert.match(out, new RegExp(`data-file-path="${name}"`), `${name} 应当可点`)
    }
  })

  test('裸文件名带行号：`SKILL.md:129` ⇒ 路径 `SKILL.md` + 行号 129', () => {
    const out = renderMarkdown('`SKILL.md:129`', opts)
    assert.match(out, /data-file-path="SKILL\.md"/)
    assert.match(out, /data-file-line="129"/)
  })

  test('★ 正文里只认文档类扩展名：`index.md` 可点，`Node.js` 不点（防误伤）', () => {
    assert.match(renderMarkdown('看 index.md 这个文件', opts), /data-file-path="index\.md"/)
    assert.doesNotMatch(renderMarkdown('用 Node.js 写的', opts), /file-link/)
  })

  test('候选收集也包含裸文件名（否则它们的"存不存在"永远不查）', () => {
    assert.deepEqual(candidateFilePaths('看 `SKILL.md:129` 与 index.md'), ['SKILL.md', 'index.md'])
  })
})

describe('★★ D469：markdown 链接里的相对路径并入同一套（应用内打开 + 跳行 + 存在性）', () => {
  const hrefOf = (h: string): string => (/^https?:/i.test(h) ? h : `/api/runs/R/file?path=${encodeURIComponent(h)}`)
  const opts = (missing: (rel: string) => boolean = () => false): Parameters<typeof renderMarkdown>[1] => ({
    html: 'off',
    resolveAsset: hrefOf,
    filePaths: { href: hrefOf, missing },
  })

  test('[说明](vault/AGENTS.md) ⇒ 带 data-file-path（页面接管点击），href 仍是能打开的地址', () => {
    const out = renderMarkdown('[说明](vault/AGENTS.md)', opts())
    assert.match(out, /data-file-path="vault\/AGENTS\.md"/)
    assert.match(out, /href="\/api\/runs\/R\/file\?path=vault%2FAGENTS\.md"/, 'href 保留（中键/复制链接仍可用）')
    assert.ok(!out.includes('AGENTS.md%3A'), '地址里不该带行号')
  })

  test('[说明](vault/AGENTS.md:12) ⇒ 地址去掉行号、行号进 data-file-line', () => {
    const out = renderMarkdown('[说明](vault/AGENTS.md:12)', opts())
    assert.match(out, /data-file-line="12"/)
    assert.match(out, /path=vault%2FAGENTS\.md"/)
  })

  test('HTML 的 #L 是渲染页锚点，不是源码行号', () => {
    const out = renderMarkdown('[第 10 行](link-test.html#L10)', opts())
    assert.match(out, /data-file-path="link-test\.html"/)
    assert.match(out, /data-file-fragment="#L10"/)
    assert.doesNotMatch(out, /data-file-line=/)
    assert.doesNotMatch(out, /link-test\.html%23L10/)
  })

  test('HTML 的普通锚点也随链接交给渲染页', () => {
    const out = renderMarkdown('[结果](reports/index.html#result)', opts())
    assert.match(out, /data-file-path="reports\/index\.html"/)
    assert.match(out, /data-file-fragment="#result"/)
  })

  test('[说明](SKILL.md:5) 也要认——**不能被当成协议**（`字母+点+冒号` 那条老判据会误杀）', () => {
    /**
     * 这条是这次挖出来的真 bug：`safeHref` 原来用 `^[a-z][a-z0-9+.-]*:` 判协议，
     * 大小写不敏感时 `SKILL.md:5` 也满足——于是整条链接被当成"不认识的协议"丢掉。
     */
    const out = renderMarkdown('[说明](SKILL.md:5)', opts())
    assert.match(out, /data-file-path="SKILL\.md"/)
    assert.match(out, /data-file-line="5"/)
  })

  test('不存在的目标 ⇒ 与自动识别一样淡化、不可点', () => {
    const out = renderMarkdown('[说明](nope.md)', opts((rel) => rel === 'nope.md'))
    assert.match(out, /class="file-link is-missing"/)
    assert.doesNotMatch(out, /data-file-path/)
  })

  test('`#anchor` 恢复成本页跳转（不再被映射成 /file?path=#…），外链照旧', () => {
    const anchor = renderMarkdown('[跳转](#section)', opts())
    assert.match(anchor, /<a href="#section">/)
    assert.doesNotMatch(anchor, /file\?path=/)
    const ext = renderMarkdown('[本站](https://example.com)', opts())
    assert.match(ext, /<a href="https:\/\/example\.com" target="_blank"/)
  })

  test('`javascript:` 仍然被拦住（白名单 + 黑名单两道）', () => {
    const out = renderMarkdown('[坏](javascript:alert(1))', opts())
    assert.doesNotMatch(out, /javascript:/i)
  })
})

describe('★★ D470：扩展名不再靠手写白名单（`.srt` / `.mp4` / `.xlsx` …）', () => {
  const opts = { html: 'off' as const, filePaths: { href: (r: string) => `#${r}` } }

  test('带目录的路径：扩展名任意（使用者报的 `…/out/captions.srt`）', () => {
    /**
     * 使用者："为什么 `videos/skill-explainer/out/captions.srt` 没有被识别出来"。
     * 根因：扩展名是一张**手写白名单**，`.srt`（还有 `.mp4` / `.xlsx` / `.woff2` …）不在里面，
     * 于是整条路径根本不算路径。白名单永远追不上真实文件类型 ⇒ 改成"带目录的路径扩展名任意"。
     */
    for (const p of [
      'videos/skill-explainer/out/captions.srt',
      'out/video.mp4',
      'dir/report.xlsx',
      'assets/font.woff2',
    ]) {
      const out = renderMarkdown('看 `' + p + '`', opts)
      assert.match(out, new RegExp(`data-file-path="${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), `${p} 应当可点`)
    }
  })

  test('裸文件名仍按列表认（防 `Node.js` / `v1.2` 这类误伤），但补上了字幕与媒体类型', () => {
    // 正文里：文档类裸名可点，代码类裸名不点
    assert.match(renderMarkdown('看 captions.srt', opts), /data-file-path="captions\.srt"/)
    assert.doesNotMatch(renderMarkdown('用 Node.js', opts), /file-link/)
    // 行内代码里：`captions.srt` 这种媒体/字幕类型也认
    assert.match(renderMarkdown('`out.mp4`', opts), /data-file-path="out\.mp4"/)
  })

  test('候选收集与渲染同一口径（否则 `.srt` 的"存不存在"永远不查）', () => {
    assert.deepEqual(candidateFilePaths('`videos/x/out/captions.srt`'), ['videos/x/out/captions.srt'])
  })
})

describe('★★ D478：围栏代码之后的行内代码路径也要进候选（否则存在性永远不查）', () => {
  test('围栏后面的表格行内路径不被吞掉（使用者报的 `aggregate_benchmark.py`）', () => {
    /**
     * 为什么原来会漏：围栏的 ``` 与行内代码的 ` 是同一个字符，整段跑行内代码正则时
     * 一次匹配能从围栏吞到后面，**围栏之后**的行内代码整段被跳过；而渲染是逐段跑的，
     * 于是"正文里有链接、但存在性从没查过"——它就一直可点、点了才 404。
     */
    const text = [
      '```mermaid',
      'flowchart TD',
      '  A[1] --> B[2]',
      '```',
      '',
      '| 5 打分汇总 | 结果 | `aggregate_benchmark.py` 统计 |',
    ].join('\n')
    assert.deepEqual(candidateFilePaths(text), ['aggregate_benchmark.py'])
  })

  test('围栏内的路径仍然不算候选（与渲染侧一致）', () => {
    const text = '```bash\npython -m scripts.aggregate_benchmark\n```'
    assert.deepEqual(candidateFilePaths(text), [])
  })

  test('未闭合的围栏：到末尾都算代码', () => {
    assert.deepEqual(candidateFilePaths('```\nvault/raw/a.md'), [])
  })
})

describe('★★ D482：Windows 的反斜杠路径也能点（识别时两种都收，地址一律 `/`）', () => {
  const opts = { html: 'off' as const, filePaths: { href: (r: string) => `#${r}` } }

  test('行内代码 `scripts\\tts.py` ⇒ 可点，地址是 `scripts/tts.py`，**显示保留原文**', () => {
    /**
     * 使用者："FileViewer 显示是否无法和 windows 兼容"。查证：树/打开那条链路早就用 `/`
     * （daemon 的对外契约），但"正文里认路径"这一层只认 `/`——于是 Windows 上 agent 写的
     * `scripts\tts.py`（这是常态）一律不可点，连存在性都不查。
     */
    const out = renderMarkdown('见 `scripts\\tts.py`', opts)
    assert.match(out, /data-file-path="scripts\/tts\.py"/, '地址里必须是 `/`')
    assert.match(out, /<code>scripts\\tts\.py<\/code>/, '显示保留作者写的反斜杠')
  })

  test('反斜杠 + 行号：`vault\\raw\\a.md:12` ⇒ 地址 `vault/raw/a.md`、行号 12', () => {
    const out = renderMarkdown('见 `vault\\raw\\a.md:12`', opts)
    assert.match(out, /data-file-path="vault\/raw\/a\.md"/)
    assert.match(out, /data-file-line="12"/)
  })

  test('正文文字里的反斜杠路径也可点（不只是行内代码）', () => {
    assert.match(renderMarkdown('见 scripts\\tts.py', opts), /data-file-path="scripts\/tts\.py"/)
  })

  test('markdown 链接里的反斜杠同样归一（作者在 Windows 上写的那种）', () => {
    const out = renderMarkdown('[说明](vault\\raw\\a.md)', opts)
    assert.match(out, /data-file-path="vault\/raw\/a\.md"/)
  })

  test('★ 相对路径里的 `..` 也认，是否可读交给 daemon', () => {
    assert.match(renderMarkdown('见 `..\\..\\x.md`', opts), /file-link/)
    assert.match(renderMarkdown('见 `../x.md`', opts), /file-link/)
  })

  test('候选收集与渲染同一口径：反斜杠归一后再去重', () => {
    assert.deepEqual(candidateFilePaths('`scripts\\tts.py` 与 `vault\\raw\\a.md`'), [
      'scripts/tts.py',
      'vault/raw/a.md',
    ])
  })
})

describe('★★ D484：模型写**全路径**时也能点（Windows 上这是常态）', () => {
  const opts = { html: 'off' as const, filePaths: { href: (r: string) => `#${r}` } }

  test('Windows 全路径 `C:\…` ⇒ 可点，地址归一成 `C:/…`，显示保留原文', () => {
    /**
     * 使用者："在 windows 上，模型输出了全路径而不是相对路径，这看起来会导致无法进入
     * FileViewer"。识别只认相对路径时，全路径一律不可点（连候选都收不到）。
     * 现在收下，由 daemon 按本机路径解析并判断存在性。
     */
    const out = renderMarkdown('见 `C:\\Users\\ling\\ws\\a.md`', opts)
    assert.match(out, /data-file-path="C:\/Users\/ling\/ws\/a\.md"/)
    assert.match(out, /<code>C:\\Users\\ling\\ws\\a\.md<\/code>/, '显示保留原文')
  })

  test('POSIX 全路径与 UNC 路径同样认', () => {
    assert.match(renderMarkdown('见 /Users/ling/ws/a.md', opts), /data-file-path="\/Users\/ling\/ws\/a\.md"/)
    assert.match(renderMarkdown('见 `\\\\server\\share\\a.md`', opts), /data-file-path="\/\/server\/share\/a\.md"/)
  })

  test('全路径 + 行号：地址不带行号、行号进 `data-file-line`', () => {
    const out = renderMarkdown('见 `C:\\ws\\a.md:12`', opts)
    assert.match(out, /data-file-path="C:\/ws\/a\.md"/)
    assert.match(out, /data-file-line="12"/)
  })

  test('★ 相对路径里的 `..` 仍可点；URL 里的路径不算路径', () => {
    assert.match(renderMarkdown('见 `..\\..\\x.md`', opts), /file-link/)
    assert.doesNotMatch(renderMarkdown('见 https://example.com/a/b.md', opts), /file-link/)
  })

  test('候选收集也包含全路径（否则它们的"在不在工作目录里"永远不查）', () => {
    assert.deepEqual(candidateFilePaths('`C:\\ws\\a.md` 与 /abs/b.md'), ['C:/ws/a.md', '/abs/b.md'])
  })

  test('Windows 盘符前多一个分隔符（`/C:/…`、`\\C:\\…`）仍是文件链接', () => {
    const slash = renderMarkdown('[报告](/C:/work/a.md)', opts)
    assert.match(slash, /class="file-link"/)
    assert.match(slash, /data-file-path="\/C:\/work\/a\.md"/)

    const backslash = renderMarkdown('[报告](\\C:\\work\\a.md)', opts)
    assert.match(backslash, /class="file-link"/)
    assert.match(backslash, /data-file-path="\/C:\/work\/a\.md"/)
  })

  test('候选收集同样收下盘符前多一个分隔符的写法', () => {
    assert.deepEqual(candidateFilePaths('[报告](/C:/work/a.md) 与 [日志](\\C:\\work\\b.md)'), [
      '/C:/work/a.md',
      '/C:/work/b.md',
    ])
  })
})

describe('★★ D485：路径里有空格（Windows 上 `CR Robot - Auto_Verfiy.pptx` 这种）', () => {
  const opts = { html: 'off' as const, filePaths: { href: (r: string) => `#${r}` } }

  test('CommonMark 尖括号形态 `[PPT](<E:/u/CR Robot - Auto_Verfiy.pptx>)` ⇒ 整条可点', () => {
    /**
     * 使用者："我测试了，还是有问题，看到如下 `更新PPT: [PPT](<E:/u/CR Robot - Auto_Verfiy.pptx>)`，
     * 或不会是空格的问题"——**就是空格**（外加 CommonMark 的 `<>` 包法）。
     * 原来的链接正则 `[^)\s]+` 一遇空格整条不匹配，于是不仅链接没了，后面那段文字还会被
     * "正文文字识别"咬掉一截：实测 `…- Auto_Verfiy.pptx>` 会变成一个指向
     * `Auto_Verfiy.pptx` 的**错误**链接。
     */
    const out = renderMarkdown('更新PPT: [PPT](<E:/u/CR Robot - Auto_Verfiy.pptx>)', opts)
    assert.match(out, /data-file-path="E:\/u\/CR Robot - Auto_Verfiy\.pptx"/)
    assert.match(out, />PPT</, '标签文字仍是 PPT')
  })

  test('行内代码里的空格路径也可点（有定界符 ⇒ 允许空格）', () => {
    assert.match(
      renderMarkdown('见 `E:/u/CR Robot - Auto_Verfiy.pptx`', opts),
      /data-file-path="E:\/u\/CR Robot - Auto_Verfiy\.pptx"/,
    )
  })

  test('★ 正文文字里**不**做空格识别（一句普通英文不该被吞成链接）', () => {
    assert.doesNotMatch(renderMarkdown('这句 ordinary english words here', opts), /file-link/)
  })

  test('中文文件名也认（`\\w` 只有 ASCII，`演讲的本质是输出.md` 原来一律不识别）', () => {
    assert.match(renderMarkdown('见 `演讲的本质是输出.md`', opts), /data-file-path="演讲的本质是输出\.md"/)
    assert.match(renderMarkdown('见 vault/演讲的本质是输出.md', opts), /data-file-path="vault\/演讲的本质是输出\.md"/)
  })

  test('候选收集从**链接目标**取（不先扫链接会被咬成半截路径）', () => {
    assert.deepEqual(candidateFilePaths('[PPT](<E:/u/CR Robot - Auto_Verfiy.pptx>) 与 `演讲的本质是输出.md`'), [
      'E:/u/CR Robot - Auto_Verfiy.pptx',
      '演讲的本质是输出.md',
    ])
  })
})
