/**
 * 能力探测：**这台机器上到底能不能用，不能用时是哪一环**。
 *
 * 这一层的价值全在"归因"：平台没有预编译包、原生模块装不上、模型包还没下、词表被换过
 * ——它们在界面上的表现**完全一样**（按钮点了没反应），而修法完全不同（换机器 / 重装
 * 依赖 / 点下载 / 删掉重下）。所以每条测试都钉住"说到哪一环"。
 *
 * ⚠️ 探测**不许有副作用**：绝不 `Microphone.open()`（那会在 macOS 上弹系统授权窗，
 *    而"我只是打开设置页看看"不该触发权限申请）。所以 `mic` 永远只能是 `unknown`。
 * ⚠️ 真探测的结果取决于跑测试这台机器 ⇒ 平台、原生模块、模型状态全部注入。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { probeVoiceCapability } from '../src/voice/capability.ts'
import { ASR_MODELS, STREAMING_MODEL_ID, OFFLINE_MODEL_ID } from '../src/voice/models.ts'
import { join } from 'node:path'

/** ⚠️ 这些用例**只算字符串、不落盘**（模型状态是注入的），但仍然不用系统 tmp：
 *  仓库里有一条检查盯着"测试里出现的临时目录"（`tests/test-safety.test.ts`）。 */
const FAKE_ROOT = join(process.cwd(), '.cache', 'test-tmp', 'voice-capability')

const ALL_OK = {
  capture: { ok: true, detail: 'ok' },
  engine: { ok: true, detail: 'ok' },
}

function modelStates(overrides: Record<string, Partial<{ present: boolean; looksValid: boolean; hashOk: boolean | null; bytes: number }>> = {}) {
  return async (asrRoot: string, id: string) => {
    const patch = overrides[id] ?? {}
    return {
      id,
      dir: join(asrRoot, 'models', id),
      present: patch.present ?? true,
      looksValid: patch.looksValid ?? true,
      bytes: patch.bytes ?? 200_000_000,
      hashOk: patch.hashOk === undefined ? true : patch.hashOk,
    }
  }
}

describe('平台那一环', () => {
  test('★ 七种有预编译包的平台都算支持（比 whisper 时代宽得多）', async () => {
    const supported: Array<[string, string]> = [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['linux', 'x64'],
      ['linux', 'arm64'],
      ['win32', 'x64'],
      ['win32', 'ia32'],
      ['win32', 'arm64'],
    ]
    for (const [platform, arch] of supported) {
      const capability = await probeVoiceCapability({
        asrRoot: FAKE_ROOT,
        platform,
        arch,
        probeNative: () => ALL_OK,
        modelStateOf: modelStates(),
      })
      assert.equal(capability.available, true, `${platform}-${arch} 应该支持`)
      assert.notEqual(capability.platformLabel, null)
    }
  })

  test('★ 没有预编译包的平台 ⇒ 说清是哪台机器、支持哪些（不是"语音不可用"）', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: FAKE_ROOT,
      platform: 'freebsd',
      arch: 'x64',
      probeNative: () => ALL_OK,
      modelStateOf: modelStates(),
    })
    assert.equal(capability.available, false)
    assert.match(capability.reason, /freebsd-x64/)
    assert.match(capability.reason, /macOS|Linux|Windows/)
    assert.equal(capability.platformLabel, null)
  })
})

describe('原生模块那两环', () => {
  test('★ 采集装不上 ⇒ 理由就是采集那一句（不是笼统的"不可用"）', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: FAKE_ROOT,
      platform: 'darwin',
      arch: 'arm64',
      probeNative: () => ({
        capture: { ok: false, detail: '装不上 decibri（没有这个平台的预编译版本）' },
        engine: { ok: true, detail: 'ok' },
      }),
      modelStateOf: modelStates(),
    })
    assert.equal(capability.available, false)
    assert.match(capability.reason, /decibri/)
  })

  test('★ 引擎装不上 ⇒ 理由就是引擎那一句（换了一台机器 / 重装依赖）', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: FAKE_ROOT,
      platform: 'darwin',
      arch: 'arm64',
      probeNative: () => ({
        capture: { ok: true, detail: 'ok' },
        engine: { ok: false, detail: '装不上 sherpa-onnx-node（版本不对？）' },
      }),
      modelStateOf: modelStates(),
    })
    assert.equal(capability.available, false)
    assert.match(capability.reason, /sherpa-onnx-node/)
  })
})

describe('模型包那几环', () => {
  test('★ 缺流式包 ⇒ 明说"还缺哪个"、多大、两个都要', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: FAKE_ROOT,
      platform: 'darwin',
      arch: 'arm64',
      probeNative: () => ALL_OK,
      modelStateOf: modelStates({ [STREAMING_MODEL_ID]: { present: false } }),
    })
    assert.equal(capability.available, false)
    assert.match(capability.reason, /还缺语音模型包/)
    assert.match(capability.reason, /流式/, '要点名是流式那个')
    assert.match(capability.reason, /两个都要/, '别让人以为下了一个就够')
    assert.match(capability.reason, /MiB/, '要说多大（下之前要知道要等多久）')
  })

  test('★ 缺离线包 ⇒ 报的是离线那个（两个包各自的状态要分开）', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: FAKE_ROOT,
      platform: 'darwin',
      arch: 'arm64',
      probeNative: () => ALL_OK,
      modelStateOf: modelStates({ [OFFLINE_MODEL_ID]: { present: false } }),
    })
    assert.equal(capability.available, false)
    assert.match(capability.reason, /离线/)
    const streaming = capability.models.find((m) => m.id === STREAMING_MODEL_ID)
    assert.equal(streaming?.present, true, '流式那个是好的，就该报好在')
  })

  test('★ 包在但不完整 ⇒ 说清目录与"删掉重下"（不是"不可用"）', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: '/Users/ling/.agentdeck/asr',
      platform: 'darwin',
      arch: 'arm64',
      probeNative: () => ALL_OK,
      modelStateOf: modelStates({ [STREAMING_MODEL_ID]: { looksValid: false } }),
    })
    assert.equal(capability.available, false)
    assert.match(capability.reason, /不完整/)
    assert.ok(
      capability.reason.includes(join('models', 'x-asr-480ms')),
      '要给出目录，人才能去看/删',
    )
    assert.match(capability.reason, /删掉/)
  })

  test('★ 词表哈希对不上 ⇒ 说"被改过或损坏"（这是最难查的一类）', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: '/Users/ling/.agentdeck/asr',
      platform: 'darwin',
      arch: 'arm64',
      probeNative: () => ALL_OK,
      modelStateOf: modelStates({ [OFFLINE_MODEL_ID]: { hashOk: false } }),
    })
    assert.equal(capability.available, false)
    assert.match(capability.reason, /哈希/)
  })

  test('★★ 全都好 ⇒ available，reason 是空串（界面只在非空时才显示提示）', async () => {
    const capability = await probeVoiceCapability({
      asrRoot: '/Users/ling/.agentdeck/asr',
      platform: 'darwin',
      arch: 'arm64',
      probeNative: () => ALL_OK,
      modelStateOf: modelStates(),
    })
    assert.equal(capability.available, true)
    assert.equal(capability.reason, '')
    assert.deepEqual(
      capability.models.map((m) => m.role),
      ['streaming', 'offline'],
    )
    assert.deepEqual(
      capability.models.map((m) => m.approxMb).length,
      ASR_MODELS.length,
    )
    assert.equal(capability.mic, 'unknown')
    assert.equal(capability.paths.models, join('/Users/ling/.agentdeck/asr', 'models'))
  })
})
