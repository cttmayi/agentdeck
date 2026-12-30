/**
 * **智能体实体包安装**（catalog v2 的 `kind: 'agent'` 条目，以及手输链接/路径装智能体）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 包长什么样（"放的是实体，而非清单"里的实体）
 * ══════════════════════════════════════════════════════════════════
 *
 *   一个目录 = 一个智能体：
 *
 *     agents/<名字>/agent.json            ← 结构化（name + 可选 sharedSkills；见下）
 *     agents/<名字>/instructions.md      ← 指令正文（组装前；**必需**——空身份装进来不干活）
 *     agents/<名字>/skills/<技能名>/      ← 随包技能（SKILL.md + 支持文件，可执行位保留）
 *     agents/<名字>/agents/<定义>.toml|md ← 它自带的 subagent 定义（D530：.toml=codex / .md=claude）
 *     agents/<名字>/<支持文件/脚本…>      ← 正文之外的东西（D288/D388 同款待遇）
 *
 *   与磁盘上本机智能体的形状**逐字相同**（D231：目录名 = 名字的 slug）——所以
 *   "装"就是把包目录复制成本机 `agents/<slug>/` 目录，加一层校验。
 *
 * ══════════════════════════════════════════════════════════════════
 * 什么随包、什么不随包（本机专属字段在装的时候填）
 * ══════════════════════════════════════════════════════════════════
 *
 *   随包：`name`、`instructions.md`、技能（`sharedSkills` 列出的同步进本地技能库，
 *   其余落成独有技能）、**自带 subagent 定义**、支持文件。
 *   不随包（装了也是骗人的）：
 *     · `id` / `workspaceId` —— 本机新 ULID / 本机工作区；
 *     · `runtimeKey` —— 跟随全局默认 CLI（`'default'`，与新建智能体同一语义）；
 *     · `model` —— null（跟随本机全局模型配置）；
 *     · `memoryEnabled` —— false（与「新建的智能体」同一默认，分批第 259 批）；
 *     · `memory.jsonl` —— **包里有也不装**（记忆是本机专属，只有人能写）；
 *     · `workDir` —— null；`skillIds` —— 按 `sharedSkills` 对账到本机技能 id
 *       （已有同名技能直接复用，缺的才安装；旧包没有该字段时仍为空）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 名字只算一处（v2 的对账版）
 * ══════════════════════════════════════════════════════════════════
 *
 * 技能条目靠"名字由来源算出来，清单不许声明"（D236）；智能体没有"机器名"那层
 * 收敛（名字即身份，D164），所以清单条目**声明** name，装的时候拿包里的
 * `agent.json.name` 与它**对账**——不一致当场拒绝（`name_mismatch`）。界面拿
 * 声明名比"装没装过"，装出来的名字必须与它逐字相同，否则"已安装"检测会假绿。
 *
 * ══════════════════════════════════════════════════════════════════
 * 冲突与覆盖
 * ══════════════════════════════════════════════════════════════════
 *
 * 冲突按**目录 slug** 判（D231：目录名 = 名字的 slug；slug 是**多对一**的，
 * `写作员` 与 `写作 员` 算出同一个目录）——同名必然同目录，但同目录未必同名。
 * 有冲突且没显式覆盖 ⇒ `name_taken`（界面弹确认：拒绝 / 覆盖）。覆盖 = 用包
 * 里的内容**替换** agent.json + instructions.md + 独有技能，**memory.jsonl 永远
 * 不动**（记忆是使用者的数据，不是包的内容）。
 */

import { agentSkillOwner, type Store } from '@agentdeck/domain'
import { ulid, type Agent, type WorkspaceId } from '@agentdeck/protocol'
import {
  assertValidSkillName,
  resolveGithubTree,
  resolveLocalTree,
  resolvePayloadTree,
  resolvePayloadEntry,
  type ResolvedTree,
  type GitExec,
} from '@agentdeck/skill-source'
import { slugForAgentName } from '@agentdeck/store-file'
import { installSkillPayloads } from './skill-install.ts'
import { USER_ENTRIES } from './platform-member.ts'

/** 安装失败时的结构化错误（界面按 code 分支；`name_taken` 走确认框）。 */
export class AgentPackageError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'AgentPackageError'
    this.code = code
  }
}

export interface AgentPackageOutcome {
  agent: Agent
  /** 这次是覆盖（本机原本有个同目录的智能体，被换成了包里这一个）。 */
  overwritten: boolean
  /** 明确没装进来的东西及原因（包里的 memory.jsonl、二进制文件……）。 */
  ignored: Array<{ path: string; reason: string }>
  resolvedFrom: string
  sourceRef: string
  /** 随包携带的那些技能名（共享库技能会同步进技能库，其余落成独有技能）。 */
  includedSkills: Array<{ name: string }>
  /** 随包装成自带 subagent 定义的那些文件名（D530）。 */
  includedSubagents: Array<{ name: string }>
}

/** 一个包内技能的校验结果（`resolvePayloadEntry` 的产物）。 */
interface BundledSkill {
  name: string
  body: string
  files: Record<string, string>
  executable: string[]
}

/**
 * 安装一个智能体实体包。
 *
 * @param source   url（GitHub 目录链接）或 path（本地目录）。url 走 `resolveGithubTree`
 *   （出网白名单 / 限额与技能那条路同一套），path 走 `resolveLocalTree`。
 * @param declaredName  清单条目声明的名字；给了就与包里的 `agent.json.name` 对账。
 * @param overwrite  覆盖本机同目录智能体（保留记忆）。缺省 false。
 */
export async function installAgentPackage(input: {
  store: Store
  workspaceId: WorkspaceId
  source:
    | { kind: 'url'; value: string }
    | { kind: 'path'; value: string }
    | {
        kind: 'payload'
        value: string
        files: Record<string, string>
        executable?: string[]
      }
  declaredName: string | null
  overwrite: boolean
  gitExec?: GitExec
  githubToken: string | null
  /** 工作区配的 GitHub 加速器（D531：git clone 也走它——前缀模式，见 ResolveDeps.githubProxy）。 */
  githubProxy?: string | null
}): Promise<AgentPackageOutcome> {
  const { store, workspaceId, source, declaredName, overwrite } = input

  // ── 1. 取包（抓取规则在 @agentdeck/skill-source 一处）──
  const tree: ResolvedTree =
    source.kind === 'payload'
      ? resolvePayloadTree({
          files: source.files,
          executable: source.executable ?? [],
          sourceRef: source.value,
          resolvedFrom: `远端目录：${source.value.split('@')[0]}`,
        })
      : source.kind === 'url'
        ? await resolveGithubTree(source.value, {
            ...(input.gitExec ? { gitExec: input.gitExec } : {}),
            // ★ 可选依赖按"给了才给"展开（exactOptionalPropertyTypes 下
            //   直接传 undefined 是编译错误）。git 走加速器（前缀模式）或直连，
            //   配了 githubProxy 就带（与清单抓取同一份工作区设置）。
            ...(input.githubToken !== null ? { githubToken: input.githubToken } : {}),
            ...(input.githubProxy !== undefined && input.githubProxy !== null
              ? { githubProxy: input.githubProxy }
              : {}),
          })
        : await resolveLocalTree(source.value)

  // ── 2. 校验包形状（缺什么当场说清，不静默）──
  const rawAgent = tree.files['agent.json']
  if (rawAgent === undefined) {
    throw new AgentPackageError(
      'missing_agent_json',
      `包里没有 agent.json（目录里是：${tree.topLevelNames.join('、') || '（空）'}）。` +
        '智能体包 = agent.json + instructions.md（+ skills/）。',
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawAgent)
  } catch {
    throw new AgentPackageError('bad_agent_json', 'agent.json 不是合法 JSON。')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AgentPackageError('bad_agent_json', 'agent.json 必须是一个对象。')
  }
  const nameField = (parsed as { name?: unknown }).name
  if (typeof nameField !== 'string' || nameField.trim() === '') {
    throw new AgentPackageError(
      'bad_name',
      'agent.json 里要有 name（非空字符串）——名字即身份（D164），包不能匿名。',
    )
  }
  const agentName = nameField.trim()
  if (agentName.length > 100) {
    throw new AgentPackageError('bad_name', `name 太长了（上限 100 字符）。`)
  }
  if (declaredName !== null && declaredName !== agentName) {
    throw new AgentPackageError(
      'name_mismatch',
      `清单声明的名字是「${declaredName}」，包里的 agent.json.name 是「${agentName}」——` +
        '两者必须一致（界面拿声明名判断"装没装过"，装出来的名字对不上会假绿）。',
    )
  }
  const instructions = tree.files['instructions.md']
  if (instructions === undefined || instructions.trim() === '') {
    throw new AgentPackageError(
      'missing_instructions',
      '包里没有 instructions.md（或它是空的）。指令正文是一个智能体的身份，空身份装进来也不会干活。',
    )
  }
  const sharedSkillsField = (parsed as { sharedSkills?: unknown }).sharedSkills
  let sharedSkillNames: string[] = []
  if (sharedSkillsField !== undefined) {
    if (
      !Array.isArray(sharedSkillsField) ||
      sharedSkillsField.some((value) => typeof value !== 'string' || value.trim() === '') ||
      new Set(sharedSkillsField).size !== sharedSkillsField.length
    ) {
      throw new AgentPackageError(
        'bad_shared_skills',
        'agent.json 的 sharedSkills 必须是不重复的非空技能名数组。',
      )
    }
    sharedSkillNames = sharedSkillsField as string[]
  }

  // ── 3. 校验包内技能（skills/<名字>/SKILL.md——与库技能同一关）──
  const bundled: BundledSkill[] = []
  for (const rel of Object.keys(tree.files)) {
    const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(rel)
    if (match === null) continue
    const skillName = match[1]!
    try {
      assertValidSkillName(skillName, `包内技能名是「${skillName}」。`)
      const prefix = `skills/${skillName}/`
      const skillFiles: Record<string, string> = {}
      for (const [p, text] of Object.entries(tree.files)) {
        if (p.startsWith(prefix) && p !== rel) skillFiles[p.slice(prefix.length)] = text
      }
      const executable = tree.executable
        .filter((p) => p.startsWith(prefix))
        .map((p) => p.slice(prefix.length))
      const validated = resolvePayloadEntry({
        name: skillName,
        body: tree.files[rel]!,
        files: skillFiles,
        executable,
        sourceRef: tree.sourceRef,
      })
      bundled.push({
        name: validated.name,
        body: validated.body,
        files: validated.files,
        executable: validated.executable ?? [],
      })
    } catch (err) {
      if (err instanceof AgentPackageError) throw err
      const message = err instanceof Error ? err.message : String(err)
      throw new AgentPackageError('bad_bundled_skill', `包内技能 ${skillName} 不合格：${message}`)
    }
  }
  const bundledByName = new Map(bundled.map((skill) => [skill.name, skill]))
  for (const name of sharedSkillNames) {
    if (!bundledByName.has(name)) {
      throw new AgentPackageError(
        'bad_shared_skills',
        `agent.json 声明了共享技能「${name}」，但包里没有 skills/${name}/SKILL.md。`,
      )
    }
  }
  const sharedNames = new Set(sharedSkillNames)
  const exclusiveBundled = bundled.filter((skill) => !sharedNames.has(skill.name))

  // ── 3b. 校验包内 subagent 定义（agents/<名字>.toml|md——D530）──
  //   只认**顶层**文件：codex/claude 的加载器都是"目录下每个文件 = 一个 agent"，
  //   子目录与别的扩展名装进来 CLI 不读，等于死接口——这里就拦掉。内容格式
  //   （TOML 必填 name / MD 的 frontmatter）留给 CLI 兜底：坏文件 CLI 警告不加载，
  //   平台不做第二份解析（本仓库没有 TOML 解析器，复制语义得不偿失）。
  const bundledSubagents: Array<{ name: string; content: string }> = []
  for (const rel of Object.keys(tree.files)) {
    const match = /^agents\/([^/]+\.(?:toml|md))$/.exec(rel)
    if (match === null) continue
    const fileName = match[1]!
    const content = tree.files[rel]!
    if (content.trim() === '') {
      throw new AgentPackageError(
        'bad_bundled_subagent',
        `包内 subagent 定义 ${fileName} 是空的——空定义装进来 CLI 也读不出 agent。`,
      )
    }
    bundledSubagents.push({ name: fileName, content })
  }

  // ── 4. 冲突：按目录 slug 判（同名 ⇒ 同目录；slug 多对一，所以只按 slug 判）──
  const existing = await store.listAgents(workspaceId)
  const slug = slugForAgentName(agentName)
  const clash = existing.find((a) => slugForAgentName(a.name) === slug) ?? null
  if (clash !== null && !overwrite) {
    throw new AgentPackageError(
      'name_taken',
      `本机已有「${clash.name}」（目录 agents/${slug}）。同名/同目录一律拒绝写入，` +
        '避免覆盖你自己调好的智能体；确实要替换请确认覆盖（记忆会保留）。',
    )
  }

  // ── 4b. 共享库技能：本地缺的同步安装；已有同名技能只复用、不覆盖 ──
  const now = Date.now()
  const librarySkillIdByName = new Map(
    (await store.listSkills(workspaceId)).map((skill) => [skill.name, skill.id as string]),
  )
  const missingSharedSkills = bundled.filter(
    (skill) => sharedNames.has(skill.name) && !librarySkillIdByName.has(skill.name),
  )
  if (missingSharedSkills.length > 0) {
    const installed = await installSkillPayloads({
      store,
      workspaceId,
      payloads: missingSharedSkills.map((skill) => ({
        name: skill.name,
        body: skill.body,
        files: skill.files,
        executable: skill.executable,
        source: 'remote',
      })),
      overwrite: false,
      now,
    })
    if (installed.skipped.length > 0) {
      const skipped = installed.skipped[0]!
      throw new AgentPackageError(
        'bad_shared_skills',
        `共享技能「${skipped.name}」没能同步安装：${skipped.reason}`,
      )
    }
    for (const skill of installed.installed) {
      librarySkillIdByName.set(skill.name, skill.id as string)
    }
  }
  const sharedSkillIds = sharedSkillNames.map((name) => librarySkillIdByName.get(name)!)

  // ── 5. 落盘：本机字段在装的时候填（见文件头"什么不随包"）──
  const agent: Agent = {
    /*
     * ★ D532（实测订正）：覆盖重装**必须复用旧记录的 id**。
     *
     * 原来这里恒用 `ulid()` 新 id——覆盖重装在**新记录**上，旧记录原封不动
     * 留在列表里。于是：列表里出现两条同名智能体、检查更新（照旧记录的
     * packageRef）永远报有变化、界面看着旧记录 ⇒ "点覆盖后没有真正覆盖"。
     * 复用旧 id ⇒ insertAgent 是同一条记录整条更新，记忆目录（agents/<id>/）
     * 不动（保留记忆），列表里也只有一条。
     */
    id: clash !== null ? clash.id : (ulid() as Agent['id']),
    workspaceId,
    name: agentName,
    instructions,
    memoryEnabled: false,
    model: null,
    runtimeKey: 'default',
    workDir: null,
    skillIds: sharedSkillIds as Agent['skillIds'],
    env: {},
    reviewStandard: null,
    entries: [...USER_ENTRIES],
    // ★ 2026-12：**来源身份随包落库**（`packageRef`）——「检查更新」照它再取一次。
    //   覆盖重装时跟着新包更新（`insertAgent` 整条覆盖）。手建/内置的智能体没有。
    ...(source.kind === 'payload'
      ? {}
      : {
          packageRef: {
            source:
              source.kind === 'url'
                ? { kind: 'url' as const, value: source.value }
                : { kind: 'path' as const, value: source.value },
            sourceRef: tree.sourceRef,
            installedAt: now,
          },
        }),
    // ★ 覆盖时保留旧记录的创建时间（它不是包内容，是"这条记录何时进来"）。
    createdAt: clash !== null ? clash.createdAt : now,
    updatedAt: now,
  }
  await store.insertAgent(agent)

  const ignored: Array<{ path: string; reason: string }> = [...tree.ignored]
  // 包里有 memory.jsonl 也**不装**：记忆是本机专属（只有人能写），随包落盘等于
  // 把别人的经验冒充成使用者的——最安静的假数据。
  if (tree.files['memory.jsonl'] !== undefined) {
    ignored.push({ path: 'memory.jsonl', reason: '记忆是本机专属（只有人能写），不随包安装' })
  }

  // 覆盖时：摘掉包外遗留的独有技能与自带 subagent 定义（agent.json / instructions.md
  // 由 insertAgent 覆盖；memory.jsonl 不动）。老智能体的 id 随它的 agent.json 一起被替换。
  if (clash !== null) {
    const oldOwner = agentSkillOwner(clash.id)
    const existingSkillNames = await store.listExclusiveSkillNames(oldOwner)
    const bundledNames = new Set(exclusiveBundled.map((s) => s.name))
    for (const oldName of existingSkillNames) {
      if (!bundledNames.has(oldName)) await store.removeExclusiveSkill(oldOwner, oldName)
    }
    const existingSubagentNames = await store.listExclusiveSubagentNames(oldOwner)
    const bundledSubagentNames = new Set(bundledSubagents.map((s) => s.name))
    for (const oldName of existingSubagentNames) {
      if (!bundledSubagentNames.has(oldName)) await store.removeExclusiveSubagent(oldOwner, oldName)
    }
  }

  // 包内未声明为共享库技能的条目装成新智能体的独有技能（文件资产，不进技能库）。
  for (const skill of exclusiveBundled) {
    await store.writeExclusiveSkill(
      agentSkillOwner(agent.id),
      skill.name,
      skill.body,
      skill.files,
      skill.executable,
    )
  }

  // 包内 subagent 定义装成**新智能体**自带的定义（D530：run 时注入受管 home 的 agents/）
  for (const subagent of bundledSubagents) {
    await store.writeExclusiveSubagent(agentSkillOwner(agent.id), subagent.name, subagent.content)
  }

  return {
    agent,
    overwritten: clash !== null,
    ignored,
    resolvedFrom: tree.resolvedFrom,
    sourceRef: tree.sourceRef,
    includedSkills: bundled.map((s) => ({ name: s.name })),
    includedSubagents: bundledSubagents.map((s) => ({ name: s.name })),
  }
}
