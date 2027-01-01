import type { Store } from '@agentdeck/domain'
import { join } from 'node:path'
import type {
  Agent,
  ChatTurn,
  Conversation,
  ConversationId,
  Attachment,
  Run,
  RunId,
  SkillPayload,
  SubmitRunRequest,
} from '@agentdeck/protocol'
import { ulid } from '@agentdeck/protocol'
import type { RunExecutor } from './executor.ts'
import { resolveWorkDir } from './workdir.ts'
import { loadInjectableSkills, skillSourcesOfAgent } from './agent-injectable-skills.ts'
import { effectiveInstructions } from './builtin-drafter.ts'
import { bundledMaterialRoot, materialPackForSlot, seedMaterial } from './material-seed.ts'
// ★ D273：现场清单（库里此刻有哪些人 / 哪些技能）——生成者对话起 run 前覆盖写
import {
  AVAILABLE_FILE,
  summarizeAvailable,
  wantsAvailability,
  writeAvailabilityMaterial,
} from './material-available.ts'
import { loadSlotTable, slotOfAgent } from './platform-slots.ts'
import {
  extractMentionedPaths,
  mergeExistingMentionedPaths,
  type ExternalPathScan,
} from './external-paths.ts'


/**
 * 聊天那一轮的服务端逻辑。
 *
 * 单独成文件而不是塞在 `server.ts` 的路由里，理由只有一个：**这段逻辑要有测试**。
 * `server.ts` 里的东西只能靠起一个真 daemon 来验，而这里真正容易错的部分
 * （标题怎么取、目录怎么算、失败之后那条记录长什么样）全是纯逻辑，值得单独钉住。
 */

// ══════════════════════════════════════════════════════════════════
// 标题
// ══════════════════════════════════════════════════════════════════

/** 标题最长这么多个字（协议里 `Conversation.title` 的上限是 200）。 */
export const TITLE_MAX = 60

/**
 * 从第一句话里取一个标题。
 *
 * 三条规则，各自都在挡一种具体的难看结果：
 *
 *   1. **只取第一个非空行**——使用者常常第一行是"帮我看看"，第二行才是正题；
 *      整段塞进列表会把侧栏撑成一面墙。
 *   2. **压掉行内的连续空白**——第一行里有换行残留或一堆空格时，标题会出现
 *      莫名其妙的空档，看起来像渲染坏了。
 *   3. **超长截断并留一个省略号**——截断不留痕时，"标题"与"我说的话"看起来
 *      是同一个东西，而它们不是（一个是索引，一个是原文）。
 *
 * 纯函数（有测试钉着）：标题是**数据**，它一旦写进去就不该随渲染环境变。
 */
export function titleFromText(text: string): string {
  const line =
    text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? ''
  const flat = line.replace(/\s+/g, ' ').trim()
  if (flat === '') return '对话'
  return flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX)}…` : flat
}

// ══════════════════════════════════════════════════════════════════
// 说一轮
// ══════════════════════════════════════════════════════════════════

export interface ChatTurnOutcome {
  conversation: Conversation
  turn: ChatTurn
  runId: RunId | null
  externalPathScan: ExternalPathScan
  /**
   * 没跑起来时的种类；跑起来了是 `null`。
   *
   * 路由据它决定 HTTP 状态码：`no_capacity` ⇒ 429 + `retry-after`
   * （与 `POST /api/runs` 同一口径），`error` ⇒ 500。
   */
  failure: 'no_capacity' | 'error' | null
  retryAfterMs?: number
}

/**
 * 这一轮要注入的 skill：**共享（执行者挂的 ∪ 对话带的）∪ 独有（执行者目录里的）**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是并集，不是"对话带的说了算"
 * ══════════════════════════════════════════════════════════════════
 *
 * 执行者身上那些 skill 是**它的一部分**（"这个执行者是干什么的"），不是这次
 * 对话给它加的选项。让对话那份盖掉它，等于使用者只是挑了一条 skill，就把这个
 * 执行者原来的能力悄悄削掉了——而界面上没有任何地方会显示"少了两条"。
 *
 * 反过来，对话带的那条（`Conversation.skillIds`）是"所有已安装的 skill 都要
 * 能选"逼出来的：挂在某人身上的 skill 走"选它 = 选那个人"，没人挂的只能由对话
 * 自己带着。两者语义不同，所以相加。
 *
 * ⚠️ 按 id 去重：同一条 skill 既挂在执行者身上、又被对话带上时只注入一次
 *    （注入两次的后果是那份 SKILL.md 在上下文里出现两遍）。
 * ⚠️ 查不到的 id（skill 后来被卸了、记录里留着旧 id）**跳过**，不是报错：
 *    那条对话该照常能说话，而不是因为一条早已不在的 skill 卡死。
 */
/**
 * 这个对话这一轮注入的技能 = 共享（`agent.skillIds` ∪ 对话自己选的
 * `conversation.skillIds`，按 id 去重）∪ 独有（`agents/<id>/skills/` 文件）。
 *
 * ★ 2026-11（D111）不再自己拼一遍库技能——共享 ∪ 独有的拼接只在
 *   `agent-injectable-skills.ts` 一处（聊天、任务、审核、返工都走那里），
 *   这里只负责把"对话自己选的那几个库技能 id"并进来。
 */
async function loadTurnSkills(
  store: Store,
  agent: Agent,
  conversationSkillIds: readonly string[],
): Promise<SkillPayload[]> {
  // ★ D228：来源 = "这个账号智能体" + 对话自己选的库技能 id
  return loadInjectableSkills(store, skillSourcesOfAgent(agent, conversationSkillIds))
}


/**
 * 往回找**最近一条带 sessionId 的 run**（D491）。
 *
 * 为什么需要它：`resumeFromRunId` 只认"上一条 run 的 sessionId"，而上一条可能
 * 压根没留下 id（被取消、或在 CLI 报出会话之前就结束）。停在它身上等于**丢掉整段
 * 上文**——症状正是使用者说的"暂停之后就忘了之前的沟通"。
 *
 * 从 `startRunId` 那一轮往回找（最多 20 轮，够覆盖一连串被取消的尝试）；一条都
 * 没有就返回 `startRunId` 对应的那条（让上游照旧给出"没有留下 sessionId"那句解释
 * ——**不要**把"没找到"伪装成"从零开始本来就是对的"）。
 */
async function lastResumableRun(
  store: Store,
  conversationId: ConversationId,
  startRunId: string | null,
): Promise<Run | null> {
  if (startRunId === null) return null
  const turns = await store.listChatTurns(conversationId)
  const ordered = [...turns].reverse() // 新的在前
  const startIndex = ordered.findIndex((turn) => turn.runId === startRunId)
  const from = startIndex === -1 ? 0 : startIndex
  const first = startIndex === -1 ? null : await store.getRun(startRunId as RunId)
  for (const turn of ordered.slice(from, from + 20)) {
    if (turn.runId === null || turn.runId === '') continue
    const run = await store.getRun(turn.runId as RunId)
    if (run !== null && (run.sessionId ?? '') !== '') return run
  }
  return first
}

/**
 * 追加一轮对话，并把它换成一条 run。
 *
 * ══════════════════════════════════════════════════════════════════
 * 顺序是刻意的：**先记下"我说了这句话"，再去建 run**
 * ══════════════════════════════════════════════════════════════════
 *
 * 反过来（先建 run 再记轮次）有两个坏结果，都发生在中间那一步失败时：
 *
 *   - run 建起来了但轮次没记下 ⇒ 一条**没人认领的 run**：它会在成本与审计里
 *     出现，却不在任何对话里，而且它的 `resumeFromRunId` 链条从此断掉；
 *   - 界面刷新之后使用者那句话**消失了**——这是最不能接受的一种：他明明说了。
 *
 * 按这个顺序，失败时留下的是"一条没有 run 的轮次"，而它**看得见**
 * （界面上会明说这一轮没跑起来、原因是什么），也**不挡后续**（下一轮会往回
 * 找到最近一条带 run 的轮次去接上文）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这个对话在哪个目录里跑
 * ══════════════════════════════════════════════════════════════════
 *
 * 由这里**算定**再显式传给执行器，而不是留给执行器的优先级链去决定：
 * 那段文字里要写出工作目录（模型据此知道"它能不能动你的东西"），而
 * "写出来的目录"与"真的用的目录"必须是同一个。两处各算一次，迟早会分叉。
 *
 * ★ D496：新对话的 `workDir` **恒非 null**（建对话那一刻分配好 `chat-<时间戳>` 并落库，
 * 这里 `requested` 直接就用它）。只有**老记录**（加字段之前落的盘）还是 null ——
 * 那种走 `resolveWorkDir` 的自动分配，得到 `<workRoot>/chat-<对话 id>`，与其磁盘上的
 * 老目录名字一致，不迁移。
 * ⚠️ 注意这里**不**传 `agentDefault`：聊天的目录是对话的属性，不是 agent 的。
 *    想让某个对话落在某个仓库里，就改这个对话的目录（界面上的那个输入框）。
 */
export async function submitChatTurn(
  store: Store,
  executor: RunExecutor,
  conversation: Conversation,
  agent: Agent,
  text: string,
  now: number,
  workRoot: string,
  /**
   * 可选的一揽子：
   *   · `attachments`——这一轮新加的附件（D337）。**落盘已经在 attach 时刻做完**，
   *     这里只把它们带进投递层（由模版第 ④ 块渲染清单）；
   *   · `log`——日志出口：资料/现场清单/引用素材**写失败**要说出来（"没写"与
   *     "写了但空"在界面上长得一样，而这个仓库最防的就是静默失败）。不传 = 不记。
   */
  opts?: {
    /**
     * ★ D337：这一轮**新加的附件**（引用对话 / 文件 / 目录）。**已经落好盘**——
     * 落盘发生在 attach 那一刻（`POST …/attachments`），这里只把路径带到投递层。
     */
    attachments?: readonly Attachment[]
    /** 现场清单需要读取已有编排与触发器；daemon 路由会传入。 */
    dataDir?: string
    log?: { info?: (message: string) => void; warn?: (message: string) => void }
    externalPathExists?: (path: string) => Promise<boolean>
    experiment?: {
      id: string
      status: string
      flowVersion: number | null
    }
  },
): Promise<ChatTurnOutcome> {
  const log = opts?.log
  /*
   * ★ 上文的延续：拿**最近一条带 run 的**轮次去 resume。最后那一轮可能因为
   *   没抢到并发位而没有 run（见上面的顺序），此时要往回找一条——否则一次
   *   失败会把整个对话的上文切断。
   *
   * ★★ D491（使用者报的："暂停之后忘了之前的沟通"）：只回溯到"有 run"还不够，
   *   要回溯到"**这条 run 有 sessionId**"。被取消的那一轮（以及任何在 CLI 报出
   *   会话 id 之前就结束的 run）记不下 id，若停在它身上，下一轮就是"全新开始"
   *   ——一次暂停把整段上文永久切断，而日志只会说"上一次 run 没有留下 sessionId"。
   *   执行器那边已经补上"取消也落 sessionId"（从根上堵住），这里再兜一层：
   *   往回找**最近一条真的接过上文的** run。
   */
  const previous = await store.lastChatTurnWithRun(conversation.id)
  const previousRun = await lastResumableRun(store, conversation.id, previous?.runId ?? null)

  const dir = resolveWorkDir({
    requested: conversation.workDir,
    subject: { type: 'conversation', id: conversation.id },
    fallbackId: conversation.id,
    workRoot,
  }).path

  const existingExternalPaths = conversation.externalPaths ?? []
  const mergedExternalPaths = await mergeExistingMentionedPaths(
    existingExternalPaths,
    extractMentionedPaths(text, { workDir: dir }),
    {
      workDir: dir,
      ...(opts?.externalPathExists === undefined
        ? {}
        : { pathExists: opts.externalPathExists }),
    },
  )
  const { paths: externalPaths, scan: externalPathScan } = mergedExternalPaths
  const externalPathsChanged = externalPaths.length !== existingExternalPaths.length
  if (externalPathsChanged) {
    await store.updateConversation(conversation.id, { externalPaths, updatedAt: now })
  }
  const conversationForRun: Conversation = { ...conversation, externalPaths }

  /*
   * ★ D255：**生成者对话每次起 run 之前，把「写法资料」覆盖写进工作目录**。
   *
   * 为什么在提交 run 之前、而不是启动时塞一次：资料要跟着**当前版本**走——API 改了，
   * 下一轮 agent 就该读到新版（不需要重启 daemon、不需要升"内置身份版本"，D143 的坑）。
   * 为什么失败不抛：资料是辅助，缺了最多写得差一点；对话必须照常能说。
   */
  // `Agent` 记录上没有 `slot`（它是**槽位表**算出来的，D154）⇒ 这里查一次表
  const slotTable = await loadSlotTable(store, conversation.workspaceId).catch(() => null)
  const slot = slotTable === null ? null : slotOfAgent(slotTable, agent.id as string)
  // ★ D259：一个生成者可能读**几包**（编排生成者也自己写内建智能体与技能）
  const packs = materialPackForSlot(slot)
  const wantsAvailable = wantsAvailability(slot)
  if (slot === 'platform-manager') {
    if (opts?.dataDir !== undefined) {
      const materialDir = join(
        opts.dataDir,
        'runtime',
        'platform-manager',
        conversation.workspaceId,
      )
      await writeAvailabilityMaterial({
        materialDir,
        store,
        workspaceId: conversation.workspaceId,
        dataDir: opts.dataDir,
        now,
      })
        .then((summary) => log?.info?.(summarizeAvailable(summary)))
        .catch((err: unknown) => {
          log?.warn?.(
            `现场清单没写出来（这次它只能靠问用户）：${err instanceof Error ? err.message : String(err)}`,
          )
        })
    }
  } else if (packs.length > 0) {
    await seedMaterial({ workDir: dir, packs, now, availability: wantsAvailable }).catch(() => false)
  }
  /*
   * ★ D273（使用者："还是在 material 的某个地方告诉它有哪些 Agent 和 Skill 吧…"）：
   * **现场清单**——库里此刻有哪些能被编排引用的人、有哪些技能，覆盖写进 `material/available.md`。
   * 失败只告警：清单是辅助，缺了最多让它多问一句，对话必须照常能说。
   */
  if (wantsAvailable && slot !== 'platform-manager') {
    await writeAvailabilityMaterial({
      workDir: dir,
      store,
      workspaceId: conversation.workspaceId,
      ...(opts?.dataDir === undefined ? {} : { dataDir: opts.dataDir }),
      now,
    })
      .then((summary) => log?.info?.(summarizeAvailable(summary)))
      .catch((err: unknown) => {
        log?.warn?.(
          `现场清单没写出来（这次它只能靠问用户）：${err instanceof Error ? err.message : String(err)}`,
        )
      })
  }

  const baseInstructions =
    slot === 'platform-manager'
      ? [
          effectiveInstructions(agent),
          '',
          '## 本轮直接引用的资料路径',
          '',
          `- 随包资料根目录：\`${bundledMaterialRoot()}\``,
          ...(opts?.dataDir === undefined
            ? []
            : [
                `- 现场清单：\`${join(
                  opts.dataDir,
                  'runtime',
                  'platform-manager',
                  conversation.workspaceId,
                  AVAILABLE_FILE,
                )}\``,
              ]),
          '- 以上是直接引用；不要复制到工作目录。',
          ...(conversation.ephemeral === true
            ? [
                '',
                '## 本次是原地编辑',
                '',
                '- 使用者从对象的「AI 编辑」入口打开了一个已有存储目录。直接读取并修改当前工作目录里的目标文件，不要另建 draft，也不要复制到别处。',
                '- 只改使用者要求的内容，保留无关文件和字段；完成后说明改了哪些文件。',
              ]
            : []),
        ].join('\n')
      : effectiveInstructions(agent)
  const experimentInstructions =
    opts?.experiment === undefined
      ? ''
      : [
          '## 当前实验',
          '',
          `当前对话绑定实验 \`${opts.experiment.id}\`。`,
          `状态：${opts.experiment.status}`,
          `当前流程：${opts.experiment.flowVersion === null ? '尚未保存' : `v${String(opts.experiment.flowVersion)}`}`,
          `实验工作目录：\`${dir}\``,
          `目标与验收要求：\`${join(dir, 'experiment', 'brief.md')}\``,
          `项目约定：\`${join(dir, 'experiment', 'rules.md')}\``,
          '',
          `开始编写或修改实验程序前，完整阅读平台资料 \`${join(bundledMaterialRoot(), 'experiment', 'README.md')}\`、\`${join(bundledMaterialRoot(), 'experiment', 'lifecycle.md')}\` 和 \`${join(bundledMaterialRoot(), 'experiment', 'runtime-api.md')}\`，以及本次实验资料。`,
          '',
          '实验程序负责流程、调用具体智能体、验证和判断何时结束；当前对话中的智能体负责讨论并编写实验程序与实验资料。',
          '保存流程、运行、继续和停止实验由使用者确认；不要直接调用平台实验管理接口。',
        ].join('\n')
  const runtimeInstructions = [baseInstructions, experimentInstructions]
    .filter((part) => part !== '')
    .join('\n\n')

  const seq = maxSeq(await store.listChatTurns(conversation.id)) + 1
  /*
   * ★ D337：**附件在这里不再落盘**。
   *
   * 使用者 2026-11：「不要懒加载，立刻上传，而不是等 CLI 执行的时候」——落盘发生在
   * 人选它的那一刻（`POST /api/conversations/:id/attachments`），路由已经校验过每一条
   * 路径都真的在 `attachments/` 下且存在。所以这一轮只做两件事：
   *   ① 把它们记进这一轮（`attachments`，**只有这一轮新加的**）；
   *   ② 交给投递层，由模版的**第 ④ 块**渲染清单。
   *
   * ⚠️ 这也是 D49「聊天投递的就是使用者那句话」的复归：`prompt` 一个字都不再被这里改。
   */
  const attachments = opts?.attachments ?? []
  if (attachments.length > 0) {
    log?.info?.(`这一轮带 ${String(attachments.length)} 个附件：${attachments.map((a) => a.label).join('、')}`)
  }
  const turn: ChatTurn = {
    id: ulid() as ChatTurn['id'],
    workspaceId: conversation.workspaceId,
    conversationId: conversation.id,
    seq,
    origin: { kind: 'human' },
    userText: text,
    runId: null,
    createdAt: now,
    error: null,
    ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
  }
  await store.insertChatTurn(turn)

  const runId = ulid() as RunId
  const request: SubmitRunRequest = {
    runId,
    kind: 'execute',
    // ★ 2026-11（D111）：指令的组装（内置 = 身份 + 平台守则）在**这里**做一次，
    //   快照进 agentRef 的就是模型真正会读到的最终指令。
    agentRef: {
      id: agent.id,
      name: agent.name,
      instructions: runtimeInstructions,
    },
    skills: await loadTurnSkills(store, agent, conversation.skillIds ?? []),
    // ★ 这一轮属于一个**对话**，不属于任务。报告摄取只认 issue/report/run，
    //   所以这条 run 结构上到不了判决——聊天不进闭环不是靠约定，是靠这条路不存在。
    subject: { type: 'conversation', id: conversation.id },
    // ★★ 原样投递使用者那句话——**不套第一句话模版**（执行与审核那两份都不套）。
    //
    //   任务是"被交代一件事"，所以要模版：身份、材料、技能清单、护栏、判决契约，
    //   那是一份工作说明书。聊天不是，聊天就是说话。
    //   拿掉它的直接理由有两条，都来自实测：
    //     · 模版收尾那句「完成后给出一份报告」在投递里排在正文**后面**，所以它
    //       才是模型真正照做的那句——聊天第一轮的回答开头是「**我做了什么**」；
    //       而"报告"在聊天里没有收件人，也没有那条路（subject 是 conversation）。
    //     · run/subject 元信息、「请用简体中文回答」这类话每轮都投一遍、每轮都
    //       付钱，而对一个聊天窗口来说全是噪音。
    //
    //   ⚠️ 代价要说清：`Agent.instructions` 也不再有投递通道（任务那条路上它由
    //      模版的 `{{instructions}}` 送出去）。这是**有意的**——那段文字是按任务
    //      场景写的（"先理解任务，再动手""报告要写清楚结论"），套进聊天正好把
    //      要去掉的那套语气带回来。选智能体在聊天里仍然决定 runtime 与技能。
    //
    /*
     * ★★ D337：**这一段永远只是使用者那句话**，逐字，一个字符都不加。
     *
     * 在此之前，引用了素材的那一轮会在前面拼一行指针（`pointer + "\n\n" + text`）。
     * 使用者 2026-11 明确否掉：「不要偷偷修改 prompt，一定要呈现在模版中」——附件清单
     * 现在由模版的**第 ④ 块**（`{{attachments}}`）渲染：位置、措辞都在模版里，设置页
     * 看得见、改得动。所以"逐字"这条卖点重新成立，不再有"有引用时以它结尾"那种退让。
     */
    prompt: text.trim(),
    // 附件交给投递层（不进 prompt）：④ 块按这里的清单渲染成"料在哪"
    ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
    workDir: dir,
    limits: { maxTurns: null, timeoutMs: null },
    /*
     * ⚠️ 2026-11（D125）：这里原来是 `reviewerAgentId: null`（"这一次明确不自动
     *   审"，协议三态里的那一个）。**审核 run 退场**之后没有任何自动审核会被派生，
     *   所以这条声明不再需要——它现在恒成立，是结构性的。
     */
    ...(previousRun ? { resumeFromRunId: previousRun.id } : {}),
  }

  let failure: ChatTurnOutcome['failure'] = null
  let errorText: string | null = null
  let retryAfterMs: number | undefined

  try {
    const outcome = await executor.submit(request, 'chat')
    if (outcome.kind === 'rejected') {
      failure = 'no_capacity'
      retryAfterMs = outcome.retryAfterMs
      errorText =
        '没有空闲的执行位（同时能跑的 run 有上限），这一轮没有跑起来。稍后再发一次。'
    }
  } catch (err) {
    failure = 'error'
    errorText = err instanceof Error ? err.message : String(err)
  }

  // ⚠️ `insertChatTurn` 是 upsert（日志按 id 覆盖），所以这里是**改**刚写的那条，
  //   不会多出一条记录。这样写而不是"先算好再写一次"，是因为那条记录必须在
  //   建 run **之前**就落盘（见上面那段顺序说明）。
  const finalTurn: ChatTurn =
    failure === null ? { ...turn, runId } : { ...turn, error: errorText ?? '这一轮没有跑起来' }
  await store.insertChatTurn(finalTurn)
  /**
   * ★★ D220（使用者："建立对话的时候只是新建一个 Item，不需要发送第一句话"）：
   *   **空标题 = 还没命名**。这样的对话由它的**第一句话**来命名——只在这一刻命名，
   *   之后永远不再动它（`title !== ''` 就跳过）。
   *
   * 为什么这条规则不会重犯当年那个错（"我改了名却被第一次发言覆盖掉"）：
   *   改名走 `PATCH /api/conversations/:id`，它写进去的是**非空**标题 ⇒ 到这一步
   *   `conversation.title !== ''`，不会再被覆盖。只有"从没命名过"的空标题才会被补。
   */
  const titlePatch =
    (conversation.title ?? '') === '' ? { title: titleFromText(text) } : {}
  const updatedConversation =
    (await store.updateConversation(conversation.id, {
      lastTurnAt: now,
      updatedAt: now,
      turnCount: seq,
      ...titlePatch,
    })) ?? conversationForRun

  return {
    conversation: { ...updatedConversation, externalPaths },
    turn: finalTurn,
    runId: failure === null ? runId : null,
    externalPathScan,
    failure,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  }
}

/**
 * 下一个序号。
 *
 * ⚠️ 用**最大值 + 1** 而不是 `length + 1`：轮次是允许有洞的（一条轮次的 run
 *    可能被手工清理掉），而 `length + 1` 在有洞时会撞上已经用过的 seq——
 *    撞了的后果是回看时两轮**排在一起**，看起来像同一次发言。
 *
 * ⚠️ 它不是并发安全的（两个人同时发同一条对话会拿到同一个 seq）。这里不修：
 *    界面上输入框在跑的时候是禁用的、服务器上同一目录的 run 本来就会串行排队，
 *    真的并发到了也只是序号重复、不是数据丢失。要修的话该修在存储层
 *    （一个原子的 "max+1"），而不是在这里加锁假装解决了。
 */
function maxSeq(turns: readonly ChatTurn[]): number {
  let max = 0
  for (const t of turns) if (t.seq > max) max = t.seq
  return max
}
