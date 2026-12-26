<script lang="ts">
  /**
   * 关于页（2026-11，使用者立项）：版本 · 环境 · 边界。
   *
   * 收拢散在各处的诊断信息——侧栏底部状态块（设备名 / CLI 版本 / 环境问题）与
   * 设置抽屉「关于」折叠区（webBuild / protocolVersion）**移到这一页**，加上
   * 文档里才有的存储目录与安全边界——"这一台是怎么搭的"在一页讲完。
   *
   * ⚠️ 数据全部来自 daemon 的 `/api/identity`（界面不猜值）：老 daemon 不带
   *    `nodeVersion` / `workDir` 等新键 ⇒ 对应行隐藏（见 `api.ts` 的注释）。
   *   安全边界是静态产品文案（提炼自根 README「安全边界」，原文是必读）。
   */
  import { onDestroy, onMount } from 'svelte'
  import { identity, loadIdentity, syncStatus } from '../lib/stores.ts'
  import { t, tx } from '../lib/i18n.ts'
  import type { RuntimeView } from '../lib/api.ts'
  import {
    APP_UPGRADE_CAPABILITY,
    createAppUpdateCommands,
    formatByteCount,
    readIdentityVersion,
    updateProgressPercent,
    waitForRestartedVersion,
    type AppUpdateState,
  } from '../lib/app-update.ts'
  import { errorMessage } from '../lib/command.ts'
  import { fetchDataBackup } from '../lib/data-backup.ts'
  import { revealPath } from '../lib/file-actions.ts'
  import { setFocusIntent } from '../lib/focus-intent.ts'
  import { go, showToast } from '../lib/view.ts'
  import {
    SYSTEM_HEALTH_CAPABILITY,
    fetchSystemHealth,
    type HealthStatus,
    type SystemHealthReport,
  } from '../lib/system-health.ts'
  import GuideReader from '../components/GuideReader.svelte'

  onMount(() => {
    void loadIdentity()
  })

  /** CLI 一行：命令 + 版本 + 可用性徽标（罗列侦测到的，不强调"当前"）。 */
  function cliLine(rt: RuntimeView): { cmd: string; version: string | null; state: string; ok: boolean } {
    if (rt.available) {
      return {
        cmd: rt.command,
        version: rt.cliVersion,
        state: tx('about.cliAvailable'),
        ok: true,
      }
    }
    return { cmd: rt.command, version: null, state: tx('about.cliMissing'), ok: false }
  }

  function localeName(locale?: string): string {
    return locale === 'en' ? tx('about.localeEn') : tx('about.localeZh')
  }

  /** 诊断区默认折叠（排查"两边都不报错"的版本错位才看）。 */
  let diagnosticsOpen = false
  /**
   * ★★ D494：使用指南阅读器开着没有。
   *
   * 正文住在 `docs/guide/*.md`（单一来源），这一行只是**索引**——点开才去取那一篇。
   */
  let guideOpen = false

  const appUpdate = createAppUpdateCommands()
  let updateState: AppUpdateState | null = null
  let updateLoading = false
  let updateBusy = false
  let updateError = ''
  let updateCapable = false
  let updateBootstrapped = false
  let localUpdateOpen = false
  let localPackagePath = ''
  let disposed = false
  let backupBusy = false
  let backupStatus = ''
  let backupError = ''
  let health: SystemHealthReport | null = null
  let healthLoading = false
  let healthError = ''
  let healthBootstrapped = false
  let healthCopied: '' | 'copied' | 'failed' = ''
  let copiedDirectory = ''

  onDestroy(() => {
    disposed = true
  })

  $: updateCapable = $identity?.capabilities?.includes(APP_UPGRADE_CAPABILITY) === true
  $: backupCapable = $identity?.capabilities?.includes('data-backup') === true
  $: healthCapable = $identity?.capabilities?.includes(SYSTEM_HEALTH_CAPABILITY) === true
  $: if (updateCapable && !updateBootstrapped) {
    updateBootstrapped = true
    void loadAppUpdateState()
  }
  $: if (healthCapable && !healthBootstrapped) {
    healthBootstrapped = true
    void refreshHealth()
  }

  function healthStatusLabel(status: HealthStatus): string {
    if (status === 'error') return tx('about.healthStatusError')
    if (status === 'warning') return tx('about.healthStatusWarning')
    return tx('about.healthStatusOk')
  }

  async function refreshHealth(): Promise<void> {
    if (healthLoading) return
    healthLoading = true
    healthError = ''
    healthCopied = ''
    try {
      const next = await fetchSystemHealth()
      if (!disposed) health = next
    } catch (err) {
      if (!disposed) healthError = tx('about.healthLoadFailed', { message: errorMessage(err) })
    } finally {
      if (!disposed) healthLoading = false
    }
  }

  async function copyHealthReport(): Promise<void> {
    if (health === null) return
    try {
      await navigator.clipboard.writeText(health.text)
      healthCopied = 'copied'
    } catch {
      healthCopied = 'failed'
    }
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  function updateSupportMessage(state: AppUpdateState): string {
    if (state.error?.code === 'development') return tx('about.updateUnsupportedDev')
    if (state.error?.code === 'unsupported' || state.error?.code === 'unsafe_layout') {
      return state.error.message || tx('about.updateUnsupported')
    }
    return state.error?.message ?? tx('about.updateUnsupported')
  }

  async function loadAppUpdateState(): Promise<void> {
    updateLoading = true
    updateError = ''
    try {
      const next = await appUpdate.get()
      if (!disposed) updateState = next
    } catch (err) {
      if (!disposed) updateError = tx('about.updateRequestFailed', { message: errorMessage(err) })
    } finally {
      if (!disposed) updateLoading = false
    }
  }

  async function checkForUpdate(): Promise<void> {
    if (updateBusy || updateState === null) return
    const operationToken = updateState.operationToken
    updateBusy = true
    updateError = ''
    updateState = { ...updateState, state: 'checking', progress: null, error: null }
    try {
      const next = await appUpdate.check(operationToken)
      if (!disposed) updateState = next
    } catch (err) {
      if (!disposed) updateError = tx('about.updateRequestFailed', { message: errorMessage(err) })
    } finally {
      if (!disposed) updateBusy = false
    }
  }

  async function downloadBackup(): Promise<void> {
    if (backupBusy) return
    backupBusy = true
    backupStatus = ''
    backupError = ''
    try {
      const downloaded = await fetchDataBackup()
      const url = URL.createObjectURL(downloaded.blob)
      const link = document.createElement('a')
      link.href = url
      link.download = downloaded.filename
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      backupStatus = tx('about.backupDone')
    } catch (err) {
      backupError = tx('about.backupFailed', { message: errorMessage(err) })
    } finally {
      backupBusy = false
    }
  }

  async function copyDirectory(path: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(path)
      copiedDirectory = path
      setTimeout(() => {
        if (copiedDirectory === path) copiedDirectory = ''
      }, 2500)
    } catch {
      showToast(tx('about.copyFailed'))
    }
  }

  async function openDirectory(path: string): Promise<void> {
    try {
      await revealPath(path)
    } catch (err) {
      showToast(errorMessage(err))
    }
  }

  function openSyncSettings(): void {
    setFocusIntent('settings', 'account')
    go('settings')
  }

  async function followInstall(pending: Promise<AppUpdateState>): Promise<AppUpdateState> {
    let settled = false
    const outcome = pending.then(
      (value) => {
        settled = true
        return { ok: true as const, value }
      },
      (error: unknown) => {
        settled = true
        return { ok: false as const, error }
      },
    )
    while (!settled && !disposed) {
      await sleep(350)
      if (settled || disposed) break
      try {
        const polled = await appUpdate.get()
        if (!settled && !disposed) updateState = polled
      } catch {
        // daemon 正在退出时读不到状态是正常现象，由下载请求本身给出最终结果。
      }
    }
    const result = await outcome
    if (!result.ok) throw result.error
    return result.value
  }

  async function waitForRestart(state: AppUpdateState): Promise<void> {
    if (state.latestVersion === null) return
    const result = await waitForRestartedVersion({
      currentVersion: state.currentVersion,
      targetVersion: state.latestVersion,
      readVersion: readIdentityVersion,
    })
    if (disposed) return
    if (result.status === 'updated') {
      await loadIdentity()
      window.location.reload()
      return
    }
    if (result.status === 'restored_old') {
      await loadIdentity()
      updateState = await appUpdate.get().catch(() => updateState)
      updateError = tx('about.updateRestoredOld')
      return
    }
    const refreshed = await appUpdate.get().catch(() => null)
    updateState =
      refreshed !== null && refreshed.state !== 'restarting'
        ? refreshed
        : { ...state, state: 'idle', progress: null }
    updateError = tx('about.updateTimeout')
  }

  async function installUpdate(run: (operationToken: string) => Promise<AppUpdateState>): Promise<void> {
    if (updateBusy || updateState === null || !updateState.supported) return
    const operationToken = updateState.operationToken
    updateBusy = true
    updateError = ''
    try {
      const final = await followInstall(run(operationToken))
      if (disposed) return
      updateState = final
      if (final.state === 'restarting') await waitForRestart(final)
    } catch (err) {
      if (!disposed) updateError = tx('about.updateRequestFailed', { message: errorMessage(err) })
    } finally {
      if (!disposed) updateBusy = false
    }
  }

  async function installLocalPackage(): Promise<void> {
    const path = localPackagePath.trim()
    if (path === '' || !path.toLowerCase().endsWith('.tgz') || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path)) {
      updateError = tx('about.localPackageRequired')
      return
    }
    await installUpdate((operationToken) => appUpdate.installLocal(path, operationToken))
    if (!disposed && updateState?.state === 'restarting') localUpdateOpen = false
  }
</script>

<!--
  ★★ D223（与设置页同一次）：页头说明段（`.view-intro`：「这一版界面在跑什么、它连着
     哪个 daemon、agent 的边界在哪里——都在这页。」）整段删除——第一行就是「应用」这张卡。
-->
{#if !$identity}
  <div class="skeleton"></div>
{:else}
  {@const id = $identity}

  <!-- ★ 2026-11（使用者拍板"关于也改成 2 列"）：六卡流式两列。
       ★ D179：网格与卡片外壳都改用全局的（`.card-grid` + `.main-panel`）——当时"与设置页
       同款"只写在这行注释里：网格在页面里各写了一份逐字相同的 `.ab-grid`/`.set-grid`，
       卡片外壳一个是页面私有的 `.ab-card`（标题 15px、边框还拿填充档 `--surface-2` 当线），
       另一个是全局 `.main-panel`（标题 17px、边框 `--line`）。 -->
  <div class="card-grid">

  <!-- ① 应用 -->
  <section class="main-panel" data-ab-app>
    <header class="main-panel-head">
      <h2>{$t('about.app')}</h2>
    </header>
    <div class="main-panel-body">
      <div class="ab-row"><span class="ab-k">{$t('about.appName')}</span></div>
      <!-- ★ D497：产品版本（根 `package.json`）。老 daemon 不带这个键 ⇒ 整行不画，
           而不是画一个 `vundefined`。 -->
      {#if id.version}
        <div class="ab-row" data-ab-version>
          <span class="ab-k">{$t('about.appVersionLabel')}</span>
          <span class="ab-v"
            ><code>v{id.version}</code>{#if id.commit}
              <span class="faint fs-xs">{tx('settings.versionCommit', { commit: id.commit })}</span>
            {/if}</span
          >
        </div>
      {/if}
      {#if updateCapable}
        <div class="ab-row" data-ab-update>
          <span class="ab-k">{$t('about.update')}</span>
          <div class="ab-v ab-update">
            {#if updateLoading && updateState === null}
              <span class="hint">{$t('about.checking')}</span>
            {:else if updateState && !updateState.supported}
              <span class="ab-update-error" data-ab-update-error>{updateSupportMessage(updateState)}</span>
            {:else if updateState}
              <div class="ab-update-actions">
                {#if updateState.state === 'available'}
                  <span class="badge badge--sm good" data-ab-update-available>
                    {$t('about.updateAvailable', { n: updateState.latestVersion ?? '' })}
                  </span>
                  <button
                    type="button"
                    class="btn btn--primary btn--sm"
                    data-ab-update-install
                    disabled={updateBusy}
                    onclick={() => void installUpdate((token) => appUpdate.install(token))}
                  >{$t('about.installUpdate')}</button>
                  <button
                    type="button"
                    class="btn btn--link"
                    disabled={updateBusy}
                    onclick={() => void checkForUpdate()}
                  >{$t('about.checkAgain')}</button>
                {:else if updateState.state === 'up_to_date'}
                  <span class="badge badge--sm good">{$t('about.upToDate')}</span>
                  <button
                    type="button"
                    class="btn btn--link"
                    disabled={updateBusy}
                    onclick={() => void checkForUpdate()}
                  >{$t('about.checkAgain')}</button>
                {:else if updateState.state === 'checking'}
                  <button type="button" class="btn btn--secondary btn--sm" disabled>
                    {$t('about.checking')}
                  </button>
                {:else if updateState.state === 'downloading'}
                  {@const percent = updateProgressPercent(updateState.progress)}
                  <span class="ab-update-detail" data-ab-update-progress>
                    {#if updateState.progress && percent !== null}
                      {$t('about.downloading', {
                        percent,
                        received: formatByteCount(updateState.progress.received),
                        total: formatByteCount(updateState.progress.total),
                      })}
                    {:else}
                      {$t('about.preparingUpdate')}
                    {/if}
                  </span>
                  <progress class="ab-progress" max="100" value={percent ?? 0}></progress>
                {:else if updateState.state === 'preparing'}
                  <span class="ab-update-detail">{$t('about.preparingUpdate')}</span>
                {:else if updateState.state === 'restarting'}
                  <span class="ab-update-detail" data-ab-update-restarting>
                    {$t('about.restartingUpdate')}
                  </span>
                {:else}
                  <button
                    type="button"
                    class="btn btn--secondary btn--sm"
                    data-ab-update-check
                    disabled={updateBusy}
                    onclick={() => void checkForUpdate()}
                  >{$t(updateState.state === 'error' ? 'about.checkAgain' : 'about.checkUpdate')}</button>
                {/if}
                {#if updateState.supported && !updateBusy && updateState.state !== 'restarting'}
                  <button
                    type="button"
                    class="btn btn--link"
                    data-ab-update-local-toggle
                    onclick={() => (localUpdateOpen = !localUpdateOpen)}
                  >{$t('about.localPackage')}</button>
                {/if}
              </div>

              {#if updateState.state === 'restarting'}
                <span class="ab-update-detail">{$t('about.restartingUpdateHint')}</span>
              {/if}

              {#if localUpdateOpen && updateState.supported && !updateBusy}
                <div class="ab-update-local">
                  <input
                    type="text"
                    aria-label={tx('about.localPackagePath')}
                    placeholder={tx('about.localPackagePlaceholder')}
                    bind:value={localPackagePath}
                  />
                  <button
                    type="button"
                    class="btn btn--secondary btn--sm"
                    disabled={localPackagePath.trim() === ''}
                    onclick={() => void installLocalPackage()}
                  >{$t('about.localPackageInstall')}</button>
                  <button
                    type="button"
                    class="btn btn--link"
                    onclick={() => {
                      localUpdateOpen = false
                      updateError = ''
                    }}
                  >{$t('about.cancel')}</button>
                </div>
              {/if}

              {#if updateState.error}
                <span class="ab-update-error" data-ab-update-error>{updateState.error.message}</span>
              {/if}
              {#if updateError}
                <span class="ab-update-error" data-ab-update-error>{updateError}</span>
              {/if}
            {:else if updateError}
              <span class="ab-update-error" data-ab-update-error>{updateError}</span>
              <button type="button" class="btn btn--link" onclick={() => void loadAppUpdateState()}>
                {$t('about.checkAgain')}
              </button>
            {/if}
          </div>
        </div>
      {/if}
      <div class="ab-row">
        <span class="ab-k">{$t('about.protocolVersion')}</span>
        <span class="ab-v"><code>v{id.protocolVersion ?? tx('about.unknown')}</code></span>
      </div>
      <div class="ab-row">
        <span class="ab-k">{$t('about.device')}</span>
        <span class="ab-v">{id.deviceName} <span class="badge good">{$t('about.currentDevice')}</span></span>
      </div>
      <div class="ab-row">
        <span class="ab-k">{$t('about.locale')}</span>
        <span class="ab-v">{localeName(id.locale)}</span>
      </div>
    </div>
  </section>

  <!-- ② 运行环境：罗列侦测到的 CLI（不强调"当前"） -->
  <section class="main-panel" data-ab-env>
    <header class="main-panel-head">
      <h2>{$t('about.env')}</h2>
    </header>
    <div class="main-panel-body">
      {#if id.runtimes.length > 0}
        <div class="ab-row">
          <span class="ab-k">{$t('about.runtimesLabel')}</span>
          <span class="ab-v">
            {#each id.runtimes as rt (rt.key)}
              <span class="ab-cli">
                {cliLine(rt).cmd}
                {#if cliLine(rt).version}<code>{cliLine(rt).version}</code>{/if}
                <span class:good={cliLine(rt).ok} class:bad={!cliLine(rt).ok} class="badge">
                  {cliLine(rt).state}
                </span>
              </span>
            {/each}
          </span>
        </div>
      {/if}
      {#if id.nodeVersion || id.platform}
        <div class="ab-row">
          <span class="ab-k">{$t('about.nodePlatform')}</span>
          <span class="ab-v">{id.nodeVersion ?? tx('about.unknown')} · {id.platform ?? tx('about.unknown')}</span>
        </div>
      {/if}
      {#if id.git}
        <div class="ab-row" data-ab-git>
          <span class="ab-k">{$t('about.git')}</span>
          <span class="ab-v">
            {#if id.git.available}
              {#if id.git.version}<code>{id.git.version}</code>{/if}
              <span class="badge badge--sm good">{$t('about.gitAvailable')}</span>
            {:else}
              <span class="badge badge--sm bad">{$t('about.gitMissing')}</span>
            {/if}
          </span>
        </div>
      {/if}
      <div class="ab-row">
        <span class="ab-k">{$t('about.envPreflight')}</span>
        <span class="ab-v">
          {#if id.environment && id.environment.issues.length > 0}
            <span class="badge warn">{$t('about.envIssuesCount', { n: id.environment.issues.length })}</span>
          {:else}
            <span class="badge good">{$t('about.envNoIssues')}</span>
          {/if}
        </span>
      </div>
      {#if id.environment && id.environment.issues.length > 0}
        <ul class="ab-issues">
          {#each id.environment.issues as issue (issue.subject)}
            <li class:ab-issue--err={issue.severity === 'error'}>
              <span class="ab-issue-subj">{issue.subject}</span> — {issue.summary}
              {#if issue.action}
                <div class="ab-issue-act">{$t('about.issueAction')}{issue.action}</div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </section>

  <!-- ③ 存储与目录 -->
  <section class="main-panel" data-ab-storage>
    <header class="main-panel-head">
      <h2>{$t('about.storage')}</h2>
    </header>
    <div class="main-panel-body">
      {#if id.workDir}
        <div class="ab-row ab-dir-row">
          <span class="ab-k">{$t('about.workDir')}</span>
          <span class="ab-v ab-dir-value">
            <code>{id.workDir}</code>
            <span class="ab-dir-actions">
              <button type="button" class="btn btn--ghost btn--sm" onclick={() => void copyDirectory(id.workDir!)}>
                {copiedDirectory === id.workDir ? $t('common.copied') : $t('about.copyPath')}
              </button>
              <button type="button" class="btn btn--ghost btn--sm" onclick={() => void openDirectory(id.workDir!)}>
                {$t('about.openFolder')}
              </button>
            </span>
          </span>
        </div>
      {/if}
      {#if id.dataDir}
        <div class="ab-row ab-dir-row">
          <span class="ab-k">{$t('about.dataDir')}</span>
          <span class="ab-v ab-dir-value">
            <code>{id.dataDir}</code>
            <span class="ab-dir-actions">
              <button type="button" class="btn btn--ghost btn--sm" onclick={() => void copyDirectory(id.dataDir!)}>
                {copiedDirectory === id.dataDir ? $t('common.copied') : $t('about.copyPath')}
              </button>
              <button type="button" class="btn btn--ghost btn--sm" onclick={() => void openDirectory(id.dataDir!)}>
                {$t('about.openFolder')}
              </button>
            </span>
          </span>
        </div>
      {/if}
      {#if id.skillsDir}
        <div class="ab-row ab-dir-row">
          <span class="ab-k">{$t('about.skillsDir')}</span>
          <span class="ab-v ab-dir-value">
            <code>{id.skillsDir}</code>
            <span class="ab-dir-actions">
              <button type="button" class="btn btn--ghost btn--sm" onclick={() => void copyDirectory(id.skillsDir!)}>
                {copiedDirectory === id.skillsDir ? $t('common.copied') : $t('about.copyPath')}
              </button>
              <button type="button" class="btn btn--ghost btn--sm" onclick={() => void openDirectory(id.skillsDir!)}>
                {$t('about.openFolder')}
              </button>
            </span>
          </span>
        </div>
      {/if}
      {#if backupCapable}
        <div class="ab-row" data-ab-backup>
          <span class="ab-k">{$t('about.backup')}</span>
          <span class="ab-v">
            <button
              type="button"
              class="btn btn--secondary btn--sm"
              disabled={backupBusy}
              onclick={() => void downloadBackup()}
            >{backupBusy ? $t('about.backupDownloading') : $t('about.backupDownload')}</button>
            {#if backupStatus}<span class="badge good">{backupStatus}</span>{/if}
          </span>
        </div>
        {#if backupError}
          <div class="notice bad ab-recovery" role="alert" data-ab-backup-error>
            <span>{backupError}</span>
            <button type="button" class="btn btn--secondary btn--sm" onclick={() => void downloadBackup()}>
              {$t('common.tryAgain')}
            </button>
          </div>
        {/if}
        <p class="ab-note" data-ab-backup-note>{$t('about.backupNote')}</p>
      {/if}
      {#if $syncStatus?.error}
        <div class="notice warn ab-recovery" role="alert" data-ab-sync-error>
          <div>
            <strong>{$t('about.syncError')}</strong>
            <p class="fs-xs" style="margin:var(--sp-1) 0 0">{$syncStatus.error}</p>
          </div>
          <button type="button" class="btn btn--secondary btn--sm" onclick={openSyncSettings}>
            {$t('about.openSyncSettings')}
          </button>
        </div>
      {:else}
        <div class="ab-row">
          <span class="ab-k">{$t('about.sync')}</span>
          <span class="ab-v">
            {#if $syncStatus}
              {$t('about.syncReported', { n: $syncStatus.reported })}
              {#if $syncStatus.queued > 0}· {$t('about.syncQueued', { n: $syncStatus.queued })}{/if}
            {:else}
              {$t('about.syncNever')}
            {/if}
          </span>
        </div>
      {/if}
    </div>
  </section>

  <!-- ④ 安全边界（静态文案，原文在根 README） -->
  <section class="main-panel" data-ab-security>
    <header class="main-panel-head">
      <h2>{$t('about.security')}</h2>
    </header>
    <div class="main-panel-body">
      <p class="ab-lead">{$t('about.securityLead')}</p>
      <div class="ab-row"><span class="ab-k">{$t('about.securityFiles')}</span><span class="ab-v">{$t('about.securityFilesValue')}</span></div>
      <div class="ab-row"><span class="ab-k">{$t('about.securityIsolation')}</span><span class="ab-v">{$t('about.securityIsolationValue')}</span></div>
      <div class="ab-row"><span class="ab-k">{$t('about.securityVerdict')}</span><span class="ab-v">{$t('about.securityVerdictValue')}</span></div>
    </div>
  </section>

  <!-- ⑤ 健康与诊断 -->
  <section class="main-panel" data-ab-diagnostics>
    <header class="main-panel-head">
      <h2>{$t('about.diagnostics')}</h2>
    </header>
    <div class="main-panel-body">
      {#if healthCapable}
        <div class="ab-health-head">
          {#if health}
            <span
              class="badge"
              class:good={health.status === 'ok'}
              class:warn={health.status === 'warning'}
              class:bad={health.status === 'error'}
            >{healthStatusLabel(health.status)}</span>
          {/if}
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            disabled={healthLoading}
            onclick={() => void refreshHealth()}
          >{healthLoading ? $t('about.healthRefreshing') : $t('about.healthRefresh')}</button>
          <button
            type="button"
            class="btn btn--link"
            disabled={health === null}
            onclick={() => void copyHealthReport()}
          >{$t('about.healthCopy')}</button>
          {#if healthCopied === 'copied'}<span class="badge good">{$t('about.healthCopied')}</span>{/if}
          {#if healthCopied === 'failed'}<span class="badge bad">{$t('about.healthCopyFailed')}</span>{/if}
        </div>
        {#if healthError}
          <p class="ab-health-error" role="alert">{healthError}</p>
        {/if}
        {#if health}
          <p class="ab-health-execution">{$t('about.healthExecution', { label: health.execution.label })}</p>
          <ul class="ab-health-checks" aria-live="polite">
            {#each health.checks as check (check.id)}
              <li
                class:ab-health-check--warning={check.status === 'warning'}
                class:ab-health-check--error={check.status === 'error'}
              >
                <span
                  class="badge badge--sm"
                  class:good={check.status === 'ok'}
                  class:warn={check.status === 'warning'}
                  class:bad={check.status === 'error'}
                >{healthStatusLabel(check.status)}</span>
                <span class="ab-health-check-copy">
                  <strong>{check.title}</strong>
                  <span>{check.detail}</span>
                  {#if check.action}
                    <span class="ab-health-check-action">{$t('about.healthCheckAction')}{check.action}</span>
                  {/if}
                </span>
              </li>
            {/each}
          </ul>
          <details class="ab-health-report">
            <summary>{$t('about.healthReportSummary')}</summary>
            <pre>{health.text}</pre>
          </details>
        {/if}
      {/if}
      <details>
        <summary class="hint" style="cursor:pointer">{$t('about.diagnosticsSummary')}</summary>
        {#if id.version}
          <div class="ab-row" style="margin-top:var(--sp-2)">
            <span class="ab-k">{$t('about.appVersionLabel')}</span>
            <span class="ab-v"><code>v{id.version}</code></span>
          </div>
        {/if}
        <div class="ab-row" style={id.version ? '' : 'margin-top:var(--sp-2)'}>
          <span class="ab-k">{$t('about.webBuildLabel')}</span>
          <span class="ab-v"><code data-web-build>{id.webBuild ?? tx('about.unknown')}</code></span>
        </div>
        <div class="ab-row">
          <span class="ab-k">{$t('about.protocolVersion')}</span>
          <span class="ab-v"><code>{id.protocolVersion ?? tx('about.unknown')}</code></span>
        </div>
        {#if id.capabilities && id.capabilities.length > 0}
          <div class="ab-row">
            <span class="ab-k">{$t('about.capabilitiesLabel')}</span>
            <span class="ab-v">
              {#each id.capabilities as cap (cap)}
                <span class="ab-chip">{cap}</span>
              {/each}
            </span>
          </div>
        {/if}
      </details>
    </div>
  </section>

  <!-- ⑥ 文档与决策 -->
  <section class="main-panel" data-ab-docs>
    <header class="main-panel-head">
      <h2>{$t('about.docs')}</h2>
    </header>
    <div class="main-panel-body">
      <!--
        ★★ D494：这一行是**可点**的（点开全屏阅读器）；下面四行是陈述——
        它们是给开发者/维护者的指路，不是使用者要读的入口。
      -->
      <div class="ab-row">
        <button
          type="button"
          class="btn btn--link"
          data-about-guide
          onclick={() => (guideOpen = true)}
        >{$t('about.guide')}</button>
        <span class="ab-v">{$t('about.guideHint')}</span>
      </div>
      <div class="ab-row"><span class="ab-k">{$t('about.docsDeveloper')}</span><span class="ab-v">{$t('about.docsDeveloperHint')}</span></div>
      <div class="ab-row"><span class="ab-k">{$t('about.docsDecisions')}</span><span class="ab-v">{$t('about.docsDecisionsHint')}</span></div>
      <div class="ab-row"><span class="ab-k">{$t('about.docsSecurity')}</span><span class="ab-v">{$t('about.docsSecurityHint')}</span></div>
      <div class="ab-row"><span class="ab-k">{$t('about.docsUiStyle')}</span><span class="ab-v">{$t('about.docsUiStyleHint')}</span></div>
      <p class="ab-note">{$t('about.docsNote')}</p>
    </div>
  </section>

  </div>
{/if}

<!-- ★★ D494：使用指南（全屏浮层：左侧目录 + 右侧正文） -->
{#if guideOpen}
  <GuideReader onclose={() => (guideOpen = false)} />
{/if}

<style>
  /**
   * 关于页布局（页面专属；控件样式不进这里——见 ui-style.md §2）。
   * ★ D179：`.ab-grid` / `.ab-card` / `.ab-card h2` 三条**已删**——网格用全局 `.card-grid`，
   *   卡片外壳用全局 `.main-panel`（与设置页同一套）。顺带修掉一条同 D174 的错：边框原来写的
   *   是 `border: 1px solid var(--surface-2)`（拿填充档当线），现在是 `.main-panel` 里的 `--line`。
   */
  .ab-row {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-4);
    padding: var(--sp-2) 0;
    border-bottom: 1px solid var(--line);
  }
  .ab-row:last-child { border-bottom: 0; }
  .ab-k {
    color: var(--text-dim);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .ab-v { text-align: right; word-break: break-all; }
  .ab-v code {
    background: var(--surface-2);
    border-radius: var(--radius-sm);
    padding: 1px var(--sp-2);
    font-size: var(--fs-xs);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .ab-update {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--sp-1);
    min-width: 0;
  }
  .ab-update-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2);
  }
  .ab-update-detail {
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }
  .ab-dir-value {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--sp-2);
    min-width: 0;
  }
  .ab-dir-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--sp-1);
  }
  .ab-recovery {
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
  }
  .ab-update-error {
    color: var(--bad);
    font-size: var(--fs-xs);
    text-align: right;
  }
  .ab-progress {
    width: 180px;
    max-width: 100%;
    height: 6px;
    accent-color: var(--accent);
  }
  .ab-update-local {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: min(430px, 100%);
  }
  .ab-update-local input {
    flex: 1 1 auto;
    min-width: 0;
  }
  .ab-update-local button {
    flex: 0 0 auto;
  }
  /*
   * ★★ D216：这一族（`.ab-badge` + 三个语义变体）**整族删掉了**——它是"关于页自己画的一套徽标”：
   *   inline-block + 胶囊圆角 + 内距 + fs-2xs + 三个 color-mix 背景，而全局 `.badge` 早就
   *   有同一套（`--fs-xs` 胶囊 + `currentColor` 描边与 10% 底色），`.badge--sm` 是 `--fs-2xs` 那一档，
   *   语义色用 `.good` / `.warn` / `.bad` 文字色即可（`.badge` 的描边与底色都跟 `currentColor` 走）。
   *   现在 About 的四处徽标都用 `class="badge badge--sm good|warn|bad"`，**只有一处定义**。
   */
  .ab-v .badge {
    /* 唯一的差异：原 `.ab-badge` 与前面文字之间留 8px（这是位置，不是徽标本身的长相） */
    margin-left: var(--sp-2);
  }
  .ab-cli { margin-left: var(--sp-3); }
  .ab-cli code { margin: 0 var(--sp-2); }
  .ab-issues {
    list-style: none;
    margin: var(--sp-2) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .ab-issues li {
    border: 1px solid var(--line);
    border-left: 3px solid var(--warn);
    border-radius: var(--radius-md);
    padding: var(--sp-2) var(--sp-3);
    font-size: var(--fs-sm);
  }
  .ab-issues li.ab-issue--err { border-left-color: var(--bad); }
  .ab-issue-subj { font-weight: 600; }
  .ab-issue-act { color: var(--text-dim); font-size: var(--fs-xs); margin-top: var(--sp-1); }
  .ab-health-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }
  .ab-health-execution {
    color: var(--text-dim);
    font-size: var(--fs-xs);
    margin: 0 0 var(--sp-2);
  }
  .ab-health-error {
    color: var(--bad);
    font-size: var(--fs-sm);
    margin: var(--sp-2) 0;
  }
  .ab-health-checks {
    list-style: none;
    padding: 0;
    margin: 0 0 var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .ab-health-checks li {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--line);
    border-left: 3px solid var(--good);
    border-radius: var(--radius-md);
  }
  .ab-health-checks li.ab-health-check--error { border-left-color: var(--bad); }
  .ab-health-checks li.ab-health-check--warning { border-left-color: var(--warn); }
  .ab-health-check-copy {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
    font-size: var(--fs-sm);
  }
  .ab-health-check-action {
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }
  .ab-health-report { margin-bottom: var(--sp-3); }
  .ab-health-report summary,
  .main-panel-body details > summary { cursor: pointer; }
  .ab-health-report pre {
    margin: var(--sp-2) 0 0;
    padding: var(--sp-3);
    max-height: 320px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: var(--surface-2);
    border-radius: var(--radius-md);
    font-size: var(--fs-xs);
  }
  .ab-chip {
    display: inline-block;
    font-size: var(--fs-2xs);
    background: var(--surface-2);
    border-radius: var(--radius-pill);
    padding: 1px var(--sp-2);
    color: var(--text-dim);
    margin: var(--sp-1);
  }
  .ab-lead { font-size: var(--fs-sm); margin-bottom: var(--sp-2); }
  .ab-note {
    font-size: var(--fs-xs);
    color: var(--text-dim);
    margin-top: var(--sp-2);
  }
</style>
