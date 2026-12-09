/**
 * **配色预设**（D495）：经典 / 收敛 / 暖灰 / 靛蓝。
 *
 * ══════════════════════════════════════════════════════════════════
 * 与「主题（亮/暗）」是两个维度
 * ══════════════════════════════════════════════════════════════════
 *
 * 主题回答"亮还是暗"，配色回答"这一套颜色长什么样"。两者正交：每个预设都有亮/暗两份
 * 令牌（`app.css` 里 `:root[data-palette='x']` 与 `:root[data-palette='x'][data-theme='dark']`）。
 *
 * 生效方式与主题完全一样：属性落在 `<html>` 上（`data-palette`），换配色只是换一层变量，
 * **组件一个都不用动**——这也是为什么它能进设置页：代价只有那几个令牌值。
 *
 * ⚠️ **首帧防闪**：配色也存在 localStorage 里，而 CSS 在 JS 跑起来之前就在画。
 *    `apps/web/index.html` 里那段同步 inline script 会把 `data-theme` 与 `data-palette`
 *    一起定好（判定逻辑与这里一致），否则每次刷新都会"先经典、再变暖灰"闪一下。
 *
 * ⚠️ 默认是 **`classic`（现在这一套）**：配色是显示偏好，不该借一次更新悄悄换掉
 *    所有人的界面。想换默认是产品决定，不是偏好的事。
 */
import { writable } from 'svelte/store'

export type PalettePref = 'classic' | 'converge' | 'warm' | 'indigo'

const STORAGE_KEY = 'ah.palette'

/** 认得的取值（顺序就是设置页里的顺序：从"现在这套"到"最有个性"）。 */
export const PALETTE_IDS: readonly PalettePref[] = ['classic', 'converge', 'warm', 'indigo']

/**
 * 把任意字符串收敛成一个合法预设。纯函数（有测试）：不认识的旧值一律回 `classic`——
 * **不许**因为配置里多了个陌生的名字就悄悄换成别的配色（那会让人以为设置没生效）。
 */
export function normalizePalette(value: string | null): PalettePref {
  return PALETTE_IDS.includes(value as PalettePref) ? (value as PalettePref) : 'classic'
}

function readStored(): PalettePref {
  if (typeof localStorage === 'undefined') return 'classic'
  try {
    return normalizePalette(localStorage.getItem(STORAGE_KEY))
  } catch {
    return 'classic'
  }
}

function apply(palette: PalettePref): void {
  if (typeof document === 'undefined') return
  // `classic` 就是 `:root` 本身，不挂属性（挂一个空值也能工作，但"没有属性 = 默认"更好读）
  if (palette === 'classic') delete document.documentElement.dataset.palette
  else document.documentElement.dataset.palette = palette
}

/** 用户偏好（持久化）。 */
export const palettePref = writable<PalettePref>(readStored())

palettePref.subscribe(apply)

/** 设偏好并持久化。 */
export function setPalettePref(palette: PalettePref): void {
  palettePref.set(palette)
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, palette)
  } catch {
    // 隐私模式等写不进去：本次会话内仍然生效，只是不记住
  }
}
