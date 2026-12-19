import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  TRIGGER_SOURCE_DEFINITIONS,
  triggerSourceDefaults,
  triggerSourceDefinition,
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
