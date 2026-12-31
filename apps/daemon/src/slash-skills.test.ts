import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildSkillPrompt, matchCommand, skillCommand, slashWord } from './slash/index.ts'

/*
 * ★★ D513（第三步）：**技能也是命令**。
 *
 * 上游 pstack 的用法就是 `/poteto-mode the csv export drops its last row.` ——命令词 = 技能名，
 * 后面全是正文。这里钉的是"怎么认出那个词"与"展开成什么"，因为这两件事一旦跑偏，
 * 症状是"命令没生效但话也发出去了"（最难看的一种）。
 *
 * ★★ D522：展开出来的那句话现在带着**技能正文**（原来是只点名 + 一句模糊指引）。
 */
describe('★★ D513 / D522：技能命令', () => {
  test('句首的词才认；没斜杠、带换行、中间带空白都不算', () => {
    assert.equal(slashWord('/poteto-mode 修 bug'), 'poteto-mode')
    assert.equal(slashWord('  /Poteto-Mode 修 bug'), 'poteto-mode', '大小写不分、前面允许空白')
    assert.equal(slashWord('/poteto-mode'), 'poteto-mode', '只有命令词也对')
    assert.equal(slashWord('我记住：/kb'), null, '不在句首就不是命令')
    assert.equal(slashWord('poteto-mode 修 bug'), null)
    assert.equal(slashWord('/'), null)
  })

  /*
   * ★★ D522：展开只**点名**，正文不进消息。
   *
   * 这一版先试过内联正文（学 Claude Code 2.1.302 的做法），实测发现这条消息**就是
   * 使用者那一轮的话**（`ChatTurn` 存的就是它、气泡里显示的也是它）⇒ 16 KB 的方法论
   * 变成"用户消息"，而且正文收尾句与使用者的任务只隔一个空行、边界是糊的。
   * 所以改成学 Codex 0.157.1：消息保持"使用者说过的话"，正文的位置与"读完整再动手"
   * 的纪律写进**第一句话**（`{{skillRoot}}`，见 `first-sentence.ts`）。
   * 这条用例钉住"别又悄悄把正文塞回消息里"。
   */
  test('★★ 展开只点名（正文不进消息——它归第一句话的 skillRoot + 纪律）', () => {
    /*
     * ★★ 余下原文前面那个 `任务：` 是**两个说话的人的边界**：前一句是平台说的
     * （"按技能 X 那套走"），后面是使用者说的。不标的话，多段任务或以"继续/接着改"
     * 开头的任务会被读成平台那句的延续。不写任务时不许出现空的「任务：」。
     */
    assert.equal(
      buildSkillPrompt('poteto-mode', '修掉这个偶发 bug，先复现再改'),
      '按技能 `poteto-mode` 的那套走（先把它的正文 `poteto-mode/SKILL.md` 完整读完，再动手）。\n\n' +
        '任务：修掉这个偶发 bug，先复现再改',
    )
    // 只打命令词、不写任务：也要能用（它会照那套流程问你要做什么），且**不加空标签**
    assert.equal(
      buildSkillPrompt('swarm', ''),
      '按技能 `swarm` 的那套走（先把它的正文 `swarm/SKILL.md` 完整读完，再动手）。',
    )
    assert.equal(buildSkillPrompt('swarm', '').includes('任务：'), false, '没任务就不许有空的「任务：」')
    // 展开结果里不许出现技能正文：这条消息是使用者的话，不是平台文案的堆场
    const withBody = buildSkillPrompt('poteto-mode', '干活')
    assert.equal(withBody.split('\n').length, 3, '就三段：点名、空行、任务')
  })

  /*
   * ★★ D524：技能命令现在是 `skillCommand()` 造的 `SlashCommand`（与 `/kb` 同一个
   * 接口）——清单直接 map、展开直接 `matchCommand` 查表。这里钉住对象形状与
   * "build 就是 buildSkillPrompt"这一件事。
   */
  test('★★ skillCommand：与 /kb 同接口，build 内部就是点名 + 任务', async () => {
    const cmd = skillCommand('poteto-mode', 'poteto 的风格')
    assert.equal(cmd.name, 'poteto-mode')
    assert.equal(cmd.usage, '/poteto-mode')
    assert.equal(cmd.kind, 'skill')
    assert.equal(cmd.description, 'poteto 的风格')
    assert.equal(
      await cmd.build('修掉这个偶发 bug，先复现再改', { workDir: '/x' }),
      '按技能 `poteto-mode` 的那套走（先把它的正文 `poteto-mode/SKILL.md` 完整读完，再动手）。\n\n' +
        '任务：修掉这个偶发 bug，先复现再改',
      'build 内部就是 buildSkillPrompt',
    )

    const bare = skillCommand('swarm')
    assert.equal(bare.description, undefined, '没描述就不带这一项')

    // 在"只有这一条技能的会话表"里 matchCommand 也要命中（与内置同一条查找路径）
    const table = [cmd]
    assert.equal(matchCommand('/poteto-mode 干活', table)?.command.name, 'poteto-mode')
    assert.equal(matchCommand('/poteto-mode 干活', table)?.args, '干活')
    assert.equal(matchCommand('/kb', table), null, '内置不在会话表里 ⇒ 由全局表接住')
  })

  test('技能包成员的斜杠命令用包 ID 命名，展开仍指向成员自己的正文', async () => {
    const cmd = skillCommand('brainstorming', '先把想法问清楚', 'superpowers')
    assert.equal(cmd.name, 'superpowers:brainstorming')
    assert.equal(cmd.usage, '/superpowers:brainstorming')
    assert.equal(cmd.kind, 'skill')
    assert.equal((await cmd.build('分析这个方案', { workDir: '/x' })).includes('`brainstorming/SKILL.md`'), true)
    assert.equal(matchCommand('/superpowers:brainstorming 分析这个方案', [cmd])?.args, '分析这个方案')
    assert.equal(matchCommand('/brainstorming 分析这个方案', [cmd]), null)
  })
})
