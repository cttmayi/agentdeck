<script lang="ts">
  /**
   * GateCard —— **人确认**（`gate()`）。这一步没有 run，所以没有日志、没有 Agent 名。
   *
   * 与 `RunCard` 分开是刻意的：它们的正文完全不同（一个是产出、一个是意见框），
   * 硬塞进一张卡会让"这里到底有没有 Agent 在跑"变得要靠状态去猜。
   */
  import { t } from '../../lib/i18n.ts'

  /** gate 的那句文案（"这份周报可以发了吗"）。 */
  export let text: string
  /** 确认 / 否决（否决必须带意见——意见会附加给下一轮执行者）。 */
  export let busy = false
  export let onconfirm: () => void = () => {}
  export let onreject: (feedback: string) => void = () => {}

  let feedback = ''

  function reject(): void {
    if (feedback.trim() === '') return
    onreject(feedback)
    feedback = ''
  }
</script>

<div class="tree-card tree-card--strong" data-gate-card>
  <div class="tree-card-head tree-card-head--static">
    <span class="tree-card-line">
      <span class="badge blocked">{$t('workflows.stepWaitingHuman')}</span>
      <!-- ★ D284：与 ContainerCard 同一处理——`.kind` 就是 `badge--sm` + `badge--outline` -->
      <span class="badge badge--sm badge--outline">{$t('workflows.stepKindGate')}</span>
      <span class="gate-text">{text}</span>
    </span>
  </div>
  <div class="tree-card-body">
    <article class="gate">
      <label class="field">
        <span class="faint fs-xs">{$t('workflows.gateFeedbackLabel')}</span>
        <textarea rows="2" bind:value={feedback}></textarea>
      </label>
      <div class="gate-actions">
        <button type="button" class="btn btn--primary" disabled={busy} onclick={onconfirm}>
          {$t('workflows.confirm')}
        </button>
        <button
          type="button"
          class="btn btn--danger"
          disabled={busy || feedback.trim() === ''}
          title={feedback.trim() === '' ? $t('workflows.gateFeedbackLabel') : ''}
          onclick={reject}
        >
          {$t('workflows.gateReject')}
        </button>
      </div>
    </article>
  </div>
</div>

<style>
  /* ★ D284：外壳 / 头 / 体由 `app.css` 的 `.tree-card*` 族定义。
     这里只剩"一句话 + 意见框 + 两颗按钮"这块 gate 自己的内容。 */
  .gate-text {
    min-width: 0;
    color: var(--text-dim);
    font-size: var(--fs-sm);
  }
  .gate {
    border: 1px solid var(--status-blocked);
    background: color-mix(in srgb, var(--status-blocked) 8%, transparent);
    border-radius: var(--radius);
    padding: var(--sp-2) var(--sp-3);
  }
  .gate-actions {
    display: flex;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
</style>
