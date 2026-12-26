<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import ListPane from '../components/ListPane.svelte'
import MainArea from '../components/MainArea.svelte'
import EntityId from '../components/EntityId.svelte'
import ListRow from '../components/ListRow.svelte'
  import PromptField from '../components/PromptField.svelte'
  import { clearPageActions, setPageActions } from '../lib/page-actions.ts'
  import {
    type ScheduleBusyPolicy,
    type ScheduleCreateInput,
    type ScheduleDirectoryAction,
    type ScheduleDirectoryGroupBy,
    type ScheduleDirectoryWatchStatusName,
    type ScheduleExecutorType,
    type ScheduleRecordView,
    type ScheduleResumeMode,
    type ScheduleSource,
    type ScheduleSourceKind,
    type ScheduleView,
    type ScheduleWorkDirMode,
  } from '../lib/api.ts'
  import { t, tx } from '../lib/i18n.ts'
import type { WebTextId } from '@agentdeck/i18n'
  import { agents, effectiveDefaultAgentId, loadAgents } from '../lib/stores.ts'
  import { loadWorkflows, workflowList as workflows } from '../lib/workflows.ts'
  import {
    deleteSchedule as deleteScheduleCommand,
    loadSchedules,
    previewSchedule,
    saveSchedule,
    scheduleList,
    setScheduleEnabled,
    triggerSchedule,
  } from '../lib/schedules.ts'
  import {
    go,
    goSchedCreate,
    goSchedEdit,
    openPlatformManager,
    schedForm,
    selectedIssueId,
    showToast,
  } from '../lib/view.ts'
  import { executorCandidates } from '../lib/newtask-chain.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { relativeTime } from '../lib/time.ts'
  import { paneResize } from '../lib/pane-resize.ts'
  import { focusIntent, takeFocusIntent } from '../lib/focus-intent.ts'
  import DirPicker from '../components/DirPicker.svelte'
  import DirSection from '../components/DirSection.svelte'
  import WebhookGuide from '../components/WebhookGuide.svelte'
  import {
    DEFAULT_DIRECTORY_INCLUDE_TEXT,
    DEFAULT_DIRECTORY_SETTLE_SECONDS,
    DEFAULT_TRIGGER_TASK_TEMPLATE,
    TRIGGER_SOURCE_DEFINITIONS,
    defaultTriggerTitleTemplate,
    millisecondsToSecondsInput,
    normalizeDirectoryGroupBy,
    parseDirectoryIncludeInput,
    secondsInputToMilliseconds,
    triggerTemplateVariables,
    triggerSourceDefinition,
    triggerSourceDefaults,
    triggerTaskPlaceholderKey,
    triggerTaskTemplateToUi,
    triggerTitleTemplateFromUi,
    triggerTitleTemplateToUi,
    triggerTitleVariables,
  } from '../lib/trigger-source-definitions.ts'
  import {
    defaultScheduleForm,
    isWorkdays,
    scheduleCronToForm,
    scheduleFormToCron,
    type ScheduleForm,
    type ScheduleFreq,
  } from '../lib/schedule-cron.ts'
  // cronstrue：自定义 cron 的人话翻译（2026-11 使用者拍板用业界标准库）。
  // locale 必须显式 import 注册（`cronstrue/i18n` 聚合版带全语言 300KB，这里只带中文 10KB）。
  import cronstrue from 'cronstrue'
  import 'cronstrue/locales/zh_CN.js'

  const ALL_DIRECTORY_ACTIONS: ScheduleDirectoryAction[] = ['added', 'changed', 'removed']
  const DIRECTORY_ACTION_OPTIONS: readonly {
    key: ScheduleDirectoryAction
    labelKey: WebTextId
  }[] = [
    { key: 'added', labelKey: 'schedules.directoryActionAdded' },
    { key: 'changed', labelKey: 'schedules.directoryActionChanged' },
    { key: 'removed', labelKey: 'schedules.directoryActionRemoved' },
  ]
  const DIRECTORY_WATCH_STATUS_KEYS: Record<
    ScheduleDirectoryWatchStatusName,
    WebTextId
  > = {
    starting: 'schedules.directoryWatchStarting',
    watching: 'schedules.directoryWatchWatching',
    settling: 'schedules.directoryWatchSettling',
    error: 'schedules.directoryWatchError',
    'root-missing': 'schedules.directoryWatchRootMissing',
    unsupported: 'schedules.directoryWatchUnsupported',
    stopped: 'schedules.directoryWatchStopped',
  }

  /**
   * 定时任务（2026-11，使用者立项）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 到点的任务生成器
   * ══════════════════════════════════════════════════════════════════
   *
   * · 左栏：列表（启用开关 / 人话调度 / 下次触发 / 最近一次状态）；
   * · 右栏：新建/编辑表单（**表单式调度**——频率 + 时间点，cron 是内部表示，
   *   高级折叠直接写 cron）或详情（摘要 + 触发记录表）。
   *
   * 触发的任务是**普通任务**（执行 → 审核 → 动作 全走既有链路），在「任务」页
   * 查看；这里的「触发记录」只是索引，每条「查看」跳任务页那次 run。
   *
   * 模板变量（{{date}} 等）在触发时由 daemon 算好填入，缺值替换成空——
   * 判据与 D33 同款（变量只给内容、不给标题）。
   */

  // ── 列表 ──
  let selectedId: string | null = null
  $: list = $scheduleList.data
  $: if (selectedId && !list.some((schedule) => schedule.id === selectedId)) selectedId = null
  $: if ($focusIntent?.page === 'triggers') {
    const wanted = $focusIntent.id
    if (list.some((schedule) => schedule.id === wanted)) {
      selectedId = wanted
      if ($schedForm !== null) schedForm.set(null)
      takeFocusIntent('triggers')
    }
  }

  // ── 表单 ──
  // ★ 2026-11：「在不在表单、编辑谁」在**全局 store**（$schedForm）——
  //   使用者报"没点取消切到其他页面，切回来新建任务消失了"。表单状态放组件里
  //   一卸载就丢；放全局 store 里切走切回（点侧栏回来）都在（地址方案挡不住
  //   侧栏导航覆盖 hash，见 view.ts schedForm 的说明）。字段内容仍是组件状态
  //   （切走丢，与任务页表单同款行为），表单本体不丢。
  let formName = ''
  let formEnabled = true
  let form: ScheduleForm = defaultScheduleForm()
  let formTaskText = ''
  let formContinueTaskText = ''
  let formAgentId = ''
  /** ★ D384：由 `formAgentId`（复合串）派生——真正发给接口的是这两个。 */
  let formExecutorType: ScheduleExecutorType = 'agent'
  let formExecutorId = ''
  let formError = ''
  let formErrorDraftKey = ''
  let busy = false
  // 2026-11：工作目录（可选，与「新建任务」同款控件）+ 触发方式（fresh/resume）
  // 2026-11（"分"不见了那次的配套）：form.time 是 "HH:MM"；这里拆/合两端。
  // 边界收敛（0-23/0-59、非数回退当前值）写在写回处，别让坏值进 cron。
  function timeHour(t: string): number {
    return Number((t ?? '09:00').split(':')[0] ?? '0')
  }
  function timeMinute(t: string): number {
    return Number((t ?? '09:00').split(':')[1] ?? '0')
  }
  function setTimePart(part: 'h' | 'm', raw: string): void {
    const h = timeHour(form.time)
    const m = timeMinute(form.time)
    const n = Number(raw)
    if (part === 'h') {
      const v = Number.isFinite(n) ? Math.min(23, Math.max(0, Math.trunc(n))) : h
      form.time = `${String(v).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    } else {
      const v = Number.isFinite(n) ? Math.min(59, Math.max(0, Math.trunc(n))) : m
      form.time = `${String(h).padStart(2, '0')}:${String(v).padStart(2, '0')}`
    }
  }
  let formWorkDir = ''
  let formWorkDirMode: ScheduleWorkDirMode = 'auto'
  let formWorkDirModeTouched = false
  let formResume: ScheduleResumeMode = 'fresh'
  let formSourceKind: ScheduleSourceKind = 'schedule'
  let formCollectorEnabled = false
  let formDirectoryRoot = ''
  let formDirectoryInclude = DEFAULT_DIRECTORY_INCLUDE_TEXT
  let formDirectoryActions: ScheduleDirectoryAction[] = [...ALL_DIRECTORY_ACTIONS]
  let formDirectoryGroupBy: ScheduleDirectoryGroupBy = 'top-subdirectory'
  let formDirectorySettleSeconds = DEFAULT_DIRECTORY_SETTLE_SECONDS
  let formWebhookEventHeader = 'x-event-type'
  let formWebhookDeliveryHeader = 'x-delivery-id'
  let formWebhookSignatureHeader = 'x-hub-signature-256'
  let formWebhookSecretEnv = ''
  let formScriptCommand = ''
  let formScriptArgs = ''
  let formScriptTimeoutMs = 30_000
  let formScriptCwd = ''
  let formTitleTemplate = ''
  let formTitleCustom = false
  let formWhenBusy: ScheduleBusyPolicy = 'skip'
  let formSourceDraft = ''
  let advancedOpen = false

  function titleDefaultUi(
    kind: ScheduleSourceKind,
    groupBy: ScheduleDirectoryGroupBy,
    resumeMode: ScheduleResumeMode,
  ): string {
    return triggerTitleTemplateToUi(
      defaultTriggerTitleTemplate({ kind, groupBy, resumeMode }),
    )
  }

  function onTitleTemplateInput(value: string): void {
    const custom = value.trim() !== ''
    formTitleCustom = custom
    formTitleTemplate = custom ? value : ''
  }

  function setWorkDirMode(mode: ScheduleWorkDirMode): void {
    formWorkDirModeTouched = true
    formWorkDirMode = mode
  }

  $: sourceDefinition = triggerSourceDefinition(formSourceKind)
  $: templateVars = triggerTemplateVariables(
    formSourceKind,
    formSourceKind === 'schedule' && formCollectorEnabled,
  ).map((variable) => ({
    label: varLabel(variable.name),
    title: variable.hint,
  }))
  $: taskPlaceholderKey = triggerTaskPlaceholderKey(
    formSourceKind,
    formSourceKind === 'schedule' && formCollectorEnabled,
  )
  $: titleVars = triggerTitleVariables(formSourceKind, formDirectoryGroupBy).map((name) =>
    titleVarLabel(name),
  )
  $: titleDefaultPreview = titleDefaultUi(formSourceKind, formDirectoryGroupBy, formResume)
  $: formWorkDirDraft = formWorkDirMode === 'fixed' ? formWorkDir.trim() : ''

  $: formSourceDraft = JSON.stringify([
    formSourceKind,
    formWorkDirMode,
    formSourceKind === 'schedule' && formCollectorEnabled,
    formSourceKind === 'directory' ? formDirectoryRoot : '',
    formSourceKind === 'directory' ? formDirectoryInclude : '',
    formSourceKind === 'directory' ? formDirectoryActions.join(',') : '',
    formSourceKind === 'directory' ? normalizeDirectoryGroupBy(formDirectoryGroupBy) : '',
    formSourceKind === 'directory' ? formDirectorySettleSeconds : '',
    formSourceKind === 'webhook' ? formWebhookEventHeader : '',
    formSourceKind === 'webhook' ? formWebhookDeliveryHeader : '',
    formSourceKind === 'webhook' ? formWebhookSignatureHeader : '',
    formSourceKind === 'webhook' ? formWebhookSecretEnv : '',
    formSourceKind === 'schedule' && formCollectorEnabled ? formScriptCommand : '',
    formSourceKind === 'schedule' && formCollectorEnabled ? formScriptArgs : '',
    formSourceKind === 'schedule' && formCollectorEnabled ? formScriptTimeoutMs : '',
    formSourceKind === 'schedule' && formCollectorEnabled ? formScriptCwd : '',
    formTitleCustom ? triggerTitleTemplateFromUi(formTitleTemplate.trim()) : null,
    formWhenBusy,
  ])
  $: formDraftKey = JSON.stringify([
    formName,
    formEnabled,
    form,
    formTaskText,
    formContinueTaskText,
    formAgentId,
    formResume,
    formWorkDirMode,
    formWorkDir,
    formSourceDraft,
  ])
  $: if (formDraftKey !== formErrorDraftKey) {
    formError = ''
    formErrorDraftKey = ''
  }

  function setFormError(message: string): void {
    formErrorDraftKey = formDraftKey
    formError = message
  }

  let dirPickerOpen = false
  let directoryPickerOpen = false
  // 结果区「下次」行：daemon 用 croner 算（debounce），表单任何调度变化都重算
  let previewNext: number | null = null
  let previewError = ''
  let previewTimer: ReturnType<typeof setTimeout> | null = null

  onMount(() => {
    void Promise.all([loadSchedules(), loadAgents(), loadWorkflows()])
  })

  /*
   * 执行者候选（与 NewTaskForm 同一套判据：`role === 'executor'`）。
   *
   * ⚠️ 2026-11（S3）：这里原来还支持"挂一个智能体组"（`formSource === 'group'` +
   *   `formGroupId` + `groupExecutor`）。组退场 ⇒ 定时任务只能选一个具体 agent。
   */
  $: executorAgents = executorCandidates($agents)
  /*
   * ★★ D384：执行者也可以是**一条编排**（触发时起一次编排运行）。
   *
   * `formAgentId` 这个变量名没改（改它会牵动 isFormDirty / savedSignature / 打开编辑
   * 的每一处），但值现在是**复合串**：`a:<智能体 id>` / `w:<编排 id>`。
   * 派生出的两个值才是真正要发出去的（`executorType` + `executorId`）。
   */
  $: formExecutorType = (formAgentId.startsWith('w:') ? 'workflow' : 'agent') satisfies ScheduleExecutorType
  $: formExecutorId = formAgentId.startsWith('a:') || formAgentId.startsWith('w:') ? formAgentId.slice(2) : formAgentId
  $: executor =
    formExecutorType === 'workflow'
      ? ($workflows.find((w) => w.id === formExecutorId) ?? null)
      : (executorAgents.find((a) => a.id === formExecutorId) ?? null)
  $: executorName = executor?.name ?? null
  /** 摘要那一行说"执行者"还是"编排"（两件事的下一步不一样：编排里还有几步）。 */
  $: executorIsWorkflow = executor !== null && formExecutorType === 'workflow'
  $: enabledCount = list.filter((s) => s.enabled).length

  /*
   * 右栏（D138 起走标准控件 `MainArea`）：这几个派生值就是"右栏现在该画什么"的全部判断。
   *
   * ⚠️ `detailOpen` 同时决定 `.split-layout` 的 `with-detail`——窄屏（≤72rem）时有这个类
   *    才显示右栏、藏掉列表；反过来（没选中、也没开表单）时必须**没有**它，否则一进这
   *    一页列表就是空的、还没有回去的路（D133 在编排页修过的同款缺陷）。
   */
  $: selected = list.find((x) => x.id === selectedId) ?? null
  $: detailOpen = $schedForm !== null || selected !== null
  // 只有「选中了某条、且不在表单里」时栏头才有副题；否则不传 sub，栏头不多一行空白。
  $: showSub = selected !== null && $schedForm === null
  $: detailTitle = $schedForm
    ? $t($schedForm.mode === 'create' ? 'schedules.createTitle' : 'schedules.updateTitle')
    : (selected?.name ?? '')

  /** 回列表：清掉选中与表单（窄屏「← 返回」与「取消」都走它）。 */
  function closeDetail(): void {
    selectedId = null
    closeForm()
  }
  /*
   * 搜索（D136）：栏头带的搜索框按**名字**过滤。
   * ⚠️ 只按名字、不按 cron 人话：那一栏是"时间规则"，人搜它的时候多半在找
   *    "那个每天跑的"，而他记得住的是名字。`emptyFiltered` 与 `empty` 分开说
   *    （有东西但没搜到 vs 真的一条都没有）由 ListPane 负责。
   */
  let filter = ''
  $: visible = list.filter((s) => s.name.toLowerCase().includes(filter.trim().toLowerCase()))

  // ── 新建 / 编辑 ──
  // ── 顶栏动作（与智能体/聊天/任务同款：主操作在顶栏 page-actions，
  //    不在列表头自插按钮——那条「主操作放顶栏」是明规则（写进 `docs/design/ui-style.md`；
  //    ⚠️ D333：它当年的样板页沉淀页已退场，规则本身还在，别拿"那一页没了"当理由破例）；
  //    2026-11 使用者点名：「新建定时任务」按钮与其它页完全不一样）
  //    label 复用 createTitle（与 agents 同一个做法：按钮 = 它打开的面板标题，
  //    同一句话只有一个出处）
  $: setPageActions('triggers', [
    // 「AI 生成…」统一交给平台管理者；目标只决定入口预选和提示，不单独起生成器。
    {
      id: 'ai',
      label: $t('schedules.aiDraftAction'),
      kind: 'ghost',
      onActivate: () => {
        openPlatformManager('trigger')
      },
    },
    {
      id: 'new',
      label: $t('schedules.createTitle'),
      kind: 'primary',
      icon: 'plus',
      // 表单开着时禁点（与智能体页 creating 同款）
      disabled: $schedForm !== null,
      onActivate: openCreate,
    },
  ])
  onDestroy(() => clearPageActions('triggers'))

  // ── 新建 / 编辑 ──
  // 按钮只负责改地址；字段填充统一在 hydrateForm（$schedForm 变化时跑）。
  function openCreate(): void {
    selectedId = null
    goSchedCreate()
  }

  function openEdit(s: ScheduleView): void {
    selectedId = null
    goSchedEdit(s.id)
  }

  function closeForm(): void {
    schedForm.set(null)
  }

  /**
   * ★ 表单字段从 $schedForm 初始化（2026-11，地址驱动之后挂载/返回都要它）。
   *
   * ⚠️ `hydratedFor` 防重复：编辑回填只做一次（列表后续刷新不能把用户正在填的
   *    内容重置掉）。create 一次标死；edit 若 list 里还没数据（切回来 load 未回）
   *    不标记，等 list 到了再填。
   */
  let hydratedFor: string | null = null
  /**
   * ★ D251：**草稿有没有改动**——与智能体编辑页同一条规矩：没改动时「保存 / 保存并触发」
   *   置灰（点了也不会有事发生，那是假按钮）。
   *
   * 判据不是"进页面时拍一份签名再比"，而是**跟库里的那一份比**：
   *   · 编辑态：与 `list` 里存着的那条（名字 / cron→表单 / 任务正文 / 执行者 / 启动方式 /
   *     工作目录）逐项比；
   *   · 新建态：名字非空就算"可保存"（其余字段都有默认值，与原来那条校验同源）。
   *
   * ⚠️⚠️ 为什么不是"快照"：本组件是 legacy 反应式，`$:` 只认**语句里静态出现的变量名**。
   *   写成 `$: dirty = sign() !== base`，`sign()` 里读的那些字段编译器看不见 ⇒ 这一句
   *   只在初始化时算一次，之后怎么改都不变（"保存永远灰着"）。第一版就是这么写的，
   *   探针量到 `改了之后可用:false` 当场逮住。所以这里把签名的计算**摊成一句 `$:`**，
   *   让字段名直接出现在语句里（同一个坑在智能体编辑页的 `dirty` 上也踩过）。
   */
  /** 库里那条的签名（只在编辑态有意义）：与上面 `sig` 同一组字段、同一个顺序。 */
  function savedSignature(s: ScheduleView): string {
    const collector =
      s.source?.kind === 'schedule' ? (s.source.collector ?? null) : null
    const directory = s.source?.kind === 'directory' ? s.source : null
    const webhook = s.source?.kind === 'webhook' ? s.source : null
    const workDirMode = workDirModeForEdit(s.workDirMode, s.workDir, s.sourceKind)
    const workDir = workDirMode === 'fixed' ? (s.workDir?.trim() ?? '') : ''
    const titleTemplate = s.titleTemplate?.trim() ? s.titleTemplate.trim() : null
    const sourceSig = JSON.stringify([
      s.sourceKind,
      workDirMode,
      collector !== null,
      directory?.root ?? '',
      directory?.include.join('\n') ?? '',
      directory
        ? ALL_DIRECTORY_ACTIONS.filter(
            (action) => directory.actions?.includes(action) ?? true,
          ).join(',')
        : '',
      directory ? normalizeDirectoryGroupBy(directory.groupBy) : '',
      directory ? millisecondsToSecondsInput(directory.settleMs) : '',
      webhook?.eventHeader ?? '',
      webhook?.deliveryHeader ?? '',
      webhook?.signatureHeader ?? '',
      webhook?.secretEnv ?? '',
      collector?.command ?? '',
      collector?.args.join('\n') ?? '',
      collector?.timeoutMs ?? '',
      collector?.cwd ?? '',
      titleTemplate,
      s.whenBusy ?? triggerSourceDefaults(s.sourceKind, collector !== null).whenBusy,
    ])
    return JSON.stringify([
      s.name,
      s.enabled,
      scheduleCronToForm(s.source?.kind === 'schedule' ? s.source.cron : s.cron),
      triggerTaskTemplateToUi(s.taskText),
      s.continueTaskText ?? '',
      `${s.executorType === 'workflow' ? 'w:' : 'a:'}${s.executorId}`,
      s.resumeMode,
      workDir,
      sourceSig,
    ])
  }

  /**
   * **草稿有没有改动**（保存按钮置灰的判据，D251）。
   *
   * ⚠️⚠️ 写成**接收参数的纯函数**，在模板里显式把依赖传进去——不要写成 `$: formDirty = …`。
   *   踩了两次、两次都是同一个根因：legacy 反应式只认**语句里静态出现的变量名**，而
   *   `$: formDirty = (() => { …读 formName… })()` 这种把字段读在函数体里的写法，编译器
   *   一个依赖都看不见 ⇒ 这一句只在初始化时算一次（回填之后还是 `true`，保存永远不灰）。
   *   实测：两个签名逐字相同、`formDirty` 仍是 `true`（探针把两个签名都打出来比对过）。
   *   智能体编辑页的 `dirty` 用的是同一条处置（`isDirty(draft, agent, memRows)` 传参）。
   */
  function isFormDirty(
    name: string,
    enabled: boolean,
    formNow: ScheduleForm,
    taskText: string,
    continueTaskText: string,
    agentId: string,
    resume: string,
    workDir: string,
    sourceDraft: string,
    sf: typeof $schedForm,
    row: ScheduleView | null,
  ): boolean {
    if (sf === null) return false
    const sig = JSON.stringify([
      name,
      enabled,
      formNow,
      triggerTaskTemplateToUi(taskText),
      continueTaskText,
      agentId,
      resume,
      workDir,
      sourceDraft,
    ])
    if (sf.mode === 'create') return name.trim() !== ''
    return row !== null && sig !== savedSignature(row)
  }

  function workDirModeForEdit(
    mode: ScheduleWorkDirMode | undefined,
    workDir: string | null | undefined,
    sourceKind: ScheduleSourceKind,
  ): ScheduleWorkDirMode {
    if (sourceKind === 'directory' && mode === 'trigger-directory') return 'trigger-directory'
    if (mode === 'auto') return 'auto'
    if (mode === 'fixed') return 'fixed'
    return (workDir ?? '').trim() !== '' ? 'fixed' : 'auto'
  }

  /** 编辑态正在编辑的那条（`selected` 在表单态是 null——`openEdit()` 会清掉它）。 */
  $: editRow =
    $schedForm !== null && $schedForm.mode === 'edit'
      ? (list.find((x) => x.id === ($schedForm as { id: string }).id) ?? null)
      : null
  function resetFormFields(): void {
    const defaults = triggerSourceDefaults('schedule')
    formName = ''
    formEnabled = true
    form = defaultScheduleForm()
    formTaskText = ''
    formContinueTaskText = ''
    formAgentId = `a:${$effectiveDefaultAgentId ?? executorAgents[0]?.id ?? ''}`
    formWorkDir = ''
    formWorkDirMode = 'auto'
    formWorkDirModeTouched = false
    formResume = defaults.resumeMode
    formSourceKind = 'schedule'
    formCollectorEnabled = false
    formDirectoryRoot = ''
    formDirectoryInclude = DEFAULT_DIRECTORY_INCLUDE_TEXT
    formDirectoryActions = [...ALL_DIRECTORY_ACTIONS]
    formDirectoryGroupBy = 'top-subdirectory'
    formDirectorySettleSeconds = DEFAULT_DIRECTORY_SETTLE_SECONDS
    formWebhookEventHeader = 'x-event-type'
    formWebhookDeliveryHeader = 'x-delivery-id'
    formWebhookSignatureHeader = 'x-hub-signature-256'
    formWebhookSecretEnv = ''
    formScriptCommand = ''
    formScriptArgs = ''
    formScriptTimeoutMs = 30_000
    formScriptCwd = ''
    formTitleCustom = false
    formTitleTemplate = ''
    formWhenBusy = defaults.whenBusy
    advancedOpen = false
    formError = ''
    formErrorDraftKey = ''
  }
  function fillEditFields(s: ScheduleView): void {
    formName = s.name
    formEnabled = s.enabled
    const source = s.source ?? { kind: 'schedule' as const, cron: s.cron, collector: null }
    const collector = source.kind === 'schedule' ? (source.collector ?? null) : null
    const sourceDefaults = triggerSourceDefaults(source.kind, collector !== null)
    formSourceKind = source.kind
    formCollectorEnabled = collector !== null
    form = scheduleCronToForm(source.kind === 'schedule' ? source.cron : s.cron)
    formTaskText = triggerTaskTemplateToUi(s.taskText)
    formContinueTaskText = s.continueTaskText ?? ''
    formAgentId = `${s.executorType === 'workflow' ? 'w:' : 'a:'}${s.executorId}`
    formWorkDir = s.workDir ?? ''
    formWorkDirMode = workDirModeForEdit(s.workDirMode, s.workDir, source.kind)
    formWorkDirModeTouched = true
    formResume = s.resumeMode === 'resume' ? 'resume' : 'fresh'
    formDirectoryRoot = source.kind === 'directory' ? source.root : ''
    formDirectoryInclude =
      source.kind === 'directory'
        ? source.include.join('\n')
        : DEFAULT_DIRECTORY_INCLUDE_TEXT
    formDirectoryActions =
      source.kind === 'directory'
        ? ALL_DIRECTORY_ACTIONS.filter((action) => source.actions?.includes(action) ?? true)
        : [...ALL_DIRECTORY_ACTIONS]
    formDirectoryGroupBy =
      source.kind === 'directory'
        ? normalizeDirectoryGroupBy(source.groupBy)
        : 'top-subdirectory'
    formDirectorySettleSeconds =
      source.kind === 'directory'
        ? millisecondsToSecondsInput(source.settleMs)
        : DEFAULT_DIRECTORY_SETTLE_SECONDS
    formWebhookEventHeader = source.kind === 'webhook' ? source.eventHeader : 'x-event-type'
    formWebhookDeliveryHeader = source.kind === 'webhook' ? source.deliveryHeader : 'x-delivery-id'
    formWebhookSignatureHeader = source.kind === 'webhook' ? source.signatureHeader : 'x-hub-signature-256'
    formWebhookSecretEnv = source.kind === 'webhook' ? (source.secretEnv ?? '') : ''
    formScriptCommand = collector?.command ?? ''
    formScriptArgs = collector?.args.join('\n') ?? ''
    formScriptTimeoutMs = collector?.timeoutMs ?? 30_000
    formScriptCwd = collector?.cwd ?? ''
    const customTitle = s.titleTemplate?.trim() ?? ''
    formTitleCustom = customTitle !== ''
    formTitleTemplate = customTitle !== '' ? triggerTitleTemplateToUi(customTitle) : ''
    formWhenBusy = s.whenBusy ?? sourceDefaults.whenBusy
    const directoryActions =
      source.kind === 'directory'
        ? ALL_DIRECTORY_ACTIONS.filter((action) => source.actions?.includes(action) ?? true)
        : []
    advancedOpen =
      collector !== null ||
      formResume === 'resume' ||
      customTitle !== '' ||
      (s.continueTaskText?.trim() ?? '') !== '' ||
      formWhenBusy !== sourceDefaults.whenBusy ||
      (source.kind === 'directory' &&
        (source.include.join('\n').trim() !== DEFAULT_DIRECTORY_INCLUDE_TEXT.trim() ||
          directoryActions.join(',') !== ALL_DIRECTORY_ACTIONS.join(',') ||
          normalizeDirectoryGroupBy(source.groupBy) !== 'top-subdirectory' ||
          millisecondsToSecondsInput(source.settleMs) !== DEFAULT_DIRECTORY_SETTLE_SECONDS)) ||
      (source.kind === 'webhook' &&
        (source.eventHeader !== 'x-event-type' ||
          source.deliveryHeader !== 'x-delivery-id' ||
          source.signatureHeader !== 'x-hub-signature-256' ||
          (source.secretEnv ?? '').trim() !== ''))
  }

  function setSourceKind(kind: ScheduleSourceKind): void {
    const previous = triggerSourceDefaults(formSourceKind, formCollectorEnabled)
    const next = triggerSourceDefaults(kind, kind === 'schedule' && formCollectorEnabled)
    if (formWhenBusy === previous.whenBusy) formWhenBusy = next.whenBusy
    if (formResume === previous.resumeMode) formResume = next.resumeMode
    if (kind === 'directory') {
      if (!formWorkDirModeTouched) formWorkDirMode = 'trigger-directory'
    } else if (formWorkDirMode === 'trigger-directory') {
      formWorkDirMode = formWorkDir.trim() === '' ? 'auto' : 'fixed'
    }
    formSourceKind = kind
  }

  function setCollectorEnabled(enabled: boolean): void {
    const previous = triggerSourceDefaults('schedule', formCollectorEnabled)
    const next = triggerSourceDefaults('schedule', enabled)
    if (formWhenBusy === previous.whenBusy) formWhenBusy = next.whenBusy
    if (formResume === previous.resumeMode) formResume = next.resumeMode
    formCollectorEnabled = enabled
    if (enabled) advancedOpen = true
  }

  function toggleDirectoryAction(action: ScheduleDirectoryAction): void {
    if (formDirectoryActions.includes(action)) {
      if (formDirectoryActions.length === 1) return
      formDirectoryActions = formDirectoryActions.filter((item) => item !== action)
      return
    }
    formDirectoryActions = ALL_DIRECTORY_ACTIONS.filter(
      (item) => item === action || formDirectoryActions.includes(item),
    )
  }

  function buildSource(): ScheduleSource {
    const cron = scheduleFormToCron(form)
    if (formSourceKind === 'directory') {
      return {
        kind: 'directory',
        root: formDirectoryRoot.trim(),
        include: parseDirectoryIncludeInput(formDirectoryInclude),
        actions: [...formDirectoryActions],
        groupBy: normalizeDirectoryGroupBy(formDirectoryGroupBy),
        settleMs: secondsInputToMilliseconds(
          Number(formDirectorySettleSeconds),
          0,
          DEFAULT_DIRECTORY_SETTLE_SECONDS,
        ),
      }
    }
    if (formSourceKind === 'webhook') {
      return {
        kind: 'webhook',
        eventHeader: formWebhookEventHeader.trim() || 'x-event-type',
        deliveryHeader: formWebhookDeliveryHeader.trim() || 'x-delivery-id',
        signatureHeader: formWebhookSignatureHeader.trim() || 'x-hub-signature-256',
        secretEnv: formWebhookSecretEnv.trim() || null,
      }
    }
    return {
      kind: 'schedule',
      cron,
      collector: formCollectorEnabled
        ? {
            command: formScriptCommand.trim(),
            args: formScriptArgs
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line !== ''),
            timeoutMs: Math.max(1000, Math.trunc(Number(formScriptTimeoutMs) || 30_000)),
            cwd: formScriptCwd.trim() || null,
          }
        : null,
    }
  }
  // ⚠️ Svelte 5 的 `$:` 块里**不许 `return`**（编译器把它当语句段，不是函数体），
  //    这里用 if/else 把分支写开（2026-11 踩过一次 js_parse_error）
  $: if ($schedForm) {
    const key = $schedForm.mode === 'create' ? 'create' : `edit:${$schedForm.id}`
    if (key !== hydratedFor) {
      resetFormFields()
      if ($schedForm.mode === 'create') {
        hydratedFor = key
      } else {
        const s = list.find((x) => x.id === $schedForm.id)
        if (s) {
          fillEditFields(s)
          hydratedFor = key
        }
        // 列表还没回填（切回来 load 未回）：不标记，list 到了再填
      }
    }
  }

  async function save(saveAndTrigger = false): Promise<void> {
    if (busy) return
    formError = ''
    formErrorDraftKey = ''
    if (formName.trim() === '') {
      setFormError(tx('schedules.nameLabel') + '…' + tx('schedules.required'))
      return
    }
    if (!formExecutorId) {
      setFormError(tx('schedules.executorLabel') + '…' + tx('schedules.required'))
      return
    }
    if (formWorkDirMode === 'fixed' && formWorkDir.trim() === '') {
      setFormError(tx('schedules.workDirModeFixed') + '…' + tx('schedules.required'))
      return
    }
    const source = buildSource()
    if (source.kind === 'directory' && source.root === '') {
      setFormError(tx('schedules.directoryRoot') + '…' + tx('schedules.required'))
      return
    }
    if (source.kind === 'directory' && source.actions.length === 0) {
      setFormError(tx('schedules.directoryActions') + '…' + tx('schedules.required'))
      return
    }
    if (source.kind === 'schedule' && source.collector && source.collector.command === '') {
      advancedOpen = true
      setFormError(tx('schedules.scriptCommand') + '…' + tx('schedules.required'))
      return
    }
    const executorType = formExecutorType
    const executorId = formExecutorId
    const workDirMode: ScheduleWorkDirMode =
      source.kind !== 'directory' && formWorkDirMode === 'trigger-directory'
        ? formWorkDir.trim() === ''
          ? 'auto'
          : 'fixed'
        : formWorkDirMode
    const workDir = workDirMode === 'fixed' ? (formWorkDir.trim() || null) : null
    const resumeMode: ScheduleResumeMode = formResume
    const customTitle = formTitleTemplate.trim()
    busy = true
    try {
      const input: ScheduleCreateInput = {
        name: formName.trim(),
        cron: source.kind === 'schedule' ? source.cron : '',
        source,
        enabled: formEnabled,
        whenBusy: formWhenBusy,
        titleTemplate:
          formTitleCustom && customTitle !== ''
            ? triggerTitleTemplateFromUi(customTitle)
            : null,
        executorType,
        executorId,
        taskText:
          formTaskText.trim() === '' ? DEFAULT_TRIGGER_TASK_TEMPLATE : formTaskText.trim(),
        continueTaskText:
          formContinueTaskText.trim() === '' ? null : formContinueTaskText.trim(),
        workDir,
        workDirMode,
        resumeMode,
      }
      const editing = $schedForm?.mode === 'edit'
      const result = await saveSchedule(
        editing
          ? { kind: 'update', id: $schedForm.id, input, trigger: saveAndTrigger }
          : { kind: 'create', input, trigger: saveAndTrigger },
      )
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      if (!editing) selectedId = result.value.schedule.id
      const savedToast = tx(
        result.value.triggered
          ? 'schedules.savedAndTriggeredToast'
          : editing
            ? 'schedules.updatedToast'
            : 'schedules.createdToast',
      )
      showToast(result.warning === null ? savedToast : `${savedToast}; ${result.warning}`)
      closeForm()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      busy = false
    }
  }

  async function toggleEnabled(s: ScheduleView): Promise<void> {
    const result = await setScheduleEnabled(s.id, !s.enabled)
    if (!result.ok) showToast(result.error)
    else if (result.warning !== null) showToast(result.warning)
  }

  async function deleteSchedule(s: ScheduleView): Promise<void> {
    if (
      !(await askConfirm({
        title: tx('schedules.delete'),
        message: tx('schedules.confirmDelete') + '：' + s.name,
        confirmLabel: tx('schedules.delete'),
        danger: true,
      }))
    )
      return
    const result = await deleteScheduleCommand(s.id)
    if (!result.ok) {
      showToast(result.error)
      return
    }
    /*
     * ★ D251：**从编辑表单里删掉它之后要把表单收起来**——那条东西已经不存在了，
     * 表单再开着就是在编辑一条"查无此条"的记录（`editRow` 会变 null，删除按钮消失，
     * 但字段还在，看着像还能保存）。详情态删（`selectedId === s.id`）同样要清。
     */
    if ($schedForm !== null && $schedForm.mode === 'edit' && $schedForm.id === s.id) {
      schedForm.set(null)
    }
    if (selectedId === s.id) selectedId = null
    showToast(
      result.warning === null
        ? tx('schedules.deletedToast')
        : `${tx('schedules.deletedToast')}; ${result.warning}`,
    )
  }

  async function triggerNow(s: ScheduleView): Promise<void> {
    const result = await triggerSchedule(s.id)
    if (!result.ok) showToast(result.error)
    else
      showToast(
        result.warning === null
          ? tx(
              s.sourceKind === 'directory'
                ? 'schedules.checkedToast'
                : 'schedules.triggeredToast',
            )
          : `${tx(
              s.sourceKind === 'directory'
                ? 'schedules.checkedToast'
                : 'schedules.triggeredToast',
            )}; ${result.warning}`,
      )
  }

  function directoryWatchBadgeClass(state: ScheduleDirectoryWatchStatusName): string {
    if (state === 'watching') return 'done'
    if (state === 'starting' || state === 'settling') return 'blocked'
    if (state === 'stopped') return 'cancelled'
    return 'bad'
  }

  // 触发记录 → 任务页那次 run
  function viewRun(record: ScheduleRecordView): void {
    if (!record.issueId) return
    selectedIssueId.set(record.issueId)
    go('tasks')
  }

  function recordStatusKey(
    status: ScheduleRecordView['status'],
  ):
    | 'schedules.statusTriggered'
    | 'schedules.statusQueued'
    | 'schedules.statusSkipped'
    | 'schedules.statusIgnored'
    | 'schedules.statusFailed' {
    return status === 'triggered'
      ? 'schedules.statusTriggered'
      : status === 'queued'
        ? 'schedules.statusQueued'
      : status === 'skipped'
        ? 'schedules.statusSkipped'
        : status === 'ignored'
          ? 'schedules.statusIgnored'
        : 'schedules.statusFailed'
  }

  function recordResult(record: ScheduleRecordView): string {
    if (record.status === 'triggered') return tx('schedules.recordTriggered')
    if (record.status === 'queued') return tx('schedules.recordQueued')
    if (record.status === 'skipped') return tx('schedules.recordSkipped')
    if (record.status === 'ignored') return tx('schedules.recordIgnored')
    return tx('schedules.recordFailed', { note: record.note ?? '?' })
  }

  function secondsText(ms: number): string {
    const seconds = Math.max(0, ms) / 1000
    return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
  }

  function recordTraceParts(record: ScheduleRecordView): string[] {
    const trace = record.trace
    if (trace === undefined) return []
    const parts: string[] = []
    if (trace.detectedAt !== undefined) parts.push(tx('schedules.traceDetected'))
    if (trace.stableAt !== undefined) {
      parts.push(
        tx('schedules.traceStable', {
          seconds: secondsText(trace.stabilityWaitMs ?? 0),
        }),
      )
    }
    if (trace.listener === 'filesystem') parts.push(tx('schedules.traceListener'))
    if (trace.scanDurationMs !== undefined) {
      parts.push(tx('schedules.traceScan', { ms: String(Math.round(trace.scanDurationMs)) }))
    }
    if (trace.dedupe === 'accepted') parts.push(tx('schedules.traceAccepted'))
    if (trace.dedupe === 'duplicate-pending') {
      parts.push(tx('schedules.traceDuplicatePending'))
    }
    if (trace.dedupe === 'duplicate-processed') {
      parts.push(tx('schedules.traceDuplicateProcessed'))
    }
    if (trace.attempt !== undefined) {
      parts.push(tx('schedules.traceAttempt', { n: String(trace.attempt) }))
    }
    if (trace.dispatchDurationMs !== undefined) {
      parts.push(
        tx('schedules.traceDispatch', {
          ms: String(Math.round(trace.dispatchDurationMs)),
        }),
      )
    }
    return parts
  }

  // 预设五档：每天 / 每周 / 每月 / 间隔 / 自定义（2026-11 v8 定型——
  // 「工作日」并入「每周」做一键快捷，不再单独占一档，避免与每周多选重复）
  const FREQS: Array<{ key: ScheduleFreq; label: WebTextId }> = [
    { key: 'daily', label: 'schedules.freqDaily' },
    { key: 'weekly', label: 'schedules.freqWeekly' },
    { key: 'monthly', label: 'schedules.freqMonthly' },
    { key: 'interval', label: 'schedules.freqInterval' },
    { key: 'custom', label: 'schedules.freqCustom' },
  ]
  const WEEKDAY_BTNS: Array<{ day: number; label: WebTextId }> = [
    { day: 1, label: 'schedules.weekdayMon' },
    { day: 2, label: 'schedules.weekdayTue' },
    { day: 3, label: 'schedules.weekdayWed' },
    { day: 4, label: 'schedules.weekdayThu' },
    { day: 5, label: 'schedules.weekdayFri' },
    { day: 6, label: 'schedules.weekdaySat' },
    { day: 7, label: 'schedules.weekdaySun' },
  ]
  // 人话行的星期名（day 1–7 → 周一…周日；与 daemon describeCron 同一套输出）
  const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

  function toggleWeekday(day: number): void {
    if (form.weekdays.includes(day)) {
      form.weekdays = form.weekdays.filter((d) => d !== day)
    } else {
      form.weekdays = [...form.weekdays, day].sort()
    }
  }

  // 「工作日」一键快捷：点一下 = 周一至周五，再点 = 回到只选周一。
  // on 状态由 isWorkdays 判定——手动勾/取消任意一天，快捷自动熄灭（同一状态的两侧）。
  function toggleWorkdaysQuick(): void {
    form.weekdays = isWorkdays(form) ? [1] : [1, 2, 3, 4, 5]
  }

  // ── 结果区三行（cron / 人话 / 下次），改任何一处实时同步 ──
  //
  // ⚠️ 2026-11 v8 踩过：模板里直接调 `{cronLine()}` 在 Svelte 5 里**不建立依赖
  //   追踪**——probe 真浏览器实测：点预设键后 `{#if}` 分支更新了，但文本插值
  //   的函数调用停在首帧值（点「工作日」快捷，cron 行还是 `00 09 * * *`）。
  //   必须用 `$:` 派生变量（编译器能追踪 `$:` 表达式里读到的状态）。
  let cronText = ''
  let humanText = ''
  $: cronText = scheduleFormToCron(form)
  $: humanText = humanLine()

  function humanLine(): string {
    if (form.freq === 'custom') {
      const e = form.customCron.trim()
      if (e === '') return '—'
      try {
        return cronstrue.toString(e, { locale: 'zh_CN' })
      } catch {
        return e // cronstrue 也不认识（基本不可能）：原文兜底，不假装看懂
      }
    }
    const t = form.time
    switch (form.freq) {
      case 'daily':
        return `每天 ${t}`
      case 'weekly':
        if (isWorkdays(form)) return `工作日（周一至周五）${t}`
        return `每周 ${[...form.weekdays].sort((a, b) => a - b).map((d) => WEEKDAY_LABELS[d % 7]).join('、')} ${t}`
      case 'monthly':
        return form.monthDay === 'L' ? `每月最后一天 ${t}` : `每月 ${form.monthDay} 日 ${t}`
      case 'interval':
        return `每 ${form.minutes} 分钟`
    }
  }

  async function refreshPreview(): Promise<void> {
    if (previewTimer !== null) clearTimeout(previewTimer)
    if (!triggerSourceDefinition(formSourceKind).usesCron) {
      previewNext = null
      previewError = ''
      return
    }
    previewTimer = setTimeout(() => {
      void (async () => {
        try {
          const res = await previewSchedule(scheduleFormToCron(form))
          previewNext = res.nextRunAt
          previewError = ''
        } catch (err) {
          // 400 = cron 写错了（daemon 返回中文人话错误）——直接显示，不假装看懂
          previewError = err instanceof Error ? err.message : String(err)
          previewNext = null
        }
      })()
    }, 300)
  }
  // 表单调度变化（含新建/编辑打开）→ 重算「下次」；没打开表单时不发请求。
  // 依赖 cronText（→ form）才能跟着表单重算——直接 `$: refreshPreview()` 只会在
  // 初始化跑一次（Svelte 编译 $: 时看不出函数体里读了什么）。
  $: formSourceKind, cronText, $schedForm !== null && void refreshPreview()
</script>

<div
  class="split-layout"
  class:with-detail={detailOpen}
  data-list-key="triggers"
  data-list-label={$t('shell.resizeList')}
  use:paneResize
>
  <!-- ══════════ 左栏：列表（标准控件 ListPane：计数 + 搜索 + 五态）══════════ -->
  <!--
    ⚠️ 2026-11（D136）：这里原来是**手搭的栏头**——`<h2>所有定时任务</h2>` + 一行
    「N 个启用 · 共 M 个」，既**没有搜索框**，栏头又比别的页高（84px vs 51px，
    因为它走的是全局 `.pane-head` 的 padding 而不是 `.list-toolbar`）。
    同一条规范（D61~D66：栏头带只有计数 + 搜索、不带标题、主操作在顶栏）在
    编排页是照着重排的，这一页当时漏了——探针的跨页对比只量三页，量不到它
    （理由写在 `tools/layout-probe/run.mjs` 的 `LIST_PAGES` 上）。
  -->
  <ListPane
    countLabel={$t('schedules.enabledCount', { enabled: enabledCount, total: list.length })}
    searchPlaceholder={$t('schedules.search')}
    {filter}
    onFilter={(v) => (filter = v)}
    loading={$scheduleList.loading && list.length === 0}
    loadError={$scheduleList.error}
    onRetry={() => void loadSchedules()}
    retryLabel={$t('common.retry')}
    empty={list.length === 0}
    emptyTitle={$t('schedules.empty')}
    emptyHint={$t('schedules.emptyHint')}
    onEmptyAction={openCreate}
    emptyActionLabel={$t('schedules.createTitle')}
    emptyFiltered={list.length > 0 && visible.length === 0}
    emptyFilteredTitle={$t('schedules.emptyFiltered')}
    emptyFilteredHint={$t('schedules.emptyFilteredHint')}
    onClearFiltered={() => (filter = '')}
    clearFilteredLabel={$t('common.clearFilter')}
  >
    {#snippet rows()}
      <ul class="list-stack">
        {#each visible as s (s.id)}
          <ListRow
            rowClass="sched-row"
            active={s.id === selectedId}
            onclick={() => {
              selectedId = s.id
              closeForm()
            }}
          >
            {#snippet children()}
              <span class="sched-title ellipsis">{s.name}</span>
              <span class="list-row-sub sched-sub">
                <span class="badge">{$t(triggerSourceDefinition(s.sourceKind).labelKey)}</span>
                <span class="sched-cron ellipsis">{s.humanCron}</span>
                {#if s.enabled && s.nextRunAt !== null}
                  <span class="sched-next ellipsis"
                    >{$t('schedules.next')} {relativeTime(s.nextRunAt, Date.now())}</span
                  >
                {:else if !s.enabled}
                  <span class="faint ellipsis">{$t('schedules.disabled')}</span>
                {/if}
                {#if s.lastTriggerAt !== null && s.records.length > 0}
                  <span class="sched-last list-row-sub-group">
                    <span class="ellipsis"
                      >{$t('schedules.last')} {relativeTime(s.lastTriggerAt, Date.now())}</span
                    >
                    {#if s.records[0]!.status !== 'triggered'}
                      <span class="badge {recordBadgeClass(s.records[0]!.status)}">
                        {$t(recordStatusKey(s.records[0]!.status))}
                      </span>
                    {/if}
                  </span>
                {/if}
                <!-- ★ D296：短 id（点一下复制完整 id）——与聊天/任务/编排同一格 -->
                <EntityId id={s.id} />
              </span>
            {/snippet}
            {#snippet action()}
              <button
                type="button"
                class="switch {s.enabled ? 'on' : ''}"
                title={$t('schedules.enabledTitle')}
                onclick={() => void toggleEnabled(s)}
                aria-label={$t('schedules.enabledTitle')}
              ></button>
            {/snippet}
          </ListRow>
        {/each}
      </ul>
    {/snippet}
  </ListPane>

  <!-- ══════════ 右栏（标准控件 MainArea：栏头 + 正文 + 窄屏返回 + 空态）══════════ -->
  <!--
    ★ 2026-11（D138）：这里原来是**手搭的** `<section class="pane-body schedules-main">`
    + 自写的 `.detail-head`；而且 `.split-layout` 上 `with-detail` **恒写**、全页没有
    `.back-to-list` —— 窄屏（≤72rem）时列表被 CSS 藏掉，右栏又给不出"回去"的路：
    一进这一页就无路可走（D133 在编排页修过的同一个缺陷，这一页当时漏了）。
    现在换成标准控件 `MainArea`：窄屏返回、空态、滚动容器都由它给；没选中任何一条时
    右栏说的是「选一条看详情」，不再是"还没有定时任务"（那是假话——左栏明明列着）。
  -->
  {#snippet schedSub()}
    {@const s = selected}
    {#if s !== null}
      <span class="badge">{s.humanCron}</span>
      {#if s.enabled && s.nextRunAt !== null}
        <span class="muted">{$t('schedules.next')} {relativeTime(s.nextRunAt, Date.now())}</span>
      {:else if !s.enabled}
        <span class="faint">{$t('schedules.disabled')}</span>
      {/if}
      {#if s.triggerCount > 0}
        <span class="muted">{$t('schedules.triggeredCount', { n: s.triggerCount })}</span>
      {/if}
      <!-- ★ D296：栏头副题里也放一份 -->
      <EntityId id={s.id} />
    {/if}
    {/snippet}

  <MainArea
    empty={!detailOpen}
    emptyTitle={$t('schedules.pickHint')}
    emptyHint={$t('schedules.titleHint')}
    backLabel={detailOpen ? $t('schedules.backToList') : undefined}
    onBack={closeDetail}
    title={detailTitle}
    bodyClass="detail-scroll"
    sub={showSub ? schedSub : undefined}
  >
    <!--
      2026-11（D139）：`sub` **只在真有内容时传**（看 `showSub`）——给一个「表单态什么
      都不渲染」的 snippet，栏头会多出一行空白（标题看着偏高、按钮离标题更远）。
    -->

    {#snippet actions()}
      {@const s = selected}
      {#if $schedForm}
        <!--
          ★ 保存放栏头（使用者要求：主操作在表单上部，不在最底下）
          ★ D251：与智能体编辑页同一条排布（§2.6 主操作 → 普通 → 次操作 → 危险）与同一条
            判据（**没改动时主操作置灰**）；编辑态还带「删除」——编辑一条已有的东西时，
            "删掉它"与"改它"是同一屏里的两个动作（智能体编辑页就是这么排的）。
        -->
        <button
          type="button"
          class="btn btn--primary"
          disabled={busy || !isFormDirty(formName, formEnabled, form, formTaskText, formContinueTaskText, formAgentId, formResume, formWorkDirDraft, formSourceDraft, $schedForm, editRow)}
          title={isFormDirty(formName, formEnabled, form, formTaskText, formContinueTaskText, formAgentId, formResume, formWorkDirDraft, formSourceDraft, $schedForm, editRow) ? '' : $t('schedules.saveNothing')}
          onclick={() => void save()}
        >
          {$t('schedules.save')}
        </button>
        <!-- 2026-11（使用者要求）：保存后立刻测试——新建/编辑都显示（保存完马上触发一次） -->
        <button
          type="button"
          class="btn btn--secondary"
          disabled={busy || !isFormDirty(formName, formEnabled, form, formTaskText, formContinueTaskText, formAgentId, formResume, formWorkDirDraft, formSourceDraft, $schedForm, editRow)}
          onclick={() => void save(true)}
        >
          {$t('schedules.saveAndTrigger')}
        </button>
        <button type="button" class="btn btn--ghost" onclick={closeForm}>
          {$t('schedules.cancel')}
        </button>
        {#if $schedForm.mode === 'edit' && editRow !== null}
          <!--
            ★ D251：编辑态也能删——与智能体编辑页的「删除」同一个位置（栏头最右）。
            ⚠️ 目标从 `editRow` 拿而不是 `selected`：**表单态下 `selectedId` 是 null**
              （`openEdit()` 会把它清掉，右栏被表单整块占住），所以 `selected` 在这一态
              永远是 null——第一版照 `s !== null` 判，按钮一次都没画出来。
          -->
          <button
            type="button"
            class="btn btn--danger"
            disabled={busy}
            onclick={() => void deleteSchedule(editRow)}
          >
            {$t('schedules.delete')}
          </button>
        {/if}
      {:else if s !== null}
        <button type="button" class="btn btn--secondary" onclick={() => void triggerNow(s)}>
          {$t(
            s.sourceKind === 'directory'
              ? 'schedules.checkNow'
              : s.sourceKind === 'webhook'
                ? 'schedules.testTriggerNow'
                : 'schedules.triggerNow',
          )}
        </button>
        <button type="button" class="btn btn--ghost" onclick={() => openEdit(s)}>
          {$t('schedules.edit')}
        </button>
        <button type="button" class="btn btn--danger" onclick={() => void deleteSchedule(s)}>
          {$t('schedules.delete')}
        </button>
      {/if}
    {/snippet}
    {#snippet body()}

    {#if $schedForm}
      <div class="schedule-form-body">
        <div class="schedule-form-stack">
          <!-- 一条触发器按固定流水线配置：基本信息 → 触发源 → 事件到任务 → 任务内容 → 执行。
               来源自己的字段只出现在「触发源」；后续三段不按来源分支。 -->
          <div class="form-section">
            <h4>{$t('schedules.sectionBasic')}</h4>
          </div>
          <div class="field">
            <label for="sched-name">{$t('schedules.nameLabel')}</label>
            <input
              id="sched-name"
              type="text"
              bind:value={formName}
              placeholder={$t('schedules.namePlaceholder')}
              autocomplete="off"
            />
          </div>
          <div class="field">
            <div class="enabled-row">
              <div>
                <label for="sched-enabled">{$t('schedules.enabledTitle')}</label>
                <p class="hint">{$t('schedules.enabledHint')}</p>
              </div>
              <button
                id="sched-enabled"
                type="button"
                class="switch {formEnabled ? 'on' : ''}"
                aria-label={$t('schedules.enabledTitle')}
                aria-pressed={formEnabled}
                onclick={() => (formEnabled = !formEnabled)}
              ></button>
            </div>
          </div>

          <div class="form-section">
            <h4>{$t('schedules.sectionSource')}</h4>
          </div>
          <div class="field">
            <div class="source-toggle">
              {#each TRIGGER_SOURCE_DEFINITIONS as definition (definition.kind)}
                <button
                  type="button"
                  class:active={formSourceKind === definition.kind}
                  onclick={() => setSourceKind(definition.kind)}
                >
                  {$t(definition.labelKey)}
                </button>
              {/each}
            </div>
            <p class="hint">{$t('schedules.sourceHint')}</p>
          </div>

          <!-- 表单式调度：预设五档 + 时间 + 结果区三行（cron 永远可见，改任何一侧实时同步） -->
          {#if sourceDefinition.usesCron}
          <div class="field">
            <label for="sched-time-hour">{$t('schedules.whenLabel')}</label>
            <div class="schedule-source-layout">
              <div class="schedule-controls">
                <!-- 2026-11（使用者："时间显示里'分'不见了"）：原生 type=time 控件
                     显示 09:00 没有单位字，换成「09 时 00 分」两段数字输入 + 单位。
                     form.time 仍是 "HH:MM"（schedule-cron 只认这个格式），拆/合在此处。 -->
                <div class="schedule-time">
                  <input
                    id="sched-time-hour"
                    type="number"
                    min={0}
                    max={23}
                    value={timeHour(form.time)}
                    oninput={(e) => setTimePart('h', e.currentTarget.value)}
                    aria-label={$t('schedules.hourUnit')}
                  />
                  <span class="time-unit">{$t('schedules.hourUnit')}</span>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={timeMinute(form.time)}
                    oninput={(e) => setTimePart('m', e.currentTarget.value)}
                    aria-label={$t('schedules.minuteUnit')}
                  />
                  <span class="time-unit">{$t('schedules.minuteUnit')}</span>
                </div>
                <div class="chip-row freq-picker">
                  {#each FREQS as f (f.key)}
                    <button
                      type="button"
                      class:active={form.freq === f.key}
                      onclick={() => (form.freq = f.key)}
                    >
                      {$t(f.label)}
                    </button>
                  {/each}
                </div>

                {#if form.freq === 'weekly'}
                  <div class="schedule-line">
                    <div class="chip-row">
                      <button
                        type="button"
                        class:dashed={true}
                        class:active={isWorkdays(form)}
                        onclick={toggleWorkdaysQuick}
                      >
                        {$t('schedules.workdaysQuick')}
                      </button>
                    </div>
                    <div class="chip-row">
                      {#each WEEKDAY_BTNS as w (w.day)}
                        <button
                          type="button"
                          class:active={form.weekdays.includes(w.day)}
                          onclick={() => toggleWeekday(w.day)}
                        >
                          {$t(w.label)}
                        </button>
                      {/each}
                    </div>
                  </div>
                {:else if form.freq === 'monthly'}
                  <div class="schedule-line keep-together">
                    <span>{$t('schedules.everyMonthDay')}</span>
                    <select bind:value={form.monthDay}>
                      <option value="L">{$t('schedules.lastDay')}</option>
                      {#each Array.from({ length: 31 }, (_, i) => i + 1) as day (day)}
                        <option value={day}>{$t('schedules.dayOfMonth', { d: String(day) })}</option>
                      {/each}
                    </select>
                  </div>
                {:else if form.freq === 'interval'}
                  <div class="schedule-line keep-together">
                    <span>{$t('schedules.everyInterval')}</span>
                    <select bind:value={form.minutes}>
                      {#each [5, 10, 15, 30, 60, 120, 180, 240] as m (m)}
                        <option value={m}>{m}</option>
                      {/each}
                    </select>
                    <span>{$t('schedules.minutes')}</span>
                  </div>
                {:else if form.freq === 'custom'}
                  <div class="custom-cron">
                    <input
                      type="text"
                      bind:value={form.customCron}
                      placeholder={$t('schedules.customPlaceholder')}
                    />
                    <p class="hint">{$t('schedules.customHint')}</p>
                  </div>
                {/if}
              </div>

              <!-- 结果区：cron / 人话 / 下次 常驻三行 -->
              <div class="schedule-result">
                <div class="schedule-result-row">
                  <span class="k">{$t('schedules.cronLabel')}</span>
                  <code>{cronText}</code>
                </div>
                <div class="schedule-result-row">
                  <span class="k">{$t('schedules.humanLabel')}</span>
                  <span class="human">{humanText}</span>
                </div>
                <div class="schedule-result-row">
                  <span class="k">{$t('schedules.next')}</span>
                  {#if previewError}
                    <span class="bad">{previewError}</span>
                  {:else if previewNext !== null}
                    <span>{relativeTime(previewNext, Date.now())}</span>
                  {:else}
                    <span class="faint">{$t('schedules.nextUnavailable')}</span>
                  {/if}
                </div>
              </div>
            </div>
          </div>
          {/if}

          {#if formSourceKind === 'directory'}
            <div class="field">
              <div class="field-head">
                <label for="sched-directory-root">{$t('schedules.directoryRoot')}</label>
                <p class="hint">{$t('schedules.directoryRootHint')}</p>
              </div>
              <div class="field-row">
                <input
                  id="sched-directory-root"
                  type="text"
                  bind:value={formDirectoryRoot}
                  placeholder={$t('schedules.directoryRootPlaceholder')}
                  autocomplete="off"
                  spellcheck="false"
                />
                <button
                  type="button"
                  class="btn btn--ghost"
                  data-sched-directory-root-browse
                  onclick={() => (directoryPickerOpen = true)}
                >{$t('dirs.browse')}</button>
              </div>
              <DirPicker bind:open={directoryPickerOpen} bind:value={formDirectoryRoot} />
            </div>
          {/if}

          {#if formSourceKind === 'webhook' && editRow?.webhookUrl}
            <div class="field">
              <div class="field-head">
                <span class="field-label">{$t('schedules.webhookUrl')}</span>
                <p class="hint">{$t('schedules.webhookUrlHint')}</p>
              </div>
              <code>{editRow.webhookUrl}</code>
            </div>
          {/if}

          <div class="form-section">
            <h4>{$t('schedules.sectionRouting')}</h4>
          </div>

          <details class="form-disclosure more-settings" bind:open={advancedOpen} data-more-settings>
            <summary>
              <span class="form-disclosure-title">{$t('schedules.moreSettings')}</span>
              <span class="form-disclosure-hint">{$t('schedules.moreSettingsHint')}</span>
            </summary>
            <div class="form-disclosure-body">
          {#if formSourceKind === 'schedule'}
            <div class="field">
              <div class="field-head">
                <span class="field-label">{$t('schedules.collectorMode')}</span>
                <p class="hint">{$t('schedules.collectorModeHint')}</p>
              </div>
              <div
                class="source-toggle"
                role="group"
                aria-label={$t('schedules.collectorMode')}
              >
                <button
                  type="button"
                  class:active={!formCollectorEnabled}
                  onclick={() => setCollectorEnabled(false)}
                >
                  {$t('schedules.collectorDirect')}
                </button>
                <button
                  type="button"
                  class:active={formCollectorEnabled}
                  onclick={() => setCollectorEnabled(true)}
                >
                  {$t('schedules.collectorScript')}
                </button>
              </div>
            </div>
            {#if formCollectorEnabled}
            <div class="pair-field">
              <div class="field">
                <div class="field-head">
                  <label for="sched-script-command">{$t('schedules.scriptCommand')}</label>
                  <p class="hint">{$t('schedules.scriptCommandHint')}</p>
                </div>
                <input
                  id="sched-script-command"
                  type="text"
                  bind:value={formScriptCommand}
                  placeholder={$t('schedules.scriptCommandPlaceholder')}
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
              <div class="field">
                <div class="field-head">
                  <label for="sched-script-cwd">{$t('schedules.scriptCwd')}</label>
                  <p class="hint">{$t('schedules.scriptCwdHint')}</p>
                </div>
                <input
                  id="sched-script-cwd"
                  type="text"
                  bind:value={formScriptCwd}
                  placeholder={$t('schedules.scriptCwdPlaceholder')}
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
            </div>
            <div class="pair-field">
              <div class="field">
                <div class="field-head">
                  <label for="sched-script-args">{$t('schedules.scriptArgs')}</label>
                  <p class="hint">{$t('schedules.scriptArgsHint')}</p>
                </div>
                <textarea
                  id="sched-script-args"
                  rows="3"
                  bind:value={formScriptArgs}
                  placeholder={$t('schedules.scriptArgsPlaceholder')}
                ></textarea>
              </div>
              <div class="field">
                <div class="field-head">
                  <label for="sched-script-timeout">{$t('schedules.scriptTimeoutMs')}</label>
                  <p class="hint">{$t('schedules.scriptTimeoutHint')}</p>
                </div>
                <input
                  id="sched-script-timeout"
                  type="number"
                  min="1000"
                  bind:value={formScriptTimeoutMs}
                />
              </div>
            </div>
          {/if}

          {:else if formSourceKind === 'directory'}
          <div class="pair-field">
            <div class="field">
              <div class="field-head">
                <label for="sched-directory-include">{$t('schedules.directoryInclude')}</label>
                <p class="hint">{$t('schedules.directoryIncludeHint')}</p>
              </div>
              <textarea
                id="sched-directory-include"
                rows="3"
                bind:value={formDirectoryInclude}
                placeholder={$t('schedules.directoryIncludePlaceholder')}
              ></textarea>
            </div>
            <div class="field">
              <div class="field-head">
                <span class="field-label">{$t('schedules.directoryActions')}</span>
                <p class="hint">{$t('schedules.directoryActionsHint')}</p>
              </div>
              <div
                class="chip-row"
                data-directory-actions
                role="group"
                aria-label={$t('schedules.directoryActions')}
              >
                {#each DIRECTORY_ACTION_OPTIONS as option (option.key)}
                  <button
                    type="button"
                    class:active={formDirectoryActions.includes(option.key)}
                    aria-pressed={formDirectoryActions.includes(option.key)}
                    onclick={() => toggleDirectoryAction(option.key)}
                  >
                    {$t(option.labelKey)}
                  </button>
                {/each}
              </div>
            </div>
          </div>
          <div class="field">
            <div class="field-head">
              <label for="sched-directory-settle">{$t('schedules.directorySettleMs')}</label>
              <p class="hint">{$t('schedules.directorySettleHint')}</p>
            </div>
            <input
              id="sched-directory-settle"
              type="number"
              min="0"
              bind:value={formDirectorySettleSeconds}
            />
          </div>
          {:else if formSourceKind === 'webhook'}
            <div class="pair-field">
              <div class="field">
                <div class="field-head">
                  <label for="sched-webhook-event-header">{$t('schedules.webhookEventHeader')}</label>
                  <p class="hint">{$t('schedules.webhookEventHeaderHint')}</p>
                </div>
                <input
                  id="sched-webhook-event-header"
                  type="text"
                  bind:value={formWebhookEventHeader}
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
              <div class="field">
                <div class="field-head">
                  <label for="sched-webhook-delivery-header">{$t('schedules.webhookDeliveryHeader')}</label>
                  <p class="hint">{$t('schedules.webhookDeliveryHeaderHint')}</p>
                </div>
                <input
                  id="sched-webhook-delivery-header"
                  type="text"
                  bind:value={formWebhookDeliveryHeader}
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
            </div>
            <div class="pair-field">
              <div class="field">
                <div class="field-head">
                  <label for="sched-webhook-signature-header">{$t('schedules.webhookSignatureHeader')}</label>
                  <p class="hint">{$t('schedules.webhookSignatureHeaderHint')}</p>
                </div>
                <input
                  id="sched-webhook-signature-header"
                  type="text"
                  bind:value={formWebhookSignatureHeader}
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
              <div class="field">
                <div class="field-head">
                  <label for="sched-webhook-secret-env">{$t('schedules.webhookSecretEnv')}</label>
                  <p class="hint">{$t('schedules.webhookSecretEnvHint')}</p>
                </div>
                <input
                  id="sched-webhook-secret-env"
                  type="text"
                  bind:value={formWebhookSecretEnv}
                  placeholder={$t('schedules.webhookSecretPlaceholder')}
                  autocomplete="off"
                  spellcheck="false"
                />
              </div>
            </div>
          {/if}

          {#if formSourceKind === 'directory'}
            <div class="field" data-trigger-grouping>
              <div class="field-head">
                <span class="field-label">{$t('schedules.groupingLabel')}</span>
                <p class="hint">{$t('schedules.groupingHint')}</p>
              </div>
              <div
                class="source-toggle"
                role="group"
                aria-label={$t('schedules.groupingLabel')}
              >
                <button
                  type="button"
                  class:active={formDirectoryGroupBy === 'all'}
                  aria-pressed={formDirectoryGroupBy === 'all'}
                  onclick={() => (formDirectoryGroupBy = 'all')}
                >
                  {$t('schedules.directoryGroupAll')}
                </button>
                <button
                  type="button"
                  class:active={formDirectoryGroupBy === 'top-subdirectory'}
                  aria-pressed={formDirectoryGroupBy === 'top-subdirectory'}
                  onclick={() => (formDirectoryGroupBy = 'top-subdirectory')}
                >
                  {$t('schedules.directoryGroupTopSubdirectory')}
                </button>
                <button
                  type="button"
                  class:active={formDirectoryGroupBy === 'file'}
                  aria-pressed={formDirectoryGroupBy === 'file'}
                  onclick={() => (formDirectoryGroupBy = 'file')}
                >
                  {$t('schedules.directoryGroupFile')}
                </button>
              </div>
              <p class="hint">
                {formDirectoryGroupBy === 'all'
                  ? $t('schedules.directoryGroupAllHint')
                  : formDirectoryGroupBy === 'file'
                    ? $t('schedules.directoryGroupFileHint')
                    : $t('schedules.directoryGroupTopSubdirectoryHint')}
              </p>
            </div>
          {/if}

          <div class="pair-field">
            <div class="field" data-group-behavior>
              <div class="field-head">
                <span class="field-label">{$t('schedules.groupBehaviorLabel')}</span>
                <p class="hint">{$t('schedules.groupBehaviorHint')}</p>
              </div>
              <div
                class="source-toggle"
                role="group"
                aria-label={$t('schedules.groupBehaviorLabel')}
              >
                <button
                  type="button"
                  class:active={formResume === 'fresh'}
                  aria-pressed={formResume === 'fresh'}
                  onclick={() => (formResume = 'fresh')}
                >
                  {$t('schedules.groupBehaviorFresh')}
                </button>
                <button
                  type="button"
                  class:active={formResume === 'resume'}
                  aria-pressed={formResume === 'resume'}
                  onclick={() => (formResume = 'resume')}
                >
                  {$t('schedules.groupBehaviorResume')}
                </button>
              </div>
              {#if executorIsWorkflow}
                <p class="hint">{$t('schedules.resumeWorkflowNote')}</p>
              {/if}
            </div>

            <div class="field" data-when-busy>
              <div class="field-head">
                <label for="sched-when-busy">{$t('schedules.whenBusyLabel')}</label>
                <p class="hint">{$t('schedules.whenBusyHint')}</p>
              </div>
              <select id="sched-when-busy" bind:value={formWhenBusy}>
                <option value="queue">{$t('schedules.whenBusyQueue')}</option>
                <option value="skip">{$t('schedules.whenBusySkip')}</option>
              </select>
            </div>
          </div>

          <div class="field" data-title-template>
            <div class="field-head">
              <label for="sched-title-template">{$t('schedules.titleTemplateLabel')}</label>
              <p class="hint">{$t('schedules.titleTemplateHint')}</p>
            </div>
            <input
              id="sched-title-template"
              type="text"
              value={formTitleTemplate}
              oninput={(event) => onTitleTemplateInput(event.currentTarget.value)}
              placeholder={$t('schedules.titleTemplatePlaceholder', {
                value: titleDefaultPreview,
              })}
              autocomplete="off"
            />
            <div class="title-vars" data-title-vars>
              <span class="k">{$t('schedules.titleTemplateVarsLabel')}</span>
              {#each titleVars as label (label)}
                <code class="title-var">{label}</code>
              {/each}
            </div>
          </div>

          <div
            class="field"
            class:field-inactive={formResume !== 'resume'}
            data-continue-task-template
          >
            <div class="field-head">
              <label for="sched-continue-task-template">{$t('schedules.continueTaskLabel')}</label>
              <p class="hint">{$t('schedules.continueTaskHint')}</p>
            </div>
            <PromptField
              id="sched-continue-task-template"
              bind:value={formContinueTaskText}
              label={$t('schedules.continueTaskLabel')}
              vars={templateVars}
              placeholder={$t('schedules.continueTaskPlaceholder')}
              rows={6}
              locked={formResume !== 'resume'}
            />
          </div>
            </div>
          </details>

          <div class="form-section">
            <h4>{$t('schedules.sectionTask')}</h4>
          </div>
          <!-- 要做什么：与「新建任务」同一个框、同一套模板。模板可能写很长，所以用
               PromptField：小框 + 右下角「⛶」展开大编辑器，变量 chips 按来源显示。 -->
          <div class="field" data-task-templates>
            <div class="field-head">
              <label for="sched-task-template">{$t('schedules.taskLabel')}</label>
              <p class="hint">{$t('schedules.varsHint')}</p>
            </div>
            <PromptField
              id="sched-task-template"
              bind:value={formTaskText}
              label={$t('schedules.taskLabel')}
              vars={templateVars}
              placeholder={$t(taskPlaceholderKey)}
              rows={6}
            />
          </div>

          <div class="form-section">
            <h4>{$t('schedules.sectionExecution')}</h4>
          </div>
          <!-- 交给谁：一个执行者（智能体或编排，二者平级）。 -->
          <div class="field">
            <div class="field-head">
              <label for="sched-executor">{$t('schedules.executorLabel')}</label>
              <p class="hint">{$t('schedules.executorHint')}</p>
            </div>
            <select id="sched-executor" bind:value={formAgentId}>
              <!-- ★★ D384 修正：两组都有分组名——只给编排加小字，读起来像"人是默认、编排是特例"，
                   而它们是平级的两种"交给谁"。 -->
              <optgroup label={$t('schedules.executorAgentGroup')}>
                {#each executorAgents as a (a.id)}
                  <option value={`a:${a.id}`}>{a.name}</option>
                {/each}
              </optgroup>
              {#if $workflows.length > 0}
                <optgroup label={$t('schedules.executorWorkflowGroup')}>
                  {#each $workflows as w (w.id)}
                    <option value={`w:${w.id}`}>{w.name}</option>
                  {/each}
                </optgroup>
              {/if}
            </select>
            {#if executorName}
              <!-- ⚠️ 2026-11（D125）：这里原来还报"谁审"（`schedules.summary` 的
                   `reviewer` 插值）。审核 run 退场 ⇒ 定时任务也只说执行者。 -->
              <p class="hint summary-line">
                {executorIsWorkflow
                  ? $t('schedules.summaryWorkflow', { workflow: executorName })
                  : $t('schedules.summaryExecutor', { executor: executorName })}
              </p>
            {/if}
          </div>

          <div class="field" data-workdir-mode>
            <div class="field-head">
              <span class="field-label">{$t('schedules.workDirMode')}</span>
              <p class="hint">{$t('schedules.workDirModeSwitchHint')}</p>
            </div>
            <div
              class="source-toggle"
              role="group"
              aria-label={$t('schedules.workDirMode')}
            >
              <button
                type="button"
                class:active={formWorkDirMode === 'fixed'}
                aria-pressed={formWorkDirMode === 'fixed'}
                onclick={() => setWorkDirMode('fixed')}
              >
                {$t('schedules.workDirModeFixed')}
              </button>
              <button
                type="button"
                class:active={formWorkDirMode === 'auto'}
                aria-pressed={formWorkDirMode === 'auto'}
                onclick={() => setWorkDirMode('auto')}
              >
                {$t('schedules.workDirModeAuto')}
              </button>
              {#if formSourceKind === 'directory'}
                <button
                  type="button"
                  class:active={formWorkDirMode === 'trigger-directory'}
                  aria-pressed={formWorkDirMode === 'trigger-directory'}
                  onclick={() => setWorkDirMode('trigger-directory')}
                >
                  {$t('schedules.workDirModeTriggerDirectory')}
                </button>
              {/if}
            </div>
            {#if formWorkDirMode === 'fixed'}
              <p class="hint">{$t('schedules.workDirModeFixedHint')}</p>
              <div class="field-row">
                <input
                  id="sched-workdir"
                  bind:value={formWorkDir}
                  placeholder={$t('schedules.workDirFixedPlaceholder')}
                  autocomplete="off"
                  spellcheck="false"
                />
                <button
                  type="button"
                  class="btn btn--ghost"
                  data-sched-workdir-browse
                  onclick={() => (dirPickerOpen = true)}
                >{$t('dirs.browse')}</button>
              </div>
              <DirPicker bind:open={dirPickerOpen} bind:value={formWorkDir} />
            {:else if formWorkDirMode === 'auto'}
              <p class="hint">{$t('schedules.workDirModeAutoHint')}</p>
            {:else}
              <p class="hint">{$t('schedules.workDirModeTriggerDirectoryHint')}</p>
            {/if}
          </div>

          {#if formError}
            <div class="notice bad">{formError}</div>
          {/if}

        </div>
      </div>
    {:else if selected !== null}
      {@const s = selected}
      {@const workDirMode = workDirModeForEdit(s.workDirMode, s.workDir, s.sourceKind)}

        <div class="drawer-section">
          <h3>{$t('schedules.executorLabel')}</h3>
          <p class="muted">
            <!-- ⚠️ 2026-11（S3）：这里原来还分"组 / 单个智能体"两档取名字。组退场 ⇒
                 只剩 agent（老记录里 `executorType === 'group'` 的会显示那个组 id 原文，
                 并在触发时记一条 failed 说明要改选）。 -->
            {s.executorType === 'workflow'
              ? ($t('schedules.summaryWorkflow', {
                  workflow: $workflows.find((w) => w.id === s.executorId)?.name ?? s.executorId,
                }))
              : ($agents.find((a) => a.id === s.executorId)?.name ?? s.executorId)}
          </p>
          <!-- 启动方式 + 工作目录来源 -->
          <p class="hint">
            {s.resumeMode === 'resume'
              ? $t('schedules.groupBehaviorResume')
              : $t('schedules.groupBehaviorFresh')}
            · {$t('schedules.workDirMode')}：
            {#if workDirMode === 'trigger-directory'}
              <code class="mono">{$t('schedules.workDirModeTriggerDirectory')}</code>
            {:else if workDirMode === 'fixed' && s.workDir}
              <code class="mono">{s.workDir}</code>
            {:else}
              {$t('schedules.workDirAutoOnFirst')}
            {/if}
          </p>
          {#if s.sourceKind === 'directory'}
            <p class="hint sched-watch-status">
              {$t('schedules.directoryWatchStatus')}：
              {#if s.directoryWatch}
                <span class="badge {directoryWatchBadgeClass(s.directoryWatch.state)}">
                  {$t(DIRECTORY_WATCH_STATUS_KEYS[s.directoryWatch.state])}
                </span>
                <span class="faint">
                  · {$t('schedules.directoryWatchCheckedAt', {
                    time: absoluteStamp(s.directoryWatch.updatedAt),
                  })}
                </span>
                {#if s.directoryWatch.error}
                  <span class="bad">
                    · {$t('schedules.directoryWatchReason', {
                      error: s.directoryWatch.error,
                    })}
                  </span>
                {/if}
                {#if s.directoryWatch.listener !== undefined}
                  <span class="faint">
                    · {$t('schedules.directoryWatchListener')}：{s.directoryWatch.listener ===
                    'filesystem'
                      ? $t('schedules.directoryWatchFilesystem')
                      : $t('schedules.directoryWatchNone')}
                  </span>
                {/if}
                {#if s.directoryWatch.lastScanDurationMs !== undefined &&
                  s.directoryWatch.lastScanDurationMs !== null}
                  <span class="faint">
                    · {$t('schedules.directoryWatchScan', {
                      ms: String(Math.round(s.directoryWatch.lastScanDurationMs)),
                    })}
                  </span>
                {/if}
                {#if (s.directoryWatch.pendingGroups ?? 0) > 0}
                  <span class="faint">
                    · {$t('schedules.directoryWatchPendingGroups', {
                      n: String(s.directoryWatch.pendingGroups),
                    })}
                  </span>
                {/if}
                {#if (s.directoryWatch.stabilityRemainingMs ?? 0) > 0}
                  <span class="faint">
                    · {$t('schedules.directoryWatchRemaining', {
                      seconds: secondsText(s.directoryWatch.stabilityRemainingMs ?? 0),
                    })}
                  </span>
                {/if}
              {:else}
                <span class="faint">{$t('schedules.directoryWatchUnavailable')}</span>
              {/if}
            </p>
          {/if}
          {#if (s.pendingEventCount ?? 0) > 0}
            <p class="hint">
              <span class="badge blocked">
                {$t('schedules.directoryWatchQueue', {
                  n: String(s.pendingEventCount),
                })}
              </span>
            </p>
          {/if}
        </div>

        {#if s.sourceKind === 'webhook'}
          <div class="drawer-section">
            <WebhookGuide trigger={s} />
          </div>
        {/if}

        <div class="drawer-section">
          <h3>
            {$t('schedules.recordsTitle')}
            <span class="faint fs-xs">{$t('schedules.recordsHint', { n: s.records.length })}</span>
          </h3>
          {#if s.records.length === 0}
            <p class="empty empty--flush">
              {$t('schedules.noRecords')}
            </p>
          {:else}
            <table>
              <thead>
                <tr>
                  <th>{$t('schedules.colTriggeredAt')}</th>
                  <th>{$t('schedules.colRun')}</th>
                  <th>{$t('schedules.colStatus')}</th>
                  <th>{$t('schedules.colResult')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {#each s.records as record, index (`${record.triggeredAt}-${record.eventId ?? record.runId ?? index}`)}
                  {@const traceParts = recordTraceParts(record)}
                  <tr>
                    <td class="mono">{absoluteStamp(record.triggeredAt)}</td>
                    <td class="mono faint">{record.runId ? shortId(record.runId) : '—'}</td>
                    <td>
                      <span class="badge {recordBadgeClass(record.status)}">
                        {$t(recordStatusKey(record.status))}
                      </span>
                    </td>
                    <td class="muted">
                      <span>{recordResult(record)}</span>
                      {#if traceParts.length > 0}
                        <span class="trigger-trace"> {traceParts.join(' → ')}</span>
                      {/if}
                    </td>
                    <td>
                      {#if record.issueId}
                        <button type="button" class="btn btn--link btn--sm" onclick={() => viewRun(record)}>
                          {$t('schedules.view')}
                        </button>
                      {/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
        </div>
    {/if}

      <!--
        ★ D253（使用者："把其他几个入口都加上"）：**「目录」一节**——定时任务也住在一个
        目录里（`schedules/<id>/`：`schedule.json` + `task.md` + `records.jsonl`），
        与智能体编辑页同一个组件 `DirSection`（默认收起、点文件名进 `FileViewer` 的原文面，
        保存写回磁盘）。位置照 D252：主内容之后；表单态（新建/编辑）也带上——
        新建态置灰（"创建后才能编辑这里面的文件"）。
      -->
      {#if $schedForm !== null && $schedForm.mode === 'create'}
        <DirSection base={null} disabled hint={$t('schedules.dirHint')} />
      {:else if editRow !== null}
        <DirSection base={`/api/fs/trigger:${editRow.id}`} hint={$t('schedules.dirHint')} />
      {:else if selected !== null}
        <DirSection base={`/api/fs/trigger:${selected.id}`} hint={$t('schedules.dirHint')} />
      {/if}
    {/snippet}
  </MainArea>

</div>

<style>
  /* ⚠️ 2026-11：这里原来有一份 `ul.list-stack` 的页面内重置（"左边空出一大截"那次
     修的）。Svelte 的 scoped 样式**不跨文件**，所以它只对定时任务页生效——编排页
     用了同一个类名却照样吃浏览器默认的 40px 缩进。现在那份在 `app.css`（全局，
     一处定义、六页照抄），页面里不许再写。 */
  .sched-title {
  /* D190：截断四行收进全局 `.ellipsis`（markup 里已经带上） */
    /* ★ 310 批同款规矩（使用者报过"标题被拉成两行还带省略号"）：行内元素上
       overflow/text-overflow 不生效——必须 block + max-width:100%，省略号才有
       盒子可裁；2026-11（使用者："列表 item 宽度不对"）sched-title 漏了这两行。 */
    display: block;
    font-weight: 600;
  }
  /* ⚠️ 2026-11（D142）：`.sched-sub` 的声明删了——这一页原来用 `align-items: center`，
     而这一行里混着徽标（「最近 15 小时前」后面那枚状态徽标），center 对齐的是盒子、
     不是文字 ⇒ 那段文字比前面几段**低 3px**（使用者报的"高度没对齐"）。
     现在统一走 app.css 的 `.list-row-sub`（基线对齐）。 */
  .sched-cron {
    color: var(--text-dim);
  }
  .sched-next {
    color: var(--text-dim);
  }
  /* 启用开关（与设置抽屉同一形态） */
  :global(.switch) {
    width: 2.2rem;
    height: 1.25rem;
    border-radius: var(--radius-pill);
    background: var(--line-strong);
    position: relative;
    border: 0;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.15s;
  }
  :global(.switch)::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 1rem;
    height: 1rem;
    border-radius: 50%;
    background: var(--paper);
    box-shadow: var(--shadow-1);
    transition: left 0.15s;
  }
  :global(.switch.on) {
    background: var(--good);
  }
  :global(.switch.on)::after {
    left: calc(100% - 1.05rem);
  }
  /* ⚠️ 2026-11（D138）：`.schedules-main { overflow-y: auto }` 删了——右栏改走标准控件
     `MainArea`，滚动容器是它里面的 `.pane-body.detail-scroll`。 */
  /* 表单式调度 */
  /* ★★ D217：`.pill` / `.weekday-btn` / `.quick-weekdays` 三套自绘格子**整族删掉**，
     统一用全局 `.chip-row`（见 `app.css`）。这里只剩这一行的位置差异。 */
  .freq-picker {
    margin-bottom: var(--sp-2);
  }
  .schedule-line {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    flex-wrap: wrap;
    font-size: var(--fs-sm);
    color: var(--text-dim);
  }
  /* 2026-11（使用者："每月/间隔那行要放一行"）：全局 `select { width:100% }`
     曾经让 flex-wrap 在窄列里把「每月 [第…日]」「每 [30] 分钟」拆成两行。
     现在下拉默认按内容取宽，这里只保留容器整行约束和可收缩边界；weekly 行**不动**（工作日快捷 +
     7 颗星期 pill 必须能换行）。 */
  .schedule-line.keep-together {
    flex-wrap: nowrap;
    white-space: nowrap;
  }
  .schedule-line.keep-together select {
    flex: 0 1 auto;
    min-width: 0;
  }

  /* 结果区三行（2026-11 v8 定型：cron / 人话 / 下次 常驻，改哪侧都实时同步） */
  .schedule-time {
    /* 2026-11（"分"不见了那次的配套）：时间行 = 两段数字输入 + 「时」「分」单位。
       字号大字（与任务表单时间同款观感）；border/radius/padding 交给全局 input */
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-bottom: 0.5rem;
  }
  .schedule-source-layout {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-4);
    align-items: start;
  }
  .schedule-controls {
    min-width: 0;
  }
  .schedule-source-layout .schedule-result {
    margin-top: 0;
  }
  .schedule-time input[type='number'] {
    font-size: var(--fs-xl);
    font-weight: 600;
    /* 2026-11（使用者："26 的时候 6 被挡住一部分"）：4rem 放不下两位数字 +
       浏览器自带 spinner（上下箭头）。6rem 与原生 type=time 控件同宽，留够
       spinner 的空间，不再裁字。 */
    width: 6rem;
    text-align: center;
  }
  .schedule-time .time-unit {
    font-size: var(--fs-sm);
    color: var(--text-faint);
  }

  .custom-cron {
    margin-top: 0.4rem;
  }
  .custom-cron input {
    width: 100%;
    box-sizing: border-box;
    font-family: var(--font-mono);
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
  }
  .schedule-result {
    margin-top: 0.6rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .schedule-result-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.7rem;
    font-size: var(--fs-sm);
  }
  .schedule-result-row + .schedule-result-row {
    border-top: 1px dashed var(--line);
  }
  .schedule-result-row .k {
    width: 2.6rem;
    flex-shrink: 0;
    font-size: var(--fs-xs);
    color: var(--text-faint);
  }
  .schedule-result-row code {
    font-family: var(--font-mono);
    font-weight: 600;
  }
  .schedule-result-row .human {
    color: var(--good);
    font-weight: 600;
  }
  .schedule-result-row .bad {
    color: var(--bad);
  }
  .var-chip {
    border: 1px solid var(--line);
    background: var(--surface-2);
    color: var(--text-dim);
    border-radius: var(--radius-pill);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    padding: 0.15rem 0.55rem;
    cursor: pointer;
  }
  .summary-line {
    margin-top: 0.5rem;
    color: var(--text-dim);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
  }
  /* 表单正文留白与任务表单（NewTaskForm .form-frame）同款：上下 sp-5、左右 sp-6 */
  /* 表单本身纵向流动；只有明确成对的字段才用共享 `.pair-field`。
     退化仍用 container query：右栏被列表把手拖窄时，不靠窗口宽度猜。 */
  .schedule-form-body {
    container-type: inline-size;
    padding: var(--sp-5) var(--sp-6);
  }
  .schedule-form-stack {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .form-section {
    margin-top: var(--sp-2);
    padding-top: var(--sp-4);
    border-top: 1px solid var(--line);
  }
  .form-section:first-child {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
  }
  .schedule-form-body .field {
    margin-bottom: 0;
  }
  .schedule-form-body .field-head {
    align-items: flex-start;
    flex-wrap: nowrap;
  }
  .schedule-form-body .field-inactive {
    opacity: 0.5;
  }
  .schedule-form-body .field-inactive input,
  .schedule-form-body .field-inactive :global(textarea) {
    cursor: not-allowed;
  }
  .enabled-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-4);
  }
  .enabled-row > div {
    min-width: 0;
  }
  .enabled-row label {
    margin-bottom: 0;
  }
  .enabled-row .hint {
    margin: var(--sp-1) 0 0;
  }
  .title-vars {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
  .title-vars .k {
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }
  .title-var {
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    padding: 0.15rem 0.55rem;
  }
  .trigger-trace {
    display: block;
    margin-top: var(--sp-1);
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }
  /* 右栏（容器）窄于 600px 时两列放不下 ⇒ 落回单列（freq-picker/weekday-picker
     本来就是 flex-wrap，单列形态和旧版一样不难看） */
  @container (max-width: 600px) {
    .schedule-source-layout,
    .schedule-form-stack .pair-field {
      grid-template-columns: 1fr;
    }
  }
  .source-toggle {
    margin-bottom: 0.5rem;
    max-width: 100%;
    overflow-x: auto;
  }
</style>

<script lang="ts" module>
  function recordBadgeClass(status: string): string {
    return status === 'triggered'
      ? 'done'
      : status === 'failed'
        ? 'bad'
        : 'blocked'
  }
  function absoluteStamp(ms: number): string {
    const d = new Date(ms)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  function shortId(id: string): string {
    return id.length > 10 ? `${id.slice(0, 10)}…` : id
  }
  // ⚠️ `{{xxx}}` 字面不能写进 Svelte 模板（`{{` 是表达式开头），这里拼好再渲染。
  function varLabel(name: string): string {
    return '{' + '{' + name + '}' + '}'
  }
  function titleVarLabel(name: string): string {
    return '{' + name + '}'
  }
</script>
