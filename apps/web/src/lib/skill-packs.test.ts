import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildSkillPickerOptions,
  isSkillOptionSelected,
  toggleSkillOption,
} from './skill-packs.ts'

const skills = [
  { id: 'one', name: 'one', skillPack: { id: 'superpowers', name: 'Superpowers' } },
  { id: 'two', name: 'two', skillPack: { id: 'superpowers', name: 'Superpowers' } },
  { id: 'plain', name: 'plain' },
]

test('技能包成员合成一个选项，普通技能仍单独显示', () => {
  const options = buildSkillPickerOptions(skills, [], false)
  assert.deepEqual(
    options.map((option) => [option.name, option.kind, option.skillIds]),
    [
      ['Superpowers', 'skill-pack', ['one', 'two']],
      ['plain', 'skill', ['plain']],
    ],
  )
})

test('选择技能包会一次加入全部成员，取消会一次移除全部成员', () => {
  const pack = buildSkillPickerOptions(skills, [], false)[0]!
  assert.equal(isSkillOptionSelected(pack, ['one']), false)
  const selected = toggleSkillOption(pack, ['one'])
  assert.deepEqual(selected, ['one', 'two'])
  assert.equal(isSkillOptionSelected(pack, selected), true)
  assert.deepEqual(toggleSkillOption(pack, selected), [])
})

test('只读态只展示实际挂载的普通技能和含有已挂成员的技能包', () => {
  const options = buildSkillPickerOptions(skills, ['one'], true)
  assert.deepEqual(options.map((option) => option.key), ['pack:superpowers'])
})
