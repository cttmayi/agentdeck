import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/**
 * ★★ D393：**生成者资料必须告诉它们"技能能带脚本"**。
 *
 * 起因（使用者）：「我想到 Agent 貌似没办法放脚本，不知道是否有好方案」。查实是两件事叠着：
 *   · **机制**：智能体的配套技能以前只读 `SKILL.md` 正文、落库也只写 body ⇒ 脚本被丢掉
 *     （`agent-candidate` / `agent-adopt`，D393 已修）；库技能与编排内建智能体一直都能带（D288）。
 *   · **资料**：`material/skill/format.md` 的支持文件表里只有 `references/` 与 `templates/`，
 *     **根本没提 `scripts/`**——所以技能生成者与智能体生成者压根不会去写脚本，
 *     也就永远发现不了"写了会被丢掉"这件事。
 *
 * 这一组判据钉的是**资料侧**（机制侧的判据在 `agent-candidate.test.ts` /
 * `agent-auto-gen.test.ts` / `skill-candidate.test.ts` / `skill-adopt.test.ts`）。
 */
const SKILL_FORMAT = fileURLToPath(
  new URL('../../../docs/material/skill/format.md', import.meta.url),
)
const AGENT_NORMS = fileURLToPath(new URL('../../../docs/material/agent/norms.md', import.meta.url))

describe('★★ D393：资料里必须写明"技能可以带脚本"', () => {
  test('技能资料：支持文件表里有 `scripts/`，并写清怎么调用、会被语法检查', async () => {
    const md = await readFile(SKILL_FORMAT, 'utf8')
    const start = md.indexOf('## 支持文件')
    assert.ok(start >= 0, 'format.md 要有「支持文件」一节')
    const section = md.slice(start)
    assert.ok(
      section.includes('`scripts/`'),
      '支持文件表里要有 `scripts/`——不写，生成者就不知道技能能带脚本（只会写 references/）',
    )
    assert.ok(
      /node\s+scripts\//.test(section),
      '要给人看怎么调（`node scripts/xxx.mjs`）——光有目录名，脚本到不了模型手里',
    )
    assert.ok(
      /node --check/.test(section),
      '要写清脚本会被机械检查（`node --check` 只看语法），否则生成者不知道语法错会被拦',
    )
    assert.ok(
      /ASCII/.test(section),
      '脚本文件名要用 ASCII（它要在 shell 里被调用；D391 同一条理由）',
    )
  })

  test('智能体资料：配套技能那一节要说明可以带支持文件（含脚本）', async () => {
    const md = await readFile(AGENT_NORMS, 'utf8')
    const start = md.indexOf('## 5. 配套技能')
    assert.ok(start >= 0, 'norms.md 要有「配套技能」一节')
    const section = md.slice(start)
    assert.ok(
      /可以带支持文件/.test(section),
      '要有一句明说"配套技能**可以带支持文件**"——只在别处提一句"见 format.md 的支持文件"不够，' +
        '生成者不会想到往配套技能里放脚本（这一条第一次写就是被"别处也提到了"骗过去的）',
    )
    assert.ok(/scripts\//.test(section), '要具体说到 `scripts/`（不然只想到 references/）')
    assert.ok(
      /落成它的独有技能/.test(section) || /跟着这个智能体一起入库/.test(section),
      '要说清它们跟着这个智能体一起入库（不然会以为支持文件只在工作目录里、收进来就没了）',
    )
  })
})
