/**
 * 并排字段只能走全局 `.pair-field`。
 *
 * 同一条两列字段栅格已经在智能体表单和触发器表单里反复长出多份；每份自己的
 * `grid-template-columns`、`align-items` 和控件高度最后都会分叉。共享规则负责
 * 等宽两列、等高、窄屏退化和 PromptField 拉伸，组件只负责给出字段。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const PRODUCT_ROOTS = ['apps', 'packages']
const SHARED_CSS = 'packages/ui/src/styles/app.css'
const SKIP_DIRS = new Set(['node_modules', 'dist', '.cache', '.git', 'coverage'])
const RULE = 'agentdeck/pair-field'

const MESSAGE =
  '成对字段的两列排法只归全局 `.pair-field`：不要复制 `grid-template-columns`，也不要让页面局部类各自定高 → ' +
  '在外层元素上加 `class="pair-field"`，每个字段保留 `.field`，删掉这里的局部栅格覆盖'

const PAIR_CLASSES = new Set(['pair-field', 'field-pair', 'template-pair', 'form-grid'])
const FIELD_LIKE_CLASSES = new Set(['field', 'cell'])
const GENERIC_CONTAINER_CLASSES = new Set(['card', 'field', 'cell'])
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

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
      stack.push({
        selector,
        selectorStart: preludeStart + Math.max(lead, 0),
        bodyStart: i + 1,
        atRules: stack.filter((frame) => frame.selector.startsWith('@')).map((frame) => frame.selector),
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
          atRules: frame.atRules,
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

function selectorCompounds(selector) {
  const parts = []
  let current = ''
  let depth = 0
  let quote = ''
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]
    if (quote !== '') {
      if (ch === '\\') {
        current += ch
        current += selector[i + 1] ?? ''
        i += 1
      } else {
        current += ch
        if (ch === quote) quote = ''
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    if (depth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) {
      if (current.trim() !== '') parts.push(current.trim())
      current = ''
      continue
    }
    current += ch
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

function topLevelTokens(value) {
  const out = []
  let current = ''
  let depth = 0
  for (const ch of value) {
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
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

function compact(value) {
  return value
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ',')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim()
}

function twoColumnValue(value) {
  const normalized = compact(value)
  if (/^repeat\(\s*2\s*,/i.test(normalized)) return true
  const tokens = topLevelTokens(normalized)
  if (tokens.length !== 2) return false
  return tokens.every((token) => /^(?:[\d.]+(?:fr|%|px|rem|em|vw|vh|ch)|auto|minmax\(|fit-content\(|min-content|max-content)/i.test(token))
}

function equalTwoColumnValue(value) {
  const normalized = compact(value)
  if (/^repeat\(\s*2\s*,/i.test(normalized)) return true
  const tokens = topLevelTokens(normalized)
  return tokens.length === 2 && tokens[0] === tokens[1]
}

function oneColumnValue(value) {
  const normalized = compact(value)
  if (twoColumnValue(normalized) || normalized === 'none') return false
  return topLevelTokens(normalized).length === 1
}

function twoColumnDeclaration(rule) {
  return declarations(rule.body).find(
    ({ property, value }) => property === 'grid-template-columns' && twoColumnValue(value),
  )
}

function classNames(selector) {
  return new Set([...selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((match) => match[1]).filter(Boolean))
}

function targetsPairField(selector, fieldContainerClasses) {
  const classes = [...classNames(selector)]
  if (classes.some((name) => fieldContainerClasses.has(name))) return true
  if (classes.some((name) => PAIR_CLASSES.has(name))) return true
  return />\s*(?:\.field\b|:global\([^)]*\.field[^)]*\))/.test(selector)
}

function targetsPairContainer(selector, pairOverrideClasses) {
  const parts = selectorCompounds(selector)
  if (parts.length === 0) return false
  const classes = classNames(parts[parts.length - 1] ?? '')
  return [...classes].some((name) => pairOverrideClasses.has(name))
}

function hasPairAncestor(selector, pairOverrideClasses) {
  const parts = selectorCompounds(selector)
  if (parts.length < 2) return false
  const classes = classNames(parts.slice(0, -1).join(' '))
  return [...classes].some((name) => pairOverrideClasses.has(name))
}

function targetKind(selector) {
  const parts = selectorCompounds(selector)
  const last = parts[parts.length - 1] ?? ''
  const classes = classNames(last)
  if (classes.has('field-prompt')) return 'prompt'
  if (/(^|[^\w-])textarea(?![\w-])/i.test(last)) return 'textarea'
  if (classes.has('field') || classes.has('cell')) return 'field'
  return null
}

function isResponsiveRule(rule) {
  return rule.atRules.some((atRule) => /^@(?:media|container)\b/i.test(atRule))
}

function breaksSetHeight(value) {
  return !['auto', 'none', 'initial', 'unset', '100%'].includes(value)
}

function flexGrowValue(declarationList) {
  const relevant = declarationList.filter(
    ({ property }) => property === 'flex' || property === 'flex-grow',
  )
  if (relevant.length === 0) return null
  const last = relevant[relevant.length - 1]
  if (last?.property === 'flex-grow') return Number.parseFloat(last.value)
  if (last?.value === 'none') return 0
  return Number.parseFloat(last?.value ?? '')
}

function finding(file, line, snippet, message = MESSAGE) {
  return { rule: RULE, file, line, snippet, message }
}

function normalizedSelector(selector) {
  return selector.replace(/\s+/g, ' ').trim()
}

function maskNonMarkup(text) {
  const mask = (match) => maskKeepingLines(match)
  return text
    .replace(/<!--[\s\S]*?-->/g, mask)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, mask)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, mask)
}

function tagEnd(text, start) {
  let quote = ''
  let braces = 0
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== '') {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') {
      braces += 1
      continue
    }
    if (ch === '}' && braces > 0) {
      braces -= 1
      continue
    }
    if (ch === '>' && braces === 0) return i
  }
  return text.length - 1
}

function skipBraces(text, start) {
  let depth = 0
  let quote = ''
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== '') {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return text.length - 1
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

function staticAttribute(tag, name) {
  const attr = new RegExp(`\\b${name}\\s*=\\s*(['"])([\\s\\S]*?)\\1`).exec(tag)
  return attr?.[2] ?? null
}

function markupNodes(text) {
  const source = maskNonMarkup(text)
  const nodes = []
  const stack = []
  let i = 0

  while (i < source.length) {
    const ch = source[i]
    if (ch === '{') {
      i = skipBraces(source, i) + 1
      continue
    }
    if (ch !== '<') {
      i += 1
      continue
    }
    if (source.startsWith('</', i)) {
      const end = source.indexOf('>', i + 2)
      if (end === -1) break
      const name = /^<\/([A-Za-z][\w:-]*)/.exec(source.slice(i, end + 1))?.[1]?.toLowerCase()
      if (name !== undefined) {
        for (let k = stack.length - 1; k >= 0; k -= 1) {
          if (stack[k].name === name) {
            stack.length = k
            break
          }
        }
      }
      i = end + 1
      continue
    }
    const nameMatch = /^<([A-Za-z][\w:-]*)/.exec(source.slice(i))
    if (nameMatch?.[1] === undefined) {
      i += 1
      continue
    }
    const end = tagEnd(source, i)
    const raw = source.slice(i, end + 1)
    const name = nameMatch[1].toLowerCase()
    const node = {
      name,
      classes: staticClasses(raw),
      style: staticAttribute(raw, 'style'),
      start: i,
      directChildren: 0,
      directFields: 0,
    }
    const parent = stack[stack.length - 1]
    if (parent !== undefined) parent.directChildren += 1
    if (
      parent !== undefined &&
      [...node.classes].some((name) => FIELD_LIKE_CLASSES.has(name))
    ) {
      parent.directFields += 1
    }
    nodes.push(node)
    const selfClosing = /\/\s*>$/.test(raw) || VOID_TAGS.has(name)
    if (!selfClosing) stack.push(node)
    i = end + 1
  }
  return nodes
}

function componentStyleFindings(text, file, fieldContainerClasses, pairOverrideClasses) {
  const findings = []
  for (const match of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    const css = match[1] ?? ''
    const offset = (match.index ?? 0) + match[0].indexOf(css)
    for (const rule of cssRules(css)) {
      const columns = twoColumnDeclaration(rule)
      const decls = declarations(rule.body)
      for (const selector of selectorParts(rule.selector)) {
        if (columns !== undefined && targetsPairField(selector, fieldContainerClasses)) {
          findings.push(
            finding(
              file,
              lineAt(text, offset + rule.start),
              `${normalizedSelector(selector)} { ${columns.property}: ${columns.value} }`,
            ),
          )
        }
        findings.push(
          ...componentOverrideFindings(
            text,
            offset + rule.start,
            file,
            rule,
            selector,
            decls,
            pairOverrideClasses,
          ),
        )
      }
    }
  }
  return findings
}

function componentOverrideFindings(
  text,
  start,
  file,
  rule,
  selector,
  decls,
  pairOverrideClasses,
) {
  const findings = []
  const normalized = normalizedSelector(selector)
  const line = lineAt(text, start)
  if (targetsPairContainer(selector, pairOverrideClasses)) {
    for (const declaration of decls) {
      if (
        declaration.property === 'display' &&
        ['flex', 'inline-flex'].includes(declaration.value)
      ) {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { display: ${declaration.value} }`,
            '并排字段不能另写 flex 两列：共享 `.pair-field` 统一两列、等宽、等高和窄屏退化 → 删除这个局部布局规则',
          ),
        )
      }
      if (declaration.property === 'align-items' && declaration.value !== 'stretch') {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { align-items: ${declaration.value} }`,
            '并排字段必须由共享 `.pair-field` 拉伸为同高 → 删除局部的 `align-items`，不要用 `start` 破坏等高',
          ),
        )
      }
      if (['gap', 'row-gap', 'column-gap'].includes(declaration.property)) {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { ${declaration.property}: ${declaration.value} }`,
            '并排字段的间距只归共享 `.pair-field` → 删除局部的 `gap`，不要按页面另定一套',
          ),
        )
      }
      if (declaration.property === 'grid-template' && declaration.value !== 'none') {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { grid-template: ${declaration.value} }`,
            '并排字段的栅格只归共享 `.pair-field` → 删除局部的 `grid-template`',
          ),
        )
      }
      if (declaration.property === 'grid-template-columns') {
        if (twoColumnValue(declaration.value)) continue
        if (isResponsiveRule(rule) && oneColumnValue(declaration.value)) continue
        findings.push(
          finding(
            file,
            line,
            `${normalized} { grid-template-columns: ${declaration.value} }`,
            '列数和窄屏单列由共享 `.pair-field` 统一管理 → 只在窄屏容器查询里允许写 `grid-template-columns: 1fr`',
          ),
        )
      }
    }
  }

  if (!hasPairAncestor(selector, pairOverrideClasses)) return findings
  const kind = targetKind(selector)
  if (kind === null) return findings
  const grow = flexGrowValue(decls)
  for (const declaration of decls) {
    if (kind === 'field') {
      if (declaration.property === 'align-self' && declaration.value !== 'stretch') {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { align-self: ${declaration.value} }`,
            '并排字段要共享同一行高 → 删除局部的 `align-self`，让 `.pair-field` 拉伸两列',
          ),
        )
      }
      if (
        declaration.property === 'display' &&
        !['flex', 'inline-flex'].includes(declaration.value)
      ) {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { display: ${declaration.value} }`,
            '并排字段要保持可拉伸的纵向 flex → 保留共享 `.field` 规则，不要改成非 flex 容器',
          ),
        )
      }
      if (declaration.property === 'flex-direction' && declaration.value !== 'column') {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { flex-direction: ${declaration.value} }`,
            '并排字段要保持纵向 flex → 不要在字段上改成横向排列',
          ),
        )
      }
      if (
        (declaration.property === 'height' || declaration.property === 'max-height') &&
        breaksSetHeight(declaration.value)
      ) {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { ${declaration.property}: ${declaration.value} }`,
            '并排字段的高度由同一行内容拉伸决定 → 删除局部 `height` / `max-height`，让两列等高',
          ),
        )
      }
    }
    if (kind === 'prompt') {
      if (declaration.property === 'display' && declaration.value !== 'flex') {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { display: ${declaration.value} }`,
            '并排 PromptField 要用 flex 填满字段 → 保留共享 `.field-prompt` 的 `display: flex`',
          ),
        )
      }
      if (
        (declaration.property === 'height' || declaration.property === 'max-height') &&
        breaksSetHeight(declaration.value)
      ) {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { ${declaration.property}: ${declaration.value} }`,
            '并排 PromptField 的高度要跟随字段拉伸 → 删除局部 `height` / `max-height`',
          ),
        )
      }
    }
    if (kind === 'textarea') {
      if (
        declaration.property === 'height' &&
        !['auto', '100%', 'initial', 'unset'].includes(declaration.value)
      ) {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { height: ${declaration.value} }`,
            '并排 PromptField 的 textarea 要填满字段高度 → 删除固定 `height`，保留 `height: auto` 与 `flex: 1 1 auto`',
          ),
        )
      }
      if (declaration.property === 'max-height' && breaksSetHeight(declaration.value)) {
        findings.push(
          finding(
            file,
            line,
            `${normalized} { max-height: ${declaration.value} }`,
            '并排 PromptField 的 textarea 不能被局部高度上限截短 → 删除局部 `max-height`',
          ),
        )
      }
    }
  }
  if ((kind === 'prompt' || kind === 'textarea') && grow !== null && grow <= 0) {
    findings.push(
      finding(
        file,
        line,
        `${normalized} { flex: … }`,
        '并排 PromptField 的控件必须可拉伸 → 保留 `flex: 1 1 auto`，不要取消增长',
      ),
    )
  }
  return findings
}

function inlineStyleFindings(text, nodes, file) {
  const findings = []
  for (const node of nodes) {
    if (node.style === null || node.directFields < 2) continue
    const columns = declarations(node.style).find(
      ({ property, value }) => property === 'grid-template-columns' && twoColumnValue(value),
    )
    if (columns === undefined) continue
    findings.push(
      finding(
        file,
        lineAt(text, node.start),
        `<style> ${columns.property}: ${columns.value}`,
      ),
    )
  }
  return findings
}

function strictCssFindings(text, file) {
  const findings = []
  for (const rule of cssRules(text)) {
    const columns = twoColumnDeclaration(rule)
    if (columns === undefined) continue
    const matching = selectorParts(rule.selector).find((selector) => targetsPairField(selector, new Set()))
    if (matching === undefined) continue
    findings.push(
      finding(
        file,
        lineAt(text, rule.start),
        `${normalizedSelector(matching)} { ${columns.property}: ${columns.value} }`,
      ),
    )
  }
  return findings
}

function exactSelector(selector) {
  return normalizedSelector(selector).replace(/\s*>\s*/g, ' > ')
}

function hasFlexGrow(declarationList) {
  const grow = declarationList.find(({ property }) => property === 'flex-grow')
  if (grow !== undefined) return Number.parseFloat(grow.value) > 0
  const flex = declarationList.find(({ property }) => property === 'flex')
  if (flex === undefined) return false
  return flex.value !== 'none' && Number.parseFloat(flex.value) > 0
}

export function scanSharedCss(text, file = SHARED_CSS) {
  const findings = []
  let baseTwoColumns = false
  let baseLine = 1
  let responsiveCollapse = false
  let onlyChildFills = false
  let fieldFlexColumn = false
  let promptFlexes = false
  let promptTextareaFlexes = false

  for (const rule of cssRules(text)) {
    const decls = declarations(rule.body)
    for (const selector of selectorParts(rule.selector)) {
      const normalized = exactSelector(selector)
      if (normalized === '.pair-field') {
        const display = decls.find(({ property }) => property === 'display')?.value
        if (display !== undefined && display !== 'grid' && display !== 'inline-grid') {
          findings.push(
            finding(
              file,
              lineAt(text, rule.start),
              '.pair-field { display: … }',
              '共享 `.pair-field` 必须是两列 grid → 保留 `display: grid` 与 `grid-template-columns: repeat(2, minmax(0, 1fr))`',
            ),
          )
        }
        const columns = decls.find(({ property }) => property === 'grid-template-columns')
        if (columns !== undefined) {
          if (twoColumnValue(columns.value)) {
            if (equalTwoColumnValue(columns.value)) {
              baseTwoColumns = true
              baseLine = lineAt(text, rule.start)
            }
          } else if (
            oneColumnValue(columns.value) &&
            rule.atRules.some((at) => /^@media\b/i.test(at))
          ) {
            responsiveCollapse = true
          }
        }
        const align = decls.find(({ property }) => property === 'align-items')
        if (align !== undefined && align.value !== 'stretch') {
          findings.push(
            finding(
              file,
              lineAt(text, rule.start),
              `.pair-field { align-items: ${align.value} }`,
              '共享 `.pair-field` 不能顶对齐：并排字段必须同高 → 使用 `align-items: stretch`，让两个 `.field` 共享行高',
            ),
          )
        }
      }

      if (normalized === '.pair-field > :only-child') {
        const span = decls.find(({ property }) => property === 'grid-column')
        if (span?.value.replace(/\s+/g, ' ').trim() === '1 / -1') onlyChildFills = true
      }
      if (normalized === '.pair-field > .field') {
        const display = decls.find(({ property }) => property === 'display')?.value
        const direction = decls.find(({ property }) => property === 'flex-direction')?.value
        if (display === 'flex' && direction === 'column') fieldFlexColumn = true
      }
      if (normalized === '.pair-field > .field > .field-prompt') {
        const display = decls.find(({ property }) => property === 'display')?.value
        if (display === 'flex' && hasFlexGrow(decls)) promptFlexes = true
      }
      if (normalized === '.pair-field > .field > .field-prompt > textarea') {
        const height = decls.find(({ property }) => property === 'height')?.value
        if ((height === 'auto' || height === '100%') && hasFlexGrow(decls)) promptTextareaFlexes = true
      }
    }
  }

  if (!baseTwoColumns) {
    findings.push(
      finding(
        file,
        baseLine,
        '.pair-field',
        '共享 `.pair-field` 必须保留两列等宽栅格 → `grid-template-columns: repeat(2, minmax(0, 1fr))`',
      ),
    )
  }
  if (!responsiveCollapse) {
    findings.push(
      finding(
        file,
        baseLine,
        '@media .pair-field',
        '共享 `.pair-field` 必须在窄屏退成单列 → `@media (width < 60rem) { .pair-field { grid-template-columns: 1fr; } }`',
      ),
    )
  }
  if (!onlyChildFills) {
    findings.push(
      finding(
        file,
        baseLine,
        '.pair-field > :only-child',
        '`.pair-field` 只有一个字段时必须占满整行 → 补 `.pair-field > :only-child { grid-column: 1 / -1; }`，条件分支才不会留下半格空洞',
      ),
    )
  }
  if (!fieldFlexColumn) {
    findings.push(
      finding(
        file,
        baseLine,
        '.pair-field > .field',
        '`.pair-field` 的直接字段必须作为可拉伸列 → 补 `.pair-field > .field { display: flex; flex-direction: column; min-width: 0; }`',
      ),
    )
  }
  if (!promptFlexes || !promptTextareaFlexes) {
    findings.push(
      finding(
        file,
        baseLine,
        '.pair-field .field-prompt',
        '并排的 PromptField 要等高 → `.field-prompt` 必须 `flex: 1 1 auto`，内部 `textarea` 必须 `height: auto` 且 `flex: 1 1 auto` 填满剩余高度',
      ),
    )
  }
  return findings
}

export function scanComponentSource(text, file = 'Fixture.svelte') {
  const nodes = markupNodes(text)
  const fieldContainerClasses = new Set()
  const pairOverrideClasses = new Set(PAIR_CLASSES)
  for (const node of nodes) {
    if (node.directFields < 2) continue
    const isPairNode =
      node.classes.has('pair-field') ||
      (node.directFields === 2 && node.directChildren === 2)
    for (const name of node.classes) {
      if (GENERIC_CONTAINER_CLASSES.has(name)) continue
      fieldContainerClasses.add(name)
      if (isPairNode) pairOverrideClasses.add(name)
    }
  }
  return [
    ...componentStyleFindings(text, file, fieldContainerClasses, pairOverrideClasses),
    ...inlineStyleFindings(text, nodes, file),
  ]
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
