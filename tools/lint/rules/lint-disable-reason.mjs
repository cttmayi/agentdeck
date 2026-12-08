/**
 * `agentdeck/lint-disable-reason`：**每一条禁用指令都要写清为什么**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这条规则管的是"我们自己的规则体系"
 * ══════════════════════════════════════════════════════════════════
 *
 * 这套 lint 里所有豁免口都**强制写理由**——`probe-allow-retired`、`dep-allow`、
 * `first-sentence-allow` 的报错文案里都写着"必须写明为什么"。同一条纪律只对自家
 * 出口生效、对 ESLint 自带的 `// eslint-disable-next-line` 网开一面，是自相矛盾的：
 *
 *   · 不写理由的禁用注释**三个月后就没人敢删**（`ui-style.md` 里那条白名单教训的原话）；
 *   · 更坏的是它**看不见规则变宽松还是收紧**：规则修好了、注释还在，没人知道；
 *   · 而 `eslint-disable-next-line` 本身不带任何信息——下一个人只能去猜当事人当时的理由。
 *
 * 判据：`eslint-disable` / `eslint-disable-line` / `eslint-disable-next-line` 与
 * Svelte 的 `svelte-ignore`，**必须**满足二者之一：
 *   ① 同一个注释里、规则名之后还有说明文字（`-- 为什么` / `：为什么` 都行）；
 *   ② 紧挨着的上一行是一条注释（那通常就是刚才写下的理由）。
 *
 * 当前 **4 处全部合规**（三处 `eslint-disable` 的上一行都是说明，一处在模板注释里带解释）。
 */

import { readFileSync } from 'node:fs'

/** 指令后面只剩下这些（逗号分隔的规则名）就等于"没写理由"。 */
const DIRECTIVE = /eslint-disable(?:-next-line|-line)?/
const SVELTE_IGNORE = /svelte-ignore/

/** 去掉指令与规则名之后还剩不剩人话。 */
function hasReason(afterDirective) {
  const rest = afterDirective
    .replace(/^\s*eslint-disable(?:-next-line|-line)?/, '')
    .replace(/^\s*svelte-ignore/, '')
    .replace(/^[\s,:：]*((?:[\w@/-]+)(\s*,\s*[\w@/-]+)*)?/, '')
    .trim()
  return rest.replace(/[-—–:：*/\s]+/g, '').length > 0
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'eslint-disable / svelte-ignore 必须写清为什么（本仓库所有豁免口都强制写理由，唯独这里最容易漏）',
    },
    schema: [],
    messages: {
      noReason:
        '这条 `{{what}}` 没写理由 → 在指令后面补一句为什么（或者把理由写成紧挨着的上一行注释）：' +
        '不写理由的禁用注释三个月后就没人敢删，而规则修好之后它也不会自己消失',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    const filename = String(context.filename ?? context.getFilename())
    /** 已经报过的行（脚本注释与模板注释两条扫描路径可能重叠）。 */
    const reported = new Set()
    const report = (line, what) => {
      if (reported.has(line)) return
      reported.add(line)
      context.report({ loc: { line, column: 0 }, messageId: 'noReason', data: { what } })
    }
    /** 上一行是不是一条注释（`//`、`*`、`<!--`）。 */
    const previousLineIsComment = (line) => {
      const text = sourceCode.lines[line - 2] ?? ''
      const t = text.trim()
      return (
        t.startsWith('//') ||
        t.startsWith('*') ||
        t.startsWith('/*') ||
        t.startsWith('<!--') ||
        // 上一行是**注释块的结尾**也算：说明常写成一段放在指令上面
        // （`FileViewer.svelte` 的 `svelte-ignore a11y_media_has_caption` 就是这种）
        t.endsWith('-->') ||
        t.endsWith('*/')
      )
    }
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const value = comment.value
          const isDirective = DIRECTIVE.test(value)
          const isSvelteIgnore = SVELTE_IGNORE.test(value)
          if (!isDirective && !isSvelteIgnore) continue
          if (hasReason(value)) continue
          if (previousLineIsComment(comment.loc.start.line)) continue
          report(comment.loc.start.line, isSvelteIgnore ? 'svelte-ignore' : 'eslint-disable')
        }
        /*
         * `.svelte` 的模板注释（`<!-- … -->`）**不**交给 `getAllComments()`（实测：
         * `svelte-eslint-parser` 只交出脚本里的注释），所以这里单独读一遍原文，
         * 把 `<!-- svelte-ignore … -->` 这一类补上——与 `d-number` 同一个处置。
         */
        if (!filename.endsWith('.svelte')) return
        let text = ''
        try {
          text = readFileSync(filename, 'utf8')
        } catch {
          return
        }
        text.split('\n').forEach((line, index) => {
          const m = SVELTE_IGNORE.test(line) ? line : ''
          if (m === '') return
          const after = line.slice(line.indexOf('svelte-ignore') + 'svelte-ignore'.length)
          const before = (text.split('\n')[index - 1] ?? '').trim()
          if (hasReason(`svelte-ignore${after.replace(/-+>/, '')}`)) return
          // 上一行是注释本身**或注释块的结尾**（`-->` / `*/`）都算写了理由
          if (
            before.startsWith('<!--') ||
            before.startsWith('//') ||
            before.startsWith('*') ||
            before.endsWith('-->') ||
            before.endsWith('*/')
          ) {
            return
          }
          report(index + 1, 'svelte-ignore')
        })
      },
    }
  },
}

export default rule
