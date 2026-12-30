import { api } from './api.ts'

export interface TriggerConfigSchema {
  [key: string]: unknown
  type?: string | string[]
  title?: string
  description?: string
  properties?: Record<string, TriggerConfigSchema>
  required?: string[]
  additionalProperties?: boolean
  items?: TriggerConfigSchema
  enum?: unknown[]
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  'x-agentdeck'?: {
    kind?: string
  }
}

export interface TriggerServiceRuntime {
  serviceId: string
  state: 'stopped' | 'starting' | 'running' | 'degraded' | 'warning' | 'restarting' | 'failed'
  runId: string | null
  pid: number | null
  startedAt: number | null
  lastHeartbeatAt: number | null
  lastCheckCompletedAt: number | null
  nextCheckAt: number | null
  reportedState: string | null
  message: string | null
  metrics: Record<string, unknown>
  missedHeartbeats: number
  restartCount: number
  autoRecoveryCount: number
  consecutiveStartFailures: number
  nextRestartAt: number | null
  lastExitCode: number | null
  lastError: string | null
  logTail: string
}

export interface TriggerDelivery {
  id: string
  requestId: string
  title?: string
  request: { title: string; task: string; occurredAt: string; data?: Record<string, unknown> }
  receivedAt: number
  state: 'queued' | 'accepted' | 'skipped' | 'failed'
  issueId: string | null
  runId: string | null
  agentId: string
  agentName: string
  error: string | null
  queueReason: string | null
  skipReason: string | null
  attempts: number
}

export interface TriggerService {
  id: string
  manifest: {
    schemaVersion: 5
    protocolVersion: 1
    id: string
    name: string
    version: string
    description: string
    runtime: 'node' | 'python'
    permissions: { network: string[]; secrets: string[]; filesystem: string }
  }
  protocolVersion: 1
  schema: TriggerConfigSchema
  migrationError: string | null
  enabled: boolean
  configRevision: number
  config: Record<string, unknown>
  rollbackConfig: Record<string, unknown> | null
  environment: {
    dependencyState: 'none' | 'required' | 'installing' | 'ready' | 'failed'
    dependencyFile: string | null
    installedAt: number | null
    lastError: string | null
    logTail: string
  }
  runtime: TriggerServiceRuntime
  deliveries?: TriggerDelivery[]
  lastDeliveryAt: number | null
  recentError: string | null
}

export async function listTriggerServices(): Promise<TriggerService[]> {
  return (await api<{ services: TriggerService[] }>('/api/trigger-services')).services ?? []
}

export async function getTriggerService(id: string): Promise<TriggerService> {
  return api<TriggerService>(`/api/trigger-services/${encodeURIComponent(id)}`)
}

export async function setAllTriggerServices(enabled: boolean): Promise<TriggerService[]> {
  const result = await api<{ services: TriggerService[] }>('/api/trigger-services', {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  })
  return result.services ?? []
}

export async function patchTriggerService(
  id: string,
  patch: {
    enabled?: boolean
    config?: Record<string, unknown>
    rollback?: boolean
  },
): Promise<TriggerService> {
  return api<TriggerService>(`/api/trigger-services/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export async function restartTriggerService(id: string): Promise<TriggerService> {
  return api<TriggerService>(`/api/trigger-services/${encodeURIComponent(id)}/restart`, {
    method: 'POST',
    body: '{}',
  })
}

export async function installTriggerDependencies(id: string): Promise<TriggerService> {
  return api<TriggerService>(
    `/api/trigger-services/${encodeURIComponent(id)}/dependencies/install`,
    {
      method: 'POST',
      body: '{}',
    },
  )
}

export async function deleteTriggerService(id: string): Promise<void> {
  await api<void>(`/api/trigger-services/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
