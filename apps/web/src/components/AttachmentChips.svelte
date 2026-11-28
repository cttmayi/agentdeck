<script lang="ts">
  /**
   * **已挂的附件 chips**（D337 起；★ D339 只留 chips，入口挪进材料区栏头）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么入口不在这里了
   * ══════════════════════════════════════════════════════════════════
   * 使用者 2026-11：「工作目录的『打开』后面，紧跟着『引用对话』，现在换行了」——
   * 三个入口（引用对话 / 传文件 / 传目录）搬到了「工作目录的文件」那一栏的**栏头**，
   * 紧挨着「打开」（`FootFiles` 的 `headEnd`）。理由：它们与"打开这个目录"是同一件事的
   * 两半——都是"给这个目录 / 这一轮带材料"。
   *
   * 这一条只留**已经挂上的东西**：它挨着输入条，回答"这一句会带什么"。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么放在输入条**上方**，而不是塞进输入框
   * ══════════════════════════════════════════════════════════════════
   * 那一行的高度由输入框决定（`docs/design/ui-style.md`）。塞第二行会让栏脚凭空
   * 长高一行——这个坑本仓库踩过（分批第 278 批的语音按钮就为这个走 `extra`）。
   */
  import type { Attachment } from '../lib/api.ts'

  interface Props {
    /** 已挂上的附件（服务端返回的那份，带真实路径）。 */
    attachments: readonly Attachment[]
    onremove: (id: string) => void
  }

  let { attachments, onremove }: Props = $props()

  /** chip 的悬停提示：落地路径（"它到底放哪儿了"是使用者第一个问题）。 */
  function hintOf(att: Attachment): string {
    return att.files.join('\n')
  }
</script>

{#if attachments.length > 0}
  <p class="attach-chips" data-attach-chips>
    {#each attachments as att (att.id)}
      <span class="attach-chip" data-attach-chip={att.kind} title={hintOf(att)}>
        <span class="attach-chip-k"
          >{att.kind === 'quote' ? '引用' : att.kind === 'dir' ? '目录' : '文件'}</span
        >
        <span class="attach-chip-t ellipsis">{att.label}</span>
        <button
          type="button"
          class="btn btn--icon btn--quiet attach-chip-x"
          data-attach-remove={att.id}
          title="移除"
          onclick={() => onremove(att.id)}
        >
          ×
        </button>
      </span>
    {/each}
  </p>
{/if}

<style>
  /* 一条 chips 行：贴着输入条上方，可以换行到第二行（它自己有高度，不撑输入框） */
  .attach-chips {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    flex-wrap: wrap;
    margin: 0 0 var(--sp-1);
  }
  .attach-chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    max-width: 22rem;
    padding: 0 var(--sp-1) 0 var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    background: var(--surface);
    font-size: var(--fs-xs);
  }
  .attach-chip-k {
    color: var(--text-dim);
    white-space: nowrap;
  }
  .attach-chip-t {
    min-width: 0;
  }
  .attach-chip-x {
    /* 一颗 1.25rem 的小方块：与 chip 同高、不抢字 */
    inline-size: 1.25rem;
    block-size: 1.25rem;
    line-height: 1;
  }
</style>
