import type { Capture, CaptureFactory, CaptureOptions } from './capture.ts'
import { SENSITIVITY, type VoiceSettings } from './settings.ts'
import type { StreamingHandle, VoiceEngine } from './transcriber.ts'
import { hasSpeechContent, joinSentences, normalizeText } from './text.ts'
import { applyVocabRules, type Correction, type VoiceVocab } from './vocab.ts'

/**
 * 一次口述会话：**按下按钮 → 边说边出字 → 停顿即定稿一句 → 再按一下收工**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 与旧实现的差别（旧的是"攒一段音频，停止后转写一次"）
 * ══════════════════════════════════════════════════════════════════
 *
 * 旧：`recording → transcribing → done`，整段一个结果，人说完才看到字。
 * 新：录音期间**两件事同时在跑**——
 *   · 流式引擎一直吃帧，随时给"这句到现在为止的样子"（`partial`，界面上的预览）；
 *   · 一旦停顿够久（采集侧 VAD 的 silence），就把**这一句**的帧交给离线引擎重解一遍
 *     （`text` 里追加一段，是**定稿**），然后清掉流式状态、等下一句。
 *
 * 为什么值得两套：中文最强的模型（SenseVoice 之类）都是非流式的，而能流式的中文模型
 * 精度低一档。实测同一段音频流式把「频繁」认成「平凡」、离线认对——所以"预览用流式、
 * 定稿用离线"不是保险，是必需。细节见 `transcriber.ts` 文件头。
 *
 * ══════════════════════════════════════════════════════════════════
 * 状态机
 * ══════════════════════════════════════════════════════════════════
 *
 *   idle ──start──▶ recording:waiting-speech ──首个 speech──▶ recording:speaking
 *                        │                                        │
 *                        └── 8s 没开口 ──▶ failed                 ├─ silence ──▶ 定稿这一句（仍在录）
 *                                                                 ├─ 某句超 15s ─▶ 强制切段定稿
 *                                                                 ├─ 手动「停」 ──▶ transcribing ──▶ done
 *                                                                 └─ 超 120s ────▶ transcribing（截断）──▶ done
 *
 * ⚠️ **静音计时只在"说过话之后"才启动**。这是 VAD 最常见的错法：一按按钮就开始计时，
 *   而人还没开口（或刚清嗓子）⇒ 一眨眼就"自动结束"，表现为"点一下就没了"。
 *
 * ⚠️ **三条独立的闸**：`startWaitMs`（点了就走开）、`maxRecordMs`（忘了停）、
 *   `idleEndMs`（说完一句就走开）。第三条是新的：现在停顿**不再结束会话**（它只定稿
 *   一句），所以必须有另一个闸防止麦克风被一直占着。
 *
 * ⚠️ **没声音的兜底**：麦克风坏掉/静音时 decibri 不会报错，只是帧全是 0——那种
 *   "录了 30 秒什么都没发生"比报错更让人困惑。所以 2 秒内一帧非零都没有 ⇒ 直接失败。
 */

export type SessionState = 'recording' | 'transcribing' | 'done' | 'failed' | 'cancelled'

export interface SessionSnapshot {
  id: string
  state: SessionState
  /** 已录时长（毫秒；进入 `transcribing` 后定住不变）。 */
  elapsedMs: number
  /** 当前音量 0..1（VAD 分数或归一化 RMS；没有采集时是 0）。 */
  level: number
  /** `waiting-speech` / `speaking`（只有 `recording` 时才有意义）。 */
  phase: 'waiting-speech' | 'speaking' | null
  /**
   * **已定稿的文本**（录音过程中就会增长：每停顿一次追加一句）。
   * ⚠️ 与旧实现的语义不同——旧的是"全部录完才有的结果"，现在它在录音中就有了。
   */
  text?: string
  /** 当前这句的**预览**（流式引擎的中间结果，还没定稿）。 */
  partial?: string
  /** 未经词典替换的原始识别文本（对照用）。 */
  raw?: string
  /** 词典改了几处、改的是什么（回显；界面显示"纠正 N 处"）。 */
  corrections?: Correction[]
  /** 触发结束的原因（诊断用）。 */
  endedBy?: 'silence' | 'manual' | 'max-duration' | 'max-segment' | 'no-speech'
  /** 是否因为超过最长时长被截断。 */
  truncated?: boolean
  /** 失败原因（state = failed 才有）。 */
  error?: string
}

export interface SessionLimits {
  /** 没开口多久就放弃。 */
  startWaitMs: number
  /** 最长录音时长。 */
  maxRecordMs: number
  /** 多久之内一帧非零都没有 ⇒ 认为麦克风没声音。 */
  noSignalMs: number
  /** 一句话最长多少毫秒（到点强制切段定稿，免得单次离线解码把事件循环拖住）。 */
  maxSegmentMs: number
  /** 说完一句之后多久没有新的说话 ⇒ 自动收工。 */
  idleEndMs: number
}

export const DEFAULT_LIMITS: SessionLimits = {
  startWaitMs: 8000,
  maxRecordMs: 120_000,
  noSignalMs: 2000,
  maxSegmentMs: 15_000,
  idleEndMs: 8000,
}

/** 太短的一段不当一句（咳一声、碰一下麦克风）。 */
const MIN_SEGMENT_SAMPLES = 16000 / 4
/** 预览最快多久上报一次（再快界面也画不出差别，只是白耗 CPU）。 */
const PARTIAL_MIN_INTERVAL_MS = 80

export interface SessionDeps {
  id: string
  settings: VoiceSettings
  vocab: VoiceVocab
  captureFactory: CaptureFactory
  /** 引擎（懒加载：模型包可能还没下 ⇒ 这里抛错就变成一次 failed）。 */
  getEngine: () => Promise<VoiceEngine>
  limits?: Partial<SessionLimits>
  /** 注入时钟（测试用假时钟推进超时）。 */
  now?: () => number
  /** 注入定时器（测试用，避免真的等 8 秒）。 */
  setTimeoutImpl?: typeof setTimeout
  clearTimeoutImpl?: typeof clearTimeout
  /** 状态变化通知（路由层用它把"预览/定稿"推给页面；轮询也能拿到，但推送更快）。 */
  onChange?: (snapshot: SessionSnapshot) => void
}

/** Int16 → Float32（引擎的 PCM 契约：-1..1）。 */
export function toFloat32(chunks: readonly Int16Array[]): Float32Array {
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Float32Array(total)
  let offset = 0
  for (const c of chunks) {
    for (let i = 0; i < c.length; i += 1) {
      out[offset + i] = (c[i] as number) / 32768
    }
    offset += c.length
  }
  return out
}

export class VoiceSession {
  readonly id: string
  readonly startedAt: number
  private readonly deps: SessionDeps
  private readonly limits: SessionLimits
  private readonly now: () => number
  private readonly setT: typeof setTimeout
  private readonly clearT: typeof clearTimeout

  private state: SessionState = 'recording'
  private phase: 'waiting-speech' | 'speaking' = 'waiting-speech'
  private capture: Capture | null = null
  /** 当前这一句的全部帧（定稿要用）。定稿开始时换成新数组。 */
  private segment: Int16Array[] = []
  private segmentSamples = 0
  /** 引擎还没就绪时的积压帧（就绪后一次补喂，免得丢掉开头几个字）。 */
  private backlog: Int16Array[] = []
  private engine: VoiceEngine | null = null
  private plumbing: StreamingHandle | null = null
  private engineLoading = false
  private committed = ''
  private rawParts: string[] = []
  private partial = ''
  private lastPartialAt = 0
  private corrections: Correction[] = []
  private level = 0
  private sawSignal = false
  private endedAt: number | null = null
  private endedBy: SessionSnapshot['endedBy']
  private truncated = false
  private error: string | undefined
  private timers: Array<ReturnType<typeof setTimeout>> = []
  private finishing = false
  private committing = false

  constructor(deps: SessionDeps) {
    this.deps = deps
    this.id = deps.id
    this.limits = { ...DEFAULT_LIMITS, ...deps.limits }
    this.now = deps.now ?? Date.now
    this.setT = deps.setTimeoutImpl ?? setTimeout
    this.clearT = deps.clearTimeoutImpl ?? clearTimeout
    this.startedAt = this.now()
  }

  get currentState(): SessionState {
    return this.state
  }

  get finished(): boolean {
    return this.state === 'done' || this.state === 'failed' || this.state === 'cancelled'
  }

  snapshot(): SessionSnapshot {
    const base: SessionSnapshot = {
      id: this.id,
      state: this.state,
      elapsedMs: Math.max(0, (this.endedAt ?? this.now()) - this.startedAt),
      level: this.state === 'recording' ? this.level : 0,
      phase: this.state === 'recording' ? this.phase : null,
      ...(this.endedBy === undefined ? {} : { endedBy: this.endedBy }),
      ...(this.truncated ? { truncated: true } : {}),
      ...(this.committed === '' ? {} : { text: this.committed }),
      ...(this.partial === '' ? {} : { partial: this.partial }),
      ...(this.rawParts.length === 0 ? {} : { raw: this.rawParts.join('') }),
      ...(this.corrections.length === 0 ? {} : { corrections: [...this.corrections] }),
      ...(this.error === undefined ? {} : { error: this.error }),
    }
    return base
  }

  /**
   * 开始录音。
   *
   * ⚠️ 这里**不 await 引擎**：路由要立刻回 `201 + sessionId`，页面才能马上把按钮切成
   *   "录音中"。引擎在后台加载（首次约 1.7 s），这期间到达的帧先积压在 `backlog` 里，
   *   就绪后一次补喂——否则使用者的第一句话开头几个字会丢。
   */
  async start(): Promise<void> {
    const options: CaptureOptions = {
      sampleRate: 16000,
      channels: 1,
      vad: { ...SENSITIVITY[this.deps.settings.sensitivity] },
      highpass: 80,
      denoise: this.deps.settings.denoise,
    }
    this.capture = this.deps.captureFactory(options, {
      data: (chunk) => this.onData(chunk),
      speech: () => this.onSpeech(),
      silence: () => this.onSilence(),
      error: (err) => void this.fail(err.message),
    })
    await this.capture.start()
    void this.ensureEngine()

    // 闸①：没开口就放弃
    this.timers.push(
      this.setT(() => {
        if (this.state === 'recording' && this.phase === 'waiting-speech') {
          this.endedBy = 'no-speech'
          void this.fail('没听到声音：按一下按钮之后对着麦克风说一句再试')
        }
      }, this.limits.startWaitMs),
    )
    // 闸②：最长录音（到点**定稿**而不是丢弃——人说的是真话，只是长了点）
    this.timers.push(
      this.setT(() => {
        if (this.state === 'recording') {
          this.truncated = true
          void this.finish('max-duration')
        }
      }, this.limits.maxRecordMs),
    )
    // 闸③：麦克风没声音（帧全 0）
    this.timers.push(
      this.setT(() => {
        if (this.state === 'recording' && !this.sawSignal) {
          void this.fail('麦克风没有收到任何声音：检查输入设备，或系统里的麦克风权限')
        }
      }, this.limits.noSignalMs),
    )
    this.emit()
  }

  /** 手动结束（人再点一下按钮）。没说过话就按取消处理。 */
  async stop(): Promise<void> {
    if (this.state !== 'recording') return
    if (this.phase === 'waiting-speech' && !this.sawSignal) {
      this.endedBy = 'no-speech'
      await this.finish('no-speech')
      return
    }
    await this.finish('manual')
  }

  /** 取消：丢掉这段音频，什么都不定稿（人反悔的那条路）。 */
  cancel(): void {
    if (this.finished) return
    this.clearTimers()
    this.capture?.dispose()
    this.capture = null
    this.segment = []
    this.segmentSamples = 0
    this.backlog = []
    this.partial = ''
    this.committed = ''
    this.state = 'cancelled'
    this.endedAt = this.now()
    this.emit()
  }

  private onData(chunk: Int16Array): void {
    if (this.state !== 'recording') return
    let peak = 0
    for (let i = 0; i < chunk.length; i += 1) {
      const v = Math.abs(chunk[i] as number)
      if (v > peak) peak = v
    }
    if (peak > 0) this.sawSignal = true
    // 电平给界面做音量条：用这一帧的峰值（0..1），比 RMS 更"跟手"
    this.level = Math.min(1, peak / 32768)

    this.segment.push(chunk)
    this.segmentSamples += chunk.length
    if (this.plumbing === null) {
      this.backlog.push(chunk)
    } else {
      this.feed(chunk)
    }
    // 单句到上限就强制切段（否则一次离线解码可能把事件循环拖住几百毫秒）
    if (this.segmentSamples >= (this.limits.maxSegmentMs / 1000) * 16000) {
      this.endedBy = this.endedBy ?? 'max-segment'
      void this.commitSegment()
    }
  }

  /** 把一帧喂给流式引擎，并顺手更新预览。 */
  private feed(chunk: Int16Array): void {
    const plumbing = this.plumbing
    if (plumbing === null) return
    try {
      plumbing.accept(toFloat32([chunk]))
    } catch {
      // 流式引擎出问题不该让整次口述失败：预览没有了，但定稿仍然可用
      this.plumbing = null
      return
    }
    const next = normalizeText(plumbing.partial())
    if (next === this.partial) return
    const at = this.now()
    if (at - this.lastPartialAt < PARTIAL_MIN_INTERVAL_MS) {
      // 太频繁就不上报，但要**记住**最新值（下一次到点再发）
      this.partial = next
      return
    }
    this.partial = next
    this.lastPartialAt = at
    this.emit()
  }

  /** 后台加载引擎：就绪后把积压的帧补喂掉。 */
  private async ensureEngine(): Promise<void> {
    if (this.engine !== null || this.engineLoading) return
    this.engineLoading = true
    try {
      const engine = await this.deps.getEngine()
      this.engine = engine
      if (this.state !== 'recording') return
      this.plumbing = engine.createStreaming()
      const backlog = this.backlog
      this.backlog = []
      for (const chunk of backlog) this.feed(chunk)
    } catch (err) {
      // 引擎起不来 ⇒ 这次会话注定失败。现在就说清，别等人说完一句才报。
      await this.fail(messageOf(err))
    } finally {
      this.engineLoading = false
    }
  }

  private onSpeech(): void {
    if (this.state !== 'recording') return
    this.phase = 'speaking'
    this.sawSignal = true
    // 又开口了 ⇒ 之前那颗"说完就走开"的闸撤掉
    this.cancelIdleTimer()
    this.emit()
  }

  private onSilence(): void {
    // ⚠️ 只有"说过话之后的静音"才算说完（见文件头那段：否则一按就结束）
    if (this.state !== 'recording' || this.phase !== 'speaking') return
    void this.commitSegment()
    this.armIdleTimer()
  }

  /**
   * 说完一句之后，若在 `idleEndMs` 之内没有再说，就收工。
   *
   * ⚠️ 与旧行为的差别要记住：**静音不再结束会话**（它只把当前这句定稿）。所以必须
   *   有这颗闸，否则"说一句就去开会"会把麦克风一直占着，直到 120 秒上限。
   */
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  private armIdleTimer(): void {
    this.cancelIdleTimer()
    this.idleTimer = this.setT(() => {
      this.idleTimer = null
      if (this.state === 'recording') void this.finish('silence')
    }, this.limits.idleEndMs)
    this.timers.push(this.idleTimer)
  }

  private cancelIdleTimer(): void {
    if (this.idleTimer === null) return
    this.clearT(this.idleTimer)
    const i = this.timers.indexOf(this.idleTimer)
    if (i >= 0) this.timers.splice(i, 1)
    this.idleTimer = null
  }

  /**
   * 把当前这句定稿：离线引擎重解一遍，追加到 `committed`。
   *
   * ⚠️ 顺序很重要：**先 reset 流式状态、再解码**。因为解码是同步的（几十到几百毫秒），
   *   如果先解码再 reset，这期间到达的帧已经被喂进旧的那句里，下一句的预览就会挂着上
   *   一句的开头。
   *
   * ⚠️ 解码是**同步阻塞**的（sherpa 的 decode 是同步 C 调用）。因此单句有上限
   *   （`maxSegmentMs`，默认 15 s ≈ 450 ms 解码），否则一次定稿会把事件循环按住不放，
   *   页面轮询与 SSE 都会卡一下。
   */
  private async commitSegment(final = false): Promise<void> {
    /**
     * ⚠️ `final` 这一条不是可有可无的开关：收工时状态已经先进到 `transcribing`（页面要
     *   立刻看到"定稿中"），如果这里还按"只有 recording 才定稿"来判断，**最后一句永远
     *   不会被解码**——症状是"手动点停之后，最后那几个字没了"（这个错在上面那条
     *   『手动 stop ⇒ 最后一句也定稿』的测试里被钉住）。
     */
    if (this.committing) return
    if (!final && this.state !== 'recording') return
    this.committing = true
    const chunks = this.segment
    const samples = this.segmentSamples
    this.segment = []
    this.segmentSamples = 0
    this.plumbing?.reset()
    this.partial = ''
    try {
      if (samples < MIN_SEGMENT_SAMPLES) {
        this.emit()
        return
      }
      const engine = this.engine
      if (engine === null) {
        // 引擎还没就绪：把这段丢掉是没有道理的（那是人真说的话），所以只报预览
        // 迟迟不来，不定稿。下一句会正常。
        this.emit()
        return
      }
      const result = engine.transcribe(toFloat32(chunks))
      const spoken = normalizeText(result.text)
      if (!hasSpeechContent(spoken)) {
        // 说了话，但模型没听出任何词（噪声/太小声）。这不是错误，是"没听清"：
        // 丢掉这一句就好——把它当成失败报告会毁掉整场口述。
        this.emit()
        return
      }
      const applied = applyVocabRules(spoken, this.deps.vocab.rules)
      this.rawParts.push(spoken)
      this.committed = joinSentences(this.committed, normalizeText(applied.text))
      for (const c of applied.corrections) this.mergeCorrection(c)
      this.emit()
    } catch (err) {
      await this.fail(`定稿失败：${messageOf(err)}`)
    } finally {
      this.committing = false
    }
  }

  private mergeCorrection(next: Correction): void {
    const existing = this.corrections.find((c) => c.from === next.from && c.to === next.to)
    if (existing === undefined) this.corrections.push({ ...next })
    else existing.count += next.count
  }

  /** 结束录音并把最后一句定稿。多个触发源（静音/手动/超长）可能同时到，用 `finishing` 去重。 */
  private async finish(endedBy: NonNullable<SessionSnapshot['endedBy']>): Promise<void> {
    if (this.finishing || this.state !== 'recording') return
    this.finishing = true
    this.endedBy = endedBy
    this.clearTimers()
    this.capture?.dispose()
    this.capture = null
    this.level = 0
    this.state = 'transcribing'
    this.emit()

    await this.commitSegment(true)
    this.plumbing = null

    if (this.committed === '' && this.rawParts.length === 0) {
      await this.fail('没听清：这几秒里没有识别出词，靠近麦克风再说一遍')
      return
    }
    this.state = 'done'
    this.endedAt = this.now()
    this.finishing = false
    this.emit()
  }

  private async fail(reason: string): Promise<void> {
    this.clearTimers()
    this.capture?.dispose()
    this.capture = null
    this.segment = []
    this.segmentSamples = 0
    this.backlog = []
    this.plumbing = null
    this.partial = ''
    this.level = 0
    this.error = reason
    this.state = 'failed'
    this.endedAt = this.endedAt ?? this.now()
    this.finishing = false
    this.committing = false
    this.emit()
  }

  private clearTimers(): void {
    for (const t of this.timers) this.clearT(t)
    this.timers = []
    this.idleTimer = null
  }

  private emit(): void {
    this.deps.onChange?.(this.snapshot())
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
