<script lang="ts">
  import type { WebTextId } from '@agentdeck/i18n'
  import { t } from '../lib/i18n.ts'
  import type { Agent } from '../lib/api.ts'
  import { renderMarkdown } from '../lib/markdown.ts'
  import { enhanceMarkdownAction } from '../lib/markdown-enhance.ts'
  import { markdownHtmlMode } from '../lib/markdown-html.ts'
  import type { TeamState, TeamTaskAccess, TeamWorktreePolicy } from '../lib/team.ts'

  export let state: TeamState
  export let agents: Agent[] = []
  export let busyAction: 'confirm' | 'prepare' | 'inspect' | 'readonly' | 'cancel' | '' = ''
  export let error = ''
  export let worktreeIssue = ''
  export let readOnlyReview = false
  export let onconfirm: () => void = () => {}
  export let onprepare: () => void = () => {}
  export let onreadonly: () => void = () => {}
  export let oninspect: () => void = () => {}
  export let oncancel: () => void = () => {}

  function agentName(agentId: string): string {
    return agents.find((agent) => agent.id === agentId)?.name ?? $t('chat.team.unknownAgent')
  }

  function accessKey(access: TeamTaskAccess): WebTextId {
    return access === 'read-only' ? 'chat.team.accessReadOnly' : 'chat.team.accessWrite'
  }

  function worktreeKey(policy: TeamWorktreePolicy): WebTextId {
    if (policy === 'git-worktree') return 'chat.team.worktreeGit'
    return policy === 'explicit' ? 'chat.team.worktreeExplicit' : 'chat.team.worktreeInherit'
  }

  function proposedGroupName(groupId: string): string {
    return state.proposal.groups.find((group) => group.id === groupId)?.name ?? groupId
  }

  function permissionLabel(): string {
    if (state.proposal.workerPermissionMode === 'auto') return $t('chat.team.permissionAuto')
    if (state.proposal.workerPermissionMode === 'bypass') return $t('chat.team.permissionBypass')
    return $t('chat.team.permissionInherit')
  }

  $: busy = busyAction !== ''
  $: renderedSummary = renderMarkdown(state.proposal.summary, { html: $markdownHtmlMode })
</script>

<section class="card team-proposal" data-team-proposal={state.id}>
  <header class="team-proposal-head">
    <div class="team-proposal-mark" aria-hidden="true">⇄</div>
    <div class="team-proposal-copy">
      <div class="team-proposal-title-row">
        <strong>{state.proposal.title}</strong>
        <span class="badge badge--accent">{$t('chat.team.proposalPending')}</span>
      </div>
      <span class="faint fs-xs">
        {$t('chat.team.proposalMeta', {
          groups: String(state.proposal.groups.length),
          tasks: String(state.proposal.tasks.length),
        })}
      </span>
    </div>
  </header>

  <div class="team-proposal-body">
    <article class="markdown team-proposal-summary" use:enhanceMarkdownAction>
      {@html renderedSummary}
    </article>

    <div class="team-proposal-groups">
      {#each state.proposal.groups as group (group.id)}
        <div class="team-proposal-group">
          <div class="team-proposal-group-copy">
            <div class="team-proposal-group-title">
              <strong>{group.name}</strong>
              <span>{$t('chat.team.groupBasedOn', { name: agentName(group.agentId) })}</span>
            </div>
            <p>
              {$t('chat.team.groupCapacity', {
                members: String(group.memberCount),
                concurrency: String(group.concurrencyLimit),
              })}
              · {$t(accessKey(group.access))}
              · {$t(worktreeKey(group.worktreePolicy))}
            </p>
          </div>
        </div>
      {/each}
    </div>

    {#if state.proposal.tasks.length > 0}
      <details class="team-proposal-tasks">
        <summary>{$t('chat.team.tasksTitle', { count: String(state.proposal.tasks.length) })}</summary>
        <ul>
          {#each state.proposal.tasks as task (task.id)}
            <li>
              <span>{task.title}</span>
              <span class="faint fs-xs">
                → {proposedGroupName(task.targetGroupId)} · {$t(accessKey(task.access))}
              </span>
            </li>
          {/each}
        </ul>
      </details>
    {/if}

    <p class="team-proposal-limit faint fs-xs">
      {$t('chat.team.limit', {
        count: String(state.proposal.maxConcurrentMembers),
        permission: permissionLabel(),
      })}
    </p>

    {#if worktreeIssue !== ''}
      <section class="notice warn team-proposal-worktree" data-team-worktree-issue>
        <div class="team-proposal-worktree-copy">
          <strong>{$t('chat.team.worktreeIssueTitle')}</strong>
          <p>{$t('chat.team.worktreeIssueExplanation')}</p>
          <p class="faint fs-xs">{worktreeIssue}</p>
        </div>
        <div class="team-proposal-worktree-actions">
          <button
            type="button"
            class="btn btn--primary btn--sm"
            data-team-worktree-prepare={state.id}
            disabled={busy}
            onclick={onprepare}
          >{busyAction === 'prepare'
            ? $t('chat.team.worktreePreparing')
            : $t('chat.team.worktreePrepare')}</button>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-team-worktree-readonly={state.id}
            disabled={busy}
            onclick={onreadonly}
          >{busyAction === 'readonly'
            ? $t('chat.team.worktreeReadOnlyBusy')
            : $t('chat.team.worktreeReadOnly')}</button>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-team-worktree-inspect={state.id}
            disabled={busy}
            onclick={oninspect}
          >{busyAction === 'inspect'
            ? $t('chat.team.worktreeInspecting')
            : $t('chat.team.worktreeInspect')}</button>
        </div>
      </section>
    {/if}

    {#if readOnlyReview}
      <p class="notice warn" data-team-readonly-review>{$t('chat.team.readOnlyReview')}</p>
    {/if}

    {#if error !== ''}
      <p class="notice bad" data-team-proposal-error>{error}</p>
    {/if}
  </div>

  <footer class="team-proposal-actions">
    {#if worktreeIssue === ''}
      <button
        type="button"
        class="btn btn--primary"
        data-team-confirm={state.id}
        disabled={busy}
        onclick={onconfirm}
      >{busyAction === 'confirm'
        ? $t('chat.team.confirming')
        : readOnlyReview
          ? $t('chat.team.confirmReadOnly')
          : $t('chat.team.confirm')}</button>
    {/if}
    <button
      type="button"
      class="btn btn--secondary"
      data-team-cancel={state.id}
      disabled={busy}
      onclick={oncancel}
    >{busyAction === 'cancel' ? $t('chat.team.cancelling') : $t('chat.team.decline')}</button>
  </footer>
</section>

<style>
  .team-proposal {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-color: color-mix(in srgb, var(--accent) 35%, var(--line-strong));
  }

  .team-proposal-head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-bottom: 1px solid var(--line);
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
  }

  .team-proposal-mark {
    display: grid;
    width: 2rem;
    height: 2rem;
    flex: none;
    place-items: center;
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--accent) 14%, var(--surface));
    color: var(--accent);
    font-weight: 700;
  }

  .team-proposal-copy {
    min-width: 0;
    flex: 1;
  }

  .team-proposal-title-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }

  .team-proposal-body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
  }

  .team-proposal-summary {
    margin: 0;
    color: var(--text-dim);
    font-size: var(--fs-sm);
    line-height: 1.65;
  }

  .team-proposal-summary :global(p) {
    margin: 0 0 var(--sp-2);
  }

  .team-proposal-summary :global(ul),
  .team-proposal-summary :global(ol) {
    margin-bottom: var(--sp-2);
  }

  .team-proposal-summary :global(p:last-child),
  .team-proposal-summary :global(ul:last-child),
  .team-proposal-summary :global(ol:last-child) {
    margin-bottom: 0;
  }

  .team-proposal-groups {
    display: grid;
    gap: var(--sp-2);
  }

  .team-proposal-group {
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--panel) 38%, var(--surface));
  }

  .team-proposal-group-copy {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px var(--sp-2);
    min-width: 0;
  }

  .team-proposal-group-title {
    display: flex;
    flex: 0 0 auto;
    max-width: 100%;
    min-width: 0;
    align-items: baseline;
    gap: var(--sp-2);
  }

  .team-proposal-group-title strong {
    flex: 0 0 auto;
  }

  .team-proposal-group-title span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-proposal-group-title span,
  .team-proposal-group-copy p {
    color: var(--text-faint);
  }

  .team-proposal-group-copy p {
    margin: 0;
    flex: 0 0 auto;
    max-width: 100%;
    overflow: hidden;
    font-size: var(--fs-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-proposal-tasks summary {
    cursor: pointer;
    color: var(--text-dim);
    font-size: var(--fs-sm);
  }

  .team-proposal-tasks ul {
    display: grid;
    gap: var(--sp-2);
    padding-left: var(--sp-5);
    margin: var(--sp-2) 0 0;
  }

  .team-proposal-tasks li span {
    display: block;
  }

  .team-proposal-limit {
    margin: 0;
  }

  .team-proposal-worktree {
    display: grid;
    gap: var(--sp-3);
  }

  .team-proposal-worktree-copy {
    display: grid;
    gap: var(--sp-1);
  }

  .team-proposal-worktree-copy p {
    margin: 0;
  }

  .team-proposal-worktree-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }

  .team-proposal-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-4);
  }
</style>
