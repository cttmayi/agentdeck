import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * `~/.agentdeck/settings.json` —— 这台机器的**配置**（D462）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么要一个文件
 * ══════════════════════════════════════════════════════════════════
 *
 * 使用者：「本应用有没有 Settings 文件，我想把源配置到这个文件」。
 *
 * 在此之前"源与路径"只有两条路可配：**命令行旗标**（换个终端就没了，写进快捷方式
 * 又很难改）和**工作区设置**（那是"这个工作区怎么干活"，不是"这台机器去哪拿东西"）。
 * 于是每次改数据目录 / 清单地址 / token 都要回去翻启动命令。
 *
 * ══════════════════════════════════════════════════════════════════
 * 只收这七项——以及为什么不多收
 * ══════════════════════════════════════════════════════════════════
 *
 * 收进来的判据是两条：**每台机器一份**、**没有界面入口**。
 *   · 有界面入口的（运行时默认值、本机技能目录、GitHub 加速器、模板…）**不进**——
 *     两处都能改就会有两处判据，迟早出现"这里改了那里没变"；
 *   · 按工作区不同的（智能体、模板、`platformSlots`）也不进——它们在 `workspaces.json`；
 *   · UI 偏好（主题、语言、面板宽度）更不进——那是浏览器的 `localStorage`。
 *
 * 优先级写死在一处（`apps/daemon/src/cli.ts`）：**旗标 > 环境变量 > 这个文件 > 内置默认**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 读失败的态度
 * ══════════════════════════════════════════════════════════════════
 *
 *   · 文件**不存在** ⇒ 一切走默认（这是常态：大多数人不写这个文件）；
 *   · JSON 坏 / 类型不对 ⇒ **抛**，启动直接失败并说清是哪一行哪个键——
 *     "我配了却没生效" 比 "启动失败" 难查得多；
 *   · 出现**不认识的键** ⇒ 只警告、不失败（可能是新版本写的、也可能是拼错；
 *     两种都该让人看见，但都不该拦住启动）。
 */

/** 缺省位置：`~/.agentdeck/settings.json`（与 `data/` 平级，不随 `--data-dir` 跑）。 */
export const DEFAULT_SETTINGS_FILE = join(homedir(), '.agentdeck', 'settings.json')

const SettingsFile = z.object({
  /** 安装页「从目录安装」里本地清单的地址（url 或本地路径）。缺省 = 本仓库的 GitHub raw。 */
  skillsCatalogUrl: z.string().min(1).optional(),
  /** 调 GitHub 用的 token（私有仓库 / 免限流）。缺省 = `AGENTDECK_GITHUB_TOKEN`。 */
  githubToken: z.string().min(1).optional(),
  /** 语音模型的下载基址。 */
  asrModelBase: z.string().min(1).optional(),
  /** 数据目录（`--data-dir`）。 */
  dataDir: z.string().min(1).optional(),
  /** 工作目录根（`--work-root`）。 */
  workRoot: z.string().min(1).optional(),
  /** 技能库根（`--skills-root`）。 */
  skillsRoot: z.string().min(1).optional(),
  /** 自己提炼的技能根（`--skills-mine-root`）。 */
  skillsMineRoot: z.string().min(1).optional(),
})

export type AppSettings = z.infer<typeof SettingsFile>

/** 这个文件里允许出现的键（错误信息与"不认识的键"警告都用它）。 */
export const SETTINGS_KEYS = Object.keys(SettingsFile.shape) as (keyof AppSettings)[]

/**
 * 读一份设置文件。
 *
 * @param path 文件路径（探针与测试指到临时目录，**绝不读使用者的真实文件**）
 * @param warn 不认识的键走这里（启动日志），不当成错误
 */
export function readSettingsFile(
  path: string = DEFAULT_SETTINGS_FILE,
  warn: (message: string) => void = () => {},
): AppSettings {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (err) {
    // 不存在 = 没配（最常见的一种，不是错误）；其它读失败（权限等）要说出来
    const code = (err as { code?: string }).code
    if (code === 'ENOENT') return {}
    throw new Error(`设置文件读不了（${path}）：${err instanceof Error ? err.message : String(err)}`)
  }

  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    throw new Error(
      `设置文件不是合法 JSON（${path}）：${err instanceof Error ? err.message : String(err)}`,
    )
  }

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`设置文件顶层必须是一个对象（${path}）`)
  }

  // 不认识的键：警告但继续（可能是更新的版本写的，也可能只是拼错）
  for (const key of Object.keys(raw)) {
    if (!SETTINGS_KEYS.includes(key as keyof AppSettings)) {
      warn(`设置文件里有一个不认识的键「${key}」（${path}）——它不会被使用。可用的键：${SETTINGS_KEYS.join(' / ')}`)
    }
  }

  const parsed = SettingsFile.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.map(String).join('.') || '(根)'}：${i.message}`)
    throw new Error(`设置文件格式不对（${path}）：${issues.join('；')}`)
  }
  return parsed.data
}
