import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BLOCK_CLOSE,
  blockOpen,
  expectedBlockText,
  profileDocBlocks,
  renderProfileDoc,
} from './profile-doc.ts'

/**
 * **口径文档（`docs/design/kb-profile.md`）与真发出去的那段话逐字相同**。
 *
 * 由来（D437 之后）：使用者问「现在主要的描述都在返回的 prompt 吗？」。答案是"是"，于是有了这份
 * 人读的镜像——但镜像一旦能手工编辑，它就会在第一次改口径时变成假话。所以：
 *
 *   · 唯一的源是 `template.ts` / `first-sentence.ts`；
 *   · 文档里的三个块由 `pnpm run sync:kb-profile` 生成；
 *   · 这条判据**逐字比对**——改了文案忘了刷新文档 ⇒ 红（错误信息里直接说跑哪条命令）。
 *
 * ⚠️ 这条判据的价值不在"文档好看"，在于：**读文档的人和直接跑 `/kb` 的人看到的是同一段话**。
 *   一旦允许漂移，这份文档就会被人当成口径，而真实发出去的东西是另一套——那比没有文档更坏。
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..')
const DOC = join(ROOT, 'docs', 'design', 'kb-profile.md')

function readDoc(): string {
  return readFileSync(DOC, 'utf8')
}

/** 抽出文档里某个块标记之间的原文（含生成时写进去的围栏）。 */
function blockBody(doc: string, name: string): string {
  const open = blockOpen(name)
  const start = doc.indexOf(open)
  assert.ok(start >= 0, `文档里缺少块标记 ${open}`)
  const bodyStart = start + open.length
  const end = doc.indexOf(BLOCK_CLOSE, bodyStart)
  assert.ok(end >= 0, `块 ${name} 没有闭合标记`)
  return doc.slice(bodyStart, end)
}

describe('口径文档：和真发出去的那段话逐字相同', () => {
  const blocks = profileDocBlocks()

  test('★★ 四个块的内容都等于现渲染的结果（改了文案就跑 sync:kb-profile）', () => {
    const doc = readDoc()
    for (const block of blocks) {
      const actual = blockBody(doc, block.name)
      assert.equal(
        actual,
        expectedBlockText(block),
        `文档里的「${block.title}」与 template.ts / first-sentence.ts 现渲染的结果不一致——` +
          '跑 `pnpm run sync:kb-profile` 刷新，不要手改文档里的代码块',
      )
    }
  })

  test('★ 四个块都在：建库 / 更新（四档）/ 说明书 / 聊天 ① 那几句', () => {
    const doc = readDoc()
    for (const block of blocks) assert.ok(doc.includes(blockOpen(block.name)), `缺少 ${block.name}`)
    /* 顺序也算进去：人读的顺序是"先建库、再更新、最后投递层" */
    assert.deepEqual(
      blocks.map((b) => b.name),
      ['kb-build', 'kb-update', 'kb-guide', 'chat-setting'],
    )
  })

  test('★ 生成器幂等：再跑一次一个字都不变（否则每次 sync 都会产生噪声 diff）', () => {
    const doc = readDoc()
    assert.equal(renderProfileDoc(doc, blocks), doc)
  })

  test('★ 块外的解释性文字是手写的，生成不会把它冲掉', () => {
    /* 挑几句只有人手写、生成器不可能产出的句子 */
    const doc = readDoc()
    for (const phrase of ['四层分工', '有意不抄的', 'sync:kb-profile', '别把口径搬进一个可编辑的', '五个脚本管什么', '盖指纹', '扫目录']) {
      assert.ok(doc.includes(phrase), `文档里的手写段落被冲掉了：${phrase}`)
    }
  })
})
