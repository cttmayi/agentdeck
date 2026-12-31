import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
  resolveGithubSkillPack,
  resolveGithubUrl,
  resolveLocalSkillPack,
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
 * **③ 测试绝不联网。** 所有 GitHub 路径都注入假 gitExec（NFR-T-01）。
 */

async function makeSkillDir(files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir('skill-src')
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  return dir
}

// ─────────────────────────────────────────────────────────────
// 假 git（2026-12 起 GitHub 抓取走 git 部分检出）
// ─────────────────────────────────────────────────────────────

/**
 * 用一张 `相对目标目录的路径 → 内容` 的表假装 sparse-checkout 的结果。
 *
 * 故意按 **git 的调用序列**来假装（clone → sparse-checkout set → checkout），
 * 而不是按"我们的代码怎么调"：clone 时记下临时目录，set 时在
 * `临时目录/目标目录` 下造出文件——这样 resolve 后读的是**真实文件**，
 * 与真实 git 检出的产物同一形态（可执行位也真 chmod）。
 */
function fakeGitCheckout(
  files: Record<string, string>,
  options: { executable?: string[] } = {},
): { exec: (args: readonly string[], timeoutMs: number) => Promise<void>; calls: string[] } {
  const calls: string[] = []
  let tmp: string | null = null
  let placed = false
  const exec = async (args: readonly string[]): Promise<void> => {
    calls.push(args.join(' '))
    if (args.includes('clone')) {
      tmp = args[args.length - 1]!
      return
    }
    if (tmp === null || placed) return
    const isSet = args.includes('sparse-checkout')
    // 仓库根（无 set）时文件直接落在临时目录根
    const dir = isSet ? args[args.length - 1]! : ''
    const base = join(tmp, dir)
    await mkdir(base, { recursive: true })
    for (const [rel, text] of Object.entries(files)) {
      const full = join(base, rel)
      await mkdir(dirname(full), { recursive: true })
      await writeFile(full, text)
      if (options.executable?.includes(rel)) await chmod(full, 0o755)
    }
    placed = true
  }
  return { exec, calls }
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

  test(
    '★ 作者 chmod +x 过的脚本：装进来时 executable 名单里有它（真机实测踩过）',
    { skip: process.platform === 'win32' },
    async () => {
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
    },
  )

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

describe('来源：GitHub（git 部分检出，注入假 gitExec，不联网）', () => {
  test('★ tree 链接：SKILL.md 与子目录里的支持文件都装上', async () => {
    const gh = fakeGitCheckout({
      'SKILL.md': '# foo 技能',
      'reference.md': '参考',
      'scripts/run.sh': 'echo hi',
    })
    const r = await resolveGithubUrl('https://github.com/o/r/tree/main/skills/foo', {}, { gitExec: gh.exec })
    assert.equal(r.body, '# foo 技能')
    assert.equal(r.name, 'foo')
    assert.equal(r.files['reference.md'], '参考')
    assert.equal(r.files['scripts/run.sh'], 'echo hi')
    assert.equal(r.sourceRef, 'github:o/r@main:skills/foo')
    // clone 只下目标目录（sparse-checkout set skills/foo），不碰仓库其余部分
    assert.equal(gh.calls.some((c) => c.includes('sparse-checkout set skills/foo')), true)
  })

  test('★ 目录里没有 SKILL.md ⇒ 拒绝，并列出目录内容', async () => {
    const gh = fakeGitCheckout({ 'README.md': '不是技能' })
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/skills/foo', {}, { gitExec: gh.exec }),
      'missing_skill_md',
    )
    assert.match(err.detail ?? '', /README\.md/)
  })

  test('★ blob 链接指向的不是 SKILL.md ⇒ 说清它指向了什么', async () => {
    const err = await expectSourceError(
      () =>
        resolveGithubUrl('https://github.com/o/r/blob/main/skills/foo/reference.md', {}, {
          gitExec: fakeGitCheckout({}).exec,
        }),
      'unsupported_url',
    )
    assert.match(err.message, /reference\.md/)
  })

  test('★ blob 链接指向 SKILL.md ⇒ 按所在目录解析，支持文件一起装', async () => {
    const gh = fakeGitCheckout({ 'SKILL.md': '# 正文', 'extra.md': '额外的' })
    const r = await resolveGithubUrl('https://github.com/o/r/blob/main/skills/foo/SKILL.md', {}, { gitExec: gh.exec })
    assert.equal(r.body, '# 正文')
    assert.equal(r.files['extra.md'], '额外的', 'blob 链接也要能把支持文件带上')
  })

  test('★ Raw 链接同样按所在目录解析（Raw 按钮复制出来的就是它）', async () => {
    const gh = fakeGitCheckout({ 'SKILL.md': '# 正文', 'extra.md': '额外的' })
    const r = await resolveGithubUrl(
      'https://raw.githubusercontent.com/o/r/main/skills/foo/SKILL.md',
      {},
      { gitExec: gh.exec },
    )
    assert.equal(r.body, '# 正文')
    assert.equal(r.files['extra.md'], '额外的')
  })

  test('★ 仓库根没有 SKILL.md ⇒ 拒绝', async () => {
    const gh = fakeGitCheckout({ 'README.md': 'x', 'src/a.ts': 'y' })
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r', {}, { gitExec: gh.exec }),
      'missing_skill_md',
    )
    assert.match(err.message, /仓库根/)
  })

  test('支持文件里的二进制被明确跳过', async () => {
    const gh = fakeGitCheckout({ 'SKILL.md': '# 正文', 'blob.bin': '\u0000binary' })
    const r = await resolveGithubUrl('https://github.com/o/r/tree/main/skills/foo', {}, { gitExec: gh.exec })
    assert.equal(r.files['blob.bin'], undefined)
    assert.equal(r.ignored.some((i) => /二进制/.test(i.reason)), true)
  })

  test('★ 深目录不再有上限（分批第 186 批：使用者要求移除深度规则）', async () => {
    const gh = fakeGitCheckout({
      'SKILL.md': '# 正文',
      'references/a/b/c/d/e/f/g/h/i/deep.md': '深一点也该收',
    })
    const r = await resolveGithubUrl('https://github.com/o/r/tree/main/d', {}, { gitExec: gh.exec })
    assert.equal(
      r.included.some((f) => JSON.stringify(f).includes('deep.md')),
      true,
      '已经没有深度上限了 ⇒ 再深的文件也要收下来',
    )
  })

  test('★ git 命令失败 ⇒ git_failed，并提示需要本机 git', async () => {
    const exec = async () => {
      throw new SkillSourceError(
        'git_failed',
        'git 命令失败（exit 1）：git clone …',
        '需要本机装有 git（GitHub 安装走 git 部分检出）。',
      )
    }
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/d', {}, { gitExec: exec }),
      'git_failed',
    )
    assert.match(err.detail ?? '', /需要本机装有 git/)
  })

  test('★ git 卡住 ⇒ 总超时到点报 timeout，不无限挂（使用者拍板）', async () => {
    const exec = async () => {
      await new Promise((_, reject) => {
        setTimeout(() => {
          reject(new SkillSourceError('timeout', 'git 命令超过 60 秒还没完成，已停止。'))
        }, 60)
      })
    }
    const err = await expectSourceError(
      () => resolveGithubUrl('https://github.com/o/r/tree/main/d', {}, { gitExec: exec, treeTimeoutMs: 60 }),
      'timeout',
    )
    assert.match(err.message, /git 命令/)
  })

  test('★ 私有仓库令牌经 git extraHeader 传给 git', async () => {
    const gh = fakeGitCheckout({ 'SKILL.md': '# 正文' })
    await resolveGithubUrl('https://github.com/o/r/tree/main/d', {}, { gitExec: gh.exec, githubToken: 'tok123' })
    assert.equal(gh.calls.some((c) => c.includes('http.extraHeader=Authorization: Bearer tok123')), true)
  })
})

describe('★ D531：git 下载也走加速器（前缀模式）', () => {
  test('★ 配了 githubProxy ⇒ clone 的 URL 是 代理前缀 + 原 URL', async () => {
    const gh = fakeGitCheckout({ 'SKILL.md': '# 正文' })
    await resolveGithubTree('https://github.com/o/r', { gitExec: gh.exec, githubProxy: 'https://gh-proxy.org' })
    const cloneCall = gh.calls.find((c) => c.includes('clone'))
    assert.ok(cloneCall, '应当有一次 clone 调用')
    assert.match(
      cloneCall,
      /https:\/\/gh-proxy\.org\/https:\/\/github\.com\/o\/r\.git/,
      `clone URL 应是代理前缀模式：${cloneCall}`,
    )
  })

  test('★ 走代理时不带我们的 token（代理自己有凭证，token 不该交给第三方）', async () => {
    const gh = fakeGitCheckout({ 'SKILL.md': '# 正文' })
    await resolveGithubTree('https://github.com/o/r', {
      gitExec: gh.exec,
      githubProxy: 'https://gh-proxy.org',
      githubToken: 'tok123',
    })
    assert.equal(
      gh.calls.some((c) => c.includes('http.extraHeader=Authorization')),
      false,
      '走代理时不带 Authorization',
    )
  })
})

// ─────────────────────────────────────────────────────────────
// 通用目录抓取（实体包）
// ─────────────────────────────────────────────────────────────

describe('★ resolveGithubTree：实体包（git 部分检出）', () => {
  test('★ tree 链接取实体包：目录递归、二进制跳过、可执行位真实保留', async () => {
    const gh = fakeGitCheckout(
      {
        'agent.json': '{"name":"A"}',
        'instructions.md': '指令',
        'skills/plan/SKILL.md': '# 计划',
        'skills/plan/run.sh': 'echo hi',
        'skills/plan/blob.bin': '\u0000bin',
      },
      { executable: ['skills/plan/run.sh'] },
    )
    const r = await resolveGithubTree('https://github.com/o/r/tree/main/agents/w/A', { gitExec: gh.exec })
    assert.equal(r.files['agent.json'], '{"name":"A"}')
    assert.equal(r.files['instructions.md'], '指令')
    assert.equal(r.files['skills/plan/SKILL.md'], '# 计划')
    assert.equal(r.files['skills/plan/run.sh'], 'echo hi')
    assert.equal(r.files['skills/plan/blob.bin'], undefined, '二进制跳过、不进 files')
    assert.equal(r.ignored.some((i) => /二进制/.test(i.reason)), true)
    // ★ git 检出保留 mode ⇒ 可执行位是真实 stat 到的（不再需要扩展名兜底）
    if (process.platform !== 'win32') {
      assert.deepEqual(r.executable, ['skills/plan/run.sh'])
    }
    assert.equal(r.sourceRef, 'github:o/r@main:agents/w/A')
    assert.equal(r.resolvedFrom, 'o/r@main:agents/w/A')
  })

  test('★ 仓库根即实体包（无需 sparse-checkout set）', async () => {
    const gh = fakeGitCheckout({ 'agent.json': '{"name":"A"}', 'instructions.md': '指令' })
    const r = await resolveGithubTree('https://github.com/o/r', { gitExec: gh.exec })
    assert.equal(r.files['agent.json'], '{"name":"A"}')
    assert.equal(gh.calls.some((c) => c.includes('sparse-checkout set')), false)
  })

  test('★ git 失败 ⇒ git_failed', async () => {
    const exec = async () => {
      throw new SkillSourceError('git_failed', 'git 命令失败（exit 1）：git clone …', '需要本机装有 git（GitHub 安装走 git 部分检出）。')
    }
    await expectSourceError(
      () => resolveGithubTree('https://github.com/o/r/tree/main/agents/w/A', { gitExec: exec }),
      'git_failed',
    )
  })

  test('★ 超时到点报 timeout', async () => {
    const exec = async () => {
      await new Promise((_, reject) => {
        setTimeout(() => {
          reject(new SkillSourceError('timeout', 'git 命令超过 60 秒还没完成，已停止。'))
        }, 60)
      })
    }
    await expectSourceError(
      () => resolveGithubTree('https://github.com/o/r/tree/main/agents/w/A', { gitExec: exec, treeTimeoutMs: 60 }),
      'timeout',
    )
  })
})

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
    const gh = fakeGitCheckout({ 'SKILL.md': '# 远端仓库' })
    try {
      const fromPath = await resolveSkillSource({ kind: 'path', path: dir })
      assert.equal(fromPath.body, '# 本地')

      const fromUrl = await resolveSkillSource(
        { kind: 'url', url: 'https://github.com/o/r/tree/main/d' },
        {},
        { gitExec: gh.exec },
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


// ─────────────────────────────────────────────────────────────
// 本地实体包（resolveLocalTree——智能体包那条路；GitHub 实体包见上面的
//「resolveGithubTree：实体包（git 部分检出）」describe）
// ─────────────────────────────────────────────────────────────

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

  test('★ 抓取后**本地剪枝**：被排除的文件不进库、且逐个记进 ignored', async () => {
    // ★ 2026-12（git 部分检出）：git 只能目录级下载，include/exclude 变成**下载后
    //   本地剪枝**——收的文件集合与 HTTP 路一致，代价是没被排除的目录也下了
    //   （使用者选"共 code"时已知并接受：不再有"一个字节都不下"的承诺）。
    const gh = fakeGitCheckout({
      'SKILL.md': '# 正文',
      'references/a.md': '参考',
      'assets/big.png': 'x'.repeat(200_000),
      'docs/readme/hero.md': 'README 图说明',
      'scripts/verify-output/out.png': 'y'.repeat(400_000),
    })
    const resolved = await resolveGithubUrl(
      'https://github.com/o/r/tree/main/skills/foo',
      {},
      { gitExec: gh.exec, filter: { exclude: ['docs/**', 'scripts/verify-output/**', 'assets/*.png'] } },
    )

    // 装进来的：只剩该留的
    assert.equal(resolved.body, '# 正文')
    assert.deepEqual(Object.keys(resolved.files), ['references/a.md'])
    // ★ 结构化记下"被清单排除的"（要一路传到界面上）。目录图案（`docs/**`）在
    //   目录那一层剪掉 ⇒ 记下来的是 `docs/`（"整目录排除了"比"跳过了 12 个文件"
    //   更接近维护者写的声明）。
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
  })

  test('★ include 是白名单：只取列出的（SKILL.md 始终保留）', async () => {
    const gh = fakeGitCheckout({
      'SKILL.md': '# 正文',
      'references/a.md': '参考',
      'scripts/run.sh': 'echo',
      'docs/readme/hero.md': '说明',
    })
    const resolved = await resolveGithubUrl(
      'https://github.com/o/r/tree/main/skills/foo',
      {},
      { gitExec: gh.exec, filter: { include: ['references/**'] } },
    )
    assert.deepEqual(Object.keys(resolved.files), ['references/a.md'])
    assert.equal(resolved.body, '# 正文', 'SKILL.md 始终保留')
  })

  test('★ 图案形状校验：绝对路径、`..`、排除 SKILL.md 都当场拒绝', () => {
    assert.throws(() => assertValidPathPatterns(['/etc/**'], 'exclude', '第 1 条'), /相对路径/)
    assert.throws(() => assertValidPathPatterns(['../**'], 'exclude', '第 1 条'), /相对路径/)
    assert.throws(() => assertValidPathPatterns(['**'], 'exclude', '第 1 条'), /SKILL\.md/)
    assert.throws(() => assertValidPathPatterns([''], 'exclude', '第 1 条'), /空图案/)
    assert.doesNotThrow(() => assertValidPathPatterns(['docs/**'], 'exclude', '第 1 条'))
  })
})

describe('★ 支持文件超上限：跳过而不是整单失败（分批第 183 批；git 路同样成立）', () => {
  test('★★★ 配图不再因体积被拒；二进制仍然跳过', async () => {
    // 真缺陷回放：distilly 仓库里有个 docs/social-preview.png（859971 字节）⇒
    // 以前整次安装直接报「响应声明的长度是 859971 字节，超过上限 262145」。
    // 2026-12（git 部分检出）：git 下载后走本地收集，`collectLocal` 对支持文件
    // 做同一句软跳过——这个语义不能因为换了抓取方式就回退。
    const big = 'x'.repeat(MAX_SUPPORT_FILE_BYTES + 600 * 1024)
    const gh = fakeGitCheckout({
      'SKILL.md': '---\nname: with-assets\ndescription: 带配图\n---\n\n# x\n',
      'docs/social-preview.png': '\u0000PNG 二进制内容（NUL 头）',
      'big.txt': big,
    })
    const res = await resolveSkillSource(
      { kind: 'url', url: 'https://github.com/o/r' },
      {},
      { gitExec: gh.exec },
    )
    assert.equal(res.body.includes('with-assets'), true, '技能本体要装上')
    // 超限的文本支持文件：跳过并记进 ignored（不挡整单）
    assert.equal(Object.keys(res.files).some((p) => p.includes('big.txt')), false)
    assert.equal(res.ignored.some((i) => i.path === 'big.txt' && /超过单文件上限/.test(i.reason)), true)
    // 二进制配图：进不了技能（`isProbablyText` 判定是二进制，技能库存的是字符串）
    assert.equal(Object.keys(res.files).some((p) => p.includes('social-preview')), false)
  })
})

describe('★ 顶层目录按 SKILL.md 提及与否取舍（分批第 185 批；git 路本地取舍）', () => {
  test('★★★ references/scripts/templates 无条件收；其它顶层目录**提及才收**，没提的不收并记下来', async () => {
    // ★ 2026-12（git 部分检出）：整目录下载后**本地**按 SKILL.md 取舍——收的文件
    //   集合与 HTTP 路一致，代价是没提到的目录也下了（使用者已知并接受）。
    const gh = fakeGitCheckout({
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
      { gitExec: gh.exec, onlyMentionedTopDirs: true },
    )
    const paths = Object.keys(r.files).join(' ')
    // 三个标准目录无条件在
    assert.match(paths, /references\/a\.md/)
    assert.match(paths, /scripts\/run\.sh/)
    assert.match(paths, /templates\/t\.md/)
    // 提到过的 prompts 收
    assert.match(paths, /prompts\/flows\/create\.md/)
    // 没提到的 docs 不收，而且**如实记下来**（不许静默）
    assert.equal(/docs\/social-preview/.test(paths), false, '没提到的目录不该进库')
    assert.equal(
      r.ignored.some((i) => i.path.includes('docs') && /没有提到/.test(i.reason)),
      true,
      '没进的目录要出现在忽略清单里（不静默）',
    )
  })
})

describe('★ 本地实体包（resolveLocalTree——智能体包那条路；GitHub 实体包见上面「resolveGithubTree：实体包（git 部分检出）」describe）', () => {
  test(
    '★ 本地目录：全部文本文件 + stat 到的可执行位（D388 同一做法）',
    { skip: process.platform === 'win32' },
    async () => {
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
    },
  )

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

describe('★ 技能包：来源定义的直属 Skill 集合', () => {
  test('本地技能包只收直属 SKILL.md 目录，并为成员保留来源身份', async () => {
    const dir = await makeTempDir('skill-pack-local')
    try {
      await mkdir(join(dir, 'alpha', 'scripts'), { recursive: true })
      await mkdir(join(dir, 'beta'), { recursive: true })
      await mkdir(join(dir, 'notes'), { recursive: true })
      await writeFile(join(dir, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: A\n---\nA')
      await writeFile(join(dir, 'alpha', 'scripts', 'run.sh'), 'echo alpha')
      await writeFile(join(dir, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: B\n---\nB')
      await writeFile(join(dir, 'notes', 'README.md'), 'not a skill')

      const pack = await resolveLocalSkillPack(dir)
      assert.deepEqual(pack.skills.map((skill) => skill.name), ['alpha', 'beta'])
      assert.equal(pack.skills[0]?.files['scripts/run.sh'], 'echo alpha')
      assert.equal(pack.skills[0]?.sourceRef, `path:${dir}/alpha`)
      assert.equal(pack.ignored.some((item) => item.path === 'notes/'), true)
      assert.equal(pack.ignored.some((item) => item.path === 'notes/README.md'), false)
    } finally {
      await cleanup(dir)
    }
  })

  test('GitHub 技能包与单 Skill 共用 git 部分检出和成员校验', async () => {
    const gh = fakeGitCheckout({
      'alpha/SKILL.md': '---\nname: alpha\ndescription: A\n---\nA',
      'beta/SKILL.md': '---\nname: beta\ndescription: B\n---\nB',
      'notes/README.md': 'ignored',
    })
    const pack = await resolveGithubSkillPack(
      'https://github.com/o/r/tree/main/skills',
      { gitExec: gh.exec },
    )
    assert.deepEqual(pack.skills.map((skill) => skill.name), ['alpha', 'beta'])
    assert.equal(pack.sourceRef, 'github:o/r@main:skills')
    assert.equal(pack.skills[0]?.sourceRef, 'github:o/r@main:skills/alpha')
  })

  test('完全没有成员目录时明确拒绝，不产出空技能包', async () => {
    const dir = await makeTempDir('skill-pack-empty')
    try {
      await writeFile(join(dir, 'README.md'), 'hello')
      await expectSourceError(() => resolveLocalSkillPack(dir), 'missing_skill_md')
    } finally {
      await cleanup(dir)
    }
  })
})
