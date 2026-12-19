import { createWriteStream } from 'node:fs'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { pack as tarPack } from 'tar-stream'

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
        bin: { agentdeck: 'dist/agentdeck.mjs' },
      }),
    },
    { name: 'package/dist/agentdeck.mjs', content: '// daemon\n' },
    { name: 'package/dist/agentdeck-update.mjs', content: '// helper\n' },
    { name: 'package/dist/index.html', content: '<!doctype html>\n' },
    { name: 'package/catalog/.keep', content: '' },
    { name: 'package/docs/guide/.keep', content: '' },
  ]
  return [...base, ...overrides]
}
