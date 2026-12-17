export const FILE_OPEN_GROUP_KEYS = ['text', 'document', 'imagePdf', 'media', 'binary'] as const

export type FileOpenGroup = (typeof FILE_OPEN_GROUP_KEYS)[number]

export interface FileOpenRule {
  useViewer: boolean
  maxBytes: number
}

export interface FileOpenPolicy {
  text: FileOpenRule
  document: FileOpenRule
  imagePdf: FileOpenRule
  media: FileOpenRule
  binary: FileOpenRule
}

export const FILE_OPEN_MAX_BYTES = 1024 ** 4

export const DEFAULT_FILE_OPEN_POLICY: FileOpenPolicy = {
  text: { useViewer: true, maxBytes: 8 * 1024 * 1024 },
  document: { useViewer: true, maxBytes: 8 * 1024 * 1024 },
  imagePdf: { useViewer: true, maxBytes: 32 * 1024 * 1024 },
  media: { useViewer: true, maxBytes: 2 * 1024 * 1024 * 1024 },
  binary: { useViewer: true, maxBytes: 8 * 1024 * 1024 },
}

export type FileOpenCategory = FileOpenGroup | 'office' | 'executable'
export type FileOpenAction = 'viewer' | 'default-app' | 'reveal'
export type FileOpenReason = 'viewer' | 'viewer-disabled' | 'too-large' | 'office' | 'executable'

export interface FileOpenPlan {
  category: FileOpenCategory
  action: FileOpenAction
  reason: FileOpenReason
  sizeBytes: number
  maxBytes: number | null
  canOpenDefault: boolean
}

export function cloneFileOpenPolicy(policy: FileOpenPolicy): FileOpenPolicy {
  return {
    text: { ...policy.text },
    document: { ...policy.document },
    imagePdf: { ...policy.imagePdf },
    media: { ...policy.media },
    binary: { ...policy.binary },
  }
}

export function defaultFileOpenPolicy(): FileOpenPolicy {
  return cloneFileOpenPolicy(DEFAULT_FILE_OPEN_POLICY)
}

export function normalizeFileOpenPolicy(value: unknown): FileOpenPolicy {
  const source = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const out = defaultFileOpenPolicy()
  for (const key of FILE_OPEN_GROUP_KEYS) {
    const raw = source[key]
    if (raw === null || typeof raw !== 'object') continue
    const rule = raw as Record<string, unknown>
    if (typeof rule['useViewer'] === 'boolean') out[key].useViewer = rule['useViewer']
    const max = rule['maxBytes']
    if (typeof max === 'number' && Number.isInteger(max) && max >= 1 && max <= FILE_OPEN_MAX_BYTES) {
      out[key].maxBytes = max
    }
  }
  return out
}
