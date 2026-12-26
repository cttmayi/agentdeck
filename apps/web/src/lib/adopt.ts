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
 *   · 成功后**只做一件界面副作用**：重拉这一类候选对应的列表（智能体 / 编排 / 技能）。
 *     "同名要不要问人"、toast、跳页仍留给调用方——前三者三族相同，后三者各有业务差异。
 *
 * ⚠️ 为什么不让服务端统一三种同名策略：它们的分歧是有理由的（覆盖一条外部装的技能等于
 *   改动别人的东西；覆盖一条编排会连带它的内建智能体）——统一只会把风险摊平。
 */

import {
  ApiError,
  api as realApi,
  type CandidateProblem,
  type ExecCheckItem,
} from './api.ts'
import { loadSchedules } from './schedules.ts'
import { loadAgents, loadSkills } from './stores.ts'
import { loadWorkflows } from './workflows.ts'

/** 共用这一段的入库端点（值就是路径最后那一段）。 */
export type AdoptEndpoint =
  | 'agent-adopt'
  | 'workflow-adopt'
  | 'skill-adopt'
  | 'trigger-adopt'

/** 调用的最小形状（测试注入假实现用；默认走真的 `api()`）。 */
export type AdoptRequest = (
  path: string,
  init: { method: 'POST'; body: string },
) => Promise<unknown>

/**
 * 入库成功后要重拉的列表。
 *
 * ★ 2026-12：这张表就是"写动作成功后界面跟着数据走"的强制点（operations-discipline §8.6）。
 *   这次事故已经发生过三次，其中「确认生成智能体」那次根因就是调用方弹了 toast、忘了重拉。
 *   三张候选卡片曾经各写一遍 `await load…()`，而漏掉哪一行不会报错——现在由唯一的
 *   `adoptCandidate()` 按端点重拉，调用方即使忘了，也拿不到旧列表。
 */
const RELOAD_AFTER_ADOPT: Record<AdoptEndpoint, () => Promise<unknown>> = {
  'agent-adopt': loadAgents,
  'workflow-adopt': loadWorkflows,
  'skill-adopt': loadSkills,
  'trigger-adopt': loadSchedules,
}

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
      /** 机械定检逐项失败；其它失败为空数组。 */
      items: ExecCheckItem[]
    }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseExecCheckItems(value: unknown): ExecCheckItem[] {
  if (!Array.isArray(value)) return []
  const items: ExecCheckItem[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const { kind, target, status, detail } = entry
    if (
      typeof kind !== 'string' ||
      typeof target !== 'string' ||
      typeof detail !== 'string' ||
      (status !== 'ok' && status !== 'fail' && status !== 'skipped' && status !== 'note')
    ) {
      continue
    }
    items.push({ kind, target, status, detail })
  }
  return items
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
    /*
     * 先让列表跟上服务端，再把成功结果交给调用方。
     * `load…()` 与其它写动作一样把失败记进资源状态（不抛），所以重拉失败不会把
     * 这次**已经成功**的写动作误报成失败。
     */
    await RELOAD_AFTER_ADOPT[args.endpoint]()
    return { ok: true, body: out as T }
  } catch (err) {
    /*
     * 409 的两种语义服务端分得很清，所以这里**原样把码抬出来**交给调用方：
     *   · `*_name_installed` ⇒ 库里那条是装的，平台不覆盖外部内容（照原话显示）；
     *   · `*_name_taken`      ⇒ 库里那条是你自己造的（问一句"覆盖吗"，带 `existingId` 重发）。
     * 其余失败（校验不过 / 服务端 500）就是"把原话说给人看"。
     */
    const apiBody = err instanceof ApiError && isRecord(err.body) ? err.body : null
    const code = typeof apiBody?.code === 'string' ? apiBody.code : ''
    const existing = isRecord(apiBody?.existing) ? apiBody.existing : null
    return {
      ok: false,
      status: err instanceof ApiError ? err.status : null,
      code,
      existingId: typeof existing?.id === 'string' ? existing.id : '',
      message: err instanceof Error ? err.message : String(err),
      items: code === 'exec_check_failed' ? parseExecCheckItems(apiBody?.items) : [],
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
