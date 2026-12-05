import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SlashCommand } from '../index.ts'
import { diffKbFiles, readKbState, scanKbTree, writeKbState } from './state.ts'
import {
  renderKbPrompt,
  KB_DEFAULT_EXTENSIONS,
  KB_DIR,
  KB_INDEX_FILE,
  type KbPhase,
} from './template.ts'

/**
 * `/kb`——把当前工作目录的资料维护成一份知识库。
 *
 * ══════════════════════════════════════════════════════════════════
 * 只有一条命令、一个参数：文件后缀
 * ══════════════════════════════════════════════════════════════════
 *
 * **没有目录参数**（使用者 2026-12 定）：命令只作用于**当前对话的工作目录**。少一个
 * 参数，就少一类"给错了目录、结果在别处建了库"的事故；要换目录就新建一个对话、把
 * 工作目录指过去（对话的工作目录本来就在建的时候定）。
 *
 * 唯一的参数是**后缀清单**，默认 `md`。它是命令里**必须**能调的东西：一个目录里常常
 * 既有 md、也有 txt/json/csv，全收会把一堆不是知识的文件也读进来（花钱、也冲淡结果），
 * 所以"只看哪些类型"由使用者一句话说清。
 */

/**
 * 解析后缀参数。纯函数，有单测（输入框每发一次就要算一次，而且规则要能被钉住）。
 *
 * 三条规则：
 *   ① 逗号、空格、换行都算分隔符（`/kb md,txt` 与 `/kb .md .txt` 是同一件事）；
 *   ② 前导点可有可无、大小写不分（`.MD` = `md`）——都是"这种文件"的意思；
 *   ③ 只留字母数字：后缀要拼进那段话（以及随后的筛选）里，让它带着 `/`、`..`、引号
 *      之类的字符过去没有任何好处；**清理之后为空的项直接丢掉**（`/kb ,,,` 不是
 *      "什么都不收"）。
 *
 * 全空（或全是垃圾）⇒ 退回默认 `md`：使用者敲了个 `/kb` 却什么都收不到，那不是他想要
 * 的；默认值就在这里生效一次。
 */
export function parseExtensions(args: string): string[] {
  const out: string[] = []
  for (const raw of args.split(/[,\s]+/)) {
    const cleaned = raw
      .replace(/^\.+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
    if (cleaned === '' || out.includes(cleaned)) continue
    out.push(cleaned)
  }
  return out.length > 0 ? out : [...KB_DEFAULT_EXTENSIONS]
}

/**
 * 这一次是建库还是更新——**由代码判**（一次 `existsSync`）。
 *
 * ★ 2026-12（使用者："判断 INDEX.md 是否存在，我考虑用代码来做，有些固定行为建议用
 *   代码比较合理"）：这件事是**不变量**、成本近乎零，交给模型则是"每一轮都可能判错
 *   一次"，且要它先判再看两支文案（多读一半用不到的东西）。
 *
 * ⚠️ 判据是 **`INDEX.md`（智能体的账）**，不是 `state.json`（平台的账，见下 `build`）：
 *   "建过库没有"这件事只有写页的那一方说了算；平台手上只有"我上次看到了什么"。
 *
 * ⚠️ 只判"在不在"，**不读它的内容**：内容正确与否（表全不全、指纹格式对不对）仍然由
 *   智能体负责——平台不校验它的产出。
 */
export function kbPhaseOf(workDir: string): KbPhase {
  const root = workDir.trim()
  if (root === '') return 'build'
  try {
    return existsSync(join(root, KB_DIR, KB_INDEX_FILE)) ? 'update' : 'build'
  } catch {
    // `existsSync` 正常不会抛（没权限也返回 false），但"判相位"这一步绝不许把命令
    // 展开拦下来 ⇒ 兜底按建库
    return 'build'
  }
}

/**
 * 这一次的全部事实：相位 + 口径内文件的指纹 + 三类变化。
 *
 * 抽出来是为了让 `build()` 只负责把事实交给模板（模板是纯字符串拼接）。
 */
export interface KbFacts {
  phase: KbPhase
  extensions: string[]
  files: Record<string, { size: number; fp: string }>
  diff: { added: string[]; changed: string[]; deleted: string[] }
  skipped: { rel: string; reason: string }[]
  truncated: boolean
}

/**
 * 扫一遍、比一次、把这一次看到的磁盘记进账本。
 *
 * 顺序有讲究：
 *   ① 先判相位（`INDEX.md` 在不在——判据是智能体那份账）；
 *   ② 再扫目录（口径内文件的指纹）；
 *   ③ 更新相位才读 `state.json` 算差集（建库相位不看差集：全部按新增）；
 *   ④ **最后写账本**——写的是"这次看到的磁盘"。所以下面这些步骤一失败，账本就不动，
 *     下一次的差集只会**变大**（多读几份），不会变小（漏读）。
 */
export async function collectKbFacts(workDir: string, extensions: readonly string[]): Promise<KbFacts> {
  const phase = kbPhaseOf(workDir)
  const scan = await scanKbTree(workDir, extensions)
  const prev = phase === 'update' ? await readKbState(workDir) : null
  const diff = diffKbFiles(prev, scan)
  await writeKbState(workDir, scan)
  return {
    phase,
    extensions: [...extensions],
    files: scan.files,
    diff,
    skipped: scan.skipped,
    truncated: scan.truncated,
  }
}

export const kbCommand: SlashCommand = {
  name: 'kb',
  /** 界面上那一行：`/kb [后缀]`——它回答"要不要带参数、带什么"。 */
  usage: '/kb [后缀]',
  async build(args, ctx): Promise<string> {
    /*
     * ★ 除了机械动作，**不判断任何东西**：走目录、算 `sha256` 前 8 位、读写
     *   `.agentdeck/kb/state.json`（见 `state.ts`）。哪些算知识、几份合成一页、这页
     *   写什么，全在智能体那边。
     *
     *   为什么"有没有库""哪些变了"可以归代码，而"怎么合"不归：前者要么是一次 `stat`
     *   （不变量），要么是一遍遍历 + 哈希比对（算术，没有判断余地）；后者是取舍。
     *   界线就是这一句：**算术归代码，取舍归智能体**。
     */
    const facts = await collectKbFacts(ctx.workDir, parseExtensions(args))
    return renderKbPrompt(facts)
  },
}
