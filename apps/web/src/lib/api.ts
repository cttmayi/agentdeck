/**
 * daemon 接口客户端（同源）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么单独一个模块，而不是在每个组件里 fetch
 * ══════════════════════════════════════════════════════════════════
 *
 * 因为这里有三件**必须到处一致**的事，散落开就一定会漂：
 *
 *   - 出错时怎么判断"是网络问题还是业务问题"（前者要提示去启动 daemon，
 *     后者要展示服务端给的原文）；
 *   - 429（并发已满）要**单独**处理，它不是错误，是"稍后再试"；
 *   - 路径拼接与手写 URL 的地方越少越好。
 */
import { renderText, webText } from '@agentdeck/i18n'
import { currentLocale } from './locale.ts'
import type { FileOpenPolicy } from './file-open-policy.ts'

export class ApiError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

/** 并发已满不是失败，是"稍后再试"——单独一个类型，调用方才好分支。 */
export class BusyError extends ApiError {
  constructor(body: unknown) {
    // 取词在这里就定下来（`currentLocale()` 读当下的语言）：库层没有响应式
    // 上下文，而这条消息是"此刻发生了什么"的记录，之后切语言也不该被改写。
    super(renderText(webText, 'err.busy', currentLocale()), 429, body)
    this.name = 'BusyError'
  }
}

export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      headers: { 'content-type': 'application/json' },
      ...init,
    })
  } catch (err) {
    // 连不上本机 daemon 是**最可能**的失败，而且处置与业务错误完全不同：
    // 一个是"去把服务起起来"，一个是"你的输入有问题"。
    // ★ 这条消息**使用者看得到**（toast / 页面上的红字），所以它必须跟着界面语言
    //   走；原始原因（`fetch failed` 之类）是运行时给的话，不翻译，只当作插值。
    const loc = currentLocale()
    const reason = err instanceof Error ? err.message : String(err)
    throw new ApiError(
      renderText(webText, 'err.daemonUnreachable', loc) +
        renderText(webText, 'err.daemonUnreachableReason', loc, { reason }),
      0,
      null,
    )
  }

  const text = await res.text()
  let body: unknown = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      // 服务端返回了非 JSON —— 说明它自己出问题了，把原文带上比吞掉有用
      body = { raw: text.slice(0, 500) }
    }
  }

  if (res.status === 429) throw new BusyError(body)

  if (!res.ok) {
    const message =
      (body as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`
    throw new ApiError(message, res.status, body)
  }
  return body as T
}

/**
 * 页面与组件唯一允许直接调用的同源请求入口。
 *
 * 只收 path，不接 RequestInit：调用方不可能在这里偷偷换上 POST/PUT。真正的写动作
 * 归 `lib/<领域>.ts` 的命令所有——命令负责写完刷新谁；页面只管把结果画出来。
 * 这条边界另由 `agentdeck/web-command-boundary` 的 lint 兜底。
 */
export function readApi<T = unknown>(path: string): Promise<T> {
  return api<T>(path, { method: 'GET' })
}

// ─────────────────────────────────────────────────────────────
// 接口形状（只声明我们真的用到的字段）
// ─────────────────────────────────────────────────────────────

export interface RuntimeView {
  key: string
  command: string
  available: boolean
  cliVersion: string | null
  /** `verified` = 对照过真实程序；`provisional` = 按公开形状推导。 */
  evidence: string
  /** 未验证时：**缺什么证据**（给人看的一句话），已验证时为 null。 */
  evidenceNote: string | null
  sessionState: string
  versionSupport?: {
    status: string
    range: string | null
    verifiedWith: string[]
    message: string
  }
  /**
   * ★ D530：这个 runtime 认哪种 subagent 定义格式（`kind:'files'` + `extension`）
   * 还是没有 subagent 机制（`kind:'none'`）。编辑页据此警告"智能体自带的定义在这个
   * runtime 上用不上"。老 daemon 不带这个键 ⇒ `undefined`，界面按"不知道"处理
   * （没有这个数据就不警告，不能乱喊）。
   */
  subagents?: { kind: 'files'; extension: string } | { kind: 'none' }
}

export interface EnvironmentIssue {
  subject: string
  severity: 'error' | 'warning'
  summary: string
  action: string
}

export interface Identity {
  deviceName: string
  /** 本地接口协议版本（`/api/identity`）。它回答"daemon 是哪一版"。 */
  protocolVersion?: number
  /**
   * ★ D349：调试视图（daemon 带 `--debug` 起来才为 `true`）。
   *
   * 短 id（`#XXXXXXXX`，D289）**只在调试模式下显示**——日常靠名字与时间认东西，
   * 那一格是噪声；而"说一个 id 让你去挖"这条路要留着，所以做成开关而不是删掉。
   * 老 daemon 不带这个键 ⇒ 按关处理（那是产品默认值）。
   */
  debug?: boolean
  currentRuntime?: string
  /** 界面语言（D39）：'zh' | 'en'。页面启动时就要知道，避免先闪一下中文。 */
  locale?: string
  /** D77：claude 的 WebSearch/WebFetch 开关（默认开）。设置页据此渲染那个开关。 */
  webSearchEnabled?: boolean
  /** §10.5 第 ③ 条：审核者能不能**真跑**草稿里的脚本（老数据 ⇒ 开）。 */
  allowReviewerScriptRun?: boolean
  /** 分批第 47 批：新建智能体时预填的「默认工作守则」。缺省 = 平台默认（老 daemon 不带这个键）。 */
  defaultAgentConduct?: string
  /** 文件打开策略。老 daemon 不带这个键 ⇒ 设置页不显示这一组新选项。 */
  fileOpenPolicy?: FileOpenPolicy
  /**
   * ★ 分批第 240 批：**记忆触发词**（全局一份）。聊天页据此判断"哪些开头的句子算要记住"。
   * 老 daemon 不带这个键 ⇒ 前端按"这个功能关着"处理（不猜默认值——那会让老 daemon 上
   * 突然开始往记忆里写东西，而服务端根本不支持）。
   */
  memoryPrefixes?: string[]
  /**
   * 全局 runtime 默认值（2026-10 第 ⑦ 条）：agent 的 `runtimeKey` 写 `'default'` 时用它。
   * **空串 = 跟随侦测**（`currentRuntime` 那个），不是一个具体值。
   */
  defaultRuntimeKey?: string
  /** 程序化触发服务的全局同时运行上限；老 daemon 不带这个键。 */
  triggerMaxConcurrentRuns?: number
  runtimes: RuntimeView[]
  /**
   * daemon 的能力标志（`apps/daemon/src/server.ts` 的 `GET /api/identity`）。
   *
   * ★ 为什么页面必须看它：界面（`apps/web/dist`）与 daemon 是**两份产物**，
   *   而日常做法恰好容易造成版本错位——"重建前端 → 刷新页面"**不带**重启
   *   daemon。这时旧 daemon 会**静默忽略**它不认识的新字段，于是界面上那句
   *   "这一次不自动审核"根本没发生，任务照样被审。页面说的与实际发生的不一致，
   *   而两边都不报错——所以宁可**不给这个选项**，也不给一个可能不生效的。
   */
  capabilities?: string[]
  /**
   * 这一版界面叫什么（构建产物的文件名，例如 `index-h3UWXDfH.js`）。
   *
   * ★ 它是"对称的那一半"：`capabilities` 回答"daemon 是哪一版"，这个回答"界面是
   *   哪一版"。两者不一致时的症状**两边都不报错**——一次真实的误判是"聊天页不
   *   工作、任务页正常"，实际是那个标签页跑着旧前端（没刷新）。
   * `null` = daemon 读不到构建产物（界面没构建）。
   */
  webBuild?: string | null
  /**
   * ★★ D497：**这个产品的版本号**（根 `package.json`，由 `pnpm run release` 维护）。
   *
   * 别与上面两个混：`protocolVersion` 是接口的约定版本，`webBuild` 是前端构建产物名
   * （回答"你刷新过没有"），这个才是"我装的是几点几"。
   * ⚠️ 老 daemon 不带这个键 ⇒ `undefined`，界面按"没有版本号"处理（隐藏那一行），
   *   而不是显示 `vundefined`。
   */
  version?: string | null
  /** 当前检出的提交（前 7 位）。整包分发没有 `.git` ⇒ `null`，那一截不显示。 */
  commit?: string | null
  /** 运行环境预检结果（例如 CLI 自己的状态目录写不进去）。 */
  environment?: { ok: boolean; issues: EnvironmentIssue[] }
  /**
   * ★ 关于页（2026-11）：这一台是怎么搭的——Node 版本 / 平台 / 工作目录 /
   *   数据目录 / 技能目录。由 daemon 下发（界面不猜值）；老 daemon 不带这些键
   *   ⇒ 界面按"未知"处理（隐藏对应行）。
   */
  nodeVersion?: string
  platform?: string
  workDir?: string
  dataDir?: string
  skillsDir?: string
  /**
   * ★ 2026-12（git 部分检出）：本机 git 环境（「关于」页显示）。GitHub 安装
   *   走 git sparse checkout，缺 git 时界面要能说出"GitHub 安装需要它"。
   *   老 daemon 不带这个键 ⇒ 界面隐藏该行。
   */
  git?: { available: boolean; version: string | null }
  /**
   * ★ 分批第 207 批：**起草者应挂的那条技能的 name**（`distilly`）。
   *
   * 智能体页要能说出「distilly（未安装）」——前端不去硬编码 name（两处迟早漂），
   * 由 daemon 给。挂载本身只在 `Agent.skillIds` 上，这个字段只回答"应该挂哪条"。
   */
  drafterSkillName?: string
}

export type IssueSource =
  | { kind: 'schedule'; scheduleId: string; scheduleName: string }
  | { kind: 'directory'; triggerId: string; triggerName: string }
  | { kind: 'webhook'; triggerId: string; triggerName: string }
  | { kind: 'service'; serviceId: string; serviceName: string }
  | { kind: 'workflow'; workflowId: string; workflowName: string }

export interface Issue {
  id: string
  title: string
  description: string
  status: string
  assignee: { type: string; id: string } | null
  labels: string[]
  updatedAt: number
  createdAt: number
  /** 来源（2026-11，任务列表分组与任务卡展示）：记创建任务的触发器或编排；手动为 null。 */
  source: IssueSource | null
  lastSeenExecuteRunId: string | null
  confirmedExecuteRunId: string | null
  confirmedAt: number | null
}

/** 任务工作台的一张卡片：服务端已经把最新执行与短结果算好。 */
export interface TaskWorkbenchItem {
  issue: Issue
  latestExecuteRun: RunSummary | null
  executeRunCount: number
  preview: string | null
}

export interface TaskWorkbenchResponse {
  items: TaskWorkbenchItem[]
}

// ─────────────────────────────────────────────────────────────
// 编排（2026-11，使用者立项："编排用代码控制，节点 = 智能体组"）
//   ⚠️ 立项那句里的"智能体组"已经退场（D126）；现在一个节点 = 一次 `agent('名字')`
//      调用（见 `apps/daemon/src/workflows.ts` 头注释）。
// ─────────────────────────────────────────────────────────────

/** 编排定义（一个有名字的代码脚本）。 */
export interface Workflow {
  id: string
  name: string
  code: string
  source: 'template' | 'manual' | 'ai'
  templateKey: string | null
  inlineAgents: WorkflowInlineAgent[]
  /**
   * ★ D292：**这次运行要不要用户填任务**（服务端解析好的，界面直接用）。
   *
   * 判据在 daemon 的 `resolveTaskInput`（`auto` 扫代码里有没有 `{{task}}`）——界面不自己
   * 再判一遍：两处各判一次，迟早出现"界面藏了输入框、接口却说必填"。
   */
  taskInput?: { mode: 'required' | 'optional' | 'none'; hint: string }
  /**
   * ★ D293：**磁盘上那份显式的 `input` 覆盖**（`workflow.json` 里写的那个）。
   *
   * 与上面 `taskInput`（解析结果）是两件事：`taskInput` 回答"这一次运行到底要不要
   * 任务输入"，`input` 回答"作者显式写了什么"。编辑器要回填的必须是**后者**——
   * 用 `taskInput` 回填的话，选「自动」的那条会被填成推导出来的 `required`，
   * 一保存就把自动推导变成了写死的必填。
   */
  input?: { task?: 'auto' | 'required' | 'optional' | 'none'; hint?: string }
  createdAt: number
  updatedAt: number
}

/**
 * **候选编排**（2026-11，D255）：聊天工作目录 `workflow-draft/<名字>/` 里的那一份，
 * 带平台预检的结果。
 *
 * 界面上它就是聊天里那张卡：名字 / 几个人 / 能不能收 / 哪一条不对。
 * ⚠️ 预检只是**省一次往返**——点「收进编排库」时服务端会重新校验（不信任界面）。
 */
/**
 * ★★ D327：三种候选的"校验问题"是**同一个形状**（原来三份 interface 各抄一遍：
 * `WorkflowCandidateProblem` / `SkillCandidateProblem` / `AgentCandidateProblem`）。
 * 现在只有这一份定义，三个旧名字留作别名——各处的 import 不用改，也不会漂。
 * 为什么值得收：卡片壳（`CandidateCard.svelte`）要收三种候选的 problems，形状不一致
 * 就得在壳里再分一遍支。
 */
export interface CandidateProblem {
  level: 'error' | 'warn'
  message: string
}

export interface ExecCheckItem {
  kind: string
  target: string
  status: 'ok' | 'fail' | 'skipped' | 'note'
  detail: string
}

export type WorkflowCandidateProblem = CandidateProblem

export interface WorkflowCandidateAgent {
  name: string
  /** 指令前两行（卡片上"这个人是谁"）。 */
  instructionsPreview: string
  /** 自己带的技能名。 */
  skills: string[]
}

/**
 * **候选技能**（D324）：聊天工作目录 `skills-draft/<技能名>/` 里的那一份 + 预检结果。
 *
 * 与候选编排 / 候选智能体同一张图纸：生成者写"存储的形状"，人点「收进技能库」才入库。
 */
export type SkillCandidateProblem = CandidateProblem

export interface SkillCandidate {
  /** 子目录名（`draft` 模式入库时传回；`scan` 模式只用于显示）。 */
  dir: string
  /**
   * 相对工作目录的路径（D492）。**扫描可能在不同目录里找到同名技能**，靠它区分；
   * `draft` 模式是 `skills-draft/<dir>`。
   */
  path: string
  /**
   * 技能名（= 入库目录名）。`draft` 模式取目录名；`scan` 模式取 **frontmatter 的 name**。
   */
  name: string
  /** frontmatter 的 `description`（"这技能干什么"；缺省空串）。 */
  description: string
  /** 正文行数。 */
  bodyLines: number
  /** 除 SKILL.md 之外的支持文件（相对路径）。 */
  files: string[]
  problems: SkillCandidateProblem[]
  /** 机械定检里会拦住入库的项；旧版 daemon 可能不带这个字段。 */
  execFailures?: ExecCheckItem[]
  /** 绝对路径（"打开目录"用）。 */
  absDir: string
  /** `scan` 模式：读到了但按规则不入库的东西（`evals/` 这类评测产物）。 */
  excluded?: string[]
}

/** 一次扫描的结果：命中的候选 + 扫了多少（撞上限时如实带回，界面要说清）。 */
/**
 * ★★ D494：**使用指南**（`docs/guide/*.md`，只读）。
 *
 * 正文住在仓库里的 md（单一来源：GitHub 上也能读），界面只做索引与阅读器。
 */
export interface GuideEntry {
  /** 文件名去掉 `.md`（读取时原样传回）。 */
  slug: string
  title: string
  summary: string
}

export interface GuideIndex {
  available: boolean
  /** `available: false` 时的人话（指南目录不在了）。 */
  reason: string
  entries: GuideEntry[]
}

export interface GuideDoc extends GuideEntry {
  /** markdown 原文（界面用自己的渲染器画，不信任 HTML）。 */
  markdown: string
}

/** 指南目录清单。 */
export async function fetchGuideIndex(): Promise<GuideIndex> {
  return api<GuideIndex>('/api/docs')
}

/** 一篇指南。 */
export async function fetchGuideDoc(slug: string): Promise<GuideDoc> {
  return api<GuideDoc>(`/api/docs/${encodeURIComponent(slug)}`)
}

export interface SkillScanResult {
  candidates: SkillCandidate[]
  scanned: { dirs: number; hitLimit: 'depth' | 'dirs' | 'hits' | null }
}

/** **候选智能体**（D256）：聊天工作目录 `agent-draft/<岗位名>/` 里的那一份 + 预检结果。 */
export type AgentCandidateProblem = CandidateProblem

/**
 * ★★ D492：**扫描当前工作目录里的技能**（人点按钮才走这条）。
 *
 * 与对话详情里带下来的 `skillCandidates` 是两件事：那条只读 `skills-draft/`（生成者的
 * 产物），这条读**任意位置**——判据是"目录里有 `SKILL.md`"。只读，不写盘。
 */
export async function scanSkillCandidates(conversationId: string): Promise<SkillScanResult> {
  return api<SkillScanResult>(`/api/conversations/${encodeURIComponent(conversationId)}/skill-scan`)
}

/**
 * ★★ D536：候选技能在**线上**只有这几样（正文与支持文件内容不过网）。
 *
 * 一条从仓库搬来的技能可能带几百 KB 的语料——卡片上一共只用得到「名字 / 描述 /
 * 支持文件几个」，所以服务端发的是 `agentCandidateView()` 收过的形状，入库时它自己
 * 重新读磁盘。这张类型跟着那份形状走（少一样就说明有人在服务端把正文又发出来了）。
 */
export interface AgentCandidateSkillView {
  name: string
  description: string
  /** 支持文件数（卡片上"支持文件 N 个"）。 */
  fileCount: number
}

/**
 * ★★ D536：候选包里**自带的 subagent 定义**（`agent-draft/<名>/agents/<名字>.toml|md`）。
 *
 * 与安装路径（D530）同一形状：codex 读 `.toml`、claude 读 `.md`（run 时注入受管 home 的
 * `agents/`）。卡片只显示文件名——正文在服务端，落库时原样写进 `agents/<id>/agents/`。
 */
export interface AgentCandidateSubagentView {
  fileName: string
}

export interface AgentCandidate {
  /** 子目录名（入库时原样传回）。 */
  dir: string
  name: string
  /** 指令前两行。 */
  instructionsPreview: string
  instructionsChars: number
  runtimeKey: string
  skills: AgentCandidateSkillView[]
  /** ★★ D536：自带 subagent 定义（0 条是常态）。老 daemon 不返回 ⇒ `undefined`。 */
  subagents?: AgentCandidateSubagentView[]
  problems: AgentCandidateProblem[]
  /** 绝对路径（"打开目录"用）。 */
  absDir: string
}

export interface WorkflowCandidate {
  /** 子目录名（入库时原样传回）。 */
  dir: string
  name: string
  summary: string
  agents: WorkflowCandidateAgent[]
  problems: WorkflowCandidateProblem[]
  /** 绝对路径（"打开目录"用）。 */
  absDir: string
  codeLines: number
}

/** 平台管理者生成的一条触发服务候选；安装后固定为停用状态。 */
export interface TriggerCandidate {
  dir: string
  absDir: string
  id: string
  name: string
  version: string
  summary: string
  runtime: 'node' | 'python' | null
  dependencyFile: string | null
  permissions: {
    network: string[]
    secrets: string[]
    filesystem: string
  } | null
  configFieldCount: number
  agentFieldCount: number
  enabled: false
  problems: CandidateProblem[]
}

/**
 * 编排内嵌智能体（只在编排里有效，不占智能体页——D234 落成 `workflows/<id>/agents/<名字>/`）。
 *
 * 与账号智能体同一副形状：`id` 是身份（run 引用它）、目录名是名字的 name（改名跟着搬）、
 * 指令在 `instructions.md` 里、技能用 `skillIds` 引用技能库。
 */
export interface WorkflowInlineAgent {
  id: string
  name: string
  instructions?: string
  skillIds?: string[]
  /** ★ D241：用哪个 CLI（`'default'` = 跟随工作区默认）。与账号智能体的语义一致。 */
  runtimeKey?: string
  createdAt?: number
  updatedAt?: number
  /** @deprecated 审核时代的遗留键，D234 起不再有；留着是为了老响应不炸。 */
  role?: 'executor' | 'reviewer' | 'executor-no-review'
  /** @deprecated 同上（runtime 跟随工作区默认）。 */
  model?: string | null
  reviewStandard: string | null
}

/** 固定模板骨架（UI「从模板」入口的数据源）。 */
export interface WorkflowTemplate {
  key: string
  name: string
  code: string
}

/** 编排运行里的一步（一次"组跑" / 一个 gate 站）。 */
export interface WorkflowStep {
  seq: number
  /*
   * ⚠️ `'aggregate'` **保留**：当前引擎的五个原语不产出它（flow / parallel / loop /
   *   route / gate），但**老数据里有**（早期版本产出过，实测到 `step 3 aggregate done`）。
   *   删掉它等于让那些运行记录读不出来——与 `RunKind 'review'`、`SubjectRef 'report'`
   *   同一个处置：枚举值留着，界面按"聚合"显示。
   */
  kind: 'flow' | 'parallel' | 'aggregate' | 'loop' | 'route' | 'gate'
  label: string
  nodeId: string | null
  prompt: string | null
  runIds: string[]
  gateText: string | null
  status: 'pending' | 'running' | 'done' | 'failed' | 'waiting-human' | 'skipped'
  startedAt: number | null
  finishedAt: number | null
}

/** 编排运行实例（一次运行；挂在任务 issue 上）。 */
export interface WorkflowRun {
  id: string
  issueId: string
  workflowId: string
  workDir: string | null
  status: 'queued' | 'running' | 'paused' | 'waiting-human' | 'done' | 'failed'
  steps: WorkflowStep[]
  error: string | null
  createdAt: number
  updatedAt: number
}

/*
 * ⚠️ 2026-11（S4，D127）：这里原来是 `AgentRole`（executor / reviewer / drafter /
 *   skill-reviewer / memory-tidy / agent-maker）。**角色退场** ⇒ 用户建的 agent 没有
 *   角色；平台自己那几个变成 `Agent.builtinKind`（见下面 `Agent` 的说明）。
 *
 *   ⚠️ 当年那条"过滤用**等值**判断"的纪律仍然有效：现在筛的是 `builtin !== true`
 *   （`executorCandidates` 那一处）。
 */

export interface Agent {
  id: string
  name: string
  instructions: string
  workDir: string | null
  skillIds: string[]
  model: string | null
  /**
   * 用哪个 agent CLI。
   *
   * ★ 2026-10：`'default'` = **跟随全局默认**（三级解析：agent ⇒ 全局设定 ⇒ 启动时
   *   侦测到的那个）。它不再是"某个具体 CLI 的名字"——所以界面上这一项选它时，
   *   别把它显示成一个叫 default 的 CLI。
   */
  runtimeKey: string
  /*
   * ⚠️ 2026-11（S4，D127）：这里原来是 `role: AgentRole`（"干活的还是审的"）。
   *   **角色退场** ⇒ 用户建的 agent 没有角色。
   */
  /**
   * 平台**内置**的 agent（2026-10：起草者 + skill 审核者，**两条**）。
   *
   * 界面上它意味着三件事：**没有删除按钮**、**不给挂载 skill**、**多一个「恢复成
   * 默认值」**。接口层同样拒绝（`builtin_agent_not_deletable` /
   * `builtin_agent_field_locked`）——界面是第一道，不是唯一一道。
   *
   * ⚠️ 分批第 70 批：这个标记**只说"是平台的"，不说"是哪一条"**——要挑出起草者，
   *    判据是 `builtin && builtinKind === 'drafter'`（内置有好几个，而列表顺序是
   *    写入顺序、不保证起草者在前）。「恢复成默认值」也按**岗位**取默认值。
   *
   * ⚠️ 2026-11（S4，D127）：那个"是哪一条"的判据原来是 `role`，现在是 `builtinKind`。
   */
  builtin?: boolean
  /** **平台内置岗位**（只有内置的有；用户建的 agent 没有）。见上面那条说明。 */
  builtinKind?:
    | 'assistant'
    | 'platform-manager'
    | 'drafter'
    | 'skill-reviewer'
    | 'memory-tidy'
    | 'agent-maker'
    | 'workflow-maker'
  /**
   * ★ 2026-11（D154）：**它占哪个出厂槽位**（服务端按工作区的槽位表算好发下来）。
   *
   * ⚠️ 新记录里**已经没有** `builtin` / `builtinKind` 了——那两件事分成了
   *   "是不是平台的"= `owner`、"是哪一条"= 这张 `slot`。界面上凡是"显示这是哪一条
   *   出厂成员"的地方读 `slot`；**能力判断仍然只读 `owner` / `entries`**。
   */
  slot?: 'assistant' | 'platform-manager' | 'drafter' | 'memory-tidy' | 'agent-maker' | 'workflow-maker' | null
  /**
   * 2026-11（D145）：**归属**——`platform` 只读/不可删，`user` 自由。
   * 界面判断"能不能改/删"只读它，不再看 `builtin`。
   */
  owner?: 'platform' | 'user'
  /**
   * 接入点（谁能叫它）：`chat` / `task` / `workflow` / `action:<id>`。
   * 界面判断"能不能聊天/派活/被编排引用"只读它，不再按 `builtinKind` 猜。
   */
  entries?: string[]
  /**
   * ★ 2026-11（D164）：详情接口额外给的**原文指令**（库里存的那份，不含平台守则）。
   *
   * 只有 `GET /api/agents/:id` 有它。用途只有一个：**复制**（= 预填一张新建表单）——
   * `instructions` 那一份是"组装后"的全文，拿它预填会把平台守则当成使用者写的文本。
   */
  rawInstructions?: string
  /** 配置残缺（老字段只剩一半）：界面据此标"配置损坏"，不要当成正常智能体。 */
  halfBuiltin?: boolean
  /**
   * ★ 分批第 245 批：记忆功能的总开关。`false` = 关（不带入第一句话、不能手写、不能整理）。
   *
   * ⚠️ 缺省 = **开**：老记录里没有这个键。判据写 `!== false`，不要写 `=== true`
   *    （写成后者会让所有现存智能体在界面上显示"关着"，而它们的记忆一直在用）。
   */
  memoryEnabled?: boolean
  /** 可作为团队成员参与协作；老记录缺省按开启处理。 */
  teamMemberEnabled?: boolean
  /** 可发起协作并承担 Lead；专业智能体默认关闭。 */
  teamLeadEnabled?: boolean
  /** ★ 分批第 240 批：详情接口带的**记忆**（列表接口不给正文，只给 `memoryCount`）。 */
  memory?: MemoryEntryView[]
  /** 列表接口给的记忆条数（左栏那行小字）。 */
  memoryCount?: number
  /**
   * ★★ D335：**真挂着的技能数** = 库里还在的引用 + 独有技能（列表接口给）。
   *
   * 为什么不是直接数 `skillIds.length`：那只是**引用条数**。删掉一条库记录时如果引用
   * 没跟着摘（老工作区里就有：技能生成者指着两条已退役的 vendor 记录），数出来是 2
   * 而实际一条也勾不着——它真正的三条（distilly / skill-creator / grilling）都是**独有技能**，
   * 根本不走 `skillIds`。
   */
  skillCount?: number
  /** 独有技能那几条（详情栏头在编辑时数 `draft.skillIds.length + 它`，要活数）。 */
  exclusiveSkillCount?: number
  /**
   * ★ D530：自带 subagent 定义的文件名（列表接口给；编辑页拿它 + identity 里各
   * runtime 的 `subagents` 能力算"这些定义在这个 runtime 上用不上"的冲突）。
   * 老 daemon 不带这个键 ⇒ `undefined`，界面按"没有定义"处理（不警告）。
   */
  subagentFiles?: string[]
  /**
   * ⚠️ 2026-10：这里原来有 `reviewerAgentId: string | null`（"由谁来审**这个执行
   *    agent** 的产出"）。那个字段连同概念一起撤掉了：**谁审由智能体组决定**
   *    （组里那个 `role === 'reviewer'` 的成员），而"挂在执行者身上"的那个字段
   *    造成了一条看不见的隐式链接——换个人审要去改**执行者**的设置。
   *
   *   所以这一版界面上没有"某人有一个人审它"这回事：`Agent` 上既没有这个字段、
   *    也没有替代品（新建任务选智能体组，组的成员才决定谁审）。run 上的
   *    `reviewerAgentId` 照旧（那是"这一次是谁审的"的**记录**，见 `RunRow`）。
   *
   * ⚠️ 与 `ownerGroupId` 那类"过渡期可选字段"不同，这里**不留一个可选字段**：
   *    留着它，界面就有机会去读一个服务端**永远不会再返回**的东西（读出来恒为
   *    `undefined`/`null`），于是"某个人被我配过审核者"这种错觉会从类型上看起来
   *    合法。
   */
  /**
   * 挂在这个 agent 上的**工具组**（D40）。
   *
   * ★ 挂载单位是**组**（一个工具包 = 一个组）：勾上就是把这一整组动作交给它，
   *   没有"只挂组里某一个动作"这回事。
   *
   * ⚠️ 协议里它是必需字段（老数据是空数组），这里写成**可选**是过渡期的防御：
   *   D40 之前的 daemon 不返回它，而这一版界面会跟不同版本的 daemon 打交道
   * ⚠️⚠️ 这里原来有一个 `toolIds?: string[]`（挂载的工具包，D40）。挂载能力整个
   *    撤掉了，字段与服务端一起删——见 `packages/protocol/src/entities.ts` 里
   *    `Agent` 上那段说明。
   */
  /*
   * ⚠️ 2026-11（D123）：这里原来有一段说明，讲 agent 上那三个动作字段
   *   （`allowedActions` / `actionParams` / `debugActions`）为什么先搬到组上、
   *   又为什么不能两头各留一份。
   *   动作能力整个退场之后，agent 与组上都不再有这三个字段，说明随之删
   *   （留着它会让读的人以为"组上还有一份动作配置"）。
   */
  /**
   * 这个审核者按什么判（D37）。`null` = 没有标准（那它拿不到审核任务）。
   *
   * 校验在服务端：正文非空。
   */
  reviewStandard: ReviewStandard | null
  /**
   * 私有归属（第二轮）：有值 = 私有智能体（只属于 `ownerGroupId` 那个组）。
   *
   * ★ 字段**在不在就是判据**：`undefined` = 全局智能体。私有 agent 不进全局
   *   `GET /api/agents`（服务端过滤），只经组到达任务；随组删。
   *
   * ⚠️ 可选：旧 daemon 不返回它；缺字段 = 全局。
   */
  ownerGroupId?: string
  /**
   * ★ 2026-12：**实体包装入的来源身份**（catalog v2 的 kind=agent 从清单/手输
   *   来源装过时服务端会给；手建/内置的没有）。有它才有「检查更新」入口。
   */
  packageRef?: {
    source: { kind: 'url' | 'path'; value: string }
    sourceRef: string
    installedAt: number
  }
}

/**
 * 智能体组（D70 增量添加）：一队 agent 的编队。
 *
 * 组是「执行 → 审核 → 行动」整条链的**默认配置单位**，与老路径（执行者「由谁审
 * 它」+ 审核者「行动权限」）并行：新建任务选了组，daemon 把组的默认展开成现有
 * 字段；老字段一行没改。
 *
 * 形态：**恰好 1 执行 + 1 审核**（`members` 是列表，但这一版只支持这一个形态——
 * 多执行者/多审核者是未来扩展，见 `packages/domain/src/groups/shape.ts`）。
 *
 * ⚠️ 这份类型只描述"界面要读写的那部分"；服务端才是权威（`AgentGroup` 实体）。
 */
/**
 * 智能体记忆的一条（分批第 240 批）。
 *
 * ⚠️ 与协议里的 `MemoryEntry` 同形，但**刻意不复用**（前端类型是独立的视图形状，
 * 见本文件开头那段）。这里只声明界面真的用到的字段。
 */
export interface MemoryEntryView {
  id: string
  kind: 'preference' | 'fact' | 'lesson' | 'commitment'
  text: string
  /** 用过几次 / 最近什么时候用过（"这条有没有用"的唯一证据）。 */
  useCount: number
  lastUsedAt: number | null
  /** ★ 置顶 = 预算紧张时最后才裁它。 */
  pinned: boolean
  /** 出处（哪条 run）——只在悬停里露，不进那一行。 */
  evidence?: string
  createdAt: number
}

/*
 * ⚠️ 2026-11（S3）：这里原来是 `AgentGroup` / `GroupsPayload` / `GroupCreateAgentDraft`
 *   三个类型（智能体组，以及"建组时顺手建私有成员"的草稿）。组退场 ⇒ 一起删。
 *
 *   ⚠️ 其中一条做法留着：**列表接口要把成员对象一并带上**（`members` 那张表）——
 *   组引用的成员里有"不在全局 agent 列表里"的那些，只给 id 的话界面就"查无此人"。
 */

/**
 * 审核标准（D37）：**内联在审核者身上**的一条判断依据。
 *
 * ⚠️ **"允许动什么"不在标准里**（D40 收口搬走了，2026-10 起它住在**智能体组**上）：
 *    判断依据与处置权限是两件事——分开放之后，改了标准正文与放宽了能动的范围
 *    在审计与界面上都能分开看。
 */
export interface ReviewStandard {
  /**
   * 标准正文。
   *
   * ⚠️ 这里原来还有一个 `name: string`。那个字段已经整个删掉了——平台侧没有
   * 任何东西读它，而一个审核者只有一份标准，所以它也区分不了什么。老记录里
   * 可能还带着这个键，**读取方一律忽略**（见 `Agent.reviewStandard`）。
   */
  body: string
  // ⚠️ 2026-10：这里原来有一个 `allowedActions?: string[]`（"老数据的只读兼容字段"：
  //    动作白名单最早写在审核标准里，后来搬到 `Agent.allowedActions`）。搬家的中转
  //    字段一起撤掉了——动作现在只在组上，所以标准里既不读它也不写它。
  //    老记录里存着的那个键由服务端在启动时摘掉（`agent-legacy-cleanup.ts`）。
}

/** 第一句话模版的两个角色（D32）。 */
/**
 * **两档**模版（2026-11，D131）：`execute`（界面叫**任务**）与 `chat`（聊天）。
 *
 * 心智模型：**在聊天页跟它说话用「聊天」，派给它一件事用「任务」**。
 *
 * ⚠️ 这里的类型必须与 daemon 的 `packages/agent-core/src/first-sentence.ts` 严格一致
 *    ——两边分叉过一次，代价是一个"点得开、能写、**保存什么都不发生**"的死页签
 *    （服务端只按 `ALL_KINDS` 遍历，多出来的那一档被静默忽略）。所以现在：
 *      · `'review'`（审核）随审核 run 退场（D125）删掉；
 *      · `'workflow'`（编排）并进 `execute`（D131）删掉——它的默认与任务那份
 *        除一级标题外逐字相同，本来就没承载独立语义。
 *    workspace 上 `reviewTemplate*` / `workflowTemplate*` 那几个**老键**仍留在协议里
 *    （老数据要读得出来），只是没有界面再去写它们。
 */
export type FirstSentenceKind = 'execute' | 'chat'

/**
 * **两块**各自的模版框（★ D360：原 ① 框架 + ② 身份 并成 ① 设定）。
 * 与 `BLOCK_LABELS` 一一对应；块边界 = 投递通道（设定 → 系统提示 / 任务 → 用户消息）。
 */
export type TemplateBlock = 'setting' | 'task'

/** `GET /api/first-sentence/templates`：变量对照表 + 默认模版（按 kind × block）。 */
export interface TemplateVariable {
  name: string
  /** 属于哪一块的模版框（写错框会被当场拒）。 */
  block: TemplateBlock
  /** 哪些 run 能用（执行模版里写 `material` 是填错了）。 */
  kinds: FirstSentenceKind[]
  /**
   * 是不是多行的内容（界面上标「多行 / 单值」）。
   *
   * ⚠️ 它不代表"整段提示词"：**所有变量都只给内容**，标题、标签、
   *    材料标记都由模版写。
   */
  multiline: boolean
  /** 缺了会坏掉的那些——保存时就会拒。 */
  requiredFor: FirstSentenceKind[]
  label: string
}

/** 一条链路的两块模版原文（空串 = 平台默认）。 */
export interface BlockTemplates {
  setting: string
  task: string
}

/** `GET /api/agents`：列表 + 「新建任务的默认智能体」（D36）。 */
export interface AgentsPayload {
  agents: Agent[]
  /** null = 没设过（新建任务页退回列表里的第一个）。 */
  defaultAgentId: string | null
}

/**
 * ★ 2026-11（D111）：智能体的**独有技能**——`agents/<id>/skills/<name>/SKILL.md`
 * 文件资产。与共享技能（`skillIds` 挂载的技能库条目）两码事：不进技能库、不进
 * 技能页、不可卸载；删智能体连目录一起删。
 */
export interface AgentExclusiveSkill {
  /** 技能名（= 目录名，D236：只有一个名字）。 */
  name: string
  description?: string
  /**
   * ⚠️ 列表里**没有正文**（★ D513）：正文按需取（`getExclusiveSkill`）。
   * 装一个 60 条 / 5 MB 的技能包之后，"列一下有哪些技能"不该把 5 MB 读进内存。
   */
  body?: string
}

export interface TemplateKit {
  defaults: Record<FirstSentenceKind, BlockTemplates>
  variables: TemplateVariable[]
  /**
   * 当前生效的那几份（空 = 平台默认）。
   *
   * ★ 这是**全局配置**（D32）：一次设定，所有 agent 都按它来。
   *   所以它挂在这里，而不是挂在某个 agent 上。
   */
  current: {
    execute: BlockTemplates
    review: BlockTemplates
    /** 聊天那一份（老 daemon 不返回这个键 ⇒ `undefined` 按空处理）。 */
    chat?: BlockTemplates
    /** 编排那一份（2026-11；老 daemon 不返回 ⇒ `undefined` 按空处理）。 */
    workflow?: BlockTemplates
  }
  /**
   * ★ 平台替你调整过什么（2026-09 三块组装 / 2026-10 三框改造：六个变量退役）。
   *
   * 库里的老模版里可能还写着 `{{instructions}}` / `{{prompt}}` 那六个——执行器渲染前
   * 会把它们摘掉（内容由平台组装），所以接口返回的 `current` 已经**是迁移后的样子**。
   * 这份报告说的是"摘了哪几个、哪几行成了空标题"，界面据此如实告诉使用者。
   *
   * ⚠️ 不报的话：他在设置里看到一份"写了却不起作用"的文本，而真正投递的是另一份。
   */
  adjustments?: Record<
    FirstSentenceKind,
    Record<TemplateBlock, TemplateAdjustment> | undefined
  >
}

/** 一次模版迁移动了什么。 */
export interface TemplateAdjustment {
  /** 摘掉了哪几个已退役的变量（按出现顺序、去重）。 */
  removed: string[]
  /** 摘完之后变成空标题的行（例如原来 `## 你的角色` 下面就是 `{{instructions}}`）。 */
  orphanLines: string[]
}

export interface Skill {
  id: string
  /** 技能名（= 目录名 = `SKILL.md` 的 `name`，D236）。 */
  name: string
  /** 来源定义的技能包身份；普通独立技能没有这个字段。 */
  skillPack?: {
    id: string
    name: string
  }
  description: string | null
  /** SKILL.md 的正文。 */
  body: string
  /** 支持文件：相对路径 → 内容。缺失表示只有 SKILL.md。 */
  files?: Record<string, string>
  /**
   * ★ D429：这一行能不能「更新」——**服务端算好的**（`canUpdateSkill`：来源是
   * `github:` / `localdir:` / `path:` 才为 true）。
   *
   * ⚠️ 界面**不自己按 `sourceRef` 前缀猜**：猜错的表现是"画了按钮、点下去 400"
   *   或者"能更新的技能没有按钮"，而两种都只有点过的人才会发现。
   *   老 daemon 不返回这个字段 ⇒ `undefined`，按"不能更新"处理（不画按钮）。
   */
  updatable?: boolean
  /*
   * ⚠️ 2026-11（D123）：这里原来还有一个 `allowedActions` 的说明——它先挂在 skill
   *   上（"判完之后允许触发什么"不是资料包的属性），后来搬到组，现在**整个没有**了：
   *   动作能力退场，任何一处都不再声明动作。
   *   老记录里那个键可能还在（整条记录以 JSON 存），界面按"没有"处理即可。
   */
  source: 'local' | 'remote' | 'mine'
  sourceRef: string | null
  /** 这份内容的版本（远端目录给的）。没有版本时缺失/null。 */
  version?: string | null
  updatedAt: number
  /**
   * 这条是从哪个**本地技能目录**装进来的（Skills 页 →「从本地安装」）。
   * `null` = 手装的、给路径装的、或远端装的。
   *
   * ⚠️ 它只是一个**来源标记**，没有任何"跟随磁盘"的语义：装完就是一条普通技能，
   *    正文在我们自己的 `~/.agentdeck/skills/<name>/` 里。
   *
   * ⚠️ 老 daemon 不返回这个字段 ⇒ `undefined`，按"不是从本地目录来的"处理。
   */
  localDir?: string | null
}

/**
 * 「本机目录里的技能」里的一个条目（D426 之后的形状）。
 *
 * ⚠️ 名字沿用旧的 `LocalSkillCandidate`（调用方只关心"一条可装的技能"），但字段
 *    已经换成平表那套：`rel` 是首选那份的相对路径，`alsoIn` 是**别的目录里也有同名**。
 */
export interface LocalSkillCandidate {
  /** 装到库里时的 name（走与安装同一条解析规则得出）。 */
  name: string
  /** `SKILL.md` frontmatter 里作者写的用途说明。 */
  description: string | null
  /** **首选**那一份的目录 = 最近改过的那个（装的时候就是它）。 */
  dir: string
  /** 首选那一份在根目录里的相对路径（`.system/skill-creator` 这种）。 */
  rel: string
  /** 装的时候原样传回：`localdir:<dir>`。 */
  sourceRef: string
  /** 首选那一份的 `SKILL.md` 修改时间（毫秒）。 */
  updatedAt: number
  /** 别的目录里也有同名——按修改时间从新到旧。 */
  alsoIn: Array<{ dir: string; rel: string; sourceRef: string; updatedAt: number }>
}

/** 被扫的一个目录（daemon 内置表给的；**不可见的目录也在表里**，界面靠它画开关）。 */
export interface LocalSkillScanDir {
  /** 稳定 id（`claude` / `codex` / `agents`），显示名在词表里。 */
  id: string
  /** 绝对路径。 */
  path: string
  /** 现在显示不显示（`Workspace.hiddenSkillDirs` 的反面；空设置 = 全显示）。 */
  visible: boolean
  /** 这个目录现在存在吗（不存在 = 那个工具没装，或没建过技能目录）。 */
  exists: boolean
  /** 目录本身读不了的原因（不存在 / 没权限）；`null` = 读到了。 */
  error: string | null
}

/**
 * `GET /api/skills/local-dirs` 的回应（只读扫描，不写库）。
 *
 * ★ D426：三张平表（目录 / 可装的技能 / 被跳过的东西），关系靠 `dir` 字段对上。
 *   原来那种"按目录分组"放不下"同名首选在 A、另一份在 B"。
 */
export interface LocalSkillDirsState {
  dirs: LocalSkillScanDir[]
  /**
   * 可装的技能。**库里已有同名的不会出现在这里**（使用者定："agentdeck 下有同名，
   * 就不用显示其他目录下的内容了"）——所以它只包含"装了就会多一条"的那些。
   */
  skills: LocalSkillCandidate[]
  /** 看到但没当成技能的东西（带上是哪个目录、为什么）。 */
  /**
   * 看到却没当成技能的东西。`kind` 决定界面**说还是不说**（D433）：`symlink` 不显示
   * ——"我不跟符号链接"是我们自己的规矩，不是使用者的目录坏了；其余三种照旧说出来。
   */
  skipped: Array<{
    dir: string
    rel: string
    reason: string
    kind: 'symlink' | 'repo-dir' | 'not-skill' | 'unreadable'
  }>
}

/*
 * ⚠️ 2026-11（D123）：这里原来有工具包那一整套界面类型（`Tool` / `ToolManifest` /
 *   `ToolActionSpec` / `BoundParamSpec` / `OpenParamSpec` / `BoundFrom`）。工具包与
 *   动作能力一起退场——没有页面、没有请求、没有任何读者，整段删。
 */

/**
 * 一个对话（`Conversation`）。
 *
 * ⚠️ 这里**照抄协议里的形状**，但刻意不 import 协议包——与这个文件里其他类型
 *    同一条规矩（见上面关于 `api.ts` 不引 protocol 的那段说明）。
 */
export interface Conversation {
  id: string
  workspaceId: string
  agentId: string
  experimentId?: string
  /**
   * 这个对话**额外带**的 skill（第一句话定下来，之后只读）。
   *
   * 选的是挂在某人身上的 skill 时这里是空的——那种情况下 skill 由执行者自己带着
   * （"选它 = 选那个人"）。有值时说明选的是**没人挂**的 skill，它跟着这个对话走。
   *
   * ⚠️ 老 daemon 不返回这个字段 ⇒ `undefined`，按"没有"处理（读的地方写 `?? []`）。
   */
  skillIds?: string[]
  /**
   * ★★ D513：这个对话**常驻**的技能名（跨轮，pstack 的 custom mode）。
   *
   * 与 `skillIds` 不是一回事：那个是"额外带哪些**库技能**"，这里点名的是执行者
   * 自己带的技能（`disable-model-invocation: true` 那一档），点一次就钉住，
   * 之后每一轮都写进第一句话的"本次按技能 X 的那套走"。
   *
   * ⚠️ 老 daemon 不返回它 ⇒ `undefined`，按"没有常驻"处理（读的地方写 `?? []`）。
   */
  title: string
  /** `null` = 让平台分配（D496 起是 `<workRoot>/chat-<创建时间到毫秒>`，建的时候才知道）。 */
  workDir: string | null
  createdAt: number
  updatedAt: number
  lastTurnAt: number | null
  /**
   * 置顶时间（毫秒）。`null` / `undefined` = 未置顶。
   *
   * ⚠️ 老 daemon 不返回这个字段 ⇒ `undefined`；按未置顶处理（读的地方写
   *    `pinnedAt != null` 或 `pinnedAt ?? null`）。
   */
  pinnedAt?: number | null
  /** 使用者在对话里提到或手动添加的工作区外路径。 */
  externalPaths?: Array<{ path: string; mode: 'read' | 'write' }>
  /** 临时会话不出现在聊天列表。 */
  ephemeral?: boolean
  /**
   * 已经看过的最后一条终态轮次。与列表里的 `unreadResult` 比较；老 daemon 不返回时
   * 按 `null` 处理。
   */
  lastSeenTerminalTurnId?: string | null
  turnCount: number
  /*
   * ★★ D534：这里原来有一个 `digest?: string[]`（第一句 → 最后一句），只为引用弹窗
   *   那一行副标题。使用者："不需要显示对话的内容在里面" ⇒ 字段与它的服务端计算
   *   一起撤了（顺带去掉列表接口里"每段对话读一遍轮次"的 N+1）。
   *   弹窗那一行现在显示 `agentId` + `turnCount`，都是本来就在记录里的。
   */
}

/** 对话列表里的瞬时状态：持久化记录 + 服务端从 run 批量算出的结果。 */
export interface ConversationListItem extends Conversation {
  running: boolean
  unreadResult: {
    turnId: string
    succeeded: boolean
  } | null
}

export interface Experiment {
  id: string
  title: string
  workDir: string
  status: 'draft' | 'running' | 'completed' | 'failed' | 'interrupted'
  createdAt: number
  updatedAt: number
}

export type TeamParty =
  | { kind: 'lead' }
  | { kind: 'member'; memberId: string }
  | { kind: 'group'; groupId: string }
  | { kind: 'system'; component: string }

export type TeamMessageKind = 'instruction' | 'report' | 'system'
export type TeamMessageOutcome = 'progress' | 'done' | 'failed' | 'blocked'

export interface TeamTurnOrigin {
  kind: 'team'
  teamId: string
  messageId: string
  messageKind: TeamMessageKind
  sender: TeamParty
  recipient: TeamParty
  outcome: TeamMessageOutcome | null
  reportId: string | null
}

export interface SystemTurnOrigin {
  kind: 'system'
  component: string
  reason: string
}

interface ChatTurnViewBase {
  id: string
  conversationId: string
  seq: number
  runId: string | null
  createdAt: number
  error: string | null
  /**
   * 这一轮**新加的附件**（★ D337：引用对话 / 文件 / 目录，一条通道）。
   * 服务端已经把老记录里的 `quotedTurns` 映射成 `kind:'quote'` 的附件，所以界面只认这一份。
   */
  attachments?: Attachment[]
  /** ⚠️ 只读兼容：D337 之前的老记录字段（现在由服务端映射成 `attachments`）。 */
  quotedTurns?: QuotedConversation[]
  /** 那一轮的最后一段正文（取最后一条 text，与任务详情页同一规则）。 */
  output: string | null
  status: string | null
  toolCount: number
  durationMs: number | null
}

export interface HumanChatTurnView extends ChatTurnViewBase {
  /** 老 daemon 不返回 origin；读取时按人类消息兼容。 */
  origin?: { kind: 'human'; userId?: string }
  userText: string
  teamMessageId?: never
  systemText?: never
}

export interface TeamChatTurnView extends ChatTurnViewBase {
  origin: TeamTurnOrigin
  userText?: never
  teamMessageId: string
  systemText?: never
}

export interface SystemChatTurnView extends ChatTurnViewBase {
  origin: SystemTurnOrigin
  userText?: never
  teamMessageId?: never
  systemText: string
}

/**
 * 对话里的一轮 + 回看它需要的几样东西。
 *
 * 人类原话、团队消息和平台提示共用时间线，但来源结构互斥；团队与平台轮次没有
 * `userText`，界面必须先按 `origin.kind` 分支，不能把它们伪装成用户气泡。
 */
export type ChatTurnView = HumanChatTurnView | TeamChatTurnView | SystemChatTurnView

/**
 * 一个附件（★ D337，与 `@agentdeck/protocol` 的 `Attachment` 同形）。
 *
 * 引用对话 / 上传文件 / 上传目录只是三种 `kind`；`files` 是**相对工作目录的落地路径**
 * （服务端在 attach 那一刻就写好了，所以这里每一条都是真的在盘上）。
 */
export interface Attachment {
  id: string
  kind: 'quote' | 'file' | 'dir'
  /** 界面 chips 与 ④ 块清单里显示的名字。 */
  label: string
  files: string[]
  bytes?: number
  source: {
    kind: 'quote' | 'file' | 'dir'
    conversationId?: string
    seqs?: number[]
    mode?: 'all' | 'recent' | 'userOnly'
    name?: string
    binary?: boolean
    fileCount?: number
  }
}

/** 引用的一段素材（D320，与 `@agentdeck/protocol` 的 `QuotedConversation` 同形）。 */
export interface QuotedConversation {
  conversationId: string
  /** 引用那一刻的标题快照（源对话后来改名不追改）。 */
  title: string
  /** 引用的轮次（**那个对话**内的 seq，引用那一刻的快照）。 */
  seqs: number[]
  /**
   * ★ D336：带多少、带什么——`all` 整段 / `recent` 最近 10 轮 / `userOnly` 只带原话。
   * 缺省（老记录）= 整段。
   */
  mode?: 'all' | 'recent' | 'userOnly'
}

export interface RunSummary {
  runId: string
  kind: string
  status: string
  agentId: string
  /** 服务端入口记录的来源；旧 daemon / 旧记录可能缺省。 */
  trigger?: string
  /** 创建 run 时的原始输入快照；缺省表示这条老记录没有记录过输入。 */
  inputText?: string
  /** run 处理的对象。页面靠它把 run 归到具体任务上。 */
  subject: { type: string; id: string }
  workDir: string | null
  queuedAt: number
  startedAt?: number | null
  finishedAt: number | null
  failureReason: string | null
  failureMessage?: string | null
  chainDepth: number
    /*
   * ⚠️ 2026-11（S3）：这里原来是 `groupId?: string | null`——"这条 run 来自哪个
   *   智能体组"（组被删/缺键都按"没选组"处理）。智能体组退场 ⇒ 删。
   */
  /*
   * ⚠️ 2026-11（D125）：这里原来是两栏——`reviewer`（"这一次谁审"的两态对象）与
   *   `verdict`（这条 run 最新那份判决：结论 / 状态 / 升级原因 / 谁做的）。
   *   审核 run 与判决一起退场 ⇒ 两栏都删（daemon 也不再发它们）。
   *
   *   ⚠️ 其中一个设计值得留着：**"没人审"要是一个说得出口的状态**，而不是
   *   `null`（`null` 长得像"没填"）。同类问题（"这条任务为什么没往下走"）
   *   以后还会遇到。
   */
  /*
   * ⚠️ 2026-11（D123）：这里原来是 `action: ActionView | null`——"这条判决要求做的
   *   那个动作现在怎么样了"（阶段推导要用它：判决通过 ≠ 事情做完了）。
   *   动作能力退场 ⇒ daemon 不再发这一栏，类型随之删。
   */
}

export interface RunMessage {
  seq: number
  type: string
  tool: string | null
  content: string
  /**
   * 工具的**结构化入参**（原文保留）。
   *
   * 类型写具体而不是 `unknown`：界面要把它当对象渲染成 JSON。
   * 写 `unknown` 的话每个使用点都得自己收窄一遍——那是把类型信息
   * 丢在源头，然后让所有下游去猜。
   */
  input: Record<string, unknown> | null
  output: string | null
  outputTruncated: boolean
  at: number
}

/*
 * ⚠️ 2026-11（D123）：这里原来是两个类型——
 *
 *   `ActionView`（一条动作记录：`type` / `status` / `error` / `result` / `params` /
 *   `finishedAt`）与 `VerdictActionView`（在它之上带 `verdictId`，界面靠它把动作
 *   挂回产生它的那张判决卡）。
 *
 * 动作能力退场 ⇒ 判决不再触发动作，这两个类型没有数据可描述，删掉。
 */

/*
 * ⚠️ 2026-11（D125）：这里原来是 `VerdictView`——一条判决的界面形态（结论 /
 *   理由码 / 置信度 / 发现 / 动作 / 升级原因 / 谁做的 / 人工理由）。
 *
 *   判决退场（`GET /api/runs/:id/verdicts` 也一起删）⇒ 类型删。
 */

export interface InboxItem {
  id: string
  type: string
  severity: 'action_required' | 'attention' | 'info'
  title: string
  body: string
  issueId: string | null
  runId: string | null
  relatedRuns?: Array<{
    issueId: string | null
    runId: string
    title: string
  }>
  createdAt: number
}

export interface CostBucket {
  key: string
  runs: number
  inputTokens: number
  outputTokens: number
  costUsdMicros: number
  estimatedRuns: number
}

export interface CostReport {
  total: CostBucket
  byAgent: CostBucket[]
  byKind: CostBucket[]
  runsWithoutUsage: number
}

/** 与 daemon 保持一致的 ULID 生成。 */
export function newRunId(): string {
  const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let time = Date.now()
  let timePart = ''
  for (let i = 0; i < 10; i++) {
    timePart = ENCODING[time % 32] + timePart
    time = Math.floor(time / 32)
  }
  const bytes = new Uint8Array(10)
  crypto.getRandomValues(bytes)
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  let randPart = ''
  for (let i = 0; i < 16; i++) {
    randPart = ENCODING[Number(n & 31n)] + randPart
    n >>= 5n
  }
  return timePart + randPart
}

/**
 * `GET /api/runs/:id/files` 与 `GET /api/conversations/:id/files`
 * —— 工作目录里**一个目录**的直接子项。
 *
 * 两条路由返回同一个形状：一条按**某次执行**的目录问（任务详情右边那一栏），
 * 一条按**某个对话**的目录问（聊天右栏底部）。对话那条存在的理由是：一个对话
 * 可能还没有任何 run，而它的目录属于对话、不属于某一条 run。
 */
export interface WorkDirFile {
  /** 相对工作目录的路径（`/` 分隔）。 */
  path: string
  /** 文件名/目录名——界面显示它，层级靠缩进（不显示整串路径）。 */
  name: string
  kind: 'file' | 'dir'
  sizeBytes: number
  modifiedAt: number
  /** 目录里还有没有东西——界面据此决定画不画展开箭头。 */
  hasChildren: boolean
  /** 平台注入的东西（`.claude/**`、`CLAUDE.md`），不是 agent 的产出。 */
  managed: boolean
}

export interface WorkDirListing {
  workDir: string
  /** 这是哪个子目录（空串 = 顶层）。 */
  dir: string
  entries: WorkDirFile[]
  /** 因为条数上限而没列全。 */
  truncated: boolean
  /**
   * 这个目录**存在吗**。
   *
   * ★ 与「存在但是空的」必须分开：对话刚建、第一轮还没跑时目录还没被建出来，
   *   而两者都是空列表——那两句话给出的下一步完全不同（"再等等" vs "它确实没
   *   产出"）。`undefined`（旧 daemon 不返回这个字段）按「存在」处理。
   */
  exists?: boolean
}

// ─────────────────────────────────────────────────────────────
// 定时任务（2026-11，使用者立项）
// ─────────────────────────────────────────────────────────────

/*
 * ⚠️ 2026-11（S3）：这里原来是 `'agent' | 'group'`。智能体组退场 ⇒ 定时任务的
 *   执行者只剩一种：一个具体的 agent。字段名 `executorType` **保留**（老记录里
 *   还写着 `'group'`，它要能读出来——读不懂的会被当成"找不到那个执行者"并在
 *   触发时记一条 failed 说明要改选）。
 */
// ★ D384：执行者也可以是一条**编排**（触发时起一次编排运行）
export type ScheduleExecutorType = 'agent' | 'workflow'

export interface ScheduleCollector {
  command: string
  args: string[]
  timeoutMs: number
  cwd: string | null
}

export type ScheduleDirectoryAction = 'added' | 'changed' | 'removed'
export type ScheduleDirectoryGroupBy = 'all' | 'top-subdirectory' | 'file'
export type ScheduleWorkDirMode = 'fixed' | 'auto' | 'trigger-directory'
export type ScheduleDirectoryWatchStatusName =
  | 'starting'
  | 'watching'
  | 'settling'
  | 'error'
  | 'root-missing'
  | 'unsupported'
  | 'stopped'

export interface ScheduleDirectoryWatchStatus {
  state: ScheduleDirectoryWatchStatusName
  error: string | null
  updatedAt: number
  /** 新 daemon 会说明是系统文件监听还是不可用；老 daemon 缺省。 */
  listener?: 'filesystem' | 'none'
  lastScanAt?: number | null
  lastScanDurationMs?: number | null
  pendingGroups?: number
  stabilityRemainingMs?: number
}

export type ScheduleSource =
  | { kind: 'schedule'; cron: string; collector?: ScheduleCollector | null }
  | {
      kind: 'directory'
      root: string
      include: string[]
      actions: ScheduleDirectoryAction[]
      groupBy: ScheduleDirectoryGroupBy
      settleMs: number
      /** 旧 daemon/客户端兼容字段；新配置不保存，也不执行周期扫描。 */
      pollMs?: number
    }
  | {
      kind: 'webhook'
      eventHeader: string
      deliveryHeader: string
      signatureHeader: string
      secretEnv: string | null
    }

export type ScheduleSourceKind = ScheduleSource['kind']
export type ScheduleBusyPolicy = 'skip' | 'queue'

export interface ScheduleView {
  id: string
  workspaceId: string
  name: string
  enabled: boolean
  /** 触发来源。旧 daemon 缺少 source 时按定时来源解释。 */
  sourceKind: ScheduleSourceKind
  source: ScheduleSource
  /** cron 表达式（croner 语法）。界面用表单生成，高级模式直接填。 */
  cron: string
  /** daemon 算好的人话调度描述（cron 是内部表示，列表不裸显它）。 */
  humanCron: string
  /** 下次触发时刻（停用时为 null）。 */
  nextRunAt: number | null
  executorType: ScheduleExecutorType
  executorId: string
  taskText: string
  continueTaskText: string | null
  /** 固定工作目录；auto / trigger-directory 模式下不使用。 */
  workDir: string | null
  /** 工作目录来源。 */
  workDirMode: ScheduleWorkDirMode
  /** 启动方式：fresh 每次新建任务 / resume 复用同一任务并续上上次会话。 */
  resumeMode: ScheduleResumeMode
  createdAt: number
  updatedAt: number
  triggerCount: number
  lastRunId: string | null
  lastTriggerAt: number | null
  correlationKey: string
  whenBusy: ScheduleBusyPolicy
  titleTemplate: string | null
  webhookUrl: string | null
  /** 仅目录来源有值；其它来源为 null。 */
  directoryWatch: ScheduleDirectoryWatchStatus | null
  /** 已入队但仍未完成提交的事件数（旧 daemon 缺省）。 */
  pendingEventCount?: number
  /** 触发记录（最近 N 条，新的在前；列表返回就带着，详情页直接读）。 */
  records: ScheduleRecordView[]
}

export type ScheduleRecordStatus = 'triggered' | 'queued' | 'skipped' | 'ignored' | 'failed'

export interface ScheduleRecordView {
  triggeredAt: number
  runId: string | null
  issueId: string | null
  status: ScheduleRecordStatus
  note: string | null
  eventId?: string
  eventType?: string
  correlationKey?: string
  trace?: ScheduleRecordTrace
}

export interface ScheduleRecordTrace {
  source?: ScheduleSourceKind
  receivedAt?: number
  detectedAt?: number
  stableAt?: number
  stabilityWaitMs?: number
  scanDurationMs?: number
  listener?: 'filesystem' | 'none'
  dedupe?: 'accepted' | 'duplicate-pending' | 'duplicate-processed'
  attempt?: number
  dispatchDurationMs?: number
}

export interface ScheduleCreateInput {
  name: string
  cron: string
  enabled?: boolean
  source?: ScheduleSource
  correlationKey?: string
  whenBusy?: ScheduleBusyPolicy
  titleTemplate?: string | null
  executorType: ScheduleExecutorType
  executorId: string
  taskText: string
  continueTaskText?: string | null
  workDir: string | null
  workDirMode?: ScheduleWorkDirMode
  resumeMode: ScheduleResumeMode
}

export type ScheduleResumeMode = 'fresh' | 'resume'

/** 表单里「下次」行的实时预览（POST /api/triggers/preview，daemon 用 croner 算）。 */
export interface SchedulePreview {
  cron: string
  humanCron: string
  nextRunAt: number | null
  valid: true
}
