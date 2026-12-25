import { mkdir, readdir, rename, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Run, SubjectRef } from '@agentdeck/protocol'
import { isAbsolutePathInput, resolvePathInput } from './path-input.ts'

/**
 * 工作目录的解析（D27）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这条规则改过一次，改的是默认行为
 * ══════════════════════════════════════════════════════════════════
 *
 * D20 原来的说法是"**工作目录由使用者指定**，平台不做仓库检出"。那在
 * "把 agent 接进自己的仓库"这个用法下是对的，但它把**每建一个任务都要先想
 * 一个目录**变成了必须动作——而绝大多数任务只是"让 agent 做点事"，它需要的
 * 是一块空白的、属于它自己的工作区。
 *
 * 现在改成：**每个任务默认自动获得一个独立目录**，不必也不该由使用者操心。
 * 想接自己的仓库时仍然可以显式指定（那是高级用法，不是必经之路）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么目录按**任务**分，而不是按 run 分
 * ══════════════════════════════════════════════════════════════════
 *
 * 用户的原话是"每个**任务**默认生成一个单独的目录"。所以粒度是 `subject`，
 * 不是 run。这个选择带来两个正好需要的行为：
 *
 *   - **同一个任务的重试能看到上次留下的文件。** 按 run 分的话，一次重试
 *     就是一间全新的空房间，agent 上次做到哪儿全丢了——而"重试"的语义
 *     恰恰是"接着做"。
 *   - **同一任务的并发被自动串行化**，因为工作目录锁（FR-RUN-04）本来就是
 *     按目录加的。`waiting_local_directory` 因此从"罕见的例外"变成
 *     "同一个任务上的正常排队"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 目录名：**不拼标题，但拼创建时间**（D496）
 * ══════════════════════════════════════════════════════════════════
 *
 * 拼标题看起来更友好，但标题是**使用者输入的任意文本**：里面有 `/`、
 * `..`、emoji、超长串。要安全就得做转义，而转义规则一旦有缝就是路径穿越。
 *
 * 标题不能拼，但"这间屋是什么时候开的"能拼——而且它才是 `ls` 时真正想知道的那件事。
 * 原先目录名是 `<前缀>-<对象 id>`（ULID），ULID 字典序虽然也是时间序，**但人读不出来**：
 * 使用者当时看到的是一串 `chat-01M9DQMWC4VSGFW78VBZEKVX5J`，要查"这是哪天的"只能点进去。
 * 现在新分配的目录叫 `<前缀>-20261210003434512`（本地时间到毫秒）。
 *
 * ★ 代价与它的补法：**名字不再能从对象 id 推导出来**。所以目录在建的那一刻就定下来，
 *   并且**写进记录**（`conversation.workDir` / `issue.workDir`）——之后一律以记录为准。
 *   `resolveWorkDir()` 的自动分配分支因此只剩一个用途：**老记录**（加字段之前落的盘，
 *   workDir 还是 null，磁盘上是 `chat-<ULID>`）与内部 subject（`run-` / `skill-draft-` /
 *   `memory-tidy-`）。老目录不迁移、不重建，照旧按 id 推导出来。
 *
 * ★ 撞名不再由 id 唯一性保证，改由 `allocateWorkDir()` 用**非递归 `mkdir`** 探 EEXIST：
 *   撞了就往后挪一毫秒再试。这条不能省——两个对话拿到同一个目录不是"名字难看"，
 *   是 **agent A 和 agent B 看到对方的文件**。
 */

/** 目录名前缀：让 `ls` 一眼看出这是哪类对象的工作区。 */
const SUBJECT_PREFIX: Record<SubjectRef['type'], string> = {
  issue: 'issue',
  report: 'report',
  run: 'run',
  // ★ 聊天那一轮的 run 也走这条分配。★ D496 起新对话的目录是
  //   `<workRoot>/chat-<本地时间到毫秒>`（建对话那一刻分配并写进记录）；
  //   这里的前缀仍叫 `chat` —— 名字的第一段是"这是谁的家"，与形状无关。
  //   用 `chat-` 而不是 `conversation-`：目录名是给人 `ls` 看的，
  //   短的那个一眼认得出，而且它和界面上那三个字（「聊天」）对得上。
  conversation: 'chat',
  // ★ 起草 run（D80）：`<workRoot>/skill-draft-<run id>`。草稿 run 是
  //   一条普通 execute run，工作目录按 subject 自动分配一间专用小屋。
  'skill-draft': 'skill-draft',
  // ★ 审核起草的那条 run（§10 第 ②.5 步）：它的工作目录**就是草稿小屋**（模板见
  //   下面的注释：`draftRoot()` 直接给出 `skill-draft-<draftRunId>`）——
  //   审核者要读的 `skill/` 与 `material/` 都在那里，另开一间屋就什么都看不到。
  //   这里的前缀只是"万一有人按 subject 分配"时的兜底，正常路径走 `draftRoot`。
  'skill-draft-review': 'skill-draft-review',
  // ★ 整理记忆那条分析 run（第 243 批）：`<workRoot>/memory-tidy-<对话 id>`。
  //   一间小屋一段对话——再次整理会把 `transcript.md` 覆盖成最新的对话，
  //   旧的小屋留着没有意义（而按对话 id 固定下来，串行化也天然成立）。
  'memory-tidy': 'memory-tidy',
  // ★ 分批第 260 批：「合并同类」那条分析 run：`<workRoot>/memory-consolidate-<智能体 id>`。
  //   按智能体分屋（不是按对话）：合并的对象是它的记忆，与哪段对话无关。
  'memory-consolidate': 'memory-consolidate',
  // ★ 2026-11 设计定稿：`agent-draft` subject（岗位卡起草 run）占位——
  //   当前实现里生成者直接在**聊天**里写岗位卡（对话 run 就是素材），没有单独的
  //   agent-draft run；这里只是让 `SubjectRef` 枚举完整（`Record` 缺键会编译错），
  //   将来若走"从对话起一条岗位卡起草 run"（§4.1.3），前缀就是这个。
  'agent-draft': 'agent-draft',
}

/**
 * 把 id 收敛成安全的目录名片段。
 *
 * id 本来都是 ULID（纯 ASCII），所以这里的替换在正常数据下**永远不会触发**。
 * 它的存在是因为**这条路径会拼进文件系统**：只要有一天某个 id 来自别处
 * （导入的历史数据、第三方写入的引用），一个没被过滤的 `../` 就会让工作目录
 * 跑到别的地方去。防御性检查写在这里的成本近乎为零，出事的成本是路径穿越。
 */
/**
 * ★★ D376：一个路径是不是**平台自己分配**的工作目录（`<workRoot>/chat-<ULID>`、
 * `<workRoot>/issue-<ULID>`；D496 起还有 `<workRoot>/chat-20261210003434512` 这种时间戳名）。
 *
 * 为什么不能拿"等于我这个对话的默认路径"当作判据——使用者的原话：
 * 「我先删除A，再删除B的时候，提示『工作目录 chat-… 是你自己指定的，不会被删』，
 * 不合理，这是A自动生成的，应该要删除」。
 *
 * 那种情形里 B 的 `workDir` 是**非 null**（他把路径填成了 A 的自动目录），于是按
 * "workDir 非 null = 使用者指定"判，B 删完那间空屋就永远留在磁盘上，还得等人去
 * 孤儿清单里再删一遍——而它其实**从头到尾都是平台起的名字**。
 *
 * 判据只认两件事，都是可验证的事实：
 *   ① 它是 `workRoot` 的**直接子目录**（再深的、或根本不在 workRoot 下的，一律不算）；
 *   ② 名字是 `<前缀>-<平台起的尾巴>`（ULID 或时间戳，见下面两个正则），且前缀是
 *      **由实体决定的那两种**（`chat` / `issue`）。
 *      其它前缀（`run-` / `skill-draft-` / `memory-*`）不算：那些目录的所有者
 *      可能是仍然活着的 run / 草稿，删了就等于删别人的家（它们的归属另行处理）。
 */
/**
 * 目录名尾巴的两种形状：
 *   · `\d{17}`——D496 起分配的（本地时间 `YYYYMMDDHHMMSSmmm`）；
 *   · 26 位 Crockford base32——ULID，D496 之前分配的（老记录按 id 推导出来的那种）。
 * 两种都必须认：老目录还在磁盘上、老记录还在库里，只认新的会让它们变成"你自己指定的目录"。
 */
export const WORK_DIR_STAMP_RE = /^\d{17}$/
export const ULID_NAME_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/i
export const PLATFORM_WORK_DIR_RE = /^(chat|issue)-(\d{17}|[0-9A-HJKMNP-TV-Z]{26})$/i

export function isPlatformAllocatedWorkDir(path: string, workRoot: string): boolean {
  const root = resolve(workRoot)
  const rel = relative(root, resolve(path))
  // `..` / 绝对路径（不同盘符时 `relative` 会回绝对路径）/ 多一层 ⇒ 不是我们分配的
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false
  if (rel.includes('/') || rel.includes('\\')) return false
  return PLATFORM_WORK_DIR_RE.test(rel)
}

/**
 * 目录名里的时间戳：**本地时间** `YYYYMMDDHHMMSSmmm`（17 位，D496）。
 *
 * 为什么用本地时间而不是 UTC：这串数字是**给人看**的（`ls` 一眼"这是哪天上午开的屋"），
 * 而人会拿自己手表上的时间去对它。代价是换时区之后排序看起来可能不单调（跨时区建的两个
 * 目录，名字可能"倒着"），但排序仍由 `mtime` 兜底，而这个代价换来的可读性是实打实的。
 *
 * ⚠️ 到毫秒不是为了好看，是为了**撞名率**：同名只可能发生在同一毫秒
 *    （见 `allocateWorkDir` 的退让），而不是同一秒。
 */
export function workDirStamp(epochMs: number): string {
  const d = new Date(epochMs)
  const two = (n: number): string => String(n).padStart(2, '0')
  const three = (n: number): string => String(n).padStart(3, '0')
  return (
    String(d.getFullYear()) +
    two(d.getMonth() + 1) +
    two(d.getDate()) +
    two(d.getHours()) +
    two(d.getMinutes()) +
    two(d.getSeconds()) +
    three(d.getMilliseconds())
  )
}

/** 撞名的退让窗口：往后挪多少毫秒还建不出来就认输（正常永远用不到第二下）。 */
const ALLOC_MAX_TRIES = 1000

export interface AllocatedWorkDir {
  /** 绝对路径（= 写进记录的值） */
  path: string
  /** 目录名（`ls` 看到的那串） */
  name: string
}

/**
 * **分配**一个新的自动工作目录（D496）：命名 + 建出来（一次做完）。
 *
 * 为什么要建而不是只算名字：唯一的撞名判据就是 `mkdir` 的 `EEXIST`——它同时是原子的，
 * 两个 daemon 抢同一个名字时只有一个会赢。用 `lstat` 先查再建会有一个窗口，
 * 而窗口里的失败模式是**两个对话共用一个目录**（互相能看见对方的文件），这种故障
 * 一旦发生，后面没有任何地方会报错。
 *
 * 所以名字里的毫秒**不是"生成时刻"而是"这一毫秒还空着"**：撞了就把毫秒往后挪一格
 * 再试。功能上等价于"这一毫秒被占了"，读起来也还是创建时间。
 */
export async function allocateWorkDir(input: {
  workRoot: string
  /** 只给两类实体分配（其余 subject 仍是按 id 推导，不进记录、不需要落库） */
  subjectType: 'conversation' | 'issue'
  now: number
}): Promise<AllocatedWorkDir> {
  const prefix = SUBJECT_PREFIX[input.subjectType]
  // 根目录先保证存在（`mkdir` 非递归要它的父存在；根不存在时 ENOENT 与 EEXIST 会混）
  await mkdir(input.workRoot, { recursive: true })
  let ms = input.now
  for (let i = 0; i < ALLOC_MAX_TRIES; i += 1) {
    const name = `${prefix}-${workDirStamp(ms)}`
    const path = join(input.workRoot, name)
    try {
      await mkdir(path)
      return { path, name }
    } catch (err) {
      // 只有"这个名字已经有人用了"才退让；别的错（权限、路径不存在）必须原样抛出去
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      ms += 1
    }
  }
  throw new Error(
    `分配工作目录失败：${prefix}-${workDirStamp(input.now)} 起 ${ALLOC_MAX_TRIES} 毫秒内都被占用` +
      `（根目录 ${input.workRoot}）——这个目录里是不是被人手工塞了成千上万个同名目录？`,
  )
}

export function sanitizeIdPart(id: string): string {
  const cleaned = id.replace(/[^A-Za-z0-9_-]/g, '_')
  // 全是非法字符时不能返回空串——空串会让 `join(root, '')` 变成根本身，
  // 于是所有这类任务**共用同一个目录**，而且是根目录
  if (cleaned === '' || /^[._-]+$/.test(cleaned)) return 'unknown'
  return cleaned.slice(0, 128)
}

export interface ResolveWorkDirInput {
  /** 请求里显式给的目录（优先级最高）。 */
  requested?: string | null
  /**
   * **审核 run 继承的目录**：被审那条 run 实际用的工作目录。
   *
   * ★ 为什么它排在"agent 默认目录"**前面**
   *
   *   审核的前提是**能看到被审的东西**。执行者把产出写在自己的工作目录里，
   *   审核者若落在另一个目录，它拿到手的就只有报告正文那一段文字——
   *   产出文件、中间结果、它自己那次执行的痕迹，一概看不见。
   *   那就不叫"审核"，叫"读一份转述"。
   *
   *   所以当两者冲突时，**继承赢**，而冲突本身要在日志里说出来（静默地
   *   忽略掉操作者配的目录是不可接受的）。
   */
  inheritFrom?: string | null
  /** 该 agent 配置的默认目录（操作者的显式选择）。 */
  agentDefault?: string | null
  /** 自动分配时的根目录。 */
  workRoot: string
  /** 目录按这个对象分组（D27：一个任务一个目录）。 */
  subject: SubjectRef
  /** subject 缺失时的兜底标识（一般用 runId）。 */
  fallbackId: string
}

export interface ResolvedWorkDir {
  path: string
  /** 这个路径是怎么来的——要显示给人看，也要写进审计。 */
  origin: 'requested' | 'inherited' | 'agent-default' | 'auto'
  /** 一句可直接展示的说明。 */
  explanation: string
}

/**
 * 决定这次 run 用哪个目录。**纯函数，不碰文件系统**——便于测试与复用。
 *
 * 优先级：
 *   1. 请求里显式给的（使用者就是要用这个目录）
 *   2. **审核继承被审 run 的目录**（`inheritFrom`）——审核必须看得见产出
 *   3. 该 agent 配置的默认目录（操作者明确表达过"这个 agent 总在这里干活"）
 *   4. **自动分配**：`<workRoot>/<subjectType>-<subjectId>`（默认路径）
 *
 * ★ 第 2 条是补上来的一个**真实缺陷**：审核 run 的 subject 是
 *   `{type:'run', id}`，于是自动分配会按 run 的 id 建一个目录
 *   （`run-<被审的runId>`），而执行者用的是 `issue-<任务id>`——两个目录。
 *   结果审核者在**一间空屋子**里审一份转述，产出文件一个也看不到。
 *
 * 注意第 2 条仍然保留而不是被砍掉：它是一种**显式配置**，不是"没填时的兜底"。
 * 一个被钉在某个仓库上的 agent（比如"只在这个项目里干活的 agent"）正是
 * 这样表达的，而它与"每个任务一个新目录"并不冲突——前者是操作者的选择，
 * 后者是没人选择时的合理默认。
 */
export function resolveWorkDir(input: ResolveWorkDirInput): ResolvedWorkDir {
  const requested = input.requested?.trim()
  if (requested) {
    return {
      path: requested,
      origin: 'requested',
      explanation: '使用显式指定的工作目录',
    }
  }

  const inherited = input.inheritFrom?.trim()
  if (inherited) {
    return {
      path: inherited,
      origin: 'inherited',
      explanation: '继承被审 run 的工作目录（审核必须看得见执行留下的文件）',
    }
  }

  const agentDefault = input.agentDefault?.trim()
  if (agentDefault) {
    return {
      path: agentDefault,
      origin: 'agent-default',
      explanation: '使用该 agent 配置的默认工作目录',
    }
  }

  /*
   * ★ D496：这一支现在只服务**两类**调用——
   *   ① 老记录（`conversation.workDir === null`，加字段之前落的盘，磁盘上就是
   *      `chat-<ULID>`）：不迁移、不重建，照旧算回原处，重试照样看到上次的文件；
   *   ② 内部 subject（`run-` / `skill-draft-` / `memory-tidy-` / …）：它们**不写进记录**，
   *      按 id 推导就是它们的全部语义。
   *   新记录不走这里：对话与任务在**建的那一刻**就由 `allocateWorkDir()` 分配好
   *   时间戳名字并写进 `workDir`，之后一律以记录为准（那也意味着 `--work-root`
   *   以后改了，老记录的目录不会"飘走"）。
   */
  const id = input.subject?.id ? sanitizeIdPart(input.subject.id) : sanitizeIdPart(input.fallbackId)
  const prefix = input.subject?.type ? SUBJECT_PREFIX[input.subject.type] : 'run'
  return {
    path: join(input.workRoot, `${prefix}-${id}`),
    origin: 'auto',
    explanation:
      '自动分配的工作目录（D27）：每个任务一个独立目录，' +
      '同一个任务的重试会看到上次留下的文件（D496 之前建的记录按 id 推导名字）',
  }
}

/**
 * 确保目录存在。
 *
 * 在**受理时**创建而不是等到执行时：使用者提交任务后立刻就能在界面上看到
 * 它要去哪儿，而不是等到跑起来才知道（FR-BRIDGE-06：先落盘再返回受理）。
 */
export async function ensureWorkDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
}

/**
 * 默认的工作区根目录：**家目录下一个可见的 `agentdeck-workspace/`**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这条规则改过两次，两次都是"位置不对"，但不对的方式不同
 * ══════════════════════════════════════════════════════════════════
 *
 * 最初是数据目录的**同级**（`<dataDir>/../work`）。默认下得到
 * `~/.agentdeck/work`，看着挺好——但那个"挺好"完全依赖数据目录恰好叫
 * `data` 这个巧合。换成别的就出事：
 *
 *   --data-dir /tmp/x        ⇒ /tmp/work          ← 跑到 /tmp 根上
 *   --data-dir .cache/dev/d  ⇒ .cache/dev/work    ← 跑到缓存目录里
 *
 * 于是第二版改成**数据目录之内**（`<dataDir>/work`）。这修掉了"跑到应用
 * 命名空间之外"，但代价是工作目录变成了 `<dataDir>/work`，默认下就是
 * `~/.agentdeck/data/work/`——**藏在一个点开头的目录里，还埋在 data 下面两层**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么"可见"是硬要求，不是审美问题
 * ══════════════════════════════════════════════════════════════════
 *
 * 数据目录装的是**程序内部状态**（SQLite、锁、blob 日志），没人需要进去看，
 * 藏起来是对的。但工作目录装的是 **agent 真正的产出**——它写的文件、
 * 它跑出来的结果。使用者要能直接用 Finder 打开、能在终端里 `cd` 进去、
 * 能把它拖到编辑器里。
 *
 * 一个 `~/.agentdeck/data/work/issue-01M2…/` 满足不了这三件事：
 * 点开头 ⇒ Finder 默认不显示；`data/work` 两层 ⇒ 得先知道有这么个约定。
 * **产出放在一个使用者找不到的地方，等于没有产出。**
 *
 * 所以：数据目录继续隐藏，工作目录**固定在家目录下的可见目录**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不从 `--data-dir` 推导了
 * ══════════════════════════════════════════════════════════════════
 *
 * 第二版之所以能从 dataDir 推导，是因为它要求"所有产物都在数据目录里"。
 * 现在工作目录**按定义就在外面**，推导这个动作本身就没有依据了——硬要推
 * 只会再推出一个"取决于 dataDir 恰好长什么样"的巧合。
 *
 * 于是规则变成：**默认是一个固定路径**，与任何选项都无关；要放别处
 * （单独挂一块盘、放进某个项目里）用 `--work-root` 显式指定。
 *
 * ⚠️ 测试必须显式传 `workRoot`（见 testWorkRoot）——否则跑一次测试就会在
 *    使用者的家目录里造出一堆工作目录。
 */
export function defaultWorkRoot(): string {
  return join(homedir(), 'agentdeck-workspace')
}

/**
 * 数据目录之内的 `work/`——**自洽的兜底**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它和 `defaultWorkRoot()` 是两个层次的东西，不要混
 * ══════════════════════════════════════════════════════════════════
 *
 * `defaultWorkRoot()` 回答"**人**运行 agentdeck 时工作目录在哪"——那是
 * 一条**面向使用者的产品决定**，所以它在 CLI 那一层。
 *
 * 这个函数回答的是"**调用 `startDaemon` 的人没给目录时**用什么"——它必须
 * 是自洽的：只用调用者自己给的 `dataDir`，**绝不碰家目录**。
 *
 * 为什么这个区分很重要：测试用的是一次性的临时数据目录。如果核心的兜底是
 * 家目录下的固定路径，那么任何一处忘了传 `workRoot` 的测试都会在使用者的
 * 家目录里造出目录——**测试污染真实环境**，而且只有哪天有人真的去 `ls`
 * 才会发现。让兜底待在 `dataDir` 之内，这类事故在结构上就不可能发生。
 */
export function fallbackWorkRoot(dataDir: string): string {
  return join(dataDir, 'work')
}

/**
 * 技能内容的默认落点：`~/.agentdeck/skills`（2026-10）。
 *
 * 与 `defaultWorkRoot()` 同一层次、同一个理由：技能正文（`SKILL.md`）与支持文件
 * 是**使用者会去翻、会去改**的东西——藏在数据目录里的 `log/skill.jsonl` 里
 * 等于翻不到。所以默认放在家目录下一个可见、可预期的路径，要换用 `--skills-root`。
 */
export function defaultSkillsRoot(): string {
  return join(homedir(), '.agentdeck', 'skills')
}

/**
 * 使用者提炼技能（D80）的**可见默认根**：`~/.agentdeck/skills-mine`。
 *
 * 与安装根 `~/.agentdeck/skills` **物理分离**（设计定稿——"不应该把安装的 skill
 * 和我自己提炼的 skill 混在一起"），并且这个根是 git 仓库（平台自动 commit，
 * 可回退）。CLI 在 `startDaemon` 时显式传它，核心层的兜底是数据目录内的
 * `skills-mine/`。
 */
export function defaultSkillsMineRoot(): string {
  return join(homedir(), '.agentdeck', 'skills-mine')
}

/**
 * 语音（离线口述）的**可见默认根**：`~/.agentdeck/asr`（分批第 277 批）。
 *
 * 与 `defaultSkillsRoot()` 同一层次、同一个理由：那里放的是
 *   · `settings.json`—— 灵敏度 / 降噪 / 输出方式的选择；
 *   · `models/`      —— 两个模型包（合计约 258 MiB，人会想看"下到哪儿了"）。
 * 藏进数据目录里等于让人翻不到。要换用 `--asr-root`；核心层的兜底是数据目录内的
 * `asr/`（见 `startDaemon`）。
 */
export function defaultAsrRoot(): string {
  return join(homedir(), '.agentdeck', 'asr')
}

/**
 * 数据目录之内的 `skills/`——**自洽的兜底**（与 `fallbackWorkRoot` 逐字对应）。
 *
 * 调用 `startDaemon` 的人没给 `skillsRoot` 时用它。它只用调用者给的 `dataDir`，
 * **绝不碰家目录**——否则任何一处忘了传 `skillsRoot` 的测试都会在使用者家目录里
 * 造技能目录。
 */
export function fallbackSkillsRoot(dataDir: string): string {
  return join(dataDir, 'skills')
}

/**
 * 一次性把**旧位置**的工作目录搬到新位置。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要迁移：目录是"算出来"的，不是"记下来"的
 * ══════════════════════════════════════════════════════════════════
 *
 * 自动目录的路径由 `<workRoot>/<subjectType>-<subjectId>` **推导**而来，
 * 而不是存在 run 记录里查出来的（这是 D27 刻意的设计：同一个任务的重试
 * 因此能落回同一个目录，看到上次留下的文件）。
 *
 * 好处是重试天然"接着做"；代价是**根目录一改，所有旧任务的目录就都换了地方**——
 * 重试会得到一个全新的空目录，看起来像"上次的产出丢了"。
 *
 * 所以改名这件事必须连带把旧目录搬过去，否则就是一次静默的数据丢失。
 *
 * ══════════════════════════════════════════════════════════════════
 * 只在**完全安全**的情况下搬
 * ══════════════════════════════════════════════════════════════════
 *
 * 三个条件缺一不可，任何一个不满足就原样不动：
 *
 *   - 新根不存在，或者是个空目录（**绝不覆盖使用者已经放进去的东西**——
 *     那可能正是他手动指定的工作区）；
 *   - 旧根存在且非空（没东西可搬就不搬，也免得白建一个新目录）；
 *   - `rename` 成功（同盘是原子的；跨盘会 EXDEV，此时只警告、不删源）。
 *
 * 用 `rename` 而不是递归复制 + 删除：复制过程中断电会留下一个半成品，
 * 而 `rename` 要么完成要么没发生。
 */
export async function migrateLegacyWorkRoot(input: {
  legacyRoot: string
  workRoot: string
  onInfo?: (message: string) => void
  onWarn?: (message: string) => void
}): Promise<'moved' | 'skipped' | 'failed'> {
  const info = input.onInfo ?? ((): void => {})
  const warn = input.onWarn ?? ((): void => {})
  const legacyRoot = resolvePathInput(input.legacyRoot)
  const workRoot = resolvePathInput(input.workRoot)

  // 同一个目录（或者新根就在旧根里面）就别动——搬了等于把它挪进自己
  const newWithinOld = relative(legacyRoot, workRoot)
  if (
    legacyRoot === workRoot ||
    (newWithinOld !== '' &&
      newWithinOld !== '..' &&
      !newWithinOld.startsWith(`..${sep}`) &&
      !isAbsolutePathInput(newWithinOld))
  ) {
    return 'skipped'
  }

  let legacyEntries: string[]
  try {
    legacyEntries = await readdir(legacyRoot)
  } catch {
    return 'skipped' // 旧根不存在：全新安装，没什么可搬
  }
  if (legacyEntries.length === 0) return 'skipped'

  const targetEntries = await readdir(workRoot).catch(() => null)
  if (targetEntries !== null && targetEntries.length > 0) {
    // 新根已经有东西了：那是使用者的地盘，什么都不碰
    warn(
      `工作目录已经迁到 ${workRoot}，但旧目录 ${legacyRoot} 里还有 ${legacyEntries.length} 项，` +
        `因为新目录非空所以没有搬。旧目录里的内容没有丢，需要的话自行合并。`,
    )
    return 'skipped'
  }

  try {
    await mkdir(dirname(workRoot), { recursive: true })
    // 新根刚才可能是"存在但是空的"，rename 到一个已存在的空目录在 POSIX 下
    // 会失败（ENOTEMPTY/EEXIST 视实现），所以先把它去掉
    if (targetEntries !== null) await rmdir(workRoot)
    await rename(legacyRoot, workRoot)
  } catch (err) {
    // ⚠️ 这里只警告、**不删源**：搬不动就维持原样，旧目录仍然可用
    warn(
      `工作目录迁移失败（${legacyRoot} → ${workRoot}）：${(err as Error).message}。` +
        `旧内容原样保留，新任务会使用新位置。`,
    )
    return 'failed'
  }

  info(`工作目录已迁移：${legacyRoot} → ${workRoot}（${legacyEntries.length} 项）`)
  return 'moved'
}
