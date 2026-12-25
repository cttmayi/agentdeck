import { createHash } from 'node:crypto'
import { constants, watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { copyFile, lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { atomicWrite, ensureDir } from '@agentdeck/store-file'
import type {
  TriggerDirectoryAction,
  TriggerDirectoryGroupBy,
  TriggerSource,
} from './schedules.ts'
import { directoryGroupFor, matchesDirectoryInclude } from './trigger-model.ts'
import { triggerDirPath } from './triggers-dirs.ts'
import { resolvePathInput } from './path-input.ts'

type DirectorySource = Extract<TriggerSource, { kind: 'directory' }>

const DIRECTORY_STATE_FILE = 'directory-state.json'
const DIRECTORY_STATE_VERSION = 1
const MAX_WALK_DEPTH = 8
const ROOT_RETRY_MS = 5000
const ERROR_RETRY_MS = 5000
const WATCHER_RETRY_MIN_MS = 1000
const WATCHER_RETRY_MAX_MS = 30_000
const SCAN_CONCURRENCY = 16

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
  generation: number
  revision: number
  detectedAt: number
  stableAt: number
  stabilityWaitMs: number
  scanDurationMs: number
  listener: 'filesystem' | 'none'
  files: StableDirectoryFile[]
  added: StableDirectoryFile[]
  changed: StableDirectoryFile[]
  removed: string[]
  previousFingerprint: string
  contentFingerprint: string
  nextFiles: Record<string, string>
}

export interface DirectoryGroupStableState {
  revision: number
  stableAt: number
  files: Record<string, string>
}

export interface DirectoryWatchState {
  schemaVersion: typeof DIRECTORY_STATE_VERSION
  generation: number
  root: string
  rootIdentity: string
  configKey: string
  updatedAt: number
  groups: Record<string, DirectoryGroupStableState>
}

type DirectoryWatchStateReadResult =
  | { kind: 'absent'; state: null }
  | { kind: 'valid'; state: DirectoryWatchState }
  | { kind: 'corrupt'; state: null; diagnosticPath: string }

export type DirectoryWatchStatusName =
  | 'starting'
  | 'watching'
  | 'settling'
  | 'error'
  | 'root-missing'
  | 'unsupported'
  | 'stopped'

export interface DirectoryWatchStatus {
  state: DirectoryWatchStatusName
  error: string | null
  updatedAt: number
  listener: 'filesystem' | 'none'
  lastScanAt: number | null
  lastScanDurationMs: number | null
  pendingGroups: number
  stabilityRemainingMs: number
}

export interface DirectoryWatcher {
  close(): void
}

export interface DirectoryWatchEvent {
  type: 'rename' | 'change'
  path: string | null
}

export type DirectoryWatcherFactory = (
  root: string,
  onEvent: (event: DirectoryWatchEvent) => void,
  onError: (error: unknown) => void,
) => DirectoryWatcher

export interface DirectoryRuntimeScheduler {
  now(): number
  setTimeout(callback: () => void, delayMs: number): () => void
}

export interface DirectoryWatchRuntimeOptions {
  dataDir: string
  triggerId: string
  source: DirectorySource
  watchEnabled: boolean
  runExclusive<T>(work: () => Promise<T>): Promise<T>
  onDelta(delta: DirectoryDelta): Promise<void>
  afterCommit?(delta: DirectoryDelta): Promise<void>
  legacyGroups?: Record<string, Record<string, string>>
  scheduler?: DirectoryRuntimeScheduler
  watcherFactory?: DirectoryWatcherFactory
}

interface RuntimeGroup {
  key: string
  stable: DirectoryGroupStableState
  observed: Record<string, string>
  lastActivityAt: number
  snapshotSeen: boolean
  dirty: boolean
  version: number
  cancelTimer: (() => void) | null
}

interface RootSnapshot {
  root: string
  identity: string
  files: StableDirectoryFile[]
}

const defaultScheduler: DirectoryRuntimeScheduler = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs)
    timer.unref?.()
    return () => clearTimeout(timer)
  },
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function posixPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

function sortedFiles(files: readonly StableDirectoryFile[]): StableDirectoryFile[] {
  return [...files].sort((left, right) => left.relativePath.localeCompare(right.relativePath))
}

async function mapLimit<T>(
  items: readonly T[],
  concurrency: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      for (;;) {
        const index = nextIndex
        nextIndex += 1
        if (index >= items.length) return
        await work(items[index] as T)
      }
    },
  )
  await Promise.all(workers)
}

function filesToMap(files: readonly StableDirectoryFile[]): Record<string, string> {
  return Object.fromEntries(
    sortedFiles(files).map((file) => [file.relativePath, file.fingerprint]),
  )
}

function sameFiles(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
}

function manifestFingerprint(files: Record<string, string>): string {
  const entries = Object.entries(files).sort(([left], [right]) => left.localeCompare(right))
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
}

export function directoryMetadataFingerprint(
  stats: Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs'>,
): string {
  return `v1:${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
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
  return resolvePathInput(path.trim())
}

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
  return resolvePathInput(segments.join('/'), { base: expandedRoot })
}

export function directoryWatchStatePath(dataDir: string, triggerId: string): string {
  return join(triggerDirPath(dataDir, triggerId), 'runtime', DIRECTORY_STATE_FILE)
}

function directoryWatchStateDiagnosticPath(
  dataDir: string,
  triggerId: string,
  bytes: Uint8Array,
): string {
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  return join(
    triggerDirPath(dataDir, triggerId),
    'runtime',
    `${DIRECTORY_STATE_FILE}.corrupt-${digest}.json`,
  )
}

async function preserveCorruptDirectoryWatchState(
  dataDir: string,
  triggerId: string,
  bytes: Uint8Array,
): Promise<string> {
  const source = directoryWatchStatePath(dataDir, triggerId)
  const diagnosticPath = directoryWatchStateDiagnosticPath(dataDir, triggerId, bytes)
  await ensureDir(join(diagnosticPath, '..'))
  try {
    await copyFile(source, diagnosticPath, constants.COPYFILE_EXCL)
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
  }
  return diagnosticPath
}

function directoryConfigKey(source: DirectorySource): string {
  return JSON.stringify({
    root: expandUserPath(source.root),
    include: [...source.include].sort(),
    groupBy: source.groupBy,
  })
}

function defineRecordValue<T>(target: Record<string, T>, key: string, value: T): boolean {
  if (Object.prototype.hasOwnProperty.call(target, key)) return false
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
  return true
}

function normalizeFileMap(value: unknown): Record<string, string> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const files: Record<string, string> = {}
  for (const [path, fingerprint] of Object.entries(value as Record<string, unknown>)) {
    if (typeof fingerprint !== 'string' || fingerprint === '' || path.trim() === '') return null
    if (!defineRecordValue(files, posixPath(path), fingerprint)) return null
  }
  return files
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function normalizeWatchState(raw: unknown): DirectoryWatchState | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (
    value['schemaVersion'] !== DIRECTORY_STATE_VERSION ||
    typeof value['generation'] !== 'number' ||
    !Number.isSafeInteger(value['generation']) ||
    value['generation'] < 1 ||
    typeof value['root'] !== 'string' ||
    value['root'] === '' ||
    typeof value['rootIdentity'] !== 'string' ||
    value['rootIdentity'] === '' ||
    typeof value['configKey'] !== 'string' ||
    value['configKey'] === '' ||
    !isFiniteTimestamp(value['updatedAt']) ||
    value['groups'] === null ||
    typeof value['groups'] !== 'object' ||
    Array.isArray(value['groups'])
  ) {
    return null
  }
  const groups: Record<string, DirectoryGroupStableState> = {}
  for (const [key, rawGroup] of Object.entries(value['groups'] as Record<string, unknown>)) {
    if (rawGroup === null || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) return null
    const group = rawGroup as Record<string, unknown>
    const files = normalizeFileMap(group['files'])
    if (
      files === null ||
      typeof group['revision'] !== 'number' ||
      !Number.isSafeInteger(group['revision']) ||
      group['revision'] < 0 ||
      !isFiniteTimestamp(group['stableAt'])
    ) {
      return null
    }
    if (
      !defineRecordValue(groups, posixPath(key) || '.', {
        revision: group['revision'],
        stableAt: group['stableAt'],
        files,
      })
    ) {
      return null
    }
  }
  return {
    schemaVersion: DIRECTORY_STATE_VERSION,
    generation: value['generation'],
    root: value['root'],
    rootIdentity: value['rootIdentity'],
    configKey: value['configKey'],
    updatedAt: value['updatedAt'],
    groups,
  }
}

async function readDirectoryWatchStateResult(
  dataDir: string,
  triggerId: string,
): Promise<DirectoryWatchStateReadResult> {
  let bytes: Uint8Array
  try {
    bytes = await readFile(directoryWatchStatePath(dataDir, triggerId))
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { kind: 'absent', state: null }
    throw error
  }

  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown
  } catch {
    return {
      kind: 'corrupt',
      state: null,
      diagnosticPath: await preserveCorruptDirectoryWatchState(dataDir, triggerId, bytes),
    }
  }
  const state = normalizeWatchState(raw)
  if (state === null) {
    return {
      kind: 'corrupt',
      state: null,
      diagnosticPath: await preserveCorruptDirectoryWatchState(dataDir, triggerId, bytes),
    }
  }
  return { kind: 'valid', state }
}

export async function readDirectoryWatchState(
  dataDir: string,
  triggerId: string,
): Promise<DirectoryWatchState | null> {
  return (await readDirectoryWatchStateResult(dataDir, triggerId)).state
}

export async function writeDirectoryWatchState(
  dataDir: string,
  triggerId: string,
  state: DirectoryWatchState,
): Promise<void> {
  const path = directoryWatchStatePath(dataDir, triggerId)
  await ensureDir(join(path, '..'))
  await atomicWrite(path, `${JSON.stringify(state, null, 2)}\n`)
}

async function statFile(
  root: string,
  absolutePath: string,
  groupBy: TriggerDirectoryGroupBy,
): Promise<StableDirectoryFile | null> {
  let stats: BigIntStats
  try {
    stats = await lstat(absolutePath, { bigint: true })
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
  if (!stats.isFile()) return null
  const relativePath = posixPath(relative(root, absolutePath))
  const group = directoryGroupFor(relativePath, groupBy)
  return {
    relativePath,
    relativeDirectory: group.relativeDirectory,
    correlationKey: group.correlationKey,
    fingerprint: directoryMetadataFingerprint(stats),
    size: Number(stats.size),
    mtimeMs: Number(stats.mtimeNs / 1_000_000n),
  }
}

async function walkMatchingFiles(
  root: string,
  start: string,
  maxDepth: number,
  source: DirectorySource,
  groupKey: string | null,
): Promise<StableDirectoryFile[]> {
  const files: StableDirectoryFile[] = []
  try {
    const startStats = await lstat(start, { bigint: true })
    if (!startStats.isDirectory()) return files
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return files
    throw error
  }

  const matchedPaths: string[] = []
  let directories = [{ path: start, depth: 0 }]
  while (directories.length > 0) {
    const nextDirectories: Array<{ path: string; depth: number }> = []
    await mapLimit(directories, SCAN_CONCURRENCY, async ({ path: current, depth }) => {
      let entries
      try {
        entries = await readdir(current, { withFileTypes: true })
      } catch (error) {
        const code = errorCode(error)
        if (code === 'ENOENT' || code === 'ENOTDIR') return
        throw error
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        const absolutePath = join(current, entry.name)
        if (entry.isDirectory()) {
          if (depth < maxDepth) nextDirectories.push({ path: absolutePath, depth: depth + 1 })
          continue
        }
        if (!entry.isFile()) continue
        const relativePath = posixPath(relative(root, absolutePath))
        if (!matchesDirectoryInclude(relativePath, source.include)) continue
        const group = directoryGroupFor(relativePath, source.groupBy)
        if (groupKey !== null && group.correlationKey !== groupKey) continue
        matchedPaths.push(absolutePath)
      }
    })
    directories = nextDirectories
  }

  await mapLimit(matchedPaths, SCAN_CONCURRENCY, async (absolutePath) => {
    const file = await statFile(root, absolutePath, source.groupBy)
    if (file !== null) files.push(file)
  })
  return sortedFiles(files)
}

async function snapshotAll(source: DirectorySource, root: string): Promise<RootSnapshot> {
  const rootStats = await stat(root, { bigint: true })
  const files = await walkMatchingFiles(root, root, MAX_WALK_DEPTH, source, null)
  return {
    root,
    identity: `${rootStats.dev}:${rootStats.ino}`,
    files,
  }
}

async function snapshotGroup(
  source: DirectorySource,
  root: string,
  correlationKey: string,
): Promise<StableDirectoryFile[]> {
  const key = posixPath(correlationKey) || '.'
  if (source.groupBy === 'all') {
    const snapshot = await snapshotAll(source, root)
    return snapshot.files
  }
  if (source.groupBy === 'top-subdirectory') {
    if (key === '.') return walkMatchingFiles(root, root, 0, source, '.')
    if (key.includes('/')) return []
    const target = directoryWorkDirFor(root, key)
    return target === null
      ? []
      : walkMatchingFiles(root, target, MAX_WALK_DEPTH - 1, source, key)
  }
  const target = directoryWorkDirFor(root, key)
  if (target === null) return []
  if (!matchesDirectoryInclude(key, source.include)) return []
  const file = await statFile(root, target, source.groupBy)
  return file === null ? [] : [file]
}

function affectedGroupKeys(source: DirectorySource, rawPath: string): string[] | null {
  const path = posixPath(rawPath)
  if (path === '' || path === '.') return null
  if (source.groupBy === 'all') return ['.']
  if (source.groupBy === 'top-subdirectory') {
    const slash = path.indexOf('/')
    if (slash === -1) return ['.', path]
    return [path.slice(0, slash)]
  }
  if (!path.includes('/')) return null
  return [path]
}

function createNodeWatcher(
  root: string,
  onEvent: (event: DirectoryWatchEvent) => void,
  onError: (error: unknown) => void,
): DirectoryWatcher {
  const watcher: FSWatcher = watch(root, { recursive: true }, (type, filename) => {
    onEvent({
      type,
      path: typeof filename === 'string' ? posixPath(filename) : null,
    })
  })
  watcher.on('error', onError)
  return {
    close: () => watcher.close(),
  }
}

function isUnsupportedWatcher(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' || code === 'ENOSYS' || code === 'ENOTSUP'
}

export class DirectoryWatchRuntime {
  private readonly options: DirectoryWatchRuntimeOptions
  private readonly scheduler: DirectoryRuntimeScheduler
  private readonly watcherFactory: DirectoryWatcherFactory
  private readonly groups = new Map<string, RuntimeGroup>()
  private state: DirectoryWatchState | null = null
  private stateLoaded = false
  private root: string
  private rootIdentity: string | null = null
  private rootAvailable = false
  private watcher: DirectoryWatcher | null = null
  private rootProblem: 'missing' | 'error' | null = null
  private rootError: string | null = null
  private watcherProblem: 'unsupported' | 'error' | null = null
  private watcherError: string | null = null
  private runtimeError: string | null = null
  private retryDelay = WATCHER_RETRY_MIN_MS
  private initializing = false
  private closing = false
  private bufferedEvents: Array<{ event: DirectoryWatchEvent; at: number }> = []
  private fullRefreshCancel: (() => void) | null = null
  private recoveryCancel: (() => void) | null = null
  private statusState: DirectoryWatchStatusName
  private statusError: string | null = null
  private statusUpdatedAt: number
  private lastScanAt: number | null = null
  private lastScanDurationMs: number | null = null
  private statePersistPending = false
  private stateRecoveryError: string | null = null

  constructor(options: DirectoryWatchRuntimeOptions) {
    this.options = options
    this.scheduler = options.scheduler ?? defaultScheduler
    this.watcherFactory = options.watcherFactory ?? createNodeWatcher
    this.root = expandUserPath(options.source.root)
    this.statusState = options.watchEnabled ? 'starting' : 'stopped'
    this.statusUpdatedAt = this.scheduler.now()
  }

  status(): DirectoryWatchStatus {
    const now = this.scheduler.now()
    const dirtyGroups = [...this.groups.values()].filter((group) => group.dirty)
    return {
      state: this.statusState,
      error: this.statusError,
      updatedAt: this.statusUpdatedAt,
      listener: this.watcher !== null && this.watcherProblem === null ? 'filesystem' : 'none',
      lastScanAt: this.lastScanAt,
      lastScanDurationMs: this.lastScanDurationMs,
      pendingGroups: dirtyGroups.length,
      stabilityRemainingMs: dirtyGroups.reduce(
        (remaining, group) =>
          Math.max(remaining, group.lastActivityAt + this.options.source.settleMs - now),
        0,
      ),
    }
  }

  async start(): Promise<void> {
    await this.options.runExclusive(async () => {
      if (this.closing) return
      this.setStatus('starting', null)
      try {
        await this.reconcileWithBufferedEvents(async () => {
          await this.loadState()
          if (!(await this.refreshRoot())) return false
          await this.reconcileAll()
          this.runtimeError = null
          return true
        })
      } catch (error) {
        this.runtimeError = errorMessage(error)
        this.updateIdleStatus()
        throw error
      }
      this.updateIdleStatus()
    })
  }

  async checkNow(): Promise<void> {
    await this.options.runExclusive(async () => {
      if (this.closing) return
      try {
        await this.reconcileWithBufferedEvents(async () => {
          await this.loadState()
          if (!(await this.refreshRoot())) return false
          await this.reconcileAll()
          this.runtimeError = null
          return true
        })
      } catch (error) {
        this.runtimeError = errorMessage(error)
        this.updateIdleStatus()
        throw error
      }
      if (this.options.source.settleMs === 0) await this.checkDirtyGroups()
      this.updateIdleStatus()
    })
  }

  stop(): void {
    this.closing = true
    this.closeWatcher()
    this.fullRefreshCancel?.()
    this.fullRefreshCancel = null
    this.recoveryCancel?.()
    this.recoveryCancel = null
    for (const group of this.groups.values()) {
      group.cancelTimer?.()
      group.cancelTimer = null
    }
    this.setStatus('stopped', null)
  }

  private setStatus(state: DirectoryWatchStatusName, error: string | null): void {
    this.statusState = state
    this.statusError = error
    this.statusUpdatedAt = this.scheduler.now()
  }

  private updateIdleStatus(): void {
    if (this.rootProblem === 'missing') {
      return this.setStatus('root-missing', this.rootError ?? '监听目录不存在')
    }
    if (this.rootProblem === 'error') {
      return this.setStatus('error', this.rootError ?? '监听目录不可用')
    }
    if (this.watcherProblem === 'unsupported') {
      return this.setStatus('unsupported', this.watcherError ?? '当前文件系统不支持实时监听')
    }
    if (this.watcherProblem === 'error') {
      return this.setStatus('error', this.watcherError ?? '文件监听异常')
    }
    if (this.runtimeError !== null) return this.setStatus('error', this.runtimeError)
    if (this.stateRecoveryError !== null) return this.setStatus('error', this.stateRecoveryError)
    if (!this.options.watchEnabled) return this.setStatus('stopped', null)
    if ([...this.groups.values()].some((group) => group.dirty)) {
      return this.setStatus('settling', null)
    }
    this.setStatus(this.watcher === null ? 'starting' : 'watching', null)
  }

  private async loadState(): Promise<void> {
    if (this.stateLoaded) return
    const result = await readDirectoryWatchStateResult(this.options.dataDir, this.options.triggerId)
    this.state = result.state
    if (result.kind === 'corrupt') {
      this.statePersistPending = true
      this.stateRecoveryError = `目录监听状态文件损坏，已保留原文件用于诊断：${result.diagnosticPath}`
    }
    this.stateLoaded = true
  }

  private async reconcileWithBufferedEvents(work: () => Promise<boolean>): Promise<void> {
    this.initializing = true
    try {
      if (await work()) this.applyBufferedEvents()
    } finally {
      this.initializing = false
    }
  }

  private async refreshRoot(): Promise<boolean> {
    const configured = expandUserPath(this.options.source.root)
    let root: string
    let stats: BigIntStats
    try {
      root = await realpath(configured)
      stats = await stat(root, { bigint: true })
    } catch (error) {
      this.rootAvailable = false
      this.closeWatcher()
      if (errorCode(error) === 'ENOENT') {
        this.rootProblem = 'missing'
        this.rootError = '监听目录不存在'
        this.scheduleRecovery(ROOT_RETRY_MS)
        this.updateIdleStatus()
        return false
      }
      this.rootProblem = 'error'
      this.rootError = errorMessage(error)
      this.scheduleRecovery(ERROR_RETRY_MS)
      this.updateIdleStatus()
      return false
    }
    if (!stats.isDirectory()) {
      this.rootAvailable = false
      this.closeWatcher()
      this.rootProblem = 'error'
      this.rootError = '监听路径不是目录'
      this.scheduleRecovery(ERROR_RETRY_MS)
      this.updateIdleStatus()
      return false
    }

    const wasAvailable = this.rootAvailable
    const rootChanged =
      !wasAvailable || this.root !== root || this.rootIdentity !== `${stats.dev}:${stats.ino}`
    this.root = root
    const identity = `${stats.dev}:${stats.ino}`
    this.rootIdentity = identity
    this.rootAvailable = true
    this.rootProblem = null
    this.rootError = null
    const configKey = directoryConfigKey(this.options.source)
    if (this.state === null) {
      this.state = {
        schemaVersion: DIRECTORY_STATE_VERSION,
        generation: this.stateRecoveryError !== null
          ? Math.max(2, Math.floor(this.scheduler.now()))
          : 1,
        root,
        rootIdentity: identity,
        configKey,
        updatedAt: this.scheduler.now(),
        groups: Object.fromEntries(
          Object.entries(this.options.legacyGroups ?? {}).map(([key, files]) => [
            posixPath(key) || '.',
            { revision: 0, stableAt: 0, files: { ...files } },
          ]),
        ),
      }
      this.statePersistPending = true
      this.rebuildGroupsFromState()
    } else if (
      this.state.root !== root ||
      this.state.rootIdentity !== identity ||
      this.state.configKey !== configKey
    ) {
      this.state = {
        ...this.state,
        generation: this.state.generation + 1,
        root,
        rootIdentity: identity,
        configKey,
        updatedAt: this.scheduler.now(),
        groups: {},
      }
      this.statePersistPending = true
      this.clearGroups()
      this.rebuildGroupsFromState()
    } else if (this.groups.size === 0) {
      this.rebuildGroupsFromState()
    }
    if (rootChanged) {
      this.closeWatcher()
      if (this.options.watchEnabled && !this.closing) this.ensureWatcher()
    }
    return true
  }

  private rebuildGroupsFromState(): void {
    if (this.state === null) return
    for (const [key, stable] of Object.entries(this.state.groups)) {
      const existing = this.groups.get(key)
      if (existing !== undefined) {
        existing.stable = stable
        if (!existing.dirty) {
          existing.observed = { ...stable.files }
          existing.snapshotSeen = true
        }
        continue
      }
      this.groups.set(key, {
        key,
        stable,
        observed: { ...stable.files },
        lastActivityAt: stable.stableAt,
        snapshotSeen: true,
        dirty: false,
        version: 0,
        cancelTimer: null,
      })
    }
  }

  private clearGroups(): void {
    for (const group of this.groups.values()) group.cancelTimer?.()
    this.groups.clear()
  }

  private ensureWatcher(): void {
    if (
      this.watcher !== null ||
      !this.options.watchEnabled ||
      this.closing ||
      this.watcherProblem === 'unsupported'
    ) {
      return
    }
    try {
      this.watcher = this.watcherFactory(
        this.root,
        (event) => this.onWatcherEvent(event),
        (error) => this.onWatcherError(error),
      )
      this.watcherProblem = null
      this.watcherError = null
      this.retryDelay = WATCHER_RETRY_MIN_MS
    } catch (error) {
      this.watcher = null
      if (isUnsupportedWatcher(error)) {
        this.watcherProblem = 'unsupported'
        this.watcherError = '当前文件系统不支持实时监听'
        this.updateIdleStatus()
        return
      }
      this.watcherProblem = 'error'
      this.watcherError = errorMessage(error)
      this.updateIdleStatus()
      this.scheduleWatcherRetry()
    }
  }

  private closeWatcher(): void {
    if (this.watcher === null) return
    try {
      this.watcher.close()
    } catch {
      // 监听器已经失效时关闭也可能抛错，不能盖住真正的监听状态。
    }
    this.watcher = null
  }

  private onWatcherEvent(event: DirectoryWatchEvent): void {
    if (this.closing) return
    const at = this.scheduler.now()
    if (this.initializing) {
      this.bufferedEvents.push({ event, at })
      return
    }
    this.applyWatcherEvent(event, at)
  }

  private applyBufferedEvents(): void {
    const buffered = this.bufferedEvents
    this.bufferedEvents = []
    for (const item of buffered) this.applyWatcherEvent(item.event, item.at)
  }

  private applyWatcherEvent(event: DirectoryWatchEvent, at: number): void {
    if (event.path === null) {
      this.scheduleFullRefresh()
      return
    }
    const path = posixPath(event.path)
    if (path.split('/').some((segment) => segment.startsWith('.'))) return
    if (
      event.type === 'rename' &&
      this.options.source.groupBy === 'top-subdirectory' &&
      !path.includes('/')
    ) {
      this.scheduleFullRefresh()
      return
    }
    const keys = affectedGroupKeys(this.options.source, path)
    if (keys === null) {
      this.scheduleFullRefresh()
      return
    }
    for (const key of keys) this.markGroupActivity(key, at)
  }

  private markGroupActivity(key: string, at: number): void {
    const group = this.ensureGroup(key)
    group.dirty = true
    group.snapshotSeen = false
    group.lastActivityAt = Math.max(group.lastActivityAt, at)
    group.version += 1
    this.scheduleGroupCheck(group, group.lastActivityAt + this.options.source.settleMs)
    this.updateIdleStatus()
  }

  private ensureGroup(key: string): RuntimeGroup {
    const normalized = posixPath(key) || '.'
    const existing = this.groups.get(normalized)
    if (existing !== undefined) return existing
    const stable = this.state?.groups[normalized] ?? { revision: 0, stableAt: 0, files: {} }
    const group: RuntimeGroup = {
      key: normalized,
      stable,
      observed: { ...stable.files },
      lastActivityAt: 0,
      snapshotSeen: true,
      dirty: false,
      version: 0,
      cancelTimer: null,
    }
    this.groups.set(normalized, group)
    return group
  }

  private scheduleGroupCheck(group: RuntimeGroup, at: number): void {
    group.cancelTimer?.()
    const delay = Math.max(0, at - this.scheduler.now())
    group.cancelTimer = this.scheduler.setTimeout(() => {
      group.cancelTimer = null
      void this.options
        .runExclusive(async () => {
          if (this.closing) return
          if (!(await this.refreshRoot())) return
          if (this.groups.get(group.key) !== group) {
            await this.reconcileAll()
            this.updateIdleStatus()
            return
          }
          await this.checkGroup(group)
          this.runtimeError = null
          this.updateIdleStatus()
        })
        .catch((error: unknown) => this.handleRuntimeError(group, error))
    }, delay)
  }

  private scheduleFullRefresh(): void {
    if (this.fullRefreshCancel !== null || this.closing) return
    this.fullRefreshCancel = this.scheduler.setTimeout(() => {
      this.fullRefreshCancel = null
      void this.options
        .runExclusive(async () => {
          if (this.closing) return
          await this.reconcileWithBufferedEvents(async () => {
            if (!(await this.refreshRoot())) return false
            await this.reconcileAll()
            this.runtimeError = null
            return true
          })
          this.updateIdleStatus()
        })
        .catch((error: unknown) => {
          this.runtimeError = errorMessage(error)
          this.updateIdleStatus()
          this.scheduleRecovery(ERROR_RETRY_MS)
        })
    }, 0)
  }

  private async reconcileAll(): Promise<void> {
    const snapshot = await this.measuredSnapshot(() => snapshotAll(this.options.source, this.root))
    const grouped = new Map<string, StableDirectoryFile[]>()
    for (const file of snapshot.files) {
      const list = grouped.get(file.correlationKey) ?? []
      list.push(file)
      grouped.set(file.correlationKey, list)
    }
    const keys = new Set([
      ...Object.keys(this.state?.groups ?? {}),
      ...this.groups.keys(),
      ...grouped.keys(),
    ])
    const now = this.scheduler.now()
    for (const key of [...keys].sort()) {
      const group = this.ensureGroup(key)
      const files = sortedFiles(grouped.get(key) ?? [])
      const fresh = filesToMap(files)
      const observedChanged = !sameFiles(group.observed, fresh)
      if (observedChanged) {
        group.observed = fresh
        group.lastActivityAt = now
      }
      group.snapshotSeen = true
      group.dirty = !sameFiles(group.stable.files, fresh)
      if (group.dirty) {
        this.scheduleGroupCheck(group, group.lastActivityAt + this.options.source.settleMs)
      } else {
        group.cancelTimer?.()
        group.cancelTimer = null
      }
    }
    await this.persistPendingState()
  }

  private async measuredSnapshot<T>(scan: () => Promise<T>): Promise<T> {
    const startedAt = this.scheduler.now()
    const result = await scan()
    const endedAt = this.scheduler.now()
    this.lastScanAt = endedAt
    this.lastScanDurationMs = Math.max(0, endedAt - startedAt)
    return result
  }

  private async persistPendingState(): Promise<void> {
    if (!this.statePersistPending || this.state === null) return
    await writeDirectoryWatchState(this.options.dataDir, this.options.triggerId, this.state)
    this.statePersistPending = false
    this.stateRecoveryError = null
  }

  private async checkDirtyGroups(): Promise<void> {
    for (const group of this.groups.values()) {
      if (!group.dirty) continue
      await this.checkGroup(group)
    }
  }

  private async checkGroup(group: RuntimeGroup): Promise<void> {
    if (
      this.closing ||
      !group.dirty ||
      this.groups.get(group.key) !== group
    ) {
      return
    }
    const version = group.version
    const files = await this.measuredSnapshot(() =>
      snapshotGroup(this.options.source, this.root, group.key),
    )
    if (this.closing || this.groups.get(group.key) !== group) return
    if (group.version !== version) {
      group.observed = filesToMap(files)
      group.snapshotSeen = false
      this.scheduleGroupCheck(group, group.lastActivityAt + this.options.source.settleMs)
      return
    }
    const fresh = filesToMap(files)
    const now = this.scheduler.now()
    if (!group.snapshotSeen) {
      group.observed = fresh
      group.snapshotSeen = true
    } else if (!sameFiles(group.observed, fresh)) {
      group.observed = fresh
      group.lastActivityAt = now
      this.scheduleGroupCheck(group, now + this.options.source.settleMs)
      return
    }
    const remaining = group.lastActivityAt + this.options.source.settleMs - now
    if (remaining > 0) {
      this.scheduleGroupCheck(group, now + remaining)
      return
    }
    if (sameFiles(group.stable.files, fresh)) {
      group.observed = fresh
      group.dirty = false
      group.cancelTimer?.()
      group.cancelTimer = null
      return
    }
    await this.commitStable(group, files, now, version)
  }

  private async commitStable(
    group: RuntimeGroup,
    files: StableDirectoryFile[],
    stableAt: number,
    version: number,
  ): Promise<void> {
    if (this.state === null) throw new Error('目录状态还没有初始化')
    const key = group.key
    const nextFiles = filesToMap(files)
    const previousFiles = group.stable.files
    const added = files.filter((file) => previousFiles[file.relativePath] === undefined)
    const changed = files.filter((file) => {
      const previous = previousFiles[file.relativePath]
      return previous !== undefined && previous !== file.fingerprint
    })
    const currentPaths = new Set(files.map((file) => file.relativePath))
    const removed = Object.keys(previousFiles)
      .filter((path) => !currentPaths.has(path))
      .sort()
    const revision = group.stable.revision + 1
    const delta: DirectoryDelta = {
      correlationKey: key,
      generation: this.state.generation,
      revision,
      detectedAt: group.lastActivityAt,
      stableAt,
      stabilityWaitMs: Math.max(0, stableAt - group.lastActivityAt),
      scanDurationMs: this.lastScanDurationMs ?? 0,
      listener: this.watcher !== null && this.watcherProblem === null ? 'filesystem' : 'none',
      files,
      added,
      changed,
      removed,
      previousFingerprint: manifestFingerprint(previousFiles),
      contentFingerprint: manifestFingerprint(nextFiles),
      nextFiles,
    }
    const watched = filterDirectoryDeltaActions(delta, this.options.source.actions)
    const hasWatchedChanges = directoryDeltaHasChanges(watched)
    const nextStable: DirectoryGroupStableState = {
      revision,
      stableAt,
      files: nextFiles,
    }
    const nextState: DirectoryWatchState = {
      ...this.state,
      updatedAt: stableAt,
      groups: {
        ...this.state.groups,
        [key]: nextStable,
      },
    }
    if (hasWatchedChanges) await this.options.onDelta(watched)
    await writeDirectoryWatchState(this.options.dataDir, this.options.triggerId, nextState)
    this.state = nextState
    this.statePersistPending = false
    this.stateRecoveryError = null
    group.stable = nextStable
    if (group.version === version) {
      group.observed = nextFiles
      group.snapshotSeen = true
      group.dirty = false
      group.cancelTimer?.()
      group.cancelTimer = null
    } else {
      group.snapshotSeen = false
      group.dirty = true
      this.scheduleGroupCheck(group, group.lastActivityAt + this.options.source.settleMs)
    }
    if (hasWatchedChanges) await this.options.afterCommit?.(watched)
  }

  private handleRuntimeError(group: RuntimeGroup, error: unknown): void {
    if (this.closing) return
    this.runtimeError = errorMessage(error)
    this.updateIdleStatus()
    this.scheduleGroupCheck(group, this.scheduler.now() + ERROR_RETRY_MS)
  }

  private onWatcherError(error: unknown): void {
    if (this.closing) return
    this.closeWatcher()
    this.watcherProblem = isUnsupportedWatcher(error) ? 'unsupported' : 'error'
    this.watcherError = errorMessage(error)
    this.updateIdleStatus()
    if (this.watcherProblem === 'error') this.scheduleWatcherRetry()
  }

  private scheduleWatcherRetry(): void {
    if (this.recoveryCancel !== null || this.closing) return
    const delay = this.retryDelay
    this.retryDelay = Math.min(WATCHER_RETRY_MAX_MS, this.retryDelay * 2)
    this.recoveryCancel = this.scheduler.setTimeout(() => {
      this.recoveryCancel = null
      void this.options
        .runExclusive(async () => {
          if (this.closing || !this.options.watchEnabled) return
          await this.reconcileWithBufferedEvents(async () => {
            if (!(await this.refreshRoot())) return false
            this.ensureWatcher()
            if (this.watcher === null) return false
            await this.reconcileAll()
            this.runtimeError = null
            return true
          })
          this.updateIdleStatus()
        })
        .catch((error: unknown) => {
          this.runtimeError = errorMessage(error)
          this.updateIdleStatus()
          this.scheduleWatcherRetry()
        })
    }, delay)
  }

  private scheduleRecovery(delay: number): void {
    if (this.recoveryCancel !== null || this.closing) return
    this.recoveryCancel = this.scheduler.setTimeout(() => {
      this.recoveryCancel = null
      void this.options
        .runExclusive(async () => {
          if (this.closing) return
          await this.reconcileWithBufferedEvents(async () => {
            if (!(await this.refreshRoot())) return false
            if (this.options.watchEnabled) this.ensureWatcher()
            await this.reconcileAll()
            this.runtimeError = null
            return true
          })
          this.updateIdleStatus()
        })
        .catch((error: unknown) => {
          this.runtimeError = errorMessage(error)
          this.updateIdleStatus()
          this.scheduleRecovery(ERROR_RETRY_MS)
        })
    }, delay)
  }
}
