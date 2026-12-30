#!/usr/bin/env node
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { signReleaseManifest } from './release-signing.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

export function releaseAssetNames(version) {
  return {
    packageName: `agentdeck-${version}.tgz`,
    stablePackageName: 'agentdeck.tgz',
    latestName: 'latest.json',
    signatureName: 'latest.json.sig',
    checksumsName: 'SHA256SUMS.txt',
  }
}

export function buildLatestManifest({ version, tag, packageName, sha256, size }) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`版本号不合法：${version}`)
  }
  if (tag !== `v${version}`) throw new Error(`tag 必须是 v${version}，实得 ${tag}`)
  if (packageName !== `agentdeck-${version}.tgz`) {
    throw new Error(`安装包名必须是 agentdeck-${version}.tgz`)
  }
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('sha256 不合法')
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('安装包大小不合法')
  return { schemaVersion: 1, version, tag, package: packageName, sha256, size }
}

export function buildChecksums(entries) {
  return entries
    .map(({ name, sha256 }) => `${sha256}  ${name}`)
    .sort((left, right) => left.localeCompare(right))
    .join('\n') + '\n'
}

function sha256File(file) {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex')
}

function parseArgs(argv) {
  const out = { tarball: null, output: null, tag: null, signingKeyFile: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') continue
    if (arg === '--tarball') out.tarball = argv[++i] ?? null
    else if (arg === '--output') out.output = argv[++i] ?? null
    else if (arg === '--tag') out.tag = argv[++i] ?? null
    else if (arg === '--signing-key-file') out.signingKeyFile = argv[++i] ?? null
    else throw new Error(`不认识的参数：${arg}`)
  }
  if (out.tarball === null || out.output === null) {
    throw new Error(
      '用法：node scripts/release-assets.mjs --tarball <tgz> --output <dir> ' +
        '[--tag vX.Y.Z] [--signing-key-file <pem>]',
    )
  }
  return out
}

function signingKeyFromEnvironment(file, environmentValue) {
  if (file !== null && file !== undefined) return fs.readFileSync(path.resolve(file), 'utf8')
  const value = String(environmentValue ?? '').trim()
  if (value === '') {
    throw new Error('缺少 Release 签名私钥：设置 AGENTDECK_RELEASE_SIGNING_KEY 或传 --signing-key-file')
  }
  return value.replaceAll('\\n', '\n')
}

export function writeReleaseAssets({ tarball, output, tag, version, signingKeyPem }) {
  const absoluteTarball = path.resolve(tarball)
  const absoluteOutput = path.resolve(output)
  const info = fs.statSync(absoluteTarball)
  if (!info.isFile()) throw new Error(`不是文件：${absoluteTarball}`)
  const names = releaseAssetNames(version)
  if (path.basename(absoluteTarball) !== names.packageName) {
    throw new Error(`安装包文件名应为 ${names.packageName}，实得 ${path.basename(absoluteTarball)}`)
  }
  fs.mkdirSync(absoluteOutput, { recursive: true })

  const sha256 = sha256File(absoluteTarball)
  const latest = buildLatestManifest({
    version,
    tag,
    packageName: names.packageName,
    sha256,
    size: info.size,
  })
  const latestText = `${JSON.stringify(latest, null, 2)}\n`
  const latestBytes = Buffer.from(latestText)
  const signatureText = signReleaseManifest(latestBytes, signingKeyPem)

  const packageTarget = path.join(absoluteOutput, names.packageName)
  const stablePackageTarget = path.join(absoluteOutput, names.stablePackageName)
  const latestTarget = path.join(absoluteOutput, names.latestName)
  const signatureTarget = path.join(absoluteOutput, names.signatureName)
  const checksumsTarget = path.join(absoluteOutput, names.checksumsName)
  fs.copyFileSync(absoluteTarball, packageTarget)
  fs.copyFileSync(absoluteTarball, stablePackageTarget)
  fs.writeFileSync(latestTarget, latestText, 'utf8')
  fs.writeFileSync(signatureTarget, signatureText, 'utf8')
  const checksums = buildChecksums([
    { name: names.packageName, sha256 },
    { name: names.stablePackageName, sha256 },
    { name: names.latestName, sha256: createHash('sha256').update(latestBytes).digest('hex') },
    { name: names.signatureName, sha256: createHash('sha256').update(signatureText).digest('hex') },
  ])
  fs.writeFileSync(checksumsTarget, checksums, 'utf8')
  return { packageTarget, stablePackageTarget, latestTarget, signatureTarget, checksumsTarget }
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const rootPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    const version = rootPackage.version
    const tag = args.tag ?? `v${version}`
    const signingKeyPem = signingKeyFromEnvironment(args.signingKeyFile, process.env['AGENTDECK_RELEASE_SIGNING_KEY'])
    const written = writeReleaseAssets({
      tarball: args.tarball,
      output: args.output,
      tag,
      version,
      signingKeyPem,
    })
    process.stdout.write(
      `${written.packageTarget}\n${written.stablePackageTarget}\n${written.latestTarget}\n${written.signatureTarget}\n${written.checksumsTarget}\n`,
    )
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
