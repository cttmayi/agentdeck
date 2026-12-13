/**
 * **资源根定位**（一处实现：技能清单、使用指南、版本信息都读它）。
 *
 * 定位方式是**向上找仓库 / 包的标记**，而不是写死相对本文件的 `../..`：后者在打包/移动
 * 目录之后会指到别处，而且指错了不会报错。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★ D538：两个标记（开发 = 仓库根 / 安装 = 包根）
 * ══════════════════════════════════════════════════════════════════
 *
 *   · **开发**：往上找 `pnpm-workspace.yaml`（monorepo 标记）——就是仓库根；
 *   · **安装**（`npm i -g ./agentdeck-x.y.z.tgz` 装出来的 bundle）：没有那个文件，
 *     但**包根有一份 `package.json` 且 `name === 'agentdeck'`**——那一条同样唯一：
 *     子包叫 `@agentdeck/daemon`，不会撞。
 *
 * 打包产物刻意让 `import.meta.url` 的相对结构不变（bundle 在 `<包>/dist/agentdeck.mjs`，
 * 资源也按同样的相对位置摆：`catalog/`、`docs/guide/`、`dist/` 的界面产物），所以除了这
 * 一处"根在哪"，别的路径都不必知道自己是开发还是安装。
 *
 * 找不到就退回**本文件所在包**——那时调用方会因为文件不在而**明确说"不在了：<路径>"**，
 * 而不是静默给出空表（"读不到"与"是空的"必须是两件能分开的事）。
 *
 * ⚠️ D494：这段原来只写在 `skill-list.ts` 里（私有函数）。使用指南要读 `docs/guide/`
 *   时如果抄第二份，"向上找几层""找不到退回哪里"就会有两个答案——所以抽到这里。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 包的 `name`（开发时是仓库根、安装后是包根，两处都是这个值）。 */
export const ROOT_PACKAGE_NAME = 'agentdeck'

/** 这个目录是不是根：仓库标记，或者"名字对得上"的 package.json。 */
function isRootLike(dir: string): boolean {
  try {
    // eslint-disable-next-line no-restricted-syntax -- 根探测是"一次判断"，不是热路径上的同步 IO
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return true
  } catch {
    return false
  }
  try {
    const raw = readFileSync(join(dir, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return (
      parsed !== null &&
      typeof parsed === 'object' &&
      (parsed as Record<string, unknown>)['name'] === ROOT_PACKAGE_NAME
    )
  } catch {
    // 没有 / 读不了 / 不是 JSON：不是根
    return false
  }
}

/** 资源根 + 若干段路径。 */
export function repoFile(...segments: string[]): string {
  const here = dirname(fileURLToPath(import.meta.url))
  let dir = here
  for (let i = 0; i < 8; i += 1) {
    if (isRootLike(dir)) return join(dir, ...segments)
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return join(here, '..', '..', ...segments)
}
