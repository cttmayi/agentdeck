import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeTempDir } from './testing/tmp.ts'
import {
  DEFAULT_GITHUB_PROXY,
  assertValidPathPatterns,
  assertValidSkillName,
  globToRegExp,
  matchingExclude,
  MAX_FILES,
  MAX_SKILL_BYTES,
  MAX_SUPPORT_FILE_BYTES,
  SkillSourceError,
  githubRequestTarget,
  isProbablyText,
  parseGithubProxy,
  parseGithubUrl,
  resolveGithubTree,
  resolveGithubUrl,
  resolveLocalPath,
  resolveLocalTree,
  resolveGithubProxy,
  resolvePayloadEntry,
  resolveSkillSource,
  toSkillName,
} from './skill-source.ts'

/**
 * skill 来源解析（FR-AGENT-09/11）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 这组测试要钉住三件事
 * ══════════════════════════════════════════════════════════════════
 *
 * **① 没有 SKILL.md 就不是技能。** 三种来源都要过这一关。装进来一个永远
 *    不会生效的技能，比拒绝安装糟得多——使用者会以为它在起作用。
 *
 * **② 边界不许松。** 这是 daemon 第一次对外发请求，主机白名单、跳转校验、
 *    限额都在这里，而且都必须是"不满足就拒绝"，不是"不满足就降级"。
 *
 * **③ 测试绝不联网。** 所有 GitHub 路径都注入假 fetch（NFR-T-01）。
 */

// ─────────────────────────────────────────────────────────────
// 假 GitHub
// ─────────────────────────────────────────────────────────────

/**
 * 用一张 `路径 → 内容` 的表假装成 GitHub。
 *
 * 故意按**协议**来假装（contents API 返回目录列表、raw 返回内容），而不是
 * 按"我们的代码怎么调"来假装：前者能发现调用方式错了，后者只会为错误放行。
 */
function fakeGithub(
  files: Record<string, string>,
  options: { status?: number; headers?: Record<string, string>; rawBase?: string } = {},
): { impl: typeof fetch; calls: string[] } {
  const calls: string[] = []
  const rawBase = options.rawBase ?? 'https://raw.githubusercontent.com/o/r/main'

  const impl = (async (input: string | URL | Request): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push(url)

    if (options.status !== undefined) {
      return new Response('{}', { status: options.status, headers: options.headers ?? {} })
    }

    const contents = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/(.*?)(?:\?|$)/.exec(
      url,
    )
    if (contents) {
      const dir = contents[1] ?? ''
      const names = new Map<string, { type: 'file' | 'dir'; path: string; size: number }>()
      for (const path of Object.keys(files)) {
        if (dir !== '' && !path.startsWith(`${dir}/`)) continue
        const rest = dir === '' ? path : path.slice(dir.length + 1)
        const [head, ...tail] = rest.split('/')
        if (!head) continue
        const full = dir === '' ? head : `${dir}/${head}`
        if (tail.length > 0) names.set(head, { type: 'dir', path: full, size: 0 })
        else
          names.set(head, {
            type: 'file',
            path: full,
            size: Buffer.byteLength(files[path]!, 'utf8'),
          })
      }
      const entries = [...names.entries()].map(([name, e]) => ({
        name,
        path: e.path,
        type: e.type,
        ...(e.type === 'file'
          ? { size: e.size, download_url: `${rawBase}/${e.path}` }
          : {}),
      }))
      return new Response(JSON.stringify(entries), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const raw = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(.*)$/.exec(url)
    if (raw) {
      const content = files[raw[1]!]
      if (content === undefined) return new Response('not found', { status: 404 })
      return new Response(content, {
        status: 200,
        headers: { 'content-length': String(Buffer.byteLength(content, 'utf8')) },
      })
    }

    return new Response('unexpected url', { status: 500 })
  }) as typeof fetch

  return { impl, calls }
}

/** 建一个技能目录。`files` 是相对路径 → 内容。 */
async function makeSkillDir(files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir('skill-src')
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  return dir
}

async function expectSourceError(
  fn: () => Promise<unknown>,
  code: string,
  messagePattern?: RegExp,
): Promise<SkillSourceError> {
  try {
    await fn()
  } catch (err) {
    assert.equal(err instanceof SkillSourceError, true, `应当是 SkillSourceError：${String(err)}`)
    const e = err as SkillSourceError
    assert.equal(e.code, code)
    if (messagePattern) assert.match(e.message, messagePattern)
    return e
  }
  assert.fail('本该报错，但没有报错')
}

// ─────────────────────────────────────────────────────────────
// name
// ─────────────────────────────────────────────────────────────

test('★★ D236：技能名就是规范里那个 name（kebab、≤64），来源名的收敛不给"第二个名字"', () => {
  // 规范：小写字母/数字/连字符、≤64、必须与目录名一致
  assert.equal(toSkillName('My_Skill'), 'my-skill')
  assert.equal(toSkillName('技能'), '', '全是非法字符 ⇒ 收敛成空，由调用方要求人显式指定')
  assert.equal(toSkillName('a'.repeat(80)).length, 63, '超长截断（与 63 字符的目录名上限同一处）')
  // 带中文的来源名必须显式给名字，否则当场报错（不瞎猜、也不偷偷用一个中文目录名）
  assert.throws(() => assertValidSkillName('技能'), (err: unknown) => {
    assert.ok(err instanceof SkillSourceError)
    assert.equal((err as SkillSourceError).code, 'bad_name')
    return true
  })
  assert.doesNotThrow(() => assertValidSkillName('research-and-write'))
})

describe('name 收敛', () => {
  test('常见写法都能收敛成 kebab-case', () => {
    assert.equal(toSkillName('My_Skill'), 'my-skill')
    assert.equal(toSkillName('Foo.Bar'), 'foo-bar')
    assert.equal(toSkillName('--a--b--'), 'a-b')
    assert.equal(toSkillName('Bubble Sort'), 'bubble-sort')
  })

  test('★ 全非 ASCII 收敛成空串 —— 由调用方报错，而不是猜一个名字', () => {
    // 「技能」这种目录名收敛后是空串。此时**必须报错要求显式指定 name**：
    // 猜一个拼音/序号当目录名，使用者会得到一个自己没起过名字的技能。
    assert.equal(toSkillName('技能'), '')
  })

  test('★ 超过 63 字符会被截断（目录名有长度限制）', () => {
    assert.equal(toSkillName('a'.repeat(200)).length, 63)
  })
})

// ─────────────────────────────────────────────────────────────
// 本地目录
// ─────────────────────────────────────────────────────────────

describe('来源：本地目录', () => {
  test('★ 有 SKILL.md 就装上，并把支持文件一起带上', async () => {
    const dir = await makeSkillDir({
      'SKILL.md': '# 我的技能\n\n标准正文',
      'reference.md': '参考资料',
      'scripts/check.sh': 'echo ok',
    })
    try {
      const r = await resolveLocalPath(dir)
      assert.equal(r.body, '# 我的技能\n\n标准正文')
      assert.equal(r.files['reference.md'], '参考资料')
      assert.equal(
        r.files['scripts/check.sh'],
        'echo ok',
        '★ 子目录里的支持文件也要带——少了它技能就是坏的',
      )
      assert.equal(r.name.startsWith('skill-src-'), true, 'name 由目录名派生')
      assert.equal(r.included.length, 3)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 作者 chmod +x 过的脚本：装进来时 executable 名单里有它（真机实测踩过）', async () => {
    const dir = await makeSkillDir({
      'SKILL.md': '# 带脚本的技能',
      'scripts/probe.sh': 'echo hi',
      'notes.txt': '这不是脚本',
    })
    try {
      await chmod(join(dir, 'scripts/probe.sh'), 0o755)
      const r = await resolveLocalPath(dir)
      assert.deepEqual(
        r.executable,
        ['scripts/probe.sh'],
        '★ 源文件带 +x ⇒ 名单里必须有它——否则注入到工作目录后变回 644，' +
          '模型 `./scripts/probe.sh` 会 permission denied（真 claude / 真 codex 都这样）',
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 来源说不清可执行位时按扩展名兜底（GitHub 不保留 mode）', async () => {
    const dir = await makeSkillDir({
      'SKILL.md': '# 带脚本的技能',
      'scripts/pick.mjs': 'console.log(1)',
      'scripts/run.sh': 'echo ok',
      'reference.md': 'x',
    })
    try {
      // 三个文件都不是 +x：只有 .sh 被兜底拉进名单
      const r = await resolveLocalPath(dir)
      assert.deepEqual(r.executable, ['scripts/run.sh'])
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 没有 SKILL.md ⇒ 拒绝，并且说清"这里到底有什么"', async () => {
    const dir = await makeSkillDir({ 'readme.md': '我不是技能', 'notes.txt': 'x' })
    try {
      const err = await expectSourceError(() => resolveLocalPath(dir), 'missing_skill_md')
      assert.match(err.detail ?? '', /readme\.md/, '★ 要列出目录内容，否则使用者不知道该怎么改')
      assert.match(err.message, /不是技能/)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 只有小写 skill.md ⇒ 拒绝，并点明大小写问题', async () => {
    // macOS 文件系统不分大小写，`skill.md` 在 mac 上"碰巧能用"，Linux 上不行；
    // 而 CLI 找的是大写那个名字。这条测试保证我们**不跟着 mac 一起碰巧**。
    const dir = await makeSkillDir({ 'skill.md': '# 小写' })
    try {
      const err = await expectSourceError(() => resolveLocalPath(dir), 'missing_skill_md')
      assert.match(err.detail ?? '', /SKILL\.md/)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 空 SKILL.md 也算"没有" —— 它同样不会生效', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': '   \n\n  ' })
    try {
      await expectSourceError(() => resolveLocalPath(dir), 'missing_skill_md')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 相对路径被拒绝（它取决于 daemon 从哪儿启动）', async () => {
    const err = await expectSourceError(() => resolveLocalPath('./somewhere'), 'bad_input')
    assert.match(err.message, /绝对路径/)
  })

  test('路径不存在 ⇒ not_found，而不是抛原始 ENOENT', async () => {
    const err = await expectSourceError(
      () => resolveLocalPath('/definitely/not/here/xyz'),
      'not_found',
    )
    assert.match(err.message, /不存在/)
  })

  test('★ 指向普通文件 ⇒ 明确说"技能是目录"', async () => {
    const dir = await makeSkillDir({ 'notes.txt': 'x' })
    try {
      await expectSourceError(() => resolveLocalPath(join(dir, 'notes.txt')), 'not_a_directory')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 直接指向 SKILL.md 文件本身也可以（取它所在的目录）', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': '# 正文', 'a.md': 'A' })
    try {
      const r = await resolveLocalPath(join(dir, 'SKILL.md'))
      assert.equal(r.body, '# 正文')
      assert.equal(r.files['a.md'], 'A', '支持文件照样要带上')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 二进制支持文件**明确不装**并给出原因（不静默、也不写坏）', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': '# 正文' })
    await writeFile(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))
    try {
      const r = await resolveLocalPath(dir)
      assert.equal(r.files['logo.png'], undefined)
      assert.equal(r.ignored.length, 1)
      assert.match(r.ignored[0]!.reason, /二进制/)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ SKILL.md 本身是二进制 ⇒ 直接拒绝', async () => {
    const dir = await makeSkillDir({})
    await writeFile(join(dir, 'SKILL.md'), Buffer.from([0x00, 0x01, 0x02]))
    try {
      await expectSourceError(() => resolveLocalPath(dir), 'binary_file')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 超过单个技能大小上限 ⇒ 拒绝（与注入层同一个上限）', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': 'x'.repeat(MAX_SKILL_BYTES + 1) })
    try {
      await expectSourceError(() => resolveLocalPath(dir), 'too_large')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 文件太多 ⇒ 拒绝（支持文件不是整个仓库）', async () => {
    const files: Record<string, string> = { 'SKILL.md': '# 正文' }
    for (let i = 0; i < MAX_FILES; i++) files[`f${i}.md`] = 'x'
    const dir = await makeSkillDir(files)
    try {
      await expectSourceError(() => resolveLocalPath(dir), 'too_many_files')
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 符号链接不跟随，并记下原因', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': '# 正文', 'real.md': '真文件' })
    await symlink(join(dir, 'real.md'), join(dir, 'link.md'))
    try {
      const r = await resolveLocalPath(dir)
      assert.equal(r.files['link.md'], undefined, '跟随符号链接就可能跑出技能目录')
      assert.equal(
        r.ignored.some((i) => i.path === 'link.md' && /符号链接/.test(i.reason)),
        true,
      )
    } finally {
      await cleanup(dir)
    }
  })

  test('.git 目录不算技能内容', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': '# 正文', '.git/config': '[core]' })
    try {
      const r = await resolveLocalPath(dir)
      assert.equal(r.files['.git/config'], undefined)
      assert.equal(r.ignored.some((i) => /版本库/.test(i.reason)), true)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ `~` 会被展开（从界面上复制来的路径常常带它）', async () => {
    // 不展开的话 `~/x` 会被当成相对路径而拒绝，而使用者看着自己的路径
    // 完全想不通"为什么说我不是绝对路径"
    const err = await expectSourceError(() => resolveLocalPath('~/nonexistent-xyz-123'), 'not_found')
    assert.match(err.message, /不存在/)
  })

  test('显式 name 覆盖派生结果', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': '# 正文' })
    try {
      const r = await resolveLocalPath(dir, { name: 'my-custom-name' })
      assert.equal(r.name, 'my-custom-name')
    } finally {
      await cleanup(dir)
    }
  })
})

describe('文本判定', () => {
  test('含 NUL 字节 ⇒ 不是文本', () => {
    assert.equal(isProbablyText(Buffer.from([0x61, 0x00, 0x62])), false)
  })

  test('★ 非 UTF-8（比如 GBK）也判为非文本 —— 否则会静默变成乱码', () => {
    // "中文" 的 GBK 编码：解码成 utf8 再编码回来不会一致
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])
    assert.equal(isProbablyText(gbk), false)
  })

  test('UTF-8 中文是文本', () => {
    assert.equal(isProbablyText(Buffer.from('中文内容', 'utf8')), true)
  })
})

// ─────────────────────────────────────────────────────────────
// GitHub 链接解析
// ─────────────────────────────────────────────────────────────

describe('GitHub 链接解析', () => {
  test('仓库根 / 目录 / 文件 / Raw 四种形态', () => {
    assert.deepEqual(parseGithubUrl('https://github.com/o/r'), {
      owner: 'o',
      repo: 'r',
      ref: null,
      dir: '',
      file: null,
      form: 'repo',
    })
    assert.deepEqual(parseGithubUrl('https://github.com/o/r/tree/main/skills/foo'), {
      owner: 'o',
      repo: 'r',
      ref: 'main',
      dir: 'skills/foo',
      file: null,
      form: 'tree',
    })
    // blob 指向文件：取它**所在的目录**，这样支持文件也能一起装
    assert.deepEqual(parseGithubUrl('https://github.com/o/r/blob/main/skills/foo/SKILL.md'), {
      owner: 'o',
      repo: 'r',
      ref: 'main',
      dir: 'skills/foo',
      file: 'skills/foo/SKILL.md',
      form: 'blob',
    })
    assert.deepEqual(
      parseGithubUrl('https://raw.githubusercontent.com/o/r/main/skills/foo/SKILL.md'),
      {
        owner: 'o',
        repo: 'r',
        ref: 'main',
        dir: 'skills/foo',
        file: 'skills/foo/SKILL.md',
        form: 'raw',
      },
    )
  })

  test('中文/空格目录名会被解码', () => {
    const t = parseGithubUrl('https://github.com/o/r/tree/main/%E6%8A%80%E8%83%BD')
    assert.equal(t.dir, '技能')
  })

  test('★ http 被拒绝', () => {
    assert.throws(
      () => parseGithubUrl('http://github.com/o/r'),
      (e: SkillSourceError) => e.code === 'unsupported_url',
    )
  })

  test('★ 非白名单主机被拒绝，并引导去用本地路径', () => {
    // 让本地服务去抓任意地址 = 一个对内网的访问跳板。这条守卫是刻意的边界，
    // 不是"还没来得及支持别的站点"。
    const err = (() => {
      try {
        parseGithubUrl('https://evil.example.com/o/r')
      } catch (e) {
        return e as SkillSourceError
      }
      assert.fail('本该拒绝')
    })()
    assert.equal(err.code, 'blocked_host')
    assert.match(err.detail ?? '', /本地目录/)
  })

  test('★ 内网地址同样被拒绝（SSRF 的典型目标）', () => {
    for (const url of [
      'https://127.0.0.1/o/r',
      'https://localhost:8080/o/r',
      'https://169.254.169.254/latest/meta-data',
      'https://api.github.com.evil.com/o/r',
    ]) {
      assert.throws(
        () => parseGithubUrl(url),
        (e: SkillSourceError) => e.code === 'blocked_host',
        url,
      )
    }
  })

  test('不认识的链接形态给出可操作的建议', () => {
    const err = (() => {
      try {
        parseGithubUrl('https://github.com/o/r/issues/1')
      } catch (e) {
        return e as SkillSourceError
      }
      assert.fail('本该拒绝')
    })()
    assert.equal(err.code, 'unsupported_url')
    assert.match(err.detail ?? '', /tree/)
  })

  test('tree 链接缺分支 ⇒ 拒绝', () => {
    assert.throws(
      () => parseGithubUrl('https://github.com/o/r/tree'),
      (e: SkillSourceError) => e.code === 'unsupported_url',
    )
  })
})

// ─────────────────────────────────────────────────────────────
// GitHub 解析（假 fetch）
// ─────────────────────────────────────────────────────────────

describe('来源：GitHub（注入假 fetch，不联网）', () => {
  test('★ tree 链接：SKILL.md 与子目录里的支持文件都装上', async () => {
    const gh = fakeGithub({
      'skills/foo/SKILL.md': '# foo 技能',
      'skills/foo/reference.md': '参考',
      'skills/foo/scripts/run.sh': 'echo hi',
      'skills/bar/SKILL.md': '# 另一个技能',
    })
    try {
      const r = await resolveGithubUrl(
        'https://github.com/o/r/tree/main/skills/foo',
        {},
        { fetchImpl: gh.impl },
      )
      assert.equal(r.body, '# foo 技能')
      assert.equal(r.name, 'foo')
      assert.equal(r.files['reference.md'], '参考')
      assert.equal(r.files['scripts/run.sh'], 'echo hi')
      // ★ 别的技能不能被顺手装进来
      assert.equal(Object.keys(r.files).some((p) => p.includes('bar')), false)
      assert.equal(r.sourceRef, 'github:o/r@main:skills/foo')
    } finally {
      // 这条用例不需要磁盘（内容全在假 GitHub 里），所以什么都不用清。
      //
      // ⚠️ 这里曾经写过 `cleanup(tmpdir())`——它会递归删掉操作系统的临时目录。
      //    永远不要对 `tmpdir()` 本身做 recursive rm。
      assert.equal(gh.calls.length > 0, true)
    }
  })

  test('★ 目录里没有 SKILL.md ⇒ 拒绝，并列出目录内容', async () => {
    const gh = fakeGithub({ 'skills/foo/README.md': '不是技能' })
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/skills/foo', {}, { fetchImpl: gh.impl }),
      'missing_skill_md',
    )
    assert.match(err.detail ?? '', /README\.md/)
  })

  test('★ 404 ⇒ not_found，并提示可能的原因（含分支名带斜杠）', async () => {
    const gh = fakeGithub({}, { status: 404 })
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/nope', {}, { fetchImpl: gh.impl }),
      'not_found',
    )
    assert.match(err.detail ?? '', /斜杠/)
  })

  test('★ 匿名限额用完 ⇒ 专门的错误码与可操作建议', async () => {
    const gh = fakeGithub({}, {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0' },
    })
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/x', {}, { fetchImpl: gh.impl }),
      'github_rate_limited',
    )
    assert.match(err.detail ?? '', /AGENTDECK_GITHUB_TOKEN/)
  })

  test('★ 跳转到白名单之外 ⇒ 拒绝（白名单不能靠第一跳就完事）', async () => {
    // 这是这组里最要紧的一条：一个 302 就能把"只允许 GitHub"变成一句空话
    const impl = (async (): Promise<Response> =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.com/payload' },
      })) as typeof fetch
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/x', {}, { fetchImpl: impl }),
      'blocked_host',
    )
    assert.match(err.message, /跳转/)
  })

  test('★ 响应体超过上限 ⇒ 拒绝（不把内存吃光）', async () => {
    const impl = (async (): Promise<Response> =>
      new Response('{}', {
        status: 200,
        headers: { 'content-length': String(64 * 1024 * 1024) },
      })) as typeof fetch
    await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/x', {}, { fetchImpl: impl }),
      'too_large',
    )
  })

  test('★ blob 链接指向的不是 SKILL.md ⇒ 说清它指向了什么', async () => {
    const gh = fakeGithub({ 'skills/foo/reference.md': 'x' })
    const err = await expectSourceError(
      () =>
        resolveGithubUrl(
          'https://github.com/o/r/blob/main/skills/foo/reference.md',
          {},
          { fetchImpl: gh.impl },
        ),
      'unsupported_url',
    )
    assert.match(err.message, /reference\.md/)
  })

  test('★ blob 链接指向 SKILL.md ⇒ 按所在目录解析，支持文件一起装', async () => {
    const gh = fakeGithub({
      'skills/foo/SKILL.md': '# 正文',
      'skills/foo/extra.md': '额外的',
    })
    const r = await resolveGithubUrl(
      'https://github.com/o/r/blob/main/skills/foo/SKILL.md',
      {},
      { fetchImpl: gh.impl },
    )
    assert.equal(r.body, '# 正文')
    assert.equal(r.files['extra.md'], '额外的', 'blob 链接也要能把支持文件带上')
  })

  test('★ Raw 链接同样按所在目录解析（Raw 按钮复制出来的就是它）', async () => {
    const gh = fakeGithub({
      'skills/foo/SKILL.md': '# 正文',
      'skills/foo/extra.md': '额外的',
    })
    const r = await resolveGithubUrl(
      'https://raw.githubusercontent.com/o/r/main/skills/foo/SKILL.md',
      {},
      { fetchImpl: gh.impl },
    )
    assert.equal(r.body, '# 正文')
    assert.equal(r.files['extra.md'], '额外的')
  })

  test('★ 仓库根没有 SKILL.md ⇒ 拒绝', async () => {
    const gh = fakeGithub({ 'README.md': 'x', 'src/a.ts': 'y' })
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r', {}, { fetchImpl: gh.impl }),
      'missing_skill_md',
    )
    assert.match(err.message, /仓库根/)
  })

  test('支持文件里的二进制被明确跳过', async () => {
    // 假 fetch 只能给文本，所以用 NUL 字符模拟二进制内容
    const gh = fakeGithub({
      'skills/foo/SKILL.md': '# 正文',
      'skills/foo/blob.bin': '\u0000binary',
    })
    const r = await resolveGithubUrl(
      'https://github.com/o/r/tree/main/skills/foo',
      {},
      { fetchImpl: gh.impl },
    )
    assert.equal(r.files['blob.bin'], undefined)
    assert.equal(r.ignored.some((i) => /二进制/.test(i.reason)), true)
  })

  test('★ 深目录不再有上限（分批第 186 批：使用者要求移除深度规则）', async () => {
    const gh = fakeGithub({
      'd/SKILL.md': '# 正文',
      'd/references/a/b/c/d/e/f/g/h/i/deep.md': '深一点也该收',
    })
    const r = await resolveGithubUrl('https://github.com/o/r/tree/main/d', {}, { fetchImpl: gh.impl })
    assert.equal(
      r.included.some((f) => JSON.stringify(f).includes('deep.md')),
      true,
      '已经没有深度上限了 ⇒ 再深的文件也要收下来',
    )
  })
})

// ─────────────────────────────────────────────────────────────
// 远端目录条目
// ─────────────────────────────────────────────────────────────

describe('来源：远端目录条目', () => {
  test('★ body 就是 SKILL.md 的内容', () => {
    const r = resolvePayloadEntry({
      name: 'remote-review',
      body: '# 远端标准',
      sourceRef: 'remote:remote-review@1.0.0',
    })
    assert.equal(r.body, '# 远端标准')
    assert.equal(r.name, 'remote-review')
    assert.equal(r.sourceRef, 'remote:remote-review@1.0.0')
  })

  test('★ files 里有 SKILL.md 时以它为准（而不是和 body 打架）', () => {
    const r = resolvePayloadEntry({
      name: 'x',
      body: '旧的正文',
      files: { 'SKILL.md': '# 文件里的正文', 'a.md': 'A' },
      sourceRef: 'remote:x@1',
    })
    assert.equal(r.body, '# 文件里的正文')
    assert.equal(r.files['a.md'], 'A')
    assert.equal(r.files['SKILL.md'], undefined, 'SKILL.md 不该同时出现在支持文件里')
  })

  test('★ body 与 files 都没有 SKILL.md ⇒ 拒绝', () => {
    assert.throws(
      () => resolvePayloadEntry({ name: 'x', body: '   ', sourceRef: 'remote:x@1' }),
      (e: SkillSourceError) => e.code === 'missing_skill_md',
    )
  })

  test('★ 支持文件路径不许跑出技能目录', () => {
    assert.throws(
      () =>
        resolvePayloadEntry({
          name: 'x',
          body: '# 正文',
          files: { '../../etc/passwd': '坏东西' },
          sourceRef: 'remote:x@1',
        }),
      (e: SkillSourceError) => e.code === 'bad_input',
    )
  })

  test('★ 远端给的 name 不合法 ⇒ 拒绝（它是磁盘目录名）', () => {
    assert.throws(
      () => resolvePayloadEntry({ name: '技能 名称', body: '# 正文', sourceRef: 'remote:x@1' }),
      (e: SkillSourceError) => e.code === 'bad_name',
    )
  })
})

// ─────────────────────────────────────────────────────────────
// 统一入口
// ─────────────────────────────────────────────────────────────

describe('统一入口', () => {
  test('三种来源都能通过同一个入口解析', async () => {
    const dir = await makeSkillDir({ 'SKILL.md': '# 本地' })
    const gh = fakeGithub({ 'd/SKILL.md': '# 远端仓库' })
    try {
      const fromPath = await resolveSkillSource({ kind: 'path', path: dir })
      assert.equal(fromPath.body, '# 本地')

      const fromUrl = await resolveSkillSource(
        { kind: 'url', url: 'https://github.com/o/r/tree/main/d' },
        {},
        { fetchImpl: gh.impl },
      )
      assert.equal(fromUrl.body, '# 远端仓库')

      const fromPayload = await resolveSkillSource({
        kind: 'payload',
        name: 'p',
        body: '# 远端目录',
        sourceRef: 'remote:p@1',
      })
      assert.equal(fromPayload.body, '# 远端目录')
    } finally {
      await cleanup(dir)
    }
  })
})

/**
 * 一个"加速器"的假实现：把 `<base>/<原地址>` 还原成原地址，并**把收到的请求头记下来**。
 *
 * 记请求头是这几条用例的重点：**走代理时不许把 token 交给它**。
 */
function fakeProxyGithub(
  files: Record<string, string>,
  proxyBase = 'https://gh-proxy.org',
): { impl: typeof fetch; seen: Array<{ url: string; authorization: string | null }> } {
  const seen: Array<{ url: string; authorization: string | null }> = []

  const serve = (url: string): Response => {
    const raw = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(.*)$/.exec(url)
    if (raw) {
      const content = files[raw[1]!]
      if (content === undefined) return new Response('not found', { status: 404 })
      return new Response(content, {
        status: 200,
        headers: { 'content-length': String(Buffer.byteLength(content, 'utf8')) },
      })
    }
    const contents = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/(.*?)(?:\?|$)/.exec(url)
    if (contents) {
      const dir = contents[1] ?? ''
      const names = new Map<string, { path: string; isDir: boolean }>()
      for (const path of Object.keys(files)) {
        if (dir !== '' && !path.startsWith(`${dir}/`)) continue
        const rest = dir === '' ? path : path.slice(dir.length + 1)
        const [head, ...tail] = rest.split('/')
        if (!head) continue
        names.set(head, { path: dir === '' ? head : `${dir}/${head}`, isDir: tail.length > 0 })
      }
      const entries = [...names.entries()].map(([name, e]) => ({
        name,
        path: e.path,
        type: e.isDir ? 'dir' : 'file',
        ...(e.isDir
          ? {}
          : {
              size: Buffer.byteLength(files[e.path] ?? '', 'utf8'),
              download_url: `https://raw.githubusercontent.com/o/r/main/${e.path}`,
            }),
      }))
      return new Response(JSON.stringify(entries), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('unexpected url', { status: 500 })
  }

  const impl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const authorization = new Headers((init?.headers ?? {}) as Record<string, string>).get('authorization')
    seen.push({ url, authorization })
    if (!url.startsWith(`${proxyBase}/https://`)) {
      return new Response(`没走代理：${url}`, { status: 502 })
    }
    return serve(url.slice(proxyBase.length + 1))
  }) as typeof fetch

  return { impl, seen }
}

describe('★ GitHub 加速器（可选；第三方，默认不用）', () => {
  test('改写规则：只代理 GitHub 自己的主机，且**不带凭证**', () => {
    const raw = 'https://raw.githubusercontent.com/o/r/main/x/SKILL.md'
    const api = 'https://api.github.com/repos/o/r/contents/x'

    assert.deepEqual(githubRequestTarget(raw, null), { url: raw, sendAuth: true })
    assert.deepEqual(githubRequestTarget(raw, 'https://gh-proxy.org'), {
      url: `https://gh-proxy.org/${raw}`,
      sendAuth: false,
    })
    assert.deepEqual(githubRequestTarget(api, 'https://gh-proxy.org'), {
      url: `https://gh-proxy.org/${api}`,
      sendAuth: false,
    })
    // ★ 使用者自己填的**非 GitHub** 地址不会被"顺手"代理过去：加速器不该变成
    //   一个访问任意地址的跳板（那正是本包白名单存在的理由）
    const other = 'https://evil.example.com/x'
    assert.deepEqual(githubRequestTarget(other, 'https://gh-proxy.org'), {
      url: other,
      sendAuth: true,
    })
  })

  test('加速器地址本身要校验：必须 https、不能就是 GitHub', () => {
    assert.equal(parseGithubProxy('https://gh-proxy.org/'), 'https://gh-proxy.org')
    assert.equal(parseGithubProxy('https://host/gh'), 'https://host/gh', '允许带路径前缀')
    assert.throws(() => parseGithubProxy('http://gh-proxy.org'), /https/)
    assert.throws(() => parseGithubProxy('https://raw.githubusercontent.com'), /GitHub 自己/)
    assert.throws(() => parseGithubProxy('不是 URL'), /合法的 URL/)
  })

  test('★★ 走代理装技能：请求都发给代理，而且**一个 authorization 都不带**', async () => {
    const files = { 'skills/foo/SKILL.md': '# 正文', 'skills/foo/extra.md': '补充' }
    const proxy = fakeProxyGithub(files)

    const resolved = await resolveGithubUrl(
      'https://github.com/o/r/tree/main/skills/foo',
      {},
      {
        fetchImpl: proxy.impl,
        // ⚠️ 故意塞一个 token：它**绝不该**出现在发给代理的请求里
        githubToken: 'secret-token-must-not-leak',
        githubProxy: 'https://gh-proxy.org',
      },
    )

    assert.equal(resolved.body, '# 正文')
    assert.ok(proxy.seen.length > 0)
    for (const req of proxy.seen) {
      assert.ok(req.url.startsWith('https://gh-proxy.org/https://'), `请求该发给代理：${req.url}`)
      assert.equal(
        req.authorization,
        null,
        '★ 凭证不许交给第三方：代理自己带凭证，我们的 token 没理由给它看',
      )
    }
  })

  test('★ 直连时照旧带 token（"不带"是走代理才有的规矩，不是一律去掉）', async () => {
    const seen: Array<string | null> = []
    // 直连用的假 GitHub（**不要求**代理前缀——那正是这条用例在验的事）
    const inner = fakeGithub({ 'skills/foo/SKILL.md': '# 正文' })
    const impl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(new Headers((init?.headers ?? {}) as Record<string, string>).get('authorization'))
      return inner.impl(input as string, init)
    }) as typeof fetch

    await resolveGithubUrl(
      'https://github.com/o/r/tree/main/skills/foo',
      {},
      { fetchImpl: impl, githubToken: 'token-abc' },
    )

    assert.ok(seen.length > 0)
    assert.ok(
      seen.every((h) => h === 'Bearer token-abc'),
      `直连时该带上 token，实际：${JSON.stringify(seen)}`,
    )
  })

  test('★ 配了加速器也不放行其它主机：跳转到白名单外照样被挡', async () => {
    const impl = (async (): Promise<Response> =>
      new Response('', {
        status: 302,
        headers: { location: 'https://evil.example.com/payload' },
      })) as typeof fetch

    await assert.rejects(
      () =>
        resolveGithubUrl(
          'https://github.com/o/r/tree/main/skills/foo',
          {},
          { fetchImpl: impl, githubProxy: 'https://gh-proxy.org' },
        ),
      /白名单/,
    )
  })
})

describe('★ `--github-proxy` 的取值规则（裸写 = 默认加速器）', () => {
  test('★ 裸写旗标 ⇒ 用默认加速器；不给 ⇒ 直连（默认仍然是不开）', () => {
    assert.equal(DEFAULT_GITHUB_PROXY, 'https://gh-proxy.org')
    assert.equal(resolveGithubProxy({ flagValue: true }), DEFAULT_GITHUB_PROXY)
    assert.equal(resolveGithubProxy({ flagValue: '' }), DEFAULT_GITHUB_PROXY, '空串也算裸写')
    assert.equal(resolveGithubProxy({}), null, '★ 没给旗标就是直连——"默认关"这条没有变')
    assert.equal(resolveGithubProxy({ envValue: '' }), null)
  })

  test('★ 给了地址就用它；`off` / `none` 是直连（并且能覆盖环境变量）', () => {
    assert.equal(resolveGithubProxy({ flagValue: 'https://other.example' }), 'https://other.example')
    assert.equal(resolveGithubProxy({ flagValue: 'off' }), null)
    assert.equal(resolveGithubProxy({ flagValue: 'none' }), null)
    assert.equal(
      resolveGithubProxy({ flagValue: 'off', envValue: 'https://gh-proxy.org' }),
      null,
      '命令行优先：环境变量开着也能被这一次的调用盖掉',
    )
    assert.equal(resolveGithubProxy({ envValue: 'off' }), null)
  })

  test('★ 环境变量只在没给旗标时生效；非法地址照旧当场拒绝', () => {
    assert.equal(resolveGithubProxy({ envValue: 'https://gh-proxy.org' }), 'https://gh-proxy.org')
    assert.equal(
      resolveGithubProxy({ flagValue: true, envValue: 'https://other.example' }),
      DEFAULT_GITHUB_PROXY,
      '旗标优先于环境变量',
    )
    assert.throws(() => resolveGithubProxy({ flagValue: 'http://x.com' }), /https/)
    assert.throws(() => resolveGithubProxy({ envValue: '不是 URL' }), /合法的 URL/)
  })
})

describe('★ 清单声明的 include / exclude（"哪些文件是必须的"由维护者声明）', () => {
  test('glob 语义：`**` 跨目录、`*` 不跨、`?` 单字符', () => {
    assert.equal(globToRegExp('docs/**').test('docs/a.png'), true)
    assert.equal(globToRegExp('docs/**').test('docs/x/y.png'), true)
    assert.equal(globToRegExp('docs/**').test('assets/a.png'), false)
    assert.equal(globToRegExp('assets/*.png').test('assets/a.png'), true)
    assert.equal(globToRegExp('assets/*.png').test('assets/x/a.png'), false, '`*` 不跨目录')
    assert.equal(globToRegExp('a?c.txt').test('abc.txt'), true)
    assert.equal(globToRegExp('./docs/**').test('docs/a.png'), true, '开头的 `./` 无所谓')
  })

  test('★ `SKILL.md` 永远不被排除（少了它就不是技能）', () => {
    assert.equal(matchingExclude('SKILL.md', ['**', 'SKILL.md', '*.md']), null)
    assert.equal(matchingExclude('docs/a.png', ['docs/**']), 'docs/**', '别的文件照常排除')
  })

  test('★ 抓取时**在下载之前**剪枝：被排除的文件一个字节都不下、且逐个记进 ignored', async () => {
    // ⚠️ 键是**仓库相对**路径（假 GitHub 按它过滤目录）——目标目录是 skills/foo
    const files = {
      'skills/foo/SKILL.md': '# 正文',
      'skills/foo/references/a.md': '参考',
      'skills/foo/assets/big.png': 'x'.repeat(200_000),
      'skills/foo/docs/readme/hero.md': 'README 图说明',
      'skills/foo/scripts/verify-output/out.png': 'y'.repeat(400_000),
    }
    const gh = fakeGithub(files)
    const resolved = await resolveGithubUrl(
      'https://github.com/o/r/tree/main/skills/foo',
      {},
      { fetchImpl: gh.impl, filter: { exclude: ['docs/**', 'scripts/verify-output/**', 'assets/*.png'] } },
    )

    // 装进来的：只剩该留的
    assert.equal(resolved.body, '# 正文')
    assert.deepEqual(Object.keys(resolved.files), ['references/a.md'])
    // ★ 结构化记下"被清单排除的"（要一路传到界面上）。
    //   ⚠️ 目录图案（`docs/**`）是在**目录那一层**剪掉的，所以记下来的是 `docs/`
    //   而不是它里面的每个文件——这更好：少跑一趟列目录，报出来也更清楚
    //   （"整目录排除了"比"跳过了 12 个文件"更接近维护者写的声明）。
    assert.deepEqual(
      resolved.excluded.map((e) => e.path).sort(),
      ['assets/big.png', 'docs/', 'scripts/verify-output/'],
    )
    // ★ 也必须出现在 `ignored` 里（装进来的记录要如实显示"没装什么"）
    for (const path of ['assets/big.png', 'docs/']) {
      const hit = resolved.ignored.find((i) => i.path === path)
      assert.ok(hit, `${path} 要出现在 ignored 里`)
      assert.match(hit.reason, /清单里排除了/, '原因要说清是清单声明的，不是抓取出错')
    }
    // ★ 真正的判据：那三个文件**一次都没被请求**（不然 3.5 MB 的营销图还是白下）
    assert.ok(
      !gh.calls.some((u) => /big\.png|hero\.md|out\.png/.test(u)),
      `被排除的文件不该被下载，实际请求：${gh.calls.join(' | ')}`,
    )
  })

  test('★ include 是白名单：只取列出的（SKILL.md 始终保留），且不相干的目录**连列都不列**', async () => {
    const files = {
      'skills/foo/SKILL.md': '# 正文',
      'skills/foo/references/a.md': '参考',
      'skills/foo/scripts/run.sh': 'echo',
      'skills/foo/docs/readme/hero.md': '说明',
    }
    const gh = fakeGithub(files)
    const resolved = await resolveGithubUrl(
      'https://github.com/o/r/tree/main/skills/foo',
      {},
      { fetchImpl: gh.impl, filter: { include: ['references/**'] } },
    )
    assert.deepEqual(Object.keys(resolved.files), ['references/a.md'])
    assert.equal(resolved.body, '# 正文', 'SKILL.md 始终保留')
    // 省调用：`docs`/`scripts` 不可能命中 include ⇒ 连它们的目录列表都不该请求
    assert.ok(
      !gh.calls.some((u) => u.includes('contents/docs') || u.includes('contents/scripts')),
      `不相关的目录不该白跑一趟：${gh.calls.join(' | ')}`,
    )
  })

  test('★ 图案形状校验：绝对路径、`..`、排除 SKILL.md 都当场拒绝', () => {
    assert.throws(() => assertValidPathPatterns(['/etc/**'], 'exclude', '第 1 条'), /相对路径/)
    assert.throws(() => assertValidPathPatterns(['../**'], 'exclude', '第 1 条'), /相对路径/)
    assert.throws(() => assertValidPathPatterns(['**'], 'exclude', '第 1 条'), /SKILL\.md/)
    assert.throws(() => assertValidPathPatterns([''], 'exclude', '第 1 条'), /空图案/)
    assert.doesNotThrow(() => assertValidPathPatterns(['docs/**'], 'exclude', '第 1 条'))
  })
})

describe('★ 加速器的 403（分批第 182 批）', () => {
  const tree = {
    tree: [{ path: 'SKILL.md', type: 'blob', size: 10, download_url: 'https://raw.githubusercontent.com/o/r/main/SKILL.md' }],
  }
  const ratelimited = () =>
    new Response('rate', { status: 403, headers: { 'x-ratelimit-remaining': '0' } })

  test('★★★ 走加速器时 403 会**重试**（它在轮换凭证：这一次 0、下一次可能是好的）', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return ratelimited()
    }) as unknown as typeof fetch
    // 一直 403 ⇒ 最终仍然报限额，但**它试过不止一次**（直连时只会有 1 次，见下一条）
    await assert.rejects(
      () =>
        resolveSkillSource(
          { kind: 'url', url: 'https://github.com/o/r' },
          {},
          { fetchImpl, githubProxy: 'https://gh-proxy.org' },
        ),
      (err: Error) => /访问次数用完/.test(err.message),
    )
    assert.equal(calls >= 3, true, `走加速器时要重试（实际请求 ${String(calls)} 次）`)
  })

  test('★★ 直连时 403 + remaining=0 ⇒ 直接报限额（本机 IP 的真限额，重试只会白等）', async () => {
    const fetchImpl = (async () => ratelimited()) as unknown as typeof fetch
    await assert.rejects(
      () => resolveSkillSource({ kind: 'url', url: 'https://github.com/o/r' }, {}, { fetchImpl }),
      (err: Error) => /访问次数用完/.test(err.message),
    )
  })
})

describe('★ 支持文件超上限：跳过而不是整单失败（分批第 183 批）', () => {
  test('★★★ 配图不再因体积被拒（分批第 186 批）；二进制仍然跳过', async () => {
    // 真缺陷回放：distilly 仓库里有个 docs/social-preview.png（859971 字节）⇒
    // 以前整次安装直接报「响应声明的长度是 859971 字节，超过上限 262145」。
    const big = MAX_SUPPORT_FILE_BYTES + 600 * 1024
    const gh = fakeGithub({ 'SKILL.md': '---\nname: with-assets\ndescription: 带配图\n---\n\n# x\n' })
    // 在 contents 列表里加一张"声明 860 KB"的图，并让 raw 返回超限的 content-length
    const impl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/contents/docs')) {
        return new Response(
          JSON.stringify([
            {
              name: 'social-preview.png',
              path: 'docs/social-preview.png',
              type: 'file',
              size: big,
              download_url: 'https://raw.githubusercontent.com/o/r/main/docs/social-preview.png',
            },
          ]),
          { status: 200 },
        )
      }
      if (url.includes('/contents') && !url.endsWith('/contents')) {
        // 根目录列表：补上 docs/ 这一栏
        const res = await gh.impl(url)
        const list = (await res.json()) as unknown[]
        return new Response(
          JSON.stringify([...list, { name: 'docs', path: 'docs', type: 'dir', size: 0 }]),
          { status: 200 },
        )
      }
      if (url.endsWith('social-preview.png')) {
        // 真 PNG 头（含 NUL）⇒ `isProbablyText` 判它是二进制；体积规则已经没有了，
        // 所以这条断言现在考的是"二进制进不了文本库"，不是"太大"
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]), {
          status: 200,
        })
      }
      return gh.impl(url)
    }) as unknown as typeof fetch

    const res = await resolveSkillSource({ kind: 'url', url: 'https://github.com/o/r' }, {}, { fetchImpl: impl })
    // 统一入口回的是 `{body, files, name…}`（不是 `skillMd`）
    assert.equal(res.body.includes('with-assets'), true, '技能本体要装上')
    // 现在**没有体积规则**：这张图不会被"太大"拒掉；它进不了 `files` 是因为
    // `isProbablyText` 判定它是二进制（技能库里存的是字符串，二进制存不下）。
    assert.equal(
      Object.keys(res.files).some((p) => p.includes('social-preview')),
      false,
      '二进制的配图不进技能（与体积无关）',
    )
  })
})

describe('★ 顶层目录按 SKILL.md 提及与否取舍（分批第 185 批；使用者定）', () => {
  test('★★★ references/scripts/templates 无条件收；其它顶层目录**提及才收**，没提的不下并记下来', async () => {
    const gh = fakeGithub({
      'SKILL.md': '---\nname: gated\ndescription: 取舍夹具\n---\n\n# x\n\n流程见 prompts/flows。\n',
      'references/a.md': '参考',
      'scripts/run.sh': 'echo hi',
      'templates/t.md': '模板',
      'prompts/flows/create.md': '被提到 ⇒ 要收',
      'docs/social-preview.png': '没被提到 ⇒ 不收',
    })
    const r = await resolveGithubUrl(
      'https://github.com/o/r',
      {},
      { fetchImpl: gh.impl, onlyMentionedTopDirs: true },
    )
    // 统一入口回的是 `{body, files, ignored, ...}`（没有 `included`/`others`）
    const paths = Object.keys(r.files).join(' ')
    // 三个标准目录无条件在
    assert.match(paths, /references\/a\.md/)
    assert.match(paths, /scripts\/run\.sh/)
    assert.match(paths, /templates\/t\.md/)
    // 提到过的 prompts 收
    assert.match(paths, /prompts\/flows\/create\.md/)
    // 没提到的 docs 不收，而且**如实记下来**（不许静默）
    assert.equal(/docs\/social-preview/.test(paths), false, '没提到的目录不该下载')
    assert.equal(
      r.ignored.some((i) => i.path.includes('docs') && /没有提到/.test(i.reason)),
      true,
      '没下载的目录要出现在忽略清单里（不静默）',
    )
    // 一个字节都没为它发过请求
    assert.equal(gh.calls.some((u) => u.includes('contents/docs')), false)
  })
})

// ─────────────────────────────────────────────────────────────
// 通用目录抓取（resolveGithubTree / resolveLocalTree——智能体包那条路）
// ─────────────────────────────────────────────────────────────

describe('★ 通用目录抓取：不要求 SKILL.md（智能体包用）', () => {
  test('★★★ 目录即实体：agent.json / instructions.md / skills/ 全部收，sourceRef 指回目录', async () => {
    const gh = fakeGithub({
      'agents/writer/agent.json': '{"name":"写作员"}',
      'agents/writer/instructions.md': '你是写作员。',
      'agents/writer/skills/plan/SKILL.md': '# 计划',
      'agents/writer/skills/plan/template.md': '模板',
      'agents/writer/scripts/run.sh': 'echo hi',
    })
    const r = await resolveGithubTree('https://github.com/o/r/tree/main/agents/writer', {
      fetchImpl: gh.impl,
    })
    // 没有 SKILL.md 也照常取回（与 resolveGithubUrl 的分界就在这里）
    assert.equal(r.files['agent.json'], '{"name":"写作员"}')
    assert.equal(r.files['instructions.md'], '你是写作员。')
    assert.equal(r.files['skills/plan/SKILL.md'], '# 计划')
    assert.equal(r.files['skills/plan/template.md'], '模板')
    // 脚本按扩展名兜底可执行（GitHub 不保留 mode，与技能那条路同一做法）
    assert.deepEqual(r.executable, ['scripts/run.sh'])
    assert.equal(r.sourceRef, 'github:o/r@main:agents/writer')
    assert.deepEqual(r.topLevelNames, ['agent.json', 'instructions.md', 'skills', 'scripts'])
    // 别的实体不能被顺手装进来
    assert.equal(Object.keys(r.files).some((p) => p.includes('agents/reader')), false)
  })

  test('★ blob/raw 链接指向文件 ⇒ 拒绝（实体包是一个目录）', async () => {
    const gh = fakeGithub({ 'agents/writer/agent.json': '{}' })
    const err = await expectSourceError(
      () =>
        resolveGithubTree('https://github.com/o/r/blob/main/agents/writer/agent.json', {
          fetchImpl: gh.impl,
        }),
      'unsupported_url',
    )
    assert.match(err.message, /目录/)
  })

  test('★ 二进制文件跳过并记入 ignored，其余照常（与技能那条路同一口径）', async () => {
    const impl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/contents/agents/bot')) {
        return new Response(
          JSON.stringify([
            { name: 'agent.json', path: 'agents/bot/agent.json', type: 'file', size: 6, download_url: 'https://raw.githubusercontent.com/o/r/main/agents/bot/agent.json' },
            { name: 'logo.png', path: 'agents/bot/logo.png', type: 'file', size: 4, download_url: 'https://raw.githubusercontent.com/o/r/main/agents/bot/logo.png' },
          ]),
          { status: 200 },
        )
      }
      if (url.endsWith('logo.png')) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]), { status: 200 })
      }
      return gh.impl(url)
    }) as unknown as typeof fetch

    const gh = fakeGithub({ 'agents/bot/agent.json': '{}' })
    const r = await resolveGithubTree('https://github.com/o/r/tree/main/agents/bot', {
      fetchImpl: impl,
    })
    assert.equal(r.files['agent.json'], '{}')
    assert.equal(Object.keys(r.files).some((p) => p.includes('logo')), false)
    assert.equal(r.ignored.some((i) => i.path === 'logo.png' && /二进制/.test(i.reason)), true)
  })

  test('★ 本地目录：全部文本文件 + stat 到的可执行位（D388 同一做法）', async () => {
    const dir = await makeTempDir('tree-local')
    const agentDir = join(dir, 'agents', 'writer')
    await mkdir(join(agentDir, 'skills', 'plan'), { recursive: true })
    await writeFile(join(agentDir, 'agent.json'), '{"name":"写作员"}')
    await writeFile(join(agentDir, 'instructions.md'), '你是写作员。')
    await writeFile(join(agentDir, 'skills', 'plan', 'SKILL.md'), '# 计划')
    await mkdir(join(agentDir, 'scripts'))
    await writeFile(join(agentDir, 'scripts', 'run.sh'), 'echo hi')
    await chmod(join(agentDir, 'scripts', 'run.sh'), 0o755)
    try {
      const r = await resolveLocalTree(agentDir)
      assert.equal(r.files['agent.json'], '{"name":"写作员"}')
      assert.equal(r.files['skills/plan/SKILL.md'], '# 计划')
      assert.deepEqual(r.executable, ['scripts/run.sh'])
      assert.equal(r.sourceRef, `path:${agentDir}`)
    } finally {
      await cleanup(dir)
    }
  })

  test('★ 本地路径指向文件 ⇒ 拒绝（与 GitHub 那条同一句）', async () => {
    const dir = await makeTempDir('tree-file')
    const filePath = join(dir, 'agent.json')
    await writeFile(filePath, '{}')
    try {
      const err = await expectSourceError(() => resolveLocalTree(filePath), 'not_a_directory')
      assert.match(err.message, /既不是文件也不是目录/)
    } finally {
      await cleanup(dir)
    }
  })
})
