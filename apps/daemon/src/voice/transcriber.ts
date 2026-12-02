import { createRequire } from 'node:module'

/**
 * 语音引擎端口：**PCM → 文本**，分两条路径（流式 / 离线）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是"两条路径"而不是一个 transcribe()
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的要求是**实时**：边说边出字。而中文最强的那些模型（SenseVoice、Qwen3-ASR、
 * Fun-ASR-Nano）都是"整句编码 → 一次解码"的非流式架构，天生做不到。反过来，能流式的
 * 中文模型（zipformer transducer）精度低一档。所以这条流水线要两个引擎：
 *
 *   · `createStreaming()` —— 录音时一直喂，随时能要"这句话到现在为止的样子"（预览）；
 *   · `transcribe(pcm)`   —— 一句话说完，把整段重解一遍（定稿）。
 *
 * ★ 实测（M1 / Node 24 / 官方 test_wavs，见 `docs/reference/voice-dictation.md`）：
 *   同一段音频流式把「频繁」认成「平凡」、离线认对——这就是**留两个档的硬理由**，
 *   不是为了"更保险"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这里是一层端口（旧实现留下的纪律，继续沿用）
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **测试不能加载真模型**（NFR-T-01 的同一条纪律：不烧真实算力、不依赖机器上有
 *    什么）。测试注入假引擎，只验证"给什么 PCM、什么时候要预览、拿到什么文本、
 *    后处理怎么走"。
 * ② **原生模块可能不存在**：`sherpa-onx-node` 的平台二进制是 optionalDependencies
 *    （darwin/linux/win 七种）；不在列表里的机器上装不上。它必须**懒加载**——启动时
 *    `import` 一个装不上的模块会让整个 daemon 起不来（用户看到的会是"服务和界面全没
 *    了"，而不是"语音不可用"）。
 */

/** 一个模型包的四件套（sherpa 的 transducer 需要这些路径）。 */
export interface VoiceModelPaths {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

/**
 * 流式句柄：一直喂，随时问。
 *
 * ⚠️ `partial()` 返回的是**这一句**（上一次 `reset()` 之后）的文本。句与句之间必须
 *   `reset()`，否则解码器状态会带过来——症状是第二句的预览里挂着第一句的开头。
 */
export interface StreamingHandle {
  /** 喂一块 16 kHz 单声道 Float32（-1..1）的 PCM，并把它解码掉。 */
  accept(pcm: Float32Array): void
  /** 当前这句话的中间结果（可能为空串）。 */
  partial(): string
  /** 一句话结束：清掉解码状态。 */
  reset(): void
}

export interface TranscribeOnceResult {
  text: string
  /** 这一次解码自己花的时间（不含模型加载）。 */
  ms: number
}

export interface VoiceEngine {
  /** 开一路流式解码（一次会话开一路）。 */
  createStreaming(): StreamingHandle
  /**
   * 整段 PCM → 文本。
   *
   * ⚠️ **同步阻塞**（sherpa 的 decode 是同步 C 调用）。10 秒音频约 290 ms（实测），
   *   所以调用方要接受"定稿会让事件循环停一下"。段太长会把这一下拖成肉眼可见的卡：
   *   会话层因此有"单句上限"（见 `session.ts` 的 `maxSegmentMs`）。
   */
  transcribe(pcm: Float32Array): TranscribeOnceResult
  /** 释放模型（daemon 退出时调）。可重复调用。 */
  dispose(): void
}

export interface VoiceEngineLoadOptions {
  /** 流式档（出预览）。 */
  streaming: VoiceModelPaths
  /** 离线档（出定稿）。**首次 `transcribe()` 时才真正加载**（见下面 `loadSherpaEngine`）。 */
  offline: VoiceModelPaths
  /** CPU 线程数。 */
  threads: number
}

/** 装不上原生模块时抛这个——调用方据此把能力报成"不可用"，而不是崩。 */
export class VoiceEngineUnavailableError extends Error {
  readonly code = 'asr_unavailable'
  constructor(detail: string) {
    super(`离线语音引擎不可用：${detail}`)
    this.name = 'VoiceEngineUnavailableError'
  }
}

/** 加载器签名（可注入：测试给假加载器，永远不碰真模块）。 */
export type VoiceEngineLoader = (options: VoiceEngineLoadOptions) => Promise<VoiceEngine>

interface SherpaStreamLike {
  acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void
  readonly result?: { text?: string }
}

interface SherpaOnlineRecognizerLike {
  createStream(): SherpaStreamLike
  isReady(stream: SherpaStreamLike): boolean
  decode(stream: SherpaStreamLike): void
  getResult(stream: SherpaStreamLike): { text: string }
  reset(stream: SherpaStreamLike): void
}

interface SherpaOfflineRecognizerLike {
  createStream(): SherpaStreamLike
  decode(stream: SherpaStreamLike): void
  getResult(stream: SherpaStreamLike): { text: string }
}

interface SherpaModuleLike {
  OnlineRecognizer: new (config: Record<string, unknown>) => SherpaOnlineRecognizerLike
  OfflineRecognizer: new (config: Record<string, unknown>) => SherpaOfflineRecognizerLike
}

/** 缓存原生模块的加载结果（成功或失败都缓存：失败时每次重试都弹一样的错，没有意义）。 */
let cachedModule: SherpaModuleLike | null = null
let cachedError: string | null = null

/**
 * 加载原生模块。
 *
 * ⚠️ 这里**故意**用 `createRequire` 而不是 `import()`：整条语音链路都在"可能装不上"
 *   的阴影里，动态 import 一个装不上的包会把异常形态变成 `ERR_MODULE_NOT_FOUND` 之类
 *   与业务无关的样子；`require` 拿到的错误至少能原样拼进一句人话里给人看。
 */
function loadSherpaModule(): SherpaModuleLike {
  if (cachedModule !== null) return cachedModule
  if (cachedError !== null) throw new VoiceEngineUnavailableError(cachedError)
  try {
    const require = createRequire(import.meta.url)
    const mod = require('sherpa-onnx-node') as SherpaModuleLike
    if (typeof mod.OnlineRecognizer !== 'function' || typeof mod.OfflineRecognizer !== 'function') {
      throw new Error('导出了，但缺 OnlineRecognizer / OfflineRecognizer（版本不对？）')
    }
    cachedModule = mod
    return mod
  } catch (err) {
    cachedError =
      `装不上 sherpa-onnx-node（${err instanceof Error ? err.message : String(err)}）。` +
      `它的预编译包覆盖 macOS / Linux / Windows（x64 与 arm64），别的情况下需要自己编。`
    throw new VoiceEngineUnavailableError(cachedError)
  }
}

/** 原生模块到底能不能加载（capability 用；不加载模型，只 require）。 */
export function probeSherpaModule(): { ok: boolean; detail: string } {
  try {
    loadSherpaModule()
    return { ok: true, detail: 'ok' }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 真实现：sherpa-onx 的 OnlineRecognizer（流式）+ OfflineRecognizer（离线）。
 *
 * ⚠️ **两个 recognizer 的加载时机不一样，这是刻意的**：
 *   · 流式档在会话开始时就要（不然没有预览），所以在这里建；
 *   · 离线档**第一次定稿时才建**（`transcribe()` 里懒加载）。它要读 155 MiB，建一次
 *     ~2 s；会话开始时把它一起建掉，等于让使用者点完麦克风先干等 4 秒。而第一句定稿
 *     本来就要等一句说完，那 2 秒藏在那段停顿里，感知不到。
 *
 * ⚠️ 标点：两个档都是 `punct` 版（`-punct-int8`），输出自带中文标点与英文大小写。
 *   所以这里**不做**标点后处理——上游给了就别自己再补一遍（补错比不补更糟）。
 */
export const loadSherpaEngine: VoiceEngineLoader = async (options) => {
  const mod = loadSherpaModule()
  const featConfig = { sampleRate: 16000, featureDim: 80 }
  const baseModelConfig = {
    numThreads: options.threads,
    provider: 'cpu',
    // ⚠️ 与 whisper 的 `no_prints` 同一个理由：daemon 的 stdout 是给使用者看启动信息的，
    //   被几百行推理日志淹掉之后，"daemon 起了没有"会变得很难回答。
    debug: 0,
  }

  let online: SherpaOnlineRecognizerLike
  try {
    online = new mod.OnlineRecognizer({
      featConfig,
      modelConfig: {
        transducer: {
          encoder: options.streaming.encoder,
          decoder: options.streaming.decoder,
          joiner: options.streaming.joiner,
        },
        tokens: options.streaming.tokens,
        ...baseModelConfig,
      },
      // 端点检测关掉：句尾由采集侧的 VAD 决定（`capture.ts` 已经有一整套调好的
      // silence 判据），两套阈值叠在一起只会让人调不准。
      decodingMethod: 'greedy_search',
      maxActivePaths: 4,
      enableEndpoint: false,
    })
  } catch (err) {
    throw new VoiceEngineUnavailableError(
      `流式模型加载失败（${options.streaming.encoder}）：${err instanceof Error ? err.message : String(err)}`,
    )
  }

  let offline: SherpaOfflineRecognizerLike | null = null
  let disposed = false

  const ensureOffline = (): SherpaOfflineRecognizerLike => {
    if (offline !== null) return offline
    try {
      offline = new mod.OfflineRecognizer({
        featConfig,
        modelConfig: {
          transducer: {
            encoder: options.offline.encoder,
            decoder: options.offline.decoder,
            joiner: options.offline.joiner,
          },
          tokens: options.offline.tokens,
          ...baseModelConfig,
        },
      })
      return offline
    } catch (err) {
      throw new VoiceEngineUnavailableError(
        `离线模型加载失败（${options.offline.encoder}）：${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  return {
    createStreaming(): StreamingHandle {
      if (disposed) throw new VoiceEngineUnavailableError('引擎已经释放')
      const stream = online.createStream()
      return {
        accept(pcm: Float32Array): void {
          if (pcm.length === 0) return
          stream.acceptWaveform({ sampleRate: 16000, samples: pcm })
          // 攒够一个 chunk 才解码；`isReady` false 时直接返回，不会白算
          while (online.isReady(stream)) online.decode(stream)
        },
        partial(): string {
          return online.getResult(stream).text ?? ''
        },
        reset(): void {
          online.reset(stream)
        },
      }
    },

    transcribe(pcm: Float32Array): TranscribeOnceResult {
      if (disposed) throw new VoiceEngineUnavailableError('引擎已经释放')
      const rec = ensureOffline()
      const started = Date.now()
      const stream = rec.createStream()
      stream.acceptWaveform({ sampleRate: 16000, samples: pcm })
      rec.decode(stream)
      return { text: rec.getResult(stream).text ?? '', ms: Date.now() - started }
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      // sherpa 的 Node 绑定没有显式的 free()：句柄随 GC 走。这里只把我们的引用放掉，
      // 让下一次加载（换模型 / 重启）拿到的是一份新的。
      offline = null
    },
  }
}
