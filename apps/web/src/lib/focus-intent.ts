import { get, writable } from 'svelte/store'

/**
 * **一次性意图：切到某一页，并选中 / 展开那一条**（2026-11，D330）。
 *
 * 单独一份而不是塞在 `view.ts` 里的唯一理由：`view.ts` 一被 import 就读 `location.hash`
 * （它管路由），而这一格是**纯状态**——独立出来才测得了（`focus-intent.test.ts`）。
 * 也因为它不属于路由：它不是"我在哪一页"，而是"下一步要去哪一页的哪一条"。
 *
 * 四个地方需要同一件事，从前是各自写一份几乎相同的 store：
 *
 *   · 编排页：从内建智能体编辑页返回（D237）——"回到我刚在配的那条编排"；
 *   · 智能体页：聊天里「生成智能体」落库后（D256）——"选中刚生成的那条"；
 *   · 技能页：聊天里「收进技能库」落库后（D324）——"展开刚入库的那一行"。
 *   · 安装页：从安装页去登录再回来——"继续看刚才的远端目录"。
 *
 * 这些地方都是 `writable<string | null>` + 一段"读一次就清"。为什么收成一份：那句话
 * **漏一句 `.set(null)` 就会变成持久设置**（下次手点进那一页还会被它抢走选中态），
 * 而这种缺陷没有任何测试会替你发现——所以"读一次就清"只该有一处实现。
 *
 * ⚠️ 为什么不用地址（`#/agents?select=…`）：本应用刻意不做 query 路由，且这**不是状态**
 *   而是"下一步要做什么"；用完即弃的东西写进地址反而会让"分享链接"带上别人的意图。
 * ⚠️ 与平台管理者入口意图的区别：那个说的是"进聊天页并指定设计目标"，这个说的是
 *    "落到某一页时定位到哪一条记录或页签"。两者都一次性，
 *   但**消费方不同**（聊天页 vs 列表页与安装页），所以不并成一个。
 */
export type FocusPage = 'agents' | 'workflows' | 'skills' | 'triggers' | 'install' | 'settings'

/** 那一份意图（一格就够：人一次只从一处跳过来）。 */
export const focusIntent = writable<FocusIntent | null>(null)

/** 意图的形状：哪一页 + 哪一条。 */
export interface FocusIntent {
  page: FocusPage
  id: string
}

/** 写意图：入库/返回之后调它，**再**改 hash（`syncRoute` 会重算地址，先置后跳）。 */
export function setFocusIntent(page: FocusPage, id: string): void {
  focusIntent.set({ page, id })
}

/**
 * 读并清。
 *
 * ⚠️ **只在"这一页"匹配时才清**：页 A 先挂载、读一次，若把页 B 的意图一起清掉，
 *   B 的"选中那一条"就静默丢了；而留在自己这格里的过期意图最多让"下次进那一页时多选
 *   一条已存在的记录"，两害相比后者可恢复。
 */
export function takeFocusIntent(page: FocusPage): string | null {
  const cur = get(focusIntent)
  if (cur === null || cur.page !== page) return null
  focusIntent.set(null)
  return cur.id
}

/**
 * 清空（只有测试与"退出登录"这类全局重置会用到——业务代码千万不要"顺手清一下"，
 * 那等于把人刚点出来的定位悄悄丢掉）。
 */
export function resetFocusIntent(): void {
  focusIntent.set(null)
}
