import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { makeTempDir, cleanup } from '../../testing/tmp.ts'
import {
  KB_CHECK_REL,
  KB_GUIDE_REL,
  KB_LIST_REL,
  KB_MARK_REL,
  KB_STAMP_REL,
  ensureKbPlatformFiles,
  kbPlatformFileText,
} from './platform-files.ts'
import { KB_CHECK_SCRIPT } from './check-script.ts'
import { KB_LIST_SCRIPT } from './list-script.ts'
import { KB_MARK_SCRIPT } from './mark-script.ts'
import { KB_STAMP_SCRIPT } from './stamp-script.ts'
import { collectKbFacts } from './index.ts'
import { scanKbTree, writeKbState } from './state.ts'
import { renderKbGuide } from './template.ts'

/**
 * **平台文件真的落进工作目录**（`.agentdeck/kb/platform/guide.md` + `check.mjs`）。
 *
 * 由来（使用者 2026-12：「可以复制一下文件到工作目录中…让返回 prompt 变得简单」）。这条路
 * 跟 D255（`material-seed.ts`）是同一条，所以要判三件事：
 *
 *   ① 两个文件**真的在盘上**、内容就是那两段（不是空壳、不是旧版）；
 *   ② 内容没变时**不重写**（不然人看"这个库什么时候动过"会被无意义地打乱）；
 *   ③ 自检脚本**真的能跑**——它会被复制到一个跟本仓库无关的目录里，只许用 node 内置模块。
 *      这一条只能靠真跑（`spawn node`）验，读源码看不出来。
 */
const dirs: string[] = []
after(async () => {
  for (const dir of dirs) await cleanup(dir)
})

async function workdir(name: string): Promise<string> {
  const dir = await makeTempDir(name)
  dirs.push(dir)
  return dir
}

/** 造一个"有页、有索引"的库，页头五行齐全。 */
async function seedKb(root: string): Promise<void> {
  const wiki = join(root, '.agentdeck/kb/wiki')
  await mkdir(join(wiki, 'health'), { recursive: true })
  await mkdir(join(root, 'notes'), { recursive: true })
  await writeFile(join(root, 'notes/a.md'), '# 资料 a\n\n心率 42K。\n', 'utf8')
  await writeFile(
    join(wiki, 'health', 'running.md'),
    [
      '> Topic: health',
      '> Summary: 跑步入门与心率分区',
      '> Sources: notes/a.md',
      '> Witnessed: 2025-03-14T10:22:31 · 1a2b3c4d',
      '> Updated: 2026-12-05',
      '',
      '# 跑步入门',
      '',
      '- 慢跑起步。',
      '',
      '## See Also',
      '',
      '- [力量训练](strength.md)',
      '',
    ].join('\n'),
    'utf8',
  )
  await writeFile(
    join(wiki, 'index.md'),
    [
      '# 知识库索引',
      '',
      '## health',
      '',
      '跑步与体能：入门、心率分区、恢复。',
      '',
      '| 页 | 一句话 | 更新于 |',
      '|---|---|---|',
      '| [跑步入门](health/running.md) | 跑步入门与心率分区 | 2026-12-05 |',
      '',
    ].join('\n'),
    'utf8',
  )
}

function runCheck(root: string): string {
  return execFileSync(process.execPath, [join(root, KB_CHECK_REL, '..', 'check.mjs'), root], {
    encoding: 'utf8',
  })
}

describe('平台文件落盘', () => {
  test('★ 两个文件真的在盘上，内容与生成的一致', async () => {
    const root = await workdir('kb-platform-write')
    const result = ensureKbPlatformFiles(root)
    assert.equal(result.ok, true)
    const expected = kbPlatformFileText()
    assert.equal(await readFile(join(root, KB_GUIDE_REL), 'utf8'), expected.guide)
    assert.equal(await readFile(join(root, KB_CHECK_REL), 'utf8'), expected.check)
    assert.equal(await readFile(join(root, KB_STAMP_REL), 'utf8'), expected.stamp)
    assert.equal(await readFile(join(root, KB_LIST_REL), 'utf8'), expected.list)
    assert.equal(await readFile(join(root, KB_MARK_REL), 'utf8'), expected.mark)
    assert.equal(expected.guide, renderKbGuide())
    assert.equal(expected.check, KB_CHECK_SCRIPT)
    assert.equal(expected.stamp, KB_STAMP_SCRIPT)
    assert.equal(expected.list, KB_LIST_SCRIPT)
    assert.equal(expected.mark, KB_MARK_SCRIPT)
  })

  test('★ 内容没变 ⇒ 不重写（mtime 不动）；内容变了 ⇒ 覆盖成新版', async () => {
    const root = await workdir('kb-platform-idempotent')
    ensureKbPlatformFiles(root)
    const guidePath = join(root, KB_GUIDE_REL)
    const first = (await import('node:fs')).statSync(guidePath, { bigint: true }).mtimeNs
    await new Promise((r) => setTimeout(r, 60))
    const again = ensureKbPlatformFiles(root)
    const second = (await import('node:fs')).statSync(guidePath, { bigint: true }).mtimeNs
    assert.equal(second, first, '内容一样就不该重写')
    assert.deepEqual(again.written, [], '第二个文件也没变 ⇒ 一个都不写')

    /* 智能体/人手改了它 ⇒ 下一次覆盖回平台版本（说明书抬头上已经写明会覆盖） */
    await writeFile(guidePath, '# 我自己改的\n', 'utf8')
    const third = ensureKbPlatformFiles(root)
    assert.equal(third.ok, true)
    assert.equal(await readFile(guidePath, 'utf8'), renderKbGuide(), '被改过的说明书要覆盖回平台版本')
  })

  test('★ 写不进去（目录被文件占了）⇒ ok:false，不抛错（命令照常发出去）', async () => {
    const root = await workdir('kb-platform-fail')
    /* 用一个普通文件占住 `.agentdeck/kb/platform` 这个名字 ⇒ mkdir 失败 */
    await mkdir(join(root, '.agentdeck/kb'), { recursive: true })
    await writeFile(join(root, '.agentdeck/kb/platform'), '不是我该待的地方', 'utf8')
    const result = ensureKbPlatformFiles(root)
    assert.equal(result.ok, false)
    assert.deepEqual(result.written, [])
  })
})

describe('自检脚本（真跑）', () => {
  test('★★ 干净的库 ⇒ 必须修为空、退出码 0', async () => {
    const root = await workdir('kb-check-clean')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const out = runCheck(root)
    assert.match(out, /知识库自检（只读）/)
    assert.match(out, /必须修（无）/)
    assert.match(out, /页 1 · 索引行 1/)
  })

  test('★★ 三种不一致都报出来，且 [MISSING] 明确说"别删那一行"', async () => {
    const root = await workdir('kb-check-dirty')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const wiki = join(root, '.agentdeck/kb/wiki')
    /* ① 盘上有页、索引里没有 */
    await mkdir(join(wiki, 'cooking'), { recursive: true })
    await writeFile(
      join(wiki, 'cooking', 'bread.md'),
      ['> Topic: cooking', '> Summary: 发面', '> Sources: notes/a.md', '> Witnessed: x', '> Updated: 2026-12-05', '', '# 面包', ''].join(
        '\n',
      ),
      'utf8',
    )
    /* ② 索引里有、盘上没有 */
    await writeFile(
      join(wiki, 'index.md'),
      '# 知识库索引\n\n| 页 | 一句话 | 更新于 |\n|---|---|---|\n| [跑步入门](health/running.md) | x | 2026-12-01 |\n| [旧页](health/gone.md) | y | 2026-11-01 |\n',
      'utf8',
    )
    const out = runCheck(root)
    assert.match(out, /缺索引行（盘上有这一页、索引里没有）：wiki\/cooking\/bread\.md/)
    assert.match(out, /\[MISSING\].*wiki\/health\/gone\.md/)
    assert.ok(out.includes('别删那一行'), '[MISSING] 要明说别删')
    /* ③ 更新于不一致（页头 2026-12-05 vs 索引 2026-12-01） */
    assert.match(out, /更新于不一致（以页头为准）：wiki\/health\/running\.md 页头 2026-12-05，索引里 2026-12-01/)
    /* ④ 死链（See Also 指向不存在的 strength.md） */
    assert.match(out, /死链：wiki\/health\/running\.md → strength\.md/)
  })

  test('★★ 页头缺行、Sources 指向的文件没了，都要报', async () => {
    const root = await workdir('kb-check-head')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const wiki = join(root, '.agentdeck/kb/wiki')
    await writeFile(
      join(wiki, 'health', 'running.md'),
      ['> Topic: health', '> Summary: 跑步', '> Sources: notes-but-gone.md', '> Updated: 2026-12-05', '', '# 跑步', ''].join('\n'),
      'utf8',
    )
    const out = runCheck(root)
    assert.match(out, /页头缺 Witnessed：wiki\/health\/running\.md/)
    assert.match(out, /Sources 指的文件不在了（相对资料根目录）：wiki\/health\/running\.md → notes-but-gone\.md/)
  })

  test('★★ 空库 / 只有索引没页 ⇒ 不崩、给人话（脚本永远不拦人）', async () => {
    const root = await workdir('kb-check-empty')
    ensureKbPlatformFiles(root)
    const out = runCheck(root)
    assert.match(out, /还没有任何页，也没有索引/)
    assert.equal(out.trim().length > 0, true)
  })

  test('★ 脚本自包含：只 import node 内置模块（复制到别的目录也能跑）', () => {
    const imports = [...KB_CHECK_SCRIPT.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '')
    for (const spec of imports) {
      assert.ok(spec.startsWith('node:'), `自检脚本 import 了非内置模块：${spec}`)
    }
    assert.ok(!KB_CHECK_SCRIPT.includes('@agentdeck'), '自检脚本不许引用本仓库的包')
    /* 也不能依赖本仓库的 TS：它到你目录里时，没有类型擦除这一层 */
    assert.ok(!KB_CHECK_SCRIPT.includes('.ts'), '自检脚本里不许出现 .ts 引用')
    assert.equal(existsSync(join('.cache', 'test-tmp')), true, '临时目录仍在仓库内（NFR）')
  })
})

/** 跑盖章脚本。 */
function runStamp(root: string): string {
  return execFileSync(process.execPath, [join(root, KB_STAMP_REL)], { encoding: 'utf8' })
}

/** 让平台真的记一份账（与 `/kb` 展开时同一段代码）。 */
async function ledgerFor(root: string): Promise<void> {
  const scan = await scanKbTree(root, ['md'])
  await writeKbState(root, scan, ['md'])
}

/** 账本里那份资料的真指纹（`scanKbTree` 算的是真哈希，不是夹具里写死的那串）。 */
async function ledgerFp(root: string, rel: string): Promise<string> {
  const state = JSON.parse(await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8')) as {
    files: Record<string, { fp: string }>
  }
  const fp = state.files[rel]?.fp ?? ''
  assert.ok(fp.length > 0, `账本里没有 ${rel}`)
  return fp
}

describe('指纹盖章脚本（真跑）', () => {
  test('★★ 页头没有 Witnessed ⇒ 跟在 Sources 后面插一行，指纹逐字来自账本', async () => {
    const root = await workdir('kb-stamp-insert')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    await ledgerFor(root)
    /* 把测试造的页头 Witnessed 拿掉：这正是"智能体只写了 Sources"的样子 */
    const pagePath = join(root, '.agentdeck/kb/wiki/health/running.md')
    const text = (await readFile(pagePath, 'utf8'))
      .split('\n')
      .filter((line) => !line.startsWith('> Witnessed:'))
      .join('\n')
    await writeFile(pagePath, text, 'utf8')

    const expected = await ledgerFp(root, 'notes/a.md')
    const out = runStamp(root)
    assert.match(out, /这次盖了 1 页/)
    const after = await readFile(pagePath, 'utf8').then((t) => t.split('\n'))
    const sourcesAt = after.findIndex((line) => line.startsWith('> Sources:'))
    const stampedAt = after.findIndex((line) => line.startsWith('> Witnessed:'))
    assert.equal(stampedAt, sourcesAt + 1, 'Witnessed 要跟在 Sources 后面（页头顺序不变）')
    assert.equal(after[stampedAt] ?? '', `> Witnessed: ${expected}`, '指纹要逐字照抄账本')
    /* 别的行一个字不动 */
    assert.equal(after.filter((l) => l.startsWith('> Updated:')).length, 1)
  })

  test('★★ 已有的 Witnessed 写错了 ⇒ 按账本覆盖；第二次跑一个字不改', async () => {
    const root = await workdir('kb-stamp-fix')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    await ledgerFor(root)
    const pagePath = join(root, '.agentdeck/kb/wiki/health/running.md')
    await writeFile(pagePath, (await readFile(pagePath, 'utf8')).replace('> Witnessed:', '> Witnessed: deadbeef'), 'utf8')

    const expected = await ledgerFp(root, 'notes/a.md')
    const first = runStamp(root)
    assert.match(first, /这次盖了 1 页/)
    assert.ok((await readFile(pagePath, 'utf8')).includes(`\n> Witnessed: ${expected}\n`), '写错的要覆盖回账本那串')

    const mtime = (await import('node:fs')).statSync(pagePath, { bigint: true }).mtimeNs
    await new Promise((r) => setTimeout(r, 60))
    const second = runStamp(root)
    assert.match(second, /本来就没问题 1 页/)
    const mtime2 = (await import('node:fs')).statSync(pagePath, { bigint: true }).mtimeNs
    assert.equal(mtime2, mtime, '盖过了就不许再写（不然每一轮都在改盘）')
  })

  test('★★ Sources 里有对不上账的路径 ⇒ 整页跳过并报出来（不许盖残缺的一一对应）', async () => {
    const root = await workdir('kb-stamp-missing')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    await ledgerFor(root)
    const pagePath = join(root, '.agentdeck/kb/wiki/health/running.md')
    await writeFile(pagePath, (await readFile(pagePath, 'utf8')).replace('notes/a.md', 'notes/a.md, notes/不存在.md, 体检.txt'), 'utf8')
    const before = await readFile(pagePath, 'utf8')

    const out = runStamp(root)
    assert.match(out, /没盖的（只报不改，你自己看）/)
    assert.match(out, /这些来源不在平台的账本里.*notes\/不存在\.md、体检\.txt/)
    assert.equal(await readFile(pagePath, 'utf8'), before, '一页有问题就整页不动')
  })

  test('★ 没有账本 ⇒ 说一句就退出（不崩、不改盘）', async () => {
    const root = await workdir('kb-stamp-noleger')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const out = runStamp(root)
    assert.match(out, /读不到平台的账本/)
  })

  test('★ 盖章脚本自包含：只 import node 内置模块', () => {
    const imports = [...KB_STAMP_SCRIPT.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '')
    for (const spec of imports) assert.ok(spec.startsWith('node:'), `盖章脚本 import 了非内置模块：${spec}`)
    assert.ok(!KB_STAMP_SCRIPT.includes('@agentdeck'), '盖章脚本不许引用本仓库的包')
  })
})

/*
 * ★★ D440：资料 → 页 的覆盖对账。
 *   起因是一句真实的发现：使用者那个库 `state.json` 记着 398 份资料，但 39 页的页头
 *   `Sources` 只提到 132 份 ⇒ **266 份从没进过库**，而当时的 `check.mjs` 只查"索引 ↔ 页"，
 *   一句话都不会说。提示词里那条安全阀（"没被任何页提到 ⇒ 按新增处理"）因此没有机器证据。
 */
describe('覆盖对账：资料有没有进库（D440 / D442 双向核对）', () => {
  /** 写账本 + 按需把若干份标成"已进库"（指纹取快照里那份，与 `mark.mjs` 同一口径）。 */
  async function seedWithLedger(
    root: string,
    extra: readonly string[],
    ingestedRels: readonly string[] = [],
  ): Promise<void> {
    await seedKb(root)
    ensureKbPlatformFiles(root)
    for (const rel of extra) {
      await mkdir(join(root, rel, '..'), { recursive: true })
      await writeFile(join(root, rel), '# 另一份\n', 'utf8')
    }
    const scan = await scanKbTree(root, ['md'])
    await writeKbState(root, scan, ['md'])
    if (ingestedRels.length > 0) {
      const statePath = join(root, '.agentdeck/kb/state.json')
      const state = JSON.parse(await readFile(statePath, 'utf8')) as {
        files: Record<string, { fp: string }>
        ingested?: Record<string, { fp: string; at: string }>
      }
      state.ingested = state.ingested ?? {}
      for (const rel of ingestedRels) {
        const fp = state.files[rel]?.fp ?? ''
        if (fp.length > 0) state.ingested[rel] = { fp, at: '2026-01-01T00:00:00' }
      }
      await writeFile(statePath, JSON.stringify(state, null, 2), 'utf8')
    }
  }

  test('★★ 扫描看到、账上没记 ⇒ 「还没进库」点名（缺口不能是静默的）', async () => {
    const root = await workdir('kb-cover-missing')
    await seedWithLedger(root, ['notes/b.md', 'notes/c.md'])
    const out = runCheck(root)
    assert.match(out, /还没进库（这次扫描看到、账上既没进库也没跳过 ⇒ 按新增处理）：3/)
    assert.match(out, /notes\/b\.md/)
    assert.match(out, /notes\/c\.md/)
    assert.match(out, /完了用 mark\.mjs 记账/)
  })

  test('★★ 账上记了进库、却没有任何页提到 ⇒ 「记了假账」（这是 D442 双向核对的价值）', async () => {
    const root = await workdir('kb-cover-falseclaim')
    /* notes/a.md 被页头 Sources 提到 ⇒ 可以记账；notes/b.md 没有任何页提到 ⇒ 记了就是假账 */
    await seedWithLedger(root, ['notes/b.md', 'notes/c.md'], ['notes/a.md', 'notes/b.md'])
    const out = runCheck(root)
    assert.match(out, /记了假账（账上写了"已进库"、但没有任何一页的 Sources 提到）：1/)
    assert.match(out, /notes\/b\.md/)
    assert.ok(!out.includes('· notes/a.md') || out.indexOf('· notes/a.md') > out.indexOf('记了假账'), 'a.md 有页，不该算假账')
  })

  test('★★ 全都进过库 ⇒ 还没进库与假账都是「无」', async () => {
    const root = await workdir('kb-cover-full')
    await seedWithLedger(root, [], ['notes/a.md'])
    const out = runCheck(root)
    assert.match(out, /还没进库（.*）：无/)
    assert.match(out, /记了假账（.*）：无/)
  })

  test('★ Sources 里写了账本没有的路径 ⇒ 建议修里点名（多半是路径写错或不在后缀范围）', async () => {
    const root = await workdir('kb-cover-bogus')
    await seedWithLedger(root, [])
    const pagePath = join(root, '.agentdeck/kb/wiki/health/running.md')
    await writeFile(pagePath, (await readFile(pagePath, 'utf8')).replace('notes/a.md', 'notes/a.md, notes/写错了.md'), 'utf8')
    const out = runCheck(root)
    assert.match(out, /Sources 里写了、但平台账本里没有/)
    assert.match(out, /notes\/写错了\.md/)
  })

  test('★ 没有账本 ⇒ 这一档直说查不了（而不是假装没问题）', async () => {
    const root = await workdir('kb-cover-noLedger')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const out = runCheck(root)
    assert.match(out, /还没进库：查不了/)
  })
})

/*
 * ★★ D441：清单脚本——**纯格式化 + 只读**。数据全来自平台写的 `state.json`，
 *   它既不扫盘、也不写盘，所以它挂了也伤不到知识库。判据全都"真跑脚本、看真输出"。
 */
describe('清单脚本（真跑）', () => {
  async function seedRun(root: string): Promise<void> {
    await seedKb(root)
    ensureKbPlatformFiles(root)
    await writeFile(join(root, 'notes/b.md'), '# b\n', 'utf8')
    await writeFile(join(root, 'notes/c.txt'), '# 不在后缀范围\n', 'utf8')
    const scan = await scanKbTree(root, ['md'])
    await writeKbState(root, scan, ['md'], {
      phase: 'update',
      extensions: ['md'],
      diff: { added: ['notes/b.md'], changed: ['notes/a.md'], deleted: [], outOfScope: ['notes/c.txt'] },
      skipped: [{ rel: 'notes/图.png', reason: '后缀不在范围内' }],
      truncated: false,
    })
  }

  function runList(root: string, ...args: string[]): string {
    return execFileSync(process.execPath, [join(root, KB_LIST_REL), ...args], { encoding: 'utf8' })
  }

  test('★★ 默认打出这一趟的报告：相位 + 后缀 + 四档 + 跳过', async () => {
    const root = await workdir('kb-list-default')
    await seedRun(root)
    const before = await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8')
    const out = runList(root)
    assert.match(out, /相位 update · 后缀 \.md · 口径内 2 份/)
    assert.match(out, /变化：新增 1 \/ 变更 1 \/ 删除 0/)
    assert.match(out, /新增（要读、要建页）（1）\n  notes\/b\.md/)
    assert.match(out, /变更（要重读，页面要更）（1）\n  notes\/a\.md  \(\d{4}-\d{2}-\d{2}T[\d:]+ · [0-9a-f]{8}\)/)
    assert.match(out, /范围外（在盘上、但不在这次后缀里/)
    assert.match(out, /跳过（没算指纹，1 份）\n  notes\/图\.png/)
    /* 只读：跑完之后账本一个字节都没变 */
    assert.equal(await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8'), before)
  })

  test('★★ `--files` 给口径内的全部文件（建库那一轮要的就是它）', async () => {
    const root = await workdir('kb-list-files')
    await seedRun(root)
    const out = runList(root, '--files')
    assert.match(out, /口径内的全部文件（2）/)
    assert.match(out, /  notes\/a\.md/)
  })

  test('★ 只看一档 + `--limit` 截断并如实说还剩多少', async () => {
    const root = await workdir('kb-list-one')
    await seedRun(root)
    const one = runList(root, '--added')
    assert.match(one, /新增（要读、要建页）（1）/)
    assert.ok(!one.includes('变更（要重读'), '只看一档时别的档不该出现')
    const limited = runList(root, '--files', '--limit', '1')
    assert.match(limited, /…还有 1 份没有列出/, '截断了就要如实说还剩多少')
  })

  test('★ 旧账本（没有 lastRun）⇒ 明说读不到报告，只给全部文件', async () => {
    const root = await workdir('kb-list-legacy')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const scan = await scanKbTree(root, ['md'])
    await writeKbState(root, scan, ['md'])
    const out = runList(root)
    assert.match(out, /账本里没有上一趟的报告/)
    assert.match(out, /口径内的文件（1）/)
  })

  test('★ 清单脚本自包含：只 import node 内置模块', () => {
    const imports = [...KB_LIST_SCRIPT.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '')
    for (const spec of imports) assert.ok(spec.startsWith('node:'), `清单脚本 import 了非内置模块：${spec}`)
    assert.ok(!KB_LIST_SCRIPT.includes('@agentdeck'), '清单脚本不许引用本仓库的包')
  })
})

/*
 * ★★ D442：记账脚本——**智能体唯一的笔**。它写账本的 `ingested` / `skipped`，
 *   这两本就是下一趟"只读变化过的那几份"的基线。判据全都真跑脚本、看真账。
 */
describe('记账脚本（真跑）', () => {
  async function seed(root: string, files: readonly string[]): Promise<void> {
    await seedKb(root)
    ensureKbPlatformFiles(root)
    for (const rel of files) {
      await mkdir(join(root, rel, '..'), { recursive: true })
      await writeFile(join(root, rel), '# 资料\n', 'utf8')
    }
    const scan = await scanKbTree(root, ['md'])
    await writeKbState(root, scan, ['md'])
  }

  function runMark(root: string, ...args: string[]): string {
    return execFileSync(process.execPath, [join(root, KB_MARK_REL), ...args], { encoding: 'utf8' })
  }

  async function ledgerOf(root: string): Promise<{
    files: Record<string, { fp: string }>
    ingested?: Record<string, { fp: string; at: string }>
    skipped?: Record<string, { reason: string; at: string }>
  }> {
    return JSON.parse(await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8'))
  }

  test('★★ `--files` 记账：指纹取的是快照里那份（不重新算），并在下一趟差集里生效', async () => {
    const root = await workdir('kb-mark-files')
    await seed(root, ['notes/b.md'])
    const before = await ledgerOf(root)
    const out = runMark(root, '--files', 'notes/a.md', 'notes/b.md')
    assert.match(out, /这次记上 2 条/)
    const after = await ledgerOf(root)
    assert.equal(after.ingested?.['notes/a.md']?.fp, before.files['notes/a.md']?.fp, '指纹要照抄快照')
    assert.match(after.ingested?.['notes/a.md']?.at ?? '', /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)

    /* ★ 记完之后、等索引也在 ⇒ 更新相位的差集就没有"新增"了（这是整件事的收益） */
    await writeFile(join(root, '.agentdeck/kb/wiki/index.md'), '# 知识库索引\n', 'utf8')
    const again = await collectKbFacts(root, '')
    assert.equal(again.phase, 'update')
    assert.deepEqual(again.diff.added, [], '记过账的不该再算新增')
  })

  test('★★ `--skip` 记账：以后不再回到待处理；`--unskip` 撤回来', async () => {
    const root = await workdir('kb-mark-skip')
    await seed(root, [])
    await writeFile(join(root, 'notes/旧闻.md'), '# 旧闻\n', 'utf8')
    /* 快照里先要有它 */
    await collectKbFacts(root, '')
    const out = runMark(root, '--skip', 'notes/旧闻.md', '--reason', '时事，不入库')
    assert.match(out, /这次记上 1 条/)
    assert.match((await ledgerOf(root)).skipped?.['notes/旧闻.md']?.reason ?? '', /时事，不入库/)

    const facts = await collectKbFacts(root, '')
    assert.ok(!facts.diff.added.includes('notes/旧闻.md'), '跳过的不该再回到新增')

    runMark(root, '--unskip', 'notes/旧闻.md')
    const back = await collectKbFacts(root, '')
    assert.ok(back.diff.added.includes('notes/旧闻.md'), '撤回来之后就还是待处理')
  })

  test('★★ 不在快照里的路径 ⇒ 拒绝并报出来（不许往账上写不认识的东西）', async () => {
    const root = await workdir('kb-mark-unknown')
    await seed(root, [])
    const out = runMark(root, '--files', 'notes/不存在.md')
    assert.match(out, /没记的（只报不写，你自己看）/)
    assert.match(out, /不在这次的快照里/)
    assert.equal(Object.keys((await ledgerOf(root)).ingested ?? {}).length, 0)
  })

  test('★★ `--from-pages`：旧库按页头 Sources 补账（那 266 份没进库的仍然照旧显示）', async () => {
    const root = await workdir('kb-mark-frompages')
    await seed(root, ['notes/b.md', 'notes/c.md'])
    /* 只有 notes/a.md 在页头 Sources 里（seedKb 造的那一页） */
    const out = runMark(root, '--from-pages')
    assert.match(out, /这次记上 1 条/)
    const ingested = Object.keys((await ledgerOf(root)).ingested ?? {})
    assert.deepEqual(ingested, ['notes/a.md'], '只按页里真提到的那些补账')
  })

  test('★ `--status` 只看账，不改盘', async () => {
    const root = await workdir('kb-mark-status')
    await seed(root, ['notes/b.md'])
    const before = await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8')
    const out = runMark(root, '--status')
    assert.match(out, /快照（这次扫描看到）  2 份/)
    assert.match(out, /已进库                0 份/)
    assert.match(out, /待处理（还没进库）    2 份/)
    assert.equal(await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8'), before)
  })

  test('★ 记账脚本自包含：只 import node 内置模块', () => {
    const imports = [...KB_MARK_SCRIPT.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '')
    for (const spec of imports) assert.ok(spec.startsWith('node:'), `记账脚本 import 了非内置模块：${spec}`)
    assert.ok(!KB_MARK_SCRIPT.includes('@agentdeck'), '记账脚本不许引用本仓库的包')
  })
})
