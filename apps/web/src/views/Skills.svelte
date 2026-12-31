<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import {
    loadLocalSkillScan,
    loadSkills,
    loadError,
    loading,
    localSkillScan,
    skills,
    skillsState,
    uninstallSkill,
    updateSkill,
  } from '../lib/stores.ts'
  import { clearPageActions, setPageActions } from '../lib/page-actions.ts'
  import { go, openPlatformManager, showToast } from '../lib/view.ts'
  import { takeFocusIntent } from '../lib/focus-intent.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { absoluteTime, relativeTime } from '../lib/time.ts'
  import { t, tx } from '../lib/i18n.ts'
  import { Table, SourceRef, ExpandToggle } from '@agentdeck/ui/components'
  import WorkDirTree from '../components/WorkDirTree.svelte'
  import {
    describeInstallMessages,
    installFromPathOrUrl,
    renderInstallMessage,
    type InstallMessage,
  } from '../lib/skill-install.ts'
  import type { LocalSkillCandidate, Skill } from '../lib/api.ts'
  import { buildSkillLibrarySections } from '../lib/skill-packs.ts'
  import { setHiddenSkillDirs } from '../lib/workspace.ts'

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
  let expandedPacks: string[] = []
  // ── D80：列表分组（我提炼的 / 安装的）+ 遮蔽标注 ──
  /**
   * 双根之后列表要分组（设计 §1.1）：mine（我提炼的）在前、安装的在后，各自按
   * updatedAt 倒序。遮蔽标注：安装的 name 若已有提炼版（注入时提炼版优先，
   * 见 daemon `loadAgentSkills`），在行尾点破"被你的版本遮蔽"。
   */
  type SkillTableRow =
    | {
        kind: 'skill'
        key: string
        group: 'mine' | 'installed'
        nested: boolean
        skill: Skill
      }
    | {
        kind: 'skill-pack'
        key: string
        group: 'installed'
        skillPack: { id: string; name: string }
        skills: Skill[]
        updatedAt: number
      }

  $: skillLibrary = buildSkillLibrarySections($skills)
  $: groupedSkills = [
    ...skillLibrary.mine.map(
      (skill): SkillTableRow => ({
        kind: 'skill',
        key: `skill:${skill.id}`,
        group: 'mine',
        nested: false,
        skill,
      }),
    ),
    ...skillLibrary.installed.flatMap((entry): SkillTableRow[] => {
      if (entry.kind === 'skill') {
        return [
          {
            kind: 'skill',
            key: entry.key,
            group: 'installed',
            nested: false,
            skill: entry.skill,
          },
        ]
      }
      const rows: SkillTableRow[] = [
        {
          kind: 'skill-pack',
          key: entry.key,
          group: 'installed',
          skillPack: entry.skillPack,
          skills: entry.skills,
          updatedAt: entry.updatedAt,
        },
      ]
      if (expandedPacks.includes(entry.skillPack.id)) {
        for (const skill of entry.skills) {
          rows.push({
            kind: 'skill',
            key: `${entry.key}:${skill.id}`,
            group: 'installed',
            nested: true,
            skill,
          })
        }
      }
      return rows
    }),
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

  function sourceLineOfPack(installed: readonly Skill[]): { text: string; title: string } {
    const lines = [...new Set(installed.map((skill) => sourceLineOf(skill).text))]
    if (lines.length === 0) return { text: '', title: '' }
    if (lines.length === 1) return { text: lines[0]!, title: lines[0]! }
    let common = lines[0]!
    for (const line of lines.slice(1)) {
      while (common !== '' && !line.startsWith(common)) common = common.slice(0, -1)
    }
    const value = /[\\/]$/.test(common)
      ? common.replace(/[\\/]+$/, '')
      : common.slice(0, Math.max(common.lastIndexOf('/'), common.lastIndexOf('\\')))
    return { text: value || lines[0]!, title: value || lines[0]! }
  }

  function togglePack(id: string): void {
    expandedPacks = expandedPacks.includes(id)
      ? expandedPacks.filter((item) => item !== id)
      : [...expandedPacks, id]
  }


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

  /**
   * 顶栏那一排动作（机制见 `lib/page-actions.ts`）。
   *
   * ⚠️ 写在 `$:` 里并读 `$t(...)`：语言一变就重新登记一遍（整体覆盖，不是追加）。
   * ⚠️ 卸载时收回来（登记里存的是抓着这一页状态的闭包）。顶栏读的时候本来就按
   *    视图名过滤，所以这不是"防残留"，是"不留着不用"。
   *
   * ★ 2026-12：「安装」主操作随安装面板一起搬到**独立一页**（`Install.svelte`）——
   *    这一页只剩管理动作（AI 生成 / 刷新）。
   */
  /** 相对时间的「现在」——每次响应式更新重算一遍。 */
  $: now = Date.now()
  // ★ 顺序：**主线动作（primary）排最前**，配套动作（secondary）跟后面——
  //   与智能体页一致。原来这里 primary 排在最后，于是"装一个技能"在顶栏里
  //   是最右边那个，而"智能体"那页最主要那个在最左边：同一排按钮，两页两种读法。
  $: setPageActions('skills', [
    // 「AI 生成…」统一交给平台管理者；目标只决定入口预选和提示，不单独起生成器。
    {
      id: 'ai',
      label: $t('skills.aiDraftAction'),
      kind: 'ghost',
      onActivate: () => {
        openPlatformManager('skill')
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
    // ★ D426：「本机目录里的技能」那一段现在就在同一屏（列表下方），所以跟着一起拉
    void loadLocalSkillScan()
    /*
     * ★ D324：聊天里「收进技能库」之后跳到这里，并把这个一次性意图清掉——
     *   **展开那一行**（与智能体页选中那一条同一条规格（D330 收成 `focusIntent`）：
     *   新入库的那条在列表里，不展开就"看不出刚才那一下干了什么"）。
     */
    const want = takeFocusIntent('skills')
    void loadSkills().then(() => {
      if (want === null) return
      expanded = want
      const target = $skills.find((skill) => skill.id === want)
      if (target?.skillPack && !expandedPacks.includes(target.skillPack.id)) {
        expandedPacks = [...expandedPacks, target.skillPack.id]
      }
    })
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
  /** 这一段的错误（装失败 / 勾目录失败）：显示在段头下面，错误出现在触发它的地方。 */
  let dirError = ''
  /** 正在卸载哪一条（按钮转圈用）；null = 没有在卸。 */
  let removing: string | null = null
  /** 正在「更新」的那一条（D429）。与 `removing` 分开：两个动作各自有自己的回执。 */
  let updating: string | null = null
  /**
   * 页面级错误（**卸载 / 更新失败**）。
   *
   * 原则：**错误显示在触发它的地方**——卸载 / 更新在列表行上触发 ⇒ 显示在列表上方。
   */
  let pageError = ''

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
   * ★ 走的是**与「安装」页同一条路**（`installFromPathOrUrl`，`POST /api/skills/install`）
   *   ——`path` 指向那个技能目录，`sourceRef: localdir:<那个技能自己的目录>`（D266：
   *   只记根目录时"来源"一行只到目录、看不出是其中哪一条）。daemon 那边解析、校验、
   *   落库都是同一套，所以 name 规则只有一处。
   *
   * ★ 装完两件事都要跟着数据走（这个仓库的硬规矩）：库里多了一条 ⇒ 重拉技能列表；
   *   那一条从"可装"里消失 ⇒ 重扫这一段。
   *
   * ⚠️ 2026-12：安装面板（那里有结果反馈区）随安装搬到独立一页了。这里没有安装面板
   *   可写反馈，所以成功用 toast（`describeInstallMessages` 那几段话）、失败写在这一段
   *   上方（`dirError`，错误显示在触发它的地方）。
   */
  async function installLocal(entry: LocalSkillCandidate): Promise<void> {
    installingLocal = entry.dir
    dirError = ''
    try {
      const result = await installFromPathOrUrl({
        kind: 'path',
        value: entry.dir,
        name: entry.name,
        sourceRef: entry.sourceRef,
      })
      const messages = describeInstallMessages(result)
      showToast(
        messages.length > 0
          ? messages.map((m) => renderInstallMessage(m, (id, params) => tx(id, params))).join('')
          : tx('install.noChange'),
      )
      await loadSkills()
      await loadLocalSkillScan()
    } catch (err) {
      dirError = err instanceof Error ? err.message : String(err)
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
    const result = await setHiddenSkillDirs(hidden)
    if (!result.ok) {
      // 服务端的原话照给（不认识的 id 那句由它说，界面不自己编）——写在这一段上方
      dirError = result.error
      return
    }
    if (result.warning !== null) showToast(result.warning)
  }

</script>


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
{#if $skillsState.loading && $skills.length === 0}
  <div class="skeleton"></div>
  <div class="skeleton"></div>
{:else if $skillsState.error}
  <div class="notice bad empty-recovery">
    <span>{$skillsState.error}</span>
    <button
      type="button"
      class="btn btn--secondary btn--sm"
      disabled={$skillsState.loading}
      onclick={() => void loadSkills()}
    >{$t('common.retry')}</button>
  </div>
{:else if $skills.length === 0}
  <div class="empty">
    <strong>{$t('skills.emptyTitle')}</strong>
    <p class="faint fs-xs">{$t('skills.emptyHint')}</p>
    <button
      type="button"
      class="btn btn--primary btn--sm"
      onclick={() => openPlatformManager('skill')}
    >{$t('skills.aiDraftAction')}</button>
    <button
      type="button"
      class="btn btn--secondary btn--sm"
      onclick={() => go('install')}
    >{$t('skills.emptyInstallAction')}</button>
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
      {#each groupedSkills as entry, i (entry.key)}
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
          {#if entry.kind === 'skill'}
          {@const s = entry.skill}
          {@const description = s.description?.trim() ?? ''}
          <!--
            ★ D324：行上有两个探针钩子（`data-skill-row` = 这一行的技能 id；展开时多一个
            `data-skill-open`）。聊天里「收进技能库」会带着一次性意图跳过来并**展开那一行**
            ——"展开了没有"只能靠 DOM 量（布局类缺陷类型检查看不见）。
          -->
          <tr
            class:nested-skill={entry.nested}
            data-skill-row={s.id}
            data-skill-open={expanded === s.id ? '' : undefined}
          >
            <td>
              <div class="skill-title-block">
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
                  <code class="skill-name" title={description || undefined} data-skill-name
                    >{s.name}</code
                  >
                </div>
                {#if description !== ''}
                  <span class="skill-desc ellipsis" title={description} data-skill-desc
                    >{description}</span
                  >
                {/if}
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
          {:else}
            {@const open = expandedPacks.includes(entry.skillPack.id)}
            {@const source = sourceLineOfPack(entry.skills)}
            <tr
              class="skill-pack-row"
              data-skill-pack-row={entry.skillPack.id}
              data-skill-pack-open={open ? '' : undefined}
            >
              <td>
                <div class="skill-title-block">
                  <div class="row-title">
                    <ExpandToggle
                      expanded={open}
                      labelExpand={$t('skills.expandSkillPack')}
                      labelCollapse={$t('skills.collapseSkillPack')}
                      onclick={() => togglePack(entry.skillPack.id)}
                    />
                    <span class="skill-pack-name" data-skill-pack-name>{entry.skillPack.name}</span>
                  </div>
                  <span class="skill-pack-meta ellipsis" data-skill-pack-meta>
                    {$t('skills.skillPackMeta', { count: entry.skills.length })}
                  </span>
                </div>
              </td>
              <td class="faint fs-xs">
                <span class="ellipsis" title={source.title} data-skill-pack-source>{source.text}</span>
              </td>
              <td class="faint fs-xs" title={absoluteTime(entry.updatedAt)}
                >{relativeTime(entry.updatedAt, now)}</td
              >
              <td></td>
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
      {#if dirError}
        <!-- ★ 装失败 / 勾目录失败写在这里（安装面板搬走后这一段没有了反馈区，
             错误显示在触发它的地方——段头下面）。 -->
        <div class="notice bad">{dirError}</div>
      {/if}
      {#if $loadError['localSkillScan']}
        {@const localScanError = $loadError['localSkillScan']}
        <!-- ★ 读不到就说读不到：静默给一张空表会让人以为"那几个目录里没有技能" -->
        <div class="notice bad empty-recovery">
          <span>{localScanError}</span>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            disabled={$loading['localSkillScan']}
            onclick={() => void loadLocalSkillScan()}
          >{$t('common.retry')}</button>
        </div>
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
                <td colspan="4">
                  <div class="empty empty--flush local-empty">
                    <strong>{$t('skills.localSectionEmpty')}</strong>
                    <button
                      type="button"
                      class="btn btn--secondary btn--sm"
                      onclick={() => go('install')}
                    >{$t('skills.emptyInstallAction')}</button>
                  </div>
                </td>
              </tr>
            {/if}
            {#each $localSkillScan.skills as entry (entry.name)}
              {@const description = entry.description?.trim() ?? ''}
              <tr data-local-skill={entry.name}>
                <td>
                  <div class="skill-title-block local-skill-title">
                    <code
                      class="skill-name"
                      title={description || undefined}
                      data-local-skill-name>{entry.name}</code
                    >
                    {#if description !== ''}
                      <span class="skill-desc ellipsis" title={description} data-local-skill-desc
                        >{description}</span
                      >
                    {/if}
                  </div>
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
                      disabled={installingLocal === entry.dir}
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


<style>
  /* 面板的容器（边框 / 圆角 / 头部 / 底部）由全局的 `.main-panel*` 提供
     （见 `packages/ui/src/styles/app.css`，工具页用同一套）。这里只管面板
     **内部**那几块。

     ⚠️ 2026-12：`.tabs` / `.tab` / `.cat-toggle` / `.cat-row` / `.list-toolbar`
     那几条（安装面板与本地清单页签专用）随安装面板搬到 `Install.svelte` 了——
     那页的 style 块里是同一套样式。 */

  .action-chip {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    font-size: var(--fs-xs);
    cursor: pointer;
  }

  .list-source {
  /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    display: inline-block;
    max-width: 20rem;
    vertical-align: bottom;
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
    line-height: 1.2;
    color: var(--text);
  }

  .skill-pack-name {
    font-size: var(--fs-base);
    font-weight: 600;
    line-height: 1.2;
    color: var(--text);
  }

  .skill-title-block {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .skill-desc {
    display: block;
    max-width: 26rem;
    margin-left: 1.35rem;
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: 1.2;
  }
  .skill-pack-meta {
    display: block;
    max-width: 26rem;
    margin-left: 1.35rem;
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: 1.2;
  }
  .nested-skill td:first-child {
    padding-left: var(--sp-4);
  }
  .local-skill-title .skill-desc {
    margin-left: 0;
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
