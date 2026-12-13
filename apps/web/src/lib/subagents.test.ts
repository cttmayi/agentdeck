import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Identity } from './api.ts'
import { subagentConflictOf } from './subagents.ts'

function mkIdentity(overrides: Partial<Identity> = {}): Identity {
  return {
    runtimes: [
      { key: 'codex', command: 'codex', available: true, cliVersion: '0.157.1', evidence: 'verified', evidenceNote: null, sessionState: 'stateless', subagents: { kind: 'files', extension: 'toml' } },
      { key: 'claude', command: 'claude', available: true, cliVersion: '1.2.3', evidence: 'verified', evidenceNote: null, sessionState: 'stateful', subagents: { kind: 'files', extension: 'md' } },
    ],
    defaultRuntimeKey: '',
    currentRuntime: 'claude',
    ...overrides,
  } as Identity
}

describe('★ D530：编辑页的 subagent 冲突判定', () => {
  test('没有定义 ⇒ 不冲突（也不警告）', () => {
    assert.equal(subagentConflictOf([], 'claude', mkIdentity()), null)
    assert.equal(subagentConflictOf(undefined, 'claude', mkIdentity()), null)
  })

  test('定义全是 codex 格式、跑在 claude 上 ⇒ 冲突（智能体只能在 codex 上带 subagent 地工作）', () => {
    assert.deepEqual(subagentConflictOf(['pr_explorer.toml'], 'claude', mkIdentity()), {
      runtimeKey: 'claude',
    })
  })

  test('定义全是 claude 格式、跑在 codex 上 ⇒ 冲突（反过来也一样）', () => {
    assert.deepEqual(subagentConflictOf(['reviewer.md'], 'codex', mkIdentity()), {
      runtimeKey: 'codex',
    })
  })

  test('两种格式都有 ⇒ 不冲突（两边都能用上）', () => {
    assert.equal(
      subagentConflictOf(['pr_explorer.toml', 'reviewer.md'], 'claude', mkIdentity()),
      null,
    )
    assert.equal(
      subagentConflictOf(['pr_explorer.toml', 'reviewer.md'], 'codex', mkIdentity()),
      null,
    )
  })

  test("'default' 解析成全局默认（空 = 跟随侦测 = currentRuntime）", () => {
    const identity = mkIdentity({ defaultRuntimeKey: 'codex' })
    // default → codex ⇒ 全 toml 定义能用；全 md 定义冲突
    assert.equal(subagentConflictOf(['pr_explorer.toml'], 'default', identity), null)
    assert.deepEqual(subagentConflictOf(['reviewer.md'], 'default', identity), {
      runtimeKey: 'codex',
    })
    // 空 defaultRuntimeKey ⇒ 跟随侦测（currentRuntime = claude）⇒ 全 toml 冲突
    const follow = mkIdentity()
    assert.deepEqual(subagentConflictOf(['pr_explorer.toml'], 'default', follow), {
      runtimeKey: 'claude',
    })
  })

  test('runtime 没有 subagent 机制（kind none / 老 daemon 不带数据）⇒ 冲突或按不知道处理', () => {
    // 该 runtime 明确声明没有机制 ⇒ 冲突
    const none = mkIdentity({
      runtimes: [
        { key: 'generic', command: 'agent-cli', available: true, cliVersion: null, evidence: 'provisional', evidenceNote: '未验证', sessionState: 'stateless', subagents: { kind: 'none' } },
      ],
      defaultRuntimeKey: '',
      currentRuntime: 'generic',
    })
    assert.deepEqual(subagentConflictOf(['pr_explorer.toml'], 'generic', none), {
      runtimeKey: 'generic',
    })
    // 老 daemon 不下发 subagents ⇒ 界面按"不知道"处理（不警告，不能乱喊）
    const legacy = mkIdentity()
    delete (legacy.runtimes[0] as { subagents?: unknown }).subagents
    delete (legacy.runtimes[1] as { subagents?: unknown }).subagents
    assert.equal(subagentConflictOf(['pr_explorer.toml'], 'claude', legacy), null)
  })
})
