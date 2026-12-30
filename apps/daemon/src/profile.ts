/**
 * **频道（profile）**：让"开发版"和"安装版"默认不抢同一套落点（D540）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要它
 * ══════════════════════════════════════════════════════════════════
 *
 * 共用落点时会发生什么（查过代码，不是猜的）：
 *   · **数据目录**：第二个 daemon 会被 `lock` 挡在门外（`LockHeldError`，明确说 pid）——安全；
 *   · **端口**：第二个绑不上，大声报错——安全；
 *   · **工作区根**：串行锁是**进程内**的 ⇒ 跨进程不串行，两个 daemon 可能同时往同一个
 *     聊天/任务目录里跑 agent——**真冲突**；
 *   · **技能根 / 提炼根**：两边都往里写、都清理注入的技能——**真冲突**；
 *   · **版本方向**：`migrations.json` 是单向的 ⇒ dev 版升过结构的库，装的老版本再去读是
 *     未定义行为。
 *
 * 所以给一个**单一开关**：`--profile <名字>`（或 `AGENTDECK_PROFILE`）。给了一次推出
 * 数据目录 / 工作区 / 技能根 / 提炼根 / 语音根 / 端口，而不是让人记五个旗标。
 *
 * ══════════════════════════════════════════════════════════════════
 * 两条刻意的设计选择
 * ══════════════════════════════════════════════════════════════════
 *
 * ① **`default` 频道的落点与以前逐字相同**（`~/.agentdeck/data`、`~/agentdeck-workspace`、
 *    `~/.agentdeck/skills`…）。使用者选的是"开发版不自动切"（D540 的 A 案）：改默认路径会让
 *    现有数据"看起来消失了"——那种惊吓比多记一条 `pnpm run daemon:dev` 更糟。
 * ② **profile 是"旗标级"的**：它压过 `settings.json`（那份文件里也放 dataDir/workRoot…）。
 *    否则设置文件里写死一个 `dataDir`，`--profile dev` 就**静默失效**——正是本仓库最烦的
 *    那种"看起来生效了"。
 */

import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 频道里那套落点（纯函数算出来的结果）。 */
export interface ProfilePaths {
  profile: string
  dataDir: string
  workRoot: string
  skillsRoot: string
  skillsMineRoot: string
  asrRoot: string
  settingsPath: string
  port: number
}

/** 默认频道的名字（不切换 = 老行为）。 */
export const DEFAULT_PROFILE = 'default'

/**
 * 已知频道的端口表（纯函数，有测试）。
 *
 * 端口**固定**是既有决定（随机端口意味着"重启后地址变了"，而地址会进书签与配置），
 * 所以这里按频道给固定值。`dev` 用 4519——与 `remote` 的 4518 都不撞。
 * 其它名字（使用者自造）按名字算一个稳定端口：**同一名字永远同一个端口**，
 * 撞上了 daemon 会大声失败（端口占用），不会静默换一个。
 */
export const PROFILE_PORTS: Readonly<Record<string, number>> = {
  default: 4517,
  remote: 4518,
  dev: 4519,
}

/** 自造频道的端口区间起点（4520…4619）。 */
const CUSTOM_PORT_BASE = 4520
const CUSTOM_PORT_SPAN = 100

/** 频道名合法（不能带路径分隔符——它要进目录名）。 */
export function isValidProfileName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)
}

/** 这个频道的端口（纯函数，有测试）。 */
export function profilePort(profile: string): number {
  const known = PROFILE_PORTS[profile]
  if (known !== undefined) return known
  let hash = 0
  for (const ch of profile) hash = (hash * 31 + ch.codePointAt(0)!) % 100000
  return CUSTOM_PORT_BASE + (hash % CUSTOM_PORT_SPAN)
}

/**
 * 一个频道的全部落点（纯函数，有测试）。
 *
 * `default` 逐字保留老路径：这一条是"不惊动现有数据"的唯一保证，别顺手统一命名。
 */
export function profilePaths(profile: string, home = homedir()): ProfilePaths {
  const port = profilePort(profile)
  if (profile === DEFAULT_PROFILE) {
    return {
      profile,
      dataDir: join(home, '.agentdeck', 'data'),
      workRoot: join(home, 'agentdeck-workspace'),
      skillsRoot: join(home, '.agentdeck', 'skills'),
      skillsMineRoot: join(home, '.agentdeck', 'skills-mine'),
      asrRoot: join(home, '.agentdeck', 'asr'),
      settingsPath: join(home, '.agentdeck', 'settings.json'),
      port,
    }
  }
  const base = join(home, '.agentdeck', profile)
  return {
    profile,
    dataDir: join(base, 'data'),
    // 工作区不藏起来（它是使用者要 `cd` 进去的东西），所以与 default 平级、带后缀
    workRoot: join(home, `agentdeck-workspace-${profile}`),
    skillsRoot: join(base, 'skills'),
    skillsMineRoot: join(base, 'skills-mine'),
    asrRoot: join(base, 'asr'),
    settingsPath:
      profile === 'remote'
        ? join(base, 'settings.json')
        : join(home, '.agentdeck', 'settings.json'),
    port,
  }
}

/** 数据目录里的频道标记（`<dataDir>/channel.json`）。 */
export const CHANNEL_FILE = 'channel.json'

export interface ChannelRecord {
  profile: string
  /** 写这份标记的版本（用于"旧版本读新库"的警告）。 */
  version: string
  /** 第一次建这份数据目录的时间（人看得出"这是哪来的"）。 */
  createdAt: number
}

/** 读频道标记；没有 / 坏了都返回 null（**不是错误**：老数据目录没有这个文件）。 */
export function readChannel(dataDir: string): ChannelRecord | null {
  try {
    const raw = fs.readFileSync(join(dataDir, CHANNEL_FILE), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object') return null
    const obj = parsed as Record<string, unknown>
    const profile = typeof obj['profile'] === 'string' ? obj['profile'] : ''
    const version = typeof obj['version'] === 'string' ? obj['version'] : ''
    const createdAt = typeof obj['createdAt'] === 'number' ? obj['createdAt'] : 0
    if (profile === '') return null
    return { profile, version, createdAt }
  } catch {
    return null
  }
}

/** 写频道标记（第一次进这个数据目录时；已有就只更新版本，不改 createdAt）。 */
export function writeChannel(dataDir: string, profile: string, version: string, now = Date.now()): void {
  const existing = readChannel(dataDir)
  const record: ChannelRecord = {
    profile: existing?.profile ?? profile,
    version,
    createdAt: existing?.createdAt ?? now,
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(join(dataDir, CHANNEL_FILE), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  } catch {
    // 写不进去不影响启动（标记是提示用的，不是判据）
  }
}

export type ChannelVerdict =
  | { kind: 'ok'; record: ChannelRecord | null }
  | { kind: 'warn'; message: string }
  | { kind: 'refuse'; message: string }

/**
 * 判断"这个数据目录能不能被当前频道用"。
 *
 * 三条规则（`explicitDataDir` = 使用者是不是**显式**给了 `--data-dir`）：
 *   1. **没有标记**（老目录）⇒ ok，随后会补写；
 *   2. **频道不符**：自动派生时 **拒绝**（这多半是配错了 profile / 忘了换手指到的错目录，
 *      而共用同一个库会让两个版本互相踩迁移）；显式 `--data-dir` 时只**警告**——
 *      那是使用者拿着手指过去，他有权这么干；
 *   3. **库里记的版本比当前新** ⇒ 警告（迁移不可逆：旧版本读新库可能出错）。
 */
export function checkChannel(input: {
  record: ChannelRecord | null
  profile: string
  version: string
  explicitDataDir: boolean
}): ChannelVerdict {
  const { record, profile, version, explicitDataDir } = input
  if (record === null) return { kind: 'ok', record: null }
  if (record.profile !== profile) {
    const message =
      `这个数据目录属于频道「${record.profile}」，当前是「${profile}」。` +
      (explicitDataDir
        ? '（--data-dir 是显式给的，按你的意思继续——但两个版本共用同一个库，迁移是单向的，注意方向。）'
        : `自动派生时不允许混用：换一个数据目录（--data-dir），或用 --profile ${record.profile}。`)
    return explicitDataDir ? { kind: 'warn', message } : { kind: 'refuse', message }
  }
  if (record.version !== '' && record.version !== version && isNewer(record.version, version)) {
    return {
      kind: 'warn',
      message:
        `数据目录由更新的版本（${record.version}）写过，当前是 ${version}：` +
        '迁移不可逆，旧版本读新库可能出错。要回到旧版本请先备份这个数据目录。',
    }
  }
  return { kind: 'ok', record }
}

/** 语义化版本比较（只看数字段；解析不了就当"不比当前新"）。 */
function isNewer(a: string, b: string): boolean {
  const pa = /^(\d+)\.(\d+)\.(\d+)/.exec(a)
  const pb = /^(\d+)\.(\d+)\.(\d+)/.exec(b)
  if (pa === null || pb === null) return false
  for (let i = 1; i <= 3; i += 1) {
    const x = Number(pa[i])
    const y = Number(pb[i])
    if (x !== y) return x > y
  }
  return false
}
