import { writable } from 'svelte/store'
import { getRemoteUrl, remoteDirectory, type RemoteDirectory } from './remote.ts'

export const remoteCatalog = writable<RemoteDirectory | null>(null)
export const remoteError = writable('')
export const remoteUrlValue = writable<string>(getRemoteUrl())
export const remoteLoading = writable(false)

export async function refreshRemote(): Promise<void> {
  remoteLoading.set(true)
  remoteError.set('')
  remoteUrlValue.set(getRemoteUrl())
  try {
    remoteCatalog.set(await remoteDirectory.catalog())
  } catch (error) {
    remoteCatalog.set(null)
    remoteError.set(error instanceof Error ? error.message : String(error))
  } finally {
    remoteLoading.set(false)
  }
}
