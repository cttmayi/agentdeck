/**
 * `agentdeck/persisted-nullable-optional`：持久化实体不能同时把“缺字段”和 `null`
 * 都声明成合法空值。
 *
 * 存储层是 `JSON.parse(...) as Entity`，没有 Zod 解析兜底。于是 `.nullable().optional()`
 * 在类型里看似无害，旧记录缺键时却在运行时留下 `undefined`，读取方再用 `?? null`
 * 一合并，就会把“字段上线前的老记录”误判成“用户明确没有值”。
 *
 * 2026-12 的真实事故：未读游标用 `.nullable().optional()`，并把旧记录按 `null` 解释；
 * daemon 重启后所有历史终态都成了未读。正确形状只有两种：
 *   · 缺键与 null 不同义 ⇒ store 打开时迁移/补齐，字段保持 `nullable()`；
 *   · 两者确实同义 ⇒ 在该字段旁写明理由、审批人和到期日。
 */

const ENTITY_FILE = 'packages/protocol/src/entities.ts'
const ALLOW_MARKER = 'legacy-null-ok:'

function normalize(filename) {
  return filename.split('\\').join('/')
}

function modifiersOf(node) {
  const modifiers = new Set()
  let current = node
  let optionalCall = null
  while (
    current?.type === 'CallExpression' &&
    current.callee?.type === 'MemberExpression' &&
    current.callee.property?.type === 'Identifier' &&
    !current.callee.computed
  ) {
    const name = current.callee.property.name
    modifiers.add(name)
    if (name === 'optional') optionalCall = current
    current = current.callee.object
  }
  return { modifiers, optionalCall }
}

function propertyName(node) {
  if (node.key?.type === 'Identifier') return node.key.name
  if (node.key?.type === 'Literal') return String(node.key.value)
  return '字段'
}

function exemptionComment(property, sourceCode) {
  const startLine = property.loc.start.line
  const endLine = property.loc.end.line
  return sourceCode.getAllComments().find((comment) => {
    const inside = comment.loc.start.line >= startLine && comment.loc.end.line <= endLine
    const immediatelyBefore = comment.loc.end.line === startLine - 1
    return (inside || immediatelyBefore) && comment.value.includes(ALLOW_MARKER)
  })
}

function parseExemption(comment) {
  const body = comment.value.replace(/^\s*\*?\s*/, '').trim()
  const parts = body.split(/[;；]/).map((part) => part.trim())
  if (parts.length !== 3 || !parts[0].startsWith(ALLOW_MARKER)) return null
  const reason = parts[0].slice(ALLOW_MARKER.length).trim()
  if (!parts[1].startsWith('approved-by:') || !parts[2].startsWith('expires:')) return null
  const approvedBy = parts[1].slice('approved-by:'.length).trim()
  const expires = parts[2].slice('expires:'.length).trim()
  if (reason === '' || approvedBy === '' || !/^\d{4}-\d{2}-\d{2}$/.test(expires)) return null
  const parsed = new Date(`${expires}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== expires) return null
  return { expires }
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '持久化实体字段不能同时允许缺省与 null：旧 JSON 不经过 Zod，缺键会被读成 undefined，再被 ?? null 合并（未读状态事故）',
    },
    schema: [],
    messages: {
      nullableOptional:
        '`{{field}}` 同时写了 `.nullable()` 与 `.optional()`。持久化 JSON 不经过 Zod，旧记录缺键会在运行时留下 `undefined`，读取方再用 `?? null` 一合并，就分不清“字段上线前的老记录”和“显式空值” → 只留一种空值表示；若缺键有独立含义，必须在 store 打开边界迁移/补齐后把字段改成 `nullable()`。两者确实同义时才写 `// legacy-null-ok: <理由>; approved-by: <人>; expires: YYYY-MM-DD`。',
      invalidExemption:
        '`{{field}}` 的 `legacy-null-ok` 缺少理由、审批人或合法到期日 → 写成 `// legacy-null-ok: <理由>; approved-by: <人>; expires: YYYY-MM-DD`',
      expiredExemption:
        '`{{field}}` 的 `legacy-null-ok` 已于 {{expires}} 到期 → 重新确认缺省与 null 是否真的同义，再迁移字段或续期',
    },
  },
  create(context) {
    const filename = normalize(String(context.filename ?? context.getFilename()))
    if (!filename.endsWith(ENTITY_FILE)) return {}
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    const today = new Date().toISOString().slice(0, 10)

    return {
      Property(node) {
        if (node.kind !== 'init') return
        const { modifiers, optionalCall } = modifiersOf(node.value)
        if (!modifiers.has('nullable') || !modifiers.has('optional')) return

        const field = propertyName(node)
        const comment = exemptionComment(node, sourceCode)
        if (comment === undefined) {
          context.report({ node: optionalCall ?? node.value, messageId: 'nullableOptional', data: { field } })
          return
        }
        const exemption = parseExemption(comment)
        if (exemption === null) {
          context.report({ node: optionalCall ?? node.value, messageId: 'invalidExemption', data: { field } })
          return
        }
        if (exemption.expires < today) {
          context.report({
            node: optionalCall ?? node.value,
            messageId: 'expiredExemption',
            data: { field, expires: exemption.expires },
          })
        }
      },
    }
  },
}

export default rule
