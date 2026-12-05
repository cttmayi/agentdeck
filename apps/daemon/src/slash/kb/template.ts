/**
 * `/kb` 展开成的那段话——**这个功能的全部产品口径都在这一个文件里**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这些字为什么写在代码里，而不是放进一个技能
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者 2026-12 定：斜杠命令做成"一段代码"，不是技能包。于是这段文案必须**自带
 * 全套口径**——目录树怎么写、页头几行、出处怎么指、什么时候算更新完成。代价是它比
 * "命令点名技能"那种做法长（几十行，作为一条聊天消息发出去），换来的是：加一条命令
 * 只要改一个目录，不必再装/更新/挂/卸一个技能，也不会出现"技能没装上、命令却照样
 * 发出去"这种只有一半生效的状态。
 *
 * ══════════════════════════════════════════════════════════════════
 * 三次修订（都是使用者当场拍的）
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **"有没有库"由代码判**（`kbPhaseOf`，一次 `existsSync`），这段文案按相位各写一份。
 *    第一版把 `.agentdeck/kb/index.md` 在不在留给模型去看，于是两段都写着、模型每轮
 *    都要先判一次，而且必然读了用不到的那一半。
 *
 * ② **路径全是相对的**：文案里不出现任何绝对路径——执行这一轮的进程 cwd 就是资料根
 *    目录，`.agentdeck/kb/index.md` 这样写它就打得开。文案短、不把家目录抄进聊天记录、
 *    换设备不会失效。`renderKbPrompt` 因此**不收**工作目录这个参数。
 *
 * ③ **"哪些变了"也由代码算**（"乙"：机器真相放 `.agentdeck/kb/state.json`）。这段文案
 *    从"你去比指纹"变成"**清单已经算好了，在这**"：走目录、算 `sha256`、比对三类变化
 *    都是固定的机械动作，让模型做只是多一处可能算错的地方。
 * ④ **三个文件各管一件事**（使用者 2026-12：「它（index.md）主要用于索引，就不承担
 *    是否变化等角色了，你主要按功能再思考一下」）：
 *
 *      · `state.json` —— **变化**（平台写：路径、大小、`mtime`、`sha256` 前 8 位）；
 *      · `wiki/index.md` —— **索引**（智能体写：按主题分组的页表；**不记指纹、
 *                       不记大小/修改时间、也不列原始资料**）；
 *      · 页头 `Sources` / `Witnessed` —— **覆盖与版本**（"这份进库了没有、进的是哪一版"）。
 *
 *    这一改把第一版那 398 行的逐文件表删掉了：那张表 38% 是 `state.json` 已经存着的
 *    机器列（大小 / 修改时间 / 指纹），另有 67% 的「第一行」与「标题」重复——让智能体
 *    逐行手抄一份平台已经算好的事实，既是白干，也必然漂。
 *
 * ⑤ **只留一份索引，而且它住在 `wiki/` 里**（使用者 2026-12：「有 2 个 index，外面那个
 *    是不是就没有用了、以前是用来检查的」——**对**）：
 *
 *      · 第一版有两份索引：库根的 `INDEX.md`（398 行文件表 + 指纹，**给智能体做变化基线**）
 *        和 `wiki/index.md`（页表）。`state.json` 接手算变化之后，外面那份的**原始用途就没了**；
 *      · 而它又本该是 wiki 的索引：上游 LLM wiki 的 index 就是 `wiki/index.md`，它 index 的是
 *        **文章**（`Article | Summary | Updated`），来源记在文章的元数据里，**没有哪份文件在
 *        index 原始资料**；
 *      · 所以现在：`wiki/index.md` = 全库唯一索引（按主题分组、一行一篇页、链接相对 `wiki/`），
 *        库根下不再有任何 index；`state.json` 是平台账（不是索引，不进 wiki）；没进库的东西
 *        （二进制 / 符号链接 / 读不了 / 范围外）只在**收尾自报**里说，不落盘。
 *      · 相位判据跟着从"库根有没有 index.md"变成"`wiki/index.md` 在不在 **或** `wiki/` 下已有页"——
 *        后者是为了不把"索引漏写但页都在"的库判成没建过（整库重写既费钱、又把好页重来一遍）。
 *
 *    ⚠️ **安全阀要挂在页上**：平台不知道上一轮是否被打断（CLI 报错、人点停止），
 *    所以"**没有被任何一页 `Sources` 提到的口径内文件，仍按新增处理**"、
 *    "**页的 `Witnessed` 与这次给的指纹对不上，那页仍按变更处理**"这两句不许删——
 *    它们是"被打断一次"不会变成"那批资料永远不进库"的唯一依据。
 *
 * ══════════════════════════════════════════════════════════════════
 * 每一条规则都是踩过或量出来的
 * ══════════════════════════════════════════════════════════════════
 *
 * 前情：2026-12 拿一个装好的 `karpathy-llm-wiki`（Karpathy "LLM Wiki" 模式的社区实现）
 * 在真实目录上跑过一遍，132 篇资料 ⇒ **86/132 篇正文照抄原文**（相似度中位 0.92）、
 * **0 个交叉引用**、**94/132 行索引摘要 = 原文首句**、`raw/` 又复制一份（磁盘三份）。
 * 所以下面几条写成硬规矩，而不是"建议"：
 *
 *   · 不复制原文、不重排原目录（出处直接指原文件）——它那套 `raw/` 是净损失；
 *   · 一页一主题（不是一份一页）——"一份一页"就是照抄的入口；
 *   · Summary 与正文都不许搬原文——它的模板写着不许抄，132 篇里 86 篇抄了；
 *   · 索引不许交给"随手写"——摘要抄首句等于没有摘要；
 *   · 指纹（`mtime · sha256 前 8 位`）——"哪些变了"必须由磁盘说，不能由记忆说。
 *
 * ⚠️ 这里是**唯一**写这段文案的地方。`kb.test.ts` 钉着它的关键约束（两个相位各自该说
 *   什么、清单与安全阀、有后缀、五条硬规矩、**没有绝对路径**），改口径就改这里。
 */

import {
  KB_SCAN_LIMITS,
  type KbDiff,
  type KbFileRecord,
  type KbPhase,
  type KbScanSkip,
} from './state.ts'

/** 默认只收 markdown：绝大多数资料目录的主体就是它。 */
export const KB_DEFAULT_EXTENSIONS = ['md'] as const

/**
 * 知识库目录（相对资料根目录）。
 *
 * 形状照搬上游 LLM wiki（`karpathy-llm-wiki` 那份技能）：**`wiki/` 才是库**，
 * 索引与日志都住在它里面——
 *
 *   `.agentdeck/kb/state.json`   ← 平台账（哪些变了；上游没有这一层，这是我们的增量）
 *   `.agentdeck/kb/wiki/index.md` ← 全局索引（wiki 的入口，**全库唯一一份索引**）
 *   `.agentdeck/kb/wiki/log.md`   ← 只追加的运行记录
 *   `.agentdeck/kb/wiki/<主题>/<篇>.md` ← 知识页
 *
 * ⚠️ 2026-12（使用者问「有 2 个 index，外面那个是不是就没用了、以前是用来检查的」）：
 *   第一版有两份索引——库根的 `INDEX.md`（398 行文件表 + 指纹，**给智能体做变化基线**）
 *   和 `wiki/index.md`（页表）。`state.json` 接手算变化之后，外面那份的原始用途**没有了**；
 *   而它又本该是 wiki 的索引（上游的 index 就是 `wiki/index.md`，它 index 的是**文章**，
 *   不是原始资料）。所以现在只留一份、并且住在 wiki 里。
 */
export const KB_DIR = '.agentdeck/kb'

/** wiki 目录（相对知识库目录）——索引与日志住在这里，和上游同一个形状。 */
export const KB_WIKI_DIR = 'wiki'

/** 索引（相对知识库目录）：`wiki/index.md`。它不在 = 还没建过库（见 `kbPhaseOf`）。 */
export const KB_INDEX_FILE = `${KB_WIKI_DIR}/index.md`

/**
 * 日志（相对知识库目录）。
 */
export const KB_LOG_FILE = `${KB_WIKI_DIR}/log.md`

/**
 * 平台文件目录（相对知识库目录）——**平台写、智能体只读**。
 *
 * 使用者 2026-12 定调（照 D255「资料的形式动态输入到工作目录」的老路）：
 * 「可以复制一下文件到工作目录中，可以是 MD 说明，也可以是 ts 脚本等…让返回 prompt 变得简单」。
 *
 *   `platform/guide.md`   ← 全部口径（说明书；每次 `/kb` 覆盖写，见 `platform-files.ts`）
 *   `platform/check.mjs`  ← 自检脚本（只读、确定性；智能体收尾时跑它）
 *   `platform/stamp.mjs`  ← 指纹盖章脚本（按账本填页头 `Witnessed`；D439 起那段话不再列指纹）
 *
 * ⚠️ 和 `wiki/` 分开是有意的：`wiki/` 是**产出**（智能体写），`platform/` 是**平台的东西**
 *   （智能体只读）。混在一处，早晚有人把说明书当资料、或者把说明书当产出删掉。
 */
export const KB_PLATFORM_DIR = 'platform'

/** 说明书（相对知识库目录）。 */
export const KB_GUIDE_FILE = `${KB_PLATFORM_DIR}/guide.md`

/** 自检脚本（相对知识库目录）。 */
export const KB_CHECK_FILE = `${KB_PLATFORM_DIR}/check.mjs`

/** 指纹盖章脚本（相对知识库目录）：按平台账本把 `Witnessed` 填进页头（见 D439）。 */
export const KB_STAMP_FILE = `${KB_PLATFORM_DIR}/stamp.mjs`

/** 清单脚本（相对知识库目录）：从账本里把这趟的文件清单打出来（见 D441）。 */
export const KB_LIST_FILE = `${KB_PLATFORM_DIR}/list.mjs`

/** 记账脚本（相对知识库目录）：智能体用它把"哪些已经进库"记进账本（见 D442）。 */
export const KB_MARK_FILE = `${KB_PLATFORM_DIR}/mark.mjs`

/**
 * 这一次是建库还是更新。
 *
 * ⚠️ `build` 在这里是名词（"建库"那一趟），与 `SlashCommand.build()` 那个动词同名，
 *   读的时候别混。
 */
/* 相位类型只在 `state.ts` 定义一处（状态里要记"这一趟是什么相位"），这里只是转出去用。 */
export type { KbPhase }

export interface KbPromptInput {
  /** 由代码判出来的相位（见 `kb/index.ts` 的 `kbPhaseOf`）。 */
  phase: KbPhase
  /** 这次只看这些后缀（小写、不带点）。 */
  extensions: readonly string[]
  /** 口径内文件的指纹表（平台算好的，整份给）。 */
  files: Readonly<Record<string, KbFileRecord>>
  /** 更新相位的三类变化（建库相位不看它）。 */
  diff?: KbDiff
  /** 平台没算指纹的那些（跳过原因会原样进文案）。 */
  skipped: readonly KbScanSkip[]
  /** 撞到文件数上限了：还有没看过的。 */
  truncated: boolean
  /**
   * 说明书有没有真的落到盘上（见 `platform-files.ts`）。
   *
   * `false` ⇒ 那段话里不再写"去读说明书"（那会是个悬空引用），改为**把全文贴在最后**。
   * ⚠️ 少写这一档也是可以的，但那等于"文档说去哪儿读、而那儿什么都没有"——正是本仓库
   *   最恨的那类不一致。
   */
  guideWritten?: boolean
}

/**
 * 一次最多列多少行指纹表。
 *
 * 超过就只列前面这些并说清"还有 N 份没列出"——**不假装列全了**：智能体仍然要按后缀
 * 自己扫一遍目录结构（它本来就得走目录才能写「目录结构」那段），清单是给它省掉
 * "算指纹"这道算术，不是"目录里有什么"的唯一来源。
 */
const MAX_LISTED = 400

/**
 * 那段话里最多逐条列多少行（D441）。
 *
 * 起因：使用者 398 份的库，建库那一轮那段话 17,176 字符里 **16,024 是清单**，而那段话
 * 同时是**聊天里显示的那条消息**。清单是数据、不是口径 ⇒ 超过这个数就只说数量，
 * 让智能体自己去 `platform/list.mjs` 取（那是只读的纯格式化，数据来自平台这本账）。
 * ⚠️ 清单一定还在**某个**能取到的地方——不许出现"说了有 398 份、却拿不到清单"。
 */
const MAX_INLINE_ROWS = 40

/** 超过 `MAX_INLINE_ROWS` 时替换掉逐条清单的那一句。 */
function tooLong(count: number, section: string): string[] {
  return [
    `    （${count} 份，太长没逐条列）要清单就跑：`,
    `    \`node ${KB_DIR}/${KB_LIST_FILE} --${section}\``,
  ]
}

/** `    - 201903/xx.md  (2025-03-14T10:22:31 · 1a2b3c4d)` */
function fileRows(
  files: Readonly<Record<string, KbFileRecord>>,
  rels: readonly string[],
  withFp = true,
): string[] {
  const lines = rels
    .slice(0, MAX_LISTED)
    .map((rel) => (withFp ? `    - ${rel}  (${files[rel]?.fp ?? '—'})` : `    - ${rel}`))
  if (rels.length > MAX_LISTED) {
    lines.push(`    …还有 ${rels.length - MAX_LISTED} 份没有列出（太多）；目录里到底有什么，你自己扫一遍。`)
  }
  return lines
}

/** 平台没算指纹的那些：一句一条，最多报 20 条（再多就不是给人看的了）。 */
function skipRows(skipped: readonly KbScanSkip[]): string[] {
  if (skipped.length === 0) return []
  const lines = skipped.slice(0, 20).map((item) => `    - ${item.rel}：${item.reason}`)
  if (skipped.length > 20) lines.push(`    …还有 ${skipped.length - 20} 份同样的原因，没有逐条列出。`)
  return ['  平台没算指纹的：', ...lines]
}

/**
 * 拼出 `/kb` 的那段话。
 *
 * 纯字符串拼接（不碰文件系统、不收工作目录）：命令展开必须**永远能返回一段话**。
 * 走目录/算指纹/判相位在 `kb/index.ts` 与 `state.ts`（那里才有 fs）。
 */
export function renderKbPrompt(input: KbPromptInput): string {
  const extList = input.extensions.map((e) => `.${e}`).join('、')
  const total = Object.keys(input.files).length
  const diff = input.diff ?? { added: [], changed: [], deleted: [], outOfScope: [] }
  const changeCount = diff.added.length + diff.changed.length + diff.deleted.length
  const outOfScope = diff.outOfScope ?? []

  // ── 一、这一趟该怎么做 ────────────────────────────────────────────
  const phaseBlock: string[] = []
  if (input.phase === 'build') {
    phaseBlock.push(
      `这次是**建库**：${KB_DIR}/${KB_INDEX_FILE} 现在还不存在（平台已经查过），`,
      '所以这次扫到的每一份都按**新增**处理：逐个读正文、按主题建页。',
      '',
      `平台已经走了一遍目录：口径内共 **${total} 份**（指纹不用你抄）。`,
      `指纹由收尾时的 \`${KB_DIR}/${KB_STAMP_FILE}\` 按平台的账盖进页头 \`Witnessed\`——`,
      '你只要把每页的 `Sources` 写对（下一轮判"这页该不该更"就是拿盖上去的那串比）。',
      ...(total > MAX_INLINE_ROWS
        ? [
            `清单太长（${total} 份），没在这段话里逐条列。**先把它取出来**：`,
            `\`node ${KB_DIR}/${KB_LIST_FILE} --files\`（只读，按平台这本账列全部路径）。`,
          ]
        : ['    · 口径内的文件：', ...fileRows(input.files, Object.keys(input.files).sort(), false)]),
    )
  } else if (changeCount === 0) {
    phaseBlock.push(
      `这次是**更新**：${KB_DIR}/${KB_INDEX_FILE} 已经在了（平台已经查过）。`,
      `平台走了一遍目录、算过指纹：**本轮没有文件变化**（新增 0 / 变更 0 / 删除 0，口径内共 ${total} 份）。`,
    )
    if (outOfScope.length > 0) {
      phaseBlock.push(
        `另有 ${outOfScope.length} 份在盘上、但不在这次的后缀范围里（没算它们，也没算成删除）。`,
      )
    }
    phaseBlock.push(
      '',
      '⚠️ 这个"没变化"是相对**账本里的"已进库"**算的。所以还有两种可能，别漏：',
      `  · 某份资料**没有任何一页的 \`Sources\` 提到**、账本里却记着"已进库" ⇒ 那只是记了假账，`,
      `    你跑 \`node ${KB_DIR}/${KB_CHECK_FILE}\` 会看到「记了假账」一档，照它补；`,
      '  · 核对之后确实没活，就只回一句"本轮没有文件变化"，不要为了有产出去动东西。',
    )
  } else {
    phaseBlock.push(
      `这次是**更新**：${KB_DIR}/${KB_INDEX_FILE} 已经在了（平台已经查过）。`,
      `平台走了一遍目录、算过指纹，相对账本里的\"已进库\"，变化是：新增 ${diff.added.length} / 变更 ${diff.changed.length} / 删除 ${diff.deleted.length}（口径内共 ${total} 份）。`,
      '**只读"新增"和"变更"的那几份**；没变的一个字节都不要读。',
    )
    if (diff.added.length > 0) {
      phaseBlock.push(
        '',
        '  · 新增（这些是新的，要读、要建页；指纹不用你抄，收尾的 stamp 会盖）：',
        ...(diff.added.length > MAX_INLINE_ROWS
          ? tooLong(diff.added.length, 'added')
          : fileRows(input.files, diff.added, false)),
      )
    }
    if (diff.changed.length > 0) {
      phaseBlock.push(
        '',
        '  · 变更（这些要重读、更新对应的页）：',
        ...(diff.changed.length > MAX_INLINE_ROWS
          ? tooLong(diff.changed.length, 'changed')
          : fileRows(input.files, diff.changed)),
      )
    }
    if (diff.deleted.length > 0) {
      phaseBlock.push(
        '',
        `  · 删除（这些在磁盘上没了：对应的页标 \`Status: Outdated\`，页面不删）：`,
        ...(diff.deleted.length > MAX_INLINE_ROWS
          ? tooLong(diff.deleted.length, 'deleted')
          : diff.deleted.map((rel) => `    - ${rel}`)),
      )
    }
    if (outOfScope.length > 0) {
      /*
       * ★★ 这一档**不是删除**（使用者 2026-12 的那个问题逼出来的）：它还在盘上，只是这次
       *   的后缀没包含它。算成"删除"会让智能体把好页标成过时——而硬规矩写的是
       *   "范围缩小 ⇒ 旧行保留、不静默删"。平台自己判对，那句规矩才站得住。
       */
      phaseBlock.push(
        '',
        `  · 范围外（${outOfScope.length} 份在盘上、但不在这次的后缀里：`,
        '    **不要读它们、不要动它们对应的页、更不要标 Outdated**；在收尾自报里说一句就够）：',
        ...(outOfScope.length > MAX_INLINE_ROWS
          ? tooLong(outOfScope.length, 'out-of-scope')
          : outOfScope.map((rel) => `    - ${rel}`)),
      )
    }
    /*
     * ★★ D442：差集的基线是**账本里的"已进库"**，不是平台上一次的磁盘快照。所以这一段的
     *   含义变了：从前是"平台账本可能超前，你按页去推理"；现在是"账本可能落后（比如上一趟
     *   漏跑了记账），你按页去**把账补上**"。后者是具体动作，不是让模型自己推理。
     */
    phaseBlock.push(
      '',
      '⚠️ 差集比的是**账本里的"已进库"**（不是上一次扫描）。所以清单可能把做过的又列出来——',
      '  · 「新增」里如果这一份**已经出现在某一页 `Sources` 里**：别重读，用收尾的 `mark.mjs --files` 把它记上账；',
      '  · 「变更」里如果某页 `Witnessed` **已经等于**上面给的新指纹：也别重读，同样用 `--files` 记账。',
      '  · 都没做过才读。账本落后不会让你漏东西，但会让你白读一遍——顺手把账补上就行。',
    )
  }
  if (input.truncated) {
    phaseBlock.push(
      '',
      `⚠️ 这次**没走完**（撞到平台的扫描上限：${KB_SCAN_LIMITS.maxFiles} 份 / ${Math.round(KB_SCAN_LIMITS.maxTotalHashBytes / 1024 / 1024)} MB）：`,
      '清单可能不全。没算到的那些，按"没被任何页提到就算新增"处理；或者把后缀说窄一点再跑一次。',
    )
  }
  phaseBlock.push(...skipRows(input.skipped).map((line) => (line === '' ? '' : line)))

  return [
    '维护当前工作目录的知识库。这个对话的工作目录就是资料根目录，',
    `下面所有路径都相对它（写成 \`${KB_DIR}/…\` 那种，不要写绝对路径）。`,
    `只看这些后缀的文件：${extList}。`,
    '',
    ...phaseBlock,
    '',
    ...guideLines(input.guideWritten !== false),
    '',
    '底线（这几条不翻说明书也必须守）：',
    `  · 产出只写在 ${KB_DIR}/${KB_WIKI_DIR}/ 下；${KB_DIR}/${KB_PLATFORM_DIR}/ 和 ${KB_DIR}/state.json 是平台的，**只看、不写、不删**；`,
    '  · 每页页头五行必须齐（`Topic` / `Summary` / `Sources` / `Witnessed` / `Updated`）；`Witnessed` 那一行**别自己写**，',
    `    \`Sources\` 写对就行——收尾的 \`${KB_DIR}/${KB_STAMP_FILE}\` 会按平台的账把指纹盖上去；`,
    '  · 文件被删 ⇒ 对应页标 `Status: Outdated`，页面不删；',
    '  · 盘上有、但不在这次后缀里的旧文件 ⇒ 不进索引、不读；对应的页原样留着（**不许**标 Outdated）；',
    '  · 三类变化一个都没有 ⇒ 只回一句"本轮没有文件变化"，不要为了有产出去动东西。',
    '',
    `收尾：① 先跑 \`node ${KB_DIR}/${KB_STAMP_FILE}\`（按平台的账把指纹盖进页头 \`Witnessed\`，只改那一行）；`,
    `② 再跑 \`node ${KB_DIR}/${KB_MARK_FILE} --run\`（**把这次读进去的记上账**；判过"不入库"的用 \`--skip\`）——`,
    `   这是下一趟"只读变化过的那几份"的依据，漏跑会让下一趟把做过的又当新增（白读一遍）；`,
    `③ 最后跑 \`node ${KB_DIR}/${KB_CHECK_FILE}\`（结构自检：只读、不改盘）——`,
    '  按它报的「必须修」改，「建议修」看情况，「还没进库」的读进去（或说清为什么不读），「需你判断」的自己拿主意。',
    '  然后自报一段：这轮做了什么、建或改了哪几页、跳过了什么（二进制 / 符号链接 / 读不了的 /',
    '  不在后缀范围内的，只在自报里说，不要写进索引）。',
    ...(input.guideWritten === false ? ['', ...fallbackGuideLines()] : []),
  ].join('\n')
}

/** 「去哪儿读口径」那两句；`written === false` 时换成一句如实说明。 */
function guideLines(written: boolean): string[] {
  if (!written) {
    return [
      `⚠️ 平台这次没能把 \`${KB_DIR}/${KB_GUIDE_FILE}\` 写进目录（权限或磁盘的问题）。`,
      '**说明书全文附在这段话的最后**，照它做；下一轮再跑 `/kb` 会把文件补上。',
    ]
  }
  return [
    `**先读 \`${KB_DIR}/${KB_GUIDE_FILE}\`（平台刚写进目录的说明书，约两屏）**：那里是全部口径——`,
    '索引怎么写、知识页怎么组织、页头五行、日志、自检怎么用。照着做，不要跳过。',
  ]
}

/** 兜底：说明书没能落到盘上时，把全文贴在这段话的末尾。 */
function fallbackGuideLines(): string[] {
  return ['', `── 说明书全文（本应住在 ${KB_DIR}/${KB_GUIDE_FILE}）──`, '', renderKbGuide(), '── 说明书全文到此 ──']
}

/**
 * `platform/guide.md` 的全文 —— **全部口径细节**都住在这里。
 *
 * 使用者 2026-12：「可以复制一下文件到工作目录中…让返回 prompt 变得简单」。搬出来之前，
 * 这 2,500 多字全塞在那段 prompt 里；而 `/kb` 展开的那段话**同时是显示在聊天里的那句话**
 * （显示 = 投递），结果每敲一次 `/kb`，对话里就贴一大段说明书。
 *
 * ⚠️ 这不省 token（智能体读文件同样花 token）。省的是**人看到的东西**，外加两件：
 *   · 中途忘了细节可以**再读一遍**，比翻聊天记录可靠；
 *   · 同一份文字给人看也方便（`cat .agentdeck/kb/platform/guide.md`）。
 *
 * ⚠️ 与 `renderKbPrompt` 的分工是硬边界：**只有这个函数返回的东西算"口径细节"**。
 *   `kb.test.ts` 一条判据钉着"那段话里不许再出现这些细节"——两边各写一份，早晚分叉。
 */
export function renderKbGuide(): string {
  return [
    '# 知识库说明书',
    '',
    '> 每次 `/kb` 由平台覆盖写。它是**说明书**，不是资料：不参与索引，也不要当来源引它。',
    '',
    `一句话：读工作目录里的资料 ⇒ 按主题写成 ${KB_DIR}/${KB_WIKI_DIR}/ 下的知识页 ⇒`,
    `用 \`${KB_WIKI_DIR}/index.md\` 做目录 ⇒ 在 \`${KB_WIKI_DIR}/log.md\` 记一笔。`,
    '',
    `二、${KB_WIKI_DIR}/index.md —— 库的索引（全库只有这一份）`,
    '  · 它只回答"库里有哪些页"：`# 知识库索引` 开头，**按主题分组**——每个主题先一行"这个主题收什么"，',
    '    再跟一张表：页 | 一句话 | 更新于。',
    '  · 「页」写成**相对 `wiki/` 的链接**，点得开：`[跑步入门](health-fitness/running-training.md)`；',
    '    「一句话」抄该页页头 `Summary`、「更新于」抄该页页头 `Updated`（页是唯一出处，索引只给它做目录）。',
    '  · 它**不记指纹、不记大小/修改时间、也不列原始资料**：指纹只进页头 `Witnessed`；原始资料的账在平台那本',
    `    ${KB_DIR}/state.json（别读它当记录、更别写它）。`,
    '',
    `三、知识页（写在 ${KB_DIR}/${KB_WIKI_DIR}/<主题>/<篇>.md）—— 内容的主体`,
    '  · **一页一主题，不是一份资料一页**：同一主题的多份资料合成一页；页名按概念起，不按来源文件名起。',
    '  · `wiki/` 只许**一层**主题目录（不许 `wiki/a/b/c.md` 这种深嵌套）。',
    '  · 每份**新增**资料先做一次处置判断：拿它的主题词与同义词**全文搜一遍 `wiki/`**，然后落成四选一——',
    '    ① 新概念 ⇒ 建一页；② 同一论点 ⇒ 并进已有的那一页（把来源加进 `Sources`；指纹由 stamp 补）；',
    '    ③ 与现有说法冲突 ⇒ 并进去，并在**冲突的那一句下面**标 `Status: Disputed`；',
    '    ④ **没带来新知识** ⇒ 保留资料、**只记运行日志、不建页**，并用 `mark.mjs --skip` 记上（别让它每轮都回来问）。',
    '    ⚠️ ④ 是**正经结局**（上游那份技能的原话是 "do not force an article out of a thin source"）：',
    '    一份薄资料硬造一页，只会稀释整个库、也让下一轮多读一遍。',
    '  · 页头五行，缺一不可：',
    '      > Topic: <主题，与所在目录同名>',
    '      > Summary: <一句话，说清这页讲什么>',
    '      > Sources: <来源文件，相对资料根目录的路径；多份用逗号分隔>',
    '      > Witnessed: <来源指纹，与 Sources 一一对应；**由 platform/stamp.mjs 按平台账本盖上去，你别自己写**>',
    '      > Updated: <YYYY-MM-DD>',
    '    指纹的写法是 `修改时间 · sha256 前 8 位`，形如 `2025-03-14T10:22:31 · 1a2b3c4d`。',
    '    ⚠️ 这一行**不要自己算、也不要自己编**：收尾跑 `platform/stamp.mjs`，它按平台的账本逐字盖上去；',
    '    你写错了格式，下一轮就会把整库判成"全变了"。',
    '  · `Sources` + `Witnessed` 就是"这份资料进库了没有、进的是哪一版"——这是全库**唯一**的',
    '    覆盖记录：你更新一页时，这两行必须跟着改，否则下一轮会把那页判成该更。',
    '  · **Summary 不许抄原文的首句**；正文也不许把原文整段搬进来——原文留在原文件里，',
    '    这一页写"读到的事实"，按主题重新组织。',
    '  · Sources 只写相对资料根目录的路径（不写 `../`、不写绝对路径），必须真的存在、必须在这个目录里。',
    '  · 页与页之间用 `## See Also` 互链：只连真正相关的，宁少勿滥。',
    '  · 旧页不删：过时的页头加 `> **Status: Outdated**（YYYY-MM-DD）`，说法冲突的加 `> **Status: Disputed**`',
    '    （更细的做法是写在冲突的那一句下面，保留原句、不静默改写历史）。',
    '',
    '四、运行日志',
    `  · ${KB_DIR}/${KB_LOG_FILE}：**只追加**，每条一小段：`,
    '    `## [日期] 建库|更新 | <这次的主线一句话>`，下面三行：`- 读了：…` / `- 建或改了哪几页：…`',
    '    / `- 处置：<哪份是新建 / 并入 / 冲突 / 无新知识>`。',
    '    ⚠️ 「无新知识」那几份**必须**记在这里——它是这一档唯一的落盘痕迹（下一轮看日志就知道不用再碰）。',
    `  · 索引只有 ${KB_DIR}/${KB_INDEX_FILE} 这一份：**不要**另开别的索引，也**不要**在 ${KB_DIR}/ 根下再放一个。`,
    '',
    '五、四个脚本（盖章 / 记账 / 取清单 / 自检）',
    `  · \`node ${KB_DIR}/${KB_STAMP_FILE}\`：按平台账本把每个页面的 \`Witnessed\` 盖成与 \`Sources\` 一一对应的指纹；`,
    '    只改那一行，别的字不动。`Sources` 里有对不上账的路径 ⇒ 它**跳过那一页并报出来**，你去看那条路径。',
    `  · \`node ${KB_DIR}/${KB_MARK_FILE}\`：**记账**（这是唯一会改 \`state.json\` 的动作，也是你的活）。`,
    '    `--run` 把上一趟报告里的新增+变更全记上；`--files <路径…>` 只记指定的；`--skip <路径> --reason "…"`',
    '    标"看过、不入库"（以后不再提它）；`--from-pages` 按页头 `Sources` 补账（旧库用一次）；',
    '    `--status` 只看账。记的是**快照里那份指纹**（就是你被告诉的那个），不会重新算。',
    '    ⚠️ 只记"快照里有的"路径；不在后缀范围 / 路径写错的会被拒绝并报出来。',
    `  · \`node ${KB_DIR}/${KB_LIST_FILE}\`：清单（只读，数据来自平台这本账）。那段话只给数量时，`,
    '    用它取全量：`--files`（口径内全部）/ `--added` / `--changed` / `--out-of-scope` / `--skipped`，',
    '    `--limit N` 截断。它不扫盘、不改盘。',
    `  · \`node ${KB_DIR}/${KB_CHECK_FILE}\`：结构自检（下面这段就是它的口径）。`,
    '  · 它**只读**、不改盘；报告分四档：「必须修」「建议修」「还没进库」「需你判断」。',
    '  · 「必须修」：盘上有页但索引缺行、索引里有但盘上没有（`[MISSING]`，**别删那一行**，先确认）、',
    '    页头五行缺行。照报告改。',
    '  · 「建议修」：索引的「更新于」与页头 `Updated` 不一致（**以页头为准**）、死链（在 `wiki/` 里',
    '    搜同名文件：恰好一处就改对路径，零处或多处先放着）、`Sources` 指的文件不在了。',
    '  · 「还没进库」：平台账本里有、但**没有任何一页的 `Sources` 提到它**——这些按新增处理（读进去建页，',
    '    或者这一轮确实不该进库就在自报里说清为什么）。上一轮被打断过、或者刚补进一批资料，都会长这样。',
    '  · 「需你判断」：跨页说法冲突、该标 Status 却没标、没有任何页链到它的孤儿页、明显该连的交叉引用——',
    '    它只提醒、不给答案；你改完写进自报。',
    '  · 改完**再跑一次**，直到「必须修」和「还没进库」都清空（或剩下的都在自报里解释过）。',
    '',
    '六、写法底线',
    '  · 一切路径写相对形式，不写绝对路径（这一条平台会拦）。',
    '  · 说明书与脚本（`guide.md`、`stamp.mjs`、`mark.mjs`、`list.mjs`、`check.mjs`）**不要改**：每次 `/kb` 会被覆盖。',
  ].join('\n')
}
