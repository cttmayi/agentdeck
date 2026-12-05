import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { KB_DIR } from './template.ts'

/**
 * 机器真相：`<资料根>/.agentdeck/kb/state.json`
 *
 * ── 这一本账里有**两本账**（D442，使用者第三次追问之后定下来的）─────────────
 *
 *   · `files`     —— **平台**每趟扫描后写：**磁盘快照**（路径 → 大小 + 指纹）。
 *                    纯算术，不可能被跳过（"只读变化过的那几份"全靠它算）。
 *   · `ingested`  —— **智能体**用 `platform/mark.mjs` 写：**已进库**（哪份读过、指纹是哪个）。
 *   · `skipped`   —— 同上：看过、判定"不入库"的（按路径粘住，除非 `--unskip`）。
 *
 * ★ 差集的基线是 `ingested ∪ skipped`，**不是** `files` 的上一版。
 *   为什么（这一版之前的写法错在哪）：平台从前在**展开 `/kb` 的那一刻**记账，记的只能是
 *   "我看到了这些"，而"这些读过、那些建过页"是**干活之后**才知道的。于是"账本说做过、
 *   其实没做"（上一趟被打断、漏做、半途放弃）永远得靠页头 `Sources` 去反推补丁。
 *   把写的时机挪到干完之后、把笔交给智能体，这一整类问题在结构上就不存在了：
 *   **没进库的，下一趟自动还是新增。**
 *   ⚠️ 代价写在明处：漏跑 `mark.mjs` ⇒ 账本停在旧基线 ⇒ 下一趟把做过的又当新增
 *   （重读一遍、白花钱，**但不会漏内容**），而且 `check.mjs` 会报成"记了假账"。
 *
 * ★ `index.md` 仍然是**智能体**写、"给人看的表"，冲突时以它为准（那条规则写在说明书里）。
 *   从前它是唯一真相，所以必须拿它反推"做过没有"；现在有 `ingested` 这本真账，
 *   它退回它该干的活——索引。
 *
 * ⚠️ 平台在这里**只做机械动作**：走目录、算 `sha256` 前 8 位、读写这一个 JSON。
 *   它不看文件内容、不判断"这算不算知识"、不写任何页。
 */

/** 状态文件名（相对知识库目录）。 */
export const KB_STATE_FILE = 'state.json'

/** 走目录时**一律不进去**的依赖目录名（`.` 开头的目录也一律不进去）。 */
const SKIP_DIR_NAMES = new Set(['node_modules', 'vendor', 'dist', 'build', 'target'])

/**
 * 一次扫描的硬上限（**导出的**：文案里要如实报出这些数字，不能含糊说"太多了"）。
 *
 * 为什么要有上限：`/kb` 的展开是**同步挡在发送前面**的（它没返回，使用者那句话就发不
 * 出去）。一个被人误指到依赖目录的"资料目录"可能有几万份文件、几个 GB——不封顶的话
 * 界面会像卡死。封顶之后实现是"少看一点、并且**如实说没走完**"，而不是无限等。
 */
export const KB_SCAN_LIMITS = {
  /** 深过这么多层就不再往下走（防止资料目录里躺着一棵依赖树）。 */
  maxDepth: 12,
  /** 单份超过这个字节数就不算指纹（登记为"太大"）。 */
  maxHashBytes: 8 * 1024 * 1024,
  /** 一次最多算这么多份。 */
  maxFiles: 5000,
  /** 一次最多算这么多字节的哈希（约 1～2 秒的量）。 */
  maxTotalHashBytes: 64 * 1024 * 1024,
} as const

const MAX_DEPTH = KB_SCAN_LIMITS.maxDepth
const MAX_HASH_BYTES = KB_SCAN_LIMITS.maxHashBytes
const MAX_FILES = KB_SCAN_LIMITS.maxFiles
const MAX_TOTAL_HASH_BYTES = KB_SCAN_LIMITS.maxTotalHashBytes

export interface KbFileRecord {
  /** 字节数。 */
  size: number
  /** `修改时间 · sha256 前 8 位`——与 `index.md` 里要的那一串**逐字相同**。 */
  fp: string
}

export interface KbScanSkip {
  /** 相对资料根目录的路径。 */
  rel: string
  /** 为什么没算它（这句话会原样进那段话，所以必须能给人看）。 */
  reason: string
}

export interface KbScan {
  /** 键 = 相对资料根目录的路径（永远用 `/` 分隔，换平台也一致）。 */
  files: Record<string, KbFileRecord>
  skipped: KbScanSkip[]
  /** 撞到 `MAX_FILES` 了：还有文件没看（文案里要说清）。 */
  truncated: boolean
}

export interface KbState {
  /** 只认 1；将来形状变了靠它判断，而不是猜。 */
  version: 1
  /** 这份状态是什么时候拍的（ISO）。 */
  generatedAt: string
  /**
   * 上一次看的是哪些后缀。
   *
   * ★ 记这个是为了**粘住口径**（使用者 2026-12）：`/kb txt` 之后再来一句 `/kb`（不带
   *   参数、或者参数是一堆逗号），**应当继续看 txt**，而不是静默掉回默认的 `md`——
   *   掉回 md 会同时做两件错事：把整个 md 树说成"新增"，把上次的 txt 说成"删除"。
   *   旧版状态里没有这一项 ⇒ `null`，调用方回落到默认后缀。
   */
  extensions: string[] | null
  /**
   * **这次扫描看到的磁盘**（平台每趟都在展开 `/kb` 时写）。
   *
   * ⚠️ 它**不是**"做过没有"的依据（D442 起的语义划分）：它只说明"这一刻盘上有这些、
   *   指纹是这个"。做过没有看 `ingested` / `skipped`。
   */
  files: Record<string, KbFileRecord>
  /**
   * **已经进库**的那些（智能体用 `platform/mark.mjs` 写，D442）。
   *
   * ★ 为什么这个账本要由智能体写、而不是平台在展开 `/kb` 时替它写（使用者三次推到这里）：
   *   平台在**干活之前**记账，记的只能是"我看到过"，而不是"做完了"——于是"账本说做过、
   *   实际没做"这个不一致永远得靠页头去补（D440 的「还没进库」就是那条补丁）。
   *   把写的时机挪到**干完之后**，账本就是真账：被打断 / 漏做 / 半途放弃，下一趟自动
   *   重新算成"还没进库"，不需要任何推理。
   *   ⚠️ 代价写在明处：智能体漏跑 `mark.mjs` ⇒ 账本停在旧基线 ⇒ 下一轮把做过的又当新增
   *   （重读一遍、白花钱，但**不会漏内容**，而且 `check.mjs` 会把它报成"记了假账"）。
   */
  ingested: Record<string, KbIngestedRecord>
  /** 智能体判定"看过、但不入库"的（用 `mark.mjs --skip` 记；按路径粘住，除非显式 `--unskip`）。 */
  skipped: Record<string, KbSkippedRecord>
  /** 上一趟的报告（D441）。旧账本里没有这一项 ⇒ 省略，`list.mjs` 会如实说读不到。 */
  lastRun?: KbLastRun
}

/** 一份资料"已进库"的记录（指纹取的是**它被告诉的那个**，不是记账那一刻新算的）。 */
export interface KbIngestedRecord {
  fp: string
  /** 记账的本地时间。 */
  at: string
}

/** 一份"看过但不入库"的记录。 */
export interface KbSkippedRecord {
  reason: string
  at: string
}

/** 这一趟是建库还是更新（判据在 `index.ts` 的 `kbPhaseOf`）。 */
export type KbPhase = 'build' | 'update'

/**
 * 上一趟跑出来的**报告**（D441）：相位、后缀、四档差集、跳过、是否走完。
 *
 * ★ 为什么连报告一起记：清单不再塞进那段话（398 份 = 16,024 字符，而那是**数据**不是
 *   口径），改成由 `platform/list.mjs` 按需输出——它没有别的来源可读，只能读这本账。
 *   顺带的好处：下一趟排查"为什么说没变化"时，上一趟的差集还在。
 */
export interface KbLastRun {
  /** 拍这份报告的本地时间（`YYYY-MM-DDTHH:mm:ss`）。 */
  at: string
  phase: KbPhase
  extensions: string[]
  diff: KbDiff
  skipped: KbScanSkip[]
  truncated: boolean
}

export interface KbDiff {
  added: string[]
  changed: string[]
  /** 真的从磁盘上没了（页要标 `Outdated`）。 */
  deleted: string[]
  /**
   * 还在盘上、只是**不在这次后缀范围**里（旧行保留、页面不动）。
   *
   * ★ 两者必须分开（使用者 2026-12 那个问题逼出来的）：`/kb txt` 之后再来一句只看 md
   *   的 `/kb`，如果把那些 `.txt` 算成"删除"，智能体就会把好页标成过时——而硬规矩里
   *   明明写着"范围缩小 ⇒ 旧行保留、不静默删"。平台自己算错，那句规矩就被架空。
   */
  outOfScope: string[]
}

/**
 * `2025-03-14T10:22:31 · 1a2b3c4d`——时间在前、指纹在后。
 *
 * ⚠️ 时间用**本地时区**、不带 `Z`：这段字符串智能体会原样抄进 `index.md`，
 *   用 UTC 会让人对着 `ls -l` 的输出怀疑自己。
 */
/** `2025-03-14T10:22:31`（本地时间，不带 `Z`）。 */
export function formatLocalTime(time: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `${time.getFullYear()}-${p(time.getMonth() + 1)}-${p(time.getDate())}` +
    `T${p(time.getHours())}:${p(time.getMinutes())}:${p(time.getSeconds())}`
  )
}

/**
 * 把这次的口径记进账本——**只动 `extensions` 那一格**。
 *
 * ★ 为什么平台还要写账本（D443 之后账本是脚本写的，这条是唯一的例外）：
 *   使用者 2026-12 原话「`/kb txt.` 之后 `/kb ,` 我期待第二次是保持 txt 的」。粘口径要读
 *   **上一次的口径**，而那是**平台自己的决定**（不是智能体的工作、也不是磁盘事实）。
 *   若指望"上一轮智能体跑过 scan.mjs 才记得住"，一次漏跑就会静默掉回 md——把整个 md 树
 *   说成新增、上次那批 txt 说成删除（页会被标过时），正是那条抱怨本身。
 *
 * 于是账本不是"一个写者"，而是**一格一个主**（每次写都是读-改-写、只碰自己那一格）：
 *   `extensions` → 平台（口径）· `files` / `lastRun` → `scan.mjs`（磁盘事实）
 *   · `ingested` / `skipped` → 智能体（做过没有）。
 *
 * ⚠️ 失败不抛：这只是"记住口径"，写不进去最多让下一次的 `/kb` 掉回默认后缀；
 *   而抛出会让使用者那句话发不出去。
 */
export async function writeKbExtensions(workDir: string, extensions: readonly string[]): Promise<void> {
  const root = workDir.trim()
  if (root === '' || extensions.length === 0) return
  const at = join(root, KB_DIR, KB_STATE_FILE)
  let raw: Record<string, unknown> = {}
  try {
    const text = await readFile(at, 'utf8')
    const parsed = JSON.parse(text) as unknown
    if (isPlainRecord(parsed)) raw = parsed
  } catch {
    /* 没有账本就现造一份：`version` 与 `files` 是 `readKbState` 认它所需的最小骨架 */
    raw = { version: 1, generatedAt: '', files: {}, ingested: {}, skipped: {} }
  }
  raw.version = 1
  raw.extensions = [...extensions]
  try {
    await mkdir(join(root, KB_DIR), { recursive: true })
    await writeFile(at, JSON.stringify(raw, null, 2) + '\n', 'utf8')
  } catch {
    /* 见上：吞掉 */
  }
}

function isPlainRecord<T>(value: unknown): value is Record<string, T> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function readKbState(workDir: string): Promise<KbState | null> {
  const root = workDir.trim()
  if (root === '') return null
  try {
    const raw = await readFile(join(root, KB_DIR, KB_STATE_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<KbState>
    if (parsed.version !== 1) return null
    if (typeof parsed.files !== 'object' || parsed.files === null) return null
    const extensions = Array.isArray(parsed.extensions)
      ? parsed.extensions.filter((item): item is string => typeof item === 'string')
      : null
    const lastRun =
      parsed.lastRun !== undefined && typeof parsed.lastRun === 'object' && parsed.lastRun !== null
        ? parsed.lastRun
        : undefined
    /* 旧账本（D442 之前）没有这两本账 ⇒ 空：**不做自动迁移**。那 398 条记的是"看到过"，
       不是"进过库"；把它们当成已进库，正好会把真正没进库的那 266 份藏起来。 */
    const ingested = isPlainRecord<KbIngestedRecord>(parsed.ingested) ? parsed.ingested : {}
    const skipped = isPlainRecord<KbSkippedRecord>(parsed.skipped) ? parsed.skipped : {}
    return {
      version: 1,
      generatedAt: String(parsed.generatedAt ?? ''),
      extensions: extensions !== null && extensions.length > 0 ? extensions : null,
      files: parsed.files,
      ingested,
      skipped,
      ...(lastRun === undefined ? {} : { lastRun }),
    }
  } catch {
    return null
  }
}
