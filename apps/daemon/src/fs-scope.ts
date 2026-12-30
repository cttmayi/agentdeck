import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isPathWithinDirectory } from '@agentdeck/path-containment'
import { atomicWrite } from '@agentdeck/store-file'
import { FILE_VIEWER_EDIT_MAX_BYTES, type FileOpenPolicy } from '@agentdeck/protocol'
import { listWorkDir, openWorkFile, type ManagedPaths } from './workdir-files.ts'

import { workflowsRoot } from './workflows-dirs.ts'

/**
 * **按 scope 打开一个目录**（2026-11，D245）——把 `GET …/files` 那条链泛化：
 * 调用方只说"哪一类东西"，目录由这里算（路径词汇只在这一个文件里）。
 *
 *   agent:<id>          → agents/<目录名>/
 *   workflow:<id>       → workflows/<id>/
 *   wf-agent:<wid>/<aid>→ workflows/<wid>/agents/<名字>/
 *   trigger:<id>        → triggers/<id>/           （统一触发器目录）
 *   trigger-service:<id>→ trigger-services/<id>/   （程序化触发服务的完整存储目录）
 *   schedule:<id>       → triggers/<id>/           （旧地址兼容）
 *   skill:<名字>        → <该技能自己的目录>       （D253：提炼的在 `skills-mine/`、安装的在 `skills/`，
 *                                                    由调用方按技能的 `source` 解析，不在这里猜）
 *   run:<id> / conversation:<id> 由各自路由保持原样（工作目录，别的东西算不出来）
 */
export type FsScope =
  | { kind: 'agent'; agentId: string }
  | { kind: 'workflow'; workflowId: string }
  | { kind: 'wf-agent'; workflowId: string; agentId: string }
  | { kind: 'trigger'; triggerId: string }
  | { kind: 'trigger-service'; triggerId: string }
  | { kind: 'schedule'; scheduleId: string }
  | { kind: 'skill'; name: string }

/** id 形态检查（通用）：只允许字母数字与 `-`/`_`，长度 1–64——目录名拼进去之前先挡一道。 */
function isPlainId(s: string): boolean {
  return /^[0-9A-Za-z_-]{1,64}$/.test(s)
}

export function parseScope(raw: string): FsScope | null {
  const m = /^(agent|workflow|wf-agent|trigger-service|trigger|schedule|skill):(.+)$/.exec(raw)
  if (!m) return null
  const kind = m[1]!
  const rest = m[2]!
  if (kind === 'skill') {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(rest)) return null
    return { kind: 'skill', name: rest }
  }
  if (kind === 'trigger') return isPlainId(rest) ? { kind: 'trigger', triggerId: rest } : null
  if (kind === 'trigger-service') {
    return isPlainId(rest) ? { kind: 'trigger-service', triggerId: rest } : null
  }
  if (kind === 'schedule') return isPlainId(rest) ? { kind: 'schedule', scheduleId: rest } : null
  const parts = rest.split('/')
  if (kind === 'agent') return parts.length === 1 ? { kind: 'agent', agentId: parts[0]! } : null
  if (kind === 'workflow') return parts.length === 1 ? { kind: 'workflow', workflowId: parts[0]! } : null
  return parts.length === 2 ? { kind: 'wf-agent', workflowId: parts[0]!, agentId: parts[1]! } : null
}

export async function dirOfScope(
  scope: FsScope,
  deps: {
    dataDir: string
    skillsRoot: string
    agentDirNameOf: (id: string) => Promise<string | null>
    workflowAgent: (wid: string, aid: string) => Promise<{ dirName: string } | null>
    /**
     * ★ D253：技能目录**按技能自己的 source 解析**（提炼的在 `skills-mine/`、安装的在
     *   `skills/`）。没给这一项时退回 `skillsRoot/<名字>`（老调用点 / 测试）。
     *   ⚠️ 不要在这里"猜两个根、哪个存在用哪个"：两个根都可能有同名技能（提炼一份、
     *      又装一份），猜会把使用者带到**另一条**技能的目录去改。
     */
    skillDirOf?: (name: string) => Promise<string | null>
  },
): Promise<string | null> {
  if (scope.kind === 'skill') {
    if (deps.skillDirOf) return deps.skillDirOf(scope.name)
    return join(deps.skillsRoot, scope.name)
  }
  if (scope.kind === 'trigger') return join(deps.dataDir, 'triggers', scope.triggerId)
  if (scope.kind === 'trigger-service') {
    return join(deps.dataDir, 'trigger-services', scope.triggerId)
  }
  if (scope.kind === 'schedule') return join(deps.dataDir, 'triggers', scope.scheduleId)
  if (scope.kind === 'workflow') return join(workflowsRoot(deps.dataDir), scope.workflowId)
  if (scope.kind === 'agent') {
    const dirName = await deps.agentDirNameOf(scope.agentId)
    return dirName === null ? null : join(deps.dataDir, 'agents', dirName)
  }
  const hit = await deps.workflowAgent(scope.workflowId, scope.agentId)
  return hit === null ? null : join(workflowsRoot(deps.dataDir), scope.workflowId, 'agents', hit.dirName)
}

export async function listScope(dir: string, sub: string): Promise<unknown> {
  return listWorkDir(dir, sub, { dirs: [], files: [] } as ManagedPaths)
}

export async function readScopeFile(
  dir: string,
  rel: string,
  policy?: FileOpenPolicy,
): Promise<Buffer> {
  const file = await openWorkFile(dir, rel, policy)
  return readFile(file.path)
}

function normalizeWritePath(rel: string): string {
  if (rel === '' || rel.includes('\0')) throw new Error('路径不合法')
  const normalized = rel.replace(/\\/g, '/')
  if (isAbsolute(rel) || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error('路径必须是 scope 内的相对路径')
  }
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('路径不合法')
  }
  return segments.join('/')
}

/**
 * 写路径的最终护栏：词法上必须落在 scope 内，最近存在的祖先与已存在的目标
 * 解开软链后也必须仍在 scope 内。读可以越界，写没有这条放宽。
 */
async function resolveScopeWritePath(dir: string, rel: string): Promise<string> {
  const normalized = normalizeWritePath(rel)
  const root = await realpath(dir)
  const target = resolve(root, normalized)
  if (target === root || !isPathWithinDirectory(root, target)) {
    throw new Error('路径跑到目录外面了')
  }

  let probe = target
  for (;;) {
    try {
      await lstat(probe)
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      const parent = dirname(probe)
      if (parent === probe) throw err
      probe = parent
    }
  }

  let real: string
  try {
    real = await realpath(probe)
  } catch {
    throw new Error('路径通过无法解析的符号链接指向了目录外')
  }
  if (!isPathWithinDirectory(root, real)) {
    throw new Error('路径通过符号链接跑到目录外面了')
  }
  if (probe === target) {
    const info = await lstat(probe)
    if (info.isDirectory()) throw new Error('目标是目录，不能写文件')
  }
  return target
}

/**
 * 写一个**文本**文件（D245）：只过通用限制——UTF-8 文本、大小上限、路径不出目录、
 * `.json` / `.jsonl` 必须能 parse、原子写。**没有按文件名的白名单黑名单**。
 */
export async function writeScopeFile(dir: string, rel: string, text: string): Promise<void> {
  if (Buffer.byteLength(text, 'utf8') > FILE_VIEWER_EDIT_MAX_BYTES) {
    throw new Error(`超过大小上限（${FILE_VIEWER_EDIT_MAX_BYTES} 字节）`)
  }
  const abs = await resolveScopeWritePath(dir, rel)
  if (rel.endsWith('.jsonl')) {
    text.split('\n').forEach((line, i) => {
      if (line.trim() === '') return
      try { JSON.parse(line) } catch { throw new Error(`第 ${i + 1} 行不是合法 JSON`) }
    })
  } else if (rel.endsWith('.json')) {
    try { JSON.parse(text) } catch (err) { throw new Error(`不是合法 JSON：${String(err instanceof Error ? err.message : err)}`) }
  }
  await atomicWrite(abs, text)
}
