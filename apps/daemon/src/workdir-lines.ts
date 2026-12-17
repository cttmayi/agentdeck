import type { BigIntStats } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'
import {
  defaultFileOpenPolicy,
  FILE_LINE_MAX_TEXT_BYTES,
  FILE_LINE_PAGE_DEFAULT,
  FILE_LINE_PAGE_MAX,
  type FileLinesPage,
  type FileTextLine,
  type FileOpenPlan,
  type FileOpenPolicy,
} from '@agentdeck/protocol'
import {
  inspectWorkFile,
} from './workdir-files.ts'

const SCAN_CHUNK_BYTES = 1024 * 1024
const MAX_INDEXED_LINES = 5_000_000
const MAX_CACHED_INDEXES = 4

interface LineIndexEntry {
  version: string
  size: number
  lineStarts: number[]
  endsWithLineFeed: boolean
}

const indexCache = new Map<string, LineIndexEntry>()
const indexing = new Map<string, Promise<LineIndexEntry>>()

export class WorkFileLinesError extends Error {
  readonly status: number
  readonly code: string
  readonly plan: FileOpenPlan | null

  constructor(status: number, code: string, message: string, plan: FileOpenPlan | null = null) {
    super(message)
    this.name = 'WorkFileLinesError'
    this.status = status
    this.code = code
    this.plan = plan
  }
}

function statVersion(info: BigIntStats): string {
  return `v1:${info.size.toString()}:${info.mtimeNs.toString()}:${info.ctimeNs.toString()}:${info.ino.toString()}`
}

async function versionOf(path: string): Promise<string> {
  return statVersion(await stat(path, { bigint: true }))
}

function cacheGet(path: string, version: string): LineIndexEntry | null {
  const hit = indexCache.get(path)
  if (!hit || hit.version !== version) {
    if (hit) indexCache.delete(path)
    return null
  }
  indexCache.delete(path)
  indexCache.set(path, hit)
  return hit
}

function cacheSet(path: string, entry: LineIndexEntry): void {
  indexCache.delete(path)
  indexCache.set(path, entry)
  while (indexCache.size > MAX_CACHED_INDEXES) {
    const oldest = indexCache.keys().next().value as string | undefined
    if (oldest === undefined) break
    indexCache.delete(oldest)
  }
}

function changedError(plan: FileOpenPlan | null = null): WorkFileLinesError {
  return new WorkFileLinesError(
    409,
    'file_version_changed',
    '文件在读取期间发生了变化，请重新加载。',
    plan,
  )
}

async function buildLineIndex(path: string, expectedVersion: string): Promise<LineIndexEntry> {
  const handle = await open(path, 'r')
  try {
    const before = await handle.stat({ bigint: true })
    if (statVersion(before) !== expectedVersion) throw changedError()
    const size = Number(before.size)
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new WorkFileLinesError(413, 'file_too_large', '文件太大，无法建立行索引。')
    }
    if (size > 0 && size > Number.MAX_SAFE_INTEGER) {
      throw new WorkFileLinesError(413, 'file_too_large', '文件太大，无法建立行索引。')
    }

    const lineStarts = size === 0 ? [] : [0]
    const chunk = Buffer.allocUnsafe(SCAN_CHUNK_BYTES)
    let offset = 0
    let endsWithLineFeed = false
    while (offset < size) {
      const wanted = Math.min(SCAN_CHUNK_BYTES, size - offset)
      const { bytesRead } = await handle.read(chunk, 0, wanted, offset)
      if (bytesRead <= 0) break
      const view = chunk.subarray(0, bytesRead)
      if (view.includes(0)) {
        throw new WorkFileLinesError(
          415,
          'not_text',
          '文件内容包含 NUL 字节，不能按文本打开。',
        )
      }
      let cursor = 0
      while (cursor < bytesRead) {
        const at = view.indexOf(10, cursor)
        if (at < 0) break
        if (offset + at + 1 < size) {
          if (lineStarts.length >= MAX_INDEXED_LINES) {
            throw new WorkFileLinesError(
              413,
              'too_many_lines',
              `文件超过 ${MAX_INDEXED_LINES.toLocaleString('en-US')} 行，无法按行加载。`,
            )
          }
          lineStarts.push(offset + at + 1)
        }
        cursor = at + 1
      }
      if (offset + bytesRead === size) endsWithLineFeed = view[bytesRead - 1] === 10
      offset += bytesRead
    }

    const after = await handle.stat({ bigint: true })
    if (statVersion(after) !== expectedVersion) throw changedError()
    return { version: expectedVersion, size, lineStarts, endsWithLineFeed }
  } finally {
    await handle.close()
  }
}

async function indexFor(path: string, version: string): Promise<LineIndexEntry> {
  const cached = cacheGet(path, version)
  if (cached !== null) return cached
  const key = `${path}\0${version}`
  const pending = indexing.get(key)
  if (pending !== undefined) return await pending
  const job = buildLineIndex(path, version)
    .then((entry) => {
      cacheSet(path, entry)
      return entry
    })
    .finally(() => indexing.delete(key))
  indexing.set(key, job)
  return await job
}

async function readFully(
  handle: FileHandle,
  buffer: Buffer,
  position: number,
): Promise<number> {
  let filled = 0
  while (filled < buffer.length) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, position + filled)
    if (bytesRead <= 0) break
    filled += bytesRead
  }
  return filled
}

function utf8PrefixEnd(bytes: Uint8Array, wanted: number): number {
  if (wanted >= bytes.length) return bytes.length
  const next = bytes[wanted]!
  if ((next & 0xc0) !== 0x80) return wanted
  let lead = wanted - 1
  while (lead >= 0 && (bytes[lead]! & 0xc0) === 0x80) lead -= 1
  if (lead < 0) return wanted
  const first = bytes[lead]!
  const width = first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : first < 0xf8 ? 4 : 1
  return lead + width > wanted ? lead : wanted
}

async function readLine(
  handle: FileHandle,
  number: number,
  start: number,
  end: number,
): Promise<FileTextLine> {
  let contentEnd = Math.max(start, end)
  if (contentEnd - start > FILE_LINE_MAX_TEXT_BYTES) {
    const tail = Buffer.allocUnsafe(1)
    await readFully(handle, tail, contentEnd - 1)
    if (tail[0] === 13) contentEnd -= 1
  }
  const rawLength = Math.max(0, contentEnd - start)
  const truncated = rawLength > FILE_LINE_MAX_TEXT_BYTES
  const wanted = Math.min(rawLength, FILE_LINE_MAX_TEXT_BYTES + 4)
  const buffer = Buffer.allocUnsafe(wanted)
  const filled = await readFully(handle, buffer, start)
  let available = filled
  let byteLength = rawLength
  if (!truncated && available > 0 && buffer[available - 1] === 13) {
    available -= 1
    byteLength -= 1
  }
  const cut = truncated ? utf8PrefixEnd(buffer.subarray(0, available), Math.min(available, FILE_LINE_MAX_TEXT_BYTES)) : available
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer.subarray(0, cut))
  return { number, text, truncated, byteLength }
}

export function parseFileLineRange(
  rawStart: string | null | undefined,
  rawCount: string | null | undefined,
): { start: number; count: number } {
  const parse = (raw: string | null | undefined, fallback: number, label: string): number => {
    if (raw === null || raw === undefined || raw === '') return fallback
    if (!/^\d+$/.test(raw)) {
      throw new WorkFileLinesError(400, 'bad_line_range', `${label} 必须是正整数。`)
    }
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new WorkFileLinesError(400, 'bad_line_range', `${label} 必须是正整数。`)
    }
    return value
  }
  const start = parse(rawStart, 1, 'start')
  const count = parse(rawCount, FILE_LINE_PAGE_DEFAULT, 'count')
  if (count > FILE_LINE_PAGE_MAX) {
    throw new WorkFileLinesError(
      400,
      'bad_line_range',
      `一次最多读取 ${FILE_LINE_PAGE_MAX} 行。`,
    )
  }
  return { start, count }
}

export async function readWorkFileLines(
  workDir: string,
  relPath: string,
  startRaw: string | null | undefined,
  countRaw: string | null | undefined,
  policy: FileOpenPolicy = defaultFileOpenPolicy(),
): Promise<FileLinesPage> {
  const range = parseFileLineRange(startRaw, countRaw)
  const inspected = await inspectWorkFile(workDir, relPath, policy)
  if (inspected.plan.action !== 'viewer') {
    throw new WorkFileLinesError(
      inspected.plan.reason === 'too-large' ? 413 : 409,
      inspected.plan.reason === 'too-large' ? 'file_too_large' : 'file_open_blocked',
      '这个文件当前不能进入 FileViewer。',
      inspected.plan,
    )
  }
  if (inspected.plan.viewerMode !== 'readonly-lines') {
    throw new WorkFileLinesError(
      409,
      'not_line_mode',
      '这个文件应使用完整 FileViewer 打开，不使用按行模式。',
      inspected.plan,
    )
  }

  const expectedVersion = await versionOf(inspected.path)
  const entry = await indexFor(inspected.path, expectedVersion)
  const totalLines = entry.lineStarts.length
  if (range.start > totalLines) {
    return {
      version: entry.version,
      totalLines,
      startLine: range.start,
      endLine: range.start - 1,
      lines: [],
    }
  }

  const lastLine = Math.min(totalLines, range.start + range.count - 1)
  const handle = await open(inspected.path, 'r')
  try {
    const beforeRead = statVersion(await handle.stat({ bigint: true }))
    if (beforeRead !== entry.version) throw changedError(inspected.plan)
    const lines: FileTextLine[] = []
    for (let lineNumber = range.start; lineNumber <= lastLine; lineNumber++) {
      const lineStart = entry.lineStarts[lineNumber - 1]!
      const nextStart = entry.lineStarts[lineNumber]
      let contentEnd = nextStart ?? entry.size
      if (nextStart !== undefined) contentEnd -= 1
      else if (entry.endsWithLineFeed) contentEnd -= 1
      lines.push(await readLine(handle, lineNumber, lineStart, contentEnd))
    }
    const afterRead = statVersion(await handle.stat({ bigint: true }))
    if (afterRead !== entry.version) {
      indexCache.delete(inspected.path)
      throw changedError(inspected.plan)
    }
    return {
      version: entry.version,
      totalLines,
      startLine: range.start,
      endLine: lastLine,
      lines,
    }
  } finally {
    await handle.close()
  }
}
