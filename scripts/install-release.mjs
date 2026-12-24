#!/usr/bin/env node
/**
 * 从 GitHub Release 安装一版已经构建好的 AgentDeck。
 *
 * 与 `install:app` 的区别是这条命令不取 git tag、不建 worktree、也不在本地构建：
 * 它下载发布工作流上传的 `agentdeck-<版本>.tgz`，按 `latest.json` 校验大小和
 * SHA-256 后直接交给 npm。因此没有 git / pnpm store 的机器也能安装发布版。
 *
 * 用法：
 *
 *   pnpm run install:release                    # 最新正式版
 *   pnpm run install:release --version 0.7.8    # 指定版本（预发布版也可以）
 *   pnpm run install:release --dry-run          # 只解析发布清单，不下载、不安装
 *   pnpm run install:release --prefix ~/.local  # 换 npm 全局前缀
 *   pnpm run install:release --github-proxy     # 下载走默认 GitHub 加速器
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  downloadReleasePackage,
  fetchReleaseManifest,
  normalizeReleaseVersion,
  resolveGithubProxy,
} from './github-release-source.mjs'
import { installedCommandHint, resolveInstallPrefix } from './install-app.mjs'
import { runCommand } from './run-command.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const RELEASE_CACHE = path.join(ROOT, '.cache', 'releases')
const NPM_CACHE = path.join(ROOT, '.cache', 'npm-cache')

export function parseInstallReleaseArgs(argv) {
  const out = {
    version: null,
    prefix: null,
    githubProxy: undefined,
    force: false,
    keep: false,
    dryRun: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') continue
    if (arg === '--version' || arg === '-v') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('-')) {
        throw new Error(`${arg} 后面要写版本号，例如 --version 0.7.8`)
      }
      out.version = value
      index += 1
      continue
    }
    if (arg.startsWith('--version=')) {
      out.version = arg.slice('--version='.length)
      if (out.version === '') throw new Error('--version 不能是空的')
      continue
    }
    if (arg === '--prefix') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('-')) {
        throw new Error('--prefix 后面要写安装目录')
      }
      out.prefix = value
      index += 1
      continue
    }
    if (arg.startsWith('--prefix=')) {
      out.prefix = arg.slice('--prefix='.length)
      if (out.prefix === '') throw new Error('--prefix 不能是空的')
      continue
    }
    if (arg === '--github-proxy') {
      const next = argv[index + 1]
      if (next !== undefined && !next.startsWith('-')) {
        out.githubProxy = next
        index += 1
      } else {
        out.githubProxy = true
      }
      continue
    }
    if (arg.startsWith('--github-proxy=')) {
      out.githubProxy = arg.slice('--github-proxy='.length)
      continue
    }
    if (arg === '--force') out.force = true
    else if (arg === '--keep') out.keep = true
    else if (arg === '--dry-run') out.dryRun = true
    else if (arg === '--help' || arg === '-h') out.help = true
    else throw new Error(`不认识的参数：${arg}`)
  }
  return out
}

export function releaseCachePath(version, root = ROOT) {
  return path.join(root, '.cache', 'releases', `agentdeck-${version}.tgz`)
}

function helpText() {
  return [
    '从 GitHub Release 安装 AgentDeck（下载预构建包，不在本地构建）',
    '',
    '  pnpm run install:release [选项]',
    '',
    '  --version <版本>        安装指定版本；省略时安装最新正式版',
    '  --prefix <目录>         换 npm 全局安装前缀',
    '  --github-proxy [地址]   下载走 GitHub 加速器；裸写用 gh-proxy.org，off 强制直连',
    '  --force                 不复用已下载的安装包，强制重新下载',
    '  --keep                  安装后保留校验过的安装包缓存',
    '  --dry-run               只读取并显示 Release 清单，不下载、不安装',
    '  -h, --help              显示本帮助',
    '',
    '环境变量 AGENTDECK_GITHUB_PROXY 与 --github-proxy 同义，命令行优先。',
    '要按 git tag 在本地构建，请用 pnpm run install:app。',
  ].join('\n')
}

function progressReporter() {
  let nextMilestone = 25
  return ({ received, total }) => {
    const percent = total === 0 ? 100 : Math.min(100, Math.floor((received * 100) / total))
    if (percent < nextMilestone && percent !== 100) return
    console.log(`  已下载 ${String(percent).padStart(3)}%（${received}/${total} 字节）`)
    nextMilestone = Math.floor(percent / 25) * 25 + 25
  }
}

function runNpm(args, env) {
  return runCommand('npm', args, { cwd: ROOT, env, stdio: 'inherit' })
}

async function main() {
  const args = parseInstallReleaseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(helpText())
    return
  }

  const version = args.version === null ? null : normalizeReleaseVersion(args.version)
  const proxy = resolveGithubProxy({
    ...(args.githubProxy === undefined ? {} : { flagValue: args.githubProxy }),
    envValue: process.env['AGENTDECK_GITHUB_PROXY'],
  })
  if (proxy !== null) {
    console.log(
      `⚠️ GitHub 下载走加速器：${new URL(proxy).hostname}。它是第三方，能看也能改转发内容；` +
        '发布清单会验证 Ed25519 签名，安装包再核对清单声明的 SHA-256。',
    )
  }

  console.log(version === null ? '读取最新 Release 清单 …' : `读取 Release v${version} 清单 …`)
  const { manifest, assetUrl, signingKeyId } = await fetchReleaseManifest({ version, proxy })
  console.log(
    [
      `  Release：${manifest.tag}`,
      `  安装包：${manifest.package}`,
      `  大小：${manifest.size} 字节`,
      `  SHA-256：${manifest.sha256}`,
      `  发布签名：${signingKeyId}`,
    ].join('\n'),
  )
  if (args.dryRun) {
    console.log(`\n--dry-run：解析成功，未下载、未安装。\n  ${assetUrl}`)
    return
  }

  const destination = releaseCachePath(manifest.version)
  console.log('下载并校验安装包 …')
  const downloaded = await downloadReleasePackage({
    manifest,
    assetUrl,
    destination,
    proxy,
    force: args.force,
    onProgress: progressReporter(),
  })
  console.log(
    downloaded.cached
      ? `✓ 复用已通过大小与 SHA-256 校验的缓存：${path.relative(ROOT, destination)}`
      : `✓ 已通过大小与 SHA-256 校验：${path.relative(ROOT, destination)}`,
  )

  fs.mkdirSync(NPM_CACHE, { recursive: true })
  const prefixArgs = args.prefix === null ? [] : ['--prefix', resolveInstallPrefix(args.prefix)]
  console.log(`  npm i -g agentdeck-${manifest.version}.tgz${prefixArgs.length > 0 ? `（前缀 ${args.prefix}）` : ''}`)
  try {
    runNpm(
      ['i', '-g', ...prefixArgs, downloaded.path, '--cache', NPM_CACHE],
      { ...process.env, npm_config_cache: NPM_CACHE },
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const suggestedPrefix = path.join(os.homedir(), 'agentdeck-bin')
    throw new Error(
      [
        `npm 全局安装失败：${detail}`,
        `安装包已经下载并校验，保留在 ${downloaded.path}。`,
        '全局目录多半不可写；可以换前缀：',
        `  pnpm run install:release --version ${manifest.version} --prefix "${suggestedPrefix}"`,
      ].join('\n'),
    )
  }

  if (!args.keep) fs.rmSync(downloaded.path, { force: true })
  const installed = installedCommandHint(args.prefix)
  const binHint = /[\s&|<>^()]/.test(installed.command) ? `"${installed.command}"` : installed.command
  console.log(
    [
      '',
      `✓ 已安装 AgentDeck ${manifest.version}`,
      '',
      '用：',
      `  ${binHint} --help`,
      `  ${binHint}            # 起 daemon（默认 4517）`,
      installed.directory === null
        ? ''
        : `⚠️ ${installed.directory} 要在 PATH 里，否则只能用绝对路径调用。`,
    ]
      .filter((line) => line !== '')
      .join('\n'),
  )
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
