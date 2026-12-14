import { writable } from 'svelte/store'
import { api, readApi } from './api.ts'
import { errorMessage, type CommandResult } from './command.ts'

/**
 * 语音能力的**共享状态**（分批第 284 批）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要这一层：一个真实的、让人困惑的报错
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者报的："small 提示已经下载好了吗，录制的时候还是提示『还没有语音模型 small』，
 * 重新刷新后正常。"
 *
 * 根因是**两处各自缓存**：
 *   · 「语音输入」设置里下载完模型之后，**它自己**重新查了一次能力（所以那里显示"可以用"）；
 *   · 而输入条上那颗麦克风按钮**只在页面挂载时**查过一次，之后一直用那份旧结论
 *     ⇒ 点下去还在说"还没有语音模型"，直到整页刷新。
 *
 * 两处各自持有一份判断，就必然会出现"一边说好、一边说没有"。
 * 所以收成一份 store：谁查到了（或谁让它变了，比如下载完成）都写这里，两边都读它。
 *
 * ★ 另一条同样重要：**点的时候再查一次**（见 `VoiceButton.start()`）。能力是会变的
 *   （刚下完模型、刚删了文件、刚插了麦克风），而"点一下"正是最该拿最新事实的时刻。
 */

/**
 * 一个**模型包**在本机的状态。
 *
 * ⚠️ 换引擎之后这不再是"一个模型文件"：transducer 要 encoder + decoder + joiner +
 *   tokens.txt 四件套，上游发的是 `.tar.bz2`，解开落在 `dir` 里。而且**有两个包**
 *   （流式出预览、离线出定稿）——谁缺了都得说清是谁缺，不然人下一个包之后还是不可用。
 */
export interface VoiceModelState {
  id: string
  role: 'streaming' | 'offline'
  label: string
  /** 解包目录（诊断用：模型文件该放哪儿）。 */
  dir: string
  present: boolean
  looksValid: boolean
  hashOk: boolean | null
  approxMb: number
}

export interface VoiceCapabilityView {
  available: boolean
  reason: string
  platformLabel: string | null
  /** 两个包，顺序固定：先流式（出预览）再离线（出定稿）。 */
  models: VoiceModelState[]
  native: {
    capture: { ok: boolean; detail: string }
    engine: { ok: boolean; detail: string }
  }
  mic: 'unknown' | 'ok' | 'denied' | 'error'
  paths: { asrRoot: string; models: string }
}

export interface VoiceSettings {
  sensitivity: 'stable' | 'normal' | 'quick'
  denoise: boolean
  outputMode: 'input' | 'via-skill'
}

export interface VoiceModelSpec {
  id: string
  role: 'streaming' | 'offline'
  label: string
  dir: string
  approxMb: number
  note: string
  present: boolean
  bytes: number
}

export interface VoiceModelEnsureItem {
  modelId: string
  bytes: number
  downloaded: boolean
  source?: string
}

export interface VoiceSessionSnapshot {
  id: string
  state: 'recording' | 'transcribing' | 'done' | 'failed' | 'cancelled'
  elapsedMs: number
  level: number
  phase: 'waiting-speech' | 'speaking' | null
  text?: string
  partial?: string
  endedBy?: string
  truncated?: boolean
  error?: string
}

/** 最近一次查到的能力（null = 还没查过）。 */
export const voiceCapability = writable<VoiceCapabilityView | null>(null)

/** 正在查（防连点重复请求；也让界面能区分"还没查"与"在查"）。 */
let inflight: Promise<VoiceCapabilityView | null> | null = null

/**
 * 重新查一次能力并写进 store。
 *
 * ⚠️ 失败时**不**把 store 清成 null：保留上一次的结论，比让界面忽然变"不知道"更有用
 *   （真要用的时候 `VoiceButton.start()` 会再查一次，那一次失败会带出具体原因）。
 */
export async function refreshVoiceCapability(): Promise<VoiceCapabilityView | null> {
  if (inflight !== null) return inflight
  inflight = (async () => {
    try {
      const cap = await readApi<VoiceCapabilityView>('/api/voice/capability')
      voiceCapability.set(cap)
      return cap
    } catch {
      return null
    } finally {
      inflight = null
    }
  })()
  return inflight
}

export function loadVoiceSettings(): Promise<VoiceSettings> {
  return readApi<VoiceSettings>('/api/voice/settings')
}

export async function loadVoiceModels(): Promise<VoiceModelSpec[]> {
  return (await readApi<{ models: VoiceModelSpec[] }>('/api/voice/models')).models
}

export async function saveVoiceSettings(settings: VoiceSettings): Promise<VoiceSettings> {
  return api<VoiceSettings>('/api/voice/settings', {
    method: 'PATCH',
    body: JSON.stringify(settings),
  })
}

export async function ensureVoiceModels(): Promise<
  CommandResult<{ models: VoiceModelEnsureItem[] }>
> {
  let result: { models: VoiceModelEnsureItem[] }
  try {
    result = await api<{ models: VoiceModelEnsureItem[] }>('/api/voice/models/ensure', {
      method: 'POST',
      body: JSON.stringify({}),
    })
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
  const capability = await refreshVoiceCapability()
  return {
    ok: true,
    value: result,
    warning: capability === null ? '语音能力刷新失败' : null,
  }
}

export function startVoiceSession(): Promise<VoiceSessionSnapshot> {
  return api<VoiceSessionSnapshot>('/api/voice/sessions', { method: 'POST' })
}

export async function stopVoiceSession(id: string): Promise<void> {
  await api(`/api/voice/sessions/${encodeURIComponent(id)}/stop`, { method: 'POST' })
}

export async function cancelVoiceSession(id: string): Promise<void> {
  await api(`/api/voice/sessions/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
}

export function readVoiceSession(id: string): Promise<VoiceSessionSnapshot> {
  return readApi<VoiceSessionSnapshot>(`/api/voice/sessions/${encodeURIComponent(id)}`)
}
