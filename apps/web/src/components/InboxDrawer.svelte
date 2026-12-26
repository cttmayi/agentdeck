<script lang="ts">
  import { inbox, loading, loadError, loadInbox, markInboxRead } from '../lib/stores.ts'
  import { go, selectedIssueId } from '../lib/view.ts'
  import type { InboxItem } from '../lib/api.ts'
  import { t } from '../lib/i18n.ts'
  import type { WebTextId } from '@agentdeck/i18n'

  export let onclose: () => void

  /**
   * 通知中心。
   *
   * INV-8 要求通知必须**稀缺**——只有"需要你介入"或"需要留意"的事才进来。
   * 所以这里刻意不做分组、不做筛选：数量本来就该少到不需要那些。
   */
  /** 严重度 → 词条 id。严重度本身是**契约值**（`action_required` 等），不翻译。 */
  const SEVERITY_LABEL: Record<string, WebTextId> = {
    action_required: 'inbox.severityActionRequired',
    attention: 'inbox.severityAttention',
    info: 'inbox.severityInfo',
  }

  const TYPE_LABEL: Record<string, WebTextId> = {
    'run.resume_rejected': 'inbox.typeResumeRejected',
    'run.interrupted_by_restart': 'inbox.typeRunInterrupted',
  }

  /**
   * 标记已读失败时的那句话。
   *
   * ★ 原来这里是裸 `await markInboxRead(id)`：失败时是一个 unhandled rejection，
   *   抽屉里**什么都不显示**——而"标记已读"失败的样子与"点错了"一模一样
   *   （那条还在，看起来只是没反应），使用者只会反复点。
   */
  let actionError = ''
  let pendingId = ''

  async function markRead(id: string): Promise<void> {
    if (pendingId !== '') return
    actionError = ''
    pendingId = id
    try {
      await markInboxRead(id)
    } catch (err) {
      actionError = err instanceof Error ? err.message : String(err)
    } finally {
      pendingId = ''
    }
  }

  function handleItem(item: InboxItem): void {
    const issueId = item.issueId ?? item.relatedRuns?.find((run) => run.issueId !== null)?.issueId ?? null
    if (issueId !== null) openIssue(item.id, issueId)
  }

  function openIssue(inboxId: string, issueId: string): void {
    actionError = ''
    selectedIssueId.set(issueId)
    go('tasks')
    onclose()
    void markInboxRead(inboxId).catch((err) => {
      actionError = err instanceof Error ? err.message : String(err)
    })
  }

  function openRelatedIssue(inboxId: string, issueId: string | null): void {
    if (issueId === null) return
    openIssue(inboxId, issueId)
  }
</script>

<aside class="drawer">
  <div class="drawer-head">
    <h2>{$t('inbox.title')}</h2>
    <button type="button" class="btn btn--ghost" onclick={onclose}>{$t('common.close')}</button>
  </div>

  <div class="drawer-body">
    <!-- ★ 「标记已读」失败：就在抽屉里说出来（触发它的地方） -->
    {#if actionError}
      <div class="notice bad" style="margin-bottom:var(--sp-2)">{actionError}</div>
    {/if}
    {#if $loading['inbox']}
      <div class="skeleton"></div>
      <div class="skeleton"></div>
    {:else if $loadError['inbox']}
      {@const inboxError = $loadError['inbox']}
      <div class="notice bad empty-recovery">
        <span>{inboxError}</span>
        <button type="button" class="btn btn--secondary btn--sm" onclick={() => void loadInbox()}>
          {$t('common.retry')}
        </button>
      </div>
    {:else if $inbox.length === 0}
      <div class="empty">
        <strong>{$t('inbox.emptyTitle')}</strong>
        {$t('inbox.emptyHint')}
      </div>
    {:else}
      {#each $inbox as item (item.id)}
        {@const severityId = SEVERITY_LABEL[item.severity]}
        {@const typeId = TYPE_LABEL[item.type] ?? 'inbox.typeUpdate'}
        <article class="notice" style="margin-bottom:var(--sp-2);flex-direction:column">
          <div class="inbox-meta" style="display:flex;gap:var(--sp-2);align-items:center;width:100%">
            <span class="badge {item.severity === 'action_required' ? 'blocked' : 'in_review'}">
              {severityId ? $t(severityId) : item.severity}
            </span>
            <span class="faint fs-xs">{$t(typeId)}</span>
          </div>
          <strong style="color:var(--text)">{item.title}</strong>
          {#if item.body}
            <p class="hint" style="white-space:pre-wrap;margin:0">{item.body}</p>
          {/if}
          {#if item.relatedRuns && item.relatedRuns.length > 0}
            <ul class="inbox-related">
              {#each item.relatedRuns as related (related.runId)}
                <li>
                  <span class="ellipsis" title={related.title}>{related.title}</span>
                  {#if related.issueId !== null}
                    <button
                      type="button"
                      class="btn btn--ghost btn--sm"
                      onclick={() => openRelatedIssue(item.id, related.issueId)}
                    >{$t('inbox.openTask')}</button>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
          <div class="inbox-actions">
            {#if item.issueId !== null || item.relatedRuns?.some((run) => run.issueId !== null)}
              <button
                type="button"
                class="btn btn--primary btn--sm"
                onclick={() => handleItem(item)}
              >
                {$t('inbox.openAction')}
              </button>
            {/if}
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={pendingId !== ''}
              onclick={() => void markRead(item.id)}
            >
              {$t('inbox.markRead')}
            </button>
          </div>
        </article>
      {/each}
    {/if}
  </div>
</aside>

<style>
  .inbox-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    justify-content: flex-end;
  }

  .inbox-related {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    width: 100%;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .inbox-related li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    min-width: 0;
    padding: var(--sp-1) 0;
    border-top: 1px solid var(--line);
  }

</style>
