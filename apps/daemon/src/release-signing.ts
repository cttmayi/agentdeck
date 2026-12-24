import { createPublicKey, verify } from 'node:crypto'

export const RELEASE_SIGNATURE_ALGORITHM = 'ed25519'
export const RELEASE_SIGNING_KEY_ID = 'agentdeck-release-2026-12'
export const RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA1wb8mj7zgopG6fUJciobi/vYiXOySZKJ5sIUdZfcJ/w=
-----END PUBLIC KEY-----
`

export const TRUSTED_RELEASE_KEYS: ReadonlyArray<{ keyId: string; publicKeyPem: string }> = [
  { keyId: RELEASE_SIGNING_KEY_ID, publicKeyPem: RELEASE_PUBLIC_KEY_PEM },
]

export class ReleaseManifestSignatureError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReleaseManifestSignatureError'
  }
}

function parseSignature(raw: Uint8Array): { keyId: string; signature: Buffer } {
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(raw).toString('utf8')) as unknown
  } catch {
    throw new ReleaseManifestSignatureError('latest.json.sig 不是合法 JSON')
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ReleaseManifestSignatureError('latest.json.sig 必须是对象')
  }
  const record = value as Record<string, unknown>
  if (record['schemaVersion'] !== 1) {
    throw new ReleaseManifestSignatureError('latest.json.sig 的 schemaVersion 必须是 1')
  }
  if (record['algorithm'] !== RELEASE_SIGNATURE_ALGORITHM) {
    throw new ReleaseManifestSignatureError(`不支持的 Release 签名算法：${String(record['algorithm'])}`)
  }
  const keyId = record['keyId']
  if (typeof keyId !== 'string' || keyId.trim() === '') {
    throw new ReleaseManifestSignatureError('latest.json.sig 缺少 keyId')
  }
  const encoded = record['signature']
  if (typeof encoded !== 'string' || encoded.trim() === '') {
    throw new ReleaseManifestSignatureError('latest.json.sig 缺少 signature')
  }
  const signature = Buffer.from(encoded, 'base64')
  if (signature.length !== 64) {
    throw new ReleaseManifestSignatureError('latest.json.sig 的签名长度不合法')
  }
  return { keyId, signature }
}

export function verifyReleaseManifestSignature(
  manifestBytes: Uint8Array,
  signatureBytes: Uint8Array,
  trustedKeys: ReadonlyArray<{ keyId: string; publicKeyPem: string }> = TRUSTED_RELEASE_KEYS,
): { keyId: string } {
  const parsed = parseSignature(signatureBytes)
  const trusted = trustedKeys.find((item) => item.keyId === parsed.keyId)
  if (trusted === undefined) {
    throw new ReleaseManifestSignatureError(`Release 清单使用了不受信任的签名密钥：${parsed.keyId}`)
  }
  let ok = false
  try {
    ok = verify(
      null,
      Buffer.from(manifestBytes),
      createPublicKey(trusted.publicKeyPem),
      parsed.signature,
    )
  } catch (error) {
    throw new ReleaseManifestSignatureError(
      `Release 公钥不可用：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!ok) throw new ReleaseManifestSignatureError('latest.json 签名校验失败')
  return { keyId: parsed.keyId }
}
