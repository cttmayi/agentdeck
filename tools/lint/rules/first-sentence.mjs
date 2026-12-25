/**
 * `agentdeck/first-sentence`：**交给 CLI 的只有「第一句话」，而且只在一个函数里组装**（D29）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这条约束为什么需要机器判据
 * ══════════════════════════════════════════════════════════════════
 *
 * `CLAUDE.md` 硬约束 6 写着：交给 CLI 的东西由 `first-sentence.ts` **一处组装**，
 * 要往里加东西就加在那一个函数里——**不要另开投递通道**，也不要写 CLI 认识的项目记忆
 * 文件名。历史上破过两次，代价都是**静默**的：
 *
 *   · 更早的"两处投递"（stdin 一句话 + 写进使用者 `CLAUDE.md` 的受管块）：
 *     判决 schema 与围栏走在**唯一没被验证过**的通道上，而那条通道是我们改不动的文件；
 *   · D337 的附件清单：字段、界面、盘上都在，**就是没进第一句话**——模型拿不到材料，
 *     任务照跑、结果看着正常（"字段在、代码路径不在"的典型形状）。
 *
 * 一条 import 或一次手写拼接就能再造一个投递通道，而 `tsc` 与测试都不会响：
 * 它们只会看到"多了一个函数"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三条判据（都只钉"形状"，不猜意图）
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **投递组装只有两个入口**：`renderDelivery()` / `buildBlocks()` 只许在
 *    `packages/agent-core/src/first-sentence.ts` 里定义、在 `apps/daemon/src/executor.ts`
 *    里调用（唯一装配点），以及测试里调用。别的地方调 = 第二个投递通道。
 * ② **块横幅只有一处定义**：`===== ② 任务 =====` 这个形状只许由
 *    `first-sentence.ts` 的 `blockBanner()` 生成。别处手写同一个形状的后果很具体：
 *    B 档投递、run 日志、日志回读三处各写一份，**改一处忘两处** ⇒ 重试时材料捞不回来，
 *    而"捞不回来"看起来只是"这次没有材料"。
 * ③ **投递字节的口径只有一处**：`system + '\u0000' + user` 这种拼接只许出现在
 *    `deliveredBytes()`。各写一份 ⇒ 审计里的"输入哈希"与真正投递的东西对不上，
 *    而"可追溯"就成了空话（`deliveredBytes` 的注释原话）。
 */

import { isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)))

/** 投递组装的定义处。 */
const HOME = 'packages/agent-core/src/first-sentence.ts'
/** 唯一允许调用投递组装的地方（daemon 的装配点）+ 测试。 */
const ASSEMBLY = 'apps/daemon/src/executor.ts'
/**
 * 出口：行尾 `first-sentence-allow: <理由>`。
 *
 * 目前的两个合法用途都是"**只读**"——它们要的是那段**文本**，不是投递：
 *   · `server.ts` 的「第一句话预览」接口（人问"我写的那些都进去了吗"）；
 *   · `slash/kb/profile-doc.ts` 生成部署文档时需要 ① 的实际文本。
 * 两者都不投递给任何 CLI，所以不算第二个通道；但**必须标明**，否则下一个人会以为
 * 这里也能投递。
 */
const ALLOW_MARKER = 'first-sentence-allow'

export function normalize(filename, root = ROOT) {
  const repoRoot = resolve(root)
  const absolute = isAbsolute(filename) ? filename : resolve(repoRoot, filename)
  return relative(repoRoot, absolute).split('\\').join('/')
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '交给 CLI 的只有第一句话，且只在 first-sentence.ts 组装：投递组装、块横幅、投递字节的拼接都不许在别处再写一份（D29）',
    },
    schema: [],
    messages: {
      secondChannel:
        '`{{name}}` 是投递组装的一部分，只许在 `first-sentence.ts` 里定义、在 `executor.ts` 里调用——在别处调它等于**另开投递通道**（D29）→ ' +
        '要往第一句话里加东西就加在 `buildBlocks`/`renderDelivery` 里；确实需要第二个装配点，先改这条规则并写清为什么',
      bannerCopy:
        '这里手写了块横幅（`===== … =====`）——它只许由 `first-sentence.ts` 的 `blockBanner()` 生成 → ' +
        '改成 `blockBanner(key)`：B 档投递、run 日志、日志回读三处必须同一个形状，否则改一处忘两处之后材料就捞不回来了',
      bytesCopy:
        '这里手写了投递字节的拼接（`system` + 分隔符 + `user`）——口径只许在 `deliveredBytes()` 一处 → ' +
        '换成 `deliveredBytes(delivery)`：各写一份的话，审计里的"输入哈希"会对不上真正投递的东西',
    },
  },
  create(context) {
    const file = normalize(context.filename ?? context.getFilename())
    const isHome = file === HOME
    const mayAssemble = isHome || file === ASSEMBLY || /\.test\.ts$/.test(file)
    /** 组装入口：定义在 HOME，调用只许在 HOME / ASSEMBLY / 测试里。 */
    const ENTRY = new Set(['renderDelivery', 'buildBlocks'])
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    /** 这一行有没有写 `first-sentence-allow: 理由`。 */
    const waived = (node) => {
      const line = node.loc?.start.line ?? 0
      return (sourceCode.lines[line - 1] ?? '').includes(ALLOW_MARKER)
    }
    return {
      CallExpression(node) {
        const callee = node.callee
        const name =
          callee.type === 'Identifier'
            ? callee.name
            : callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
              ? callee.property.name
              : ''
        if (ENTRY.has(name) && !mayAssemble && !waived(node)) {
          context.report({ node, messageId: 'secondChannel', data: { name } })
        }
      },
      TemplateLiteral(node) {
        const text = node.quasis.map((q) => q.value.raw).join('\u0001')
        if (node.quasis.length < 2) return
        // ② 块横幅：`===== ${x} =====`
        if (/=+\s*\u0001\s*=+/.test(text) && !isHome) {
          context.report({ node, messageId: 'bannerCopy' })
          return
        }
        /*
         * ③ 投递字节：`${a}<NUL>${b}` —— 三段 quasis、中间那段**正好**是分隔符。
         * ⚠️ 必须卡这么死：`markdown.ts` 里的 `\u0000S${n}\u0000` 是渲染占位符，
         *   与投递字节毫无关系（第一版按"含 \u0000"判，把它一并冤枉了）。
         */
        if (node.quasis.length !== 3 || isHome) return
        const element = node.quasis[1]?.value
        /*
         * `raw` 是源码原文（`\u0000` 六个字符），`cooked` 是解出来的真字符——两个解析器
         * 给的不一样（实测 typescript-estree 给 cooked），所以两边都认。
         */
        const raw = (element?.raw ?? '').replace(/\s/g, '')
        const cooked = element?.cooked ?? ''
        const isNul = raw === '\\u0000' || raw === '\\0' || raw === '\\x00' || cooked === '\u0000'
        if (!isNul) return
        /*
         * 还要两边都是**投递的那两块文本**（`…system` / `…user`）。卡这一步是因为
         * `${a}\u0000${b}` 也是"哈希分隔符"、组合键等通用写法——只按形状判会
         * 冤枉它（第一版就把 server.ts 冤枉了）。
         */
        const operands = node.expressions.map((expr) => sourceCode.getText(expr))
        if (!operands.every((text) => /\.(system|user)\b/.test(text))) return
        context.report({ node, messageId: 'bytesCopy' })
      },
    }
  },
}

export default rule
