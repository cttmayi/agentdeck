/**
 * **daemon 自己的日志文件**（D281）——`<dataDir>/logs/daemon/daemon-YYYY-MM-DD.log`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有它
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者把"日志"定义得很清楚：**只为排查软件问题用的东西**（"我指的日志主要是为软件
 * DEBUG 用的"）。按这个口径，平台过去缺了另一半：
 *
 *   · run 的流水（`logs/…/runs/<runId>.jsonl`）有——那是 agent 跑的过程；
 *   · **daemon 自己的输出没有**：启动对账、存储迁移、`⚠ 环境有问题`、随包技能装上没有……
 *     全部只打终端。用 systemd / 双击启动 / 关掉终端，这些字就永远消失了，而
 *     它们恰恰是"软件为什么不按预期工作"的第一手材料。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三条规矩
 * ══════════════════════════════════════════════════════════════════
 *
 *   ① **只写日志，不写数据**：这个文件**删掉不影响任何功能**（D281 的分层判据）。
 *      功能要的东西在 `db/` 与各实体目录里。
 *   ② **按天切、只留最近 N 天**：一个长跑的 daemon 不该把磁盘写满。轮转在**写入时**
 *      判断（跨天就换文件），清理在**打开时**做一次（留最新的 N 个）。刻意**不做**
 *      定时器：一个只在启动时跑一次的清理，不会因为"忘了关"而留着后台句柄。
 *   ③ **写不进去不许影响启动**：日志是辅助，磁盘满了/权限不对时只把这一句报到终端，
 *      daemon 照常起来（一个因为写不了日志而启动失败的服务，是本末倒置）。
 */

import { appendFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** 文件名前缀：`daemon-2026-11-25.log`。 */
const FILE_PREFIX = 'daemon-'

/** 默认保留几天（含今天）。 */
export const DEFAULT_KEEP_DAYS = 7

/** 一天的文件名（本地时间；人看日志时脑子里是本地日期）。 */
export function daemonLogFileName(now: number): string {
  const d = new Date(now)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${FILE_PREFIX}${y}-${m}-${day}.log`
}

/** 一行日志的样子：`[2026-11-25T10:00:00.000Z] <内容>`。 */
export function formatDaemonLogLine(at: number, message: string): string {
  return `[${new Date(at).toISOString()}] ${message}\n`
}

export type DaemonLog = {
  /** 当前正在写的文件（跨天会变——启动横幅与排查看它）。 */
  readonly path: string
  /** 写一行（自带时间戳）。写不进去只报一次、不抛。 */
  info(message: string): void
  /** 关掉（只是清状态；追加写没有长开句柄）。 */
  close(): Promise<void>
}

/**
 * 打开一个按天切分的 daemon 日志。
 *
 * @param dir 日志目录（`<dataDir>/logs/daemon`）
 * @param keep 保留天数（含今天）；`0` = 不清理
 * @param now 取时间（测试注入，缺省 `Date.now`）
 */
export async function openDaemonLog(opts: {
  dir: string
  keep?: number
  now?: () => number
}): Promise<DaemonLog> {
  const keep = opts.keep ?? DEFAULT_KEEP_DAYS
  const now = opts.now ?? Date.now

  let filePath = join(opts.dir, daemonLogFileName(now()))
  let day = daemonLogFileName(now())
  let broken = false
  /**
   * ★ 写入要**串行**（2026-11，D293 顺带修的真缺陷）。
   *
   * 原来是 `void appendFile(...)`：两次 `info()` 紧挨着调用时，两个 appendFile 会**并发**
   * 打开同一个文件，完成顺序没有保证 ⇒ 日志里那两行可以反过来。而这条日志的全部用途
   * 就是"事后按时间戳把发生过的事排出来"（`daemon-log.test.ts` 的判据原话），顺序反了
   * 就等于是坏日志。全量并发跑测试时**真的红过一次**（判据等第二行、看到它时第一行
   * 还没落盘），复现方式就是两次 `info()`。
   *
   * 用一条 Promise 链：每次写排在上一次后面。`target` 在**调用这一刻**定下来——
   * 跨天之后 `filePath` 已经换到新文件了，那一行仍属于它发生的那一天。
   */
  let chain: Promise<unknown> = Promise.resolve()

  try {
    await mkdir(opts.dir, { recursive: true })
    await pruneOldLogs(opts.dir, keep)
  } catch {
    // 目录建不出来：下面的写入会再失败一次，由那个 catch 统一报
  }

  /**
   * 清理：只认 `daemon-*.log`，按名字（日期）排序留最新的 `keep` 个。
   * 名字里的日期是零填充的，所以**字典序 = 时间序**，不需要读文件内容。
   */
  async function pruneOldLogs(dir: string, keepDays: number): Promise<void> {
    if (keepDays <= 0) return
    let names: string[]
    try {
      names = (await readdir(dir)).filter((n) => n.startsWith(FILE_PREFIX) && n.endsWith('.log'))
    } catch {
      return
    }
    if (names.length <= keepDays) return
    names.sort()
    const stale = names.slice(0, Math.max(0, names.length - keepDays))
    for (const name of stale) {
      await rm(join(dir, name), { force: true }).catch(() => {})
    }
  }

  return {
    get path() {
      return filePath
    },
    info(message: string): void {
      if (broken) return
      const at = now()
      // 跨天 ⇒ 换文件（一个长跑的 daemon 不该把三个月写进同一天的名字里）
      const today = daemonLogFileName(at)
      const rotated = today !== day
      if (rotated) {
        day = today
        filePath = join(opts.dir, today)
      }
      /**
       * 跨天顺手清一次（一天最多一次）——但必须**在新文件写出来之后**再清：
       * 先清的话，这一轮数到的还是"老的 N 个"，清完再建新文件就多出一个
       * （实测：跨天之后目录里是 8 个而不是 7 个）。
       */
      const prune = (): void => {
        if (rotated) void pruneOldLogs(opts.dir, keep)
      }
      const target = filePath
      chain = chain
        .then(() => appendFile(target, formatDaemonLogLine(at, message)))
        .then(prune)
        .catch((err: unknown) => {
          // 只报一次：磁盘满了的时候每一行都报一次，等于把终端刷爆
          broken = true
          process.stderr.write(`[警告] daemon 日志写不进去（${target}）：${String(err)}\n`)
        })
    },
    async close(): Promise<void> {
      // 追加写是"开→写→关"，没有常开句柄；这里只是等最后一次写落盘的礼貌做法
      await chain
      await stat(filePath).catch(() => {})
    },
  }
}
