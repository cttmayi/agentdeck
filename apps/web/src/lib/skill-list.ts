import { api } from './api.ts'

/**
 * 「本地安装清单」（`GET /api/skills/install-list`）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它取的是**安装方法**，不是内容
 * ══════════════════════════════════════════════════════════════════
 *
 * 与远端目录（`remote-store.ts`）不同：那边取回来的是**已经抓好的内容**，这边取
 * 回来的是**怎么装**——每条一个 GitHub 链接或本地路径。真正装的时候还是走
 * 「路径 / GitHub」那条老路（`installFromPathOrUrl`），由 daemon 现去取。
 *
 * ★ 所以这条路的三个前提都不需要：**不用远端起起来、不用同步工具、不用登录**。
 *   清单是**数据**：仓库根 `data/catalog/skills.json`（D460 起与主程序分离，daemon 运行时从 GitHub 取）。
 *
 * ⚠️ 这里**不写中文**（D39）：`name` / `summary` / `needs` 是清单作者写的原文，
 *    原样显示；界面自己那几句话用 `skills.*` 词条，由组件按当前语言渲染。
 */

/** 一条来源的两种形态，形状直接对上 `installFromPathOrUrl` 的入参。 */
export type SkillListSourceKind = 'url' | 'path'

export interface SkillListSource {
  kind: SkillListSourceKind
  value: string
}

/**
 * ★ v2：这条清单条目是什么——技能走技能安装，智能体走实体包安装。
 *
 * 两种装法不同（`POST /api/skills/install` vs `POST /api/agents/install`），
 * 界面按它分两段列出、点安装时各走各的接口。
 */
export type SkillListEntryKind = 'skill' | 'skill-pack' | 'agent'

/**
 * 一条清单条目。
 *
 * ⚠️ 这里**只声明界面真的用到的字段**（与 `api.ts` 里其它接口形状同一规矩）：
 *    清单里还有 `origin`，界面这一版不显示它，所以不声明。
 */
export interface SkillListEntry {
  /**
   * 名字。技能 = 由取包规则算出（与 daemon 装的时候**逐字相同**）；智能体 =
   * 清单声明的 name（装的时候与包里的 agent.json.name 对账，见 agent-package.ts）。
   * 两种都拿它判断"装没装过"。
   *
   * ★ 技能那条它**不在清单里**：清单声明 name 会与安装时重算出来的不一致，那样
   *   界面会拿错 name 去比，把一条已装的技能显示成「安装」。所以它只由 daemon 算。
   */
  name: string
  kind: SkillListEntryKind
  /** 技能包的稳定 ID；只有 kind=skill-pack 时有值。 */
  packId?: string | null
  summary: string
  /**
   * ★ v2：实体目录在清单里的写法（如 `skills/meeting-notes`）；url/path 条目为 null。
   * 有它时界面「来源」列显示这个而不是推导出来的长地址——"实体就在清单同仓"是这条路的重点。
   */
  entityPath: string | null
  /**
   * 分组用的**机器值**（英文 id，如 `software` / `docs`），**可以多个**。
   *
   * ★ 界面按它把清单分成可折叠的几组。**显示名不在这里**——它是词表里的
   *   `skills.cat*`（D39：机器值一个字都不翻，翻译只加在为它配的标签上）；
   *   认不出的 id（清单比界面新）排到最后并原样显示那个 id。
   *   daemon 侧保证至少一个（缺省 `['other']`，见 `skill-list.ts` 的 `categoriesOf`）。
   *
   * ★★ D456：从 `category: string` 升级成数组——一个技能属于多个组是**事实**
   *   （`pptx` 既是 Office 格式、又是"拿来讲的产物"）。界面把同一条列进多个组，
   *   并在条目上标出"也属于哪些组"，免得看成"要装两份"。
   */
  categories: string[]
  /** 装之前还得自己准备什么（如某个 API key）；没有就是 null。 */
  needs: string | null
  source: SkillListSource
}

/** 清单里**明确没列出来**的条目及原因（缺 url/path、主机不在白名单……）。 */
export interface SkillListSkipped {
  path: string
  reason: string
}

export interface SkillListResult {
  entries: SkillListEntry[]
  /**
   * 坏条目及原因。
   *
   * ★ 它**不**让整份清单不可用：一条手滑不该拖垮整张表。但也不能不说——静默跳过
   *   正是这类功能最容易让人困惑的地方（"我清单里明明写了 12 条，怎么只有 11 条"）。
   */
  skipped: SkillListSkipped[]
}

/**
 * 取安装清单。清单**本身**取不到（网络 / 格式 / 地址不对）时 daemon 返回非 2xx，`api()` 会抛出。
 *
 * ★★ D460：清单默认来自**本仓库 GitHub 上的那份数据文件**，所以这里有两条规矩：
 *   · `refresh: false`（缺省）—— daemon 给进程内缓存，一个 daemon 只取一次；
 *   · `refresh: true` —— 使用者点了表头那颗「刷新」才重取（会真的走一次网络）。
 */
export function fetchSkillList(options: { refresh?: boolean } = {}): Promise<SkillListResult> {
  const qs = options.refresh === true ? '?refresh=1' : ''
  return api<SkillListResult>(`/api/skills/install-list${qs}`)
}
