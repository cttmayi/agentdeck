import { renderText, webText, type TextParams, type WebTextId } from '@agentdeck/i18n'
import { currentLocale } from './locale.ts'
import { isTerminalRunStatus } from './run-status.ts'
import type { Agent, ChatTurnView, ConversationListItem, Skill } from './api.ts'
import { hasEntry, isPlatformMember } from './members.ts'

/**
 * 聊天页的纯逻辑。
 *
 * ⚠️ 这个仓库的 `apps/web` **没有组件级测试**（Svelte 组件在 node 里渲不出来，
 *    见 `newtask-chain.ts` 顶部那段说明），所以凡是"判断"都抽成纯函数放这里，
 *    由 `node --test` 钉住；`.svelte` 里只留渲染与接线。
 */

function tx(id: WebTextId, params?: TextParams): string {
  return renderText(webText, id, currentLocale(), params)
}

/*
 * ★ D294：这里原来自己抄了一份终态数组（`TERMINAL_RUN_STATUSES`）与一个
 *   `isTurnTerminal`。终态那一列前端只留一份（`lib/run-status.ts`）——
 *   抄一份本身没法避免（前端不 import protocol，见 `api.ts` 顶部），
 *   但**抄四份**就是另一回事了：协议加一个终态，四处各漏一处都没人报。
 */

/**
 * 这一轮现在是不是"正在跑"——决定界面上显示实时日志还是结果气泡。
 *
 * 判据用**状态**而不是"它是不是我记住的那条 run"：刷新页面之后那条 run 还在跑，
 * 而界面手里的"当前 run"已经没了；只看状态，刷新回来的页面照样能正确显示
 * "它还在跑"。
 */
export function isTurnRunning(turn: Pick<ChatTurnView, 'runId' | 'status'>): boolean {
  return turn.runId !== null && !isTerminalRunStatus(turn.status)
}

export type ConversationListStatus =
  | 'running'
  | 'completed-unread'
  | 'failed-unread'
  | null

/** 列表只显示一个状态；执行中优先于尚未读取的结果。 */
export function conversationListStatus(
  conversation: Pick<ConversationListItem, 'running' | 'unreadResult'>,
): ConversationListStatus {
  if (conversation.running) return 'running'
  if (conversation.unreadResult === null || conversation.unreadResult === undefined) return null
  return conversation.unreadResult.succeeded ? 'completed-unread' : 'failed-unread'
}

/**
 * 当前对话里最新的终态轮次。
 *
 * 没有 run 但已有 error 的轮次也是一次最终失败。同一 seq 时列表顺序就是写入顺序，
 * 所以后面的那一项胜出。
 */
export function latestTerminalTurnId(
  turns: readonly Pick<ChatTurnView, 'id' | 'seq' | 'runId' | 'status' | 'error'>[],
): string | null {
  let latest: { id: string; seq: number } | null = null
  for (const turn of turns) {
    const terminal =
      (turn.runId !== null && isTerminalRunStatus(turn.status)) ||
      (turn.runId === null && turn.error !== null)
    if (!terminal) continue
    if (latest === null || turn.seq >= latest.seq) latest = { id: turn.id, seq: turn.seq }
  }
  return latest?.id ?? null
}

/** 把分段取回的轮次并进当前列表：按 id 去重，按 seq 升序，新数据覆盖旧数据。 */
export function mergeChatTurns<T extends Pick<ChatTurnView, 'id' | 'seq'>>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const byId = new Map<string, T>()
  for (const turn of current) byId.set(turn.id, turn)
  for (const turn of incoming) byId.set(turn.id, turn)
  return [...byId.values()].sort((left, right) => left.seq - right.seq)
}

/** 合并后的列表是否仍有更早轮次；新 daemon 给总数，旧 daemon 只给原布尔值。 */
export function hasEarlierChatTurns(
  loadedCount: number,
  totalTurns: number | undefined,
  reported: boolean | undefined,
): boolean {
  if (typeof totalTurns === 'number' && Number.isFinite(totalTurns)) {
    return loadedCount < totalTurns
  }
  return reported === true
}

/**
 * 向前翻页的游标不能直接取已加载列表的第一项：长团队过程会把最近一次负责人回复固定在
 * 较早的轮次上，首页因此可能同时包含那个锚点和最近一段连续轮次。服务端会另外给出真正
 * 尚未加载区间的上界；刷新已展开的历史时保留更靠前的游标，避免重复下载中间页。
 */
export function earlierChatCursor(
  turns: readonly Pick<ChatTurnView, 'seq'>[],
  hasEarlier: boolean,
  reportedCursor: number | null | undefined,
  previousCursor?: number | null,
): number | null {
  if (!hasEarlier) return null
  const valid = [previousCursor, reportedCursor].filter(
    (cursor): cursor is number =>
      typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor > 0,
  )
  if (valid.length > 0) return Math.min(...valid)
  return turns[0]?.seq ?? null
}

export type ChatActivationAction = 'none' | 'draft-intent' | 'initialize'

/**
 * 聊天页每次真正显示出来时该做什么。
 *
 * 聊天页为了保留长对话会常驻挂载，所以正常历史只初始化一次；但「AI 生成…」
 * 是在别的页面里写下意图、再切回聊天页的，必须**优先于**“已经初始化过”的
 * 守卫消费，否则第二次进入聊天页只会继续停在旧对话上。
 */
export function chatActivationAction(opts: {
  mounted: boolean
  active: boolean
  initialized: boolean
  hasDraftIntent: boolean
}): ChatActivationAction {
  if (!opts.mounted || !opts.active) return 'none'
  if (opts.hasDraftIntent) return 'draft-intent'
  return opts.initialized ? 'none' : 'initialize'
}

/**
 * 「新对话」那个下拉里的一项。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么 skill 是**选项**，而不是第二个选择框
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者要的是"选 skill 就等于和有这个 skill 的执行者对话"。那就不能把 skill
 * 做成一个独立的能力开关：那样选出来的组合是"执行者 + 额外能力"，人设与 skill
 * 会来自两个地方，谁也不认识谁。
 *
 * 所以这里只有**一种东西**可以选：执行者。skill 那几项只是**另一条找人的路径**
 * ——选了它就等于选了挂着它的那个执行者。
 *
 * ⚠️ 但"所有已安装的 skill 都要能选"（使用者原话），而装着的 skill 未必挂在谁
 *    身上。**没人挂的 skill 没有那个执行者可绑**，于是它走另一条：这次对话自己
 *    带着这条 skill（记在 `Conversation.skillIds` 上），执行者仍是你选的那个人。
 *    两种情况都由 `applyChoice` 决定，界面里不写第二份判断。
 */
export type ExecutorChoice = {
  /** 下拉的 value：`agent:<id>` / `skill:<id>`。 */
  value: string
  kind: 'agent' | 'skill'
  /**
   * 有执行者挂它 ⇒ 那个执行者；**没人挂时是空串**。
   *
   * 空串不是"没有执行者"：它表示"这条 skill 不指向某个特定的人"，选它的时候
   * 由 `applyChoice` 用**你当前那个人**填（见那里的注释）。
   */
  agentId: string
  /** 按 skill 选的时候，被选中的那个 skill（界面用它画选项文字）。 */
  skill: Skill | null
}

/** 新对话那两个决定：绑谁 + 这次额外带哪条 skill。 */
export type DraftPick = {
  agentId: string
  /** 空串 = 不带（选了执行者那一项就是这个状态）。 */
  skillId: string
}

/**
 * 建这个下拉的全部选项：先执行者，再**每一条装着的 skill**。
 *
 * `preferredAgentId` 是平台默认执行者，用来消歧：同一个 skill 被多个执行者挂着
 * 时，优先它，否则取列表里第一个（那条规则在这里，不在界面里）。
 *
 * ⚠️ 判据是**内置岗位**（2026-11，S4/D127 之前是角色）：用户建的 agent 一律能聊天；
 *    内置的那几个只放行**聊天型岗位**（`CHAT_CAPABLE_BUILTIN_KINDS`：智能体生成者、
 *    编排生成者、技能生成者——它们的全部工作就是"在聊天里问清楚、产出草稿"）。记忆整理 /
 *    沉淀审核者不放行——它们按素材写文件或整理东西，聊天对它们没有意义。
 *
 *    判据写**等值集合**（`kind === null || CHAT_CAPABLE_BUILTIN_KINDS.includes(kind)`），
 *    不写 `kind !== …`——后者会把将来新增的内置岗位悄悄漏进来。那些岗位身上挂的
 *    skill 因此也不算"有主"。
 *
 * ⚠️ 2026-11（D135）：漏掉「编排生成者」是一个真缺陷——反例：探针从编排页点
 *   「AI 生成…」进到起草态，`draftChoice` 指向它，而它不在选项里 ⇒ 下拉**显示为空**、
 *   发出去的那一轮用的是别人。判据与 daemon 的 `CHAT_CAPABLE_BUILTINS` 必须同步。
 *
 * ⚠️ 一个能聊的 agent 都没有时**不给 skill 选项**：那些选项最后都要落到某个人身上，
 *    而没有人的时候选了就是个空头承诺（界面这时候该说的是"先去建一个执行者"）。
 */
/**
 * 能聊天的**内置岗位**（2026-11，D127 / D135）。
 *
 * ★ D324：加 `drafter`（技能生成者）——技能页「AI 生成…」那条入口就是"在聊天里造技能"。
 *
 * ⚠️ 与 daemon 的 `PLATFORM_MEMBER_PLAIN_ENTRIES`（`apps/daemon/src/platform-member.ts`）是同一份口径，
 *    必须一起改：那边放行、这边不给选项 ⇒ 界面上"它明明能聊却选不到"；反过来
 *    ⇒ 选得到、发出去被 400 打回。两处都写**等值集合**，不写"不是起草者"这种排除式。
 */
export const CHAT_CAPABLE_BUILTIN_KINDS = [
  'platform-manager',
  'agent-maker',
  'workflow-maker',
  'drafter',
] as const

/**
 * ★ 2026-11（D152）：**能不能当对话执行者**——界面侧**唯一**的那句话。
 *
 * 判据是 `entries` 里有 `chat`（与 daemon 的 `canChat` 同一句）。老 daemon 不返回
 * `entries` 时退回到"内置岗位名单"（`CHAT_CAPABLE_BUILTIN_KINDS`）——否则升级当天
 * 所有平台成员都会从下拉里消失。
 *
 * ⚠️ 为什么必须只有这一处：原来有三处各自判"能聊天"——`executorChoices` 里那段
 *    表达式、`Chat.svelte` 的 `executors`、`skillsHeldBackByDaemon` 里那句
 *    `builtinKind === undefined`。三条判据今天**碰巧**一致（平台成员默认没有 chat），
 *    但只要有一条成员的 `entries` 里出现 `chat`（允许的数据形态），那三处就会分叉，
 *    而分叉的表现是"下拉里有它、点进去说它不能聊"这种没法解释的组合。
 */
export function canChatAgent(agent: Agent): boolean {
  if (agent.entries !== undefined) return hasEntry(agent, 'chat')
  // 老 daemon：没有 entries 可读，按"内置岗位名单"兜底（用户建的一律能聊）
  if (agent.builtinKind === undefined) return true
  return (CHAT_CAPABLE_BUILTIN_KINDS as readonly string[]).includes(agent.builtinKind)
}

/*
 * ⚠️ 2026-11（D165）：这里原来有一个 `blockedChatExecutors()`——把"没有 chat 入口的平台成员"
 *   **显示出来并置灰**（D145 使用者拍板："显示出来，只是置灰"）。
 *
 *   **本批改回"根本不显示"**（使用者原话："沉淀起草者不应该显示出来（入口没有勾对话）"）。
 *   理由变了：置灰那一版的顾虑是"列表长度会随身份变化"，但现在每个平台成员到底接哪几个
 *   入口，**详情页的「入口」那一格写得很清楚**（勾选框 + 平台动作徽标），所以"少了谁"
 *   有地方可查；而一个永远选不了的选项留在下拉里，只会让人每次都要读一遍原因。
 *
 *   ⇒ 判据统一成一句：**下拉里只出现"当前这个入口真能用"的那些**。
 */

export function executorChoices(
  agents: readonly Agent[],
  skills: readonly Skill[],
  preferredAgentId: string | null,
  /**
   * 这个 daemon 认不认 `Conversation.skillIds`（`Capability.ConversationSkills`）。
   *
   * ⚠️ 传 `false` 时**没人挂的 skill 不给选项**：那种 skill 只能由对话自己带着，
   *    而旧 daemon 会**静默忽略**那个字段（请求体那层没有 zod 校验）——界面却
   *    照着"将使用它 + 这条 skill"写了出来。那时宁可少给一个选项，也不能给一个
   *    兑现不了的承诺。**有主的 skill 不受影响**：它们走"选它 = 选那个执行者"，
   *    那个字段根本用不到。
   */
  canCarrySkills: boolean,
): ExecutorChoice[] {
  /*
   * ★ 2026-11（D145/D152）：判据是接入点里有没有 `chat`，**只有一处定义**
   *   （`canChatAgent`）——这一页、`Chat.svelte` 的 `executors`、以及
   *   `skillsHeldBackByDaemon` 都读它。
   */
  const executors = agents.filter(canChatAgent)
  const choices: ExecutorChoice[] = executors.map((agent) => ({
    value: `agent:${agent.id}`,
    kind: 'agent' as const,
    agentId: agent.id,
    skill: null,
  }))
  if (executors.length === 0) return choices

  for (const skill of skills) {
    const owners = executors.filter((agent) => (agent.skillIds ?? []).includes(skill.id))
    const owner = owners.find((agent) => agent.id === preferredAgentId) ?? owners[0] ?? null
    if (owner === null && !canCarrySkills) continue
    choices.push({
      value: `skill:${skill.id}`,
      kind: 'skill',
      agentId: owner?.id ?? '',
      skill,
    })
  }
  return choices
}

/**
 * 装着的、但**这个 daemon 兑现不了**的那些 skill（只有旧 daemon 会出现）。
 *
 * 界面要把它们点名说出来：少了一个选项而页面上没有任何解释，使用者只会以为
 * 列表坏了——那正是这一整块规则（"没人挂的也要能选"）当初要解决的问题。
 */
export function skillsHeldBackByDaemon(
  agents: readonly Agent[],
  skills: readonly Skill[],
  canCarrySkills: boolean,
): Skill[] {
  if (canCarrySkills) return []
  /*
   * ★ 2026-11（D152）：这里原来写 `agent.builtinKind === undefined`（"不是内置岗位就当
   *   执行者"）——那正是 D145 要消灭的那种判据：**岗位字段兼职能力开关**。
   *   现在读同一句 `canChatAgent`（= 接入点里有 `chat`）。
   */
  const executors = agents.filter(canChatAgent)
  if (executors.length === 0) return []
  return skills.filter(
    (skill) => !executors.some((agent) => (agent.skillIds ?? []).includes(skill.id)),
  )
}

/**
 * 选了一项之后，这次对话到底绑谁、带哪条 skill——**提交时唯一的取值口**。
 *
 * 三条规则：
 *
 * 1. 选执行者 ⇒ 就是他，并且**把 skill 清掉**（人已经是那一次选择了，再挂着
 *    上一条 skill 会让"我以为我在跟 A 说话，其实还带着 B 的 skill"）。
 * 2. 选一条**有主**的 skill ⇒ 绑它的主人（"就等于和有这个 skill 的 agent"）。
 * 3. 选一条**没人挂**的 skill ⇒ 绑**你当前那个人**（没选过就是平台默认），
 *    这条 skill 由这个对话自己带着。⚠️ 不能"顺手换成默认执行者"：你已经选了
 *    文章写作，再挑一条没主的 skill，结果被换成助手——那是没告诉你的替换。
 *
 * 认不出来的值（空、旧值、别人塞进来的字符串）⇒ **原样不动**，不改选中状态：
 * 提交那一步另有兜底（拿不到执行者就报"还没有执行者"），不在这里瞎猜。
 */
export function applyChoice(
  value: string,
  choices: readonly ExecutorChoice[],
  previous: DraftPick,
  fallbackAgentId: string | null,
): DraftPick {
  const choice = choices.find((c) => c.value === value)
  if (!choice) return previous
  if (choice.kind === 'agent') return { agentId: choice.agentId, skillId: '' }
  const agentId =
    choice.agentId !== '' ? choice.agentId : (previous.agentId || fallbackAgentId || '')
  return { agentId, skillId: choice.skill?.id ?? '' }
}


/**
 * 聊天右栏底部那一栏「工作目录的文件」该不该画、画成哪一种。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三种情况长得像，处理却不一样
 * ══════════════════════════════════════════════════════════════════
 *
 *   · **草稿态**（`hidden`）：对话还没建起来，也就还没有目录。画一个空壳子等于
 *     让人以为"这里本来该有东西"。页面上另外写了一句"第一句话之后才有目录"。
 *   · **旧 daemon**（`unsupported`）：`/api/conversations/:id/files` 不存在。
 *     这时**不能让它自己去撞 404**——任务页那次实测就是这么撞的，而那一栏把
 *     失败渲染成了骨架屏，于是"取不到"和"还在加载"长得一模一样。所以按能力
 *     标志判断，并把原因写出来（重启 daemon 之后就有）。
 *   · **正常**（`ready`）：交给 `WorkDirTree` 去取。
 *
 * ⚠️ 判据放在这里而不是模板里：`apps/web` 没有组件级测试，写在模板里的分支只能
 *    靠手点界面验证（这个仓库在这一栏上因此出过两次"看起来像没数据"）。
 */
export type ChatDraftKind = 'conversation' | 'collaboration' | 'experiment'

export interface ChatDraftForm {
  showWorkDir: boolean
  showSkills: boolean
  showConversationHelp: boolean
}

export function chatDraftForm(kind: ChatDraftKind): ChatDraftForm {
  return {
    showWorkDir: kind !== 'experiment',
    showSkills: kind === 'conversation',
    showConversationHelp: kind === 'conversation',
  }
}

export type ChatFilesState = 'hidden' | 'unsupported' | 'ready'

export function chatFilesState(input: {
  /** 正在草拟一个新对话（还没有 conversation.id）。 */
  drafting: boolean
  conversationId: string | null
  /** 这个 daemon 认不认 `Capability.ConversationFiles`。 */
  capability: boolean
}): ChatFilesState {
  // 草稿态优先：那时连目录都还没有，谈不上"这个 daemon 支不支持"
  if (input.drafting || input.conversationId === null || input.conversationId === '') {
    return 'hidden'
  }
  return input.capability ? 'ready' : 'unsupported'
}

export type ChatRailMode = 'files' | 'collaboration' | 'experiments'

export interface ChatRailTabState {
  available: boolean
}

export interface ChatRailTabs {
  files: ChatRailTabState
  collaboration: ChatRailTabState
  experiments: ChatRailTabState
}

export function chatRailTabs(input: {
  filesState: ChatFilesState
  hasCollaboration: boolean
  hasExperiment: boolean
}): ChatRailTabs {
  return {
    files: { available: input.filesState === 'ready' },
    collaboration: { available: input.hasCollaboration },
    experiments: { available: input.hasExperiment },
  }
}

export function effectiveChatRailMode(
  preferred: ChatRailMode,
  tabs: ChatRailTabs,
): ChatRailMode | null {
  if (tabs[preferred].available) return preferred
  for (const mode of ['files', 'collaboration', 'experiments'] as const) {
    if (tabs[mode].available) return mode
  }
  return null
}

/**
 * 「记忆触发词」——聊天里哪句话是在说"这个以后要记住"（分批第 240 批）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 只认**开头**，不做语义猜测
 * ══════════════════════════════════════════════════════════════════
 *
 * 判"这句话是不是长期偏好"如果交给模型，误判率不可能低：人说话一半是即时的
 * 要求（"这次写短点"）、一半是长期的规矩（"以后都写短点"）。所以这里的判据是
 * **人自己挑明的措辞**：以触发词开头的句子。
 *
 * 三条规则：
 *   ① 只匹配**开头**（`trimStart()` 之后）——"我记住：…"里那个词不算；
 *   ② 剥掉前缀之后的正文**少于 4 个字就不算**（"记住：好"不是一条记忆）；
 *   ③ 触发词表来自设置（全局一份）；**空表 = 这个功能关着**（不是"每句都算"）。
 *
 * 纯函数：输入框每敲一下都会调它，而且要有单测（写在模板里就只能手点）。
 */
export function stripMemoryPrefix(
  text: string,
  prefixes: readonly string[],
): { text: string; prefix: string } | null {
  if (prefixes.length === 0) return null
  const trimmed = text.trimStart()
  if (trimmed === '') return null
  // 长的先匹配：否则配了「记住：」与「记住」两个词时，「记住：x」会先撞上短的那个
  const ordered = [...prefixes].sort((a, b) => b.length - a.length)
  for (const prefix of ordered) {
    if (prefix === '' || !trimmed.startsWith(prefix)) continue
    const body = trimmed.slice(prefix.length).trim()
    if (body.length < 4) return null
    return { text: body, prefix }
  }
  return null
}

/**
 * 这个智能体的记忆功能开着吗（分批第 245 批）。
 *
 * ★ 判据是 **`!== false`**（缺省开）：老记录里没有这个键，而它们的记忆一直在用；
 *   写成 `=== true` 会让所有现存智能体在界面上显示"关着"——那种不一致比没有开关更糟。
 *
 * ⚠️ **找不到这个 agent 时不拦**（返回 true）：agent 列表可能还没到（首帧），
 *   而"暂时没 chip"和"记忆关着"在界面上长得一样——前者再等一帧就没了，
 *   后者是使用者的配置。宁可短暂多显示一个 chip，也不要让他以为功能坏了。
 */
export function agentMemoryEnabled(
  agentId: string,
  agents: ReadonlyArray<{ id: string; memoryEnabled?: boolean }>,
): boolean {
  if (agentId === '') return false
  const target = agents.find((a) => a.id === agentId)
  return target === undefined ? true : target.memoryEnabled !== false
}
