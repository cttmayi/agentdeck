<script lang="ts">
  import { t } from '../lib/i18n.ts'

  interface ExternalPath {
    path: string
    mode: 'read' | 'write'
  }

  export let paths: readonly ExternalPath[]
  export let onchange: (path: string, mode: 'read' | 'write') => Promise<void>
  let open = true
  let busy = ''
  let error = ''
  let knownCount = 0

  $: if (paths.length > knownCount) {
    knownCount = paths.length
    open = true
  } else if (paths.length < knownCount) {
    knownCount = paths.length
  }

  async function change(path: string, mode: 'read' | 'write') {
    if (busy !== '' || paths.find((item) => item.path === path)?.mode === mode) return
    busy = path
    error = ''
    try {
      await onchange(path, mode)
    } catch {
      error = $t('files.externalPathError')
    } finally {
      busy = ''
    }
  }
</script>

<section class="external-paths" data-external-paths aria-label={$t('files.externalPaths')}>
  <button
    type="button"
    class="btn btn--ghost btn--sm external-head"
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    <span>{$t('files.externalPaths')}</span>
    <span class="external-count">{paths.length}</span>
    <span class="external-chevron" aria-hidden="true">›</span>
  </button>
  {#if error !== ''}
    <p class="external-error" role="alert">{$t('files.externalPathError')}</p>
  {/if}
  {#if open}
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
              disabled={busy !== ''}
              data-external-mode="read"
              onclick={() => void change(item.path, 'read')}
            >{$t('files.externalPathRead')}</button>
            <button
              type="button"
              class:active={item.mode === 'write'}
              aria-pressed={item.mode === 'write'}
              disabled={busy !== ''}
              data-external-mode="write"
              onclick={() => void change(item.path, 'write')}
            >{$t('files.externalPathWrite')}</button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</section>

<style>
  .external-paths {
    flex: 0 0 auto;
    border-top: 1px solid var(--line);
    background: var(--surface);
  }

  .external-head {
    width: 100%;
    gap: var(--sp-1);
    justify-content: flex-start;
  }

  .external-count {
    display: grid;
    min-width: 1.2rem;
    height: 1.2rem;
    place-items: center;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: var(--fs-2xs);
  }

  .external-chevron {
    margin-left: auto;
    transform: rotate(90deg);
    transition: transform 120ms ease;
  }

  .external-head[aria-expanded='false'] .external-chevron {
    transform: none;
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

  .external-error {
    margin: 0;
    padding: 0 var(--sp-2) var(--sp-1);
    color: var(--warn);
    font-size: var(--fs-2xs);
  }
</style>
