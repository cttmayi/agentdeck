/**
 * 平台管理者生成的触发器候选。
 *
 * 一个候选就是一个目录：`<工作目录>/trigger-draft/<名字>/trigger.json`。
 * 这里只读、校验和规范化为草稿；真正入库仍由 daemon 的触发器创建路径完成。
 * 草稿永远不携带 id、时间戳、运行记录，也永远不能启用——采纳后固定为停用状态。
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type {
  Schedule,
  ScheduleWorkDirMode,
  TriggerBusyPolicy,
  TriggerSource,
} from './schedules.ts'
import { describeTriggerSource, defaultTriggerPolicyForSource, parseTriggerSource } from './trigger-source-definitions.ts'
import { isScheduleWorkDirMode, normalizeTriggerTaskTemplate } from './trigger-model.ts'

export const TRIGGER_DRAFT_DIR = 'trigger-draft'

export interface TriggerCandidateProblem {
  level: 'error' | 'warn'
  message: string
}

export interface TriggerDraft {
  name: string
  source: TriggerSource
  executorType: 'agent' | 'workflow'
  executorId: string
  taskText: string
  continueTaskText: string | null
  workDirMode: ScheduleWorkDirMode
  workDir: string | null
  resumeMode: Schedule['resumeMode']
  correlationKey: string
  whenBusy: TriggerBusyPolicy
  titleTemplate: string | null
}

export interface TriggerExecutorTarget {
  name: string
  dispatchable: boolean
}

export type TriggerExecutorLookup = (
  type: 'agent' | 'workflow',
  id: string,
) => Promise<TriggerExecutorTarget | null>

export interface TriggerCandidate {
  dir: string
  absDir: string
  name: string
  summary: string
  sourceKind: TriggerSource['kind'] | null
  executorType: 'agent' | 'workflow' | null
  executorId: string
  executorName: string
  workDirMode: ScheduleWorkDirMode
  workDir: string | null
  resumeMode: Schedule['resumeMode']
  whenBusy: TriggerBusyPolicy
  enabled: false
  problems: TriggerCandidateProblem[]
  /** 仅供服务端采纳使用，返回给界面前由 `triggerCandidateView()` 去掉。 */
  draft: TriggerDraft | null
}

export type TriggerCandidateView = Omit<TriggerCandidate, 'draft'>

const SECRET_ENV_NAME = /^[A-Z_][A-Z0-9_]*$/

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isCandidateDirectoryName(value: string): boolean {
  return (
    value !== '' &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('\0') &&
    basename(value) === value
  )
}

function optionalTemplate(
  raw: unknown,
  field: string,
  problems: TriggerCandidateProblem[],
): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') {
    problems.push({ level: 'error', message: `${field} 必须是字符串或 null` })
    return null
  }
  const value = raw.trim()
  return value === '' ? null : value
}

/** 一个候选目录里的草稿；读取失败也返回候选，让人能在卡片上看到原因。 */
export async function readTriggerCandidate(
  workDir: string,
  dir: string,
  lookup: TriggerExecutorLookup,
): Promise<TriggerCandidate> {
  const problems: TriggerCandidateProblem[] = []
  if (!isCandidateDirectoryName(dir)) {
    return {
      dir,
      absDir: join(workDir, TRIGGER_DRAFT_DIR),
      name: '',
      summary: '',
      sourceKind: null,
      executorType: null,
      executorId: '',
      executorName: '',
      workDirMode: 'auto',
      workDir: null,
      resumeMode: 'fresh',
      whenBusy: 'queue',
      enabled: false,
      problems: [{ level: 'error', message: '触发器候选目录名无效' }],
      draft: null,
    }
  }
  const absDir = join(workDir, TRIGGER_DRAFT_DIR, dir)
  let raw: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(await readFile(join(absDir, 'trigger.json'), 'utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      problems.push({ level: 'error', message: 'trigger.json 顶层必须是对象' })
    } else {
      raw = parsed as Record<string, unknown>
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    problems.push({ level: 'error', message: `读不到合法的 trigger.json：${detail}` })
  }

  const name = text(raw['name'])
  if (name === '') problems.push({ level: 'error', message: 'trigger.json 缺 `name`（触发器名称）' })
  else if (name.length > 100) {
    problems.push({ level: 'error', message: `触发器名称太长（${name.length} 字，上限 100）` })
  }

  const parsedSource = parseTriggerSource(raw['source'], { legacyCron: raw['cron'] })
  if (parsedSource.source === null) {
    problems.push({ level: 'error', message: parsedSource.error })
  }
  const source = parsedSource.source

  const rawExecutorType = raw['executorType']
  const executorType: 'agent' | 'workflow' | null =
    rawExecutorType === 'agent' || rawExecutorType === 'workflow' ? rawExecutorType : null
  if (rawExecutorType === 'group') {
    problems.push({
      level: 'error',
      message: '`executorType` 不能再是 group；请选择一个具体智能体或编排',
    })
  } else if (executorType === null) {
    problems.push({ level: 'error', message: '`executorType` 必须是 agent 或 workflow' })
  }

  const executorId = text(raw['executorId'])
  if (executorId === '') problems.push({ level: 'error', message: '缺 `executorId`（执行者 id）' })
  let executorName = ''
  if (executorType !== null && executorId !== '') {
    const target = await lookup(executorType, executorId)
    if (target === null) {
      problems.push({
        level: 'error',
        message: `执行${executorType === 'agent' ? '智能体' : '编排'}不存在：${executorId}`,
      })
    } else {
      executorName = target.name
      if (executorType === 'agent' && !target.dispatchable) {
        problems.push({
          level: 'error',
          message: `智能体「${target.name}」没有「任务」接入点，不能作为触发器执行者`,
        })
      }
    }
  }

  const policy = source === null ? null : defaultTriggerPolicyForSource(source)
  if (raw['workDir'] !== undefined && raw['workDir'] !== null && typeof raw['workDir'] !== 'string') {
    problems.push({ level: 'error', message: '`workDir` 必须是字符串或 null' })
  }
  const rawWorkDir = text(raw['workDir'])
  const rawWorkDirMode = raw['workDirMode']
  let workDirMode: ScheduleWorkDirMode
  if (rawWorkDirMode === undefined) {
    workDirMode =
      rawWorkDir !== ''
        ? 'fixed'
        : source?.kind === 'directory'
          ? 'trigger-directory'
          : 'auto'
  } else if (isScheduleWorkDirMode(rawWorkDirMode)) {
    workDirMode = rawWorkDirMode
  } else {
    problems.push({ level: 'error', message: '`workDirMode` 必须是 fixed、auto 或 trigger-directory' })
    workDirMode = 'auto'
  }
  if (source !== null && source.kind !== 'directory' && workDirMode === 'trigger-directory') {
    problems.push({ level: 'error', message: '只有目录触发器可以使用 trigger-directory 工作目录模式' })
  }
  if (workDirMode === 'fixed' && rawWorkDir === '') {
    problems.push({ level: 'error', message: 'fixed 工作目录模式必须填写 `workDir`' })
  }
  const workDirValue = workDirMode === 'fixed' && rawWorkDir !== '' ? rawWorkDir : null

  const rawResumeMode = raw['resumeMode']
  let resumeMode: Schedule['resumeMode']
  if (rawResumeMode === undefined) {
    resumeMode = policy?.resumeMode ?? 'fresh'
  } else if (rawResumeMode === 'fresh' || rawResumeMode === 'fresh-same-dir' || rawResumeMode === 'resume') {
    resumeMode = rawResumeMode === 'resume' ? 'resume' : 'fresh'
  } else {
    problems.push({ level: 'error', message: '`resumeMode` 必须是 fresh 或 resume' })
    resumeMode = policy?.resumeMode ?? 'fresh'
  }

  const rawWhenBusy = raw['whenBusy']
  let whenBusy: TriggerBusyPolicy
  if (rawWhenBusy === undefined) {
    whenBusy = policy?.whenBusy ?? 'queue'
  } else if (rawWhenBusy === 'queue' || rawWhenBusy === 'skip') {
    whenBusy = rawWhenBusy
  } else {
    problems.push({ level: 'error', message: '`whenBusy` 必须是 queue 或 skip' })
    whenBusy = policy?.whenBusy ?? 'queue'
  }

  const rawCorrelationKey = raw['correlationKey']
  if (
    rawCorrelationKey !== undefined &&
    rawCorrelationKey !== null &&
    typeof rawCorrelationKey !== 'string'
  ) {
    problems.push({ level: 'error', message: '`correlationKey` 必须是字符串或 null' })
  }
  const correlationKey =
    (typeof rawCorrelationKey === 'string' ? rawCorrelationKey.trim() : '') ||
    policy?.correlationKey ||
    '{{correlationKey}}'

  const rawTaskText = raw['taskText']
  if (rawTaskText !== undefined && rawTaskText !== null && typeof rawTaskText !== 'string') {
    problems.push({ level: 'error', message: '`taskText` 必须是字符串' })
  }
  const taskText = normalizeTriggerTaskTemplate(
    typeof rawTaskText === 'string' ? rawTaskText : null,
  )
  const continueTaskText = optionalTemplate(raw['continueTaskText'], '`continueTaskText`', problems)
  const titleTemplate = optionalTemplate(raw['titleTemplate'], '`titleTemplate`', problems)

  if (source?.kind === 'webhook' && source.secretEnv !== null) {
    if (!SECRET_ENV_NAME.test(source.secretEnv)) {
      problems.push({
        level: 'error',
        message: 'Webhook `secretEnv` 只能写环境变量名（如 WEBHOOK_SECRET），不能写密钥正文',
      })
    }
  }

  const draft: TriggerDraft | null =
    name !== '' && source !== null && executorType !== null && executorId !== '' && problems.every((p) => p.level !== 'error')
      ? {
          name,
          source,
          executorType,
          executorId,
          taskText,
          continueTaskText,
          workDirMode,
          workDir: workDirValue,
          resumeMode,
          correlationKey,
          whenBusy,
          titleTemplate,
        }
      : null

  return {
    dir,
    absDir,
    name,
    summary:
      source === null
        ? ''
        : `${describeTriggerSource(source)}${executorName === '' ? '' : ` → ${executorName}`}`,
    sourceKind: source?.kind ?? null,
    executorType,
    executorId,
    executorName,
    workDirMode,
    workDir: workDirValue,
    resumeMode,
    whenBusy,
    enabled: false,
    problems,
    draft,
  }
}

/** 列出工作目录里的全部触发器候选。 */
export async function readTriggerCandidates(
  workDir: string,
  lookup: TriggerExecutorLookup,
): Promise<TriggerCandidate[]> {
  const root = join(workDir, TRIGGER_DRAFT_DIR)
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return []
  }
  const dirs: string[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    try {
      if ((await stat(join(root, name))).isDirectory()) dirs.push(name)
    } catch {
      // 坏一条不牵连其它候选
    }
  }
  dirs.sort((a, b) => a.localeCompare(b))
  return await Promise.all(dirs.map((dir) => readTriggerCandidate(workDir, dir, lookup)))
}

/** 返回给界面/API 的卡片视图：不暴露内部规范化草稿。 */
export function triggerCandidateView(candidate: TriggerCandidate): TriggerCandidateView {
  const { draft: _draft, ...view } = candidate
  return view
}
