#!/usr/bin/env node
/**
 * 查看并清理 GitHub Release，防止历史版本无限堆积。
 *
 * 默认策略是分开保留最近的正式版与预发布版；草稿、非语义化版本 tag，以及 GitHub
 * 当前标记为 latest 的 Release 永不删除。`prune` 默认只显示计划，只有显式 `--apply`
 * 才真的删除 Release，并默认连同远端 tag 一起删掉，避免 Releases 少了、tags 却继续堆积。
 *
 * 用法：
 *
 *   pnpm run releases list
 *   pnpm run releases prune                         # 预览默认策略
 *   pnpm run releases prune --apply                 # 真的删除
 *   pnpm run releases prune --keep-stable 6 --keep-prerelease 2 --apply
 */

import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  RELEASE_REPOSITORY,
  compareReleaseVersions,
  parseReleaseVersion,
  releaseTag,
} from './github-release-source.mjs'
import { isRetryableHttpStatus, retryOperation } from './retry.mjs'

export const DEFAULT_KEEP_STABLE = 10
export const DEFAULT_KEEP_PRERELEASE = 3

const API_BASE = `https://api.github.com/repos/${RELEASE_REPOSITORY}`
const MAX_RELEASE_PAGES = 50
const PAGE_SIZE = 100

export class ReleaseManagementError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ReleaseManagementError'
  }
}

export function parseReleasesArgs(argv) {
  const out = {
    command: null,
    keepStable: DEFAULT_KEEP_STABLE,
    keepPrerelease: DEFAULT_KEEP_PRERELEASE,
    apply: false,
    keepTags: false,
    help: false,
  }
  const numberValue = (flag, raw) => {
    if (!/^\d+$/.test(raw ?? '')) throw new Error(`${flag} 要一个非负整数`)
    return Number(raw)
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') continue
    if (out.command === null && !arg.startsWith('-')) {
      if (arg !== 'list' && arg !== 'prune') {
        throw new Error(`不认识的子命令：${arg}（可用：list、prune）`)
      }
      out.command = arg
      continue
    }
    if (arg === '--keep-stable') {
      out.keepStable = numberValue(arg, argv[index + 1])
      index += 1
      continue
    }
    if (arg.startsWith('--keep-stable=')) {
      out.keepStable = numberValue('--keep-stable', arg.slice('--keep-stable='.length))
      continue
    }
    if (arg === '--keep-prerelease') {
      out.keepPrerelease = numberValue(arg, argv[index + 1])
      index += 1
      continue
    }
    if (arg.startsWith('--keep-prerelease=')) {
      out.keepPrerelease = numberValue('--keep-prerelease', arg.slice('--keep-prerelease='.length))
      continue
    }
    if (arg === '--apply') out.apply = true
    else if (arg === '--keep-tags') out.keepTags = true
    else if (arg === '--help' || arg === '-h') out.help = true
    else throw new Error(`不认识的参数：${arg}`)
  }
  if (out.keepStable < 1) throw new Error('--keep-stable 至少是 1：最新正式版必须保留')
  if (out.command === 'list' && (out.apply || out.keepTags)) {
    throw new Error('list 只查看版本；删除请用 pnpm run releases prune --apply')
  }
  return out
}

function normalizeRecord(release) {
  const id = release?.id === undefined || release?.id === null ? null : String(release.id)
  const tag = typeof release?.tag_name === 'string' ? release.tag_name.trim() : ''
  const publishedAt = typeof release?.published_at === 'string' ? release.published_at : null
  const base = { id, tag, publishedAt }
  if (release?.draft === true) return { ...base, kind: 'ignored', reason: 'draft' }
  if (id === null || tag === '') return { ...base, kind: 'ignored', reason: 'missing-identity' }
  let parsed
  try {
    parsed = parseReleaseVersion(tag)
  } catch {
    return { ...base, kind: 'ignored', reason: 'non-version' }
  }
  if (tag !== releaseTag(parsed.version)) {
    return { ...base, kind: 'ignored', reason: 'non-version' }
  }
  const prerelease = release?.prerelease === true || parsed.prerelease.length > 0
  return {
    ...base,
    kind: prerelease ? 'prerelease' : 'stable',
    version: parsed.version,
  }
}

function newestFirst(left, right) {
  const versionOrder = compareReleaseVersions(right.version, left.version)
  if (versionOrder !== 0) return versionOrder
  return String(right.publishedAt ?? '').localeCompare(String(left.publishedAt ?? ''))
}

/**
 * 把 GitHub 返回的 Release 分为保留、待删和忽略三类。
 *
 * `latestTag` 来自 `GET /releases/latest`。即使它与语义化版本排序得到的最新版不同，
 * 也会额外保护它——GitHub 的 latest 指针永远不能被这个清理器删掉。
 */
export function planReleasePrune(releases, options = {}) {
  const keepStable = options.keepStable ?? DEFAULT_KEEP_STABLE
  const keepPrerelease = options.keepPrerelease ?? DEFAULT_KEEP_PRERELEASE
  if (!Number.isInteger(keepStable) || keepStable < 1) throw new Error('keepStable 至少是 1')
  if (!Number.isInteger(keepPrerelease) || keepPrerelease < 0) {
    throw new Error('keepPrerelease 不能小于 0')
  }

  const records = releases.map(normalizeRecord)
  const managed = records.filter((record) => record.kind === 'stable' || record.kind === 'prerelease')
  const ignored = records.filter((record) => record.kind === 'ignored')
  const stable = managed.filter((record) => record.kind === 'stable').sort(newestFirst)
  const prerelease = managed.filter((record) => record.kind === 'prerelease').sort(newestFirst)

  const stableKept = stable.slice(0, keepStable)
  const prereleaseKept = prerelease.slice(0, keepPrerelease)
  const keptIds = new Set([...stableKept, ...prereleaseKept].map((record) => record.id))
  const protectedLatest =
    typeof options.latestTag === 'string'
      ? managed.find((record) => record.tag === options.latestTag) ?? null
      : null
  if (protectedLatest !== null) {
    keptIds.add(protectedLatest.id)
    if (protectedLatest.kind === 'stable') {
      if (!stableKept.some((record) => record.id === protectedLatest.id)) stableKept.push(protectedLatest)
    } else if (!prereleaseKept.some((record) => record.id === protectedLatest.id)) {
      prereleaseKept.push(protectedLatest)
    }
  }

  return {
    stableKept: stableKept.sort(newestFirst),
    prereleaseKept: prereleaseKept.sort(newestFirst),
    protectedLatest,
    delete: managed.filter((record) => !keptIds.has(record.id)).sort((left, right) => {
      const order = compareReleaseVersions(left.version, right.version)
      return order !== 0 ? order : String(left.publishedAt ?? '').localeCompare(String(right.publishedAt ?? ''))
    }),
    ignored,
  }
}

function apiHeaders(token) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'AgentDeck',
    'x-github-api-version': '2022-11-28',
  }
  if (token !== null && token !== '') headers.authorization = `Bearer ${token}`
  return headers
}

function markHttpStatus(error, status) {
  error.status = status
  error.retryable = isRetryableHttpStatus(status)
  return error
}

async function apiJson(
  url,
  { token = null, fetchImpl = fetch, allowNotFound = false, retryOptions = {} } = {},
) {
  return retryOperation(async () => {
    const response = await fetchImpl(url, {
      headers: apiHeaders(token),
      signal: AbortSignal.timeout(30_000),
    })
    if (allowNotFound && response.status === 404) return null
    if (!response.ok) {
      const hint = response.status === 401 || response.status === 403 || response.status === 404
        ? '（检查令牌的 Contents 读写权限，或 GitHub API 限额）'
        : ''
      throw markHttpStatus(
        new ReleaseManagementError(`GitHub Release API 请求失败：HTTP ${response.status}${hint}`),
        response.status,
      )
    }
    const payload = await response.json()
    if (!Array.isArray(payload) && (payload === null || typeof payload !== 'object')) {
      throw new ReleaseManagementError('GitHub Release API 返回了无法识别的数据')
    }
    return payload
  }, retryOptions)
}

export async function listGithubReleases(options = {}) {
  const token = options.token ?? null
  const fetchImpl = options.fetchImpl ?? fetch
  const retryOptions = options.retryOptions ?? {}
  const releases = []
  for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
    const payload = await apiJson(`${API_BASE}/releases?per_page=${PAGE_SIZE}&page=${page}`, {
      token,
      fetchImpl,
      retryOptions,
    })
    if (!Array.isArray(payload)) throw new ReleaseManagementError('GitHub Release API 返回值不是数组')
    releases.push(...payload)
    if (payload.length < PAGE_SIZE) return releases
    if (page === MAX_RELEASE_PAGES) {
      throw new ReleaseManagementError(
        `Release 超过 ${MAX_RELEASE_PAGES * PAGE_SIZE} 条，拒绝在清单不完整时继续清理`,
      )
    }
  }
  return releases
}

export async function fetchLatestRelease(options = {}) {
  return apiJson(`${API_BASE}/releases/latest`, {
    token: options.token ?? null,
    fetchImpl: options.fetchImpl ?? fetch,
    allowNotFound: true,
    retryOptions: options.retryOptions ?? {},
  })
}

async function deleteApiObject(url, token, fetchImpl, retryOptions) {
  await retryOperation(async () => {
    const response = await fetchImpl(url, {
      method: 'DELETE',
      headers: apiHeaders(token),
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 204 || response.status === 404) return
    throw markHttpStatus(
      new ReleaseManagementError(`删除失败：HTTP ${response.status}`),
      response.status,
    )
  }, retryOptions)
}

export async function deleteGithubRelease({
  id,
  tag,
  token,
  cleanupTag = true,
  fetchImpl = fetch,
  retryOptions = {},
}) {
  if (!token) throw new ReleaseManagementError('删除 Release 需要 GH_TOKEN 或 GITHUB_TOKEN')
  if (id === null || typeof id !== 'string' || id === '') throw new Error('缺少 Release id')
  await deleteApiObject(
    `${API_BASE}/releases/${encodeURIComponent(id)}`,
    token,
    fetchImpl,
    retryOptions,
  )
  if (!cleanupTag) return
  const encodedTag = tag.split('/').map(encodeURIComponent).join('/')
  try {
    await deleteApiObject(
      `${API_BASE}/git/refs/tags/${encodedTag}`,
      token,
      fetchImpl,
      retryOptions,
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new ReleaseManagementError(`Release ${tag} 已删除，但 tag 删除失败：${detail}`)
  }
}

export async function applyReleaseDeletionPlan(plan, deleteRelease) {
  const deleted = []
  const failed = []
  for (const release of plan.delete) {
    try {
      await deleteRelease(release)
      deleted.push(release)
    } catch (error) {
      failed.push({ release, message: error instanceof Error ? error.message : String(error) })
    }
  }
  return { deleted, failed }
}

function formatPlan(plan, options) {
  const lines = [
    `策略：保留最近 ${options.keepStable} 个正式版、${options.keepPrerelease} 个预发布版；草稿与非版本 tag 不处理。`,
  ]
  const row = (status, record) => {
    const kind = record.kind === 'ignored' ? record.reason ?? 'ignored' : record.kind
    const date = record.publishedAt?.slice(0, 10) ?? '未发布'
    return `${status.padEnd(6)} ${String(kind).padEnd(11)} ${(record.tag || '(无 tag)').padEnd(24)} ${date}`
  }
  lines.push('状态    类型        版本/标签                发布时间')
  for (const record of plan.stableKept) lines.push(row('KEEP', record))
  for (const record of plan.prereleaseKept) lines.push(row('KEEP', record))
  for (const record of plan.delete) lines.push(row('DELETE', record))
  for (const record of plan.ignored) lines.push(row('IGNORE', record))
  if (plan.protectedLatest !== null) {
    lines.push(`GitHub latest：${plan.protectedLatest.tag}（永不删除）`)
  }
  return lines.join('\n')
}

function helpText() {
  return [
    '查看并清理 AgentDeck 的 GitHub Release',
    '',
    '  pnpm run releases list [选项]',
    '  pnpm run releases prune [选项]',
    '',
    '  list                    列出正式版、预发布版及默认保留策略下的待删项',
    '  prune                   预览待删除项；不加 --apply 不删除任何东西',
    '  --apply                 prune 时真的删除 Release（默认连同 tag）',
    '  --keep-tags             只删除 Release，保留对应的 git tag',
    '  --keep-stable <数量>    保留最近多少个正式版（默认 10，至少 1）',
    '  --keep-prerelease <数量> 保留最近多少个预发布版（默认 3）',
    '  -h, --help              显示本帮助',
    '',
    '删除需要环境变量 GH_TOKEN 或 GITHUB_TOKEN，且令牌要有 Contents 读写权限。',
    'GitHub 当前 latest 的 Release、草稿和非 vX.Y.Z 形式的 tag 永远不会被删除。',
    '版本管理直接读取 GitHub API，不使用第三方 GitHub 加速器。',
    '临时网络故障与 408/429/5xx 会最多尝试 5 次；认证、权限和校验错误不重试。',
  ].join('\n')
}

function tokenFromEnvironment() {
  const value = process.env['GH_TOKEN'] ?? process.env['GITHUB_TOKEN'] ?? ''
  return value.trim() === '' ? null : value.trim()
}

function consoleRetryOptions() {
  return {
    onRetry({ error, nextAttempt, maxAttempts, delayMs }) {
      const reason = error instanceof Error ? error.message : String(error)
      console.error(
        `GitHub 网络请求失败，${String(Math.ceil(delayMs / 1000))} 秒后重试` +
          `（下一次 ${String(nextAttempt)}/${String(maxAttempts)}）：${reason}`,
      )
    },
  }
}

async function main() {
  const args = parseReleasesArgs(process.argv.slice(2))
  if (args.help || args.command === null) {
    console.log(helpText())
    return
  }
  const apply = args.command === 'prune' && args.apply
  const token = tokenFromEnvironment()
  if (apply && token === null) {
    throw new ReleaseManagementError(
      'prune --apply 需要 GH_TOKEN 或 GITHUB_TOKEN（需要 Contents 读写权限）。可先运行 list 或去掉 --apply 预览。',
    )
  }
  const retryOptions = consoleRetryOptions()
  const latest = await fetchLatestRelease({ token: apply ? token : null, retryOptions })
  const releases = await listGithubReleases({ token: apply ? token : null, retryOptions })
  const plan = planReleasePrune(releases, {
    keepStable: args.keepStable,
    keepPrerelease: args.keepPrerelease,
    latestTag: typeof latest?.tag_name === 'string' ? latest.tag_name : null,
  })

  console.log(formatPlan(plan, args))
  console.log(`合计：保留 ${plan.stableKept.length + plan.prereleaseKept.length}，待删 ${plan.delete.length}，忽略 ${plan.ignored.length}`)
  if (args.command === 'list') return

  if (plan.delete.length === 0) {
    console.log('没有需要清理的 Release。')
    return
  }
  if (!args.apply) {
    console.log('未删除任何东西。确认无误后加 --apply；只需保留 tag 时再加 --keep-tags。')
    return
  }

  const result = await applyReleaseDeletionPlan(plan, (release) =>
    deleteGithubRelease({
      id: release.id,
      tag: release.tag,
      token,
      cleanupTag: !args.keepTags,
      retryOptions,
    }),
  )
  for (const release of result.deleted) {
    console.log(`✓ 已删除 ${release.tag}${args.keepTags ? '（保留 tag）' : ' 及对应 tag'}`)
  }
  for (const failure of result.failed) console.error(`✗ ${failure.release.tag}：${failure.message}`)
  console.log(`完成：删除 ${result.deleted.length}，失败 ${result.failed.length}。`)
  if (result.failed.length > 0) process.exitCode = 1
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
