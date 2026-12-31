import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  AsyncQueue,
  type AgentBackend,
  type AgentMessage,
  type AgentSession,
  type ExecOptions,
} from '@agentdeck/agent-core'
import type { TeamProposalConfig, TeamState } from '@agentdeck/protocol'
import { startDaemon, type DaemonHandle } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(
  read: () => T | Promise<T | null | undefined | false>,
  description: string,
  timeoutMs = 60_000,
): Promise<Exclude<T, null | undefined | false>> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value !== null && value !== undefined && value !== false) {
      return value as Exclude<T, null | undefined | false>
    }
    if (Date.now() >= deadline) throw new Error(`等待超时：${description}`)
    await sleep(20)
  }
}

class MockTeamRun {
  readonly prompt: string
  readonly systemPrompt: string
  readonly #daemonUrl: string
  readonly #token: string
  readonly #finishResult: (status: 'completed' | 'failed', error?: string) => void
  #finished = false

  constructor(input: {
    prompt: string
    systemPrompt: string
    daemonUrl: string
    token: string
    finishResult: (status: 'completed' | 'failed', error?: string) => void
  }) {
    this.prompt = input.prompt
    this.systemPrompt = input.systemPrompt
    this.#daemonUrl = input.daemonUrl
    this.#token = input.token
    this.#finishResult = input.finishResult
  }

  async call(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const response = await fetch(`${this.#daemonUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${this.#token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok) {
      throw new Error(`mock LLM 调用 ${path} 失败：${response.status} ${JSON.stringify(payload)}`)
    }
    return payload ?? {}
  }

  finish(status: 'completed' | 'failed' = 'completed', error?: string): void {
    if (this.#finished) return
    this.#finished = true
    this.#finishResult(status, error)
  }
}

class ScriptedTeamBackend implements AgentBackend {
  readonly key = 'claude'
  readonly protocol = 'stream-json' as const
  readonly rejectDetectable = true
  readonly runs: MockTeamRun[] = []

  async probe(): Promise<{ available: boolean; command: string; cliVersion: string | null }> {
    return { available: true, command: 'claude', cliVersion: '0.0.0-team-mock' }
  }

  async execute(opts: ExecOptions): Promise<AgentSession> {
    const team = await this.#teamContext(opts)
    const queue = new AsyncQueue<AgentMessage>()
    queue.push({ type: 'text', content: 'mock LLM 已收到任务' })
    queue.close()
    const result = deferred<Awaited<AgentSession['result']>>()
    let lastActivity = Date.now()
    const finish = (status: 'completed' | 'failed', error?: string): void => {
      lastActivity = Date.now()
      result.resolve({
        status,
        output: status === 'completed' ? 'mock LLM 已完成' : '',
        error: error ?? (status === 'failed' ? 'mock LLM 模拟失败' : null),
        durationMs: 1,
        sessionId: `mock-${this.runs.length + 1}`,
        usage: null,
        exitCode: status === 'completed' ? 0 : 1,
      })
    }
    this.runs.push(new MockTeamRun({
      prompt: opts.prompt,
      systemPrompt: opts.systemPrompt ?? '',
      daemonUrl: team.daemonUrl,
      token: team.token,
      finishResult: finish,
    }))
    return {
      messages: queue,
      result: result.promise,
      async cancel() {
        finish('failed', 'mock LLM 已取消')
      },
      lastActivityAt: () => lastActivity,
    }
  }

  async waitForPrompt(text: string): Promise<MockTeamRun> {
    return await waitFor(
      () => this.runs.find((run) => run.prompt.includes(text)),
      `mock LLM 收到包含「${text}」的任务`,
    )
  }

  finishAll(): void {
    for (const run of this.runs) run.finish()
  }

  async #teamContext(opts: ExecOptions): Promise<{ daemonUrl: string; token: string }> {
    const flag = opts.managedAppend?.indexOf('--mcp-config') ?? -1
    const path = flag < 0 ? null : opts.managedAppend?.[flag + 1]
    if (!path) throw new Error('团队 Run 没有注入 MCP 配置')
    const config = JSON.parse(await readFile(path, 'utf8')) as {
      mcpServers?: {
        agentdeck?: {
          args?: string[]
          env?: { AGENTDECK_TEAM_TOKEN?: string }
        }
      }
    }
    const server = config.mcpServers?.agentdeck
    const urlFlag = server?.args?.indexOf('--daemon-url') ?? -1
    const daemonUrl = urlFlag < 0 ? undefined : server?.args?.[urlFlag + 1]
    const token = server?.env?.AGENTDECK_TEAM_TOKEN
    if (!daemonUrl || !token) throw new Error('团队 MCP 配置缺少 daemon URL 或 token')
    return { daemonUrl, token }
  }
}

interface TeamHarness {
  daemon: DaemonHandle
  backend: ScriptedTeamBackend
  dir: string
  leadAgentId: string
  workerAgentId: string
  conversationId: string
  get(path: string): Promise<Record<string, unknown>>
  post(path: string, body?: unknown): Promise<Record<string, unknown>>
  createTeam(config: TeamProposalConfig): Promise<TeamState>
  state(teamId: string): Promise<TeamState>
  runStatus(runId: string): Promise<string>
}

async function openTeamHarness(): Promise<TeamHarness> {
  const dir = await makeTempDir('team-mock-llm')
  const settingsPath = join(dir, 'user-claude', 'settings.json')
  await mkdir(join(dir, 'user-claude'), { recursive: true })
  await writeFile(settingsPath, JSON.stringify({ env: {} }), 'utf8')
  const backend = new ScriptedTeamBackend()
  const daemon = await startDaemon({
    dataDir: join(dir, 'data'),
    workRoot: join(dir, 'work'),
    port: 0,
    fsync: false,
    backend,
    claudeSettingsSource: settingsPath,
    onWarn: () => {},
    onInfo: () => {},
  })
  const request = async (path: string, method: string, body?: unknown): Promise<Record<string, unknown>> => {
    const init: RequestInit = {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
    }
    if (body !== undefined) init.body = JSON.stringify(body)
    const response = await fetch(`${daemon.url}${path}`, init)
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok) throw new Error(`${method} ${path} 失败：${response.status} ${JSON.stringify(payload)}`)
    return payload ?? {}
  }
  const get = (path: string): Promise<Record<string, unknown>> => request(path, 'GET')
  const post = (path: string, body: unknown = {}): Promise<Record<string, unknown>> => request(path, 'POST', body)

  const lead = await post('/api/agents', {
    name: 'Mock Lead',
    instructions: '',
    runtimeKey: 'claude',
    teamLeadEnabled: true,
    teamMemberEnabled: false,
  })
  const worker = await post('/api/agents', {
    name: 'Mock Worker',
    instructions: '',
    runtimeKey: 'claude',
    teamLeadEnabled: false,
    teamMemberEnabled: true,
  })
  const conversation = await post('/api/conversations', {
    agentId: lead['id'],
    text: '',
  }) as { conversation: { id: string } }
  const leadAgentId = String(lead['id'])
  const workerAgentId = String(worker['id'])
  const conversationId = conversation.conversation.id

  return {
    daemon,
    backend,
    dir,
    leadAgentId,
    workerAgentId,
    conversationId,
    get,
    post,
    async createTeam(config) {
      const turn = await post(`/api/conversations/${conversationId}/turns`, { text: '请创建一个测试团队' }) as {
        runId: string
      }
      const leadRun = await backend.waitForPrompt('请创建一个测试团队')
      await leadRun.call('/api/team/mcp/proposals', {
        ...config,
        groups: config.groups.map((group) => ({ ...group, agentId: workerAgentId })),
      })
      leadRun.finish()
      await waitFor(
        async () => (await get(`/api/runs/${turn.runId}`))['status'] === 'completed',
        '负责人提案 Run 完成',
      )
      const teams = await get(`/api/conversations/${conversationId}/teams`) as { states: TeamState[] }
      const proposed = teams.states.find((candidate) => candidate.proposal.status === 'pending')
      assert.ok(proposed)
      const confirmed = await post(`/api/teams/${proposed.id}/confirm`) as { state: TeamState }
      return confirmed.state
    },
    async state(teamId) {
      return (await get(`/api/teams/${teamId}`))['state'] as TeamState
    },
    async runStatus(runId) {
      return String((await get(`/api/runs/${runId}`))['status'])
    },
  }
}

async function closeTeamHarness(harness: TeamHarness): Promise<void> {
  harness.backend.finishAll()
  await harness.daemon.close()
  await cleanup(harness.dir)
}

function teamProposal(
  workerAgentId: string,
  input: {
    memberCount: number
    concurrencyLimit: number
    tasks: Array<{ id: string; instruction: string }>
  },
): TeamProposalConfig {
  const groupId = 'workers' as TeamProposalConfig['groups'][number]['id']
  return {
    title: 'Mock LLM 状态测试',
    summary: '验证成员、任务、汇报和队列的端到端状态。',
    groups: [{
      id: groupId,
      name: '执行组',
      agentId: workerAgentId as TeamProposalConfig['groups'][number]['agentId'],
      memberCount: input.memberCount,
      concurrencyLimit: input.concurrencyLimit,
      access: 'read-only',
      worktreePolicy: 'inherit',
    }],
    tasks: input.tasks.map((task) => ({
      id: task.id,
      targetGroupId: groupId,
      title: task.id,
      instruction: task.instruction,
      access: 'read-only',
      delivery: 'queue',
    })) as TeamProposalConfig['tasks'],
    workerPermissionMode: 'inherit',
    maxConcurrentMembers: input.memberCount,
  }
}

function instruction(state: TeamState, text: string): TeamState['messages'][number] {
  const found = state.messages.find((message) => message.messageKind === 'instruction' && message.body === text)
  assert.ok(found, `找不到任务：${text}`)
  return found
}

function memberOf(state: TeamState, task: TeamState['messages'][number]): TeamState['members'][number] {
  const segment = state.segments.find((candidate) => candidate.id === task.acceptedSegmentId)
  const member = state.members.find((candidate) => candidate.id === segment?.memberId)
  assert.ok(member)
  return member
}

describe('团队状态：mock LLM 端到端', () => {
  test('并行成员先汇报并结束后，自己的下一条任务立即被派发', async () => {
    const harness = await openTeamHarness()
    try {
      const active = await harness.createTeam(teamProposal(harness.workerAgentId, {
        memberCount: 2,
        concurrencyLimit: 2,
        tasks: [
          { id: 'task-a', instruction: 'TASK-A' },
          { id: 'task-b', instruction: 'TASK-B' },
          { id: 'task-c', instruction: 'TASK-C' },
        ],
      }))
      const first = instruction(active, 'TASK-A')
      const second = instruction(active, 'TASK-B')
      const queued = instruction(active, 'TASK-C')
      assert.equal(first.state, 'accepted')
      assert.equal(second.state, 'accepted')
      assert.equal(queued.state, 'queued')
      assert.equal(active.members.filter((member) => member.status === 'running').length, 2)

      const runA = await harness.backend.waitForPrompt('TASK-A')
      const runB = await harness.backend.waitForPrompt('TASK-B')
      assert.match(runA.systemPrompt, /团队中的成员/)
      assert.match(runA.systemPrompt, /只能读取共享工作区/)
      assert.match(runB.systemPrompt, /团队中的成员/)
      const memberA = memberOf(active, first)
      const memberB = memberOf(active, second)
      assert.notEqual(memberA.id, memberB.id)

      await runA.call('/api/team/mcp/reports', {
        body: 'TASK-A 已完成',
        outcome: 'done',
      })
      const leadFollowUp = await harness.backend.waitForPrompt('TASK-A 已完成')
      assert.match(leadFollowUp.systemPrompt, /团队负责人/)
      leadFollowUp.finish('completed')
      const reported = await harness.state(active.id)
      assert.equal(memberOf(reported, instruction(reported, 'TASK-A')).status, 'running')
      assert.ok(reported.messages.some(
        (message) =>
          message.messageKind === 'report' &&
          message.replyToMessageId === instruction(reported, 'TASK-A').id &&
          message.outcome === 'done',
      ))

      runA.finish('completed')
      const dispatched = await waitFor(
        async () => {
          const current = await harness.state(active.id)
          return instruction(current, 'TASK-C').state === 'accepted' ? current : null
        },
        '任务 A 结束后自动派发任务 C',
      )
      assert.equal(memberOf(dispatched, instruction(dispatched, 'TASK-C')).id, memberA.id)
      assert.equal(memberOf(dispatched, instruction(dispatched, 'TASK-B')).status, 'running')
      assert.equal(instruction(dispatched, 'TASK-A').acceptedRunOutcome, 'completed')
      await harness.backend.waitForPrompt('TASK-C')
    } finally {
      await closeTeamHarness(harness)
    }
  })

  test('失败、受阻、完成与无汇报分别落到正确的成员和系统提醒状态', async () => {
    const harness = await openTeamHarness()
    try {
      const active = await harness.createTeam(teamProposal(harness.workerAgentId, {
        memberCount: 4,
        concurrencyLimit: 4,
        tasks: [
          { id: 'task-reported-failed', instruction: 'REPORTED-FAILED' },
          { id: 'task-reported-blocked', instruction: 'REPORTED-BLOCKED' },
          { id: 'task-completed-no-report', instruction: 'COMPLETED-NO-REPORT' },
          { id: 'task-run-failed-no-report', instruction: 'RUN-FAILED-NO-REPORT' },
        ],
      }))
      const settle = new Map<string, (run: MockTeamRun) => Promise<void>>([
        ['REPORTED-FAILED', async (run) => {
          await run.call('/api/team/mcp/reports', { body: '执行失败', outcome: 'failed' })
          run.finish('completed')
        }],
        ['REPORTED-BLOCKED', async (run) => {
          await run.call('/api/team/mcp/reports', { body: '等待依赖', outcome: 'blocked' })
          run.finish('completed')
        }],
        ['COMPLETED-NO-REPORT', async (run) => run.finish('completed')],
        ['RUN-FAILED-NO-REPORT', async (run) => run.finish('failed')],
      ])
      while (settle.size > 0) {
        const next = await waitFor(
          () => {
            for (const [label, handler] of settle) {
              const run = harness.backend.runs.find((candidate) => candidate.prompt.includes(label))
              if (run) return { label, run, handler }
            }
            return null
          },
          '任一 Worker 任务启动',
        )
        settle.delete(next.label)
        await next.handler(next.run)
      }

      const settled = await waitFor(
        async () => {
          const current = await harness.state(active.id)
          const members = ['REPORTED-FAILED', 'REPORTED-BLOCKED', 'COMPLETED-NO-REPORT', 'RUN-FAILED-NO-REPORT']
            .map((body) => memberOf(current, instruction(current, body)))
          return members.every((member) => member.status !== 'running') ? current : null
        },
        '四个 Worker Run 全部收尾',
      )
      assert.equal(memberOf(settled, instruction(settled, 'REPORTED-FAILED')).status, 'error')
      assert.equal(memberOf(settled, instruction(settled, 'REPORTED-BLOCKED')).status, 'idle')
      assert.equal(memberOf(settled, instruction(settled, 'COMPLETED-NO-REPORT')).status, 'idle')
      assert.equal(memberOf(settled, instruction(settled, 'RUN-FAILED-NO-REPORT')).status, 'error')
      assert.equal(instruction(settled, 'REPORTED-FAILED').acceptedRunOutcome, 'completed')
      assert.equal(instruction(settled, 'REPORTED-BLOCKED').acceptedRunOutcome, 'completed')
      assert.equal(instruction(settled, 'COMPLETED-NO-REPORT').acceptedRunOutcome, 'completed')
      assert.equal(instruction(settled, 'RUN-FAILED-NO-REPORT').acceptedRunOutcome, 'failed')

      const terminalReports = settled.messages.filter(
        (message) =>
          message.messageKind === 'report' &&
          (message.outcome === 'failed' || message.outcome === 'blocked'),
      )
      assert.deepEqual(terminalReports.map((message) => message.outcome).sort(), ['blocked', 'failed'])
      const reminders = settled.messages.filter(
        (message) => message.messageKind === 'system' && message.summary === '成员运行结束，但没有终态汇报',
      )
      assert.equal(reminders.length, 2)
    } finally {
      await closeTeamHarness(harness)
    }
  })

  test('取消正在运行的任务后释放成员并继续派发队列', async () => {
    const harness = await openTeamHarness()
    try {
      const active = await harness.createTeam(teamProposal(harness.workerAgentId, {
        memberCount: 1,
        concurrencyLimit: 1,
        tasks: [
          { id: 'task-first', instruction: 'FIRST' },
          { id: 'task-second', instruction: 'SECOND' },
        ],
      }))
      const first = instruction(active, 'FIRST')
      assert.equal(first.state, 'accepted')
      assert.equal(instruction(active, 'SECOND').state, 'queued')
      assert.ok(first.acceptedRunId)
      await harness.backend.waitForPrompt('FIRST')

      await harness.post(`/api/runs/${first.acceptedRunId}/cancel`, {})
      await waitFor(
        async () => (await harness.runStatus(first.acceptedRunId!)) === 'cancelled',
        '首先运行的 Run 被取消',
      )
      const advanced = await waitFor(
        async () => {
          const current = await harness.state(active.id)
          return instruction(current, 'SECOND').state === 'accepted' ? current : null
        },
        '取消后自动派发下一条任务',
      )
      assert.equal(instruction(advanced, 'FIRST').state, 'cancelled')
      assert.equal(instruction(advanced, 'FIRST').acceptedRunOutcome, 'cancelled')
      const second = instruction(advanced, 'SECOND')
      assert.equal(memberOf(advanced, second).status, 'running')
      await harness.backend.waitForPrompt('SECOND')
    } finally {
      await closeTeamHarness(harness)
    }
  })
})
