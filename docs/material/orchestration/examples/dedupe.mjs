#!/usr/bin/env node
/**
 * 按 id 去重：从候选里取「还没做过」的下一条 / 把做过的那条幂等记下来。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它是给编排用的参考实现（对应 principles.md 原则 4）
 * ══════════════════════════════════════════════════════════════════
 *
 * 怎么做：
 *   pick  → 读候选（一行一个 id）+ 已处理集合，打印第一条没出现过的；
 *   add   → 把这条 id 记进已处理（已经记过就什么都不做）。
 *
 * 两个模式刻意分开：**判定**只读、**写入**单独一个命令。这样"交付成功后
 * 才记录"是调用顺序的问题（先 pick、干完活、再 add），不是靠模型自觉——
 * 失败时没走到 add，就不会留下"这期做过了"的幽灵记录（原则 4.4.1）。
 *
 * 三条踩过的坑，这个实现都处理了（详见下面每处的注释）：
 *   ① 已处理文件**还不存在**时按"空集合"，不是报错——否则第一次运行会
 *      表现为「今天没有材料」，而且不报错；
 *   ② 「没有可选的」用**退出码 1** 明说，不靠"什么都没打印"；
 *   ③ add 幂等：同一个 id 写第二次不会多一行。
 *
 * ⚠️ 跑它的目录必须是**固定工作目录**（状态就在那里）；换目录 = 从零开始。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

const USAGE = `用法：
  node dedupe.mjs pick --candidates <候选文件> --seen <已处理文件>
      打印第一条不在已处理里的 id（退出码 0）；
      没有可选的 ⇒ 退出码 1 + 一行说明（**不是错误**）
  node dedupe.mjs add --seen <已处理文件> --id <id>
      幂等追加：已有就不写，打印 exists；新写入打印 added

退出码：0 成功 · 1 没有可选的 · 2 用法 / 文件错误`

/** 读成"一行一个记录"。文件不存在返回 null（由调用方决定当空集合还是报错）。 */
function readLines(file) {
  if (!existsSync(file)) return null
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

function fail(message) {
  console.error(message)
  process.exit(2)
}

/** `--k v` 与 `--k=v` 两种写法都认；不认识的参数直接报错（不静默忽略）。 */
function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) fail(`不认识的参数：${token}\n\n${USAGE}`)
    const eq = token.indexOf('=')
    if (eq > 0) {
      out[token.slice(2, eq)] = token.slice(eq + 1)
      continue
    }
    const value = argv[i + 1]
    if (value === undefined) fail(`参数 ${token} 缺少值\n\n${USAGE}`)
    out[token.slice(2)] = value
    i++
  }
  return out
}

function pick(args) {
  if (!args.candidates) fail(`pick 需要 --candidates\n\n${USAGE}`)
  if (!args.seen) fail(`pick 需要 --seen\n\n${USAGE}`)

  const candidates = readLines(args.candidates)
  if (candidates === null) {
    // 候选文件不在 = 上游那一步没干活（侦察/抓取），是真错误，不能当"没有材料"
    fail(`候选文件不存在：${args.candidates}`)
  }
  // ★ 已处理文件不存在 ⇒ 空集合。这是第一次运行的**正常状态**，
  //   报错或者当成"没有可选的"，都会让第一次运行静默空转（真踩过）。
  const seen = new Set(readLines(args.seen) ?? [])

  const next = candidates.find((id) => !seen.has(id))
  if (next === undefined) {
    // ★ 用退出码说"没有可选的"，不要靠"什么都没打印"——空输出与"文件读不到"
    //   在调用方眼里一模一样，而它们的处理方式完全不同。
    console.error('没有未处理的候选（候选里的 id 都已经做过，或者候选文件是空的）')
    process.exit(1)
  }
  process.stdout.write(`${next}\n`)
}

function add(args) {
  if (!args.seen) fail(`add 需要 --seen\n\n${USAGE}`)
  const id = (args.id ?? '').trim()
  if (id === '') fail(`add 需要非空的 --id\n\n${USAGE}`)
  if (id.includes('\n')) fail('--id 里不能有换行')

  const seen = readLines(args.seen) ?? []
  if (seen.includes(id)) {
    process.stdout.write('exists\n')
    return
  }
  // ★ 幂等：先查再写（同一期重跑不会多一行，见原则 4.4.2）。
  mkdirSync(dirname(args.seen), { recursive: true })
  appendFileSync(args.seen, `${id}\n`, 'utf8')
  process.stdout.write('added\n')
}

const [mode, ...rest] = process.argv.slice(2)
if (mode === undefined || mode === '--help' || mode === '-h') {
  console.log(USAGE)
  process.exit(mode === undefined ? 2 : 0)
}
const args = parseArgs(rest)
if (mode === 'pick') pick(args)
else if (mode === 'add') add(args)
else fail(`不认识的模式：${mode}\n\n${USAGE}`)
