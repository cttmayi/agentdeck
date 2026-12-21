/**
 * **附件**（D337）：引用对话、上传文件、上传目录——一条通道。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这个模块存在的理由（使用者的两句话）
 * ══════════════════════════════════════════════════════════════════
 *
 * 「我要设计一个通用的上传逻辑，包括引用对话，和上传文件……也包括 CLI 的输入部分
 *  （当前的做法不好，**不要偷偷修改 prompt**，一定要呈现在模版中）」
 * 「不要懒加载，立刻上传，而不是等 CLI 执行的时候」
 *
 * 改之前是两条各长各的路：引用在 `chat.ts` 里**把一行指针拼到 prompt 前面**（落
 * `material/quoted/`），上传则**没有任何指针**（落 `uploads/`，模型只能自己 `ls`
 * 撞见），两套上限/重名/二进制判定，谁也没有记录。
 *
 * 现在：**一处落盘、一个形状、两个分支点**。
 *   · `quote` = **转换**（按引用记录从库里读那几轮 → 可读版 + raw，见 `quoted-material.ts`）；
 *   · `file` / `dir` = **复制**（按字节写；目录递归、保留子路径、同名 `-2`）。
 * 落盘之后的每一步（记录、投递、界面）三种 kind 完全一样。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么落点在工作目录下的 `attachments/`（不是 `material/attachments/`）
 * ══════════════════════════════════════════════════════════════════
 *
 * `material/` 是**平台自己维护的资料**（`material/skill/` 等，由 `seedMaterial` 覆盖写、
 * 顶层 `material/README.md` 只有一个写者）；附件是**这一次的输入**。混在一起会让
 * "平台给的知识"与"人给的料"长得一样。使用者 2026-11 定：「不是 `material/attachments/`，
 * 改成 `attachments/`」。挂在第一层，模型 `ls` 一眼看到，人也能直接翻、直接删。
 *
 * ══════════════════════════════════════════════════════════════════
 * 几条写死的边界（每一条都对应一种会**静默**出事的情形）
 * ══════════════════════════════════════════════════════════════════
 *
 *   · **只收文件名 / 相对子路径，不收绝对路径**：`../../.ssh/authorized_keys` 这类必须在
 *     这里就被剥成 `authorized_keys`；目录上传里的每个子段也单独过这一关；
 *   · **绝不覆盖**：同名自动 `-2`（覆盖会**静默**丢掉前一份，而两份都可能是有用的）；
 *   · **单份 / 总量上限**：走 JSON + base64，一次请求不可能太大；超了当场拒并说清数字；
 *   · **落盘位置由服务端算**，客户端只能决定"叫什么"与"哪个子路径"。
 */

import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { resolvePathInput } from './path-input.ts'
import { ulid } from '@agentdeck/protocol'
import type { Store } from '@agentdeck/domain'
import type { Attachment, ChatTurn, QuotedConversation } from '@agentdeck/protocol'
import {
  QUOTED_DIR,
  quoteScopeText,
  writeQuotedMaterial,
} from './quoted-material.ts'

/** 附件的根（相对工作目录）。★ D337：`material/attachments` 改成 `attachments`。 */
export const ATTACHMENTS_DIR = 'attachments'

/** 上传的文件 / 目录落在这里（相对工作目录）。 */
export const FILES_DIR = `${ATTACHMENTS_DIR}/files`

/** 单份上限：5 MiB（base64 后约 6.7 MiB，仍在请求体 8 MiB 之内）。 */
export const UPLOAD_MAX_FILE_BYTES = 5 * 1024 * 1024
/** 一次最多几份：再多就应该打成一个压缩包传（也不该把一次请求撑爆）。 */
export const UPLOAD_MAX_FILES = 10
/** 目录上传时一个请求里最多几个文件（目录本来就该小；大了请打包）。 */
export const UPLOAD_MAX_DIR_FILES = 200

/** 一次附件请求：三种 kind，两种准备动作（转换 / 复制）。 */
export type AttachmentRequest =
  | { kind: 'quote'; refs: readonly QuotedConversation[] }
  | { kind: 'file'; files: ReadonlyArray<{ name: string; base64: string }> }
  | { kind: 'dir'; files: ReadonlyArray<{ relPath: string; base64: string }> }

export type AttachmentFailure = {
  ok: false
  code:
    | 'upload_empty'
    | 'upload_too_many'
    | 'upload_too_large'
    | 'unsafe_target'
    | 'attach_bad'
  error: string
}

export type AttachmentResult = { ok: true; attachments: Attachment[] } | AttachmentFailure

/** 落盘时实际写下去的东西（文件名 / 路径 / 字节 / 是不是二进制）。 */
interface WrittenFile {
  relPath: string
  name: string
  bytes: number
  binary: boolean
}

/**
 * 文件名清洗：只保留**最后一段**，去掉控制字符与路径分隔符，保留扩展名。
 *
 * ⚠️ 与 `safeMaterialName` 不同的两点：① **不补 `.md`**（上传的可能是 png/zip，
 *    补成 `.md` 等于把这个文件毁掉）；② 允许更长的名字（80 字），因为真实文件名常常带日期。
 */
export function safeUploadName(raw: string): string {
  const last = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = last
    .replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .slice(0, 80)
    .trim()
  return cleaned === '' ? 'file' : cleaned
}

/**
 * 看着像二进制吗。
 *
 * 判据刻意粗但**确定性**：前 8 KiB 里出现 NUL，或者可打印字符比例低于 70%。
 * 它只决定"④ 块里那句要不要写二进制"（模型据此知道别指望直接 `cat`），判错的代价
 * 是一句多余的提示——所以不需要（也不应该）在这里引入字符集嗅探库。
 */
export function looksBinary(buf: Buffer): boolean {
  const head = buf.subarray(0, 8192)
  if (head.includes(0)) return true
  if (head.length === 0) return false
  let printable = 0
  for (const byte of head) {
    if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte !== 127)) printable += 1
  }
  return printable / head.length < 0.7
}

/** 目录里不重名：`a.png` → `a-2.png` → `a-3.png`…（绝不覆盖）。 */
function nameWithoutClash(existing: ReadonlySet<string>, asked: string): string {
  if (!existing.has(asked)) return asked
  const dot = asked.lastIndexOf('.')
  const stem = dot === -1 ? asked : asked.slice(0, dot)
  const ext = dot === -1 ? '' : asked.slice(dot)
  let name = asked
  for (let i = 2; existing.has(name); i += 1) name = `${stem}-${i}${ext}`
  return name
}

/** 一段相对子路径是否安全（不许 `..`、不许绝对、不许空段、不许反斜杠）。 */
function safeSubPath(raw: string): string[] | null {
  if (raw === '' || raw.includes('\\') || raw.startsWith('/')) return null
  const segs = raw.split('/')
  if (segs.some((seg) => seg === '' || seg === '.' || seg === '..')) return null
  return segs
}

/** 解码 + 校验一批字节（超限**整单拒**，不写半个进去）。 */
function decodeAll(
  files: ReadonlyArray<{ name: string; base64: string }>,
  limit: number,
): { ok: true; decoded: Array<{ name: string; buf: Buffer }> } | AttachmentFailure {
  if (files.length === 0) {
    return { ok: false, code: 'upload_empty', error: '没有要上传的文件' }
  }
  if (files.length > limit) {
    return {
      ok: false,
      code: 'upload_too_many',
      error: `一次最多 ${String(limit)} 份（这次 ${String(files.length)} 份）——更多的请打包成一个压缩包`,
    }
  }
  const decoded: Array<{ name: string; buf: Buffer }> = []
  for (const file of files) {
    const buf = Buffer.from(file.base64, 'base64')
    if (buf.length === 0) {
      return { ok: false, code: 'upload_empty', error: `「${file.name}」是空文件` }
    }
    if (buf.length > UPLOAD_MAX_FILE_BYTES) {
      return {
        ok: false,
        code: 'upload_too_large',
        error:
          `「${file.name}」${String(Math.round(buf.length / 1024))} KB，` +
          `超过单份上限 ${String(UPLOAD_MAX_FILE_BYTES / 1024 / 1024)} MB`,
      }
    }
    decoded.push({ name: safeUploadName(file.name), buf })
  }
  return { ok: true, decoded }
}

/**
 * **落盘一个附件**（三种 kind 的唯一入口）。
 *
 * 调用方（路由）已经做完 `kind` 的形状校验与引用解析；这里只管"写对地方"。
 * ⚠️ 这一步是**立刻**做的（使用者：「不要懒加载，立刻上传，而不是等 CLI 执行的时候」）：
 *   返回的 `Attachment.files` 是真的已经在盘上的路径，发送那一轮时只把它带上。
 */
export async function writeAttachment(input: {
  workDir: string
  store: Store
  /**
   * ★ D347：引用那一路要用它算"原对话的工作目录"。
   * ★ D496：读**记录里的** `conversation.workDir`（新对话恒非 null）；只有老记录才回落到
   *   `<workRoot>/chat-<id>` 的推导。
   */
  workRoot: string
  request: AttachmentRequest
}): Promise<AttachmentResult> {
  const { workDir, request } = input
  const now = Date.now()

  if (request.kind === 'quote') {
    if (request.refs.length === 0) {
      return { ok: false, code: 'attach_bad', error: '没有选中任何对话' }
    }
    const written = await writeQuotedMaterial({
      workDir,
      refs: request.refs,
      store: input.store,
      workRoot: input.workRoot,
    })
    /*
     * 一段引用 = **一个附件**（界面上一个 chip）。它可能落成多份文件（可读版 + 每轮 raw），
     * 清单里第一条是可读版——`renderAttachments` 把其余几份写成"另有 …"。
     */
    const label = request.refs
      .map((r) => `《${r.title}》${quoteScopeText(r)}`)
      .join('、')
    return {
      ok: true,
      attachments: [
        {
          id: ulid(),
          kind: 'quote',
          label,
          // 可读版在前（它是默认要读的那份），raw 在后
          files: [
            ...written.files.filter((f) => !f.includes(`/${RAW_DIR_SEG}/`)),
            ...written.files.filter((f) => f.includes(`/${RAW_DIR_SEG}/`)),
          ],
          source: {
            kind: 'quote',
            conversationId: request.refs[0]!.conversationId,
            seqs: request.refs.flatMap((r) => r.seqs),
            ...(request.refs[0]!.mode === undefined ? {} : { mode: request.refs[0]!.mode }),
          },
        },
      ],
    }
  }

  const dir = resolvePathInput(FILES_DIR, { base: workDir })
  const root = resolvePathInput(workDir)
  if (!dir.startsWith(`${root}${sep}`)) {
    return { ok: false, code: 'unsafe_target', error: `落点跑出了工作目录：${FILES_DIR}` }
  }
  const existing = new Set(await readdir(dir).catch(() => [] as string[]))

  if (request.kind === 'file') {
    const decoded = decodeAll(request.files, UPLOAD_MAX_FILES)
    if (decoded.ok !== true) return decoded
    await mkdir(dir, { recursive: true })
    const out: WrittenFile[] = []
    for (const file of decoded.decoded) {
      const name = nameWithoutClash(existing, file.name)
      existing.add(name)
      await writeFile(join(dir, name), file.buf)
      out.push({
        relPath: `${FILES_DIR}/${name}`,
        name,
        bytes: file.buf.length,
        binary: looksBinary(file.buf),
      })
    }
    return {
      ok: true,
      // 一个文件 = 一个附件（多个文件 = 多个 chip，各自可移除）
      attachments: out.map((f) => ({
        id: ulid(),
        kind: 'file' as const,
        label: f.name,
        files: [f.relPath],
        bytes: f.bytes,
        source: { kind: 'file' as const, name: f.name, binary: f.binary },
      })),
    }
  }

  // dir：每个文件的 `relPath` = `<目录名>/<子路径>`，按第一段分组
  const groups = new Map<string, Array<{ subPath: string[]; buf: Buffer }>>()
  const decoded = decodeAll(
    request.files.map((f) => ({ name: f.relPath, base64: f.base64 })),
    UPLOAD_MAX_DIR_FILES,
  )
  if (decoded.ok !== true) return decoded
  for (let i = 0; i < decoded.decoded.length; i += 1) {
    const segs = safeSubPath(request.files[i]!.relPath)
    if (segs === null || segs.length < 2) {
      return {
        ok: false,
        code: 'unsafe_target',
        error: `目录里的路径不合法：${request.files[i]!.relPath}（要形如「目录名/子路径」）`,
      }
    }
    const top = segs[0]!
    const rest = segs.slice(1).map((s) => safeUploadName(s))
    if (rest.some((s) => s === '')) {
      return { ok: false, code: 'unsafe_target', error: `目录里的路径不合法：${request.files[i]!.relPath}` }
    }
    const bucket = groups.get(top) ?? []
    bucket.push({ subPath: rest, buf: decoded.decoded[i]!.buf })
    groups.set(top, bucket)
  }
  if (groups.size === 0) {
    return { ok: false, code: 'attach_bad', error: '目录里没有文件' }
  }
  await mkdir(dir, { recursive: true })
  const attachments: Attachment[] = []
  for (const [rawTop, entries] of groups) {
    const top = nameWithoutClash(existing, safeUploadName(rawTop))
    existing.add(top)
    let total = 0
    for (const entry of entries) {
      const abs = join(dir, top, ...entry.subPath)
      if (!resolve(abs).startsWith(`${dir}${sep}`)) {
        return { ok: false, code: 'unsafe_target', error: `目录里的路径跑出去了：${rawTop}` }
      }
      await mkdir(join(dir, top, ...entry.subPath.slice(0, -1)), { recursive: true })
      await writeFile(abs, entry.buf)
      total += entry.buf.length
      void now
    }
    attachments.push({
      id: ulid(),
      kind: 'dir',
      label: top,
      // 目录只报**根**：清单里一行就够，里面的文件由模型自己 ls
      files: [`${FILES_DIR}/${top}`],
      bytes: total,
      source: { kind: 'dir', name: top, fileCount: entries.length },
    })
  }
  return { ok: true, attachments }
}

/** `raw` 这一段是引用原始记录的子目录名（与 `quoted-material.ts` 的 `RAW_DIR` 同值）。 */
const RAW_DIR_SEG = 'raw'

/**
 * 把存储里的 `Attachment` 映射成投递层要的视图（`agent-core` 的 `AttachmentView`）。
 *
 * ★ D337：这张表是**唯一**的一处映射——执行器把它交给第 ④ 块渲染，别处不许再拼一遍
 *   （"清单长什么样"只能有一个出处，否则界面与投递会各说各的）。
 */
export function attachmentViewsOf(
  attachments: readonly Attachment[] | undefined,
): Array<{
  kind: 'quote' | 'file' | 'dir'
  label: string
  files: readonly string[]
  bytes?: number
  fileCount?: number
  binary?: boolean
}> {
  return (attachments ?? []).map((a) => ({
    kind: a.kind,
    label: a.label,
    files: a.files,
    ...(a.bytes === undefined ? {} : { bytes: a.bytes }),
    ...(a.source.fileCount === undefined ? {} : { fileCount: a.source.fileCount }),
    ...(a.source.binary === undefined ? {} : { binary: a.source.binary }),
  }))
}

/**
 * **读兼容**：老记录里的 `quotedTurns` 映射成附件（D337 之前写下的那些）。
 *
 * 为什么在这里做而不让界面自己判：老对话回看时那一块「这一轮引用了…」必须照样显示，
 * 而映射规则（标题快照 + 范围 + 落地路径）只有一处才好维护。
 */
export function attachmentsOf(turn: Pick<ChatTurn, 'attachments' | 'quotedTurns'>): Attachment[] {
  if (turn.attachments !== undefined && turn.attachments.length > 0) return [...turn.attachments]
  const legacy = turn.quotedTurns ?? []
  return legacy.map((ref) => ({
    id: `legacy-${String(ref.conversationId)}`,
    kind: 'quote' as const,
    label: `《${ref.title}》${quoteScopeText(ref)}`,
    /*
     * ⚠️ 老记录的落地位置是 `material/quoted/…`（D336 的形状，D337 之前）。这里按老路径
     *   拼回去——它只是给界面显示与"点开看看"用，模型那边读到的是当时历史消息里的事实。
     */
    files: [`material/${QUOTED_DIR}/${legacyDirOf(ref)}.md`],
    source: {
      kind: 'quote' as const,
      conversationId: ref.conversationId,
      seqs: [...ref.seqs],
      ...(ref.mode === undefined ? {} : { mode: ref.mode }),
    },
  }))
}

/** 老记录的目录名（与 `quoted-material.ts` 的 `quotedDirOf` 同一条规则，避免循环依赖）。 */
function legacyDirOf(ref: QuotedConversation): string {
  const base = String(ref.title)
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[-.]+/, '')
    .slice(0, 40)
  const tail = String(ref.conversationId).slice(-6)
  return `${base === '' ? '未命名对话' : base}-${tail}`
}

/**
 * **校验一轮请求带上来的附件**（不信任客户端）。
 *
 * 客户端只说"我带了哪几份"（路径），内容早就在 attach 那一刻落好了。所以这里只做两件事：
 *   ① 形状（kind / label / files 非空）；
 *   ② **每一条 `files` 都真的在 `attachments/` 下、且在盘上存在**。
 *
 * 为什么必须校验：不校验的话，客户端可以写任意路径进记录，而 ④ 块会把它当成
 * "这一轮带的料"交给模型——那等于开了一个"让模型去读任意文件"的口子。
 */
export async function verifyAttachments(
  workDir: string,
  raw: unknown,
): Promise<{ ok: true; attachments: Attachment[] } | AttachmentFailure> {
  if (raw === undefined || raw === null) return { ok: true, attachments: [] }
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'attach_bad', error: '"attachments" 应当是一个数组' }
  }
  const attachments: Attachment[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      return { ok: false, code: 'attach_bad', error: '"attachments" 里每一项都要是对象' }
    }
    const obj = item as Record<string, unknown>
    const kind = obj.kind
    if (kind !== 'quote' && kind !== 'file' && kind !== 'dir') {
      return { ok: false, code: 'attach_bad', error: `附件的 kind 只能是 quote / file / dir` }
    }
    const files = Array.isArray(obj.files) ? obj.files.filter((f) => typeof f === 'string') : []
    if (files.length === 0) {
      return { ok: false, code: 'attach_bad', error: '附件缺落地路径（files）' }
    }
    for (const rel of files) {
      const segs = safeSubPath(rel)
      if (segs === null || segs[0] !== ATTACHMENTS_DIR) {
        return { ok: false, code: 'unsafe_target', error: `附件的路径必须在 ${ATTACHMENTS_DIR}/ 下：${rel}` }
      }
      const abs = resolve(workDir, ...segs)
      const ok = await readdirSafe(abs)
      if (!ok) {
        return { ok: false, code: 'attach_bad', error: `附件没落盘就发上来了：${rel}` }
      }
    }
    attachments.push({
      id: typeof obj.id === 'string' && obj.id !== '' ? obj.id : ulid(),
      kind,
      label: typeof obj.label === 'string' && obj.label !== '' ? obj.label : String(files[0]),
      files: files as string[],
      ...(typeof obj.bytes === 'number' ? { bytes: obj.bytes } : {}),
      source:
        typeof obj.source === 'object' && obj.source !== null
          ? (obj.source as Attachment['source'])
          : { kind },
    })
  }
  return { ok: true, attachments }
}

/** 路径存在吗（文件或目录都算）。 */
async function readdirSafe(abs: string): Promise<boolean> {
  const { stat } = await import('node:fs/promises')
  return stat(abs).then(
    () => true,
    () => false,
  )
}
