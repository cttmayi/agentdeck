import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { RunId } from '@agentdeck/protocol'

/**
 * 工作目录锁（D20 → D405：从"一条 run 独占"改成**按任务共享**）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 锁保护的是什么，谁跟谁串行
 * ══════════════════════════════════════════════════════════════════
 *
 * 平台只给一个工作目录、不做仓库检出 ⇒ 两个**不同任务**同时写同一目录会互相踩坏，
 * 而且不是报错而是静默损坏。所以：同一个工作目录，**不同任务之间串行**。
 *
 * 而"同一个任务内部的几条 run"（编排的并行分支、串行步骤、返工轮）可以并行——
 * 平台侧该分开的东西已经按 run 分开了（D404：受管 home 每 run 一份，技能/设置/凭据/
 * CLI 会话状态互不干扰）；工作目录里的文件冲突由**编排作者**负责（`shareDir` 那个
 * 显式开关因此被删掉：并行与否现在只取决于"是不是同一个任务"）。
 *
 * `taskId` 谁来定：
 *   · 编排里的节点 run ⇒ **这次编排运行的 id**（它们本来就是同一个任务）；
 *   · 聊天 / 任务 / 手动提交的 run ⇒ **它自己的 run id**（各自算一个任务——
 *     两次手动重跑、同一目录的两个对话、定时任务的两次触发都会排队）；
 *   · 运行时配置隔离不可用时 ⇒ 强制降级成 run id（技能会退回工作目录，
 *     任务内并行就不安全了）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 实现：每个目录一张「任务 → 引用计数」表
 * ══════════════════════════════════════════════════════════════════
 *
 *   #holders: Map<目录键, Map<taskId, count>>
 *
 *   · 同 taskId 再来 ⇒ count+1，**放行**（同一任务内并行）；
 *   · 别的 taskId 在 ⇒ 排队；等**所有**持有者都释放（表空）才唤醒。
 *
 * 用计数而不是"单个持有者"：释放顺序无关，也就不需要"释放时移交给队首"那套
 * （以前必须移交是因为单个持有者，空窗期别人可能抢走）。
 *
 * 进程内 FIFO。跨进程由数据目录锁（NFR-D-05）挡住：同一数据目录只允许一个 daemon。
 */

/**
 * 锁键：同一个目录的不同写法必须落到**同一个键**上。
 *
 * 以前直接拿 `run.workDir` 原字符串当键，于是这几种写法会互相看不见：
 *   · `/a/b` 与 `/a/b/`（尾斜杠）、`/a/./b`；
 *   · 符号链接路径与真实路径；
 *   · macOS / Windows（默认文件系统大小写不敏感）上 `/Users/x/Work` 与 `/Users/x/work`。
 * 后果不是报错，而是**两条 run 同时写同一个目录**。
 *
 * 所以键 = `realpath(workDir)`（不存在时退 `resolve`）+ 大小写归一（darwin / win32）。
 * 在大小写**敏感**的卷上，归一化会把两个真不同的目录并成一把锁——那只是"多等一会儿"，
 * 方向在安全的一侧（宁可串行，不可互相踩）。
 *
 * `platform` 可注入，测试不必依赖跑在哪个系统上。
 */
export function lockKeyFor(workDir: string, platform: NodeJS.Platform = process.platform): string {
  let canonical: string
  try {
    canonical = realpathSync(workDir)
  } catch {
    canonical = resolve(workDir)
  }
  return platform === 'darwin' || platform === 'win32' ? canonical.toLowerCase() : canonical
}

export interface WorkDirWaiter {
  runId: RunId
  taskId: string
  resolve: () => void
}

export class WorkDirLocks {
  /**
   * 目录键 → （任务 id → 这个任务现在有哪几条 run 持有）。
   *
   * 用 run id 集合而不是纯计数：同一条 run 重复 acquire 是幂等的（不会把计数加花），
   * 释放时也只认自己那一条——错配一次就是永久泄漏一把锁。
   */
  readonly #holders = new Map<string, Map<string, Set<string>>>()
  readonly #waiters = new Map<string, WorkDirWaiter[]>()

  /** 这个目录现在被哪些任务持有（诊断与测试用）。 */
  holderTasks(workDir: string): string[] {
    return [...(this.#holders.get(lockKeyFor(workDir))?.keys() ?? [])]
  }

  /**
   * 谁在占着这个目录（排队时的心跳 note 用）：任务 id 与它正在跑的那几条 run。
   *
   * 排队的人最想知道的是"还要等谁"——只报"被占用"会让人以为卡死了。
   */
  holdersOf(workDir: string): Array<{ taskId: string; runIds: string[] }> {
    const holders = this.#holders.get(lockKeyFor(workDir))
    if (holders === undefined) return []
    return [...holders.entries()].map(([taskId, runIds]) => ({ taskId, runIds: [...runIds] }))
  }

  isLocked(workDir: string): boolean {
    const holders = this.#holders.get(lockKeyFor(workDir))
    return holders !== undefined && holders.size > 0
  }

  /**
   * 尝试获取。
   *
   * @param taskId 这条 run 属于哪个"任务执行"（见文件头）。同 taskId 直接放行。
   * @returns `acquired: true` 立刻拿到；`false` 已排队，`waiting` 会在轮到时 resolve。
   */
  acquire(
    workDir: string,
    taskId: string,
    runId: RunId,
  ): { acquired: boolean; waiting?: Promise<void> } {
    const key = lockKeyFor(workDir)
    const holders = this.#holders.get(key)

    if (holders === undefined || holders.size === 0) {
      this.#holders.set(key, new Map([[taskId, new Set([runId as string])]]))
      return { acquired: true }
    }
    // ★ 同一个任务：再记一条 run，直接放行（并行分支 / 串行步骤 / 返工轮都走这里）
    const mine = holders.get(taskId)
    if (mine !== undefined) {
      if (mine.has(runId as string)) return { acquired: true } // 幂等
      mine.add(runId as string)
      return { acquired: true }
    }

    let resolveFn: (() => void) | undefined
    const waiting = new Promise<void>((resolveWait) => {
      resolveFn = resolveWait
    })
    const queue = this.#waiters.get(key) ?? []
    queue.push({ runId, taskId, resolve: resolveFn! })
    this.#waiters.set(key, queue)
    return { acquired: false, waiting }
  }

  /**
   * 释放一次持有。
   *
   * 计数到 0 时把这个任务移出；**整个目录空了**才唤醒排队者——而且把队首那个任务的
   * 全部等待者一起放行（同一个任务本来就是共享的，逐个唤醒只会多绕几圈）。
   */
  release(workDir: string, taskId: string, runId: RunId): void {
    const key = lockKeyFor(workDir)
    const holders = this.#holders.get(key)
    if (holders === undefined) return
    const mine = holders.get(taskId)
    if (mine === undefined) return
    mine.delete(runId as string)
    if (mine.size > 0) return
    holders.delete(taskId)
    if (holders.size > 0) return

    // 目录空了：放行队首那个任务的全部等待者
    this.#holders.delete(key)
    const queue = this.#waiters.get(key)
    if (queue === undefined || queue.length === 0) return
    const headTask = queue[0]!.taskId
    const admitted = queue.filter((w) => w.taskId === headTask)
    const rest = queue.filter((w) => w.taskId !== headTask)
    if (rest.length === 0) this.#waiters.delete(key)
    else this.#waiters.set(key, rest)
    this.#holders.set(key, new Map([[headTask, new Set(admitted.map((w) => w.runId as string))]]))
    for (const w of admitted) w.resolve()
  }

  /** 排队中的人数——诊断与测试用。 */
  waitingCount(workDir: string): number {
    return this.#waiters.get(lockKeyFor(workDir))?.length ?? 0
  }

  /** 取消一个排队中的 run。 */
  cancelWaiting(workDir: string, runId: RunId): boolean {
    const key = lockKeyFor(workDir)
    const queue = this.#waiters.get(key)
    if (!queue) return false
    const index = queue.findIndex((w) => w.runId === runId)
    if (index === -1) return false
    queue.splice(index, 1)
    if (queue.length === 0) this.#waiters.delete(key)
    return true
  }
}
