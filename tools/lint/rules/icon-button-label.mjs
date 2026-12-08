/**
 * `agentdeck/icon-button-label`：**只有图标的按钮必须有可读名字**（`aria-label` 或 `title`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么
 * ══════════════════════════════════════════════════════════════════
 *
 * 界面上有一族 `.btn--icon`（关掉抽屉、展开、刷新…），里面只有一个 `<svg>` 或
 * `<Icon>`。**视觉上**它们靠形状表意，读屏软件那边却只剩一个"按钮"——使用者听到
 * 三个一模一样的"按钮"，完全不知道按哪个。
 *
 * 这类缺陷没有任何自动信号：布局探针量得出高度与位置，`svelte-check` 也只看类型。
 * 当前**零违规**（既有写法都给了 `aria-label` / `title`），所以这条规则的成本是
 * "以后再也不会漏"。
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '只有图标（没有文字）的按钮必须给 aria-label 或 title，否则读屏只剩一个"按钮"',
    },
    schema: [],
    messages: {
      unlabeled:
        '这个按钮里只有图标、没有文字，也没有 `aria-label` / `title` → 读屏软件只会念"按钮"，' +
        '使用者不知道按的是哪一个；给它一个能念出来的名字（与 `title` 用同一句词条）',
    },
  },
  create(context) {
    /** 子节点里有没有"看得到的东西"（文字或表达式）。 */
    const hasVisibleChild = (node) =>
      (node.children ?? []).some((child) => {
        if (child.type === 'SvelteText') return String(child.value ?? '').trim() !== ''
        return (
          child.type === 'SvelteMustacheTag' ||
          child.type === 'SvelteIfBlock' ||
          child.type === 'SvelteEachBlock' ||
          child.type === 'SvelteRawMustacheTag'
        )
      })
    /** 里子有没有图标。 */
    const hasIcon = (node) =>
      (node.children ?? []).some((child) => {
        if (child.type === 'SvelteElement') {
          return ['svg', 'img', 'Icon'].includes(String(child.name?.name ?? child.name ?? ''))
        }
        if (child.type === 'SvelteComponent') return true
        return false
      })
    return {
      SvelteElement(node) {
        const name = node.name?.name ?? node.name
        if (String(name) !== 'button') return
        const attrs = node.startTag?.attributes ?? []
        const named = attrs.some(
          (attr) =>
            attr.type === 'SvelteAttribute' &&
            ['aria-label', 'title', 'aria-labelledby'].includes(String(attr.key?.name ?? attr.key)),
        )
        if (named) return
        if (hasVisibleChild(node)) return
        if (!hasIcon(node)) return
        context.report({ loc: node.loc ?? undefined, messageId: 'unlabeled' })
      },
    }
  },
}

export default rule
