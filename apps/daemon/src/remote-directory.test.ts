import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Store } from '@agentdeck/domain'
import type { Agent, Skill, WorkspaceId } from '@agentdeck/protocol'
import {
  listRemoteDirectory,
  readRemoteAgentPackage,
  readRemoteSkillPackage,
} from './remote-directory.ts'

const workspaceId = 'ws-remote' as WorkspaceId

function agent(input: {
  id: string
  name: string
  instructions: string
  owner?: 'user' | 'platform'
}): Agent {
  return {
    id: input.id,
    workspaceId,
    name: input.name,
    instructions: input.instructions,
    owner: input.owner ?? 'user',
    builtin: input.owner === 'platform',
    builtinKind: null,
    env: { SECRET_TOKEN: 'must-not-export' },
    workDir: '/private/workdir',
    model: 'private-model',
    runtimeKey: 'private-runtime',
    skillIds: ['shared-skill'],
  } as never
}

function skill(input: {
  id: string
  name: string
  body: string
  files?: Record<string, string>
  executable?: string[]
}): Skill {
  return {
    id: input.id,
    workspaceId,
    name: input.name,
    description: `${input.name} summary`,
    body: input.body,
    files: input.files ?? {},
    executable: input.executable ?? [],
    version: '1.2.3',
    sourceRef: 'file:/private/source',
  } as never
}

function fakeStore(input: {
  skills: Skill[]
  agents: Agent[]
  exclusiveSkills?: Skill[]
  exclusiveSubagents?: Record<string, string>
}): Store {
  const subagents = input.exclusiveSubagents ?? {}
  return {
    listSkills: async () => input.skills,
    listAgents: async () => input.agents,
    listExclusiveSkillNames: async () =>
      (input.exclusiveSkills ?? []).map((entry) => entry.name),
    listExclusiveSubagentNames: async () => Object.keys(subagents),
    listExclusiveSkills: async () => input.exclusiveSkills ?? [],
    getExclusiveSubagent: async (_owner: unknown, name: string) => subagents[name] ?? null,
  } as unknown as Store
}

describe('remote directory packages', () => {
  test('catalog exposes user skills and user agents, sorted and deduplicated', async () => {
    const store = fakeStore({
      skills: [
        skill({ id: 's2', name: 'zeta', body: '# Zeta' }),
        skill({ id: 's1', name: 'alpha', body: '# Alpha' }),
        skill({ id: 's3', name: 'alpha', body: '# Duplicate' }),
      ],
      agents: [
        agent({ id: 'a2', name: 'Writer', instructions: '# Writer\nSecond line' }),
        agent({ id: 'a1', name: 'Coder', instructions: '# Coder' }),
        agent({ id: 'a3', name: 'Platform', instructions: '# Hidden', owner: 'platform' }),
        agent({ id: 'a4', name: 'Empty', instructions: '   ' }),
      ],
    })

    assert.deepEqual(await listRemoteDirectory(store, workspaceId), {
      schemaVersion: 1,
      skills: [
        { name: 'alpha', description: 'alpha summary', version: '1.2.3', fileCount: 0 },
        { name: 'zeta', description: 'zeta summary', version: '1.2.3', fileCount: 0 },
      ],
      agents: [
        { name: 'Coder', description: 'Coder', skillCount: 0, subagentCount: 0 },
        { name: 'Writer', description: 'Writer', skillCount: 0, subagentCount: 0 },
      ],
    })
  })

  test('skill package preserves support files and executable paths without local source metadata', async () => {
    const store = fakeStore({
      skills: [
        skill({
          id: 's1',
          name: 'csv-cleaner',
          body: '# CSV cleaner',
          files: { 'scripts/clean.py': 'print("clean")\n' },
          executable: ['scripts/clean.py'],
        }),
      ],
      agents: [],
    })

    const packageData = await readRemoteSkillPackage(store, workspaceId, 'csv-cleaner')
    assert.ok(packageData)
    assert.equal(packageData.body, '# CSV cleaner')
    assert.deepEqual(packageData.files, { 'scripts/clean.py': 'print("clean")\n' })
    assert.deepEqual(packageData.executable, ['scripts/clean.py'])
    assert.equal('sourceRef' in packageData, false)
  })

  test('agent package contains instructions, owned skills and subagents, but no private agent data', async () => {
    const store = fakeStore({
      skills: [],
      agents: [agent({ id: 'a1', name: 'Analyst', instructions: '# Analyst\nAnalyze data.' })],
      exclusiveSkills: [
        skill({
          id: 'owned-skill',
          name: 'analysis',
          body: '# Analysis',
          files: { 'scripts/run.sh': '#!/bin/sh\n' },
          executable: ['scripts/run.sh'],
        }),
      ],
      exclusiveSubagents: { 'data-reviewer.md': '# Review data' },
    })

    const packageData = await readRemoteAgentPackage(store, workspaceId, 'Analyst')
    assert.ok(packageData)
    assert.deepEqual(packageData.files, {
      'agent.json': '{\n  "name": "Analyst"\n}\n',
      'agents/data-reviewer.md': '# Review data',
      'instructions.md': '# Analyst\nAnalyze data.',
      'skills/analysis/SKILL.md': '# Analysis',
      'skills/analysis/scripts/run.sh': '#!/bin/sh\n',
    })
    assert.deepEqual(packageData.executable, ['skills/analysis/scripts/run.sh'])
    const serialized = JSON.stringify(packageData)
    assert.doesNotMatch(serialized, /SECRET_TOKEN|private workdir|private-model|private-runtime|shared-skill/)
  })

  test('agent package carries library skills attached through skillIds', async () => {
    const shared = skill({
      id: 'shared-skill',
      name: 'research',
      body: '# Research',
      files: { 'references/checklist.md': 'Check sources.' },
      executable: ['scripts/search.sh'],
    })
    const store = fakeStore({
      skills: [shared],
      agents: [agent({ id: 'a1', name: 'Analyst', instructions: '# Analyst' })],
      exclusiveSkills: [skill({ id: 'owned-skill', name: 'analysis', body: '# Analysis' })],
    })

    const directory = await listRemoteDirectory(store, workspaceId)
    assert.equal(directory.agents[0]?.skillCount, 2)

    const packageData = await readRemoteAgentPackage(store, workspaceId, 'Analyst')
    assert.ok(packageData)
    assert.deepEqual(JSON.parse(packageData.files['agent.json']!), {
      name: 'Analyst',
      sharedSkills: ['research'],
    })
    assert.equal(packageData.files['skills/research/SKILL.md'], '# Research')
    assert.equal(
      packageData.files['skills/research/references/checklist.md'],
      'Check sources.',
    )
    assert.equal(packageData.files['skills/analysis/SKILL.md'], '# Analysis')
    assert.deepEqual(packageData.executable, ['skills/research/scripts/search.sh'])
  })

  test('an exclusive skill with the same name shadows the attached library skill', async () => {
    const store = fakeStore({
      skills: [skill({ id: 'shared-skill', name: 'research', body: '# Library' })],
      agents: [agent({ id: 'a1', name: 'Analyst', instructions: '# Analyst' })],
      exclusiveSkills: [skill({ id: 'owned-skill', name: 'research', body: '# Exclusive' })],
    })

    const packageData = await readRemoteAgentPackage(store, workspaceId, 'Analyst')
    assert.ok(packageData)
    assert.deepEqual(JSON.parse(packageData.files['agent.json']!), { name: 'Analyst' })
    assert.equal(packageData.files['skills/research/SKILL.md'], '# Exclusive')
  })
})
