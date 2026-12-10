import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse } from 'node:path'

/**
 * 目录浏览：给「新建对话 / 新建任务」里那个工作目录输入框提供**点着选**的能力。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这件事必须由 daemon 做，而不是浏览器自己弹一个选择框
 * ══════════════════════════════════════════════════════════════════
 *
 * 浏览器里有 `<input type="file" webkitdirectory>`，但它交出来的是文件**本身**
 * 与**相对**路径（`webkitRelativePath`），拿不到绝对路径——而工作目录要的正是一个
 * 绝对路径（它会被写进 `conversation.workDir` / `run.workDir`，再由 daemon `chdir`
 * 过去）。所以"点着选"这条路只有一条：**daemon 列出磁盘上的目录，页面画出来**。
 *
 * 边界（这一批刻意收窄的地方）：
 *   · 只给**名字与类型**（目录 / 文件），**绝不读内容**——这不是文件浏览器，是
 *     "这个目录是不是我要接进来的那个"的确认现场；
 *   · 不提供删除 / 重命名 / 新建，也不写任何东西（纯 `readdir`）；
 *   · 不跟随隐藏项（`.` 开头）：仓库的 `.git` 之类对"是不是这里"毫无帮助，只会
 *     把清单淹掉。真要进一个隐藏目录，界面上的路径输入框仍然能直接打到。
 */
export interface DirEntry {
  name: string
  /** 绝对路径（父目录 + 名字，已经过 realpath 的父目录）。 */
  path: string
  kind: 'dir' | 'file'
  /**
   * 里面是不是一个 git 仓库（有 `.git`）。
   *
   * ★ 2026-12（选择框重设计）：列表要能回答"这确实是我的仓库吗"——否则人只能点进去看。
   *   只判 `.git` 存在（一次 `stat`），不读仓库内容、不调 git。
   */
  git: boolean
  /**
   * 里面有几个**子目录**（不含文件，跳过隐藏项）。
   *
   * ⚠️ 2026-12 使用者："右侧有项数，选择目录，不应该统计文件数量"。对——这是个**选目录**
   *   的框，数文件只会让人以为"这目录里有东西能选"。原来把文件一起算进去（"12 项"），
   *   现在只数目录。
   * ⚠️ 符号链接目录**不计**：`readdir` 的 Dirent 对链接不跟随，要数准就得每个再 `stat`
   *   一次（一个有几条链接的目录要多几十次系统调用，而我们只要一个参考数字）。
   * `null` = 这个数没算（条目太多时不值得为一个数字读 400 个目录）。
   */
  count: number | null
}

/**
 * 「位置」：侧栏那几颗常去的地方。
 *
 * ★ 为什么由 daemon 给而不是页面写死：`Desktop` / `Documents` / `Downloads` 在三个平台
 *   上名字相同但**是否存在不同**（中文系统、精简系统、容器里都可能没有），而根目录
 *   长什么样更不一样（macOS 有 `/Volumes`，Linux 没有）。页面写死一份清单，
 *   在别人机器上就是"点了没反应"。
 * ★ `key` 是**不翻译的标识**，文案在词表里（`dirs.place.*`）：daemon 不持有界面文案。
 */
export interface DirPlace {
  key: 'root' | 'volumes' | 'home' | 'desktop' | 'downloads' | 'documents' | 'workspace'
  path: string
}

export interface DirListing {
  /** 正在列出的目录：绝对、已解析符号链接。 */
  path: string
  /** 上一级；`null` = 已经在根（再往上还是根，界面据此禁掉「上一级」）。 */
  parent: string | null
  /** 家目录与工作区根：界面上两个"回到熟悉地方"的快捷入口（都由 daemon 给，页面不猜）。 */
  home: string
  workRoot: string
  /** 侧栏那份"常用位置"（**只给真实存在的**，理由见 `DirPlace`）。 */
  places: DirPlace[]
  /** 目录在前、文件在后（文件只是让人确认"这里面确实是我的仓库"，不可选）。 */
  entries: DirEntry[]
  /** 条数被截断：大目录只用来确认，不当文件管理器用。 */
  truncated: boolean
}

export type DirListResult =
  | { ok: true; listing: DirListing }
  | { ok: false; code: 'not_found' | 'not_a_dir' | 'denied' | 'not_absolute'; error: string }

export interface ListDirInput {
  /** 要列的目录；空串 = 家目录（界面第一次打开时什么都不用传）。 */
  path?: string
  /** 家目录（测试注入用；缺省 `os.homedir()`）。 */
  home?: string
  /** 工作区根（默认的自动分配目录），让界面能把它做成快捷入口。 */
  workRoot: string
  /** 最多列多少条（默认 400）。 */
  limit?: number
}

/** 一次最多列多少条。够看清一个仓库根目录，又不至于把页面拖住。 */
const DEFAULT_LIMIT = 400

/**
 * 条目数在**这个条数以内**才算（每个子目录要多读一次）。
 *
 * 量到的场景：`~/agentdeck-workspace` 有 90 项、`node_modules` 有几百项。90 次 `readdir`
 * 在这个量级是几毫秒；但 400 项 × 每项一次 `readdir` 就可能上百毫秒，而"一行右边有个数"
 * 值不了这个代价。超了就整份不算（`count: null`）——界面那边显示空，而不是显示一个
 * 半真半假的数。
 */
const COUNT_LIMIT = 150

/**
 * `~` 展开。
 *
 * ⚠️ 与 `tool-source.ts` 的 `expandHome` 是**同一条规则**（那边在装工具时用）：
 *    这里自己再写一遍是因为那个函数的用途是"安装来源"，将来它可能收紧成只认
 *    安装语义；`~` 的展开本身是个纯语法糖，不该被安装逻辑绑住。两边都改的时候
 *    记得对一下（`fs-browse.test.ts` 有一条只覆盖 `~` 与 `~/x`）。
 */
function expandHome(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return join(homedir(), input.slice(2))
  return input
}

/** 把 `readdir` / `realpath` 的原生错误翻译成能显示的码与一句话。 */
function mapError(error: unknown, path: string): DirListResult {
  const code = (error as NodeJS.ErrnoException | null)?.code ?? ''
  if (code === 'ENOENT') {
    return { ok: false, code: 'not_found', error: `这个目录不存在：${path}` }
  }
  if (code === 'ENOTDIR') {
    return { ok: false, code: 'not_a_dir', error: `这不是一个目录：${path}` }
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return { ok: false, code: 'denied', error: `没有权限读这个目录：${path}` }
  }
  return { ok: false, code: 'not_found', error: `这个目录读不出来：${path}` }
}

/**
 * 列一个目录。**纯读**，不创建、不修改任何东西。
 *
 * ★ 先 `realpath` 再 `readdir`，而不是直接列给进来的路径：
 *   路径里可能带符号链接（`~/repo -> /Volumes/x/repo`），不解析的话
 *   「上一级」会沿着**字面**父目录走，界面上就会出现"点了上一级，路径变了，
 *   列出来的东西却还是一样的"这种谁也看不懂的循环。解析之后，清单里每一行
 *   都是真实位置，"上一级"也总是真的上一级。
 *
 *   代价：使用者选中的是这个**真实**路径（写进 `conversation.workDir` 的是它，
 *   不是那个链接）——这对 agent 是好事（同一个目录只会有一条路径），对人也
 *   不意外（选择框里显示的正是解析后的路径）。
 */
export async function listDir(input: ListDirInput): Promise<DirListResult> {
  const raw = (input.path ?? '').trim()
  const home = input.home ?? homedir()
  const asked = raw === '' ? home : expandHome(raw)
  if (!isAbsolute(asked)) {
    return {
      ok: false,
      code: 'not_absolute',
      error: `需要一个绝对路径（收到的是「${raw}」）`,
    }
  }

  let real: string
  try {
    real = await realpath(asked)
  } catch (error) {
    return mapError(error, asked)
  }

  let dirents
  try {
    dirents = await readdir(real, { withFileTypes: true })
  } catch (error) {
    return mapError(error, real)
  }

  const limit = input.limit ?? DEFAULT_LIMIT
  const entries: DirEntry[] = []
  let truncated = false
  // 可见项（跳过 `.` 开头的）在这个上限以内才算条目数，见 `COUNT_LIMIT`
  const visible = dirents.filter((e) => !e.name.startsWith('.'))
  const wantCount = visible.length <= COUNT_LIMIT
  for (const entry of dirents) {
    if (entry.name.startsWith('.')) continue
    /**
     * ⚠️ 符号链接必须**先认出来**：`readdir` 的 Dirent 对链接**不跟随**，
     *    `isDirectory()` / `isFile()` 对它**都是 false**——照直写会把 `~/repo`
     *    这种链接目录整条丢掉（`local-skill-dirs.ts` 里踩过同一个坑）。
     *    所以对链接补一次 `stat`（跟随），再定类型。
     */
    let kind: 'dir' | 'file' | null = entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : null
    if (kind === null && entry.isSymbolicLink()) {
      try {
        const followed = await stat(join(real, entry.name))
        kind = followed.isDirectory() ? 'dir' : followed.isFile() ? 'file' : null
      } catch {
        // 断链：列出来点不动，不如不列
        kind = null
      }
    }
    // 管道 / 设备 / 套接字：既不是目录也不是文件，对"选工作目录"没有意义
    if (kind === null) continue
    if (entries.length >= limit) {
      truncated = true
      break
    }
    const entryPath = join(real, entry.name)
    entries.push({
      name: entry.name,
      path: entryPath,
      kind,
      git: kind === 'dir' ? await isRepo(entryPath) : false,
      count: kind === 'dir' && wantCount ? await childCount(entryPath) : null,
    })
  }

  // 目录在前（要选的是它们），同类按名字排——顺序必须稳，否则同样的目录每次打开都换个次序
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  })


/** 这个目录是不是 git 仓库（只看 `.git` 在不在，一次 stat，不读内容）。 */
async function isRepo(dir: string): Promise<boolean> {
  const st = await stat(join(dir, '.git')).catch(() => null)
  return st !== null
}

/** 目录里有几个**子目录**（跳过 `.` 开头、不数文件）；读不出来就 `null`（不假装是 0）。 */
async function childCount(dir: string): Promise<number | null> {
  try {
    const items = await readdir(dir, { withFileTypes: true })
    return items.filter((e) => !e.name.startsWith('.') && e.isDirectory()).length
  } catch {
    return null
  }
}

/**
 * 侧栏那几颗"常用位置"——**只给这台机器上真的存在的**。
 *
 * 根目录从前一个家目录算（`/Users/ling` → `/`；Windows 上 `C:\\Users\\ling` → `C:\\`），
 * 不读 `process.platform`：拿到的家目录本身就带着平台的答案。
 */
async function placesFor(home: string, workRoot: string): Promise<DirPlace[]> {
  const root = parse(home).root
  const dirs: Array<[DirPlace['key'], string]> = [
    ['root', root],
    ['volumes', join(root, 'Volumes')],
    ['home', home],
    ['desktop', join(home, 'Desktop')],
    ['downloads', join(home, 'Downloads')],
    ['documents', join(home, 'Documents')],
    ['workspace', workRoot],
  ]
  const out: DirPlace[] = []
  for (const [key, path] of dirs) {
    const st = await stat(path).catch(() => null)
    if (st?.isDirectory() === true) out.push({ key, path })
  }
  return out
}

  const up = dirname(real)
  return {
    ok: true,
    listing: {
      path: real,
      places: await placesFor(home, input.workRoot),
      // 已经在根：`dirname('/') === '/'`，此时「上一级」没有意义，给 `null` 让界面禁掉
      parent: up === real ? null : up,
      home,
      workRoot: input.workRoot,
      entries,
      truncated,
    },
  }
}
