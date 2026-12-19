#!/usr/bin/env node
import { readFile, rm } from 'node:fs/promises'
import {
  appendAppUpdateLog,
  performAppUpdateSwap,
  validateAppUpdatePlan,
  writeAppUpdateResult,
  type AppUpdatePlan,
} from './app-update-swap.ts'

async function main(): Promise<number> {
  const planPath = process.argv[2]
  if (planPath === undefined || planPath === '') {
    process.stderr.write('缺少更新计划路径\n')
    return 2
  }

  let plan: AppUpdatePlan | null = null
  try {
    plan = validateAppUpdatePlan(JSON.parse(await readFile(planPath, 'utf8')) as unknown)
    await appendAppUpdateLog(plan.logPath, `开始更新 ${plan.oldVersion} → ${plan.targetVersion}，等待 pid ${plan.pid} 退出`)
    await performAppUpdateSwap(plan)
    await appendAppUpdateLog(plan.logPath, `已启动 AgentDeck ${plan.targetVersion}`)
    await writeAppUpdateResult(plan.resultPath, {
      status: 'restarted',
      oldVersion: plan.oldVersion,
      targetVersion: plan.targetVersion,
      at: Date.now(),
    }).catch(() => {})
    await rm(plan.transactionDir, { recursive: true, force: true }).catch(() => {})
    return 0
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (plan !== null) {
      await appendAppUpdateLog(plan.logPath, `更新失败：${message}`).catch(() => {})
      await writeAppUpdateResult(plan.resultPath, {
        status: 'failed',
        oldVersion: plan.oldVersion,
        targetVersion: plan.targetVersion,
        at: Date.now(),
        error: message,
      }).catch(() => {})
      await rm(plan.transactionDir, { recursive: true, force: true }).catch(() => {})
    }
    process.stderr.write(`AgentDeck 更新失败：${message}\n`)
    return 1
  }
}

const code = await main()
if (code !== 0) process.exit(code)
