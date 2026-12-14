/**
 * `agentdeck/web-command-boundary`：页面只读，写动作归领域命令。
 *
 * 每个页面自己 import `api` 时，写方法、写后刷新、刷新失败警告会逐页复制。
 * 复制三页以后，总有一页漏刷新或把刷新失败当成写失败。边界必须让页面拿不到
 * 可写 HTTP：普通读取只有 `readApi`，领域读取与写命令留在 `lib/`。
 *
 * 原始文件响应和 SSE 也需要响应头/事件流，所以由领域只读入口转交；页面不直连
 * `fetch`、`EventSource` 或其他浏览器网络构造器。
 */

const PAGE = /(?:^|\/)apps\/web\/src\/(?:views|components)\/.+\.svelte$/
const API_MODULE = /(?:^|\/)lib\/api(?:\.ts)?$/
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self'])

function normalize(filename) {
  return filename.split('\\').join('/')
}

function importedName(specifier) {
  if (specifier.type !== 'ImportSpecifier') return null
  if (specifier.imported.type === 'Identifier') return specifier.imported.name
  return String(specifier.imported.value)
}

function staticProperty(node) {
  if (node.property.type === 'Identifier' && !node.computed) return node.property.name
  if (node.property.type === 'Literal') return String(node.property.value)
  return null
}

function globalMember(node, names) {
  if (node.object.type !== 'Identifier' || !GLOBAL_OBJECTS.has(node.object.name)) return false
  return names.has(staticProperty(node))
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '页面/组件不能直接接入可写 HTTP 或浏览器网络 API：读取走 readApi/领域只读入口，写动作走 lib/<领域>.ts 的命令',
    },
    schema: [],
    messages: {
      importedWritableApi:
        '页面/组件不能导入可写请求函数 `api` → 普通读取用 `readApi`；写动作放进 `lib/<领域>.ts` 的命令，由命令负责刷新受影响资源',
      directFetch:
        '页面/组件不能直接调用 `fetch` → 普通读取用 `readApi`；原始响应用领域只读入口；写动作放进 `lib/<领域>.ts` 的命令',
      directNetwork:
        '页面/组件不能直接构造 `{{name}}` → 只读数据流放进 `lib/` 的领域只读入口，写动作放进领域命令',
    },
  },
  create(context) {
    const filename = normalize(context.filename ?? context.getFilename())
    if (!PAGE.test(filename)) return {}

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type' || !API_MODULE.test(node.source.value)) return
        for (const specifier of node.specifiers) {
          if (specifier.type === 'NamespaceImport') {
            context.report({ node: specifier, messageId: 'importedWritableApi' })
            continue
          }
          if (specifier.importKind === 'type') continue
          if (importedName(specifier) === 'api') {
            context.report({ node: specifier, messageId: 'importedWritableApi' })
          }
        }
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'fetch') {
          context.report({ node: node.callee, messageId: 'directFetch' })
          return
        }
        if (node.callee.type === 'MemberExpression' && globalMember(node.callee, new Set(['fetch']))) {
          context.report({ node: node.callee, messageId: 'directFetch' })
          return
        }
        if (
          node.callee.type === 'MemberExpression' &&
          node.callee.object.type === 'Identifier' &&
          node.callee.object.name === 'navigator' &&
          staticProperty(node.callee) === 'sendBeacon'
        ) {
          context.report({
            node: node.callee,
            messageId: 'directNetwork',
            data: { name: 'navigator.sendBeacon' },
          })
        }
      },
      NewExpression(node) {
        const names = new Set(['EventSource', 'XMLHttpRequest', 'WebSocket'])
        if (node.callee.type === 'Identifier' && names.has(node.callee.name)) {
          context.report({
            node: node.callee,
            messageId: 'directNetwork',
            data: { name: node.callee.name },
          })
          return
        }
        if (node.callee.type === 'MemberExpression' && globalMember(node.callee, names)) {
          const name = staticProperty(node.callee) ?? '浏览器网络对象'
          context.report({ node: node.callee, messageId: 'directNetwork', data: { name } })
        }
      },
    }
  },
}

export default rule
