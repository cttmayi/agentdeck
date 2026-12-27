import { generateKeyPairSync, sign } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { pack as tarPack } from 'tar-stream'

export const TEST_RELEASE_KEY_ID = 'agentdeck-test-release'
const testReleaseKeyPair = generateKeyPairSync('ed25519')
export const TEST_RELEASE_TRUSTED_KEYS = [
  {
    keyId: TEST_RELEASE_KEY_ID,
    publicKeyPem: testReleaseKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  },
]

export interface SignedReleaseFeed {
  manifestText: string
  signatureText: string
}

export function createSignedReleaseFeed(
  version: string,
  sha256: string,
  size: number,
  options: { manifestText?: string; keyId?: string } = {},
): SignedReleaseFeed {
  const manifestText =
    options.manifestText ??
    JSON.stringify({
      schemaVersion: 1,
      version,
      tag: `v${version}`,
      package: `agentdeck-${version}.tgz`,
      sha256,
      size,
    })
  const signature = sign(null, Buffer.from(manifestText), testReleaseKeyPair.privateKey).toString('base64')
  return {
    manifestText,
    signatureText: JSON.stringify({
      schemaVersion: 1,
      algorithm: 'ed25519',
      keyId: options.keyId ?? TEST_RELEASE_KEY_ID,
      signature,
    }),
  }
}

export function signedReleaseResponse(url: string, feed: SignedReleaseFeed): Response | null {
  if (url.endsWith('latest.json.sig')) {
    return new Response(feed.signatureText, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  if (url.endsWith('latest.json')) {
    return new Response(feed.manifestText, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return null
}

export interface TestTarEntry {
  name: string
  content?: string | Buffer
  type?: 'file' | 'directory' | 'symlink'
  linkname?: string
}

export async function writeTgz(file: string, entries: readonly TestTarEntry[]): Promise<void> {
  const archive = tarPack()
  const output = pipeline(archive, createGzip(), createWriteStream(file))
  for (const entry of entries) {
    const type = entry.type ?? 'file'
    const header = {
      name: entry.name,
      type,
      ...(type === 'file' ? { mode: 0o755 } : {}),
      ...(entry.linkname === undefined ? {} : { linkname: entry.linkname }),
    }
    if (type === 'file') archive.entry(header, entry.content ?? '')
    else archive.entry(header)
  }
  archive.finalize()
  await output
}

export function appPackageEntries(
  version: string,
  overrides: readonly TestTarEntry[] = [],
): TestTarEntry[] {
  const base: TestTarEntry[] = [
    {
      name: 'package/package.json',
      content: JSON.stringify({
        name: 'agentdeck',
        version,
        type: 'module',
        bin: {
          agentdeck: 'dist/agentdeck.mjs',
          'agentdeck-mcp': 'dist/agentdeck-mcp.mjs',
        },
      }),
    },
    { name: 'package/dist/agentdeck.mjs', content: '// daemon\n' },
    { name: 'package/dist/agentdeck-mcp.mjs', content: '// mcp\n' },
    { name: 'package/dist/agentdeck-update.mjs', content: '// helper\n' },
    { name: 'package/dist/index.html', content: '<!doctype html>\n' },
    { name: 'package/catalog/.keep', content: '' },
    { name: 'package/docs/guide/.keep', content: '' },
  ]
  return [...base, ...overrides]
}
