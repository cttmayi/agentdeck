import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  JsonRpcServerError,
  JsonRpcTransport,
  OVERLOAD_ERROR_CODE,
} from './jsonrpc-transport.ts'

/**
 * 帧层的测试：只测"帧"，不测业务。用一个内存"对讲机"——write 回调把帧收集
 * 起来，测试手工 push 服务端的响应/通知帧。真实协议形状（方法名、错误码）见
 * `codex-descriptor.ts` 与 `unverifiedFields()`。
 */

interface Harness {
  transport: JsonRpcTransport
  sent: unknown[]
  notifications: Array<{ method: string; params: unknown }>
  unparsable: string[]
  serverRequests: Array<{ id: number; method: string; params: unknown; respond: (r: unknown) => void }>
}

function makeHarness(opts: { maxRetries?: number; retryDelayMs?: number } = {}): Harness {
  const h: Harness = {
    sent: [],
    notifications: [],
    unparsable: [],
    serverRequests: [],
    transport: undefined as unknown as JsonRpcTransport,
  }
  h.transport = new JsonRpcTransport(
    {
      onNotification: (method, params) => h.notifications.push({ method, params }),
      onUnparsableLine: (line) => h.unparsable.push(line),
      onServerRequest: (id, method, params, respond) => h.serverRequests.push({ id, method, params, respond }),
      // exactOptionalPropertyTypes：显式 undefined 会把"没传"变成"传了 undefined"
      ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
      ...(opts.retryDelayMs !== undefined ? { retryDelayMs: opts.retryDelayMs } : {}),
    },
    (frame) => h.sent.push(frame),
  )
  return h
}

/** 从 harness 收到的帧里找第一帧并返回其 id（假定测试顺序发送）。 */
function firstId(h: Harness): number {
  const frame = h.sent[0] as { id?: number }
  assert.ok(typeof frame?.id === 'number', '第一帧应是带 id 的请求')
  return frame.id as number
}

/**
 * 轮询等到条件成立（最多 1 秒）。
 *
 * 为什么要它：重发/收尾这类"等对方动手"的环节**不该用固定睡眠**——整机满负荷时那几毫秒
 * 完全不够，断言就会假红（见下面 -32001 那条的注释）。
 */
async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000
  while (!predicate()) {
    if (Date.now() > deadline) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

describe('JsonRpcTransport（JSON-RPC 2.0 帧层）', () => {
  test('★ 请求 → 响应按 id 匹配并 resolve', async () => {
    const h = makeHarness()
    const p = h.transport.request('initialize', { clientInfo: { name: 'agentdeck' } })
    const id = firstId(h)
    h.transport.push(JSON.stringify({ id, result: { userAgent: 'codex/fake' } }))
    await assert.doesNotReject(p)
    assert.deepEqual(await p, { userAgent: 'codex/fake' })
  })

  test('★ 响应带 error → reject 成 JsonRpcServerError（保留 code 与 message）', async () => {
    const h = makeHarness()
    const p = h.transport.request('thread/resume', { threadId: 'thr_missing' })
    const id = firstId(h)
    h.transport.push(JSON.stringify({ id, error: { code: -32602, message: 'thread not found: thr_missing' } }))
    await assert.rejects(p, (err: unknown) => {
      assert.ok(err instanceof JsonRpcServerError)
      assert.equal((err as JsonRpcServerError).code, -32602)
      assert.match((err as JsonRpcServerError).message, /thread not found/)
      return true
    })
  })

  /**
   * ★ 分批第 227 批（三平台兼容）：**行尾可能带 `\r`**。
   *
   * 真 Windows 上 CLI 往 stdout 写的是 CRLF。`process-tree` 用
   * `readline({crlfDelay: Infinity})` 把 `\r\n` 当一个行尾 ⇒ 正常情况下到不了这里。
   * 但这条要在**帧层**自己兜住：读行的实现某天被换掉（比如改成自己按 `\n` 切），
   * 带 `\r` 的帧会在 `JSON.parse` 处变成"不可解析"，而表现是**整条 run 判失败**、
   * 原因指向"模型输出坏了"——离真正的原因隔了三层。
   * JSON.parse 本身容忍尾随空白，所以这里钉的是"确实被容忍、并计入正常帧"。
   */
  test('★★ 行尾带 \\r（CRLF）的帧也照常解析，不算"不可解析"', () => {
    const h = makeHarness()
    h.transport.push('{"method":"turn/started","params":{}}\r')
    assert.equal(h.unparsable.length, 0, '带 \\r 的帧不该进"不可解析"')
    assert.deepEqual(h.notifications, [{ method: 'turn/started', params: {} }])
  })

  test('★ 无 id 的入站帧 → onNotification', () => {
    const h = makeHarness()
    h.transport.push(JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage' } } }))
    assert.equal(h.notifications.length, 1)
    assert.equal(h.notifications[0]!.method, 'item/completed')
  })

  test('★ server → client 的请求（带 id + method）→ onServerRequest，respond 回一帧', () => {
    const h = makeHarness()
    h.transport.push(
      JSON.stringify({ id: 200, method: 'item/commandExecution/requestApproval', params: { tool: 'command' } }),
    )
    assert.equal(h.serverRequests.length, 1)
    h.serverRequests[0]!.respond({ decision: 'decline' })
    assert.deepEqual(h.sent.at(-1), { id: 200, result: { decision: 'decline' } })
  })

  test('★ -32001 背压：重试后成功（maxRetries=2, 0 延迟）', async () => {
    let calls = 0
    const h = makeHarness({ maxRetries: 2, retryDelayMs: 0 })
    const p = h.transport.request('turn/start', {})
    const id = firstId(h)
    h.transport.push(JSON.stringify({ id, error: { code: OVERLOAD_ERROR_CODE, message: 'Server overloaded; retry later.' } }))
    calls++
    // 等服务端重发（第二次请求会落到 sent 里）
    //
    // ⚠️ 等**条件**，不是等一个固定时长：原来这里写 `await new Promise(r => setTimeout(r, 10))`，
    //   整机满负荷跑全量测试时那 10 ms 会把重发那一步挤后面去 ⇒ 断言拿到 `h.sent.length === 1`
    //   而红（2026-12 D422 那批全量跑撞到过一次，单独跑 11/11 全绿）。判据不能靠"10 毫秒够用"这种
    //   对负载的假设（同一条纪律在 D420 的探针判据里写过）。
    await until(() => h.sent.length === 2)
    assert.equal(h.sent.length, 2, '第一次失败后应重发一次')
    const id2 = (h.sent[1] as { id: number }).id
    h.transport.push(JSON.stringify({ id: id2, result: { turn: { id: 'turn_1' } } }))
    const result = await p
    assert.deepEqual(result, { turn: { id: 'turn_1' } })
    assert.equal(calls, 1)
  })

  test('★ -32001 重试次数耗尽 → 仍 reject', async () => {
    const h = makeHarness({ maxRetries: 1, retryDelayMs: 0 })
    const p = h.transport.request('turn/start', {})
    const id = firstId(h)
    h.transport.push(JSON.stringify({ id, error: { code: OVERLOAD_ERROR_CODE, message: 'Server overloaded; retry later.' } }))
    await new Promise((r) => setTimeout(r, 10))
    const id2 = (h.sent[1] as { id: number }).id
    h.transport.push(JSON.stringify({ id: id2, error: { code: OVERLOAD_ERROR_CODE, message: 'Server overloaded; retry later.' } }))
    await assert.rejects(p, (err: unknown) => {
      assert.ok(err instanceof JsonRpcServerError)
      assert.equal((err as JsonRpcServerError).code, OVERLOAD_ERROR_CODE)
      return true
    })
  })

  test('★ 超时 → reject（普通 Error，不是 JsonRpcServerError）', async () => {
    const h = makeHarness()
    const p = h.transport.request('initialize', {}, { timeoutMs: 20 })
    await assert.rejects(p, (err: unknown) => {
      assert.ok(err instanceof Error && !(err instanceof JsonRpcServerError))
      assert.match(err.message, /超时/)
      return true
    })
  })

  test('★ 坏行 / 未知形状 → onUnparsableLine（不崩、不计入通知）', () => {
    const h = makeHarness()
    h.transport.push('这不是 JSON')
    h.transport.push('{"id": "字符串id", "method": "x"}') // id 必须是 number
    h.transport.push('42') // 非对象
    assert.equal(h.notifications.length, 0)
    assert.equal(h.unparsable.length, 3)
  })

  test('★ 未知 id 的响应 → 忽略（可能是已超时的请求）', async () => {
    const h = makeHarness()
    h.transport.push(JSON.stringify({ id: 999, result: { x: 1 } }))
    assert.equal(h.sent.length, 0)
    await new Promise((r) => setTimeout(r, 10))
  })

  /**
   * ★ D414：进程没了 ⇒ 在途请求立刻失败，别等超时。
   *
   * 真机现场（`01M8S29HNHNCVD2WGN1YF7E3NS`）：codex 起不来时进程 250ms 就退出，
   * 而本层原来只在**超时**时拒绝 ⇒ 那条 initialize 白等满 60 秒，日志里写的是
   * 「超时——服务端没有响应」，真原因（stderr 那句 sqlite 初始化失败）被埋成一行状态。
   * 这条判据同时钉住"立刻失败"（超时设 30 秒，1 秒内必须已经失败）与"幂等"。
   */
  test('★★ D414：进程退出时在途请求立刻失败（不等超时），且可重复调用', async () => {
    const h = makeHarness()
    const p = h.transport.request('initialize', {}, { timeoutMs: 30_000 })
    assert.equal(h.transport.pendingCount, 1, '前提：确实有一条在途请求')
    const startedAt = Date.now()
    h.transport.rejectAll(new Error('codex 服务进程提前退出（exitCode=1）：sqlite 初始化失败'))
    await assert.rejects(p, (err: unknown) => {
      assert.ok(err instanceof Error && !(err instanceof JsonRpcServerError))
      assert.match(err.message, /提前退出/)
      assert.match(err.message, /sqlite 初始化失败/, '真原因要带出来，不能只说"没响应"')
      return true
    })
    assert.ok(Date.now() - startedAt < 1000, '必须是立刻失败，不是等 30 秒超时')
    assert.equal(h.transport.pendingCount, 0, '在途请求要被收干净')
    // 再叫一次（正常收尾时进程也会退出）不该抛、也不该有残留
    h.transport.rejectAll(new Error('又一次'))
    assert.equal(h.transport.pendingCount, 0)
  })
})
