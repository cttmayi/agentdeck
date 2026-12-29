<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { askConfirm } from '../lib/confirm.ts'
  import { agents, identity, loadAgents } from '../lib/stores.ts'
  import { clearPageActions, setPageActions } from '../lib/page-actions.ts'
  import { go, openPlatformManager, selectedIssueId, showToast } from '../lib/view.ts'
  import { relativeTime } from '../lib/time.ts'
  import { focusIntent, takeFocusIntent } from '../lib/focus-intent.ts'
  import { t } from '../lib/i18n.ts'
  import {
    deleteTriggerService,
    getTriggerService,
    listTriggerServices,
    patchTriggerService,
    restartTriggerService,
    setAllTriggerServices,
    simulateTriggerPoint,
    type TriggerConfigSchema,
    type TriggerExecutorBinding,
    type TriggerPointState,
    type TriggerService,
  } from '../lib/trigger-services.ts'
  import { setTriggerConcurrency } from '../lib/workspace.ts'

  let services: TriggerService[] = []
  let selected: TriggerService | null = null
  let selectedId: string | null = null
  let draftConfig: Record<string, unknown> = {}
  let draftBindings: TriggerExecutorBinding[] = []
  let draftTriggers: TriggerPointState[] = []
  let configDirty = false
  let planDirty = false
  let configJsonText: Record<string, string> = {}
  let configJsonErrors: Record<string, string> = {}
  let advancedMode = false
  let advancedDirty = false
  let advancedText = ''
  let advancedError = ''
  let loading = true
  let loadError = ''
  let busy = false
  let concurrencySaving = false
  let filter = ''
  let attentionOnly = false
  let now = Date.now()
  let pollTimer: number | null = null

  type ServiceVisualState = TriggerService['runtime']['state'] | 'paused'

  function visualState(service: TriggerService): ServiceVisualState {
    return service.enabled ? service.runtime.state : 'paused'
  }

  function stateLabel(state: ServiceVisualState): string {
    switch (state) {
      case 'paused':
        return $t('triggers.statePaused')
      case 'stopped':
        return $t('triggers.stateStopped')
      case 'starting':
        return $t('triggers.stateStarting')
      case 'running':
        return $t('triggers.stateRunning')
      case 'degraded':
        return $t('triggers.stateDegraded')
      case 'warning':
        return $t('triggers.stateWarning')
      case 'restarting':
        return $t('triggers.stateRestarting')
      case 'failed':
        return $t('triggers.stateFailed')
      default:
        return state
    }
  }

  function stateTone(service: TriggerService): 'good' | 'warn' | 'bad' | '' {
    const state = visualState(service)
    if (state === 'running') return 'good'
    if (state === 'starting' || state === 'restarting' || state === 'degraded' || state === 'warning') return 'warn'
    if (state === 'failed' || state === 'stopped') return 'bad'
    return ''
  }

  function needsAttention(service: TriggerService): boolean {
    const state = service.runtime.state
    return service.recentError !== null
      || state === 'failed'
      || state === 'degraded'
      || state === 'warning'
      || state === 'restarting'
      || (service.enabled && state === 'stopped')
  }

  function deliveryLabel(state: string): string {
    switch (state) {
      case 'queued':
        return $t('triggers.deliveryQueued')
      case 'accepted':
        return $t('triggers.deliveryAccepted')
      case 'failed':
        return $t('triggers.deliveryFailed')
      default:
        return state
    }
  }

  function permissionList(items: string[]): string {
    return items.length === 0
      ? $t('triggers.none')
      : items.join($t('triggers.listSeparator'))
  }

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  function pad2(value: number): string {
    return String(value).padStart(2, '0')
  }

  function formatClock(timestamp: number, reference: number): string {
    const date = new Date(timestamp)
    const current = new Date(reference)
    const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    const sameDay = date.getFullYear() === current.getFullYear()
      && date.getMonth() === current.getMonth()
      && date.getDate() === current.getDate()
    return sameDay ? clock : `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${clock}`
  }

  function hydrate(service: TriggerService): void {
    selected = service
    draftConfig = structuredClone(service.config)
    draftBindings = structuredClone(service.bindings)
    draftTriggers = structuredClone(service.triggers)
    configDirty = false
    planDirty = false
    advancedMode = false
    advancedDirty = false
    advancedText = ''
    advancedError = ''
    initializeJsonFieldDrafts(service.config, service.schema)
  }

  function clearSelection(): void {
    selected = null
    draftConfig = {}
    draftBindings = []
    draftTriggers = []
    configDirty = false
    planDirty = false
    advancedMode = false
    advancedDirty = false
    advancedText = ''
    advancedError = ''
    configJsonText = {}
    configJsonErrors = {}
  }

  function hasUnsavedChanges(): boolean {
    return configDirty || planDirty || advancedDirty
  }

  function initializeJsonFieldDrafts(config: Record<string, unknown>, schema: TriggerConfigSchema): void {
    const nextText: Record<string, string> = {}
    const nextErrors: Record<string, string> = {}
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      if (!isComplexSchema(field)) continue
      const fallback = fieldType(field) === 'array' ? [] : {}
      nextText[key] = JSON.stringify(config[key] ?? fallback, null, 2)
      nextErrors[key] = ''
    }
    configJsonText = nextText
    configJsonErrors = nextErrors
  }

  async function refreshList(): Promise<void> {
    services = await listTriggerServices()
  }

  async function applyFocusIntent(): Promise<void> {
    const intent = $focusIntent
    if (intent?.page !== 'triggers') return
    if (loading) return
    if (intent.id !== null && services.some((service) => service.id === intent.id)) {
      takeFocusIntent('triggers')
      if (selectedId !== intent.id) await selectService(intent.id)
      return
    }
    takeFocusIntent('triggers')
  }

  async function loadAll(selectFirst = false): Promise<void> {
    loading = true
    loadError = ''
    now = Date.now()
    try {
      await Promise.all([refreshList(), loadAgents()])
      if (selectedId !== null) {
        const service = await getTriggerService(selectedId)
        if (configDirty || planDirty || advancedMode) selected = service
        else hydrate(service)
      } else if (selectFirst && services.length > 0) {
        await selectService(services[0]!.id)
      }
    } catch (error) {
      loadError = message(error)
    } finally {
      loading = false
      now = Date.now()
      await applyFocusIntent()
    }
  }

  async function selectService(id: string): Promise<void> {
    if (id === selectedId) return
    if (hasUnsavedChanges()) {
      const discard = await askConfirm({
        title: $t('triggers.unsavedSwitchTitle'),
        message: $t('triggers.unsavedSwitchBody'),
        confirmLabel: $t('triggers.unsavedSwitchDiscard'),
        danger: true,
      })
      if (!discard) return
    }
    try {
      const service = await getTriggerService(id)
      selectedId = id
      now = Date.now()
      hydrate(service)
    } catch (error) {
      showToast(message(error))
    }
  }

  async function refreshLive(): Promise<void> {
    if (document.visibilityState === 'hidden') return
    if (busy || loading) return
    now = Date.now()
    try {
      await refreshList()
      if (selectedId === null) return
      const fresh = await getTriggerService(selectedId)
      if (configDirty || planDirty || advancedMode) selected = fresh
      else hydrate(fresh)
    } catch {
      // 轮询失败不打断正在编辑的表单；下一次成功后状态会自己恢复。
    }
  }

  function fieldSchema(key: string): TriggerConfigSchema {
    return selected?.schema.properties?.[key] ?? {}
  }

  function fieldType(schema: TriggerConfigSchema): string {
    return Array.isArray(schema.type) ? schema.type[0] ?? 'string' : schema.type ?? 'string'
  }

  function isComplexSchema(schema: TriggerConfigSchema): boolean {
    const type = fieldType(schema)
    if (type === 'object') return true
    if (type !== 'array' || schema.items === undefined) return false
    const itemType = fieldType(schema.items)
    return itemType === 'object' || itemType === 'array'
  }

  function hasJsonFieldErrors(): boolean {
    return Object.values(configJsonErrors).some((error) => error !== '')
  }

  function setJsonField(key: string, value: string, schema: TriggerConfigSchema): void {
    configJsonText = { ...configJsonText, [key]: value }
    configDirty = true
    try {
      const parsed = JSON.parse(value) as unknown
      const type = fieldType(schema)
      if (type === 'object' && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
        throw new Error($t('triggers.jsonFieldObjectRequired'))
      }
      if (type === 'array' && !Array.isArray(parsed)) {
        throw new Error($t('triggers.jsonFieldArrayRequired'))
      }
      draftConfig = { ...draftConfig, [key]: parsed }
      configJsonErrors = { ...configJsonErrors, [key]: '' }
    } catch (error) {
      configJsonErrors = {
        ...configJsonErrors,
        [key]: $t('triggers.jsonFieldInvalid', { error: message(error) }),
      }
    }
  }

  function setStringField(key: string, value: string, schema: TriggerConfigSchema): void {
    const type = fieldType(schema)
    if (type === 'number' || type === 'integer') {
      draftConfig = { ...draftConfig, [key]: value === '' ? value : Number(value) }
    } else if (type === 'array') {
      draftConfig = {
        ...draftConfig,
        [key]: value.split('\n').map((item) => item.trim()).filter((item) => item !== ''),
      }
    } else {
      draftConfig = { ...draftConfig, [key]: value }
    }
    configDirty = true
  }

  function setBooleanField(key: string, value: boolean): void {
    draftConfig = { ...draftConfig, [key]: value }
    configDirty = true
  }

  function openAdvanced(): void {
    if (selected !== null) {
      initializeJsonFieldDrafts(draftConfig, selected.schema)
      configDirty = JSON.stringify(draftConfig) !== JSON.stringify(selected.config)
    }
    advancedText = JSON.stringify(draftConfig, null, 2)
    advancedError = ''
    advancedDirty = false
    advancedMode = true
  }

  async function closeAdvanced(): Promise<void> {
    if (!advancedMode) return
    if (advancedDirty) {
      const discard = await askConfirm({
        title: $t('triggers.discardAdvancedTitle'),
        message: $t('triggers.discardAdvancedBody'),
        confirmLabel: $t('triggers.discardChanges'),
        danger: true,
      })
      if (!discard) return
    }
    advancedMode = false
    advancedDirty = false
    advancedError = ''
  }

  async function toggleAdvanced(): Promise<void> {
    if (advancedMode) await closeAdvanced()
    else openAdvanced()
  }

  function updateAdvanced(value: string): void {
    advancedText = value
    try {
      const parsed = JSON.parse(value) as unknown
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error($t('triggers.configMustObject'))
      }
      draftConfig = parsed as Record<string, unknown>
      if (selected !== null) initializeJsonFieldDrafts(draftConfig, selected.schema)
      configDirty = selected === null || JSON.stringify(parsed) !== JSON.stringify(selected.config)
      advancedDirty = false
      advancedError = ''
    } catch (error) {
      advancedDirty = true
      advancedError = message(error)
    }
  }

  async function saveChanges(): Promise<void> {
    if (selected === null || busy) return
    if (advancedDirty) {
      showToast($t('triggers.fixJsonErrors'))
      return
    }
    if (hasJsonFieldErrors()) {
      showToast($t('triggers.fixJsonErrors'))
      return
    }
    if (planDirty) {
      const incomplete = draftBindings.find((item) => item.name.trim() === '' || item.agentId === '' || item.workDir.trim() === '')
      if (incomplete !== undefined) {
        showToast($t('triggers.savePlanIncomplete'))
        return
      }
    }
    if (!configDirty && !planDirty) return
    const savesConfig = configDirty
    busy = true
    try {
      const updated = await patchTriggerService(selected.id, {
        ...(configDirty ? { config: draftConfig } : {}),
        ...(planDirty ? {
          bindings: draftBindings,
          ...(selected.manifest.triggers.length > 1 ? { triggers: draftTriggers } : {}),
        } : {}),
      })
      services = services.map((item) => item.id === updated.id ? { ...item, ...updated } : item)
      hydrate(updated)
      showToast(savesConfig ? $t('triggers.configSavedToast') : $t('triggers.planSavedToast'))
    } catch (error) {
      showToast(message(error))
    } finally {
      busy = false
    }
  }

  async function rollbackConfig(): Promise<void> {
    if (selected === null || selected.rollbackConfig === null || busy) return
    busy = true
    try {
      const updated = await patchTriggerService(selected.id, { rollback: true })
      hydrate(updated)
      showToast($t('triggers.configRolledBackToast'))
    } catch (error) {
      showToast(message(error))
    } finally {
      busy = false
    }
  }

  function addBinding(): void {
    if (selected === null) return
    const first = draftBindings[0]
    const agent = $agents.find((item) => item.id === first?.agentId) ?? $agents[0]
    draftBindings = [
      ...draftBindings,
      {
        id: `binding-${Date.now().toString(36)}`,
        name: $t('triggers.bindingDefaultName', { n: draftBindings.length + 1 }),
        agentId: agent?.id ?? '',
        workDir: first?.workDir ?? '',
        enabled: true,
      },
    ]
    planDirty = true
  }

  function removeBinding(id: string): void {
    draftBindings = draftBindings.filter((item) => item.id !== id)
    draftTriggers = draftTriggers.map((item) => item.bindingId === id ? { ...item, bindingId: null } : item)
    planDirty = true
  }

  function updateBinding(id: string, patch: Partial<TriggerExecutorBinding>): void {
    draftBindings = draftBindings.map((item) => item.id === id ? { ...item, ...patch } : item)
    planDirty = true
  }

  function updateTrigger(key: string, patch: Partial<TriggerPointState>): void {
    draftTriggers = draftTriggers.map((item) => item.key === key ? { ...item, ...patch } : item)
    planDirty = true
  }

  async function toggleService(): Promise<void> {
    if (selected === null || busy) return
    busy = true
    try {
      const updated = await patchTriggerService(selected.id, { enabled: !selected.enabled })
      selected = updated
      await refreshList()
      showToast(
        updated.enabled
          ? $t('triggers.serviceStartedToast')
          : $t('triggers.serviceStoppedToast'),
      )
    } catch (error) {
      showToast(message(error))
    } finally {
      busy = false
    }
  }

  async function toggleAllServices(): Promise<void> {
    if (services.length === 0 || busy || loading) return
    const target = !allEnabled
    busy = true
    try {
      services = await setAllTriggerServices(target)
      if (selectedId !== null) {
        const fresh = await getTriggerService(selectedId)
        if (configDirty || planDirty || advancedMode) selected = fresh
        else hydrate(fresh)
      }
      showToast(
        target
          ? $t('triggers.allServicesEnabledToast')
          : $t('triggers.allServicesPausedToast'),
      )
    } catch (error) {
      showToast(message(error))
    } finally {
      busy = false
    }
  }

  async function saveGlobalConcurrency(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    if (concurrencySaving) return
    concurrencySaving = true
    try {
      const result = await setTriggerConcurrency(Number(input.value))
      if (!result.ok) {
        showToast(result.error)
        input.value = String($identity?.triggerMaxConcurrentRuns ?? 3)
        return
      }
      input.value = String(result.value)
      if (result.warning !== null) showToast(result.warning)
    } finally {
      concurrencySaving = false
    }
  }

  async function uninstallService(): Promise<void> {
    if (selected === null || busy) return
    const service = selected
    const confirmed = await askConfirm({
      title: $t('triggers.confirmUninstallTitle', { name: service.manifest.name }),
      message: $t('triggers.confirmUninstallBody'),
      confirmLabel: $t('triggers.uninstall'),
      danger: true,
    })
    if (!confirmed) return
    busy = true
    try {
      await deleteTriggerService(service.id)
      clearSelection()
      selectedId = null
      await refreshList()
      if (services.length > 0) await selectService(services[0]!.id)
      showToast($t('triggers.uninstalledToast'))
    } catch (error) {
      showToast(message(error))
    } finally {
      busy = false
    }
  }

  function updateWithAi(): void {
    openPlatformManager('trigger')
  }

  async function restartService(): Promise<void> {
    if (selected === null || busy) return
    busy = true
    try {
      const updated = await restartTriggerService(selected.id)
      selected = updated
      showToast($t('triggers.serviceRestartedToast'))
    } catch (error) {
      showToast(message(error))
    } finally {
      busy = false
    }
  }

  async function simulate(key: string): Promise<void> {
    if (selected === null || busy) return
    busy = true
    try {
      const result = await simulateTriggerPoint(selected.id, key)
      showToast(
        result.state === 'accepted'
          ? $t('triggers.simulationCreatedToast')
          : result.queueReason ?? $t('triggers.simulationQueuedToast'),
      )
      await refreshLive()
    } catch (error) {
      showToast(message(error))
    } finally {
      busy = false
    }
  }

  function openIssue(issueId: string): void {
    selectedIssueId.set(issueId)
    go('tasks')
  }

  function triggerMeta(key: string) {
    return selected?.manifest.triggers.find((item) => item.key === key)
  }

  function bindingsForPoint(): TriggerExecutorBinding[] {
    return draftBindings.filter((binding) => binding.enabled)
  }

  function routingSelection(point: TriggerPointState): string {
    return point.bindingId !== null
      && draftBindings.some((binding) => binding.id === point.bindingId && binding.enabled)
      ? point.bindingId
      : ''
  }

  function draftBindingForPoint(point: TriggerPointState): TriggerExecutorBinding | null {
    const primary = draftBindings.find((binding) => binding.enabled) ?? null
    if (selected === null || selected.manifest.triggers.length === 1) return primary
    if (point.bindingId === null) return primary
    return draftBindings.find((binding) => binding.id === point.bindingId && binding.enabled) ?? primary
  }

  function simulateDisabledReason(point: TriggerPointState): string {
    if (selected === null) return $t('triggers.simulateDisabledService')
    if (!selected.enabled) return $t('triggers.simulateDisabledService')
    if (draftBindingForPoint(point) === null) return $t('triggers.simulateDisabledBindingMissing')
    return ''
  }

  $: matchingServices = services.filter((service) => {
    const query = filter.trim().toLowerCase()
    const matchesQuery = query === ''
      || `${service.manifest.name} ${service.manifest.description} ${service.id}`.toLowerCase().includes(query)
    return matchesQuery && (!attentionOnly || needsAttention(service))
  })
  $: filteredServices = [...matchingServices].sort((left, right) => {
    const attention = Number(needsAttention(right)) - Number(needsAttention(left))
    return attention !== 0 ? attention : left.manifest.name.localeCompare(right.manifest.name)
  })

  $: enabledCount = services.filter((service) => service.enabled).length
  $: allEnabled = services.length > 0 && enabledCount === services.length
  $: anyEnabled = enabledCount > 0
  $: mixedEnabled = anyEnabled && !allEnabled

  $: setPageActions('triggers', [
    {
      id: 'ai',
      label: $t('triggers.aiDraftAction'),
      kind: 'primary',
      disabled: loading,
      onActivate: () => openPlatformManager('trigger'),
    },
  ])

  $: configFields = selected === null
    ? []
    : Object.entries(selected.schema.properties ?? {})
  $: hasComplexConfig = configFields.some(([, schema]) => isComplexSchema(schema))
  $: runtimeMetrics = selected?.runtime.metrics ?? {}
  $: autoRecoveryCount = selected?.runtime.autoRecoveryCount ?? selected?.runtime.restartCount ?? 0
  $: hasInvalidJson = advancedDirty || Object.values(configJsonErrors).some((error) => error !== '')
  $: hasUnsavedEdits = configDirty || planDirty || advancedDirty

  $: if ($focusIntent?.page === 'triggers') void applyFocusIntent()

  onMount(() => {
    void loadAll(true)
    pollTimer = window.setInterval(() => void refreshLive(), 5_000)
    document.addEventListener('visibilitychange', refreshWhenVisible)
  })

  onDestroy(() => {
    if (pollTimer !== null) window.clearInterval(pollTimer)
    document.removeEventListener('visibilitychange', refreshWhenVisible)
    clearPageActions('triggers')
  })

  function refreshWhenVisible(): void {
    if (document.visibilityState === 'visible') void refreshLive()
  }
</script>

<div class="trigger-services">
  <aside class="service-list">
    <header class="service-list-head">
      <div>
        <h2>{$t('triggers.title')}</h2>
        <p>{$t('triggers.subtitle')}</p>
      </div>
      <button type="button" class="btn btn--ghost btn--sm" onclick={() => void loadAll()} disabled={loading}>{$t('common.refresh')}</button>
    </header>
    {#if services.length > 1}
      <div class="global-control" class:mixed={mixedEnabled} title={$t('triggers.allToggleHint')}>
        <div class="global-control-text">
          <strong>{$t('triggers.allServices')}</strong>
          <span>
            {#if allEnabled}
              {$t('triggers.allEnabledCount', { count: services.length })}
            {:else if anyEnabled}
              {$t('triggers.someEnabledCount', { enabled: enabledCount, total: services.length })}
            {:else}
              {$t('triggers.allPausedCount', { count: services.length })}
            {/if}
          </span>
        </div>
        <div class="global-control-action">
          <span>{allEnabled ? $t('triggers.allTogglePause') : $t('triggers.allToggleEnable')}</span>
          <button
            type="button"
            class="switch"
            class:on={allEnabled}
            class:mixed={mixedEnabled}
            role="switch"
            aria-checked={allEnabled ? 'true' : mixedEnabled ? 'mixed' : 'false'}
            aria-label={$t('triggers.allToggleAria')}
            onclick={() => void toggleAllServices()}
            disabled={busy || loading}
          ></button>
        </div>
      </div>
    {/if}
    <label
      class="global-limit-row"
      for="trigger-global-concurrency"
      title={$t('triggers.globalLimitHint')}
      data-trigger-concurrency
    >
      <span>{$t('triggers.globalLimit')}</span>
      <input
        id="trigger-global-concurrency"
        type="number"
        min="1"
        max="100"
        step="1"
        value={$identity?.triggerMaxConcurrentRuns ?? 3}
        onchange={(event) => void saveGlobalConcurrency(event)}
        disabled={loading || concurrencySaving}
      />
    </label>
    <div class="service-search-row">
      <input bind:value={filter} placeholder={$t('triggers.searchPlaceholder')} autocomplete="off" />
      <label class="inline-check attention-filter"><input type="checkbox" bind:checked={attentionOnly} /><span>{$t('triggers.filterAttention')}</span></label>
    </div>
    {#if loading}
      <div class="service-state"><span class="spinner"></span>{$t('triggers.loading')}</div>
    {:else if loadError}
      <div class="notice bad service-state">
        <span>{loadError}</span>
        <button type="button" class="btn btn--secondary btn--sm" onclick={() => void loadAll()}>{$t('common.retry')}</button>
      </div>
    {:else if services.length === 0}
      <div class="empty service-state">
        <strong>{$t('triggers.noServices')}</strong>
        <p>{$t('triggers.noServicesHint')}</p>
        <button type="button" class="btn btn--primary btn--sm" onclick={() => openPlatformManager('trigger')}>{$t('triggers.noServicesAction')}</button>
      </div>
    {:else if filteredServices.length === 0}
      <div class="empty service-state">
        <strong>{$t('triggers.noMatch')}</strong>
        <button type="button" class="btn btn--secondary btn--sm" onclick={() => { filter = ''; attentionOnly = false }}>{$t('common.clearFilter')}</button>
      </div>
    {:else}
      <nav class="service-cards" aria-label={$t('triggers.listAria')}>
        {#each filteredServices as service (service.id)}
          <button
            type="button"
            class="btn btn--ghost service-card"
            class:selected={service.id === selectedId}
            onclick={() => void selectService(service.id)}
          >
            <span class="service-card-top">
              <strong>{service.manifest.name}</strong>
              <span class="status-dot" class:good={stateTone(service) === 'good'} class:warn={stateTone(service) === 'warn'} class:bad={stateTone(service) === 'bad'}></span>
            </span>
            <span class="service-desc">{service.manifest.description}</span>
            <span class="service-meta">
              <span>{stateLabel(visualState(service))}</span>
              <span>v{service.manifest.version}</span>
              {#if service.lastDeliveryAt !== null}
                <span>{$t('triggers.recentDelivery', { time: relativeTime(service.lastDeliveryAt, now) })}</span>
              {/if}
            </span>
            {#if service.recentError}
              <span class="service-error ellipsis">{service.recentError}</span>
            {/if}
          </button>
        {/each}
      </nav>
    {/if}
  </aside>

  <main class="service-detail">
    {#if selected === null}
      <div class="empty detail-empty">
        <strong>{$t('triggers.chooseTitle')}</strong>
        <p>{$t('triggers.chooseHint')}</p>
      </div>
    {:else}
      <header class="detail-head">
        <div class="detail-head-main">
          <div class="detail-title-row">
            <h2>{selected.manifest.name}</h2>
            <span class="badge" class:badge--good={stateTone(selected) === 'good'} class:badge--warn={stateTone(selected) === 'warn'} class:badge--bad={stateTone(selected) === 'bad'}>
              {stateLabel(visualState(selected))}
            </span>
          </div>
          <p>{selected.manifest.description}</p>
        </div>
        <div class="detail-actions">
          <span class="switch-state">{selected.enabled ? $t('triggers.enabledValue') : $t('triggers.disabledValue')}</span>
          <button
            type="button"
            class="switch"
            class:on={selected.enabled}
            role="switch"
            aria-checked={selected.enabled}
            onclick={() => void toggleService()}
            disabled={busy}
            aria-label={$t('triggers.toggleAria')}
          ></button>
          <button type="button" class="btn btn--secondary btn--sm" onclick={() => void restartService()} disabled={busy || !selected.enabled}>{$t('triggers.restart')}</button>
          <button type="button" class="btn btn--ghost btn--sm" onclick={updateWithAi} disabled={busy}>{$t('triggers.updateWithAi')}</button>
          <button type="button" class="btn btn--ghost btn--sm danger-text" onclick={() => void uninstallService()} disabled={busy}>{$t('triggers.uninstall')}</button>
        </div>
      </header>

      <div class="detail-scroll">
        <section class="health-strip">
          <div title={$t('triggers.heartbeatHint')}>
            <span>{$t('triggers.heartbeatRecent')}</span>
            <strong>{selected.runtime.lastHeartbeatAt === null ? $t('triggers.notReceived') : formatClock(selected.runtime.lastHeartbeatAt, now)}</strong>
            <small>{selected.runtime.lastHeartbeatAt === null ? $t('triggers.heartbeatWaiting') : relativeTime(selected.runtime.lastHeartbeatAt, now)}</small>
          </div>
          <div title={$t('triggers.serviceCheckHint')}>
            <span>{$t('triggers.serviceCheck')}</span>
            <strong>{selected.runtime.lastCheckCompletedAt === null ? $t('triggers.notChecked') : formatClock(selected.runtime.lastCheckCompletedAt, now)}</strong>
            <small>
              {#if selected.runtime.lastCheckCompletedAt !== null}{relativeTime(selected.runtime.lastCheckCompletedAt, now)}{/if}
              {#if selected.runtime.nextCheckAt !== null}{#if selected.runtime.lastCheckCompletedAt !== null} · {/if}{$t('triggers.nextCheck', { time: formatClock(selected.runtime.nextCheckAt, now) })}{/if}
              {#if selected.runtime.lastCheckCompletedAt === null && selected.runtime.nextCheckAt === null}{$t('triggers.checkWaiting')}{/if}
            </small>
          </div>
          <div><span>{$t('triggers.missedHeartbeats')}</span><strong>{$t('triggers.missedHeartbeatsValue', { count: selected.runtime.missedHeartbeats })}</strong></div>
          <div><span>{$t('triggers.autoRecovery')}</span><strong>{$t('triggers.autoRecoveryValue', { count: autoRecoveryCount })}</strong></div>
        </section>
        {#if selected.runtime.lastError || selected.runtime.message}
          <div class="notice" class:bad={selected.runtime.state === 'failed' || selected.runtime.state === 'degraded'}>
            <strong>{selected.runtime.state === 'degraded' ? $t('triggers.serviceIssue') : $t('triggers.runtimeNotice')}</strong>
            <span>{selected.runtime.lastError ?? selected.runtime.message}</span>
          </div>
        {/if}

        <details class="runtime-details">
          <summary>
            <span>{$t('triggers.runtimeDetails')}</span>
            <small>{$t('triggers.runtimeDetailsHint')}</small>
          </summary>
          <div class="runtime-grid">
            <span>{$t('triggers.startedAt')}</span>
            <strong>{selected.runtime.startedAt === null ? $t('triggers.notAvailable') : formatClock(selected.runtime.startedAt, now)}</strong>
            <span>{$t('triggers.consecutiveStartFailures')}</span>
            <strong>{selected.runtime.consecutiveStartFailures}</strong>
            <span>{$t('triggers.lastExitCode')}</span>
            <strong>{selected.runtime.lastExitCode === null ? $t('triggers.notAvailable') : selected.runtime.lastExitCode}</strong>
            <span>{$t('triggers.nextRecovery')}</span>
            <strong>{selected.runtime.nextRestartAt === null ? $t('triggers.notAvailable') : formatClock(selected.runtime.nextRestartAt, now)}</strong>
            <span>{$t('triggers.process')}</span>
            <strong>{selected.runtime.pid === null ? $t('triggers.notAvailable') : `PID ${selected.runtime.pid}`}</strong>
            <span>{$t('triggers.runId')}</span>
            <code>{selected.runtime.runId ?? $t('triggers.notAvailable')}</code>
          </div>
          <div class="runtime-log-block">
            <strong>{$t('triggers.recentLog')}</strong>
            <pre>{selected.runtime.logTail ? selected.runtime.logTail : $t('triggers.noLog')}</pre>
          </div>
          {#if Object.keys(runtimeMetrics).length > 0}
            <div class="runtime-log-block">
              <strong>{$t('triggers.metrics')}</strong>
              <pre>{JSON.stringify(runtimeMetrics, null, 2)}</pre>
            </div>
          {/if}
        </details>

        <section class="detail-section">
          <div class="section-head">
            <div><h3>{$t('triggers.configTitle')}</h3><p>{$t('triggers.configHint', { revision: selected.configRevision })}</p></div>
            <div class="section-actions">
              <button type="button" class="btn btn--ghost btn--sm" onclick={() => void toggleAdvanced()}>
                {advancedMode ? $t('triggers.backToForm') : $t('triggers.advancedJson')}
              </button>
              {#if selected.rollbackConfig !== null}
                <button type="button" class="btn btn--secondary btn--sm" onclick={() => void rollbackConfig()} disabled={busy}>{$t('triggers.rollback')}</button>
              {/if}
            </div>
          </div>
          {#if !advancedMode && hasComplexConfig}
            <div class="config-guidance">
              <span>{$t('triggers.complexConfigHint')}</span>
              <button type="button" class="btn btn--ghost btn--sm" onclick={openAdvanced}>{$t('triggers.advancedJson')}</button>
            </div>
          {/if}
          {#if advancedMode}
            <textarea class="code-editor" bind:value={advancedText} oninput={(event) => updateAdvanced(event.currentTarget.value)} spellcheck="false" aria-label={$t('triggers.jsonConfigAria')}></textarea>
            {#if advancedError}<p class="field-error">{advancedError}</p>{/if}
          {:else}
            <div class="pair-field">
              {#each configFields as [key, schema] (key)}
                {@const required = selected.schema.required?.includes(key) === true}
                <label class="field" class:wide={isComplexSchema(schema) || fieldType(schema) === 'array' || key === 'task'}>
                  <span class="field-label">{schema.title ?? key}{#if required}<em>{$t('common.required')}</em>{/if}</span>
                  {#if schema.description}<span class="field-hint">{schema.description}</span>{/if}
                  {#if fieldType(schema) === 'boolean'}
                    <span class="boolean-field">
                      <input type="checkbox" checked={draftConfig[key] === true} onchange={(event) => setBooleanField(key, event.currentTarget.checked)} />
                      <span>{draftConfig[key] === true ? $t('triggers.enabledValue') : $t('triggers.disabledValue')}</span>
                    </span>
                  {:else if Array.isArray(schema.enum)}
                    <select class="select--full" value={String(draftConfig[key] ?? '')} onchange={(event) => setStringField(key, event.currentTarget.value, schema)}>
                      {#each schema.enum as option}<option value={String(option)}>{String(option)}</option>{/each}
                    </select>
                  {:else if isComplexSchema(schema)}
                    <textarea
                      class="field-json"
                      rows={fieldType(schema) === 'object' ? 5 : 4}
                      value={configJsonText[key] ?? ''}
                      oninput={(event) => setJsonField(key, event.currentTarget.value, schema)}
                      spellcheck="false"
                    ></textarea>
                    {#if configJsonErrors[key]}<span class="field-error">{configJsonErrors[key]}</span>{/if}
                  {:else if fieldType(schema) === 'array'}
                    <textarea rows="2" value={Array.isArray(draftConfig[key]) ? (draftConfig[key] as unknown[]).join('\n') : ''} oninput={(event) => setStringField(key, event.currentTarget.value, schema)} placeholder={$t('triggers.arrayPlaceholder')}></textarea>
                  {:else if (fieldType(schema) === 'number' || fieldType(schema) === 'integer')}
                    <input type="number" value={String(draftConfig[key] ?? '')} min={schema.minimum} max={schema.maximum} oninput={(event) => setStringField(key, event.currentTarget.value, schema)} />
                  {:else if key === 'task' || (fieldType(schema) === 'string' && (schema.maxLength ?? 0) > 1000)}
                    <textarea rows={key === 'task' ? 6 : 3} value={String(draftConfig[key] ?? '')} oninput={(event) => setStringField(key, event.currentTarget.value, schema)}></textarea>
                  {:else}
                    <input value={String(draftConfig[key] ?? '')} oninput={(event) => setStringField(key, event.currentTarget.value, schema)} />
                  {/if}
                </label>
              {/each}
            </div>
          {/if}
        </section>

        <section class="detail-section">
          <div class="section-head">
            <div><h3>{$t('triggers.bindingsTitle')}</h3><p>{$t('triggers.bindingsHint')}</p></div>
            <div class="section-actions">
              {#if draftTriggers.length === 1}
                {#each draftTriggers as point (point.key)}
                  {@const simulateReason = simulateDisabledReason(point)}
                  <button
                    type="button"
                    class="btn btn--secondary btn--sm"
                    onclick={() => void simulate(point.key)}
                    disabled={busy || simulateReason !== ''}
                    title={simulateReason || undefined}
                  >{$t('triggers.simulateOnce')}</button>
                {/each}
              {/if}
              <button type="button" class="btn btn--secondary btn--sm" onclick={addBinding}>{$t('triggers.addBinding')}</button>
            </div>
          </div>
          <div class="binding-list">
            {#each draftBindings as binding (binding.id)}
              <article class="binding-card">
                <div class="pair-field">
                  <label class="field"><span class="field-label">{$t('triggers.businessName')}</span><input bind:value={binding.name} oninput={() => (planDirty = true)} /></label>
                  <label class="field"><span class="field-label">{$t('triggers.executorAgent')}</span><select class="select--full" bind:value={binding.agentId} onchange={() => (planDirty = true)}><option value="">{$t('triggers.chooseAgent')}</option>{#each $agents as agent (agent.id)}<option value={agent.id}>{agent.name}</option>{/each}</select></label>
                  <label class="field wide"><span class="field-label">{$t('triggers.allowedWorkDir')}</span><input bind:value={binding.workDir} oninput={() => (planDirty = true)} /></label>
                  <label class="field checkbox-field"><input type="checkbox" bind:checked={binding.enabled} onchange={() => (planDirty = true)} /><span>{$t('triggers.allowBinding')}</span></label>
                </div>
                <button type="button" class="btn btn--ghost btn--sm danger-text" onclick={() => removeBinding(binding.id)} disabled={draftBindings.length === 1}>{$t('triggers.remove')}</button>
              </article>
            {/each}
          </div>
        </section>

        {#if draftTriggers.length > 1}
          <details class="advanced-routing">
            <summary>
              <span>{$t('triggers.advancedRoutingTitle')}</span>
              <small>{$t('triggers.advancedRoutingCount', { count: draftTriggers.length })}</small>
            </summary>
            <p class="advanced-routing-hint">{$t('triggers.advancedRoutingHint')}</p>
            <div class="trigger-list">
              {#each draftTriggers as point (point.key)}
                {@const meta = triggerMeta(point.key)}
                {@const simulateReason = simulateDisabledReason(point)}
                <article class="trigger-card">
                  <div class="trigger-copy">
                    <div class="trigger-title">
                      <strong>{meta?.name ?? point.key}</strong>
                      <code>{point.key}</code>
                    </div>
                    <p>{meta?.description ?? $t('triggers.triggerFallback')}</p>
                  </div>
                  <div class="trigger-controls">
                    <label class="field">
                      <span class="field-label">{$t('triggers.bindingSelect')}</span>
                      <select class="select--full" value={routingSelection(point)} onchange={(event) => updateTrigger(point.key, { bindingId: event.currentTarget.value || null })}>
                        <option value="">{$t('triggers.automaticBinding')}</option>
                        {#each bindingsForPoint() as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
                      </select>
                    </label>
                    <button type="button" class="btn btn--secondary btn--sm" onclick={() => void simulate(point.key)} disabled={busy || simulateReason !== ''} title={simulateReason || undefined}>{$t('triggers.simulateOnce')}</button>
                    {#if simulateReason !== ''}<span class="action-hint">{simulateReason}</span>{/if}
                  </div>
                </article>
              {/each}
            </div>
          </details>
        {/if}

        <section class="detail-section">
          <div class="section-head">
            <div><h3>{$t('triggers.deliveryTitle')}</h3><p>{$t('triggers.deliveryHint')}</p></div>
          </div>
          {#if (selected.deliveries ?? []).length === 0}
            <div class="empty compact-empty"><strong>{$t('triggers.noDeliveriesTitle')}</strong><p>{$t('triggers.noDeliveriesHint')}</p></div>
          {:else}
            <div class="delivery-table">
              {#each selected.deliveries ?? [] as delivery (delivery.id)}
                <div class="delivery-row">
                  <span class={`delivery-state ${delivery.state}`}>{deliveryLabel(delivery.state)}</span>
                  <div class="delivery-main">
                  <strong class="ellipsis">{delivery.request.title}</strong>
                    <span>{relativeTime(delivery.receivedAt, now)} · {delivery.bindingName} · {delivery.triggerKey}</span>
                    {#if delivery.error}<span class="delivery-error">{delivery.error}</span>{/if}
                    {#if delivery.queueReason}<span class="delivery-error">{delivery.queueReason}</span>{/if}
                  </div>
                  {#if delivery.issueId !== null}
                    <button type="button" class="btn btn--ghost btn--sm" onclick={() => openIssue(delivery.issueId!)}>{$t('triggers.viewTask')}</button>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </section>

        <section class="detail-section permissions-section">
          <div class="section-head"><div><h3>{$t('triggers.boundaryTitle')}</h3><p>{$t('triggers.boundaryHint', { entry: 'node src/index.mjs' })}</p></div></div>
          <div class="permission-row">
            <span>{$t('triggers.externalNetwork')}</span><strong>{permissionList(selected.manifest.permissions.network)}</strong>
            <span>{$t('triggers.secrets')}</span><strong>{permissionList(selected.manifest.permissions.secrets)}</strong>
            <span>{$t('triggers.filesystem')}</span><strong>{$t('triggers.fileOnly')}</strong>
          </div>
        </section>
      </div>
      {#if hasUnsavedEdits}
        <footer class="save-bar" class:invalid={hasInvalidJson}>
          <span class="save-bar-note">
            {#if hasInvalidJson}
              {$t('triggers.saveBarInvalidHint')}
            {:else if configDirty}
              {$t('triggers.saveBarRestartHint')}
            {:else}
              {$t('triggers.saveBarPlanHint')}
            {/if}
          </span>
          <button
            type="button"
            class="btn btn--primary btn--sm"
            onclick={() => void saveChanges()}
            disabled={busy || hasInvalidJson}
          >{$t('triggers.saveChanges')}</button>
        </footer>
      {/if}
    {/if}
  </main>
</div>

<style>
  .trigger-services {
    display: grid;
    grid-template-columns: minmax(18rem, 24rem) minmax(0, 1fr);
    height: 100%;
    min-height: 0;
    background: var(--surface);
  }
  .service-list {
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--line);
    background: var(--bg);
  }
  .service-list-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-3) var(--sp-2);
  }
  .service-list-head p { margin: var(--sp-1) 0 0; color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .global-control {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin: 0 var(--sp-3) var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .global-control.mixed { border-color: color-mix(in srgb, var(--warn) 45%, var(--line)); }
  .global-control-text { display: flex; align-items: baseline; gap: var(--sp-2); min-width: 0; }
  .global-control-text strong { font-size: var(--fs-sm); font-weight: 600; }
  .global-control-text span { color: var(--text-dim); font-size: var(--fs-2xs); white-space: nowrap; }
  .global-control-action { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
  .global-control-action span { color: var(--text-dim); font-size: var(--fs-2xs); white-space: nowrap; }
  .global-limit-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin: 0 var(--sp-3) var(--sp-2);
    color: var(--text-dim);
    font-size: var(--fs-2xs);
  }
  .global-limit-row input {
    width: 4rem;
    min-width: 0;
    text-align: right;
  }
  .switch {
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
  .switch::after {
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
  .switch.on { background: var(--good); }
  .switch.on::after { left: calc(100% - 1.05rem); }
  .switch.mixed { background: var(--warn); }
  .switch.mixed::after { left: calc(50% - 0.5rem); }
  .switch:disabled { opacity: 0.45; cursor: not-allowed; }
  .service-search-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--sp-2); padding: 0 var(--sp-3) var(--sp-2); }
  .service-search-row input { width: 100%; min-width: 0; }
  .attention-filter { color: var(--text-dim); font-size: var(--fs-2xs); white-space: nowrap; }
  .service-cards { overflow: auto; padding: 0 var(--sp-2) var(--sp-3); display: grid; gap: var(--sp-1); }
  .service-card {
    display: grid;
    gap: var(--sp-1);
    width: 100%;
    padding: var(--sp-2) var(--sp-3);
    text-align: left;
    color: inherit;
    border: 1px solid transparent;
    border-radius: var(--radius);
    background: transparent;
    cursor: pointer;
  }
  .service-card:hover { background: var(--surface-hover); }
  .service-card.selected { background: var(--surface); border-color: var(--line-strong); box-shadow: var(--shadow-1); }
  .service-card-top { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); }
  .service-desc { color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .service-meta { display: flex; flex-wrap: nowrap; gap: var(--sp-2); overflow: hidden; color: var(--text-faint); font-size: var(--fs-2xs); white-space: nowrap; }
  .service-error { color: var(--bad); font-size: var(--fs-2xs); }
  .status-dot { width: 0.55rem; height: 0.55rem; border-radius: 50%; background: var(--text-faint); flex: 0 0 auto; }
  .status-dot.good { background: var(--good); }
  .status-dot.warn { background: var(--warn); }
  .status-dot.bad { background: var(--bad); }
  .service-state { margin: var(--sp-3); }
  .spinner { width: 0.8rem; height: 0.8rem; border: 2px solid var(--line-strong); border-top-color: var(--text); border-radius: 50%; display: inline-block; margin-right: 0.5rem; animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .service-detail { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .detail-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); padding: var(--sp-3); border-bottom: 1px solid var(--line); }
  .detail-title-row { display: flex; align-items: center; gap: var(--sp-2); }
  .detail-head p { margin: var(--sp-1) 0 0; color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .detail-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: var(--sp-2); }
  .switch-state { color: var(--text-dim); font-size: var(--fs-2xs); }
  .detail-scroll { overflow: auto; padding: var(--sp-3); display: grid; gap: var(--sp-3); align-content: start; }
  .save-bar { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3); border-top: 1px solid var(--line); background: var(--surface); }
  .save-bar-note { color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; }
  .save-bar.invalid .save-bar-note { color: var(--bad); }
  .health-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sp-2); }
  .health-strip > div { border: 1px solid var(--line); border-radius: var(--radius); padding: var(--sp-2) var(--sp-3); background: var(--bg); display: grid; gap: 2px; }
  .health-strip span { color: var(--text-dim); font-size: var(--fs-2xs); }
  .health-strip strong { font-size: var(--fs-base); font-weight: 600; }
  .health-strip small { color: var(--text-faint); font-size: var(--fs-2xs); line-height: 1.35; }
  .detail-section { border: 1px solid var(--line); border-radius: var(--radius); padding: var(--sp-3); background: var(--surface); }
  .runtime-details { border: 1px solid var(--line); border-radius: var(--radius); padding: var(--sp-2) var(--sp-3); background: var(--bg); }
  .runtime-details summary { display: flex; align-items: baseline; gap: var(--sp-2); cursor: pointer; list-style-position: inside; }
  .runtime-details summary span { font-size: var(--fs-sm); font-weight: 600; }
  .runtime-details summary small { color: var(--text-dim); font-size: var(--fs-2xs); }
  .runtime-grid { display: grid; grid-template-columns: minmax(9rem, auto) minmax(0, 1fr); gap: var(--sp-1) var(--sp-3); margin-top: var(--sp-2); font-size: var(--fs-xs); }
  .runtime-grid span { color: var(--text-dim); }
  .runtime-grid strong, .runtime-grid code { min-width: 0; overflow-wrap: anywhere; }
  .runtime-log-block { display: grid; gap: var(--sp-1); margin-top: var(--sp-2); }
  .runtime-log-block strong { font-size: var(--fs-sm); }
  .runtime-log-block pre { margin: 0; max-height: 14rem; overflow: auto; padding: 0.65rem; border-radius: var(--radius); background: var(--surface); color: var(--text); font-family: var(--font-mono); font-size: var(--fs-2xs); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
  .section-head { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); margin-bottom: var(--sp-2); }
  .section-head p { margin: 2px 0 0; color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .section-actions, .section-foot { display: flex; align-items: center; justify-content: flex-end; gap: 0.5rem; }
  .section-foot { margin-top: var(--sp-2); }
  .field { display: grid; gap: 0.3rem; min-width: 0; }
  .field.wide { grid-column: 1 / -1; }
  .field-label { font-size: var(--fs-sm); font-weight: 600; display: flex; gap: 0.4rem; align-items: center; }
  .field-label em { font-style: normal; color: var(--bad); font-size: var(--fs-2xs); font-weight: 500; }
  .field-hint { color: var(--text-dim); font-size: var(--fs-2xs); line-height: 1.4; }
  .field input:not([type='checkbox']), textarea, .code-editor { width: 100%; box-sizing: border-box; }
  .boolean-field, .inline-check, .checkbox-field { display: flex; align-items: center; gap: 0.5rem; font-size: var(--fs-sm); }
  .checkbox-field { align-self: end; min-height: 2.2rem; }
  .code-editor { min-height: 18rem; font-family: var(--font-mono); font-size: var(--fs-sm); line-height: 1.55; resize: vertical; }
  .field-json { font-family: var(--font-mono); font-size: var(--fs-xs); line-height: 1.45; resize: vertical; }
  .config-guidance { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-bottom: var(--sp-2); padding: var(--sp-2) var(--sp-3); border: 1px solid color-mix(in srgb, var(--warn) 35%, var(--line)); border-radius: var(--radius); background: color-mix(in srgb, var(--warn) 7%, var(--bg)); color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; }
  .field-error { color: var(--bad); font-size: var(--fs-xs); margin: 0.4rem 0 0; }
  .binding-list, .trigger-list { display: grid; gap: var(--sp-2); }
  .binding-card { position: relative; border: 1px solid var(--line); border-radius: var(--radius); padding: var(--sp-2) 3.4rem var(--sp-2) var(--sp-2); background: var(--bg); }
  .binding-card > button { position: absolute; top: 0.5rem; right: 0.5rem; }
  .danger-text { color: var(--bad); }
  .advanced-routing { border: 1px solid var(--line); border-radius: var(--radius); padding: var(--sp-2) var(--sp-3); background: var(--bg); }
  .advanced-routing summary { display: flex; align-items: baseline; gap: var(--sp-2); cursor: pointer; }
  .advanced-routing summary span { font-size: var(--fs-sm); font-weight: 600; }
  .advanced-routing summary small { color: var(--text-dim); font-size: var(--fs-2xs); }
  .advanced-routing-hint { margin: var(--sp-1) 0 var(--sp-2); color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; }
  .trigger-card { display: grid; grid-template-columns: minmax(0, 1fr) minmax(14rem, 22rem); gap: var(--sp-3); border: 1px solid var(--line); border-radius: var(--radius); padding: var(--sp-2); }
  .trigger-copy { min-width: 0; }
  .trigger-title { display: flex; align-items: baseline; gap: var(--sp-2); min-width: 0; }
  .trigger-title strong { font-size: var(--fs-sm); }
  .trigger-title code { color: var(--text-faint); font-size: var(--fs-2xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .trigger-card p { margin: 0.15rem 0 0; color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
  .trigger-controls { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.55rem; align-items: end; }
  .trigger-controls .btn { align-self: end; }
  .trigger-controls .action-hint { grid-column: 1 / -1; justify-self: end; color: var(--text-dim); font-size: var(--fs-2xs); text-align: right; }
  .delivery-table { display: grid; gap: 0.1rem; }
  .delivery-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--sp-3); align-items: center; padding: var(--sp-2) 0; border-top: 1px solid var(--line); }
  .delivery-row:first-child { border-top: 0; }
  .delivery-state { font-size: var(--fs-2xs); border-radius: var(--radius-pill); padding: 0.18rem 0.45rem; background: var(--surface-2); color: var(--text-dim); }
  .delivery-state.accepted { background: color-mix(in srgb, var(--good) 14%, transparent); color: var(--good); }
  .delivery-state.failed { background: color-mix(in srgb, var(--bad) 12%, transparent); color: var(--bad); }
  .delivery-main { display: grid; gap: 0.15rem; min-width: 0; }
  .delivery-main strong { font-size: var(--fs-sm); }
  .delivery-main span { color: var(--text-dim); font-size: var(--fs-2xs); }
  .delivery-main .delivery-error { color: var(--bad); }
  .permissions-section { background: var(--bg); }
  .permission-row { display: grid; grid-template-columns: auto 1fr; gap: var(--sp-1) var(--sp-4); font-size: var(--fs-sm); }
  .permission-row span { color: var(--text-dim); }
  .detail-empty { height: 100%; min-height: 10rem; }
  .compact-empty { min-height: 4rem; }
  .badge--good { color: var(--good); }
  .badge--warn { color: var(--warn); }
  .badge--bad { color: var(--bad); }
  @media (width < 72rem) {
    .trigger-services { grid-template-columns: minmax(16rem, 20rem) minmax(28rem, 1fr); overflow-x: auto; }
    .health-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
