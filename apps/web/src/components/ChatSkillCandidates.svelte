<script lang="ts">
  /**
   * **聊天里的「候选技能」卡片**（2026-11，D324）。
   *
   * 使用者：「你先仿照编排生成者在聊天界面生成编排的过程，来实现技能生成者和相关流程」——
   * 所以这张卡与 `ChatWorkflowCandidates.svelte` 同一张图纸：
   *
   *   1. 技能生成者把候选**写成存储的形状**（工作目录 `skills-draft/<技能名>/`），
   *      每轮结束 daemon 预检一次；
   *   2. 聊天里出现这张卡片：**能不能收**、几条支持文件、哪一条不对；
   *   3. 顶栏那颗「收进技能库」⇒ 直接落库（同名先问「覆盖那条吗」）⇒ 跳到技能页。
   *
   * ★ 与编排那张卡一样：**动作在顶栏**，卡片只留"它写成了什么"（D260 同一条判断——
   *   卡片是消息流里的一段，会被后一轮对话挤上去；入库是这一页的一次完整动作）。
   *
   * 为什么卡片而不是面板：产物是**工作目录里的真文件**，人要看的是"它写成了什么"；
   * 要改就打开目录改，或让模型接着聊。
   */
  import { t } from '../lib/i18n.ts'
  import { api, type SkillCandidate } from '../lib/api.ts'
  import { showToast } from '../lib/view.ts'

  export let candidates: SkillCandidate[] = []
  /**
   * 入库失败时那一行错（键 = `dir`）——**由页面给**（动作在顶栏，错误仍显示在卡片上，
   * 人一眼看得出是哪条候选、卡在哪）。
   */
  export let errorByDir: Record<string, string> = {}

  const errorsOf = (c: SkillCandidate) => c.problems.filter((p) => p.level === 'error')
  const warnsOf = (c: SkillCandidate) => c.problems.filter((p) => p.level === 'warn')

  async function reveal(absDir: string): Promise<void> {
    try {
      await api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: absDir }) })
    } catch (err) {
      // 打不开文件夹不是"生成失败"，只提示一句（与编排那张卡的「打开目录」同一档）
      showToast(
        $t('chat.skOpenDirFailed', { error: err instanceof Error ? err.message : String(err) }),
      )
    }
  }
</script>

{#if candidates.length > 0}
  <div class="sk-candidates" data-sk-candidates>
    {#each candidates as c (c.dir)}
      {@const errors = errorsOf(c)}
      {@const warns = warnsOf(c)}
      {@const blocked = errors.length > 0}
      <section class="sk-card" class:blocked data-sk-candidate={c.dir}>
        <header class="sk-card-head">
          <span class="sk-card-title ellipsis" data-sk-candidate-name>
            {blocked
              ? $t('chat.skBlockedTitle', { name: c.name })
              : $t('chat.skReadyTitle', { name: c.name })}
          </span>
          <span class="spacer"></span>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-sk-open-dir
            onclick={() => void reveal(c.absDir)}
          >{$t('chat.skOpenDir')}</button>
        </header>
        <p class="sk-card-meta" data-sk-candidate-meta>
          {$t('chat.skMeta', {
            lines: String(c.bodyLines),
            n: String(c.files.length),
            // 支持文件只在真有时才列（`skMeta` 里 `{names}` 前面不留空格）
            names:
              c.files.length === 0
                ? ''
                : `（${c.files.slice(0, 3).join('、')}${c.files.length > 3 ? '…' : ''}）`,
          })}
        </p>
        {#if c.description !== ''}
          <p class="sk-card-summary faint fs-xs">{c.description}</p>
        {/if}
        {#if errors.length > 0 || warns.length > 0}
          <ul class="sk-problems" data-sk-problems>
            {#each errors as p}
              <li class="sk-problem bad">✗ {p.message}</li>
            {/each}
            {#each warns as p}
              <li class="sk-problem faint">· {p.message}</li>
            {/each}
          </ul>
        {/if}
        {#if (errorByDir[c.dir] ?? '') !== ''}
          <p class="notice bad" data-sk-adopt-error>{errorByDir[c.dir]}</p>
        {/if}
      </section>
    {/each}
  </div>
{/if}

<style>
  /* 卡片就挂在消息流末尾：与工具行同一档（不是 agent 气泡），所以左对齐、无气泡底 */
  .sk-candidates {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin: var(--sp-3) 0;
  }

  .sk-card {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    padding: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }

  .sk-card.blocked {
    border-color: var(--line-strong);
    background: var(--surface-2);
  }

  .sk-card-head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }

  .sk-card-head .spacer {
    flex: 1 1 auto;
  }

  .sk-card-title {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text);
    min-width: 0;
  }

  .sk-card-meta {
    margin: 0;
    font-size: var(--fs-xs);
    color: var(--text-dim);
  }

  .sk-card-summary {
    margin: 0;
  }

  .sk-problems {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-xs);
  }

  .sk-problem.bad {
    color: var(--bad);
  }
</style>
