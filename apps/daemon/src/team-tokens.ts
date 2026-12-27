import { randomBytes } from 'node:crypto'
import type {
  ConversationId,
  RunId,
  TeamId,
  TeamMemberId,
  TeamMemberSegment,
  WorkspaceId,
} from '@agentdeck/protocol'

export interface LeadTeamTokenIdentity {
  kind: 'lead'
  workspaceId: WorkspaceId
  conversationId: ConversationId
  runId: RunId
  /** Run 启动时可能还没有团队；提案确认后通过 conversationId 解析具体团队。 */
  teamId: TeamId | null
}

export interface WorkerTeamTokenIdentity {
  kind: 'worker'
  workspaceId: WorkspaceId
  teamId: TeamId
  memberId: TeamMemberId
  segmentId: TeamMemberSegment['id']
  runId: RunId
}

export type TeamTokenIdentity = LeadTeamTokenIdentity | WorkerTeamTokenIdentity

export interface IssuedTeamToken {
  token: string
  identity: TeamTokenIdentity
}

/**
 * 进程内短期凭据。刻意不落盘：daemon 重启后旧 Run 的 MCP 子进程凭据一律失效，
 * 恢复中的任务必须由 Host 重新核对后签发新 token。
 */
export class TeamTokenRegistry {
  readonly #tokens = new Map<string, TeamTokenIdentity>()
  readonly #byRun = new Map<RunId, Set<string>>()

  issue(identity: TeamTokenIdentity): IssuedTeamToken {
    const token = `adt_${randomBytes(32).toString('base64url')}`
    this.#tokens.set(token, Object.freeze({ ...identity }))
    const runTokens = this.#byRun.get(identity.runId) ?? new Set<string>()
    runTokens.add(token)
    this.#byRun.set(identity.runId, runTokens)
    return { token, identity }
  }

  resolve(token: string): TeamTokenIdentity | null {
    return this.#tokens.get(token) ?? null
  }

  revokeToken(token: string): boolean {
    const identity = this.#tokens.get(token)
    if (!identity) return false
    this.#tokens.delete(token)
    const runTokens = this.#byRun.get(identity.runId)
    runTokens?.delete(token)
    if (runTokens?.size === 0) this.#byRun.delete(identity.runId)
    return true
  }

  revokeRun(runId: RunId): number {
    const tokens = this.#byRun.get(runId)
    if (!tokens) return 0
    let revoked = 0
    for (const token of tokens) {
      if (this.#tokens.delete(token)) revoked += 1
    }
    this.#byRun.delete(runId)
    return revoked
  }

  clear(): void {
    this.#tokens.clear()
    this.#byRun.clear()
  }

  get size(): number {
    return this.#tokens.size
  }
}
