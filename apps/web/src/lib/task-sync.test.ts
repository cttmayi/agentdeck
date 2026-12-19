import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createTaskSync, type TaskSyncTimers } from './task-sync.ts'

interface ScheduledTimer {
  callback: () => void
  ms: number
  cleared: boolean
}

function manualTimers(): { timers: TaskSyncTimers; scheduled: ScheduledTimer[] } {
  const scheduled: ScheduledTimer[] = []
  return {
    scheduled,
    timers: {
      setTimeout: (callback, ms) => {
        const timer: ScheduledTimer = { callback, ms, cleared: false }
        scheduled.push(timer)
        return timer
      },
      clearTimeout: (handle) => {
        const timer = handle as ScheduledTimer
        timer.cleared = true
      },
    },
  }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve()
}

describe('task sync', () => {
  test('refreshes immediately, then recursively schedules the next snapshot', async () => {
    const { timers, scheduled } = manualTimers()
    let refreshes = 0
    const sync = createTaskSync({
      refresh: async () => {
        refreshes += 1
      },
      intervalMs: 5_000,
      timers,
    })

    sync.start()
    await settle()
    assert.equal(refreshes, 1)
    assert.equal(scheduled.length, 1)
    assert.equal(scheduled[0]?.ms, 5_000)

    scheduled[0]?.callback()
    await settle()
    assert.equal(refreshes, 2)
    assert.equal(scheduled.length, 2)
    assert.equal(scheduled[1]?.ms, 5_000)
  })

  test('focus refresh coalesces an in-flight refresh and replaces the pending poll', async () => {
    const { timers, scheduled } = manualTimers()
    let refreshes = 0
    let release!: () => void
    const sync = createTaskSync({
      refresh: () => {
        refreshes += 1
        if (refreshes === 1) {
          return new Promise<void>((resolve) => {
            release = resolve
          })
        }
        return Promise.resolve()
      },
      timers,
    })

    sync.start()
    await settle()
    assert.equal(refreshes, 1)
    assert.equal(scheduled.length, 0)

    sync.syncNow()
    await settle()
    assert.equal(refreshes, 1)

    release()
    await settle()
    sync.syncNow()
    await settle()

    assert.equal(refreshes, 2)
    assert.equal(scheduled[0]?.cleared, true)
    assert.equal(scheduled.filter((timer) => !timer.cleared).length, 1)
  })

  test('pauses while hidden and stops permanently when the page unmounts', async () => {
    const { timers, scheduled } = manualTimers()
    let visible = false
    let refreshes = 0
    const sync = createTaskSync({
      refresh: async () => {
        refreshes += 1
      },
      isVisible: () => visible,
      timers,
    })

    sync.start()
    await settle()
    assert.equal(refreshes, 0)
    assert.equal(scheduled.length, 0)

    visible = true
    sync.syncNow()
    await settle()
    assert.equal(refreshes, 1)
    sync.pause()
    assert.equal(scheduled.at(-1)?.cleared, true)

    sync.stop()
    sync.syncNow()
    await settle()
    assert.equal(refreshes, 1)
  })
})
