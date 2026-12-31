import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'

/*
 * ★ 2026-12（D503）：**PDF 的 iframe 不许带 `sandbox` 属性，HTML 的必须带。**
 *
 * 为什么要一条判据盯这个（而不是靠注释）：这两行的差异看起来像"手滑漏了个属性",
 * 谁读代码都可能"顺手补齐"——补上之后类型检查、lint、单元测试**全绿**，
 * 而界面上 PDF 点开是一块灰。使用者最早就是这么报的（「FileViewer 支持 PDF 吗？」），
 * 而代码上它一直是"支持"的。
 *
 * 量出来的因果（六种组合，`docs/tmp/pdf-csp-probe/`：无头 Chrome、真实等待、数像素）：
 *   · 只去响应 CSP、iframe 仍 sandbox ⇒ 仍然空白；
 *   · 只去 iframe 的 sandbox 属性    ⇒ 正常渲染。
 * 所以两层里能拆的只有属性这一层——这也是为什么响应侧那条 CSP 一个字节都没动。
 */

const ROOT = path.resolve(import.meta.dirname, '..')
const VIEWER = path.join(ROOT, 'apps', 'web', 'src', 'components', 'FileViewer.svelte')

/** 取一个分支的模板片段：从 `{:else if <cond>}` 到下一个 `{:else`。 */
function branchOf(src: string, cond: string): string {
  const start = src.indexOf(`{:else if ${cond}}`)
  assert.notEqual(start, -1, `找不到分支：${cond}（判据跟着模板走，改了要同步）`)
  const next = src.indexOf('{:else', start + 1)
  assert.notEqual(next, -1, `分支 ${cond} 之后没有下一个分支，判据要重写`)
  return src.slice(start, next)
}

const source = fs.readFileSync(VIEWER, 'utf8')

describe('FileViewer 的 iframe 沙箱边界', () => {
  test('PDF 那一支不许出现 sandbox 属性（带上就是一片空白）', () => {
    const branch = branchOf(source, "kind === 'pdf'")
    assert.ok(
      branch.includes('<iframe'),
      'PDF 分支要有个 iframe——渲染交给浏览器内置阅读器，这是唯一能看 PDF 的路',
    )
    // 注释里会提到 sandbox（解释为什么不加），所以只看标签本身
    const tag = branch.slice(branch.indexOf('<iframe'), branch.indexOf('></iframe>'))
    assert.equal(
      /\bsandbox\b/.test(tag),
      false,
      `PDF 的 iframe 带了 sandbox ⇒ Chrome 的内置阅读器不启动，点开是灰块。实际标签：${tag}`,
    )
  })

  test('HTML 那一支必须带 sandbox="allow-scripts"（agent 写的页面要能画，但不能读本源）', () => {
    const branch = branchOf(source, "kind === 'html'")
    const tag = branch.slice(branch.indexOf('<iframe'), branch.indexOf('></iframe>'))
    assert.match(tag, /sandbox="allow-scripts"/, `HTML 的 iframe 少了 sandbox="allow-scripts"：${tag}`)
  })

  test('HTML 的 iframe 用保留目录层级的地址（否则相对图片会被解析成接口根下的错误路径）', () => {
    const branch = branchOf(source, "kind === 'html'")
    const tag = branch.slice(branch.indexOf('<iframe'), branch.indexOf('></iframe>'))
    assert.match(
      tag,
      /src=\{`\$\{fileBrowserUrl\(base, viewed\)\}\$\{navFragment \?\? ''\}`\}/,
      `HTML 的 iframe 必须走 fileBrowserUrl 并保留片段，实际标签：${tag}`,
    )
  })

  test('整份文件不许出现 allow-same-origin（硬约束：那条路一接回去就等于放开 daemon）', () => {
    // 注释里在反复说"绝不要加"，所以先剥掉注释（`<!-- -->` / `/* */` / `//`）再看代码
    const code = source
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\*\/)/.test(line))
      .join('\n')
    assert.equal(
      code.includes('allow-same-origin'),
      false,
      '不能出现 allow-same-origin：加上它等于把"agent 写的页面能读 run 日志"这条路接回去',
    )
  })
})

describe('FileViewer 可编辑原文的行号', () => {
  test('可编辑分支保留行号槽，并随文本域滚动同步', () => {
    const branch = branchOf(source, "face === 'raw'")
    assert.match(branch, /\{@render lineGutter\(\)\}/, '可编辑原文不能绕开行号槽')
    assert.match(branch, /data-raw-editor/, '原文面仍应直接可编辑')
    assert.match(branch, /onscroll=\{syncEditorScroll\}/, '文本域滚动后要同步行号槽')
    assert.match(
      source,
      /\$: gutterLines = face === 'raw' && canEdit/,
      '编辑区增删行时，行号数量要以编辑缓冲为准',
    )
  })
})
