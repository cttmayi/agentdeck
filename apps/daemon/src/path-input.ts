import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

/**
 * 外部路径输入只有这一套解释。
 *
 * Windows 会把 `/C:/…`、`\C:\…` 当作带盘符的绝对路径；但 `win32.resolve()`
 * 还会把盘符前那个分隔符当成“当前盘根”，最终拼出 `D:\C:\…`，文件自然找不到。
 * 盘符路径本身已经绝对，前导分隔符只可能是跨工具传递时多出来的，去掉即可。
 *
 * 只在 Windows 归一：POSIX 上 `/C:/…` 仍可能是一个真实存在的目录名。
 */
export function normalizePathInput(
  input: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return input
  return input.replace(/^[\\/]+(?=[A-Za-z]:[\\/])/, '')
}

function pathApiFor(platform: NodeJS.Platform): typeof posix | typeof win32 {
  return platform === 'win32' ? win32 : posix
}

export interface UserPathInputOptions {
  homeDir?: string
  platform?: NodeJS.Platform
}

/**
 * `~` 展开只为外部路径输入服务。返回 `null` 表示这不是 home 简写；调用方继续按
 * 普通路径处理。Windows 的盘符前缀归一在这里一并完成，避免每个入口各写一份。
 */
export function expandHomePathInput(
  input: string,
  options: UserPathInputOptions = {},
): string | null {
  const platform = options.platform ?? process.platform
  const normalized = normalizePathInput(input, platform)
  const home = options.homeDir ?? homedir()
  if (normalized === '~') return home
  if (normalized.startsWith('~/') || normalized.startsWith('~\\')) {
    return pathApiFor(platform).join(home, normalized.slice(2))
  }
  return null
}

/** 外部路径在判断绝对性、拼进真实路径之前都要经过这里：盘符前缀与 `~` 只解释一次。 */
export function normalizeUserPathInput(
  input: string,
  options: UserPathInputOptions = {},
): string {
  return expandHomePathInput(input, options) ?? normalizePathInput(input, options.platform)
}

/** 按注入的平台判断绝对路径；macOS 上也能钉住 Windows 的盘符语义。 */
export function isAbsolutePathInput(
  input: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return pathApiFor(platform).isAbsolute(normalizePathInput(input, platform))
}

export interface ResolvePathInputOptions extends UserPathInputOptions {
  base?: string
}

/** 把外部路径按注入的平台解析成绝对路径；base 与 home 的语义也只在这一处决定。 */
export function resolvePathInput(
  input: string,
  options: ResolvePathInputOptions = {},
): string {
  const platform = options.platform ?? process.platform
  const prepared = normalizeUserPathInput(input, options)
  return options.base === undefined
    ? pathApiFor(platform).resolve(prepared)
    : pathApiFor(platform).resolve(options.base, prepared)
}
