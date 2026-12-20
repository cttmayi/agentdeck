/**
 * run 消息 → 文本（2026-10-19 四轮抽出来的）。
 *
 * 为什么单独一个模块：素材落盘（`material-seed.ts`）与生成者那几处都要把
 * run 的消息渲染成给人看/给 agent 读的文本。这段渲染原来住在**已退场的** `crystallize.ts`
 * 里（D333 整条删除），需要在别处用它时才抽成模块——别把它当"沉淀的私产"。
 * 而素材模块又要被起草流程复用——两边互相 import 就成环。渲染逻辑与"沉淀"没有关系，
 * 放这里，谁都能用，且"消息怎么变成文本"只有这一处。
 *
 * 口径不变（与任务详情页一致）：产出 = **最后一条**非空 text 消息，不拼接。
 */

import { bannerFor } from '@agentdeck/agent-core'

export interface RunMessageView {
  seq: number
  type: string
  tool: string | null
  content: string
  input: Record<string, unknown> | null
  output: string | null
}

/**
 * 把一条 run 的消息渲染成文本。
 *
 * ⚠️ 工具调用与结果**不能省**：提炼"怎么做"依赖真实的命令与输出，只给对话文本
 * 会让起草者写出幻觉步骤（设计 §4.1 的硬要求）。
 */
export function formatRunMessages(runId: string, messages: RunMessageView[]): string {
  const lines: string[] = []
  void runId
  for (const m of messages) {
    switch (m.type) {
      case 'text':
        lines.push(`[消息] ${m.content}`)
        break
      case 'tool_use':
        lines.push(`[工具调用] ${m.tool ?? '(未知)'}`)
        if (m.input && Object.keys(m.input).length > 0) {
          lines.push(`  入参：${JSON.stringify(m.input)}`)
        }
        break
      case 'tool_result':
        lines.push(`[工具结果] ${m.content}`)
        if (m.output && m.output !== m.content) lines.push(`  输出：${m.output}`)
        break
      case 'thinking':
        // 思考过程对"怎么做"有价值，但噪音大——压缩成一行说明存在。
        lines.push(`[思考] ${m.content.slice(0, 200)}${m.content.length > 200 ? '…' : ''}`)
        break
      default:
        // status/error/log：过程信息，保留简短内容（错误可能是重要线索）。
        if (m.type === 'error') lines.push(`[错误] ${m.content}`)
        break
    }
  }
  return lines.join('\n')
}

/** 一条 run 的产出 = **最后一条**非空 text 消息（与任务详情页同一口径）。 */
export function lastTextOf(
  messages: Array<{ type: string; content: string }>,
): string | null {
  let last: string | null = null
  for (const m of messages) {
    if (m.type === 'text' && m.content.trim() !== '') last = m.content
  }
  return last
}

/** 一条 run 的工具调用次数——过程统计，随结果摘要落库，查看历史时不再扫完整流水。 */
export function toolCountOf(messages: Array<{ type: string }>): number {
  let count = 0
  for (const message of messages) {
    if (message.type === 'tool_use') count += 1
  }
  return count
}

/**
 * ★ D281：这条 run 被交代的 **③ 任务**（第一句话里那一块）。
 *
 * 为什么抽出来：起草页要显示"这一轮被交代了什么"（目的 / 反馈），过去是**扫消息流**
 * 找 `===== 任务 =====` 这一行（`server.ts` 里那段，分批第 210 批）。现在这份文本要
 * 落到**功能数据**里（`RunOutcome.taskBlock`），所以"怎么从流水里认出它"必须有唯一一个
 * 实现——否则"写进 result 的那份"与"页面上显示的那份"会各认一套。
 *
 * 口径：**最后一条**以该标签开头的消息（重投递时以后来的为准），取标签之后的全部内容。
 */
export function taskBlockOf(
  messages: Array<{ type: string; content: string }>,
  /*
   * ★★ D360：块名从「③ 任务」改成「② 任务」（三块并成两块）。默认值跟着改，
   *   免得这里成了**第二处**写死块号的地方——块名真正的一处出处在
   *   `first-sentence.ts` 的 `BLOCK_LABELS`，调用方也可以显式传。
   */
  label: string = '② 任务',
): string | null {
  /*
   * 横幅的形状与 B 档投递、执行器日志**同一处定义**（`blockBanner`）——这里只负责
   * 在标记前补上 label，因为回读时调用方可能显式传了别的块名。
   */
  const marker = bannerFor(label)
  let block: string | null = null
  for (const m of messages) {
    const content = m.content ?? ''
    if (!content.startsWith(marker)) continue
    block = content.slice(marker.length).trim()
  }
  return block
}
