import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { SlashCommand } from '../index.ts'
import { diffKbFiles, filesStillOnDisk, readKbState, scanKbTree, writeKbState } from './state.ts'
import { ensureKbPlatformFiles } from './platform-files.ts'
import {
  renderKbPrompt,
  KB_DEFAULT_EXTENSIONS,
  KB_DIR,
  KB_INDEX_FILE,
  KB_WIKI_DIR,
  type KbPhase,
} from './template.ts'

/**
 * `/kb`——把当前工作目录的资料维护成一份知识库。
 *
 * ══════════════════════════════════════════════════════════════════
 * 只有一条命令、一个参数：文件后缀
 * ══════════════════════════════════════════════════════════════════
 *
 * **没有目录参数**（使用者 2026-12 定）：命令只作用于**当前对话的工作目录**。少一个
 * 参数，就少一类"给错了目录、结果在别处建了库"的事故；要换目录就新建一个对话、把
 * 工作目录指过去（对话的工作目录本来就在建的时候定）。
 *
 * 唯一的参数是**后缀清单**，默认 `md`。它是命令里**必须**能调的东西：一个目录里常常
 * 既有 md、也有 txt/json/csv，全收会把一堆不是知识的文件也读进来（花钱、也冲淡结果），
 * 所以"只看哪些类型"由使用者一句话说清。
 */

/**
 * 解析后缀参数。纯函数，有单测（输入框每发一次就要算一次，而且规则要能被钉住）。
 *
 * 三条规则：
 *   ① 逗号、空格、换行都算分隔符（`/kb md,txt` 与 `/kb .md .txt` 是同一件事）；
 *   ② 前导点可有可无、大小写不分（`.MD` = `md`）——都是"这种文件"的意思；
 *   ③ 只留字母数字：后缀要拼进那段话（以及随后的筛选）里，让它带着 `/`、`..`、引号
 *      之类的字符过去没有任何好处；**清理之后为空的项直接丢掉**。
 *   ④ 尾随点也剔掉（`txt.` 与 `txt` 是同一件事）：句末顺手打个句号太常见了。
 *
 * ⚠️ 全空 ⇒ 返回**空数组**（不是默认值）：空的意思是"这一次没说要看哪些"，怎么解释是
 *   `resolveExtensions` 的事（沿用上一次 / 首次才用 `md`）。把默认值塞在这里，会让
 *   "粘口径"那件事没有立足之地。
 */
export function parseExtensions(args: string): string[] {
  const out: string[] = []
  for (const raw of args.split(/[,\s]+/)) {
    const cleaned = raw
      // 前导点（`.md`）与**尾随点**（`txt.`，句末顺手打的）都只是"这种文件"的意思
      .replace(/^\.+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
    if (cleaned === '' || out.includes(cleaned)) continue
    out.push(cleaned)
  }
  // ⚠️ 这里**不给默认值**：空 = "没说要哪些"，由 `resolveExtensions` 决定（见下）。
  return out
}

/**
 * 这次到底看哪些后缀——**空=沿用上一次**，从来才是默认 `md`。
 *
 * ★ 使用者 2026-12 提的那个场景逼出来的（`/kb txt.` 然后 `/kb ,`）：
 *
 *   · 第一版：空参数 ⇒ 直接回默认 `md`。于是第二次那条命令**静默换了口径**，
 *     后果是双重的——整个 md 树变成"新增 N"，上次那批 txt 变成"删除 M"（页会被
 *     标成过时）。使用者原话「我期待第二次是保持 txt 的」。
 *   · 现在：空参数 ⇒ **沿用 `state.json` 里记着的上一次范围**；只有从来没记录过（第一次
 *     用、或账本被删了）才回默认 `md`。
 *
 * 为什么"粘"是对的：那条命令的语义是"按老规矩再跑一遍"，换口径是**明确的动作**
 * （`/kb md` / `/kb md,txt`），不该由"少打几个字"来表达——打字少从来不是意图表达。
 */
export function resolveExtensions(args: string, prev: readonly string[] | null): string[] {
  const parsed = parseExtensions(args)
  if (parsed.length > 0) return parsed
  if (prev !== null && prev.length > 0) return [...prev]
  return [...KB_DEFAULT_EXTENSIONS]
}

/**
 * 这一次是建库还是更新——**由代码判**（一次 `existsSync`）。
 *
 * ★ 2026-12（使用者："判断 index.md 是否存在，我考虑用代码来做，有些固定行为建议用
 *   代码比较合理"）：这件事是**不变量**、成本近乎零，交给模型则是"每一轮都可能判错
 *   一次"，且要它先判再看两支文案（多读一半用不到的东西）。
 *
 * ⚠️ 判据是 **`index.md`（智能体的账）**，不是 `state.json`（平台的账，见下 `build`）：
 *   "建过库没有"这件事只有写页的那一方说了算；平台手上只有"我上次看到了什么"。
 *
 * ⚠️ 只判"在不在"，**不读它的内容**：内容正确与否（表全不全、指纹格式对不对）仍然由
 *   智能体负责——平台不校验它的产出。
 */
/**
 * ★ D436：这个工作目录里**有没有知识库**——给投递层用（`executor.ts` 把结论交给
 * `firstSentence` 的 `knowledgeBase`）。
 *
 * 判据与 `/kb` 的相位**同一条**（索引文件在不在）：两处各写一份就会出现"命令认为
 * 有库、投递层认为没有"这种自相矛盾的说法。所以这里直接借 `kbPhaseOf`。
 */
export function hasKnowledgeBase(workDir: string): boolean {
  return kbPhaseOf(workDir) === 'update'
}

/** `wiki/` 下有没有知识页（不算索引与日志本身）。 */
function wikiHasPages(kbDir: string): boolean {
  try {
    const entries = readdirSync(join(kbDir, KB_WIKI_DIR), { recursive: true, withFileTypes: true })
    return entries.some((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'index.md' && e.name !== 'log.md')
  } catch {
    return false
  }
}

export function kbPhaseOf(workDir: string): KbPhase {
  const root = workDir.trim()
  if (root === '') return 'build'
  try {
    const kbDir = join(root, KB_DIR)
    if (existsSync(join(kbDir, KB_INDEX_FILE))) return 'update'
    /*
     * ★ 索引没写、但页已经在 ⇒ 也是"有库"（判 `update`，这一轮先把索引补出来）。
     *   两种情形都会这样：**上一轮被打断**（页写了、索引没写），以及**从两索引那一版
     *   迁过来**（那版没有 `wiki/index.md`）。少了这一条，一个 39 页的库会被判成
     *   "没建过"、整库重建——白花钱，且把好页重写一遍。
     */
    return wikiHasPages(kbDir) ? 'update' : 'build'
  } catch {
    // `existsSync` 正常不会抛（没权限也返回 false），但"判相位"这一步绝不许把命令
    // 展开拦下来 ⇒ 兜底按建库
    return 'build'
  }
}

/**
 * 这一次的全部事实：相位 + 口径内文件的指纹 + 三类变化。
 *
 * 抽出来是为了让 `build()` 只负责把事实交给模板（模板是纯字符串拼接）。
 */
export interface KbFacts {
  phase: KbPhase
  extensions: string[]
  files: Record<string, { size: number; fp: string }>
  diff: { added: string[]; changed: string[]; deleted: string[]; outOfScope: string[] }
  skipped: { rel: string; reason: string }[]
  truncated: boolean
}

/**
 * 扫一遍、比一次、把这一次看到的磁盘记进账本。
 *
 * 顺序有讲究：
 *   ① 先判相位（`index.md` 在不在——判据是智能体那份账）；
 *   ② 再扫目录（口径内文件的指纹）；
 *   ③ 更新相位才读 `state.json` 算差集（建库相位不看差集：全部按新增）；
 *   ④ **最后写账本**——写的是"这次看到的磁盘"。所以下面这些步骤一失败，账本就不动，
 *     下一次的差集只会**变大**（多读几份），不会变小（漏读）。
 */
export async function collectKbFacts(workDir: string, args: string): Promise<KbFacts> {
  // ① 先读账本：它不但给差集，还记着"上次看的是哪些后缀"（粘口径要靠它）
  const prev = await readKbState(workDir)
  const extensions = resolveExtensions(args, prev?.extensions ?? null)
  const phase = kbPhaseOf(workDir)
  // ② 再扫目录
  const scan = await scanKbTree(workDir, extensions)
  // ③ 更新相位算差集；建库相位不看差集（全部按新增）
  let diff: { added: string[]; changed: string[]; deleted: string[]; outOfScope: string[] }
  if (phase === 'update') {
    // 账本里"已进库"、这次却没扫到：盘上还在 = 只是不在这次后缀范围里（D442 起基线是 ingested）
    const gone = Object.keys(prev?.ingested ?? {}).filter((rel) => scan.files[rel] === undefined)
    const still = await filesStillOnDisk(workDir, gone)
    diff = diffKbFiles(prev, scan, still)
  } else {
    const added = Object.keys(scan.files).sort()
    diff = { added, changed: [], deleted: [], outOfScope: [] }
  }
  // ④ 最后记账（写的是"这次看到的磁盘"、"这次的口径"与"这次的报告"）
  await writeKbState(workDir, scan, extensions, {
    phase,
    extensions: [...extensions],
    diff,
    skipped: scan.skipped,
    truncated: scan.truncated,
  })
  return {
    phase,
    extensions: [...extensions],
    files: scan.files,
    diff,
    skipped: scan.skipped,
    truncated: scan.truncated,
  }
}

export const kbCommand: SlashCommand = {
  name: 'kb',
  /** 界面上那一行：`/kb [后缀]`——它回答"要不要带参数、带什么"。 */
  usage: '/kb [后缀]',
  async build(args, ctx): Promise<string> {
    /*
     * ★ 除了机械动作，**不判断任何东西**：走目录、算 `sha256` 前 8 位、读写
     *   `.agentdeck/kb/state.json`（见 `state.ts`）。哪些算知识、几份合成一页、这页
     *   写什么，全在智能体那边。
     *
     *   为什么"有没有库""哪些变了"可以归代码，而"怎么合"不归：前者要么是一次 `stat`
     *   （不变量），要么是一遍遍历 + 哈希比对（算术，没有判断余地）；后者是取舍。
     *   界线就是这一句：**算术归代码，取舍归智能体**。
     */
    const facts = await collectKbFacts(ctx.workDir, args)
    /*
     * ★ 再把两个平台文件落进工作目录（说明书 + 自检脚本，见 `platform-files.ts`）：
     *   那段话因此只需要说"事实 + 底线 + 去读说明书"，不用再贴两屏细节。
     *   ⚠️ 写不进去也不拦命令：`guideWritten: false` 会让那段话把说明书全文贴出来兜底。
     */
    const platform = ensureKbPlatformFiles(ctx.workDir)
    return renderKbPrompt({ ...facts, guideWritten: platform.ok })
  },
}
