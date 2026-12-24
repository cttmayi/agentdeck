import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { describe, test } from 'node:test'
import {
  ReleaseSignatureError,
  signReleaseManifest,
  verifyReleaseManifestSignature,
} from './release-signing.mjs'

function testKeyPair() {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}

describe('Release 清单签名', () => {
  test('正确签名可验证，并返回 keyId', () => {
    const keys = testKeyPair()
    const manifest = Buffer.from('{"schemaVersion":1,"version":"1.0.0"}\n')
    const signature = signReleaseManifest(manifest, keys.privateKeyPem, 'test-key')
    const verified = verifyReleaseManifestSignature(
      manifest,
      Buffer.from(signature),
      [{ keyId: 'test-key', publicKeyPem: keys.publicKeyPem }],
    )
    assert.deepEqual(verified, { keyId: 'test-key' })
  })

  test('清单任一字节变化或签名变化都失败', () => {
    const keys = testKeyPair()
    const manifest = Buffer.from('{"schemaVersion":1}\n')
    const signatureText = signReleaseManifest(manifest, keys.privateKeyPem, 'test-key')
    const trustedKeys = [{ keyId: 'test-key', publicKeyPem: keys.publicKeyPem }]
    assert.throws(
      () =>
        verifyReleaseManifestSignature(
          Buffer.from('{"schemaVersion":2}\n'),
          Buffer.from(signatureText),
          trustedKeys,
        ),
      /签名校验失败/,
    )
    const signature = JSON.parse(signatureText)
    signature.signature = `${signature.signature.startsWith('A') ? 'B' : 'A'}${signature.signature.slice(1)}`
    assert.throws(
      () =>
        verifyReleaseManifestSignature(
          manifest,
          Buffer.from(JSON.stringify(signature)),
          trustedKeys,
        ),
      /签名校验失败/,
    )
  })

  test('未知密钥、缺少字段和非法私钥都明确失败', () => {
    const keys = testKeyPair()
    const manifest = Buffer.from('{"schemaVersion":1}\n')
    const signatureText = signReleaseManifest(manifest, keys.privateKeyPem, 'test-key')
    assert.throws(
      () =>
        verifyReleaseManifestSignature(
          manifest,
          Buffer.from(signatureText),
          [{ keyId: 'another-key', publicKeyPem: keys.publicKeyPem }],
        ),
      /不受信任的签名密钥/,
    )
    assert.throws(
      () =>
        verifyReleaseManifestSignature(
          manifest,
          Buffer.from('{}'),
          [{ keyId: 'test-key', publicKeyPem: keys.publicKeyPem }],
        ),
      ReleaseSignatureError,
    )
    assert.throws(() => signReleaseManifest(manifest, ''), /签名私钥/)
    assert.throws(() => signReleaseManifest(manifest, 'not a key'), /签名私钥不可用/)
  })
})
