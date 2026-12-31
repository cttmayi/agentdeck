import { isPathWithinDirectory } from '@agentdeck/path-containment'
import type { Conversation } from '@agentdeck/protocol'
import { isAbsolutePathInput, normalizeUserPathInput, resolvePathInput } from './path-input.ts'

export type ExternalPathAccess = NonNullable<Conversation['externalPaths']>[number]

export interface MentionedPathOptions {
  platform?: NodeJS.Platform
  homeDir?: string
  workDir?: string
}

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

/** 新提到的是只读；重复提到已有项不改它的权限，尤其不能把读写降回只读。 */
export function mergeMentionedPaths(
  existing: readonly ExternalPathAccess[],
  mentioned: readonly string[],
  options: Pick<MentionedPathOptions, 'platform' | 'workDir'> = {},
): ExternalPathAccess[] {
  const platform = options.platform ?? process.platform
  const merged = [...existing]
  const seen = new Set(existing.map((item) => pathKey(item.path, platform)))
  for (const path of mentioned) {
    if (options.workDir !== undefined && isPathWithinDirectory(options.workDir, path, platform)) {
      continue
    }
    const key = pathKey(path, platform)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push({ path, mode: 'read' })
  }
  return merged
}

export function externalPathPolicyEnv(paths: readonly ExternalPathAccess[]): string {
  return paths.length === 0 ? '' : JSON.stringify(paths)
}
