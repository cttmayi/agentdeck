/**
 * 「发给 CLI 的内容是不是我日志里看到的那一份」——分批第 44 批。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要这个函数（使用者报的原话）
 * ══════════════════════════════════════════════════════════════════
 *
 * 「我在日志中有看到『命令行：/opt/homebrew/bin/codex app-server --stdio』，
 *   后面应该有发给它的命令，没有打印出来」。
 *
 * cli 形状（claude / generic）把第一句话拼在 argv 里，"命令行"那一行顺手把内容
 * 也显示了；service 形状（codex）的内容在 JSON-RPC 帧里，日志里一个字节都没有。
 *
 * 补日志有两条路，这里选了第二条：
 *
 *   ① 把 `turn/start` 的 input 原文**再打印一遍** —— 直白，但同一段几十 KB 的
 *      第一句话会在日志里出现两次，"哪一份是真的"立刻变成新的误解源。
 *   **③（最终采用）**：正文**总是**打出来（分批第 45 批：使用者要的就是"内容本身"），
 *      再用本函数做一次**逐字比对**，把"日志里读到的"与"CLI 真收到的"钉在一起。
 *      ⇒ 正文可见 + 校对结论，两件事分开、各司其职。
 *
 * 这就是本函数的全部逻辑。它的价值在于把"日志"与"线上"钉在一起：
 * 以后任何一次"我明明写了它却没照做"的争论，都可以先看这一行。
 *
 * ★★ D361：这条钉子现在**有两半**——`turn/start` 的正文（② 任务）与
 * `thread/start` 的指令（① 设定）。使用者："「设定」在输入 codex CLI 的时候是
 * 怎么输入的，建议在输入点上，可以看到。当前是提前打印的" ⇒ `part` 参数就是为了
 * 让结论那一行说清"比的是哪一半"。
 */

export interface SentTextVerdict {
  /** 发出去的与日志里记的**逐字相同**。 */
  identical: boolean
  /** 要进日志的那一行结论。 */
  headline: string
}

/**
 * 比对"帧里真的发出去的文本"与"日志里记下的第一句话（user 部分）"。
 *
 * @param declared 日志里记下的那份（executor 的 `delivery.user` / `delivery.system`）
 * @param sent 帧里真的发出去的那份（`turn/start` 的 input[0].text / `thread/start` 的 baseInstructions）
 * @param part 比的是哪一部分：`user`（② 任务，用户消息）或 `system`（① 设定，挂在线程/系统提示上）。
 *   ★★ D361：加了这一维——同一个函数要能说清"哪一半"对上了，否则线程那一行会说成
 *   "user 部分"，而它比的其实是设定。
 */
export type SentTextPart = 'user' | 'system'

/** 两半在日志里的叫法（与 `BLOCK_LABELS` 的口径对齐：① 设定 / ② 任务）。 */
const PART_LABEL: Record<SentTextPart, string> = { user: 'user 部分（② 任务）', system: '① 设定' }

export function verifySentText(
  declared: string,
  sent: string,
  part: SentTextPart = 'user',
): SentTextVerdict {
  if (declared === sent) {
    return {
      identical: true,
      // ★★ D363：只说结论。原来后面还挂着一句"这一行是把…钉在一起的那颗钉子"——
      //   那是解释这个设计用的，每轮重复 30 字；要解释就写在文档里。
      headline: `✓ 与上面「第一句话」的 ${PART_LABEL[part]} 逐字相同（${String(sent.length)} 字符）`,
    }
  }
  /**
   * 不一致 ⇒ **把原文打出来**。
   *
   * 这时不能只说"不一致"：使用者接下来要判断的是"哪一份才是它真收到的"，
   * 而答案只能是 sent（那是线上那一份）。所以正文必须是 sent，而不是 declared。
   */
  const firstDiff = (() => {
    const max = Math.min(declared.length, sent.length)
    for (let i = 0; i < max; i += 1) if (declared[i] !== sent[i]) return i
    return max
  })()
  return {
    identical: false,
    headline:
      `⚠️ 发给 CLI 的内容与上面「第一句话」的 ${PART_LABEL[part]}**不一致**（日志 ${String(declared.length)} 字符 / ` +
      `线上 ${String(sent.length)} 字符，第 ${String(firstDiff + 1)} 个字符起不同）` +
      '——以**上面那份原文**为准（那才是它真收到的）：',
  }
}
