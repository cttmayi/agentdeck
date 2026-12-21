import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_DIRECTORY_INCLUDE_TEXT,
  DEFAULT_DIRECTORY_SETTLE_SECONDS,
  DEFAULT_TRIGGER_TASK_TEMPLATE,
  TRIGGER_SOURCE_DEFINITIONS,
  defaultTriggerTitleTemplate,
  directoryGroupProducesSub,
  millisecondsToSecondsInput,
  normalizeDirectoryGroupBy,
  parseDirectoryIncludeInput,
  secondsInputToMilliseconds,
  triggerSourceDefaults,
  triggerSourceDefinition,
  triggerTaskPlaceholderKey,
  triggerTaskTemplateToUi,
  triggerTemplateVariables,
  triggerTitleTemplateFromUi,
  triggerTitleTemplateToUi,
  triggerTitleVariables,
} from './trigger-source-definitions.ts'

test('新建任务模板默认值在界面显示为空，运行时回退到触发器名字', () => {
  assert.equal(DEFAULT_TRIGGER_TASK_TEMPLATE, '{{name}}')
  assert.equal(triggerTaskTemplateToUi(''), '')
  assert.equal(triggerTaskTemplateToUi('   '), '')
  assert.equal(triggerTaskTemplateToUi('{{name}}'), '')
  assert.equal(triggerTaskTemplateToUi('检查 {{payload}}'), '检查 {{payload}}')
})

test('目录高级设置用秒输入，接口继续用毫秒保存', () => {
  assert.equal(DEFAULT_DIRECTORY_SETTLE_SECONDS, 30)
  assert.equal(millisecondsToSecondsInput(30_000), 30)
  assert.equal(millisecondsToSecondsInput(2_500), 2.5)
  assert.equal(secondsInputToMilliseconds(30, 0, 30), 30_000)
  assert.equal(secondsInputToMilliseconds(2.5, 0, 30), 2_500)
  assert.equal(secondsInputToMilliseconds(0.01, 50, 5), 50)
  assert.equal(secondsInputToMilliseconds(Number.NaN, 0, 30), 30_000)
})

test('文件匹配默认留空，空白输入解析为空数组', () => {
  assert.equal(DEFAULT_DIRECTORY_INCLUDE_TEXT, '')
  assert.deepEqual(parseDirectoryIncludeInput(DEFAULT_DIRECTORY_INCLUDE_TEXT), [])
  assert.deepEqual(parseDirectoryIncludeInput(' \n*.log\n\n logs/*.log \n'), [
    '*.log',
    'logs/*.log',
  ])
})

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

test('目录分组兼容旧值，并决定标题里是否可以使用 sub', () => {
  assert.equal(normalizeDirectoryGroupBy('top-directory'), 'top-subdirectory')
  assert.equal(normalizeDirectoryGroupBy(undefined), 'top-subdirectory')
  assert.equal(normalizeDirectoryGroupBy('all'), 'all')
  assert.equal(normalizeDirectoryGroupBy('file'), 'file')
  assert.equal(directoryGroupProducesSub('all'), false)
  assert.equal(directoryGroupProducesSub('top-subdirectory'), true)
  assert.equal(directoryGroupProducesSub('file'), true)
})

test('新任务标题默认模板跟随来源、分组和处理方式', () => {
  assert.equal(
    defaultTriggerTitleTemplate({ kind: 'schedule', resumeMode: 'fresh' }),
    '{{name}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({ kind: 'schedule', resumeMode: 'resume' }),
    '{{name}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({ kind: 'webhook', resumeMode: 'fresh' }),
    '{{name}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'all',
      resumeMode: 'fresh',
    }),
    '{{name}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'top-subdirectory',
      resumeMode: 'resume',
    }),
    '{{name}} - {{sub}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'file',
      resumeMode: 'fresh',
    }),
    '{{name}} - {{sub}} - {{time}}',
  )
  assert.equal(
    defaultTriggerTitleTemplate({
      kind: 'directory',
      groupBy: 'top-subdirectory',
      resumeMode: 'fresh',
      hasSub: false,
    }),
    '{{name}} - {{time}}',
  )
})

test('标题变量按来源和目录分组提供，界面只使用单花括号', () => {
  assert.deepEqual(triggerTitleVariables('schedule'), ['name', 'time'])
  assert.deepEqual(triggerTitleVariables('webhook'), ['name', 'time'])
  assert.deepEqual(triggerTitleVariables('directory', 'all'), ['name', 'time'])
  assert.deepEqual(triggerTitleVariables('directory', 'top-subdirectory'), [
    'name',
    'sub',
    'time',
  ])
  assert.deepEqual(triggerTitleVariables('directory', 'file'), ['name', 'sub', 'time'])
  assert.equal(
    triggerTitleTemplateToUi('{{name}} - {{sub}} - {{time}}'),
    '{name} - {sub} - {time}',
  )
  assert.equal(
    triggerTitleTemplateFromUi('{name} - {sub} - {time}'),
    '{{name}} - {{sub}} - {{time}}',
  )
  assert.equal(
    triggerTitleTemplateFromUi('{{name}} - {{time}}'),
    '{{name}} - {{time}}',
  )
})

test('触发器模板按来源展示可用字段，不暴露内部运行 ID 和触发计数', () => {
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

  const webhook = triggerTemplateVariables('webhook').map((variable) => variable.name)
  assert.deepEqual(webhook, ['date', 'time', 'weekday', 'eventType', 'eventId'])

  const collector = triggerTemplateVariables('schedule', true).map((variable) => variable.name)
  assert.deepEqual(collector, ['date', 'time', 'weekday', 'eventType', 'eventId'])

  assert.equal(webhook.includes('runId'), false)
  assert.equal(webhook.includes('lastRunId'), false)
  assert.equal(webhook.includes('count'), false)
  assert.equal(directory.includes('runId'), false)
  assert.equal(directory.includes('lastRunId'), false)
  assert.equal(directory.includes('count'), false)

  assert.equal(triggerTaskPlaceholderKey('schedule'), 'schedules.taskPlaceholder')
  assert.equal(
    triggerTaskPlaceholderKey('schedule', true),
    'schedules.taskPlaceholderEvent',
  )
  assert.equal(
    triggerTaskPlaceholderKey('directory'),
    'schedules.taskPlaceholderDirectory',
  )
  assert.equal(triggerTaskPlaceholderKey('webhook'), 'schedules.taskPlaceholderEvent')
})
