/**
 * **把平台文件落进工作目录**（`/kb` 展开时顺手做的事）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 形状：`<工作目录>/.agentdeck/kb/platform/`
 * ══════════════════════════════════════════════════════════════════
 *
 *   `guide.md`   ← `renderKbGuide()` 的全文（全部口径细节）
 *   `check.mjs`  ← `KB_CHECK_SCRIPT`（自检脚本，只读）
 *   `stamp.mjs`  ← `KB_STAMP_SCRIPT`（指纹盖章：按账本填页头 `Witnessed`）
 *   `list.mjs`   ← `KB_LIST_SCRIPT`（清单：从账本里打出这趟的文件清单，只读）
 *   `mark.mjs`   ← `KB_MARK_SCRIPT`（记账：智能体写 `ingested` / `skipped` 唯一的笔）
 *   `scan.mjs`   ← `KB_SCAN_SCRIPT`（扫目录 / 算指纹 / 算差集 / 写快照，D443 从平台搬来的）
 *
 * 这跟 D255（`material-seed.ts`：把生成资料复制进工作目录）是同一条路，使用者当初的话
 * 这次也适用于 `/kb`：「可以复制一下文件到工作目录中…让返回 prompt 变得简单」。
 *
 * ⚠️ **每次覆盖写、且只在内容变了才写**：
 *   · 每次覆盖 = 口径改了下一轮就是新的（不用重启 daemon、也不会有"老工作区永远是老口径"
 *     那种 D143 式的坑）；内容一样就不写 = 不白白改 mtime（人看"这库什么时候动过"时不会被打乱）；
 *   · 板上的平台文件是**平台的**：智能体只读，`guide.md` 抬头上就写着"改了下次会被覆盖"。
 *
 * ⚠️ 失败**不许把命令拦下来**：写不了（权限 / 磁盘满）就返回 `false`，调用方把说明书**全文
 *   贴进那段话**里兜底——绝不能出现"文档说去哪儿读、而那儿什么都没有"。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KB_CHECK_SCRIPT } from './check-script.ts'
import { KB_LIST_SCRIPT } from './list-script.ts'
import { KB_MARK_SCRIPT } from './mark-script.ts'
import { KB_SCAN_SCRIPT } from './scan-script.ts'
import { KB_STAMP_SCRIPT } from './stamp-script.ts'
import {
  KB_DIR,
  KB_GUIDE_FILE,
  KB_CHECK_FILE,
  KB_STAMP_FILE,
  KB_LIST_FILE,
  KB_MARK_FILE,
  KB_SCAN_FILE,
  renderKbGuide,
} from './template.ts'

/** 平台文件在磁盘上的相对路径（相对工作目录）。 */
export const KB_GUIDE_REL = `${KB_DIR}/${KB_GUIDE_FILE}`
export const KB_CHECK_REL = `${KB_DIR}/${KB_CHECK_FILE}`
export const KB_STAMP_REL = `${KB_DIR}/${KB_STAMP_FILE}`
export const KB_LIST_REL = `${KB_DIR}/${KB_LIST_FILE}`
export const KB_MARK_REL = `${KB_DIR}/${KB_MARK_FILE}`
export const KB_SCAN_REL = `${KB_DIR}/${KB_SCAN_FILE}`

/** 一份平台文件的落盘结果（给判据用：`written` 说这次到底动没动盘）。 */
export interface KbPlatformWrite {
  /** 两个文件都确实在盘上（写成功或本来就一致）。 */
  ok: boolean
  /** 这一次真的写了哪几个（空 = 内容本来就一致）。 */
  written: string[]
}

/** 内容变了才写；返回这一次写了哪几个。 */
function writeIfChanged(path: string, text: string, written: string[]): void {
  try {
    if (readFileSync(path, 'utf8') === text) return
  } catch {
    /* 文件不在 / 读不了 ⇒ 直接写 */
  }
  writeFileSync(path, text, 'utf8')
  written.push(path)
}

/**
 * 落盘并返回结果。**同步**：它发生在命令展开时，挡在发送之前，所以必须短。
 * 两个小文件、写不写取决于内容是否变化——常态是"什么都不写"。
 */
export function ensureKbPlatformFiles(workDir: string): KbPlatformWrite {
  const dir = join(workDir, KB_DIR, 'platform')
  const written: string[] = []
  try {
    mkdirSync(dir, { recursive: true })
    writeIfChanged(join(workDir, KB_GUIDE_REL), renderKbGuide(), written)
    writeIfChanged(join(workDir, KB_CHECK_REL), KB_CHECK_SCRIPT, written)
    writeIfChanged(join(workDir, KB_STAMP_REL), KB_STAMP_SCRIPT, written)
    writeIfChanged(join(workDir, KB_LIST_REL), KB_LIST_SCRIPT, written)
    writeIfChanged(join(workDir, KB_MARK_REL), KB_MARK_SCRIPT, written)
    writeIfChanged(join(workDir, KB_SCAN_REL), KB_SCAN_SCRIPT, written)
    return { ok: true, written }
  } catch {
    return { ok: false, written: [] }
  }
}

/** 只为判据/诊断：这两个文件该有的内容。 */
export function kbPlatformFileText(): {
  guide: string
  check: string
  stamp: string
  list: string
  mark: string
  scan: string
} {
  return {
    guide: renderKbGuide(),
    check: KB_CHECK_SCRIPT,
    stamp: KB_STAMP_SCRIPT,
    list: KB_LIST_SCRIPT,
    mark: KB_MARK_SCRIPT,
    scan: KB_SCAN_SCRIPT,
  }
}
