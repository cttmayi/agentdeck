import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TriggerExecutorBinding } from './trigger-service-model.ts'
import type { TriggerServiceStore } from './trigger-services-store.ts'

export const DEV_TIMER_SERVICE_ID = 'dev-timer'
export const DEV_DIRECTORY_SERVICE_ID = 'dev-directory'

const CATALOG_ROOT = fileURLToPath(new URL('../catalog/trigger-services/', import.meta.url))

interface DevDefaultTriggerServicesInput {
  profile: string | undefined
  dataDir: string
  executorId: string
  store: TriggerServiceStore
}

export function devDefaultTimerWorkDir(dataDir: string): string {
  return join(dataDir, 'dev-trigger-fixtures', 'timer')
}

export function devDefaultDirectoryRoot(dataDir: string): string {
  return join(dataDir, 'dev-trigger-fixtures', 'directory')
}

function defaultBinding(name: string, executorId: string, workDir: string): TriggerExecutorBinding {
  return {
    id: 'default',
    name,
    agentId: executorId,
    workDir,
    maxConcurrent: 1,
    enabled: true,
  }
}

export async function ensureDevDefaultTriggerServices(
  input: DevDefaultTriggerServicesInput,
): Promise<{ installedIds: string[] }> {
  if (input.profile !== 'dev') return { installedIds: [] }
  const timerWorkDir = devDefaultTimerWorkDir(input.dataDir)
  const directoryRoot = devDefaultDirectoryRoot(input.dataDir)
  await Promise.all([
    mkdir(timerWorkDir, { recursive: true }),
    mkdir(directoryRoot, { recursive: true }),
  ])
  const installedIds: string[] = []
  const timer = await input.store.installPackage(join(CATALOG_ROOT, DEV_TIMER_SERVICE_ID), {
    enabled: true,
    config: {
      everySeconds: 60,
      initialDelaySeconds: 10,
      title: '开发版定时测试触发',
      task: '这是 AgentDeck 开发版定时服务产生的测试任务。请简短确认已收到，并报告当前时间。',
    },
    bindings: [defaultBinding('开发版默认定时执行者', input.executorId, timerWorkDir)],
    triggerBindings: { tick: 'default' },
  })
  if (timer.installed) installedIds.push(timer.service.id)
  const directory = await input.store.installPackage(join(CATALOG_ROOT, DEV_DIRECTORY_SERVICE_ID), {
    enabled: true,
    config: {
      directory: directoryRoot,
      recursive: true,
      ignoreHidden: true,
      settleSeconds: 1,
      pollSeconds: 1,
      includeExtensions: [],
      correlationKey: 'dev-directory',
      title: '开发版目录变化测试：{{files}}',
      task: 'AgentDeck 开发版目录监控发现以下文件变化：\n\n{{files}}\n\n请简短确认已收到，并说明这些变化。',
    },
    bindings: [defaultBinding('开发版默认目录执行者', input.executorId, directoryRoot)],
    triggerBindings: { 'files-changed': 'default' },
  })
  if (directory.installed) installedIds.push(directory.service.id)
  return { installedIds }
}
