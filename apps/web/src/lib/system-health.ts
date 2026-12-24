import { readApi } from './api.ts'

export const SYSTEM_HEALTH_CAPABILITY = 'system-health'

export type HealthStatus = 'ok' | 'warning' | 'error'

export interface HealthCheck {
  id: string
  status: HealthStatus
  title: string
  detail: string
  action?: string
}

export interface SystemHealthReport {
  schemaVersion: 1
  generatedAt: string
  status: HealthStatus
  summary: Record<HealthStatus, number>
  checks: HealthCheck[]
  execution: {
    mode: string
    preset: string
    label: string
    description: string
    securityBoundary: false
    activeRuns: number
  }
  text: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStatus(value: unknown): value is HealthStatus {
  return value === 'ok' || value === 'warning' || value === 'error'
}

function isCheck(value: unknown): value is HealthCheck {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    isStatus(value['status']) &&
    typeof value['title'] === 'string' &&
    typeof value['detail'] === 'string' &&
    (value['action'] === undefined || typeof value['action'] === 'string')
  )
}

export function parseSystemHealthReport(value: unknown): SystemHealthReport {
  if (!isRecord(value) || value['schemaVersion'] !== 1 || !isStatus(value['status'])) {
    throw new Error('daemon 返回了无法识别的健康报告')
  }
  const summary = value['summary']
  const checks = value['checks']
  const execution = value['execution']
  if (
    !isRecord(summary) ||
    typeof summary['ok'] !== 'number' ||
    typeof summary['warning'] !== 'number' ||
    typeof summary['error'] !== 'number' ||
    !Array.isArray(checks) ||
    !checks.every(isCheck) ||
    !isRecord(execution) ||
    typeof execution['mode'] !== 'string' ||
    typeof execution['preset'] !== 'string' ||
    typeof execution['label'] !== 'string' ||
    typeof execution['description'] !== 'string' ||
    typeof execution['activeRuns'] !== 'number' ||
    typeof value['generatedAt'] !== 'string' ||
    typeof value['text'] !== 'string'
  ) {
    throw new Error('daemon 返回的健康报告缺少必要字段')
  }
  return value as unknown as SystemHealthReport
}

export async function fetchSystemHealth(
  read: <T>(path: string) => Promise<T> = readApi,
): Promise<SystemHealthReport> {
  return parseSystemHealthReport(await read<unknown>('/api/maintenance/health'))
}
