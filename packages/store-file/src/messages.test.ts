import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { RunMessage } from '@agentdeck/protocol'
import { MessageLog } from './messages.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

function message(seq: number, content: string): RunMessage {
  return { seq, type: 'text', content } as RunMessage
}

describe('MessageLog 批量同步', () => {
  test('达到批量阈值才同步，close 会等待追加并刷新剩余数据', async () => {
    const dir = await makeTempDir('message-log-sync')
    const path = join(dir, 'messages.jsonl')
    try {
      let syncs = 0
      const log = new MessageLog(path, {
        fsync: true,
        syncDelayMs: 60_000,
        syncBatchSize: 2,
        syncFile: async () => {
          syncs += 1
        },
      })
      await log.append(message(0, 'first'))
      assert.equal(syncs, 0, '单条先等批量窗口，避免每条消息一次 fsync')
      await log.append(message(1, 'second'))
      assert.equal(syncs, 1, '达到批量阈值立即同步')
      await log.append(message(2, 'third'))
      await log.close()
      assert.equal(syncs, 2, 'close 必须刷新尚未同步的尾部')

      const reopened = new MessageLog(path, { fsync: false })
      await reopened.open()
      assert.equal(reopened.lastSeq, 2)
      assert.deepEqual(
        (await reopened.read()).map((item) => item.content),
        ['first', 'second', 'third'],
      )
      await reopened.close()
    } finally {
      await cleanup(dir)
    }
  })

  test('同步失败保留待同步计数，后续 flush 可以重试', async () => {
    const dir = await makeTempDir('message-log-sync-fail')
    const path = join(dir, 'messages.jsonl')
    try {
      let shouldFail = true
      let syncs = 0
      const log = new MessageLog(path, {
        fsync: true,
        syncDelayMs: 60_000,
        syncBatchSize: 32,
        syncFile: async () => {
          syncs += 1
          if (shouldFail) throw new Error('sync failed')
        },
      })
      await log.append(message(0, 'retry'))
      await assert.rejects(() => log.flush(), /sync failed/)
      assert.equal(syncs, 1)

      shouldFail = false
      await log.flush()
      assert.equal(syncs, 2)
      await log.close()
      assert.equal(syncs, 2, '恢复后成功同步，close 不应重复刷新')
    } finally {
      await cleanup(dir)
    }
  })
})

describe('MessageLog 并发与增量读取', () => {
  test('并发追加按调用顺序串行落盘，seq 与内容一致', async () => {
    const dir = await makeTempDir('message-log-concurrent')
    const path = join(dir, 'messages.jsonl')
    try {
      const log = new MessageLog(path, { fsync: false })
      await Promise.all(
        Array.from({ length: 40 }, (_, seq) => log.append(message(seq, `m${seq}`))),
      )
      assert.equal(log.lastSeq, 39)
      const all = await log.read()
      assert.deepEqual(
        all.map((item) => item.seq),
        Array.from({ length: 40 }, (_, seq) => seq),
      )
      assert.deepEqual(
        (await log.read(36)).map((item) => item.content),
        ['m37', 'm38', 'm39'],
      )
      await log.close()
    } finally {
      await cleanup(dir)
    }
  })

  test('重开按 UTF-8 字节位置建索引，续写后从 seq 游标只返回后续消息', async () => {
    const dir = await makeTempDir('message-log-utf8')
    const path = join(dir, 'messages.jsonl')
    try {
      const first = new MessageLog(path, { fsync: false })
      await first.append(message(0, '你好🙂'))
      await first.append(message(1, '第二段中文'))
      await first.close()

      const reopened = new MessageLog(path, { fsync: false })
      await reopened.open()
      assert.equal(reopened.lastSeq, 1)
      await reopened.append(message(2, '续写✨'))
      assert.deepEqual(
        (await reopened.read(1)).map((item) => item.content),
        ['续写✨'],
      )
      assert.equal(reopened.lastSeq, 2)
      await reopened.close()
    } finally {
      await cleanup(dir)
    }
  })
})
