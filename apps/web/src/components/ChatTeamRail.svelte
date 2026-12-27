<script lang="ts">
  import type { WebTextId } from '@agentdeck/i18n'
  import { t } from '../lib/i18n.ts'
  import type { Agent } from '../lib/api.ts'
  import {
    pendingTeamChanges,
    teamGroupStats,
    teamMemberLocation,
    teamMemberQueueCount,
    teamNeedsWorkspaceRecovery,
    type TeamGroupStats,
    type TeamMember,
    type TeamState,
    type TeamTaskAccess,
    type TeamWorktreePolicy,
  } from '../lib/team.ts'

  export let state: TeamState
  export let agents: Agent[] = []
  export let ending = false
  export let error = ''
  export let loadError = ''
  export let preparing = false
  export let canRelaunch = false
  export let relaunching = false
  export let onend: () => void = () => {}
  export let onprepare: () => void = () => {}
  export let onrelaunch: () => void = () => {}
  export let onretry: () => void = () => {}

  $: active = state.team?.status === 'active'
  $: confirmed = state.team !== null
  $: openGroups = confirmed
    ? [...state.groups].sort((left, right) => left.name.localeCompare(right.name))
    : state.proposal.groups.map((group) => ({
        id: group.id,
        name: group.name,
        agentId: group.agentId,
        capacity: group.memberCount,
        concurrencyLimit: group.concurrencyLimit,
        access: group.access,
        worktreePolicy: group.worktreePolicy,
      }))
  $: memberCount = confirmed
    ? state.members.length
    : openGroups.reduce((total, group) => total + group.capacity, 0)
  $: idle = state.members.filter((member) => member.status === 'idle' || member.status === 'done').length
  $: needsWorkspaceRecovery = active && teamNeedsWorkspaceRecovery(state, Date.now())
  $: ungroupedMembers = state.members.filter((member) => member.groupId === null)

  function agentName(agentId: string | null, fallback = ''): string {
    if (agentId === null) return fallback || $t('chat.team.unknownAgent')
    return agents.find((agent) => agent.id === agentId)?.name ?? (fallback || agentId)
  }

  function groupStats(groupId: string): TeamGroupStats {
    if (!confirmed) {
      return { members: [], running: 0, idle: 0, waiting: 0, completed: 0, tasks: [] }
    }
    return teamGroupStats(state, groupId)
  }

  function statusKey(): WebTextId {
    const status = state.team?.status
    if (status === 'active') return 'chat.team.statusActive'
    if (status === 'completed') return 'chat.team.statusCompleted'
    if (status === 'cancelled' || state.proposal.status === 'cancelled') return 'chat.team.statusCancelled'
    if (status === 'failed') return 'chat.team.statusFailed'
    return 'chat.team.statusPending'
  }

  function statusClass(): string {
    const status = state.team?.status
    if (status === 'active') return 'in_progress'
    if (status === 'completed') return 'done'
    if (status === 'failed') return 'blocked'
    if (status === 'cancelled' || state.proposal.status === 'cancelled') return 'cancelled'
    return 'queued'
  }

  function memberStatusKey(status: TeamMember['status']): WebTextId {
    if (status === 'running') return 'chat.team.memberRunning'
    if (status === 'idle' || status === 'done') return 'chat.team.memberIdle'
    if (status === 'error') return 'chat.team.memberError'
    if (status === 'archived') return 'chat.team.memberArchived'
    return 'chat.team.memberProvisioning'
  }

  function memberStatusClass(status: TeamMember['status']): string {
    if (status === 'running') return 'in_progress'
    if (status === 'error') return 'blocked'
    if (status === 'archived') return 'cancelled'
    return 'queued'
  }

  function accessKey(access: TeamTaskAccess): WebTextId {
    return access === 'read-only' ? 'chat.team.accessReadOnly' : 'chat.team.accessWrite'
  }

  function worktreeKey(policy: TeamWorktreePolicy): WebTextId {
    if (policy === 'git-worktree') return 'chat.team.worktreeGit'
    return policy === 'explicit' ? 'chat.team.worktreeExplicit' : 'chat.team.worktreeInherit'
  }

  function permissionLabel(): string {
    if (state.proposal.workerPermissionMode === 'auto') return $t('chat.team.permissionAuto')
    if (state.proposal.workerPermissionMode === 'bypass') return $t('chat.team.permissionBypass')
    return $t('chat.team.permissionInherit')
  }

</script>

{#snippet memberCard(member: TeamMember)}
  {@const location = teamMemberLocation(state, member)}
  {@const queued = teamMemberQueueCount(state, member.id)}
  <details class="team-rail-member" data-team-member={member.id}>
    <summary class="team-rail-member-summary">
      <span class="team-rail-member-head">
        <strong class="team-rail-member-name" title={member.displayName}>{member.displayName}</strong>
        <span class="team-rail-member-summary-end">
          <span class="badge {memberStatusClass(member.status)}">
            {$t(memberStatusKey(member.status))}
          </span>
          <svg class="team-rail-member-chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </span>
      <span class="team-rail-member-line faint fs-xs" title={`${agentName(member.agentId)} · ${member.role}`}>
        <span class="ellipsis">{agentName(member.agentId)} · {member.role}</span>
      </span>
    </summary>
    <div class="team-rail-member-details">
      {#if queued > 0 || member.queuePaused}
        <div class="team-rail-member-meta faint fs-xs">
          {#if queued > 0}
            <span>{$t('chat.team.memberQueue', { count: String(queued) })}</span>
          {/if}
          {#if member.queuePaused}
            <span class="warn">{$t('chat.team.memberPaused')}</span>
          {/if}
        </div>
      {/if}
      {#if location.segment !== null}
        <div class="team-rail-location" title={location.segment.workDir}>
          <code class="ellipsis">{location.segment.workDir}</code>
        </div>
        {#if location.worktree !== null}
          <div class="team-rail-location" title={location.worktree.branch}>
            <span class="faint fs-xs">{$t('chat.team.branchLabel')}</span>
            <code class="ellipsis">{location.worktree.branch}</code>
            {#if location.worktree.dirty}
              <span class="warn fs-xs">{$t('chat.team.worktreeDirty')}</span>
            {/if}
          </div>
        {/if}
      {:else}
        <span class="faint fs-xs">{$t('chat.team.noWorkspace')}</span>
      {/if}
    </div>
  </details>
{/snippet}

<div class="team-rail" data-team-rail={state.id} data-team-status={state.team?.status ?? state.proposal.status}>
  {#if loadError !== ''}
    <div class="notice bad team-rail-error">
      <span>{loadError}</span>
      <button type="button" class="btn btn--secondary btn--sm" onclick={onretry}>{$t('common.retry')}</button>
    </div>
  {/if}

  {#if pendingTeamChanges(state).length > 0}
    <div class="notice warn team-rail-change" data-team-change-waiting>
      <span>{$t('chat.team.changeRailWaiting', {
        count: String(pendingTeamChanges(state).length),
      })}</span>
    </div>
  {/if}

  <section class="team-rail-summary">
    <div class="team-rail-lead">
      <strong class="team-rail-lead-name" title={$t('chat.team.leadName', { name: agentName(state.proposal.leadAgentId) })}>
        {$t('chat.team.leadName', { name: agentName(state.proposal.leadAgentId) })}
      </strong>
      <span class="team-rail-lead-title faint fs-xs ellipsis" title={state.proposal.title}>{state.proposal.title}</span>
      <span class="badge {statusClass()}">{$t(statusKey())}</span>
    </div>
    <p class="team-rail-stats faint fs-xs">
      {$t('chat.team.membersSummary', {
        idle: String(idle),
        members: String(memberCount),
      })}
    </p>
    {#if error !== ''}
      <div class="notice bad team-rail-recovery" data-team-end-error>
        <span>{error}</span>
        {#if needsWorkspaceRecovery}
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-team-workspace-prepare={state.id}
            disabled={preparing || ending}
            onclick={onprepare}
          >{preparing ? $t('chat.team.worktreeInspecting') : $t('chat.team.worktreeRecover')}</button>
        {/if}
      </div>
    {:else if needsWorkspaceRecovery}
      <div class="notice warn team-rail-recovery" data-team-workspace-recovery>
        <span>{$t('chat.team.worktreeStalled')}</span>
        <button
          type="button"
          class="btn btn--secondary btn--sm"
          data-team-workspace-prepare={state.id}
          disabled={preparing || ending}
          onclick={onprepare}
        >{preparing ? $t('chat.team.worktreeInspecting') : $t('chat.team.worktreeRecover')}</button>
      </div>
    {/if}
    {#if active}
      <button
        type="button"
        class="btn btn--secondary team-rail-end"
        data-team-end={state.id}
        disabled={ending}
        onclick={onend}
      >{ending ? $t('chat.team.ending') : $t('chat.team.end')}</button>
    {:else if canRelaunch}
      <button
        type="button"
        class="btn btn--secondary team-rail-end"
        data-team-rail-relaunch={state.id}
        disabled={relaunching}
        onclick={onrelaunch}
      >{relaunching ? $t('chat.team.relaunchBusy') : $t('chat.team.relaunch')}</button>
    {/if}
  </section>

  <section class="team-rail-section">
    <div class="team-rail-section-head">
      <h4>{$t('chat.team.groups')}</h4>
      <span class="faint fs-xs">{openGroups.length}</span>
    </div>
    <div class="team-rail-groups">
      {#each openGroups as group (group.id)}
        {@const stats = groupStats(group.id)}
        <section
          class="team-rail-group"
          data-team-group={group.id}
          data-team-group-pending={stats.waiting}
        >
          <details class="team-rail-group-details">
            <summary class="team-rail-group-summary">
              <span class="team-rail-group-row">
                <span class="team-rail-group-title">
                  <strong title={group.name}>{group.name}</strong>
                  <span class="badge badge--outline">{$t(accessKey(group.access))}</span>
                </span>
                <span class="team-rail-group-summary-end">
                  <span
                    class="team-rail-pending"
                    class:has-pending={stats.waiting > 0}
                    title={$t('chat.team.taskPendingCountTitle', {
                      group: group.name,
                      count: String(stats.waiting),
                    })}
                  >
                    <strong>{stats.waiting}</strong>
                    <span>{$t('chat.team.taskPendingCount')}</span>
                  </span>
                  <svg class="team-rail-group-chevron" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </span>
              </span>
            </summary>
            <div class="team-rail-group-expanded">
              <p class="team-rail-group-source faint fs-xs">
                {$t('chat.team.groupBasedOn', { name: agentName(group.agentId) })}
              </p>
              <p class="team-rail-group-source faint fs-xs">
                {$t('chat.team.groupAccessAndWorkspace', {
                  access: $t(accessKey(group.access)),
                  workspace: $t(worktreeKey(group.worktreePolicy)),
                })}
              </p>
            </div>
          </details>
          <div class="team-rail-group-members" data-team-group-members>
            {#if !confirmed}
              <p class="hint">{$t('chat.team.pendingNoMembers')}</p>
            {:else if stats.members.length === 0}
              <p class="hint">{$t('chat.team.groupNoMembers')}</p>
            {:else}
              <div class="team-rail-members">
                {#each stats.members as member (member.id)}
                  {@render memberCard(member)}
                {/each}
              </div>
            {/if}
          </div>
        </section>
      {/each}
    </div>
  </section>

  {#if ungroupedMembers.length > 0}
    <section class="team-rail-section">
      <div class="team-rail-section-head">
        <h4>{$t('chat.team.ungrouped')}</h4>
        <span class="faint fs-xs">{ungroupedMembers.length}</span>
      </div>
      <div class="team-rail-members">
        {#each ungroupedMembers as member (member.id)}
          {@render memberCard(member)}
        {/each}
      </div>
    </section>
  {/if}

  <section class="team-rail-section team-rail-boundary">
    <div class="team-rail-section-head">
      <h4>{$t('chat.team.boundary')}</h4>
    </div>
    <ul>
      <li>{$t('chat.team.boundaryPermissions', { permission: permissionLabel() })}</li>
      <li>{$t('chat.team.boundaryConcurrency', { count: String(state.proposal.maxConcurrentMembers) })}</li>
      <li>{$t('chat.team.boundaryGit')}</li>
    </ul>
  </section>
</div>

<style>
  .team-rail {
    display: flex;
    min-height: 0;
    flex: 1 1 auto;
    flex-direction: column;
    gap: var(--sp-3);
    overflow-y: auto;
    padding-right: var(--sp-1);
  }

  .team-rail-error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }

  .team-rail-change {
    margin: 0;
  }

  .team-rail-summary {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
  }

  .team-rail-lead {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }

  .team-rail-lead-name {
    flex: none;
    white-space: nowrap;
  }

  .team-rail-lead-title {
    flex: 1;
    min-width: 0;
  }

  .team-rail-lead .badge {
    flex: none;
  }

  .team-rail-stats {
    margin: 0;
  }

  .team-rail-end {
    align-self: flex-start;
  }

  .team-rail-section {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .team-rail-section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }

  .team-rail-groups,
  .team-rail-members {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .team-rail-group {
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }

  .team-rail-group-summary {
    display: block;
    padding: var(--sp-3);
    min-width: 0;
    list-style: none;
    cursor: pointer;
  }

  .team-rail-group-summary::-webkit-details-marker {
    display: none;
  }

  .team-rail-group-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    min-width: 0;
  }

  .team-rail-group-title {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }

  .team-rail-group-title strong {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-rail-group-summary-end {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: var(--sp-1);
  }

  .team-rail-pending {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: baseline;
    gap: 2px;
    padding: 1px var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text-dim);
    line-height: 1.35;
  }

  .team-rail-pending strong {
    color: var(--text);
    font-size: var(--fs-xs);
  }

  .team-rail-pending span {
    font-size: var(--fs-xs);
  }

  .team-rail-pending.has-pending {
    border-color: color-mix(in srgb, var(--accent) 34%, var(--line));
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
  }

  .team-rail-pending.has-pending strong {
    color: var(--accent);
  }

  .team-rail-group-line {
    display: block;
    min-width: 0;
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-rail-group-chevron {
    width: 1rem;
    height: 1rem;
    flex: none;
    fill: none;
    color: var(--text-faint);
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.8;
    transition: transform 120ms ease;
  }

  .team-rail-group-details[open] .team-rail-group-chevron {
    transform: rotate(180deg);
  }

  .team-rail-group-expanded {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding: var(--sp-2) var(--sp-3);
    border-top: 1px solid var(--line);
    background: var(--surface-2);
  }

  .team-rail-group-source {
    margin: 0;
  }

  .team-rail-group-members {
    padding: var(--sp-3);
    border-top: 1px solid var(--line);
  }

  .team-rail-member {
    display: flex;
    flex-direction: column;
    padding: var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--panel) 36%, var(--surface));
  }

  .team-rail-member-summary {
    display: block;
    min-width: 0;
    list-style: none;
    cursor: pointer;
  }

  .team-rail-member-summary::-webkit-details-marker {
    display: none;
  }

  .team-rail-member-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }

  .team-rail-member-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-rail-member-summary-end {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: var(--sp-1);
  }

  .team-rail-member-chevron {
    width: 1rem;
    height: 1rem;
    flex: none;
    fill: none;
    color: var(--text-faint);
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.8;
    transition: transform 120ms ease;
  }

  .team-rail-member[open] .team-rail-member-chevron {
    transform: rotate(180deg);
  }

  .team-rail-member-line {
    display: block;
    min-width: 0;
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .team-rail-member-details {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
    padding-top: var(--sp-2);
    border-top: 1px solid var(--line);
  }

  .team-rail-member-meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }

  .team-rail-location {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: var(--sp-1);
  }

  .team-rail-location code {
    min-width: 0;
    overflow: hidden;
    background: transparent;
    color: var(--text-dim);
    text-overflow: ellipsis;
  }

  .team-rail-recovery {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    margin: 0;
    flex-wrap: wrap;
  }

  .team-rail-boundary ul {
    padding-left: var(--sp-5);
    margin: 0;
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }
</style>
