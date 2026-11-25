#!/usr/bin/env node
/**
 * **把内置智能体要用的第三方技能按 pin vendor 进仓库**（D278）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不用 submodule / subtree
 * ══════════════════════════════════════════════════════════════════
 *
 *   · submodule 克隆后目录是空的（要 `update --init`），`git archive`/分发会丢内容；
 *   · 两者都只能以**整仓**为粒度（distilly 整仓 ~21 MB，其中 docs/ 的预览图就 860 KB），
 *     而我们只要一个子目录；
 *   · 它们要解决的问题（pin 住版本、来源可核）用"vendor + UPSTREAM.md"同样解决，
 *     还多两点好处：只放需要的子目录、**内容指纹进测试**（漂了就红）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 怎么取（不用 git：本机 git 拉 GitHub 会挂，见下面网络说明）
 * ══════════════════════════════════════════════════════════════════
 *
 *   ① 问 api.github.com 把 `ref` 解析成 **commit sha**（pin 的真相就是 sha）；
 *   ② 从 codeload 下那个 sha 的 `.tar.gz`；
 *   ③ 在内存里解 tar（几百 KB 到几 MB，不值得落盘解压），只保留 `subdir` 下、且不在
 *      `skip` 里的文件，**原样写成字节**（不做换行/编码转换）；
 *   ④ 写 `UPSTREAM.md`：上游 url / 分支 / sha / 许可 / 跳过项 / 文件数 / **内容指纹**。
 *
 * ⚠️ 网络说明：这台机器上 `git clone https://github.com/...` 会失败（HTTP2 framing /
 *    连不上 443），而 `curl` / `fetch` 到 github 的 HTTP 接口是通的 —— 所以这里走
 *    fetch + codeload，不依赖 git。
 *
 * 用法：
 *   node tools/vendor/sync.mjs             # 按 pins.json 的 ref 拉最新、更新 pin
 *   node tools/vendor/sync.mjs --dry-run   # 只打印会做什么
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PINS = join(ROOT, 'tools/vendor/pins.json')
const OUT = join(ROOT, 'apps/daemon/catalog/vendor')
const dryRun = process.argv.includes('--dry-run')

/* ────────────────────────── 极简 tar 读取（够用即止） ────────────────────────── */
/**
 * 解析 tar（ustar + pax + GNU longname）。
 *
 * 为什么自己写：node 没有内置 tar，而 GitHub 的 tarball 里长路径会走 pax 扩展头
 * （`skills/skill-creator/eval-viewer/...` 就可能超 100 字节）。只实现本用例需要的：
 * 普通文件（typeflag '0' / '\0'）与目录（'5'），以及 'x'（pax，下一条用）与 'L'（长名）。
 */
function untar(buf) {
  const out = []
  let off = 0
  let nextPath = null
  let nextSize = null
  const field = (start, len) => {
    const slice = buf.subarray(off + start, off + start + len)
    const end = slice.indexOf(0)
    return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8')
  }
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512)
    if (header.every((b) => b === 0)) break // 结束块
    const name = field(0, 100)
    const size = parseInt(field(124, 12).trim() || '0', 8)
    const typeflag = String.fromCharCode(header[156] ?? 0)
    const prefix = field(345, 155)
    const fullName = nextPath ?? (prefix === '' ? name : `${prefix}/${name}`)
    const bodyStart = off + 512
    const body = buf.subarray(bodyStart, bodyStart + (nextSize ?? size))
    off = bodyStart + Math.ceil((nextSize ?? size) / 512) * 512
    nextPath = null
    nextSize = null
    if (typeflag === 'x' || typeflag === 'g') {
      // pax 扩展头：body 里是 "len key=value\n" 记录；只认 path / size
      const text = body.toString('utf8')
      const pathRec = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text)
      const sizeRec = /(?:^|\n)\d+ size=(\d+)\n/.exec(text)
      if (pathRec) nextPath = pathRec[1]
      if (sizeRec) nextSize = Number(sizeRec[1])
      continue
    }
    if (typeflag === 'L') {
      nextPath = body.toString('utf8').replace(/\0+$/, '')
      continue
    }
    if (typeflag === '5') continue // 目录：由文件路径隐式创建
    if (typeflag !== '0' && typeflag !== '\0') continue // 软链/设备等一律跳过
    out.push({ path: fullName, bytes: Buffer.from(body) })
  }
  return out
}

/* ────────────────────────── GitHub 取数 ────────────────────────── */
async function resolveSha(repo, ref) {
  const url = `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(ref)}`
  const res = await fetch(url, { headers: { accept: 'application/vnd.github+json' } })
  if (!res.ok) throw new Error(`解析 ${repo}@${ref} 失败：HTTP ${res.status}`)
  const body = await res.json()
  const sha = body?.sha
  if (typeof sha !== 'string') throw new Error(`${repo}@${ref} 没拿到 sha`)
  return sha
}

async function downloadTarball(repo, sha) {
  const url = `https://codeload.github.com/${repo}/tar.gz/${sha}`
  const res = await fetch(url, { headers: { accept: 'application/gzip' } })
  if (!res.ok) throw new Error(`下载 ${repo}@${sha} 失败：HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

/* ────────────────────────── 指纹与写入 ────────────────────────── */
/**
 * 递归列文件（**相对 `base` 的路径**，统一 `/` 分隔）。
 *
 * ⚠️ `base` 必须一路传下去：第一版在递归里用 `relative(dir, full)`，于是嵌套文件被
 *    列成 `__init__.py`（只剩文件名）——`contentDigest` 随后拿这个错误路径去读，
 *    ENOENT 报在"根目录的 `__init__.py` 不存在"，看起来像写坏了，其实是列错了。
 */
async function listFiles(dir, base = dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)))
    else if (entry.isFile()) out.push(relative(base, full).split('\\').join('/'))
  }
  return out.sort()
}

/**
 * 内容指纹：所有文件按"路径 + 字节"滚一遍 sha256。
 *
 * 为什么需要：`UPSTREAM.md` 的 sha 说的是"上游那个 commit"，看不出**仓库里这份**有没有被
 * 人顺手改过、或同步时漏了文件。`tests/vendor-sync.test.ts` 拿这个指纹盯住字节。
 */
async function contentDigest(dir) {
  const hash = createHash('sha256')
  // ⚠️ `UPSTREAM.md` 由我们自己写、且要**装进**指纹之前就不存在 ⇒ 一律排除，
  //    指纹只覆盖"上游内容"。测试那边同一条口径。
  for (const rel of (await listFiles(dir)).filter((r) => r !== 'UPSTREAM.md')) {
    hash.update(rel)
    hash.update('\0')
    try {
      hash.update(await readFile(join(dir, rel)))
    } catch (err) {
      console.error('读不到：', JSON.stringify({ dir, rel }), err instanceof Error ? err.message : err)
      throw err
    }
    hash.update('\0')
  }
  return hash.digest('hex')
}

/* ────────────────────────── 主流程 ────────────────────────── */
async function vendorOne(item) {
  const repo = item.repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '')
  console.log(`\n=== ${item.name} ← ${repo}@${item.ref}${item.subdir === '' ? '' : `:${item.subdir}`}`)
  const sha = await resolveSha(repo, item.ref)
  console.log(`  commit ${sha}`)
  if (dryRun) {
    console.log('  (dry-run) 会下载 tarball 并写入', relative(ROOT, join(OUT, item.name)))
    return null
  }
  const tar = untar(gunzipSync(await downloadTarball(repo, sha)))
  const top = tar[0]?.path.split('/')[0] ?? ''
  const wanted = (path) => {
    const rel = path.replace(new RegExp(`^${top.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '')
    if (item.subdir === '') return { rel, out: true }
    if (!rel.startsWith(`${item.subdir}/`)) return { rel: '', out: false }
    return { rel: rel.slice(item.subdir.length + 1), out: true }
  }

  const target = join(OUT, item.name)
  await rm(target, { recursive: true, force: true })
  const skippedDirs = new Set()
  let written = 0
  for (const entry of tar) {
    const { rel, out } = wanted(entry.path)
    if (!out || rel === '') continue
    const topDir = rel.split('/')[0]
    if (item.skip.includes(topDir)) {
      skippedDirs.add(topDir)
      continue
    }
    const dest = join(target, rel)
    try {
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, entry.bytes)
    } catch (err) {
      console.error('写入失败：', JSON.stringify({ rel, dest }), err instanceof Error ? err.message : err)
      throw err
    }
    written += 1
  }

  /*
   * 许可原文必须随内容一起（D278 的硬规矩）。但**子目录里没有 LICENSE** 是个常见形状：
   * 上游只在**仓库根**放一份（`mattpocock/skills` 就是这样——`skills/productivity/grilling/`
   * 里只有 SKILL.md）。那种情况把根上的 `LICENSE*` 取下来放进 vendored 目录，
   * 并在 `UPSTREAM.md` 里写明"许可原文取自仓库根"（不伪造、不改写）。
   *
   * 连根上都没有 ⇒ 仍然拒发（没有许可原文就不该分发别人的内容）。
   */
  let licenseFile = (await readdir(target)).find((n) => /^LICEN[SC]E/i.test(n))
  let licenseFromRoot = ''
  if (!licenseFile) {
    const rootLicense = tar.find((entry) => {
      const rel = entry.path.replace(new RegExp(`^${top.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '')
      return /^LICEN[SC]E/i.test(rel) && !rel.includes('/')
    })
    if (rootLicense === undefined) {
      throw new Error(`${item.name}：vendor 进来的内容里没有 LICENSE，仓库根也没有 —— 不能这么发布`)
    }
    licenseFile = 'LICENSE'
    licenseFromRoot = `（取自**仓库根**的 \`${rootLicense.path.split('/').pop()}\`——该子目录里没有单独一份）`
    await writeFile(join(target, licenseFile), rootLicense.bytes)
  }

  const files = await listFiles(target)

  const digest = await contentDigest(target)
  const upstream = [
    `# 上游来源（${item.name}）`,
    '',
    '> 这份内容**不是我们写的**：它按 pin 从上游原样 vendor 进来（D278）。',
    '> 改它没有意义（下次同步会被覆盖）；要改行为请改**我们的**资料/代码，或与上游提。',
    '',
    `- 上游：${item.repo}`,
    `- 分支 / 标签：${item.ref}`,
    `- **commit**：\`${sha}\``,
    `- 取的是：${item.subdir === '' ? '仓库根' : `\`${item.subdir}/\``}`,
    `- 许可：${item.license}（原文见 \`${licenseFile}\`）${licenseFromRoot}`,
    ...(skippedDirs.size === 0
      ? []
      : [
          `- 未 vendor 的目录：${[...skippedDirs].sort().map((d) => `\`${d}/\``).join('、')}` +
            '（CI / 文档站素材 / 上游自己的测试，与本平台无关）',
        ]),
    `- 文件数：${files.length}`,
    `- **内容指纹（sha256）**：\`${digest}\``,
    '',
    '同步命令：`pnpm run sync:vendor`（改 `tools/vendor/pins.json` 的 `ref` 就是升版本）。',
    '',
  ].join('\n')
  await writeFile(join(target, 'UPSTREAM.md'), upstream, 'utf8')

  console.log(
    `  写入 ${written} 个文件${skippedDirs.size > 0 ? `（跳过 ${[...skippedDirs].sort().join('、')}）` : ''} · 指纹 ${digest.slice(0, 12)}…`,
  )
  return { name: item.name, sha, digest, files: files.length }
}

async function main() {
  const pins = JSON.parse(await readFile(PINS, 'utf8'))
  await mkdir(OUT, { recursive: true })
  const done = []
  for (const item of pins.items) {
    const one = await vendorOne(item)
    if (one) done.push(one)
  }
  if (dryRun) return
  await writeFile(
    join(OUT, 'README.md'),
    [
      '# vendored 的第三方技能（内置智能体用）',
      '',
      '> 目录里的内容**是别人的**（按 pin 原样 vendor，D278）；我们的东西不在这里。',
      '> 每个子目录有一份 `UPSTREAM.md`：上游 url、commit、许可、跳过项、内容指纹。',
      '> 升版本：改 `tools/vendor/pins.json` 的 `ref` → `pnpm run sync:vendor` → 提交。',
      '',
      ...done.map((d) => `- \`${d.name}/\` —— ${d.files} 个文件，commit \`${d.sha.slice(0, 10)}\``),
      '',
    ].join('\n'),
    'utf8',
  )
  console.log('\n完成：', done.map((d) => `${d.name}@${d.sha.slice(0, 10)}`).join('、'))
}

main().catch((err) => {
  console.error('同步失败：', err instanceof Error ? err.message : err)
  process.exitCode = 1
})
