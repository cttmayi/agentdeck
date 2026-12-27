/**
 * 引用素材：把**另一段对话**带进这一轮（D320 起，D336 改形状）。
 *
 * ══════════════════════════════════════════════════════════════════
 * D336：为什么从"逐轮勾选 + 每轮一个文件"改成"选对话整段 + 可读版 / 原始记录两层"
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者原话：「选择对话的时候，不需要那么细，还要挑选轮次；当前的输入 material 被
 * 拆分成各个轮次，是否是最好的方式」。
 *
 * 两个问题都是真的，而且同一个根因：**这个形状是从沉淀那条链照抄的**（沉淀的读者
 * 是"从一轮轮证据里提炼写作规范的起草者"，要逐轮、要出处，全对；聊天里引用的读者
 * 是"接着干这件事的人"，要的是结论与上下文）。真机上量过：
 *   · 一轮素材 13 KB–100 KB，其中 `[消息]`（我说的话）只有几行，其余全是工具调用
 *     与结果（`ls -la`、整页 HTML）——**94% 是噪音**；
 *   · 一段 4 轮的对话 = 177 KB 素材，把"原话 + 回答"摘出来只要 24 KB（14%）。
 *
 * 所以：
 *   · **选择回到对话级**（轮次是数据模型的细节，不是人要操心的事）；
 *   · 落盘分两层：`<目录>.md` 是可读版（原话 + 回答，工具记录折叠成一行），
 *     `<目录>/raw/<轮次>.md` 是原始记录（证据，按需读）；
 *   · 指针行只指可读版，顺带说一句 raw 在哪。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么素材落在工作目录里，而不是塞进第一句话
 * ══════════════════════════════════════════════════════════════════
 *
 * 已退场的沉淀（D333）当年为同一件事定过规矩（原 `crystallize-material.ts` 头注的三条理由：
 * 长对话撑爆 prompt / 不能回查 / 人看不见）。这里照抄那个形状：
 *
 *   · **第一句话只给指针**（⚠️ D337 起指针没了：清单由模版的第 ④ 块渲染）；
 *   · 正文落成 `attachments/quoted/<标题-短id>.md`（可读版）与 `…/raw/<轮次>.md`（证据），
 *     agent 用工具按需读；
 *   · 人也能在界面上翻到同一份文件。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么目录是 `attachments/quoted/`（★ D337 从 `material/quoted/` 搬过来）
 * ══════════════════════════════════════════════════════════════════
 *
 * `material/` 是**平台自己维护的资料**（`material/skill/` 等，由 `seedMaterial` 覆盖写、
 * 顶层 `material/README.md` 只有一个写者）。附件是**这一次的输入**（引用、上传的文件与
 * 目录），与它们不是一类东西——混在一起会让"平台给的知识"与"人给的料"长得一样。
 * 使用者 2026-11：「不是 `material/attachments/`，改成 `attachments/`」。
 * 所以现在：引用落在 `attachments/quoted/`，文件落在 `attachments/files/`，
 * 各写各的子目录；引用的索引 `quoted/00-README.md` 由本报与 `attachments.ts` 一起维护。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么沉淀打包时**重读库里**，不读工作目录里这份副本
 * ══════════════════════════════════════════════════════════════════
 *
 * 素材是**证据**。工作目录里的文件 agent 能改、能删；库里那几轮不能。所以
 * `quotedMaterialPieces()` 永远按引用记录从 store 重新读——工作目录那份只服务
 * "这一轮读它"和"人看一眼"。
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Store } from '@agentdeck/domain'
import type { ChatTurn, Conversation, QuotedConversation, WorkspaceId } from '@agentdeck/protocol'
import { humanTextOf, isHumanChatTurn, isSystemChatTurn } from '@agentdeck/protocol'
import { formatRunMessages, type RunMessageView } from './run-text.ts'
import { resolveWorkDir } from './workdir.ts'

/**
 * 引用素材的目录（相对工作目录的 `attachments/`）。
 *
 * ★ D337：从 `material/quoted/` 搬到 `attachments/quoted/`——附件统一到工作目录下的
 *   `attachments/` 一个根（使用者 2026-11：「不是 material/attachments/，改成 attachments/」）。
 *   `material/` 留给平台自己维护的资料（`material/skill/` 等），两者不是一类东西。
 * ⚠️ 老对话里那些 `material/quoted/…` **不迁**：历史证据不动，那几份路径只活在历史消息里。
 */
export const QUOTED_DIR = 'quoted'

/** 附件的根（相对工作目录）。与 `attachments.ts` 的 `ATTACHMENTS_DIR` 同一个值。 */
const ATTACHMENTS_ROOT = 'attachments'

/**
 * 原始记录的子目录（`material/quoted/<目录>/raw/`）。★ D336：可读版是
 * `<目录>.md`，raw 是它的证据层，两者同一个名字、不同层。
 */
export const RAW_DIR = 'raw'

/*
 * ★★ D534（使用者："当前只能上传 5 个，不需要此限制"）：这里原来有一条
 *   `MAX_QUOTED_CONVERSATIONS = 5`——超过 5 段就整单拒（`quote_too_many`）。撤掉了。
 *
 * 为什么敢撤：
 *   · 真会出事的是"这一轮的材料大到读不动"，而那件事**一直是另一条在管**——
 *     可读版总长 `MAX_READABLE_CHARS`（超了从最早的轮次开始不放，并如实写一行；
 *     raw 不受限）。危险来自轮数与字数，不来自"勾了几段"；
 *   · 段数是**人自己挑的**（弹窗一段一行、勾几段肉眼可见）。平台替他拍一个 5，
 *     只会在真要第 6 段时把人拦下——这句话正是这么来的。
 *
 * ⚠️ 历史（D336）：轮次上限原本也从"30 轮拒绝"改成"可读版长度上限"，同一条理由。
 */

/** 「最近 N 轮」那一档的 N。 */
export const RECENT_TURNS = 10

/**
 * 可读版的总长上限（字符）。超了从**最早**的轮次开始不放进可读版，并如实写一行
 * "更早的 N 轮没放进这里"（原文仍在 `raw/`）。60k 字符 ≈ 15k~20k token。
 *
 * ⚠️ 兜底是"**至少留最新那一轮**，宁可超一点也不砍轮内内容"：把一轮的回答截成
 *   半句比"这一轮没带"更坏（读到半句话的模型会当它说完了）。所以这个上限管的是
 *   "带几轮"，不是"带多少字"。
 */
export const MAX_READABLE_CHARS = 60_000

/**
 * 会话标题 → 目录名（**不是** `safeMaterialName`：那个会补 `.md`，这是目录）。
 *
 * 只留字母/数字/中文/`._-`，其余折成 `-`：`material/quoted/` 里的名字要能直接
 * 出现在第一句话的指针里（含空格或斜杠的话，指针就会指错路径）。
 */
export function safeQuotedDirName(raw: string): string {
  const base = raw
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[-.]+/, '')
    .slice(0, 40)
  return base === '' ? '未命名对话' : base
}

/**
 * 一段引用的目录名：`<标题>-<对话 id 末 6 位>`。
 *
 * ★ 后半截**不能省**：两段对话可以同名（"调研"和"调研"），而目录名必须从头
 *   两次引用同一条对话时都落到**同一个**目录（否则每引用一次就多一个目录，人会
 *   以为引用了两次）。所以目录名只由 (标题快照, 对话 id) 决定，与先后顺序无关。
 */
export function quotedDirOf(ref: QuotedConversation): string {
  const tail = String(ref.conversationId).slice(-6)
  return `${safeQuotedDirName(ref.title)}-${tail}`
}

/**
 * 原始记录：**每一轮一个文件**（`quoted/<目录>/raw/<轮次>.md`）。
 *
 * 这是**证据**：使用者原话 + 那一轮 run 的完整记录（工具调用与结果都在）。
 * ★ D336 起它不再是"默认要读的那一份"——可读版（`<目录>.md`）才是；raw 只在
 *   "要看证据/要复现某一步"时才读。
 */
function renderRawTurn(params: {
  title: string
  conversationId: string
  turn: ChatTurn
  body: string
}): string {
  const { title, conversationId, turn, body } = params
  const input = turnOriginText(turn)
  return (
    `# 《${title}》· 第 ${turn.seq} 轮（原始记录）\n\n` +
    `> 这一段来自**另一个对话**（\`${conversationId}\`），是引用进来的素材。\n` +
    `> 它**不是**你在这个对话里说过的话——写依据时按这个出处说。\n\n` +
    `## ${input.label}\n\n${input.text}\n\n` +
    `## 执行记录\n\n${body === '' ? '（这一轮没有消息）' : body}\n`
  )
}

/** 从一轮的 run 消息里挑出**给人读的两样**：回答正文 + 工具记录摘要（D336）。 */
function splitTurnMessages(messages: RunMessageView[]): {
  answer: string
  tools: { calls: number; results: number; byName: Array<[string, number]> }
} {
  const texts: string[] = []
  let calls = 0
  let results = 0
  const byName = new Map<string, number>()
  for (const m of messages) {
    if (m.type === 'text') {
      if (m.content.trim() !== '') texts.push(m.content.trim())
      continue
    }
    if (m.type === 'tool_use') {
      calls += 1
      const name = m.tool ?? '(未知)'
      byName.set(name, (byName.get(name) ?? 0) + 1)
      continue
    }
    if (m.type === 'tool_result') results += 1
  }
  return {
    answer: texts.join('\n\n'),
    tools: {
      calls,
      results,
      byName: [...byName.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    },
  }
}

/**
 * 一轮在**可读版**里的那一段：原话 + 回答，工具记录折叠成**一行**。
 *
 * 为什么折叠：真机上量过一轮 100 KB 的素材里，`[消息]` 只有 12 条，其余全是工具
 * 调用与结果（`ls -la`、整页 HTML…）。可读版的目的是"它知道这段对话干了什么、
 * 结论是什么"，证据那一层留在 `raw/`。
 */
function renderReadableTurn(params: {
  seq: number
  input: { label: string; text: string }
  answer: string
  tools: { calls: number; results: number; byName: Array<[string, number]> }
  rawRel: string
}): string {
  const { seq, input, answer, tools, rawRel } = params
  const lines: string[] = [`## 第 ${seq} 轮`, '', `**${input.label}**：${input.text}`, '']
  lines.push('**回答**：', '', answer === '' ? '（这一轮没有文字回答：只跑了工具，或者没跑起来）' : answer, '')
  if (tools.calls > 0) {
    const top = tools.byName
      .slice(0, 3)
      .map(([name, n]) => `${name} ×${String(n)}`)
      .join('、')
    const more = tools.byName.length > 3 ? ` 等 ${String(tools.byName.length)} 种` : ''
    lines.push(
      `> 执行记录：${String(tools.calls)} 次工具调用（${top}${more}）、` +
        `${String(tools.results)} 条结果 —— 原文见 \`${rawRel}\`。`,
      '',
    )
  }
  return lines.join('\n')
}

function turnOriginText(turn: ChatTurn): { label: string; text: string } {
  if (isHumanChatTurn(turn)) return { label: '使用者', text: turn.userText }
  if (isSystemChatTurn(turn)) return { label: '平台提示', text: turn.systemText }
  const sender =
    turn.origin.sender.kind === 'member'
      ? turn.origin.sender.memberId
      : turn.origin.sender.kind
  return {
    label: `团队消息 · ${sender}`,
    text: `（正文以 TeamMessage ${turn.teamMessageId} 为准，不冒充使用者原话。）`,
  }
}

/** 一份素材片段（`relPath` 相对 `material/`）。 */
export interface QuotedPiece {
  relPath: string
  /** `readable` = 默认要读的那份；`raw` = 证据（按轮）。 */
  kind: 'readable' | 'raw'
  text: string
}

/** 可读版的文件名（`quoted/<目录>.md`）。原始记录在同名目录的 `raw/` 下。 */
export function readablePathOf(ref: QuotedConversation): string {
  return `${ATTACHMENTS_ROOT}/${QUOTED_DIR}/${quotedDirOf(ref)}/${READABLE_FILE}`
}

/**
 * 可读版的文件名（放在**这段对话自己的目录里**）。
 *
 * ★★ D346（使用者）：① 「可读版与同名目录并列」看着像两个东西 ⇒ 收进目录；
 *   ② 名字要**英文**。叫 `transcript.md` 还与仓库里既有的约定一致——
 *   `MEMORY_TRANSCRIPT_FILE = 'transcript.md'`（整理记忆那一轮读的"整段对话"也是这个形状：
 *   说话人 + 原话 + 回答）。两处同名，读的人不用再学第二个词。
 */
export const READABLE_FILE = 'transcript.md'

/** 原始记录里某一轮的文件名（`quoted/<目录>/raw/<轮次三位>.md`）。 */
export function rawPathOf(ref: QuotedConversation, seq: number): string {
  return `${ATTACHMENTS_ROOT}/${QUOTED_DIR}/${quotedDirOf(ref)}/${RAW_DIR}/${String(seq).padStart(3, '0')}.md`
}

/**
 * 按引用记录从**库里**重新读，生成素材片段（去重：同一段对话的同一轮只出现一次）。
 *
 * 每段引用产出**两样**：
 *   · 一份**可读版**（`quoted/<目录>.md`）：原话 + 回答，工具记录折叠成一行；
 *   · 每轮一份**原始记录**（`quoted/<目录>/raw/<轮次>.md`）：完整证据。
 *
 * `mode === 'userOnly'` 时只留使用者原话（回答与执行记录都不带，可读版里明说省略了）。
 *
 * ## 可读版的长度上限（D336）
 *
 * 上限是**所有可读版加起来**的字符数（`MAX_READABLE_CHARS`）。超了就从**最早**的
 * 那一轮开始不放进可读版——但**如实地写一行**"更早的 N 轮没放进这里"，
 * 并且 `raw/` 里那一轮的原始记录**照样写**（证据不丢；要证据的人去读 raw）。
 * 不按轮数粗暴截断、也不静默丢：这两件事在本仓库都是错。
 */
export async function quotedMaterialPieces(
  store: Store,
  refs: readonly QuotedConversation[],
  /**
   * 工作根（`<workRoot>/chat-<对话 id>` 的父目录）。
   *
   * ★★ D347（使用者：「或者不用复制，只用告诉在 transcript.md 中标注原 workspace 的路径，如何？」）：
   * 引用**不复制**原对话工作目录里的文件，只把**那条路径**写进可读版的头部——
   * 模型读到就知道去哪儿找产物，而平台不搬任何字节（也就没有上限、没有重建、没有清理）。
   */
  workRoot: string,
): Promise<QuotedPiece[]> {
  const raws: QuotedPiece[] = []
  /** 每段引用：可读版的轮次块（按 seq 升序）+ 它自己的目录名。 */
  const blocks: Array<{
    ref: QuotedConversation
    turnBlocks: Array<{ seq: number; text: string }>
    omitted: number[]
    /** ★ D347：原对话的工作目录（写进可读版头部，不复制任何文件）。 */
    sourceWorkDir: string
  }> = []
  // 同一段对话的轮次只查一次库（引用 30 轮 = 1 次 listChatTurns）
  const turnsCache = new Map<string, ChatTurn[]>()

  for (const ref of refs) {
    const conversationId = String(ref.conversationId)
    let turns = turnsCache.get(conversationId)
    if (turns === undefined) {
      turns = await store.listChatTurns(ref.conversationId)
      turnsCache.set(conversationId, turns)
    }
    const bySeq = new Map(turns.map((t) => [t.seq, t]))
    const seen = new Set<number>()
    const turnBlocks: Array<{ seq: number; text: string }> = []
    /*
     * ★ D347：原对话的工作目录——自己指定的就是它，没指定就是自动分配的那个。
     * ★ D496：自动分配的那个现在**存在记录里**（`chat-<时间戳>`）；`workDir` 为 null
     *   只可能是老记录，那种才回落到按 id 推导的 `chat-<id>`。
     *   与 `submitChatTurn` 用的是**同一个** `resolveWorkDir`（两处各算一次就会漂）。
     */
    const sourceConversation = await store.getConversation(ref.conversationId)
    const sourceWorkDir = resolveWorkDir({
      requested: sourceConversation?.workDir ?? null,
      subject: { type: 'conversation', id: conversationId },
      fallbackId: conversationId,
      workRoot,
    }).path
    for (const seq of [...new Set(ref.seqs)].sort((a, b) => a - b)) {
      if (seen.has(seq)) continue
      seen.add(seq)
      const turn = bySeq.get(seq)
      /*
       * 轮次没了（被删 / 引用记录比库老）：**如实写一行**，而不是悄悄少一段。
       * "素材少了"和"素材本来就没有"在界面上长得一样，那是最难查的一类。
       */
      if (turn === undefined) {
        raws.push({
          relPath: rawPathOf(ref, seq),
          kind: 'raw',
          text: `# 《${ref.title}》· 第 ${seq} 轮\n\n> 这一轮在库里已经找不到了（对话被删或轮次被清）。\n`,
        })
        turnBlocks.push({
          seq,
          text: `## 第 ${seq} 轮\n\n> 这一轮在库里已经找不到了（对话被删或轮次被清）。\n`,
        })
        continue
      }
      if (ref.mode === 'userOnly' && !isHumanChatTurn(turn)) continue
      const { answer, tools } = await (async () => {
        if (turn.runId === null) {
          return { answer: '（这一轮没有跑起来）', tools: { calls: 0, results: 0, byName: [] } }
        }
        const messages = await store
          .listRunMessages(turn.runId)
          .catch(() => null)
        if (messages === null) {
          return { answer: '（这一轮的记录已经不在了）', tools: { calls: 0, results: 0, byName: [] } }
        }
        return splitTurnMessages(messages)
      })()
      const body =
        turn.runId === null
          ? '（这一轮没有跑起来）'
          : await store
              .listRunMessages(turn.runId)
              .then((messages) => formatRunMessages(String(turn.runId), messages))
              .catch(() => '（这一轮的记录已经不在了）')
      raws.push({
        relPath: rawPathOf(ref, seq),
        kind: 'raw',
        text: renderRawTurn({ title: ref.title, conversationId, turn, body }),
      })
      const rawRel = rawPathOf(ref, seq)
      const input = turnOriginText(turn)
      turnBlocks.push({
        seq,
        text:
          ref.mode === 'userOnly'
            ? `## 第 ${seq} 轮\n\n**${input.label}**：${humanTextOf(turn) ?? input.text}\n`
            : renderReadableTurn({ seq, input, answer, tools, rawRel }),
      })
    }
    blocks.push({ ref, turnBlocks, omitted: [], sourceWorkDir })
  }

  // 可读版总长上限：从最早的轮次开始不放进可读版（raw 照写）
  let total = blocks.reduce((n, b) => n + b.turnBlocks.reduce((m, x) => m + x.text.length, 0), 0)
  let guard = 0
  while (total > MAX_READABLE_CHARS && guard < 10_000) {
    guard += 1
    const target = blocks.find((b) => b.turnBlocks.length > 1)
    if (target === undefined) break
    const dropped = target.turnBlocks.shift()!
    target.omitted.push(dropped.seq)
    total -= dropped.text.length
  }

  const readable: QuotedPiece[] = blocks.map(({ ref, turnBlocks, omitted, sourceWorkDir }) => {
    const head = [
      `# 《${ref.title}》（引用的素材 · 可读版）`,
      '',
      `> 来自另一个对话（\`${String(ref.conversationId)}\`），共 ${String(turnBlocks.length + omitted.length)} 轮。`,
      '> 它**不是**你在这个对话里说过的话——写依据时按这个出处说。',
      ref.mode === 'userOnly'
        ? '> 这一份**只带使用者的原话**（回答与执行记录没带）。'
        : '> 工具调用与结果折叠成了每轮末尾那一行；要看证据读 `raw/` 下同轮次的文件。',
      /*
       * ★★ D347：**原对话的工作目录**（不复制，只写路径）。
       *   为什么这样够：引用要的是"那段对话的上下文"，而它的产物（写的文章、生的页面）
       *   本来就在本机那个目录里，模型需要时自己读即可——搬一份进来只会带来上限、重建、
       *   清理三个新问题，而源目录一被清理，快照也就不再是"最新"的那个。
       * ⚠️ 措辞保持中性（"产物如果还在"）：那个目录可能被清理过，也可能压根没产出过东西。
       * ⚠️ 若那段对话的 workDir 是使用者**指定的仓库**，这里写出的就是那个仓库根——
       *   照写（模型本来就能读它），但不宣称"它的产物都在那儿"。
       */
      `> 原对话的工作目录：\`${sourceWorkDir}\``,
      '> （它的产物如果还在，就在那儿；目录可能已经被清理——读不到就如实说读不到）',
      omitted.length > 0
        ? `> 更早的 ${omitted.length} 轮（第 ${omitted.join('、')} 轮）太长，没放进这一份可读版——原文在 \`${QUOTED_DIR}/${quotedDirOf(ref)}/${RAW_DIR}/\` 下。`
        : null,
      '',
    ].filter((x): x is string => x !== null)
    return {
      relPath: readablePathOf(ref),
      kind: 'readable' as const,
      text: `${head.join('\n')}\n${turnBlocks.map((b) => b.text).join('\n')}`,
    }
  })

  return [...readable, ...raws]
}

/*
 * ⚠️ D337：这里原来有 `pointerFor()`——把"这次引用了什么"拼成**一行指针**，由
 *   `chat.ts` 拼在 `prompt` 前面。使用者 2026-11 明确否掉：「不要偷偷修改 prompt，
 *   一定要呈现在模版中」。现在引用只是 `kind:'quote'` 的一种附件，由模版的**第 ④ 块**
 *   （`{{attachments}}`）宣告；`quoteScopeText()` 仍然保留，界面与附件清单共用同一份说法。
 */

/** 「整段，N 轮 / 最近 N 轮 / 第 3、5 轮 / 只带原话」——界面与附件清单共用同一份说法。 */
export function quoteScopeText(ref: QuotedConversation): string {
  if (ref.mode === 'userOnly') return `只带原话，${String(ref.seqs.length)} 轮`
  if (ref.mode === 'recent') return `最近 ${String(ref.seqs.length)} 轮`
  const sorted = [...ref.seqs].sort((a, b) => a - b)
  // 连续的整段就写"整段"
  const contiguous = sorted.every((s, i) => i === 0 || s === sorted[i - 1]! + 1)
  if (contiguous && sorted.length > 1) return `整段，${String(sorted.length)} 轮`
  return `第 ${sorted.join('、')} 轮`
}

/**
 * 把引用落成工作目录里的 `material/quoted/…`，并刷新那个目录自己的索引。
 *
 * 索引按**盘上实际有什么**重扫，而不是只写这次那几段：上一次引用的素材还在
 * （agent 这一轮可能仍要读它）——★ D346 起不再维护索引页，见下面那段说明。
 */
export async function writeQuotedMaterial(params: {
  workDir: string
  refs: readonly QuotedConversation[]
  store: Store
  /**
   * ★ D347：算"原对话的工作目录"要它。
   * ★ D496：自动分配那条路读的是记录里的 `workDir`（老记录才按 `<workRoot>/chat-<id>` 推导）。
   */
  workRoot: string
}): Promise<{ files: string[] }> {
  const { workDir, refs, store, workRoot } = params
  if (refs.length === 0) return { files: [] }
  const pieces = await quotedMaterialPieces(store, refs, workRoot)
  // 写入是并发的（份数不多：每段引用 1 份可读版 + 每轮 1 份 raw）
  await Promise.all(
    pieces.map(async (piece) => {
      // ★ D337：`piece.relPath` 已经带 `attachments/` 前缀（见 `readablePathOf`）
      const abs = join(workDir, piece.relPath)
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, piece.text, 'utf8')
    }),
  )
  /*
   * ⚠️ D337：这里原来还返回 `pointer`（拼进 prompt 的那一行）。现在**没有指针**了——
   *   附件清单由模版第 ④ 块渲染（`renderAttachments`），`chat.ts` 一个字都不拼。
   */
  return { files: pieces.map((p) => p.relPath) }
}

/*
 * ⚠️ D346（使用者：「`00-README.md` 是否可删除，感觉没有必要」）：这里原来有一个
 *   索引页 `quoted/00-README.md`（按盘上实际有什么重扫，列出每一段引用与它的轮次）。
 *
 * 为什么可以删：它能说的那几件事，别处都已经说了——
 *   · **这一轮带了什么**：投递的第 ③ 块（`{{attachments}}`）里写着名字与路径；
 *   · **这份材料是谁的、不是你说的话**：每一份可读版自己的文件头里就写着；
 *   · **目录里还有什么**：`ls` 一下就是，而且路径里已经带着对话名。
 * 多维护一份"盘上有什么"的清单，就是多一处会与盘上不一致的地方。
 */


/**
 * 校验并归一 HTTP 里传上来的 `quotedTurns`（**在这里就把话说清楚**，别等落盘才发现）。
 *
 * 标题一律取**库里的当前标题**（不信任客户端带来的那份）：引用记录是证据，
 * 客户端可以过期、也可以造假，而库里那份是这件事的事实。
 */
export async function resolveQuotedTurns(
  store: Store,
  workspaceId: WorkspaceId,
  selfConversationId: string,
  raw: unknown,
): Promise<
  { ok: true; refs: QuotedConversation[] } | { ok: false; code: string; error: string }
> {
  if (raw === undefined || raw === null) return { ok: true, refs: [] }
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'quote_bad', error: '"quotedTurns" 应当是一个数组' }
  }
  if (raw.length === 0) return { ok: true, refs: [] }
  const refs: QuotedConversation[] = []
  let turnCount = 0
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      return { ok: false, code: 'quote_bad', error: '"quotedTurns" 里每一项都要是对象' }
    }
    const obj = item as Record<string, unknown>
    const conversationId = typeof obj.conversationId === 'string' ? obj.conversationId.trim() : ''
    if (conversationId === '') {
      return { ok: false, code: 'quote_bad', error: '引用的对话缺 conversationId' }
    }
    if (conversationId === selfConversationId) {
      /*
       * 引用自己：没有意义，而且会让素材里出现"这段对话里的这一段"——
       * 起草者读到两份一样的东西时，没法判断哪份是"来源"。
       */
      return { ok: false, code: 'quote_self', error: '不能引用这条对话自己' }
    }
    const conversation: Conversation | null = await store.getConversation(
      conversationId as Conversation['id'],
    )
    if (!conversation || conversation.workspaceId !== workspaceId) {
      return {
        ok: false,
        code: 'quote_not_found',
        error: `引用的那段对话不在了（${conversationId}）`,
      }
    }
    /*
     * ★ D336：**两种来路**，都归一成一份 `seqs` 快照：
     *   · 界面现在只发 `{ conversationId, mode }`（整段 / 最近 N 轮 / 只带原话）——
     *     具体是哪几轮由**服务端**按此刻库里的轮次算，客户端不必也不该先读一遍；
     *   · 老形状（显式 `seqs`）照收：已验证过的引用记录、以及"就这几轮"的调用方。
     */
    const modeRaw = obj.mode
    if (modeRaw !== undefined && !QUOTE_MODES.includes(modeRaw as QuoteMode)) {
      return {
        ok: false,
        code: 'quote_bad_mode',
        error: `引用的范围只能是 ${QUOTE_MODES.join(' / ')}（收到 ${JSON.stringify(modeRaw)}）`,
      }
    }
    const mode = (modeRaw as QuoteMode | undefined) ?? 'all'
    const allTurns = await store.listChatTurns(conversation.id)
    const allSeqs = allTurns.map((t) => t.seq).sort((a, b) => a - b)
    const rawSeqs = Array.isArray(obj.seqs) ? obj.seqs : []
    const givenSeqs = [
      ...new Set(
        rawSeqs
          .map((s) => (typeof s === 'number' ? s : Number(s)))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ].sort((a, b) => a - b)
    /*
     * 有显式 seqs 就用它（并校验都在库里）；没有就按 mode 从库里算——
     * 这正是"整段引用"要的东西，界面不该为了选一次而先把整段轮次读一遍。
     */
    const seqs =
      givenSeqs.length > 0
        ? givenSeqs
        : mode === 'recent'
          ? allSeqs.slice(-RECENT_TURNS)
          : allSeqs
    if (seqs.length === 0) {
      return {
        ok: false,
        code: 'quote_empty',
        error: `《${conversation.title}》还没有任何轮次，没有可引用的内容`,
      }
    }
    const existing = new Set(allSeqs)
    const missing = seqs.filter((s) => !existing.has(s))
    if (missing.length > 0) {
      return {
        ok: false,
        code: 'quote_turn_missing',
        error: `《${conversation.title}》没有第 ${missing.join('、')} 轮`,
      }
    }
    turnCount += seqs.length
    refs.push({ conversationId: conversation.id, title: conversation.title, seqs, mode })
  }
  /*
   * ⚠️ D336：这里原来有一条"一次最多 30 轮"的拒绝。整段引用之后它就成了拦路石
   *   （一段正常的 40 轮对话直接引不了），而真正要防的是"可读版大到读不动"——
   *   那条改由 `MAX_READABLE_CHARS` 在落盘时管（超了明说哪几轮没进可读版，
   *   raw 不截断）。所以只留"段数"这一个上限。
   */
  void turnCount
  return { ok: true, refs }
}

/** 引用范围（D336）：整段 / 最近 N 轮 / 只带使用者原话。 */
export const QUOTE_MODES = ['all', 'recent', 'userOnly'] as const
export type QuoteMode = (typeof QUOTE_MODES)[number]
