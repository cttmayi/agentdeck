/**
 * 附加检查：原生下拉的宽度只能由共享样式决定（`agentdeck/select-sizing`）。
 *
 * 两次真实事故来自同一个写法：页面组件替 `<select>` 猜宽度。
 *   1. 全局 `input, select { width: 100% }` 落进「标签 + 下拉」横排，把中文标签压折行；
 *   2. `ChatMemoryTidy` 把类型下拉写死成 `5.2em`，最长的选项被截断。
 *
 * 架构层已经把默认值改为按内容取宽：`.field` / `.select--full` 才铺满。这个检查守住边界：
 *   · 组件 `<style>` 和内联 style 不许再给 `<select>` 写宽度；
 *   · 共享 `app.css` 只允许基础内容宽度与显式表单布局覆盖；
 *   · 基础 `select` 必须保留 `width: max-content`（或 `fit-content`）+ `max-width: 100%`。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PRODUCT_ROOTS = ['apps', 'packages']
const SHARED_CSS = 'packages/ui/src/styles/app.css'
const SKIP_DIRS = new Set(['node_modules', 'dist', '.cache', '.git', 'coverage'])
const RULE = 'agentdeck/select-sizing'

const WIDTH_PROPERTIES = new Set([
  'width',
  'min-width',
  'max-width',
  'inline-size',
  'min-inline-size',
  'max-inline-size',
  'flex-basis',
])

const MESSAGE =
  '组件不要给 <select> 写宽度：共享默认已按最长选项取宽 → ' +
  '竖排表单放进 `.field`，单独铺满加 `class="select--full"`，横排使用 `.field-row` 或内容宽度；' +
  '删掉这里的 width / inline-size / flex-basis，不要再用 em、px 猜选项宽度'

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

/** 浅解析足够当前样式语法的规则块；跳过字符串，注释先遮掉，保留原字符下标。 */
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
      stack.push({
        selector,
        selectorStart: preludeStart + Math.max(lead, 0),
        bodyStart: i + 1,
      })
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

function selectBearing(selector) {
  return selector.split(',').map((part) => part.trim()).filter((part) =>
    /(^|[\s>+~,(])select(?![\w-])/.test(part),
  )
}

function declarations(body) {
  const out = []
  for (const match of body.matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)/g)) {
    const property = (match[1] ?? '').toLowerCase()
    const value = (match[2] ?? '').replace(/\s*!important\s*$/i, '').trim().toLowerCase()
    out.push({ property, value })
  }
  return out
}

function controlsWidth({ property, value }) {
  if (property === 'width' || property === 'inline-size') return true
  if (property === 'flex-basis') return !['auto', '0', '0%'].includes(value)
  if (property === 'min-width' || property === 'min-inline-size') {
    return !['auto', '0', '0px', '0rem'].includes(value)
  }
  if (property === 'max-width' || property === 'max-inline-size') {
    return !['none', '100%'].includes(value)
  }
  return false
}

function firstWidthDeclaration(body) {
  return declarations(body).find(controlsWidth)
}

function finding(file, line, snippet, message = MESSAGE) {
  return { rule: RULE, file, line, snippet, message }
}

function normalizedSelector(selector) {
  return selector.replace(/\s+/g, ' ').trim()
}

/** 组件里：只要规则作用于 select，就禁止它决定宽度。 */
function componentStyleFindings(text, file, selectClasses = new Set()) {
  const findings = []
  for (const rule of cssRules(text)) {
    const targets = selectBearing(rule.selector)
    const byClass = [...selectClasses].some((name) => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`(^|[^\\w-])\\.${escaped}(?![\\w-])`).test(rule.selector)
    })
    if (targets.length === 0 && !byClass) continue
    const width = firstWidthDeclaration(rule.body)
    if (width === undefined) continue
    const selector = normalizedSelector(rule.selector)
    findings.push(
      finding(
        file,
        lineAt(text, rule.start),
        `${selector} { ${width.property}: ${width.value} }`,
      ),
    )
  }
  return findings
}

/** 未放进共享 app.css 的其他样式同样不能决定下拉宽度。 */
function strictCssFindings(text, file) {
  const findings = []
  for (const rule of cssRules(text)) {
    if (selectBearing(rule.selector).length === 0) continue
    const width = firstWidthDeclaration(rule.body)
    if (width === undefined) continue
    const selector = normalizedSelector(rule.selector)
    findings.push(
      finding(
        file,
        lineAt(text, rule.start),
        `${selector} { ${width.property}: ${width.value} }`,
      ),
    )
  }
  return findings
}

/**
 * 共享 app.css 的边界：基础 select 按内容取宽；只有显式表单布局和铺满类能覆盖。
 * 同时要求基础不变量还在，防止“删掉安全默认”这种无声回归。
 */
export function scanSharedCss(text, file = SHARED_CSS) {
  const findings = []
  let baseContentWidth = false
  let baseMaxWidth = false

  for (const rule of cssRules(text)) {
    const targets = selectBearing(rule.selector)
    if (targets.length === 0) continue
    const widths = declarations(rule.body).filter(({ property }) => WIDTH_PROPERTIES.has(property))
    if (widths.length === 0) continue

    for (const target of targets) {
      const selector = normalizedSelector(target)
      const width = widths.find(({ property }) => property === 'width')?.value
      const maxWidth = widths.find(({ property }) => property === 'max-width')?.value

      if (selector === 'select') {
        if (width === 'max-content' || width === 'fit-content') baseContentWidth = true
        if (maxWidth === '100%') baseMaxWidth = true
        const bad = widths.find((declaration) => {
          const { property, value } = declaration
          if (property === 'width') return value !== 'max-content' && value !== 'fit-content'
          if (property === 'max-width') return value !== '100%'
          if (property === 'inline-size') return value !== 'max-content' && value !== 'fit-content'
          if (property === 'max-inline-size') return value !== '100%'
          return controlsWidth(declaration)
        })
        if (bad !== undefined) {
          findings.push(
            finding(
              file,
              lineAt(text, rule.start),
              `${normalizedSelector(rule.selector)} { ${bad.property}: ${bad.value} }`,
              '共享的原生 select 基础规则必须按内容取宽（width: max-content; max-width: 100%）→ ' +
                '写回 100% 会把横排标签挤折行；只有 `.field > select`、`.field-row > select`、' +
                '`.select--full` 才能覆盖宽度',
            ),
          )
          break
        }
        continue
      }

      const allowed =
        selector === '.field > select' ||
        selector === '.field-row > select' ||
        selector === '.select--full'
      if (!allowed) {
        const width = widths[0]
        findings.push(
          finding(
            file,
            lineAt(text, rule.start),
            `${normalizedSelector(rule.selector)} { ${width.property}: ${width.value} }`,
            '共享样式只允许四处决定 select 宽度：基础 `select`、`.field > select`、' +
              '`.field-row > select`、`.select--full`；页面专属布局不要写进全局选择器',
          ),
        )
      }
    }
  }

  if (!baseContentWidth || !baseMaxWidth) {
    findings.push(
      finding(
        file,
        1,
        'select base width invariant',
        'app.css 缺少原生 select 的安全默认：必须同时有 `select { width: max-content; ' +
          'max-width: 100%; }`（或 fit-content），否则下拉会在全局铺满或超出容器',
      ),
    )
  }
  return findings
}

function maskSvelteNonMarkup(text) {
  let masked = text
  for (const pattern of [
    /<!--[\s\S]*?-->/g,
    /<script\b[^>]*>[\s\S]*?<\/script>/g,
    /<style\b[^>]*>[\s\S]*?<\/style>/g,
  ]) {
    masked = masked.replace(pattern, maskKeepingLines)
  }
  return masked
}

function openingTagAt(text, start) {
  let quote = ''
  let braces = 0
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== '') {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '{') braces += 1
    else if (ch === '}' && braces > 0) braces -= 1
    else if (ch === '>' && braces === 0) return text.slice(start, i + 1)
  }
  return text.slice(start)
}

function selectTags(text) {
  const masked = maskSvelteNonMarkup(text)
  const tags = []
  for (const match of masked.matchAll(/<select\b/g)) {
    const start = match.index ?? 0
    const tag = openingTagAt(text, start)
    tags.push({ start, tag })
  }
  return tags
}

function staticClassesOnTag(tag) {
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

function inlineStyleFindings(text, file) {
  const findings = []
  for (const { start, tag } of selectTags(text)) {
    const attr = /\bstyle\s*=\s*(["'])([\s\S]*?)\1/.exec(tag)
    if (attr?.[2] !== undefined) {
      const width = declarations(attr[2]).find(({ property }) => WIDTH_PROPERTIES.has(property))
      if (width !== undefined) {
        findings.push(
          finding(
            file,
            lineAt(text, start),
            `<select style> ${width.property}: ${width.value}`,
          ),
        )
        continue
      }
    }
    const directive = /\bstyle:([\w-]+)\s*=/.exec(tag)
    if (directive?.[1] !== undefined && WIDTH_PROPERTIES.has(directive[1].toLowerCase())) {
      findings.push(
        finding(
          file,
          lineAt(text, start),
          `<select style:${directive[1].toLowerCase()}>`,
        ),
      )
    }
  }
  return findings
}

export function scanComponentSource(text, file = 'Fixture.svelte') {
  const findings = []
  const selectClasses = new Set()
  for (const { tag } of selectTags(text)) {
    for (const name of staticClassesOnTag(tag)) selectClasses.add(name)
  }
  for (const match of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    const css = match[1] ?? ''
    const offset = (match.index ?? 0) + match[0].indexOf(css)
    const local = componentStyleFindings(css, file, selectClasses)
    for (const one of local) {
      one.line += lineAt(text, offset) - 1
      findings.push(one)
    }
  }
  findings.push(...inlineStyleFindings(text, file))
  return findings
}

export async function check() {
  const findings = []
  for (const root of PRODUCT_ROOTS) {
    for (const absolute of walk(join(ROOT, root))) {
      const file = relative(ROOT, absolute).split('\\').join('/')
      const text = readFileSync(absolute, 'utf8')
      if (file === SHARED_CSS) findings.push(...scanSharedCss(text, file))
      else if (file.endsWith('.svelte')) findings.push(...scanComponentSource(text, file))
      else findings.push(...strictCssFindings(text, file))
    }
  }
  return findings
}
