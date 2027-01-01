import { api, type WorkDirListing } from './api.ts'
import type { FileLinesPage } from './file-lines.ts'
import type { FileOpenPlan } from './file-open-policy.ts'

/**
 * 文件域的只读原始响应入口。
 *
 * 文件查看器需要读响应头、Range 与原始字节，不能走 JSON 的 `readApi`；但页面仍
 * 不能自己拿 `fetch` 拼出 PUT。这里只开放 GET，写入走下面的领域命令。
 */
export function readFileResponse(url: string, headers?: HeadersInit): Promise<Response> {
  return fetch(url, { method: 'GET', ...(headers === undefined ? {} : { headers }) })
}

export function readFileLines(
  base: string,
  path: string,
  start: number,
  count: number,
): Promise<FileLinesPage> {
  const query = new URLSearchParams({
    path,
    start: String(start),
    count: String(count),
  })
  return api<FileLinesPage>(`${base}/file-lines?${query.toString()}`, { method: 'GET' })
}

export async function readWorkDir(base: string): Promise<string> {
  const listing = await api<WorkDirListing>(`${base}/files`, { method: 'GET' })
  return listing.workDir
}

export async function saveTextFile(base: string, path: string, text: string): Promise<void> {
  await api(`${base}/file`, {
    method: 'PUT',
    body: JSON.stringify({ path, text }),
  })
}

export async function revealPath(path: string): Promise<void> {
  await api('/api/fs/reveal', {
    method: 'POST',
    body: JSON.stringify({ path }),
  })
}

export async function openTerminal(path: string): Promise<void> {
  await api('/api/fs/terminal', {
    method: 'POST',
    body: JSON.stringify({ path }),
  })
}

/** 打开前先问 daemon：这份文件该进 FileViewer、系统默认应用，还是文件管理器。 */
export async function readFileOpenPlan(base: string, path: string): Promise<FileOpenPlan> {
  return await api<FileOpenPlan>(`${base}/open-plan?path=${encodeURIComponent(path)}`)
}

export async function performFileOpen(
  base: string,
  path: string,
  mode: 'default' | 'reveal',
): Promise<void> {
  await api(`${base}/open`, {
    method: 'POST',
    body: JSON.stringify({ path, mode }),
  })
}

export async function openFileByPlan(
  base: string,
  path: string,
  openViewer: () => void,
): Promise<FileOpenPlan> {
  const plan = await readFileOpenPlan(base, path)
  if (plan.action === 'viewer') {
    openViewer()
    return plan
  }
  await performFileOpen(base, path, plan.action === 'default-app' ? 'default' : 'reveal')
  return plan
}
