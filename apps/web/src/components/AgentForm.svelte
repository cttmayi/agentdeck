<script lang="ts">
  import type {
    Agent,
    AgentExclusiveSkill,
    LocalSkillCandidate,
    MemoryEntryView,
    WorkDirFile,
  } from '../lib/api.ts'
  import {
    agents,
    effectiveDefaultAgentId,
    identity,
    loadError,
    loading,
    localSkillScan,
    loadLocalSkillScan,
    skills,
    deleteAgent,
    deleteExclusiveSkill,
    listExclusiveSkills,
    createAgent,
    loadAgents,
    loadSkills,
    setDefaultAgent,
    updateAgent,
  } from '../lib/stores.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { installFromPathOrUrl } from '../lib/skill-install.ts'
  import { t, tx } from '../lib/i18n.ts'
  import {
    buildSkillPickerOptions,
    isSkillOptionSelected,
    toggleSkillOption as nextSkillSelection,
    type SkillPickerOption,
  } from '../lib/skill-packs.ts'
  // ★ D280：**这一页不再装技能**（安装入口只剩「沉淀设置」里那个"装回"）——随包那两份
  //   现在由启动对账自动装好并挂上，见技能那一格的注释。
  import { readApi, type Workflow } from '../lib/api.ts'
  import { openPlatformManager, showToast } from '../lib/view.ts'
  import { openFileByPlan, readWorkDir } from '../lib/file-actions.ts'
  import { subagentConflictOf } from '../lib/subagents.ts'
  import {
    createWorkflowAgent,
    deleteWorkflowAgent,
    updateWorkflowAgent,
    workflowList as workflows,
  } from '../lib/workflows.ts'
  import PromptField from './PromptField.svelte'
  import DirSection from './DirSection.svelte'
  import ChatMemoryTidy from './ChatMemoryTidy.svelte'
  import EntityId from './EntityId.svelte'
  import FileViewer from './FileViewer.svelte'
  import { previewAgentMemoryPrompt, saveMemories } from '../lib/memory.ts'
  import {
    USER_ENTRY_CHOICES,
    USER_ENTRY_GROUPS,
    actionEntriesOf,
    agentEntries,
    hasAnyEntry,
    hasEntryGroup,
    hasEntry,
    isPlatformMember,
    toggleEntryGroup,
  } from '../lib/members.ts'

  /**
   * **智能体的新建与编辑是同一页、同一套代码**（D249，使用者："按 B 做，我就是要同一页面"）。
   *
   * 合并前是两个文件（`NewAgentForm.svelte` + `AgentDetail.svelte`）：同一张卡、两份
   * markup、两份样式、两份保存逻辑。使用者先要"形状统一"（D248：名字回卡片第一格、
   * 目录一节两页都在、不可用的置灰），再要"就是同一页面"——于是合成这一个组件，
   * 由 `mode` 决定：
   *
   *   · `mode='create'`：`agent` 传一份**空白**的（`blankAgentForForm()`，id 为空），
   *     主操作是「创建」（`data-agent-create`），提交走 POST；
   *   · `mode='edit'`：`agent` 是库里那条，主操作是「保存」（`data-agent-save`），
   *     提交走 PATCH（编排内建智能体的 PUT/PATCH/DELETE 走 workflow 路由）。
   *
   * 只有"对已存在实体才有意义"的东西在新建态被**置灰或不出**：记忆格（置灰）、
   * 独有技能（锁定说明）、目录一节（置灰点不开）、设为默认 / 复制 / 删除（不出）。
   *
   * ⚠️ 别再把新建拆回一个独立组件：两套实现差开过一次（D240/D242/D248 三次都是
   *    在补"两页不一样"），探针 `workflows.agentsNewMatchesAgentForm` 钉着"两页同一张卡"。
   *
   * ══════════════════════════════════════════════════════════════════
   * 智能体编辑（FR-AGENT-19）
   * ══════════════════════════════════════════════════════════════════
   *
   * ══════════════════════════════════════════════════════════════════
   * 这一版重做了**显示**，重点在三件事
   * ══════════════════════════════════════════════════════════════════
   *
   * ★ 2026-10（使用者拍板）：**没有预览页了**——选中即编辑。
   *   没有 hero 头、没有「编辑」按钮、没有查看/编辑两态：右栏进来就是一张
   *   可编辑的卡片（两列网格，对齐「新建私有」），保存 / 取消在底部。
   *
   * ══════════════════════════════════════════════════════════════════
   * 编辑用 PATCH 语义（这一半没变）
   * ══════════════════════════════════════════════════════════════════
   *
   * 只提交**改动过的**字段。整体提交的话，两个人同时编辑时后保存的会把
   * 前一个的改动抹掉——而这里没有并发控制，减少提交面是最省事的缓解。
   * 而且"只改名字却把指令清空"那种坑也不会发生。
   */
  /** `'create'` = 新建（`agent` 传一份空白的），`'edit'` = 编辑（默认）。 */
  export let mode: 'create' | 'edit' = 'edit'
  /**
   * ★ D164：**复制 → 预填一张新建表单**（不是立即落库）。只在 `mode='create'` 时有意义。
   *   传的是 `rawInstructions`（库里存的**原文**）：拿组装后的全文预填，会把平台守则
   *   变成"使用者写的"文本，而副本作为自建智能体不会再组装一次。
   */
  export let prefill:
    | {
        name: string
        instructions: string
        skillIds: string[]
        runtimeKey: string
        entries: string[]
        teamMemberEnabled: boolean
        teamLeadEnabled: boolean
      }
    | undefined = undefined
  /** 新建成功后（父组件决定切到哪儿）。 */
  export let oncreated: () => void = () => {}
  export let agent: Agent
  export let onclose: () => void
  export let onchanged: () => void
  /**
   * ★ 2026-11（D164）：**复制 → 预填一张新建表单**（不是立即落库）。
   *
   * 组件自己不认识"新建"这个状态（它在 `Agents.svelte` 手里），所以这里只把**预填数据**
   * 交出去，由页面切到 `creating`（本组件随之 `mode='create'` 重挂）。
   */
  export let oncopy:
    | ((prefill: {
        name: string
        instructions: string
        skillIds: string[]
        runtimeKey: string
        entries: string[]
        teamMemberEnabled: boolean
        teamLeadEnabled: boolean
      }) => void)
    | undefined = undefined

  /**
   * ★★ 2026-11（D238）：**同一个编辑页服务两种智能体**。
   *
   * `{ kind: 'workflow' }` = 编排内建智能体（`workflows/<id>/agents/<名字>/`，D234）。
   * 使用者要求"编排的（编辑页）要和智能体的编辑页一致，最好复用"——所以复用这一个
   * 组件，只差四处：
   *   · 落库地址（PATCH/DELETE `/api/workflows/:id/agents/:aid`）；
   *   · 没有「CLI」「记忆」两格（`WorkflowInlineAgent` 没有那两个字段，给假控件更糟）；
   *   · 入口**固定只有「编排」**（锁死）；
   *   · 独有技能**只读**（写入口二期接）。
   * 返回按钮改成**常驻**（这一页是把编排详情整块换掉的，不是主从布局）。
   */
  export let scope:
    | { kind: 'agent' }
    | { kind: 'workflow'; workflowId: string; workflowName?: string } = { kind: 'agent' }
  $: isWf = scope.kind === 'workflow'
  $: isNew = mode === 'create'
  /**
   * 能不能点「创建」：名字非空，且（非编排那条时）入口至少勾一个——服务端同样会拒。
   * 编排内建智能体的入口锁死「编排」，所以那一项对它恒成立。
   */
  $: canCreate = draft.name.trim() !== '' && (isWf || hasAnyEntry(draft.entries ?? []))

  let busy = false
  let error = ''

  async function editWithAi(): Promise<void> {
    if (busy || isNew || readOnly || !dirBase) return
    busy = true
    error = ''
    try {
      const workDir = await readWorkDir(dirBase)
      openPlatformManager('agent', { workDir, ephemeral: true })
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  /**
   * ★★ D426：这张表单里**勾上的「本机目录里的技能」**（还没进库的那些）。
   *
   * 勾选只改这一份草稿状态；**保存时**才逐条 `POST /api/skills/install` 收编进库
   * （见 `adoptLocalPicks()`）——使用者定："保存整张表单时才收编"，这样取消表单
   * 不会在库里留下垃圾副本。
   */
  let localPicks: LocalSkillCandidate[] = []

  /**
   * 拉一次「本机目录里的技能」（`GET /api/skills/local-dirs`）。
   *
   * ★ 为什么在这一页也要拉：使用者要的是"智能体选择到这 3 个目录的 skill"——
   *   那些技能还没进库，所以它们不在 `$skills` 里，只能从这条接口拿。
   * ⚠️ 失败**不挡保存**：这一段只是"多给几个可选项"，拉不到就退化成只有库里的技能
   *   （与 D426 之前一样），不该让整张表单变成红字。
   */
  void loadLocalSkillScan()

  // ── 独有技能（2026-11，D111）──
  // 只属于这个智能体的技能文件（agents/<id>/skills/<name>/SKILL.md）。与上面那格
  // 「挂载的技能」（技能库引用）两码事：不进技能库、不进技能页、不可卸载。
  /**
   * ★ D248：这一页底部的「目录」一节该打开哪个目录——
   *   编排内建智能体是 `workflows/<编排>/agents/<名字>/`（接口按 id 找，用 `wf-agent:` scope），
   *   工作区智能体是 `agents/<名字>/`（`agent:` scope）。**两个 scope 后端都有**（D245 的
   *   `fs-scope.ts`），所以这一节对两页是同一条路，不再各写一份。
   */
  $: dirBase =
    scope?.kind === 'workflow'
      ? `/api/fs/wf-agent:${scope.workflowId}/${agent.id}`
      : `/api/fs/agent:${agent.id}`

  let exclusiveSkills: AgentExclusiveSkill[] = []
  let exclusiveLoading = false
  /** 编辑器状态：false = 关；true = 正在编辑已有的一条（name 锁定不可改名）。 */
  let editorOpen = false
  let editingName = ''
  let editingBody = ''
  let exclusiveBusy = false

  // 换了 agent 就重新读（`selected` 是派生值，agent prop 会变）。
  // ⚠️ 用 legacy `$:` 而不是 `$effect`：本组件是 legacy 模式（`export let` + `$:`），
  //    引入 runes 会把整文件切到 runes 模式，`export let` 直接变编译错误。
  // 新建态还没有实体，独有技能/记忆都无处可读（读 `/api/agents/` 只会 404）。
  $: if (!isNew && agent.id !== '') void loadExclusive()

  async function loadExclusive(): Promise<void> {
    exclusiveLoading = true
    try {
      if (scope.kind === 'workflow') {
        // 编排内建智能体的独有技能：`workflows/<wid>/agents/<名字>/skills/`（只读）
        const out = await readApi<{ skills: AgentExclusiveSkill[] }>(
          `/api/workflows/${encodeURIComponent(scope.workflowId)}/agents/${encodeURIComponent(agent.id)}/skills`,
        )
        exclusiveSkills = (out.skills ?? []).map((x) => ({ ...x, body: '' }))
        return
      }
      exclusiveSkills = await listExclusiveSkills(agent.id)
    } catch {
      // ★ 2026-11（使用者："有报错『独有技能读取失败』，没有每个智能体都有独有技能的，
      //   不需要提示"）：读取失败**不提示**——独有技能是可选能力，大多数智能体没有；
      //   读不到就当空列表（静默降级），不许打断使用。
      //   那次报错的真根因：daemon 还是旧版（没有 /api/agents/:id/skills 路由 → 404），
      //   重启后接口正常；但就算将来再遇到这类环境问题，也不该弹 toast 烦人。
      exclusiveSkills = []
    } finally {
      exclusiveLoading = false
    }
  }

  /**
   * ★★ D517（使用者："为什么不用 FileViewer 呢"）：独有技能的正文就交给 **`FileViewer`**——
   * 它本来就是这个东西：Markdown 渲染、原文面直接可编辑、行号、保存写回磁盘。
   * 我上一版自己写了"浮层 + 文本域"，那是重复造一个更差的查看器。
   *
   * 用 **`/api/fs/agent:<id>`** 这个 scope 当 base（与下面「目录」一节同一个）：它按
   * 智能体目录解析、`PUT /file` 能写回，所以 `skills/<名字>/SKILL.md` 是可编辑的原文。
   */
  let editingFile: WorkDirFile | null = null

  async function openEditExclusive(s: AgentExclusiveSkill): Promise<void> {
    const path = `skills/${s.name}/SKILL.md`
    const file: WorkDirFile = {
      path,
      name: 'SKILL.md',
      kind: 'file',
      sizeBytes: 0,
      modifiedAt: 0,
      hasChildren: false,
      managed: false,
    }
    const base =
      scope.kind === 'workflow'
        ? `/api/fs/wf-agent:${scope.workflowId}/${agent.id}`
        : `/api/fs/agent:${agent.id}`
    try {
      const plan = await openFileByPlan(base, path, () => (editingFile = file))
      if (plan.action !== 'viewer') {
        showToast(
          $t(plan.action === 'default-app' ? 'files.openedDefault' : 'files.revealedInFileManager', {
            name: file.name,
          }),
        )
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  async function removeExclusive(s: AgentExclusiveSkill): Promise<void> {
    const ok = await askConfirm({
      title: tx('agents.exclusiveSkillsDeleteTitle'),
      message: tx('agents.exclusiveSkillsDeleteConfirm', { name: s.name }),
      confirmLabel: tx('agents.exclusiveSkillsDelete'),
      danger: true,
    })
    if (!ok) return
    try {
      await deleteExclusiveSkill(agent.id, s.name)
      showToast($t('agents.exclusiveSkillsDeleted', { name: s.name }))
      await loadExclusive()
    } catch (err) {
      showToast($t('agents.exclusiveSkillsDeleteFailed', { error: String(err instanceof Error ? err.message : err) }))
    }
  }

  /**
   * ★ 分批第 207 批：起草者**应该挂**的那条技能的 name（`distilly`）。
   * 从 `/api/identity` 拿，不在前端硬编码——两处写同一个 name，迟早漂。
   * 老 daemon 不带这个字段 ⇒ 退化成"未安装"的通用说法（不编名字）。
   */

  const blankDraft = () => ({
    name: agent.name,
    instructions: agent.instructions,
    skillIds: [...agent.skillIds],
    // ⚠️ 2026-10（使用者的决定）：`reviewerAgentId` / `model` / `workDir` 不再进
    // 编辑草稿——这三个"执行者设定"从界面上整段拿掉了（模型用 CLI 默认；工作目录
    // 是任务级的）。协议字段原样保留，老数据继续有效。
    runtimeKey: agent.runtimeKey,
    /**
     * ★ 分批第 245 批：记忆功能的总开关。
     *
     * ⚠️ 缺省（老记录没有这个键）= **开**：`agent.memoryEnabled !== false`。
     *    写成 `=== true` 会让所有现存智能体在这一版之后"打开页面就显示关着"，
     *    而它们的记忆其实一直在用——那种不一致比没有开关更糟。
     */
    memoryEnabled: agent.memoryEnabled !== false,
    teamMemberEnabled: agent.teamMemberEnabled !== false,
    teamLeadEnabled: agent.teamLeadEnabled === true,
    /**
     * ★ 2026-11（D146）：**入口**（对话 / 任务 / 编排）。
     *
     * 取服务端算好的 `entries`（老记录没有这个字段时 `agentEntries()` 会回退）——
     * 这里**不**再按 `builtin` 猜一遍：那正是 D145 要消灭的分叉。
     * 平台成员这一格是锁着的（只读），但照样显示它现在的接入点：看得见"它能被谁叫"。
     */
    entries: agentEntries(agent),
    // D37：审核标准（只对审核者有意义）
    reviewStandard: agent.reviewStandard ? { ...agent.reviewStandard } : null,
    // ⚠️ 2026-10：这里原来还有行动权限那三个（`allowedActions` / `actionParams` /
    //    `debugActions`）。整个能力从 agent 上撤掉了，草稿里不再有它们——留着只会
    //    让 `buildPatch` 把它们写进一个必然被 400 的请求里。
    //    ⚠️ 2026-11（D123）：动作能力整个退场 ⇒ 这三个字段现在**哪一层都没有**了
    //    （组上也没有），所以连"去组里配"那句指路也过期了。
  })

  /**
   * ★ 分批第 240 批：**记忆的草稿**。
   *
   * 它与 `draft` 一样是"进这一页时拍的一张表"，但**逐条**：每条有自己的 key、
   * 原 id（新加的是 `null`）、正文、类型、置顶、以及"待删除"标记。
   * 保存时它被折算成**差量**（`add` / `remove` / `pin`）——服务端的记忆存储是
   * append-only 的，"改"= 新增一条 + 删掉旧的（不是原地改）。
   *
   * ⚠️ 为什么要一张本地表而不是直接改 `agent.memory`：这一页的写语义是
   *    **表单 + 保存**（与「指令」一致）。逐条即时写会让这一页出现两套写语义，
   *    而"改了没保存"与"保存了没改"都会变得说不清。
   */
  interface MemRow {
    /** 本地稳定 key（`agent.memory` 的 id，或新加时生成的临时串）。 */
    key: string
    /** 库里的 id；`null` = 这一条是本页新加的（保存时进 `add`）。 */
    id: string | null
    kind: 'preference' | 'fact' | 'lesson' | 'commitment'
    text: string
    pinned: boolean
    /** 进这一页时就是这样（用来算差量：只把**真的变了**的放进 patch）。 */
    origPinned: boolean
    /** 被"改"替换/被删掉的旧条目：保存时进 `remove`，界面上划掉。 */
    drop: boolean
  }

  function memoryRows(source: readonly MemoryEntryView[] | undefined): MemRow[] {
    return (source ?? []).map((m) => ({
      key: m.id,
      id: m.id,
      kind: m.kind,
      text: m.text,
      pinned: m.pinned,
      origPinned: m.pinned,
      drop: false,
    }))
  }

  let memRows = memoryRows(agent.memory)
  /** 新加一条用的输入框（类型 + 正文）。 */
  let memNewKind: MemRow['kind'] = 'fact'
  let memNewText = ''
  /** 「预览第一句话」抽屉：`null` = 关着。 */
  let memPreview: string | null = null
  /** 这一轮带进去几条 / 裁掉几条（服务端算的，与真的投递同一个函数）。 */
  /**
   * ★ 分批第 266 批：不再有"被裁掉的条数"（字数预算去掉了，全部带上）。
   *   还留 `chars` 与 `pinned`：它们说明"这一块现在多大、里面几条是置顶的"，
   *   记忆变长时人能看见代价。
   */
  let memPreviewStats: { used: number; chars: number; pinned: number } | null = null
  let memPreviewBusy = false
  /**
   * ★ D248（使用者："智能体的新建和编辑，我想统一化，现在主要差异是智能体的名字和打开目录；
   *   原则还是一样，不可用的部分置灰"）：**名字回到卡片第一格，改名态整个删掉**。
   *
   * 来龙去脉（读代码时的防复发说明）：分批第 269 批把名字搬上标题栏、删掉卡片里的输入框，
   * 理由是"同一个值有两个输入点，迟早出现标题写一个、卡片里是另一个"。那个理由今天仍然
   * 成立——但**两个输入点并不是唯一的解法**：现在名字只在卡片里改（一个输入点），
   * 标题栏只**显示**它（`draft.name`，打字时标题同步跟着变），于是两页（新建 / 编辑）
   * 的卡片格子完全同序：名字 / CLI / 指令 / 技能 / 入口 / 记忆。
   *
   * ⚠️ 别再往标题栏加第二套改名 UI（`renaming` / `renameValue` 已删）：那是把这次的
   *   统一又拆回去，探针 `agents.noRenameEntry` 钉着"没有改名入口"。
   */
  /** ★ 第 260 批：「合并同类」对话框（读它的全部记忆，同义的并成一条）。 */
  let consolidateOpen = false
  let memPreviewError = ''
  let memSeq = 0
  /**
   * ★ 分批第 253 批：标记了但**还没保存**的条数。
   *
   * 「删」不是立刻删——它是"划掉 + 点保存才生效"（与「指令」同一套写语义）。这一点
   * 不写出来就是个坑：使用者点了删、看到卡片还在，就会以为按钮坏了（实测就是这么报的）。
   */
  $: memDroppedCount = memRows.filter((r) => r.drop && r.id !== null).length
  $: memAddedCount = memRows.filter((r) => !r.drop && r.id === null && r.text.trim() !== '').length
  $: memPending = memDroppedCount > 0 || memAddedCount > 0

  /** 记忆脏了没有（只为了禁用/启用"保存"与提示）。 */
  $: memDirty =
    memRows.some((r) => r.drop || r.id === null || r.pinned !== r.origPinned) ||
    memRows.some((r) => {
      const orig = (agent.memory ?? []).find((m) => m.id === r.id)
      return r.id !== null && orig !== undefined && orig.text !== r.text
    })

  const MEMORY_KINDS_UI = ['commitment', 'preference', 'fact', 'lesson'] as const

  /** 界面上"活着"的那些行（被"改"替换掉或被删的旧行不列）。 */
  $: activeMemRows = memRows.filter((r) => !r.drop)
  /** 记住失败（超上限 / 正文太长）时的原话——服务端说的，不自己编。 */
  let memError = ''

  function memMetaFor(row: MemRow): string {
    const orig = (agent.memory ?? []).find((m) => m.id === row.id)
    if (orig === undefined) return $t('agents.memoryMetaNew')
    const used = orig.useCount === 0 ? $t('agents.memoryNeverUsed') : $t('agents.memoryUsed', { n: String(orig.useCount) })
    return used
  }

  /** 悬停里给全文 + 出处（界面上那一行只说正文，出处**不进视线**）。 */
  function memTitleFor(row: MemRow): string {
    const orig = (agent.memory ?? []).find((m) => m.id === row.id)
    const lines = [row.text]
    if (orig !== undefined) lines.push(memMetaFor(row))
    if (orig?.evidence !== undefined && orig.evidence !== '') {
      lines.push($t('agents.memoryEvidence', { run: orig.evidence.slice(0, 6) }))
    }
    return lines.join('\n')
  }

  /**
   * ★ 分批第 253 批（使用者报："记忆我点『删』，没有反应"）：**必须整份重赋值**。
   *
   * 这一页是 legacy 反应式（`$:`），就地改 `row.drop = true` **不会**触发重渲染：
   * 点了「删」数据其实变了、界面纹丝不动。同一个坑在「★ 置顶」上也在（点了星不亮）。
   * 「改」之所以看起来正常，是因为它紧接着**重新赋值了 `memRows`**（顺带把划掉那一行
   * 也画了出来）——也就是说，一个 bug 被另一个副作用暂时遮住了。
   *
   * 判据：改数组里的一项，就要给 `memRows` 一个新数组。
   */
  function patchRow(key: string, next: Partial<MemRow>): void {
    memRows = memRows.map((r) => (r.key === key ? { ...r, ...next } : r))
    memError = ''
  }

  function togglePin(row: MemRow): void {
    patchRow(row.key, { pinned: !row.pinned })
  }

  function addRow(): void {
    const text = memNewText.trim()
    if (text === '') return
    memSeq += 1
    memRows = [
      ...memRows,
      {
        key: `new-${memSeq}`,
        id: null,
        kind: memNewKind,
        text,
        pinned: false,
        origPinned: false,
        drop: false,
      },
    ]
    memNewText = ''
    memError = ''
  }

  /**
   * 「改」= **新增一条 + 删掉旧的那条**。
   *
   * 所以这里做两件事：把旧行标成 `drop`（保存时进 `remove`，界面上划掉），
   * 再补一条**预填原文**的新行（保存时进 `add`）——人改的是这条新的。
   * 为什么不是原地改：记忆是 append-only 的记录，"这条被换掉过"本身是可查的事实。
   */
  function editRow(row: MemRow): void {
    // 先划掉旧的（`patchRow` 会重赋值——别只改 `row.drop`，见上面那段注释）
    patchRow(row.key, { drop: true })
    memSeq += 1
    memRows = [
      ...memRows,
      {
        key: `new-${memSeq}`,
        id: null,
        kind: row.kind,
        text: row.text,
        pinned: row.pinned,
        origPinned: false,
        drop: false,
      },
    ]
    memError = ''
  }

  function removeRow(row: MemRow): void {
    patchRow(row.key, { drop: true })
  }

  /** 把"划掉"的那一行放回原样（**保存前**才有意义——保存之后它就真的删了）。 */
  function undropRow(row: MemRow): void {
    patchRow(row.key, { drop: false })
  }

  /**
   * 预览第一句话（**只读**）：问服务端用**这个 agent 已保存的**指令与记忆渲染一次 ②。
   *
   * ⚠️ 它预览的是**库里的那一份**，不是界面上的草稿——预览与投递必须同一个来源，
   *   否则"我看到的"与"它会收到的"就是两件事。草稿改完点保存，再看这里。
   */
  async function openMemoryPreview(): Promise<void> {
    if (memPreviewBusy) return
    memPreviewBusy = true
    memPreviewError = ''
    try {
      const res = await previewAgentMemoryPrompt(agent.id)
      memPreview = res.text
      memPreviewStats =
        res.memoryUsed === undefined
          ? null
          : {
              used: res.memoryUsed,
              chars: res.memoryChars ?? 0,
              pinned: res.memoryPinned ?? 0,
            }
    } catch (err) {
      memPreviewError = err instanceof Error ? err.message : String(err)
    } finally {
      memPreviewBusy = false
    }
  }

  type Draft = ReturnType<typeof blankDraft>

  /**
   * ★ D249：**新建态的草稿**——与编辑态同一个形状，只是没有"库里那一份"可比。
   *
   * 三处默认值有讲究（D249 合并前住在 `NewAgentForm` 里，别改回去）：
   *   · 指令初值 = 工作区的「默认工作守则」——服务端也会在空指令时预填，但界面上必须
   *     **先看见**（"我什么都没写，它自己长出了规矩"是最难接受的一类，分批第 47 批）；
   *   · `runtimeKey = 'default'`（跟随全局默认，D242）——不要写成 `'claude'`：那会把
   *     当时的默认值烙进记录里，与服务端 `resolveRuntimeKey` 的决定相反；
   *   · 入口：编排内建智能体只有 `'workflow'`（D241，用 `scope.kind` 判而不是 `$: isWf`
   *     ——legacy 模式下 `$:` 在初始化**之后**才跑，用 `isWf` 会先填成三项）。
   */
  function blankNewDraft(): Draft {
    return {
      name: prefill?.name ?? '',
      instructions: prefill?.instructions ?? $identity?.defaultAgentConduct ?? '',
      skillIds: [...(prefill?.skillIds ?? [])],
      runtimeKey: prefill?.runtimeKey ?? 'default',
      // 新建时还没有实体，记忆无处可存 ⇒ 恒关（那一格在新建态是置灰的）
      memoryEnabled: false,
      teamMemberEnabled: prefill?.teamMemberEnabled ?? true,
      teamLeadEnabled: prefill?.teamLeadEnabled ?? false,
      entries: prefill?.entries?.length
        ? [...prefill.entries]
        : scope.kind === 'workflow'
          ? ['workflow']
          : [...USER_ENTRY_CHOICES],
      reviewStandard: null,
    }
  }

  let draft = mode === 'create' ? blankNewDraft() : blankDraft()


  /**
   * ══════════════════════════════════════════════════════════════════
   * 草稿属于**某一个人**：换 agent 就作废
   * ══════════════════════════════════════════════════════════════════
   *
   * `draft` 是进详情时从 `agent` 拷的一份**快照**，而 `Agents.svelte` 是
   * `{#if selected}<AgentDetail agent={selected} …/>{/if}` —— 换一个 agent 时
   * `{#if}` 仍然是真，于是**组件实例被复用**：`agent` 换了，`draft` 还是
   * **上一个人**的。点「保存」会把**上一个人的**名字、指令、角色 PATCH 到
   * 这个人身上（`buildPatch()` 拿 `draft.*` 与**新的** `agent.*` 比，于是这些
   * 字段全都判成"变了"）。这是**改错人**，不是显示错。
   *
   * 判据是 `agent.id` —— 不是 `role`、也不是 `name`：同一个人刷新之后还是同一份
   * 草稿（改到一半被 `loadAgents()` 刷一下不该把输入清空），换人才作废。
   *
   * ⚠️ 在父组件写 `{#key selected.id}` 也能治，但那是**绕过**：组件自己持有了一份
   *    会过期的拷贝，就该由它自己作废。否则换个地方复用这个组件，同一个坑再来一次。
   */
  let draftOwner = agent.id
  $: if (!isNew && agent.id !== draftOwner) {
    draftOwner = agent.id
    draft = blankDraft()
    error = ''
    memRows = memoryRows(agent.memory)
    /*
     * ⚠️⚠️ 2026-11（D158）：**换人时还要把"这一屏的临时状态"一起作废**。
     *
     * 使用者报的：「点改名后，我选中其他智能体，还保持在改名状态」——`renaming` 是组件
     * 自己的状态，`agent` 换了它不变 ⇒ 标题栏还挂着**上一个人的改名输入框**（里面是
     * 上一个人的名字），底下却是新的人。同类的还有几处，一起按"属于某一个人"清掉：
     *
     *   · `consolidateOpen`——「合并同类」对话框里装的是**上一个人的全部记忆**，
     *     留着它再点确认会把那一份合并结果用到新的人身上；
     *   · `editorOpen` / `editingName` / `editingBody`——独有技能的编辑器同理
     *     （里面是上一个人的技能正文，保存会写进**新的人**的目录）；
     *   · `memNewText` / `memPreview*` / `memError`——新的一条记忆的草稿与预览。
     *
     * 判据落在"换人之后标题栏显示的是**新那条**的名字"上（探针 `agents.renameOnSwitch`），
     * 而不是"某个变量是 false"——变量改了但界面没跟上的情况一样要红。
     */
    consolidateOpen = false
    editorOpen = false
    editingName = ''
    editingBody = ''
    memNewText = ''
    memPreview = null
    memPreviewStats = null
    memPreviewError = ''
    memError = ''
    if (mode !== 'create') void loadMemory(agent.id)
  }

  /**
   * ★ 分批第 240 批：**记忆要自己读一次**（详情接口带着它）。
   *
   * ⚠️ 不能指望 `agent.memory` 一定有值：`Agents.svelte` 传给这一页的是
   * **列表接口**那一份（`GET /api/agents`），它只带 `memoryCount`（一条正文都不搬，
   * 列表不该背这个）。所以这一页进来先按 id 读一次详情，把记忆铺进草稿。
   *
   * 第一版就是漏了这一步：界面上「记忆 0 条」，而接口里明明有——预览（它也打接口）
   * 却有内容，探针把这对矛盾量出来了。
   */
  async function loadMemory(id: string): Promise<void> {
    try {
      const detail = await readApi<{ memory?: MemoryEntryView[] }>(
        `/api/agents/${encodeURIComponent(id)}`,
      )
      if (agent.id !== id) return // 中途换人了：这一份不要了
      memRows = memoryRows(detail.memory)
    } catch {
      // 读不到就让那一节保持空的（下一步的保存/报错会说话，不在这里吵）
    }
  }
  void loadMemory(agent.id)

  /**
   * 可选的 runtime —— **从身份接口来，不写死**。
   *
   * ★ 原来是两个写死的 `<option value="claude">` / `"generic"`。那意味着
   *   加一个 runtime（描述表一行 + 适配器包 + 装配表一行）之后，**界面上
   *   根本选不到它**——只有直接调接口才行。而"接口支持、界面没有入口"
   *   是这个仓库里最常见的那类缺陷。
   */
  $: runtimeOptions = $identity?.runtimes.map((r) => r.key) ?? []

  /**
   * 该 runtime 的"未验证"提示；已验证 / 还不知道时**不在表里**。
   *
   * ★ 判据是描述表里的 `evidence`，不是 `runtimeKey === 'generic'`。
   *   写死 runtime 名的那种判断，在加入第三个 runtime 时会**静默失效**：
   *   一个未验证的 CLI 会被显示得像验证过一样——而那正是 `evidence`
   *   这个字段存在的理由。
   *
   * ⚠️ 整张表用 `$:` 先算好（D39），而不是在标记里调函数：函数体里读 `$t`
   *    对编译器是**看不见的依赖**——切语言时那几行不会重渲染。表是 `$:`
   *    算出来的，标记里读表就订阅上了。表里没有这个 key（= 不该提示）
   *    时取值是 `undefined`，与原来返回 `null` 的语义一致（都是假值）。
   */
  $: evidenceWarnings = Object.fromEntries(
    ($identity?.runtimes ?? [])
      .filter((r) => r.evidence !== 'verified')
      .map((r) => [r.key, r.evidenceNote ?? $t('agents.evidenceNoteFallback')]),
  ) as Record<string, string>

  /**
   * ★ D530：这个智能体自带的 subagent 定义在**当前选的 runtime** 上用不用得上。
   *
   * 判定完全在界面做（数据从 daemon 来）：`agent.subagentFiles`（定义文件名）
   * + `$identity.runtimes[].subagents`（每个 runtime 认哪种扩展名）。**切下拉时
   * 警告跟着变**——这就是"编辑页发现冲突"的本体。逻辑在 `lib/subagents.ts`
   * （有单测），这里只负责把输入喂进去。
   */
  $: subagentConflict = subagentConflictOf(agent?.subagentFiles, draft.runtimeKey, $identity)

  /**
   * ★ 分批第 273 批（使用者："内置智能体不能修改，原则上应该『保存』『删除』这些按钮都是置灰的，
   *   其他很多位置不能修改的，也应该要置灰（除了 CLI，应该都不可以改才对）"）：
   *
   * 服务端的事实比使用者记的还严：`PATCH /api/agents/{id}` 对内置 agent **整份拒绝**
   * （`builtin_agent_readonly`，见 `server.ts` 里那段），连 CLI 也改不了；能做的只有
   * 「恢复成默认值」（那是重置，不是编辑），以及 retired 那条（已下线的 skill 审核者）的删除。
   *
   * 而界面上原来把这些都画成**可编辑**：改了再点保存 ⇒ 400。那是本仓库最忌讳的一类——
   * 界面上看着能改、实际改不了。所以这里按事实把整张卡片切成只读态。
   */
  /**
   * ★ 2026-11（D147）：只读态读 **`owner`**（D145 定的唯一判据），不再读 `agent.builtin`。
   *
   * 为什么必须改：`builtin` 与 `owner` 现在已经会分叉——**半内置**（`builtin: true` 但没有
   * 认得出的岗位）与已下线的 `skill-reviewer` 都被判成 `owner: 'user'`（服务端允许改、允许删），
   * 而界面照旧按 `builtin` 判 ⇒ 一行明明能删的智能体在这一页被锁成只读，
   * **看着能改、实际改不了**，还有可能反过来（服务端拒、界面放行）。
   */
  $: readOnly = isPlatformMember(agent)
  $: effectiveRuntimeKey =
    draft.runtimeKey === 'default'
      ? ($identity?.defaultRuntimeKey?.trim() || $identity?.currentRuntime || '')
      : draft.runtimeKey
  $: collaborationRuntimeKnown = effectiveRuntimeKey !== ''
  $: collaborationRuntimeSupported = effectiveRuntimeKey === 'claude'
  $: collaborationRuntimeLocked =
    collaborationRuntimeKnown && !collaborationRuntimeSupported
  $: if (collaborationRuntimeLocked) {
    draft.teamMemberEnabled = false
    draft.teamLeadEnabled = false
  }
  /**
   * 已下线的内置审核者（`skill-reviewer`）：它现在是**普通智能体**（`owner: 'user'`，
   * 能改能删），所以徽标只负责说清"它是那条已下线流程留下的"——不再代表只读。
   */
  $: retiredBuiltin = agent.builtinKind === 'skill-reviewer'
  /**
   * 草稿有没有改动（没改动时「保存」置灰——点了也不会有事发生，那是假按钮）。
   *
   * ⚠️⚠️ **必须把 `draft` / `agent` 当参数传进去**。本组件是 legacy 反应式（`$:`），
   *   编译器靠**语句里静态出现的变量名**判断依赖：写成 `Object.keys(buildPatch())`
   *   一个依赖都没提到 ⇒ 这一句只在初始化时算一次，之后草稿怎么改它都不变 ⇒
   *   「保存」永远置灰、点了毫无反应（探针 273 批量到：保存之后老提示还在、
   *   `reviewStandard` 还是 `still-there`、勾了技能也不落库——三处说的都是这件事）。
   */
  /**
   * ★★ D426：`localPicks` 也算"有改动"——**否则勾了本机技能，保存按钮一直是灰的**。
   *
   *   实测：勾上一条本机技能、点保存，什么都不会发生（按钮 `disabled`，点击被吞掉），
   *   而界面上没有任何解释。这条判据在探针里叫 `agents.localSkillAdopt`：那一版
   *   勾选框 `checkedAfter=true`、`skillsHas=false`、`agentSkillIds=[]`、也没有报错。
   *
   *   ⚠️ `localPicks` 必须**出现在这一句里**：本组件是 legacy 反应式，编译器靠语句里
   *      静态出现的变量名判断依赖（上面那段注释记的就是同一个坑）。
   */
  $: dirty = isDirty(draft, agent, memRows, localPicks)

  function cancelEdit(): void {
    // ★ 2026-10：没有查看态了（选中即编辑，与组页同款）——「取消」= 放弃草稿、
    //   退出这一栏（回到空态）。改动直接丢，不逐个字段回滚。
    onclose()
  }

  /**
   * 草稿有没有改动（`dirty` 的判据，参数化是为了让 legacy 反应式看得见依赖）。
   *
   * ★ D426：`picks`（本机目录里勾上的、还没进库的那几条）也算改动——保存那一下会先把
   *   它们收编进库再把新 id 挂上去，所以"只有勾选、别的都没改"仍然是一次真的要保存的改动。
   */
  function isDirty(dr: Draft, ag: Agent, mr: MemRow[], picks: LocalSkillCandidate[]): boolean {
    return picks.length > 0 || Object.keys(buildPatch(dr, ag, mr)).length > 0
  }

  /** 只把**真的变了**的字段放进 patch。 */
  function buildPatch(dr: Draft = draft, ag: Agent = agent, mr: MemRow[] = memRows): Record<string, unknown> {
    const patch: Record<string, unknown> = {}
    if (dr.name !== ag.name) patch['name'] = dr.name
    if (dr.instructions !== ag.instructions) patch['instructions'] = dr.instructions
    // ⚠️ 2026-11（S4，D127）：`role` 退场 ⇒ 草稿里不再有它，patch 也不再生成。
    // ⚠️ 2026-10：`workDir` / `model` / `reviewerAgentId` 三个设置从界面拿掉了
    // （见 `blankDraft`），PATCH 里不再生成——编辑一个 agent 不会碰它们。
    if (dr.runtimeKey !== ag.runtimeKey) patch['runtimeKey'] = dr.runtimeKey
    // ★ 分批第 245 批：总开关变了才发（保存语义与「指令」一致：一份表单一次提交）
    if (dr.memoryEnabled !== (ag.memoryEnabled !== false)) {
      patch['memoryEnabled'] = dr.memoryEnabled
    }
    const teamMemberEnabled = collaborationRuntimeLocked ? false : dr.teamMemberEnabled
    const teamLeadEnabled = collaborationRuntimeLocked ? false : dr.teamLeadEnabled
    if (teamMemberEnabled !== (ag.teamMemberEnabled !== false)) {
      patch['teamMemberEnabled'] = teamMemberEnabled
    }
    if (teamLeadEnabled !== (ag.teamLeadEnabled === true)) {
      patch['teamLeadEnabled'] = teamLeadEnabled
    }
    if (dr.skillIds.slice().sort().join() !== ag.skillIds.slice().sort().join())
      patch['skillIds'] = dr.skillIds
    /*
     * ★ 2026-11（D146）：入口。按**集合**比（顺序不算改动）——服务端本来就会规范化
     *   次序，拿"数组字面量是否相等"去比会让"点了两下勾选顺序变了"也算 dirty。
     */
    if (dr.entries.slice().sort().join() !== agentEntries(ag).slice().sort().join())
      patch['entries'] = dr.entries
    // 标准按值比较（它是对象，直接比引用永远不相等）
    if (JSON.stringify(dr.reviewStandard) !== JSON.stringify(ag.reviewStandard ?? null))
      patch['reviewStandard'] = dr.reviewStandard
    // ⚠️ 2026-10：这里原来还有三段——行动权限（`allowedActions`）、它的固定参数
    //    （`actionParams`）与调试勾选（`debugActions`）。三者一起撤掉了，从这里提交
    //    它们现在只会得到 400「不认识的字段」。
    //    ⚠️ 2026-11（D123）：动作能力整个退场 ⇒ 这几个键在任何路由上都会被拒。
    //
    //    ★ 那三段里有一条真实的教训值得留在这里（它不再有代码，但换个字段还会
    //      再遇到同样的坑）：当年"按界面上显示的有效值去比"，会让**保存动作本身**
    //      触发一次数据迁移——老数据的有效值来自 `reviewStandard.allowedActions`，
    //      保存时把标准写成新形状，老字段就没了，那份权限在保存的一瞬间消失。
    //      判据必须落在"库里的事实"上，而不是"界面上显示的东西"。
    /**
     * ★ 分批第 240 批：记忆的**差量**（只有 add / remove / pin 三种动作）。
     *
     * 折算规则：
     *   · 新加的（`id === null` 且没被删） ⇒ `add`
     *   · 标了 `drop` 的（被"改"替换掉的、或点了"删"的） ⇒ `remove`
     *   · 置顶开关真的变了 ⇒ `pin`（它是标记，不是内容——所以能有第三种动作）
     *
     * ⚠️ **没有"改正文"这条**：改一条 = 加一条 + 删旧的（界面上的「改」就是这么做的）。
     */
    const add = mr
      .filter((r) => r.id === null && !r.drop)
      .map((r) => ({ kind: r.kind, text: r.text.trim(), ...(r.pinned ? { pinned: true } : {}) }))
      .filter((r) => r.text !== '')
    const remove = mr.filter((r) => r.drop && r.id !== null).map((r) => r.id as string)
    const pin = mr
      .filter((r) => r.id !== null && !r.drop && r.pinned !== r.origPinned)
      .map((r) => ({ id: r.id as string, pinned: r.pinned }))
    if (add.length > 0 || remove.length > 0 || pin.length > 0) {
      patch['memory'] = { add, remove, pin }
    }
    return patch
  }

  /**
   * ★ 2026-10：保存按钮与组页同款，就写「保存」——不做「保存(有改动)」的计数。
   *    （`changedCount` 那一套是给"查看/编辑两态"用的，两态没了它就没意义了。）
   */
  /**
   * ★★ D426：**保存这一下先把"本机目录里勾的那几条"收编进库**。
   *
   * 使用者的决定（讨论时定的）：勾选只是草稿，**整张表单保存时才复制**——
   * 这样取消表单不会在库里留垃圾副本；代价是"装失败"要到点保存这一刻才报，
   * 所以这里的失败要说得足够具体（哪条、哪个目录、为什么）。
   *
   * 为什么是"先装再 PATCH"而不是让服务端在 PATCH 里顺手装：
   *   `PATCH /api/agents` 的白名单与校验是一处很老的契约，往里塞"装技能"这种副作用
   *   等于让一个字段的写入变成两件事；而"装"本身已经有唯一的一条路
   *   （`POST /api/skills/install`），界面照原样打它就行。
   *
   * 返回 `true` = 可以继续保存（要么没有待收编的，要么都装好了）。
   */
  async function adoptLocalPicks(): Promise<boolean> {
    if (localPicks.length === 0) return true
    busy = true
    error = ''
    try {
      const ids: string[] = []
      for (const pick of localPicks) {
        // `runInstall` 那一套在这里不适用（它写的是安装面板的反馈块）；这里要的是
        // 一句能直接摆在这张表单上的错误。
        const result = await installFromPathOrUrl({
          kind: 'path',
          value: pick.dir,
          name: pick.name,
          sourceRef: pick.sourceRef,
        })
        const hit = result.installed.find((one) => one.name === pick.name) ?? result.installed[0]
        if (!hit) {
          const why =
            result.skipped.find((one) => one.name === pick.name)?.reason ??
            result.ignored[0]?.reason ??
            ''
          error = $t('agents.localSkillCopyFailed', { name: pick.name, dir: pick.dir, reason: why })
          return false
        }
        ids.push(hit.id)
      }
      // 收编成功 ⇒ 它们现在就是普通库技能（草稿里的引用换成库里的 id）
      const merged = [...draft.skillIds, ...ids.filter((id) => !draft.skillIds.includes(id))]
      draft = { ...draft, skillIds: merged }
      localPicks = []
      // ★ 写动作成功后界面跟着数据走：库里多了几条 ⇒ 重拉技能列表；那几条也不再
      //   属于"可收编"，重扫那一段。
      await loadSkills()
      await loadLocalSkillScan()
      return true
    } catch (err) {
      // 服务端 / 网络的原话照给（装不进来那句由它说）
      error = err instanceof Error ? err.message : String(err)
      return false
    } finally {
      busy = false
    }
  }

  async function save(): Promise<void> {
    if (busy) return
    if (!(await adoptLocalPicks())) return
    await saveCore()
  }

  async function saveCore(): Promise<void> {
    /*
     * ★ D249：**新建**（`mode='create'`）走 POST——与编辑同一条表单、同一张卡，
     *   只差落库地址与"要不要算 patch"。
     *   ⚠️ 编排内建智能体没有 runtime/入口/审核标准之外的东西：POST 只发名字 + 指令 +
     *      技能 + CLI（D241 起 CLI 是它的真字段）。
     */
    if (mode === 'create') {
      if (!canCreate || busy) return
      const name = draft.name.trim()
      busy = true
      error = ''
      try {
        if (scope.kind === 'workflow') {
          const result = await createWorkflowAgent(scope.workflowId, {
            name,
            instructions: draft.instructions,
            skillIds: draft.skillIds,
            runtimeKey: draft.runtimeKey,
          })
          if (!result.ok) {
            error = result.error
            return
          }
        } else {
          await createAgent({
            name,
            instructions: draft.instructions,
            skillIds: draft.skillIds,
            runtimeKey: draft.runtimeKey,
            reviewStandard: draft.reviewStandard,
            entries: draft.entries,
            teamMemberEnabled: collaborationRuntimeLocked ? false : draft.teamMemberEnabled,
            teamLeadEnabled: collaborationRuntimeLocked ? false : draft.teamLeadEnabled,
          })
        }
        showToast(tx('agents.created'))
        // 关不关、切到哪儿，由父组件决定（它是"正在新建"这个状态的持有者）
        oncreated()
      } catch (err) {
        // 服务端的原话照给（重名那一句由它说，界面不自己编）
        error = err instanceof Error ? err.message : String(err)
      } finally {
        busy = false
      }
      return
    }
    /*
     * ★ D238：编排内建智能体的保存**只发它真有的三个字段**（名字 / 指令 / 技能）。
     *   走 `buildPatch()` 会把 runtime / entries / memory 一起送过去——那些字段
     *   它根本没有（服务端也只会忽略），送出去的东西与实际形状不符。
     */
    if (scope.kind === 'workflow') {
      const changed =
        draft.name.trim() !== agent.name ||
        draft.instructions !== agent.instructions ||
        !sameIdSet(draft.skillIds, agent.skillIds) ||
        draft.runtimeKey !== ((agent as { runtimeKey?: string }).runtimeKey ?? 'default')
      if (!changed) return
      if (draft.name.trim() === '') {
        error = $t('workflows.agentsNameRequired')
        return
      }
      busy = true
      error = ''
      try {
        const result = await updateWorkflowAgent(scope.workflowId, agent.id, {
          name: draft.name.trim(),
          instructions: draft.instructions,
          skillIds: draft.skillIds,
          // ★ D241：CLI 也是它的真字段（执行器按它解析 backend）
          runtimeKey: draft.runtimeKey,
        })
        if (!result.ok) {
          error = result.error
          return
        }
        showToast($t('workflows.agentsSaved'))
        onchanged()
        onclose()
      } catch (err) {
        // 服务端的原话照给（比如本编排内重名那句）
        error = err instanceof Error ? err.message : String(err)
      } finally {
        busy = false
      }
      return
    }
    const patch = buildPatch()
    if (Object.keys(patch).length === 0) {
      return
    }
    busy = true
    error = ''
    /**
     * ⚠️⚠️ 这两个基准值必须在**发请求之前**取，不能在 `await` 之后取。
     *
     * `updateAgent()` 内部会 `loadAgents()`（见 `lib/stores.ts`），store 一刷新，
     * 这个组件的 `agent` prop **当场就是服务端那一份**了——所以"服务端有没有改写"
     * 这件事，用 `await` 之后的 `agent` 去比**永远比出来相等**（自己跟自己比）。
     * 第一版就是这么写的：代码在、条件不成立、界面纹丝不动。探针把它量出来了
     * （`fold.editorVsApiSamples`：接口那份有正文、输入框里没有），这是"断言写了、
     * 但被比较的两边其实是同一个东西"那类缺陷的又一例。
     */
    const intendedInstructions =
      (patch['instructions'] as string | undefined) ?? agent.instructions
    const hadLegacyStandard = draft.reviewStandard !== null
    try {
      const updated = await updateAgent(agent.id, patch)
    /**
     * ★ 分批第 240 批：保存成功之后用**服务端返回的那份记忆**重铺草稿。
     *
     * 两个理由：① "改 = 加一条 + 删旧的"之后，界面上那些划掉的旧行不该再留着；
     * ② 这期间聊天里可能又记了一条（别的入口在写）——不重铺就看不到它，
     *   而"它记得什么"这件事必须只有一份真相（服务端那份）。
     */
    memRows = memoryRows((updated as { memory?: MemoryEntryView[] }).memory)
      /**
       * ★ 分批第 250 批：有"已经记过所以没加"的条目就**说出来**。
       *   不说的话表现为"我加了一条，保存后又不见了"——而它其实一直在库里。
       */
      const skipped = (updated as { memorySkipped?: string[] }).memorySkipped ?? []
      if (skipped.length > 0) {
        showToast($t('agents.memorySkipped', { n: String(skipped.length) }))
      }
      /**
       * ★★ 2026-10-19：**服务端会在保存时顺手改写两个字段，所以这里必须把它的返回值收下。**
       *
       * ══════════════════════════════════════════════════════════════════
       * 它在改写什么（`apps/daemon/src/server.ts` 的 `foldInOnSave`）
       * ══════════════════════════════════════════════════════════════════
       * 老数据里"判断依据写在 `reviewStandard` 字段里"的审核者，保存一次就会被
       * 并进「指令」（正文一字不变）、老字段清成 `null`。也就是说：**我们发出去的
       * 是 `{name}`，回来的那一份里 `instructions` 已经变了**。
       *
       * ══════════════════════════════════════════════════════════════════
       * 两轮代价（都是探针在真浏览器里量到的，不是推演）
       * ══════════════════════════════════════════════════════════════════
       * `draft` 是进详情时拍的一份快照，只在**换人**（`agent.id` 变）时作废——
       * 保存同一个人不刷新它。于是：
       *   ① 并进来的那段正文**在界面上看不见**（那一格还是旧的指令）——
       *      使用者没法确认"我的判断依据还在"；
       *   ② 更糟：他在那格旧文字上接着改一个字再保存 ⇒ `buildPatch()` 判成
       *      "指令变了"，把**不带正文**的那份写回去，而老字段已经被清空 ⇒
       *      并进来的那段判断依据**再也回不来**。第二轮的形状是"老字段又被整份
       *      PATCH 回去"（`draft.reviewStandard` 还是老对象 ⇒ `buildPatch` 判成
       *      它变了），界面上那条老提示重新出现——**平台刚做的清理被界面自动撤销**。
       *
       * ══════════════════════════════════════════════════════════════════
       * 为什么这是"收下返回值"而不是"每次保存后重读一遍 agent"
       * ══════════════════════════════════════════════════════════════════
       * 重读会把**使用者正在改的东西**也一起覆盖（"改到一半被列表刷新清空"）。这里
       * 只认**服务端改过的那两处**：判据是"回来的那份 ≠ 我们本来要它存的那份"，
       * 普通保存回来的就是我们发出去的值 ⇒ 一个字段都不会被动。
       * ⚠️ 以后服务端再加"保存时顺手改写"的字段，就要在这里多收一个——那条
       *    `foldInOnSave` 的注释里写着"三个不收工的地方"，它是唯一一处保存期改写。
       */
      const adoptedInstructions =
        updated.instructions !== intendedInstructions ? updated.instructions : draft.instructions
      // 老字段被清掉（并进「指令」）⇒ 草稿里那个对象也得跟着清，否则下一次保存
      // 会把刚清理掉的形状整份写回去（上面 ② 那条）。
      // ⚠️ 只在"这次请求没带 `reviewStandard`"时收：带了就是使用者自己在写它
      //    （服务端那种情况**刻意不并**，见那三个不收工的地方），回来的那份就是
      //    他写的那份，草稿不该被它替掉。
      const legacyCleared =
        patch['reviewStandard'] === undefined &&
        (updated.reviewStandard ?? null) === null &&
        hadLegacyStandard
      if (adoptedInstructions !== draft.instructions || legacyCleared) {
        // ⚠️ **整份赋值**，不是逐字段改（`draft.instructions = …`）。本组件是
        //    **legacy 模式**（`export let agent`，没有 runes），"给对象里的一个字段
        //    赋值会不会让界面重渲染"取决于编译产物：第一版就是逐字段改的，
        //    服务端那份被收进了草稿对象、**界面却纹丝不动**（探针量到
        //    `fold.editorShowsMerged` 仍然红），而使用者接着在那格旧文字上打字会把
        //    刚收下的那段正文**覆盖掉** ⇒ 再保存一次判断依据就没了。
        //    整份赋值在任何模式下都作废草稿，用最不容易漂的那条路。
        draft = {
          ...draft,
          instructions: adoptedInstructions,
          reviewStandard: legacyCleared ? null : draft.reviewStandard,
        }
      }
      showToast(tx('agents.saved'))
      onchanged()
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  /** 删除（2026-11）：先确认，再删；删完退出这一栏（列表已随 store 刷新）。 */
  async function remove(): Promise<void> {
    if (scope.kind === 'workflow') {
      /*
       * 编排内建智能体的删除（D237 使用者拍板"只点名、不拦"）：代码里还引用着这个
       * 名字时，确认框多说一句——那句是**扫出来的事实**（工作流代码里出现 `'<名字>'`），
       * 扫不到就不说。
       */
      const code = $workflows.find((w) => w.id === scope.workflowId)?.code ?? ''
      const referenced = code.includes(`'${agent.name}'`)
      const ok = await askConfirm({
        title: $t('workflows.agentsDelete'),
        message: referenced
          ? $t('workflows.agentsConfirmDeleteUsed', { name: agent.name })
          : $t('workflows.agentsConfirmDelete', { name: agent.name }),
        confirmLabel: $t('workflows.agentsDelete'),
        danger: true,
      })
      if (!ok) return
      busy = true
      error = ''
      try {
        const result = await deleteWorkflowAgent(scope.workflowId, agent.id)
        if (!result.ok) {
          error = result.error
          return
        }
        showToast($t('workflows.agentsDeleted'))
        onchanged()
        onclose()
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
      } finally {
        busy = false
      }
      return
    }
    const ok = await askConfirm({
      title: tx('agents.confirmDeleteTitle'),
      message: tx('agents.confirmDeleteBody', { name: agent.name }),
      confirmLabel: tx('agents.confirmDelete'),
    })
    if (!ok) return
    error = ''
    try {
      await deleteAgent(agent.id)
      onclose()
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
  }

  /** 两个 id 集合是否相同（顺序无关）——编排那条保存时的脏态判定用。 */
  function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false
    const set = new Set(b)
    return a.every((x) => set.has(x))
  }

  /**
   * 「恢复成默认值」（2026-10，定稿第 ② / ⑥ 条）：把内置 agent 的指令/名字/技能集合
   * 恢复成平台默认。
   *
   * 为什么必须有这个按钮：平台升级**不覆盖**使用者改过的指令（那是他的资产），
   * 所以"改坏了想回原样"必须有一条路——没有它的话，唯一的办法是删了重建，而它**删不掉**。
   */
  /**
   * ★ 2026-11（D159）：把这条设成**默认执行者**（新建任务页的预选）。
   *
   * 从列表行搬过来的：失败必须有可见反馈——"设为默认"失败的样子与成功**一模一样**
   * （徽章不动），不报出来使用者会以为设上了（行内那颗当初就是为这个补的 try/catch）。
   */
  async function makeDefault(): Promise<void> {
    error = ''
    busy = true
    try {
      await setDefaultAgent(agent.id)
      showToast($t('agents.setDefaultDone', { name: agent.name }))
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  /**
   * ★★ 2026-11（D160）：**复制这条智能体**（平台成员与自建都行）。
   *
   * 它替掉了两颗按钮（「恢复成默认值」/「改为普通智能体」）：想改口吻就改**副本**，
   * 原件永远干净——平台那条不会"变成你的"，也不会触发平台重新出厂一条。
   *
   * ⚠️ 复制成功后**选中副本**（而不是留在原件上）：使用者的意图是"去改那份抄本"，
   *    停在这儿会让人以为没成功（列表里多了一条，但不是当前这条）。
   *    这一步由父组件的 `onselect` 完成——组件自己不认识列表。
   */
  async function copyAgent(): Promise<void> {
    error = ''
    busy = true
    try {
      /*
       * ★★ 2026-11（D164）：复制**不再是一个立即落库的动作**（使用者："复制智能体，
       *   属于新建状态，点保存才保存"）。它现在只是"把这条的配置**预填**进一张新建表单"：
       *     · 拉一次详情拿 `rawInstructions`（**原文**——列表接口给的是组装后全文，
       *       用它预填会把平台守则变成"使用者写的"文本）；
       *     · 把预填数据交给页面（`oncopy`），由页面切到"正在新建"。
       *   ⇒ 换言之：**想反悔就点取消**，一条记录都不会多。落库仍然走 `POST /api/agents`
       *     （连同它自己的校验与重名检查）。
       */
      const detail = await readApi<{
        name: string
        rawInstructions?: string
        instructions: string
        skillIds: string[]
        runtimeKey: string
        entries?: string[]
        teamMemberEnabled?: boolean
        teamLeadEnabled?: boolean
      }>(`/api/agents/${encodeURIComponent(agent.id)}`)
      oncopy?.({
        name: detail.name,
        instructions: detail.rawInstructions ?? detail.instructions,
        skillIds: detail.skillIds ?? [],
        runtimeKey: detail.runtimeKey,
        // 副本是普通智能体：入口只取它**能配**的那三项（`action:` 不属于它）
        entries: (detail.entries ?? []).filter((e) => ['chat', 'task', 'workflow'].includes(e)),
        teamMemberEnabled: detail.teamMemberEnabled !== false,
        teamLeadEnabled: detail.teamLeadEnabled === true,
      })
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  /**
   * ★ 2026-11（D153）：这个成员被**平台动作**叫着的那些接入点（`action:<id>`）。
   *
   * 以前它们只活在服务端判据里，界面上一个字都没有——"这条平台成员到底被什么叫着"
   * 只能靠猜。现在直接摆出来（徽标，不可勾：平台自己发起，勾了也没有东西会用到）。
   */
  $: actionEntries = actionEntriesOf(agent)

  $: attached = $skills.filter((s) => agent.skillIds.includes(s.id))
  /**
   * 能挂上去的 skill。
   *
   * ★ 2026-10：库里**每一条都能挂**（"不可选"这个概念随"本地技能目录改成显式
   *   安装"一起撤掉了）——所以这里就是全部技能。以前要在这里判 `selectable`，
   *   是因为本地目录那条可能"来源目录取消了勾选"而变得不可选；现在装进来的
   *   就是一条普通技能，没有这回事了。
   */
  $: pickableSkills = $skills

  /**
   * ★★ D448（使用者："内置智能体 和 自建智能体，挂载的技能的显示不一样呢，不共代码？"）：
   *   **这一格原来写着两段 markup**（`{#if readOnly}` 一份、`{:else}` 一份），于是
   *   "同一套控件、只是锁住"这个目标只落在了 `disabled` 上，其余三处已经分叉：
   *   只读那段没有"技能库还空着"的提示、没有「本机目录里的技能」、类名也不带 `locked`。
   *
   * 现在只有一段：**同一个 `{#each}`、同一套 `.skill-option`**，两处差异全部收进三个算子里：
   *   · `shownSkills`  —— 显示哪些（只读 = 它真挂着的，可写 = 库里的全部候选）；
   *   · `isMounted`    —— 勾没勾（只读读 `agent.skillIds`，可写读 `draft.skillIds`）；
   *   · `disabled`     —— 能不能点（= `readOnly`）。
   *
   * ⚠️ 只读态为什么只列"已挂的"：内置智能体的技能走的是**独有技能**（`agents/<id>/skills/`），
   *   `skillIds` 是空的——照旧列"库里全部候选"会画出一列**一个都没勾**的勾选框，
   *   而那一格问的其实是"它挂了什么"。候选清单只对**能勾的人**有意义。
   */
  $: selectedSkillIds = readOnly ? agent.skillIds : draft.skillIds
  $: shownSkillOptions = buildSkillPickerOptions(pickableSkills, selectedSkillIds, readOnly)

  /** 勾上/取消一条库技能或整个技能包（只改草稿；只读态根本点不动）。 */
  function toggleSkillOption(option: SkillPickerOption): void {
    if (readOnly) return
    draft.skillIds = nextSkillSelection(option, draft.skillIds)
  }

  /**
   * ★★ D426：这一段里**可勾的本机技能**（还没进库的那些）。
   *
   * · 只读智能体（平台成员）不显示这一段——它们的挂载由平台维护，勾了也存不进去
   *   （服务端 400），和上面那份 `locked` 勾选框是同一个道理；
   * · daemon 已经把"库里已有同名"的剔除了（使用者定），所以这里与 `pickableSkills`
   *   天然不重叠，不会出现"两条一样的东西"。
   * ⚠️ 拉不到时它自然是空的 ⇒ 退回 D426 之前的样子（只有库里的技能），**不挡保存**；
   *   但"拉不到"这件事要在那一格里说出来（见 picker 下面的 notice）——静默变成空，
   *   使用者会以为"我的技能这儿根本没有"。
   */
  $: localPickable = readOnly ? [] : $localSkillScan.skills

  /**
   * 勾上/取消一条"本机目录里的技能"（只改草稿；保存时才收编，见 `adoptLocalPicks()`）。
   *
   * ⚠️ **不读事件的 `checked`**，按当前状态翻面就行：`onchange` 走的是 Svelte 5 的
   *    事件委托，`event.currentTarget` 在委托时**不是那个勾选框**（拿到的是挂监听的根），
   *    于是 `currentTarget.checked` 是 `undefined` ⇒ 勾上被当成"取消"，一次都收编不了
   *    （探针 `agents.localSkillAdopt` 就是这么量出来的：勾了、保存了，库里什么都没有）。
   */
  function toggleLocalPick(entry: LocalSkillCandidate): void {
    // ⚠️ 整份赋值（本组件是 legacy 模式，就地改数组不触发重渲染）
    localPicks = localPicks.some((pick) => pick.dir === entry.dir)
      ? localPicks.filter((pick) => pick.dir !== entry.dir)
      : [...localPicks, entry]
  }
  /*
   * ⚠️ 2026-11（S4，D127）：这里原来判 `role === 'reviewer'`（只对审核者显示那一段）。
   *   **角色退场** ⇒ 没有"谁是审核者"；那一段改成按"它身上有没有老标准正文"决定
   *   （那才是这件事唯一的事实依据）。
   * ★ D295：那个中间变量 `isReviewer` 又没了——判据只剩"有没有老正文"一条，
   *   多一个别名只会让人以为它还在判角色。
   */

  /**
   * ══════════════════════════════════════════════════════════════════
   * 老数据那份「审核标准」：**不再有单独一段**，它归到「指令」那一栏里
   * ══════════════════════════════════════════════════════════════════
   *
   * ★ 使用者的要求（原话）：「移除审核智能体的『审核标准』」。这一步之所以能删，
   *   是因为判断依据已经并进 ② 身份（= 那个 agent 的「指令」）：界面上一件事
   *   只该有一个出处，而留一段"标准"只会让人在两个框之间来回搬文字。
   *
   * ⚠️ 老数据的 `Agent.reviewStandard.body` 还在：它会由服务端在**保存时**并进
   *   「指令」并清掉（`foldInOnSave`）。所以这里只做一件事：**在保存之前预告**，
   *   否则"保存之后我的指令怎么多了一段"就是一次没预告的改动。
   *
   * ★ D295：这一段原来还有两颗东西，都删了：
   *   ① `legacyFromSkills`（"正文来自挂载的 skill"）——挂载的 skill 早已不再被当成
   *      判断依据的正文（`{{standards}}` 变量已退役，`resolveReviewStandard` 也随
   *      `adopt-from-skills` 端点一起删了）。留着这条判据就是让界面按一个不存在的
   *      投递路径说话。
   *   ② "去只读态点那颗「并进」按钮"——那颗按钮随 2026-10 的改版没了，端点也删了。
   *      现在唯一的路就是**在编辑页点一次保存**，提示里也这么说。
   */
  $: legacyStandardBody = agent.reviewStandard?.body ?? ''
  /** 这份判断依据还走在老形态上（内联老标准）⇒ 保存时会被并进「指令」 */
  $: legacyStandardPending = legacyStandardBody !== ''

  /**
   * ══════════════════════════════════════════════════════════════════
   * 执行者的详情里**没有**工具那一段了
   * ══════════════════════════════════════════════════════════════════
   *
   * ★ 使用者的要求（原话）：「执行智能体不支持"行动"，去掉」。
   *
   *   他在「智能体」页选「助手」、点「编辑」，看到的是那一栏「可挂载的工具组」。
   *   先撤掉勾选栏，再整段撤掉——**两段都撤的理由不一样**：
   *     ① 勾选栏是"能改"，撤掉之后这一段只剩"能看"；
   *     ② 而"能看"那半截对一个使用者**永远是同一句空话**：`toolIds` 只能由
   *        `PUT /api/agents/:id/tools` 写，而那条接口没有界面、CLI 和 MCP 都
   *        没有入口（查过 `apps/cli`、`apps/mcp`，一处引用都没有）。所以它对他
   *        建的每个智能体都会一直显示"还没挂任何工具"——而"还没"是在许诺一件
   *        界面做不到的事，正是这一轮误解的来源。
   *
   * ★★ **后续（已做完）**：使用者随后定了"不需要挂载，因为我已经移除了此功能"，
   *    于是那条链**整个清掉了**，这一段的"后果"不再是"悬着的事"：
   *      - `Agent.toolIds` 从协议里删除（老数据不用迁移：`Agent` 不是 strict）；
   *      - `PUT /api/agents/:id/tools` 删除；
   *      - `executor.ts` 里"把挂载的脚本送进工作目录"那段与
   *        `syncInjectedTools` / `removeInjectedTools` 一起删除；
   *      - 「工具」页的「被哪些执行者挂载」那一列、以及"卸载被拒"那条分支删除
   *        （卸载现在一律放行——那条拒绝是一把**没有钥匙的锁**：它叫人"去摘掉"，
   *        而摘掉的地方已经不存在了）。
   *
   *    恢复界面入口：把这一段、`{#if editing}` 那个勾选栏，以及上面这一整条链
   *    一起加回来（见 `packages/protocol/src/entities.ts` 里 `Agent` 上那段说明）。
   */
</script>

<!--
  ★ D249：**一个表单**，`id` 只在新建态给（`new-agent-form`）——探针按这个 id 认
  "新建视图那张表单"，编辑态按 `.agent-form` / `[data-agent-save]` 认。原来新建与编辑
  是两个组件，各有一个 `<form>`；合并后同一时刻只存在这一个，所以 id 不必再靠
  "两页各钉一个"来区分，只留新建那一个（判据要它）。
-->
<form
  class="agent-form"
  id={mode === 'create' ? 'new-agent-form' : undefined}
  onsubmit={(e) => {
    e.preventDefault()
    void save()
  }}
>
  <!--
    ══════════════════════════════════════════════════════════════════
    ★ 2026-10（使用者拍板）：**没有预览页了**——选中即编辑：没有 hero 头、没有
    「编辑」按钮，进来就是一张可编辑的卡片，保存 / 取消在底部。查看态那一整套
    （只读值、chips、老标准的详情展示与一键并进按钮）随这次改造一起删了。
    ══════════════════════════════════════════════════════════════════
  -->
  <!--
    ★ 分批第 269 批（使用者："只是先要有类似任务和聊天那页的 Title 顶栏"）：
    **栏头** = 标题（名字 + 角色徽标 + 改名）+ 一行副题 + 右侧一条工具条。
    与任务页 / 聊天页那一排同一种长相（`.detail-head` 的样式在 `app.css`，那条工具条
    与顶栏、聊天页那排是同一套）。

    ★ 保存 / 取消 / 删除**从页面底部上移到这里**：
      · 这一页是一整页滚动，"保存"经常滚出视口；
      · 任务页的「沉淀技能 / 删除任务」本来就在栏头——同一个位置放同一类动作用户不用找。
    ⚠️ 「保存」仍是 `type="submit"`：表单里按 Enter 提交的行为没有变。
    ⚠️ 改名只改**草稿**（与卡片里其它字段一致）：点「保存」才写库。
  -->
  <header class="detail-head agent-head">
    <!--
      ★ 2026-11（D156）：**窄屏的规范出口**。`.back-to-list` 在宽屏是 `display:none`
      （列表就在左边），≤72rem 时由 `app.css` 的断点显示——与任务页那颗「← 返回列表」
      是同一个类、同一套行为。
      ⚠️ 改之前窄屏只能靠动作里那颗「取消」出去，而「取消」的语义是"放弃改动"，
        读起来不像"回到列表"（探针曾把这件事记成一条事实：侧边栏那一项在选中态下是空操作）。
    -->
    <!--
      ★ 2026-11（D156/D247）：`.back-to-list`（窄屏那颗）必须留在 `.detail-head` 这一层——
      断点里那条 `grid-column: 1 / -1` 只在它是**网格子项**时生效（窄屏要它独占第一行）。
      常驻那颗（编排内建智能体）相反：它进 `.head-nav` 与标题同一行，见下面那段注释。
    -->
    {#if !isWf}
      <button type="button" class="btn btn--ghost btn--sm back-to-list" data-agent-back onclick={onclose}>
        {$t('agents.backToList')}
      </button>
    {/if}
    <!--
      ⚠️⚠️ 2026-11（D157）：**标题与副题必须包在同一个格子里**（`.detail-head-main`）。
      `.detail-head` 是两列网格（`minmax(0,1fr) auto`）：不包的话它们是**三个并列的网格子项**
      ⇒ 自动排布把 h2 放进第 1 行第 1 列、**副题（CLI / 记忆 / 技能数）落进第 1 行第 2 列**
      （也就是动作那一格），而动作被挤到第 2 行左边。使用者一眼看出的就是这件事：
      "「CLI：default · 记忆 0 条 · 0 个技能」的位置不对，放副标题的位置？"
      `MainArea` 那半边在 D139 已经这么包了，这一页是**自己渲染栏头**（改名输入 / 只读态 /
      脏态都在组件内部），所以漏了这一步。
    -->
    <div class="detail-head-main">
    <!--
      ★ 2026-11（D247）：**常驻返回与标题同一行**（按钮在左、标题块在右）。
      使用者报："『返回编排』的下面是智能体名字，应该是（名字）在右边"。
      根因：常驻返回原来是 `.detail-head` 这个两列网格的**直接子项**，抢到第 1 行第 1 列，
      而 `.detail-head-main` 又被钉在 `grid-column: 1` ⇒ 标题只能排到第 2 行（按钮下面）。
      现在按钮与标题块一起进 `.head-nav`（左列里的一行）。**不要**再把它放回网格直接子项。
      ⚠️ D285：这句话原来还写着"与 `WorkflowRunView` 栏头（那颗返回也在标题同一行）一致"——
      那句是**错的**：那一页当时既没有 `.head-nav`、也没有 `.detail-head-main`，返回按钮
      塞在 `.detail-sub` 里（使用者："你看看编排任务标题栏，明确不符合设计"）。那边已经按
      这一份骨架改齐了，所以"一致"现在才成立。
      ⚠️ `.back-to-list`（窄屏那颗）反而必须留作直接子项——见上面那段。
    -->
    <div class="head-nav">
      {#if isWf}
        <button
          type="button"
          class="btn btn--ghost btn--sm"
          data-wf-agent-back
          onclick={onclose}
        >{$t('workflows.agentsBack')}</button>
      {/if}
      <div class="head-text">
      <!--
        ★ D248：标题只**显示**名字（`draft.name`，卡片里改，打字时这里跟着变）。
        原来这里还有一个「改名」入口 + 就地输入框（分批第 269 批的形态）——两页统一之后
        名字只有卡片里一个输入点，标题栏不再需要第二套编辑态。
      -->
      <h2>
        {#if isNew}
          <!-- 新建态：标题是这一页的用途（④ 新建视图的规矩：标题「新建 X」） -->
          <span class="agent-head-name ellipsis" data-agent-new-title>{$t('agents.newTitle')}</span>
        {:else}
        <span class="agent-head-name ellipsis" data-agent-head-name>{draft.name}</span>
        {/if}
        <!--
          ⚠️ 2026-11（D155）：这里原来给自建的智能体挂一枚「智能体」徽标。使用者："智能体的
          徽标就不显示了吧，**都是智能体**"——一枚人人都有的徽标不区分任何东西，纯噪点。
          现在标题栏只在**平台成员**（与已下线的审核者）身上留一枚徽标，因为那一条确实需要
          一个"它由平台维护"的记号。
        -->
        {#if !isNew && (readOnly || retiredBuiltin)}
          <!--
            ★ 分批第 275 批（使用者："为什么起草者显示的是『平台内置：删不掉，只能「恢复成
              默认值」』"）：那**是一整句解释塞在徽标的位置上**。它写于 2026-10，那时这一页
              真的既没有删除按钮、也没有技能那一格，所以要把"缺了什么"说出来。
              现在两件事都变了：栏头就有「恢复成默认值」和「关闭」两颗按钮（"只能"不成立），
              而整份只读的原因也不是"删不掉"，是"平台维护"（273/274 批定的口径）。
              ⇒ 徽标回到徽标该有的长度（两个字），整句进 `title`。
            -->
          <span
            class="badge in_review"
            data-agent-builtin-badge
            title={agent.builtinKind === 'skill-reviewer'
              ? $t('agents.retiredReviewerBadgeTitle')
              : $t('agents.builtinBadgeTitle')}
            >{agent.builtinKind === 'skill-reviewer'
              ? $t('agents.retiredReviewerBadge')
              : $t('agents.builtinBadge')}</span
          >
        {/if}
      </h2>
    <!-- ⚠️ D428：这里原来挂着一个解释 `default` 三级解析的 `title`，随词条一起删。 -->
    <p class="detail-sub" data-agent-head-sub>
      {#if isNew}
        {#if scope.kind === 'workflow'}
          <span class="faint">{$t('workflows.agentsOfWorkflow', { name: scope.workflowName ?? '' })}</span>
        {/if}
      {:else if isWf}
        {$t('workflows.agentsHeadSub', {
          name: (scope.kind === 'workflow' ? scope.workflowName : '') ?? '',
          n: String(draft.skillIds.length),
        })}
      {:else}
        {$t('agents.headSub', {
          cli: draft.runtimeKey === 'default' ? $t('agents.runtimeFollowDefault') : draft.runtimeKey,
          memory: draft.memoryEnabled
            ? $t('agents.headMemoryOn', { n: String(activeMemRows.length) })
            : $t('agents.headMemoryOff'),
          // ★ D335：编辑时是活数（勾一条 +1）——所以取"选中的库引用 + 独有技能"，
          //   不能直接用服务端的 `skillCount`（那份是打开页面那一刻的数）。
          skills: String(draft.skillIds.length + (agent?.exclusiveSkillCount ?? 0)),
        })}
        <!-- ★ D298：短 id（点一下复制完整 id）——与聊天/任务/技能/编排/定时任务同一条规矩。
             只放在**栏头副题**里：列表行那份副信息已经挤了四样（指令摘要 + 技能数 +
             记忆数 + runtimeKey），再加一格会把"扫列表"变成"读小字"。
             ⚠️ 新建态没有实体，所以没有 id 可放（那时 `agent` 是空白基准值）。 -->
        {#if !isNew}
          <EntityId id={agent.id} />
        {/if}
      {/if}
    </p>
      </div>
    </div>
    </div>
    <!--
      ★ 2026-11（D162）：这一排按 **主操作 → 普通动作 → 次操作 → 危险** 排（§2.6），
      而且「设为默认」**对平台成员也显示**（使用者："内置助手不能被设置默认呢"——
      它确实有 `task` + `chat`，是合格的默认，但按钮原来被 `!readOnly` 挡掉了：
      "设成默认"改的是**工作区设置**，不是这条智能体，与它只读与否无关）。
    -->
    <div class="detail-actions">
      {#if isNew}
        <!--
          ★ D249：新建态的栏头动作就这两颗（④ 新建视图：主操作在栏头，D243）。
          「创建」的置灰条件与服务端同一句：名字非空 + 入口至少一项（编排那条锁死「编排」）。
        -->
        <button
          type="submit"
          class="btn btn--primary"
          data-agent-create
          disabled={busy || !canCreate}
          title={!canCreate ? $t('agents.createNeedsName') : ''}
        >{busy ? $t('common.creating') : $t('common.create')}</button>
        <button type="button" class="btn btn--ghost" onclick={onclose}>{$t('common.cancel')}</button>
      {:else if !readOnly}
        <!-- ★ 2026-11（D146）：入口一个都不留也**不给保存**——服务端同样会拒。 -->
        <button
          type="submit"
          class="btn btn--primary"
          data-agent-save
          disabled={busy || !dirty || !hasAnyEntry(draft.entries ?? [])}
          title={!hasAnyEntry(draft.entries ?? [])
            ? $t('agents.entriesEmpty')
            : dirty ? $t('agents.saveTitle') : $t('agents.saveNothing')}
          >{busy ? $t('common.saving') : $t('common.save')}</button
        >
      {/if}
      <!--
        ★ 2026-11（D159/D161/D162）：条件与服务端**同一句**——默认智能体要同时具备
        「任务」与「聊天」；且它还不是默认。**不看只读态**：平台成员也可以当默认
        （内置「助手」本身就是出厂默认）。
        ⚠️ 写成功后界面跟着数据走：`setDefaultAgent()` 内部会重拉列表，
          列表上那枚「默认」徽章随之移动（这里不手动改任何状态）。
      -->
      {#if isNew}
        <!-- 新建态：设为默认 / 复制 / 删除 都不画（用户 D248 的决定：对"还不存在的东西"
             的动作，塞进新建页只会把主操作挤远） -->
      {:else if isWf}
        <button
          type="button"
          class="btn btn--secondary"
          disabled
          data-agent-set-default
          title={$t('workflows.agentsSetDefaultLockedHint')}
        >{$t('agents.setDefault')}</button>
      {:else if hasEntry(agent, 'task') && hasEntry(agent, 'chat') && agent.id !== $effectiveDefaultAgentId}
        <button
          type="button"
          class="btn btn--secondary"
          data-agent-set-default
          disabled={busy}
          title={$t('agents.setDefaultTitle')}
          onclick={() => void makeDefault()}
        >{$t('agents.setDefault')}</button>
      {/if}
      {#if !isNew}
      <button
        type="button"
        class="btn btn--secondary"
        data-agent-ai-edit
        disabled={busy || readOnly}
        title={readOnly ? $t('agents.builtinReadOnly') : ''}
        onclick={() => void editWithAi()}
      >{$t('agents.editWithAi')}</button>
      <!-- ★ 2026-11（D160）：**复制**（平台成员与自建都能用；想改内置就改副本）。 -->
      <button
        type="button"
        class="btn btn--secondary"
        data-agent-copy
        disabled={busy || isWf}
        title={isWf ? $t('workflows.agentsCopyLockedHint') : $t('agents.copyTitle')}
        onclick={() => void copyAgent()}
      >{$t('agents.copy')}</button>
      <button type="button" class="btn btn--ghost" data-agent-cancel onclick={cancelEdit}
        >{readOnly ? $t('common.close') : $t('common.cancel')}</button
      >
      {#if !readOnly}
        <button type="button" class="btn btn--danger" data-agent-delete onclick={() => void remove()}
          >{$t('agents.deleteButton')}</button
        >
      {:else if retiredBuiltin}
        <!-- 已下线的内置审核者：它已经不被任何链路使用，允许删。 -->
        <button type="button" class="btn btn--danger" data-agent-delete onclick={() => void remove()}
          >{$t('agents.deleteButton')}</button
        >
      {/if}
      {/if}
    </div>
  </header>

  {#if error}
    <div class="notice bad">{error}</div>
  {/if}

  <section class="card agent-card pair-field">
    <!--
      ★ D248（使用者："智能体的新建和编辑，我想统一化，现在主要差异是智能体的名字和打开目录"）：
      **名字回到卡片第一格**——新建态也在这同一格（同一个组件、同一份 markup）。
      两个页面从此格子同序：名字 / CLI / 指令 / 技能 / 入口 / 记忆。
      ⚠️ 标题栏那颗「改名」已删（D248）——名字只有一个输入点，就是这里。
      只读智能体（平台内置）同样**置灰保留**这一格（不可用时置灰，不删格子）。
    -->
    <label class="cell name-cell" class:locked={readOnly}>
      {$t('agents.nameLabel')}
      <input
        bind:value={draft.name}
        aria-label={$t('agents.nameLabel')}
        data-agent-name
        placeholder={$t('agents.namePlaceholder')}
        autocomplete="off"
        disabled={readOnly}
        required
        title={readOnly ? $t('agents.builtinReadOnly') : ''}
      />
    </label>
    <!-- ★ 第 269 批：内置徽标移到**标题栏**（名字旁边），卡片里不再画一遍 -->
    <!--
      ★ 2026-11（D153）：**「类型 / 岗位」那一格整格删掉了**。
      使用者："还是觉得这个显示不好，感觉不需要显示『类型』，把『入口』、把 entries：Action
      显示出来如何"——两层理由都成立：
        · 「类型」这个说法让人以为它是个**能力开关**（D145 已经把那层拆掉了），
          而它实际只回答"我是哪一条出厂成员"，这件事**名字里就有**（「技能生成者」）
          加上标题栏的「平台内置」徽标、再加上下面「入口」那一格里的动作名，已经说全了；
        · 而真正说不全的是另一半：「入口」原来只画 `chat / task / workflow` 三个勾选框，
          `action:` 那一半（起草技能、整理记忆、写岗位卡…）在界面上一个字都没有。
      所以这一格的信息**搬进「入口」**：勾选框（用户可配的三项）+ 平台动作徽标（不可勾，
      只显示它被什么叫着）。
    -->

        <!--
          ★ 分批第 272 批（使用者："整体布局有变化（指令被挤到右边了）"）：
          名字上移到标题栏之后，这一格成了"**半行没人陪**"的那一个——网格自动排布会把
          CLI 放在第 1 列，于是**指令落到第 2 列**（跑到右边），"指令 | 技能"的配对散掉、
          还空出半个格子。所以 CLI 自己占整行：角色 → CLI → 指令|技能 → 记忆，
          每一行都是满的（探针 `agents.cardNoHoles` 钉着这件事）。
          ⚠️ 2026-11（D123）：「行动权限」那一行随动作能力退场删了。
        -->
        <label class="cell runtime-cell" class:locked={readOnly}>
          <!-- ★ D249：两页合一之后这一格的标签统一叫「CLI」，与新建页和设置页一致。 -->
          {$t('agents.runtimeFieldLabel')}
          <!-- 服务端连 CLI 都不许改（内置整份只读），界面就别让它看起来能改。 -->
          <span class="field field-lock">
            {#if readOnly}<span class="lockmark">{$t('agents.lockReadOnly')}</span>{/if}
          <select id="agent-runtime" bind:value={draft.runtimeKey} disabled={readOnly}>
            <!-- ★ `default` = 跟随全局默认（2026-10 第 ⑦ 条）。它在最上面：新建的
                 agent 记的就是它，不给这一项的话下拉会落到第一个具体 runtime ——
                 那等于"打开编辑页什么都没做，保存就把它的默认改掉了"。 -->
            <option value="default">{$t('agents.runtimeFollowDefault')}</option>
            {#each runtimeOptions as key (key)}
              {@const r = $identity?.runtimes.find((x) => x.key === key)}
              <!-- ★ D249：未核对的 runtime 在选项上就标出来（新建页原来的做法；
                   下面那段 `evidenceWarnings` 是编辑页的详细说明——两者一起保留：
                   下拉里一眼可见，展开看细节。） -->
              <option value={key}>{key}{r && r.evidence !== 'verified' ? $t('agents.runtimeUnverified') : ''}</option>
            {/each}
            <!--
              ⚠️ ★ 分批第 270 批（使用者："CLI 有一个『跟随全局默认』和『Default 当前』，
                 这个不是重复的吗？"）：**是重复的**，而且是这一支造成的。

              `default` 是**伪值**（"跟随全局默认"），它已经在上面第一条里了；而
              `runtimeOptions` 只含**身份接口里那几个具体 runtime**，永远不含 `default`
              ⇒ `!runtimeOptions.includes('default')` 恒为真 ⇒ 这里又画了一个
              `value="default"` 的「default（当前）」。同一个值两行，选哪个都一样。

              这一支真正要覆盖的是"当前值是个**具体 runtime**、但它不在身份接口那张表里"
              （还没装上 / 已被摘掉 / 老的未验证 runtime），所以 `default` 必须排除。
            -->
            {#if draft.runtimeKey !== 'default' && !runtimeOptions.includes(draft.runtimeKey)}
              <option value={draft.runtimeKey}>{$t('agents.runtimeCurrent', { key: draft.runtimeKey })}</option>
            {/if}
          </select>
          </span>
          {#if evidenceWarnings[draft.runtimeKey]}
            <p class="row-hint warn">{evidenceWarnings[draft.runtimeKey]}</p>
          {/if}
          {#if subagentConflict}
            <!-- ★ D530：定义格式与 runtime 不匹配 ⇒ 警告（编辑页发现冲突）。
                 "它可能是为另一种 CLI 设计的"——subagent 定义是智能体能力的一部分，
                 定义用不上 ≠ 静默，要让使用者在这里看见。 -->
            <p class="row-hint warn">
              {$t('agents.subagentRuntimeMismatch', {
                n: String(agent?.subagentFiles?.length ?? 0),
                runtimeKey: subagentConflict.runtimeKey,
              })}
            </p>
          {/if}
        </label>

        <label class="cell instructions-cell">
          {$t('agents.instructionsLabel')}
          <!-- ★ 与新建态**同一个字段、同一个要求**（D48）：
               指令是一份几百到上千字的文档，不是一行备注。 -->
          <span class="field field-lock">
            {#if readOnly}<span class="lockmark">{$t('agents.lockReadOnly')}</span>{/if}
          <!-- 2026-11（使用者：指令可能写很长）：PromptField（右下角「⛶」展开
               大编辑器；只读态不显示展开按钮） -->
          <PromptField
            id="agent-instructions"
            class="instructions"
            bind:value={draft.instructions}
            label={$t('agents.instructionsLabel')}
            placeholder={$t('agents.instructionsPlaceholderPlain')}
            locked={readOnly}
            rows={6}
          />
          </span>
          {#if legacyStandardPending}
            <!-- ★ 只提示、不提供按钮（D295：那颗按钮与它背后的端点都删了）：
                 "并进来"这件事现在由**保存**这件事本身完成，所以这句说的是"保存会做什么"。 -->
            <p class="row-hint std-legacy" data-standard-merged data-legacy-standard>
              {$t('agents.standardFoldInEditHint')}
            </p>
          {/if}
        </label>



        <div class="cell skills-cell" class:locked={readOnly}>
          <span class="cell-label">{$t('agents.attachedSkillsLabel')}</span>
          <!-- ★ 2026-11（使用者："还是没放进去呢，还是2个框"）：**一个框**——
               共享技能与独有技能共用一个带边框的框（`.skill-box`），框内横线隔开。 -->
          <div class="skill-box">
          <!--
            ★ 分批第 207 批（使用者定："就挂在 Agent 上，而不是在沉淀做特别处理"）：
            起草者的**沉淀用技能真的挂在它身上**（`Agent.skillIds`），所以这一格不再写
            "内置不挂 skill"——它挂什么，起草 run 就注入什么。挂载由平台维护（装/卸技能、
            daemon 启动时对齐）。
            ★ 分批第 274 批（使用者："内置和自建在呈现方式上行为不同一"，选定方案 A
              "同一套控件、锁住"）：这一格原来是一列 chip，与自建的两列勾选框骨架不同。
              现在**用同一个 `.skill-picker`**、同一套选项，只是勾选框 `disabled`：
              勾着的就是平台替它挂的。骨架对齐 + "它挂了什么"仍然一眼看得见。
          -->
          {#if shownSkillOptions.length > 0 || localPickable.length > 0}
            <div class="skill-picker" class:locked={readOnly} data-skill-picker-locked={readOnly}>
              {#each shownSkillOptions as option (option.key)}
                <label class="skill-option">
                  <input
                    type="checkbox"
                    value={option.key}
                    checked={isSkillOptionSelected(option, selectedSkillIds)}
                    disabled={readOnly}
                    onchange={() => toggleSkillOption(option)}
                  />
                  <span title={option.name}>
                    {option.kind === 'skill-pack'
                      ? $t('agents.skillPackOption', { name: option.name, count: option.skillIds.length })
                      : option.name}
                  </span>
                </label>
              {/each}
              {#if !readOnly}
                <!-- 「本机目录里的技能」（D426）只对能勾的人有意义：只读态的挂载由平台维护。 -->
                {#if $loadError['localSkillScan']}
                  {@const scanErr = $loadError}
                  <div class="notice warn fs-xs" data-local-skill-scan-error>
                    {$t('agents.localSkillScanFailed', { error: scanErr['localSkillScan'] ?? '' })}
                  </div>
                {/if}
                {#if localPickable.length > 0}
                  <div class="local-skill-options" data-local-skill-options>
                    {#each localPickable as s (s.dir)}
                      <label class="skill-option">
                        <input
                          type="checkbox"
                          checked={localPicks.some((pick) => pick.dir === s.dir)}
                          onchange={() => toggleLocalPick(s)}
                        />
                        <span title={s.dir}>{s.name}</span>
                      </label>
                    {/each}
                  </div>
                {/if}
              {/if}
            </div>
          {:else if !readOnly}
            <!-- ★ D249：技能库还空着时说出来（只读态不说：那是"它没挂共享技能"，
                 不是"你的库里没有技能"——一句话两种情况，会把人指错方向）。 -->
            <p class="hint">{$t('agents.noSkillsOption')}</p>
          {/if}

          <!--
            ══════════ 独有技能（2026-11，D111）══════════
            ★ 位置（2026-11 使用者："独有技能被放在了挂载的技能的外面，不好，
              还是放里面比较合适，可以用一横线隔开"；再精简："也不需要『独有技能』
              这些文字……也不需要新增按钮"；最后定稿："还是没放进去呢，还是2个框"
              ——**与共享技能共用一个框**（`.skill-box`），框内横线
              （`.exclusive-cell` 的 `border-top`）隔开）。上一段 = **共享**技能
              （`skillIds` 引用技能库，全工作区看得到）；下一段 = **独有**技能
              （`agents/<id>/skills/` 文件，只属于它，勾选锁着）。编辑/删除悬停
              出现，内置只读（平台播种，服务端同样拒）。没有标题/条数/新增按钮
              （独有技能当前靠平台播种/文件/API 添加，界面不提供新增入口）。
          -->
          <section class="exclusive-cell" data-exclusive-skills>
          {#if isNew}
            <!-- ★ D248/D249：新建态**这一段也在**（技能框里的下一段），但还写不了——
                 独有技能是文件（`<目录>/skills/<名字>/SKILL.md`），实体都没建出来。 -->
            <p class="empty-value hint" data-exclusive-locked>{$t('agents.exclusiveSkillsAfterCreate')}</p>
          {:else if exclusiveLoading}
            <p class="empty-value">{$t('agents.exclusiveSkillsLoading')}</p>
          {:else}
            <!-- ★ 2026-11（使用者："我就是要显示成『勾选 名字』的样子"）：独有技能
                 与共享技能**同款勾选列表**（checkbox 锁着——独有技能是文件资产，
                 没有"卸载"概念，随智能体删除）；编辑/删除悬停才出现，不抢勾选的样子。 -->
            <div class="exclusive-picker locked" data-exclusive-list>
              {#each exclusiveSkills as s (s.name)}
                <label class="skill-option" data-exclusive-row>
                  <input type="checkbox" checked disabled />
                  <!-- ★ 2026-11（使用者："我要的是和上面的一致，不要不同行为"）：
                       独有技能与共享技能**同一套显示**——名字为主，name 只在和名字
                       不同时才作为机器名补充（内置平台技能 name 是中文标题、name 是
                       英文 kebab，所以会看到"智能体设计规范 agent-design-norms"：
                       这正是共享技能的老规矩，第 209 批）。 -->
                  <span class="exclusive-name ellipsis">
                    {s.name}

                  </span>
                  {#if !readOnly && !isWf}
                    <span class="exclusive-actions">
                      <button
                        type="button"
                        class="btn btn--mini"
                        data-exclusive-edit={s.name}
                        onclick={() => void openEditExclusive(s)}
                      >{$t('agents.exclusiveSkillsEdit')}</button>
                      <button
                        type="button"
                        class="btn btn--mini"
                        data-exclusive-delete={s.name}
                        onclick={() => void removeExclusive(s)}
                      >{$t('agents.exclusiveSkillsDelete')}</button>
                    </span>
                  {/if}
                </label>
              {/each}
            </div>
          {/if}
          </section>
          <!-- ⚠️ D428：这里原来有一行「挂上就会随它一起送过去——技能是干活时的参考与支持
               文件。」（`agents.executorSkillsHint`，D249 挪到框底的那句）。使用者点名删掉
               的就是它：上面就是技能名与它们自己的说明，框底不需要再解释一遍技能是什么。 -->
          </div>
        </div>

        <!--
          ★★ D517：独有技能的正文用 `FileViewer`（渲染 / 原文两面、原文可编辑、行号）。
          `base` 是**智能体目录的 fs scope**（与下面「目录」一节同一个），所以
          `skills/<名字>/SKILL.md` 是能读能写的磁盘文件。关掉之后**重取列表**——
          改过的说明/名字要跟着变（否则人以为没保存上）。
        -->
        {#if editingFile !== null && dirBase !== null}
          <!--
            ⚠️ `base` 这里**内联写**、不复用上面的 `dirBase`：`tests/ui-style.test.ts` 扫源码
              要求 `base={…}` 的表达式里看得见 `/api/`（D464 那次事故：传了磁盘路径，界面只报
              一句 HTTP 404）。两处表达式故意重复一遍，是为让"这是接口基址"这件事在源码里可判。
          -->
          <FileViewer
            base={scope?.kind === 'workflow'
              ? `/api/fs/wf-agent:${scope.workflowId}/${agent.id}`
              : `/api/fs/agent:${agent.id}`}
            entry={editingFile}
            onclose={() => {
              editingFile = null
              void loadExclusive()
            }}
          />
        {/if}

        <!--
          ══════════ 入口（2026-11，D146）══════════
          ★ 位置：「指令 | 技能」那一对之后、记忆之前（整行宽）。理由与记忆那一节同一条
             ——整行宽的块只能放在**配对之后**，否则两列网格必然留洞
             （探针 `agents.cardNoHoles` 钉着）。
          ★ 平台成员这一格**锁着但照样显示**（与「挂载的技能」同一套方案 A）：
             看得见它现在能被谁叫，也不会去想"怎么少了这一格"。
          ★ 勾选只改**配置**，不改行为：`chat` / `task` / `workflow` 三处判据各自读它
             （D145），勾上或取消立刻在下拉 / 候选里生效。
        -->
        <section class="cell entry-cell" data-agent-entries>
          <span class="cell-label">{$t('agents.entriesLabel')}</span>
          <div class="entry-picker" class:locked={readOnly || isWf}>
            {#each USER_ENTRY_GROUPS as group (group.id)}
              <label class="entry-option">
                <input
                  type="checkbox"
                  data-entry-group={group.id}
                  checked={hasEntryGroup(draft.entries ?? [], group.id)}
                  onchange={(event) => {
                    draft.entries = toggleEntryGroup(
                      draft.entries ?? [],
                      group.id,
                      event.currentTarget.checked,
                    )
                  }}
                  disabled={readOnly || isWf}
                  title={isWf ? $t('workflows.agentsEntryLockedHint') : readOnly ? $t('agents.builtinReadOnly') : ''}
                />
                <span>{$t(group.labelKey)}</span>
              </label>
            {/each}
          </div>
          {#if actionEntries.length > 0}
            <!--
              ★ 2026-11（D153）：**平台动作**那一半的接入点。渲染成徽标而不是勾选框：
                 它们是平台自己发起的那几件事（起草技能 / 整理记忆 / 写岗位卡 / 确认
                 生成 / 确认采纳），使用者**勾不动**——画成勾选框会让人以为"取消勾选
                 就能让它不干这件事"。`title` 里挂原始值，机器名仍然查得到。
            -->
            <div class="entry-actions" data-agent-entry-actions>
              <span class="entry-actions-label">{$t('agents.entriesActionsLabel')}</span>
              {#each actionEntries as a (a.raw)}
                <span class="badge" data-agent-action-entry={a.id} title={a.raw}
                  >{a.labelKey === '' ? a.raw : $t(a.labelKey as never)}</span
                >
              {/each}
            </div>
          {/if}
          {#if !readOnly && !isWf && !hasAnyEntry(draft.entries ?? [])}
            <p class="hint entry-warning" data-entries-empty>{$t('agents.entriesEmpty')}</p>
          {/if}
        </section>

        {#if !isWf}
          <section class="cell collab-cell" data-agent-collaboration>
            <span class="cell-label">{$t('agents.collaborationLabel')}</span>
            <div class="collab-options" class:locked={readOnly || collaborationRuntimeLocked}>
              <label class="collab-option">
                <input
                  type="checkbox"
                  data-team-member-enabled
                  bind:checked={draft.teamMemberEnabled}
                  disabled={readOnly || collaborationRuntimeLocked}
                  title={readOnly
                    ? $t('agents.builtinReadOnly')
                    : collaborationRuntimeLocked
                      ? $t('agents.collaborationUnavailable')
                      : ''}
                />
                <span>
                  <strong>{$t('agents.teamMemberEnabled')}</strong>
                </span>
              </label>
              <label class="collab-option">
                <input
                  type="checkbox"
                  data-team-lead-enabled
                  bind:checked={draft.teamLeadEnabled}
                  disabled={readOnly || collaborationRuntimeLocked}
                  title={readOnly
                    ? $t('agents.builtinReadOnly')
                    : collaborationRuntimeLocked
                      ? $t('agents.collaborationUnavailable')
                      : ''}
                />
                <span>
                  <strong>{$t('agents.teamLeadEnabled')}</strong>
                </span>
              </label>
            </div>
          </section>
        {/if}

        <!--
          ══════════ 记忆（分批第 240 批）══════════
          ★ 位置（分批第 254 批调整）：**在「指令 | 技能」那一对之后，整行宽**。
            原来它紧贴「指令」下面——但那会把它插进两列网格的配对中间（指令只剩左半列、
            右边空着，记忆横在下面再让技能单独占半列）。整行宽的块只能放在**配对之后**，
            否则必然留洞（探针 `agents.cardNoHoles` 钉着）。
          ★ 一条一行（悬停看全文与出处），动作在悬停时才出现；★ = 置顶（预算紧张时
            最后才裁）。**没有"停用/退役"**：久不用的靠注入顺序自然沉底。
          ★ 与「指令」一起随页面底部那个「保存」提交，提交的是**差量**。
        -->
        {#if isNew}
          <!--
            ★ D248/D249：新建态**这一格照样在**（不可用置灰，不删——删了两页结构就不一样），
            只是还没有实体：记忆无处可存、开关无处可开。
          -->
          <fieldset class="cell memory-cell" disabled data-agent-memory>
            <span class="cell-label mem-head">
              <span title={$t('agents.memoryHint')}>{$t('agents.memoryLabel')}</span>
              <span class="mem-count" data-memory-count>{$t('agents.memoryCount', { n: '0' })}</span>
              <span class="spacer"></span>
              <label class="mem-switch locked" title={$t('agents.memoryAfterCreate')}>
                <input type="checkbox" disabled />
                <span>{$t('agents.memoryEnabled')}</span>
              </label>
            </span>
            <p class="hint">{$t('agents.memoryAfterCreate')}</p>
          </fieldset>
        {:else}
        <fieldset class="cell memory-cell" disabled={isWf} data-agent-memory>
          {#if isWf}<span class="lockmark" title={$t('workflows.agentsMemoryLockedHint')}>{$t('agents.lockReadOnly')}</span>{/if}
          <!--
            ★ 分批第 257 批（使用者："又发现了居中的选择框，比如『启用记忆』的选择框布局很奇怪"）：
            这一行原来是**一堆 inline 元素挤在一个普通 `<span>` 里**（`记忆` / `条数` / 说明 /
            勾选框 / 按钮），没有 flex ⇒ 勾选框跟着文字流走、换行时飘在句子中间；
            而 `<label class="mem-switch">` 又没有任何样式，于是吃到了全局那条
            `label { display: block; margin-bottom: var(--sp-3) }` ⇒ 它自成一块、上下各顶一行。
            现在拆成两行：**控件那一行只放单行短内容**（可以用 `align-items: center`），
            **会换行的说明单独一行**放下面——"会换行的子元素不许跟控件挤在一行"这条规矩
            （见 `tools/layout-probe/README.md` 的坑清单）就是这么落地的。
          -->
          <span class="cell-label mem-head">
            <span title={$t('agents.memoryHint')}>{$t('agents.memoryLabel')}</span>
            <span class="mem-count" data-memory-count>
              {$t('agents.memoryCount', { n: String(activeMemRows.length) })}
            </span>
            <span class="spacer"></span>
            <!--
              ★ 分批第 245 批：**总开关**（使用者要求："配置页面里面有个选项，表示是否使能记忆功能"）。
                关掉 = 不带入第一句话 + 不能手写 + 不能整理（三处一起关，后端也各拒一遍）；
                已有的条目**不删**，只是暂时不用——所以关掉之后这一节照样列出来，
                但整节压暗、写入口收起来，并且明说"不会被带进第一句话"。
            -->
            <!--
              ★ 分批第 274 批（方案 A）：只读态**不再把这颗开关换成一行灰字**——那样这一
                行的高度与控件位置都和自建不一样。现在开关还在原位，只是锁住：
                看得见"它是开是关"，也不会去想"怎么少了这颗"。
            -->
            <label
              class="mem-switch"
              class:locked={readOnly}
              title={readOnly ? $t('agents.builtinReadOnly') : $t('agents.memoryEnabledHint')}
            >
              <!--
                ⚠️ 必须用 `bind:checked`，不能写 `checked={…}` + `onchange` 里赋值：
                   在这一页（legacy 反应式）里 `draft.memoryEnabled = x` **不会**触发重渲染，
                    于是勾掉之后"记下一条"那一行还在——探针量到 `addGone:false`，而
                    手点界面的人只会觉得"这个开关没用"。`bind:` 才会生成 `$$invalidate`。
              -->
              <input
                type="checkbox"
                data-memory-enabled
                bind:checked={draft.memoryEnabled}
                disabled={readOnly}
              />
              <span>{$t('agents.memoryEnabled')}</span>
            </label>
            <!--
              ★ 分批第 260 批：「合并同类…」——让整理者读**它的全部记忆**，把同义的并成一条、
                把过时的标成"忘掉"，摆给人确认。比手工删十几条现实得多。
                只在"记忆开着 + 至少两条"时出现：一条没什么可并的，关着则根本不该动。
            -->
            {#if draft.memoryEnabled && activeMemRows.length >= 2}
              <!-- ★ 274 批：只读态**灰着**而不是消失（方案 A：控件留在原位，只是锁住）。 -->
              <button
                type="button"
                class="btn btn--link"
                class:locked={readOnly}
                data-memory-consolidate
                disabled={readOnly}
                title={readOnly ? $t('agents.builtinReadOnly') : ''}
                onclick={() => (consolidateOpen = true)}
              >{$t('agents.memoryConsolidate')}</button>
            {/if}
            <button
              type="button"
              class="btn btn--link"
              data-memory-preview
              disabled={memPreviewBusy}
              onclick={() => void openMemoryPreview()}
            >{$t('agents.memoryPreview')}</button>
          </span>
          <!-- ★ 第 269 批：这句（"会进第一句话（排在指令之后）"）挪进标题行的 title，
               标题行只留"记忆 + 条数"——一行扫过去要能读完。 -->

          {#if memPending}
            <p class="row-hint warn" data-memory-pending>
              {$t('agents.memoryPending', {
                dropped: String(memDroppedCount),
                added: String(memAddedCount),
              })}
            </p>
          {/if}
          {#if memRows.length > 0}
            <div class="mem-list">
              {#each memRows as row (row.key)}
                <div
                  class="mem-row"
                  class:dropped={row.drop}
                  data-mem-row
                  data-dropped={row.drop ? '1' : '0'}
                  data-pinned={row.pinned ? '1' : '0'}
                >
                  <button
                    type="button"
                    class="mem-pin"
                    data-mem-pin
                    class:on={row.pinned}
                    title={$t('agents.memoryPinTitle')}
                    aria-pressed={row.pinned}
                    disabled={readOnly || row.drop}
                    onclick={() => togglePin(row)}
                  >★</button>
                  <span class="mem-kind" data-kind={row.kind}>{$t(`agents.memoryKind.${row.kind}` as never)}</span>
                  {#if row.id === null}
                    <input
                      class="mem-text-input"
                      bind:value={row.text}
                      aria-label={$t('agents.memoryTextLabel')}
                      autocomplete="off"
                    />
                  {:else}
                    <span class="mem-text ellipsis" title={memTitleFor(row)}>{row.text}</span>
                  {/if}
                  <span class="mem-meta">{memMetaFor(row)}</span>
                  <span class="mem-actions">
                    {#if row.drop}
                      <button
                        type="button"
                        class="btn btn--mini"
                        data-mem-undo
                        disabled={readOnly}
                        onclick={() => undropRow(row)}
                      >
                        {$t('agents.memoryUndo')}
                      </button>
                    {:else}
                      {#if row.id !== null}
                        <button
                          type="button"
                          class="btn btn--mini"
                          data-mem-edit
                          disabled={readOnly}
                          title={readOnly ? $t('agents.builtinReadOnly') : ''}
                          onclick={() => editRow(row)}
                        >
                          {$t('agents.memoryEdit')}
                        </button>
                      {/if}
                      <button
                        type="button"
                        class="btn btn--mini"
                        data-mem-remove
                        disabled={readOnly}
                        title={readOnly ? $t('agents.builtinReadOnly') : ''}
                        onclick={() => removeRow(row)}
                      >
                        {$t('agents.memoryRemove')}
                      </button>
                    {/if}
                  </span>
                </div>
              {/each}
            </div>
          {/if}

          {#if draft.memoryEnabled}
          <div class="mem-add" class:locked={readOnly}>
            <select
              bind:value={memNewKind}
              aria-label={$t('agents.memoryKindLabel')}
              data-mem-new-kind
              disabled={readOnly}
            >
              {#each MEMORY_KINDS_UI as k (k)}
                <option value={k}>{$t(`agents.memoryKind.${k}` as never)}</option>
              {/each}
            </select>
            <input
              bind:value={memNewText}
              placeholder={readOnly ? $t('agents.memoryAddLocked') : $t('agents.memoryAddPlaceholder')}
              aria-label={$t('agents.memoryTextLabel')}
              data-mem-new-text
              autocomplete="off"
              disabled={readOnly}
              onkeydown={(e) => {
                if (e.key === 'Enter') addRow()
              }}
            />
            <button
              type="button"
              class="btn btn--secondary btn--tight"
              data-mem-add
              disabled={readOnly || memNewText.trim() === ''}
              title={readOnly ? $t('agents.builtinReadOnly') : ''}
              onclick={addRow}
            >
              {$t('agents.memoryAdd')}
            </button>
          </div>
          {/if}
          {#if memError !== ''}
            <p class="row-hint warn" data-memory-error>{memError}</p>
          {/if}
        </fieldset>
        {/if}

        <!--
          ★ D252（使用者："那个『目录』独独的在框外面，总觉得不好看，是否可以放框里面，
          框的最下面，用一个横线隔开上面的内容。另外，也注意字体"）：**「目录」是卡片里的
          最后一格**——整行宽 + `border-top` 横线（`.cell.dir-cell` 在 `DirSection`
          里定义，与「记忆」那一格同一套长相），不再是卡片外面的 `.fold-section`。
          新建态同样在卡片里，只是置灰（"创建后才能编辑这里面的文件"）。
          独有技能就是 `<智能体目录>/skills/<名字>/SKILL.md`，所以这里也是"独有技能写入口"的落点。
        -->
        {#if isNew}
          <DirSection base={null} disabled />
        {:else if dirBase}
          <DirSection base={dirBase} />
        {/if}

        <!--
          ⚠️ 2026-10 / 2026-11（D123）：这里原来是「行动权限」那一节（`ActionPicker`），
          2026-10 搬去智能体组、2026-11 随**动作能力整体退场**消失。现在 agent 上
          没有任何与动作有关的配置，也不再指路（指的那个地方不存在了）。
        -->
  </section>

  <!-- 主操作在底部（与组页同款）：保存 / 删除 / 取消 -->
</form>

<!--
  ★ 分批第 240 批：「预览第一句话」抽屉（**只读**）。
  ★ 为什么只读：它要回答的是"它这一轮到底会收到什么"——能在这里改就会变成第二个
    编辑入口，而"改"的地方只有「记忆」那一节（与「指令」一起保存）。
  ★ 内容是服务端按**库里已保存的**那份指令 + 记忆渲染的 ②（身份 + 经验）——
    与真正投递出去的那一段同一台渲染器，不是前端拼的。
-->
<!--
  ★ 分批第 260 批：「合并同类」对话框。
  ★ 与聊天页那个「整理成记忆」是**同一个组件**（同一套分析 run、同一套核对、同一个写入口），
    只是 `mode="consolidate"`：它读的不是一段对话，而是**它的全部记忆**。
  ★ 确认之后由这一页落库：先删"忘掉"的那几条，再把合并出来的新条目连同 `replaces` 一起提交
    ——平台那边是"先加新的、再删旧的"，与「改一条」同一条纪律。
-->
<ChatMemoryTidy
  bind:open={consolidateOpen}
  mode="consolidate"
  agentId={agent.id}
  onconfirm={(items, forget) => {
    void (async () => {
      const result = await saveMemories(agent.id, {
        entries: items.map((it) => ({
          text: it.text,
          kind: it.kind,
          ...(it.replaces === undefined ? {} : { replaces: it.replaces }),
        })),
        ...(forget === undefined ? {} : { forget }),
      })
      if (!result.ok) {
        showToast(result.error)
        return
      }
      showToast(
        result.warning === null
          ? $t('agents.memoryConsolidated')
          : `${$t('agents.memoryConsolidated')}；${result.warning}`,
      )
      // 记忆变了 ⇒ 重新读一次记忆，让这一节跟着服务端走（不拿本地状态假装成功）
      await loadMemory(agent.id)
    })()
  }}
  oncancel={() => {}}
/>

{#if memPreview !== null}
  <div class="mem-preview-backdrop" role="presentation" onclick={() => (memPreview = null)}></div>
  <div class="mem-preview" role="dialog" aria-label={$t('agents.memoryPreviewTitle')} data-memory-preview-panel>
    <div class="mem-preview-head">
      <div>
        <h2>{$t('agents.memoryPreviewTitle')}</h2>
        <p class="row-hint">{$t('agents.memoryPreviewHint')}</p>
      </div>
      <span class="spacer"></span>
      <button type="button" class="btn btn--ghost" onclick={() => (memPreview = null)}>{$t('common.close')}</button>
    </div>
    <div class="mem-preview-body">
      {#if memPreviewStats !== null}
        <p class="row-hint mem-preview-stats" data-memory-preview-stats>
          {$t('agents.memoryPreviewStats', {
            used: String(memPreviewStats.used),
            chars: String(memPreviewStats.chars),
            pinned: String(memPreviewStats.pinned),
          })}
        </p>
      {/if}
      <pre class="mem-preview-text" data-memory-preview-text>{memPreview}</pre>
    </div>
  </div>
{/if}
{#if memPreviewError !== ''}
  <p class="row-hint warn" data-memory-preview-error>{memPreviewError}</p>
{/if}

<style>
  /* ★ 第 269 批：内置徽标移到标题栏（名字旁边），这里那条常驻说明的样式随之删掉 */
  .skills-cell.locked { opacity: 0.85; }

  /**
   * ★ 分批第 255 批（使用者："技能出现了滚动条，高度明显小于左侧的指令；既然是左右，
   *   应该一样高"）：
   *
   * 两格并排之后，行高由**高的那一格**（指令，`min-height: 22rem`）决定；而技能那一格的
   * 列表钉了 `max-height: 11rem` + `overflow-y: auto` ⇒ 它比左边矮一大截，还平白多出一根
   * 滚动条。并排的两格就该**同高**：
   *   · 两格都 `align-self: stretch`（铺满行高）；
   *   · 列表改成"**填满剩下的高度**"，只有在真的装不下时才滚（那根滚动条才是有效信息：
   *     "还有更多技能"）；
   *   · 上限仍留一个（22rem，与指令同高）——不然技能特别多时会把整张卡顶穿。
   */
  .cell.instructions-cell,
  .cell.skills-cell {
    align-self: stretch;
    min-height: 0;
  }

  /* ★ 2026-11（D146）：入口那一格——整行宽、三个勾选并排一行。
     只在窄到放不下时才换行（`flex-wrap`），不硬拆成两行去凑两列网格。 */
  .cell.entry-cell {
    grid-column: 1 / -1;
  }

  .entry-picker {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2) var(--sp-4);
  }

  .entry-option {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
    font-size: var(--fs-sm);
    color: var(--text-dim);
    cursor: pointer;
  }

  .entry-option input {
    width: auto;
  }

  /* 只读态：与「挂载的技能」同一个做法（锁着，但不变成一行灰字） */
  .entry-picker.locked .entry-option {
    cursor: default;
  }

  .entry-picker.locked .entry-option input {
    cursor: not-allowed;
  }

  .cell.collab-cell {
    grid-column: 1 / -1;
  }

  .collab-options {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2) var(--sp-4);
  }

  .collab-option {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    margin: 0;
    cursor: pointer;
  }

  .collab-option input {
    width: auto;
    margin-top: 0.2rem;
  }

  .collab-option span {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .collab-option strong {
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 600;
  }

  .collab-option small {
    color: var(--text-faint);
    font-size: var(--fs-xs);
    line-height: 1.45;
  }

  .collab-options.locked .collab-option {
    cursor: default;
  }

  .collab-options.locked input {
    cursor: not-allowed;
  }

  .collab-notice {
    margin: 0;
  }

  /* 平台动作徽标那一排（D153）：与勾选框同一格，一行放得下就一行 */
  .entry-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }

  .entry-actions-label {
    font-size: var(--fs-sm);
    color: var(--text-faint);
  }

  /* 一个都不留的理由：与其它失败提示同色（它是**拦下来的原因**，不是说明文字） */
  .entry-warning {
    margin: 0;
    color: var(--warn);
  }
  /* ★ 2026-11：共享技能 + 独有技能**共用一个框**（`border` 只在这一个元素上）。
     flex column：共享列表 `flex: 1` 吃掉剩余高度（装不下才滚），独有技能段固定
     在框底、横线隔开。 */
  .skill-box {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    /* ★ 2026-11（使用者："框的高度不对了，没有和左边的指令框一致"）：
       `flex: 1` 撑满格子、`max-height: 22rem` 与指令框同高——22rem ≈ 6 行指令
       的高度，这正是第 255 批给 `.skill-picker` 定过的"上限仍留一个（22rem，
       与指令同高）"；框内独有技能段（`.exclusive-cell`）`flex-shrink: 0` 不被
       压缩，挤不下的是共享列表（picker 在框内滚）。差 4px 内的判据见探针
       `boxFillsCell`。 */
    flex: 1 1 auto;
    /*
     * ★★ D514：**22rem 上限留着**。"与左边指令框同高"（第 255 批）靠的是它 + 格子的
     *   `align-items: stretch`——去掉它之后框会长得比指令框高（实测 395 vs 352，
     *   探针 `agents.cardPairRow` 当场红了）。60 条技能**不靠放大框**解决，
     *   靠列表自己滚（见下面 `.exclusive-picker`）。
     */
    max-height: 22rem;
    min-height: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-2);
    background: var(--bg);
  }
  .exclusive-cell {
    flex-shrink: 0;
  }
  .skills-cell .skill-picker {
    flex: 1 1 auto;
    max-height: 22rem;
    min-height: 0;
    /**
     * ⚠️ ★ 分批第 258 批（使用者："挂载的技能里面每个技能的上下间隔太大，很丑"）：
     *   **`align-content: start` 必须写**。这是 grid 的默认行为在作怪——`align-content`
     *   默认是 `stretch`，于是"行数不够填满容器高度时，**每一行都被拉开**去铺满"：
     *   技能少的时候每个技能之间就出现一大段空白（看着像间距被设得很大，其实是行被拉长）。
     *   加上 `align-content: start` 之后，行按自然高度**贴顶**排列，多出来的高度留在
     *   容器底部（容器本身仍然是满高的——"和左边的指令框一样高"那条不变）。
     */
    align-content: start;
    align-items: start;
  }

  .skills-cell .hint {
    font-size: var(--fs-xs);
    color: var(--text-faint);
  }
  /* ══════════════════════════════════════════════════════════════════
     布局
     ══════════════════════════════════════════════════════════════════

     ⚠️ 2026-09：**不再设 `max-width`**（原来钉死 52rem）。任务详情那一栏是
     占满右栏的，而智能体详情被那条上限卡在 832px——宽窗口下右栏右侧空出
     一大片（1920 宽实测 400px+），使用者报「主区不满屏」。去掉之后：
        · `.card.agent-card` 的两列网格直接跟着撑满；
        · 长文字（指令 / 提示）由各自的 `46ch` 上限管着，不会拉成整屏长行。
     与任务的详情栏保持同一套行为。

     2026-10：字段区改成一张卡片（两列网格，对齐「新建私有」），不再是
     `.field-row` 的 9rem 定宽 label 表——那套规则随重构一起删掉了。 */
  .agent-form {
    /* 与组表单同款：纵向一列（卡片 → 底部操作），宽度拉通右栏 */
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
  }

  /* ── 标题栏（分批第 269 批）── */

  /**
   * `.detail-head` 的网格/副题/动作排布在 `app.css`（任务页、聊天页共用同一份）。
   * 这里只补这一页特有的两样：改名的输入框、以及"名字改过但没保存"的那句提示。
   */
  /**
   * ★ 2026-11（D156）：**栏头吸顶**。
   *
   * 这一页的栏头是 `AgentForm` 自己渲染的（只读态 / 脏态 / 创建态这几件事都在
   * 组件内部，没法像任务页那样交给 `MainArea` 的 `title`/`actions`），而它因此住在
   * `.pane-body`（`overflow-y: auto`）里——不钉住的话正文一滚，标题和「保存 / 删除」
   * 就一起滚走了，与任务页 / 聊天页（栏头在滚动容器**外面**）观感不同。
   *
   * `background: var(--surface)` 是必须的：吸顶元素没底色，滚上来的内容会从它下面
   * 透出来，看起来像重影。
   */
  .agent-head {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--surface);
  }

  .agent-head h2 {
    /* 标题里塞了徽标与「改名」，允许折行——但名字本身仍然不换行（超长省略） */
    flex-wrap: wrap;
    row-gap: var(--sp-1);
  }
  .agent-head-name {
  /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    min-width: 0;
  }
  /* ── 卡片 + 网格（2026-10：对齐组里「新建私有」的 `.grid-form`）── */



  /**
   * ★ 一张卡片包住全部字段：两列网格，每个字段一格（label 在上、控件在下）。
   *
   * 与 `MemberSlotForm.svelte` 里「新建私有」的 `.grid-form` 同一套布局——
   * 名字 / CLI 一行，指令 / 技能一行；角色（编辑态）与记忆占整行。
   */
  /* ★ D187：**两列栅格不在这里**——它就是全局 `.pair-field`。
     ⚠️ D249 之前这段注释在说"与 `NewAgentForm.svelte` 那一份逐字相同"——两份一样本身就是
     bug 的前兆（改一处忘一处），所以那次合并把它们变成了这一份。
     现在只剩"卡片这张皮"。 */
  /* ★ D299：外壳（描边 / 圆角 / 内边距 / margin）在全局 `.card` 里——这一页不再自己画。
     `agent-card` 这个类名留着：探针按 `.card.agent-card` 找这张卡。 */

  .cell {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
    /* 网格已经用 `gap` 管间距，格子不再带外边距；`agentdeck/label-layout` 防止全局
       `label` 表单边距再次泄漏进来。 */
    margin-bottom: 0;
  }

  /**
   * ★ 分批第 254 批（使用者："加入记忆后，布局乱了" / "为什么不能保持之前的一半一半"）：
   *   **两列配对要保住，洞是"插在配对中间"造成的，不是"用两列"造成的**。
   *
   * 卡片是两列网格，原来的配对是「名称 | CLI」「指令 | 挂载的技能」——两列都填满。
   * 第 240 批把**整行宽**的「记忆」插在「指令」与「技能」**中间**，配对被打散：
   * 指令只剩左半列、右边空着，然后一整块记忆横在下面。
   *
   * 第一版修法（第 254 批）是把指令与技能都拉成整行——洞是没了，但**整张卡变成单列**，
   * 又高又空，使用者当场问"为什么不能保持之前的一半一半"。他说得对：那是治错了地方。
   *
   * 现在的规矩：
   *   · 「名称 | CLI」「指令 | 挂载的技能」保持**相邻的配对**（这就是"一半一半"）；
   *   · **整行宽**的那些（CLI / 入口 / 记忆）只能放在**配对的后面**，
   *     不许插进任意两格之间——插进去就必然留洞（探针 `agents.cardNoHoles` 会红）。
   *
   * ⚠️ 2026-11（D123）：`.cell.actions-cell` 与它的两条样式（「行动权限占整行」、
   *    展开/收起分段轨）随动作能力退场删掉了。
   */
  /**
   * ★ D248：**CLI 那一格回到「名字」右边**（半列），与新建页同一排法。
   *   原来它是整行宽（D241 加这一格时的临时处置：那一格里有锁定标记与下拉，怕挤）。
   *   但两页要"统一化"——新建页是「名字 | CLI」一行，这里若是「名字」「CLI」两行，
   *   同一张卡片的两页就是两种排法。实测半列放得下（下拉 317px，选项最长
   *   「跟随全局默认」），锁定标记仍贴在格子右上角（`.field-lock` 是绝对定位）。
   */


  /* ── 值的呈现 ── */

  /* D216：`.empty-value` 的样式收进 `app.css`（文档 §2.4 早就承诺了这个类，
     却一直只有本组件自己写一份 ⇒ 别的组件用它等于没有样式）。 */

  .row-hint {
    margin: var(--sp-2) 0 0;
    font-size: var(--fs-xs);
    color: var(--text-faint);
    max-width: 46ch;
  }

  /**
   * 指令输入框：要能读完一份 800 字的角色设定（D48）。
   *
   * 22rem = 352px 是实测值（13px 字号 / 行高 1.6 ⇒ 16 行），与
   * 指令框那一份**必须一致**（现在只有这一处：新建与编辑同一个组件）。
   *
   * ⚠️ 两个文件里各有一份这个规则，因为 Svelte 的 `<style>` 默认**不外泄**，
   *    两个组件没法共用一条作用域规则（提到全局 `app.css` 也不对：那里放的是
   *    通用元素样式，不是某一个字段的高度）。所以只能靠注释互相指认。
   */

  /**
   * ★ 分批第 274 批：只读控件的统一"锁"语言。
   *
   *   `.field` 只是一个定位壳（虚线 + 小锁要贴在控件右上角），`.lockmark` 是那枚
   *   小字。为什么要它：只读态原来只靠"灰一点"表达，而 `disabled` 的 select 与
   *   可选的 select 差别小到看不出来（使用者第一次就以为是能选的）。
   */
  .field.field-lock {
    position: relative;
    display: block;
  }

  .lockmark {
    position: absolute;
    top: 4px;
    right: 6px;
    z-index: 1;
    padding: 0 var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--text-faint);
    font-size: var(--fs-xs);
    line-height: 1.5;
    pointer-events: none;
  }

  .runtime-cell select:disabled {
    background: var(--surface-2);
    border-style: dashed;
    color: var(--text-dim);
    cursor: not-allowed;
  }

  /* ★ 2026-11：内置的只读视觉（灰底 + 虚线框）挪到 `.skill-box` 上——框现在
     只有一个（`.skill-box`），`border-style: dashed` 若还留在 `.skill-picker.locked`
     上，会在框内再画出一个黑色粗虚线框（border-width 从 `border: 1px solid` 简写
     里消失后回落到默认 medium、颜色回落 currentColor）——使用者亲眼抓到的
     "多了一个黑色虚线框"就是这个。 */
  .skills-cell.locked .skill-box {
    background: var(--surface-2);
    border-style: dashed;
  }

  /* 内置那一格的技能列表：同一个 `.skill-picker` 骨架，只是勾选框锁着 */
  .skill-picker.locked .skill-option {
    cursor: not-allowed;
    color: var(--text-dim);
  }

  .skill-picker.locked .skill-option input {
    cursor: not-allowed;
  }

  /* ── 编辑控件 ── */

  /**
   * ★ 技能区：**固定两列**的框内网格（2026-10 起与组里「新建私有」的
   *   `.skill-picker` 同款 —— 列数、间距、框、滚动上限都一样）。原来用
   *   `repeat(auto-fill, minmax(11rem, 1fr))`，窄格子里会自动缩成一列，
   *   使用者要求的就是"两列"，钉死列数。
   */
  /* ★ 2026-11：框（border/圆角/padding/底色）挪到 `.skill-box` 上——共享技能与
     独有技能**共用一个框**（使用者："还是没放进去呢，还是2个框"）。这里只留
     "两列铺开 + 装不下才滚"的部分。 */
  .skill-picker {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-1) var(--sp-2);
    max-height: 11rem;
    overflow-y: auto;
  }

  /*
   * ★ D426：本机目录里那几条（还没进库的）接在库技能后面，**横线隔开、不留标题**——
   *   与「独有技能」那一段同一做法（D111：使用者说过"不需要这些文字"）。
   *   `grid-column: 1 / -1` 让它自己占整行（里面再排两列），否则它会被塞进两列网格的
   *   半格里、横线只画一半。
   */
  .local-skill-options {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-1) var(--sp-2);
    padding-top: var(--sp-2);
    border-top: 1px solid var(--line);
  }


  /* 补充显示的名字之外的机器名：弱化，不抢主显示的存在感 */
  .skill-name {
    margin-left: var(--sp-1);
    font-size: var(--fs-sm);
    color: var(--text-faint);
  }
  .skill-option {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
    cursor: pointer;
    font-size: var(--fs-sm);
  }

  .skill-option input {
    width: auto;
    margin: 0;
  }

  /* 原来这里有一组 `.tool-picker / .tool-option / .tool-save` 的规则，给执行者
     详情里那个「可挂载的工具组」勾选栏用。整段撤掉之后一并删了——留着就是给
     不存在的 DOM 写样式。 */

  /* ⚠️ 2026-11（D153）：这里原来有一组 `.role-picker` / `.role-card` 规则，给「类型 /
     岗位」那一格用。整格删掉之后样式一并删——给不存在的 DOM 写样式，下一个读代码的人
     会以为那一格还在。 */

  /* ══════════ 记忆（分批第 240 批）══════════ */
  /* ★ D241：记忆那一格改成 `<fieldset>`（用原生的 `disabled` 一次禁掉里面所有控件，
     而不是逐个改）——fieldset 自带边框与内距，这里清掉，让它和 `.cell` 的其它格子一样。 */

  /* ══════════ 独有技能（2026-11，D111）══════════
     2026-11（使用者："独有技能被放在了挂载的技能的外面，不好，还是放里面比较
     合适，可以用一横线隔开"）：这一节**住在「挂载的技能」格子里**，不再是整行宽的
     grid 格——`border-top` 就是那条横线，把共享技能（上一段）与独有技能分开。 */
  /* ★ 2026-11：独有技能 = 与共享技能同款的勾选列表（checkbox 锁着：文件资产、
     没有卸载概念），而且**也在一个带边框的框里**（使用者："放原来框的里面
     （挂载的技能下面有个框）"——框 = 和「挂载的技能」同款：白底、圆角、padding；
     横线 `border-top` 把两个框隔开）。没有标题/条数/新增按钮（"也不需要『独有技能』
     这些文字……也不需要新增按钮"）。 */
  .exclusive-cell {
    /* 框内的横线：把共享技能（上段）与独有技能（下段）隔开 */
    border-top: 1px solid var(--line);
    padding-top: var(--sp-2);
    /**
     * ★★ D514（使用者："技能列表太长，导致显示超出界面"——给装了 60 条技能包的智能体
     *   [pstack] 打开的详情页）：这一段原来 **不可压缩**（继承了旧的隐式 `flex-shrink: 0`），
     *   于是 60 行独有技能把整个框顶出页面，右边那一栏直接溢出。
     *
     *   现在它是**可压缩的 flex 列**（`min-height: 0` 是必须的，flex 子项默认不肯缩到
     *   内容以下），列表在里面自己滚——框仍然与左边指令框同高（那条判据不变），
     *   页面的高度不再由"这个智能体带了多少技能"决定。
     */
    flex: 0 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  /**
   * ★★ D516（使用者："现在内置技能的显示是一列，改成 2 列吧"）：独有技能也走**两列网格**，
   *   与上面共享技能那一列**同一套列数/间距**（`.skill-picker` 的 `repeat(2, minmax(0,1fr))`
   *   + `gap: var(--sp-1) var(--sp-2)`）。原来是 flex 列，一屏只放得下七八条，60 条要滚很久。
   *
   * ⚠️ `align-content: start` 必须写（与共享那一列同一条教训）：grid 的默认 `stretch` 会在
   *   行数不够时把每一行拉开，看着像"间距设得很大"。`min-height: 0` + `overflow-y: auto`
   *   是 D514 的"长列表自己滚"，两件事都要留着。
   */
  .exclusive-picker {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-1) var(--sp-2);
    margin-top: var(--sp-1);
    min-height: 0;
    max-height: 14rem;
    overflow-y: auto;
    align-content: start;
    align-items: start;
  }

  /* 半格里的名字要能截断：否则长技能名（`principle-separate-before-serializing-...`）会把列撑歪 */
  .exclusive-picker .skill-option {
    position: relative;
  }

  /* 截断三条走全局 `.ellipsis`（判据只许一处写法）；这里只管"半格里要能收缩" */
  .exclusive-picker .exclusive-name {
    min-width: 0;
  }
  .exclusive-name {
    font-weight: 600;
  }
  /**
   * ★★ D516：动作（编辑/删除）改成**悬停时覆盖在行尾**，不再在布局里占宽度。
   *
   * 为什么：改成两列之后每格只有 ~200px，而两颗 `.btn--mini` 要 72px——它们虽然
   * `opacity: 0`，但仍然**占位**，于是 `benchmark-checklist` 这种中等长度的名字默认就被
   * 截断了（实测：4 条里 1 条被截）。改成绝对定位之后，不悬停时宽度全给名字。
   */
  .exclusive-actions {
    position: absolute;
    right: 0;
    top: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    padding-left: var(--sp-2);
    /* 盖住名字的尾巴：底色与框一致，否则文字会从按钮缝里透出来 */
    background: var(--bg);
    opacity: 0;
  }
  .exclusive-picker .skill-option:hover .exclusive-actions,
  .exclusive-picker .skill-option:focus-within .exclusive-actions {
    opacity: 1;
  }
  /* ★ D517：编辑器现在住在浮层里（不再挤在半格中）：让它自己占满、文本域撑开 */
  .exclusive-editor {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }

  .exclusive-editor .exclusive-body-row {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  /* 浮层里的正文框：给它一个像样的高度（10 行读不下 60 行的 SKILL.md） */
  .exclusive-body-area {
    min-height: 22rem;
    resize: vertical;
  }

  .exclusive-editor .row-actions {
    display: flex;
    gap: var(--sp-2);
    justify-content: flex-end;
  }

  /**
   * ★ 分批第 257 批：「记忆」这一节的头部。
   *
   * 这一行里**只有单行短内容**（标题、条数、开关、预览按钮），所以 `align-items: center`
   * 在这里是对的——标题行里**只有单行短内容**（说明挪进了 title）。
   * 判据永远问同一句：**行里有没有会换行的子元素**？没有 ⇒ 居中安全；有 ⇒ 用栅格 + 顶部对齐。
   */
  /**
   * ★ 分批第 257 批：`<label class="mem-switch">` 原来**没有样式**，于是继承了全局的
   *   `label { display: block; margin-bottom: var(--sp-3) }`——勾选框自成一块、上下各顶
   *   一行，看着像"布局坏了"。这里把它收成行内的小开关。
   */
  .mem-switch input {
    margin: 0;
  }

  /* ★ 274 批：只读态的记忆开关留在原位，只是锁住（不再换成一行灰字）。 */
  .mem-switch.locked {
    cursor: not-allowed;
    color: var(--text-faint);
  }

  .mem-switch.locked input {
    cursor: not-allowed;
  }

  .mem-add.locked select,
  .mem-add.locked input {
    background: var(--surface-2);
    border-style: dashed;
    color: var(--text-dim);
    cursor: not-allowed;
  }

  .mem-add.locked .btn--tight {
    border-style: dashed;
    color: var(--text-faint);
    background: transparent;
    cursor: not-allowed;
  }

  /* 行内动作在只读态原地灰掉（虚线框），行高与列宽不变 */
  .mem-actions .btn--mini:disabled {
    border-style: dashed;
    color: var(--text-faint);
    background: transparent;
    cursor: not-allowed;
  }

  /* 只读态（不是 disabled）：沿用同一个视觉。禁用态本身归 app.css 的
     `.btn--link:disabled`，这里不再重复一份。 */
  .btn--link.locked {
    color: var(--text-faint);
    cursor: not-allowed;
  }
  /**
   * ★ 分批第 254 批：列表**限高 + 内部滚动**。
   *   上限是 100 条（第 267 批；单条压到 80 字）——真攒满时这一节会把整页顶到看不见底，
   *   而"它还记着什么"这件事不需要一次摊满整屏。
   */
  .mem-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    /* ⚠️ 这里原来写的是 `overflow: hidden`（那是给圆角裁切的）——它会把下面的
       `overflow-y: auto` 覆盖掉，于是"限高滚动"这条规则失效。合成一条写清楚。 */
    overflow-x: hidden;
    overflow-y: auto;
    max-height: 22rem;
    overscroll-behavior: contain;
  }
  /* 一条一行：★ + 类型 + 正文（省略号）+ 右侧极小的"用过几次"；动作悬停才出 */
  .mem-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 2rem;
    padding: var(--sp-1) var(--sp-2) var(--sp-1) var(--sp-2);
    border-top: 1px solid var(--line);
    background: var(--surface);
  }
  .mem-list .mem-row:first-child {
    border-top: 0;
  }
  .mem-row:hover,
  .mem-row:focus-within {
    background: var(--surface-hover);
  }
  .mem-row[data-pinned='1'] {
    box-shadow: inset 2px 0 0 var(--warn);
  }
  .mem-row.dropped {
    opacity: 0.55;
  }
  .mem-row.dropped .mem-text {
    text-decoration: line-through;
  }
  .mem-pin {
    flex: 0 0 auto;
    width: 1rem;
    padding: 0;
    border: 0;
    background: none;
    color: transparent;
    cursor: pointer;
    font-size: var(--fs-sm);
    line-height: 1;
  }
  .mem-row:hover .mem-pin {
    color: var(--text-faint);
  }
  .mem-pin.on {
    color: var(--warn);
  }
  .mem-kind {
    flex: 0 0 auto;
    font-size: var(--fs-xs);
    padding: 0 var(--sp-2);
    border-radius: var(--radius-pill);
    border: 1px solid var(--line-strong);
    color: var(--text-dim);
    white-space: nowrap;
  }
  .mem-kind[data-kind='preference'] { color: var(--status-review); }
  .mem-kind[data-kind='commitment'] { color: var(--good); }
  .mem-kind[data-kind='lesson'] { color: var(--warn); }
  .mem-kind[data-kind='fact'] { color: var(--accent); }
  .mem-text {
  /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    flex: 1 1 auto;
    min-width: 0;
  }
  .mem-text-input {
    flex: 1 1 auto;
    min-width: 0;
    font: inherit;
    font-size: var(--fs-base);
    padding: 0 var(--sp-2);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--text);
  }
  .mem-meta {
    flex: 0 0 auto;
    font-size: var(--fs-xs);
    color: var(--text-faint);
    white-space: nowrap;
  }
  .mem-actions {
    flex: 0 0 auto;
    display: flex;
    gap: 2px;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .mem-row:hover .mem-actions,
  .mem-row:focus-within .mem-actions {
    opacity: 1;
  }
  .mem-add {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
    margin-top: var(--sp-2);
  }
  .mem-add select {
    flex: 0 0 auto;
    font-size: var(--fs-sm);
  }
  .mem-add input {
    flex: 1 1 auto;
    min-width: 0;
  }
  /* 记忆行的「改 / 删」、表单里的「记下」、标题旁的「重命名」三处按钮
     已经统一到 `styles/app.css` 的 `.btn--mini / .btn--tight / .btn--link`
     （298 批：这三个类原来只在本组件里存在，别处要用就得再抄一遍）。 */
  .btn--link:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* 预览抽屉（只读） */
  .mem-preview-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    z-index: 40;
  }
  .mem-preview {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(52rem, 94vw);
    z-index: 50;
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border-left: 1px solid var(--line);
    box-shadow: var(--shadow-2);
  }
  .mem-preview-head {
    flex: 0 0 auto;
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--sp-4) var(--sp-5);
    border-bottom: 1px solid var(--line);
  }
  /**
   * ★ D179：这里原来把 h2 压回 `--fs-lg`（全局 h2 曾是 22px）——现在全局就是 17px，
   * 这一条和另外三处同款覆盖一起删了（同一个值写四遍 = 层级没定义）。
   */
  .mem-preview-head h2 {
    margin: 0;
  }
  .mem-preview-head .spacer {
    flex: 1;
  }
  .mem-preview-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: var(--sp-4) var(--sp-5);
  }
  .mem-preview-stats {
    margin: 0 0 var(--sp-2);
  }
  .mem-preview-text {
    margin: 0;
    padding: var(--sp-3);
    font-family: var(--font-mono);
    font-size: var(--fs-sm);
    line-height: 1.65;
    white-space: pre-wrap;
    color: var(--text-dim);
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
</style>
