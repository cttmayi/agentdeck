import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  listSkillCandidateDirs,
  readSkillCandidate,
  readSkillCandidates,
  readSkillDraftTree,
} from './skill-candidate.ts'
import { SKILL_DRAFT_DIR } from './skill-maker.ts'

/**
 * **候选技能预检**（2026-11，D324）。
 *
 * 使用者：「你先仿照编排生成者在聊天界面生成编排的过程，来实现技能生成者和相关流程」。
 * 那条参照链的纪律是"宁可少校验、不要误伤，确定错的才拦"，这里逐条照搬：
 *
 *   · **确定错 ⇒ error**：没有正文 / 名字不合 kebab-case（它同时是库里的目录名）；
 *   · **数不清 ⇒ warn**：frontmatter 的 name 与目录名不一致（入库以目录名为准）、
 *     没写 description（模型挑技能的信号）、有文件没带上（二进制 / 太大）。
 *
 * 判据的选择理由：这两类**不能混**。判成 error 的东西人是没法自己救的（一份写法怪
 * 但能用的技能被拦住，感受就是"平台不让我用"）；判成 warn 的东西若真拦了，
 * 使用者只会看到"收不了"而不知道是哪一项。
 */

const wsDir = (dir: string) => join(dir, 'work')
const draftRoot = (dir: string) => join(wsDir(dir), SKILL_DRAFT_DIR)

async function makeDraft(dir: string, name: string, files: Record<string, string>): Promise<void> {
  const abs = join(draftRoot(dir), name)
  await mkdir(abs, { recursive: true })
  for (const [rel, text] of Object.entries(files)) {
    const target = join(abs, rel)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
}

/** 一份正常的最小技能。 */
const GOOD_SKILL = [
  '---',
  'name: weekly-digest',
  'description: 把一周的变更写成一页简报',
  '---',
  '',
  '## 什么时候用',
  '',
  '每个周五。',
  '',
].join('\n')

describe('候选技能：读目录 + 校验（D324）', () => {
  test('★★ 正常的一份：名字、description、行数、支持文件都对；没有 error', async () => {
    const dir = await makeTempDir('skill-candidate-ok')
    try {
      await makeDraft(dir, 'weekly-digest', {
        'SKILL.md': GOOD_SKILL,
        'scripts/render.sh': '#!/bin/sh\necho hi\n',
        'references/notes.md': '# notes\n',
      })
      const c = await readSkillCandidate(wsDir(dir), 'weekly-digest')
      assert.equal(c.name, 'weekly-digest')
      assert.equal(c.description, '把一周的变更写成一页简报')
      assert.equal(c.bodyLines, 9)
      assert.deepEqual(c.files, ['references/notes.md', 'scripts/render.sh'])
      assert.deepEqual(
        c.problems.filter((p) => p.level === 'error'),
        [],
        '正常的一份不许被拦',
      )
      assert.equal(c.problems.length, 0, '正常的一份连提示都不该有')
      assert.deepEqual(c.execFailures, [], '不传 scratchDir 时不做机械定检，字段保持空数组')
      assert.ok(c.absDir.startsWith(join(dir, 'work')), 'absDir 要能递给操作系统（绝对路径）')
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 没有正文 ⇒ error（装进去也不生效）；名字不合 kebab ⇒ error', async () => {
    const dir = await makeTempDir('skill-candidate-bad')
    try {
      await makeDraft(dir, '技能', { 'notes.md': '只有资料没有 SKILL.md\n' })
      const c = await readSkillCandidate(wsDir(dir), '技能')
      const errors = c.problems.filter((p) => p.level === 'error').map((p) => p.message)
      assert.equal(errors.length, 2, '两条都要点名')
      assert.ok(errors.some((m) => m.includes('SKILL.md')), `缺正文要点名（实际 ${errors}`)
      assert.ok(
        errors.some((m) => m.includes('技能名')),
        `名字不合规要点名（实际 ${errors}`,
      )
      assert.equal(c.bodyLines, 0)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ frontmatter 的 name 与目录名不一致 ⇒ **只提示**（入库以目录名为准，D236）', async () => {
    const dir = await makeTempDir('skill-candidate-name')
    try {
      await makeDraft(dir, 'dir-name', {
        'SKILL.md': '---\nname: other-name\ndescription: 说明\n---\n\n正文\n',
      })
      const c = await readSkillCandidate(wsDir(dir), 'dir-name')
      assert.deepEqual(c.problems.filter((p) => p.level === 'error'), [])
      assert.deepEqual(c.problems.map((p) => p.level), ['warn'])
      assert.match(c.problems[0]!.message, /other-name/)
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 没写 description ⇒ warn（模型挑技能靠这句话），不是 error', async () => {
    const dir = await makeTempDir('skill-candidate-desc')
    try {
      await makeDraft(dir, 'no-desc', { 'SKILL.md': '只有正文，没有 frontmatter\n' })
      const c = await readSkillCandidate(wsDir(dir), 'no-desc')
      assert.deepEqual(c.problems.filter((p) => p.level === 'error'), [])
      assert.ok(c.problems.some((p) => p.message.includes('description')))
      assert.equal(c.description, '')
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 传了 scratchDir ⇒ 缺引用与脚本语法错在候选阶段就报出来', async () => {
    const dir = await makeTempDir('skill-candidate-exec')
    try {
      await makeDraft(dir, 'broken-skill', {
        'SKILL.md': [
          '---',
          'name: broken-skill',
          'description: 预检机械问题',
          '---',
          '',
          '先运行 `scripts/missing.sh`。',
          '',
        ].join('\n'),
        'scripts/broken.js': 'function (\n',
      })
      const c = await readSkillCandidate(wsDir(dir), 'broken-skill', {
        scratchDir: join(dir, 'scratch'),
      })
      assert.deepEqual(c.problems.filter((p) => p.level === 'error'), [])
      assert.ok(
        c.execFailures.some((item) => item.kind === 'referenced_file' && item.target === 'scripts/missing.sh'),
        'SKILL.md 引用的技能内文件不存在，扫描时就要拦住',
      )
      assert.ok(
        c.execFailures.some((item) => item.kind === 'script_syntax' && item.target === 'scripts/broken.js'),
        '脚本语法错，扫描时就要拦住',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 机械定检已把缺 description 判成阻断项时，不再重复列一条 warn', async () => {
    const dir = await makeTempDir('skill-candidate-desc-exec')
    try {
      await makeDraft(dir, 'no-desc', {
        'SKILL.md': '---\nname: no-desc\n---\n\n正文\n',
      })
      const c = await readSkillCandidate(wsDir(dir), 'no-desc', {
        scratchDir: join(dir, 'scratch'),
      })
      assert.deepEqual(
        c.problems.filter((p) => p.message.includes('description')),
        [],
      )
      assert.ok(
        c.execFailures.some(
          (item) => item.kind === 'skeleton' && item.detail.includes('description'),
        ),
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 二进制不让它悄悄进库：读树时跳过并记一句（候选卡片上列成提示）', async () => {
    const dir = await makeTempDir('skill-candidate-bin')
    try {
      await makeDraft(dir, 'with-bin', { 'SKILL.md': GOOD_SKILL })
      // 真写一个二进制（NUL 字节 ⇒ 判成非文本）
      await writeFile(join(draftRoot(dir), 'with-bin', 'logo.png'), Buffer.from([0x89, 0x00, 0xff]))
      const tree = await readSkillDraftTree(join(draftRoot(dir), 'with-bin'))
      assert.equal(tree.files['logo.png'], undefined, '二进制不能进文本树')
      assert.ok(tree.skipped['logo.png'] !== undefined, '要留下"为什么没带上"')
      const c = await readSkillCandidate(wsDir(dir), 'with-bin')
      assert.deepEqual(c.problems.filter((p) => p.level === 'error'), [], '这只是提示，不挡入库')
      assert.ok(c.problems.some((p) => p.message.includes('logo.png')))
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 列候选：只列目录（散文件不算）、按名字排序、没有产物时返回空', async () => {
    const dir = await makeTempDir('skill-candidate-list')
    try {
      await mkdir(draftRoot(dir), { recursive: true })
      await writeFile(join(draftRoot(dir), 'notes.md'), '散文件\n', 'utf8')
      await makeDraft(dir, 'zeta', { 'SKILL.md': GOOD_SKILL })
      await makeDraft(dir, 'alpha', { 'SKILL.md': GOOD_SKILL })
      assert.deepEqual(await listSkillCandidateDirs(wsDir(dir)), ['alpha', 'zeta'])
      const all = await readSkillCandidates(wsDir(dir), { scratchDir: join(dir, 'scratch') })
      assert.deepEqual(
        all.map((c) => c.name),
        ['alpha', 'zeta'],
      )
      assert.ok(all.every((candidate) => candidate.execFailures.length === 0))
      // 工作目录里根本没有 `skills-draft/` ⇒ 空数组（"还没有生成产物" ≠ 出错）
      const empty = await makeTempDir('skill-candidate-none')
      try {
        assert.deepEqual(await listSkillCandidateDirs(wsDir(empty)), [])
      } finally {
        await cleanup(empty)
      }
    } finally {
      await cleanup(dir)
    }
  })
})
