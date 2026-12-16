import type { MemoryEntry, MemoryKind, RunMessage } from '@agentdeck/protocol'
import { MEMORY_TEXT_MAX, looksLikeSecret, redactSecrets } from './memory.ts'

/** 记忆类型的显示名（写进 `existing-memory.md` 给人/给模型看；与界面上的词一致）。 */
const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  preference: '偏好',
  fact: '事实',
  lesson: '教训',
  commitment: '约定',
}

/**
 * 「整理成记忆」的分析层（分批第 243 批）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不是"把我说过的话列出来让人勾"
 * ══════════════════════════════════════════════════════════════════
 *
 * 第一版（第 240 批）就是这么做的：把**人在这段对话里说过的话**逐字列出来，勾哪几句。
 * 它的好处是"平台不生成任何内容"，坏处是**几乎没用**：
 *
 *   · 原话是"这次"的话（"帮我改一下第 3 行的那个变量"），勾了也不是经验；
 *   · 真正值得记的那句往往**夹在**长段消息中间，靠人自己再读一遍整段对话去挑；
 *   · 而 agent 自己在对话里说过的判断（"这个仓库用 pnpm、别用 npm"）根本不在候选里
 *     ——它恰恰是最该记的。
 *
 * 使用者的原话：「类似沉淀技能一样，分析整段对话，然后整理出要添加的记忆」。
 * 所以现在是一条**分析 run**：把整段对话落成 `transcript.md`，让 agent 读完，
 * 只吐 JSON；平台解析成候选条目，摆给人在界面上勾/改/删，**人确认才写入**。
 *
 * ★ 只有人能写这条铁律没变：分析产出的是**候选**，不是记忆。它没有写权限，
 *   写得进去的只有人按下那一下（`POST /api/agents/{id}/memory`）。
 */

/** 落盘给 agent 读的对话正文上限（字符）。超了按"留最近"截断并**如实说明**。 */
export const TIDY_TRANSCRIPT_MAX_CHARS = 30_000
/** 一次最多收多少条候选（与每轮注入的预算同一量级：太多等于没挑）。 */
export const TIDY_MAX_CANDIDATES = 12
/** 一次整理最多保留多少条可核对证据；超出会如实记在 summary.omitted 里。 */
export const TIDY_EVIDENCE_MAX_ITEMS = 240
export const TIDY_EVIDENCE_ITEM_MAX_CHARS = 8_000
export const MEMORY_FOCUS_MAX_CHARS = 200

export const MEMORY_DIRECTIONS = ['human', 'correction', 'doc', 'success', 'refresh'] as const
export type MemoryDirection = (typeof MEMORY_DIRECTIONS)[number]
export const DEFAULT_MEMORY_DIRECTIONS: readonly MemoryDirection[] = ['human', 'correction', 'doc']

export type MemoryEvidenceSource = 'human' | 'doc' | 'practice'

export interface MemoryEvidenceItem {
  id: string
  source: MemoryEvidenceSource
  /** 给人看的位置名，例如「你说 · 第 2 轮」或「Read · src/app.ts」。 */
  label: string
  /** 文件路径 / URL / 工具名；没有时为 null。 */
  locator: string | null
  /** 平台真正交给分析者的原文（可能因上限截断）。 */
  text: string
  turnSeq: number | null
  messageSeq: number | null
  tool: string | null
  truncated: boolean
}

export interface TidyEvidenceSummary {
  humanMessages: number
  docSources: number
  docSegments: number
  practiceEvents: number
  failures: number
  missingOriginal: number
  truncated: number
  existingMemory: number
  omitted: number
}

export interface TidyEvidenceSnapshot {
  items: MemoryEvidenceItem[]
  summary: TidyEvidenceSummary
}

export interface TidyEvidenceCitation {
  id: string
  label: string
  locator: string | null
  quote: string
  truncated: boolean
}

export interface TidyEvidenceTurn {
  seq: number
  userText: string
  messages: readonly RunMessage[]
}

export interface MemoryAnalysisSnapshot {
  version: 1
  directions: MemoryDirection[]
  focus: string | null
  evidence: TidyEvidenceSnapshot
  subjectTexts: string[]
  createdAt: number
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** 读取某次分析自己保存的参数与证据；文件损坏时返回 null，由调用方决定是否兼容旧结果。 */
export function parseMemoryAnalysisSnapshot(raw: unknown): MemoryAnalysisSnapshot | null {
  const record = recordOf(raw)
  if (record === null || record.version !== 1) return null
  const request = parseMemoryDirectionRequest(record, [])
  if (!request.ok || request.value.directions.length === 0) return null
  const evidenceRecord = recordOf(record.evidence)
  const summaryRecord = recordOf(evidenceRecord?.summary)
  if (evidenceRecord === null || summaryRecord === null || !Array.isArray(evidenceRecord.items)) return null
  const requiredCounts = [
    'humanMessages',
    'docSources',
    'docSegments',
    'practiceEvents',
    'failures',
    'missingOriginal',
    'truncated',
    'existingMemory',
    'omitted',
  ] as const
  if (!requiredCounts.every((key) => nonnegativeInteger(summaryRecord[key]))) return null
  const items: MemoryEvidenceItem[] = []
  for (const rawItem of evidenceRecord.items) {
    const item = recordOf(rawItem)
    if (
      item === null ||
      typeof item.id !== 'string' ||
      !['human', 'doc', 'practice'].includes(String(item.source)) ||
      typeof item.label !== 'string' ||
      !(item.locator === null || typeof item.locator === 'string') ||
      typeof item.text !== 'string' ||
      !(item.turnSeq === null || nonnegativeInteger(item.turnSeq)) ||
      !(item.messageSeq === null || nonnegativeInteger(item.messageSeq)) ||
      !(item.tool === null || typeof item.tool === 'string') ||
      typeof item.truncated !== 'boolean'
    ) {
      return null
    }
    items.push({
      id: item.id,
      source: item.source as MemoryEvidenceSource,
      label: redactSecrets(item.label),
      locator: item.locator === null ? null : redactSecrets(item.locator),
      text: redactSecrets(item.text),
      turnSeq: item.turnSeq,
      messageSeq: item.messageSeq,
      tool: item.tool,
      truncated: item.truncated,
    })
  }
  if (
    !Array.isArray(record.subjectTexts) ||
    !record.subjectTexts.every((value): value is string => typeof value === 'string') ||
    typeof record.createdAt !== 'number' ||
    !Number.isFinite(record.createdAt)
  ) {
    return null
  }
  return {
    version: 1,
    directions: request.value.directions,
    focus: request.value.focus,
    evidence: {
      items,
      summary: {
        humanMessages: summaryRecord.humanMessages as number,
        docSources: summaryRecord.docSources as number,
        docSegments: summaryRecord.docSegments as number,
        practiceEvents: summaryRecord.practiceEvents as number,
        failures: summaryRecord.failures as number,
        missingOriginal: summaryRecord.missingOriginal as number,
        truncated: summaryRecord.truncated as number,
        existingMemory: summaryRecord.existingMemory as number,
        omitted: summaryRecord.omitted as number,
      },
    },
    subjectTexts: record.subjectTexts.map(redactSecrets),
    createdAt: record.createdAt,
  }
}

export type MemoryDirectionRequest = {
  directions: MemoryDirection[]
  focus: string | null
}

export type MemoryDirectionRequestResult =
  | { ok: true; value: MemoryDirectionRequest }
  | { ok: false; code: string; error: string }

/** 校验开始分析时的方向与重点。服务端重新算证据，这些字段只决定本轮关注范围。 */
export function parseMemoryDirectionRequest(
  raw: unknown,
  fallback: readonly MemoryDirection[] = DEFAULT_MEMORY_DIRECTIONS,
): MemoryDirectionRequestResult {
  const body = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const rawDirections = body.directions
  let directions: MemoryDirection[]
  if (rawDirections === undefined) {
    directions = [...fallback]
  } else {
    if (!Array.isArray(rawDirections) || rawDirections.length === 0) {
      return { ok: false, code: 'directions_required', error: '至少选择一个想留下的方向。' }
    }
    const picked = new Set<MemoryDirection>()
    for (const value of rawDirections) {
      if (typeof value !== 'string' || !MEMORY_DIRECTIONS.includes(value as MemoryDirection)) {
        return { ok: false, code: 'directions_invalid', error: '方向里有不认识的选项。' }
      }
      picked.add(value as MemoryDirection)
    }
    directions = MEMORY_DIRECTIONS.filter((value) => picked.has(value))
  }

  const rawFocus = body.focus
  let focus: string | null = null
  if (rawFocus !== undefined && rawFocus !== null) {
    if (typeof rawFocus !== 'string') {
      return { ok: false, code: 'focus_invalid', error: '本次重点必须是文字。' }
    }
    const trimmed = rawFocus.trim()
    if (trimmed.length > MEMORY_FOCUS_MAX_CHARS) {
      return {
        ok: false,
        code: 'focus_too_long',
        error: `本次重点最多 ${String(MEMORY_FOCUS_MAX_CHARS)} 字。`,
      }
    }
    focus = trimmed === '' ? null : redactSecrets(trimmed)
  }
  return { ok: true, value: { directions, focus } }
}

function stringField(record: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (record === null) return null
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return null
}

function documentLocator(tool: string | null, input: Record<string, unknown> | null): string | null {
  if (tool === null || !/(read|fetch|open|view)/i.test(tool)) return null
  const locator = stringField(input, ['file_path', 'filePath', 'path', 'url', 'uri', 'target'])
  return locator === null ? null : redactSecrets(locator)
}

function trimEvidenceText(text: string): { text: string; truncated: boolean } {
  if (text.length <= TIDY_EVIDENCE_ITEM_MAX_CHARS) return { text, truncated: false }
  return { text: text.slice(0, TIDY_EVIDENCE_ITEM_MAX_CHARS), truncated: true }
}

/** 只从实际 run 消息里收证据；智能体的最终回答刻意不进入资料或实践证据。 */
export function buildTidyEvidence(
  turns: readonly TidyEvidenceTurn[],
  existingMemory = 0,
): TidyEvidenceSnapshot {
  const items: MemoryEvidenceItem[] = []
  let nextHuman = 1
  let nextDoc = 1
  let nextPractice = 1
  let omitted = 0
  let humanMessages = 0
  let docSegments = 0
  let practiceEvents = 0
  let failures = 0
  let missingOriginal = 0
  let truncated = 0
  const docSources = new Set<string>()

  const add = (item: MemoryEvidenceItem): void => {
    if (items.length >= TIDY_EVIDENCE_MAX_ITEMS) {
      omitted += 1
      return
    }
    items.push(item)
  }

  for (const turn of turns) {
    const human = redactSecrets(turn.userText).trim()
    if (human !== '') {
      humanMessages += 1
      const clipped = trimEvidenceText(human)
      if (clipped.truncated) truncated += 1
      add({
        id: `H${String(nextHuman++)}`,
        source: 'human',
        label: `你说 · 第 ${String(turn.seq)} 轮`,
        locator: null,
        text: clipped.text,
        turnSeq: turn.seq,
        messageSeq: null,
        tool: null,
        truncated: clipped.truncated,
      })
    }

    const pending: Array<{ tool: string | null; input: Record<string, unknown> | null }> = []
    for (const message of turn.messages) {
      if (message.type === 'tool_use') {
        pending.push({ tool: message.tool, input: message.input })
        continue
      }
      if (message.type === 'tool_result') {
        const index = pending.findIndex((entry) => message.tool === null || entry.tool === message.tool)
        const use = index >= 0 ? pending.splice(index, 1)[0] : undefined
        const tool = message.tool ?? use?.tool ?? null
        const input = use?.input ?? null
        const locator = documentLocator(tool, input)
        const raw = redactSecrets(message.output?.trim() ? message.output : message.content).trim()
        if (locator !== null) {
          if (raw === '') {
            missingOriginal += 1
            continue
          }
          docSegments += 1
          docSources.add(locator)
          const clipped = trimEvidenceText(raw)
          const isTruncated = message.outputTruncated || clipped.truncated
          if (isTruncated) truncated += 1
          add({
            id: `D${String(nextDoc++)}`,
            source: 'doc',
            label: `${tool ?? '读取'} · ${locator}`,
            locator,
            text: clipped.text,
            turnSeq: turn.seq,
            messageSeq: message.seq,
            tool,
            truncated: isTruncated,
          })
          continue
        }
        if (raw === '' && input === null) continue
        practiceEvents += 1
        const inputText = input === null ? '（无）' : redactSecrets(JSON.stringify(input))
        const combined = trimEvidenceText(
          `工具：${tool ?? '未知'}\n入参：${inputText}\n结果：\n${raw || '（空）'}`,
        )
        if (message.outputTruncated || combined.truncated) truncated += 1
        add({
          id: `P${String(nextPractice++)}`,
          source: 'practice',
          label: `执行 · 第 ${String(turn.seq)} 轮${tool === null ? '' : ` · ${tool}`}`,
          locator: tool,
          text: combined.text,
          turnSeq: turn.seq,
          messageSeq: message.seq,
          tool,
          truncated: message.outputTruncated || combined.truncated,
        })
        continue
      }
      if (message.type === 'error') {
        const raw = redactSecrets(message.content).trim()
        if (raw === '') continue
        failures += 1
        practiceEvents += 1
        const clipped = trimEvidenceText(raw)
        if (clipped.truncated) truncated += 1
        add({
          id: `P${String(nextPractice++)}`,
          source: 'practice',
          label: `执行失败 · 第 ${String(turn.seq)} 轮`,
          locator: null,
          text: clipped.text,
          turnSeq: turn.seq,
          messageSeq: message.seq,
          tool: message.tool,
          truncated: clipped.truncated,
        })
      }
    }
    for (const entry of pending) {
      if (documentLocator(entry.tool, entry.input) !== null) missingOriginal += 1
    }
  }

  return {
    items,
    summary: {
      humanMessages,
      docSources: docSources.size,
      docSegments,
      practiceEvents,
      failures,
      missingOriginal,
      truncated,
      existingMemory,
      omitted,
    },
  }
}

const DIRECTION_LABEL: Record<MemoryDirection, string> = {
  human: '我的长期习惯和约定',
  correction: '被纠正后学到的做法',
  doc: '从资料学到的通用方法',
  success: '从成功任务总结的做法',
  refresh: '检查旧记忆是否要改',
}

function sourcesAllowedBy(directions: readonly MemoryDirection[]): Set<MemoryEvidenceSource> {
  const out = new Set<MemoryEvidenceSource>()
  for (const direction of directions) {
    if (direction === 'human') out.add('human')
    if (direction === 'correction') {
      out.add('human')
      out.add('practice')
    }
    if (direction === 'doc') out.add('doc')
    if (direction === 'success') out.add('practice')
  }
  return out
}

/** 把本轮真正可核对的证据写成文件；没列出的东西不能靠最终回答补成“已验证”。 */
export function renderTidyEvidence(
  evidence: TidyEvidenceSnapshot,
  directions: readonly MemoryDirection[],
  focus: string | null,
): string {
  const allowed = sourcesAllowedBy(directions)
  const safeFocus = focus === null ? null : redactSecrets(focus)
  const lines = [
    '# 可核对的证据',
    '',
    `本轮方向：${directions.map((d) => DIRECTION_LABEL[d]).join('、')}`,
    `本次重点：${safeFocus ?? '（未填写）'}`,
    '',
    '只有下面列出的原文能支撑候选。`transcript.md` 里智能体的最终回答不是资料原文，也不是执行记录。',
    '重点只决定先看什么，不能扩大来源、放宽引用或代替证据。',
    '',
  ]
  if (directions.includes('refresh')) {
    lines.push(
      directions.length === 1
        ? '本轮只选了「检查旧记忆是否要改」：只能给替换、合并或忘掉的建议，不新增记忆。'
        : '本轮选了「检查旧记忆是否要改」：除其它已选方向允许的新增候选外，还可以给旧记忆的替换、合并或忘掉建议。',
      '',
    )
  }
  if (directions.includes('doc') && !evidence.items.some((item) => item.source === 'doc')) {
    lines.push('本轮没有实际工具读到的资料原文，因此不能给 `source: \"doc\"` 的候选。', '')
  }
  if (
    (directions.includes('correction') || directions.includes('success')) &&
    !evidence.items.some((item) => item.source === 'practice')
  ) {
    lines.push('本轮没有可核对的执行记录，因此不能给 `source: \"practice\"` 的候选。', '')
  }

  for (const item of evidence.items) {
    if (!allowed.has(item.source)) continue
    lines.push(
      `## ${item.id} · ${redactSecrets(item.label)}${item.truncated ? '（已截断）' : ''}`,
      '',
      `<evidence id="${item.id}" source="${item.source}">`,
      redactSecrets(item.text),
      '</evidence>',
      '',
    )
  }
  if (evidence.summary.omitted > 0) {
    lines.push(`> 另有 ${String(evidence.summary.omitted)} 条证据超过本次文件上限，未被列入。`, '')
  }
  return lines.join('\n')
}

export type TidyTurn = {
  seq: number
  userText: string
  /** 那一轮它的最后一段正文；`null` = 没产出文字 / 没跑起来。 */
  output: string | null
}

/**
 * 把整段对话渲染成一份可读的 md（写进分析 run 的工作目录，让它读）。
 *
 * 截断策略：**留最近**。记忆的价值在"现在还用得上"，而最近的对话才是现在的上下文；
 * 但第一轮保住（它往往是"这段对话是干什么的"）。被省掉的轮次要**写出来**——
 * 悄悄截断会让它以为自己看全了，从而把"没看到"当成"不存在"。
 */
export function renderTidyTranscript(input: {
  title: string
  agentName: string
  turns: readonly TidyTurn[]
}): { text: string; included: number; skipped: number } {
  const title = redactSecrets(input.title)
  const agentName = redactSecrets(input.agentName)
  const header = [
    `# 对话：${title}`,
    '',
    `和「${agentName}」的一段对话，共 ${input.turns.length} 轮。`,
    '',
  ].join('\n')

  const render = (turn: TidyTurn): string => {
    const mine = redactSecrets(turn.userText).trim()
    const theirs = redactSecrets(turn.output ?? '').trim()
    return [
      `## 第 ${turn.seq} 轮`,
      '',
      '**人**：',
      mine === '' ? '（空）' : mine,
      '',
      '**它**：',
      theirs === '' ? '（这一轮没有文字产出）' : theirs,
      '',
    ].join('\n')
  }

  /**
   * 装填顺序：**第一轮先占位**（它往往是"这段对话是干什么的"），剩下的预算从**最后**
   * 往前装，装不下就停。
   *
   * ⚠️ 第一版是"先装最近、装完发现第一轮不在就硬塞回去"——于是总长会**超出上限**
   *    （实测 30594 > 30000）：预算已经花光，再加一轮就是超。超了不会报错，只会
   *    悄悄塞进一个更大的 prompt 里（而那条上限存在的理由正是"别把整段对话塞进去"）。
   */
  const kept: TidyTurn[] = []
  let budget = TIDY_TRANSCRIPT_MAX_CHARS - header.length
  const first = input.turns[0]
  if (first !== undefined) {
    const cost = render(first).length
    // 第一轮自己就超预算（极端长的一条）⇒ 放弃它，别为它把上限撑破
    if (cost <= budget) {
      kept.push(first)
      budget -= cost
    }
  }
  for (let i = input.turns.length - 1; i >= 1; i -= 1) {
    const turn = input.turns[i]!
    const cost = render(turn).length
    if (cost > budget) break
    kept.push(turn)
    budget -= cost
  }
  // `kept` 现在是"第一轮 + 倒序装进来的最近若干轮"，按轮次排回时间顺序
  kept.sort((a, b) => a.seq - b.seq)
  const skipped = input.turns.length - kept.length
  const note =
    skipped === 0
      ? ''
      : `\n> ⚠️ 这段对话太长，中间有 ${String(skipped)} 轮没放进来（保留第一轮与最近若干轮）。\n`

  return {
    text: header + note + kept.map(render).join(''),
    included: kept.length,
    skipped,
  }
}

/**
 * 「它现在已有的记忆」——写进分析小屋，让分析 run 读（分批第 251 批）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么必须给它看（一次真实的翻车）
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者同一段对话整理**三次**，每次 7 条 ⇒ 库里 21 条，其中三批几乎是同一件事换着说法
 * （"文章要短、图要少" / "控制篇幅、减少配图" / "技术文章要控制篇幅…"）。
 * 原因很简单：**分析那一轮只看得到对话，看不到它已经记住了什么**——于是每次都从头挑一遍。
 *
 * 平台这一侧补不了这件事：中文改写之间的字符重合度极低（实测同义的几句 bigram Dice 只有
 * 0.17–0.53，而完全不同的一句是 0.17），机械相似度要么误删、要么漏掉，两头都不讨好。
 * **语义判断交给模型，判完由平台核对 `replaces` 是否真的存在**——这是这个仓库一贯的分工。
 */
export function renderExistingMemory(entries: readonly MemoryEntry[]): string {
  const alive = entries.filter((e) => e.removedAt === null)
  const lines = [
    `# 它现在已有的记忆（共 ${String(alive.length)} 条）`,
    '',
    '这些是它**已经记住的**。已经有同义的就不要再提一条新的；要改就提新的一版并在',
    '`replaces` 里写上下面**那一行的原文**（平台据此做"加一条 + 删旧的"）。',
    '每条的「出自」是那句话的来源原话——**同一句原话已经产出过条目，就别再从它提新的**',
    '',
  ]
  if (alive.length === 0) {
    lines.push('（还没有任何记忆）', '')
    return lines.join('\n')
  }
  for (const e of alive) {
    lines.push(`- [${MEMORY_KIND_LABEL[e.kind]}] ${redactSecrets(e.text)}`)
    /**
     * ★ 分批第 252 批：把**它的来源原话**也写出来。
     *   这是"同一句话被反复整理成好几条"的直接证据——模型看得见"这句原话我已经记过两条了"，
     *   就不该再提第三条（平台那边还有一道按原话的标记兜底）。
     */
    if (e.source !== undefined && e.source.trim() !== '') {
      lines.push(`  - 出自：「${redactSecrets(e.source.trim())}」`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * 分析那一轮的任务（**平台写的**，不是人说的）。
 *
 * ★ 分批第 244 批：**规矩搬到智能体的身份里了**（`MEMORY_TIDY_INSTRUCTIONS`，可在
 *   「智能体」页查看与编辑）。这里只留这一轮特有的话：读哪份文件、只输出 JSON。
 *
 * 为什么这样分（D29 的老规矩）：身份 = 它长期怎么干活（该记什么、不记什么）；
 * 任务 = 这一轮要做什么。把可变的规矩写死在这里的后果是"用户改不了、出问题只能读代码"
 * ——而这恰恰是使用者提的那句"方便我查看其 prompt"要治的病。
 */
export function buildTidyPrompt(options: {
  directions?: readonly MemoryDirection[]
  focus?: string | null
} = {}): string {
  const directions = options.directions ?? DEFAULT_MEMORY_DIRECTIONS
  const focus = (options.focus === undefined || options.focus === null
    ? ''
    : redactSecrets(options.focus).trim()) || '（未填写）'
  return `读这个工作目录里的三份文件：
- \`transcript.md\`：一段完整对话的逐字记录；
- \`evidence.md\`：本轮从执行记录里收出的可核对原文（用户发言、实际读过的资料、执行过程）；
- \`existing-memory.md\`：它**已经记住的**那些条目（可能为空）。

本轮方向：${directions.map((direction) => DIRECTION_LABEL[direction]).join('、')}。
本次重点：${focus}。重点只决定先看什么，不能扩大来源或代替证据。

按你身份里的来源规则挑候选：
- 用户自己的长期偏好、事实、纠正和约定用 \`source: "human"\`，把人的原话逐字放进 \`quote\`（旧字段 \`from\` 可继续写同一句）；
- 实际读过的文件或网页只引用 \`evidence.md\` 中 \`source: "doc"\` 的原文，并写 \`source: "doc"\` 与证据 id；
- 做过的步骤、命令和错误只引用 \`evidence.md\` 中 \`source: "practice"\` 的执行记录，并写 \`source: "practice"\` 与证据 id；
- 资料和实践候选不能是 \`preference\` 或 \`commitment\`；它们只能由人确认，资料原文与一次成功都不能单独证明长期规则。
- **已经有同义的就不要再提一条**；要改就提新的一版，并在 \`replaces\` 里写上旧条目原文
  （逐字照抄 \`existing-memory.md\` 里的那一行）。

只输出一个 JSON 数组。例如：
{"kind":"lesson","text":"下次也成立的一句话","source":"doc","quote":"资料里的原文","evidence":"D1"}
人类来源的元素也兼容旧形状 {"kind":"fact","text":"…","from":"人的原话"}。
不要解释、不要围栏。一条都挑不出就输出 \`[]\`——那是正常结果，不是失败。`
}

/**
 * 「合并同类」那一轮的任务（分批第 260 批）。
 *
 * 与 `buildTidyPrompt` 的区别只有一处：**没有对话可读**，只读它的记忆。
 * 要它干的事：把同义的几条并成一条更抽象、更完整的说法，并在 `replaces` 里点名那几条；
 * 顺带把明显过时的列成 `forget`。
 *
 * ⚠️ 用的是**同一个**整理者 agent（同一条身份）：它的规矩（要泛化、别编造、出处、
 *   别重复提）对合并同样成立——合并出来的那条也是"下次也成立"的说法。
 */
export function buildConsolidatePrompt(): string {
  return `读这个工作目录里的 \`existing-memory.md\`（它现在的全部记忆），按你身份里那套规矩做一次**合并**：

1. 找出**在说同一件事**的几条（措辞不同、意思相同）⇒ 合并成**一条更完整、更抽象**的说法，
   在 \`replaces\` 里列出那几条的原文（数组，逐字照抄）。
2. 相对**过时**（被别的话推翻、或明显已经被更好的说法取代）的 ⇒ 用 \`{"forget":"原文","why":"为什么"}\`。
3. 既不重复也不过时的，**不要动**（别为了"有产出"硬并）。

只输出一个 JSON 数组，不要解释、不要围栏。没有什么可合并的就输出 \`[]\`——那是正常结果。`
}

export type TidyCandidate = {
  kind: MemoryKind
  text: string
  /** 候选声称的来源；平台只按这个来源去核对 quote。 */
  source: MemoryEvidenceSource | 'memory'
  /** 模型声称的证据原文；核对通过与 evidence 一起返回。 */
  quote: string | null
  /** 平台核对后找到的证据位置；资料/实践来源没有它就不算 grounded。 */
  evidence: TidyEvidenceCitation | null
  /**
   * 它声称的**人的原话**（逐字）。`null` = 它没给。
   *
   * ★ 分批第 244 批加的字段：记忆的源头必须是**人的话**（使用者举的例子：他只说了
   *   一句"分析这个仓库，让我理解其做法"，平台却整理出了记忆——那是它自己查到的）。
   *   所以每条候选都要带出处，平台再**机械核对**一遍。
   */
  from: string | null
  /**
   * ★ 分批第 248 批：这条候选**提到这次对话的对象**了吗（比如调研的那个项目名）。
   *
   * 使用者第二次打回的正是这种：调研 Distilly 的对话里整理出「Distilly 本体就是一个 Skill」
   * 「解释 Distilly 时不要使用"编译器"这一比喻」——只在"又聊到 Distilly"时成立。
   * 身份里已经写了"要泛化"的规矩，但模型会犯懒，所以平台再给一记**机械提示**：
   * 候选正文里出现了**这段对话标题里的专名** ⇒ 标出来、界面默认不勾（人仍可亲手勾）。
   *
   * ⚠️ 这是**提示**不是判决：`pnpm`/`git`/`json` 这类到处都在的词不算专名（见 `UBIQUITOUS`），
   *    否则每一条都会被误标，人就不看这个标记了。
   */
  subjectSpecific: boolean
  /** 命中的那个专名（画在界面上："提到「Distilly」"）；没命中是 null。 */
  subjectTerm: string | null
  /**
   * ★ 分批第 251 批：它想**替换**的那几条旧记忆（原文，逐字）。空数组 = 纯新增。
   *
   * 语义只有一种：这条候选是某几条已有记忆的**新版**（一条或几条合并成一条更抽象的）。
   * 平台拿这些原文去库里核对：对得上 ⇒ 解析成 id，落库时"加新的 + 删旧的"（本平台唯一的
   * 改法）；对不上 ⇒ 当成新增，并在界面上如实说"它想替换的那条没找到"。
   *
   * ⚠️ 第 260 批：从"一条"扩成"一组"——「合并同类」要一次替换好几条（见 consolidate 那支）。
   */
  replaces: string[]
  /**
   * ★ 分批第 260 批：**建议忘掉**的那条旧记忆（原文，逐字）。`null` = 这条不是删除建议。
   *
   * 从 Mem0 的 `DELETE` 学来的（`ADD` / `UPDATE` / `DELETE` / `NONE` 四选一）：在此之前
   * 我们只有"加"与"替换"，**没有"删"** ⇒ 过时的记忆只能人翻列表手工删。
   * 删除建议的候选**没有 `text`**（它不提新内容，只说这条该忘掉），落库时走 remove。
   */
  forget: string | null
  /** 删除建议的理由（可选，给人看的依据）。 */
  why: string | null
  /**
   * 出处核对的结果：`from` 那段原话**真的**在某个人的发言里（空白归一后是子串）。
   *
   * ⚠️ 为什么是平台核对而不是只写在提示词里：提示词写给模型看，模型会犯懒；
   *    核对写给平台自己看。对不上的候选**不删**（不该替人做决定），但界面上
   *    默认**不勾**，并明说"出处对不上"——这样"它自己编的"永远进不了记忆，
   *    除非人亲手勾上。
   */
  grounded: boolean
}

/**
 * 到处都在的词：它们出现在这段对话的标题里也不说明"这是这次的对象"。
 *
 * ⚠️ 这份清单**宁短不长**：长清单会让真正的专名（Distilly / acme-api）漏标，
 *    短清单只会多标几条（人看一眼就知道该不该勾）。漏标比误标坏。
 */
const UBIQUITOUS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'you', 'how', 'why', 'what',
  'json', 'yaml', 'html', 'css', 'http', 'https', 'url', 'api', 'cli', 'sdk',
  'git', 'npm', 'pnpm', 'yarn', 'node', 'deno', 'bun', 'deno', 'ts', 'js', 'md',
  'test', 'tests', 'dist', 'src', 'docs', 'readme', 'todo', 'ok', 'id', 'ui', 'ux',
  'web', 'app', 'apps', 'lib', 'bin', 'tmp', 'env', 'dev', 'prod', 'ci', 'pr',
])

/** 抽出"看起来是专名"的词：拉丁字母打头、至少 3 个字符（中文专名靠人看，机器不猜）。 */
function properNouns(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9_.-]{2,}/g)) {
    const raw = m[0].replace(/[.-]+$/, '')
    if (raw.length < 3 || UBIQUITOUS.has(raw.toLowerCase())) continue
    out.add(raw)
  }
  return [...out]
}

export type TidyParse = {
  /** 解析出来的候选（已去重、已剔除不合规的）。 */
  candidates: TidyCandidate[]
  /** 被剔掉的：让界面能如实说"它给了 5 条，2 条不合规"。 */
  dropped: Array<{ text: string; reason: string }>
  /** `false` = 它压根没按格式输出（这时 `candidates` 一定是空的）。 */
  parsed: boolean
}

const KINDS: readonly MemoryKind[] = ['preference', 'fact', 'lesson', 'commitment']

/** 把 ```json 围栏剥掉（模型十次有九次会加，剥掉比报错划算）。 */
function stripFences(text: string): string {
  return text
    .replace(/^\s*```(?:json|JSON)?\s*/m, '')
    .replace(/```\s*$/m, '')
    .trim()
}

/**
 * 从它的输出里取出候选。
 *
 * 容错顺序（**都试过**，不是只认一种）：
 *   ① 整段就是一个数组 → `JSON.parse`；
 *   ② 前后有废话 → 取第一个 `[` 到最后一个 `]`；
 *   ③ 连数组都没有、但一行一个对象 → 逐行 parse。
 * 全都不成 ⇒ `parsed: false`，界面就如实说"它没按要求输出"，**不假装挑到了 0 条**
 * （"挑不出"与"没看懂它说了什么"是两件事，混在一起会让人以为对话里没东西可记）。
 */
export function parseTidyOutput(
  text: string,
  /** 这段对话里**人**说过的所有话（用来核对 `from`；不给 ⇒ 一律算对不上）。 */
  humanTexts: readonly string[] = [],
  /** 这段对话的标题/对象（用来标出"只对这次成立"的候选；不给 ⇒ 不做这项检查）。 */
  subjectTexts: readonly string[] = [],
  options: {
    directions?: readonly MemoryDirection[]
    evidence?: readonly MemoryEvidenceItem[]
  } = {},
): TidyParse {
  const norm = (v: string): string => v.replace(/\s+/g, ' ').trim()
  const humanAll = humanTexts.map(norm).filter((v) => v !== '')
  const evidenceItems = options.evidence ?? []
  const selectedDirections = options.directions === undefined ? null : new Set(options.directions)
  const allowedNewSources = selectedDirections === null ? null : sourcesAllowedBy([...selectedDirections])
  const isGroundedHuman = (quote: string): boolean => {
    const q = norm(quote)
    // 太短的摘录（"好""嗯"）核不出什么，按对不上处理——它挡不住任何编造
    if (q.length < 2) return false
    return humanAll.some((h) => h.includes(q))
  }
  const findCitation = (
    source: MemoryEvidenceSource,
    quote: string,
    evidenceId: string | null,
  ): TidyEvidenceCitation | null => {
    const q = norm(quote)
    if (q.length < 2) return null
    const wanted = evidenceId?.toLowerCase() ?? null
    const hit = evidenceItems.find(
      (item) =>
        item.source === source &&
        (wanted === null || item.id.toLowerCase() === wanted) &&
        norm(item.text).includes(q),
    )
    if (hit === undefined) return null
    return {
      id: hit.id,
      label: hit.label,
      locator: hit.locator,
      quote,
      truncated: hit.truncated,
    }
  }
  const dropped: Array<{ text: string; reason: string }> = []
  const body = stripFences(text)

  let raw: unknown[] | null = null
  const tryParse = (candidate: string): unknown => {
    try {
      return JSON.parse(candidate) as unknown
    } catch {
      return null
    }
  }
  const whole = tryParse(body)
  if (Array.isArray(whole)) raw = whole
  if (raw === null) {
    const start = body.indexOf('[')
    const end = body.lastIndexOf(']')
    if (start >= 0 && end > start) {
      const sliced = tryParse(body.slice(start, end + 1))
      if (Array.isArray(sliced)) raw = sliced
    }
  }
  if (raw === null) {
    // 一行一个对象：`{"kind":…}` 逐行收（有些模型会一条一行地吐，不加外层数组）
    const lineWise: unknown[] = []
    for (const line of body.split('\n')) {
      const trimmed = line.trim().replace(/,$/, '')
      if (!trimmed.startsWith('{')) continue
      const parsed = tryParse(trimmed)
      if (parsed !== null && typeof parsed === 'object') lineWise.push(parsed)
    }
    if (lineWise.length > 0) raw = lineWise
  }
  if (raw === null) return { candidates: [], dropped, parsed: false }

  const candidates: TidyCandidate[] = []
  const seen = new Set<string>()
  // 这段对话的"对象专名"（标题里出现的、不像通用词的拉丁词）
  const subjectTerms = new Set<string>()
  for (const t of subjectTexts) for (const noun of properNouns(t)) subjectTerms.add(noun.toLowerCase())
  for (const item of raw) {
    const row = item as {
      kind?: unknown
      text?: unknown
      from?: unknown
      source?: unknown
      quote?: unknown
      evidence?: unknown
      replaces?: unknown
      forget?: unknown
      why?: unknown
    } | null
    const kind = typeof row?.kind === 'string' ? row.kind.trim() : ''
    const text = typeof row?.text === 'string' ? row.text.trim() : ''
    const fromRaw = typeof row?.from === 'string' ? redactSecrets(row.from).trim() : ''
    /** `replaces` 收字符串或字符串数组（一份输出里两种写法都见过） */
    const replacesRaw: string[] = Array.isArray(row?.replaces)
      ? (row?.replaces as unknown[])
          .filter((v): v is string => typeof v === 'string')
          .map((v) => redactSecrets(v).trim())
          .filter((v) => v !== '')
      : typeof row?.replaces === 'string' && row.replaces.trim() !== ''
        ? [redactSecrets(row.replaces).trim()]
        : []
    const forgetRaw = typeof row?.forget === 'string' ? redactSecrets(row.forget).trim() : ''
    const whyRaw = typeof row?.why === 'string' ? redactSecrets(row.why).trim() : ''
    /**
     * ★ 第 260 批：**删除建议**（`{"forget":"旧条目原文"}`）——它没有 kind/text。
     *   单独一支处理，别掉进"类型不认识"那条丢弃分支里（否则删除建议永远到不了人眼前）。
     */
    if (forgetRaw !== '') {
      if (selectedDirections !== null && !selectedDirections.has('refresh')) {
        dropped.push({ text: forgetRaw.slice(0, 40), reason: 'direction_not_selected' })
        continue
      }
      if (candidates.length >= TIDY_MAX_CANDIDATES) {
        dropped.push({ text: forgetRaw.slice(0, 40), reason: 'too_many' })
        continue
      }
      candidates.push({
        kind: 'lesson',
        text: '',
        source: 'memory',
        quote: null,
        evidence: null,
        from: null,
        grounded: true,
        subjectSpecific: false,
        subjectTerm: null,
        replaces: [],
        forget: forgetRaw,
        why: whyRaw === '' ? null : whyRaw,
      })
      continue
    }
    if (!KINDS.includes(kind as MemoryKind)) {
      if (text !== '' || kind !== '') dropped.push({ text: text || kind, reason: 'kind_invalid' })
      continue
    }
    const sourceRaw = typeof row?.source === 'string' ? row.source.trim() : ''
    if (sourceRaw !== '' && !['human', 'doc', 'practice', 'memory'].includes(sourceRaw)) {
      dropped.push({ text: text.slice(0, 40), reason: 'source_invalid' })
      continue
    }
    const quoteRaw = typeof row?.quote === 'string' ? redactSecrets(row.quote).trim() : ''
    const humanQuote = quoteRaw !== '' ? quoteRaw : fromRaw
    const evidenceId = typeof row?.evidence === 'string' && row.evidence.trim() !== ''
      ? row.evidence.trim()
      : null
    const hasOldAction = replacesRaw.length > 0
    if (sourceRaw === 'memory' && !hasOldAction) {
      dropped.push({ text: text.slice(0, 40), reason: 'source_invalid' })
      continue
    }
    let source: MemoryEvidenceSource | 'memory'
    if (sourceRaw === 'memory') {
      source = 'memory'
    } else if (sourceRaw === '') {
      source = hasOldAction && humanQuote === '' ? 'memory' : 'human'
    } else {
      source = sourceRaw as MemoryEvidenceSource
    }
    if (
      hasOldAction &&
      source !== 'memory' &&
      selectedDirections !== null &&
      allowedNewSources?.has(source) !== true
    ) {
      source = 'memory'
    }
    const quote =
      source === 'memory' ? null : source === 'human' ? humanQuote || null : quoteRaw || fromRaw || null
    if (selectedDirections !== null) {
      const allowed = hasOldAction
        ? selectedDirections.has('refresh')
        : source !== 'memory' && allowedNewSources?.has(source) === true
      if (!allowed) {
        dropped.push({ text: text.slice(0, 40), reason: 'direction_not_selected' })
        continue
      }
    }
    if (
      source !== 'human' &&
      source !== 'memory' &&
      (kind === 'preference' || kind === 'commitment')
    ) {
      dropped.push({ text: text.slice(0, 40), reason: 'kind_source_invalid' })
      continue
    }
    if (text === '') {
      dropped.push({ text: '（空正文）', reason: 'text_empty' })
      continue
    }
    if (text.length > MEMORY_TEXT_MAX) {
      dropped.push({ text: text.slice(0, 40), reason: 'text_too_long' })
      continue
    }
    const secret = looksLikeSecret(text)
    if (secret !== null) {
      dropped.push({ text: text.slice(0, 40), reason: 'looks_like_secret' })
      continue
    }
    // 去重：同一句话换个类型不算两条（"别用 npm"记两遍只会挤掉别的）
    const key = text.replace(/\s+/g, ' ')
    if (seen.has(key)) continue
    seen.add(key)
    if (candidates.length >= TIDY_MAX_CANDIDATES) {
      dropped.push({ text: text.slice(0, 40), reason: 'too_many' })
      continue
    }
    const hit = properNouns(text).find((noun) => subjectTerms.has(noun.toLowerCase())) ?? null
    const citation =
      quote === null || source === 'memory' ? null : findCitation(source, quote, evidenceId)
    const grounded =
      source === 'memory'
        ? true
        : quote === null
          ? false
          : source === 'human'
            ? isGroundedHuman(quote) && (evidenceId === null || citation !== null)
            : citation !== null
    candidates.push({
      kind: kind as MemoryKind,
      text,
      source,
      quote,
      evidence: grounded ? citation : null,
      from: source === 'human' ? humanQuote || null : null,
      grounded,
      subjectSpecific: hit !== null,
      subjectTerm: hit,
      replaces: replacesRaw,
      forget: null,
      why: null,
    })
  }
  return { candidates, dropped, parsed: true }
}
