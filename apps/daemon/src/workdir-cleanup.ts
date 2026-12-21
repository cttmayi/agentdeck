/**
 * **删对话时清掉平台自己写进工作目录的东西**（D374 / D375）。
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
 * ══════════════════════════════════════════════════════════════════
 * D375：**谁在用这个目录**决定了这件事做不做
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的原话：「我点删除对话，为什么提示我会删除。我明明在另外一个对话中引用了此目录」。
 * 查实：那个"自动分配的目录"其实是**另一个对话的 workDir**（使用者把一个对话的目录
 * 填成了另一个对话的 `chat-<id>`）。于是"平台分配的目录 ⇒ 清空即删"这条规则会踩到
 * 别人的家：`attachments/`、`material/`、注入物都可能是**那个对话**的。
 *
 * 所以：**只要别的对话把它当自己的工作目录，这个目录就原样不动**（一个字节都不碰，
 * 连"清平台残留"也不做）——从被删的这个对话看出去，它已经不是"平台自己分配的屋"了。
 *
 * 拆成两步是给界面用的：`planWorkDirCleanup()` 只**看**（确认框要把真实结果说出来，
 * 而不是念一句"可能会删"），`applyWorkDirCleanup()` 才动手。
 */
import { lstat, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { ATTACHMENTS_DIR } from './attachments.ts'
import { MATERIAL_DIR } from './material-seed.ts'
import { resolvePathInput } from './path-input.ts'
import { CONTEXT_DIR, type ManagedPaths } from './workdir-files.ts'

/**
 * 不算"agent 的产出"、也不值得为它留一个目录的东西。
 *
 * `.DS_Store`：macOS 在 Finder 里翻过一次就会生成。留着它会让"这间屋是空的"
 * 永远判不出来（实测真机上 14 个对话目录里 14 个都有）。
 */
const NOISE = new Set(['.DS_Store', '.localized'])

/** 别的对话对同一个目录的占用（给人看的一句话里要点名）。 */
export interface WorkDirUser {
  id: string
  title: string
}

export interface WorkDirPlan {
  workDir: string
  /** 目录此刻存在吗 */
  exists: boolean
  /** 这个目录是不是**平台自己分配**的（`conversation.workDir === null` 那一档） */
  auto: boolean
  /** 还有哪些**别的**对话把它当自己的工作目录（非空 ⇒ 什么都不动） */
  sharedWith: WorkDirUser[]
  /** 目录里此刻真实存在的平台路径（相对工作目录） */
  platformPaths: string[]
  /** 清掉平台残留之后会剩下的条目——这就是 agent 的产出 */
  outputs: string[]
  /** 平台分配的 + 没有产出 + 没别人用 ⇒ 连目录一起删 */
  willRemoveDir: boolean
  /** 不动手的原因（给人看的一句话；null = 会按上面的计划处理） */
  skipped: string | null
}

export interface WorkDirCleanupResult {
  workDir: string
  /** 删掉的平台路径（相对工作目录） */
  removed: string[]
  /** 剩下的条目——这就是 agent 的产出，它决定目录本身留不留 */
  kept: string[]
  /** 整个目录被删了（只在"平台分配的目录 + 没有 agent 产出 + 没别人用"时发生） */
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
 * 只看不动：算出"删这个对话时，这个目录会变成什么样"。
 *
 * ★ 存在的理由是**确认框不许猜**：使用者点删除时，界面要能说出来
 *   "这个目录里还有 3 项产出，会留着" / "里面没有产出，目录会一起删掉"
 *   / "另一个对话还在用它，原样不动"——三句话对应三种真实结果，
 *   而一句"没有产出就删掉"的条件句，在真正要删的时候什么也没告诉人。
 */
export async function planWorkDirCleanup(args: {
  workDir: string
  managed: ManagedPaths
  auto: boolean
  sharedWith?: readonly WorkDirUser[]
}): Promise<WorkDirPlan> {
  const workDir = resolvePathInput(args.workDir)
  const sharedWith = [...(args.sharedWith ?? [])]
  const plan: WorkDirPlan = {
    workDir,
    exists: false,
    auto: args.auto,
    sharedWith,
    platformPaths: [],
    outputs: [],
    willRemoveDir: false,
    skipped: null,
  }
  /**
   * `exists` 先量准：确认框要能说"它的工作目录不存在"或者"目录在，但别人的对话在用"，
   * 两种话对应两件完全不同的事，不能混成一句"不存在"。
   */
  const info = await lstat(workDir).catch(() => null)
  if (info !== null && info.isDirectory() && !info.isSymbolicLink()) plan.exists = true

  /**
   * ⚠️ 使用者指定的目录：**原样不动**。那里 `attachments/`、`.claude/` 可能是
   *    使用者自己的东西，按名字猜着删等于在别人的仓库里动刀。
   */
  if (!args.auto) {
    plan.skipped = '使用者指定的工作目录，原样不动'
    return plan
  }
  /**
   * ★ D375：**别的对话还把它当工作目录** ⇒ 一个字节都不动。
   *   连"清平台残留"也不做：那些 `.agentdeck/`、`attachments/` 也可能是那个对话的。
   */
  if (sharedWith.length > 0) {
    plan.skipped = `还有对话在用这个目录：${sharedWith.map((u) => `「${u.title}」`).join('、')}`
    return plan
  }
  if (!plan.exists) {
    plan.skipped = info === null ? '目录不存在' : '不是普通目录'
    return plan
  }

  for (const rel of platformPathsIn(args.managed)) {
    // 描述表给的都该是相对路径；真出现绝对路径 / `..` 的，宁可不删
    if (isAbsolute(rel) || rel === '' || rel.startsWith('..')) continue
    const path = join(workDir, rel)
    const inside = relative(workDir, resolve(path))
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) continue
    if (await lstat(path).catch(() => null)) plan.platformPaths.push(rel)
  }

  /*
   * `outputs` = 清完之后**会剩下**的东西。所以要把**平台路径**也排除掉，不能只排噪声：
   * 否则计划会把 `attachments/`、`.claude/` 说成"产出"，确认框于是给出一个
   * 与执行结果相反的预告（"还有 2 项产出，目录留着"，结果目录被删）。
   * 平台路径出现在 `platformPaths` 里的有深有浅（`.claude` 与 `.claude/skills`），
   * 所以按**第一段**比对。
   */
  const platformTop = new Set(plan.platformPaths.map((rel) => rel.split('/')[0] as string))
  const present = await readdir(workDir).catch(() => [] as string[])
  plan.outputs = present.filter((name) => !NOISE.has(name) && !platformTop.has(name)).sort()
  plan.willRemoveDir = plan.outputs.length === 0
  return plan
}

/**
 * 照计划动手。**每一步都不抛**：删一条记录的路由不该因为清理失败回 500
 * （清理失败最多是留下 D373 那张清单里的一行，人还能自己删）。
 *
 * ⚠️ 删除后的"还剩什么"要**重新读一次目录**，不拿计划里那份陈旧列表：
 *    计划与动手之间可能有新文件落进来（同目录上还排着 run）。
 */
export async function applyWorkDirCleanup(plan: WorkDirPlan): Promise<WorkDirCleanupResult> {
  const out: WorkDirCleanupResult = {
    workDir: plan.workDir,
    removed: [],
    kept: [],
    dirRemoved: false,
    skipped: plan.skipped,
  }
  if (plan.skipped !== null || !plan.exists) return out

  for (const rel of plan.platformPaths) {
    const path = join(plan.workDir, rel)
    if (await removePath(path).catch(() => false)) out.removed.push(rel)
  }

  const rest = (await readdir(plan.workDir).catch(() => [] as string[]))
    .filter((name) => !NOISE.has(name))
    .sort()
  out.kept = rest

  if (plan.auto && plan.sharedWith.length === 0 && rest.length === 0) {
    // 平台分配的目录 + 没有 agent 产出 + 没别人用 ⇒ 整间屋都是我们的，一起删掉
    // （含 `.DS_Store` 这类噪声：它没有内容，删掉会被系统重新生成）
    out.dirRemoved = await rm(plan.workDir, { recursive: true, force: true }).then(
      () => true,
      () => false,
    )
  }
  return out
}
