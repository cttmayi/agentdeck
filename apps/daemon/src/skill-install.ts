/**
 * 安装内核：**多条安装路径共用这一份**。
 *
 * 同名冲突、SKILL.md 校验、支持文件与可执行位的处理都只在这里。普通批量安装保持
 * 原有的逐条结果；技能包走 `installSkillPackPayloads`，先整体校验，再开始写入。
 */
import { extractSkillMeta } from '@agentdeck/agent-core'
import type { Store } from '@agentdeck/domain'
import { ulid, type Skill, type WorkspaceId } from '@agentdeck/protocol'
import { resolvePayloadEntry } from '@agentdeck/skill-source'

type InstallPayload = Partial<Skill> & { name?: string }

interface InstallSkip {
  name: string
  reason: string
  existingSource: string
}

interface PreparedSkill {
  name: string
  payload: InstallPayload
  validated: ReturnType<typeof resolvePayloadEntry>
  clash: Skill | undefined
}

function validatePayload(payload: InstallPayload): PreparedSkill | InstallSkip {
  const name = typeof payload.name === 'string' ? payload.name : ''
  if (name === '') {
    return { name: '(空)', reason: 'name 是 skill 的权威标识，不能为空', existingSource: '' }
  }
  try {
    return {
      name,
      payload,
      validated: resolvePayloadEntry({
        name,
        body: typeof payload.body === 'string' ? payload.body : '',
        files: payload.files ?? null,
        executable: Array.isArray(payload.executable) ? payload.executable : null,
        sourceRef: payload.sourceRef ?? `remote:${name}`,
      }),
      clash: undefined,
    }
  } catch (err) {
    return {
      name,
      existingSource: '',
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}

function makeSkill(input: {
  prepared: PreparedSkill
  workspaceId: WorkspaceId
  now: number
  skillPack: Skill['skillPack']
}): Skill {
  const { prepared, workspaceId, now, skillPack } = input
  const { name, payload, validated, clash } = prepared
  return {
    id: (clash?.id ?? payload.id ?? (ulid() as Skill['id'])) as Skill['id'],
    workspaceId,
    name,
    ...(skillPack ? { skillPack } : {}),
    description: payload.description ?? extractSkillMeta(validated.body).description ?? null,
    body: validated.body,
    ...(Object.keys(validated.files).length > 0 ? { files: validated.files } : {}),
    ...(validated.executable && validated.executable.length > 0
      ? { executable: validated.executable }
      : {}),
    verdictSchemaVersion: 1,
    source: payload.source === 'local' ? 'local' : 'remote',
    sourceRef: payload.sourceRef ?? null,
    version: payload.version ?? null,
    createdAt: clash?.createdAt ?? now,
    updatedAt: now,
  }
}

/**
 * 把一批候选写进技能库：校验 → 同名判 → 落库。
 *
 * 普通批量接口保留“能装几条就装几条”的原有行为；技能包使用下面的整体安装内核。
 */
export async function installSkillPayloads(input: {
  store: Store
  workspaceId: WorkspaceId
  payloads: InstallPayload[]
  overwrite: boolean
  now: number
  preserveSkillPack?: boolean
}): Promise<{ installed: Skill[]; skipped: InstallSkip[] }> {
  const { store, workspaceId, payloads, overwrite, now, preserveSkillPack = false } = input
  const existing = await store.listSkills(workspaceId)
  const byName = new Map(existing.map((skill) => [skill.name, skill]))
  const installed: Skill[] = []
  const skipped: InstallSkip[] = []

  for (const payload of payloads) {
    const checked = validatePayload(payload)
    if (!('payload' in checked)) {
      skipped.push(checked)
      continue
    }
    const clash = byName.get(checked.name)
    if (clash && !overwrite) {
      skipped.push({
        name: checked.name,
        existingSource: clash.source,
        reason:
          `已有同名 skill（来源：${clash.source}）。` +
          `同名一律拒绝写入，避免"下载顺手覆盖了你自己的东西"；` +
          `确实要替换请显式传 overwrite: true。`,
      })
      continue
    }
    checked.clash = clash
    const skill = makeSkill({
      prepared: checked,
      workspaceId,
      now,
      skillPack: preserveSkillPack ? checked.clash?.skillPack : undefined,
    })
    await store.insertSkill(skill)
    byName.set(skill.name, skill)
    installed.push(skill)
  }

  return { installed, skipped }
}

/**
 * 整体安装一个技能包。全部成员先校验、查重、查冲突；任一项失败都返回零安装。
 * 写入阶段若存储抛错，回滚本次已经写入的成员，尽量不留下半包。
 */
export async function installSkillPackPayloads(input: {
  store: Store
  workspaceId: WorkspaceId
  payloads: InstallPayload[]
  pack: { id: string; name: string }
  overwrite: boolean
  now: number
}): Promise<{ installed: Skill[]; skipped: InstallSkip[] }> {
  const { store, workspaceId, payloads, pack, overwrite, now } = input
  const existing = await store.listSkills(workspaceId)
  const byName = new Map(existing.map((skill) => [skill.name, skill]))
  const prepared: PreparedSkill[] = []
  const skipped: InstallSkip[] = []
  const incomingNames = new Set<string>()

  for (const payload of payloads) {
    const checked = validatePayload(payload)
    if (!('payload' in checked)) {
      skipped.push(checked)
      continue
    }
    if (incomingNames.has(checked.name)) {
      skipped.push({
        name: checked.name,
        existingSource: '',
        reason: `技能包「${pack.name}」里出现了重复的 Skill 名「${checked.name}」。`,
      })
      continue
    }
    incomingNames.add(checked.name)
    const clash = byName.get(checked.name)
    if (clash && !overwrite) {
      skipped.push({
        name: checked.name,
        existingSource: clash.source,
        reason: `已有同名 skill（来源：${clash.source}）。为了避免半包覆盖，整个技能包都没有安装。`,
      })
      continue
    }
    checked.clash = clash
    prepared.push(checked)
  }

  if (skipped.length > 0) return { installed: [], skipped }

  const installed: Skill[] = []
  try {
    for (const member of prepared) {
      const skill = makeSkill({ prepared: member, workspaceId, now, skillPack: pack })
      await store.insertSkill(skill)
      installed.push(skill)
    }
  } catch (err) {
    for (const skill of installed.reverse()) {
      const previous = byName.get(skill.name)
      if (previous && previous.id === skill.id) {
        await store.insertSkill(previous).catch(() => {})
      } else {
        await store.deleteSkill(skill.id).catch(() => {})
      }
    }
    throw err
  }
  return { installed, skipped: [] }
}
