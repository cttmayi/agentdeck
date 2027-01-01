import { writable, derived, get, type Readable } from 'svelte/store'
import {
  api,
  type AgentExclusiveSkill,
  type AgentsPayload,
  type Agent,
  type BlockTemplates,
  type ChatTurnView,
  type Conversation,
  type ConversationListItem,
  type Experiment,
  type FirstSentenceKind,
  type Identity,
  type InboxItem,
  type QuotedConversation,
  type Attachment,
  type WorkflowCandidate,
  type AgentCandidate,
  type SkillCandidate,
  type TriggerCandidate,
  type Issue,
  type LocalSkillDirsState,
  type RunSummary,
  type ReviewStandard,
  type Skill,
  type TemplateBlock,
  type TemplateKit,
  type TaskWorkbenchItem,
  type TaskWorkbenchResponse,
} from './api.ts'
import { setLocaleFromIdentity } from './i18n.ts'
import { resolveEffectiveDefaultAgentId } from './default-agent.ts'
// ★ 2026-12：斜杠命令清单的条目形状（纯逻辑在 `lib/slash.ts`，这里只搬数据）
import type { SlashCommandInfo } from './slash.ts'
import { createRemoteResource, type RemoteLoadResult } from './remote-resource.ts'
import {
  earlierChatCursor,
  hasEarlierChatTurns,
  latestTerminalTurnId,
  mergeChatTurns,
} from './chat.ts'

/**
 * 全局状态。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么用 store 而不是"一个全局对象 + 手动重渲染"
 * ══════════════════════════════════════════════════════════════════
 *
 * 旧的零构建版本是 `const state = {...}` + 在每个写点手工调用 `renderXxx()`。
 * 那种写法有个固定的失败模式：**忘了调用重渲染**——界面显示的是旧数据，
 * 而没有任何东西会报错。加了视图、加了抽屉之后，这种"漏调"只会更多。
 *
 * store 让"数据变了"与"界面跟着变"变成同一件事，不需要谁记得去调。
 */

export const identity = writable<Identity | null>(null)
/** 这个前端与旧 daemon 的能力边界：没有标志时不给工作台入口，也不发请求。 */
export const ISSUE_WORKBENCH_CAPABILITY = 'issue-workbench'
export const issueWorkbenchSupported = derived(
  identity,
  (current) => current?.capabilities?.includes(ISSUE_WORKBENCH_CAPABILITY) === true,
)

const issuesResource = createRemoteResource<Issue[]>(
  [],
  async () => (await api<{ items: Issue[] }>('/api/issues?limit=200')).items ?? [],
)
export const issuesState = issuesResource.state
export const issues: Readable<Issue[]> = derived(issuesState, (state) => state.data)
export const loadIssues = issuesResource.load

interface AgentsSnapshot {
  items: Agent[]
  defaultAgentId: string | null
}

const agentsResource = createRemoteResource<AgentsSnapshot>(
  { items: [], defaultAgentId: null },
  async () => {
    const payload = await api<AgentsPayload>('/api/agents')
    const items = payload.agents ?? []
    const ids = new Set(items.map((agent) => agent.id))
    return {
      items,
      defaultAgentId:
        payload.defaultAgentId && ids.has(payload.defaultAgentId) ? payload.defaultAgentId : null,
    }
  },
)
export const agentsState = agentsResource.state
export const agents: Readable<Agent[]> = derived(agentsState, (state) => state.data.items)
export const loadAgents = agentsResource.load

/*
 * ⚠️ 2026-11（S3）：这里原来是 `AgentGroupView`（`AgentGroup` + 已 join 的成员对象）
 *   与 `groups` 这个 store。智能体组退场 ⇒ 一起删。
 */


/**
 * 「新建任务的默认智能体」（D36）。
 *
 * 它是**全局单值**，跟着 agent 列表一起从接口回来（`GET /api/agents`）——
 * 智能体页要用它标「默认」，新建任务页要用它当预选项，两处拿的是同一份。
 */
const skillsResource = createRemoteResource<Skill[]>(
  [],
  async () => (await api<{ skills: Skill[] }>('/api/skills')).skills ?? [],
)
export const skillsState = skillsResource.state
export const skills: Readable<Skill[]> = derived(skillsState, (state) => state.data)
export const loadSkills = skillsResource.load

/*
 * ⚠️ 2026-11（D123）：这里原来有一个 `tools` store（已安装的工具包）。工具包与
 *   动作能力一起退场——接口没了、页面没了，store 也没有读者了，整段删。
 */
const runsResource = createRemoteResource<RunSummary[]>(
  [],
  async () => (await api<{ runs: RunSummary[] }>('/api/runs')).runs ?? [],
)
export const runsState = runsResource.state
export const runs: Readable<RunSummary[]> = derived(runsState, (state) => state.data)
export const loadRuns = runsResource.load

const workbenchResource = createRemoteResource<TaskWorkbenchItem[]>(
  [],
  async () => {
    if (!get(issueWorkbenchSupported)) return []
    return (await api<TaskWorkbenchResponse>('/api/task-workbench')).items ?? []
  },
)
export const workbenchState = workbenchResource.state
export const workbench: Readable<TaskWorkbenchItem[]> = derived(
  workbenchState,
  (state) => state.data,
)
export async function loadWorkbench(): Promise<RemoteLoadResult> {
  if (!get(issueWorkbenchSupported)) return { ok: true }
  return workbenchResource.load()
}

// ══════════════════════════════════════════════════════════════════
// 聊天（闭环的旁路）
// ══════════════════════════════════════════════════════════════════

/**
 * 一个对话的回看数据（`GET /api/conversations/:id` 的原样形状）。
 *
 * `workDir` 是**实际**在跑的目录：`conversation.workDir` 为 null 时它是服务端
 * 从最近那一轮 run 里读出来的真值——界面**不去猜**（猜的话显示出来的目录
 * 和它真正在动的目录可能不是一个）。
 */
export interface ChatDetail {
  conversation: Conversation
  turns: ChatTurnView[]
  /** 当前已加载列表前面是否还有轮次；旧 daemon 不返回此字段。 */
  hasEarlier?: boolean
  /** 这个对话共有多少轮；列表里的 turnCount 仍代表服务端保存的总轮数。 */
  totalTurns?: number
  /** 下一次向前读取时应使用的轮次上界，避免把首页固定的最新回复锚点当作游标。 */
  earlierBeforeSeq?: number | null
  workDir: string | null
}

/** 聊天工作目录里的四类候选。与消息详情分开取，打开/刷新对话时按需并行加载。 */
export interface ChatCandidates {
  workflowCandidates: WorkflowCandidate[]
  agentCandidates: AgentCandidate[]
  skillCandidates: SkillCandidate[]
  triggerCandidates: TriggerCandidate[]
}

function emptyChatCandidates(): ChatCandidates {
  return {
    workflowCandidates: [],
    agentCandidates: [],
    skillCandidates: [],
    triggerCandidates: [],
  }
}

/** 全部对话，最近说过话的在前（顺序由服务端定，界面不重排）。 */
export const conversations = writable<ConversationListItem[]>([])

/** 当前打开的对话 id。 */
export const activeConversationId = writable<string | null>(null)

/**
 * 当前对话的回看数据：对话本体 + 每一轮（含那一轮 run 的结果）+ 实际工作目录。
 *
 * 每轮在界面上要显示的东西（用户那句话、智能体的回复、用了几个工具）**一次
 * 请求全拿到**。一轮一个请求的做法不只是慢：并发回来的顺序不定，而聊天是
 * "顺序就是内容"的界面——拼错了看不出来，只觉得它答非所问。
 */
export const chatDetail = writable<ChatDetail | null>(null)

/** 当前对话的候选卡片数据；按对话轮换，不阻塞消息首屏。 */
export const chatCandidates = writable<ChatCandidates>(emptyChatCandidates())

/**
 * 正在被围观的那条 run（只有它走 SSE 流式）。
 *
 * 界面上同一时刻只可能有一轮在跑：输入框在跑的时候是禁用的。
 */
export const chatLiveRunId = writable<string | null>(null)

export const inbox = writable<InboxItem[]>([])

/** 数据加载状态：用来区分"还没有数据"与"还在加载"——两者都显示空白是错的。 */
export const loading = writable<Record<string, boolean>>({})
export const loadError = writable<Record<string, string>>({})

/**
 * 第一句话模版的变量表与默认模版（D32）。
 *
 * 它**不是**使用者的数据，而是一份"服务端怎么渲染"的说明书，所以：
 *   - 只读，不参与同步循环；
 *   - 界面上照着它显示变量名与必需与否——**不在前端抄一份**。
 *     抄一份的后果是"照界面写的却被服务端拒"，而两处的规则迟早会分叉。
 */
export const templateKit = writable<TemplateKit | null>(null)

/** 未读通知数——顶栏徽标用它。 */
export const unreadCount = derived(inbox, ($inbox) => $inbox.length)

async function load<T>(
  key: string,
  fetcher: () => Promise<T>,
  target: { set: (v: T) => void },
): Promise<RemoteLoadResult> {
  loading.update((l) => ({ ...l, [key]: true }))
  loadError.update((e) => ({ ...e, [key]: '' }))
  try {
    target.set(await fetcher())
    return { ok: true }
  } catch (err) {
    // 错误要**留下来给人看**，而不是只写 console——控制台没人看
    const message = err instanceof Error ? err.message : String(err)
    loadError.update((e) => ({ ...e, [key]: message }))
    return { ok: false, error: message }
  } finally {
    loading.update((l) => ({ ...l, [key]: false }))
  }
}

export const loadIdentity = (): Promise<RemoteLoadResult> =>
  load(
    'identity',
    async () => {
      const payload = await api<Identity>('/api/identity')
      // ★ 语言跟着身份一起到（D39）：页面启动就该是对的语言
      setLocaleFromIdentity(payload.locale)
      return payload
    },
    identity,
  )

/*
 * ⚠️ 2026-11（S3）：这里原来是组的三个动作——`loadGroups`（列表 + 成员 join）、
 *   `saveGroup`（建 / 改）、`deleteGroup`。智能体组退场 ⇒ 三个一起删。
 *
 *   ⚠️ `saveGroup` 那段长注释记着一个值钱的坑：**PATCH 的 body 里不许带 `id`**
 *   （daemon 对未知字段严格拒收）——而它的症状是"新建能成、编辑永远存不进去"，
 *   界面上只表现为"保存没反应"。发现方式是**包一层 `window.fetch` 看真的发出去的
 *   那一份**：只量"接口有没有变"分不清"没发 / 被拒 / 发错"。
 */


/**
 * **生效中的**默认智能体（D36）。
 *
 * ⚠️ 与 `defaultAgentId`（存下来的那个值）刻意分开：
 *
 *   - 没设过、或者设的那个 agent 已经被删掉 ⇒ 退回**第一个执行者**。
 *     这样"必须有一个默认"在界面上始终成立——列表上永远有且只有一条标着
 *     「默认」，新建任务页永远有确定的预选项，而不是空着让人每次现想；
 *   - 读的时候**不写库**（"读"这条路上不该有副作用），悬空值就那么留着，
 *     等下一次有人设默认时自然被覆盖。
 */
export const effectiveDefaultAgentId = derived(agentsState, (state) =>
  resolveEffectiveDefaultAgentId(state.data.items, state.data.defaultAgentId),
)

/**
 * 指定「新建任务的默认智能体」（D36）。
 *
 * **没有"取消"**：默认必须有一个（设成另一个，原来那个自动让位）。
 * 校验在服务端（角色、存在性），这里只把它的原文带回去——与其它写入口一致。
 */
export async function setDefaultAgent(agentId: string): Promise<void> {
  await api('/api/agents/default', {
    method: 'PUT',
    body: JSON.stringify({ agentId }),
  })
  await loadAgents()
}

/*
 * ★ D295：这里原来有一个 `adoptReviewStandard(agentId)`——"把来自挂载 skill 的标准
 *   固化到这个审核者身上，并摘掉那些挂载（D38）"，对应
 *   `POST /api/agents/:id/review-standard/adopt-from-skills`。
 *
 *   它**零调用**（那颗按钮随 2026-10 的改版一起删了），端点也随 D295 删了，所以
 *   这个客户端函数一起删。**能力没丢**：老的内联正文由 `PATCH /api/agents/:id`
 *   在保存时并进「指令」并清掉老字段，界面上就是"在编辑页点一次保存"。
 */

/**
 * 卸载一条 skill（D38）。
 *
 * 服务端会拒掉"还有 agent 挂着它"的情况（并把它们列出来）——这里只把它的原文
 * 带回去，与其它写入口一致。
 */
export async function uninstallSkill(id: string): Promise<void> {
  await api(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' })
  await Promise.all([loadSkills(), loadAgents()])
}

/**
 * 「从来源再取一次」（D429）。
 *
 * 服务端**自己**决定要不要写盘：取回来逐文件比，一样就返回 `changed: false`
 * （界面据此说"已是最新"），不一样才覆盖。所以这里是一次调用、两种结果，
 * 前端不需要"先查再问再写"三步。
 *
 * ⚠️ 覆盖是**直接**的（使用者定："直接覆盖，用 toast 说一句"）：使用者在展开行里
 *    点文件名改过的 `SKILL.md` 会被来源那份盖掉（`local`/`remote` 没有 git 历史可回）。
 *    这是定过的口径，不是遗漏——所以不弹确认框。
 *
 * ★ 写完必须重拉列表（仓库纪律：写动作成功后界面跟着数据走）——更新改的是正文、
 *   支持文件与时间，全在列表里看得到。
 */
export interface SkillUpdateResult {
  changed: boolean
  applied: boolean
  resolvedFrom: string
  sourceRef: string
  added: string[]
  modified: string[]
  removed: string[]
}

export async function updateSkill(id: string): Promise<SkillUpdateResult> {
  const result = await api<SkillUpdateResult>(`/api/skills/${encodeURIComponent(id)}/update`, {
    method: 'POST',
  })
  if (result.applied) await loadSkills()
  return result
}

/**
 * 读技能列表。
 *
 * ★ 服务端**在这一次读里就对账**（磁盘为准）：勾过的本地目录里改了什么、加了
 *   什么、删了什么，这一趟都跟着变。所以「刷新」这个按钮同时也是"重新扫一遍本地
 *   目录"——不需要第二个按钮。
 */
/**
 * 「本机目录里的技能」（技能页主列表下方那一段，D426）：那几个目录里**可装**的清单。
 *
 * ★ 它跟技能列表是**两件事**：列表是"库里有什么"，这里是"那几个目录里有什么"。
 *   两个 store、两个加载点。
 * ★ D426 起它不再挂在某个页签上——技能页一打开就拉（列表下方那一段与目录开关都在
 *   同一屏），所以它与 `loadSkills()` 同一个节奏。扫完不写库；装哪条由使用者点
 *   （或由智能体的勾选在保存时触发），装的动作走 `POST /api/skills/install`。
 */
export const localSkillScan = writable<LocalSkillDirsState>({ dirs: [], skills: [], skipped: [] })

export const loadLocalSkillScan = (): Promise<RemoteLoadResult> =>
  load(
    'localSkillScan',
    async () => await api<LocalSkillDirsState>('/api/skills/local-dirs'),
    localSkillScan,
  )

/*
 * ⚠️ 2026-11（D123）：这里原来是 `loadTools()`（读 `/api/tools`）与
 *   `uninstallTool(id)`（卸载一个包），使用者只有工具页。工具页随工具包一起删了，
 *   两个函数一并删。
 */

// ⚠️ 这里原来还有一个 `setAgentTools()`（挂载/摘挂一个 agent 的工具组，
//    `PUT /api/agents/:id/tools`）。它的调用方（智能体详情里那个"可挂载的工具组"
//    勾选栏）先被撤掉，接口随后也删了，所以这个函数**上一轮就已经删掉**，
//    这段注释是这次清尾时补上的：不留一个"看起来还能挂"的写入口。



// ══════════════════════════════════════════════════════════════════
// 聊天的读写
// ══════════════════════════════════════════════════════════════════
//
// 写入口一律"先请求、再重取"（这个仓库没有乐观更新，除了一处：发送那一刻
// 本地先插一条占位，见 `chatPending`）。重取而不是把返回值塞进 store，是因为
// 列表的**顺序与计数**由服务端算（最近说话的在最前、turnCount 记了几轮），
// 本地拼一份迟早与服务端不一致，而不一致的表现是"列表顺序偶尔不对"。

export const loadConversations = (): Promise<RemoteLoadResult> =>
  load(
    'conversations',
    async () => (await api<{ items: ConversationListItem[] }>('/api/conversations')).items ?? [],
    conversations,
  )

const seenRequests = new Map<string, Promise<void>>()

function applySeenCursor(id: string, turnId: string, cursor: string): void {
  conversations.update((items) =>
    items.map((item) => {
      if (item.id !== id) return item
      if (item.unreadResult !== null && item.unreadResult.turnId !== cursor) return item
      return {
        ...item,
        lastSeenTerminalTurnId: cursor,
        unreadResult: item.unreadResult?.turnId === cursor ? null : item.unreadResult,
      }
    }),
  )
  chatDetail.update((detail) => {
    if (detail?.conversation.id !== id) return detail
    const latest = latestTerminalTurnId(detail.turns)
    if (latest !== turnId && latest !== cursor) return detail
    return {
      ...detail,
      conversation: { ...detail.conversation, lastSeenTerminalTurnId: cursor },
    }
  })
}

/** 把某个对话的最新终态标成已读；列表顺序由服务端决定，这里不重排。 */
export function markConversationSeen(id: string, turnId: string): Promise<void> {
  if (get(conversations).find((item) => item.id === id)?.lastSeenTerminalTurnId === turnId) {
    applySeenCursor(id, turnId, turnId)
    return Promise.resolve()
  }

  const key = `${id}:${turnId}`
  const pending = seenRequests.get(key)
  if (pending !== undefined) return pending

  const request = (async () => {
    const updated = await api<Conversation>(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ lastSeenTerminalTurnId: turnId }),
    })
    applySeenCursor(id, turnId, updated.lastSeenTerminalTurnId ?? turnId)
  })().finally(() => {
    seenRequests.delete(key)
  })
  seenRequests.set(key, request)
  return request
}

const CHAT_TURN_PAGE_SIZE = 30

let openConversationRequest = 0
let earlierConversationRequest = 0
let chatCandidatesRequest = 0

function conversationDetailUrl(id: string, beforeSeq?: number): string {
  const search = new URLSearchParams({ limit: String(CHAT_TURN_PAGE_SIZE) })
  if (beforeSeq !== undefined) search.set('beforeSeq', String(beforeSeq))
  return `/api/conversations/${encodeURIComponent(id)}?${search.toString()}`
}

function normalizeChatDetail(detail: ChatDetail): ChatDetail {
  const turns = mergeChatTurns([], detail.turns)
  const totalTurns = detail.totalTurns ?? turns.length
  const hasEarlier = hasEarlierChatTurns(turns.length, detail.totalTurns, detail.hasEarlier)
  return {
    ...detail,
    turns,
    totalTurns,
    hasEarlier,
    earlierBeforeSeq: earlierChatCursor(turns, hasEarlier, detail.earlierBeforeSeq),
  }
}

export async function loadChatCandidates(id: string): Promise<boolean> {
  const request = ++chatCandidatesRequest
  try {
    const [agent, workflow, skill, trigger] = await Promise.all([
      api<{ candidates?: AgentCandidate[] }>(
        `/api/conversations/${encodeURIComponent(id)}/agent-candidates`,
      ),
      api<{ candidates?: WorkflowCandidate[] }>(
        `/api/conversations/${encodeURIComponent(id)}/workflow-candidates`,
      ),
      api<{ candidates?: SkillCandidate[] }>(
        `/api/conversations/${encodeURIComponent(id)}/skill-candidates`,
      ),
      api<{ candidates?: TriggerCandidate[] }>(
        `/api/conversations/${encodeURIComponent(id)}/trigger-candidates`,
      ),
    ])
    if (request !== chatCandidatesRequest || get(activeConversationId) !== id) return false
    chatCandidates.set({
      agentCandidates: agent.candidates ?? [],
      workflowCandidates: workflow.candidates ?? [],
      skillCandidates: skill.candidates ?? [],
      triggerCandidates: trigger.candidates ?? [],
    })
    return true
  } catch {
    // 候选是附加卡片；扫描失败不能影响消息本身，下一次刷新自然重试。
    return false
  }
}

/** 打开一个对话：只拉最近一页回看数据。 */
export async function openConversation(id: string): Promise<ChatDetail | null> {
  const request = ++openConversationRequest
  earlierConversationRequest += 1
  chatCandidatesRequest += 1
  chatCandidates.set(emptyChatCandidates())
  loading.update((l) => ({ ...l, chatDetail: true, chatEarlier: false }))
  loadError.update((e) => ({ ...e, chatDetail: '', chatEarlier: '' }))
  try {
    const detail = normalizeChatDetail(await api<ChatDetail>(conversationDetailUrl(id)))
    if (request !== openConversationRequest) return null
    chatDetail.set(detail)
    activeConversationId.set(id)
    void loadChatCandidates(id)
    return detail
  } catch (err) {
    if (request === openConversationRequest) {
      loadError.update((e) => ({
        ...e,
        chatDetail: err instanceof Error ? err.message : String(err),
      }))
    }
    return null
  } finally {
    if (request === openConversationRequest) {
      loading.update((l) => ({ ...l, chatDetail: false }))
    }
  }
}

/** 刷新最新一页，但保留已经展开的早期轮次。 */
export async function refreshConversation(id: string): Promise<ChatDetail | null> {
  if (get(chatDetail)?.conversation.id !== id) return openConversation(id)
  loadError.update((e) => ({ ...e, chatDetail: '' }))
  try {
    const page = normalizeChatDetail(await api<ChatDetail>(conversationDetailUrl(id)))
    if (get(activeConversationId) !== id || get(chatDetail)?.conversation.id !== id) return null
    chatDetail.update((current) => {
      if (current?.conversation.id !== id) return current
      const turns = mergeChatTurns(current.turns, page.turns)
      const totalTurns = page.totalTurns ?? turns.length
      const hasEarlier = hasEarlierChatTurns(turns.length, page.totalTurns, page.hasEarlier)
      return {
        ...current,
        ...page,
        turns,
        totalTurns,
        hasEarlier,
        earlierBeforeSeq: earlierChatCursor(
          turns,
          hasEarlier,
          page.earlierBeforeSeq,
          current.earlierBeforeSeq,
        ),
      }
    })
    void loadChatCandidates(id)
    return get(chatDetail)
  } catch (err) {
    if (get(activeConversationId) === id) {
      loadError.update((e) => ({
        ...e,
        chatDetail: err instanceof Error ? err.message : String(err),
      }))
    }
    return null
  }
}

/** 按当前最早一轮的 seq 向前再取一页，并合并进当前对话。 */
export async function loadEarlierConversation(id: string, beforeSeq: number): Promise<boolean> {
  const current = get(chatDetail)
  if (
    current?.conversation.id !== id ||
    get(activeConversationId) !== id ||
    !Number.isSafeInteger(beforeSeq) ||
    beforeSeq < 1
  ) {
    return false
  }
  const request = ++earlierConversationRequest
  loading.update((l) => ({ ...l, chatEarlier: true }))
  loadError.update((e) => ({ ...e, chatEarlier: '' }))
  try {
    const page = normalizeChatDetail(
      await api<ChatDetail>(conversationDetailUrl(id, beforeSeq)),
    )
    if (request !== earlierConversationRequest || get(activeConversationId) !== id) return false
    let applied = false
    chatDetail.update((latest) => {
      if (latest?.conversation.id !== id) return latest
      const turns = mergeChatTurns(latest.turns, page.turns)
      const totalTurns = page.totalTurns ?? turns.length
      const hasEarlier = hasEarlierChatTurns(turns.length, page.totalTurns, page.hasEarlier)
      applied = true
      return {
        ...latest,
        turns,
        totalTurns,
        hasEarlier,
        earlierBeforeSeq: earlierChatCursor(
          turns,
          hasEarlier,
          page.earlierBeforeSeq,
          latest.earlierBeforeSeq,
        ),
      }
    })
    return applied
  } catch (err) {
    if (request === earlierConversationRequest && get(activeConversationId) === id) {
      loadError.update((e) => ({
        ...e,
        chatEarlier: err instanceof Error ? err.message : String(err),
      }))
    }
    return false
  } finally {
    if (request === earlierConversationRequest) {
      loading.update((l) => ({ ...l, chatEarlier: false }))
    }
  }
}

/**
 * 新建对话。
 *
 * ★★ D220（使用者："建立对话的时候，只是新建一个 Item，不需要发送第一句话"）：
 *   **`text` 可以省略**——省略就是"只建这条 item"，之后在对话页里敲第一句
 *   （走 `sendChatTurn`）。标题由第一句话来命名，改名之后不再被覆盖（规则在
 *   daemon 的 `submitChatTurn` 里，只补空标题）。
 *
 * 传了 `text` 则是"建对话并把第一句发出去"——「新对话」那条快捷路仍然用它。
 */
export async function startConversation(input: {
  agentId: string
  /** 省略 = 只建 item，不发第一句。 */
  text?: string
  workDir?: string
  /** 临时聊天：不进入聊天列表。 */
  ephemeral?: boolean
  /**
   * 这个对话额外带的 skill。
   *
   * 「新对话」那个下拉里选了**没人挂的** skill 时才有值：有主的 skill 走"选它 =
   * 选那个人"，执行者自己就带着它，不需要在这里再传一遍。省略 = 不带。
   */
  skillIds?: string[]
}): Promise<{
  conversation: Conversation
  turn: ChatTurnView | null
  runId: string | null
  externalPathScan?: { added: string[]; missing: string[] }
}> {
  const out = await api<{
    conversation: Conversation
    turn: ChatTurnView | null
    runId: string | null
    externalPathScan?: { added: string[]; missing: string[] }
  }>(
    '/api/conversations',
    {
      method: 'POST',
      body: JSON.stringify({
        agentId: input.agentId,
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(input.workDir ? { workDir: input.workDir } : {}),
        ...(input.ephemeral === true ? { ephemeral: true } : {}),
        ...(input.skillIds && input.skillIds.length > 0 ? { skillIds: input.skillIds } : {}),
      }),
    },
  )
  await loadConversations()
  await openConversation(out.conversation.id)
  return out
}

export async function startExperimentConversation(input: {
  agentId: string
  title?: string
  text?: string
}): Promise<{
  experiment: Experiment
  conversation: Conversation
  turn: ChatTurnView | null
  runId: string | null
  externalPathScan?: { added: string[]; missing: string[] }
}> {
  const out = await api<{
    experiment: Experiment
    conversation: Conversation
    turn: ChatTurnView | null
    runId: string | null
    externalPathScan?: { added: string[]; missing: string[] }
  }>(
    ['', 'api', 'experiments', 'conversations'].join(String.fromCharCode(47)),
    {
      method: 'POST',
      body: JSON.stringify({
        agentId: input.agentId,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.text === undefined ? {} : { text: input.text }),
      }),
    },
  )
  await loadConversations()
  await openConversation(out.conversation.id)
  return out
}

/**
 * 接着说一句。`no_capacity`（429）会被 `BusyError` 抛出来，由界面显示原文。
 *
 * ★ D320：`quotedTurns` = 这一轮**引用的素材**（别的对话里的若干轮）。省掉这个键
 *   就是"没有引用"——服务端据此在投递时不加指针（投递内容与使用者那句话**逐字相同**）。
 */
export async function sendChatTurn(
  conversationId: string,
  text: string,
  attachments?: readonly Attachment[],
): Promise<{
  turn: ChatTurnView
  runId: string | null
  externalPathScan?: { added: string[]; missing: string[] }
}> {
  const body: Record<string, unknown> = { text }
  if (attachments !== undefined && attachments.length > 0) body['attachments'] = attachments
  const out = await api<{
    turn: ChatTurnView
    runId: string | null
    externalPathScan?: { added: string[]; missing: string[] }
  }>(
    `/api/conversations/${conversationId}/turns`,
    { method: 'POST', body: JSON.stringify(body) },
  )
  return out
}

export async function addConversationExternalPath(
  conversationId: string,
  path: string,
): Promise<boolean> {
  const out = await api<{ conversation: Conversation; added: boolean }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/external-paths`,
    { method: 'POST', body: JSON.stringify({ path }) },
  )
  chatDetail.update((detail) =>
    detail?.conversation.id === conversationId
      ? { ...detail, conversation: out.conversation }
      : detail,
  )
  conversations.update((items) =>
    items.map((item) => (item.id === conversationId ? { ...item, ...out.conversation } : item)),
  )
  return out.added
}

export async function removeConversationExternalPath(
  conversationId: string,
  path: string,
): Promise<boolean> {
  const out = await api<{ conversation: Conversation; removed: boolean }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/external-paths`,
    { method: 'DELETE', body: JSON.stringify({ path }) },
  )
  chatDetail.update((detail) =>
    detail?.conversation.id === conversationId
      ? { ...detail, conversation: out.conversation }
      : detail,
  )
  conversations.update((items) =>
    items.map((item) => (item.id === conversationId ? { ...item, ...out.conversation } : item)),
  )
  return out.removed
}

/** 调整一个已被对话引用的工作区外路径权限；只有 daemon 已记录的路径可改。 */
export async function setConversationExternalPathMode(
  conversationId: string,
  path: string,
  mode: 'read' | 'write',
): Promise<Conversation> {
  const updated = await api<Conversation>(
    `/api/conversations/${encodeURIComponent(conversationId)}/external-paths`,
    { method: 'PATCH', body: JSON.stringify({ path, mode }) },
  )
  chatDetail.update((detail) =>
    detail?.conversation.id === conversationId
      ? { ...detail, conversation: updated }
      : detail,
  )
  conversations.update((items) =>
    items.map((item) => (item.id === conversationId ? { ...item, ...updated } : item)),
  )
  return updated
}

/**
 * 内置斜杠命令的清单（`GET /api/slash`）。
 *
 * ★ 前端**不硬编码任何命令名**：清单由 daemon 给，加一条命令只改 daemon 一个目录。
 *
 * ⚠️ 拿不到就返回空数组（不抛错）：命令是本功能的一部分，而"取不到清单"的正确
 *   表现是**不弹提示**，不是让聊天页报一行红字——发送本身不受影响。
 *   旧 daemon 上没有这个路径（由 `Capability.SlashCommands` 判定，调用方也不会来问）。
 */
export async function loadSlashCommands(conversationId = ''): Promise<SlashCommandInfo[]> {
  try {
    /*
     * ★★ D513：带上 `conversationId` —— 清单是**每个执行者不同**的：
     * 内置命令 + 这个执行者带的技能（库里的 + 独有目录里的）。不传 = 只有内置命令。
     */
    const qs = conversationId === '' ? '' : `?conversationId=${encodeURIComponent(conversationId)}`
    const out = await api<{ items?: SlashCommandInfo[] }>(`/api/slash${qs}`)
    return out.items ?? []
  } catch {
    return []
  }
}

/**
 * ★★ D513：设置这个对话**常驻**的技能（pstack 的 custom mode）。
 *
 * 服务端会校验"这些名字是不是这个执行者真的带着的技能"——写进一条它没有的名字，
 * 等于每一轮都点名一个不存在的东西，而那种失败在提示里看不出来。
 */

/**
 * 展开一条斜杠命令：`/kb md,txt` ⇒ 要发给智能体的那段话。
 *
 * 三种结果（调用方按 `name` 与 `prompt` 区分）：
 *   · `{ name: null }`               —— 不是命令 ⇒ **原样发送**使用者那句话；
 *   · `{ name: 'kb', prompt: '…' }`  —— 发送 `prompt`；
 *   · `{ name: 'kb', prompt: '' }`   —— 命令自己干完了 ⇒ **什么都不发**，界面只说一句已执行。
 *
 * ⚠️ **失败一律按"不是命令"处理**（返回 `name: null`）：命令展开是锦上添花，
 *   它绝不能变成"消息发不出去"的理由——网络抖一下、daemon 恰好没有这条路由，
 *   都不该让使用者的那句话消失。
 */
export async function expandSlashTurn(
  conversationId: string,
  text: string,
): Promise<{ name: string | null; prompt: string }> {
  try {
    const out = await api<{ name?: string | null; prompt?: string }>('/api/slash/expand', {
      method: 'POST',
      body: JSON.stringify({ conversationId, text }),
    })
    const name = typeof out.name === 'string' && out.name !== '' ? out.name : null
    return { name, prompt: name === null ? '' : (out.prompt ?? '') }
  } catch {
    return { name: null, prompt: '' }
  }
}

export async function renameConversation(id: string, title: string): Promise<void> {
  await api(`/api/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) })
  await loadConversations()
  if (get(activeConversationId) === id) await refreshConversation(id)
}

/**
 * 置顶 / 取消置顶一个对话。
 *
 * 排序由服务端算（置顶项在前、彼此按置顶时间倒序），所以 PATCH 完重取列表，
 * 不在前端自己插到顶部——本地拼顺序迟早跟服务端走偏。
 */
export async function setConversationPinned(id: string, pinned: boolean): Promise<void> {
  await api(`/api/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ pinned }) })
  await loadConversations()
}

/**
 * 删对话。**run 留着**（审计与成本统计还认得它），所以这里只重取对话列表。
 *
 * ★ D374：daemon 那边还会清掉**平台自己写进工作目录的东西**（`.agentdeck/`、
 *   `attachments/`、注入物），agent 的产出保留——清完什么都不剩时连目录一起删。
 *   那是服务端的事，界面不用跟着做，也没有要刷新的东西（目录不在这份 store 里）。
 */
export async function deleteConversation(id: string): Promise<void> {
  await api(`/api/conversations/${id}`, { method: 'DELETE' })
  if (get(activeConversationId) === id) {
    activeConversationId.set(null)
    chatDetail.set(null)
    chatCandidatesRequest += 1
    chatCandidates.set(emptyChatCandidates())
    chatLiveRunId.set(null)
  }
  await loadConversations()
}

/**
 * 删任务——**连同它的全部执行记录**（连带范围见 daemon 侧 `Store.deleteIssue`）。
 * 与删对话不同：run 是审计记录，但任务没了，挂在它名下的执行记录也没了意义，
 * 所以这里重取任务列表**和**执行记录两份。当前选中的任务是否要清掉由调用方
 * （Tasks 页）决定——列表推导会把它变成 `null`，这里只负责数据。
 */
export async function deleteTask(id: string): Promise<void> {
  await api(`/api/issues/${id}`, { method: 'DELETE' })
  await Promise.all([loadIssues(), loadRuns(), loadWorkbench()])
}

export const loadInbox = (): Promise<RemoteLoadResult> =>
  load(
    'inbox',
    async () => (await api<{ items: InboxItem[] }>('/api/inbox')).items ?? [],
    inbox,
  )

export async function markInboxRead(id: string): Promise<void> {
  await api(`/api/inbox/${encodeURIComponent(id)}/read`, { method: 'POST' })
  await loadInbox()
}

export const loadTemplateKit = (): Promise<RemoteLoadResult> =>
  load('templateKit', () => api<TemplateKit>('/api/first-sentence/templates'), templateKit)

/**
 * 预览一段模版会渲染成什么。
 *
 * ★ 走**服务端**的渲染器：前端自己拼一段"看起来差不多"的文字，迟早与真实
 *   投递的东西走偏——而"预览里好好的"正是这个功能最该防的错觉。
 *   服务端同时会过一遍校验，所以这里抛出的错误与保存时是**同一句**。
 */
/**
 * 预览**某一块**模版会渲染成什么（2026-10 三框改造后按块预览）。
 *
 * ★ 走**服务端**的渲染器：前端自己拼一段"看起来差不多"的文字，迟早与真实
 *   投递的东西走偏——而"预览里好好的"正是这个功能最该防的错觉。
 *   服务端同时会过一遍校验，所以这里抛出的错误与保存时是**同一句**。
 */
export async function previewFirstSentence(
  kind: FirstSentenceKind,
  block: TemplateBlock,
  template: string,
): Promise<string> {
  const { text } = await api<{ text: string }>('/api/first-sentence/preview', {
    method: 'POST',
    body: JSON.stringify({ kind, block, template }),
  })
  return text
}

/**
 * 新建一个 agent。
 *
 * 校验交给**服务端**（它是权威），这里只负责把服务端给的原文带回去——
 * 在客户端重写一遍校验规则，两处迟早不一致，而"客户端放行、服务端拒绝"
 * 的体验最糟：表单里什么错都没显示，提交却失败。
 */
/**
 * 保存**全局**的第一句话模版（D32，2026-10 起三块各一份）。
 *
 * ★ 只改传了的那些键（PATCH 语义）：某一框空串 = 回到平台默认。
 *   校验在服务端（同一个 `validateTemplate`），这里只把它的原文带回去。
 */
export async function saveFirstSentenceTemplates(patch: {
  execute?: Partial<BlockTemplates>
  review?: Partial<BlockTemplates>
  /** 聊天那一份（2026-09 加的第三份模版）。 */
  chat?: Partial<BlockTemplates>
}): Promise<void> {
  await api('/api/first-sentence/templates', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
  await loadTemplateKit()
}

export async function createAgent(input: {
  name: string
  /*
   * ⚠️ 2026-11（S4，D127）：这里原来是 `role: AgentRole`。**角色退场** ⇒ 新建
   *   agent 不再问"它是什么角色"（服务端也不再收那个键）。
   */
  instructions: string
  skillIds: string[]
  runtimeKey: string
  /**
   * ⚠️ 2026-10（使用者的决定）：`reviewerAgentId` 与 `workDir` **不再由新建表单
   * 生成**（审核走智能体组；工作目录是任务级的）。协议字段原样保留——老数据
   * 继续有效，需要时直接调接口仍能写。这里干脆不声明，避免界面再把它捞回来。
   */
  /** 审核标准（D37）——只对审核者有意义；执行者传 null。 */
  reviewStandard?: ReviewStandard | null
  /**
   * ★ 2026-11（D146）：**接入点**（`chat` / `task` / `workflow`），新建表单那一格勾的。
   *   不传 = 服务端按三项全开落库（与 `entriesOf()` 对用户记录的回退一致）。
   */
  entries?: string[]
  teamMemberEnabled?: boolean
  teamLeadEnabled?: boolean
  /**
   * ⚠️ 2026-10：这里原来还有 **`allowedActions` / `actionParams` / `debugActions`**
   *    三个"行动权限"字段（D40 收口时它们是审核者身上的配置）。**整个能力从
   *    agent 上撤掉了**——"判完允许动什么"属于**这条链**（这队人的活判过之后允许
   *    做什么），不属于审核者个人：同一个审核者在不同组里本来就该配不同的权限。
   *
   *    后来它们短暂地搬到智能体组上，2026-11（D123）随**动作能力整体退场**彻底
   *    消失——现在既没有 agent 级也没有组级的动作配置，判决也不再触发动作。
   *
   *    ★ 服务端**不留情面**：新建 / 编辑一个 agent 时带上这三个键（或那个已撤掉的
   *      `reviewerAgentId`）会被 400「不认识的字段」——保留它们等于把这个概念从
   *      界面这一侧再捞回来。
   */
  /*
   * ⚠️ 2026-11（S3）：`ownerGroupId`（私有归属）随智能体组退场删——没有"组"可归属了。
   */
}): Promise<Agent> {
  const agent = await api<Agent>('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: input.name,
      instructions: input.instructions,
      skillIds: input.skillIds,
      runtimeKey: input.runtimeKey,
      reviewStandard: input.reviewStandard ?? null,
      ...(input.entries !== undefined ? { entries: input.entries } : {}),
      ...(input.teamMemberEnabled !== undefined
        ? { teamMemberEnabled: input.teamMemberEnabled }
        : {}),
      ...(input.teamLeadEnabled !== undefined ? { teamLeadEnabled: input.teamLeadEnabled } : {}),
    }),
  })
  await loadAgents()
  return agent
}

/**
 * 改一个 agent（PATCH 语义：只改传了的字段）。
 *
 * 校验交给服务端（它是权威）；这里只把它的原文带回去，不在客户端重写一遍
 * ——两处规则迟早不一致，而"客户端放行、服务端拒绝"的体验最糟。
 */
export async function updateAgent(
  id: string,
  patch: Record<string, unknown>,
): Promise<Agent & { memorySkipped?: string[] }> {
  /**
   * ★ 分批第 250 批：服务端会把"因为已经有了而没加"的那些带回来（`memorySkipped`）。
   *   这里原样透传——**不能吞掉**：人加了一条与现有记忆相同的，界面必须说一句
   *   "这条已经在了"，否则他以为加上了。
   */
  const agent = await api<Agent & { memorySkipped?: string[] }>(
    `/api/agents/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(patch) },
  )
  await loadAgents()
  return agent
}

/**
 * 删一个 agent（2026-11：智能体编辑页底部新增的「删除」）。
 *
 * 服务端有两道闸（被智能体组引用 / 是默认智能体），拒绝时会把"下一步怎么做"
 * 说清；历史 run 不挡（run 上是执行时的快照）。删完刷新列表。
 */
export async function deleteAgent(id: string): Promise<void> {
  await api(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' })
  await loadAgents()
}

// ────────────────────────────────────────────────────────────────
// 独有技能（2026-11，D111）
// ════════════════════════════════════════════════════════════════
// 与"挂载的技能"（`skillIds` 引用技能库）两码事：独有技能是**这个智能体目录里
// 的文件**（`agents/<名字>/skills/<名字>/SKILL.md`）。它不进技能库、不进技能页、
// 不可卸载；删智能体连目录一起删。改它走 `PUT /api/agents/:id/skills/:name`，
// 校验与安装接口同一关（服务端）。
// ⚠️ 只读态（内置智能体）不调这三个——界面第一道闸，服务端第二道。

export async function listExclusiveSkills(agentId: string): Promise<AgentExclusiveSkill[]> {
  const out = await api<{ skills: AgentExclusiveSkill[] }>(
    `/api/agents/${encodeURIComponent(agentId)}/skills`,
  )
  return out.skills
}

export async function deleteExclusiveSkill(agentId: string, name: string): Promise<void> {
  await api(`/api/agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  })
}
