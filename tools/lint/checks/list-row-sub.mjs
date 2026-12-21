/**
 * 列表副行的共享布局契约（`agentdeck/list-row-sub`）。
 *
 * 事故来自两层同时失守：`.list-row-sub > *` 允许所有子项收缩，连徽标也被压窄；
 * 长目录、Webhook 地址和时间又没有 `.ellipsis`，文字于是从被压窄的盒子里画到相邻项上。
 * 模板层由 ESLint 规则检查“每个直接子项属于固定块或可截断文字”，这里锁住共享 CSS
 * 实现的固定块/分组契约，并禁止组件再把这些属性覆盖回去。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PRODUCT_ROOTS = ['apps', 'packages']
const SHARED_CSS = 'packages/ui/src/styles/app.css'
const SKIP_DIRS = new Set(['node_modules', 'dist', '.cache', '.git', 'coverage'])
const RULE = 'agentdeck/list-row-sub'

const CONTRACT_MESSAGE =
  '`.list-row-sub` 的共享契约不完整：必须保持 flex、基线对齐、单行裁切，并让直接子项可以收缩 → ' +
  '不要把这里的 `min-width: 0` / `overflow: hidden` / `white-space: nowrap` 删掉'

const FIXED_MESSAGE =
  '固定信息块必须由共享 `.list-row-sub` 保持原宽：`.badge`、`.entity-id`、`.list-row-sub-fixed` ' +
  '要有 `flex-shrink: 0`（或 `flex: 0 0 auto`）→ 否则盒子被压窄后文字会叠到后面的元信息上'

const GROUP_MESSAGE =
  '副行复合分组必须由共享 `.list-row-sub-group` 定义：`display: inline-flex` 且 `min-width: 0`，' +
  '内部长文字继续走 `.ellipsis`'

const OVERRIDE_MESSAGE =
  '组件不要再改 `.list-row-sub` 里固定块或共享分组的弹性几何 → 固定元信息加 ' +
  '`.list-row-sub-fixed`，复合元信息外层加 `.list-row-sub-group`，长文字加 `.ellipsis`'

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
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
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

function normalized(selector) {
  return selector.replace(/\s+/g, ' ').trim()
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

function indexRules(text, offset = 0) {
  const index = new Map()
  for (const rule of cssRules(text)) {
    const decls = declarations(rule.body)
    for (const part of selectorParts(rule.selector)) {
      const selector = normalized(part)
      const previous = index.get(selector)
      index.set(selector, {
        decls: [...(previous?.decls ?? []), ...decls],
        start: previous?.start ?? offset + rule.start,
      })
    }
  }
  return index
}

function lastDecl(decls, property) {
  return [...decls].reverse().find((one) => one.property === property)?.value
}

function has(decls, property, accepted) {
  const value = lastDecl(decls, property)
  return value !== undefined && accepted.includes(value)
}

function shrinksZero(decls) {
  const shrink = lastDecl(decls, 'flex-shrink')
  if (shrink === '0') return true
  const flex = lastDecl(decls, 'flex')
  if (flex === undefined) return false
  if (flex === 'none') return true
  return flex.split(/\s+/)[1] === '0'
}

function finding(file, line, snippet, message) {
  return { rule: RULE, file, line, snippet, message }
}

function requireDeclarations(index, text, file, selector, checks, message) {
  const entry = index.get(selector)
  if (entry === undefined) {
    return [finding(file, 1, `${selector} { … }`, `${message}（缺少整条规则）`)]
  }
  const missing = checks.filter(([property, accepted]) => !has(entry.decls, property, accepted))
  if (missing.length === 0) return []
  const expected = missing.map(([property, accepted]) => `${property}: ${accepted[0]}`).join('; ')
  return [
    finding(
      file,
      lineAt(text, entry.start),
      `${selector} { ${expected} }`,
      `${message}（缺：${missing.map(([property]) => property).join('、')}）`,
    ),
  ]
}

export function scanSharedCss(text, file = SHARED_CSS) {
  const index = indexRules(text)
  const findings = [
    ...requireDeclarations(
      index,
      text,
      file,
      '.list-row-sub',
      [
        ['display', ['flex']],
        ['align-items', ['baseline']],
        ['overflow', ['hidden']],
        ['white-space', ['nowrap']],
      ],
      CONTRACT_MESSAGE,
    ),
    ...requireDeclarations(
      index,
      text,
      file,
      '.list-row-sub > *',
      [['min-width', ['0']]],
      CONTRACT_MESSAGE,
    ),
  ]

  for (const selector of [
    '.list-row-sub .badge',
    '.list-row-sub .entity-id',
    '.list-row-sub > .list-row-sub-fixed',
  ]) {
    const entry = index.get(selector)
    if (entry !== undefined && shrinksZero(entry.decls)) continue
    const line = entry === undefined ? 1 : lineAt(text, entry.start)
    findings.push(
      finding(
        file,
        line,
        `${selector} { flex-shrink: 0 }`,
        entry === undefined ? `${FIXED_MESSAGE}（缺少整条规则）` : FIXED_MESSAGE,
      ),
    )
  }

  findings.push(
    ...requireDeclarations(
      index,
      text,
      file,
      '.list-row-sub > .list-row-sub-group',
      [
        ['display', ['inline-flex']],
        ['min-width', ['0']],
      ],
      GROUP_MESSAGE,
    ),
  )
  return findings
}

const OVERRIDABLE_PROPERTIES = new Set([
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'min-width',
  'width',
])

function scanCss(text, file, offset = 0) {
  const findings = []
  for (const rule of cssRules(text)) {
    const bad = declarations(rule.body).find(({ property }) => OVERRIDABLE_PROPERTIES.has(property))
    if (bad === undefined) continue
    for (const part of selectorParts(rule.selector)) {
      const selector = normalized(part)
      const touchesFixed = /\blist-row-sub\b/.test(selector) &&
        /\.(?:badge|entity-id|list-row-sub-fixed)\b/.test(selector)
      const touchesShared = /\blist-row-sub-(?:group|fixed)\b/.test(selector)
      if (!touchesFixed && !touchesShared) continue
      findings.push(
        finding(
          file,
          lineAt(text, offset + rule.start),
          `${selector} { ${bad.property}: ${bad.value} }`,
          OVERRIDE_MESSAGE,
        ),
      )
    }
  }
  return findings
}

export function scanComponentSource(text, file = 'Fixture.svelte') {
  const findings = []
  for (const match of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    const css = match[1] ?? ''
    const offset = (match.index ?? 0) + match[0].indexOf(css)
    findings.push(...scanCss(css, file, offset))
  }
  return findings
}

export function scanCssFile(text, file = 'Fixture.css') {
  return scanCss(text, file)
}

export async function check() {
  const findings = []
  const shared = join(ROOT, SHARED_CSS)
  findings.push(...scanSharedCss(readFileSync(shared, 'utf8')))
  for (const root of PRODUCT_ROOTS) {
    for (const absolute of walk(join(ROOT, root))) {
      if (absolute === shared) continue
      const file = relative(ROOT, absolute).split('\\').join('/')
      const text = readFileSync(absolute, 'utf8')
      if (file.endsWith('.css')) findings.push(...scanCssFile(text, file))
      else findings.push(...scanComponentSource(text, file))
    }
  }
  return findings
}
