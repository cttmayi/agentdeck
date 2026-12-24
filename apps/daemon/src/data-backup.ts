import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import { acquireLock } from '@agentdeck/store-file'
import { extract as tarExtract, pack as tarPack } from 'tar-stream'
import { resolvePathInput } from './path-input.ts'

export const DATA_BACKUP_FORMAT = 'agentdeck-data-backup'
export const DATA_BACKUP_FORMAT_VERSION = 1
export const DATA_BACKUP_MANIFEST = '.agentdeck-backup-manifest.json'

const DEFAULT_MAX_ENTRIES = 200_000
const DEFAULT_MAX_EXTRACTED_BYTES = 20 * 1024 * 1024 * 1024
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024
const EXCLUDED_TOP_LEVEL = new Set(['lock', 'tmp'])

export type DataBackupErrorCode =
  | 'unsafe_path'
  | 'unsupported_entry'
  | 'too_many_entries'
  | 'too_large'
  | 'duplicate_entry'
  | 'invalid_manifest'
  | 'checksum_mismatch'
  | 'size_mismatch'
  | 'data_dir_in_use'

export class DataBackupError extends Error {
  readonly code: DataBackupErrorCode

  constructor(code: DataBackupErrorCode, message: string) {
    super(message)
    this.name = 'DataBackupError'
    this.code = code
  }
}

export interface DataBackupFile {
  path: string
  size: number
  sha256: string
  mode: number
  mtimeMs: number
}

export interface DataBackupManifest {
  format: typeof DATA_BACKUP_FORMAT
  formatVersion: typeof DATA_BACKUP_FORMAT_VERSION
  createdAt: number
  applicationVersion: string | null
  excluded: string[]
  skipped: Array<{ path: string; reason: 'symlink' | 'special' }>
  files: DataBackupFile[]
  totalBytes: number
}

export interface DataBackupSummary {
  archivePath: string
  archiveBytes: number
  archiveSha256: string
  fileCount: number
  totalBytes: number
  skipped: DataBackupManifest['skipped']
}

export interface DataRestoreSummary {
  dataDir: string
  restoredFiles: number
  restoredBytes: number
  applicationVersion: string | null
  createdAt: number
  previousDataDir: string | null
}

export interface DataBackupArchiveLimits {
  maxEntries: number
  maxExtractedBytes: number
}

function randomSuffix(): string {
  return randomBytes(6).toString('hex')
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel))
}

function safeArchivePath(rawName: string): string {
  if (rawName.includes('\0') || rawName.includes('\\')) {
    throw new DataBackupError('unsafe_path', `备份包路径含非法字符：${JSON.stringify(rawName)}`)
  }
  if (posix.isAbsolute(rawName) || /^[A-Za-z]:/.test(rawName)) {
    throw new DataBackupError('unsafe_path', `备份包不能使用绝对路径：${rawName}`)
  }
  if (rawName.split('/').some((part) => part === '..')) {
    throw new DataBackupError('unsafe_path', `备份包路径越出目标目录：${rawName}`)
  }
  const normalized = posix.normalize(rawName).replace(/^\.\//, '')
  if (normalized === '' || normalized === '.' || normalized.startsWith('../')) {
    throw new DataBackupError('unsafe_path', `备份包路径不合法：${rawName}`)
  }
  return normalized
}

async function hashFile(path: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    const bytes = chunk as Buffer
    size += bytes.length
    hash.update(bytes)
  }
  return { sha256: hash.digest('hex'), size }
}

async function collectBackupFiles(dataDir: string): Promise<{
  files: DataBackupFile[]
  skipped: DataBackupManifest['skipped']
}> {
  const files: DataBackupFile[] = []
  const skipped: DataBackupManifest['skipped'] = []

  async function walk(absoluteDir: string, relativeDir: string): Promise<void> {
    const entries = await readdir(absoluteDir, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const archivePath = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`
      if (relativeDir === '' && EXCLUDED_TOP_LEVEL.has(entry.name)) continue
      const absolutePath = join(absoluteDir, entry.name)
      const info = await lstat(absolutePath)
      if (info.isDirectory()) {
        await walk(absolutePath, archivePath)
        continue
      }
      if (info.isSymbolicLink()) {
        skipped.push({ path: archivePath, reason: 'symlink' })
        continue
      }
      if (!info.isFile()) {
        skipped.push({ path: archivePath, reason: 'special' })
        continue
      }
      const digest = await hashFile(absolutePath)
      files.push({
        path: archivePath,
        size: digest.size,
        sha256: digest.sha256,
        mode: info.mode & 0o777,
        mtimeMs: info.mtimeMs,
      })
    }
  }

  await walk(dataDir, '')
  return { files, skipped }
}

async function addFileEntry(archive: ReturnType<typeof tarPack>, absolutePath: string, file: DataBackupFile): Promise<void> {
  const entry = archive.entry({
    name: file.path,
    type: 'file',
    size: file.size,
    mode: file.mode,
    mtime: new Date(file.mtimeMs),
  })
  await pipeline(createReadStream(absolutePath), entry)
}

export async function createDataBackup(options: {
  dataDir: string
  archivePath: string
  applicationVersion?: string | null
  createdAt?: number
}): Promise<DataBackupSummary> {
  const dataDir = resolvePathInput(options.dataDir)
  const archivePath = resolvePathInput(options.archivePath)
  const info = await stat(dataDir).catch(() => null)
  if (info === null || !info.isDirectory()) {
    throw new DataBackupError('invalid_manifest', `数据目录不存在或不是目录：${dataDir}`)
  }
  const existingArchive = await stat(archivePath).catch(() => null)
  if (existingArchive !== null) {
    throw new DataBackupError('invalid_manifest', `备份文件已存在：${archivePath}`)
  }
  await mkdir(dirname(archivePath), { recursive: true })

  const { files, skipped } = await collectBackupFiles(dataDir)
  const manifest: DataBackupManifest = {
    format: DATA_BACKUP_FORMAT,
    formatVersion: DATA_BACKUP_FORMAT_VERSION,
    createdAt: options.createdAt ?? Date.now(),
    applicationVersion: options.applicationVersion ?? null,
    excluded: ['lock', 'tmp/'],
    skipped,
    files,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
  }
  const temporary = `${archivePath}.part-${process.pid}-${randomSuffix()}`
  const archive = tarPack()
  const output = pipeline(archive, createGzip({ level: 6 }), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }))
  try {
    archive.entry(
      {
        name: DATA_BACKUP_MANIFEST,
        type: 'file',
        size: Buffer.byteLength(JSON.stringify(manifest)),
        mode: 0o600,
        mtime: new Date(manifest.createdAt),
      },
      Buffer.from(JSON.stringify(manifest)),
    )
    for (const file of files) {
      await addFileEntry(archive, join(dataDir, ...file.path.split('/')), file)
    }
    archive.finalize()
    await output
    await rename(temporary, archivePath)
  } catch (error) {
    archive.destroy()
    await output.catch(() => undefined)
    await rm(temporary, { force: true }).catch(() => undefined)
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new DataBackupError('invalid_manifest', `备份文件已存在：${archivePath}`)
    }
    throw error
  }
  const archiveInfo = await stat(archivePath)
  const digest = await hashFile(archivePath)
  return {
    archivePath,
    archiveBytes: archiveInfo.size,
    archiveSha256: digest.sha256,
    fileCount: files.length,
    totalBytes: manifest.totalBytes,
    skipped,
  }
}

function parseDataBackupManifest(raw: unknown): DataBackupManifest {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DataBackupError('invalid_manifest', '备份清单必须是对象')
  }
  const record = raw as Record<string, unknown>
  if (record['format'] !== DATA_BACKUP_FORMAT || record['formatVersion'] !== DATA_BACKUP_FORMAT_VERSION) {
    throw new DataBackupError('invalid_manifest', '不是受支持的 AgentDeck 数据备份包')
  }
  if (!Array.isArray(record['files'])) {
    throw new DataBackupError('invalid_manifest', '备份清单缺少 files')
  }
  const files: DataBackupFile[] = []
  const seen = new Set<string>()
  for (const item of record['files']) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new DataBackupError('invalid_manifest', '备份清单中的文件项不是对象')
    }
    const file = item as Record<string, unknown>
    if (typeof file['path'] !== 'string') {
      throw new DataBackupError('invalid_manifest', '备份清单中的文件缺少 path')
    }
    const path = safeArchivePath(file['path'])
    if (seen.has(path)) throw new DataBackupError('duplicate_entry', `备份清单包含重复文件：${path}`)
    seen.add(path)
    if (
      !Number.isSafeInteger(file['size']) ||
      (file['size'] as number) < 0 ||
      typeof file['sha256'] !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file['sha256'])
    ) {
      throw new DataBackupError('invalid_manifest', `备份清单中的文件元数据不合法：${path}`)
    }
    files.push({
      path,
      size: file['size'] as number,
      sha256: file['sha256'],
      mode: typeof file['mode'] === 'number' ? file['mode'] & 0o777 : 0o600,
      mtimeMs: typeof file['mtimeMs'] === 'number' ? file['mtimeMs'] : 0,
    })
  }
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
  if (!Number.isSafeInteger(record['totalBytes']) || record['totalBytes'] !== totalBytes) {
    throw new DataBackupError('invalid_manifest', '备份清单的总大小与文件列表不一致')
  }
  return {
    format: DATA_BACKUP_FORMAT,
    formatVersion: DATA_BACKUP_FORMAT_VERSION,
    createdAt: typeof record['createdAt'] === 'number' ? record['createdAt'] : 0,
    applicationVersion: typeof record['applicationVersion'] === 'string' ? record['applicationVersion'] : null,
    excluded: Array.isArray(record['excluded']) ? record['excluded'].filter((item): item is string => typeof item === 'string') : [],
    skipped: Array.isArray(record['skipped'])
      ? record['skipped'].flatMap((item) => {
          if (item === null || typeof item !== 'object') return []
          const entry = item as Record<string, unknown>
          if (typeof entry['path'] !== 'string') return []
          if (entry['reason'] !== 'symlink' && entry['reason'] !== 'special') return []
          return [{ path: entry['path'], reason: entry['reason'] }]
        })
      : [],
    files,
    totalBytes,
  }
}

async function extractAndVerifyBackup(
  archivePath: string,
  destinationRoot: string,
  limits: DataBackupArchiveLimits,
): Promise<{ manifest: DataBackupManifest; seenFiles: Set<string> }> {
  await mkdir(destinationRoot, { recursive: true })
  const seenFiles = new Set<string>()
  let manifestBytes: Buffer | null = null
  let entryCount = 0
  let totalBytes = 0
  const extractor = tarExtract()
  let processing = Promise.resolve()

  extractor.on('entry', (header, stream, next) => {
    processing = processing
      .then(async () => {
        entryCount += 1
        if (entryCount > limits.maxEntries) {
          throw new DataBackupError('too_many_entries', `备份包文件数超过 ${limits.maxEntries}`)
        }
        if (header.type !== 'file' && header.type !== 'directory') {
          throw new DataBackupError('unsupported_entry', `备份包不能包含 ${String(header.type)}：${header.name}`)
        }
        const archivePath = safeArchivePath(header.name)
        const target = join(destinationRoot, ...archivePath.split('/'))
        if (!isInside(destinationRoot, target)) {
          throw new DataBackupError('unsafe_path', `备份包路径越出目标目录：${header.name}`)
        }
        if (header.type === 'directory') {
          await mkdir(target, { recursive: true })
          return
        }
        if (archivePath === DATA_BACKUP_MANIFEST) {
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of stream) {
            const bytes = chunk as Buffer
            size += bytes.length
            if (size > MAX_MANIFEST_BYTES) {
              throw new DataBackupError('too_large', `备份清单超过 ${MAX_MANIFEST_BYTES} 字节`)
            }
            chunks.push(bytes)
          }
          manifestBytes = Buffer.concat(chunks)
          return
        }
        if (seenFiles.has(archivePath)) {
          throw new DataBackupError('duplicate_entry', `备份包包含重复文件：${archivePath}`)
        }
        seenFiles.add(archivePath)
        await mkdir(dirname(target), { recursive: true })
        const mode = ((header.mode ?? 0o600) & 0o111) === 0 ? 0o600 : 0o700
        const handle = await open(target, 'wx', mode)
        try {
          for await (const chunk of stream) {
            const bytes = chunk as Buffer
            totalBytes += bytes.length
            if (totalBytes > limits.maxExtractedBytes) {
              throw new DataBackupError('too_large', `解包后的文件总大小超过 ${limits.maxExtractedBytes} 字节`)
            }
            await handle.write(bytes)
          }
        } finally {
          await handle.close()
        }
      })
      .then(
        () => next(),
        (error: unknown) => {
          stream.resume()
          next(error)
        },
      )
  })

  await pipeline(createReadStream(archivePath), createGunzip(), extractor)
  await processing
  if (manifestBytes === null) {
    throw new DataBackupError('invalid_manifest', '备份包缺少清单文件')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse((manifestBytes as Buffer).toString('utf8')) as unknown
  } catch (error) {
    throw new DataBackupError('invalid_manifest', `备份清单不是合法 JSON：${String(error)}`)
  }
  const manifest = parseDataBackupManifest(parsed)
  const expected = new Set(manifest.files.map((file) => file.path))
  if (expected.size !== seenFiles.size || [...seenFiles].some((path) => !expected.has(path))) {
    throw new DataBackupError('invalid_manifest', '备份包内容与清单文件列表不一致')
  }
  for (const file of manifest.files) {
    const target = join(destinationRoot, ...file.path.split('/'))
    const info = await stat(target).catch(() => null)
    if (info === null || !info.isFile()) {
      throw new DataBackupError('invalid_manifest', `备份包缺少清单中的文件：${file.path}`)
    }
    if (info.size !== file.size) {
      throw new DataBackupError('size_mismatch', `备份文件大小不符：${file.path}`)
    }
    const digest = await hashFile(target)
    if (digest.sha256 !== file.sha256) {
      throw new DataBackupError('checksum_mismatch', `备份文件 SHA-256 不符：${file.path}`)
    }
  }
  return { manifest, seenFiles }
}

export async function verifyDataBackup(
  archivePath: string,
  destinationRoot: string,
  limits: Partial<DataBackupArchiveLimits> = {},
): Promise<DataBackupManifest> {
  const resolvedLimits = {
    maxEntries: limits.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxExtractedBytes: limits.maxExtractedBytes ?? DEFAULT_MAX_EXTRACTED_BYTES,
  }
  return (await extractAndVerifyBackup(archivePath, destinationRoot, resolvedLimits)).manifest
}

export async function restoreDataBackup(options: {
  archivePath: string
  dataDir: string
  limits?: Partial<DataBackupArchiveLimits>
}): Promise<DataRestoreSummary> {
  const dataDir = resolvePathInput(options.dataDir)
  const stagingRoot = join(dirname(dataDir), `.${basename(dataDir)}.restore-${process.pid}-${randomSuffix()}`)
  const limits = {
    maxEntries: options.limits?.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxExtractedBytes: options.limits?.maxExtractedBytes ?? DEFAULT_MAX_EXTRACTED_BYTES,
  }
  let previousDataDir: string | null = null
  try {
    const { manifest } = await extractAndVerifyBackup(resolvePathInput(options.archivePath), stagingRoot, limits)
    let release: (() => Promise<void>) | null = null
    try {
      release = await acquireLock(dataDir)
    } catch (error) {
      throw new DataBackupError('data_dir_in_use', error instanceof Error ? error.message : String(error))
    }
    await release()

    const existing = await stat(dataDir).catch(() => null)
    if (existing !== null) {
      previousDataDir = `${dataDir}.pre-restore-${Date.now()}-${randomSuffix()}`
      await rename(dataDir, previousDataDir)
    }
    try {
      await rename(stagingRoot, dataDir)
    } catch (error) {
      if (previousDataDir !== null) await rename(previousDataDir, dataDir).catch(() => undefined)
      previousDataDir = null
      throw error
    }
    return {
      dataDir,
      restoredFiles: manifest.files.length,
      restoredBytes: manifest.totalBytes,
      applicationVersion: manifest.applicationVersion,
      createdAt: manifest.createdAt,
      previousDataDir,
    }
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
