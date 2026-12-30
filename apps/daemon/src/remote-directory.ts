/** remote 频道对外提供的内容目录（由本机已安装的智能体和技能实时生成）。 */

import { agentSkillOwner, type Store } from '@agentdeck/domain'
import type { Agent, Skill, WorkspaceId } from '@agentdeck/protocol'
import { ownerOf } from './platform-member.ts'

export const REMOTE_DIRECTORY_SCHEMA_VERSION = 1 as const

export interface RemoteSkillSummary {
  name: string
  description: string | null
  version: string | null
  fileCount: number
}

export interface RemoteAgentSummary {
  name: string
  description: string
  skillCount: number
  subagentCount: number
}

export interface RemoteDirectory {
  schemaVersion: typeof REMOTE_DIRECTORY_SCHEMA_VERSION
  skills: RemoteSkillSummary[]
  agents: RemoteAgentSummary[]
}

export interface RemoteSkillPackage {
  schemaVersion: typeof REMOTE_DIRECTORY_SCHEMA_VERSION
  kind: 'skill'
  name: string
  description: string | null
  version: string | null
  body: string
  files: Record<string, string>
  executable: string[]
}

export interface RemoteAgentPackage {
  schemaVersion: typeof REMOTE_DIRECTORY_SCHEMA_VERSION
  kind: 'agent'
  name: string
  description: string
  files: Record<string, string>
  executable: string[]
}

function packageableAgent(agent: Agent): boolean {
  return ownerOf(agent) === 'user' && agent.instructions.trim() !== ''
}

function agentDescription(instructions: string): string {
  const line = instructions
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value !== '')
  if (line === undefined) return ''
  const plain = line.replace(/^#{1,6}\s+/, '')
  return plain.length > 180 ? `${plain.slice(0, 177)}...` : plain
}

function uniqueByName<T extends { name: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  return [...items]
    .sort((left, right) => left.name.localeCompare(right.name))
    .filter((item) => {
      if (seen.has(item.name)) return false
      seen.add(item.name)
      return true
    })
}

function skillSummary(skill: Skill): RemoteSkillSummary {
  return {
    name: skill.name,
    description: skill.description,
    version: skill.version ?? null,
    fileCount: Object.keys(skill.files ?? {}).length,
  }
}

export async function listRemoteDirectory(
  store: Store,
  workspaceId: WorkspaceId,
): Promise<RemoteDirectory> {
  const [skills, agents] = await Promise.all([
    store.listSkills(workspaceId),
    store.listAgents(workspaceId),
  ])

  const skillsById = new Map(skills.map((skill) => [skill.id as string, skill]))
  const agentSummaries: RemoteAgentSummary[] = []
  for (const agent of uniqueByName(agents.filter(packageableAgent))) {
    const owner = agentSkillOwner(agent.id)
    const [skillNames, subagentNames] = await Promise.all([
      store.listExclusiveSkillNames(owner),
      store.listExclusiveSubagentNames(owner),
    ])
    const attachedLibraryNames = agent.skillIds
      .map((id) => skillsById.get(id as string)?.name)
      .filter((name): name is string => name !== undefined)
    agentSummaries.push({
      name: agent.name,
      description: agentDescription(agent.instructions),
      skillCount: new Set([...attachedLibraryNames, ...skillNames]).size,
      subagentCount: subagentNames.length,
    })
  }

  return {
    schemaVersion: REMOTE_DIRECTORY_SCHEMA_VERSION,
    skills: uniqueByName(skills).map(skillSummary),
    agents: agentSummaries,
  }
}

export async function readRemoteSkillPackage(
  store: Store,
  workspaceId: WorkspaceId,
  name: string,
): Promise<RemoteSkillPackage | null> {
  const skill = (await store.listSkills(workspaceId)).find(
    (candidate) => candidate.name === name,
  )
  if (skill === undefined) return null
  return {
    schemaVersion: REMOTE_DIRECTORY_SCHEMA_VERSION,
    kind: 'skill',
    name: skill.name,
    description: skill.description,
    version: skill.version ?? null,
    body: skill.body,
    files: { ...(skill.files ?? {}) },
    executable: [...(skill.executable ?? [])].sort(),
  }
}

export async function readRemoteAgentPackage(
  store: Store,
  workspaceId: WorkspaceId,
  name: string,
): Promise<RemoteAgentPackage | null> {
  const agent = (await store.listAgents(workspaceId))
    .filter(packageableAgent)
    .find((candidate) => candidate.name === name)
  if (agent === undefined) return null

  const owner = agentSkillOwner(agent.id)
  const [librarySkills, exclusiveSkills, subagentNames] = await Promise.all([
    store.listSkills(workspaceId),
    store.listExclusiveSkills(owner),
    store.listExclusiveSubagentNames(owner),
  ])

  const files: Record<string, string> = { 'instructions.md': agent.instructions }
  const executable: string[] = []
  const exclusiveNames = new Set(exclusiveSkills.map((skill) => skill.name))

  const writeSkill = (skill: {
    name: string
    body: string
    files?: Record<string, string> | undefined
    executable?: string[] | undefined
  }): void => {
    const prefix = `skills/${skill.name}`
    files[`${prefix}/SKILL.md`] = skill.body
    for (const [relPath, content] of Object.entries(skill.files ?? {}).sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      files[`${prefix}/${relPath}`] = content
    }
    for (const relPath of skill.executable ?? []) executable.push(`${prefix}/${relPath}`)
  }
  for (const skill of [...exclusiveSkills].sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    writeSkill(skill)
  }

  const libraryById = new Map(librarySkills.map((skill) => [skill.id as string, skill]))
  const sharedSkills = [
    ...new Map(
      agent.skillIds
        .map((id) => libraryById.get(id as string))
        .filter((skill): skill is Skill => skill !== undefined)
        .filter((skill) => !exclusiveNames.has(skill.name))
        .map((skill) => [skill.name, skill] as const),
    ).values(),
  ].sort((left, right) => left.name.localeCompare(right.name))
  for (const skill of sharedSkills) writeSkill(skill)

  const manifest = {
    name: agent.name,
    ...(sharedSkills.length > 0 ? { sharedSkills: sharedSkills.map((skill) => skill.name) } : {}),
  }
  files['agent.json'] = `${JSON.stringify(manifest, null, 2)}\n`

  for (const fileName of [...subagentNames].sort()) {
    const content = await store.getExclusiveSubagent(owner, fileName)
    if (content !== null) files[`agents/${fileName}`] = content
  }

  return {
    schemaVersion: REMOTE_DIRECTORY_SCHEMA_VERSION,
    kind: 'agent',
    name: agent.name,
    description: agentDescription(agent.instructions),
    files,
    executable: executable.sort(),
  }
}
