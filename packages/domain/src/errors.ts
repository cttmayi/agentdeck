/**
 * 领域错误。
 *
 * 每个错误都带一个**机器可读的 code**——因为本项目的错误不只是给人看的。
 * 只给自然语言消息会让上层只能靠字符串匹配来分支，那是隐患。
 *
 * ⚠️ 2026-11（D297）：这张码表原来有 7 个码，其中 6 个**一个构造点都没有**——
 *   `REVIEWER_MUST_DIFFER`（INV-1~3）、`CHAIN_DEPTH_EXCEEDED`、`CHAIN_CYCLE_DETECTED`
 *   （INV-14/15）、`UNKNOWN_ACTION_TYPE`（INV-9）全是"审核 / 动作 / 回路"那三套能力的码，
 *   那三套随 D122–D129 退场；另外 `NOT_FOUND` / `CONFLICT` 从来没有生产者（"找不到实体"
 *   在 daemon 里一直是路由自己回 404 文案，不走领域错误）。
 *
 *   全仓（含 apps / 各适配器 / 测试）只构造过 `IllegalTransition`（`state/run.ts` 那一处，
 *   以及 `reconcile.ts` 重建状态时的同一处判断）。**留着一整张"看起来在用"的码表，
 *   最坏的结果是后来的我照着它去写分支**——本仓库最常见的缺陷就是这个形状。
 *   真要用新的码，加回来只是三行的事，而且到那天它天然有构造点。
 *
 *   ⚠️ 顺带一提：`ReviewerMustDifferError` 类也一起删了——`review/distinct.ts`
 *   （它唯一的抛出点）早在 D125 就没了，类留在那儿只是 30 行看起来很重要的死代码。
 */

export const DomainErrorCode = {
  /** 状态机非法转移。 */
  IllegalTransition: 'ILLEGAL_TRANSITION',
  /** 团队聚合不变量被破坏（容量、权限、目标或消息规则）。 */
  TeamRule: 'TEAM_RULE',
} as const

export type DomainErrorCode = (typeof DomainErrorCode)[keyof typeof DomainErrorCode]

export class DomainError extends Error {
  readonly code: DomainErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(
    code: DomainErrorCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'DomainError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

/** 状态机非法转移。 */
export class IllegalTransitionError extends DomainError {
  constructor(entity: string, from: string, to: string) {
    super(
      DomainErrorCode.IllegalTransition,
      `${entity} 状态不能从 ${from} 转移到 ${to}`,
      { entity, from, to },
    )
    this.name = 'IllegalTransitionError'
  }
}

export class TeamRuleError extends DomainError {
  constructor(rule: string, message: string, details: Record<string, unknown> = {}) {
    super(DomainErrorCode.TeamRule, message, { rule, ...details })
    this.name = 'TeamRuleError'
  }
}
