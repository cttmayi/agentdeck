import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import { isValidSkillName } from '@agentdeck/skill-source'
import { checkSkillMd, parseSkillMd, readSkillDirTree } from './skill-draft.ts'
import { readAgentCandidate } from './agent-candidate.ts'
import { readSkillCandidate } from './skill-candidate.ts'
import { AGENT_DRAFT_DIR } from './agent-maker.ts'
import { SKILL_DRAFT_DIR } from './skill-maker.ts'

/**
 * **技能草稿的读与判只有这一份**（2026-11，D329）。
 *
 * 收拾的是这样一条缝：沉淀的产物预检（`crystallize-artifacts.ts`）与聊天里的候选预检
 * （`skill-candidate.ts`）各自读了一遍同一种目录树、各自拆了一遍 frontmatter、各自判了一遍
 * 名字——而且已经漂了（拆 frontmatter 一处容忍 BOM 与前导空行、一处不容忍；二进制判据一处按
 * 可打印字节比例、一处按 UTF-8 往返；kebab 正则四个文件各写一份字面量）。
 *
 * 收的是**原语**（读树 / 拆 / 说出哪里不对 / 名字规则），**不是轻重**：
 * 沉淀那边整条错都要拦住（它要发布入库）；聊天候选只拦两条硬错，frontmatter 的
 * name/description 只是提示（技能名以目录名为准，D236）。最后一条测试把这条差钉住——
 * 免得以后有人"顺手统一"把它一起改了。
 */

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

describe('frontmatter：一份拆法（从沉淀那边搬过来的，行为不变）', () => {
  test('正常一份：三个字段都对，正文不含 frontmatter', () => {
    const parsed = parseSkillMd(GOOD_SKILL)
    assert.equal(parsed.name, 'weekly-digest')
    assert.equal(parsed.description, '把一周的变更写成一页简报')
    // 正文是"闭合 `---` 之后的那一段"（保留了它后面的换行，与从前一模一样）
    assert.ok(parsed.body.trimStart().startsWith('## 什么时候用'))
    assert.equal(parsed.raw, GOOD_SKILL)
  })

  test('引号会被剥掉；没有 frontmatter 就是空字段', () => {
    assert.equal(parseSkillMd('---\nname: "a-b"\ndescription: \'说明\'\n---\n正文').name, 'a-b')
    assert.equal(parseSkillMd('就是一段普通文本').name, '')
    assert.equal(parseSkillMd('就是一段普通文本').description, '')
  })

  test('★ BOM 与前导空行容忍（从前聊天那一份不容忍——两处分叉的正是这条）', () => {
    const withBom = '\uFEFF---\nname: a\ndescription: d\n---\n正文'
    assert.equal(parseSkillMd(withBom).name, 'a')
    assert.equal(parseSkillMd('\n\n---\nname: a\n---\n正文').name, 'a')
  })
})

describe('判一份 SKILL.md：只说"哪里不对"，不说"该不该拦"', () => {
  test('好的一份 ⇒ 没有问题', () => {
    assert.deepEqual(checkSkillMd(GOOD_SKILL).issues, [])
  })

  test('★ `no-frontmatter` 出现时**只报它**（后面三条都建立在"frontmatter 在"之上）', () => {
    assert.deepEqual(checkSkillMd('# 只有标题\n').issues, ['no-frontmatter'])
    assert.deepEqual(checkSkillMd('').issues, ['no-frontmatter'])
  })

  test('缺 name ⇒ no-name；名字不合规 ⇒ bad-name（用装库那关同一个正则）', () => {
    assert.deepEqual(checkSkillMd('---\ndescription: d\n---\n正文').issues, ['no-name'])
    assert.deepEqual(checkSkillMd('---\nname: 中文名\ndescription: d\n---\n正文').issues, ['bad-name'])
    // 缺 description 与名字问题可以同时出现（谁拦、拦几条由各流定）
    assert.deepEqual(checkSkillMd('---\nname: 中文名\n---\n正文').issues, ['bad-name', 'no-description'])
  })

  test('名字规则只有一份：`isValidSkillName` 与判据同口径', () => {
    assert.equal(isValidSkillName('weekly-digest'), true)
    assert.equal(isValidSkillName('a'.repeat(63)), true)
    assert.equal(isValidSkillName('a'.repeat(64)), false)
    assert.equal(isValidSkillName('weekly_digest'), false)
    assert.equal(isValidSkillName('-lead'), false)
    assert.equal(isValidSkillName('中文名'), false)
  })
})

describe('读一棵技能草稿目录（含 SKILL.md；跳过的都带原因）', () => {
  test('★★ 正常一棵：`SKILL.md` 在 `files` 里，支持文件的路径是磁盘上的原样路径', async () => {
    const dir = await makeTempDir('skill-draft-read')
    try {
      const root = join(dir, 'skill')
      await mkdir(join(root, 'references'), { recursive: true })
      await writeFile(join(root, 'SKILL.md'), GOOD_SKILL, 'utf8')
      await writeFile(join(root, 'references', 'notes.md'), '笔记', 'utf8')
      // 隐藏文件不是产出（`.claude/` 是注入进去的技能）
      await mkdir(join(root, '.claude'), { recursive: true })
      await writeFile(join(root, '.claude', 'x.md'), '注入的', 'utf8')
      const tree = await readSkillDirTree(root)
      assert.deepEqual(Object.keys(tree.files).sort(), ['SKILL.md', 'references/notes.md'])
      assert.deepEqual(tree.skipped, {})
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 二进制不进文本树，但要记一句"为什么没带上"', async () => {
    const dir = await makeTempDir('skill-draft-bin')
    try {
      const root = join(dir, 'skill')
      await mkdir(root, { recursive: true })
      await writeFile(join(root, 'SKILL.md'), GOOD_SKILL, 'utf8')
      await writeFile(join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]))
      const tree = await readSkillDirTree(root)
      assert.equal(tree.files['logo.png'], undefined)
      assert.match(tree.skipped['logo.png'] ?? '', /不是文本/)
    } finally {
      await cleanup(dir)
    }
  })

  test('★★ 限额可给可不给：给了按上限跳过并报原因，不给就照单全收', async () => {
    const dir = await makeTempDir('skill-draft-limits')
    try {
      const root = join(dir, 'skill')
      await mkdir(join(root, 'a', 'b', 'c'), { recursive: true })
      await writeFile(join(root, 'SKILL.md'), GOOD_SKILL, 'utf8')
      await writeFile(join(root, 'big.md'), 'x'.repeat(4 * 1024), 'utf8')
      await writeFile(join(root, 'a', 'b', 'c', 'deep.md'), '深的', 'utf8')

      const capped = await readSkillDirTree(root, { maxFileBytes: 1024 })
      assert.equal(capped.files['big.md'], undefined, '超上限的不读')
      assert.match(capped.skipped['big.md'] ?? '', /太大/)
      /*
       * ★★ D511（使用者："我觉得不需要这个深度的限制"）：**层数不再截断**——
       *   原来 `maxDepth: 3` 会把 `a/b/c` 整棵丢掉并报"层数太深"。真机上的代价是
       *   `statechart` 的 `scripts/test/`（443 个语料）全被丢、卡片刷 34 行提示。
       *   现在只受**单文件大小**与**总文件数**两道限制管。
       */
      assert.equal(capped.files['a/b/c/deep.md'], '深的', '深处的小文件要照收')

      // 沉淀那边不设限（超限它有自己的"文件过大"报错，要能指出是哪个文件）
      const unlimited = await readSkillDirTree(root)
      assert.ok(unlimited.files['big.md'] !== undefined)
      assert.ok(unlimited.files['a/b/c/deep.md'] !== undefined)
      assert.deepEqual(unlimited.skipped, {})
    } finally {
      await cleanup(dir)
    }
  })
})

/**
 * ★★ 这条钉的是**有意的差**（别"顺手统一"掉）：
 *
 * 同一份 SKILL.md（缺 description），两个消费者判得不一样：
 *   · **智能体候选的配套技能**记 `error`（它要跟着智能体一起入库，入库那关也会拒）；
 *   · **聊天的技能候选**只把它当 `warn`（技能名以目录名为准、description 只是模型挑技能的信号）。
 *
 * 若哪天真把两处轻重也统一了，这条会红——那时要改的不是测试，而是先想清楚
 * "判成 error 的东西人是没法自己救的"（见 `skill-candidate.ts` 的判据说明）。
 *
 * ⚠️ D333：这条原来拿**沉淀的产物预检**（`validateArtifactFiles`）当严格的那一族；沉淀
 *    整条退场后，严格一族只剩智能体候选（它仍是"一条不对就拦"），所以判据换成了它——
 *    钉子本身（两族轻重不许被顺手统一）一个字没变。
 */
describe('两族的轻重差是有意的（D329 收规则、不收轻重）', () => {
  test('缺 description：智能体的配套技能拦，聊天候选只提示', async () => {
    const skill = '---\nname: no-desc\n---\n正文\n'
    const dir = await makeTempDir('skill-draft-two-verdicts')
    try {
      // 严格那一族：智能体候选里挂一份缺 description 的配套技能
      const agentDir = join(dir, 'work', AGENT_DRAFT_DIR, '探针岗位')
      await mkdir(join(agentDir, 'skills', 'no-desc'), { recursive: true })
      await writeFile(join(agentDir, 'instructions.md'), '你是一名探针岗位。\n', 'utf8')
      await writeFile(join(agentDir, 'skills', 'no-desc', 'SKILL.md'), skill, 'utf8')
      const agent = await readAgentCandidate(join(dir, 'work'), '探针岗位')
      assert.ok(
        agent.problems.some((p) => p.level === 'error' && p.message.includes('description')),
        '智能体那边要拦住',
      )

      // 宽松那一族：聊天的技能候选
      const abs = join(dir, 'work', SKILL_DRAFT_DIR, 'no-desc')
      await mkdir(abs, { recursive: true })
      await writeFile(join(abs, 'SKILL.md'), skill, 'utf8')
      const candidate = await readSkillCandidate(join(dir, 'work'), 'no-desc')
      assert.deepEqual(candidate.problems.filter((p) => p.level === 'error'), [], '候选那边不拦')
      assert.ok(candidate.problems.some((p) => p.level === 'warn' && p.message.includes('description')))
    } finally {
      await cleanup(dir)
    }
  })
})
