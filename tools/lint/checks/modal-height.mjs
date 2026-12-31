/*
 * Modal 的外层高度只能由 `size` 决定（`agentdeck/modal-height`）。
 *
 * 真实事故：为了让短 Markdown 按内容收缩，`e1bbbe30` 把共享的 `.modal.full`
 * 从固定 `height: 84vh` 改成 `max-height`，又让 FileViewer 按内容分支传
 * `fillHeight`。同一个查看器随后在渲染面与原文面之间跳高度，D353 / D519 已经修过
 * 的外层尺寸 invariant 又丢了。内容面只拥有正文内部的布局，不能改共享浮层的外框。
 *
 * 规则检查两件事：full 档位在共享样式里只有一条固定高度；调用方不能再传
 * `fillHeight`，也不能在局部样式里重写 `.modal.full` 的高度。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, extname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const APP_CSS = 'packages/ui/src/styles/app.css'
const RULE = 'agentdeck/modal-height'
const MESSAGE =
  'Modal 的外层高度由 `size` 独占：`app.css` 的 `.modal.full` 固定 `height: 84vh`。' +
  '不要用 `max-height`、局部覆盖或 `fillHeight` 按内容改弹窗外框；正文需要内部撑满时只开 `fillBody`，滚动留在 `.modal-body`'

function lineAt(text, index) {
  return text.slice(0, Math.max(0, index)).split('\n').length
}

function maskKeepingLines(text) {
  return text.replace(/[^\n]/g, ' ')
}

function maskComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, maskKeepingLines)
    .replace(/\/\*[\s\S]*?\*\//g, maskKeepingLines)
    .replace(/(^|[^:])\/\/[^\n]*/g, (match, lead) => lead + maskKeepingLines(match.slice(lead.length)))
}

function finding(file, text, index, detail = '') {
  const end = text.indexOf('\n', index)
  return {
    rule: RULE,
    file,
    line: lineAt(text, index),
    snippet: text.slice(index, end === -1 ? undefined : end).trim(),
    message: detail === '' ? MESSAGE : `${detail} → ${MESSAGE}`,
  }
}

function cssRules(text) {
  const code = maskComments(text)
  const rules = []
  for (const match of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      index: match.index ?? 0,
      selector: (match[1] ?? '').trim(),
      body: match[2] ?? '',
    })
  }
  return rules
}

function declarations(body) {
  return [...body.matchAll(/([-\w]+)\s*:\s*([^;]+)/g)].map((match) => ({
    property: (match[1] ?? '').toLowerCase(),
    value: (match[2] ?? '').trim(),
  }))
}

const HEIGHT_PROPERTIES = new Set([
  'height',
  'min-height',
  'max-height',
  'block-size',
  'min-block-size',
  'max-block-size',
])

function targetsModalFull(selector) {
  const modalFull = /\.modal\.full(?![\w-])/
  return selector.split(',').some((part) => modalFull.test(part))
}

function isExactModalFull(selector) {
  return selector.trim() === '.modal.full'
}

export function scanModalHeightCss(text, file, requireContract = false) {
  const findings = []
  let hasFixedFullHeight = false

  for (const rule of cssRules(text)) {
    if (rule.selector.includes('.modal.fill-height')) {
      findings.push(
        finding(
          file,
          text,
          rule.index,
          '发现已删除的 `.modal.fill-height`：调用方不能再选择另一种外层高度',
        ),
      )
    }

    if (!targetsModalFull(rule.selector)) continue
    for (const declaration of declarations(rule.body)) {
      if (!HEIGHT_PROPERTIES.has(declaration.property)) continue
      const allowed =
        file === APP_CSS &&
        isExactModalFull(rule.selector) &&
        declaration.property === 'height' &&
        declaration.value.toLowerCase() === '84vh'
      if (allowed) {
        hasFixedFullHeight = true
        continue
      }
      findings.push(
        finding(
          file,
          text,
          rule.index,
          `${rule.selector} 声明了 ${declaration.property}: ${declaration.value}；内容分支或局部样式不能改 full 弹窗的外层高度`,
        ),
      )
    }
  }

  if (requireContract && !hasFixedFullHeight) {
    findings.push(
      finding(
        file,
        text,
        0,
        '共享 `.modal.full` 缺少唯一的高度声明 `height: 84vh`',
      ),
    )
  }
  return findings
}

export function scanModalHeightSource(text, file) {
  const code = maskComments(text)
  const findings = []
  for (const match of code.matchAll(/\bfillHeight\b|class\s*:\s*fill-height\b/g)) {
    findings.push(
      finding(
        file,
        text,
        match.index ?? 0,
        '发现已删除的 Modal `fillHeight` 开关',
      ),
    )
  }
  return findings
}

function collectFiles(directory, extensions, output = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) collectFiles(path, extensions, output)
    else if (extensions.has(extname(entry.name))) output.push(path)
  }
  return output
}

export async function check() {
  const appCssPath = join(ROOT, APP_CSS)
  const findings = scanModalHeightCss(readFileSync(appCssPath, 'utf8'), APP_CSS, true)
  const files = [
    ...collectFiles(join(ROOT, 'packages/ui/src'), new Set(['.css', '.svelte', '.ts'])),
    ...collectFiles(join(ROOT, 'apps/web/src'), new Set(['.css', '.svelte', '.ts'])),
  ].sort()

  for (const path of files) {
    const file = relative(ROOT, path)
    const text = readFileSync(path, 'utf8')
    if (path !== appCssPath) findings.push(...scanModalHeightCss(text, file))
    findings.push(...scanModalHeightSource(text, file))
  }
  return findings
}
