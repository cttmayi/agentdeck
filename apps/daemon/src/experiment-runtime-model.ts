import { posix, win32 } from 'node:path'
import { relativeInsideDirectory } from '@agentdeck/path-containment'
import { isAbsolutePathInput, normalizePathInput } from './path-input.ts'

export const EXPERIMENT_RUNTIME_LIMITS = {
  title: 500,
  text: 10_000,
  task: 100_000,
  configBytes: 256 * 1024,
  commandItems: 256,
  commandItem: 4_000,
  outputs: 100,
} as const

export type ExperimentStatus = 'draft' | 'running' | 'completed' | 'failed' | 'interrupted'
export type ExperimentExecutionStatus = 'running' | 'completed' | 'failed' | 'interrupted'
export type ExperimentRecordStatus = 'active' | 'completed' | 'interrupted'
export type ExperimentOutcomeTone = 'neutral' | 'positive' | 'warning' | 'negative'

export interface ExperimentOutcome {
  label?: string
  tone?: ExperimentOutcomeTone
}

export interface ExperimentFlow {
  command: string[]
  config?: Record<string, unknown>
}

export interface ExperimentOutput {
  path: string
  label?: string
}

export interface ExperimentRecord {
  id: string
  key?: string
  sequence: number
  kind: string
  title: string
  summary: string
  outcome?: ExperimentOutcome
  outputs: ExperimentOutput[]
  flowVersion: number
  executionId: string
  status: ExperimentRecordStatus
  startedAt: number
  finishedAt: number | null
  interruptionReason?: string
}

export interface ExperimentFlowVersion extends ExperimentFlow {
  version: number
  createdAt: number
}

export interface ExperimentExecution {
  id: string
  flowVersion: number
  status: ExperimentExecutionStatus
  resume: boolean
  startedAt: number
  finishedAt: number | null
  exitCode?: number | null
  failure?: string
  tokenHash: string
}

export interface Experiment {
  schemaVersion: 1
  id: string
  title: string
  workDir: string
  status: ExperimentStatus
  createdAt: number
  updatedAt: number
  flowVersions: ExperimentFlowVersion[]
  executions: ExperimentExecution[]
  records: ExperimentRecord[]
  outcome?: ExperimentOutcome
  summary?: string
}

export interface ExperimentAgentRun {
  runId: string
  sequence: number
  agentId: string
  task: string
  cwd: string
  flowVersion: number
  executionId: string
  createdAt: number
}

export interface ExperimentState extends Experiment {
  agentRuns: ExperimentAgentRun[]
}

export interface ExperimentRuntimeContext {
  experiment: {
    id: string
    title: string
    workDir: string
    status: ExperimentStatus
    outcome?: ExperimentOutcome
    summary?: string
  }
  execution: {
    id: string
    flowVersion: number
    resume: boolean
    startedAt: number
  }
  flow: ExperimentFlowVersion
  records: ExperimentRecord[]
}

export class ExperimentInputError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'ExperimentInputError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function rejectUnknown(
  value: Record<string, unknown>,
  allowed: readonly string[],
  prefix = '',
): void {
  const known = new Set(allowed)
  const extra = Object.keys(value).filter((key) => !known.has(key))
  if (extra.length > 0) {
    throw new ExperimentInputError('unknown_field', `${prefix}${extra.join('、')} 不是支持的字段`)
  }
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') {
    throw new ExperimentInputError('invalid_field', `${field} 必须是字符串`)
  }
  const trimmed = value.trim()
  if (trimmed === '') throw new ExperimentInputError('invalid_field', `${field} 不能为空`)
  if (trimmed.length > max) {
    throw new ExperimentInputError('invalid_field', `${field} 不能超过 ${max} 个字符`)
  }
  return trimmed
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new ExperimentInputError('invalid_field', `${field} 必须是字符串`)
  }
  const trimmed = value.trim()
  if (trimmed.length > max) {
    throw new ExperimentInputError('invalid_field', `${field} 不能超过 ${max} 个字符`)
  }
  return trimmed === '' ? undefined : trimmed
}

export function parseExperimentOutcome(
  raw: unknown,
  field = 'outcome',
): ExperimentOutcome | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_field', `${field} 必须是 JSON 对象`)
  rejectUnknown(raw, ['label', 'tone'], `${field}.`)
  const label = optionalText(raw['label'], `${field}.label`, 200)
  const tone = raw['tone']
  if (
    tone !== undefined &&
    tone !== 'neutral' &&
    tone !== 'positive' &&
    tone !== 'warning' &&
    tone !== 'negative'
  ) {
    throw new ExperimentInputError(
      'invalid_field',
      `${field}.tone 只能是 neutral、positive、warning 或 negative`,
    )
  }
  return {
    ...(label === undefined ? {} : { label }),
    ...(tone === undefined ? {} : { tone }),
  }
}

function jsonObject(raw: unknown, field: string): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_field', `${field} 必须是 JSON 对象`)
  let serialized: string
  try {
    serialized = JSON.stringify(raw)
  } catch {
    throw new ExperimentInputError('invalid_field', `${field} 必须可以序列化为 JSON`)
  }
  if (serialized.length > EXPERIMENT_RUNTIME_LIMITS.configBytes) {
    throw new ExperimentInputError(
      'invalid_field',
      `${field} 不能超过 ${EXPERIMENT_RUNTIME_LIMITS.configBytes} 字节`,
    )
  }
  return structuredClone(raw)
}

export function parseExperimentFlow(raw: unknown): ExperimentFlow {
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_flow', '流程必须是 JSON 对象')
  rejectUnknown(raw, ['command', 'config'])
  if (!Array.isArray(raw['command']) || raw['command'].length === 0) {
    throw new ExperimentInputError('invalid_flow', 'command 必须是非空字符串数组')
  }
  if (raw['command'].length > EXPERIMENT_RUNTIME_LIMITS.commandItems) {
    throw new ExperimentInputError(
      'invalid_flow',
      `command 不能超过 ${EXPERIMENT_RUNTIME_LIMITS.commandItems} 项`,
    )
  }
  const command = raw['command'].map((item, index) => {
    if (typeof item !== 'string' || item.length === 0 || item.includes('\0')) {
      throw new ExperimentInputError('invalid_flow', `command[${index}] 必须是非空字符串`)
    }
    if (item.length > EXPERIMENT_RUNTIME_LIMITS.commandItem) {
      throw new ExperimentInputError(
        'invalid_flow',
        `command[${index}] 不能超过 ${EXPERIMENT_RUNTIME_LIMITS.commandItem} 个字符`,
      )
    }
    return item
  })
  const config = jsonObject(raw['config'], 'config')
  return { command, ...(config === undefined ? {} : { config }) }
}

export function parseExperimentRecordCreate(raw: unknown): {
  key?: string
  kind: string
  title: string
  summary: string
} {
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_record', '记录必须是 JSON 对象')
  rejectUnknown(raw, ['key', 'kind', 'title', 'summary'])
  const key = optionalText(raw['key'], 'key', 500)
  return {
    ...(key === undefined ? {} : { key }),
    kind: text(raw['kind'], 'kind', 200),
    title: text(raw['title'], 'title', EXPERIMENT_RUNTIME_LIMITS.title),
    summary: optionalText(raw['summary'], 'summary', EXPERIMENT_RUNTIME_LIMITS.text) ?? '',
  }
}

export function parseExperimentRecordPatch(raw: unknown): { summary: string } {
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_record', '更新内容必须是 JSON 对象')
  rejectUnknown(raw, ['summary'])
  if (typeof raw['summary'] !== 'string') {
    throw new ExperimentInputError('invalid_record', 'summary 必须是字符串')
  }
  if (raw['summary'].length > EXPERIMENT_RUNTIME_LIMITS.text) {
    throw new ExperimentInputError(
      'invalid_record',
      `summary 不能超过 ${EXPERIMENT_RUNTIME_LIMITS.text} 个字符`,
    )
  }
  return { summary: raw['summary'].trim() }
}

function platformPath(input: string, platform: NodeJS.Platform): typeof posix | typeof win32 {
  return platform === 'win32' ? win32 : posix
}

function forwardSlash(): string {
  return String.fromCharCode(47)
}

function hasAnyPlatformRoot(input: string): boolean {
  const slash = forwardSlash()
  const backslash = String.fromCharCode(92)
  if (input.startsWith(slash) || input.startsWith(backslash)) return true
  if (input.length < 3 || input[1] !== ':') return false
  const drive = input.charCodeAt(0)
  const isDrive = (drive >= 65 && drive <= 90) || (drive >= 97 && drive <= 122)
  return isDrive && (input[2] === slash || input[2] === backslash)
}

function slashPath(input: string): string {
  const slash = forwardSlash()
  return input
    .replaceAll(String.fromCharCode(92), slash)
    .split(slash)
    .filter(Boolean)
    .join(slash)
}

export function parseExperimentRelativePath(
  input: unknown,
  field: string,
  workDir: string,
  kind: 'file' | 'directory',
  platform: NodeJS.Platform = process.platform,
): string {
  if (typeof input !== 'string') {
    throw new ExperimentInputError('invalid_path', `${field} 必须是字符串`)
  }
  if (input.includes('\0')) {
    throw new ExperimentInputError('invalid_path', `${field} 不能包含 NUL`)
  }
  const normalized = normalizePathInput(input, platform)
  if (normalized === '' || normalized.trim() !== normalized) {
    throw new ExperimentInputError('invalid_path', `${field} 必须是非空相对路径`)
  }
  if (hasAnyPlatformRoot(normalized) || isAbsolutePathInput(normalized, platform)) {
    throw new ExperimentInputError('invalid_path', `${field} 必须是相对路径`)
  }
  const slash = forwardSlash()
  const rawSegments = normalized.replaceAll(String.fromCharCode(92), slash).split(slash)
  if (rawSegments.some((segment) => segment === '..')) {
    throw new ExperimentInputError('invalid_path', `${field} 不能包含 ..`)
  }
  const segments = rawSegments.filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0 && kind === 'file') {
    throw new ExperimentInputError('invalid_path', `${field} 必须指向文件`)
  }
  const path = platformPath(normalized, platform)
  const resolved = path.resolve(workDir, normalized)
  const relative = relativeInsideDirectory(workDir, resolved, platform)
  if (relative === null) {
    throw new ExperimentInputError('invalid_path', `${field} 不能离开实验工作目录`)
  }
  const stored = slashPath(relative)
  if (kind === 'file' && stored === '') {
    throw new ExperimentInputError('invalid_path', `${field} 必须指向文件`)
  }
  return stored
}

export function parseExperimentRecordFinish(raw: unknown, workDir: string): {
  outcome?: ExperimentOutcome
  outputs: ExperimentOutput[]
} {
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_record', '收尾内容必须是 JSON 对象')
  rejectUnknown(raw, ['outcome', 'outputs'])
  const outcome = parseExperimentOutcome(raw['outcome'])
  const rawOutputs = raw['outputs'] ?? []
  if (!Array.isArray(rawOutputs)) {
    throw new ExperimentInputError('invalid_record', 'outputs 必须是数组')
  }
  if (rawOutputs.length > EXPERIMENT_RUNTIME_LIMITS.outputs) {
    throw new ExperimentInputError(
      'invalid_record',
      `outputs 不能超过 ${EXPERIMENT_RUNTIME_LIMITS.outputs} 项`,
    )
  }
  const outputs = rawOutputs.map((item, index) => {
    if (!isRecord(item)) {
      throw new ExperimentInputError('invalid_record', `outputs[${index}] 必须是 JSON 对象`)
    }
    rejectUnknown(item, ['path', 'label'], `outputs[${index}].`)
    const label = optionalText(item['label'], `outputs[${index}].label`, 200)
    return {
      path: parseExperimentRelativePath(item['path'], `outputs[${index}].path`, workDir, 'file'),
      ...(label === undefined ? {} : { label }),
    }
  })
  return {
    ...(outcome === undefined ? {} : { outcome }),
    outputs,
  }
}

export function parseExperimentFinish(raw: unknown): {
  outcome?: ExperimentOutcome
  summary?: string
} {
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_finish', '结束内容必须是 JSON 对象')
  rejectUnknown(raw, ['outcome', 'summary'])
  const outcome = parseExperimentOutcome(raw['outcome'])
  const summary = optionalText(raw['summary'], 'summary', EXPERIMENT_RUNTIME_LIMITS.text)
  return {
    ...(outcome === undefined ? {} : { outcome }),
    ...(summary === undefined ? {} : { summary }),
  }
}

export function parseExperimentAgentRun(raw: unknown, workDir: string): {
  agentId: string
  task: string
  cwd: string
} {
  if (!isRecord(raw)) throw new ExperimentInputError('invalid_run', '运行请求必须是 JSON 对象')
  rejectUnknown(raw, ['agentId', 'task', 'cwd'])
  return {
    agentId: text(raw['agentId'], 'agentId', 200),
    task: text(raw['task'], 'task', EXPERIMENT_RUNTIME_LIMITS.task),
    cwd:
      raw['cwd'] === undefined
        ? ''
        : parseExperimentRelativePath(raw['cwd'], 'cwd', workDir, 'directory'),
  }
}

export function canonicalExperimentJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalExperimentJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalExperimentJson(record[key])}`)
    .join(',')}}`
}

export function experimentFlowsEqual(left: ExperimentFlow, right: ExperimentFlow): boolean {
  return canonicalExperimentJson(left) === canonicalExperimentJson(right)
}
