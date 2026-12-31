import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

export function devDefaultDirectoryRoot(dataDir: string): string {
  return join(dataDir, 'dev-trigger-fixtures', 'directory')
}

export async function ensureDevDefaultTriggerServices(
  input: DevDefaultTriggerServicesInput,
): Promise<{ installedIds: string[] }> {
  if (input.profile !== 'dev') return { installedIds: [] }
  const directoryRoot = devDefaultDirectoryRoot(input.dataDir)
  await mkdir(directoryRoot, { recursive: true })
  const installedIds: string[] = []
  const timer = await input.store.installPackage(join(CATALOG_ROOT, DEV_TIMER_SERVICE_ID), {
    enabled: false,
    config: {
      agent: input.executorId,
      everySeconds: 60,
      initialDelaySeconds: 10,
      title: '开发版定时测试触发',
      task: '这是 AgentDeck 开发版定时服务产生的测试任务。请简短确认已收到，并报告当前时间。',
    },
  }, { replace: true, preserveDeliveries: true })
  if (timer.installed) installedIds.push(timer.service.id)
  const directory = await input.store.installPackage(join(CATALOG_ROOT, DEV_DIRECTORY_SERVICE_ID), {
    enabled: false,
    config: {
      agent: input.executorId,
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
  }, { replace: true, preserveDeliveries: true })
  if (directory.installed) installedIds.push(directory.service.id)
  return { installedIds }
}
