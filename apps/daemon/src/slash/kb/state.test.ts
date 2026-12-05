import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { cleanup, makeTempDir } from '../../testing/tmp.ts'
import { KB_STATE_FILE, readKbState } from './state.ts'
import { KB_DIR } from './template.ts'

/*
 * 账本**读回来**这部分还住在这里。
 *
 * ⚠️ D443 之后，走目录 / 算指纹 / 算差集 / 写快照的那套算术已经搬进
 *   `.agentdeck/kb/platform/scan.mjs`——它的判据在 `platform-files.test.ts` 的
 *   「扫目录脚本（真跑）」那一组里（真跑脚本、看真账本），不再有 TS 单测。
 */

const dirs: string[] = []
after(async () => {
  for (const dir of dirs) await cleanup(dir)
})
async function tmp(name: string): Promise<string> {
  const dir = await makeTempDir(name)
  dirs.push(dir)
  return dir
}

describe('state.json：那本账', () => {
  /* 夹具直接写一份账：写账的动作现在归 `scan.mjs`（判据在 platform-files.test.ts） */
  async function writeLedger(root: string, ledger: Record<string, unknown>): Promise<void> {
    await mkdir(join(root, KB_DIR), { recursive: true })
    await writeFile(join(root, KB_DIR, KB_STATE_FILE), JSON.stringify(ledger), 'utf8')
  }

  test('读回来是同一份（键是相对路径，口径也记着）', async () => {
    const root = await tmp('kb-state-roundtrip')
    await writeLedger(root, {
      version: 1,
      generatedAt: '2026-12-06T00:01:11',
      extensions: ['md'],
      files: { 'a.md': { size: 4, fp: '2026-12-06T00:01:11 · aaaaaaaa' } },
    })
    const state = await readKbState(root)
    assert.equal(state?.version, 1)
    assert.deepEqual(Object.keys(state?.files ?? {}), ['a.md'])
    assert.deepEqual(state?.extensions, ['md'], '口径要记进来（下次不带参数就沿用它）')
    assert.match(state?.generatedAt ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
  })

  /*
   * ★★ D442：旧账本没有 `ingested` / `skipped` ⇒ 读成空。**不做自动迁移**——旧版那 398 条
   *   记的是"看到过"而不是"进过库"，当成已进库正好会把真正没进库的那 266 份藏起来。
   */
  test('★★ 旧账本没有 ingested / skipped ⇒ 读成空，不猜', async () => {
    const root = await tmp('kb-state-legacy')
    await writeLedger(root, {
      version: 1,
      generatedAt: '2026-12-06T00:01:11',
      extensions: ['md'],
      files: { 'a.md': { size: 4, fp: '2026-12-06T00:01:11 · aaaaaaaa' } },
    })
    const state = await readKbState(root)
    assert.deepEqual(state?.ingested, {})
    assert.deepEqual(state?.skipped, {})
  })

  /* 旧版账本没有 extensions 这一项 ⇒ null（调用方回落到默认后缀），不当成"空口径" */
  test('账本里没有 extensions ⇒ null', async () => {
    const root = await tmp('kb-state-no-ext')
    await mkdir(join(root, KB_DIR), { recursive: true })
    await writeFile(
      join(root, KB_DIR, KB_STATE_FILE),
      JSON.stringify({ version: 1, generatedAt: '', files: {} }),
      'utf8',
    )
    assert.equal((await readKbState(root))?.extensions, null)
  })

  test('没写过 / 写坏了 ⇒ null（不是抛错、也不是猜一份）', async () => {
    const root = await tmp('kb-state-missing')
    assert.equal(await readKbState(root), null)
    await mkdir(join(root, KB_DIR), { recursive: true })
    await writeFile(join(root, KB_DIR, KB_STATE_FILE), '{ 坏掉的 json', 'utf8')
    assert.equal(await readKbState(root), null)
    // 版本号不认识也算"读不懂"，不要拿它当基线
    await writeFile(join(root, KB_DIR, KB_STATE_FILE), JSON.stringify({ version: 2, files: {} }), 'utf8')
    assert.equal(await readKbState(root), null)
  })
})
