import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  hasFlowDirection,
  readFlowDirection,
  sanitizeMermaidSvg,
  toHorizontal,
  toVertical,
} from './markdown-enhance.ts'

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

describe('★★ D474/D475：横过来时只改**声明行**的方向（自动判断用的就是它）', () => {
  test('`flowchart TD` ⇒ `flowchart LR`，其余行一个字不动', () => {
    const src = 'flowchart TD\n  A[开始] --> B{判断}\n  B -- 是 --> C[结束]'
    assert.equal(toHorizontal(src), 'flowchart LR\n  A[开始] --> B{判断}\n  B -- 是 --> C[结束]')
  })

  test('缩进与 `graph` 变体也认（`  graph BT` ⇒ `  graph LR`）', () => {
    assert.equal(toHorizontal('  graph BT\n  A --> B'), '  graph LR\n  A --> B')
  })

  test('★ 不动正文里的 `TD`（图里可能有叫 TD 的节点）', () => {
    const src = 'flowchart TD\n  A[TD 是节点名] --> B'
    assert.equal(toHorizontal(src), 'flowchart LR\n  A[TD 是节点名] --> B')
  })

  test('没有方向概念的图（时序图）不给这一档：`hasFlowDirection` 为 false', () => {
    const seq = 'sequenceDiagram\n  A->>B: hi'
    assert.equal(hasFlowDirection(seq), false)
    assert.equal(readFlowDirection(seq), null)
    assert.equal(toHorizontal(seq), seq, '改不动，也不该改')
  })

  test('已经是横向的再点一次等于没变（幂等）', () => {
    const src = 'flowchart LR\n  A --> B'
    assert.equal(toHorizontal(toHorizontal(src)), 'flowchart LR\n  A --> B')
  })
})

describe('★★ D477：强制纵向（`横 / 纵` 两档里的"纵"）', () => {
  test('`flowchart LR` ⇒ `flowchart TD`（作者的横向被强制改成纵向）', () => {
    assert.equal(toVertical('flowchart LR\n  A --> B'), 'flowchart TD\n  A --> B')
  })

  test('与 `toHorizontal` 对称：只动声明行、正文里的 `LR` 不动', () => {
    const src = 'flowchart LR\n  A[LR 是节点名] --> B'
    assert.equal(toVertical(src), 'flowchart TD\n  A[LR 是节点名] --> B')
  })

  test('时序图没有方向概念：两个强制档都不该出现（`hasFlowDirection` 为 false）', () => {
    assert.equal(hasFlowDirection('sequenceDiagram\n  A->>B: hi'), false)
    assert.equal(toVertical('sequenceDiagram'), 'sequenceDiagram')
  })
})

