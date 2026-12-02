/**
 * 稿面整理（`voice/normalize/`）：把引擎的字面读法归一成能直接用的形态（D422）。
 *
 * 每一条测试都对着一次**真实对账**（2026-12 两段真人口述，语料与错法见
 * `docs/reference/voice-dictation.md` §7.1）：
 *
 *   · 引擎听对了字，但按中文读法吐数字（`百分之四十五`、`Q 四`、`二十五亿美元`）；
 *   · 标点模型会在换气处插标点，插进数字中间（`百分之四十六点三` → `百分之四十。六点三`，
 *     两次样本两次复现）——这一条最凶，不先拼回来会转出**错的值**；
 *   · 缩写被按字母吐开（`A I`、`S S E`、`P N P m`）。
 *
 * ⚠️ 反例与正例一样重要。这个模块最可能的坏结局不是"没整理"，而是"整理过头"：
 *   把 `三五天` 换成 `5天`、把 `各做一份` 换成 `各做1份`、把 `合约。2025` 的句号删掉。
 *   那三条都在下面钉着（都来自实测）。
 *
 * ⚠️ 专有名词错（`Node`→`note`、`claude`→`Cloud`）**不在这一层**：这一层只动形态，
 *   改词要另起一层"从本机词表自动取词"（见 §14）。别在这里加替换表——D421 判死过。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { RULES, tidyRecognized } from '../src/voice/normalize/index.ts'
import {
  isSpokenDigitRun,
  parseSpokenNumber,
} from '../src/voice/normalize/numerals.ts'

describe('中文读法数字：解析，而不是查表', () => {
  /**
   * 为什么单列一组：整套规则的可信度全靠这一层。它必须能解析**没见过**的组合，
   * 否则就跟当年那张要枚举"引擎会错成什么词"的替换表一样注定追不上。
   */
  test('基本位值与进位', () => {
    assert.equal(parseSpokenNumber('十'), '10', '省略的"一"按 1 算（"十"不是 0）')
    assert.equal(parseSpokenNumber('十五'), '15')
    assert.equal(parseSpokenNumber('一百零五'), '105')
    assert.equal(parseSpokenNumber('百'), '100')
    assert.equal(parseSpokenNumber('两亿'), '200000000', '"两"=2，不是 2 亿次方')
    assert.equal(parseSpokenNumber('一百二十三万四千五百六十七'), '1234567')
    assert.equal(parseSpokenNumber('三万零五'), '30005')
    assert.equal(parseSpokenNumber('三千五百万元'), null, '带量纲的整串不是数字本体（规则先切单位）')
  })

  test('小数：`点` 后面必须是数字', () => {
    assert.equal(parseSpokenNumber('四十六点三'), '46.3', '这是真语料里被句号切开的那个数')
    assert.equal(parseSpokenNumber('零点五'), '0.5')
    assert.equal(parseSpokenNumber('一点'), null, '"一点"是个词（"一点小事"），不是数')
    assert.equal(parseSpokenNumber('一点点'), null)
    assert.equal(parseSpokenNumber('三四'), '4', '⚠️ 解析器故意不管连写：那是调用方的守卫，见下一条')
  })

  test('连写数字（"三到五"）由 `isSpokenDigitRun` 拦，而不是硬转', () => {
    assert.equal(isSpokenDigitRun('三五'), true)
    assert.equal(isSpokenDigitRun('两三'), true)
    assert.equal(isSpokenDigitRun('二十五'), false, '有十/百/千的串不算连写')
    assert.equal(isSpokenDigitRun('一'), false, '单个数字不算连写')
  })
})

describe('规则链：真语料（2026-12 两段口述）', () => {
  /**
   * 第一段是"要不要做这一层"的依据：8.5% 字错率里只有 3 处是真听错（还全是专有名词），
   * 其余是形态。所以期望值得逐字钉住——**包括哪些地方刻意没动**。
   */
  test('主段：数字/季度/量纲/缩写都归一，语气词与专有名词原样留着', () => {
    const input =
      'Q 四的毛利率指引降到百分之四十五，比 Q 三的百分之四十。六点三低了一点三个百分点，' +
      '第一颗 A I 加速芯片九月开始出货，Q 四大概能贡献二十五亿美元的收入。比原先的指引略高。' +
      '我们这边用的是 P N P m 加 note 二十四跑一遍 API 测试大概大约十二秒。' +
      '呃还有一件事明天上午十点半把 whisper 和什么什么，这两方这两个方案各自做一份对比出来，嗯，就这样。'
    assert.equal(
      tidyRecognized(input),
      'Q4的毛利率指引降到45%，比 Q3的46.3%低了1.3个百分点，' +
        '第一颗 AI 加速芯片九月开始出货，Q4大概能贡献25亿美元的收入。比原先的指引略高。' +
        '我们这边用的是 pnpm 加 note 二十四跑一遍 API 测试大概大约12秒。' +
        '呃还有一件事明天上午十点半把 whisper 和什么什么，这两方这两个方案各自做一份对比出来，嗯，就这样。',
      '`第一颗`/`九月`/`十点半`/`一遍`/`一份`/`二十四` 都该原样留着（口语量词与时间读法不进白名单）',
    )
  })

  test('附加段：只合并缩写，专有名词一个字都不改', () => {
    const input =
      'Agent deck 的编排叫 workflow，每个节点是一次 run，工作目录在 agent desk 杠 workerspace 下面。' +
      '日志走的 S S E 推送，默认跑 Cloud 或 Codex。'
    assert.equal(
      tidyRecognized(input),
      'Agent deck 的编排叫 workflow，每个节点是一次 run，工作目录在 agent desk 杠 workerspace 下面。' +
        '日志走的 SSE 推送，默认跑 Cloud 或 Codex。',
      '`Agent deck` / `Cloud` 是**听错**，这一层治不了，也不许偷偷替换',
    )
  })
})

describe('数字被标点切开：先拼回来（最凶的那一类）', () => {
  test('`百分之` 阴影里：半个数不会被单独转成错的值', () => {
    assert.equal(
      tidyRecognized('百分之四十。六点三'),
      '46.3%',
      '不先拼回来会得到 `40%六点三`——数是错的，比不改更糟',
    )
    assert.equal(tidyRecognized('百分之四十五，比'), '45%，比', '正常的句子不该被吞掉标点')
  })

  test('小数续写与量纲之间', () => {
    assert.equal(tidyRecognized('一共二十五。亿美元'), '一共25亿美元')
    assert.equal(tidyRecognized('四十六。点三度'), '四十六。点三度', '前半只有 1 个字 ⇒ 不拼（那是两个句子）')
  })

  test('真句号不许删：`合约。2025 年生效`（上一轮实测到的误伤）', () => {
    assert.equal(tidyRecognized('合约。2025 年生效'), '合约。2025 年生效')
    assert.equal(tidyRecognized('他说三点。四点才到'), '他说三点。四点才到')
    assert.equal(tidyRecognized('第三。元宝'), '第三。元宝', '数字后面跟"元"起头的话，不许连')
  })
})

describe('百分比 / 季度 / 量纲', () => {
  test('百分比：含小数与 `百`', () => {
    assert.equal(tidyRecognized('百分之三十五点五'), '35.5%')
    assert.equal(tidyRecognized('百分之百确定'), '100%确定')
    assert.equal(tidyRecognized('百分之几'), '百分之几', '解析不出就原样留着，不许猜')
  })

  test('季度/型号：只认明确的前缀', () => {
    assert.equal(tidyRecognized('Q 四的排期'), 'Q4的排期')
    assert.equal(tidyRecognized('Q 十二'), 'Q12')
    assert.equal(tidyRecognized('问了 SQL 三遍'), '问了 SQL 三遍', '`Q` 前面是字母时不算前缀')
  })

  test('量纲：只换数字那截，单位原样', () => {
    assert.equal(tidyRecognized('二十五亿美元'), '25亿美元', '不展开成 2500000000（那读起来像账本）')
    assert.equal(tidyRecognized('二十五亿美元'), '25亿美元')
    assert.equal(tidyRecognized('三千五百万元'), '3500万元')
    assert.equal(tidyRecognized('大概十二秒'), '大概12秒')
    assert.equal(tidyRecognized('一点三个百分点'), '1.3个百分点', '`个` 只在这个固定说法里被吃掉')
  })
})

describe('反例：这两个月实测撞出来的"不许动"', () => {
  test('连写数字', () => {
    assert.equal(tidyRecognized('三五天就能完成'), '三五天就能完成', '第一版把它吃成 `5天`')
    assert.equal(tidyRecognized('两三个人就够了'), '两三个人就够了', '第一版把它吃成 `3个人`')
  })

  test('同形虚词', () => {
    assert.equal(tidyRecognized('十分感谢你的帮助'), '十分感谢你的帮助', '`分` 不在量词白名单里')
    assert.equal(tidyRecognized('万一出错就麻烦了'), '万一出错就麻烦了')
    assert.equal(tidyRecognized('有一点不清楚'), '有一点不清楚', '"一点"没有小数位')
    assert.equal(tidyRecognized('十点钟开会'), '十点钟开会', '`点` 不换算（时间读法留着）')
    assert.equal(tidyRecognized('十一月再定'), '十一月再定', '`月` 不在白名单里：要 `11月` 得另起一条决定')
  })

  test('口语小计量', () => {
    assert.equal(tidyRecognized('各做一份对比'), '各做一份对比', '换成 `各做1份` 就是机器腔')
    assert.equal(tidyRecognized('第一颗就行'), '第一颗就行')
    assert.equal(tidyRecognized('跑一遍 API 测试'), '跑一遍 API 测试')
  })

  test('语气词与句末语气', () => {
    assert.equal(tidyRecognized('嗯，对'), '嗯，对', '删了它就是丢了"应答"（要删得先有回显，见 §14）')
    assert.equal(tidyRecognized('好累啊'), '好累啊')
    assert.equal(tidyRecognized('呃，我再想想'), '呃，我再想想')
  })
})

describe('缩写合并的大小写判据', () => {
  test('全大写 ⇒ 保持大写', () => {
    assert.equal(tidyRecognized('A I 加速'), 'AI 加速')
    assert.equal(tidyRecognized('S S E 推送'), 'SSE 推送')
    assert.equal(tidyRecognized('C L I'), 'CLI')
    assert.equal(tidyRecognized('G P U 满载'), 'GPU 满载')
  })

  test('串里出现过小写 ⇒ 统一小写（模型自己都不确定时按命令名写）', () => {
    assert.equal(tidyRecognized('P N P m'), 'pnpm')
    assert.equal(tidyRecognized('n p m'), 'npm')
  })

  test('普通的英文句子不许被粘连', () => {
    assert.equal(tidyRecognized('you and I are here'), 'you and I are here', '`and I` 不是一串单字母')
    assert.equal(tidyRecognized('用 pnpm 跑测试'), '用 pnpm 跑测试')
  })
})

describe('幂等（收尾时整段会再过一遍）', () => {
  /**
   * 为什么必须幂等：分段边界可能落在数字中间，所以整理只能在收尾时对**整段**做一次；
   * 而人在录音中看到的是未整理的文本，收尾那一遍是唯一的整理。万一哪天有人把整理也
   * 加到每句定稿上，幂等是唯一还能兜住的约束。
   */
  test('整段：真实语料再跑一遍不变', () => {
    const input = 'Q 四的毛利率指引降到百分之四十五，比 Q 三的百分之四十。六点三低了一点三个百分点'
    const once = tidyRecognized(input)
    assert.equal(tidyRecognized(once), once)
  })

  test('逐条规则都幂等（新增规则必须过这一条）', () => {
    const sample =
      'Q 四降到百分之四十五，比 Q 三的百分之四十。六点三低了一点三个百分点，' +
      '贡献二十五亿美元，大概十二秒，A I 与 S S E 与 P N P m。'
    for (const rule of RULES) {
      const once = rule.apply(sample)
      assert.equal(rule.apply(once), once, `规则 ${rule.id} 不幂等`)
      assert.equal(typeof rule.why, 'string')
      assert.ok(rule.why.length > 10, `规则 ${rule.id} 的 why 得说清为什么有它，不是"更整齐"`)
    }
  })

  test('大小写判据也不许翻来覆去', () => {
    const once = tidyRecognized('P N P m 加 S S E')
    assert.equal(tidyRecognized(once), once, '`pnpm` 不该在第二遍被再合并成别的样子')
  })
})
