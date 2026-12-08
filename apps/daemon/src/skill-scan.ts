/**
 * **按需扫描工作目录里的技能**（新功能，D492）：不预设落点，只看形状。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有它（与 `skills-draft/` 那条的关系）
 * ══════════════════════════════════════════════════════════════════
 *
 * `skills-draft/` 那条是**生成者按我们的约定写**（D324）：路径固定、名字取目录名、
 * 只有「技能生成者」的对话能收。它服务的是内置生成者，零点击、确定性好。
 *
 * 但**第三方 skill**（例如 Anthropic 的 `skill-creator`）没有理由知道那条约定：它会按
 * 自己的习惯写到 `cwd/<名字>/`、`build/<名字>/` 或者干脆问使用者写哪。硬让它遵守约定，
 * 要么改它的指令、要么在每次对话里加提示——那都是"靠记得"。
 *
 * 所以这条把顺序反过来：**agent 写在哪都行，平台去看它的形状**——目录里有 `SKILL.md`
 * 就是一个技能。判据从"路径约定"变成"形状判据"，这才是稳的。
 *
 * ⚠️ 两条路**故意不同**，不要合并：`skills-draft/` 是生成者的产物（名字=目录名）；
 *    扫描是使用者在自己目录里发现技能（名字=frontmatter，见 `skill-candidate.ts`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三条上限（与 `/kb` 的 `KB_SCAN_LIMITS` 同一条纪律）
 * ══════════════════════════════════════════════════════════════════
 *
 * 工作目录里可能躺着一棵依赖树或几千帧视频。所以：
 *   · 深度 ≤ 4 层（`skills-draft/x`、`build/x`、`out/2026-12/x` 都够）；
 *   · 走过的目录 ≤ 2000；
 *   · 命中 ≤ 50。
 * 撞上任何一条都**如实带回去**（`hitLimit`）——静默截断在这里是最坏的一种成功：
 * 使用者会以为"就这么几个技能"，而其实还有没扫到的。
 *
 * 只 `stat`，不读内容（毫秒级）；不写盘、不持久化（它是工作目录的派生视图，
 * 每次点都重算——与 `/kb` 要 `state.json` 算差集不是一回事）。
 */

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { SKILL_DRAFT_DIR } from './skill-maker.ts'

/** 一次扫描的上限。**改这里就是改口径**，判据钉着三个值。 */
export const SKILL_SCAN_LIMITS = {
  /** 深过这么多层就不再往下走。 */
  maxDepth: 4,
  /** 一次最多走过这么多目录。 */
  maxDirs: 2000,
  /** 一次最多命中这么多技能。 */
  maxHits: 50,
} as const

/**
 * 不进这些目录：它们是**产出/材料/缓存**，不是技能。
 * （`.git`/`.claude` 这类以点开头的本来就跳过。）
 *
 * 其中两条是**使用者点名**加的，各有具体理由：
 *   · `skills-draft/`——那是 `draft` 那条路的地盘（每轮自动出现、库名取目录名）；
 *     扫描再列一遍就会让**同一份技能出现两次**，而两条路的"名字从哪来"还不一样，
 *     同一个目录在两张卡上显示不同的名字，看着就像两个技能；
 *   · `material/`——材料区（随包资料/素材），扫它只会把一堆参考资料当成候选刷出来。
 */
const SKIP_DIRS = new Set([
  'node_modules',
  'attachments',
  'dist',
  'coverage',
  // 与 `SKILL_DRAFT_DIR` 同一个名字：那条路自己会列，这里不重复
  SKILL_DRAFT_DIR,
  'material',
])

/** 撞上的是哪一条上限（`null` = 没撞）。 */
export type SkillScanLimit = 'depth' | 'dirs' | 'hits' | null

export interface SkillScanResult {
  /** 命中技能的**相对工作目录**的路径（`/` 分隔，按名字排序）。 */
  paths: string[]
  /** 实际走过了多少个目录（界面要如实说"扫了多少"）。 */
  dirs: number
  /** 撞上哪条上限；`null` = 全扫完了。 */
  hitLimit: SkillScanLimit
}

/**
 * 排序：**按码位**（`<`/`>`），不用 `localeCompare`——后者依赖运行环境的语言设置，
 * 同一份目录树在不同机器上顺序会飘，界面顺序与判据都跟着飘。
 */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** 一个目录里是不是有 `SKILL.md`（大小写两种都认：第三方写 `Skill.md` 也不是不可能）。 */
async function hasSkillMd(absDir: string): Promise<boolean> {
  let names: string[]
  try {
    names = await readdir(absDir)
  } catch {
    return false
  }
  return names.some((name) => name.toLowerCase() === 'skill.md')
}

/**
 * 扫工作目录，返回"含 `SKILL.md` 的目录"们。
 *
 * **一个 `SKILL.md` = 一个技能的根**：命中之后**不再往里钻**——否则
 * `x/references/y/SKILL.md` 会被当成第二个技能，而它其实是第一个技能的一部分。
 */
export async function scanSkillDirs(workDir: string): Promise<SkillScanResult> {
  const paths: string[] = []
  let dirs = 0
  let hitLimit: SkillScanLimit = null

  const walk = async (rel: string, depth: number): Promise<void> => {
    if (hitLimit !== null) return
    if (depth > SKILL_SCAN_LIMITS.maxDepth) {
      hitLimit = 'depth'
      return
    }
    const abs = rel === '' ? workDir : join(workDir, rel)
    if (await hasSkillMd(abs)) {
      if (rel !== '') {
        if (paths.length >= SKILL_SCAN_LIMITS.maxHits) {
          hitLimit = 'hits'
          return
        }
        paths.push(rel)
      }
      return // ★ 命中即根：不再往里走
    }
    let names: string[]
    try {
      names = await readdir(abs)
    } catch {
      return
    }
    names.sort(byCodeUnit)
    for (const name of names) {
      if (hitLimit !== null) return
      if (name.startsWith('.')) continue
      if (SKIP_DIRS.has(name)) continue
      const childRel = rel === '' ? name : `${rel}/${name}`
      let info
      try {
        info = await stat(join(abs, name))
      } catch {
        continue // 坏一条不牵连别的
      }
      if (!info.isDirectory()) continue
      dirs += 1
      if (dirs > SKILL_SCAN_LIMITS.maxDirs) {
        hitLimit = 'dirs'
        return
      }
      await walk(childRel, depth + 1)
    }
  }

  await walk('', 0)
  paths.sort(byCodeUnit)
  return { paths, dirs, hitLimit }
}
