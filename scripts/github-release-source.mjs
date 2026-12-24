import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { TRUSTED_RELEASE_KEYS, verifyReleaseManifestSignature } from './release-signing.mjs'

export const RELEASE_REPOSITORY = 'cttmayi/agentdeck'
export const DEFAULT_GITHUB_PROXY = 'https://gh-proxy.org'
export const MAX_RELEASE_ARCHIVE_BYTES = 256 * 1024 * 1024
export const MAX_RELEASE_MANIFEST_BYTES = 64 * 1024
export const MAX_RELEASE_SIGNATURE_BYTES = 16 * 1024

const RELEASE_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
])

export class ReleaseSourceError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ReleaseSourceError'
  }
}

export function parseReleaseVersion(input) {
  const raw = String(input ?? '').trim()
  const version = raw.startsWith('v') ? raw.slice(1) : raw
  const match = RELEASE_VERSION.exec(version)
  if (match === null) throw new ReleaseSourceError(`版本号不合法：${raw || '(空)'}`)
  return {
    version,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

export function normalizeReleaseVersion(input) {
  return parseReleaseVersion(input).version
}

export function releaseTag(version) {
  return `v${normalizeReleaseVersion(version)}`
}

export function releaseDownloadBase(version = null) {
  if (version === null) return `https://github.com/${RELEASE_REPOSITORY}/releases/latest/download`
  return `https://github.com/${RELEASE_REPOSITORY}/releases/download/${releaseTag(version)}`
}

function normalizeProxyAddress(input) {
  let parsed
  try {
    parsed = new URL(input)
  } catch {
    throw new ReleaseSourceError(`GitHub 加速器地址不合法：${input}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new ReleaseSourceError(`GitHub 加速器必须使用 https：${input}`)
  }
  if (GITHUB_HOSTS.has(parsed.hostname)) {
    throw new ReleaseSourceError(`GitHub 加速器不能指向 GitHub 自己：${input}`)
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

export function resolveGithubProxy({ flagValue, envValue } = {}) {
  if (flagValue === true) return normalizeProxyAddress(DEFAULT_GITHUB_PROXY)
  if (typeof flagValue === 'string') {
    const value = flagValue.trim()
    if (value === '') return normalizeProxyAddress(DEFAULT_GITHUB_PROXY)
    return /^(off|none|no)$/i.test(value) ? null : normalizeProxyAddress(value)
  }
  const fromEnvironment = String(envValue ?? '').trim()
  if (fromEnvironment === '') return null
  return /^(off|none|no)$/i.test(fromEnvironment) ? null : normalizeProxyAddress(fromEnvironment)
}

export function githubRequestUrl(rawUrl, proxy) {
  if (proxy === null || proxy === undefined || proxy === '') return rawUrl
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return rawUrl
  }
  if (!GITHUB_HOSTS.has(parsed.hostname)) return rawUrl
  return `${proxy}/${rawUrl}`
}

export function compareReleaseVersions(left, right) {
  const a = parseReleaseVersion(left)
  const b = parseReleaseVersion(right)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const count = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < count; index += 1) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) return Number(x) > Number(y) ? 1 : -1
    if (xNumeric) return -1
    if (yNumeric) return 1
    return x > y ? 1 : -1
  }
  return 0
}

export function parseReleaseManifest(raw, expectedVersion = null) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ReleaseSourceError('latest.json 必须是对象')
  }
  const record = raw
  if (record.schemaVersion !== 1) throw new ReleaseSourceError('latest.json 的 schemaVersion 必须是 1')
  const version = normalizeReleaseVersion(record.version)
  if (expectedVersion !== null && version !== normalizeReleaseVersion(expectedVersion)) {
    throw new ReleaseSourceError(
      `安装包版本 ${version} 与请求的版本 ${normalizeReleaseVersion(expectedVersion)} 不一致`,
    )
  }
  if (record.tag !== `v${version}`) {
    throw new ReleaseSourceError(`latest.json 的 tag 必须是 v${version}，实得 ${String(record.tag)}`)
  }
  if (record.package !== `agentdeck-${version}.tgz`) {
    throw new ReleaseSourceError(`latest.json 的 package 必须是 agentdeck-${version}.tgz`)
  }
  if (typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(record.sha256)) {
    throw new ReleaseSourceError('latest.json 的 sha256 不合法')
  }
  if (
    !Number.isInteger(record.size) ||
    record.size <= 0 ||
    record.size > MAX_RELEASE_ARCHIVE_BYTES
  ) {
    throw new ReleaseSourceError(
      `latest.json 的 size 必须在 1 到 ${MAX_RELEASE_ARCHIVE_BYTES} 之间`,
    )
  }
  return {
    schemaVersion: 1,
    version,
    tag: `v${version}`,
    package: `agentdeck-${version}.tgz`,
    sha256: record.sha256.toLowerCase(),
    size: record.size,
  }
}

async function readBoundedResponse(response, limit, label) {
  const reader = response.body?.getReader()
  if (reader === undefined) throw new ReleaseSourceError(`${label}没有响应正文`)
  const chunks = []
  let size = 0
  while (true) {
    const next = await reader.read()
    if (next.done) break
    size += next.value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      throw new ReleaseSourceError(`${label}超过 ${limit} 字节上限`)
    }
    chunks.push(Buffer.from(next.value))
  }
  return Buffer.concat(chunks)
}

export async function fetchReleaseManifest(options = {}) {
  const requestedVersion =
    options.version === undefined || options.version === null
      ? null
      : normalizeReleaseVersion(options.version)
  const proxy = options.proxy ?? null
  const fetchImpl = options.fetchImpl ?? fetch
  const trustedKeys = options.trustedKeys ?? TRUSTED_RELEASE_KEYS
  const manifestUrl = `${releaseDownloadBase(requestedVersion)}/latest.json`
  const response = await fetchImpl(githubRequestUrl(manifestUrl, proxy), {
    headers: { accept: 'application/json', 'user-agent': 'AgentDeck' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    throw new ReleaseSourceError(
      response.status === 404
        ? `找不到对应版本的 Release 资产：${manifestUrl}`
        : `读取 Release 清单失败：HTTP ${response.status}`,
    )
  }
  const bytes = await readBoundedResponse(response, MAX_RELEASE_MANIFEST_BYTES, 'latest.json')
  const signatureUrl = `${manifestUrl}.sig`
  const signatureResponse = await fetchImpl(githubRequestUrl(signatureUrl, proxy), {
    headers: { accept: 'application/json', 'user-agent': 'AgentDeck' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!signatureResponse.ok) {
    throw new ReleaseSourceError(
      signatureResponse.status === 404
        ? `找不到 Release 清单签名：${signatureUrl}`
        : `读取 Release 清单签名失败：HTTP ${signatureResponse.status}`,
    )
  }
  const signatureBytes = await readBoundedResponse(
    signatureResponse,
    MAX_RELEASE_SIGNATURE_BYTES,
    'latest.json.sig',
  )
  let verified
  try {
    verified = verifyReleaseManifestSignature(bytes, signatureBytes, trustedKeys)
  } catch (error) {
    throw new ReleaseSourceError(error instanceof Error ? error.message : String(error))
  }
  let parsed
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new ReleaseSourceError(`latest.json 不是合法 JSON：${String(error)}`)
  }
  const manifest = parseReleaseManifest(parsed, requestedVersion)
  return {
    manifest,
    assetUrl: `${releaseDownloadBase(manifest.version)}/${manifest.package}`,
    signingKeyId: verified.keyId,
  }
}

export async function verifyReleaseFile(filePath, manifest) {
  const info = await stat(filePath).catch(() => null)
  if (info === null || !info.isFile() || info.size !== manifest.size) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex') === manifest.sha256
}

export async function downloadReleasePackage(options) {
  const { manifest, assetUrl, destination } = options
  const proxy = options.proxy ?? null
  const fetchImpl = options.fetchImpl ?? fetch
  if (options.force !== true && (await verifyReleaseFile(destination, manifest))) {
    return { path: destination, cached: true }
  }

  const response = await fetchImpl(githubRequestUrl(assetUrl, proxy), {
    headers: { accept: 'application/octet-stream', 'user-agent': 'AgentDeck' },
    signal: AbortSignal.timeout(10 * 60_000),
  })
  if (!response.ok) throw new ReleaseSourceError(`下载安装包失败：HTTP ${response.status}`)
  const reader = response.body?.getReader()
  if (reader === undefined) throw new ReleaseSourceError('安装包响应没有正文')

  await mkdir(path.dirname(destination), { recursive: true })
  const temporary = `${destination}.${process.pid}.${randomBytes(4).toString('hex')}.part`
  const handle = await open(temporary, 'wx', 0o600)
  const hash = createHash('sha256')
  let received = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      const bytes = Buffer.from(next.value)
      received += bytes.length
      if (received > manifest.size || received > MAX_RELEASE_ARCHIVE_BYTES) {
        await reader.cancel().catch(() => {})
        throw new ReleaseSourceError('下载内容超过 Release 清单声明的大小')
      }
      hash.update(bytes)
      await handle.write(bytes)
      options.onProgress?.({ received, total: manifest.size })
    }
    await handle.sync()
  } catch (error) {
    await reader.cancel().catch(() => {})
    await handle.close().catch(() => {})
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  await handle.close()

  if (received !== manifest.size) {
    await rm(temporary, { force: true })
    throw new ReleaseSourceError(`安装包大小不符：期望 ${manifest.size}，实得 ${received}`)
  }
  const digest = hash.digest('hex')
  if (digest !== manifest.sha256) {
    await rm(temporary, { force: true })
    throw new ReleaseSourceError(`安装包 SHA-256 不匹配：期望 ${manifest.sha256}，实得 ${digest}`)
  }
  await rm(destination, { force: true })
  await rename(temporary, destination)
  return { path: destination, cached: false }
}
