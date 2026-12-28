import { spawn } from 'node:child_process'

const CAFFEINATE = '/usr/bin/caffeinate'
const TASKPOLICY = '/usr/sbin/taskpolicy'
// taskpolicy 的 0–5 档里，3 是用户任务的系统默认档位；它能覆盖后台降级，又不会抢占最高优先级。
const TASK_QOS_TIER = '3'

export interface TaskProtectionCommand {
  command: string
  args: readonly string[]
}

export interface TaskProtectionPlan {
  caffeinate: TaskProtectionCommand
  taskPolicy: TaskProtectionCommand
}

export interface TaskProtectionRuntime {
  platform?: NodeJS.Platform
  spawn?: typeof spawn
  env?: NodeJS.ProcessEnv
  isProcessAlive?: (pid: number) => boolean
  onWarning?: (message: string) => void
}

function isTestProcess(env: NodeJS.ProcessEnv): boolean {
  return typeof env.NODE_TEST_CONTEXT === 'string' && env.NODE_TEST_CONTEXT !== ''
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

export function taskProtectionPlan(input: {
  pid: number
  platform?: NodeJS.Platform
}): TaskProtectionPlan | null {
  if ((input.platform ?? process.platform) !== 'darwin') return null
  if (!Number.isSafeInteger(input.pid) || input.pid <= 0) return null

  const pid = String(input.pid)
  return {
    caffeinate: {
      command: CAFFEINATE,
      args: ['-i', '-w', pid],
    },
    taskPolicy: {
      command: TASKPOLICY,
      args: ['-t', TASK_QOS_TIER, '-l', TASK_QOS_TIER, '-p', pid],
    },
  }
}

export function startTaskProtection(
  pid: number,
  runtime: TaskProtectionRuntime = {},
): TaskProtectionPlan | null {
  const plan = taskProtectionPlan({ pid, platform: runtime.platform ?? process.platform })
  if (plan === null) return null

  // 测试里的假 CLI 也会经过真实 execute 路径；没有显式注入时不能碰系统保护进程。
  if (runtime.spawn === undefined && isTestProcess(runtime.env ?? process.env)) return null

  const doSpawn = runtime.spawn ?? spawn
  const isAlive = runtime.isProcessAlive ?? defaultIsProcessAlive

  const run = (label: string, command: TaskProtectionCommand): void => {
    let reported = false
    const warn = (reason: string): void => {
      if (reported || !isAlive(pid)) return
      reported = true
      runtime.onWarning?.(`macOS ${label}未生效：${reason}。CLI 任务仍会继续运行。`)
    }

    try {
      const helper = doSpawn(command.command, [...command.args], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      helper.once('error', (error: Error) => warn(`无法启动（${errorDetail(error)}）`))
      helper.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        if (code === 0 && signal === null) return
        const reason = code === null ? `被信号 ${signal ?? '未知'} 终止` : `异常退出（退出码 ${code}）`
        warn(reason)
      })
      helper.unref()
    } catch (error) {
      warn(`无法启动（${errorDetail(error)}）`)
    }
  }

  run('空闲睡眠保护（caffeinate）', plan.caffeinate)
  run('后台调度保护（taskpolicy）', plan.taskPolicy)
  return plan
}
