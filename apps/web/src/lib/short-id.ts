/**
 * **给人念的短 id**（D289）——使用者："是否可以在每个聊天和任务显示一个 ID，后面我可以比较
 * 简单的描述给你，让你分析某个聊天来改善某些内容"。
 *
 * 为什么取**后 8 位**而不是前几位：
 *   · id 是 ULID（前 10 位是**时间前缀**）⇒ 同一秒里批量建出来的两个东西前缀会一样，
 *     取前几位会撞（"任务 A1B2 和 A1B2"），而"短 id 相撞"比"没 id"更糟；
 *   · 后 8 位是**随机部分**，撞的概率忽略不计；
 *   · 这 8 位在磁盘上能**直接 grep**（`db/workspaces/<ws>/collections/*.jsonl` 里就那几个
 *     字符），所以"你说一个短 id、我去把它挖出来"这条路不需要任何映射表。
 *
 * ⚠️ 截断只影响**显示**：`title` 与"点击复制"给的始终是**完整 id**，要用它调接口时不会错。
 */

/** 短 id 的长度（后 8 位）。 */
export const SHORT_ID_LEN = 8

/**
 * 这个实体的短 id（后 8 位）。
 *
 * 太短的 id（不是 ULID 的夹具 / 手造数据）原样返回——截断一个本来就很短的串只会让它
 * 变得不可读，而"短到能看见全部"本来就不需要截。
 */
export function shortId(id: string): string {
  if (id.length <= SHORT_ID_LEN) return id
  return id.slice(-SHORT_ID_LEN)
}

/** 界面上显示的那一格（带 `#` 前缀，与 `#/route` 的写法区分得开：它是 id，不是地址）。 */
export function shortIdLabel(id: string): string {
  return `#${shortId(id)}`
}
