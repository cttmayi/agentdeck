import { api } from './api.ts'

/**
 * 文件域的只读原始响应入口。
 *
 * 文件查看器需要读响应头、Range 与原始字节，不能走 JSON 的 `readApi`；但页面仍
 * 不能自己拿 `fetch` 拼出 PUT。这里只开放 GET，写入走下面的领域命令。
 */
export function readFileResponse(url: string, headers?: HeadersInit): Promise<Response> {
  return fetch(url, { method: 'GET', ...(headers === undefined ? {} : { headers }) })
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

export async function openConversationPath(conversationId: string, path: string): Promise<void> {
  await api(`/api/conversations/${encodeURIComponent(conversationId)}/open`, {
    method: 'POST',
    body: JSON.stringify({ path }),
  })
}
