import { api } from './api.ts'

/**
 * 智能体实体包安装（`POST /api/agents/install`，catalog v2 的 kind=agent 条目走的路）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 与技能安装（`skill-install.ts`）是**两条路**
 * ══════════════════════════════════════════════════════════════════
 *
 *   技能 = 从 url / path 取回一个 SKILL.md 目录，装进**技能库**；
 *   智能体 = 从 url / path 取回一个**实体包目录**（agent.json + instructions.md +
 *   skills/），校验后落成本机 `agents/<名字>/`（名字即身份，D164）。
 *
 *   但取包那一段（出网白名单、限额、二进制拒绝）在 daemon 侧共用同一套
 *   `skill-source` 基础件——这里只管"把请求发出去、把结果接回来"。
 *
 * ★ 冲突（409 `name_taken`）不是装错了，是"本机已有同目录智能体"——由界面弹
 *   确认（拒绝 / 覆盖）后带 `overwrite: true` 重试。覆盖替换内容、**保留记忆**。
 */

export interface AgentInstallResult {
  agent: {
    id: string
    name: string
  }
  /** 这次是覆盖（本机原本有个同目录的智能体，被换成了包里这一个）。 */
  overwritten: boolean
  /** 明确没装进来的东西及原因（包里的 memory.jsonl、二进制文件……）。 */
  ignored: Array<{ path: string; reason: string }>
  resolvedFrom: string
  sourceRef: string
  /** 随包装成独有技能的那些技能名。 */
  includedSkills: Array<{ name: string }>
}

export interface AgentPackageUpdateResult {
  changed: boolean
  added: string[]
  modified: string[]
  removed: string[]
  source?: { kind: 'url' | 'path'; value: string }
}

export function installAgentPackage(input: {
  /** 与技能安装同一形状：`{kind, value}`——url（GitHub 目录链接）或 path（本地目录）。 */
  source: { kind: 'url' | 'path'; value: string }
  /** 清单条目声明的名字（装的时候与包里的 agent.json.name 对账）。 */
  name: string
  overwrite?: boolean
}): Promise<AgentInstallResult> {
  return api<AgentInstallResult>('/api/agents/install', {
    method: 'POST',
    body: JSON.stringify({
      source:
        input.source.kind === 'url'
          ? { kind: 'url', url: input.source.value }
          : { kind: 'path', path: input.source.value },
      name: input.name,
      ...(input.overwrite ? { overwrite: true } : {}),
    }),
  })
}

export function installRemoteAgentPackage(input: {
  name: string
  files: Record<string, string>
  executable?: string[]
  overwrite?: boolean
}): Promise<AgentInstallResult> {
  return api<AgentInstallResult>('/api/agents/install', {
    method: 'POST',
    body: JSON.stringify({
      source: {
        kind: 'payload',
        name: input.name,
        files: input.files,
        ...(input.executable && input.executable.length > 0
          ? { executable: input.executable }
          : {}),
        sourceRef: `remote:${input.name}`,
      },
      name: input.name,
      ...(input.overwrite ? { overwrite: true } : {}),
    }),
  })
}

export function checkAgentPackageUpdate(agentId: string): Promise<AgentPackageUpdateResult> {
  return api<AgentPackageUpdateResult>(
    `/api/agents/${encodeURIComponent(agentId)}/package/check-update`,
    { method: 'POST' },
  )
}
