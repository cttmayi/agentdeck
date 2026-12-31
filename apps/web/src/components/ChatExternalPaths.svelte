<script lang="ts">
  import { tick } from 'svelte'
  import { ApiError } from '../lib/api.ts'
  import { t } from '../lib/i18n.ts'

  interface ExternalPath {
    path: string
    mode: 'read' | 'write'
  }

  export let paths: readonly ExternalPath[]
  export let onchange: (path: string, mode: 'read' | 'write') => Promise<void>
  export let onadd: (path: string) => Promise<boolean>
  export let onremove: (path: string) => Promise<boolean>
  let open = true
  let modeBusy = ''
  let modeError = ''
  let removeBusy = ''
  let removeError = ''
  let addOpen = false
  let adding = false
  let draftPath = ''
  let addFeedback = ''
  let addFeedbackError = false
  let addInput: HTMLInputElement | undefined
  let knownCount = 0

  $: if (paths.length > knownCount) {
    knownCount = paths.length
    open = true
  } else if (paths.length < knownCount) {
    knownCount = paths.length
  }

  function toggle() {
    open = !open
    if (!open) {
      addOpen = false
      addFeedback = ''
    }
  }

  async function toggleAdd() {
    if (addOpen) {
      addOpen = false
      addFeedback = ''
      return
    }
    open = true
    addOpen = true
    addFeedback = ''
    await tick()
    addInput?.focus()
  }

  function cleanInput(value: string): string {
    const trimmed = value.trim()
    if (trimmed.length < 2) return trimmed
    const first = trimmed[0]
    const last = trimmed.at(-1)
    return (first === '"' && last === '"') || (first === "'" && last === "'")
      ? trimmed.slice(1, -1).trim()
      : trimmed
  }

  function addErrorMessage(error: unknown): string {
    const code =
      error instanceof ApiError && error.body !== null && typeof error.body === 'object'
        ? (error.body as { code?: unknown }).code
        : undefined
    if (code === 'external_path_missing') return $t('files.externalPathMissing')
    if (code === 'external_path_inside_workdir') return $t('files.externalPathInside')
    if (code === 'external_path_invalid') return $t('files.externalPathInvalid')
    return $t('files.externalPathAddFailed')
  }

  async function addPath(event: SubmitEvent) {
    event.preventDefault()
    if (adding) return
    const path = cleanInput(draftPath)
    if (path === '') {
      addFeedback = $t('files.externalPathInvalid')
      addFeedbackError = true
      addInput?.focus()
      return
    }
    adding = true
    addFeedback = ''
    addFeedbackError = false
    try {
      const added = await onadd(path)
      if (!added) {
        addFeedback = $t('files.externalPathAlready')
        return
      }
      draftPath = ''
      addOpen = false
    } catch (error) {
      addFeedback = addErrorMessage(error)
      addFeedbackError = true
    } finally {
      adding = false
    }
  }

  async function change(path: string, mode: 'read' | 'write') {
    if (
      modeBusy !== '' ||
      removeBusy !== '' ||
      paths.find((item) => item.path === path)?.mode === mode
    ) {
      return
    }
    modeBusy = path
    modeError = ''
    try {
      await onchange(path, mode)
    } catch {
      modeError = $t('files.externalPathError')
    } finally {
      modeBusy = ''
    }
  }

  async function remove(path: string) {
    if (modeBusy !== '' || removeBusy !== '') return
    removeBusy = path
    removeError = ''
    try {
      await onremove(path)
    } catch {
      removeError = $t('files.externalPathRemoveFailed')
    } finally {
      removeBusy = ''
    }
  }
</script>

<section class="external-paths" data-external-paths aria-label={$t('files.externalPaths')}>
  <div class="external-head">
    <button
      type="button"
      class="btn btn--ghost btn--sm external-toggle"
      aria-expanded={open}
      onclick={toggle}
    >
      <span class="ellipsis">{$t('files.externalPaths')}</span>
      <span class="external-count">{paths.length}</span>
      <span class="external-chevron" aria-hidden="true">›</span>
    </button>
    <button
      type="button"
      class="btn btn--ghost btn--sm external-add-toggle"
      aria-expanded={addOpen}
      data-external-add-toggle
      onclick={() => void toggleAdd()}
    >{addOpen ? $t('files.externalPathClose') : `＋ ${$t('files.externalPathAdd')}`}</button
    >
  </div>
  {#if open}
    {#if addOpen}
      <form class="external-add-form" onsubmit={(event) => void addPath(event)}>
        <input
          bind:this={addInput}
          bind:value={draftPath}
          type="text"
          autocomplete="off"
          spellcheck="false"
          aria-label={$t('files.externalPathInput')}
          placeholder={$t('files.externalPathPlaceholder')}
          data-external-add-input
        />
        <button
          type="submit"
          class="btn btn--primary btn--sm"
          disabled={adding}
          data-external-add-submit
        >{adding ? $t('files.externalPathChecking') : $t('files.externalPathSubmit')}</button
        >
      </form>
      {#if addFeedback !== ''}
        <p
          class:error={addFeedbackError}
          class="external-feedback"
          role={addFeedbackError ? 'alert' : 'status'}
        >{addFeedback}</p>
      {/if}
    {/if}
    {#if modeError !== ''}
      <p class="external-error" role="alert">{modeError}</p>
    {/if}
    {#if removeError !== ''}
      <p class="external-error" role="alert">{removeError}</p>
    {/if}
    {#if paths.length > 0}
      <div class="external-list">
        {#each paths as item (item.path)}
          <div class="external-row" data-external-path={item.path}>
            <code class="external-path ellipsis" title={item.path}>{item.path}</code>
            <div
              class="view-switch"
              role="group"
              aria-label={$t('files.externalPathMode', { path: item.path })}
            >
              <button
                type="button"
                class:active={item.mode === 'read'}
                aria-pressed={item.mode === 'read'}
                disabled={modeBusy !== '' || removeBusy !== ''}
                data-external-mode="read"
                onclick={() => void change(item.path, 'read')}
              >{$t('files.externalPathRead')}</button>
              <button
                type="button"
                class:active={item.mode === 'write'}
                aria-pressed={item.mode === 'write'}
                disabled={modeBusy !== '' || removeBusy !== ''}
                data-external-mode="write"
                onclick={() => void change(item.path, 'write')}
              >{$t('files.externalPathWrite')}</button>
            </div>
            <button
              type="button"
              class="external-remove"
              disabled={modeBusy !== '' || removeBusy !== ''}
              aria-label={$t('files.externalPathRemoveLabel', { path: item.path })}
              title={$t('files.externalPathRemove')}
              data-external-remove
              onclick={() => void remove(item.path)}
            >{$t('files.externalPathRemove')}</button>
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</section>

<style>
  .external-paths {
    flex: 0 0 auto;
    border-top: 1px solid var(--line);
    background: var(--surface);
  }

  .external-head {
    display: flex;
    align-items: center;
    min-width: 0;
  }

  .external-toggle {
    flex: 1 1 auto;
    min-width: 0;
    gap: var(--sp-1);
    justify-content: flex-start;
  }

  .external-add-toggle {
    flex: none;
    margin-right: var(--sp-1);
    white-space: nowrap;
  }

  .external-count {
    display: grid;
    flex: none;
    min-width: 1.2rem;
    height: 1.2rem;
    place-items: center;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: var(--fs-2xs);
  }

  .external-chevron {
    flex: none;
    transform: rotate(90deg);
    transition: transform 120ms ease;
  }

  .external-toggle[aria-expanded='false'] .external-chevron {
    transform: none;
  }

  .external-add-form {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    padding: var(--sp-1) var(--sp-2);
    border-top: 1px solid var(--line);
  }

  .external-add-form input {
    flex: 1 1 auto;
    min-width: 0;
    height: 1.75rem;
  }

  .external-add-form button {
    flex: none;
    white-space: nowrap;
  }

  .external-list {
    max-height: 9rem;
    overflow-y: auto;
    border-top: 1px solid var(--line);
  }

  .external-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 1.9rem;
    padding: var(--sp-1) var(--sp-2);
  }

  .external-row + .external-row {
    border-top: 1px solid var(--line);
  }

  .external-path {
    flex: 1 1 auto;
    color: var(--text-dim);
    font-size: var(--fs-2xs);
  }

  .view-switch {
    flex: 0 0 auto;
  }

  .external-remove {
    flex: none;
    padding: 0 var(--sp-1);
    border: 0;
    background: transparent;
    color: var(--text-faint);
    font: inherit;
    font-size: var(--fs-2xs);
    cursor: pointer;
  }

  .external-remove:hover:not(:disabled) {
    color: var(--bad);
  }

  .external-remove:disabled {
    cursor: default;
    opacity: 0.5;
  }

  .external-error,
  .external-feedback {
    margin: 0;
    padding: 0 var(--sp-2) var(--sp-1);
    color: var(--warn);
    font-size: var(--fs-2xs);
  }

  .external-feedback:not(.error) {
    color: var(--text-dim);
  }
</style>
