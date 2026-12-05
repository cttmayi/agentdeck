import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { cleanup, makeTempDir } from '../../testing/tmp.ts'
import {
  KB_STATE_FILE,
  diffKbFiles,
  filesStillOnDisk,
  formatFingerprint,
  formatLocalTime,
  readKbState,
  scanKbTree,
  writeKbState,
} from './state.ts'
import { KB_DIR } from './template.ts'

/*
 * 平台替智能体做的算术：走目录、算指纹、比对三类变化、读写那本账。
 *
 * ⚠️ 这里全部是真的碰盘（仓库内临时目录夹具，落点 `.cache/test-tmp`；
 *   测试里不许用系统 tmp，见 `tests/test-safety.test.ts`）。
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
async function put(root: string, rel: string, content: string, mtime?: Date): Promise<void> {
  const abs = join(root, rel)
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content, 'utf8')
  if (mtime) {
    const { utimes } = await import('node:fs/promises')
    await utimes(abs, mtime, mtime)
  }
}

describe('formatFingerprint：指纹长什么样', () => {
  test('时间在前、sha 前 8 位在后，本地时间不带 Z', () => {
    const d = new Date(2025, 2, 14, 10, 22, 31)
    assert.equal(formatLocalTime(d), '2025-03-14T10:22:31')
    assert.equal(formatFingerprint(d, '1a2b3c4d'), '2025-03-14T10:22:31 · 1a2b3c4d')
  })

  test('个位数补零（不然按字符串比会错位）', () => {
    const d = new Date(2025, 0, 5, 9, 8, 7)
    assert.equal(formatLocalTime(d), '2025-01-05T09:08:07')
  })
})

describe('scanKbTree：走目录的固定规则', () => {
  test('只收口径内的后缀，路径用 / 分隔', async () => {
    const root = await tmp('kb-scan-ext')
    await put(root, 'a.md', '# a\n')
    await put(root, 'b.txt', 'b\n')
    await put(root, 'sub/c.md', '# c\n')
    const scan = await scanKbTree(root, ['md'])
    assert.deepEqual(Object.keys(scan.files).sort(), ['a.md', 'sub/c.md'])
    const both = await scanKbTree(root, ['md', 'txt'])
    assert.deepEqual(Object.keys(both.files).sort(), ['a.md', 'b.txt', 'sub/c.md'])
  })

  /*
   * ★ 这条是这套实现的底线：**平台自己的产出不能算资料**。
   *   反例：把 `.agentdeck/kb/index.md` 与 `wiki/*.md` 当成口径内的文件 ⇒ 下一轮
   *   差集里全是"平台自己昨天写的文件变了"，而且会把知识库喂给知识库。
   */
  test('.agentdeck 与点开头的目录一律不进去（平台自己的账也不算资料）', async () => {
    const root = await tmp('kb-scan-dot')
    await put(root, 'a.md', '# a\n')
    await put(root, `${KB_DIR}/index.md`, '# 索引\n')
    await put(root, `${KB_DIR}/wiki/x/y.md`, '# y\n')
    await put(root, '.git/config.md', 'not really\n')
    await put(root, 'node_modules/pkg/readme.md', '# dep\n')
    await put(root, 'dist/out.md', '# built\n')
    const scan = await scanKbTree(root, ['md'])
    assert.deepEqual(Object.keys(scan.files), ['a.md'])
  })

  test('大小写后缀都算（.MD 也是 md）', async () => {
    const root = await tmp('kb-scan-case')
    await put(root, 'A.MD', '# a\n')
    const scan = await scanKbTree(root, ['md'])
    assert.deepEqual(Object.keys(scan.files), ['A.MD'])
  })

  test('指纹随内容变、随 mtime 变', async () => {
    const root = await tmp('kb-scan-fp')
    await put(root, 'a.md', '# a\n', new Date(2025, 0, 1, 0, 0, 0))
    const first = await scanKbTree(root, ['md'])
    const fp1 = first.files['a.md']?.fp ?? ''
    assert.match(fp1, /^2025-01-01T00:00:00 · [0-9a-f]{8}$/)

    await put(root, 'a.md', '# a2\n', new Date(2025, 0, 1, 0, 0, 0))
    const second = await scanKbTree(root, ['md'])
    assert.notEqual(second.files['a.md']?.fp, fp1, '内容变了指纹必须变')

    await put(root, 'a.md', '# a2\n', new Date(2025, 0, 2, 0, 0, 0))
    const third = await scanKbTree(root, ['md'])
    assert.notEqual(third.files['a.md']?.fp, second.files['a.md']?.fp, '只动时间也要算"动过"')
  })

  test('符号链接不跟随，但会登记成跳过（口径内的那种）', async () => {
    const root = await tmp('kb-scan-link')
    await put(root, 'real.md', '# real\n')
    const { symlink } = await import('node:fs/promises')
    await symlink(join(root, 'real.md'), join(root, 'link.md'))
    const scan = await scanKbTree(root, ['md'])
    assert.deepEqual(Object.keys(scan.files), ['real.md'])
    assert.equal(scan.skipped.length, 1)
    assert.equal(scan.skipped[0]?.rel, 'link.md')
    assert.match(scan.skipped[0]?.reason ?? '', /符号链接/)
  })

  test('空路径 / 不存在的目录 ⇒ 空扫描，不抛', async () => {
    assert.deepEqual((await scanKbTree('', ['md'])).files, {})
    assert.deepEqual((await scanKbTree('/definitely/not/here', ['md'])).files, {})
  })

  /*
   * ★ 跳过原因里**不许出现绝对路径**：那些句子会原样进那段话、进聊天记录，而这段
   *   文案立过的规矩是"不写绝对路径"。反例（这条挡的就是它）：把 `err.message` 抄进去，
   *   Node 会给出 `ENOENT: …, scandir '/Users/x/notes'`。
   */
  test('跳过原因不带绝对路径（只认错误码，不抄 err.message）', async () => {
    const scan = await scanKbTree('/definitely/not/here', ['md'])
    for (const item of scan.skipped) {
      assert.ok(!item.reason.includes('/definitely'), `原因里漏了绝对路径：${item.reason}`)
      assert.ok(!/\//.test(item.reason.replace(/[.][a-z][a-z]/, '')), `原因里还有路径味道：${item.reason}`)
    }
    assert.match(scan.skipped[0]?.reason ?? '', /不存在/)
  })
})

describe('diffKbFiles：三类变化', () => {
  const scan = (files: Record<string, string>) => {
    const out: Record<string, { size: number; fp: string }> = {}
    for (const [rel, fp] of Object.entries(files)) out[rel] = { size: 1, fp }
    return { files: out, skipped: [], truncated: false }
  }
  /*
   * ★★ D442：基线是**已进库**（`ingested` + `skipped`），不是上一次的磁盘快照。
   *   夹具因此造的是"哪些进过库"——这和旧夹具（拿 files 当基线）不是一回事：
   *   平台看到过 ≠ 智能体做完过。
   */
  const ledger = (ingested: Record<string, string>, skipped: Record<string, string> = {}) => ({
    version: 1 as const,
    generatedAt: '',
    extensions: ['md'],
    files: scan(ingested).files,
    ingested: Object.fromEntries(Object.entries(ingested).map(([rel, fp]) => [rel, { fp, at: '2026-01-01T00:00:00' }])),
    skipped: Object.fromEntries(Object.entries(skipped).map(([rel]) => [rel, { reason: '看过、不入库', at: '2026-01-01T00:00:00' }])),
  })

  test('第一次（没有账本）⇒ 全是新增', () => {
    const diff = diffKbFiles(null, scan({ 'a.md': 'f1', 'b.md': 'f2' }))
    assert.deepEqual(diff, { added: ['a.md', 'b.md'], changed: [], deleted: [], outOfScope: [] })
  })

  /*
   * ★★ 这一条是 D442 的核心：**平台看到过、但智能体没记账 ⇒ 仍然算新增**。
   *   旧实现（拿 `prev.files` 当基线）在这里会说"没有变化"——上一趟被打断就永远补不回来了。
   */
  test('★★ 平台快照里有、但账本里没记 ⇒ 仍是新增（这是"账本说做过≠真做过"的解药）', () => {
    const prev = { ...ledger({}), files: scan({ 'a.md': 'f1' }).files }
    const diff = diffKbFiles(prev, scan({ 'a.md': 'f1' }))
    assert.deepEqual(diff.added, ['a.md'], '看到过不等于做完过')
  })

  test('★ `--skip` 过的按路径粘住：不再回到待处理', () => {
    const prev = ledger({}, { 'n.md': 'f1' })
    const diff = diffKbFiles(prev, scan({ 'a.md': 'f1', 'n.md': 'f1' }))
    assert.deepEqual(diff.added, ['a.md'])
    assert.ok(!diff.added.includes('n.md'), '跳过过的别再提')
  })

  test('指纹变了算变更、不见了算删除、多出来算新增', () => {
    const prev = ledger({ 'a.md': 'f1', 'b.md': 'f2' })
    const diff = diffKbFiles(prev, scan({ 'a.md': 'f1', 'b.md': 'f2-NEW', 'c.md': 'f3' }))
    assert.deepEqual(diff, { added: ['c.md'], changed: ['b.md'], deleted: [], outOfScope: [] })

    const removed = diffKbFiles(prev, scan({ 'a.md': 'f1' }))
    assert.deepEqual(removed, { added: [], changed: [], deleted: ['b.md'], outOfScope: [] })
  })

  /*
   * ★★ "删了"与"范围外"必须分成两档（使用者 2026-12：`/kb txt.` 然后 `/kb ,`）。
   *   上一次在册、这一次没扫到的路径，**盘上还在**的属于范围外；算成删除会让智能体
   *   把好页标成 Outdated，而硬规矩写的是"范围缩小 ⇒ 旧行保留"。
   */
  test('★★ 上次在册、这次没扫到：盘上还在 ⇒ 范围外（不是删除）', () => {
    const prev = { ...ledger({ 'a.txt': 'f1', 'b.txt': 'f2' }), extensions: ['txt'] }
    const diff = diffKbFiles(prev, scan({ 'x.md': 'f9' }), new Set(['a.txt']))
    assert.deepEqual(diff.deleted, ['b.txt'], '盘上没了的才叫删除')
    assert.deepEqual(diff.outOfScope, ['a.txt'], '盘上还在、只是这次没看它')
    assert.deepEqual(diff.added, ['x.md'])
  })

  test('一模一样 ⇒ 三类都空（"本轮没有文件变化"就是靠它）', () => {
    const files = scan({ 'a.md': 'f1' }).files
    const prev = ledger({ 'a.md': 'f1' })
    assert.deepEqual(diffKbFiles(prev, scan({ 'a.md': 'f1' })), {
      added: [],
      changed: [],
      deleted: [],
      outOfScope: [],
    })
  })

  test('清单按路径排序（两次跑出来的东西能直接用眼比）', () => {
    const diff = diffKbFiles(null, scan({ 'b.md': '1', 'a.md': '2', 'c/d.md': '3' }))
    assert.deepEqual(diff.added, ['a.md', 'b.md', 'c/d.md'])
  })
})

describe('filesStillOnDisk：还在不在盘上（区分"删了"与"范围外"）', () => {
  test('在的、不在的、以及路径带子目录的', async () => {
    const root = await tmp('kb-on-disk')
    await put(root, 'a.txt', 'a\n')
    await put(root, 'sub/b.txt', 'b\n')
    const found = await filesStillOnDisk(root, ['a.txt', 'sub/b.txt', 'gone.txt'])
    assert.deepEqual([...found].sort(), ['a.txt', 'sub/b.txt'])
    assert.equal(await filesStillOnDisk('', ['a.txt']).then((s) => s.size), 0)
  })
})

describe('state.json：那本账', () => {
  test('写一次、读回来是同一份（键是相对路径，口径也记着）', async () => {
    const root = await tmp('kb-state-roundtrip')
    await put(root, 'a.md', '# a\n')
    const scan = await scanKbTree(root, ['md'])
    await writeKbState(root, scan, ['md'])
    const state = await readKbState(root)
    assert.equal(state?.version, 1)
    assert.deepEqual(Object.keys(state?.files ?? {}), ['a.md'])
    assert.deepEqual(state?.extensions, ['md'], '口径要记进来（下次不带参数就沿用它）')
    assert.match(state?.generatedAt ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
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

  /*
   * ★ "加速器写不进去就算了"——这条是**故意**的：写失败只让下一轮多读几份（差集变大），
   *   而抛出会让使用者那句话发不出去。这里用"目录不可写"来钉住它不抛。
   */
  test('写不进去也不抛（账本只是加速器）', async () => {
    const root = await tmp('kb-state-unwritable')
    // 把知识库目录变成一个**普通文件**：往它里面写 state.json 必然失败
    await put(root, KB_DIR, 'not a dir\n')
    const scan = await scanKbTree(root, ['md'])
    await writeKbState(root, scan, ['md'])
    assert.equal(await readKbState(root), null)
  })
})
