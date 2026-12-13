/**
 * ══════════════════════════════════════════════════════════════════
 * 「从来源再取一次」——实体包装进来的智能体**检查更新**（2026-12）
 * ══════════════════════════════════════════════════════════════════
 *
 * 与技能 D429 同一思路：**真去取一次、逐文件比**（不靠版本号——版本号只有远端
 * 目录那条路有，GitHub / 本机目录装的都没有；判"有没有新版"的唯一办法就是比
 * 内容，取回来一样就当没说）。
 *
 * 比的对象是**包内容**（agent.json 的 name、instructions.md、skills/**）；本机
 * 设置（runtimeKey / model / memoryEnabled）与记忆（memory.jsonl）**不参与**——
 * 它们是本机状态，不是包的内容（`agent-package.ts` 文件头"什么不随包"）。
 *
 * ⚠️ 与 D515 的边界（为什么这次"检查更新"没跟 D515 一起撤）：
 *   D515 撤的是「往已有智能体里装技能包」的入口（内容由使用者/AI 产生，落盘就是
 *   普通文件，不需要平台入口）；本批是**实体包装入**那条路（内容由外部来源产生，
 *   来源可追溯）——「检查更新」只回答"来源那份包与装进来的包内容有没有差异"，
 *   **只比不写**，改不改由使用者确认后走覆盖重装（保留记忆）。
 *
 * ⚠️ 为什么"比 name"而不是比 agent.json 原文：本机没有存 agent.json 原文（包的
 *   agent.json 只带 name，落盘时拆成 Agent.name），原文比对会拿格式差异（缩进/
 *   键序）当"有变化"——语义上装进来的就是 name 这一个字段，所以比 name。
 */
import { agentSkillOwner, type Store } from '@agentdeck/domain'
import type { Agent } from '@agentdeck/protocol'
import {
  resolveGithubTree,
  resolveLocalTree,
  SkillSourceError,
  type ResolvedTree,
  type ResolveDeps,
  type GitExec,
} from '@agentdeck/skill-source'

/** 更新专用错误：没装过实体包 / 来源读不到。与取包那套错误分开（语义不同）。 */
export type AgentPackageUpdateErrorCode = 'no_source' | 'source_missing' | 'bad_package'

export class AgentPackageUpdateError extends Error {
  readonly code: AgentPackageUpdateErrorCode

  constructor(code: AgentPackageUpdateErrorCode, message: string) {
    super(message)
    this.name = 'AgentPackageUpdateError'
    this.code = code
  }
}

/** 一次检查更新的结果（`POST /api/agents/:id/package/check-update` 的回应）。 */
export interface AgentPackageUpdateOutcome {
  /** 来源那份包与装进来的包内容**不一样**吗（false = 已是最新）。 */
  changed: boolean
  added: string[]
  modified: string[]
  removed: string[]
  /** 来源解析到了哪里（人可读：`owner/repo@ref:dir` 或绝对路径）。 */
  resolvedFrom: string
  /** 来源这次解析到的引用（GitHub commit；本地路径目录）。 */
  sourceRef: string
  /**
   * ★ 这次检查实际读的来源（= `packageRef.source`）。
   *
   * 为什么带出去：界面「检查更新 → 确认覆盖」原来用**清单条目声明的来源**
   * （`entry.source`）重装——而检查更新看的是 `packageRef` 记的来源，两者可以
   * 不同（手输路径装过、清单后来推导出 GitHub 地址之类）。那会让"检查的是 A、
   * 装的是 B"，装完再检查还报有变化（来源不一致的典型症状）。
   * 覆盖重装必须用**检查更新实际读的那份来源**。
   */
  source: { kind: 'url'; value: string } | { kind: 'path'; value: string }
}

/** 一条智能体的"包内容"（比的对象；本机设置与记忆不在这里）。 */
interface PackageContent {
  /** 相对包根的路径 → 内容（`agent.json` 的值 = name 语义等价串）。 */
  paths: Record<string, string>
  /** 该带可执行位的相对路径（脚本从 `+x` 变回 644 也算"改了"）。 */
  exec: Set<string>
}

function contentOfAgent(agent: Agent, store: Store): Promise<PackageContent> {
  return (async () => {
    const paths: Record<string, string> = {
      // agent.json 没存原文，比 name（见文件头）
      'agent.json': agent.name,
      'instructions.md': agent.instructions,
    }
    const exec = new Set<string>()
    const skills = await store.listExclusiveSkills(agentSkillOwner(agent.id))
    for (const skill of skills) {
      const prefix = `skills/${skill.name}/`
      paths[`${prefix}SKILL.md`] = skill.body
      for (const [rel, text] of Object.entries(skill.files ?? {})) {
        paths[`${prefix}${rel}`] = text
      }
      for (const rel of skill.executable ?? []) exec.add(`${prefix}${rel}`)
    }
    // ★ D530：自带 subagent 定义（agents/<文件名>）也是包内容的一部分——
    //   来源多了/改了它，检查更新必须报得出来（否则"来源加了 subagent 定义"
    //   会像这次 pstack 一样被当成"已是最新"）。
    const owner = agentSkillOwner(agent.id)
    for (const name of await store.listExclusiveSubagentNames(owner)) {
      const content = await store.getExclusiveSubagent(owner, name)
      if (content !== null) paths[`agents/${name}`] = content
    }
    return { paths, exec }
  })()
}

function contentOfTree(tree: ResolvedTree, agentName: string): PackageContent {
  const paths: Record<string, string> = {}
  const exec = new Set<string>()
  for (const [rel, text] of Object.entries(tree.files)) {
    // ★ 只摊"装的时候真正落盘的部分"：agent.json / instructions.md / skills/** /
    //   agents/**（D530 的 subagent 定义）。包内顶层支持文件（scripts/ 等）目前
    //   **安装时不落盘**（Agent 没有 files 字段，见 agent-package.ts）——它们不在
    //   "装进来的内容"里，摊进来会把"来源多了个文件"误报成新增（本机从来就没有它）。
    if (
      rel === 'agent.json' ||
      rel === 'instructions.md' ||
      rel.startsWith('skills/') ||
      rel.startsWith('agents/')
    ) {
      paths[rel] = text
    }
  }
  for (const rel of tree.executable) {
    if (rel.startsWith('skills/') || rel.startsWith('agents/')) exec.add(rel)
  }
  // agent.json 比 name：来源包的 name 与装进来的 name 不同 ⇒ modified（见文件头）。
  const rawAgent = tree.files['agent.json']
  if (rawAgent === undefined) {
    throw new AgentPackageUpdateError('bad_package', '来源那份包里没有 agent.json——包坏了。')
  }
  let nameField: unknown
  try {
    nameField = (JSON.parse(rawAgent) as { name?: unknown }).name
  } catch {
    throw new AgentPackageUpdateError('bad_package', '来源那份包的 agent.json 不是合法 JSON——包坏了。')
  }
  if (typeof nameField !== 'string' || nameField.trim() === '') {
    throw new AgentPackageUpdateError('bad_package', '来源那份包的 agent.json 里没有 name——包坏了。')
  }
  paths['agent.json'] = nameField.trim()
  const instructions = tree.files['instructions.md']
  if (instructions === undefined || instructions.trim() === '') {
    throw new AgentPackageUpdateError(
      'bad_package',
      '来源那份包里没有 instructions.md（或它是空的）——包坏了。',
    )
  }
  paths['instructions.md'] = instructions
  return { paths, exec }
}

/**
 * 逐文件比：**先摘成一张平的 path → 内容表再比**（与技能 `diffSkillContent` 同一
 * 思路）。可执行位变了也算"改了"（脚本从 `+x` 变回 644 是实测踩过的坑）。
 */
export function diffPackageContent(
  current: PackageContent,
  incoming: PackageContent,
): { changed: boolean; added: string[]; modified: string[]; removed: string[] } {
  const a = current.paths
  const b = incoming.paths
  const added: string[] = []
  const modified: string[] = []
  const removed: string[] = []
  for (const path of Object.keys(b)) {
    if (!(path in a)) added.push(path)
    else if (a[path] !== b[path]) modified.push(path)
    else if (current.exec.has(path) !== incoming.exec.has(path)) modified.push(path)
  }
  for (const path of Object.keys(a)) if (!(path in b)) removed.push(path)
  const sort = (list: string[]): string[] => list.sort((x, y) => x.localeCompare(y))
  sort(added)
  sort(modified)
  sort(removed)
  return {
    changed: added.length + modified.length + removed.length > 0,
    added,
    modified,
    removed,
  }
}

/**
 * 检查一条智能体有没有包内容更新：**取 → 比**（只比不写；应用由界面确认后走
 * 现有覆盖安装路 `POST /api/agents/install` 带 overwrite，那里保留记忆）。
 */
export async function checkAgentPackageUpdate(input: {
  store: Store
  agent: Agent
  deps?: ResolveDeps
}): Promise<AgentPackageUpdateOutcome> {
  const { store, agent, deps = {} } = input
  const ref = agent.packageRef
  if (ref === undefined) {
    throw new AgentPackageUpdateError(
      'no_source',
      `「${agent.name}」不是从实体包装的（没有 packageRef），没有可检查的来源。`,
    )
  }

  // 来源直接记在 packageRef（输入源 url/path），**不需要反推**——与技能
  // （只记 sourceRef 字符串、要拼回 URL）比，智能体这边简单一截。
  let tree: ResolvedTree
  try {
    tree =
      ref.source.kind === 'url'
        ? await resolveGithubTree(ref.source.value, {
            ...(deps.gitExec ? { gitExec: deps.gitExec } : {}),
            ...(deps.githubToken !== undefined && deps.githubToken !== null
              ? { githubToken: deps.githubToken }
              : {}),
            // ★ 检查更新与装包走同一条路：配了加速器就同样走（前缀模式）。
            ...(deps.githubProxy !== undefined && deps.githubProxy !== null
              ? { githubProxy: deps.githubProxy }
              : {}),
          })
        : await resolveLocalTree(ref.source.value)
  } catch (err) {
    if (err instanceof SkillSourceError) {
      // ⚠️ 来源没了**如实说**，不许报"已是最新"——"读不到"与"没变化"是两件事。
      throw new AgentPackageUpdateError(
        'source_missing',
        `来源读不到：${err.message}`,
      )
    }
    throw err
  }

  const current = await contentOfAgent(agent, store)
  const incoming = contentOfTree(tree, agent.name)
  const diff = diffPackageContent(current, incoming)
  return {
    ...diff,
    resolvedFrom: tree.resolvedFrom,
    sourceRef: tree.sourceRef,
    // ★ 覆盖重装要用**检查更新实际读的来源**（不是清单条目的来源，见类型注释）。
    source:
      ref.source.kind === 'url'
        ? { kind: 'url', value: ref.source.value }
        : { kind: 'path', value: ref.source.value },
  }
}
