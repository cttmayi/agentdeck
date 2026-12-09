/**
 * **仓库根定位**（一处实现，两个调用方：技能清单、使用指南）。
 *
 * 定位方式是**向上找 `pnpm-workspace.yaml`**（本仓库的 monorepo 标记），而不是写死
 * 相对本文件的 `../..`：后者在打包/移动目录之后会指到别处，而且指错了不会报错。
 *
 * 找不到（例如只把 daemon 目录拷出去部署）就退回**本文件所在包**——那时调用方会因为
 * 文件不在而**明确说"不在了：<路径>"**，而不是静默给出空表（"读不到"与"是空的"
 * 必须是两件能分开的事）。
 *
 * ⚠️ D494：这段原来只写在 `skill-list.ts` 里（私有函数）。使用指南要读 `docs/guide/`
 *   时如果抄第二份，"向上找几层""找不到退回哪里"就会有两个答案——所以抽到这里。
 */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 仓库根 + 若干段路径。 */
export function repoFile(...segments: string[]): string {
  const here = dirname(fileURLToPath(import.meta.url))
  let dir = here
  for (let i = 0; i < 6; i += 1) {
    try {
      // 存在即仓库根（只 stat 一次，不起同步 IO 循环）
      // eslint-disable-next-line no-restricted-syntax
      if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return join(dir, ...segments)
    } catch {
      // 探测失败不致命：继续往上
    }
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return join(here, '..', '..', ...segments)
}
