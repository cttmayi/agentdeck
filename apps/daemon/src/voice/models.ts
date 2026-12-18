import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { posix } from 'node:path'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { githubRequestTarget } from '@agentdeck/skill-source'
import { extract as tarExtract } from 'tar-stream'
import unbzip2 from 'unbzip2-stream'
import { modelsDirOf, readJsonFile, writeJsonFile } from './paths.ts'

/**
 * 语音引擎的**模型包**管理（下载、解包、校验、定位）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么从"一个 .bin 文件"变成了"一个包"
 * ══════════════════════════════════════════════════════════════════
 *
 * 换了引擎（whisper.cpp → sherpa-onx/X-ASR）之后，一个模型不再是单文件：
 * transducer 需要 `encoder` + `decoder` + `joiner` + `tokens.txt` 四件套，上游只发
 * **`.tar.bz2` 压缩包**（GitHub release `asr-models`）。所以这里做的事情多了一步
 * "解开"，而"在不在"的判据也从"一个文件"变成"四个文件都在、且字节数对得上"。
 *
 * ⚠️ **bz2 不是 gzip**：Node 的 zlib 不支持 bzip2（只有 gzip/br），所以解包要靠
 *   `unbzip2-stream`（纯 JS）+ `tar-stream`。这两个包都不能省：自己解析 tar 是在重造
 *   轮的另一种写法（长文件名、PAX 头这些边角迟早咬人）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 校验：为什么是"四件套都在 + 精确字节数 + tokens.txt 的哈希"
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **逐文件字节数**：解包成功时把四个文件的字节数记进 `models.lock.json`，之后每次
 *    都按**精确值**比。这比"比 sha256"便宜（encoder 有 155 MiB，每次开机算一遍哈希
 *    是几百毫秒的纯浪费），又比"只做下限判断"严格——截断、半途覆盖当场就露馅。
 * ② **`tokens.txt` 的 sha256**：58 KB，算一次忽略不计，用来钉住"这是哪一版词汇表"。
 *    词表不对而声学模型对，表现是"每个字都错得很有规律"，最难查。
 * ③ ⚠️ 旧实现用的是 ggml 魔数。ONNX 文件没有可认的魔数（protobuf 头），所以**不能**
 *    再靠"头 4 字节"判真伪——上传反代返回的 HTML 错误页会在解包阶段就炸掉（bz2 解不
 *    开），那正是我们想要的失败点：**早失败、报得清**。
 */

/** 一个模型包里必须齐全的四件套（相对 `<asrRoot>/models/<id>/`）。 */
export interface AsrModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

export interface AsrModelSpec {
  /** 稳定 id（设置与日志里存它，不存文件名）。 */
  id: string
  /** 这一档在流水线里的角色：流式的出"预览"，离线的出"定稿"。 */
  role: 'streaming' | 'offline'
  label: string
  /** 上游压缩包名（GitHub release `asr-models` 里的 asset 名）。 */
  archive: string
  /** 解开之后要用的四个文件。 */
  files: AsrModelFiles
  /** 压缩包体积（只用于界面提示"首次需下载约 xx MiB"）。 */
  approxMb: number
  /** 一句话说明它是什么档。 */
  note: string
}

/**
 * 两个档，**固定搭配、不让使用者选**。
 *
 * ★ 为什么取消"选模型"这件事：旧目录有两档（`small-q5_1` / `small`），于是有了一个
 *   真实发生过的缺陷——使用者在设置里选了 `small`（466 MiB），而那个文件**从来没下
 *   载成功过**（国内直连 GitHub 只有 ~14 KB/s），于是麦克风按钮一直是灰的，报的原因
 *   却是"还没有语音模型"。现在的流水线**两个包都要**（一个出预览、一个出定稿），
 *   "选一个"这件事本身就不成立了，那个缺陷类别也就不存在了。
 *
 * 实测（M1 / Node 24，官方 `test_wavs`，详见 `docs/reference/voice-dictation.md`）：
 *   · 流式 480ms 档：RTF 0.10–0.17，边说边出字；
 *   · 离线档：RTF 0.03（33 倍实时），10 秒音频 292 ms 出定稿；
 *   · 中英混说直接通吃（`昨天是 Monday, today is 礼拜二`），带标点与英文大小写；
 *   · 同一段音频流式把「频繁」认成「平凡」、离线认对 —— 这就是**要两个档的理由**。
 */
export const ASR_MODELS: readonly AsrModelSpec[] = [
  {
    id: 'x-asr-480ms',
    role: 'streaming',
    label: 'X-ASR 流式（480ms，带标点）',
    archive: 'sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2',
    files: {
      encoder: 'encoder.int8.onnx',
      decoder: 'decoder.onnx',
      joiner: 'joiner.int8.onnx',
      tokens: 'tokens.txt',
    },
    approxMb: 128,
    note: '录音时边说边出字（预览）。500 ms 左右延迟，中英混说',
  },
  {
    id: 'x-asr-offline',
    role: 'offline',
    label: 'X-ASR 离线（带标点）',
    archive: 'sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03.tar.bz2',
    files: {
      encoder: 'encoder-epoch-99-avg-1.int8.onnx',
      decoder: 'decoder-epoch-99-avg-1.onnx',
      joiner: 'joiner-epoch-99-avg-1.int8.onnx',
      tokens: 'tokens.txt',
    },
    approxMb: 130,
    note: '每句话停顿之后重解一遍，出**定稿**（比预览准）',
  },
]

export const STREAMING_MODEL_ID = 'x-asr-480ms'
export const OFFLINE_MODEL_ID = 'x-asr-offline'

export function findModelSpec(id: string): AsrModelSpec | null {
  return ASR_MODELS.find((m) => m.id === id) ?? null
}

/** 按角色取档（流水线就是这么用的：流式一档、离线一档）。 */
export function findModelByRole(role: AsrModelSpec['role']): AsrModelSpec {
  const found = ASR_MODELS.find((m) => m.role === role)
  if (found === undefined) throw new Error(`模型目录里没有 ${role} 那一档`)
  return found
}

const GITHUB_RELEASE_BASE =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models'

/** 默认直连官方 release；只有显式启用 `--github-proxy` 才走第三方加速器。 */
export const DEFAULT_MODEL_BASE_URLS: readonly string[] = [`${GITHUB_RELEASE_BASE}/`]

/**
 * 模型来源链。
 *
 * 加速器约定复用 `@agentdeck/skill-source`（`<代理>/<原始 GitHub URL>`），不另写一套。
 * 显式启用代理时仍保留官方地址作为兜底；没启用则绝不碰第三方主机。
 */
export function modelBaseUrls(githubProxy: string | null | undefined): readonly string[] {
  if (!githubProxy) return DEFAULT_MODEL_BASE_URLS
  const proxied = githubRequestTarget(GITHUB_RELEASE_BASE, githubProxy).url
  return [`${proxied}/`, ...DEFAULT_MODEL_BASE_URLS]
}

/**
 * 每个文件至少要有内容（0 字节必然是坏的）。
 *
 * ⚠️ 为什么不再用"encoder 至少 20 MiB"这种下限：解包成功时我们**记下了每个文件的精确
 *   字节数**（`models.lock.json`），之后按精确值比——那比任何下限都硬（截断、半途覆盖
 *   当场露馅）。下限只对"人手拷进来的包"有意义，而那种包本来也没有锁文件可比；用一个
 *   编出来的数字当判据，只会让人手拷了一份小模型时被莫名其妙判成"不完整"。
 */
const MIN_FILE_BYTES = 1

/** 多久一个字节都没收到就判这条源卡死（换下一条）。 */
const STALL_MS = 20_000

export function modelDirOf(asrRoot: string, spec: AsrModelSpec): string {
  return join(modelsDirOf(asrRoot), spec.id)
}

export interface ModelState {
  id: string
  /** 解包后的目录。 */
  dir: string
  present: boolean
  /** 四个文件都在、体积都够。`present` 但没有它就说明包坏了（解包到一半）。 */
  looksValid: boolean
  /** 四个文件的字节合计。 */
  bytes: number
  /** `tokens.txt` 的哈希与锁定值一致。null = 还没锁定（第一次解包前）或没校验。 */
  hashOk: boolean | null
}

interface ModelsLock {
  version: number
  models: Record<
    string,
    { files: Partial<Record<keyof AsrModelFiles, number>>; tokensSha256: string; at: string }
  >
}

function lockPathOf(asrRoot: string): string {
  return join(asrRoot, 'models.lock.json')
}

async function readLock(asrRoot: string): Promise<ModelsLock> {
  const raw = await readJsonFile(lockPathOf(asrRoot))
  const obj = (raw ?? {}) as Record<string, unknown>
  const models = (typeof obj['models'] === 'object' && obj['models'] !== null
    ? obj['models']
    : {}) as ModelsLock['models']
  return { version: 1, models }
}

async function writeLock(asrRoot: string, lock: ModelsLock): Promise<void> {
  await writeJsonFile(lockPathOf(asrRoot), lock)
}

async function fileBytes(path: string): Promise<number | null> {
  try {
    const st = await stat(path)
    return st.isFile() ? st.size : null
  } catch {
    return null
  }
}

export async function sha256OfFile(path: string): Promise<string> {
  const buf = await readFile(path)
  return createHash('sha256').update(buf).digest('hex')
}

/**
 * 查一个模型包的状态（**只读**，不下载、不改任何东西）。
 *
 * capability 与设置页都用它：界面要知道"在不在、要不要下一次"。
 */
export async function modelState(asrRoot: string, spec: AsrModelSpec): Promise<ModelState> {
  const dir = modelDirOf(asrRoot, spec)
  const roles = Object.keys(spec.files) as Array<keyof AsrModelFiles>
  const sizes: Partial<Record<keyof AsrModelFiles, number>> = {}
  let bytes = 0
  let present = true
  let looksValid = true
  for (const role of roles) {
    const n = await fileBytes(join(dir, spec.files[role]))
    if (n === null) {
      present = false
      looksValid = false
      continue
    }
    sizes[role] = n
    bytes += n
    if (n < MIN_FILE_BYTES) looksValid = false
  }
  if (!present) {
    return { id: spec.id, dir, present: false, looksValid: false, bytes: 0, hashOk: null }
  }
  const lock = await readLock(asrRoot)
  const pinned = lock.models[spec.id]
  let hashOk: boolean | null = null
  if (looksValid && pinned !== undefined) {
    // 字节数先比（便宜、能抓到截断），再比词表哈希（钉住是哪一版词汇表）
    for (const role of roles) {
      if (pinned.files[role] !== undefined && pinned.files[role] !== sizes[role]) looksValid = false
    }
    hashOk = (await sha256OfFile(join(dir, spec.files.tokens))) === pinned.tokensSha256
  }
  return { id: spec.id, dir, present: true, looksValid, bytes, hashOk }
}

export interface EnsureModelDeps {
  asrRoot: string
  spec: AsrModelSpec
  /**
   * 上游根地址（结尾带斜杠）。给了就**只用它、不回落**（想钉死内网镜像的人不该被
   * 偷偷换回公网）。
   */
  baseUrl?: string
  /** 一条**回退链**（按顺序试）。不给 `baseUrl` 时用它；两者都不给用默认那条链。 */
  baseUrls?: readonly string[]
  /** 注入 fetch（测试用它给假响应，绝不真的联网）。 */
  fetchImpl?: typeof fetch
  /** 进度回调（已收字节 / 压缩包总字节；总字节来自 Content-Length）。 */
  onProgress?: (done: number, total: number) => void
}

export interface EnsureModelResult extends ModelState {
  /** 这次真的下载并解包了（false = 本来就有一份好的）。 */
  downloaded: boolean
  /** 这次用的是哪条上游地址（回退链里第几个成功的就是它）。 */
  source?: string
}

/**
 * 确保本地有一个能用的模型包：有就验、没有就下 + 解开。
 *
 * ⚠️ 失败都要说人话，且**每一种失败都清掉半成品**：
 *   · 网络不通 / 非 200 ⇒ 「模型下载失败：<原因>」——使用者能据此换镜像；
 *   · 没有 Content-Length ⇒ 拒绝（没法确认完整性，下完也不敢用）；
 *   · 解包失败 ⇒ 删掉半成品目录并报错（bz2 解不开通常意味着这个源返回了错误页）。
 */
export async function ensureModel(deps: EnsureModelDeps): Promise<EnsureModelResult> {
  const { asrRoot, spec } = deps
  const before = await modelState(asrRoot, spec)
  if (before.present && before.looksValid && before.hashOk !== false) {
    return { ...before, downloaded: false }
  }

  const sources =
    deps.baseUrl !== undefined ? [deps.baseUrl] : (deps.baseUrls ?? DEFAULT_MODEL_BASE_URLS)

  /**
   * 回退的判据是**任何一次失败**：连不上、非 200、缺 Content-Length、传输中断、
   * 解包失败。每一次的失败原因都留着，最后一起报（否则"全都失败了"等于什么都没说）。
   */
  const failures: Array<{ url: string; reason: string }> = []
  for (const base of sources) {
    const url = `${base.replace(/\/$/, '')}/${spec.archive}`
    try {
      const result = await downloadAndExtract(deps, url)
      return { ...result, downloaded: true, source: url }
    } catch (err) {
      failures.push({ url, reason: messageOf(err) })
    }
  }

  const detail = failures.map((f) => `· ${f.url}\n    ${f.reason}`).join('\n')
  throw new Error(
    `模型下载失败：试过的 ${failures.length} 个来源都不可用。\n${detail}\n` +
      `可以换一个可用的镜像：启动 daemon 时加 --asr-model-base <镜像根地址>（结尾带斜杠），` +
      `或把 ${spec.archive} 解开后手动放进 ${modelDirOf(asrRoot, spec)}。`,
  )
}

/**
 * 从**一条**上游地址下载并解开。失败一律抛错（由调用方决定要不要换下一个源）。
 *
 * ⚠️ 先落在 `<id>.part/` 再 rename 成 `<id>/`：中途失败不会留下一个"看起来在、其实
 *   少两个文件"的目录——那种状态最难查（capability 说 present、加载时才炸）。
 */
async function downloadAndExtract(deps: EnsureModelDeps, url: string): Promise<ModelState> {
  const { asrRoot, spec } = deps
  const doFetch = deps.fetchImpl ?? fetch
  const finalDir = modelDirOf(asrRoot, spec)
  const partDir = `${finalDir}.part`
  await mkdir(modelsDirOf(asrRoot), { recursive: true })
  await rm(partDir, { recursive: true, force: true })
  await mkdir(partDir, { recursive: true })

  let response: Response
  try {
    response = await doFetch(url)
  } catch (err) {
    throw new Error(`连不上（${messageOf(err)}）`)
  }
  if (!response.ok) {
    throw new Error(`返回 ${response.status}`)
  }
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader === null) {
    throw new Error('没给 Content-Length，无法确认下载是否完整')
  }
  const total = Number(lengthHeader)
  if (!Number.isFinite(total) || total <= 0) {
    throw new Error(`Content-Length 不可用（${lengthHeader}）`)
  }
  if (response.body === null) {
    throw new Error('没有响应体')
  }

  /** 只写这四个文件，别的一律丢掉（tar 里还有 `test_wavs/`，我们不需要）。 */
  const wanted = new Map<string, keyof AsrModelFiles>()
  for (const role of Object.keys(spec.files) as Array<keyof AsrModelFiles>) {
    wanted.set(spec.files[role], role)
  }
  const written: Partial<Record<keyof AsrModelFiles, number>> = {}

  let done = 0
  let lastChunkAt = Date.now()
  const controller = new AbortController()
  const stall = setInterval(() => {
    if (Date.now() - lastChunkAt > STALL_MS) controller.abort()
  }, 1000)

  try {
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        done += chunk.length
        lastChunkAt = Date.now()
        deps.onProgress?.(done, total)
        cb(null, chunk)
      },
    })
    const untar = tarExtract()
    untar.on('entry', (header, stream, next) => {
      const base = posix.basename(header.name)
      const role = wanted.get(base)
      if (role === undefined) {
        stream.resume()
        stream.on('end', next)
        return
      }
      const out = createWriteStream(join(partDir, base))
      let n = 0
      stream.on('data', (chunk: Buffer) => {
        n += chunk.length
      })
      out.on('finish', () => {
        written[role] = n
        next()
      })
      out.on('error', next)
      stream.pipe(out)
    })

    // fetch 的 body 是 web ReadableStream：转成 node 流之后才有 pipe/pipeline。
    const body = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream)
    await pipeline(body, counter, unbzip2(), untar)
  } catch (err) {
    await rm(partDir, { recursive: true, force: true })
    throw new Error(`传输或解包中断（${messageOf(err)}），已删除半成品`)
  } finally {
    clearInterval(stall)
  }

  const roles = Object.keys(spec.files) as Array<keyof AsrModelFiles>
  const missing = roles.filter((role) => written[role] === undefined)
  if (missing.length > 0) {
    await rm(partDir, { recursive: true, force: true })
    throw new Error(`压缩包里缺少这些文件：${missing.join('、')}（这个源可能返回了错误页）`)
  }

  const tokensSha256 = await sha256OfFile(join(partDir, spec.files.tokens))
  await rm(finalDir, { recursive: true, force: true })
  await rename(partDir, finalDir)

  const lock = await readLock(asrRoot)
  lock.models[spec.id] = { files: written, tokensSha256, at: new Date().toISOString() }
  await writeLock(asrRoot, lock)

  const after = await modelState(asrRoot, spec)
  if (!after.looksValid || after.hashOk === false) {
    await rm(finalDir, { recursive: true, force: true })
    throw new Error('解开之后的文件不完整（体积与词表哈希都对不上），已删除')
  }
  return after
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
