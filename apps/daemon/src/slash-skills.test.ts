import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildSkillPrompt, skillSlashList, slashWord } from './slash/index.ts'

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

  test('清单项：命令词就是名字，描述带出去（60 条名字否则分不清）', () => {
    const items = skillSlashList([{ name: 'poteto-mode', description: 'poteto 的风格' }, { name: 'swarm' }])
    assert.deepEqual(items[0], {
      name: 'poteto-mode',
      usage: '/poteto-mode',
      description: 'poteto 的风格',
      kind: 'skill',
    })
    assert.equal(items[1]!.description, undefined, '没描述就不带这个键')
  })
})
