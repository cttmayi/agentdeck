<script lang="ts">
  import { t } from '../lib/i18n.ts'

  /**
   * **已挂的附件 chips**（D337 起；★ D339 只留 chips，入口挪进材料区栏头）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么入口不在这里了
   * ══════════════════════════════════════════════════════════════════
   * 使用者 2026-11：「工作目录的『打开』后面，紧跟着『引用对话』，现在换行了」——
   * 三个入口（引用对话 / 传文件 / 传目录）搬到了「工作目录的文件」那一栏的**栏头**，
   * 紧挨着「打开」（原 `FootFiles` 的 `headEnd`；2026-12 起那三颗搬到**右栏底部**，见 `Chat.svelte`）。理由：它们与"打开这个目录"是同一件事的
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
  interface PendingChip {
    id: string
    kind: 'quote' | 'file' | 'dir'
    label: string
  }

  interface Props {
    /**
     * **还没发出去**的那几项（★ D344：此刻一个字节都没落盘，所以没有路径可显示）。
     * 悬停一律说"还没发送——点 × 取消"。
     */
    items: readonly PendingChip[]
    onremove: (id: string) => void
  }

  let { items, onremove }: Props = $props()
</script>

{#if items.length > 0}
  <p class="attach-chips" data-attach-chips>
    {#each items as att (att.id)}
      <span class="attach-chip" data-attach-chip={att.kind} title={$t('chat.attachPending')}>
        <span class="attach-chip-k"
          >{att.kind === 'quote'
            ? $t('chat.attachKindQuote')
            : att.kind === 'dir'
              ? $t('chat.attachKindDir')
              : $t('chat.attachKindFile')}</span
        >
        <span class="attach-chip-t ellipsis">{att.label}</span>
        <button
          type="button"
          class="btn btn--icon btn--quiet attach-chip-x"
          data-attach-remove={att.id}
          title={$t('chat.attachRemove', { label: att.label })}
          aria-label={$t('chat.attachRemove', { label: att.label })}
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
