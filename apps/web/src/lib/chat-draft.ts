/**
 * **每个对话各自的输入草稿**（D493）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有它（使用者："输入框是每个对话共享的，这样不合理，我没有办法切换了"）
 * ══════════════════════════════════════════════════════════════════
 *
 * 聊天页的输入框原来是**整页一个 `let input`**，而 `select()` 切对话时清了别的状态、
 * 唯独没清它。后果两条，第二条是**正确性问题**：
 *
 *   ① 在 A 里打了一半，切到 B，那半句话还在框里——看起来像"没切换成功"；
 *   ② 在 A 打的字，在 B 里按回车就**发给了 B**，而界面上没有任何东西提示
 *      "这是 A 的草稿"。
 *
 * 所以草稿按**对话**分开存：切走时存、切回来时取回。起草态（还没建的对话）用固定键
 * `new`——这样"新建对话写到一半去看看旧对话、回来还在"，与已建对话同一套语义。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三条纪律
 * ══════════════════════════════════════════════════════════════════
 *
 *   · **空串 = 没有草稿**：写空就是删键（否则 localStorage 会攒一堆空条目）；
 *   · **存不上不影响用**：隐私模式、配额满、被禁用——一律吞掉（照 `pane-resize.ts`
 *     那条成例：这是"下次还能接着打"的舒适功能，不该让打字本身失败）；
 *   · **注入 storage**：测试用假的（`lib` 层的模块在 node 里没有 `localStorage`）。
 */

/** 起草态（还没建的对话）用的键。 */
export const DRAFT_NEW = 'new'

const PREFIX = 'agentdeck.chat.draft.'

/** 只用到这两个方法——注入假 storage 时不用实现整个 Storage。 */
export interface DraftStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

/** 浏览器里的真 storage；拿不到（无 DOM / 被禁用）就是 `null`。 */
export function defaultDraftStorage(): DraftStorage | null {
  try {
    const candidate = globalThis.localStorage
    if (candidate === undefined || candidate === null) return null
    return candidate
  } catch {
    // 某些沙箱里**读** localStorage 本身就会抛（安全策略），一样当作没有
    return null
  }
}

function keyOf(owner: string): string {
  return `${PREFIX}${owner}`
}

/** 读出某个对话（或起草态）的草稿；没有就是空串。 */
export function readDraft(owner: string, storage: DraftStorage | null = defaultDraftStorage()): string {
  if (storage === null || owner === '') return ''
  try {
    return storage.getItem(keyOf(owner)) ?? ''
  } catch {
    return ''
  }
}

/**
 * 存草稿。**空串等于删键**——"没有草稿"只有一种表示，省得下游还要判两遍。
 */
export function writeDraft(
  owner: string,
  text: string,
  storage: DraftStorage | null = defaultDraftStorage(),
): void {
  if (storage === null || owner === '') return
  try {
    if (text === '') storage.removeItem(keyOf(owner))
    else storage.setItem(keyOf(owner), text)
  } catch {
    // 配额满 / 隐私模式：忽略（存不上只影响"下次还在"，不影响这一次打字）
  }
}

/** 删掉某个对话的草稿（发送成功、对话被删时用）。 */
export function clearDraft(
  owner: string,
  storage: DraftStorage | null = defaultDraftStorage(),
): void {
  writeDraft(owner, '', storage)
}
