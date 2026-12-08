/**
 * **一张候选入库的那一下**（2026-11，D327）。
 *
 * 三张候选卡片（智能体 / 编排 / 技能）原来各自写了一遍"发 POST、认失败、认出同名"：
 * 三份几乎逐字相同的代码，只有 URL、类型与**同名策略**不同——而后者是真差异
 * （编排可覆盖；技能分"装的东西不许覆盖 / 自己提炼的问一句"；智能体完全不覆盖）。
 *
 * 所以抽出来的是**共有的那一段**：
 *   · 组装 `POST /api/conversations/<id>/<endpoint>` 的 body（覆盖时带 `overwrite + existingId`）；
 *   · 把失败解析成**结构化的结果**（`status` / `code` / `existingId` / 一句人话）——
 *     读 `ApiError.body`，不 parse 错误文案（文案是给人看的，会改）；
 *   · **不碰界面**：不弹框、不 toast、不刷新 store、不跳页。这些都由调用方按各自的业务做，
 *     所以"同名要不要问人"这种差异不会跑到这里来长分支。
 *
 * ⚠️ 为什么不让服务端统一三种同名策略：它们的分歧是有理由的（覆盖一条外部装的技能等于
 *   改动别人的东西；覆盖一条编排会连带它的内建智能体）——统一只会把风险摊平。
 */

import { ApiError, api as realApi, type CandidateProblem } from './api.ts'

/** 共用这一段的三种入库端点（值就是路径最后那一段）。 */
export type AdoptEndpoint = 'agent-adopt' | 'workflow-adopt' | 'skill-adopt'

/** 调用的最小形状（测试注入假实现用；默认走真的 `api()`）。 */
export type AdoptRequest = (
  path: string,
  init: { method: 'POST'; body: string },
) => Promise<unknown>

export interface AdoptArgs {
  conversationId: string
  endpoint: AdoptEndpoint
  /** 候选目录名（`draft` 入口用；不给就按 `path` 走）。 */
  dir?: string
  /**
   * ★★ D492：扫描入口用**相对工作目录的路径**（任意位置），配 `via: 'scan'`。
   * 不传 `path`/`via` ⇒ 与改动前逐字相同（`{ dir }`）。
   */
  path?: string
  via?: 'draft' | 'scan'
  /** 覆盖时带的那一条（同名候选已经由调用方确认过）。 */
  overwriteId?: string
  /** 测试注入点。 */
  request?: AdoptRequest
}

/**
 * 成功 = `{ ok: true, body }`（`body` 是服务端那句 `{ agent }` / `{ workflow }` / `{ skill }`）；
 * 失败 = `{ ok: false, status, code, existingId, message }`——**调用方不用再判断错误类型**，
 * 只看 `code` 决定"问人还是照原话显示"。
 */
export type AdoptResult<T> =
  | { ok: true; body: T }
  | {
      ok: false
      status: number | null
      /** 服务端给的机器可读码（`workflow_name_taken` 之类；没有就是空串）。 */
      code: string
      /** 同名那条的 id（`code` 是"同名"那几族时才有）。 */
      existingId: string
      /** 给使用者看的一句（服务端原话优先）。 */
      message: string
    }

export async function adoptCandidate<T = unknown>(args: AdoptArgs): Promise<AdoptResult<T>> {
  const request: AdoptRequest =
    args.request ??
    ((path, init) => realApi<unknown>(path, init) as Promise<unknown>)
  /*
   * ★★ D492：扫描入口把 `dir` 换成 `path` + `via: 'scan'`（服务端据此不查「生成者」门槛）。
   * 其余（覆盖时带 `overwrite` + `existingId`）两条路一样。
   */
  const base =
    args.via === 'scan' ? { path: args.path ?? '', via: 'scan' } : { dir: args.dir ?? '' }
  const body =
    args.overwriteId === undefined ? base : { ...base, overwrite: true, existingId: args.overwriteId }
  try {
    const out = await request(
      `/api/conversations/${encodeURIComponent(args.conversationId)}/${args.endpoint}`,
      { method: 'POST', body: JSON.stringify(body) },
    )
    return { ok: true, body: out as T }
  } catch (err) {
    /*
     * 409 的两种语义服务端分得很清，所以这里**原样把码抬出来**交给调用方：
     *   · `*_name_installed` ⇒ 库里那条是装的，平台不覆盖外部内容（照原话显示）；
     *   · `*_name_taken`      ⇒ 库里那条是你自己造的（问一句"覆盖吗"，带 `existingId` 重发）。
     * 其余失败（校验不过 / 服务端 500）就是"把原话说给人看"。
     */
    const apiBody =
      err instanceof ApiError && err.status === 409
        ? (err.body as { code?: unknown; existing?: { id?: unknown } } | null)
        : null
    return {
      ok: false,
      status: err instanceof ApiError ? err.status : null,
      code: typeof apiBody?.code === 'string' ? apiBody.code : '',
      existingId: typeof apiBody?.existing?.id === 'string' ? apiBody.existing.id : '',
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * 候选有没有"确定错"（卡片按它置灰）。三张卡片的判据是同一句：
 * **只认 `level === 'error'`**——`warn` 是提示，不拦入库。
 */
export function hasBlockingProblem(problems: readonly CandidateProblem[]): boolean {
  return problems.some((p) => p.level === 'error')
}
