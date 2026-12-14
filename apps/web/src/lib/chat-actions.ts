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
