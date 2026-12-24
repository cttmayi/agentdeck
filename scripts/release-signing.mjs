import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

export const RELEASE_SIGNATURE_ALGORITHM = 'ed25519'
export const RELEASE_SIGNING_KEY_ID = 'agentdeck-release-2026-12'
export const RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA1wb8mj7zgopG6fUJciobi/vYiXOySZKJ5sIUdZfcJ/w=
-----END PUBLIC KEY-----
`

export const TRUSTED_RELEASE_KEYS = Object.freeze([
  Object.freeze({ keyId: RELEASE_SIGNING_KEY_ID, publicKeyPem: RELEASE_PUBLIC_KEY_PEM }),
])

export class ReleaseSignatureError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ReleaseSignatureError'
  }
}

export function signReleaseManifest(manifestBytes, privateKeyPem, keyId = RELEASE_SIGNING_KEY_ID) {
  if (!Buffer.isBuffer(manifestBytes) && !(manifestBytes instanceof Uint8Array)) {
    throw new ReleaseSignatureError('待签名清单必须是字节')
  }
  if (typeof privateKeyPem !== 'string' || privateKeyPem.trim() === '') {
    throw new ReleaseSignatureError('缺少 Release 签名私钥')
  }
  let signature
  try {
    const key = createPrivateKey(privateKeyPem.replaceAll('\\n', '\n'))
    if (key.asymmetricKeyType !== RELEASE_SIGNATURE_ALGORITHM) {
      throw new ReleaseSignatureError('Release 签名私钥必须是 Ed25519')
    }
    signature = sign(null, Buffer.from(manifestBytes), key).toString('base64')
  } catch (error) {
    if (error instanceof ReleaseSignatureError) throw error
    throw new ReleaseSignatureError(`Release 签名私钥不可用：${error instanceof Error ? error.message : String(error)}`)
  }
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      algorithm: RELEASE_SIGNATURE_ALGORITHM,
      keyId,
      signature,
    },
    null,
    2,
  )}\n`
}

function parseSignature(raw) {
  let value
  try {
    value = JSON.parse(Buffer.from(raw).toString('utf8'))
  } catch {
    throw new ReleaseSignatureError('latest.json.sig 不是合法 JSON')
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ReleaseSignatureError('latest.json.sig 必须是对象')
  }
  if (value.schemaVersion !== 1) throw new ReleaseSignatureError('latest.json.sig 的 schemaVersion 必须是 1')
  if (value.algorithm !== RELEASE_SIGNATURE_ALGORITHM) {
    throw new ReleaseSignatureError(`不支持的 Release 签名算法：${String(value.algorithm)}`)
  }
  if (typeof value.keyId !== 'string' || value.keyId.trim() === '') {
    throw new ReleaseSignatureError('latest.json.sig 缺少 keyId')
  }
  if (typeof value.signature !== 'string' || value.signature.trim() === '') {
    throw new ReleaseSignatureError('latest.json.sig 缺少 signature')
  }
  const signature = Buffer.from(value.signature, 'base64')
  if (signature.length !== 64) throw new ReleaseSignatureError('latest.json.sig 的签名长度不合法')
  return { keyId: value.keyId, signature }
}

export function verifyReleaseManifestSignature(manifestBytes, signatureBytes, trustedKeys = TRUSTED_RELEASE_KEYS) {
  if (!Buffer.isBuffer(manifestBytes) && !(manifestBytes instanceof Uint8Array)) {
    throw new ReleaseSignatureError('待验证清单必须是字节')
  }
  const parsed = parseSignature(signatureBytes)
  const trusted = trustedKeys.find((item) => item.keyId === parsed.keyId)
  if (trusted === undefined) {
    throw new ReleaseSignatureError(`Release 清单使用了不受信任的签名密钥：${parsed.keyId}`)
  }
  let ok = false
  try {
    ok = verify(null, Buffer.from(manifestBytes), createPublicKey(trusted.publicKeyPem), parsed.signature)
  } catch (error) {
    throw new ReleaseSignatureError(`Release 公钥不可用：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!ok) throw new ReleaseSignatureError('latest.json 签名校验失败')
  return { keyId: parsed.keyId }
}
