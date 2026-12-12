import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { readSkillPackage } from './agent-skill-package.ts'

/*
 * ★★ D513：把 pstack 那种"一个目录里 60 条技能"的东西读成可装的形状。
 *
 * 这条路的三个出口都必须对：认得出包、认得出单条、认不出时说清楚 —— 第三种是
 * 使用者最常撞上的（选错了目录），而"这里什么都没有"那种话帮不上任何忙。
 */
describe('★★ D513：读技能包', () => {
  const skillMd = (name: string, extra = ''): string =>
    `---\nname: ${name}\ndescription: ${name} 的说明\n---\n\n# ${name}\n${extra}`
  const meta = (name: string, whatFor: string): string =>
    `---\nname: ${name}\ndescription: ${whatFor}\n---\n\n正文\n`

  test('包形状：skills/<名字>/SKILL.md 全收，连支持文件与可执行位', async () => {
    const root = await makeTempDir('skill-package')
    try {
      await writeFile(join(root, 'plugin.json'), JSON.stringify({ name: 'pstack', version: '0.15.51' }))
      await mkdir(join(root, 'skills', 'poteto-mode', 'playbooks'), { recursive: true })
      await writeFile(join(root, 'skills', 'poteto-mode', 'SKILL.md'), skillMd('poteto-mode'))
      await writeFile(join(root, 'skills', 'poteto-mode', 'playbooks', 'bug-fix.md'), '# 复现 → 根因 → 修\n')
      await mkdir(join(root, 'skills', 'swarm', 'scripts'), { recursive: true })
      await writeFile(join(root, 'skills', 'swarm', 'SKILL.md'), skillMd('swarm'))
      await writeFile(join(root, 'skills', 'swarm', 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 })
      // 不是技能的目录（没有 SKILL.md）不该被当成一条
      await mkdir(join(root, 'skills', 'not-a-skill'), { recursive: true })
      await writeFile(join(root, 'skills', 'not-a-skill', 'README.md'), 'x')
      await writeFile(join(root, 'README.md'), '# pstack\n')

      const got = await readSkillPackage(root)
      assert.deepEqual(got.skills.map((s) => s.name).sort(), ['poteto-mode', 'swarm'])
      assert.equal(got.meta?.name, 'pstack')
      assert.equal(got.meta?.version, '0.15.51')
      const poteto = got.skills.find((s) => s.name === 'poteto-mode')!
      assert.equal(poteto.files['playbooks/bug-fix.md'], '# 复现 → 根因 → 修\n', '支持文件要跟着走')
      const swarm = got.skills.find((s) => s.name === 'swarm')!
      assert.ok(swarm.executable.includes('scripts/run.sh'), '源上带 +x 的脚本要认出来')
      assert.ok(swarm.bytes > 0)
    } finally {
      await cleanup(root)
    }
  })

  test('单条形状：目录本身就是一条技能', async () => {
    const root = await makeTempDir('skill-single')
    try {
      await writeFile(join(root, 'SKILL.md'), skillMd('solo'))
      const got = await readSkillPackage(root)
      assert.equal(got.skills.length, 1)
      assert.equal(got.skills[0]!.name, 'solo')
      assert.equal(got.meta, null, '没有 plugin.json 就没有包信息')
    } finally {
      await cleanup(root)
    }
  })

  test('★ 认不出来时说清"找了哪里、里面有什么"（选错目录是最常撞上的）', async () => {
    const root = await makeTempDir('skill-none')
    try {
      await mkdir(join(root, 'docs'), { recursive: true })
      await writeFile(join(root, 'README.md'), 'x')
      await assert.rejects(
        () => readSkillPackage(root),
        (err: Error) => {
          assert.match(err.message, /既不是一条技能/)
          assert.match(err.message, /README\.md/, '要列出来里面有什么，人才知道该选哪一层')
          return true
        },
      )
    } finally {
      await cleanup(root)
    }
  })
})
