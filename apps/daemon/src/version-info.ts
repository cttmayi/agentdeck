/**
 * **这一版软件是什么版本**（D497）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要一个独立的模块
 * ══════════════════════════════════════════════════════════════════
 *
 * 在 D497 之前，本仓库**没有产品版本号**：18 个 `package.json` 全是 `0.0.0`，
 * git 上一个 tag 都没有。关于页那块「版本与构建」里的两个值回答的是别的问题
 * （`接口协议 v1` = 协议版本；`index-xxxx.js` = 前端构建产物名，用来判断"你刷新
 * 过没有"）——"这一版 agentdeck 是几点几"这个问题**无从回答**。
 *
 * 现在：**唯一来源 = 根 `package.json` 的 `version`**（由 `pnpm run release` 维护，
 * 它同时写 CHANGELOG 并打 tag）。这里只负责把两件事读出来给界面：
 *
 *   · `version` —— 版本号（语义化）；
 *   · `commit`  —— 当前检出的提交（前 7 位）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么 `commit` 是读文件而不是起 `git`
 * ══════════════════════════════════════════════════════════════════
 *
 * 起子进程在这里有三个代价：① daemon 可能装在**没有 git 的机器**上（整包分发），
 * 那时每次请求都要等一次失败的 `spawn`；② 并发请求会各起一个进程；③ 平台差异
 * （Windows 上 `git` 不一定在 PATH）。而 `.git/HEAD` 只是**几个字节的文本**——
 * 读它就是纯 IO，读不到就如实回 `null`。
 *
 * 所以这里实现的是"能读就读"（loose ref / packed-refs / 分离头指针三种形状），
 * **读不到就 null**。界面那边据此决定那一截显示不显示——而不是显示"未知"，
 * 因为在一次发行版里"没有提交号"是正常的，不是缺陷。
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isAbsolutePathInput, normalizePathInput } from './path-input.ts'
import { repoFile } from './repo-root.ts'

/** 显示出来的提交号长度（与 `git log --oneline` 的默认短号一致）。 */
const SHORT = 7

export interface VersionInfo {
  /** 语义化版本（读不到 = `null`，例如被拷出去部署而 package.json 不在预期位置） */
  version: string | null
  /** 当前检出的提交（前 7 位；不是 git 检出 / 读不到 = `null`） */
  commit: string | null
}

/**
 * `.git/HEAD` 的内容 → 提交号。
 *
 * 三种形状都要认（都是真实仓库里会出现的）：
 *   · `ref: refs/heads/main` + `.git/refs/heads/main` 里一行 sha（**loose ref**，刚提交过）；
 *   · `ref: refs/heads/main` + 只在 `.git/packed-refs` 里（**打过包**，`git gc` 之后常见）；
 *   · 直接是一行 sha（**分离头指针**，`git checkout <sha>` / CI 里常见）。
 *
 * 纯函数（有测试）：只回答"这串文字说的是哪个 ref / 哪个 sha"。
 */
export function parseHead(head: string): { ref: string | null; sha: string | null } {
  const text = head.trim()
  const ref = /^ref:\s*(\S+)$/.exec(text)?.[1] ?? null
  if (ref !== null) return { ref, sha: null }
  return { ref: null, sha: /^[0-9a-f]{7,40}$/i.test(text) ? text : null }
}

/** `packed-refs` 里找某个 ref 的 sha（纯函数：一行 `<sha> <ref>`，`#` 与 `^` 开头的是注释/续行）。 */
export function parsePackedRefs(text: string, ref: string): string | null {
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || line.startsWith('^') || line.trim() === '') continue
    const [sha, name] = line.trim().split(/\s+/)
    if (name === ref && sha !== undefined) return sha
  }
  return null
}

/**
 * 读当前检出的提交号。
 *
 * @param gitDir `.git` 目录（`worktree` / submodule 的 `.git` 是个文件，由调用方解开）
 */
export async function readGitCommit(gitDir: string): Promise<string | null> {
  const head = await readFile(join(gitDir, 'HEAD'), 'utf8').catch(() => null)
  if (head === null) return null
  const parsed = parseHead(head)
  if (parsed.sha !== null) return parsed.sha.slice(0, SHORT)
  if (parsed.ref === null) return null
  // ① 松散 ref（正常提交后的形态）
  const loose = await readFile(join(gitDir, parsed.ref), 'utf8').catch(() => null)
  if (loose !== null) {
    const sha = loose.trim()
    if (/^[0-9a-f]{7,40}$/i.test(sha)) return sha.slice(0, SHORT)
  }
  // ② `git gc` 之后 ref 会进 packed-refs
  const packed = await readFile(join(gitDir, 'packed-refs'), 'utf8').catch(() => null)
  if (packed !== null) {
    const sha = parsePackedRefs(packed, parsed.ref)
    if (sha !== null) return sha.slice(0, SHORT)
  }
  return null
}

/**
 * `.git` 的位置（目录，或 worktree 那种"`.git` 是个写着 `gitdir: …` 的文件"）。
 * 找不到就是 `null` —— 整包分发时本来就没有 `.git`。
 */
async function gitDirOf(root: string): Promise<string | null> {
  const dotGit = join(root, '.git')
  const st = await stat(dotGit).catch(() => null)
  if (st === null) return null
  // 正常 checkout：`.git` 是个目录
  if (st.isDirectory()) return dotGit
  // worktree / submodule：`.git` 是个写着 `gitdir: <路径>` 的**文件**
  const info = await readFile(dotGit, 'utf8').catch(() => null)
  if (info === null) return null
  const target = /^gitdir:\s*(.+)$/m.exec(info)?.[1]?.trim()
  if (target === undefined) return null
  // 里面写的是相对这个文件的路径（`../.git/worktrees/xxx`）
  const normalized = normalizePathInput(target)
  return isAbsolutePathInput(normalized) ? normalized : join(root, normalized)
}

/** 版本号：根 `package.json`。读不到 / 解析不了都是 `null`（不猜一个假版本）。 */
async function readVersion(): Promise<string | null> {
  try {
    const raw = await readFile(repoFile('package.json'), 'utf8')
    const version = (JSON.parse(raw) as { version?: unknown }).version
    return typeof version === 'string' && version !== '' ? version : null
  } catch {
    return null
  }
}

/**
 * 一次读全（`/api/identity` 每个页面启动调一次）。
 *
 * ⚠️ **不做缓存**：两个 `readFile` 是微秒级的，而缓存会在"发版后不重启 daemon"
 *    那种情形里给出旧版本号——版本号读错比读慢严重得多。
 */
export async function readVersionInfo(): Promise<VersionInfo> {
  const root = repoFile()
  const [version, gitDir] = await Promise.all([readVersion(), gitDirOf(root)])
  const commit = gitDir === null ? null : await readGitCommit(gitDir)
  return { version, commit }
}
