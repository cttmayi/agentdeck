/** 另一个 AgentDeck 实例提供的只读下载目录。 */

import { renderText, webText } from '@agentdeck/i18n'
import { currentLocale } from './locale.ts'

const REMOTE_URL_KEY = 'agentdeck.remote-url'
export const DEFAULT_REMOTE_URL = 'http://127.0.0.1:4518'

export function getRemoteUrl(): string {
  return localStorage.getItem(REMOTE_URL_KEY) || DEFAULT_REMOTE_URL
}

export function setRemoteUrl(url: string): void {
  localStorage.setItem(REMOTE_URL_KEY, url.replace(/\/+$/, ''))
}

export interface RemoteSkillSummary {
  name: string
  description: string | null
  version: string | null
  fileCount: number
}

export interface RemoteAgentSummary {
  name: string
  description: string
  skillCount: number
  subagentCount: number
}

export interface RemoteDirectory {
  schemaVersion: 1
  skills: RemoteSkillSummary[]
  agents: RemoteAgentSummary[]
}

export interface RemoteSkillPackage {
  schemaVersion: 1
  kind: 'skill'
  name: string
  description: string | null
  version: string | null
  body: string
  files: Record<string, string>
  executable: string[]
}

export interface RemoteAgentPackage {
  schemaVersion: 1
  kind: 'agent'
  name: string
  description: string
  files: Record<string, string>
  executable: string[]
}

export class RemoteError extends Error {
  readonly status: number | null
  readonly kind: 'network' | 'http' | 'protocol'

  constructor(message: string, status: number | null, kind: RemoteError['kind']) {
    super(message)
    this.name = 'RemoteError'
    this.status = status
    this.kind = kind
  }
}

async function remoteGet<T>(path: string): Promise<T> {
  const base = getRemoteUrl()
  let response: Response
  try {
    response = await fetch(`${base}${path}`, { headers: { accept: 'application/json' } })
  } catch {
    throw new RemoteError(
      renderText(webText, 'err.remoteUnreachable', currentLocale(), { base }),
      null,
      'network',
    )
  }

  const text = await response.text()
  let body: unknown = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      body = { raw: text.slice(0, 500) }
    }
  }
  if (!response.ok) {
    const message = (body as { error?: unknown } | null)?.error
    throw new RemoteError(
      typeof message === 'string' ? message : `${response.status} ${response.statusText}`,
      response.status,
      'http',
    )
  }
  if (
    body === null ||
    typeof body !== 'object' ||
    (body as { schemaVersion?: unknown }).schemaVersion !== 1
  ) {
    throw new RemoteError('远端目录协议版本不受支持', response.status, 'protocol')
  }
  return body as T
}

export const remoteDirectory = {
  catalog: () => remoteGet<RemoteDirectory>('/api/remote-directory'),
  skill: (name: string) =>
    remoteGet<RemoteSkillPackage>(`/api/remote-directory/skills/${encodeURIComponent(name)}`),
  agent: (name: string) =>
    remoteGet<RemoteAgentPackage>(`/api/remote-directory/agents/${encodeURIComponent(name)}`),
}
