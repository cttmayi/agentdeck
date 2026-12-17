import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PRODUCT_ROOTS = ['apps', 'packages']
const SKIP_DIRS = new Set(['node_modules', 'dist', '.cache', '.git', 'coverage'])
const RULE = 'agentdeck/label-layout'

const LABEL_MESSAGE =
  '全局裸 label 不能拥有竖排外边距：`margin-bottom` 会泄漏到横排勾选行与工具栏，造成控件垂直错位 → ' +
  '把 label 和控件放进 `.field`，由 `.field` 的 gap 与 `.field > label` 管间距；这里只保留 `margin: 0` 或删除外边距'

const CONTROL_MESSAGE =
  '全局 `label > input/textarea/select` 不能加 `margin-top`：它会让包裹式标签里的控件和横排工具栏错位 → ' +
  '删除这条上边距，把控件放进 `.field`，由 `.field` 的 gap 统一排版'

function lineAt(text, index) {
  return text.slice(0, Math.max(0, index)).split('\n').length
}

function maskKeepingLines(text) {
  return text.replace(/[^\n]/g, ' ')
}

function maskComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, maskKeepingLines)
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), out)
      continue
    }
    if (entry.name.endsWith('.svelte') || entry.name.endsWith('.css')) out.push(join(dir, entry.name))
  }
  return out
}

function cssRules(css) {
  const clean = maskComments(css)
  const rules = []
  const stack = []
  let preludeStart = 0
  let quote = ''

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]
    if (quote !== '') {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '{') {
      const raw = clean.slice(preludeStart, i)
      const lead = raw.search(/\S/)
      const selector = raw.trim()
      stack.push({ selector, selectorStart: preludeStart + Math.max(lead, 0), bodyStart: i + 1 })
      preludeStart = i + 1
      continue
    }
    if (ch === '}') {
      const frame = stack.pop()
      if (frame !== undefined && frame.selector !== '' && !frame.selector.startsWith('@')) {
        rules.push({
          selector: frame.selector,
          body: clean.slice(frame.bodyStart, i),
          start: frame.selectorStart,
        })
      }
      preludeStart = i + 1
      continue
    }
    if (ch === ';' && stack.length === 0) preludeStart = i + 1
  }
  return rules
}

function selectorParts(selector) {
  const parts = []
  let current = ''
  let depth = 0
  let quote = ''
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]
    if (quote !== '') {
      current += ch
      if (ch === '\\') {
        current += selector[i + 1] ?? ''
        i += 1
      } else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim() !== '') parts.push(current.trim())
  return parts
}

function declarations(body) {
  const out = []
  for (const match of body.matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)/g)) {
    out.push({
      property: (match[1] ?? '').toLowerCase(),
      value: (match[2] ?? '').replace(/\s*!important\s*$/i, '').trim().toLowerCase(),
    })
  }
  return out
}

function tokens(value) {
  const out = []
  let current = ''
  let depth = 0
  for (const ch of value) {
    if (ch === '(') depth += 1
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (/\s/.test(ch) && depth === 0) {
      if (current !== '') out.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current !== '') out.push(current)
  return out
}

function isZero(value) {
  return value === 'initial' || value === 'unset' || /^0(?:\.0+)?(?:[a-z%]*)$/i.test(value)
}

function ownsVerticalSpacing(property, value) {
  const parts = tokens(value)
  let vertical = []
  if (property === 'margin') {
    if (parts.length === 0) return false
    vertical = [parts[0], parts.length >= 3 ? parts[2] : parts[0]]
  } else if (property === 'margin-block') {
    if (parts.length === 0) return false
    vertical = [parts[0], parts[1] ?? parts[0]]
  } else if (
    property === 'margin-top' ||
    property === 'margin-bottom' ||
    property === 'margin-block-start' ||
    property === 'margin-block-end'
  ) {
    vertical = parts
  } else {
    return false
  }
  return vertical.some((one) => !isZero(one ?? ''))
}

function bareLabelTarget(selector) {
  const normalized = selector.replace(/\s+/g, ' ').trim()
  if (/^label(?::{1,2}[a-z-]+(?:\([^)]*\))?)*$/i.test(normalized)) return 'label'
  if (
    /^label(?::{1,2}[a-z-]+(?:\([^)]*\))?)*(?:\s*>\s*|\s+)(?:input|textarea|select)\b/i.test(normalized)
  ) {
    return 'control'
  }
  return null
}

function svelteGlobalLabelTarget(selector) {
  const match = /^:global\(([\s\S]+)\)$/i.exec(selector.trim())
  return match?.[1] === undefined ? null : bareLabelTarget(match[1])
}

function finding(file, line, snippet, message) {
  return { rule: RULE, file, line, snippet, message }
}

function scanCss(text, file, globalOnly) {
  const findings = []
  for (const rule of cssRules(text)) {
    for (const selector of selectorParts(rule.selector)) {
      const target = globalOnly ? svelteGlobalLabelTarget(selector) : bareLabelTarget(selector)
      if (target === null) continue
      const bad = declarations(rule.body).find(({ property, value }) =>
        ownsVerticalSpacing(property, value),
      )
      if (bad === undefined) continue
      findings.push(
        finding(
          file,
          lineAt(text, rule.start),
          `${selector.replace(/\s+/g, ' ')} { ${bad.property}: ${bad.value} }`,
          target === 'label' ? LABEL_MESSAGE : CONTROL_MESSAGE,
        ),
      )
    }
  }
  return findings
}

export function scanSharedCss(text, file = 'packages/ui/src/styles/app.css') {
  return scanCss(text, file, false)
}

export function scanComponentSource(text, file = 'Fixture.svelte') {
  const findings = []
  for (const match of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    const css = match[1] ?? ''
    const offset = (match.index ?? 0) + match[0].indexOf(css)
    for (const one of scanCss(css, file, true)) {
      one.line += lineAt(text, offset) - 1
      findings.push(one)
    }
  }
  return findings
}

export async function check() {
  const findings = []
  for (const root of PRODUCT_ROOTS) {
    for (const absolute of walk(join(ROOT, root))) {
      const file = relative(ROOT, absolute).split('\\').join('/')
      const text = readFileSync(absolute, 'utf8')
      if (file.endsWith('.css')) findings.push(...scanSharedCss(text, file))
      else findings.push(...scanComponentSource(text, file))
    }
  }
  return findings
}
