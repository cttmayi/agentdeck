import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { CommandRequest } from './command.ts'
import type { RemoteLoadResult } from './remote-resource.ts'
import { defaultFileOpenPolicy, type FileOpenPolicy } from './file-open-policy.ts'
import { createWorkspaceCommands } from './workspace.ts'

function setup(options: { writeError?: Error; refresh?: RemoteLoadResult } = {}) {
  const calls: string[] = []
  const refreshes: string[] = []
  const request = (async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`)
    if (options.writeError) throw options.writeError
    if (path.endsWith('/memory-prefixes')) return { prefixes: ['docs/', '.cache/'] }
    if (path.endsWith('/default-runtime')) return { runtimeKey: 'codex' }
    if (path.endsWith('/file-open-policy')) return { policy: defaultFileOpenPolicy() }
    if (path.endsWith('/trigger-concurrency')) return { limit: 4 }
    return { hidden: ['.git/', 'node_modules/'] }
  }) as CommandRequest
  const load = (name: string) => async (): Promise<RemoteLoadResult> => {
    refreshes.push(name)
    return options.refresh ?? { ok: true }
  }
  const commands = createWorkspaceCommands({
    request,
    loadIdentity: load('identity'),
    loadLocalSkillScan: load('localSkillScan'),
  })
  return { commands, calls, refreshes }
}

describe('workspace commands own writes and their owner stores', () => {
  test('each write returns the server value and refreshes the store that owns it', async () => {
    const { commands, calls, refreshes } = setup()

    const prefixes = await commands.setMemoryPrefixes(['docs/', '.cache/'])
    const runtime = await commands.setDefaultRuntime('codex')
    const hidden = await commands.setHiddenSkillDirs(['.git/', 'node_modules/'])
    const policy = defaultFileOpenPolicy()
    const fileOpenPolicy = await commands.setFileOpenPolicy(policy)
    const triggerConcurrency = await commands.setTriggerConcurrency(4)

    assert.deepEqual(prefixes, { ok: true, value: ['docs/', '.cache/'], warning: null })
    assert.deepEqual(runtime, { ok: true, value: 'codex', warning: null })
    assert.deepEqual(hidden, { ok: true, value: ['.git/', 'node_modules/'], warning: null })
    assert.deepEqual(fileOpenPolicy, { ok: true, value: policy as FileOpenPolicy, warning: null })
    assert.deepEqual(triggerConcurrency, { ok: true, value: 4, warning: null })
    assert.deepEqual(calls, [
      'PATCH /api/workspace/memory-prefixes',
      'PUT /api/workspace/default-runtime',
      'PUT /api/workspace/skill-dirs',
      'PUT /api/workspace/file-open-policy',
      'PUT /api/workspace/trigger-concurrency',
    ])
    assert.deepEqual(refreshes, ['identity', 'identity', 'localSkillScan', 'identity', 'identity'])
  })

  test('a refresh failure leaves the write successful and names the stale store', async () => {
    const { commands } = setup({ refresh: { ok: false, error: 'read offline' } })

    const identity = await commands.setMemoryPrefixes(['docs/'])
    const skills = await commands.setHiddenSkillDirs(['.git/'])

    assert.equal(identity.ok, true)
    assert.equal(identity.ok ? identity.warning : null, 'identity: read offline')
    assert.equal(skills.ok, true)
    assert.equal(skills.ok ? skills.warning : null, 'localSkillScan: read offline')
  })

  test('a failed write does not refresh a store as if it changed', async () => {
    const { commands, calls, refreshes } = setup({ writeError: new Error('busy') })

    const result = await commands.setDefaultRuntime('codex')

    assert.deepEqual(result, { ok: false, error: 'busy' })
    assert.deepEqual(calls, ['PUT /api/workspace/default-runtime'])
    assert.deepEqual(refreshes, [])
  })
})
