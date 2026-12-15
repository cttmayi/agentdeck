/**
 * 斜杠命令的**界面侧纯逻辑**：认句首、弹提示、插入。
 *
 * ⚠️ `apps/web` 没有组件级测试（Svelte 组件在 node 里渲不出来），所以判断全在这里，
 *    由 `node --test` 钉住；`.svelte` 里只留渲染与接线（与 `lib/chat.ts` 同一口径）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么前端也要认一遍"句首 + 整词"，明明 daemon 那边已经认了
 * ══════════════════════════════════════════════════════════════════
 *
 * 两处判的不是同一件事：
 *   · **这里**判"要不要弹提示、按 Enter 是选中还是发送"——这是界面行为，必须在本地
 *     立刻响应（转一圈网络再决定弹不弹，人已经打完字了）；
 *   · **daemon**判"这句话到底怎么展开"——那才是唯一真相。
 *
 * 所以这里的判据必须比 daemon 那边**更保守**（宁可少弹一次，也不要弹出来却展开不了）：
 * 命令清单也是 daemon 给的（`GET /api/slash`），前端**不硬编码任何命令名**——
 * 加一条命令只改 daemon 一个目录，界面一个字都不用动。
 */

/** `GET /api/slash` 的一项。 */
export type SlashCommandInfo = {
  name: string
  /** 一行用法（如 `/kb [后缀]`）：它回答"要不要带参数"。 */
  usage: string
  /**
   * ★★ D513：这一项是**内置命令**还是**技能**。
   * 技能命令（`/poteto-mode …`）= 点名按那条技能办事，名字来自执行者自己带的技能。
   */
  kind?: 'builtin' | 'skill'
  /** 技能的用途说明（菜单里当 `title`，让人分得清 60 条名字）。 */
  description?: string
}

export function normalizeSlashPrefix(text: string): string {
  return text.startsWith('、') ? `/${text.slice(1)}` : text
}

/**
 * 输入框里**正在敲的那个命令词**（不含斜杠）。不是这个状态就返回 `null`。
 *
 * 判据三条，缺一条就会在不该弹的时候弹：
 *   ① 句首是 `/`（前面允许空白，粘贴过来常常带着）；
 *   ② 这个词里**还没有空白**——一旦打了空格就开始敲参数了，弹层该收起来
 *      （否则它正好盖在你要打字的地方）；
 *   ③ 只有一行：换行之后那句话不是命令的一部分。
 */
export function slashQuery(text: string): string | null {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('/')) return null
  const rest = trimmed.slice(1)
  if (rest.includes('\n') || /\s/.test(rest)) return null
  return rest.toLowerCase()
}

/**
 * 该弹的那几项（按名字前缀过滤）。
 *
 * `/` 本身（query 为空串）⇒ 全部列出：人刚敲下斜杠，就是想看看有什么命令。
 * 一条都不匹配 ⇒ 返回空数组，界面这时**什么都不画**（不写"没有匹配"这种话）。
 */
export function slashSuggestions(
  text: string,
  commands: readonly SlashCommandInfo[],
): SlashCommandInfo[] {
  const query = slashQuery(text)
  if (query === null) return []
  return commands.filter((c) => c.name.toLowerCase().startsWith(query))
}

/**
 * 这个词**已经完整等于一条命令**（`/kb`）。
 *
 * 这时弹层必须收起、Enter 必须回到"发送"——否则敲完 `/kb` 按回车会先插入一个
 * 空格、还要再按一次，白白多一下。
 */
export function slashWordComplete(
  text: string,
  commands: readonly SlashCommandInfo[],
): boolean {
  const query = slashQuery(text)
  if (query === null) return false
  return commands.some((c) => c.name.toLowerCase() === query)
}

/**
 * 选中一条之后的样子：把句首那个词换成 `/name `——**带一个空格**。
 *
 * 带空格是为了"选完就能接着打参数"（`/kb md,txt` 里那个空格总不能让人自己补）。
 * 只替换句首那个词：后面若已经写了东西（正常走不到这里，因为那时 query 已经不是
 * 纯词了），把它接回去而不是丢掉——丢字是这仓库最不能接受的一种错。
 */
export function insertSlashCommand(text: string, name: string): string {
  const lead = text.slice(0, text.length - text.trimStart().length)
  const trimmed = text.trimStart()
  const tail = trimmed.slice(1).replace(/^[^\s]*/, '').replace(/^\s+/, '')
  const head = `${lead}/${name} `
  return tail === '' ? head : `${head}${tail}`
}
