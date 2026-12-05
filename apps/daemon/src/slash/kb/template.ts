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
 *      · `index.md`   —— **索引**（智能体写：目录结构 + 页表 + 跳过；**不记指纹、
 *                       不记大小/修改时间、不承担"哪些变了"**）；
 *      · 页头 `Sources` / `Witnessed` —— **覆盖与版本**（"这份进库了没有、进的是哪一版"）。
 *
 *    这一改把第一版那 398 行的逐文件表删掉了：那张表 38% 是 `state.json` 已经存着的
 *    机器列（大小 / 修改时间 / 指纹），另有 67% 的「第一行」与「标题」重复——让智能体
 *    逐行手抄一份平台已经算好的事实，既是白干，也必然漂。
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

import { KB_SCAN_LIMITS, type KbDiff, type KbFileRecord, type KbScanSkip } from './state.ts'

/** 默认只收 markdown：绝大多数资料目录的主体就是它。 */
export const KB_DEFAULT_EXTENSIONS = ['md'] as const

/** 知识库目录（相对资料根目录）。 */
export const KB_DIR = '.agentdeck/kb'

/** 相位判据用的那一个文件（相对知识库目录）。它不在 = 还没建过库。 */
export const KB_INDEX_FILE = 'index.md'

/**
 * 这一次是建库还是更新。
 *
 * ⚠️ `build` 在这里是名词（"建库"那一趟），与 `SlashCommand.build()` 那个动词同名，
 *   读的时候别混。
 */
export type KbPhase = 'build' | 'update'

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
}

/**
 * 一次最多列多少行指纹表。
 *
 * 超过就只列前面这些并说清"还有 N 份没列出"——**不假装列全了**：智能体仍然要按后缀
 * 自己扫一遍目录结构（它本来就得走目录才能写「目录结构」那段），清单是给它省掉
 * "算指纹"这道算术，不是"目录里有什么"的唯一来源。
 */
const MAX_LISTED = 400

/** `    - 201903/xx.md  (2025-03-14T10:22:31 · 1a2b3c4d)` */
function fileRows(files: Readonly<Record<string, KbFileRecord>>, rels: readonly string[]): string[] {
  const lines = rels.slice(0, MAX_LISTED).map((rel) => `    - ${rel}  (${files[rel]?.fp ?? '—'})`)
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
      `所以下面清单里的每一份都按**新增**处理：逐个读正文、按主题建页。`,
      '',
      `平台已经走了一遍目录：口径内共 **${total} 份**，指纹也算好了（下面括号里那串）。`,
      '那串指纹只用在**页头 `Witnessed`**：照抄它，不要自己另算一套——下一轮判"这页该不该更"',
      '就是要拿它比。',
      '    · 口径内的文件：',
      ...fileRows(input.files, Object.keys(input.files).sort()),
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
      '⚠️ 但"做过没做过"以**页**为准（不是索引、也不是平台那本账）：',
      `  口径内的文件如果**没有被任何一页的 \`Sources\` 提到**（上一轮被打断过就会这样），`,
      '  那一份仍按**新增**处理；某页的 `Witnessed` 与这次给的指纹对不上，那一页仍按**变更**处理。',
      '  核对之后确实没活，就只回一句"本轮没有文件变化"，不要为了有产出去动东西。',
    )
  } else {
    phaseBlock.push(
      `这次是**更新**：${KB_DIR}/${KB_INDEX_FILE} 已经在了（平台已经查过）。`,
      `平台走了一遍目录、算过指纹，相对它上一次看到的磁盘，变化是：新增 ${diff.added.length} / 变更 ${diff.changed.length} / 删除 ${diff.deleted.length}（口径内共 ${total} 份）。`,
      '**只读"新增"和"变更"的那几份**；没变的一个字节都不要读。',
    )
    if (diff.added.length > 0) {
      phaseBlock.push('', '  · 新增（这些是新的，要读、要建页）：', ...fileRows(input.files, diff.added))
    }
    if (diff.changed.length > 0) {
      phaseBlock.push('', '  · 变更（这些要重读、更新对应的页）：', ...fileRows(input.files, diff.changed))
    }
    if (diff.deleted.length > 0) {
      phaseBlock.push(
        '',
        `  · 删除（这些在磁盘上没了：对应的页标 \`Status: Outdated\`，页面不删）：`,
        ...diff.deleted
          .slice(0, MAX_LISTED)
          .map((rel) => `    - ${rel}`),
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
        '    **不要读它们、不要动它们对应的页、更不要标 Outdated**；在「跳过」段写一句就够）：',
        ...outOfScope.slice(0, MAX_LISTED).map((rel) => `    - ${rel}`),
      )
    }
    phaseBlock.push(
      '',
      '⚠️ 清单说的是"相对平台上次看到的磁盘"；"做过没做过"以**页**为准，所以：',
      '  · 「新增」里的：**已经出现在某一页 `Sources` 里**的就不要重读（上一轮做过、平台那本账',
      '    没记上），没被任何页提到的才按新增读。',
      '  · 「变更」里的：某页 `Witnessed` **已经等于**上面给的新指纹，说明那页更过了，别重读；',
      '    否则要读。',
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
    '用你手上的工具读写文件（ls / find / grep / read / write），不要凭空猜目录里有什么。',
    '',
    `二、${KB_DIR}/${KB_INDEX_FILE} —— 这个库的**索引**（目录，不是账）`,
    '  · 它只回答"库里有什么"；**不记指纹、不记大小/修改时间、不承担"哪些变了"**——',
    '    指纹只进页头 `Witnessed`，**不要在索引里再抄一份**（两份"变化的依据"早晚分叉）。',
    `    那是平台的 ${KB_DIR}/state.json（别读它当记录、更别写它）。`,
    '  · 第一段「目录结构」：按层级列出子目录，每个目录写「N 份 · 最近修改日期」。',
    '  · 第二段「页」表，每行：页（相对 `wiki/`） | 主题 | 一句话 | 更新于。',
    '    一句话就抄该页页头 `Summary` 那一行（页是唯一出处，索引只是给它做一张目录）。',
    '  · 第三段「跳过」：没进库的文件与原因（二进制、符号链接、读不了的、以及**不在这次后缀范围**的）。',
    '  · 全部路径写**相对资料根目录**的形式（如 `wiki/health-fitness/running-training.md`）。',
    '',
    `三、知识页（写在 ${KB_DIR}/wiki/<主题>/<篇>.md）—— 覆盖与版本记在页头上`,
    '  · **一页一主题，不是一份资料一页**：同一主题的多份资料合成一页；页名按概念起，不按来源文件名起。',
    '  · 页头五行，缺一不可：',
    '      > Topic: <主题，与所在目录同名>',
    '      > Summary: <一句话，说清这页讲什么>',
    '      > Sources: <来源文件，相对资料根目录的路径；多份用逗号分隔>',
    '      > Witnessed: <来源指纹，与 Sources 一一对应；照抄平台给的>',
    '      > Updated: <YYYY-MM-DD>',
    '    指纹的写法是 `修改时间 · sha256 前 8 位`，形如 `2025-03-14T10:22:31 · 1a2b3c4d`——',
    '    **不要自己另算一套**：下一轮就是拿页头上这一串与平台的账比对，格式不同就等于全变了。',
    '  · `Sources` + `Witnessed` 就是"这份资料进库了没有、进的是哪一版"——这是全库**唯一**的',
    '    覆盖记录：你更新一页时，这两行必须跟着改，否则下一轮会把那页判成该更。',
    '  · **Summary 不许抄原文的首句**；正文也不许把原文整段搬进来——原文留在原文件里，',
    '    这一页写"读到的事实"，按主题重新组织。',
    '  · Sources 只写相对资料根目录的路径（不写 `../`、不写绝对路径），必须真的存在、必须在这个目录里。',
    '  · 页与页之间用 `## See Also` 互链：只连真正相关的，宁少勿滥。',
    '  · 旧页不删：过时的页头加 `> **Status: Outdated**（YYYY-MM-DD）`，说法冲突的加 `> **Status: Disputed**`。',
    '',
    '四、运行日志',
    `  · ${KB_DIR}/wiki/log.md：**只追加**，每条记「日期 | 这次是建库还是更新 | 动了哪几份 | 建或改了哪几页」。`,
    '  · 索引只有 `index.md` 这一份（**不要**再写 `wiki/index.md`：两个都叫 index 是混乱之源）。',
    '',
    '五、硬规矩（这几条没有例外）',
    '  · 三类变化一个都没有 ⇒ 只回一句"本轮没有文件变化"，不要为了有产出而去动东西。',
    '  · 文件被删 ⇒ 对应页标 `Status: Outdated`，页面不删。',
    '  · 这次后缀不含的旧文件 ⇒ 不进「页」表、在「跳过」段写清原因；对应页原样留着，不标 Outdated。',
    `  · ${KB_DIR}/state.json 是**平台自己维护的账本**（哪些文件它已经算过指纹）：`,
    '    你不要写它、不要删它、也不要把它当成"已处理的证据"——那是**页头**的事。',
    `  · 要重建整个知识库是**我的决定**：你不要删 ${KB_DIR}/ 里的任何东西。`,
    '',
    '六、收尾必须自报',
    '  这次是建库还是更新、读了哪几份、建或改了哪几页、跳过了什么。',
  ].join('\n')
}
