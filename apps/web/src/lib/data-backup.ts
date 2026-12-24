export interface BrowserBackupDownload {
  blob: Blob
  filename: string
}

function messageOf(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object') return null
  const message = (raw as { error?: unknown }).error
  return typeof message === 'string' && message.trim() !== '' ? message : null
}

export async function fetchDataBackup(
  fetchImpl: typeof fetch = fetch,
): Promise<BrowserBackupDownload> {
  const response = await fetchImpl('/api/maintenance/backup', {
    headers: { accept: 'application/gzip' },
    cache: 'no-store',
  })
  if (!response.ok) {
    const raw = await response.json().catch(() => null)
    throw new Error(messageOf(raw) ?? `下载备份失败：HTTP ${String(response.status)}`)
  }
  const disposition = response.headers.get('content-disposition') ?? ''
  const matched = /filename="([^"]+)"/.exec(disposition)
  const filename = matched?.[1] ?? `agentdeck-data-${new Date().toISOString().slice(0, 10)}.tar.gz`
  return { blob: await response.blob(), filename }
}
