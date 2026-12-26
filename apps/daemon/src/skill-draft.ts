/**
 * **一棵技能草稿目录的读与判**（2026-11，D329）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么有这一份
 * ══════════════════════════════════════════════════════════════════
 * "技能候选"当年有**两条预检路径**（D329 收成一份），它们读的是同一种东西（一棵含
 * `SKILL.md` 的目录树），却各自写了一遍读器与判据：
 *
 *   · 沉淀那边的产物预检（`crystallize-artifacts.ts`，⚠️ **D333 已退场删除**）：私有
 *     `readTree` + `parseSkillMd`；
 *   · `skill-candidate.ts`（聊天里「候选技能」卡片，**还在**）：`readSkillDraftTree` +
 *     私有 `frontmatterOf`。
 *
 * 两份的差不是设计出来的，是抄的时候分叉的：`parseSkillMd` 容忍 BOM 与前导空行，
 * `frontmatterOf` 不容忍；二进制判据一处用可打印字节比例、一处用 UTF-8 往返；
 * kebab 名规则在四个文件里各写了一次字面量。D325 那次"定检说不合规、规范说合规"
 * 就是从这种缝里冒出来的。
 *
 * 所以这里收的是**共有的原语**（读树 / 拆 frontmatter / 说出"哪里不对"清单 / 名字规则），
 * **不是**判定的轻重：
 *
 *   · 沉淀的产物要**入库发布**（过定检 + `resolvePayloadEntry`），所以它把每一条都当
 *     "要拦住的问题"，连 256 KB 上限都要先报给人看（`validateArtifactFiles`）；
 *   · 聊天里的候选也是**预检**（真校验在 `skill-adopt` 那一步再算一遍），技能名以
 *     **目录名**为准（D236：注入侧会改写）；但预检会复用与入库相同的机械定检，
 *     所以缺 description、引用文件不存在等确定性问题仍会在候选卡片上直接拦住。
 *
 * 这条差**是有意的**（`skill-draft.test.ts` 里有一条钉着它）——两处都拦住比错放行危险，
 * 但"判成 error 的东西人是没法自己救的"（见 `skill-candidate.ts` 的判据说明），
 * 所以轻重归各流，规则归这里。
 *
 * ⚠️ 二进制判据统一用 `skill-source` 的 `isProbablyText`（NUL + UTF-8 往返）：**装库那关用的
 *   就是它**。这样"读器认作文本" ⊆ "装库认作文本"，不会出现"读得进来、装的时候又被判成二进制"。
 *    从前沉淀那边用的是可打印字节比例（`looksBinary`），会把 Latin-1 之类当文本读成乱码
 *    （那正是它注释里想避免的事）——这一版按装库口径收齐。
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isProbablyText, isValidSkillName } from '@agentdeck/skill-source'

/** SKILL.md 的解析结果（frontmatter 拆出来的三个字段 + 全文）。 */
export interface SkillMd {
  /** frontmatter 里的 name（可能为空 = 没写）。 */
  name: string
  /** frontmatter 里的 description（可能为空）。 */
  description: string
  /** 去掉 frontmatter 的正文（预览用）。 */
  body: string
  /** SKILL.md 全文（含 frontmatter）——入库时原样交给 `resolvePayloadEntry`。 */
  raw: string
}

/**
 * 极简 frontmatter 拆解：`---` 头块里的 `name:` / `description:`。
 *
 * 只容忍**空行**：SKILL.md 的 frontmatter 必须在第一个非空行——CLI 就是靠它认出
 * 技能的，前面多一行（实测有旧草稿写成「应并入：xxx」）在运行时就是"技能没装上"。
 */
export function parseSkillMd(text: string): SkillMd {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart()
  if (!trimmed.startsWith('---')) return { name: '', description: '', body: trimmed, raw: text }
  const end = trimmed.indexOf('\n---', 3)
  if (end < 0) return { name: '', description: '', body: trimmed, raw: text }
  const head = trimmed.slice(3, end)
  let name = ''
  let description = ''
  for (const line of head.split('\n')) {
    const mName = line.match(/^name\s*:\s*(.+)$/)
    if (mName?.[1]) name = stripQuotes(mName[1].trim())
    const mDesc = line.match(/^description\s*:\s*(.+)$/)
    if (mDesc?.[1]) description = stripQuotes(mDesc[1].trim())
  }
  return { name, description, body: trimmed.slice(end + 4), raw: text }
}

function stripQuotes(v: string): string {
  if (v.length < 2) return v
  const same = (q: string) => v.startsWith(q) && v.endsWith(q)
  return same('"') || same("'") ? v.slice(1, -1) : v
}

/**
 * SKILL.md 里**机器能判的**那几条。`no-frontmatter` 出现时**只报它**——后面三条都建立在
 * "frontmatter 在"之上，一次报四条只会让人猜哪条才是根因（沉淀那边一直是这个口径）。
 */
export type SkillMdIssue = 'no-frontmatter' | 'no-name' | 'bad-name' | 'no-description'

export interface SkillMdCheck {
  parsed: SkillMd
  issues: SkillMdIssue[]
}

/**
 * 判一份 SKILL.md：**只说"哪里不对"，不说"该不该拦"**——轻重由各流定（文件头那段）。
 *
 * `bad-name` 用的是 `isValidSkillName`（与装库那关同一个正则），不在这里再写一遍字面量。
 */
export function checkSkillMd(text: string): SkillMdCheck {
  const parsed = parseSkillMd(text)
  if (!text.replace(/^\uFEFF/, '').trimStart().startsWith('---')) {
    return { parsed, issues: ['no-frontmatter'] }
  }
  const issues: SkillMdIssue[] = []
  if (parsed.name === '') issues.push('no-name')
  else if (!isValidSkillName(parsed.name)) issues.push('bad-name')
  if (parsed.description === '') issues.push('no-description')
  return { parsed, issues }
}

/**
 * **永远不读**的目录名：构建/缓存产物，不是技能内容。
 *
 * 为什么要静默跳过（连 `skipped` 都不记）：它们是**工具留下的垃圾**，列出来只会把
 * 卡片刷成一屏"这个没带上、那个没带上"——使用者看到的是噪音，而真该看的
 * （"某某引用的文件不存在"）被埋在里面。（实测：一份带 Python 脚本的技能把
 * `scripts/__pycache__/*.pyc` 与 `manim/__pycache__` 全列了出来，七条警告全是废话。）
 *
 * `node_modules` 同理：真有人把它放进技能目录，读它会走穿整棵树。
 */
const ALWAYS_SKIP_DIRS = new Set(['__pycache__', 'node_modules', '.claude', '.git', 'dist', 'coverage'])

/**
 * 一次最多收这么多支持文件（**安全阀，不是口径**）。
 *
 * ★★ D511（使用者："我觉得不需要这个深度的限制"）：原来的做法是**按层数截断**
 *   （`maxDepth: 4`，第 4 层的目录整棵不读）。实测一条真技能（`statechart`）：
 *   `scripts/test/` 下 443 个语料文件因为"层数太深"被整片丢掉，卡片上刷了 34 行
 *   "目录层数太深，没往下读"——而技能的目录结构本来就是作者自己的事，深浅不该由我们定。
 *
 * 所以层数不再管，改成一个**总数**安全阀：真遇到"整个仓库被放进一个技能目录"那种情况
 * （`node_modules` / `dist` / `.git` 已经整棵跳过，剩下的还能上千），只收前这么多份并
 * **如实说**"文件太多，只收了前 N 个"——静默截断在这里是最坏的一种成功。
 */
export const MAX_SUPPORT_FILES = 2000

/** 读出来的一棵树：相对路径 → 文本（**含 `SKILL.md`**，位置由调用方自己认）。 */
export interface SkillDirTree {
  files: Record<string, string>
  /** 跳过的文件（二进制 / 太大 / 太深 / 读不了）：相对路径 → 原因。 */
  skipped: Record<string, string>
}

export interface ReadSkillDirOptions {
  /** 单个文件的字节上限。不给 = 不设限（沉淀那边自己有更细的限额，报给人看）。 */
  maxFileBytes?: number
  /**
   * 哪些**子目录整棵跳过**（不给 = 只跳隐藏目录与 `.claude`）。
   *
   * 加它是为了 D492 的扫描路：任意目录里的技能可能带 `evals/`、`benchmark/` 这类
   * **我们这套平台没有的评测机制**的产物——那些东西一旦当支持文件读进来，就会跟着
   * 技能被注入到每一次执行里（白占体积），而扫描时它们可能还很大（几千行 json）。
   * 所以扫描路**连读都不读**它们，并如实列成"没有入库"。
   */
  skipDir?: (name: string) => boolean
}

/**
 * 递归读一棵技能草稿目录（跳过隐藏文件与 `.claude`——那是注入的技能，不是产出）。
 *
 * 不抛错：读不到 / 读不了的一律记进 `skipped`，调用方据此说"这个文件没带上"。
 * 沉淀那边的产物栏**只列带上来的那些**，所以它不看 `skipped`；聊天里的候选卡片会把它
 * 列成提示——同一份事实，两处各按自己的口径用。
 */
export async function readSkillDirTree(
  absDir: string,
  opts: ReadSkillDirOptions = {},
): Promise<SkillDirTree> {
  const files: Record<string, string> = {}
  const skipped: Record<string, string> = {}
  const walk = async (rel: string, depth: number): Promise<void> => {
    let names: string[]
    try {
      names = await readdir(rel === '' ? absDir : join(absDir, rel))
    } catch {
      return
    }
    for (const name of names) {
      // `.claude` / `.git` 这类不是产出（注入的技能也不该被读成候选内容）
      if (name.startsWith('.')) continue
      // 构建/缓存产物：**静默**跳过（理由见 `ALWAYS_SKIP_DIRS`）
      if (ALWAYS_SKIP_DIRS.has(name)) continue
      if (opts.skipDir?.(name) === true) {
        // 整棵跳过（调用方点名不要的东西，例如扫描路里的 `evals/`）
        skipped[rel === '' ? name : `${rel}/${name}`] = '按规则不带上'
        continue
      }
      const relPath = rel === '' ? name : `${rel}/${name}`
      const abs = join(absDir, relPath)
      let info
      try {
        info = await stat(abs)
      } catch {
        continue
      }
      if (info.isDirectory()) {
        await walk(relPath, depth + 1)
        continue
      }
      // ★ D511：层数不再设限；只留一个总量安全阀（见 `MAX_SUPPORT_FILES`）
      if (Object.keys(files).length >= MAX_SUPPORT_FILES) {
        skipped[relPath] = `文件太多：一次最多收 ${MAX_SUPPORT_FILES} 份`
        continue
      }
      if (opts.maxFileBytes !== undefined && info.size > opts.maxFileBytes) {
        skipped[relPath] = `太大（${Math.round(info.size / 1024)} KB）`
        continue
      }
      try {
        const buf = await readFile(abs)
        if (!isProbablyText(buf)) {
          skipped[relPath] = '不是文本（技能库只收文本文件）'
          continue
        }
        files[relPath] = buf.toString('utf8')
      } catch (err) {
        skipped[relPath] = `读不到：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }
  await walk('', 0)
  return { files, skipped }
}
