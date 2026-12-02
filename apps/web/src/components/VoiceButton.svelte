<script lang="ts">
  /**
   * 语音口述的按钮。
   *
   * ══════════════════════════════════════════════════════════════════
   * 它做三件事：开录音、把"正在识别成什么"实时交出去、结束时交出定稿
   * ══════════════════════════════════════════════════════════════════
   *
   * ⚠️ **它不认识"聊天"**：`onlive` / `ontext` 把文本交给调用方，回填到输入框还是发给
   *   谁，是调用方的事。这样任务输入框接上它时，这一页一行都不用改。
   *
   * ⚠️ **它也不发送**：识别完只是把字交出去（保存/发送由上层决定）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么现在是"两路文本"（换引擎之后的新形状）
   * ══════════════════════════════════════════════════════════════════
   *
   * daemon 那边的会话同时跑两个引擎：流式的出**预览**（`partial`，每 ~80 ms 变一次），
   * 停顿一下就用离线的把那一句重解成**定稿**（`text`，一句一句追加）。所以：
   *
   *   · 录音中：每 200 ms 轮询一次，把 `{committed, partial}` 交给 `onlive` —— 输入框
   *     跟着长字，人是边说边看到字的；
   *   · 结束时：把**完整定稿**交给 `ontext`（`onlive(null)` 让调用方撤掉预览态）。
   *
   * ⚠️ 为什么用**轮询**而不是 SSE：一次口述最多两分钟、2 秒一次都不算多；而 SSE 要跨过
   *   "页面刚打开/刚开始录"两种时刻，丢首帧就得补一条重放通道。200 ms 轮询不怕丢帧。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么不自己开麦克风
   * ══════════════════════════════════════════════════════════════════
   *
   * 采集在 **daemon** 侧（decibri + Silero VAD）。浏览器拿不到"说完自动停"这种判定：
   * 浏览器版 decibri 只有能量阈值，安静房间永远判"没说话"、有风扇的房间永远判"一直在说"。
   * 而且 daemon 侧才能用上 highpass/denoise 那条前处理链。
   *
   * 代价是权限归 daemon 进程（macOS 的 TCC 跟着"谁拉起 daemon"）——所以失败时的话必须
   * 能照着做，见 `capability.reason`。
   */
  import { onDestroy, onMount } from 'svelte'
  import { t } from '../lib/i18n.ts'
  import { identity } from '../lib/stores.ts'
  import { showToast } from '../lib/view.ts'
  import { refreshVoiceCapability, voiceCapability } from '../lib/voice.ts'

  let {
    /** 识别出的文本（**替换过专有名词的**那份）。 */
    ontext,
    /**
     * 录音过程中实时状态：`{committed, partial}` = 已定稿部分 + 当前这句的预览。
     * `null` = 这次不再有预览了（结束/取消/切换对话）——调用方要把预览撤掉。
     */
    onlive,
    /** 录音状态（页面可据此禁用输入框之类）。 */
    onstate,
  }: {
    ontext: (text: string, meta: { raw: string; corrections: number }) => void
    onlive?: (live: { committed: string; partial: string } | null) => void
    onstate?: (state: VoiceState) => void
  } = $props()

  type VoiceState = 'idle' | 'recording' | 'transcribing'

  interface Snapshot {
    id: string
    state: 'recording' | 'transcribing' | 'done' | 'failed' | 'cancelled'
    elapsedMs: number
    level: number
    phase: 'waiting-speech' | 'speaking' | null
    /** 已定稿部分（录音中就会增长）。 */
    text?: string
    /** 当前这句的预览。 */
    partial?: string
    raw?: string
    corrections?: Array<{ from: string; to: string; count: number }>
    endedBy?: string
    truncated?: boolean
    error?: string
  }

  let phase = $state<VoiceState>('idle')
  let elapsedMs = $state(0)
  let level = $state(0)

  /** 轮询的句柄（`setTimeout` 的 id，用来在卸载/取消时停掉）。 */
  let pollTimer: ReturnType<typeof setTimeout> | null = null

  /** daemon 支不支持这条接口（旧 daemon 上没有 `/api/voice/*`）。 */
  const supported = $derived(($identity?.capabilities ?? []).includes('voice-dictation'))

  /**
   * 能力探测放在挂载时做一次：它**没有副作用**（不开麦克风、不申请权限），
   * 所以可以提前知道"这台机器能不能用"，从而把原因挂在按钮的 `title` 上，
   * 而不是等人点了才报错。
   */
  onMount(() => {
    if (!supported) return
    void refreshVoiceCapability()
  })

  onDestroy(() => {
    stopPolling()
    // 页面走了就别把麦克风留在 daemon 手里（一次录音最长两分钟，但人走开更常见）
    if (sessionId !== '') {
      void fetch(`/api/voice/sessions/${encodeURIComponent(sessionId)}/cancel`, {
        method: 'POST',
      }).catch(() => {})
    }
  })

  // 状态外泄给调用方（页面可据此做点别的）
  $effect(() => {
    onstate?.(phase)
  })

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  let sessionId = $state('')

  /** 轮询会话状态：录音时拿电平/时长/预览，结束后拿结果。 */
  function poll(id: string): void {
    stopPolling()
    pollTimer = setTimeout(
      () =>
        void (async () => {
          try {
            const snap = (await fetch(
              `/api/voice/sessions/${encodeURIComponent(id)}`,
            ).then((r) => r.json())) as Snapshot
            elapsedMs = snap.elapsedMs
            level = snap.level
            if (snap.state === 'recording') {
              // ★ 复用的语义：`text` 是**已定稿**（会一句一句长），`partial` 是当前这句
              onlive?.({ committed: snap.text ?? '', partial: snap.partial ?? '' })
              poll(id)
              return
            }
            if (snap.state === 'transcribing') {
              phase = 'transcribing'
              poll(id)
              return
            }
            // 终态
            stopPolling()
            sessionId = ''
            phase = 'idle'
            level = 0
            onlive?.(null)
            if (snap.state === 'done' && snap.text !== undefined) {
              ontext(snap.text, {
                raw: snap.raw ?? snap.text,
                corrections: snap.corrections?.length ?? 0,
              })
              /**
               * ★ 纠正过就回显一次（"它凭什么这么认得"要能回答）。toast 一闪而过、
               *   不占栏脚高度。
               */
              const fixed = snap.corrections?.length ?? 0
              if (fixed > 0) {
                showToast($t('chat.voiceDoneSummary', { fixed: String(fixed) }))
              }
            } else if (snap.state === 'failed') {
              showToast(snap.error ?? $t('chat.voiceFailedNoReason'))
            }
            // cancelled：什么都不做（人反悔的那条路，不该再弹什么）
          } catch {
            stopPolling()
            sessionId = ''
            phase = 'idle'
            onlive?.(null)
            showToast($t('chat.voiceLost'))
          }
        })(),
      200,
    )
  }

  async function start(): Promise<void> {
    /**
     * ★ 分批第 284 批（使用者报的："small 已经下载好了，录制时还提示『还没有语音模型』，
     *   重新刷新后正常"）：这里是**现查**，不是用挂载时那一份。能力是会变的（刚下完
     *   模型包、刚删了文件），而"点一下"正是最该拿最新事实的时刻。
     * ⚠️ 查完之后**不再拿它当放行的唯一依据**：直接发请求，服务端会给真结论。
     */
    const fresh = await refreshVoiceCapability()
    if (fresh !== null && !fresh.available) {
      showToast(fresh.reason)
      return
    }
    try {
      const res = await fetch('/api/voice/sessions', { method: 'POST' })
      const body = (await res.json()) as Snapshot & { error?: string }
      if (!res.ok) {
        showToast(body.error ?? $t('chat.voiceStartFailed'))
        void refreshVoiceCapability()
        return
      }
      sessionId = body.id
      phase = 'recording'
      elapsedMs = 0
      level = 0
      // 立刻给一次空的预览：调用方好在这一刻记下"输入框原本是什么样"
      onlive?.({ committed: '', partial: '' })
      poll(body.id)
    } catch (err) {
      showToast($t('chat.voiceStartFailedDetail', { error: String(err) }))
    }
  }

  async function stop(): Promise<void> {
    if (sessionId === '') return
    phase = 'transcribing'
    try {
      await fetch(`/api/voice/sessions/${encodeURIComponent(sessionId)}/stop`, { method: 'POST' })
    } catch {
      // 停不下来也别卡住界面：轮询会把它带向终态
    }
    poll(sessionId)
  }

  async function cancel(): Promise<void> {
    if (sessionId === '') return
    stopPolling()
    const id = sessionId
    sessionId = ''
    phase = 'idle'
    level = 0
    onlive?.(null)
    await fetch(`/api/voice/sessions/${encodeURIComponent(id)}/cancel`, { method: 'POST' }).catch(
      () => {},
    )
  }

  function onclick(): void {
    if (phase === 'recording') {
      void stop()
      return
    }
    if (phase === 'idle') void start()
  }

  function onkeydown(event: KeyboardEvent): void {
    // Esc 取消这一次（与"再点一下按钮结束"是两条路：Esc 是反悔，点了是结束）
    if (event.key !== 'Escape') return
    if (phase === 'recording') {
      event.preventDefault()
      void cancel()
    }
  }

  const title = $derived(
    !supported
      ? $t('chat.voiceUnsupported')
      : phase === 'recording'
        ? $t('chat.voiceStopTitle')
        : phase === 'transcribing'
          ? $t('chat.voiceTranscribingTitle')
          : $voiceCapability !== null && !$voiceCapability.available
            ? $voiceCapability.reason
            : $t('chat.voiceStartTitle'),
  )
</script>

<svelte:window onkeydown={onkeydown} />

{#if supported}
  <button
    type="button"
    class="btn btn--ghost btn--sm voice"
    class:recording={phase === 'recording'}
    class:busy={phase === 'transcribing'}
    class:unavailable={$voiceCapability !== null && !$voiceCapability.available}
    data-voice-button
    data-voice-state={phase}
    {title}
    aria-label={$t('chat.voiceLabel')}
    aria-pressed={phase === 'recording'}
    disabled={phase === 'transcribing'}
    {onclick}
  >
    <!-- 录音中换成一块"电平"，让人看到它真的在收声音（不是只有一行字） -->
    {#if phase === 'recording'}
      <span class="dot" style:--level={level} data-voice-level={String(Math.round(level * 100))}
        >{$t('chat.voiceRecordingShort', { s: String(Math.round(elapsedMs / 1000)) })}</span
      >
    {:else if phase === 'transcribing'}
      <span class="dot" data-voice-transcribing>{$t('chat.voiceTranscribingShort')}</span>
    {:else}
      <span aria-hidden="true">🎙</span>
    {/if}
  </button>
{/if}

<style>
  /**
   * 按钮本身只有一颗图标（与回形针同款尺寸），录音中才长出文字与电平。
   *
   * ⚠️ 「宽高」不在这里定：它由 `ChatComposer` 的 `.composer-actions > button { height: 100% }`
   *   接管——那一组是 `align-items: stretch`，所以语音按钮与「发送」永远**同高**。
   *   在这里写死一个高度，换字号就会差两像素（深色界面里非常显眼）。
   */
  .voice {
    padding: 0 var(--sp-2);
    line-height: 1;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }

  .voice.recording {
    color: var(--bad);
  }

  .voice.busy {
    color: var(--text-faint);
  }

  /* 录音中：一个小圆点按电平大小脉动——「它真的在收声音」这件事要看得见 */
  .dot {
    font-size: var(--fs-xs);
    color: var(--bad);
    position: relative;
  }

  .voice.recording .dot::before {
    content: '';
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 6px;
    border-radius: 50%;
    background: currentColor;
    opacity: calc(0.35 + var(--level, 0) * 0.65);
    vertical-align: -1px;
  }

  .voice.busy .dot {
    color: var(--text-faint);
  }

  /**
   * ★ 分批第 285 批（使用者："我也不想占高度，或许 Toast 的提示就可以了"）：
   *   **失败/不可用的原因改走 toast**（`.toast` 是 `position: fixed` 的浮层，一点
   *   栏脚高度都不占），按钮自己不显示任何文字。
   *   ⚠️ 但"可用不可用"仍然要**一眼看得出**（不用点、不用悬停）——那是按钮自己的
   *   形状（虚线 + 灰），不是文字，所以不占高度。
   */
  .voice.unavailable {
    color: var(--text-faint);
    border-style: dashed;
  }
</style>
