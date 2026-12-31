<script lang="ts">
  import { onMount } from 'svelte'
  import {
    loadAgents,
    loadSkills,
    agents,
    skills,
  } from '../lib/stores.ts'
  import { go, showToast } from '../lib/view.ts'
  import { takeFocusIntent } from '../lib/focus-intent.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import {
    remoteCatalog,
    remoteError,
    remoteLoading,
    remoteUrlValue,
    refreshRemote,
  } from '../lib/remote-store.ts'
  import { remoteDirectory } from '../lib/remote.ts'
  import {
    buildInstallAgentCatalog,
    buildInstallSkillCatalog,
    filterInstallCatalog,
    type InstallCatalogFilter,
  } from '../lib/install-catalog.ts'
  import {
    catalogEntryState,
    agentCatalogEntryState,
    skillPackCatalogEntryState,
  } from '../lib/skill-catalog.ts'
  import { fetchSkillList, type SkillListEntry, type SkillListResult } from '../lib/skill-list.ts'
  import { t, tx } from '../lib/i18n.ts'
  import { Table } from '@agentdeck/ui/components'
  import {
    InstallError,
    describeInstallMessages,
    installErrorHintMessage,
    installFromPathOrUrl,
    installRemoteEntry,
    installSkillPackFromPathOrUrl,
    renderInstallMessage,
    type InstallMessage,
    type InstallResult,
  } from '../lib/skill-install.ts'
  import { ApiError } from '../lib/api.ts'
  import {
    checkAgentPackageUpdate,
    installAgentPackage,
    installRemoteAgentPackage,
  } from '../lib/agent-install.ts'

  /**
   * 安装（2026-12，使用者立项）：装技能和智能体的**独立一页**。
   *
   * ★ 从技能页拆出来：技能页只剩「已安装」列表管理，装东西统一进这一页。
   *   主结构按**装什么**分两个大页签（技能 / 智能体）——先选装什么，再看从哪装；
   *   这样"装一个智能体"不会被几十条技能淹没（技能与智能体走两条不同的接口、
   *   装进两个不同的库，是最该分清楚的一件事）。
   *
   * 每个种类下只分两个入口：目录安装（本地清单与远端目录合并）和链接/GitHub/
   * 包目录。来源是目录里的筛选条件，不再要求使用者先按来源换页。
   */
  /** 大页签：装什么。 */
  let kindTab: 'skills' | 'agents' = 'skills'
  let tab: 'catalog' | 'path' = 'catalog'
  let sourceInput = ''
  let nameInput = ''
  let agentTab: 'catalog' | 'path' = 'catalog'
  let catalogSource: InstallCatalogFilter = 'all'
  let agentSourceInput = ''
  let agentNameInput = ''
  /**
   * 「本地清单」的内容。
   *
   * ★ 与远端目录（`remote-store.ts` 那个 store）不同，这里用**组件本地状态**：
   *   清单只有这一个组件读，没有跨视图共享的需要。技能/智能体两个大页签共享同一份
   *   （它们读的是同一份清单）。`null` = 还没取过（进页才取）。
   */
  let skillList: SkillListResult | null = null
  let skillListLoading = false
  /** 清单**本身**取不到（daemon 起不来 / 文件坏了）——渲染成一整块红字。 */
  let skillListError = ''
  /**
   * 允许替换同名 skill。
   *
   * ★ 这个勾选框不是可选项，是**必要的逃生口**：daemon 对同名一律拒绝写入
   *   （避免"下载顺手覆盖了你自己的东西"），而它要求"确实要替换请显式传
   *   overwrite: true"。界面若不提供这个开关，同名冲突在浏览器里就是一条**死路**——
   *   使用者看到的是一句"请显式传 overwrite: true"，而他根本没有地方传。
   *   （智能体不在这里勾：它有自己的一轮「覆盖确认」弹框。）
   */
  let overwrite = false
  let busy = false
  let errorMessage = ''
  /**
   * 页面级错误：智能体装到一半撞上重名、使用者点了「拒绝」之后，把服务端原文亮出来
   *   （与技能页的卸载错误同一个位置：页面顶部，装/卸的失败要在触发它的地方看见）。
   */
  let pageError = ''
  /**
   * 智能体安装的「没装进来的东西」（2026-12，与技能结果区的 ignored 对齐）：
   * 装好了但包里有些东西明确没落盘（memory.jsonl 本机专属、二进制被拒）——
   * 只有 toast 的话使用者永远不会知道"少了什么"。非空时在页面顶部亮一行 warn。
   */
  let agentInstallNote = ''
  /**
   * 失败时"那我该怎么做"的**键 + 插值**（认不出的错误码是 `null`）。
   *
   * ★ 存键、不存渲染好的句子：这条提示是界面的一部分，切语言时要跟着变，所以渲染
   *   交给标记里的 `$t`。
   */
  let errorHint: InstallMessage | null = null
  let result: InstallResult | null = null
  /**
   * 安装结果的几段话，同样是**键 + 插值**（`describeInstallMessages()` 产出）。
   *
   * ★ 理由同上：装完之后切语言，这几行字必须跟着变，不能在装的那一刻就被写成中文。
   */
  let note: InstallMessage[] = []

  function resetFeedback(): void {
    errorMessage = ''
    errorHint = null
    result = null
    note = []
    pageError = ''
    agentInstallNote = ''
  }

  function goSkillPathTab(): void {
    tab = 'path'
    resetFeedback()
  }

  function goAgentPathTab(): void {
    agentTab = 'path'
    resetFeedback()
  }

  async function runInstall(fn: () => Promise<InstallResult>): Promise<void> {
    busy = true
    resetFeedback()
    try {
      result = await fn()
      const messages = describeInstallMessages(result)
      // 空数组是它说"什么都没发生"的方式。空**不等于**没话说：不补这一句，装了一趟
      // 而结果毫无改动的技能会只留一片空白。
      note = messages.length > 0 ? messages : [{ id: 'install.noChange' }]
      // 装完立刻刷新技能列表：已安装状态（按钮上的「已安装」）按 $skills 判，
      // 不刷新的话它一直显示「安装」，使用者以为没装上（operations-discipline §8）
      await loadSkills()
    } catch (err) {
      if (err instanceof InstallError) {
        errorMessage = err.message
        errorHint = installErrorHintMessage(err.code)
        // 括号（以及英文侧的前导空格）在词条里：写死在标记里的话，英文界面就会
        // 冒出全角括号——那正是 D39 要消掉的"一半中文"。
        if (err.detail) errorMessage += tx('install.errDetail', { detail: err.detail })
        note = [{ id: 'skills.noteFailed', params: { code: err.code } }]
      } else {
        errorMessage = err instanceof Error ? err.message : String(err)
      }
    } finally {
      busy = false
    }
  }

  /**
   * 从输入的内容猜是路径还是链接。
   *
   * 让使用者多做一次"选定类型"的下拉是没必要的：`/` 开头或 `~` 开头就是路径，
   * 有 `://` 就是链接。猜错也不要紧——填错了服务端会明确告诉他。
   */
  function submitPath(): void {
    const value = sourceInput.trim()
    if (value === '') {
      errorMessage = tx('skills.errEmptySource')
      return
    }
    const kind = /^[a-z]+:\/\//i.test(value) ? 'url' : 'path'
    void runInstall(() =>
      installFromPathOrUrl({
        kind,
        value,
        ...(nameInput.trim() ? { name: nameInput.trim() } : {}),
        ...(overwrite ? { overwrite: true } : {}),
      }),
    )
  }

  function installFromCatalog(name: string): void {
    const entry = $remoteCatalog?.skills.find((s) => s.name === name)
    if (!entry) {
      errorMessage = tx('skills.errNoRemoteEntry', { name })
      return
    }
    // ★ 状态由 `catalogEntryState` 统一判定：它是纯函数、有测试。
    //   界面**不自己**拼"要不要 overwrite"——那正是"更新/替换"这类动作
    //   容易写错的地方（漏了 overwrite 会被拒，多加了会覆盖不该覆盖的东西）。
    const state = catalogEntryState(
      $skills.find((s) => s.name === entry.name),
      { name: entry.name, version: entry.version },
    )
    void runInstall(async () => {
      const pkg = await remoteDirectory.skill(entry.name)
      return installRemoteEntry({
        name: pkg.name,
        body: pkg.body,
        files: pkg.files,
        executable: pkg.executable,
        version: pkg.version,
        sourceRef: `remote:${pkg.name}`,
        ...(state.needsOverwrite || overwrite ? { overwrite: true } : {}),
      })
    })
  }

  /**
   * 从「本地清单」装一条**技能**（kind=skill 条目）。
   *
   * ★ 清单给的是**安装方法**（url / path），不是内容——所以这里走的是**老路**
   *   `installFromPathOrUrl`，由 daemon 现去取。与远端目录那条（内容已抓好、
   *   走 payload 路）是两条不同的路，只是最终都落到同一个安装接口。
   *
   * ★ 状态同样由 `catalogEntryState` 判：清单里**没有版本号**，所以传 `version: null`
   *   ——本地有同名时它给出「替换」并要求 overwrite，本地没有时是「安装」。
   *   界面不自己拼"要不要 overwrite"（那正是最容易写错的地方）。
   */
  function installFromList(entry: SkillListEntry): void {
    if (entry.kind === 'skill-pack') {
      if (!entry.packId) {
        errorMessage = `技能包「${entry.name}」缺少 packId`
        return
      }
      const local = $skills.find((skill) => skill.skillPack?.id === entry.packId)
      const state = skillPackCatalogEntryState(local, {
        packId: entry.packId,
        name: entry.name,
      })
      void runInstall(() =>
        installSkillPackFromPathOrUrl({
          packId: entry.packId!,
          name: entry.name,
          kind: entry.source.kind,
          value: entry.source.value,
          ...(state.needsOverwrite || overwrite ? { overwrite: true } : {}),
        }),
      )
      return
    }
    const state = catalogEntryState($skills.find((s) => s.name === entry.name), {
      name: entry.name,
      version: null,
    })
    void runInstall(() =>
      installFromPathOrUrl({
        kind: entry.source.kind,
        value: entry.source.value,
        ...(state.needsOverwrite || overwrite ? { overwrite: true } : {}),
      }),
    )
  }

  /**
   * 从「本地清单」装一条**智能体**（kind=agent 条目）。
   *
   * 与 `installFromList`（技能）是两条路：技能走 `POST /api/skills/install`，智能体
   * 走 `POST /api/agents/install`（实体包：agent.json + instructions.md + skills/）。
   * 清单给的是**安装方法**（url / path），真正取包由 daemon 现去抓（出网白名单与
   * 限额与技能同一套）。
   *
   * ★ 重名确认：装到一半撞上本机已有同目录智能体（409 name_taken）**不是装错了**，
   *   而是"要替换"需要使用者点头——弹平台确认框（拒绝 / 覆盖），确认了才带
   *   `overwrite: true` 重试。覆盖替换内容、**保留记忆**（记忆是本机专属）。
   *   为什么是"装的时候才发现"而不是"点按钮前就拦"：清单条目与 $agents 的名字
   *   比对（`agentCatalogEntryState`）已经能拦掉"名字完全一样"的情形（显示成
   *   「已安装」）；但目录冲突是 **slug 多对一**（`写作员` 与 `写作 员` 算出同一个
   *   目录，D231），列表比对不出来，只有 daemon 落盘前知道。
   */
  async function installAgentFromList(entry: SkillListEntry): Promise<void> {
    const state = agentCatalogEntryState($agents.find((a) => a.name === entry.name), {
      name: entry.name,
    })
    await runAgentInstall(
      { kind: entry.source.kind, value: entry.source.value },
      entry.name,
      state.needsOverwrite,
    )
  }

  /**
   * 智能体实体包安装的**公共执行体**（清单条目与手输来源共用一条路）。
   *
   * 装（或确认覆盖后重试）→ toast + 「没装进来的东西」一行 → 重拉 $agents。
   * 409 弹确认（拒绝 / 覆盖），确认了带 `overwrite: true` 重试。
   */
  type AgentInstallSource =
    | { kind: 'url' | 'path'; value: string }
    | { kind: 'remote'; name: string; files: Record<string, string>; executable: string[] }

  async function runAgentInstall(
    source: AgentInstallSource,
    name: string,
    overwrite: boolean,
  ): Promise<void> {
    busy = true
    try {
      const result =
        source.kind === 'remote'
          ? await installRemoteAgentPackage({
              name: source.name,
              files: source.files,
              executable: source.executable,
              ...(overwrite ? { overwrite: true } : {}),
            })
          : await installAgentPackage({
              source,
              name,
              ...(overwrite ? { overwrite: true } : {}),
            })
      if (result.overwritten) {
        showToast(tx('skills.agentOverwritten', { name }))
      } else {
        showToast(tx('skills.agentInstalled', { name }))
      }
      // ★ 与技能结果区的 ignored 对齐：包里有些东西明确没装进来（memory.jsonl
      //    本机专属、二进制被拒）必须露出来——只有 toast 的话，使用者不知道
      //    "装好了但少了什么"。
      agentInstallNote =
        result.ignored.length > 0
          ? tx('install.agentIgnoredNote', {
              list: result.ignored.map((i) => `${i.path}（${i.reason}）`).join('、'),
            })
          : ''
      // 智能体包可能把本地缺失的共享技能一并装进技能库；两边都要刷新，
      // 否则智能体已安装，但技能页仍显示没有该技能。
      await Promise.all([loadAgents(), loadSkills()])
    } catch (err) {
      // 409 name_taken = 本机已有同目录智能体（名字对不上也算，见 installAgentFromList）。
      // 弹确认（拒绝 / 覆盖）；确认了带 overwrite 重试，否则把服务端原文亮出来。
      if (err instanceof ApiError && err.status === 409) {
        const confirmed = await askConfirm({
          title: tx('agents.conflictTitle'),
          message: tx('agents.conflictBody', { name }),
          confirmLabel: tx('agents.conflictOverwrite'),
          danger: true,
        })
        if (confirmed) await runAgentInstall(source, name, true)
        else pageError = err instanceof Error ? err.message : String(err)
      } else {
        pageError = err instanceof Error ? err.message : String(err)
      }
    } finally {
      busy = false
    }
  }

  async function installAgentFromRemote(name: string): Promise<void> {
    const entry = $remoteCatalog?.agents.find((agent) => agent.name === name)
    if (entry === undefined) {
      pageError = tx('skills.errNoRemoteEntry', { name })
      return
    }
    busy = true
    pageError = ''
    try {
      const pkg = await remoteDirectory.agent(entry.name)
      const state = agentCatalogEntryState($agents.find((agent) => agent.name === entry.name), {
        name: entry.name,
      })
      busy = false
      await runAgentInstall(
        {
          kind: 'remote',
          name: pkg.name,
          files: pkg.files,
          executable: pkg.executable,
        },
        pkg.name,
        state.needsOverwrite,
      )
    } catch (error) {
      busy = false
      pageError = error instanceof Error ? error.message : String(error)
    }
  }

  /**
   * 从「路径/GitHub」装一个智能体实体包（2026-12，手输来源——与技能页签同款入口）。
   *
   * 从输入猜路径还是链接（与 `submitPath` 同一规则：`/`/`~` 开头是路径，有 `://`
   * 是链接；猜错服务端会明确说）。名字**可留空**：留空 = 按包内 agent.json 的名字
   * （手输来源没有清单声明名可以对账，包内名字就是身份）。
   */
  function submitAgentPath(): void {
    const value = agentSourceInput.trim()
    if (value === '') {
      pageError = tx('skills.errEmptySource')
      return
    }
    const kind = /^[a-z]+:\/\//i.test(value) ? 'url' : 'path'
    void runAgentInstall({ kind, value }, agentNameInput.trim(), false)
  }

  /**
   * 智能体实体包「检查更新」（2026-12）：照 `packageRef` 记的来源**再取一次**、
   * 逐文件比包内容（agent.json 的 name / instructions.md / skills/**）。
   *
   * ★ 只比不写（daemon 不落盘）：没变化 ⇒ toast「已是最新」；有变化 ⇒ 弹确认
   *   （列出新增/改动/删除）→ 确认后走 `doInstallAgent(entry, true)` 覆盖重装
   *   （保留记忆）——与技能「检查更新 → 确认覆盖」同一形状，只是智能体这边
   *   覆盖入口明确要人点头（装过的智能体可能被你改过，不能静默覆盖）。
   *
   * ⚠ 错误原文照显示：`no_source`（不是实体包装的）/ `source_missing`（来源没了）/
   *   `bad_package`（来源那份包坏了）都是服务端说清的，前端不改写。
   */
  async function checkAgentPackageUpdateRow(
    entry: SkillListEntry,
    // ⚠️ packageRef 允许 undefined：模板里的 `{#if local?.packageRef}` 保证调用时
    //    一定存在，但 svelte 不窄化类型，参数类型放宽才不会编译失败。
    local: { id: string; packageRef?: unknown },
  ): Promise<void> {
    busy = true
    try {
      const result = await checkAgentPackageUpdate(local.id)
      if (!result.changed) {
        showToast(tx('install.agentUpToDate', { name: entry.name }))
        return
      }
      const files = [...result.added, ...result.modified, ...result.removed]
      const shown =
        files.slice(0, 8).join('、') + (files.length > 8 ? `…（共 ${files.length} 项）` : '')
      const confirmed = await askConfirm({
        title: tx('install.agentUpdateTitle', { name: entry.name }),
        message: tx('install.agentUpdateBody', {
          added: result.added.length,
          modified: result.modified.length,
          removed: result.removed.length,
          files: shown,
        }),
        confirmLabel: tx('install.agentUpdateApply'),
        danger: true,
      })
      if (confirmed)
        await runAgentInstall(
          result.source ?? { kind: entry.source.kind, value: entry.source.value },
          entry.name,
          true,
        )
    } catch (err) {
      pageError = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  function checkAgentCatalogUpdate(name: string): void {
    const entry = agentCatalogAll.find(
      (candidate) => candidate.source === 'local' && candidate.name === name,
    )
    const local = $agents.find((agent) => agent.name === name)
    if (entry?.local && local?.packageRef) {
      void checkAgentPackageUpdateRow(entry.local, local)
    }
  }

  /**
   * 取安装清单。
   *
   * ★★ D460（使用者定调）：「切换到页面只去远端拿一次……多一个刷新按钮，用户点了才刷新」。
   *   · 进这一页时取**一次**（`onMount`），页签之间来回切**不再取**；
   *   · 表头那颗「刷新」是唯一的重取入口（`refresh: true` ⇒ daemon 绕过缓存再取一次）。
   * 为什么不能"每次切页签都取"：清单现在来自 GitHub，一次请求就是一次网络往返——
   * 页签是"看"的动作，不该顺带发请求。
   *
   * ⚠️ 取失败时**不渲染表**，只显示一行说明（`skillListError`），并保留「刷新」让人重试：
   *   "读不到"与"清单是空的"必须是两件能分开的事。
   */
  async function loadSkillListOnce(options: { refresh?: boolean } = {}): Promise<void> {
    skillListLoading = true
    skillListError = ''
    try {
      skillList = await fetchSkillList(options)
    } catch (err) {
      // 取不到（网络 / 地址 / 格式）时 daemon 返回非 2xx——原文带回来显示，不在前端改写。
      skillListError = err instanceof Error ? err.message : String(err)
    } finally {
      skillListLoading = false
    }
  }

  async function refreshCatalog(): Promise<void> {
    await Promise.all([loadSkillListOnce({ refresh: true }), refreshRemote()])
  }

  /**
   * 类别 id 是清单里的机器值（英文，如 `software`），显示名在 `skills.cat*` 词条里。
   * 统一目录不再按类别折叠，但每行仍保留类别，避免合并来源后丢掉原有信息。
   */
  // ⚠️ 写成 `as const`：`tx` 只接受词表里**真的有**的键（字面量联合），
  //    `Record<string, string>` 会退化成 `string` 而被它拒。
  const CATEGORY_KEYS = {
    software: 'skills.catSoftware',
    docs: 'skills.catDocs',
    slides: 'skills.catSlides',
    visual: 'skills.catVisual',
    research: 'skills.catResearch',
    planning: 'skills.catPlanning',
    persona: 'skills.catPersona',
    writing: 'skills.catWriting',
    security: 'skills.catSecurity',
    other: 'skills.catOther',
  } as const
  function catLabel(id: string): string {
    const key = CATEGORY_KEYS[id as keyof typeof CATEGORY_KEYS]
    return key ? tx(key) : id
  }

  $: skillCatalogAll = buildInstallSkillCatalog(
    skillList?.entries ?? [],
    $remoteCatalog?.skills ?? [],
    $remoteUrlValue,
  )
  $: agentCatalogAll = buildInstallAgentCatalog(
    skillList?.entries ?? [],
    $remoteCatalog?.agents ?? [],
    $remoteUrlValue,
  )
  $: skillCatalog = filterInstallCatalog(skillCatalogAll, catalogSource)
  $: agentCatalog = filterInstallCatalog(agentCatalogAll, catalogSource)
  $: catalogLoading =
    catalogSource === 'local'
      ? skillListLoading && skillList === null
      : catalogSource === 'remote'
        ? $remoteLoading && $remoteCatalog === null
        : (skillListLoading && skillList === null) ||
          ($remoteLoading && $remoteCatalog === null)

  onMount(() => {
    const returnTarget = takeFocusIntent('install')
    if (returnTarget === 'remote') {
      kindTab = 'skills'
      tab = 'catalog'
      catalogSource = 'remote'
    }
    // 进页取一次本地清单，并在后台刷新远端目录；切换来源筛选不重新发请求。
    void loadSkillListOnce()
    void refreshRemote()
    // ★ 已安装状态按 $skills / $agents 判：这两个 store 由技能页 / 智能体页负责拉，
    //   这里不能假设使用者先去过那两页，所以进页各拉一次。
    void loadSkills()
    void loadAgents()
  })
</script>

<section class="pane detail-pane" aria-label={$t('install.title')} data-install>
  {#if pageError}
    <div class="notice bad">{pageError}</div>
  {/if}
  {#if agentInstallNote}
    <div class="notice warn">{agentInstallNote}</div>
  {/if}

  <div class="pane-body detail-scroll">
    <div class="tabs">
      <button
        type="button"
        class={kindTab === 'skills' ? 'tab active' : 'tab'}
        onclick={() => {
          kindTab = 'skills'
          resetFeedback()
        }}
      >
        {$t('install.tabSkills')}
      </button>
      <button
        type="button"
        class={kindTab === 'agents' ? 'tab active' : 'tab'}
        onclick={() => {
          kindTab = 'agents'
          resetFeedback()
        }}
      >
        {$t('install.tabAgents')}
      </button>
    </div>

    {#if kindTab === 'skills'}
      <p class="hint fs-sm install-source-lead">{$t('install.chooseSource')}</p>
      <div class="install-source-grid" role="group" aria-label={$t('install.chooseSource')}>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={tab === 'catalog'}
          data-install-catalog-entry="skills"
          onclick={() => {
            tab = 'catalog'
            resetFeedback()
          }}
        >
          <strong>{$t('install.tabCatalog')}</strong>
          <span class="faint fs-xs">{$t('install.sourceCatalogHint')}</span>
        </button>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={tab === 'path'}
          data-install-path-entry="skills"
          onclick={() => {
            tab = 'path'
            resetFeedback()
          }}
        >
          <strong>{$t('install.tabLink')}</strong>
          <span class="faint fs-xs">{$t('install.sourceLinkHint')}</span>
        </button>
      </div>
      <div class="install-manage">
        <span class="hint fs-xs">{$t('install.managedHint')}</span>
        <button
          type="button"
          class="btn btn--ghost btn--sm"
          data-install-local-skills-link
          onclick={() => go('skills')}
        >
          {$t('install.openSkills')}
        </button>
      </div>

      {#if tab === 'path'}
        <div class="notice" data-install-link-hint>
          <span class="fs-xs">{$t('install.linkHint')}</span>
        </div>
        <div class="field">
          <label for="skill-source">{$t('skills.pathLabel')}</label>
          <input
            id="skill-source"
            bind:value={sourceInput}
            placeholder={$t('skills.sourcePlaceholder')}
            onkeydown={(event) => event.key === 'Enter' && submitPath()}
          />
          <p class="faint fs-xs">
            {$t('skills.pathHintBefore')}<strong>{$t('skills.pathHintStrong')}</strong>{$t('skills.pathHintMid')}<strong>{$t('skills.pathHintSupportStrong')}</strong>{$t('skills.pathHintAfter')}
          </p>
        </div>

        <div class="field">
          <label for="skill-name">{$t('skills.nameLabel')}</label>
          <input id="skill-name" bind:value={nameInput} placeholder="my-skill" />
        </div>

        <button
          type="button"
          class="btn btn--primary"
          data-install-submit
          disabled={busy}
          onclick={submitPath}
        >{busy ? $t('skills.installing') : $t('skills.installCheck')}</button>
      {:else}
        <div class="field">
          <div class="field-row list-toolbar catalog-toolbar">
            <div class="catalog-filter" role="group" aria-label={$t('install.sourceFilter')}>
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                class:active={catalogSource === 'all'}
                aria-pressed={catalogSource === 'all'}
                data-catalog-source="all"
                onclick={() => (catalogSource = 'all')}
              >{$t('install.sourceAll')}</button>
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                class:active={catalogSource === 'local'}
                aria-pressed={catalogSource === 'local'}
                data-catalog-source="local"
                onclick={() => (catalogSource = 'local')}
              >{$t('install.sourceLocal')}</button>
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                class:active={catalogSource === 'remote'}
                aria-pressed={catalogSource === 'remote'}
                data-catalog-source="remote"
                onclick={() => (catalogSource = 'remote')}
              >{$t('install.sourceRemote')}</button>
            </div>
            <span class="catalog-toolbar-spacer"></span>
            <span class="hint fs-xs ellipsis catalog-remote-url" title={$remoteUrlValue}>{$remoteUrlValue}</span>
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              data-catalog-settings
              onclick={() => go('settings')}
            >{$t('install.remoteSettings')}</button>
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={skillListLoading || $remoteLoading}
              data-refresh-catalog
              onclick={() => void refreshCatalog()}
            >{skillListLoading || $remoteLoading ? $t('install.catalogLoading') : $t('install.catalogRefresh')}</button>
          </div>

          {#if catalogSource !== 'remote' && skillListError}
            <div class="notice bad empty-recovery" data-catalog-error="local">
              <span>{$t('skills.listLoadFailed', { error: skillListError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                disabled={skillListLoading}
                onclick={() => void loadSkillListOnce({ refresh: true })}
              >{$t('common.retry')}</button>
            </div>
          {/if}
          {#if catalogSource !== 'local' && $remoteError}
            <div class="notice bad empty-recovery" data-catalog-error="remote">
              <span>{$t('skills.remoteUnavailable', { error: $remoteError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                disabled={$remoteLoading}
                onclick={() => void refreshRemote()}
              >{$t('common.retry')}</button>
            </div>
          {/if}

          {#if skillCatalog.length > 0}
            <Table
              tableClass="table--tight catalog-table"
              columns={[
                { label: $t('skills.colName') },
                { label: $t('skills.colSource') },
                { label: $t('skills.colSummary') },
                { label: '', ariaLabel: $t('skills.colActions') },
              ]}
            >
              {#snippet rows()}
                {#each skillCatalog as item (item.key)}
                  {@const local = item.packId
                    ? $skills.find((skill) => skill.skillPack?.id === item.packId)
                    : $skills.find((skill) => skill.name === item.name)}
                  {@const state = item.packId
                    ? skillPackCatalogEntryState(local, { packId: item.packId, name: item.name })
                    : catalogEntryState(local, { name: item.name, version: item.version })}
                  {@const detail = item.remote
                    ? `${item.version ? `v${item.version}` : $t('common.noVersion')}${item.fileCount === null ? '' : ` · ${$t('install.remoteFileCount', { count: item.fileCount })}`}`
                    : item.categories.map(catLabel).join(' · ')}
                  <tr data-catalog-item={item.key}>
                    <td class="catalog-item-cell">
                      <div class="catalog-item-main">
                        <div class="catalog-item-title">
                          <code class="catalog-item-name ellipsis" title={item.name}>{item.name}</code>
                          <span class="catalog-item-kind">{$t(item.kind === 'skill-pack' ? 'install.typeSkillPack' : 'install.typeSkill')}</span>
                        </div>
                        {#if detail}
                          <div class="catalog-item-meta faint fs-xs ellipsis" title={detail}>{detail}</div>
                        {/if}
                      </div>
                    </td>
                    <td class="catalog-source-cell">
                      <div class="catalog-source-line">
                        <span class="catalog-source-tag">
                          {item.source === 'local' ? $t('install.sourceLocal') : $t('install.sourceRemote')}
                        </span>
                        <span class="faint fs-xs list-source ellipsis" title={item.sourceDetail}>{item.sourceDetail}</span>
                      </div>
                    </td>
                    <td class="catalog-summary-cell faint fs-xs">
                      <div class="ellipsis" title={item.summary || '—'}>{item.summary || '—'}</div>
                      {#if item.needs}
                        <div class="warn fs-xs">{item.needs}</div>
                      {/if}
                    </td>
                    <td class="catalog-action-cell">
                      <button
                        type="button"
                        class={state.action === 'install' ? 'btn btn--secondary btn--sm' : 'btn btn--sm'}
                        disabled={busy || state.disabled}
                        title={$t(state.hintId, state.hintParams)}
                        onclick={() => item.local ? installFromList(item.local) : installFromCatalog(item.name)}
                      >{$t(state.labelId, state.labelParams)}</button>
                    </td>
                  </tr>
                {/each}
              {/snippet}
            </Table>
          {:else if catalogLoading}
            <div class="skeleton"></div>
          {:else if !((catalogSource !== 'remote' && skillListError) || (catalogSource !== 'local' && $remoteError))}
            <div class="empty">
              <strong>{$t('install.catalogEmptySkills')}</strong>
              <p class="faint fs-xs">{$t('install.catalogEmptyHint')}</p>
              <button type="button" class="btn btn--secondary btn--sm" onclick={goSkillPathTab}>
                {$t('install.goLinkAction')}
              </button>
            </div>
          {/if}

          {#if (skillList?.skipped.length ?? 0) > 0 && catalogSource !== 'remote'}
            <p class="warn fs-xs" style="margin-top:var(--sp-2)">
              {$t('skills.listSkipped', {
                list: skillList?.skipped.map((entry) => `${entry.path}（${entry.reason}）`).join('、') ?? '',
              })}
            </p>
          {/if}
        </div>

        <div class="field">
          <label class="action-chip">
            <input type="checkbox" bind:checked={overwrite} />
            {$t('skills.overwriteLabel')}
          </label>
        </div>
      {/if}

      {#if errorMessage}
        <div class="notice bad" style="margin-top:var(--sp-3)">
          <strong>{$t('skills.failedTitle')}</strong>
          <p style="margin:var(--sp-2) 0 0">{errorMessage}</p>
          {#if errorHint}<p class="faint fs-xs" style="margin:var(--sp-2) 0 0">{renderInstallMessage(errorHint, (id, params) => $t(id, params))}</p>{/if}
        </div>
      {/if}

      {#if result}
        <div class="notice {result.installed.length > 0 ? 'good' : 'warn'}" style="margin-top:var(--sp-3)">
          <strong>{result.installed.length > 0 ? $t('skills.installedTitle') : $t('skills.noChangesTitle')}</strong>
          <p style="margin:var(--sp-2) 0 0">{#each note as message (message)}{renderInstallMessage(message, (id, params) => $t(id, params))}{/each}</p>
          {#if result.included.length > 0}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">
              {$t('skills.includedCount', { count: result.included.length })}
              {#each result.included as file (file.path)}<code>{file.path}</code>{/each}
            </p>
          {/if}
          {#if result.ignored.length > 0}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">
              {$t('skills.ignoredHeading')}
              {#each result.ignored as ignored (ignored.path)}<code>{ignored.path}</code>{$t('install.ignoredReason', { reason: ignored.reason })}{/each}
            </p>
          {/if}
          {#if result.sourceRef}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">{$t('skills.source', { ref: result.sourceRef })}</p>
          {/if}
        </div>
      {/if}
    {:else}
      <p class="hint fs-sm install-source-lead">{$t('install.chooseSource')}</p>
      <div class="install-source-grid" role="group" aria-label={$t('install.chooseSource')}>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={agentTab === 'catalog'}
          data-install-catalog-entry="agents"
          onclick={() => {
            agentTab = 'catalog'
            resetFeedback()
          }}
        >
          <strong>{$t('install.tabCatalog')}</strong>
          <span class="faint fs-xs">{$t('install.sourceCatalogHint')}</span>
        </button>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={agentTab === 'path'}
          data-install-path-entry="agents"
          onclick={() => {
            agentTab = 'path'
            resetFeedback()
          }}
        >
          <strong>{$t('install.tabLink')}</strong>
          <span class="faint fs-xs">{$t('install.sourceLinkHint')}</span>
        </button>
      </div>

      {#if agentTab === 'path'}
        <div class="field">
          <label for="agent-source">{$t('skills.pathLabel')}</label>
          <input
            id="agent-source"
            bind:value={agentSourceInput}
            placeholder={$t('skills.sourcePlaceholder')}
            onkeydown={(event) => event.key === 'Enter' && submitAgentPath()}
          />
          <p class="faint fs-xs">{$t('install.agentPathHint')}</p>
        </div>

        <div class="field">
          <label for="agent-name">{$t('skills.nameLabel')}</label>
          <input
            id="agent-name"
            bind:value={agentNameInput}
            placeholder={$t('install.agentNamePlaceholder')}
          />
        </div>

        <button
          type="button"
          class="btn btn--primary"
          data-agent-install-submit
          disabled={busy}
          onclick={submitAgentPath}
        >{busy ? $t('skills.installing') : $t('skills.installCheck')}</button>
      {:else}
        <div class="field">
          <div class="field-row list-toolbar catalog-toolbar">
            <div class="catalog-filter" role="group" aria-label={$t('install.sourceFilter')}>
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                class:active={catalogSource === 'all'}
                aria-pressed={catalogSource === 'all'}
                data-catalog-source="all"
                onclick={() => (catalogSource = 'all')}
              >{$t('install.sourceAll')}</button>
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                class:active={catalogSource === 'local'}
                aria-pressed={catalogSource === 'local'}
                data-catalog-source="local"
                onclick={() => (catalogSource = 'local')}
              >{$t('install.sourceLocal')}</button>
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                class:active={catalogSource === 'remote'}
                aria-pressed={catalogSource === 'remote'}
                data-catalog-source="remote"
                onclick={() => (catalogSource = 'remote')}
              >{$t('install.sourceRemote')}</button>
            </div>
            <span class="catalog-toolbar-spacer"></span>
            <span class="hint fs-xs ellipsis catalog-remote-url" title={$remoteUrlValue}>{$remoteUrlValue}</span>
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              data-catalog-settings
              onclick={() => go('settings')}
            >{$t('install.remoteSettings')}</button>
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={skillListLoading || $remoteLoading}
              data-refresh-catalog
              onclick={() => void refreshCatalog()}
            >{skillListLoading || $remoteLoading ? $t('install.catalogLoading') : $t('install.catalogRefresh')}</button>
          </div>

          {#if catalogSource !== 'remote' && skillListError}
            <div class="notice bad empty-recovery" data-catalog-error="local">
              <span>{$t('skills.listLoadFailed', { error: skillListError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                disabled={skillListLoading}
                onclick={() => void loadSkillListOnce({ refresh: true })}
              >{$t('common.retry')}</button>
            </div>
          {/if}
          {#if catalogSource !== 'local' && $remoteError}
            <div class="notice bad empty-recovery" data-catalog-error="remote">
              <span>{$t('skills.remoteUnavailable', { error: $remoteError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                disabled={$remoteLoading}
                onclick={() => void refreshRemote()}
              >{$t('common.retry')}</button>
            </div>
          {/if}

          {#if agentCatalog.length > 0}
            <Table
              tableClass="table--tight catalog-table"
              columns={[
                { label: $t('skills.colName') },
                { label: $t('skills.colSource') },
                { label: $t('skills.colSummary') },
                { label: '', ariaLabel: $t('skills.colActions') },
              ]}
            >
              {#snippet rows()}
                {#each agentCatalog as item (item.key)}
                  {@const local = $agents.find((agent) => agent.name === item.name)}
                  {@const state = agentCatalogEntryState(local, { name: item.name })}
                  {@const detail = item.remote
                    ? $t('install.remoteAgentContents', {
                        skills: item.remote.skillCount,
                        subagents: item.remote.subagentCount,
                      })
                    : ''}
                  <tr data-catalog-item={item.key}>
                    <td class="catalog-item-cell">
                      <div class="catalog-item-main">
                        <div class="catalog-item-title">
                          <code class="catalog-item-name ellipsis" title={item.name}>{item.name}</code>
                          <span class="catalog-item-kind">{$t('install.typeAgent')}</span>
                        </div>
                        {#if detail}
                          <div class="catalog-item-meta faint fs-xs ellipsis" title={detail}>{detail}</div>
                        {/if}
                      </div>
                    </td>
                    <td class="catalog-source-cell">
                      <div class="catalog-source-line">
                        <span class="catalog-source-tag">
                          {item.source === 'local' ? $t('install.sourceLocal') : $t('install.sourceRemote')}
                        </span>
                        <span class="faint fs-xs list-source ellipsis" title={item.sourceDetail}>{item.sourceDetail}</span>
                      </div>
                    </td>
                    <td class="catalog-summary-cell faint fs-xs">
                      <div class="ellipsis" title={item.summary || '—'}>{item.summary || '—'}</div>
                      {#if item.needs}
                        <div class="warn fs-xs">{item.needs}</div>
                      {/if}
                    </td>
                    <td class="catalog-action-cell">
                      <div class="action-cell">
                        <button
                          type="button"
                          class={state.action === 'install' ? 'btn btn--secondary btn--sm' : 'btn btn--sm'}
                          disabled={busy || state.disabled}
                          title={$t(state.hintId, state.hintParams)}
                          onclick={() => item.local ? void installAgentFromList(item.local) : void installAgentFromRemote(item.name)}
                        >{$t(state.labelId, state.labelParams)}</button>
                        {#if item.local && local?.packageRef}
                          <button
                            type="button"
                            class="btn btn--ghost btn--sm"
                            disabled={busy}
                            title={$t('install.agentCheckUpdateHint')}
                            onclick={() => checkAgentCatalogUpdate(item.name)}
                          >{$t('install.agentCheckUpdate')}</button>
                        {/if}
                      </div>
                    </td>
                  </tr>
                {/each}
              {/snippet}
            </Table>
          {:else if catalogLoading}
            <div class="skeleton"></div>
          {:else if !((catalogSource !== 'remote' && skillListError) || (catalogSource !== 'local' && $remoteError))}
            <div class="empty">
              <strong>{$t('install.catalogEmptyAgents')}</strong>
              <p class="faint fs-xs">{$t('install.catalogEmptyHint')}</p>
              <button type="button" class="btn btn--secondary btn--sm" onclick={goAgentPathTab}>
                {$t('install.goLinkAction')}
              </button>
            </div>
          {/if}

          {#if (skillList?.skipped.length ?? 0) > 0 && catalogSource !== 'remote'}
            <p class="warn fs-xs" style="margin-top:var(--sp-2)">
              {$t('skills.listSkipped', {
                list: skillList?.skipped.map((entry) => `${entry.path}（${entry.reason}）`).join('、') ?? '',
              })}
            </p>
          {/if}
        </div>
      {/if}
    {/if}
  </div>
</section>

<style>
  .install-source-lead {
    margin: 0 0 var(--sp-2);
  }
  .install-source-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }
  .install-source-card {
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: var(--sp-1);
    width: 100%;
    text-align: left;
    white-space: normal;
  }
  .install-source-card.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }
  .install-manage {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }

  /* 页签与清单段的样式与技能页同一套（那是它们的诞生地，见 Skills.svelte 的
     style 块——这里是"同一控件换了个宿主"，不是新画一套）。 */
  .tabs {
    display: flex;
    gap: var(--sp-1);
    align-items: center;
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--sp-3);
  }

  /* 智能体动作列：已安装 + 「检查更新」两颗按钮并排。 */
  .action-cell {
    display: flex;
    gap: var(--sp-1);
    align-items: center;
  }

  .tab {
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: var(--radius-none);
    padding: var(--sp-2) var(--sp-3);
    color: var(--text-faint);
    cursor: pointer;
    font-size: var(--fs-sm);
  }

  .tab.active {
    color: var(--text);
    border-bottom-color: var(--accent);
  }

  /* overwrite 勾选那一行（与技能页同款）。 */
  .action-chip {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    font-size: var(--fs-xs);
    cursor: pointer;
  }

  /* 清单表头那一行（左边"从哪来"，右边「刷新」）：`space-between` 让刷新贴右缘。 */
  .list-toolbar {
    justify-content: flex-end;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-2);
  }

  .catalog-toolbar {
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }

  .catalog-filter {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
  }

  .catalog-filter .active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
    color: var(--text);
  }

  .catalog-toolbar-spacer {
    flex: 1;
  }

  .catalog-remote-url {
    max-width: 18rem;
  }

  .catalog-source-tag {
    display: inline-block;
    padding: 0 var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }

  .catalog-item-main {
    min-width: 0;
  }

  .catalog-item-title {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }

  .catalog-item-name {
    font-weight: 600;
  }

  .catalog-item-kind {
    flex: 0 0 auto;
    padding: 0 var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: 1.5;
    white-space: nowrap;
  }

  .catalog-item-meta {
    display: block;
    margin-top: 2px;
  }

  .catalog-source-line {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
    overflow: hidden;
  }

  :global(.catalog-table) {
    table-layout: fixed;
    min-width: 52rem;
  }

  /* 固定各列宽度，让长名称、来源和摘要各自在列内省略，而不是把最后的操作列
     推到横向滚动区外。 */
  .catalog-item-cell {
    width: 25%;
  }

  .catalog-source-cell {
    width: 27%;
  }

  .catalog-action-cell {
    width: 5.5rem;
    white-space: nowrap;
  }

  /* 本地清单的「来源」列：一条 GitHub 链接或本地路径可能很长。单行省略、全文在
     title 里——列表是用来扫的，一行被撑成十行就扫不动了。 */
  .list-source {
    /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    display: block;
    flex: 1 1 auto;
    max-width: 100%;
  }

</style>
