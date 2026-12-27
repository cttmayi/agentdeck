<script lang="ts">
  import type { WebTextId } from '@agentdeck/i18n'
  import type { TeamChatTurnView } from '../lib/api.ts'
  import { t } from '../lib/i18n.ts'
  import { renderMarkdown } from '../lib/markdown.ts'
  import { enhanceMarkdownAction } from '../lib/markdown-enhance.ts'
  import { markdownHtmlMode } from '../lib/markdown-html.ts'
  import {
    teamMessageView,
    teamTaskRootId,
    teamTaskThread,
    type TeamMessageKind,
    type TeamMessageView,
    type TeamPartyDescription,
    type TeamState,
    type TeamTaskStatus,
    type TeamTaskThreadEntry,
    type TeamTaskThreadView,
  } from '../lib/team.ts'

  type TeamProcessPart =
    | { kind: 'task'; id: string; thread: TeamTaskThreadView }
    | { kind: 'record'; id: string; view: TeamMessageView }
    | { kind: 'missing'; id: string; messageKind: TeamMessageKind }

  export let turns: TeamChatTurnView[] = []
  export let states: TeamState[] = []
  export let deliveryBusyId = ''
  export let onconfirmundelivered: (messageId: string) => void = () => {}

  function buildParts(teamTurns: TeamChatTurnView[], teamStates: TeamState[]): TeamProcessPart[] {
    const parts: TeamProcessPart[] = []
    const seenTasks = new Set<string>()
    const seenMessages = new Set<string>()
    for (const turn of teamTurns) {
      const messageId = turn.teamMessageId
      if (seenMessages.has(messageId)) continue
      seenMessages.add(messageId)
      const state =
        teamStates.find(
          (candidate) =>
            candidate.id === turn.origin.teamId &&
            candidate.messages.some((message) => message.id === messageId),
        ) ?? teamStates.find((candidate) => candidate.id === turn.origin.teamId) ?? null
      if (state === null) {
        parts.push({ kind: 'missing', id: messageId, messageKind: turn.origin.messageKind })
        continue
      }
      const rootId =
        teamTaskRootId(state, messageId) ??
        (turn.origin.messageKind === 'instruction' ? messageId : null)
      if (rootId !== null) {
        if (seenTasks.has(rootId)) continue
        seenTasks.add(rootId)
        const thread = teamTaskThread(state, rootId)
        if (thread !== null) {
          parts.push({ kind: 'task', id: rootId, thread })
          continue
        }
      }
      const view = teamMessageView([state], messageId)
      if (view !== null) parts.push({ kind: 'record', id: messageId, view })
      else parts.push({ kind: 'missing', id: messageId, messageKind: turn.origin.messageKind })
    }
    return parts
  }

  function compactText(value: string): string {
    return value
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/^\s{0,3}(?:#{1,6}|[-+*]|\d+\.)\s+/gm, '')
      .replace(/[*_~>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function truncateText(value: string, limit: number): string {
    if (value.length <= limit) return value
    return `${value.slice(0, limit).trimEnd()}…`
  }

  function entryText(entry: TeamTaskThreadEntry): string {
    return compactText(entry.message.summary?.trim() || entry.view.body || entry.message.body)
  }

  function taskTitle(thread: TeamTaskThreadView): string {
    return truncateText(entryText(thread.rootEntry) || $t('chat.team.kindInstruction'), 140)
  }

  function recordTitle(view: TeamMessageView): string {
    return truncateText(compactText(view.body) || $t('chat.team.messageUnavailable'), 140)
  }

  function clockTime(at: number): string {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }

  function exactTime(at: number): string {
    return new Date(at).toLocaleString()
  }

  function kindLabel(kind: TeamMessageKind): string {
    if (kind === 'report') return $t('chat.team.kindReport')
    if (kind === 'system') return $t('chat.team.kindSystem')
    return $t('chat.team.kindInstruction')
  }

  function taskStatusKey(status: TeamTaskStatus): WebTextId {
    if (status === 'pending') return 'chat.team.taskPending'
    if (status === 'running') return 'chat.team.taskRunning'
    if (status === 'done') return 'chat.team.outcomeDone'
    if (status === 'failed') return 'chat.team.outcomeFailed'
    if (status === 'blocked') return 'chat.team.outcomeBlocked'
    if (status === 'cancelled') return 'chat.team.deliveryCancelled'
    return 'chat.team.taskUnknown'
  }

  function taskStatusClass(status: TeamTaskStatus): string {
    if (status === 'done') return 'is-done'
    if (status === 'failed' || status === 'blocked' || status === 'unknown') return 'is-failed'
    if (status === 'pending' || status === 'running') return 'is-active'
    return 'is-muted'
  }

  function executionLabel(thread: TeamTaskThreadView): string {
    if (thread.group !== null && thread.member !== null) {
      return $t('chat.team.taskExecutedByGroup', {
        group: thread.group.name,
        member: thread.member.displayName,
      })
    }
    if (thread.member !== null) return $t('chat.team.taskCompletedBy', { member: thread.member.displayName })
    if (thread.group !== null) return $t('chat.team.taskWaitingInGroup', { group: thread.group.name })
    return $t('chat.team.taskWaitingForMember')
  }

  function taskTimeLabel(thread: TeamTaskThreadView): string {
    const time = clockTime(thread.eventAt)
    if (thread.eventKind === 'completed') return $t('chat.team.taskCompletedAt', { time })
    if (thread.eventKind === 'started') return $t('chat.team.taskStartedAt', { time })
    return $t('chat.team.taskCreatedAt', { time })
  }

  function partyLabel(party: TeamPartyDescription): string {
    if (party.kind === 'member') {
      if (party.group !== null) return `${party.group.name} · ${party.name}`
      return party.name
    }
    if (party.kind === 'group') return party.name
    if (party.kind === 'lead') return $t('chat.team.leadParty', { name: '' }).trim()
    return $t('chat.team.partySystem')
  }

  function historyEntries(thread: TeamTaskThreadView): TeamTaskThreadEntry[] {
    return thread.entries.filter(
      (entry) =>
        entry.message.messageKind !== 'instruction' &&
        entry.message.id !== thread.latestReport?.message.id,
    )
  }

  function reportSummary(entry: TeamTaskThreadEntry): string {
    return truncateText(entryText(entry), 100)
  }

  function systemRecord(entry: TeamTaskThreadEntry): boolean {
    return entry.message.messageKind === 'system'
  }

  $: parts = buildParts(turns, states)
</script>

{#each parts as part (part.id)}
  {#if part.kind === 'task'}
    {@const thread = part.thread}
    {@const history = historyEntries(thread)}
    <div
      class="team-process-step"
      data-team-message={thread.id}
      data-team-message-state={thread.latestInstruction.message.state}
      data-team-process-step="task"
      data-team-task-thread={thread.id}
    >
      <details class="process-card task-card" data-team-task-card>
        <summary class="task-summary">
          <span class="task-state {taskStatusClass(thread.status)}">
            {$t(taskStatusKey(thread.status))}
          </span>
          <span class="task-title" title={entryText(thread.rootEntry)}>{taskTitle(thread)}</span>
          <span class="task-meta">
            <span class="task-owner" title={executionLabel(thread)}>{executionLabel(thread)}</span>
            <span class="task-separator" aria-hidden="true">·</span>
            <span class="task-time" title={exactTime(thread.eventAt)}>{taskTimeLabel(thread)}</span>
          </span>
          <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </summary>

        <div class="task-details">
          {#if thread.latestReport !== null}
            <section class="task-result" data-team-task-result>
              <div class="task-section-label">{$t('chat.team.taskLatestReport')}</div>
              <article class="markdown task-markdown" use:enhanceMarkdownAction>
                {@html renderMarkdown(thread.latestReport.view.body, { html: $markdownHtmlMode })}
              </article>
            </section>
          {:else if thread.status === 'unknown'}
            <p class="task-attention">{$t('chat.team.taskNoTerminalReport')}</p>
          {/if}

          <details class="task-record" data-team-task-requirements>
            <summary class="task-record-summary">
              <span>{$t('chat.team.taskRequirements')}</span>
              <span class="faint fs-xs">
                {$t('chat.team.taskRequirementCount', {
                  count: String(thread.instructions.length),
                })}
              </span>
              <svg class="chevron chevron--small" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </summary>
            <ol class="task-record-list">
              {#each thread.instructions as entry, index (entry.message.id)}
                <li class="task-record-item">
                  <div class="task-record-head">
                    <span class="record-kind">
                      {index === 0 ? $t('chat.team.kindInstruction') : $t('chat.team.taskFollowUp')}
                    </span>
                    {#if entry.message.summary}
                      <strong>{truncateText(compactText(entry.message.summary), 100)}</strong>
                    {/if}
                    <span class="record-time" title={exactTime(entry.message.createdAt)}>
                      {clockTime(entry.message.createdAt)}
                    </span>
                  </div>
                  <article class="markdown task-markdown" use:enhanceMarkdownAction>
                    {@html renderMarkdown(entry.view.body, { html: $markdownHtmlMode })}
                  </article>
                </li>
              {/each}
            </ol>
          </details>

          {#if history.length > 0}
            <details class="task-record" data-team-task-history>
              <summary class="task-record-summary">
                <span>{$t('chat.team.taskExecutionHistory')}</span>
                <span class="faint fs-xs">
                  {$t('chat.team.taskExecutionHistoryCount', { count: String(history.length) })}
                </span>
                <svg class="chevron chevron--small" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <ol class="task-record-list">
                {#each history as entry (entry.message.id)}
                  <li class="task-record-item" data-team-message={entry.message.id}>
                    <details class="task-history-item">
                      <summary>
                        <span class="record-kind">
                          {systemRecord(entry)
                            ? $t('chat.team.taskSystemRecord')
                            : $t('chat.team.taskReportRecord')}
                        </span>
                        <span class="task-history-title">{reportSummary(entry)}</span>
                        <span class="task-history-meta">
                          {partyLabel(entry.view.sender)} · {clockTime(entry.message.createdAt)}
                        </span>
                        <svg class="chevron chevron--small" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </summary>
                      <article class="markdown task-markdown" use:enhanceMarkdownAction>
                        {@html renderMarkdown(entry.view.body, { html: $markdownHtmlMode })}
                      </article>
                    </details>
                  </li>
                {/each}
              </ol>
            </details>
          {/if}
        </div>
      </details>

      {#if thread.latestInstruction.message.state === 'delivery_unknown'}
        <div class="notice warn task-delivery-unknown">
          <span>{$t('chat.team.deliveryUnknownHint')}</span>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-team-confirm-undelivered={thread.latestInstruction.message.id}
            disabled={deliveryBusyId === thread.latestInstruction.message.id}
            onclick={() => onconfirmundelivered(thread.latestInstruction.message.id)}
          >{deliveryBusyId === thread.latestInstruction.message.id
              ? $t('chat.team.deliveryRetrying')
              : $t('chat.team.deliveryConfirmUndelivered')}</button>
        </div>
      {/if}
    </div>
  {:else if part.kind === 'record'}
    {@const view = part.view}
    <div
      class="team-process-step"
      data-team-message={part.id}
      data-team-message-state={view.lookup.message.state}
      data-team-process-step={view.lookup.message.messageKind}
    >
      <details class="process-card task-card task-card--record" data-team-worker-report>
        <summary class="task-summary">
          <span class="task-state is-muted">{kindLabel(view.lookup.message.messageKind)}</span>
          <span class="task-title" title={compactText(view.body)}>{recordTitle(view)}</span>
          <span class="task-meta">
            <span class="task-owner">{partyLabel(view.sender)}</span>
            <span class="task-separator" aria-hidden="true">·</span>
            <span class="task-time" title={exactTime(view.lookup.message.createdAt)}>
              {clockTime(view.lookup.message.createdAt)}
            </span>
          </span>
          <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </summary>
        <div class="task-details">
          <article class="markdown task-markdown" use:enhanceMarkdownAction>
            {@html renderMarkdown(view.body, { html: $markdownHtmlMode })}
          </article>
        </div>
      </details>
      {#if view.lookup.message.state === 'delivery_unknown'}
        <div class="notice warn task-delivery-unknown">
          <span>{$t('chat.team.deliveryUnknownHint')}</span>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-team-confirm-undelivered={part.id}
            disabled={deliveryBusyId === part.id}
            onclick={() => onconfirmundelivered(part.id)}
          >{deliveryBusyId === part.id
              ? $t('chat.team.deliveryRetrying')
              : $t('chat.team.deliveryConfirmUndelivered')}</button>
        </div>
      {/if}
    </div>
  {:else}
    <div class="team-process-step" data-team-message={part.id} data-team-message-state="missing">
      <div class="process-card task-card task-card--missing">
        <span class="task-state is-muted">{kindLabel(part.messageKind)}</span>
        <span class="task-title">{$t('chat.team.messageUnavailable')}</span>
      </div>
    </div>
  {/if}
{/each}

<style>
  .team-process-step {
    position: relative;
    min-width: 0;
  }

  .process-card {
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
    box-shadow: var(--shadow-1);
  }

  .task-card--record {
    box-shadow: none;
  }

  .task-card--missing {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-3);
  }

  .task-summary {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: var(--sp-2);
    padding: 10px 12px;
    cursor: pointer;
    list-style: none;
  }

  .task-summary::-webkit-details-marker {
    display: none;
  }

  .task-summary:hover {
    background: var(--surface-hover);
  }

  .task-state {
    flex: 0 0 auto;
    padding: 1px 7px;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: 10px;
    font-weight: 750;
    line-height: 1.65;
    white-space: nowrap;
  }

  .task-state.is-done {
    background: color-mix(in srgb, var(--good) 14%, transparent);
    color: var(--good);
  }

  .task-state.is-active {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
  }

  .task-state.is-failed {
    background: color-mix(in srgb, var(--bad) 12%, transparent);
    color: var(--bad);
  }

  .task-title {
    min-width: 0;
    flex: 1 1 auto;
    overflow: hidden;
    font-size: var(--fs-base);
    font-weight: 650;
    line-height: 1.45;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .task-meta {
    display: flex;
    min-width: 0;
    max-width: 48%;
    flex: 0 1 auto;
    align-items: center;
    gap: 5px;
    color: var(--text-faint);
    font-size: var(--fs-xs);
    line-height: 1.45;
    white-space: nowrap;
  }

  .task-owner {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .task-separator,
  .task-time {
    flex: 0 0 auto;
  }

  .chevron {
    width: 15px;
    height: 15px;
    flex: 0 0 auto;
    fill: none;
    stroke: var(--text-faint);
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.8;
    transition: transform 160ms ease;
  }

  .chevron--small {
    width: 13px;
    height: 13px;
  }

  details[open] > summary .chevron {
    transform: rotate(180deg);
  }

  .task-details {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-3);
    border-top: 1px solid var(--line);
  }

  .task-result {
    min-width: 0;
  }

  .task-section-label {
    margin-bottom: var(--sp-2);
    color: var(--text-faint);
    font-size: var(--fs-xs);
    font-weight: 700;
  }

  .task-markdown {
    min-width: 0;
    color: var(--text-dim);
    font-size: var(--fs-sm);
    line-height: 1.68;
    overflow-wrap: anywhere;
  }

  .task-markdown :global(p:last-child),
  .task-markdown :global(ul:last-child),
  .task-markdown :global(ol:last-child),
  .task-markdown :global(pre:last-child) {
    margin-bottom: 0;
  }

  .task-attention {
    margin: 0;
    color: var(--bad);
    font-size: var(--fs-sm);
    line-height: 1.55;
  }

  .task-record {
    min-width: 0;
    border-top: 1px solid var(--line);
    padding-top: var(--sp-3);
  }

  .task-record-summary {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    cursor: pointer;
    color: var(--text-dim);
    font-size: var(--fs-sm);
    font-weight: 650;
    list-style: none;
  }

  .task-record-summary::-webkit-details-marker {
    display: none;
  }

  .task-record-summary .chevron {
    margin-left: auto;
  }

  .task-record-list {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: var(--sp-3);
    margin: var(--sp-3) 0 0;
    padding: 0;
    list-style: none;
  }

  .task-record-item {
    min-width: 0;
    padding-left: var(--sp-3);
    border-left: 2px solid var(--line);
  }

  .task-record-head {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }

  .task-record-head strong {
    min-width: 0;
    overflow: hidden;
    color: var(--text-dim);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .record-kind {
    flex: 0 0 auto;
    color: var(--text-faint);
    font-size: var(--fs-xs);
    font-weight: 700;
  }

  .record-time {
    flex: 0 0 auto;
    margin-left: auto;
  }

  .task-history-item > summary {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: var(--sp-2);
    cursor: pointer;
    list-style: none;
  }

  .task-history-item > summary::-webkit-details-marker {
    display: none;
  }

  .task-history-title {
    min-width: 0;
    flex: 1 1 auto;
    overflow: hidden;
    color: var(--text-dim);
    font-size: var(--fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .task-history-meta {
    flex: 0 1 auto;
    overflow: hidden;
    color: var(--text-faint);
    font-size: var(--fs-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .task-history-item > .task-markdown {
    margin-top: var(--sp-3);
  }

  .task-delivery-unknown {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }

  @media (max-width: 760px) {
    .task-meta {
      max-width: 42%;
    }

    .task-owner {
      max-width: 150px;
    }

    .task-history-meta {
      display: none;
    }
  }

  @media (max-width: 560px) {
    .task-summary {
      padding: 9px 10px;
    }

    .task-time,
    .task-separator {
      display: none;
    }

    .task-meta {
      max-width: 36%;
    }

    .task-delivery-unknown {
      align-items: flex-start;
      flex-direction: column;
    }
  }
</style>
