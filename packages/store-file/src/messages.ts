import { join } from 'node:path'
import { open } from 'node:fs/promises'
import type { RunId, RunMessage } from '@agentdeck/protocol'
import { AppendHandle, readBytesOrNull } from './fs-utils.ts'

const DEFAULT_SYNC_DELAY_MS = 250
const DEFAULT_SYNC_BATCH_SIZE = 32

interface MessageOffset {
  start: number
  end: number
}

export interface MessageLogOptions {
  fsync?: boolean
  syncDelayMs?: number
  syncBatchSize?: number
  syncFile?: () => Promise<void>
}

/**
 * 一个 run 的消息流。
 *
 * 为什么与实体日志分开存放：消息是**高写入量**数据（一次 run 可能产生
 * 上千条），而实体记录是低频的状态变更。混在一起会让实体日志的压缩
 * 变得又大又频繁。
 *
 * 消息**只追加、不修改**，所以不需要 JsonlLog 那套实体索引；内存里只保留
 * `lastSeq` 与 seq → 文件字节偏移，既回答"已产生到第几号"，也让增量读取不必
 * 每次从头扫完整个消息文件。落盘同步按批次合并，仍由调用方保证追加顺序。
 */
export class MessageLog {
  readonly #path: string
  readonly #handle: AppendHandle
  readonly #fsync: boolean
  readonly #syncDelayMs: number
  readonly #syncBatchSize: number
  readonly #syncFile: (() => Promise<void>) | null
  readonly #offsets = new Map<number, MessageOffset>()
  #writeOffset = 0
  #lastSeq = -1
  #pendingSync = 0
  #syncTimer: ReturnType<typeof setTimeout> | null = null
  #syncTail: Promise<void> = Promise.resolve()
  #appendTail: Promise<void> = Promise.resolve()

  constructor(path: string, options: MessageLogOptions = {}) {
    this.#path = path
    this.#fsync = options.fsync ?? true
    this.#syncDelayMs = options.syncDelayMs ?? DEFAULT_SYNC_DELAY_MS
    this.#syncBatchSize = options.syncBatchSize ?? DEFAULT_SYNC_BATCH_SIZE
    this.#syncFile = options.syncFile ?? null
    this.#handle = new AppendHandle(path, { fsync: false })
  }

  get lastSeq(): number {
    return this.#lastSeq
  }

  /** 打开时扫一遍已有消息，恢复 lastSeq。 */
  async open(): Promise<void> {
    const bytes = await readBytesOrNull(this.#path)
    if (!bytes || bytes.length === 0) return
    this.#indexBytes(bytes, 0)
    this.#writeOffset = bytes.length
  }

  #indexBytes(bytes: Uint8Array, baseOffset: number): void {
    let lineStart = 0
    for (let index = 0; index <= bytes.length; index += 1) {
      if (index < bytes.length && bytes[index] !== 0x0a) continue
      if (index === bytes.length && lineStart === bytes.length) break
      const line = bytes.subarray(lineStart, index)
      try {
        const msg = JSON.parse(new TextDecoder().decode(line)) as RunMessage
        if (Number.isSafeInteger(msg.seq)) {
          this.#offsets.set(msg.seq, {
            start: baseOffset + lineStart,
            end: baseOffset + (index < bytes.length ? index + 1 : index),
          })
          if (msg.seq > this.#lastSeq) this.#lastSeq = msg.seq
        }
      } catch {
        // 尾部半行或坏行不参与偏移索引，读取时仍按原规则忽略。
      }
      lineStart = index + 1
    }
  }

  async append(message: RunMessage): Promise<void> {
    const task = this.#appendTail.then(async () => {
      const bytesWritten = await this.#handle.appendLine(JSON.stringify(message))
      const start = this.#writeOffset
      this.#writeOffset += bytesWritten
      if (Number.isSafeInteger(message.seq)) {
        this.#offsets.set(message.seq, { start, end: this.#writeOffset })
        if (message.seq > this.#lastSeq) this.#lastSeq = message.seq
      }
      if (!this.#fsync) return
      this.#pendingSync += 1
      if (this.#pendingSync >= this.#syncBatchSize) {
        await this.flush()
      } else {
        this.#scheduleSync()
      }
    })
    this.#appendTail = task.catch(() => undefined)
    await task
  }

  /** 读取 `seq > since` 的消息，按 seq 升序。 */
  async read(since = -1): Promise<RunMessage[]> {
    const bytes = await readBytesFromOrNull(this.#path, this.#offsetAfter(since))
    if (!bytes || bytes.length === 0) return []
    const text = new TextDecoder().decode(bytes)
    const out: RunMessage[] = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      try {
        const msg = JSON.parse(line) as RunMessage
        if (msg.seq > since) out.push(msg)
      } catch {
        continue
      }
    }
    return out.sort((a, b) => a.seq - b.seq)
  }

  #offsetAfter(since: number): number {
    if (since < 0) return 0
    const exact = this.#offsets.get(since)
    if (exact) return exact.end
    let start = 0
    let bestSeq = Number.NEGATIVE_INFINITY
    for (const [seq, offset] of this.#offsets) {
      if (seq <= since && seq > bestSeq) {
        bestSeq = seq
        start = offset.end
      }
    }
    return start
  }

  #scheduleSync(): void {
    if (this.#syncTimer !== null || this.#pendingSync === 0) return
    this.#syncTimer = setTimeout(() => {
      this.#syncTimer = null
      void this.flush().catch(() => undefined)
    }, this.#syncDelayMs)
    this.#syncTimer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.#syncTimer !== null) {
      clearTimeout(this.#syncTimer)
      this.#syncTimer = null
    }
    if (!this.#fsync || this.#pendingSync === 0) {
      await this.#syncTail
      return
    }
    const pending = this.#pendingSync
    this.#pendingSync = 0
    const run = this.#syncTail.then(() => this.#syncFile?.() ?? this.#handle.sync())
    this.#syncTail = run.catch(() => undefined)
    try {
      await run
    } catch (error) {
      this.#pendingSync += pending
      throw error
    }
  }

  async close(): Promise<void> {
    await this.#appendTail
    try {
      await this.flush()
    } finally {
      await this.#handle.close()
    }
  }
}

async function readBytesFromOrNull(path: string, offset: number): Promise<Uint8Array | null> {
  let handle
  try {
    handle = await open(path, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    const stats = await handle.stat()
    if (offset >= stats.size) return new Uint8Array()
    const buffer = Buffer.alloc(stats.size - offset)
    let filled = 0
    while (filled < buffer.length) {
      const result = await handle.read(buffer, filled, buffer.length - filled, offset + filled)
      if (result.bytesRead === 0) break
      filled += result.bytesRead
    }
    return buffer.subarray(0, filled)
  } finally {
    await handle.close()
  }
}

export function messageLogPath(runsDir: string, runId: RunId): string {
  return join(runsDir, runId, 'messages.jsonl')
}
