import { writable } from 'svelte/store'
import { api } from './api.ts'

export type CommandProcessShell = 'shell' | 'powershell' | 'cmd'

export type CommandProcessStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed-out'

export interface CommandProcessSummary {
  id: string
  conversationId: string
  conversationTitle: string
  command: string
  shell: CommandProcessShell
  cwd: string
  pid: number | null
  status: CommandProcessStatus
  startedAt: number
  endedAt: number | null
  durationMs: number
  exitCode: number | null
  signal: string | null
}

export interface CommandProcessView extends CommandProcessSummary {
  stdout: string
  stderr: string
  error: string | null
  timedOut: boolean
  truncated: boolean
}

export const commandProcesses = writable<CommandProcessSummary[]>([])
export const commandProcessLoadError = writable('')
export const commandProcessesOpen = writable(false)
export const commandProcessFocusId = writable<string | null>(null)

let refreshRequest = 0

export async function refreshCommandProcesses(): Promise<void> {
  const request = ++refreshRequest
  try {
    const out = await api<{ items?: CommandProcessSummary[] }>('/api/command-processes')
    if (request !== refreshRequest) return
    commandProcesses.set(out.items ?? [])
    commandProcessLoadError.set('')
  } catch (error) {
    if (request !== refreshRequest) return
    commandProcessLoadError.set(error instanceof Error ? error.message : String(error))
  }
}

function mergeSummary(current: CommandProcessSummary[], process: CommandProcessSummary): CommandProcessSummary[] {
  const next = current.filter((item) => item.id !== process.id)
  next.push(process)
  next.sort((left, right) => right.startedAt - left.startedAt)
  return next
}

export async function startCommandProcess(
  conversationId: string,
  command: string,
  shell: CommandProcessShell,
): Promise<CommandProcessView> {
  const process = await api<CommandProcessView>('/api/command-processes', {
    method: 'POST',
    body: JSON.stringify({ conversationId, command, shell }),
  })
  commandProcesses.update((current) => mergeSummary(current, process))
  commandProcessLoadError.set('')
  return process
}

export async function loadCommandProcess(id: string): Promise<CommandProcessView> {
  return await api<CommandProcessView>(`/api/command-processes/${encodeURIComponent(id)}`)
}

export async function cancelCommandProcess(id: string): Promise<CommandProcessView> {
  const process = await api<CommandProcessView>(
    `/api/command-processes/${encodeURIComponent(id)}/cancel`,
    { method: 'POST' },
  )
  commandProcesses.update((current) => mergeSummary(current, process))
  return process
}

export function openCommandProcessManager(processId: string | null = null): void {
  commandProcessFocusId.set(processId)
  commandProcessesOpen.set(true)
}

export function closeCommandProcessManager(): void {
  commandProcessesOpen.set(false)
  commandProcessFocusId.set(null)
}
