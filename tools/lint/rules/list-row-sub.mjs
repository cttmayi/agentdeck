/**
 * `agentdeck/list-row-sub`：列表副行里的元信息必须显式声明固定块或可截断文字。
 *
 * `.list-row-sub` 是 flex 行，子项默认允许收缩；徽标被压窄后，文字仍按原宽度绘制，
 * 会叠到后面的元信息上。共享 CSS 负责固定块不收缩，这条规则负责让模板里的每个
 * 直接子项都说清自己属于哪一类，避免下一处长目录、地址或时间再次漏掉 `.ellipsis`。
 */

const FIXED_CLASSES = new Set(['badge', 'entity-id', 'list-row-sub-fixed'])

function tagName(node) {
  return String(node.name?.name ?? node.name ?? '')
}

function classTokens(node) {
  const attrs = node.startTag?.attributes ?? []
  const attr = attrs.find(
    (item) => item.type === 'SvelteAttribute' && String(item.key?.name ?? '') === 'class',
  )
  if (attr === undefined || !Array.isArray(attr.value)) return []
  return attr.value
    .filter((part) => part.type === 'SvelteLiteral')
    .map((part) => String(part.value ?? ''))
    .join('')
    .split(/\s+/)
    .filter(Boolean)
}

function isListRowSub(node) {
  return classTokens(node).includes('list-row-sub')
}

function collectDirectContent(children, out = []) {
  for (const child of children ?? []) {
    if (child.type === 'SvelteElement') {
      out.push(child)
      continue
    }
    if (child.type === 'SvelteText') {
      if (String(child.value ?? '').trim() !== '') out.push(child)
      continue
    }
    if (child.type === 'SvelteMustacheTag' || child.type === 'SvelteRawMustacheTag') {
      out.push(child)
      continue
    }
    if (child.type === 'SvelteHTMLComment' || child.type === 'SvelteComment') continue
    if (Array.isArray(child.children)) {
      collectDirectContent(child.children, out)
      if (child.else?.children !== undefined) collectDirectContent(child.else.children, out)
      continue
    }
    out.push(child)
  }
  return out
}

function reportContent(context, children) {
  for (const item of collectDirectContent(children)) {
    if (item.type !== 'SvelteElement') {
      context.report({ node: item, messageId: 'rawText' })
      continue
    }

    const tokens = classTokens(item)
    if (tagName(item) === 'EntityId') continue
    if (tokens.some((token) => FIXED_CLASSES.has(token))) continue
    if (tokens.includes('ellipsis')) continue
    if (tokens.includes('list-row-sub-group')) {
      reportContent(context, item.children)
      continue
    }

    context.report({
      node: item,
      messageId: 'missingContract',
      data: {
        tag: tagName(item),
        classes: tokens.length === 0 ? '（无 class）' : `.${tokens.join('.')}`,
      },
    })
  }
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '列表副行 .list-row-sub 的直接子项必须是固定信息块、可截断文字或合法的复合分组',
    },
    schema: [],
    messages: {
      rawText:
        '列表副行里不能直接放文字：它会成为可被压窄的 flex 项并与相邻元信息重叠 → 包进 `<span class="ellipsis">…</span>`，再放徽标或短 id',
      missingContract:
        '列表副行的子项 `<{{tag}}>`（{{classes}}）没有声明收缩契约，长内容会叠到后面的元信息上 → 长文字加 `.ellipsis`；不会收缩的整块元信息加 `.list-row-sub-fixed`；需要混合排列时外层用 `.list-row-sub-group` 并让内部文字继续遵守同一规则',
    },
  },
  create(context) {
    return {
      SvelteElement(node) {
        if (isListRowSub(node)) reportContent(context, node.children)
      },
    }
  },
}

export default rule
