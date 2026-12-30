import { writable } from 'svelte/store'
import type { WebTextId } from '@agentdeck/i18n'
import {
  setPlatformManagerDraftIntent,
  type PlatformDesignTarget,
} from './platform-manager.ts'
import {
  CREATE_HASH,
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
  // ★ 安装（2026-12，使用者立项）：装技能和智能体的独立一页，排技能之后。
  install: 'shell.navInstall',
  // ⚠️ 2026-11（D123）：这里原来有一项 `tools`（工具包页的页名），随动作能力退场删。
  //    它同时是一张"页面 → 页名"的表，多一个键就会被 `Record<ViewName, WebTextId>` 拒。
  // ⚠️ D333：这里原来有一项 `crystallize`（沉淀页的页名），随沉淀整条退场删。
  // ★ 触发器：统一入口，现有定时任务是其中一个来源。
  triggers: 'schedules.navTitle',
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
 * 编排页此刻开着的运行画面（`#/workflows/run/<runId>`）。
 *
 * ★ 与 `wfAgent` 同构、同一个理由：运行画面是"切走还能回来、刷新还在"的一页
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

/*
 * 一次性意图（"切到某一页并选中 / 展开那一条"）搬去了 `focus-intent.ts`（2026-11，D330）：
 * 这个文件一被 import 就会读 `location.hash`，而那条意图是纯状态——单独一份才测得了。
 * 平台管理者的入口意图也放在 `platform-manager.ts`：那里不读地址，测试可以直接钉住。
 */

/** 读地址 → 写 store。地址是唯一出处，store 只是它的投影。 */
function syncRoute(): void {
  /*
   * ⚠️ D333：这里原来还有一段"旧子路由重定向"——`#/chat/crystallize/<runId>` 与
   *   `#/tasks/crystallize/<runId>` 被改写成 `#/crystallize/<runId>`。沉淀页退场后
   *   那三个形态都成了"不认识的地址"，由 `parseHash` 一律回落「任务」，所以重写规则
   *   没有落点，删掉（`location.replace` 那套"只发生一次、不死循环"的处理仍是下面
   *   `#/workflow-runs/<id>` 那条的写法，可以照抄）。
   */
  const rawHash = location.hash.replace(/^#\/?/, '')
  // 旧地址 `#/workflow-runs/<runId>`（「编排任务」页删掉之前，那一页里点一条的地址）：
  // 意思没变（"打开这一次运行的画面"），重写成编排视图的运行画面正规形态。
  const legacyRun = LEGACY_WORKFLOW_RUN_RE.exec(rawHash)
  if (legacyRun) {
    location.replace(`#/workflows/run/${legacyRun[1]!}`)
  }
  const route = parseHash(location.hash)
  view.set(route.view)
  creating.set(route.creating)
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

export function openPlatformManager(
  target: PlatformDesignTarget | null = null,
  options: { workDir?: string; ephemeral?: boolean } = {},
): void {
  setPlatformManagerDraftIntent(target, options)
  go('chat')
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

/*
 * ⚠️ D333：这里原来是 `goCrystallize(runId)`——"进沉淀页并选中一条"（`#/crystallize/<runId>`）。
 *   沉淀页退场 ⇒ 用一个"跳到一个不存在的页"的函数毫无意义，删掉。聊天页/任务页那两颗
 *   「沉淀技能」入口也一起删了，它们的替代是各页的「AI 生成…」（`openPlatformManager`）。
 */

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

/**
 * 一闪而过的提示（操作成功/失败的一句话反馈）。
 *
 * ★ D427（使用者："去掉整句，可以弹一个 toast，5秒消失即可"）：写记忆的那条回执
 *   原来常驻在对话里（`已记进它的记忆 · 撤销`），现在改成**浮层**——它本来就是
 *   "刚发生了什么"的一句话，看完就该走，不该一直占着对话的那一行。
 *
 *   `action` 是**可选的第二件事**（现在只有"撤销"用它）：toast 会自己消失，所以
 *   能撤的时间窗就是它活着的那几秒。这不是"删功能"——撤销入口还在，只是从"一直挂在
 *   对话里"变成"刚写完那几秒里摆在你手边"。**没有它，`DELETE …/memory/:id` 那条路由
 *   就只剩一个没有界面的调用口**（本仓库最不能留的就是那种东西，硬约束 5）。
 */
export interface ToastAction {
  /** 按钮上那个词（"撤销"）。 */
  label: string
  run: () => void
}

export interface ToastState {
  text: string
  action: ToastAction | null
}

/** 提示在屏幕上待多久（毫秒）。写记忆那条要 5 秒（撤销得有时间点）。 */
const TOAST_MS = 4_000

export const toast = writable<ToastState | null>(null)

let toastTimer: ReturnType<typeof setTimeout> | null = null

export function showToast(
  message: string,
  options: { action?: ToastAction; ms?: number } = {},
): void {
  toast.set({ text: message, action: options.action ?? null })
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toast.set(null), options.ms ?? TOAST_MS)
}

/** 立刻收起（点过 action 之后就不该还留在屏幕上）。 */
export function dismissToast(): void {
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = null
  toast.set(null)
}
