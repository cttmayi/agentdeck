import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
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

export function formatFingerprint(mtime: Date, sha8: string): string {
  return `${formatLocalTime(mtime)} · ${sha8}`
}

/** 路径一律用 `/`：状态文件是跨平台的，别让 `\` 混进来。 */
function toRel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/')
}

function hasExtension(name: string, extensions: readonly string[]): boolean {
  const lower = name.toLowerCase()
  return extensions.some((ext) => lower.endsWith(`.${ext}`))
}

/** `sha256` 前 8 位。流式读：上限之内也不整份进内存。 */
async function sha8Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve())
  })
  return hash.digest('hex').slice(0, 8)
}

/**
 * 走一遍目录，算出口径内每一份文件的指纹。
 *
 * 三条固定规则（都是"不该由模型来判断"的那一类）：
 *   ① 只看后缀在清单里的普通文件；**符号链接不跟随**（可能指向目录外、也可能成环）；
 *   ② 不进去的目录：`.agentdeck`（平台自己的产出）、任何 `.` 开头的目录（`.git` /
 *      `.venv` / `.cache` 这类工具目录），以及 `node_modules` 一类依赖目录；
 *   ③ 超过 8MB 的不算指纹（登记为"太大"），走不完 5000 份就停下并如实说。
 *
 * ⚠️ 这里**不读内容做任何判断**——只算哈希。哪些算知识、要不要合并成页，仍归智能体。
 */
export async function scanKbTree(
  workDir: string,
  extensions: readonly string[],
): Promise<KbScan> {
  const root = workDir.trim()
  const scan: KbScan = { files: {}, skipped: [], truncated: false }
  if (root === '') return scan
  let hashedBytes = 0

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (scan.truncated) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (err) {
      scan.skipped.push({ rel: toRel(root, dir) || '.', reason: `读不了这个目录（${shortReason(err)}）` })
      return
    }
    // 稳定顺序：同一份目录两次扫出来的清单要能直接 diff
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (scan.truncated) return
      const abs = join(dir, entry.name)
      const rel = toRel(root, abs)
      if (entry.isSymbolicLink()) {
        // 只报"口径内"的那种链接：目录里混着大量别的链接时，别把话说满
        if (hasExtension(entry.name, extensions)) {
          scan.skipped.push({ rel, reason: '符号链接，没有跟随（可能指向这个目录之外）' })
        }
        continue
      }
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SKIP_DIR_NAMES.has(entry.name)) continue
        if (depth >= MAX_DEPTH) {
          scan.skipped.push({ rel, reason: `目录太深（超过 ${MAX_DEPTH} 层），没有再往下走` })
          continue
        }
        await walk(abs, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (!hasExtension(entry.name, extensions)) continue
      if (Object.keys(scan.files).length >= MAX_FILES) {
        scan.truncated = true
        return
      }
      try {
        const info = await stat(abs)
        if (info.size > MAX_HASH_BYTES) {
          scan.skipped.push({ rel, reason: `太大（${Math.round(info.size / 1024)} KB），没有算指纹` })
          continue
        }
        if (hashedBytes + info.size > MAX_TOTAL_HASH_BYTES) {
          // 额度用完了：**如实停下**，别让一次 `/kb` 把发送卡上几分钟
          scan.truncated = true
          scan.skipped.push({
            rel,
            reason: `这一趟的扫描额度（${Math.round(MAX_TOTAL_HASH_BYTES / 1024 / 1024)} MB）用完了，没有算指纹`,
          })
          continue
        }
        hashedBytes += info.size
        const sha8 = await sha8Of(abs)
        scan.files[rel] = { size: info.size, fp: formatFingerprint(info.mtime, sha8) }
      } catch (err) {
        scan.skipped.push({ rel, reason: `读不了（${shortReason(err)}）` })
      }
    }
  }

  await walk(root, 0)
  return scan
}

/** 读上一次的状态。读不出来（没写过 / 写坏了）⇒ `null`：调用方按"没有基线"处理。 */
function isPlainRecord(value: unknown): value is Record<string, never> {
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
    const ingested = isPlainRecord(parsed.ingested) ? parsed.ingested : {}
    const skipped = isPlainRecord(parsed.skipped) ? parsed.skipped : {}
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

/**
 * 把这一次看到的磁盘写进状态。
 *
 * ⚠️ **失败不抛**：状态只是加速器，写不进去最多让下一次的差集变大（多读几份）；
 *   而"命令展开失败"会让使用者那句话发不出去。两害相权，这里吞掉。
 */
export async function writeKbState(
  workDir: string,
  scan: KbScan,
  extensions: readonly string[],
  /** 这一趟的报告（`platform/list.mjs` 要读它；不传就只记磁盘与后缀）。 */
  lastRun?: Omit<KbLastRun, 'at'>,
): Promise<void> {
  const root = workDir.trim()
  if (root === '') return
  const previous = (await readKbState(root)) ?? { ingested: {}, skipped: {} }
  const state: KbState = {
    version: 1,
    // 与指纹里的时间同一口径：本地时间，人能对着看
    generatedAt: formatLocalTime(new Date()),
    extensions: [...extensions],
    files: scan.files,
    /*
     * ★ 这两本是**智能体的账**（`mark.mjs` 写的）：平台每趟只更新 `files`（磁盘快照），
     *   绝不动它们——否则"做完了没有"又变成平台替智能体猜。
     */
    ingested: previous.ingested,
    skipped: previous.skipped,
    ...(lastRun === undefined ? {} : { lastRun: { at: formatLocalTime(new Date()), ...lastRun } }),
  }
  try {
    // ⚠️ 目录可能还不存在（第一趟真正干活的是智能体，它会晚一步创建知识库目录）——
    //    这里自己建：**账本该由平台自己保住**。少了这一步，第一次建库那趟就记不上账，
    //    第二次又会说"398 份全是新增"（白读一遍整个目录）。
    const dir = join(root, KB_DIR)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, KB_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  } catch {
    // 见上：加速器写不进去就算了（差集只会变大，不会漏读）
  }
}

/**
 * 与上一次比对，得出三类变化。
 *
 * ★ 判"变了"的**唯一依据是 `fp`**（`mtime · sha256 前 8 位`）：只 `touch` 过也算一次
 *   "动过"（指纹里带着 mtime，那正是要的）；内容与时间都没变的文件绝不会进清单。
 *
 * ⚠️ 顺序有讲究：按路径排序，两次跑出来的清单可以直接用眼比。
 */
export function diffKbFiles(
  prev: KbState | null,
  next: KbScan,
  /** 账本里那些这次没扫到的，**盘上还有没有**（区分"删了"与"范围外"）。 */
  stillOnDisk: ReadonlySet<string> = new Set(),
): KbDiff {
  /*
   * ★★ D442：基线是 **`ingested` ∪ `skipped`**（智能体的账），不是 `prev.files`（平台的旧快照）。
   *   `prev.files` 只说明"上一次扫描时盘上有什么"，拿它比就永远修不掉"账本说做过、其实没做"
   *   这个老毛病。拿"已进库"比，语义才对：**没进库的（含上一趟被打断没记上的）都还是新增**。
   *   被 `--skip` 过的按路径粘住：除非它被显式 `--unskip`，否则不再回到"待处理"（它就是
   *   智能体判断过"不入库"的那些）。
   */
  const ingested = prev?.ingested ?? {}
  const skippedRegistry = prev?.skipped ?? {}
  const added: string[] = []
  const changed: string[] = []
  const deleted: string[] = []
  const outOfScope: string[] = []
  for (const [rel, record] of Object.entries(next.files)) {
    if (Object.hasOwn(skippedRegistry, rel)) continue
    const before = ingested[rel]
    if (before === undefined) added.push(rel)
    else if (before.fp !== record.fp) changed.push(rel)
  }
  for (const rel of Object.keys(ingested)) {
    if (next.files[rel] !== undefined) continue
    if (stillOnDisk.has(rel)) outOfScope.push(rel)
    else deleted.push(rel)
  }
  return {
    added: added.sort(),
    changed: changed.sort(),
    deleted: deleted.sort(),
    outOfScope: outOfScope.sort(),
  }
}

/**
 * 上一次在册、这一次没扫到的路径里，哪些**其实还在盘上**。
 *
 * 只做一次 `stat`（不算哈希、不读内容）：这些文件没被这次的后缀范围收进来，不是被删了。
 */
export async function filesStillOnDisk(
  workDir: string,
  rels: readonly string[],
): Promise<Set<string>> {
  const root = workDir.trim()
  const found = new Set<string>()
  if (root === '') return found
  for (const rel of rels) {
    try {
      const info = await stat(join(root, ...rel.split('/')))
      if (info.isFile()) found.add(rel)
    } catch {
      // 不在了（或读不了）⇒ 按"删除"处理；这一档宁可说"删了"也不许沉默
    }
  }
  return found
}

/**
 * 把异常压成一句**不带路径**的话。
 *
 * ★ 这里不抄 `err.message`：Node 的错误信息里带着**绝对路径**
 *   （`ENOENT: no such file or directory, scandir '/Users/x/notes'`），而这些句子会
 *   原样进那段话、进聊天记录——那正好是这段文案立过的规矩"不写绝对路径"。所以只认
 *   错误码，再配一句人话。
 */
function shortReason(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : ''
  if (code === 'ENOENT') return '不存在'
  if (code === 'EACCES' || code === 'EPERM') return '没有权限'
  if (code === 'EISDIR') return '这是个目录'
  if (code === 'ELOOP') return '符号链接成环'
  return code === '' ? '读不了' : code
}
