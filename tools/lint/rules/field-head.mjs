/**
 * `agentdeck/field-head`：带说明的 `.field` 必须把标签和说明排在同一行。
 *
 * 字段一旦写成「标签 → 控件 → 说明」三行，高度会被凭空拉长，页面显得松散。
 * 触发器表单第一次踩到时，四个字段都长成这个样子；后来 Workflows 又出现了同形写法。
 * 模板无法靠类型或 CSS 选择器可靠地区分“字段说明”和“控件后的状态/错误提示”，
 * 所以约定由 `.field-head` 包住标签与说明，这里负责在静态层面拦住绕过它的新写法。
 */

const STATUS_CLASSES = new Set(['bad', 'warn', 'good', 'summary-line'])

function tagName(node) {
  return node.type === 'SvelteElement' ? String(node.name?.name ?? '') : ''
}

function classTokens(node) {
  const attrs = node.startTag?.attributes ?? []
  const attr = attrs.find(
    (item) => item.type === 'SvelteAttribute' && String(item.key?.name ?? '') === 'class',
  )
  if (attr === undefined || !Array.isArray(attr.value)) return []
  if (attr.value.some((part) => part.type !== 'SvelteLiteral')) return []
  return attr.value
    .map((part) => String(part.value ?? ''))
    .join('')
    .split(/\s+/)
    .filter(Boolean)
}

function isField(node) {
  const tokens = classTokens(node)
  return tokens.includes('field') || tokens.includes('field--flush') || tokens.includes('field--compact')
}

function isDescriptionHint(node) {
  const tokens = classTokens(node)
  if (!tokens.includes('hint')) return false
  return !tokens.some((token) => STATUS_CLASSES.has(token))
}

function topLevelElements(children, out = []) {
  for (const child of children ?? []) {
    if (child.type === 'SvelteElement') {
      out.push(child)
      continue
    }
    if (child.type === 'SvelteIfBlock' || child.type === 'SvelteEachBlock') {
      topLevelElements(child.children, out)
      if (child.else?.children) topLevelElements(child.else.children, out)
    }
  }
  return out
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '带说明的 .field 必须用 .field-head 把标签和说明排在同一行，不能竖排成标签/控件/说明三行',
    },
    schema: [],
    messages: {
      threeLine:
        '这个字段把标签、控件和说明竖排成三行，页面会变松散 → 用 `<div class="field-head">` 包住 `<label>` 和 `.hint`（标签与说明同一行，控件仍在下一行）；错误或状态提示用 `.bad` / `.warn` / `.summary-line` 留在控件后面',
    },
  },
  create(context) {
    return {
      SvelteElement(node) {
        if (!isField(node)) return
        const top = topLevelElements(node.children)
        if (top.some((element) => classTokens(element).includes('field-head'))) return

        const labelIndex = top.findIndex((element) => tagName(element) === 'label')
        if (labelIndex < 0) return

        const hintIndex = top.findIndex(
          (element, index) =>
            index > labelIndex &&
            ['p', 'span'].includes(tagName(element)) &&
            isDescriptionHint(element),
        )
        if (hintIndex < 0) return

        const hasControl = top
          .slice(labelIndex + 1, hintIndex)
          .some((element) => !isDescriptionHint(element))
        if (!hasControl) return

        context.report({ node, messageId: 'threeLine' })
      },
    }
  },
}

export default rule
