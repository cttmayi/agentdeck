import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  DirectoryWatchRuntime,
  directoryMetadataFingerprint,
  directoryWatchStatePath,
  directoryWorkDirFor,
  filterDirectoryDeltaActions,
  readDirectoryWatchState,
  type DirectoryDelta,
  type DirectoryRuntimeScheduler,
  type DirectoryWatchEvent,
  type DirectoryWatcherFactory,
} from './directory-watch.ts'
import { readThreadCheckpoint, writeThreadCheckpoint } from './trigger-runtime.ts'
import {
  correlationKeyFromContext,
  defaultTriggerTitleTemplate,
  directoryCorrelationKey,
  directoryGroupFor,
  directoryGroupProducesSub,
  directoryRelativeDirectoryFor,
  eventSubName,
  eventTemplateContext,
  isScheduleWorkDirMode,
  matchesDirectoryInclude,
  parseScriptEvents,
  renderTriggerTemplate,
  resolveTemplate,
  ROOT_DIRECTORY_CORRELATION_KEY,
  scheduleWorkDirModeOf,
  stableEventId,
  verifyHmacSha256,
} from './trigger-model.ts'
import { parseTriggerSource } from './trigger-source-definitions.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import type { TriggerDirectoryAction, TriggerSource } from './schedules.ts'

type DirectorySource = Extract<TriggerSource, { kind: 'directory' }>

interface WatcherInstance {
  root: string
  onEvent: (event: DirectoryWatchEvent) => void
  onError: (error: unknown) => void
  closed: boolean
}

function createManualScheduler(initialNow = 1_000_000) {
  let now = initialNow
  let nextId = 1
  const timers = new Map<number, { at: number; callback: () => void }>()
  const scheduler: DirectoryRuntimeScheduler = {
    now: () => now,
    setTimeout(callback, delayMs) {
      const id = nextId
      nextId += 1
      timers.set(id, { at: now + Math.max(0, delayMs), callback })
      return () => timers.delete(id)
    },
  }

  function advance(ms: number): void {
    const target = now + ms
    for (;;) {
      let selectedId: number | null = null
      let selected: { at: number; callback: () => void } | null = null
      for (const [id, timer] of timers) {
        if (timer.at > target) continue
        if (selected === null || timer.at < selected.at) {
          selectedId = id
          selected = timer
        }
      }
      if (selectedId === null || selected === null) break
      timers.delete(selectedId)
      now = selected.at
      selected.callback()
    }
    now = target
  }

  return {
    scheduler,
    advance,
    now: () => now,
    pendingTimerCount: () => timers.size,
  }
}

async function waitFor(
  description: string,
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2))
  }
  assert.fail(`等待超时：${description}`)
}

function createWatchHarness(
  root: string,
  dataDir: string,
  options: {
    source?: Partial<DirectorySource>
    onWatcherCreated?: (watcher: WatcherInstance) => void
    onDelta?: (delta: DirectoryDelta) => Promise<void>
  } = {},
) {
  const clock = createManualScheduler()
  const deltas: DirectoryDelta[] = []
  const watchers: WatcherInstance[] = []
  let activeWatcher: WatcherInstance | null = null
  let lockTail: Promise<void> = Promise.resolve()
  const source: DirectorySource = {
    kind: 'directory',
    root,
    include: ['**/*.log'],
    actions: ['added', 'changed', 'removed'],
    groupBy: 'top-subdirectory',
    settleMs: 30_000,
    ...options.source,
  }
  const watcherFactory: DirectoryWatcherFactory = (watchedRoot, onEvent, onError) => {
    const instance: WatcherInstance = {
      root: watchedRoot,
      onEvent,
      onError,
      closed: false,
    }
    watchers.push(instance)
    activeWatcher = instance
    options.onWatcherCreated?.(instance)
    return {
      close() {
        instance.closed = true
        if (activeWatcher === instance) activeWatcher = null
      },
    }
  }
  const runExclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const next = lockTail.then(work, work)
    lockTail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
  const whenIdle = async (): Promise<void> => {
    for (;;) {
      const tail = lockTail
      await new Promise<void>((resolvePromise) => setImmediate(resolvePromise))
      await tail
      await new Promise<void>((resolvePromise) => setImmediate(resolvePromise))
      if (tail === lockTail) return
    }
  }
  const runtime = new DirectoryWatchRuntime({
    dataDir,
    triggerId: 'watch-test',
    source,
    watchEnabled: true,
    runExclusive,
    watcherFactory,
    scheduler: clock.scheduler,
    onDelta: async (delta) => {
      deltas.push(delta)
      await options.onDelta?.(delta)
    },
  })

  return {
    runtime,
    clock,
    deltas,
    watchers,
    whenIdle,
    emit(event: DirectoryWatchEvent): void {
      assert.ok(activeWatcher, '没有活动中的目录监听器')
      activeWatcher.onEvent(event)
    },
    fail(error: unknown): void {
      assert.ok(activeWatcher, '没有活动中的目录监听器')
      activeWatcher.onError(error)
    },
  }
}

test('Webhook HMAC 只接受匹配的 sha256 签名', () => {
  const body = '{"type":"issue.updated","id":"delivery-1"}'
  const signature = `sha256=${createHmac('sha256', 'secret').update(body).digest('hex')}`
  assert.equal(verifyHmacSha256('secret', body, signature), true)
  assert.equal(verifyHmacSha256('secret', `${body}!`, signature), false)
  assert.equal(verifyHmacSha256('other', body, signature), false)
})

test('Webhook 关联键固定为本触发器任务线，不随投递内容或模板缺值变化', () => {
  const parsed = parseTriggerSource({ kind: 'webhook' })
  assert.equal(parsed.source?.kind, 'webhook')
  const trigger = {
    source: parsed.source!,
    cron: '',
    correlationKey: '{{repo}}',
  }
  assert.equal(correlationKeyFromContext(trigger, { repo: 'a' }), 'webhook')
  assert.equal(correlationKeyFromContext(trigger, { repo: 'b' }), 'webhook')
  assert.equal(correlationKeyFromContext(trigger, {}), 'webhook')
})

test('脚本事件支持 JSON 数组与 NDJSON，并按稳定键去重', () => {
  const json = parseScriptEvents(
    JSON.stringify([
      { type: 'article.published', eventId: 'article-1', payload: { title: 'A' } },
      { type: 'article.updated', eventId: 'article-1', payload: { title: 'B' } },
    ]),
    'source-1',
  )
  assert.equal(json.length, 2)
  assert.equal(json[0]!.payload['title'], 'A')
  assert.equal(json[0]!.id, parseScriptEvents(
    JSON.stringify({ type: 'article.published', eventId: 'article-1' }),
    'source-1',
  )[0]!.id)

  const ndjson = parseScriptEvents(
    '{"type":"file.changed","dedupeKey":"f1"}\n{"type":"file.changed","dedupeKey":"f2"}\n',
    'source-2',
  )
  assert.deepEqual(ndjson.map((event) => event.dedupeKey), ['f1', 'f2'])
  assert.notEqual(ndjson[0]!.id, ndjson[1]!.id)
  assert.throws(() => parseScriptEvents('not-json', 'source-2'), /合法 JSON/)
})

test('模板能读取事件 payload、嵌套字段和调度变量，缺值时关联键失败', () => {
  const event = {
    id: 'evt-1',
    sourceId: 'source-1',
    type: 'issue.updated',
    receivedAt: 1,
    occurredAt: 1,
    payload: { repo: { name: 'agentdeck' }, issue: { number: 42 } },
  }
  assert.equal(resolveTemplate('{{repo.name}}#{{issue.number}}', eventTemplateContext(event)), 'agentdeck#42')
  assert.equal(resolveTemplate('{{repo.name}}/{{missing}}', eventTemplateContext(event)), null)
  assert.equal(
    renderTriggerTemplate('{{repo.name}} @ {{date}}', eventTemplateContext(event, { date: '2026-12-19' })),
    'agentdeck @ 2026-12-19',
  )
  assert.equal(
    renderTriggerTemplate('{{eventType}} {{eventId}}', eventTemplateContext(event)),
    'issue.updated evt-1',
  )
  assert.equal(
    stableEventId('source-1', { type: 'article', dedupeKey: 'a1' }),
    stableEventId('source-1', { type: 'article', dedupeKey: 'a1' }),
  )
})

test('目录 glob 匹配支持递归与常见通配符', () => {
  assert.equal(matchesDirectoryInclude('BUG-1/app.log', ['**/*.log']), true)
  assert.equal(matchesDirectoryInclude('BUG-1/app.log', ['BUG-*/app.{log,txt}']), true)
  assert.equal(matchesDirectoryInclude('BUG-1/app.json', ['**/*.log', '**/*.txt']), false)
  assert.equal(matchesDirectoryInclude('BUG-1/app.json', []), true)
  assert.equal(matchesDirectoryInclude('BUG-1/.hidden', []), false)
  assert.equal(matchesDirectoryInclude('BUG-1/.cache/app.json', []), false)
  assert.equal(matchesDirectoryInclude('BUG-1/app.tmp', []), false)
})

test('目录事件按 groupBy 统一任务线键，并从相对目录派生安全的工作目录', async () => {
  const root = await makeTempDir('trigger-directory-workdir')
  try {
    const resolvedRoot = resolve(root)
    assert.equal(directoryWorkDirFor(root, ''), resolvedRoot)
    assert.equal(directoryWorkDirFor(root, '.'), resolvedRoot)
    assert.equal(directoryWorkDirFor(root, 'BUG-42'), join(resolvedRoot, 'BUG-42'))
    assert.equal(
      directoryWorkDirFor(root, 'BUG-42\\nested'),
      join(resolvedRoot, 'BUG-42', 'nested'),
    )
    assert.equal(
      directoryWorkDirFor(root, ' named folder '),
      join(resolvedRoot, ' named folder '),
    )
    assert.equal(directoryWorkDirFor(root, '../outside'), null)
    assert.equal(directoryWorkDirFor(root, 'BUG-42/../../outside'), null)
    assert.equal(directoryWorkDirFor(root, '/outside'), null)
    assert.equal(directoryWorkDirFor(root, 'C:/outside'), null)
    assert.equal(directoryWorkDirFor(root, 'C:outside'), null)

    assert.equal(directoryRelativeDirectoryFor('A/app.log', 'all'), '')
    assert.equal(directoryRelativeDirectoryFor('A/sub/app.log', 'all'), '')
    assert.equal(directoryRelativeDirectoryFor('A/app.log', 'top-subdirectory'), 'A')
    assert.equal(directoryRelativeDirectoryFor('A/sub/app.log', 'top-subdirectory'), 'A')
    assert.equal(directoryRelativeDirectoryFor('app.log', 'top-subdirectory'), '')
    assert.equal(directoryRelativeDirectoryFor('A/sub/app.log', 'file'), 'A/sub')
    assert.equal(directoryRelativeDirectoryFor('app.log', 'file'), '')

    assert.deepEqual(directoryGroupFor('A/app.log', 'all'), {
      correlationKey: ROOT_DIRECTORY_CORRELATION_KEY,
      sub: null,
      relativeDirectory: '',
    })
    assert.deepEqual(directoryGroupFor('A/sub/app.log', 'top-subdirectory'), {
      correlationKey: 'A',
      sub: 'A',
      relativeDirectory: 'A',
    })
    assert.deepEqual(directoryGroupFor('A/sub/app.log', 'file'), {
      correlationKey: 'A/sub/app.log',
      sub: 'A/sub/app.log',
      relativeDirectory: 'A/sub',
    })

    assert.equal(directoryCorrelationKey('A/app.log', 'top-subdirectory'), 'A')
    assert.equal(directoryCorrelationKey('A/sub/app.log', 'top-subdirectory'), 'A')
    assert.equal(directoryCorrelationKey('A/app.log', 'top-subdirectory'), 'A')
    assert.equal(directoryCorrelationKey('B/app.log', 'top-subdirectory'), 'B')
    assert.equal(
      directoryCorrelationKey('root-a.log', 'top-subdirectory'),
      ROOT_DIRECTORY_CORRELATION_KEY,
    )
    assert.equal(
      directoryCorrelationKey('root-b.log', 'top-subdirectory'),
      ROOT_DIRECTORY_CORRELATION_KEY,
    )
    assert.equal(directoryCorrelationKey('root.log', 'file'), 'root.log')
    assert.equal(directoryCorrelationKey('A/app.log', 'all'), ROOT_DIRECTORY_CORRELATION_KEY)
    assert.equal(directoryGroupProducesSub('all'), false)
    assert.equal(directoryGroupProducesSub('top-subdirectory'), true)
    assert.equal(directoryGroupProducesSub('file'), true)
  } finally {
    await cleanup(root)
  }
})

test('标题默认值跟随来源、分组和处理方式，{sub} 只对目录分组生效', () => {
  const schedule = {
    kind: 'schedule' as const,
    cron: '0 9 * * *',
    collector: null,
  }
  const directoryAll = {
    kind: 'directory' as const,
    root: '/tmp/inbox',
    include: ['**/*.log'],
    actions: ['added'] as TriggerDirectoryAction[],
    groupBy: 'all' as const,
    settleMs: 0,
  }
  const directoryTop = { ...directoryAll, groupBy: 'top-subdirectory' as const }
  const directoryFile = { ...directoryAll, groupBy: 'file' as const }
  const webhook = {
    kind: 'webhook' as const,
    eventHeader: 'x-event-type',
    deliveryHeader: 'x-delivery-id',
    signatureHeader: 'x-hub-signature-256',
    secretEnv: null,
  }

  assert.equal(
    defaultTriggerTitleTemplate({ kind: 'schedule', resumeMode: 'resume' }),
    '{{name}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({ kind: 'schedule', resumeMode: 'fresh' }),
    '{{name}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({ kind: 'webhook', resumeMode: 'fresh' }),
    '{{name}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'all',
      resumeMode: 'fresh',
    }),
    '{{name}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'top-subdirectory',
      resumeMode: 'resume',
    }),
    '{{name}} - {{sub}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'top-subdirectory',
      resumeMode: 'fresh',
      hasSub: false,
    }),
    '{{name}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'file',
      resumeMode: 'fresh',
    }),
    '{{name}} - {{sub}} - {{time}}',
  )

  assert.equal(eventSubName(schedule, { payload: { sub: '伪造' } }), null)
  assert.equal(eventSubName(webhook, { payload: { sub: '伪造' } }), null)
  assert.equal(eventSubName(directoryAll, { payload: { sub: 'A' } }), null)
  assert.equal(
    eventSubName(directoryTop, {
      correlationKey: ROOT_DIRECTORY_CORRELATION_KEY,
      payload: {},
    }),
    null,
  )
  assert.equal(
    eventSubName(directoryTop, { correlationKey: 'A', payload: { sub: 'A' } }),
    'A',
  )
  assert.equal(
    eventSubName(directoryFile, {
      correlationKey: 'A/sub/app.log',
      payload: { sub: 'A/sub/app.log' },
    }),
    'A/sub/app.log',
  )
})

test('工作目录模式兼容旧配置：已有目录按固定，空目录按首次自动分配', () => {
  assert.equal(isScheduleWorkDirMode('fixed'), true)
  assert.equal(isScheduleWorkDirMode('auto'), true)
  assert.equal(isScheduleWorkDirMode('trigger-directory'), true)
  assert.equal(isScheduleWorkDirMode('unknown'), false)
  assert.equal(scheduleWorkDirModeOf(undefined, '/work/fixed'), 'fixed')
  assert.equal(scheduleWorkDirModeOf(undefined, null), 'auto')
  assert.equal(scheduleWorkDirModeOf('trigger-directory', '/work/ignored'), 'trigger-directory')
})

test('目录元数据指纹只编码文件系统元数据，不读取文件内容', () => {
  assert.equal(
    directoryMetadataFingerprint({
      dev: 1n,
      ino: 2n,
      size: 3n,
      mtimeNs: 4n,
      ctimeNs: 5n,
    }),
    'v1:1:2:3:4:5',
  )
})

test('批量目录扫描保持 include、分组与路径排序，不因并发读取改变结果', async () => {
  const dir = await makeTempDir('trigger-watch-parallel-scan')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'A'), { recursive: true })
    await mkdir(join(root, 'B', 'nested'), { recursive: true })
    const expected: string[] = []
    for (let index = 0; index < 12; index += 1) {
      const name = `f${String(index).padStart(2, '0')}.log`
      await writeFile(join(root, 'A', name), `${name}\n`)
      expected.push(`A/${name}`)
    }
    for (let index = 12; index < 24; index += 1) {
      const name = `f${String(index).padStart(2, '0')}.log`
      await writeFile(join(root, 'B', 'nested', name), `${name}\n`)
      expected.push(`B/nested/${name}`)
    }
    await writeFile(join(root, 'B', 'ignored.txt'), 'not matched\n')
    await writeFile(join(root, 'B', '.hidden.log'), 'hidden\n')

    const harness = createWatchHarness(root, dir, {
      source: { include: ['**/*.log'], groupBy: 'all' },
    })
    try {
      await harness.runtime.start()
      harness.clock.advance(30_000)
      await waitFor('批量目录稳定', () => harness.deltas.length === 1)
      assert.deepEqual(
        harness.deltas[0]?.files.map((file) => file.relativePath),
        [...expected].sort((left, right) => left.localeCompare(right)),
      )
    } finally {
      harness.runtime.stop()
    }
  } finally {
    await cleanup(dir)
  }
})

test('目录监听按组稳定：同组文件顺序变化只提交一次，并重置整组窗口', async () => {
  const dir = await makeTempDir('trigger-watch-group')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-1'), { recursive: true })
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()

    await writeFile(join(root, 'BUG-1', 'a.log'), 'first\n')
    harness.emit({ type: 'change', path: 'BUG-1/a.log' })
    harness.clock.advance(20_000)

    await writeFile(join(root, 'BUG-1', 'b.log'), 'second\n')
    harness.emit({ type: 'change', path: 'BUG-1/b.log' })
    harness.clock.advance(29_000)
    assert.equal(harness.deltas.length, 0, '第二个文件变化后整组窗口重新计时')
    assert.equal(harness.runtime.status().pendingGroups, 1)
    assert.equal(harness.runtime.status().stabilityRemainingMs, 1_000)

    harness.clock.advance(1_000)
    await waitFor('同组稳定增量', () => harness.deltas.length === 1)
    const delta = harness.deltas[0]!
    assert.equal(delta.detectedAt, 1_020_000)
    assert.equal(delta.stableAt, 1_050_000)
    assert.equal(delta.stabilityWaitMs, 30_000)
    assert.equal(delta.listener, 'filesystem')
    assert.ok(delta.scanDurationMs >= 0)
    assert.equal(delta.correlationKey, 'BUG-1')
    assert.deepEqual(
      delta.added.map((file) => file.relativePath),
      ['BUG-1/a.log', 'BUG-1/b.log'],
    )
    assert.deepEqual(delta.changed, [])
    assert.deepEqual(delta.removed, [])
    await waitFor('稳定组已结算', () => harness.runtime.status().pendingGroups === 0)
    assert.equal(harness.runtime.status().listener, 'filesystem')
    assert.equal(harness.runtime.status().pendingGroups, 0)
    assert.equal(harness.runtime.status().stabilityRemainingMs, 0)
    assert.ok(harness.runtime.status().lastScanAt !== null)
  } finally {
    await cleanup(dir)
  }
})

test('顶层子目录整体重命名会分别结算旧组删除和新组新增', async () => {
  const dir = await makeTempDir('trigger-watch-top-rename')
  try {
    const root = join(dir, 'inbox')
    const originalGroup = join(root, 'BUG-1')
    await mkdir(originalGroup, { recursive: true })
    await writeFile(join(originalGroup, 'app.log'), 'first\n')
    const harness = createWatchHarness(root, dir)
    try {
      await harness.runtime.start()
      harness.clock.advance(30_000)
      await waitFor(
        '初始组稳定',
        () => harness.deltas.length === 1 && harness.runtime.status().state === 'watching',
      )
      harness.deltas.length = 0

      await rename(originalGroup, join(root, 'BUG-2'))
      harness.emit({ type: 'rename', path: 'BUG-1' })
      harness.clock.advance(0)
      await waitFor(
        '重命名后的全量对账进入稳定等待',
        () =>
          harness.runtime.status().state === 'settling' &&
          harness.clock.pendingTimerCount() >= 2,
      )

      harness.clock.advance(30_000)
      await waitFor('新旧分组都已稳定', () => harness.deltas.length === 2)
      const byGroup = new Map(harness.deltas.map((delta) => [delta.correlationKey, delta]))
      const removed = byGroup.get('BUG-1')
      const added = byGroup.get('BUG-2')
      assert.ok(removed, '旧顶层目录应产生删除事件')
      assert.ok(added, '新顶层目录应产生新增事件')
      assert.deepEqual(removed.removed, ['BUG-1/app.log'])
      assert.deepEqual(removed.files, [])
      assert.deepEqual(
        added.added.map((file) => file.relativePath),
        ['BUG-2/app.log'],
      )
    } finally {
      harness.runtime.stop()
    }
  } finally {
    await cleanup(dir)
  }
})

test('目录动作筛选不提交未选动作，删除稳定后只产生删除事件', async () => {
  const dir = await makeTempDir('trigger-watch-actions')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-9'), { recursive: true })
    const file = join(root, 'BUG-9', 'app.log')
    await writeFile(file, 'first\n')
    const harness = createWatchHarness(root, dir, {
      source: { actions: ['removed'] },
    })
    await harness.runtime.start()
    harness.clock.advance(30_000)
    await harness.whenIdle()
    const state = await readDirectoryWatchState(dir, 'watch-test')
    assert.ok(state?.groups['BUG-9'], '初始稳定基线应已落盘')
    assert.equal(harness.deltas.length, 0, '未选择“新增”时不产生触发事件')

    await rm(file)
    harness.emit({ type: 'rename', path: 'BUG-9/app.log' })
    harness.clock.advance(30_000)
    await waitFor('删除稳定增量', () => harness.deltas.length === 1)
    const delta = harness.deltas[0]!
    assert.deepEqual(delta.added, [])
    assert.deepEqual(delta.changed, [])
    assert.deepEqual(delta.removed, ['BUG-9/app.log'])
    assert.deepEqual(delta.files, [])
    assert.deepEqual(delta.nextFiles, {})
  } finally {
    await cleanup(dir)
  }
})

test('等待稳定期间暂时不可见不算删除，恢复后按修改提交', async () => {
  const dir = await makeTempDir('trigger-watch-temporary-missing')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-2'), { recursive: true })
    const file = join(root, 'BUG-2', 'app.log')
    await writeFile(file, 'first\n')
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()
    harness.clock.advance(30_000)
    await waitFor('初始新增稳定', () => harness.deltas.length === 1)
    harness.deltas.length = 0

    await rm(file)
    harness.emit({ type: 'rename', path: 'BUG-2/app.log' })
    harness.clock.advance(10_000)
    await harness.runtime.checkNow()
    assert.equal(harness.deltas.length, 0)

    await writeFile(file, 'first\n')
    harness.emit({ type: 'change', path: 'BUG-2/app.log' })
    harness.clock.advance(30_000)
    await waitFor('恢复后的修改稳定', () => harness.deltas.length === 1)
    const delta = harness.deltas[0]!
    assert.deepEqual(delta.removed, [])
    assert.deepEqual(delta.added, [])
    assert.deepEqual(delta.changed.map((item) => item.relativePath), ['BUG-2/app.log'])
  } finally {
    await cleanup(dir)
  }
})

test('同大小覆盖和原子替换都通过元数据指纹识别为修改', async () => {
  const dir = await makeTempDir('trigger-watch-metadata-change')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-4'), { recursive: true })
    const file = join(root, 'BUG-4', 'app.log')
    await writeFile(file, 'aaaa\n')
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()
    harness.clock.advance(30_000)
    await waitFor('初始新增稳定', () => harness.deltas.length === 1)
    harness.deltas.length = 0

    await writeFile(file, 'bbbb\n')
    harness.emit({ type: 'change', path: 'BUG-4/app.log' })
    harness.clock.advance(30_000)
    await waitFor('同大小覆盖稳定', () => harness.deltas.length === 1)
    assert.deepEqual(
      harness.deltas[0]!.changed.map((item) => item.relativePath),
      ['BUG-4/app.log'],
    )
    harness.deltas.length = 0

    const replacement = join(root, 'BUG-4', 'replacement.tmp')
    await writeFile(replacement, 'cccc\n')
    await rename(replacement, file)
    harness.emit({ type: 'rename', path: 'BUG-4/app.log' })
    harness.clock.advance(30_000)
    await waitFor('原子替换稳定', () => harness.deltas.length === 1)
    const delta = harness.deltas[0]!
    assert.deepEqual(delta.added, [])
    assert.deepEqual(delta.removed, [])
    assert.deepEqual(delta.changed.map((item) => item.relativePath), ['BUG-4/app.log'])
  } finally {
    await cleanup(dir)
  }
})

test('watcher 注册后初始化期间的事件被缓冲，稳定后只提交一次', async () => {
  const dir = await makeTempDir('trigger-watch-buffer')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-3'), { recursive: true })
    await writeFile(join(root, 'BUG-3', 'app.log'), 'buffered\n')
    const harness = createWatchHarness(root, dir, {
      onWatcherCreated(watcher) {
        watcher.onEvent({ type: 'change', path: 'BUG-3/app.log' })
      },
    })
    await harness.runtime.start()
    assert.equal(harness.deltas.length, 0, '启动对账期间只缓冲事件，不立即触发')

    harness.clock.advance(30_000)
    await waitFor('缓冲事件稳定', () => harness.deltas.length === 1)
    assert.deepEqual(
      harness.deltas[0]!.added.map((item) => item.relativePath),
      ['BUG-3/app.log'],
    )
  } finally {
    await cleanup(dir)
  }
})

test('watcher 异常后重建并全量对账，不依赖周期扫描', async () => {
  const dir = await makeTempDir('trigger-watch-recovery')
  try {
    const root = join(dir, 'inbox')
    await mkdir(root, { recursive: true })
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()
    assert.equal(harness.watchers.length, 1)

    await mkdir(join(root, 'BUG-8'), { recursive: true })
    await writeFile(join(root, 'BUG-8', 'app.log'), 'missed\n')
    harness.fail(new Error('watcher lost'))
    assert.equal(harness.runtime.status().state, 'error')

    harness.clock.advance(1_000)
    await waitFor('watcher 重建', () => harness.watchers.length === 2)
    assert.equal(harness.watchers[0]!.closed, true)
    await waitFor('重建后的全量对账完成', () => harness.clock.pendingTimerCount() > 0)

    harness.clock.advance(30_000)
    await waitFor('重建对账后的稳定增量', () => harness.deltas.length === 1)
    assert.deepEqual(
      harness.deltas[0]!.added.map((item) => item.relativePath),
      ['BUG-8/app.log'],
    )
  } finally {
    await cleanup(dir)
  }
})

test('空闲目录监听不注册周期性检查定时器', async () => {
  const dir = await makeTempDir('trigger-watch-idle')
  try {
    const root = join(dir, 'inbox')
    await mkdir(root, { recursive: true })
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()
    assert.equal(harness.runtime.status().state, 'watching')
    assert.equal(harness.clock.pendingTimerCount(), 0)

    harness.clock.advance(24 * 60 * 60 * 1000)
    assert.equal(harness.clock.pendingTimerCount(), 0)
    assert.equal(harness.deltas.length, 0)
  } finally {
    await cleanup(dir)
  }
})

test('监听根不是目录时报告错误，不伪装成正常监听', async () => {
  const dir = await makeTempDir('trigger-watch-root-file')
  try {
    const root = join(dir, 'not-a-directory')
    await writeFile(root, 'file\n')
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()
    assert.equal(harness.runtime.status().state, 'error')
    assert.match(harness.runtime.status().error ?? '', /不是目录/)
    assert.equal(harness.watchers.length, 0)
  } finally {
    await cleanup(dir)
  }
})

test('顶层子目录分组快照与启动全量对账使用同一个深度上限', async () => {
  const dir = await makeTempDir('trigger-watch-depth')
  try {
    const root = join(dir, 'inbox')
    const deepDirectory = join(
      root,
      'BUG-9',
      'd1',
      'd2',
      'd3',
      'd4',
      'd5',
      'd6',
      'd7',
      'd8',
    )
    await mkdir(deepDirectory, { recursive: true })
    await writeFile(join(deepDirectory, 'app.log'), 'outside depth budget\n')
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()

    harness.emit({
      type: 'change',
      path: 'BUG-9/d1/d2/d3/d4/d5/d6/d7/d8/app.log',
    })
    assert.equal(harness.runtime.status().state, 'settling')
    harness.clock.advance(30_000)
    await waitFor('深度边界检查完成', () => harness.runtime.status().state === 'watching')
    assert.equal(harness.deltas.length, 0)
  } finally {
    await cleanup(dir)
  }
})

test('根目录缺失会进入恢复流程，恢复后重新监听并建立基线', async () => {
  const dir = await makeTempDir('trigger-watch-root-recovery')
  try {
    const root = join(dir, 'inbox')
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()
    assert.equal(harness.runtime.status().state, 'root-missing')
    assert.equal(harness.watchers.length, 0)

    await mkdir(join(root, 'BUG-6'), { recursive: true })
    harness.clock.advance(5_000)
    await waitFor('根目录恢复后注册 watcher', () => harness.watchers.length === 1)
    await waitFor('根目录恢复对账完成', () => harness.runtime.status().state === 'watching')

    await writeFile(join(root, 'BUG-6', 'app.log'), 'recovered\n')
    harness.emit({ type: 'change', path: 'BUG-6/app.log' })
    harness.clock.advance(30_000)
    await waitFor('恢复后的稳定增量', () => harness.deltas.length === 1)
  } finally {
    await cleanup(dir)
  }
})

test('手动立即检查只做元数据对账，不绕过也不重置组稳定等待', async () => {
  const dir = await makeTempDir('trigger-watch-check-now')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-5'), { recursive: true })
    const harness = createWatchHarness(root, dir)
    await harness.runtime.start()

    await writeFile(join(root, 'BUG-5', 'app.log'), 'manual\n')
    await harness.runtime.checkNow()
    assert.equal(harness.deltas.length, 0)

    harness.clock.advance(10_000)
    await harness.runtime.checkNow()
    assert.equal(harness.deltas.length, 0)

    harness.clock.advance(19_000)
    assert.equal(harness.deltas.length, 0)
    harness.clock.advance(1_000)
    await waitFor('手动检查后的稳定增量', () => harness.deltas.length === 1)
    assert.equal(harness.deltas[0]!.correlationKey, 'BUG-5')
  } finally {
    await cleanup(dir)
  }
})

test('目录稳定状态与线程 checkpoint 独立保存', async () => {
  const dir = await makeTempDir('trigger-watch-independent-state')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-7'), { recursive: true })
    await writeFile(join(root, 'BUG-7', 'app.log'), 'state\n')
    await writeThreadCheckpoint(dir, 'watch-test', 'thread-1', {
      correlationKey: 'BUG-7',
      files: { 'BUG-7/old.log': 'legacy-fingerprint' },
      processedEventIds: [],
      updatedAt: 123,
    })

    const harness = createWatchHarness(root, dir, { source: { settleMs: 0 } })
    await harness.runtime.start()
    harness.clock.advance(0)
    await harness.whenIdle()
    assert.equal(harness.deltas.length, 1)

    const watchState = await readDirectoryWatchState(dir, 'watch-test')
    assert.ok(watchState?.groups['BUG-7']?.files['BUG-7/app.log'])
    assert.match(directoryWatchStatePath(dir, 'watch-test'), /runtime[/\\]directory-state\.json$/)
    const checkpoint = await readThreadCheckpoint(dir, 'watch-test', 'thread-1', 'BUG-7')
    assert.deepEqual(checkpoint.files, { 'BUG-7/old.log': 'legacy-fingerprint' })
    assert.equal(checkpoint.updatedAt, 123)
  } finally {
    await cleanup(dir)
  }
})

test('根目录替换或配置变化后，新 generation 和对账基线立即落盘', async () => {
  const dir = await makeTempDir('trigger-watch-persist-reconcile')
  const root = join(dir, 'inbox')
  await mkdir(root, { recursive: true })
  const first = createWatchHarness(root, dir)
  try {
    await first.runtime.start()
    const initial = await readDirectoryWatchState(dir, 'watch-test')
    assert.ok(initial)
    assert.equal(initial.generation, 1)
    assert.equal(Object.keys(initial.groups).length, 0)

    await rename(root, join(dir, 'inbox-old'))
    await mkdir(root)
    await first.runtime.checkNow()
    const replaced = await readDirectoryWatchState(dir, 'watch-test')
    assert.ok(replaced)
    assert.equal(replaced.generation, initial.generation + 1)
    assert.notEqual(replaced.rootIdentity, initial.rootIdentity)
    first.runtime.stop()

    const second = createWatchHarness(root, dir, {
      source: { include: ['**/*.txt'] },
    })
    try {
      await second.runtime.start()
      const reconfigured = await readDirectoryWatchState(dir, 'watch-test')
      assert.ok(reconfigured)
      assert.equal(reconfigured.generation, replaced.generation + 1)
      assert.notEqual(reconfigured.configKey, replaced.configKey)
    } finally {
      second.runtime.stop()
    }
  } finally {
    first.runtime.stop()
    await cleanup(dir)
  }
})

test('目录稳定状态文件损坏时保留现场，并从当前目录重建基线', async () => {
  const corruptStates = [
    '{broken json',
    JSON.stringify({ schemaVersion: 999, groups: {} }),
  ]
  for (const [index, corruptState] of corruptStates.entries()) {
    const dir = await makeTempDir(`trigger-watch-corrupt-state-${index}`)
    try {
      const root = join(dir, 'inbox')
      await mkdir(join(root, 'BUG-11'), { recursive: true })
      await writeFile(join(root, 'BUG-11', 'app.log'), 'recover\n')
      const statePath = directoryWatchStatePath(dir, 'watch-test')
      await mkdir(dirname(statePath), { recursive: true })
      await writeFile(statePath, corruptState)

      const harness = createWatchHarness(root, dir, { source: { settleMs: 0 } })
      await harness.runtime.start()

      const recovered = await readDirectoryWatchState(dir, 'watch-test')
      assert.equal(recovered?.schemaVersion, 1)
      assert.notEqual(recovered?.rootIdentity, '')
      assert.ok((recovered?.generation ?? 0) > 1, '恢复后的 generation 不能复用损坏前的事件标识')
      assert.equal(harness.runtime.status().state, 'settling')

      const diagnosticName = (await readdir(dirname(statePath))).find((name) =>
        name.startsWith('directory-state.json.corrupt-'),
      )
      assert.ok(diagnosticName, '损坏的原始状态文件应保留为诊断副本')
      assert.equal(
        await readFile(join(dirname(statePath), diagnosticName), 'utf8'),
        corruptState,
      )
    } finally {
      await cleanup(dir)
    }
  }
})

test('同一 generation、组和 revision 的重试生成相同事件标识，消费者保持幂等', async () => {
  const dir = await makeTempDir('trigger-watch-idempotent')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-10'), { recursive: true })
    const attempted: DirectoryDelta[] = []
    const eventIds: string[] = []
    const accepted = new Set<string>()
    const harness = createWatchHarness(root, dir, {
      source: { settleMs: 0 },
      onDelta: async (delta) => {
        attempted.push(delta)
        const id = stableEventId('watch-test', {
          dedupeKey: `${delta.generation}:${delta.correlationKey}:${delta.revision}`,
          type: 'directory.files.stable',
          correlationKey: delta.correlationKey,
          contentFingerprint: delta.contentFingerprint,
        })
        eventIds.push(id)
        if (accepted.has(id)) return
        accepted.add(id)
        if (attempted.length === 1) throw new Error('模拟事件持久化后、基线提交前崩溃')
      },
    })
    await harness.runtime.start()

    await writeFile(join(root, 'BUG-10', 'app.log'), 'idempotent\n')
    harness.emit({ type: 'change', path: 'BUG-10/app.log' })
    harness.clock.advance(0)
    await harness.whenIdle()
    assert.equal(attempted.length, 1)

    harness.clock.advance(5_000)
    await harness.whenIdle()
    assert.equal(attempted.length, 2)
    assert.equal(attempted[0]!.generation, attempted[1]!.generation)
    assert.equal(attempted[0]!.correlationKey, attempted[1]!.correlationKey)
    assert.equal(attempted[0]!.revision, attempted[1]!.revision)
    assert.equal(eventIds[0], eventIds[1])
    assert.equal(accepted.size, 1)
    const state = await readDirectoryWatchState(dir, 'watch-test')
    assert.equal(state?.groups['BUG-10']?.revision, 1)
  } finally {
    await cleanup(dir)
  }
})

test('真实文件系统 watcher 覆盖创建、追加、重命名、删除和目录整体移动', async () => {
  const dir = await makeTempDir('trigger-watch-real-fs')
  const root = join(dir, 'inbox')
  const groupDir = join(root, 'BUG-12')
  const original = join(groupDir, 'app.log')
  const renamed = join(groupDir, 'renamed.log')
  const deltas: DirectoryDelta[] = []
  let lockTail: Promise<void> = Promise.resolve()
  const runExclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const next = lockTail.then(work, work)
    lockTail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
  const runtime = new DirectoryWatchRuntime({
    dataDir: dir,
    triggerId: 'watch-real-fs',
    source: {
      kind: 'directory',
      root,
      include: ['**/*.log'],
      actions: ['added', 'changed', 'removed'],
      groupBy: 'top-subdirectory',
      settleMs: 100,
    },
    watchEnabled: true,
    runExclusive,
    onDelta: async (delta) => {
      deltas.push(delta)
    },
  })

  try {
    await mkdir(groupDir, { recursive: true })
    await runtime.start()
    assert.equal(runtime.status().state, 'watching')

    await writeFile(original, 'first\n')
    await waitFor('真实 watcher 新增', () => deltas.length === 1, 5_000)
    assert.deepEqual(deltas[0]!.added.map((file) => file.relativePath), ['BUG-12/app.log'])
    deltas.length = 0

    await writeFile(original, 'first\nsecond\n')
    await waitFor('真实 watcher 追加', () => deltas.length === 1, 5_000)
    assert.deepEqual(deltas[0]!.changed.map((file) => file.relativePath), ['BUG-12/app.log'])
    deltas.length = 0

    await rename(original, renamed)
    await waitFor('真实 watcher 重命名', () => deltas.length === 1, 5_000)
    assert.deepEqual(deltas[0]!.added.map((file) => file.relativePath), ['BUG-12/renamed.log'])
    assert.deepEqual(deltas[0]!.removed, ['BUG-12/app.log'])
    deltas.length = 0

    await rm(renamed)
    await waitFor('真实 watcher 删除', () => deltas.length === 1, 5_000)
    assert.deepEqual(deltas[0]!.removed, ['BUG-12/renamed.log'])
    deltas.length = 0

    const movedGroup = join(root, 'BUG-14')
    await mkdir(movedGroup, { recursive: true })
    await writeFile(join(movedGroup, 'moved.log'), 'move\n')
    await waitFor('真实 watcher 新增待移动目录', () => deltas.length === 1, 5_000)
    assert.equal(deltas[0]!.correlationKey, 'BUG-14')
    deltas.length = 0

    await rename(movedGroup, join(root, 'BUG-15'))
    await waitFor('真实 watcher 整体移动目录', () => deltas.length === 2, 5_000)
    const movedByGroup = new Map(deltas.map((delta) => [delta.correlationKey, delta]))
    assert.deepEqual(movedByGroup.get('BUG-14')?.removed, ['BUG-14/moved.log'])
    assert.deepEqual(
      movedByGroup.get('BUG-15')?.added.map((file) => file.relativePath),
      ['BUG-15/moved.log'],
    )
  } finally {
    runtime.stop()
    await cleanup(dir)
  }
})

test('目录监听忽略符号链接，不因链接目标变化而触发', async (t) => {
  const dir = await makeTempDir('trigger-watch-symlink')
  try {
    const root = join(dir, 'inbox')
    const groupDir = join(root, 'BUG-13')
    await mkdir(groupDir, { recursive: true })
    await writeFile(join(groupDir, 'app.log'), 'real\n')
    try {
      await symlink('app.log', join(groupDir, 'alias.log'))
    } catch {
      if (process.platform === 'win32') {
        t.skip('当前 Windows 环境不允许创建测试符号链接')
        return
      }
      throw new Error('无法创建测试符号链接')
    }

    const harness = createWatchHarness(root, dir, {
      source: { groupBy: 'file', settleMs: 0 },
    })
    await harness.runtime.start()
    harness.clock.advance(0)
    await waitFor('真实文件稳定', () => harness.deltas.length === 1)
    assert.deepEqual(harness.deltas[0]!.files.map((file) => file.relativePath), ['BUG-13/app.log'])
    harness.deltas.length = 0

    harness.emit({ type: 'change', path: 'BUG-13/alias.log' })
    harness.clock.advance(0)
    await waitFor('符号链接组检查结束', () => harness.runtime.status().state === 'watching')
    assert.equal(harness.deltas.length, 0)
  } finally {
    await cleanup(dir)
  }
})
