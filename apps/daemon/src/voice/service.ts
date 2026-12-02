import { defaultCaptureFactory, DEFAULT_ENGINE_LOADER } from './defaults.ts'
import { probeVoiceCapability, type CapabilityDeps, type VoiceCapability } from './capability.ts'
import {
  ASR_MODELS,
  DEFAULT_MODEL_BASE_URLS,
  ensureModel,
  findModelByRole,
  modelDirOf,
  modelState,
  type EnsureModelResult,
} from './models.ts'
import { readSettings, writeSettings, type VoiceSettings } from './settings.ts'
import type { CaptureFactory } from './capture.ts'
import { VoiceSession, type SessionLimits, type SessionSnapshot } from './session.ts'
import type { VoiceEngine, VoiceEngineLoader, VoiceModelPaths } from './transcriber.ts'
import { readVocab, writeVocab, type VoiceVocab } from './vocab.ts'

/**
 * 语音这一块的**装配点**：能力、设置、词表、模型、会话，全在这里收口。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有这一层（而不是在 server.ts 里直接连）
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **会话是单例**：同时只开一个麦克风。这条纪律需要一个"谁持有它"的地方，
 *    散在路由里就会变成"两个请求各自 new 一个会话"（症状：第二个麦克风打不开，
 *    而错因看起来像权限问题）。
 * ② **引擎上下文是常驻的**：两个模型包加起来 258 MiB，加载要几秒。这里缓存它。
 *    写在路由里的话，每次会话都会重新加载一遍——表现是"每说一句等三秒"。
 * ③ **测试要能注入**：假采集、假引擎、假 fetch、假平台。都从这个构造函数的参数进。
 *
 * ★ 这一层**不认识**聊天、任务、skill、store。它只知道"麦克风 → 文本"。
 *   约束（不做向量检索、不自动记忆、不自动建链接、保存由上层 SKILL 控制）在代码里
 *   就是这一句：**这里没有任何一条写库的路径**。
 */

export interface VoiceServiceDeps extends CapabilityDeps {
  /** 上游模型地址（可换镜像）。 */
  modelBaseUrl?: string
  /** 注入 fetch（模型下载；测试绝不联网）。 */
  fetchImpl?: typeof fetch
  /** 注入采集（默认 decibri）。 */
  captureFactory?: CaptureFactory
  /** 注入引擎加载器（默认 sherpa-onx）。 */
  engineLoader?: VoiceEngineLoader
  /** 会话的几条闸（测试把它调小，别真的等 8 秒）。 */
  limits?: Partial<SessionLimits>
  now?: () => number
  setTimeoutImpl?: typeof setTimeout
  clearTimeoutImpl?: typeof clearTimeout
  /** 会话状态变化（SSE / 轮询都靠它；这里只上报，不关心谁听）。 */
  onChange?: (snapshot: SessionSnapshot) => void
}

/** 结束的会话留几条结果给页面轮询（留太久会让内存慢慢长，全丢又会让"刚好在这次轮询
 *  之前结束"的那一次拿不到结果）。 */
const KEEP_FINISHED_SESSIONS = 5

/** CPU 线程数：留一个核给 daemon 自己（SSE、文件接口、另一个 run 都要用）。 */
function defaultThreads(): number {
  const cores = globalThis.navigator?.hardwareConcurrency ?? 4
  return Math.max(1, Math.min(4, cores - 1))
}

export class VoiceService {
  private readonly deps: VoiceServiceDeps
  private readonly asrRoot: string
  private active: VoiceSession | null = null
  private readonly finished: SessionSnapshot[] = []
  private engine: VoiceEngine | null = null
  private engineKey = ''
  private modelEnsuring: Promise<Array<EnsureModelResult & { modelId: string }>> | null = null
  /**
   * 正在进行的下载进度。
   *
   * ★ 为什么要单独记一份：`ensureModel` 是"下完才 resolve"的，而一个 128 MiB 的包在
   *   慢网络下能跑几分钟——界面若只能显示"正在下载…"，人分不出"在动"和"卡死"。
   *   进度由 `onProgress` 写进来，界面轮询 `GET /api/voice/models/progress` 读它。
   * ⚠️ 只在内存里：daemon 重启就没了（那也正是"这次下载没在继续"的事实）。
   */
  private modelProgress: { modelId: string; done: number; total: number } | null = null
  private counter = 0

  constructor(deps: VoiceServiceDeps) {
    this.deps = deps
    this.asrRoot = deps.asrRoot
  }

  /** 当前设置（每次读盘：设置是人会手改的文件，缓存一份就等于把它变成只读）。 */
  async settings(): Promise<VoiceSettings> {
    return readSettings(this.asrRoot)
  }

  async updateSettings(input: unknown): Promise<VoiceSettings> {
    return writeSettings(this.asrRoot, input)
  }

  async vocab(): Promise<{ vocab: VoiceVocab; problems: string[] }> {
    return readVocab(this.asrRoot)
  }

  async updateVocab(input: unknown): Promise<{ vocab: VoiceVocab; problems: string[] }> {
    return writeVocab(this.asrRoot, input)
  }

  /**
   * 能力探测。
   *
   * ⚠️ 每次都重新读盘（模型包可能刚被下好、也可能被人手删）⇒ 用进程内缓存会得到
   *   一个"卡在旧状态"的界面（实测过的经典报错："我刚下了模型，它还说没有"）。
   */
  async capability(): Promise<VoiceCapability> {
    return probeVoiceCapability(this.deps)
  }

  /**
   * 当前下载进度（没有在下载 ⇒ null）。
   *
   * ⚠️ `percent` 由服务端算好：界面不该自己相除（除零、取整不一致这类小事很容易
   *   在两边长出两种结果）。
   */
  modelDownloadProgress(): { modelId: string; done: number; total: number; percent: number } | null {
    const p = this.modelProgress
    if (p === null) return null
    const percent = p.total <= 0 ? 0 : Math.min(100, Math.round((p.done / p.total) * 100))
    return { ...p, percent }
  }

  /**
   * 模型目录 + 每个包在本地的状态（设置页那一块读它）。
   *
   * ⚠️ 走 `deps.modelStateOf` 那条注入（与 capability 同一个口径）：测试不落盘也能量
   *   "哪几个包在"，探针用的真 daemon 则读真实文件。
   */
  async modelCatalog(): Promise<
    Array<{
      id: string
      role: 'streaming' | 'offline'
      label: string
      dir: string
      approxMb: number
      note: string
      present: boolean
      bytes: number
    }>
  > {
    return Promise.all(
      ASR_MODELS.map(async (spec) => {
        const state =
          this.deps.modelStateOf !== undefined
            ? await this.deps.modelStateOf(this.asrRoot, spec.id)
            : await modelState(this.asrRoot, spec)
        return {
          id: spec.id,
          role: spec.role,
          label: spec.label,
          dir: state?.dir ?? modelDirOf(this.asrRoot, spec),
          approxMb: spec.approxMb,
          note: spec.note,
          present: state !== null && state.present && state.looksValid,
          bytes: state?.bytes ?? 0,
        }
      }),
    )
  }

  /**
   * 确保两个模型包都在（流式先、离线后：先用得上的先下）。
   *
   * ★ 同一时刻只允许一次下载（`modelEnsuring`）：两次并发下载会往同一个目录写，
   *   两边都"成功"而结果是一份坏文件。
   */
  async ensureModels(): Promise<Array<EnsureModelResult & { modelId: string }>> {
    if (this.modelEnsuring !== null) return this.modelEnsuring
    const promise = (async () => {
      // 两个包**串行**备齐：并行会互相抢带宽，进度条也说不清是谁的
      const results: Array<EnsureModelResult & { modelId: string }> = []
      for (const spec of ASR_MODELS) {
        const result = await ensureModel({
          asrRoot: this.asrRoot,
          spec,
          // 给了 `--asr-model-base` 就只用它（钉死）；否则走默认的回退链（代理 → 官方）
          ...(this.deps.modelBaseUrl === undefined
            ? { baseUrls: DEFAULT_MODEL_BASE_URLS }
            : { baseUrl: this.deps.modelBaseUrl }),
          ...(this.deps.fetchImpl === undefined ? {} : { fetchImpl: this.deps.fetchImpl }),
          onProgress: (done, total) => {
            this.modelProgress = { modelId: spec.id, done, total }
          },
        })
        results.push({ ...result, modelId: spec.id })
      }
      return results
    })()
    this.modelEnsuring = promise
    try {
      return await promise
    } finally {
      this.modelEnsuring = null
      this.modelProgress = null
    }
  }

  /**
   * 开一次录音。
   *
   * ⚠️ 已经有一个在录 ⇒ **抛错**（路由翻译成 409）。不覆盖、不复用：覆盖会让第一次
   *   录音的音频留在半路（人以为还在录，其实麦克风已经换主人了）。
   */
  async startSession(): Promise<SessionSnapshot> {
    if (this.active !== null) {
      throw new Error('已经有一次录音在进行。先停下或取消它，再开新的。')
    }
    const capability = await this.capability()
    if (!capability.available) {
      throw new Error(capability.reason)
    }
    const [settings, { vocab }] = await Promise.all([this.settings(), this.vocab()])
    this.counter += 1
    const session = new VoiceSession({
      id: `voice-${this.counter.toString(36)}-${Date.now().toString(36)}`,
      settings,
      vocab,
      captureFactory: this.deps.captureFactory ?? defaultCaptureFactory,
      getEngine: () => this.getEngine(),
      ...(this.deps.limits === undefined ? {} : { limits: this.deps.limits }),
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      ...(this.deps.setTimeoutImpl === undefined ? {} : { setTimeoutImpl: this.deps.setTimeoutImpl }),
      ...(this.deps.clearTimeoutImpl === undefined
        ? {}
        : { clearTimeoutImpl: this.deps.clearTimeoutImpl }),
      onChange: (snapshot) => {
        if (snapshot.state === 'done' || snapshot.state === 'failed' || snapshot.state === 'cancelled') {
          this.retire(snapshot)
        }
        this.deps.onChange?.(snapshot)
      },
    })
    this.active = session
    try {
      await session.start()
    } catch (err) {
      this.active = null
      throw err
    }
    return session.snapshot()
  }

  /** 查一个会话（在录的、或刚结束的几条）。 */
  getSession(id: string): SessionSnapshot | null {
    if (this.active !== null && this.active.id === id) return this.active.snapshot()
    return this.finished.find((s) => s.id === id) ?? null
  }

  /** 手动结束（没开口就按取消处理，见 `VoiceSession.stop`）。 */
  async stopSession(id: string): Promise<SessionSnapshot | null> {
    if (this.active === null || this.active.id !== id) return this.getSession(id)
    // 不 await：`stop()` 里接着跑最后一句的定稿，路由要立刻回 202，页面才来得及显示"定稿中"
    void this.active.stop()
    return this.active.snapshot()
  }

  /** 取消：丢弃这段音频。 */
  cancelSession(id: string): SessionSnapshot | null {
    if (this.active === null || this.active.id !== id) return this.getSession(id)
    /**
     * ⚠️ 先把会话**抓在局部变量里**再 cancel。`cancel()` 会同步触发 `onChange`，
     *   而那个回调里会 `retire()` 把 `this.active` 置空——之后再写 `this.active.snapshot()`
     *   就是在一个 null 上取方法（实测：接口 500，而原因是这么一行）。
     */
    const session = this.active
    session.cancel()
    const snapshot = session.snapshot()
    this.retire(snapshot)
    return snapshot
  }

  /** 关掉 daemon 时调用：释放麦克风与引擎（不这么做，那 258 MiB 要等进程退出才还）。 */
  dispose(): void {
    this.active?.cancel()
    this.active = null
    this.engine?.dispose()
    this.engine = null
    this.engineKey = ''
  }

  private retire(snapshot: SessionSnapshot): void {
    if (this.active !== null && this.active.id === snapshot.id) this.active = null
    // 同一个 id 可能被上报两次（会话自己 emit 一次、路由层再收尾一次）⇒ 按 id 去重
    const existing = this.finished.findIndex((s) => s.id === snapshot.id)
    if (existing >= 0) this.finished.splice(existing, 1)
    this.finished.unshift(snapshot)
    this.finished.length = Math.min(this.finished.length, KEEP_FINISHED_SESSIONS)
  }

  /**
   * 拿引擎（两个模型包都用得上，所以一起交给加载器）。
   *
   * ⚠️ 键用**两个目录的路径**：模型包被删掉重下之后路径不变，但内容变了——那种情况
   *   靠 `modelState` 的哈希校验挡住（capability 在会话开始前已经验过一遍）。
   */
  private async getEngine(): Promise<VoiceEngine> {
    const capability = await this.capability()
    if (!capability.available) throw new Error(capability.reason)
    const streaming = findModelByRole('streaming')
    const offline = findModelByRole('offline')
    const paths = (spec: typeof streaming): VoiceModelPaths => ({
      encoder: `${modelDirOf(this.asrRoot, spec)}/${spec.files.encoder}`,
      decoder: `${modelDirOf(this.asrRoot, spec)}/${spec.files.decoder}`,
      joiner: `${modelDirOf(this.asrRoot, spec)}/${spec.files.joiner}`,
      tokens: `${modelDirOf(this.asrRoot, spec)}/${spec.files.tokens}`,
    })
    const key = `${paths(streaming).encoder}|${paths(offline).encoder}`
    if (this.engine !== null && this.engineKey === key) return this.engine
    this.engine?.dispose()
    this.engine = null
    const loader = this.deps.engineLoader ?? DEFAULT_ENGINE_LOADER
    const loaded = await loader({
      streaming: paths(streaming),
      offline: paths(offline),
      threads: defaultThreads(),
    })
    this.engine = loaded
    this.engineKey = key
    return loaded
  }
}
