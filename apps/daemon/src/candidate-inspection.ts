/**
 * **自检报告**（D395）：把候选的静态检查结果写进 `material/<包>/selfcheck.md`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么放在 material 里，而不是往对话里塞一段
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者的要求：「通过迭代去修正」——生成者得**看见**检查结果才谈得上修正。三条路：
 *
 *   · 往聊天 run 的首句里塞一段 ⇒ **给聊天开一条特殊路径**（所有 run 同构、首句只由
 *     `first-sentence.ts` 一处组装），否决；
 *   · 做成技能让它自己跑 ⇒ 需要"平台自有技能"的机制（目前只有随包第三方技能），否决；
 *   · **写进它本来就会读的 `material/`** ⇒ 复用既有通道（D273 的 `available.md` 就是
 *     平台按此刻状态生成的一份，同一位置、同一时机）。
 *
 * 所以：每次起 run 之前，平台按 `workflow-draft/` 此刻的内容重算一次，覆盖写
 * `material/orchestration/selfcheck.md`（在 `seedMaterial` **之后**写——那一步会先
 * `rm -rf` 再复制整包，写早了会被删掉）。这样它**永远反映此刻的真实状态**，
 * 不会留上一次的旧结论误导人。
 *
 * 三条纪律（与 `available.md` 一致）：
 *   · 写失败**只告警**，不打断对话；
 *   · 只对**生成者**写（调用方按 `materialPackForSlot` 判断），普通对话不写；
 *   · `material/` 本来就算平台注入物（D374），删对话/任务时随目录清，不需要额外清理。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MATERIAL_DIR } from './material-seed.ts'
import type { WorkflowCandidate } from './workflow-candidate.ts'

/** 自检报告的文件名（ASCII：模型会用 shell/Read 去读它，D391 同一条理由）。 */
export const SELFCHECK_FILE = 'selfcheck.md'

/** 报告落在哪个包下面（现在是编排；智能体/技能以后各一份）。 */
export const SELFCHECK_PACK = 'orchestration'

/** 报告的内容（纯函数：不读盘、不写盘，测试直接断言文本）。 */
export function renderWorkflowSelfCheck(candidates: readonly WorkflowCandidate[]): string {
  const lines: string[] = [
    '# 自检（平台生成，每次起跑前重算）',
    '',
    '这是平台按你工作目录里 `workflow-draft/` **此刻的内容**做的确定性检查：',
    '❌ 必须改（不改的话收不进，而且真跑会坏）；⚠️ 建议看一眼；✅ 表示没查出问题。',
    '',
    '⚠️ 这一份只是**静态**检查（写法层面）：它回答"写错了没有"，回答不了"跑得完跑不完"。',
    '',
  ]

  if (candidates.length === 0) {
    lines.push('目前 `workflow-draft/` 下还没有候选。先按 `README.md` → `principles.md` 写出候选目录，下一轮起跑前这里就会出现检查结果。')
    lines.push('')
    return lines.join('\n')
  }

  const errors = candidates.reduce(
    (n, c) => n + c.problems.filter((p) => p.level === 'error').length,
    0,
  )
  const warns = candidates.reduce((n, c) => n + c.problems.filter((p) => p.level === 'warn').length, 0)
  lines.push(
    errors + warns === 0
      ? `✅ ${candidates.length} 条候选都没有查出问题。`
      : `共 ${errors} 条 ❌ 与 ${warns} 条 ⚠️（分布在 ${candidates.length} 条候选里）。`,
  )
  lines.push('')

  for (const c of candidates) {
    lines.push(`## \`workflow-draft/${c.dir}/\`${c.name === c.dir ? '' : `（编排名：${c.name}）`}`)
    if (c.problems.length === 0) {
      lines.push('- ✅ 没查出问题')
    } else {
      for (const p of c.problems) lines.push(`- ${p.level === 'error' ? '❌' : '⚠️'} ${p.message}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/** 写报告。返回 `true` = 写下去了；失败不抛（调用方只记一条告警）。 */
export async function writeWorkflowSelfCheck(input: {
  workDir: string
  candidates: readonly WorkflowCandidate[]
}): Promise<boolean> {
  const dir = join(input.workDir, MATERIAL_DIR, SELFCHECK_PACK)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, SELFCHECK_FILE), renderWorkflowSelfCheck(input.candidates), 'utf8')
    return true
  } catch {
    return false
  }
}
