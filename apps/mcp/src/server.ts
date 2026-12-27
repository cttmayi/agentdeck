import { ulid } from '@agentdeck/protocol'
import type { TeamMcpContextResponse } from '@agentdeck/protocol'

/**
 * 对外 MCP server（M4、FR-INTEG-01）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它是 daemon 的**客户端**，不是 daemon 的一部分
 * ══════════════════════════════════════════════════════════════════
 *
 * 这一点决定了整个设计：
 *
 *   - 它**不导入** daemon 的任何模块，只通过本机 HTTP 接口说话。
 *     所以它可以被任意进程按需拉起（通常是被别的 agent 当子进程起），
 *     不需要和 daemon 共享生命周期；
 *   - 它**不向远端发任何请求**——D20 说 daemon 不主动外联，这个进程也
 *     遵守同一条线。它只连 `127.0.0.1`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 工具集刻意是**窄**的（这是最重要的一个决定）
 * ══════════════════════════════════════════════════════════════════
 *
 * MCP 一接出去，别的 agent 就能驱动本系统。所以"暴露哪些操作"本身就是
 * 一道安全边界，而且这道边界一旦放开就很难收回——外面会有人开始依赖它。
 *
 * **刻意不暴露的**：
 *
 *   - `POST /api/runs`（直接提交 run）。它会接受一个任意 `workDir`，
 *     然后在那里启动一个会读写文件的子进程。那等于把"在你的机器上按我给的
 *     路径执行 agent"变成一次 MCP 调用。要跑东西，请由人在本机页面上动手
 *     （「新建任务」）。
 *     ⚠️ 2026-11（D125）：这里原来指的路是 `submit_report` → 审核 → 判决 →
 *     有界动作，那四段现在都不存在了。
 *   - `POST /api/skills`（写 skill 文件）。skill 会被拼进 agent 的上下文，
 *     是提示注入的现成入口。
 *   - 任何会改 agent 配置的操作（`POST /api/agents`）。
 *
 * **暴露的**都是"读 + 受控写入"：看板、审计、成本。
 * ⚠️ 2026-11（D125）：这里原来还有"投递一条报告"（`submit_report`）——它不执行
 * 任何东西，只是把材料放进来走既有流程；那条流程已经不存在，工具一并删了。
 */

export const MCP_PROTOCOL_VERSION = '2024-11-05'

/** daemon 的本机地址。固定回环——MCP 不该成为访问别处的跳板。 */
export const DEFAULT_DAEMON_URL = 'http://127.0.0.1:4517'

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** 实际执行。抛出的错误会被转成工具级的错误结果。 */
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>
}

export interface ToolContext {
  daemonUrl: string
  fetchImpl?: typeof fetch
  /** 团队运行由平台注入；只从环境读取，不进入 argv 或日志。 */
  teamToken?: string
  /** 由 `handleRequest` 通过 Bearer token 解析出的角色上下文，调用方不需要填写。 */
  teamContext?: TeamMcpContextResponse
}

/** 调 daemon 的本机接口。 */
async function daemonApi(
  ctx: ToolContext,
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  const doFetch = ctx.fetchImpl ?? fetch
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  if (ctx.teamToken && !headers.has('authorization')) {
    headers.set('authorization', `Bearer ${ctx.teamToken}`)
  }
  let res: Response
  try {
    res = await doFetch(`${ctx.daemonUrl}${path}`, {
      ...init,
      headers,
    })
  } catch (err) {
    // 把"daemon 没起来"与"请求出错"分开报——这两件事的处置完全不同
    throw new Error(
      `连不上本机 daemon（${ctx.daemonUrl}）。请确认它已经启动：pnpm run daemon` +
        `（原因：${err instanceof Error ? err.message : String(err)}）`,
    )
  }
  const text = await res.text()
  let body: unknown = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      body = { raw: text.slice(0, 500) }
    }
  }
  if (!res.ok) {
    throw new Error((body as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`)
  }
  return body
}

const str = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || v === '') throw new Error(`${field} 必须是非空字符串`)
  return v
}

function exactArgs(args: Record<string, unknown>, allowed: readonly string[]): void {
  const extra = Object.keys(args).filter((key) => !allowed.includes(key))
  if (extra.length > 0) {
    throw new Error(`不接受参数：${extra.join(', ')}。身份由平台凭据推导，不能由调用方填写`)
  }
}

function enumArg(
  value: unknown,
  allowed: readonly string[],
  field: string,
): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`${field} 只能是 ${allowed.join(' / ')}`)
  }
  return value
}

const TEAM_PROPOSAL_PROPERTIES = {
  title: { type: 'string', description: '协作方案标题（1–120 字符）' },
  summary: { type: 'string', description: '为什么需要协作以及目标（1–4000 字符）' },
  groups: {
    type: 'array',
    minItems: 1,
    maxItems: 16,
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        agentId: { type: 'string' },
        memberCount: { type: 'integer', minimum: 1, maximum: 16 },
        concurrencyLimit: { type: 'integer', minimum: 1, maximum: 16 },
        access: { type: 'string', enum: ['read-only', 'write'] },
        worktreePolicy: { type: 'string', enum: ['inherit', 'explicit', 'git-worktree'] },
      },
      required: ['id', 'name', 'agentId', 'memberCount', 'concurrencyLimit', 'access', 'worktreePolicy'],
      additionalProperties: false,
    },
  },
  tasks: {
    type: 'array',
    maxItems: 64,
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        targetGroupId: { type: 'string' },
        title: { type: 'string' },
        instruction: { type: 'string' },
        access: { type: 'string', enum: ['read-only', 'write'] },
        delivery: { type: 'string', enum: ['queue', 'steer'] },
      },
      required: ['id', 'targetGroupId', 'title', 'instruction', 'access', 'delivery'],
      additionalProperties: false,
    },
  },
  workerPermissionMode: { type: 'string', enum: ['inherit', 'auto', 'bypass'] },
  maxConcurrentMembers: { type: 'integer', minimum: 1, maximum: 64 },
} as const

const TEAM_PROPOSAL_KEYS = Object.keys(TEAM_PROPOSAL_PROPERTIES)

const INSTRUCTION_PROPERTIES = {
  body: { type: 'string', description: '要交给成员的任务或补充要求' },
  delivery: { type: 'string', enum: ['queue', 'steer'], description: '默认持久排队' },
  replyToMessageId: { type: 'string', description: '回复哪一条已派发任务；对工作组回复时会回到原执行成员' },
  correlationId: { type: 'string' },
  summary: { type: 'string' },
  attachmentRefs: { type: 'array', items: { type: 'string' } },
  taskAccess: { type: 'string', enum: ['read-only', 'write'] },
} as const

const TEAM_CHANGE_PROPERTIES = {
  reason: { type: 'string', description: '为什么现有授权范围不够，必须让用户确认（1–500 字符）' },
  summary: { type: 'string', description: '批准后会发生的具体变化（1–2000 字符）' },
  groups: {
    type: 'array',
    maxItems: 16,
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        agentId: { type: 'string' },
        memberCount: { type: 'integer', minimum: 1, maximum: 16 },
        concurrencyLimit: { type: 'integer', minimum: 1, maximum: 16 },
        access: { type: 'string', enum: ['read-only', 'write'] },
        worktreePolicy: { type: 'string', enum: ['inherit', 'explicit', 'git-worktree'] },
      },
      required: ['id', 'name', 'agentId', 'memberCount', 'concurrencyLimit', 'access', 'worktreePolicy'],
      additionalProperties: false,
    },
  },
  groupPatches: {
    type: 'array',
    maxItems: 16,
    items: {
      type: 'object',
      properties: {
        groupId: { type: 'string' },
        capacity: { type: 'integer', minimum: 1, maximum: 16 },
        concurrencyLimit: { type: 'integer', minimum: 1, maximum: 16 },
        access: { type: 'string', enum: ['read-only', 'write'] },
        worktreePolicy: { type: 'string', enum: ['inherit', 'explicit', 'git-worktree'] },
      },
      required: ['groupId'],
      additionalProperties: false,
    },
  },
  members: {
    type: 'array',
    maxItems: 16,
    items: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        groupId: { type: 'string' },
        count: { type: 'integer', minimum: 1, maximum: 16 },
        displayName: { type: 'string' },
        role: { type: 'string' },
        label: { type: 'string' },
      },
      required: ['agentId', 'groupId'],
      additionalProperties: false,
    },
  },
  maxConcurrentMembers: { type: 'integer', minimum: 1, maximum: 64 },
  instruction: {
    type: 'object',
    description: '批准后再入队并派发的任务；批准前不会执行',
    properties: {
      recipient: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['group', 'member'] },
          groupId: { type: 'string' },
          memberId: { type: 'string' },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      ...INSTRUCTION_PROPERTIES,
    },
    required: ['recipient', 'body'],
    additionalProperties: false,
  },
} as const

const TEAM_CHANGE_KEYS = Object.keys(TEAM_CHANGE_PROPERTIES)

function instructionBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {
    body: str(args['body'], 'body'),
    ...(args['delivery'] === undefined
      ? {}
      : { delivery: enumArg(args['delivery'], ['queue', 'steer'], 'delivery') }),
    ...(args['replyToMessageId'] === undefined
      ? {}
      : { replyToMessageId: str(args['replyToMessageId'], 'replyToMessageId') }),
    ...(args['correlationId'] === undefined
      ? {}
      : { correlationId: str(args['correlationId'], 'correlationId') }),
    ...(args['summary'] === undefined ? {} : { summary: str(args['summary'], 'summary') }),
    ...(args['taskAccess'] === undefined
      ? {}
      : {
          taskAccess: enumArg(
            args['taskAccess'],
            ['read-only', 'write'],
            'taskAccess',
          ),
        }),
  }
  if (args['attachmentRefs'] !== undefined) {
    if (!Array.isArray(args['attachmentRefs'])) throw new Error('attachmentRefs 必须是字符串数组')
    body['attachmentRefs'] = args['attachmentRefs'].map((item, index) =>
      str(item, `attachmentRefs[${index}]`),
    )
  }
  return body
}

const TEAM_LEAD_TOOLS: readonly McpTool[] = [
  {
    name: 'propose_team',
    description:
      '在当前对话提出协作方案。用户确认前不会创建成员或启动 Worker；只有需要并行、隔离或不同专业能力时才使用。',
    inputSchema: {
      type: 'object',
      properties: TEAM_PROPOSAL_PROPERTIES,
      required: ['title', 'summary', 'groups', 'tasks', 'workerPermissionMode', 'maxConcurrentMembers'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, TEAM_PROPOSAL_KEYS)
      return daemonApi(ctx, '/api/team/mcp/proposals', {
        method: 'POST',
        body: JSON.stringify(args),
      })
    },
  },
  {
    name: 'update_team_proposal',
    description: '修改当前对话里尚未确认的协作方案；只传需要变化的字段。',
    inputSchema: {
      type: 'object',
      properties: TEAM_PROPOSAL_PROPERTIES,
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, TEAM_PROPOSAL_KEYS)
      const teamId = ctx.teamContext?.teamId
      if (!teamId) throw new Error('当前对话没有可修改的协作方案')
      return daemonApi(ctx, `/api/team/mcp/proposals/${encodeURIComponent(teamId)}`, {
        method: 'PATCH',
        body: JSON.stringify(args),
      })
    },
  },
  {
    name: 'cancel_team_proposal',
    description: '取消当前对话里尚未确认的协作方案。确认前没有任何成员或运行，取消不会删除历史记录。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(args, ctx) {
      exactArgs(args, [])
      const teamId = ctx.teamContext?.teamId
      if (!teamId) throw new Error('当前对话没有可取消的协作方案')
      return daemonApi(ctx, `/api/team/mcp/proposals/${encodeURIComponent(teamId)}/cancel`, {
        method: 'POST',
      })
    },
  },
  {
    name: 'list_available_agents',
    description:
      '列出本工作区已有智能体及其协作能力。优先选择 teamMemberEnabled 为 true 且 runtime 支持的智能体。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(args, ctx) {
      exactArgs(args, [])
      return daemonApi(ctx, '/api/team/mcp/agents')
    },
  },
  {
    name: 'get_team',
    description: '读取当前对话的团队状态：方案、工作组、成员、队列、汇报与运行状态。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(args, ctx) {
      exactArgs(args, [])
      return { state: ctx.teamContext?.state ?? null }
    },
  },
  {
    name: 'send_to_group',
    description:
      '向一个工作组派发任务。平台会在成员池里选具体成员；同一条任务只会交给一个成员。若任务需要写入尚未授权的只读工作组，会生成待用户确认的协作变更，不会提前入队。',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string' },
        ...INSTRUCTION_PROPERTIES,
      },
      required: ['groupId', 'body'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, ['groupId', ...Object.keys(INSTRUCTION_PROPERTIES)])
      return daemonApi(ctx, '/api/team/mcp/send', {
        method: 'POST',
        body: JSON.stringify({
          recipient: { kind: 'group', groupId: str(args['groupId'], 'groupId') },
          ...instructionBody(args),
        }),
      })
    },
  },
  {
    name: 'send_to_member',
    description:
      '向指定成员派发任务或追问；成员才会真正执行并提交汇报。写入任务超出成员所在工作组当前范围时会生成待确认变更。',
    inputSchema: {
      type: 'object',
      properties: {
        memberId: { type: 'string' },
        ...INSTRUCTION_PROPERTIES,
      },
      required: ['memberId', 'body'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, ['memberId', ...Object.keys(INSTRUCTION_PROPERTIES)])
      return daemonApi(ctx, '/api/team/mcp/send', {
        method: 'POST',
        body: JSON.stringify({
          recipient: { kind: 'member', memberId: str(args['memberId'], 'memberId') },
          ...instructionBody(args),
        }),
      })
    },
  },
  {
    name: 'add_team_member',
    description:
      '向已有工作组加入一名已有智能体。确认容量内会立即加入；容量已满时会自动生成待用户确认的扩容变更。',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        groupId: { type: 'string' },
        displayName: { type: 'string' },
        role: { type: 'string' },
        label: { type: 'string' },
      },
      required: ['agentId', 'groupId'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, ['agentId', 'groupId', 'displayName', 'role', 'label'])
      const body: Record<string, unknown> = {
        agentId: str(args['agentId'], 'agentId'),
        groupId: str(args['groupId'], 'groupId'),
      }
      if (args['displayName'] !== undefined) body['displayName'] = str(args['displayName'], 'displayName')
      if (args['role'] !== undefined) body['role'] = str(args['role'], 'role')
      if (args['label'] !== undefined) body['label'] = str(args['label'], 'label')
      return daemonApi(ctx, '/api/team/mcp/members', {
        method: 'POST',
        body: JSON.stringify(body),
      })
    },
  },
  {
    name: 'request_team_change',
    description:
      '申请超出当前已确认授权范围的协作变更：新增工作组、扩员、调整并发/访问权限/worktree 策略，或附带一项批准后才执行的任务。你只能提交申请，不能自行批准；用户批准前不会创建成员、切换工作区或投递任务。',
    inputSchema: {
      type: 'object',
      properties: TEAM_CHANGE_PROPERTIES,
      required: ['reason', 'summary'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, TEAM_CHANGE_KEYS)
      if (args['reason'] === undefined || args['summary'] === undefined) {
        throw new Error('request_team_change 需要 reason 和 summary')
      }
      return daemonApi(ctx, '/api/team/mcp/changes', {
        method: 'POST',
        body: JSON.stringify(args),
      })
    },
  },
  {
    name: 'read_report',
    description: '读取团队成员提交的汇报正文。只读。',
    inputSchema: {
      type: 'object',
      properties: { reportId: { type: 'string' } },
      required: ['reportId'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, ['reportId'])
      return daemonApi(
        ctx,
        `/api/team/mcp/reports/${encodeURIComponent(str(args['reportId'], 'reportId'))}`,
      )
    },
  },
  {
    name: 'end_team',
    description: '结束当前协作。只停止后续委派和执行，不删除成员、汇报、运行记录或产物。',
    inputSchema: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, ['reason'])
      return daemonApi(ctx, '/api/team/mcp/end', {
        method: 'POST',
        body: JSON.stringify(args['reason'] === undefined ? {} : { reason: str(args['reason'], 'reason') }),
      })
    },
  },
]

const TEAM_WORKER_TOOLS: readonly McpTool[] = [
  {
    name: 'get_my_task',
    description: '读取本次运行接手的团队任务与可信任务信封。只读。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(args, ctx) {
      exactArgs(args, [])
      return daemonApi(ctx, '/api/team/mcp/task')
    },
  },
  {
    name: 'send_to_lead',
    description: '向负责人提交本次任务的结果或进度。只能汇报当前运行接手的任务。',
    inputSchema: {
      type: 'object',
      properties: {
        body: { type: 'string' },
        outcome: { type: 'string', enum: ['progress', 'done', 'failed', 'blocked'] },
        replyToMessageId: { type: 'string' },
        summary: { type: 'string' },
        bodyFormat: { type: 'string', enum: ['text/markdown', 'application/json'] },
        attachmentRefs: { type: 'array', items: { type: 'string' } },
      },
      required: ['body', 'outcome'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, ['body', 'outcome', 'replyToMessageId', 'summary', 'bodyFormat', 'attachmentRefs'])
      const body: Record<string, unknown> = {
        body: str(args['body'], 'body'),
        outcome: enumArg(args['outcome'], ['progress', 'done', 'failed', 'blocked'], 'outcome'),
      }
      if (args['replyToMessageId'] !== undefined) {
        body['replyToMessageId'] = str(args['replyToMessageId'], 'replyToMessageId')
      }
      if (args['summary'] !== undefined) body['summary'] = str(args['summary'], 'summary')
      if (args['bodyFormat'] !== undefined) {
        body['bodyFormat'] = enumArg(
          args['bodyFormat'],
          ['text/markdown', 'application/json'],
          'bodyFormat',
        )
      }
      if (args['attachmentRefs'] !== undefined) {
        if (!Array.isArray(args['attachmentRefs'])) throw new Error('attachmentRefs 必须是字符串数组')
        body['attachmentRefs'] = args['attachmentRefs'].map((item, index) =>
          str(item, `attachmentRefs[${index}]`),
        )
      }
      return daemonApi(ctx, '/api/team/mcp/reports', {
        method: 'POST',
        body: JSON.stringify(body),
      })
    },
  },
  {
    name: 'read_team_report',
    description: '读取当前团队里的汇报正文。只读。',
    inputSchema: {
      type: 'object',
      properties: { reportId: { type: 'string' } },
      required: ['reportId'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      exactArgs(args, ['reportId'])
      return daemonApi(
        ctx,
        `/api/team/mcp/reports/${encodeURIComponent(str(args['reportId'], 'reportId'))}`,
      )
    },
  },
]

export function teamToolsForRole(role: 'lead' | 'worker'): readonly McpTool[] {
  return role === 'lead' ? TEAM_LEAD_TOOLS : TEAM_WORKER_TOOLS
}

export const TOOLS: McpTool[] = [
  {
    name: 'list_issues',
    description: '列出本机工作区里的任务（issue）。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: '按状态过滤，如 todo / in_progress / done' },
        search: { type: 'string', description: '标题子串检索' },
        limit: { type: 'number', description: '最多返回多少条，默认 50' },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      const qs = new URLSearchParams()
      if (typeof args['status'] === 'string') qs.set('status', args['status'])
      if (typeof args['search'] === 'string') qs.set('search', args['search'])
      qs.set('limit', String(typeof args['limit'] === 'number' ? args['limit'] : 50))
      return daemonApi(ctx, `/api/issues?${qs}`)
    },
  },
  {
    name: 'get_run',
    description: '读取一次执行的记录与终态。只读。',
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string' } },
      required: ['runId'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      return daemonApi(ctx, `/api/runs/${encodeURIComponent(str(args['runId'], 'runId'))}`)
    },
  },
  {
    name: 'list_run_audits',
    description: '读取某次 run 的审计链。只读。argv 已脱敏。',
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string' } },
      required: ['runId'],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const id = encodeURIComponent(str(args['runId'], 'runId'))
      return daemonApi(ctx, `/api/runs/${id}/audits`)
    },
  },
  {
    name: 'list_inbox',
    description: '读取通知中心。只读。只会有需要人介入或需要留意的事项。',
    inputSchema: {
      type: 'object',
      properties: {
        unreadOnly: { type: 'boolean', description: '只看未读，默认 true' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      const qs = new URLSearchParams()
      if (args['unreadOnly'] !== false) qs.set('unreadOnly', 'true')
      if (typeof args['limit'] === 'number') qs.set('limit', String(args['limit']))
      return daemonApi(ctx, `/api/inbox?${qs}`)
    },
  },
  {
    name: 'cost_report',
    description:
      '成本汇总：总额、按 agent、按类型，以及有多少条 run 没有上报用量。只读。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, ctx) {
      return daemonApi(ctx, '/api/costs')
    },
  },
  /*
   * ⚠️ 2026-11（D125）：这里原来是 `submit_report` 工具——对外那一侧的报告投递口
   *   （`POST /api/reports`，描述里写着"会走既有的审核流程：按 kind 路由给合适的
   *   审核 agent，产出结构化判决，再由判决触发有界动作"）。
   *
   *   那句话里的三段——路由、判决、动作——都已经退场（D123/D125），报告摄取
   *   整条链也一起删掉了 ⇒ 留着这个工具只会让调用方拿到 404，而工具描述还在
   *   承诺一套不存在的行为。
   */
]

export function findTool(name: string): McpTool | undefined {
  return TOOLS.find((t) => t.name === name)
}

/** MCP 的 tools/list 载荷。 */
export function toolsList(
  source: readonly McpTool[] = TOOLS,
): { tools: Array<Omit<McpTool, 'run'>> } {
  return {
    tools: source.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }
}

async function resolveActiveTools(
  ctx: ToolContext,
): Promise<{ tools: readonly McpTool[]; ctx: ToolContext }> {
  if (ctx.teamToken === undefined || ctx.teamToken.trim() === '') {
    return { tools: TOOLS, ctx }
  }
  const context = await daemonApi(ctx, '/api/team/mcp/context')
  if (
    context === null ||
    typeof context !== 'object' ||
    (context as { role?: unknown }).role !== 'lead' &&
      (context as { role?: unknown }).role !== 'worker'
  ) {
    throw new Error('daemon 返回了无法识别的团队身份')
  }
  const teamContext = context as TeamMcpContextResponse
  return {
    tools: teamToolsForRole(teamContext.role),
    ctx: { ...ctx, teamContext },
  }
}

/**
 * 处理一条 JSON-RPC 请求。
 *
 * 分成"协议层错误"与"工具层错误"两种，因为 MCP 客户端对它们的处理不同：
 *
 *   - **协议层**（未知方法、参数不对）→ JSON-RPC `error`，客户端应当报错；
 *   - **工具层**（daemon 没起来、issue 不存在）→ `result` 里带 `isError: true`，
 *     客户端会把它当作**工具的一次失败返回**交给模型，模型可以据此调整。
 *
 * 把所有失败都塞进 `error` 会让模型看不到失败原因，只能干瞪眼重试。
 */
export async function handleRequest(
  req: JsonRpcRequest,
  ctx: ToolContext,
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null
  const params = req.params ?? {}

  switch (req.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'agentdeck', version: '0.1.0' },
        },
      }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      // 通知没有响应——返回 null 让调用方什么都不回。
      return null

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} }

    case 'tools/list': {
      try {
        const active = await resolveActiveTools(ctx)
        return { jsonrpc: '2.0', id, result: toolsList(active.tools) }
      } catch (err) {
        return errorResponse(
          id,
          -32000,
          err instanceof Error ? err.message : String(err),
        )
      }
    }

    case 'tools/call': {
      const name = params['name']
      if (typeof name !== 'string') {
        return errorResponse(id, -32602, 'tools/call 需要 name')
      }
      let active: { tools: readonly McpTool[]; ctx: ToolContext }
      try {
        active = await resolveActiveTools(ctx)
      } catch (err) {
        return errorResponse(
          id,
          -32000,
          err instanceof Error ? err.message : String(err),
        )
      }
      const tool = active.tools.find((candidate) => candidate.name === name)
      if (!tool) {
        // 未知工具名要说清楚有哪些可用——别的 agent 只能靠这句话纠错
        return errorResponse(
          id,
          -32602,
          `未知工具 ${name}。可用：${active.tools.map((t) => t.name).join(', ')}`,
        )
      }
      const args = (params['arguments'] ?? {}) as Record<string, unknown>
      try {
        const out = await tool.run(args, active.ctx)
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          },
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `工具 ${name} 失败：${message}` }],
            isError: true,
          },
        }
      }
    }

    default:
      return errorResponse(id, -32601, `不支持的方法：${req.method}`)
  }
}

function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

/** 生成一个请求 id（测试与 CLI 用）。 */
export function newRequestId(): string {
  return ulid()
}
