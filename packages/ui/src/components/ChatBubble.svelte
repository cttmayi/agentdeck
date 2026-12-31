<script lang="ts">
  /**
   * 一条对话消息：`说的人 + 气泡`（聊天页与沉淀页**同一份**）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么抽出来（分批第 194 批，使用者连着两次提同一件事）
   * ══════════════════════════════════════════════════════════════════
   *
   * 「目前沉淀还是显示「起草 run run 01M6… 已完成 完整日志」 更像任务，不像是对话方式」，
   * 改掉 run 抬头之后又说「还是觉得应该像聊天那页的对话方式」——**要的不是文案，是形状**：
   * 聊天页一条消息长这样（`views/Chat.svelte`）：
   *
   *   <article class="turn">
   *     <div class="who faint fs-xs">你</div>      ← 与气泡**同一行**、贴气泡左边（D350）
   *     <div class="bubble user">…</div>          ← 人说的话，靠右、底色深一档
   *     <article class="bubble agent markdown">…</article>  ← agent 说的，满宽、Markdown
   *   </article>
   *
   * 而沉淀页有**第二份**自己的形状（`.qa-msg` / `.crystal-msg` / 抽屉分节），第三份在
   * 提问向导里。同一件事三份标记，永远只会有两份是新的——所以这里收成一份。
   *
   * ⚠️ **样式不是抄的、是搬的**：`.bubble` 的圆角用令牌（不用 100px 胶囊——多行文本上会
   *    变成两条夸张的弧线，这个仓库已经因为同一个原因改过一次 chips）、user 靠右 85% 上限、
   *    agent 满宽。两页共用这一份定义，改一次两处都对。
   *
   * 内容三种来源，按传进来的那个画：
   *   · `html`（已渲染的 Markdown，调用方负责先转义再拼标签，见 `lib/markdown.ts`）；
   *   · `text`（纯文本，原样保留换行）；
   *   · `children`（自定义内容，比如实时日志或一串动作）。
   */
  import type { Snippet } from 'svelte'

  let {
    /** 气泡归属：`user` = 人说的（靠右、深一档）；`agent` = 对方说的（满宽）。 */
    role = 'agent',
    /**
     * 说的人那行小字（`你` / 某个 agent + 这一轮的统计）。空串 = 不画。
     *
     * ★ D350：它现在与气泡**同一行**——贴在气泡左边、与气泡**首行**对齐（原来在气泡上方
     *   单独占一行，一条短消息就要两行高度）。使用者："聊天页的『你』和气泡高度对齐吧，
     *   这样紧凑些"。
     */
    who = '',
    /** 已渲染的 Markdown（**调用方**负责安全：先转义再拼自己的标签）。 */
    html = '',
    /** 纯文本（保留换行；与 `html` 二选一）。 */
    text = '',
    /** 半透明（"正在发出去"那一态）。 */
    pending = false,
    /**
     * 气泡里装的是**已渲染的 Markdown**（`children` 那一路也要关掉 `pre-wrap`）。
     *
     * ⚠️ 分批第 196 批量到的真缺陷：`children` 那一路原来只有 `.bubble`（带 `white-space:
     *    pre-wrap`），而 `{@html renderMarkdown(...)}` 自己的块级元素之间还有换行 ⇒ 每个
     *    换行都多渲染出一个空行（使用者："显示的对话信息每个换行有多一个空行出来"）。
     *    聊天页走的是 `html` 那一路（有 `.markdown` 分类），所以只有沉淀页有这毛病。
     */
    markdown = false,
    /**
     * ★ D343：**气泡内顶部那一块**（引用块：这一轮带了哪些料）。
     *
     * 为什么放在气泡**里面**、且在最上面：使用者定的形状——「这一轮引用了《…》整段，3 轮」
     * 就该像微信/Telegram 的引用回复那样，是这条消息的一个**块**，然后才是你的原话。
     * ⚠️ 调用方要给它 `user-select: none`：它是平台写的注脚，**不能被拖选复制**成
     * "你说过的话"（`ChatTurn.userText` 是记忆整理核对你原话的依据，D320 的纪律）。
     */
    head,
    /** 气泡里的自定义内容（有它就不画 `html`/`text`）。 */
    children,
    /** `who` 那一行右侧的动作（比如聊天/沉淀的「停止」——它属于"这一轮"，不属于气泡内容）。 */
    whoExtra,
  }: {
    role?: 'user' | 'agent'
    who?: string
    html?: string
    text?: string
    pending?: boolean
    markdown?: boolean
    head?: Snippet
    children?: Snippet
    whoExtra?: Snippet
  } = $props()
</script>

<article class="turn" data-chat-turn data-turn-role={role}>
  {#if who !== '' || whoExtra}
    <div class="who faint fs-xs">
      {#if who !== ''}<span>{who}</span>{/if}
      {#if whoExtra}{@render whoExtra()}{/if}
    </div>
  {/if}
  {#if children}
    <div class="bubble {role}" class:markdown class:pending>
      {#if head}{@render head()}{/if}
      {@render children()}
    </div>
  {:else if html !== ''}
    <article class="bubble {role} markdown" class:pending>
      {#if head}{@render head()}{/if}
      {@html html}
    </article>
  {:else}
    <div class="bubble {role}" class:pending>
      {#if head}{@render head()}{/if}
      {text}
    </div>
  {/if}
</article>

<style>
  /**
   * ★ D350：「谁」与气泡**同一行**（原来是一上一下两行，一条短消息也要两行高度）。
   *
   * `align-items: flex-start` + `.who` 自己补上气泡那份 `padding-top` 的等价量，
   * 让那行小字与气泡的**第一行文字**对齐——长消息时标签停在顶部，不会飘在中间。
   * 行的方向由角色决定：`user` 靠右（气泡仍是"我说的话别横贯整栏"），其余靠左。
   */
  .turn {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    min-width: 0;
  }

  /* user 这一侧的「你」要**贴着气泡左边**，所以整组（标签 + 气泡）靠右 */
  .turn[data-turn-role='user'] {
    justify-content: flex-end;
  }

  .who {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex: none;
    white-space: nowrap;
    /* 与气泡首行文字对齐：气泡的上内边距 + 同样高的行盒（基线才会落在同一条线上） */
    padding-top: var(--sp-2);
    line-height: calc(var(--lh-base) * var(--fs-base));
  }

  /**
   * ⚠️ 圆角用令牌（8px），不用那种 100px 的"胶囊"：
   *    气泡动辄好几行，大圆角在多行文本上会变成两条夸张的弧线，
   *    看起来像渲染坏了（项目里已经因为同一个原因改过一次 chips）。
   */
  .bubble {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-2) var(--sp-3);
    /* ★ D185：气泡里装的是**要读的正文**（对话内容、agent 的答复）⇒ 正文档 14。
       原来是 `--fs-sm`(13)：气泡里的字比旁边的按钮/说明还小一档，而它恰恰是读得
       最多的那块。（`.markdown` 自己在 app.css 里也已经从 13 提到 14，两处必须同档，
       否则同一个气泡里"纯文本"与"渲染出来的 markdown"又会是两个字号。） */
    font-size: var(--fs-base);
    line-height: var(--lh-base);
    white-space: pre-wrap;
    word-break: break-word;
    min-width: 0;
  }

  .bubble.user {
    background: var(--surface-2);
    max-width: 85%;
  }

  .bubble.agent {
    /* ★ D350：`.turn` 改成横排之后，气泡是 flex 项 ⇒ 不写 `flex: 1` 就会缩成内容宽
       （原来在竖排里"宽度 auto = 整栏"是白拿的）。 */
    flex: 1;
    background: var(--surface);
    /* ★★ D209：**不再限制 agent 气泡的宽度**（原来跟正文一起被 `--measure` 卡在 640，
       在 958px 的消息流里左边空掉 318px）。现在它跟着消息流走；要断行由原文自己决定。
       用户气泡不动：它本来就有 85% 上限（那是"我说的话别横贯整栏"的语义）。 */
  }

  .bubble.pending {
    opacity: 0.6;
  }

  /* Markdown 气泡里不要 pre-wrap——块级元素自己管换行，留着会多出一堆空行 */
  .bubble.markdown {
    white-space: normal;
  }

  .bubble.markdown :global(p) {
    margin: 0 0 var(--sp-2);
  }

  .bubble.markdown :global(p:last-child) {
    margin-bottom: 0;
  }

  .bubble.markdown :global(pre) {
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    padding: var(--sp-2);
    overflow-x: auto;
  }

  .bubble.markdown :global(.code-command-block > pre) {
    padding-right: 5.5rem;
    border: 0;
    border-radius: var(--radius-none);
    background: transparent;
  }
</style>
