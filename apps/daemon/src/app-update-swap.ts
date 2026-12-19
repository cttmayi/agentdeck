import { spawn } from 'node:child_process'
import { appendFile, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

export const APP_UPDATE_READY_ENV = 'AGENTDECK_UPDATE_READY_FILE'

export interface AppUpdatePlan {
  schemaVersion: 1
  pid: number
  installRoot: string
  stagingRoot: string
  stagedPackageRoot: string
  backupRoot: string
  transactionDir: string
  dataDir: string
  nodePath: string
  entryPath: string
  execArgv: string[]
  args: string[]
  cwd: string
  oldVersion: string
  targetVersion: string
  logPath: string
  resultPath: string
  readyPath: string
}

export interface AppUpdateResult {
  status: 'restarted' | 'failed'
  oldVersion: string
  targetVersion: string
  at: number
  error?: string
}

export type AppUpdateSwapErrorCode =
  | 'old_daemon_timeout'
  | 'replace_failed'
  | 'spawn_failed'
  | 'rollback_failed'

export class AppUpdateSwapError extends Error {
  readonly code: AppUpdateSwapErrorCode

  constructor(code: AppUpdateSwapErrorCode, message: string) {
    super(message)
    this.name = 'AppUpdateSwapError'
    this.code = code
  }
}

export interface AppUpdateSwapDeps {
  waitForExit?: (pid: number) => Promise<void>
  spawnDaemon?: (plan: AppUpdatePlan, options: { requireReady: boolean }) => Promise<void>
  renamePath?: (from: string, to: string) => Promise<void>
  removePath?: (path: string) => Promise<void>
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isStrictChild(parent: string, candidate: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel)
}

export async function waitForProcessExit(pid: number, timeoutMs = 60_000, pollMs = 100): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    try {
      process.kill(pid, 0)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ESRCH') return
      throw err
    }
    if (Date.now() >= deadline) {
      throw new AppUpdateSwapError('old_daemon_timeout', `等待旧 daemon（pid ${pid}）退出超时`)
    }
    await delay(pollMs)
  }
}

export function validateAppUpdatePlan(raw: unknown): AppUpdatePlan {
  if (raw === null || typeof raw !== 'object') throw new Error('更新计划不是对象')
  const value = raw as Record<string, unknown>
  if (value['schemaVersion'] !== 1) throw new Error('不认识的更新计划版本')
  if (!Number.isInteger(value['pid']) || (value['pid'] as number) <= 0) throw new Error('更新计划的 pid 不合法')
  for (const key of [
    'installRoot',
    'stagingRoot',
    'stagedPackageRoot',
    'backupRoot',
    'transactionDir',
    'dataDir',
    'nodePath',
    'entryPath',
    'cwd',
    'logPath',
    'resultPath',
    'readyPath',
  ] as const) {
    const item = value[key]
    if (typeof item !== 'string' || item === '' || !isAbsolute(item)) {
      throw new Error(`更新计划的 ${key} 必须是绝对路径`)
    }
  }
  if (!isStrictChild(join(value['dataDir'] as string, 'app-update'), value['transactionDir'] as string)) {
    throw new Error('更新计划的事务目录必须位于数据目录的 app-update 下')
  }
  if (!isStrictChild(value['dataDir'] as string, value['logPath'] as string)) {
    throw new Error('更新计划的日志必须位于数据目录内')
  }
  if (!isStrictChild(value['dataDir'] as string, value['resultPath'] as string)) {
    throw new Error('更新计划的结果文件必须位于数据目录内')
  }
  if (!isStrictChild(value['transactionDir'] as string, value['readyPath'] as string)) {
    throw new Error('更新计划的就绪标记必须位于事务目录内')
  }
  const installRoot = resolve(value['installRoot'] as string)
  const stagingRoot = resolve(value['stagingRoot'] as string)
  const stagedPackageRoot = resolve(value['stagedPackageRoot'] as string)
  const backupRoot = resolve(value['backupRoot'] as string)
  if (dirname(installRoot) === installRoot) throw new Error('更新计划不能替换文件系统根目录')
  if (
    resolve(dirname(stagingRoot)) !== resolve(dirname(installRoot)) ||
    resolve(dirname(backupRoot)) !== resolve(dirname(installRoot))
  ) {
    throw new Error('更新计划的暂存目录和备份目录必须与安装目录同父级')
  }
  if (
    stagingRoot === installRoot ||
    backupRoot === installRoot ||
    backupRoot === stagingRoot
  ) {
    throw new Error('更新计划的安装、暂存和备份目录不能相同')
  }
  if (stagedPackageRoot !== resolve(join(stagingRoot, 'package'))) {
    throw new Error('更新计划的新包目录必须是暂存目录下的 package')
  }
  if (resolve(value['entryPath'] as string) !== resolve(join(installRoot, 'dist', 'agentdeck.mjs'))) {
    throw new Error('更新计划的入口必须是安装目录下的 dist/agentdeck.mjs')
  }
  for (const key of ['oldVersion', 'targetVersion'] as const) {
    if (typeof value[key] !== 'string' || value[key] === '') throw new Error(`更新计划缺少 ${key}`)
  }
  for (const key of ['execArgv', 'args'] as const) {
    if (!Array.isArray(value[key]) || !(value[key] as unknown[]).every((item) => typeof item === 'string')) {
      throw new Error(`更新计划的 ${key} 必须是字符串数组`)
    }
  }
  return value as unknown as AppUpdatePlan
}

async function spawnUpdatedDaemon(plan: AppUpdatePlan, options: { requireReady: boolean }): Promise<void> {
  await mkdir(dirname(plan.logPath), { recursive: true })
  if (options.requireReady) await rm(plan.readyPath, { force: true }).catch(() => {})
  const log = await open(plan.logPath, 'a')
  try {
    const env = { ...process.env }
    if (options.requireReady) env[APP_UPDATE_READY_ENV] = plan.readyPath
    else delete env[APP_UPDATE_READY_ENV]
    const child = spawn(plan.nodePath, [...plan.execArgv, plan.entryPath, ...plan.args], {
      cwd: plan.cwd,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log.fd, log.fd],
      env,
    })
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('spawn', resolve)
    })

    if (options.requireReady) {
      const deadline = Date.now() + 30_000
      while (Date.now() < deadline) {
        if ((await stat(plan.readyPath).catch(() => null))?.isFile()) {
          child.unref()
          return
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`新版 daemon 在就绪前退出（code=${child.exitCode ?? 'null'}，signal=${child.signalCode ?? 'null'}）`)
        }
        await delay(100)
      }
      child.kill()
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 5_000)
          timer.unref()
          child.once('exit', () => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      throw new Error('等待新版 daemon 就绪超时')
    }

    await delay(500)
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`daemon 启动后立即退出（code=${child.exitCode ?? 'null'}，signal=${child.signalCode ?? 'null'}）`)
    }
    child.unref()
  } catch (err) {
    if (err instanceof AppUpdateSwapError) throw err
    throw new AppUpdateSwapError('spawn_failed', `无法启动 daemon：${String(err)}`)
  } finally {
    await log.close()
  }
}

async function pathExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

export async function performAppUpdateSwap(
  input: AppUpdatePlan,
  deps: AppUpdateSwapDeps = {},
): Promise<void> {
  const plan = validateAppUpdatePlan(input)
  const renamePath = deps.renamePath ?? rename
  const removePath = deps.removePath ?? ((path: string) => rm(path, { recursive: true, force: true }))
  const waitForExit = deps.waitForExit ?? ((pid: number) => waitForProcessExit(pid))
  const spawnDaemon = deps.spawnDaemon ?? spawnUpdatedDaemon

  await waitForExit(plan.pid)

  let oldMoved = false
  let newInstalled = false
  let modulesMoved = false
  try {
    await renamePath(plan.installRoot, plan.backupRoot)
    oldMoved = true
    await renamePath(plan.stagedPackageRoot, plan.installRoot)
    newInstalled = true

    const oldModules = join(plan.backupRoot, 'node_modules')
    const newModules = join(plan.installRoot, 'node_modules')
    if ((await pathExists(oldModules)) && !(await pathExists(newModules))) {
      await renamePath(oldModules, newModules)
      modulesMoved = true
    }

    await spawnDaemon(plan, { requireReady: true })
  } catch (err) {
    let rollbackError: unknown = null
    try {
      if (newInstalled) {
        await renamePath(plan.installRoot, plan.stagedPackageRoot)
        newInstalled = false
      }
      if (oldMoved) {
        await renamePath(plan.backupRoot, plan.installRoot)
        oldMoved = false
      }
      if (modulesMoved) {
        const stagedModules = join(plan.stagedPackageRoot, 'node_modules')
        await renamePath(stagedModules, join(plan.installRoot, 'node_modules'))
        modulesMoved = false
      }
    } catch (rbErr) {
      rollbackError = rbErr
    }
    if (rollbackError !== null) {
      throw new AppUpdateSwapError(
        'rollback_failed',
        `替换或启动失败，且恢复旧安装也失败：原始错误 ${String(err)}；恢复错误 ${String(rollbackError)}`,
      )
    }
    try {
      await spawnDaemon(plan, { requireReady: false })
    } catch (restartErr) {
      throw new AppUpdateSwapError(
        'spawn_failed',
        `新版本启动失败，旧版本文件已恢复，但无法重新启动旧 daemon：${String(restartErr)}`,
      )
    }
    await removePath(plan.stagingRoot).catch(() => {})
    if (err instanceof AppUpdateSwapError) {
      throw new AppUpdateSwapError(err.code, `${err.message}；旧版本文件与 daemon 已恢复`)
    }
    throw new AppUpdateSwapError('replace_failed', `替换安装失败，旧版本文件与 daemon 已恢复：${String(err)}`)
  }

  await removePath(plan.backupRoot).catch(() => {})
  await removePath(plan.stagingRoot).catch(() => {})
}

export async function writeAppUpdateResult(resultPath: string, result: AppUpdateResult): Promise<void> {
  await mkdir(dirname(resultPath), { recursive: true })
  const temporary = `${resultPath}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  await rename(temporary, resultPath)
}

export async function appendAppUpdateLog(logPath: string, line: string): Promise<void> {
  await mkdir(dirname(logPath), { recursive: true })
  await appendFile(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8')
}
