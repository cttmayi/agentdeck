/**
 * `agentdeck/dataset-data-prefix`：`dataset` 的键**不许带 `data-` 前缀**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 真实事故（D472）
 * ══════════════════════════════════════════════════════════════════
 *
 * `markdown-enhance.ts` 里写的是 `code.dataset['data-enhanced'] = '1'`。
 * `dataset` 的键**自动**补 `data-` 并把中划线转驼峰，于是那一行实际写出的是
 * `data-data-enhanced`——而"加工过没有"那道判据查的是 `data-enhanced`：
 *
 *   · 判据**永远不命中** ⇒ 同一块代码块被反复加工；
 *   · 症状看起来是"渲染很慢/闪烁"，**看不出**是最开始那个属性名写错了；
 *   · 2500 条判据也抓不到它（写错的属性名不会抛错，也不会改变任何返回值）。
 *
 * 正确的两种写法：
 *
 *     el.dataset.enhanced = '1'        // 驼峰，等价于 data-enhanced
 *     el.setAttribute('data-enhanced', '1')
 *
 * 读也一样：`el.dataset['data-foo']` 读的是 `data-data-foo`（恒为 `undefined`）。
 *
 * ⚠️ 这条规则只看 `dataset` 的**属性访问**，所以 `setAttribute('data-x', …)`
 *    `querySelector('[data-x]')` 这些正常写法一律不受影响。
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '`dataset` 的键会自带 `data-` 前缀：写成 `dataset[\'data-x\']` 实际是 `data-data-x`，判据永远不命中（D472）',
    },
    schema: [],
    messages: {
      computed:
        "`dataset['{{key}}']` 实际写出/读到的是 `data-{{key}}`（属性名多一层 `data-`）→ 改成 `dataset.{{camel}}` 或 `setAttribute('{{key}}', …)`",
      property:
        '`dataset.{{name}}` 里的 `data` 前缀会被再补一层（实际是 `data-data-…`）→ 去掉开头的 `data`，写成驼峰名（D472）',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        const owner = node.object
        if (owner.type !== 'MemberExpression') return
        const prop = owner.property
        if (prop.type !== 'Identifier' || prop.name !== 'dataset') return
        if (node.computed) {
          const key = node.property
          if (key.type !== 'Literal' || typeof key.value !== 'string') return
          if (!key.value.startsWith('data-')) return
          const camel = key.value
            .slice('data-'.length)
            .replace(/-([a-z0-9])/g, (_m, c) => c.toUpperCase())
          context.report({ node, messageId: 'computed', data: { key: key.value, camel } })
          return
        }
        // 点号写法：`dataset.dataFoo` —— 同样会变成 `data-data-foo`
        if (node.property.type === 'Identifier' && /^data[A-Z0-9]/.test(node.property.name)) {
          context.report({ node, messageId: 'property', data: { name: node.property.name } })
        }
      },
    }
  },
}

export default rule
