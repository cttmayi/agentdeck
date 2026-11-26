/**
 * 聊天/任务沉淀 skill（2026-10，D80）——素材打包与起草 prompt 组装。
 *
 * 两个场景、一套流水线（设计文档 `docs/design/skill-crystallization.md`）：
 *
 *   · **聊天（conversation）**：素材 = 整个会话所有轮次 run 的 events
 *     （消息 + 工具调用 + 输入输出）。
 *   · **任务（task）**：素材 = 任务 run 的 events + 审核判决（有则带）
 *     + 用户反馈（有则带、可补充）。
 *
 * 素材**必须保留工具调用及其结果**——提炼"怎么做"依赖真实的命令/脚本，
 * 只给对话文本会写出幻觉步骤（设计 §4.1 的硬要求）。
 *
 * 本模块只负责"打包成什么文本 + 起草指令长什么样"；起 run、落盘、git 化
 * 由 server.ts 的沉淀路由调用 executor / store / skill-mine 完成。
 */

import { isTerminalRunStatus } from '@agentdeck/protocol'
import type { Store } from '@agentdeck/domain'
import { formatRunMessages, lastTextOf } from './run-text.ts'
import { groupByChain } from './draft-chain.ts'
import { collectMaterial, isMaterialEmpty } from './crystallize-material.ts'

/*
 * ★ D294：这里原来有一份 `TERMINAL_EXEC_STATUSES = ['completed','failed','cancelled']`，
 *   注释写着"与 server.ts 的同一份清单（crystallize 不 import server）"——"不 import
 *   server"是对的，但**它谁也不该抄**：协议里本来就有一份（还有个 `isTerminalRunStatus()`，
 *   当时零引用）。所以现在直接调协议那个判定，这份清单删掉。
 */
import type {
  Agent,
  Conversation,
  CrystallizeTargetRef,
  Issue,
  Run,
  RunId,
  Skill,
} from '@agentdeck/protocol'

/** 沉淀目标面板需要的信息（§4.1 第 1 步 + §4.3 触发前置）。 */
export interface CrystallizeTargets {
  /** 本次对话/任务**实际加载**的 skill（agent 挂的 ∪ 对话额外带的）。 */
  loadedSkills: Array<{
    id: string
    name: string
    description: string | null
    /** 'mine' = 提炼的（可进化）；'local'/'remote' = 安装的（更新=存为你的版本并遮蔽）。 */
    source: Skill['source']
  }>
  /** 任务被审核过（存在 completed 的 review run）——任务按钮可用性判据之一。 */
  /*
   * ⚠️ 2026-11（D125）：这里原来是 `reviewed: boolean`——"这条任务被审核过"，
   *   沉淀门槛（设计 §4.3）的一半。审核 run 退场 ⇒ 那个事实不存在了，字段删。
   */
  /**
   * 任务已有用户反馈。当前平台没有独立的 run 反馈机制，恒 false；
   * 面板上提供"补充反馈"输入（填了进素材）。判据保留字段位：
   * 将来有反馈记录机制时从这里接。
   */
  hasUserFeedback: boolean
  /** 素材作用域：conversation = 聊天场景；task = 任务场景（含审核/反馈）。 */
  scope: 'conversation' | 'task'
  /**
   * 素材统计（界面改版 §4.1.1：起草前就显示"N 轮 / M 次工具调用"）。
   * `null` = 素材为空（没有可沉淀的内容）——前端在目标态就禁用 [开始起草]，
   * **早失败**而不是起草完才发现 400 empty_material。
   */
  materialStats: { turns: number; toolCalls: number } | null
  /**
   * 该来源最近一条 skill-draft 起草 run（恢复进行中的起草）。
   * 起草中（非终态）与已完成待审阅都算；**已入库的也算**（分批第 239 批：入库后还能
   * 接着改、接着入库），只有已放弃的不算。`null` = 没有进行中的起草。
   *
   * ⚠️ 2026-10-21 加了一个例外：**进来的 run 本身就是一条草稿时，就挂它**
   * （见 `crystallizeTargets` 里的 `requested`）——URL 指名了哪条草稿就是哪条。
   */
  activeDraft: { runId: string; status: Run['status']; target: CrystallizeTargetRef } | null
}

/**
 * ★ 三轮：入参可能是**起草 run 自己**（沉淀页左栏列的是草稿，点一条进来的
 * 地址就是 `#/crystallize/<draftRunId>`）。起草 run 不是素材来源——它自己的
 * 事件是产出的 SKILL.md，拿它当素材会"用草稿沉淀草稿"。所以认出 skill-draft
 * 就顺着 `subject.sourceRunId` 换回源 run，之后一切照旧（activeDraft 里
 * 正好能找回这条草稿 → 流程页直接进「继续」恢复）。
 *
 * 这一处收口让**所有入口**都成立：左栏点草稿、旧书签里存的是草稿 runId、
 * 以后别的地方再冒出草稿 id，都不用各自记得先解析一次。
 * 源 run 已被清理时原样返回（调用方自己会走到"素材为空/找不到"的正常分支）。
 */
export async function resolveSourceRun(store: Store, run: Run): Promise<Run> {
  if (run.subject.type !== 'skill-draft') return run
  const sourceId = run.subject.sourceRunId
  if (sourceId === undefined) return run
  return (await store.getRun(sourceId as RunId)) ?? run
}

/**
 * 目标信息：本次对话/任务加载了哪些 skill、任务有没有审核过。
 *
 * 加载的 skill = **执行者挂的 ∪ 对话额外带的**（与 `chat.ts` 的注入口径一致——
 * 注入的是哪些，能"矫正"的就是哪些）。
 */
export async function crystallizeTargets(
  store: Store,
  run: Run,
): Promise<CrystallizeTargets> {
  // ══════════════════════════════════════════════════════════════════
  // ★★ URL 指名的那条草稿优先（2026-10-21，真机量出来的缺陷）
  // ══════════════════════════════════════════════════════════════════
  //
  // 原来这里把"进来的 run 是不是草稿"这个信息**丢掉了**：先解析成来源、再一律取
  // 「该来源最新那条草稿」。后果在真机上很实在——同一个来源下有几条草稿时，
  // 「沉淀」列表里是**几行、点开却是同一条**（实测：同一个对话来源下 4 条草稿，
  // 只有最新那条能看；其余几条**花钱审核出来的判决与问题清单在界面上打不开**，
  // 那条 `#/crystallize/<草稿id>` 深链等于失效）。
  //
  // 现在的口径：
  //   · 进来的 run 是草稿 ⇒ **就挂它**（含已入库的：点它进来要看到的就是"这条已经入库了"
  //     与那次入库的 git 历史，这正是"回看"该有的行为）；
  //   · 已丢弃（`discarded`）的不复活——丢弃是列表里一个明确的动作，
  //     深链不该把它拉回界面上（回到"取最新那条"的老口径）；
  //   · 进来的 run 是来源 ⇒ 老口径不变（最近一条未入库的）。
  const requested = draftInfo(run)
  run = await resolveSourceRun(store, run)

  let agentId: string = run.agentId as string
  let extraSkillIds: string[] = []
  let scope: 'conversation' | 'task' = 'task'

  if (run.subject.type === 'conversation') {
    scope = 'conversation'
    const conversation = await store.getConversation(run.subject.id as Conversation['id'])
    if (conversation) {
      agentId = conversation.agentId as string
      extraSkillIds = conversation.skillIds.map((id) => id as string)
    }
  }
  /*
   * ⚠️ 2026-11（D125）：这里原来是任务场景的"审核过没有"——翻全部 run 找一条
   *   `kind === 'review'` 且 subject 指向这条执行、且已完成的。审核 run 退场 ⇒
   *   没有可翻的东西，整段删（连同 `reviewed` 这个返回值）。
   */

  const loadedSkills = await resolveLoadedSkills(store, agentId, extraSkillIds)

  // ── 素材统计（起草前可见，§4.1.1）──
  // 与 /draft 调用**同一个** `collectMaterial`（四轮起素材落盘，包里已经没有
  // "一整块文本"了）：空素材 = null（前端据此早失败，不必跑完才发现）。
  const collected = await collectMaterial(store, run)
  const materialStats = isMaterialEmpty(collected) ? null : collected.stats

  // ── 恢复进行中的起草（§4.1.1）──
  // 找该来源最近一条**未入库**（crystallized 不是 true）的 skill-draft run。
  // 口径：任务 = 源 run id 精确匹配；对话 = 会话所有轮次的 runId 都算
  // （一个会话多条 run，流程页从哪一轮进都可能）。
  const activeDraft = requested ?? (await findActiveDraft(store, run))

  return {
    loadedSkills,
    hasUserFeedback: false,
    scope,
    materialStats,
    activeDraft,
  }
}

/**
 * 找该来源最近一条未入库的 skill-draft run（恢复进行中的起草）。
 *
 * 匹配口径：
 *   · 任务（run.subject.type !== 'conversation'）——`subject.sourceRunId === run.id`；
 *   · 对话——run 是某一轮的 run，会话还有别的轮：先取会话全部轮次的 runId，
 *     再匹配 `sourceRunId ∈ 那些 runId`。
 * 排序取 `queuedAt` 最新一条；只有 `discarded: true`（已放弃）的跳过——
 * `crystallized: true`（已入库）**不再**跳过（分批第 239 批：入库后还能接着改、接着入库）。
 * 带上起草时落库的沉淀目标（`crystallizeTarget`），前端按它还原目标。
 */
async function findActiveDraft(
  store: Store,
  run: Run,
): Promise<{ runId: string; status: Run['status']; target: CrystallizeTargetRef } | null> {
  const page = await store.listRuns({ workspaceId: run.workspaceId, limit: 10_000 })
  const drafts = page.items.filter(
    (r) => r.kind === 'execute' && r.subject.type === 'skill-draft',
  )
  if (drafts.length === 0) return null

  // 对话：收集会话所有轮次的 runId（含当前这条）
  let sourceRunIds: string[]
  if (run.subject.type === 'conversation') {
    const turns = await store.listChatTurns(run.subject.id as Conversation['id'])
    const ids = turns.map((t) => (t.runId ? (t.runId as string) : '')).filter((x) => x !== '')
    if (!ids.includes(run.id as string)) ids.push(run.id as string)
    sourceRunIds = ids
  } else {
    sourceRunIds = [run.id as string]
  }

  /**
   * ★ 分批第 239 批（使用者定）：**已入库的草稿照样算"进行中的起草"**。
   *
   * 原话："确认入库后不删除，依然还可以继续反馈修改。并可以持续入库"。
   * 所以这里只排除**已放弃**的；`crystallized` 不再是终点（它是"这条链进过库"的
   * 事实，界面上的状态徽标还看它）。刷新之后回到来源页，仍然接得上这一条。
   */
  const matched = drafts
    .filter((r) => {
      if (r.discarded === true) return false
      const src = r.subject.sourceRunId
      return src !== undefined && sourceRunIds.includes(src)
    })
    .sort((a, b) => b.queuedAt - a.queuedAt)

  /**
   * ★ 分批第 28 批：**链上有任何一版已入库/已放弃 ⇒ 整条链都不算"进行中的起草"**。
   *
   * 为什么逐版判不够（使用者报的"被重新拉出来了"）：入库原来只给**最新那一版**打
   * `crystallized`，同一任务里更早的版本没有标记 ⇒ 它们会被当成"进行中的起草"复活。
   * 真机 store 里就有两个这样的链：`1SJ4XF`（5 版，最新已入库，4 版漏标）与
   * `SXFQP8`（2 版，最新已入库，1 版漏标）。
   *
   * 写侧已经改成"入库标记整条链"（见 `server.ts` 的 save-draft 路由），这里是**读侧兜底**：
   * 那两个链的标记已经写在盘上了，不该等下次入库才修好。
   */
  const settledByChain = new Set<string>()
  const byId = new Map(drafts.map((r) => [r.id as string, r]))
  for (const r of drafts) {
    // ★ 分批第 239 批：只有**放弃**会让整条链沉下去；入库不再算"结束"（见上）。
    if (r.discarded !== true) continue
    // 沿 `revisedFrom` 上溯到根，再向下把所有同根的都算进去
    let cur = r
    let hops = 0
    while (cur.revisedFrom !== undefined && cur.revisedFrom !== null && hops < 60) {
      const parent = byId.get(cur.revisedFrom as string)
      if (parent === undefined) break
      cur = parent
      hops += 1
    }
    settledByChain.add(cur.id as string)
  }
  const rootOfDraft = (r: (typeof drafts)[number]): string => {
    let cur = r
    let hops = 0
    while (cur.revisedFrom !== undefined && cur.revisedFrom !== null && hops < 60) {
      const parent = byId.get(cur.revisedFrom as string)
      if (parent === undefined) break
      cur = parent
      hops += 1
    }
    return cur.id as string
  }
  const alive = matched.filter((r) => !settledByChain.has(rootOfDraft(r)))
  return draftInfo(alive[0])
}

/**
 * 一条 run ⇒ 「进行中的起草」那份信息（`activeDraft` 的形状）。
 *
 * 抽出来是因为有**两个**调用方：`findActiveDraft`（最新那条）与 `crystallizeTargets`
 * 里"URL 指名的那条"——两处必须同一种形状、同一套判据（`crystallizeTarget` 有没有落库），
 * 抄两份早晚会漂。
 *
 * ⚠️ `discarded` 在这里也判：已丢弃的草稿**不复活**（丢弃是列表里明确的动作；
 * 深链拿着旧 URL 回来不该把它拉回界面上）。
 */
/**
 * 链上的 run 记录少了几条：只可能在两次查询之间被删掉。
 *
 * 为什么只报一句、不改口径：这里没法凭空补出一条 run。"少一条就少一条"是诚实的结果；
 * 悄悄按剩下的算会让"第几版"对不上磁盘上的快照。
 */
function warnIfIncompleteChain(rootId: string, chainLength: number, found: number): void {
  console.warn(
    `[crystallize] 链 ${rootId} 的 run 记录只读到 ${found}/${chainLength} 条（期间被删过？）`,
  )
}

function draftInfo(
  draft: Run | undefined,
): { runId: string; status: Run['status']; target: CrystallizeTargetRef } | null {
  if (!draft) return null
  if (draft.kind !== 'execute' || draft.subject.type !== 'skill-draft') return null
  if (draft.discarded === true) return null
  const target = draft.crystallizeTarget
  if (!target) return null
  // ★ 分批第 191 批：「优化智能体指令」这条目标已经删了（沉淀只产出 skill）。
  //   历史草稿里还留着 `{"kind":"agent"}` 的记录，它们**不进界面**：这条链上已经没有
  //   能跑通的入库路径（入库只认 `skill/SKILL.md`），留着只会让人点进一个死现场。
  if (target.kind === 'agent') return null
  return { runId: draft.id as string, status: draft.status, target }
}

/**
 * 解析"实际加载"的 skill：执行者挂的 ∪ 额外带的（按 id 去重，保留序）。
 */
async function resolveLoadedSkills(
  store: Store,
  agentId: string,
  extraSkillIds: string[],
): Promise<CrystallizeTargets['loadedSkills']> {
  const agent = await store.getAgentById(agentId as Agent['id'])
  const all = await store.listSkills(agent?.workspaceId ?? ('' as never))
  const byId = new Map(all.map((s) => [s.id as string, s]))
  const seen = new Set<string>()
  const out: CrystallizeTargets['loadedSkills'] = []
  const wanted = [...(agent?.skillIds.map((id) => id as string) ?? []), ...extraSkillIds]
  for (const id of wanted) {
    if (seen.has(id)) continue
    seen.add(id)
    const skill = byId.get(id)
    if (skill) {
      out.push({
        id: skill.id as string,
        name: skill.name,
        description: skill.description,
        source: skill.source,
      })
    }
  }
  return out
}



/**
 * 起草 run 的指令（进第一句话的 ③ 任务块）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 分批第 210 批（使用者定）：**写法归使用者装的技能，平台不再自带一份**
 * ══════════════════════════════════════════════════════════════════
 *
 * 上一版这里内联了一段 1731 字的「写作规范」（平台内置的 `writing-skills` 正文）
 * ——于是同一件事有两个权威：使用者装的 distilly（挂在起草者身上、随 run 注入）
 * 和平台自带的那份。使用者读到 prompt 的第一句就停了：「怎么还在用 writing-skill，
 * 不是应该用安装的 distilly 吗」。
 *
 * 那份内联的来由是"技能注入走 runtime 相关目录，换 CLI 可能送不到"。但这条理由
 * 现在**已经不成立**：起草 run 的前提就是"装了一条 distilly、它挂在起草者身上"，
 * 注入通道与任何技能共用同一条——所以内联只是把同一件事说两遍，而且两份会漂。
 *
 * 于是这里只剩**平台特有的硬事实**（机器真的会拒的那些）：文件落在哪、frontmatter
 * 要有 name/description。写法（结构、命名、自检）一个字都不写，归那份技能。
 *
 * ══════════════════════════════════════════════════════════════════
 * 分批第 211 批（使用者定）：**不再有"协议文件名"**
 * ══════════════════════════════════════════════════════════════════
 *
 * 上一版这里有两条协议：`material/QUESTIONS.md`（它在问）、`skill/REFUSED.md`（它不做了）。
 * 使用者问「人之间在对话框里看 AI 的回答就好了，应该不需要 REFUSED 的特殊处理才对」——
 * 对的。那两件事平台本来就判得出：**`skill/SKILL.md` 在不在**。
 *   · 没交 ⇒ 这一轮它只是说了话（问也好、说"不值得"也好），界面就把它说的话当一条消息；
 *   · 交了 ⇒ 才是产出，才谈入库。
 * 于是这里只剩一句人话：「信息不够就先问、不值得做就直说，都写在回复里」。
 */
/**
 * 起草 run 的指令（进第一句话的 ③ 任务块）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 分批第 218 批（使用者："第一句话任务可以再精简吗"）：**只说索引页里没有的东西**
 * ══════════════════════════════════════════════════════════════════
 *
 * 一路砍下来（2785 → 685 → 540 → 383 → 现在）靠的不是惜字，而是找出**同一件事被说了两遍**：
 *
 *   · 「作用描述 → `description` 以它为基底」——`00-README.md` 的目标那一行就是这么写的；
 *   · 「要更新的技能全文在 `existing-skill/`，请修订不要重写」——同一行里；
 *   · 「改版：`skill/` 里已是上一版 / 意见在 `feedback.md` 优先级最高 / 只改点到的地方 /
 *     写完整文件 / 以磁盘为准」——`startReviseRun` 往索引页追加的那一节里逐条写着，还带
 *     "这一版不是新开的小屋"与"接没接上次会话"。
 *   · 「这次沉淀的是一段聊天 / 一个任务 / 空白起」——索引页第一行就是「来源：…」。
 *
 * 于是这里只留**索引页不说、平台又真的会拒**的几件：素材在哪、产出写到哪、`SKILL.md` 的
 * frontmatter、以及"问与拒绝都用说的"（那是**输出协议**，不是写法）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 分批第 220 批（使用者："SKILL.md 是它生成的，应该不需要细节描述才对"）：**frontmatter 那句也删了**
 * ══════════════════════════════════════════════════════════════════
 *
 * 按他说的去核对了一遍——用真机上装的那份 distilly 的写入器真生成一份：
 *
 *     python3 <distilly>/tools/skill_writer.py --action create --name mini-flow \
 *       --name 小流程 --meta meta.json --work work.md --persona work.md --base-dir skill
 *
 * 它写出 `skill/mini-flow/{SKILL.md,meta.json,manifest.json,work.md,work_skill.md,
 * persona.md,persona_skill.md}`，其中 `SKILL.md` 的 frontmatter 是
 * `name: colleague-mini-flow` + `description: <meta.summary>` + `user-invocable: true`。
 * 拿平台的读取与体检量它：`mode: files`、`skillPath: mini-flow/SKILL.md`、
 * **`validation.ok: true`**——**它产的东西本来就合规**。
 *
 * 所以「frontmatter 要有 name/description」是**替它复述它自己模板里的东西**，删。
 * 代价写清：如果它不走写入器、而是手写一份没有 `description` 的 `SKILL.md`，体检会拒
 * （「frontmatter 缺少 description（模型靠它决定何时加载）」）——那一轮白花。这是有意的取舍：
 * 平台不再教写法，只在结算时如实说哪一条不合格。
 *
 * 那半句"文件与路径的底线"也在分批第 219 批删了，因为平台自己已经处理了：隐藏文件读取时
 * 直接跳过（`readTree`）、`..` 与绝对路径**结构上不可能**出现（路径由目录项拼出来）、
 * 二进制 `SKILL.md` 在安装那一关会明确报 `binary_file`。留着只是"替平台解释它自己的行为"。
 * 唯一还留着的是"只写文本"——二进制支持文件不会被拒，而是以乱码的形式进技能包，那没人管。
 * 另外只给两句**这一轮特有**的话：改版一句、接着说一句（这两句是"这一轮是什么"，索引页
 * 只对改版说过——接着说的轮次不重写索引）。
 *
 * ⚠️ 改版那句**必须留**：改版会 `resume` 上一轮的会话，模型可能**不重读**索引页——而
 *    "只改点到的地方、别删支持文件"那几条正是它这一轮最该守的。
 */
export function buildDraftPrompt(opts: {
  /** 素材目录（相对工作目录，固定 `material`）。 */
  materialDir: string
  /** 产出目录（相对工作目录，固定 `skill`）。 */
  outputDir: string
  /**
   * 这一轮**真的注入到这个工作目录里**的技能 name（分批第 210 批）。
   *
   * 拿它点名"照哪份技能写"——不写死 `distilly`：使用者可以装别的技能并把它挂到
   * 起草者身上（挂什么就注入什么）。空数组说明调用方漏了注入（门禁应当先拦下来）。
   */
  skillNames: readonly string[]
  /**
   * 这一版是"**在上一版上改**"（`skill/` 里已有上一版的产出，意见在 `material/feedback.md`）。
   *
   * ⚠️ 调用方要按**事实**给（`draftHasSkillMd`）：上一轮没交 SKILL.md 时必须是 false。
   */
  revised?: boolean
  /**
   * 这一轮是**接着说**（分批第 211 批）：上一轮它没交 skill，人这一轮的话被追加进素材。
   * 判据是事实（上一轮的 `skill/` 里没有 SKILL.md），不是某个协议文件在不在。
   */
  continuing?: boolean
}): string {
  const { materialDir, outputDir, skillNames, revised = false, continuing = false } = opts
  // 空 = 调用方漏了注入（门禁应当先拦下来）；那时不写括号，只说"你挂着的技能"。
  const listedNames = skillNames.map((s) => `\`${s}\``).join('、')
  /*
   * ★ D279（使用者："撤"）：**没挂技能也能起草**。这时写法权威只有一个——资料包
   *   （`material/skill/`）；挂了技能才把它当作参考（它可能是使用者自己装的那份写法）。
   *
   * ⚠️ 两种情形要说**不同的话**：从前空数组时那句会退化成"照你挂着的技能"，而那时
   *   什么都没挂——一句话把模型指向不存在的东西（D255 的坑：两处权威，其中一处是空的）。
   */
  const styleClause =
    listedNames === ''
      ? '**写法与产物格式照资料里的 `material/skill/`（`format.md` 的形状、`checklist.md` 的入库体检项）**'
      : `**写法与产物格式照你挂着的技能（${listedNames}）**，只把它自己那份 \`./skills/…\` 换成这里的 \`${outputDir}/<技能名>/\``
  return `素材在 \`${materialDir}/\`（先读 \`${materialDir}/00-README.md\`），产出写到 \`${outputDir}/<技能名>/\` 下（目录名 = 技能名，和 \`skills/<名字>/\` 一个形状）——\`SKILL.md\` 是主产出，${styleClause}。

交不出东西就用说的：要问就问、不值得做就直说——别自己编答案，也别硬凑一条 skill。
${
  revised
    ? `- 这一版是在上一版上按 \`${materialDir}/feedback.md\` 改：只改点到的地方，其余原样留着。\n`
    : ''
}${
  continuing
    ? `- 上一轮你没交 skill：人这一轮的回应已追加进素材，按它接着做。\n`
    : ''
}直接开始。`
}

/**
 * 沉淀任务列表（导航页「沉淀」的左栏，2026-10-19 三轮）。
 *
 * 只列**未入库**的起草 run（`crystallized: true` 的跳过——使用者定稿：
 * "已入库的不显示，列表永远干净"）；倒序（最新在前）。每条带来源标签
 * （对话标题 / 任务标题），供列表行显示与切换。
 *
 * 来源解析：起草 run 的 `subject.sourceRunId` 指向源 run（对话轮次 =
 * subject conversation / 任务执行 run = subject issue），再取其标题。
 * 源 run 已不存在（被清理）时标签为空串——行仍显示，靠 run id 兜底。
 */
export interface CrystallizeDraftRow {
  /**
   * ★ 分批第 17 批：这一行是**一个沉淀任务**（同一来源 + 同一目标的一条链），不是"一版草稿"。
   *
   * 查出来的是使用者的判断：「给意见后点重新起草，新增加了一个沉淀任务，而不是在原沉淀任务中执行」
   * ——原来这里一条 run 一行，他自己机器上有一条 7 版的链 ⇒ 列表里 7 个条目、看起来像 7 个任务。
   */
  /** 点进去落在哪一版：**最新那一版**的 run id（界面深链、`CrystallizeView` 都用它）。 */
  runId: string
  /** 这个任务的第一版那条 run（任务在磁盘上的目录就是以它命名的）；排查/日志里用它当"任务 id"。 */
  taskRunId: string
  /** 最新那一版是第几版（1 起）。 */
  version: number
  /**
   * 这个任务的全部版本 run id（按先后）。
   *
   * 为什么需要：界面靠它判"当前看的那一版属于哪一行"。深链可以停在**历史版本**上，
   * 只按 `runId`（最新那一版）匹配的话，停在旧版时左栏那一行不高亮、副题也读不到来源标签
   * ——"我看的这一版是哪一行"答不出来。
   */
  versionRunIds: string[]
  /** 最新那一版的 run 状态（起草中 / 已完成 / 失败）。 */
  status: Run['status']
  /** 最新那一版排队的时间（列表按它排、也用它显示"多久之前"）。 */
  queuedAt: number
  /** 沉淀目标（新建 / 更新哪条）——列表行可显示"更新 <skill>"。 */
  target: CrystallizeTargetRef | null
  /** 来源：conversation = 对话；issue = 任务。null = 源 run 丢了。 */
  source: { kind: 'conversation' | 'issue'; label: string } | null
  /**
   * ★ 分批第 133 批：「从空白/材料起」的草稿——**没有来源 run**（`subject.sourceRunId` 缺席）。
   *
   * 为什么单独给一个字段，而不是让界面从 `source === null` 推：`source === null` 还可能是
   * "源 run 被删了"（那时该显示「来源未知」）。两件事在界面上是不同的说法，混在一起会让
   * 使用者以为自己的沉淀"丢了来源"。
   */
  startFromBlank: boolean
}

export async function listCrystallizeDrafts(
  store: Store,
  workspaceId: string,
): Promise<CrystallizeDraftRow[]> {
  const page = await store.listRuns({ workspaceId: workspaceId as never, limit: 10_000 })
  const all = page.items.filter(
    (r) =>
      r.kind === 'execute' &&
      r.subject.type === 'skill-draft' &&
      // 历史「优化智能体指令」草稿不进列表（理由见 `draftInfo` 里同一处判断）
      r.crystallizeTarget?.kind !== 'agent',
  )

  // ── 分组：**一条链 = 一个任务**，链只认 `revisedFrom`（见 draft-chain.ts）──
  //
  // ⚠️ 原来这里是"同一个来源 + 同一个目标"。真机上撞到过反例：来源 run `Q2SQ16` 下有
  //    两个根（`H5YM0E` 讲 HTML 报告、`9D67DN` 讲追溯原始文献），`sourceRunId` 相同、
  //    `crystallizeTarget` 都是 `{"kind":"new"}` ⇒ 两条不相干的任务被显示成**一行 18 版**。
  //    副作用不止难看：那个"一行"里的邻链把返工额度撑爆，自动返工一次都没触发过。
  const chainGroups = groupByChain(
    all.map((r) => ({
      id: r.id as string,
      revisedFrom: r.revisedFrom ?? null,
      queuedAt: r.queuedAt,
    })),
  )
  const byRunId = new Map(all.map((r) => [r.id as string, r]))

  const out: CrystallizeDraftRow[] = []
  for (const [rootId, chain] of chainGroups) {
    // 链上的 run 记录（`groupByChain` 已按时间升序：第一版在前、最新一版在最后）
    const list = chain
      .map((c) => byRunId.get(c.id))
      .filter((r): r is Run => r !== undefined)
    if (list.length !== chain.length) {
      // 只可能发生在"两次查询之间 run 被删了"。少一条就少一条，不编造占位。
      warnIfIncompleteChain(rootId, chain.length, list.length)
    }
    const latest = list[list.length - 1]
    if (latest === undefined) continue
    // ⚠️ 可见性按**最新那一版**判，不是"逐版过滤"。
    //    原来一版一行时，逐版过滤等于"哪版入库/放弃就少哪行"；现在一行是一个任务，若还逐版过滤，
    //    就会出现"同一任务里旧版还在、最新版已入库"⇒ 行留着但内容已经入库了（点进去是个死现场）。
    //    反过来也修掉一个旧毛病：任务里**旧版**被放弃、最新版还活着时，任务照样该在列表里。
    if (latest.crystallized === true || latest.discarded === true) continue

    let source: CrystallizeDraftRow['source'] = null
    const srcId = latest.subject.sourceRunId
    if (srcId !== undefined) {
      const srcRun = await store.getRun(srcId as RunId)
      if (srcRun) {
        if (srcRun.subject.type === 'conversation') {
          const conv = await store.getConversation(srcRun.subject.id as Conversation['id'])
          source = { kind: 'conversation', label: conv?.title ?? '' }
        } else if (srcRun.subject.type === 'issue') {
          const issue = await store.getIssue(srcRun.subject.id as Issue['id'])
          source = { kind: 'issue', label: issue?.title ?? '' }
        }
      }
    }
    out.push({
      runId: latest.id as string,
      taskRunId: rootId,
      version: list.length,
      versionRunIds: list.map((r) => r.id as string),
      status: latest.status,
      queuedAt: latest.queuedAt,
      startFromBlank: latest.subject.sourceRunId === undefined,
      target: latest.crystallizeTarget ?? null,
      source,
    })
  }
  out.sort((a, b) => b.queuedAt - a.queuedAt)
  return out
}

/**
 * 新建沉淀的**来源选择器**（导航页「沉淀」的「新建沉淀」，2026-10-19 三轮）。
 *
 * 使用者定稿：本页可新建——选来源对话/任务再进入目标步骤。来源要带**源 run id**
 * （`/targets` 与 `/draft` 都吃 runId），所以这里一次算齐，前端不用 N 次拉取、
 * 也不用依赖 `GET /api/runs`（它 limit 100，多了会漏）。
 *
 * 两个来源的口径：
 *   · **对话**：有轮次带 runId 且最后一轮没报错（与聊天页「沉淀成 skill」的
 *     可用判据一致——素材从已落库的轮次打包）。轮数随行（素材统计预览）。
 *   · **任务**：有**终态**执行 run 且**审核过**（§4.3 门槛：有用户反馈 或 审核过；
 *     `hasUserFeedback` 当前恒 false，所以门槛 = 有 completed 审核 run）。
 *     未达门槛的任务**不列出**——列出来也是一条"点了进不去"的死路。
 */
export interface CrystallizeSource {
  kind: 'conversation' | 'task'
  id: string
  label: string
  /** 源 run（对话 = 最后一轮；任务 = 最近一条终态执行 run）。 */
  runId: string
  /** 对话轮数（素材统计预览）；任务无此概念 = null。 */
  turns: number | null
}

export async function listCrystallizeSources(
  store: Store,
  workspaceId: string,
): Promise<CrystallizeSource[]> {
  const ws = workspaceId as never
  const out: CrystallizeSource[] = []

  // ── 对话 ──
  const conversations = await store.listConversations(workspaceId as Conversation['workspaceId'])
  for (const conv of conversations) {
    const turns = await store.listChatTurns(conv.id)
    // 与聊天页同一判据：最后一轮带 runId 且没报错（报错轮没有可沉淀素材）。
    const runId = [...turns].reverse().find((t) => t.runId && !t.error)?.runId
    if (runId) {
      out.push({ kind: 'conversation', id: conv.id, label: conv.title, runId, turns: turns.length })
    }
  }

  // ── 任务（终态 + 审核过）──
  const issues = await store.listIssues({ workspaceId: workspaceId as never, limit: 10_000 })
  const runs = (await store.listRuns({ workspaceId: ws, limit: 10_000 })).items
  for (const issue of issues.items) {
    const execRuns = runs.filter(
      (r) =>
        r.kind === 'execute' &&
        r.subject.type === 'issue' &&
        r.subject.id === issue.id &&
        isTerminalRunStatus(r.status),
    )
    if (execRuns.length === 0) continue
    const latest = execRuns.sort((a, b) => b.queuedAt - a.queuedAt)[0]!
    /*
     * ⚠️ 2026-11（D125）：这里原来是门槛——"这条任务有一条已完成的审核 run"才列进
     *   沉淀来源。审核 run 退场 ⇒ 门槛没有判据，整段删。
     *
     *   ⚠️ 那是不是"什么都能沉淀了"？是——而这是**对的**：这条门槛存在的理由是
     *   "没被审过的产出不值得沉淀"，而那个判断现在由**人**在做（他在看板上挑哪条
     *   任务去沉淀）。平台再替他判一次，只会把"我觉得这条可以"变成一个没人能回答的
     *   问题。
     */
    out.push({ kind: 'task', id: issue.id, label: issue.title, runId: latest.id as string, turns: null })
  }

  return out
}

