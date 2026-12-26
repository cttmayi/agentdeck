<script lang="ts">
  /**
   * 编排（2026-11，使用者立项）——定义页：
   * 左栏 = 编排定义列表；右栏 = 新建/编辑（模板骨架 → 代码可改）+「运行」发起
   * （任务描述 + 工作目录）+ 该编排的历史（点历史进运行画面）。
   *
   * ⚠️ 运行画面（`$workflowRun` 非空）是**另一个组件**（`WorkflowRunView`），
   *   这里是"定义 + 历史"那一半（使用者拍板：编排页只管定义+历史）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 2026-11（D133）：按「页面基本规范」重排这一页
   * ══════════════════════════════════════════════════════════════════
   *
   * 改之前这一页是**自己一套**，与其它页每一处都对不上：
   *
   *   · 左栏栏头写着大标题 + 说明 + 一颗「新建」按钮 —— 而规范是
   *     **栏头带只有计数 + 搜索**（D61~D66，`ListPane`），**主操作在顶栏**
   *     （`page-actions`；「主操作放顶栏」是明规则，定时任务页
   *     还因为这条被使用者点名改过一次）；
   *   · 右栏手写 `detail-head` / `detail-body` —— 规范是 `MainArea`（窄屏返回按钮、
   *     空态、滚动容器都在它里面）；
   *   · 删除用 `window.confirm` —— 规范是平台自己的居中对话框（`askConfirm`）；
   *   · 「发起运行」手写 `.drawer-backdrop` + `.modal` —— 规范是 `Modal` 组件
   *     （Esc / 遮罩 / 关闭按钮只实现一次）；
   *   · `.with-detail` **恒写**：窄屏下左栏被藏起来、右栏还空着 ⇒ 一进这一页
   *     就只剩一片空白，而且没有出口（没有返回按钮）。
   *
   * 现在这一页与任务 / 智能体 / 沉淀 / 定时任务同款：`ListPane` + `MainArea` +
   * 顶栏动作 + 居中对话框 + 窄屏返回。
   *
   * ⚠️ Svelte 5 legacy 模式：本文件不引 runes（`$state` 一用整文件切 runes 模式，
   *   而 legacy 的 `$:` 与 runes 混用会被编译器拒——Tasks.svelte 同款约束）。
   */
  import { onDestroy, onMount } from 'svelte'
  import { paneResize } from '../lib/pane-resize.ts'
  import { t, tx } from '../lib/i18n.ts'
  import type { WebTextId } from '@agentdeck/i18n'
  import { readApi, type Workflow, type WorkflowTemplate } from '../lib/api.ts'
  import { agents, loadAgents } from '../lib/stores.ts'
  import {
    deleteWorkflow,
    loadWorkflows,
    loadWorkflowRuns,
    saveWorkflow,
    startWorkflowRun,
    workflowList as workflows,
    workflowRunList as workflowRuns,
    workflowState,
  } from '../lib/workflows.ts'
  import { workflowRunStatusClass, workflowRunStatusKey } from '../lib/run-status.ts'
  import { hasEntry } from '../lib/members.ts'
  import { extractAgentSlots, replaceAgentSlot } from '../lib/workflow-template.ts'
  import { openPlatformManager, showToast, wfAgent, workflowRun } from '../lib/view.ts'
  import { focusIntent, setFocusIntent, takeFocusIntent } from '../lib/focus-intent.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { clearPageActions, setPageActions } from '../lib/page-actions.ts'
  import { Modal } from '@agentdeck/ui/components'
  import ListPane from '../components/ListPane.svelte'
  import EntityId from '../components/EntityId.svelte'
  import ListRow from '../components/ListRow.svelte'
  import CodeEditor from '../components/CodeEditor.svelte'
  import MainArea from '../components/MainArea.svelte'
  import DirPicker from '../components/DirPicker.svelte'
  import WorkflowRunView from '../components/WorkflowRunView.svelte'
  import WorkflowAgents from '../components/WorkflowAgents.svelte'
  import DirSection from '../components/DirSection.svelte'
  import WorkflowAgentEditor from '../components/WorkflowAgentEditor.svelte'
  import { relativeTime } from '../lib/time.ts'

  /**
   * 右栏此刻是"新建"还是"某条编排的编辑"。
   *
   * ⚠️ 与任务页/智能体页的 `creating` 同一套语义：**它不是视图**，是右栏的状态
   *   （`VIEWS` 里没有 `workflows/new`）。窄屏的"有没有详情"也按它算（`detailOpen`）。
   */
  let creating = false
  let formName = ''
  let formCode = ''
  let formTemplateKey: string | null = null
  let formError = ''
  let busy = false
  let advancedOpen = false
  let templateAgentSlots: string[] = []
  let selectedAgentSlots: Record<string, string> = {}

  /**
   * ★ D293：**任务输入**的两格（`workflow.json` 的 `input`）。
   *
   * `auto` 是**推导**而不是一档"设置"：选了它就等于把判断交回代码（扫 `{{task}}`）。
   * 为什么必须给人这三档显式值：生成者写的编排里 `none`（纯 gate 的流程不该让人填
   * 任务）与 `required` 都是常见写法，而人建的编排以前只能手改磁盘才能表达同一件事。
   *
   * ⚠️ 回填读的是 `selected.input`（**作者写了什么**），不是 `selected.taskInput`
   *   （解析结果）——用后者的话，「自动」会显示成推导出来的 `required`，一保存就把
   *   "跟着代码走"变成"写死必填"，而且之后再改代码也不会跟着变了。
   */
  type TaskMode = 'auto' | 'required' | 'optional' | 'none'
  const TASK_MODES: readonly TaskMode[] = ['auto', 'required', 'optional', 'none']
  const TASK_MODE_LABELS: Record<TaskMode, WebTextId> = {
    auto: 'workflows.taskModeAuto',
    required: 'workflows.taskModeRequired',
    optional: 'workflows.taskModeOptional',
    none: 'workflows.taskModeNone',
  }
  let formTask: TaskMode = 'auto'
  let formHint = ''

  // ── 发起运行（居中对话框，不是右栏的一块）──
  let runOpen = false
  let runPrompt = ''

  let runWorkDir = ''
  let runDirPickerOpen = false
  let runError = ''
  /** ★ D292：由 `GET /api/workflows` 在打开对话框时读（`startRun` 前由 `openRun` 设置）。 */
  let runTaskInput: { mode: 'required' | 'optional' | 'none'; hint: string } = {
    mode: 'required',
    hint: '',
  }
  let runBusy = false

  // 模板清单（「从模板」入口的数据源）
  let templates: WorkflowTemplate[] = []
  onMount(() => {
    void Promise.all([loadWorkflows(), loadWorkflowRuns(), loadAgents()])
    void (async () => {
      try {
        templates =
          (await readApi<{ items: WorkflowTemplate[] }>('/api/workflows/templates')).items ?? []
      } catch {
        // 拿不到模板不炸：新建时留空代码手写即可
      }
    })()
  })

  let selectedId: string | null = null
  /**
   * 从内建智能体编辑页返回时，要回到**同一条**编排（D237）：读一次性意图并清掉。
   * 放在 `$:` 里而不是 `onMount`：编辑页刚关掉那一刻列表已经在了，选中就直接生效。
   */
  $: if ($focusIntent !== null) {
    const want = takeFocusIntent('workflows')
    const hit = $workflows.find((w) => w.id === want) ?? null
    if (hit) selectOne(hit)
  }
  /** 搜索词（与任务 / 智能体 / 聊天同一套：栏头带里的那个框）。 */
  let filter = ''

  $: selected = $workflows.find((w) => w.id === selectedId) ?? null
  $: recentRun = selected
    ? ([...$workflowRuns]
        .filter((run) => run.workflowId === selected!.id)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null)
    : null
  $: visible = filter.trim() === ''
    ? $workflows
    : $workflows.filter((w) => w.name.toLowerCase().includes(filter.trim().toLowerCase()))
  $: workflowAgents = $agents.filter((agent) => hasEntry(agent, 'workflow'))
  $: currentAgentSlots = extractAgentSlots(formCode)
  $: agentSlotSelections = templateAgentSlots.map((slot) => ({
    slot,
    selected: selectedAgentSlots[slot] ?? '',
  }))
  $: unresolvedAgentSlots = agentSlotSelections
    .filter(({ slot, selected }) =>
      selected.trim() === ''
        ? currentAgentSlots.includes(slot)
        : selected !== slot && currentAgentSlots.includes(slot),
    )
    .map(({ slot }) => slot)
  /**
   * 右栏是否有东西（窄屏据此决定"列表让位"）。
   *
   * ⚠️ 这就是改之前那个 bug：原来 `.with-detail` 恒写，窄屏一进来列表就被藏掉、
   *   而右栏什么都没有 ⇒ 整页空白、也没有返回按钮。
   */
  $: detailOpen = creating || selected !== null

  /**
   * 顶栏动作（与聊天 / 任务 / 智能体 / 沉淀 / 定时任务同一格、同一款）。
   *
   * ★ 主操作**只能在顶栏**：栏头带只有"计数 + 搜索"（D61~D66）。这一页原来把
   *   「新建」摆在左栏栏头里，与全站其它页都对不上（定时任务页因为同一条被点名过）。
   * ★ 标签读 `$t(...)` 放在 `$:` 里 ⇒ 切语言时自动重新登记（`setPageActions` 是整体覆盖）。
   */
  $: setPageActions('workflows', [
    {
      id: 'new',
      label: $t('workflows.new'),
      kind: 'primary',
      icon: 'plus',
      // 表单已经开着时禁点（与智能体页 / 定时任务页同款）
      disabled: creating,
      onActivate: startCreate,
    },
    {
      id: 'ai',
      label: $t('workflows.aiDraftAction'),
      kind: 'ghost',
      onActivate: startAiDraft,
    },
    {
      id: 'refresh',
      label: $t('common.refresh'),
      kind: 'ghost',
      icon: 'refresh',
      onActivate: () => void refresh(),
    },
  ])
  onDestroy(() => clearPageActions('workflows'))

  function refresh(): Promise<void> {
    return Promise.all([loadWorkflows(), loadWorkflowRuns()]).then(() => {})
  }

  // 「AI 生成…」统一交给平台管理者；目标只决定入口预选和提示，不单独起生成器。
  function startAiDraft(): void {
    openPlatformManager('workflow')
  }

  /** 选一条：进编辑（与"选中即编辑"同一条：没有查看态）。 */
  function selectOne(w: Workflow): void {
    creating = false
    advancedOpen = true
    selectedId = w.id
    formName = w.name
    formCode = w.code
    formTemplateKey = w.templateKey
    // ★ D293：`input` 回填（缺省 = auto + 空说明，也就是"没写这一项"）
    formTask = w.input?.task ?? 'auto'
    formHint = w.input?.hint ?? ''
    templateAgentSlots = []
    selectedAgentSlots = {}
    formError = ''
    runOpen = false
  }

  /**
   * 打开内建智能体的编辑页（D237）：**切地址**，不是组件开关——刷新还在、能分享。
   * `agentId === 'new'` 表示新建。
   */
  function editAgent(workflowId: string, agentId: string): void {
    location.hash = `#/workflows/agents/${workflowId}/${agentId}`
  }

  /**
   * 从编辑页回来：地址回 `#/workflows`，并把"回到哪条编排"记成一次性意图。
   *
   * ⚠️ 顺序要紧：先置意图再改 hash——`syncRoute` 会把 `$wfAgent` 清掉，
   *   而编排详情重新挂载时靠这个意图决定"选中哪一条"（否则回到列表第一条，
   *   使用者会以为"我刚配的那条不见了"）。
   */
  function leaveAgentEditor(): void {
    const back = selectedId ?? $wfAgent?.workflowId ?? ''
    if (back !== '') setFocusIntent('workflows', back)
    location.hash = '#/workflows'
  }

  /** 左栏的「新建」：右栏切成空白表单（主操作在顶栏，这里由它调）。 */
  function startCreate(): void {
    creating = true
    advancedOpen = false
    selectedId = null
    formName = ''
    formCode = ''
    formTemplateKey = null
    // ★ D293：新建态回到"没写这一项"（= 自动），不要把上一条的档位带过来
    formTask = 'auto'
    formHint = ''
    templateAgentSlots = []
    selectedAgentSlots = {}
    formError = ''
    runOpen = false
  }

  /** 窄屏返回（`MainArea` 的 `.back-to-list`）：右栏收掉，回到列表。 */
  /**
   * ★ D251（使用者："刚才请你整理的『新建 / 编辑』，请全面按智能体的方式修正一遍"）：
   **草稿有没有改动**——与智能体编辑页同一条规矩：没改动时「保存」置灰
   （点了也不会有事发生，那是假按钮）。新建态还要名字与代码都非空。
   *
   * ★ D293：**任务输入那两格也算改动**——否则"只改了档位"的那种保存会被置灰挡住，
   *   看起来又成了"点了没反应"（假按钮的另一半是同一种病）。
   */
  $: wfDirty = creating
    ? formName.trim() !== '' &&
      formCode.trim() !== '' &&
      unresolvedAgentSlots.length === 0
    : selected !== null &&
      (formName !== selected.name ||
        formCode !== selected.code ||
        formTask !== (selected.input?.task ?? 'auto') ||
        formHint.trim() !== (selected.input?.hint ?? ''))

  function closeDetail(): void {
    creating = false
    selectedId = null
    formError = ''
    runOpen = false
  }

  function pickTemplate(tpl: WorkflowTemplate): void {
    formTemplateKey = tpl.key
    formCode = tpl.code
    templateAgentSlots = extractAgentSlots(tpl.code)
    selectedAgentSlots = Object.fromEntries(
      templateAgentSlots.map((slot) => [
        slot,
        workflowAgents.some((agent) => agent.name === slot) ? slot : '',
      ]),
    )
    formError = ''
  }

  function chooseAgentSlot(slot: string, agentName: string): void {
    const previous = selectedAgentSlots[slot] ?? ''
    const from = previous.trim() === '' ? slot : previous
    selectedAgentSlots = { ...selectedAgentSlots, [slot]: agentName }
    formCode = replaceAgentSlot(formCode, from, agentName.trim() === '' ? slot : agentName)
    formError = ''
  }

  async function save(): Promise<void> {
    if (busy) return
    formError = ''
    const name = formName.trim()
    if (name === '') {
      formError = tx('workflows.nameRequired')
      return
    }
    if (formCode.trim() === '') {
      advancedOpen = true
      formError = tx('workflows.codeRequired')
      return
    }
    if (unresolvedAgentSlots.length > 0) {
      formError = tx('workflows.agentSlotRequired', {
        names: unresolvedAgentSlots.join(', '),
      })
      return
    }
    busy = true
    /*
     * ★ D293：`input` 这一项**要么带值、要么显式 null**。
     *   带 `null` 的意思是"清掉磁盘上那条显式设置"（回到 auto 推导）——不这么做的话，
     *   曾经选过的 `required` 会一直留在 `workflow.json` 里，界面显示「自动」而实际还是必填。
     *   两格都空时才是 null：只填了说明（`auto` + hint）仍然要落盘。
     */
    const inputBody = formTask === 'auto' && formHint.trim() === ''
      ? null
      : {
          task: formTask,
          ...(formHint.trim() === '' ? {} : { hint: formHint.trim() }),
        }
    try {
      const result = creating
        ? await saveWorkflow({
            kind: 'create',
            name,
            code: formCode,
            templateKey: formTemplateKey,
            input: inputBody,
          })
        : selectedId
          ? await saveWorkflow({ kind: 'update', id: selectedId, name, code: formCode, input: inputBody })
          : null
      if (result === null) return
      if (!result.ok) {
        formError = result.error
        return
      }
      if (creating) {
        // 存完立刻转成编辑态（与任务页"提交后选中新任务"同一条：界面跟着数据走）
        creating = false
        selectedId = result.value.id
      }
      showToast(tx('workflows.saved'))
    } catch (err) {
      formError = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  async function remove(): Promise<void> {
    if (busy || !selectedId) return
    // ★ 平台自己的居中对话框，不是 `window.confirm`：全站只有这一种确认框
    //   （原生对话框在窄屏/触屏上样子完全不同，而且无法带"删了会怎样"的一句说明）。
    const ok = await askConfirm({
      title: tx('workflows.delete'),
      message: tx('workflows.confirmDelete'),
      confirmLabel: tx('workflows.delete'),
    })
    if (!ok) return
    busy = true
    try {
      const result = await deleteWorkflow(selectedId)
      if (!result.ok) {
        formError = result.error
        return
      }
      closeDetail()
    } catch (err) {
      formError = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  /**
   * ★ D292：打开「发起运行」对话框时读一次"这条编排要不要任务描述"
   *   （服务端 `GET /api/workflows` 已经算好 `taskInput`；界面不自己扫代码）。
   *   放在打开那一刻而不是 `$:` 里：`selected` 变了但对话框没开时没必要重算。
   */
  function openRun(): void {
    if (selected !== null) {
      const mode = formTask === 'auto'
        ? (formCode.includes('{{task}}') ? 'required' : 'none')
        : formTask
      runTaskInput = { mode, hint: formHint.trim() }
    } else {
      runTaskInput = { mode: 'required', hint: '' }
    }
    runOpen = true
  }

  async function startRun(): Promise<void> {
    if (runBusy || !selectedId) return
    runError = ''
    const name = formName.trim()
    if (name === '') {
      runError = tx('workflows.nameRequired')
      return
    }
    if (formCode.trim() === '') {
      runError = tx('workflows.codeRequired')
      return
    }
    if (unresolvedAgentSlots.length > 0) {
      runError = tx('workflows.agentSlotRequired', {
        names: unresolvedAgentSlots.join(', '),
      })
      return
    }
    runBusy = true
    try {
      // daemon 按 workflowId 读库。只要编辑器里有任何未保存改动，就把当前这一份
      // 完整定义先写回去再运行——姓名、代码和任务输入必须来自同一个版本。
      const definition = selected && wfDirty
        ? {
            name,
            code: formCode,
            input: formTask === 'auto' && formHint.trim() === ''
              ? null
              : {
                  task: formTask,
                  ...(formHint.trim() === '' ? {} : { hint: formHint.trim() }),
                },
          }
        : undefined
      const result = await startWorkflowRun({
        workflowId: selectedId,
        prompt: runPrompt,
        workDir: runWorkDir.trim() === '' ? null : runWorkDir.trim(),
        ...(definition === undefined ? {} : { definition }),
      })
      if (!result.ok) {
        runError = result.error
        return
      }
      runOpen = false
      runPrompt = ''
      runWorkDir = ''
      void loadWorkflowRuns()
      // 跳运行画面（子路由：`#/workflows/run/<runId>`）；返回按钮回定义页
      location.hash = `#/workflows/run/${result.run.id}`
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err)
    } finally {
      runBusy = false
    }
  }

  function sourceKey(w: Workflow): WebTextId {
    return w.source === 'template'
      ? 'workflows.sourceTemplate'
      : w.source === 'ai'
        ? 'workflows.sourceAi'
        : 'workflows.sourceManual'
  }
</script>

{#if $wfAgent}
  <!--
    ★ D237：内建智能体的编辑页。它是**地址**（`#/workflows/agents/<编排id>/<id|new>`），
    与运行画面同构：切走还能回来、刷新还在、能分享。
  -->
  <WorkflowAgentEditor
    workflowId={$wfAgent.workflowId}
    agentId={$wfAgent.agentId}
    ondone={leaveAgentEditor}
  />
{:else if $workflowRun}
  <!--
    ★ D287：运行画面整页形态**包一层 `.pane.detail-pane`**——它自己的栏头要贴着容器
    顶边，而不是再被 `.main` 的页面留白（24/32）缩进一圈（D239 定的同一条：
    "整页只放一个 pane ⇒ 留白与滚动交给那个 pane"，规则在 `app.css` 的
    `.main:has(> .pane.detail-pane)`）。不包的话栏头是"嵌进去的一块"，与任务页里
    那半个栏头两种高度。
  -->
  <section class="pane detail-pane">
    <WorkflowRunView runId={$workflowRun.runId} />
  </section>
{:else}
  <div
    class="split-layout"
    class:with-detail={detailOpen}
    data-list-key="workflows"
    data-list-label={$t('shell.resizeList')}
    use:paneResize
  >
    <!-- ══════════ 左栏：编排定义列表（标准控件 ListPane：计数 + 搜索 + 五态）══════════ -->
    <ListPane
      countLabel={$t('workflows.listCount', { count: visible.length })}
      searchPlaceholder={$t('workflows.search')}
      {filter}
      onFilter={(v) => (filter = v)}
      loading={$workflowState.loading && $workflows.length === 0}
      loadError={$workflowState.error}
      empty={$workflows.length === 0}
      emptyTitle={$t('workflows.empty')}
      emptyHint={$t('workflows.emptyHint')}
      emptyFiltered={$workflows.length > 0 && visible.length === 0}
      emptyFilteredTitle={$t('workflows.emptyFiltered')}
      emptyFilteredHint={$t('workflows.emptyFilteredHint')}
      onRetry={() => void refresh()}
      retryLabel={$t('common.retry')}
      onEmptyAction={startCreate}
      emptyActionLabel={$t('workflows.new')}
      onClearFiltered={() => (filter = '')}
      clearFilteredLabel={$t('common.clearFilter')}
    >
      {#snippet rows()}
        <ul class="list-stack">
          {#each visible as w (w.id)}
            <ListRow rowClass="wf-row" active={w.id === selectedId} onclick={() => selectOne(w)}>
              {#snippet children()}
                <span class="wf-title ellipsis" title={w.name}>{w.name}</span>
                <span class="list-row-sub wf-sub">
                  <span class="badge">{$t(sourceKey(w))}</span>
                  <span class="faint ellipsis"
                    >{$t('workflows.updated', { time: relativeTime(w.updatedAt, Date.now()) })}</span
                  >
                  <!-- ★ D296：短 id（点一下复制完整 id）——与聊天/任务同一格 -->
                  <EntityId id={w.id} />
                </span>
              {/snippet}
            </ListRow>
          {/each}
        </ul>
      {/snippet}
    </ListPane>

    <!-- ══════════ 右栏：编辑器 / 历史（标准控件 MainArea：栏头 + 窄屏返回 + 空态）══════════ -->
    <MainArea
      empty={!detailOpen}
      emptyTitle={$t('workflows.pickHint')}
      emptyHint={$t('workflows.pickHintHint')}
      backLabel={detailOpen ? $t('workflows.backToList') : undefined}
      onBack={closeDetail}
      title={creating ? $t('workflows.createTitle') : selected?.name ?? ''}
      bodyClass="detail-scroll"
    >
      {#snippet sub()}
        {#if selected && !creating}
          <span class="badge">{$t(sourceKey(selected))}</span>
          <span class="faint"
            >{$t('workflows.updated', { time: relativeTime(selected.updatedAt, Date.now()) })}</span
          >
          <!-- ★ D296：栏头副题里也放一份（列表被窄屏收起时这里是唯一看得到的地方） -->
          <EntityId id={selected.id} />
        {:else if creating}
          <span class="faint">{$t('workflows.templatesLabel')}</span>
        {/if}
      {/snippet}

      {#snippet actions()}
        <!--
          ★ D251：**与智能体编辑页同一条排布与判据**（§2.6：主操作 → 普通动作 → 次操作 → 危险）：
            · 「保存」在最前，且**没改动时置灰**（新建态还要求名字与代码都非空）；
            · 「取消」是次操作（回列表，丢掉草稿）；
            · 「运行 / 删除」只对**已存在**的编排画出来（新建态没有可跑可删的东西）。
          原来这里是"运行 / 删除 / 保存"，既没有取消、保存也恒可用——同一个"新建/编辑"
          动作族里两套规矩，正是这次要收掉的那类分叉。
        -->
        <button
          type="button"
          class="btn btn--primary"
          disabled={busy || !wfDirty}
          title={unresolvedAgentSlots.length > 0
            ? $t('workflows.agentSlotRequired', { names: unresolvedAgentSlots.join(', ') })
            : wfDirty
              ? ''
              : $t('workflows.saveNothing')}
          onclick={() => void save()}
        >
          {$t('workflows.save')}
        </button>
        {#if !creating && selected}
          <button type="button" class="btn btn--secondary" onclick={() => {
            openRun()
          }}>
            {$t('workflows.run')}
          </button>
        {/if}
        <button type="button" class="btn btn--ghost" onclick={closeDetail}>
          {$t('common.cancel')}
        </button>
        {#if !creating && selected}
          <button
            type="button"
            class="btn btn--danger"
            disabled={busy}
            onclick={() => void remove()}
          >
            {$t('workflows.delete')}
          </button>
        {/if}
      {/snippet}

      {#snippet body()}
        {#if creating}
          <div class="wf-setup" data-workflow-setup>
            <strong>{$t('workflows.setupTitle')}</strong>
            <p class="hint">{$t('workflows.setupHint')}</p>
          </div>
          <div class="wf-tpl-row">
            {#each templates as tpl (tpl.key)}
              <button
                type="button"
                class="wf-tpl {formTemplateKey === tpl.key ? 'active' : ''}"
                onclick={() => pickTemplate(tpl)}
              >
                <span class="wf-tpl-name">{tpl.name}</span>
                <span class="wf-tpl-summary">{$t(`workflows.template.${tpl.key}` as never)}</span>
              </button>
            {/each}
          </div>
        {/if}

        {#if detailOpen}
          <div class="field">
            <label for="wf-name">{$t('workflows.nameLabel')}</label>
            <input
              id="wf-name"
              type="text"
              bind:value={formName}
              placeholder={$t('workflows.namePlaceholder')}
              autocomplete="off"
            />
          </div>

          {#if selected && !creating}
            <div class="wf-recent" data-workflow-recent-run>
              <div class="wf-recent-main">
                <span class="wf-recent-label">{$t('workflows.recentRun')}</span>
                {#if recentRun}
                  <span
                    class="badge {workflowRunStatusClass(recentRun.status)}"
                    data-workflow-recent-run-status
                  >{$t(workflowRunStatusKey(recentRun.status))}</span>
                  <span class="faint"
                    >{relativeTime(recentRun.updatedAt, Date.now())}</span
                  >
                {:else}
                  <span class="faint">{$t('workflows.noRecentRun')}</span>
                {/if}
              </div>
              {#if recentRun}
                <a class="btn btn--ghost btn--sm" href={`#/workflows/run/${recentRun.id}`}>
                  {$t('workflows.viewRecentRun')}
                </a>
              {/if}
            </div>
          {/if}

          {#if creating && templateAgentSlots.length > 0}
            <div class="wf-slots" data-workflow-agent-slots>
              <div class="field-head">
                <span class="field-label">{$t('workflows.agentSlotsLabel')}</span>
                <p class="hint">{$t('workflows.agentSlotsHint')}</p>
              </div>
              <div class="wf-slot-grid">
                {#each templateAgentSlots as slot, index (slot)}
                  <div class="field">
                    <label for={`wf-agent-slot-${index}`}
                      >{$t('workflows.agentSlotLabel', { name: slot })}</label
                    >
                    <select
                      id={`wf-agent-slot-${index}`}
                      value={selectedAgentSlots[slot] ?? ''}
                      onchange={(event) => chooseAgentSlot(slot, event.currentTarget.value)}
                    >
                      <option value="">{$t('workflows.agentSlotPlaceholder')}</option>
                      {#each workflowAgents as agent (agent.id)}
                        <option value={agent.name}>{agent.name}</option>
                      {/each}
                    </select>
                  </div>
                {/each}
              </div>
              {#if unresolvedAgentSlots.length > 0}
                <p class="hint wf-slot-pending">
                  {$t('workflows.agentSlotRequired', {
                    names: unresolvedAgentSlots.join(', '),
                  })}
                </p>
              {/if}
              {#if workflowAgents.length === 0}
                <p class="hint">{$t('workflows.agentSlotNoAgents')}</p>
              {/if}
            </div>
          {/if}

          {#if formError}
            <div class="notice bad">{formError}</div>
          {/if}

          <details class="form-disclosure" bind:open={advancedOpen}>
            <summary>
              <span class="form-disclosure-title">{$t('workflows.advancedEdit')}</span>
              <span class="form-disclosure-hint">{$t('workflows.advancedEditHint')}</span>
            </summary>
            <div class="form-disclosure-body">
              <div class="field">
                <label for="wf-code">{$t('workflows.codeLabel')}</label>
                <CodeEditor
                  id="wf-code"
                  bind:value={formCode}
                  rows={creating ? 12 : 16}
                  placeholder={$t('workflows.codePlaceholder')}
                  ariaLabel={$t('workflows.codeLabel')}
                />
              </div>
              <div class="pair-field">
                <div class="field">
                  <label for="wf-task-mode">{$t('workflows.taskInputLabel')}</label>
                  <select id="wf-task-mode" bind:value={formTask}>
                    {#each TASK_MODES as mode (mode)}
                      <option value={mode}>{$t(TASK_MODE_LABELS[mode])}</option>
                    {/each}
                  </select>
                </div>
                <div class="field">
                  <label for="wf-task-hint">{$t('workflows.taskHintLabel')}</label>
                  <input
                    id="wf-task-hint"
                    type="text"
                    bind:value={formHint}
                    placeholder={$t('workflows.taskHintPlaceholder')}
                    maxlength="200"
                    autocomplete="off"
                  />
                </div>
              </div>
            </div>
          </details>

          <!--
            ★ D237：本编排的内建智能体（列表 + 入口）。点「新建 / 编辑」跳到编辑页
            （地址 `#/workflows/agents/<编排id>/<id|new>`）——编辑要整栏放指令与技能，
            所以它是**一页**，不是就地展开。这一节回答的是另一个问题：
            "这条编排里有哪几个人、代码里能写谁"。
          -->
          {#if selected && !creating}
            <WorkflowAgents
              workflowId={selected.id}
              agents={selected.inlineAgents ?? []}
              globalNames={new Set($agents.map((a) => a.name))}
              onedit={(agentId) => editAgent(selected.id, agentId)}
            />
          {/if}

          <!--
            ★ D253（使用者："把其他几个入口都加上"）：**「目录」一节**——编排本身也是一个
            目录（`workflows/<id>/`：`workflow.json` + `agents/`），与智能体编辑页同一个
            组件 `DirSection`（默认收起、点文件名进 `FileViewer` 的原文面改、保存写回）。
            位置照 D252：**主内容之后**（代码编辑器与内建智能体列表之后）。
            新建态同样在、置灰（编排还没建出来，没有目录可看）。
          -->
          {#if creating}
            <DirSection base={null} disabled hint={$t('workflows.dirHint')} />
          {:else if selected}
            <DirSection base={`/api/fs/workflow:${selected.id}`} hint={$t('workflows.dirHint')} />
          {/if}
        {/if}
      {/snippet}
    </MainArea>
  </div>

  <!-- ══════════ 发起运行（平台居中对话框；Esc / 遮罩 / 关闭按钮由组件负责）══════════ -->
  <Modal
    open={runOpen && selected !== null}
    title={$t('workflows.runFormTitle')}
    subtitle={selected?.name ?? ''}
    closeLabel={$t('common.close')}
    onclose={() => (runOpen = false)}
  >
    {#if wfDirty}
      <div class="notice" data-wf-run-save-notice>{$t('workflows.runSavesChanges')}</div>
    {/if}
    {#if runTaskInput.mode !== 'none'}
      <div class="field">
        <div class="field-head">
          <label for="wf-run-prompt">{$t('workflows.promptLabel')}</label>
          <!-- `input.hint` 给了就用它（编排作者自己写的那句），否则用默认说明 -->
          {#if runTaskInput.hint !== ''}
            <p class="hint fs-sm">{runTaskInput.hint}</p>
          {:else}
            <p class="hint fs-sm">{@html $t('workflows.promptHint')}</p>
          {/if}
        </div>
        <textarea
          id="wf-run-prompt"
          rows="4"
          bind:value={runPrompt}
          placeholder={$t('workflows.promptPlaceholder')}
        ></textarea>
      </div>
    {/if}
    <div class="field">
      <label for="wf-run-workdir">{$t('workflows.workDirLabel')}</label>
      <!-- 与「新建任务」「定时任务」同一个控件（.field-row + 浏览… + DirPicker）：
           输入框始终留着（手打永远可用），选择框是"看见目录里有什么"的入口。 -->
      <div class="field-row">
        <input
          id="wf-run-workdir"
          type="text"
          bind:value={runWorkDir}
          placeholder={$t('workflows.workDirAuto')}
          autocomplete="off"
          spellcheck="false"
        />
        <button type="button" class="btn btn--ghost" onclick={() => (runDirPickerOpen = true)}>
          {$t('dirs.browse')}
        </button>
      </div>
      <DirPicker bind:open={runDirPickerOpen} bind:value={runWorkDir} />
    </div>
    {#if runError}
      <div class="notice bad">{runError}</div>
    {/if}
    <svelte:fragment slot="foot">
      <button type="button" class="btn btn--secondary" onclick={() => (runOpen = false)}>
        {$t('common.cancel')}
      </button>
      <button
        type="button"
        class="btn btn--primary"
        disabled={runBusy || (runTaskInput.mode === 'required' && runPrompt.trim() === '')}
        title={runTaskInput.mode === 'required' && runPrompt.trim() === ''
          ? $t('workflows.promptRequired')
          : ''}
        onclick={() => void startRun()}
      >
        {wfDirty ? $t('workflows.saveAndStart') : $t('workflows.startRun')}
      </button>
    </svelte:fragment>
  </Modal>
{/if}

<style>
  /* 列表行两行结构（311/312 批纪律，与 .sched-title/.sched-sub 同款）：
     第一行标题（单行省略五件套）、第二行辅助信息（显式字色/字号 + 单行省略）——
     不写 color/font-size 就会从行里继承，两页的辅助信息颜色不一致。 */
  .wf-title {
  /* D190：截断四行收进全局 `.ellipsis`（markup 里已经带上） */
    display: block;
    font-weight: 600;
  }
  /* ⚠️ 2026-11（D142）：`.wf-sub` 的声明删了——统一走 app.css 的 `.list-row-sub`
     （基线对齐）。原来这里是 `align-items: center`，而这一行开头就是一枚「来源」徽标。 */
  /* 模板卡：名字 + 一句话说明（使用者："给实际有用的编排"——那就要让人一眼看出它做什么） */
  .wf-tpl-row {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }
  .wf-tpl {
    display: flex;
    flex-direction: column;
    gap: 2px;
    text-align: left;
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  .wf-tpl:hover {
    background: var(--surface-hover);
  }
  .wf-tpl.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  .wf-tpl-name {
    font-weight: 600;
    font-size: var(--fs-base);
  }
  .wf-tpl-summary {
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }
  .wf-setup {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin-bottom: var(--sp-3);
  }
  .wf-setup p {
    margin: 0;
  }
  .wf-recent {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .wf-recent-main {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    min-width: 0;
  }
  .wf-recent-label {
    font-weight: 600;
  }
  .wf-slots {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .wf-slots .field-head {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .wf-slots .field-head p {
    margin: 0;
  }
  .wf-slot-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    gap: var(--sp-3);
  }
  .wf-slot-pending {
    margin: 0;
    color: var(--warn, var(--text-dim));
  }
</style>
