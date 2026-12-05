import type { SlashCommand } from '../index.ts'
import { renderKbPrompt, KB_DEFAULT_EXTENSIONS } from './template.ts'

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

export const kbCommand: SlashCommand = {
  name: 'kb',
  /** 界面上那一行：`/kb [后缀]`——它回答"要不要带参数、带什么"。 */
  usage: '/kb [后缀]',
  async build(args, ctx): Promise<string> {
    /*
     * ★ 这里**不读任何文件**：`.agentdeck/kb/INDEX.md` 在不在、有哪些文件变了，
     *   全由智能体自己去看（那是它的活，也是唯一真相）。
     *
     *   为什么不在这里顺手读一眼、再把结果写进文案（那样文案确实会更准）：
     *     ① 使用者定的是"活归智能体"；平台一旦开始算这些，就会长出第二份判断，
     *        两份判断一分叉，就是"表里说变了 3 份、它却读了 5 份"这种没人认账的错；
     *     ② 这里多一次目录遍历，每敲一次 `/kb` 就多一次 IO；而智能体无论如何都要
     *        把目录走一遍——同一份工作做两遍不会让结果更好。
     */
    return renderKbPrompt({ workDir: ctx.workDir, extensions: parseExtensions(args) })
  },
}
