/**
 * 引用素材：把**别的对话**里的若干轮带进这一轮（D320）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么素材落在工作目录里，而不是塞进第一句话
 * ══════════════════════════════════════════════════════════════════
 *
 * 已退场的沉淀（D333）当年为同一件事定过规矩（原 `crystallize-material.ts` 头注的三条理由：
 * 长对话撑爆 prompt / 不能回查 / 人看不见）。这里照抄那个形状：
 *
 *   · **第一句话只给指针**（`pointerFor()` 那一行）；
 *   · 正文落成 `material/quoted/<标题-短id>/<轮次>.md`，agent 用工具按需读；
 *   · 人也能在界面上翻到同一份文件。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么目录挂在 `material/` 下、但必须放在它不碰的子目录里
 * ══════════════════════════════════════════════════════════════════
 *
 * `material/` 已经有一个写者：`material-seed.ts` 的 `seedMaterial`——生成者对话
 * 每次起 run 前会 `rm`+`cp` **具体的资料包目录**并重写顶层 `material/README.md`。
 * 所以：
 *   · 引用落在 `material/quoted/`（它不碰这个名字），将来两边互不影响；
 *   · **顶层 `material/README.md` 只留那一个写者**——两个写者写同一份文件迟早分叉
 *     （本仓库最怕这个）。所以引用目录自带一份 `material/quoted/00-README.md`。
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
import { join } from 'node:path'
import type { Store } from '@agentdeck/domain'
import type { ChatTurn, Conversation, QuotedConversation, WorkspaceId } from '@agentdeck/protocol'
import { formatRunMessages } from './run-text.ts'

/** 引用素材的目录（相对工作目录的 `material/`）。 */
export const QUOTED_DIR = 'quoted'

/** 一份素材片段（`relPath` 相对 `material/`）。 */
export interface QuotedPiece {
  relPath: string
  text: string
}

/** 一轮引用的数量上限：再多就不是"引用"而是"搬家"了（也会把工作目录撑爆）。 */
export const MAX_QUOTED_CONVERSATIONS = 5
export const MAX_QUOTED_TURNS = 30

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

/** 一轮的正文（`relPath` = `quoted/<目录>/<轮次>.md`）。 */
function renderQuotedTurn(params: {
  title: string
  conversationId: string
  turn: ChatTurn
  body: string
}): string {
  const { title, conversationId, turn, body } = params
  return (
    `# 《${title}》· 第 ${turn.seq} 轮\n\n` +
    `> 这一段来自**另一个对话**（\`${conversationId}\`），是引用进来的素材。\n` +
    `> 它**不是**你在这个对话里说过的话——写依据时按这个出处说。\n\n` +
    `## 使用者\n\n${turn.userText}\n\n` +
    `## 执行记录\n\n${body === '' ? '（这一轮没有消息）' : body}\n`
  )
}

/**
 * 按引用记录从**库里**重新读，生成素材片段（去重：同一段对话的同一轮只出现一次）。
 *
 * 这是唯一一处把引用变成文本的地方——聊天工作目录里那份、沉淀的素材目录里那份，
 * 都是它的输出（一份实现，两处落盘）。
 */
export async function quotedMaterialPieces(
  store: Store,
  refs: readonly QuotedConversation[],
): Promise<QuotedPiece[]> {
  const pieces: QuotedPiece[] = []
  const seen = new Set<string>()
  // 同一段对话的轮次只查一次库（引用 5 轮 = 1 次 listChatTurns）
  const turnsCache = new Map<string, ChatTurn[]>()

  for (const ref of refs) {
    const conversationId = String(ref.conversationId)
    let turns = turnsCache.get(conversationId)
    if (turns === undefined) {
      turns = await store.listChatTurns(ref.conversationId)
      turnsCache.set(conversationId, turns)
    }
    const bySeq = new Map(turns.map((t) => [t.seq, t]))
    const dir = quotedDirOf(ref)
    for (const seq of [...new Set(ref.seqs)].sort((a, b) => a - b)) {
      if (seen.has(`${dir}\u0000${seq}`)) continue
      seen.add(`${dir}\u0000${seq}`)
      const turn = bySeq.get(seq)
      /*
       * 轮次没了（被删 / 引用记录比库老）：**如实写一行**，而不是悄悄少一段。
       * "素材少了"和"素材本来就没有"在界面上长得一样，那是最难查的一类。
       */
      if (turn === undefined) {
        pieces.push({
          relPath: `${QUOTED_DIR}/${dir}/${String(seq).padStart(3, '0')}.md`,
          text: `# 《${ref.title}》· 第 ${seq} 轮\n\n> 这一轮在库里已经找不到了（对话被删或轮次被清）。\n`,
        })
        continue
      }
      /*
       * 那一轮的记录**不在了**（run 被清理 / 老数据）也要如实写一行：素材少了
       * 和素材本来就没有，在界面上长得一样，是最难查的一类。这里不抛——一段引用
       * 缺失不该让整份素材写不出来。
       */
      const body =
        turn.runId === null
          ? '（这一轮没有跑起来）'
          : await store
              .listRunMessages(turn.runId)
              .then((messages) => formatRunMessages(String(turn.runId), messages))
              .catch(() => '（这一轮的记录已经不在了）')
      pieces.push({
        relPath: `${QUOTED_DIR}/${dir}/${String(seq).padStart(3, '0')}.md`,
        text: renderQuotedTurn({
          title: ref.title,
          conversationId,
          turn,
          body,
        }),
      })
    }
  }
  return pieces
}

/** 指针那一行（进第一句话）。没有引用 ⇒ `null`（调用方据此决定加不加）。 */
export function pointerFor(refs: readonly QuotedConversation[]): string | null {
  if (refs.length === 0) return null
  const 谁 = refs
    .map((r) => `《${r.title}》第 ${r.seqs.slice().sort((a, b) => a - b).join('、')} 轮`)
    .join('；')
  return (
    `（这次引用了别的对话的素材：\`material/${QUOTED_DIR}/\` 下的 ${谁}。` +
    `它们**不是你在这个对话里说过的话**；要写清依据时先读它们。）`
  )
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
}): Promise<{ pointer: string | null; files: string[] }> {
  const { workDir, refs, store } = params
  if (refs.length === 0) return { pointer: null, files: [] }
  const root = join(workDir, 'material', QUOTED_DIR)
  const pieces = await quotedMaterialPieces(store, refs)
  const dirs = new Set<string>()
  for (const piece of pieces) {
    const dir = piece.relPath.split('/')[1] ?? ''
    dirs.add(dir)
    const abs = join(root, dir)
    await mkdir(abs, { recursive: true })
    await writeFile(join(workDir, 'material', piece.relPath), piece.text, 'utf8')
  }
  await writeFile(join(root, '00-README.md'), await renderIndex(root, dirs), 'utf8')
  return { pointer: pointerFor(refs), files: pieces.map((p) => `material/${p.relPath}`) }
}

/** 扫一遍 `material/quoted/` 生成索引（标题来自每段的 `00-README.md` 之外的文件名）。 */
async function renderIndex(root: string, justWritten: ReadonlySet<string>): Promise<string> {
  let entries: string[] = []
  try {
    entries = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
  } catch {
    entries = [...justWritten].sort()
  }
  const lines: string[] = [
    '# 引用的素材（material/quoted/）',
    '',
    '这些是**别的对话**里的原话与执行记录，由平台在你引用它们的那一轮之前落盘。',
    '它们**不是**你在这个对话里说过的话——写依据时要按每份文件头的出处说。',
    '',
  ]
  for (const dir of entries) {
    let seqs: string[] = []
    try {
      seqs = (await readdir(join(root, dir)))
        .filter((f) => f.endsWith('.md'))
        .map((f) => String(Number(f.replace(/\.md$/, '')) || '').trim())
        .filter((s) => s !== '')
        .sort((a, b) => Number(a) - Number(b))
    } catch {
      seqs = []
    }
    lines.push(
      `- \`${QUOTED_DIR}/${dir}/\` —— 第 ${seqs.join('、')} 轮` +
        (seqs.length === 0 ? '（空）' : ''),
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
    const rawSeqs = Array.isArray(obj.seqs) ? obj.seqs : []
    const seqs = [
      ...new Set(
        rawSeqs
          .map((s) => (typeof s === 'number' ? s : Number(s)))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ].sort((a, b) => a - b)
    if (seqs.length === 0) {
      return { ok: false, code: 'quote_empty', error: `《${conversation.title}》没选任何一轮` }
    }
    const existing = new Set((await store.listChatTurns(conversation.id)).map((t) => t.seq))
    const missing = seqs.filter((s) => !existing.has(s))
    if (missing.length > 0) {
      return {
        ok: false,
        code: 'quote_turn_missing',
        error: `《${conversation.title}》没有第 ${missing.join('、')} 轮`,
      }
    }
    turnCount += seqs.length
    if (turnCount > MAX_QUOTED_TURNS) {
      return {
        ok: false,
        code: 'quote_too_many',
        error: `一次最多引用 ${MAX_QUOTED_TURNS} 轮（现在 ${turnCount} 轮）——再多就不是"引用"而是搬家了`,
      }
    }
    refs.push({ conversationId: conversation.id, title: conversation.title, seqs })
  }
  return { ok: true, refs }
}
