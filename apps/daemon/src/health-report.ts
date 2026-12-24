import type {
  AgentBackend,
  RuntimeDescriptor,
  SandboxMode,
  SandboxProbeResult,
} from '@agentdeck/agent-core'
import {
  checkVersionSupport,
  probeSandbox,
  sandboxPresetFor,
  shouldRefuseToRun,
} from '@agentdeck/agent-core'
import type { AppUpdateState } from './app-update.ts'
import {
  checkEnvironment,
  probeGit,
  type EnvironmentIssue,
  type EnvironmentReport,
  type GitProbeResult,
  type WritableProbeDeps,
} from './environment.ts'

export type HealthStatus = 'ok' | 'warning' | 'error'

export interface HealthCheck {
  id: string
  status: HealthStatus
  title: string
  detail: string
  action?: string
}

export interface HealthReport {
  schemaVersion: 1
  generatedAt: string
  status: HealthStatus
  summary: Record<HealthStatus, number>
  checks: HealthCheck[]
  system: {
    version: string | null
    commit: string | null
    protocolVersion: number
    webBuild: string | null
    nodeVersion: string
    platform: string
    arch: string
    uptimeSeconds: number
    debug: boolean
  }
  paths: {
    dataDir: string
    workDir: string
    skillsDir: string
  }
  runtime: {
    key: string
    command: string
    available: boolean
    cliVersion: string | null
    support: {
      status: string
      verifiedWith: string[]
      refusalWouldApply: boolean
      message: string
    }
    probeError: string | null
  }
  git: GitProbeResult
  environment: EnvironmentReport
  storage: {
    totalBytes: number
    treeBytes: { data: number; logs: number }
    collections: number
  } | null
  execution: {
    mode: SandboxMode
    preset: string
    label: string
    description: string
    securityBoundary: false
    available: boolean
    tool: string | null
    reason: string | null
    activeRuns: number
  }
  appUpdate: {
    state: string
    supported: boolean
    currentVersion: string
    latestVersion: string | null
    mode: string
    errorCode: string | null
  } | null
  text: string
}

export interface HealthStoreSnapshot {
  logStorage(): Promise<{
    totalBytes: number
    treeBytes: { data: number; logs: number }
    collections: readonly unknown[]
  }>
}

export interface HealthReportContext {
  backend: Pick<AgentBackend, 'probe'>
  descriptor: RuntimeDescriptor
  store: HealthStoreSnapshot
  dataDir: string
  workDir: string
  skillsDir: string
  protocolVersion: number
  version: string | null
  commit: string | null
  webBuild: string | null
  sandboxMode: SandboxMode
  activeRunCount: number
  startedAt: number
  debug: boolean
  appUpdate: AppUpdateState | null
  now?: () => Date
  gitProbe?: () => Promise<GitProbeResult>
  sandboxProbe?: (mode: SandboxMode) => Promise<SandboxProbeResult>
  homeDir?: string
  environmentDeps?: WritableProbeDeps
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizeText(value: string): string {
  return value.replace(/\r?\n/g, ' ').trim()
}

function statusFromChecks(checks: readonly HealthCheck[]): HealthStatus {
  if (checks.some((check) => check.status === 'error')) return 'error'
  if (checks.some((check) => check.status === 'warning')) return 'warning'
  return 'ok'
}

function summarize(checks: readonly HealthCheck[]): Record<HealthStatus, number> {
  const summary: Record<HealthStatus, number> = { ok: 0, warning: 0, error: 0 }
  for (const check of checks) summary[check.status] += 1
  return summary
}

function statusLabel(status: HealthStatus): string {
  if (status === 'error') return '错误'
  if (status === 'warning') return '警告'
  return '正常'
}

function renderReport(report: Omit<HealthReport, 'text'>): string {
  const lines: string[] = [
    'AgentDeck 系统健康报告',
    `生成时间：${report.generatedAt}`,
    `总体状态：${statusLabel(report.status)}（正常 ${report.summary.ok} / 警告 ${report.summary.warning} / 错误 ${report.summary.error}）`,
    '',
    '检查结果',
  ]
  for (const check of report.checks) {
    lines.push(`[${statusLabel(check.status)}] ${normalizeText(check.title)}：${normalizeText(check.detail)}`)
    if (check.action) lines.push(`  处理：${normalizeText(check.action)}`)
  }
  lines.push(
    '',
    '系统',
    `  应用版本：${report.system.version ?? '未知'}`,
    `  提交：${report.system.commit ?? '未知'}`,
    `  运行时间：${report.system.uptimeSeconds}s`,
    `  平台：${report.system.platform}/${report.system.arch}`,
    `  Node：${report.system.nodeVersion}`,
    `  接口协议：${report.system.protocolVersion}`,
    `  界面构建：${report.system.webBuild ?? '未知'}`,
    `  调试模式：${report.system.debug ? '开启' : '关闭'}`,
    '',
    '目录',
    `  数据目录：${report.paths.dataDir}`,
    `  工作目录：${report.paths.workDir}`,
    `  技能目录：${report.paths.skillsDir}`,
    '',
    '运行环境',
    `  CLI：${report.runtime.key}（${report.runtime.command}，${report.runtime.available ? '可用' : '不可用'}）`,
    `  CLI 版本：${report.runtime.cliVersion ?? '未知'}`,
    `  版本支持：${report.runtime.support.message}`,
    `  git：${report.git.available ? report.git.version ?? '已安装' : '未安装'}`,
    `  执行权限档位：${report.execution.label}（${report.execution.preset}）`,
    report.execution.available
      ? `  沙箱工具：${report.execution.tool ?? '无需工具'}`
      : `  沙箱工具不可用：${report.execution.reason ?? '未知原因'}`,
    `  当前运行任务：${report.execution.activeRuns}`,
    `  执行权限：${report.execution.description}`,
  )
  if (report.environment.issues.length > 0) {
    lines.push('', '环境预检问题')
    for (const issue of report.environment.issues) {
      lines.push(`  [${issue.severity}] ${issue.summary}`)
      lines.push(`    处理：${issue.action}`)
    }
  }
  if (report.storage !== null) {
    lines.push(
      '',
      '存储',
      `  数据库：${report.storage.treeBytes.data} bytes`,
      `  日志：${report.storage.treeBytes.logs} bytes`,
      `  合计：${report.storage.totalBytes} bytes（${report.storage.collections} 个集合）`,
    )
  }
  if (report.appUpdate !== null) {
    lines.push(
      '',
      '应用更新',
      `  模式：${report.appUpdate.mode}`,
      `  状态：${report.appUpdate.state}`,
      `  支持：${report.appUpdate.supported ? '是' : '否'}`,
      `  当前版本：${report.appUpdate.currentVersion}`,
      `  最新版本：${report.appUpdate.latestVersion ?? '未知'}`,
    )
    if (report.appUpdate.errorCode) lines.push(`  错误码：${report.appUpdate.errorCode}`)
  }
  return `${lines.join('\n')}\n`
}

export async function collectHealthReport(context: HealthReportContext): Promise<HealthReport> {
  const now = context.now?.() ?? new Date()
  const gitProbe = context.gitProbe ?? probeGit

  let runtimeAvailable = false
  let runtimeProbeError: string | null = null
  let cliVersion: string | null = null
  try {
    const probe = await context.backend.probe()
    runtimeAvailable = probe.available
    cliVersion = probe.cliVersion
  } catch (error) {
    runtimeProbeError = errorText(error)
  }

  const support = checkVersionSupport(context.descriptor, cliVersion)
  let environment: EnvironmentReport
  try {
    environment = await checkEnvironment(
      [{ descriptor: context.descriptor, available: runtimeAvailable }],
      {
        ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
        ...(context.environmentDeps === undefined ? {} : { deps: context.environmentDeps }),
      },
    )
  } catch (error) {
    const issue: EnvironmentIssue = {
      subject: context.descriptor.key,
      severity: 'error',
      summary: `环境预检没有完成：${errorText(error)}`,
      action: '检查 daemon 是否有权限读取运行环境信息，然后重新执行健康检查。',
    }
    environment = { ok: false, issues: [issue], checkedPaths: [] }
  }

  let git: GitProbeResult
  try {
    git = await gitProbe()
  } catch {
    git = { available: false, version: null }
  }

  let storage: HealthReport['storage'] = null
  let storageError: string | null = null
  try {
    const snapshot = await context.store.logStorage()
    storage = {
      totalBytes: snapshot.totalBytes,
      treeBytes: snapshot.treeBytes,
      collections: snapshot.collections.length,
    }
  } catch (error) {
    storageError = errorText(error)
  }

  const preset = sandboxPresetFor(context.sandboxMode)
  let sandbox: SandboxProbeResult
  try {
    sandbox = await (context.sandboxProbe ?? probeSandbox)(context.sandboxMode)
  } catch (error) {
    sandbox = {
      mode: context.sandboxMode,
      available: false,
      tool: null,
      reason: errorText(error),
    }
  }
  const checks: HealthCheck[] = []

  if (runtimeProbeError !== null) {
    checks.push({
      id: 'runtime',
      status: 'error',
      title: '当前 CLI 探测失败',
      detail: runtimeProbeError,
      action: '确认 CLI 可执行文件存在且有执行权限，然后重新检查。',
    })
  } else if (!runtimeAvailable) {
    checks.push({
      id: 'runtime',
      status: 'error',
      title: '当前 CLI 不可用',
      detail: `${context.descriptor.command} 没有通过可用性探测。`,
      action: '安装或修复 CLI，或通过 --executable 指定可执行文件。',
    })
  } else if (shouldRefuseToRun(support)) {
    checks.push({
      id: 'runtime',
      status: 'error',
      title: '当前 CLI 版本会被拒绝执行',
      detail: support.message,
      action: '升级或降级 CLI 到已实测版本，然后重启 daemon。',
    })
  } else if (support.status !== 'verified') {
    checks.push({
      id: 'runtime',
      status: 'warning',
      title: '当前 CLI 版本未实测',
      detail: support.message,
      action: '需要稳定执行时，请换用运行时表中已实测的 CLI 版本。',
    })
  } else {
    checks.push({
      id: 'runtime',
      status: 'ok',
      title: '当前 CLI 可用',
      detail: `${context.descriptor.command} ${cliVersion ?? ''} 已通过探测。`,
    })
  }

  const environmentErrors = environment.issues.filter((issue) => issue.severity === 'error')
  const environmentWarnings = environment.issues.filter((issue) => issue.severity === 'warning')
  if (environmentErrors.length > 0) {
    checks.push({
      id: 'environment',
      status: 'error',
      title: '环境预检存在错误',
      detail: environmentErrors.map((issue) => issue.summary).join('；'),
      action: environmentErrors.map((issue) => issue.action).join('；'),
    })
  } else if (environmentWarnings.length > 0) {
    checks.push({
      id: 'environment',
      status: 'warning',
      title: '环境预检存在警告',
      detail: environmentWarnings.map((issue) => issue.summary).join('；'),
      action: environmentWarnings.map((issue) => issue.action).join('；'),
    })
  } else {
    checks.push({
      id: 'environment',
      status: 'ok',
      title: '环境预检通过',
      detail: 'CLI 状态目录可写。',
    })
  }

  checks.push(
    git.available
      ? {
          id: 'git',
          status: 'ok',
          title: 'git 可用',
          detail: git.version ?? '已安装。',
        }
      : {
          id: 'git',
          status: 'warning',
          title: 'git 不可用',
          detail: 'GitHub 技能和智能体安装依赖 git。',
          action: '安装 git 并确保它能从 daemon 的 PATH 中找到。',
        },
  )

  const sandboxUnavailable = preset.mode === 'workdir-write' && !sandbox.available
  checks.push({
    id: 'execution',
    status: sandboxUnavailable ? 'error' : 'ok',
    title: `执行权限档位：${preset.label}`,
    detail: sandboxUnavailable ? sandbox.reason ?? '所选档位缺少系统工具。' : preset.description,
    ...(sandboxUnavailable
      ? { action: '安装所需工具，或改用 unrestricted 档位后重启 daemon。' }
      : {}),
  })

  checks.push(
    storageError === null
      ? {
          id: 'storage',
          status: 'ok',
          title: '存储可读',
          detail: `数据库与日志共 ${storage?.totalBytes ?? 0} bytes。`,
        }
      : {
          id: 'storage',
          status: 'error',
          title: '存储状态读取失败',
          detail: storageError,
          action: '检查数据目录权限和磁盘状态，然后重新检查。',
        },
  )

  if (context.appUpdate !== null) {
    const unsupported = !context.appUpdate.supported
    checks.push({
      id: 'app-update',
      status: context.appUpdate.error?.code === 'development' || unsupported ? 'warning' : 'ok',
      title: '应用更新',
      detail: unsupported
        ? context.appUpdate.error?.message ?? '当前安装方式不支持应用内更新。'
        : `当前状态：${context.appUpdate.state}。`,
    })
  }

  const reportWithoutText: Omit<HealthReport, 'text'> = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    status: statusFromChecks(checks),
    summary: summarize(checks),
    checks,
    system: {
      version: context.version,
      commit: context.commit,
      protocolVersion: context.protocolVersion,
      webBuild: context.webBuild,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      uptimeSeconds: Math.max(0, Math.floor((now.getTime() - context.startedAt) / 1000)),
      debug: context.debug,
    },
    paths: {
      dataDir: context.dataDir,
      workDir: context.workDir,
      skillsDir: context.skillsDir,
    },
    runtime: {
      key: context.descriptor.key,
      command: context.descriptor.command,
      available: runtimeAvailable,
      cliVersion,
      support: {
        status: support.status,
        verifiedWith: [...support.verifiedWith],
        refusalWouldApply: shouldRefuseToRun(support),
        message: support.message,
      },
      probeError: runtimeProbeError,
    },
    git,
    environment,
    storage,
    execution: {
      mode: preset.mode,
      preset: preset.id,
      label: preset.label,
      description: preset.description,
      securityBoundary: preset.securityBoundary,
      available: sandbox.available,
      tool: sandbox.tool,
      reason: sandbox.reason,
      activeRuns: context.activeRunCount,
    },
    appUpdate:
      context.appUpdate === null
        ? null
        : {
            state: context.appUpdate.state,
            supported: context.appUpdate.supported,
            currentVersion: context.appUpdate.currentVersion,
            latestVersion: context.appUpdate.latestVersion,
            mode: context.appUpdate.mode,
            errorCode: context.appUpdate.error?.code ?? null,
          },
  }

  return { ...reportWithoutText, text: renderReport(reportWithoutText) }
}
