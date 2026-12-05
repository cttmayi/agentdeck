/**
 * `platform/list.mjs` 的**源码**——把平台这一趟算出来的清单打出来。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么有这一份（D441）
 * ══════════════════════════════════════════════════════════════════
 *
 * 建库那一轮，平台要在那段话里列出**每一份资料的路径**。按使用者那 398 份的真实规模量过：
 * 16,024 字符（清单占整段话 17,176 的 93%）——而那段话**同时是聊天里显示的那条消息**。
 *
 * 但清单又不能不给：它是"工作单"，也是"口径"（哪些文件算资料、哪些被跳过了）。
 * 所以分成两件事：
 *
 *   · **算术留下**：扫目录、算指纹、算四档差集、记 `.agentdeck/kb/state.json` 仍然归平台，
 *     而且**每趟都算**——它不可能被跳过（这是"省钱的依据"，漏算一次就是整库重读或整库漏读）；
 *   · **数据改成按需取**：这一段话只给**数量**，清单由这个脚本从 `state.json` 里读出来。
 *
 * 它**是纯格式化 + 只读**：不扫盘、不写盘、不改账。所以它出错也伤不到知识库本身，
 * 和 `check.mjs` / `stamp.mjs` 同一套路——"代码，但放进工作目录"。
 */

export const KB_LIST_SCRIPT = `#!/usr/bin/env node
/**
 * 清单 —— 由平台生成（.agentdeck/kb/platform/list.mjs），只读，只打印不落盘。
 *
 * 用法：
 *   node .agentdeck/kb/platform/list.mjs                    # 这一趟的完整报告（四档 + 跳过）
 *   node .agentdeck/kb/platform/list.mjs --files            # 口径内的**全部**文件（建库时用这个）
 *   node .agentdeck/kb/platform/list.mjs --added            # 只看新增
 *   node .agentdeck/kb/platform/list.mjs --changed          # 只看变更（带指纹）
 *   node .agentdeck/kb/platform/list.mjs --deleted|--out-of-scope|--skipped
 *   node .agentdeck/kb/platform/list.mjs --limit 50         # 每个分区只列前 50 行
 *
 * 数据来自 .agentdeck/kb/state.json（平台写的），不是现扫磁盘。
 * 退出码永远是 0。
 */
import { dirname, join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const KB = resolve(join(HERE, '..'))
const ROOT = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : join(KB, '..', '..'))

const SECTIONS = ['added', 'changed', 'deleted', 'outOfScope', 'skipped', 'files']
const flags = new Set()
let limit = Infinity
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i] || ''
  if (arg === '--limit') {
    limit = Math.max(1, Number(process.argv[++i] || '40') || 40)
    continue
  }
  if (arg === '--out-of-scope') flags.add('outOfScope')
  else flags.add(arg.replace(/^--/, ''))
}

let state = null
try {
  state = JSON.parse(readFileSync(join(KB, 'state.json'), 'utf8'))
} catch {
  state = null
}
if (state === null || typeof state !== 'object') {
  console.log('清单：读不到平台的账本 .agentdeck/kb/state.json（先跑一次 /kb）。')
  process.exit(0)
}

const lastRun = state.lastRun && typeof state.lastRun === 'object' ? state.lastRun : null
const files = state.files && typeof state.files === 'object' ? state.files : {}
const allRels = Object.keys(files).sort()

function printRows(rows, opts) {
  const { title, extra } = opts
  const shown = limit === Infinity ? rows : rows.slice(0, limit)
  console.log('')
  console.log(title + '（' + rows.length + (extra ? '，' + extra : '') + '）')
  for (const rel of shown) {
    const fp = files[rel] && typeof files[rel].fp === 'string' ? files[rel].fp : ''
    const withFp = opts.withFp && fp.length > 0
    console.log('  ' + rel + (withFp ? '  (' + fp + ')' : ''))
  }
  if (shown.length < rows.length) console.log('  …还有 ' + (rows.length - shown.length) + ' 份没有列出（--limit 调大）')
}

const only = [...flags].filter((one) => SECTIONS.includes(one))
const want = (name) => only.length === 0 || only.includes(name)

console.log('清单：' + ROOT)
if (lastRun === null) {
  console.log('  账本里没有上一趟的报告（旧账本？）⇒ 只能给出"口径内的全部文件"。')
  if (allRels.length > 0) printRows(allRels, { title: '口径内的文件', withFp: true })
  process.exit(0)
}

const diff = lastRun.diff && typeof lastRun.diff === 'object' ? lastRun.diff : {}
const extList = Array.isArray(lastRun.extensions) ? lastRun.extensions.map((one) => '.' + one).join('、') : '（没记）'
console.log('  上一趟：' + lastRun.at + ' · 相位 ' + lastRun.phase + ' · 后缀 ' + extList + ' · 口径内 ' + allRels.length + ' 份')
console.log('  变化：新增 ' + (diff.added ? diff.added.length : 0) + ' / 变更 ' + (diff.changed ? diff.changed.length : 0) + ' / 删除 ' + (diff.deleted ? diff.deleted.length : 0))

if (want('added')) printRows(Array.isArray(diff.added) ? diff.added : [], { title: '新增（要读、要建页）' })
if (want('changed')) printRows(Array.isArray(diff.changed) ? diff.changed : [], { title: '变更（要重读，页面要更）', withFp: true })
if (want('deleted')) printRows(Array.isArray(diff.deleted) ? diff.deleted : [], { title: '删除（页标 Status: Outdated，页面不删）' })
if (want('outOfScope')) {
  printRows(Array.isArray(diff.outOfScope) ? diff.outOfScope : [], {
    title: '范围外（在盘上、但不在这次后缀里：别读、别动它的页、别标 Outdated）',
  })
}
if (want('skipped')) {
  const skipped = Array.isArray(lastRun.skipped) ? lastRun.skipped : []
  console.log('')
  console.log('跳过（没算指纹，' + skipped.length + ' 份）')
  for (const one of skipped.slice(0, limit === Infinity ? skipped.length : limit)) {
    console.log('  ' + (one.rel || '?') + '：' + (one.reason || '（没记原因）'))
  }
}
if (want('files')) printRows(allRels, { title: '口径内的全部文件', withFp: true })
if (lastRun.truncated === true) {
  console.log('')
  console.log('⚠️ 上一趟撞到了扫描上限，清单可能不全。')
}
`
