import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TriggerDelivery } from './trigger-service-model.ts'
import {
  encodeTriggerServiceResponseV1,
  parseTriggerServiceHeartbeatV1,
  parseTriggerServiceRequestV1,
  triggerServiceProtocol,
} from './trigger-service-protocol.ts'

test('协议 v1 的触发请求报文和字段归一化保持固定', () => {
  const raw = JSON.parse(`{
    "requestId": "event-2026-12-30-001",
    "occurredAt": "2026-12-30T08:30:00.000Z",
    "taskKey": "repository:acme/service:pr:42",
    "title": "检查新提交",
    "task": "请检查本次提交是否影响发布。",
    "data": {"sha": "abc123", "labels": ["release"]},
    "execution": {
      "agentId": "reviewer",
      "workDir": "/workspace/acme-service",
      "whenBusy": "queue"
    }
  }`) as unknown

  assert.deepEqual(parseTriggerServiceRequestV1(raw), {
    ok: true,
    value: {
      requestId: 'event-2026-12-30-001',
      occurredAt: '2026-12-30T08:30:00.000Z',
      taskKey: 'repository:acme/service:pr:42',
      title: '检查新提交',
      task: '请检查本次提交是否影响发布。',
      data: { sha: 'abc123', labels: ['release'] },
      execution: {
        agentId: 'reviewer',
        workDir: '/workspace/acme-service',
        whenBusy: 'queue',
      },
    },
  })
})

test('协议 v1 的触发请求拒绝旧协议字段', () => {
  const result = parseTriggerServiceRequestV1({
    requestId: 'event-1',
    occurredAt: '2026-12-30T08:30:00.000Z',
    title: '旧请求',
    task: '不能继续使用旧字段。',
    execution: { agentId: 'reviewer', resumeMode: 'resume' },
  })

  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /execution\.resumeMode 已移除/)
})

test('协议 v1 的心跳与成功响应结构保持固定', () => {
  assert.deepEqual(parseTriggerServiceHeartbeatV1({
    state: 'degraded',
    message: '上游暂时不可用',
    metrics: { checked: 12, pending: 3 },
    lastCheckCompletedAt: '2026-12-30T08:30:00.000Z',
    nextCheckAt: 1798610400000,
  }), {
    ok: true,
    value: {
      state: 'degraded',
      message: '上游暂时不可用',
      metrics: { checked: 12, pending: 3 },
      lastCheckCompletedAt: Date.parse('2026-12-30T08:30:00.000Z'),
      nextCheckAt: 1798610400000,
    },
  })

  const delivery: TriggerDelivery = {
    id: 'delivery-1',
    serviceId: 'review-service',
    requestId: 'event-1',
    idempotencyKey: 'event-1',
    receivedAt: 1,
    request: {
      requestId: 'event-1',
      occurredAt: '2026-12-30T08:30:00.000Z',
      title: '检查新提交',
      task: '请检查本次提交。',
      execution: { agentId: 'reviewer' },
    },
    agentId: 'reviewer',
    agentName: '审查助手',
    state: 'skipped',
    issueId: 'issue-7',
    runId: 'run-9' as TriggerDelivery['runId'],
    error: null,
    queueReason: null,
    skipReason: 'run_already_active',
    attempts: 1,
    updatedAt: 2,
  }

  assert.deepEqual(encodeTriggerServiceResponseV1(delivery), {
    deliveryId: 'delivery-1',
    state: 'skipped',
    taskId: 'issue-7',
    runId: 'run-9',
    queueReason: null,
    skipReason: 'run_already_active',
  })
  assert.deepEqual(encodeTriggerServiceResponseV1(delivery, true), {
    deliveryId: 'delivery-1',
    state: 'skipped',
    taskId: 'issue-7',
    runId: 'run-9',
    queueReason: null,
    skipReason: 'run_already_active',
    duplicate: true,
  })
})

test('协议版本只分发到已实现的固定版本', () => {
  assert.equal(triggerServiceProtocol(1).version, 1)
  assert.throws(
    () => triggerServiceProtocol(2),
    /当前平台不支持触发服务协议版本 2/,
  )
})
