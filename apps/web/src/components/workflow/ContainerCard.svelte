<script lang="ts">
  /**
   * ContainerCard —— **可以装子卡的卡**：编排的一步（StepCard）或把关循环的一轮（RoundCard）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 它自己的展开状态，父组件不知道
   * ══════════════════════════════════════════════════════════════════
   *
   * `manual === undefined` ⇒ 按默认：**正在跑 / 等人确认的自动展开**，跑完自动收起
   * （判据 `lib/workflow-cards.ts#stepExpanded`）。人点过之后一直是人的选择。
   *
   * ⚠️ 使用者 2026-11 报过两次同一类怪现象（"下面多出来一张卡片"、"展开上面的下面就不见了"），
   *    根因都是**展开状态住在父组件的字典里**（`expandedSeq` / `openSteps`）——
   *    于是"该展开谁"由主流程一处判断，规则一多就互相踩。
   *    现在：每张容器卡自己记，父卡收起只是**不渲染子卡**（子卡组件不被销毁的场合，
   *    它们的 `manual` 还在），再展开就回到原样；两张兄弟卡之间**结构上不可能互相影响**。
   *
   * 子卡由 `CardNode.svelte` 递归渲染（`children` snippet 由父级传入）。
   */
  import type { Snippet } from 'svelte'
  import { t } from '../../lib/i18n.ts'
  import { cardState, readOpen, writeOpen } from '../../lib/card-state.ts'
  import { stepExpanded } from '../../lib/workflow-cards.ts'
  import {
    workflowStepKindKey,
    workflowStepStatusClass,
    workflowStepStatusKey,
  } from '../../lib/run-status.ts'

  /** 卡片 key（稳定 id；展开状态按它存，见 `lib/card-state.ts`）。 */
  export let cardKey: string
  /** `'step'` = 编排的一步；`'round'` = 把关循环的一轮（同一副骨架，只是标题来源不同）。 */
  export let variant: 'step' | 'round' = 'step'
  /** 容器状态（`WorkflowStep.status`）。 */
  export let status: string
  /** 标题：步骤的话是 `step.label`，轮的话是「第 N 轮」。 */
  export let title: string
  /** 步骤原型（只有 `variant === 'step'` 才显示那个灰框小标签）。 */
  export let stepKind: string | null = null
  /**
   * ★ D310：这一关的结论（`loop` 才有；`null` = 没结论/老数据）。
   *
   * 为什么它不能合并进 `status`：超轮时这一关**确实跑完了**（`status = done`，
   * 编排接着往失败分支走），说 `failed` 会把"编排失败了"和"这一关没过"混成一件事。
   * 所以单独一个角标：**状态说"跑没跑完"，结论说"过没过"**。
   * 只画 `fail`：通过时不画——`done` 已经说明关完了，再补一个「通过」是纯噪声。
   */
  export let verdict: 'pass' | 'fail' | null = null
  /** 右侧那串短 runId（流水线最后一级那条）。 */
  export let runId: string | null = null
  /** 收起时那块**多行、可滚**的产出预览（空串 = 不画）。 */
  export let preview = ''
  /** 子卡（由上级递归渲染好传进来）。 */
  export let children: Snippet

  /*
   * 展开状态**按卡片 key 存**（`lib/card-state.ts`），不是组件局部变量：
   * 父卡收起时子卡不渲染、实例被销毁，局部状态会跟着丢——"我点开的这一层
   * 又自己收起来了"。按 key 存 ⇒ 收起/展开父卡不影响任何人。
   */
  $: open = readOpen(cardKey, stepExpanded(undefined, status)) && $cardState >= 0

  function toggle(): void {
    writeOpen(cardKey, !open)
  }
</script>

<div class="tree-card" class:tree-card--strong={variant === 'round'}>
  <!--
    ★ D284：头是**整行真按钮**，并带上 `aria-expanded`——全局 `.fold-head` 一直是这么做的，
    而这里过去既没有 `aria-expanded`、又自己画了一遍 padding/hover（同一件事的第二份实现）。
    现在只剩"点它展开/收起"这一个职责，形状归 `.tree-card-head`。
  -->
  <button type="button" class="tree-card-head" aria-expanded={open} onclick={toggle}>
    <span class="tree-card-line">
      <span class="badge {workflowStepStatusClass(status)}">{$t(workflowStepStatusKey(status))}</span>
      {#if verdict === 'fail'}
        <!--
          ★ D310：使用者要的就是这一眼——"让我知道 FAIL 后走到了这个流程来"。
          贴**状态徽标**放（而不是标题旁）：它们是同一类信息（"这一步怎么了"），
          中间夹别的会读成两件事。
        -->
        <span class="badge badge--sm failed" data-step-verdict="fail"
          >{$t('workflows.stepVerdictFail')}</span
        >
      {/if}
      {#if stepKind !== null}
        <!-- ★ D284：这一格原来是页面私有的 `.kind`（11px + 自描边小方框）——它就是
             `badge--sm` + `badge--outline` 那一档，自己再画一遍会在改 `.badge` 时被漏掉。 -->
        <span class="badge badge--sm badge--outline">{$t(workflowStepKindKey(stepKind))}</span>
      {/if}
      <span class="tree-card-title ellipsis">{title}</span>
      {#if runId !== null}
        <span class="mono faint fs-xs">{runId.slice(-8)}</span>
      {/if}
    </span>
    <span class="tree-card-toggle">
      {open ? '▾ ' + $t('workflows.collapse') : '▸ ' + $t('workflows.expand')}
    </span>
  </button>

  {#if !open && preview !== ''}
    <!--
      收起态：这块就是"往下交的那份产出"的**多行预览**——换行、超出**自己滚**
      （使用者 2026-11："需求多放几行"、"还是用滚动条，可以多看几行"、"点展开过程就隐藏这几行"）。
      ⚠️ 放在按钮**外面**：滚动区套在 `<button>` 里，滚轮与点击会互相打架。
    -->
    <div class="tree-card-preview">{preview}</div>
  {/if}

  {#if open}
    <div class="tree-card-body">
      <div class="tree-card-children">{@render children()}</div>
    </div>
  {/if}
</div>

<style>
  /*
   * ★ D284：这一格**没有自己的样式**了——外壳、头、标题、切换、正文、预览、子卡区
   * 全在 `app.css` 的 `.tree-card*` 族里（三张卡共用一份）。
   * 页面只决定"放什么、放在哪"，不决定"长什么样"（ui-style.md 总纲）。
   */
</style>
