/**
 * `agentdeck/store-unsubscribe`：手动 `subscribe()` 必须配一个取消订阅。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（本仓库已经踩过一次同类）
 * ══════════════════════════════════════════════════════════════════
 *
 * Svelte 的自动订阅（`$store`）会随组件销毁自动解绑，**手动** `store.subscribe(fn)`
 * 不会：它返回的取消函数没人调，就永远留在那份 store 的订阅者表里。症状是
 * "切回来之后回调跑了两次""已经不存在的组件的 setState 还在被调用"——
 * 而这两件事都不报错。
 *
 * 仓库里此前出过同一个病的另一种形态（`tests/web-template-stores.test.ts` 抓的是
 * "模板里漏了 `$`，拿去当对象用"），所以这一类**看得见**比"记得"值钱。
 *
 * 判据：文件里出现 `.subscribe(` ⇒ 必须同时出现 `unsubscribe`（变量名 `unsubscribe`
 * 或调用 `.unsubscribe(`）。当前**零违规**（没有一处手写 subscribe）。
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '手动 store.subscribe() 必须保留并调用取消函数，否则组件销毁后回调还在跑',
    },
    schema: [],
    messages: {
      leaky:
        '这里手动 `subscribe(` 了 store，但整个文件里没有一句取消订阅 → 组件销毁后回调仍在那份 store 的订阅者表里' +
        '（切回来会跑两次、已销毁的组件还在被 setState）→ 接住返回值并在销毁时调用它（Svelte 的 `$store` 会自动解绑，手动的不会）',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    let firstSubscribe = null
    let hasCancel = false
    const nameOf = (callee) => {
      if (callee.type === 'MemberExpression') {
        if (callee.property.type === 'Identifier') return callee.property.name
        if (callee.property.type === 'Literal') return String(callee.property.value)
      }
      return callee.type === 'Identifier' ? callee.name : ''
    }
    return {
      CallExpression(node) {
        if (nameOf(node.callee) === 'subscribe' && firstSubscribe === null) firstSubscribe = node
      },
      Identifier(node) {
        if (node.name === 'unsubscribe' || node.name === 'unsub' || node.name === 'unsubscribers') hasCancel = true
      },
      'Program:exit'() {
        if (firstSubscribe === null) return
        /*
         * **模块顶层**的订阅是"活到进程结束"的有意写法（`theme.ts` 里
         * `effectiveTheme.subscribe(apply)` 就是它：主题一换就应用，没有"销毁"这回事）。
         * 只有写在函数/组件里的订阅才需要在销毁时取消——判据是"往上有没有函数边界"。
         */
        let inFunction = false
        for (let up = firstSubscribe.parent; up !== null && up !== undefined; up = up.parent) {
          if (
            up.type === 'FunctionDeclaration' ||
            up.type === 'FunctionExpression' ||
            up.type === 'ArrowFunctionExpression' ||
            up.type === 'MethodDefinition'
          ) {
            inFunction = true
            break
          }
          if (up.type === 'Program') break
        }
        if (!inFunction) return
        // 返回值已经被接住也算——那时取消函数在变量里，静态看不出会不会被调用，不冤枉它
        const text = sourceCode.getText(firstSubscribe.parent ?? firstSubscribe)
        const captured = /^\s*(?:const|let|var)\s/.test(text) || /^\s*return\s/.test(text)
        if (hasCancel || captured) return
        context.report({ node: firstSubscribe, messageId: 'leaky' })
      },
    }
  },
}

export default rule
