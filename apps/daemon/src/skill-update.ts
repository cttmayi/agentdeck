/**
 * ══════════════════════════════════════════════════════════════════
 * 「从来源再取一次」——安装来的技能**更新**（D429）
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的原话（定这个功能的存在）：**「技能页，安装的技能缺少一个更新按钮，目前只有卸载」**。
 *
 * 于是这里要回答一个问题：**"更新"对一个技能到底意味着什么？**
 *
 * 库里一条技能只有三种来历（`Skill.source`）：
 *   · `local` / `remote`（安装来的）——外部内容，**重新装就行**。这条口径本来就是
 *     写死在 `/api/skills/:id/history` 那句拒绝里的（"只有「我提炼的」才有 git 历史，
 *     安装来的技能是外部内容，重新装就行"）。所以"更新" = **照它记录的来源再取一次**；
 *   · `mine`（自己提炼 / 平台生成）——**没有外部来源**可以回头取。使用者定：
 *     这种行**不画按钮**（界面上不出现点不动的按钮）。`canUpdateSkill()` 就是这条判据，
 *     `/api/skills` 一次算出 `updatable` 发给界面，界面不自己按前缀猜。
 *
 * ⚠️ 为什么"更新"不能靠 `Skill.version` 去远端目录比一比：版本号只有远端目录那条路
 *    才有，本机目录与 GitHub 装的都没有（实测库里 10/13 条 `version` 是 null）。
 *    所以判"有没有新版"的唯一办法是**真去取一次、逐文件比**——取回来一样就当没说。
 *
 * ⚠️ 覆盖是**直接**做的（使用者定："直接覆盖，用 toast 说一句"）。也就是说：使用者在
 *    展开行里点文件名改过的那份 `SKILL.md`，会被来源那份盖掉、不可恢复（`local`/`remote`
 *    没有 git 历史）。这是使用者的选择，不是遗漏——所以只在这里写明，不再加确认框。
 */
import { basename } from 'node:path'
import { extractSkillMeta } from '@agentdeck/agent-core'
import type { Store } from '@agentdeck/domain'
import type { Skill, WorkspaceId } from '@agentdeck/protocol'
import {
  resolveSkillSource,
  toSkillName,
  type ResolveDeps,
  type SkillSourceSpec,
} from '@agentdeck/skill-source'
import { scanSkillDir } from './local-skill-dirs.ts'
import { installSkillPayloads } from './skill-install.ts'

/**
 * 「这条技能能从来源更新」的判断：只看 `sourceRef` 的前缀，**不碰磁盘、不联网**
 * （列表每次打开都要算一遍，那里不能有 IO）。
 *
 * 认这三种：
 *   · `github:…`   —— 从 GitHub 装的（`skill-source` 给的溯源标识）
 *   · `localdir:…` —— 从本机技能目录拷进来的（D426）
 *   · `path:…`     —— 直接给一个本地路径装的（`resolveLocalPath` 的兜底标识）
 *
 * 认不得的（`mine:…`、老记录的 `remote:…` 兜底、null）→ 没有可回头的来源。
 */
const UPDATABLE_PREFIXES = ['github:', 'localdir:', 'path:'] as const

export function canUpdateSkill(skill: Pick<Skill, 'sourceRef'>): boolean {
  const ref = skill.sourceRef ?? ''
  return UPDATABLE_PREFIXES.some((p) => ref.startsWith(p))
}

/** 更新专用错误：来源没了 / 这条技能没有来源。与取包那套错误分开（语义不同）。 */
export type SkillUpdateErrorCode = 'no_source' | 'source_missing'

export class SkillUpdateError extends Error {
  readonly code: SkillUpdateErrorCode

  constructor(code: SkillUpdateErrorCode, message: string) {
    super(message)
    this.name = 'SkillUpdateError'
    this.code = code
  }
}

/**
 * 从一条技能的 `sourceRef` 反推出"再取一次"要用的**来源规格**。
 *
 * 三种来源各有一个坑，都是实测踩出来的：
 *
 * ① `localdir:` 记的可能是**技能自己的目录**，也可能是**扫描的那个根目录**。
 *    2026-11（D266）起新记录是前者；老记录（库里实测 6 条里有 5 条）仍是
 *    `localdir:/Users/ling/.claude/skills` 这种根。根目录不能直接当技能读（那里没有
 *    `SKILL.md`），得在它下面**再扫一遍**找到同名的那一条——`.codex/skills/.system/<名字>`
 *    那种两层布局也只能这么找（`scanSkillDir` 的深度规则与安装时同一份）。
 *
 * ② `github:` 的标识是给人看的（`github:owner/repo@ref:dir`），要拼回一个 URL
 *    才能再取。`@default` 表示"当时没指定 ref"（仓库默认分支）——拼 URL 时写 `HEAD`，
 *    GitHub 的 contents API 认它。
 *
 * ③ 名字必须**原样带下去**（`options.name`）：本地目录的目录名可能收敛成另一个
 *    名字（`toSkillName`），更新时若让它重新派生，同一条技能会变成另一个名字
 *    的两条（一条旧的留在库里、一条新的进来）。
 */
export async function updateSourceOf(skill: Skill): Promise<{ spec: SkillSourceSpec; from: string }> {
  const ref = skill.sourceRef ?? ''

  if (ref.startsWith('github:')) {
    const spec = specFromGithubRef(ref)
    if (spec === null) {
      throw new SkillUpdateError(
        'source_missing',
        `「${skill.name}」记录的来源读不出 GitHub 仓库：${ref}`,
      )
    }
    return { spec, from: ref }
  }

  const dirRef = ref.startsWith('localdir:')
    ? ref.slice('localdir:'.length)
    : ref.startsWith('path:')
      ? ref.slice('path:'.length)
      : null
  if (dirRef === null) {
    throw new SkillUpdateError(
      'no_source',
      `「${skill.name}」没有可更新的来源（它记录的来源是「${ref === '' ? '空' : ref}」）。` +
        `只有从 GitHub / 本机目录装进来的技能能更新；自己提炼的没有外部来源。`,
    )
  }

  const dir = await resolveSourceDir(dirRef, skill.name)
  return {
    // ★ `sourceRef` 原样带回去：更新**不该改写这条技能的来历标记**（老记录仍是老格式，
    //   界面上的「来源」那一行也就不会因为点了一次更新而变样）。
    spec: { kind: 'path', path: dir, sourceRef: ref },
    from: ref,
  }
}

/** `github:owner/repo@ref[:dir]` → 一个能重新解析的 URL。解析不出返回 null。 */
export function specFromGithubRef(ref: string): SkillSourceSpec | null {
  const body = ref.slice('github:'.length)
  const at = body.lastIndexOf('@')
  if (at <= 0) return null // 没有 `@` ⇒ 不是一个完整的标识
  const ownerRepo = body.slice(0, at)
  const rest = body.slice(at + 1)
  const slash = ownerRepo.indexOf('/')
  if (slash <= 0 || slash === ownerRepo.length - 1) return null
  const owner = ownerRepo.slice(0, slash)
  const repo = ownerRepo.slice(slash + 1)
  // ⚠️ 用**第一个** `:` 切 ref 与目录：GitHub 的分支名不能带 `:`，目录名可以。
  const colon = rest.indexOf(':')
  const refPart = colon === -1 ? rest : rest.slice(0, colon)
  const dir = colon === -1 ? '' : rest.slice(colon + 1)

  const base = `https://github.com/${owner}/${repo}`
  // 当时没指定 ref ⇒ 走仓库默认分支（API 认 `HEAD`）
  const branch = refPart === '' || refPart === 'default' ? 'HEAD' : refPart
  if (branch === 'HEAD' && dir === '') return { kind: 'url', url: base }
  return { kind: 'url', url: `${base}/tree/${branch}${dir === '' ? '' : `/${dir}`}` }
}

/**
 * 找出这个技能**现在**在来源里的目录。
 *
 * 记的是技能自己的目录（`…/<名字>`）就用它；记的是根目录就在根下面扫一遍。
 * 找不到时**说清是哪一步空的**——"来源目录还在、但里面已经没有这条技能了"与
 * "那个目录整个不在了"是两件事，处理办法也不同（一个是这条技能被删了，一个是盘挂了/换机器了）。
 */
async function resolveSourceDir(dirRef: string, name: string): Promise<string> {
  if (basename(dirRef) === name || toSkillName(basename(dirRef)) === name) return dirRef

  const scan = await scanSkillDir(dirRef)
  // ★ D434：`missing`（整条盘上都没有）与 `error`（有但读不了）是两件事，分开说——
  //   "盘挂了 / 换机器了"和"权限没了"要做的处置不同。
  if (scan.missing) {
    throw new SkillUpdateError('source_missing', `来源目录不存在了：${dirRef}`)
  }
  if (scan.error !== null) {
    throw new SkillUpdateError('source_missing', `来源目录读不了：${dirRef}（${scan.error}）`)
  }
  const hit = scan.found.find((e) => e.name === name || toSkillName(e.name) === name)
  if (!hit) {
    throw new SkillUpdateError(
      'source_missing',
      `来源目录里已经没有「${name}」了：${dirRef}`,
    )
  }
  return hit.dir
}

/** 一份技能的内容（正文 + 支持文件），比较与覆盖都以它为形状。 */
interface Content {
  body: string
  files: Record<string, string>
  exec: Set<string>
}

function contentOfSkill(skill: Skill): Content {
  return {
    body: skill.body,
    files: (skill.files ?? {}) as Record<string, string>,
    exec: new Set(skill.executable ?? []),
  }
}

/**
 * 逐文件比：**先摘成一张平的 path → 内容表再比**（`SKILL.md` 与支持文件在同一张表里
 * 才看得出"正文改了"与"附件改了"的区别，否则正文那条永远数不进"几个文件"）。
 */
export function diffSkillContent(
  current: Content,
  incoming: Content,
): { changed: boolean; added: string[]; modified: string[]; removed: string[] } {
  const flat = (c: Content): Record<string, string> => ({ 'SKILL.md': c.body, ...c.files })
  const a = flat(current)
  const b = flat(incoming)
  const added: string[] = []
  const modified: string[] = []
  const removed: string[] = []
  for (const path of Object.keys(b)) {
    if (!(path in a)) added.push(path)
    else if (a[path] !== b[path]) modified.push(path)
    // ★ 只有可执行位变了也算"改了"（脚本从 `+x` 变回 644 是实测踩过的坑，
    //   见 `Skill.executable`）——否则这种更新会被判成"没变化"而静默跳过。
    else if (current.exec.has(path) !== incoming.exec.has(path)) modified.push(path)
  }
  for (const path of Object.keys(a)) if (!(path in b)) removed.push(path)
  const order = (p: string): number => (p === 'SKILL.md' ? -1 : 0)
  const sort = (list: string[]): string[] => list.sort((x, y) => order(x) - order(y) || x.localeCompare(y))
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

/** 一次更新的结果（`POST /api/skills/:id/update` 的回应，界面拿它说 toast）。 */
export interface SkillUpdateOutcome {
  /** 来源那份与库里刚才那份**不一样**吗（false = 已是最新，没有写盘）。 */
  changed: boolean
  /** 实际写盘了没有（现在恒等于 `changed`，留着是因为界面要能分开说"最新/已更新"）。 */
  applied: boolean
  /** 来源解析到了哪里（人可读：`owner/repo@ref:dir` 或绝对路径）。 */
  resolvedFrom: string
  /** 写回去的来源标识（与更新前**相同**——更新不改来历）。 */
  sourceRef: string
  added: string[]
  modified: string[]
  removed: string[]
}

/**
 * 更新一条技能：**取 → 比 → 不一样就覆盖**。
 *
 * `apply: false` 只比不写（测试与"到底有没有新版"用；界面上没有这个开关，
 * 因为使用者选的是"直接覆盖"）。
 */
export async function updateSkillFromSource(input: {
  store: Store
  workspaceId: WorkspaceId
  skill: Skill
  deps?: ResolveDeps
  apply: boolean
  now: number
}): Promise<SkillUpdateOutcome> {
  const { store, workspaceId, skill, deps = {}, apply, now } = input
  const source = await updateSourceOf(skill)
  const resolved = await resolveSkillSource(source.spec, { name: skill.name }, deps)
  const diff = diffSkillContent(contentOfSkill(skill), {
    body: resolved.body,
    files: resolved.files,
    exec: new Set(resolved.executable ?? []),
  })

  const outcome: SkillUpdateOutcome = {
    ...diff,
    applied: false,
    resolvedFrom: resolved.resolvedFrom,
    sourceRef: resolved.sourceRef,
  }
  if (!diff.changed || !apply) return outcome

  const result = await installSkillPayloads({
    store,
    workspaceId,
    payloads: [
      {
        name: skill.name,
        // 正文里没写 description 时**保留原来那句**：更新是为了拿到新内容，
        // 不是为了把列表里的说明抹掉（抹掉之后使用者只会看到"没有说明"）。
        description: extractSkillMeta(resolved.body).description ?? skill.description ?? null,
        body: resolved.body,
        files: resolved.files,
        ...(resolved.executable && resolved.executable.length > 0
          ? { executable: resolved.executable }
          : {}),
        // ★ 来历**原样保留**：更新不是重新装一条，而是把这条的内容换成来源那份。
        //   `source` 决定它算"外部内容"还是"自己提炼的"，`version` 是远端目录给的
        //   那个版本号——两者都不该因为一次更新而变。
        source: skill.source,
        sourceRef: resolved.sourceRef,
        version: skill.version ?? null,
      },
    ],
    overwrite: true,
    preserveSkillPack: true,
    now,
  })

  const installed = result.installed[0]
  if (!installed) {
    const why = result.skipped[0]?.reason ?? '写库被跳过（没有给出原因）'
    throw new SkillUpdateError('source_missing', `「${skill.name}」更新没有写进去：${why}`)
  }
  outcome.applied = true
  return outcome
}
