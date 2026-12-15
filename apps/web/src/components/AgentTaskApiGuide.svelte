<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { Agent } from '../lib/api.ts'
  import { agentTaskApiState, buildAgentTaskApiExamples } from '../lib/agent-task-api.ts'
  import { t } from '../lib/i18n.ts'
  import { showToast } from '../lib/view.ts'

  export let agent: Agent

  const origin = window.location.origin
  let language: 'curl' | 'javascript' = 'curl'
  let copied = false
  let copyTimer: ReturnType<typeof setTimeout> | null = null

  $: state = agentTaskApiState(agent)
  $: examples = buildAgentTaskApiExamples(origin, agent.id)
  $: code = language === 'curl' ? examples.curl : examples.javascript

  function chooseLanguage(next: 'curl' | 'javascript'): void {
    language = next
    copied = false
  }

  async function copyCode(): Promise<void> {
    try {
      await navigator.clipboard.writeText(code)
      copied = true
      showToast($t('common.copied'))
      if (copyTimer !== null) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => (copied = false), 1400)
    } catch {
      copied = false
      showToast($t('agents.taskApiCopyFailed'))
    }
  }

  onDestroy(() => {
    if (copyTimer !== null) clearTimeout(copyTimer)
  })
</script>

<section class="card task-api" data-agent-task-api={state} aria-labelledby="agent-task-api-title">
  <header class="api-head">
    <span class="code-mark" aria-hidden="true">&lt;/&gt;</span>
    <div class="api-heading">
      <div class="api-title-line">
        <h3 id="agent-task-api-title">{$t('agents.taskApiTitle')}</h3>
        {#if state === 'callable'}
          <span class="badge badge--sm good">{$t('agents.taskApiCallable')}</span>
        {:else if state === 'disabled'}
          <span class="badge badge--sm warn">{$t('agents.taskApiDisabledBadge')}</span>
        {:else}
          <span class="badge badge--sm muted">{$t('agents.taskApiPlatformBadge')}</span>
        {/if}
      </div>
      <p>
        {#if state === 'callable'}
          {$t('agents.taskApiCallableIntro')}
        {:else if state === 'disabled'}
          {$t('agents.taskApiDisabledIntro')}
        {:else}
          {$t('agents.taskApiPlatformIntro')}
        {/if}
      </p>
    </div>
  </header>

  {#if state === 'callable'}
    <div class="api-body">
      <div class="api-meta">
        <span class="meta-item"
          ><b>{$t('agents.taskApiMetaAgent')}</b><code class="ellipsis">{agent.id}</code></span
        >
        <span class="meta-item"><b>{$t('agents.taskApiMetaLocal')}</b></span>
        <span class="meta-item"><b>{$t('agents.taskApiMetaRecord')}</b></span>
      </div>

      <div class="code-box">
        <div class="code-bar">
          <div class="code-tabs" role="tablist" aria-label={$t('agents.taskApiTitle')}>
            <button
              type="button"
              role="tab"
              class="tab code-tab"
              class:active={language === 'curl'}
              aria-selected={language === 'curl'}
              onclick={() => chooseLanguage('curl')}>curl</button
            >
            <button
              type="button"
              role="tab"
              class="tab code-tab"
              class:active={language === 'javascript'}
              aria-selected={language === 'javascript'}
              onclick={() => chooseLanguage('javascript')}>JavaScript</button
            >
          </div>
          <button type="button" class="btn btn--secondary btn--sm copy-btn" onclick={() => void copyCode()}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
              <rect x="5.2" y="5.2" width="7.3" height="7.3" rx="1.2"></rect>
              <path d="M10.8 5.2V4.5a1.3 1.3 0 0 0-1.3-1.3H4.5a1.3 1.3 0 0 0-1.3 1.3v5a1.3 1.3 0 0 0 1.3 1.3h.7"></path>
            </svg>
            {copied ? $t('common.copied') : $t('agents.taskApiCopy')}
          </button>
        </div>
        <pre><code>{code}</code></pre>
      </div>

      <div class="api-results">
        <div class="result-item"><span class="result-code">200</span><span>{$t('agents.taskApiStatusDone')}</span></div>
        <div class="result-item"><span class="result-code warn">202</span><span>{$t('agents.taskApiStatusPoll')}</span></div>
      </div>

      <div class="api-foot">
        <p>{$t('agents.taskApiWait')}</p>
        <details>
          <summary>{$t('agents.taskApiParams')}</summary>
          <div class="params">
            <div class="param-row"><code>workDir</code><span>{$t('agents.taskApiParamWorkDir')}</span></div>
            <div class="param-row"><code>wait</code><span>{$t('agents.taskApiParamWait')}</span></div>
            <div class="param-row"><code>maxTurns</code><span>{$t('agents.taskApiParamMaxTurns')}</span></div>
            <div class="param-row"><code>Idempotency-Key</code><span>{$t('agents.taskApiParamKey')}</span></div>
          </div>
        </details>
      </div>

      <div class="api-notes">
        <span>{$t('agents.taskApiSavedNote')}</span>
        <span>{$t('agents.taskApiLocalNote')}</span>
      </div>
    </div>
  {:else}
    <div class="api-off">
      <div class="off-box">
        <span class="off-mark" aria-hidden="true">!</span>
        <div>
          {#if state === 'disabled'}
            <h4>{$t('agents.taskApiDisabledTitle')}</h4>
            <p>{$t('agents.taskApiDisabledBody')}</p>
          {:else}
            <h4>{$t('agents.taskApiPlatformTitle')}</h4>
            <p>{$t('agents.taskApiPlatformBody')}</p>
          {/if}
        </div>
      </div>
      <p class="off-note">
        {state === 'disabled' ? $t('agents.taskApiDisabledNote') : $t('agents.taskApiPlatformNote')}
      </p>
    </div>
  {/if}
</section>

<style>
  .task-api {
    margin-top: var(--sp-4);
    padding: var(--sp-4);
  }

  .api-head {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
  }

  .code-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    flex: 0 0 auto;
    border-radius: var(--radius-md);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    font-weight: 700;
  }

  .api-heading {
    min-width: 0;
    flex: 1;
  }

  .api-title-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }

  .api-heading h3 {
    margin: 0;
  }

  .api-heading p {
    margin: var(--sp-1) 0 0;
    color: var(--text-faint);
    font-size: var(--fs-sm);
  }

  .api-body {
    margin-top: var(--sp-3);
  }

  .api-meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }

  .meta-item {
    display: inline-flex;
    align-items: baseline;
    gap: var(--sp-1);
    max-width: 100%;
    padding: var(--sp-1) var(--sp-2);
    border-radius: var(--radius-md);
    color: var(--text-faint);
    background: var(--panel);
    font-size: var(--fs-2xs);
  }

  .meta-item b {
    color: var(--text-dim);
    font-weight: 600;
  }

  .meta-item code {
    color: var(--text-dim);
    font-family: var(--font-mono);
  }

  .code-box {
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
  }

  .code-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    min-height: 38px;
    padding: 0 var(--sp-2) 0 var(--sp-3);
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

  .copy-btn {
    min-height: 26px;
  }

  .copy-btn svg {
    width: 13px;
    height: 13px;
  }

  pre {
    min-height: 142px;
    margin: 0;
    padding: var(--sp-3) var(--sp-4);
    overflow-x: auto;
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
    line-height: 1.65;
    tab-size: 2;
  }

  .api-results {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }

  .result-item {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }

  .result-code {
    flex: 0 0 auto;
    padding: 1px var(--sp-1);
    border-radius: var(--radius-sm);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
    font-family: var(--font-mono);
    font-weight: 700;
  }

  .result-code.warn {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 10%, var(--surface));
  }

  .api-foot {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-4);
    margin-top: var(--sp-3);
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }

  .api-foot p {
    margin: 0;
  }

  details {
    flex: 0 0 auto;
  }

  summary {
    color: var(--accent);
    cursor: pointer;
    font-weight: 600;
  }

  .params {
    width: min(370px, 70vw);
    margin-top: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    background: var(--panel);
  }

  .param-row {
    display: grid;
    grid-template-columns: 100px 1fr;
    gap: var(--sp-2);
    padding: var(--sp-1) 0;
    color: var(--text-faint);
  }

  .param-row + .param-row {
    border-top: 1px solid var(--line);
  }

  .param-row code {
    color: var(--text-dim);
    font-family: var(--font-mono);
    font-size: var(--fs-2xs);
  }

  .api-notes {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--sp-2) var(--sp-4);
    margin-top: var(--sp-3);
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }

  .api-off {
    margin-top: var(--sp-3);
  }

  .off-box {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: var(--sp-3);
    border: 1px solid color-mix(in srgb, var(--warn) 26%, var(--line));
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--warn) 8%, var(--surface));
  }

  .off-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    flex: 0 0 auto;
    border-radius: var(--radius-pill);
    color: var(--warn);
    background: var(--surface);
    font-size: var(--fs-xs);
    font-weight: 700;
  }

  .off-box h4 {
    margin: 0 0 var(--sp-1);
  }

  .off-box p {
    margin: 0;
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }

  .off-note {
    margin: var(--sp-2) var(--sp-1) 0;
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }
</style>
