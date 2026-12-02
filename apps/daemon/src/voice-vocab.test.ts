/**
 * 词典（唯一一层自动矫正）与文本排版。
 *
 * 换引擎之后**只剩替换这一层**（引擎不接受提示词、热词实测不通，见 `vocab.ts` 文件头），
 * 所以这一层的纪律更重了——它一旦改错，人看到的就是一句没说过的话。三条硬纪律各自
 * 对着一种会咬人的错法：
 *
 *   · **字面串、不许正则**：一条写错的正则会把无辜的字咬掉；
 *   · **长串优先、区间不重叠**：`wiki capture` 不能被 `capture` 先吃掉，改完的结果也不能
 *     被后一条规则再改一遍（链式改写会改出谁都没预期过的词）；
 *   · **英文按词边界、中文按整串**：`deck` 不该把 `deckhand` 改成 `AgentDeckhand`。
 *
 * 文本排版那几条同样对着实测出来毛病：中文里被插空格（"你 好"）、中文标点前后带空格
 * （"你好 ， 世界"）、中英交界**该有**空格（"用 pnpm 跑测试"）。
 */
import assert from 'node:assert/strict'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  EMPTY_VOCAB,
  VOCAB_FIELD_MAX,
  VOCAB_RULE_LIMIT,
  applyVocabRules,
  normalizeVocab,
  readVocab,
  vocabPathOf,
  writeVocab,
  type VocabRule,
} from '../src/voice/vocab.ts'
import { hasSpeechContent, joinSentences, normalizeText } from '../src/voice/text.ts'
import { DEFAULT_SETTINGS, SENSITIVITY, normalizeSettings } from '../src/voice/settings.ts'

async function freshRoot(name: string): Promise<string> {
  const root = await makeTempDir(`voice-vocab-${name}`)
  await mkdir(root, { recursive: true })
  return root
}

describe('词表的形状', () => {
  test('★ 空/坏 JSON ⇒ 空词表，且说的是"已按空词表处理"（不抛）', () => {
    const notObject = normalizeVocab('我不是对象')
    assert.deepEqual(notObject.vocab, EMPTY_VOCAB)
    assert.equal(notObject.problems.length, 1)

    const garbage = normalizeVocab({ rules: '不是数组' })
    assert.deepEqual(garbage.vocab.rules, [])
  })

  test('★ 坏规则跳过并如实报：缺字段 / from 等于 to / 太长', () => {
    const result = normalizeVocab({
      rules: [
        { from: '微思普', to: 'Whisper' },
        { from: '', to: 'x' },
        { from: '嗯', to: '嗯' },
        { from: 'a'.repeat(VOCAB_FIELD_MAX + 1), to: 'b' },
        { from: 42, to: true },
      ],
    })
    assert.deepEqual(result.vocab.rules, [{ from: '微思普', to: 'Whisper' }])
    assert.equal(result.problems.length, 4, result.problems.join(' / '))
  })

  test('★ 规则条数有上限（按上限截断并报出来，别让人以为全都生效）', () => {
    const rules = Array.from({ length: VOCAB_RULE_LIMIT + 5 }, (_, i) => ({
      from: `错${i}`,
      to: `对${i}`,
    }))
    const result = normalizeVocab({ rules })
    assert.equal(result.vocab.rules.length, VOCAB_RULE_LIMIT)
    assert.match(result.problems.join(' / '), /超过/)
  })

  test('★★ 老字段 `promptTerms` 停用了，但**不静默丢掉**：报一条并指到 rules', () => {
    const result = normalizeVocab({ promptTerms: ['AgentDeck', 'Whisper'], rules: [] })
    assert.deepEqual(result.vocab, EMPTY_VOCAB, '那两条不该再进来（引擎不接受提示词）')
    assert.equal(result.problems.length, 1)
    assert.match(result.problems[0] as string, /promptTerms 已停用/)
    assert.match(result.problems[0] as string, /2 条/)
    assert.match(result.problems[0] as string, /rules/, '要告诉人该改写成什么')
  })

  test('★ 读-写-读一圈：落盘的是收拾好的那份', async () => {
    const root = await freshRoot('rw')
    const missing = await readVocab(root)
    assert.deepEqual(missing.vocab, EMPTY_VOCAB, '没词表不是错误')
    assert.deepEqual(missing.problems, [])

    const saved = await writeVocab(root, { rules: [{ from: 'A', to: 'B', note: '为什么' }] })
    assert.deepEqual(saved.vocab.rules, [{ from: 'A', to: 'B', note: '为什么' }])
    const reread = await readVocab(root)
    assert.deepEqual(reread.vocab.rules, [{ from: 'A', to: 'B', note: '为什么' }])
    assert.ok(vocabPathOf(root).endsWith('vocab.json'))
    await cleanup(root)
    await rm(join(root, 'vocab.json'), { force: true })
  })
})

describe('替换规则（唯一一层自动矫正）', () => {
  test('★ 中文整串替换 + 回显次数（同一个错形态出现 3 次只说一条"纠正 3 处"）', () => {
    const rules: VocabRule[] = [{ from: '微思普', to: 'Whisper' }]
    const result = applyVocabRules('用微思普跑，再用微思普，还是微思普', rules)
    assert.equal(result.text, '用Whisper跑，再用Whisper，还是Whisper')
    assert.deepEqual(result.corrections, [{ from: '微思普', to: 'Whisper', count: 3 }])
  })

  test('★ 长串优先：`wiki capture` 不会被 `capture` 先吃掉', () => {
    const rules: VocabRule[] = [
      { from: 'capture', to: 'Capture' },
      { from: 'wiki capture', to: 'wiki-capture' },
    ]
    const result = applyVocabRules('打开 wiki capture 看看', rules)
    assert.equal(result.text, '打开 wiki-capture 看看')
    assert.equal(result.corrections.length, 1, '只该报一次')
  })

  test('★ 区间不重叠：改过的结果不会被后一条规则再改一遍（链式改写会改出没预料的词）', () => {
    const rules: VocabRule[] = [
      { from: 'Whisper', to: 'whisper' },
      { from: 'whisper', to: '微思普' },
    ]
    const result = applyVocabRules('用 Whisper 跑', rules)
    assert.equal(result.text, '用 whisper 跑', '只改第一跳')
    assert.deepEqual(result.corrections, [{ from: 'Whisper', to: 'whisper', count: 1 }])
  })

  test('★ 英文按词边界：`deck` 不该把 `deckhand` 也改了', () => {
    const rules: VocabRule[] = [{ from: 'deck', to: 'AgentDeck' }]
    const result = applyVocabRules('the deck and the deckhand', rules)
    assert.equal(result.text, 'the AgentDeck and the deckhand')
    assert.deepEqual(result.corrections, [{ from: 'deck', to: 'AgentDeck', count: 1 }])
  })

  test('★ 英文大小写不敏感（口述常全小写，词表里写驼峰原名）', () => {
    const rules: VocabRule[] = [{ from: 'agentdeck', to: 'AgentDeck' }]
    const result = applyVocabRules('用 AGENTDECK 与 agentdeck', rules)
    assert.equal(result.text, '用 AgentDeck 与 AgentDeck')
    assert.equal(result.corrections[0]?.count, 2)
  })

  test('★ 没命中就原样返回（一个 corrections 都不报，界面不该说"纠正 0 处"）', () => {
    const result = applyVocabRules('这句话里没有那个词', [{ from: '微思普', to: 'Whisper' }])
    assert.equal(result.text, '这句话里没有那个词')
    assert.deepEqual(result.corrections, [])
  })

  test('★ 正则元字符按字面处理（词表里写 `c++` 不该被当成表达式）', () => {
    const result = applyVocabRules('我学 c++ 很久了', [{ from: 'c++', to: 'C++' }])
    assert.equal(result.text, '我学 C++ 很久了')
  })

  test('★ 空文本 / 空规则 ⇒ 直接返回，不做无谓的扫描', () => {
    assert.deepEqual(applyVocabRules('', [{ from: 'a', to: 'b' }]), { text: '', corrections: [] })
    assert.deepEqual(applyVocabRules('文本', []), { text: '文本', corrections: [] })
  })
})

describe('文本排版（引擎给的东西收拾干净）', () => {
  test('★ 中文字之间的空格去掉、中文标点前后不留空格、首尾修剪', () => {
    assert.equal(normalizeText('你 好 ， 世界 。'), '你好，世界。')
    assert.equal(normalizeText('  前面留空  '), '前面留空')
  })

  test('★ 中英交界**保留**一个空格（"用 pnpm 跑测试"读起来才对）', () => {
    assert.equal(normalizeText('用pnpm跑测试'), '用 pnpm 跑测试')
  })

  test('★ 控制字符被清掉（麦克风断流时偶尔漏进来，进输入框就是脏字符）', () => {
    assert.equal(normalizeText('正常\u0000文本\u0007'), '正常文本')
  })

  test('★ 句间拼接：中中直接贴，别处补空格（混说场景下这一条决定成品像不像人写的）', () => {
    assert.equal(joinSentences('这是星期三。', '下一句'), '这是星期三。下一句')
    assert.equal(joinSentences('That is Wednesday.', 'Next one'), 'That is Wednesday. Next one')
    assert.equal(joinSentences('', '只有一句'), '只有一句')
    assert.equal(joinSentences('前一句', ''), '前一句')
  })

  test('★ 只有标点/空白 ⇒ 不算"说了话"（否则噪声会让会话报"没听清"）', () => {
    assert.equal(hasSpeechContent('，。？'), false)
    assert.equal(hasSpeechContent('   '), false)
    assert.equal(hasSpeechContent('嗯'), true)
    assert.equal(hasSpeechContent('ok'), true)
  })
})

describe('设置（只剩三样）', () => {
  test('★★ 默认值：normal / denoise 关 / outputMode=input；不再有 model 与 language', () => {
    assert.deepEqual(Object.keys(DEFAULT_SETTINGS).sort(), [
      'denoise',
      'outputMode',
      'sensitivity',
      'version',
    ])
    const normalized = normalizeSettings({})
    assert.deepEqual(normalized, DEFAULT_SETTINGS)
  })

  test('★ 老设置文件里的 `model` / `language` 被忽略（引擎固定搭配、中英混说自动）', () => {
    const normalized = normalizeSettings({ model: 'small', language: 'zh', sensitivity: 'quick' })
    assert.equal(normalized.sensitivity, 'quick')
    assert.equal('model' in normalized, false)
    assert.equal('language' in normalized, false)
  })

  test('★ 认不出来的值回默认（设置坏了不该让设置页一进去就红）', () => {
    const normalized = normalizeSettings({ sensitivity: '很快', denoise: 'yes', outputMode: 7 })
    assert.equal(normalized.sensitivity, 'normal')
    assert.equal(normalized.denoise, false)
    assert.equal(normalized.outputMode, 'input')
  })

  test('★ 三档灵敏度的数值是"稳 → 快"单调的（阈值降、holdoff 缩）', () => {
    assert.ok(SENSITIVITY.stable.threshold > SENSITIVITY.normal.threshold)
    assert.ok(SENSITIVITY.normal.threshold > SENSITIVITY.quick.threshold)
    assert.ok(SENSITIVITY.stable.holdoffMs > SENSITIVITY.normal.holdoffMs)
    assert.ok(SENSITIVITY.normal.holdoffMs > SENSITIVITY.quick.holdoffMs)
  })
})
