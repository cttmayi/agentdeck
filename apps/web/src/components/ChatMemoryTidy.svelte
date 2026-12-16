<script lang="ts">
  /**
   * 「整理成记忆」（分批第 240 批起，**第 243 批改成"分析整段对话"**）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 它怎么工作
   * ══════════════════════════════════════════════════════════════════
   *
   *   ① 点「开始分析」⇒ `POST /api/conversations/{id}/memory-tidy`：平台把整段对话
   *      落成 `transcript.md`，起一条**分析 run**（`subject.type: 'memory-tidy'`）；
   *   ② 轮询 `GET .../memory-tidy/{runId}`：跑着就显示"正在分析"，跑完拿到候选；
   *   ③ 候选摆在这里：**逐条可改正文、可换类型、可取消勾**；资料、实践、替换、合并
   *      和删除默认不勾，只能由人主动选择；
   *   ④ 点「记下这 N 条」⇒ 交给调用方写库（对话框自己**不写**：写入口只有一个）。
   *
   * ★ 只有人能写这条铁律没有变。分析产出的是**候选**，它没有写权限——真正落进记忆的
   *   是人在这一步按下那一下。
   *
   * ⚠️ 第一版（第 240 批）是"把我说过的话逐字列出来让人勾"：原话多半是"这次"的话，
   *    勾了也不是经验，而 agent 自己说过的判断根本不在候选里。使用者的原话是
   *    「类似沉淀技能一样，分析整段对话」——所以现在是分析，不是摘录。
  */
  import type { WebTextId } from '@agentdeck/i18n'
  import { Modal } from '@agentdeck/ui/components'
  import { t } from '../lib/i18n.ts'
  import {
    loadMemoryAnalysisOptions,
    loadMemoryAnalysis,
    startMemoryAnalysis,
    type MemoryAnalysisAnswer,
    type MemoryAnalysisOptions,
    type MemoryAnalysisTarget,
    type MemoryDirection,
    type MemoryEvidenceCitation,
    type MemoryEvidenceSource,
    type MemoryEvidenceSummary,
  } from '../lib/memory.ts'
  import { showToast } from '../lib/view.ts'

  export type MemoryKindId = 'preference' | 'fact' | 'lesson' | 'commitment'

  /** 分析出来的候选（服务端解析好的形状；`id` 只是界面上的 key）。 */
  export interface TidyCandidate {
    id: string
    text: string
    kind: MemoryKindId
    source: MemoryEvidenceSource | 'memory'
    quote: string | null
    evidence: MemoryEvidenceCitation | null
    /** 它声称的人的原话（逐字）；`null` = 没给。 */
    from: string | null
    /** 平台核对过：这段原话真的在人说过的话里。 */
    grounded: boolean
    /** ★ 分批第 248 批：正文里提到了这次对话的对象（标题里的专名）⇒ 只对这次成立。 */
    subjectSpecific: boolean
    /** 命中的那个专名（"提到「Distilly」"）。 */
    subjectTerm: string | null
    /** ★ 分批第 250 批：这条**已经在它的记忆里**了（整理过两次时第二次全是这种）。 */
    alreadyExists: boolean
    /** ★ 分批第 251/260 批：这是某几条旧记忆的**新版**（平台已核对旧条目确实存在）。 */
    replacesIds: string[]
    replacesTexts: string[]
    /** ★ 分批第 260 批：**建议忘掉**的那条（`forgetId` 非空 ⇒ 这是一条删除建议）。 */
    forgetId: string | null
    forgetText: string | null
    /** ★ 分批第 252 批：**这句原话已经产出过条目**（按来源查重，不看措辞）。 */
    sameSourceCount: number
    sameSourceTexts: string[]
  }

  const DIRECTION_OPTIONS: ReadonlyArray<{
    id: MemoryDirection
    title: WebTextId
    description: WebTextId
    meta: WebTextId
  }> = [
    {
      id: 'human',
      title: 'chat.tidyDirectionHuman',
      description: 'chat.tidyDirectionHumanDesc',
      meta: 'chat.tidyDirectionHumanMeta',
    },
    {
      id: 'correction',
      title: 'chat.tidyDirectionCorrection',
      description: 'chat.tidyDirectionCorrectionDesc',
      meta: 'chat.tidyDirectionCorrectionMeta',
    },
    {
      id: 'doc',
      title: 'chat.tidyDirectionDoc',
      description: 'chat.tidyDirectionDocDesc',
      meta: 'chat.tidyDirectionDocMeta',
    },
    {
      id: 'success',
      title: 'chat.tidyDirectionSuccess',
      description: 'chat.tidyDirectionSuccessDesc',
      meta: 'chat.tidyDirectionSuccessMeta',
    },
    {
      id: 'refresh',
      title: 'chat.tidyDirectionRefresh',
      description: 'chat.tidyDirectionRefreshDesc',
      meta: 'chat.tidyDirectionRefreshMeta',
    },
  ] as const

  const DEFAULT_DIRECTIONS: MemoryDirection[] = ['human', 'correction', 'doc']

  type Answer = MemoryAnalysisAnswer

  interface TidyRow {
    id: string
    text: string
    kind: MemoryKindId
    source: MemoryEvidenceSource | 'memory'
    quote: string | null
    evidence: MemoryEvidenceCitation | null
    from: string | null
    grounded: boolean
    subjectSpecific: boolean
    subjectTerm: string | null
    alreadyExists: boolean
    replacesIds: string[]
    replacesTexts: string[]
    forgetId: string | null
    forgetText: string | null
    sameSourceCount: number
    sameSourceTexts: string[]
    why: string | null
    on: boolean
    expanded: boolean
  }

  /**
   * ★ 分批第 260 批：同一个对话框两种用法。
   *   · `'tidy'`（默认）：读**一段对话**，挑出该记的 —— 从聊天页顶栏打开；
   *   · `'consolidate'`：读**它的全部记忆**，把同义的并成一条、把过时的标成"忘掉"
   *     —— 从智能体页的记忆那一节打开（那里才是重复条目堆积的地方）。
   */
  type TidyMode = 'tidy' | 'consolidate'

  let {
    open = $bindable(false),
    /** 在哪条对话上整理（空 = 还没打开任何对话，按钮不该可用）。 */
    conversationId = '',
    /** 在哪**个智能体**上合并（`consolidate` 模式用；`tidy` 模式忽略）。 */
    agentId = '',
    mode = 'tidy' as TidyMode,
    onconfirm,
    oncancel,
  }: {
    open?: boolean
    conversationId?: string
    agentId?: string
    mode?: TidyMode
    onconfirm: (
      items: Array<{
        text: string
        kind: MemoryKindId
        evidence?: string
        /** ★ 第 260 批：可以是**好几条**（合并同类时一次替换多条） */
        replaces?: string[]
        source?: string
      }>,
      /** ★ 第 260 批：人确认要**忘掉**的那几条（id）。 */
      forget?: string[],
    ) => void
    oncancel: () => void
  } = $props()

  type Phase = 'idle' | 'running' | 'review' | 'empty' | 'error'
  let phase = $state<Phase>('idle')
  let errorText = $state('')
  let directions = $state<MemoryDirection[]>([...DEFAULT_DIRECTIONS])
  let focus = $state('')
  let directionsTouched = $state(false)
  let analysisOptions = $state<MemoryAnalysisOptions | null>(null)
  let optionsLoading = $state(false)
  let optionsLoaded = $state(false)
  let optionsError = $state('')
  let optionsRequest = 0
  let runDirections = $state<MemoryDirection[]>([])
  let runFocus = $state<string | null>(null)
  let runSummary = $state<MemoryEvidenceSummary | null>(null)
  /**
   * 候选行。`on` 的初值 = **`grounded`**（分批第 244 批）。
   *
   * 出处对不上的默认**不勾**：那是它自己编的或者记岔的（使用者举的例子：人只说了一句
   * "分析这个仓库"，却整理出了记忆）。人仍然可以亲手勾上——决定权在他，但默认不给。
   */
  let rows = $state<TidyRow[]>([])
  let droppedNote = $state('')
  let tidyRunId = $state('')
  let elapsed = $state(0)
  let timer: ReturnType<typeof setInterval> | null = null
  let ticker: ReturnType<typeof setInterval> | null = null

  const focusMaxChars = $derived(analysisOptions?.focusMaxChars ?? 200)
  const startDisabled = $derived(
    mode === 'consolidate'
      ? agentId === ''
      : conversationId === '' || directions.length === 0,
  )

  function stopTimers(): void {
    if (timer !== null) clearInterval(timer)
    if (ticker !== null) clearInterval(ticker)
    timer = null
    ticker = null
  }

  function clearRun(): void {
    stopTimers()
    errorText = ''
    rows = []
    droppedNote = ''
    tidyRunId = ''
    elapsed = 0
    runDirections = []
    runFocus = null
    runSummary = null
  }

  /** 关掉时把这一切都收掉：轮询不能留着（它会一直打服务端）。 */
  function reset(): void {
    optionsRequest += 1
    clearRun()
    phase = 'idle'
    directions = [...DEFAULT_DIRECTIONS]
    focus = ''
    directionsTouched = false
    analysisOptions = null
    optionsLoading = false
    optionsLoaded = false
    optionsError = ''
  }

  async function loadOptions(): Promise<void> {
    if (mode !== 'tidy') return
    const request = ++optionsRequest
    optionsLoading = true
    optionsError = ''
    try {
      const loaded = await loadMemoryAnalysisOptions(analysisTarget())
      if (request !== optionsRequest) return
      analysisOptions = loaded
      if (!directionsTouched) directions = [...loaded.directions]
      optionsLoaded = true
    } catch (err) {
      if (request !== optionsRequest) return
      optionsError = err instanceof Error ? err.message : String(err)
      optionsLoaded = true
    } finally {
      if (request === optionsRequest) optionsLoading = false
    }
  }

  $effect(() => {
    if (!open || mode !== 'tidy' || phase !== 'idle' || optionsLoaded || optionsLoading) return
    void loadOptions()
  })

  /**
   * 开始分析。
   *
   * ⚠️ 轮询而不是阻塞等待：一次分析要几十秒到几分钟（它要把整段对话读一遍）。
   *    阻塞的话浏览器/代理超时，而人看不到"它到底在动没有"——所以有秒数在跳。
   */
  function analysisTarget(): MemoryAnalysisTarget {
    return mode === 'consolidate'
      ? { mode: 'consolidate', agentId }
      : { mode: 'tidy', conversationId }
  }

  function toggleDirection(direction: MemoryDirection, checked: boolean): void {
    directionsTouched = true
    const next = new Set(directions)
    if (checked) next.add(direction)
    else next.delete(direction)
    directions = DIRECTION_OPTIONS.map((option) => option.id).filter((id) => next.has(id))
  }

  function editDirections(): void {
    const previousDirections = [...runDirections]
    const previousFocus = runFocus ?? focus
    clearRun()
    if (mode === 'tidy' && previousDirections.length > 0) {
      directions = previousDirections
      directionsTouched = true
    }
    if (mode === 'tidy') focus = previousFocus
    phase = 'idle'
  }

  function directionTitleKey(direction: MemoryDirection): WebTextId {
    return DIRECTION_OPTIONS.find((option) => option.id === direction)?.title ?? 'chat.tidyDirectionHuman'
  }

  function sourceLabelKey(source: MemoryEvidenceSource | 'memory'): WebTextId {
    if (source === 'doc') return 'chat.tidySourceDoc'
    if (source === 'practice') return 'chat.tidySourcePractice'
    if (source === 'memory') return 'chat.tidySourceMemory'
    return 'chat.tidySourceHuman'
  }

  function inventoryRelevant(section: 'human' | 'doc' | 'practice' | 'memory'): boolean {
    if (section === 'memory') return true
    if (section === 'human') return directions.includes('human') || directions.includes('correction')
    if (section === 'doc') return directions.includes('doc')
    return directions.includes('correction') || directions.includes('success')
  }

  function sourceSummary(row: TidyRow): string {
    if (row.source === 'memory') {
      if (row.forgetId !== null) {
        return $t('chat.tidyForget', { old: row.forgetText ?? '' })
      }
      if (row.replacesIds.length > 0) {
        return $t('chat.tidyReplaces', {
          n: String(row.replacesIds.length),
          old: row.replacesTexts[0] ?? '',
        })
      }
      return $t('chat.tidySourceMemory')
    }
    const quote = row.quote ?? row.from
    if (quote === null) {
      return row.source === 'human'
        ? $t('chat.tidyNoFrom')
        : $t('chat.tidyEvidenceMissing')
    }
    if (!row.grounded) return $t('chat.tidyEvidenceUnverifiedShort', { quote })
    if (row.source === 'doc') return $t('chat.tidyEvidenceDocShort', { quote })
    if (row.source === 'practice') return $t('chat.tidyEvidencePracticeShort', { quote })
    return quote
  }

  function sourceTitle(row: TidyRow): string {
    if (row.source === 'memory') return row.why ?? sourceSummary(row)
    const quote = row.quote ?? row.from
    if (quote === null) {
      return row.source === 'human'
        ? $t('chat.tidyNoFrom')
        : $t('chat.tidyEvidenceUnverified')
    }
    return row.grounded
      ? $t('chat.tidyFrom', { quote })
      : $t('chat.tidyEvidenceUnverified')
  }

  function hasEvidenceDetails(row: TidyRow): boolean {
    return (
      row.quote !== null ||
      row.evidence !== null ||
      row.why !== null ||
      row.forgetText !== null ||
      row.replacesTexts.length > 0 ||
      row.subjectSpecific ||
      row.alreadyExists ||
      row.sameSourceCount > 0
    )
  }

  function toggleEvidence(id: string): void {
    rows = rows.map((row) =>
      row.id === id ? { ...row, expanded: !row.expanded } : row,
    )
  }

  async function start(): Promise<void> {
    if (mode === 'tidy' && conversationId === '') return
    if (mode === 'consolidate' && agentId === '') return
    if (mode === 'tidy' && directions.length === 0) return
    const requestDirections = mode === 'tidy' ? [...directions] : []
    const requestFocus = mode === 'tidy' ? focus.trim() || null : null
    clearRun()
    runDirections = mode === 'tidy' ? [...requestDirections] : ['refresh']
    runFocus = requestFocus
    runSummary = analysisOptions?.summary ?? null
    phase = 'running'
    const startedAt = Date.now()
    ticker = setInterval(() => {
      elapsed = Math.round((Date.now() - startedAt) / 1000)
    }, 500)
    let runId = ''
    const started = await startMemoryAnalysis(
      analysisTarget(),
      mode === 'tidy' ? { directions: requestDirections, focus: requestFocus } : undefined,
    )
    if (!started.ok) {
      stopTimers()
      phase = 'error'
      errorText = started.error
      return
    }
    runId = started.value.runId
    tidyRunId = runId
    if (started.warning !== null) showToast(started.warning)
    timer = setInterval(() => {
      void poll(runId)
    }, 1500)
    void poll(runId)
  }

  async function poll(runId: string): Promise<void> {
    try {
      const out = await loadMemoryAnalysis(analysisTarget(), runId)
      if (out.directions !== undefined && out.directions !== null) runDirections = [...out.directions]
      if (out.focus !== undefined) runFocus = out.focus
      if (out.summary !== undefined) runSummary = out.summary
      if (out.candidates === null) return // 还在跑
      stopTimers()
      if (out.candidates.length === 0) {
        phase = 'empty'
        droppedNote = out.parsed
          ? ''
          : $t('chat.tidyUnparsed')
        if (out.failure) errorText = out.failure
        return
      }
      rows = out.candidates.map((c, i) => {
        const replacesIds = c.replacesIds ?? []
        return {
          id: `${String(i)}-${c.text.slice(0, 12)}`,
          text: c.text,
          kind: c.kind,
          source: c.source,
          quote: c.quote ?? c.from,
          evidence: c.evidence ?? null,
          from: c.from,
          grounded: c.grounded,
          subjectSpecific: c.subjectSpecific,
          subjectTerm: c.subjectTerm,
          alreadyExists: c.alreadyExists,
          replacesIds,
          replacesTexts: c.replacesTexts ?? [],
          forgetId: c.forgetId ?? null,
          forgetText: c.forgetText ?? null,
          sameSourceCount: c.sameSourceCount,
          sameSourceTexts: c.sameSourceTexts,
          why: c.why ?? null,
          on:
            c.source === 'human' &&
            c.grounded &&
            !c.subjectSpecific &&
            !c.alreadyExists &&
            c.sameSourceCount === 0 &&
            replacesIds.length === 0 &&
            c.forgetId === null,
          expanded: false,
        }
      })
      const dropped = out.dropped.length
      droppedNote = dropped === 0 ? '' : $t('chat.tidyDropped', { n: String(dropped) })
      phase = 'review'
    } catch (err) {
      stopTimers()
      phase = 'error'
      errorText = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * 勾中的条目。**删除建议**（`forgetId`）不看 `text`（它本来就没有正文），
   * 其它条目必须有正文。
   */
  const chosen = $derived(
    rows.filter((r) => r.on && (r.forgetId !== null || r.text.trim() !== '')),
  )

  function confirm(): void {
    /**
     * ★ 分批第 260 批：勾中的分两类交出去——
     *   · 删除建议（`forgetId`）⇒ 进 `forget` 列表（只删不增）；
     *   · 其它 ⇒ 每条一次 `add`，`replaces` 带上它要替换的那几条 id（合并同类时是好几条）。
     */
    const adds = chosen.filter((r) => r.forgetId === null)
    const forgets = chosen.filter((r) => r.forgetId !== null)
    onconfirm(
      adds.map((r) => ({
        text: r.text.trim(),
        kind: r.kind,
        // ★ 第 252 批：记下"这条是从哪句人话来的"——下次整理按它查重（不看措辞）
        ...(r.from === null ? {} : { source: r.from }),
        // ★ 第 251/260 批：这条是旧记忆的新版（可能合并了好几条）⇒ 先加新的、再删旧的
        ...(r.replacesIds.length === 0 ? {} : { replaces: r.replacesIds }),
        // 出处：这次整理那条 run（"这条记忆是哪次整理挑出来的"以后查得到）
        ...(tidyRunId === '' ? {} : { evidence: tidyRunId }),
      })),
      forgets.map((r) => r.forgetId as string),
    )
    open = false
    reset()
  }

  function close(): void {
    open = false
    reset()
    oncancel()
  }
</script>

<Modal
  {open}
  title={mode === 'consolidate' ? $t('chat.consolidateTitle') : $t('chat.tidyTitle')}
  subtitle={mode === 'consolidate' ? $t('chat.consolidateHint') : $t('chat.tidyHint')}
  size="wide"
  closeLabel={$t('common.close')}
  onclose={close}
>
  {#if phase === 'idle'}
    <div class="tidy-intro" data-tidy-intro>
      {#if mode === 'tidy'}
        <div class="tidy-setup-head">
          <h3>{$t('chat.tidySetupTitle')}</h3>
          <p class="hint">{$t('chat.tidySetupHint')}</p>
        </div>
        <div class="tidy-directions" data-tidy-directions>
          {#each DIRECTION_OPTIONS as option (option.id)}
            <label
              class="tidy-direction"
              class:on={directions.includes(option.id)}
              class:wide={option.id === 'refresh'}
            >
              <input
                type="checkbox"
                data-tidy-direction={option.id}
                checked={directions.includes(option.id)}
                onchange={(event) =>
                  toggleDirection(option.id, (event.currentTarget as HTMLInputElement).checked)}
              />
              <span class="tidy-direction-copy">
                <span class="tidy-direction-title">{$t(option.title)}</span>
                <span class="tidy-direction-desc">{$t(option.description)}</span>
                <span class="tidy-direction-meta">{$t(option.meta)}</span>
              </span>
            </label>
          {/each}
        </div>
        <label class="tidy-focus-field">
          <span class="tidy-focus-label"
            >{$t('chat.tidyFocus')}<span class="faint"> {$t('chat.tidyFocusOptional')}</span></span
          >
          <input
            type="text"
            data-tidy-focus
            maxlength={focusMaxChars}
            placeholder={$t('chat.tidyFocusPlaceholder')}
            bind:value={focus}
          />
        </label>
        {#if optionsLoading}
          <p class="hint" data-tidy-inventory>{$t('chat.tidyInventoryLoading')}</p>
        {:else if analysisOptions}
          <section class="tidy-inventory" data-tidy-inventory>
            <div class="tidy-inventory-head">
              <strong>{$t('chat.tidyInventoryTitle')}</strong>
              <span class="hint">{$t('chat.tidyInventoryHint')}</span>
            </div>
            <div class="tidy-inventory-grid">
              <span class="tidy-inventory-item" class:off={!inventoryRelevant('human')}>
                {$t('chat.tidyInventoryHuman', {
                  n: String(analysisOptions.summary.humanMessages),
                })}
              </span>
              <span class="tidy-inventory-item" class:off={!inventoryRelevant('doc')}>
                {$t('chat.tidyInventoryDoc', {
                  sources: String(analysisOptions.summary.docSources),
                  segments: String(analysisOptions.summary.docSegments),
                })}
              </span>
              <span class="tidy-inventory-item" class:off={!inventoryRelevant('practice')}>
                {$t('chat.tidyInventoryPractice', {
                  events: String(analysisOptions.summary.practiceEvents),
                  failures: String(analysisOptions.summary.failures),
                })}
              </span>
              <span class="tidy-inventory-item">
                {$t('chat.tidyInventoryMemory', {
                  n: String(analysisOptions.summary.existingMemory),
                })}
              </span>
            </div>
            {#if analysisOptions.summary.missingOriginal > 0}
              <p class="tidy-inventory-note" data-tidy-gap="missing">
                {$t('chat.tidyInventoryMissing', {
                  n: String(analysisOptions.summary.missingOriginal),
                })}
              </p>
            {/if}
            {#if analysisOptions.summary.truncated > 0}
              <p class="tidy-inventory-note" data-tidy-gap="truncated">
                {$t('chat.tidyInventoryTruncated', {
                  n: String(analysisOptions.summary.truncated),
                })}
              </p>
            {/if}
            {#if analysisOptions.summary.omitted > 0}
              <p class="tidy-inventory-note" data-tidy-gap="omitted">
                {$t('chat.tidyInventoryOmitted', {
                  n: String(analysisOptions.summary.omitted),
                })}
              </p>
            {/if}
          </section>
        {:else if optionsError}
          <p class="hint" data-tidy-inventory>{$t('chat.tidyInventoryUnavailable')}</p>
        {/if}
      {/if}
      <div class="tidy-actions tidy-actions--setup">
        {#if mode === 'tidy'}
          <span class="hint" data-tidy-candidates-only>{$t('chat.tidyCandidatesOnly')}</span>
        {/if}
        <span class="spacer"></span>
        <button type="button" class="btn btn--ghost" onclick={close}>{$t('common.cancel')}</button>
        <button
          type="button"
          class="btn btn--primary"
          data-tidy-start
          disabled={startDisabled}
          onclick={() => void start()}
        >{mode === 'consolidate' ? $t('chat.consolidateStart') : $t('chat.tidyStart')}</button
        >
      </div>
      {#if mode === 'consolidate' ? agentId === '' : conversationId === ''}
        <span class="hint"
          >{mode === 'consolidate' ? $t('chat.consolidateNoAgent') : $t('chat.tidyNoConversation')}</span
        >
      {:else if mode === 'tidy' && directions.length === 0}
        <span class="hint bad" data-tidy-directions-required>{$t('chat.tidyDirectionsRequired')}</span>
      {/if}
    </div>
  {:else if phase === 'running'}
    <div class="tidy-running" data-tidy-running>
      <p class="hint">{$t('chat.tidyRunning', { s: String(elapsed) })}</p>
      <p class="hint faint">{$t('chat.tidyRunningHint')}</p>
      <!-- ⚠️ D428：上面这句只剩"可以关掉这个框"那半条真信息（"跑得慢是正常的"是解释）。 -->
    </div>
  {:else if phase === 'error'}
    <p class="notice bad" data-tidy-error>{errorText}</p>
    <div class="tidy-actions">
      <span class="spacer"></span>
      <button type="button" class="btn btn--ghost" onclick={close}>{$t('common.close')}</button>
      <button type="button" class="btn btn--secondary" onclick={() => void start()}>
        {$t('chat.tidyRetry')}
      </button>
    </div>
  {:else if phase === 'empty'}
    <div data-tidy-empty>
      <!--
        ★★ D480（使用者："可以点了，不过提示『它没挑出值得长期记住的东西。』有点奇怪"）：
        这句是**「整理成记忆」那一档**的措辞（"值不值得长期记住"）。「合并同类」问的是
        "有没有该合并 / 该忘掉的"，没有可合并的本来就是好结果，不该说成"挑不出来"。
      -->
      <p class="hint">{$t(mode === 'consolidate' ? 'chat.consolidateNone' : 'chat.tidyNone')}</p>
      {#if droppedNote}<p class="hint faint">{droppedNote}</p>{/if}
      {#if errorText !== ''}<p class="hint faint">{errorText}</p>{/if}
    </div>
    <div class="tidy-actions">
      <span class="spacer"></span>
      <button type="button" class="btn btn--ghost" onclick={close}>{$t('common.close')}</button>
      <button type="button" class="btn btn--secondary" onclick={() => void start()}>
        {$t('chat.tidyRetry')}
      </button>
    </div>
  {:else}
    {#if runDirections.length > 0 || runFocus !== null}
      <div class="tidy-selection" data-tidy-selection>
        {#if runDirections.length > 0}
          <span class="tidy-selection-label">{$t('chat.tidyDirectionSummary')}</span>
          {#each runDirections as direction (direction)}
            <span class="tidy-selection-chip">{$t(directionTitleKey(direction))}</span>
          {/each}
        {/if}
        {#if runFocus !== null}
          <span class="tidy-selection-focus ellipsis" title={runFocus}>
            {$t('chat.tidyFocusSummary', { focus: runFocus })}
          </span>
        {/if}
        {#if mode === 'tidy'}
          <button
            type="button"
            class="expand-toggle tidy-edit-directions"
            data-tidy-edit-directions
            onclick={editDirections}>{$t('chat.tidyEditDirections')}</button
          >
        {/if}
      </div>
    {/if}
    {#if droppedNote}<p class="hint" data-tidy-dropped>{droppedNote}</p>{/if}
    <div class="tidy-list" data-tidy-list>
      {#each rows as row (row.id)}
        <!--
          ★ 分批第 246 批：**三列栅格**（勾选框 / 正文+出处 / 类型）。
          第一版是 flex + `align-items: center`：一行里正文两行、下一行正文一行，
          于是勾选框在每一行的"竖直中心"——**看起来一个高一个低**；而正文是
          `flex: 1 1 auto` + `field-sizing: content`，短句撑不满同一宽度，**每条宽度都不一样**。
          栅格把三列的宽度与左边缘钉死（`auto 1fr auto`），对齐就由布局本身保证，
          不靠"大家都一样高"这种运气。
        -->
        <div
          class="tidy-row"
          class:on={row.on}
          class:ungrounded={!row.grounded || row.subjectSpecific || row.alreadyExists}
        >
          <input
            type="checkbox"
            data-tidy-check
            checked={row.on}
            onchange={(e) => {
              const on = (e.currentTarget as HTMLInputElement).checked
              rows = rows.map((r) => (r.id === row.id ? { ...r, on } : r))
            }}
          />
          <span class="tidy-main">
            <textarea
              class="tidy-text"
              data-tidy-text
              rows={1}
              value={row.text}
              oninput={(e) => {
                const text = (e.currentTarget as HTMLTextAreaElement).value
                rows = rows.map((r) => (r.id === row.id ? { ...r, text } : r))
              }}
            ></textarea>
            <div class="tidy-source-row">
              <span
                class="tidy-source-badge"
                class:bad={row.source !== 'memory' && !row.grounded}
              >{$t(sourceLabelKey(row.source))}</span>
              <span
                class="tidy-source-text ellipsis"
                class:bad={row.source !== 'memory' && !row.grounded}
                data-tidy-from
                title={sourceTitle(row)}
              >
                <span class="tidy-from-mark" aria-hidden="true"
                  >{row.source === 'memory'
                    ? row.forgetId !== null
                      ? '🗑'
                      : row.replacesIds.length > 0
                        ? '↻'
                        : '•'
                    : row.grounded
                      ? '✓'
                      : '⚠'}</span
                ><span class="tidy-source-copy">{sourceSummary(row)}</span>
              </span>
              {#if hasEvidenceDetails(row)}
                <button
                  type="button"
                  class="expand-toggle tidy-evidence-toggle"
                  data-tidy-evidence-toggle
                  aria-expanded={row.expanded}
                  onclick={() => toggleEvidence(row.id)}
                >{row.expanded ? $t('chat.tidyEvidenceCollapse') : $t('chat.tidyEvidence')}</button>
              {/if}
            </div>
            {#if row.expanded}
              <div class="tidy-evidence" data-tidy-evidence>
                {#if row.quote !== null}
                  <p class="tidy-evidence-quote">
                    {$t('chat.tidyEvidenceQuote', { quote: row.quote })}
                  </p>
                {/if}
                {#if row.evidence !== null}
                  <p class="tidy-evidence-meta">
                    {$t('chat.tidyEvidenceLocation', { label: row.evidence.label })}
                  </p>
                  {#if row.evidence.truncated}
                    <p class="tidy-evidence-warn">{$t('chat.tidyEvidenceTruncated')}</p>
                  {/if}
                {/if}
                {#if row.source !== 'memory' && !row.grounded}
                  <p class="tidy-evidence-warn">{$t('chat.tidyEvidenceUnverified')}</p>
                {/if}
                {#if row.replacesTexts.length > 0}
                  <p class="tidy-evidence-meta">{$t('chat.tidyReplacesHint')}</p>
                  <ul class="tidy-evidence-list">
                    {#each row.replacesTexts as old (old)}
                      <li>{old}</li>
                    {/each}
                  </ul>
                {/if}
                {#if row.forgetId !== null}
                  <p class="tidy-evidence-quote">
                    {$t('chat.tidyForget', { old: row.forgetText ?? '' })}
                  </p>
                {/if}
                {#if row.why !== null}
                  <p class="tidy-evidence-meta">{$t('chat.tidyMemoryReason', { why: row.why })}</p>
                {/if}
                {#if row.subjectSpecific}
                  <p class="tidy-evidence-warn">{$t('chat.tidySubjectHint')}</p>
                {/if}
                {#if row.alreadyExists}
                  <p class="tidy-evidence-meta">{$t('chat.tidyExistsHint')}</p>
                {/if}
                {#if row.sameSourceCount > 0}
                  <p class="tidy-evidence-warn">
                    {$t('chat.tidySameSource', {
                      n: String(row.sameSourceCount),
                      first: row.sameSourceTexts[0] ?? '',
                    })}
                  </p>
                  <ul class="tidy-evidence-list">
                    {#each row.sameSourceTexts as text (text)}
                      <li>{text}</li>
                    {/each}
                  </ul>
                {/if}
              </div>
            {/if}
          </span>
          <select
            aria-label={$t('agents.memoryKindLabel')}
            value={row.kind}
            onchange={(e) => {
              const kind = (e.currentTarget as HTMLSelectElement).value as MemoryKindId
              rows = rows.map((r) => (r.id === row.id ? { ...r, kind } : r))
            }}
          >
            <option value="preference">{$t('agents.memoryKind.preference')}</option>
            <option value="fact">{$t('agents.memoryKind.fact')}</option>
            <option value="lesson">{$t('agents.memoryKind.lesson')}</option>
            <option value="commitment">{$t('agents.memoryKind.commitment')}</option>
          </select>
        </div>
      {/each}
    </div>
  {/if}

  {#if phase === 'review'}
    <div class="tidy-actions">
      <span class="hint" data-tidy-count>{$t('chat.tidyCount', { n: String(chosen.length) })}</span>
      <!--
        ★ 分批第 248 批：把"泛不泛化"这道自检也摆到人面前。
        使用者打回过一条「不要把 Distilly 比喻成编译器」——那段对话是**调研 Distilly**，
        这条只在又聊到 Distilly 时成立，是这次的记录而不是经验，还会挤掉通用条目
        （每个智能体 100 条、单条 80 字）。规矩写进了整理者的身份，这里给人同一个尺子。
      -->
      <span class="hint faint" data-tidy-generalize>{$t('chat.tidyGeneralizeHint')}</span>
      <span class="spacer"></span>
      <button type="button" class="btn btn--ghost" onclick={close}>{$t('common.cancel')}</button>
      <button
        type="button"
        class="btn btn--primary"
        data-tidy-confirm
        disabled={chosen.length === 0}
        onclick={confirm}>{$t('chat.tidyConfirm', { n: String(chosen.length) })}</button
      >
    </div>
  {/if}
</Modal>

<style>
  .tidy-intro {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
  }
  .tidy-setup-head,
  .tidy-directions,
  .tidy-focus-field,
  .tidy-inventory,
  .tidy-actions--setup {
    width: 100%;
  }
  .tidy-setup-head {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .tidy-setup-head h3 {
    margin: 0;
  }
  .tidy-directions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .tidy-direction {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: var(--sp-2);
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    cursor: pointer;
  }
  .tidy-direction:hover {
    border-color: var(--line-strong);
    background: var(--surface-hover);
  }
  .tidy-direction.on {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
  }
  .tidy-direction.wide {
    grid-column: 1 / -1;
  }
  .tidy-direction input {
    width: 1em;
    height: 1em;
    margin: 0.15em 0 0;
  }
  .tidy-direction-copy {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .tidy-direction-title {
    font-size: var(--fs-sm);
    font-weight: 600;
  }
  .tidy-direction-desc {
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: var(--lh-base);
  }
  .tidy-direction-meta {
    color: var(--text-faint);
    font-size: var(--fs-2xs);
  }
  .tidy-focus-field {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .tidy-focus-label {
    font-size: var(--fs-sm);
    font-weight: 600;
  }
  .tidy-focus-field input {
    width: 100%;
  }
  .tidy-inventory {
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
  }
  .tidy-inventory-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .tidy-inventory-head strong {
    font-size: var(--fs-sm);
  }
  .tidy-inventory-grid {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .tidy-inventory-item {
    padding: 2px var(--sp-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }
  .tidy-inventory-item.off {
    border-color: transparent;
    background: transparent;
    color: var(--text-faint);
  }
  .tidy-inventory-note {
    margin: var(--sp-2) 0 0;
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }
  .tidy-running {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .tidy-selection {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: var(--fs-xs);
  }
  .tidy-selection-label {
    color: var(--text);
    font-weight: 600;
  }
  .tidy-selection-chip {
    padding: 2px var(--sp-2);
    border-radius: var(--radius-pill);
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
    color: var(--accent);
    font-size: var(--fs-xs);
  }
  .tidy-selection-focus {
    flex: 1 1 10rem;
    color: var(--text-dim);
  }
  .tidy-edit-directions {
    flex: none;
    margin-left: auto;
    padding: 0;
    color: var(--accent);
    font-size: var(--fs-xs);
  }
  /*
   * ★ 分批第 246 批（使用者："位置很丑，选中框没有对齐，每一条的宽度也不一样"）：
   *   · **栅格**而不是 flex：三列（勾选框 / 正文+出处 / 类型）的宽度与左边缘都由布局钉死；
   *   · 三列**顶部对齐**（`align-items: start`）：正文两行时勾选框也贴着第一行，
   *     不再"高一行低一行"；
   *   · 正文列 `1fr`（等宽），不许被内容撑开——每一行的文字左边缘与右边缘都在同一条线上；
   *   · 出处只占一行（省略号 + title 全文）：出处是凭据，不是正文，摊两行会把列表拉长一倍。
   */
  .tidy-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
    max-height: 62vh;
    overflow-y: auto;
  }
  .tidy-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--sp-2) var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    border-top: 1px solid var(--line);
  }
  .tidy-row:first-child {
    border-top: 0;
  }
  .tidy-row.on {
    background: var(--surface-hover);
  }
  /* 勾选框：与第一行文字**垂直居中**（不是与整块居中）——`0.36em` 是让方框落在
     首行文字的中线上；每行一样，所以上下行的方框必然齐。 */
  .tidy-row > input[type='checkbox'] {
    margin: 0.36em 0 0;
    width: 1em;
    height: 1em;
  }
  .tidy-main {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  /*
   * 正文可改（分析出来的说法未必要原样收下）。`rows=1` + `field-sizing: content`
   * 让短句就是一行、长句自己长高；`max-height` 卡在两行多，再长就内部滚动
   * （候选正文上限 80 字——一句话；列表里不需要一次显示完）。
   */
  .tidy-text {
    width: 100%;
    resize: none;
    font-size: var(--fs-sm);
    line-height: 1.45;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    padding: 0 var(--sp-1);
    color: var(--text-dim);
    field-sizing: content;
    /* ⚠️ 必须显式压掉全局那条 `textarea { min-height: 4rem }`（`app.css` 里给表单写的）：
       留着它，一行高的候选也会被撑到 64px，加上出处那行整行 100px——
       实测就是这个数（行高 [101,102,102]），列表凭空长出两倍。 */
    min-height: 0;
    height: auto;
    max-height: 4.4em;
    overflow-y: auto;
  }
  .tidy-row.on .tidy-text {
    color: var(--text);
    border-color: var(--line);
    background: var(--surface);
  }
  .tidy-text:focus {
    /* D202：原来这里写了 `outline: none` ⇒ 这个输入框没有焦点环（全站唯一几处之一）。
       环由全局 `:focus-visible` 给，这里只保留边框变色。 */
    border-color: var(--accent);
  }
  .tidy-source-row {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
    font-size: var(--fs-xs);
    line-height: 1.2;
  }
  .tidy-source-badge {
    flex: none;
    padding: 0 var(--sp-1);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: inherit;
    white-space: nowrap;
  }
  .tidy-source-badge.bad,
  .tidy-source-text.bad,
  .bad {
    color: var(--warn);
  }
  .tidy-source-text {
    flex: 1 1 0;
    min-width: 0;
    display: block;
    color: var(--text-faint);
  }
  .tidy-from-mark {
    margin-right: 4px;
  }
  .tidy-evidence-toggle {
    flex: none;
    margin-right: 0;
    padding: 0;
    color: var(--accent);
    font-size: var(--fs-xs);
  }
  .tidy-evidence {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin-top: 2px;
    padding: var(--sp-2);
    border-left: 2px solid var(--accent);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text-dim);
    font-size: var(--fs-xs);
    line-height: var(--lh-base);
  }
  .tidy-evidence p,
  .tidy-evidence ul {
    margin: 0;
  }
  .tidy-evidence-quote {
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .tidy-evidence-meta {
    color: var(--text-dim);
  }
  .tidy-evidence-warn {
    color: var(--warn);
  }
  .tidy-evidence-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: var(--sp-4);
  }
  .tidy-row.ungrounded {
    /* 出处对不上的整行压暗：它默认不勾，视觉上也别和有出处的混在一起 */
    opacity: 0.75;
  }
  /* 类型选择器：**固定宽度**，所有行的下拉右边缘对齐（宽度随最长选项定死，
     不随当前选中的那个词伸缩——那就是第一版"每一条宽度都不一样"的另一半）。 */
  .tidy-row select {
    width: 5.2em;
    margin-top: 2px;
  }
  .tidy-actions {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .tidy-actions .spacer {
    flex: 1;
  }
  .hint {
    font-size: var(--fs-xs);
    color: var(--text-faint);
    margin: 0;
  }
</style>
