import { ApiError, api, readApi } from './api.ts'
import type { CommandRequest } from './command.ts'

export const APP_UPGRADE_CAPABILITY = 'app-upgrade'

export type AppUpdateStateName =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'preparing'
  | 'restarting'
  | 'error'

export interface AppUpdateError {
  code: string
  message: string
}

export interface AppUpdateProgress {
  received: number
  total: number
}

export interface AppUpdateState {
  state: AppUpdateStateName
  currentVersion: string
  latestVersion: string | null
  mode: 'installed' | 'development'
  supported: boolean
  operationToken: string
  progress: AppUpdateProgress | null
  error: AppUpdateError | null
}

export interface AppUpdateCommands {
  get(): Promise<AppUpdateState>
  check(operationToken: string): Promise<AppUpdateState>
  install(operationToken: string): Promise<AppUpdateState>
  installLocal(path: string, operationToken: string): Promise<AppUpdateState>
}

export interface AppUpdateDependencies {
  request: CommandRequest
  read: <T>(path: string) => Promise<T>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isAppUpdateState(value: unknown): value is AppUpdateState {
  if (!isRecord(value) || !isRecord(value['error'] === null ? {} : value['error'])) return false
  return (
    typeof value['state'] === 'string' &&
    typeof value['currentVersion'] === 'string' &&
    (value['latestVersion'] === null || typeof value['latestVersion'] === 'string') &&
    (value['mode'] === 'installed' || value['mode'] === 'development') &&
    typeof value['supported'] === 'boolean' &&
    typeof value['operationToken'] === 'string'
  )
}

export function appUpdateStateFromError(err: unknown): AppUpdateState | null {
  if (err instanceof ApiError && isAppUpdateState(err.body)) return err.body
  return null
}

function updateHeaders(operationToken: string, json = false): Record<string, string> {
  return {
    'x-agentdeck-update-token': operationToken,
    ...(json ? { 'content-type': 'application/json' } : {}),
  }
}

function parseState(value: unknown): AppUpdateState {
  if (!isAppUpdateState(value)) throw new Error('daemon 返回了无法识别的更新状态')
  return value
}

export function createAppUpdateCommands(
  dependencies: AppUpdateDependencies = { request: api, read: readApi },
): AppUpdateCommands {
  async function command(operation: () => Promise<unknown>): Promise<AppUpdateState> {
    try {
      return parseState(await operation())
    } catch (err) {
      const state = appUpdateStateFromError(err)
      if (state !== null) return state
      throw err
    }
  }

  return {
    get: () => command(() => dependencies.read<unknown>('/api/app-update')),
    check: (operationToken) =>
      command(() =>
        dependencies.request<unknown>('/api/app-update/check', {
          method: 'POST',
          headers: updateHeaders(operationToken),
        }),
      ),
    install: (operationToken) =>
      command(() =>
        dependencies.request<unknown>('/api/app-update/install', {
          method: 'POST',
          headers: updateHeaders(operationToken),
        }),
      ),
    installLocal: (path, operationToken) =>
      command(() =>
        dependencies.request<unknown>('/api/app-update/install-local', {
          method: 'POST',
          headers: updateHeaders(operationToken, true),
          body: JSON.stringify({ path }),
        }),
      ),
  }
}

export function updateProgressPercent(progress: AppUpdateProgress | null): number | null {
  if (progress === null || progress.total <= 0) return null
  return Math.min(100, Math.max(0, Math.round((progress.received / progress.total) * 100)))
}

export function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export type AppUpdateRestartResult =
  | { status: 'updated'; version: string }
  | { status: 'restored_old'; version: string }
  | { status: 'timeout' }

export interface WaitForRestartedVersionOptions {
  currentVersion: string
  targetVersion: string
  readVersion: () => Promise<string | null>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  pollMs?: number
  graceMs?: number
  timeoutMs?: number
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 等 daemon 完成替换。旧版本号在宽限期后重新出现，说明助手已恢复旧安装；
 * 新版本号出现则刷新页面加载新版界面。
 */
export async function waitForRestartedVersion(
  options: WaitForRestartedVersionOptions,
): Promise<AppUpdateRestartResult> {
  const pollMs = options.pollMs ?? 500
  const graceMs = options.graceMs ?? 5_000
  const timeoutMs = options.timeoutMs ?? 90_000
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now
  const startedAt = now()

  while (now() - startedAt < timeoutMs) {
    await sleep(pollMs)
    try {
      const version = await options.readVersion()
      if (version === options.targetVersion) return { status: 'updated', version }
      if (version === options.currentVersion && now() - startedAt >= graceMs) {
        return { status: 'restored_old', version }
      }
    } catch {
      // 替换期间连接失败是正常状态，继续等新 daemon。
    }
  }
  return { status: 'timeout' }
}

export function readIdentityVersion(): Promise<string | null> {
  return readApi<{ version?: string | null }>('/api/identity').then((identity) => identity.version ?? null)
}
