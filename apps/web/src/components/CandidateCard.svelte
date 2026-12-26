<script lang="ts">
  /**
   * **聊天里的一张「候选」卡片**（2026-11，D327）。
   *
   * 四类候选卡片（智能体 / 编排 / 技能 / 触发器）原来是同一张图纸各抄一遍：一样的头
   * （标题 + 打开目录 + 收进）、一样的 meta、一样的 problems 清单、一样的错误行，
   * 连 `<style>` 都逐字相同（编排与技能只差类名前缀）。使用者问
   * 「这个生成的流程是通用化代码吗」——结论是"图纸通用、实现各抄一份"，于是收成一份。
   *
   * 分工：
   *   · **这里**只管"一张候选卡片长什么样、按什么条件可收"（外观在 `app.css` 的 `.cand-*`）；
   *   · **四个调用方**（`ChatAgentCandidates` / `ChatWorkflowCandidates` /
   *     `ChatSkillCandidates` / `ChatTriggerCandidates`）只管"候选是什么形状、怎么入库"，
   *     把标题 / meta / 摘要 / problems 算好后传进来。
   *
   * ⚠️ 三种同名策略**故意不在这里**：编排可覆盖、技能分"装的东西不许覆盖 / 自己提炼的
   *   问一句"、智能体完全不覆盖——那是各自的业务，抽进壳里会长出一个 `switch(kind)`。
   * ⚠️ 探针钩子名按 `kind` 生成（`data-agent-*` / `data-wf-*` / `data-sk-*`）：这些名字
   *   是探针那几条判据已经在读的，改它们等于改判据的口径——所以在这里一处生成，而不是
   *   让三个调用方各写一份（那又是三次同步）。
   */
  import { t } from '../lib/i18n.ts'
  import type { CandidateProblem, ExecCheckItem } from '../lib/api.ts'

  /** 哪一族候选（决定钩子名：`agent` / `wf` / `sk` / `trigger`）。 */
  export let kind: 'agent' | 'wf' | 'sk' | 'trigger'
  /** 候选目录名（入库时原样传回；也当钩子值）。 */
  export let dir = ''
  /** 可收时那一行字（"已生成智能体「X」"这类）。 */
  export let readyTitle = ''
  /** 收不了时那一行字（"还收不了「X」"）。 */
  export let blockedTitle = ''
  export let meta = ''
  export let summary = ''
  export let problems: CandidateProblem[] = []
  /** 正在收这一条（忙碌态：按钮上的字改成「保存中…」）。 */
  export let busy = false
  /** 这一条收失败的错（空串 = 没错）。 */
  export let error = ''
  /** 机械定检的逐项问题；空数组时继续显示普通错误行。 */
  export let failureItems: ExecCheckItem[] = []
  export let fixLabel = ''
  export let fixBusyLabel = ''
  export let fixing = false
  export let openDirLabel = ''
  export let adoptLabel = ''

  export let onopen: () => void = () => {}
  export let onadopt: () => void = () => {}
  export let onfix: () => void = () => {}

  $: blocked = problems.some((p) => p.level === 'error') || failureItems.length > 0
  $: firstError =
    problems.find((p) => p.level === 'error')?.message ??
    (failureItems[0] === undefined
      ? ''
      : `${failureItems[0].target}：${failureItems[0].detail}`)

  /*
   * 属性名只能是静态的（Svelte 的模板里不能写 `data-{kind}-candidate`），
   * 所以钩子名在这一处用 spread 拼出来——一个地方生成，三处受益。
   */
  $: cardAttrs = { [`data-${kind}-candidate`]: dir }
  $: nameAttrs = { [`data-${kind}-candidate-name`]: '' }
  $: metaAttrs = { [`data-${kind}-candidate-meta`]: '' }
  $: openAttrs = { [`data-${kind}-open-dir`]: '' }
  $: adoptAttrs = { [`data-${kind}-adopt`]: dir }
  $: problemsAttrs = { [`data-${kind}-problems`]: '' }
  $: errorAttrs = { [`data-${kind}-adopt-error`]: '' }
  $: fixAttrs = { [`data-${kind}-fix`]: dir }
</script>

<section class="cand-card" class:cand-card--blocked={blocked} {...cardAttrs}>
  <header class="cand-card-head">
    <!-- ★ D190：截断走全局 `.ellipsis` -->
    <span class="cand-card-title ellipsis" {...nameAttrs}>
      {blocked ? blockedTitle : readyTitle}
    </span>
    <span class="spacer"></span>
    <button type="button" class="btn btn--ghost btn--sm" {...openAttrs} onclick={onopen}
      >{openDirLabel}</button
    >
    <!-- ★ D214：有**确定错**时置灰（不拿掉），原因写进 `title` -->
    {#if (failureItems.length > 0 || blocked) && fixLabel !== ''}
      <button
        type="button"
        class="btn btn--primary btn--sm"
        {...fixAttrs}
        disabled={busy || fixing}
        onclick={onfix}
      >{fixing ? fixBusyLabel : fixLabel}</button>
    {:else}
      <button
        type="button"
        class="btn btn--primary btn--sm"
        {...adoptAttrs}
        disabled={blocked || busy}
        title={blocked ? firstError : ''}
        onclick={onadopt}
      >{busy ? $t('common.saving') : adoptLabel}</button>
    {/if}
  </header>
  <p class="cand-card-meta" {...metaAttrs}>{meta}</p>
  <p class="cand-card-summary faint fs-xs">{summary}</p>
  {#if problems.length > 0}
    <ul class="cand-problems" {...problemsAttrs}>
      {#each problems.filter((p) => p.level === 'error') as p}
        <li class="cand-problem--bad">✗ {p.message}</li>
      {/each}
      {#each problems.filter((p) => p.level === 'warn') as p}
        <li class="cand-problem faint">· {p.message}</li>
      {/each}
    </ul>
  {/if}
  {#if error !== '' || failureItems.length > 0}
    <div {...errorAttrs}>
      {#if error !== ''}
        <p class="notice bad">{error}</p>
      {/if}
      {#if failureItems.length > 0}
        <ul class="cand-problems">
          {#each failureItems as item, index (`${item.target}:${index}`)}
            <li class="cand-problem--bad">
              <div class="mono">{item.target}</div>
              <div>{item.detail}</div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</section>
