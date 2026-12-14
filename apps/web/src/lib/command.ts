import type { RemoteLoadResult } from './remote-resource.ts'

export type CommandRequest = <T>(path: string, init?: RequestInit) => Promise<T>

export type CommandResult<T> =
  | { ok: true; value: T; warning: string | null }
  | { ok: false; error: string }

export interface RefreshTarget {
  name: string
  load: () => Promise<RemoteLoadResult>
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function combineWarnings(...warnings: Array<string | null>): string | null {
  const present = warnings.filter((warning): warning is string => warning !== null)
  return present.length === 0 ? null : present.join('; ')
}

export async function refreshResources(targets: readonly RefreshTarget[]): Promise<string | null> {
  const results = await Promise.all(
    targets.map(async ({ name, load }) => {
      try {
        const result = await load()
        return result.ok ? null : `${name}: ${result.error}`
      } catch (error) {
        return `${name}: ${errorMessage(error)}`
      }
    }),
  )
  return combineWarnings(...results)
}
