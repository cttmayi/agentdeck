<script lang="ts">
  /**
   * **目录选择框**（分批第 229 批立项，2026-12 全面重做）。
   *
   * 「新建对话 / 新建任务 / 定时任务 / 编排运行」四个地方的工作目录，从**手打路径**
   * 变成**点着选**。它是同一个组件，所以四个调用点永远长得一样。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么是页面里的框，而不是系统原生的选择框
   * ══════════════════════════════════════════════════════════════════
   *
   * 浏览器给不了绝对路径：`<input type="file" webkitdirectory>` 交出的是文件本身与
   * **相对**路径。而工作目录要的是一个绝对路径（它会写进 `conversation.workDir`，
   * daemon 再 `chdir` 过去）。所以只能由 daemon 列目录（`GET /api/fs/dirs`）、页面画出来。
   *
   * ══════════════════════════════════════════════════════════════════
   * 2026-12 重设计（使用者："主要觉得不好用，重新设计一下这个目录对话框"）
   * ══════════════════════════════════════════════════════════════════
   *
   * 旧版是一行路径输入 + 一排按钮 + 一整块列表，量出来的四条病：
   *   ① **每次打开都从家目录重新点进去**（常用的 repo 每建一个对话就要点 3~5 层）；
   *   ② **只能点**：没有键盘、没有过滤，`node_modules` 那种 40 个包只能靠眼睛扫；
   *   ③ **文件全铺进列表**，目录被挤到要滚；
   *   ④ 一串长路径当地址栏用，没有面包屑。
   *
   * 现在是六件事，逐条对应：
   *   ① **侧栏是位置**（根目录 / 卷 / 家目录 / 桌面 / 下载 / 文档 / 工作区 + 上次用过）——
   *      `places` 由 daemon 给且**只给真实存在的**（页面写死"Documents"在某些机器上点了没反应）；
   *   ② **键盘**：↑↓ 挪高亮、→/Enter 进入、← 上一级、Esc 关；搜索框打开即聚焦；
   *   ③ **列表只列目录**（文件不列：这里只用来选目录），每行带「仓库」标记与条目数；
   *   ④ **面包屑**，每段可点；**最后一段本身就是路径输入**（点它就改，不另开入口）；
   *   ⑤ **搜索框兼作跳转**：打 `/…` 或 `~/…` 时列表顶上出现「跳到 …」，Enter 直达；
   *   ⑥ **高度恒定**（`min(56vh, 28rem)`）：内容怎么变都不跳，变化只发生在列表内部滚动。
   *      —— 这条是踩出来的：旧设计里"地址""新建"各占一行、文件可展开，每点一下框就长高
   *      变矮，人正要点底栏按钮时按钮会跑。
   *
   * ⚠️ 两条刻意**没做**（都问过使用者）：
   *   · 「平台自动分配」不在这里选——那是表单上「留空」的意思，由表单那行小字说；
   *   · 「新建目录」不做——那要给 daemon 加写接口，而"去终端 mkdir"一年也没几次。
   *
   * ⚠️ 输入框**始终留在表单上**（不是这个框里）：选择框不是唯一入口，手打永远可用。
   */
  import { untrack } from 'svelte'
  import type { WebTextId } from '@agentdeck/i18n'
  import { Modal } from '@agentdeck/ui/components'
  import { readApi, ApiError } from '../lib/api.ts'
  import { t } from '../lib/i18n.ts'

  /** 列表里那一行（daemon 也给文件，这里只用 `dir`）。 */
  interface Entry {
    name: string
    path: string
    kind: 'dir' | 'file'
    /** 里面是不是一个 git 仓库（daemon 判 `.git` 在不在）。 */
    git: boolean
    /** 里面几项；`null` = 条目太多没算（不是 0）。 */
    count: number | null
  }
  interface Place {
    key: 'root' | 'volumes' | 'home' | 'desktop' | 'downloads' | 'documents' | 'workspace'
    path: string
  }
  interface Listing {
    path: string
    parent: string | null
    home: string
    workRoot: string
    places: Place[]
    entries: Entry[]
    truncated: boolean
  }

  let {
    /** 开关（`bind:open`：表单上那颗「浏览…」把它置真，选完/关掉由这里置回）。 */
    open = $bindable(false),
    /** 与表单那个输入框**同一个值**（`bind:value`）：打开时从它开始，选中时写回它。 */
    value = $bindable(''),
  }: { open?: boolean; value?: string } = $props()

  let listing = $state<Listing | null>(null)
  let busy = $state(false)
  let error = $state('')
  let filter = $state('')
  /** 键盘高亮的那一行（纯视觉：鼠标单击直接进入，不需要先选中）。 */
  let hover = $state<string | null>(null)
  /** 面包屑最后一段被点开成了输入框。 */
  let editingPath = $state(false)
  let pathDraft = $state('')
  /** 上次**确认过**的目录（浏览到一半的不记——选错一次不该影响下次）。 */
  let lastUsed = $state('')
  let recent = $state<string[]>([])

  const LAST_KEY = 'agentdeck.dirpicker.last'

  /** 常用位置的文案（daemon 只给 key，不持有界面文案）。 */
  const PLACE_LABEL: Record<Place['key'], WebTextId> = {
    root: 'dirs.placeRoot',
    volumes: 'dirs.placeVolumes',
    home: 'dirs.placeHome',
    desktop: 'dirs.placeDesktop',
    downloads: 'dirs.placeDownloads',
    documents: 'dirs.placeDocuments',
    workspace: 'dirs.placeWorkspace',
  }
  const PLACE_GLYPH: Record<Place['key'], string> = {
    root: '/',
    volumes: '💾',
    home: '⌂',
    desktop: '🖥',
    downloads: '⇩',
    documents: '▤',
    workspace: '📦',
  }

  /** 失败按**码**说话（界面可能切英文，而 daemon 那句 `error` 只有中文）。 */
  function describeError(err: unknown): string {
    const body = err instanceof ApiError ? (err.body as { code?: string; error?: string } | null) : null
    const code = body?.code ?? ''
    if (code === 'not_found') return $t('dirs.err.not_found')
    if (code === 'not_a_dir') return $t('dirs.err.not_a_dir')
    if (code === 'denied') return $t('dirs.err.denied')
    if (code === 'not_absolute') return $t('dirs.err.not_absolute')
    /**
     * ★ 没有 `code` 的 404 = **这个 daemon 还没有这条接口**（先起的 daemon、后换的界面）。
     *   本地开发时界面是构建产物（换了就是新的），而 daemon 进程还是旧的那一个——
     *   不说清楚，人只会看到"读不出这个目录"，然后去查权限。
     */
    if (err instanceof ApiError && err.status === 404 && code === '') return $t('dirs.err.noRoute')
    return $t('dirs.err.unknown', { reason: err instanceof Error ? err.message : String(err) })
  }

  /** 列一个目录。**成功才换清单**，失败只动 `error`（人还站在原来那一层）。 */
  async function load(path: string): Promise<boolean> {
    busy = true
    try {
      const res = await readApi<Listing>(`/api/fs/dirs?path=${encodeURIComponent(path)}`)
      listing = res
      return true
    } catch (err) {
      error = describeError(err)
      return false
    } finally {
      busy = false
    }
  }

  /**
   * 从"表单里当前那个值"开始；它没有（或打不通）就回到**上次确认过的**，再不然家目录。
   *
   * ⚠️ 打不通（手打的路径写错了、目录已经删了）时**照样把家目录列出来**：留一个空框
   *    比什么都不显示更让人以为界面坏了；而错误那句话仍然留着，指向真正的问题。
   */
  async function openAt(start: string): Promise<void> {
    error = ''
    /*
     * ⚠️ **一次请求就能画出来**（正常情况下）：表单里那个值 → 上次确认过的 → 家目录，
     *   取第一个非空的去列它；只有它打不通才退回家目录（第二次请求）。
     *
     *   为什么要数请求次数：探针跑在 `--virtual-time-budget` 下（虚拟时间），一轮
     *   `until()` 等的是**真的网络**。第一版这里是三段 `await`（值 → 上次 → 家目录），
     *   于是"开框"那一刻可能连发两个请求还没落定，探针的 60 tick 就用完了 ⇒
     *   `chat.workDirPickerOpens` 偶发报"选择框没站到任何目录上"（实测三次里红两次）。
     *   请求少一次，这个竞态窗口就小一半。
     */
    const asked = start.trim() !== '' ? start.trim() : lastUsed
    if (asked !== '' && (await load(asked))) return
    const why = error
    if (await load('') && why !== '') error = why
  }

  function readStored(): void {
    try {
      lastUsed = localStorage.getItem(LAST_KEY) ?? ''
      const raw = localStorage.getItem(`${LAST_KEY}.recent`)
      recent = raw === null ? [] : (JSON.parse(raw) as string[])
    } catch {
      // 隐私模式读不到：就当没有，不影响用
      lastUsed = ''
      recent = []
    }
  }

  let wasOpen = false
  $effect(() => {
    if (open === wasOpen) return
    wasOpen = open
    if (!open) return
    readStored()
    // ★ 读 `value` 但不追踪它：这个效果只该由"打开"触发；把 `value` 写进依赖会让
    //   选中之后（`value` 变了）又重跑一次，清单跟着跳回起点。
    const start = untrack(() => value)
    filter = ''
    hover = null
    editingPath = false
    void openAt(start)
  })

  const dirs = $derived((listing?.entries ?? []).filter((e) => e.kind === 'dir'))

  /** 搜索框里那一串**像不像一条路径**（`/…` 或 `~/…`）。 */
  const jumpTarget = $derived(/^(\/|~$|~\/)/.test(filter.trim()) ? filter.trim() : null)

  const shown = $derived(
    filter.trim() === '' || jumpTarget !== null
      ? dirs
      : dirs.filter((d) => d.name.toLowerCase().includes(filter.trim().toLowerCase())),
  )

  /** 家目录显示成 `~`（比 `/Users/ling` 好认）。 */
  function showPath(path: string): string {
    const home = listing?.home ?? ''
    if (home !== '' && path === home) return '~'
    if (home !== '' && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
    return path
  }

  /** 面包屑：`~ / job / agentdeck`，每段都是"到这里为止的绝对路径"。 */
  function crumbs(path: string): Array<{ label: string; path: string }> {
    const home = listing?.home ?? ''
    const list: Array<{ label: string; path: string }> = []
    if (home !== '' && (path === home || path.startsWith(`${home}/`))) {
      list.push({ label: '~', path: home })
      const rest = path === home ? '' : path.slice(home.length + 1)
      let acc = home
      for (const seg of rest === '' ? [] : rest.split('/')) {
        acc = `${acc}/${seg}`
        list.push({ label: seg, path: acc })
      }
      return list
    }
    list.push({ label: '/', path: '/' })
    let acc = ''
    for (const seg of path.split('/').filter((x) => x !== '')) {
      acc = `${acc}/${seg}`
      list.push({ label: seg, path: acc })
    }
    return list
  }

  async function goto(path: string): Promise<void> {
    if (path === '') return
    filter = ''
    hover = null
    editingPath = false
    if (await load(path)) error = ''
  }

  async function goUp(): Promise<void> {
    const parent = listing?.parent
    if (parent !== null && parent !== undefined) await goto(parent)
  }

  /** Enter / 单击：进到下一层。 */
  async function enter(name: string): Promise<void> {
    const dir = dirs.find((d) => d.name === name)
    if (dir === undefined) return
    await goto(dir.path)
  }

  async function commitPath(): Promise<void> {
    const raw = pathDraft.trim()
    editingPath = false
    if (raw === '') return
    await goto(raw)
  }

  function pick(): void {
    const current = listing
    if (current === null) return
    value = current.path
    // 只记"确认过的"：这就是下次打开能直接落回去的那个目录
    try {
      localStorage.setItem(LAST_KEY, current.path)
      const next = [current.path, ...recent.filter((p) => p !== current.path)].slice(0, 3)
      localStorage.setItem(`${LAST_KEY}.recent`, JSON.stringify(next))
      recent = next
    } catch {
      // 存不上不影响这次选择
    }
    open = false
  }

  function onKeydown(e: KeyboardEvent): void {
    if (!open) return
    if (e.key === 'Escape') {
      // Esc 分两级：先退掉路径编辑，再关框（别一下把框关掉、丢了当前位置）
      if (editingPath) {
        e.preventDefault()
        editingPath = false
        return
      }
      return
    }
    if (editingPath) {
      if (e.key === 'Enter') {
        e.preventDefault()
        void commitPath()
      }
      return
    }
    const list = shown
    const idx = list.findIndex((d) => d.name === hover)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (list.length === 0) return
      const next = e.key === 'ArrowDown' ? Math.min(idx + 1, list.length - 1) : Math.max(idx - 1, 0)
      hover = list[idx === -1 ? 0 : next]?.name ?? null
      return
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      void goUp()
      return
    }
    if (e.key === 'ArrowRight') {
      if (hover !== null) {
        e.preventDefault()
        void enter(hover)
      }
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      // 有高亮 ⇒ 进那一行；正在打一条路径 ⇒ 跳过去；否则 = 用当前目录
      if (hover !== null) void enter(hover)
      else if (jumpTarget !== null) void goto(jumpTarget)
      else pick()
    }
  }

  function onPaste(e: ClipboardEvent): void {
    if (!open || editingPath) return
    const text = (e.clipboardData?.getData('text') ?? '').trim()
    if (!/^(\/|~\/)/.test(text)) return
    const active = document.activeElement
    const inFilter = active instanceof HTMLElement && active.matches('[data-dir-picker-filter]')
    if (inFilter && filter !== '') return
    e.preventDefault()
    if (inFilter) filter = ''
    void goto(text)
  }
</script>

<svelte:window onkeydown={onKeydown} onpaste={onPaste} />

<Modal
  {open}
  size="wide"
  fillBody
  title={$t('dirs.title')}
  subtitle={$t('dirs.subtitle')}
  closeLabel={$t('common.close')}
  onclose={() => (open = false)}
>
  <!--
    ★ 高度恒定（不要 max-height）：内容怎么变都不跳，变化只发生在列表内部滚动。
      `.modal-body.fill-body` 是 flex 列容器，所以这里 `flex: 1` 吃满剩余高度。
  -->
  <div class="picker">
    <!--
      ★ 2026-12 第四轮（使用者："放顶上不好看，还是放左侧好"—<200b>—位置**回到左侧栏**）。

      第一版放左边时被说"大量空余位置"，但那不是"在左边"的错：当时它是一根**只有 7 项、
      撑满一整列的白柱子**。这次三条一起改：
        ① 这一列有**自己的底**（`--panel` + 边框 + 圆角）——它是一条轨道，不是留白；
        ② 分两组（位置 / 上次用过），**上次用过贴底**：两头都有东西，中间的空是呼吸不是缺内容；
        ③ 宽度与高度都还给列表：浮层 74rem、列表自动折列。
    -->
    <aside class="places" data-dir-picker-places>
      <p class="group-label">{$t('dirs.places')}</p>
      {#each listing?.places ?? [] as place (place.key)}
        <button
          type="button"
          class="nav-item"
          class:active={listing?.path === place.path}
          title={place.path}
          data-dir-place={place.key}
          onclick={() => void goto(place.path)}
        >
          <span class="ellipsis">{PLACE_GLYPH[place.key]}　{$t(PLACE_LABEL[place.key])}</span>
        </button>
      {/each}
      {#if recent.length > 0}
        <p class="group-label bottom">{$t('dirs.lastUsed')}</p>
        {#each recent as path (path)}
          <button
            type="button"
            class="nav-item"
            class:active={listing?.path === path}
            title={path}
            data-dir-recent
            onclick={() => void goto(path)}
          >
            <span class="ellipsis">🕘　{showPath(path)}</span>
          </button>
        {/each}
      {/if}
    </aside>

    <div class="main">
      <div class="trail">
        {#if editingPath}
          <div class="path-edit">
            <input
              class="mono"
              bind:value={pathDraft}
              aria-label={$t('dirs.pathLabel')}
              data-dir-picker-path-input
              autocomplete="off"
              spellcheck="false"
            />
            <button type="button" class="btn btn--ghost" onclick={() => void commitPath()}
              >{$t('dirs.go')}</button
            >
          </div>
        {:else if listing !== null}
          <nav class="crumbs" aria-label={$t('dirs.pathLabel')}>
            {#each crumbs(listing.path) as crumb, i (crumb.path)}
              {#if i > 0}<span class="crumb-sep" aria-hidden="true">/</span>{/if}
              <button
                type="button"
                class="crumb ellipsis"
                class:last={i === crumbs(listing.path).length - 1}
                title={i === crumbs(listing.path).length - 1 ? $t('dirs.editPath') : crumb.path}
                data-dir-crumb={crumb.path}
                onclick={() => {
                  const here = listing
                  if (here === null) return
                  if (i === crumbs(here.path).length - 1) {
                    pathDraft = here.path
                    editingPath = true
                  } else {
                    void goto(crumb.path)
                  }
                }}>{crumb.label}</button
              >
            {/each}
          </nav>
        {/if}
        <!-- 搜索框兼作跳转：打 /… 或 ~/… 时列表顶上会出现「跳到 …」 -->
        <input
          class="search"
          bind:value={filter}
          placeholder={$t('dirs.searchPlaceholder')}
          aria-label={$t('dirs.searchPlaceholder')}
          data-dir-picker-filter
          autocomplete="off"
          spellcheck="false"
        />
      </div>

      {#if error !== ''}
        <p class="notice bad inline" data-dir-picker-error>{error}</p>
      {/if}

      <div class="list" data-dir-picker-list>
        {#if jumpTarget !== null}
          <button
            type="button"
            class="row jump"
            class:hovered={hover === null}
            data-dir-jump
            onclick={() => void goto(jumpTarget)}
          >
            <span class="glyph" aria-hidden="true">⏎</span>
            <span class="name mono ellipsis">{$t('dirs.jumpTo', { path: showPath(jumpTarget) })}</span>
          </button>
        {/if}
        {#each shown as dir (dir.path)}
          <button
            type="button"
            class="row"
            class:hovered={hover === dir.name}
            title={dir.path}
            data-dir-entry="dir"
            onclick={() => void enter(dir.name)}
          >
            <span class="glyph" aria-hidden="true">▸</span>
            <span class="name ellipsis">{dir.name}</span>
            {#if dir.git}<span class="tag repo">{$t('dirs.repoTag')}</span>{/if}
            {#if dir.count !== null}<span class="tail">{$t('dirs.entries', { n: String(dir.count) })}</span>{/if}
          </button>
        {:else}
          {#if !busy && jumpTarget === null}
            <p class="hint empty" data-dir-picker-empty>
              {filter.trim() === '' ? $t('dirs.emptyDirs') : $t('dirs.emptyMatch', { q: filter.trim() })}
            </p>
          {/if}
        {/each}
      </div>

      <div class="bot">
        {#if busy}<span class="hint-ish">{$t('dirs.loading')}</span>{/if}
        {#if listing?.truncated}
          <span class="hint-ish" data-dir-picker-truncated
            >{$t('dirs.truncated', { n: String(listing.entries.length) })}</span
          >
        {/if}
      </div>
    </div>
  </div>

  <svelte:fragment slot="foot">
    <code class="mono note ellipsis" data-dir-picker-current>{listing?.path ?? ''}</code>
    <button type="button" class="btn btn--ghost" onclick={() => (open = false)}
      >{$t('common.cancel')}</button
    >
    <button
      type="button"
      class="btn btn--primary"
      data-dir-picker-pick
      disabled={listing === null || busy}
      onclick={pick}>{$t('dirs.pick')}</button
    >
  </svelte:fragment>
</Modal>

<style>
  /*
   * 高度恒定（不是 max-height）：列表内部滚，其余部分不参与伸缩。
   * ⚠️ 这是使用者明确要求的一条（"对话框不要高度动态变化"）——旧设计里地址行、新建行、
   *   文件展开每一样都会让框长高/变矮，底栏按钮跟着跳，人正要点的时候按钮会跑。
   */
  .picker {
    flex: 1 1 auto;
    min-height: 0;
    /*
     * 高度**钉死**（不是 max-height）：内容怎么变都不跳，变化只发生在列表内部滚动。
     * 用过的三档都记在这里，免得下次又来回调：
     *   · `min(56vh, 28rem)`：被说"大量空余位置"——但那一版的病灶是**左栏做成了白柱子**，
     *     不是框高；
     *   · `min(48vh, 24rem)`：缩了之后被说"宽度高度也不够"（只把空白一起缩小了）；
     *   · 现在 `min(62vh, 34rem)`：侧栏有底、列表自动折列，多出来的高度都给列表。
     */
    height: min(62vh, 34rem);
    display: flex;
    gap: var(--sp-3);
  }
  /*
   * 侧栏：**有自己的一条底**（`--panel` + 边框 + 圆角）。
   * 这是"看起来空"与"看起来是一条轨道"的分界——同样的留白，有底读起来是"区域"，
   * 没底读起来是"缺内容"。
   */
  .places {
    flex: 0 0 11.5rem;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--panel);
    overflow-y: auto;
  }
  .group-label {
    margin: var(--sp-1) var(--sp-1) 2px;
    font-size: var(--fs-2xs);
    color: var(--text-faint);
  }
  /* 末组贴底：两头都有东西，中间的空就是"呼吸"而不是"缺内容" */
  .group-label.bottom {
    margin-top: auto;
  }
  /* 侧栏里那几项复用全局 `.nav-item`（结构性控件），只把它压窄一档 */
  .places .nav-item {
    padding: var(--sp-1) var(--sp-2);
    font-size: var(--fs-sm);
  }
  .main {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  /* 面包屑与搜索同一行：面包屑吃剩余宽度，搜索固定一档 —— 少一行、也更紧凑 */
  .trail {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: var(--ctl-h);
  }
  .trail .crumbs {
    flex: 1 1 auto;
  }
  .trail .path-edit {
    flex: 1 1 auto;
  }
  .trail .search {
    flex: 0 0 15rem;
    min-width: 8rem;
  }
  .path-edit {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
    min-height: var(--ctl-h);
  }
  .path-edit input {
    flex: 1 1 auto;
    min-width: 0;
  }
  .path-edit > button {
    flex: 0 0 auto;
    white-space: nowrap;
  }
  .search-row {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  .search-row input {
    flex: 1 1 auto;
    min-width: 0;
  }
  .hint-ish {
    flex: 0 0 auto;
    font-size: var(--fs-xs);
    color: var(--text-faint);
    white-space: nowrap;
  }
  /* 列表自己滚：这是"框高恒定"的落点——内容再多也只在里面滚 */
  /**
   * 列表：**自动折列的网格**（`auto-fill` + 最小 18rem）。
   *
   * 为什么不是一列：浮层是 74rem 宽时，一列的行右手边会空一大片（使用者："大量空余位置"）。
   * 目录项本来就短（`Desktop`、`node_modules`），两列正好，窄屏自动退成一列。
   */
  .list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
    align-content: start;
    gap: 1px var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: var(--sp-1);
  }
  .row {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    padding: 4px var(--sp-2);
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 0;
  }
  .row:hover {
    background: var(--surface-hover);
  }
  .row.hovered {
    background: var(--surface-2);
    outline: 1px solid var(--accent-dim);
  }
  .row .glyph {
    flex: 0 0 auto;
    width: 0.9rem;
    color: var(--text-faint);
  }
  .row .name {
    min-width: 0;
  }
  .row .tag {
    flex: 0 0 auto;
    font-size: var(--fs-2xs);
    color: var(--text-faint);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    padding: 0 0.35rem;
  }
  .row .tag.repo {
    color: var(--good);
    border-color: var(--good);
  }
  /* 条目数跟在名字后面，**不用 `margin-left: auto` 推到最右**：推过去会在行中间留一大片
     空白（使用者："不好看，大量空余位置"）。清单里每行都是"名字 + 标记 + 数字"，靠左读。 */
  .row .tail {
    flex: 0 0 auto;
    font-size: var(--fs-2xs);
    color: var(--text-faint);
  }
  .row.jump {
    color: var(--accent);
    border-bottom: 1px solid var(--line);
  }
  .row.jump .glyph {
    color: var(--accent);
  }
  .empty {
    margin: var(--sp-2);
  }
  .bot {
    flex: 0 0 auto;
    display: flex;
    gap: var(--sp-2);
    align-items: center;
    min-height: var(--ctl-h);
    font-size: var(--fs-xs);
    color: var(--text-faint);
  }
  .note {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }
  .inline {
    margin: 0;
  }
</style>
