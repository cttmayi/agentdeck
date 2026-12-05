import { KB_SCAN_LIMITS } from './state.ts'

/**
 * `platform/scan.mjs` 的**源码**——平台侧那套"扫目录 / 算指纹 / 算差集 / 写快照"
 * 整体搬进工作目录（D443）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么它不再住在 daemon 里
 * ══════════════════════════════════════════════════════════════════
 *
 * 那三件事（`scanKbTree` / `diffKbFiles` / `writeKbState`）在仓库里**只有一个消费者**：
 * 拼 `/kb` 展开的那段话（`executor.ts` 只额外用了一次 `hasKnowledgeBase`，一次 `stat`）。
 * 而 D441 把清单搬走之后，那段话里剩下的只是"相位 + 后缀 + 一句去跑脚本"——
 * 事实的体量塌了，平台替它算的理由也跟着塌了。
 *
 * 更硬的一条：`/kb` 的展开是**同步挡在发送前面**的（它没返回，使用者那句话就发不出去）。
 * 一个被误指到依赖目录的"资料目录"有几千份文件，不封顶的话界面会像卡死。搬进脚本以后：
 * 命令立即返回，遍历发生在智能体自己的那一轮里（那里本来就在等它干活）。
 *
 * 搬走还顺手修掉一个结构问题：**账本从此只有一个写者**（脚本）。从前平台写 `files`、
 * 智能体用 `mark.mjs` 写 `ingested`/`skipped`，两个写者、两个时机——D442 那个
 * "账本超前"的 bug 就是从这儿长出来的。
 *
 * ⚠️ 换回来的代价（写在明处）：**"事实一定在投递里"这条平台保证没有了**。现在靠
 *   "提示词第一步" + `check.mjs` 的「还没进库」。漏跑 ⇒ 账本不动 ⇒ 再跑时全部按新增
 *   （白读一遍，但不会漏内容），而且是**看得见**的浪费。
 * ⚠️ 相位与后缀**仍归平台**（一次 `stat` + 读一个小 JSON）：让那段话能说清"这次是建库
 *   还是更新、只看哪些后缀"，而且建库那趟能省掉差集计算。脚本只认平台给的 `--ext`，
 *   粘口径的逻辑仍只有一处实现（`index.ts` 的 `resolveExtensions`）。
 */

export const KB_SCAN_SCRIPT = `#!/usr/bin/env node
/**
 * 扫目录 —— 由平台生成（.agentdeck/kb/platform/scan.mjs）。
 *
 * 它做四件事，然后把结果报出来：
 *   ① 按 --ext 指定的后缀走一遍资料树，每份算指纹（\`修改时间 · sha256 前 8 位\`）；
 *   ② 跟账本里的 **已进库**（ingested + skipped）算差集：新增 / 变更 / 删除 / 范围外；
 *   ③ 把 **磁盘快照**（files）与**这一趟的报告**（lastRun）写进 .agentdeck/kb/state.json；
 *   ④ 打印清单与四档。
 *
 * 用法：
 *   node .agentdeck/kb/platform/scan.mjs              # 沿用平台记在账本里的口径（一般就用这个）
 *   node .agentdeck/kb/platform/scan.mjs --ext md,txt # 临时换一个范围（不影响账本里的口径）
 *
 * 它**不读文件内容**（只读字节算哈希），也不判断"这算不算知识"。
 * 上限：深 ${KB_SCAN_LIMITS.maxDepth} 层 / 单份 ${KB_SCAN_LIMITS.maxHashBytes / 1024 / 1024} MB / ${KB_SCAN_LIMITS.maxFiles} 份 / 本次共 ${KB_SCAN_LIMITS.maxTotalHashBytes / 1024 / 1024} MB——撞上就在报告里如实说"没走完"。
 * 退出码永远是 0。
 */
import { createHash } from 'node:crypto'
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const KB = resolve(join(HERE, '..'))
const WIKI = join(KB, 'wiki')
const STATE = join(KB, 'state.json')
const ROOT = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : join(KB, '..', '..'))

const LIMITS = {
  maxDepth: ${KB_SCAN_LIMITS.maxDepth},
  maxHashBytes: ${KB_SCAN_LIMITS.maxHashBytes},
  maxFiles: ${KB_SCAN_LIMITS.maxFiles},
  maxTotalHashBytes: ${KB_SCAN_LIMITS.maxTotalHashBytes},
}
const SKIP_DIR_NAMES = new Set(['node_modules', 'vendor', 'dist', 'build', 'target'])

/* ── 参数：--ext ──────────────────────────────────────────────────── */
let extensions = []
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i] || ''
  if (arg === '--ext') {
    for (const one of (process.argv[++i] || '').split(/[,\\s]+/)) {
      const cleaned = one.replace(/^\\.+/, '').toLowerCase().replace(/[^a-z0-9]/g, '')
      if (cleaned.length > 0 && !extensions.includes(cleaned)) extensions.push(cleaned)
    }
  } else if (arg.startsWith('--ext=')) {
    for (const one of arg.slice(6).split(/[,\\s]+/)) {
      const cleaned = one.replace(/^\\.+/, '').toLowerCase().replace(/[^a-z0-9]/g, '')
      if (cleaned.length > 0 && !extensions.includes(cleaned)) extensions.push(cleaned)
    }
  }
}
/* ── 账本（平台写的机器文件，老账本可能没有 ingested/skipped）──────── */
let state = {}
try {
  state = JSON.parse(readFileSync(STATE, 'utf8')) ?? {}
} catch {
  state = {}
}
if (typeof state !== 'object' || Array.isArray(state)) state = {}
if (!state.files || typeof state.files !== 'object') state.files = {}

/*
 * ★ D445：不带 --ext ⇒ **沿用平台记在账本里的口径**。
 *
 *   平台在展开 /kb 那一刻就把口径算好并写进 state.json 的 extensions 那一格（一格一个主：
 *   口径是它自己的决定）。所以这支脚本不必再被喂参数——而"不带参数也扫对"这件事
 *   是有价值的：那段话因此不必再塞一条"每次都现算"的命令行，命令可以退回说明书里。
 *   顺序：--ext（人想临时换个范围）> 账本里平台记的 > md（账本都没有时的兜底）。
 */
if (extensions.length === 0) {
  const recorded = Array.isArray(state.extensions) ? state.extensions : []
  extensions = recorded.filter((one) => typeof one === 'string' && one.length > 0)
  if (extensions.length === 0) extensions = ['md']
}
const ingested = state.ingested && typeof state.ingested === 'object' ? state.ingested : {}
const skippedRegistry = state.skipped && typeof state.skipped === 'object' ? state.skipped : {}
state.ingested = ingested
state.skipped = skippedRegistry

const localTime = (date) => {
  const p = (n) => String(n).padStart(2, '0')
  return date.getFullYear() + '-' + p(date.getMonth() + 1) + '-' + p(date.getDate()) + 'T' + p(date.getHours()) + ':' + p(date.getMinutes()) + ':' + p(date.getSeconds())
}
const sha8Of = (path) =>
  new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolvePromise(hash.digest('hex').slice(0, 8)))
  })
const hasExtension = (name) => {
  const lower = name.toLowerCase()
  return extensions.some((ext) => lower.endsWith('.' + ext))
}
const shortReason = (err) => {
  const code = err && typeof err === 'object' && 'code' in err ? String(err.code || '') : ''
  if (code === 'ENOENT') return '不存在'
  if (code === 'EACCES' || code === 'EPERM') return '没有权限'
  if (code === 'EISDIR') return '这是个目录'
  if (code === 'ELOOP') return '符号链接成环'
  return code === '' ? '读不了' : code
}

/* ── ① 走目录 ─────────────────────────────────────────────────────── */
const files = {}
const skip = []
let truncated = false
let hashedBytes = 0

async function walk(dir, depth) {
  if (truncated) return
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    skip.push({ rel: relative(ROOT, dir).split(sep).join('/') || '.', reason: '读不了这个目录（' + shortReason(err) + '）' })
    return
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    if (truncated) return
    const abs = join(dir, entry.name)
    const rel = relative(ROOT, abs).split(sep).join('/')
    if (entry.isSymbolicLink()) {
      if (hasExtension(entry.name)) skip.push({ rel, reason: '符号链接，没有跟随（可能指向这个目录之外）' })
      continue
    }
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIP_DIR_NAMES.has(entry.name)) continue
      if (depth >= LIMITS.maxDepth) {
        skip.push({ rel, reason: '目录太深（超过 ' + LIMITS.maxDepth + ' 层），没有再往下走' })
        continue
      }
      await walk(abs, depth + 1)
      continue
    }
    if (!entry.isFile()) continue
    if (!hasExtension(entry.name)) continue
    if (Object.keys(files).length >= LIMITS.maxFiles) {
      truncated = true
      return
    }
    try {
      const info = statSync(abs)
      if (info.size > LIMITS.maxHashBytes) {
        skip.push({ rel, reason: '太大（' + Math.round(info.size / 1024) + ' KB），没有算指纹' })
        continue
      }
      if (hashedBytes + info.size > LIMITS.maxTotalHashBytes) {
        truncated = true
        skip.push({ rel, reason: '这一趟的扫描额度（' + Math.round(LIMITS.maxTotalHashBytes / 1024 / 1024) + ' MB）用完了，没有算指纹' })
        continue
      }
      hashedBytes += info.size
      const sha8 = await sha8Of(abs)
      files[rel] = { size: info.size, fp: localTime(info.mtime) + ' · ' + sha8 }
    } catch (err) {
      skip.push({ rel, reason: '读不了（' + shortReason(err) + '）' })
    }
  }
}

await walk(ROOT, 0)

/* ── ② 差集：基线是"已进库"（ingested ∪ skipped），不是上次的快照 ───── */
const added = []
const changed = []
const deleted = []
const outOfScope = []
for (const [rel, record] of Object.entries(files)) {
  if (Object.hasOwn(skippedRegistry, rel)) continue
  const before = ingested[rel]
  if (before === undefined || typeof before !== 'object' || typeof before.fp !== 'string') added.push(rel)
  else if (before.fp !== record.fp) changed.push(rel)
}
const stillOnDisk = (rel) => {
  try {
    return statSync(join(ROOT, ...rel.split('/'))).isFile()
  } catch {
    return false
  }
}
for (const rel of Object.keys(ingested)) {
  if (files[rel] !== undefined) continue
  if (stillOnDisk(rel)) outOfScope.push(rel)
  else deleted.push(rel)
}
const sortRels = (list) => list.sort()
sortRels(added)
sortRels(changed)
sortRels(deleted)
sortRels(outOfScope)

/* ── ③ 写快照 + 报告 ─────────────────────────────────────────────────
 * ⚠️ 只写 files（磁盘快照）与 lastRun（这一趟的报告）。**不动** extensions：那一格是
 *   平台的（/kb 的口径是它的决定，见 D443/D445）——手动 --ext 只是个临时覆盖，
 *   若由脚本写回去，一次临时换范围就会改掉下一次 /kb 粘的那个口径。
 */
const indexAt = join(WIKI, 'index.md')
const isFile = (path) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
let phase = 'build'
if (isFile(indexAt)) phase = 'update'
else {
  /* 有页没索引也算"更新"：上一轮被打断 / 旧库迁移会这样，判成建库等于整库重建 */
  try {
    const entries = readdirSync(WIKI, { withFileTypes: true })
    if (entries.some((one) => one.isFile() && one.name.endsWith('.md') && one.name !== 'index.md' && one.name !== 'log.md')) {
      phase = 'update'
    }
  } catch {
    phase = 'build'
  }
}
const nowIso = localTime(new Date())
state.version = 1
state.generatedAt = nowIso
state.files = files
state.lastRun = {
  at: nowIso,
  phase,
  extensions: extensions.slice(),
  diff: { added, changed, deleted, outOfScope },
  skipped: skip,
  truncated,
}
try {
  writeFileSync(STATE, JSON.stringify(state, null, 2) + '\\n', 'utf8')
} catch {
  console.log('扫目录：账本写不进去（权限或磁盘）——这一趟的结果照样报出来，但你下一趟可能拿不到基线。')
}

/* ── ④ 报告 ───────────────────────────────────────────────────────── */
const total = Object.keys(files).length
console.log('扫目录：' + ROOT)
console.log('  相位 ' + phase + ' · 后缀 ' + extensions.map((one) => '.' + one).join('、') + ' · 口径内 ' + total + ' 份')
console.log('  变化：新增 ' + added.length + ' / 变更 ' + changed.length + ' / 删除 ' + deleted.length + (outOfScope.length > 0 ? ' / 范围外 ' + outOfScope.length : ''))
if (truncated) {
  console.log('  ⚠️ 这次**没走完**（撞到平台的扫描上限：' + LIMITS.maxFiles + ' 份 / ' + Math.round(LIMITS.maxTotalHashBytes / 1024 / 1024) + ' MB）')
  console.log('     清单可能不全。没算到的那些，按"没被任何页提到就算新增"处理；或者把后缀说窄一点再跑一次。')
}
const section = (title, rows, withFp) => {
  if (rows.length === 0) return
  console.log('')
  console.log(title + '（' + rows.length + '）')
  for (const rel of rows) {
    const fp = withFp && files[rel] ? '  (' + files[rel].fp + ')' : ''
    console.log('  ' + rel + fp)
  }
}
section('新增（要读、要建页；指纹不用你抄，收尾的 stamp 会盖）', added, false)
section('变更（要重读；某页 Witnessed 已等于这个指纹的就不用重读）', changed, true)
section('删除（页标 Status: Outdated，页面不删）', deleted, false)
if (outOfScope.length > 0) {
  console.log('')
  console.log('范围外（' + outOfScope.length + ' 份在盘上、但不在这次的后缀里：**不要读、不要动它们的页、更不要标 Outdated**）')
  for (const rel of outOfScope) console.log('  ' + rel)
}
if (skip.length > 0) {
  console.log('')
  console.log('跳过（没算指纹，' + skip.length + ' 份）')
  for (const one of skip) console.log('  ' + one.rel + '：' + one.reason)
}
console.log('')
if (total === 0) {
  console.log('口径内一份都没有 ⇒ 这一趟没有资料可处理；只在自报里说一句，别动库里的东西。')
} else if (added.length + changed.length + deleted.length === 0) {
  console.log('没有新增/变更/删除 ⇒ 核对一下页（"以页为准"见说明书），确实没活就只回一句"本轮没有文件变化"。')
} else {
  console.log('按上面的清单干；干完跑 stamp.mjs → mark.mjs --run → check.mjs。')
}
`
