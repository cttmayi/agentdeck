/**
 * `agentdeck/i18n-label-statement`：控件名称、标题和选项名写成问句。
 *
 * 字段名回答“这一项是什么 / 填什么”，卡片标题回答“这一块是什么”，选项名回答
 * “选了会怎样”。把它们写成“要做什么”“交给谁”“这次重点看什么？”，界面上同一块
 * 内容会同时出现两个问题，用户还得先把问句翻译成字段含义；英文侧也会跟着长成
 * “What needs doing”“Which CLI”。
 *
 * 判据只覆盖 `packages/i18n/src/web` 与 `packages/i18n/src/remote` 里以
 * `Label` / `Title` / `Heading` / `Name` / `Option` / `Column` / `Field` /
 * `Action` 结尾的词条。说明（`Hint` / `Desc`）、占位文字（`Placeholder`）和
 * 确认弹窗不在这条规则里：它们本来就是完整句子，确认弹窗也可以直接问用户。
 */

const TRANSLATION_FILE = /(?:^|\/)packages\/i18n\/src\/(?:web|remote)\/[^/]+\.ts$/
const NAME_KEY = /(?:Label|Title|Heading|Name|Option|Column|Field|Action)$/
const CONFIRM_KEY = /(?:Confirm|Leave|Discard|Delete|Remove|Abandon|Overwrite)/i

const ZH_QUESTION =
  /(?:如何|怎样|怎么|什么|哪个|哪些|哪里|谁|什么时候|何时|为什么|为何|是否|要不要|能不能|可不可以|会不会|有没有|是不是|该不该|算不算|吗|[？?]|([\p{Script=Han}])不\1)/u
const EN_QUESTION =
  /^(?:what|which|who|whom|whose|where|when|why|how|whether|anything|should|can|could|would|is|are|am|do you|does this|did you)\b|\bwhether\b|\?/i

function propertyName(property) {
  if (property.key.type === 'Identifier') return property.key.name
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') {
    return property.key.value
  }
  return null
}

function objectProperty(object, name) {
  return object.properties.find(
    (property) => property.type === 'Property' && propertyName(property) === name,
  )
}

function stringLiteral(node) {
  if (node?.type !== 'Literal' || typeof node.value !== 'string') return null
  return node.value
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '名称型词条要用名词或动作短语，不能写成问句',
    },
    schema: [],
    messages: {
      question:
        '名称型词条 `{{key}}` 的 {{locale}} 写成了问句（「{{text}}」）→ 改成说明“是什么 / 做什么”的名词或动作短语；只有确认弹窗可以提问',
    },
  },
  create(context) {
    const filename = (context.filename ?? context.getFilename()).replaceAll('\\', '/')
    if (!TRANSLATION_FILE.test(filename)) return {}

    return {
      Property(node) {
        const key = propertyName(node)
        if (key === null || !NAME_KEY.test(key) || CONFIRM_KEY.test(key)) return
        if (node.value.type !== 'ObjectExpression') return

        for (const locale of ['zh', 'en']) {
          const entry = objectProperty(node.value, locale)
          const text = stringLiteral(entry?.value)
          if (text === null) continue
          const pattern = locale === 'zh' ? ZH_QUESTION : EN_QUESTION
          if (!pattern.test(text)) continue
          context.report({
            node: entry.value,
            messageId: 'question',
            data: { key, locale, text },
          })
        }
      },
    }
  },
}

export default rule
