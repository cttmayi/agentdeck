import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'

/**
 * 页面同步逻辑（FR-REG-06/07/11/12/18、FR-RUNTIME-13、FR-AUTH-08/10）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这里测的是**纯逻辑**那一半
 * ══════════════════════════════════════════════════════════════════
 *
 * `sync.ts` 整块跑在浏览器里，但它最要紧的几条规则与 DOM 无关：设定怎么夹、
 * 队列怎么涨、上报包里**有没有正文**。这些都能在 Node 里用一个 localStorage
 * 桩测掉——而它们恰好也是最容易悄悄写坏的部分。
 *
 * 尤其是"上报包里没有正文"：它很容易在后续维护中被"顺手带上 prompt 方便
 * 排查"破坏，而那种改动的后果是**使用者的代码与密钥外泄**。
 */

const store = new Map<string, string>()
before(() => {
  ;(globalThis as Record<string, unknown>)['localStorage'] = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
})

const sync = await import('./sync.ts')

describe('★ 同步设定：坏值要夹住，不能照单全收', () => {
  test('缺省值', () => {
    const s = sync.readSyncSettings(null)
    assert.equal(s.pollIntervalMs, sync.DEFAULT_POLL_INTERVAL_MS)
    assert.equal(s.reportingEnabled, true, '上报默认开，但页面上必须明示上报什么')
  })

  test('★ 过小的间隔被夹到下限 —— 否则页面会把远端打爆', () => {
    assert.equal(sync.readSyncSettings({ pollIntervalMs: 1 }).pollIntervalMs, sync.MIN_POLL_INTERVAL_MS)
  })

  test('过大的间隔被夹到上限', () => {
    assert.equal(
      sync.readSyncSettings({ pollIntervalMs: 999_999_999 }).pollIntervalMs,
      sync.MAX_POLL_INTERVAL_MS,
    )
  })

  test('★ 非法值与 null 回落到默认，而不是被 Number(null)=0 夹成 10 秒', () => {
    // Number(null) === 0，于是"没设过"会被夹到下限——轮询频率悄悄变成
    // 默认值的 6 倍。这是个很小的 JS 陷阱，后果是远端被莫名多打 6 倍请求。
    assert.equal(
      sync.readSyncSettings({ pollIntervalMs: null }).pollIntervalMs,
      sync.DEFAULT_POLL_INTERVAL_MS,
    )
    assert.equal(
      sync.readSyncSettings({ pollIntervalMs: 'abc' }).pollIntervalMs,
      sync.DEFAULT_POLL_INTERVAL_MS,
    )
    assert.equal(
      sync.readSyncSettings({ pollIntervalMs: '' }).pollIntervalMs,
      sync.DEFAULT_POLL_INTERVAL_MS,
    )
  })

  test('★ 只有显式 false 才关闭上报', () => {
    assert.equal(sync.readSyncSettings({ reportingEnabled: false }).reportingEnabled, false)
    assert.equal(sync.readSyncSettings({ reportingEnabled: 'no' }).reportingEnabled, true)
    assert.equal(sync.readSyncSettings({}).reportingEnabled, true)
  })
})

describe('★ 关掉上报：写进远端之后必须回读（D306）', () => {
  /**
   * 原来「关闭上报」只有 curl 一条路（D56 撤了设置抽屉那一节，界面从此没有入口），
   * 而文档一直写着「可以关」。这一轮把入口接回界面，判据盯住的是**最容易做错的那一步**：
   * 写完之后界面用的到底是"我发出去的值"还是"远端答的值"。
   */
  test('★ 用远端回读出来的值，而不是我们发出去那个', async () => {
    // 远端"收下了但没照做"（合并/拒改/存成字符串都长这样）——这是最容易被假装成功的情形
    const api = {
      saveSettings: async () => ({ ok: true }),
      settings: async () => ({ reportingEnabled: true }),
    }
    assert.equal(await sync.writeReportingEnabled(api, false), true)
  })

  test('★ 远端读得到"关"，就返回"关"（正常路径）', async () => {
    let stored: Record<string, unknown> = {}
    const api = {
      saveSettings: async (patch: Record<string, unknown>) => {
        stored = { ...stored, ...patch }
        return stored
      },
      settings: async () => stored,
    }
    assert.equal(await sync.writeReportingEnabled(api, false), false)
    assert.equal(stored.reportingEnabled, false)
    // 再打开一次，读回来也该是开
    assert.equal(await sync.writeReportingEnabled(api, true), true)
  })

  test('★ 写失败就抛出去（界面显示错、不假装关上了）', async () => {
    const api = {
      saveSettings: async () => {
        throw new Error('远端不可达')
      },
      settings: async () => ({}),
    }
    await assert.rejects(() => sync.writeReportingEnabled(api, false), /远端不可达/)
  })
})

describe('★ 上报队列：失败要暂存，且不能无限涨', () => {
  test('入队与读出', () => {
    sync.clearQueue()
    sync.enqueue([{ kind: 'run', digest: 'a' }])
    sync.enqueue([{ kind: 'run', digest: 'b' }])
    assert.equal(sync.readQueue().length, 2)
    sync.clearQueue()
  })

  test('队列坏掉时读出空数组，而不是抛异常', () => {
    store.set('agentdeck.report-queue', '{ 这不是 json')
    assert.deepEqual(sync.readQueue(), [])
    sync.clearQueue()
  })

  test('★ 超过上限时丢最旧的，而不是让队列无限涨', () => {
    // localStorage 有配额；撑爆的后果是**整个队列丢失**，比丢最旧的那些糟得多
    sync.clearQueue()
    for (let i = 0; i < 600; i += 1) sync.enqueue([{ digest: `d${i}` }])
    const queue = sync.readQueue() as Array<{ digest: string }>
    assert.equal(queue.length, 500)
    assert.equal(queue[queue.length - 1]?.digest, 'd599', '最新的必须在')
    sync.clearQueue()
  })

  test('同一摘要重复入队时只保留最新一条', () => {
    sync.clearQueue()
    sync.enqueue([{ kind: 'run', digest: 'same', conclusion: 'queued' }])
    sync.enqueue([{ kind: 'run', digest: 'same', conclusion: 'completed' }])
    const queue = sync.readQueue() as Array<{ digest: string; conclusion: string }>
    assert.equal(queue.length, 1)
    assert.equal(queue[0]?.conclusion, 'completed')
    sync.clearQueue()
  })
})

describe('★ 增量上报：确认后才推进，失败可重试', () => {
  async function withIngest(
    ingest: (records: unknown[]) => Promise<unknown>,
    work: () => Promise<void>,
  ): Promise<void> {
    const { remote } = await import('./remote.ts')
    const original = remote.ingestRecords
    remote.ingestRecords = ingest
    try {
      await work()
    } finally {
      remote.ingestRecords = original
    }
  }

  function loginForTest(): void {
    store.clear()
    store.set('agentdeck.remote-token', 'sync-test-token')
  }

  test('成功确认的记录下一轮不再重发，新摘要仍会发送', async () => {
    loginForTest()
    const calls: unknown[][] = []
    await withIngest(async (records) => {
      calls.push(records)
      return { accepted: records.length }
    }, async () => {
      const first = { kind: 'run', digest: 'run-1', conclusion: 'completed' }
      const firstStatus = await sync.runSyncCycle({ records: [first] })
      assert.equal(firstStatus.reported, 1)
      assert.equal(firstStatus.queued, 0)

      const duplicateStatus = await sync.runSyncCycle({ records: [first] })
      assert.equal(duplicateStatus.reported, 0)
      assert.equal(calls.length, 1, '已确认摘要不能再次发送')

      const second = { kind: 'run', digest: 'run-2', conclusion: 'completed' }
      const nextStatus = await sync.runSyncCycle({ records: [first, second] })
      assert.equal(nextStatus.reported, 1)
      assert.deepEqual(
        (calls[1] as Array<{ digest: string }>).map((record) => record.digest),
        ['run-2'],
      )
    })
  })

  test('发送失败不推进游标，恢复后只补交一份且队列自动清空', async () => {
    loginForTest()
    let shouldFail = true
    const calls: unknown[][] = []
    await withIngest(async (records) => {
      calls.push(records)
      if (shouldFail) throw new Error('远端暂不可用')
      return { accepted: records.length }
    }, async () => {
      const record = { kind: 'action', digest: 'issue-1', actionType: 'issue.done' }
      const failed = await sync.runSyncCycle({ records: [record] })
      assert.equal(failed.reported, 0)
      assert.equal(failed.queued, 1)
      assert.match(failed.error ?? '', /远端暂不可用/)
      assert.equal(sync.readQueue().length, 1)

      shouldFail = false
      const recovered = await sync.runSyncCycle({ records: [record] })
      assert.equal(recovered.reported, 1)
      assert.equal(recovered.queued, 0)
      assert.equal(sync.readQueue().length, 0)
      assert.equal(calls.length, 2, '失败与恢复各尝试一次')

      const settled = await sync.runSyncCycle({ records: [record] })
      assert.equal(settled.reported, 0)
      assert.equal(calls.length, 2, '恢复确认后不能再次发送')
    })
  })

  test('大批量按批发送，批次确认后逐批推进游标', async () => {
    loginForTest()
    const calls: unknown[][] = []
    await withIngest(async (records) => {
      calls.push(records)
      return { accepted: records.length }
    }, async () => {
      const records = Array.from({ length: 501 }, (_, index) => ({
        kind: 'run',
        digest: `batch-${index}`,
      }))
      const status = await sync.runSyncCycle({ records })
      assert.equal(status.reported, 501)
      assert.deepEqual(calls.map((batch) => batch.length), [500, 1])

      const settled = await sync.runSyncCycle({ records })
      assert.equal(settled.reported, 0)
      assert.equal(calls.length, 2)
    })
  })

  test('实体水位不会被后续 5000 条摘要挤出，旧实体同状态不再重发', async () => {
    loginForTest()
    const calls: unknown[][] = []
    await withIngest(async (records) => {
      calls.push(records)
      return { accepted: records.length }
    }, async () => {
      const runs = Array.from({ length: 5002 }, (_, index) => ({
        runId: `run-${index + 1}`,
        status: 'completed',
        queuedAt: 1700000000000 + index,
      }))
      const records = sync.collectRecords([], runs)
      const first = await sync.runSyncCycle({ records })
      assert.equal(first.reported, 5002)
      assert.equal(calls.length, 11)

      const duplicate = await sync.runSyncCycle({ records: [records[0]!] })
      assert.equal(duplicate.reported, 0)
      assert.equal(calls.length, 11, '第 1 条实体已经被后续 5000 条挤出旧摘要窗口')
    })
  })

  test('同一实体状态变化继续上报，回到旧状态也按最近水位判断', async () => {
    loginForTest()
    const calls: unknown[][] = []
    await withIngest(async (records) => {
      calls.push(records)
      return { accepted: records.length }
    }, async () => {
      const done = sync.collectRecords(
        [{ id: 'issue-1', status: 'done', updatedAt: 1700000000000 }],
        [],
      )
      const reopened = sync.collectRecords(
        [{ id: 'issue-1', status: 'open', updatedAt: 1700000001000 }],
        [],
      )
      const doneAgain = sync.collectRecords(
        [{ id: 'issue-1', status: 'done', updatedAt: 1700000002000 }],
        [],
      )

      assert.equal((await sync.runSyncCycle({ records: done })).reported, 1)
      assert.equal((await sync.runSyncCycle({ records: reopened })).reported, 1)
      assert.equal((await sync.runSyncCycle({ records: doneAgain })).reported, 1)
      assert.equal((await sync.runSyncCycle({ records: doneAgain })).reported, 0)
      assert.equal(calls.length, 3)
    })
  })

  test('水位字段只留在本机，发往远端的仍是原来的摘要形状', async () => {
    loginForTest()
    let outgoing: Array<Record<string, unknown>> = []
    await withIngest(async (records) => {
      outgoing = records as Array<Record<string, unknown>>
      return { accepted: records.length }
    }, async () => {
      const records = sync.collectRecords(
        [{ id: 'issue-1', status: 'done' }],
        [{ runId: 'run-1', status: 'completed' }],
      )
      assert.equal((await sync.runSyncCycle({ records })).reported, 2)
    })
    assert.equal(outgoing.length, 2)
    for (const record of outgoing) {
      assert.equal('_agentdeckEntity' in record, false)
      assert.equal('_agentdeckState' in record, false)
    }
  })
})

describe('旧版摘要窗口升级到实体水位', () => {
  test('旧版已确认的摘要迁成水位，升级后的第一轮不重发', async () => {
    store.clear()
    store.set('agentdeck.remote-token', 'sync-test-token')
    const records = sync.collectRecords(
      [{ id: 'issue-1', status: 'done', updatedAt: 1700000000000 }],
      [],
    )
    const record = records[0]!
    const digest = (text: string): string => {
      let value = 5381
      for (let index = 0; index < text.length; index += 1) {
        value = ((value << 5) + value + text.charCodeAt(index)) >>> 0
      }
      return value.toString(16)
    }
    const scope = `v1:${digest(`http://127.0.0.1:4518\nsync-test-token`)}`
    store.set(
      'agentdeck.report-sent',
      JSON.stringify({ scope, keys: [`digest:${String(record['kind'])}:${String(record['digest'])}`] }),
    )

    let calls = 0
    const { remote } = await import('./remote.ts')
    const original = remote.ingestRecords
    remote.ingestRecords = async (sent) => {
      calls += 1
      return { accepted: sent.length }
    }
    try {
      const status = await sync.runSyncCycle({ records })
      assert.equal(status.reported, 0)
      assert.equal(calls, 0)
    } finally {
      remote.ingestRecords = original
    }
  })
})

describe('★ 上报内容：结构上拿不到正文', () => {
  const issues = [
    { id: 'i-1', status: 'done', updatedAt: 1700000000000, title: '很敏感的任务标题', description: '机密' },
  ]
  const runs = [
    { runId: 'r-1', status: 'completed', queuedAt: 1700000000000, output: '报告原文', prompt: '机密 prompt' },
  ]

  test('★ 记录里不含标题、描述、prompt、报告原文', () => {
    // FR-REG-14 要求给项目方的部分尽量聚合、去内容化。最容易违反它的做法是
    // "反正都取了，顺手带上"——而 prompt 里可能有代码、密钥、业务信息。
    const text = JSON.stringify(sync.collectRecords(issues, runs))
    for (const secret of ['很敏感的任务标题', '机密', '报告原文', '机密 prompt']) {
      assert.ok(!text.includes(secret), `上报包里出现了「${secret}」`)
    }
  })

  test('保留的是摘要、状态与时间', () => {
    const records: Array<Record<string, unknown>> = sync.collectRecords(issues, runs)
    const run = records.find((r) => r['kind'] === 'run')
    assert.ok(run, '应当有一条 run 记录')
    assert.equal(run['conclusion'], 'completed')
    assert.match(String(run['digest']), /^djb2:/)
    assert.ok(records.some((r) => r['kind'] === 'action'))
  })

  test('digest 稳定（同样的输入给同样的值，远端才能据此去重）', () => {
    assert.deepEqual(sync.collectRecords(issues, runs), sync.collectRecords(issues, runs))
  })
})
