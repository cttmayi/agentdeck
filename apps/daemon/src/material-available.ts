/**
 * **这次的现场：库里有哪些人、哪些技能**（2026-11，D273）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有这一份（使用者的话）
 * ══════════════════════════════════════════════════════════════════
 *
 * 「还是在 material 的某个地方告诉它有哪些 Agent 和 Skill 吧，另外，如果觉得没有合适的，
 *   就自己生成。」
 *
 * 在此之前，生成者只能靠**问用户**知道库里有什么（旧身份甚至是"名字必须已在库里、
 * 不许自己编"），而资料包是手写的、不可能列出每个工作区现有什么人。于是：
 *   · 有人却不问、或问了半天用不上 → 生成者与用户来回确认；
 *   · 没有合适的人时，它还停在"让人先去智能体页建"。
 *
 * 现在：**起对话前，平台把这一刻的清单写进 `material/available.md`**（每次覆盖写，
 * 与其它资料同一个目录、同一个"人跟 LLM 看一份"的口径）。生成者先读它，按
 * "**有合适的就用现成的；没有就自己造**"决定，并且**先把计划列给用户、等人确认**
 * 再动笔写候选（见 `material/orchestration/principles.md` 与 README）。
 *
 * ⚠️ 三个边界：
 *   · **只列能被编排引用的人**（`canBeReferencedByWorkflow`）：平台成员（助手 / 各生成者 /
 *     记忆整理者）**不能**出现在编排代码里，列出来只会诱使它写一个必然被采纳校验拒掉的名字；
 *     它们在文件末尾单独一段"不可用于编排"里点名，说清为什么。
 *   · **技能只列名字 + 一句说明 + 来源**：正文不进清单（要正文就用 `skill` 的挂载/资料，
 *     把几十条技能全文塞进工作目录既贵又没用）。
 *   · **写失败只告警**：清单是辅助，缺了最多让它多问一句；对话必须照常能说。
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceId } from '@agentdeck/protocol'
import type { Store } from '@agentdeck/domain'
import { canBeReferencedByWorkflow } from './platform-member.ts'
import { MATERIAL_DIR } from './material-seed.ts'
import { loadSchedules } from './schedules.ts'
import { loadWorkflows } from './workflows.ts'

/** 清单文件名（与本文件同级，落在 `material/` 下）。 */
export const AVAILABLE_FILE = 'available.md'

interface AvailableOptionsBase {
  store: Store
  workspaceId: WorkspaceId
  /** 读取已有编排与触发器时使用；旧调用不传时这两段保持为空。 */
  dataDir?: string
  now?: number
}

export type AvailableOptions = AvailableOptionsBase &
  (
    | { workDir: string; materialDir?: never }
    | { materialDir: string; workDir?: never }
  )

export interface AvailableSummary {
  /** 可以写进编排的人（名字）。 */
  agents: string[]
  /** 技能（名字）。 */
  skills: string[]
  /** 已有编排（名字）。 */
  workflows: string[]
  /** 已有触发器（名字）。 */
  triggers: string[]
  /**
   * **没勾「编排」接入点**、因而没进清单的人数（D276：判据只看接入点，不针对某一类成员）。
   * 留着是为了日志能说清"排除了几个"。
   */
  excluded: number
}

/** 一行摘要：指令的第一句（不能太长——清单是拿来扫的）。 */
function oneLine(text: string | undefined, max = 60): string {
  const line =
    (text ?? '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? ''
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/**
 * 写清单（覆盖写）。返回清单里列了什么（调用方/测试据此断言）。
 *
 * 失败时抛给调用方——**要不要吞由调用方决定**（聊天那条路吞掉只告警）。
 */
export async function writeAvailabilityMaterial(opts: AvailableOptions): Promise<AvailableSummary> {
  const agents = await opts.store.listAgents(opts.workspaceId)
  const skills = await opts.store.listSkills(opts.workspaceId)
  const workflows =
    opts.dataDir === undefined
      ? []
      : (await loadWorkflows(opts.dataDir)).workflows.filter(
          (workflow) => workflow.workspaceId === opts.workspaceId,
        )
  const triggers =
    opts.dataDir === undefined
      ? []
      : (await loadSchedules(opts.dataDir)).schedules.filter(
          (schedule) => schedule.workspaceId === opts.workspaceId,
        )
  const now = opts.now ?? Date.now()

  /*
   * ★ D276（使用者："不是平台成员不列名字，而是没有勾选编排的，就不用展现""不用特别去说什么
   *   不能用，没有必要"）：**判据只有一条——勾没勾「编排」这个接入点**。
   *
   * `canBeReferencedByWorkflow` 看的正是 `entries` 里有没有 `workflow`；没勾的人（不管是
   * 平台成员，还是使用者自己建了却没勾的）都不进清单。不针对任何一类成员写特例，
   * 也不在清单里解释"谁不能用"——清单只回答"手头能用谁"。
   */
  const usable = agents
    .filter((a) => canBeReferencedByWorkflow(a))
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
  /** 没勾「编排」接入点的人（不进清单；数量只用于日志）。 */
  const blockedCount = agents.length - usable.length

  const lines: string[] = [
    '# 这次的现场：已有对象（平台在起对话前覆盖写）',
    '',
    '> 这一份**不是**手写资料，是平台按**此刻的库**生成的清单（每次对话前覆盖写）。',
    '> 它回答一件事：**手头已经有什么**，供平台管理者优先复用，而不是重复新建。',
    '> 用不用、缺不缺，由你在计划里说清（见下）。',
    '',
    '## 可以写进编排的人（`agent(\'名字\')`）',
    '',
  ]
  if (usable.length === 0) {
    lines.push('- （一个都没有：这次的每一步都得你自己造，写进 `agents/<名字>/`）', '')
  } else {
    for (const a of usable) {
      // ⚠️ 记录上**没有** `slot`（槽位表算出来的，D154）——别在这里猜"这是内置的"
      const brief = oneLine((a as { instructions?: string }).instructions)
      lines.push(`- \`${a.name}\`${brief === '' ? '' : ` —— ${brief}`}`)
    }
    lines.push('')
  }

  lines.push(
    '## 技能库里有什么（`skills/<技能名>/SKILL.md` 这种可引用的资料）',
    '',
    '> 编排里的**内建人**不挂技能库里的共享技能（`skillIds` 留空）：要给谁参考资料，就给他写',
    '> 一份**他自己的技能**（`agents/<名字>/skills/<技能名>/SKILL.md`）。所以这里列的是',
    '> "库里现成的技能有哪些"——你可以照它的内容写，但不要指望它自动注入给内建人。',
    '',
  )
  if (skills.length === 0) {
    lines.push('- （技能库是空的）', '')
  } else {
    for (const s of skills) {
      const desc = (s.description ?? '').trim()
      const src = s.source === 'mine' ? '我提炼的' : '安装的'
      lines.push(`- \`${s.name}\`（${src}）${desc === '' ? '' : ` —— ${desc}`}`)
    }
    lines.push('')
  }

  lines.push(
    '## 已有编排（触发器可通过 `executorId` 直接指向它们）',
    '',
  )
  if (workflows.length === 0) {
    lines.push('- （还没有编排）', '')
  } else {
    for (const workflow of workflows) {
      const summary = (workflow.summary ?? '').trim()
      lines.push(
        `- \`${workflow.name}\` · id \`${workflow.id}\`${summary === '' ? '' : ` —— ${summary}`}`,
      )
    }
    lines.push('')
  }

  lines.push(
    '## 已有触发器（先判断是否应修改现有对象，不要擅自重复创建）',
    '',
  )
  if (triggers.length === 0) {
    lines.push('- （还没有触发器）', '')
  } else {
    for (const trigger of triggers) {
      lines.push(
        `- \`${trigger.name}\` · ${trigger.enabled ? '启用' : '停用'} · ${trigger.source?.kind ?? 'schedule'}`,
      )
    }
    lines.push('')
  }

  lines.push(`落盘时间：${new Date(now).toISOString()}`, '')

  const target =
    opts.materialDir ?? (opts.workDir === undefined ? '' : join(opts.workDir, MATERIAL_DIR))
  if (target === '') throw new Error('缺少现场清单输出目录')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, AVAILABLE_FILE), lines.join('\n'), 'utf8')

  return {
    agents: usable.map((a) => a.name),
    skills: skills.map((s) => s.name),
    workflows: workflows.map((w) => w.name),
    triggers: triggers.map((t) => t.name),
    excluded: blockedCount,
  }
}

/**
 * 这个 agent 的对话要不要带现场清单（只有"生成者"需要：它们要按库里现有什么来决策）。
 *
 * 单独一个函数（而不是塞进 `materialPackForSlot`）是因为"要不要发资料包"与"要不要发现场清单"
 * 是两件事：资料是**写法**，清单是**现场**；今天两者恰好同时为真，将来未必。
 */
export function wantsAvailability(slot: string | null | undefined): boolean {
  return slot === 'platform-manager' || slot === 'workflow-maker' || slot === 'agent-maker'
}

/** 给日志/测试的一句话（"清单里 N 个人、M 个技能"）。 */
export function summarizeAvailable(summary: AvailableSummary): string {
  return `现场清单：${summary.agents.length} 个可引用的人、${summary.skills.length} 个技能、${summary.workflows.length} 条编排、${summary.triggers.length} 条触发器（另有 ${summary.excluded} 个没勾「编排」接入点，不列进清单）`
}
