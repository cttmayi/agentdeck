/**
 * 录音会话的状态机：**边说边出字，停顿即定稿一句**。
 *
 * 与旧实现（"攒一段音频、停止后转写一次"）相比多了三层新逻辑，每条测试都对着一个
 * 真实会发生的错法：
 *
 *   · **引擎异步就绪**：模型第一次要加载 1.7 s。这期间的帧必须积压后补喂，否则人说的
 *     第一句话开头的几个字会丢（症状：每次都少半个词，且只在本次 daemon 的第一次录音）。
 *   · **预览与定稿并行**：停顿只定稿当前这句、**不结束会话**。所以必须有"说完就走开"
 *     的闸（`idleEndMs`），否则麦克风一直占着直到 120 秒上限。
 *   · **单句上限**：离线解码是同步阻塞的，一句 15 秒 ≈ 450 ms 卡顿。不切段就会在一次
 *     定稿里把事件循环按住——页面轮询、SSE 全都会跟着顿一下。
 *
 * ⚠️ 绝不碰真麦克风与真模型：采集与引擎都是注入的假实现（NFR-T-01 同一条纪律）。
 *    时钟与定时器也注入（不然"说完等 8 秒"这种测试要真等 8 秒）。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Capture, CaptureEvents, CaptureOptions } from '../src/voice/capture.ts'
import { VoiceSession, DEFAULT_LIMITS, toFloat32 } from '../src/voice/session.ts'
import { DEFAULT_SETTINGS } from '../src/voice/settings.ts'
import type { StreamingHandle, VoiceEngine } from '../src/voice/transcriber.ts'
import { EMPTY_VOCAB, type VocabRule } from '../src/voice/vocab.ts'

/** 一帧"有声音"的 PCM（16k 单声道 Int16）。 */
function loudFrame(samples = 1600): Int16Array {
  const f = new Int16Array(samples)
  for (let i = 0; i < samples; i += 1) f[i] = Math.round(8000 * Math.sin((i / samples) * Math.PI * 8))
  return f
}

/** 一帧"没声音"（全 0）——用来验证"麦克风没声音"的兜底。 */
function silentFrame(samples = 1600): Int16Array {
  return new Int16Array(samples)
}

interface FakeCapture {
  factory: (options: CaptureOptions, events: CaptureEvents) => Capture
  events: CaptureEvents | null
  options: CaptureOptions | null
  disposed: number
}

function fakeCapture(): FakeCapture {
  const state: FakeCapture = {
    factory: (_options, events) => {
      state.events = events
      state.options = _options
      return {
        async start() {},
        stop() {},
        dispose() {
          state.disposed += 1
        },
      }
    },
    events: null,
    options: null,
    disposed: 0,
  }
  return state
}

/**
 * 假引擎：流式那份记下收到的帧、按需给出一个"中间结果"；离线那份按顺序吐出预设文本。
 *
 * ⚠️ `transcribe` 是**同步**的（真引擎就是同步阻塞的 C 调用）。假实现也同步返回，
 *   这样"同步定稿会不会打断状态机"这件事在测试里同样成立。
 */
interface FakeEngine {
  engine: VoiceEngine
  /** 流式收到的帧数（验证积压补喂）。 */
  streamedFrames: number
  /** 离线解码被调用的次数 + 每次的样本数。 */
  offlineCalls: number[]
  resets: number
  /** 流式预览的"当前结果"（由 `partialNow` 决定）。 */
  partialNow: () => string
  /** 离线解出来的文本序列（按调用次数取；用完了就重复最后一个）。 */
  texts: string[]
  /** 让离线解码抛错（验证失败路径）。 */
  throwOnTranscribe: string | null
}

function fakeEngine(texts: string[] = ['这句话是离线解出来的']): FakeEngine {
  const state: FakeEngine = {
    streamedFrames: 0,
    offlineCalls: [],
    resets: 0,
    partialNow: () => '流式预览',
    texts,
    throwOnTranscribe: null,
    engine: {
      createStreaming(): StreamingHandle {
        return {
          accept(pcm: Float32Array) {
            state.streamedFrames += 1
            assert.ok(pcm instanceof Float32Array, '流式也要吃 Float32')
            assert.equal(pcm.length, 1600)
          },
          partial(): string {
            return state.partialNow()
          },
          reset() {
            state.resets += 1
          },
        }
      },
      transcribe(pcm: Float32Array) {
        if (state.throwOnTranscribe !== null) throw new Error(state.throwOnTranscribe)
        assert.ok(pcm instanceof Float32Array)
        state.offlineCalls.push(pcm.length)
        const index = Math.min(state.offlineCalls.length - 1, state.texts.length - 1)
        return { text: state.texts[index] as string, ms: 5 }
      },
      dispose() {},
    },
  }
  return state
}

interface Harness {
  session: VoiceSession
  capture: FakeCapture
  engine: FakeEngine
  snapshots: ReturnType<VoiceSession['snapshot']>[]
  timers: Array<{ fn: () => void; ms: number; cleared: boolean }>
  /** 手动触发第 index 个定时器（还没被清掉的那些按注册顺序数）。 */
  fireTimer: (index: number) => Promise<void>
  /** 按毫秒数找定时器（`idleEndMs` 那颗是后加的，位置不固定）。 */
  fireTimerWith: (ms: number) => Promise<void>
  /** 让引擎"异步就绪"那一步跑完。 */
  settle: () => Promise<void>
  /** 手动让延后就绪的引擎落地。 */
  resolveEngine: () => Promise<void>
  clock: { now: () => number; advance: (ms: number) => void }
}

function makeSession(
  options: {
    engine?: FakeEngine
    vocab?: { version: number; rules: VocabRule[] }
    settings?: typeof DEFAULT_SETTINGS
    limits?: Partial<typeof DEFAULT_LIMITS>
    /** 引擎**延后**就绪（验证"就绪前的帧不能丢"）。 */
    deferEngine?: boolean
  } = {},
): Harness {
  const capture = fakeCapture()
  const engine = options.engine ?? fakeEngine()
  const snapshots: ReturnType<VoiceSession['snapshot']>[] = []
  const deferred =
    options.deferEngine === true
      ? (() => {
          let resolve: (value: VoiceEngine) => void = () => {}
          const promise = new Promise<VoiceEngine>((r) => {
            resolve = r
          })
          return { promise, resolve }
        })()
      : null
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  const clock = {
    value: 1000,
    now() {
      return clock.value
    },
    advance(ms: number) {
      clock.value += ms
    },
  }
  const session = new VoiceSession({
    id: 's1',
    settings: options.settings ?? { ...DEFAULT_SETTINGS },
    vocab: options.vocab ?? EMPTY_VOCAB,
    captureFactory: capture.factory,
    getEngine: () =>
      options.deferEngine === true && deferred !== null
        ? deferred.promise
        : Promise.resolve(engine.engine),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    now: () => clock.now(),
    onChange: (s) => snapshots.push(s),
    setTimeoutImpl: ((fn: () => void, ms: number) => {
      timers.push({ fn, ms, cleared: false })
      return (timers.length - 1) as unknown as ReturnType<typeof setTimeout>
    }) as unknown as typeof setTimeout,
    clearTimeoutImpl: ((id: number) => {
      const t = timers[id]
      if (t !== undefined) t.cleared = true
    }) as unknown as typeof clearTimeout,
  })
  const settle = async () => {
    // 引擎加载与 Question：`ensureEngine` 是 async 的，让微任务跑完
    await new Promise((r) => setTimeout(r, 0))
  }
  return {
    session,
    capture,
    engine,
    snapshots,
    timers,
    clock,
    settle,
    fireTimer: async (index: number) => {
      const live = timers.filter((t) => !t.cleared)
      live[index]?.fn()
      await settle()
    },
    resolveEngine: async () => {
      deferred?.resolve(engine.engine)
      await new Promise((r) => setTimeout(r, 0))
    },
    fireTimerWith: async (ms: number) => {
      const live = timers.filter((t) => !t.cleared && t.ms === ms)
      for (const t of live) t.fn()
      await settle()
    },
  }
}

describe('会话的起手式', () => {
  test('★ 一开始是 recording/waiting-speech，并装了三颗闸（没开口 / 最长 / 没声音）', async () => {
    const h = makeSession()
    await h.session.start()
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'recording')
    assert.equal(snap.phase, 'waiting-speech')
    assert.deepEqual(
      h.timers.map((t) => t.ms),
      [DEFAULT_LIMITS.startWaitMs, DEFAULT_LIMITS.maxRecordMs, DEFAULT_LIMITS.noSignalMs],
    )
  })

  test('★ 采集参数按设置来：16k 单声道、Silero VAD（档位来自设置）、高通 80', async () => {
    const h = makeSession()
    await h.session.start()
    assert.equal(h.capture.options?.sampleRate, 16000)
    assert.equal(h.capture.options?.channels, 1)
    assert.deepEqual(h.capture.options?.vad, { threshold: 0.5, holdoffMs: 800 })
    assert.equal(h.capture.options?.highpass, 80)
    assert.equal(h.capture.options?.denoise, false)
  })
})

describe('预览（流式引擎）', () => {
  test('★ 引擎就绪之前到达的帧不会丢：先积压，就绪后一次补喂', async () => {
    const h = makeSession({ deferEngine: true })
    await h.session.start()
    // 引擎还没加载完（`getEngine` 的 Promise 还没被 await 到）就把头几帧送进去
    h.capture.events?.data(loudFrame())
    h.capture.events?.data(loudFrame())
    assert.equal(h.engine.streamedFrames, 0, '引擎没就绪时一帧都不该喂')
    await h.resolveEngine()
    assert.equal(h.engine.streamedFrames, 2, '就绪之后积压的帧要一次补上')
  })

  test('★ 边说边出预览：部分结果写进 snapshot.partial，`text` 仍是空的', async () => {
    const h = makeSession()
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    h.engine.partialNow = () => '昨天是 Mon'
    h.capture.events?.data(loudFrame())
    const snap = h.session.snapshot()
    assert.equal(snap.partial, '昨天是 Mon')
    assert.equal(snap.text, undefined, '还没定稿，`text` 不该有内容')
    assert.equal(snap.phase, 'speaking')
  })

  test('★ 预览是"当前这句"：定稿之后立刻清空（否则下一句的预览挂着上一句开头）', async () => {
    const h = makeSession()
    await h.session.start()
    await h.settle()
    h.engine.partialNow = () => '第一句'
    h.capture.events?.speech()
    h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    assert.equal(h.engine.resets, 1, '定稿时要 reset 流式状态')
    assert.equal(h.session.snapshot().partial, undefined)
  })
})

describe('定稿（离线引擎）', () => {
  test('★ 停顿 ⇒ 这一句被离线重解、追加进 text，会话继续录', async () => {
    const h = makeSession({ engine: fakeEngine(['昨天是 Monday，today is 礼拜二。']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'recording', '停顿只定稿这一句，不该结束会话')
    assert.equal(snap.text, '昨天是 Monday，today is 礼拜二。')
    assert.equal(h.engine.offlineCalls.length, 1)
    assert.equal(h.engine.offlineCalls[0], 4 * 1600, '送进离线的是整句的全部帧')
  })

  test('★ 连说三句 ⇒ text 是三句拼起来的，中文句间不加空格', async () => {
    const h = makeSession({ engine: fakeEngine(['第一句。', '第二句。', '第三句。']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 3; i += 1) h.capture.events?.data(loudFrame())
      h.capture.events?.silence()
      await h.settle()
    }
    assert.equal(h.session.snapshot().text, '第一句。第二句。第三句。')
    assert.equal(h.engine.offlineCalls.length, 3)
  })

  test('★ 一句超过 `maxSegmentMs` ⇒ 强制切段定稿（别把事件循环按住几百毫秒）', async () => {
    const h = makeSession({ limits: { maxSegmentMs: 1000 } })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    // 1000 ms = 16000 样本 ⇒ 10 帧 × 1600 到点
    for (let i = 0; i < 10; i += 1) h.capture.events?.data(loudFrame())
    await h.settle()
    assert.equal(h.engine.offlineCalls.length, 1, '到上限就该定稿一次，不必等 silence')
    assert.equal(h.engine.offlineCalls[0], 16000)
  })

  test('★ 太短的一段（<250ms）不当一句：咳一声不该变成一行字', async () => {
    const h = makeSession({ engine: fakeEngine(['不该出现']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    h.capture.events?.data(new Int16Array(100))
    h.capture.events?.silence()
    await h.settle()
    assert.equal(h.engine.offlineCalls.length, 0)
    assert.equal(h.session.snapshot().text, undefined)
  })

  test('★ 离线也没听出词 ⇒ 丢弃这一句，但**不报失败**（那是噪声，不是事故）', async () => {
    const h = makeSession({ engine: fakeEngine(['，。？']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'recording')
    assert.equal(snap.text, undefined)
  })

  test('★ 词典替换命中 ⇒ text 是替换后的，原始文本与 corrections 一起回显', async () => {
    const h = makeSession({
      engine: fakeEngine(['我们要讨论 whisper 的集成']),
      vocab: { version: 1, rules: [{ from: 'whisper', to: 'Whisper' }] },
    })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    const snap = h.session.snapshot()
    assert.equal(snap.text, '我们要讨论 Whisper 的集成')
    assert.equal(snap.raw, '我们要讨论 whisper 的集成')
    assert.deepEqual(snap.corrections, [{ from: 'whisper', to: 'Whisper', count: 1 }])
  })

  test('★ 离线解码抛错 ⇒ 会话失败，错误原样说明原因（不吞）', async () => {
    const engine = fakeEngine(['x'])
    engine.throwOnTranscribe = 'CUDA 初始化失败'
    const h = makeSession({ engine })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'failed')
    assert.equal(snap.error, '定稿失败：CUDA 初始化失败')
  })
})

describe('收工的几条路', () => {
  test('★ 说完一句就再没说话 ⇒ `idleEndMs` 之后自动收工（麦克风不该一直占着）', async () => {
    const h = makeSession()
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    assert.equal(h.session.snapshot().state, 'recording')
    await h.fireTimerWith(DEFAULT_LIMITS.idleEndMs)
    assert.equal(h.session.snapshot().state, 'done')
    assert.equal(h.session.snapshot().endedBy, 'silence')
  })

  test('★ 停顿之后又开口 ⇒ 那颗"说完就走开"的闸被撤掉', async () => {
    const h = makeSession()
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    h.capture.events?.speech()
    await h.fireTimerWith(DEFAULT_LIMITS.idleEndMs)
    assert.equal(h.session.snapshot().state, 'recording', '又说话了，不该收工')
  })

  test('★ 手动 stop ⇒ 最后一句也定稿，然后 done', async () => {
    const h = makeSession({ engine: fakeEngine(['最后一句。']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    await h.session.stop()
    assert.equal(h.session.snapshot().state, 'done')
    assert.equal(h.session.snapshot().endedBy, 'manual')
    assert.equal(h.session.snapshot().text, '最后一句。', '手动停之前没说 silence，尾巴也要定稿')
  })

  test('★ 定稿期间对采集器 dispose 一次（麦克风要放掉）', async () => {
    const h = makeSession({ engine: fakeEngine(['好']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    h.capture.events?.data(loudFrame(1600))
    await h.session.stop()
    assert.equal(h.capture.disposed, 1)
  })

  test('★ 没开口就 stop ⇒ no-speech 失败，不留半截文本', async () => {
    const h = makeSession()
    await h.session.start()
    await h.session.stop()
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'failed')
    assert.equal(snap.endedBy, 'no-speech')
    assert.equal(snap.text, undefined)
  })

  test('★ 取消 ⇒ cancelled，文本全丢（人反悔的那条路）', async () => {
    const h = makeSession({ engine: fakeEngine(['第一句。']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    await h.settle()
    h.session.cancel()
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'cancelled')
    assert.equal(snap.text, undefined)
    assert.equal(h.capture.disposed, 1)
  })

  test('★ 静音与手动停同时到 ⇒ 只 finish 一次（状态不来回跳）', async () => {
    const h = makeSession()
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    h.capture.events?.silence()
    const stopping = h.session.stop()
    await h.fireTimerWith(DEFAULT_LIMITS.maxRecordMs)
    await stopping
    const states = h.snapshots.map((s) => s.state)
    assert.equal(states.filter((s) => s === 'done').length, 1, `只该 done 一次：${states.join('→')}`)
  })
})

describe('三条闸', () => {
  test('★ 点了按钮不开口 ⇒ startWaitMs 之后 no-speech 失败', async () => {
    const h = makeSession()
    await h.session.start()
    await h.fireTimer(0)
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'failed')
    assert.match(snap.error ?? '', /没听到声音/)
  })

  test('★ 麦克风帧全是 0 ⇒ noSignalMs 之后失败（"录了却什么都没发生"要能报出来）', async () => {
    const h = makeSession()
    await h.session.start()
    await h.settle()
    h.capture.events?.data(silentFrame())
    await h.fireTimer(2)
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'failed')
    assert.match(snap.error ?? '', /麦克风没有收到任何声音/)
  })

  test('★ 忘了停 ⇒ maxRecordMs 到点定稿收工，并标 truncated', async () => {
    const h = makeSession({ engine: fakeEngine(['说了很久。']) })
    await h.session.start()
    await h.settle()
    h.capture.events?.speech()
    for (let i = 0; i < 4; i += 1) h.capture.events?.data(loudFrame())
    await h.fireTimerWith(DEFAULT_LIMITS.maxRecordMs)
    const snap = h.session.snapshot()
    assert.equal(snap.state, 'done')
    assert.equal(snap.truncated, true)
    assert.equal(snap.endedBy, 'max-duration')
    assert.equal(snap.text, '说了很久。')
  })

  test('★ 引擎加载不起来 ⇒ 会话直接失败，且原因就是那句话', async () => {
    const capture = fakeCapture()
    const timers: Array<{ fn: () => void }> = []
    const session = new VoiceSession({
      id: 's1',
      settings: { ...DEFAULT_SETTINGS },
      vocab: EMPTY_VOCAB,
      captureFactory: capture.factory,
      getEngine: async () => {
        throw new Error('装不上 sherpa-onnx-node（没有这个平台的预编译包）')
      },
      now: () => 1000,
      setTimeoutImpl: ((fn: () => void) => {
        timers.push({ fn })
        return 0 as unknown as ReturnType<typeof setTimeout>
      }) as unknown as typeof setTimeout,
      clearTimeoutImpl: (() => {}) as unknown as typeof clearTimeout,
    })
    await session.start()
    await new Promise((r) => setTimeout(r, 0))
    const snap = session.snapshot()
    assert.equal(snap.state, 'failed')
    assert.match(snap.error ?? '', /sherpa-onnx-node/)
  })
})

test('toFloat32 把 Int16 归一化到 -1..1（引擎的 PCM 契约）', () => {
  const out = toFloat32([new Int16Array([0, 16384, 32767, -32768])])
  assert.equal(out.length, 4)
  assert.equal(out[0], 0)
  assert.ok(Math.abs((out[1] as number) - 0.5) < 1e-3)
  assert.ok((out[3] as number) <= -1)
})
