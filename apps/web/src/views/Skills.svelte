<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { get } from 'svelte/store'
  import {
    loadLocalSkillScan,
    loadSkills,
    loadError,
    loading,
    localSkillScan,
    skills,
    uninstallSkill,
    updateSkill,
  } from '../lib/stores.ts'
  import { clearPageActions, setPageActions } from '../lib/page-actions.ts'
  import { pickChatAgentIntent, showToast } from '../lib/view.ts'
  import { takeFocusIntent } from '../lib/focus-intent.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { absoluteTime, relativeTime } from '../lib/time.ts'
  import { remoteCatalog, remoteError, refreshRemote } from '../lib/remote-store.ts'
  import { isLoggedIn } from '../lib/remote.ts'
  import { catalogEntryState } from '../lib/skill-catalog.ts'
  import { fetchSkillList, type SkillListEntry, type SkillListResult } from '../lib/skill-list.ts'
  import { t, tx } from '../lib/i18n.ts'
  import { Table, SourceRef, ExpandToggle } from '@agentdeck/ui/components'
  import WorkDirTree from '../components/WorkDirTree.svelte'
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
  import { api } from '../lib/api.ts'
  import type { LocalSkillCandidate, Skill } from '../lib/api.ts'

  /**
   * Skills。
   *
   * ★ 这一页只管**资料包**：装什么、装成什么、从哪儿装的。它**不配任何权限**——
   *   D40 收口之前"判完允许动什么"一度长在安装表单里，那时"装一份参考资料"与
   *   "授权改状态"是同一件事，而它们本来不该在一起。
   *   ⚠️ 2026-11（D123）：动作能力退场之后**界面里已经没有"判完能做什么"可配**了
   *   （组配置页的 ③ 行动也删了）；这条说法只剩历史意义。
   */
  let expanded: string | null = null
  // ── D80：列表分组（我提炼的 / 安装的）+ 遮蔽标注 ──
  /**
   * 双根之后列表要分组（设计 §1.1）：mine（我提炼的）在前、安装的在后，各自按
   * updatedAt 倒序。遮蔽标注：安装的 name 若已有提炼版（注入时提炼版优先，
   * 见 daemon `loadAgentSkills`），在行尾点破"被你的版本遮蔽"。
   */
  /**
   * 表里的两组：我提炼的 / 安装的。
   *
   * ★ D265：原来每条还带一个 `shadowed`（装的那条被我的同名版本遮蔽 ⇒ 注入不生效），
   *   用来画一枚「被你的版本遮蔽」徽标——「来源」那一列删掉之后它没有地方显示了。
   *   这是**真的丢了信息**（行为没变，界面上看不出来了），已在 D265 里记为待定：
   *   要它回来就放到别处（例如名字旁边一行小字），不要再长回一列徽标。
   */
  $: groupedSkills = [
    ...$skills
      .filter((s) => s.source === 'mine')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({ skill: s, group: 'mine' as const })),
    ...$skills
      .filter((s) => s.source !== 'mine')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({ skill: s, group: 'installed' as const })),
  ]
  /**
   * ★★ D433：本机目录那段「跳过」那一行里**要说**的条目。
   *
   * 符号链接那一种滤掉（使用者：「如下这样的错误不需要显示」——"我不跟链接"是我们的规矩，
   * 不是使用者的目录坏了）。其余三种照旧说：没有 SKILL.md / `.git`、`node_modules` /
   * 目录读不了——那才是"我这儿明明有，怎么少了一个"的真原因。
   *
   * ⚠️ 筛 `kind`，不筛 `reason` 的中文：文案一改，按字符串匹的逻辑就静默失效。
   * ⚠️ 数据照旧在（接口 `skipped` 里带着），滤的只是**这一处显示**。
   */
  $: visibleSkipped = $localSkillScan.skipped.filter((k) => k.kind !== 'symlink')
  /**
   * 一条技能的「来源」那一行（D266）：名字下面那行淡色小字。
   *
   * 有 `localDir`（从本地技能目录装进来的）就写**那个目录**——能追回自己点的那个目录；
   * 提炼的写「我提炼的」；其余按 `source` 写本机/远端，有 `sourceRef` 再接一串（`github:…`）。
   * 本地目录那条的 `sourceRef` 就是 `localdir:<同一个目录>`，**不重复显示**。
   *
   * ⚠️ 老记录（D266 之前装的）存的是**扫描的根目录**（`localdir:~/.claude/skills`）——
   *   只写根目录等于"哪儿都指不到"。所以这里兜一下：**存的那条路径不以技能名结尾**
   *   就补 `/<名字>`（扁平布局下这就是准确路径；`~/.codex/skills/.system/<名字>` 那种
   *   老记录补不出分组目录，只能到这个精度——装的时候没把 `rel` 记下来，事后无法还原）。
   *   新装的记录存的就是技能自己的目录，走"原样显示"那一支。
   */
  function sourceLineOf(skill: Skill): { text: string; title: string } {
    const ref = (skill.sourceRef ?? '').trim()
    /*
     * ★ 值优先给**来源标识**（`mine:<名字>`、`github:owner/repo`、本地目录路径）——
     *   那才是能对上的信息；没有标识时才退回「本机 / 远端 / 我提炼的」。
     *
     * ⚠️ D430：值里**不再拼「来源: 」前缀**——它现在是表格的一列，表头写着「来源」。
     *   （D266 时期它是名字下面一行小字，那时前缀是必要的：一行字不说明它是什么，
     *     读的人不知道 `mine:x` 是什么意思。）
     */
    const localDir = (skill.localDir ?? '').trim()
    const localPath =
      localDir === ''
        ? ''
        : localDir.endsWith(`/${skill.name}`)
          ? localDir
          : `${localDir.replace(/\/+$/, '')}/${skill.name}`
    const value = localPath !== ''
      ? localPath
      : ref !== ''
        ? ref
        : skill.source === 'mine'
          ? $t('skills.mineBadge')
          : skill.source === 'local'
            ? $t('skills.sourceLocal')
            : $t('skills.sourceRemote')
    return { text: value, title: value }
  }

  // ── 安装面板 ──
  /**
   * ══════════════════════════════════════════════════════════════════
   * 三个来源放在同一个面板里，而不是各做一个入口
   * ══════════════════════════════════════════════════════════════════
   *
   * "我要装一个 skill"是一个念头，不该先让使用者去判断"我这算远端还是本地"。
   * 所以一个按钮打开一个面板，里面三个页签：**路径 / GitHub**、**远端目录**、
   * 以及**本地清单**（一份仓库自带的 JSON，列出可点的安装方法）。
   *
   * ★ 第三个页签**不需要**远端服务、同步工具或登录：它读的是 daemon 自带的一份
   *   安装方法清单（**数据**：仓库根 `data/catalog/skills.json`，D460 起与主程序分离，
   *   daemon 运行时从 GitHub 取），点一下由 daemon 现去取。
   *
   * ══════════════════════════════════════════════════════════════════
   * ⚠️ 2026-10：它**不再是右侧抽屉**，而是主区里的就地面板
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者的原话：「技能和工具的安装都是右侧弹框，需要改成类似新建智能体那样，在主区
   * 显示，而不是弹框」。所以打开安装 = **主区换成安装面板**（与智能体页「新建」同一个
   * 行为），头部给一个「← 返回技能列表」。
   *
   * 当初做成抽屉的理由是"表单插在页头和列表之间会把列表推到看不见的地方"——那个
   * 顾虑现在换一种方式解决：面板**取代**列表（不是把它推下去），所以列表一行都不会
   * 被挤到视口外；而"装完看不见列表"这件事由**结果块**兜住（装了哪些文件、哪个 name、
   * 来源逐条列出来），返回列表时它已经刷新过。
   */
  let panelOpen = false
  /**
   * ⚠️ D426：类型里原来还有 `'dirs'`（「从本地安装」页签）。那个页签整条删掉了——
   *   那一段现在在**主列表下方**（同一屏，见下面 `<section class="local-section">`）。
   */
  let tab: 'path' | 'remote' | 'list' = 'path'
  let sourceInput = ''
  let nameInput = ''
  /**
   * 「本地清单」页签的内容。
   *
   * ★ 与远端目录（`remote-store.ts` 那个 store）不同，这里用**组件本地状态**：
   *   清单只有这一个组件读、只有这一个页签显示，没有跨视图共享的需要。
   *   `null` = 还没取过（首次切到这个页签才去取）。
   */
  let skillList: SkillListResult | null = null
  let skillListLoading = false
  /** 清单**本身**取不到（daemon 起不来 / 文件坏了）——渲染成一整块红字。 */
  let skillListError = ''
  /** 正在卸载哪一条（按钮转圈用）；null = 没有在卸。 */
  let removing: string | null = null
  /** 正在「更新」的那一条（D429）。与 `removing` 分开：两个动作各自有自己的回执。 */
  let updating: string | null = null
  /**
   * 允许替换同名 skill。
   *
   * ★ 这个勾选框不是可选项，是**必要的逃生口**：daemon 对同名一律拒绝写入
   *   （避免"下载顺手覆盖了你自己的东西"），而它要求"确实要替换请显式传
   *   overwrite: true"。界面若不提供这个开关，同名冲突在浏览器里就是一条**死路**——
   *   使用者看到的是一句"请显式传 overwrite: true"，而他根本没有地方传。
   */
  let overwrite = false
  let busy = false
  let errorMessage = ''
  /**
   * ★ 页面级错误（**卸载失败**）。
   *
   * ⚠️ 原来卸载失败也写进 `errorMessage`，而它**只有一个渲染点**——在「安装」
   *    抽屉里面。于是卸载失败时（抽屉通常是关着的）错误被彻底吞掉：使用者
   *    以为卸载成功了，而技能还在。工具页的同场景早就在页顶渲染（`Tools.svelte`
   *    的 `uninstallError`），这里是漏了第二个渲染点。
   *
   * 原则：**错误显示在触发它的地方**——卸载在列表行上触发 ⇒ 显示在列表上方；
   *      安装 / 扫描在面板里触发 ⇒ 显示在面板里（`errorMessage` / `skillListError`）。
   */
  let pageError = ''
  /**
   * 失败时"那我该怎么做"的**键 + 插值**（认不出的错误码是 `null`）。
   *
   * ★ 存键、不存渲染好的句子：这条提示是界面的一部分，切语言时要跟着变，所以渲染
   *   交给标记里的 `$t`。库层那种"取词那一刻就定下来"的快照是给错误**记录**用的
   *   （见 `errors.ts` 顶部），这里不适用。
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
      // 装完立刻刷新列表：不然使用者看着"已安装"却看不到它出现在下面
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
    void runInstall(() =>
      installRemoteEntry({
        name: entry.name,
        // 远端目录给的是 SKILL.md 的正文；空的话服务端会拒绝并说清楚
        body: entry.content ?? '',
        // ★ 支持文件要一起交下去（少了它技能是坏的，而且坏得很安静）
        ...(entry.files ? { files: entry.files } : {}),
        version: entry.version,
        // ★ 溯源：用目录给的**原始来源**（`github:owner/repo@ref:dir`），
        //   而不是 `remote:…`。远端是中转，不是出处——落库记录要指回上游。
        sourceRef: entry.sourceRef ?? `remote:${entry.name}@${entry.version ?? 'unknown'}`,
        ...(state.needsOverwrite || overwrite ? { overwrite: true } : {}),
      }),
    )
  }

  /**
   * 从「本地清单」装一条。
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
   * 取安装清单。
   *
   * ★★ D460（使用者定调）：「切换到页面只去远端拿一次……多一个刷新按钮，用户点了才刷新」。
   *   · 进技能页时取**一次**（`onMount`），页签之间来回切**不再取**；
   *   · 表头那颗「刷新」是唯一的重取入口（`refresh: true` ⇒ daemon 绕过缓存再取一次）。
   * 为什么不能"每次切页签都取"：清单现在来自 GitHub，一次请求就是一次网络往返——
   * 页签是“看”的动作，不该顺带发请求。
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
  // ⚠️ 写成 `as const`（与上面 `DIR_TOOL_KEYS` 同一做法）：`tx` 只接受词表里**真的有**
  //    的键（字面量联合），`Record<string, string>` 会退化成 `string` 而被它拒。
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
   *   别的组名。两处同样是同一份 `$skills` 算出来的状态，按钮也一样；多一行小字
   *   只是把"它属于几个组"这件事又说一遍，而分组标题已经说清了。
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
  $: skillGroups = groupSkillList(skillList?.entries ?? [])

  /**
   * 卸载一条 skill（D38）。
   *
   * 服务端会拒掉"还有 agent 挂着它"，并把它们列出来——那条错误原文要**带回来**
   * 显示，不在前端改写。
   */
  async function uninstall(id: string, name: string): Promise<void> {
    // ★ 平台自己的确认框（居中），不是 `window.confirm`——理由见 `lib/confirm.ts`
    if (
      !(await askConfirm({
        title: tx('skills.confirmUninstallTitle', { name }),
        message: tx('skills.confirmUninstallBody'),
        confirmLabel: tx('common.uninstall'),
        danger: true,
      }))
    )
      return
    removing = id
    pageError = ''
    try {
      await uninstallSkill(id)
      showToast(tx('skills.uninstalled', { name }))
    } catch (err) {
      // ★ 写在**页面级**（列表上方会渲染）：卸载是从列表行触发的，错误就该在那儿
      pageError = err instanceof Error ? err.message : String(err)
    } finally {
      removing = null
    }
  }

  /**
   * 更新一条安装来的技能（D429）。
   *
   * 服务端取回来逐文件比：一样就 `changed: false` ⇒ 说"已是最新"、不写盘；
   * 不一样就直接覆盖（**不弹确认**——使用者定："直接覆盖，用 toast 说一句"），
   * 并把"动了几个文件"写进回执。
   *
   * ⚠️ 没有可更新来源的那些（`mine:` 自己提炼的）**不画这颗按钮**（`updatable === false`，
   *    服务端算的）——所以这里不需要再判一次，也不会有"点了才知道不能更新"。
   */
  async function updateOne(id: string, name: string): Promise<void> {
    updating = id
    pageError = ''
    try {
      const result = await updateSkill(id)
      const n = result.added.length + result.modified.length + result.removed.length
      showToast(
        result.changed
          ? tx('skills.updated', { slug: name, n })
          : tx('skills.updateUpToDate', { slug: name }),
      )
    } catch (err) {
      // 与卸载同一口径：从行上触发的动作，错误写在列表上方（页面级）
      pageError = err instanceof Error ? err.message : String(err)
    } finally {
      updating = null
    }
  }

  function openPanel(): void {
    panelOpen = true
    resetFeedback()
    // 打开时顺手拉一次目录：远端可能没起、或者刚登录，看到的应当是当下的状态
    if (!isLoggedIn() || $remoteCatalog === null) void refreshRemote()
  }

  function closePanel(): void {
    panelOpen = false
  }

  /**
   * 顶栏那一排动作（机制见 `lib/page-actions.ts`）。
   *
   * ⚠️ 写在 `$:` 里并读 `$t(...)`：语言一变就重新登记一遍（整体覆盖，不是追加）。
   * ⚠️ 卸载时收回来（登记里存的是抓着这一页状态的闭包）。顶栏读的时候本来就按
   *    视图名过滤，所以这不是"防残留"，是"不留着不用"。
   *
   * ★ 两个按钮的权重是有讲究的：**安装是这一页的主线**（`primary`），刷新是配套动作
   *   （`secondary`）——原来它们挤在 `view-head` 里全是一个样子。
   *
   * ⚠️ 2026-10：原来还有一个「设置」按钮（打开"本地技能目录"抽屉）。那个抽屉已随
   *    "本地技能目录改成显式安装"撤掉——它的功能现在是安装面板里的一个页签
   *    （「从本地安装」），入口就是本来的「安装」按钮，所以这里不再有第二个按钮。
   */
  /** 相对时间的「现在」——每次响应式更新重算一遍。 */
  $: now = Date.now()
  // ★ 顺序：**主线动作（primary）排最前**，配套动作（secondary）跟后面——
  //   与智能体页一致。原来这里 primary 排在最后，于是"装一个技能"在顶栏里
  //   是最右边那个，而"智能体"那页最主要那个在最左边：同一排按钮，两页两种读法。
  $: setPageActions('skills', [
    {
      id: 'install',
      label: $t('skills.install'),
      kind: 'primary',
      icon: 'plus',
      /**
       * ⚠️ 面板开着时这个按钮置灰：与智能体页「新建智能体」同一个做法（那边也是
       *    `disabled: creating`）。它已经开着，再点一次没有意义，而"能点但什么都不
       *    发生"是最容易让人以为卡片坏了的一种状态。
       */
      disabled: panelOpen,
      onActivate: openPanel,
    },
    /**
     * ★★ D324：与编排页那颗「AI 生成…」同一个规格（使用者："仿照编排生成者在聊天界面
     *   生成编排的过程"）：生成是**聊出来的**（要来回问几次），所以入口把你送到聊天页，
     *   执行者预选成**技能生成者**，由它按自己的套路问。
     *
     * ⚠️ 顺序要紧：**先**置意图、**再**改 hash（反过来靠的是 hashchange 异步派发这个
     *   平台细节；真被同步派发时聊天页读到空意图，表现是"点了没反应"）。
     */
    {
      id: 'ai',
      label: $t('skills.aiDraftAction'),
      kind: 'ghost',
      onActivate: () => {
        pickChatAgentIntent.set('drafter')
        location.hash = '#/chat'
      },
    },
    {
      id: 'refresh',
      label: $t('common.refresh'),
      kind: 'secondary',
      icon: 'refresh',
      onActivate: () => void loadSkills(),
    },
  ])
  /**
   * ★ 分批第 237 批（使用者："我新入库的 SKILL，必须要重新刷新才可以看到，不合理"）：
   *   **进这一页就重读一次**。
   *
   *   这张表是启动时载入的共享 store，而它背后是磁盘上的技能目录——沉淀入库、CLI 装的、
   *   别的工具写进去的，都不会通知这个页面。服务端**每次读都对账磁盘**，所以"进页面读
   *   一次"就等于"看到现在的真实样子"，不必让人先去点「刷新」。
   *   （这条与入库那一路的刷新是**两件事**：那条让别的页面立刻跟着变，这条保证任何来源的
   *   改动都能被看见。）
   */
  onMount(() => {
    void loadSkills()
    // ★ D460：安装清单进页取一次（daemon 侧有进程内缓存；切页签不再取）
    void loadSkillListOnce()
    // ★ D426：「本机目录里的技能」那一段现在就在同一屏（列表下方），所以跟着一起拉
    void loadLocalSkillScan()
    /*
     * ★ D324：聊天里「收进技能库」之后跳到这里，并把这个一次性意图清掉——
     *   **展开那一行**（与智能体页选中那一条同一条规格（D330 收成 `focusIntent`）：
     *   新入库的那条在列表里，不展开就"看不出刚才那一下干了什么"）。
     */
    const want = takeFocusIntent('skills')
    if (want !== null) expanded = want
  })

  onDestroy(() => clearPageActions('skills'))

  // ── 「本机目录里的技能」（列表下方那一段，D426）──
  /**
   * ══════════════════════════════════════════════════════════════════
   * 这一段解决的是"我别的工具里已经有一堆 skill 了"
   * ══════════════════════════════════════════════════════════════════
   *
   * Claude Code、Codex、AGENTS 各自把 skill 放在自己的目录里。daemon 现扫那几个目录，
   * 把里面**库里还没有的**列出来，逐条「装进来」才进库。
   *
   * ★ 2026-10 之前它是"勾上目录 ⇒ 一直跟着磁盘读进来"（自动对账）。那套撤掉了：
   *   装进来之后就是一条**普通技能**（正文落在 `~/.agentdeck/skills/<name>/`），
   *   与其它来源完全一致。
   *
   * ★★ D426（使用者："技能列表可以看到 ~/.agents/skills 下的 skill，可以设定可以
   *   看到哪些目录；智能体选中之后自动复制到 .agentdeck 目录中（防止被删除）"）：
   *   · 原来是安装面板里的一个**页签**，现在挪到主列表**下方单独一段**——使用者
   *     的原话是"技能列表可以看到"，那就该在同一屏里，不该再进一层面板；
   *   · 库里已有同名的那条 daemon 就不返回了（所以这一段里不会出现"已安装/禁用"
   *     这种半状态：装完那一条直接消失）；
   *   · 同名在两个目录里各有一份时，daemon 合成一条、装**最近改过**的那一份
   *     （`alsoIn` 是其余目录，行上写"另有 N 个目录里也有"）；
   *   · 目录开关在段头（候选目录里挑），勾掉一个目录 ⇒ daemon 不扫它。
   */
  /** 正在装哪一条（按钮转圈用）；null = 没有在装。键是那个技能目录（唯一）。 */
  let installingLocal: string | null = null

  /**
   * 这个候选目录的显示名。
   *
   * ★ daemon 只给 id 与路径，**中文名在词表里**——把显示名写在 daemon 那边等于
   *   让这个功能只有一种语言。认不出的 id（daemon 比界面新，加了新候选）就直接
   *   显示 id：显示一个英文 id 好过显示一片空白。
   *
   * ⚠️ D426：候选表只剩 3 个（`.claude` / `.codex` / `.agents`，使用者定），
   *   所以这里也去掉了 `cursor` 那一档。
   */
  const DIR_TOOL_KEYS = {
    claude: 'skills.dirsToolClaude',
    codex: 'skills.dirsToolCodex',
    agents: 'skills.dirsToolAgents',
  } as const

  function dirToolLabel(id: string): string {
    const key = DIR_TOOL_KEYS[id as keyof typeof DIR_TOOL_KEYS]
    return key ? tx(key) : id
  }

  /**
   * 把这一段里的一条**装进来**（收编一份副本）。
   *
   * ★ 走的是**与手填路径同一条路**（`installFromPathOrUrl`）——`path` 指向那个技能
   *   目录，`sourceRef: localdir:<那个技能自己的目录>`（D266：只记根目录时"来源"
   *   一行只到目录、看不出是其中哪一条）。daemon 那边解析、校验、落库都是同一套，
   *   所以 name 规则只有一处。
   *
   * ★ 装完两件事都要跟着数据走（这个仓库的硬规矩）：库里多了一条 ⇒ 重拉技能列表；
   *   那一条从"可装"里消失 ⇒ 重扫这一段。
   */
  async function installLocal(entry: LocalSkillCandidate): Promise<void> {
    installingLocal = entry.dir
    try {
      await runInstall(() =>
        installFromPathOrUrl({
          kind: 'path',
          value: entry.dir,
          name: entry.name,
          sourceRef: entry.sourceRef,
          ...(overwrite ? { overwrite: true } : {}),
        }),
      )
      await loadLocalSkillScan()
    } finally {
      installingLocal = null
    }
  }

  /**
   * 勾掉/勾上**一个候选目录**：写进工作区设置，然后立刻重扫。
   *
   * ★ 写的是"藏起来"的那几个（`hidden`）——空数组 = 全看，这是老工作区的默认行为。
   *   反过来存"看哪些"时，空数组到底是"全看"还是"全不看"在数据上分不清。
   */
  async function setDirVisible(id: string, visible: boolean): Promise<void> {
    const current = $localSkillScan.dirs.filter((d) => !d.visible).map((d) => d.id)
    const hidden = visible
      ? current.filter((one) => one !== id)
      : [...current.filter((one) => one !== id), id]
    try {
      await api('/api/workspace/skill-dirs', {
        method: 'PUT',
        body: JSON.stringify({ hidden }),
      })
      await loadLocalSkillScan()
    } catch (err) {
      // 服务端的原话照给（不认识的 id 那句由它说，界面不自己编）
      errorMessage = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * Esc 关掉那个浮层。
   *
   * ★ 这里现在只剩**安装面板**：设置抽屉（本地技能目录）随"改成显式安装"撤掉了。
   *   面板本身就是"按返回就回去"的普通界面，但 Esc 照旧关掉它——这一页上 Esc
   *   一向就是"退出当前这件事"。
   */
  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return
    if (panelOpen) closePanel()
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!--
  ★★ D222（使用者要求删掉）：「技能是执行者干活时参考的资料包：正文（SKILL.md） + 支持文件。
     它不决定审核者的判断依据……也不决定『判完允许动什么』……」整段删除。

  两件事一起解决：
    · 这段是**历史残留**——它说的是「审核者 / 智能体组 / ③ 行动」，而那三样
      2026-11 已经退场（D122–D129）⇒ 文字在指不存在的东西；
    · 它也是这一页唯一的 `.view-intro`，删掉之后页面**直接从面板头开始**
      （「已安装的技能 · N 个」，D219 加的头）——那行头已经说清这块是什么。
-->
<!-- ★ 卸载失败要**在这儿**说出来（列表上方）。
     ⚠️ 原来它写进安装抽屉里的 `errorMessage`，抽屉关着时错误就彻底没了——
     使用者以为卸载成功，技能却还在。服务端"还有智能体挂着它"那条原文很长
     且带名单，正是最需要被看见的一类错误。 -->
{#if pageError}
  <div class="notice bad">{pageError}</div>
{/if}


<!--
  ══════════════════════════════════════════════════════════════════
  安装面板：主区**就地**显示（2026-10，不再是右侧抽屉）
  ══════════════════════════════════════════════════════════════════

  使用者报的是"安装是个弹框"，要的是与智能体页「新建智能体」同一种行为：**主区换
  成表单**。所以这里用 `{#if panelOpen} … {:else} …列表… {/if}`——面板取代列表，
  而不是浮在它上面。

  ⚠️ 与真正的对话框（`.drawer` / `.modal`）的差别不只是位置：
     · 没有遮罩、没有 `role="dialog"` / `aria-modal`——**底色之后的东西没有被挡住**，
       读屏器也不该被告诉"这里有个模态框"（那会让它把后面的列表当成不可达）；
     · 它随着页面滚，不贴视口（`position` 不是 fixed）——它现在就是主区的内容；
     · 唯一的"怎么回去"是头部那个**一直可见**的「← 返回技能列表」
       （`.back-to-list` 那个全局 class 只在窄屏才显示，这里不能用它）。
-->
<!--
  ★★ D244（使用者："『安装技能』也算『新建视图』"）：这一块原来是 ⑤ 设置面板
  （`.main-panel` + 底栏主操作），现在是 **④ 新建视图** 的骨架——与新建任务 /
  新建智能体 / 新建编排同款：
    `detail-head`（标题 + **栏头右侧的主操作**）＋ `pane-body`（页签与表单）。
  「← 返回技能列表」挪进标题块里（`panel-back` 那个类仍然用：它**一直可见**，
  `.back-to-list` 只在窄屏显示，这一块把列表换掉了，不能用它）。
-->
{#if panelOpen}
  <section class="pane detail-pane" aria-label={$t('skills.install')} data-skills-install>
    <header class="detail-head">
      <div class="detail-head-main">
        <!--
          ★ 2026-11（D247）：返回按钮与标题**同一行**（按钮在左、标题在右）。
          原来是"返回一行、标题一行"（返回塞进 `.detail-sub` 里、用内联 margin 撑开）——
          使用者指着编排那一页说了同一个毛病：「『返回编排』的下面是智能体名字，
          应该是在右边」。那一页的修法是 `.head-nav` + `.head-text`（在 `app.css`），
          这一页照同一份用，不再各写各的。
        -->
        <div class="head-nav">
          <button type="button" class="btn btn--ghost btn--sm panel-back" onclick={closePanel}
            >{$t('skills.backToList')}</button
          >
          <div class="head-text">
            <h2>{$t('skills.install')}</h2>
          </div>
        </div>
      </div>
      <div class="detail-actions">
        <!--
          主操作在**栏头右侧**（D244）：只有「从路径 / GitHub」那一档有那颗按钮；
          其余三档（目录 / 远端 / 清单）都是"逐条装"，主操作在每行上，栏头不放东西。
        -->
        {#if tab === 'path'}
          <button
            type="button"
            class="btn btn--primary"
            data-skills-install-submit
            disabled={busy}
            onclick={submitPath}
          >{busy ? $t('skills.installing') : $t('skills.installCheck')}</button>
        {/if}
        <button type="button" class="btn btn--ghost" onclick={closePanel}>
          {$t('common.cancel')}
        </button>
      </div>
    </header>

    <div class="pane-body detail-scroll">
    <div class="tabs">
      <button
        type="button"
        class={tab === 'path' ? 'tab active' : 'tab'}
        onclick={() => {
          tab = 'path'
          resetFeedback()
        }}
      >
        {$t('skills.tabPath')}
      </button>
      <button
        type="button"
        class={tab === 'remote' ? 'tab active' : 'tab'}
        onclick={() => {
          tab = 'remote'
          resetFeedback()
          void refreshRemote()
        }}
      >
        {$t('skills.tabRemote')}
      </button>
      <button
        type="button"
        class={tab === 'list' ? 'tab active' : 'tab'}
        onclick={() => {
          tab = 'list'
          resetFeedback()
          // ★ D460：切页签**不取**（进页时已经取过一次，daemon 侧也有缓存）；
          //   要新的内容点表头那颗「刷新」。

        }}
      >
        {$t('skills.tabList')}
      </button>
    </div>

    {#if tab === 'path'}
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
    {:else if tab === 'remote'}
      <div class="field">
        {#if $remoteError}
          <div class="notice bad">
            <!-- ⚠️ 曾经这里写的是 `{#if remoteError}`（**裸的 store 对象**，恒为真）：
                 于是这条"远端不可用"**无条件**显示，冒号后面还空着（因为压根没有错误）
                 ——使用者明明已经把远端起起来了，却一直被告知"远端不可用"
                 （2026-10 使用者报的就是这个）。同一处的 `{:else if !remoteError …}`
                 让下面的空态**永远走不到**，中间那个"未登录"分支也成了死代码。
                 改成订阅值（`$remoteError`）之后三个状态才真的分开。
                 ⚠️ 机器检查：`tests/web-template-stores.test.ts` 会抓这类裸用。 -->
            {$t('skills.remoteUnavailable', { error: $remoteError })}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">
              {$t('skills.remoteDownBefore')}<strong>{$t('skills.remoteDownStrong')}</strong>{$t('skills.remoteDownAfter')}
            </p>
          </div>
        {:else if !isLoggedIn()}
          <div class="notice warn">
            {$t('skills.notSignedIn')}
            <p class="faint fs-xs" style="margin:var(--sp-2) 0 0">
              {$t('skills.notSignedInHint')}
            </p>
          </div>
        {/if}

        {#if $remoteCatalog && $remoteCatalog.skills.length > 0}
          <!-- ★ 目录里是**精选推荐**（2026-10）：来源由维护者在远端核过，每条都
               带着**原始 GitHub 来源**（下面那一格），装的时候落库记录也指回上游。
               所以这一页签不是"谁都能往里投稿的目录"，是"平台挑过的几条"。
               ⚠️ D428：原来这里还有一行 `skills.remotePickedNote` 把这句再说给使用者听，
                 删——表格里本来就有「来源」那一列。 -->
          <Table
            tableClass="table--tight"
            columns={[
              { label: $t('skills.colName') },
              { label: $t('skills.colSource') },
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
                      <!-- ★ D236：清单里那句中文标题只作措辞展示（技能名就是上面那个）。
                           「内容不完整」也必须在**装之前**看得见（2026-10）：
                           维护者可以在清单里声明 exclude（仓库里混着营销素材/测试产物
                           时用得上）。装了的东西少了零件而界面上不说，正是这个仓库
                           最防的那种失败：跑起来才发现少东西。
                           全文在 title 里，行内只说个数。 -->
                      {#if s.title}<div class="faint fs-xs">{s.title}</div>{/if}
                      {#if s.excluded && s.excluded.length > 0}
                        <div
                          class="warn fs-xs"
                          title={s.excluded.join('\n')}
                        >{$t('skills.remoteIncomplete', { count: s.excluded.length })}</div>
                      {/if}
                    </td>
                    <td>
                      <!-- ★ 来源列（D69.6）：`github:…` 来源标识放这里，不塞在技能列
                           ——与主表同一布局。这张表是精选推荐，来源必须看得见。 -->
                      {#if s.sourceRef}
                        <SourceRef value={s.sourceRef} />
                      {/if}
                    </td>
                    <td class="faint fs-xs">{s.version ? `v${s.version}` : $t('common.noVersion')}</td>
                    <td class="faint fs-xs">
                      {s.summary}
                      <!-- ⚠️ 装完还得自己配的东西必须**在装之前**说：装完才发现不能用，
                           比不推荐更糟（如 firecrawl 那一类要 API key）。 -->
                      {#if s.needs}
                        <div class="warn fs-xs">{s.needs}</div>
                      {/if}
                    </td>
                    <td>
                      <!-- ★★ D452：与「本地清单」那张表同一处置——「本地」版本列删掉，
                           要不要装/更新只由 `catalogEntryState` 这一处说。 -->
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
                    <!-- 2026-10（紧凑性）：原来每条 skill 在数据行之下还有一整行
                         状态提示（colspan=5），与按钮的 `title` 是同一句话——删掉，
                         悬停按钮仍能看到同样的说明。 -->
                  </tr>
            {/each}
            {/snippet}
          </Table>
        {:else if !$remoteError && isLoggedIn()}
          <!-- ★ 空态（2026-10）：`server.ts` 那条注释早就写着"目录可以为空，界面
               要有对应的空态——'目录里什么都没有'是一句真话"，而这张表一直只是
               渲染出一个空 `<tbody>`：一句话都没有，看起来像界面坏了。
               ⚠️ 与上面两种状态**必须分开**：远端不可用是"没拉到"，未登录是"没问到"，
               这里是"问到了，目录里现在没有条目"——三者的下一步完全不同。 -->
          <div class="empty">
            <strong>{$t('skills.remoteEmpty')}</strong>
            {$t('skills.remoteEmptyHint')}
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
          <div class="notice bad">
            {$t('skills.listLoadFailed', { error: skillListError })}
          </div>
        {:else if skillListLoading && skillList === null}
          <div class="skeleton"></div>
        {:else if skillList}
          {#if skillList.entries.length > 0}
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
                               加一行 `<div>{e.name}</div>`。它是 D236 那次改名的**残留**：
                               改名之前第一行是 `e.slug`（机器名）、第二行是 `e.name`（中文标题），
                               两次合并成同一个 `name` 之后，两行就成了同一个值印两遍。
                            删掉第二行，不拿别的字段顶上：清单里那条中文标题**根本到不了界面**
                              （`skill-list.ts` 的 `toEntry` 只把 URL/path 推出来的机器名交给前端），
                              所以这里没有"本该显示什么"可补——要显示中文标题属于另一个决定。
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
                               ★★ D452：这一列的「本地」版本列删了（使用者："去掉「本地」列"）。
                               它和按钮说的是同一件事的两半：`catalogEntryState` 已经按
                               "装没装 / 版本一样不一样"给出 安装 / 替换 / 更新 / 已是最新
                               ——再单摆一列"已装 v1.2"，两处迟早会对着同一行说不同的话。 -->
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
              {$t('skills.listEmptyHint')}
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
    </div>

    <!--
      ★ D244：底栏删掉了——主操作在**栏头**。这一栏里原来只剩下"这一档怎么做"的一句
      说明（其余三档没有主操作），它挪到正文末尾，与反馈挨着。
    -->
    {#if tab !== 'path'}
      <p class="faint fs-xs" style="margin-top:var(--sp-3)">
        {#if tab === 'remote'}
          {$t('skills.remoteFootNote')}
        {:else}
          {$t('skills.listFootNote')}
        {/if}
      </p>
    {/if}
  </section>
{:else}

<!--
  ★★ D219（使用者选了 B）：**表格页也要有一个头**。

  原来这一页是"一段说明 + 一个裸 `.table-wrap`"——设置/关于页每张卡都有头，
  只有这一页整块没有，表格看起来像"内容掉在页面上"。现在套进 `SettingsPanel` 的同族外壳
  `.main-panel`：头里说清"这块是什么 + 有多少条"（标题 + 计数），体里放骨架 / 错误 /
  空态 / 表格——与设置页「成本」那张卡**同一个壳**。
-->
<section class="main-panel">
  <header class="main-panel-head">
    <h2>{$t('skills.listTitle')}</h2>
    {#if $skills.length > 0}
      <span class="faint fs-xs">· {$t('skills.listCount', { n: $skills.length })}</span>
    {/if}
  </header>
  <div class="main-panel-body">
{#if $loading['skills'] && $skills.length === 0}
  <div class="skeleton"></div>
  <div class="skeleton"></div>
{:else if $loadError['skills']}
  <div class="notice bad">{$loadError['skills']}</div>
{:else if $skills.length === 0}
  <div class="empty">
    <strong>{$t('skills.emptyTitle')}</strong>
    {$t('skills.emptyHint')}
    <!-- ⚠️ D428：这里原来还拼着"判断依据不在这里——它写在审核者的「指令」里"，删（审核者
         已退场）。 -->
  </div>
{:else}
  <Table
    columns={[
      /*
       * ★★ D430（使用者三句话："技能不需要短码……技能的来源，新建一列来显示……
       *   移除技能的说明列，将说明变成鼠标悬停在技能名上进行显示"）：
       *   列集合从 **技能 / 说明 / 更新于 / 操作** 变成 **技能 / 来源 / 更新于 / 操作**。
       *
       *   · 「说明」不再占一列：它现在挂在**技能名**的 `title` 上（悬停才看）——
       *     列表是用来扫的，说明有 400+ 字符的（实测），占一列只会把行撑高、把列挤窄；
       *   · 「来源」重新成为一列：D265 曾把它整列删掉（徽标又丑又扎眼），D266 又按
       *     "放技能名下面一行淡色小字"降了行——**那条副信息行现在整行都没了**（短码也删），
       *     所以来源必须回到列里，否则界面上就没有来源了；
       *   · 短码（`01M6KJ…`）整块删掉（使用者："技能不需要短码"）——它是给"说一条技能"
       *     用的，而技能名本身已经能说清（名字=目录名=引用键，D236）。
       *
       *   ⚠️ 版本 / 文件两列仍然不在（D264），理由没变：装了也看不到版本、文件数展开目录就有。
       */
      { label: $t('skills.colName') },
      { label: $t('skills.colSource') },
      { label: $t('skills.colUpdatedAt') },
      { label: '', ariaLabel: $t('skills.colActions') },
    ]}
    tableClass="table--tight"
  >
    {#snippet rows()}
      {#each groupedSkills as entry, i (entry.skill.id)}
          {@const s = entry.skill}
          {@const prev = groupedSkills[i - 1]}
          {#if i === 0 || !prev || prev.group !== entry.group}
            <tr class="group-head">
              <td colspan="4">
                <span class="faint fs-xs group-label">
                  {entry.group === 'mine'
                    ? $t('skills.groupMine')
                    : $t('skills.groupInstalled')}
                </span>
              </td>
            </tr>
          {/if}
          <!--
            ★ D324：行上有两个探针钩子（`data-skill-row` = 这一行的技能 id；展开时多一个
            `data-skill-open`）。聊天里「收进技能库」会带着一次性意图跳过来并**展开那一行**
            ——"展开了没有"只能靠 DOM 量（布局类缺陷类型检查看不见）。
          -->
          <tr data-skill-row={s.id} data-skill-open={expanded === s.id ? '' : undefined}>
            <td>
              <!-- ★ 与工具页同一个做法：展开入口从行尾挪到首格 chevron——
                   行尾那格只留卸载（和"为什么不能卸"的说明）。真按钮：
                   tab 能到、读屏器能读、aria-expanded 能报状态。 -->
              <!-- D69.8：chevron + name 包进 flex（.row-title）——列一窄内联元素
                   会折行（table 是 width:100%），flex 永不折行 -->
              <div class="row-title">
                <ExpandToggle
                  expanded={expanded === s.id}
                  labelExpand={$t('skills.viewStandard')}
                  labelCollapse={$t('skills.collapseStandard')}
                  onclick={() => (expanded = expanded === s.id ? null : s.id)}
                />
                <!--
                  ★★ D430：说明挂在这里（悬停看），不再单独占一列；短码（`EntityId`）删掉。
                  ⚠️ 名字本身**不改字**：`<code>` 里只有 `s.name`（探针按它取名字，界面也靠
                     "名字=目录名=引用键" 说清一条技能，D236）。
                  ⚠️ 没有说明时**不给空 title**（空 tooltip 比没有更奇怪）。
                -->
                <code class="skill-name" title={s.description ?? undefined} data-skill-name
                  >{s.name}</code
                >
              </div>
            </td>
            <!--
              ★★ D430：来源**重新成为一列**（使用者："技能的来源，新建一列来显示"）。
              D266 时它是名字下面一行淡色小字（那一行此刻整行都没了）；现在值一个字都不改
              （`sourceLineOf()`：有 `localDir` 就给那个目录、有 `sourceRef` 就给标识、
              都没有才退回「本机 / 远端 / 我提炼的」），只是**从副信息行搬进自己的格子**。
              ⚠️ 表头已经写着「来源」，所以值里不再重复"来源:"那两个字。
              ⚠️ `data-skill-source` 只挂在这一格上：探针按它的 textContent 判"来源以技能
                 自己的目录结尾""提炼那条写成 `mine:<名字>`"。
            -->
            <td class="faint fs-xs">
              <span class="ellipsis" title={sourceLineOf(s).title} data-skill-source
                >{sourceLineOf(s).text}</span
              >
            </td>
            <td class="faint fs-xs" title={absoluteTime(s.updatedAt)}>{relativeTime(s.updatedAt, now)}</td>
            <!-- ⚠️ 与工具页同一做法：flex 放在**内层 div** 上，不放 td 上 -->
            <td>
              <div class="row-actions">
                <!--
                  ★ D429（使用者："技能页，安装的技能缺少一个更新按钮，目前只有卸载"）：
                  有来源的才画（`updatable` 由服务端算：`github:` / `localdir:` / `path:`）。
                  `mine:` 自己提炼的那种**不画**——使用者定："不画按钮"（界面上不出现
                  点不动的按钮）。
                  ⚠️ 覆盖的代价写在 `title` 里（不弹确认）：他手改过的正文会被来源那份盖掉。
                -->
                {#if s.updatable}
                  <button
                    type="button"
                    class="btn btn--secondary btn--sm"
                    data-skill-update
                    disabled={updating === s.id}
                    title={$t('skills.updateTitle')}
                    onclick={() => void updateOne(s.id, s.name)}
                  >
                    {updating === s.id ? $t('skills.updating') : $t('skills.update')}
                  </button>
                {/if}
                <!-- 卸载（D38）：README 里挂着的"没有卸载，要删只有改库"到这里补上。
                   ★ 2026-10：从本地技能目录装进来的**也能卸**了——它现在是一条普通
                     技能（正文落在我们自己的 skills/ 下），卸掉就是卸掉，不会"自己
                     回来"。以前它每次读列表都会被重扫回来，所以那时不给卸。 -->
                <button
                  type="button"
                  class="btn btn--danger btn--sm"
                  disabled={removing === s.id}
                  title={$t('skills.uninstallTitle')}
                  onclick={() => void uninstall(s.id, s.name)}
                >
                  {removing === s.id ? $t('common.uninstalling') : $t('common.uninstall')}
                </button>
              </div>
            </td>
          </tr>
          {#if expanded === s.id}
            <tr>
              <!-- 4 列：名字 / 来源 / 更新于 / 操作（D430 之后；D264 的「说明」列已并入名字的悬停） -->
              <td colspan="4">
                <!--
                  ★ D264（使用者："每条技能展开**直接显示目录**，其他都不要"）：
                  展开只剩**这一条技能的目录**（`skills-mine/<名字>/` 或 `skills/<名字>/`，
                  含 `SKILL.md` 与附带的材料），点文件名进 `FileViewer` 的原文面改、保存写回磁盘。

                  删掉的三样（`grep` 历史即可见）：
                    · `pre.skill-body`（把 SKILL.md 正文铺在展开行里）——正文就在目录里那份
                      `SKILL.md` 上，再铺一份就是同一份内容两个出处（点它还能改，改哪份？）；
                    · 附件列表（支持文件的正文）——同上，目录里都看得到；
                    · 「历史（git）」一节——它现在是**没有入口**的（`SkillHistory` 组件还在，
                      见 D264 的说明：要么删、要么搬家，等使用者定）。
                  ⚠️ 目录由**后端按这条技能的 `source` 解析**（`skill:<名字>` scope）——
                    两个根都可能有同名技能，前端不猜、也不传路径。
                -->
                <div class="skill-dir-body" data-skill-dir>
                  <WorkDirTree base={`/api/fs/skill:${s.name}`} reloadKey={`skill:${s.name}`} />
                </div>
              </td>
            </tr>
          {/if}
    {/each}
    {/snippet}
  </Table>
{/if}

    <!--
      ══════════ 本机目录里的技能（D426）══════════
      ★★ 使用者的原话（定这一段的形状）：
        · 「技能列表可以看到 ~/.agents/skills 下的 skill」——所以要**在同一屏**，
          不是再进一层安装面板（原来那是一个页签，那条整条删了）；
        · 「可以设定可以看到哪些目录」——段头那几个勾就是这件事
          （写进 `Workspace.hiddenSkillDirs`，空 = 全看）；
        · 「智能体选择到这 3 个目录的 skill 后，自动复制到 .agentdeck 目录中
          （这样可以防止被删除）」——行上的「安装」就是这个动作；智能体页那边
          勾选后在**保存**时也走同一件事（见 `AgentForm.svelte`）。

      ★ 口径（都是 daemon 那边算好的，界面不再自己判一遍）：
        · 库里已有同名的不出现在这里（使用者定："agentdeck 下有同名，就不用显示
          其他目录下的内容了"）⇒ 于是没有"已安装/禁用"这种半状态，装完那一条**消失**；
        · 同名在两个目录里各一份 ⇒ 合成一条，装的是**最近改过**的那一份，
          行上一行小字写"另有 N 个目录里也有"（全文在 title 里）；
        · 被跳过的（没有 SKILL.md、符号链接…）照样列出来并写原因——"我这儿明明有，
          怎么没出现"必须能当场追到原因。
    -->
    <section class="local-section" data-local-skills>
      <header class="local-section-head">
        <div class="local-section-title">
          <strong>{$t('skills.localSectionTitle')}</strong>
          {#if $localSkillScan.skills.length > 0}
            <span class="faint fs-xs">· {$t('skills.localSectionCount', { n: $localSkillScan.skills.length })}</span>
          {/if}
        </div>
        <!--
          ★ 目录开关：勾掉 = 这一段不看那个目录（`hidden` 写进工作区设置）。
          ⚠️ 只在**这个目录存在**时才画（daemon 说它 `exists:false` 就不必给一个点了
            没反应的框）；不可见的目录仍然在 `dirs` 里——否则关掉之后连开关都消失，
            就再也打不开。
        -->
        <div class="local-dir-switches" data-local-dir-switches>
          {#each $localSkillScan.dirs as dir (dir.id)}
            {#if dir.exists}
              <label class="action-chip" title={dir.path}>
                <input
                  type="checkbox"
                  checked={dir.visible}
                  data-local-dir={dir.id}
                  onchange={(e) => void setDirVisible(dir.id, e.currentTarget.checked)}
                />
                {dirToolLabel(dir.id)}
              </label>
            {/if}
          {/each}
        </div>
      </header>
      {#if $loadError['localSkillScan']}
        <!-- ★ 读不到就说读不到：静默给一张空表会让人以为"那几个目录里没有技能" -->
        <div class="notice bad">{$loadError['localSkillScan']}</div>
      {:else if $loading['localSkillScan'] && $localSkillScan.skills.length === 0}
        <div class="skeleton"></div>
      {:else}
        <!-- ★ 目录读不了也要说（而且不藏在别处）：开关点了没反应，原因就在这儿 -->
        {#each $localSkillScan.dirs.filter((d) => d.error !== null && d.visible) as dir (dir.id)}
          <div class="notice warn fs-xs">{$t('skills.dirReadError', { error: `${dir.path}（${dir.error}）` })}</div>
        {/each}
        <!--
          ★★ D430：这一张表同样去掉「说明」列（使用者定了"两处都改"），说明改挂在
          **技能名**的 `title` 上。**不加「来源」列**：这一段的「本机目录」那列
          （`data-local-dir-path`）本来就是"它从哪儿来"，再加一列是说两遍同一件事。
        -->
        <Table
          tableClass="table--tight"
          columns={[
            { label: $t('skills.colName') },
            { label: $t('skills.colLocalDir') },
            { label: $t('skills.colUpdated') },
            { label: '', ariaLabel: $t('skills.colActions') },
          ]}
        >
          {#snippet rows()}
            {#if $localSkillScan.skills.length === 0}
              <tr>
                <td colspan="4"><p class="faint fs-xs" style="margin:0">{$t('skills.localSectionEmpty')}</p></td>
              </tr>
            {/if}
            {#each $localSkillScan.skills as entry (entry.name)}
              <tr data-local-skill={entry.name}>
                <td>
                  <!-- ★ D430：作者的用途说明挂在名字上（悬停看），不再单独占一列 -->
                  <code
                    class="skill-name"
                    title={entry.description ?? undefined}
                    data-local-skill-name>{entry.name}</code
                  >
                </td>
                <!-- ⚠️ D430：说明那一格删了（说明挂在名字的 title 上，见上）。 -->
                <!--
                  ★★ D431（使用者："检查一下每行的高度呢，现在只需要一行就够了"）：
                  "同名在别处也有 N 份"那句原来在名字下面**另起一行**，于是别的行 55px、
                  这一行 66px（同一段里就它高出一截）。现在它收进**这一格**的悬停里：
                  "这一份是哪个目录的、还有哪些"本来就是同一件事，挂在目录上正好。
                  ⚠️ `data-local-also-in` 留在 span 上（探针按它的 `title` 判"另一份仍然被
                    说出来"——信息一条没少，只是从看得见变成悬停）。
                -->
                <td class="faint fs-xs">
                  <span
                    class="list-source ellipsis"
                    title={entry.alsoIn.length > 0
                      ? `${entry.dir}\n${$t('skills.localAlsoIn', { count: entry.alsoIn.length })}：${entry.alsoIn.map((o) => o.dir).join('、')}`
                      : entry.dir}
                    data-local-dir-path
                    data-local-also-in={entry.alsoIn.length > 0 ? '' : undefined}
                    >{entry.dir}</span
                  >
                </td>
                <td class="faint fs-xs" title={absoluteTime(entry.updatedAt)}>{relativeTime(entry.updatedAt, now)}</td>
                <td>
                  <div class="row-actions">
                    <button
                      type="button"
                      class="btn btn--secondary btn--sm"
                      disabled={busy || installingLocal === entry.dir}
                      title={$t('skills.localInstallTitle', { dir: entry.dir })}
                      onclick={() => void installLocal(entry)}
                    >{installingLocal === entry.dir ? $t('skills.installing') : $t('skills.dirInstall')}</button>
                  </div>
                </td>
              </tr>
            {/each}
            <!--
              ★★ D433（使用者："如下这样的错误不需要显示 / 跳过：baoyu-markdown-to-html（符号链接，
              未跟随）"）：**符号链接那一种不显示**。
              · 为什么不显示："不跟符号链接"是**我们**的规矩（它可能指到技能目录外面、可能成环），
                不是使用者的目录坏了——报成"跳过"只会让人去查权限、查扫描是不是坏了；
              · **仍然上报**（接口里 `skipped` 带着 `kind`），只是界面不说：CLI / 以后想说实话时
                信息还在；
              · 其余的**照旧说出来**（没有 SKILL.md、`.git`/`node_modules`、目录读不了）——
                那几种才是"我这儿明明有，怎么少了一个"的真原因。
              ⚠️ 筛的是 `kind`，**不是** `reason` 的中文：文案一改，按字符串匹的逻辑就静默失效。
              ⚠️ `colspan` 跟着列数走（D430 之后这张表是 4 列，原来这里还写着 5）。
            -->
            {#if visibleSkipped.length > 0}
              <tr>
                <td colspan="4">
                  <div class="faint fs-xs dir-skip" data-local-skipped>
                    {$t('skills.dirsSkipped', {
                      list: visibleSkipped.map((k) => `${k.rel}（${k.reason}）`).join('、'),
                    })}
                  </div>
                </td>
              </tr>
            {/if}
          {/snippet}
        </Table>
      {/if}
    </section>
  </div>
</section>

{/if}

<style>
  /* 面板的容器（边框 / 圆角 / 头部 / 底部）由全局的 `.main-panel*` 提供
     （见 `packages/ui/src/styles/app.css`，工具页用同一套）。这里只管面板
     **内部**那几块。 */
  .tabs {
    display: flex;
    gap: var(--sp-1);
    align-items: center;
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--sp-3);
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

  /* ⚠️ 这里原来还有 `.group` / `.actions` 两条：它们只服务那一块"允许这个 skill
     触发的动作"的 fieldset（legend + 一排 checkbox）。那块 UI 随 D40 收口整块删掉了
     ——留着这两条会变成两个**选不中任何元素**的选择器（`svelte-check` 直接报未使用）。 */

  .action-chip {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    font-size: var(--fs-xs);
    cursor: pointer;
  }

  /* 本地清单的「来源」列：一条 GitHub 链接或本地路径可能很长。单行省略、全文在
     title 里——列表是用来扫的，一行被撑成十行就扫不动了。 */
  /**
   * ★★ D460：清单表头那一行（左边"从哪来"，右边「刷新」）。
   * 只是摆放：按钮与文字都是全局控件，`space-between` 让刷新贴右缘。
   */
  .list-toolbar {
    justify-content: flex-end;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-2);
  }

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

  /* ── 「本机目录里的技能」（D426：列表下方那一段）── */
  /*
   * ★ 与上面的已安装表分开：它俩是不同的东西（"库里有什么" vs "本机目录里还能收编
   *   什么"），一条横线 + 一段间距即可，不加标题徽标、不套第二层面板——
   *   这一页只有一个面板（`.main-panel`），这一段是面板体里的下一块。
   */
  .local-section {
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 1px solid var(--line);
  }

  /* 段头：左边"本机目录里的技能 · N"，右边几个目录开关。窄屏时换行也不挤。 */
  .local-section-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }

  .local-section-title {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1);
  }

  .local-dir-switches {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }

  /* 目录组标题里的路径（与「本地清单」的类别标题行是同一套 `.cat-toggle`）：靠右、
     单行省略，全文在 `title` 里——工具名就在旁边，扫描时看名字即可。 */
  .dir-group-path {
  /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    min-width: 0;
    max-width: 50%;
    font-family: var(--font-mono);
  }
  /* "跳过了什么"缩进一行：它是对上面那个目录的补充，不是另一个目录 */
  .dir-skip { padding-left: var(--sp-3); padding-bottom: var(--sp-2); }

  /**
   * ★★ D432（使用者："字体也检查一下，感觉太小了"）。
   *
   * 技能名是这一行的**主标识**——按同类算：任务 / 智能体 / 聊天列表的标题是
   * `--fs-base`（14px）+ 字重 600；这张表里的名字却是 `code` 的全局样式给的
   * `--fs-sm`（13px）+ 字重 400，小一档。
   *
   * 而且 `code` 那套是给**正文里的行内代码**用的（灰底、`0.1em/0.35em` 内距、圆角）——
   * 一个目录名不是代码片段，套进那种"小方块"里，视觉上又小又糊。所以这里把名字按
   * **标题**来排：字号/字重取标题档，底色与内距去掉，等宽字体**留着**（名字 = 目录名
   * = 引用键，等宽才看得出哪个字符是哪个，D236）。
   *
   * ⚠️ 只改**看起来**：`<code>` 元素本身不改（探针按 `code, .skill-slug` 找名字、
   *    `data-skill-name` 也在它上面）。
   */
  .skill-name {
    background: none;
    padding: 0;
    font-size: var(--fs-base);
    font-weight: 600;
    color: var(--text);
  }

  /*
   * ⚠️ D430：这里原来有三段样式（`.skill-sub` ×3：名字下面那行"来源 + 短码"）
   *   与 `.desc-cell`（说明那一列的限宽）。两样都随列集合的改动消失了：
   *   · 副信息行整行删（来源进了自己的列、短码删了）⇒ `.skill-sub` 三道规则成了死样式；
   *   · 说明格删（说明挂名字的 `title`）⇒ `.desc-cell` 也没人用了。
   *   死样式比死接口更难发现（界面上看不出差别，只是没人用），所以一起删。
   *   ⚠️ 全局的 `.desc-clamp`（`packages/ui/src/styles/app.css`）**留着**：远端管理页的
   *      工具列表还在用它。
   */

  /*
   * 展开行：**只有这一条技能的目录树**（D264）。给一点内距，让树与上面那一行的
   * 名字对得齐（树自己有缩进与行高）。
   */
  .skill-dir-body {
    padding: var(--sp-2) 0 var(--sp-1);
  }

  /* D80：分组表头行（我提炼的 / 安装的）——不喧宾夺主，只把两摊分开 */
  .group-head td {
    padding-top: var(--sp-3);
    padding-bottom: var(--sp-1);
    border-bottom: 1px solid var(--line);
  }
  .group-label {
    text-transform: none;
    letter-spacing: 0.02em;
  }
</style>
