import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { spawn } from 'node:child_process'
import { MAX_SKILL_BYTES } from '@agentdeck/agent-core'
import { isExecutableSkillFile } from '@agentdeck/protocol'

// 转出去，好让"安装"这条链路的其它地方（接口、测试）也从这里取同一个数，
// 而不是各自 import 一次 agent-core——两处都是同一个值，但只有一处是"来源"
export { MAX_SKILL_BYTES }

/**
 * skill 的**来源解析**：把一个来源（本地路径 / GitHub 链接 / 远端目录条目）
 * 变成一个可安装的技能——也就是"一个含 SKILL.md 的目录"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 一条规则统管三种来源
 * ══════════════════════════════════════════════════════════════════
 *
 * **没有 SKILL.md 就不是技能。** 三种来源都要过这一关，而且失败时要说清
 * "我在哪个目录里找了、那里到底有什么"。
 *
 * 这不是形式主义：技能是靠"把目录摆对"让 CLI 自己发现的（FR-CLI-19），
 * 目录里没有 SKILL.md 等于这个技能永远不会生效——而使用者会以为自己装好了。
 * 所以宁可当场拒绝，并把目录内容列出来让他能改对。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这是 daemon 第一次对外发请求，边界必须写死
 * ══════════════════════════════════════════════════════════════════
 *
 * 此前 daemon 一个对外请求都不发（D19/D20）。支持"给一个 GitHub 路径"
 * 就必须让 daemon 自己下载——本地目录路径页面根本读不到磁盘，而"下载到本地"
 * 本来就发生在 daemon 这台机器上。
 *
 * 但**只放开 GitHub 的三个主机**，不做通用 URL 下载器：
 *
 *   - 通用抓取 = 一个本地服务替别人访问任意地址（SSRF：内网、云元数据、
 *     本机其它端口）。做对它需要 IP 段判断、DNS 重绑定防护等一整套东西，
 *     那是另一件事，不该被"顺手支持一下"带进来；
 *   - GitHub 上的公开技能仓库是使用者的实际需求，白名单足够覆盖。
 *
 * 除了主机白名单，还有：只允许 https、每一跳跳转都重新校验主机、
 * 限单文件/总量/文件数/超时。**测试一律注入 fetch，绝不联网**（NFR-T-01）。
 */

// ─────────────────────────────────────────────────────────────
// 限额
// ─────────────────────────────────────────────────────────────

/**
 * 单个支持文件的上限。
 *
 * SKILL.md 的上限**从 agent-core 复用**（`MAX_SKILL_BYTES`），不在这里另写一份：
 * 安装时按一个数收下、注入时按另一个数拒绝，就会出现"装得上但跑任务时炸"的
 * 技能——而那种失败发生在很久以后、离原因很远。
 */
/**
 * 单**支持文件**上限：512 KB（分批第 184 批从 256 KB 放宽）。
 *
 * ⚠️ `SKILL.md` 不适用这一条——它走 `MAX_SKILL_BYTES`（256 KB，注入层的同一份口径）。
 *    支持文件超限现在是**跳过并记下来**（分批第 183 批），不是整单失败。
 */
export const MAX_SUPPORT_FILE_BYTES = 512 * 1024

/**
 * 一个技能所有文件加起来的字节上限。
 *
 * ⚠️ 2026-10 从 1 MB 提到 8 MB：真实技能仓库（fireworks-tech-graph 那一类）是
 * **完整仓库**——SKILL.md 在根、测试/示例/脚本照常带，实测文本部分就有 2.4 MB。
 * 1 MB 会把它挡在门外。8 MB 仍是硬护栏：一段塞满的正文库照样会被拒。
 */
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024
/**
 * 文件数上限（含 SKILL.md）。
 *
 * ⚠️ 2026-10 从 64 提到 512：同样因为完整仓库（上面那句的实测是 234 个文本
 * 文件）。512 仍是硬护栏：一个塞满东西的目录照样会被拒，只是不再误伤正经的
 * 完整仓库。
 */
/**
 * ★ 分批第 184 批（使用者："装技能的规则我想改一下，不要太严格了，或者只需要保证根目录下有 SKILL.md"）：
 * 数量上限 512 → **2000**（真实技能仓库常常带一堆 references/、templates/、tools/）。
 *
 * 为什么这条**不能取消**：整仓是逐个文件走 GitHub API 的，上限是"别把限额吃光"的兜底。
 * 超限的文件会被记进忽略清单（不静默），不是静默丢弃。
 */
/**
 * ★ 分批第 186 批（使用者定："**这些也移除吧，原则上没有这样的规则**"）：
 * 文件数 / 递归深度 / 单文件体积这三条**不再作为安装规则**。
 *
 * 保留的常量只为**兼容既有调用方与测试**（它们需要知道"曾经的默认值"），代码路径里不再拦。
 */
export const MAX_FILES = 2000
/** 目录递归深度上限。 */
/** 递归深度上限（分批第 186 批起**不再拦**；保留常量只为兼容）。 */
export const MAX_DEPTH = 8
/** 单次 HTTP 请求的超时。 */

/**
 * 抓整棵 GitHub 树的总超时（2026-12，使用者拍板"有异常要报错，不要让用户感觉一直在安装"）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要一个**总**超时（而不是只有单请求的 30s×3）
 * ══════════════════════════════════════════════════════════════════
 *
 * 旧实现（contents API + raw 逐文件抓）里，pstack 实体包 605 个文件**顺序**抓取时，
 * 接口能挂 10–20 分钟不返回——页面上就是"一直在安装"，其实异常早就发生了
 * （raw 通路断了、某个请求永远等不到）。单请求超时救不了这种情况：每个请求都
 * "成功地超时"再重试，整体却永远不结束。
 *
 * 2026-12 起 GitHub 抓取改成 **git 部分检出**（使用者拍板：目录粒度一次下载，
 * 接受进程依赖），这个超时变成 **git 命令的超时**：clone 卡住（网络断了、仓库
 * 太大）到点就 kill 进程，把"还在慢慢试"变成"明确说失败"。
 */
export const GITHUB_TREE_TIMEOUT_MS = 5 * 60_000

/** GitHub 允许的三个主机——**这是白名单，不是示例**。 */
const ALLOWED_HOSTS = new Set(['github.com', 'raw.githubusercontent.com', 'api.github.com'])

/**
 * GitHub **加速器**（可选，2026-10，使用者要求）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它是什么、代价是什么
 * ══════════════════════════════════════════════════════════════════
 *
 * 国内网络直连 GitHub 经常失败，社区做法是走一个"加速器"：把原地址拼在它后面
 * （`https://gh-proxy.com/https://raw.githubusercontent.com/...`）。实测它连
 * `raw` 与 `api.github.com` 都能转，而且**它用自己的凭证去请求 GitHub**
 * （响应头是 `x-ratelimit-limit: 5000`），所以本机那 60 次/小时的匿名限额也不再适用。
 *
 * ⚠️ **代价必须写在代码里**：加速器是**第三方**，它能看、也能改转发给我们的内容。
 * 本包的 `ALLOWED_HOSTS` 白名单原本就是为了"不让本机服务变成一个访问任意地址的
 * 跳板"（SSRF）——加一个可配的第三方主机，等于在**你明确指定**的前提下开一个口子。
 * 所以三条硬规矩：
 *
 *   1. **默认不用**（`githubRequestTarget` 的 proxy 参数不给就是不启用），绝不是"自动挑一个加速器"；
 *   2. **只代理 GitHub 自己的主机**：用户给的其它地址照样被白名单挡在外面，
 *      加速器不会变成"任意 URL 的抓取器"；
 *   3. **走代理时不带我们的 token**（见 `githubRequestTarget`）：代理自己有凭证，
 *      而 token 是秘密——不给第三方看，也不赌它会不会转发。
 *
 * ★ 2026-12（git 部分检出）之后，本包的**下载**（git 路）不再走加速器（反代不代理
 * git 协议，实测 CONNECT 400），`githubRequestTarget` 只剩清单/commits 这类 **raw/API
 * 请求**一个用途。
 */
/**
 * **裸写 `--github-proxy`（不带地址）时用的那一个**（使用者 2026-10 定）。
 *
 * 他要的是"命令记不住/懒得打字时也能用"：`pnpm run sync-skills --github-proxy`
 * 就等于 `--github-proxy https://gh-proxy.com`。**默认仍然是不开**——不带这个旗标
 * 就直连 GitHub，这条没有变。
 */
/**
 * 裸写 `--github-proxy` 时用的那一个加速器。
 *
 * ★ 分批第 181 批（2026-11，使用者："代理地址可能变化了，https://gh-proxy.org/"）：换成 `.org`。
 * 实测（同一台机器、同一时刻）：
 *   · `https://gh-proxy.org/https://api.github.com/...tree` → 200 / 1.5s
 *   · `https://gh-proxy.org/https://raw.githubusercontent.com/...` → 200 / 1.3s
 * 而**旧的 `.com`**：raw 还能转（200），但 **api 返回 403**；再加上直连 raw 时通时不通
 * （同一个文件一次 200/2.5s、下一次 25s 零字节超时），所以裸写默认值指向 `.org` 才有意义。
 *
 * ⚠️ 三条硬规矩不变（见下面的长注释）：**默认不用**（不给旗标就是直连）、只代理 GitHub 自己的主机、
 * 走代理时不带我们的 token。换地址只是"省打字"的默认值，不是"默认开"。
 */
export const DEFAULT_GITHUB_PROXY = 'https://gh-proxy.org'

/** `--github-proxy off` / `none`：显式关掉（也用来覆盖环境变量）。 */
function isProxyOff(value: string): boolean {
  return value === 'off' || value === 'none' || value === 'no'
}

/**
 * 把"命令行给了什么 + 环境变量给了什么"收敛成一个代理地址（或 `null` = 直连）。
 *
 * ★ **判据只有一处**：同步工具与 daemon 都调它，免得两边对"裸旗标算什么意思"、
 *   "`off` 怎么解释"各有一套说法（那种不一致最难查：同一行命令在两个入口行为不同）。
 *
 * 规则（2026-10 使用者定）：
 *   · 旗标没给、环境变量也空 ⇒ `null`（直连；**默认不开**）
 *   · **裸写**旗标（`true`，或给了空串）⇒ `DEFAULT_GITHUB_PROXY`
 *   · 给了地址 ⇒ 用它（`parseGithubProxy` 校验 https、不许是 GitHub 自己）
 *   · 值是 `off` / `none` ⇒ `null`（覆盖环境变量：这次就想直连）
 */
export function resolveGithubProxy(input: {
  /** `true` = 裸写旗标；字符串 = 给了值；`undefined` = 没给这个旗标。 */
  flagValue?: string | boolean | undefined
  envValue?: string | undefined
}): string | null {
  const fromFlag = input.flagValue
  if (fromFlag === true) return parseGithubProxy(DEFAULT_GITHUB_PROXY)
  if (typeof fromFlag === 'string') {
    const value = fromFlag.trim()
    if (value === '') return parseGithubProxy(DEFAULT_GITHUB_PROXY)
    return isProxyOff(value) ? null : parseGithubProxy(value)
  }

  const fromEnv = (input.envValue ?? '').trim()
  if (fromEnv === '') return null
  return isProxyOff(fromEnv) ? null : parseGithubProxy(fromEnv)
}

export function parseGithubProxy(input: string): string {
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new SkillSourceError('bad_input', `加速器地址不是合法的 URL：${input}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new SkillSourceError(
      'bad_input',
      `加速器必须是 https：${input}`,
      '明文 http 意味着链路上任何人都能看和改内容——加速器本来就已经能改，不该再叠一层。',
    )
  }
  if (ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new SkillSourceError(
      'bad_input',
      `加速器不能就是 GitHub 自己：${input}`,
      '那只会绕一圈回到同一个地址；不用加速器时请直接不传这个参数。',
    )
  }
  // 允许带路径前缀（有些加速器是 `https://host/gh` 这种），但去掉尾斜杠
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

/**
 * 这个请求最终发给谁、以及**能不能带凭证**。
 *
 * ★ 判据只有一处：daemon 装技能与同步工具都走这个函数，免得两边对"什么算 GitHub 地址"
 *   或"代理要不要给 token"各有一套说法。
 */
export function githubRequestTarget(
  url: string,
  proxy: string | null,
): { url: string; sendAuth: boolean } {
  if (!proxy) return { url, sendAuth: true }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { url, sendAuth: true }
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) return { url, sendAuth: true }
  // ⚠️ `sendAuth: false` 是这条路的重点：代理自己会带凭证（实测 5000/h），
  //    我们的 token 没必要、也不应该交给第三方。
  return { url: `${proxy}/${url}`, sendAuth: false }
}

/** 递归时跳过的目录名：版本库内部结构与依赖，都不是技能内容。 */
const SKIP_DIRS = new Set(['.git', 'node_modules', '.github'])

/**
 * ★ 分批第 185 批（使用者定："保证下载 references、scripts 和 templates；根目录下**其他目录**
 * 只要 SKILL.md 里**搜得到那个名字**就下载，搜不到就不下载"）。
 *
 * 这三个是社区事实标准里的"支持文件"目录，**无条件收**（SKILL.md 里不一定逐条列）。
 * 其余顶层目录一律按"名字被 SKILL.md 提到"来决定——不要求逐文件罗列，只要求**提到过目录名**。
 */
export const ALWAYS_INCLUDED_DIRS = new Set(['references', 'scripts', 'templates'])

/**
 * SKILL.md 里"提到过这个目录名"吗（大小写不敏感、**按词**匹配而不是子串）。
 *
 * ⚠️ 为什么按词：`docs` 这种短名字很容易是别的词的一部分（`docstring`），子串匹配会把
 * 一个没被提到的目录误判成"提到了"——那会把 `docs/` 里的配图又拖进来（正是这一批要挡的）。
 */
export function mentionsDirName(skillMd: string, dirName: string): boolean {
  if (dirName === '') return false
  const escaped = dirName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // 前后不能是字母/数字/下划线/连字符（`references/`、`./references`、"references" 都算）
  return new RegExp(`(^|[^\\p{L}\\p{N}_-])${escaped}([^\\p{L}\\p{N}_-]|$)`, 'iu').test(skillMd)
}

// ─────────────────────────────────────────────────────────────
// 错误
// ─────────────────────────────────────────────────────────────

/** 来源错误都带一个稳定的 code，界面据此决定怎么提示。 */
export type SkillSourceErrorCode =
  | 'bad_input'
  | 'not_found'
  | 'not_a_directory'
  | 'missing_skill_md'
  | 'bad_name'
  | 'binary_file'
  | 'too_large'
  | 'too_many_files'
  | 'unsupported_url'
  | 'blocked_host'
  | 'github_rate_limited'
  | 'fetch_failed'
  | 'git_failed'
  | 'timeout'

export class SkillSourceError extends Error {
  readonly code: SkillSourceErrorCode
  /** 可以给使用者看的补充信息（比如"这个目录里其实有这些文件"）。 */
  readonly detail: string | null

  constructor(code: SkillSourceErrorCode, message: string, detail: string | null = null) {
    super(message)
    this.name = 'SkillSourceError'
    this.code = code
    this.detail = detail
  }
}

// ─────────────────────────────────────────────────────────────
// 结果
// ─────────────────────────────────────────────────────────────

export interface ResolvedSkillSource {
  /** 权威 name（来源名派生，或显式指定）。 */
  name: string
  /** SKILL.md 原文。 */
  body: string
  /** 支持文件：相对路径 → UTF-8 文本。 */
  files: Record<string, string>
  /**
   * 支持文件里**该带可执行位**的相对路径（含 `files` 里的键）。
   *
   * 两张来源的答案合在一处：本地目录 stat 到的 `+x`，与 `isExecutableSkillFile`
   * 的扩展名兜底（GitHub 不保留 mode，只能按名字认）。写盘与注入都照这份名单
   * chmod——没有它，作者 `chmod +x` 过的脚本到了工作目录就是不可执行的。
   */
  executable?: string[]
  /** 写进 `Skill.sourceRef` 的来源标识。 */
  sourceRef: string
  /** 人可读：来源解析到了哪里。 */
  resolvedFrom: string
  /** 装进来的文件（含字节数）——界面要如实显示装了什么。 */
  included: Array<{ path: string; bytes: number }>
  /** **明确没装**的东西及原因（二进制、超限、跳过的目录）。 */
  ignored: Array<{ path: string; reason: string }>
  /**
   * 被**清单里声明的图案**排除掉的东西（结构化给出，`path` + 命中的图案）。
   *
   * ★ 单独一个字段、而不是让人去 `ignored` 里 match 原因字符串：字符串匹配是判据
   *   散在几处的开始（改一个字就静默失配），而这个列表要一路传到界面上说
   *   "内容不完整：跳过了 N 个文件"。
   */
  excluded: Array<{ path: string; pattern: string }>
}

export interface ResolveDeps {
  /**
   * 注入 git 执行器以便测试（NFR-T-01：测试绝不联网——git 是真进程，没法像
   * fetch 那样注入假实现，所以测试给一个 fake，在临时目录里**造出** sparse
   * 检出的结果）。不给 = spawn 本机 git（2026-12 起 GitHub 抓取走 git 部分检出，
   * 使用者拍板"接受进程依赖"）。
   */
  gitExec?: GitExec
  /** GitHub 令牌（私有仓库认证，经 `git -c http.extraHeader=Authorization: Bearer …` 传给 git）。 */
  githubToken?: string | null
  /**
   * ★ 2026-12（使用者拍板 A）：GitHub 加速器，**前缀模式**喂给 git clone
   * （`{代理}/{原URL}`，与 `githubRequestTarget` 同一套规则）。原来是"git 直连、
   * 加速器只用于清单抓取"——实测 CONNECT 400 说明加速器不支持当 HTTP 代理用；
   * 但裸 URL 前缀（`https://gh-proxy.org/https://github.com/o/r.git`）走的是
   * 普通 HTTP 转发，gh-proxy 家族部分实例支持 git clone。实测不支持的实例会
   * 照常报错（错误里能看到 git 的真实 stderr）。
   */
  githubProxy?: string | null
  /**
   * ★ 分批第 185 批（使用者定）：顶层非标准目录**按 SKILL.md 是否提到**取舍。
   * 默认关——只在"人在界面上装一个技能"那条路（daemon 的 install 路由）打开；
   * 同步工具按清单抓取，不受这条影响。
   *
   * ★ 2026-12 起（git 部分检出）：git 只能**目录级**下载（sparse-checkout cone
   *   模式），所以整目录先下来、本地扫描时再按提及取舍——**收的文件集合不变**，
   *   代价是没提到的目录也下了（使用者选"共 code"时已知并接受）。
   */
  onlyMentionedTopDirs?: boolean
  /**
   * 路径过滤（清单里声明的 include/exclude）。不给 = 全取。
   * 只影响 **GitHub 那条路**（本地目录那条路是使用者自己的东西，不替他挑）。
   * git 路同理：目录级下载、本地扫描时按过滤剪枝（收的集合不变）。
   */
  filter?: PathFilter | null
  /** git 命令超时毫秒（可注入以便测试；默认 `GITHUB_TREE_TIMEOUT_MS`）。 */
  treeTimeoutMs?: number
}

/** git 执行器：执行一组 git 参数（真实实现 spawn 本机 git；测试注入 fake）。超时毫秒由执行器自行处理。 */
export type GitExec = (args: readonly string[], timeoutMs: number) => Promise<void>

// ─────────────────────────────────────────────────────────────
// 路径过滤：清单里声明的 include / exclude
// ─────────────────────────────────────────────────────────────

/**
 * 路径过滤（可选）：技能是**一个目录**，而有些仓库把营销素材、README 图、
 * 测试产物和技能内容混在一个目录树里——"整仓即技能"就是这种形状。
 *
 * ★ 为什么要有它（2026-10 使用者问："类似这样的仓库（包括大量的其他文件），我有什么
 *   好的办法区分哪些是必须的吗？"）：**格式本身没有"必须文件清单"**（`SKILL.md` 的
 *   frontmatter 不声明依赖），所以只能**声明**或推断。我们选择**声明**：维护者读一次
 *   仓库、把决定写进清单，机器只执行——可复核、可复现，不靠运行时猜。
 *
 * 实测（同一天，两个真仓）：
 *   · `op7418/guizang-ppt-skill`：`assets/` 13 个文件 5.6 MB，只有 3 个被 `SKILL.md`
 *     引用，超限的 `ppt-skill-showcase.png`（3.5 MB）与一张背景图**既没被 SKILL.md
 *     提到、也没被模板引用** ⇒ 营销素材。
 *   · `lewislulu/html-ppt-skill`：`assets/` 70 个**全部**被引用（所以"assets 一律可丢"
 *     是错的），而 `docs/readme/**` 12 个 4.7 MB 与 `scripts/verify-output/**` 的测试
 *     产物没人引用 ⇒ 垃圾。
 *   结论：**任何单一的自动判据都会判错**（约定目录里有垃圾、assets 有时全必需），
 *   所以这里提供的是"声明"能力，而不是"自动挑一个算法替你决定"。
 *
 * ⚠️ 三条硬规矩：
 *   1. **`SKILL.md` 永远不能被排除**（少了它就不是技能；见 `matchesExclude` 的断言）；
 *   2. 被排除的文件**逐个记进 `ignored` 并写明是哪条图案排除的**——跳过必须大声，
 *      "少了零件"要在装之前就能看见（P7：宁可失败，不可静默降级）；
 *   3. 图案只用于**匹配相对路径**，绝不参与拼路径 ⇒ 没有 `..` 逃逸这回事（仍然显式拒绝）。
 */
export interface PathFilter {
  /** 只取匹配这些图案的（`SKILL.md` 始终保留）。不给 = 全取。 */
  include?: readonly string[]
  /** 跳过匹配这些图案的（在 `include` 之后应用）。 */
  exclude?: readonly string[]
}

/** 图案是否可能匹配**这个目录之下**的东西（用来避免白跑一趟子目录）。 */
function couldMatchUnder(dirRel: string, patterns: readonly string[]): boolean {
  return patterns.some((raw) => {
    const pattern = raw.replace(/^\.\//, '')
    const head = pattern.split('*')[0]!.replace(/\/$/, '')
    if (head === '') return true
    // 图案的前缀与这个目录有交集（互为前缀）才值得进去
    return dirRel.startsWith(head) || head.startsWith(`${dirRel}/`) || head === dirRel
  })
}

/** glob → 正则：`**` 跨目录，`*` 不跨目录，`?` 单个字符。 */
export function globToRegExp(pattern: string): RegExp {
  const cleaned = pattern.replace(/^\.\//, '').replace(/\/+$/, '')
  let out = ''
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!
    if (ch === '*') {
      const isDouble = cleaned[i + 1] === '*'
      if (isDouble) {
        // `**/` 连同后面的斜杠一起吞（`docs/**` 既要匹配 `docs/a.png`，也要匹配 `docs/x/y.png`）
        if (cleaned[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
      continue
    }
    if (ch === '?') {
      out += '[^/]'
      continue
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

/** 这个相对路径是否被某条 exclude 图案排除（返回命中的图案名，便于如实报出）。 */
export function matchingExclude(
  relPath: string,
  exclude: readonly string[] | undefined,
): string | null {
  if (!exclude || exclude.length === 0) return null
  // ★ 铁律：SKILL.md 不能被排除（否则抓出来的是一个没有入口的"技能"）
  if (relPath === 'SKILL.md') return null
  for (const pattern of exclude) {
    if (globToRegExp(pattern).test(relPath)) return pattern
    // 目录图案（`docs/**`）也要能整目录排除：`docs` 这一层本身也匹配
    if (globToRegExp(pattern).test(`${relPath}/`)) return pattern
  }
  return null
}

/** 有 `include` 时，这个路径是否被允许（`SKILL.md` 始终允许）。 */
function allowedByInclude(relPath: string, include: readonly string[] | undefined): boolean {
  if (!include || include.length === 0) return true
  if (relPath === 'SKILL.md') return true
  return include.some((pattern) => globToRegExp(pattern).test(relPath))
}

/** 清单里声明的图案做**形状**校验（在读清单时就报错，而不是抓的时候才发现）。 */
export function assertValidPathPatterns(
  patterns: readonly string[],
  field: 'include' | 'exclude',
  where: string,
): void {
  for (const pattern of patterns) {
    if (pattern.trim() === '') {
      throw new SkillSourceError('bad_input', `${where} 的 ${field} 里有空图案`)
    }
    if (pattern.startsWith('/') || pattern.includes('..')) {
      throw new SkillSourceError(
        'bad_input',
        `${where} 的 ${field} 图案必须是技能目录内的相对路径：${pattern}`,
        '图案只用来匹配相对路径，不参与拼路径——绝对路径与 `..` 在这里没有意义，一律拒绝。',
      )
    }
    if (globToRegExp(pattern).test('SKILL.md')) {
      throw new SkillSourceError(
        'bad_input',
        `${where} 的 ${field} 图案会排除 SKILL.md：${pattern}`,
        'SKILL.md 是技能的入口，少了它就不是技能。',
      )
    }
  }
}

// ─────────────────────────────────────────────────────────────
// name
// ─────────────────────────────────────────────────────────────

/**
 * 把任意来源名收敛成**技能名**（D236：一个技能一个名字，就是规范里的 `name`）。
 *
 * name 有严格格式（kebab-case、≤63 字符），它同时是**磁盘上的目录名**
 * （注入到 `.claude/skills/<name>/`）。而来源名是任意的：`My_Skill`、
 * `技能`、`foo.bar` 都可能出现。
 *
 * 收敛规则刻意保守：非 `[a-z0-9]` 一律变 `-`，压掉连续 `-`，去掉首尾 `-`。
 * 收敛后仍不合法就报错要求显式指定，**不瞎猜**。
 */
export function toSkillName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
}

/**
 * ★★ D329：**"技能名"这条规则只有这一份**。从前它被写成字面量四次（这里、`skill-maker.ts`、
 * `crystallize-artifacts.ts`、`agent-candidate.ts`）——四条路径各自判"这个名字行不行"，
 * 改一处另三处不会跟着变（D325 那次"定检与规范互相矛盾"正是这种缝）。
 * ⚠️ D333：上面那四处里的 `crystallize-artifacts.ts` 随沉淀退场删了，现在是三处；
 *   这一条规则本身不变（**只有这一份**）。
 *
 * `assertValidSkillName` 抛错（"装不进去就失败"那条路用）；`isValidSkillName` 不抛错
 * （预检要的是"说一句哪里不对"，不是异常）。
 */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/

/** 技能名合不合规（不抛错，给预检/判定用）。 */
export function isValidSkillName(name: string): boolean {
  return SKILL_NAME_PATTERN.test(name)
}

export function assertValidSkillName(name: string, hint: string | null = null): void {
  if (!SKILL_NAME_PATTERN.test(name)) {
    throw new SkillSourceError(
      'bad_name',
      `name「${name}」不合法：只能是小写字母、数字与连字符，并以字母或数字开头（最长 63 字符）。` +
        `它同时是磁盘上的目录名。`,
      hint,
    )
  }
}

// ─────────────────────────────────────────────────────────────
// 小工具
// ─────────────────────────────────────────────────────────────

/**
 * 大小写不对时给一句人话。
 *
 * macOS 的文件系统默认不分大小写，`skill.md` 也能被 `readFile('SKILL.md')`
 * 读到——于是同一个技能在 macOS 上装得上、在 Linux 上装不上，而 Claude Code
 * 找的也是**大写**那个名字。所以显式判别并说清，而不是"在 mac 上碰巧能用"。
 */
function skillMdCaseHint(names: readonly string[]): string | null {
  const wrong = names.find((n) => n.toLowerCase() === 'skill.md' && n !== 'SKILL.md')
  if (!wrong) return null
  return (
    `目录里有个「${wrong}」，但要求的是大写「SKILL.md」——macOS 上不分大小写所以能碰巧读到，` +
    `Linux 上就不行，CLI 找的也是大写那个。请改名。`
  )
}

function describeDir(names: readonly string[]): string {
  if (names.length === 0) return '这个目录是空的。'
  const shown = names.slice(0, 12).join('、')
  return `目录里有：${shown}${names.length > 12 ? ` …（共 ${names.length} 项）` : ''}`
}

/**
 * 判断是不是文本。
 *
 * 两个判据一起用，因为任一单独用都会误判：
 *   - **NUL 字节**：几乎所有二进制格式都含 0x00，而合法 UTF-8 文本不含；
 *   - **UTF-8 往返**：解码再编码回来不一致，说明不是合法 UTF-8（比如 GBK
 *     编码的中文）。直接当文本写进去会变成乱码，而且**是静默的**。
 */
export function isProbablyText(buf: Buffer): boolean {
  if (buf.includes(0)) return false
  return Buffer.from(buf.toString('utf8'), 'utf8').equals(buf)
}

interface CollectedFile {
  /** 相对技能根目录的路径（POSIX 风格，`/` 分隔）。 */
  relPath: string
  bytes: number
  text: string
  /**
   * 源文件是否带可执行位（只有**本地目录**这类来源说得清；GitHub 不保留 mode）。
   *
   * 少了它，作者 `chmod +x` 过的脚本装进来会变成 `-rw-r--r--`——实测（真 claude /
   * 真 codex）里模型 `./x.sh` 直接 `permission denied`，只能改写成 `sh x.sh`。
   * 收货侧的兜底规则只有一处：`isExecutableSkillFile`（protocol）。
   */
  executable?: boolean
}

/** 校验 SKILL.md 本身。空文件也是"没有 SKILL.md"——它同样不会生效。 */
function checkSkillMd(content: string): void {
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_SKILL_BYTES) {
    throw new SkillSourceError(
      'too_large',
      `SKILL.md 有 ${bytes} 字节，超过上限 ${MAX_SKILL_BYTES}。`,
      '技能正文是要被模型读进去的，过大的技能会挤掉真正的内容。',
    )
  }
  if (content.trim() === '') {
    throw new SkillSourceError('missing_skill_md', 'SKILL.md 是空的，装进来也不会生效。')
  }
}

/** 校验其余文件的大小、数量与总量。 */
function checkOthers(files: readonly CollectedFile[]): void {
  if (files.length + 1 > MAX_FILES) {
    throw new SkillSourceError(
      'too_many_files',
      `文件太多：含 SKILL.md 共 ${files.length + 1} 个，上限 ${MAX_FILES} 个。`,
      '支持文件应当是技能需要的少量文本（脚本、参考文档），不是整个仓库。',
    )
  }
  let total = 0
  for (const file of files) {
    if (file.bytes > MAX_SUPPORT_FILE_BYTES) {
      throw new SkillSourceError(
        'too_large',
        `支持文件 ${file.relPath} 有 ${file.bytes} 字节，超过单文件上限 ${MAX_SUPPORT_FILE_BYTES}。`,
      )
    }
    total += file.bytes
  }
  if (total > MAX_TOTAL_BYTES) {
    throw new SkillSourceError(
      'too_large',
      `所有文件加起来 ${total} 字节，超过总量上限 ${MAX_TOTAL_BYTES}。`,
    )
  }
}

function assemble(input: {
  name: string
  sourceRef: string
  resolvedFrom: string
  skillMd: string
  others: readonly CollectedFile[]
  ignored: Array<{ path: string; reason: string }>
  excluded?: ReadonlyArray<{ path: string; pattern: string }>
}): ResolvedSkillSource {
  const files: Record<string, string> = {}
  for (const file of input.others) files[file.relPath] = file.text

  /*
   * ★ 哪些支持文件该带可执行位：来源说得清的（本地目录 stat 到 `+x`）算数，
   *   说不清的按扩展名兜底（见 `isExecutableSkillFile` 的说明）。**在这里一次算完**，
   *   后面（写磁盘、注入工作目录）都是照这份名单 chmod——两处各算一次必然漂。
   */
  const executable = input.others
    .filter((f) => f.executable === true || isExecutableSkillFile(f.relPath, null))
    .map((f) => f.relPath)

  const excluded = input.excluded ?? []
  return {
    name: input.name,
    body: input.skillMd,
    files,
    ...(executable.length > 0 ? { executable } : {}),
    sourceRef: input.sourceRef,
    resolvedFrom: input.resolvedFrom,
    included: [
      { path: 'SKILL.md', bytes: Buffer.byteLength(input.skillMd, 'utf8') },
      ...input.others.map((f) => ({ path: f.relPath, bytes: f.bytes })),
    ],
    // ★ 被排除的东西**也在 `ignored` 里出现**（同一个真相的两种呈现）：`ignored`
    //   是"装进来时如实显示没装什么"用的，`excluded` 是"这是清单声明的、不是出错"
    //   用的。少了前者，跳过的文件就没人看见了。
    ignored: [
      ...input.ignored,
      ...excluded.map((e) => ({
        path: e.path,
        reason: `清单里排除了（${e.pattern}）—— 这是维护者的声明，不是抓取出错`,
      })),
    ],
    excluded: [...excluded],
  }
}

// ─────────────────────────────────────────────────────────────
// 来源①：本地目录
// ─────────────────────────────────────────────────────────────

interface Collected {
  skillMd: string | null
  others: CollectedFile[]
  ignored: Array<{ path: string; reason: string }>
  /** 被清单图案排除的（结构化；见 `ResolvedSkillSource.excluded`）。 */
  excluded?: Array<{ path: string; pattern: string }>
  /** 顶层条目的名字（缺 SKILL.md 时用来说清"这里有什么"）。 */
  topLevelNames: string[]
}

/**
 * 读一个本地目录。
 *
 * 路径必须**绝对**（`~` 会展开）。相对路径不能用：daemon 的当前目录是启动它的
 * 地方，同一个相对路径"从项目目录启动"和"从别处启动"指向完全不同的位置——
 * 那是最难查的一类"为什么装到别处去了"。
 */
export async function resolveLocalPath(
  inputPath: string,
  options: { name?: string | null; sourceRef?: string | null } = {},
): Promise<ResolvedSkillSource> {
  const expanded = expandHome(inputPath)

  if (!isAbsolute(expanded)) {
    throw new SkillSourceError(
      'bad_input',
      `路径必须是绝对路径：${inputPath}`,
      '相对路径取决于 daemon 是从哪个目录启动的，同一个路径可能指向完全不同的地方。',
    )
  }

  let info
  try {
    info = await stat(expanded)
  } catch {
    throw new SkillSourceError('not_found', `路径不存在：${expanded}`)
  }

  // 允许直接指向 SKILL.md：从编辑器/Finder 复制过来的常常是文件路径
  let dir = expanded
  if (info.isFile()) {
    if (basename(expanded) !== 'SKILL.md') {
      throw new SkillSourceError(
        'not_a_directory',
        `这是一个文件，不是技能目录：${expanded}`,
        '技能是一个目录，里面至少要有 SKILL.md。',
      )
    }
    dir = dirname(expanded)
  } else if (!info.isDirectory()) {
    throw new SkillSourceError('not_a_directory', `既不是文件也不是目录：${expanded}`)
  }

  const collected = await collectLocal(dir)
  const fallback = basename(dir)
  const name = options.name ?? toSkillName(fallback)
  assertValidSkillName(
    name,
    `来源目录名是「${fallback}」，收敛后是「${toSkillName(fallback)}」。如果这不对，请显式指定 name。`,
  )
  return finish(collected, {
    name,
    // 调用方可以给一个更贴切的来源标识（例如「从本地安装」页签给的
    // `localdir:<根目录>`）——没有就用默认的 `path:<技能目录>`。
    sourceRef: options.sourceRef?.trim() || `path:${dir}`,
    resolvedFrom: dir,
    emptyDirNames: [],
  })
}

function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

async function collectLocal(
  root: string,
  options: { onlyMentionedTopDirs?: boolean; filter?: PathFilter | null } = {},
): Promise<Collected> {
  const others: CollectedFile[] = []
  const ignored: Array<{ path: string; reason: string }> = []
  const excluded: Array<{ path: string; pattern: string }> = []
  const topLevelNames: string[] = []
  let skillMd: string | null = null

  // ★ 2026-12（git 部分检出）：`onlyMentionedTopDirs` 从"下载前判"变成"下载后本地判"
  //   ——git 只能目录级下载，整目录已下来，这里按 SKILL.md 正文取舍顶层目录。
  //   预读根 SKILL.md（不大）；没有/读不了就当"没提到任何目录"（finish 会如实报缺）。
  const filter = options.filter ?? null
  let skillMdPreview = ''
  if (options.onlyMentionedTopDirs === true) {
    try {
      const buf = await readFile(join(root, 'SKILL.md'))
      if (isProbablyText(buf)) skillMdPreview = buf.toString('utf8')
    } catch {
      skillMdPreview = ''
    }
  }

  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      // 读不了的子目录算"没装进来"，不是失败——但必须如实记下来
      ignored.push({ path: relative(root, dir) || '.', reason: '目录读不了（权限？），已跳过' })
      return
    }

    for (const entry of entries) {
      const full = join(dir, entry.name)
      const rel = relative(root, full).split(sep).join('/')
      if (depth === 0) topLevelNames.push(entry.name)

      // 符号链接一律不跟随：既可能指到技能目录外面，也可能成环
      if (entry.isSymbolicLink()) {
        ignored.push({ path: rel, reason: '符号链接，未跟随' })
        continue
      }
      if (entry.isDirectory()) {
        // 技能安装路（onlyMentionedTopDirs）：根目录非标准目录——SKILL.md 提到过才收
        if (
          options.onlyMentionedTopDirs === true &&
          depth === 0 &&
          !ALWAYS_INCLUDED_DIRS.has(entry.name) &&
          !mentionsDirName(skillMdPreview, entry.name)
        ) {
          ignored.push({
            path: rel,
            reason: 'SKILL.md 没有提到这个目录 ⇒ 未下载（references/scripts/templates 不受此限）',
          })
          continue
        }
        if (SKIP_DIRS.has(entry.name)) {
          ignored.push({ path: rel, reason: '版本库/依赖目录，不属于技能内容' })
          continue
        }
        // 清单 include/exclude：目录级剪枝（一个子目录不可能命中任何 include 图案时
        // 连进去都不用）
        if (filter !== null) {
          const byExclude = matchingExclude(rel, filter.exclude)
          if (byExclude) {
            excluded.push({ path: `${rel}/`, pattern: byExclude })
            continue
          }
          if (filter.include && !couldMatchUnder(rel, filter.include)) {
            excluded.push({ path: `${rel}/`, pattern: `include: ${filter.include.join(' ')}` })
            continue
          }
        }
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) {
        ignored.push({ path: rel, reason: '不是普通文件' })
        continue
      }
      if (filter !== null) {
        const byExclude = matchingExclude(rel, filter.exclude)
        if (byExclude) {
          excluded.push({ path: rel, pattern: byExclude })
          continue
        }
        if (!allowedByInclude(rel, filter.include)) {
          excluded.push({ path: rel, pattern: `include: ${(filter.include ?? []).join(' ')}` })
          continue
        }
      }

      const buf = await readFile(full)
      // ★ 分批第 183 批（使用者拍板）：**支持文件**太大就跳过并记下来，不挡整单
      //   （真缺陷回放：distilly 仓库的 docs/social-preview.png 860 KB，以前整次
      //   安装直接报「响应声明的长度是 859971 字节」）。SKILL.md 例外：它是内容
      //   本体，超限在 `checkSkillMd` 里说清楚（与本地路径安装同一句）。
      if (buf.length > MAX_SUPPORT_FILE_BYTES && rel !== 'SKILL.md') {
        ignored.push({ path: rel, reason: `超过单文件上限 ${MAX_SUPPORT_FILE_BYTES}，已跳过` })
        continue
      }
      if (!isProbablyText(buf)) {
        // ★ SKILL.md 是二进制时**不能**笼统地报"没有 SKILL.md"：它明明在，
        //   只是内容不对。说成"没有"会让人一遍遍检查文件名和路径，
        //   而真正的问题在文件内容。
        if (rel === 'SKILL.md') {
          throw new SkillSourceError(
            'binary_file',
            `SKILL.md 不是文本文件（含二进制内容）：${full}`,
            '技能正文会被读进模型上下文，必须是 UTF-8 文本。',
          )
        }
        ignored.push({
          path: rel,
          reason: '二进制文件，首版只支持文本支持文件（装进来会写坏，所以明确没装）',
        })
        continue
      }
      const text = buf.toString('utf8')
      if (rel === 'SKILL.md') skillMd = text
      else {
        // ★ stat 失败（文件在读的瞬间被删）按"不可执行"处理：不是装坏了，
        //   只是那一项没有信号——扩展名兜底仍然在（见 `isExecutableSkillFile`）。
        let executable = false
        try {
          executable = ((await stat(full)).mode & 0o111) !== 0
        } catch {
          executable = false
        }
        others.push({ relPath: rel, bytes: buf.length, text, executable })
      }
    }
  }

  await walk(root, 0)
  return { skillMd, others, ignored, excluded, topLevelNames }
}

/** 公共收尾：SKILL.md 存在性检查 + 限额 + 组装。 */
function finish(
  collected: Collected,
  meta: { name: string; sourceRef: string; resolvedFrom: string; emptyDirNames: string[] },
): ResolvedSkillSource {
  if (collected.skillMd === null) {
    const names = collected.topLevelNames.length > 0 ? collected.topLevelNames : meta.emptyDirNames
    const hints = [describeDir(names), skillMdCaseHint(names)].filter(Boolean)
    throw new SkillSourceError(
      'missing_skill_md',
      `这里没有 SKILL.md，所以它不是技能：${meta.resolvedFrom}`,
      hints.join(' '),
    )
  }

  checkSkillMd(collected.skillMd)
  checkOthers(collected.others)

  return assemble({
    name: meta.name,
    sourceRef: meta.sourceRef,
    resolvedFrom: meta.resolvedFrom,
    skillMd: collected.skillMd,
    others: collected.others,
    ignored: collected.ignored,
    ...(collected.excluded ? { excluded: collected.excluded } : {}),
  })
}

// ─────────────────────────────────────────────────────────────
// 来源②：GitHub 链接
// ─────────────────────────────────────────────────────────────

export interface GithubTarget {
  owner: string
  repo: string
  /** 分支/标签/提交。没给就用仓库默认分支。 */
  ref: string | null
  /** 仓库内的**目录**路径（`''` 表示仓库根）。 */
  dir: string
  /** 链接直接指向的文件（`blob`/`raw` 形态），否则 null。 */
  file: string | null
  /** 原始链接的形态——用于给出更贴切的错误提示。 */
  form: 'repo' | 'tree' | 'blob' | 'raw' | 'api'
}

/**
 * 解析 GitHub 链接。
 *
 * 支持四种形态，因为这四种都是使用者会真的复制到的东西：
 *
 *   https://github.com/{o}/{r}                                    （仓库根）
 *   https://github.com/{o}/{r}/tree/{ref}/{dir}                    （目录，最常用）
 *   https://github.com/{o}/{r}/blob/{ref}/{dir}/SKILL.md           （文件）
 *   https://raw.githubusercontent.com/{o}/{r}/{ref}/{dir}/SKILL.md （Raw 按钮）
 *
 * `blob` 与 `raw` 都指向文件，所以会**取它所在的目录**——这样支持文件也能
 * 一起装上，而不是"同一个技能因为链接形态不同装出两种结果"。
 *
 * ⚠️ 已知限制：`ref` 只取**第一段**。分支名本身含斜杠（`feature/x`）时会被切错，
 *    此时 GitHub API 返回 404，我们会明确说出来。要正确处理得拿候选 ref 逐个
 *    探测（更多请求、更多失败模式），而含斜杠的分支名很少见。
 */
export function parseGithubUrl(url: string): GithubTarget {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new SkillSourceError('unsupported_url', `这不是一个合法的链接：${url}`)
  }

  if (parsed.protocol !== 'https:') {
    throw new SkillSourceError(
      'unsupported_url',
      `只支持 https 链接：${url}`,
      '技能正文会直接进模型的上下文，明文下载的内容无法与来源建立可信关联。',
    )
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new SkillSourceError(
      'blocked_host',
      `目前只支持 GitHub 的链接（github.com / raw.githubusercontent.com），收到的是：${parsed.hostname}`,
      '让本地服务去抓任意地址会变成一个对内网的访问跳板。要装本机上的技能，请用「本地目录」那条路径。',
    )
  }

  const segments = parsed.pathname.split('/').filter((s) => s !== '')
  const decode = (s: string): string => {
    try {
      return decodeURIComponent(s)
    } catch {
      return s
    }
  }

  if (parsed.hostname === 'raw.githubusercontent.com') {
    const [owner, repo, ref, ...rest] = segments
    if (!owner || !repo || !ref || rest.length === 0) {
      throw new SkillSourceError('unsupported_url', `Raw 链接缺少必要部分：${url}`)
    }
    const file = rest.map(decode).join('/')
    return { owner, repo, ref, dir: parentDir(file), file, form: 'raw' }
  }

  if (parsed.hostname === 'api.github.com') {
    // 有人会直接复制 API 链接。认识的形态是 /repos/{o}/{r}/contents/{path}?ref=
    const [head, owner, repo, contents, ...rest] = segments
    if (head !== 'repos' || !owner || !repo) {
      throw new SkillSourceError('unsupported_url', `不认识的 GitHub API 链接：${url}`)
    }
    const ref = parsed.searchParams.get('ref')
    if (contents !== 'contents') return { owner, repo, ref, dir: '', file: null, form: 'api' }
    const dir = rest.map(decode).join('/')
    return { owner, repo, ref, dir, file: null, form: 'api' }
  }

  const [owner, repo, marker, ref, ...rest] = segments
  if (!owner || !repo) {
    throw new SkillSourceError('unsupported_url', `链接里没有仓库：${url}`)
  }
  if (marker === undefined) return { owner, repo, ref: null, dir: '', file: null, form: 'repo' }
  if (marker !== 'tree' && marker !== 'blob') {
    throw new SkillSourceError(
      'unsupported_url',
      `不支持的链接形态（${marker}）：${url}`,
      '请给出仓库根、目录（…/tree/<ref>/<目录>）或 SKILL.md（…/blob/<ref>/…/SKILL.md）的链接。',
    )
  }
  if (ref === undefined) {
    throw new SkillSourceError('unsupported_url', `${marker} 链接缺少分支/标签：${url}`)
  }

  const restPath = rest.map(decode).join('/')
  if (marker === 'blob') {
    if (restPath === '') {
      throw new SkillSourceError('unsupported_url', `blob 链接缺少文件路径：${url}`)
    }
    return { owner, repo, ref, dir: parentDir(restPath), file: restPath, form: 'blob' }
  }
  return { owner, repo, ref, dir: restPath, file: null, form: 'tree' }
}

function parentDir(filePath: string): string {
  return filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : ''
}

export async function resolveGithubUrl(
  url: string,
  options: { name?: string | null } = {},
  deps: ResolveDeps = {},
): Promise<ResolvedSkillSource> {
  const target = parseGithubUrl(url)

  // blob/raw 指向文件：必须是 SKILL.md，然后按**它所在的目录**解析
  // （这样支持文件会一起装上，而不是只有那一个文件）
  if (target.file !== null && basename(target.file) !== 'SKILL.md') {
    throw new SkillSourceError(
      'unsupported_url',
      `这个链接指向的是「${basename(target.file)}」，不是 SKILL.md。`,
      '请给出 SKILL.md 的链接，或者它所在目录的链接。',
    )
  }

  // ★ 2026-12：GitHub 抓取改成 **git 部分检出**（使用者拍板"目录粒度一次下载，
  //   接受进程依赖"）——clone 到临时目录、sparse-checkout 目标目录，然后本地扫描
  //   挑文件（与本地路径安装同一套收集）。技能特有的取舍（`onlyMentionedTopDirs`
  //   提及判断、`filter` include/exclude）在本地扫描时应用：git 只能目录级下载，
  //   收的文件集合不变，代价是没提到的目录也下了（使用者已知并接受）。
  const checkedOut = await gitCheckoutTree(target, deps)
  try {
    const collected = await collectLocal(checkedOut.dir, {
      ...(deps.onlyMentionedTopDirs === true ? { onlyMentionedTopDirs: true } : {}),
      ...(deps.filter ? { filter: deps.filter } : {}),
    })

    const fallback = target.dir === '' ? target.repo : basename(target.dir)
    const name = options.name ?? toSkillName(fallback)
    assertValidSkillName(
      name,
      `来源名是「${fallback}」，收敛后是「${toSkillName(fallback)}」。要改请显式指定 name。`,
    )

    return finish(collected, {
      name,
      sourceRef:
        `github:${target.owner}/${target.repo}@${target.ref ?? 'default'}` +
        `${target.dir ? `:${target.dir}` : ''}`,
      resolvedFrom:
        `${target.owner}/${target.repo}${target.ref ? `@${target.ref}` : ''}` +
        `${target.dir ? `:${target.dir}` : ':（仓库根）'}`,
      emptyDirNames: [],
    })
  } finally {
    await checkedOut.cleanup()
  }
}

// ─────────────────────────────────────────────────────────────
// 通用目录抓取（"目录即实体"的包：智能体包等）
// ─────────────────────────────────────────────────────────────

/**
 * 一个"目录即实体"的包（目前是**智能体包**）：GitHub / 本地路径 → 目录里的全部文本文件。
 *
 * 与 `resolveGithubUrl` / `resolveLocalPath` 的区别只有一处：**不要求 SKILL.md**。
 * 技能是 `SKILL.md` 目录；智能体包是 `agent.json + instructions.md + skills/` 目录，
 * 判据不同，但"怎么从 GitHub 安全地取回一个目录"是同一件事——2026-12 起这条
 * 与技能那条**共用 git 部分检出**（`gitCheckoutTree`），只差收集后的校验。
 *
 * ⚠️ 可执行位：git 检出保留 mode（`core.fileMode`），所以从 GitHub 装回来的包
 *    可执行位是**真实 stat** 到的（与本地路径同一待遇），不再需要扩展名兜底。
 */
/**
 * ══════════════════════════════════════════════════════════════════
 * git 部分检出（2026-12，使用者拍板）
 * ══════════════════════════════════════════════════════════════════
 *
 * 为什么是 git 而不是 HTTP 逐文件（contents API + raw）：
 *   · contents API 匿名限额 60 次/小时，而 contents 是**一层一层**列的——
 *     pstack 实体包 129 个目录 = 129 次请求，第 61 个起被拒（真实撞限事故）；
 *   · 文件仍要逐个 raw 下载（605 个），通路不稳时挂 10–20 分钟（真实事故）。
 *
 * git 部分检出（`--depth 1 --filter=blob:none` + sparse-checkout）**一次网络会话**
 * 只传输目标目录的 blob：不撞 API 限额、不下载仓库其余部分、可执行位真实保留。
 * 代价（使用者拍板时已知并接受）：daemon 依赖本机 git 进程；sparse-checkout
 * cone 模式只能**目录级**选择（技能安装的提及取舍 / 清单 include-exclude 变成
 * 下载后本地过滤——收的文件集合不变，只是没提到的目录也下了）。
 *
 * 安全边界与 HTTP 路同一精神：URL 只从 `parseGithubUrl`（白名单 hostname）拼，
 * 命令走 spawn 参数数组（无 shell）。★ 2026-12 实测订正：git 路**直连**
 * （不挂 http.proxy——加速器是 raw/API 反代、不代理 git 协议），令牌经
 * `git -c http.extraHeader=` 直连时传给 github.com 自己。
 */
async function gitCheckoutTree(
  target: GithubTarget,
  deps: ResolveDeps,
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const gitExec = deps.gitExec ?? realGitExec
  const timeoutMs = deps.treeTimeoutMs ?? GITHUB_TREE_TIMEOUT_MS

  // 临时目录：系统 tmp 下 mkdtemp（实现代码允许；只有**测试文件**不许出现
  // tmpdir()——测试注入 gitExec 后不真 clone，这里的临时目录依然会建）。
  const tmp = await mkdtemp(join(tmpdir(), 'agentdeck-skill-source-'))
  let cloned = false
  try {
    const directUrl = `https://github.com/${target.owner}/${target.repo}.git`
    // ★ 2026-12（使用者拍板 A）：配了加速器就**前缀模式**走它——`{代理}/{原URL}`，
    //   与 `githubRequestTarget` 同一套规则（清单抓取那条路用的就是这个形状）。
    //   与"当 HTTP 代理用"（CONNECT 隧道，实测 400）不同：前缀模式是普通 HTTP
    //   转发，gh-proxy 家族部分实例支持 git clone。不支持的实例 git 自己会报错
    //   （stderr 原样带出来）。
    const cloneUrl = deps.githubProxy ? `${deps.githubProxy}/${directUrl}` : directUrl
    const cloneArgs: string[] = ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', '--sparse']
    if (target.ref !== null) cloneArgs.push('--branch', target.ref)
    // ★ 走代理时**不带我们的 token**（与 `githubRequestTarget` 的 `sendAuth: false`
    //   同一条规矩：代理自己有凭证，我们的 token 不该交给第三方）。直连时才带。
    if (deps.githubToken && !deps.githubProxy) {
      cloneArgs.unshift('-c', `http.extraHeader=Authorization: Bearer ${deps.githubToken}`)
    }
    cloneArgs.push(cloneUrl, tmp)
    await gitExec(cloneArgs, timeoutMs)
    cloned = true

    // sparse-checkout 目标目录（cone 模式；仓库根时不需要——clone --sparse 默认只
    // 检出根文件，直接 checkout 即可）
    if (target.dir !== '') {
      await gitExec(['-C', tmp, 'sparse-checkout', 'set', target.dir], timeoutMs)
    }
    await gitExec(['-C', tmp, 'checkout'], timeoutMs)

    const dir = target.dir === '' ? tmp : join(tmp, target.dir)
    return {
      dir,
      cleanup: async () => {
        // 用 `rm` 递归清理临时仓库；失败也吞掉（临时目录，清不掉不致命）
        await rm(tmp, { recursive: true, force: true }).catch(() => {})
      },
    }
  } catch (err) {
    if (cloned) {
      await rm(tmp, { recursive: true, force: true }).catch(() => {})
    }
    throw err
  }
}

/**
 * 真实 git 执行器：spawn 本机 git（参数数组，无 shell），超时到点 kill 进程——
 * "有异常要报错，不要让用户感觉一直在安装"（使用者拍板）：clone 卡住到点就
 * 明确失败，不无限挂。`git` 不在 PATH 时同样报得清。
 */
async function realGitExec(args: readonly string[], timeoutMs: number): Promise<void> {
  // stderr 收进结果里：git 失败时只报 `exit 128` 而不知道它为什么失败（比如
  // "CONNECT tunnel failed" 这种真实原因）等于让使用者对着错误干瞪眼。
  //
  // ★ 2026-12（实测踩到）：git 走 HTTP/2 访问 GitHub 时，部分网络环境报
  //   `Error in the HTTP2 framing layer`（exit 128）——直连 GitHub 本身是通的，
  //   坏在 HTTP/2 帧。降级 HTTP/1.1 是兼容性最稳的解法（`git config http.version`）。
  //   对所有 git 调用统一降级：clone 与 sparse-checkout/checkout 都是本地或同一
  //   传输，HTTP/1.1 没有语义差别（只是少了多路复用）。
  const child = spawn('git', ['-c', 'http.version=HTTP/1.1', ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (d: Buffer) => (stderr += String(d)))
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        // 到点 kill 主进程；git 自己拉起的 git-remote-https 之类子进程随主进程退出。
        // 把"还在慢慢试"变成"明确说失败"（使用者拍板）。
        child.kill('SIGKILL')
        reject(
          new SkillSourceError(
            'timeout',
            `git 命令超过 ${Math.round(timeoutMs / 1000)} 秒还没完成，已停止。`,
            '网络不稳时稍后再试，或把包下载到本地、用「路径/GitHub」安装。',
          ),
        )
      }, timeoutMs)
      child.on('exit', (code, signal) => {
        clearTimeout(timer)
        resolve({ code, signal })
      })
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    },
  )
  if (result.code !== 0) {
    const detail = stderr.trim().slice(0, 500)
    throw new SkillSourceError(
      'git_failed',
      `git 命令失败（exit ${String(result.code)}）：git ${args.join(' ')}` +
        (detail !== '' ? `\n${detail}` : ''),
      '需要本机装有 git（GitHub 安装走 git 部分检出）。',
    )
  }
  return
}

export interface ResolvedTree {
  /** 相对包根的路径（POSIX）→ UTF-8 文本内容。 */
  files: Record<string, string>
  /** 该带可执行位的相对路径（本地 stat 到的 + 扩展名兜底）。 */
  executable: string[]
  /** 明确没装进来的东西及原因（二进制 / 超限 / 跳过目录……）。 */
  ignored: Array<{ path: string; reason: string }>
  /** 被路径过滤排除的东西（保留给将来清单声明 include/exclude 用；目前恒空）。 */
  excluded: Array<{ path: string; pattern: string }>
  resolvedFrom: string
  sourceRef: string
  /** 包根下第一层的条目名（给人看"这个包里有什么"）。 */
  topLevelNames: string[]
}

/** 通用收集器的中间形状（两种来源共用一个 walk 结果）。 */
interface TreeCollected {
  files: Array<{ relPath: string; bytes: number; text: string; executable: boolean }>
  ignored: Array<{ path: string; reason: string }>
  excluded: Array<{ path: string; pattern: string }>
  topLevelNames: string[]
}

function toResolvedTree(collected: TreeCollected, sourceRef: string, resolvedFrom: string): ResolvedTree {
  const files: Record<string, string> = {}
  const executable: string[] = []
  for (const f of collected.files) {
    files[f.relPath] = f.text
    if (f.executable) executable.push(f.relPath)
  }
  return {
    files,
    executable,
    ignored: collected.ignored,
    excluded: collected.excluded,
    resolvedFrom,
    sourceRef,
    topLevelNames: collected.topLevelNames,
  }
}

/** 本地版本：walk 目录，全部文本文件（可执行位 stat 源文件）。 */
async function collectLocalTree(root: string): Promise<TreeCollected> {
  const files: TreeCollected['files'] = []
  const ignored: Array<{ path: string; reason: string }> = []
  const topLevelNames: string[] = []
  let total = 0

  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      ignored.push({ path: relative(root, dir) || '.', reason: '目录读不了（权限？），已跳过' })
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      const rel = relative(root, full).split(sep).join('/')
      if (depth === 0) topLevelNames.push(entry.name)
      if (entry.isSymbolicLink()) {
        ignored.push({ path: rel, reason: '符号链接，未跟随' })
        continue
      }
      if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH) {
          ignored.push({ path: rel, reason: `目录层数超过上限 ${MAX_DEPTH}，未跟随` })
          continue
        }
        if (SKIP_DIRS.has(entry.name)) {
          ignored.push({ path: rel, reason: '版本库/依赖目录，不属于实体内容' })
          continue
        }
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) {
        ignored.push({ path: rel, reason: '不是普通文件' })
        continue
      }
      const buf = await readFile(full)
      if (buf.length > MAX_SUPPORT_FILE_BYTES) {
        throw new SkillSourceError(
          'too_large',
          `文件 ${rel} 有 ${buf.length} 字节，超过单文件上限 ${MAX_SUPPORT_FILE_BYTES}。`,
        )
      }
      if (!isProbablyText(buf)) {
        ignored.push({ path: rel, reason: '二进制文件，首版只支持文本文件' })
        continue
      }
      const text = buf.toString('utf8')
      total += buf.length
      if (total > MAX_TOTAL_BYTES) {
        throw new SkillSourceError(
          'too_large',
          `所有文件加起来 ${total} 字节，超过总量上限 ${MAX_TOTAL_BYTES}。`,
        )
      }
      let executable = false
      try {
        executable = ((await stat(full)).mode & 0o111) !== 0
      } catch {
        executable = false
      }
      files.push({ relPath: rel, bytes: buf.length, text, executable })
    }
  }

  await walk(root, 0)
  if (files.length > MAX_FILES) {
    throw new SkillSourceError('too_many_files', `文件太多：共 ${files.length} 个，上限 ${MAX_FILES} 个。`)
  }
  return { files, ignored, excluded: [], topLevelNames }
}

/**
 * 从一个 GitHub 链接取回一个"目录即实体"的包（不要求 SKILL.md）。
 *
 * 链接必须指向**目录**（`tree`/仓库根形态）——指向文件（`blob`/`raw`）会被拒，
 * 因为实体包不是一个文件。
 */
export async function resolveGithubTree(url: string, deps: ResolveDeps = {}): Promise<ResolvedTree> {
  const target = parseGithubUrl(url)
  if (target.file !== null) {
    throw new SkillSourceError(
      'unsupported_url',
      `这个链接指向的是一个文件，不是实体包目录：${url}`,
      '实体包是一个目录（agent.json + instructions.md + skills/）。请给出目录链接。',
    )
  }
  // ★ 2026-12：GitHub 抓取改成 **git 部分检出**（使用者拍板"目录粒度一次下载，
  //   接受进程依赖"）——clone 到临时目录、sparse-checkout 目标目录，然后本地扫描
  //   挑文件（与本地路径安装同一套收集）。实体包没有技能那套取舍（无提及判断、
  //   无 include/exclude），`collectLocalTree` 直接扫。
  const checkedOut = await gitCheckoutTree(target, deps)
  try {
    const collected = await collectLocalTree(checkedOut.dir)
    return toResolvedTree(
      collected,
      `github:${target.owner}/${target.repo}@${target.ref ?? 'default'}` +
        `${target.dir ? `:${target.dir}` : ''}`,
      `${target.owner}/${target.repo}${target.ref ? `@${target.ref}` : ''}` +
        `${target.dir ? `:${target.dir}` : ':（仓库根）'}`,
    )
  } finally {
    await checkedOut.cleanup()
  }
}

/**
 * 从本地路径取回一个"目录即实体"的包（不要求 SKILL.md）。
 *
 * 只接受**目录**（与技能那条路不同：不认"直接指向文件"——实体包的形状是目录，
 * 没有"单文件即包"这种东西）。
 */
export async function resolveLocalTree(inputPath: string, sourceRef: string | null = null): Promise<ResolvedTree> {
  const expanded = expandHome(inputPath)
  if (!isAbsolute(expanded)) {
    throw new SkillSourceError(
      'bad_input',
      `路径必须是绝对路径：${inputPath}`,
      '相对路径取决于 daemon 是从哪个目录启动的，同一个路径可能指向完全不同的地方。',
    )
  }
  let info
  try {
    info = await stat(expanded)
  } catch {
    throw new SkillSourceError('not_found', `路径不存在：${expanded}`)
  }
  if (!info.isDirectory()) {
    throw new SkillSourceError('not_a_directory', `既不是文件也不是目录：${expanded}`)
  }
  const collected = await collectLocalTree(expanded)
  return toResolvedTree(collected, sourceRef?.trim() || `path:${expanded}`, expanded)
}

// ─────────────────────────────────────────────────────────────
// 技能包：发布者定义的原子 Skill 集合
// ─────────────────────────────────────────────────────────────

export interface ResolvedSkillPackSource {
  /** 包根来源标识。每个成员还会在这个值后追加自己的目录名。 */
  sourceRef: string
  /** 人可读的包根位置。 */
  resolvedFrom: string
  /** 包内全部成员；空数组会直接报错，不产出半包。 */
  skills: ResolvedSkillSource[]
  /** 包里明确没有作为 Skill 收进来的项。 */
  ignored: Array<{ path: string; reason: string }>
}

export type SkillPackSourceSpec =
  | Extract<SkillSourceSpec, { kind: 'path' }>
  | Extract<SkillSourceSpec, { kind: 'url' }>

/**
 * 从本地目录解析一个技能包：包根本身不是 Skill，直属一级目录才是成员。
 *
 * 只收带 SKILL.md 的直属目录；其他文件或目录记录为 ignored。任一成员自身不合法时
 * 整包失败——不在解析阶段留下“看起来可以装”的半包。
 */
export async function resolveLocalSkillPack(
  inputPath: string,
  sourceRef: string | null = null,
): Promise<ResolvedSkillPackSource> {
  const expanded = expandHome(inputPath)
  if (!isAbsolute(expanded)) {
    throw new SkillSourceError(
      'bad_input',
      `路径必须是绝对路径：${inputPath}`,
      '相对路径取决于 daemon 是从哪个目录启动的，同一个路径可能指向完全不同的地方。',
    )
  }
  let info
  try {
    info = await stat(expanded)
  } catch {
    throw new SkillSourceError('not_found', `路径不存在：${expanded}`)
  }
  if (!info.isDirectory()) {
    throw new SkillSourceError('not_a_directory', `技能包必须是一个目录：${expanded}`)
  }
  return collectSkillPack(expanded, sourceRef?.trim() || `path:${expanded}`, expanded)
}

/** 从 GitHub 目录解析一个技能包；边界、限额与 git 取包规则和单 Skill 完全一致。 */
export async function resolveGithubSkillPack(
  url: string,
  deps: ResolveDeps = {},
): Promise<ResolvedSkillPackSource> {
  const target = parseGithubUrl(url)
  if (target.file !== null) {
    throw new SkillSourceError(
      'unsupported_url',
      `这个链接指向的是一个文件，不是技能包目录：${url}`,
      '技能包链接应指向包含多个技能目录的父目录。',
    )
  }
  const checkedOut = await gitCheckoutTree(target, deps)
  try {
    const sourceRef =
      `github:${target.owner}/${target.repo}@${target.ref ?? 'default'}` +
      `${target.dir ? `:${target.dir}` : ''}`
    const resolvedFrom =
      `${target.owner}/${target.repo}${target.ref ? `@${target.ref}` : ''}` +
      `${target.dir ? `:${target.dir}` : ':（仓库根）'}`
    return await collectSkillPack(checkedOut.dir, sourceRef, resolvedFrom)
  } finally {
    await checkedOut.cleanup()
  }
}

/** 解析界面/清单传来的技能包来源。payload 不是目录来源，因此不属于技能包契约。 */
export async function resolveSkillPackSource(
  spec: SkillPackSourceSpec,
  deps: ResolveDeps = {},
): Promise<ResolvedSkillPackSource> {
  return spec.kind === 'path'
    ? resolveLocalSkillPack(spec.path, spec.sourceRef ?? null)
    : resolveGithubSkillPack(spec.url, deps)
}

async function collectSkillPack(
  root: string,
  sourceRef: string,
  resolvedFrom: string,
): Promise<ResolvedSkillPackSource> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (err) {
    throw new SkillSourceError(
      'not_a_directory',
      `技能包目录读不了：${resolvedFrom}`,
      err instanceof Error ? err.message : String(err),
    )
  }

  const skills: ResolvedSkillSource[] = []
  const ignored: Array<{ path: string; reason: string }> = []
  const names = new Set<string>()
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.isSymbolicLink()) {
      ignored.push({ path: entry.name, reason: '符号链接，未跟随' })
      continue
    }
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    try {
      const skillMd = await stat(join(dir, 'SKILL.md'))
      if (!skillMd.isFile()) {
        ignored.push({ path: `${entry.name}/`, reason: 'SKILL.md 不是普通文件' })
        continue
      }
    } catch {
      ignored.push({ path: `${entry.name}/`, reason: '目录内没有 SKILL.md，未作为技能安装' })
      continue
    }

    const skill = await resolveLocalPath(dir, { sourceRef: `${sourceRef}/${entry.name}` })
    if (names.has(skill.name)) {
      throw new SkillSourceError(
        'bad_input',
        `技能包内有两个同名技能「${skill.name}」：${resolvedFrom}`,
        '每个成员的目录名与 SKILL.md name 必须让安装后的 Skill 名唯一。',
      )
    }
    names.add(skill.name)
    skills.push(skill)
    for (const item of skill.ignored) {
      ignored.push({ path: `${entry.name}/${item.path}`, reason: item.reason })
    }
  }

  if (skills.length === 0) {
    throw new SkillSourceError(
      'missing_skill_md',
      `这里没有直属技能目录：${resolvedFrom}`,
      '技能包目录的一级子目录里应当有 SKILL.md。',
    )
  }
  return { sourceRef, resolvedFrom, skills, ignored }
}

// ─────────────────────────────────────────────────────────────
// 来源③：远端目录交过来的条目
// ─────────────────────────────────────────────────────────────

/** 包内相对路径必须是规范 POSIX 形状，不能借分隔符或 `..` 逃出包根。 */
function isSafePackagePath(value: string): boolean {
  if (value === '' || value.startsWith('/') || value.includes('\\') || value.includes('\0')) {
    return false
  }
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/**
 * 接收远端程序已经取好的完整内容包。
 *
 * 页面与 daemon 之间的 payload 仍是外部输入，所以路径、文本大小和总量必须在这里
 * 统一重验；技能安装和智能体安装共用这一关，不能因为传输通道不同而放宽。
 */
export function resolvePayloadTree(input: {
  files: Record<string, string>
  executable?: readonly string[] | null
  sourceRef: string
  resolvedFrom?: string
}): ResolvedTree {
  const files: Record<string, string> = {}
  const executable: string[] = []
  const executableNames = new Set(input.executable ?? [])
  let total = 0

  for (const [relPath, text] of Object.entries(input.files)) {
    if (!isSafePackagePath(relPath)) {
      throw new SkillSourceError(
        'bad_input',
        `内容包里的文件路径不合法：${relPath}`,
        '文件路径必须是包内的相对路径，不能是绝对路径，也不能包含上级目录。',
      )
    }
    const bytes = Buffer.byteLength(text, 'utf8')
    if (bytes > MAX_SUPPORT_FILE_BYTES) {
      throw new SkillSourceError(
        'too_large',
        `文件 ${relPath} 有 ${bytes} 字节，超过单文件上限 ${MAX_SUPPORT_FILE_BYTES}。`,
      )
    }
    total += bytes
    if (total > MAX_TOTAL_BYTES) {
      throw new SkillSourceError(
        'too_large',
        `所有文件加起来 ${total} 字节，超过总量上限 ${MAX_TOTAL_BYTES}。`,
      )
    }
    // 用 defineProperty 写入，避免外部 JSON 里的 `__proto__` 触发普通对象的原型 setter。
    Object.defineProperty(files, relPath, {
      value: text,
      enumerable: true,
      configurable: true,
      writable: true,
    })
    if (executableNames.has(relPath)) executable.push(relPath)
  }

  if (Object.keys(files).length > MAX_FILES) {
    throw new SkillSourceError(
      'too_many_files',
      `文件太多：共 ${Object.keys(files).length} 个，上限 ${MAX_FILES} 个。`,
    )
  }

  const topLevelNames = [
    ...new Set(Object.keys(files).map((relPath) => relPath.split('/')[0]!)),
  ].sort()
  return {
    files,
    executable,
    ignored: [],
    excluded: [],
    resolvedFrom: input.resolvedFrom ?? `内容包：${input.sourceRef}`,
    sourceRef: input.sourceRef,
    topLevelNames,
  }
}

export function resolvePayloadEntry(input: {
  name: string
  body: string
  files?: Record<string, string> | null
  /**
   * 调用方已经知道的"这些支持文件该带可执行位"（例如安装入口从本地目录
   * stat 出来、随条目一起传下来的）。只认 `files` 里真有的路径——指向不存在
   * 的文件的名字会被静默丢掉（那是调用方的笔误，不是装进来的东西）。
   */
  executable?: readonly string[] | null
  sourceRef: string
  nameOverride?: string | null
}): ResolvedSkillSource {
  const filesIn = { ...(input.files ?? {}) }
  const fromFiles = filesIn['SKILL.md']
  const body = fromFiles ?? input.body

  if (typeof body !== 'string' || body.trim() === '') {
    throw new SkillSourceError(
      'missing_skill_md',
      `远端条目「${input.name}」没有 SKILL.md 的内容（files['SKILL.md'] 与 body 都是空的）。`,
      '远端目录必须给出 SKILL.md 的正文，否则装进来的技能永远不会生效。',
    )
  }

  const tree = resolvePayloadTree({
    files: filesIn,
    executable: input.executable ?? [],
    sourceRef: input.sourceRef,
    resolvedFrom: `远端目录：${input.name}`,
  })
  const executable = new Set(tree.executable)
  const others: CollectedFile[] = Object.entries(tree.files)
    .filter(([relPath]) => relPath !== 'SKILL.md')
    .map(([relPath, text]) => ({
      relPath,
      bytes: Buffer.byteLength(text, 'utf8'),
      text,
      ...(executable.has(relPath) ? { executable: true } : {}),
    }))

  const name = input.nameOverride ?? toSkillName(input.name)
  assertValidSkillName(name, `远端条目给的 name 是「${input.name}」。`)

  return finish(
    { skillMd: body, others, ignored: [], topLevelNames: [] },
    {
      name,
      sourceRef: input.sourceRef,
      resolvedFrom: tree.resolvedFrom,
      emptyDirNames: [],
    },
  )
}

// ─────────────────────────────────────────────────────────────
// 统一入口
// ─────────────────────────────────────────────────────────────

export type SkillSourceSpec =
  | {
      kind: 'path'
      path: string
      /** 覆盖默认的 `path:<目录>` 来源标识（「从本地安装」用 `localdir:<根目录>`）。 */
      sourceRef?: string
    }
  | { kind: 'url'; url: string }
  | {
      kind: 'payload'
      name: string
      /** SKILL.md 的正文；也可以把正文放在 `files['SKILL.md']` 里。 */
      body?: string
      files?: Record<string, string> | null
      /** `files` 中需要保持可执行位的相对路径。 */
      executable?: string[] | null
      sourceRef: string
      /** 远端目录给的版本——不参与"能不能装"，只用于界面判断"是否已装/可更新"。 */
      version?: string | null
    }

/** 解析任意一种来源。`name` 给使用者一个纠偏的机会。 */
export async function resolveSkillSource(
  spec: SkillSourceSpec,
  options: { name?: string | null } = {},
  deps: ResolveDeps = {},
): Promise<ResolvedSkillSource> {
  switch (spec.kind) {
    case 'path':
      return resolveLocalPath(spec.path, { ...options, sourceRef: spec.sourceRef ?? null })
    case 'url':
      return resolveGithubUrl(spec.url, options, deps)
    case 'payload':
      return resolvePayloadEntry({
        ...spec,
        body: spec.body ?? '',
        nameOverride: options.name ?? null,
      })
  }
}

/** 给界面用：一句话说明这次是从哪儿装的。 */
export function describeSource(spec: SkillSourceSpec): string {
  switch (spec.kind) {
    case 'path':
      // 「从本地安装」给了 `localdir:<根目录>` 时，说"本地技能目录"更准
      return spec.sourceRef?.startsWith('localdir:')
        ? `本地技能目录 ${spec.sourceRef.slice('localdir:'.length)}`
        : `本地目录 ${spec.path}`
    case 'url':
      return `链接 ${spec.url}`
    case 'payload':
      return `远端目录 ${spec.name}`
  }
}
