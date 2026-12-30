import { api, type Attachment } from './api.ts'

export type ConversationAttachmentInput =
  | { kind: 'quote'; refs: unknown[] }
  | {
      kind: 'dir'
      files: Array<{ relPath: string; base64: string }>
    }
  | {
      kind: 'file'
      files: Array<{ name: string; base64: string }>
    }

export type ConversationCommandShell = 'shell' | 'powershell' | 'cmd'

export interface ConversationCommandResult {
  command: string
  shell: ConversationCommandShell
  cwd: string
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  error: string | null
  timedOut: boolean
  truncated: boolean
  durationMs: number
}

export async function runConversationCommand(
  conversationId: string,
  command: string,
  shell: ConversationCommandShell,
): Promise<ConversationCommandResult> {
  return await api<ConversationCommandResult>(
    `/api/conversations/${encodeURIComponent(conversationId)}/command`,
    {
      method: 'POST',
      body: JSON.stringify({ command, shell }),
    },
  )
}

export async function attachConversation(
  conversationId: string,
  input: ConversationAttachmentInput,
): Promise<Attachment[]> {
  const result = await api<{ attachments?: Attachment[] }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/attachments`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
  return result.attachments ?? []
}
