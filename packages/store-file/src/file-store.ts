import { readFile, readdir, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ACTIVE_RUN_STATUSES,
  type ConversationRunSummary,
  type ExclusiveSkillOwner,
  assertRunTransition,
  type IssueQuery,
  type IssueResultAction,
  latestCompletedExecuteRunForIssue,
  nextIssueResultCursor,
  type Page,
  type PageQuery,
  type RunPatch,
  type RunQuery,
  type Store,
} from '@agentdeck/domain'
import type {
  Agent,
  AgentId,
  Artifact,
  AuditRecord,
  BlobRef,
  ChatTurn,
  Comment,
  Conversation,
  ConversationId,
  Device,
  InboxItem,
  Issue,
  IssueId,
  MemoryEntry,
  Run,
  RunId,
  RunMessage,
  RunOutcome,
  RunStatus,
  Skill,
  SkillId,
  SubjectRef,
  TerminalRunStatus,
  TeamId,
  TeamState,
  Workspace,
  WorkspaceId,
} from '@agentdeck/protocol'
import { cleanAgent, isTerminalRunStatus, normalizeChatTurn, ulid } from '@agentdeck/protocol'
import { BlobStore } from './blobs.ts'
import {
  atomicWrite,
  ensureDir,
  pathExists,
  removeEmptyDirs,
  exists,
  readJsonOrNull,
  removeQuietly,
  sha256Hex,
} from './fs-utils.ts'
import { JsonlLog } from './log.ts'
import { LockHeldError, acquireLock } from './lock.ts'
import { MessageLog } from './messages.ts'
import { MIGRATIONS, MigrationLedger } from './migrations.ts'
import { Mutex, pruneUndefined } from './mutex.ts'
import { readSkillContent, removeSkillFiles, writeSkillFiles } from './skill-files.ts'
import {
  agentDirPath,
  agentExclusiveSubagentsDir,
  agentsRoot,
  getExclusiveSkillBodyIn,
  getExclusiveSubagentIn,
  listAgentDirs,
  listExclusiveSkillBodiesIn,
  listExclusiveSkillNamesIn,
  listExclusiveSubagentNamesIn,
  migrateAgentDirsToNames,
  migrateExclusiveSkillsDirCase,
  readAgentDirIn,
  removeAgentDirIn,
  removeExclusiveSkillBodyIn,
  removeExclusiveSubagentIn,
  writeAgentDir,
  writeExclusiveSkillBodyIn,
  writeExclusiveSubagentIn,
  writeLegacyAgentDir,
} from './agent-dirs.ts'
import { agentDirNameMatches, slugForAgentName, uniqueAgentDirName } from './agent-slug.ts'

/**
 * 文件存储适配器 —— `Store` 端口的 v1 实现。
 *
 * 目录布局：
 *
 *   <dataDir>/
 *   ├── meta.json                     { formatVersion, instanceId }
 *   ├── lock                          单进程锁
 *   ├── device.json                   本机设备标识
 *   ├── workspaces.jsonl              workspace 记录（全局，量小）
 *   ├── agents/<名字>/                 ★ 智能体目录（D111，目录名是名字的 slug，D231）——
 *   │   ├── agent.json               结构化资讯（不含指令正文）
 *   │   ├── instructions.md          指令**组装前**正文（内置 = 身份块；自建 = 全文）
 *   │   └── skills/<slug>/SKILL.md    这个智能体**独有**的技能（文件资产，不进技能库）
 *   └── workspaces/<wsId>/
 *       ├── log/<collection>.jsonl    append-only，权威记录
 *       ├── log/<collection>.jsonl.snapshot   压缩后的物化快照
 *       ├── blobs/<前两位>/<sha256>    内容寻址
 *       └── runs/<runId>/messages.jsonl        执行消息流
 *
 * 智能体**不在** `workspaces/<wsId>/log/agent.jsonl` 里（D111）：一个智能体 =
 * 一个目录，与 `skills/`、`skills-mine/` 并列；老 JSONL 只用于**一次性迁移**，
 * 迁完停用但**保留文件**（等使用者确认后再删）。详见 `docs/design/agent-directory.md`。
 *
 * 另外**技能内容**不在这棵树下（2026-10）：`SKILL.md` 正文与支持文件落在
 * `<skillsRoot>/<slug>/`（`skill-files.ts`），`log/skill.jsonl` 里只留索引与
 * 元数据。`skillsRoot` 由调用方给（CLI 默认 `~/.agentdeck/skills`，想放进
 * 数据目录之内也行），不传时兜底到 `<dataDir>/skills`——**绝不碰家目录**。
 *
 * 关于设计文档的一处偏离：文档里还列了 `runs/<runId>/run.json`。
 * 实现时去掉了它——run 记录已经以追加记录的形式存在于 `log/run.jsonl`，
 * 再存一份就变成**双份真相**，迟早会不一致。`runs/<runId>/` 只放消息流。
 */

export const STORE_FORMAT_VERSION = 1

const COLLECTIONS = [
  'agent',
  // 智能体记忆（分批第 240 批）。与 agent 并排：一条记忆属于某个 agent。
  // ⚠️ 新增集合名只影响**新写**的那份日志，老数据目录里没有 `log/memory.jsonl`
  // 会被当成"这个 workspace 还没有记忆"，所以不需要迁移。
  'memory',
  // 智能体组（D70 增量添加）。与 agent 并排：组是 agent 的**编队**。
  // ⚠️ 新增集合名只影响**新写**的那份日志，老数据目录里没有
  // `log/group.jsonl` 会被当成"这个 workspace 还没有组"，所以不需要迁移。
  /*
   * ⚠️ 2026-11（S3）：这里原来是 `'group'` 集合（智能体组）。组退场 ⇒ 白名单里去掉它，
   *   **磁盘上那一节原样留着**（不会被读、也不会被误删其它东西）。
   */
  'skill',
  // 工具包（D40）。与 skill 并排：两者都是"装进工作区、可挂到 agent 上、
  // 可卸载"的东西，放一起便于对照。⚠️ 新增集合名只影响**新写**的那份日志，
  // 老数据目录里没有 `log/tool.jsonl` 会被当成"这个 workspace 还没有工具包"，
  // 所以不需要迁移。
  'tool',
  'issue',
  'comment',
  // 聊天（闭环的旁路）。两个一起加：`conversation` 是对话本体，`chat-turn` 是
  // 回合——**智能体的回复不在这里**，它就是那条 run 的 messages（存两份必然分叉，
  // 见 `Conversation` 上面那段）。
  'conversation',
  'chat-turn',
  // 动态多 Agent 团队的持久化聚合。整个团队一次 revision 推进，避免成员、
  // 队列与运行关联分散在半提交状态里。
  'team',
  'run',
  /*
   * ⚠️ 2026-11（D125）：这里原来有 `'report'` 集合（第三方报告）。报告摄取退场 ⇒
   *   白名单里去掉它，**磁盘上那一节原样留着**（不会被读、也不会被误删其它东西）。
   */
  /*
   * ⚠️ 2026-11（D125）：这里原来有 `'verdict'` 集合（判决记录）。判决退场 ⇒
   *   白名单里去掉它，**磁盘上那一节原样留着**（不会被读、也不会被误删其它东西）。
   */
  /*
   * ⚠️ 2026-11（D123）：这里原来有一个 `'action'` 集合（判决触发的动作记录）。
   *   动作能力退场、记录与端口一起删——旧数据文件里那一节仍然躺在磁盘上，
   *   **不会**被读（`loadWorkspace` 按这个白名单取集合），也不会被误删其它东西。
   */
  'artifact',
  'audit',
  'inbox',
] as const

type CollectionName = (typeof COLLECTIONS)[number]

interface Meta {
  formatVersion: number
  instanceId: string
}

export interface FileStoreOptions {
  dataDir: string
  /** 关掉 fsync 换取速度——**只应在测试里用**。 */
  fsync?: boolean
  /**
   * 启动一次性迁移的日志出口（D112：记忆目录化丢弃的孤儿数要能看见）。
   * 不传 = 静默（测试与"忘传"的场景都不该炸）。
   */
  onInfo?: (message: string) => void
  /**
   * 技能内容的落点（`<skillsRoot>/<slug>/SKILL.md` + 支持文件）。
   *
   * 缺省 `<dataDir>/skills`——与 `fallbackWorkRoot` 同一思路：调用方不传时
   * **自洽、绝不碰家目录**。CLI 那一层会显式传 `~/.agentdeck/skills`（面向
   * 使用者的产品决定）；核心层的兜底待在自己的数据目录里，是为了让"忘了传"
   * 的测试不会在使用者家目录里造目录。
   */
  skillsRoot?: string
  /**
   * **独有技能的目录解析**（D228）——`owner → 目录`。
   *
   * 缺省只认 `kind: 'agent'`（`agents/<目录名>/skills/`，形状归 `agent-dirs.ts`）。
   * 另一种来源（编排内建智能体）的目录形状归 daemon 的 `workflows-dirs.ts`，
   * 所以由 daemon 在装配时把整张解析函数注入进来（与 `skillsRoot` 同一个套路）：
   * **谁拥有路径，谁提供解析**——而不是让两个包各拼一遍、迟早分叉。
   *
   * 缺省实现遇到 `kind: 'workflow-agent'` 会**明确报错**：没注入解析却去读，
   * 说明装配漏了一处，静默返回空数组会让"编排自带技能坏了"变成"它本来就没有技能"。
   *
   * ★ D235：返回值可以是 `Promise`，`null` 表示"这个人不存在"（读 ⇒ 空列表、
   *   写 ⇒ 调用方抛错，与账号智能体同一口径）。编排内建智能体的目录名是**名字的
   *   slug**，要读一眼 `agent.json` 才知道，所以这里不能再是同步的纯字符串拼接。
   */
  exclusiveSkillsDir?: (owner: ExclusiveSkillOwner) => string | null | Promise<string | null>
  /**
   * **使用者提炼**技能（D80）的落点（`source: 'mine'` 的技能正文）。
   *
   * 与 `skillsRoot` **物理分离**：提炼的与安装的不混一个根（设计定稿——
   * "不应该把安装的 skill 和我自己提炼的 skill 混在一起"）。缺省
   * `<dataDir>/skills-mine`。CLI 那一层会显式传 `~/.agentdeck/skills-mine`。
   *
   * ★ 这个根同时是 **git 仓库**（平台自动 commit，可回退）——git 化由
   *   daemon 的 `skill-mine.ts` 负责，store 只负责落盘与读回，不碰 git。
   */
  skillsMineRoot?: string
}

/** 排序 + 游标分页。游标就是上一页最后一条的 id（ULID，可排序）。 */
/**
 * 排序 + 游标分页。游标就是上一页最后一条的 id（ULID，可排序）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里曾经有一个"会静默重放第一页"的 bug
 * ══════════════════════════════════════════════════════════════════
 *
 * 旧实现是 `findIndex(i => i.id === cursor) + 1`。当游标**在数据里找不到**时
 * `findIndex` 返回 `-1`，于是 `start = 0`——**从头再来一遍**。
 *
 * 这个失败很隐蔽：调用方拿到的是合法的一页数据，`nextCursor` 也照常给出，
 * 一切看起来正常。但翻页的客户端会永远在"第一页 → 第二页 → 第一页"之间
 * 打转，而**没有任何错误被报出来**。
 *
 * 游标找不到并不罕见：上一页最后一条恰好在两次翻页之间被删掉就会发生。
 *
 * 修法是**不比"身份"而比"位置"**：游标本来就是 ULID，排序键也正是 id，
 * 所以"id 大于游标的那些"就是"游标之后的那些"——游标那条还在不在都不影响。
 * 三种情况的处置因此都变正确了：
 *   - 游标还在   → 与原语义完全一致；
 *   - 游标被删   → 正确地从它原本的位置之后继续（而不是重放）；
 *   - 游标是垃圾 → 大于全部则返回空并终止，小于全部则返回全部，
 *                  两种情况都**不会**悄悄回头重来。
 */
function paginate<T extends { id: string }>(items: readonly T[], q: PageQuery): Page<T> {
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  let start = 0
  if (q.cursor) {
    const cursor = q.cursor
    const idx = sorted.findIndex((i) => i.id > cursor)
    start = idx === -1 ? sorted.length : idx
  }

  const limit = q.limit ?? 50
  const slice = sorted.slice(start, start + limit)
  const last = slice[slice.length - 1]
  return {
    items: slice,
    nextCursor: start + limit < sorted.length && last ? last.id : null,
  }
}

function isActiveRun(run: Run): boolean {
  return (ACTIVE_RUN_STATUSES as readonly RunStatus[]).includes(run.status)
}

/**
 * 落盘用的**索引记录**：去掉正文与支持文件，只留元数据（id / slug / 来源 /
 * 版本 / 时间）。
 *
 * 类型上仍按 `Skill` 流转（端口形状不变），正文与支持文件由 `FileStore.#hydrate`
 * 从磁盘补回来。写出去的对象少这两个键是安全的：读取路径上本来就没有 zod
 * 校验（整条记录以 JSON 存，见 `Skill.files` 那段注释）。
 */
/** 日志占用的现状（`GET /api/maintenance/storage` 的返回体）。 */
export interface LogStorageReport {
  /**
   * 每个集合两份文件的字节数（`logBytes` = 增量日志，`snapshotBytes` = 已物化的快照）。
   *
   * ★ D281：多了 `kind`——集合现在分两棵树：`data`（`db/`，**删了丢数据**）与
   *   `log`（`logs/`，只有审计，**删了不影响功能**）。界面据此把"数据/日志"分开报。
   */
  collections: Array<{
    workspaceId: string
    name: string
    /** 这个集合在哪棵树上。 */
    kind: 'data' | 'log'
    logBytes: number
    snapshotBytes: number
  }>
  logBytes: number
  snapshotBytes: number
  /** 两者之和——界面上那颗「压缩」按钮说的就是它。 */
  totalBytes: number
  /**
   * ★ D281：两棵树各占多少（给人看的那个数）。
   *
   * `data` = 集合（库）；`logs` = 集合里的审计 + **消息流**（`logs/…/runs/*.jsonl`，
   * 排查用，可以整个删）。这两个数分开报，是为了让"删日志"这件事在界面上是**安全的**：
   * 人得先知道哪一边是可以删的。
   */
  treeBytes: { data: number; logs: number }
  /**
   * ★ D379：**孤儿消息流**（`logs/…/runs/<runId>.jsonl` 里 run 记录已经不在的那些）。
   *
   * 界面拿它说"其中 X 个文件 / Y 能清掉"。单独列出来的理由：它藏在
   * `treeBytes.logs` 这个总数里，没人知道"那 100 多 MB 里有多少是真正没人认领的"。
   */
  orphanStreams?: { files: number; bytes: number }
}

/** 一次压缩的结果（`POST /api/maintenance/compact` 的返回体，也是启动日志的来源）。 */
export interface CompactionReport {
  workspaceId: string
  /** 集合名（`skill` / `run` …）。 */
  name: string
  /** 压缩前日志字节数。 */
  before: number
  /** 压缩后日志字节数（压缩成功即为 0——增量日志被丢弃了）。 */
  after: number
  /** 现存记录数（快照里的条数）。 */
  records: number
}

/** 字节数给人看（"4.3 MB" / "812 KB"）。日志里报压缩收益用。 */
function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function toIndexRecord(skill: Skill): Skill {
  const record: Record<string, unknown> = { ...skill }
  delete record['body']
  delete record['files']
  return record as unknown as Skill
}

/**
 * 技能索引记录的**唯一读闸**（D236；与 `Skill` 那条"一个实体一个真相"同源）。
 *
 * 老记录里有两个字段：`slug`（= 目录名）与 `name`（显示标签）。现在只有一个 `name`，
 * 而**它必须是目录名**——所以老记录一律**以 `slug` 为准**（磁盘上的目录就是它拼出来的），
 * 那个显示标签直接丢掉。
 *
 * ⚠️ 这个方向不能反。第一版写的是"优先 `name`"，实测立刻炸：一条 `slug: research` /
 *   `name: 研究` 的老记录，读正文时会去 `skills/研究/SKILL.md` 找——目录不存在 ⇒
 *   正文空 ⇒ 注入侧报"技能正文是空的"。**名字与目录名不一致时，磁盘赢。**
 */
function cleanSkillRecord(raw: Skill & { id: string }): Skill {
  const rec = raw as Skill & { id: string; slug?: unknown }
  const dirName = typeof rec.slug === 'string' && rec.slug !== '' ? rec.slug : ''
  const name = dirName !== '' ? dirName : rec.name
  const { slug: _legacy, ...rest } = rec
  void _legacy
  return { ...rest, name } as Skill
}

/**
 * 这条 run 是否属于某条 issue（顺着 subject 链往上找，最多 3 层）。
 *
 * 判据与 server 侧 `runBelongsToIssue` 同一条：执行 run 的 subject 是 issue，
 * 审核 run 的 subject 是它审的那条执行 run（`subject.type === 'run'`）。
 * 深度上限 3 与那边一致——超过仍找不到 issue 的链视为"不属于"。
 *
 * 在文件适配器里 `runLog` 是同一个 workspace 的 JsonlLog（内存索引，同步读）。
 */
function runBelongsToIssueInLog(
  runLog: JsonlLog<Run & { id: string }>,
  run: Run,
  issueId: IssueId,
): boolean {
  let cursor: Run | null = run
  for (let depth = 0; depth < 3 && cursor; depth++) {
    const subject: Run['subject'] = cursor.subject
    if (subject.type === 'issue') return subject.id === issueId
    if (subject.type !== 'run') return false
    cursor = runLog.get(subject.id as RunId) ?? null
  }
  return false
}

/**
 * 单个 workspace 的数据。
 *
 * ★ D281：**功能数据与日志分两棵树**（使用者："功能和日志分开存储，不要混在一起"）。
 *
 *   · `#root`（功能）= `<dataDir>/db/workspaces/<wsId>/`——集合（原 `log/*.jsonl`）、
 *     每条 run 的 `result.json`、blobs。**删了 = 丢数据。**
 *   · `#logsRoot`（日志）= `<dataDir>/logs/workspaces/<wsId>/`——`runs/<runId>.jsonl`
 *     消息流（debug 主体）与 `audit/audit.jsonl`（追溯）。**整个删掉，功能不降级。**
 *
 * 这两棵树**不许混**：`logs/` 下只许有消息流与审计（`tests/storage-split.test.ts` 盯着）。
 * 从前它们都在 `workspaces/<ws>/log/` 与 `workspaces/<ws>/runs/`，而 `chat-turn` 那条
 * 注释自己写着"智能体的回复就是那条 run 的 messages"——功能正文躺在日志里，
 * 于是"清日志"与"清数据"变成了同一件事。
 */
class WorkspaceStore {
  readonly #root: string
  /** 这个工作区的**日志**根（`<dataDir>/logs/workspaces/<wsId>`）。 */
  readonly #logsRoot: string
  readonly #wsId: WorkspaceId
  readonly #fsync: boolean
  readonly #mutex = new Mutex()

  readonly logs: Record<CollectionName, JsonlLog<{ id: string }>>
  readonly blobs: BlobStore

  readonly #messages = new Map<string, MessageLog>()
  #runsById: Array<Run & { id: string }> | null = null
  #runsNewestFirst: Array<Run & { id: string }> | null = null
  #chatTurnsByConversation: Map<ConversationId, Array<ChatTurn & { id: string }>> | null = null
  #conversationRunSummaries: ConversationRunSummary[] | null = null

  #opened = false

  constructor(root: string, wsId: WorkspaceId, fsync: boolean, logsRoot: string) {
    this.#root = root
    this.#logsRoot = logsRoot
    this.#wsId = wsId
    this.#fsync = fsync
    this.blobs = new BlobStore(join(root, 'blobs'))

    const logs = {} as Record<CollectionName, JsonlLog<{ id: string }>>
    for (const name of COLLECTIONS) {
      logs[name] = new JsonlLog<{ id: string }>(this.collectionPathFor(name), { fsync })
    }
    this.logs = logs
  }

  /**
   * 每个集合落在哪棵树上（D281）。
   *
   * 只有 `audit` 归日志：它是"事后追溯"，删了不影响任何功能路径（成本卡读的是
   * run 记录里的 `usage`）。其余集合**全是功能数据**（任务 / run / 对话 / 技能索引…）。
   */
  collectionDirFor(name: CollectionName): string {
    return name === 'audit' ? join(this.#logsRoot, 'audit') : join(this.#root, 'collections')
  }

  collectionPathFor(name: CollectionName): string {
    return join(this.collectionDirFor(name), `${name}.jsonl`)
  }

  /** 这条 run 的**结果**（功能）：`db/workspaces/<ws>/runs/<runId>.json`。 */
  runOutcomePath(runId: RunId): string {
    return join(this.#root, 'runs', `${String(runId)}.json`)
  }

  /** 结果摘要目录里现有的文件名（一次 `readdir`，供启动对账跳过不存在的文件）。 */
  async runOutcomeNames(): Promise<Set<string>> {
    const names = await readdir(join(this.#root, 'runs')).catch(() => [] as string[])
    return new Set(names)
  }

  /** 这条 run 的**消息流**（日志）：`logs/workspaces/<ws>/runs/<runId>.jsonl`。 */
  messageLogPath(runId: RunId): string {
    return join(this.#logsRoot, 'runs', `${String(runId)}.jsonl`)
  }

  get mutex(): Mutex {
    return this.#mutex
  }

  /** 工作区根目录（`<dataDir>/workspaces/<wsId>`）。D111 删老 jsonl 要用。 */
  get root(): string {
    return this.#root
  }

  /** 这个工作区自己的 id（压缩报告里要点名是哪个工作区）。 */
  get workspaceId(): WorkspaceId {
    return this.#wsId
  }

  /** 强类型取日志——避免到处写 `as unknown as`。 */
  log<K extends CollectionName>(name: K): JsonlLog<{ id: string }> {
    return this.logs[name]
  }

  run(): JsonlLog<Run & { id: string }> {
    return this.log('run') as unknown as JsonlLog<Run & { id: string }>
  }
  agent(): JsonlLog<Agent & { id: string }> {
    return this.log('agent') as unknown as JsonlLog<Agent & { id: string }>
  }
  memory(): JsonlLog<MemoryEntry & { id: string }> {
    return this.log('memory') as unknown as JsonlLog<MemoryEntry & { id: string }>
  }
  skill(): JsonlLog<Skill & { id: string }> {
    return this.log('skill') as unknown as JsonlLog<Skill & { id: string }>
  }
  issue(): JsonlLog<Issue & { id: string }> {
    return this.log('issue') as unknown as JsonlLog<Issue & { id: string }>
  }
  comment(): JsonlLog<Comment & { id: string }> {
    return this.log('comment') as unknown as JsonlLog<Comment & { id: string }>
  }
  conversation(): JsonlLog<Conversation & { id: string }> {
    return this.log('conversation') as unknown as JsonlLog<Conversation & { id: string }>
  }
  chatTurn(): JsonlLog<ChatTurn & { id: string }> {
    return this.log('chat-turn') as unknown as JsonlLog<ChatTurn & { id: string }>
  }
  team(): JsonlLog<TeamState & { id: string }> {
    return this.log('team') as unknown as JsonlLog<TeamState & { id: string }>
  }
  artifact(): JsonlLog<Artifact & { id: string }> {
    return this.log('artifact') as unknown as JsonlLog<Artifact & { id: string }>
  }
  audit(): JsonlLog<AuditRecord & { id: string }> {
    return this.log('audit') as unknown as JsonlLog<AuditRecord & { id: string }>
  }
  inbox(): JsonlLog<InboxItem> {
    return this.log('inbox') as unknown as JsonlLog<InboxItem>
  }

  invalidateRunQueries(): void {
    this.#runsById = null
    this.#runsNewestFirst = null
    this.#conversationRunSummaries = null
  }

  invalidateChatTurnQueries(): void {
    this.#chatTurnsByConversation = null
    this.#conversationRunSummaries = null
  }

  runsById(): readonly (Run & { id: string })[] {
    if (this.#runsById === null) {
      this.#runsById = this.run()
        .all()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    }
    return this.#runsById
  }

  runsNewestFirst(): readonly (Run & { id: string })[] {
    if (this.#runsNewestFirst === null) {
      this.#runsNewestFirst = [...this.runsById()].sort(
        (a, b) => b.queuedAt - a.queuedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
    }
    return this.#runsNewestFirst
  }

  chatTurnsFor(conversationId: ConversationId): readonly (ChatTurn & { id: string })[] {
    if (this.#chatTurnsByConversation === null) {
      const grouped = new Map<ConversationId, Array<ChatTurn & { id: string }>>()
      for (const raw of this.chatTurn().all()) {
        const turn = normalizeChatTurn(raw) as ChatTurn & { id: string }
        const list = grouped.get(turn.conversationId) ?? []
        list.push(turn)
        grouped.set(turn.conversationId, list)
      }
      for (const list of grouped.values()) list.sort((a, b) => a.seq - b.seq)
      this.#chatTurnsByConversation = grouped
    }
    return this.#chatTurnsByConversation.get(conversationId) ?? []
  }

  conversationRunSummaries(): readonly ConversationRunSummary[] {
    if (this.#conversationRunSummaries !== null) return this.#conversationRunSummaries
    const running = new Set<ConversationId>()
    for (const run of this.runsById()) {
      if (run.subject.type !== 'conversation' || isTerminalRunStatus(run.status)) continue
      running.add(run.subject.id as ConversationId)
    }

    const latest = new Map<
      ConversationId,
      { turnId: ChatTurn['id']; seq: number; status: TerminalRunStatus }
    >()
    for (const turn of this.chatTurn().all()) {
      let status: TerminalRunStatus | null = null
      if (!turn.runId) {
        if (turn.error !== null) status = 'failed'
      } else {
        const run = this.run().get(turn.runId)
        if (
          run &&
          run.subject.type === 'conversation' &&
          run.subject.id === turn.conversationId &&
          isTerminalRunStatus(run.status)
        ) {
          status = run.status
        }
      }
      if (status === null) continue
      const current = latest.get(turn.conversationId)
      if (current === undefined || turn.seq >= current.seq) {
        latest.set(turn.conversationId, { turnId: turn.id, seq: turn.seq, status })
      }
    }

    const ids = new Set<ConversationId>([...running, ...latest.keys()])
    this.#conversationRunSummaries = [...ids]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((conversationId) => {
        const terminal = latest.get(conversationId)
        return {
          conversationId,
          running: running.has(conversationId),
          latestTerminalTurnId: terminal?.turnId ?? null,
          latestTerminalStatus: terminal?.status ?? null,
        }
      })
    return this.#conversationRunSummaries
  }

  async open(): Promise<void> {
    if (this.#opened) return
    await ensureDir(this.#root)
    for (const name of COLLECTIONS) {
      await this.logs[name]!.open()
    }
    // 唯一性索引原来靠这里从日志重建（`report` 的去重键）。
    // ⚠️ 2026-11（D125）：报告摄取退场之后没有这个索引了，这段重建一并删掉。
    this.#opened = true
  }

  async messageLogFor(runId: RunId): Promise<MessageLog> {
    const key = runId as string
    let log = this.#messages.get(key)
    if (!log) {
      // ★ D281：消息流在**日志树**里（一个 run 一个文件），功能树那边只有 `result.json`
      const path = this.messageLogPath(runId)
      await ensureDir(join(this.#logsRoot, 'runs'))
      log = new MessageLog(path, { fsync: this.#fsync })
      await log.open()
      this.#messages.set(key, log)
    }
    return log
  }

  /**
   * 关掉某个 run 的消息流句柄并从缓存里摘掉（deleteRun 用：删文件前必须关句柄，
   * 否则在部分平台上删不掉，且缓存里会留一个指向已删文件的句柄）。
   * 没开过 ⇒ no-op。
   */
  async closeMessageLog(runId: RunId): Promise<void> {
    const key = runId as string
    const log = this.#messages.get(key)
    if (!log) return
    await log.close()
    this.#messages.delete(key)
  }

  /** 消息流文件在磁盘上的路径（仅 deleteRun 删除文件时用）。 */
  messageLogPathOf(runId: RunId): string {
    return this.messageLogPath(runId)
  }

  /*
   * ⚠️ 2026-11（D125）：这里原来是 report 的去重索引（`findReportIdByDedup` /
   *   `rememberDedup` 与那个内存 Map）。报告摄取退场 ⇒ 没有"同一条报告不重复处理"
   *   这件事，索引与两个方法一起删。
   */

  /*
   * ⚠️ 2026-11（D123）：这里原来是**动作幂等**的两个方法
   *   （`findActionIdByIdempotency` / `rememberIdempotency`）与它背后的内存索引。
   *   幂等键是"同一个判决重放时不重复触发动作"的保证——动作退场后没有要幂等的
   *   东西，整段删。
   */


  async close(): Promise<void> {
    for (const log of this.#messages.values()) await log.close()
    this.#messages.clear()
    for (const name of COLLECTIONS) await this.logs[name]!.close()
  }

  /** 压缩所有集合的日志。 */
  async compact(): Promise<void> {
    for (const name of COLLECTIONS) await this.logs[name]!.compact()
  }
}

export class FileStore implements Store {
  readonly #dataDir: string
  readonly #fsync: boolean
  readonly #meta: Meta
  readonly #skillsRoot: string
  /** 使用者提炼技能（D80）的落点——与 `#skillsRoot` 物理分离，见 `FileStoreOptions`。 */
  readonly #mineRoot: string
  /**
   * 独有技能目录解析（D228）：`owner → 目录 | null`。
   * 见 `FileStoreOptions.exclusiveSkillsDir`；D235 起可以是异步、可以返回 `null`（人不存在）。
   */
  readonly #injectedExclusiveDirOf:
    | ((owner: ExclusiveSkillOwner) => string | null | Promise<string | null>)
    | null
  /**
   * ★ 2026-11（D226）：workspace 记录**不是日志**，是一个普通 JSON 数组文件
   *   （`<dataDir>/workspaces.json`）——见 `#loadWorkspaces` 上面那段。
   *   单独存放是为了 `getWorkspace` 不必先打开它的目录。
   */
  readonly #workspaces = new Map<string, Workspace>()
  readonly #device = new Mutex()
  readonly #mutex = new Mutex()
  /** 智能体目录的写锁——目录是平的（`<dataDir>/agents/`），不属于某个 workspace。 */
  readonly #agentsMutex = new Mutex()
  readonly #stores = new Map<string, WorkspaceStore>()
  /**
   * **`id → 目录名` 索引**（D231）。
   *
   * 目录名是名字的 slug（`agents/助手审核员/`），而引用一律用 `agent.json` 里的 `id`
   * （ULID）——所以"拿到 id 之后去哪读"必须查这张表。它是**缓存**：
   * 磁盘是真相（启动时 `readdir` 建表），miss 时**全量扫一次**自愈（外部手改目录、
   * 从备份恢复都能找回来）。
   */
  readonly #agentDirOfId = new Map<string, string>()
  /** 每个智能体一份 `agents/<目录>/memory.jsonl` 的懒缓存（D112：记忆 = 智能体自己的）。 */
  readonly #memoryLogs = new Map<string, JsonlLog<MemoryEntry & { id: string }>>()
  /** 启动一次性迁移的日志出口（D112）。 */
  readonly #onInfo: (message: string) => void
  #releaseLock: (() => Promise<void>) | null = null

  private constructor(
    dataDir: string,
    meta: Meta,
    fsync: boolean,
    skillsRoot: string,
    mineRoot: string,
    onInfo: (message: string) => void = () => {},
    exclusiveSkillsDir?: (owner: ExclusiveSkillOwner) => string | null | Promise<string | null>,
  ) {
    this.#dataDir = dataDir
    this.#fsync = fsync
    this.#meta = meta
    this.#skillsRoot = skillsRoot
    this.#mineRoot = mineRoot
    this.#onInfo = onInfo
    /*
     * `workflow-agent` 那一种的目录形状归 daemon（`workflows-dirs.ts`），由装配处注入；
     * `agent` 那一种由本类自己解析（要走 `id → 目录名` 索引，见 `#exclusiveSkillsDirOf`）。
     */
    this.#injectedExclusiveDirOf = exclusiveSkillsDir ?? null
  }

  /* ══════════════════════════════════════════════════════════════════
   * workspace 记录：一个普通 JSON，不是日志（D226，2026-11）
   * ══════════════════════════════════════════════════════════════════
   *
   * 之前它是 `workspaces.jsonl`——与 issue / run 那些**业务集合**共用同一套
   * append-only 日志。量出来的代价：真机上**一个**工作区、**87 行**、65 KB，
   * 因为每次保存设置都是 `put`（整条记录再追加一份），而 `compact()` 从来没有
   * 生产调用点 ⇒ 只增不减。
   *
   * 而日志那三个好处对 workspace **一条都落不到实处**：
   *   · 历史：没有任何代码读它的历史，界面上也没有"工作区版本/回滚"；
   *   · 回放导入：回放是给业务实体用的（换存储实现时装载一次）；
   *   · 崩溃安全：整文件原子写（tmp → fsync → rename）给的是**同一个**保证。
   *
   * 所以它退回成一个普通数组文件 `<dataDir>/workspaces.json`（今天是 1 条）。
   *
   * ⚠️ **这份文件是"数据目录的总钥匙"**：`#stores`（每个 workspace 的日志、
   *    runs、blobs）全是按它登记的 id 打开的。它丢了 = daemon 会新建一个
   *    「默认工作区」（新 id）= 界面看起来数据全没了，而文件其实还在
   *    `workspaces/<老 id>/` 里。所以 `#loadWorkspaces` 里有一个**按目录自愈**
   *    的兜底：索引为空、或索引里缺了盘上有的目录 ⇒ 用目录重建登记。
   */

  /** workspace 索引文件的落点（★ D281：进 `db/`，与库同root）。 */
  #workspacesPath(): string {
    return join(this.#dbRoot(), 'workspaces.json')
  }

  /** 老位置（★ D281 之前：数据目录根）——只用于一次性搬迁。 */
  #legacyWorkspacesIndexPath(): string {
    return join(this.#dataDir, 'workspaces.json')
  }

  /** 老文件（append-only 日志）的落点——只用于一次性迁移。 */
  #legacyWorkspacesPath(): string {
    return join(this.#dataDir, 'workspaces.jsonl')
  }

  /** 整文件原子写（一个数组）。顺序固定为 `createdAt` 升序，diff 才稳定。 */
  async #saveWorkspaces(): Promise<void> {
    const list = [...this.#workspaces.values()].sort(
      (a, b) => a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id)),
    )
    await atomicWrite(this.#workspacesPath(), `${JSON.stringify(list, null, 2)}\n`)
  }

  /** 盘上有哪些 workspace 目录（自愈与"孤儿"检查都靠它）。 */
  async #workspaceDirsOnDisk(): Promise<string[]> {
    // ★ D281：先看 `db/workspaces/`；老库还停在数据目录根时，那一步迁移会搬过来
    for (const root of [join(this.#dbRoot(), 'workspaces'), join(this.#dataDir, 'workspaces')]) {
      try {
        const names = await readdir(root)
        const kept = names.filter((n) => !n.startsWith('.'))
        if (kept.length > 0) return kept
      } catch {
        // 这个位置没有目录 ⇒ 看下一个
      }
    }
    return []
  }

  /**
   * 从**智能体目录**反推工作区 id。
   *
   * ⚠️ 为什么另一个来源也要有：智能体是**平铺**在 `<dataDir>/agents/<id>/` 的
   *   （不属于哪个 `workspaces/<id>/` 目录），所以"只有智能体、还没有任务/run"的
   *   数据目录光扫 `workspaces/` 会一无所获。少了这一来源，登记表一丢，
   *   那些智能体就跟着"看不见"了（它们带着新 id 的 workspaceId，界面按 id 过滤）。
   */
  async #workspaceIdsFromAgentDirs(): Promise<string[]> {
    const root = join(this.#dataDir, 'agents')
    let ids: string[]
    try {
      ids = await readdir(root)
    } catch {
      return []
    }
    const out = new Set<string>()
    for (const id of ids) {
      if (id.startsWith('.')) continue
      const rec = await readJsonOrNull<{ workspaceId?: unknown }>(
        join(root, id, 'agent.json'),
      )
      if (rec && typeof rec.workspaceId === 'string' && rec.workspaceId !== '') {
        out.add(rec.workspaceId)
      }
    }
    return [...out]
  }

  /**
   * 启动时装载 workspace 登记表。三步，后一步只在前一步什么都没拿到时才跑：
   *
   *   ① 读 `workspaces.json`（正常路径）；
   *   ② 老 `workspaces.jsonl` 还在 ⇒ 回放成最后状态、写进新文件、把老文件改名
   *      `.migrated` **留档不删**（回滚 = 发旧版代码 + 改回原名）；
   *   ③ 还是一条都没有、但 `workspaces/` 下**有目录** ⇒ 按目录重建登记
   *      （名称无从得知，用默认名 + 一条 `info` 说清楚）。这一步是那条
   *      "索引丢了别让数据看起来消失"的兜底。
   *
   * 另外：登记表里**缺了**盘上有的目录（索引只坏了一半）也补进去——数据在那儿，
   * 不登记就等于看不见它。
   */
  async #loadWorkspaces(): Promise<void> {
    this.#workspaces.clear()
    try {
      const raw = await readFile(this.#workspacesPath(), 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        for (const ws of parsed) {
          const rec = ws as Workspace
          if (rec && typeof rec.id === 'string') this.#workspaces.set(rec.id, rec)
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#onInfo(`workspace 登记表读不出来（将尝试用老日志/目录重建）：${String(err)}`)
      }
    }

    if (this.#workspaces.size === 0) await this.#migrateLegacyWorkspaces()

    // ── 自愈：盘上有的工作区，登记表里必须也有 ──
    //   两个来源合起来看：`workspaces/<id>/` 目录 + `agents/<id>/agent.json` 里带的 workspaceId
    const onDisk = new Set([
      ...(await this.#workspaceDirsOnDisk()),
      ...(await this.#workspaceIdsFromAgentDirs()),
    ])
    const missing = [...onDisk].filter((id) => !this.#workspaces.has(id))
    if (missing.length > 0) {
      const rebuilt: string[] = []
      for (const id of missing) {
        let at = Date.now()
        try {
          // ★ D281：重活之后目录在 `db/workspaces/`；老库可能还停在数据目录根
          const dbDir = join(this.#dbRoot(), 'workspaces', id)
          const dir = (await pathExists(dbDir)) ? dbDir : join(this.#dataDir, 'workspaces', id)
          const info = await stat(dir)
          at = Math.round(info.mtimeMs) || at
        } catch {
          // 目录刚被并发删掉 ⇒ 用当前时间，不影响后面重建
        }
        this.#workspaces.set(id, {
          id: id as Workspace['id'],
          // ⚠️ 名字在目录里没有（它原本只存在登记表里）⇒ 用默认名，并在日志里说清
          name: '默认工作区',
          createdAt: at,
          updatedAt: at,
        } as Workspace)
        rebuilt.push(id)
      }
      await this.#saveWorkspaces()
      this.#onInfo(
        `workspace 登记表缺了盘上已有的 ${rebuilt.length} 个工作区，已按数据重建：` +
          `${rebuilt.join('、')}（名称回到默认——原登记表里没有留档）`,
      )
    }
  }

  /**
   * ★ D281：**把"功能数据"与"日志"分成两棵树**（使用者："功能和日志分开存储，不要混在一起，
   * 也不能把功能需要的东西放 log 目录下"）。
   *
   * 搬三样东西，各自有明确的归属：
   *
   *   `workspaces/<ws>/log/<集合>.jsonl(+.snapshot)` → `db/workspaces/<ws>/collections/`
   *       ↑ 这是**库**（任务 / run / 对话 / 技能索引…），只是过去叫 log
   *   `workspaces/<ws>/log/audit.jsonl`             → `logs/workspaces/<ws>/audit/`
   *       ↑ 事后追溯，删了不影响功能
   *   `workspaces/<ws>/runs/<id>/messages.jsonl`    → `logs/workspaces/<ws>/runs/<id>.jsonl`
   *       ↑ 排查用的流水（debug 主体）
   *   最后 `workspaces/` 整个搬成 `db/workspaces/`；登记表 `workspaces.json` 也进 `db/`。
   *
   * 三条纪律（与其它迁移同源，`migrations.ts` 里那张档位表）：
   *   · **判据便宜就不门账本**：先 stat 一眼 `db/workspaces` 在不在，在 ⇒ 什么都不做
   *     （正常启动只花一次 stat）；
   *   · **搬完才删**：每个文件都是 `rename`（同盘瞬间完成、原子）；任何一步失败 ⇒
   *     **保留老目录**、warn 出来，下一轮再试（不写标记）；
   *   · **幂等**：老目录不在、新目录在 ⇒ 跳过；中途搬了一半（老目录里只剩部分集合）
   *     ⇒ 再跑一次会接着搬剩下的。
   *
   * ⚠️ 这一步**早于** `#loadWorkspaces()`：登记表的路径也跟着变了，必须先搬再读，
   *   否则第一次启动会读不到登记表、按目录自愈出一堆"默认工作区"。
   */
  async #migrateStorageLayout(): Promise<void> {
    const dbRoot = this.#dbRoot()
    const logsRoot = this.#logsRoot()
    const legacyWorkspaces = join(this.#dataDir, 'workspaces')
    const dbWorkspaces = join(dbRoot, 'workspaces')

    // ⚠️ 判**目录**必须用 `pathExists`：`exists()` 底层是 readFile，对目录恒为 false
    //   （第一版就踩在这里——整轮迁移"什么都没搬"却一条日志都没有，看起来像已搬过）
    const legacyThere = await pathExists(legacyWorkspaces)
    const dbThere = await pathExists(dbWorkspaces)
    if (!legacyThere) {
      // 新库（或已经搬过）：只把老位置的登记表搬进来（判据同样便宜）
      await this.#moveFileIfNeeded(this.#legacyWorkspacesIndexPath(), this.#workspacesPath())
      return
    }

    let wsIds: string[] = []
    try {
      wsIds = (await readdir(legacyWorkspaces)).filter((n) => !n.startsWith('.'))
    } catch (err) {
      this.#onInfo(`⚠️ 存储分层迁移：读不了老目录 ${legacyWorkspaces}（数据没动）：${String(err)}`)
      return
    }

    let movedCollections = 0
    let movedMessages = 0
    let movedAudit = 0
    const failures: string[] = []
    for (const wsId of wsIds) {
      const legacyWs = join(legacyWorkspaces, wsId)
      const logsWs = join(logsRoot, 'workspaces', wsId)
      // ① 消息流：`runs/<id>/messages.jsonl` → `logs/.../runs/<id>.jsonl`
      try {
        const legacyRuns = join(legacyWs, 'runs')
        const runIds = await readdir(legacyRuns).catch(() => [] as string[])
        for (const runId of runIds) {
          const from = join(legacyRuns, runId, 'messages.jsonl')
          const to = join(logsWs, 'runs', `${runId}.jsonl`)
          if (!(await exists(from))) continue
          if (await this.#moveFileIfNeeded(from, to)) movedMessages += 1
          // 空掉的 run 目录顺手删（老形状是"一个 run 一个目录"）
          await removeQuietly(join(legacyRuns, runId))
        }
      } catch (err) {
        failures.push(`消息流 ${wsId}：${String(err)}`)
      }
      // ② 集合：`log/<集合>.jsonl` → `db/.../collections/`（audit 去 logs/）
      try {
        const legacyLog = join(legacyWs, 'log')
        const names = await readdir(legacyLog).catch(() => [] as string[])
        for (const name of names) {
          const from = join(legacyLog, name)
          const isAudit = name.startsWith('audit.jsonl')
          const to = isAudit
            ? join(logsWs, 'audit', name)
            : join(dbWorkspaces, wsId, 'collections', name)
          if (await this.#moveFileIfNeeded(from, to)) {
            if (isAudit) movedAudit += 1
            else movedCollections += 1
          }
        }
        await removeQuietly(legacyLog)
      } catch (err) {
        failures.push(`集合 ${wsId}：${String(err)}`)
      }
    }

    // ③ blobs（功能数据，跟着库走）
    for (const wsId of wsIds) {
      const from = join(legacyWorkspaces, wsId, 'blobs')
      const to = join(dbWorkspaces, wsId, 'blobs')
      if (await pathExists(from)) {
        try {
          await rename(from, to)
        } catch {
          // 目标已存在（搬过一半）⇒ 保留老目录，交给人工（宁可多一份也不要半份）
          failures.push(`blobs ${wsId}：目标已存在，老目录留着`)
        }
      }
    }

    if (failures.length > 0) {
      this.#onInfo(
        `⚠️ 存储分层迁移**没搬完**（老目录原样保留，下次启动再试）：${failures.join('；')}`,
      )
      return
    }

    /*
     * ④ 收尾：老目录此刻已经**空壳**（文件都搬走了）。
     *
     * ⚠️ 这里**刻意不整棵 rename**：`db/workspaces/<ws>/collections/` 已经在搬文件时
     *   建出来了 ⇒ `rename(老, 新)` 会 ENOTEMPTY（第一版就是这么失败的，还顺便让日志里
     *   出现了"已搬成"的假话）。改成**自底向上删空目录**：只删已经空了的，
     *   还有东西（不认识的残留）就留着并 warn——删空壳是清场，删数据不是。
     */
    const leftovers = await removeEmptyDirs(legacyWorkspaces)
    if (leftovers.length > 0) {
      this.#onInfo(
        `⚠️ 存储分层迁移：老目录 ${legacyWorkspaces} 里还有不认识的东西，原样留着：` +
          leftovers.join('、'),
      )
    }
    await this.#moveFileIfNeeded(this.#legacyWorkspacesIndexPath(), this.#workspacesPath())

    if (movedCollections + movedMessages + movedAudit > 0) {
      this.#onInfo(
        `存储已分层（D281）：集合 ${movedCollections} 个文件 → db/workspaces/<ws>/collections/，` +
          `消息流 ${movedMessages} 个 → logs/workspaces/<ws>/runs/，审计 ${movedAudit} 个 → logs/workspaces/<ws>/audit/` +
          '；logs/ 只留消息流与审计，其余都在 db/',
      )
    }
  }

  /**
   * `rename` 一个文件（自动建父目录）；**目标已存在就不动**（幂等、且绝不覆盖）。
   * 返回是否真的搬了。
   */
  async #moveFileIfNeeded(from: string, to: string): Promise<boolean> {
    if (!(await exists(from))) return false
    if (await exists(to)) {
      // 两边都有：以新位置为准（它可能已经更新），老文件留着让人看（不静默删数据）
      this.#onInfo(`⚠️ 迁移遇到"两处都有"：${from} 与 ${to} 同时存在，保留老文件不覆盖`)
      return false
    }
    await ensureDir(dirname(to))
    await rename(from, to)
    return true
  }

  /**
   * 老 `workspaces.jsonl`（append-only 日志）回放成一份普通 JSON。
   *
   * 回放规则与 `JsonlLog` 一致：`put` 整条覆盖、`patch` 合并（**绝对赋值**）、
   * `del` 删除。迁完老文件改名 `.migrated`（已存在就带时间戳）**留档不删**。
   */
  async #migrateLegacyWorkspaces(): Promise<void> {
    const legacy = this.#legacyWorkspacesPath()
    let raw: string
    try {
      raw = await readFile(legacy, 'utf8')
    } catch {
      return // 没有老文件：全新数据目录，什么都不用做
    }
    const index = new Map<string, Record<string, unknown>>()
    for (const line of raw.split('\n')) {
      const text = line.trim()
      if (text === '') continue
      let entry: { op?: unknown; id?: unknown; value?: unknown; patch?: unknown }
      try {
        entry = JSON.parse(text) as typeof entry
      } catch {
        continue // 坏行跳过：回放是"尽量取回"，不是校验
      }
      const id = typeof entry.id === 'string' ? entry.id : null
      if (id === null) continue
      if (entry.op === 'put' && entry.value && typeof entry.value === 'object') {
        index.set(id, entry.value as Record<string, unknown>)
      } else if (entry.op === 'patch' && entry.patch && typeof entry.patch === 'object') {
        const current = index.get(id)
        if (current) index.set(id, { ...current, ...(entry.patch as Record<string, unknown>) })
      } else if (entry.op === 'del') {
        index.delete(id)
      }
    }
    if (index.size === 0) return
    for (const [id, rec] of index) {
      this.#workspaces.set(id, { ...(rec as unknown as Workspace), id: id as Workspace['id'] })
    }
    /*
     * 落盘 + **回读核对**，都对上才删老文件（D227：使用者要求清掉 `.migrated` 留档）。
     * 核对什么：新文件读得回来、且条数不少于刚回放出来的条数——这一步不是仪式，
     * 它是"删老文件"唯一的安全垫。
     */
    await this.#saveWorkspaces()
    const verify = await readJsonOrNull<unknown[]>(this.#workspacesPath())
    const ok = Array.isArray(verify) && verify.length >= index.size
    if (ok) await removeQuietly(legacy)
    this.#onInfo(
      `workspace 登记表已从 workspaces.jsonl 迁成 workspaces.json：` +
        `${index.size} 个工作区；` +
        (ok ? '老文件已删除' : '⚠️ 回读核对没通过，老文件**原样留着**'),
    )
  }

  static async open(options: FileStoreOptions): Promise<FileStore> {
    const { dataDir } = options
    const fsync = options.fsync ?? true
    const skillsRoot = options.skillsRoot ?? join(dataDir, 'skills')
    const mineRoot = options.skillsMineRoot ?? join(dataDir, 'skills-mine')
    await ensureDir(dataDir)

    const existing = await readJsonOrNull<Meta>(join(dataDir, 'meta.json'))
    let meta: Meta
    if (existing) {
      if (existing.formatVersion > STORE_FORMAT_VERSION) {
        throw new Error(
          `数据目录的存储格式版本为 ${existing.formatVersion}，高于本程序支持的 ${STORE_FORMAT_VERSION}。` +
            `请升级程序，不要用旧版本打开新数据。`,
        )
      }
      meta = existing
    } else {
      meta = { formatVersion: STORE_FORMAT_VERSION, instanceId: ulid() }
      await atomicWrite(join(dataDir, 'meta.json'), JSON.stringify(meta, null, 2))
    }

    const store = new FileStore(
      dataDir,
      meta,
      fsync,
      skillsRoot,
      mineRoot,
      options.onInfo ?? (() => {}),
      options.exclusiveSkillsDir,
    )
    // 锁必须在读日志之前拿到，否则第二个进程会先读到一半状态
    store.#releaseLock = await acquireLock(dataDir)
    /*
     * ★ D281：**先分层再读**——登记表、集合、消息流都可能还在老位置（`workspaces/<ws>/log/`、
     *   `workspaces/<ws>/runs/`）。必须在 `#loadWorkspaces()` 之前搬，否则第一次启动会
     *   读不到登记表、按目录自愈出一堆"默认工作区"（那条自愈本身是对的，但在这里是错的）。
     */
    await store.#migrateStorageLayout()
    await store.#loadWorkspaces()

    // 预加载所有已知 workspace。
    //
    // 不能留成懒加载：`getAgent` / `getRun` / `findReportByDedupKey` 这些
    // 方法是**跨 workspace 查找**的，它们遍历 `#stores`。如果 store 是懒建的，
    // 重开进程后 `#stores` 为空，查找会全部返回 null —— 表现为"数据丢了"，
    // 而数据其实好好躺在日志里。
    for (const ws of store.#workspaces.values()) {
      await store.#ws(ws.id as WorkspaceId)
    }

    // 智能体从"JSONL 记录"迁到"一个智能体一个目录"（D111，2026-11）。
    // 必须在预加载之后——迁移要遍历 `#stores` 里的老记录。幂等：目录在就跳过，
    // 全部迁完写 `.migrated` 标记，之后老 `agent.jsonl` 已删（使用者确认）。
    /*
     * ★ D230：**读一次迁移账本**（`<dataDir>/migrations.json`），后面的迁移都先用它门一遍。
     *
     *   为什么：到 2026-11 为止每条迁移各用各的判据（标记文件 / "老文件还在吗" /
     *   "老目录还在吗"）。单条都便宜，但**每次启动都要重新判断一遍**——迁移越加越多，
     *   启动成本就跟着涨（而且每加一条都要重新审一遍"这个判据贵不贵"）。
     *   账本把"跑过了"记下来：读一个文件，之后一条条 `has()` 都是内存判断。
     *
     *   ⚠️ 账本是**加速层**，不是正确性来源：迁移本身仍然幂等，手工删掉账本只会让它们
     *      重跑一遍（宁可慢一次，也不要把"正确"押在一个可能被删的文件上）。
     */
    const ledger = await MigrationLedger.load(dataDir, store.#onInfo)

    // ⚠️ 下面三条**刻意不用账本门**（D230 的规矩：判据便宜就不门）：
    //   它们的判据都是一次 stat / 一次内存遍历，而门住的代价是"账本一丢就再不为
    //   老数据跑一次"。详见 `migrations.ts` 里 MIGRATIONS 上面那张档位表。
    await store.#migrateAgentsToDirs()

    // 记忆从 workspace 级 `log/memory.jsonl` 迁到智能体目录（D112，2026-11）。
    // 必须在 agents 迁移**之后**——要把老记录分进 `agents/<id>/`，目录得先存在。
    await store.#migrateMemoryToAgentDirs()

    // 技能内容从"记录里"搬到"磁盘上"的一次性迁移（2026-10）。必须在预加载
    // 之后——它要遍历 `#stores` 里的记录。
    await store.#migrateSkillsToDisk()

    const initialized = await store.#migrateConversationSeenBaseline()
    if (initialized > 0) {
      store.#onInfo(`已为 ${initialized} 个历史对话写入已读基线`)
    }
    const issuesInitialized = await store.#migrateIssueResultBaseline()
    if (issuesInitialized > 0) {
      store.#onInfo(`已为 ${issuesInitialized} 个历史任务写入结果基线`)
    }

    /*
     * ── D231：智能体目录名从 id 改成名字的 slug（方案 D）──
     *
     * ⚠️ 必须在**任何 agent 读取之前**跑：读路径靠"id → 目录名"的索引，索引又靠
     *   `readdir` 之后读每个 `agent.json` 建起来。先迁名字、再建索引，顺序不能反。
     */
    if (!ledger.has(MIGRATIONS.agentDirNames)) {
      const { renamed, conflicts, failed } = await store.#agentsMutex.run(() =>
        migrateAgentDirsToNames(dataDir),
      )
      if (renamed.length > 0) {
        store.#onInfo(
          `智能体目录名已改为名字：${renamed.length} 个（例：${renamed[0]!.to}）；引用（run / issue / 槽位…）一个都没动`,
        )
      }
      for (const c of conflicts) store.#onInfo(`⚠️ 智能体目录 slug 撞名，已加后缀：${c}`)
      for (const f of failed) {
        store.#onInfo(`⚠️ 智能体目录 ${f.dirName} 改名失败（目录被占用？数据没动，下次启动会再试）：${f.error}`)
      }
      await ledger.mark(MIGRATIONS.agentDirNames)
    }
    // 建 `id → 目录名` 索引（磁盘是真相；miss 时会重扫，见 `#dirNameOf`）
    await store.#refreshAgentDirIndex()
    // 对账：目录名该是名字的 slug（D232）——**只报不改**
    await store.#reconcileAgentDirNames()

    // ── D229：独有技能目录 `SKILL/` → `skills/`（大小写 + 幂等，见 agent-dirs.ts）──
    if (!ledger.has(MIGRATIONS.exclusiveSkillsDirCase)) {
      const { renamed, conflicts, failed } = await store.#agentsMutex.run(() =>
        migrateExclusiveSkillsDirCase(dataDir),
      )
      if (renamed.length > 0) {
        store.#onInfo(
          `独有技能目录已改为小写：${renamed.length} 个智能体的 SKILL/ → skills/`,
        )
      }
      for (const f of failed) {
        store.#onInfo(
          `⚠️ 智能体 ${f.id} 的 SKILL/ 改名失败（目录被占用？数据没动，下次启动会再试）：${f.error}`,
        )
      }
      for (const id of conflicts) {
        store.#onInfo(
          `⚠️ 智能体 ${id} 同时有 SKILL/ 与 skills/ 两个目录——不合并（猜哪份对是另一种坏），请人工确认后删掉多余的`,
        )
      }
      // ⚠️ 有冲突/失败时**也记**：那两种是"要人处理"的终态，不是"还没跑"——
      //    重跑既不会合并也不会更成功，只会在日志里重复刷同一条。
      await ledger.mark(MIGRATIONS.exclusiveSkillsDirCase)
    }

    // ── D227：日志的回收（`compact()` 以前**没有任何调用点**，所以只增不减）──
    await store.#compactIfNeeded()
    // ── 迁移留档的清理（使用者："migrated 文件也清掉"）──
    await store.#dropStaleMigratedFiles()
    return store
  }

  /**
   * **该压就压**（D227，2026-11）。
   *
   * 两个判据**任一**成立就压（2026-11 实测：只用条数会漏掉"条数不多但很肥"的那种）：
   *
   *   ① **历史很长**：`pendingOps`（日志里还没物化的条数）> `max(200, 3 × 现存记录数)`
   *      ——run 这种"状态来回改"的典型（2811 条历史 / 397 条现存）；
   *   ② **日志很肥**：日志字节数 > `max(512 KB, 4 × 快照字节数)`
   *      ——`skill.jsonl` 这种"记录数很少、老记录却带着正文副本"的典型
   *      （真机：4.4 MB 日志 / 13 条现存索引 ⇒ ① 算出来才 88 条，压不动，② 一眼看穿）。
   *
   *      ⚠️ D230：这里的"现存记录的字节数"原来是**实算**的
   *      （`Buffer.byteLength(JSON.stringify(log.all()))`）——那是每次启动都对全部
   *      活数据序列化一遍，唯一一处 O(数据量) 的热点。现在改用**快照文件的字节数**
   *      （`log/<集合>.jsonl.snapshot` 的 stat）：快照就是"物化后的当前状态"，
   *      差一个格式化开销，判"该不该压"完全够用，而且只花一次 stat。
   *
   * 为什么这么定：
   *   · 两个都是**比例**判据，几个集合的体量差三个数量级也能用同一个规则；
   *   · 留 3/4 倍余量：正常写入不该天天触发压缩；
   *   · 压缩**幂等且可重复**：`compact()` 先把快照 fsync 落地再删日志，
   *     中途崩溃最坏是"这次没压成"，下次启动再来。
   *
   * 压完把省下的字节数打出来——"省了多少"必须看得见，否则这条机制没人知道它生效过。
   */
  async #compactIfNeeded(): Promise<CompactionReport[]> {
    const reports: CompactionReport[] = []
    for (const ws of this.#stores.values()) {
      for (const name of COLLECTIONS) {
        const log = ws.logs[name]
        // ★ D281：集合可能落在两棵树上（`audit` 在 logs/）⇒ 路径只从 WorkspaceStore 取
        const path = ws.collectionPathFor(name)
        const before = await stat(path).then((s) => s.size).catch(() => 0)
        if (before === 0) continue
        // 只 stat，不序列化（D230）：快照字节数是"当前状态有多大"的够用近似
        const snapshotBytes = await stat(`${path}.snapshot`)
          .then((s) => s.size)
          .catch(() => 0)
        const tooLong = log.pendingOps > Math.max(200, 3 * log.size)
        const tooFat = before > Math.max(512 * 1024, 4 * snapshotBytes)
        if (!tooLong && !tooFat) continue
        await log.compact()
        const after = await stat(path).then((s) => s.size).catch(() => 0)
        const report: CompactionReport = {
          workspaceId: String(ws.workspaceId),
          name,
          before,
          after,
          records: log.size,
        }
        reports.push(report)
        this.#onInfo(
          `日志已压缩：log/${name}.jsonl 从 ${fmtBytes(before)} 降到 ${fmtBytes(after)}` +
            `（现存 ${log.size} 条记录）`,
        )
      }
    }
    return reports
  }

  /**
   * **手动压一次**（`POST /api/maintenance/compact`，D227）。
   *
   * 为什么要有这个入口：压缩本来只在**开库时**自动跑一次，而"想立刻把 4 MB 的
   * 日志压掉"不该逼人重启 daemon（重启会打断正在跑的 agent）。这个方法是**在活着的
   * `JsonlLog` 上**压——`compact()` 自己会关掉追加句柄、写快照、删日志，之后再有
   * 写入会自动重建文件，所以运行中的 daemon 调它是安全的（与"外部脚本改文件"根本
   * 不是一回事：那会让追加句柄指向一个已被删除的 inode）。
   *
   * 判据与开库时**同一套**（`#compactIfNeeded`），所以"手动按一下"不会压缩那些
   * 本来就不该压的集合；返回值把压了哪几个、省了多少都报出来。
   */
  async compactNow(): Promise<CompactionReport[]> {
    return this.#mutex.run(() => this.#compactIfNeeded())
  }

  /**
   * **日志占了多少**（`GET /api/maintenance/storage`，D227）。
   *
   * 为什么要有它：界面上那颗「压缩」按钮得先说清"现在占多大、压了能省多少"，
   * 否则它只是一颗不知道有没有用的按钮。口径是**每个集合的日志文件 + 快照文件**
   * （`log/<集合>.jsonl` 与 `log/<集合>.jsonl.snapshot`）的字节数——
   * 也就是压缩能影响到的全部，不含 blob / 消息流 / 技能正文（那些不归 compact 管）。
   */
  async logStorage(): Promise<LogStorageReport> {
    const collections: LogStorageReport['collections'] = []
    for (const ws of this.#stores.values()) {
      for (const name of COLLECTIONS) {
        const base = ws.collectionPathFor(name)
        const logBytes = await stat(base).then((s) => s.size).catch(() => 0)
        const snapshotBytes = await stat(`${base}.snapshot`).then((s) => s.size).catch(() => 0)
        if (logBytes === 0 && snapshotBytes === 0) continue
        collections.push({
          workspaceId: String(ws.workspaceId),
          name,
          kind: name === 'audit' ? 'log' : 'data',
          logBytes,
          snapshotBytes,
        })
      }
    }
    const logBytes = collections.reduce((n, c) => n + c.logBytes, 0)
    const snapshotBytes = collections.reduce((n, c) => n + c.snapshotBytes, 0)
    // ★ D281：两棵树各占多少（集合按 `kind` 归队；消息流只算在 logs 那边）
    let dataTree = 0
    let logsTree = 0
    for (const c of collections) {
      const bytes = c.logBytes + c.snapshotBytes
      if (c.kind === 'data') dataTree += bytes
      else logsTree += bytes
    }
    logsTree += await this.#messageLogsBytes()
    /*
     * ★ D379：孤儿消息流单列一项。它已经在 `treeBytes.logs` 里了（那是一个总数），
     * 这里多给一份"其中多少是没人认领的"——界面据此说"清理能省 X"。
     */
    const orphanStreams = await this.pruneOrphanMessageLogs({ dryRun: true })
    return {
      collections,
      logBytes,
      snapshotBytes,
      totalBytes: logBytes + snapshotBytes,
      treeBytes: { data: dataTree, logs: logsTree },
      orphanStreams,
    }
  }

  /**
   * ★★ D379：**孤儿消息流**——`logs/…/runs/<runId>.jsonl` 里，run 记录已经不在的那些。
   *
   * 为什么会攒出来：删对话 / 删任务会连带删 run 记录，但消息流是**每个 run 一个文件**
   * 的日志（D281），删除路径只管它自己那条——被"连带"删掉的 run 的那份文件就留下来了。
   * 真机实测：**377 个文件 / 103.7 MB** 对应的 run 记录早就不在了，而现有的「压缩」按钮
   * 只压集合日志（`.jsonl` 追加日志折成快照），**根本不碰这些文件**。
   *
   * 为什么"只删文件、不删 run 记录"：run 记录是**成本统计与审计**用的（D373 对你承诺过
   * "执行记录会留着"），而消息流是"看那一轮发生了什么"的流水——run 记录都没了，
   * 就没有任何界面会去读它。所以这一步只回收字节，不动任何记录。
   *
   * `dryRun` = 只数不删（界面先报"能省多少"，再由人按一下）。
   */
  async pruneOrphanMessageLogs(options?: { dryRun?: boolean }): Promise<{
    files: number
    bytes: number
  }> {
    const dryRun = options?.dryRun === true
    let files = 0
    let bytes = 0
    const root = join(this.#logsRoot(), 'workspaces')
    const wsIds = await readdir(root).catch(() => [] as string[])
    for (const wsId of wsIds) {
      const runsDir = join(root, wsId, 'runs')
      const names = await readdir(runsDir).catch(() => [] as string[])
      const store = this.#stores.get(wsId as WorkspaceId)
      // 没有这个工作区的 store（别的 dataDir 留下的目录）⇒ 判不出所有者，一律不动
      if (!store) continue
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue
        const runId = name.slice(0, -'.jsonl'.length)
        if (store.logs.run.get(runId) !== undefined) continue
        const path = join(runsDir, name)
        const size = await stat(path)
          .then((st) => st.size)
          .catch(() => 0)
        files += 1
        bytes += size
        if (dryRun) continue
        /*
         * ⚠️ 删前把句柄关掉（Windows 上删开着的文件会失败；`#messages` 里可能还留着
         *   某次读消息流时打开的句柄）。走到这里的都是"run 记录都不在了"的文件，
         *   可那条 run 的消息流句柄理论上不会有——仍然按最保守的顺序处理。
         */
        await store.closeMessageLog(runId as RunId).catch(() => {})
        await removeQuietly(path)
      }
    }
    if (!dryRun && files > 0) {
      this.#onInfo(`已清掉孤儿消息流：${String(files)} 个文件，腾出 ${fmtBytes(bytes)}`)
    }
    return { files, bytes }
  }

  /**
   * `logs/` 下所有 run 消息流的总字节数（★ D281：给"数据/日志各占多少"那个数用）。
   *
   * 为什么单独算：消息流**不是集合**（一个 run 一个文件），所以它不在这份
   * `collections` 列表里；而它恰恰是"可以整个删掉"的那一半里最大的一块，
   * 不报出来就没人知道删它能省多少。
   */
  async #messageLogsBytes(): Promise<number> {
    let total = 0
    const root = join(this.#logsRoot(), 'workspaces')
    const wsIds = await readdir(root).catch(() => [] as string[])
    for (const wsId of wsIds) {
      const runsDir = join(root, wsId, 'runs')
      const names = await readdir(runsDir).catch(() => [] as string[])
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue
        const size = await stat(join(runsDir, name))
          .then((st) => st.size)
          .catch(() => 0)
        total += size
      }
    }
    return total
  }

  /**
   * 删掉数据目录根下**迁移时代留下的 `<名字>.migrated` 档案**（D227）。
   *
   * 为什么可以删：迁移完成后数据已经在新地方（目录化 / 普通 JSON），老文件只剩
   * "回滚到旧版代码"这一个用途；而这些迁移都跑了不止一遍、开发期也验过，
   * 留着就是数据目录里的垃圾（使用者："migrated 文件也清掉"）。
   *
   * ⚠️ 只扫**数据目录根**、只认 `<xxx>.migrated` 与 `<xxx>.migrated-<时间戳>` 两种名字：
   *   `agents/.migrated` 是**标记**（防重复迁移），不在这里，也不许删。
   */
  async #dropStaleMigratedFiles(): Promise<void> {
    let names: string[]
    try {
      names = await readdir(this.#dataDir)
    } catch {
      return
    }
    const stale = names.filter((n) => /\.migrated(-\d+)?$/.test(n))
    if (stale.length === 0) return
    for (const name of stale) await removeQuietly(join(this.#dataDir, name))
    this.#onInfo(`已清理迁移留档：${stale.join('、')}`)
  }

  /**
   * 把**老记录**里的智能体迁到 `<dataDir>/agents/<id>/`（D111）。
   *
   * 为什么在 `open()` 里做、而不是懒迁移：迁移是**一次性的**，且幂等——
   * 目录在就跳过，全部迁完写 `.migrated` 标记（没有标记才会重跑，防止
   * "删了目录、老 JSONL 里那行还在"把已删的智能体**复活**回来）。
   *
   * ★ 老 JSONL 在迁移完成后**删掉**（2026-11 使用者确认："初步测试OK，可以删老
   *   agent.jsonl了"）——迁移完成后读路径全部走目录，jsonl 已无读者。
   *   `.migrated` 标记**留着**：万一有备份/拷贝把 jsonl 放回数据目录，标记挡着
   *   不再重迁——"删掉的智能体被老记录复活"的判据仍然成立。
   */
  async #migrateAgentsToDirs(): Promise<void> {
    const marker = join(agentsRoot(this.#dataDir), '.migrated')
    if (!(await exists(marker))) {
      await this.#agentsMutex.run(async () => {
        for (const ws of this.#stores.values()) {
          for (const rec of ws.agent().all()) {
            if (this.#agentDirOfId.has(String(rec.id))) continue
            // D231：新目录按名字命名（撞名靠索引里已有的目录名加后缀）
            const dirName = uniqueAgentDirName(
              String(rec.name ?? rec.id),
              this.#takenDirNames(String(rec.id)),
            )
            await writeLegacyAgentDir(this.#dataDir, rec, dirName)
            this.#agentDirOfId.set(String(rec.id), dirName)
          }
        }
      })
      await atomicWrite(marker, JSON.stringify({ v: 1, at: Date.now() }, null, 2))
    }
    // 删老 jsonl 放在标记之后（而不是迁移循环里）：万一迁移中途失败，jsonl 还在
    // （数据不丢）；删是幂等的（文件不在就跳过），所以"早就迁过的库"也会删干净。
    await this.#removeLegacyAgentLogs()
  }

  /** 删掉每个 workspace 的 `log/agent.jsonl`（D111：迁移完成后老记录不再有读者）。 */
  async #removeLegacyAgentLogs(): Promise<void> {
    for (const ws of this.#stores.values()) {
      await removeQuietly(ws.collectionPathFor('agent'))
    }
  }

  /**
   * 把老 workspace 级记忆（集合 `memory` 的那份日志）迁进智能体目录
   * （`agents/<id>/memory.jsonl`）（D112，2026-11）。
   *
   * 为什么迁：使用者纠正过——"记忆应该是智能体自己的，不是智能体之间也共享"。
   * 老存储按 workspace 存（记录里有 `agentId` 字段），于是**删智能体不删记忆**
   * （deleteAgent 只删目录，记忆留在 workspace 日志里变成孤儿）。迁进目录之后，
   * "记忆跟着智能体走"才成立：删智能体连目录一起删、记忆一起没。
   *
   * ══════════════════════════════════════════════════════════════════
   * 幂等与边界
   * ══════════════════════════════════════════════════════════════════
   * · 判据：**只要还有一个 workspace 的老文件在**就执行（新数据目录根本没有
   *   老文件 ⇒ 跳过）。不写标记——老文件本身被删掉，就是"迁过了"的证据。
   * · 孤儿（`agentId` 没有对应目录 = 智能体已删）：**丢弃**，它的记忆本来
   *   也没有归属；记进返回值的 `dropped`，启动日志能看到。
   * · 迁移完成后**删掉老文件**（与 `agent.jsonl` 同一个决定：已无读者）。
   */
  async #migrateMemoryToAgentDirs(): Promise<{ dropped: number }> {
    let hasLegacy = false
    for (const ws of this.#stores.values()) {
      if (await exists(ws.collectionPathFor('memory'))) {
        hasLegacy = true
        break
      }
    }
    if (!hasLegacy) return { dropped: 0 }

    let dropped = 0
    await this.#agentsMutex.run(async () => {
      for (const ws of this.#stores.values()) {
        const legacyPath = ws.collectionPathFor('memory')
        if (!(await exists(legacyPath))) continue
        const legacy = new JsonlLog<MemoryEntry & { id: string }>(legacyPath, { fsync: false })
        await legacy.open()
        for (const entry of legacy.all() as unknown as MemoryEntry[]) {
          // D231：判"这个智能体还在不在"要看索引（目录名不再是 id），miss 会重扫一次
          if ((await this.#dirNameOf(entry.agentId)) === null) {
            dropped += 1
            continue
          }
          const log = await this.#memoryLog(entry.agentId)
          await log.put(entry)
        }
      }
    })
    for (const ws of this.#stores.values()) {
      await removeQuietly(ws.collectionPathFor('memory'))
    }
    if (dropped > 0) {
      this.#onInfo(
        `记忆目录化迁移完成：${dropped} 条孤儿记忆被丢弃（它们的智能体已经删了——` +
          `记忆跟着智能体走，没有归属就不留）。老 log/memory.jsonl 已删。`,
      )
    }
    return { dropped }
  }

  /**
   * 把**老记录**里的技能内容落到磁盘（`<skillsRoot>/<slug>/`），并把记录重写成
   * 只留索引。
   *
   * 为什么在 `open()` 里做、而不是懒迁移：迁移是**一次性的**，且幂等——
   * 重写后记录里没有正文，下次 `open()` 直接跳过。放在启动时做，读路径
   * （`listSkills` 等）就保持**无副作用**，不用一边读一边往磁盘写东西。
   *
   * ★ 2026-10：**不再有例外**。早前 `localdir:` 那类（从 `~/.claude/skills`
   *   读进来的技能）跳过迁移，理由是内容另有出处、且对账要拿记录里的正文比对。
   *   本地技能目录改成"显式安装"之后这条理由没了——所有带正文的老记录一律落盘。
   */
  async #migrateSkillsToDisk(): Promise<void> {
    for (const ws of this.#stores.values()) {
      for (const rec of ws.skill().all()) {
        if (typeof rec.body !== 'string' || rec.body === '') continue // 已经是索引记录
        await writeSkillFiles(this.#skillsRoot, rec)
        await ws.mutex.run(() => ws.skill().put(toIndexRecord(rec)))
      }
    }
  }

  /**
   * 缺少已读游标的是未读功能上线前的历史记录；按 `null` 解释会让所有历史对话在重启后变成未读。
   * 这里只补缺失的键，显式 `null` 或轮次 id 都保持原样，避免清掉真实未读。
   */
  async #migrateConversationSeenBaseline(): Promise<number> {
    let initialized = 0
    for (const ws of this.#stores.values()) {
      const missing = ws
        .conversation()
        .all()
        .filter(
          (conversation) =>
            !Object.prototype.hasOwnProperty.call(conversation, 'lastSeenTerminalTurnId'),
        )
      if (missing.length === 0) continue
      const summaries = new Map(
        (await this.listConversationRunSummaries(ws.workspaceId)).map((summary) => [
          summary.conversationId,
          summary,
        ]),
      )
      for (const conversation of missing) {
        await this.updateConversation(conversation.id, {
          lastSeenTerminalTurnId: summaries.get(conversation.id)?.latestTerminalTurnId ?? null,
        })
        initialized += 1
      }
    }
    return initialized
  }

  /**
   * 缺少结果游标的是工作台功能上线前的历史任务；加载时按「最新 completed execute run」
   * 写入基线，避免一升级就把所有历史结果标成未读。只初始化三个字段全缺的记录。
   */
  async #migrateIssueResultBaseline(): Promise<number> {
    let initialized = 0
    for (const ws of this.#stores.values()) {
      const runs = ws.run().all()
      for (const issue of ws.issue().all()) {
        const hasSeen = Object.prototype.hasOwnProperty.call(issue, 'lastSeenExecuteRunId')
        const hasConfirmed = Object.prototype.hasOwnProperty.call(issue, 'confirmedExecuteRunId')
        const hasConfirmedAt = Object.prototype.hasOwnProperty.call(issue, 'confirmedAt')
        if (hasSeen || hasConfirmed || hasConfirmedAt) continue
        const latest = latestCompletedExecuteRunForIssue(
          issue.id,
          runs.filter((run) => run.workspaceId === issue.workspaceId),
        )
        await ws.issue().patch(issue.id, {
          lastSeenExecuteRunId: latest?.id ?? null,
          confirmedExecuteRunId: latest?.id ?? null,
          confirmedAt: latest ? (latest.finishedAt ?? issue.updatedAt) : null,
        })
        initialized += 1
      }
    }
    return initialized
  }

  /**
   * 把一条记录回读成完整的 `Skill`（把正文与支持文件补齐）。
   *
   * 规则**纯机械**，不看来源：
   *   · 记录里**有正文** ⇒ 用它（只可能是还没迁移的老记录）；
   *   · 没有 ⇒ 从 `<skillsRoot>/<slug>/` 读回（**磁盘为准**）。
   *
   * 盘上找不到（使用者手删了目录）⇒ 正文空。由注入侧的空正文守卫
   * （`agent-core` 的 `writeSkill`）把它变成一次**响亮的失败**，而不是
   * 静默写一个空 `SKILL.md` 出去。
   */
  async #hydrate(raw: Skill & { id: string }): Promise<Skill> {
    const rec = cleanSkillRecord(raw)
    if (typeof rec.body === 'string' && rec.body !== '') return rec
    const content = await readSkillContent(this.#rootFor(rec.source), rec.name)
    if (content === null) return { ...rec, body: '' }
    return {
      ...rec,
      body: content.body,
      ...(Object.keys(content.files).length > 0 ? { files: content.files } : {}),
      // ★ 磁盘上的可执行位读回来（见 `SkillContent.executable`）：不带上它，
      //   `chmod +x` 过的脚本注入到工作目录又会变回 644。
      ...(content.executable.length > 0 ? { executable: content.executable } : {}),
    }
  }

  /**
   * 技能落点按来源分流（D80）：`mine` → 提炼根（skills-mine，git 化），
   * 其余（`local`/`remote`）→ 安装根。
   */
  #rootFor(source: string): string {
    return source === 'mine' ? this.#mineRoot : this.#skillsRoot
  }

  async formatVersion(): Promise<number> {
    return this.#meta.formatVersion
  }

  /** 功能数据根（`<dataDir>/db`）：集合、每 run 的 result.json、blobs 与登记表。 */
  #dbRoot(): string {
    return join(this.#dataDir, 'db')
  }

  /** 日志根（`<dataDir>/logs`）：消息流与审计。整个删掉**不影响功能**。 */
  #logsRoot(): string {
    return join(this.#dataDir, 'logs')
  }

  async #ws(workspaceId: WorkspaceId): Promise<WorkspaceStore> {
    const key = workspaceId as string
    let ws = this.#stores.get(key)
    if (!ws) {
      ws = new WorkspaceStore(
        join(this.#dbRoot(), 'workspaces', key),
        workspaceId,
        this.#fsync,
        join(this.#logsRoot(), 'workspaces', key),
      )
      await ws.open()
      this.#stores.set(key, ws)
    }
    return ws
  }

  // ── Workspace 与 Device ──

  async getWorkspace(id: WorkspaceId): Promise<Workspace | null> {
    return this.#workspaces.get(String(id)) ?? null
  }

  async insertWorkspace(ws: Workspace): Promise<void> {
    await this.#mutex.run(async () => {
      this.#workspaces.set(String(ws.id), ws)
      await this.#saveWorkspaces()
    })
  }

  async getDevice(): Promise<Device | null> {
    return readJsonOrNull<Device>(join(this.#dataDir, 'device.json'))
  }

  async upsertDevice(device: Device): Promise<void> {
    await this.#device.run(() =>
      atomicWrite(join(this.#dataDir, 'device.json'), JSON.stringify(device, null, 2)),
    )
  }

  // ── Agent（D111：一个智能体 = 一个目录；D231：目录名 = 名字的 slug）──

  /**
   * 重建 `id → 目录名` 索引（`readdir` + 读每个 `agent.json`）。
   *
   * ⚠️ **磁盘是真相**：这里不做任何"按名字重算目录名"的事——目录名是什么就是什么
   *   （否则"有人手改了目录名"会被悄悄改回去，而你根本不知道发生过）。
   *   名字与目录名不一致的情况由**对账**报出来（只报不改）。
   */
  async #refreshAgentDirIndex(): Promise<void> {
    this.#agentDirOfId.clear()
    for (const { dirName, agent } of await listAgentDirs(this.#dataDir)) {
      this.#agentDirOfId.set(String(agent.id), dirName)
    }
  }

  /**
   * **对账：目录名该是名字的 slug**（D232）。
   *
   * ⚠️ **只报不改**：改名目录会影响"正在跑的 agent 的工作路径"（`Run.workDir` 与
   *   正在写的技能文件都在里面），开库时擅自搬动风险大于收益。发现不一致就点名，
   *   下次这个智能体被保存时 `insertAgent` 会顺手把目录搬到正确的名字上。
   *
   * 允许唯一性后缀（`写作员-2`），见 `agentDirNameMatches`——否则"slug 撞过名的
   * 那一条"会每次启动都报一遍假警报。
   */
  async #reconcileAgentDirNames(): Promise<void> {
    const bad: string[] = []
    for (const dirName of this.#agentDirOfId.values()) {
      const agent = await readAgentDirIn(this.#dataDir, dirName)
      if (agent === null) continue
      if (!agentDirNameMatches(String(agent.name ?? ''), dirName)) {
        bad.push(`${dirName}（名字是「${String(agent.name)}」）`)
      }
    }
    if (bad.length > 0) {
      this.#onInfo(
        `⚠️ 智能体目录名与名字对不上（不自动改，下次保存那条智能体时会把目录搬回去）：${bad.join('、')}`,
      )
    }
  }

  /**
   * `id → 目录名`。**miss 时全量扫一次**再查（自愈路径）。
   *
   * 为什么允许 miss 重扫：目录可能被外部改名/被备份覆盖，而索引是启动时建的缓存。
   * 扫描成本是 O(#智能体) 次小文件读（今天 11 个），比"数据看不见"便宜得多。
   */
  async #dirNameOf(id: AgentId | string): Promise<string | null> {
    const key = String(id)
    const hit = this.#agentDirOfId.get(key)
    if (hit !== undefined) return hit
    await this.#refreshAgentDirIndex()
    return this.#agentDirOfId.get(key) ?? null
  }

  /**
   * **独有技能目录**（D228 的概念、D231 的解析方式）。
   *
   * `agent` 那一种：`id → 目录名`（索引）→ `agents/<目录名>/skills`
   * `workflow-agent`：交给装配处注入的解析函数（形状归 daemon 的 `workflows-dirs.ts`）
   *
   * @returns 目录；智能体不存在时返回 `null`（读 ⇒ 空列表，写 ⇒ 调用方报错）
   */
  async #exclusiveSkillsDirOf(owner: ExclusiveSkillOwner): Promise<string | null> {
    if (owner.kind === 'agent') {
      const dirName = await this.#dirNameOf(owner.agentId)
      if (dirName === null) return null
      return join(agentDirPath(this.#dataDir, dirName), 'skills')
    }
    if (this.#injectedExclusiveDirOf === null) {
      throw new Error(
        '独有技能目录没配解析函数（`exclusiveSkillsDir`）——' +
          `装配处漏了 ${owner.kind} 那一种来源。别静默当"没有技能"`,
      )
    }
    /*
     * ★ D235：解析函数可以是异步、也可以说"这个人不存在"（`null`）。
     *   编排内建智能体的目录名是名字的 slug，要读一眼 `agent.json` 才知道。
     */
    return await this.#injectedExclusiveDirOf(owner)
  }

  /**
   * subagent 定义目录的解析（D530）：**只有 `agent` 来源**。
   *
   * 编排内建智能体（workflow）没有"包携带文件"的模型——workflow 是代码写死的，
   * 它的智能体目录形状（`workflows/<wid>/agents/<名字>/`）归 daemon 的
   * `workflows-dirs.ts`。这里不静默当"没有"：workflow 智能体一旦走 subagent 端口
   * 就抛错说明，防止"挂了定义却没人读"的死接口。
   */
  async #exclusiveSubagentsDirOf(owner: ExclusiveSkillOwner): Promise<string | null> {
    if (owner.kind !== 'agent') {
      throw new Error(
        '编排内建智能体不支持自带 subagent 定义（D530：subagent 定义只随智能体实体包）——' +
          'workflow 智能体走这个端口等于无声地期望它生效。',
      )
    }
    const dirName = await this.#dirNameOf(owner.agentId)
    if (dirName === null) return null
    return agentExclusiveSubagentsDir(this.#dataDir, dirName)
  }

  /** 当前已占用的目录名（建新目录 / 改名时算唯一名用）。 */
  #takenDirNames(exceptId?: string): Set<string> {
    const taken = new Set<string>()
    for (const [id, dirName] of this.#agentDirOfId) {
      if (exceptId !== undefined && id === exceptId) continue
      taken.add(dirName)
    }
    return taken
  }


  // ⚠️ 两个读方法都要过 `cleanAgent`（**这里是 agent 读取的唯一总闸**）：
  //    agent 整条以 JSON 存，2026-10 撤掉的字段（`reviewerAgentId` / 行动权限那三个）
  //    还留在老记录里，而删 schema 字段**不会**让它们消失——只会让读的人看不见。
  //    摘在这里，"界面拿到的"与"内部链路拿到的"才是同一份干净记录。
  //    （磁盘上那一次的彻底清理见 `apps/daemon/src/agent-legacy-cleanup.ts`。）
  //
  //   `instructions` 恒为 **instructions.md 的内容（组装前正文）**——平台守则的
  //   组装在 daemon 读取端（`effectiveInstructions`），存储层不拼。
  /**
   * 按 **id** 取（D231 起改叫 `getAgentById`）。
   *
   * ★ 为什么拆成两个访问器：`id` 是身份（历史/快照/槽位里存的就是它），
   *   名字是人给的句柄。`getAgent(idOrName)` 那种"猜一下这是哪种"的分派没有定义，
   *   所以两个名字各管一件事。
   */
  async getAgentById(id: AgentId): Promise<Agent | null> {
    const dirName = await this.#dirNameOf(id)
    if (dirName === null) return null
    const found = await readAgentDirIn(this.#dataDir, dirName)
    if (!found) return null
    return cleanAgent(found)
  }

  /**
   * 按 **名字** 取（D231）。
   *
   * 不猜：名字可能撞（老数据里真有重名，D164 之前的记录不受新写入校验约束），
   * 撞了就返回 `ambiguous` 让调用方说话——**静默取第一个**正是 D163 修掉的那个坑。
   */
  async getAgentByName(
    name: string,
  ): Promise<
    | { kind: 'found'; agent: Agent }
    | { kind: 'ambiguous'; agents: Agent[] }
    | { kind: 'none' }
  > {
    const wanted = name.trim()
    if (wanted === '') return { kind: 'none' }
    const hits: Agent[] = []
    for (const { agent } of await listAgentDirs(this.#dataDir)) {
      if (String(agent.name) === wanted) hits.push(cleanAgent(agent))
    }
    if (hits.length === 0) return { kind: 'none' }
    if (hits.length > 1) return { kind: 'ambiguous', agents: hits }
    return { kind: 'found', agent: hits[0]! }
  }

  async listAgents(workspaceId: WorkspaceId): Promise<Agent[]> {
    const all = await listAgentDirs(this.#dataDir)
    return all.filter((x) => x.agent.workspaceId === workspaceId).map((x) => cleanAgent(x.agent))
  }

  // 未经清理的那一份（磁盘上是什么样就是什么样）：只给启动时的老记录清理用——
  // 它要删的正是读时兜底藏起来的那几个键，用 `listAgents` 就永远判不出"需要清"。
  async listAgentsRaw(workspaceId: WorkspaceId): Promise<Agent[]> {
    const all = await listAgentDirs(this.#dataDir)
    return all.filter((x) => x.agent.workspaceId === workspaceId).map((x) => x.agent)
  }

  /**
   * 写一条智能体（**新建与更新同一条路**）。
   *
   * ★★ D232：**名字变了，目录跟着搬**——这是方案 D 唯一的"要同时动两处"的操作。
   *
   *   顺序固定，任何一步失败都不要留下半路状态：
   *     ① 目录名该是什么？`slug(name)`（与别的智能体撞了就用 `-2` / `-3`）；
   *     ② 目录真的改（两步 rename：先 `.tmp-<随机>` 再目标名，大小写不敏感的文件系统也安全）；
   *     ③ 把 `agent.json` / `instructions.md` 写进新目录；
   *     ④ 更新索引。
   *   ③ 失败就**把目录改回去**再抛错——"json 里是新名字、目录还是旧名字"是最难查的那种
   *   半路状态（下一次读到的目录名与名字对不上，而两处看起来都正常）。
   *
   * ⚠️ 目录名是名字的**投影**，不是自由字段：使用者手动改目录名，下一次保存会被改回来
   *   （对账只报不改，见 `#reconcileAgentDirNames`）。
   */
  async insertAgent(agent: Agent): Promise<void> {
    await this.#agentsMutex.run(async () => {
      const id = String(agent.id)
      const current = this.#agentDirOfId.get(id) ?? null
      const wanted = uniqueAgentDirName(String(agent.name ?? id), this.#takenDirNames(id))

      if (current !== null && current === wanted) {
        await writeAgentDir(this.#dataDir, agent, wanted)
        return
      }
      if (current !== null) {
        const from = agentDirPath(this.#dataDir, current)
        const to = agentDirPath(this.#dataDir, wanted)
        const tmp = `${to}.tmp-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
        await rename(from, tmp)
        await rename(tmp, to)
        try {
          await writeAgentDir(this.#dataDir, agent, wanted)
        } catch (err) {
          // 写不进去 ⇒ 把目录搬回去，别留下"目录新、json 旧"的半路状态
          await rename(to, from).catch(() => {})
          throw err
        }
        this.#agentDirOfId.set(id, wanted)
        this.#onInfo(`智能体目录已跟着改名：${current}/ → ${wanted}/（引用一个没动）`)
        return
      }

      await writeAgentDir(this.#dataDir, agent, wanted)
      this.#agentDirOfId.set(id, wanted)
    })
  }

  async deleteAgent(id: AgentId): Promise<boolean> {
    return this.#agentsMutex.run(async () => {
      // D112：记忆住在智能体目录里，删智能体连目录一起删（记忆随之消失）。
      // ⚠️ 先关掉并丢弃缓存的日志——否则句柄还开着已删除的文件，下一次
      //    `#memoryLog` 拿到旧对象会把记忆写回一个不存在的目录。
      const log = this.#memoryLogs.get(id as string)
      if (log) {
        await log.close()
        this.#memoryLogs.delete(id as string)
      }
      const dirName = await this.#dirNameOf(id)
      if (dirName === null) return false
      const had = await removeAgentDirIn(this.#dataDir, dirName)
      this.#agentDirOfId.delete(String(id))
      return had
    })
  }

  // ── 独有技能（D111 文件资产；D228 起按**来源**定位，不按 agentId）──

  // 两类技能的分界（设计定稿 `docs/design/agent-directory.md` §4）：
  //   · **独有** = 跟着某个实体目录走的文件——不进技能库、不进技能页、不可卸载，
  //     删掉那个实体就连文件一起删。这里四个方法管的就是它们。
  //   · **共享** = 技能库里的资产，用 `skillIds` 引用（下面 `Skill` 一节）。
  //
  // ★ D228：参数从 `agentId` 换成 `ExclusiveSkillOwner`——目录由 `#exclusiveDirOf`
  //   解析（`agent` 那一种的路径归 `agent-dirs.ts`，`workflow-agent` 的由 daemon 注入）。
  //   四个方法因此对"账号智能体"和"编排内建智能体"是**同一份实现**。

  /** 列出这个来源的独有技能（名字 + 正文）。 */
  async listExclusiveSkills(
    owner: ExclusiveSkillOwner,
  ): Promise<Array<{ name: string; body: string; files: Record<string, string>; executable: string[] }>> {
    const dir = await this.#exclusiveSkillsDirOf(owner)
    if (dir === null) return [] // 智能体不存在 ⇒ 没有独有技能（读不该抛）
    return listExclusiveSkillBodiesIn(dir)
  }

  /**
   * ★ D335：只要名字（列表页数数用）——**不读正文与支持文件**。
   *   用 `listExclusiveSkills` 数会把 `distilly` 那 73 个文件全读一遍，只为得到一个数字。
   */
  async listExclusiveSkillNames(owner: ExclusiveSkillOwner): Promise<string[]> {
    const dir = await this.#exclusiveSkillsDirOf(owner)
    if (dir === null) return []
    return listExclusiveSkillNamesIn(dir)
  }

  async getExclusiveSkill(owner: ExclusiveSkillOwner, name: string): Promise<string | null> {
    const dir = await this.#exclusiveSkillsDirOf(owner)
    if (dir === null) return null
    return getExclusiveSkillBodyIn(dir, name)
  }

  async writeExclusiveSkill(
    owner: ExclusiveSkillOwner,
    name: string,
    body: string,
    files: Record<string, string> = {},
    executable: string[] = [],
  ): Promise<void> {
    const dir = await this.#exclusiveSkillsDirOf(owner)
    // 写要抛：往一个不存在的智能体写技能，只会造出一个没有 agent.json 的孤儿目录
    if (dir === null) throw new Error(`智能体不存在，不能给它写独有技能：${owner.kind === 'agent' ? owner.agentId : owner.workflowId}`)
    await this.#agentsMutex.run(() => writeExclusiveSkillBodyIn(dir, name, body, files, executable))
  }

  async removeExclusiveSkill(owner: ExclusiveSkillOwner, name: string): Promise<boolean> {
    const dir = await this.#exclusiveSkillsDirOf(owner)
    if (dir === null) return false
    return this.#agentsMutex.run(() => removeExclusiveSkillBodyIn(dir, name))
  }

  /* ── 智能体自带 subagent 定义（D530，见 agent-dirs.ts 那个 D530 注释块）──
   *
   * 与独有技能同一份"owner → 目录"解析纪律（#exclusiveSubagentsDirOf），但
   * **只有 `agent` 来源**：编排内建智能体（workflow）没有"包携带文件"的模型
   * （workflow 是代码写死的），来源没配解析函数就抛错说明——不静默当"没有"。
   */

  async listExclusiveSubagentNames(owner: ExclusiveSkillOwner): Promise<string[]> {
    const dir = await this.#exclusiveSubagentsDirOf(owner)
    if (dir === null) return [] // 智能体不存在 ⇒ 没有自带 subagent（读不该抛）
    return listExclusiveSubagentNamesIn(dir)
  }

  async getExclusiveSubagent(owner: ExclusiveSkillOwner, fileName: string): Promise<string | null> {
    const dir = await this.#exclusiveSubagentsDirOf(owner)
    if (dir === null) return null
    return getExclusiveSubagentIn(dir, fileName)
  }

  async writeExclusiveSubagent(
    owner: ExclusiveSkillOwner,
    fileName: string,
    content: string,
  ): Promise<void> {
    const dir = await this.#exclusiveSubagentsDirOf(owner)
    // 写要抛：往一个不存在的智能体写定义，只会造出一个没有 agent.json 的孤儿目录
    if (dir === null) throw new Error(`智能体不存在，不能给它写 subagent 定义：${owner.kind === 'agent' ? owner.agentId : owner.workflowId}`)
    await this.#agentsMutex.run(() => writeExclusiveSubagentIn(dir, fileName, content))
  }

  async removeExclusiveSubagent(owner: ExclusiveSkillOwner, fileName: string): Promise<boolean> {
    const dir = await this.#exclusiveSubagentsDirOf(owner)
    if (dir === null) return false
    return this.#agentsMutex.run(() => removeExclusiveSubagentIn(dir, fileName))
  }

  /*
   * ⚠️ 2026-11（S3）：这里原来是智能体组那六个方法（`getGroup` / `listGroups` /
   *   `listGroupsByAgent` / `insertGroup` / `updateGroup` / `deleteGroup`）。组退场
   *   ⇒ 端口上没有了，实现一并删。磁盘上 `log/group.jsonl` 原样留着，没有读它。
   */

  // ── Agent memory（分批第 240 批；D112 起落在智能体目录里）──

  /**
   * `agents/<id>/memory.jsonl` 的懒缓存（每个智能体一份）。
   *
   * ⚠️ 不校验 `agentDirExists`：调用方（daemon 路由）在进 store 之前已经 `getAgent`
   *    确认过智能体存在；这里只负责"这份日志在不在缓存、在就开、开了就复用"。
   *    删智能体（`deleteAgent`）会关掉并丢弃缓存——不写回一个已删除的目录。
   */
  async #memoryLog(agentId: AgentId): Promise<JsonlLog<MemoryEntry & { id: string }>> {
    const key = agentId as string
    let log = this.#memoryLogs.get(key)
    if (!log) {
      /*
       * ★ D231：记忆住在**智能体目录里**，所以路径要按"目录名"拼，不是 id
       *    （目录名 = 名字的 slug）。索引 miss 时重扫一次——记忆写进错地方
       *    是最难查的那种错（它不报错，只是"记了但找不到"）。
       */
      const dirName = await this.#dirNameOf(agentId)
      if (dirName === null) throw new Error(`智能体不存在，不能读写它的记忆：${key}`)
      log = new JsonlLog<MemoryEntry & { id: string }>(
        join(agentDirPath(this.#dataDir, dirName), 'memory.jsonl'),
        { fsync: this.#fsync },
      )
      await log.open()
      this.#memoryLogs.set(key, log)
    }
    return log
  }

  async listMemoryEntries(
    workspaceId: WorkspaceId,
    agentId?: AgentId,
  ): Promise<MemoryEntry[]> {
    const out: MemoryEntry[] = []
    if (agentId !== undefined) {
      /*
       * ⚠️ D231：智能体可能已经被删（目录没了）。**读**这条路要返回空、不抛——
       *   删完智能体再问"它的记忆"是正常调用（界面刚删完还会重画一次），
       *   而"抛错"会让一个已经正确的操作看起来失败了。
       */
      if ((await this.#dirNameOf(agentId)) === null) return []
      const all = (await this.#memoryLog(agentId)).all() as unknown as MemoryEntry[]
      out.push(...all)
    } else {
      // 不给 agentId = 跨所有智能体目录汇总（列表页的 `memoryCount` 用）。
      // 这是唯一"全部"的调用点，逐目录读是合理的（agent 数量少）。
      for (const { agent } of await listAgentDirs(this.#dataDir)) {
        const all = (await this.#memoryLog(agent.id)).all() as unknown as MemoryEntry[]
        out.push(...all)
      }
    }
    // 过滤在**调用方**的口径上做（这里只负责"这个 workspace 的"/"这个 agent 的"），
    // 已删除的照原样返回——历史是可查的事实。
    return out
      .filter((e) => e.workspaceId === workspaceId)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  async insertMemoryEntry(entry: MemoryEntry): Promise<void> {
    await this.#agentsMutex.run(async () => {
      const log = await this.#memoryLog(entry.agentId)
      await log.put(entry as MemoryEntry & { id: string })
    })
  }

  async updateMemoryEntry(entry: MemoryEntry): Promise<boolean> {
    return this.#agentsMutex.run(async () => {
      const log = await this.#memoryLog(entry.agentId)
      const existing = log.get(entry.id)
      if (!existing) return false
      await log.put(entry as MemoryEntry & { id: string })
      return true
    })
  }

  // ── Skill ──

  async getSkill(id: SkillId): Promise<Skill | null> {
    for (const ws of this.#stores.values()) {
      const found = ws.skill().get(id)
      if (found) return this.#hydrate(found)
    }
    return null
  }

  async listSkills(workspaceId: WorkspaceId): Promise<Skill[]> {
    const ws = await this.#ws(workspaceId)
    return Promise.all(ws.skill().all().map((rec) => this.#hydrate(rec)))
  }

  async listSkillsByIds(ids: readonly SkillId[]): Promise<Skill[]> {
    const wanted = new Set<string>(ids)
    const out: Skill[] = []
    for (const ws of this.#stores.values()) {
      for (const rec of ws.skill().all()) {
        if (wanted.has(rec.id)) out.push(await this.#hydrate(rec))
      }
    }
    return out
  }

  async insertSkill(skill: Skill): Promise<void> {
    const ws = await this.#ws(skill.workspaceId)
    // ★ 先写文件、再写记录。崩在两步之间时两种残留的方向完全不同：
    //   - **先写文件**：残留是"盘上有目录、记录里没有" ⇒ 界面上不可见
    //     （列表来自记录），下次装同名会覆盖它——最轻；
    //   - 反过来：残留是"记录在、内容不在" ⇒ 一条**可见的坏技能**。
    // 落点按来源分流（D80）：`mine` 进提炼根（git 化），其余进安装根。
    await writeSkillFiles(this.#rootFor(skill.source), skill)
    await ws.mutex.run(() => ws.skill().put(toIndexRecord(skill)))
  }

  async deleteSkill(id: SkillId): Promise<boolean> {
    // skill 没有 workspaceId 参数 ⇒ 只能逐个 workspace 找（当前只有一个，
    // 但**别假设这一点**：找不删的代价只是多几次读）
    for (const wsId of await this.listWorkspaceIds()) {
      const ws = await this.#ws(wsId)
      const rec = ws.skill().get(id)
      if (!rec) continue
      const removed = await ws.mutex.run(() => ws.skill().del(id))
      // 记录真删掉了才动磁盘（落点同样按来源分流）
      if (removed) {
        await removeSkillFiles(this.#rootFor(rec.source), cleanSkillRecord(rec as Skill & { id: string }).name)
      }
      return removed
    }
    return false
  }

  /*
   * ⚠️ 2026-11（D123）：这里原来是**工具包**那一组实现（getTool / listTools /
   *   listToolsByIds / getToolBySlug / insertTool / deleteTool）与它的 `tool()` 日志。
   *   端口先删、这里跟着删——存储层只实现端口要的东西，端口没了就是死代码。
   */


  // ── Issue 与 Comment ──

  async getIssue(id: IssueId): Promise<Issue | null> {
    for (const ws of this.#stores.values()) {
      const found = ws.issue().get(id)
      if (found) return found
    }
    return null
  }

  async listIssues(q: IssueQuery): Promise<Page<Issue>> {
    const ws = await this.#ws(q.workspaceId)
    let items = ws.issue().all()
    if (q.status?.length) {
      const wanted = new Set<string>(q.status)
      items = items.filter((i) => wanted.has(i.status))
    }
    if (q.assigneeId) items = items.filter((i) => i.assignee?.id === q.assigneeId)
    if (q.search) {
      const needle = q.search.toLowerCase()
      items = items.filter(
        (i) =>
          i.title.toLowerCase().includes(needle) ||
          i.description.toLowerCase().includes(needle),
      )
    }
    return paginate(items, q)
  }

  async insertIssue(issue: Issue): Promise<void> {
    const ws = await this.#ws(issue.workspaceId)
    await ws.mutex.run(() => ws.issue().put(issue))
  }

  async transitionIssue(
    id: IssueId,
    expect: Issue['status'],
    next: Issue['status'],
    patch: Partial<Pick<Issue, 'assignee' | 'labels' | 'priority' | 'title' | 'description'>> = {},
  ): Promise<boolean> {
    for (const ws of this.#stores.values()) {
      const current = ws.issue().get(id)
      if (!current) continue
      return ws.mutex.run(async () => {
        const fresh = ws.issue().get(id)
        if (!fresh || fresh.status !== expect) return false
        await ws
          .issue()
          .patch(id, { ...pruneUndefined(patch), status: next, updatedAt: Date.now() })
        return true
      })
    }
    return false
  }

  async markIssueResultViewed(id: IssueId, runId: RunId): Promise<Issue | null> {
    return this.#updateIssueResultCursor(id, runId, 'viewed', 0)
  }

  async confirmIssueResult(
    id: IssueId,
    runId: RunId,
    confirmedAt: number,
  ): Promise<Issue | null> {
    return this.#updateIssueResultCursor(id, runId, 'confirm', confirmedAt)
  }

  async #updateIssueResultCursor(
    id: IssueId,
    runId: RunId,
    action: IssueResultAction,
    confirmedAt: number,
  ): Promise<Issue | null> {
    for (const ws of this.#stores.values()) {
      if (!ws.issue().get(id)) continue
      return ws.mutex.run(async () => {
        const current = ws.issue().get(id)
        if (!current) return null
        const patch = nextIssueResultCursor(
          current,
          ws.run().all(),
          runId,
          action,
          confirmedAt,
        )
        if (!patch) return null
        const unchanged =
          current.lastSeenExecuteRunId === patch.lastSeenExecuteRunId &&
          current.confirmedExecuteRunId === patch.confirmedExecuteRunId &&
          current.confirmedAt === patch.confirmedAt
        if (!unchanged) await ws.issue().patch(id, patch)
        return unchanged ? current : { ...current, ...patch }
      })
    }
    return null
  }

  async listComments(issueId: IssueId): Promise<Comment[]> {
    const out: Comment[] = []
    for (const ws of this.#stores.values()) {
      for (const c of ws.comment().all()) if (c.issueId === issueId) out.push(c)
    }
    return out.sort((a, b) => a.createdAt - b.createdAt)
  }

  async insertComment(comment: Comment): Promise<void> {
    const ws = await this.#ws(comment.workspaceId)
    await ws.mutex.run(() => ws.comment().put(comment))
  }

  // ── Conversation 与 ChatTurn（聊天）──

  async getConversation(id: ConversationId): Promise<Conversation | null> {
    for (const ws of this.#stores.values()) {
      const found = ws.conversation().get(id)
      if (found) return found
    }
    return null
  }

  async listConversations(workspaceId: WorkspaceId): Promise<Conversation[]> {
    const all = (await this.#ws(workspaceId)).conversation().all()
    /**
     * ★ 排序：置顶项排最前，其余最近说过话的排最前。
     *
     * · 置顶项之间按 `pinnedAt` 倒序（最近置顶的在前）；
     * · 其余按 `lastTurnAt ?? createdAt` 倒序，**不用 `updatedAt`**：改个标题不该把
     *   一个对话顶到最前面（那会让"我刚聊过的那个"随时被一次改名挤走）。
     *
     * ⚠️ 同键时用 id 兜底：两个对话可能是同一毫秒建的，不兜底排序就不稳定，
     *    列表顺序会随读到的顺序变——而顺序变了，使用者会以为顺序有含义。
     */
    return [...all].sort((a, b) => {
      const pa = a.pinnedAt ?? null
      const pb = b.pinnedAt ?? null
      if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1
      if (pa !== null && pb !== null && pa !== pb) return pb - pa
      const ka = a.lastTurnAt ?? a.createdAt
      const kb = b.lastTurnAt ?? b.createdAt
      if (ka !== kb) return kb - ka
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
    })
  }

  async listConversationRunSummaries(
    workspaceId: WorkspaceId,
  ): Promise<ConversationRunSummary[]> {
    const ws = await this.#ws(workspaceId)
    return [...ws.conversationRunSummaries()]
  }

  async insertConversation(conversation: Conversation): Promise<void> {
    const ws = await this.#ws(conversation.workspaceId)
    const stored =
      conversation.lastSeenTerminalTurnId === undefined
        ? { ...conversation, lastSeenTerminalTurnId: null }
        : conversation
    await ws.mutex.run(() => ws.conversation().put(stored))
  }

  async updateConversation(
    id: ConversationId,
    patch: Partial<
      Pick<
        Conversation,
        | 'title'
        | 'workDir'
        | 'updatedAt'
        | 'lastTurnAt'
        | 'lastSeenTerminalTurnId'
        | 'pinnedAt'
        | 'turnCount'
        | 'externalPaths'
        | 'collaboration'
      >
    >,
  ): Promise<Conversation | null> {
    for (const ws of this.#stores.values()) {
      const cur = ws.conversation().get(id)
      if (!cur) continue
      const next = { ...cur, ...patch } as Conversation & { id: string }
      await ws.mutex.run(() => ws.conversation().put(next))
      return next
    }
    return null
  }

  async listChatTurns(conversationId: ConversationId): Promise<ChatTurn[]> {
    for (const ws of this.#stores.values()) {
      const turns = ws.chatTurnsFor(conversationId)
      if (turns.length > 0) return [...turns]
    }
    return []
  }

  async insertChatTurn(turn: ChatTurn): Promise<void> {
    const ws = await this.#ws(turn.workspaceId)
    await ws.mutex.run(() => ws.chatTurn().put(turn))
    ws.invalidateChatTurnQueries()
  }

  async lastChatTurnWithRun(conversationId: ConversationId): Promise<ChatTurn | null> {
    const ws = [...this.#stores.values()].find((candidate) =>
      candidate.conversation().has(conversationId),
    )
    const turns = ws?.chatTurnsFor(conversationId) ?? []
    // 从后往前走：最后一轮可能因为没抢到并发槽位而没有 run（那是合法状态），
    // 此时"上一轮是谁"要往回再找一条——否则聊天会莫名其妙丢掉上文。
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i]!
      if (t.runId) return t
    }
    return null
  }

  async deleteConversation(id: ConversationId): Promise<boolean> {
    for (const ws of this.#stores.values()) {
      const cur = ws.conversation().get(id)
      if (!cur) continue
      await ws.mutex.run(async () => {
        // ★ 先删轮次再删对话。反过来的话，中途失败会留下一堆**指向不存在对话**
        //   的轮次——而那种记录没有任何入口能看见（列表按对话走），
        //   却会在下次"我到底说了什么"的时候对不上。
        for (const t of [...ws.chatTurnsFor(id)]) await ws.chatTurn().del(t.id)
        ws.invalidateChatTurnQueries()
        await ws.conversation().del(id)
      })
      return true
    }
    return false
  }

  // ── Team ──

  async getTeamState(id: TeamId): Promise<TeamState | null> {
    for (const ws of this.#stores.values()) {
      const state = ws.team().get(id)
      if (state) return state
    }
    return null
  }

  async listTeamStates(workspaceId: WorkspaceId): Promise<TeamState[]> {
    const ws = await this.#ws(workspaceId)
    return [...ws.team().all()]
  }

  async insertTeamState(state: TeamState): Promise<void> {
    const ws = await this.#ws(state.workspaceId)
    await ws.mutex.run(() => ws.team().put(state))
  }

  async updateTeamState(
    id: TeamId,
    expectedRevision: number,
    next: TeamState,
  ): Promise<boolean> {
    const ws = await this.#ws(next.workspaceId)
    return ws.mutex.run(async () => {
      const current = ws.team().get(id)
      if (!current || current.revision !== expectedRevision) return false
      await ws.team().put(next)
      return true
    })
  }

  /**
   * 删掉一条 run 连同它派生的一切。连带范围与理由见端口文档
   * （`Store.deleteRun`）——这里只补一条文件存储特有的：
   * `runs/<runId>/messages.jsonl` 要先关掉缓存里的句柄再删文件。
   */
  async deleteRun(id: RunId): Promise<boolean> {
    for (const ws of this.#stores.values()) {
      const run = ws.run().get(id)
      if (!run) continue
      await ws.mutex.run(() => this.#deleteRunUnlocked(ws, id))
      return true
    }
    return false
  }

  /**
   * deleteRun 的**无锁**实现：调用方必须已持有 `ws.mutex`。
   *
   * 单独拆出来而不是让 `deleteIssue` 直接调 `deleteRun`：`Mutex` 是 promise
   * 队列（**不可重入**），外层锁里再调 `deleteRun`（它自己又拿同一把锁）会让
   * 内层永远排在"外层完成"之后——死锁。同一 workspace 内的所有删除操作
   * 都必须在**同一把锁**里串行完成。
   */
  async #deleteRunUnlocked(ws: WorkspaceStore, id: RunId): Promise<void> {
    // ① 引用这条 run 的对话轮次：那一轮的内容就是 run 的 messages，run 没了
    //    轮次只剩半句话。删掉后重算受影响对话的 `turnCount`（冗余字段，删轮
    //    次后必须同步，否则列表上的轮数就是假的）。
    const affected = new Set<ConversationId>()
    for (const t of ws.chatTurn().all()) {
      if (t.runId === id) {
        affected.add(t.conversationId)
        await ws.chatTurn().del(t.id)
      }
    }
    ws.invalidateChatTurnQueries()
    for (const convId of affected) {
      const conv = ws.conversation().get(convId)
      if (!conv) continue
      const count = ws.chatTurnsFor(convId).length
      await ws.conversation().patch(convId, { turnCount: count, updatedAt: Date.now() })
    }
    /*
     * ② 判决记录（老数据）。
     *
     * ⚠️ 2026-11（D125）：判决退场之后**没有代码再写它**，`'verdict'` 也不在集合
     *   白名单里（`open()` 不再打开那份日志）。于是"删 run 一并清掉它名下的老判决"
     *   这件事**做不到**了——那份日志压根没被打开。
     *
     *   我们选择**不做**：那条老判决指向一条已删的 run，读它的代码（`getVerdict` /
     *   `listVerdictsByRun`）也一起删了，所以没有任何读者会遇到这个悬空引用。
     *   反过来，为它单开一条"读一份没人读的日志"的路径，等于把删除语义绑在一份
     *   死数据上。老库想彻底清掉的话，那是迁移工具的活。
     */
    // ③ artifacts（这条 run 的产物清单）
    for (const a of ws.artifact().all()) {
      if (a.runId === id) await ws.artifact().del(a.id)
    }
    // ④ 消息流文件：先关掉缓存的句柄再删（开着的文件在部分平台上删不掉；
    //    即便当前平台没这个问题，留着缓存里一个指向已删文件的句柄
    //    也会在下次 close 时踩到 ENOENT）。
    await ws.closeMessageLog(id)
    await removeQuietly(ws.messageLogPathOf(id))
    // ⑤ 结果摘要（★ D281：功能数据，与消息流分两棵树，但删 run 时一起清）
    await removeQuietly(ws.runOutcomePath(id))
    // ⑥ run 记录本体
    await ws.run().del(id)
    ws.invalidateRunQueries()
  }

  /**
   * 删掉一条任务（issue）连同挂它名下的一切。连带范围见端口文档
   * （`Store.deleteIssue`）。该 issue 上的每条 run 走 `#deleteRunUnlocked`
   * （同一把 `ws.mutex` 里，不能调公共 `deleteRun`——那个会再拿锁，死锁）。
   *
   * "属于这条 issue"的判据与 server 侧 `runBelongsToIssue` 同一条：顺着
   * subject 链往上找（执行 run 的 subject 是 issue；审核 run 的 subject 是
   * 它审的那条执行 run），最多 3 层——不满足就把审核 run 漏下，删了任务
   * 留下一堆指向已删 run 的孤儿审核记录。
   */
  async deleteIssue(id: IssueId): Promise<boolean> {
    for (const ws of this.#stores.values()) {
      const issue = ws.issue().get(id)
      if (!issue) continue
      await ws.mutex.run(async () => {
        // ★ 先**收集**再删：判定"属于这条 issue"要靠 subject 链（审核 run 的
        //   subject 指向执行 run），若边删边判，执行 run 先消失会让后面审核 run
        //   的链断掉、被当成"不属于"而漏删。
        const toDelete = ws
          .run()
          .all()
          .filter((r) => runBelongsToIssueInLog(ws.run(), r, id))
        for (const r of toDelete) {
          await this.#deleteRunUnlocked(ws, r.id)
        }
        // ② 评论
        for (const c of ws.comment().all()) {
          if (c.issueId === id) await ws.comment().del(c.id)
        }
        // ③ issue 本体
        await ws.issue().del(id)
      })
      return true
    }
    return false
  }

  /*
   * ⚠️ 2026-11（D125）：这里原来是 report 的四个方法（`listReports` /
   *   `findReportByDedupKey` / `getReport` / `insertReport`）。报告摄取退场 ⇒
   *   端口上不再有 report，实现一并删。
   */

  // ── Run ──

  async getRun(id: RunId): Promise<Run | null> {
    for (const ws of this.#stores.values()) {
      const found = ws.run().get(id)
      if (found) return found
    }
    return null
  }

  async listRuns(q: RunQuery): Promise<Page<Run>> {
    const ws = await this.#ws(q.workspaceId)
    const wanted = q.status?.length ? new Set<string>(q.status) : null
    const matches = (run: Run): boolean =>
      (wanted === null || wanted.has(run.status)) && (!q.agentId || run.agentId === q.agentId)
    const limit = q.limit ?? 50
    const items: Run[] = []
    if (q.order === 'desc') {
      for (const run of ws.runsNewestFirst()) {
        if (!matches(run)) continue
        items.push(run)
        if (items.length >= limit) break
      }
      return { items, nextCursor: null }
    }
    for (const run of ws.runsById()) {
      if (q.cursor && run.id <= q.cursor) continue
      if (!matches(run)) continue
      if (items.length === limit) {
        return { items, nextCursor: items[items.length - 1]!.id }
      }
      items.push(run)
    }
    return { items, nextCursor: null }
  }

  async insertRun(run: Run): Promise<void> {
    const ws = await this.#ws(run.workspaceId)
    await ws.mutex.run(() => ws.run().put(run))
    ws.invalidateRunQueries()
  }

  /**
   * ★ CAS 转移。
   *
   * 这一条在文件存储上是"加锁读 → 校验前态 → 追加"，在数据库上就是
   * `UPDATE ... WHERE id = ? AND status = expect`。**语义相同**，所以
   * 领域逻辑不需要知道底下是什么。
   *
   * 这里还会再跑一次状态机校验：不是不信任领域层，而是让"写进一个
   * 非法状态"变成**当场报错**，而不是几天后从数据里发现。
   */
  async transitionRun(
    id: RunId,
    expect: RunStatus,
    next: RunStatus,
    patch: RunPatch = {},
  ): Promise<boolean> {
    for (const ws of this.#stores.values()) {
      if (!ws.run().has(id)) continue
      return ws.mutex.run(async () => {
        const current = ws.run().get(id)
        if (!current) return false
        if (current.status !== expect) return false
        assertRunTransition(expect, next)
        await ws.run().patch(id, { ...pruneUndefined(patch), status: next })
        ws.invalidateRunQueries()
        return true
      })
    }
    return false
  }

  async findRunHoldingWorkDir(workDir: string, excludeRunId?: RunId): Promise<Run | null> {
    for (const ws of this.#stores.values()) {
      for (const r of ws.runsById()) {
        if (r.workDir !== workDir) continue
        if (excludeRunId && r.id === excludeRunId) continue
        if (isActiveRun(r)) return r
      }
    }
    return null
  }

  async findActiveRunForSubjectAgent(subject: SubjectRef, agentId: AgentId): Promise<Run | null> {
    for (const ws of this.#stores.values()) {
      for (const r of ws.runsById()) {
        if (r.agentId !== agentId) continue
        if (r.subject.type !== subject.type || r.subject.id !== subject.id) continue
        if (isActiveRun(r)) return r
      }
    }
    return null
  }

  async appendRunMessage(runId: RunId, message: RunMessage): Promise<void> {
    const ws = await this.#findWorkspaceOfRun(runId)
    const log = await ws.mutex.run(() => ws.messageLogFor(runId))
    await log.append(message)
  }

  async listRunMessages(runId: RunId, since = -1): Promise<RunMessage[]> {
    const ws = await this.#findWorkspaceOfRun(runId)
    const log = await ws.mutex.run(async () => ws.messageLogFor(runId))
    return log.read(since)
  }

  /**
   * ★ D281：这条 run 的**结果摘要**（功能数据）——`db/workspaces/<ws>/runs/<runId>.json`。
   *
   * 与消息流（`logs/…/runs/<runId>.jsonl`）**物理分开**：清日志不会碰到它。
   */
  async writeRunOutcome(runId: RunId, outcome: RunOutcome): Promise<void> {
    const ws = await this.#findWorkspaceOfRun(runId)
    await ws.mutex.run(async () => {
      const path = ws.runOutcomePath(runId)
      await ensureDir(dirname(path))
      await atomicWrite(path, `${JSON.stringify(outcome, null, 2)}\n`)
    })
  }

  async readRunOutcome(runId: RunId): Promise<RunOutcome | null> {
    const ws = await this.#findWorkspaceOfRun(runId)
    return readJsonOrNull<RunOutcome>(ws.runOutcomePath(runId))
  }

  async listRunsNeedingOutcome(
    workspaceId: WorkspaceId,
    limit: number,
    afterRunId?: RunId,
  ): Promise<Run[]> {
    const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
    if (max === 0) return []
    const ws = await this.#ws(workspaceId)
    const names = await ws.runOutcomeNames()
    const candidates: Run[] = []
    const after = afterRunId === undefined ? null : String(afterRunId)

    for (const run of ws.runsById()) {
      if (after !== null && run.id <= after) continue
      if (!isTerminalRunStatus(run.status)) continue
      if (names.has(`${String(run.id)}.json`)) {
        let existing: RunOutcome | null
        try {
          existing = await readJsonOrNull<RunOutcome>(ws.runOutcomePath(run.id))
        } catch {
          // 摘要文件损坏时与原端口读法一致：当作缺失，让启动对账从消息流重建。
          existing = null
        }
        if (existing !== null && typeof existing.toolCount === 'number') continue
      }
      candidates.push(run)
      if (candidates.length >= max) break
    }
    return candidates
  }

  async lastRunMessageSeq(runId: RunId): Promise<number> {
    const ws = await this.#findWorkspaceOfRun(runId)
    const log = await ws.mutex.run(async () => ws.messageLogFor(runId))
    return log.lastSeq
  }

  async #findWorkspaceOfRun(runId: RunId): Promise<WorkspaceStore> {
    for (const ws of this.#stores.values()) {
      if (ws.run().has(runId)) return ws
    }
    throw new Error(`找不到 run ${runId}（消息流必须挂在一个已知 run 上）`)
  }

  /*
   * ⚠️ 2026-11（D125）：这里原来是判决的四个实现（`getVerdict` /
   *   `listVerdictsByRun` / `insertVerdict` / `transitionVerdict`）。判决退场 ⇒
   *   端口上不再有判决，实现一并删。磁盘上 `verdict` 那一节原样留着（`deleteRun`
   *   仍然会清掉某条 run 名下的老记录）。
   */

  /*
   * ⚠️ 2026-11（D123）：这里原来是**动作记录**那一组实现（getAction /
   *   listActionsByVerdict / findActionByIdempotencyKey / insertAction /
   *   transitionAction）与 `action()` 日志、`#idempotency` 内存索引。判决不再触发
   *   动作 ⇒ 这些记录没有任何写入者，端口也已删除，整段删。
   */

  // ── Artifact ──

  async listArtifactsByRun(runId: RunId): Promise<Artifact[]> {
    const out: Artifact[] = []
    for (const ws of this.#stores.values()) {
      for (const a of ws.artifact().all()) if (a.runId === runId) out.push(a)
    }
    return out.sort((a, b) => a.createdAt - b.createdAt)
  }

  async insertArtifact(artifact: Artifact): Promise<void> {
    const ws = await this.#ws(artifact.workspaceId)
    await ws.mutex.run(() => ws.artifact().put(artifact))
  }

  // ── Blob ──

  async putBlob(bytes: Uint8Array): Promise<BlobRef> {
    // blob 是全局的，但按 workspace 分目录存；这里用第一个 workspace，
    // 没有 workspace 时落到根下——内容寻址使得放哪儿都不影响正确性。
    const ws = [...this.#stores.values()][0]
    if (ws) return ws.blobs.put(bytes)
    return new BlobStore(join(this.#dataDir, 'blobs')).put(bytes)
  }

  async getBlob(ref: BlobRef): Promise<Uint8Array | null> {
    for (const ws of this.#stores.values()) {
      const bytes = await ws.blobs.get(ref)
      if (bytes) return bytes
    }
    return new BlobStore(join(this.#dataDir, 'blobs')).get(ref)
  }

  async hasBlob(ref: BlobRef): Promise<boolean> {
    for (const ws of this.#stores.values()) {
      if (await ws.blobs.has(ref)) return true
    }
    return new BlobStore(join(this.#dataDir, 'blobs')).has(ref)
  }

  // ── Audit ──

  async appendAudit(record: AuditRecord): Promise<void> {
    const ws = await this.#ws(record.workspaceId)
    await ws.mutex.run(() => ws.audit().put(record))
  }

  async listAuditsByRun(runId: RunId): Promise<AuditRecord[]> {
    const out: AuditRecord[] = []
    for (const ws of this.#stores.values()) {
      for (const a of ws.audit().all()) if (a.runId === runId) out.push(a)
    }
    return out.sort((a, b) => a.queuedAt - b.queuedAt)
  }

  async listWorkspaceIds(): Promise<WorkspaceId[]> {
    return [...this.#workspaces.values()].map((w) => w.id as WorkspaceId)
  }

  // ── 通知中心 ──

  async appendInboxItem(item: InboxItem): Promise<void> {
    const ws = await this.#ws(item.workspaceId as WorkspaceId)
    await ws.mutex.run(() => ws.inbox().put(item))
  }

  async listInboxItems(q: {
    workspaceId: WorkspaceId
    unreadOnly?: boolean
    limit?: number
  }): Promise<InboxItem[]> {
    const ws = await this.#ws(q.workspaceId)
    let items = ws.inbox().all()
    if (q.unreadOnly ?? true) items = items.filter((i) => !i.read)
    return items
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, q.limit ?? 100)
  }

  async markInboxItemRead(id: string): Promise<boolean> {
    for (const ws of this.#stores.values()) {
      if (!ws.inbox().has(id)) continue
      return ws.mutex.run(() => ws.inbox().patch(id, { read: true }))
    }
    return false
  }

  // ── 额外（不属于端口，供运维使用）──

  /** 压缩全部日志：物化快照并丢弃已合并的增量。 */
  async compact(): Promise<void> {
    await this.#mutex.run(async () => {
      for (const ws of this.#stores.values()) await ws.compact()
    })
  }

  async close(): Promise<void> {
    for (const ws of this.#stores.values()) await ws.close()
    this.#stores.clear()
    if (this.#releaseLock) {
      await this.#releaseLock()
      this.#releaseLock = null
    }
  }
}

/** 便捷打开函数，符合 `StoreOpener` 签名。 */
export async function openFileStore(options: FileStoreOptions): Promise<FileStore> {
  return FileStore.open(options)
}

export { LockHeldError }
export { sha256Hex }
export { removeQuietly }
