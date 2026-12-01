/**
 * **编排**（2026-11，使用者立项："编排用代码控制，节点 = 智能体组；先做编排任务页，
 * 不破坏现有任务页，后面再把单 Agent 任务移植成单步编排"）。
 *
 * ⚠️ 立项那句里的"节点 = **智能体组**"**已经过时**（D126 把智能体组整套退场、
 *   D234/D255 之后节点是 `agent('名字')`）：现在一个节点就是**一次 `agent(...)` 调用**，
 *   名字先在本编排自己的 `agents/<名字>/`（内嵌智能体）里找、找不到再去全局智能体
 *   （见 `resolveAgentRef`）。原话留着是为了读历史时对得上号——别照它去实现。
 *
 * ══════════════════════════════════════════════════════════════════
 * 本模块做四件事：类型、存储、引擎状态机、原语定义
 * ══════════════════════════════════════════════════════════════════
 *
 * · 存储是**自己的目录**（`<dataDir>/workflows/<id>/` + `<dataDir>/workflow-runs/<runId>.json`），
 *   不进 domain 的 store：编排是 daemon 的"外挂功能"——每步的 run 全部走既有链路
 *   （submitRunRequest / issue），它自己只是"把几步串起来跑"的计划，不值得为此动
 *   protocol/domain/store 协议层（判据与 D34 同一句：能不动的层就不动）。
 *   ⚠️ 2026-11（D224）：原来是 `workflows.json` / `workflow-runs.json` 两个大数组文件，
 *   现在改成一实体一目录（形状见 `workflows-dirs.ts` 头注释）——一条坏掉不再毁掉全部。
 *
 * · 引擎是**代码重跑 + 步骤幂等**：
 *   编排代码被包进一个 async 函数（注入原语）执行；每个原语调用按顺序登记一个
 *   步骤（seq）。续跑/重跑时，已完成（done）的步骤直接跳过、不重新提交 run；
 *   gate 步骤以 waiting-human 挂起，确认后才继续；暂停在步骤边界生效。
 *   ⚠️ 幂等键是 seq ⇒ 续跑只对**未改过的代码**有效；改了代码建议重新运行。
 *
 * · 「提交 run」通过注入的 `submit` 回调完成（server 提供：调 submitRunRequest，
 *   组展开/校验/起进程都在那里）——本模块保持纯逻辑、可单测。
 *
 * · ⚠️ 安全边界：原语只接受**智能体的名字**（本编排内嵌的，或全局已配置的），
 *   不接受任意 workDir 的 run；
 *   编排代码是使用者自己写的（本机工具，等同定时任务的 cron 表达式）——它
 *   只能"用已配置的组跑"，不能开放代码执行入口。
 */

import type { WorkspaceId } from '@agentdeck/protocol'
import type { WorkflowRun, WorkflowStep } from '@agentdeck/orchestration'
import {
  legacyWorkflowRunsPath,
  legacyWorkflowsPath,
  listWorkflowDirs,
  listWorkflowRunFiles,
  migrateLegacyWorkflowRuns,
  migrateLegacyWorkflows,
  removeWorkflowDir,
  writeWorkflowDir,
  writeWorkflowRunFile,
  workflowsRoot,
  workflowDirPath,
  workflowRunPath,
  workflowRunsRoot,
} from './workflows-dirs.ts'

/* ══════════════════════════════════════════════════════════════════
 * 类型
 * ══════════════════════════════════════════════════════════════════ */

/** 编排定义（一个有名字的代码脚本，节点 = 组 / 内嵌智能体）。 */
export interface Workflow {
  id: string
  workspaceId: WorkspaceId
  name: string
  /** 编排代码（一等公民：模板/快捷/AI 生成的也是代码，随时可改）。 */
  code: string
  /** 来源：模板 / 手动 / AI（聊天里生成后采纳）。 */
  source: 'template' | 'manual' | 'ai'
  /** 模板键（source==='template' 时记录是哪个模板，展示用）。 */
  templateKey: string | null
  /**
   * ★ D255：一句话说明（AI 生成时由生成者写在 `workflow.json` 里）。
   *
   * 以前这个字段压根不存在——聊天里生成的那份 `summary` 被解析出来、摆在确认面板上，
   * 落库时**悄悄丢了**（"数据在、无处存"）。现在它是 `workflow.json` 的一个真字段。
   */
  summary?: string
  /**
   * ★ D255：**按哪一版编排写法写的**（资料包 `api-version.json` 的 `version`）。
   *
   * 编排原语会改；记下这一版，"将来不兼容改版时能说清这条是老版本"才有依据。
   * 手工/模板写的编排没有这个字段（视为"与当前一致"）。
   */
  apiVersion?: string
  /**
   * ★ D255：**谁生成的**（`conversation:<对话id>`）。只用于"同一份候选里同名再采纳"
   * 的判断与追溯；不参与解析。
   */
  origin?: string
  /**
   * ★ D292：**这次运行要不要用户填任务**（界面据此显示/隐藏「任务描述」那一栏）。
   *
   * 缺省 `auto`：扫代码里有没有 `{{task}}`——
   *   · 有 ⇒ `required`（必填；空着发起的话运行时 `{{task}}` 会变成空串，那是**静默**的错）；
   *   · 没有 ⇒ `none`（对话框里根本不出现那一栏）。
   *
   * 为什么"推导为主、显式覆盖为辅"（使用者："可能需要加一个 json 属性"）：代码是唯一真相，
   * 手写布尔值会与代码漂——删了占位符而 json 还写着"要输入"⇒ 人填了没人用；反过来
   * ⇒ 人填不到、`{{task}}` 变空。所以 `auto` 是缺省，其余三档只在推导不成立时手动写。
   */
  input?: WorkflowInput
  /** 编排内嵌智能体（只在编排里有效，不占智能体组页）。 */
  inlineAgents: WorkflowInlineAgent[]
  createdAt: number
  updatedAt: number
}

/** ★ D292：`workflow.json` 里的 `input`（见 `Workflow.input`）。 */
export interface WorkflowInput {
  /**
   * 界面要不要用户填任务描述。
   *   · `auto`（缺省）⇒ 照代码里有没有 `{{task}}` 推导；
   *   · `required` ⇒ 一定有，且**非空才能发起**；
   *   · `optional` ⇒ 显示但可留空；
   *   · `none` ⇒ 不显示（代码里却用了 `{{task}}` ⇒ 候选预检**报错**）。
   */
  task?: 'auto' | 'required' | 'optional' | 'none' | undefined
  /** 对话框里那句说明（可选；不给就用界面默认那句）。 */
  hint?: string | undefined
}

/** 代码里用了 `{{task}}` 占位符吗（`auto` 的唯一判据）。 */
export function usesTaskPlaceholder(code: string): boolean {
  return code.includes('{{task}}')
}

/** 解析后"这次运行到底要不要任务输入"（运行路由与界面**共用同一条判据**）。 */
export function resolveTaskInput(workflow: {
  code: string
  input?: WorkflowInput | undefined
}): { mode: 'required' | 'optional' | 'none'; hint: string } {
  const wanted = workflow.input?.task ?? 'auto'
  const hint = workflow.input?.hint ?? ''
  const used = usesTaskPlaceholder(workflow.code)
  const mode = wanted === 'auto' ? (used ? 'required' : 'none') : wanted
  return { mode, hint: hint.trim() }
}

/* ══════════════════════════════════════════════════════════════════
 * ★ D293：`input` 的**接口侧**校验
 * ══════════════════════════════════════════════════════════════════ */

/**
 * `input.task` 的四个取值（**唯一一份**：候选预检、接口校验、界面下拉都从这里来）。
 */
export const WORKFLOW_TASK_MODES = ['auto', 'required', 'optional', 'none'] as const

/** `input.hint` 的长度上限（它要显示在运行对话框里，太长会把那一栏撑成一堵墙）。 */
export const WORKFLOW_INPUT_HINT_MAX = 200

/**
 * ★ D293：**接口侧**严格解析 `input`（`POST` / `PUT /api/workflows`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么接口"拒"，而候选预检（`readCandidate`）只"warn"
 * ══════════════════════════════════════════════════════════════════
 *
 * 两处的读者不一样：
 *
 *   · 候选那条路读的是**生成者写的文件**。写错一个词很正常（作者可能是 LLM），
 *     而且**有地方说话**——聊天里那张候选卡片会把每条问题列出来。所以宽容 + warn。
 *   · 接口这条路背后是**人在编辑页点保存**（或一个 curl）。这里没有卡片，静默回落
 *     `auto` 的表现是"我明明选了『必填』，怎么又变了"——正是本仓库最恨的那种
 *     "看起来生效了"。所以**当场 400，并点名是哪个字段、给了什么值**（P7：宁可失败，
 *     不可静默降级）。
 *
 * 判据本身仍只有一处：四个取值来自 `WORKFLOW_TASK_MODES`，`none` 与 `{{task}}`
 * 打架这条来自同一个 `usesTaskPlaceholder`。
 */
export function parseWorkflowInput(
  raw: unknown,
  code: string,
):
  | { ok: true; input: WorkflowInput | undefined }
  | { ok: false; code: string; error: string } {
  // 没写 / 写成 null ⇒ 不覆盖（= 跟随 auto 推导）。这与"显式写 auto"是同一件事，
  // 但落盘上不写这一个键，`workflow.json` 里就不会多一行没意义的 `task: "auto"`。
  if (raw === undefined || raw === null) return { ok: true, input: undefined }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      code: 'workflow_input_bad',
      error: `"input" 应当是对象（例如 {"task":"required"}），现在给的是 ${describeValue(raw)}`,
    }
  }
  const obj = raw as Record<string, unknown>
  const unknownKeys = Object.keys(obj).filter((k) => k !== 'task' && k !== 'hint')
  if (unknownKeys.length > 0) {
    // 与"agent 上传不认识的字段就 400"同一条口径：拼错的键若被默默忽略，人写的那行
    // 配置就永远不会生效，而界面上下一次读回来又是旧值。
    return {
      ok: false,
      code: 'workflow_input_bad',
      error: `"input" 里不认识的键：${unknownKeys.join(' / ')}（只认 task 与 hint）`,
    }
  }

  const built: WorkflowInput = {}
  if (Object.hasOwn(obj, 'task')) {
    const mode = obj['task']
    if (typeof mode !== 'string' || !(WORKFLOW_TASK_MODES as readonly string[]).includes(mode)) {
      return {
        ok: false,
        code: 'workflow_input_bad',
        error: `"input.task" 只能是 ${WORKFLOW_TASK_MODES.join(' / ')}，现在给的是 ${describeValue(mode)}`,
      }
    }
    built.task = mode as WorkflowInput['task']
  }
  if (Object.hasOwn(obj, 'hint')) {
    const hint = obj['hint']
    if (typeof hint !== 'string') {
      return {
        ok: false,
        code: 'workflow_input_bad',
        error: `"input.hint" 应当是字符串，现在给的是 ${describeValue(hint)}`,
      }
    }
    const trimmed = hint.trim()
    if (trimmed.length > WORKFLOW_INPUT_HINT_MAX) {
      return {
        ok: false,
        code: 'workflow_input_bad',
        error: `"input.hint" 太长了（${trimmed.length} 字，上限 ${WORKFLOW_INPUT_HINT_MAX}）`,
      }
    }
    if (trimmed !== '') built.hint = trimmed
  }

  /*
   * `none`（不需要任务描述）却用了 `{{task}}` ⇒ 发起时那段字会静默变空串（出坏任务）。
   * 这条与候选预检是**同一句判据**（那里是 error），这里直接 400。
   */
  if (built.task === 'none' && usesTaskPlaceholder(code)) {
    return {
      ok: false,
      code: 'workflow_input_conflict',
      error: 'input.task 写的是 none（不需要任务描述），但代码里用了 {{task}}——两者只能留一个',
    }
  }

  const hasAny = built.task !== undefined || built.hint !== undefined
  return { ok: true, input: hasAny ? built : undefined }
}

/** 把来路不明的值写进错误信息里（只说形状，不 dump 整段内容）。 */
function describeValue(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return '数组'
  const type = typeof v
  if (type === 'string') {
    const s = v as string
    return s.length > 40 ? `字符串（前 40 字）${JSON.stringify(s.slice(0, 40))}…` : JSON.stringify(s)
  }
  if (type === 'number' || type === 'boolean') return `${type} ${String(v)}`
  if (type === 'object') return '对象'
  return type
}

/** 编排内嵌智能体：只在编排里有效的执行者/审核者（2026-11 使用者："可以给编排
 *  单独设置智能体（只在编排有用）"）。代码里用 `agent('名字')` 引用。
 *
 * ★★ D234：**落成目录了**（`workflows/<id>/agents/<名字的 slug>/`，与 `agents/<名字>/` 同形）：
 *
 *   agents/<名字>/agent.json      { id, name, skillIds, createdAt, updatedAt }（**不含指令正文**）
 *   agents/<名字>/instructions.md 它的指令（组装前正文，与账号智能体的规则一致）
 *
 *   · `id` 是**身份**（ULID，永不变）——`Run.agentRef.id` 存的是 `inline:<编排id>/<它>`；
 *   · 目录名是**标签**（名字的 slug），改名跟着搬；与全局智能体同名**允许**（池子不同，
 *     同名时"本编排内建优先"，遮蔽要可见）。
 *   · `role` / `model` / `reviewStandard` 三个键**删了**：前两个是审核时代的遗留
 *     （现在没有审核者这一档，runtime 跟随工作区默认），第三个随审核 run 一起退场。
 */
export interface WorkflowInlineAgent {
  /** 身份（ULID）。run 引用它，改名不变。 */
  id: string
  /** 名字（展示 + 编排代码里 `agent('名字')` 引用）。 */
  name: string
  /** 指令正文（`instructions.md` 的内容，组装前）。 */
  instructions: string
  /** 引用技能库里的哪几份（与账号智能体的 `skillIds` 同一个语义）。 */
  skillIds: string[]
  /**
   * ★ D241：**用哪个 CLI**——与账号智能体的 `Agent.runtimeKey` 同一个语义
   * （`'default'` = 跟随工作区默认，其余是 runtime 描述表的键）。
   *
   * 使用者："内建智能体当然要加 agent.json，它本质就是一个智能体，只是在外面看不到
   * 而已。如果还有差异，也都补上。" 之前没有这个字段，所以新建/编辑页只能把「用哪个
   * CLI」那一格藏掉——而藏掉之后两列网格就塌了（D240 的错位）。
   *
   * 缺省 `'default'`：老数据（D234 之前写入的 agent.json 没有这个键）读出来就是
   * 跟随工作区默认，与它们一直以来的行为一致。
   */
  runtimeKey?: string
  createdAt: number
  updatedAt: number
}

/** 模板骨架：新建编排时插入代码。 */
export interface WorkflowTemplate {
  key: string
  name: string
  /** 骨架代码（**语法必须合法**、只用现有原语——`templates.test.ts` 逐条编译检查）。 */
  code: string
  /** 一句话说清它做什么（界面上当副标题，别让人靠读代码猜）。 */
  summary: string
}

/**
 * 固定模板清单（UI「从模板」入口）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 2026-11 使用者：这批模板"并没有实际用途，建议给实际有用的编排"
 * ══════════════════════════════════════════════════════════════════
 *
 * 旧的那七条（单组流程 / 顺序流水线 / 并行派活 / 评审返工 / 路由分流 / 协调者 / 人机把关）
 * 是**语法演示**：读完知道原语怎么用，但真拿去做事还得自己从头写。而且其中两条
 * 是**坏的**——`flow('inline:协调智能体')` 传的是字符串，而 `flow` 的入参是
 * `Handle[]`（内部 `agents.map`）⇒ 一跑就炸。
 *
 * 新的五条都是**一件真实的活**，并且各自演示一个"真有用"的组合：
 *   ① 流水线 + **人放行**（`reuseOutput`：不重写，直接问你）
 *   ② 机器把关的返工循环 + 人放行（两个 loop 串起来）
 *   ③ 并行调研 + 汇总 + 人放行（并行结果用 JS 拼，再交给一个 agent 收口）
 *   ④ 并行改造 + 核验 + 人放行（多模块同时改、先核验冲突）
 *   ⑤ 发布前多路检查 + 人拍板（每个检查项一个 agent，结论汇总）
 *
 * ⚠️ 代码里的 **agent 名字是占位**（"数据员"这类）：跑之前要在智能体页建同名智能体，
 *    或者把名字换成你已经有的。模板开头的注释就是这么写的——**别让模板看起来能直接跑**。
 * ⚠️ 每条都必须**语法合法、只用现有原语**：`templates.test.ts` 逐条编译检查，
 *    并禁止 `inline:` / 组名这些已经退场的写法（老模板坏在这上面）。
 */
export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    key: 'weekly-report',
    name: '周报流水线（含你放行）',
    code: `// 周报：取数 → 成稿 → 你过目
// ⚠️ 把 agent('…') 里的名字换成你智能体页里真实的智能体
const 取数 = agent('数据员')
const 撰稿 = agent('撰稿员')
const 收尾 = agent('记录员') // 没过要有**一步**把话写下来（原则 3）

// ① 取数 → 成稿（第二个人接着第一个人的产物写）
//    交付物是**工作目录里的一份文件**，不是"某一步的对话文本"（原则 1）
await flow([取数, 撰稿], '{{task}}\\n\\n把周报正文写成一份文件：周报-今天.md（放在工作目录里）')

// ② 你过目：**不重写**，直接把这一版摆到你面前；不满意就带着你的意见重写（最多 3 次）
const 人审 = await loop(撰稿, gate('这版周报可以发了吗？不满意请说明，我会打回重写'), {
  maxRounds: 3,
  reuseOutput: true,
})
if (人审.result === 'fail') {
  await 收尾.run('把人否掉的原因和最后一版正文写到 未通过-今天.md：\\n\\n' + (人审.guard?.message ?? ''))
}`.trimEnd(),
    summary: '两个人接力写完，再让你放行',
  },
  {
    key: 'review-rework',
    name: '写完自动复查（不过就重写）',
    code: `// 写完自动复查：机器把关在前、你放行在后
// ⚠️ 把 agent('…') 里的名字换成你智能体页里真实的智能体

// ── 判定函数（照抄 api.md §3.2 那一段，别自己缩写）──────────────
// 为什么不能写成 /通过/.test(意见)，也不能写成 /结论[：:]\\s*(通过)/
//   ① "不通过" 里也有"通过" ⇒ 会把**没过**判成**过**（最坏的方向：坏稿子放行）；
//   ② 把关员习惯写「结论：**通过**」，粗体星号夹在冒号和结论之间，\\s* 吃不下它
//      ⇒ 会把**过了**判成**没过**（真机上就这么白跑了两轮）；
//   ③ 中途改口时会出现两处「结论」，只有**最后**一处是最终的。
const 判定 = (意见) => {
  const 全文 = (Array.isArray(意见) ? 意见.join('\\n') : String(意见 ?? ''))
    .replace(/[*_\`]/g, '')       // 抹掉 markdown 强调标记
    .replace(/[：:]/g, ':')       // 全角冒号统一成半角
  const 末次 = [...全文.matchAll(/结论\\s*:\\s*(不通过|未通过|打回|通过|PASS|FAIL|pass|fail)/g)].at(-1)?.[1]
  if (末次 === undefined) {
    return { result: 'fail', message: '没找到「结论：…」，按不通过处理（把关员要写清结论）' }
  }
  if (/^(不通过|未通过|打回|FAIL|fail)$/.test(末次)) return { result: 'fail', message: 全文 }
  return { result: 'pass' }
}

const 开发 = agent('开发')
// ★ 把关者每一轮都要**新会话**：它判的是这一版，不该被自己上一轮的结论锚住（见 api.md §4 第 3 条）
const 复查 = agent('代码审查员', 判定, { resume: false })
const 收尾 = agent('记录员')

// ① 写 ↔ 复查：不通过就带着意见重写（最多 3 轮）；交付物落在工作目录里的文件
const 复查结果 = await loop(开发, 复查, '{{task}}\\n\\n把改动说明写成工作目录里的 改动说明-今天.md', {
  maxRounds: 3,
})

if (复查结果.result === 'fail') {
  await 收尾.run('把两轮复查意见与最后一版说明写到 未通过-今天.md：\\n\\n' + (复查结果.guard?.message ?? ''))
} else {
  // ② 机器过了再给你看：不重写，只等你决定
  const 人审 = await loop(开发, gate('改完了，请过目'), { maxRounds: 2, reuseOutput: true })
  if (人审.result === 'fail') {
    await 收尾.run('把你否掉的原因写到 未通过-今天.md：\\n\\n' + (人审.guard?.message ?? ''))
  }
}`.trimEnd(),
    summary: '机器先挑一遍毛病，再交给你',
  },
  {
    key: 'research-brief',
    name: '并行调研 → 汇总成一份',
    code: `// 并行调研：两个人分头查，再合成一份交给你
// ⚠️ 把 agent('…') 里的名字换成你智能体页里真实的智能体
const 甲 = agent('调研员甲')
const 乙 = agent('调研员乙')
const 汇总 = agent('报告撰写员')
const 收尾 = agent('记录员')

// ① 分头查（同一任务，两个人各查一路）——每人把材料写成工作目录里的一份 .md 笔记
const 两路 = await parallel([甲, 乙], '{{task}}\\n\\n查到的东西写成工作目录里的一份 .md 笔记（文件名带你自己的名字）')
const 材料 = 两路
  .map((r) => (typeof r.message === 'string' ? r.message : ''))
  .filter((s) => s.trim() !== '')
  .join('\\n\\n')

// ② 合成一份：交付物是工作目录里的 报告-今天.md（并行结果由 JS 拼好，再交给一个人收口）
await flow([汇总], '把下面几路材料整理成一份报告，写成工作目录里的 报告-今天.md：\\n\\n' + 材料)

// ③ 你过目
const 人审 = await loop(汇总, gate('报告可以发了吗'), { maxRounds: 3, reuseOutput: true })
if (人审.result === 'fail') {
  await 收尾.run('把人否的原因写到 未通过-今天.md：\\n\\n' + (人审.guard?.message ?? ''))
}`.trimEnd(),
    summary: '两路并行查，一份汇总给你',
  },
  {
    key: 'batch-refactor',
    name: '批量改造（并行改 + 核验冲突）',
    code: `// 批量改造：几个模块同时改，改完先核验有没有互相踩
// ⚠️ 把 agent('…') 里的名字换成你智能体页里真实的智能体
const 模块A = agent('模块A负责人')
const 模块B = agent('模块B负责人')
const 模块C = agent('模块C负责人')
const 核验 = agent('合并核验员')
const 收尾 = agent('记录员')

// ① 三路同时改——每路把自己的改动写成工作目录里的一份 .md 说明
const 三路 = await parallel([模块A, 模块B, 模块C], '{{task}}\\n\\n把你的改动写成工作目录里的一份 .md 说明（文件名带模块名）')
const 清单 = 三路
  .map((r) => (typeof r.message === 'string' ? r.message : ''))
  .filter((s) => s.trim() !== '')
  .join('\\n\\n')

// ② 核验 + 给合并顺序：交付物是工作目录里的 合并顺序-今天.md
await flow([核验], '下面几路改动是否互相冲突？给出合并顺序与风险点，写成工作目录里的 合并顺序-今天.md：\\n\\n' + 清单)

// ③ 你决定要不要合（否决也要有人把话写下来）
const 放行 = await gate('改动清单与合并顺序在这，确认后你自己合并')
if (放行.result !== 'pass') {
  await 收尾.run('把人的否决意见写到 未通过-今天.md：\\n\\n' + (放行.message ?? ''))
}`.trimEnd(),
    summary: '多模块并行改，先核验再交给你',
  },
  {
    key: 'release-check',
    name: '发布前检查（多路结论汇总）',
    code: `// 发布前检查：几个检查项并行跑，最后合成一句"能不能发"
// ⚠️ 把 agent('…') 里的名字换成你智能体页里真实的智能体
const 检查 = [agent('测试员'), agent('安全审查员'), agent('文档校对')]
const 收口 = agent('发布协调员')
const 收尾 = agent('记录员')

// ① 各查各的——每项把自己的结论写成工作目录里的一份 .md
const 结论 = await parallel(检查, '{{task}}\\n\\n把你这一项的检查结论写成工作目录里的一份 .md（文件名带你负责的那项）')
const 汇总材料 = 结论
  .map((r) => (typeof r.message === 'string' ? r.message : ''))
  .filter((s) => s.trim() !== '')
  .join('\\n\\n')

// ② 合成一句结论：交付物是工作目录里的 发布结论-今天.md
await flow([收口], '把下面几项检查结论汇总成"能不能发布"+ 阻塞项，写成工作目录里的 发布结论-今天.md：\\n\\n' + 汇总材料)

// ③ 你拍板（否决也要有人把话写下来）
const 放行 = await gate('可以发布了吗')
if (放行.result !== 'pass') {
  await 收尾.run('把人的否决意见写到 未通过-今天.md：\\n\\n' + (放行.message ?? ''))
}`.trimEnd(),
    summary: '测试 / 安全 / 文档并行查，你来放行',
  },
]

/* ══════════════════════════════════════════════════════════════════
 * 存储（一实体一目录——落盘形状在 `workflows-dirs.ts`）
 * ══════════════════════════════════════════════════════════════════ */

/*
 * 下面这一组是**读写的门面**：server 只认这五个名字，形状全在 `workflows-dirs.ts`。
 *
 * 为什么读要返回 `{ …, errors }` 而不是直接给数组：2026-11 之前是
 * `catch { return [] }`——一个坏文件让编排页变空，而日志里一个字都没有。
 * 现在**逐条读、逐条报**：坏的那条点名，其余照常（使用者的编排不会因为邻居坏了而消失）。
 */

/** 读全部编排（顺带把老的 `workflows.json` 迁成目录，幂等）。 */
export async function loadWorkflows(dir: string): Promise<{
  workflows: Workflow[]
  errors: string[]
  migrated: { migrated: number; skipped: number; errors: string[] } | null
}> {
  const migrated = await migrateLegacyWorkflows(dir)
  const { workflows, errors } = await listWorkflowDirs(dir)
  return { workflows, errors, migrated }
}

/** 写一条编排（`workflow.json` + `main.js`，两份都原子写）。 */
export async function saveWorkflow(dir: string, workflow: Workflow): Promise<void> {
  await writeWorkflowDir(dir, workflow)
}

/** 删一条编排（整个目录，含代码）。运行记录**不删**——历史是历史。 */
export async function removeWorkflow(dir: string, id: string): Promise<void> {
  await removeWorkflowDir(dir, id)
}

/** 读全部运行记录（顺带把老的 `workflow-runs.json` 迁成目录，幂等）。 */
export async function loadWorkflowRuns(dir: string): Promise<{
  runs: WorkflowRun[]
  errors: string[]
  migrated: { migrated: number; skipped: number; errors: string[] } | null
}> {
  const migrated = await migrateLegacyWorkflowRuns(dir)
  const { runs, errors } = await listWorkflowRunFiles(dir)
  return { runs, errors, migrated }
}

/**
 * 写**一条**运行记录。
 *
 * 为什么是"一条"而不是"整表"：引擎每步都会 persist 一次。以前每次都是把**全部**运行
 * （真机上 23 条 / 47 KB）重写一遍；现在是它自己那个文件（几 KB 以内），
 * 而且一条坏掉不会牵连别的运行。
 */
export async function saveWorkflowRun(dir: string, run: WorkflowRun): Promise<void> {
  await writeWorkflowRunFile(dir, run)
}

/**
 * ★ D415：daemon 启动、把运行记录读出来之后，**先把"上个进程留下的还活着"的运行标成
 * 失败**（`running` / `paused` / `waiting-human`），返回被改的那几条与理由。
 *
 * 为什么必须这么做（真机现场）：引擎 `executeWorkflow()` 是**进程内**的 async 调用，
 * 等人在 gate 上确认的那一下靠 `server.ts` 里的 `gateWaiters`（一个内存 Map）——
 * 两者都随进程一起消失。而启动时原来只是把 `workflow-runs/*.json` **原样读回来**、
 * 一个字都不对账 ⇒ 运行画面照旧显示「等你确认」并给出通过/否决按钮，点了接口还回
 * 200、把记录改成"已通过 / 运行中"，实际谁也不会被唤醒：那条编排永远停在一个自相
 * 矛盾的状态里（使用者 2026-12-01 撞到：23:33 进 gate → 23:37 重启 → 23:38 点了否决，
 * 记录变成 `running` + `gateFeedback: NO`，之后一步都没动）。
 *
 * 处置：状态改 `failed`、把停在中途的步骤（`running` / `waiting-human`）一起标
 * `failed`，理由里只说清"这次运行到此为止，要接着做就重新发起一次编排"。
 *
 * ★ D416（使用者："就当做「失败」，不用「重试此步」"）：**不引导人去点「重试步骤」。**
 *   那个动作并没有"接着等"的能力——它是把编排代码重跑一遍、靠步骤 `seq` 跳过已完成
 *   的（实测：顶层 `agent(...)` 与已完成的容器都不重跑，0 提交）：
 *     · 卡住的是**独立 gate** ⇒ 前面的步骤跳过、gate 重新等，确实等于接着往下走；
 *     · 卡住的是**把关循环里的 gate**（真机上那条就是）⇒ 轮次状态活在 loop 的闭包里，
 *       会**从第 1 轮重来**：执行者重新写一遍（新 run、花真实额度）。
 *   同一个按钮在两种情况下代价差一个数量级，而按钮上写不出这个差别 ⇒ 与其教人去点它，
 *   不如把被打断的运行当**失败**收口：想接着做就重新发起一次编排（决定权在人手上）。
 *
 * 是**纯函数式改写**（只改传进来的这一条，落盘由调用方决定顺序），这样判据可以
 * 直接量、不必起 daemon。
 */
export function reconcileInterruptedWorkflowRun(run: WorkflowRun, now: number): boolean {
  const status = run.status as string
  let reason: string | null = null
  if (status === 'waiting-human') {
    const waiting = run.steps.find((s) => s.status === 'waiting-human')
    reason =
      `daemon 重启时这条编排正停在「等人确认」${waiting ? `（${waiting.label}）` : ''}——` +
      `那次等待只存在于上一个进程里，已经不可能被放行。这次运行到此为止，要接着做请重新发起一次编排。`
  } else if (status === 'paused') {
    reason =
      'daemon 重启时这条编排处于暂停状态——继续下去的那一环只存在于上一个进程里。' +
      '这次运行到此为止，要接着做请重新发起一次编排。'
  } else if (status === 'running') {
    reason =
      'daemon 重启时这条编排还在跑——执行它的引擎随上一个进程一起没了，它不会自己继续。' +
      '这次运行到此为止，要接着做请重新发起一次编排。'
  }
  if (reason === null) return false

  for (const step of run.steps) {
    if (step.status === 'running' || step.status === 'waiting-human') {
      step.status = 'failed'
      step.finishedAt = now
    }
  }
  run.status = 'failed'
  run.error = reason
  run.updatedAt = now
  return true
}

/** 落盘路径（给启动日志与测试用；别在别处自己拼路径）。 */
export {
  legacyWorkflowsPath,
  legacyWorkflowRunsPath,
  workflowsRoot,
  workflowDirPath,
  workflowRunPath,
  workflowRunsRoot,
}

/* ══════════════════════════════════════════════════════════════════
 * 审核前置判据（纯函数——server 用、单测直接量）
 * ══════════════════════════════════════════════════════════════════ */

/** 被审 run 的最小形状（只取判据要用的两个字段）。
 *  ⚠️ `failureMessage` 显式带 `| undefined`：`exactOptionalPropertyTypes` 下，
 *  "字段存在但值是 undefined"与"字段不存在"是两回事——Run 实体传进来的就是前者。 */
export interface ReviewableRun {
  status: string
  failureMessage?: string | null | undefined
}

/**
 * 这条被审 run **能不能送审**（编排的把关者位提交审核 run 之前必过的一关）。
 *
 * ★ 为什么要有这一关（2026-11 使用者报的真机缺陷）：
 *   原来只要步骤链上登记了一个 runId 就送去审，不看那条 run 的死活。真机后果是
 *   **两个方向都错**：codex 在 `thread/resume` 上 infra 失败的那两步，审核员拿到的是
 *   空的【产出】——一次判「不通过」（写作员被拖去重写，真实原因是这条 run 根本没跑），
 *   另一次对**同样的空材料**判「通过」，于是编排把没跑成的一步当通过往下走，
 *   运行画面停在 waiting-human，谁也不知道中途失败过。
 *
 *   这一关必须由平台把住：模型对空材料既可能说"不通过"也可能说"通过"，两种输出
 *   都不是对产出的判断，而判过之后会真的影响流程。
 *
 * 与 `submitStep` 执行分支的关系：那边在子 run 未 completed 时返回失败，原语据此
 * 抛错（`primitives.ts` 的 `执行失败`）。这里是**第二道闸**——两道都要在：
 * 少一道，"拿失败 run 去审"就又从别的路径回来了。
 */
export function checkReviewable(
  run: ReviewableRun,
  output: string,
): { ok: true } | { ok: false; error: string } {
  if (run.status !== 'completed') {
    const why = run.failureMessage ? `：${run.failureMessage}` : ''
    return {
      ok: false,
      error: `被审的执行 run 没有正常完成（status=${run.status}${why}），不提交审核`,
    }
  }
  // 完成但零产出（模型端空响应之类）也是"没有可审的东西"。
  if (output.trim() === '') {
    return { ok: false, error: '被审的执行 run 没有产出（空文本），不提交审核' }
  }
  return { ok: true }
}

/* ══════════════════════════════════════════════════════════════════
 * 引擎（v5）——已迁到 @agentdeck/orchestration（与界面/daemon 解耦）
 * ══════════════════════════════════════════════════════════════════ */

export { executeWorkflow } from '@agentdeck/orchestration'
export type {
  EngineHooks,
  GateVerdict,
  StepSubmitOptions,
  StepSubmitResult,
  WorkflowRun,
  WorkflowStep,
} from '@agentdeck/orchestration'
