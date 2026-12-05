/**
 * `platform/mark.mjs` 的**源码**——智能体用来记"哪些已经进库"的那支笔（D442）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么账本要由智能体写
 * ══════════════════════════════════════════════════════════════════
 *
 * D435–D441 那几版里，`state.json` 是在**展开 `/kb` 的那一刻**由平台写的——它当时能记的
 * 只有"我看到了这些文件"，而"这些读过、那些建过页"是**干活之后**才知道的。于是出现过
 * 一个永远要打补丁的不一致：账本说做过，实际没做（上一趟被打断、漏做、半途放弃）。
 * D440 的「还没进库」就是那条补丁：还得去解析页头 `Sources` 才能反推真相。
 *
 * 现在把**写的时机挪到干完之后**，并交给智能体（它就是那个知道"做完了"的人）：
 *
 *   · 平台每趟**只写磁盘快照**（`files`）——纯算术，不可跳过；
 *   · 智能体用这支笔写 `ingested`（已进库）与 `skipped`（看过、不入库）；
 *   · 差集 = 快照 **vs 已进库** ⇒ 被打断 / 漏做的下一趟自动回到"还没进库"，不用任何推理。
 *
 * ⚠️ 已知代价（写在明处）：漏跑 `mark.mjs` ⇒ 账本停在旧基线 ⇒ 下一趟把做过的又当新增
 *   （重读一遍、白花钱，但**不会漏内容**），并且 `check.mjs` 会把它报成"记了假账"。
 * ⚠️ 指纹取的是**帐本里那份快照的指纹**（也就是它被告诉的那个），不是现在重新算一遍——
 *   重算会把"读完之后又改了"的那种变化悄悄吃掉。
 */

export const KB_MARK_SCRIPT = `#!/usr/bin/env node
/**
 * 记账 —— 由平台生成（.agentdeck/kb/platform/mark.mjs），只动 state.json 的两本账。
 *
 * 干完活之后跑它，把"这次读进去的"记上：
 *   node .agentdeck/kb/platform/mark.mjs --files 201903/跑步入门.md 201903/力量训练.md
 *   node .agentdeck/kb/platform/mark.mjs --run                  # 把上一趟报告里的新增+变更全记上
 *   node .agentdeck/kb/platform/mark.mjs --skip 旧笔记.md --reason "与时事有关，不入库"
 *   node .agentdeck/kb/platform/mark.mjs --unskip 旧笔记.md     # 取消跳过
 *   node .agentdeck/kb/platform/mark.mjs --from-pages           # 按页头 Sources 补账（旧库用一次）
 *   node .agentdeck/kb/platform/mark.mjs --status               # 只看账：已进库 / 跳过 / 待处理
 *
 * 只记**快照里有的**路径（不在后缀范围、或路径写错的那些会被拒绝并报出来）。
 * 退出码永远是 0。
 */
import { dirname, join, relative, resolve, sep } from 'node:path'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const KB = resolve(join(HERE, '..'))
const WIKI = join(KB, 'wiki')
const STATE = join(KB, 'state.json')
const ROOT = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : join(KB, '..', '..'))

const now = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

let state = null
try {
  state = JSON.parse(readFileSync(STATE, 'utf8'))
} catch {
  state = null
}
if (state === null || typeof state !== 'object') {
  console.log('记账：读不到平台的账本 .agentdeck/kb/state.json（先跑一次 /kb 让它把快照写出来）。')
  process.exit(0)
}
const snapshot = state.files && typeof state.files === 'object' ? state.files : {}
const ingest = state.ingested && typeof state.ingested === 'object' ? state.ingested : {}
const skipped = state.skipped && typeof state.skipped === 'object' ? state.skipped : {}
const lastRun = state.lastRun && typeof state.lastRun === 'object' ? state.lastRun : null

/* ── 参数 ─────────────────────────────────────────────────────────── */
const mode = { files: null, run: false, skip: null, skipReason: '看过、不入库', unskip: null, fromPages: false, status: false }
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i] || ''
  if (arg === '--files' || arg === '--skip' || arg === '--unskip') {
    const list = []
    while (i + 1 < argv.length && !(argv[i + 1] || '').startsWith('--')) list.push(argv[++i] || '')
    if (arg === '--files') mode.files = list
    if (arg === '--skip') mode.skip = list
    if (arg === '--unskip') mode.unskip = list
    continue
  }
  if (arg === '--reason') {
    mode.skipReason = argv[++i] || mode.skipReason
    continue
  }
  if (arg === '--run') mode.run = true
  else if (arg === '--from-pages') mode.fromPages = true
  else if (arg === '--status') mode.status = true
}

function pagesSources() {
  const found = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'index.md' || entry.name === 'log.md') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      let text = ''
      try {
        text = readFileSync(full, 'utf8')
      } catch {
        continue
      }
      const head = text.split('\\n').slice(0, 16)
      const line = head.find((one) => /^>\\s*Sources\\s*:/.test(one.trim()))
      if (!line) continue
      for (const raw of line.replace(/^>\\s*Sources\\s*:/, '').split(/[，,;；、]/)) {
        let one = raw.trim()
        if (one.length === 0) continue
        const link = /\\[[^\\]]*\\]\\(([^)\\s]+)\\)/.exec(one)
        if (link) one = (link[1] || '').trim()
        one = one.replace(/^\\\`+|\\\`+\$/g, '').trim()
        if (one.length > 0) found.push({ rel: one, page: relative(KB, full).split(sep).join('/') })
      }
    }
  }
  walk(WIKI)
  return found
}

/* ── 记账 ─────────────────────────────────────────────────────────── */
const accepted = []
const rejected = []
const note = (rel, why) => rejected.push(rel + '：' + why)

function ingestOne(rel) {
  const record = snapshot[rel]
  if (!record || typeof record.fp !== 'string') {
    note(rel, '不在这次的快照里（后缀范围外？路径写错了？）')
    return
  }
  ingest[rel] = { fp: record.fp, at: now() }
  accepted.push(rel)
}

if (mode.status) {
  const pending = Object.keys(snapshot).filter((rel) => !Object.hasOwn(ingest, rel) && !Object.hasOwn(skipped, rel))
  console.log('记账：' + ROOT)
  console.log('  快照（这次扫描看到）  ' + Object.keys(snapshot).length + ' 份')
  console.log('  已进库                ' + Object.keys(ingest).length + ' 份')
  console.log('  跳过（看过不入库）    ' + Object.keys(skipped).length + ' 份')
  console.log('  待处理（还没进库）    ' + pending.length + ' 份')
  for (const rel of pending.slice(0, 20)) console.log('  · ' + rel)
  if (pending.length > 20) console.log('  …还有 ' + (pending.length - 20) + ' 份（用 list.mjs 看全量）')
  process.exit(0)
}

if (mode.fromPages) {
  const sources = pagesSources()
  for (const { rel, page } of sources) {
    if (Object.hasOwn(ingest, rel)) continue
    const record = snapshot[rel]
    if (!record) {
      note(rel, '页 ' + page + ' 提到了它，但它不在这次快照里')
      continue
    }
    ingest[rel] = { fp: record.fp, at: now() }
    accepted.push(rel)
  }
}

for (const rel of mode.files || []) ingestOne(rel)

if (mode.run && lastRun) {
  const diff = lastRun.diff && typeof lastRun.diff === 'object' ? lastRun.diff : {}
  for (const rel of [...(diff.added || []), ...(diff.changed || [])]) {
    if (Object.hasOwn(ingest, rel)) continue
    ingestOne(rel)
  }
}

for (const rel of mode.skip || []) {
  if (!Object.hasOwn(snapshot, rel)) {
    note(rel, '不在这次的快照里，没法标记"跳过"')
    continue
  }
  skipped[rel] = { reason: mode.skipReason, at: now() }
  delete ingest[rel]
  accepted.push('跳过 ' + rel)
}
for (const rel of mode.unskip || []) {
  if (!Object.hasOwn(skipped, rel)) {
    note(rel, '它本来就没被标成跳过')
    continue
  }
  delete skipped[rel]
  accepted.push('取消跳过 ' + rel)
}

const didSomething = accepted.length > 0 || mode.fromPages || mode.run || mode.skip !== null || mode.unskip !== null
if (didSomething) {
  writeFileSync(STATE, JSON.stringify(state, null, 2) + '\\n', 'utf8')
}

console.log('记账：' + ROOT)
console.log('  这次记上 ' + accepted.length + ' 条 · 已进库共 ' + Object.keys(ingest).length + ' 份 · 跳过 ' + Object.keys(skipped).length + ' 份')
if (accepted.length > 0 && accepted.length <= 20) for (const rel of accepted) console.log('  · ' + rel)
if (rejected.length > 0) {
  console.log('')
  console.log('没记的（只报不写，你自己看）：')
  for (const one of rejected) console.log('  · ' + one)
}
if (accepted.length > 0) console.log('')
if (accepted.length > 0) console.log('记完之后再跑 check.mjs —— 它会核对"账上进了库"与"页里真提到"。')
`
