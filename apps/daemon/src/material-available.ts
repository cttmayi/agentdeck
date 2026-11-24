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

/** 清单文件名（与本文件同级，落在 `material/` 下）。 */
export const AVAILABLE_FILE = 'available.md'

export interface AvailableOptions {
  /** 工作目录（对话的目录）。 */
  workDir: string
  store: Store
  workspaceId: WorkspaceId
  now?: number
}

export interface AvailableSummary {
  /** 可以写进编排的人（名字）。 */
  agents: string[]
  /** 技能（名字）。 */
  skills: string[]
  /** 不能用于编排的平台成员（名字）。 */
  platformMembers: string[]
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
  const now = opts.now ?? Date.now()

  const usable = agents
    .filter((a) => canBeReferencedByWorkflow(a))
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
  const blocked = agents.filter((a) => !canBeReferencedByWorkflow(a))

  const lines: string[] = [
    '# 这次的现场：可用的人与技能（平台在起对话前覆盖写）',
    '',
    '> 这一份**不是**手写资料，是平台按**此刻的库**生成的清单（每次对话前覆盖写）。',
    '> 它回答一件事：**手头已经有什么**。用不用、缺不缺，由你在计划里说清（见下）。',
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

  if (blocked.length > 0) {
    lines.push(
      '## 不能写进编排的平台成员',
      '',
      '> 这些是平台自己的成员（不是你的可用资源）：编排代码里引用它们会被采纳校验拒掉',
      '> （`platform_member_in_workflow`）。**不要**在 `agent(\'…\')` 里写它们；要类似的能力，',
      '> 就自己造一个人，把能力写进他的 `instructions.md`。',
      '',
      ...blocked.map((a) => `- \`${a.name}\``),
      '',
    )
  }

  lines.push(`落盘时间：${new Date(now).toISOString()}`, '')

  const target = join(opts.workDir, MATERIAL_DIR)
  await mkdir(target, { recursive: true })
  await writeFile(join(target, AVAILABLE_FILE), lines.join('\n'), 'utf8')

  return {
    agents: usable.map((a) => a.name),
    skills: skills.map((s) => s.name),
    platformMembers: blocked.map((a) => a.name),
  }
}

/**
 * 这个 agent 的对话要不要带现场清单（只有"生成者"需要：它们要按库里现有什么来决策）。
 *
 * 单独一个函数（而不是塞进 `materialPackForSlot`）是因为"要不要发资料包"与"要不要发现场清单"
 * 是两件事：资料是**写法**，清单是**现场**；今天两者恰好同时为真，将来未必。
 */
export function wantsAvailability(slot: string | null | undefined): boolean {
  return slot === 'workflow-maker' || slot === 'agent-maker'
}

/** 给日志/测试的一句话（"清单里 N 个人、M 个技能"）。 */
export function summarizeAvailable(summary: AvailableSummary): string {
  return `现场清单：${summary.agents.length} 个可引用的人、${summary.skills.length} 个技能（另有 ${summary.platformMembers.length} 个平台成员不可引用）`
}
