import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'
import { constants, existsSync, readFileSync, realpathSync } from 'node:fs'
import { access, copyFile, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { githubRequestTarget } from '@agentdeck/skill-source'
import {
  AppUpdateArchiveError,
  extractAppPackage,
  type AppPackageManifest,
} from './app-update-archive.ts'
import type { AppUpdatePlan } from './app-update-swap.ts'
import { isAbsolutePathInput, normalizePathInput } from './path-input.ts'
import {
  TRUSTED_RELEASE_KEYS,
  verifyReleaseManifestSignature,
} from './release-signing.ts'
import { readVersionInfo } from './version-info.ts'

export const DEFAULT_APP_UPDATE_FEED =
  'https://github.com/cttmayi/agentdeck/releases/latest/download/latest.json'

const MAX_FEED_BYTES = 64 * 1024
const MAX_SIGNATURE_BYTES = 16 * 1024
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
const FEED_TIMEOUT_MS = 30_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000
const UPDATE_DIR_NAME = 'app-update'

export type AppUpdateMode = 'installed' | 'development'
export type AppUpdateStateName =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'preparing'
  | 'restarting'
  | 'error'

export type AppUpdateErrorCode =
  | 'development'
  | 'unsupported'
  | 'unsafe_layout'
  | 'busy'
  | 'invalid_token'
  | 'tasks_running'
  | 'not_checked'
  | 'not_available'
  | 'not_newer'
  | 'install_dir_unwritable'
  | 'feed_failed'
  | 'invalid_manifest'
  | 'download_failed'
  | 'checksum_mismatch'
  | 'size_mismatch'
  | 'archive_invalid'
  | 'helper_failed'

export interface AppUpdateError {
  code: AppUpdateErrorCode
  message: string
}

export interface AppUpdateProgress {
  received: number
  total: number
}

export interface AppUpdateState {
  state: AppUpdateStateName
  currentVersion: string
  latestVersion: string | null
  mode: AppUpdateMode
  supported: boolean
  operationToken: string
  progress: AppUpdateProgress | null
  error: AppUpdateError | null
}

export interface AppUpdateManifest {
  schemaVersion: 1
  version: string
  tag: string
  package: string
  sha256: string
  size: number
}

export interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export interface AppUpdateLaunch {
  nodePath: string
  execArgv: string[]
  args: string[]
  cwd: string
}

export interface PreparedAppUpdateHelper {
  plan: AppUpdatePlan
  planPath: string
  helperPath: string
}

export interface DaemonAppUpdateOptions {
  currentVersion?: string
  mode?: AppUpdateMode
  installRoot?: string
  feedUrl?: string
  githubProxy?: string | null
  fetchImpl?: typeof fetch
  trustedReleaseKeys?: ReadonlyArray<{ keyId: string; publicKeyPem: string }>
  activeRunCount?: () => number
  /** 升级不能覆盖或踩到的目录（数据/工作区/技能等）。 */
  protectedPaths?: readonly string[]
  requestRestart: () => void
  launch?: Partial<AppUpdateLaunch>
  launchHelper?: (prepared: PreparedAppUpdateHelper) => Promise<void>
  now?: () => number
  log?: (message: string) => void
}

export interface AppUpdateManagerConfig extends Omit<DaemonAppUpdateOptions, 'currentVersion' | 'mode' | 'installRoot'> {
  currentVersion: string
  mode: AppUpdateMode
  installRoot: string | null
  dataDir: string
  protectedPaths: readonly string[]
  activeRunCount: () => number
}

interface AppUpdateTransaction {
  transactionDir: string
  stagingRoot: string
  stagedPackageRoot: string
  backupRoot: string
  installRoot: string
  logPath: string
  resultPath: string
}

export class AppUpdateRequestError extends Error {
  readonly code: AppUpdateErrorCode
  readonly status: number
  readonly state: AppUpdateState

  constructor(code: AppUpdateErrorCode, status: number, message: string, state: AppUpdateState) {
    super(message)
    this.name = 'AppUpdateRequestError'
    this.code = code
    this.status = status
    this.state = state
  }
}

export class AppUpdateManifestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AppUpdateManifestError'
  }
}

export function parseSemver(input: string): ParsedSemver | null {
  const raw = input.trim().replace(/^v/, '')
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      raw,
    )
  if (match === null) return null
  const prerelease = match[4] === undefined ? [] : match[4].split('.')
  if (prerelease.some((part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith('0'))) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  }
}

export function compareSemver(left: string, right: string): number | null {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (a === null || b === null) return null
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < length; i += 1) {
    const x = a.prerelease[i]
    const y = b.prerelease[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNumber = /^\d+$/.test(x)
    const yNumber = /^\d+$/.test(y)
    if (xNumber && yNumber) return Number(x) > Number(y) ? 1 : -1
    if (xNumber) return -1
    if (yNumber) return 1
    return x > y ? 1 : -1
  }
  return 0
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const compared = compareSemver(candidate, current)
  return compared !== null && compared > 0
}

function nonEmptyString(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppUpdateManifestError(`latest.json 的 ${key} 必须是非空字符串`)
  }
  return value.trim()
}

export function parseAppUpdateManifest(raw: unknown): AppUpdateManifest {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppUpdateManifestError('latest.json 必须是对象')
  }
  const record = raw as Record<string, unknown>
  if (record['schemaVersion'] !== 1) throw new AppUpdateManifestError('latest.json 的 schemaVersion 必须是 1')
  const version = nonEmptyString(record, 'version').replace(/^v/, '')
  const parsed = parseSemver(version)
  if (parsed === null) throw new AppUpdateManifestError(`latest.json 的版本号不合法：${version}`)
  const tag = nonEmptyString(record, 'tag')
  const packageName = nonEmptyString(record, 'package')
  if (packageName !== `agentdeck-${version}.tgz`) {
    throw new AppUpdateManifestError(
      `latest.json 的 package 必须是 agentdeck-${version}.tgz，实得 ${packageName}`,
    )
  }
  const sha256 = nonEmptyString(record, 'sha256').toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new AppUpdateManifestError('latest.json 的 sha256 不合法')
  const size = record['size']
  if (!Number.isInteger(size) || (size as number) <= 0 || (size as number) > MAX_ARCHIVE_BYTES) {
    throw new AppUpdateManifestError(`latest.json 的 size 必须在 1 到 ${MAX_ARCHIVE_BYTES} 之间`)
  }
  return { schemaVersion: 1, version, tag, package: packageName, sha256, size: size as number }
}

async function readBoundedResponse(response: Response, limit: number, label: string): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error(`${label}没有响应正文`)
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const next = await reader.read()
    if (next.done) break
    size += next.value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      throw new Error(`${label}超过 ${limit} 字节上限`)
    }
    chunks.push(next.value)
  }
  return Buffer.concat(chunks)
}

function resolveHttpUrl(raw: string, label: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`${label}不是合法 URL：${raw}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${label}只支持 http/https：${raw}`)
  }
  return url.href
}

export async function fetchAppUpdateManifest(options: {
  feedUrl?: string
  githubProxy?: string | null
  fetchImpl?: typeof fetch
  trustedReleaseKeys?: ReadonlyArray<{ keyId: string; publicKeyPem: string }>
}): Promise<{ manifest: AppUpdateManifest; assetUrl: string; signingKeyId: string }> {
  const feedUrl = resolveHttpUrl(options.feedUrl ?? DEFAULT_APP_UPDATE_FEED, '更新源')
  const target = githubRequestTarget(feedUrl, options.githubProxy ?? null)
  const fetchImpl = options.fetchImpl ?? fetch
  const response = await fetchImpl(target.url, {
    headers: { accept: 'application/json', 'user-agent': 'AgentDeck' },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`更新源返回 HTTP ${response.status}`)
  const bytes = await readBoundedResponse(response, MAX_FEED_BYTES, 'latest.json')
  const signatureUrl = new URL(feedUrl)
  signatureUrl.pathname = `${signatureUrl.pathname}.sig`
  const signatureTarget = githubRequestTarget(signatureUrl.href, options.githubProxy ?? null)
  const signatureResponse = await fetchImpl(signatureTarget.url, {
    headers: { accept: 'application/json', 'user-agent': 'AgentDeck' },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  })
  if (!signatureResponse.ok) {
    throw new AppUpdateManifestError(
      signatureResponse.status === 404
        ? '更新源缺少 latest.json.sig，拒绝未签名的发布清单'
        : `读取 Release 清单签名失败：HTTP ${signatureResponse.status}`,
    )
  }
  const signatureBytes = await readBoundedResponse(
    signatureResponse,
    MAX_SIGNATURE_BYTES,
    'latest.json.sig',
  )
  let verification: { keyId: string }
  try {
    verification = verifyReleaseManifestSignature(
      bytes,
      signatureBytes,
      options.trustedReleaseKeys ?? TRUSTED_RELEASE_KEYS,
    )
  } catch (error) {
    throw new AppUpdateManifestError(`更新清单验签失败：${errorMessage(error)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8')) as unknown
  } catch (err) {
    throw new AppUpdateManifestError(`latest.json 不是合法 JSON：${String(err)}`)
  }
  const manifest = parseAppUpdateManifest(parsed)
  return {
    manifest,
    assetUrl: new URL(manifest.package, feedUrl).href,
    signingKeyId: verification.keyId,
  }
}

async function downloadUpdatePackage(options: {
  assetUrl: string
  manifest: AppUpdateManifest
  destination: string
  githubProxy?: string | null
  fetchImpl?: typeof fetch
  onProgress?: (progress: AppUpdateProgress) => void
}): Promise<void> {
  const target = githubRequestTarget(options.assetUrl, options.githubProxy ?? null)
  const fetchImpl = options.fetchImpl ?? fetch
  const response = await fetchImpl(target.url, {
    headers: { accept: 'application/octet-stream', 'user-agent': 'AgentDeck' },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`安装包下载返回 HTTP ${response.status}`)
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error('安装包响应没有正文')

  const temporary = `${options.destination}.part`
  const handle = await open(temporary, 'wx', 0o600)
  const hash = createHash('sha256')
  let received = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      const bytes = Buffer.from(next.value)
      received += bytes.length
      if (received > options.manifest.size || received > MAX_ARCHIVE_BYTES) {
        await reader.cancel().catch(() => {})
        throw new AppUpdateArchiveError('too_large', '下载内容超过更新清单声明的大小')
      }
      hash.update(bytes)
      await handle.write(bytes)
      options.onProgress?.({ received, total: options.manifest.size })
    }
    await handle.sync()
  } catch (err) {
    await handle.close().catch(() => {})
    await rm(temporary, { force: true }).catch(() => {})
    throw err
  }
  await handle.close()

  if (received !== options.manifest.size) {
    await rm(temporary, { force: true })
    throw new AppUpdateArchiveError(
      'size_mismatch',
      `安装包大小不符：期望 ${options.manifest.size}，实得 ${received}`,
    )
  }
  const digest = hash.digest('hex')
  if (digest !== options.manifest.sha256) {
    await rm(temporary, { force: true })
    throw new AppUpdateArchiveError('checksum_mismatch', `安装包 SHA-256 不匹配：期望 ${options.manifest.sha256}，实得 ${digest}`)
  }
  await rename(temporary, options.destination)
}

export function isPathInside(parent: string, candidate: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel))
}

function pathsOverlap(left: string, right: string): boolean {
  return isPathInside(left, right) || isPathInside(right, left)
}

export function detectInstallLayout(moduleUrl: string = import.meta.url): {
  mode: AppUpdateMode
  installRoot: string | null
} {
  let dir = dirname(fileURLToPath(moduleUrl))
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) {
      return { mode: 'development', installRoot: null }
    }
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as unknown
      if (
        manifest !== null &&
        typeof manifest === 'object' &&
        (manifest as Record<string, unknown>)['name'] === 'agentdeck'
      ) {
        return { mode: 'installed', installRoot: realpathSync(dir) }
      }
    } catch {
      // 继续向上找安装根
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return { mode: 'development', installRoot: null }
}

export function buildLaunchArgs(args: readonly string[]): string[] {
  return args.includes('--no-open') ? [...args] : [...args, '--no-open']
}

function randomToken(): string {
  return randomBytes(24).toString('hex')
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function fsErrorCode(err: unknown): string | null {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : null
}

export class AppUpdateManager {
  readonly #config: AppUpdateManagerConfig
  #state: AppUpdateState
  #manifest: AppUpdateManifest | null = null
  #assetUrl: string | null = null
  #busy = false

  constructor(config: AppUpdateManagerConfig) {
    this.#config = config
    const installRoot = config.installRoot
    const supported = config.mode === 'installed' && installRoot !== null
    const unsafeLayout =
      supported &&
      installRoot !== null &&
      [config.dataDir, ...config.protectedPaths].some((path) => pathsOverlap(installRoot, path))
    this.#state = {
      state: supported && !unsafeLayout ? 'idle' : 'unsupported',
      currentVersion: config.currentVersion,
      latestVersion: null,
      mode: config.mode,
      supported: supported && !unsafeLayout,
      operationToken: randomToken(),
      progress: null,
      error:
        config.mode === 'development'
          ? { code: 'development', message: '当前是源码运行模式，应用内升级只适用于安装版。' }
            : !supported
              ? { code: 'unsupported', message: '找不到可替换的程序安装目录。' }
              : unsafeLayout
                ? { code: 'unsafe_layout', message: '程序安装目录与数据、工作区或技能目录重叠，拒绝自动替换。' }
              : null,
    }
  }

  getState(): AppUpdateState {
    return {
      ...this.#state,
      progress: this.#state.progress === null ? null : { ...this.#state.progress },
      error: this.#state.error === null ? null : { ...this.#state.error },
    }
  }

  requestRestart(): void {
    this.#config.requestRestart()
  }

  #assertSupported(): void {
    if (!this.#state.supported || this.#config.installRoot === null) {
      throw new AppUpdateRequestError(
        this.#state.mode === 'development' ? 'development' : 'unsupported',
        409,
        this.#state.error?.message ?? '当前安装不支持应用内升级',
        this.getState(),
      )
    }
  }

  #assertNotBusy(): void {
    if (this.#busy) {
      throw new AppUpdateRequestError('busy', 409, '已有更新操作正在进行，请稍候。', this.getState())
    }
  }

  #assertNotRestarting(): void {
    if (this.#state.state === 'restarting') {
      throw new AppUpdateRequestError('busy', 409, '更新助手已开始，应用即将重启，不能再次发起操作。', this.getState())
    }
  }

  #assertToken(actual: string | null | undefined): void {
    const left = Buffer.from(actual ?? '', 'utf8')
    const right = Buffer.from(this.#state.operationToken, 'utf8')
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new AppUpdateRequestError('invalid_token', 403, '更新令牌无效，请刷新页面后重试。', this.getState())
    }
  }

  #assertNoActiveRuns(): void {
    if (this.#config.activeRunCount() > 0) {
      throw new AppUpdateRequestError('tasks_running', 409, '仍有任务在运行，请等它们结束后再安装更新。', this.getState())
    }
  }

  #setError(code: AppUpdateErrorCode, message: string, state: AppUpdateStateName = 'error'): void {
    this.#state = {
      ...this.#state,
      state,
      progress: null,
      error: { code, message },
    }
  }

  async check(operationToken: string | null | undefined): Promise<AppUpdateState> {
    this.#assertSupported()
    this.#assertNotBusy()
    this.#assertNotRestarting()
    this.#assertToken(operationToken)
    this.#busy = true
    this.#state = {
      ...this.#state,
      state: 'checking',
      progress: null,
      error: null,
    }
    try {
      const fetched = await fetchAppUpdateManifest({
        ...(this.#config.feedUrl ? { feedUrl: this.#config.feedUrl } : {}),
        githubProxy: this.#config.githubProxy ?? null,
        ...(this.#config.fetchImpl ? { fetchImpl: this.#config.fetchImpl } : {}),
        ...(this.#config.trustedReleaseKeys
          ? { trustedReleaseKeys: this.#config.trustedReleaseKeys }
          : {}),
      })
      this.#manifest = fetched.manifest
      this.#assetUrl = fetched.assetUrl
      const newer = isNewerVersion(fetched.manifest.version, this.#state.currentVersion)
      this.#state = {
        ...this.#state,
        state: newer ? 'available' : 'up_to_date',
        latestVersion: fetched.manifest.version,
        progress: null,
        error: null,
      }
    } catch (err) {
      const code = err instanceof AppUpdateManifestError ? 'invalid_manifest' : 'feed_failed'
      this.#manifest = null
      this.#assetUrl = null
      this.#setError(code, `检查更新失败：${errorMessage(err)}`)
    } finally {
      this.#busy = false
    }
    return this.getState()
  }

  async install(operationToken: string | null | undefined): Promise<AppUpdateState> {
    this.#assertSupported()
    this.#assertNotBusy()
    this.#assertNotRestarting()
    this.#assertToken(operationToken)
    if (this.#state.state !== 'available' || this.#manifest === null || this.#assetUrl === null) {
      throw new AppUpdateRequestError('not_available', 409, '请先检查并确认有可用更新。', this.getState())
    }
    this.#assertNoActiveRuns()

    const manifest = this.#manifest
    const assetUrl = this.#assetUrl
    this.#busy = true
    this.#state = { ...this.#state, state: 'downloading', progress: { received: 0, total: manifest.size }, error: null }
    let stagingRoot: string | null = null
    let transactionDir: string | null = null
    try {
      const transaction = await this.#createTransaction()
      transactionDir = transaction.transactionDir
      stagingRoot = transaction.stagingRoot
      const archivePath = join(transactionDir, manifest.package)
      const downloadTarget = resolveHttpUrl(assetUrl, '安装包地址')
      await downloadUpdatePackage({
        assetUrl: downloadTarget,
        manifest,
        destination: archivePath,
        githubProxy: this.#config.githubProxy ?? null,
        ...(this.#config.fetchImpl ? { fetchImpl: this.#config.fetchImpl } : {}),
        onProgress: (progress) => {
          this.#state = { ...this.#state, progress }
        },
      })
      this.#state = { ...this.#state, state: 'preparing', progress: null }
      await this.#prepareAndLaunch(manifest, archivePath, transaction)
      this.#state = {
        ...this.#state,
        state: 'restarting',
        latestVersion: manifest.version,
        progress: null,
        error: null,
        operationToken: randomToken(),
      }
      return this.getState()
    } catch (err) {
      if (stagingRoot !== null) await rm(stagingRoot, { recursive: true, force: true }).catch(() => {})
      if (transactionDir !== null) await rm(transactionDir, { recursive: true, force: true }).catch(() => {})
      const mapped = this.#classifyInstallError(err)
      this.#state = {
        ...this.#state,
        state: 'available',
        progress: null,
        error: mapped,
      }
      throw new AppUpdateRequestError(mapped.code, mapped.code === 'helper_failed' ? 500 : 409, mapped.message, this.getState())
    } finally {
      this.#busy = false
    }
  }

  async installLocal(archivePathInput: string, operationToken: string | null | undefined): Promise<AppUpdateState> {
    this.#assertSupported()
    this.#assertNotBusy()
    this.#assertNotRestarting()
    this.#assertToken(operationToken)
    if (typeof archivePathInput !== 'string') {
      throw new AppUpdateRequestError('archive_invalid', 400, '本地安装包路径必须是绝对路径。', this.getState())
    }
    const archivePath = normalizePathInput(archivePathInput)
    if (!isAbsolutePathInput(archivePath)) {
      throw new AppUpdateRequestError('archive_invalid', 400, '本地安装包路径必须是绝对路径。', this.getState())
    }
    if (!archivePath.toLowerCase().endsWith('.tgz')) {
      throw new AppUpdateRequestError('archive_invalid', 400, '本地安装包必须是 .tgz 文件。', this.getState())
    }
    this.#assertNoActiveRuns()

    this.#busy = true
    this.#state = { ...this.#state, state: 'preparing', progress: null, error: null }
    let stagingRoot: string | null = null
    let transactionDir: string | null = null
    try {
      const info = await stat(archivePath)
      if (!info.isFile() || info.size <= 0 || info.size > MAX_ARCHIVE_BYTES) {
        throw new AppUpdateArchiveError('invalid_package', '本地安装包不存在、不是文件或大小不合法')
      }
      const transaction = await this.#createTransaction()
      transactionDir = transaction.transactionDir
      stagingRoot = transaction.stagingRoot
      await this.#prepareAndLaunch(null, archivePath, transaction)
      const installedVersion = this.#state.latestVersion ?? this.#state.currentVersion
      this.#state = {
        ...this.#state,
        state: 'restarting',
        latestVersion: installedVersion,
        progress: null,
        error: null,
        operationToken: randomToken(),
      }
      return this.getState()
    } catch (err) {
      if (stagingRoot !== null) await rm(stagingRoot, { recursive: true, force: true }).catch(() => {})
      if (transactionDir !== null) await rm(transactionDir, { recursive: true, force: true }).catch(() => {})
      const mapped = this.#classifyInstallError(err)
      this.#state = { ...this.#state, state: 'idle', progress: null, error: mapped }
      throw new AppUpdateRequestError(mapped.code, mapped.code === 'helper_failed' ? 500 : 409, mapped.message, this.getState())
    } finally {
      this.#busy = false
    }
  }

  async #createTransaction(): Promise<AppUpdateTransaction> {
    const installRoot = this.#config.installRoot
    if (installRoot === null) throw new AppUpdateRequestError('unsupported', 409, '找不到安装目录。', this.getState())
    const parent = dirname(installRoot)
    try {
      await access(parent, constants.W_OK)
      await access(installRoot, constants.W_OK)
    } catch (err) {
      throw new AppUpdateRequestError(
        'install_dir_unwritable',
        409,
        `程序安装目录不可写：${errorMessage(err)}`,
        this.getState(),
      )
    }
    const id = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
    const base = basename(installRoot)
    const updateRoot = join(this.#config.dataDir, UPDATE_DIR_NAME)
    const transactionDir = join(updateRoot, id)
    const stagingRoot = join(parent, `.${base}.update-${id}`)
    const backupRoot = join(parent, `.${base}.backup-${id}`)
    try {
      await mkdir(transactionDir, { recursive: true })
    } catch (err) {
      throw new AppUpdateRequestError(
        'install_dir_unwritable',
        409,
        `无法创建更新临时目录：${errorMessage(err)}`,
        this.getState(),
      )
    }
    return {
      transactionDir,
      stagingRoot,
      stagedPackageRoot: join(stagingRoot, 'package'),
      backupRoot,
      installRoot,
      logPath: join(updateRoot, 'update.log'),
      resultPath: join(updateRoot, 'last-result.json'),
    }
  }

  async #prepareAndLaunch(
    expected: AppUpdateManifest | null,
    archivePath: string,
    transaction: AppUpdateTransaction,
  ): Promise<void> {
    const extracted = await extractAppPackage(archivePath, transaction.stagingRoot)
    this.#verifyExtracted(extracted.manifest, expected)
    const helperSource = join(extracted.packageRoot, 'dist', 'agentdeck-update.mjs')
    const helperPath = join(transaction.transactionDir, 'agentdeck-update.mjs')
    await copyFile(helperSource, helperPath)
    this.#assertNoActiveRuns()

    const launch = this.#config.launch ?? {}
    const plan: AppUpdatePlan = {
      schemaVersion: 1,
      pid: process.pid,
      installRoot: transaction.installRoot,
      stagingRoot: transaction.stagingRoot,
      stagedPackageRoot: extracted.packageRoot,
      backupRoot: transaction.backupRoot,
      transactionDir: transaction.transactionDir,
      dataDir: this.#config.dataDir,
      nodePath: launch.nodePath ?? process.execPath,
      entryPath: join(transaction.installRoot, 'dist', 'agentdeck.mjs'),
      execArgv: [...(launch.execArgv ?? process.execArgv)],
      args: buildLaunchArgs(launch.args ?? process.argv.slice(2)),
      cwd: launch.cwd ?? process.cwd(),
      oldVersion: this.#state.currentVersion,
      targetVersion: extracted.manifest.version,
      logPath: transaction.logPath,
      resultPath: transaction.resultPath,
      readyPath: join(transaction.transactionDir, 'ready.json'),
    }
    const planPath = join(transaction.transactionDir, 'plan.json')
    await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8')
    this.#state = { ...this.#state, latestVersion: extracted.manifest.version }

    try {
      if (this.#config.launchHelper) {
        await this.#config.launchHelper({ plan, planPath, helperPath })
      } else {
        await launchUpdateHelper(plan, helperPath, planPath)
      }
    } catch (err) {
      throw new AppUpdateRequestError('helper_failed', 500, `无法启动更新助手：${errorMessage(err)}`, this.getState())
    }
  }

  #verifyExtracted(actual: AppPackageManifest, expected: AppUpdateManifest | null): void {
    if (expected !== null) {
      if (actual.version !== expected.version) {
        throw new AppUpdateArchiveError(
          'invalid_package',
          `安装包版本 ${actual.version} 与更新清单 ${expected.version} 不一致`,
        )
      }
      return
    }
    if (!isNewerVersion(actual.version, this.#state.currentVersion)) {
      throw new AppUpdateRequestError(
        'not_newer',
        409,
        `本地安装包版本 ${actual.version} 不高于当前版本 ${this.#state.currentVersion}`,
        this.getState(),
      )
    }
  }

  #classifyInstallError(err: unknown): AppUpdateError {
    if (err instanceof AppUpdateRequestError) return { code: err.code, message: err.message }
    const fsCode = fsErrorCode(err)
    if (fsCode === 'EACCES' || fsCode === 'EPERM' || fsCode === 'EROFS') {
      return { code: 'install_dir_unwritable', message: `程序安装目录不可写：${errorMessage(err)}` }
    }
    if (err instanceof AppUpdateArchiveError) {
      if (err.code === 'checksum_mismatch') return { code: 'checksum_mismatch', message: err.message }
      if (err.code === 'size_mismatch') return { code: 'size_mismatch', message: err.message }
      return { code: 'archive_invalid', message: err.message }
    }
    if (err instanceof AppUpdateManifestError) return { code: 'invalid_manifest', message: err.message }
    if (this.#state.state === 'downloading') return { code: 'download_failed', message: `下载安装包失败：${errorMessage(err)}` }
    if (this.#state.state === 'preparing') {
      if (/SHA-256/.test(errorMessage(err))) return { code: 'checksum_mismatch', message: errorMessage(err) }
      if (/大小不符/.test(errorMessage(err))) return { code: 'size_mismatch', message: errorMessage(err) }
      return { code: 'archive_invalid', message: `安装包校验失败：${errorMessage(err)}` }
    }
    return { code: 'archive_invalid', message: errorMessage(err) }
  }
}

async function launchUpdateHelper(plan: AppUpdatePlan, helperPath: string, planPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(plan.nodePath, [helperPath, planPath], {
      cwd: plan.cwd,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: process.env,
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export async function createAppUpdateManager(
  options: DaemonAppUpdateOptions & { dataDir: string; activeRunCount: () => number },
): Promise<AppUpdateManager> {
  const layout =
    options.mode !== undefined || options.installRoot !== undefined
      ? { mode: options.mode ?? 'installed', installRoot: options.installRoot ?? null }
      : detectInstallLayout()
  let currentVersion = options.currentVersion
  if (currentVersion === undefined) {
    currentVersion = (await readVersionInfo()).version ?? undefined
  }
  return new AppUpdateManager({
    ...options,
    currentVersion: currentVersion ?? '0.0.0',
    mode: layout.mode,
    installRoot: layout.installRoot,
    dataDir: options.dataDir,
    protectedPaths: options.protectedPaths ?? [],
    activeRunCount: options.activeRunCount,
  })
}
