/**
 * **把一个技能包装进一个智能体**（D513 第一步）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不走技能库
 * ══════════════════════════════════════════════════════════════════
 *
 * 智能体自带的技能有它自己的落点（`agents/<名字>/skills/<技能名>/`，D111），形状与库
 * 技能逐字相同，但**不进技能库、不进技能页**。pstack 那种"60 条技能 + 互相
 * `../x/SKILL.md` 引用"的东西正属于这一档：它只服务于这一个智能体。
 *
 * ⚠️ 因此这里**不复制到 `<skillsRoot>`**：那会把 60 条塞进使用者共同的技能库，
 *    删智能体之后还留在那儿。
 *
 * ══════════════════════════════════════════════════════════════════
 * 认两种形状（与 pstack 的两种发布形态对应）
 * ══════════════════════════════════════════════════════════════════
 *
 *   · **包**：`<path>/skills/<名字>/SKILL.md`（可带 `<path>/plugin.json` 给出包名与版本）；
 *   · **单条**：`<path>/SKILL.md`（作者直接给了一条技能的目录）。
 *
 * 一条都没找到时要说清"我在哪找了、那里有什么"——照着错误信息能改对，是这条路的及格线。
 *
 * 单条技能的读取交给 `resolveLocalPath`（`skill-source`）：体积上限、二进制拒绝、
 * 可执行位识别、`ignored`/`excluded` 的如实上报全在那一处，这里不另写一套。
 */
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { extractSkillMeta } from '@agentdeck/agent-core'
import { resolveLocalPath } from '@agentdeck/skill-source'

/** 包级信息（`plugin.json` 有就带上；没有就是 null）。 */
export interface SkillPackageMeta {
  name: string
  version: string | null
}

export interface SkillPackageEntry {
  name: string
  body: string
  files: Record<string, string>
  /** 源文件上带可执行位的相对路径（见 `Skill.executable`）。 */
  executable: string[]
  /** 装进来多少字节（界面要如实说"装了什么"）。 */
  bytes: number
}

export interface SkillPackageContents {
  meta: SkillPackageMeta | null
  skills: SkillPackageEntry[]
  /** 明确没装的东西（二进制 / 超限 / 被排除），如实带回去。 */
  ignored: Array<{ path: string; reason: string }>
}

async function existsFile(path: string): Promise<boolean> {
  try {
    const { stat } = await import('node:fs/promises')
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function existsDir(path: string): Promise<boolean> {
  try {
    const { stat } = await import('node:fs/promises')
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** `<path>/plugin.json` 的 name/version（读不到、格式不对都当没有——它不是必需文件）。 */
async function readPackageMeta(dir: string): Promise<SkillPackageMeta | null> {
  try {
    const raw = JSON.parse(await readFile(join(dir, 'plugin.json'), 'utf8')) as {
      name?: unknown
      version?: unknown
    }
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (name === '') return null
    return { name, version: typeof raw.version === 'string' ? raw.version.trim() : null }
  } catch {
    return null
  }
}

/**
 * ★★ D513：一条技能的**内容指纹**（正文 + 支持文件，按路径排序后一起哈希）。
 *
 * 为什么按内容而不按版本号：上游经常改了内容不发版（pstack 的 `plugin.json` 版本是
 * 整包一份），只比版本号会漏掉真正的更新；而"要不要重装"看的就是内容有没有变。
 */
export function skillFingerprint(body: string, files: Record<string, string>): string {
  const hash = createHash('sha256')
  hash.update(body)
  for (const rel of Object.keys(files).sort()) {
    hash.update('\u0000' + rel + '\u0000')
    hash.update(files[rel] ?? '')
  }
  return hash.digest('hex').slice(0, 16)
}

const bytesOf = (body: string, files: Record<string, string>): number =>
  Buffer.byteLength(body) + Object.values(files).reduce((n, v) => n + Buffer.byteLength(v), 0)

/**
 * 读一个技能包（或一条技能）目录的内容。**纯读**：不写盘、不碰技能库。
 *
 * 抛错只有一种情况：这里既不是包也不是技能（一条 `SKILL.md` 都找不到）。
 */
export async function readSkillPackage(dir: string): Promise<SkillPackageContents> {
  const meta = await readPackageMeta(dir)
  const ignored: Array<{ path: string; reason: string }> = []
  const skills: SkillPackageEntry[] = []

  const collect = async (skillDir: string): Promise<void> => {
    /*
     * 名字从 **frontmatter** 取，取不到才退回目录名。
     * ⚠️ 单条形状时目录名是随机的（`~/Downloads/skill-1a2b`），照目录名装会得到一个
     *    谁也认不出来的技能名；而包形状里目录名本来就等于技能名，两种都对。
     */
    const declared = extractSkillMeta(await readFile(join(skillDir, 'SKILL.md'), 'utf8')).name
    const resolved = await resolveLocalPath(skillDir, { name: declared ?? basename(skillDir) })
    skills.push({
      name: resolved.name,
      body: resolved.body,
      files: resolved.files,
      executable: resolved.executable ?? [],
      bytes: bytesOf(resolved.body, resolved.files),
    })
    // 每条技能自己跳过的（二进制 / 超限）汇总到包这一层：界面只需要一个"没装什么"的清单
    for (const one of resolved.ignored) ignored.push(one)
  }

  // ① 单条技能
  if (await existsFile(join(dir, 'SKILL.md'))) {
    await collect(dir)
    return { meta, skills, ignored }
  }

  // ② 包：skills/<名字>/SKILL.md
  const skillsRoot = join(dir, 'skills')
  if (await existsDir(skillsRoot)) {
    const names = (await readdir(skillsRoot).catch(() => [] as string[])).sort()
    for (const name of names) {
      if (name.startsWith('.')) continue
      const child = join(skillsRoot, name)
      if (!(await existsDir(child))) continue
      if (!(await existsFile(join(child, 'SKILL.md')))) continue
      await collect(child)
    }
    if (skills.length > 0) return { meta, skills, ignored }
  }

  // ③ 都不是：说清找了哪里、那里有什么
  const top = await readdir(dir).catch(() => [] as string[])
  throw new Error(
    `这里既不是一条技能（没有 SKILL.md），也不是一个技能包（没有 skills/<名字>/SKILL.md）：${dir}` +
      (top.length > 0 ? `\n它里面是：${top.slice(0, 12).join('、')}` : ''),
  )
}
