/**
 * 平台管理者生成的触发服务候选。
 *
 * 一个候选就是一个可安装服务包：
 * `<工作目录>/trigger-draft/<名字>/{manifest.json,config.schema.json,src/...}`。
 * 这里只扫描和校验；安装由用户确认，并且安装后固定为停用状态。
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isPathWithinDirectory } from '@agentdeck/path-containment'
import {
  parseTriggerConfigSchema,
  parseTriggerServiceManifest,
  triggerAgentConfigFields,
  triggerServiceEntrypoint,
  type TriggerConfigSchema,
  type TriggerServiceRuntimeKind,
  type TriggerServiceManifest,
} from './trigger-service-model.ts'
import { detectTriggerServiceEnvironment } from './trigger-service-environment.ts'

export const TRIGGER_DRAFT_DIR = 'trigger-draft'

export interface TriggerCandidateProblem {
  level: 'error' | 'warn'
  message: string
}

export interface TriggerCandidateDraft {
  manifest: TriggerServiceManifest
  schema: TriggerConfigSchema
  packageDir: string
}

export interface TriggerCandidate {
  dir: string
  absDir: string
  id: string
  name: string
  version: string
  summary: string
  runtime: TriggerServiceRuntimeKind | null
  dependencyFile: string | null
  permissions: TriggerServiceManifest['permissions'] | null
  configFieldCount: number
  agentFieldCount: number
  enabled: false
  problems: TriggerCandidateProblem[]
  draft: TriggerCandidateDraft | null
}

export type TriggerCandidateView = Omit<TriggerCandidate, 'draft'>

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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function readTriggerCandidate(
  workDir: string,
  dir: string,
): Promise<TriggerCandidate> {
  const problems: TriggerCandidateProblem[] = []
  if (!isCandidateDirectoryName(dir)) {
    return {
      dir,
      absDir: join(workDir, TRIGGER_DRAFT_DIR),
      id: '',
      name: '',
      version: '',
      summary: '',
      runtime: null,
      dependencyFile: null,
      permissions: null,
      configFieldCount: 0,
      agentFieldCount: 0,
      enabled: false,
      problems: [{ level: 'error', message: '触发服务候选目录名无效' }],
      draft: null,
    }
  }

  const absDir = join(workDir, TRIGGER_DRAFT_DIR, dir)
  let manifest: TriggerServiceManifest | null = null
  try {
    const raw = JSON.parse(await readFile(join(absDir, 'manifest.json'), 'utf8')) as unknown
    manifest = parseTriggerServiceManifest(raw)
  } catch (error) {
    problems.push({ level: 'error', message: `manifest.json 无效：${messageOf(error)}` })
  }

  let schema: TriggerConfigSchema | null = null
  let dependencyFile: string | null = null
  if (manifest !== null) {
    const schemaPath = join(absDir, manifest.configSchema)
    if (!isPathWithinDirectory(absDir, schemaPath)) {
      problems.push({ level: 'error', message: 'configSchema 必须位于服务包内' })
    } else {
      try {
        const raw = JSON.parse(await readFile(schemaPath, 'utf8')) as unknown
        schema = parseTriggerConfigSchema(raw)
      } catch (error) {
        problems.push({ level: 'error', message: `配置结构无效：${messageOf(error)}` })
      }
    }

    const entryRelative = triggerServiceEntrypoint(manifest.runtime)
    const entry = await stat(join(absDir, entryRelative)).catch(() => null)
    if (entry === null || !entry.isFile()) {
      problems.push({ level: 'error', message: `服务包缺少固定入口 ${entryRelative}` })
    }
    dependencyFile = await detectTriggerServiceEnvironment(absDir, manifest.runtime).then(
      (environment) => environment.dependencyFile,
    ).catch(
      (error: unknown) => {
        problems.push({
          level: 'error',
          message: `依赖声明无效：${messageOf(error)}`,
        })
        return null
      },
    )
  }

  const valid = manifest !== null && schema !== null && problems.every((problem) => problem.level !== 'error')
  return {
    dir,
    absDir,
    id: manifest?.id ?? '',
    name: manifest?.name ?? dir,
    version: manifest?.version ?? '',
    summary: manifest?.description ?? '',
    runtime: manifest?.runtime ?? null,
    dependencyFile,
    permissions: manifest?.permissions ?? null,
    configFieldCount: Object.keys(schema?.properties ?? {}).length,
    agentFieldCount: schema === null ? 0 : triggerAgentConfigFields(schema).length,
    enabled: false,
    problems,
    draft: valid ? { manifest: manifest!, schema: schema!, packageDir: absDir } : null,
  }
}

export async function readTriggerCandidates(workDir: string): Promise<TriggerCandidate[]> {
  const root = join(workDir, TRIGGER_DRAFT_DIR)
  const entries = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  })
  return await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right))
      .map((dir) => readTriggerCandidate(workDir, dir)),
  )
}

export function triggerCandidateView(candidate: TriggerCandidate): TriggerCandidateView {
  const { draft: _draft, ...view } = candidate
  void _draft
  return view
}
