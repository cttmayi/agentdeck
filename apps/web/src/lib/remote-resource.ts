import { writable, type Readable } from 'svelte/store'

export interface RemoteResourceState<T> {
  data: T
  loading: boolean
  error: string | null
  stale: boolean
}

export type RemoteLoadResult = { ok: true } | { ok: false; error: string }

export interface RemoteResource<T> {
  state: Readable<RemoteResourceState<T>>
  load: () => Promise<RemoteLoadResult>
}

export function createRemoteResource<T>(
  initial: T,
  fetcher: () => Promise<T>,
): RemoteResource<T> {
  const state = writable<RemoteResourceState<T>>({
    data: initial,
    loading: false,
    error: null,
    stale: false,
  })
  let generation = 0
  let loaded = false

  async function load(): Promise<RemoteLoadResult> {
    const currentGeneration = ++generation
    state.update((current) => ({ ...current, loading: true, error: null }))
    try {
      const data = await fetcher()
      if (currentGeneration !== generation) return { ok: true }
      loaded = true
      state.set({ data, loading: false, error: null, stale: false })
      return { ok: true }
    } catch (error) {
      if (currentGeneration !== generation) return { ok: true }
      const message = error instanceof Error ? error.message : String(error)
      state.update((current) => ({ ...current, loading: false, error: message, stale: loaded }))
      return { ok: false, error: message }
    }
  }

  return { state: { subscribe: state.subscribe }, load }
}
