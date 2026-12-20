import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  directoryWorkDirFor,
  filterDirectoryDeltaActions,
  scanDirectorySource,
} from './directory-watch.ts'
import {
  correlationKeyFromContext,
  directoryCorrelationKey,
  directoryRelativeDirectoryFor,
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
import type { TriggerDirectoryAction } from './schedules.ts'

test('Webhook HMAC 只接受匹配的 sha256 签名', () => {
  const body = '{"type":"issue.updated","id":"delivery-1"}'
  const signature = `sha256=${createHmac('sha256', 'secret').update(body).digest('hex')}`
  assert.equal(verifyHmacSha256('secret', body, signature), true)
  assert.equal(verifyHmacSha256('secret', `${body}!`, signature), false)
  assert.equal(verifyHmacSha256('other', body, signature), false)
})

test('Webhook 关联键固定为本触发器任务线，不随投递内容变化', () => {
  const parsed = parseTriggerSource({ kind: 'webhook' })
  assert.equal(parsed.source?.kind, 'webhook')
  const trigger = {
    source: parsed.source!,
    cron: '',
    correlationKey: '{{repo}}',
  }
  assert.equal(correlationKeyFromContext(trigger, { repo: 'a' }), 'webhook')
  assert.equal(correlationKeyFromContext(trigger, { repo: 'b' }), 'webhook')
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
    stableEventId('source-1', { type: 'article', dedupeKey: 'a1' }),
    stableEventId('source-1', { type: 'article', dedupeKey: 'a1' }),
  )
})

test('目录 glob 匹配支持递归与常见通配符', () => {
  assert.equal(matchesDirectoryInclude('BUG-1/app.log', ['**/*.log']), true)
  assert.equal(matchesDirectoryInclude('BUG-1/app.log', ['BUG-*/app.{log,txt}']), true)
  assert.equal(matchesDirectoryInclude('BUG-1/app.json', ['**/*.log', '**/*.txt']), false)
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

    assert.equal(directoryRelativeDirectoryFor('A/app.log', 'top-directory'), 'A')
    assert.equal(directoryRelativeDirectoryFor('A/sub/app.log', 'top-directory'), 'A')
    assert.equal(directoryRelativeDirectoryFor('app.log', 'top-directory'), '')
    assert.equal(directoryRelativeDirectoryFor('A/sub/app.log', 'file'), 'A/sub')
    assert.equal(directoryRelativeDirectoryFor('app.log', 'file'), '')

    assert.equal(directoryCorrelationKey('A/app.log', 'top-directory'), 'A')
    assert.equal(directoryCorrelationKey('A/sub/app.log', 'top-directory'), 'A')
    assert.equal(directoryCorrelationKey('A/app.log', 'top-directory'), 'A')
    assert.equal(directoryCorrelationKey('B/app.log', 'top-directory'), 'B')
    assert.equal(
      directoryCorrelationKey('root-a.log', 'top-directory'),
      ROOT_DIRECTORY_CORRELATION_KEY,
    )
    assert.equal(
      directoryCorrelationKey('root-b.log', 'top-directory'),
      ROOT_DIRECTORY_CORRELATION_KEY,
    )
    assert.equal(directoryCorrelationKey('root.log', 'file'), 'root.log')
  } finally {
    await cleanup(root)
  }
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

test('目录扫描按分组生成增量，checkpoint 推进后不重复', async () => {
  const dir = await makeTempDir('trigger-directory-scan')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-1042'), { recursive: true })
    await writeFile(join(root, 'BUG-1042', 'app.log'), 'first\n')
    await writeFile(join(root, 'BUG-1042', 'ignore.tmp'), 'temporary\n')
    const source = {
      kind: 'directory' as const,
      root,
      include: ['**/*.log'],
      actions: ['added', 'changed', 'removed'] as TriggerDirectoryAction[],
      groupBy: 'top-directory' as const,
      settleMs: 0,
      pollMs: 100,
    }

    const first = await scanDirectorySource(source, {}, new Map(), { now: 1000 })
    assert.equal(first.deltas.length, 1)
    const firstDelta = first.deltas[0]!
    assert.equal(firstDelta.correlationKey, 'BUG-1042')
    assert.deepEqual(firstDelta.files.map((file) => file.relativePath), ['BUG-1042/app.log'])
    assert.deepEqual(firstDelta.added.map((file) => file.relativePath), ['BUG-1042/app.log'])

    const unchanged = await scanDirectorySource(
      source,
      first.observations,
      new Map([['BUG-1042', firstDelta.nextFiles]]),
      { now: 1100 },
    )
    assert.equal(unchanged.deltas.length, 0)

    await writeFile(join(root, 'BUG-1042', 'app.log'), 'second\n')
    await writeFile(join(root, 'BUG-1042', 'server.log'), 'server\n')
    const second = await scanDirectorySource(
      source,
      first.observations,
      new Map([['BUG-1042', firstDelta.nextFiles]]),
      { now: 1200 },
    )
    assert.equal(second.deltas.length, 1)
    const secondDelta = second.deltas[0]!
    assert.deepEqual(secondDelta.changed.map((file) => file.relativePath), ['BUG-1042/app.log'])
    assert.deepEqual(secondDelta.added.map((file) => file.relativePath), ['BUG-1042/server.log'])
    assert.equal(secondDelta.previousFingerprint, firstDelta.contentFingerprint)
  } finally {
    await cleanup(dir)
  }
})

test('目录动作筛选只保留选中的增量，删除单个文件也会产生删除事件', async () => {
  const dir = await makeTempDir('trigger-directory-actions')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-9'), { recursive: true })
    const file = join(root, 'BUG-9', 'app.log')
    await writeFile(file, 'first\n')
    const source = {
      kind: 'directory' as const,
      root,
      include: ['**/*.log'],
      actions: ['removed'] as TriggerDirectoryAction[],
      groupBy: 'top-directory' as const,
      settleMs: 0,
      pollMs: 100,
    }

    const first = await scanDirectorySource(source, {}, new Map(), { now: 1000 })
    const addedOnly = filterDirectoryDeltaActions(first.deltas[0]!, ['changed'])
    assert.deepEqual(addedOnly.added, [])
    assert.deepEqual(addedOnly.changed, [])
    assert.deepEqual(addedOnly.removed, [])

    await rm(file)
    const removed = await scanDirectorySource(
      source,
      first.observations,
      new Map([['BUG-9', first.deltas[0]!.nextFiles]]),
      { now: 1200 },
    )
    assert.equal(removed.deltas.length, 1)
    assert.deepEqual(removed.deltas[0]!.removed, ['BUG-9/app.log'])
    assert.deepEqual(removed.deltas[0]!.files, [])
    assert.deepEqual(removed.deltas[0]!.nextFiles, {})
    const watched = filterDirectoryDeltaActions(removed.deltas[0]!, ['removed'])
    assert.deepEqual(watched.removed, ['BUG-9/app.log'])
  } finally {
    await cleanup(dir)
  }
})

test('仍在等待稳定的文件不会被误判为删除，稳定后才算修改', async () => {
  const dir = await makeTempDir('trigger-directory-settle')
  try {
    const root = join(dir, 'inbox')
    await mkdir(join(root, 'BUG-2'), { recursive: true })
    const file = join(root, 'BUG-2', 'app.log')
    await writeFile(file, 'first\n')
    const source = {
      kind: 'directory' as const,
      root,
      include: ['**/*.log'],
      actions: ['added', 'changed', 'removed'] as TriggerDirectoryAction[],
      groupBy: 'top-directory' as const,
      settleMs: 1000,
      pollMs: 100,
    }

    const first = await scanDirectorySource(source, {}, new Map(), {
      now: 1000,
      force: true,
    })
    const checkpoint = new Map([['BUG-2', first.deltas[0]!.nextFiles]])
    await writeFile(file, 'second\n')
    const settling = await scanDirectorySource(source, first.observations, checkpoint, { now: 2000 })
    assert.equal(settling.deltas.length, 0)

    const stable = await scanDirectorySource(source, settling.observations, checkpoint, { now: 3000 })
    assert.equal(stable.deltas.length, 1)
    assert.deepEqual(stable.deltas[0]!.changed.map((item) => item.relativePath), [
      'BUG-2/app.log',
    ])
    assert.deepEqual(stable.deltas[0]!.removed, [])
  } finally {
    await cleanup(dir)
  }
})
