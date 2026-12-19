export const TASK_SYNC_INTERVAL_MS = 5_000

export interface TaskSyncTimers {
  setTimeout: (callback: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

export interface TaskSyncOptions {
  refresh: () => Promise<unknown>
  isVisible?: () => boolean
  intervalMs?: number
  timers?: TaskSyncTimers
}

export interface TaskSync {
  start: () => void
  syncNow: () => void
  pause: () => void
  stop: () => void
}

const defaultTimers: TaskSyncTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export function createTaskSync(options: TaskSyncOptions): TaskSync {
  const timers = options.timers ?? defaultTimers
  const intervalMs = options.intervalMs ?? TASK_SYNC_INTERVAL_MS
  const isVisible = options.isVisible ?? (() => true)
  let timer: unknown = null
  let inFlight: Promise<void> | null = null
  let stopped = false

  function cancelScheduled(): void {
    if (timer === null) return
    timers.clearTimeout(timer)
    timer = null
  }

  function scheduleNext(): void {
    if (stopped || timer !== null || !isVisible()) return
    timer = timers.setTimeout(() => {
      timer = null
      void refreshNow()
    }, intervalMs)
  }

  function refreshNow(): Promise<void> {
    if (stopped || !isVisible()) {
      cancelScheduled()
      return Promise.resolve()
    }
    cancelScheduled()
    if (inFlight !== null) return inFlight

    const pending = Promise.resolve()
      .then(() => options.refresh())
      .then(
        () => undefined,
        () => undefined,
      )
    inFlight = pending
    void pending.then(() => {
      if (inFlight === pending) inFlight = null
      scheduleNext()
    })
    return pending
  }

  return {
    start: () => {
      stopped = false
      void refreshNow()
    },
    syncNow: () => {
      void refreshNow()
    },
    pause: cancelScheduled,
    stop: () => {
      stopped = true
      cancelScheduled()
    },
  }
}
