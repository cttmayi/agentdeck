import { api } from './api.ts'

export interface TriggerConfigSchema {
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

export interface TriggerExecutorBinding {
  id: string
  name: string
  agentId: string
  workDir: string
  enabled: boolean
}

export interface TriggerPointState {
  key: string
  enabled: boolean
  bindingId: string | null
}

export interface TriggerDelivery {
  id: string
  triggerKey: string
  requestId: string
  title?: string
  request: { title: string; task: string; occurredAt: string; data?: Record<string, unknown> }
  receivedAt: number
  state: 'queued' | 'accepted' | 'failed'
  issueId: string | null
  runId: string | null
  bindingName: string
  error: string | null
  queueReason: string | null
  attempts: number
}

export interface TriggerService {
  id: string
  manifest: {
    id: string
    name: string
    version: string
    description: string
    permissions: { network: string[]; secrets: string[]; filesystem: string }
    executors: Array<{ key: string; name: string; description: string }>
    triggers: Array<{ key: string; name: string; description: string; executor: string }>
  }
  schema: TriggerConfigSchema
  enabled: boolean
  configRevision: number
  config: Record<string, unknown>
  rollbackConfig: Record<string, unknown> | null
  bindings: TriggerExecutorBinding[]
  triggers: TriggerPointState[]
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
    bindings?: TriggerExecutorBinding[]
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

export async function deleteTriggerService(id: string): Promise<void> {
  await api<void>(`/api/trigger-services/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function simulateTriggerPoint(
  id: string,
  triggerKey: string,
  input: { title?: string; task?: string } = {},
): Promise<{ deliveryId: string; state: string; issueId: string | null; runId: string | null; queueReason: string | null }> {
  return api(`/api/trigger-services/${encodeURIComponent(id)}/simulate/${encodeURIComponent(triggerKey)}`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}
