<script lang="ts">
  /**
   * RunCard —— **一条 run 一张卡**（一个 Agent 的一次执行）。
   *
   * 卡上只有三样东西：状态徽标 + 谁在跑（agent 名 + 「第 N 轮 · 执行」这类元信息）+
   * **它正在写的文字**（非终态时末尾有光标，一直在长）。
   *
   * ══════════════════════════════════════════════════════════════════
   * ★ D282：卡里的「日志」面板**删掉了**
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者 2026-11："点开卡片中的日志，日志的显示值有一行不到，无法看，暂时不需要
   * 此功能吧，不需要显示日志了。"
   *
   * 那块的根因是它挂在一个没有高度的盒子里（`RunLog` 要 `fill` 才撑得开），于是
   * 一展开就是一条缝。卡片要回答的是"这一步谁在跑、跑到哪了、写了什么"；那条 run
   * 的完整流水在**任务页的执行记录**里看（同一条 run，那里有整块高度 + 滚动条）。
   *
   * 所以这里不再有日志开关，也**不再挂 RunLog**（⇒ 卡片不会为每条 run 各开一路 SSE）。
   * 卡片正文 `node.text` 仍是"最新一段文字"，随轮询刷新——那是卡片上真正要看的。
   *
   * ★★ D300：2026-11 又确认了一次「**不加**日志入口」（使用者：维持 D282 的决定）。
   *   所以"卡片够不着完整流水"这件事是**定下来的**，不是遗留缺陷——别再往卡上加
   *   「完整日志」按钮或可展开面板。要看一条 run 的完整流水：任务页 → 那次执行的记录
   *   （同一条 run，那里有整块高度 + 滚动条）。
   */
  import { t } from '../../lib/i18n.ts'
  import type { CardNode } from '../../lib/workflow-cards.ts'
  import { runStatusKey, workflowRunStatusClass } from '../../lib/run-status.ts'

  /** 卡片树里的 `run` 节点（类型由 `lib/workflow-cards.ts` 的 `CardNode` 收口）。 */
  export let node: Extract<CardNode, { kind: 'run' }>

</script>

<div class="tree-card tree-card--strong" data-run-card={node.runId}>
  <div class="tree-card-head tree-card-head--static">
    <span class="tree-card-line">
      <span class="badge {workflowRunStatusClass(node.status)}">{$t(runStatusKey(node.status))}</span>
      <span class="run-name">{node.name}</span>
      {#if node.meta}<span class="faint fs-xs">{node.meta}</span>{/if}
    </span>
  </div>
  <div class="tree-card-body">
    <div class="run-text" class:streaming={node.streaming}>{node.text}</div>
  </div>
</div>

<style>
  /* ★ D284：外壳 / 头 / 体由 `app.css` 的 `.tree-card*` 族定义（三张卡共用一份）。
     这里只剩"这条 run 的正文"这一样它自己的东西。 */
  .run-name {
    font-weight: 600;
    color: var(--text-dim);
  }
  .run-text {
    border: 1px solid var(--line);
    background: var(--surface-2);
    border-radius: var(--radius);
    padding: var(--sp-1) var(--sp-2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--text-dim);
    font-size: var(--fs-sm);
    max-height: 9rem;
    overflow-y: auto;
  }
  /* 还在收：末尾一根光标（"正在写"这件事不用一句话去说） */
  .streaming::after {
    content: '▌';
    color: var(--accent);
    animation: blink 1s steps(2, start) infinite;
  }
  @keyframes blink {
    to {
      visibility: hidden;
    }
  }
</style>
