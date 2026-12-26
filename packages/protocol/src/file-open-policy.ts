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
/** 完整文本查看器的上限；超过后是否仍可阅读由 `largeFileMode` 决定。 */
export const FILE_VIEWER_FULL_TEXT_MAX_BYTES = 8 * 1024 * 1024
/** 文件查看器把编辑内容写回磁盘时的上限。 */
export const FILE_VIEWER_EDIT_MAX_BYTES = 256 * 1024
export const FILE_VIEWER_READONLY_DEFAULT_MAX_BYTES = 512 * 1024 * 1024

export const FILE_OPEN_LARGE_FILE_MODES = ['default-app', 'viewer-readonly'] as const
export const FileOpenLargeFileMode = z.enum(FILE_OPEN_LARGE_FILE_MODES)

export type FileOpenLargeFileMode = z.infer<typeof FileOpenLargeFileMode>

export const FileOpenRule = z.object({
  useViewer: z.boolean(),
  maxBytes: z.number().int().min(1).max(FILE_OPEN_MAX_BYTES),
  /** 文本/文档超过完整查看上限时：交给系统，或用 FileViewer 只读按行加载。 */
  largeFileMode: FileOpenLargeFileMode,
})

export type FileOpenRule = z.infer<typeof FileOpenRule>

export const FileOpenPolicy = z.object({
  text: FileOpenRule,
  document: FileOpenRule,
  imagePdf: FileOpenRule,
  media: FileOpenRule,
  binary: FileOpenRule,
})

/** 持久化旧数据的读取形状：后加字段可以缺失，由 `normalizeFileOpenPolicy` 补默认值。 */
export const StoredFileOpenPolicy = z.object({
  text: FileOpenRule.extend({ largeFileMode: FileOpenLargeFileMode.optional() }),
  document: FileOpenRule.extend({ largeFileMode: FileOpenLargeFileMode.optional() }),
  imagePdf: FileOpenRule.extend({ largeFileMode: FileOpenLargeFileMode.optional() }),
  media: FileOpenRule.extend({ largeFileMode: FileOpenLargeFileMode.optional() }),
  binary: FileOpenRule.extend({ largeFileMode: FileOpenLargeFileMode.optional() }),
})

export type FileOpenPolicy = z.infer<typeof FileOpenPolicy>

export const DEFAULT_FILE_OPEN_POLICY: FileOpenPolicy = {
  text: {
    useViewer: true,
    maxBytes: FILE_VIEWER_READONLY_DEFAULT_MAX_BYTES,
    largeFileMode: 'viewer-readonly',
  },
  document: {
    useViewer: true,
    maxBytes: FILE_VIEWER_READONLY_DEFAULT_MAX_BYTES,
    largeFileMode: 'viewer-readonly',
  },
  imagePdf: { useViewer: true, maxBytes: 32 * 1024 * 1024, largeFileMode: 'default-app' },
  media: { useViewer: true, maxBytes: 2 * 1024 * 1024 * 1024, largeFileMode: 'default-app' },
  binary: { useViewer: true, maxBytes: 8 * 1024 * 1024, largeFileMode: 'default-app' },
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
    const largeFileMode = rule['largeFileMode']
    if (largeFileMode === 'default-app' || largeFileMode === 'viewer-readonly') {
      out[key].largeFileMode = largeFileMode
    }
  }
  return out
}

export type FileOpenCategory = FileOpenGroup | 'office' | 'executable'
export type FileOpenAction = 'viewer' | 'default-app' | 'reveal'
export type FileOpenReason =
  | 'viewer'
  | 'viewer-disabled'
  | 'too-large'
  | 'large-file'
  | 'office'
  | 'executable'
export type FileViewerMode = 'full' | 'readonly-lines'

/**
 * 这段字节是否看起来是 UTF-8 文本。
 *
 * 判据与技能文件读取保持一致：合法的可编辑文本不能含 NUL，也不能在按 UTF-8 解码时
 * 遇到非法序列。只看 NUL 会把大量无 NUL 的二进制片段（以及 GBK 等非 UTF-8 文本）
 * 错当成文本，界面随后只能显示一屏替换字符。
 *
 * 服务端只读文件头 512 字节，最后一个多字节字符可能恰好被截断；`stream` 允许这段
 * 合法的未完成序列，但不放过已经确定非法的字节。
 */
export function isProbablyUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true })
    return true
  } catch {
    return false
  }
}

export interface FileOpenPlan {
  category: FileOpenCategory
  action: FileOpenAction
  reason: FileOpenReason
  viewerMode: FileViewerMode | null
  sizeBytes: number
  maxBytes: number | null
  canOpenDefault: boolean
  /** 当前入口与 scope 是否允许把这份文件写回；daemon 按真实路径判定，前端只读结果。 */
  canWrite: boolean
}

export function canOpenFileWithDefaultApp(category: FileOpenCategory): boolean {
  return category !== 'binary' && category !== 'executable'
}

export interface FileOpenPlanOptions {
  /** 文件路径用于识别 Shell 脚本等“可进 FileViewer、但不可默认打开”的脚本。 */
  path?: string
  /** 文件可带执行位；可读源码（如 `.py`）仍进 FileViewer，但默认应用禁用。 */
  executableMode?: boolean
}

export function planFileOpen(
  category: FileOpenCategory,
  sizeBytes: number,
  policy: FileOpenPolicy,
  options: FileOpenPlanOptions = {},
): FileOpenPlan {
  const size = Number.isFinite(sizeBytes) ? Math.max(0, Math.trunc(sizeBytes)) : 0
  const ext = options.path === undefined ? '' : extensionOf(options.path)
  const guardedScript =
    options.executableMode === true || SHELL_SCRIPT_EXTS.has(ext)
  const canOpenDefault = canOpenFileWithDefaultApp(category) && !guardedScript
  const fallbackAction: FileOpenAction = canOpenDefault ? 'default-app' : 'reveal'
  if (category === 'office') {
    return {
      category,
      action: 'default-app',
      reason: 'office',
      viewerMode: null,
      sizeBytes: size,
      maxBytes: null,
      canOpenDefault,
      canWrite: false,
    }
  }
  if (category === 'executable') {
    return {
      category,
      action: 'reveal',
      reason: 'executable',
      viewerMode: null,
      sizeBytes: size,
      maxBytes: null,
      canOpenDefault,
      canWrite: false,
    }
  }
  const rule = policy[category]
  if (!rule.useViewer) {
    return {
      category,
      action: fallbackAction,
      reason: 'viewer-disabled',
      viewerMode: null,
      sizeBytes: size,
      maxBytes: rule.maxBytes,
      canOpenDefault,
      canWrite: false,
    }
  }
  if (size > rule.maxBytes) {
    return {
      category,
      action: fallbackAction,
      reason: 'too-large',
      viewerMode: null,
      sizeBytes: size,
      maxBytes: rule.maxBytes,
      canOpenDefault,
      canWrite: false,
    }
  }
  if (
    (category === 'text' || category === 'document') &&
    size > FILE_VIEWER_FULL_TEXT_MAX_BYTES
  ) {
    if (rule.largeFileMode === 'viewer-readonly') {
      return {
        category,
        action: 'viewer',
        reason: 'viewer',
        viewerMode: 'readonly-lines',
        sizeBytes: size,
        maxBytes: rule.maxBytes,
        canOpenDefault,
        canWrite: false,
      }
    }
    return {
      category,
      action: fallbackAction,
      reason: 'large-file',
      viewerMode: null,
      sizeBytes: size,
      maxBytes: rule.maxBytes,
      canOpenDefault,
      canWrite: false,
    }
  }
  return {
    category,
    action: 'viewer',
    reason: 'viewer',
    viewerMode: 'full',
    sizeBytes: size,
    maxBytes: rule.maxBytes,
    canOpenDefault,
    canWrite: false,
  }
}

export const OFFICE_FILE_EXTENSIONS = [
  'pptx', 'ppt', 'ppsx', 'pps', 'docx', 'doc', 'xlsx', 'xls', 'key', 'numbers', 'pages',
  'odt', 'ods', 'odp', 'psd', 'ai', 'sketch', 'fig', 'indd', 'epub', 'mobi', 'azw3',
] as const

const OFFICE_EXTS = new Set<string>(OFFICE_FILE_EXTENSIONS)

const EXECUTABLE_EXTS = new Set([
  'exe', 'msi', 'bat', 'cmd', 'com', 'ps1', 'vbs', 'vbe', 'jse', 'wsf', 'wsh', 'lnk',
  'command', 'scpt', 'applescript',
  'app', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'ipa',
  'dll', 'so', 'dylib', 'jar', 'class', 'pyc', 'wasm', 'o', 'a',
])

/** 可读源码可以有执行位，但仍应进入 FileViewer；不把可执行位当成二进制判据。 */
const SOURCE_SCRIPT_EXTS = new Set(['py', 'pyw', 'sh', 'bash', 'zsh', 'fish'])
/** Shell 脚本即使当前没有执行位，也不能交给系统默认应用（保持原有安全边界）。 */
const SHELL_SCRIPT_EXTS = new Set(['sh', 'bash', 'zsh', 'fish'])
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
 * 处理。内容类型明确为 octet-stream，或文本声明的字节含 NUL / 非法 UTF-8，都落到二进制。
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
  if (input.executableMode === true && !SOURCE_SCRIPT_EXTS.has(ext)) return 'executable'

  const type = input.contentType.split(';')[0]!.trim().toLowerCase()
  if (type.startsWith('image/') || type === 'application/pdf') return 'imagePdf'
  if (type.startsWith('video/') || type.startsWith('audio/')) return 'media'

  const textual =
    type.startsWith('text/') ||
    type === 'application/json' ||
    type === 'application/xml' ||
    type === 'application/javascript' ||
    type === 'application/x-sh' ||
    type === 'application/x-shellscript'
  if (textual) {
    if (input.head !== undefined && !isProbablyUtf8Text(input.head)) return 'binary'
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
