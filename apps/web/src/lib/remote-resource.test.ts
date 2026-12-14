import assert from 'node:assert/strict'
import { get } from 'svelte/store'
import { describe, test } from 'node:test'
import { createRemoteResource } from './remote-resource.ts'

describe('remote resource state', () => {
  test('loading, error and data change together through one owner', async () => {
    let finish!: (value: string[]) => void
    const resource = createRemoteResource<string[]>([], () => new Promise((resolve) => (finish = resolve)))

    const pending = resource.load()
    assert.deepEqual(get(resource.state), {
      data: [],
      loading: true,
      error: null,
      stale: false,
    })

    finish(['new'])
    assert.deepEqual(await pending, { ok: true })
    assert.deepEqual(get(resource.state), {
      data: ['new'],
      loading: false,
      error: null,
      stale: false,
    })
  })

  test('a failed refresh keeps the last snapshot and marks it stale', async () => {
    let fail = false
    const resource = createRemoteResource<string[]>([], async () => {
      if (fail) throw new Error('offline')
      return ['old']
    })

    await resource.load()
    fail = true
    assert.deepEqual(await resource.load(), { ok: false, error: 'offline' })
    assert.deepEqual(get(resource.state), {
      data: ['old'],
      loading: false,
      error: 'offline',
      stale: true,
    })
  })
})
