import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { sanitizeMermaidSvg } from './markdown-enhance.ts'

/**
 * Mermaid 的 SVG 在进 DOM 之前要**再清洗一遍**（D471 护栏①）。
 *
 * 为什么即便 `securityLevel: 'strict'` 还要自己做：那一层的行为依赖第三方库的版本，
 * 而这里是一道**看得见、可单测**的闸——它不随依赖升级而"悄悄放宽"。
 */

describe('★★ sanitizeMermaidSvg：脚本、事件属性、javascript: 与外链都剔掉', () => {
  test('`<script>`（成对与自闭合）整段消失', () => {
    const dirty = '<svg><script>alert(1)</script><script src="x.js"></script><circle r="1"/></svg>'
    const clean = sanitizeMermaidSvg(dirty)
    assert.doesNotMatch(clean, /script/i)
    assert.match(clean, /<circle r="1"\/>/, '正常元素要留着')
  })

  test('事件属性（`onload=` / `onclick=`）无论引号形态都被剥掉', () => {
    const dirty = '<svg><g onload="alert(1)" onclick=\'x()\' onmouseover=y()><text>hi</text></g></svg>'
    const clean = sanitizeMermaidSvg(dirty)
    assert.doesNotMatch(clean, /on(load|click|mouseover)\s*=/i)
    assert.match(clean, /<text>hi<\/text>/, '文字内容仍在')
  })

  test('`href="javascript:…"` 被换成空锚点（不留可执行地址）', () => {
    const dirty = '<svg><a href="javascript:alert(1)"><text>x</text></a></svg>'
    const clean = sanitizeMermaidSvg(dirty)
    assert.doesNotMatch(clean, /javascript:/i)
  })

  test('`<a>` 标签本身也去掉、只留里面的内容（图里不需要跳转）', () => {
    const dirty = '<svg><a href="#x"><text>节点</text></a></svg>'
    const clean = sanitizeMermaidSvg(dirty)
    assert.doesNotMatch(clean, /<a\b/i)
    assert.match(clean, /<text>节点<\/text>/)
  })

  test('正常的 SVG 结构原样保留（别把图画没了）', () => {
    const ok =
      '<svg viewBox="0 0 10 10"><defs><style>.a{fill:red}</style></defs>' +
      '<path d="M0 0L10 10" class="a"/><text x="1" y="2">A --&gt; B</text></svg>'
    assert.equal(sanitizeMermaidSvg(ok), ok)
  })
})
