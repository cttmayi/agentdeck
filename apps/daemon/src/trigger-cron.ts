import { Cron } from 'croner'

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
 * 只懂表单生成的几种；其它表达式显示原文，不假装看懂。
 */
export function describeCron(expr: string): string {
  const value = expr.trim()
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(value)
  if (daily) return `每天 ${pad2(daily[2]!)}:${pad2(daily[1]!)}`
  const weekly = /^(\d{1,2}) (\d{1,2}) \* \* (1-5|[0-7](?:,[0-7])*)$/.exec(value)
  if (weekly) {
    if (weekly[3]! === '1-5') {
      return `工作日（周一至周五）${pad2(weekly[2]!)}:${pad2(weekly[1]!)}`
    }
    const names = weekly[3]!.split(',').map((n) => weekdayName(Number(n)))
    return `每周 ${names.join('、')} ${pad2(weekly[2]!)}:${pad2(weekly[1]!)}`
  }
  const monthly = /^(\d{1,2}) (\d{1,2}) (L|\d{1,2}) \* \*$/.exec(value)
  if (monthly) {
    if (monthly[3]! === 'L') {
      return `每月最后一天 ${pad2(monthly[2]!)}:${pad2(monthly[1]!)}`
    }
    return `每月 ${Number(monthly[3]!)} 日 ${pad2(monthly[2]!)}:${pad2(monthly[1]!)}`
  }
  const everyMin = /^\*\/(\d{1,3}) \* \* \* \*$/.exec(value)
  if (everyMin) return `每 ${everyMin[1]!} 分钟`
  const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(value)
  if (hourly) return `每小时 ${pad2(hourly[1]!)} 分`
  return value
}

function pad2(value: string): string {
  return value.padStart(2, '0')
}

function weekdayName(value: number): string {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][((value % 7) + 7) % 7] ?? String(value)
}
