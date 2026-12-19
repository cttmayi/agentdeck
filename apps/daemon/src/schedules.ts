/**
 * **定时任务**（2026-11，使用者立项："做一个定时器，定时触发智能体完成任务"）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 本模块只做四件事：类型、存储、模板变量渲染、cron 工具
 * ══════════════════════════════════════════════════════════════════
 *
 * 触发链（到点 → 建 issue → 提交 run → 记录）在 `server.ts` 里实现——
 * 它要调 `submitRunRequest`（server 内部函数，组展开/校验/起进程都在那里），
 * 本模块保持纯逻辑、可单测。
 *
 * 存储是**自己的目录**（`<dataDir>/schedules/<id>/`：`schedule.json` 配置 +
 * `task.md` 任务正文 + `records.jsonl` 触发记录），不进 domain 的 store：
 * 定时任务是 daemon 的"外挂功能"——触发的 run 全部走既有链路（issue/run），
 * 它自己只是"到点的任务生成器"，不值得为此动 protocol/domain/store 协议层
 * （那是另一级回归面）。判据与 D34 同一句：能不动的层就不动。
 * ⚠️ 2026-11（D225）：原来是一个 `schedules.json` 大数组（真机 3 条 / 64 KB），
 * 现在一实体一目录——形状见 `schedules-dirs.ts` 头注释。
 *
 * 触发记录是"这个定时任务干过什么"的索引（保留最近 `MAX_RECORDS` 条），每次触发一条，
 * 点开跳任务页那次 run。它落成 `records.jsonl`（配置与历史分开）。
 */

import { Cron } from 'croner'
import type { RunId, WorkspaceId } from '@agentdeck/protocol'
import {
  legacySchedulesPath,
  listTriggerDirs,
  migrateLegacySchedules,
  removeTriggerDir,
  triggerDirPath,
  triggersRoot,
  writeTriggerDir,
  writeTriggerStateDir,
  writeTriggerWorkDir,
} from './triggers-dirs.ts'

/** 一个触发器由什么产生事件。 */
export type TriggerSource =
  | { kind: 'schedule'; cron: string }
  | {
      kind: 'directory'
      root: string
      include: string[]
      groupBy: 'top-directory' | 'file'
      settleMs: number
      pollMs: number
    }
  | {
      kind: 'webhook'
      eventHeader: string
      deliveryHeader: string
      signatureHeader: string
      secretEnv: string | null
    }
  | {
      kind: 'script'
      command: string
      args: string[]
      cron: string
      timeoutMs: number
      cwd: string | null
    }

export type TriggerSourceKind = TriggerSource['kind']
export type TriggerBusyPolicy = 'skip' | 'queue'

/** 目录监听在两次扫描之间保存的稳定观察结果。 */
export interface TriggerDirectoryObservation {
  fingerprint: string
  stableSince: number
}

/** 可写进 runtime/state.json 的来源运行态；它不属于可编辑配置。 */
export interface TriggerRuntimeState {
  directory?: {
    observations: Record<string, TriggerDirectoryObservation>
  }
}

/** 一次触发的记录（"这个定时任务干过什么"的索引，对应任务页里那次 run）。 */
export interface ScheduleRecord {
  /** 触发时刻。 */
  triggeredAt: number
  /** 那次触发的 run（失败/跳过后为 null）。 */
  runId: RunId | null
  /** 那次触发的 issue（点「查看」跳任务页就靠它）。 */
  issueId: string | null
  /** 触发结果：`triggered` 正常发起 / `queued` 等待同线程运行 / `skipped` 忽略 / `ignored` 去重 / `failed` 发起失败。 */
  status: 'triggered' | 'queued' | 'skipped' | 'ignored' | 'failed'
  /** 失败/跳过原因（正常触发为 null）。 */
  note: string | null
  eventId?: string
  eventType?: string
  correlationKey?: string
}

/** 定时任务（到点的任务生成器）。 */
export interface Schedule {
  id: string
  workspaceId: WorkspaceId
  name: string
  enabled: boolean
  /** cron 表达式（croner 语法，5 段）。界面用表单生成，高级模式直接填。 */
  cron: string
  /**
   * 执行者类型。
   *
   * ⚠️ 2026-11（S3）：这里原来是 `'agent' | 'group'`（定时任务可以挂一个智能体组）。
   *   **组退场** ⇒ 新记录只会是 `'agent'`；但**老记录里还写着 `'group'`**，所以类型
   *   保留那个值——读到它时在触发分支里报"组已退场，请改选具体智能体"，而不是
   *   把一条跑不起来的定时任务静默跳过。
   *
   * ★★ D384：加了 `'workflow'`——**定时任务可以直接触发一条编排**（"每天生成文章"
   *   这种要"写作 → 查重 → 归档"多步的活，一个 agent 干不了）。`executorId` 这时
   *   是编排的 id；触发时建一条任务 + 起一次编排运行（与 `POST /api/workflows/:id/run`
   *   同一个动作，只是任务是由定时任务建的、来源记成 `schedule`）。
   */
  executorType: 'agent' | 'group' | 'workflow'
  executorId: string
  /**
   * 「要做什么」模板（第一行当标题，与「新建任务」同一个框同一套规则）。
   * 支持触发上下文变量：{{date}} {{time}} {{weekday}} {{count}} {{runId}} {{lastRunId}}。
   */
  taskText: string
  /** 可选：延续同一个任务时使用的正文模板；省略时沿用 `taskText`。 */
  continueTaskText?: string | null
  /** 固定工作目录；null = 尚未分配，首次触发时自动分配并写回。 */
  workDir: string | null
  /**
   * 启动方式：
   *   'fresh'  = 每次触发新建任务
   *   'resume' = 复用同一任务线程，并续上上一次会话
   * 工作目录独立于这里，首次分配后始终固定。
   */
  resumeMode: 'fresh' | 'resume'
  createdAt: number
  updatedAt: number
  /** 累计触发次数（{{count}} 用它 +1）。 */
  triggerCount: number
  /** 上次触发的 runId（{{lastRunId}} 用它；首次为 null ⇒ 渲染成空）。 */
  lastRunId: RunId | null
  lastTriggerAt: number | null
  /** 触发记录（最近 MAX_RECORDS 条，新的在前）。 */
  records: ScheduleRecord[]
  /**
   * 事件来源。旧数据没有该字段时按 `{ kind: 'schedule', cron }` 解释；
   * 新建数据总会写明确的值。
   */
  source?: TriggerSource
  /** 用来从事件上下文计算线程关联键的模板。 */
  correlationKey?: string
  /** 新任务标题模板；省略时沿用“触发器名 - 次数”。 */
  titleTemplate?: string | null
  /** 同一线程已有运行时的处理方式；定时任务默认 skip，其余来源默认 queue。 */
  whenBusy?: TriggerBusyPolicy
  /** runtime/state.json 的来源游标（不写进 trigger.json）。 */
  runtimeState?: TriggerRuntimeState
}

/** 触发记录保留条数（无限增长会拖垮启动读盘）。 */
export const MAX_RECORDS = 50

/*
 * 读写的**门面**：server 只认这几个名字，形状全在 `triggers-dirs.ts`。
 *
 * 为什么读要返回 `{ schedules, errors }`：旧实现是 `catch { return [] }`——
 * 文件坏了就表现为"一条定时任务都没有"，而**定时任务没了 = 到点什么都不再发生**，
 * 这是最坏的一种静默（不是"少显示一行"，是"该做的事不再做"）。
 */

/** 读全部定时任务（顺带把老的 `schedules.json` 迁成目录，幂等）。 */
export async function loadSchedules(dataDir: string): Promise<{
  schedules: Schedule[]
  errors: string[]
  migrated: { migrated: number; skipped: number; errors: string[] } | null
}> {
  const migrated = await migrateLegacySchedules(dataDir)
  const { schedules, errors } = await listTriggerDirs(dataDir)
  return { schedules, errors, migrated }
}

/** 写**一条**触发器的完整目录（配置 + 正文 + 运行态，几份都原子写）。 */
export async function saveSchedule(dataDir: string, schedule: Schedule): Promise<void> {
  await writeTriggerDir(dataDir, schedule)
}

/**
 * 只写运行态与触发记录。触发链只应调用它，不能把内存中的旧配置整份写回——
 * 否则使用者或 AI 在磁盘上改过的配置和模板会被下一次触发覆盖。
 */
export async function saveScheduleRuntime(dataDir: string, schedule: Schedule): Promise<void> {
  await writeTriggerStateDir(dataDir, schedule)
}

/** 只把首次自动分配得到的工作目录写回配置，不触碰任务模板与运行态。 */
export async function saveScheduleWorkDir(
  dataDir: string,
  id: string,
  workDir: string,
  updatedAt: number,
): Promise<void> {
  await writeTriggerWorkDir(dataDir, id, workDir, updatedAt)
}

/** 删一条触发器 = 删它自己的目录（配置 / 正文 / 运行态一起走）。 */
export async function removeSchedule(dataDir: string, id: string): Promise<void> {
  await removeTriggerDir(dataDir, id)
}

/** 落盘路径（给启动日志与测试用；别在别处自己拼路径）。 */
export { legacySchedulesPath, triggersRoot, triggerDirPath }
export { readTriggerBinding, writeTriggerBinding } from './triggers-dirs.ts'

// ══════════════════════════════════════════════════════════════════
// 模板变量（触发时快照）
// ══════════════════════════════════════════════════════════════════
//
// 与 D33 的第一句话变量（{{prompt}}/{{skills}} 等）互不干扰：那套是平台组装
// 身份/技能时的注入；这套是**任务文本里的触发上下文**，每次到点由 daemon 算好
// 填入。判据沿用 D33：**变量只给内容、不给标题**；**缺值替换成空、不报错**
// （首次触发没有"上次"很正常，报错会让模板没法跑）。

export interface ScheduleVars {
  /** 触发日期 YYYY-MM-DD（本地时区）。 */
  date: string
  /** 触发时刻 HH:MM。 */
  time: string
  /** 星期几（周一…周日）。 */
  weekday: string
  /** 第几次触发（含本次）。 */
  count: number
  /** 本次 run 的 id。 */
  runId: string
  /** 上次触发的 runId（首次为 null）。 */
  lastRunId: string | null
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

/** 触发时刻的变量快照。 */
export function scheduleVarsFor(
  now: number,
  count: number,
  runId: string,
  lastRunId: string | null,
): ScheduleVars {
  const d = new Date(now)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    weekday: WEEKDAYS[d.getDay()]!,
    count,
    runId,
    lastRunId,
  }
}

/**
 * 渲染任务文本模板。不认识的 `{{xxx}}` **保留原样**（不是报错也不是删掉——
 * 模板作者拼错了变量，静默删掉会把"引用"悄悄变成"没有"，留着他还能看见）。
 */
export function renderScheduleTask(template: string, vars: ScheduleVars): string {
  return template
    .replace(/\{\{date\}\}/g, vars.date)
    .replace(/\{\{time\}\}/g, vars.time)
    .replace(/\{\{weekday\}\}/g, vars.weekday)
    .replace(/\{\{count\}\}/g, String(vars.count))
    .replace(/\{\{runId\}\}/g, vars.runId)
    .replace(/\{\{lastRunId\}\}/g, vars.lastRunId ?? '')
}

// ══════════════════════════════════════════════════════════════════
// cron 工具（croner）
// ══════════════════════════════════════════════════════════════════

/** 校验 cron 表达式：合法返回 null，非法返回一句人话错误。 */
export function validateCron(expr: string): string | null {
  const trimmed = expr.trim()
  if (trimmed === '') return 'cron 不能为空'
  try {
    new Cron(trimmed)
    return null
  } catch (err) {
    return `cron 表达式不合法：${String(err instanceof Error ? err.message : err).split('\n')[0]}`
  }
}

/** 下一次触发时刻（epoch ms）；表达式非法返回 null。 */
export function nextRunAt(expr: string, from: Date = new Date()): number | null {
  try {
    return new Cron(expr).nextRun(from)?.getTime() ?? null
  } catch {
    return null
  }
}

/**
 * cron → 人类可读描述（列表/详情显示）。
 *
 * ⚠️ 只懂**表单生成的几种**（每天/每周/每月/每 N 分钟——见前端表单的生成规则），
 * 其它表达式（高级模式手填的）显示原文——"看不懂的就不假装看懂"。
 */
export function describeCron(expr: string): string {
  const e = expr.trim()
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(e)
  if (daily) return `每天 ${pad2(daily[2]!)}:${pad2(daily[1]!)}`
  const weekly = /^(\d{1,2}) (\d{1,2}) \* \* (1-5|[0-7](?:,[0-7])*)$/.exec(e)
  if (weekly) {
    // 「工作日」= 区间 `1-5`（2026-11 v8 定型：表单里工作日快捷的唯一 cron 形态）
    if (weekly[3]! === '1-5') return `工作日（周一至周五）${pad2(weekly[2]!)}:${pad2(weekly[1]!)}`
    const names = weekly[3]!.split(',').map((n) => weekdayName(Number(n)))
    return `每周 ${names.join('、')} ${pad2(weekly[2]!)}:${pad2(weekly[1]!)}`
  }
  const monthly = /^(\d{1,2}) (\d{1,2}) (L|\d{1,2}) \* \*$/.exec(e)
  if (monthly) {
    // `L` = 每月最后一天（croner 原生支持：11 月→30 / 12 月→31 / 2 月→28，实测）
    if (monthly[3]! === 'L') return `每月最后一天 ${pad2(monthly[2]!)}:${pad2(monthly[1]!)}`
    return `每月 ${Number(monthly[3]!)} 日 ${pad2(monthly[2]!)}:${pad2(monthly[1]!)}`
  }
  const everyMin = /^\*\/(\d{1,3}) \* \* \* \*$/.exec(e)
  if (everyMin) return `每 ${everyMin[1]!} 分钟`
  const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(e)
  if (hourly) return `每小时 ${pad2(hourly[1]!)} 分`
  return e
}

function pad2(n: string): string {
  return n.padStart(2, '0')
}

function weekdayName(n: number): string {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][((n % 7) + 7) % 7] ?? String(n)
}
