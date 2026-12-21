/**
 * `agentdeck/path-input-boundary`：外部路径只能经 `apps/daemon/src/path-input.ts` 解释。
 *
 * 同一个 Windows 路径错误已经出现四次：
 *
 *   · D482：模型写 `scripts\\tts.py`，聊天里的反斜杠路径不可点；
 *   · D484：模型写 `C:\\Users\\…\\a.md`，全路径不可打开；
 *   · D506：`~/.claude/…` 被另一个入口当成相对路径；
 *   · D545：前端已认得 `/C:/…`、`\\C:\\…`，daemon 却直接 `win32.resolve()`，
 *     拼出 `D:\\C:\\…`，文件自然找不到。
 *
 * 根因不是某一次漏写 `replace`，而是每个入口各自解释“什么是绝对路径、`~` 去哪、
 * 盘符前缀怎么处理”。结构上把解释收进 `path-input.ts`；这条规则拦住绕过结构的旧形状。
 */

const DAEMON_SOURCE = /(?:^|\/)apps\/daemon\/src\/.+\.ts$/
const PATH_INPUT_HOME = 'apps/daemon/src/path-input.ts'

/** 这些函数已经完成外部路径归一；一旦结果由它们产生，后续 node:path 运算就是内部计算。 */
const SANITIZERS = new Set([
  'normalizePathInput',
  'normalizeUserPathInput',
  'expandHomePathInput',
  'isAbsolutePathInput',
  'resolvePathInput',
  'resolveUserPath',
  'resolveReadablePath',
  'resolveWorkFilePath',
])

/** 直接从外部输入接过来的常见变量名；参数没有初始化器时也按未归一处理。 */
const RAW_INPUT_NAMES = new Set([
  'raw',
  'asked',
  'trimmed',
  'input',
  'pathInput',
  'inputPath',
  'dirInput',
  'fileInput',
  'rawPath',
  'rawDir',
  'rawRoot',
  'archivePathInput',
  'requestedPath',
  'requestedDir',
  'configuredRoot',
])

/** 请求/配置对象里直接进入路径运算的字段。 */
const RAW_PROPERTIES = new Set(['path', 'root', 'cwd', 'workDir', 'archivePath'])

const RAW_OBJECT_NAMES = new Set([
  'input',
  'raw',
  'request',
  'req',
  'body',
  'params',
  'payload',
  'source',
  'collector',
  'config',
  'settings',
  'options',
  'args',
])

function normalize(filename) {
  return filename.split('\\').join('/')
}

function staticProperty(node) {
  if (node?.type !== 'MemberExpression') return null
  if (node.property.type === 'Identifier' && !node.computed) return node.property.name
  if (node.property.type === 'Literal') return String(node.property.value)
  return null
}

function isNodePathModule(node) {
  if (node?.type !== 'Literal') return false
  return node.value === 'node:path' || node.value === 'path'
}

function importedName(specifier) {
  if (specifier.type !== 'ImportSpecifier') return null
  return specifier.imported.type === 'Identifier'
    ? specifier.imported.name
    : String(specifier.imported.value)
}

function findVariable(scope, name) {
  for (let current = scope; current !== null; current = current.upper) {
    const found = current.variables.find((variable) => variable.name === name)
    if (found !== undefined) return found
  }
  return null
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

function argumentExpression(node) {
  return node?.type === 'SpreadElement' ? node.argument : node
}

function rootIdentifier(node) {
  let current = unwrap(node)
  while (current?.type === 'MemberExpression') current = unwrap(current.object)
  return current?.type === 'Identifier' ? current.name : null
}

function isSanitizerCall(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    SANITIZERS.has(node.callee.name)
  )
}

function isUntrustedPathExpression(node, context, seen = new Set()) {
  const current = unwrap(node)
  if (current === null || current === undefined) return false

  if (current.type === 'Identifier') {
    if (seen.has(current.name)) return false
    const variable = findVariable(context.sourceCode.getScope(current), current.name)
    if (variable === null) return RAW_INPUT_NAMES.has(current.name)
    for (const definition of variable.defs) {
      if (definition.type === 'Variable' && definition.node?.init) {
        const nextSeen = new Set(seen)
        nextSeen.add(current.name)
        return isUntrustedPathExpression(definition.node.init, context, nextSeen)
      }
    }
    return RAW_INPUT_NAMES.has(current.name)
  }

  if (current.type === 'MemberExpression') {
    const property = staticProperty(current)
    const owner = rootIdentifier(current.object)
    return RAW_PROPERTIES.has(property) && owner !== null && RAW_OBJECT_NAMES.has(owner)
  }

  if (current.type === 'CallExpression') {
    if (isSanitizerCall(current)) return false
    if (current.callee.type === 'MemberExpression') {
      const property = staticProperty(current.callee)
      if (property === 'trim' || property === 'trimStart' || property === 'trimEnd') {
        return isUntrustedPathExpression(current.callee.object, context, seen)
      }
      if (property === 'get') return true
    }
    return current.arguments.some((argument) =>
      isUntrustedPathExpression(argumentExpression(argument), context, seen),
    )
  }

  if (current.type === 'LogicalExpression') {
    return (
      isUntrustedPathExpression(current.left, context, seen) ||
      isUntrustedPathExpression(current.right, context, seen)
    )
  }

  if (current.type === 'ConditionalExpression') {
    return (
      isUntrustedPathExpression(current.consequent, context, seen) ||
      isUntrustedPathExpression(current.alternate, context, seen)
    )
  }

  if (current.type === 'TemplateLiteral') {
    return current.expressions.some((expression) =>
      isUntrustedPathExpression(expression, context, seen),
    )
  }

  if (current.type === 'BinaryExpression') {
    if (['===', '!==', '==', '!=', '<', '>', '<=', '>='].includes(current.operator)) return false
    return (
      isUntrustedPathExpression(current.left, context, seen) ||
      isUntrustedPathExpression(current.right, context, seen)
    )
  }

  if (current.type === 'AwaitExpression' || current.type === 'SpreadElement') {
    return isUntrustedPathExpression(current.argument, context, seen)
  }

  return false
}

function literalString(node) {
  const current = unwrap(node)
  if (current?.type === 'Literal' && typeof current.value === 'string') return current.value
  if (current?.type === 'TemplateLiteral' && current.expressions.length === 0) {
    return current.quasis[0]?.value.cooked ?? null
  }
  return null
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '外部路径输入必须经过 apps/daemon/src/path-input.ts；禁止在入口各自解析盘符、~ 或直接对原值用 node:path 的 resolve/isAbsolute',
    },
    schema: [],
    messages: {
      rawPathOperation:
        '`{{fn}}()` 不能直接处理外部路径输入 → 先走 `apps/daemon/src/path-input.ts`：归一并展开 `~` 用 `normalizeUserPathInput()`，判绝对用 `isAbsolutePathInput()`，解析用 `resolvePathInput()`。' +
        '否则 Windows 的 `/C:/…`、`\\C:\\…` 会在不同入口各自解释（D482/D484/D506/D545）。',
      duplicateHomeExpansion:
        '不要在这里手写 `~` 展开 → 用 `apps/daemon/src/path-input.ts` 的 `normalizeUserPathInput()` / `resolvePathInput()`（D506 就是在另一个入口漏了同一规则）。',
      duplicateWindowsPrefix:
        '不要在这里手写 Windows 盘符前缀归一 → 用 `apps/daemon/src/path-input.ts` 的 `normalizePathInput()` / `normalizeUserPathInput()`；盘符规则只能有一份。',
    },
  },
  create(context) {
    const filename = normalize(context.filename ?? context.getFilename())
    if (!DAEMON_SOURCE.test(filename)) return {}
    if (filename.endsWith(PATH_INPUT_HOME) || /\.test\.ts$/.test(filename)) return {}

    const pathFunctions = new Map()
    const pathNamespaces = new Set()

    function reportRawPath(node, fn) {
      const argument = node.arguments[0]
      if (argument === undefined) return
      if (!isUntrustedPathExpression(argumentExpression(argument), context)) return
      context.report({ node, messageId: 'rawPathOperation', data: { fn } })
    }

    function reportsHomeComparison(node) {
      if (node.operator !== '===' && node.operator !== '==') return false
      const left = literalString(node.left)
      const right = literalString(node.right)
      return (left === '~' && right === null) || (right === '~' && left === null)
    }

    return {
      ImportDeclaration(node) {
        if (!isNodePathModule(node.source)) return
        for (const specifier of node.specifiers) {
          if (
            specifier.type === 'ImportDefaultSpecifier' ||
            specifier.type === 'ImportNamespaceSpecifier'
          ) {
            pathNamespaces.add(specifier.local.name)
            continue
          }
          const name = importedName(specifier)
          if (name === 'resolve' || name === 'isAbsolute') {
            pathFunctions.set(specifier.local.name, name)
          }
        }
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && pathFunctions.has(node.callee.name)) {
          reportRawPath(node, node.callee.name)
          return
        }
        if (node.callee.type !== 'MemberExpression') return
        const property = staticProperty(node.callee)
        const namespace = unwrap(node.callee.object)
        if (
          namespace?.type === 'Identifier' &&
          pathNamespaces.has(namespace.name) &&
          (property === 'resolve' || property === 'isAbsolute')
        ) {
          reportRawPath(node, `${namespace.name}.${property}`)
          return
        }
        if (property !== 'startsWith') return
        const prefix = literalString(node.arguments[0])
        if (prefix === '~/' || prefix === '~\\') {
          context.report({ node, messageId: 'duplicateHomeExpansion' })
        }
      },
      BinaryExpression(node) {
        if (reportsHomeComparison(node)) {
          context.report({ node, messageId: 'duplicateHomeExpansion' })
        }
      },
      Literal(node) {
        if (node.regex?.pattern.includes('(?=[A-Za-z]:')) {
          context.report({ node, messageId: 'duplicateWindowsPrefix' })
        }
      },
    }
  },
}

export default rule
