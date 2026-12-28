import { posix, win32, type PlatformPath } from 'node:path'

/**
 * 判断一个路径是否落在另一个目录内。
 *
 * 不按字符串前缀猜（`/a/b` 不是 `/a/bc` 的父目录），也不硬编码 `/` 或 `\`。
 * 平台默认取宿主机，但可以注入，让 macOS/Linux 上的单测直接覆盖 Windows 分支。
 */
function pathApi(platform: NodeJS.Platform): PlatformPath {
  return platform === 'win32' ? win32 : posix
}

/** 返回 root 到 candidate 的相对路径；在 root 内返回相对路径（root 自身为 `''`），否则返回 `null`。 */
export function relativeInsideDirectory(
  root: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const path = pathApi(platform)
  const relativePath = path.relative(path.resolve(root), path.resolve(candidate))
  if (relativePath === '') return ''
  if (
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    return null
  }
  return relativePath
}

/** candidate 等于 root 或位于 root 之下。 */
export function isPathWithinDirectory(
  root: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return relativeInsideDirectory(root, candidate, platform) !== null
}

/** candidate 严格位于 root 之下，不接受 root 自己。 */
export function isStrictPathWithinDirectory(
  root: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const relativePath = relativeInsideDirectory(root, candidate, platform)
  return relativePath !== null && relativePath !== ''
}

/** 两个目录相同或任意一方包含另一方。 */
export function pathsOverlap(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    isPathWithinDirectory(left, right, platform) ||
    isPathWithinDirectory(right, left, platform)
  )
}
