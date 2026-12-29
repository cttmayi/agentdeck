import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const EMPTY_GIT_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'agentdeck-git-config-'))
const EMPTY_GIT_CONFIG = join(EMPTY_GIT_CONFIG_DIR, 'config')
writeFileSync(EMPTY_GIT_CONFIG, '')
process.once('exit', () => rmSync(EMPTY_GIT_CONFIG_DIR, { recursive: true, force: true }))

const TEST_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'AgentDeck Test',
  GIT_AUTHOR_EMAIL: 'agentdeck@example.test',
  GIT_COMMITTER_NAME: 'AgentDeck Test',
  GIT_COMMITTER_EMAIL: 'agentdeck@example.test',
  GIT_CONFIG_GLOBAL: EMPTY_GIT_CONFIG,
  GIT_CONFIG_NOSYSTEM: '1',
}

export function git(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: TEST_ENV,
  }).trim()
}

export async function initializeGitRepository(path: string): Promise<string> {
  await mkdir(path, { recursive: true })
  git(['init', '-b', 'main'], path)
  git(['config', 'core.autocrlf', 'false'], path)
  git(['config', 'core.eol', 'lf'], path)
  await writeFile(join(path, 'README.md'), 'base\n')
  git(['add', 'README.md'], path)
  git(['commit', '-m', 'base'], path)
  return git(['rev-parse', 'HEAD'], path)
}
