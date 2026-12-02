/**
 * 识别文本的整理（引擎出文本之后、词典替换之前）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么这套排版规则还留着（引擎换了，问题还在）
 * ══════════════════════════════════════════════════════════════════
 *
 * whisper 时代的问题是"分段时间戳 + 每段自带前导空格"；换成 X-ASR 之后问题换了一副
 * 面孔，但同一类：
 *
 *   · 中文里被插了空格（"你 好"、"昨 天"）；
 *   · 中文标点前后带空格（"你好 ， 世界"）；
 *   · 中英文交界处空格**应该有**（"用 pnpm 跑测试"），但引擎给的时有时无；
 *   · 句首句尾残留空格。
 *
 * 这些不是"美观问题"：它是要送进聊天输入框的文本，人多半会直接发出去；上层 skill 也
 * 会按标点与空格切分内容。所以这一步必须在**替换规则之前**做完：先给规则一个干净的
 * 输入，规则才好写（否则每条规则都得考虑"前后可能有个空格"）。
 *
 * ⚠️ 纪律：这一步只做**可逆的排版**（空格、全半角边角），**不改词**。任何一个改动词
 *   的规则都必须住在词典层，因为那一层会回显（`corrections`）——把改写藏进"排版"里，
 *   就等于绕过回显。
 */

/** 中文/中文标点：用来判断"这个空格该不该留"。 */
const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/
const CJK_PUNCT_BEFORE = /([\u3001-\u303f\uff01\uff09\uff0c\uff0e\uff1a\uff1b\uff1f])\s+/g
const CJK_PUNCT_AFTER = /\s+([\u3001-\u303f\uff01\uff09\uff0c\uff0e\uff1a\uff1b\uff1f])/g

/**
 * 收拾排版：合并多空格、去掉中文标点前后的空格、去掉中文字之间的空格、修剪首尾。
 *
 * ★ 只做这几件，别加"智能"变换：
 *   · 不补句号（人说没说完只有人知道；补上去会让"下一句接着说"变得别扭）；
 *   · 不删重复的字（那是模型的错，要留给人看见）；
 *   · 不做繁简转换（改词就得回显）。
 */
export function normalizeText(input: string): string {
  let text = input.replace(/\r\n?/g, '\n')
  // 0x00 之类的控制字符：麦克风断流时偶尔会漏进来，进输入框就是脏字符
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  text = text.replace(/[ \t]{2,}/g, ' ')
  text = text.replace(CJK_PUNCT_AFTER, '$1')
  text = text.replace(CJK_PUNCT_BEFORE, '$1')
  // 中文字之间被模型插了空格（"你 好"）——中文不写空格，去掉它
  text = text.replace(/(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '')
  // 中英文交界留一个空格（"用 pnpm 跑测试"读起来才对）
  text = text.replace(/(?<=[\u4e00-\u9fff])[ \t]*(?=[A-Za-z0-9])/g, ' ')
  text = text.replace(/(?<=[A-Za-z0-9])[ \t]*(?=[\u4e00-\u9fff])/g, ' ')
  return text.replace(/^[ \t\n]+|[ \t\n]+$/g, '')
}

/** 这段文本里有没有"真的说话"（全空白 / 全是标点 ⇒ 没有）。 */
export function hasSpeechContent(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text)
}

/**
 * 把两句定稿拼起来（上一句 + 这一句）。
 *
 * ⚠️ 为什么不是简单 `a + b`：中文句子之间不该有空格，而英文句子之间必须有。判据是
 *   "前一句以中文结尾、后一句以中文开头 ⇒ 直接贴；否则补一个空格"。混说场景下这一条
 *   决定了成品读起来像不像人写的（"……是星期三。第一句……" vs "……是星期三。 First……"）。
 */
export function joinSentences(previous: string, next: string): string {
  if (previous === '') return next
  if (next === '') return previous
  const last = previous.slice(-1)
  const first = next.slice(0, 1)
  if (CJK.test(last) && CJK.test(first)) return `${previous}${next}`
  return `${previous} ${next}`
}

/** 判断一个字符是不是中日韩文字（导出给调用方做"英文/中文"提示用）。 */
export function isCjk(char: string): boolean {
  return CJK.test(char)
}
