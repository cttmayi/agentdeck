<script lang="ts">
  import { ChatBubble, Modal } from '@agentdeck/ui/components'
  import { readApi, type RunMessage, type RunSummary } from '../lib/api.ts'
  import { finalResultText } from '../lib/final-output.ts'
  import { markdownHtmlMode } from '../lib/markdown-html.ts'
  import { renderMarkdown } from '../lib/markdown.ts'
  import { isTerminalRunStatus } from '../lib/run-status.ts'
  import {
    taskRunDurationMs,
    taskRunLastText,
    taskRunSourceKey,
    taskRunToolCount,
  } from '../lib/task-run.ts'
  import { t, tx } from '../lib/i18n.ts'
  import RunLog from './RunLog.svelte'

  export let run: RunSummary
  export let agentName: string
  export let onstop: (runId: string) => void
  export let onterminal: () => void

  let loadedFor = ''
  let output = ''
  let toolCount = 0
  let loadState: 'idle' | 'loading' | 'ready' | 'error' = 'idle'
  let loadError = ''
  let detailOpen = false

  $: terminal = isTerminalRunStatus(run.status)
  $: sourceKey = taskRunSourceKey(run)
  $: durationMs = taskRunDurationMs(run)
  $: resultText = finalResultText(output, true)
  $: rendered = resultText === ''
    ? ''
    : renderMarkdown(resultText, {
        html: $markdownHtmlMode,
        resolveAsset: (href) =>
          /^[a-z][a-z0-9+.-]*:/i.test(href)
            ? href
            : `/api/runs/${run.runId}/file?path=${encodeURIComponent(href)}`,
      })
  $: failureText = run.failureMessage ?? run.failureReason ?? ''

  $: if (terminal && loadedFor !== run.runId) {
    const runId = run.runId
    loadedFor = runId
    loadState = 'loading'
    loadError = ''
    output = ''
    toolCount = 0
    void loadOutput(runId)
  }

  async function loadOutput(runId: string): Promise<void> {
    try {
      const out = await readApi<{ messages: RunMessage[] }>(`/api/runs/${runId}/messages`)
      if (loadedFor !== runId) return
      const messages = out.messages ?? []
      output = taskRunLastText(messages)
      toolCount = taskRunToolCount(messages)
      loadState = 'ready'
    } catch (err) {
      if (loadedFor !== runId) return
      loadError = err instanceof Error ? err.message : String(err)
      loadState = 'error'
    }
  }
</script>

<article class="task-turn" data-task-run={run.runId} data-run-status={run.status}>
  {#if run.inputText !== undefined}
    <ChatBubble role="user" who={$t('chat.you')} text={run.inputText} />
  {:else}
    <p class="input-missing faint fs-xs" data-run-input-missing>
      {$t('tasks.inputNotRecorded')}
    </p>
  {/if}

  <div class="who faint fs-xs" data-run-meta>
    <span>{agentName}</span>
    {#if run.kind === 'review'}
      <span class="source-tag">{$t('tasks.kindReview')}</span>
    {/if}
    {#if sourceKey !== null}
      <span class="source-tag">{$t(sourceKey)}</span>
    {/if}
    {#if terminal}
      {#if toolCount > 0}
        <span>· {$t('chat.toolsUsed', { count: toolCount })}</span>
      {/if}
      {#if durationMs !== null}
        <span>· {$t('chat.duration', { seconds: Math.round(durationMs / 1000) })}</span>
      {/if}
      <button
        type="button"
        class="btn btn--link btn--quiet"
        data-run-detail
        onclick={() => (detailOpen = true)}
      >{$t('tasks.viewProcess')}</button>
    {:else}
      <span
        class="run-spinner"
        role="status"
        aria-label={$t('chat.running')}
        title={`${agentName} · ${$t('chat.running')}`}
      ></span>
      <button
        type="button"
        class="btn btn--ghost stop"
        data-run-stop
        onclick={() => onstop(run.runId)}
      >{$t('chat.stop')}</button>
    {/if}
  </div>

  {#if !terminal}
    <RunLog runId={run.runId} onterminal={onterminal} />
  {:else}
    {#if loadState === 'loading'}
      <div class="skeleton skeleton--block" aria-label={$t('tasks.loadingOutput')}></div>
    {:else if loadState === 'error'}
      <p class="notice bad">{$t('tasks.loadOutputFailed')} — {loadError}</p>
    {:else if rendered !== ''}
      <div class="bubble-link-host">
        <ChatBubble role="agent" html={rendered} />
      </div>
    {:else if run.status === 'completed'}
      <p class="faint fs-xs">{$t('tasks.noTextOutput')}</p>
    {/if}

    {#if run.status === 'failed'}
      <p class="notice bad" data-run-failure>
        <strong>{$t('tasks.runFailed')}</strong>{#if failureText !== ''} — {failureText}{/if}
      </p>
    {:else if run.status === 'cancelled'}
      <p class="faint fs-xs">{$t('tasks.runCancelled')}</p>
    {/if}
  {/if}
</article>

<Modal
  open={detailOpen}
  title={$t('tasks.viewProcess')}
  size="full"
  fillBody
  fillHeight
  closeLabel={$t('common.close')}
  ariaLabel={$t('tasks.viewProcess')}
  onclose={() => (detailOpen = false)}
>
  <div class="run-detail">
    <RunLog runId={run.runId} fill />
  </div>
</Modal>

<style>
  .task-turn {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }

  .input-missing {
    align-self: flex-end;
    max-width: 85%;
    margin: 0;
    padding: var(--sp-1) var(--sp-3);
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius);
    background: var(--surface);
  }

  .who {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    min-height: 1.5rem;
  }

  .source-tag {
    padding: 0 var(--sp-1);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    color: var(--text-dim);
  }

  .run-spinner {
    width: 0.8rem;
    height: 0.8rem;
    border: 2px solid var(--line-strong);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: run-spin 0.8s linear infinite;
  }

  .stop {
    margin-left: auto;
  }

  .run-detail {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }

  @keyframes run-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
