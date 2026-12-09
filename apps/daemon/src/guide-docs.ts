/**
 * **使用指南**（`docs/guide/*.md`）的只读读取器（D494）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么正文住在仓库里，而不是写进界面文案
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用指南是**给人读的连续文本**（多屏、有代码块、有表格），而本仓库的界面文案纪律是
 * "一句一个词条、不写解释性长文"。把指南塞进 `packages/i18n` 会同时违反两边的规矩：
 * 词表被塞爆，指南也没法在编辑器外读（GitHub 上也看不到）。
 *
 * 所以分工是：**正文只写在 `docs/guide/*.md`**，界面（关于页那张卡）只做**索引**与阅读器。
 * 单一来源 ⇒ 改一处就够；且这些 md 在 GitHub 上同样能读。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三条口径
 * ══════════════════════════════════════════════════════════════════
 *
 *   · **标题与摘要从正文里取**（第一个 `# ` / 第一句 `> `），不另写一份 frontmatter——
 *     少一处要维护、也不会出现"索引说 A、正文说 B"；
 *   · **slug 是文件名**（去掉 `.md`），白名单 `^[a-z0-9-]{1,64}$`：不许 `..`、不许分隔符、
 *     不许大写——这一条同时挡住了路径穿越（读取时还会再把结果夹在 `docs/guide` 之内）；
 *   · **读不到就说读不到**（`available: false` + 原因），不许静默返回空表：
 *     "指南不在"和"指南是空的"是两件事，前者要让人知道去装/去拉仓库。
 */

import { readdir, readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { repoFile } from './repo-root.ts'

/** 指南目录（仓库相对）。 */
const GUIDE_DIR = ['docs', 'guide'] as const

/** 一篇文档的索引项。 */
export interface GuideEntry {
  /** 文件名去掉 `.md`（同时是读取时的参数）。 */
  slug: string
  /** 第一个 `# ` 行的文字（没有就用 slug）。 */
  title: string
  /** 第一句 `> ` 引用块（没有就是空串）。 */
  summary: string
}

export interface GuideIndex {
  available: boolean
  /** `available: false` 时的人话（"指南目录不在了：<路径>"）。 */
  reason: string
  entries: GuideEntry[]
}

export interface GuideDoc {
  slug: string
  title: string
  summary: string
  /** 正文（markdown 原文，界面用自己的渲染器画）。 */
  markdown: string
}

/** slug 白名单：同时是"不许路径穿越"的第一道闸。 */
export const GUIDE_SLUG_PATTERN = /^[a-z0-9-]{1,64}$/

function guideRoot(): string {
  return repoFile(...GUIDE_DIR)
}

/** 从正文里掐出标题与摘要（都容许缺失）。 */
function metaOf(slug: string, markdown: string): { title: string; summary: string } {
  let title = ''
  let summary = ''
  for (const line of markdown.split(/\r?\n/)) {
    if (title === '' && line.startsWith('# ')) title = line.slice(2).trim()
    if (summary === '' && line.startsWith('> ')) summary = line.slice(2).trim()
    if (title !== '' && summary !== '') break
  }
  return { title: title === '' ? slug : title, summary }
}

/** 目录清单（按文件名排序——文件名带 `01-`/`02-` 前缀，所以顺序就是章节顺序）。 */
export async function readGuideIndex(): Promise<GuideIndex> {
  const root = guideRoot()
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    // 目录不在 ≠ 出错：可能这个 daemon 是"只把包拷出去部署"的形态
    return { available: false, reason: `指南目录不在了：${root}`, entries: [] }
  }
  const entries: GuideEntry[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.md')) continue
    const slug = name.slice(0, -'.md'.length)
    if (!GUIDE_SLUG_PATTERN.test(slug)) continue // 不合规的文件名不进索引（也不许被按 slug 读到）
    try {
      const markdown = await readFile(join(root, name), 'utf8')
      entries.push({ slug, ...metaOf(slug, markdown) })
    } catch {
      // 读不出这一篇就不列它（坏一条不牵连别的）
    }
  }
  return { available: true, reason: '', entries }
}

/**
 * 读一篇。`slug` 先过白名单，再把解析结果夹在 `docs/guide` 之内（双闸）。
 * 读不到返回 `null`（调用方据此回 404，而不是给一个空文档）。
 */
export async function readGuideDoc(slug: string): Promise<GuideDoc | null> {
  if (!GUIDE_SLUG_PATTERN.test(slug)) return null
  const root = guideRoot()
  const target = resolve(root, `${slug}.md`)
  // 第二道闸：解析之后必须仍在指南目录里（白名单已经挡住 `..`，这里是"将来放宽白名单"时的保险）
  if (target !== resolve(root, `${slug}.md`) || !target.startsWith(resolve(root) + sep)) return null
  let markdown: string
  try {
    markdown = await readFile(target, 'utf8')
  } catch {
    return null
  }
  return { slug, markdown, ...metaOf(slug, markdown) }
}
