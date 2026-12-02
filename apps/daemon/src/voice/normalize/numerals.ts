/**
 * 中文读法数字的解析：`四十六点三` → `46.3`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是解析器，不是一张替换表
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者口述的读数组合是无穷的（`一百二十三万四千五百六十七`、`四十六点三`、
 * `三点五`……），替换表要枚举无穷多项才能覆盖 ⇒ 这里只做"按中文数字语法解析"：
 * 认 `零/〇/一/二/两/…/九`、位值 `十/百/千`、进位 `万/亿`、小数点 `点`。
 *
 * ⚠️ 解析不出来就 **`null`**，调用方必须原样保留文本。这条纪律比规则本身重要：
 *    "猜一个数"的破坏力远大于"留着中文读法难看"（前者改的是内容，后者只是形态）。
 *
 * ★ 这一层是给**所有**数字类规则共用的（现在：百分比 / 季度、型号 / 量纲；
 *   以后要加日期、电话号、序数，都从这里起步，不要在规则里各写一份 `replace`）。
 *
 * 为什么会出现在语音这条链上：引擎（X-ASR）吐出的是**字面读法**，不是阿拉伯数字
 * （`百分之四十五`、`Q 四`），这是训练目标决定的，换同族模型也不会变。见
 * `docs/reference/voice-dictation.md` §7.1。
 */

/**
 * 一个"数字候选"里允许出现的字符（**不含 `万`/`亿`**）。
 *
 * ⚠️ 为什么把 `万`/`亿` 排除在外：在 `二十五亿美元` 里它们是**量纲**，必须留在正文里
 *   （目标是 `25亿美元`，不是 `2500000000美元`）。带进位的那一档见 `NUMERAL_WITH_BIG`。
 */
export const NUMERAL = '零〇一二三四五六七八九十百千两'

/** 候选数字正文（可带小数点）：`二十五`、`四十六点三`。给规则拼正则用。 */
export const NUMERAL_PATTERN = `[${NUMERAL}]+(?:点[零〇一二三四五六七八九]+)?`

/** 带进位 `万`/`亿` 的候选（用在没有量纲紧跟的场合，比如 `百分之` 后面）。 */
export const NUMERAL_WITH_BIG_PATTERN = `[${NUMERAL}万亿]+(?:点[零〇一二三四五六七八九]+)?`

const DIGITS: Record<string, number> = {
  零: 0,
  '〇': 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

const PLACES: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

/** 连写的纯数字字符（`三五`、`两三`）——它不是数，是"三到五""两三个"的口语写法。 */
const BARE_DIGITS = new RegExp(`^[零〇一二三四五六七八九两]{2,}$`)

/**
 * 这段中文读法是不是"连写数字"（`三五天` 里的 `三五`）。
 *
 * ⚠️ 这条守卫来自一次实测硬伤：没有它，`三五天` 会变成 `5天`、`两三个人` 会变成
 *   `3个人`（解析器把后一个数字覆盖了前一个）。**口语里的"三到五"必须原样留着**。
 */
export function isSpokenDigitRun(spoken: string): boolean {
  return BARE_DIGITS.test(spoken)
}

/**
 * 解析中文读法数字，返回 ASCII 数字串；解析不出（有不认识的字符、小数位非法）返回 `null`。
 *
 * 支持：`十`→10（省略的"一"按 1 算）、`十五`→15、`一百零五`→105、`两亿`→200000000、
 * `四十六点三`→46.3、`零点五`→0.5。
 *
 * ⚠️ 它**不**负责判断"这串是不是连写数字"（`三五` 会被解析成 5）——那是调用方的
 *   `isSpokenDigitRun` 守卫，两件事分开写，免得有人以为解析器管得住。
 */
export function parseSpokenNumber(spoken: string): string | null {
  const [whole, decimals] = spoken.split('点')
  let total = 0
  let section = 0
  let digit = 0
  for (const char of whole as string) {
    const d = DIGITS[char]
    if (d !== undefined) {
      digit = d
      continue
    }
    const place = PLACES[char]
    if (place !== undefined) {
      // `十五`：`十` 前面没写数字 ⇒ 按 1 算
      section += (digit === 0 ? 1 : digit) * place
      digit = 0
      continue
    }
    if (char === '万') {
      total += (section + digit) * 10000
      section = 0
      digit = 0
      continue
    }
    if (char === '亿') {
      total = (total + section + digit) * 100000000
      section = 0
      digit = 0
      continue
    }
    return null
  }
  total += section + digit
  if (whole === '') return null
  if (decimals === undefined) return String(total)
  if (!/^[零〇一二三四五六七八九]+$/.test(decimals)) return null
  const tail = [...decimals].map((char) => DIGITS[char]).join('')
  return `${total}.${tail}`
}
