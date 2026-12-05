import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { makeTempDir, cleanup } from '../../testing/tmp.ts'
import { KB_CHECK_REL, KB_GUIDE_REL, ensureKbPlatformFiles, kbPlatformFileText } from './platform-files.ts'
import { KB_CHECK_SCRIPT } from './check-script.ts'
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
    assert.equal(expected.guide, renderKbGuide())
    assert.equal(expected.check, KB_CHECK_SCRIPT)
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
