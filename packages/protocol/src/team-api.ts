import { z } from 'zod'
import {
  AgentId,
  ConversationId,
  RunId,
  TeamChangeId,
  TeamGroupId,
  TeamId,
  TeamMemberId,
  TeamMessageId,
  TeamReportId,
  TeamSegmentId,
  WorkspaceId,
} from './ids.ts'
import {
  TeamMessageDelivery,
  TeamReportBodyFormat,
  TeamMessageOutcome,
  TeamTaskAccess,
  TeamWorkerPermissionMode,
} from './enums.ts'
import {
  TeamParty,
  TeamChange,
  TeamChangeGroupPatch,
  TeamChangeInstruction,
  TeamChangeMember,
  TeamProposalGroup,
  TeamProposalTask,
  TeamState,
} from './entities.ts'

export const TeamProposalConfig = z.object({
  title: z.string().min(1).max(120),
  summary: z.string().min(1).max(4000),
  groups: z.array(TeamProposalGroup).min(1).max(16),
  tasks: z.array(TeamProposalTask).max(64),
  workerPermissionMode: TeamWorkerPermissionMode,
  maxConcurrentMembers: z.number().int().positive().max(64),
})
export type TeamProposalConfig = z.infer<typeof TeamProposalConfig>

export const UpdateTeamProposalRequest = TeamProposalConfig.partial()
export type UpdateTeamProposalRequest = z.infer<typeof UpdateTeamProposalRequest>

export const SendTeamInstructionRequest = z.object({
  recipient: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('group'), groupId: TeamGroupId }),
    z.object({ kind: z.literal('member'), memberId: TeamMemberId }),
  ]),
  body: z.string().min(1).max(1_000_000),
  delivery: TeamMessageDelivery.default('queue'),
  replyToMessageId: TeamMessageId.optional(),
  correlationId: z.string().min(1).max(200).optional(),
  summary: z.string().max(2000).optional(),
  attachmentRefs: z.array(z.string().min(1)).optional(),
  taskAccess: TeamTaskAccess.optional(),
})
export type SendTeamInstructionRequest = z.infer<typeof SendTeamInstructionRequest>

export const SendTeamReportRequest = z.object({
  body: z.string().min(1).max(8_000_000),
  outcome: TeamMessageOutcome,
  replyToMessageId: TeamMessageId.optional(),
  summary: z.string().max(2000).optional(),
  bodyFormat: TeamReportBodyFormat.default('text/markdown'),
  attachmentRefs: z.array(z.string().min(1)).optional(),
})
export type SendTeamReportRequest = z.infer<typeof SendTeamReportRequest>

export const AddTeamMemberRequest = z.object({
  agentId: AgentId,
  groupId: TeamGroupId,
  displayName: z.string().min(1).max(64).optional(),
  role: z.string().min(1).max(32).optional(),
  label: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),
})
export type AddTeamMemberRequest = z.infer<typeof AddTeamMemberRequest>

export const RequestTeamChangeRequest = z.object({
  reason: z.string().min(1).max(500),
  summary: z.string().min(1).max(2000),
  groups: z.array(TeamProposalGroup).max(16).default([]),
  groupPatches: z.array(TeamChangeGroupPatch).max(16).default([]),
  members: z.array(TeamChangeMember).max(16).default([]),
  maxConcurrentMembers: z.number().int().positive().max(64).optional(),
  workerPermissionMode: TeamWorkerPermissionMode.optional(),
  instruction: TeamChangeInstruction.nullable().optional(),
})
export type RequestTeamChangeRequest = z.infer<typeof RequestTeamChangeRequest>

export const EndTeamRequest = z.object({
  reason: z.string().max(500).default('负责人结束协作'),
})
export type EndTeamRequest = z.infer<typeof EndTeamRequest>

export const TeamActionReceipt = z.object({
  teamId: TeamId,
  state: z.enum(['pending', 'queued', 'accepted', 'running', 'completed', 'cancelled', 'failed', 'waiting']),
  changeId: TeamChangeId.optional(),
  messageId: TeamMessageId.optional(),
  runId: RunId.optional(),
  reportId: TeamReportId.optional(),
  queuePosition: z.number().int().nonnegative().optional(),
  queueReason: z.string().nullable().optional(),
})
export type TeamActionReceipt = z.infer<typeof TeamActionReceipt>

export const ConversationTeamsResponse = z.object({
  states: z.array(TeamState),
})
export type ConversationTeamsResponse = z.infer<typeof ConversationTeamsResponse>

export const TeamStateResponse = z.object({ state: TeamState })
export type TeamStateResponse = z.infer<typeof TeamStateResponse>

export const TeamChangeResponse = z.object({ state: TeamState, change: TeamChange })
export type TeamChangeResponse = z.infer<typeof TeamChangeResponse>

export const TeamMcpContextResponse = z.object({
  role: z.enum(['lead', 'worker']),
  workspaceId: WorkspaceId,
  conversationId: ConversationId.optional(),
  teamId: TeamId.optional(),
  memberId: TeamMemberId.optional(),
  segmentId: TeamSegmentId.optional(),
  runId: RunId,
  state: TeamState.nullable(),
})
export type TeamMcpContextResponse = z.infer<typeof TeamMcpContextResponse>

export const TeamAvailableAgent = z.object({
  id: AgentId,
  name: z.string(),
  runtimeKey: z.string(),
  runtimeSupported: z.boolean(),
  teamMemberEnabled: z.boolean(),
  teamLeadEnabled: z.boolean(),
  workDir: z.string().nullable(),
})
export type TeamAvailableAgent = z.infer<typeof TeamAvailableAgent>

export const TeamAvailableAgentsResponse = z.object({
  agents: z.array(TeamAvailableAgent),
})
export type TeamAvailableAgentsResponse = z.infer<typeof TeamAvailableAgentsResponse>

export { TeamParty }
