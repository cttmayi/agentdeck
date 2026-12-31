import { stat as fsStat } from 'node:fs/promises'
import { isPathWithinDirectory } from '@agentdeck/path-containment'
import type { Conversation } from '@agentdeck/protocol'
import { isAbsolutePathInput, normalizeUserPathInput, resolvePathInput } from './path-input.ts'

export type ExternalPathAccess = NonNullable<Conversation['externalPaths']>[number]

export interface MentionedPathOptions {
  platform?: NodeJS.Platform
  homeDir?: string
  workDir?: string
}

export interface ExternalPathScan {
  added: string[]
  missing: string[]
}

export interface PathExistsOptions {
  platform?: NodeJS.Platform
  timeoutMs?: number
  stat?: (path: string) => Promise<unknown>
}

const UNC_TIMEOUT_MS = 800
const PATH_TIMEOUT_MS = 2000

const QUOTED_PATH = /(["'`])((?:~[\\/]|[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|\/(?!\/))[^"'`\n]*?)\1/gu
const BARE_PATH =
  /(?:^|[\s([{=,:（【「『])((?:~[\\/]|[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|\/(?!\/))[^\s<>"'`;|&，。；：！？、（）【】]+)/gu

function trimUnquotedPath(value: string): string {
  return value.replace(/[.,;:!?\])}]+$/u, '')
}

function rawMentionedPaths(text: string): string[] {
  const found: Array<{ index: number; value: string }> = []
  const quotedSpans: Array<[number, number]> = []
  for (const match of text.matchAll(QUOTED_PATH)) {
    const value = match[2]?.trim() ?? ''
    if (value === '') continue
    const index = match.index ?? 0
    found.push({ index, value })
    quotedSpans.push([index, index + match[0].length])
  }
  for (const match of text.matchAll(BARE_PATH)) {
    const value = trimUnquotedPath(match[1] ?? '')
    if (value === '') continue
    const index = (match.index ?? 0) + match[0].indexOf(match[1]!)
    if (quotedSpans.some(([start, end]) => index >= start && index < end)) continue
    found.push({ index, value })
  }
  return found.sort((left, right) => left.index - right.index).map((item) => item.value)
}

function pathKey(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? path.toLowerCase() : path
}

/** 从用户这句话里提出明确写出的路径，并归一成当前平台的绝对路径。 */
export function extractMentionedPaths(
  text: string,
  options: MentionedPathOptions = {},
): string[] {
  const platform = options.platform ?? process.platform
  const seen = new Set<string>()
  const paths: string[] = []
  for (const raw of rawMentionedPaths(text)) {
    const normalized = normalizeUserPathInput(raw, {
      platform,
      ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    })
    if (!isAbsolutePathInput(normalized, platform)) continue
    const path = resolvePathInput(raw, {
      platform,
      ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    })
    if (options.workDir !== undefined && isPathWithinDirectory(options.workDir, path, platform)) {
      continue
    }
    const key = pathKey(path, platform)
    if (seen.has(key)) continue
    seen.add(key)
    paths.push(path)
  }
  return paths
}

export function externalPathKey(path: string, platform: NodeJS.Platform = process.platform): string {
  return pathKey(path, platform)
}

export async function pathExists(path: string, options: PathExistsOptions = {}): Promise<boolean> {
  const platform = options.platform ?? process.platform
  const timeoutMs =
    options.timeoutMs ??
    (platform === 'win32' && path.startsWith('\\\\') ? UNC_TIMEOUT_MS : PATH_TIMEOUT_MS)
  let timer: ReturnType<typeof setTimeout> | undefined
  const probe = (options.stat ?? fsStat)(path).then(
    () => true,
    () => false,
  )
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  try {
    return await Promise.race([probe, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** 新提到且真实存在的是只读；已授权的路径不改权限，也不存在的路径不加入。 */
export async function mergeExistingMentionedPaths(
  existing: readonly ExternalPathAccess[],
  mentioned: readonly string[],
  options: Pick<MentionedPathOptions, 'platform' | 'workDir'> & {
    pathExists?: (path: string) => Promise<boolean>
  } = {},
): Promise<{ paths: ExternalPathAccess[]; scan: ExternalPathScan }> {
  const platform = options.platform ?? process.platform
  const merged = [...existing]
  const seen = new Set(existing.map((item) => pathKey(item.path, platform)))
  const candidates: string[] = []
  for (const path of mentioned) {
    if (options.workDir !== undefined && isPathWithinDirectory(options.workDir, path, platform)) {
      continue
    }
    const key = pathKey(path, platform)
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push(path)
  }
  const check = options.pathExists ?? pathExists
  const checked = await Promise.all(
    candidates.map(async (path) => ({ path, exists: await check(path) })),
  )
  const added: string[] = []
  const missing: string[] = []
  for (const item of checked) {
    if (item.exists) {
      merged.push({ path: item.path, mode: 'read' })
      added.push(item.path)
    } else {
      missing.push(item.path)
    }
  }
  return { paths: merged, scan: { added, missing } }
}

export function externalPathPolicyEnv(paths: readonly ExternalPathAccess[]): string {
  return paths.length === 0 ? '' : JSON.stringify(paths)
}
