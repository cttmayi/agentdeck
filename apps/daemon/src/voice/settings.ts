import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from './paths.ts'

/**
 * 语音的**选项**（"怎么录、怎么出"）——词表/替换规则那一层已经整层退场了。
 *
 * ══════════════════════════════════════════════════════════════════
 * 换引擎之后，这份设置里**少了三样东西**（别再加回来）
 * ══════════════════════════════════════════════════════════════════
 *
 * · `model`：目录里现在固定是"流式一档 + 离线一档"的搭配（见 `models.ts`），选一个
 *   会让另一半没有着落；而旧目录"选了一个没下载的档"正是麦克风按钮变灰那个真缺陷的
 *   来源——这一类缺陷从此不存在。
 * · `language`：X-ASR 是 zh-en 联合模型，中英混说由它自己处理，没有语言开关可给。
 *   留一个不起作用的档位让人调，只会让人以为调了有用。
 * · `useContextTerms`：它当年是往 `initialPrompt` 里塞词的开关。引擎不再接受提示词
 *   （热词那条路也实测不通），这个开关后面没有任何东西了。
 * · 词表 / 替换规则（`vocab.json` 那一层）：确定性替换实测帮不上忙（引擎认错的形态
 *   换一套写法照样认错，而它又不能提高听辨），使用者决定"都不要了"⇒ 整层退场。
 *
 * ⚠️ 这份设置是**全局**的（口述是个人习惯，不跟 workspace 走）。
 *   将来真需要按 workspace 分开时，再在这份之上加一层覆盖（那时才加，不预留）。
 */

export type VoiceSensitivity = 'stable' | 'normal' | 'quick'
export type VoiceOutputMode = 'input' | 'via-skill'

export interface VoiceSettings {
  version: number
  sensitivity: VoiceSensitivity
  /** 是否开 denoise（decibri 的 fastenhancer）。默认关：它会削掉轻声。 */
  denoise: boolean
  outputMode: VoiceOutputMode
}

export const DEFAULT_SETTINGS: VoiceSettings = {
  version: 1,
  sensitivity: 'normal',
  denoise: false,
  outputMode: 'input',
}

/**
 * 灵敏度 → (Silero 阈值, 静音判定的 holdoff 毫秒)。
 *
 * ★ 为什么两件事绑在一起：它们是同一个旋钮的两面。"稳"= 不容易被噪声打断（阈值高、
 *   holdoff 长），代价是"我说完它还要等一会儿才定稿"；"快"= 反应快，代价是句中的停顿
 *   可能被当成句尾（说完"我、我觉…"就被切了）。让使用者只调一个档，比让他调两个
 *   互相影响的数字现实。
 *
 * ★ 换引擎之后 holdoff 的**语义变重了**：它不但是"什么时候结束录音"，还是"什么时候
 *   把这一句送去定稿"。所以三档的数值保持原来的量级是有意义的——它现在直接决定
 *   "一句话被切在哪"。
 */
export const SENSITIVITY: Record<VoiceSensitivity, { threshold: number; holdoffMs: number }> = {
  stable: { threshold: 0.6, holdoffMs: 1200 },
  normal: { threshold: 0.5, holdoffMs: 800 },
  quick: { threshold: 0.4, holdoffMs: 500 },
}

export function settingsPathOf(asrRoot: string): string {
  return join(asrRoot, 'settings.json')
}

const SENSITIVITIES: readonly VoiceSensitivity[] = ['stable', 'normal', 'quick']
const OUTPUT_MODES: readonly VoiceOutputMode[] = ['input', 'via-skill']

/**
 * 收拾一份设置：认不出来的字段一律回默认值（**不报错**）。
 *
 * ⚠️ 与词表不同：设置坏了没有"保留部分"的价值，所以这里按字段退默认，并且**只在
 *   完全读不出来时**才当空。界面上永远有一个能用的值，好过一进设置页就红。
 */
export function normalizeSettings(raw: unknown): VoiceSettings {
  const obj = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const sensitivity = SENSITIVITIES.includes(obj['sensitivity'] as VoiceSensitivity)
    ? (obj['sensitivity'] as VoiceSensitivity)
    : DEFAULT_SETTINGS.sensitivity
  const outputMode = OUTPUT_MODES.includes(obj['outputMode'] as VoiceOutputMode)
    ? (obj['outputMode'] as VoiceOutputMode)
    : DEFAULT_SETTINGS.outputMode
  return {
    version: 1,
    sensitivity,
    denoise: obj['denoise'] === true,
    outputMode,
  }
}

export async function readSettings(asrRoot: string): Promise<VoiceSettings> {
  const raw = await readJsonFile(settingsPathOf(asrRoot))
  return normalizeSettings(raw)
}

export async function writeSettings(asrRoot: string, input: unknown): Promise<VoiceSettings> {
  const normalized = normalizeSettings(input)
  await writeJsonFile(settingsPathOf(asrRoot), normalized)
  return normalized
}
