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
  KB_SCAN_REL,
  KB_STAMP_REL,
  ensureKbPlatformFiles,
  kbPlatformFileText,
} from './platform-files.ts'
import { KB_CHECK_SCRIPT } from './check-script.ts'
import { KB_LIST_SCRIPT } from './list-script.ts'
import { KB_MARK_SCRIPT } from './mark-script.ts'
import { KB_SCAN_SCRIPT } from './scan-script.ts'
import { KB_STAMP_SCRIPT } from './stamp-script.ts'
import { readKbState } from './state.ts'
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
    assert.equal(await readFile(join(root, KB_SCAN_REL), 'utf8'), expected.scan)
    assert.equal(expected.guide, renderKbGuide())
    assert.equal(expected.check, KB_CHECK_SCRIPT)
    assert.equal(expected.stamp, KB_STAMP_SCRIPT)
    assert.equal(expected.list, KB_LIST_SCRIPT)
    assert.equal(expected.mark, KB_MARK_SCRIPT)
    assert.equal(expected.scan, KB_SCAN_SCRIPT)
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

  /*
   * ★★ D446：反查「标了 Outdated、但来源都还在盘上」——这条机器网是把"不许标错过时"
   *   那条底线从投递里搬进说明书的**前提**：从这类错没人抓得回来，现在有人报了。
   */
  test('★★ 标了 Outdated 而来源还在盘上 ⇒ 报出来（搬走那条底线的前提）', async () => {
    const root = await workdir('kb-check-outdated')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const wiki = join(root, '.agentdeck/kb/wiki')
    await writeFile(
      join(wiki, 'health', 'still-here.md'),
      ['> Topic: health', '> Summary: 跑步', '> Sources: notes/a.md', '> Updated: 2026-12-05', '', '> **Status: Outdated**（2026-12-05）', '', '# 跑步', ''].join('\n'),
      'utf8',
    )
    const out = runCheck(root)
    assert.match(out, /标了 Outdated、但它引用的资料都还在盘上/)
    assert.match(out, /wiki\/health\/still-here\.md → notes\/a\.md/)
  })

  test('★ 来源真的从盘上没了 ⇒ 不报 Outdated 那一条（那是守规矩的标记）', async () => {
    const root = await workdir('kb-check-outdated-gone')
    await seedKb(root)
    ensureKbPlatformFiles(root)
    const wiki = join(root, '.agentdeck/kb/wiki')
    await writeFile(
      join(wiki, 'health', 'gone.md'),
      ['> Topic: health', '> Summary: 跑步', '> Sources: notes/deleted.md', '> Updated: 2026-12-05', '', '> **Status: Outdated**（2026-12-05）', '', '# 跑步', ''].join('\n'),
      'utf8',
    )
    const out = runCheck(root)
    assert.ok(!out.includes('标了 Outdated、但它引用的资料都还在盘上'))
    assert.match(out, /Sources 指的文件不在了/, '来源没了只该报那一条')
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

/** 跑扫目录脚本（D443：账本**唯一的写者**，与 `/kb` 那段话里给的那条命令一致）。 */
function runScan(root: string, ...args: string[]): string {
  return execFileSync(process.execPath, [join(root, KB_SCAN_REL), ...args], { encoding: 'utf8' })
}

/** 让账本写上一份快照（默认后缀 md）。 */
function ledgerFor(root: string, ext = 'md'): string {
  return runScan(root, '--ext', ext)
}

/** 跑记账脚本（智能体那支笔）。 */
function runMark(root: string, ...args: string[]): string {
  return execFileSync(process.execPath, [join(root, KB_MARK_REL), ...args], { encoding: 'utf8' })
}

/** 手写一份账（只给那些"要一个特定形状的旧账本"的判据用，比如清单脚本的只读格式化）。 */
async function writeLedger(root: string, ledger: Record<string, unknown>): Promise<void> {
  const dir = join(root, '.agentdeck/kb')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'state.json'), JSON.stringify({ version: 1, generatedAt: '', files: {}, ...ledger }, null, 2), 'utf8')
}

/** 账本里那份资料的真指纹（真哈希，不是夹具里写死的那串）。 */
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
    ledgerFor(root)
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
    ledgerFor(root)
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
    ledgerFor(root)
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
    ledgerFor(root)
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
    ledgerFor(root)
    /* 把报告换成一份"四档都出现"的形状（清单脚本只读它，不碰盘） */
    const state = JSON.parse(await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8'))
    state.lastRun = {
      at: '2026-12-06T00:01:11',
      phase: 'update',
      extensions: ['md'],
      diff: { added: ['notes/b.md'], changed: ['notes/a.md'], deleted: [], outOfScope: ['notes/c.txt'] },
      skipped: [{ rel: 'notes/图.png', reason: '后缀不在范围内' }],
      truncated: false,
    }
    await writeFile(join(root, '.agentdeck/kb/state.json'), JSON.stringify(state, null, 2), 'utf8')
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
    ledgerFor(root)
    const state = JSON.parse(await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8'))
    delete state.lastRun
    await writeFile(join(root, '.agentdeck/kb/state.json'), JSON.stringify(state, null, 2), 'utf8')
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
    ledgerFor(root)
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

    /* ★ 记完之后再扫一遍 ⇒ 差集里没有"新增"了（这是整件事的收益；扫描本身归 scan.mjs） */
    const report = ledgerFor(root)
    assert.match(report, /新增 0 \/ 变更 0 \/ 删除 0/, '记过账的不该再算新增')
  })

  test('★★ `--skip` 记账：以后不再回到待处理；`--unskip` 撤回来', async () => {
    const root = await workdir('kb-mark-skip')
    await seed(root, [])
    await writeFile(join(root, 'notes/旧闻.md'), '# 旧闻\n', 'utf8')
    /* 快照里先要有它 */
    ledgerFor(root)
    const out = runMark(root, '--skip', 'notes/旧闻.md', '--reason', '时事，不入库')
    assert.match(out, /这次记上 1 条/)
    assert.match((await ledgerOf(root)).skipped?.['notes/旧闻.md']?.reason ?? '', /时事，不入库/)

    assert.ok(!ledgerFor(root).includes('notes/旧闻.md'), '跳过的不该再回到待处理（清单里连名字都不出现）')

    runMark(root, '--unskip', 'notes/旧闻.md')
    const again = ledgerFor(root)
    assert.match(again, /新增 2 \/ 变更 0 \/ 删除 0/, '撤回来之后就还是待处理（a.md 也从没记过账）')
    assert.ok(again.includes('notes/旧闻.md'))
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

/*
 * ★★ D443：扫目录脚本——**平台侧那套算术搬进了工作目录**（走目录 / 算指纹 / 算差集 /
 *   写快照）。它接替了从前 `state.ts` 里的 `scanKbTree` / `diffKbFiles` / `writeKbState`，
 *   所以那几条判据整体搬到这里，改成**真跑脚本、看真账本**：
 *   搬家的理由与代价写在 `scan-script.ts` 的文件头（那段话为什么不再背这些事实）。
 */
describe('扫目录脚本（真跑）', () => {
  async function seed(root: string, files: readonly (readonly [string, string])[]): Promise<void> {
    ensureKbPlatformFiles(root)
    for (const [rel, content] of files) {
      await mkdir(join(root, rel, '..'), { recursive: true })
      await writeFile(join(root, rel), content, 'utf8')
    }
  }
  async function ledgerOf(root: string): Promise<{
    files: Record<string, { size: number; fp: string }>
    ingested?: Record<string, { fp: string; at: string }>
    skipped?: Record<string, { reason: string; at: string }>
    extensions?: string[]
    lastRun?: { phase: string; diff: Record<string, string[]>; truncated: boolean; skipped: { rel: string; reason: string }[] }
  }> {
    return JSON.parse(await readFile(join(root, '.agentdeck/kb/state.json'), 'utf8'))
  }

  test('★★ 只收口径内的后缀，路径用 / 分隔；.agentdeck 与点目录一律不进去', async () => {
    const root = await workdir('kb-scan-scope')
    await seed(root, [
      ['notes/a.md', '# a\n'],
      ['notes/b.txt', 'txt\n'],
      ['.git/x.md', 'x\n'],
      ['.agentdeck/kb/wiki/x.md', 'x\n'],
      ['node_modules/y.md', 'y\n'],
    ])
    const report = ledgerFor(root)
    const state = await ledgerOf(root)
    assert.deepEqual(Object.keys(state.files).sort(), ['notes/a.md'], '平台自己的账不算资料')
    assert.match(report, /口径内 1 份/)
  })

  test('★ 大小写后缀都算（.MD 也是 md）', async () => {
    const root = await workdir('kb-scan-case')
    await seed(root, [['notes/A.MD', '# a\n']])
    ledgerFor(root)
    assert.deepEqual(Object.keys((await ledgerOf(root)).files), ['notes/A.MD'])
  })

  test('★★ 指纹长什么样：本地时间在前、sha256 前 8 位在后，个位数补零', async () => {
    const root = await workdir('kb-scan-fp')
    await seed(root, [['notes/a.md', '# a\n']])
    const { utimes } = await import('node:fs/promises')
    const at = new Date(2025, 0, 2, 3, 4, 5) /* 本地时间，个位数的月日时分秒都要补零 */
    await utimes(join(root, 'notes/a.md'), at, at)
    ledgerFor(root)
    const fp = (await ledgerOf(root)).files['notes/a.md']?.fp ?? ''
    assert.match(fp, /^2025-01-02T03:04:05 · [0-9a-f]{8}$/)
    assert.ok(!fp.includes('Z'), '不许写 Z（使用者会拿它跟 ls -l 对）')
  })

  test('★★ 内容变了或 mtime 变了 ⇒ 指纹随之变 ⇒ 报"变更"（前提是账上已记过）', async () => {
    const root = await workdir('kb-scan-changed')
    await seed(root, [['notes/a.md', '# a\n']])
    ledgerFor(root)
    const fp0 = (await ledgerOf(root)).files['notes/a.md']?.fp ?? ''
    runMark(root, '--files', 'notes/a.md')

    await writeFile(join(root, 'notes/a.md'), '# a（改过内容）\n', 'utf8')
    const report = ledgerFor(root)
    const fp1 = (await ledgerOf(root)).files['notes/a.md']?.fp ?? ''
    assert.notEqual(fp0, fp1, '内容变 ⇒ sha 变')
    assert.match(report, /变更 1/)
    assert.ok(report.includes(fp1), '变更那档要带新指纹（变了的才需要指纹）')
  })

  test('★★ 平台快照里有、账上没记 ⇒ 仍算新增（D442 的解药，搬到脚本里也没丢）', async () => {
    const root = await workdir('kb-scan-unmarked')
    await seed(root, [['notes/a.md', '# a\n']])
    ledgerFor(root)
    ledgerFor(root)
    assert.match(ledgerFor(root), /新增 1 \/.*/, '看见过不等于做完过')
  })

  test('★★ 账上有、这次没扫到：盘上还在 ⇒ 范围外（不是删除）；盘上没了 ⇒ 删除', async () => {
    const root = await workdir('kb-scan-outofscope')
    await seed(root, [
      ['notes/a.md', '# a\n'],
      ['notes/b.txt', 'txt\n'],
    ])
    ledgerFor(root, 'md,txt')
    runMark(root, '--files', 'notes/a.md', 'notes/b.txt')
    /* 换成只看 md：b.txt 在盘上、但不在这次的后缀里 */
    const scoped = ledgerFor(root, 'md')
    assert.match(scoped, /范围外（1 份/)
    assert.ok(scoped.includes('notes/b.txt'))
    assert.match(scoped, /删除 0/)
    /* 真的删掉：这时才算删除 */
    const { rm } = await import('node:fs/promises')
    await rm(join(root, 'notes/b.txt'))
    const deleted = ledgerFor(root, 'md')
    assert.match(deleted, /删除 1/)
  })

  test('★ 什么都没变 ⇒ 三类都是 0，并提示"确实没活就只回一句"', async () => {
    const root = await workdir('kb-scan-quiet')
    await seed(root, [['notes/a.md', '# a\n']])
    ledgerFor(root)
    runMark(root, '--files', 'notes/a.md')
    const report = ledgerFor(root)
    assert.match(report, /新增 0 \/ 变更 0 \/ 删除 0/)
    assert.match(report, /本轮没有文件变化/)
  })

  test('★★ 符号链接不跟随，但登记成跳过（不许把库外的东西读进来）', async () => {
    const root = await workdir('kb-scan-symlink')
    await seed(root, [['real.md', '# real\n']])
    await (await import('node:fs/promises')).symlink(join(root, 'real.md'), join(root, 'alias.md'))
    const report = ledgerFor(root)
    assert.deepEqual(Object.keys((await ledgerOf(root)).files), ['real.md'])
    assert.match(report, /跳过（没算指纹，1 份）/)
    assert.match(report, /符号链接，没有跟随/)
    assert.match(report, /(^|\n) {2}alias\.md：符号链接/, '跳过原因只写相对路径')
  })

  test('★★ 相位：索引在 / 只有页 / 都没有（脚本自己也判一次，好给清单配话）', async () => {
    const root = await workdir('kb-scan-phase')
    await seed(root, [['notes/a.md', '# a\n']])
    assert.match(ledgerFor(root), /相位 build/)
    const wiki = join(root, '.agentdeck/kb/wiki')
    await mkdir(wiki, { recursive: true })
    await writeFile(join(wiki, 'p.md'), '# 页\n', 'utf8')
    assert.match(ledgerFor(root), /相位 update/, '有页没索引也算更新（防整库重建）')
    await writeFile(join(wiki, 'index.md'), '# 索引\n', 'utf8')
    assert.match(ledgerFor(root), /相位 update/)
  })

  test('★★ 写账：快照 / 口径 / 报告都落下，而且**不动**智能体那两本账', async () => {
    const root = await workdir('kb-scan-writes')
    await seed(root, [['notes/a.md', '# a\n'], ['notes/b.md', '# b\n']])
    ledgerFor(root, 'md')
    runMark(root, '--files', 'notes/a.md', '--skip', 'notes/b.md', '--reason', '太碎')
    const before = await ledgerOf(root)
    ledgerFor(root, 'md')
    const after = await ledgerOf(root)
    assert.deepEqual(Object.keys(after.files).sort(), ['notes/a.md', 'notes/b.md'])
    assert.equal(after.extensions, undefined, '口径那一格是平台的，脚本不许写（D445）')
    assert.equal(after.lastRun?.phase, 'build')
    assert.equal(after.lastRun?.truncated, false)
    assert.deepEqual(after.ingested, before.ingested, 'ingested 是智能体的账，平台不许动')
    assert.deepEqual(after.skipped, before.skipped, 'skipped 同上')
  })

  /*
   * ★★ D445：不带 `--ext` ⇒ **沿用平台记在账本里的口径**（`state.json.extensions`）。
   *   这条是"命令可以退回说明书"的全部前提：命令行不必每趟现算，脚本自己知道该看什么。
   */
  test('★★ 不带 --ext ⇒ 用账本里平台记的口径；--ext 只影响这一趟，不改账本', async () => {
    const root = await workdir('kb-scan-ledger-ext')
    await seed(root, [['notes/a.md', '# a\n'], ['notes/b.txt', 'txt\n']])
    /* 平台在展开 /kb 时会写这一格；这里照着它写 */
    await writeLedger(root, { extensions: ['txt'], files: {} })
    const bare = runScan(root)
    assert.match(bare, /后缀 \.txt/, '账本说 txt 就看 txt')
    assert.match(bare, /口径内 1 份/)
    assert.match(bare, /notes\/b\.txt/)
    /* 临时换范围：只看这一趟 */
    const forced = runScan(root, '--ext', 'md')
    assert.match(forced, /后缀 \.md/)
    const state = await ledgerOf(root)
    assert.deepEqual(state.extensions, ['txt'], '--ext 不许改账本里的口径（那是平台那一格）')
  })

  test('★ 账本里没有口径、也没传参 ⇒ 回落到 md（兜底不许空转）', async () => {
    const root = await workdir('kb-scan-default-ext')
    await seed(root, [['notes/a.md', '# a\n'], ['notes/b.txt', 'txt\n']])
    const bare = runScan(root)
    assert.match(bare, /后缀 \.md/)
    assert.match(bare, /口径内 1 份/)
  })

  test('★ 目录不存在也不崩：报 0 份，脚本退出码 0', async () => {
    const root = await workdir('kb-scan-empty')
    ensureKbPlatformFiles(root)
    const report = ledgerFor(root)
    assert.match(report, /口径内 0 份/)
    assert.match(report, /这一趟没有资料可处理/)
  })

  test('★ 扫目录脚本自包含：只 import node 内置模块', () => {
    const imports = [...KB_SCAN_SCRIPT.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '')
    for (const spec of imports) assert.ok(spec.startsWith('node:'), `扫目录脚本 import 了非内置模块：${spec}`)
    assert.ok(!KB_SCAN_SCRIPT.includes('@agentdeck'), '扫目录脚本不许引用本仓库的包')
    assert.ok(!KB_SCAN_SCRIPT.includes('.ts\''), '扫目录脚本里不许出现 .ts 引用')
  })
})
