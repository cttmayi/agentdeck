/**
 * `platform/stamp.mjs` 的**源码**——把指纹盖进页头 `Witnessed`。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么有这一份（D439）
 * ══════════════════════════════════════════════════════════════════
 *
 * 建库那一轮，平台要在那段话里列出**每一份资料的指纹**，好让智能体照抄进页头。按使用者
 * 那 398 份的真实规模量过：`    - 201903/第3篇.md  (2019-11-27T05:17:08 · 9f03f239)` = **56
 * 字符/行** ⇒ 光清单就 22,180 字符（整段话 23,115）。
 *
 * 「让智能体自己 `shasum`」不行——那是把算术交回模型（格式必错，且违背"算术归代码"）。
 * 所以第三次走"**代码，但放进工作目录**"（`check.mjs` 已经证明这条路可行）：
 *
 *   · 那段话的清单**只给路径**（28 字符/行 ⇒ 398 份 ≈ 11,200，省掉一半）；
 *   · 智能体只负责把 `Sources` 写对（这件事它本来就在做，而且在 `wiki/` 里逃不掉）；
 *   · 收尾跑一次 `stamp.mjs`，它按平台那本 `.agentdeck/kb/state.json` 把指纹**逐字**盖上去；
 *   · `state.json` 是**平台写的机器文件**（不是智能体写的自然语言），所以解析它没有
 *     "一张表写坏了就崩"的风险——这正是脏活该归它的理由。
 *
 * ⚠️ 只改 `Witnessed` 那一行，别的一个字不动；只在该改的时候写（不动别的页的 mtime）。
 * ⚠️ `Sources` 里有对不上账本的（后缀范围外 / 跳过 / 已删）⇒ **整页跳过 + 报出来**：
 *   宁可让人看一眼，也不要盖一个残缺的"一一对应"上去。
 */

export const KB_STAMP_SCRIPT = `#!/usr/bin/env node
/**
 * 指纹盖章 —— 由平台生成（.agentdeck/kb/platform/stamp.mjs），只改页头 Witnessed 那一行。
 *
 * 用法：
 *   node .agentdeck/kb/platform/stamp.mjs            # 自己推断资料根目录
 *   node .agentdeck/kb/platform/stamp.mjs <资料根目录>
 *
 * 它按平台那本 .agentdeck/kb/state.json 把每个页面的 Sources 对应的指纹逐字写进 Witnessed；
 * 页头的 Sources 你没写、或者写了对不上账本的路径，它就会报出来并**跳过那一页**。
 *
 * 退出码永远是 0。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const KB = resolve(join(HERE, '..'))
const WIKI = join(KB, 'wiki')
const ROOT = resolve(process.argv[2] ? process.argv[2] : join(KB, '..', '..'))
const STATE = join(KB, 'state.json')

const SOURCES = /^>\\s*Sources\\s*:\\s*(.+)$/m
const WITNESSED = /^>\\s*Witnessed\\s*:\\s*(.+)$/m

function toRel(abs) {
  return relative(KB, abs).split(sep).join('/')
}

function walk(dir) {
  const out = []
  let names
  try {
    names = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of names) {
    if (entry.name === 'index.md' || entry.name === 'log.md') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full)
  }
  return out
}

let ledger = null
try {
  const parsed = JSON.parse(readFileSync(STATE, 'utf8'))
  if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object') ledger = parsed.files
} catch {
  ledger = null
}

if (ledger === null) {
  console.log('指纹盖章：读不到平台的账本 ' + toRel(STATE) + '（先跑一次 /kb 把账记上）。')
  process.exit(0)
}

const pages = walk(WIKI)
const stamped = []
const skipped = []
let already = 0

for (const page of pages) {
  const text = (() => {
    try {
      return readFileSync(page, 'utf8')
    } catch {
      return null
    }
  })()
  if (text === null) {
    skipped.push(toRel(page) + '：读不了')
    continue
  }
  const sourcesMatch = SOURCES.exec(text)
  if (!sourcesMatch) {
    skipped.push(toRel(page) + '：页头没有 Sources（先写 Sources，指纹才有地方对应）')
    continue
  }
  const sources = (sourcesMatch[1] || '')
    .split(/[，,;；、]/)
    .map((one) => one.trim())
    .filter((one) => one.length > 0)
  if (sources.length === 0) {
    skipped.push(toRel(page) + '：Sources 是空的')
    continue
  }
  const fingerprints = []
  const missing = []
  for (const source of sources) {
    const record = ledger[source]
    const fp = record && typeof record.fp === 'string' ? record.fp : null
    if (!fp) missing.push(source)
    else fingerprints.push(fp)
  }
  if (missing.length > 0) {
    skipped.push(
      toRel(page) + '：这些来源不在平台的账本里（后缀范围外 / 跳过 / 不存在？）⇒ 没盖：' + missing.join('、'),
    )
    continue
  }
  const wanted = '> Witnessed: ' + fingerprints.join(', ')
  if (WITNESSED.test(text)) {
    const replaced = text.replace(WITNESSED, wanted)
    if (replaced === text) {
      already++
      continue
    }
    writeFileSync(page, replaced, 'utf8')
    stamped.push(toRel(page))
    continue
  }
  /* 没有 Witnessed 那一行 ⇒ 紧跟在 Sources 后面插一行（页头顺序不变） */
  const lines = text.split('\\n')
  const at = lines.findIndex((line) => /^>\\s*Sources\\s*:/.test(line.trim()))
  const insertAt = at >= 0 ? at + 1 : lines.findIndex((line) => line.trim() === '')
  if (insertAt < 0) {
    skipped.push(toRel(page) + '：找不到页头位置，没插进去')
    continue
  }
  lines.splice(insertAt, 0, wanted)
  writeFileSync(page, lines.join('\\n'), 'utf8')
  stamped.push(toRel(page))
}

console.log('指纹盖章：' + ROOT)
console.log('  页 ' + pages.length + ' · 这次盖了 ' + stamped.length + ' 页 · 本来就没问题 ' + already + ' 页')
for (const item of stamped) console.log('  · 已盖：' + item)
if (skipped.length > 0) {
  console.log('')
  console.log('没盖的（只报不改，你自己看）：')
  for (const item of skipped) console.log('  · ' + item)
}
console.log('')
console.log('盖完之后再跑一次 check.mjs 做结构自检。')
`
