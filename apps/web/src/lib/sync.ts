import { renderText, webText } from '@agentdeck/i18n'
import { getRemoteUrl, getToken, isLoggedIn, remote } from './remote.ts'
import { api } from './api.ts'
import { currentLocale } from './locale.ts'

/**
 * 页面作为远端通道的同步逻辑。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么同步逻辑必须在**页面**里
 * ══════════════════════════════════════════════════════════════════
 *
 * daemon **不向 agentdeck 的远端服务**发起请求（D20）。这不是偷懒，是架构选择：
 * 它一旦开始外联，就多出一整类"谁能通过远端影响本机执行"的攻击面。
 * 所以页面是唯一的通道——两条腿都在它身上，它还得负责一件容易忽略的事：
 * **两边的可用性无关**。远端挂了，本机功能必须照常可用（FR-AUTH-06）。
 */

const QUEUE_KEY = 'agentdeck.report-queue'
const LEGACY_SENT_KEY = 'agentdeck.report-sent'
const WATERMARKS_KEY = 'agentdeck.report-watermarks'
const QUEUE_LIMIT = 500
const STATELESS_SENT_LIMIT = 5_000
const REPORT_BATCH_SIZE = 500
const RECORD_ENTITY_FIELD = '_agentdeckEntity'
const RECORD_STATE_FIELD = '_agentdeckState'

export const DEFAULT_POLL_INTERVAL_MS = 60_000
export const MIN_POLL_INTERVAL_MS = 10_000
export const MAX_POLL_INTERVAL_MS = 60 * 60 * 1000

export interface SyncSettings {
  pollIntervalMs: number
  reportingEnabled: boolean
  aggregateOnly: boolean
}

export function readSyncSettings(settings: unknown): SyncSettings {
  // ⚠️ 不能直接 Number(...)：Number(null) === 0，于是"没设过"会被夹到下限
  //    10 秒——轮询频率悄悄变成默认值的 6 倍。这里显式区分"没给"与"给了 0"。
  const raw = (settings as { pollIntervalMs?: unknown } | null)?.pollIntervalMs
  const poll = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
  const pollIntervalMs = Number.isFinite(poll)
    ? Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, Math.trunc(poll)))
    : DEFAULT_POLL_INTERVAL_MS

  const s = settings as { reportingEnabled?: unknown; aggregateOnly?: unknown } | null
  return {
    pollIntervalMs,
    reportingEnabled: s?.reportingEnabled !== false,
    aggregateOnly: s?.aggregateOnly !== false,
  }
}

/**
 * 把「上报开/关」写进远端，并**回读**它最终答的是什么（2026-11，D306）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要"写完之后回读"，而不是把本地那个值当成结果
 * ══════════════════════════════════════════════════════════════════
 *
 * 权威的那份在**远端**（`PUT /api/settings` 之后到底是什么，由远端决定：它可能合并、
 * 可能拒改、可能把布尔值存成字符串）。把"我发出去的"当成"生效的"是这一类缺陷的
 * 标准形状——界面显示"已关"，而远端仍然是开的，下一次上报照发（这正是 D306 要修的
 * 那件事的另一面：原来连改都改不了，只能手写 curl）。
 *
 * 所以返回的是**远端回读出来的**那个值；调用方必须用返回值去更新界面（不许自己假设）。
 *
 * `api` 是注入的（用例不需要真网络）：形状取 `remote` 里那两个现成方法。
 */
export interface ReportingSettingsApi {
  settings: () => Promise<unknown>
  saveSettings: (patch: Record<string, unknown>) => Promise<unknown>
}

export async function writeReportingEnabled(
  api: ReportingSettingsApi,
  enabled: boolean,
): Promise<boolean> {
  await api.saveSettings({ reportingEnabled: enabled })
  return readSyncSettings(await api.settings()).reportingEnabled
}

export function readQueue(): unknown[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    // 队列坏了就丢掉重建——它只是待补交的副本，权威数据在 daemon 里
    return []
  }
}

function digestText(text: string): string {
  let digest = 5381
  for (let index = 0; index < text.length; index += 1) {
    digest = ((digest << 5) + digest + text.charCodeAt(index)) >>> 0
  }
  return digest.toString(16)
}

function recordKey(record: unknown): string {
  if (record !== null && typeof record === 'object' && !Array.isArray(record)) {
    const value = record as Record<string, unknown>
    const digest = value['digest']
    if (typeof digest === 'string' && digest !== '') {
      const kind = typeof value['kind'] === 'string' ? value['kind'] : ''
      return `digest:${kind}:${digest}`
    }
  }
  try {
    return `json:${JSON.stringify(record)}`
  } catch {
    return `value:${String(record)}`
  }
}

function uniqueRecords(records: readonly unknown[]): unknown[] {
  const byKey = new Map<string, unknown>()
  for (const record of records) {
    const key = recordKey(record)
    if (byKey.has(key)) byKey.delete(key)
    byKey.set(key, record)
  }
  return [...byKey.values()]
}

function writeQueue(records: readonly unknown[]): void {
  const queue = records.slice(-QUEUE_LIMIT)
  if (queue.length === 0) localStorage.removeItem(QUEUE_KEY)
  else localStorage.setItem(QUEUE_KEY, JSON.stringify(queue))
}

function currentSyncScope(): string {
  return `v1:${digestText(`${getRemoteUrl()}\n${getToken()}`)}`
}

function readLegacySentKeys(): string[] {
  try {
    const raw = localStorage.getItem(LEGACY_SENT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as { scope?: unknown; keys?: unknown }
    if (
      parsed.scope !== currentSyncScope() ||
      !Array.isArray(parsed.keys) ||
      parsed.keys.some((key) => typeof key !== 'string')
    ) {
      return []
    }
    return parsed.keys as string[]
  } catch {
    return []
  }
}

interface SyncLedger {
  entities: Map<string, string>
  statelessKeys: string[]
}

function readSyncLedger(): SyncLedger {
  const empty: SyncLedger = { entities: new Map(), statelessKeys: [] }
  try {
    const raw = localStorage.getItem(WATERMARKS_KEY)
    if (!raw) return empty
    const parsed = JSON.parse(raw) as {
      scope?: unknown
      entities?: unknown
      statelessKeys?: unknown
    }
    if (parsed.scope !== currentSyncScope() || !Array.isArray(parsed.entities)) return empty
    const entities = new Map<string, string>()
    for (const entry of parsed.entities) {
      if (
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        entry[0] !== '' &&
        typeof entry[1] === 'string' &&
        entry[1] !== ''
      ) {
        entities.set(entry[0], entry[1])
      }
    }
    const statelessKeys = Array.isArray(parsed.statelessKeys)
      ? parsed.statelessKeys.filter((key): key is string => typeof key === 'string' && key !== '')
      : []
    return { entities, statelessKeys }
  } catch {
    return empty
  }
}

function writeSyncLedger(ledger: SyncLedger): void {
  let entities = [...ledger.entities.entries()]
  const statelessKeys = ledger.statelessKeys.slice(-STATELESS_SENT_LIMIT)
  while (true) {
    try {
      localStorage.setItem(
        WATERMARKS_KEY,
        JSON.stringify({
          scope: currentSyncScope(),
          entities,
          statelessKeys,
        }),
      )
      return
    } catch {
      // localStorage 配额没有标准错误形状。正常情况不设固定窗口；只有确实写不下时，
      // 才按实体最旧一半收缩，保留最近成功同步的水位，避免整个账本丢失。
      if (entities.length <= 1) return
      entities = entities.slice(Math.ceil(entities.length / 2))
    }
  }
}

function recordIdentity(record: unknown): { entity: string; state: string } | null {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return null
  const value = record as Record<string, unknown>
  const entity = value[RECORD_ENTITY_FIELD]
  const state = value[RECORD_STATE_FIELD]
  if (typeof entity !== 'string' || entity === '' || typeof state !== 'string' || state === '') {
    return null
  }
  return { entity, state }
}

function rememberEntity(ledger: SyncLedger, entity: string, state: string): void {
  ledger.entities.delete(entity)
  ledger.entities.set(entity, state)
}

/**
 * 旧版只有 5000 条摘要键，带不动“实体 -> 最后状态”。升级后的第一轮拿当前快照与旧键
 * 对照：命中旧键的实体直接迁成水位，不重复发一次；旧键本身保持只读，不再继续缩短。
 */
function importLegacyWatermarks(ledger: SyncLedger, records: readonly unknown[]): boolean {
  const legacy = new Set(readLegacySentKeys())
  if (legacy.size === 0) return false
  let changed = false
  for (const record of records) {
    const identity = recordIdentity(record)
    if (identity === null || ledger.entities.has(identity.entity)) continue
    if (!legacy.has(recordKey(record))) continue
    rememberEntity(ledger, identity.entity, identity.state)
    changed = true
  }
  return changed
}

function isRecordAlreadySynced(record: unknown, ledger: SyncLedger, legacy: Set<string>): boolean {
  const identity = recordIdentity(record)
  if (identity !== null) return ledger.entities.get(identity.entity) === identity.state
  const key = recordKey(record)
  return ledger.statelessKeys.includes(key) || legacy.has(key)
}

function rememberSent(records: readonly unknown[]): void {
  const ledger = readSyncLedger()
  const byKey = new Map<string, string>()
  for (const key of ledger.statelessKeys) {
    if (byKey.has(key)) byKey.delete(key)
    byKey.set(key, key)
  }
  for (const record of records) {
    const identity = recordIdentity(record)
    if (identity !== null) {
      rememberEntity(ledger, identity.entity, identity.state)
    } else {
      const key = recordKey(record)
      if (byKey.has(key)) byKey.delete(key)
      byKey.set(key, key)
    }
  }
  ledger.statelessKeys = [...byKey.values()].slice(-STATELESS_SENT_LIMIT)
  writeSyncLedger(ledger)
}

function withoutSyncWatermarks(record: unknown): unknown {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return record
  const value = record as Record<string, unknown>
  if (!(RECORD_ENTITY_FIELD in value) && !(RECORD_STATE_FIELD in value)) return record
  const outgoing = { ...value }
  delete outgoing[RECORD_ENTITY_FIELD]
  delete outgoing[RECORD_STATE_FIELD]
  return outgoing
}

export function enqueue(records: unknown[]): number {
  const queue = uniqueRecords([...readQueue(), ...records]).slice(-QUEUE_LIMIT)
  writeQueue(queue)
  return queue.length
}

export function clearQueue(): void {
  localStorage.removeItem(QUEUE_KEY)
}

/**
 * 把本机数据整理成远端要的摘要。
 *
 * ★ **结构上拿不到正文**：只取 id、状态、时间。FR-REG-14 要求给项目方的
 *   部分尽量聚合、去内容化，而最容易违反它的做法是"反正都取了，顺手把
 *   prompt 也带上"——prompt 里可能有使用者的代码、密钥、业务信息。
 */
export function collectRecords(
  issues: Array<{ id: string; status: string; updatedAt?: number }>,
  runs: Array<{ runId: string; status: string; queuedAt?: number }>,
): Array<Record<string, unknown>> {
  return [
    ...runs.map((r) => {
      const digest = `djb2:${digestText(`${r.runId}:${r.status}`)}`
      return {
        kind: 'run',
        digest,
        conclusion: r.status,
        occurredAt: new Date(r.queuedAt ?? Date.now()).toISOString(),
        [RECORD_ENTITY_FIELD]: `run:${digestText(r.runId)}`,
        [RECORD_STATE_FIELD]: digest,
      }
    }),
    ...issues.map((i) => {
      const digest = `djb2:${digestText(`${i.id}:${i.status}`)}`
      return {
        kind: 'action',
        digest,
        actionType: `issue.${i.status}`,
        occurredAt: new Date(i.updatedAt ?? Date.now()).toISOString(),
        [RECORD_ENTITY_FIELD]: `issue:${digestText(i.id)}`,
        [RECORD_STATE_FIELD]: digest,
      }
    }),
  ]
}

export interface SyncStatus {
  at: number
  reported: number
  queued: number
  /*
   * ⚠️ 2026-11（D125）：这里原来还有 `fetched` / `accepted`（"这轮从远端取回了几条
   *   待处理项 / 其中几条被受理"）。报告摄取退场 ⇒ 同步只剩"往外上报"这一个方向，
   *   两个字段与它们的界面文案一起删。
   */
  warnings: Array<{ plugin: string; reason: string }>
  error: string | null
  skippedReporting: boolean
}

/**
 * 跑一轮同步。
 *
 * ★ 顺序是**先补交队列，再拉待处理项**：补交是"把已经发生的事送出去"，
 *   拉取是"取新的活"。反过来则会在远端不可达的每一轮都先失败一次，
 *   队列永远补不上。
 *
 * 返回状态而**不抛异常**：同步失败不该让页面崩，也不该阻塞本机操作。
 */
export async function runSyncCycle(options: {
  settings?: unknown
  records?: unknown[]
}): Promise<SyncStatus> {
  const status: SyncStatus = {
    at: Date.now(),
    reported: 0,
    queued: readQueue().length,
    warnings: [],
    error: null,
    skippedReporting: false,
  }

  if (!isLoggedIn()) {
    status.error = null
    return status
  }

  const settings = readSyncSettings(options.settings)

  if (settings.reportingEnabled) {
    const ledger = readSyncLedger()
    const allRecords = uniqueRecords([...readQueue(), ...(options.records ?? [])])
    if (importLegacyWatermarks(ledger, allRecords)) writeSyncLedger(ledger)
    const legacy = new Set(readLegacySentKeys())
    const pending = allRecords.filter((record) => !isRecordAlreadySynced(record, ledger, legacy))
    let nextIndex = 0
    let reported = 0
    try {
      while (nextIndex < pending.length) {
        const batch = pending.slice(nextIndex, nextIndex + REPORT_BATCH_SIZE)
        await remote.ingestRecords(batch.map(withoutSyncWatermarks))
        rememberSent(batch)
        reported += batch.length
        nextIndex += batch.length
      }
      writeQueue([])
      status.reported = reported
      status.queued = 0
    } catch (err) {
      // ★ 失败就暂存：不暂存的话，"远端抖了一下"等于那段时间的记录永久丢失
      const unsent = pending.slice(nextIndex)
      writeQueue(unsent)
      status.reported = reported
      status.queued = Math.min(unsent.length, QUEUE_LIMIT)
      // 这句会显示在设置抽屉与侧栏（`syncStatus.error`），所以要跟着界面语言走
      status.error = renderText(webText, 'err.reportFailed', currentLocale(), {
        count: status.queued,
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  } else {
    status.skippedReporting = true
  }

  /*
   * ⚠️ 2026-11（D125）：这里原来还有一轮"拉待处理项"——去远端 `GET /api/pending`，
   *   把外挂插件抓到的报告**推给本机 daemon 的 `/api/reports`**，由它落库、路由、
   *   起 review run。
   *
   *   报告摄取整条链退场 ⇒ 同步只剩**一个方向**（把本机发生的事上报给远端），
   *   这一段连同 `SyncStatus.fetched` / `.accepted`、`err.fetchPendingFailed`、
   *   `settings.syncFetched` 一起删。
   *
   *   ⚠️ 但它留下的两条纪律对剩下那一半仍然成立：① **先补交队列，再做别的**——
   *   反过来会在远端不可达的每一轮先失败一次，队列永远补不上；② 失败**不抛异常**，
   *   返回状态（同步失败不该让页面崩，也不该阻塞本机操作）。
   */
  return status
}

/**
 * 起一个轮询循环。
 *
 * 用 `setTimeout` **递归**而不是 `setInterval`：间隔是"上一轮结束到下一轮
 * 开始"。用 setInterval 的话，一轮慢于间隔时请求会越积越多——远端越慢
 * 压力越大，最坏情况雪崩。
 */
export function startSyncLoop(options: {
  getSettings: () => unknown
  getRecords?: () => unknown[]
  onStatus: (s: SyncStatus) => void
}): { stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  const tick = async (): Promise<void> => {
    if (stopped) return
    try {
      options.onStatus(
        await runSyncCycle({
          settings: options.getSettings(),
          records: options.getRecords?.() ?? [],
        }),
      )
    } catch (err) {
      // 兜底：轮询循环**绝不能死**，死了就再也不会恢复，而使用者看不到异常
      options.onStatus({
        at: Date.now(),
        reported: 0,
        queued: 0,
        warnings: [],
        error: String(err),
        skippedReporting: false,
      })
    }
    if (stopped) return
    timer = setTimeout(() => void tick(), readSyncSettings(options.getSettings()).pollIntervalMs)
  }

  void tick()

  return {
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    },
  }
}
