/**
 * **删对话时清掉平台自己写进工作目录的东西**（D374）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么只清"平台自己写的"，而且只在平台自己分配的目录里动手
 * ══════════════════════════════════════════════════════════════════
 *
 * D373 已经定了一件事：删一条记录**不删使用者的文件**。这里补的是另一半——
 * 那间屋里也有**平台自己放的**东西，记录删了它们就成了没人认领的残留：
 *
 *   · `.agentdeck/`（我们的上下文副本，D372 之后只剩历史遗留的 `rounds/`）；
 *   · `attachments/`（D337：这一轮递进来的材料，是平台复制/转换出来的）；
 *   · `material/`（D255：给生成者读的写法资料，平台从自己包里铺进去的）；
 *   · `descriptor.stateDir` / `descriptor.skills.dir`（`.claude`、`.codex` 那些注入物）。
 *
 * 而 agent 的产出（真实文件）**一个都不动**。如果清了平台的东西之后目录里什么都不剩，
 * 那这间屋就是"从没被用过"或者"只用过平台的东西"——**整个删掉**（不删的话它一定
 * 会变成 D373 那张孤儿清单里的一行，多一个人工步骤）。
 *
 * ⚠️ **只对"平台自己分配的目录"这么干**（`<workRoot>/chat-<对话 id>`）。
 *    工作目录可能是使用者自己指定的（"把它接进我的仓库"），那里面 `attachments/`、
 *    `.claude/` 完全可能是**使用者自己的**同名目录——按名字猜着删，就是在别人的仓库里
 *    动刀。所以那种目录**原样不动**，一个字节都不碰。
 */
import { lstat, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { ATTACHMENTS_DIR } from './attachments.ts'
import { MATERIAL_DIR } from './material-seed.ts'
import { CONTEXT_DIR, type ManagedPaths } from './workdir-files.ts'

/**
 * 不算"agent 的产出"、也不值得为它留一个目录的东西。
 *
 * `.DS_Store`：macOS 在 Finder 里翻过一次就会生成。留着它会让"这间屋是空的"
 * 永远判不出来（实测真机上 14 个对话目录里 14 个都有）。
 */
const NOISE = new Set(['.DS_Store', '.localized'])

export interface WorkDirCleanupResult {
  workDir: string
  /** 删掉的平台路径（相对工作目录） */
  removed: string[]
  /** 剩下的条目——这就是 agent 的产出，它决定目录本身留不留 */
  kept: string[]
  /** 整个目录被删了（只在"平台分配的目录 + 没有 agent 产出"时发生） */
  dirRemoved: boolean
  /** 没动手的原因（给人看的一句话；null = 正常处理过） */
  skipped: string | null
}

/** 平台写进工作目录的路径（相对路径），按运行时的描述表 + 我们自己的常量算。 */
export function platformPathsIn(managed: ManagedPaths): string[] {
  return [
    ...new Set([
      ...managed.dirs,
      ...managed.files,
      CONTEXT_DIR,
      ATTACHMENTS_DIR,
      MATERIAL_DIR,
    ]),
  ]
}

/**
 * 删一个路径（**不跟随软链接**）。
 *
 * `rm(path, { recursive: true })` 对软链接本来也只摘链接本身，但这里的调用者
 * 传进来的是"平台注入物的名字"——万一那个位置被人换成了指向别处的软链，
 * 我们要的是"摘掉这个链接"，而不是"顺着它去删目标"。显式 lstat 一次，读着也清楚。
 */
async function removePath(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null)
  if (info === null) return false
  if (info.isSymbolicLink()) {
    await rm(path, { force: true })
    return true
  }
  await rm(path, { recursive: true, force: true })
  return true
}

/**
 * 清掉一个工作目录里的平台残留；目录空了（且是平台分配的）就连目录一起删。
 *
 * 每一步都**不抛**：删一条记录的路由不该因为清理失败回 500（清理失败最多是
 * 留下 D373 那张清单里的一行，人还能自己删）。
 */
export async function cleanWorkDirForDelete(args: {
  workDir: string
  managed: ManagedPaths
  /** 这个目录是不是**平台自己分配**的（`conversation.workDir === null` 那一档） */
  auto: boolean
}): Promise<WorkDirCleanupResult> {
  const workDir = resolve(args.workDir)
  const out: WorkDirCleanupResult = {
    workDir,
    removed: [],
    kept: [],
    dirRemoved: false,
    skipped: null,
  }
  /**
   * ⚠️ 使用者指定的目录：**原样不动**。那里 `attachments/`、`.claude/` 可能是
   *    使用者自己的东西，按名字猜着删等于在别人的仓库里动刀。
   */
  if (!args.auto) {
    out.skipped = '使用者指定的工作目录，原样不动'
    return out
  }

  const info = await lstat(workDir).catch(() => null)
  if (info === null) {
    out.skipped = '目录不存在'
    return out
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    out.skipped = '不是普通目录'
    return out
  }

  for (const rel of platformPathsIn(args.managed)) {
    // 描述表给的都该是相对路径；真出现绝对路径 / `..` 的，宁可不删
    if (isAbsolute(rel) || rel === '' || rel.startsWith('..')) continue
    const path = join(workDir, rel)
    const inside = relative(workDir, resolve(path))
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) continue
    if (await removePath(path).catch(() => false)) out.removed.push(rel)
  }

  const rest = (await readdir(workDir).catch(() => [] as string[]))
    .filter((name) => !NOISE.has(name))
    .sort()
  out.kept = rest

  if (rest.length === 0) {
    // 平台分配的目录 + 没有 agent 产出 ⇒ 整间屋都是我们的，一起删掉
    // （含 `.DS_Store` 这类噪声：它没有内容，删掉会被系统重新生成）
    const removedDir = await rm(workDir, { recursive: true, force: true }).then(
      () => true,
      () => false,
    )
    out.dirRemoved = removedDir
  }
  return out
}
