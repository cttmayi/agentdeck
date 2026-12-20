import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  hasRunningExecute,
  latestRunWithWorkDir,
  taskRunDurationMs,
  taskRunLastText,
  taskRunSourceKey,
  taskRunToolCount,
  taskWorkbenchSourceKey,
} from './task-run.ts'

describe('task run timeline helpers', () => {
  test('historical runs without recorded input do not claim a source', () => {
    assert.equal(
      taskRunSourceKey({ trigger: 'schedule' }),
      'tasks.sourceUnknown',
    )
    assert.equal(taskRunSourceKey({ inputText: 'hello' }), 'tasks.sourceUnknown')
  })

  test('run triggers map to their user-facing source labels', () => {
    assert.equal(taskRunSourceKey({ trigger: 'assignment', inputText: 'x' }), null)
    assert.equal(taskRunSourceKey({ trigger: 'mention', inputText: 'x' }), 'tasks.sourceMention')
    assert.equal(taskRunSourceKey({ trigger: 'chat', inputText: 'x' }), 'tasks.sourceChat')
    assert.equal(taskRunSourceKey({ trigger: 'schedule', inputText: 'x' }), 'tasks.sourceSchedule')
    assert.equal(taskRunSourceKey({ trigger: 'directory', inputText: 'x' }), 'tasks.sourceDirectory')
    assert.equal(taskRunSourceKey({ trigger: 'webhook', inputText: 'x' }), 'tasks.sourceWebhook')
    assert.equal(taskRunSourceKey({ trigger: 'workflow', inputText: 'x' }), 'tasks.sourceWorkflow')
    assert.equal(taskRunSourceKey({ trigger: 'api', inputText: 'x' }), 'tasks.sourceApi')
    assert.equal(taskRunSourceKey({ trigger: 'internal', inputText: 'x' }), 'tasks.sourceInternal')
    assert.equal(taskRunSourceKey({ trigger: 'third_party', inputText: 'x' }), 'tasks.sourceThirdParty')
    assert.equal(taskRunSourceKey({ trigger: 'verdict_action', inputText: 'x' }), 'tasks.sourceVerdictAction')
    assert.equal(taskRunSourceKey({ trigger: 'future', inputText: 'x' }), 'tasks.sourceUnknown')
  })

  test('task cards keep the original issue source and recognize directory / Webhook runs', () => {
    assert.equal(
      taskWorkbenchSourceKey({
        issue: {
          source: { kind: 'directory', triggerId: 'dir-1', triggerName: '收件目录' },
        },
        latestExecuteRun: { trigger: 'assignment' },
      }),
      'tasks.sourceDirectory',
    )
    assert.equal(
      taskWorkbenchSourceKey({
        issue: {
          source: { kind: 'webhook', triggerId: 'hook-1', triggerName: '客户端接入' },
        },
        latestExecuteRun: { trigger: 'schedule' },
      }),
      'tasks.sourceWebhook',
    )
    assert.equal(
      taskWorkbenchSourceKey({
        issue: { source: null },
        latestExecuteRun: { trigger: 'directory' },
      }),
      'tasks.sourceDirectory',
    )
    assert.equal(
      taskWorkbenchSourceKey({
        issue: { source: null },
        latestExecuteRun: { trigger: 'assignment' },
      }),
      'tasks.workbenchSourceManual',
    )
  })

  test('duration prefers startedAt and falls back to queuedAt', () => {
    assert.equal(
      taskRunDurationMs({ queuedAt: 100, startedAt: 150, finishedAt: 450 }),
      300,
    )
    assert.equal(taskRunDurationMs({ queuedAt: 100, startedAt: null, finishedAt: 450 }), 350)
    assert.equal(taskRunDurationMs({ queuedAt: 100, startedAt: 120, finishedAt: null }), null)
    assert.equal(
      taskRunDurationMs({ queuedAt: 100, startedAt: 500, finishedAt: 450 }),
      0,
      'clock skew must not render a negative duration',
    )
  })

  test('tool count counts tool_use messages only', () => {
    assert.equal(
      taskRunToolCount([
        { type: 'text' },
        { type: 'tool_use' },
        { type: 'tool_result' },
        { type: 'tool_use' },
      ]),
      2,
    )
  })

  test('last text skips trailing tool and blank text messages', () => {
    assert.equal(
      taskRunLastText([
        { type: 'text', content: 'first' },
        { type: 'text', content: '  final  ' },
        { type: 'tool_use', content: 'ignored' },
        { type: 'text', content: '   ' },
      ]),
      '  final  ',
    )
    assert.equal(taskRunLastText([{ type: 'tool_use', content: 'ignored' }]), '')
  })

  test('only a non-terminal execute run counts as running', () => {
    assert.equal(
      hasRunningExecute([
        { kind: 'review', status: 'running' },
        { kind: 'execute', status: 'completed' },
      ]),
      false,
    )
    assert.equal(hasRunningExecute([{ kind: 'execute', status: 'queued' }]), true)
    assert.equal(hasRunningExecute([{ kind: 'execute', status: 'running' }]), true)
  })

  test('latest run with a usable work directory wins', () => {
    assert.equal(
      latestRunWithWorkDir([
        { runId: 'r1', workDir: '/old' },
        { runId: 'r2', workDir: null },
        { runId: 'r3', workDir: '' },
        { runId: 'r4', workDir: '/new' },
      ]),
      'r4',
    )
    assert.equal(latestRunWithWorkDir([{ runId: 'r1', workDir: null }]), null)
  })
})
