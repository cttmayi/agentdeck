import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import type { TeamId, TeamMemberId } from '@agentdeck/protocol'
import {
  ensureTeamWorktree,
  inspectTeamRepository,
  TeamWorktreeError,
  teamWorktreeBranch,
  teamWorktreePath,
} from './team-worktree.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => cleanup(root)))
})

function git(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'AgentDeck Test',
      GIT_AUTHOR_EMAIL: 'agentdeck@example.test',
      GIT_COMMITTER_NAME: 'AgentDeck Test',
      GIT_COMMITTER_EMAIL: 'agentdeck@example.test',
    },
  }).trim()
}

async function repository(): Promise<{ root: string; workRoot: string; baseCommit: string }> {
  const root = await makeTempDir('team-worktree')
  roots.push(root)
  const repo = join(root, 'repo')
  const workRoot = join(root, 'work')
  await mkdir(repo, { recursive: true })
  await mkdir(workRoot, { recursive: true })
  git(['init', '-b', 'main'], repo)
  git(['config', 'core.autocrlf', 'false'], repo)
  await writeFile(join(repo, 'README.md'), 'base\n')
  git(['add', 'README.md'], repo)
  git(['commit', '-m', 'base'], repo)
  return { root, workRoot, baseCommit: git(['rev-parse', 'HEAD'], repo) }
}

describe('Team Git worktree', () => {
  test('从固定 commit 创建独立 worktree，并在校验一致后幂等复用', async () => {
    const { workRoot, baseCommit, root } = await repository()
    const repo = join(root, 'repo')
    const teamId = 'team-1' as TeamId
    const memberId = 'member-1' as TeamMemberId
    const first = await ensureTeamWorktree({
      workRoot,
      teamId,
      memberId,
      sourceWorkDir: repo,
      now: 100,
    })
    assert.equal(first.path, teamWorktreePath(workRoot, teamId, memberId))
    assert.equal(first.branch, teamWorktreeBranch(teamId, memberId))
    assert.equal(first.baseCommit, baseCommit)
    assert.equal(git(['rev-parse', 'HEAD'], first.path), baseCommit)
    assert.equal(git(['symbolic-ref', '--short', 'HEAD'], first.path), first.branch)
    assert.equal(await readFile(join(first.path, 'README.md'), 'utf8'), 'base\n')

    await writeFile(join(repo, 'README.md'), 'moved\n')
    git(['commit', '-am', 'move main'], repo)
    await writeFile(join(first.path, 'README.md'), 'worker change\n')

    const reused = await ensureTeamWorktree({
      workRoot,
      teamId,
      memberId,
      sourceWorkDir: repo,
      now: 200,
    })
    assert.equal(reused.path, first.path)
    assert.equal(reused.baseCommit, baseCommit, '复用不能把已有 worktree 移到可移动的新 HEAD')
    assert.equal(reused.dirty, true)
    assert.equal(git(['rev-parse', 'HEAD'], reused.path), baseCommit)
    assert.equal(await readFile(join(reused.path, 'README.md'), 'utf8'), 'worker change\n')
  })

  test('预期路径被非 worktree 占用时明确拒绝，不删除现场', async () => {
    const { workRoot, root } = await repository()
    const repo = join(root, 'repo')
    const teamId = 'team-conflict' as TeamId
    const memberId = 'member-conflict' as TeamMemberId
    const path = teamWorktreePath(workRoot, teamId, memberId)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'keep.txt'), 'keep')

    await assert.rejects(
      () =>
        ensureTeamWorktree({
          workRoot,
          teamId,
          memberId,
          sourceWorkDir: repo,
          now: 100,
        }),
      (err: unknown) => err instanceof TeamWorktreeError && err.code === 'worktree-path-conflict',
    )
    assert.equal(await readFile(join(path, 'keep.txt'), 'utf8'), 'keep')
  })

  test('分支已存在但不在预期路径时拒绝复用', async () => {
    const { workRoot, root } = await repository()
    const repo = join(root, 'repo')
    const teamId = 'team-branch' as TeamId
    const memberId = 'member-branch' as TeamMemberId
    git(['branch', teamWorktreeBranch(teamId, memberId)], repo)
    await assert.rejects(
      () =>
        ensureTeamWorktree({
          workRoot,
          teamId,
          memberId,
          sourceWorkDir: repo,
          now: 100,
        }),
      (err: unknown) => err instanceof TeamWorktreeError && err.code === 'worktree-branch-conflict',
    )
  })

  test('拒绝把已有 linked worktree 当团队源仓库再次嵌套', async () => {
    const { workRoot, root, baseCommit } = await repository()
    const repo = join(root, 'repo')
    const linked = join(root, 'linked')
    git(['worktree', 'add', '-b', 'linked-branch', linked, baseCommit], repo)
    await assert.rejects(
      () => inspectTeamRepository(linked),
      (err: unknown) => err instanceof TeamWorktreeError && err.code === 'source-is-linked-worktree',
    )
    await assert.rejects(
      () =>
        ensureTeamWorktree({
          workRoot,
          teamId: 'team-linked' as TeamId,
          memberId: 'member-linked' as TeamMemberId,
          sourceWorkDir: linked,
          now: 100,
        }),
      (err: unknown) => err instanceof TeamWorktreeError && err.code === 'source-is-linked-worktree',
    )
  })
})
