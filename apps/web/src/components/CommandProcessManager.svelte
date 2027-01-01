<script lang="ts">
  import { onMount } from 'svelte'
  import { Modal } from '@agentdeck/ui/components'
  import FileViewer from './FileViewer.svelte'
  import { t } from '../lib/i18n.ts'
  import {
    cancelCommandProcess,
    closeCommandProcessManager,
    commandProcessLogTarget,
    commandProcessPreview,
    commandProcessFocusId,
    commandProcessLoadError,
    commandProcesses,
    commandProcessesOpen,
    loadCommandProcess,
    openCommandProcessManager,
    refreshCommandProcesses,
    type CommandProcessLogTarget,
    type CommandProcessStatus,
    type CommandProcessView,
  } from '../lib/command-processes.ts'
  import { humanSize } from '../lib/workdir-view.ts'

  let expandedId = ''
  let handledFocus: string | null = null
  let details: Record<string, CommandProcessView> = {}
  let detailErrors: Record<string, string> = {}
  let pending: Record<string, boolean> = {}
  let logViewer: CommandProcessLogTarget | null = null
  let now = Date.now()

  $: ordered = [...$commandProcesses].sort((left, right) => {
    const leftRunning = left.status === 'running' ? 1 : 0
    const rightRunning = right.status === 'running' ? 1 : 0
    return rightRunning - leftRunning || right.startedAt - left.startedAt
  })
  $: runningCount = ordered.reduce(
    (count, process) => count + (process.status === 'running' ? 1 : 0),
    0,
  )
  $: if (
    $commandProcessesOpen &&
    $commandProcessFocusId !== null &&
    $commandProcessFocusId !== handledFocus
  ) {
    handledFocus = $commandProcessFocusId
    expandedId = $commandProcessFocusId
    void loadDetail($commandProcessFocusId)
  }

  onMount(() => {
    void refreshCommandProcesses()
    const timer = window.setInterval(() => void poll(), 3_000)
    return () => window.clearInterval(timer)
  })

  async function poll(): Promise<void> {
    await refreshCommandProcesses()
    now = Date.now()
    if (!$commandProcessesOpen || expandedId === '') return
    const summary = $commandProcesses.find((process) => process.id === expandedId)
    if (summary?.status === 'running') await loadDetail(expandedId)
  }

  async function loadDetail(id: string): Promise<void> {
    try {
      const process = await loadCommandProcess(id)
      details = { ...details, [id]: process }
      const rest = { ...detailErrors }
      delete rest[id]
      detailErrors = rest
    } catch (error) {
      detailErrors = {
        ...detailErrors,
        [id]: error instanceof Error ? error.message : String(error),
      }
    }
  }

  function openPanel(): void {
    handledFocus = null
    expandedId = ''
    now = Date.now()
    openCommandProcessManager()
    void refreshCommandProcesses()
  }

  function closePanel(): void {
    handledFocus = null
    expandedId = ''
    logViewer = null
    closeCommandProcessManager()
  }

  function openLog(id: string): void {
    logViewer = commandProcessLogTarget(id)
  }

  function previewFor(id: string): string {
    const process = details[id]
    return process === undefined ? '' : commandProcessPreview(process, 8)
  }

  function toggle(id: string): void {
    if (expandedId === id) {
      expandedId = ''
      return
    }
    expandedId = id
    if (details[id] === undefined) void loadDetail(id)
  }

  async function cancel(id: string): Promise<void> {
    if (pending[id] === true) return
    pending = { ...pending, [id]: true }
    try {
      const process = await cancelCommandProcess(id)
      details = { ...details, [id]: process }
      const restErrors = { ...detailErrors }
      delete restErrors[id]
      detailErrors = restErrors
      await refreshCommandProcesses()
      now = Date.now()
    } catch (error) {
      detailErrors = {
        ...detailErrors,
        [id]: $t('shell.processesCancelError', {
          error: error instanceof Error ? error.message : String(error),
        }),
      }
    } finally {
      const restPending = { ...pending }
      delete restPending[id]
      pending = restPending
    }
  }

  function statusLabel(status: CommandProcessStatus): string {
    if (status === 'running') return $t('shell.processesRunning')
    if (status === 'succeeded') return $t('shell.processesSucceeded')
    if (status === 'cancelled') return $t('shell.processesCancelled')
    if (status === 'timed-out') return $t('shell.processesTimedOut')
    return $t('shell.processesFailed')
  }

  function displayDuration(startedAt: number, endedAt: number | null, durationMs: number): string {
    const value = endedAt === null ? Math.max(0, now - startedAt) : durationMs
    if (value < 1_000) return `${value} ms`
    if (value < 60_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)} s`
    return `${Math.floor(value / 60_000)}m ${Math.round((value % 60_000) / 1_000)}s`
  }
</script>

<button
  type="button"
  class="btn btn--ghost btn--icon"
  onclick={openPanel}
  aria-label={$t('shell.processesOpen')}
  title={$t('shell.processes')}
>
  <svg aria-hidden="true" viewBox="0 0 24 24">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="m7 9 3 3-3 3M13 15h4" />
  </svg>
  {#if runningCount > 0}
    <span class="badge in_progress unread">{runningCount}</span>
  {/if}
</button>

<Modal
  open={$commandProcessesOpen}
  title={$t('shell.processes')}
  subtitle={`${$t('shell.processesRunningCount', { count: runningCount })} · ${$t(
    'shell.processesTotal',
    { count: ordered.length },
  )}`}
  onclose={closePanel}
  closeLabel={$t('common.close')}
>
  {#if $commandProcessLoadError !== ''}
    <div class="process-error">
      <span>{$t('shell.processesLoadError', { error: $commandProcessLoadError })}</span>
      <button
        type="button"
        class="btn btn--secondary btn--sm"
        onclick={() => void refreshCommandProcesses()}>{$t('shell.processesReload')}</button
      >
    </div>
  {:else if ordered.length === 0}
    <div class="process-empty">{$t('shell.processesEmpty')}</div>
  {:else}
    <div class="process-list">
      {#each ordered as process (process.id)}
        <article class="process-card" data-status={process.status}>
          <div class="process-row">
            <button
              type="button"
              class="process-toggle"
              aria-expanded={expandedId === process.id}
              title={$t(
                expandedId === process.id ? 'shell.processesCollapse' : 'shell.processesExpand',
              )}
              onclick={() => toggle(process.id)}
            >
              <span class="process-dot" aria-hidden="true"></span>
              <span class="process-summary">
                <code class="process-command ellipsis">{process.command}</code>
                <span class="process-meta ellipsis">
                  {process.conversationTitle || '—'} · PID {process.pid ?? '—'} · {$t(
                    'shell.processesOutputLines',
                    { count: process.outputLines ?? 0 },
                  )} · {displayDuration(
                    process.startedAt,
                    process.endedAt,
                    process.durationMs,
                  )}
                </span>
              </span>
              <span class="process-status">{statusLabel(process.status)}</span>
            </button>
            {#if process.status === 'running'}
              <button
                type="button"
                class="btn btn--secondary btn--sm process-cancel"
                disabled={pending[process.id] === true}
                onclick={() => void cancel(process.id)}
              >
                {$t(
                  pending[process.id] === true
                    ? 'shell.processesCancelling'
                    : 'shell.processesCancel',
                )}
              </button>
            {/if}
          </div>

          {#if expandedId === process.id}
            {#if detailErrors[process.id]}
              <div class="process-detail-error">
                <span>{$t('shell.processesDetailError', { error: detailErrors[process.id] ?? '' })}</span>
                <button
                  type="button"
                  class="btn btn--link btn--sm"
                  onclick={() => void loadDetail(process.id)}>{$t('shell.processesReload')}</button
                >
              </div>
            {:else if details[process.id] === undefined}
              <div class="process-loading">…</div>
            {:else}
              <div class="process-detail">
                <div class="process-fact">
                  <span>{$t('shell.processesCwd')}</span>
                  <code title={details[process.id]?.cwd}>{details[process.id]?.cwd}</code>
                </div>
                {#if details[process.id]?.exitCode !== null && details[process.id]?.exitCode !== undefined}
                  <div class="process-fact">
                    <span>{$t('shell.processesExit')}</span>
                    <code>{details[process.id]?.exitCode}</code>
                  </div>
                {/if}
                {#if details[process.id]?.error}
                  <div class="process-detail-error">{details[process.id]?.error}</div>
                {/if}
                {#if details[process.id] !== undefined}
                  <div class="process-activity">
                    {$t(
                      (details[process.id]?.outputLines ?? 0) > 0
                        ? 'shell.processesOutputLines'
                        : details[process.id]?.status === 'running'
                          ? 'shell.processesWaiting'
                          : 'shell.processesNoOutput',
                      { count: details[process.id]?.outputLines ?? 0 },
                    )}
                  </div>
                  {#if previewFor(process.id) !== ''}
                    <pre class="process-output">{previewFor(process.id)}</pre>
                  {/if}
                  {#if details[process.id]?.logAvailable === true}
                    <div class="process-actions">
                      <button type="button" class="btn btn--link btn--sm" onclick={() => openLog(process.id)}>{$t('shell.processesViewLog')}</button>
                    </div>
                  {/if}
                  {#if details[process.id]?.logTruncated}
                    <div class="process-warning">{$t('shell.processesLogTruncated', { size: humanSize(details[process.id]?.logLimitBytes ?? 0) })}</div>
                  {/if}
                  {#if details[process.id]?.logError}
                    <div class="process-warning">{$t('shell.processesLogError', { error: details[process.id]?.logError ?? '' })}</div>
                  {/if}
                {/if}
              </div>
            {/if}
          {/if}
        </article>
      {/each}
    </div>
  {/if}
</Modal>

{#if logViewer !== null}
  <FileViewer
    base={`/api/command-processes/${encodeURIComponent(logViewer.processId)}/log`}
    entry={logViewer.entry}
    workDir=""
    onclose={() => (logViewer = null)}
  ></FileViewer>
{/if}

<style>
  .process-error,
  .process-detail-error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    color: var(--bad);
    font-size: var(--fs-sm);
  }

  .process-error {
    margin-bottom: var(--sp-3);
  }

  .process-empty {
    padding: var(--sp-6) var(--sp-3);
    color: var(--text-faint);
    text-align: center;
  }

  .process-list {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .process-card {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    overflow: hidden;
  }

  .process-row {
    display: flex;
    align-items: stretch;
    min-width: 0;
  }

  .process-toggle {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--sp-2);
    flex: 1;
    min-width: 0;
    padding: var(--sp-2) var(--sp-3);
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
  }

  .process-toggle:hover {
    background: var(--surface-2);
  }

  .process-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--text-faint);
  }

  .process-card[data-status='running'] .process-dot {
    background: var(--status-active);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--status-active) 16%, transparent);
  }

  .process-card[data-status='succeeded'] .process-dot {
    background: var(--good);
  }

  .process-card[data-status='failed'] .process-dot,
  .process-card[data-status='timed-out'] .process-dot {
    background: var(--bad);
  }

  .process-summary {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
  }

  .process-command {
    display: block;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-sm);
  }

  .process-meta {
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }

  .process-status {
    color: var(--text-dim);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }

  .process-cancel {
    margin: var(--sp-2);
    margin-left: 0;
    align-self: center;
  }

  .process-loading {
    padding: 0 var(--sp-3) var(--sp-2);
    color: var(--text-faint);
  }

  .process-detail {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3);
    border-top: 1px solid var(--line);
  }

  .process-detail-error {
    padding: var(--sp-2) var(--sp-3);
    border-top: 1px solid var(--line);
  }

  .process-fact {
    display: grid;
    grid-template-columns: 5.5rem minmax(0, 1fr);
    gap: var(--sp-2);
    align-items: baseline;
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }

  .process-fact code {
    overflow-wrap: anywhere;
    color: var(--text);
    font-family: var(--font-mono);
  }

  .process-activity {
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }

  .process-actions {
    display: flex;
    justify-content: flex-end;
  }

  .process-output {
    margin: 0;
    padding: var(--sp-2);
    max-height: 12rem;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .process-warning {
    color: var(--warn);
    font-size: var(--fs-xs);
  }

  @media (width < 48rem) {
    .process-toggle {
      grid-template-columns: auto minmax(0, 1fr);
    }

    .process-status {
      grid-column: 2;
    }

    .process-cancel {
      margin-left: 0;
    }
  }
</style>
