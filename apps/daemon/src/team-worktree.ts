import { execFile } from 'node:child_process'
import { access, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { TeamId, TeamMemberId, TeamWorktree } from '@agentdeck/protocol'

const execFileAsync = promisify(execFile)

export interface GitResult {
  stdout: string
  stderr: string
}

export type GitRunner = (args: readonly string[], cwd: string) => Promise<GitResult>

const defaultGitRunner: GitRunner = async (args, cwd) => {
  const result = await execFileAsync('git', [...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return { stdout: result.stdout, stderr: result.stderr }
}

export interface EnsureTeamWorktreeInput {
  workRoot: string
  teamId: TeamId
  memberId: TeamMemberId
  sourceWorkDir: string
  /** 已登记 worktree 的固定提交；重试时传入，避免跟随源仓库后来的 HEAD 漂移。 */
  baseCommit?: string
  now: number
}

export interface TeamRepoIdentity {
  repoRoot: string
  baseCommit: string
}

export class TeamWorktreeError extends Error {
  readonly code:
    | 'not-git-repository'
    | 'missing-work-dir'
    | 'source-is-linked-worktree'
    | 'invalid-path'
    | 'worktree-path-conflict'
    | 'worktree-branch-conflict'
    | 'git-command-failed'

  constructor(code: TeamWorktreeError['code'], message: string) {
    super(message)
    this.name = 'TeamWorktreeError'
    this.code = code
  }
}

export function teamWorktreePath(workRoot: string, teamId: TeamId, memberId: TeamMemberId): string {
  return resolve(workRoot, 'team-worktrees', safeSegment(teamId), safeSegment(memberId))
}

export function teamWorktreeBranch(teamId: TeamId, memberId: TeamMemberId): string {
  return `agentdeck/team/${safeSegment(teamId)}/${safeSegment(memberId)}`
}

export async function inspectTeamRepository(
  sourceWorkDir: string,
  runner: GitRunner = defaultGitRunner,
): Promise<TeamRepoIdentity> {
  if (!isAbsolute(sourceWorkDir)) {
    throw new TeamWorktreeError('missing-work-dir', `工作目录必须是绝对路径：${sourceWorkDir}`)
  }
  try {
    await access(sourceWorkDir, constants.R_OK)
  } catch {
    throw new TeamWorktreeError('missing-work-dir', `工作目录不存在或不可读：${sourceWorkDir}`)
  }

  let repoRoot: string
  let gitDir: string
  let commonDir: string
  let baseCommit: string
  try {
    repoRoot = (await runner(['rev-parse', '--show-toplevel'], sourceWorkDir)).stdout.trim()
    gitDir = resolve(repoRoot, (await runner(['rev-parse', '--git-dir'], sourceWorkDir)).stdout.trim())
    commonDir = resolve(
      repoRoot,
      (await runner(['rev-parse', '--git-common-dir'], sourceWorkDir)).stdout.trim(),
    )
    baseCommit = (await runner(['rev-parse', '--verify', 'HEAD'], repoRoot)).stdout.trim()
  } catch (err) {
    throw new TeamWorktreeError(
      'not-git-repository',
      `工作目录不是可用的 Git 仓库（需要已提交的 HEAD）：${sourceWorkDir}` +
        (err instanceof Error && err.message ? `（${err.message.split('\n')[0]}）` : ''),
    )
  }
  if (!isAbsolute(repoRoot) || !/^[0-9a-f]{40,64}$/i.test(baseCommit)) {
    throw new TeamWorktreeError('not-git-repository', `无法确定 Git 仓库根或固定提交：${sourceWorkDir}`)
  }
  if (gitDir !== commonDir) {
    throw new TeamWorktreeError(
      'source-is-linked-worktree',
      `工作目录已经是 Git worktree；不支持从 worktree 再嵌套创建：${repoRoot}`,
    )
  }
  return { repoRoot, baseCommit: baseCommit.toLowerCase() }
}

export async function ensureTeamWorktree(
  input: EnsureTeamWorktreeInput,
  options: { runner?: GitRunner } = {},
): Promise<TeamWorktree> {
  const runner = options.runner ?? defaultGitRunner
  if (!isAbsolute(input.workRoot)) {
    throw new TeamWorktreeError('invalid-path', `workRoot 必须是绝对路径：${input.workRoot}`)
  }
  const identity = await inspectTeamRepository(input.sourceWorkDir, runner)
  const path = teamWorktreePath(input.workRoot, input.teamId, input.memberId)
  const branch = teamWorktreeBranch(input.teamId, input.memberId)
  const rel = relative(identity.repoRoot, path)
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
    throw new TeamWorktreeError(
      'invalid-path',
      `团队 worktree 不能放在源仓库内部；请选择独立的工作根目录：${path}`,
    )
  }

  const exists = await pathExists(path)
  if (exists) {
    const existing = await inspectExistingWorktree(
      path,
      branch,
      input.baseCommit?.toLowerCase() ?? null,
      runner,
    )
    return {
      id: `wt-${input.teamId}-${input.memberId}`,
      teamId: input.teamId,
      memberId: input.memberId,
      repoRoot: identity.repoRoot,
      path,
      branch,
      baseCommit: existing.baseCommit,
      dirty: existing.dirty,
      status: 'ready',
      createdAt: input.now,
    }
  }

  const branchExists = await refExists(identity.repoRoot, `refs/heads/${branch}`, runner)
  if (branchExists) {
    throw new TeamWorktreeError(
      'worktree-branch-conflict',
      `分支 ${branch} 已存在，但没有落在预期 worktree 路径 ${path}；请人工核对后再继续`,
    )
  }

  const baseCommit = input.baseCommit?.toLowerCase() ?? identity.baseCommit
  if (!/^[0-9a-f]{7,64}$/.test(baseCommit)) {
    throw new TeamWorktreeError('git-command-failed', `worktree 固定提交格式不合法：${baseCommit}`)
  }
  try {
    await runner(['cat-file', '-e', `${baseCommit}^{commit}`], identity.repoRoot)
    await runner(['worktree', 'add', '-b', branch, path, baseCommit], identity.repoRoot)
  } catch (err) {
    throw new TeamWorktreeError(
      'git-command-failed',
      `创建 worktree 失败（${branch} → ${path}）：${messageOf(err)}`,
    )
  }

  const created = await inspectExistingWorktree(path, branch, baseCommit, runner).catch((err) => {
    throw new TeamWorktreeError(
      'git-command-failed',
      `worktree 已创建但无法验证固定提交与分支（${branch} → ${path}）：${messageOf(err)}`,
    )
  })
  return {
    id: `wt-${input.teamId}-${input.memberId}`,
    teamId: input.teamId,
    memberId: input.memberId,
    repoRoot: identity.repoRoot,
    path,
    branch,
    baseCommit: created.baseCommit,
    dirty: created.dirty,
    status: 'ready',
    createdAt: input.now,
  }
}

async function inspectExistingWorktree(
  path: string,
  branch: string,
  expectedCommit: string | null,
  runner: GitRunner,
): Promise<{ dirty: boolean; baseCommit: string }> {
  let actualRoot: string
  let actualBranch: string
  let actualCommit: string
  try {
    actualRoot = (await runner(['rev-parse', '--show-toplevel'], path)).stdout.trim()
    actualBranch = (await runner(['symbolic-ref', '--quiet', '--short', 'HEAD'], path)).stdout.trim()
    actualCommit = (await runner(['rev-parse', '--verify', 'HEAD'], path)).stdout.trim().toLowerCase()
  } catch (err) {
    throw new TeamWorktreeError(
      'worktree-path-conflict',
      `预期 worktree 路径已存在，但不是可复用的 Git worktree：${path}（${messageOf(err)}）`,
    )
  }
  const [expectedReal, actualReal] = await Promise.all([
    realpath(path).catch(() => resolve(path)),
    realpath(actualRoot).catch(() => resolve(actualRoot)),
  ])
  if (actualReal !== expectedReal) {
    throw new TeamWorktreeError(
      'worktree-path-conflict',
      `预期 worktree 路径不是独立仓库根：${path}（实际根：${actualRoot}）`,
    )
  }
  if (actualBranch !== branch) {
    throw new TeamWorktreeError(
      'worktree-path-conflict',
      `worktree 分支不一致：期望 ${branch}，实际 ${actualBranch || '（detached HEAD）'}`,
    )
  }
  if (expectedCommit !== null && actualCommit !== expectedCommit) {
    throw new TeamWorktreeError(
      'worktree-path-conflict',
      `worktree 固定提交不一致：期望 ${expectedCommit.slice(0, 7)}，实际 ${actualCommit.slice(0, 7)}`,
    )
  }
  let dirty = false
  try {
    dirty = (await runner(['status', '--porcelain'], path)).stdout.trim() !== ''
  } catch {
    dirty = false
  }
  return { dirty, baseCommit: actualCommit }
}

async function refExists(repoRoot: string, ref: string, runner: GitRunner): Promise<boolean> {
  try {
    await runner(['show-ref', '--verify', '--quiet', ref], repoRoot)
    return true
  } catch {
    return false
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '')
  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    throw new TeamWorktreeError('invalid-path', `团队或成员编号不能用作目录名：${JSON.stringify(value)}`)
  }
  return cleaned
}

function messageOf(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const stderr = 'stderr' in err && typeof err.stderr === 'string' ? err.stderr.trim() : ''
  if (stderr !== '') return stderr.split('\n')[0] ?? stderr
  return err.message.split('\n')[0] ?? err.message
}
