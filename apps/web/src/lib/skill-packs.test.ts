import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildSkillLibrarySections,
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

test('技能页把安装的技能包收成一条，并为展开保留全部成员', () => {
  const sections = buildSkillLibrarySections([
    { ...skills[0]!, source: 'local' as const, updatedAt: 10 },
    { ...skills[1]!, source: 'local' as const, updatedAt: 20 },
    { ...skills[2]!, source: 'local' as const, updatedAt: 15 },
    { id: 'mine', name: 'mine', source: 'mine' as const, updatedAt: 30 },
  ])
  assert.deepEqual(sections.mine.map((skill) => skill.id), ['mine'])
  assert.deepEqual(
    sections.installed.map((entry) =>
      entry.kind === 'skill-pack'
        ? [entry.key, entry.skillPack.name, entry.skills.map((skill) => skill.id)]
        : [entry.key, entry.skill.name],
    ),
    [
      ['skill-pack:superpowers', 'Superpowers', ['one', 'two']],
      ['skill:plain', 'plain'],
    ],
  )
})
