/**
 * 版本号（D497）：`version` 来自根 `package.json`，`commit` 从 `.git` 读。
 *
 * 这组判据挡的是三种"看起来有、其实没有"的版本号：
 *   ① 版本号读不到时**不许猜**（猜一个 `0.0.0` 会让"这一版是什么"永远显示一个假答案）；
 *   ② `commit` 的三种真实形态都要认（松散 ref / `packed-refs` / 分离头指针）——
 *      只认第一种的话，`git gc` 之后每个开发者的提交号都会变成 `null`；
 *   ③ 不是 git 检出（整包分发）⇒ `null`，那是正常情况，不是缺陷。
 *
 * ⚠️ 真文件系统（仓库内 `.cache/test-tmp`），**不起 `git` 子进程**：
 *    这里造的是 `.git` 的那几个文本文件，正好也证明实现没在偷偷调 git。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { parseHead, parsePackedRefs, readGitCommit, readVersionInfo } from './version-info.ts'

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'

let base = ''
before(async () => {
  base = await makeTempDir('version-info')
})
after(async () => {
  await cleanup(base)
})

describe('★★ D497：版本号来源', () => {
  test('★ 本仓库自己的版本号读得出来，而且不是 0.0.0（那就是这次改的事）', async () => {
    const info = await readVersionInfo()
    assert.match(info.version ?? '', /^\d+\.\d+\.\d+/, '版本号应当是语义化版本')
    assert.notEqual(info.version, '0.0.0', 'D497 起有真的版本号了（`pnpm run release` 维护）')
  })

  test('★ 提交号读得出来，是 7 位十六进制（读不到就 null，不是空串）', async () => {
    const info = await readVersionInfo()
    if (info.commit !== null) assert.match(info.commit, /^[0-9a-f]{7}$/)
  })
})

describe('★★ D497：`.git` 的三种真实形态', () => {
  test('松散 ref（刚提交过的形态）', async () => {
    const dir = join(base, 'loose', '.git')
    await mkdir(join(dir, 'refs', 'heads'), { recursive: true })
    await writeFile(join(dir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
    await writeFile(join(dir, 'refs', 'heads', 'main'), `${SHA}\n`, 'utf8')
    assert.equal(await readGitCommit(dir), SHA.slice(0, 7))
  })

  test('★ packed-refs（`git gc` 之后 ref 进了包里）', async () => {
    const dir = join(base, 'packed', '.git')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
    await writeFile(
      join(dir, 'packed-refs'),
      ['# pack-refs with: peeled fully-peeled sorted', `${SHA} refs/heads/main`, `^${SHA}`, ''].join(
        '\n',
      ),
      'utf8',
    )
    assert.equal(await readGitCommit(dir), SHA.slice(0, 7))
  })

  test('★ 分离头指针（CI / `git checkout <sha>` 的形态）', async () => {
    const dir = join(base, 'detached', '.git')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'HEAD'), `${SHA}\n`, 'utf8')
    assert.equal(await readGitCommit(dir), SHA.slice(0, 7))
  })

  test('不是 git 检出（整包分发）⇒ null；坏内容也是 null，不许抛', async () => {
    const dir = join(base, 'nope', '.git')
    await mkdir(dir, { recursive: true })
    assert.equal(await readGitCommit(dir), null, '没有 HEAD')
    await writeFile(join(dir, 'HEAD'), '这不是任何一个合法形状\n', 'utf8')
    assert.equal(await readGitCommit(dir), null)
    await writeFile(join(dir, 'HEAD'), 'ref: refs/heads/不存在的分支\n', 'utf8')
    assert.equal(await readGitCommit(dir), null, 'ref 指的 branch 不存在，也没有 packed-refs')
  })

  test('`parseHead` / `parsePackedRefs` 是纯函数（两种形状各自说清）', () => {
    assert.deepEqual(parseHead('ref: refs/heads/main\n'), { ref: 'refs/heads/main', sha: null })
    assert.deepEqual(parseHead(`${SHA}\n`), { ref: null, sha: SHA })
    assert.deepEqual(parseHead('乱七八糟'), { ref: null, sha: null })
    const packed = ['# comment', `${SHA} refs/heads/main`, '^0000000', `deadbeef refs/tags/v1`].join(
      '\n',
    )
    assert.equal(parsePackedRefs(packed, 'refs/heads/main'), SHA)
    assert.equal(parsePackedRefs(packed, 'refs/tags/v1'), 'deadbeef')
    assert.equal(parsePackedRefs(packed, 'refs/heads/none'), null)
  })
})
