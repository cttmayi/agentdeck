/**
 * `agentdeck/button-type`：每个 `<button>` 都要**显式写 `type`**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（默认值是 `submit`，而它只在一个地方咬人）
 * ══════════════════════════════════════════════════════════════════
 *
 * HTML 规范里 `<button>` 的默认 `type` 是 **`submit`**。写在 `<form>` 里的按钮一旦
 * 忘了写 `type`，点它就是**提交表单**——而写它的人心里想的是"一个普通动作按钮"。
 *
 * 本仓库有真实的受害面：新建智能体/任务是一整页 `<form>`（`AgentForm.svelte`、
 * `NewTaskForm.svelte`），里面那些"复制/取消/设为默认/加一条记忆"的按钮都长在表单里。
 * 漏一个 `type="button"` 的症状是：点一下页面刷新、半张表单被提交、可能多出一条记录——
 * 而 `svelte-check` 与布局探针都看不见（它们不点那个按钮）。
 *
 * 当前仓库**零违规**（写按钮的人都顺手写了 `type`），所以这条规则的成本是"以后也不会漏"。
 * 判据允许 `{...rest}` 展开（type 可能在展开里，静态判不出来，不冤枉）。
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '`<button>` 必须显式写 type：默认值是 submit，写在表单里点一下就会提交整张表单',
    },
    schema: [],
    messages: {
      missingType:
        '这个 `<button>` 没写 `type` → 默认是 **submit**：它一旦长在 `<form>` 里，点一下就是提交整张表单' +
        '（表单刷新、可能多出一条记录），而人以为那只是个普通按钮 → 写清 `type="button"`（动作）或 `type="submit"`（提交）',
    },
  },
  create(context) {
    return {
      SvelteElement(node) {
        const name = node.name?.name ?? node.name
        if (String(name) !== 'button') return
        const attrs = node.startTag?.attributes ?? []
        const declared = attrs.some((attr) => {
          // `{...rest}` 展开：type 可能在里面，静态判不出来 ⇒ 放行
          if (attr.type === 'SvelteSpreadAttribute' || attr.type === 'SpreadElement') return true
          if (attr.type !== 'SvelteAttribute') return false
          const key = String(attr.key?.name ?? attr.key ?? '')
          return key === 'type'
        })
        if (declared) return
        context.report({ loc: node.loc ?? undefined, messageId: 'missingType' })
      },
    }
  },
}

export default rule
