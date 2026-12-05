/**
 * `platform/check.mjs` 的**源码**（平台产物，落进工作目录后被智能体在收尾时跑一次）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么是脚本，而不是"再写几条口径让模型自己查"
 * ══════════════════════════════════════════════════════════════════
 *
 * 「索引与实际页是否一致」是**算术**（上游 `karpathy-llm-wiki` 也是这么判的：它带一个
 * `scripts/check_evidence.py`）。写成口径交给模型有两个毛病：它可能不做，也可能做错，
 * 而我们**没有任何办法知道它做没做**（平台不校验产出）。
 *
 * 但也不该由 daemon 在展开时算：那要解析智能体写的 markdown（表格 / 页头 / 链接），
 * 一是同步挡在发送前（慢），二是"索引写坏一张表"会让 `/kb` 报一堆假的不一致——
 * 这正是 `state.ts` 当初**刻意避开** `INDEX.md` 当状态的理由。
 *
 * 所以第三处：**代码，但放在工作目录里**。确定性、只读、失败也不影响任何人的判断，
 * 而 daemon 对 `wiki/` 的内容依旧**零依赖**。
 *
 * ⚠️ 这个脚本必须**自包含**（只有 node 内置模块、没有任何 import 指向本仓库）：
 *   它会被复制到一个跟本仓库无关的工作目录里跑。
 */

export const KB_CHECK_SCRIPT = `#!/usr/bin/env node
/**
 * 知识库自检 —— 由平台生成（.agentdeck/kb/platform/check.mjs），**只读，不改任何文件**。
 *
 * 用法：
 *   node .agentdeck/kb/platform/check.mjs            # 自己推断资料根目录
 *   node .agentdeck/kb/platform/check.mjs <资料根目录>
 *
 * 输出三档：
 *   必须修   —— 盘上与索引对不上、页头缺行（这些能确定，照着改就行）
 *   建议修   —— 更新于不一致、死链、Sources 指的文件不在了（能确定"不一致"，怎么处理你定）
 *   需你判断 —— 脚本管不了的那些（跨页矛盾、该标 Status 没标、孤儿页、交叉引用）
 *
 * 退出码永远是 0：它是提醒，不是闸门。读不到的东西会原样说"读不了"，不会瞎猜。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const KB = resolve(join(HERE, '..'))
const WIKI = join(KB, 'wiki')
const ROOT = resolve(process.argv[2] ? process.argv[2] : join(KB, '..', '..'))

const FIELDS = ['Topic', 'Summary', 'Sources', 'Witnessed', 'Updated']
const DATE = /^\\d{4}-\\d{2}-\\d{2}$/
const LINK = /\\[[^\\]]*\\]\\(([^)\\s]+)\\)/g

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

function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** 页头那五行：只看前 14 行、每个字段取第一次出现的。 */
function headFields(text) {
  const fields = {}
  for (const raw of text.split('\\n').slice(0, 14)) {
    const m = /^>\\s*([A-Za-z]+)\\s*:\\s*(.+)$/.exec(raw.trim())
    if (!m) continue
    if (!FIELDS.includes(m[1])) continue
    if (Object.prototype.hasOwnProperty.call(fields, m[1])) continue
    fields[m[1]] = m[2].trim()
  }
  return fields
}

function linksOf(text) {
  const out = []
  LINK.lastIndex = 0
  let m = LINK.exec(text)
  while (m) {
    out.push(m[1])
    m = LINK.exec(text)
  }
  return out
}

function isExternal(target) {
  return /^(https?:|mailto:|#)/.test(target)
}

const must = []
const suggest = []
const pages = walk(WIKI)
const pageText = new Map()
for (const page of pages) pageText.set(page, readText(page) || '')

/* 平台账本：它是**平台写的机器文件**（不是智能体写的自然语言），所以可以放心解析 */
let ledger = null
try {
  const parsed = JSON.parse(readFileSync(join(KB, 'state.json'), 'utf8'))
  if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object') {
    ledger = Object.keys(parsed.files)
  }
} catch {
  ledger = null
}

const indexText = readText(join(WIKI, 'index.md'))
const entries = []
if (indexText !== null) {
  for (const line of indexText.split('\\n')) {
    const targets = linksOf(line).filter((t) => t.endsWith('.md'))
    if (targets.length === 0) continue
    const cells = line.split('|').map((c) => c.trim()).filter((c) => c.length > 0)
    const updated = cells.filter((c) => DATE.test(c)).pop() || null
    for (const target of targets) {
      if (isExternal(target)) continue
      entries.push({ abs: resolve(join(WIKI, target)), raw: target, updated })
    }
  }
}

if (pages.length === 0 && indexText === null && ledger === null) {
  console.log('知识库自检：' + toRel(WIKI) + ' 里还没有任何页，也没有索引——先建库。')
  process.exit(0)
}

/* ① 页 ↔ 索引（双向） */
const indexed = new Set(entries.map((e) => e.abs))
for (const page of pages) {
  if (!indexed.has(page)) must.push('缺索引行（盘上有这一页、索引里没有）：' + toRel(page))
}
for (const entry of entries) {
  if (!existsSync(entry.abs)) {
    must.push('[MISSING]（索引里有、盘上没这个文件；**别删那一行**，先确认）：' + toRel(entry.abs))
    continue
  }
  const inside = !relative(WIKI, entry.abs).startsWith('..')
  if (!inside) must.push('索引链接指到 wiki/ 之外：' + entry.raw)
}

/* ② 页头五行 + Updated 与索引是否一致 */
for (const page of pages) {
  const text = pageText.get(page) || ''
  const fields = headFields(text)
  for (const field of FIELDS) {
    if (!fields[field]) must.push('页头缺 ' + field + '：' + toRel(page))
  }
  const entry = entries.find((e) => e.abs === page)
  if (entry && entry.updated && fields.Updated && entry.updated !== fields.Updated) {
    suggest.push(
      '更新于不一致（以页头为准）：' + toRel(page) + ' 页头 ' + fields.Updated + '，索引里 ' + entry.updated,
    )
  }
}

/* ③ 死链 + Sources 指的文件还在不在 */
for (const page of pages) {
  const text = pageText.get(page) || ''
  for (const target of linksOf(text)) {
    if (isExternal(target)) continue
    const abs = resolve(join(dirname(page), target))
    if (!existsSync(abs)) suggest.push('死链：' + toRel(page) + ' → ' + target)
  }
  const sources = headFields(text).Sources || ''
  for (const raw of sources.split(/[，,;；、]/)) {
    const one = raw.trim()
    if (one.length === 0) continue
    const abs = resolve(join(ROOT, one))
    if (!existsSync(abs)) suggest.push('Sources 指的文件不在了（相对资料根目录）：' + toRel(page) + ' → ' + one)
  }
}

/* ④ 资料 ↔ 页的覆盖对账（安全阀的机器版）
 *
 * 「上一轮被打断」那一次，平台账本会记上、而页头 Sources 不会提——提示词要求智能体
 * 把这些"没被任何页提到"的仍按新增处理。这一档就是那句话的**证据**：没有它，
 * 一个 266/398 的库只能靠智能体自己读 39 页去发现。
 */
const covered = new Set()
for (const page of pages) {
  const sources = headFields(pageText.get(page) || '').Sources || ''
  for (const raw of sources.split(/[，,;；、]/)) {
    let one = raw.trim()
    if (one.length === 0) continue
    /* 允许写成链接形式：\`[名字](相对路径)\` ⇒ 取路径 */
    const link = /\[[^\]]*\]\(([^)\s]+)\)/.exec(one)
    if (link) one = (link[1] || '').trim()
    one = one.replace(/^\`+|\`+$/g, '').trim()
    if (one.length > 0) covered.add(one)
  }
}
const uncovered = []
const bogus = []
if (ledger !== null) {
  for (const rel of ledger) {
    if (!covered.has(rel)) uncovered.push(rel)
  }
  const known = new Set(ledger)
  for (const one of covered) {
    if (!known.has(one)) bogus.push(one)
  }
}
for (const one of bogus) {
  suggest.push('Sources 里写了、但平台账本里没有（不在这次后缀范围？路径写错？）：' + one)
}

/* ⑤ 报告 */
const title = (n) => (n === 0 ? '无' : String(n))
console.log('知识库自检（只读）：' + ROOT)
console.log('  页 ' + pages.length + ' · 索引行 ' + entries.length)
console.log('')
console.log('必须修（' + title(must.length) + '）')
for (const item of must) console.log('  · ' + item)
if (must.length > 0) console.log('  ⇒ 改完再跑一次，直到这一档为空。')
console.log('')
console.log('建议修（' + title(suggest.length) + '）')
for (const item of suggest) console.log('  · ' + item)
console.log('')
if (ledger === null) {
  console.log('还没进库：查不了（读不到平台的账本 ' + toRel(join(KB, 'state.json')) + '）')
} else {
  const more = uncovered.length > 40 ? '（只列前 40 份，还有 ' + (uncovered.length - 40) + ' 份）' : ''
  console.log('还没进库（账本里有、但没有任何一页的 Sources 提到 ⇒ 按新增处理）：' + title(uncovered.length) + more)
  for (const one of uncovered.slice(0, 40)) console.log('  · ' + one)
  if (uncovered.length > 0) {
    console.log('  ⇒ 这些要么这一轮读进去，要么在自报里说清为什么还没进。')
  }
}
console.log('')
console.log('需你判断（脚本管不了，自己看）：跨页说法冲突 / 该标 Status 却没标 / 孤儿页 / 明显该连的交叉引用。')
if (must.some((one) => one.indexOf('页头缺 Witnessed') === 0)) {
  console.log('提示：页头缺 Witnessed 的，先跑一遍 platform/stamp.mjs（它按平台的账把指纹盖上去）。')
}
`
