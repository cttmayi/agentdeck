import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { cleanup, makeTempDir } from './tmp.ts'
import { git, initializeGitRepository } from './git.ts'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => cleanup(root)))
})

describe('Git 测试仓库夹具', () => {
  test('固定 LF 与提交身份，不继承宿主的 Windows 换行配置', async () => {
    const root = await makeTempDir('git-fixture')
    roots.push(root)
    const repo = join(root, 'repo')

    const commit = await initializeGitRepository(repo)

    assert.equal(commit, git(['rev-parse', 'HEAD'], repo))
    assert.equal(git(['config', '--local', '--get', 'core.autocrlf'], repo), 'false')
    assert.equal(git(['config', '--local', '--get', 'core.eol'], repo), 'lf')
    assert.equal(await readFile(join(repo, 'README.md'), 'utf8'), 'base\n')
  })
})
