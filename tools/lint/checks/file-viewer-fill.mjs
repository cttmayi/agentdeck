/**
 * 附加检查：FileViewer 的“撑满高度”必须走同一个机制（`agentdeck/file-viewer-fill`）。
 *
 * 同一类缺陷已经出现过三次：可编辑原文被 `.fv-pre` 的 62vh 卡住、代码/JSON 渲染面
 * 各抄一套 `fv-code-fill`、HTML iframe 又漏了撑满规则。每次都只是给当前分支补一条
 * CSS，下一种内容出现时继续漏。现在高度只有一个入口：
 *   · Modal 的 `fillBody` / `fillHeight` 由同一个判断表达式控制；
 *   · 需要撑满的主体统一标 `.fv-fillable`；
 *   · 共享选择器统一压过 62vh，并负责 flex / min-height / max-height / height。
 *
 * `fillsViewerHeight` 的 `Record<FileKind, boolean>` 已经让新增文件类别必须做决定；
 * 这条检查守住模板接线，防止重新冒出按分支命名的 `fv-xxx-fill`。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const FILE = 'apps/web/src/components/FileViewer.svelte'
const RULE = 'agentdeck/file-viewer-fill'
const MESSAGE =
  'FileViewer 的撑满高度走统一入口：Modal 的 fillBody/fillHeight 绑定同一个 `fillsViewerHeight` 结果，' +
  '主体加 `.fv-fillable`，共享规则写 `:global(.modal-body.fill-body) > .fv-fillable { flex: 1 1 0; min-height: 0; max-height: none; height: auto; }`；' +
  '不要新增 `fv-code-fill` / `fv-frame-fill` 这类按分支复制的类'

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

function openingTags(text, name) {
  const tags = []
  for (const match of text.matchAll(new RegExp(`<${name}\\b[\\s\\S]*?>`, 'g'))) {
    tags.push({ start: match.index ?? 0, tag: match[0] })
  }
  return tags
}

function staticClasses(tag) {
  const classes = new Set()
  const attr = /\bclass\s*=\s*(['"])([\s\S]*?)\1/.exec(tag)
  if (attr?.[2] !== undefined) {
    for (const token of attr[2].split(/\s+/)) {
      if (token !== '' && !/[{}$]/.test(token)) classes.add(token)
    }
  }
  for (const match of tag.matchAll(/\bclass:([\w-]+)\s*=/g)) {
    if (match[1] !== undefined) classes.add(match[1])
  }
  return classes
}

function finding(file, text, index, detail = '') {
  return {
    rule: RULE,
    file,
    line: lineAt(text, index),
    snippet: text.slice(index, text.indexOf('\n', index) === -1 ? undefined : text.indexOf('\n', index)).trim(),
    message: detail === '' ? MESSAGE : `${detail} → ${MESSAGE}`,
  }
}

function requireFillable(tags, file, text, findings, label) {
  for (const { start, tag } of tags) {
    if (!staticClasses(tag).has('fv-fillable')) {
      findings.push(finding(file, text, start, `${label} 没有标 .fv-fillable`))
    }
  }
}

function hasDeclaration(body, property, value) {
  const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*${value}\\s*(?:;|$)`, 'i')
  return pattern.test(body)
}

export function scanFileViewerSource(text, file = FILE) {
  const findings = []
  const code = maskComments(text)

  for (const legacy of ['fv-code-fill', 'fv-frame-fill']) {
    const index = code.indexOf(legacy)
    if (index !== -1) {
      findings.push(finding(file, text, index, `发现旧的按分支高度类 .${legacy}`))
    }
  }

  const modal = openingTags(code, 'Modal')[0]
  const fillBody = modal === undefined ? null : /\bfillBody=\{([^}]*)\}/.exec(modal.tag)
  const fillHeight = modal === undefined ? null : /\bfillHeight=\{([^}]*)\}/.exec(modal.tag)
  if (fillBody === null || fillHeight === null) {
    findings.push(
      finding(
        file,
        text,
        modal?.start ?? 0,
        'Modal 没有同时绑定 fillBody 与 fillHeight',
      ),
    )
  } else {
    const bodyExpression = (fillBody[1] ?? '').trim()
    const heightExpression = (fillHeight[1] ?? '').trim()
    if (bodyExpression === '' || bodyExpression !== heightExpression) {
      findings.push(
        finding(
          file,
          text,
          modal?.start ?? 0,
          `fillBody={${bodyExpression}} 与 fillHeight={${heightExpression}} 不是同一个判断`,
        ),
      )
    }
    const escapedExpression = bodyExpression.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const declaration = new RegExp(`\\$:\\s*${escapedExpression}\\s*=`).exec(code)
    if (
      declaration === null ||
      !code.slice(declaration.index, declaration.index + 500).includes('fillsViewerHeight(')
    ) {
      findings.push(
        finding(
          file,
          text,
          modal?.start ?? 0,
          `${bodyExpression || '填满判断'} 没有由 fillsViewerHeight() 计算`,
        ),
      )
    }
  }

  const codeBoxes = openingTags(code, 'div').filter(({ tag }) => staticClasses(tag).has('fv-code'))
  requireFillable(codeBoxes, file, text, findings, '代码 / JSON 正文')

  const editors = openingTags(code, 'textarea').filter(({ tag }) => staticClasses(tag).has('fv-edit'))
  requireFillable(editors, file, text, findings, '原文编辑器')

  requireFillable(openingTags(code, 'iframe'), file, text, findings, 'iframe 预览面')

  const shared = /:global\(\s*\.modal-body\.fill-body\s*\)\s*>\s*\.fv-fillable\s*\{([\s\S]*?)\}/.exec(code)
  if (shared === null) {
    findings.push(
      finding(file, text, 0, '缺少 `.modal-body.fill-body > .fv-fillable` 共享高度规则'),
    )
  } else {
    const body = shared[1] ?? ''
    const missing = []
    if (!/(?:^|;)\s*flex\s*:\s*1\s+1\s+0\s*(?:;|$)/i.test(body)) missing.push('flex: 1 1 0')
    if (!hasDeclaration(body, 'min-height', '0')) missing.push('min-height: 0')
    if (!hasDeclaration(body, 'max-height', 'none')) missing.push('max-height: none')
    if (!hasDeclaration(body, 'height', 'auto')) missing.push('height: auto')
    if (missing.length > 0) {
      findings.push(
        finding(
          file,
          text,
          shared.index ?? 0,
          `共享高度规则缺少 ${missing.join(' / ')}`,
        ),
      )
    }
  }

  return findings
}

export async function check() {
  const absolute = join(ROOT, FILE)
  return scanFileViewerSource(readFileSync(absolute, 'utf8'), FILE)
}
