/**
 * `agentdeck/path-containment`：目录边界判断必须使用独立包的统一实现。
 *
 * 同一个错误已经出现在五个模块里：各写一份 `relative(root, target)` 再按 `/`
 * 或前缀判断，macOS/Linux 全绿，Windows 才暴露分隔符与盘符差异。重复实现会被
 * 逐个修正，也会再次分叉；目录边界只能由 `@agentdeck/path-containment` 的
 * `isPathWithinDirectory()` / `isStrictPathWithinDirectory()` /
 * `relativeInsideDirectory()` 决定。
 */

function normalize(filename) {
  return filename.split('\\').join('/')
}

function productSource(filename) {
  return /(?:^|\/)(?:apps|packages)\/.+\.(?:ts|mts|js|mjs|cjs)$/.test(filename)
}

function exempt(filename) {
  return (
    /\.test\.(?:ts|mts|js|mjs|cjs)$/.test(filename) ||
    filename.includes('/testing/') ||
    filename.endsWith('packages/path-containment/src/index.ts') ||
    filename.endsWith('packages/path-containment/src/index.test.ts')
  )
}

function unwrap(node) {
  let current = node
  while (
    current?.type === 'ChainExpression' ||
    current?.type === 'TSAsExpression' ||
    current?.type === 'TSTypeAssertion' ||
    current?.type === 'TSNonNullExpression'
  ) {
    current = current.expression
  }
  return current
}

function staticProperty(node) {
  if (node?.type !== 'MemberExpression') return null
  if (node.property.type === 'Identifier' && !node.computed) return node.property.name
  if (node.property.type === 'Literal') return String(node.property.value)
  return null
}

function staticPrefix(node) {
  const current = unwrap(node)
  if (current?.type === 'Literal' && typeof current.value === 'string') return current.value
  if (current?.type === 'TemplateLiteral') return current.quasis[0]?.value.cooked ?? null
  return null
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '目录边界判断只能使用 @agentdeck/path-containment；禁止手写 relative(...).startsWith("..")',
    },
    schema: [],
    messages: {
      manualContainment:
        '不要手写 `relative(...).startsWith("..")` 判断目录边界——`/` 与 `\\` 在 Windows/POSIX 不同，同一份实现已经在多个模块里漏过。' +
        '改用 `@agentdeck/path-containment` 的 `isPathWithinDirectory()` / `isStrictPathWithinDirectory()` / `relativeInsideDirectory()`。',
    },
  },
  create(context) {
    const filename = normalize(context.filename ?? context.getFilename())
    if (!productSource(filename) || exempt(filename)) return {}

    const relativeCalls = new Set()
    const pathNamespaces = new Set()
    const relativeResults = new Set()

    const isRelativeCall = (node) => {
      const current = unwrap(node)
      if (current?.type !== 'CallExpression') return false
      if (current.callee.type === 'Identifier' && relativeCalls.has(current.callee.name)) return true
      return (
        current.callee.type === 'MemberExpression' &&
        current.callee.object.type === 'Identifier' &&
        pathNamespaces.has(current.callee.object.name) &&
        staticProperty(current.callee) === 'relative'
      )
    }

    const isRelativeResult = (node) => {
      const current = unwrap(node)
      if (isRelativeCall(current)) return true
      return current?.type === 'Identifier' && relativeResults.has(current.name)
    }

    const report = (node) => context.report({ node, messageId: 'manualContainment' })

    return {
      Program(node) {
        for (const statement of node.body) {
          if (statement.type !== 'ImportDeclaration') continue
          if (statement.source.value !== 'node:path' && statement.source.value !== 'path') continue
          for (const specifier of statement.specifiers) {
            if (
              specifier.type === 'ImportNamespaceSpecifier' ||
              specifier.type === 'ImportDefaultSpecifier'
            ) {
              pathNamespaces.add(specifier.local.name)
            } else if (
              specifier.type === 'ImportSpecifier' &&
              (specifier.imported.type === 'Identifier'
                ? specifier.imported.name
                : String(specifier.imported.value)) === 'relative'
            ) {
              relativeCalls.add(specifier.local.name)
            }
          }
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && isRelativeCall(node.init)) relativeResults.add(node.id.name)
      },
      CallExpression(node) {
        if (node.callee.type !== 'MemberExpression' || staticProperty(node.callee) !== 'startsWith') return
        if (!isRelativeResult(node.callee.object)) return
        const prefix = staticPrefix(node.arguments[0])
        if (prefix?.startsWith('..') === true) report(node)
      },
      BinaryExpression(node) {
        if (!['===', '!==', '==', '!='].includes(node.operator)) return
        const leftLiteral = staticPrefix(node.left)
        const rightLiteral = staticPrefix(node.right)
        const comparesParent =
          (isRelativeResult(node.left) && rightLiteral === '..') ||
          (isRelativeResult(node.right) && leftLiteral === '..')
        if (comparesParent) report(node)
      },
    }
  },
}

export default rule
