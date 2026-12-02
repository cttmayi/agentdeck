/**
 * 稿面整理：把引擎的**字面读法**归一成能直接用的形态（D422）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这一层为什么存在，以及它**不是**当年那张替换表
 * ══════════════════════════════════════════════════════════════════
 *
 * 2026-12 拿真人口述对账过两段（原话与错法见 `docs/reference/voice-dictation.md` §7.1）：
 * 字错率 8.5%，而**真正听错只有 3 处**、且全是专有名词（`Node`→`note`、`claude`→`Cloud`、
 * `agentdeck-`→`agent desk 杠`）。其余"难看"的部分一条都不是听错：
 *
 *   · `Q4` / `Q3` / `45%` / `46.3%` / `25 亿美元` —— 模型按中文读法吐（`Q 四`、`百分之四十五`、
 *     `二十五亿美元`）。这是**训练目标决定的固定输出风格**，不是错法；
 *   · `AI` / `SSE` / `CLI` / `pnpm` —— 缩写被按字母吐开（`A I`、`S S E`、`P N P m`）；
 *   · `百分之四十六点三` 被句号切成 `百分之四十。六点三` —— 标点模型在换气处插标点，
 *     插进了数字中间（两次样本两次复现）。
 *
 * 与 D421 删掉的那张替换表的分界就在这里：替换表预言**引擎会错成哪个词**（错法无穷、
 * 得一条条追，且不提高听辨能力）；这一层归一**引擎固定的输出形态**（形态有限、可解析、
 * 可验证，与听辨能力无关）。所以它**不改语义词**，也不做热词那件事。
 *
 * ══════════════════════════════════════════════════════════════════
 * 加规则的契约（要扩展就先读完这四条）
 * ══════════════════════════════════════════════════════════════════
 *
 *  1. **幂等**：`tidy(tidy(x)) === tidy(x)`。收尾时整段会再过一遍（跨分段的数字只在那时
 *     才拼得回来），不幂等的规则会越跑越歪。测试逐条遍历 `RULES` 量这件事。
 *  2. **只动形态，不动语义**。删字/换词别在这里做——那正是 D421 判死的那条路；语气词
 *     （呃/嗯/啊）刻意**不删**：实测 `嗯，对` 会变成 `对`（应答丢了），要删得先有回显机制。
 *  3. **解析不出来就原样返回**。宁可留着 `百分之四十五` 难看，也不许猜一个数出来——
 *     前者只是形态，后者改的是内容。
 *  4. **量词白名单各自带**，别共一张表：`一份`/`一遍`/`两个方案`/`第一颗` 这类口语小计量
 *     **必须留在汉字里**（实测换成 `1份`/`2个方案` 就是机器腔）。要扩大覆盖面，加规则、
 *     加测试，别偷偷往别人的表里塞。
 *
 * 已知不做、且写在这里免得被"补上"：误断句号（`合约。2025 年生效` 会被删掉真句号）、
 * 语气词、大写还原（`note` 只能是 `note`，猜不回 `Node`）、专有名词纠错（要另起一层
 * "从本机词表自动取词"，见 §14）。
 */

import {
  isSpokenDigitRun,
  NUMERAL,
  NUMERAL_PATTERN,
  NUMERAL_WITH_BIG_PATTERN,
  parseSpokenNumber,
} from './numerals.ts'

/** 一条整理规则。 */
export interface TidyRule {
  /** 稳定 id：测试与文档按它引用；新增规则**不要**复用旧 id（改键会让判据悄悄失去意义）。 */
  readonly id: string
  /** 一句话说清"为什么有它"（出过什么错）。只写"更整齐"这类理由的规则不该存在。 */
  readonly why: string
  apply(text: string): string
}

/** 数字后面可以跟的量纲（白名单）。**这是扩展点**，但要守住上面契约第 4 条。 */
const UNIT = '亿美元|亿美金|万美元|美元|美金|亿|万|元|秒|分钟|小时'

/**
 * ① 先把被标点切开的数字拼回来。
 *
 * 为什么必须排在所有数字规则**之前**：`百分之四十。六点三` 如果不先拼回来，
 * 后面的百分比规则只会看见 `百分之四十` ⇒ 转成 `40%`，剩下 `六点三` 孤零零留在正文里
 * ——那比不改更糟（数是错的）。
 *
 * 四条触发条件都很窄，各自对着一次实测：`百分之`/`Q` 阴影里、小数续写（`四十。六点三`）、
 * 数字与量纲之间（`二十五。亿美元`）。后两条要求前半至少 2 个字，免得把
 * `第三。元宝` 这种真句子连起来。
 */
const SPLIT_AFTER_PERCENT = new RegExp(
  `(百分之)\\s*(${NUMERAL_WITH_BIG_PATTERN})[。，、]\\s*(${NUMERAL_WITH_BIG_PATTERN})`,
  'g',
)
const SPLIT_AFTER_MARK = new RegExp(`(?<=[QqＱｑ])\\s*(${NUMERAL})[。，、]\\s*(${NUMERAL})`, 'g')
const SPLIT_DECIMAL = new RegExp(
  `([${NUMERAL}]{2,})[。，、]\\s*((?:[${NUMERAL}]+点[零〇一二三四五六七八九]+))`,
  'g',
)
const SPLIT_BEFORE_UNIT = new RegExp(`([${NUMERAL}]{2,})[。，、]\\s*(?=(?:${UNIT}))`, 'g')

const reconnectSplitNumbers: TidyRule = {
  id: 'reconnect-split-numbers',
  why: '标点模型在人换气处插标点，会插进数字中间（实测 `百分之四十六点三` → `百分之四十。六点三`，两次样本两次复现）。不先拼回来，后面的规则会把半个数转成错的值。',
  apply(text) {
    return text
      .replace(SPLIT_AFTER_PERCENT, '$1$2$3')
      .replace(SPLIT_AFTER_MARK, '$1$2')
      .replace(SPLIT_DECIMAL, '$1$2')
      .replace(SPLIT_BEFORE_UNIT, '$1')
  },
}

/**
 * ② `百分之四十五` → `45%`。
 *
 * 使用者念的就是 "45%"（或"四十五 percent"），引擎按中文读法吐；`%` 是他要的形态
 * （能直接复制进表格/搜索）。
 */
const PERCENT = new RegExp(`百分之\\s*(${NUMERAL_WITH_BIG_PATTERN})`, 'g')

const percentToDigits: TidyRule = {
  id: 'percent-to-digits',
  why: '`百分之四十五` 是模型的固定输出，人念的是 45%；留着中文读法既不能算也不能搜。',
  apply(text) {
    return text.replace(PERCENT, (match, spoken: string) => {
      if (isSpokenDigitRun(spoken)) return match
      const value = parseSpokenNumber(spoken)
      return value === null ? match : `${value}%`
    })
  },
}

/**
 * ③ `Q 四` → `Q4`（季度 / 型号）。
 *
 * 为什么只认 `Q`：它是口述技术内容时最常被拆开的那个（"Q4 的毛利率"）。别的型号前缀
 * 要加就加在这里（`X 五` 之类），但每加一个都要有一条"不许误伤"的测试。
 */
const MARK_THEN_NUMBER = new RegExp(`(?<![A-Za-z])([QqＱｑ])\\s*([${NUMERAL}]+)`, 'g')

const markToDigits: TidyRule = {
  id: 'mark-to-digits',
  why: '`Q4` 被按中文读法吐成 `Q 四`（字母与数字之间还被插了空格）；季度是口述里最高频的形态之一。',
  apply(text) {
    return text.replace(MARK_THEN_NUMBER, (match, mark: string, spoken: string) => {
      if (isSpokenDigitRun(spoken)) return match
      const value = parseSpokenNumber(spoken)
      return value === null ? match : `${mark}${value}`
    })
  },
}

/**
 * ④ 数字 + 量纲 → 阿拉伯数字，**量纲原样留着**（`二十五亿美元` → `25亿美元`）。
 *
 * 为什么不把 `亿` 展开成 `100000000`：`25亿美元` 才是中文里这么写的东西；
 * 展开成 `2500000000美元` 读起来像账本。
 *
 * 白名单见 `UNIT`。**不进这张表的东西**（每一条都对应一次真实语料）：
 * `个/份/遍/件/次/位/只/颗/条` —— 口语小计量写汉字；`月/日/年/点` —— 时间读法
 * （`九月`、`十点半`）留着更自然，要改成 `9月`/`10点半` 是另一条决定。
 */
const PERCENT_POINTS = new RegExp(`(${NUMERAL_PATTERN})\\s*(?:个)?百分点`, 'g')
const QUANTITY = new RegExp(`(${NUMERAL_PATTERN})\\s*(${UNIT})`, 'g')

const spokenUnitToDigits: TidyRule = {
  id: 'spoken-unit-to-digits',
  why: '金额/时长/百分比点是最常见的口述形态；只换数字那一截、单位原样留着（`25亿美元`），人能直接拿去算。',
  apply(text) {
    const convert = (match: string, spoken: string, tail: string): string => {
      if (isSpokenDigitRun(spoken)) return match
      const value = parseSpokenNumber(spoken)
      return value === null ? match : `${value}${tail}`
    }
    // `一点三个百分点` → `1.3个百分点`：`个` 只在这个固定说法里被吃掉
    return text
      .replace(PERCENT_POINTS, (match, spoken: string) =>
        convert(match, spoken, '个百分点'),
      )
      .replace(QUANTITY, (match, spoken: string, unit: string) => convert(match, spoken, unit))
  },
}

/**
 * ⑤ 被按字母吐开的缩写合并：`A I` → `AI`、`S S E` → `SSE`、`P N P m` → `pnpm`。
 *
 * 大小写怎么定：整串**全是大写** ⇒ 保持大写（`CLI`、`GPU`）；串里**出现过小写** ⇒
 * 统一小写（`P N P m` 的 `m` 说明模型自己也不确定，而小写是命令名的常见形态）。
 * 这条判据不是猜词，是"模型连大小写都给不稳"的反面证据。
 *
 * ⚠️ 已知会误伤：`字母 A I 的区别` 这种**在讨论字母本身**的句子。频次远低于收益，接受。
 */
const LETTER_RUN = /(?<![A-Za-z])([A-Za-z])(?:[ \t]+([A-Za-z]))+(?![A-Za-z])/g

const mergeLetterAcronyms: TidyRule = {
  id: 'merge-letter-acronyms',
  why: '缩写被按字母吐开（`A I`、`S S E`、`P N P m`），合并后才是能搜、能复制的那个词。',
  apply(text) {
    return text.replace(LETTER_RUN, (match) => {
      const letters = match.replace(/[ \t]+/g, '')
      return /[a-z]/.test(letters) ? letters.toLowerCase() : letters.toUpperCase()
    })
  },
}

/**
 * 规则链。顺序是有理由的（别随手调）：
 *
 *   · `reconnect-split-numbers` 必须最先 —— 不先拼回完整的数，后面几条会转出**错的**值；
 *   · 三条数字规则（百分比 → 型号 → 量纲）各自锚在不同的前缀/单位上，互不重叠；
 *   · 缩写合并在最后 —— 它对"字母 + 空格"敏感，让数字类规则先落定，免得 `Q 四` 这类
 *     混合形态在两条规则的中间态被它撞上。
 */
export const RULES: readonly TidyRule[] = [
  reconnectSplitNumbers,
  percentToDigits,
  markToDigits,
  spokenUnitToDigits,
  mergeLetterAcronyms,
]

/**
 * 整理一段识别文本（幂等）。
 *
 * ⚠️ 调用点是**收尾时整段**（`session.ts` 的 `finish()`），不是每句定稿时：分段边界可能
 *   正好落在一个数字中间（`百分之四十` | `六点三`），逐段整理会把前半段单独转成 `40%`
 *   ——那就再也拼不回来了。整段过一遍是唯一安全的时机。
 */
export function tidyRecognized(text: string): string {
  let out = text
  for (const rule of RULES) out = rule.apply(out)
  return out
}
