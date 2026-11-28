<script lang="ts">
  /**
   * **附件条**（D337）：引用对话 / 传文件 / 传目录，一个条、三种来源。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么是一个独立组件
   * ══════════════════════════════════════════════════════════════════
   * 使用者 2026-11：「我要设计一个通用的上传逻辑，包括引用对话，和上传文件」——
   * 三种来源的**界面**也应该是同一个：进同一条、长同一个 chip、同样可移除。
   * 二期把任务页接进来时，直接复用这个组件（`ChatComposer` 那两个 props 的形状
   * 已经证明这条路可行）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么放在输入条**上方**，而不是塞进输入框
   * ══════════════════════════════════════════════════════════════════
   * 那一行的高度由输入框决定（`docs/design/ui-style.md`）。塞第二行会让栏脚凭空
   * 长高一行——这个坑本仓库踩过（分批第 278 批的语音按钮就为这个走 `extra`）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么"选完就传"，而不是发送时才传
   * ══════════════════════════════════════════════════════════════════
   * 使用者 2026-11：「不要懒加载，立刻上传，而不是等 CLI 执行的时候」。所以本组件
   * 只负责**把选中的东西交出去**（`onquote` / `onfiles`），由父组件立刻打接口；
   * 传完之后 chip 才出现（那时文件已经在盘上了，大小/文件数都是真的）。
   */
  import type { Attachment } from '../lib/api.ts'

  interface Props {
    /** 已有的附件（服务端返回的那份，带真实路径）。 */
    attachments: readonly Attachment[]
    /** 正在传（按钮置灰、chip 区显示忙）。 */
    busy?: boolean
    /** 点「引用对话」：父组件去开那个挑对话的弹窗。 */
    onquote: () => void
    /** 选了文件 / 目录：父组件立刻上传（`dir` = 目录）。 */
    onfiles: (files: File[], kind: 'file' | 'dir') => void
    onremove: (id: string) => void
    /** 移除/上传失败要说出来（父组件决定怎么显示）。 */
    onerror?: (message: string) => void
  }

  let { attachments, busy = false, onquote, onfiles, onremove, onerror }: Props = $props()
  /* `onerror` 现在没人用（父组件自己 toast），但留着这个钩子会让"失败要说出来"
     这件事在该组件内部就有位置。 */
  void onerror

  /** 隐藏的文件输入：回形针那个按钮是它的入口（与 `ChatComposer` 同一做法）。 */
  let fileInput: HTMLInputElement | null = $state(null)
  let dirInput: HTMLInputElement | null = $state(null)

  function pick(input: HTMLInputElement | null): void {
    input?.click()
  }

  function onPicked(event: Event, kind: 'file' | 'dir'): void {
    const input = event.currentTarget as HTMLInputElement | null
    const files = [...(input?.files ?? [])]
    // 清空 value：再选同一个文件时 `change` 才会再触发
    if (input) input.value = ''
    if (files.length === 0) return
    onfiles(files, kind)
  }

  /** chip 的悬停提示：落地路径（"它到底放哪儿了"是使用者第一个问题）。 */
  function hintOf(att: Attachment): string {
    return att.files.join('\n')
  }
</script>

<!--
  ⚠️ `{#if attachments.length > 0 || true}` 这种写法不要用：这一条**永远在**
     （它是三个入口），只是没有附件时只有右边那组按钮。所以这里不套条件。
-->
<div class="attach-bar" data-attach-bar>
  {#if attachments.length > 0}
    <span class="attach-chips">
      {#each attachments as att (att.id)}
        <span class="attach-chip" data-attach-chip={att.kind} title={hintOf(att)}>
          <span class="attach-chip-k">{att.kind === 'quote' ? '引用' : att.kind === 'dir' ? '目录' : '文件'}</span>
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
    </span>
  {/if}
  <span class="attach-actions">
    <button type="button" class="btn btn--ghost" data-attach-quote disabled={busy} onclick={onquote}>
      引用对话
    </button>
    <button type="button" class="btn btn--ghost" data-attach-file disabled={busy} onclick={() => pick(fileInput)}>
      {busy ? '上传中…' : '传文件'}
    </button>
    <button type="button" class="btn btn--ghost" data-attach-dir disabled={busy} onclick={() => pick(dirInput)}>
      传目录
    </button>
    <!-- `hidden` 而不是 `display:none` 的样式类：它本来就不该占位 -->
    <input
      bind:this={fileInput}
      type="file"
      multiple
      hidden
      onchange={(e) => onPicked(e as unknown as Event, 'file')}
    />
    <!--
      ★ `webkitdirectory`：目录上传靠它拿 `webkitRelativePath`（浏览器给的相对子路径），
      服务端按"目录名/子路径"落盘（保留结构，不拍平）。不是标准属性，但三大内核都支持；
      不支持的浏览器里这个按钮会退化成"选多个文件"—— 那也比不给入口好。
    -->
    <input
      bind:this={dirInput}
      type="file"
      webkitdirectory
      multiple
      hidden
      onchange={(e) => onPicked(e as unknown as Event, 'dir')}
    />
  </span>
</div>

<style>
  /*
   * 一条**单行**的附件条：左边 chips（可换行到第二行也没关系，它自己有高度）、
   * 右边三个入口。内距与输入条那一族一致（`--sp-2` / `--sp-1`）。
   */
  .attach-bar {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-wrap: wrap;
    padding: var(--sp-1) 0;
  }
  .attach-chips {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    flex-wrap: wrap;
    min-width: 0;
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
  .attach-actions {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    margin-left: auto;
  }
</style>
