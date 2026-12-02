<script lang="ts">
  /**
   * CodeEditor —— 编排代码的编辑框：**语法高亮 + 行号 + Tab 缩进**。
   *
   * 使用者 2026-11："编排代码的显示需要有代码高亮等专业编辑"。
   *
   * ══════════════════════════════════════════════════════════════════
   * 怎么做的（两行说明，详细在 `lib/code-highlight.ts` 顶部）
   * ══════════════════════════════════════════════════════════════════
   *
   * 下面一层 `<pre>` 画带颜色的代码（`highlightJs` 生成的 HTML），上面一层
   * **文字透明、光标可见**的 `<textarea>` 负责真正的输入。两层必须**逐字对齐**：
   *   · 同一套字体度量（`--font-mono` / `--fs-sm` / `line-height`）；
   *   · 都是 `white-space: pre`（**不折行**——折行会让两层的字符位置错开）；
   *   · 同样的 `padding`；
   *   · textarea 滚动时把 `<pre>` 的 `scrollTop/Left` 一起搬（`onscroll`）。
   *
   * ⚠️ 不用 CodeMirror / Monaco：本项目要求**离线、无 CDN 依赖**，而那两者都是几百 KB。
   *    编排代码只有几十行、语法也是我们自己的六个原语——行内高亮足够，而且
   *    "看到的就是我写的那段"这件事由 `highlightJs` 的假设（剥标签后逐字相同）钉着。
   *
   * ⚠️ Tab 插入**两个空格**而不是焦点跳走：代码里 Tab 就是缩进，跳走等于把这一行写歪。
   */
  import { afterUpdate, onDestroy, onMount } from 'svelte'
  import { highlightJs } from '../lib/code-highlight.ts'

  /** 正文（`bind:value`）。 */
  export let value = ''
  /** 内部 textarea 的 id（外面 `<label for>` 指过来用）。 */
  export let id = ''
  /** 显示行数（只影响最小高度）。 */
  export let rows = 12
  export let placeholder = ''
  export let ariaLabel = ''
  /** 只读（采纳面板里预览时用）。 */
  export let readonly = false

  let ta: HTMLTextAreaElement | null = null
  let pre: HTMLElement | null = null
  let hl: HTMLElement | null = null
  let gutter: HTMLElement | null = null

  /** 行号：按换行数算，至少 1 行。 */
  $: lines = value === '' ? 1 : value.split('\n').length
  $: highlighted = highlightJs(value)

  /** 两层的位置（滚动权威是 textarea；高亮层只跟着平移）。 */
  let offsetX = 0
  let offsetY = 0

  /**
   * 滚动同步：textarea 是滚动权威，高亮层**平移**过去。
   *
   * ★★ 为什么不是"让 `<pre>` 自己也 `overflow: auto`、同步 scrollTop/Left"（原来那样）：
   *   出现滚动条之后两层的**可视区不一样大**——
   *   · textarea 的滚动条吃掉它自己的 `clientWidth/clientHeight`（横竖各一条时两个方向都少）；
   *   · 而 `<pre>` 是 `position: absolute; inset: 0`，铺满整个 `.code`，**不会因为 textarea
   *     的滚动条而变窄/变矮**。
   *   于是代码一长（出现滚动条）彩色代码与可点区域就错开——使用者看到的是
   *   「鼠标选择的位置和文字对不上」。现在：高亮层的盒子 == textarea 的**内容盒**
   *   （`syncMetrics` 按 clientWidth/clientHeight 设宽高），它自己**不滚动**，
   *   内容整体平移（`transform`），于是两层永远逐字对齐。
   */
  function syncScroll(): void {
    if (!ta) return
    offsetX = ta.scrollLeft
    offsetY = ta.scrollTop
    // ★ D409：有了高度上限之后行号列也会被裁掉 ⇒ 它必须跟 textarea 一起滚
    //   （`overflow: hidden` 的元素照样能程序化设置 scrollTop）
    if (gutter !== null) gutter.scrollTop = ta.scrollTop
    // 内容变了（滚动条出现/消失会改 clientWidth/clientHeight）⇒ 顺手重量一次
    syncMetrics()
  }

  /** 让高亮层的盒子与 textarea 的**内容盒**一致（滚动条一出现就变，所以要跟着量）。 */
  function syncMetrics(): void {
    if (!ta || !hl) return
    hl.style.width = `${ta.clientWidth}px`
    hl.style.height = `${ta.clientHeight}px`
  }

  /** 挂载后：量一次尺寸，并在 textarea / 窗口变化时重算（滚动条出现/消失都会变）。 */
  function mount(): void {
    syncMetrics()
    if (ta === null) return
    const ro = new ResizeObserver(() => syncMetrics())
    ro.observe(ta)
    cleanupResize = () => ro.disconnect()
  }
  let cleanupResize: (() => void) | null = null

  /**
   * 每次更新之后补一遍「行号列跟着滚 + 高亮层盒子对齐」。
   *
   * ★ 为什么要有这一下（一个真缺陷，探针量出来的）：
   *   行号列的内容高度**随行数变**，而滚动位置只在 `onscroll` 里搬一次。于是"值变了
   *   和滚动同时发生"的那一拍会丢同步：`onscroll` 跑的时候行号列**还是旧的高度**
   *   （Svelte 还没刷 DOM），`gutter.scrollTop = ta.scrollTop` 被夹回 0；等新行号渲染
   *   出来，没有人再搬第二次 ⇒ 行号列停在顶部、正文停在 30px 处，**行号与代码整体错开**
   *   直到人再滚一下。同一拍里 `syncMetrics()` 量到的也是"滚动条出现之前"的盒子，
   *   于是高亮层比 textarea 宽/高一截（选择位置再次对不上，就是 D408 那个观感）。
   *   实测形状：往编辑器里塞 100 行、同时设滚动位置 ⇒ 行号列 `scrollTop` 停在 0。
   *   ⚠️ `afterUpdate` 在 DOM 刷新**之后**跑，所以这一拍搬得动。
   */
  afterUpdate(() => {
    syncMetrics()
    if (ta !== null && gutter !== null && gutter.scrollTop !== ta.scrollTop) {
      gutter.scrollTop = ta.scrollTop
    }
  })

  onDestroy(() => cleanupResize?.())
  onMount(mount)

  /** Tab = 插入两个空格（不跳焦点），并保持光标位置。 */
  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || readonly) return
    event.preventDefault()
    if (!ta) return
    const start = ta.selectionStart
    const end = ta.selectionEnd
    const next = `${value.slice(0, start)}  ${value.slice(end)}`
    value = next
    // 光标挪到插入点之后（等 DOM 更新一拍）
    queueMicrotask(() => {
      if (!ta) return
      ta.selectionStart = start + 2
      ta.selectionEnd = start + 2
    })
  }
</script>

<div class="editor" style="--rows:{rows}">
  <!-- 行号列：与正文同一套行高，滚到哪儿都对齐 -->
  <div class="gutter" bind:this={gutter} aria-hidden="true">
    {#each Array(lines) as _, i (i)}<span>{i + 1}</span>{/each}
  </div>
  <div class="code">
    <!--
      高亮层：不参与交互（pointer-events: none），只负责上色。
      `.hl` 是**裁剪框**（盒子 = textarea 的内容盒），里面的 `<pre>` 负责平移。
    -->
    <div class="hl" bind:this={hl} aria-hidden="true">
      <pre
        class="hl-pre"
        bind:this={pre}
        style:transform={`translate(${-offsetX}px, ${-offsetY}px)`}>{@html highlighted}</pre>
    </div>
    <textarea
      bind:this={ta}
      id={id === '' ? undefined : id}
      class="input"
      {placeholder}
      {readonly}
      aria-label={ariaLabel}
      spellcheck="false"
      autocomplete="off"
      autocapitalize="off"
      wrap="off"
      bind:value
      oninput={() => requestAnimationFrame(syncMetrics)}
      onscroll={syncScroll}
      onkeydown={onKeydown}
    ></textarea>
  </div>
</div>

<style>
  .editor {
    display: flex;
    align-items: stretch;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
    background: var(--surface-2);
    overflow: hidden;
    /* 最小高度 = 行数 × 行高 + 上下内距（`--rows` 由调用方给） */
    min-height: calc(var(--rows) * 1.5em + var(--sp-3) * 2);
    /*
     * ★★ D409（使用者："加一个高度限制，最好适配浏览器当前高度的值"）：
     *   上限跟着**浏览器可视高度**走（`dvh` = 动态视口高度，移动端地址栏收放时也准；
     *   老浏览器退回 `vh`）。72% 是留出顶栏 + 表单 + 动作栏之后 "代码区还能占多少"。
     *   ⚠️ 到顶之后**内部滚动**：textarea 是滚动权威，高亮层与行号列都跟着它走
     *     （`syncScroll` 里三者一起动）。
     */
    max-height: 72vh;
    max-height: 72dvh;
    font-family: var(--font-mono);
    font-size: var(--fs-sm);
    line-height: 1.5;
  }
  .editor:focus-within {
    /* D202：里面那层 textarea 是**透明文字**叠在彩色代码上的（见 `.gutter` 与 `.input`
       的注释），给它画 2px 环会横跨在代码上；所以环画在外层这块上（`outline-offset: -1px`
       让它贴着内缘，不撑破布局）。里层的 `outline: none` 就是这么来的。 */
    outline: 2px solid var(--accent);
    outline-offset: -1px;
    border-color: var(--accent);
  }
  /* 行号列：与正文同色系的淡字，不抢视线 */
  .gutter {
    display: flex;
    flex-direction: column;
    padding: var(--sp-3) var(--sp-2) var(--sp-3) var(--sp-3);
    color: var(--text-faint);
    text-align: right;
    user-select: none;
    border-right: 1px solid var(--line);
    overflow: hidden;
  }
  .gutter span {
    display: block;
    height: 1.5em;
  }
  .code {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  /*
   * ★ 两层的度量必须**逐项相同**：字体 / 行高 / 不折行。
   *   padding 单独给（`.hl-pre` 与 `.input` 都是 `var(--sp-3)`）——`.hl` 自己**没有**
   *   padding，它是裁剪框（盒子 = textarea 的内容盒，见 `syncMetrics`）。
   */
  .hl,
  .hl-pre,
  .input {
    margin: 0;
    font: inherit;
    line-height: inherit;
    white-space: pre;
    tab-size: 2;
  }
  .hl {
    position: absolute;
    left: 0;
    top: 0;
    overflow: hidden;
    pointer-events: none;
    color: var(--text-dim);
  }
  .hl-pre {
    padding: var(--sp-3);
    will-change: transform;
  }
  .input {
    padding: var(--sp-3);
    overflow: auto;
  }
  .input {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 100%;
    border: 0;
    background: transparent;
    /* ★ 文字透明、光标可见：看到的是下面那层上色后的代码，输入还是真的输入 */
    color: transparent;
    caret-color: var(--text);
    resize: vertical;
    outline: none;
  }
  .input::selection {
    background: color-mix(in srgb, var(--accent) 30%, transparent);
  }

  /* 配色用 app.css 的代码高亮令牌（与文件查看器同一套，换主题自动跟着走） */
  .hl :global(.tok-comment) {
    color: var(--text-faint);
    font-style: italic;
  }
  .hl :global(.tok-string) {
    color: var(--hl-string);
  }
  /* 正则字面量与字符串同色（都是"字面量"）：只是**单独一类 token**，
     高亮器认得出它才不会把字符类里的反引号当成模板串开头（D313） */
  .hl :global(.tok-regex) {
    color: var(--hl-string);
  }
  .hl :global(.tok-number) {
    color: var(--hl-number);
  }
  .hl :global(.tok-keyword) {
    color: var(--hl-keyword);
    font-weight: 600;
  }
  .hl :global(.tok-primitive) {
    color: var(--accent);
    font-weight: 600;
  }
</style>
