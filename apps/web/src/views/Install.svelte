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
  import { catalogEntryState, agentCatalogEntryState } from '../lib/skill-catalog.ts'
  import { fetchSkillList, type SkillListEntry, type SkillListResult } from '../lib/skill-list.ts'
  import { t, tx } from '../lib/i18n.ts'
  import { Table } from '@agentdeck/ui/components'
  import {
    InstallError,
    describeInstallMessages,
    installErrorHintMessage,
    installFromPathOrUrl,
    installRemoteEntry,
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
   * ★ 技能页签内部沿用技能页原来的三个来源页签（清单、路径/GitHub、远端目录——
   *   2026-12 使用者拍板清单排第一、作为默认）；
   *   智能体页签现在只有「从清单装」一条路（手输来源等以后）。
   */
  /** 大页签：装什么。 */
  let kindTab: 'skills' | 'agents' = 'skills'
  /**
   * 技能页签里的来源页签。
   * ⚠️ D426：类型里原来还有 `'dirs'`（「从本地安装」页签）。那个页签整条删掉了——
   *   那一段现在在**技能页主列表下方**（同一屏），与安装无关。
   */
  /**
   * 技能页签的三个来源子页签。
   * ★ 2026-12（使用者拍板）：「从清单安装」排**第一**、作为默认——清单（catalog v2 起
   *   是实体目录）是最常用的一条路，进页就该直接看见它。
   */
  let tab: 'list' | 'path' | 'remote' = 'list'
  let sourceInput = ''
  let nameInput = ''
  /**
   * 智能体页签的来源子页签（2026-12 使用者拍板"可统一的都统一"：给智能体补上
   * 手输来源，推翻此前"智能体先不做手输来源"的暂缓）。清单排第一、默认——
   * 与技能页签同一拍板（"从清单安装"是最常用的一条路，进页就该直接看见它）。
   */
  let agentTab: 'list' | 'path' | 'remote' = 'list'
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
      // ★ 写动作成功之后立即重拉受影响的数据：$agents 不刷新，列表上这颗按钮
      //    会一直显示「安装」，使用者以为没装上（operations-discipline §8）。
      await loadAgents()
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

  /**
   * ══════════════════════════════════════════════════════════════════
   * 「本地清单」按 category 分组、可折叠（默认折叠）
   * ══════════════════════════════════════════════════════════════════
   *
   * ★ 类别 id 是清单里的**机器值**（英文，如 `software`）。**先显示哪一组**是
   *   界面的事，所以顺序写死在这里；**显示名**在词表里（`skills.cat*`，D39）。
   *   认不出的 id（清单比界面新、加了新类别）排到最后、按字母序，并**原样显示
   *   那个 id**——显示一个英文 id 好过把它悄悄丢掉。
   */
  const CATEGORY_ORDER = [
    'software',
    'docs',
    'slides',
    /**
     * ★★ D456（使用者："一个 SKILL 可以在多个类里……你可以根据此特性重新考虑分类"）：
     *   **视觉与品牌**单独成组。原来 `canvas-design`（海报/封面/信息图）与
     *   `brand-guidelines`（品牌规范）挤在「写作、创意 & 媒体」里，`theme-factory`
     *   （配色主题）挤在「幻灯片」里——三条都是"给产物套视觉规范"，却因为产物不同
     *   分在三处。**有了多组归属**之后它们可以同时出现在自己真正的归属和产物组里。
     */
    'visual',
    'research',
    'planning',
    'persona',
    'writing',
    'security',
    'other',
  ]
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

  interface SkillGroup {
    id: string
    entries: SkillListEntry[]
  }

  /**
   * 把清单条目按 `categories` 分组，按 `CATEGORY_ORDER` 排、未知的垫底。
   *
   * ★★ D456：一条条目**可以进多个组**（`pptx` 既是 Office 格式、又是演示产物）。
   *   同一条在几个组里就出现几次——这是事实，不是重复。
   *   ⚠️ D457（使用者："不用写「也在：🎨 视觉与品牌」，没必要"）：条目上**不**标
   *   别的组名。
   *
   * ⚠️ 组内顺序 = 清单里的顺序（`entries` 是原数组），所以"某条在每组里排第几"
   *   由清单自己决定，不在这里排序。
   */
  function groupSkillList(entries: SkillListEntry[]): SkillGroup[] {
    const byCat = new Map<string, SkillListEntry[]>()
    for (const e of entries) {
      for (const cat of e.categories) {
        const list = byCat.get(cat)
        if (list) list.push(e)
        else byCat.set(cat, [e])
      }
    }
    const known = CATEGORY_ORDER.filter((c) => byCat.has(c))
    const unknown = [...byCat.keys()].filter((c) => !CATEGORY_ORDER.includes(c)).sort()
    return [...known, ...unknown].map((id) => ({ id, entries: byCat.get(id)! }))
  }

  /**
   * 哪几组是展开的——**默认全折叠**（空对象）。
   *
   * ⚠️ 这一页是 **legacy 反应式**（用 `let` + `$:`，没有 runes）：改这个对象要
   *    **整体重新赋值**（`{ ...openCats, [id]: … }`）才会触发重渲染，就地改属性
   *    不会。这也是它写成对象而不是 `Set` 的原因（`Set` 就地增删同样不触发）。
   */
  let openCats: Record<string, boolean> = {}
  function toggleCat(id: string): void {
    openCats = { ...openCats, [id]: !openCats[id] }
  }
  // ★ v2：技能条目（kind 缺省 = skill）走类别折叠；智能体条目（kind=agent）平铺。
  //   两个大页签各取各的（智能体页签只显示 agentList）。
  $: skillGroups = groupSkillList((skillList?.entries ?? []).filter((e) => e.kind !== 'agent'))
  $: agentList = (skillList?.entries ?? []).filter((e) => e.kind === 'agent')

  onMount(() => {
    const returnTarget = takeFocusIntent('install')
    if (returnTarget === 'remote') {
      kindTab = 'skills'
      tab = 'remote'
    }
    // ★ 进页取一次清单（daemon 侧有进程内缓存；切页签不再取，表头「刷新」是唯一重取入口）
    void loadSkillListOnce()
    // ★ 已安装状态按 $skills / $agents 判：这两个 store 由技能页 / 智能体页负责拉，
    //   这里不能假设使用者先去过那两页，所以进页各拉一次。
    void loadSkills()
    void loadAgents()
    if ($remoteCatalog === null && (tab === 'remote' || agentTab === 'remote')) {
      void refreshRemote()
    }
  })
</script>

<section class="pane detail-pane" aria-label={$t('install.title')} data-install>
  <!-- ★ 页面级错误（智能体装到一半撞名、使用者点「拒绝」）亮在页面顶部：它是在
     这一页触发的事，就该在这一页看见（与技能页的卸载错误同一位置）。 -->
  {#if pageError}
    <div class="notice bad">{pageError}</div>
  {/if}
  <!-- 智能体安装的「没装进来的东西」：warn 色（不是错误，装是成功的），
       与技能页结果区的 ignored 明细同一个精神——少了什么必须看得见。 -->
  {#if agentInstallNote}
    <div class="notice warn">{agentInstallNote}</div>
  {/if}

  <div class="pane-body detail-scroll">
    <!-- ★ 大页签：先选**装什么**（技能 / 智能体）——两条接口、两个库，
         是这个页面最该分清楚的一件事。 -->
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
      <!-- ══════════ 技能：安装来源用卡片直接说明，不再叠第二层页签 ══════════ -->
      <p class="hint fs-sm install-source-lead">{$t('install.chooseSource')}</p>
      <div class="install-source-grid" role="group" aria-label={$t('install.chooseSource')}>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={tab === 'list'}
          onclick={() => {
            tab = 'list'
            resetFeedback()
            // ★ D460：切页签**不取**（进页时已经取过一次，daemon 侧也有缓存）；
            //   要新的内容点表头那颗「刷新」。
          }}
        >
          <strong>{$t('skills.tabList')}</strong>
          <span class="faint fs-xs">{$t('install.sourceListHint')}</span>
        </button>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={tab === 'path'}
          onclick={() => {
            tab = 'path'
            resetFeedback()
          }}
        >
          <strong>{$t('install.tabLink')}</strong>
          <span class="faint fs-xs">{$t('install.sourceLinkHint')}</span>
        </button>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={tab === 'remote'}
          onclick={() => {
            tab = 'remote'
            resetFeedback()
            void refreshRemote()
          }}
        >
          <strong>{$t('skills.tabRemote')}</strong>
          <span class="faint fs-xs">{$t('install.sourceRemoteHint')}</span>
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
            onkeydown={(e) => e.key === 'Enter' && submitPath()}
          />
          <p class="faint fs-xs">
            {$t('skills.pathHintBefore')}<strong>{$t('skills.pathHintStrong')}</strong>{$t('skills.pathHintMid')}<strong>{$t('skills.pathHintSupportStrong')}</strong>{$t('skills.pathHintAfter')}
          </p>
        </div>

        <div class="field">
          <label for="skill-name">{$t('skills.nameLabel')}</label>
          <input id="skill-name" bind:value={nameInput} placeholder="my-skill" />
        </div>

        <!-- ★ 主操作在**表单末尾**（这一页没有栏头）：与旧面板"栏头右侧那颗按钮"
             同一个动作、同一个回执，只是位置跟着独立页的结构走。 -->
        <button
          type="button"
          class="btn btn--primary"
          data-install-submit
          disabled={busy}
          onclick={submitPath}
        >{busy ? $t('skills.installing') : $t('skills.installCheck')}</button>
      {:else if tab === 'remote'}
        <div class="field">
          <div class="field-row list-toolbar">
            <span class="hint fs-xs" title={$remoteUrlValue}>{$remoteUrlValue}</span>
            <span></span>
            <button type="button" class="btn btn--ghost btn--sm" onclick={() => go('settings')}>
              {$t('install.remoteSettings')}
            </button>
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={$remoteLoading}
              onclick={() => void refreshRemote()}
            >{$remoteLoading ? $t('install.remoteLoading') : $t('install.remoteRefresh')}</button>
          </div>
          {#if $remoteError}
            <div class="notice bad empty-recovery">
              <span>{$t('skills.remoteUnavailable', { error: $remoteError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                onclick={() => void refreshRemote()}
              >{$t('common.retry')}</button>
            </div>
          {:else if $remoteLoading && $remoteCatalog === null}
            <div class="skeleton"></div>
          {:else if $remoteCatalog && $remoteCatalog.skills.length > 0}
            <Table
              tableClass="table--tight"
              columns={[
                { label: $t('skills.colName') },
                { label: $t('skills.colVersion') },
                { label: $t('skills.colSummary') },
                { label: '', ariaLabel: $t('skills.colActions') },
              ]}
            >
              {#snippet rows()}
                {#each $remoteCatalog.skills as s (s.name)}
                    {@const local = $skills.find((x) => x.name === s.name)}
                    {@const state = catalogEntryState(local, { name: s.name, version: s.version })}
                    <tr>
                      <td>
                        <code>{s.name}</code>
                        <div class="faint fs-xs">{$t('install.remoteFileCount', { count: s.fileCount })}</div>
                      </td>
                      <td class="faint fs-xs">{s.version ? `v${s.version}` : $t('common.noVersion')}</td>
                      <td class="faint fs-xs">{s.description ?? '—'}</td>
                      <td>
                        <button
                          type="button"
                          class={state.action === 'update' ? 'btn btn--sm' : 'btn btn--secondary btn--sm'}
                          disabled={busy || state.disabled}
                          title={$t(state.hintId, state.hintParams)}
                          onclick={() => installFromCatalog(s.name)}
                        >
                          {$t(state.labelId, state.labelParams)}
                        </button>
                      </td>
                    </tr>
                {/each}
              {/snippet}
            </Table>
          {:else if !$remoteError}
            <div class="empty">
              <strong>{$t('install.remoteEmptySkills')}</strong>
              <button type="button" class="btn btn--primary btn--sm" onclick={() => go('settings')}>
                {$t('install.remoteSettings')}
              </button>
            </div>
          {/if}
        </div>
      {:else}
        <!-- 本地清单：读的是 daemon 自带的一份「安装方法」JSON（可编辑）。
             ★ 与远端目录不同，这里**不需要**远端服务 / 同步工具 / 登录。 -->
        <div class="field">
          <!--
            ★★ D460：这颗「刷新」是**唯一**的重取入口（切页签不取；daemon 侧一个进程
            只取一次，除非刷新）。取失败时它照样在，所以它同时是"重试"的入口。
            ⚠️ D461（使用者："去掉『清单来自仓库的 data/catalog/skills.json』……
            这些说明文字"）：那一句**删掉了**——清单从哪来不是使用者要读的信息。
          -->
          <div class="field-row list-toolbar">
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={skillListLoading}
              data-refresh-list
              onclick={() => void loadSkillListOnce({ refresh: true })}
            >
              {skillListLoading ? $t('skills.listRefreshing') : $t('skills.listRefresh')}
            </button>
          </div>
          {#if skillListError}
            <!-- ★ 清单**本身**坏掉（读不了 / 不是 JSON / 顶层格式不对）时 daemon 返回
                 非 2xx。那是一处配置错误，必须把原文显示出来，而不是给一张空表——
                 空表会让使用者以为"清单里就是没有东西"。 -->
            <div class="notice bad empty-recovery">
              <span>{$t('skills.listLoadFailed', { error: skillListError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                disabled={skillListLoading}
                onclick={() => void loadSkillListOnce({ refresh: true })}
              >{$t('common.retry')}</button>
            </div>
          {:else if skillListLoading && skillList === null}
            <div class="skeleton"></div>
          {:else if skillList}
            {#if skillGroups.length > 0}
              <Table
                tableClass="table--tight"
                columns={[
                  { label: $t('skills.colName') },
                  { label: $t('skills.colSource') },
                  { label: $t('skills.colSummary') },
                  { label: '', ariaLabel: $t('skills.colActions') },
                ]}
              >
                {#snippet rows()}
                  <!-- 按类别分组、每组一个可折叠的标题行（默认折叠）。`skillGroups`
                       是 `$:` 响应式的，`null` 不收窄也没关系（它不是 null）。 -->
                  {#each skillGroups as group (group.id)}
                    <tr class="cat-row">
                      <td colspan="4">
                        <!-- 整行一个**真按钮**：tab 能到、读屏器能读、`aria-expanded`
                             报折叠状态——与表格的 `ExpandToggle`、`FoldSection` 同一纪律。 -->
                        <button
                          type="button"
                          class="cat-toggle"
                          aria-expanded={openCats[group.id] ?? false}
                          onclick={() => toggleCat(group.id)}
                        >
                          <span class="chevron" aria-hidden="true">{openCats[group.id] ? '▾' : '▸'}</span>
                          <span class="cat-label">{catLabel(group.id)}</span>
                          <span class="faint fs-xs cat-count">{group.entries.length}</span>
                        </button>
                      </td>
                    </tr>
                    {#if openCats[group.id]}
                      {#each group.entries as e (e.name)}
                        {@const local = $skills.find((x) => x.name === e.name)}
                        {@const state = catalogEntryState(local, { name: e.name, version: null })}
                        <tr>
                          <td>
                            <!--
                              ★★ D452（使用者："名字重复，比如 frontend-design 下面还有一个
                                 frontend-design"）：这里原来有两行——`<code>{e.name}</code>`
                                 加一行 `<div>{e.name}</div>`。它是 D236 那次改名的**残留**。
                                 删掉第二行，不拿别的字段顶上：清单里那条中文标题**根本到不了
                                 界面**（`skill-list.ts` 的 `toEntry` 只把 URL/path 推出来的
                                 机器名交给前端），所以这里没有"本该显示什么"可补。
                            -->
                            <code>{e.name}</code>
                          </td>
                          <td>
                            <!-- ★ 来源是**安装方法**本身（GitHub 链接或本地路径），原样显示：
                                 使用者要能核对"我点的这条到底从哪儿装"。长链接单行省略，
                                 全文在 title 里。 -->
                            <span class="faint fs-xs list-source ellipsis" title={e.source.value}>{e.source.value}</span>
                          </td>
                          <td class="faint fs-xs">
                            {e.summary}
                            <!-- ⚠️ 装完还得自己配的东西必须**在装之前**说（如某个 API key）。 -->
                            {#if e.needs}
                              <div class="warn fs-xs">{e.needs}</div>
                            {/if}
                          </td>
                          <td>
                            <!-- 按钮上的字与那句说明都由 `catalogEntryState` 给**键**，
                                 所以这里必须用 `$t` 渲染：切语言时这一列要跟着变。
                                 ★★ D452：这一列的「本地」版本列删了（使用者："去掉「本地」列"）。 -->
                            <button
                              type="button"
                              class={state.action === 'install' ? 'btn btn--secondary btn--sm' : 'btn btn--sm'}
                              disabled={busy || state.disabled}
                              title={$t(state.hintId, state.hintParams)}
                              onclick={() => installFromList(e)}
                            >
                              {$t(state.labelId, state.labelParams)}
                            </button>
                          </td>
                        </tr>
                      {/each}
                    {/if}
                  {/each}
                {/snippet}
              </Table>
            {:else}
              <!-- 空态：问到了，清单里现在就是没有条目（与"没取到"是两回事）。 -->
              <div class="empty">
                <strong>{$t('skills.listEmpty')}</strong>
                <p class="faint fs-xs">{$t('skills.listEmptyHint')}</p>
                <button type="button" class="btn btn--secondary btn--sm" onclick={goSkillPathTab}>
                  {$t('install.goLinkAction')}
                </button>
              </div>
            {/if}

            {#if skillList.skipped.length > 0}
              <!-- ★ 明确**没**列出来的条目及原因：静默跳过是这类功能最容易让人困惑的
                   地方（"我清单里写了 12 条，怎么只有 11 条"）。 -->
              <p class="warn fs-xs" style="margin-top:var(--sp-2)">
                {$t('skills.listSkipped', {
                  list: skillList.skipped.map((s) => `${s.path}（${s.reason}）`).join('、'),
                })}
              </p>
            {/if}
          {/if}
        </div>
      {/if}

      <div class="field">
        <label class="action-chip">
          <input type="checkbox" bind:checked={overwrite} />
          {$t('skills.overwriteLabel')}
        </label>
        <!-- ⚠️ D461：这里原来有一段 `skills.overwriteHint`（"默认不勾：同名一律拒绝写入……
             确实要用新版本顶掉旧的才勾上"），按使用者要求删——勾选项自己的名字
             （「允许替换同名的技能（会覆盖已有那个的内容）」）已经把后果说完了。 -->
      </div>

      {#if tab === 'path'}
        <p class="faint fs-xs" style="margin:0">{$t('skills.pathFootHint')}</p>
      {:else if tab === 'remote'}
        <p class="faint fs-xs" style="margin:0">{$t('skills.remoteFootHint')}</p>
      {:else}
        <!-- ⚠️ D428：这一页签原来还有一行 `skills.listFootHint`（怎么展开分组、按钮在哪、
             装的时候现去 GitHub 取），删。 -->
      {/if}

      {#if errorMessage}
        <div class="notice bad" style="margin-top:var(--sp-3)">
          <strong>{$t('skills.failedTitle')}</strong>
          <p style="margin:var(--sp-2) 0 0">{errorMessage}</p>
          <!-- 错误码认不出来时 `installErrorHintMessage()` 给的是 `null`（= 没有建议
               可说，词表里也没有一条空词条），所以这里什么都不显示，而不是显示半句。 -->
          {#if errorHint}<p class="faint fs-xs" style="margin:var(--sp-2) 0 0">{renderInstallMessage(errorHint, (id, params) => $t(id, params))}</p>{/if}
        </div>
      {/if}

      {#if result}
        <div class="notice {result.installed.length > 0 ? 'good' : 'warn'}" style="margin-top:var(--sp-3)">
          <strong>{result.installed.length > 0 ? $t('skills.installedTitle') : $t('skills.noChangesTitle')}</strong>
          <!-- 几段话按原顺序拼起来即可（`；` 这些标点已经在各条词条里）。插值里有
               **列表**（已装的 name、被忽略的文件），由 `renderInstallMessage()`
               按渲染方语言取 `install.listSeparator` 连接——所以传进去的是 `$t`：
               分隔符跟着语言走，这几行也才会跟着语言重渲染。 -->
          <p style="margin:var(--sp-2) 0 0">{#each note as message (message)}{renderInstallMessage(message, (id, params) => $t(id, params))}{/each}</p>

          <!-- ★ 装了什么、什么没装，都要列出来。只说"安装完成"会让使用者以为
               拿到了完整的技能，而实际可能只装了 SKILL.md。 -->
          {#if result.included.length > 0}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">
              {$t('skills.includedCount', { count: result.included.length })}
              {#each result.included as f (f.path)}<code>{f.path}</code>{/each}
            </p>
          {/if}
          {#if result.ignored.length > 0}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">
              {$t('skills.ignoredHeading')}
              {#each result.ignored as i (i.path)}<code>{i.path}</code>{$t('install.ignoredReason', { reason: i.reason })}{/each}
            </p>
          {/if}
          {#if result.sourceRef}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">{$t('skills.source', { ref: result.sourceRef })}</p>
          {/if}
        </div>
      {/if}

      <!-- ★ 这一档怎么做的一句说明（非手输档才有；与反馈挨着，见 D244）。 -->
      {#if tab !== 'path'}
        <p class="faint fs-xs" style="margin-top:var(--sp-3)">
          {#if tab === 'remote'}
            {$t('skills.remoteFootNote')}
          {:else}
            {$t('skills.listFootNote')}
          {/if}
        </p>
      {/if}
    {:else}
      <!-- ══════════ 智能体：来源卡片（清单 / 路径·GitHub）══════════
           ★ 2026-12 使用者拍板「可统一的都统一」：补上手输来源（推翻此前
           "智能体先不做手输来源"的暂缓）。清单排第一、默认——与技能页签
           同一拍板（"从清单安装"是最常用的一条路，进页就该直接看见它）。 -->
      <p class="hint fs-sm install-source-lead">{$t('install.chooseSource')}</p>
      <div class="install-source-grid install-source-grid--agents" role="group" aria-label={$t('install.chooseSource')}>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={agentTab === 'list'}
          onclick={() => {
            agentTab = 'list'
            resetFeedback()
          }}
        >
          <strong>{$t('skills.tabList')}</strong>
          <span class="faint fs-xs">{$t('install.sourceListHint')}</span>
        </button>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={agentTab === 'path'}
          onclick={() => {
            agentTab = 'path'
            resetFeedback()
          }}
        >
          <strong>{$t('install.tabLink')}</strong>
          <span class="faint fs-xs">{$t('install.sourceLinkHint')}</span>
        </button>
        <button
          type="button"
          class="btn btn--ghost install-source-card"
          class:active={agentTab === 'remote'}
          onclick={() => {
            agentTab = 'remote'
            resetFeedback()
            void refreshRemote()
          }}
        >
          <strong>{$t('skills.tabRemote')}</strong>
          <span class="faint fs-xs">{$t('install.sourceRemoteHint')}</span>
        </button>
      </div>

      {#if agentTab === 'path'}
        <div class="field">
          <label for="agent-source">{$t('skills.pathLabel')}</label>
          <input
            id="agent-source"
            bind:value={agentSourceInput}
            placeholder={$t('skills.sourcePlaceholder')}
            onkeydown={(e) => e.key === 'Enter' && submitAgentPath()}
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

        <!-- ★ 主操作在表单末尾（与技能页签同一位置同一形状）。名字可留空：
             留空 = 按包内 agent.json 的名字（手输来源没有清单声明名可以对账）。 -->
        <button
          type="button"
          class="btn btn--primary"
          data-agent-install-submit
          disabled={busy}
          onclick={submitAgentPath}
        >{busy ? $t('skills.installing') : $t('skills.installCheck')}</button>
      {:else if agentTab === 'list'}
        <div class="field">
          <div class="field-row list-toolbar">
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={skillListLoading}
              data-refresh-list
              onclick={() => void loadSkillListOnce({ refresh: true })}
            >
              {skillListLoading ? $t('skills.listRefreshing') : $t('skills.listRefresh')}
            </button>
          </div>
          {#if skillListError}
            <div class="notice bad empty-recovery">
              <span>{$t('skills.listLoadFailed', { error: skillListError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                disabled={skillListLoading}
                onclick={() => void loadSkillListOnce({ refresh: true })}
              >{$t('common.retry')}</button>
            </div>
          {:else if skillListLoading && skillList === null}
            <div class="skeleton"></div>
          {:else if skillList}
            {#if agentList.length > 0}
              <Table
                tableClass="table--tight"
                columns={[
                  { label: $t('skills.colName') },
                  { label: $t('skills.colSource') },
                  { label: $t('skills.colSummary') },
                  { label: '', ariaLabel: $t('skills.colActions') },
                ]}
              >
                {#snippet rows()}
                  {#each agentList as e (e.name)}
                    {@const local = $agents.find((a) => a.name === e.name)}
                    {@const state = agentCatalogEntryState(local, { name: e.name })}
                    <tr>
                      <td><code>{e.name}</code></td>
                      <td>
                        <!-- ★ entity 条目显示清单里的写法（`agents/写作员`），
                             url/path 条目显示安装方法本身——两种都让人核对"从哪装"。 -->
                        <span
                          class="faint fs-xs list-source ellipsis"
                          title={e.entityPath ?? e.source.value}
                        >
                          {e.entityPath ?? e.source.value}
                        </span>
                      </td>
                      <td class="faint fs-xs">
                        {e.summary}
                        {#if e.needs}
                          <div class="warn fs-xs">{e.needs}</div>
                        {/if}
                      </td>
                      <td>
                        <!-- ★ 2026-12：实体包装过的条目（`packageRef` 有）多一颗
                             「检查更新」——照来源再取一次、逐文件比包内容，只比不写；
                             有变化弹确认 → 覆盖重装（保留记忆）。手建智能体没有
                             packageRef，不出现（与技能页"不是来源装的就没有更新"同规矩）。 -->
                        <div class="action-cell">
                          <button
                            type="button"
                            class={state.action === 'install' ? 'btn btn--secondary btn--sm' : 'btn btn--sm'}
                            disabled={busy || state.disabled}
                            title={$t(state.hintId, state.hintParams)}
                            onclick={() => void installAgentFromList(e)}
                          >
                            {$t(state.labelId, state.labelParams)}
                          </button>
                          {#if local?.packageRef}
                            <button
                              type="button"
                              class="btn btn--ghost btn--sm"
                              disabled={busy}
                              title={$t('install.agentCheckUpdateHint')}
                              onclick={() => void checkAgentPackageUpdateRow(e, local)}
                            >
                              {$t('install.agentCheckUpdate')}
                            </button>
                          {/if}
                        </div>
                      </td>
                    </tr>
                  {/each}
                {/snippet}
              </Table>
            {:else}
              <!-- 空态：清单里没有智能体条目（"没取到"由上面的红字负责）。 -->
              <div class="empty">
                <strong>{$t('install.agentsEmpty')}</strong>
                <p class="faint fs-xs">{$t('install.agentsEmptyHint')}</p>
                <button type="button" class="btn btn--secondary btn--sm" onclick={goAgentPathTab}>
                  {$t('install.goLinkAction')}
                </button>
              </div>
            {/if}

            {#if skillList.skipped.length > 0}
              <p class="warn fs-xs" style="margin-top:var(--sp-2)">
                {$t('skills.listSkipped', {
                  list: skillList.skipped.map((s) => `${s.path}（${s.reason}）`).join('、'),
                })}
              </p>
            {/if}
          {/if}
        </div>
      {:else}
        <div class="field">
          <div class="field-row list-toolbar">
            <span class="hint fs-xs" title={$remoteUrlValue}>{$remoteUrlValue}</span>
            <span></span>
            <button type="button" class="btn btn--ghost btn--sm" onclick={() => go('settings')}>
              {$t('install.remoteSettings')}
            </button>
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={$remoteLoading}
              onclick={() => void refreshRemote()}
            >{$remoteLoading ? $t('install.remoteLoading') : $t('install.remoteRefresh')}</button>
          </div>
          {#if $remoteError}
            <div class="notice bad empty-recovery">
              <span>{$t('skills.remoteUnavailable', { error: $remoteError })}</span>
              <button
                type="button"
                class="btn btn--secondary btn--sm"
                onclick={() => void refreshRemote()}
              >{$t('common.retry')}</button>
            </div>
          {:else if $remoteLoading && $remoteCatalog === null}
            <div class="skeleton"></div>
          {:else if $remoteCatalog && $remoteCatalog.agents.length > 0}
            <Table
              tableClass="table--tight"
              columns={[
                { label: $t('skills.colName') },
                { label: $t('skills.colSummary') },
                { label: '', ariaLabel: $t('skills.colActions') },
              ]}
            >
              {#snippet rows()}
                {#each $remoteCatalog.agents as a (a.name)}
                  {@const state = agentCatalogEntryState($agents.find((x) => x.name === a.name), { name: a.name })}
                  <tr>
                    <td>
                      <code>{a.name}</code>
                      <div class="faint fs-xs">
                        {$t('install.remoteAgentContents', {
                          skills: a.skillCount,
                          subagents: a.subagentCount,
                        })}
                      </div>
                    </td>
                    <td class="faint fs-xs">{a.description || '—'}</td>
                    <td>
                      <button
                        type="button"
                        class={state.action === 'install' ? 'btn btn--secondary btn--sm' : 'btn btn--sm'}
                        disabled={busy || state.disabled}
                        title={$t(state.hintId, state.hintParams)}
                        onclick={() => void installAgentFromRemote(a.name)}
                      >{$t(state.labelId, state.labelParams)}</button>
                    </td>
                  </tr>
                {/each}
              {/snippet}
            </Table>
          {:else if !$remoteError}
            <div class="empty">
              <strong>{$t('install.remoteEmptyAgents')}</strong>
              <button type="button" class="btn btn--primary btn--sm" onclick={() => go('settings')}>
                {$t('install.remoteSettings')}
              </button>
            </div>
          {/if}
        </div>
        <p class="faint fs-xs" style="margin-top:var(--sp-3)">
          {$t('skills.remoteFootNote')}
        </p>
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
  .install-source-grid--agents {
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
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

  /* 本地清单的「来源」列：一条 GitHub 链接或本地路径可能很长。单行省略、全文在
     title 里——列表是用来扫的，一行被撑成十行就扫不动了。 */
  .list-source {
    /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    display: inline-block;
    max-width: 20rem;
    vertical-align: bottom;
  }

  /* 本地清单：类别标题行（可折叠）。整行一个按钮，撑满宽度——点哪儿都行，
     不用瞄准那个小箭头。 */
  .cat-toggle {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    background: none;
    border: none;
    border-radius: var(--radius-none);
    padding: var(--sp-2) 0;
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .cat-toggle:hover { color: var(--accent); }
  .cat-label { flex: 1; }
  /* 类别标题行与上面的组、与下面展开出来的行都要分得开：上边框 + 一层底色。
     底色用 `color-mix` 随主题自适应（与全站的扁平化描边同一套做法）。 */
  .cat-row td {
    background: color-mix(in srgb, var(--text) 4%, transparent);
    border-top: 1px solid var(--line);
  }
</style>
