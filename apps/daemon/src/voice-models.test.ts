/**
 * 模型包：**下载 → 解 bz2 → 取四件套 → 记锁 → 验状态**。
 *
 * 换引擎之后这一块整个换了形状（从"一个 .bin 文件"变成"一个 `.tar.bz2` 包"），而它
 * 踩过的坑每一条都能让人怀疑人生，所以每条测试都对着一个具体的失败形态：
 *
 *   · **半个包**：解到一半断电 ⇒ 目录在、文件缺 ⇒ 必须报"不完整"，而不是"能录"；
 *   · **错误页**：上传反代 200 + 一页 HTML ⇒ bz2 解不开 ⇒ 半成品要清掉，不能留在原地
 *     装成一个"看起来能用"的包（旧实现在这一条上靠 ggml 魔数，ONNX 没有魔数可认，
 *     所以判据变成了"bz2 解不解得开"）；
 *   · **代理由谁决定**：X-ASR 曾硬编码代理优先，导致没写 `--github-proxy` 也走第三方；
 *     现在默认直连，只有显式启用该旗标才加入代理来源；
 *   · **词表被换**：声学模型对、词表不对 ⇒ 每个字都错得很有规律，最难查 ⇒ 钉 tokens 哈希。
 *
 * ⚠️ 不联网：`fetchImpl` 是注入的假实现，喂的是仓库里那两个几百字节的**真** `.tar.bz2`
 *   （`voice/testdata/`）。它们必须是真的 bz2 + 真 tar，否则"解包这条路"根本没被测到。
 * ⚠️ 临时目录在 `.cache/test-tmp`（不用系统 tmp）。
 */
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  ASR_MODELS,
  DEFAULT_MODEL_BASE_URLS,
  ensureModel,
  findModelByRole,
  findModelSpec,
  modelBaseUrls,
  modelDirOf,
  modelState,
  sha256OfFile,
} from '../src/voice/models.ts'
import { readJsonFile } from '../src/voice/paths.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

const FIXTURE_STREAMING = new URL('./voice/testdata/streaming-model.tar.bz2', import.meta.url)
const FIXTURE_OFFLINE = new URL('./voice/testdata/offline-model.tar.bz2', import.meta.url)

const streamingSpec = findModelByRole('streaming')
const offlineSpec = findModelByRole('offline')

function fixtureOf(specId: string): URL {
  return specId === streamingSpec.id ? FIXTURE_STREAMING : FIXTURE_OFFLINE
}

/** 每个用例一个干净根目录（`models/` 会被下载路径自己建）。 */
async function freshRoot(name: string): Promise<string> {
  const root = await makeTempDir(`voice-models-${name}`)
  await mkdir(root, { recursive: true })
  return root
}

interface FakeFetchOptions {
  /** 按"URL 里包含这个串"给行为；没列到的默认 `fail`（500）。 */
  behaviour?: Record<string, 'fail' | 'ok' | 'html' | 'no-length'>
  requests?: string[]
  specId: string
}

/** 假 fetch：返回真 bz2 字节（或指定的失败形态），并记下被请求的地址。 */
function fakeFetch(options: FakeFetchOptions): typeof fetch {
  const { behaviour = {}, requests = [], specId } = options
  return (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    requests.push(url)
    const kind = Object.entries(behaviour).find(([needle]) => url.includes(needle))?.[1] ?? 'fail'
    if (kind === 'fail') return new Response('上游挂了', { status: 500 })
    if (kind === 'html') {
      // 反代回了一张 HTML 错误页：状态 200，内容根本不是 bz2
      const html = '<!doctype html><h1>404</h1>'
      return new Response(html, {
        status: 200,
        headers: { 'content-length': String(html.length) },
      })
    }
    const body = await readFile(fixtureOf(specId))
    if (kind === 'no-length') return new Response(body)
    return new Response(body, {
      status: 200,
      headers: { 'content-length': String(body.length) },
    })
  }) as unknown as typeof fetch
}

describe('模型目录', () => {
  test('★ 两个包、两个角色：流式出预览、离线出定稿（不再是"选一个"）', () => {
    assert.equal(ASR_MODELS.length, 2)
    assert.equal(streamingSpec.role, 'streaming')
    assert.equal(offlineSpec.role, 'offline')
    assert.equal(findModelSpec('x-asr-480ms')?.role, 'streaming')
    assert.equal(findModelSpec('不存在的档'), null)
  })

  test('★ 每个包都声明了四件套（transducer 少一个就加载不起来）', () => {
    for (const spec of ASR_MODELS) {
      assert.deepEqual(Object.keys(spec.files).sort(), ['decoder', 'encoder', 'joiner', 'tokens'])
      assert.ok(spec.archive.endsWith('.tar.bz2'), `${spec.id} 的压缩包名不对：${spec.archive}`)
      assert.ok(spec.approxMb > 50, `${spec.id} 的体积提示看着不像真模型`)
    }
  })

  test('★ 默认直连官方 release；只有显式启用 --github-proxy 才加入代理来源', () => {
    assert.equal(DEFAULT_MODEL_BASE_URLS.length, 1)
    assert.ok(
      DEFAULT_MODEL_BASE_URLS[0]?.startsWith('https://github.com/'),
      String(DEFAULT_MODEL_BASE_URLS[0]),
    )
    assert.deepEqual(modelBaseUrls(null), DEFAULT_MODEL_BASE_URLS)
    assert.deepEqual(modelBaseUrls('https://proxy.example'), [
      'https://proxy.example/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/',
    ])
  })
})

describe('modelState（只读查状态）', () => {
  test('★ 目录不在 ⇒ present=false、bytes=0（界面据此说"还缺哪个包"）', async () => {
    const root = await freshRoot('absent')
    const state = await modelState(root, streamingSpec)
    assert.equal(state.present, false)
    assert.equal(state.looksValid, false)
    assert.equal(state.bytes, 0)
    assert.equal(state.hashOk, null)
    assert.ok(state.dir.endsWith('x-asr-480ms'), state.dir)
  })
})

describe('ensureModel（下载 + 解包）', () => {
  test('★ 下成之后：四件套到位、**别的东西不写**、锁文件记下精确字节数与词表哈希', async () => {
    const root = await freshRoot('download')
    const requests: string[] = []
    const result = await ensureModel({
      asrRoot: root,
      spec: streamingSpec,
      baseUrl: 'https://mirror.example/models/',
      fetchImpl: fakeFetch({ specId: streamingSpec.id, requests, behaviour: { mirror: 'ok' } }),
    })

    assert.equal(result.downloaded, true)
    assert.equal(result.present, true)
    assert.equal(result.looksValid, true)
    assert.equal(result.hashOk, true)
    assert.equal(requests.length, 1)
    assert.ok(requests[0]?.endsWith(streamingSpec.archive), requests[0])

    const files = await readdir(result.dir)
    assert.deepEqual(
      files.sort(),
      ['decoder.onnx', 'encoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].sort(),
      `只该落下四件套（README / test_wavs 都要丢掉）：${files.join(',')}`,
    )

    const lock = (await readJsonFile(join(root, 'models.lock.json'))) as {
      models: Record<string, { files: Record<string, number>; tokensSha256: string }>
    }
    const pinned = lock.models[streamingSpec.id]
    assert.ok(pinned !== undefined, '锁文件里该有这个包')
    assert.equal(Object.keys(pinned.files).length, 4, '四个文件的字节数都要记')
    assert.equal(
      pinned.files['encoder'],
      (await stat(join(result.dir, streamingSpec.files.encoder))).size,
    )
    assert.equal(
      pinned.tokensSha256,
      await sha256OfFile(join(result.dir, streamingSpec.files.tokens)),
    )
    // 半成品目录不能留下（否则下次会拿一份"看起来在、其实少两个文件"的包去加载）
    await assert.rejects(() => stat(`${result.dir}.part`), /ENOENT/)
    await cleanup(root)
  })

  test('★ 已经有了就不再下载：第二次调用不发请求、downloaded=false', async () => {
    const root = await freshRoot('reuse')
    const first = await ensureModel({
      asrRoot: root,
      spec: streamingSpec,
      baseUrl: 'https://mirror.example/',
      fetchImpl: fakeFetch({ specId: streamingSpec.id, behaviour: { mirror: 'ok' } }),
    })
    assert.equal(first.downloaded, true)
    const requests: string[] = []
    const second = await ensureModel({
      asrRoot: root,
      spec: streamingSpec,
      baseUrl: 'https://mirror.example/',
      fetchImpl: fakeFetch({ specId: streamingSpec.id, requests, behaviour: { mirror: 'ok' } }),
    })
    assert.equal(second.downloaded, false)
    assert.equal(requests.length, 0, '本地已经有一份好的，不该再联网')
    await cleanup(root)
  })

  test('★ 进度回调：已收字节一路递增到压缩包总字节', async () => {
    const root = await freshRoot('progress')
    const body = await readFile(FIXTURE_STREAMING)
    const seen: Array<{ done: number; total: number }> = []
    const result = await ensureModel({
      asrRoot: root,
      spec: streamingSpec,
      baseUrl: 'https://mirror.example/',
      fetchImpl: fakeFetch({ specId: streamingSpec.id, behaviour: { mirror: 'ok' } }),
      onProgress: (done, total) => seen.push({ done, total }),
    })
    assert.equal(result.downloaded, true)
    assert.ok(seen.length > 0, '总得报过进度')
    assert.ok(
      seen.every((p) => p.total === body.length),
      `总字节该是压缩包的 ${body.length}：${JSON.stringify(seen[0])}`,
    )
    assert.equal(seen[seen.length - 1]?.done, body.length, '最后一格该是 100%')
    await cleanup(root)
  })

  test('★ 第一个源挂了 ⇒ 回退到第二个源，并如实报用的是哪条', async () => {
    const root = await freshRoot('fallback')
    const requests: string[] = []
    const result = await ensureModel({
      asrRoot: root,
      spec: streamingSpec,
      baseUrls: ['https://broken.example/', 'https://working.example/'],
      fetchImpl: fakeFetch({
        specId: streamingSpec.id,
        requests,
        behaviour: { broken: 'fail', working: 'ok' },
      }),
    })
    assert.equal(result.downloaded, true)
    assert.equal(result.source, `https://working.example/${streamingSpec.archive}`)
    assert.equal(requests.length, 2, '两个源各试一次')
    await cleanup(root)
  })

  test('★ 全都失败 ⇒ 报错里带**每一条**地址与原因（"全都失败了"等于什么都没说）', async () => {
    const root = await freshRoot('all-fail')
    await assert.rejects(
      () =>
        ensureModel({
          asrRoot: root,
          spec: streamingSpec,
          baseUrls: ['https://a.example/', 'https://b.example/'],
          fetchImpl: fakeFetch({ specId: streamingSpec.id }),
        }),
      (err: Error) => {
        assert.match(err.message, /模型下载失败/)
        assert.match(err.message, /a\.example/)
        assert.match(err.message, /返回 500/)
        assert.match(err.message, /--asr-model-base/, '要告诉人能怎么修')
        return true
      },
    )
    const state = await modelState(root, streamingSpec)
    assert.equal(state.present, false, '一个字节都没下成，不该留下目录')
    await cleanup(root)
  })

  test('★ 上游回了一张 HTML 错误页 ⇒ 解包失败、半成品清掉', async () => {
    const root = await freshRoot('html')
    await assert.rejects(
      () =>
        ensureModel({
          asrRoot: root,
          spec: streamingSpec,
          baseUrls: ['https://html.example/'],
          fetchImpl: fakeFetch({ specId: streamingSpec.id, behaviour: { html: 'html' } }),
        }),
      (err: Error) => {
        assert.match(err.message, /传输或解包中断|缺少这些文件/)
        return true
      },
    )
    const dir = modelDirOf(root, streamingSpec)
    await assert.rejects(() => stat(dir), /ENOENT/, '解出来的目录必须删掉')
    await assert.rejects(() => stat(`${dir}.part`), /ENOENT/, '`.part` 目录也必须删掉')
    await cleanup(root)
  })

  test('★ 没有 Content-Length ⇒ 拒绝（下完也没法确认完整性）', async () => {
    const root = await freshRoot('no-length')
    await assert.rejects(
      () =>
        ensureModel({
          asrRoot: root,
          spec: streamingSpec,
          baseUrl: 'https://nolen.example/',
          fetchImpl: fakeFetch({ specId: streamingSpec.id, behaviour: { nolen: 'no-length' } }),
        }),
      /Content-Length/,
    )
    await cleanup(root)
  })
})

describe('校验：坏掉的包要说"坏"，不能说"能用"', () => {
  test('★ encoder 被截断（字节数与锁里记的不一致）⇒ looksValid=false', async () => {
    const root = await freshRoot('truncated')
    const result = await ensureModel({
      asrRoot: root,
      spec: streamingSpec,
      baseUrl: 'https://mirror.example/',
      fetchImpl: fakeFetch({ specId: streamingSpec.id, behaviour: { mirror: 'ok' } }),
    })
    // 模拟"解到一半断电 / 磁盘写了半截"
    await writeFile(join(result.dir, streamingSpec.files.encoder), 'FAKE')
    const state = await modelState(root, streamingSpec)
    assert.equal(state.present, true)
    assert.equal(state.looksValid, false, '字节数对不上就该判坏')
    await cleanup(root)
  })

  test('★ 词表被换掉（tokens.txt 的哈希与记录不一致）⇒ hashOk=false', async () => {
    const root = await freshRoot('tokens-swapped')
    const result = await ensureModel({
      asrRoot: root,
      spec: streamingSpec,
      baseUrl: 'https://mirror.example/',
      fetchImpl: fakeFetch({ specId: streamingSpec.id, behaviour: { mirror: 'ok' } }),
    })
    await writeFile(join(result.dir, streamingSpec.files.tokens), 'x\ny\nz\n')
    const state = await modelState(root, streamingSpec)
    assert.equal(state.hashOk, false, '词表换过必须能被发现')
    await cleanup(root)
  })

  test('★ 缺文件的包会被重新下（不会因为"目录在"就跳过）', async () => {
    const root = await freshRoot('redownload')
    const first = await ensureModel({
      asrRoot: root,
      spec: offlineSpec,
      baseUrl: 'https://mirror.example/',
      fetchImpl: fakeFetch({ specId: offlineSpec.id, behaviour: { mirror: 'ok' } }),
    })
    await rm(join(first.dir, offlineSpec.files.joiner))
    const requests: string[] = []
    const second = await ensureModel({
      asrRoot: root,
      spec: offlineSpec,
      baseUrl: 'https://mirror.example/',
      fetchImpl: fakeFetch({ specId: offlineSpec.id, requests, behaviour: { mirror: 'ok' } }),
    })
    assert.equal(second.downloaded, true, '缺文件的包必须重下')
    assert.equal(requests.length, 1)
    await cleanup(root)
  })
})
