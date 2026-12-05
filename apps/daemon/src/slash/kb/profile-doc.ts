/**
 * **`/kb` 口径的人读镜像**：把"真正发出去的那几段话"逐字抽出来，给 `docs/design/kb-profile.md` 用。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要有这一份
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者 2026-12 问：「现在主要的描述都在返回的 prompt 吗？」——**是**：这一整套"怎么做"
 * 的口径全在 `template.ts` 拼出来的那一段话里，而它住在代码里、是字符串常量：
 *
 *   · 好处：口径与判据同处一室（`kb.test.ts` 对字符串断言），改口径 = 改文案，不会重构代码；
 *   · 坏处：**没有人读得进去**。想看"这条命令到底交代了什么"，只有读那段拼接代码或读日志。
 *
 * 所以加这一份：**代码仍然是唯一真相**，文档里的两个代码块由本模块生成
 * （`pnpm run sync:kb-profile`），并由 `profile-doc.test.ts` **逐字盯着**——手改文档就会红。
 *
 * ⚠️ 为什么不干脆把口径写进一个 `SKILL.md` 那样的可编辑文件（上游那份技能就是这么做的）：
 *   那就等于把"一条命令 = 一段固定的、可测试的话"变成"一段谁都能改的话"，
 *   而我们整套判据（显示 = 投递、文案里不许有绝对路径、两个相位各说各的…）都是钉在这段文本上的。
 *   想改口径就改 `template.ts`（顺带把判据一起改），这是**有意**的取舍。
 */

import { buildBlocks } from '@agentdeck/agent-core'
import { renderKbGuide, renderKbPrompt, KB_DIR } from './template.ts'

/** 文档里一个生成块：`<!-- kb:block name -->` 与 `<!-- /kb:block -->` 之间。 */
export interface ProfileBlock {
  /** 块名（决定文档里的标记） */
  name: string
  /** 标题（文档里的小标题，人读） */
  title: string
  /** 逐字内容 */
  text: string
}

const SAMPLE_FP = '2025-03-14T10:22:31 · 1a2b3c4d'
const SAMPLE_FP2 = '2026-02-01T08:00:00 · 9f03f239'

/**
 * 三个金样块。**输入全部写死**（同一条路径、同一串指纹、同一份差集），
 * 否则文档每次生成都会飘——那这份镜像就没人信了。
 */
export function profileDocBlocks(): ProfileBlock[] {
  const build = renderKbPrompt({
    phase: 'build',
    extensions: ['md'],
    files: { 'notes/跑步入门.md': { size: 2_000, fp: SAMPLE_FP } },
    diff: { added: ['notes/跑步入门.md'], changed: [], deleted: [], outOfScope: [] },
    skipped: [],
    truncated: false,
  })

  /* 一轮里四档都出现：新增 / 变更 / 删除 / 范围外——把分支一次看全 */
  const update = renderKbPrompt({
    phase: 'update',
    extensions: ['md'],
    files: {
      'notes/跑步入门.md': { size: 2_000, fp: SAMPLE_FP },
      'notes/力量训练.md': { size: 3_000, fp: SAMPLE_FP2 },
    },
    diff: {
      added: ['notes/力量训练.md'],
      changed: ['notes/跑步入门.md'],
      deleted: ['notes/饮食.md'],
      outOfScope: ['notes/体检报告.txt'],
    },
    skipped: [{ rel: 'notes/图.png', reason: '后缀不在这次的范围（.png）' }],
    truncated: false,
  })

  /*
   * 聊天 ① 里有库的那三句（D436 / D437）：这段不是 `/kb` 展开的，而是**每一轮聊天**的设定块。
   * 用 `buildBlocks` 而不是 `renderDelivery`：只要 ① 那段文本，不要投递档的包装。
   */
  const chat = buildBlocks({
    kind: 'chat',
    runId: 'run-sample',
    subject: { type: 'conversation', id: 'chat-sample' },
    prompt: '（使用者那句话，逐字，不进这一段）',
    skills: [],
    knowledgeBase: true,
  }).setting

  return [
    { name: 'kb-build', title: '建库那一轮（空目录上第一次 `/kb`）', text: build },
    {
      name: 'kb-update',
      title: '更新那一轮（四档一次看全：新增 / 变更 / 删除 / 范围外）',
      text: update,
    },
    { name: 'kb-guide', title: '说明书全文（落进 `.agentdeck/kb/platform/guide.md`）', text: renderKbGuide() },
    { name: 'chat-setting', title: '聊天 ① 里那三句（有库才出现）', text: chat },
  ]
}

/** 文档里的标记。 */
export function blockOpen(name: string): string {
  return `<!-- kb:block ${name} -->`
}
export const BLOCK_CLOSE = '<!-- /kb:block -->'

/**
 * 把生成块写进文档，**块外的文字一个字不动**（那部分是人手写的，值得保留）。
 *
 * ⚠️ `Write` 而不是"整篇覆盖"：文档里有大量解释性文字（这张表、那条取舍的理由），
 *   一次整篇重写就会把它们冲掉——这正是 `sync-demo.mjs` 那类脚本只替换一段的原因。
 */
export function renderProfileDoc(text: string, blocks: ProfileBlock[] = profileDocBlocks()): string {
  let out = text
  for (const block of blocks) {
    const open = blockOpen(block.name)
    const start = out.indexOf(open)
    if (start < 0) {
      throw new Error(`文档里找不到块标记 ${open}——先在 docs/design/kb-profile.md 里放好标记`)
    }
    const bodyStart = start + open.length
    const end = out.indexOf(BLOCK_CLOSE, bodyStart)
    if (end < 0) throw new Error(`块 ${block.name} 没有闭合标记 ${BLOCK_CLOSE}`)
    const fenced = `\n\n\`\`\`\n${block.text}\n\`\`\`\n`
    out = out.slice(0, bodyStart) + fenced + out.slice(end)
  }
  return out
}

/** 文档里某个块的正文（生成后的样子，含围栏）。便于判据直接比对。 */
export function expectedBlockText(block: ProfileBlock): string {
  return `\n\n\`\`\`\n${block.text}\n\`\`\`\n`
}

export { KB_DIR as PROFILE_KB_DIR }
