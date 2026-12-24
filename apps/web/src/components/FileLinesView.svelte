<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import { t } from '../lib/i18n.ts'
  import { ApiError } from '../lib/api.ts'
  import { readFileLines } from '../lib/file-actions.ts'
  import {
    FILE_LINE_PAGE_DEFAULT,
    fileLineWindow,
    pageStartsForWindow,
    type FileLinesPage,
    type FileTextLine,
  } from '../lib/file-lines.ts'

  export let base: string
  export let path: string
  export let initialLine: number | null = null

  const ROW_HEIGHT = 20
  const OVERSCAN = 40
  const PAGE_SIZE = FILE_LINE_PAGE_DEFAULT

  interface DisplayLine {
    number: number
    text: string
    truncated: boolean
    loading: boolean
  }

  let scroller: HTMLDivElement | null = null
  let resizeObserver: ResizeObserver | null = null
  let scrollFrame: number | null = null
  let disposed = false
  let generation = 0

  let totalLines: number | null = null
  let version = ''
  let lineCache = new Map<number, FileTextLine>()
  let loadedPages = new Set<number>()
  let inFlightPages = new Set<number>()
  let rows: DisplayLine[] = []
  let windowStart = 1
  let windowEnd = 0
  let visibleStart = 1
  let visibleEnd = 0
  let loading = true
  let loadingPages = false
  let error = ''
  let focusLine: number | null = initialLine
  let jumpValue = initialLine === null ? '' : String(initialLine)
  let jumpError = ''

  function messageOf(err: unknown): string {
    if (
      err instanceof ApiError &&
      err.body !== null &&
      typeof err.body === 'object' &&
      (err.body as { code?: unknown }).code === 'file_version_changed'
    ) {
      return $t('files.linesChanged')
    }
    return err instanceof Error ? err.message : String(err)
  }

  function pageStartOf(line: number): number {
    return Math.floor((Math.max(1, line) - 1) / PAGE_SIZE) * PAGE_SIZE + 1
  }

  function stopForChange(): void {
    generation += 1
    totalLines = null
    version = ''
    lineCache = new Map()
    loadedPages = new Set()
    inFlightPages = new Set()
    rows = []
    windowStart = 1
    windowEnd = 0
    visibleStart = 1
    visibleEnd = 0
    error = $t('files.linesChanged')
    loadingPages = false
  }

  function acceptPage(page: FileLinesPage): boolean {
    if (version === '') version = page.version
    else if (version !== page.version) {
      stopForChange()
      return false
    }
    if (totalLines === null) totalLines = page.totalLines
    else if (totalLines !== page.totalLines) {
      stopForChange()
      return false
    }
    for (const line of page.lines) lineCache.set(line.number, line)
    loadedPages.add(page.startLine)
    return true
  }

  function rebuildRows(): void {
    const next: DisplayLine[] = []
    for (let number = windowStart; number <= windowEnd; number++) {
      const hit = lineCache.get(number)
      next.push(
        hit === undefined
          ? { number, text: '', truncated: false, loading: true }
          : { ...hit, loading: false },
      )
    }
    rows = next
  }

  async function ensureRange(start: number, end: number): Promise<void> {
    if (totalLines === null || totalLines === 0) return
    const wanted = pageStartsForWindow(
      Math.max(1, start),
      Math.min(totalLines, end),
      PAGE_SIZE,
    ).filter((pageStart) => !loadedPages.has(pageStart) && !inFlightPages.has(pageStart))
    if (wanted.length === 0) return
    const capturedGeneration = generation
    loadingPages = true
    const jobs = wanted.map(async (pageStart) => {
      inFlightPages.add(pageStart)
      try {
        const page = await readFileLines(base, path, pageStart, PAGE_SIZE)
        if (disposed || capturedGeneration !== generation) return
        acceptPage(page)
      } catch (err) {
        if (disposed || capturedGeneration !== generation) return
        const message = messageOf(err)
        if (message === $t('files.linesChanged')) stopForChange()
        else error = message
      } finally {
        if (capturedGeneration === generation) inFlightPages.delete(pageStart)
      }
    })
    await Promise.all(jobs)
    if (disposed || capturedGeneration !== generation) return
    loadingPages = inFlightPages.size > 0
    rebuildRows()
  }

  function attachResizeObserver(): void {
    if (scroller === null || resizeObserver !== null || typeof ResizeObserver === 'undefined') return
    resizeObserver = new ResizeObserver(() => refreshWindow())
    resizeObserver.observe(scroller)
  }

  function refreshWindow(): void {
    if (totalLines === null) return
    if (totalLines === 0) {
      windowStart = 1
      windowEnd = 0
      visibleStart = 1
      visibleEnd = 0
      rows = []
      return
    }
    if (scroller === null) return
    const scrollTop = Math.max(0, scroller.scrollTop)
    const viewportHeight = scroller.clientHeight
    visibleStart = Math.min(totalLines, Math.floor(scrollTop / ROW_HEIGHT) + 1)
    visibleEnd = Math.min(
      totalLines,
      Math.max(visibleStart, Math.ceil((scrollTop + Math.max(ROW_HEIGHT, viewportHeight)) / ROW_HEIGHT)),
    )
    const next = fileLineWindow({
      scrollTop,
      viewportHeight,
      rowHeight: ROW_HEIGHT,
      totalLines,
      pageSize: PAGE_SIZE,
      overscan: OVERSCAN,
    })
    windowStart = next.start
    windowEnd = next.end
    rebuildRows()
    void ensureRange(windowStart, windowEnd)
  }

  function onScroll(): void {
    if (scrollFrame !== null) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null
      refreshWindow()
    })
  }

  async function centerLine(line: number): Promise<void> {
    if (totalLines === null || line < 1 || line > totalLines) return
    await ensureRange(line, line)
    if (disposed || !lineCache.has(line)) return
    await tick()
    focusLine = line
    if (scroller !== null) {
      const oneThird = Math.max(0, (scroller.clientHeight - ROW_HEIGHT) / 3)
      scroller.scrollTop = Math.max(0, (line - 1) * ROW_HEIGHT - oneThird)
    }
    refreshWindow()
  }

  async function loadInitial(targetLine: number | null): Promise<void> {
    loading = true
    error = ''
    const requested = targetLine !== null && targetLine >= 1 ? targetLine : 1
    const capturedGeneration = generation
    try {
      const page = await readFileLines(base, path, pageStartOf(requested), PAGE_SIZE)
      if (disposed || capturedGeneration !== generation) return
      if (!acceptPage(page)) return
      loading = false
      await tick()
      if (disposed || capturedGeneration !== generation) return
      attachResizeObserver()
      if (targetLine !== null && totalLines !== null) {
        if (targetLine > totalLines) {
          focusLine = null
          jumpError = $t('files.linesOutOfRange', {
            line: String(targetLine),
            total: String(totalLines),
          })
        } else {
          await centerLine(targetLine)
          return
        }
      }
      refreshWindow()
    } catch (err) {
      if (disposed || capturedGeneration !== generation) return
      error = messageOf(err)
      loading = false
    }
  }

  async function reload(): Promise<void> {
    generation += 1
    totalLines = null
    version = ''
    lineCache = new Map()
    loadedPages = new Set()
    inFlightPages = new Set()
    rows = []
    jumpError = ''
    error = ''
    loadingPages = false
    await loadInitial(focusLine)
  }

  async function submitJump(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    jumpError = ''
    const raw = jumpValue.trim()
    if (!/^\d+$/.test(raw)) {
      jumpError = $t('files.linesInvalid')
      return
    }
    const line = Number(raw)
    if (!Number.isSafeInteger(line) || line < 1) {
      jumpError = $t('files.linesInvalid')
      return
    }
    if (totalLines === null) return
    if (line > totalLines) {
      jumpError = $t('files.linesOutOfRange', {
        line: String(line),
        total: String(totalLines),
      })
      return
    }
    await centerLine(line)
  }

  onMount(() => {
    void loadInitial(initialLine)
  })

  onDestroy(() => {
    disposed = true
    generation += 1
    resizeObserver?.disconnect()
    if (scrollFrame !== null) cancelAnimationFrame(scrollFrame)
  })
</script>

<div class="fv-lines fv-fillable">
  <div class="fv-lines-bar">
    <span class="fv-lines-mode" data-file-lines-mode>{$t('files.largeFileReadonly')}</span>
    <form class="fv-lines-jump" onsubmit={(event) => void submitJump(event)}>
      <label>
        <span>{$t('files.linesJumpLabel')}</span>
        <input
          type="text"
          inputmode="numeric"
          bind:value={jumpValue}
          disabled={totalLines === null}
          data-line-jump
        />
        <span>{$t('files.linesJumpUnit')}</span>
      </label>
      <button type="submit" class="btn btn--secondary btn--sm" disabled={totalLines === null}>
        {$t('files.linesJump')}
      </button>
    </form>
    {#if totalLines !== null && totalLines > 0}
      <span class="faint fs-xs" data-line-range>
        {$t('files.linesRange', {
          start: String(visibleStart),
          end: String(visibleEnd),
          total: String(totalLines),
        })}
      </span>
    {/if}
    {#if loadingPages}<span class="faint fs-xs">{$t('files.linesLoading')}</span>{/if}
  </div>

  {#if jumpError !== ''}
    <div class="notice bad" data-line-jump-error>{jumpError}</div>
  {/if}

  {#if error !== ''}
    <div class="notice bad" data-file-lines-error>
      <p>{error}</p>
      <button type="button" class="btn btn--secondary btn--sm" onclick={() => void reload()}>
        {$t('files.linesReload')}
      </button>
    </div>
  {:else if loading}
    <div class="skeleton"></div>
  {:else if totalLines === 0}
    <div class="fv-note faint fs-sm" data-file-lines-empty>{$t('files.linesEmpty')}</div>
  {:else}
    <div
      class="fv-lines-scroll"
      bind:this={scroller}
      onscroll={onScroll}
      data-readonly-lines
    >
      <div
        class="fv-lines-track"
        style={`padding-top:${(windowStart - 1) * ROW_HEIGHT}px;padding-bottom:${Math.max(0, (totalLines ?? 0) - windowEnd) * ROW_HEIGHT}px`}
      >
        {#each rows as row (row.number)}
          <div
            class="fv-line-row"
            class:is-focus={focusLine === row.number}
            class:is-loading={row.loading}
            data-fv-line={row.number}
          >
            <span class="fv-line-number">{row.number}</span>
            <span class="fv-line-text"
              >{row.text}{#if row.truncated}<span class="fv-line-truncated"
                  >{$t('files.linesTruncated')}</span
                >{/if}</span
            >
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  .fv-lines {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .fv-lines-bar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-3);
  }

  .fv-lines-mode {
    font-size: var(--fs-sm);
    font-weight: 600;
    line-height: 1;
    color: var(--text-dim);
  }

  .fv-lines-jump {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
  }

  .fv-lines-jump label {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
    font-size: var(--fs-sm);
    line-height: 1;
  }

  .fv-lines-jump input {
    width: 6.5rem;
    margin: 0;
    text-align: right;
  }

  .fv-lines-scroll {
    flex: 1 1 0;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--bg);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
  }

  .fv-lines-track {
    width: max-content;
    min-width: 100%;
    box-sizing: border-box;
  }

  .fv-line-row {
    display: flex;
    align-items: stretch;
    width: max-content;
    min-width: 100%;
    height: 20px;
    line-height: 20px;
    white-space: pre;
  }

  .fv-line-row.is-focus {
    background: color-mix(in srgb, var(--accent) 24%, transparent);
  }

  .fv-line-number {
    position: sticky;
    left: 0;
    z-index: 1;
    flex: 0 0 auto;
    min-width: 5rem;
    box-sizing: border-box;
    padding: 0 var(--sp-2);
    border-right: 1px solid var(--line);
    background: var(--bg);
    color: var(--text-faint);
    text-align: right;
    user-select: none;
  }

  .fv-line-row.is-focus .fv-line-number {
    background: var(--accent-dim);
    color: var(--on-accent);
    font-weight: 700;
  }

  .fv-line-text {
    flex: 1 0 auto;
    padding: 0 var(--sp-3);
    white-space: pre;
  }

  .fv-line-row.is-loading .fv-line-text {
    color: transparent;
  }

  .fv-line-truncated {
    margin-left: var(--sp-3);
    color: var(--text-faint);
    font-family: var(--font);
  }
</style>
