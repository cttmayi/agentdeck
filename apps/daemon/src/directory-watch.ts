import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import type {
  TriggerDirectoryAction,
  TriggerDirectoryObservation,
  TriggerSource,
} from './schedules.ts'
import {
  directoryCorrelationKey,
  matchesDirectoryInclude,
} from './trigger-model.ts'

type DirectorySource = Extract<TriggerSource, { kind: 'directory' }>

export interface StableDirectoryFile {
  relativePath: string
  relativeDirectory: string
  correlationKey: string
  fingerprint: string
  size: number
  mtimeMs: number
}

export interface DirectoryDelta {
  correlationKey: string
  files: StableDirectoryFile[]
  added: StableDirectoryFile[]
  changed: StableDirectoryFile[]
  removed: string[]
  previousFingerprint: string
  contentFingerprint: string
  nextFiles: Record<string, string>
}

export interface DirectoryScanResult {
  observations: Record<string, TriggerDirectoryObservation>
  deltas: DirectoryDelta[]
}

export function filterDirectoryDeltaActions(
  delta: DirectoryDelta,
  actions: readonly TriggerDirectoryAction[],
): DirectoryDelta {
  return {
    ...delta,
    added: actions.includes('added') ? delta.added : [],
    changed: actions.includes('changed') ? delta.changed : [],
    removed: actions.includes('removed') ? delta.removed : [],
  }
}

export function directoryDeltaHasChanges(delta: DirectoryDelta): boolean {
  return delta.added.length > 0 || delta.changed.length > 0 || delta.removed.length > 0
}

export function expandUserPath(path: string): string {
  const trimmed = path.trim()
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return resolve(trimmed)
}

/** 把目录事件的相对目录安全地拼到监听根目录下；绝对路径和父级跳转一律拒绝。 */
export function directoryWorkDirFor(root: string, relativeDirectory: string): string | null {
  const expandedRoot = expandUserPath(root)
  const normalized = relativeDirectory.replace(/\\/g, '/')
  if (normalized === '' || normalized === '.') return expandedRoot
  if (
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.includes('\0')
  ) {
    return null
  }
  const segments = normalized.split('/').filter((segment) => segment !== '')
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    return null
  }
  return resolve(expandedRoot, ...segments)
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

async function walkFiles(
  root: string,
  current = root,
  depth = 0,
): Promise<Array<{ relativePath: string; absolutePath: string; size: number; mtimeMs: number }>> {
  if (depth > 8) return []
  let entries
  try {
    entries = await readdir(current, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const files: Array<{ relativePath: string; absolutePath: string; size: number; mtimeMs: number }> = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const absolutePath = join(current, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(root, absolutePath, depth + 1)))
      continue
    }
    if (!entry.isFile()) continue
    const fileStat = await stat(absolutePath)
    files.push({
      relativePath: relative(root, absolutePath).replace(/\\/g, '/'),
      absolutePath,
      size: fileStat.size,
      mtimeMs: fileStat.mtimeMs,
    })
  }
  return files
}

export async function scanDirectorySource(
  source: DirectorySource,
  previous: Record<string, TriggerDirectoryObservation>,
  checkpoints: ReadonlyMap<string, Record<string, string>>,
  options: { now?: number; force?: boolean } = {},
): Promise<DirectoryScanResult> {
  const root = expandUserPath(source.root)
  const now = options.now ?? Date.now()
  const force = options.force === true
  const allFiles = await walkFiles(root)
  const observations: Record<string, TriggerDirectoryObservation> = {}
  const stable: StableDirectoryFile[] = []
  const matchingPaths = new Set<string>()

  for (const file of allFiles) {
    if (!matchesDirectoryInclude(file.relativePath, source.include)) continue
    const normalized = file.relativePath.replace(/\\/g, '/')
    matchingPaths.add(normalized)
    const contentHash = await hashFile(file.absolutePath)
    const fingerprint = `${file.size}:${contentHash}`
    const before = previous[file.relativePath]
    const stableSince =
      before !== undefined && before.fingerprint === fingerprint ? before.stableSince : now
    observations[file.relativePath] = { fingerprint, stableSince }
    if (!force && now - stableSince < source.settleMs) continue
    const slash = normalized.lastIndexOf('/')
    stable.push({
      relativePath: normalized,
      relativeDirectory: slash === -1 ? '' : normalized.slice(0, slash),
      correlationKey: directoryCorrelationKey(normalized, source.groupBy),
      fingerprint,
      size: file.size,
      mtimeMs: file.mtimeMs,
    })
  }

  const grouped = new Map<string, StableDirectoryFile[]>()
  for (const file of stable) {
    const list = grouped.get(file.correlationKey) ?? []
    list.push(file)
    grouped.set(file.correlationKey, list)
  }

  const deltas: DirectoryDelta[] = []
  const correlationKeys = new Set([...grouped.keys(), ...checkpoints.keys()])
  for (const correlationKey of [...correlationKeys].sort((a, b) => a.localeCompare(b))) {
    const files = grouped.get(correlationKey) ?? []
    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
    const previousFiles = checkpoints.get(correlationKey) ?? {}
    const added: StableDirectoryFile[] = []
    const changed: StableDirectoryFile[] = []
    for (const file of files) {
      const old = previousFiles[file.relativePath]
      if (old === undefined) added.push(file)
      else if (old !== file.fingerprint) changed.push(file)
    }
    const currentPaths = new Set(files.map((file) => file.relativePath))
    const removed = Object.keys(previousFiles)
      .filter((path) => !currentPaths.has(path) && !matchingPaths.has(path))
      .sort()
    if (added.length === 0 && changed.length === 0 && removed.length === 0) continue
    const nextFiles: Record<string, string> = Object.fromEntries(
      files.map((file) => [file.relativePath, file.fingerprint]),
    )
    // 已存在但还在等待稳定的文件不是“删除”。保留旧指纹，等它稳定后再判成修改。
    for (const [path, fingerprint] of Object.entries(previousFiles)) {
      if (!currentPaths.has(path) && matchingPaths.has(path)) nextFiles[path] = fingerprint
    }
    const contentFingerprint = createHash('sha256')
      .update(
        JSON.stringify(
          files.map((file) => ({ path: file.relativePath, fingerprint: file.fingerprint })),
        ),
      )
      .digest('hex')
    const previousFingerprint = createHash('sha256')
      .update(
        JSON.stringify(
          Object.entries(previousFiles)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([path, fingerprint]) => ({ path, fingerprint })),
        ),
      )
      .digest('hex')
    deltas.push({
      correlationKey,
      files,
      added,
      changed,
      removed,
      previousFingerprint,
      contentFingerprint,
      nextFiles,
    })
  }

  return { observations, deltas }
}
