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
import { formatRunMessages, type RunMessageView } from './run-text.ts'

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

/**
 * 一段对话引用多少段的上限：再多就不是"引用"而是"搬家"了（也会把工作目录撑爆）。
 *
 * ⚠️ D336：**轮次上限从"30 轮拒绝"改成"可读版长度上限"**（见
 *   `MAX_READABLE_CHARS`）。理由是引用现在默认整段：一段 40 轮的正常对话不该被
 *   挡回去（那正是使用者嫌"太细"的来源）；而真正要防的是"可读版大到没人读得动"，
 *   那用**字符数**判最准。raw 不受这个上限约束（证据不截断）。
 */
export const MAX_QUOTED_CONVERSATIONS = 5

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
  return (
    `# 《${title}》· 第 ${turn.seq} 轮（原始记录）\n\n` +
    `> 这一段来自**另一个对话**（\`${conversationId}\`），是引用进来的素材。\n` +
    `> 它**不是**你在这个对话里说过的话——写依据时按这个出处说。\n\n` +
    `## 使用者\n\n${turn.userText}\n\n` +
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
  userText: string
  answer: string
  tools: { calls: number; results: number; byName: Array<[string, number]> }
  rawRel: string
}): string {
  const { seq, userText, answer, tools, rawRel } = params
  const lines: string[] = [`## 第 ${seq} 轮`, '', `**使用者**：${userText}`, '']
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

/** 一份素材片段（`relPath` 相对 `material/`）。 */
export interface QuotedPiece {
  relPath: string
  /** `readable` = 默认要读的那份；`raw` = 证据（按轮）。 */
  kind: 'readable' | 'raw'
  text: string
}

/** 可读版的文件名（`quoted/<目录>.md`）。原始记录在同名目录的 `raw/` 下。 */
export function readablePathOf(ref: QuotedConversation): string {
  return `${ATTACHMENTS_ROOT}/${QUOTED_DIR}/${quotedDirOf(ref)}.md`
}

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
): Promise<QuotedPiece[]> {
  const raws: QuotedPiece[] = []
  /** 每段引用：可读版的轮次块（按 seq 升序）+ 它自己的目录名。 */
  const blocks: Array<{ ref: QuotedConversation; turnBlocks: Array<{ seq: number; text: string }>; omitted: number[] }> = []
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
      turnBlocks.push({
        seq,
        text:
          ref.mode === 'userOnly'
            ? `## 第 ${seq} 轮\n\n**使用者**：${turn.userText}\n`
            : renderReadableTurn({ seq, userText: turn.userText, answer, tools, rawRel }),
      })
    }
    blocks.push({ ref, turnBlocks, omitted: [] })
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

  const readable: QuotedPiece[] = blocks.map(({ ref, turnBlocks, omitted }) => {
    const head = [
      `# 《${ref.title}》（引用的素材 · 可读版）`,
      '',
      `> 来自另一个对话（\`${String(ref.conversationId)}\`），共 ${String(turnBlocks.length + omitted.length)} 轮。`,
      '> 它**不是**你在这个对话里说过的话——写依据时按这个出处说。',
      ref.mode === 'userOnly'
        ? '> 这一份**只带使用者的原话**（回答与执行记录没带）。'
        : '> 工具调用与结果折叠成了每轮末尾那一行；要看证据读 `raw/` 下同轮次的文件。',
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
 * （agent 这一轮可能仍要读它），索引不列它就成了"存在但没人知道"。
 */
export async function writeQuotedMaterial(params: {
  workDir: string
  refs: readonly QuotedConversation[]
  store: Store
}): Promise<{ files: string[] }> {
  const { workDir, refs, store } = params
  if (refs.length === 0) return { files: [] }
  const root = join(workDir, ATTACHMENTS_ROOT, QUOTED_DIR)
  const pieces = await quotedMaterialPieces(store, refs)
  // 写入是并发的（份数不多：每段引用 1 份可读版 + 每轮 1 份 raw）
  await Promise.all(
    pieces.map(async (piece) => {
      // ★ D337：`piece.relPath` 已经带 `attachments/` 前缀（见 `readablePathOf`）
      const abs = join(workDir, piece.relPath)
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, piece.text, 'utf8')
    }),
  )
  await writeFile(join(root, '00-README.md'), await renderIndex(root), 'utf8')
  /*
   * ⚠️ D337：这里原来还返回 `pointer`（拼进 prompt 的那一行）。现在**没有指针**了——
   *   附件清单由模版第 ④ 块渲染（`renderAttachments`），`chat.ts` 一个字都不拼。
   */
  return { files: pieces.map((p) => p.relPath) }
}

/** 扫一遍 `material/quoted/` 生成索引（一段对话一行：可读版 + 原始记录在哪）。 */
async function renderIndex(root: string): Promise<string> {
  let entries: string[] = []
  try {
    entries = (await readdir(root, { withFileTypes: true }))
      .map((e) => ({ name: e.name, dir: e.isDirectory() }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => (e.dir ? `${e.name}/` : e.name))
  } catch {
    entries = []
  }
  const lines: string[] = [
    '# 引用的素材（material/quoted/）',
    '',
    '这些是**别的对话**里的原话与执行记录，由平台在你引用它们的那一轮之前落盘。',
    '它们**不是**你在这个对话里说过的话——写依据时要按每份文件头的出处说。',
    '',
    '- `<名字>.md` —— **可读版**（原话 + 回答，工具记录折叠成一行）：先读它；',
    `- \`<名字>/${RAW_DIR}/\` —— **原始记录**（含工具调用与结果）：要看证据/复现某一步时读。`,
    '',
  ]
  for (const entry of entries) {
    if (entry.endsWith('.md')) continue
    const dir = entry.slice(0, -1)
    let seqs: string[] = []
    try {
      seqs = (await readdir(join(root, dir, RAW_DIR)))
        .filter((f) => f.endsWith('.md'))
        .map((f) => String(Number(f.replace(/\.md$/, '')) || '').trim())
        .filter((s) => s !== '')
        .sort((a, b) => Number(a) - Number(b))
    } catch {
      seqs = []
    }
    lines.push(
      `- \`${QUOTED_DIR}/${dir}.md\` —— 可读版（原始记录在 \`${QUOTED_DIR}/${dir}/${RAW_DIR}/\`，` +
        (seqs.length === 0 ? '空）' : `第 ${seqs.join('、')} 轮）`),
    )
  }
  lines.push('')
  return lines.join('\n')
}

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
  if (raw.length > MAX_QUOTED_CONVERSATIONS) {
    return {
      ok: false,
      code: 'quote_too_many',
      error: `一次最多引用 ${MAX_QUOTED_CONVERSATIONS} 段对话（现在给了 ${raw.length} 段）`,
    }
  }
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
