/**
 * **候选智能体**：读聊天工作目录里的 `agent-draft/<岗位名>/`，校验，给界面用（2026-11，D256）。
 *
 * 与「候选编排」（`workflow-candidate.ts`）**同一张图纸**（D255 定的那张）：
 *
 *   <工作目录>/agent-draft/<岗位名>/
 *     agent.json          { name?, runtimeKey? }
 *     instructions.md     那段唯一正文
 *     skills/<技能名>/SKILL.md   可选：它自己带的配套技能（可以 0 条）
 *     skills/<技能名>/…          可选：它的支持文件（脚本 / 参考文档，只收文本）
 *     agents/<名字>.toml|md      可选：它自带的 subagent 定义（D536，与 D530 的安装路径同一形状）
 *
 * 入库 = **校验 + 建智能体 + 落独有技能 + 落 subagent 定义**（`agent-adopt.ts`），没有中间格式。
 *
 * ⚠️ 与 D109 那一版的区别：产物从"一张岗位卡 md + `skill/` 目录"换成"存储形状的目录"。
 *   为什么不翻译：翻译就有两处形状要同步；而落库本来就是"建一个 `agents/<名字>/` 目录"，
 *   两边同构之后入库只是"搬"。
 *
 * 校验纪律与候选编排一致：**确定错的一定拒**（缺正文 / 名字不合法 / 技能 frontmatter 缺项 /
 * runtime 不认识 / subagent 定义是空文件），**不确定的只提示**（`runtimeKey` 没写 = 跟随
 * 工作区默认，合法）。
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { readSkillDirTree } from './skill-draft.ts'
import { join } from 'node:path'
// ★★ D329：判据与拆 frontmatter 收进 `skill-draft.ts`（沉淀 / 聊天候选 / 这里三处共用一份）
import { checkSkillMd } from './skill-draft.ts'
import { AGENT_DRAFT_DIR } from './agent-maker.ts'
import { RUNTIMES } from '@agentdeck/agent-core'
import { isExecutableSkillFile } from '@agentdeck/protocol'

/** 候选包里自带 subagent 定义的那个子目录（`agent-draft/<名>/agents/`，D536）。 */
export const CANDIDATE_SUBAGENT_DIR = 'agents'

/*
 * 支持文件的单文件上限。
 *
 * ★★ D536（使用者：「定位可以改一下，它本质就是帮助用户生成智能体用的」＋
 *   「我现在想要的是"生成者能造多技能智能体"」）：**64 KiB → 1 MiB**。
 *
 * 64 KiB 那档是"生成者随手写一两个小脚本"的时代的数——而真从仓库搬一套技能进来时，
 * 一条参考文档/语料很容易过线（实测 pstack：60 条技能里有 9 个文本文件超 64 KiB，
 * 最大 257 KiB），过线的文件只会被记成"没带上"，技能就残了。
 * 二进制仍然不收（全站口径：技能只收文本，`files` 就是 `Record<string, string>`），
 * 文件数仍有 `MAX_SUPPORT_FILES`（2000，与技能库同一条）兜底。
 */
const SKILL_SUPPORT_MAX_BYTES = 1024 * 1024

/** 一条候选里带的配套技能。 */
export interface AgentCandidateSkill {
  name: string
  /** `SKILL.md` 原文（落库时与安装同一关再验一遍）。 */
  body: string
  description: string
  /**
   * 支持文件：相对路径 → UTF-8 文本（`scripts/pick.mjs`、`references/x.md` …）。
   *
   * ★★ D393：以前这里只有正文，于是**智能体的配套技能带不了脚本**——生成者写了
   * `skills/<名>/scripts/x.mjs`，预检读不到、入库也写不下去（`writeExclusiveSkill`
   * 只收了 body）。而库技能与编排内建智能体的技能**一直都能带**（D288：adopt 是整目录搬），
   * 差得没有理由。现在按同一份读器（`readSkillDirTree`）把整棵树收进来。
   */
  files: Record<string, string>
  /**
   * ★★ D536：这些支持文件**该带可执行位**（源目录上 `chmod +x` 过的那些）。
   *
   * 为什么现在要：从仓库整棵搬进来的技能带 `scripts/*.sh`，`cp -R` 保留了 mode，
   * 而候选包此前只搬文本、把 mode 丢了——落库后模型 `./x.sh` 会 `permission denied`
   * （安装路径早就有这份名单，见 `resolvePayloadEntry` 的 `executable`）。同一条口径。
   */
  executable: string[]
}

/**
 * ★★ D536：候选包里**自带的 subagent 定义**（`agents/<名字>.toml|md`）。
 *
 * 与安装路径（D530）同一张图纸：codex 读 `.toml`、claude 读 `.md`，载体是
 * `<dataDir>/agents/<名字>/agents/` 下的**平铺文件**；run 时按扩展名分流注入受管 home。
 *
 * 为什么生成者这条路上必须有它：pstack 那类"团队式"智能体，真正的分工写在
 * subagent 定义里。少了这一节，生成出来的智能体看着一样、干活的形状全不一样，
 * 而且**没有任何提示**（以前这里连读都不读）。
 */
export interface AgentCandidateSubagent {
  /** 文件名（`poteto-agent.toml`；落库时原样写进 `agents/`）。 */
  fileName: string
  /** 文件正文（TOML 或 Markdown；格式对不对交给 CLI，平台不做第二份解析）。 */
  content: string
}

export interface AgentCandidateProblem {
  level: 'error' | 'warn'
  message: string
}

/** 预检结果（也直接进对话详情给界面画卡片）。 */
export interface AgentCandidate {
  /** 子目录名（入库时原样传回）。 */
  dir: string
  name: string
  /** 指令前两行（卡片上"这是个什么人"）。 */
  instructionsPreview: string
  /** 指令字数（卡片上"有多长"）。 */
  instructionsChars: number
  runtimeKey: string
  skills: AgentCandidateSkill[]
  /**
   * ★★ D536：自带 subagent 定义（`agents/*.toml|md`）。0 条是常态。
   * ⚠️ 界面只读 `fileName`——正文留在服务端，落库时才用。
   */
  subagents: AgentCandidateSubagent[]
  problems: AgentCandidateProblem[]
  /** 绝对路径（"打开目录"用）。 */
  absDir: string
}

/**
 * ★★ D536：**发给界面的那一份**（候选的"卡片视图"）。
 *
 * 为什么要有这一步：多技能智能体的候选里，`skills[].body` + `skills[].files` 是
 * **全部正文**——一个从仓库搬来的包（pstack：60 条技能 / 609 个文件 / 5.2 MB）会把对话详情
 * 撑成 5 MB 的 JSON，而卡片上一共只用得到「技能名、描述、支持文件几个」。
 * 入库时 `agent-adopt` 本来就会**重新从磁盘读一遍**（它拿的是完整数据），
 * 所以正文没有必要过网。
 *
 * 保留：`name` / `description` / `fileCount`（卡片要显示的事实）。
 */
export interface AgentCandidateSkillView {
  name: string
  description: string
  /** 支持文件数（卡片上"支持文件 N 个"）。 */
  fileCount: number
}

export interface AgentCandidateSubagentView {
  fileName: string
}

export type AgentCandidateView = Omit<AgentCandidate, 'skills' | 'subagents'> & {
  skills: AgentCandidateSkillView[]
  subagents: AgentCandidateSubagentView[]
}

/**
 * 把一条候选收成**线上形状**（去掉全部正文与支持文件内容）。
 *
 * ⚠️ 两处发候选的地方（对话详情 `agentCandidates`、`GET …/agent-candidates`）都必须过它：
 *    一处过一处不过，就会"打开对话 5 MB、刷新一下 2 KB"，而且看不出哪份是准的。
 */
export function agentCandidateView(c: AgentCandidate): AgentCandidateView {
  const { skills, subagents, ...rest } = c
  return {
    ...rest,
    skills: skills.map((s) => ({
      name: s.name,
      description: s.description,
      fileCount: Object.keys(s.files).length,
    })),
    subagents: subagents.map((s) => ({ fileName: s.fileName })),
  }
}

/** 名字上限（与 `POST /api/agents` 同一条）。 */
export const AGENT_NAME_MAX = 100

/** 列出候选目录（一个候选 = 一个**目录**；`agent-draft.md` 那种老文件不算）。 */
export async function listAgentCandidateDirs(workDir: string): Promise<string[]> {
  const root = join(workDir, AGENT_DRAFT_DIR)
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return []
  }
  const out: string[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    try {
      if ((await stat(join(root, name))).isDirectory()) out.push(name)
    } catch {
      // 读不到就跳过（坏一条不牵连别的）
    }
  }
  out.sort((a, b) => a.localeCompare(b))
  return out
}

/**
 * 读一个候选并校验。
 *
 * 不抛错：读不到的东西一律变成 `problems` 里的一条 `error`（界面照原样说）。
 */
export async function readAgentCandidate(workDir: string, dir: string): Promise<AgentCandidate> {
  const absDir = join(workDir, AGENT_DRAFT_DIR, dir)
  const problems: AgentCandidateProblem[] = []
  let name = dir
  let runtimeKey = 'default'
  let instructions = ''

  // ── ① agent.json（可缺：名字就是目录名）──
  let json: Record<string, unknown> | null = null
  try {
    const raw = await readFile(join(absDir, 'agent.json'), 'utf8')
    try {
      const parsed = JSON.parse(raw) as unknown
      json = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
      if (json === null) problems.push({ level: 'error', message: 'agent.json 不是对象' })
    } catch (err) {
      problems.push({
        level: 'error',
        message: `agent.json 不是合法 JSON：${err instanceof Error ? err.message : String(err)}`,
      })
    }
  } catch {
    json = null // 没有 agent.json：用目录名，合法
  }
  if (json !== null) {
    const declared = typeof json['name'] === 'string' ? json['name'].trim() : ''
    if (declared !== '' && declared !== dir) {
      problems.push({
        level: 'error',
        message: `目录叫「${dir}」，但 agent.json 里的 name 是「${declared}」（两者要一致）`,
      })
    }
    if (declared !== '') name = declared
    const key = typeof json['runtimeKey'] === 'string' ? json['runtimeKey'].trim() : ''
    if (key !== '') runtimeKey = key
  }
  if (name.trim() === '') problems.push({ level: 'error', message: '岗位名不能为空' })
  else if (name.length > AGENT_NAME_MAX) {
    problems.push({ level: 'error', message: `岗位名太长（${name.length} 字，上限 ${AGENT_NAME_MAX}）` })
  }

  // ── ② instructions.md（唯一的那段正文，必填）──
  try {
    instructions = await readFile(join(absDir, 'instructions.md'), 'utf8')
  } catch {
    problems.push({ level: 'error', message: '缺 instructions.md（那段唯一正文）' })
  }
  if (instructions.trim() === '') {
    if (instructions !== '') problems.push({ level: 'error', message: 'instructions.md 是空的' })
    else problems.push({ level: 'error', message: '缺 instructions.md（那段唯一正文）' })
  }

  // ── ③ skills/<技能名>/SKILL.md（可选，但写了就得合格）──
  const skills: AgentCandidateSkill[] = []
  try {
    for (const s of await readdir(join(absDir, 'skills'))) {
      if (s.startsWith('.')) continue
      let base: string
      try {
        base = join(absDir, 'skills', s)
        if (!(await stat(base)).isDirectory()) continue
      } catch {
        continue
      }
      // ★★ D393：整棵树一起读（正文 + 支持文件），与技能生成者/沉淀那边同一个读器
      const tree = await readSkillDirTree(base, {
        maxFileBytes: SKILL_SUPPORT_MAX_BYTES,
      })
      const body = tree.files['SKILL.md'] ?? ''
      // 文件在不在要单独判：`readSkillDirTree` 会把"二进制 / 太大"的 SKILL.md 也跳过，
      // 那时说"没有 SKILL.md"是假话（它明明在，只是内容不对）
      let hasSkillMd = true
      try {
        await stat(join(base, 'SKILL.md'))
      } catch {
        hasSkillMd = false
      }
      if (!hasSkillMd) {
        problems.push({
          level: 'error',
          message: `技能目录 \`skills/${s}/\` 里没有 SKILL.md`,
        })
        continue
      }
      /*
       * ★★ D329：判据在 `skill-draft.ts`（与沉淀的产物预检、聊天候选同一份）；这里只定轻重
       * 与话术。配套技能是要**跟着智能体一起入库**的，所以一条不对就拦（`error` + `continue`），
       * 与"预检只提示"那一族相反——这是有意的差（见 `skill-draft.ts` 头注释）。
       */
      const { parsed, issues } = checkSkillMd(body)
      const first = issues[0]
      if (first !== undefined) {
        const message =
          first === 'no-frontmatter'
            ? `技能 \`${s}\` 的 SKILL.md 缺 frontmatter（第一行必须是 \`---\`）`
            : first === 'no-name'
              ? `技能 \`${s}\` 的 frontmatter 缺 \`name\``
              : first === 'bad-name'
                ? `技能 \`${s}\` 的 name 必须是 kebab-case（现在是「${parsed.name}」）`
                : `技能 \`${s}\` 的 frontmatter 缺 \`description\`（模型靠它决定何时加载）`
        problems.push({ level: 'error', message })
        continue
      }
      if (body.trim() === '') {
        problems.push({ level: 'error', message: `技能 \`${s}\` 是空的` })
        continue
      }
      const files: Record<string, string> = {}
      for (const [rel, text] of Object.entries(tree.files)) {
        if (rel === 'SKILL.md') continue // 正文单独给（下面拆出来的是同一份）
        files[rel] = text
      }
      for (const [rel, why] of Object.entries(tree.skipped)) {
        // 二进制 / 太大 / 太深：**没带上**是事实，不是失败（技能只收文本），
        // 但必须让生成者看得见——否则它会以为脚本已经跟着走了
        problems.push({ level: 'warn', message: `技能 \`${s}\` 的 ${rel} 没带上（${why}）` })
      }
      /*
       * ★★ D536：可执行位。源目录上 +x 过的脚本（`cp -R` 搬过来的也保住了 mode）
       *   要一路带到落库——少了它，模型 `./x.sh` 直接 permission denied。
       *   判定与安装路径同一个口径：源文件的 `mode & 0o111`，外加 protocol 的
       *   `isExecutableSkillFile` 兜底（扩展名像脚本的也算），两边各算一次必然漂。
       */
      const executable: string[] = []
      for (const rel of Object.keys(files)) {
        const byMode = await stat(join(base, rel))
          .then((info) => (info.mode & 0o111) !== 0)
          .catch(() => false)
        if (byMode || isExecutableSkillFile(rel, null)) executable.push(rel)
      }
      skills.push({
        name: parsed.name,
        body,
        description: parsed.description,
        files,
        executable,
      })
    }
  } catch {
    // 没有 skills/ = 配套技能 0 条，合法（使用者：不值得抽就 0 条）
  }

  /*
   * ★★ D536（使用者：「生成者能造多技能智能体」＋拍板「>20 条才提示，且改说事实」）：
   *   原来 >5 条就提示「多数岗位 0–2 条就够，多了说明抽得太细」——那是"岗位卡"时代
   *   的口径。现在生成者的活包括"把一整套现成技能搬成一个智能体"（pstack 那类 60 条），
   *   条数本身就是内容，不该被劝退；真实代价不在"抽得细"，而在**每一轮注入的清单
   *   会变长**（每轮第一句话都带一遍技能名），所以只在真的很多时**说事实**。
   */
  if (skills.length > 20) {
    problems.push({
      level: 'warn',
      message:
        `这个智能体带了 ${skills.length} 条配套技能：技能名每轮都会进第一句话的清单，` +
        '轮次较多时注意上下文占用',
    })
  }

  // ── ④ agents/<名字>.toml|md（可选：自带 subagent 定义，D536）──
  const subagents: AgentCandidateSubagent[] = []
  try {
    for (const entry of await readdir(join(absDir, CANDIDATE_SUBAGENT_DIR))) {
      if (entry.startsWith('.')) continue
      const match = /^([^/]+\.(?:toml|md))$/.exec(entry)
      let isFile = false
      try {
        isFile = (await stat(join(absDir, CANDIDATE_SUBAGENT_DIR, entry))).isFile()
      } catch {
        isFile = false
      }
      if (!isFile) {
        // 子目录装进来 CLI 不读（加载器是"目录下每个文件 = 一个 agent"）——说清楚
        problems.push({
          level: 'error',
          message: `\`agents/${entry}/\` 是目录：subagent 定义要是**平铺文件**（\`agents/<名字>.toml|md\`）`,
        })
        continue
      }
      if (match === null) {
        problems.push({
          level: 'error',
          message: `\`agents/${entry}\` 的扩展名不认识：只认 \`.toml\`（codex）与 \`.md\`（claude）`,
        })
        continue
      }
      const fileName = match[1]!
      const content = await readFile(join(absDir, CANDIDATE_SUBAGENT_DIR, fileName), 'utf8')
      if (content.trim() === '') {
        problems.push({
          level: 'error',
          message: `subagent 定义 \`agents/${fileName}\` 是空的——空定义装进来 CLI 也读不出 agent`,
        })
        continue
      }
      subagents.push({ fileName, content })
    }
  } catch {
    // 没有 agents/ = 不自带 subagent 定义，合法
  }
  /*
   * runtime 不读 subagent 定义时**如实说**（D523 那条先例：说了做不到最坏）。
   * 判据取描述表的 `subagents.kind`——generic 是 'none'。
   *
   * ⚠️ `runtimeKey === 'default'`（跟随工作区默认）时**不判**：那一刻还不知道最终
   *   跑哪个 runtime（`POST …/agent-adopt` 里才 `resolveRuntimeKey`），猜一个来警告
   *   就是在制造假信息。
   */
  if (subagents.length > 0 && runtimeKey !== 'default' && RUNTIMES[runtimeKey] !== undefined) {
    const descriptor = RUNTIMES[runtimeKey]!
    if (descriptor.subagents?.kind === 'none') {
      problems.push({
        level: 'warn',
        message:
          `这个智能体的运行时不读 subagent 定义（${runtimeKey}）：` +
          `${subagents.map((s) => s.fileName).join('、')} 会入库但不会被夹带进 run`,
      })
    }
  }

  const preview = instructions
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .slice(0, 2)
    .join(' / ')

  return {
    dir,
    name,
    instructionsPreview: preview,
    instructionsChars: instructions.length,
    runtimeKey,
    skills,
    subagents,
    problems,
    absDir,
  }
}

/** `readAgentCandidate` 的批量版（按目录名排）。 */
export async function readAgentCandidates(workDir: string): Promise<AgentCandidate[]> {
  const dirs = await listAgentCandidateDirs(workDir)
  const out: AgentCandidate[] = []
  for (const dir of dirs) out.push(await readAgentCandidate(workDir, dir))
  return out
}
