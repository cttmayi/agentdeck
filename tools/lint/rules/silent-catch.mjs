/**
 * `agentdeck/silent-catch`：**空的 `catch` 块**——错误被吞掉，界面上不留任何痕迹。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这一条是本仓库的第一条 lint 规则
 * ══════════════════════════════════════════════════════════════════
 *
 * 失败模式在这里反复出现，而且**症状与"成功"一模一样**：
 *
 *   · D487（Windows 上点「打开」既没窗口也没提示）：`child.on('error', () => {})`
 *     是个空函数 ⇒ "命令根本起不来"和"窗口已经弹出来"在界面上长得一样；
 *   · D480 / D479 那一类"点了没反应、也没有原因"，追下去多半也是某处 `catch`
 *     把原因咽掉了；
 *   · 而 `pnpm run check` 的 2500 条判据都覆盖不到它——**吞掉错误不改变任何返回值**，
 *     只要不抛，测试就绿。
 *
 * 所以这条规则管的是"**有没有人说出发生了什么**"，不是"错误有没有被处理"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么只判"空"（而不是"只 return / 只 continue"）
 * ══════════════════════════════════════════════════════════════════
 *
 * 仓库里大量 `catch { return false }` / `catch { continue }` 是**有意的**（探测存在性、
 * 跳过读不出来的那一条），要拦就得给几十处写理由，规则会变成一个没人看的名单。
 * 而**空的** `catch` 没有第二种解释：它连"我打算吞掉"都没写。
 *
 * 写了注释就算交代过了（`catch { /* 目录不存在就是不干净 *\/ }`）——本仓库的注释纪律
 * 本来就是"写为什么"，注释在这里正好是那句"为什么可以吞"。
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '空的 catch 块会吞掉错误：调用方分不清"没事"和"出事了"',
    },
    schema: [],
    messages: {
      emptyCatch:
        '空 catch 吞掉了错误（调用方会以为一切正常）→ 要么处理它，要么在块里写一句为什么可以吞',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      CatchClause(node) {
        const block = node.body
        if (block.type !== 'BlockStatement') return
        if (block.body.length > 0) return
        // 有注释 = 已经交代过为什么（本仓库的注释纪律见 CLAUDE.md 硬约束 3）
        if (sourceCode.getCommentsInside(block).length > 0) return
        context.report({ node: block, messageId: 'emptyCatch' })
      },
    }
  },
}

export default rule
