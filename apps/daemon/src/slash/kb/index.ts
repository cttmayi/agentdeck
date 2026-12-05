import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SlashCommand } from '../index.ts'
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
 * **没有目录参数**（使用者 2026-12 定）：命令只作用于**当前对话的工作目录**。
 * 少一个参数，就少一类"给错了目录、结果在别处建了库"的事故；要换目录就新建一个
 * 对话、把工作目录指过去（对话的工作目录本来就在建的时候定）。
 *
 * 唯一的参数是**后缀清单**，默认 `md`。它是命令里**必须**能调的东西：一个目录里
 * 常常既有 md、也有 txt/json/csv，全收会把一堆不是知识的文件也读进来（花钱、也
 * 冲淡结果），所以"只看哪些类型"由使用者一句话说清。
 */

/**
 * 解析后缀参数。纯函数，有单测（输入框每发一次就要算一次，而且规则要能被钉住）。
 *
 * 三条规则：
 *   ① 逗号、空格、换行都算分隔符（`/kb md,txt` 与 `/kb .md .txt` 是同一件事）；
 *   ② 前导点可有可无、大小写不分（`.MD` = `md`）——都是"这种文件"的意思；
 *   ③ 只留字母数字：后缀是要拼进那段话（以及随后的筛选）里的，让它带着 `/`、
 *      `..`、引号之类的字符过去没有任何好处；**清理之后为空的项直接丢掉**
 *      （`/kb ,,,` 不是"什么都不收"）。
 *
 * 全空（或全是垃圾）⇒ 退回默认 `md`：使用者敲了个 `/kb` 却什么都收不到，
 * 那不是他想要的；默认值就在这里生效一次。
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
 * ★ 2026-12（使用者修订："判断 INDEX.md 是否存在，我考虑用代码来做，有些固定行为
 *   建议用代码比较合理"）：这件事是**不变量**、成本近乎零，而交给模型是"每一轮都
 *   可能判错一次"，且要它先判再看两支文案（多读一半它不需要的东西）。所以判断归
 *   这里，文案归 `template.ts`（按相位各写一份）。
 *
 * ⚠️ 只判"在不在"，**不读它的内容**：内容正确与否（表全不全、指纹格式对不对）仍然
 *   由智能体自己负责——平台不校验它的产出（NG7 之外的那个边界：平台不改写、也不
 *   替它判断）。判到"在"就说更新，判到"不在"（含目录不存在、没权限、路径为空）就说
 *   建库：这两个里更安全的是"建库"——它至少不会漏读文件。
 */
export function kbPhaseOf(workDir: string): KbPhase {
  const root = workDir.trim()
  if (root === '') return 'build'
  try {
    return existsSync(join(root, KB_DIR, KB_INDEX_FILE)) ? 'update' : 'build'
  } catch {
    // `existsSync` 正常不会抛（没权限也返回 false），但"判相位"这一步绝不许
    // 把命令展开拦下来 ⇒ 兜底按建库
    return 'build'
  }
}

export const kbCommand: SlashCommand = {
  name: 'kb',
  /** 界面上那一行：`/kb [后缀]`——它回答"要不要带参数、带什么"。 */
  usage: '/kb [后缀]',
  async build(args, ctx): Promise<string> {
    /*
     * ★ 除了这一次 `stat`，**不读任何文件**：目录里有哪些文件、哪些变了、跳过哪些，
     *   全由智能体自己去看（那是它的活）。
     *
     *   为什么"有没有库"可以归代码、而"有哪些变化"不归：前者是一次 `stat`、没有判断
     *   余地（不变量）；后者要遍历 + 算指纹 + 比对，一旦平台也算，就会长出第二份判断，
     *   两份一分叉，就是"表里说变了 3 份、它却读了 5 份"这种没人认账的错。
     */
    return renderKbPrompt({ phase: kbPhaseOf(ctx.workDir), extensions: parseExtensions(args) })
  },
}
