import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { CommandRequest } from './command.ts'
import { createMemoryCommands } from './memory.ts'
import type { RemoteLoadResult } from './remote-resource.ts'

function setup(options: { deleteErrorFor?: string; refresh?: RemoteLoadResult } = {}) {
  const calls: string[] = []
  const refreshes: string[] = []
  const requests: Array<{ path: string; init: RequestInit | undefined }> = []
  const request = (async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${path}`)
    requests.push({ path, init })
    if (method === 'DELETE' && path.endsWith(options.deleteErrorFor ?? '__never__')) {
      throw new Error('delete failed')
    }
    if (path.endsWith('/memory')) return { entries: [{ id: 'm1' }], skipped: [] }
    if (path.endsWith('/memory-consolidate')) return { consolidateRunId: 'cr1' }
    if (path.endsWith('/memory-tidy')) return { tidyRunId: 'tr1' }
    return {}
  }) as CommandRequest
  const commands = createMemoryCommands({
    request,
    read: async <T>(path: string): Promise<T> => {
      calls.push(`GET ${path}`)
      if (path.endsWith('/memory-tidy') || path.endsWith('/memory-consolidate')) {
        return {
          directions: ['human'],
          focusMaxChars: 200,
          summary: {
            humanMessages: 2,
            docSources: 0,
            docSegments: 0,
            practiceEvents: 0,
            failures: 0,
            missingOriginal: 0,
            truncated: 0,
            existingMemory: 1,
            omitted: 0,
          },
        } as T
      }
      return {
        status: 'done',
        candidates: [],
        dropped: [],
        parsed: true,
      } as T
    },
    loadAgents: async () => {
      refreshes.push('agents')
      return options.refresh ?? { ok: true }
    },
    loadRuns: async () => {
      refreshes.push('runs')
      return options.refresh ?? { ok: true }
    },
  })
  return { commands, calls, refreshes, requests }
}

describe('memory commands own writes and refresh', () => {
  test('saving entries and forgetting old ones is one request followed by an agent refresh', async () => {
    const { commands, calls, refreshes } = setup()
    const result = await commands.save('a1', {
      entries: [{ kind: 'lesson', text: 'remember this' }],
      forget: ['old-1'],
    })

    assert.deepEqual(result, {
      ok: true,
      value: { entries: [{ id: 'm1' }], skipped: [] },
      warning: null,
    })
    assert.deepEqual(calls, ['POST /api/agents/a1/memory'])
    assert.deepEqual(refreshes, ['agents'])
  })

  test('undo keeps attempting every id and reports failures without rolling back successes', async () => {
    const { commands, calls, refreshes } = setup({ deleteErrorFor: '/memory/m2' })
    const result = await commands.remove('a1', ['m1', 'm2', 'm3'])

    assert.equal(result.ok, true)
    assert.deepEqual(result.ok ? result.value : null, {
      removed: ['m1', 'm3'],
      failed: [{ id: 'm2', error: 'delete failed' }],
    })
    assert.match(result.ok ? (result.warning ?? '') : '', /delete failed/)
    assert.equal(calls.length, 3)
    assert.deepEqual(refreshes, ['agents'])
  })

  test('analysis start and polling use the same mode-specific endpoint', async () => {
    const { commands, calls, refreshes, requests } = setup()
    const started = await commands.startAnalysis({ mode: 'tidy', conversationId: 'c1' })

    assert.deepEqual(started, { ok: true, value: { runId: 'tr1' }, warning: null })
    assert.equal(requests[0]?.init?.method, 'POST')
    assert.equal('body' in (requests[0]?.init ?? {}), false, '没选方向时不伪造请求体')
    await commands.loadAnalysis({ mode: 'tidy', conversationId: 'c1' }, 'tr1')
    assert.deepEqual(calls, [
      'POST /api/conversations/c1/memory-tidy',
      'GET /api/conversations/c1/memory-tidy/tr1',
    ])
    assert.deepEqual(refreshes, ['agents', 'runs'])
  })

  test('directions and focus travel in the JSON body; loadOptions reads the same endpoint', async () => {
    const { commands, calls, requests } = setup()
    const started = await commands.startAnalysis(
      { mode: 'tidy', conversationId: 'c1' },
      { directions: ['doc', 'refresh'], focus: '并发安全' },
    )
    assert.equal(started.ok, true)
    assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), {
      directions: ['doc', 'refresh'],
      focus: '并发安全',
    })

    const options = await commands.loadOptions({ mode: 'consolidate', agentId: 'a1' })
    assert.deepEqual(options.directions, ['human'])
    assert.equal(options.focusMaxChars, 200)
    assert.deepEqual(calls, [
      'POST /api/conversations/c1/memory-tidy',
      'GET /api/agents/a1/memory-consolidate',
    ])
  })

  test('a refresh failure does not turn a saved memory into a failed write', async () => {
    const { commands } = setup({ refresh: { ok: false, error: 'read failed' } })
    const result = await commands.save('a1', {
      entries: [{ kind: 'fact', text: 'remember this' }],
    })

    assert.equal(result.ok, true)
    assert.equal(result.ok ? result.warning : null, 'agents: read failed')
  })
})
