/**
 * `agentdeck/interval-cleanup`：组件里的 `setInterval` 必须能被清掉。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么只钉 `setInterval`、不钉 `setTimeout`
 * ══════════════════════════════════════════════════════════════════
 *
 * `setInterval` 不会自己停：组件被销毁（切页签、换对话）之后它**继续跑**——
 * 典型症状是"切走再回来，轮询跑了两次"，或者关掉面板之后还在请求接口。
 * 而这类缺陷在探针里看不见：探针量完就换页面，泄漏的定时器跟着页面一起没了。
 *
 * `setTimeout` 不同：一次性的，多数不用清（清不清只影响那一下的副作用）；
 * 实测仓库里有 2 个文件的 `set*` 比 `clear*` 多，逐个看都是**有意的**一次性延时。
 * 硬钉它就会变成一堆豁免注释，所以这里只钉 interval。
 *
 * 判据：`.svelte` 里出现 `setInterval(` ⇒ 同一个文件里必须出现 `clearInterval(`。
 * 当前**零违规**。
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '组件里的 setInterval 必须在销毁时清掉（clearInterval），否则切走之后还在跑',
    },
    schema: [],
    messages: {
      leaky:
        '这里开了 `setInterval`，但整个文件里没有一句 `clearInterval` → 组件销毁之后它**继续跑**' +
        '（切页签再回来会变成两路轮询、关掉面板还在请求接口）→ 在 `onDestroy`（或对应状态变化时）清掉它',
    },
  },
  create(context) {
    const filename = String(context.filename ?? context.getFilename())
    if (!filename.endsWith('.svelte')) return {}
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    let hasClear = false
    let firstInterval = null
    const isClear = (node) => {
      const callee = node.callee
      const name =
        callee.type === 'Identifier'
          ? callee.name
          : callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
            ? callee.property.name
            : ''
      return name === 'clearInterval'
    }
    const isInterval = (node) => {
      const callee = node.callee
      const name =
        callee.type === 'Identifier'
          ? callee.name
          : callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
            ? callee.property.name
            : ''
      return name === 'setInterval'
    }
    void sourceCode
    return {
      CallExpression(node) {
        if (isClear(node)) hasClear = true
        else if (isInterval(node) && firstInterval === null) firstInterval = node
      },
      'Program:exit'() {
        if (firstInterval === null || hasClear) return
        context.report({ node: firstInterval, messageId: 'leaky' })
      },
    }
  },
}

export default rule
