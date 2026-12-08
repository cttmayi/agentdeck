/**
 * `agentdeck/i18n-params`：**词条的占位符与调用点传的参数必须对得上**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么（`i18n.test.ts` 只钉了表，钉不到调用点）
 * ══════════════════════════════════════════════════════════════════
 *
 * `i18n.test.ts` 逐条钉着"zh / en 两侧占位符一致"。但**调用点**没人管：
 *
 *     $t('chat.quoteConfirm')                  // 词条是「引用这 {n} 段」
 *                                              // ⇒ 界面上原样显示"引用这 {n} 段"
 *
 * 这种缺陷**不抛错、不影响布局**，只是把那一段文字换成一句带着花括号的废话——
 * 而且英文界面上同样是 `Quote {n} chat(s)`。多语言项目里这是最典型的静默失败。
 *
 * 判据：`t('键', { … })` 的 `{ … }` 里必须含**词条 zh 侧**要求的每个占位符。
 *
 * 刻意放过的三种：
 *   · 键是变量/模板串（静态不知道是哪个词条）——不猜；
 *   · 参数里有 `...spread`——静态判不全，不冤枉；
 *   · 词条不存在（那是 `WebTextId` 联合类型的事，`tsc` 会报）。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const TABLE_DIR = join(ROOT, 'packages/i18n/src/web')

/** 词表：键 → zh 侧的占位符集合（一次读完，进程内复用）。 */
let table = null

function placeholders() {
  if (table !== null) return table
  table = new Map()
  for (const name of readdirSync(TABLE_DIR)) {
    if (!name.endsWith('.ts')) continue
    const text = readFileSync(join(TABLE_DIR, name), 'utf8')
    for (const m of text.matchAll(/^\s*'([\w.]+)':\s*\{\s*zh:\s*'((?:[^'\\]|\\.)*)'/gm)) {
      const key = m[1]
      const zh = (m[2] ?? '').replace(/\{\{\w+\}\}/g, '')
      /*
       * ⚠️ `{{task}}` 是**字面展示**（"这段描述会替换 {{task}} 占位符"这种说明文字），
       *   不是插值——渲染器是 `\{(\w+)\}` 且"没传就原样留着"，所以不传参数时它正好显示成
       *   `{{task}}`。第一版把里面的 `{task}` 当成必传占位符，三条全是误报。
       */
      if (key !== undefined) {
        table.set(key, new Set([...zh.matchAll(/\{(\w+)\}/g)].map((x) => x[1] ?? '')))
      }
    }
  }
  return table
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '词条要求的占位符必须在调用点传全，否则界面上原样显示 {花括号}',
    },
    schema: [],
    messages: {
      missing:
        '词条 `{{key}}` 需要占位符 {{missing}}，但这里没传 → 界面上会原样显示带花括号的那一段（不抛错、不影响布局，只有读到它的人看得见）',
    },
  },
  create(context) {
    const known = placeholders()
    return {
      CallExpression(node) {
        const callee = node.callee
        const name =
          callee.type === 'Identifier'
            ? callee.name
            : // `get(t)('键', {...})`：库层取词条就是这种写法
              callee.type === 'CallExpression' &&
                callee.callee.type === 'Identifier' &&
                callee.callee.name === 'get'
              ? 't'
              : ''
        if (name !== 't' && name !== '$t') return
        const first = node.arguments[0]
        if (first === undefined || first.type !== 'Literal' || typeof first.value !== 'string') return
        const required = known.get(first.value)
        if (required === undefined || required.size === 0) return
        const second = node.arguments[1]
        if (second === undefined) {
          context.report({
            node,
            messageId: 'missing',
            data: { key: first.value, missing: [...required].map((x) => `{${x}}`).join('、') },
          })
          return
        }
        if (second.type !== 'ObjectExpression') return
        if (second.properties.some((prop) => prop.type === 'SpreadElement')) return
        const provided = new Set()
        for (const prop of second.properties) {
          if (prop.type !== 'Property') continue
          // `{ n: x }` 与简写 `{ n }` 都算传了
          if (prop.key.type === 'Identifier') provided.add(prop.key.name)
          else if (prop.key.type === 'Literal') provided.add(String(prop.key.value))
        }
        const missing = [...required].filter((key) => !provided.has(key))
        if (missing.length === 0) return
        context.report({
          node,
          messageId: 'missing',
          data: { key: first.value, missing: missing.map((x) => `{${x}}`).join('、') },
        })
      },
    }
  },
}

export default rule
