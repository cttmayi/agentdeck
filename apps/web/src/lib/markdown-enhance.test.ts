import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  hasFlowDirection,
  preferOtherDirection,
  readFlowDirection,
  sanitizeMermaidSvg,
  toHorizontal,
  toVertical,
  type FigureMeasure,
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


/**
 * ★★ D489：自动档**不许把图换成"更矮但糊"的那一个**。
 *
 * 真实事故（使用者："我新生成了一个更多步的流程图，自动现在它被改成横向，但这样被
 * 压缩很小"）：一张 25 个节点的流程图，实测两个方向是
 *
 *     竖版 TD  557 × 3206（缩放 1.00 ⇒ 16px 字，画布要滚 7.9 屏）
 *     横版 LR 4722 ×  440（缩放 0.18 ⇒ **2.9px 字**，画布不用滚）
 *
 * D475 的判据只看"画布要不要滚"，于是选了后者。使用者看到的就是一条 80px 高的细带。
 */
describe('★★ D489：自动换方向时先看"还认不认得出字"，再看"矮不矮"', () => {
  /** 那张 25 步流程图的两个方向（尺寸是实测的，见上） */
  const tall: FigureMeasure = { overflow: true, height: 3206, scale: 1 }
  const squeezed: FigureMeasure = { overflow: false, height: 80, scale: 0.182 }

  test('★★ 横过来会被压到 2.9px 字：**不换**（这条就是这次修的缺陷）', () => {
    assert.equal(
      preferOtherDirection(tall, squeezed),
      false,
      '矮 3000px 也不换——那 80px 的高度是靠把字压成 2.9px 换来的',
    )
  })

  test('反过来（作者写的就是被压小的横图，竖版是原尺寸）：换', () => {
    assert.equal(preferOtherDirection(squeezed, tall), true, '更清楚优先，哪怕长得多')
  })

  test('两个方向一样清楚 ⇒ 谁矮用谁（D475 的老行为要保住）', () => {
    const tallSame: FigureMeasure = { overflow: true, height: 1200, scale: 1 }
    const shortSame: FigureMeasure = { overflow: false, height: 300, scale: 1 }
    assert.equal(preferOtherDirection(tallSame, shortSame), true, '一样清楚时换矮的')
    assert.equal(
      preferOtherDirection(shortSame, { overflow: true, height: 1400, scale: 1 }),
      false,
      '一样清楚时另一个更高 ⇒ 不换',
    )
  })

  test('缩放比的差别在噪声内（1% 以内）时按高度判——测量抖动不该左右方向', () => {
    const tooNoisy: FigureMeasure = { overflow: true, height: 1200, scale: 0.9 }
    const barelyDarker: FigureMeasure = { overflow: false, height: 200, scale: 0.895 }
    assert.equal(preferOtherDirection(tooNoisy, barelyDarker), true, '0.5% 的差别当噪声，谁矮用谁')
  })

  test('两个都要滚、但另一个明显更清楚 ⇒ 换（清楚比省高度值钱）', () => {
    const dim: FigureMeasure = { overflow: true, height: 900, scale: 0.4 }
    const crisp: FigureMeasure = { overflow: true, height: 2600, scale: 1 }
    assert.equal(preferOtherDirection(dim, crisp), true)
  })

  test('只明显更清楚一点（≥10%）就够，1% 不算（不然为了看不见的差别换掉整段排版）', () => {
    const base: FigureMeasure = { overflow: true, height: 1000, scale: 0.6 }
    assert.equal(preferOtherDirection(base, { overflow: true, height: 1800, scale: 0.61 }), false)
    assert.equal(preferOtherDirection(base, { overflow: true, height: 1800, scale: 0.72 }), true)
  })
})
