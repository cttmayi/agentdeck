<script lang="ts">
  /**
   * **使用指南阅读器**（D494）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么是全屏模态，而不是新页面 / 新增侧栏项
   * ══════════════════════════════════════════════════════════════════
   *
   * 指南是「关于」页的子内容（"这一台怎么用"的一部分），不是产品的第六个主界面。
   * 加一个侧栏项会改产品主结构（那是另一个决定）；而指南本身要**连续读**（多屏、
   * 代码块、表格），塞进关于页那六张卡里又读不了。所以：全屏浮层 + 左侧目录 + 右侧正文。
   *
   * 壳沿用 `.drawer-backdrop` + `.modal.full`（与 mermaid 放大浮层同一形状）——
   * 同一种"盖住一屏看东西"不该有第二套实现。
   *
   * ══════════════════════════════════════════════════════════════════
   * 正文用**自己的**渲染器画
   * ══════════════════════════════════════════════════════════════════
   *
   * 指南里没有 HTML，但 md 是文件内容 ⇒ 一律走 `renderMarkdown()`（先摘结构 →
   * 再转义 → 最后拼标签，raw HTML 不认），挂载后再 `enhanceMarkdownAction` 上色与画图。
   * 与 `FileViewer` 的 md 面完全同一套。
   */
  import { onMount } from 'svelte'
  import { api, fetchGuideDoc, fetchGuideIndex, type GuideDoc, type GuideEntry } from '../lib/api.ts'
  import { renderMarkdown } from '../lib/markdown.ts'
  import { enhanceMarkdownAction } from '../lib/markdown-enhance.ts'
  import { markdownHtmlMode } from '../lib/markdown-html.ts'
  import { showToast } from '../lib/view.ts'
  import { t } from '../lib/i18n.ts'

  export let onclose: () => void = () => {}

  /** 目录清单（进来先取一次）。 */
  let entries: GuideEntry[] = []
  let unavailable = ''
  /** 当前这篇（`null` = 还没取到）。 */
  let doc: GuideDoc | null = null
  let loading = true

  $: rendered = doc === null ? '' : renderMarkdown(doc.markdown, { html: $markdownHtmlMode })

  async function open(slug: string): Promise<void> {
    loading = true
    try {
      doc = await fetchGuideDoc(slug)
    } catch (err) {
      doc = null
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      loading = false
    }
  }

  onMount(() => {
    void (async () => {
      try {
        const index = await fetchGuideIndex()
        entries = index.entries
        unavailable = index.available ? '' : index.reason
        const first = entries[0]
        if (first !== undefined) await open(first.slug)
        else loading = false
      } catch (err) {
        unavailable = err instanceof Error ? err.message : String(err)
        loading = false
      }
    })()
  })

  /** Esc 关掉：在**捕获阶段**截住（与 mermaid 浮层同一个理由——别让别的 Esc 处理跟着反应）。 */
  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onclose()
  }

  /** 把 `docs/guide` 交给系统文件管理器（想改指南就去改那份 md）。 */
  async function reveal(): Promise<void> {
    try {
      await api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: 'docs/guide' }) })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

<div class="drawer-backdrop" role="presentation" onclick={onclose}></div>

<div class="modal full guide" role="dialog" aria-modal="true" aria-label={$t('guide.title')}>
  <div class="modal-head">
    <h2>{$t('guide.title')}</h2>
    <button type="button" class="btn btn--ghost" data-guide-reveal onclick={() => void reveal()}>
      {$t('guide.reveal')}
    </button>
    <button type="button" class="btn btn--ghost" data-guide-close onclick={onclose}>
      {$t('common.close')}
    </button>
  </div>
  <div class="modal-body fill-body guide-body">
    {#if unavailable !== ''}
      <p class="empty" data-guide-unavailable>{unavailable}</p>
    {:else}
      <!-- 左侧目录：章节顺序来自文件名（01–07） -->
      <nav class="guide-toc" aria-label={$t('guide.title')}>
        {#each entries as entry (entry.slug)}
          <button
            type="button"
            class="nav-item"
            class:active={doc?.slug === entry.slug}
            data-guide-slug={entry.slug}
            onclick={() => void open(entry.slug)}
          >{entry.title}</button>
        {/each}
      </nav>
      <div class="guide-doc" data-guide-body>
        {#if loading}
          <div class="skeleton skeleton--block"></div>
        {:else if doc !== null}
          <article class="markdown" use:enhanceMarkdownAction>{@html rendered}</article>
        {/if}
      </div>
    {/if}
  </div>
</div>
