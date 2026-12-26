<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import ListPane from '../components/ListPane.svelte'
  import ListGroupHead from '../components/ListGroupHead.svelte'
  import { defaultGroupOpen, RECENT_WINDOW_MS, splitByAge } from '../lib/task-groups.ts'
  import ListRow from '../components/ListRow.svelte'
  import MainArea from '../components/MainArea.svelte'
  import { readApi, type Issue } from '../lib/api.ts'
  import type { WebTextId } from '@agentdeck/i18n'
  import { paneResize } from '../lib/pane-resize.ts'
  import {
    agents,
    identity,
    issueWorkbenchSupported,
    issues,
    issuesState,
    loadAgents,
    loadIssues,
    loadRuns,
    loadWorkbench,
    runs,
    workbench,
    workbenchState,
    deleteTask,
    loadSkills,
  } from '../lib/stores.ts'
  import { clearPageActions, setPageActions } from '../lib/page-actions.ts'
  import { leaveCreate } from '../lib/leave-create.ts'
  import { creating, goCreate, selectedIssueId, showToast } from '../lib/view.ts'
  import EntityId from '../components/EntityId.svelte'
  import WorkflowRunView from '../components/WorkflowRunView.svelte'
  import { askConfirm } from '../lib/confirm.ts'
  import { taskDeleteConfirmMessage } from '../lib/task-delete-confirm.ts'
  import type { DeletePreview } from '../lib/delete-preview.ts'
  import { absoluteTime, relativeTime } from '../lib/time.ts'
  import {
    PIPELINE_COLUMNS as COLUMNS,
    runsForIssue,
    stageOf,
    stageShortId,
  } from '../lib/pipeline.ts'
  import { groupTasks } from '../lib/task-groups.ts'
  import {
    workflowRunList as workflowRuns,
    loadWorkflows,
    loadWorkflowRuns,
  } from '../lib/workflows.ts'
  import {
    cancelRun,
    confirmResult,
    followUpTask,
    markResultViewed,
    setIssueAbandoned,
  } from '../lib/tasks.ts'
  import {
    buildTaskWorkbenchView,
    deriveTaskWorkbenchTasks,
    nextAttentionTask,
    DEFAULT_TASK_WORKBENCH_TIME_RANGE,
    type TaskWorkbenchFilter,
    type TaskWorkbenchGroupKey,
    type TaskWorkbenchStatus,
    type TaskWorkbenchTask,
    type TaskWorkbenchTimeRange,
  } from '../lib/task-workbench.ts'
  import { t, tx } from '../lib/i18n.ts'
  import NewTaskForm from '../components/NewTaskForm.svelte'
  import WorkDirTree from '../components/WorkDirTree.svelte'
  import TaskRunTurn from '../components/TaskRunTurn.svelte'
  import { ChatComposer } from '@agentdeck/ui/components'
  import {
    hasRunningExecute,
    latestRunWithWorkDir,
    taskWorkbenchSourceKey,
  } from '../lib/task-run.ts'
  import { createTaskSync, type TaskSync } from '../lib/task-sync.ts'

  /**
   * 任务清单 + 任务详情。
   *
   * ══════════════════════════════════════════════════════════════════
   * 一条任务 = 一段连续的智能体时间线
   * ══════════════════════════════════════════════════════════════════
   *
   * 主区不再把 run 收进「执行记录」再逐条切换。每一轮 run 都是一轮对话：
   * 用户输入靠右，执行智能体靠左；身份、来源、工具数、耗时和过程入口集中在
   * 回复的元信息行。
   *
   * 运行中直接展开实时日志；跑完后只显示最后那段人读产出，完整过程留在
   * 「查看过程」弹窗里。右侧继续保留工作目录文件，底部与聊天页共用输入条。
   *
   * ══════════════════════════════════════════════════════════════════
   * 两种视图各有各的用途，都要有（FR-ISSUE-04）
   * ══════════════════════════════════════════════════════════════════
   *
   * 列表适合"找一条具体的任务"，看板适合"看整体堆在哪里"。只留一个会逼着
   * 使用者用错误的工具回答其中一半的问题。
   *
   * 多轮执行仍属于同一条任务，所以它们排在同一条时间线上，而不是拆成两张
   * 互相对不上的表。
   */
  /**
   * ★ 第一个参数是**整条 issue**，不是 id（D47）：阶段里多了一档「已放弃」，
   *   而它由 **issue 自己的状态**决定——run 里根本没有这个信息。
   *
   * 参数是必填的（不是可选的第三个参数），所以"忘了传"是**编译错误**。这不是
   * 洁癖：第一版做成可选时，这里两处都没传，症状是点「放弃」之后接口 200、issue
   * 状态确实变了、而看板一动不动——不报错、不告警。
   */
  /**
   * 任务清单（列表 + 看板共用）的顺序：**新的在前**（2026-09 的决定——
   * 原来是 API 给的升序、最旧的在前，使用者要求"逆向排"）。
   *
   * ⚠️ 只排这一页；任务详情里的时间线仍是升序（那是历史，见 `runsForIssue`）。
   * ⚠️ id 是 ULID（自带时间序），按 id 倒序 = 按创建时间新的在前。
   */

  // run 状态 → 徽标颜色 / 词条：共享在 lib/run-status.ts（
  // 两处各抄一份就会"同一个 run 在两个页面颜色不一样"）。

  /** 相对时间的「现在」——每次响应式更新重算一遍。 */
  $: now = Date.now()
  $: staged = visible
    .slice()
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .map((issue) => ({ issue, info: stageOf(issue, $runs) }))

  /** 当前打开那个任务的阶段——详情头要显示它（不该在模板里算两遍）。 */
  $: selectedStage = selected ? stageOf(selected, $runs) : null

  /*
   * ⚠️ 2026-11（D123）：这里原来有四个助手——`actionResultOf` / `actionDetailOf`
   *   / `actionMetaOf` / `actionParamsOf`，负责把一条动作记录画成"做了什么 /
   *   退出码 / 耗时 / 参数"。动作能力退场 ⇒ 判决不再触发动作，这些没有数据可画。
   */

  /**
   * 「需要注意」单独一拨置顶。
   *
   * 不重排全部：使用者的心理模型是"列表按时间（新的在前）"，整体重排会让人
   * 找不到刚才那条。置顶一拨 + 其余保持原序，两边都成立。
   */
  /**
   * ★ 2026-11（使用者立项，demo v3 拍板）：任务列表**分组**——同一来源
   *   （定时任务触发的）任务一组。与看板/平铺切换并列：
   *   · viewMode：'group'（默认，组间按组内最新任务时间倒排、手动组参与）/ 'flat'（现状）
   *   · stageCol：状态筛选，'all' 或某看板列（`col.ids[0]` 作 key）——与分组正交
   *   · 组头可折叠（默认展开）
   */
  const GROUP_VIEW_KEY = 'agentdeck.issue-view-group'
  let viewMode: 'group' | 'flat' =
    localStorage.getItem(GROUP_VIEW_KEY) === 'flat' ? 'flat' : 'group'
  let stageCol: string = 'all'
  // 折叠状态：本文件是 **legacy 模式**（满篇 `$:`），不能引 runes 的 `$state`
  //   （一用整文件切 runes 模式，所有 legacy `$:` 当场报错）。
  //   普通 Set 的 add/delete 也不触发重渲染（探针实测 aria-expanded 不翻转），
  //   所以 toggle 时**换一个新 Set 实例赋值**——legacy 的赋值依赖照常工作。
  /**
   * 用户**点过组头**的那几组（D459：只记"被点过"，不记"当前开着没开着"）。
   *
   * 为什么不是"记折叠集合"：默认态现在是**按数据算出来的**——一级（3 天内）有内容才默认展开，
   * 一个只有老任务的组默认收拢（否则展开后是一整片空，接着才是组底那张卡片）。
   * 于是初始态 = `defaultGroupOpen(组内条目)`，用户点一下才写进这张表覆盖它：
   * `true` = 用户点开了（哪怕默认是收的），`false` = 用户点收了。
   */
  let groupOpenOverride = new Map<string, boolean>()
  /**
   * 组内**第二级**（超过 3 天的任务）展开了哪几组（D458）。
   *
   * 使用者："展开分 2 级，点击头展开一级，最下面有一个卡片，点击展开第二级"——
   * 组头管一级（3 天内），组底那张卡片管二级（更早），两级互不影响：
   * 收起组头不该把二级的展开状态也清掉，否则再展开要重新点一次卡片。
   * 与 `groupOpenOverride` 同一个纪律：换新 Set/Map 实例赋值，改属性不触发重渲染。
   */
  let openedOlder = new Set<string>()
  function toggleOlder(key: string): void {
    const next = new Set(openedOlder)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    openedOlder = next
  }
  /**
   * 判断"3 天内"用的当前时间。
   *
   * 取一次就够：这一页是 legacy 反应式，`Date.now()` 进 `$:` 只会在依赖变化时重算。
   * 页面开着不动的场景下，"恰好跨过 3 天边界"那一条留在原处是可以接受的
   *（下一次任何交互/刷新都会重算）；换个定时器反而引入无谓的重渲染。
   */
  $: nowMs = Date.now()
  function toggleGroup(key: string, current: boolean): void {
    const next = new Map(groupOpenOverride)
    next.set(key, !current)
    groupOpenOverride = next
  }
  function setViewMode(next: 'group' | 'flat'): void {
    viewMode = next
    localStorage.setItem(GROUP_VIEW_KEY, next)
  }

  /** 筛选 chips 的计数：**恒为总数**（用 `searched`，不含状态筛选）——
      选中某档后其它档的数字不变、「全部」也不变（见 `searched` 的注释）。 */
  $: colCounts = COLUMNS.map((c) => ({
    // ⚠️ 每列至少一个 stage（`ids` 非空是数组定义保证的）；`!` 消掉
    //    noUncheckedIndexedAccess 的 undefined。
    key: c.ids[0]!,
    titleId: c.titleId,
    n: searched.filter((i) => c.ids.includes(stageOf(i, $runs).stage)).length,
  }))
  /** 当前筛选档对应的列标题（筛选空态文案要用）。 */
  $: activeColTitle = COLUMNS.find((c) => c.ids[0] === stageCol)?.titleId ?? null

  /**
   * 分组视图的派生数据：按来源分组、组内保持 staged 顺序（时间倒序）、
   * 组间按组内最新任务时间倒排（手动创建也参与——不固定压底）。
   * 逻辑在 `lib/task-groups.ts`（纯函数，单测钉死）；这里只喂数据。
   * ⚠️ `staged` 已是筛选后的（见 `visible`），所以 `g.items` 天然是筛后数量——
   *    组头计数与可见内容一致（不误导）。
   */
  $: groups = groupTasks(staged, tx('tasks.manualGroup'))

  const VIEW_KEY = 'agentdeck.issue-view'
  let mode: 'list' | 'board' = localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'list'

  /**
   * ★ D243：新建任务的**主操作搬到栏头**之后，那颗按钮读这里的 state。
   *   状态在 `NewTaskForm` 里派生（能不能提交 / 按钮写什么），通过 `onState` 回调上来。
   */
  let createState: { canSubmit: boolean; busy: boolean; label: string; title: string | undefined } = {
    canSubmit: false,
    busy: false,
    label: '',
    title: undefined,
  }

  /** 栏头那颗「取消」：与别处同一个守卫（有草稿先问一句）。 */
  async function closeCreate(): Promise<void> {
    if (await leaveCreate()) selectedIssueId.set(null)
  }

  /**
   * ══════════════════════════════════════════════════════════════════
   * 右栏的两种占用：某条任务的详情 / 建任务那张表单（D58 第二步）
   * ══════════════════════════════════════════════════════════════════
   *
   * 右栏一次只放一件事，而这两件事**都会丢东西**：表单里有使用者写了一半的正文，
   * 详情里有他正在读的执行记录。所以凡是"把右栏换成另一件事"的动作都要走守卫
   * （`leaveCreate()`，见 `lib/leave-create.ts`），而不是各自去 `set`。
   *
   * ⚠️ 判据（"填过没有"= `createDirty`）只有一处、离这里很远，而且**不止这一页
   *    在用**：侧边栏的「任务」那一项也走同一个守卫（那一栏上面那个返回按钮按
   *    要求去掉了，顶栏那两颗按钮与侧栏那一项就是"怎么回去"的全部答案）。
   */
  /** 进「建任务」那一栏（顶栏那个主操作）。进来时**不选中任何任务**：
      右栏已经给表单了，列表上再高亮一条会让人以为"这条正在被改"。 */
  function startCreate(): void {
    selectedIssueId.set(null)
    goCreate()
  }

  /**
   * ★★ 建任务**只在列表那一档成立**，所以进这一栏就把模式拨回列表。
   *
   * ⚠️ 这一条是**探针逼出来的**：右栏（表单住的地方）只在 `mode === 'list'` 下
   *    渲染，而模式存在 `localStorage` 里。于是"上一次用的是看板"的人点
   *    「新建任务」——地址变了、`$creating` 也真了，**屏幕上却什么都不出现**
   *    （看板是全宽呈现，右栏整个不存在）。这与我先前担心过的那个窄屏坑是同一类：
   *    状态都设对了，只是那一块**没有地方画**。
   *
   * ⚠️ 顺带**写回存储**：不写的话，离开这一页再回来又跳回看板，而使用者明明
   *    刚从看板过来建任务。
   *
   * ⚠️ 写成 `$:` 而不是只在 `startCreate()` 里改：直接打开/收藏 `#/tasks/new`
   *    （书签、别人发来的链接）根本不经过那个按钮，而它踩的是同一个坑。
   */
  $: if ($creating && mode !== 'list') {
    mode = 'list'
    workbenchDetailId = null
    localStorage.setItem(VIEW_KEY, 'list')
  }

  /** 点列表里的一条：如果右栏正开着表单，先按上面的规矩问一句。 */
  async function pickIssue(id: string): Promise<void> {
    if ($creating && !(await leaveCreate())) return
    // ★ 编排任务（2026-11 再改）：**不跳转**——点开就在任务页主区显示运行画面
    //   （步骤链 + 日志 + 工作目录树）。编排任务不是"一条 run 的任务"，
    //   是"一串步骤"；细节 = 运行画面，直接嵌在详情区。
    if (issueById(id)?.source?.kind === 'workflow') {
      await loadWorkflowRuns()
    }
    selectedIssueId.set(id)
  }

  /**
   * 切列表 / 看板。
   *
   * ⚠️ 切到看板会把右栏整块收掉（看板是全宽呈现），也就是"表单被切走了"——
   *    与点另一条任务是同一件事，所以同样要问。
   */
  async function setMode(next: 'list' | 'board'): Promise<void> {
    // ★ 2026-10：这一栏上面那个「返回任务清单」按要求去掉了，于是**顶栏那两颗按钮
    //   就是宽屏下"怎么回去"的答案**——所以"已经写着列表还要再点一次列表"不能是
    //   空操作：在建任务里它必须表示"离开表单、回列表"（从前 `mode === next` 直接
    //   返回，点它一点反应都没有，而使用者那时正想回去）。
    if (mode === next && !$creating) return
    if ($creating && !(await leaveCreate())) return
    if (workbenchDetailId !== null) workbenchDetailId = null
    mode = next
    localStorage.setItem(VIEW_KEY, next)
  }

  /**
   * 顶栏那一排动作（机制见 `lib/page-actions.ts`）。
   *
   * ⚠️ 写在 `$:` 里并读 `$t(...)` 与 `mode`：**两种变化都要重新登记**——
   *    语言变（标签换字）与模式变（哪个按钮算"当前"）。
   * ⚠️ 卸载时收回来（登记里存的是抓着这一页状态的闭包）。
   *
   * ★ 两个模式按钮用 `ghost`：它们是"这一页怎么呈现"的开关，不是两个动作；
   *   刷新是 `secondary`。原来它们挤在栏头全是一个样子，看不出主次。
   */
  $: setPageActions('tasks', [
    {
      // ★ 2026-10（D58）：「新建任务」并进这一页 ⇒ 它就是这一页的**主操作**
      //   （primary 排在模式开关前面）。词条复用导航那一条（`shell.navNewTask`）：
      //   同一句话在两个地方出现，**只有一个出处**——各写一份的后果是
      //   "侧栏说『新建任务』、按钮说『新任务』"，而那种不一致没人会去查。
      //   `title` 用 `shell.navNewTaskHint`（原来挂在侧栏那一项下面的说明）。
      id: 'new',
      label: $t('shell.navNewTask'),
      kind: 'primary',
      icon: 'plus',
      // ⚠️ **不给它 `active`**（虽然"正在建任务"确实是一种"当前"）：这一排里
      //   `active` 的语义是**"现在是哪一种呈现方式"**，而那有且只有一个
      //   （列表 / 看板）。两处都能点亮时，一排里会出现两个实心块，而"我在哪一种"
      //   这个问题反而没人回答得出来（实测：探针那条"当前模式只有一个"红了）。
      //   正在建任务这件事由**右栏**说（标题就是「新建任务」）。
      title: $t('shell.navNewTaskHint'),
      /**
       * ★★ D214：**正在新建时这颗禁用**。否则屏幕上同时有两颗"主操作长相"的实心按钮
       *   （顶栏「新建任务」+ 表单底部的「创建并派发」），而 §2.1.1 把"一屏出现好几个
       *   主操作长相"列为要清掉的问题。
       *   与 `active` 的区别：`active` 在这排里专指"现在是哪种呈现方式"（列表/看板），
       *   所以它不能用来表达"正在新建"；`disabled` 不会抢那个语义，也不会让格子挪位。
       */
      disabled: $creating,
      onActivate: () => startCreate(),
    },
    {
      id: 'list',
      label: $t('tasks.modeList'),
      kind: 'ghost',
      icon: 'list',
      active: mode === 'list',
      onActivate: () => setMode('list'),
    },
    {
      id: 'board',
      label: $t('tasks.modeBoard'),
      kind: 'ghost',
      icon: 'board',
      active: mode === 'board',
      onActivate: () => setMode('board'),
    },
    {
      id: 'refresh',
      label: $t('common.refresh'),
      kind: 'secondary',
      icon: 'refresh',
      onActivate: () => void refresh(),
    },
  ])

  let taskSync: TaskSync | null = null

  function onTaskWindowFocus(): void {
    if (document.visibilityState === 'visible') taskSync?.syncNow()
  }

  function onTaskVisibilityChange(): void {
    if (document.visibilityState === 'visible') taskSync?.syncNow()
    else taskSync?.pause()
  }

  onMount(() => {
    void Promise.all([loadAgents(), loadSkills(), loadWorkflows()])
    taskSync = createTaskSync({
      refresh,
      isVisible: () => document.visibilityState === 'visible',
    })
    window.addEventListener('focus', onTaskWindowFocus)
    document.addEventListener('visibilitychange', onTaskVisibilityChange)
    taskSync.start()
  })

  onDestroy(() => {
    taskSync?.stop()
    taskSync = null
    window.removeEventListener('focus', onTaskWindowFocus)
    document.removeEventListener('visibilitychange', onTaskVisibilityChange)
    clearPageActions('tasks')
  })

  let filter = ''

  /**
   * 文字搜索后的集合（**不含状态筛选**）。
   *
   * ★ 2026-11 修 bug（使用者："全部本来 27，选中待处理后变成 14，不合理"）：
   *   chips 上的数字（「全部」和各列）**恒为总数**——一旦跟着当前筛选走，
   *   选中「待处理」后「全部」就显示 14，看起来像"任务变少了"。
   *   所以计数一律用 `searched`（只有文字搜索参与），状态筛选单独在 `visible` 做。
   */
  $: searched = $issues.filter((i) => {
    if (!filter.trim()) return true
    const q = filter.trim().toLowerCase()
    return i.title.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)
  })
  // ★ 状态筛选（与分组正交——分组管"同源"、筛选管"状态"）；0 结果时的观感
  //   由空态文案承担（`tasks.emptyStage`），工具条在 `top` 插槽里不跟着消失。
  $: visible = searched.filter((i) => {
    if (stageCol === 'all') return true
    const col = COLUMNS.find((c) => c.ids[0] === stageCol)
    if (!col) return true
    return col.ids.includes(stageOf(i, $runs).stage)
  })

  function issueById(id: string): Issue | null {
    return (
      $workbench.find((item) => item.issue.id === id)?.issue ??
      $issues.find((issue) => issue.id === id) ??
      null
    )
  }

  $: selected =
    $workbench.find((item) => item.issue.id === $selectedIssueId)?.issue ??
    $issues.find((issue) => issue.id === $selectedIssueId) ??
    null
  /** 选中任务是编排任务时，它的编排 run（详情区显示运行画面，不切视图）。 */
  $: wfRunForSelected = selected ? $workflowRuns.find((r) => r.issueId === selected.id) ?? null : null
  // ⚠️ 不能只按 `subject.id === issue.id` 过滤：**review run 的 subject 是那条
  //   执行 run 的 id**，不是 issue。那样过滤会漏掉所有审查 run ——
  //   表现就是"看板说已审查完成，点进来却看不到审查结论"。
  //   归属规则与看板共用同一个纯函数（见 lib/pipeline.ts）。
  $: issueRuns = selected ? runsForIssue(selected.id, $runs) : []

  const WORKBENCH_FILTERS: readonly TaskWorkbenchFilter[] = [
    'all',
    'running',
    'unread',
    'review',
    'failed',
    'done',
  ]
  const WORKBENCH_TIME_RANGES: readonly TaskWorkbenchTimeRange[] = ['today', '7d', 'all']
  const workbenchGroupTitleIds: Record<TaskWorkbenchGroupKey, WebTextId> = {
    attention: 'tasks.workbenchGroupAttention',
    active: 'tasks.workbenchGroupActive',
    completed: 'tasks.workbenchGroupCompleted',
  }

  let workbenchDetailId: string | null = null
  let workbenchFilter: TaskWorkbenchFilter = 'all'
  let workbenchTimeRange: TaskWorkbenchTimeRange = DEFAULT_TASK_WORKBENCH_TIME_RANGE
  let workbenchSearch = ''
  let workbenchScrollEl: HTMLElement | null = null
  let workbenchScrollTop = 0
  let doneCollapsed: boolean | null = null
  let confirming: 'done' | 'next' | null = null
  let resultError = ''
  const viewedInFlight = new Map<string, Promise<unknown>>()

  function resultViewKey(issueId: string, runId: string): string {
    return `${issueId}\u0000${runId}`
  }

  function ensureWorkbenchResultViewed(issueId: string, runId: string): void {
    const key = resultViewKey(issueId, runId)
    if (viewedInFlight.has(key)) return
    let request: Promise<unknown>
    request = markResultViewed(issueId, runId)
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (viewedInFlight.get(key) === request) viewedInFlight.delete(key)
      })
    viewedInFlight.set(key, request)
  }

  async function waitForPendingViewed(issueId: string, runId: string): Promise<void> {
    await viewedInFlight.get(resultViewKey(issueId, runId))
  }

  $: agentNameById = new Map($agents.map((agent) => [agent.id, agent.name] as const))
  $: workbenchTasks = deriveTaskWorkbenchTasks($workbench)
  $: workbenchBaseView = buildTaskWorkbenchView({
    items: $workbench,
    filter: workbenchFilter,
    timeRange: workbenchTimeRange,
    search: workbenchSearch,
    now: nowMs,
    doneCollapsed: true,
    agentNames: agentNameById,
  })
  $: effectiveDoneCollapsed =
    doneCollapsed ??
    !(
      workbenchBaseView.groups.length === 1 &&
      workbenchBaseView.groups[0]?.key === 'completed'
    )
  $: workbenchView = buildTaskWorkbenchView({
    items: $workbench,
    filter: workbenchFilter,
    timeRange: workbenchTimeRange,
    search: workbenchSearch,
    now: nowMs,
    doneCollapsed: effectiveDoneCollapsed,
    agentNames: agentNameById,
  })
  $: workbenchDetailTask =
    workbenchDetailId === null
      ? null
      : workbenchTasks.find((task) => task.issue.id === workbenchDetailId) ?? null
  $: workbenchCanConfirm =
    workbenchDetailTask !== null &&
    (workbenchDetailTask.status === 'unread' || workbenchDetailTask.status === 'review') &&
    workbenchDetailTask.latestExecuteRun?.status === 'completed'
  $: workbenchNext =
    workbenchDetailTask === null
      ? null
      : nextAttentionTask(workbenchView.visibleTasks, workbenchDetailTask.issue.id)

  $: if (
    workbenchDetailId !== null &&
    workbenchDetailTask?.status === 'unread' &&
    workbenchDetailTask.latestExecuteRun?.status === 'completed'
  ) {
    ensureWorkbenchResultViewed(workbenchDetailId, workbenchDetailTask.latestExecuteRun.runId)
  }

  $: workbenchStatusLabels = {
    unread: $t('tasks.workbenchStatusUnread'),
    review: $t('tasks.workbenchStatusReview'),
    failed: $t('tasks.runFailed'),
    running: $t('tasks.workbenchStatusRunning'),
    queued: $t('term.runStatus.queued'),
    done: $t('tasks.workbenchStatusDone'),
    abandoned: $t('tasks.workbenchStatusAbandoned'),
  } as Record<TaskWorkbenchStatus, string>

  $: workbenchPreviewFallbacks = {
    unread: $t('tasks.workbenchPreviewUnread'),
    review: $t('tasks.workbenchPreviewReview'),
    failed: $t('tasks.runFailed'),
    running: $t('tasks.workbenchPreviewRunning'),
    queued: $t('tasks.workbenchPreviewWaiting'),
    done: $t('tasks.workbenchPreviewDone'),
    abandoned: $t('tasks.workbenchPreviewAbandoned'),
  } as Record<TaskWorkbenchStatus, string>

  $: workbenchFilterLabels = {
    all: $t('tasks.filterAll'),
    running: $t('tasks.workbenchFilterRunning'),
    unread: $t('tasks.workbenchFilterUnread'),
    review: $t('tasks.workbenchFilterReview'),
    failed: $t('tasks.workbenchFilterFailed'),
    done: $t('tasks.workbenchFilterDone'),
  } as Record<TaskWorkbenchFilter, string>

  $: workbenchTimeLabels = {
    today: $t('tasks.workbenchTimeToday'),
    '7d': $t('tasks.workbenchTime7d'),
    all: $t('tasks.workbenchTimeAll'),
  } as Record<TaskWorkbenchTimeRange, string>

  const WORKBENCH_AVATAR_TONES = ['accent', 'good', 'warn', 'review', 'bad', 'neutral'] as const

  function workbenchAgentId(task: TaskWorkbenchTask): string | null {
    return task.issue.assignee?.id ?? task.latestExecuteRun?.agentId ?? null
  }

  function workbenchAgentLabel(task: TaskWorkbenchTask): string {
    return agentName(workbenchAgentId(task))
  }

  function workbenchInitial(task: TaskWorkbenchTask): string {
    if (workbenchAgentId(task) === null) return '·'
    return Array.from(workbenchAgentLabel(task).trim())[0] ?? '·'
  }

  function workbenchAvatarTone(task: TaskWorkbenchTask): (typeof WORKBENCH_AVATAR_TONES)[number] {
    const key = workbenchAgentId(task) ?? workbenchAgentLabel(task)
    let hash = 0
    for (let index = 0; index < key.length; index += 1) {
      hash = (hash * 31 + key.charCodeAt(index)) >>> 0
    }
    return WORKBENCH_AVATAR_TONES[hash % WORKBENCH_AVATAR_TONES.length]!
  }

  function agentName(id: string | null): string {
    if (!id) return tx('tasks.unassigned')
    return $agents.find((a) => a.id === id)?.name ?? id
  }

  // ── 任务详情 ──
  let filesTick = 0
  let filesCount = 0
  let messageInput = ''
  let sending = false
  let sendError = ''
  let runError = ''
  let decideError = ''

  $: dirRunId = latestRunWithWorkDir(issueRuns)
  $: runningExecute = hasRunningExecute(issueRuns)
  $: lastExecuteRun = issueRuns.filter((run) => run.kind === 'execute').at(-1) ?? null

    let activeTaskId: string | null = null
  $: if (($selectedIssueId ?? null) !== activeTaskId) {
    activeTaskId = $selectedIssueId ?? null
    messageInput = ''
    sendError = ''
    runError = ''
    decideError = ''
    resultError = ''
    filesTick = 0
  }

  /**
   * 时间线默认贴底；用户滚上去之后不再抢滚动位置。
   *
   * 与聊天页同一条判据：离底 ≤ 8px 才算贴底。实时日志、终态产出和文件树
   * 都是异步长出来的，所以同时看 DOM 内容变化和容器尺寸变化。
   */
  function followedTimeline(node: HTMLElement): { destroy(): void } {
    let stick = true
    const follow = (): void => {
      if (!stick) return
      const bottom = node.scrollHeight - node.clientHeight
      if (bottom - node.scrollTop > 1) node.scrollTop = bottom
    }
    const onScroll = (): void => {
      stick = node.scrollHeight - node.scrollTop - node.clientHeight <= 8
    }
    const mutations = new MutationObserver(follow)
    const resize = new ResizeObserver(follow)
    mutations.observe(node, { childList: true, subtree: true, characterData: true })
    resize.observe(node)
    node.addEventListener('scroll', onScroll, { passive: true })
    follow()
    return {
      destroy() {
        mutations.disconnect()
        resize.disconnect()
        node.removeEventListener('scroll', onScroll)
      },
    }
  }

  async function cancel(runId: string): Promise<void> {
    // ★ 停下来就不可逆（不会自己接着跑）——按与删除同一判据先问一句。
    if (
      !(await askConfirm({
        title: $t('tasks.cancelRun'),
        message: $t('tasks.confirmCancelRunBody'),
        confirmLabel: $t('tasks.cancelRun'),
        danger: true,
      }))
    )
      return
    // ★ 必须 try/catch：原来这里是裸 `await`，取消失败（daemon 不在、run 已经
    //   结束、网络断了）时是一个 **unhandled rejection**——界面上**什么都不发生**，
    //   使用者只会觉得"点了没反应"，然后反复点。同一页的删除（`removeTask`）和
    //   聊天页的停止（`Chat.svelte` 的 `stop()`）都是带 catch 的。
    runError = ''
    const result = await cancelRun(runId)
    runError = result.ok ? (result.warning ?? '') : result.error
  }

  // ══════════════════════════════════════════════════════════════════
  // ★ 人的出路（D47；D125 之后只剩两个）
  // ══════════════════════════════════════════════════════════════════
  //
  // 这里原来还装着「人工裁决」（D46）：人点「通过」就追加一条 `source: 'human'`
  // 的判决，看板的阶段由此从「待审查」变成「已审查」。**判决与人工裁决面板一起
  // 退场**（D125）⇒ 那个按钮、它那条判据（`passGate`，与 daemon 的
  // `canHostHumanVerdict` 严格对齐）以及载体选择的整套推理都删了。
  //
  // 剩下的是**出路**而不是**结论**：
  //   · 「反馈」= 再派一条普通任务（就是原来的「发送并继续」）——它要的是干活；
  //   · 「放弃」= 改 issue 状态——它要的是别再盯着它。
  //
  // ⚠️ 那次改动留下一条一直有效的教训：**凡是"某个动作只对某一类记录生效"的
  //   场合，界面与 daemon 必须用同一条判据**，否则会出现"按钮点得动、请求被 409
  //   拒"，或者更糟的"点了通过、看板一动不动"（判决落在一个阶段推导不看的地方）。
  $: abandonSupported = ($identity?.capabilities ?? []).includes('issue-abandon')

  /** 这条任务是不是已经放弃了。 */
  $: isAbandoned = selected?.status === 'cancelled'

  /** 放弃 / 恢复要不要给（旧 daemon 没有这两条路由 ⇒ 不给，免得点了 404）。 */
  $: canAbandon = abandonSupported && selected !== null

  let deciding: 'abandon' | 'recover' | null = null

  /**
   * ③「放弃」/「恢复」——改 issue 的状态（D47）。
   *
   * ⚠️ 放弃会**顺手取消正在跑的 run**（daemon 那边做的）。这是这个功能唯一的
   *    副作用，所以它写在按钮旁边那句提示里，不藏在代码里。
   */
  async function setAbandoned(abandon: boolean): Promise<void> {
    if (!selected || deciding !== null) return
    // ★ 放弃要比「恢复」多一道确认：它会**顺手取消正在跑的 run**（服务端做的），
    //   而那一步不可逆。原来它直接执行——同页的删除要确认、这个更贵的动作不要，
    //   分级是反的。判据沿用工具页那条：「停掉就接不回来 ⇒ 问一句」。
    if (
      abandon &&
      !(await askConfirm({
        title: $t('tasks.confirmAbandonTitle'),
        message: $t('tasks.confirmAbandonBody'),
        confirmLabel: $t('tasks.decideAbandon'),
        danger: true,
      }))
    )
      return
    deciding = abandon ? 'abandon' : 'recover'
    decideError = ''
    try {
      const result = await setIssueAbandoned(selected.id, abandon)
      if (!result.ok) {
        decideError = result.error
        return
      }
      decideError = result.warning ?? ''
    } catch (err) {
      decideError = err instanceof Error ? err.message : String(err)
    } finally {
      deciding = null
    }
  }

  /**
   * ④「删除任务」——列表每项右侧那个「×」。
   *
   * 与「放弃」不同：放弃只是改状态（run 还留着），删除是**连同全部执行记录
   * 一起删掉**（消息、审核结果、产物；审计保留）。所以确认文案里写清楚了
   * "无法找回"，这里也只做一件事：调接口 + 重取两份列表。
   */
  async function removeTask(id: string): Promise<void> {
    /*
     * ★★★ D383：先问服务端"删这条任务会动到什么"，再让确认框按**真实结果**说话。
     *
     * 写死的那句文案说的是"平台分配的工作目录（issue-<任务 id>/）"——而使用者那条
     * 任务的目录其实是**另一个任务的**（还被另外 7 条 run 共用）。那种情况下平台什么
     * 都不动，文案却让人以为"这是它的家、删了没事"。拿不到预告就退化成不承诺的那句。
     */
    let preview: DeletePreview | null = null
    try {
      preview = await readApi<DeletePreview>(`/api/issues/${encodeURIComponent(id)}/delete-preview`)
    } catch {
      preview = null
    }
    // ★ 平台自己的确认框（居中），不是 `window.confirm`——理由见 `lib/confirm.ts`
    if (
      !(await askConfirm({
        title: $t('tasks.delete'),
        message: taskDeleteConfirmMessage((key, params) => $t(key, params), preview),
        confirmLabel: $t('tasks.delete'),
        danger: true,
      }))
    )
      return
    try {
      const wasWorkbenchDetail = workbenchDetailId === id
      await deleteTask(id)
      if ($selectedIssueId === id) selectedIssueId.set(null)
      if (wasWorkbenchDetail) {
        workbenchDetailId = null
        void restoreWorkbenchScroll()
      }
      showToast($t('tasks.deleted'))
    } catch (err) {
      decideError = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * 从看板点开一个任务。
   *
   * 看板是**全宽**的（三列挤在半个屏幕里没法看），所以详情不能并排显示；
   * 这里切回列表模式再选中——于是使用者落进"列表 + 详情"的主从布局里，
   * 而不是丢进一个没有列表的孤立页面。
   */
  function selectFromBoard(issueId: string): void {
    // 编排任务（2026-11 再改）：看板点开同样不跳转——主区显示运行画面
    if (issueById(issueId)?.source?.kind === 'workflow') {
      void loadWorkflowRuns()
    }
    setMode('list')
    selectedIssueId.set(issueId)
  }

  function resetWorkbenchScroll(): void {
    workbenchScrollTop = 0
    if (workbenchScrollEl) workbenchScrollEl.scrollTop = 0
  }

  function captureWorkbenchScroll(): void {
    if (workbenchScrollEl) workbenchScrollTop = workbenchScrollEl.scrollTop
  }

  async function restoreWorkbenchScroll(): Promise<void> {
    await tick()
    if (workbenchScrollEl) workbenchScrollEl.scrollTop = workbenchScrollTop
  }

  function setWorkbenchFilter(next: TaskWorkbenchFilter): void {
    if (workbenchFilter === next) return
    workbenchFilter = next
    resetWorkbenchScroll()
  }

  function setWorkbenchTimeRange(next: TaskWorkbenchTimeRange): void {
    if (workbenchTimeRange === next) return
    workbenchTimeRange = next
    resetWorkbenchScroll()
  }

  function setWorkbenchSearch(next: string): void {
    workbenchSearch = next
    resetWorkbenchScroll()
  }

  function clearWorkbenchFilters(): void {
    setWorkbenchFilter('all')
    setWorkbenchTimeRange('all')
    setWorkbenchSearch('')
  }

  async function openWorkbenchTask(issueId: string): Promise<void> {
    const issue = issueById(issueId)
    if (!issue) return
    captureWorkbenchScroll()
    if (issue.source?.kind === 'workflow') await loadWorkflowRuns()
    workbenchDetailId = issueId
    selectedIssueId.set(issueId)
    resultError = ''
  }

  function closeWorkbenchDetail(): void {
    workbenchDetailId = null
    selectedIssueId.set(null)
    void restoreWorkbenchScroll()
  }

  async function confirmWorkbench(action: 'done' | 'next'): Promise<void> {
    if (!workbenchDetailTask || !workbenchCanConfirm || confirming !== null) return
    const issueId = workbenchDetailTask.issue.id
    const runId = workbenchDetailTask.latestExecuteRun?.runId
    if (!runId) return
    const next = action === 'next' ? workbenchNext : null
    confirming = action
    resultError = ''
    try {
      await waitForPendingViewed(issueId, runId)
      const result = await confirmResult(issueId, runId)
      if (!result.ok) {
        resultError = result.error
        return
      }
      resultError = result.warning ?? ''
      if (action === 'next') {
        if (next) await openWorkbenchTask(next.issue.id)
        else closeWorkbenchDetail()
      }
    } catch (err) {
      resultError = err instanceof Error ? err.message : String(err)
    } finally {
      confirming = null
    }
  }

  // ── 接着沟通（在同一任务上继续）──
  /**
   * ══════════════════════════════════════════════════════════════════
   * 为什么这是"再起一条 run"，而不是"给已有 run 追加消息"
   * ══════════════════════════════════════════════════════════════════
   *
   * 一次 run 的产出是**不可变快照**（连消息流都按 seq 单调追加）。往里塞新
   * 输入会让"这条 run 当时到底收到了什么"变得不可回答，审计链也就断了。
   *
   * 所以"接着说"= 同一任务上**新起一条 execute run**，并用 `resumeFromRunId`
   * 指向上一次：
   *
   *   - **工作目录**按任务分配（D27），所以两条 run 落在同一个目录里——
   *     agent 上次留下的文件还在；
   *   - **会话**由 daemon 去取上一次的 sessionId 并交给 CLI 恢复（FR-CLI-06），
   *     于是它是"接着上次说"，而不是"从头再来一遍"。
   *
   * 恢复是**尽力而为**：CLI 可能拒绝（换了版本、会话过期），那时它会在日志里
   * 说明"恢复被拒、本次将没有上文"，而不是假装恢复成功。
   */
  /**
   * ★ D47：把这段话发回给执行者重做 —— 这就是「反馈」按钮，也就是原来那个
   *   「发送并继续」。两者是**同一件事**，所以合并成了一个（使用者的话：
   *   "功能就合并了"）。
   *
   * 为什么它是"重做"而不是"聊天"：`resumeFromRunId` 指向上一次执行，daemon 会
   * 取那次会话的 sessionId 交给 CLI 恢复（FR-CLI-06），于是执行者带着上文接着
   * 干，而不是从头再来一遍。恢复是**尽力而为**：CLI 可能拒绝（换了版本、会话
   * 过期），那时它会在日志里说明"恢复被拒、本次将没有上文"，而不是假装成功。
   *
   * ★ 它**不落任何判决记录**。这是 D47 的一个刻意决定：派出去的那条新 run
   *   本身就足以让看板离开「等待人处理」（新 run 未结束 ⇒ 阶段是「执行中」），
   *   而"我要求重做"这件事在那个 run 的 prompt 里写着。再补一条判决反而会带来
   *   一个难题：那条判决该挂在哪条 run 上？（旧审核 run 已经不生效、新 run 还
   *   没有结论）——一个挂不对地方的判决就是这个仓库最防的那种"落库了但没人看"。
   *
   * 抛错而不自己吞掉：调用方（`feedback()`）要在一个地方显示它。
   */
  async function sendFollowUp(message: string): Promise<string | null> {
    if (!selected || !lastExecuteRun) return null

    const agent = $agents.find((a) => a.id === lastExecuteRun!.agentId)
    if (!agent) {
      // 执行者被删掉了 ⇒ 这条路走不通。**说清是哪一件事坏了**：含糊的"发送失败"
      // 会让人以为是网络问题，而实际要做的是换个 agent 或直接放弃这条任务。
      throw new Error(tx('tasks.agentGone'))
    }

    const result = await followUpTask({
      issueId: selected.id,
      agent,
      prompt: message,
      resumeFromRunId: lastExecuteRun.runId,
    })
    if (!result.ok) throw new Error(result.error)
    return result.warning
  }

  async function sendMessage(): Promise<void> {
    const message = messageInput.trim()
    if (message === '' || sending || runningExecute || isAbandoned || !lastExecuteRun) return
    sending = true
    sendError = ''
    try {
      sendError = (await sendFollowUp(message)) ?? ''
      messageInput = ''
    } catch (err) {
      sendError = err instanceof Error ? err.message : String(err)
    } finally {
      sending = false
    }
  }

  async function refresh(): Promise<void> {
    await Promise.all([loadIssues(), loadRuns(), loadWorkbench()])
  }
</script>

{#snippet row(issue: (typeof visible)[number], info: ReturnType<typeof stageOf>)}
  <!--
    ★ 为什么从"四列的表格"改成"两行的列表"

      使用者的原话：「任务清单列表模式下，任务可能很长，当前显示布局会拉很高」。

      先量了再说（tools/layout-probe）：一个 90 字的标题让**一行**变成 191px。
      而量出来的列宽是 任务 157 / 阶段 61 / 指派给 62 / 更新于 88——左栏只有
      26rem，四列加起来就把标题挤到 157px：标题一长就换行，一换行整行就高。

      把标题限成两行只能降到 106px，因为**别的列也在换行**（61px 的阶段格里
      要放下"待审查"+"还没开始执行"两个东西）。四列在这点宽度里放不下这些
      信息——这是算出来的，不是感觉。

      所以改成两行：标题独占一行（宽度从 157px 变成整个栏宽，两行封顶），
      阶段/指派给/更新于 收进第二行的元信息里。行高不再由标题长度决定，
      而**信息一个没少**。与「智能体」那一栏的列表也是同一个形状。
  -->
  <ListRow
    rowClass="task-row"
    active={$selectedIssueId === issue.id}
    onclick={() => void pickIssue(issue.id)}
  >
    {#snippet children()}
      <!--
        ★ 标题**单行 + 省略号**，不是"最多两行"。

          先量了才定的（tools/layout-probe 里有一条"长短标题的行高差"）：
          两行截断能把 191px 压到 80px，但**短标题那行仍然是 61px**——
          也就是说行高还在跟着标题长度变（差 19px）。列表的节奏要的是**每行一样高**，
          所以这里单行截断：短标题、长标题占的都是那一行。

          完整标题在 `title`（悬停可见）和右栏详情里；列表是用来扫的。
      -->
      <!-- ⚠️ 标题与徽标必须同一行：`{#if}` 块换行会在 textContent 里留前导空白，
           探针按 `startsWith('探针用的任务')` 找夹具行（布局判据的入口）——踩过。 -->
      <span class="task-title ellipsis" title={issue.title}>{#if issue.source?.kind === 'workflow'}<span class="badge">{$t('workflows.taskBadge')}</span>{/if}{issue.title}</span>
      <span class="list-row-sub task-meta">
        <span class="badge stage-tag {info.stage}">{$t(stageShortId(info.stage))}</span>
        <!-- 只显示标签**之外**的信息（`note`）：「待审查」后面再跟一句
             「等待审核」是重复，使用者点名要去掉的就是它。 -->
        {#if info.noteId}
          <span class="faint fs-xs ellipsis">{$t(info.noteId)}</span>
        {/if}
        <!-- ⚠️ 2026-11（D124）：这里原来是「返工 N 次」那枚标记。返工退场 ⇒
             不再有返工 run，"这个任务审了不止一轮"这件事也就不存在了。 -->
        <span class="faint fs-xs ellipsis">{agentName(issue.assignee?.id ?? null)}</span>
        <span class="faint fs-xs ellipsis" title={absoluteTime(issue.updatedAt)}>{relativeTime(issue.updatedAt, now)}</span>
        <!-- ★ D289：短 id（点一下复制完整 id）——使用者要能"说一个任务"给我分析 -->
        <EntityId id={issue.id} />
      </span>
    {/snippet}
    {#snippet action()}
      <button
        type="button"
        class="list-row-action"
        data-row-action="delete"
        title={$t('tasks.delete')}
        aria-label={$t('tasks.delete')}
        onclick={() => void removeTask(issue.id)}
      >
        ×
      </button>
    {/snippet}
  </ListRow>
{/snippet}

{#snippet taskConversation(issue: Issue)}
  {#key issue.id}
    <div class="task-chat-split">
      <div class="task-chat-main" data-task-timeline use:followedTimeline>
        {#if issueRuns.length === 0}
          <div class="empty task-empty">
            <strong>{$t('tasks.neverRunTitle')}</strong>
            {$t('tasks.neverRunHint')}
          </div>
          {#if issue.description}
            <section class="task-description" data-task-description>
              <h4>{$t('tasks.descriptionHeading')}</h4>
              <p>{issue.description}</p>
            </section>
          {/if}
        {:else}
          {#each issueRuns as run (run.runId)}
            <TaskRunTurn
              {run}
              agentName={agentName(run.agentId)}
              onstop={cancel}
              onterminal={() => {
                filesTick += 1
                void refresh()
              }}
            />
          {/each}
        {/if}

        {#if isAbandoned}
          <div class="task-banner" data-task-abandoned>
            <span>{$t('tasks.abandonNote')}</span>
          </div>
        {/if}

        {#if sendError !== ''}
          <p class="notice bad" data-task-send-error>{sendError}</p>
        {/if}
        {#if runError !== ''}
          <p class="notice bad" data-task-run-error>{runError}</p>
        {/if}
        {#if decideError !== ''}
          <p class="notice bad" data-task-decide-error>{decideError}</p>
        {/if}
        {#if resultError !== ''}
          <p class="notice bad" data-task-result-error>{resultError}</p>
        {/if}
      </div>

      {#if dirRunId !== null}
        <aside class="files-rail" data-files-rail>
          <div class="col-head">
            <h4>{$t('files.heading')}</h4>
            <div class="files-rail-acts">
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                data-files-refresh
                onclick={() => (filesTick += 1)}
              >{$t('files.refresh')}</button>
            </div>
          </div>
          <div class="files-rail-tree">
            <WorkDirTree
              base={`/api/runs/${dirRunId}`}
              reloadKey={[dirRunId, String(filesTick)].join('\u0000')}
              bind:count={filesCount}
            />
          </div>
        </aside>
      {/if}
    </div>
  {/key}
{/snippet}

{#snippet taskComposer()}
  {#if !$creating && selected && !wfRunForSelected}
    <ChatComposer
      bind:value={messageInput}
      placeholder={$t('tasks.composerPlaceholder')}
      disabled={sending || runningExecute || isAbandoned || lastExecuteRun === null}
      sendLabel={sending ? $t('tasks.sending') : $t('chat.send')}
      sendDisabledTitle={sending || runningExecute
        ? $t('chat.sendWhileRunning')
        : isAbandoned
          ? $t('tasks.sendAbandoned')
          : lastExecuteRun === null
            ? $t('tasks.sendNeedsRun')
            : messageInput.trim() === ''
              ? $t('tasks.sendEmpty')
              : ''}
      onsend={() => void sendMessage()}
    />
  {/if}
{/snippet}

{#snippet workbenchTaskActions()}
  {#if workbenchDetailTask}
    <button
      type="button"
      class="btn btn--primary workbench-complete"
      disabled={!workbenchCanConfirm || confirming !== null}
      title={workbenchCanConfirm
        ? $t('tasks.workbenchCompleteReady')
        : $t('tasks.workbenchCompleteUnavailable')}
      onclick={() => void confirmWorkbench('done')}
    >
      {confirming === 'done'
        ? $t('tasks.workbenchConfirming')
        : workbenchDetailTask.status === 'done'
          ? $t('tasks.workbenchCompleted')
          : $t('tasks.workbenchComplete')}
    </button>
    <button
      type="button"
      class="btn workbench-complete-next"
      disabled={!workbenchCanConfirm || confirming !== null || workbenchNext === null}
      title={!workbenchCanConfirm
        ? $t('tasks.workbenchCompleteUnavailable')
        : workbenchNext === null
          ? $t('tasks.workbenchNextUnavailable')
          : $t('tasks.workbenchCompleteNextHint')}
      onclick={() => void confirmWorkbench('next')}
    >
      {confirming === 'next'
        ? $t('tasks.workbenchConfirming')
        : $t('tasks.workbenchCompleteNext')}
    </button>
    {#if canAbandon}
      <button
        type="button"
        class:btn--primary={isAbandoned}
        class:btn--danger={!isAbandoned}
        class="btn"
        data-task-abandon
        disabled={deciding !== null}
        title={isAbandoned ? $t('tasks.abandonNote') : $t('tasks.decideAbandonHint')}
        onclick={() => void setAbandoned(!isAbandoned)}
      >
        {deciding === 'abandon'
          ? $t('tasks.decideAbandoning')
          : deciding === 'recover'
            ? $t('tasks.decideRecovering')
            : isAbandoned
              ? $t('tasks.decideRecover')
              : $t('tasks.decideAbandon')}
      </button>
    {/if}
    <button
      type="button"
      class="btn btn--danger"
      data-task-delete
      onclick={() => {
        const id = workbenchDetailTask?.issue.id
        if (id !== undefined) void removeTask(id)
      }}
    >
      {$t('tasks.delete')}
    </button>
  {/if}
{/snippet}

<div
  class="split-layout"
  class:board={mode === 'board'}
  class:with-detail={(mode === 'list' && (selected !== null || $creating)) ||
    (mode === 'board' && workbenchDetailId !== null)}
  data-list-key="tasks"
  data-list-label={$t('shell.resizeList')}
  use:paneResize
>
  <!-- ══════════════════ 中栏：清单 / 看板 ══════════════════ -->
  {#if mode === 'board' && $issueWorkbenchSupported}
    {#if workbenchDetailId !== null}
      <MainArea
        headless={wfRunForSelected !== null}
        bodyClass={wfRunForSelected ? 'wf-run-body' : 'task-chat-body'}
      >
        {#snippet head()}
          {#if selected && !wfRunForSelected}
            <header class="detail-head workbench-detail-head">
              <div class="detail-head-main">
                <div class="head-nav">
                  <button
                    type="button"
                    class="btn btn--ghost btn--sm panel-back"
                    onclick={closeWorkbenchDetail}
                  >{$t('tasks.workbenchBack')}</button>
                  <div class="head-text">
                    <h2 class="ellipsis">{selected.title}</h2>
                    <p class="detail-sub">
                      {#if workbenchDetailTask}
                        <span
                          class="badge workbench-status-badge"
                          class:workbench-status-badge--unread={workbenchDetailTask.status === 'unread'}
                          class:workbench-status-badge--review={workbenchDetailTask.status === 'review'}
                          class:workbench-status-badge--failed={workbenchDetailTask.status === 'failed'}
                          class:workbench-status-badge--running={workbenchDetailTask.status === 'running'}
                          class:workbench-status-badge--queued={workbenchDetailTask.status === 'queued'}
                          class:workbench-status-badge--done={workbenchDetailTask.status === 'done'}
                          class:workbench-status-badge--abandoned={workbenchDetailTask.status === 'abandoned'}
                        >{workbenchStatusLabels[workbenchDetailTask.status]}</span>
                      {/if}
                      <span class="faint"
                        >{agentName(
                          selected.assignee?.id ??
                            workbenchDetailTask?.latestExecuteRun?.agentId ??
                            null,
                        )}</span
                      >
                      {#if workbenchDetailTask}
                        <span class="faint"
                          >{workbenchDetailTask.executeRunCount === 0
                            ? $t('tasks.workbenchNeverRun')
                            : $t('tasks.workbenchTurns', {
                                n: workbenchDetailTask.executeRunCount,
                              })}</span
                        >
                      {/if}
                      <span class="faint"
                        >{$t('tasks.updatedAt', {
                          time: new Date(selected.updatedAt).toLocaleString(),
                        })}</span
                      >
                      <EntityId id={selected.id} />
                    </p>
                  </div>
                </div>
              </div>
              <div class="detail-actions">{@render workbenchTaskActions()}</div>
            </header>
          {/if}
        {/snippet}
        {#snippet body()}
          {#if wfRunForSelected}
            <div class="task-workbench-workflow">
              <WorkflowRunView
                runId={wfRunForSelected.id}
                embedded
                backToList={{ label: $t('tasks.workbenchBack'), onBack: closeWorkbenchDetail }}
              >
                {#snippet actions()}{@render workbenchTaskActions()}{/snippet}
              </WorkflowRunView>
            </div>
          {:else if selected}
            {@render taskConversation(selected)}
          {/if}
        {/snippet}
        {#snippet foot()}
          {@render taskComposer()}
        {/snippet}
      </MainArea>
    {:else}
      <section class="pane list-pane task-workbench">
        <header class="pane-head workbench-head">
          <div class="workbench-heading">
            <div class="workbench-eyebrow">{$t('tasks.workbenchEyebrow')}</div>
            <div class="workbench-title" role="heading" aria-level="2">
              {$t('tasks.workbenchTitle')}
            </div>
            <p class="hint">{$t('tasks.workbenchSubtitle')}</p>
          </div>
          <div class="workbench-pulse" class:active={workbenchView.workingCount > 0}>
            <span class="workbench-pulse-ring" aria-hidden="true"></span>
            <span class="workbench-pulse-copy">
              <strong
                >{workbenchView.workingCount === 0
                  ? $t('tasks.workbenchIdle')
                  : $t('tasks.workbenchWorking', { n: workbenchView.workingCount })}</strong
              >
              <span>{$t('tasks.workbenchPulseHint')}</span>
            </span>
          </div>
        </header>

        <div class="workbench-toolbar">
          <div
            class="workbench-filters"
            role="group"
            aria-label={$t('tasks.workbenchFilterLabel')}
          >
            {#each WORKBENCH_FILTERS as filterKey (filterKey)}
              <button
                type="button"
                class="btn btn--ghost btn--sm workbench-filter"
                class:active={workbenchFilter === filterKey}
                aria-pressed={workbenchFilter === filterKey}
                onclick={() => setWorkbenchFilter(filterKey)}
              >
                {workbenchFilterLabels[filterKey]}
                <span class="workbench-filter-count">{workbenchView.filterCounts[filterKey]}</span>
              </button>
            {/each}
          </div>
          <div class="workbench-toolbar-tools">
            <div
              class="workbench-time-ranges"
              role="group"
              aria-label={$t('tasks.workbenchTimeLabel')}
            >
              {#each WORKBENCH_TIME_RANGES as range (range)}
                <button
                  type="button"
                  class="btn btn--ghost btn--sm workbench-time"
                  class:active={workbenchTimeRange === range}
                  aria-pressed={workbenchTimeRange === range}
                  onclick={() => setWorkbenchTimeRange(range)}
                >{workbenchTimeLabels[range]}</button>
              {/each}
            </div>
            <label class="workbench-search">
              <svg class="workbench-search-icon" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" />
                <path d="M10.5 10.5 14 14" />
              </svg>
              <input
                type="search"
                value={workbenchSearch}
                placeholder={$t('tasks.workbenchSearch')}
                aria-label={$t('tasks.workbenchSearch')}
                autocomplete="off"
                oninput={(event) =>
                  setWorkbenchSearch((event.currentTarget as HTMLInputElement).value)}
              />
            </label>
          </div>
        </div>

        <div
          class="pane-body workbench-scroll"
          bind:this={workbenchScrollEl}
          onscroll={captureWorkbenchScroll}
        >
          {#if $workbenchState.loading && $workbench.length === 0}
            <div class="skeleton"></div>
            <div class="skeleton"></div>
          {:else if $workbenchState.error && $workbench.length === 0}
            <div class="notice bad empty-recovery">
              <span>{$workbenchState.error}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                disabled={$workbenchState.loading}
                onclick={() => void loadWorkbench()}
              >{$t('common.retry')}</button>
            </div>
          {:else if workbenchView.groups.length === 0}
            {@const filtered =
              workbenchFilter !== 'all' ||
              workbenchSearch.trim() !== '' ||
              workbenchTimeRange !== 'all'}
            <div class="empty workbench-empty">
              <strong
                >{filtered ? $t('tasks.emptyFiltered') : $t('tasks.empty')}</strong
              >
              <p class="faint fs-xs">
                {filtered ? $t('tasks.workbenchEmptyHint') : $t('tasks.emptyHint')}
              </p>
              {#if filtered}
                <button
                  type="button"
                  class="btn btn--secondary btn--sm"
                  onclick={clearWorkbenchFilters}
                >{$t('common.clearFilter')}</button>
              {:else}
                <button type="button" class="btn btn--primary btn--sm" onclick={startCreate}>
                  {$t('shell.navNewTask')}
                </button>
              {/if}
            </div>
          {:else}
            {#if $workbenchState.error}
              <div class="notice bad empty-recovery workbench-error">
                <span>{$workbenchState.error}</span>
                <button
                  type="button"
                  class="btn btn--secondary btn--sm"
                  disabled={$workbenchState.loading}
                  onclick={() => void loadWorkbench()}
                >{$t('common.retry')}</button>
              </div>
            {/if}
            {#each workbenchView.groups as group (group.key)}
              <section
                class="workbench-group"
                class:workbench-group--attention={group.key === 'attention'}
                class:workbench-group--active={group.key === 'active'}
                class:workbench-group--completed={group.key === 'completed'}
              >
                <header class="workbench-group-head">
                  <div class="workbench-group-title">
                    <span>{$t(workbenchGroupTitleIds[group.key])}</span>
                    <span class="workbench-group-count">{group.tasks.length}</span>
                  </div>
                  <div class="workbench-group-summary ellipsis">
                    {#if group.timeFilteredOutCount > 0}
                      {$t('tasks.workbenchOlderHidden', { n: group.timeFilteredOutCount })}
                    {:else if group.key === 'attention'}
                      {@const parts = [
                        group.statusCounts.unread > 0
                          ? $t('tasks.workbenchGroupSummaryUnread', { n: group.statusCounts.unread })
                          : '',
                        group.statusCounts.review > 0
                          ? $t('tasks.workbenchGroupSummaryReview', { n: group.statusCounts.review })
                          : '',
                        group.statusCounts.failed > 0
                          ? $t('tasks.workbenchGroupSummaryFailed', { n: group.statusCounts.failed })
                          : '',
                      ].filter(Boolean)}
                      {parts.join(' · ')}
                    {:else if group.key === 'active'}
                      {@const parts = [
                        group.statusCounts.running > 0
                          ? $t('tasks.workbenchGroupSummaryRunning', { n: group.statusCounts.running })
                          : '',
                        group.statusCounts.queued > 0
                          ? $t('tasks.workbenchGroupSummaryQueued', { n: group.statusCounts.queued })
                          : '',
                      ].filter(Boolean)}
                      {parts.join(' · ')}
                    {:else}
                      {@const parts = [
                        group.statusCounts.done > 0 ? $t('tasks.workbenchGroupDoneSummary') : '',
                        group.statusCounts.abandoned > 0
                          ? $t('tasks.workbenchGroupSummaryAbandoned', {
                              n: group.statusCounts.abandoned,
                            })
                          : '',
                      ].filter(Boolean)}
                      {parts.join(' · ')}
                    {/if}
                  </div>
                  {#if group.canCollapse}
                    <button
                      type="button"
                      class="btn btn--ghost btn--mini workbench-group-toggle"
                      aria-expanded={!group.collapsed}
                      onclick={() => (doneCollapsed = !effectiveDoneCollapsed)}
                    >
                      {group.collapsed ? $t('tasks.workbenchExpand') : $t('common.collapse')}
                      <span aria-hidden="true">{group.collapsed ? '▾' : '▴'}</span>
                    </button>
                  {/if}
                </header>
                {#if !group.collapsed}
                  <div class="workbench-grid">
                    {#each group.tasks as task (task.issue.id)}
                      {@const agent = workbenchAgentLabel(task)}
                      {@const avatarTone = workbenchAvatarTone(task)}
                      {@const source = $t(taskWorkbenchSourceKey(task))}
                      <button
                        type="button"
                        class="workbench-card"
                        class:workbench-card--unread={task.status === 'unread'}
                        class:workbench-card--review={task.status === 'review'}
                        class:workbench-card--failed={task.status === 'failed'}
                        class:workbench-card--running={task.status === 'running'}
                        class:workbench-card--queued={task.status === 'queued'}
                        class:workbench-card--done={task.status === 'done'}
                        class:workbench-card--abandoned={task.status === 'abandoned'}
                        aria-label={`${agent} · ${task.issue.title}`}
                        onclick={() => void openWorkbenchTask(task.issue.id)}
                      >
                        <span class="workbench-card-head">
                          <span
                            class={`workbench-avatar workbench-avatar--${avatarTone}`}
                            aria-hidden="true"
                            >{workbenchInitial(task)}</span
                          >
                          <span class="workbench-card-person">
                            <strong class="ellipsis">{agent}</strong>
                            <span class="ellipsis">{source}</span>
                          </span>
                          <span class="workbench-status">
                            <span class="workbench-status-dot" aria-hidden="true"></span>
                            {workbenchStatusLabels[task.status]}
                          </span>
                        </span>
                        <span class="workbench-card-title">{task.issue.title}</span>
                        <span class="workbench-card-preview ellipsis"
                          >{task.preview?.trim() || workbenchPreviewFallbacks[task.status]}</span
                        >
                        <span class="workbench-card-foot">
                          <span
                            >{task.executeRunCount === 0
                              ? $t('tasks.workbenchNeverRun')
                              : $t('tasks.workbenchTurns', { n: task.executeRunCount })}</span
                          >
                          <span class="workbench-card-sep" aria-hidden="true">·</span>
                          <span title={absoluteTime(task.activityAt)}
                            >{relativeTime(task.activityAt, now)}</span
                          >
                          <span class="workbench-card-open">{$t('tasks.workbenchOpen')}</span>
                        </span>
                      </button>
                    {/each}
                  </div>
                {/if}
              </section>
            {/each}
          {/if}
        </div>
      </section>
    {/if}
  {:else if mode === 'board'}
    <!--
      ⚠️ 看板是**另一种呈现**（D61 起就不算进"三页同款"的列表栏）：它的栏头有
      标题 + 说明两行（列的含义得就地讲），列表模式的「计数 + 搜索」栏头带在
      ListPane 里。这里保留自己的 pane 结构；加载 / 报错 / 空态与列表同一套。
    -->
    <section class="pane list-pane">
      <header class="pane-head">
        <div>
          <h2>{$t('tasks.boardTitle')}</h2>
          <p class="hint">
            {$t('tasks.boardHintBefore')}<strong>{$t('tasks.boardHintStrong')}</strong>{$t('tasks.boardHintAfter')}
          </p>
        </div>
        <!--
          ★ 2026-10（紧凑性）：看板是**全宽**呈现，搜索框不再独占一整行——
          并进栏头右侧，与标题同排（列表模式的搜索框留在下方 pane-body 里）。
        -->
        <input
          bind:value={filter}
          placeholder={$t('tasks.search')}
          style="max-width:16rem;align-self:center"
          autocomplete="off"
        />
      </header>

      <div class="pane-body">
        {#if $issuesState.loading && $issues.length === 0}
          <div class="skeleton"></div>
          <div class="skeleton"></div>
        {:else if $issuesState.error}
          <div class="notice bad empty-recovery">
            <span>{$issuesState.error}</span>
            <button
              type="button"
              class="btn btn--secondary btn--sm"
              disabled={$issuesState.loading}
              onclick={() => void loadIssues()}
            >{$t('common.retry')}</button>
          </div>
        {:else if visible.length === 0}
          <div class="empty">
            <strong>{filter ? $t('tasks.emptyFiltered') : $t('tasks.empty')}</strong>
            <p class="faint fs-xs">
              {filter ? $t('tasks.emptyFilteredHint') : $t('tasks.emptyHint')}
            </p>
            {#if filter}
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                onclick={() => (filter = '')}
              >{$t('common.clearFilter')}</button>
            {:else}
              <button type="button" class="btn btn--primary btn--sm" onclick={startCreate}>
                {$t('shell.navNewTask')}
              </button>
            {/if}
          </div>
        {:else}
          <div class="board">
            {#each COLUMNS as col (col.ids[0])}
              <!-- 一列可以收多档（「待处理」收 awaiting_review 与 needs_human） -->
              {@const items = staged.filter((x) => col.ids.includes(x.info.stage))}
              <div class="column">
                <!-- ★ D179：看板列头**不是标题**（它是标签档：12px 大写 + faint），标签换成
                     div —— 原来用 `<h4>` 却把字号压到 12px，与"段内小节 13px"撞车。 -->
                <div class="column-label">
                  <span>{$t(col.titleId)} <span class="faint">{items.length}</span></span>
                  <span class="col-hint">{$t(col.hintId)}</span>
                </div>

                {#if items.length === 0}
                  <p class="col-empty faint fs-xs">{$t('tasks.columnEmpty')}</p>
                {/if}

                {#each items as { issue, info } (issue.id)}
                  <!-- ★ D299：看板方格的**外壳**在全局 `.card--tile` 里（这一页只调位置） -->
                  <button type="button" class="card card--tile" onclick={() => selectFromBoard(issue.id)}>
                    <span class="card-title">{issue.title}</span>
                    <span class="card-meta">
                      <span class="faint fs-xs">{agentName(issue.assignee?.id ?? null)}</span>
                    </span>
                    <span class="card-meta">
                      {#if info.noteId}<span class="faint fs-xs">{$t(info.noteId)}</span>{/if}
                      <span class="faint fs-xs" title={absoluteTime(issue.updatedAt)}>{relativeTime(issue.updatedAt, now)}</span>
                    </span>
                    {#if info.warningId}
                      <span class="card-warning">{$t(info.warningId, info.warningParams)}</span>
                    {/if}
                  </button>
                {/each}
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </section>
  {:else}
    <!-- 列表模式（D66）：栏头带 + 五态壳在标准控件 ListPane 里，这一页给内容。
         栏头没有标题——它与顶栏页名一字不差（同一个词条 `shell.navTasks`），
         同页上下写同一句话看起来像渲染错了。 -->
    <ListPane
      countLabel={$t('tasks.listCount', { count: visible.length })}
      searchPlaceholder={$t('tasks.search')}
      filter={filter}
      onFilter={(v) => (filter = v)}
      loading={$issuesState.loading && $issues.length === 0}
      loadError={$issuesState.error}
      onRetry={() => void loadIssues()}
      retryLabel={$t('common.retry')}
      empty={stageCol === 'all' && !filter && visible.length === 0}
      emptyTitle={$t('tasks.empty')}
      emptyHint={$t('tasks.emptyHint')}
      onEmptyAction={startCreate}
      emptyActionLabel={$t('shell.navNewTask')}
      emptyFiltered={(stageCol !== 'all' || filter !== '') && visible.length === 0}
      emptyFilteredTitle={
        filter !== ''
          ? $t('tasks.emptyFiltered')
          : $t('tasks.emptyStage', { stage: $t(activeColTitle ?? 'tasks.filterAll') })
      }
      emptyFilteredHint={
        filter !== '' ? $t('tasks.emptyFilteredHint') : $t('tasks.emptyStageHint')
      }
      onClearFiltered={() => {
        filter = ''
        stageCol = 'all'
      }}
      clearFilteredLabel={$t('common.clearFilter')}
    >
      {#snippet top()}
        <!-- ★ 2026-11：状态筛选 chips + 分组/平铺切换。
             ⚠️ 放 **top 插槽**（ListPane 的 empty 分支之外、常驻）：筛选出 0 结果时
             列表显示空态，若工具条跟着 rows 一起消失，使用者会被锁死在空态里
             切不回「全部」（用户实测踩到："选中进行中内容都消失了"）。 -->
        <div class="list-tools">
          <div class="stage-chips" role="group" aria-label={$t('tasks.filterLabel')}>
            <button
              type="button"
              class:active={stageCol === 'all'}
              onclick={() => (stageCol = 'all')}
            >
              {$t('tasks.filterAll')} {searched.length}
            </button>
            {#each colCounts as c (c.key)}
              <button
                type="button"
                class:active={stageCol === c.key}
                onclick={() => (stageCol = c.key)}
              >
                {$t(c.titleId)} {c.n}
              </button>
            {/each}
          </div>
          <div class="view-switch" role="group" aria-label={$t('tasks.viewSwitchLabel')}>
            <button
              type="button"
              class:active={viewMode === 'group'}
              onclick={() => setViewMode('group')}
            >
              {$t('tasks.viewGroup')}
            </button>
            <button
              type="button"
              class:active={viewMode === 'flat'}
              onclick={() => setViewMode('flat')}
            >
              {$t('tasks.viewFlat')}
            </button>
          </div>
        </div>
      {/snippet}
      {#snippet loadingSkeleton()}
        <div class="skeleton"></div>
        <div class="skeleton"></div>
      {/snippet}
      {#snippet rows()}
        {#if viewMode === 'group'}
          <ul class="list-stack task-list">
            {#each groups as g (g.key)}
              <!--
                ★ 2026-11（D137）：组头改用标准控件 `ListGroupHead`，行与它**平级**。
                  改之前是 `<li class="task-group">` 里套 `<li class="list-row">`（结构不合法，
                  浏览器能忍），而且组头样式与智能体页那套各写一份、还长得不一样。
                  `data-task-group` 仍挂在组头上——探针按它认组（键没变，判据不用改）。
                ★★ D459（使用者："默认进入页面展开第一级，但如果第一级没有内容，默认不展开"）：
                  初始态**按数据算**：一级有内容才展开（`defaultGroupOpen()`）；
                  用户点过之后以 `groupOpenOverride` 为准（点开过就保持开着）。
              -->
              {@const split = splitByAge(g.items, nowMs, RECENT_WINDOW_MS)}
              {@const open = groupOpenOverride.get(g.key) ?? defaultGroupOpen(g.items, nowMs)}
              <ListGroupHead
                label={g.name}
                count={$t('tasks.groupCount', { n: g.items.length })}
                {open}
                ontoggle={() => toggleGroup(g.key, open)}
                groupKey={g.key}
              />
              {#if open}
                <!--
                  ★★ D458（使用者："展开分 2 级，点击头展开一级，最下面有一个卡片，点击展开第二级"）：
                  组内按创建时间切成两段——**一级 = 3 天内**（默认摊开），
                  **二级 = 更早的**（收在组底那张卡片里，点一下才出来）。
                  切法在 `splitByAge()`（纯函数，单测钉着边界含 3 天整）；这里只负责摆。
                -->
                {#each split.recent as { issue, info } (issue.id)}
                  {@render row(issue, info)}
                {/each}
                {#if split.older.length > 0}
                  <!--
                    二级的"卡片"：整行一个真按钮（与组头同一个纪律：tab 能到、读屏器能报
                    折叠态），放在这一组的末尾。它只影响**这一组**的更早任务。
                  -->
                  <li class="older-row">
                    <button
                      type="button"
                      class="older-toggle"
                      aria-expanded={openedOlder.has(g.key)}
                      data-older-toggle={g.key}
                      onclick={() => toggleOlder(g.key)}
                    >
                      <span class="chevron" aria-hidden="true">{openedOlder.has(g.key) ? '▾' : '▸'}</span>
                      <span class="older-label"
                        >{$t('tasks.olderTasks', { n: split.older.length })}</span
                      >
                    </button>
                  </li>
                  {#if openedOlder.has(g.key)}
                    {#each split.older as { issue, info } (issue.id)}
                      {@render row(issue, info)}
                    {/each}
                  {/if}
                {/if}
              {/if}
            {/each}
          </ul>
        {:else}
          <!-- ★ 2026-11（使用者："平铺改一下，去掉之前的分类"）：平铺 = 纯时间倒序，
               不再分「需要注意 / 其余」两拨（分组视图按来源分组、平铺按时间，
               两个视图都不再做"需注意置顶"）。行上该显示的警告（执行失败等）仍在
               每行的标签/提示里。 -->
          <ul class="list-stack task-list">
            {#each staged as { issue, info } (issue.id)}
              {@render row(issue, info)}
            {/each}
          </ul>
        {/if}
      {/snippet}
    </ListPane>
  {/if}

  <!-- ══════════════════ 右栏：建任务 / 任务详情（宽屏并排 / 窄屏整页）══════════════════ -->
  {#if mode === 'list'}
    <!-- ★ 右主区（D69.15）：壳 / 栏头 / 空态统一在 MainArea，正文三态自管。
         建任务 / 任务详情 / 没选中 都走同一个壳；栏头（返回+标题+副题）由
         MainArea 的结构化 props 渲染——从此详情栏头固定在上方、不再跟着滚走
         （与聊天的 chat-head 同一形态，这正是统一的意义）。
         ⚠️ D333：这一格原来还挂着「沉淀技能」入口按钮（D80 那套"沉淀是独立一页"）。
           沉淀整条退场 ⇒ 入口删了，任务栏头只剩「删除任务」。 -->
    <!-- ★ D286：编排任务这一屏**整块不画外层栏头**（标题/状态/动作都在运行画面里）
         ⚠️ 这条原来写在 `<MainArea>` 的**属性之间**（块注释在文本位置 → 会被当文本渲染，D364 同款）。 -->
    <MainArea
      empty={!$creating && !selected}
      emptyTitle={$t('tasks.pickOneTitle')}
      emptyHint={$t('tasks.pickOneHint')}
      headClass={$creating ? 'detail-head create-head' : 'detail-head'}
      headless={wfRunForSelected !== null}
      backLabel={selected && !wfRunForSelected ? $t('tasks.backToList') : undefined}
      onBack={() => selectedIssueId.set(null)}
      title={$creating
        ? $t('shell.navNewTask')
        : wfRunForSelected
          ? undefined
          : (selected?.title ?? '')}
      bodyClass={wfRunForSelected
        ? 'wf-run-body'
        : $creating
          ? 'create-body'
          : 'task-chat-body'}
    >
      {#snippet sub()}
        {#if $creating}
          <span class="faint">{$t('shell.navNewTaskHint')}</span>
        {:else if selected && !wfRunForSelected}
          <!-- ★ D286：编排任务这一屏的栏头由 `WorkflowRunView` 画（标题 / 状态 / 两边的动作
               都在那一处）。这里再画一遍副题，就会变成"上面一个只有副题的栏头"。 -->
          {#if selectedStage}
            <span class="stage-tag {selectedStage.stage}"
            >{$t(stageShortId(selectedStage.stage))}</span
          >
          {/if}
          <span class="faint">{agentName(selected.assignee?.id ?? null)}</span>
          <!-- ★ 完整时间戳放在栏头副题：列表只剩日期了（见 D42 原注释） -->
          <span class="faint">{$t('tasks.updatedAt', { time: new Date(selected.updatedAt).toLocaleString() })}</span>
          <!-- ★ D289：短 id（点一下复制完整 id） -->
          <EntityId id={selected.id} />
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if $creating}
          <!--
            ★ D243（使用者："新建视图没有例外，都要是主操作在栏头"）：这一页原来主操作
            **吸底**（`.form-foot`），是四类新建视图里唯一的例外。现在与新建智能体 /
            新建编排 / 创建对话同一档：栏头右侧一颗 primary + 一颗 ghost。
            `form="newtask-form"` 把它关联到体内的表单（HTML 原生做法，按钮在 form 外也能提交）。
          -->
          <button
            type="submit"
            form="newtask-form"
            class="btn btn--primary"
            data-task-submit
            disabled={!createState.canSubmit}
            title={createState.title ?? ''}
          >{createState.label}</button>
          <button
            type="button"
            class="btn btn--ghost"
            data-task-cancel
            onclick={() => void closeCreate()}
          >{$t('common.cancel')}</button>
        {:else if selected && !wfRunForSelected}
          <!--
            ★ D286：编排任务的两颗动作**搬进运行画面的栏头**了（见下面 body 里那个
            `{#snippet actions()}`）。使用者："还是不对，你看上面的按钮（删除任务）都跑
            上面去了"——过去它们在任务页栏头里，而那个栏头**没有标题**（编排任务的标题画在
            运行画面里），于是两颗按钮孤零零地悬在标题上方。现在只有**一个**栏头。

            ⚠️ D333：这里原来那颗「沉淀技能」按钮随沉淀一起删了（见 `crystallize.title` 的退场注）。
          -->
          <!--
            ★ 分批第 265 批（使用者："任务页也一样，需要有『沉淀技能』和『删除任务』2 个按钮"）：
            栏头这一排后来改为「放弃/恢复」+「删除任务」两格；底部旧的人工裁决条退场后，
            放弃/恢复也保留在栏头，避免任务页失去这个出口。
            ⚠️ 「删除任务」原来**只在列表行右侧**有个 ×：选中一个任务之后想删它，得先回列表
              找到那一行。同一个动作现在两处都有，用的是同一个 `removeTask`（含确认框）。
          -->
          {#if canAbandon}
            <button
              type="button"
              class:btn--primary={isAbandoned}
              class:btn--danger={!isAbandoned}
              class="btn"
              data-task-abandon
              disabled={deciding !== null}
              title={isAbandoned
                ? $t('tasks.abandonNote')
                : $t('tasks.decideAbandonHint')}
              onclick={() => void setAbandoned(!isAbandoned)}
            >
              {deciding === 'abandon'
                ? $t('tasks.decideAbandoning')
                : deciding === 'recover'
                  ? $t('tasks.decideRecovering')
                  : isAbandoned
                    ? $t('tasks.decideRecover')
                    : $t('tasks.decideAbandon')}
            </button>
          {/if}
          <button
            type="button"
            class="btn btn--danger"
            data-task-delete
            onclick={() => void removeTask(selected.id)}
          >
            {$t('tasks.delete')}
          </button>
        {/if}
      {/snippet}
      {#snippet body()}
        {#if $creating}
          <NewTaskForm onState={(s2) => (createState = s2)} />
        {:else if wfRunForSelected}
          <!--
            ★ 编排任务（2026-11 再改）：主区直接显示运行画面（卡片树 + 工作目录）——
            与「编排任务」视图同一形态（embedded 隐藏「返回编排」，窄屏的「返回列表」
            由它自己画）。
            ★★ D286（使用者："还是不对，你看上面的按钮（删除任务）都跑上面去了"）：
            这一屏**只有一个栏头**，就是运行画面这一个。任务页自己的栏头整块不画
            （title / sub / actions / backLabel 都不传），两颗任务动作通过 `actions`
            片段交给它渲染——否则就是"上面一个只有按钮的栏头 + 下面一个只有标题的栏头"。
          -->
          <WorkflowRunView
            runId={wfRunForSelected.id}
            embedded
            backToList={{ label: $t('tasks.backToList'), onBack: () => selectedIssueId.set(null) }}
          >
            {#snippet actions()}
              <button
                type="button"
                class="btn btn--danger"
                data-task-delete
                onclick={() => {
                  const id = selected?.id
                  if (id !== undefined) void removeTask(id)
                }}
              >
                {$t('tasks.delete')}
              </button>
            {/snippet}
          </WorkflowRunView>
        {:else if selected}
          {@render taskConversation(selected)}
        {/if}
      {/snippet}
      {#snippet foot()}
        {@render taskComposer()}
      {/snippet}
    </MainArea>
  {/if}
</div>

<style>
  /**
   * ══════════════════════════════════════════════════════════════════
   * 建任务那一栏：**留白归表单自己**（这里 `padding: 0`）
   * ══════════════════════════════════════════════════════════════════
   *
   * 右栏平时（任务详情）用的是 `.pane-body` 自己的留白。建任务这一栏不一样：
   * 表单底部那条提交栏是 `position: sticky` + **负外边距**去抵消容器的内边距
   * （不留负边距的话，滚过去的内容会从它两侧露出来），也就是说"容器的内边距"
   * 与"提交栏的负外边距"是**一对**、必须相等。
   *
   * ⚠️ 两边各写一份 `var(--sp-6)` 就是一对会漂移的常量（改了一处、另一处不报错，
   *    只是提交栏左右各差 24px）。所以这里把内边距**归零**、由 `.form-frame`
   *    自己带——一份留白，一个出处。
   */
  /* D69.15：`.create-body` 是 MainArea 渲染的（bodyClass），Tasks 的 scoped
     样式跨不过组件边界——打成 :global 才能命中。
     ⚠️ 写成 `:global(.pane-body.create-body)` 而不是 `.create-body`：后者与
     app.css 的 `.pane-body`（padding）同特异性，bundle 里 `.pane-body` 靠后、
     会把 `padding: 0` 盖掉——实测 frame 宽度差 48px、提交栏横贯不了可滚区。
     双类选择器特异性升到 (0,2,0)，与出现顺序无关地稳压。 */
  :global(.pane-body.create-body) {
    padding: 0;
  }

  /**
   * ★ 这一栏的左右留白**只有一个出处**：`--create-pad-x`。
   *
   * 三个地方读它：栏头（`.detail-head.create-head`）、表单的 `.form-frame`、
   * 以及提交栏那两个负外边距（要抵消掉同一份留白才横贯整栏）。
   *
   * ⚠️⚠️ **D214：这个变量原来定义在 `.pane-body.create-body` 上，而栏头是它的兄弟**
   *   ——自定义属性只沿**子树**继承，兄弟读不到 ⇒ `.detail-head.create-head` 里那句
   *   `padding: … var(--create-pad-x) …` 变成"无效值"，整条声明在计算时被丢弃，
   *   **栏头内距塌成 0**（实测 `0px/0px/0px/0px`，标题贴着栏边；而其它三个"新建"
   *   视图都是 16/24/12）。
   *   现在定义在**共同祖先** `.detail-pane` 上（用 `:has()` 定位到"这一栏正在新建"），
   *   栏头与正文同时继承到同一个值，断点也只改一处。
   */
  :global(.detail-pane:has(> .pane-body.create-body)) {
    --create-pad-x: var(--sp-6);
  }

  /* 与 `.main` 同一条断点、同一个值（窄窗口下平台各处都收一档留白） */
  @media (width < 60rem) {
    :global(.detail-pane:has(> .pane-body.create-body)) {
      --create-pad-x: var(--sp-4);
    }
  }

  /* 这一栏自己的小标题（返回列表 / 新建任务 / 交给智能体去做）：留白跟着上面那个变量
     （D69.15：MainArea 渲染，:global）。
     ⚠️ 必须写双类 `:global(.detail-head.create-head)`：app.css 现在给 `.detail-head`
     统一了留白/下边框（标题字号统一那轮），单类 `.create-head` 与它同特异性、bundle
     里 app.css 靠后会把它盖掉——双类 (0,2,0) 稳压，留白继续跟 `--create-pad-x`。 */
  :global(.detail-head.create-head) {
    padding: var(--sp-4) var(--create-pad-x) 0;
  }

  /* ══════════════ 列表：两行的行（标题 + 元信息）══════════════ */

  /* ⚠️ 这三行**必须有**：容器是 `<ul>`（每项要放"整行可点的主按钮 + 兄弟删除
     按钮"，`li` 才装得下），而 `ul` 自带 `padding-inline-start: 40px` 与圆点
     标记——不归零的话整列内容会**整体右移 40px 并多出一排圆点**（实测的表现
     就是"内容怎么靠右了"）。与聊天页 `.conv-list` 同一处理。 */
  /* ⚠️ 2026-11：重置 + 行距移到全局 `.list-stack`（markup：`class="list-stack
     task-list"`）——六个列表页同一份，不再各写六行。 */

  /* ★ 整行可点 + 右侧独立删除按钮（与「智能体」「聊天」两栏同形）：
       `li` 容器里放主按钮（flex:1）+ 兄弟删除按钮。 */
  /* ★ 列表模式的栏头（D61）：与聊天页那个"只有标题"的栏头**同高同款**
     （`.list-head` / `.list-toolbar` 共用 `--list-head-h`，见 app.css）。
     没有标题（与页名重复），左边计数、右边搜索，搜索框不再独行。 */
  .list-toolbar {
    align-items: center;
  }

  /* 删除按钮：默认几乎不可见，hover 才露出危险色——扫列表时不该被一排 × 吵到 */
  /* ⚠️ 2026-11（D142）：共用部分（display / 基线对齐 / gap / 字号 / 字色）走 app.css 的
     `.list-row-sub`；这里只留**这一页的形状**：允许换行（任务元信息里有阶段标签 + 三段时间），
     且换行也只占一行的高度。 */
  .task-meta {
    flex-wrap: wrap;
    min-height: 1.2em;
  }

  /*
    单行 + 省略号：行高因此与标题长度**无关**（每行一样高）。
    `display:block` 是必需的——行内元素上 `text-overflow` 不生效。
  */
  .task-title {
  /* D190：截断四行收进全局 `.ellipsis`（markup 里已经带上） */
    display: block;
    font-weight: 600;
  }

  /* D65：阶段标签与平台徽标（`.badge`）**同一条配方**——胶囊 + 圆点 + 10% 底 +
     28% 发丝边。原来它是描边方角（r4px、无底无点），和智能体的角色徽标、技能/工具
     页的徽标是两种形状。改完之后任务列表与看板里的阶段 chip 都变成胶囊。 */
  /*
   * 阶段标签 = **`.badge` 的一个变体**（2026-11，D142）。
   *
   * 原来这里是一整套"再画一遍"（胶囊 + 圆点 + 10% 底 + 28% 边 + inline-flex），
   * 与 `.badge` 逐条重复——重复的代价不只是代码：`.badge` 修基线的时候它没跟着修
   * （`.badge` 的 `::before` 圆点让基线落在圆点上，比旁的文字低 1.9px），
   * 于是任务页那一行照样歪。
   * 现在形状全部来自 `.badge`，这里只留**竖内距 0**（`0.1rem` 会把任务行撑高 2-3px）。
   */
  .stage-tag {
    padding: 0 var(--sp-2);
  }

  /* 阶段色与看板的列色一致：同一件事在两个视图里该是同一个颜色。
     ⚠️ 只设 `color`：描边与底都从 currentColor 派生（color-mix），
     与 `.badge` 同一条配方。 */
  .stage-tag.executing { color: var(--status-active); }
  .stage-tag.awaiting_review { color: var(--status-review); }
  .stage-tag.reviewed { color: var(--status-done); }
  /* "待人工"用告警色：它是**卡在你手里**那一档——不是进行中，也不是完成 */
  .stage-tag.needs_human { color: var(--warn); }
  /* ★ D47「已放弃」用**最弱**的颜色，不是告警色也不是完成色：它既不是"出事了"
     （放弃是人的决定，不是故障），也不是"做完了"（它只是出局了）。中性灰是唯一
     不会误导读者的选择——这条任务既不需要你管，也没有做成什么。 */
  .stage-tag.abandoned { color: var(--text-faint); }

  /* ══════════════ 分组视图（2026-11，使用者立项）══════════════ */
  .list-tools {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: 0 var(--sp-3) var(--sp-2);
    flex-wrap: wrap;
  }
  /*
   * ⚠️ 2026-11（D136）：分组视图里的行原来**没有行距**（0px），而平铺视图/聊天/智能体
   *   都是 `var(--sp-1)`——因为 `.list-stack` 的 `gap` 只作用于它的**直接子项**，
   *   而分组视图里那些子项是 `.task-group`，行在组内是普通块级堆叠。
   *   结果：同一个列表，换个视图行与行就贴在一起（hover 框互相咬住）。
   *   判据是探针 `skeleton.listBox`（五页行距都是 4px）。
   */
  /*
   * ⚠️ 2026-11（D137）：这里原来有 `.task-list--grouped .task-group` + `.group-head` /
   *   `.group-arrow` / `.group-name` / `.group-count` 一整套（带边框的卡片式组头）。
   *   现在组头是标准控件 `ListGroupHead`、样式在 `app.css` 的 `.list-group-head` 一族，
   *   页面里一个字都不写。
   */

  /**
   * ★★ D458：组内二级那张卡片。
   *
   * 它是**一条分界**，不是一条任务：与任务行同一套骨架（整行可点、左箭头 + 文字），
   * 但用虚线描边 + 居中偏左的文字，扫列表时不会把它当成"又一条任务"。
   * 圆角/字号/间距全用令牌，控件本身仍是全站按钮族之外的自绘按钮（与 `ListGroupHead`
   * 同款做法：它在 `.list-group-head` 里也自己画了 chevron）。
   */
  .older-row {
    list-style: none;
  }

  .older-toggle {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    margin: var(--sp-2) 0;
    padding: var(--sp-2) var(--sp-3);
    background: none;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    text-align: left;
    cursor: pointer;
  }

  .older-toggle:hover {
    color: var(--text);
    border-color: var(--accent);
  }

  :global(.pane-body.task-chat-body) {
    padding: 0;
    overflow: hidden;
  }

  .task-chat-split {
    display: flex;
    min-height: 0;
    height: 100%;
    overflow: hidden;
  }

  .task-chat-main {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    padding: var(--pad-frame-body);
  }

  .task-empty {
    margin: auto 0;
  }

  .task-description {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-3) var(--sp-4);
    background: var(--surface);
  }

  .task-description h4 {
    margin: 0 0 var(--sp-2);
  }

  .task-description p {
    margin: 0;
    white-space: pre-wrap;
  }

  .task-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text-dim);
    font-size: var(--fs-sm);
  }

  :global(.pane-body.wf-run-body) {
    padding: 0;
    overflow: hidden;
  }
  /* ── 流水线看板 ──
     阶段档位：执行中 / 已结束（+ 已放弃，**不是流水线的一站**，见 `PIPELINE_COLUMNS`）。

     ★★ 2026-11（D192）：**这一族"固定列数"的规则整族删掉了**（`.board-6` 的
        `repeat(6)` + 三个断点阶梯 110rem / 64rem / 60rem）。它们从来没有生效过：
        `.board` 那条 `repeat(auto-fit, minmax(10rem, 1fr))` 写在**后面**、特异性相同，
        于是把 `repeat(6)` 与它的每一步阶梯全压住了。实测（1920 宽的窗口、看板里
        两个状态）：列宽 810 / 810 —— 那是 `auto-fit` 算的两列，不是 `repeat(6)` 的
        六分之一。也就是说界面上一直是"有几个状态就几列、宽度不够自动折行"，
        而样式表里写的却是另一回事。
        ★ 留下来的这个行为本来就是对的（列数该跟着 `PIPELINE_COLUMNS` 走：状态
        从三列并成两列之后，"固定六列"只是历史残留），所以删的是规则，不是行为——
        `.board` 的 auto-fit 就是唯一那一份定义。 */

  .col-hint {
    display: block;
    font-weight: 400;
    text-transform: none;
    letter-spacing: 0;
    font-size: var(--fs-xs);
    color: var(--text-faint);
    margin-top: 2px;
  }

  .column-label {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
  }

  .col-empty {
    padding: var(--sp-3) var(--sp-2);
    margin: 0;
  }

  .card-meta {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
  }

  /* 需要留意的情况用一条左侧色条，而不是整块变红——
     整块变红会让"有一处小问题"看起来像"这张卡坏了" */
  .card-warning {
    display: block;
    font-size: var(--fs-xs);
    color: var(--warn);
    border-left: 2px solid var(--warn);
    padding-left: var(--sp-2);
    margin-top: var(--sp-1);
  }

  /**
   * 判决卡里的动作块（D45 的显示位置调整）。
   *
   * 用左侧一道**中性**细线把它标成"这张卡的后续"——与 `.card-warning` 同一套
   * 视觉语言（都是"挂在某句话下面的东西"），但颜色不同：`card-warning` 是
   * **出事了**的语气，而动作块大多数时候是"顺利做完了"，用警告色会平白吓人。
   */
  .action-line {
    border-left: 2px solid var(--line);
    padding-left: var(--sp-2);
    margin-top: var(--sp-2);
  }

  /* ── 看板 ── */
  /* 看板模式的 `.split-layout` 也带 `board` 类；这里必须限定在正文里，
     否则 `align-items: start` 会把工作台整栏压成内容高，底下露出一大块空白。 */
  .pane-body .board {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
    gap: var(--sp-3);
    align-items: start;
  }

  .column {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-2);
    min-height: 5rem;
  }

  /* 标签档：12px 大写 + faint（不是标题层级里的任何一级，见 ui-style.md §2.9） */
  .column-label {
    font-size: var(--fs-xs);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-faint);
    margin: var(--sp-1) var(--sp-2) var(--sp-2);
    display: flex;
    justify-content: space-between;
  }

  /* ★ D299：外壳（描边 / 圆角 / 底色 / 内边距）在全局 `.card` + `.card--tile`，
     这一页只剩**位置**——列与列之间没有 gap，方格之间的间距就在这里。 */
  .card--tile {
    margin-bottom: var(--sp-1);
  }

  .card-title {
    display: block;
    font-size: var(--fs-sm);
    margin-bottom: 2px;
  }

  :global(.btn--ghost.active) {
    background: var(--surface-2);
    color: var(--text);
  }

  /* ── 智能体工作台 ── */
  .task-workbench.list-pane {
    min-height: 0;
    background:
      radial-gradient(
        circle at 12% -10%,
        color-mix(in srgb, var(--accent) 9%, transparent) 0,
        transparent 34rem
      ),
      var(--bg);
  }

  .workbench-head {
    align-items: flex-start;
    flex-shrink: 0;
    gap: 24px;
    padding: 28px 30px 0;
    margin-bottom: 16px;
    border-bottom: 0;
  }

  .workbench-heading {
    min-width: 0;
  }

  .workbench-eyebrow {
    margin-bottom: 4px;
    color: var(--accent);
    font-size: var(--fs-2xs);
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .workbench-title {
    margin: 0;
    color: var(--text);
    font-size: var(--fs-xl);
    font-weight: 700;
    line-height: 1.25;
    letter-spacing: -0.025em;
  }

  .workbench-heading .hint {
    max-width: 45rem;
    margin: 7px 0 0;
    color: var(--text-dim);
    font-size: var(--fs-base);
    line-height: 1.55;
  }

  .workbench-pulse {
    display: inline-flex;
    align-items: center;
    gap: 11px;
    flex: 0 0 auto;
    min-width: 210px;
    padding: 10px 13px;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--text-dim);
  }

  .workbench-pulse.active {
    border-color: color-mix(in srgb, var(--accent) 24%, var(--line));
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
  }

  .workbench-pulse-ring {
    width: 28px;
    height: 28px;
    flex: 0 0 auto;
    border: 2px solid var(--line-strong);
    border-radius: 50%;
  }

  .workbench-pulse.active .workbench-pulse-ring {
    border-color: color-mix(in srgb, var(--accent) 22%, transparent);
    border-top-color: var(--accent);
    animation: workbench-spin 1s linear infinite;
  }

  .workbench-pulse-copy {
    display: flex;
    min-width: 0;
    flex-direction: column;
  }

  .workbench-pulse-copy strong {
    display: block;
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 700;
    line-height: 1.5;
  }

  .workbench-pulse-copy > span {
    color: var(--text-dim);
    font-size: var(--fs-2xs);
    line-height: 1.55;
  }

  .workbench-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    flex: 0 0 auto;
    flex-wrap: wrap;
    padding: 0 30px;
    margin-bottom: 14px;
  }

  .workbench-filters {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
  }

  .workbench-toolbar-tools {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }

  .workbench-filter {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 30px;
    padding: 0 11px;
    border: 1px solid transparent;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text-dim);
    cursor: pointer;
    font: inherit;
    font-size: var(--fs-base);
  }

  .workbench-filter:hover {
    background: var(--surface-2);
    color: var(--text);
  }

  .workbench-filter.active {
    border-color: var(--line);
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow-1);
    font-weight: 600;
  }

  .workbench-filter-count {
    display: inline-grid;
    min-width: 20px;
    height: 20px;
    place-items: center;
    padding: 0 5px;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-faint);
    font-size: var(--fs-2xs);
    font-weight: 600;
  }

  .workbench-filter.active .workbench-filter-count {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    color: var(--accent);
  }

  .workbench-time-ranges {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
  }

  .workbench-time {
    min-height: 28px;
    padding: 0 var(--sp-2);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-dim);
    cursor: pointer;
    font: inherit;
    font-size: var(--fs-xs);
    white-space: nowrap;
  }

  .workbench-time:hover {
    color: var(--text);
  }

  .workbench-time.active {
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow-1);
    font-weight: 600;
  }

  .workbench-search {
    position: relative;
    display: block;
    width: min(260px, 32vw);
    font-size: var(--fs-base);
  }

  .workbench-search-icon {
    position: absolute;
    top: 50%;
    left: 10px;
    width: 14px;
    height: 14px;
    color: var(--text-faint);
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-width: 1.6;
    transform: translateY(-50%);
    pointer-events: none;
  }

  .workbench-search input {
    width: 100%;
    height: 34px;
    padding: 0 11px 0 31px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font: inherit;
  }

  .workbench-filter:focus-visible,
  .workbench-time:focus-visible,
  .workbench-group-toggle:focus-visible,
  .workbench-card:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .workbench-scroll {
    padding: 0 30px 24px;
    scrollbar-gutter: stable;
  }

  .workbench-scroll::-webkit-scrollbar {
    width: 10px;
  }

  .workbench-scroll::-webkit-scrollbar-track {
    background: transparent;
  }

  .workbench-scroll::-webkit-scrollbar-thumb {
    border: 3px solid var(--bg);
    border-radius: var(--radius-pill);
    background: color-mix(in srgb, var(--text-faint) 42%, transparent);
  }

  .workbench-error {
    margin-bottom: var(--sp-3);
  }

  .workbench-empty {
    margin: var(--sp-6) auto 0;
  }

  .workbench-group + .workbench-group {
    margin-top: 22px;
  }

  .workbench-group-head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-height: 36px;
    margin-bottom: 10px;
  }

  .workbench-group-title {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex: 0 0 auto;
    font-size: var(--fs-sm);
    font-weight: 700;
    line-height: 1.55;
  }

  .workbench-group-count {
    display: inline-grid;
    min-width: 21px;
    height: 21px;
    place-items: center;
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    font-weight: 650;
  }

  .workbench-group-summary {
    min-width: 0;
    color: var(--text-faint);
    font-size: var(--fs-xs);
    line-height: 1.55;
  }

  .workbench-group-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: 0 0 auto;
    margin-left: auto;
    padding: 3px 7px;
    border: 0;
    border-radius: var(--radius);
    background: transparent;
    color: var(--text-dim);
    cursor: pointer;
    font: inherit;
    font-size: var(--fs-xs);
  }

  .workbench-group-toggle:hover {
    background: var(--surface-2);
    color: var(--text);
  }

  .workbench-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(275px, 1fr));
    gap: 15px;
  }

  .workbench-card {
    position: relative;
    display: flex;
    min-height: 166px;
    flex-direction: column;
    overflow: hidden;
    padding: 15px 15px 13px;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow-1);
    cursor: pointer;
    font: inherit;
    text-align: left;
    transition:
      transform 160ms ease,
      border-color 160ms ease,
      box-shadow 160ms ease,
      opacity 160ms ease;
  }

  .workbench-card::before {
    position: absolute;
    top: 0;
    right: 0;
    left: 0;
    height: 3px;
    background: transparent;
    content: '';
  }

  .workbench-card:hover {
    z-index: 1;
    border-color: var(--line-strong);
    box-shadow: var(--shadow-2);
    transform: translateY(-2px);
  }

  .workbench-card--running::before {
    background: var(--accent);
  }

  .workbench-card--unread::before {
    background: var(--good);
  }

  .workbench-card--review::before {
    background: var(--warn);
  }

  .workbench-card--failed::before {
    background: var(--bad);
  }

  .workbench-card--unread {
    border-color: color-mix(in srgb, var(--good) 36%, var(--line));
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--good) 10%, var(--surface)),
      var(--surface) 58%
    );
  }

  .workbench-card--failed {
    border-color: color-mix(in srgb, var(--bad) 26%, var(--line));
  }

  .workbench-card--review {
    border-color: color-mix(in srgb, var(--warn) 30%, var(--line));
  }

  .workbench-card--done {
    opacity: 0.8;
  }

  .workbench-card--abandoned {
    opacity: 0.68;
  }

  .workbench-card--done:hover,
  .workbench-card--abandoned:hover {
    opacity: 1;
  }

  .workbench-card-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .workbench-avatar {
    display: grid;
    width: 36px;
    height: 36px;
    flex: 0 0 auto;
    place-items: center;
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--accent) 14%, var(--surface));
    color: color-mix(in srgb, var(--accent) 82%, var(--text));
    font-size: var(--fs-sm);
    font-weight: 750;
    line-height: 1;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.2);
  }

  .workbench-avatar--good {
    background: color-mix(in srgb, var(--good) 14%, var(--surface));
    color: color-mix(in srgb, var(--good) 82%, var(--text));
  }

  .workbench-avatar--warn {
    background: color-mix(in srgb, var(--warn) 14%, var(--surface));
    color: color-mix(in srgb, var(--warn) 82%, var(--text));
  }

  .workbench-avatar--review {
    background: color-mix(in srgb, var(--status-review) 14%, var(--surface));
    color: color-mix(in srgb, var(--status-review) 82%, var(--text));
  }

  .workbench-avatar--bad {
    background: color-mix(in srgb, var(--bad) 14%, var(--surface));
    color: color-mix(in srgb, var(--bad) 82%, var(--text));
  }

  .workbench-avatar--neutral {
    background: color-mix(in srgb, var(--text-dim) 12%, var(--surface));
    color: color-mix(in srgb, var(--text-dim) 76%, var(--text));
  }

  .workbench-card-person {
    min-width: 0;
  }

  .workbench-card-person strong {
    display: block;
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 700;
    line-height: 1.5;
  }

  .workbench-card-person span {
    display: block;
    color: var(--text-faint);
    font-size: var(--fs-2xs);
    line-height: 1.55;
  }

  .workbench-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
    margin-left: auto;
    color: var(--text-dim);
    font-size: var(--fs-2xs);
    line-height: 1.55;
    white-space: nowrap;
  }

  .workbench-status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--text-faint);
  }

  .workbench-card--unread .workbench-status-dot {
    background: var(--good);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--good) 13%, transparent);
  }

  .workbench-card--review .workbench-status-dot {
    background: var(--warn);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--warn) 13%, transparent);
  }

  .workbench-card--failed .workbench-status-dot {
    background: var(--bad);
  }

  .workbench-card--running .workbench-status-dot {
    width: 12px;
    height: 12px;
    border: 1.5px solid color-mix(in srgb, var(--accent) 24%, transparent);
    border-top-color: var(--accent);
    border-radius: 50%;
    background: transparent;
    animation: workbench-spin 0.85s linear infinite;
  }

  .workbench-card-title {
    display: -webkit-box;
    overflow: hidden;
    margin-top: 13px;
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: 650;
    line-height: 1.38;
    letter-spacing: -0.01em;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }

  .workbench-card-preview {
    display: block;
    margin-top: 6px;
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: 1.45;
  }

  .workbench-card--unread .workbench-card-preview {
    color: color-mix(in srgb, var(--good) 75%, var(--text));
    font-weight: 550;
  }

  .workbench-card--review .workbench-card-preview {
    color: color-mix(in srgb, var(--warn) 82%, var(--text));
    font-weight: 550;
  }

  .workbench-card--running .workbench-card-preview {
    color: var(--accent);
  }

  .workbench-card--failed .workbench-card-preview {
    color: var(--bad);
  }

  .workbench-card-foot {
    display: flex;
    align-items: center;
    gap: 9px;
    margin-top: auto;
    padding-top: 12px;
    color: var(--text-faint);
    font-size: var(--fs-2xs);
    line-height: 1.55;
  }

  .workbench-card-sep {
    opacity: 0.45;
  }

  .workbench-card-open {
    margin-left: auto;
    opacity: 0;
    transition: opacity 140ms ease;
  }

  .workbench-card:hover .workbench-card-open,
  .workbench-card:focus-visible .workbench-card-open {
    opacity: 1;
  }

  .workbench-status-badge--unread {
    color: var(--good);
  }

  .workbench-status-badge--review {
    color: var(--warn);
  }

  .workbench-status-badge--failed {
    color: var(--bad);
  }

  .workbench-status-badge--running {
    color: var(--accent);
  }

  .workbench-status-badge--done,
  .workbench-status-badge--queued {
    color: var(--text-dim);
  }

  .workbench-status-badge--abandoned {
    color: var(--text-faint);
  }

  :global(.task-workbench-workflow .detail-head .back-to-list) {
    display: inline-flex;
    margin-bottom: 0;
  }

  @keyframes workbench-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (width < 60rem) {
    .workbench-head {
      flex-wrap: wrap;
      gap: 16px;
      padding: 22px 16px 0;
    }

    .workbench-pulse {
      width: fit-content;
      margin-top: 0;
    }

    .workbench-toolbar {
      align-items: stretch;
      flex-direction: column;
      padding: 0 16px;
    }

    .workbench-toolbar-tools {
      align-items: stretch;
      flex-direction: column;
      width: 100%;
    }

    .workbench-time-ranges {
      align-self: flex-start;
    }

    .workbench-search {
      width: 100%;
    }

    .workbench-scroll {
      padding: 0 16px 24px;
    }
  }

  @media (width < 48rem) {
    .workbench-head {
      margin-bottom: 11px;
      padding-top: 15px;
    }

    .workbench-eyebrow,
    .workbench-heading .hint {
      display: none;
    }

    .workbench-pulse {
      min-width: 0;
      padding: 7px 10px;
    }

    .workbench-pulse-ring {
      width: 22px;
      height: 22px;
    }

    .workbench-pulse-copy > span {
      display: none;
    }

    .workbench-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
