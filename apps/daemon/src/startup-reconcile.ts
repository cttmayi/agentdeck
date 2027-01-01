/**
 * **启动对账**（2026-11，D149）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有这一个函数
 * ══════════════════════════════════════════════════════════════════
 *
 * 到这一版，`startDaemon()` 里排着**八段**"每次启动都要做一次"的事：记忆默认值迁移、
 * 内置成员对账、起草者的技能挂载、生成者平台技能（迁移 + 播种）、编排生成者平台技能
 * 播种、老字段清理、`owner`/`entries` 写回、老编排引用扫描。
 *
 * 它们原来散在两百行里，而**顺序**这件事只写在注释里：
 *
 *   · `owner`/`entries` 写回必须排在老字段清理**之后**（反了会让清理"没东西可清"，
 *     日志里那句"清了谁"随之消失——`agent-legacy-cleanup.test.ts` 当场抓过这次）；
 *   · 技能挂载 / 平台技能播种必须排在**内置成员对账之后**（成员还不存在，挂给谁）；
 *   · 编排引用扫描必须排在 `owner`/`entries` 写回**之后**（它读的就是那两份数据）。
 *
 * 顺序写在注释里 = 下一个人搬家时看不见。现在顺序是**数据**（`RECONCILE_PLAN`），
 * 有判据、也有运行时自检：跑的时候如果某个步骤的依赖还没跑过，直接抛——宁可启动就
 * 炸，也不要安静地跑出一个半对账的状态。
 *
 * ══════════════════════════════════════════════════════════════════
 * 边界：这里只做"补"、"报"与已退役内置岗位的清理
 * ══════════════════════════════════════════════════════════════════
 *
 * 每一步的幂等性由它自己的模块保证（那几处各有测试）。这个函数只负责
 * **按声明的顺序调用它们，并把结果说给人听**——它自己一行数据都不写。
 *
 * ⚠️ 加一步 = `RECONCILE_PLAN` 加一行（含 `needs`）+ 下面 `steps` 里加实现。
 *    `RECONCILE_PLAN` 与 `steps` 的键必须一一对应：漏一边
 *    `startup-reconcile.test.ts` 会红（"计划里有、实现里没有"是本仓库最怕的那类死接口）。
 */

import type { Agent, AgentId, WorkspaceId } from '@agentdeck/protocol'
import type { Store } from '@agentdeck/domain'
import {
  ensureBuiltinAgents,
  unknownPlatformIdentity,
  type BuiltinKind,
  type EnsureDrafterResult,
} from './builtin-drafter.ts'
import { retireAgentMakerPlatformSkills } from './agent-maker-skills.ts'
import { retireWorkflowMakerPlatformSkill } from './workflow-maker-skill-retire.ts'
import { isRetiredGeneratorSlot, retireLegacyGeneratorAgents } from './legacy-generators.ts'
import { runAgentLegacyCleanupOnce } from './agent-legacy-cleanup.ts'
import { migrateMemoryEnabledDefaults } from './memory.ts'
import {
  migratePlatformMemberFields,
  platformMemberRefsInWorkflows,
} from './platform-member.ts'
import {
  BUILTIN_EXCLUSIVE_SKILLS,
  alignBuiltinExclusiveSkills,
  pruneDanglingSkillRefs,
  retireLibraryVendoredDraftSkills,
} from './vendor-skills.ts'
import { backfillRunOutcomes, type BackfillResult } from './run-outcome-backfill.ts'
import type { Schedule } from './schedules.ts'
import { repairTriggerOrigins } from './trigger-origin.ts'
import {
  PLATFORM_SLOTS,
  alignMemberEntries,
  loadSlotTable,
  platformMemberOf,
  saveSlotTable,
  type PlatformSlot,
  type SlotTable,
} from './platform-slots.ts'
import { PLATFORM_MEMBER_ENTRIES, canBeDispatched, canChat, ownerOf } from './platform-member.ts'
import { migrateCollaborationConversations } from './team-conversation-migration.ts'

/* ══════════════════════════════════════════════════════════════════
 * 内置成员对账结果的"日志行"（D144：逐项都要说得出来）
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 每一个内置成员该说的那句话（标签 + 它在对账里怎么了 + 它是用来干嘛的）。
 *
 * ★ 2026-11（D144）：这里原来漏了「编排生成者」——它被建出来时**一行日志都没有**，
 *   而"某个内置被重建 / 被修复"正是靠这条日志才看得见。
 *
 * ⚠️ 新增一个内置岗位必须在这里加一行：`builtin-role-identity.test.ts` 有一条判据按
 *    `ensureBuiltinAgents()` 的返回**逐项**核对，漏了当场红。
 */
export function builtinAccountingRows(
  builtin: Awaited<ReturnType<typeof ensureBuiltinAgents>>,
): ReadonlyArray<readonly [string, EnsureDrafterResult, string]> {
  return [
    // ★ 2026-11（D161）：默认那个（唯一一个四项接入点全开的成员）
    ['内置助手', builtin.assistant, '默认那个：接任务、能聊天、也能被编排引用'],
    ['平台管理者', builtin.platformManager, '统一起草技能、智能体、编排与触发器'],
    ['内置起草者', builtin.drafter, '沉淀这条链用的'],
    ['内置记忆整理者', builtin.memoryTidy, '「整理记忆」用的'],
    ['内置智能体生成者', builtin.agentMaker, '「确认生成智能体」用的'],
    ['内置编排生成者', builtin.workflowMaker, '「确认采纳编排」用的'],
  ]
}

/* ══════════════════════════════════════════════════════════════════
 * 计划（顺序 = 数据）
 * ══════════════════════════════════════════════════════════════════ */

export type ReconcileStepId =
  | 'run-outcome-backfill'
  | 'trigger-issue-sources'
  | 'memory-defaults'
  | 'builtin-agents'
  | 'builtin-exclusive-skills'
  | 'agent-maker-skill-retire'
  | 'workflow-maker-skill-retire'
  | 'legacy-generators-retire'
  | 'agent-legacy-cleanup'
  | 'platform-member-fields'
  | 'collaboration-conversations'
  | 'workflow-refs-scan'

/**
 * 每一步"必须已经跑过谁"。
 *
 * ⚠️ `needs` 不是装饰：`reconcileStartup()` 真的按它自检（依赖没跑过就抛）。
 *    写在这里的每一条都对应一次**真实的**踩坑或真实的不变量：
 */
/**
 * 有"默认身份"的内置成员（对账时逐个检查"是不是某一版已知默认"，见 D274）。
 *
 * ⚠️ 与 `BuiltinKind` 分开：那里还留着已下线的 `skill-reviewer`（老记录仍可读，
 *    但没有默认值可恢复，也就没有"身份是否过期"这件事）。
 */
const BUILTIN_KINDS_WITH_IDENTITY = [
  'assistant',
  'platform-manager',
  'memory-tidy',
] as const satisfies readonly BuiltinKind[]

export const RECONCILE_PLAN: ReadonlyArray<{
  id: ReconcileStepId
  needs: readonly ReconcileStepId[]
  /** 一句话说清这一步在补什么（给人读，也进日志的错误信息）。 */
  what: string
}> = [
  {
    id: 'run-outcome-backfill',
    needs: [],
    what: '旧 run 补结果摘要（D281：功能不再依赖日志）',
  },
  {
    id: 'trigger-issue-sources',
    needs: [],
    what: '修复旧触发器任务的来源（目录 / Webhook 不再记成定时）',
  },
  {
    id: 'memory-defaults',
    needs: [],
    what: '记忆默认关（只有「助手」保持开着）：一次性开关迁移',
  },
  {
    id: 'builtin-agents',
    needs: [],
    what: '内置成员对账：缺的建回、坏的修回默认（使用者改过的指令一字不动）',
  },
  {
    id: 'builtin-exclusive-skills',
    needs: ['builtin-agents'],
    what: '随包技能对齐成各内置成员的独有技能（并退役库里的同名旧条目）',
  },
  {
    id: 'agent-maker-skill-retire',
    needs: ['builtin-agents'],
    what: '智能体生成者的平台技能：老库里的迁进独有目录 + 缺的播种',
  },
  {
    id: 'workflow-maker-skill-retire',
    needs: ['builtin-agents'],
    /*
     * ★ D255：D143 那份独有技能（`orchestration-authoring`）**退役**——编排写法改成
     *   "资料包"（工作目录 `material/orchestration/`，源在 `docs/material/`）。
     *   技能是"播种一次、不敢覆盖"的，而写法会经常变；留着它就是第二个真相。
     *   这一步只删**这个名字**的独有技能（使用者自己造的不动），幂等。
     */
    what: '编排生成者的旧平台技能（orchestration-authoring）退役',
  },
  {
    id: 'legacy-generators-retire',
    needs: ['builtin-agents', 'agent-maker-skill-retire', 'workflow-maker-skill-retire'],
    what: '删除已并入平台管理者的旧生成器智能体及槽位',
  },
  {
    id: 'agent-legacy-cleanup',
    needs: [],
    what: '把老 agent 记录里已撤下的字段真的从磁盘摘掉（并点名清了谁）',
  },
  {
    id: 'platform-member-fields',
    needs: ['agent-legacy-cleanup'],
    what: '把 owner + entries 写进数据（只补缺的；半内置点名）',
  },
  {
    id: 'collaboration-conversations',
    needs: ['platform-member-fields'],
    what: '把已有协作团队的 Lead 对话标记为协作对话',
  },
  {
    id: 'workflow-refs-scan',
    needs: ['platform-member-fields'],
    what: '扫一遍现有编排有没有引用平台成员（只报不改）',
  },
]

/* ══════════════════════════════════════════════════════════════════
 * 跑一遍
 * ══════════════════════════════════════════════════════════════════ */

export type ReconcileDeps = {
  store: Store
  workspaceId: WorkspaceId
  /** 已加载的触发器；修复旧版本写错的 issue / run 来源。 */
  triggers: readonly Schedule[]
  /** 现有编排（引用扫描要用；调用方已经读过了，这里不再读一遍）。 */
  workflows: ReadonlyArray<{ name: string; code: string }>
  info: (message: string) => void
  warn: (message: string) => void
  /**
   * ★ D280：要不要把随包 vendor 的技能自动装进库（缺省**要**）。
   *
   * 关掉它的只有一个场合：**测试夹具自己要用同名技能**——例子见 `vendor-skills.test.ts`
   * （夹具里 `distilly` / `skill-creator` 是假的、名字故意与真的相同）。生产路径永远不传它——
   * 这一条与 `skillDirCandidates` 那几个"测试才传"的口子方向相反，所以写在这里点明。
   */
  installVendorSkills?: boolean
}

export type ReconcileResult = {
  /** 实际跑过的步骤（顺序就是执行顺序）。 */
  steps: readonly ReconcileStepId[]
  /** 内置成员对账的原始结果（测试与调用方可能要它）。 */
  builtin: Awaited<ReturnType<typeof ensureBuiltinAgents>>
  /** 同步完成的第一批结果；仍有候选时由 daemon 从这里继续后台 drain。 */
  runOutcomeBackfill: BackfillResult
}

/**
 * 按 `RECONCILE_PLAN` 的顺序跑一遍启动对账。
 *
 * 只在**真动手**时吭声：正常启动不该多一句噪音（这是使用者对启动日志的要求）。
 */
export async function reconcileStartup(deps: ReconcileDeps): Promise<ReconcileResult> {
  const { store, workspaceId, triggers, workflows, info, warn } = deps
  const installVendorSkills = deps.installVendorSkills !== false
  const done = new Set<ReconcileStepId>()
  let builtin: ReconcileResult['builtin'] | null = null
  let runOutcomeBackfill: ReconcileResult['runOutcomeBackfill'] | null = null
  /** 对账认领过的槽位表（后面的步骤要用它认人，见 `drafter-skill-mount`）。 */
  let slots: SlotTable = {}

  const steps: Record<ReconcileStepId, () => Promise<void>> = {
    'run-outcome-backfill': async () => {
      /*
       * ★ D281：**把旧 run 的结果摘要补齐**。
       *
       * 新 run 的摘要由 executor 收尾（`#finish`）写；而 D281 之前跑过的 run 没有它——
       * 那些 run 的「最后结果」「对话里的回复」仍然只能从**日志**（消息流）里读。
       * 也就是说：不补的话，"删掉 logs/ 不影响功能"这句话**只对新 run 成立**，
       * 老历史一删就空——那正是这次要拆掉的那种半截承诺。
       *
       * 存储层的候选查询只返回缺摘要（或缺 `toolCount`）的 run，所以**不门账本**：
       * 补过之后候选为空、等于一次 no-op；而从备份恢复一份老数据时它还能再补一次。
       */
      const result = await backfillRunOutcomes(store, workspaceId)
      runOutcomeBackfill = result
      const { backfilled, failed } = result
      if (backfilled > 0) {
        info(`旧 run 的结果摘要已补齐：${String(backfilled)} 条（此后功能读摘要，不再依赖日志）`)
      }
      if (failed > 0) {
        warn(`${String(failed)} 条旧 run 的结果摘要没补上（它们的最后结果仍要靠日志读）`)
      }
    },

    'trigger-issue-sources': async () => {
      const repaired = await repairTriggerOrigins(store, workspaceId, triggers)
      if (repaired.issues > 0 || repaired.runs > 0) {
        info(
          `触发器任务来源已修复：${String(repaired.issues)} 条任务、` +
            `${String(repaired.runs)} 条执行（目录 / Webhook 不再记成定时）`,
        )
      }
    },

    'memory-defaults': async () => {
      /*
       * ★ 分批第 259 批（使用者："除了助手，启用记忆的默认值需要是关闭"）。
       *   逻辑与三条边界在 `memory.ts` 的 `migrateMemoryEnabledDefaults` 里（那里有测试）。
       *   它只改开关，不动记忆条目。
       */
      const { switched } = await migrateMemoryEnabledDefaults(store, workspaceId)
      if (switched.length > 0) {
        info(
          `记忆默认关：${switched.length} 个智能体已关掉记忆（只有「助手」保持开）——` +
            '要用的话在它自己的配置页打开「启用记忆」；已有条目一条都没删',
        )
      }
    },

    'builtin-agents': async () => {
      /*
       * ⚠️ **每次启动**都跑，不是"首启播种一次"：它要满足"不许删"（使用者绕过界面删掉，
       *    下次启动要回来）与"自愈"（内置标记丢了、指令被清空了要补回默认）。幂等由
       *    `ensureBuiltinDrafter` 内部保证：**使用者改过的指令一字不动**。
       */
      /*
       * ★ 2026-11（D154）：`ensureBuiltinAgents` 会返回**对账之后的槽位表**
       *   （新建出来的成员要认领槽位），这里负责**持久化一次**——它自己不动工作区。
       */
      const table = await loadSlotTable(store, workspaceId)
      const ensured = await ensureBuiltinAgents(store, workspaceId, table)
      await saveSlotTable(store, workspaceId, table)
      slots = table
      builtin = ensured
      /*
       * ★ 2026-11（D155）：**把平台成员的接入点对齐到注册表**（平台声明的那一份）。
       *   注册表一变（比如删掉死接口 `agent-draft`），老记录里存的 `entries` 就过期了——
       *   不修的话同一页会出现"老成员多一枚没人认的动作徽标、新成员没有"。
       *   ⚠️ 只动平台成员；用户智能体的 `entries` 是使用者勾的，不碰。
       */
      /*
       * ★ 2026-11（D161）：**把名字里的「（内置）」后缀去掉**（使用者："内置智能体的名称都有
       *   一个『（内置）』，不好看，有没有简洁的表达"）。
       *
       * 为什么"哪条是内置的"仍然说得清：列表本来就按**内置 / 自建**分组，详情页标题栏
       * 有「平台内置」徽标——名字不必再背一个后缀。
       *
       * ⚠️ 只改**平台成员**的名字，且只去掉**结尾**那一个后缀（使用者自己起的名字不动）。
       *   老工作区里那五条会在这一次启动里一起变干净。
       */
      {
        const renamed: string[] = []
        for (const slot of PLATFORM_SLOTS) {
          const id = table[slot]
          if (id === undefined) continue
          const agent = await store.getAgentById(id as Agent['id'])
          if (agent === null || ownerOf(agent) !== 'platform') continue
          const name = String(agent.name)
          if (!name.endsWith('（内置）')) continue
          const next = name.slice(0, -'（内置）'.length).trim()
          if (next === '') continue
          await store.insertAgent({ ...agent, name: next, updatedAt: Date.now() })
          renamed.push(`${name} → ${next}`)
        }
        if (renamed.length > 0) info(`内置成员的名字去掉了「（内置）」后缀：${renamed.join('、')}`)
      }

      const realigned = await alignMemberEntries(
        store,
        workspaceId,
        table,
        (slot) => PLATFORM_MEMBER_ENTRIES[slot],
      )
      if (realigned.length > 0) {
        info(`平台成员的接入点已对齐注册表：${realigned.join('、')}`)
      }
      /*
       * ★★ 2026-11（D161）：**首启把内置助手设为默认智能体**（使用者的要求："它也是默认
       *   智能体"）。
       *
       * 三条边界（每一条都是刻意选的）：
       *   · 只在 `defaultAgentId` **为空**、**悬空**（指向已删的记录）、或**不合格**
       *     （那条没有同时具备 `chat` + `task`）时才写；
       *   · **不覆盖使用者的选择**——他改成别的之后，重启不会再被抢回来；
       *   · 用的是"能不能当默认"的那一句判据（`canChat && canBeDispatched`），
       *     与 `PUT /api/agents/default` 同一句话。
       */
      const slotAssistant = table['assistant']
      if (slotAssistant !== undefined) {
        const workspace = await store.getWorkspace(workspaceId)
        const currentId = (workspace?.defaultAgentId as string | null | undefined) ?? null
        const current =
          currentId === null ? null : await store.getAgentById(currentId as Agent['id'])
        const usable = current !== null && canChat(current) && canBeDispatched(current)
        if (!usable) {
          const assistant = await store.getAgentById(slotAssistant as Agent['id'])
          if (assistant !== null && workspace !== null) {
            await store.insertWorkspace({
              ...workspace,
              defaultAgentId: assistant.id,
              updatedAt: Date.now(),
            })
            info(`默认智能体：${currentId === null ? '还没有默认，' : '原来那个不可用，'}已设为「${String(assistant.name)}」`)
          }
        }
      }

      for (const [label, r, why] of builtinAccountingRows(ensured)) {
        if (r.action === 'created') {
          info(`已建立${label}（${why}，可在「智能体」页查看与编辑）`)
        } else if (r.action === 'healed') {
          warn(`${label}被修复：${r.why}（已恢复成默认，使用者改过的内容不会被动）`)
        }
      }
      /*
       * ★ D274（使用者："自愈仍然静默，没懂你的意思" → "加吧"）：**把静默的那一半说出来**。
       *
       * 自愈只在"逐字等于某一版历史默认"时才修；其它情况一律 `left-alone`、**连日志都不留**。
       * 于是某一版默认忘了登记进历史时（真发生过三次：编排 1376 / 智能体 1201 / 技能 61 字），
       * 那台机器会几个月跑旧提示词，而日志里一个字都没有——人只会觉得"这模型怎么这么笨"。
       *
       * 这里**只报不改**：措辞是我们自己的（`你是平台内置的` 开头）、却既不是当前默认也不在
       * 任何历史默认里的，几乎只可能是平台漏登记 ⇒ 提醒一句，修不修由人决定（智能体页有
       * 「恢复成默认值」）。使用者手写的指令不会以那句开头，所以不会被这条吵到。
       */
      for (const kind of BUILTIN_KINDS_WITH_IDENTITY) {
        // `skill-reviewer` 没有槽位（已下线）⇒ 这份清单里它永远是空的，不会走到这里
        const agent = await platformMemberOf(store, workspaceId, kind as PlatformSlot)
        if (agent === null) continue
        const stale = unknownPlatformIdentity(kind, agent)
        if (stale !== null) {
          warn(
            `内置「${stale.name}」的${stale.reason}——可在「智能体」页点「恢复成默认值」升级（现在这条身份不会自动升）`,
          )
        }
      }
    },

    'builtin-exclusive-skills': async () => {
      /*
       * ★★ D335（使用者："技能生成者有 BUG，提示 2 个技能，怀疑之前第 3 方的 skill 还没有删除"）：
       *   **先收拾悬空引用**，再谈随包技能。老工作区里技能生成者的 `skillIds` 一直指着两条
       *   在 D288 就删掉的 vendor 记录——那行小字写着「2 个技能」、点开一条也勾不着，
       *   而每轮注入还要去查两条空气（查不到就静静少给）。
       *
       *   判据是"**库里没有这个 id**"而不是"这一轮退役了谁"：老机器上那两条是几轮之前退的，
       *   按后者永远修不到它。每次启动跑一次，幂等（正常 0/0）。
       *   ⚠️ 与下面的开关无关（关掉 vendor 安装也要跑）——所以放在 `if (!installVendorSkills)` 前面。
       */
      const pruned = await pruneDanglingSkillRefs({ store, workspaceId })
      if (pruned.agents > 0 || pruned.conversations > 0) {
        info(
          `摘掉 ${String(pruned.agents)} 个智能体、${String(pruned.conversations)} 个对话里` +
            '指向**已不存在的技能**的引用（D335）——那种引用解析不出来，只会让"它挂了几个技能"' +
            '这个数字与每轮注入都对不上',
        )
      }

      /*
       * ★ D288（使用者："突然想把 distilly 和 skill-creator 复制到『技能生成者』的内置技能……
       *   不作为安装来使用，这样就存在卸载等问题"）：两者**不再装进技能库**，改成技能生成者
       *   自己的**独有技能**（`agents/<目录>/skills/`）。
       *
       * 这一步做两件事，顺序不能反：
       *   ① **先退役库里的同名旧条目**（D278 装进去的那两条，来源 `vendor:`）——留着就是
       *      双真相：技能页上两条假资产，而注入时"独有优先"把它们遮蔽掉；
       *   ② **再把 vendor 内容对齐成独有技能**（每次启动比对内容，不同就整份重写；
       *      独有技能本来就只读，所以覆盖没有副作用）。
       */
      if (!installVendorSkills) return
      const retired = await retireLibraryVendoredDraftSkills({ store, workspaceId })
      if (retired.length > 0) {
        info(
          `技能库里那两条随包技能已退役：${retired.join('、')}——它们现在是技能生成者的**独有技能**` +
            '（不进技能库、不进技能页、不可卸载），别再往库里装',
        )
      }
      /*
       * ★ D290：**不止技能生成者**了——`BUILTIN_EXCLUSIVE_SKILLS` 说清"谁挂哪几份"
       *   （现在：起草者 distilly + skill-creator + grilling、助手 grilling、两个生成者
       *   grilling；★ D334 起草者补上 grilling）。名单只有那一份，别在日志里另写一遍。
       */
      for (const [kind, names] of Object.entries(BUILTIN_EXCLUSIVE_SKILLS) as Array<
        [BuiltinKind, readonly string[]]
      >) {
        if (names.length === 0) continue
        if (isRetiredGeneratorSlot(kind)) continue
        const slot = kind as PlatformSlot
        // 新工作区只启用默认三条；旧生成器槽位为空时不再反复报"找不到"。
        if (slots[slot] === undefined) continue
        // `skill-reviewer` 没有槽位（已下线）⇒ 这份清单里它永远是空的，不会走到这里
        const agent = await platformMemberOf(store, workspaceId, slot)
        if (agent === null) {
          warn(`找不到「${kind}」这个内置成员，这一轮没法把随包技能对齐成它的独有技能`)
          continue
        }
        const outcome = await alignBuiltinExclusiveSkills({
          store,
          agentId: agent.id as AgentId,
          names,
        })
        if (outcome.written.length > 0) {
          info(
            `「${agent.name}」的独有技能已对齐：${outcome.written.join('、')}（内容以 vendor 为准）`,
          )
        }
        for (const why of outcome.unavailable) {
          warn(`随包技能读不出来，这一轮没对齐：${why}`)
        }
      }
    },

    'agent-maker-skill-retire': async () => {
      /*
       * ★ D272：**退役**智能体生成者的三份平台技能（D111 播种的那三份）。
       *
       * 与 D255 对编排生成者做的事同一条理由：写法知识已经全在资料包
       * （`material/agent/`，每次对话前覆盖写），而技能是"播种一次就不再覆盖"的，
       * 那三份还停在 D111（`agent-draft.md`、`role: executor/reviewer`、`skill/<slug>/`）——
       * 留着就是过期的第二真相。
       *
       * 幂等：老工作区第一次启动会命中一次，之后每次都什么都不做。
       */
      const out = await retireAgentMakerPlatformSkills(store, workspaceId)
      if (out.removed.length > 0) {
        info(`智能体生成者的旧平台技能已退役：${out.removed.join('、')}`)
      }
    },

    'workflow-maker-skill-retire': async () => {
      /*
       * ★ D255：D143 那份独有技能（`orchestration-authoring`）退役——编排写法改由
       *   **资料包**承担（工作目录 `material/orchestration/`，源在 `docs/material/`，
       *   每次对话前覆盖写）。技能是"播种一次就不再覆盖"的，而写法会经常变；
       *   留着它就是第二个真相（模型读到哪一版取决于谁的运气）。
       */
      const out = await retireWorkflowMakerPlatformSkill(store, workspaceId)
      if (out.removed) info('编排生成者的旧平台技能已退役（orchestration-authoring）')
    },

    'legacy-generators-retire': async () => {
      const out = await retireLegacyGeneratorAgents(store, workspaceId)
      if (out.removed.length > 0) {
        info(`已删除冗余内置生成器：${out.removed.map((item) => item.name).join('、')}`)
      }
    },

    'agent-legacy-cleanup': async () => {
      /*
       * ★ 撤掉的是 `reviewerAgentId` 与行动权限那三个字段——schema 字段删掉之后老记录里的
       *   键**不会自己消失**，所以这里真的改一遍：使用者要的是"不要遗留旧数据"，
       *   不是"界面看不见"。
       *
       * ⚠️ 它必须排在 `platform-member-fields` **之前**：那一步是把整条记录重写一遍，
       *    跑在前面会把老键提前抹掉 ⇒ 这一步变成"没东西可清"，日志里那句"清了谁"也消失了。
       */
      await runAgentLegacyCleanupOnce({ store, info })
    },

    'platform-member-fields': async () => {
      /*
       * ★ 2026-11（D145）：**把归属与接入点写进数据**（`owner` + `entries`）。
       *   三条口径：只补缺的、不删老字段、半内置不猜但**点名**。
       */
      const migrated = await migratePlatformMemberFields(store, workspaceId)
      if (migrated.migrated.length > 0) {
        info(`平台成员属性已写入（owner + entries）：${migrated.migrated.length} 条记录`)
      }
      if (migrated.halfBuiltin.length > 0) {
        warn(
          `有 ${migrated.halfBuiltin.length} 条记录配置损坏（builtin 标记在、岗位值缺）：` +
            `${migrated.halfBuiltin.join('、')}——已按「用户的普通智能体」处理（可改可删），` +
            '平台成员缺了会对账重新建一条（这条坏记录按你自己的智能体处理）',
        )
      }
    },

    'collaboration-conversations': async () => {
      const migrated = await migrateCollaborationConversations(store, workspaceId)
      if (migrated > 0) info(`已有协作对话已补齐标识：${String(migrated)} 条`)
    },

    'workflow-refs-scan': async () => {
      /*
       * ★ 2026-11（D145）：**上线前扫一遍现有编排代码**。
       *   "被编排引用"那道守卫是这一轮新加的：改之前引擎解析是全量名单，所以升级当天老编排
       *   里很可能已经引用了平台成员——那样它会**在运行时被拒**。与其让人跑到一半撞墙，
       *   不如启动时点名说出来（只报不改，改哪条由人决定）。
       */
      const stale = await platformMemberRefsInWorkflows(store, workspaceId, workflows)
      if (stale.length > 0) {
        warn(
          `有 ${stale.length} 条编排引用了平台成员（它们的接入点里没有「被编排调用」，` +
            `运行会被拒）：${stale.join('、')}——把里面的名字换成自己建的智能体即可`,
        )
      }
    },
  }

  const ran: ReconcileStepId[] = []
  for (const step of RECONCILE_PLAN) {
    // 自检：依赖必须已经跑过（顺序写在数据里，就得在运行时也认这份数据）
    for (const need of step.needs) {
      if (!done.has(need)) {
        throw new Error(
          `启动对账顺序错了：「${step.id}」（${step.what}）依赖「${need}」，但后者还没跑。` +
            '改 `RECONCILE_PLAN` 的顺序即可——这条自检存在，就是为了别让"顺序只写在注释里"。',
        )
      }
    }
    const run = steps[step.id]
    if (run === undefined) {
      throw new Error(`启动对账：计划里有「${step.id}」但实现里没有（死接口）`)
    }
    await run()
    done.add(step.id)
    ran.push(step.id)
  }

  if (builtin === null) {
    // 计划里没有 builtin-agents 这一步就说明计划被改坏了
    throw new Error('启动对账：没有跑「内置成员对账」——RECONCILE_PLAN 被改坏了')
  }
  if (runOutcomeBackfill === null) {
    throw new Error('启动对账：没有跑「旧 run 补结果摘要」——RECONCILE_PLAN 被改坏了')
  }
  return { steps: ran, builtin, runOutcomeBackfill }
}
