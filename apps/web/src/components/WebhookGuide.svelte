<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { ScheduleView } from '../lib/api.ts'
  import { t } from '../lib/i18n.ts'
  import { showToast } from '../lib/view.ts'
  import {
    buildWebhookGuideModel,
    type WebhookScriptLanguage,
  } from '../lib/webhook-guide.ts'

  export let trigger: ScheduleView

  const origin = window.location.origin
  const SCRIPT_LANGUAGES: ReadonlyArray<{ key: WebhookScriptLanguage; label: string }> = [
    { key: 'shell', label: 'Shell' },
    { key: 'node', label: 'Node' },
    { key: 'python', label: 'Python' },
  ]

  let language: WebhookScriptLanguage = 'shell'
  let copied: 'code' | 'endpoint' | null = null
  let copiedForTrigger = trigger.id
  let copyTimer: ReturnType<typeof setTimeout> | null = null

  $: model = buildWebhookGuideModel(origin, trigger)
  $: script = model?.scripts[language] ?? null
  $: if (trigger.id !== copiedForTrigger) {
    copiedForTrigger = trigger.id
    copied = null
  }

  function clearCopyTimer(): void {
    if (copyTimer !== null) {
      clearTimeout(copyTimer)
      copyTimer = null
    }
  }

  function chooseLanguage(next: WebhookScriptLanguage): void {
    language = next
    copied = null
    clearCopyTimer()
  }

  async function copyText(
    value: string,
    target: 'code' | 'endpoint',
  ): Promise<void> {
    try {
      await navigator.clipboard.writeText(value)
      copied = target
      showToast($t('common.copied'))
      clearCopyTimer()
      copyTimer = setTimeout(() => {
        copied = null
        copyTimer = null
      }, 1400)
    } catch {
      copied = null
      showToast($t('schedules.webhookGuideCopyFailed'))
    }
  }

  function downloadCode(): void {
    if (script === null) return
    try {
      const blob = new Blob([script.code], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = script.fileName
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch {
      showToast($t('schedules.webhookGuideDownloadFailed'))
    }
  }

  onDestroy(clearCopyTimer)
</script>

{#if model !== null && script !== null}
  <section
    class="card webhook-guide"
    data-webhook-guide={trigger.enabled ? 'enabled' : 'disabled'}
    aria-labelledby={`webhook-guide-title-${trigger.id}`}
  >
    <header class="guide-head">
      <span class="method-mark" aria-hidden="true">POST</span>
      <div class="guide-heading">
        <div class="guide-title-line">
          <h3 id={`webhook-guide-title-${trigger.id}`}>
            {$t('schedules.webhookGuideTitle')}
          </h3>
          {#if trigger.enabled}
            <span class="badge badge--sm good">{$t('schedules.webhookGuideReady')}</span>
          {:else}
            <span class="badge badge--sm warn">{$t('schedules.disabled')}</span>
          {/if}
        </div>
        <p>{$t('schedules.webhookGuideIntro')}</p>
      </div>
    </header>

    {#if !trigger.enabled}
      <div class="notice warn guide-warning">
        {$t('schedules.webhookGuidePausedHint')}
      </div>
    {/if}

    <div class="endpoint-block">
      <span class="field-label">{$t('schedules.webhookGuideEndpoint')}</span>
      <div class="endpoint-row">
        <code data-webhook-guide-endpoint>{model.endpoint}</code>
        <button
          type="button"
          class="btn btn--secondary btn--sm"
          onclick={() => void copyText(model.endpoint, 'endpoint')}
        >
          {copied === 'endpoint'
            ? $t('common.copied')
            : $t('schedules.webhookGuideCopyEndpoint')}
        </button>
      </div>
    </div>

    <div class="script-meta">
      <code>{script.fileName}</code>
      <span>{$t('schedules.webhookGuideRunNote')}</span>
    </div>

    <div class="code-box">
      <div class="code-bar">
        <div
          class="code-tabs"
          role="tablist"
          aria-label={$t('schedules.webhookGuideTitle')}
        >
          {#each SCRIPT_LANGUAGES as option (option.key)}
            <button
              type="button"
              role="tab"
              class="tab code-tab"
              class:active={language === option.key}
              aria-selected={language === option.key}
              onclick={() => chooseLanguage(option.key)}
            >
              {option.label}
            </button>
          {/each}
        </div>
        <div class="code-actions">
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            onclick={() => void copyText(script.code, 'code')}
          >
            {copied === 'code'
              ? $t('common.copied')
              : $t('schedules.webhookGuideCopyCode')}
          </button>
          <button type="button" class="btn btn--ghost btn--sm" onclick={downloadCode}>
            {$t('schedules.webhookGuideDownload')}
          </button>
        </div>
      </div>
      <pre><code>{script.code}</code></pre>
    </div>

    <div class="guide-notes">
      {#if model.secretEnv !== null}
        <p>
          {$t('schedules.webhookGuideSecretNote', { env: model.secretEnv })}
        </p>
      {:else}
        <p>{$t('schedules.webhookGuideNoSecretNote')}</p>
      {/if}
      <details class="guide-details">
        <summary>{$t('schedules.webhookGuideHeaders')}</summary>
        <div class="params">
          <div class="param-row">
            <code>{model.eventHeader}</code>
            <span>
              {$t('schedules.webhookGuideEventHeaderNote', {
                header: model.eventHeader,
              })}
            </span>
          </div>
          <div class="param-row">
            <code>{model.deliveryHeader}</code>
            <span>
              {$t('schedules.webhookGuideDeliveryHeaderNote', {
                header: model.deliveryHeader,
              })}
            </span>
          </div>
          {#if model.secretEnv !== null}
            <div class="param-row">
              <code>{model.signatureHeader}</code>
              <span>
                {$t('schedules.webhookGuideSignatureHeaderNote', {
                  header: model.signatureHeader,
                })}
              </span>
            </div>
          {/if}
          <div class="param-row">
            <code>body</code>
            <span>
              {$t('schedules.webhookGuideBodyVars', {
                field: 'repo',
                expression: '{{repo}}',
              })}
            </span>
          </div>
        </div>
      </details>
    </div>

    <div class="responses">
      <h4>{$t('schedules.webhookGuideResponses')}</h4>
      <div class="response-grid">
        <div class="response-item">
          <code class="response-code">202</code>
          <span>{$t('schedules.webhookGuideResponseAccepted')}</span>
        </div>
        <div class="response-item">
          <code class="response-code muted">202</code>
          <span>{$t('schedules.webhookGuideResponseDuplicate')}</span>
        </div>
        <div class="response-item">
          <code class="response-code warn">400</code>
          <span>{$t('schedules.webhookGuideResponseInvalid')}</span>
        </div>
        <div class="response-item">
          <code class="response-code warn">401</code>
          <span>{$t('schedules.webhookGuideResponseUnauthorized')}</span>
        </div>
        <div class="response-item">
          <code class="response-code warn">404</code>
          <span>{$t('schedules.webhookGuideResponseNotFound')}</span>
        </div>
        {#if model.secretEnv !== null}
          <div class="response-item">
            <code class="response-code warn">503</code>
            <span>{$t('schedules.webhookGuideResponseSecretUnavailable')}</span>
          </div>
        {/if}
      </div>
    </div>
  </section>
{/if}

<style>
  .webhook-guide {
    margin: 0;
  }

  .guide-head {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
  }

  .method-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 48px;
    height: 30px;
    padding: 0 var(--sp-2);
    border-radius: var(--radius-md);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 700;
  }

  .guide-heading {
    min-width: 0;
    flex: 1;
  }

  .guide-title-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }

  .guide-title-line h3 {
    margin: 0;
  }

  .guide-heading p {
    margin: var(--sp-1) 0 0;
    color: var(--text-faint);
    font-size: var(--fs-sm);
  }

  .guide-warning {
    margin-top: var(--sp-3);
  }

  .endpoint-block {
    margin-top: var(--sp-4);
  }

  .field-label {
    display: block;
    margin-bottom: var(--sp-1);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    font-weight: 600;
  }

  .endpoint-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }

  .endpoint-row code {
    min-width: 0;
    flex: 1;
    padding: var(--sp-2) var(--sp-3);
    overflow-x: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    color: var(--text);
    background: var(--panel);
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    white-space: nowrap;
  }

  .endpoint-row button {
    flex: 0 0 auto;
  }

  .script-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }

  .script-meta code {
    color: var(--text-dim);
    font-family: var(--font-mono);
  }

  .code-box {
    overflow: hidden;
    margin-top: var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
  }

  .code-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    min-height: 38px;
    padding: var(--sp-1) var(--sp-2) var(--sp-1) var(--sp-3);
    border-bottom: 1px solid var(--line);
  }

  .code-tabs {
    display: flex;
    align-self: stretch;
    gap: var(--sp-3);
  }

  .code-tab {
    position: relative;
    padding: 0 1px;
    border: 0;
    color: var(--text-faint);
    background: transparent;
    font-size: var(--fs-2xs);
    font-weight: 600;
  }

  .code-tab.active {
    color: var(--text);
  }

  .code-tab.active::after {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    height: 2px;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    background: var(--accent);
    content: '';
  }

  .code-actions {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
  }

  .code-actions .btn {
    min-height: 26px;
  }

  pre {
    max-height: 320px;
    min-height: 142px;
    margin: 0;
    padding: var(--sp-3) var(--sp-4);
    overflow: auto;
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    line-height: 1.65;
    tab-size: 2;
  }

  .guide-notes {
    margin-top: var(--sp-3);
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }

  .guide-notes > p {
    margin: 0;
  }

  .guide-details {
    margin-top: var(--sp-2);
  }

  .guide-details summary {
    color: var(--accent);
    cursor: pointer;
    font-weight: 600;
  }

  .params {
    margin-top: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    background: var(--panel);
  }

  .param-row {
    display: grid;
    grid-template-columns: minmax(110px, 36%) 1fr;
    gap: var(--sp-2);
    padding: var(--sp-2) 0;
    color: var(--text-faint);
    line-height: 1.5;
  }

  .param-row + .param-row {
    border-top: 1px solid var(--line);
  }

  .param-row code {
    overflow-wrap: anywhere;
    color: var(--text-dim);
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
  }

  .responses {
    margin-top: var(--sp-4);
  }

  .responses h4 {
    margin: 0 0 var(--sp-2);
  }

  .response-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: var(--sp-2);
  }

  .response-item {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
    padding: var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }

  .response-code {
    flex: 0 0 auto;
    padding: 1px var(--sp-1);
    border-radius: var(--radius-sm);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
    font-family: var(--font-mono);
    font-weight: 700;
  }

  .response-code.muted {
    color: var(--text-dim);
    background: var(--panel);
  }

  .response-code.warn {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 10%, var(--surface));
  }

  @media (width < 48rem) {
    .endpoint-row {
      align-items: stretch;
      flex-direction: column;
    }

    .param-row {
      grid-template-columns: 1fr;
      gap: var(--sp-1);
    }
  }
</style>
