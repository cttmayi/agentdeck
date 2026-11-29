import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { EXECUTABLE_SKILL_FILE_EXTENSIONS, isExecutableSkillFile } from './skill-exec.ts'

/**
 * 技能脚本的可执行位判据（2026-11 真机实测后定）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这个判据为什么存在
 * ══════════════════════════════════════════════════════════════════
 *
 * 实测（真 daemon、真 claude / 真 codex）：技能里的 `scripts/probe.sh` 注入后
 * 是 `-rw-r--r--`，模型 `./scripts/probe.sh` 直接 `permission denied`，只能改成
 * `/bin/bash scripts/probe.sh`。根因是 `writeFile` 默认 644 而 `Skill.files`
 * 只是"路径 → 文本"，mode 无处可存。
 *
 * 修法两路：来源说得清（本地目录 stat 到 `+x`）就用名单；说不清（GitHub 没有
 * mode、生成者现写）就按扩展名兜底。**兜底只认 POSIX shell 脚本**——
 * `node x.mjs` / `python x.py` 不需要执行位，把所有脚本都标成可执行会让技能
 * 目录里一堆数据文件长得像程序。
 */

describe('isExecutableSkillFile', () => {
  test('扩展名兜底：.sh / .bash / .command（大小写不敏感）', () => {
    assert.equal(isExecutableSkillFile('scripts/probe.sh', null), true)
    assert.equal(isExecutableSkillFile('scripts/probe.SH', null), true)
    assert.equal(isExecutableSkillFile('run.bash', undefined), true)
    assert.equal(isExecutableSkillFile('双击运行.command', undefined), true)
  })

  test('★ 刻意不把 .mjs / .js / .py 拉进来：它们是 `node x` / `python x` 调的', () => {
    assert.equal(isExecutableSkillFile('scripts/pick.mjs', null), false)
    assert.equal(isExecutableSkillFile('scripts/tool.py', null), false)
    assert.equal(isExecutableSkillFile('scripts/tool.js', null), false)
  })

  test('不在名单、也不是脚本扩展名 ⇒ false', () => {
    assert.equal(isExecutableSkillFile('reference.md', null), false)
    assert.equal(isExecutableSkillFile('notes.txt', []), false)
  })

  test('★ 名单优先：作者 chmod +x 过的自定义脚本名也算（扩展名认不出来时）', () => {
    assert.equal(isExecutableSkillFile('scripts/deploy', ['scripts/deploy']), true)
    // 名单只认完整相对路径，不认前缀（否则 `scripts/` 里所有东西都成了可执行）
    assert.equal(isExecutableSkillFile('scripts/other.sh', ['scripts/deploy']), true, '扩展名兜底仍然在')
    assert.equal(isExecutableSkillFile('scripts/other.md', ['scripts/deploy']), false)
  })

  test('扩展名清单是导出常量（注入侧与写盘侧同一个真相）', () => {
    assert.deepEqual([...EXECUTABLE_SKILL_FILE_EXTENSIONS], ['.sh', '.bash', '.command'])
  })
})
