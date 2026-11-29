/**
 * **孤儿工作目录**（D373）：对象已经删了、目录还留在磁盘上。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要这个东西（先纠正一个「以为」
 * ══════════════════════════════════════════════════════════════════
 *
 * 删对话 / 删任务**不动工作目录**——这是有意的：那间屋里是 agent 写出来的
 * 产出，可能是使用者真正要的东西（文档、脚本、渲染结果）。平台在"删一个
 * 记录"的时候顺手把使用者的文件也删掉，是没人能接受的副作用。
 *
 * 但代价是：删着删着，`~/agentdeck-workspace/` 下会攒出一批**再也没有入口**
 * 的 `chat-<id>` / `issue-<id>`（本仓库实测 61 个目录对 12 个对话 = 50 个孤儿、
 * 424 MB）。它们对使用者是不可见的——界面不列、日志不再写——只能靠 `ls`
 * 自己发现，而大多数人不 `ls`。
 *
 * 所以补的不是"删对话时顺手删目录"，而是一个**看得见的清单 + 人自己勾**：
 * 列出"对应的对话/任务已经不存在"的目录和大小，让使用者决定删不删。
 *
 * ══════════════════════════════════════════════════════════════════
 * 只认两种前缀，其余一律不列、不删
 * ══════════════════════════════════════════════════════════════════
 *
 * 目录是 `workRoot` 下一层（不递归找）：`chat-<对话 id>` / `issue-<任务 id>`。
 * 其余 `workdir.ts` 里的前缀（`run-` / `report-` / `skill-draft-` / `memory-*`）
 * **不处理**——那几类 subject 要么已退场、要么一个目录被多条 run 共用，
 * "对象还在不在"没有干净的答案。列一堆判不准的目录，比不列更糟。
 *
 * id 必须是 ULID 形状：目录名是拼进文件系统的，删动作又是递归的，
 * 所以这里宁可窄——手搓的 `chat-我的草稿` 不会被当成"可以删的孤儿"。
 */
import { lstat, readdir, rm } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'

/** ULID：26 位 Crockford base32（大小写都收，统一转大写比对）。 */
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/i

/**
 * 前缀 → 实体。只认这两种（理由见文件头）。
 * `check` 拿到的是 id，返回"这个实体还在不在"。
 */
const KINDS = {
  chat: { label: '对话', type: 'conversation' },
  issue: { label: '任务', type: 'issue' },
} as const
type Kind = keyof typeof KINDS

export interface WorkDirOrphan {
  /** 目录名（就是 `ls` 看到的那串） */
  name: string
  /** 绝对路径 */
  path: string
  kind: Kind
  /** 前缀后面那一段 id（原样，不改大小写） */
  id: string
  /** 目录内所有普通文件的字节数之和（不含目录自身） */
  bytes: number
  /** 普通文件个数 */
  files: number
  /** 目录最后修改时间（毫秒）——「哪个是前几天删的」靠它排 */
  mtimeMs: number
}

export interface WorkDirOrphanScan {
  workRoot: string
  items: WorkDirOrphan[]
  totalBytes: number
  /**
   * 扫描被上限截断：目录超过 `MAX_DIRS` 或某个目录里的文件超过 `MAX_FILES`。
   * 界面要照实说"这是下限"，而不是报一个偏小的数让人以为清完就没了。
   */
  truncated: boolean
}

export interface WorkDirOrphanStore {
  getConversation(id: string): Promise<unknown | null>
  getIssue(id: string): Promise<unknown | null>
}

/** 目录上限：`~/agentdeck-workspace` 正常是几十个，几百个已经说明很久没清过。 */
const MAX_DIRS = 500
/** 单个目录里的文件上限：统计大小是给"要不要删"按个大概，不值得为它遍历十万个文件。 */
const MAX_FILES = 20_000

function splitName(name: string): { kind: Kind; id: string } | null {
  const dash = name.indexOf('-')
  if (dash <= 0) return null
  const prefix = name.slice(0, dash)
  if (!(prefix in KINDS)) return null
  const id = name.slice(dash + 1)
  if (!ULID_RE.test(id)) return null
  return { kind: prefix as Kind, id }
}

async function entityExists(store: WorkDirOrphanStore, kind: Kind, id: string): Promise<boolean> {
  const row = kind === 'chat' ? await store.getConversation(id) : await store.getIssue(id)
  return row !== null && row !== undefined
}

interface DirSize {
  bytes: number
  files: number
  truncated: boolean
}

/**
 * 目录占用：只看普通文件；**软链接不跟、也不计入**（跟出去会把仓库外的
 * 大小算进来，而且删除时 `rm` 只摘链接本身——报的数字就对不上了）。
 */
async function dirSize(dir: string): Promise<DirSize> {
  let bytes = 0
  let files = 0
  const queue = [dir]
  while (queue.length > 0) {
    const cur = queue.pop() as string
    let entries
    try {
      entries = await readdir(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const p = join(cur, entry.name)
      if (entry.isDirectory()) {
        queue.push(p)
        continue
      }
      if (!entry.isFile()) continue
      files += 1
      if (files > MAX_FILES) return { bytes, files: MAX_FILES, truncated: true }
      try {
        bytes += (await lstat(p)).size
      } catch {
        // 文件在遍历中途被删了：跳过，不让一次统计失败整条清单一塌糊涂
      }
    }
  }
  return { bytes, files, truncated: false }
}

/**
 * 列出孤儿工作目录（**不删任何东西**）。
 *
 * `store` 只用来问"这个 id 还在不在"；拿不到 workRoot 的目录（不存在/无权限）
 * 一律当成"扫不出来"，返回空清单而不是抛错——这是设置页上的一块，不该整页报错。
 */
export async function scanWorkDirOrphans(args: {
  workRoot: string
  store: WorkDirOrphanStore
  /**
   * ★ D375：**还有活着的对话把它当自己的工作目录**的那些目录（绝对路径）。
   *
   * 为什么必须传进来：使用者的真实情形——对话 A 是"自动分配"的目录，而对话 B
   * 把 workDir 填成了 A 的 `chat-<A id>`。A 删掉之后，这间屋**还在用**，可它的名字
   * 形状与"孤儿"一模一样。不排掉的话，这张清单会劝人删掉另一个对话的家。
   */
  usedDirs?: readonly string[]
}): Promise<WorkDirOrphanScan> {
  const workRoot = resolve(args.workRoot)
  const empty: WorkDirOrphanScan = { workRoot, items: [], totalBytes: 0, truncated: false }
  let entries
  try {
    entries = await readdir(workRoot, { withFileTypes: true })
  } catch {
    return empty
  }

  let truncated = false
  const dirNames = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  if (dirNames.length > MAX_DIRS) {
    dirNames.length = MAX_DIRS
    truncated = true
  }

  const used = new Set((args.usedDirs ?? []).map((dir) => resolve(dir)))
  const items: WorkDirOrphan[] = []
  let totalBytes = 0
  for (const name of dirNames) {
    const parsed = splitName(name)
    if (!parsed) continue
    // 实体还在 ⇒ 它是那个对话/任务的工作目录，不是孤儿
    if (await entityExists(args.store, parsed.kind, parsed.id)) continue
    // ★ D375：别的对话把它当工作目录 ⇒ 也不是孤儿
    if (used.has(resolve(join(workRoot, name)))) continue
    const path = join(workRoot, name)
    const size = await dirSize(path)
    if (size.truncated) truncated = true
    let mtimeMs = 0
    try {
      mtimeMs = (await lstat(path)).mtimeMs
    } catch {
      continue
    }
    items.push({
      name,
      path,
      kind: parsed.kind,
      id: parsed.id,
      bytes: size.bytes,
      files: size.files,
      mtimeMs,
    })
    totalBytes += size.bytes
  }
  // 旧的排前面：先清理最久没动过的
  items.sort((a, b) => a.mtimeMs - b.mtimeMs)
  return { workRoot, items, totalBytes, truncated }
}

export interface RemoveOrphanResult {
  deleted: string[]
  /** 没删的：名字 + 一句为什么（界面照实显示，不静默吞） */
  refused: Array<{ name: string; why: string }>
  freedBytes: number
}

/**
 * 删掉名单里的孤儿工作目录（**递归删除**，所以每一道闸都不能省）。
 *
 * 闸的顺序是有讲究的：先认名字（形状不对的直接拒，绝不拼路径），
 * 再看是不是真目录（软链接拒），**再问一次实体在不在**（清单是几秒前扫的，
 * 这几秒里使用者可能又建了一个对话），最后才算大小、才删。
 */
export async function removeWorkDirOrphans(args: {
  workRoot: string
  names: readonly unknown[]
  store: WorkDirOrphanStore
  /** 与扫描同一份：还有对话在用的目录不许删（见上） */
  usedDirs?: readonly string[]
}): Promise<RemoveOrphanResult> {
  const workRoot = resolve(args.workRoot)
  const used = new Set((args.usedDirs ?? []).map((dir) => resolve(dir)))
  const out: RemoveOrphanResult = { deleted: [], refused: [], freedBytes: 0 }
  for (const raw of args.names) {
    if (typeof raw !== 'string' || raw === '') {
      out.refused.push({ name: String(raw), why: '名称不合法' })
      continue
    }
    // 只收单段名：带上 `/` 或 `..` 的一律拒（纵深防御——`splitName` 也拦得住，但
    // 这一道与"文件系统拼接"贴得更近，先拦更安全）
    if (raw !== basename(raw) || raw.includes('..')) {
      out.refused.push({ name: raw, why: '名称不合法' })
      continue
    }
    const parsed = splitName(raw)
    if (!parsed) {
      out.refused.push({ name: raw, why: '不是工作目录名' })
      continue
    }
    const path = join(workRoot, raw)
    // 必须仍在 workRoot 之内（`join` + 单段名已经保证了，这里把不变量钉死）
    const rel = relative(workRoot, path)
    if (rel === '' || rel.startsWith('..') || rel.includes('/')) {
      out.refused.push({ name: raw, why: '路径越界' })
      continue
    }
    let info
    try {
      info = await lstat(path)
    } catch {
      out.refused.push({ name: raw, why: '目录已经不在了' })
      continue
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      out.refused.push({ name: raw, why: '不是普通目录' })
      continue
    }
    if (await entityExists(args.store, parsed.kind, parsed.id)) {
      out.refused.push({ name: raw, why: `${KINDS[parsed.kind].label}还在，不是孤儿` })
      continue
    }
    if (used.has(path)) {
      out.refused.push({ name: raw, why: '还有对话把它当自己的工作目录' })
      continue
    }
    const size = await dirSize(path)
    try {
      await rm(path, { recursive: true })
    } catch (err) {
      out.refused.push({
        name: raw,
        why: `删除失败：${err instanceof Error ? err.message : String(err)}`,
      })
      continue
    }
    out.deleted.push(raw)
    out.freedBytes += size.bytes
  }
  return out
}
