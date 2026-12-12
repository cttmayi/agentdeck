import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildSkillPrompt, skillSlashList, slashWord } from './slash/index.ts'

/*
 * ★★ D513（第三步）：**技能也是命令**。
 *
 * 上游 pstack 的用法就是 `/poteto-mode the csv export drops its last row.` ——命令词 = 技能名，
 * 后面全是正文。这里钉的是"怎么认出那个词"与"展开成什么"，因为这两件事一旦跑偏，
 * 症状是"命令没生效但话也发出去了"（最难看的一种）。
 */
describe('★★ D513：技能命令', () => {
  test('句首的词才认；没斜杠、带换行、中间带空白都不算', () => {
    assert.equal(slashWord('/poteto-mode 修 bug'), 'poteto-mode')
    assert.equal(slashWord('  /Poteto-Mode 修 bug'), 'poteto-mode', '大小写不分、前面允许空白')
    assert.equal(slashWord('/poteto-mode'), 'poteto-mode', '只有命令词也对')
    assert.equal(slashWord('我记住：/kb'), null, '不在句首就不是命令')
    assert.equal(slashWord('poteto-mode 修 bug'), null)
    assert.equal(slashWord('/'), null)
  })

  test('展开：点名 + 余下原文（不解析参数——那是给模型的，不是平台的）', () => {
    assert.equal(
      buildSkillPrompt('poteto-mode', '修掉这个偶发 bug，先复现再改'),
      '按技能 `poteto-mode` 的那套走（它的正文就在本次注入的技能目录里）。\n\n修掉这个偶发 bug，先复现再改',
    )
    // 只打命令词、不写任务：也要能用（它会照那套流程问你要做什么）
    assert.equal(
      buildSkillPrompt('swarm', ''),
      '按技能 `swarm` 的那套走（它的正文就在本次注入的技能目录里）。',
    )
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
