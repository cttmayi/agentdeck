import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  TRIGGER_SOURCE_DEFINITIONS,
  triggerSourceDefaults,
  triggerSourceDefinition,
  triggerTemplateVariables,
} from './trigger-source-definitions.ts'

test('触发器 UI 只保留三种来源，定时来源可按采集器切换默认并发策略', () => {
  assert.deepEqual(
    TRIGGER_SOURCE_DEFINITIONS.map((definition) => definition.kind),
    ['schedule', 'directory', 'webhook'],
  )
  assert.equal(triggerSourceDefinition('schedule').usesCron, true)
  assert.equal(triggerSourceDefaults('schedule').whenBusy, 'skip')
  assert.equal(triggerSourceDefaults('schedule', true).whenBusy, 'queue')
  assert.equal(triggerSourceDefaults('directory', true).whenBusy, 'queue')
})

test('触发器模板只展示时间字段与目录文件变化字段，不暴露内部 ID 和触发计数', () => {
  const common = triggerTemplateVariables('schedule').map((variable) => variable.name)
  assert.deepEqual(common, ['date', 'time', 'weekday'])

  const directory = triggerTemplateVariables('directory').map((variable) => variable.name)
  assert.deepEqual(directory, [
    'date',
    'time',
    'weekday',
    'relativeDirectory',
    'changes',
    'added',
    'changed',
    'removed',
    'files',
  ])
  assert.equal(directory.includes('runId'), false)
  assert.equal(directory.includes('lastRunId'), false)
  assert.equal(directory.includes('count'), false)
})
