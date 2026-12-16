/**
 * `agentdeck/portable-command`：scripts 里的外部命令必须走跨平台执行入口。
 *
 * Windows 上 `pnpm` / `npm` 是 `.cmd` 垫片，直接 `execFileSync('pnpm', ...)` 会因为
 * Node 不能无 shell 执行 `.cmd` 而失败；macOS/Linux 上却完全正常。仓库已经两次在
 * 安装/打包脚本里踩到这一类问题（4aee2156 及其修复），所以把「只能经
 * scripts/run-command.mjs」做成静态约束，而不是再写一条靠人记住的说明。
 */

function normalize(filename) {
  return filename.split('\\').join('/')
}

function scriptPath(filename) {
  const normalized = normalize(filename)
  const marker = normalized.lastIndexOf('/scripts/')
  const relative = marker !== -1 ? normalized.slice(marker + 1) : normalized.startsWith('scripts/') ? normalized : null
  if (relative === null) return null
  if (!/\.(?:mjs|js|cjs)$/.test(relative)) return null
  if (/\.test\.(?:mjs|js|cjs)$/.test(relative)) return null
  return relative
}

function moduleName(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? null
  return null
}

function isChildProcessModule(node) {
  const name = moduleName(node)
  return name === 'node:child_process' || name === 'child_process'
}

function isMemberCall(node, objectName, propertyName) {
  if (node?.type !== 'MemberExpression' || node.computed) return false
  return (
    node.object.type === 'Identifier' &&
    node.object.name === objectName &&
    node.property.type === 'Identifier' &&
    node.property.name === propertyName
  )
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'scripts 里的外部命令必须使用 scripts/run-command.mjs；Windows 上 pnpm/npm/.bin 是 .cmd 垫片，裸 child_process 会失败',
    },
    schema: [],
    messages: {
      rawChildProcess:
        'scripts 里不能直接加载 `node:child_process` → 外部命令改用 `scripts/run-command.mjs` 的 `runCommand()` / `spawnCommandSync()` / `spawnCommand()`。' +
        'Windows 上 pnpm/npm/.bin 是 .cmd 垫片，Node 不能无 shell 直接执行它们；macOS 上通过、Windows 上失败正来自这里。',
    },
  },
  create(context) {
    const file = scriptPath(context.filename ?? context.getFilename())
    if (file === null || file === 'scripts/run-command.mjs') return {}

    const report = (node) => context.report({ node, messageId: 'rawChildProcess' })

    return {
      ImportDeclaration(node) {
        if (isChildProcessModule(node.source)) report(node.source)
      },
      ImportExpression(node) {
        if (isChildProcessModule(node.source)) report(node.source)
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require' && isChildProcessModule(node.arguments[0])) {
          report(node.arguments[0])
          return
        }
        if (isMemberCall(node.callee, 'process', 'getBuiltinModule') && isChildProcessModule(node.arguments[0])) {
          report(node.arguments[0])
        }
      },
    }
  },
}

export default rule
