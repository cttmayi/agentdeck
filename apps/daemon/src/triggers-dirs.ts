/**
 * 触发器的磁盘形状。
 *
 *   <dataDir>/triggers/<triggerId>/
 *   ├── trigger.json             结构化配置（不含正文、记录）
 *   ├── create-task.md           新建任务正文模板
 *   ├── continue-task.md         可选：延续任务正文模板
 *   └── runtime/
 *       ├── state.json           计数、上次触发、上次 run
 *       ├── records.jsonl        最近触发记录（最老在前）
 *       └── threads/<threadId>/binding.json
 *
 * 一条触发器独占一个目录。AI 可以读取、复制、修改一条触发器而无需理解整个库；
 * 坏一条也不会让其他触发器一起消失。配置、可编辑正文、运行状态分开存放，运行期
 * 状态不会被模板编辑或回滚覆盖。
 */

import { readdir, readFile, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite, ensureDir, readJsonOrNull } from '@agentdeck/store-file'
import type {
  Schedule,
  ScheduleRecord,
  TriggerBusyPolicy,
  TriggerSource,
  TriggerSourceKind,
} from './schedules.ts'

const CONFIG_FILE = 'trigger.json'
const CREATE_TASK_FILE = 'create-task.md'
const CONTINUE_TASK_FILE = 'continue-task.md'
const STATE_FILE = 'state.json'
const RECORDS_FILE = 'records.jsonl'

function assertSafeId(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error(`触发器 id 不能当目录名：${JSON.stringify(id)}`)
  }
  return id
}

export function triggersRoot(dir: string): string {
  return join(dir, 'triggers')
}

export function triggerDirPath(dir: string, id: string): string {
  return join(triggersRoot(dir), assertSafeId(id))
}

export function triggerConfigPath(dir: string, id: string): string {
  return join(triggerDirPath(dir, id), CONFIG_FILE)
}

export function triggerCreateTaskPath(dir: string, id: string): string {
  return join(triggerDirPath(dir, id), CREATE_TASK_FILE)
}

export function triggerContinueTaskPath(dir: string, id: string): string {
  return join(triggerDirPath(dir, id), CONTINUE_TASK_FILE)
}

export function triggerStatePath(dir: string, id: string): string {
  return join(triggerDirPath(dir, id), 'runtime', STATE_FILE)
}

export function triggerRecordsPath(dir: string, id: string): string {
  return join(triggerDirPath(dir, id), 'runtime', RECORDS_FILE)
}

export function triggerBindingPath(dir: string, id: string, threadId = 'default'): string {
  return join(
    triggerDirPath(dir, id),
    'runtime',
    'threads',
    assertSafeId(threadId),
    'binding.json',
  )
}

interface TriggerFileV2 {
  schemaVersion: 2
  id: string
  workspaceId: string
  name: string
  enabled: boolean
  kind: TriggerSourceKind
  source: TriggerSource
  rule: {
    correlationKey: string
    whenBusy: TriggerBusyPolicy
    titleTemplate: string | null
  }
  executor: { type: Schedule['executorType']; id: string }
  continuation: {
    mode: Schedule['resumeMode']
    createTemplate: typeof CREATE_TASK_FILE
    continueTemplate: typeof CONTINUE_TASK_FILE | null
  }
  workDir: string | null
  createdAt: number
  updatedAt: number
}

interface TriggerStateFile {
  triggerCount: number
  lastRunId: string | null
  lastTriggerAt: number | null
  sourceState?: NonNullable<Schedule['runtimeState']>
}

function defaultCorrelationKeyFor(kind: TriggerSourceKind): string {
  if (kind === 'directory') return '{{relativeDirectory}}'
  if (kind === 'webhook') return '{{event.deliveryId}}'
  if (kind === 'script') return '{{correlationKey}}'
  return 'schedule'
}

function toTriggerFile(schedule: Schedule): TriggerFileV2 {
  const source: TriggerSource = schedule.source ?? { kind: 'schedule', cron: schedule.cron }
  return {
    schemaVersion: 2,
    id: schedule.id,
    workspaceId: schedule.workspaceId,
    name: schedule.name,
    enabled: schedule.enabled,
    kind: source.kind,
    source,
    rule: {
      correlationKey: schedule.correlationKey ?? defaultCorrelationKeyFor(source.kind),
      whenBusy: schedule.whenBusy ?? (source.kind === 'schedule' ? 'skip' : 'queue'),
      titleTemplate: schedule.titleTemplate ?? null,
    },
    executor: { type: schedule.executorType, id: schedule.executorId },
    continuation: {
      mode: schedule.resumeMode,
      createTemplate: CREATE_TASK_FILE,
      continueTemplate:
        typeof schedule.continueTaskText === 'string' && schedule.continueTaskText.trim() !== ''
          ? CONTINUE_TASK_FILE
          : null,
    },
    workDir: schedule.workDir,
    createdAt: schedule.createdAt,
    updatedAt: schedule.updatedAt,
  }
}

function toStateFile(schedule: Schedule): TriggerStateFile {
  return {
    triggerCount: schedule.triggerCount,
    lastRunId: schedule.lastRunId,
    lastTriggerAt: schedule.lastTriggerAt,
    ...(schedule.runtimeState ? { sourceState: schedule.runtimeState } : {}),
  }
}

function recordsToDisk(records: readonly ScheduleRecord[] | undefined): string {
  const lines = [...(records ?? [])].reverse().map((record) => JSON.stringify(record))
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}

/**
 * 写一条触发器的完整目录。顺序上最后写 `trigger.json`，它是目录完整性的标记。
 * 清理一条损坏触发器时可以直接删除整个目录。
 */
export async function writeTriggerDir(dir: string, schedule: Schedule): Promise<void> {
  const id = assertSafeId(schedule.id)
  const root = triggerDirPath(dir, id)
  await ensureDir(join(root, 'runtime'))
  await atomicWrite(triggerCreateTaskPath(dir, id), schedule.taskText)
  const continueText = schedule.continueTaskText
  if (typeof continueText === 'string' && continueText.trim() !== '') {
    await atomicWrite(triggerContinueTaskPath(dir, id), continueText)
  } else {
    await rm(triggerContinueTaskPath(dir, id), { force: true })
  }
  await atomicWrite(triggerStatePath(dir, id), `${JSON.stringify(toStateFile(schedule), null, 2)}\n`)
  await atomicWrite(triggerRecordsPath(dir, id), recordsToDisk(schedule.records))
  await atomicWrite(triggerConfigPath(dir, id), `${JSON.stringify(toTriggerFile(schedule), null, 2)}\n`)
}

/**
 * 只写运行状态与记录。触发时不重写 `trigger.json` 和任务模板，避免运行记录更新
 * 覆盖使用者或 AI 直接编辑的文件。
 */
export async function writeTriggerStateDir(dir: string, schedule: Schedule): Promise<void> {
  const id = assertSafeId(schedule.id)
  await ensureDir(join(triggerDirPath(dir, id), 'runtime'))
  await atomicWrite(triggerStatePath(dir, id), `${JSON.stringify(toStateFile(schedule), null, 2)}\n`)
  await atomicWrite(triggerRecordsPath(dir, id), recordsToDisk(schedule.records))
}

/** 只更新配置里的工作目录；保留磁盘上其它字段与模板，避免运行期覆盖人工编辑。 */
export async function writeTriggerWorkDir(
  dir: string,
  id: string,
  workDir: string,
  updatedAt: number,
): Promise<void> {
  const safeId = assertSafeId(id)
  const path = triggerConfigPath(dir, safeId)
  const raw = await readJsonOrNull<unknown>(path)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${safeId}/${CONFIG_FILE} 读不出来，无法写入工作目录`)
  }
  await atomicWrite(
    path,
    `${JSON.stringify({ ...(raw as Record<string, unknown>), workDir, updatedAt }, null, 2)}\n`,
  )
}

export async function removeTriggerDir(dir: string, id: string): Promise<void> {
  await rm(triggerDirPath(dir, id), { recursive: true, force: true })
}

export interface TriggerThreadBinding {
  taskId: string
  updatedAt: number
}

export async function readTriggerBinding(
  dir: string,
  id: string,
  threadId = 'default',
): Promise<TriggerThreadBinding | null> {
  const raw = await readJsonOrNull<unknown>(triggerBindingPath(dir, id, threadId))
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value['taskId'] !== 'string' || value['taskId'] === '') return null
  return {
    taskId: value['taskId'],
    updatedAt: typeof value['updatedAt'] === 'number' ? value['updatedAt'] : 0,
  }
}

export async function writeTriggerBinding(
  dir: string,
  id: string,
  taskId: string,
  updatedAt: number,
  threadId = 'default',
): Promise<void> {
  const path = triggerBindingPath(dir, id, threadId)
  await ensureDir(join(path, '..'))
  await atomicWrite(path, `${JSON.stringify({ taskId, updatedAt }, null, 2)}\n`)
}

function stringField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key]
  return typeof field === 'string' ? field : null
}

function numberField(value: Record<string, unknown>, key: string, fallback: number): number {
  const field = value[key]
  return typeof field === 'number' && Number.isFinite(field) ? field : fallback
}

function nullableNumberField(value: Record<string, unknown>, key: string): number | null {
  const field = value[key]
  return typeof field === 'number' && Number.isFinite(field) ? field : null
}

function stringArrayField(value: Record<string, unknown>, key: string): string[] | null {
  const field = value[key]
  if (!Array.isArray(field) || field.some((item) => typeof item !== 'string')) return null
  return field as string[]
}

function parseSource(raw: Record<string, unknown>, id: string): TriggerSource | { error: string } {
  const kind = raw['kind']
  if (kind !== 'schedule' && kind !== 'directory' && kind !== 'webhook' && kind !== 'script') {
    return { error: `${id}/${CONFIG_FILE} 的 source.kind 不支持：${String(kind)}` }
  }
  if (kind === 'schedule') {
    const cron = stringField(raw, 'cron')
    if (cron === null || cron.trim() === '') return { error: `${id}/${CONFIG_FILE} 缺少 schedule.cron` }
    return { kind, cron }
  }
  if (kind === 'directory') {
    const root = stringField(raw, 'root')?.trim()
    const include = stringArrayField(raw, 'include')
    const groupBy = raw['groupBy'] === 'file' ? 'file' : 'top-directory'
    const settleMs = numberField(raw, 'settleMs', 2000)
    const pollMs = numberField(raw, 'pollMs', 5000)
    if (!root || include === null || include.length === 0) {
      return { error: `${id}/${CONFIG_FILE} 的 directory 来源缺 root 或 include` }
    }
    return { kind, root, include, groupBy, settleMs, pollMs }
  }
  if (kind === 'webhook') {
    const eventHeader = stringField(raw, 'eventHeader')?.trim()
    const deliveryHeader = stringField(raw, 'deliveryHeader')?.trim()
    const signatureHeader = stringField(raw, 'signatureHeader')?.trim()
    const secretEnv =
      raw['secretEnv'] === null || raw['secretEnv'] === undefined
        ? null
        : stringField(raw, 'secretEnv')
    if (!eventHeader || !deliveryHeader || !signatureHeader) {
      return { error: `${id}/${CONFIG_FILE} 的 webhook 来源缺少请求头配置` }
    }
    return {
      kind,
      eventHeader,
      deliveryHeader,
      signatureHeader,
      secretEnv: secretEnv?.trim() || null,
    }
  }
  const command = stringField(raw, 'command')?.trim()
  const args = stringArrayField(raw, 'args') ?? []
  const cron = stringField(raw, 'cron')?.trim()
  const timeoutMs = numberField(raw, 'timeoutMs', 30_000)
  const cwd =
    raw['cwd'] === null || raw['cwd'] === undefined ? null : stringField(raw, 'cwd')
  if (!command || !cron) return { error: `${id}/${CONFIG_FILE} 的 script 来源缺 command 或 cron` }
  return { kind, command, args, cron, timeoutMs, cwd }
}

function parseResumeMode(value: unknown): Schedule['resumeMode'] | null {
  if (value === 'resume') return 'resume'
  if (value === 'fresh' || value === 'fresh-same-dir') return 'fresh'
  return null
}

function parseTriggerFile(raw: unknown, id: string): Schedule | { error: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: `${id}/${CONFIG_FILE} 不是对象` }
  }
  const value = raw as Record<string, unknown>
  const source = value['source']
  const executor = value['executor']
  const continuation = value['continuation']
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    return { error: `${id}/${CONFIG_FILE} 缺少 source` }
  }
  if (executor === null || typeof executor !== 'object' || Array.isArray(executor)) {
    return { error: `${id}/${CONFIG_FILE} 缺少 executor` }
  }
  if (continuation === null || typeof continuation !== 'object' || Array.isArray(continuation)) {
    return { error: `${id}/${CONFIG_FILE} 缺少 continuation` }
  }
  const src = source as Record<string, unknown>
  const exe = executor as Record<string, unknown>
  const cont = continuation as Record<string, unknown>
  const parsedSource = parseSource(src, id)
  if ('error' in parsedSource) return parsedSource
  if (value['kind'] !== parsedSource.kind) {
    return {
      error: `${id}/${CONFIG_FILE} 的 kind（${String(value['kind'])}）与 source.kind（${parsedSource.kind}）不一致`,
    }
  }
  const createTemplate = stringField(cont, 'createTemplate')
  const continueTemplate =
    cont['continueTemplate'] === null ? null : stringField(cont, 'continueTemplate')
  const executorType = stringField(exe, 'type')
  const executorId = stringField(exe, 'id')
  const resumeMode = parseResumeMode(cont['mode'])
  const workspaceId = stringField(value, 'workspaceId')
  const name = stringField(value, 'name')
  if (executorType === null || executorId === null || resumeMode === null) {
    return { error: `${id}/${CONFIG_FILE} 缺少执行者或延续配置` }
  }
  if (createTemplate !== CREATE_TASK_FILE) {
    return { error: `${id}/${CONFIG_FILE} 的 createTemplate 必须是 ${CREATE_TASK_FILE}` }
  }
  if (continueTemplate !== null && continueTemplate !== CONTINUE_TASK_FILE) {
    return { error: `${id}/${CONFIG_FILE} 的 continueTemplate 只能是 ${CONTINUE_TASK_FILE} 或 null` }
  }
  if (executorType !== 'agent' && executorType !== 'group' && executorType !== 'workflow') {
    return { error: `${id}/${CONFIG_FILE} 的 executor.type 不合法` }
  }
  if (resumeMode === null) {
    return { error: `${id}/${CONFIG_FILE} 的 continuation.mode 不合法` }
  }
  if (workspaceId === null || name === null) {
    return { error: `${id}/${CONFIG_FILE} 缺少 workspaceId 或 name` }
  }
  const rawRule = value['rule']
  const rule =
    rawRule !== null && typeof rawRule === 'object' && !Array.isArray(rawRule)
      ? (rawRule as Record<string, unknown>)
      : {}
  const correlationKey =
    stringField(rule, 'correlationKey')?.trim() || defaultCorrelationKeyFor(parsedSource.kind)
  const rawWhenBusy = stringField(rule, 'whenBusy')
  const whenBusy: TriggerBusyPolicy =
    rawWhenBusy === 'skip' || rawWhenBusy === 'queue'
      ? rawWhenBusy
      : parsedSource.kind === 'schedule'
        ? 'skip'
        : 'queue'
  const titleTemplate =
    rule['titleTemplate'] === null
      ? null
      : stringField(rule, 'titleTemplate')
  return {
    id,
    workspaceId: workspaceId as Schedule['workspaceId'],
    name,
    enabled: value['enabled'] === true,
    cron: parsedSource.kind === 'schedule' ? parsedSource.cron : '',
    executorType,
    executorId,
    taskText: '',
    workDir: stringField(value, 'workDir'),
    resumeMode,
    createdAt: numberField(value, 'createdAt', 0),
    updatedAt: numberField(value, 'updatedAt', 0),
    triggerCount: 0,
    lastRunId: null,
    lastTriggerAt: null,
    records: [],
    source: parsedSource,
    correlationKey,
    whenBusy,
    titleTemplate,
  }
}

function parseRecords(raw: string, id: string, errors: string[]): ScheduleRecord[] {
  const records: ScheduleRecord[] = []
  for (const line of raw.split('\n')) {
    const text = line.trim()
    if (text === '') continue
    try {
      records.push(JSON.parse(text) as ScheduleRecord)
    } catch {
      errors.push(`${id}：${RECORDS_FILE} 里有一行读不出来（已跳过）`)
    }
  }
  records.reverse()
  return records
}

async function readTriggerDir(
  dir: string,
  id: string,
): Promise<{ schedule: Schedule; errors: string[] } | { error: string } | null> {
  let raw: unknown
  try {
    raw = await readJsonOrNull<unknown>(triggerConfigPath(dir, id))
    if (raw === null) return null
  } catch (err) {
    return { error: `${id}/${CONFIG_FILE} 读不出来：${String(err)}` }
  }

  const parsed = parseTriggerFile(raw, id)
  if ('error' in parsed) return parsed
  const schedule = parsed
  const errors: string[] = []

  try {
    schedule.taskText = await readFile(triggerCreateTaskPath(dir, id), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { error: `${id}/${CREATE_TASK_FILE} 读不出来：${String(err)}` }
    }
    errors.push(`${schedule.name}：缺 ${CREATE_TASK_FILE}（任务正文丢了，这条现在跑起来是空的）`)
  }

  const rawValue = raw as Record<string, unknown>
  const continuation = rawValue['continuation'] as Record<string, unknown>
  if (continuation['continueTemplate'] === CONTINUE_TASK_FILE) {
    try {
      schedule.continueTaskText = await readFile(triggerContinueTaskPath(dir, id), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        errors.push(`${schedule.name}：缺 ${CONTINUE_TASK_FILE}（延续任务时会改用新建模板）`)
      } else {
        return { error: `${id}/${CONTINUE_TASK_FILE} 读不出来：${String(err)}` }
      }
    }
  }

  try {
    const rawState = await readJsonOrNull<Record<string, unknown>>(triggerStatePath(dir, id))
    if (rawState !== null) {
      schedule.triggerCount = numberField(rawState, 'triggerCount', 0)
      schedule.lastRunId = stringField(rawState, 'lastRunId') as Schedule['lastRunId']
      schedule.lastTriggerAt = nullableNumberField(rawState, 'lastTriggerAt')
      const sourceState = rawState['sourceState']
      if (
        sourceState !== null &&
        typeof sourceState === 'object' &&
        !Array.isArray(sourceState)
      ) {
        schedule.runtimeState = sourceState as NonNullable<Schedule['runtimeState']>
      }
    }
  } catch (err) {
    errors.push(`${schedule.name}：${STATE_FILE} 读不出来：${String(err)}`)
  }

  try {
    const rawRecords = await readFile(triggerRecordsPath(dir, id), 'utf8')
    schedule.records = parseRecords(rawRecords, id, errors)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      errors.push(`${schedule.name}：${RECORDS_FILE} 读不出来：${String(err)}`)
    }
  }

  return { schedule, errors }
}

export async function listTriggerDirs(
  dir: string,
): Promise<{ schedules: Schedule[]; errors: string[] }> {
  let ids: string[]
  try {
    ids = await readdir(triggersRoot(dir))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { schedules: [], errors: [] }
    return { schedules: [], errors: [`${triggersRoot(dir)} 读不出来：${String(err)}`] }
  }
  const schedules: Schedule[] = []
  const errors: string[] = []
  for (const id of ids) {
    if (id.startsWith('.')) continue
    try {
      const entry = await readTriggerDir(dir, id)
      if (entry === null) continue
      if ('error' in entry) {
        errors.push(entry.error)
        continue
      }
      schedules.push(entry.schedule)
      errors.push(...entry.errors)
    } catch (err) {
      errors.push(`${id}：${String(err)}`)
    }
  }
  schedules.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  return { schedules, errors }
}

/* ══════════════════════════════════════════════════════════════════
 * 旧存储迁移：schedules.json 与 schedules/<id>/ → triggers/<id>/
 * ══════════════════════════════════════════════════════════════════ */

export function legacySchedulesPath(dir: string): string {
  return join(dir, 'schedules.json')
}

export function legacySchedulesRoot(dir: string): string {
  return join(dir, 'schedules')
}

interface MigrationResult {
  migrated: number
  skipped: number
  errors: string[]
}

function mergeMigration(
  first: MigrationResult | null,
  second: MigrationResult | null,
): MigrationResult | null {
  if (first === null && second === null) return null
  return {
    migrated: (first?.migrated ?? 0) + (second?.migrated ?? 0),
    skipped: (first?.skipped ?? 0) + (second?.skipped ?? 0),
    errors: [...(first?.errors ?? []), ...(second?.errors ?? [])],
  }
}

async function migrateLegacyScheduleFile(dir: string): Promise<MigrationResult | null> {
  const path = legacySchedulesPath(dir)
  let list: Schedule[]
  try {
    const raw = await readFile(path, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return { migrated: 0, skipped: 0, errors: [`${path} 里不是数组，原样留着没动`] }
    }
    list = parsed as Schedule[]
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    return { migrated: 0, skipped: 0, errors: [`${path} 读不出来（原样留着没动）：${String(err)}`] }
  }

  const result: MigrationResult = { migrated: 0, skipped: 0, errors: [] }
  for (const schedule of list) {
    if (
      typeof schedule !== 'object' ||
      schedule === null ||
      typeof schedule.id !== 'string' ||
      schedule.id === '' ||
      typeof schedule.cron !== 'string' ||
      typeof schedule.taskText !== 'string'
    ) {
      result.errors.push('schedules.json 里有一条形状不对（缺 id/cron/taskText），跳过')
      continue
    }
    const existing = await readJsonOrNull<unknown>(triggerConfigPath(dir, schedule.id))
    if (existing !== null) {
      result.skipped += 1
      continue
    }
    try {
      await writeTriggerDir(dir, { ...schedule, records: schedule.records ?? [] })
      result.migrated += 1
    } catch (err) {
      result.errors.push(`定时任务 ${schedule.id} 落盘失败：${String(err)}`)
    }
  }

  if (result.errors.length === 0 || result.migrated > 0) {
    const back = await listTriggerDirs(dir)
    const safe = back.errors.length === 0 && back.schedules.length >= result.migrated
    if (safe) {
      await rm(path, { force: true }).catch((err) => {
        result.errors.push(`老文件删除失败（不影响已迁数据）：${String(err)}`)
      })
    } else {
      result.errors.push(
        `${path} 回读核对没通过（新存储 ${back.schedules.length} 条 < 迁入 ${result.migrated} 条），老文件原样留着`,
      )
    }
  }
  return result
}

function parseLegacySchedule(raw: unknown, id: string): Schedule | { error: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: `旧定时任务 ${id}/schedule.json 不是对象` }
  }
  const value = raw as Record<string, unknown>
  const cron = stringField(value, 'cron')
  const executorType = stringField(value, 'executorType')
  const executorId = stringField(value, 'executorId')
  const resumeMode = parseResumeMode(value['resumeMode'])
  const workspaceId = stringField(value, 'workspaceId')
  const name = stringField(value, 'name')
  if (
    cron === null ||
    executorId === null ||
    workspaceId === null ||
    name === null ||
    (executorType !== 'agent' && executorType !== 'group' && executorType !== 'workflow') ||
    resumeMode === null
  ) {
    return { error: `旧定时任务 ${id}/schedule.json 缺少必需字段` }
  }
  return {
    id,
    workspaceId: workspaceId as Schedule['workspaceId'],
    name,
    enabled: value['enabled'] === true,
    cron,
    executorType,
    executorId,
    taskText: '',
    workDir: stringField(value, 'workDir'),
    resumeMode,
    createdAt: numberField(value, 'createdAt', 0),
    updatedAt: numberField(value, 'updatedAt', 0),
    triggerCount: numberField(value, 'triggerCount', 0),
    lastRunId: stringField(value, 'lastRunId') as Schedule['lastRunId'],
    lastTriggerAt: nullableNumberField(value, 'lastTriggerAt'),
    records: [],
  }
}

async function migrateLegacyScheduleDirs(dir: string): Promise<MigrationResult | null> {
  const root = legacySchedulesRoot(dir)
  let ids: string[]
  try {
    ids = await readdir(root)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    return { migrated: 0, skipped: 0, errors: [`${root} 读不出来：${String(err)}`] }
  }
  const entries = ids.filter((id) => !id.startsWith('.'))
  if (entries.length === 0) return null

  const result: MigrationResult = { migrated: 0, skipped: 0, errors: [] }
  for (const id of entries) {
    try {
      const oldDir = join(root, id)
      const raw = await readJsonOrNull<unknown>(join(oldDir, 'schedule.json'))
      if (raw === null) continue
      const parsed = parseLegacySchedule(raw, id)
      if ('error' in parsed) {
        result.errors.push(parsed.error)
        continue
      }
      const existing = await readJsonOrNull<unknown>(triggerConfigPath(dir, id))
      if (existing !== null) {
        result.skipped += 1
        continue
      }
      const schedule = parsed
      schedule.taskText = await readFile(join(oldDir, 'task.md'), 'utf8').catch(() => '')
      const rawRecords = await readFile(join(oldDir, 'records.jsonl'), 'utf8').catch(() => '')
      const recordErrors: string[] = []
      schedule.records = parseRecords(rawRecords, id, recordErrors)
      result.errors.push(...recordErrors)
      await writeTriggerDir(dir, schedule)
      const check = await readTriggerDir(dir, id)
      if (check === null || 'error' in check || check.schedule.id !== id) {
        result.errors.push(`定时任务 ${id} 迁移后回读核对失败，旧目录保留`)
        await rm(triggerDirPath(dir, id), { recursive: true, force: true }).catch(() => undefined)
        continue
      }
      await rm(oldDir, { recursive: true, force: true })
      result.migrated += 1
    } catch (err) {
      result.errors.push(`旧定时任务 ${id} 迁移失败：${String(err)}`)
    }
  }
  if (result.migrated > 0) await rmdir(root).catch(() => undefined)
  return result
}

export async function migrateLegacySchedules(dir: string): Promise<MigrationResult | null> {
  const fromFile = await migrateLegacyScheduleFile(dir)
  const fromDirs = await migrateLegacyScheduleDirs(dir)
  return mergeMigration(fromFile, fromDirs)
}
