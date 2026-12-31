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
