/**
 * 把 `/kb` 口径文档里那三个**逐字代码块**刷成最新的样子。
 *
 * 用法：`pnpm run sync:kb-profile`
 *
 * ⚠️ 块外的文字一个字不动（那部分人手写、值得保留）；块内的内容由
 *   `apps/daemon/src/slash/kb/profile-doc.ts` 生成。刷完跑 `pnpm run check`
 *   ——`apps/daemon/src/slash/kb/profile-doc.test.ts` 会逐字验证。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { profileDocBlocks, renderProfileDoc } from '../../apps/daemon/src/slash/kb/profile-doc.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const DOC = join(ROOT, 'docs', 'design', 'kb-profile.md')

const before = readFileSync(DOC, 'utf8')
const after = renderProfileDoc(before, profileDocBlocks())
if (after === before) {
  console.log('已经是新的了，一个字都没动。')
} else {
  writeFileSync(DOC, after, 'utf8')
  console.log('已更新 docs/design/kb-profile.md 里生成的块。')
}
