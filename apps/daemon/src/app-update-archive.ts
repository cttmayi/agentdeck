import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative as nativeRelative, resolve as nativeResolve } from 'node:path'
import { posix } from 'node:path'
import { createGunzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { extract as tarExtract } from 'tar-stream'

export const APP_UPDATE_MAX_ENTRIES = 20_000
export const APP_UPDATE_MAX_EXTRACTED_BYTES = 512 * 1024 * 1024

export type AppUpdateArchiveErrorCode =
  | 'unsafe_path'
  | 'unsupported_entry'
  | 'too_many_entries'
  | 'too_large'
  | 'duplicate_entry'
  | 'invalid_package'
  | 'checksum_mismatch'
  | 'size_mismatch'

export class AppUpdateArchiveError extends Error {
  readonly code: AppUpdateArchiveErrorCode

  constructor(code: AppUpdateArchiveErrorCode, message: string) {
    super(message)
    this.name = 'AppUpdateArchiveError'
    this.code = code
  }
}

export interface AppPackageManifest {
  name: 'agentdeck'
  version: string
  bin: {
    agentdeck: 'dist/agentdeck.mjs'
    'agentdeck-mcp': 'dist/agentdeck-mcp.mjs'
  }
}

export interface ExtractedAppPackage {
  packageRoot: string
  manifest: AppPackageManifest
}

function packageRelativePath(rawName: string): string {
  if (rawName.includes('\0') || rawName.includes('\\')) {
    throw new AppUpdateArchiveError('unsafe_path', `压缩包路径含非法字符：${JSON.stringify(rawName)}`)
  }
  if (posix.isAbsolute(rawName) || /^[A-Za-z]:/.test(rawName)) {
    throw new AppUpdateArchiveError('unsafe_path', `压缩包不能使用绝对路径：${rawName}`)
  }
  const rawSegments = rawName.split('/')
  if (rawSegments.some((part) => part === '..')) {
    throw new AppUpdateArchiveError('unsafe_path', `压缩包路径越出目标目录：${rawName}`)
  }
  const normalized = posix.normalize(rawName)
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new AppUpdateArchiveError('unsafe_path', `压缩包路径越出目标目录：${rawName}`)
  }
  if (normalized === 'package') return ''
  if (!normalized.startsWith('package/')) {
    throw new AppUpdateArchiveError('invalid_package', `压缩包内路径不属于 package/：${rawName}`)
  }
  const relative = normalized.slice('package/'.length)
  if (relative === '' || relative.split('/').some((part) => part === '..')) {
    throw new AppUpdateArchiveError('unsafe_path', `压缩包路径不合法：${rawName}`)
  }
  return relative
}

function isInside(root: string, candidate: string): boolean {
  const rel = nativeRelative(nativeResolve(root), nativeResolve(candidate))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel))
}

export interface AppUpdateArchiveLimits {
  maxEntries: number
  maxExtractedBytes: number
}

export async function sha256File(path: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    const bytes = chunk as Buffer
    size += bytes.length
    hash.update(bytes)
  }
  return { sha256: hash.digest('hex'), size }
}

export async function extractAppPackage(
  tarGzPath: string,
  destinationRoot: string,
  limits: Partial<AppUpdateArchiveLimits> = {},
): Promise<ExtractedAppPackage> {
  const maxEntries = limits.maxEntries ?? APP_UPDATE_MAX_ENTRIES
  const maxExtractedBytes = limits.maxExtractedBytes ?? APP_UPDATE_MAX_EXTRACTED_BYTES
  await mkdir(destinationRoot, { recursive: true })
  const packageRoot = join(destinationRoot, 'package')
  const seenFiles = new Set<string>()
  let entryCount = 0
  let totalBytes = 0

  const extractor = tarExtract()
  let processing = Promise.resolve()

  extractor.on('entry', (header, stream, next) => {
    processing = processing
      .then(async () => {
        entryCount += 1
        if (entryCount > maxEntries) {
          throw new AppUpdateArchiveError('too_many_entries', `压缩包文件数超过 ${maxEntries}`)
        }
        if (header.type !== 'file' && header.type !== 'directory') {
          throw new AppUpdateArchiveError('unsupported_entry', `压缩包不能包含 ${String(header.type)}：${header.name}`)
        }
        const relative = packageRelativePath(header.name)
        const target = relative === '' ? packageRoot : join(packageRoot, ...relative.split('/'))
        if (!isInside(packageRoot, target)) {
          throw new AppUpdateArchiveError('unsafe_path', `压缩包路径越出目标目录：${header.name}`)
        }
        if (relative === '') {
          if (header.type !== 'directory') {
            throw new AppUpdateArchiveError('invalid_package', 'package 必须是目录')
          }
          await mkdir(packageRoot, { recursive: true })
          return
        }
        if (header.type === 'directory') {
          await mkdir(target, { recursive: true })
          return
        }
        if (seenFiles.has(relative)) {
          throw new AppUpdateArchiveError('duplicate_entry', `压缩包包含重复文件：package/${relative}`)
        }
        seenFiles.add(relative)
        await mkdir(dirname(target), { recursive: true })
        const mode = (header.mode ?? 0o644) & 0o777
        const executableMode = (mode & 0o111) === 0 ? 0o644 : 0o755
        const handle = await open(target, 'wx', executableMode)
        try {
          for await (const chunk of stream) {
            const bytes = chunk as Buffer
            totalBytes += bytes.length
            if (totalBytes > maxExtractedBytes) {
              throw new AppUpdateArchiveError(
                'too_large',
                `解包后的文件总大小超过 ${maxExtractedBytes} 字节`,
              )
            }
            await handle.write(bytes)
          }
        } finally {
          await handle.close()
        }
      })
      .then(
        () => next(),
        (err: unknown) => {
          stream.resume()
          next(err)
        },
      )
  })

  await pipeline(createReadStream(tarGzPath), createGunzip(), extractor)
  await processing
  return verifyAppPackageRoot(packageRoot)
}

export async function verifyAppPackageRoot(packageRoot: string): Promise<ExtractedAppPackage> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as unknown
  } catch (err) {
    throw new AppUpdateArchiveError('invalid_package', `安装包缺少可读的 package.json：${String(err)}`)
  }
  if (raw === null || typeof raw !== 'object') {
    throw new AppUpdateArchiveError('invalid_package', '安装包的 package.json 不是对象')
  }
  const record = raw as Record<string, unknown>
  const bin = record['bin']
  if (record['name'] !== 'agentdeck') {
    throw new AppUpdateArchiveError('invalid_package', `安装包名必须是 agentdeck，实得 ${JSON.stringify(record['name'])}`)
  }
  if (typeof record['version'] !== 'string' || record['version'] === '') {
    throw new AppUpdateArchiveError('invalid_package', '安装包缺少版本号')
  }
  if (
    bin === null ||
    typeof bin !== 'object' ||
    (bin as Record<string, unknown>)['agentdeck'] !== 'dist/agentdeck.mjs' ||
    (bin as Record<string, unknown>)['agentdeck-mcp'] !== 'dist/agentdeck-mcp.mjs'
  ) {
    throw new AppUpdateArchiveError('invalid_package', '安装包的 agentdeck / agentdeck-mcp 入口不正确')
  }

  for (const relative of [
    'dist/agentdeck.mjs',
    'dist/agentdeck-mcp.mjs',
    'dist/agentdeck-update.mjs',
    'dist/index.html',
  ]) {
    const info = await stat(join(packageRoot, ...relative.split('/'))).catch(() => null)
    if (info === null || !info.isFile()) {
      throw new AppUpdateArchiveError('invalid_package', `安装包缺少必要文件：${relative}`)
    }
  }
  for (const relative of ['catalog', 'docs/guide']) {
    const info = await stat(join(packageRoot, ...relative.split('/'))).catch(() => null)
    if (info === null || !info.isDirectory()) {
      throw new AppUpdateArchiveError('invalid_package', `安装包缺少必要目录：${relative}`)
    }
  }

  return {
    packageRoot,
    manifest: {
      name: 'agentdeck',
      version: record['version'],
      bin: {
        agentdeck: 'dist/agentdeck.mjs',
        'agentdeck-mcp': 'dist/agentdeck-mcp.mjs',
      },
    },
  }
}
