<script lang="ts">
  import { loadTemplateKit, saveFirstSentenceTemplates, templateKit } from '../lib/stores.ts'
  import { showToast } from '../lib/view.ts'
  import { t, tx } from '../lib/i18n.ts'
  import type { WebTextId } from '@agentdeck/i18n'
  import FirstSentenceTemplate from './FirstSentenceTemplate.svelte'
  import SettingsPanel from './SettingsPanel.svelte'
  import type { BlockTemplates, FirstSentenceKind, TemplateBlock } from '../lib/api.ts'

  /**
   * 设置（**主区面板**，295 批从右抽屉搬过来；外壳见 `SettingsPanel.svelte`）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 它是一个**装设置的容器**，不只有第一句话
   * ══════════════════════════════════════════════════════════════════
   *
   * 结构按"以后还要往里加"来搭：抽屉里是一串 `.drawer-section`，
   * 每一段是一件独立的事，各写各的说明；底部常驻一个共用的「保存」。
   * 现在只有一段——**第一句话模版**。
   *
   * ══════════════════════════════════════════════════════════════════
   * 第一句话模版是**全局配置**（2026-10 起按「链路 × 块」两排页签）
   * ══════════════════════════════════════════════════════════════════
   *
   * 第一句话是平台交给模型的三块：① 框架（每轮都一样）、② 身份（这个智能体是谁）、
   * ③ 任务（这次要干的事）。执行 / 审核 / 聊天**三条链路各有一套**（材料与判决契约
   * 只有审核那份有，混在一起会让两条链路互相牵制）。
   *
   * 三块的内容仍由平台组装（材料标记、标准合成这些安全件不交给模版），模版只决定
   * **位置、标题与包装**——所以「留空 = 平台默认」永远成立，而"换个 agent 只是换
   * 身份那一块"这件事在 ② 身份框里用 `{{identity}}` 摆放。
   *
   * 它挂在 workspace 上：设一次，**所有 agent 都按它来**（包括已经建好的）。
   * 最初的版本做成了每个 agent 一份，被使用者当场纠正；界面上显示的这份与
   * 执行器投递的那份也因此收在同一个接口上（`current`）。
   */
  /** ★ 295 批：设置是不是开着由**页面**决定（页面决定右栏放什么），组件只管画面板。 */
  export let onclose: () => void = () => {}

  let tab: FirstSentenceKind = 'execute'
  let block: TemplateBlock = 'frame'

  /**
   * 三块各一份的草稿（空串 = 那一块用平台默认）。
   *
   * ⚠️ 2026-11（D131）：这里原来还有第三档 `workflow`（编排）。两档合并——编排并进
   *    「任务」——之后它没有宿主了，唯一的"档"就是 `execute` 与 `chat`。
   */
  let drafts: Record<FirstSentenceKind, BlockTemplates> = {
    // ★ D337：第 ④ 块（附件清单）也有一份草稿——空串 = 平台默认
    execute: { frame: '', identity: '', attachments: '', task: '' },
    chat: { frame: '', identity: '', attachments: '', task: '' },
  }
  /**
   * 初始值**每次打开取一次**（不是"一辈子取一次"）。
   *
   * ⚠️ 取一次是为了"正在编辑时 store 刷新把内容冲掉"（保存之后 store 会刷新，
   *    那一冲会让使用者以为自己写的东西没了）。但"只取一次"曾经写成了一辈子：
   *    `seeded` 设成 true 之后**从来不重置**，于是**第一次打开之后它永远是 true**
   *    —— 取消/关闭之后再打开，框里留着的是上一次**没保存**的草稿，而不是已保存
   *    的值。使用者报的正是这个：「我修改了内容，没有保存直接点关闭，重新打开，
   *    内容没有恢复」。
   *
   * 现在：关掉抽屉就把这件事清掉（连同草稿），下一次打开重新取一遍。
   */
  let seeded = false
  let busy = false
  let error = ''

  const emptyKit = (): BlockTemplates => ({ frame: '', identity: '', task: '' })
  /**
   * ★ 必须**值拷贝**，不能把 `$templateKit.current[kind]` 的引用直接塞进草稿：
   *   草稿是"正在编辑、没保存"的东西，打字会**原地改对象**——引用同一个对象时，
   *   那一改会把 store 里"已保存的那份"也改掉，于是重开设置时读到的是上一次
   *   没保存的草稿（使用者报过"内容没有恢复"）。
   */
  const copyKit = (t?: BlockTemplates): BlockTemplates => ({
    frame: t?.frame ?? '',
    identity: t?.identity ?? '',
    task: t?.task ?? '',
  })

  /**
   * ★ 295 批：面板是**挂载即打开**（页面只在"设置开着"时渲染它），所以原来那些
   *   `if (open && …)` 的门换成"挂载时就做一次"——否则 `open` 永远是 undefined，
   *   模版库永远不加载、草稿永远不铺（实测就是这句"condition will always return true"）。
   */
  $: if ($templateKit === null) void loadTemplateKit()
  $: if (!seeded && $templateKit !== null) {
    drafts = {
      execute: copyKit($templateKit.current.execute),
      chat: copyKit($templateKit.current.chat),
    }
    seeded = true
    error = ''
  }

  /**
   * ★ 关上就丢弃草稿，下一次打开重新取已保存的值。
   *
   * 清空这些行是给"打开时那份配置还没取回来"的窗口用的：那一刻宁可显示占位符，
   * 也不要先闪一段上一次的残稿——"取消之后还留着"正是这个 bug 的样子。
   */
  /**
   * ⚠️ "关掉就丢弃草稿"这一段随抽屉一起删了：面板**卸载即关闭**，下一次打开是新的
   *   实例、草稿天然是新的（原来的清空逻辑只是为了处理"同一个组件实例被复用"）。
   *   如果留着，`!open` 恒为真 ⇒ 会不停地清空正在编辑的草稿。
   */

  // ★ D337：`attachments` 在 `BlockTemplates` 上是**可选**（老形状兼容），这里兜成空串——
  //   "没写"与"空串"在语义上都是"用平台默认"。
  $: current = drafts[tab][block] ?? ''
  /**
   * ★ 当前这一页签（链路 × 块）的模版，平台替你调整过什么。
   *
   * 库里的老模版（框架框）里可能还写着退役变量；执行器与这个接口都会先迁移（内容
   * 由平台组装）。所以这里必须**说出来**——否则使用者看到的是一份"写了却不起作用"
   * 的文本，而真正投递的是另一份。
   */
  $: adjustment = $templateKit?.adjustments?.[tab]?.[block] ?? null
  $: adjustedList = (adjustment?.removed ?? []).map((n) => `{{${n}}}`).join('、')
  function setCurrent(next: string): void {
    drafts[tab][block] = next
  }
  function kindDirty(kind: FirstSentenceKind): boolean {
    return (
      drafts[kind].frame.trim() !== '' ||
      drafts[kind].identity.trim() !== '' ||
      drafts[kind].task.trim() !== ''
    )
  }
  // ★ D337：四个块（① 框架 / ② 身份 / ④ 附件 / ③ 任务）
  const BLOCKS: TemplateBlock[] = ['frame', 'identity', 'attachments', 'task']
  /**
   * 块页签的标签键。⚠️ 不能拼字符串再传给 `$t`：它的参数是**字面量联合**
   *   （`WebTextId`），拼出来的 `string` 过不了类型——字典加键时这里必须同步。
   */
  const BLOCK_TAB_KEY: Record<TemplateBlock, WebTextId> = {
    frame: 'tpl.settings.tabFrame',
    identity: 'tpl.settings.tabIdentity',
    attachments: 'tpl.settings.tabAttachments',
    task: 'tpl.settings.tabTask',
  }

  async function save(): Promise<void> {
    busy = true
    error = ''
    try {
      // ★ 九块全发（PATCH 语义：某一块空串 = 回到平台默认）。
      //    `drafts` 是从 `current` 取来的，所以这里发出去的就是界面显示的那份。
      await saveFirstSentenceTemplates({
        execute: drafts.execute,
          chat: drafts.chat,
      })
      showToast(tx('tpl.settings.savedToast'))
      onclose()
    } catch (err) {
      // 服务端的原文带回来：校验在那边（它是权威），这里不改写它
      error = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }
</script>

  <!--
    ★ 分批第 295 批（使用者："聊天设置，智能体设置，都改成和沉淀设置一样，放在主区"）：
    **不再是右抽屉**，而是主区面板（与沉淀设置、技能/工具的「安装」同一族）。
    抽屉会盖住右栏正在看的那个智能体；面板把右栏整块换掉、左栏还在。
    ⚠️ 头部那颗返回**一直可见**（列表被面板换掉了，没有别的回去的路）；
      Esc 不再拦（它不是浮层）。
  -->
  <SettingsPanel
    title={$t('tpl.settings.title')}
    subtitle={$t('tpl.settings.subtitle')}
    onback={onclose}
  >
    {#snippet body()}
    <form
      id="settings-form"
      class="settings-form"
      onsubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <!-- ══════════════ 第一句话模版 ══════════════ -->
      <section class="drawer-section">
        <h3>{$t('tpl.settings.sectionTitle')}</h3>
        <p class="hint">
          {$t('tpl.settings.hint.threeBlocks.before')}<strong>{$t('tpl.settings.hint.threeBlocks.strong')}</strong>{$t('tpl.settings.hint.threeBlocks.after')}
          {$t('tpl.settings.hint.blocksPlatform.before')}<strong>{$t('tpl.settings.hint.blocksPlatform.strong')}</strong>{$t('tpl.settings.hint.blocksPlatform.after')}
          <strong>{$t('tpl.settings.hint.emptyMeans')}</strong>{$t('tpl.settings.hint.platformDefault')}
          <br />
          {$t('tpl.settings.hint.isGlobal')}<strong>{$t('tpl.settings.hint.global.strong')}</strong>{$t('tpl.settings.hint.global.colon')}<strong>{$t('tpl.settings.hint.everyAgent.strong')}</strong>{$t('tpl.settings.hint.everyAgent.short')}
        </p>

        <!-- 第一排：链路页签 -->
        <div class="tabs">
          <button
            type="button"
            class="tab"
            class:active={tab === 'execute'}
            onclick={() => (tab = 'execute')}
          >
            {$t('tpl.settings.tabExecute')}
            {#if kindDirty('execute')}<span class="dot">●</span>{/if}
          </button>
          <!--
            ⚠️ 2026-11（S6）：这里原来有第三个页签「审核」。审核 run 退场（D125）之后
            服务端只认 execute / chat 两档，而这一页还画着它 ⇒ 点得开、
            框能写、**保存什么都不发生**（服务端按 `ALL_KINDS` 遍历，`review` 根本
            不在里面）。那正是"接口接受了、行为上不存在"，所以页签一并删掉。
          -->
          <button
            type="button"
            class="tab"
            class:active={tab === 'chat'}
            onclick={() => (tab = 'chat')}
          >
            {$t('tpl.settings.tabChat')}
            {#if kindDirty('chat')}<span class="dot">●</span>{/if}
          </button>
          <!--
            ⚠️ 2026-11（D131）：这里原来还有第三个页签「编排」。它与「任务」的默认模版
            除一级标题外**逐字相同**，所以并进「任务」了——"是不是编排发起的"与
            "这段话该说什么"无关。想给编排的 agent 单独交代，用那条流程的任务书与
            那个 agent 的「指令」。
          -->
        </div>

        <!-- 第二排：块页签（① 框架 / ② 身份 / ③ 任务） -->
        <div class="tabs block-tabs">
          {#each BLOCKS as b (b)}
            <button
              type="button"
              class="tab"
              class:active={block === b}
              onclick={() => (block = b)}
            >
              {$t(BLOCK_TAB_KEY[b])}
              {#if (drafts[tab]?.[b] ?? '').trim() !== ''}<span class="dot">●</span>{/if}
            </button>
          {/each}
        </div>

        {#if adjustment !== null && adjustment.removed.length > 0}
          <p class="notice warn" data-tpl-adjusted>
            {$t('tpl.adjusted.before')}<code>{adjustedList}</code>{$t('tpl.adjusted.after')}
            {#if adjustment.orphanLines.length > 0}
              <br />
              {$t('tpl.adjusted.orphan', { lines: adjustment.orphanLines.join('、') })}
            {/if}
          </p>
        {/if}
        {#if $templateKit === null}
          <p class="empty-value">{$t('tpl.settings.kitUnavailable')}</p>
        {:else}
          <!--
            只显示当前页签那一个编辑器。`{#key}` 是有用的：切页签时把组件
            整个重建，于是它内部的"预览打开了""变量清单展开了"跟着复位——
            预览属于**这一份**模版，不该跟着串到另一份上。
          -->
          {#key `${tab}:${block}`}
            <FirstSentenceTemplate
              kind={tab}
              block={block}
              value={current}
              onchange={setCurrent}
              showLabel={false}
            />
          {/key}
        {/if}
      </section>

      <!-- 以后的设置往这里加：一段一件独立的事，底部那个「保存」是共用的 -->
    </form>

    {/snippet}
    {#snippet foot()}
      <button
        type="submit"
        form="settings-form"
        class="btn btn--primary"
        disabled={busy || $templateKit === null}
        title={busy ? $t('common.busyHint') : $templateKit === null ? $t('settings.kitNotLoaded') : undefined}
      >
        {busy ? $t('common.saving') : $t('common.save')}
      </button>
      <button
        type="button"
        class="btn btn--secondary"
        onclick={onclose}
        disabled={busy}
        title={busy ? $t('common.busyHint') : undefined}
        >{$t('common.cancel')}</button
      >
      {#if error}
        <div class="notice bad settings-error">{error}</div>
      {:else}
        <span class="faint fs-xs">{$t('tpl.settings.savedHint.before')}<strong>{$t('tpl.settings.savedHint.strong')}</strong>{$t('tpl.settings.savedHint.after')}</span>
      {/if}
    {/snippet}
  </SettingsPanel>

<style>
  .settings-form { width: 100%; min-width: 0; }

  .settings-form .tabs {
    display: flex;
    gap: var(--sp-1);
    border-bottom: 1px solid var(--line);
    margin: var(--sp-3) 0;
  }

  .settings-form .block-tabs {
    /* 第二排是"块"：紧贴第一排、更矮一点，视觉上是一组里的次级页签 */
    margin: calc(-1 * var(--sp-2)) 0 var(--sp-3);
  }

  .settings-form .tab {
    background: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: var(--radius-none);
    color: var(--text-faint);
    padding: var(--sp-2) var(--sp-4);
    cursor: pointer;
  }

  .settings-form .tab.active {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }

  .settings-form .tab .dot { font-size: var(--fs-xs); margin-left: 4px; }

  /* 校验错误可能是好几条，一句一行读得清 */
  .settings-error { white-space: pre-line; }
</style>
