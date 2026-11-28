import { writable } from 'svelte/store'
import type { WebTextId } from '@agentdeck/i18n'
import {
  CREATE_HASH,
  LEGACY_CRYSTALLIZE_RE,
  LEGACY_WORKFLOW_RUN_RE,
  VIEWS,
  hashFor,
  parseHash,
  type ViewName,
} from './route.ts'

export { VIEWS }
export type { ViewName }

/**
 * 视图路由。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么用 hash 而不是内存状态或 History API
 * ══════════════════════════════════════════════════════════════════
 *
 * - **内存状态**：刷新就回到默认视图。使用者点了"智能体"、刷新一下又跳回
 *   "新建任务"，每次都要重新点——很烦，而且没法把某个视图的链接给别人。
 * - **History API**：需要服务端对任意路径都返回 index.html。而 daemon 那边
 *   的静态服务是**白名单**式的（只发列出来的文件），要支持它就得放宽成
 *   "认不出来的都发 index.html"——那会让 404 消失，把"资源不存在"变成
 *   "看到一个空白页"，排查起来更糟。
 * - **hash**：不需要服务端配合，刷新保留，能分享链接。代价是 URL 里有个
 *   `#`，在这个场景下无所谓。
 *
 * ⚠️ 加一个视图要动**两处**：这里的 `VIEWS` 与 `Sidebar.svelte` 的 `ITEMS`。
 *    少动一处不会报错——只表现为"那个视图打不开 / 侧边栏点不到它"，
 *    所以探针里有一条量"侧边栏恰好五项、最后一项是工具"。
 */


/**
 * 顶栏左侧那个页名。
 *
 * ★ 复用**侧栏的词条**，不另立一套：同一个页面在导航里叫什么、在顶栏上就该叫
 *   什么。各写一份的后果是"侧栏说『任务清单』、顶栏说『任务』"，而这种不一致
 *   没人会去查——两处都对，只是不是一件事。
 *
 * ⚠️ 这里的键必须与 `Sidebar.svelte` 的 `ITEMS` **逐条对上**（工具那一项的
 *    导航词条在 `tools.ts`，不在 `shell.ts`——见那边顶部的说明）。探针里有一条
 *    量的是"顶栏页名 == 侧栏那一项的文字"，对不上就会红。
 *
 * ⚠️ 映射是**穷尽**的（`satisfies Record<ViewName, TextKey>`）：加一个视图却忘了
 *    加页名是编译错误，不会变成"顶栏那一格空着"。
 */
export const VIEW_TITLE_KEYS = {
  chat: 'shell.navChat',
  // ⚠️ 这里**没有** `new`（2026-10 / D58）：建任务不再是独立一页，它是「任务」页
  //    右栏的一个状态 —— 顶栏那一格写着「任务」，右栏里的表单自己带一个标题。
  //    硬留一条 `new: 'shell.navNewTask'` 的后果是"页面有几个"有两份答案，
  //    而 `satisfies Record<ViewName, WebTextId>` 会因为多出一个键直接编译不过。
  tasks: 'shell.navTasks',
  agents: 'shell.navAgents',
  /*
   * ⚠️ 2026-11（S3）：这里原来是 `groups: 'shell.navGroups'`（智能体组页的页名）。
   *   组退场、页面删了，这一项也删——多一个键会被 `Record<ViewName, WebTextId>` 拒，
   *   这正是那张表在防止的"页面有几个有两份答案"。
   */
  skills: 'shell.navSkills',
  // ⚠️ 2026-11（D123）：这里原来有一项 `tools`（工具包页的页名），随动作能力退场删。
  //    它同时是一张"页面 → 页名"的表，多一个键就会被 `Record<ViewName, WebTextId>` 拒。
  // ★ D80 三轮：沉淀是第七个视图（导航列工具之下），词条在 crystallize 的 i18n 里。
  crystallize: 'crystallize.navTitle',
  // ★ 定时任务（2026-11，使用者立项）：第八个视图，排沉淀之后。
  schedules: 'schedules.navTitle',
  // ★ 编排（2026-11，使用者立项）：第十一个视图，排定时任务之后。
  workflows: 'workflows.navTitle',
  // ★ 编排任务（2026-11，使用者拍板"侧栏应该有一编排任务页"）：全部编排运行的
  //   列表视图，排「编排」之后。
  // ★ 设置（2026-11，使用者立项）：从抽屉改主窗口视图，排「关于」前面。
  settings: 'settings.navTitle',
  // ★ 关于（2026-11，使用者立项）：第十个视图，排最后。
  about: 'about.navTitle',
} as const satisfies Record<ViewName, WebTextId>

/**
 * 当前路由 = **视图 + 「任务」页右栏是不是在新建 + 沉淀流程页开没开**。
 *
 * ⚠️ 三个 store 由 `syncRoute()` **一处**写（地址是唯一出处）：分头写的后果是
 *    "地址栏写着 /tasks/new 而右栏画着某条任务的详情"——两个都对，只是不是一件事，
 *    而且刷新一下才现形。
 */
export const view = writable<ViewName>(parseHash(location.hash).view)

/**
 * 「任务」页右栏此刻是不是**建任务**（而不是某条任务的详情）。
 *
 * ★ 它是**地址**的一部分（`#/tasks/new`）而不是组件里的开关：合并之前"建任务"
 *   是一个可以被书签、被别人发给你的地址，合并之后这个能力不能凭空消失。
 */
export const creating = writable<boolean>(parseHash(location.hash).creating)

/**
 * 定时任务页右栏此刻是**建 / 编辑表单**（2026-11，使用者报"没点取消切走、
 * 切回来新建任务消失了"）。
 *
 * ★ 2026-11 定为**全局 store 而不是地址**：地址方案试过（`#/schedules/new`），
 *   但使用者切回来是**点侧栏「定时任务」**——侧栏导航会把 hash 覆盖成
 *   `#/schedules`，表单照样丢。store 在组件销毁时**不丢**（切走 = 视图卸载，
 *   store 还在；切回 = 视图重挂载读 store），正好覆盖"点侧栏切回"这个真实场景。
 *   代价是刷新会回到列表（可接受：表单内容本来就是组件态，任务页同款行为）。
 */
export const schedForm = writable<{ mode: 'create' } | { mode: 'edit'; id: string } | null>(null)

/**
 * 沉淀页（`crystallize` 视图）此刻选中了哪条沉淀。
 *
 * ★ 与 `creating` 同构、同一个理由：它是**地址**（`#/crystallize/<runId>`）
 *   而不是组件里的开关——流程页是"切走还能回来、刷新还在、能分享链接"的一页。
 *   放组件里一卸载就丢，使用者反馈过"切到其他页面就回不来了"。
 */
export const crystallize = writable<{ runId: string } | null>(parseHash(location.hash).crystallize)

/**
 * 编排页此刻开着的运行画面（`#/workflows/run/<runId>`）。
 *
 * ★ 与 crystallize 同构、同一个理由：运行画面是"切走还能回来、刷新还在"的一页
 *   （执行中切到别处看文件、再切回来，画面还在），地址里才有这个信息。
 */
export const workflowRun = writable<{ runId: string } | null>(parseHash(location.hash).workflowRun)

/**
 * 编排**内建智能体的编辑页**（2026-11，D237）。
 *
 * 使用者拍板："编辑的时候，可以类似设置那样，直接跳转过去，然后可以返回回来"。
 * 与 `workflowRun` 同构：它是**地址**（`#/workflows/agents/<编排id>/<智能体id|new>`），
 * 所以刷新还在、地址能分享；返回一步回到**同一条**编排的详情（见 `wfAgentReturn`）。
 */
export const wfAgent = writable<{ workflowId: string; agentId: string } | null>(
  parseHash(location.hash).wfAgent,
)

/**
 * 从编辑页返回时，编排页该选中哪一条（**一次性意图**，读一次就清）。
 *
 * ★ 为什么需要它：编排页的"选中哪一条"是组件状态，不从地址来（D132 之后没动过）。
 *   编辑页一返回，组件重新挂载 ⇒ 选中态会丢，使用者看到的是"回到列表第一页"，
 *   而不是"回到我刚在配的那条编排"。这个 store 就是那一句"回到这条"。
 *   ⚠️ 与 `pickChatAgentIntent` 同一个规格：**读一次就清**，不是持久设置。
 */
export const wfAgentReturn = writable<string | null>(null)

/*
 * ⚠️ 2026-11（D132）：这里原来有一个 `wfReturn` store——运行画面那个「返回」按钮
 *   要回**来处**（定义页 / 「编排任务」页），而"来处"不在地址里，所以用 store 记。
 *   「编排任务」页删掉之后只剩两个入口：编排定义页与任务页（后者是 embedded，
 *   根本没有返回按钮）⇒ 返回恒回「编排」页，store 没有存在的必要，删。
 */

/**
 * 「去聊天页跟某个内置生成者开一个新对话」的意图（2026-11，D135）。
 *
 * 用法：编排页点「AI 生成…」⇒ 写 `'workflow-maker'` 再 `location.hash = '#/chat'`；
 * 聊天页挂载/切到草稿态时读它，把执行者预选成那个内置岗位，然后**清空**（一次性意图，
 * 不是持久设置——否则下次手点「新对话」还会被它抢走执行者）。
 *
 * ⚠️ 为什么不用地址（`#/chat?agent=…`）：地址是路由的唯一出处，而这个应用刻意不做
 *    query 路由；一个"一次性意图"用 store 表达最省事，也不会作废任何已有链接。
 */
/**
 * **一次性意图：切到智能体页并选中这一条**（2026-11，D256）。
 *
 * 用法：聊天里「生成智能体」落库成功后写它、再 `location.hash = '#/agents'`；
 * 智能体页挂载/收到列表时读一次并清掉（与 `wfAgentReturn` 同一个规格：**不是持久设置**）。
 * 为什么需要它：新生成的那条在列表中间，不选中就"看不出刚才那一下干了什么"。
 */
export const agentReturn = writable<string | null>(null)

/**
 * ★ D324：**一次性意图：切到技能页并展开这一条**。
 *
 * 用法：聊天里「收进技能库」落库成功后写它、再 `location.hash = '#/skills'`；
 * 技能页挂载时读一次并清掉（与 `agentReturn` 同一个规格：**不是持久设置**）。
 * 为什么需要它：入库那条在列表里，不展开就"看不出刚才那一下干了什么"。
 */
export const skillReturn = writable<string | null>(null)

/**
 * ★ D324：`'drafter'`（技能生成者）与另外两个生成者并列——三条入口都靠**聊天**问清楚再产出，
 * 只是产物不同（岗位卡 / 编排代码 / 技能）。
 */
export const pickChatAgentIntent = writable<
  'workflow-maker' | 'drafter' | 'agent-maker' | null
>(null)

/** 读地址 → 写四个 store。地址是唯一出处，store 只是它的投影。 */
function syncRoute(): void {
  // 旧子路由重定向（D80 三轮）：`#/chat/crystallize/<runId>` 与 `#/tasks/crystallize/<runId>`
  // 解析成沉淀视图的同一状态，但地址本身要写回正规形态——地址是唯一出处，不能让
  // "两个地址同时活着"（迟早有人在别处贴旧链接，而刷新后它又跳回旧样子）。
  // `location.replace` 只换当前这一格（不污染后退栈），且会再触发一次 hashchange
  // → syncRoute 读到的是**正规**地址，重定向只发生一次，不会死循环。
  const rawHash = location.hash.replace(/^#\/?/, '')
  const legacy = LEGACY_CRYSTALLIZE_RE.exec(rawHash)
  if (legacy) {
    location.replace(`#/crystallize/${legacy[2]!}`)
  }
  // 旧地址 `#/workflow-runs/<runId>`（「编排任务」页删掉之前，那一页里点一条的地址）：
  // 意思没变（"打开这一次运行的画面"），重写成编排视图的运行画面正规形态。
  const legacyRun = LEGACY_WORKFLOW_RUN_RE.exec(rawHash)
  if (legacyRun) {
    location.replace(`#/workflows/run/${legacyRun[1]!}`)
  }
  const route = parseHash(location.hash)
  view.set(route.view)
  creating.set(route.creating)
  crystallize.set(route.crystallize)
  workflowRun.set(route.workflowRun)
  wfAgent.set(route.wfAgent)
}

// 浏览器前进/后退要跟着走——否则后退键看起来"没反应"
window.addEventListener('hashchange', syncRoute)

export function go(next: ViewName): void {
  location.hash = hashFor(next)
  // ⚠️ 不等 `hashchange`（它晚一拍）：提交成功之后是"切回任务页并选中新任务"，
  //    晚那一拍会先画一帧"还在建任务的表单"，然后才跳走。
  syncRoute()
}

/**
 * 进「建任务」那一栏（`#/tasks/new`）。
 *
 * ⚠️ 与 `go('tasks')` 是**两个不同的动作**，不能合成一个带参数的 `go`：
 *    这里的语义是"把右栏切成表单"，而 `go('tasks')` 是"回任务页"（右栏回到
 *    列表或详情）。合成一个之后，调用点就得自己记住传哪个参数，而传错的表现
 *    只是"右栏画的东西不对"。
 */
export function goCreate(): void {
  location.hash = CREATE_HASH
  syncRoute()
}

/**
 * 进定时任务的建表单（`#/schedules/new`）。
 *
 * ★ 与 `goCreate()` 同构、同一个理由：表单是"定时任务页右栏的一个位置"，
 *   地址读起来也该是这样。切走切回、刷新、分享链接都靠它。
 */
export function goSchedCreate(): void {
  schedForm.set({ mode: 'create' })
}

/** 进定时任务的编辑表单，与建表单同一套理由（store 驱动，见 schedForm 的说明）。 */
export function goSchedEdit(id: string): void {
  schedForm.set({ mode: 'edit', id })
}

/**
 * 进沉淀页并选中一条（`#/crystallize/<runId>`）。
 *
 * ★ 与 `goCreate()` 同构：选中是"沉淀页右栏的一个位置"，地址读起来也是那样
 *   （`crystallize/<runId>`——视图自己就是沉淀，来源已在列表里，不用再写一层）。
 *   取消选中 = `go('crystallize')`（回列表空态），不必另开一个函数。
 *
 * ⚠️ D80 二轮的旧签名是 `goCrystallize('chat'|'tasks', runId)`——流程页当时住在
 *   聊天/任务右栏。三轮把它挪成独立视图，入口只剩"沉淀页 + runId"；旧地址
 *   （`#/chat/crystallize/<runId>`）由 `syncRoute` 重定向，链接不作废。
 */
export function goCrystallize(runId: string): void {
  location.hash = hashFor('crystallize', { crystallize: { runId } })
  syncRoute()
}

/** 任务详情里选中的任务；null = 显示列表/看板。 */
export const selectedIssueId = writable<string | null>(null)

/**
 * 抽屉。同时只开一个——两个叠在一起是纯粹的视觉噪音。
 *
 * `'remote'` 与 `'settings'` 用的是同一个抽屉组件，只是**聚焦到远端那一段**：
 * 顶栏点「登录」时不该让人在成本、审计导出里翻找登录表单在哪。
 * 分成两个独立组件会在两处各写一遍表单，迟早不一致。
 */
// ★ 2026-11：设置从抽屉改主窗口视图——抽屉只剩「通知」（inbox）。
//   'settings'/'remote' 两个值撤掉（登录也进设置页，见 Topbar）。
export const openDrawer = writable<'inbox' | null>(null)

/** 一闪而过的提示（操作成功/失败的一句话反馈）。 */
export const toast = writable<string | null>(null)

let toastTimer: ReturnType<typeof setTimeout> | null = null
export function showToast(message: string): void {
  toast.set(message)
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toast.set(null), 4000)
}
