import { createRequire } from 'node:module'
import { join } from 'node:path'
import { modelsDirOf } from './paths.ts'
import { ASR_MODELS, modelState, type ModelState } from './models.ts'
import { probeSherpaModule } from './transcriber.ts'

/**
 * 能力探测：这个功能**在这台机器上到底能不能用**，以及不能用时是哪一环不对。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么值得单独一层
 * ══════════════════════════════════════════════════════════════════
 *
 * 语音这条链有几处会"静默地不成立"：平台没有预编译包、原生模块装不上、模型包还没
 * 下载、麦克风权限被拒。它们表现完全一样——**按钮点了没反应**——而修法完全不同
 * （换机器 / 重装依赖 / 点下载 / 去系统设置里勾）。所以界面不能只知道"可用/不可用"，
 * 必须知道**哪一环**，这才有了这一层。
 *
 * ★ 与 `environment.ts`（运行时预检）同一条路子：提前把话说清，比让人从"没有反应"
 *   往回猜便宜得多。
 *
 * ★ 换引擎之后**多了一环**：现在有两个模型包（流式出预览、离线出定稿），谁缺了都得
 *   说清是谁缺——不然使用者看到"语音不可用"，下了一个包之后还是不可用（缺的是另一个）。
 *
 * ⚠️ **探测不许有副作用**：这里绝不 `Microphone.open()`——那会在 macOS 上弹系统授权
 *   弹窗，而"我只是打开设置页看看"不该触发权限申请。麦克风的真实状态只能由使用者
 *   主动按「试录」那一下确定（那时才有 user gesture，弹窗也才是合理的）。
 */

/** 有预编译包的平台（sherpa-onx-node 的 optionalDependencies 覆盖这些）。 */
const SUPPORTED_PLATFORMS: Record<string, string> = {
  'darwin-arm64': 'macOS（Apple Silicon）',
  'darwin-x64': 'macOS（Intel）',
  'linux-x64': 'Linux（x64）',
  'linux-arm64': 'Linux（arm64）',
  'win32-x64': 'Windows（x64）',
  'win32-ia32': 'Windows（ia32）',
  'win32-arm64': 'Windows（arm64）',
}

export type MicState = 'unknown' | 'ok' | 'denied' | 'error'

/** 一个模型包在本机的状态（capability 与设置页共用这一份形状）。 */
export interface ModelPiece {
  id: string
  role: 'streaming' | 'offline'
  label: string
  /** 解包后的目录（诊断用：让人一眼看到文件该放哪儿）。 */
  dir: string
  present: boolean
  looksValid: boolean
  hashOk: boolean | null
  approxMb: number
}

export interface VoiceCapability {
  /** 整条链能不能用（平台 + 原生模块 + 两个模型包都在）。 */
  available: boolean
  /** 给人看的一句话结论；`available` 时为空串。 */
  reason: string
  platform: string
  arch: string
  platformLabel: string | null
  native: {
    /** 采集（decibri）。 */
    capture: { ok: boolean; detail: string }
    /** 识别引擎（sherpa-onx-node）。 */
    engine: { ok: boolean; detail: string }
  }
  /** 两个包（流式 / 离线）各自的状态。 */
  models: ModelPiece[]
  /**
   * 麦克风状态。**永远是 `unknown`**，直到使用者按过「试录」——
   * 理由见上面那段（探测不许弹权限窗）。字段留着是因为界面要能显示"上次试录失败"。
   */
  mic: MicState
  /** 目录（诊断用：让人一眼看到模型该放哪儿）。 */
  paths: { asrRoot: string; models: string }
}

export interface CapabilityDeps {
  asrRoot: string
  /** 注入平台 / 架构（测试要在 macOS 上判 Windows 那条分支，反之亦然）。 */
  platform?: string
  arch?: string
  /** 注入原生模块探测（测试不加载真模块）。 */
  probeNative?: () => {
    capture: { ok: boolean; detail: string }
    engine: { ok: boolean; detail: string }
  }
  /** 注入模型状态（测试不落盘）。 */
  modelStateOf?: (asrRoot: string, id: string) => Promise<ModelState | null>
}

/** decibri 的加载探测（缓存，与引擎那边同一个理由：失败重试没有意义）。 */
let cachedCapture: { ok: boolean; detail: string } | null = null

export function probeCaptureModule(): { ok: boolean; detail: string } {
  if (cachedCapture !== null) return cachedCapture
  try {
    const require = createRequire(import.meta.url)
    const mod = require('decibri') as { Microphone?: unknown }
    cachedCapture =
      mod.Microphone === undefined
        ? { ok: false, detail: 'decibri 装上了但没有 Microphone 导出（版本不对？）' }
        : { ok: true, detail: 'ok' }
  } catch (err) {
    cachedCapture = {
      ok: false,
      detail:
        `装不上 decibri（${err instanceof Error ? err.message : String(err)}）。` +
        `它只提供 macOS / Windows / Linux 的预编译版本。`,
    }
  }
  return cachedCapture
}

export async function probeVoiceCapability(deps: CapabilityDeps): Promise<VoiceCapability> {
  const platform = deps.platform ?? process.platform
  const arch = deps.arch ?? process.arch
  const key = `${platform}-${arch}`
  const platformLabel = SUPPORTED_PLATFORMS[key] ?? null

  const native =
    deps.probeNative === undefined
      ? { capture: probeCaptureModule(), engine: probeSherpaModule() }
      : deps.probeNative()

  const models: ModelPiece[] = []
  for (const spec of ASR_MODELS) {
    const state =
      deps.modelStateOf !== undefined
        ? await deps.modelStateOf(deps.asrRoot, spec.id)
        : await modelState(deps.asrRoot, spec)
    models.push({
      id: spec.id,
      role: spec.role,
      label: spec.label,
      dir: state?.dir ?? join(modelsDirOf(deps.asrRoot), spec.id),
      present: state?.present ?? false,
      looksValid: state?.looksValid ?? false,
      hashOk: state?.hashOk ?? null,
      approxMb: spec.approxMb,
    })
  }

  // 逐环检查，第一个不成立的那一环就是 reason——只说一个，因为修法只有一条
  let reason = ''
  if (platformLabel === null) {
    reason =
      `这台机器（${key}）没有离线语音引擎的预编译包。` +
      `目前支持 macOS（Apple Silicon / Intel）、Linux（x64 / arm64）与 Windows（x64 / arm64 / ia32）。`
  } else if (!native.capture.ok) {
    reason = native.capture.detail
  } else if (!native.engine.ok) {
    reason = native.engine.detail
  } else {
    for (const piece of models) {
      if (!piece.present) {
        reason =
          `还缺语音模型包（${piece.label}，约 ${piece.approxMb} MiB）——` +
          `首次使用需要下载一次，之后全程离线。流式包出预览、离线包出定稿，两个都要。`
        break
      }
      if (!piece.looksValid) {
        reason = `模型包不完整（${piece.dir}）：它可能解到一半、或者某个文件坏了。删掉这个目录重新下载即可。`
        break
      }
      if (piece.hashOk === false) {
        reason = `模型包的词表哈希与记录不一致（${piece.dir}）：文件被改过或损坏，删掉这个目录重新下载即可。`
        break
      }
    }
  }

  return {
    available: reason === '',
    reason,
    platform,
    arch,
    platformLabel,
    native,
    models,
    mic: 'unknown',
    paths: { asrRoot: deps.asrRoot, models: modelsDirOf(deps.asrRoot) },
  }
}
