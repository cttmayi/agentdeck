export interface SkillPackMember {
  id: string
  name: string
  skillPack?: { id: string; name: string }
}

export interface SkillPickerOption {
  key: string
  kind: 'skill' | 'skill-pack'
  name: string
  skillIds: string[]
}

export interface SkillLibraryMember extends SkillPackMember {
  source: 'local' | 'remote' | 'mine'
  updatedAt: number
}

export type SkillLibraryEntry<T extends SkillLibraryMember> =
  | { kind: 'skill'; key: string; updatedAt: number; skill: T }
  | {
      kind: 'skill-pack'
      key: string
      updatedAt: number
      skillPack: { id: string; name: string }
      skills: T[]
    }

/** 技能页把「安装的」技能包收成一条可展开的包，独立技能仍各占一行。 */
export function buildSkillLibrarySections<T extends SkillLibraryMember>(
  skills: readonly T[],
): { mine: T[]; installed: SkillLibraryEntry<T>[] } {
  const mine = skills
    .filter((skill) => skill.source === 'mine')
    .sort((left, right) => right.updatedAt - left.updatedAt)
  const packs = new Map<string, { name: string; skills: T[]; updatedAt: number }>()
  const installed: SkillLibraryEntry<T>[] = []

  for (const skill of skills) {
    if (skill.source === 'mine') continue
    if (!skill.skillPack) {
      installed.push({
        kind: 'skill',
        key: `skill:${skill.id}`,
        updatedAt: skill.updatedAt,
        skill,
      })
      continue
    }
    const pack = packs.get(skill.skillPack.id) ?? {
      name: skill.skillPack.name,
      skills: [],
      updatedAt: skill.updatedAt,
    }
    pack.skills.push(skill)
    if (skill.updatedAt > pack.updatedAt) {
      pack.updatedAt = skill.updatedAt
      pack.name = skill.skillPack.name
    }
    packs.set(skill.skillPack.id, pack)
  }

  for (const [id, pack] of packs) {
    installed.push({
      kind: 'skill-pack',
      key: `skill-pack:${id}`,
      updatedAt: pack.updatedAt,
      skillPack: { id, name: pack.name },
      skills: [...pack.skills].sort((left, right) => left.name.localeCompare(right.name)),
    })
  }

  return {
    mine,
    installed: [...installed].sort(
      (left, right) => right.updatedAt - left.updatedAt || left.key.localeCompare(right.key),
    ),
  }
}

export function buildSkillPickerOptions(
  skills: readonly SkillPackMember[],
  mountedIds: readonly string[],
  readOnly: boolean,
): SkillPickerOption[] {
  const mounted = new Set(mountedIds)
  const packs = new Map<string, { name: string; skillIds: string[] }>()
  const standalone: SkillPickerOption[] = []

  for (const skill of skills) {
    if (skill.skillPack) {
      const pack = packs.get(skill.skillPack.id) ?? {
        name: skill.skillPack.name,
        skillIds: [],
      }
      pack.skillIds.push(skill.id)
      packs.set(skill.skillPack.id, pack)
      continue
    }
    if (!readOnly || mounted.has(skill.id)) {
      standalone.push({
        key: `skill:${skill.id}`,
        kind: 'skill',
        name: skill.name,
        skillIds: [skill.id],
      })
    }
  }

  const packOptions = [...packs.entries()]
    .filter(([, pack]) => !readOnly || pack.skillIds.some((id) => mounted.has(id)))
    .map(([id, pack]): SkillPickerOption => ({
      key: `pack:${id}`,
      kind: 'skill-pack',
      name: pack.name,
      skillIds: pack.skillIds,
    }))
    .sort((left, right) => left.name.localeCompare(right.name))

  return [...packOptions, ...standalone]
}

export function isSkillOptionSelected(option: SkillPickerOption, mountedIds: readonly string[]): boolean {
  const mounted = new Set(mountedIds)
  return option.skillIds.every((id) => mounted.has(id))
}

export function toggleSkillOption(
  option: SkillPickerOption,
  mountedIds: readonly string[],
): string[] {
  const selected = isSkillOptionSelected(option, mountedIds)
  if (selected) {
    const remove = new Set(option.skillIds)
    return mountedIds.filter((id) => !remove.has(id))
  }
  const next = [...mountedIds]
  const present = new Set(next)
  for (const id of option.skillIds) {
    if (!present.has(id)) next.push(id)
  }
  return next
}
