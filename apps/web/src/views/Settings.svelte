<script lang="ts">
  /**
   * 设置页（2026-11，使用者立项：侧栏加「设置」、从右侧抽屉改为**主窗口视图**）。
   *
   * 内容从 `components/SettingsDrawer.svelte` 整块搬来（主题 / Markdown HTML /
   * 语言 / 默认运行时 / 成本+审计导出 / 远端能力：登录·注册·同步）。原抽屉
   * 组件删除——设置与登录都在这页，顶栏三个按钮（齿轮/账户/登录）跳这里。
   *
   * ⚠️ 远端能力区保持原来的容错：远端挂了只让那一段显示提示，成本与审计
   *    导出照常工作。
   */
  import { onDestroy, onMount, tick } from 'svelte'
  import { getRemoteUrl, setRemoteUrl } from '../lib/remote.ts'
  import {
    doLogin,
    doLogout,
    doRegister,
    refreshRemote,
    remoteAccount,
    remoteCatalog,
    remoteError,
    remoteLoggedIn,
    remoteUrlValue,
  } from '../lib/remote-store.ts'
  import { identity, syncStatus } from '../lib/stores.ts'
  import { readSyncSettings, writeReportingEnabled } from '../lib/sync.ts'
  import { remote } from '../lib/remote.ts'
  import { go, showToast } from '../lib/view.ts'
  import { focusIntent, setFocusIntent, takeFocusIntent } from '../lib/focus-intent.ts'
  import {
    clearSignInReturn,
    peekSignInReturn,
    takeSignInReturn,
  } from '../lib/sign-in-return.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { LOCALES, LOCALE_LABEL, isLocale, type Locale, type WebTextId } from '@agentdeck/i18n'
  import { locale, setLocale, t, tx } from '../lib/i18n.ts'
  import { setThemePref, themePref, type ThemePref } from '@agentdeck/ui'
  import { palettePref, setPalettePref, type PalettePref } from '@agentdeck/ui'
  import { markdownHtmlMode, setMarkdownHtmlMode } from '../lib/markdown-html.ts'
  import {
    LIST_PANES,
    paneWidth,
    resetAllPaneWidths,
    resetPaneWidth,
  } from '../lib/pane-resize.ts'
  import type { MarkdownHtmlMode } from '../lib/markdown.ts'
  import { humanSize } from '../lib/workdir-view.ts'
  import {
    compactLogs as compactLogStorage,
    deleteWorkDirOrphans,
    loadMaintenanceStorage,
    loadWorkDirOrphans,
    pruneOrphanStreams,
    type LogStorage,
    type WorkDirOrphanScan,
  } from '../lib/maintenance.ts'
  import { setDefaultRuntime, setTriggerConcurrency } from '../lib/workspace.ts'
  import FileOpenPolicySettings from '../components/FileOpenPolicySettings.svelte'

  /** 设定页要列出的 runtime（身份接口给的那份清单） */
  $: runtimeOptions = $identity?.runtimes.map((r) => r.key) ?? []
  /**
   * **启动时侦测到的**那个（探测有结论、且是当前那条）。
   * 拿不到就退化成 `$identity?.currentRuntime`——界面上宁可说"未知"，
   * 也不要显示一个猜的值。
   */
  $: detectedRuntime = $identity?.currentRuntime ?? '?'

  async function saveTriggerConcurrency(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const result = await setTriggerConcurrency(Number(input.value))
    if (!result.ok) {
      showToast(result.error)
      input.value = String($identity?.triggerMaxConcurrentRuns ?? 3)
      return
    }
    input.value = String(result.value)
    if (result.warning !== null) showToast(result.warning)
  }

  const THEME_CHOICES = [
    { value: 'light', labelId: 'settings.themeLight' },
    { value: 'dark', labelId: 'settings.themeDark' },
    { value: 'system', labelId: 'settings.themeSystem' },
  ] as const satisfies ReadonlyArray<{ value: ThemePref; labelId: string }>

  /**
   * 配色预设（D495）：与主题正交——主题管亮/暗，配色管"这一套颜色长什么样"。
   * 顺序 = `PALETTE_IDS`（从"现在这套"到"最有个性"），与 `app.css` 里那几块同序。
   */
  const PALETTE_CHOICES = [
    { value: 'classic', labelId: 'settings.paletteClassic' },
    { value: 'converge', labelId: 'settings.paletteConverge' },
    { value: 'warm', labelId: 'settings.paletteWarm' },
    { value: 'indigo', labelId: 'settings.paletteIndigo' },
  ] as const satisfies ReadonlyArray<{ value: PalettePref; labelId: string }>

  /** 上报开关的两档（D306）：与同页另两处 `.theme-picker` 同形 */
  const REPORTING_CHOICES = [
    { value: true, labelId: 'settings.reportingOn' },
    { value: false, labelId: 'settings.reportingOff' },
  ] as const satisfies ReadonlyArray<{ value: boolean; labelId: WebTextId }>

  const MARKDOWN_HTML_CHOICES = [
    { value: 'off', labelId: 'settings.markdownHtmlOff' },
    { value: 'allowlist', labelId: 'settings.markdownHtmlAllowlist' },
    { value: 'raw', labelId: 'settings.markdownHtmlRaw' },
  ] as const satisfies ReadonlyArray<{ value: MarkdownHtmlMode; labelId: string }>

  type SettingsSection = 'appearance' | 'runtime' | 'data' | 'account'
  const SETTINGS_NAV = [
    { id: 'appearance', target: 'settings-general', labelId: 'settings.navAppearance' },
    { id: 'runtime', target: 'settings-runtime', labelId: 'settings.navRuntime' },
    { id: 'data', target: 'settings-workdirs', labelId: 'settings.navData' },
    { id: 'account', target: 'settings-remote', labelId: 'settings.navAccount' },
  ] as const satisfies ReadonlyArray<{ id: SettingsSection; target: string; labelId: WebTextId }>

  let activeSettingsSection: SettingsSection = 'appearance'

  async function focusSettingsSection(section: string): Promise<void> {
    const entry = SETTINGS_NAV.find((candidate) => candidate.id === section)
    if (entry === undefined) return
    activeSettingsSection = entry.id
    await tick()
    document.getElementById(entry.target)?.scrollIntoView({ block: 'start' })
  }

  async function consumeSettingsFocus(): Promise<void> {
    const section = takeFocusIntent('settings')
    if (section !== null) await focusSettingsSection(section)
  }

  $: if ($focusIntent?.page === 'settings') void consumeSettingsFocus()


  /*
   * **日志占用 + 压缩**（D227，2026-11 使用者："设置页按钮 + CLI 子命令，都做吧"）。
   *
   * 为什么在「成本」这张卡里：它们是同一类东西——"这台机器在为什么花钱/占地"。
   * 两个数字都来自接口（`/api/maintenance/storage` 与 `POST /api/maintenance/compact`），
   * 界面自己不猜大小：**压完必须重新拉一次**（写动作成功后界面要跟着数据走）。
   */
  let logStorage: LogStorage | null = null
  let logStorageLoading = true
  let logStorageError = ''
  let storageActionError: { action: 'compact' | 'prune'; message: string } | null = null
  let compacting = false
  let pruningStreams = false

  function errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err)
  }

  async function loadLogStorage(): Promise<void> {
    logStorageLoading = true
    logStorageError = ''
    storageActionError = null
    try {
      logStorage = await loadMaintenanceStorage()
    } catch (err) {
      logStorage = null
      logStorageError = errorText(err)
    } finally {
      logStorageLoading = false
    }
  }

  /**
   * ★★ D379：**清掉孤儿消息流**（只回收字节）。
   *
   * 为什么单列一个按钮、而不并进「压缩」：压缩是"把追加日志折成快照"（不丢日志语义），
   * 这一步是"删掉 run 记录都已经不在了的那些消息流文件"。两件事的后果不同，
   * 人该能分别按。删完**立刻重新拉 storage**（写动作成功后界面跟着数据走）。
   */
  async function pruneStreams(): Promise<void> {
    pruningStreams = true
    storageActionError = null
    try {
      const result = await pruneOrphanStreams()
      if (!result.ok) throw new Error(result.error)
      const out = result.value.result
      if (result.value.refreshed !== null) logStorage = result.value.refreshed
      const message =
        out.files === 0
          ? tx('settings.pruneStreamsNothing')
          : tx('settings.pruneStreamsDone', {
              count: out.files,
              size: humanSize(out.bytes),
            })
      showToast(result.warning === null ? message : `${message}；${result.warning}`)
    } catch (err) {
      storageActionError = { action: 'prune', message: errorText(err) }
    } finally {
      pruningStreams = false
    }
  }

  async function compactLogs(): Promise<void> {
    compacting = true
    storageActionError = null
    try {
      const result = await compactLogStorage()
      if (!result.ok) throw new Error(result.error)
      const out = result.value.result
      if (result.value.refreshed !== null) logStorage = result.value.refreshed
      const message =
        out.compacted.length === 0
          ? tx('settings.compactNothing')
          : tx('settings.compacted', { size: humanSize(out.freed) })
      showToast(result.warning === null ? message : `${message}；${result.warning}`)
    } catch (err) {
      storageActionError = { action: 'compact', message: errorText(err) }
    } finally {
      compacting = false
    }
  }

  /*
   * **工作目录清理**（D373）。
   *
   * 删对话 / 删任务不动工作目录（那间屋里是 agent 写出来的产出）。代价是磁盘上
   * 会攒下没有入口的 `chat-…` / `issue-…`（D496 之前是 `-<id>`，之后是 `-<创建时间>`）。
   * 这里只做两件事：如实列出
   * "对应记录已经删了"的目录 + 它多大，以及把使用者勾中的删掉。
   *
   * ★ 删是递归的 ⇒ 走平台自己的确认框（带数量与总大小），不静默执行；
   * ★ 删完**立刻重拉**清单（CLAUDE.md 硬约束 10：写动作成功后界面跟着数据走）；
   * ★ 被拒的那些（服务端每道闸都可能拒）连原因一起显示，不静默吞。
   */
  let orphanScan: WorkDirOrphanScan | null = null
  let orphanScanLoading = true
  let orphanScanError = ''
  let orphanPicked: string[] = []
  let orphanRefused: Array<{ name: string; why: string }> = []
  let orphanActionError = ''
  let cleaningWorkdirs = false

  async function loadOrphans(): Promise<void> {
    orphanScanLoading = true
    orphanScanError = ''
    orphanActionError = ''
    try {
      orphanScan = await loadWorkDirOrphans()
      // 已经不在清单里的勾选要丢掉，否则删完之后旧的勾还挂着
      const names = new Set(orphanScan.items.map((i) => i.name))
      orphanPicked = orphanPicked.filter((n) => names.has(n))
    } catch (err) {
      orphanScan = null
      orphanScanError = errorText(err)
    } finally {
      orphanScanLoading = false
    }
  }

  function toggleOrphan(name: string): void {
    orphanPicked = orphanPicked.includes(name)
      ? orphanPicked.filter((n) => n !== name)
      : [...orphanPicked, name]
  }

  function toggleAllOrphans(): void {
    if (!orphanScan) return
    orphanPicked =
      orphanPicked.length === orphanScan.items.length ? [] : orphanScan.items.map((i) => i.name)
  }

  async function cleanOrphans(): Promise<void> {
    if (!orphanScan || orphanPicked.length === 0) return
    const pickedBytes = orphanScan.items
      .filter((i) => orphanPicked.includes(i.name))
      .reduce((sum, i) => sum + i.bytes, 0)
    const ok = await askConfirm({
      title: $t('settings.workdirClean'),
      message: $t('settings.workdirConfirm', {
        count: orphanPicked.length,
        size: humanSize(pickedBytes),
      }),
      confirmLabel: $t('settings.workdirClean'),
      danger: true,
    })
    if (!ok) return
    cleaningWorkdirs = true
    orphanRefused = []
    orphanActionError = ''
    try {
      const result = await deleteWorkDirOrphans(orphanPicked)
      if (!result.ok) throw new Error(result.error)
      const out = result.value.result
      orphanPicked = []
      orphanRefused = out.refused
      if (result.value.refreshed !== null) {
        orphanScan = result.value.refreshed
        const names = new Set(orphanScan.items.map((item) => item.name))
        orphanPicked = orphanPicked.filter((name) => names.has(name))
      }
      const messages: string[] = []
      if (out.deleted.length > 0) {
        messages.push(
          tx('settings.workdirCleaned', {
            count: out.deleted.length,
            size: humanSize(out.freedBytes),
          }),
        )
      }
      if (result.warning !== null) messages.push(result.warning)
      if (messages.length > 0) showToast(messages.join('；'))
    } catch (err) {
      orphanActionError = errorText(err)
    } finally {
      cleaningWorkdirs = false
    }
  }

  let email = ''
  let password = ''

  /**
   * ★ D176：布局那一节的行——**全部可拖的位置** + 它现在存下来的宽度。
   * 位置清单只在一处（`lib/pane-resize.ts` 的 `LIST_PANES`，那边有判据盯着与视图
   * 模板里的 `data-list-key` 一致），这里不另抄一份。
   * `width === null` 就是"没拖过 = 默认"，这一行是**读存档**得来的，不是猜的。
   */
  type LayoutRow = { name: string; labelId: WebTextId }
  /*
   * ⚠️ D333：这里原来还多一行 `ARTIFACT_PANE`（沉淀页产物栏）。那一页退场 ⇒ 设置页不再
   *   列它——列一条"拖不动的位置"正是这个仓库最忌讳的死界面。老键仍然会被读取并迁移
   *   （`legacyFor('artifact')`），只是没人再从这一页改它。
   */
  const LAYOUT_ROWS: readonly LayoutRow[] = [...LIST_PANES]
  function layoutRows(): Array<LayoutRow & { width: number | null }> {
    return LAYOUT_ROWS.map((row) => ({ ...row, width: paneWidth(row.name) }))
  }
  let layout = layoutRows()

  function resetLayout(name: string): void {
    resetPaneWidth(name)
    layout = layoutRows()
    showToast(tx('settings.layoutResetDone'))
  }

  function resetAllLayout(): void {
    resetAllPaneWidths()
    layout = layoutRows()
    showToast(tx('settings.layoutResetDone'))
  }

  onMount(async () => {
    if (peekSignInReturn() === 'install-remote') {
      activeSettingsSection = 'account'
      requestAnimationFrame(() => {
        document.querySelector('[data-set-remote]')?.scrollIntoView({ block: 'start' })
        document.querySelector<HTMLInputElement>('#set-email')?.focus()
      })
    }
    await loadLogStorage()
    await loadOrphans()
    await refreshRemote()
    await loadReporting()
  })

  onDestroy(() => clearSignInReturn())

  async function submitLogin(register: boolean): Promise<void> {
    try {
      if (register) await doRegister(email, password)
      else await doLogin(email, password)
      password = ''
      showToast(register ? tx('settings.registeredAndSignedIn') : tx('settings.signedIn'))
      // 刚登录：上报开关那一格的值只有现在才读得到
      await loadReporting()
      const returnTo = takeSignInReturn()
      if (returnTo === 'install-remote') {
        setFocusIntent('install', 'remote')
        go('install')
      }
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveRemoteUrl(): Promise<void> {
    setRemoteUrl($remoteUrlValue.trim())
    await refreshRemote()
  }

  /*
   * 上报开关（D306）。
   *
   * 权威那份在**远端**（账号设定里的 `reportingEnabled`），所以这里不存"本地设定"：
   * 每次都去远端读、写完之后**回读**（`writeReportingEnabled` 的注释里写了为什么）。
   * `reportingValue === null` = 还不知道（未登录 / 读取失败 / 正在读）——
   * 这时两档都**不选中**，宁可显示"不知道"，也不猜一个值出来。
   */
  let reportingValue: boolean | null = null
  let reportingBusy = false

  async function loadReporting(): Promise<void> {
    if (!$remoteLoggedIn) {
      reportingValue = null
      return
    }
    reportingBusy = true
    try {
      reportingValue = readSyncSettings(await remote.settings()).reportingEnabled
    } catch (err) {
      // 远端挂了只让这一格显示"不知道"，错误留给卡片头上那条（与登录失败同一个去处）
      reportingValue = null
      remoteError.set(err instanceof Error ? err.message : String(err))
    } finally {
      reportingBusy = false
    }
  }

  async function chooseReporting(enabled: boolean): Promise<void> {
    if (reportingBusy) return
    reportingBusy = true
    try {
      reportingValue = await writeReportingEnabled(remote, enabled)
      // ★ 写完之后界面跟着数据走：那一行「上报已关闭」不用等到下一个同步周期才出现
      //   （"改完了界面没变"会被当成没生效——这一条已经踩过三次，见 CLAUDE.md 硬约束 10）
      syncStatus.update((s) => (s ? { ...s, skippedReporting: !reportingValue } : s))
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err))
    } finally {
      reportingBusy = false
    }
  }
</script>

<!--
  ★★ D223（使用者："还有些页面也是第一行写些描述，不符合当前规格"）：这里原来有一段
     页头说明（`.view-intro`：「这一台怎么配：主题、语言、默认运行时……」），整段删除。
     页面第一行就是「通用」这张卡——顶栏页名 + 每张卡的头已经说清这页有什么，
     那段话是把下面卡片名再念一遍。
-->
<div class="card-grid">
  <nav class="settings-nav" aria-label={$t('settings.navLabel')}>
    {#each SETTINGS_NAV as item (item.id)}
      <button
        type="button"
        class="btn btn--ghost btn--sm settings-nav-item"
        class:active={activeSettingsSection === item.id}
        aria-current={activeSettingsSection === item.id ? 'location' : undefined}
        onclick={() => void focusSettingsSection(item.id)}
      >{$t(item.labelId)}</button>
    {/each}
  </nav>
  <!-- ══════════ 通用 ══════════ -->
  <!-- ★ D174：外壳用 `.main-panel`（与三个设置面板同一个壳，见 ui-style.md §2 "主区面板"），
       原来是页面私有的 `.set-card`（边框还误用了填充档 `--surface-2`）。 -->
  <section class="main-panel settings-anchor" id="settings-general" data-set-general>
    <header class="main-panel-head">
      <h2>{$t('settings.general')}</h2>
    </header>
    <div class="main-panel-body">

    <!-- 主题三档：跟随系统 / 手动定死 -->
    <section class="drawer-section">
      <h3>{$t('settings.theme')}</h3>
      <div class="theme-picker" role="radiogroup" aria-label={$t('settings.theme')}>
        {#each THEME_CHOICES as c (c.value)}
          <button
            type="button"
            class:active={$themePref === c.value}
            role="radio"
            aria-checked={$themePref === c.value}
            onclick={() => setThemePref(c.value)}
          >
            {$t(c.labelId)}
          </button>
        {/each}
      </div>
    </section>

    <!-- 配色四档（D495）：主题的下一节——两件事都是"界面长什么样"，挨着放 -->
    <section class="drawer-section">
      <h3>{$t('settings.palette')}</h3>
      <div class="theme-picker" role="radiogroup" aria-label={$t('settings.palette')}>
        {#each PALETTE_CHOICES as c (c.value)}
          <button
            type="button"
            class:active={$palettePref === c.value}
            role="radio"
            aria-checked={$palettePref === c.value}
            onclick={() => setPalettePref(c.value)}
          >
            {$t(c.labelId)}
          </button>
        {/each}
      </div>
    </section>

    <!-- Markdown 里 HTML 的三档（默认关，可开白名单/原始） -->
    <section class="drawer-section">
      <h3>{$t('settings.markdownHtml')}</h3>
      <div class="theme-picker" role="radiogroup" aria-label={$t('settings.markdownHtml')}>
        {#each MARKDOWN_HTML_CHOICES as c (c.value)}
          <button
            type="button"
            class:active={$markdownHtmlMode === c.value}
            role="radio"
            aria-checked={$markdownHtmlMode === c.value}
            onclick={() => setMarkdownHtmlMode(c.value)}
          >
            {$t(c.labelId)}
          </button>
        {/each}
      </div>
      <!-- ⚠️ D428：这里原来有一段 `markdownHtmlHint` 说明三档怎么工作，删；下面那条原始档
           的风险提示留着（它是唯一"删了会踩坑"的一句）。 -->
      {#if $markdownHtmlMode === 'raw'}
        <p class="hint warn">{$t('settings.markdownHtmlRawWarn')}</p>
      {/if}
    </section>

    <!-- 界面语言（唯一入口） -->
    <section class="drawer-section">
      <h3>{$t('settings.language')}</h3>
      <div class="field">
        <label for="set-language">{$t('settings.languageLabel')}</label>
        <select
          id="set-language"
          value={$locale}
          onchange={(e) => {
            const v = (e.currentTarget as HTMLSelectElement).value
            if (isLocale(v)) void setLocale(v as Locale)
          }}
        >
          {#each LOCALES as l (l)}
            <option value={l}>{LOCALE_LABEL[l]}</option>
          {/each}
        </select>
      </div>
    </section>

    <!-- 全局 runtime 默认值（agent 记 'default' 时用它；三级解析） -->
    <section class="drawer-section settings-anchor" id="settings-runtime" data-default-runtime>
      <h3>{$t('settings.defaultRuntime')}</h3>
      <div class="field">
        <label for="set-default-runtime">{$t('settings.defaultRuntimeLabel')}</label>
        <select
          id="set-default-runtime"
          value={$identity?.defaultRuntimeKey ?? ''}
          onchange={(e) => {
            const v = (e.currentTarget as HTMLSelectElement).value
            void setDefaultRuntime(v).then((result) => {
              if (!result.ok) showToast(result.error)
              else if (result.warning !== null) showToast(result.warning)
            })
          }}
        >
          <option value="">{$t('settings.defaultRuntimeAuto', { key: detectedRuntime })}</option>
          {#each runtimeOptions as key (key)}
            <option value={key}>{key}</option>
          {/each}
        </select>
      </div>
    </section>

    <section class="drawer-section" data-trigger-concurrency>
      <h3>{$t('settings.triggerConcurrency')}</h3>
      <div class="field">
        <label for="set-trigger-concurrency">{$t('settings.triggerConcurrencyLabel')}</label>
        <input
          id="set-trigger-concurrency"
          type="number"
          min="1"
          max="100"
          step="1"
          value={$identity?.triggerMaxConcurrentRuns ?? 3}
          onchange={(event) => void saveTriggerConcurrency(event)}
        />
      </div>
    </section>

    <!--
      ★★ D497（使用者："增加版本号管理，并在设置中显示"）：**只读一行**。

      为什么是一行而不是一张卡：设置页的布局判据钉着**五张卡 + 固定顺序 + 只有「远端
      能力」跨行**（`settings.cardSpans` / `settings.cardOrder`），多一张卡就是另一张页。
      而版本号本来也不是"设置项"——它没有可改的东西，放在「通用」卡的最后一行刚好
      （要排查"界面与 daemon 是不是同一版"的人，第一站就是设置页）。

      ⚠️ 三个"版本"别混：这一行是**产品版本**（根 `package.json`）；接口协议版本与
        前端构建产物名在「关于 → 版本与构建」里（那是排障细节，不是日常要看的东西）。
      ⚠️ `commit` 可能为空（整包分发没有 `.git`）⇒ 那一截不画，而不是写"未知"。
    -->
    <section class="drawer-section" data-set-version>
      <h3>{$t('settings.version')}</h3>
      <p class="field-row" data-version-line>
        <code data-version
          >{$identity?.version ? `v${$identity.version}` : $t('settings.versionUnknown')}</code
        >
        {#if $identity?.commit}
          <span class="faint fs-xs" data-version-commit
            >{$t('settings.versionCommit', { commit: $identity.commit })}</span
          >
        {/if}
      </p>
    </section>
    </div>
  </section>

  <!-- ══════════ 布局 ══════════ -->
  <!-- ★ D176（使用者选的那件事）：宽度原来只有"拖过才知道能拖"，拖坏了也没有回去的路。
       这一节把**全部可拖的位置**列出来，并给"恢复默认"（删存档，不是写一个新数字进去）。 -->
  <section class="main-panel" id="settings-layout" data-set-layout>
    <header class="main-panel-head">
      <h2>{$t('settings.layoutHeading')}</h2>
      {#if layout.some((row) => row.width !== null)}
        <button type="button" class="btn btn--ghost btn--sm" onclick={resetAllLayout}
          >{$t('settings.layoutResetAll')}</button
        >
      {/if}
    </header>
    <div class="main-panel-body">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{$t('settings.layoutColWhere')}</th>
              <th>{$t('settings.layoutColWidth')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {#each layout as row (row.name)}
              <tr>
                <td>{$t(row.labelId)}</td>
                <td class="fs-xs faint">
                  {row.width === null ? $t('settings.layoutDefault') : `${row.width}px`}
                </td>
                <td class="layout-action">
                  <button
                    type="button"
                    class="btn btn--ghost btn--sm"
                    disabled={row.width === null}
                    onclick={() => resetLayout(row.name)}>{$t('settings.layoutReset')}</button
                  >
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="hint">{$t('settings.layoutHint')}</p>
    </div>
  </section>

  <!-- ══════════ 日志与导出 ══════════ -->
  <!--
    ★★ D449（使用者："去掉设置中的「成本」页"）：这一卡原来叫「成本」，里面装着四样东西
      （成本报告 / 日志占用+压缩 / 孤儿消息流清理 / 审计导出）。成本报告整段删掉了，
      剩下三样**都只有这一个界面入口**，所以卡片留着、改名为「日志与导出」。
    ⚠️ `/api/costs` 没有变成死接口：`apps/cli` 与 `apps/mcp` 各有一个消费者；
      每次 run 的「用量：输入/输出/成本」那一行也还在 run 明细里。
  -->
  <section class="main-panel" id="settings-logs" data-set-logs>
    <header class="main-panel-head">
      <h2>{$t('settings.logsHeading')}</h2>
    </header>
    <div class="main-panel-body">
    <!--
      ══════════ 日志占用 + 压缩（D227）══════════
      ★ 这张卡现在叫「日志与导出」（D449：成本报告那一段删掉之后，剩下的三样都只有
        这个界面入口）。
      ★ 一行 = 「日志占用 X」+ 一颗次级按钮（`.field-row`：label + 控件 + 按钮的标准行）。
        刻意用 `btn--secondary`：这不是这一页的主操作。
      ★ 压完的反馈走 toast + **重新拉 storage**——两件事都要有，否则"我按了没反应"。
    -->
    {#if logStorage}
      <div class="field-row" data-set-storage>
        <span class="faint fs-xs" data-storage-size
          >{$t('settings.logUsage', {
            data: humanSize(logStorage.treeBytes?.data ?? logStorage.totalBytes),
            logs: humanSize(logStorage.treeBytes?.logs ?? 0),
          })}</span
        >
        <button
          type="button"
          class="btn btn--secondary btn--sm"
          disabled={compacting}
          title={$t('settings.compactHint')}
          onclick={compactLogs}
          >{compacting ? $t('settings.compacting') : $t('settings.compactLogs')}</button
        >
      </div>
      {#if (logStorage.orphanStreams?.files ?? 0) > 0}
        <div class="field-row" data-set-orphan-streams>
          <span class="faint fs-xs" data-orphan-streams-size
            >{$t('settings.orphanStreams', {
              count: logStorage.orphanStreams?.files ?? 0,
              size: humanSize(logStorage.orphanStreams?.bytes ?? 0),
            })}</span
          >
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            disabled={pruningStreams}
            title={$t('settings.pruneStreamsHint')}
            onclick={pruneStreams}
            >{pruningStreams ? $t('settings.pruningStreams') : $t('settings.pruneStreams')}</button
          >
        </div>
      {/if}
      {#if storageActionError}
        <div class="notice bad empty-recovery" data-set-storage-action-error role="alert">
          <span>
            {$t(
              storageActionError.action === 'compact'
                ? 'settings.compactFailed'
                : 'settings.pruneFailed',
              { error: storageActionError.message },
            )}
          </span>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            disabled={compacting || pruningStreams}
            onclick={() => {
              if (storageActionError?.action === 'compact') void compactLogs()
              else if (storageActionError?.action === 'prune') void pruneStreams()
            }}
          >{$t('common.tryAgain')}</button>
        </div>
      {/if}
    {:else if logStorageError}
      <div class="notice bad empty-recovery" data-set-storage-error role="alert">
        <span>{$t('settings.logStorageLoadFailed', { error: logStorageError })}</span>
        <button
          type="button"
          class="btn btn--secondary btn--sm"
          disabled={logStorageLoading}
          onclick={() => void loadLogStorage()}
        >{$t('common.retry')}</button>
      </div>
    {:else if logStorageLoading}
      <div class="skeleton" data-set-storage-loading></div>
    {/if}

    <!-- 审计导出是**下载**，不是页面内渲染——用链接让浏览器走原生下载语义 -->
    <a href="/api/audits/export" download>
      <button type="button" class="btn btn--secondary">{$t('settings.exportAudit')}</button>
    </a>
    <p class="hint">
      {$t('settings.exportHintBefore')}<strong>{$t('settings.exportHintStrong')}</strong>{$t('settings.exportHintAfter')}
    </p>
    </div>
  </section>

  <!-- ══════════ 工作目录 ══════════ -->
  <!--
    ★ D373：删对话 / 删任务**不动工作目录**（那间屋里是 agent 写出来的产出，可能是
      人要的），代价是磁盘上会攒下没有入口的目录——界面不列、日志不写，只有 `ls` 才看得见。
      这张卡把"记录已删、目录还在"的清单如实列出来，删不删由使用者勾：平台不替人删文件。
  -->
  <section class="main-panel settings-anchor" id="settings-workdirs" data-set-workdirs>
    <header class="main-panel-head">
      <h2>{$t('settings.workdirHeading')}</h2>
    </header>
    <div class="main-panel-body">
      {#if orphanScanError}
        <div class="notice bad empty-recovery" data-workdir-error role="alert">
          <span>{$t('settings.workdirLoadFailed', { error: orphanScanError })}</span>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            disabled={orphanScanLoading}
            onclick={() => void loadOrphans()}
          >{$t('common.retry')}</button>
        </div>
      {:else if !orphanScan}
        <div class="skeleton" data-workdir-loading></div>
      {:else if orphanScan.items.length === 0}
        <p class="hint" data-workdir-none>{$t('settings.workdirNone')}</p>
      {:else}
        <p class="hint" data-workdir-total
          >{$t('settings.workdirOrphans', {
            count: orphanScan.items.length,
            size: humanSize(orphanScan.totalBytes),
          })}{orphanScan.truncated ? $t('settings.workdirTruncated') : ''}</p
        >
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label={$t('settings.workdirPickAll')}
                    checked={orphanPicked.length === orphanScan.items.length}
                    onchange={() => toggleAllOrphans()}
                  />
                </th>
                <th>{$t('settings.workdirColDir')}</th>
                <th>{$t('settings.workdirColSize')}</th>
              </tr>
            </thead>
            <tbody>
              {#each orphanScan.items as item (item.name)}
                <tr>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={item.name}
                      checked={orphanPicked.includes(item.name)}
                      onchange={() => toggleOrphan(item.name)}
                    />
                  </td>
                  <td class="mono fs-xs" title={item.path}>{item.name}</td>
                  <td class="fs-xs faint">{humanSize(item.bytes)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <!-- ★ 删除是**这张卡的动作**，不进栏头（设置页栏头只放 ghost 工具动作），也不做底栏 -->
        <div class="field-row">
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            disabled={cleaningWorkdirs || orphanPicked.length === 0}
            onclick={cleanOrphans}
            >{cleaningWorkdirs ? $t('settings.compacting') : $t('settings.workdirClean')}</button
          >
        </div>
        {#if orphanActionError}
          <div class="notice bad empty-recovery" data-workdir-action-error role="alert">
            <span>{$t('settings.workdirCleanFailed', { error: orphanActionError })}</span>
            <button
              type="button"
              class="btn btn--secondary btn--sm"
              disabled={cleaningWorkdirs || orphanPicked.length === 0}
              onclick={() => void cleanOrphans()}
            >{$t('common.tryAgain')}</button>
          </div>
        {/if}
        {#if orphanRefused.length > 0}
          {#each orphanRefused as r (r.name)}
            <p class="hint bad">{$t('settings.workdirRefused', { name: r.name, why: r.why })}</p>
          {/each}
        {/if}
        <p class="hint">{$t('settings.workdirHint')}</p>
      {/if}
    </div>
  </section>

  <!-- ══════════ 文件打开 ══════════ -->
  <section class="main-panel" id="settings-file-open" data-set-file-open>
    <header class="main-panel-head">
      <h2>{$t('settings.fileOpenHeading')}</h2>
    </header>
    <div class="main-panel-body">
      <FileOpenPolicySettings />
    </div>
  </section>

  <!-- ══════════ 远端能力 ══════════ -->
  <section class="main-panel settings-anchor" id="settings-remote" data-set-remote>
    <header class="main-panel-head">
      <h2>{$t('settings.remoteSection')}</h2>
      {#if $remoteError}
        <span class="bad fs-xs">{$remoteError}</span>
      {:else if $remoteCatalog}
        <span class="faint fs-xs">{$t('settings.connected', { url: getRemoteUrl() })}</span>
      {/if}
    </header>
    <div class="main-panel-body">

    {#if !$remoteLoggedIn}
      <p class="hint">
        {$t('settings.remoteProcessBefore')}<strong>{$t('settings.remoteProcessStrong')}</strong>{$t('settings.remoteProcessAfter')}
      </p>
      <form onsubmit={(e) => { e.preventDefault(); void submitLogin(false) }}>
        <div class="field">
          <label for="set-email">{$t('settings.email')}</label>
          <input id="set-email" bind:value={email} type="email" required autocomplete="username" />
        </div>
        <div class="field">
          <label for="set-password">{$t('settings.password')}</label>
          <input id="set-password" bind:value={password} type="password" required autocomplete="current-password" />
        </div>
        <div class="field-row">
          <button type="submit" class="btn btn--primary">{$t('settings.signIn')}</button>
          <button type="button" class="btn btn--secondary" onclick={() => void submitLogin(true)}>{$t('settings.register')}</button>
        </div>
      </form>
      <!-- 保存按钮与地址输入框同排（原抽屉 2026-10 紧凑性） -->
      <div class="field">
        <label for="set-remote-url">{$t('settings.remoteUrl')}</label>
        <div class="field-row">
          <input id="set-remote-url" bind:value={$remoteUrlValue} />
          <button type="button" class="btn btn--secondary" onclick={saveRemoteUrl}>
            {$t('settings.saveUrl')}
          </button>
        </div>
      </div>
    {:else}
      <p>{$t('settings.signedInAs')}<strong>{$remoteAccount?.displayName}</strong> <span class="faint">{$remoteAccount?.email}</span></p>
      <button type="button" class="btn btn--secondary" onclick={doLogout}>{$t('settings.signOut')}</button>
    {/if}

    <h4>{$t('settings.syncHeading')}</h4>
    {#if $syncStatus?.error}
      <div class="notice warn">{$syncStatus.error}</div>
    {:else if $syncStatus}
      <p class="faint fs-xs">
        {$t('settings.syncReported', { count: $syncStatus.reported })}
        {#if $syncStatus.queued > 0}{$t('settings.syncQueued', { count: $syncStatus.queued })}{/if}
        {#if $syncStatus.skippedReporting}{$t('settings.syncReportingOff')}{/if}
      </p>
      {#if $syncStatus.warnings.length > 0}
        <ul class="plain fs-xs">
          {#each $syncStatus.warnings as w}
            <li><code>{w.plugin}</code>：<span class="bad">{w.reason}</span></li>
          {/each}
        </ul>
      {/if}
    {/if}
    <p class="hint">
      <strong>{$t('settings.reportingStrong1')}</strong>{$t('settings.reportingAfter1')}<strong>{$t('settings.reportingStrong2')}</strong>{$t('settings.reportingMid1')}<strong>{$t('settings.reportingStrong3')}</strong>{$t('settings.reportingMid2')}<strong>{$t('settings.reportingStrong4')}</strong>{$t('settings.reportingMid3')}<br />
      {$t('settings.reportingAfter2')}<strong>{$t('settings.reportingStrong5')}</strong>{$t('settings.reportingEnd')}
    </p>
    <!--
      ★ D306：关闭上报的入口（原来**没有界面**——只能手写 curl 去 PUT 远端设定，
         而文档一直写着"可以关"）。
      ★ 只在登录后出现：这份设定存在**远端账号**上，没登录就没有可写的对象。
      ★ 用 `.theme-picker`（同页「主题」「Markdown HTML」那两处同一个控件族）：
         两档 boolean 的选择在这个页面上一直是这个形状，别再新造一种。
    -->
    {#if $remoteLoggedIn}
      <div class="theme-picker" role="radiogroup" aria-label={$t('settings.reportingHeading')} data-reporting>
        {#each REPORTING_CHOICES as c (c.value)}
          <button
            type="button"
            class:active={reportingValue === c.value}
            role="radio"
            aria-checked={reportingValue === c.value}
            disabled={reportingBusy}
            onclick={() => void chooseReporting(c.value)}
          >
            {$t(c.labelId)}
          </button>
        {/each}
      </div>
    {/if}
    </div>
  </section>
</div>

<style>
  /* 设置页布局（页面专属；控件样式在 app.css，见 ui-style.md §2）。
     ★ 2026-11（使用者拍板"分左右 2 列"）：固定两列。
     ★★ D451（使用者："整个设置的布局你重新调整一下"）：原来排成
        「通用 | 日志与导出」/「工作目录 |（空）」/「布局」（跨满整行）/「远端能力」（跨满整行）。
        那个**空右半**是"布局跨满行"造成的，而布局只是一张三列小表；`.card-grid` 又是
        `align-items: start`（卡片各按自己的内容高、不互相拉平），所以**高矮相近的两张该配一对**：
      · 第一行 通用 | 布局        —— 都在说"这台机器怎么表现"，都是短卡；
      · 第二行 日志与导出 | 工作目录 —— 都在说"盘上攒下的东西怎么清"，也相近；
      · 第三行 文件打开（跨满整行） —— 一张规则表，横向空间比高度更紧缺；
      · 第四行 远端能力（跨满整行） —— 唯一的大表单 + 长说明。
     页面只负责**这个摆放**；卡片壳与网格分别来自 `.main-panel` / `.card-grid`（D174 / D179）。 */
  [data-set-remote] {
    grid-column: 1 / -1;
  }
  [data-set-file-open] {
    grid-column: 1 / -1;
  }
  .settings-nav {
    grid-column: 1 / -1;
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    padding: var(--sp-2) 0;
    background: var(--bg);
    border-bottom: 1px solid var(--line);
  }
  .settings-nav-item.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }
  .settings-anchor {
    scroll-margin-top: var(--sp-8);
  }
  /* 最后一列（恢复默认）贴右缘：每行的按钮竖着对齐，不跟着位置名长短跑 */
  .layout-action {
    text-align: right;
  }
</style>
