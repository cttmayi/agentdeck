/**
 * 语音的路由与装配：能力、词表/设置、模型、录音会话。
 *
 * 这一层测的是**路由与装配**，不是 ASR 本身（那是 `voice-session.test.ts` 的活）。
 * 所以三样东西全部注入：
 *
 *   · 采集是假的（**绝不开麦克风**：跑测试不该弹系统权限窗）；
 *   · 引擎是假的（**绝不加载模型**：那是几百 MiB 与好几秒）；
 *   · 模型下载的 fetch 是假的（**绝不联网**），喂的是仓库里的真 `.tar.bz2`。
 *
 * 换引擎之后有两处**接口形状**的变化在这里被钉住（它们都是"死字段"的来源）：
 *   ① `/api/voice/models` 不再有 `current` / `default`——不再让人选档；
 *   ② 快照里有 `partial`（当前这句的预览），`text` 是**已定稿部分**（录音中就会增长）。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, test } from 'node:test'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import type { CaptureEvents, CaptureOptions } from './voice/capture.ts'
import type { StreamingHandle, VoiceEngine } from './voice/transcriber.ts'

const FIXTURE_STREAMING = new URL('./voice/testdata/streaming-model.tar.bz2', import.meta.url)
const FIXTURE_OFFLINE = new URL('./voice/testdata/offline-model.tar.bz2', import.meta.url)

/** 假采集：把事件通道交给测试，由测试"扮演麦克风"。 */
function fakeCaptureBox(): {
  factory: (options: CaptureOptions, events: CaptureEvents) => {
    start(): Promise<void>
    stop(): void
    dispose(): void
  }
  events: () => CaptureEvents | null
} {
  let current: CaptureEvents | null = null
  return {
    factory: (_opts, events) => {
      current = events
      return { async start() {}, stop() {}, dispose() {} }
    },
    events: () => current,
  }
}

/** 假引擎：流式给一个固定预览，离线按顺序吐文本。 */
function fakeEngine(texts: string[] = ['用微思普跑一遍语音方案'], partial = '用微思普'): VoiceEngine {
  let calls = 0
  return {
    createStreaming(): StreamingHandle {
      return {
        accept() {},
        partial() {
          return partial
        },
        reset() {},
      }
    },
    transcribe() {
      const index = Math.min(calls, texts.length - 1)
      calls += 1
      return { text: texts[index] as string, ms: 5 }
    },
    dispose() {},
  }
}

function loudFrame(samples = 1600): Int16Array {
  const f = new Int16Array(samples)
  for (let i = 0; i < samples; i += 1) f[i] = 6000
  return f
}

/** 假下载源：两个包都"能下成"，可记录实际请求的地址。 */
function modelsFetch(requests: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    requests.push(url)
    // ⚠️ 离线那个包的**压缩包名里没有 "offline"**（只有日期），所以按流式那个才有的
    //    "480ms" 来认：按名字猜错的话，这条测试会安静地"下成了另一个包"。
    const file = url.includes('480ms') ? FIXTURE_STREAMING : FIXTURE_OFFLINE
    const body = await readFile(file)
    return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
  }) as unknown as typeof fetch
}

interface DaemonCtx {
  url: string
  box: ReturnType<typeof fakeCaptureBox>
}

async function withDaemon<T>(
  fn: (ctx: DaemonCtx) => Promise<T>,
  overrides: {
    engine?: VoiceEngine
    /** 模型包"在不在"（默认：都在且都不坏）。 */
    modelsReady?: boolean
    nativeEngineOk?: boolean
    /** 是否显式启用 GitHub 加速器（等价于 daemon 的 `--github-proxy`）。 */
    githubProxy?: string
    /** 记录语音模型实际请求的地址。 */
    modelRequests?: string[]
  } = {},
): Promise<T> {
  const dir = await makeTempDir('voice-api')
  const box = fakeCaptureBox()
  const engine = overrides.engine ?? fakeEngine()
  const modelsReady = overrides.modelsReady ?? true
  const d = await startDaemon({
    dataDir: dir,
    port: 0,
    fsync: false,
    // ★ 语音落点必须在临时目录里（否则会往真实家目录写词表与模型）
    asrRoot: `${dir}/asr`,
    ...(overrides.githubProxy ? { githubProxy: overrides.githubProxy } : {}),
    voiceCaptureFactory: box.factory,
    voiceEngineLoader: async () => engine,
    // 闸放宽：测试靠手动 stop，不该被空闲计时提前收工
    voiceLimits: { startWaitMs: 60_000, maxRecordMs: 60_000, noSignalMs: 60_000, idleEndMs: 60_000 },
    voiceFetchImpl: modelsFetch(overrides.modelRequests),
    /**
     * ⚠️ 这两条注入是**必须**的：真探测的结果取决于跑测试这台机器（有没有预编译包、
     *   有没有下过模型）。不注入的话同一份测试在 macOS 上走完流程、在别处"提前
     *   return"——绿得毫无意义的那种绿。
     */
    voiceProbeNative: () => ({
      capture: { ok: true, detail: 'ok' },
      engine: {
        ok: overrides.nativeEngineOk ?? true,
        detail:
          overrides.nativeEngineOk === false
            ? '装不上 sherpa-onnx-node（这台机器没有预编译包）'
            : 'ok',
      },
    }),
    voiceModelStateOf: async (asrRoot: string, modelId: string) => ({
      id: modelId,
      dir: `${asrRoot}/models/${modelId}`,
      present: modelsReady,
      looksValid: modelsReady,
      bytes: modelsReady ? 200_000_000 : 0,
      hashOk: modelsReady ? true : null,
    }),
    backend: {
      key: 'claude',
      protocol: 'stream-json',
      rejectDetectable: true,
      async probe() {
        return { available: false, command: 'claude', cliVersion: null }
      },
      async execute() {
        throw new Error('这个测试不该执行任何 run')
      },
    } as never,
    onWarn: () => {},
    onInfo: () => {},
  })
  try {
    return await fn({ url: d.url, box })
  } finally {
    await d.close()
    await cleanup(dir)
  }
}

async function json(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, init)
  const text = await res.text()
  const body = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
  return { status: res.status, body }
}

describe('能力接口', () => {
  test('★★ capability 说清：能不能用、两个包在不在、各路原生模块的状态', async () => {
    await withDaemon(async ({ url }) => {
      const { status, body } = await json(`${url}/api/voice/capability`)
      assert.equal(status, 200)
      assert.equal(body['available'], true)
      assert.equal(body['reason'], '')
      const models = body['models'] as Array<Record<string, unknown>>
      assert.equal(models.length, 2, '两个包都要报')
      assert.deepEqual(
        models.map((m) => m['role']),
        ['streaming', 'offline'],
        '顺序固定：先流式（出预览）再离线（出定稿）',
      )
      assert.ok(models.every((m) => m['present'] === true))
      const native = body['native'] as Record<string, Record<string, unknown>>
      assert.equal(native['capture']?.['ok'], true)
      assert.equal(native['engine']?.['ok'], true)
      assert.equal(body['mic'], 'unknown', '探测绝不弹权限窗，所以麦克风状态只能是"不知道"')
    })
  })

  test('★★ 引擎装不上 ⇒ available=false，理由就是那一句（不是"点了没反应"）', async () => {
    await withDaemon(
      async ({ url }) => {
        const { body } = await json(`${url}/api/voice/capability`)
        assert.equal(body['available'], false)
        assert.match(String(body['reason']), /引擎|sherpa|不可用/)
      },
      { nativeEngineOk: false },
    )
  })
})

describe('设置', () => {
  /**
   * ★ 使用者："那就都不要了，替换没用" ⇒ **词表/替换规则整层退场**。
   *   这一条钉的不是"某条规则改对了"，而是**接口真的不在了**：与 210 行那条
   *   `/api/voice/context-terms` 同一类判据——一个还在响应 200 的旧接口，会让后来的人
   *   以为那条路还活着（硬约束 5：不留死接口）。
   */
  test('★★ 词表接口已退场：`/api/voice/vocab` 返回 404（GET / PATCH 都不认）', async () => {
    await withDaemon(async ({ url }) => {
      const get = await json(`${url}/api/voice/vocab`)
      assert.equal(get.status, 404, 'GET /api/voice/vocab 不该还活着')
      const patch = await json(`${url}/api/voice/vocab`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rules: [{ from: '微思普', to: 'Whisper' }] }),
      })
      assert.equal(patch.status, 404, 'PATCH /api/voice/vocab 不该还活着')
    })
  })

  test('★★ 设置只有三样（灵敏度 / denoise / 输出方式）：不再有"选模型"与"选语言"', async () => {
    await withDaemon(async ({ url }) => {
      const initial = await json(`${url}/api/voice/settings`)
      assert.deepEqual(Object.keys(initial.body).sort(), [
        'denoise',
        'outputMode',
        'sensitivity',
        'version',
      ])
      const patched = await json(`${url}/api/voice/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sensitivity: 'quick', denoise: true, outputMode: 'via-skill' }),
      })
      assert.equal(patched.body['sensitivity'], 'quick')
      assert.equal(patched.body['denoise'], true)
      assert.equal(patched.body['outputMode'], 'via-skill')
      // 认不出来的值回默认（设置坏了不该让整页红）
      const bogus = await json(`${url}/api/voice/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sensitivity: '不存在的档', outputMode: 42 }),
      })
      assert.equal(bogus.body['sensitivity'], 'normal')
      assert.equal(bogus.body['outputMode'], 'input')
    })
  })
})

describe('模型接口', () => {
  test('★★ 目录里只有两个包，每个都带"在不在"与体积提示（没有 current/default）', async () => {
    await withDaemon(async ({ url }) => {
      const { body } = await json(`${url}/api/voice/models`)
      assert.equal(body['current'], undefined, '不再让人选档，这个字段该消失了')
      assert.equal(body['default'], undefined)
      const models = body['models'] as Array<Record<string, unknown>>
      assert.deepEqual(
        models.map((m) => m['id']),
        ['x-asr-480ms', 'x-asr-offline'],
      )
      assert.ok(
        models.every((m) => typeof m['approxMb'] === 'number' && (m['approxMb'] as number) > 50),
      )
      assert.ok(models.every((m) => typeof m['note'] === 'string' && (m['note'] as string) !== ''))
    })
  })

  test('★★ 没在下载时进度是 null（界面据此不画进度条）', async () => {
    await withDaemon(async ({ url }) => {
      const { status, body } = await json(`${url}/api/voice/models/progress`)
      assert.equal(status, 200)
      assert.equal(body['progress'], null)
    })
  })

  test('★★ 点下载 ⇒ 两个包都备齐，回来的是**数组**（每个包一条，含来源）', async () => {
    await withDaemon(async ({ url }) => {
      const { status, body } = await json(`${url}/api/voice/models/ensure`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      assert.equal(status, 200, `下载该成功：${JSON.stringify(body)}`)
      const models = body['models'] as Array<Record<string, unknown>>
      assert.equal(models.length, 2)
      assert.ok(models.every((m) => m['downloaded'] === true))
      assert.ok(models.every((m) => m['hashOk'] === true))
      // 解出来的目录要能说出来（诊断"文件该放哪儿"）
      assert.ok(models.every((m) => typeof m['dir'] === 'string' && (m['dir'] as string).length > 0))
    })
  })

  test('★★ 没启用 --github-proxy ⇒ X-ASR 只直连官方 GitHub', async () => {
    const requests: string[] = []
    await withDaemon(
      async ({ url }) => {
        const { status } = await json(`${url}/api/voice/models/ensure`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        assert.equal(status, 200)
        assert.equal(requests.length, 2, '两个模型各下载一次')
        assert.ok(requests.every((request) => request.startsWith('https://github.com/')))
        assert.ok(requests.every((request) => !request.includes('gh-proxy')))
      },
      { modelRequests: requests },
    )
  })

  test('★★ 启用 --github-proxy ⇒ X-ASR 走同一加速器约定', async () => {
    const requests: string[] = []
    const proxy = 'https://proxy.example/gh'
    await withDaemon(
      async ({ url }) => {
        const { status } = await json(`${url}/api/voice/models/ensure`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        assert.equal(status, 200)
        assert.equal(requests.length, 2)
        assert.ok(
          requests.every((request) =>
            request.startsWith(
              `${proxy}/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/`,
            ),
          ),
          requests.join('\n'),
        )
      },
      { githubProxy: proxy, modelRequests: requests },
    )
  })
})

describe('录音会话', () => {
  test('★★ 开录音 ⇒ 201 + 会话 id；同一时刻只许一个（第二次 409）', async () => {
    await withDaemon(async ({ url }) => {
      const first = await json(`${url}/api/voice/sessions`, { method: 'POST' })
      assert.equal(first.status, 201)
      assert.equal(first.body['state'], 'recording')
      assert.equal(typeof first.body['id'], 'string')
      const second = await json(`${url}/api/voice/sessions`, { method: 'POST' })
      assert.equal(second.status, 409, '麦克风只有一个主人')
      assert.match(String(second.body['error']), /已经有一次录音/)
    })
  })

  test('★★ 模型没下 / 引擎不可用时开录音 ⇒ 400，且原因能照着做', async () => {
    await withDaemon(
      async ({ url }) => {
        const { status, body } = await json(`${url}/api/voice/sessions`, { method: 'POST' })
        assert.equal(status, 400)
        assert.match(String(body['error']), /还缺语音模型包|引擎不可用/)
      },
      { modelsReady: false },
    )
  })

  test('★★ 走一遍：说话 ⇒ 有预览；停顿 ⇒ 定稿追加；再停 ⇒ done', async () => {
    await withDaemon(async ({ url, box }) => {
      const opened = await json(`${url}/api/voice/sessions`, { method: 'POST' })
      const id = String(opened.body['id'])
      await new Promise((r) => setTimeout(r, 20)) // 让引擎（假）就绪

      const events = box.events()
      assert.ok(events !== null)
      events.speech()
      for (let i = 0; i < 4; i += 1) events.data(loudFrame())

      // ★ 录音中就有预览了（这是"实时"的全部意义）
      const during = await json(`${url}/api/voice/sessions/${id}`)
      assert.equal(during.body['state'], 'recording')
      assert.equal(during.body['partial'], '用微思普')
      assert.equal(during.body['text'], undefined, '预览不算定稿')

      events.silence()
      await new Promise((r) => setTimeout(r, 20))
      const afterSentence = await json(`${url}/api/voice/sessions/${id}`)
      assert.equal(afterSentence.body['text'], '用微思普跑一遍语音方案')
      assert.equal(afterSentence.body['partial'], undefined, '定稿之后预览清空')

      const stopped = await json(`${url}/api/voice/sessions/${id}/stop`, { method: 'POST' })
      assert.equal(stopped.status, 202)
      await new Promise((r) => setTimeout(r, 30))
      const done = await json(`${url}/api/voice/sessions/${id}`)
      assert.equal(done.body['state'], 'done')
      assert.equal(done.body['text'], '用微思普跑一遍语音方案')
      assert.equal(done.body['endedBy'], 'manual')
    })
  })

  test('★★ 结束之后的会话还能按 id 查到（否则"刚好在这次轮询之前结束"就丢了）', async () => {
    await withDaemon(async ({ url, box }) => {
      const opened = await json(`${url}/api/voice/sessions`, { method: 'POST' })
      const id = String(opened.body['id'])
      await new Promise((r) => setTimeout(r, 20))
      const events = box.events()
      assert.ok(events !== null)
      events.speech()
      for (let i = 0; i < 4; i += 1) events.data(loudFrame())
      await json(`${url}/api/voice/sessions/${id}/stop`, { method: 'POST' })
      await new Promise((r) => setTimeout(r, 30))
      const again = await json(`${url}/api/voice/sessions/${id}`)
      assert.equal(again.status, 200)
      assert.equal(again.body['state'], 'done')
    })
  })

  test('★ 不存在的会话 ⇒ 404 并说清"可能过期了"', async () => {
    await withDaemon(async ({ url }) => {
      const { status, body } = await json(`${url}/api/voice/sessions/voice-不存在`)
      assert.equal(status, 404)
      assert.match(String(body['error']), /过期/)
    })
  })

  test('★★ 取消：立刻 cancelled，且不产出文本（人反悔就不该留下文字）', async () => {
    await withDaemon(async ({ url, box }) => {
      const opened = await json(`${url}/api/voice/sessions`, { method: 'POST' })
      const id = String(opened.body['id'])
      await new Promise((r) => setTimeout(r, 20))
      box.events()?.speech()
      for (let i = 0; i < 4; i += 1) box.events()?.data(loudFrame())
      const cancelled = await json(`${url}/api/voice/sessions/${id}/cancel`, { method: 'POST' })
      assert.equal(cancelled.status, 200)
      assert.equal(cancelled.body['state'], 'cancelled')
      assert.equal(cancelled.body['text'], undefined)
    })
  })

  test('★ 死接口不留：`/api/voice/context-terms` 现在已经 404', async () => {
    await withDaemon(async ({ url }) => {
      const { status } = await json(`${url}/api/voice/context-terms`, { method: 'POST' })
      assert.equal(status, 404, '引擎不再接受提示词，这条接口已经没有了')
    })
  })
})
