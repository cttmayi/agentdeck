import { createHash } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite, ensureDir, readJsonOrNull } from '@agentdeck/store-file'
import { triggerDirPath } from './triggers-dirs.ts'
import type { TriggerEvent } from './trigger-model.ts'

export interface TriggerThreadBinding {
  taskId: string
  correlationKey?: string
  lastRunId?: string | null
  closedAt?: number | null
  updatedAt: number
}

export interface TriggerThreadCheckpoint {
  correlationKey: string
  files: Record<string, string>
  processedEventIds: string[]
  updatedAt: number
}

export interface PendingTriggerEvent extends TriggerEvent {
  queuedAt: number
  attempts: number
  submittedRunId?: string
  submittedWorkflowRunId?: string
  nextAttemptAt?: number
  lastError?: string
}

function safeThreadId(threadId: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(threadId)) {
    throw new Error(`线程 id 不能当目录名：${JSON.stringify(threadId)}`)
  }
  return threadId
}

function threadDir(dir: string, triggerId: string, threadId: string): string {
  return join(
    triggerDirPath(dir, triggerId),
    'runtime',
    'threads',
    safeThreadId(threadId),
  )
}

export function pendingEventsDir(dir: string, triggerId: string): string {
  return join(triggerDirPath(dir, triggerId), 'runtime', 'pending')
}

export async function readThreadBinding(
  dir: string,
  triggerId: string,
  threadId: string,
): Promise<TriggerThreadBinding | null> {
  const raw = await readJsonOrNull<unknown>(
    join(threadDir(dir, triggerId, threadId), 'binding.json'),
  )
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value['taskId'] !== 'string' || value['taskId'] === '') return null
  const binding: TriggerThreadBinding = {
    taskId: value['taskId'],
    lastRunId: typeof value['lastRunId'] === 'string' ? value['lastRunId'] : null,
    closedAt: typeof value['closedAt'] === 'number' ? value['closedAt'] : null,
    updatedAt: typeof value['updatedAt'] === 'number' ? value['updatedAt'] : 0,
  }
  if (typeof value['correlationKey'] === 'string') {
    binding.correlationKey = value['correlationKey']
  }
  return binding
}

export async function writeThreadBinding(
  dir: string,
  triggerId: string,
  threadId: string,
  binding: TriggerThreadBinding,
): Promise<void> {
  const target = join(threadDir(dir, triggerId, threadId), 'binding.json')
  await ensureDir(join(target, '..'))
  await atomicWrite(target, `${JSON.stringify(binding, null, 2)}\n`)
}

export async function readThreadCheckpoint(
  dir: string,
  triggerId: string,
  threadId: string,
  correlationKey: string,
): Promise<TriggerThreadCheckpoint> {
  const raw = await readJsonOrNull<unknown>(
    join(threadDir(dir, triggerId, threadId), 'checkpoint.json'),
  )
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { correlationKey, files: {}, processedEventIds: [], updatedAt: 0 }
  }
  const value = raw as Record<string, unknown>
  const files: Record<string, string> = {}
  if (value['files'] !== null && typeof value['files'] === 'object' && !Array.isArray(value['files'])) {
    for (const [path, fingerprint] of Object.entries(value['files'] as Record<string, unknown>)) {
      if (typeof fingerprint === 'string') files[path] = fingerprint
    }
  }
  return {
    correlationKey:
      typeof value['correlationKey'] === 'string' ? value['correlationKey'] : correlationKey,
    files,
    processedEventIds: Array.isArray(value['processedEventIds'])
      ? value['processedEventIds'].filter((item): item is string => typeof item === 'string')
      : [],
    updatedAt: typeof value['updatedAt'] === 'number' ? value['updatedAt'] : 0,
  }
}

export async function writeThreadCheckpoint(
  dir: string,
  triggerId: string,
  threadId: string,
  checkpoint: TriggerThreadCheckpoint,
): Promise<void> {
  const target = join(threadDir(dir, triggerId, threadId), 'checkpoint.json')
  await ensureDir(join(target, '..'))
  await atomicWrite(target, `${JSON.stringify(checkpoint, null, 2)}\n`)
}

export async function listThreadCheckpoints(
  dir: string,
  triggerId: string,
): Promise<Map<string, { threadId: string; checkpoint: TriggerThreadCheckpoint }>> {
  const root = join(triggerDirPath(dir, triggerId), 'runtime', 'threads')
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw error
  }
  const checkpoints = new Map<string, { threadId: string; checkpoint: TriggerThreadCheckpoint }>()
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9_-]{1,64}$/.test(entry.name)) continue
    const checkpoint = await readThreadCheckpoint(dir, triggerId, entry.name, '')
    if (checkpoint.correlationKey === '' || checkpoint.updatedAt === 0) continue
    checkpoints.set(checkpoint.correlationKey, { threadId: entry.name, checkpoint })
  }
  return checkpoints
}

function pendingFileName(eventId: string): string {
  return `${createHash('sha256').update(eventId).digest('hex').slice(0, 32)}.json`
}

export function pendingEventPath(dir: string, triggerId: string, eventId: string): string {
  return join(pendingEventsDir(dir, triggerId), pendingFileName(eventId))
}

export async function pendingEventExists(
  dir: string,
  triggerId: string,
  eventId: string,
): Promise<boolean> {
  try {
    await readFile(pendingEventPath(dir, triggerId, eventId), 'utf8')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function savePendingEvent(
  dir: string,
  triggerId: string,
  event: PendingTriggerEvent,
): Promise<void> {
  const root = pendingEventsDir(dir, triggerId)
  await ensureDir(root)
  await atomicWrite(pendingEventPath(dir, triggerId, event.id), `${JSON.stringify(event, null, 2)}\n`)
}

export async function removePendingEvent(
  dir: string,
  triggerId: string,
  eventId: string,
): Promise<void> {
  await rm(pendingEventPath(dir, triggerId, eventId), { force: true })
}

export async function listPendingEvents(
  dir: string,
  triggerId: string,
): Promise<{ events: PendingTriggerEvent[]; errors: string[] }> {
  let names: string[]
  try {
    names = await readdir(pendingEventsDir(dir, triggerId))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { events: [], errors: [] }
    return { events: [], errors: [String(error)] }
  }
  const events: PendingTriggerEvent[] = []
  const errors: string[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const path = join(pendingEventsDir(dir, triggerId), name)
    try {
      const raw = JSON.parse(await readFile(path, 'utf8')) as unknown
      if (
        raw === null ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        typeof (raw as Record<string, unknown>)['id'] !== 'string' ||
        typeof (raw as Record<string, unknown>)['type'] !== 'string'
      ) {
        errors.push(`${name} 不是合法的待处理事件`)
        continue
      }
      events.push(raw as PendingTriggerEvent)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      errors.push(`${name} 读不出来：${String(error)}`)
    }
  }
  events.sort((a, b) => a.queuedAt - b.queuedAt || a.id.localeCompare(b.id))
  return { events, errors }
}
