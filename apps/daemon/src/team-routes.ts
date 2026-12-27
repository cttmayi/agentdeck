import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import {
  AddTeamMemberRequest,
  EndTeamRequest,
  RequestTeamChangeRequest,
  SendTeamInstructionRequest,
  SendTeamReportRequest,
  TeamProposalConfig,
  type TeamId,
  type TeamChangeId,
  type UpdateTeamProposalRequest,
} from '@agentdeck/protocol'
import { TeamRuleError } from '@agentdeck/domain'
import { readJsonBody, sendJson } from './http-io.ts'
import { TeamService, TeamServiceError, type SendInstructionInput } from './team-service.ts'
import type { LeadTeamTokenIdentity, TeamTokenIdentity } from './team-tokens.ts'

export interface TeamRouteDeps {
  service: TeamService
}

const DECODE = (value: string): string => decodeURIComponent(value)
const FORBIDDEN_IDENTITY_KEYS = new Set([
  'identity',
  'workspaceId',
  'runId',
  'memberId',
  'segmentId',
  'sender',
  'token',
])

export async function handleTeamRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  deps: TeamRouteDeps,
): Promise<boolean> {
  const { service } = deps
  try {
    const publicConversation = /^\/api\/conversations\/([^/]+)\/teams$/.exec(path)
    if (publicConversation) {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      const states = await service.listConversationTeams(DECODE(publicConversation[1]!) as never)
      sendJson(res, 200, { states })
      return true
    }

    const publicReport = /^\/api\/teams\/([^/]+)\/reports\/([^/]+)$/.exec(path)
    if (publicReport) {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      const state = await service.getTeam(DECODE(publicReport[1]!) as TeamId)
      const report = state?.reports.find((candidate) => candidate.id === DECODE(publicReport[2]!))
      if (!report) {
        sendJson(res, 404, { error: '汇报不存在', code: 'report_missing' })
        return true
      }
      sendJson(res, 200, { report })
      return true
    }

    const publicConfirmUndelivered = /^\/api\/teams\/([^/]+)\/messages\/([^/]+)\/confirm-undelivered$/.exec(path)
    if (publicConfirmUndelivered) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const teamId = DECODE(publicConfirmUndelivered[1]!) as TeamId
      const messageId = DECODE(publicConfirmUndelivered[2]!) as never
      sendJson(res, 200, {
        state: await service.confirmTeamMessageUndelivered(teamId, messageId),
      })
      return true
    }

    const publicChange = /^\/api\/teams\/([^/]+)\/changes\/([^/]+)\/(approve|decline)$/.exec(path)
    if (publicChange) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const teamId = DECODE(publicChange[1]!) as TeamId
      const changeId = DECODE(publicChange[2]!) as TeamChangeId
      sendJson(
        res,
        200,
        publicChange[3] === 'approve'
          ? await service.approveChange(teamId, changeId)
          : await service.declineChange(teamId, changeId),
      )
      return true
    }

    const publicMakeReadOnly = /^\/api\/teams\/([^/]+)\/proposal\/read-only$/.exec(path)
    if (publicMakeReadOnly) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const teamId = DECODE(publicMakeReadOnly[1]!) as TeamId
      sendJson(res, 200, { state: await service.makePendingProposalReadOnly(teamId) })
      return true
    }

    const publicWorktreeReadiness = /^\/api\/teams\/([^/]+)\/proposal\/worktree-readiness$/.exec(path)
    if (publicWorktreeReadiness) {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      const teamId = DECODE(publicWorktreeReadiness[1]!) as TeamId
      sendJson(res, 200, await service.pendingProposalWorktreeReadiness(teamId))
      return true
    }

    const publicActions = /^\/api\/teams\/([^/]+)(?:\/(confirm|cancel|end|instructions))?$/.exec(path)
    if (publicActions) {
      const teamId = DECODE(publicActions[1]!) as TeamId
      const action = publicActions[2] ?? null
      if (action === null) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        const state = await service.getTeam(teamId)
        if (!state) {
          sendJson(res, 404, { error: '团队不存在', code: 'team_missing' })
          return true
        }
        sendJson(res, 200, { state })
        return true
      }
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      if (action === 'confirm') {
        sendJson(res, 200, { state: await service.confirmTeam(teamId) })
        return true
      }
      if (action === 'cancel') {
        sendJson(res, 200, { state: await service.cancelPendingTeam(teamId) })
        return true
      }
      if (action === 'end') {
        const body = await readObject(req)
        sendJson(res, 200, { state: await service.endTeam(teamId, EndTeamRequest.parse(body)) })
        return true
      }
      const body = await readObject(req)
      const clientMessageId = optionalString(body['clientMessageId'], 'clientMessageId')
      const parsed = SendTeamInstructionRequest.parse(withoutFields(body, ['clientMessageId']))
      const input: SendInstructionInput = {
        recipient: parsed.recipient,
        body: parsed.body,
        delivery: parsed.delivery,
        ...(parsed.replyToMessageId ? { replyToMessageId: parsed.replyToMessageId } : {}),
        ...(parsed.correlationId ? { correlationId: parsed.correlationId } : {}),
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        ...(parsed.attachmentRefs ? { attachmentRefs: parsed.attachmentRefs } : {}),
        ...(parsed.taskAccess ? { taskAccess: parsed.taskAccess } : {}),
        ...(clientMessageId ? { clientMessageId } : {}),
      }
      sendJson(res, 200, await service.sendUserInstruction(teamId, input))
      return true
    }

    if (!path.startsWith('/api/team/mcp/')) return false
    return await handleMcpRoute(req, res, path, service)
  } catch (error) {
    sendRouteError(res, error)
    return true
  }
}

async function handleMcpRoute(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  service: TeamService,
): Promise<boolean> {
  const identity = authenticate(req, res, service)
  if (identity === null) return true

  if (path === '/api/team/mcp/context') {
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    sendJson(res, 200, await service.mcpContext(identity))
    return true
  }
  if (path === '/api/team/mcp/agents') {
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    sendJson(res, 200, { agents: await service.availableAgents(identity) })
    return true
  }
  if (path === '/api/team/mcp/task') {
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    if (identity.kind !== 'worker') throw new TeamServiceError('worker_required', '只有 Worker 可以读取本次任务', 403)
    sendJson(res, 200, await service.workerTask(identity))
    return true
  }
  const reportMatch = /^\/api\/team\/mcp\/reports\/([^/]+)$/.exec(path)
  if (reportMatch) {
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
    sendJson(res, 200, { report: await service.readReport(identity, DECODE(reportMatch[1]!)) })
    return true
  }
  if (path === '/api/team/mcp/proposals') {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    const lead = requireLead(identity)
    const body = rejectIdentityFields(await readObject(req))
    const state = await service.proposeTeam(lead, TeamProposalConfig.parse(body))
    sendJson(res, 201, { state })
    return true
  }
  const proposalMatch = /^\/api\/team\/mcp\/proposals\/([^/]+)(?:\/cancel)?$/.exec(path)
  if (proposalMatch) {
    const lead = requireLead(identity)
    const teamId = DECODE(proposalMatch[1]!) as TeamId
    const cancel = path.endsWith('/cancel')
    if (cancel) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      sendJson(res, 200, { state: await service.cancelProposal(lead, teamId) })
      return true
    }
    if (req.method !== 'PATCH') return methodNotAllowed(res, 'PATCH')
    const body = rejectIdentityFields(await readObject(req)) as UpdateTeamProposalRequest
    sendJson(res, 200, { state: await service.updateProposal(lead, teamId, body) })
    return true
  }
  if (path === '/api/team/mcp/send') {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    const lead = requireLead(identity)
    const body = rejectIdentityFields(await readObject(req))
    const clientMessageId = optionalString(body['clientMessageId'], 'clientMessageId')
    const parsed = SendTeamInstructionRequest.parse(withoutFields(body, ['clientMessageId']))
    const teamId = await service.currentLeadTeamId(lead)
    const input: SendInstructionInput = {
      recipient: parsed.recipient,
      body: parsed.body,
      delivery: parsed.delivery,
      ...(parsed.replyToMessageId ? { replyToMessageId: parsed.replyToMessageId } : {}),
      ...(parsed.correlationId ? { correlationId: parsed.correlationId } : {}),
      ...(parsed.summary ? { summary: parsed.summary } : {}),
      ...(parsed.attachmentRefs ? { attachmentRefs: parsed.attachmentRefs } : {}),
      ...(parsed.taskAccess ? { taskAccess: parsed.taskAccess } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
    }
    sendJson(res, 200, await service.sendInstruction(lead, teamId, input))
    return true
  }
  if (path === '/api/team/mcp/changes') {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    const lead = requireLead(identity)
    const body = rejectIdentityFields(await readObject(req))
    const parsed = RequestTeamChangeRequest.parse(body)
    const teamId = await service.currentLeadTeamId(lead)
    sendJson(res, 201, await service.requestChange(lead, teamId, parsed))
    return true
  }
  if (path === '/api/team/mcp/reports') {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    if (identity.kind !== 'worker') throw new TeamServiceError('worker_required', '只有 Worker 可以提交汇报', 403)
    const body = rejectIdentityFields(await readObject(req))
    const clientMessageId = optionalString(body['clientMessageId'], 'clientMessageId')
    const parsed = SendTeamReportRequest.parse(withoutFields(body, ['clientMessageId']))
    sendJson(res, 200, await service.report(identity, parsed, clientMessageId ?? undefined))
    return true
  }
  if (path === '/api/team/mcp/members') {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    const lead = requireLead(identity)
    const body = rejectIdentityFields(await readObject(req))
    const parsed = AddTeamMemberRequest.parse(body)
    const teamId = await service.currentLeadTeamId(lead)
    sendJson(res, 200, { state: await service.addMember(lead, teamId, parsed) })
    return true
  }
  if (path === '/api/team/mcp/end') {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
    const lead = requireLead(identity)
    const body = rejectIdentityFields(await readObject(req), new Set(['teamId']))
    const requested = optionalString(body['teamId'], 'teamId') as TeamId | null
    const teamId = requested ?? await service.currentLeadTeamId(lead)
    const parsed = EndTeamRequest.parse(withoutFields(body, ['teamId']))
    sendJson(res, 200, { state: await service.endTeam(teamId, parsed, lead) })
    return true
  }

  sendJson(res, 404, { error: '团队接口不存在', code: 'not_found' })
  return true
}

function authenticate(
  req: IncomingMessage,
  res: ServerResponse,
  service: TeamService,
): TeamTokenIdentity | null {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    sendJson(res, 401, { error: '缺少团队访问凭据', code: 'team_token_missing' })
    return null
  }
  const token = header.slice('Bearer '.length).trim()
  const identity = token === '' || /\s/.test(token) ? null : service.tokens.resolve(token)
  if (!identity) {
    sendJson(res, 401, { error: '团队访问凭据无效或已经过期', code: 'team_token_invalid' })
    return null
  }
  return identity
}

function requireLead(identity: TeamTokenIdentity): LeadTeamTokenIdentity {
  if (identity.kind !== 'lead') {
    throw new TeamServiceError('lead_required', '只有负责人可以使用这个团队工具', 403)
  }
  return identity
}

async function readObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readJsonBody(req)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TeamServiceError('bad_json', '请求体必须是 JSON 对象', 400)
  }
  return raw as Record<string, unknown>
}

function rejectIdentityFields(
  body: Record<string, unknown>,
  allowed: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const forbidden = Object.keys(body).filter(
    (key) => key === 'teamId' ? !allowed.has(key) : FORBIDDEN_IDENTITY_KEYS.has(key),
  )
  if (forbidden.length > 0) {
    throw new TeamServiceError(
      'identity_fields_forbidden',
      `团队工具不接受身份字段：${forbidden.join(', ')}`,
      400,
    )
  }
  return body
}

function withoutFields(
  body: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([key]) => !keys.includes(key)))
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TeamServiceError('bad_field', `${field} 必须是非空字符串`, 400)
  }
  return value.trim()
}

function methodNotAllowed(res: ServerResponse, allow: string): true {
  res.setHeader('allow', allow)
  sendJson(res, 405, { error: `只支持 ${allow}`, code: 'method_not_allowed' })
  return true
}

function sendRouteError(res: ServerResponse, error: unknown): void {
  if (error instanceof TeamServiceError) {
    sendJson(res, error.status, { error: error.message, code: error.code })
    return
  }
  if (error instanceof TeamRuleError) {
    sendJson(res, 409, { error: error.message, code: 'team_rule', details: error.details })
    return
  }
  if (error instanceof z.ZodError) {
    sendJson(res, 400, {
      error: error.issues.map((issue) => `${issue.path.join('.') || '请求体'}：${issue.message}`).join('；'),
      code: 'invalid_request',
    })
    return
  }
  if (error instanceof SyntaxError) {
    sendJson(res, 400, { error: '请求体不是合法 JSON', code: 'bad_json' })
    return
  }
  sendJson(res, 500, { error: error instanceof Error ? error.message : '团队服务内部错误', code: 'team_internal_error' })
}
