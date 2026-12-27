<script lang="ts">
  import type { WebTextId } from '@agentdeck/i18n'
  import { t } from '../lib/i18n.ts'
  import type { Agent } from '../lib/api.ts'
  import { renderMarkdown } from '../lib/markdown.ts'
  import { enhanceMarkdownAction } from '../lib/markdown-enhance.ts'
  import { markdownHtmlMode } from '../lib/markdown-html.ts'
  import type {
    TeamChange,
    TeamChangeInstruction,
    TeamGroup,
    TeamState,
    TeamTaskAccess,
    TeamWorkerPermissionMode,
    TeamWorktreePolicy,
  } from '../lib/team.ts'

  export let state: TeamState
  export let change: TeamChange
  export let agents: Agent[] = []
  export let busyAction: 'approve' | 'decline' | 'fix' | '' = ''
  export let error = ''
  export let onapprove: () => void = () => {}
  export let ondecline: () => void = () => {}

  $: busy = busyAction !== ''
  $: renderedSummary = renderMarkdown(change.summary, { html: $markdownHtmlMode })
  $: currentPermission = state.team?.workerPermissionMode ?? state.proposal.workerPermissionMode
  $: currentConcurrency = state.team?.softLimit ?? state.proposal.maxConcurrentMembers

  function agentName(agentId: string): string {
    return agents.find((agent) => agent.id === agentId)?.name ?? $t('chat.team.unknownAgent')
  }

  function groupFor(groupId: string): TeamGroup | undefined {
    return state.groups.find((group) => group.id === groupId)
  }

  function groupName(groupId: string): string {
    return (
      groupFor(groupId)?.name ??
      state.proposal.groups.find((group) => group.id === groupId)?.name ??
      groupId
    )
  }

  function memberName(memberId: string): string {
    return state.members.find((member) => member.id === memberId)?.displayName ?? memberId
  }

  function accessKey(access: TeamTaskAccess): WebTextId {
    return access === 'read-only' ? 'chat.team.accessReadOnly' : 'chat.team.accessWrite'
  }

  function worktreeKey(policy: TeamWorktreePolicy): WebTextId {
    if (policy === 'git-worktree') return 'chat.team.worktreeGit'
    return policy === 'explicit' ? 'chat.team.worktreeExplicit' : 'chat.team.worktreeInherit'
  }

  function permissionLabel(mode: TeamWorkerPermissionMode): string {
    if (mode === 'auto') return $t('chat.team.permissionAuto')
    if (mode === 'bypass') return $t('chat.team.permissionBypass')
    return $t('chat.team.permissionInherit')
  }

  function instructionExcerpt(instruction: TeamChangeInstruction): string {
    const summary = instruction.summary?.trim() ?? ''
    if (summary !== '') return summary
    const body = instruction.body.trim().replace(/\s+/g, ' ')
    return body.length > 280 ? `${body.slice(0, 279)}…` : body
  }
</script>

<section class="card team-change" data-team-change={change.id}>
  <header class="team-change-head">
    <div class="team-change-mark" aria-hidden="true">⇄</div>
    <div class="team-change-copy">
      <div class="team-change-title-row">
        <strong>{$t('chat.team.changePending')}</strong>
        <span class="badge badge--accent">{$t('chat.team.proposalPending')}</span>
      </div>
      <span class="faint fs-xs">{$t('chat.team.changeReason', { reason: change.reason })}</span>
    </div>
  </header>

  <div class="team-change-body">
    <article class="markdown team-change-summary" use:enhanceMarkdownAction>
      {@html renderedSummary}
    </article>

    <div class="team-change-details">
      {#if change.groups.length > 0}
        <section class="team-change-section">
          <h5>{$t('chat.team.changeNewGroups')}</h5>
          <div class="team-change-groups">
            {#each change.groups as group (group.id)}
              <div class="team-change-group">
                <div class="team-change-group-info">
                  <div class="team-change-group-title">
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
        </section>
      {/if}

      {#if change.members.length > 0}
        <section class="team-change-section">
          <h5>{$t('chat.team.changeNewMembers')}</h5>
          <ul class="team-change-list">
            {#each change.members as member, index (`${member.agentId}:${member.groupId}:${index}`)}
              <li>
                <strong>{$t('chat.team.changeMemberAddition', {
                  agent: agentName(member.agentId),
                  count: String(member.count),
                  group: groupName(member.groupId),
                })}</strong>
                {#if member.role}
                  <span class="faint fs-xs">{member.role}</span>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if change.groupPatches.length > 0}
        <section class="team-change-section">
          <h5>{$t('chat.team.changeGroupAdjustments')}</h5>
          <div class="team-change-groups">
            {#each change.groupPatches as patch (patch.groupId)}
              {@const group = groupFor(patch.groupId)}
              <div class="team-change-group">
                <strong>{groupName(patch.groupId)}</strong>
                <ul class="team-change-list">
                  {#if group !== undefined && patch.capacity !== undefined}
                    <li>{$t('chat.team.changeCapacity', {
                      from: String(group.capacity),
                      to: String(patch.capacity),
                    })}</li>
                  {/if}
                  {#if group !== undefined && patch.concurrencyLimit !== undefined}
                    <li>{$t('chat.team.changeConcurrency', {
                      from: String(group.concurrencyLimit),
                      to: String(patch.concurrencyLimit),
                    })}</li>
                  {/if}
                  {#if group !== undefined && patch.access !== undefined}
                    <li>{$t('chat.team.changeAccess', {
                      from: $t(accessKey(group.access)),
                      to: $t(accessKey(patch.access)),
                    })}</li>
                  {/if}
                  {#if group !== undefined && patch.worktreePolicy !== undefined}
                    <li>{$t('chat.team.changeWorktree', {
                      from: $t(worktreeKey(group.worktreePolicy)),
                      to: $t(worktreeKey(patch.worktreePolicy)),
                    })}</li>
                  {/if}
                </ul>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      {#if change.maxConcurrentMembers !== undefined && change.maxConcurrentMembers !== currentConcurrency}
        <p class="team-change-line">
          {$t('chat.team.changeMaxConcurrency', {
            from: String(currentConcurrency),
            to: String(change.maxConcurrentMembers),
          })}
        </p>
      {/if}

      {#if change.workerPermissionMode !== undefined && change.workerPermissionMode !== currentPermission}
        <p class="team-change-line">
          {$t('chat.team.changeWorkerPermission', {
            from: permissionLabel(currentPermission),
            to: permissionLabel(change.workerPermissionMode),
          })}
        </p>
      {/if}

      {#if change.instruction !== null}
        {@const instruction = change.instruction}
        {@const access = instruction.taskAccess ?? 'read-only'}
        <section class="team-change-instruction">
          <h5>{$t('chat.team.changeInstruction', { access: $t(accessKey(access)) })}</h5>
          <span class="faint fs-xs">
            {#if instruction.recipient.kind === 'group'}
              {$t('chat.team.changeInstructionGroup', {
                group: groupName(instruction.recipient.groupId),
              })}
            {:else}
              {$t('chat.team.changeInstructionMember', {
                member: memberName(instruction.recipient.memberId),
              })}
            {/if}
          </span>
          <p>{instructionExcerpt(instruction)}</p>
        </section>
      {/if}
    </div>

    <p class="team-change-trust faint fs-xs">{$t('chat.team.changeBeforeApproval')}</p>

    {#if error !== ''}
      <p class="notice bad" data-team-change-error>{error}</p>
    {/if}
  </div>

  <footer class="team-change-actions">
    <button
      type="button"
      class="btn btn--primary"
      data-team-change-approve={change.id}
      disabled={busy}
      onclick={onapprove}
    >{busyAction === 'fix'
      ? $t('chat.team.worktreeFixing')
      : busyAction === 'approve'
        ? $t('chat.team.changeApproving')
        : $t('chat.team.changeApprove')}</button>
    <button
      type="button"
      class="btn btn--secondary"
      data-team-change-decline={change.id}
      disabled={busy}
      onclick={ondecline}
    >{busyAction === 'decline'
        ? $t('chat.team.changeDeclining')
        : $t('chat.team.changeDecline')}</button>
  </footer>
</section>

<style>
  .team-change {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-color: color-mix(in srgb, var(--accent) 35%, var(--line-strong));
  }

  .team-change-head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-bottom: 1px solid var(--line);
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
  }

  .team-change-mark {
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

  .team-change-copy {
    min-width: 0;
    flex: 1;
  }

  .team-change-title-row {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }

  .team-change-body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: var(--sp-4);
  }

  .team-change-summary {
    margin: 0;
    color: var(--text-dim);
    font-size: var(--fs-sm);
    line-height: 1.65;
  }

  .team-change-summary :global(p) {
    margin: 0 0 var(--sp-2);
  }

  .team-change-summary :global(p:last-child),
  .team-change-summary :global(ul:last-child),
  .team-change-summary :global(ol:last-child) {
    margin-bottom: 0;
  }

  .team-change-details {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }

  .team-change-section,
  .team-change-instruction {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .team-change-section h5,
  .team-change-instruction h5 {
    margin: 0;
    color: var(--text-dim);
    font-size: var(--fs-xs);
    font-weight: 700;
  }

  .team-change-groups {
    display: grid;
    gap: var(--sp-2);
  }

  .team-change-group,
  .team-change-instruction {
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--panel) 38%, var(--surface));
  }

  .team-change-group {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }

  .team-change-group-info {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px var(--sp-2);
    min-width: 0;
  }

  .team-change-group-title {
    display: flex;
    flex: 0 0 auto;
    max-width: 100%;
    min-width: 0;
    align-items: baseline;
    gap: var(--sp-2);
  }

  .team-change-group-title strong {
    flex: 0 0 auto;
  }

  .team-change-group-title span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-change-group-title span,
  .team-change-group-info > p {
    margin: 0;
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }

  .team-change-group-info > p {
    flex: 0 0 auto;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-change-list {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-left: var(--sp-4);
    margin: 0;
  }

  .team-change-list li span {
    margin-left: var(--sp-2);
  }

  .team-change-line,
  .team-change-instruction p,
  .team-change-trust {
    margin: 0;
  }

  .team-change-instruction p {
    color: var(--text-dim);
    white-space: pre-wrap;
  }

  .team-change-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: 0 var(--sp-4) var(--sp-4);
  }
</style>
