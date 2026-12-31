import { repoFile } from './repo-root.ts'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  assertValidSkillName,
  githubRequestTarget,
  parseGithubUrl,
  toSkillName,
} from '@agentdeck/skill-source'

/**
 * 「本地安装清单」——一份仓库自带的 JSON，列出可安装技能/智能体的**安装方法**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它是第三条安装路，与另外两条刻意不同
 * ══════════════════════════════════════════════════════════════════
 *
 * 装技能现在有三条路（界面「技能 → 安装技能」的三个页签）：
 *
 *   1. **路径 / GitHub**：使用者手输一条，daemon 现去取（`POST /api/skills/install`）；
 *   2. **远端目录**：远端服务读一份目录（内容由同步工具 `pnpm run sync-skills`
 *      **预先抓好**），页面取回来点一下装——要求远端起起来 + 登录 + 先跑同步工具；
 *   3. **本地清单**（本文件）：读一份**仓库自带**的 JSON，界面把它列成可点的表，
 *      点一下由 daemon **现去 GitHub 取**（复用 1 那条路）。
 *
 * ★ 第 3 条**不需要**远端服务、同步工具或登录。它就是"把一批安装方法固化成一份
 *   可点列表"，所以它读的是**安装方法**（url / path），而不是"已经抓好的内容"。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★ v2（2026-12）：清单从"技能指针清单"扩展成"技能 + 智能体实体库"
 * ══════════════════════════════════════════════════════════════════
 *
 *   每条多了两个字段：
 *
 *     · `kind: 'skill' | 'agent'` —— 这条装的是什么（缺省 skill，老清单不用动）；
 *     · `entity: 'skills/pptx' | 'agents/写作员'` —— **实体目录**（清单同仓的
 *       相对路径）。装的时候按清单来源推导实际地址：清单来自 GitHub raw ⇒
 *       `github.com/…/tree/<ref>/<清单目录>/skills/pptx`（走技能安装那条现成的
 *       GitHub 目录抓取）；清单来自本地文件 ⇒ 清单文件所在目录下的相对路径。
 *
 *   这就是"**放的是实体，而非清单**"：url/path 是**指针**（指到别的仓库），
 *   entity 是**实体就在清单同仓**——加一个实体 = 往仓库里加一个目录 + 在清单
 *   里加一行 `entity`，不需要维护第二份"内容在哪"的映射。智能体实体包的形状
 *   与安装见 `apps/daemon/src/agent-package.ts`。
 *
 *   ⚠️ 技能条目的 name 仍然是"显示标题"（界面不显示它，D452 已注明是另一决定）；
 *   智能体条目的 name 就是**装完之后的名字**——智能体没有"机器名"那层收敛，
 *   名字即身份（D164），装的时候拿包里的 `agent.json.name` 与它对账（不一致
 *   当场拒绝，见 agent-package.ts）。
 *
 * ══════════════════════════════════════════════════════════════════
 * name 只算一处——清单**不许**声明它（技能那半边）
 * ══════════════════════════════════════════════════════════════════
 *
 * 技能条目（kind=skill）的 name 由 `@agentdeck/skill-source` 的取包规则算出来
 * （url → GitHub 目标的目录名/仓库名；path → 目录名；entity → 目录名），**与
 * 真正装的时候逐字相同**。清单里**不**提供 name 字段（它是"显示标题"）：若清单
 * 声明的 name 与安装时重算出来的不一致，界面会拿错 name 去比"装没装过"，把一条
 * 已装的技能显示成「安装」——而没有任何地方会报错。
 *
 * ⚠️ 与推荐清单（`tools/skill-catalog-sync/recommended-skills.json`）的关系：
 *    那是**同步工具的取包清单**（有 per-item `exclude` 修剪语义、没有 path 变体），
 *    这份是**daemon 的安装方法清单**。两份是**两个文件**，各自独立演进，不承诺同步。
 *    也正因为这里没有 `exclude`，经 url 安装会把那个仓库的整棵树拉下来（在
 *    `skill-source` 的限额内）——这是与「远端目录」的一条真实行为差异。
 */

/** 清单文件顶层声明的东西——用来在格式变化时能一眼看出是哪一版。 */
export const SKILL_LIST_SCHEMA = 'agentdeck/skill-list@2'

const ManifestItem = z.object({
  name: z.string().min(1),
  /**
   * ★ v2：这条是**技能**还是**智能体**（缺省 = 技能，老清单不用动）。
   *
   * 技能的 name 仍然是"显示标题"（真正的名字由取包规则从来源算出来）；
   * 智能体的 name 就是**它装完之后的名字**（智能体没有"机器名"那层收敛，
   * 名字即身份，D164）——界面拿它判断"装没装过"，装的时候会拿包里的
   * `agent.json.name` 与它对账，不一致**当场拒绝**（同一个"名字只算一处"的
   * 不变量，只是把"算"换成了"对账"）。
   */
  kind: z.enum(['skill', 'skill-pack', 'agent']).optional(),
  /** 技能包的稳定机器 ID；发布者定义，用来把成员收成不可拆分的整体。 */
  packId: z.string().min(1).optional(),
  /**
   * ★ v2：**实体目录**（本仓库内的相对路径，如 `skills/pptx`、`agents/写作员`）。
   *
   * 与 `url`/`path` 的区别：url/path 是**指针**（指到别处），entity 是
   * **实体就在清单同仓**——装的时候按清单来源（GitHub raw 地址 / 本地文件）
   * 推导出实际的安装地址。这就是"放的是实体，而非清单"的主体。
   */
  entity: z.string().min(1).optional(),
  /** 恰好给一个 url 或 path（下面逐条判）。 */
  url: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  summary: z.string().optional(),
  /**
   * ★★ D456：**一条清单条目可以属于多个分组**（`categories` 数组）。
   *
   * 起因（使用者："一个 SKILL 可以在多个类里"）：分类的轴本来就不止一条——`pptx`
   * 在**格式**上是 Office 四件套之一（该跟 docx/xlsx/pdf 一组），在**用途**上是
   * 拿来讲的产物（该跟网页 / 图片式 deck 一组）；`canvas-design` / `brand-guidelines`
   * / `theme-factory` 三条都是"给产物套视觉规范"，却因为产物不同分在三处。
   * 硬要"一条只许一个组"就只能二选一，把另一半事实丢掉。
   *
   * `category`（单个字符串）仍然认——老的、使用者自己改过的清单不用动；
   * 两个都给时以 `categories` 为准（下面 `categoriesOf()` 一处归一）。
   */
  categories: z.array(z.string().min(1)).optional(),
  /** 旧写法，等于 `categories: [category]`。 */
  category: z.string().optional(),
  origin: z.enum(['official', 'community']).optional(),
  /** 装之前要说清的"还得自己准备什么"（如某个 API key）。 */
  needs: z.string().optional(),
})

const ManifestFile = z.object({
  schema: z.string(),
  note: z.string().optional(),
  items: z.array(z.unknown()),
})

/** 一个来源：`kind` + 值。形状直接对上 `POST /api/skills/install` 的入参。 */
export type SkillListSource =
  | { kind: 'url'; value: string }
  | { kind: 'path'; value: string }

/** 这条清单条目是什么。 */
export type SkillListEntryKind = 'skill' | 'skill-pack' | 'agent'

export interface SkillListEntry {
  /** 由取包规则算出（见文件头）；智能体条目 = 清单声明的 name（见 ManifestItem.kind）。 */
  name: string
  /** ★ v2：技能 / 智能体。界面据此分两段列出。 */
  kind: SkillListEntryKind
  /** 技能包的稳定 ID；只有 kind=skill-pack 时有值。 */
  packId: string | null
  summary: string
  /**
   * ★ v2：实体目录在清单里的写法（如 `skills/pptx`）。有它时界面"来源"列
   *   显示这个而不是推导出来的长地址——"实体就在清单同仓"是这条路的重点。
   */
  entityPath: string | null
  /**
   * 它属于哪几个分组（至少一个）。★ D456：由 `category` 升级成数组——同一个技能
   * 出现在多个组里是**事实**，不是重复：界面按它把同一条列进多个可折叠分组，
   * 并在条目上标出"也属于哪些组"（否则使用者会以为要装两份）。
   */
  categories: string[]
  origin: 'official' | 'community'
  needs: string | null
  source: SkillListSource
}

export interface SkillListSkipped {
  /** 这条的身份（名字，或它在清单里的位置）。 */
  path: string
  reason: string
}

export interface SkillListResult {
  entries: SkillListEntry[]
  /** 明确**没**列出来的条目及原因（缺 url/path、主机不在白名单、name 收敛不了……）。 */
  skipped: SkillListSkipped[]
}

/**
 * 清单的**唯一一份数据**：仓库根的 `data/catalog/skills.json`。
 *
 * ★★ D460（使用者："我想把数据从代码中分离出来，不放在主代码中，比如从本地清单安装
 *   技能等，让主程序到本仓库的某位置去拿信息"）：它原来住在 `apps/daemon/catalog/`
 *   ——也就是**主程序的包目录里**，于是"数据"与"代码"在磁盘上分不开，改一条技能清单
 *   跟改一行源码是同一件事。现在挪到仓库根的 `data/`（同目录有 `README.md` 讲怎么加
 *   条目），daemon 不再从包内读它。
 *
 * 数据在哪里、怎么读：
 *   · **使用者的 daemon**：从 GitHub 取这份文件的 raw 地址（`DEFAULT_SKILL_LIST_URL`），
 *     跟随 `--github-proxy`（国内直连 GitHub 经常失败）；
 *   · **开发/测试**：`--skills-catalog <本地路径>` 直接读盘——测试里也不许真连网（NFR-T-01）。
 *
 * ⚠️ 这里**只算路径**，不读盘也不联网：`loadSkillList`（读盘）与 `fetchSkillList`（取远端）
 *   各管一条，调用方（`server.ts`）按 `--skills-catalog` 给的是 path 还是 url 选一条。
 */
export function defaultSkillListPath(): string {
  return repoFile('data', 'catalog', 'skills.json')
}

/**
 * 仓库根 + 若干段路径。
 *
 * 定位方式是**向上找 `pnpm-workspace.yaml`**（本仓库的 monorepo 标记），而不是写死
 * 相对本文件的 `../..`：后者在打包/移动目录之后会指到别处，而且指错了不会报错。
 * 找不到（例如只把 daemon 目录拷出去部署）就退回**本文件所在包**——那时
 * `loadSkillList` 会因为文件不在而抛出"清单不在了：<路径>"，前端显示一行说明，
 * **不会**静默给出空表（"读不到"与"是空的"必须是两件能分开的事）。
 */

/**
 * 缺省从哪儿取清单：**本仓库 `main` 分支上的那份 raw 文件**。
 *
 * 为什么默认走网络而不是读本地那份文件：使用者要的是"数据不跟主程序一起发布"
 * （换一份清单不该需要发版），所以取包地址是**数据的位置**，而不是安装包里的副本。
 * 拿不到就不显示（同一句话的另一半）：那条路上**不做本地兜底**——兜底副本会带来
 * "两份谁是真的"，而这正是这次要消掉的东西。
 *
 * 仓库地址取的是本仓库自己（`cttmayi/agentdeck`）。要换数据源用
 * `--skills-catalog <url|path>`，不必改这里。
 */
export const DEFAULT_SKILL_LIST_URL =
  'https://raw.githubusercontent.com/cttmayi/agentdeck/main/data/catalog/skills.json'

/** 取清单的超时（与 `@agentdeck/skill-source` 的下载超时同一个量级）。 */
const FETCH_TIMEOUT_MS = 15_000

/**
 * url → name。**与 `resolveGithubUrl` 里的算法逐字相同**（那边是 `dir === '' ?
 * repo : basename(dir)`），只是这里不下载：`parseGithubUrl` 只解析链接，够算 name 了。
 */
function nameForUrl(url: string): string {
  const target = parseGithubUrl(url)
  const fallback = target.dir === '' ? target.repo : basename(target.dir)
  return toSkillName(fallback)
}

/**
 * path → name。**与 `resolveLocalPath` 对齐**：允许直接指向 `SKILL.md`（从编辑器
 * 复制过来的常常是文件路径），那时取它所在的目录名。
 */
function nameForPath(path: string): string {
  const base = basename(path)
  return toSkillName(base === 'SKILL.md' ? basename(dirname(path)) : base)
}

/**
 * 一条清单条目的分组：`categories`（可多个）优先，旧写法 `category`（单个）兜底。
 *
 * ⚠️ 去重 + 空数组回落 `other` 都在这里做一次：界面按它分组，重复的 id 会让同一条
 *   在**同一个组里出现两次**（看着像清单写重了），而空数组会让这条从界面上彻底消失。
 */
function categoriesOf(item: {
  categories?: string[] | undefined
  category?: string | undefined
}): string[] {
  const raw = item.categories ?? (item.category === undefined ? [] : [item.category])
  const seen: string[] = []
  for (const c of raw) {
    const id = c.trim()
    if (id !== '' && !seen.includes(id)) seen.push(id)
  }
  return seen.length > 0 ? seen : ['other']
}

/**
 * ★ v2：实体条目的解析基准——`entity` 是**清单同仓的相对路径**，装到哪由
 * 清单来源决定（一条路一个推导，两处共用下面的 `entitySourceOf`）：
 *
 *   · 清单来自**本地文件** ⇒ entity 就是那个目录下的相对路径（拼成绝对路径）；
 *   · 清单来自 **GitHub raw** ⇒ entity 就是那个仓库里相对清单所在目录的路径
 *     （拼成 `github.com/…/tree/<ref>/…` 目录链接，走技能安装那条现成的路）。
 */
export type SkillListBase =
  | { kind: 'file'; dir: string }
  | { kind: 'url'; treeBase: string }

/**
 * 从 GitHub raw 地址推导"清单同仓目录"的 tree 链接基址。
 *
 * `https://raw.githubusercontent.com/{o}/{r}/{ref}/{dir…}/skills.json`
 * → `https://github.com/{o}/{r}/tree/{ref}/{dir…}`
 *
 * 不是 raw.githubusercontent 地址（自定义清单源）⇒ 返回 null——那时 entity 条目
 * 无法推导安装地址，会在 `toEntry` 里被如实跳过（不静默）。
 */
export function treeBaseOfCatalogUrl(rawUrl: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'raw.githubusercontent.com') return null
  const segments = parsed.pathname.split('/').filter((s) => s !== '')
  const [owner, repo, ref] = segments
  if (!owner || !repo || !ref) return null
  // 最后一段是清单文件本身；它所在的目录 = 中间各段
  const dir = segments.slice(3, -1).join('/')
  return `https://github.com/${owner}/${repo}/tree/${ref}${dir === '' ? '' : `/${dir}`}`
}

/** entity → 实际安装地址（来源形状直接对上 `POST /api/skills/install`）。 */
function entitySourceOf(base: SkillListBase, entity: string): SkillListSource {
  if (base.kind === 'file') return { kind: 'path', value: join(base.dir, entity) }
  return { kind: 'url', value: `${base.treeBase}/${entity}` }
}

/** 把清单里的一条变成 entry；坏条目返回原因（不抛整份——一条坏不该拖垮整张表）。 */
function toEntry(
  item: unknown,
  index: number,
  base: SkillListBase | null,
): SkillListEntry | { reason: string; path: string } {
  const parsed = ManifestItem.safeParse(item)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.map(String).join('.') || '(根)'}：${i.message}`)
    return { path: `#${index + 1}`, reason: `条目格式不对（${issues.join('；')}）` }
  }
  const { name, url, path, entity, kind, packId, summary, needs } = parsed.data
  const label = name
  const given = [url, path, entity].filter((v) => v !== undefined)
  if (given.length !== 1) {
    return { path: label, reason: '条目要**恰好**有一个 url / path / entity（现在有 ' + String(given.length) + ' 个）' }
  }
  try {
    // ★ v2：智能体条目的名字**就是清单声明的 name**（名字即身份，D164）；
    //   技能条目仍由来源算（D236 的老规矩）。两种都过"装的时候名字对得上"
    //   这一关：技能靠"只算一处"，智能体靠"装时对账"（见 agent-package.ts）。
    let entryName: string
    let source: SkillListSource
    let entityPath: string | null = null
    if (entity !== undefined) {
      if (base === null) {
        return {
          path: label,
          reason: 'entity 条目需要清单来源才能推导安装地址（当前清单来源无法推导）',
        }
      }
      entityPath = entity
      source = entitySourceOf(base, entity)
      entryName =
        kind === 'agent'
          ? name
          : toSkillName(basename(entity.replace(/\/+$/, '')))
    } else if (url !== undefined) {
      source = { kind: 'url', value: url }
      entryName = nameForUrl(url)
    } else {
      source = { kind: 'path', value: path! }
      entryName = nameForPath(path!)
    }
    if (kind === 'agent') {
      const trimmed = entryName.trim()
      if (trimmed === '' || trimmed.length > 100) {
        return { path: label, reason: `智能体名字不合法（非空且 ≤ 100 字符）：「${trimmed}」` }
      }
    } else if (kind === 'skill-pack') {
      if (packId === undefined) {
        return { path: label, reason: '技能包必须声明 packId' }
      }
      assertValidSkillName(packId, `技能包 ID「${packId}」不合规。`)
      entryName = name.trim()
      if (entryName === '' || entryName.length > 100) {
        return { path: label, reason: `技能包显示名不合法（非空且 ≤ 100 字符）：「${entryName}」` }
      }
    } else {
      assertValidSkillName(entryName, `来源名是「${url ?? path ?? entity}」，收敛后是「${entryName}」。`)
    }
    return {
      name: entryName,
      kind: kind ?? 'skill',
      packId: kind === 'skill-pack' ? packId! : null,
      summary: summary ?? '',
      entityPath,
      categories: categoriesOf(parsed.data),
      origin: originOf(parsed.data),
      needs: needs ?? null,
      source,
    }
  } catch (err) {
    return { path: label, reason: err instanceof Error ? err.message : String(err) }
  }
}

/** origin：缺省按 kind 给一个合理的默认（技能 = community 老规矩；智能体同款）。 */
function originOf(data: { origin?: 'official' | 'community' | undefined }): 'official' | 'community' {
  return data.origin ?? 'community'
}

/**
 * 读并校验一份清单。
 *
 * ★ **清单本身**坏掉（读不了 / 不是 JSON / 顶层格式不对）⇒ **抛**：那是一处配置
 *   错误，界面要把它显示出来，而不是悄悄给一张空表。**单条**坏掉 ⇒ 进 `skipped`，
 *   其余照常列出——一条手滑不该让整份清单不可用。
 */
export async function loadSkillList(filePath: string): Promise<SkillListResult> {
  let text: string
  try {
    text = await readFile(filePath, 'utf8')
  } catch (err) {
    // ★ 文件不在就**说出来它在哪**：这句话是"那一页签为什么是空的"的全部答案
    throw new Error(
      `清单不在了（${filePath}）：${err instanceof Error ? err.message : String(err)}` +
        '。换一份用 --skills-catalog <url|path>。',
    )
  }
  // ★ v2：本地清单的 entity 条目 = 清单文件所在目录下的相对路径
  return parseSkillList(text, filePath, { kind: 'file', dir: dirname(filePath) })
}

/**
 * 从**网络**取清单（D460）。
 *
 * 三件事在这里定死：
 *   ① **跟随 `--github-proxy`**：地址经 `githubRequestTarget()` 改写成
 *      `<加速器>/<原地址>`，且**不带 token**（加速器自己有凭证；token 是秘密，
 *      不交给第三方。规矩同在 `@agentdeck/skill-source`）。
 *   ② **失败要带地址与原因**：那一页签只会显示一行说明，"取不到"和"是空的"必须分得开。
 *   ③ **不做本地兜底**：拿不到就是拿不到（使用者的定调："如果无法联网，就不显示了，
 *      不需要本地备份显示"）——兜底副本会带来"两份谁是真的"。
 */
export async function fetchSkillList(input: {
  url: string
  /** `null` = 直连。非空时形如 `https://gh-proxy.com`（见 `parseGithubProxy`）。 */
  githubProxy: string | null
  /** 注入点：测试里给一个假的，**绝不允许**真连网（NFR-T-01）。 */
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<SkillListResult> {
  const target = githubRequestTarget(input.url, input.githubProxy)
  const doFetch = input.fetchImpl ?? fetch
  let res: Response
  try {
    res = await doFetch(target.url, {
      headers: { accept: 'application/json', 'user-agent': 'agentdeck' },
      signal: AbortSignal.timeout(input.timeoutMs ?? FETCH_TIMEOUT_MS),
    })
  } catch (err) {
    throw new Error(`清单取不到（${input.url}）：${err instanceof Error ? err.message : String(err)}`)
  }
  if (!res.ok) {
    throw new Error(`清单取不到（${input.url}）：HTTP ${String(res.status)}`)
  }
  // ★ v2：网络清单的 entity 条目 = 清单同仓、同目录下的相对路径（推导见
  //   `treeBaseOfCatalogUrl`——非 raw 地址推导不出来时，那些条目在 toEntry 被跳过）。
  const treeBase = treeBaseOfCatalogUrl(input.url)
  return parseSkillList(await res.text(), input.url, treeBase === null ? null : { kind: 'url', treeBase })
}

/** 把一段清单文本解析成 entries/skipped；两种来源（读盘 / 取网络）共用这一处校验。 */
function parseSkillList(text: string, where: string, base: SkillListBase | null = null): SkillListResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    throw new Error(`清单不是合法 JSON（${where}）：${err instanceof Error ? err.message : String(err)}`)
  }

  const parsed = ManifestFile.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.map(String).join('.') || '(根)'}：${i.message}`)
    throw new Error(`清单格式不对（${where}）：${issues.join('；')}`)
  }

  const entries: SkillListEntry[] = []
  const skipped: SkillListSkipped[] = []
  parsed.data.items.forEach((item, index) => {
    const result = toEntry(item, index, base)
    if ('reason' in result) skipped.push({ path: result.path, reason: result.reason })
    else entries.push(result)
  })
  return { entries, skipped }
}
