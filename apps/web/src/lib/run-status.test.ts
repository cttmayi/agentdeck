import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runJustFinished } from './run-status.ts'

/*
 * ★ D317（使用者："运行完毕没有刷新"）：编排运行画面靠 `runJustFinished` 决定该不该把
 *   **工作目录那一栏**重取一次。这条规则两个方向的错都很容易犯，所以四个方向都量：
 *     · 判宽了（只要这一拍是终态就重取）⇒ 每 2 秒轮询都把使用者展开的目录收回一次；
 *     · 判窄了（只认 `running → completed`）⇒ 打开一条早已跑完的 run 时那次重取没了。
 */
test('★★ 刚跑完 = 上一拍不是终态、这一拍是终态（含"上一拍还不知道"）', () => {
  // ① 正常跃迁：跑着 → 跑完
  assert.equal(runJustFinished('running', 'completed'), true)
  // ② 打开时它已经跑完了（上一拍是 undefined / 没取到）
  assert.equal(runJustFinished(undefined, 'completed'), true)
  assert.equal(runJustFinished(null, 'failed'), true)
  // ③ 一直是终态：每 2 秒重取一次会把展开的目录一直收回（这是"判宽"的那个错）
  assert.equal(runJustFinished('completed', 'completed'), false)
  // ④ 还在跑：不重取
  assert.equal(runJustFinished('running', 'running'), false)
  assert.equal(runJustFinished(undefined, 'running'), false)
  // ⑤ 终态 → 非终态（不可能，但规则上也不该触发）
  assert.equal(runJustFinished('completed', 'running'), false)
})
