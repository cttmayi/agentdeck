import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RemoteAgentSummary, RemoteSkillSummary } from './remote.ts'
import type { SkillListEntry } from './skill-list.ts'
import {
  buildInstallAgentCatalog,
  buildInstallSkillCatalog,
  filterInstallCatalog,
} from './install-catalog.ts'

function localEntry(input: Partial<SkillListEntry> & Pick<SkillListEntry, 'name' | 'kind'>): SkillListEntry {
  return {
    summary: `${input.name} summary`,
    entityPath: null,
    categories: ['other'],
    needs: null,
    source: { kind: 'url', value: `https://example.test/${input.name}` },
    ...input,
  }
}

const remoteSkills: RemoteSkillSummary[] = [
  { name: 'shared', description: 'Remote shared', version: '2.0.0', fileCount: 3 },
]

const remoteAgents: RemoteAgentSummary[] = [
  { name: 'analyst', description: 'Remote analyst', skillCount: 2, subagentCount: 1 },
]

test('merges local and remote skills without dropping same-name entries', () => {
  const merged = buildInstallSkillCatalog(
    [
      localEntry({ name: 'shared', kind: 'skill' }),
      localEntry({ name: 'agent-only', kind: 'agent' }),
    ],
    remoteSkills,
    'http://127.0.0.1:4518',
  )

  assert.deepEqual(
    merged.map((entry) => ({ name: entry.name, source: entry.source })),
    [
      { name: 'shared', source: 'local' },
      { name: 'shared', source: 'remote' },
    ],
  )
  assert.equal(merged[1]?.sourceDetail, 'http://127.0.0.1:4518')
  assert.equal(merged[1]?.version, '2.0.0')
})

test('merges agent catalogs and filters each source independently', () => {
  const merged = buildInstallAgentCatalog(
    [localEntry({ name: 'analyst', kind: 'agent', entityPath: 'agents/analyst' })],
    remoteAgents,
    'http://127.0.0.1:4518',
  )

  assert.deepEqual(
    filterInstallCatalog(merged, 'local').map((entry) => entry.sourceDetail),
    ['agents/analyst'],
  )
  assert.deepEqual(
    filterInstallCatalog(merged, 'remote').map((entry) => entry.name),
    ['analyst'],
  )
  assert.equal(filterInstallCatalog(merged, 'all').length, 2)
})

test('技能包进入技能安装目录并保留包身份', () => {
  const catalog = buildInstallSkillCatalog(
    [
      localEntry({
        name: 'Superpowers',
        kind: 'skill-pack',
        packId: 'superpowers',
      }),
    ],
    [],
    'http://127.0.0.1:4518',
  )
  assert.equal(catalog[0]?.kind, 'skill-pack')
  assert.equal(catalog[0]?.packId, 'superpowers')
  assert.equal(catalog[0]?.name, 'Superpowers')
})
