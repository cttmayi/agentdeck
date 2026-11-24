/**
 * **随包分发的第三方技能**（`catalog/vendor/`，D278）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么有这一层
 * ══════════════════════════════════════════════════════════════════
 *
 * 内置智能体（技能生成者）要用的两份技能过去是**从 GitHub 现装**的：
 *   · `distilly`（titanwings/distilly，MIT）；
 *   · `skill-creator`（anthropics/skills 的 `skills/skill-creator`，Apache-2.0）。
 *
 * 现装的毛病：**没网就装不上**、平台功能依赖别人的仓库随时变、而且"一键安装"其实是一次
 * 网络操作（失败原因五花八门）。用户定的做法（D278）：把这些技能**按 pin vendor 进仓库**
 * （`tools/vendor/sync.mjs` 负责同步，每个子目录带 `UPSTREAM.md`：url / commit / 许可 / 内容指纹），
 * 安装时**只从本地 vendor 目录读**——不联网、来源可核、有测试盯着漂移。
 *
 * ⚠️ 我们**不改**这些内容：它是别人的（许可原文随内容一起 vendor）。要改行为请改我们的
 *   资料（`material/`）或代码，或去上游提。
 */

import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/** vendor 目录（`apps/daemon/catalog/vendor/`，随包分发）。 */
const VENDOR_ROOT = fileURLToPath(new URL('../catalog/vendor/', import.meta.url))

/**
 * 内置智能体要用的那几份技能（`name` = 装进技能库之后的名字）。
 *
 * ⚠️ 与 `tools/vendor/pins.json` 的 `name` 一一对应——`tests/vendor-sync.test.ts` 盯着这件事。
 */
export const VENDORED_DRAFT_SKILLS = [
  { name: 'distilly', dir: 'distilly' },
  { name: 'skill-creator', dir: 'skill-creator' },
] as const

export type VendoredDraftSkill = (typeof VENDORED_DRAFT_SKILLS)[number]

/** 某份 vendor 技能的本地目录（绝对路径）；不认识的名字 → `null`。 */
export function vendorSkillDir(name: string): string | null {
  const hit = VENDORED_DRAFT_SKILLS.find((s) => s.name === name)
  return hit === undefined ? null : join(VENDOR_ROOT, hit.dir)
}

/** 两份技能的本地目录（给安装路由用）。 */
export function vendoredDraftSkillDirs(): Array<{ name: string; dir: string }> {
  return VENDORED_DRAFT_SKILLS.map((s) => ({ name: s.name, dir: join(VENDOR_ROOT, s.dir) }))
}
