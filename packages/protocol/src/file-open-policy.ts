import { z } from 'zod'

/**
 * 文件打开策略：决定当前文件进 FileViewer，还是交给系统默认应用/文件管理器。
 *
 * 这里只放**纯策略**。真正读取文件、起系统进程的地方在 daemon；前端按这份契约
 * 显示设置和执行结果，不另写一套判定。
 */
export const FILE_OPEN_GROUP_KEYS = ['text', 'document', 'imagePdf', 'media', 'binary'] as const

export type FileOpenGroup = (typeof FILE_OPEN_GROUP_KEYS)[number]

export const FILE_OPEN_MAX_BYTES = 1024 ** 4

export const FileOpenRule = z.object({
  useViewer: z.boolean(),
  maxBytes: z.number().int().min(1).max(FILE_OPEN_MAX_BYTES),
})

export type FileOpenRule = z.infer<typeof FileOpenRule>

export const FileOpenPolicy = z.object({
  text: FileOpenRule,
  document: FileOpenRule,
  imagePdf: FileOpenRule,
  media: FileOpenRule,
  binary: FileOpenRule,
})

export type FileOpenPolicy = z.infer<typeof FileOpenPolicy>

export const DEFAULT_FILE_OPEN_POLICY: FileOpenPolicy = {
  text: { useViewer: true, maxBytes: 8 * 1024 * 1024 },
  document: { useViewer: true, maxBytes: 8 * 1024 * 1024 },
  imagePdf: { useViewer: true, maxBytes: 32 * 1024 * 1024 },
  media: { useViewer: true, maxBytes: 2 * 1024 * 1024 * 1024 },
  binary: { useViewer: true, maxBytes: 8 * 1024 * 1024 },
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

/** 读取旧 workspace / 局部损坏的数据时补齐默认项；写入接口仍用严格 schema 校验。 */
export function normalizeFileOpenPolicy(value: unknown): FileOpenPolicy {
  const source = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const out = defaultFileOpenPolicy()
  for (const key of FILE_OPEN_GROUP_KEYS) {
    const raw = source[key]
    if (raw === null || typeof raw !== 'object') continue
    const rule = raw as Record<string, unknown>
    if (typeof rule['useViewer'] === 'boolean') out[key].useViewer = rule['useViewer']
    const max = rule['maxBytes']
    if (
      typeof max === 'number' &&
      Number.isInteger(max) &&
      max >= 1 &&
      max <= FILE_OPEN_MAX_BYTES
    ) {
      out[key].maxBytes = max
    }
  }
  return out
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

export function canOpenFileWithDefaultApp(category: FileOpenCategory): boolean {
  return category !== 'binary' && category !== 'executable'
}

export function planFileOpen(
  category: FileOpenCategory,
  sizeBytes: number,
  policy: FileOpenPolicy,
): FileOpenPlan {
  const size = Number.isFinite(sizeBytes) ? Math.max(0, Math.trunc(sizeBytes)) : 0
  const canOpenDefault = canOpenFileWithDefaultApp(category)
  if (category === 'office') {
    return {
      category,
      action: 'default-app',
      reason: 'office',
      sizeBytes: size,
      maxBytes: null,
      canOpenDefault,
    }
  }
  if (category === 'executable') {
    return {
      category,
      action: 'reveal',
      reason: 'executable',
      sizeBytes: size,
      maxBytes: null,
      canOpenDefault,
    }
  }
  const rule = policy[category]
  if (!rule.useViewer) {
    return {
      category,
      action: category === 'binary' ? 'reveal' : 'default-app',
      reason: 'viewer-disabled',
      sizeBytes: size,
      maxBytes: rule.maxBytes,
      canOpenDefault,
    }
  }
  if (size > rule.maxBytes) {
    return {
      category,
      action: category === 'binary' ? 'reveal' : 'default-app',
      reason: 'too-large',
      sizeBytes: size,
      maxBytes: rule.maxBytes,
      canOpenDefault,
    }
  }
  return {
    category,
    action: 'viewer',
    reason: 'viewer',
    sizeBytes: size,
    maxBytes: rule.maxBytes,
    canOpenDefault,
  }
}

export const OFFICE_FILE_EXTENSIONS = [
  'pptx', 'ppt', 'ppsx', 'pps', 'docx', 'doc', 'xlsx', 'xls', 'key', 'numbers', 'pages',
  'odt', 'ods', 'odp', 'psd', 'ai', 'sketch', 'fig', 'indd', 'epub', 'mobi', 'azw3',
] as const

const OFFICE_EXTS = new Set<string>(OFFICE_FILE_EXTENSIONS)

const EXECUTABLE_EXTS = new Set([
  'exe', 'msi', 'bat', 'cmd', 'com', 'ps1', 'vbs', 'vbe', 'jse', 'wsf', 'wsh', 'lnk',
  'sh', 'bash', 'zsh', 'fish', 'command', 'scpt', 'applescript',
  'app', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'ipa',
  'dll', 'so', 'dylib', 'jar', 'class', 'pyc', 'wasm', 'o', 'a',
])

const DOCUMENT_EXTS = new Set(['md', 'markdown', 'json', 'jsonl', 'csv', 'tsv'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'svg', 'tif', 'tiff', 'heic', 'heif'])
const MEDIA_EXTS = new Set([
  'mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'ogv', 'mpg', 'mpeg', 'wmv', 'flv', '3gp',
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'oga', 'ogg', 'opus',
])

function extensionOf(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const name = path.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/**
 * 将“路径 + 服务端内容类型 + 开头字节”收敛成一个打开类别。
 *
 * “认不出后缀”不是“二进制”：没有后缀或未知后缀的文本会被嗅成 text/*，仍按文本策略
 * 处理。只有内容类型明确为 octet-stream，或文本内容里出现 NUL，才落到二进制。
 */
export function classifyFileOpen(input: {
  path: string
  contentType: string
  head?: Uint8Array
  executableMode?: boolean
}): FileOpenCategory {
  const ext = extensionOf(input.path)
  if (OFFICE_EXTS.has(ext)) return 'office'
  if (EXECUTABLE_EXTS.has(ext)) return 'executable'
  if (input.executableMode === true) return 'executable'

  const type = input.contentType.split(';')[0]!.trim().toLowerCase()
  if (type.startsWith('image/') || type === 'application/pdf') return 'imagePdf'
  if (type.startsWith('video/') || type.startsWith('audio/')) return 'media'

  const textual =
    type.startsWith('text/') ||
    type === 'application/json' ||
    type === 'application/xml' ||
    type === 'application/javascript'
  if (textual) {
    if (input.head?.includes(0)) return 'binary'
    return DOCUMENT_EXTS.has(ext) ? 'document' : 'text'
  }

  if (type === 'application/octet-stream') {
    if (MEDIA_EXTS.has(ext)) return 'media'
    if (IMAGE_EXTS.has(ext)) return 'imagePdf'
    if (DOCUMENT_EXTS.has(ext)) return 'document'
    return 'binary'
  }

  if (MEDIA_EXTS.has(ext)) return 'media'
  if (IMAGE_EXTS.has(ext)) return 'imagePdf'
  if (DOCUMENT_EXTS.has(ext)) return 'document'
  return 'binary'
}
