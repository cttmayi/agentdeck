import type { RemoteAgentSummary, RemoteSkillSummary } from './remote.ts'
import type { SkillListEntry } from './skill-list.ts'

export type InstallCatalogSource = 'local' | 'remote'
export type InstallCatalogFilter = 'all' | InstallCatalogSource

export interface InstallSkillCatalogItem {
  key: string
  source: InstallCatalogSource
  kind: 'skill' | 'skill-pack'
  packId: string | null
  name: string
  summary: string
  needs: string | null
  sourceDetail: string
  categories: string[]
  version: string | null
  fileCount: number | null
  local: SkillListEntry | null
  remote: RemoteSkillSummary | null
}

export interface InstallAgentCatalogItem {
  key: string
  source: InstallCatalogSource
  name: string
  summary: string
  needs: string | null
  sourceDetail: string
  local: SkillListEntry | null
  remote: RemoteAgentSummary | null
}

function compareCatalogItems(
  left: { name: string; source: InstallCatalogSource },
  right: { name: string; source: InstallCatalogSource },
): number {
  return left.name.localeCompare(right.name) || left.source.localeCompare(right.source)
}

export function buildInstallSkillCatalog(
  localEntries: readonly SkillListEntry[],
  remoteEntries: readonly RemoteSkillSummary[],
  remoteUrl: string,
): InstallSkillCatalogItem[] {
  const local = localEntries
    .filter((entry) => entry.kind === 'skill' || entry.kind === 'skill-pack')
    .map((entry): InstallSkillCatalogItem => ({
      key: `local:${entry.name}:${entry.source.kind}:${entry.source.value}`,
      source: 'local',
      kind: entry.kind === 'skill-pack' ? 'skill-pack' : 'skill',
      packId: entry.packId ?? null,
      name: entry.name,
      summary: entry.summary,
      needs: entry.needs,
      sourceDetail: entry.entityPath ?? entry.source.value,
      categories: entry.categories,
      version: null,
      fileCount: null,
      local: entry,
      remote: null,
    }))
  const remote = remoteEntries.map((entry): InstallSkillCatalogItem => ({
    key: `remote:${entry.name}`,
    source: 'remote',
    kind: 'skill',
    packId: null,
    name: entry.name,
    summary: entry.description ?? '',
    needs: null,
    sourceDetail: remoteUrl,
    categories: [],
    version: entry.version,
    fileCount: entry.fileCount,
    local: null,
    remote: entry,
  }))
  return [...local, ...remote].sort(compareCatalogItems)
}

export function buildInstallAgentCatalog(
  localEntries: readonly SkillListEntry[],
  remoteEntries: readonly RemoteAgentSummary[],
  remoteUrl: string,
): InstallAgentCatalogItem[] {
  const local = localEntries
    .filter((entry) => entry.kind === 'agent')
    .map((entry): InstallAgentCatalogItem => ({
      key: `local:${entry.name}:${entry.source.kind}:${entry.source.value}`,
      source: 'local',
      name: entry.name,
      summary: entry.summary,
      needs: entry.needs,
      sourceDetail: entry.entityPath ?? entry.source.value,
      local: entry,
      remote: null,
    }))
  const remote = remoteEntries.map((entry): InstallAgentCatalogItem => ({
    key: `remote:${entry.name}`,
    source: 'remote',
    name: entry.name,
    summary: entry.description,
    needs: null,
    sourceDetail: remoteUrl,
    local: null,
    remote: entry,
  }))
  return [...local, ...remote].sort(compareCatalogItems)
}

export function filterInstallCatalog<T extends { source: InstallCatalogSource }>(
  entries: readonly T[],
  filter: InstallCatalogFilter,
): T[] {
  return filter === 'all' ? [...entries] : entries.filter((entry) => entry.source === filter)
}
