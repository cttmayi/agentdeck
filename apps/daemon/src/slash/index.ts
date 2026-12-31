import { kbCommand } from './kb/index.ts'

/**
 * 内置斜杠命令的注册表。
 *
 * ══════════════════════════════════════════════════════════════════
 * 斜杠命令是什么：**一句话的展开器**，不是新的执行入口
 * ══════════════════════════════════════════════════════════════════
 *
 * 聊天那一轮的第一句话 = 使用者打的那句话（D29 唯一投递通道）。斜杠命令的全部
 * 工作就是**把开头那个词换成一段固定的文本**，然后照常发出去——不另起 run、
 * 不改投递、不碰日志、不绕开工作目录规则。它和 `first-sentence.ts` 是两条互不
 * 相干的逻辑（后者组装的是平台那两块）。
 *
 * ★ 那"一段固定的文本"可以由命令自己**先做算术**：`/kb` 会判"有没有库"（一次
 *   `existsSync`）、走一遍目录算 `sha256` 前 8 位、再比对出**新增/变更/删除**三张清单
 *   （使用者 2026-12 两次修订：「有些固定行为建议用代码比较合理」→ 选"乙"：机器真相存
 *   进 `<资料目录>/.agentdeck/kb/state.json`）。界线一句话：**算术归代码，取舍归智能体**
 *   ——遍历、哈希、比对没有判断余地，让模型做只是多一处可能算错的地方；而"这些文件该
 *   怎么合、这页该写什么、哪些不算知识"永远在智能体那边。
 *
 *   ⚠️ 这些算术**必须便宜**：展开是同步挡在"发送"前面的（它没返回，使用者那句话就发不
 *   出去）。所以 `/kb` 的扫描有硬上限（见 `kb/state.ts` 的 `KB_SCAN_LIMITS`），撞上就
 *   如实说"没走完"，而不是让输入框卡住。
 *
 * 每条命令**一个目录**（`slash/<name>/`）：命令本体、它那段文案、它的测试放在
 * 一起。加一条命令 = 新建一个目录 + 在下面的数组里加一行（与 `runtime-table`
 * 那个套路一致：表只有一份，各实现各自成家）。
 *
 * ⚠️ **这些命令是平台自己的内置代码**，不是使用者可写的脚本目录。平台从不执行
 *   使用者写的代码（NG7 的明确范围决定），把这里做成"可插放的脚本"会直接越过
 *   那条线。
 *
 * ⚠️ **失败不许拦住发送**：调用方（聊天页）拿不到结果时一律按"没命中"处理，
 *   把使用者原句发出去。命令展开是锦上添花，它不能变成"消息发不出去"。
 */

/** 一次展开的上下文。 */
export interface SlashContext {
  /**
   * 当前对话的工作目录（**绝对路径**，由 daemon 按会话解析）。
   *
   * 为什么只给目录、不给别的：命令目前只做"在这个目录里干活"这一类事，
   * 目录就是它需要的全部环境。多给一份"对话历史"之类的入口，等于开一个
   * 现在没人用的口子（本仓库最忌讳那种"在接口里但不生效"的东西）。
   */
  workDir: string
}

export interface SlashCommand {
  /**
   * 命令词（**不带斜杠**）。只认整词相等：`/kb` 命中，`/kbx` / `/kb2` 都不命中。
   *
   * 不分大小写——命令是几个固定短词，大小写不同只是输入习惯。
   */
  name: string
  /** 界面上给的一行说明（要带什么参数）。不是解释性文案。 */
  usage: string
  /**
   * ★★ D524：内置命令还是技能命令。清单路由把它标进弹层项
   * （前端 `kind?: 'builtin' | 'skill'`：技能命令可钉住，内置不行）。
   */
  kind: 'builtin' | 'skill'
  /**
   * 技能的用途说明（清单里当弹层项的 `title`，60 条名字靠它分得清）。
   * 内置命令没有这一项。⚠️ **展开时不读它**——读 SKILL.md 取说明的代价
   * 只在构建命令表（`commandsFor`）时付一次（★★ D524）。
   */
  description?: string | null
  /**
   * 吃参数、返回**要发给智能体的那段话**。
   *
   * 返回空串 = **这件事不用智能体做**：界面这时什么都不发，只显示一句
   * "已执行 /<命令>"。为什么要留这一档：有些命令自己在本机把事做完就结束了
   * （比如"清一下某处的临时文件"），为它再跑一轮模型是纯浪费。
   *
   * ⚠️ 返回空串**不是错误**，也不许拿它当"没匹配"的表示——"没匹配"由
   *   `matchSlashCommand` 返回 null 表达，两者在界面上完全不同
   *   （一个什么都不发，一个原样发）。
   */
  build(args: string, ctx: SlashContext): Promise<string>
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [kbCommand]

/**
 * ★★ D524：把一条技能包装成 `SlashCommand`（与 `/kb` 同一个接口）。
 *
 * 技能命令与内置命令的差别只剩两处，都收在这一个对象里：
 *   · `kind: 'skill'`（弹层可钉住、清单标注来源）；
 *   · `build` 内部就是 `buildSkillPrompt`（点名 + `任务：` + 原话，见下）。
 * 名字（命令词）由闭包持有——技能命令**不进全局表**（那是纯函数匹配用的，
 * 读会话才知道有哪些技能），它属于"这个对话的命令表"（daemon 的 `commandsFor`）。
 */
export function skillCommand(
  name: string,
  description?: string | null,
  skillPackId?: string | null,
): SlashCommand {
  const commandName = skillPackId ? `${skillPackId}:${name}` : name
  return {
    name: commandName,
    usage: '/' + commandName,
    kind: 'skill',
    ...(description ? { description } : {}),
    async build(args: string): Promise<string> {
      return buildSkillPrompt(name, args)
    },
  }
}

export interface SlashMatch {
  command: SlashCommand
  /** `/kb` 之后剩下的原文（已 `trim`，**不切引号、不切词**）。 */
  args: string
}

/**
 * 一句话里的命令词 + 参数（**不查表**，纯解析）。
 *
 * 三条都由这一处决定，别处分叉就会出"弹得出、发不了"这类组合：
 *   ① 句首（`trimStart()` 之后）——"我记住：/kb"不算命令；
 *   ② 命令词到第一个空白为止，且必须**整词相等**——否则 `/kb` 会误吞 `/kbx`、
 *      `/usr/bin/env` 这种普通文本；
 *   ③ 参数是剩下的**原文**：路径里带空格、带逗号都原样交给命令自己解析
 *      （切词在这里做，命令就得再猜一遍使用者的意思）。
 * `name` 已小写（比较命令名时大小写不分，见 `matchCommand`）。
 */
export function parseSlash(text: string): { name: string; args: string } | null {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('/')) return null
  const rest = trimmed.slice(1)
  const m = /^([^\s]+)([\s\S]*)$/.exec(rest)
  if (m === null) return null
  return { name: (m[1] ?? '').toLowerCase(), args: (m[2] ?? '').trim() }
}

/**
 * ★★ D524：在**任意一张命令表**里找命令。命中返回命令 + 参数。
 *
 * 旧的 `matchSlashCommand` 只查全局表（内置），技能命令在路由里另写一段查找；
 * 现在内置与技能收进同一张表（daemon 的 `commandsFor`），查找也只有一个——
 * 命中与否的语义（没命中 = 不是命令 = 原句照发）在这里定一次。
 */
export function matchCommand(
  text: string,
  commands: ReadonlyArray<SlashCommand>,
): SlashMatch | null {
  const parsed = parseSlash(text)
  if (parsed === null) return null
  const command = commands.find((c) => c.name.toLowerCase() === parsed!.name)
  return command === undefined ? null : { command, args: parsed!.args }
}

/**
 * 展开一句话（**只查全局表**）。**没有命中就返回原句**（`name: null`），
 * 调用方据此照原样发送。
 *
 * 返回值里带上 `name` 是给界面用的：发了空串时它要显示"已执行 /kb"，而那句话
 * 里得有命令词；`prompt` 为空且 `name` 也有值时，界面就知道"什么都别发"。
 *
 * ⚠️ 这是给"没有对话上下文"的调用方用的（单测、以及展开路由读不到会话时的兜底）——
 * 对话场景请用 `commandsFor` 那张全表 + `matchCommand`。
 */
/**
 * ★★ D513：**技能也是命令**（`/poteto-mode 修这个 bug`）。
 *
 * 上游 pstack 的用法就是 `/poteto-mode …`——命令词 = 技能名，后面全是正文。这里做的
 * 就是"把句首那个词换成一句话"，与 `/kb` 同一个机制（不新开 run、不改投递）。
 *
 * ⚠️ 为什么平台**不解析技能的参数**：`/kb md,txt` 的后缀是平台自己消费的（要算后缀），
 *    而技能命令后面写的是**给模型的任务**——平台一解析就要为每条技能各写一套规则，
 *    那是第二份真相。所以技能命令只做两件事：点名技能、把余下的原文接回去。
 *
 * `label` 用**包名**（技能的来源）而不是"技能"两个字：菜单里要能一眼分出
 * "这是 pstack 带来的命令"，尤其当库里有几十条同名风格的东西时。
 */
/* ★★ D524：技能命令现在是 `skillCommand()` 造的 `SlashCommand`（见上），
 * 清单直接来自 daemon 的 `commandsFor`——不再需要单独拼清单的形状。 */

/** 早退用的名字提取（解析规则见 `parseSlash` 的说明）。 */
export function slashWord(text: string): string | null {
  return parseSlash(text)?.name ?? null
}

/**
 * 技能命令展开成的那句话：**只点名 + 余下原文**。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★ D522：正文**不**内联，正文的路径与"读完整再动手"的纪律进第一句话
 * ══════════════════════════════════════════════════════════════════
 *
 * 这一版先试过"把技能正文整段内联进这句话"（学 Claude Code 2.1.302：它的 CLI 把
 * `/名字` 就地展开成 `<command-message>`/`<command-name>`/`<command-args>` + **正文整段**）。
 * 实测下来不行，**这条消息就是使用者那一轮的话**（`Chat.svelte` 把展开结果当 user message
 * 发出去、`ChatTurn` 存的就是它），于是：
 *
 *   · 聊天记录里那条"用户消息"变成一整片英文方法论（16 KB 那几条尤为难看），
 *     而 Claude Code 敢这么干是因为它把注入正文标成 `isMeta`（对人隐藏），我们没有这个开关；
 *   · 正文与任务只隔一个空行 ⇒ `architect` 那种以"run the **arena** skill"收尾的正文，
 *     下一行紧接着就是使用者的任务，读起来像"正文最后一条要求"，边界是糊的；
 *   · 同一份正文在上下文里出现两次（注入目录一份文件、消息里一份），不一致时模型照哪份办说不清。
 *
 * 改成学 **Codex 0.157.1**：用户消息保持"使用者说过的样子"，技能的位置与纪律写在
 * **第一句话**里（`{{skillRoot}}` + "先读完那份 `SKILL.md` 再动手，读不到就停下来告诉我"，
 * 见 `first-sentence.ts` 的 `DEFAULT_TEMPLATES`）。所以这里只做一件事：点名。
 *
 * ⚠️ 为什么不在这里写路径：展开发生在**发送之前**，那时还不知道隔离有没有生效、
 *   技能最终落在受管运行时目录还是工作目录子目录（`executor` 注入完才知道）。
 *   硬写一个路径可能是错的——而错的路径比没有路径更坏。路径由第一句话给。
 *
 * ⚠️ 余下原文前面带 `任务：`——这一条消息里**有两个说话的人**：前一句是平台说的
 *   （"按技能 X 那套走"），后一句是**使用者**说的。不标的时候两者只是两段裸文本，
 *   两种情况下会糊：任务本身是多段的（第一段看着像平台那句的延续）、或者任务以
 *   承接词开头（"继续""接着改""还有一处……"）——这两种在实际使用里都很常见。
 *   只加一个词就够了；**不用** `---- 以下是… ----` 那种横幅：那个写法在仓库里专门
 *   表示"这是第三方材料，**不是**指令"（附件清单），而任务正是指令，用同一个符号
 *   会把那条语义弄糊，还往使用者那句话里多加两行平台脚手架。
 *   不写任务（`/名字` 单发）时不出现空的「任务：」。
 */
export function buildSkillPrompt(name: string, args: string): string {
  // 只点名；正文在哪、怎么读，由第一句话的 `{{skillRoot}}` 与那句纪律负责。
  const head = `按技能 \`${name}\` 的那套走（先把它的正文 \`${name}/SKILL.md\` 完整读完，再动手）。`
  return args === '' ? head : `${head}\n\n任务：${args}`
}
