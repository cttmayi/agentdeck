import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'

import { isAllowedHost } from '../apps/daemon/src/server.ts'

/*
 * ★ 2026-11（D303）：**安全边界文档的四件事必须一直被钉住。**
 *
 * 为什么安全文档需要判据：它和其它文档不一样——漂移的代价不是"读者找不到文件"，
 * 而是"读者以为自己在被保护着"。所以这里钉的不是行文，是四件**事实**：
 *   ① 文档里点到的仓库内路径确实存在（同 `tests/doc-code-index.test.ts` 那条的做法：
 *      点不存在的文件 = 读者去翻了个空，而且会以为是自己翻错了）；
 *   ② 工作目录文件响应那条 CSP 的**字符串字面量**里没有 `allow-same-origin`
 *      —— 加上它等于把"agent 写的 html 能读 run 日志"这条路接回去（根 CLAUDE.md 硬约束 8）；
 *   ③ `isAllowedHost` 只认回环（文档 §2 第 2 条声称的"挡 DNS rebinding"就靠它）；
 *   ④ 三句**不舒服但必须如实说**的话还在（不做沙箱隔离 / 把 daemon 当作你自己 /
 *      沙箱不是安全边界）—— 防的是"哪天有人把这几个句子悄悄删掉"。
 */

const ROOT = path.resolve(import.meta.dirname, '..')
const DOC = path.join(ROOT, 'docs', 'reference', 'security.md')
const WORKDIR_FILES = path.join(ROOT, 'apps', 'daemon', 'src', 'workdir-files.ts')

/**
 * 从文档里抠出所有反引号里、以仓库顶层目录开头的路径。
 *
 * 与 D297 那条索引判据同一个口径：只认 `apps/ packages/ tools/ tests/ scripts/ docs/`
 * 开头的东西（`~/.ssh`、`127.0.0.1` 之类当然不是路径）；含通配符或 `~~` 的跳过
 * （它们是说明性写法，不是"去这个文件看"）。
 */
function documentedPaths(md: string): string[] {
  const out = new Set<string>()
  for (const m of md.matchAll(/`([^`\n]+)`/g)) {
    const token = (m[1] as string).trim()
    if (/^(apps|packages|tools|tests|scripts|docs)\//.test(token) === false) continue
    if (token.includes('*') || token.includes('~~') || token.includes('{')) continue
    out.add(token)
  }
  return [...out]
}

/** 抠源码里的**单引号/双引号字符串字面量**（注释用的是反引号与中文引号，不会混进来）。 */
function stringLiterals(src: string): string[] {
  return [...src.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"/g)].map((m) => (m[1] ?? m[2] ?? '') as string)
}

describe('★ 安全边界文档（docs/reference/security.md）', () => {
  const md = fs.readFileSync(DOC, 'utf8')

  test('文档点到的仓库内路径都真的存在', () => {
    const paths = documentedPaths(md)
    assert.ok(paths.length >= 8, `只从文档抽到 ${paths.length} 条路径（预期 ≥ 8）——抽取规则可能失效`)
    const missing = paths.filter((p) => !fs.existsSync(path.join(ROOT, p)))
    assert.deepEqual(
      missing,
      [],
      `文档点了不存在的文件（读者会去翻个空，还以为是自己翻错了）：${missing.join(', ')}`,
    )
  })

  test('★★ 工作目录文件的 CSP 字面量里没有 allow-same-origin', () => {
    /*
     * ⚠️ 只查**字符串字面量**，不查整份源码：文件里有多处注释在解释
     *   "**没有** `allow-same-origin`"（那是为什么不能加的理由），按整份源码 grep
     *   会把解释当成违规。第一版就是这么误报的。
     */
    const literals = stringLiterals(fs.readFileSync(WORKDIR_FILES, 'utf8'))
    const cspLiterals = literals.filter((s) => s.includes('sandbox'))
    assert.ok(cspLiterals.length > 0, 'workdir-files.ts 里找不到带 `sandbox` 的 CSP 字面量')
    assert.ok(
      cspLiterals.some((s) => s.includes('allow-scripts')),
      '工作目录文件的 CSP 要带 `allow-scripts`（画布类交付物禁脚本等于把交付物废了）',
    )
    const offenders = literals.filter((s) => s.includes('allow-same-origin'))
    assert.deepEqual(
      offenders,
      [],
      '★ CSP 字面量里出现了 allow-same-origin —— 那等于把"agent 写的 html 能读 run 日志"这条路接回去',
    )
  })

  test('★★ isAllowedHost 只认回环（挡 DNS rebinding 的那一条）', () => {
    const address = { address: '127.0.0.1', family: 'IPv4', port: 4517 }
    for (const ok of ['127.0.0.1:4517', 'localhost:4517', '[::1]:4517', '127.0.0.1']) {
      assert.equal(isAllowedHost(ok, address), true, `应当接受回环 Host：${ok}`)
    }
    /*
     * 下面是"攻击者的域名解析到 127.0.0.1"那一步：Host 头带的是**攻击者的域名**，
     * 所以我们能认出来。端口也要对得上——同机别的服务不能冒充。
     */
    for (const bad of ['evil.example:4517', '127.0.0.1:9999', '0.0.0.0:4517', '127.0.0.1.evil.example:4517']) {
      assert.equal(isAllowedHost(bad, address), false, `不该接受非回环 Host：${bad}`)
    }
  })

  test('★★ 「关掉上报」这件事：文档指的入口必须真的在界面上（D306）', () => {
    /*
     * ★ 这条判据的来由是一个**持续了半年的假话**：D56（2026-10）把设置抽屉里几节撤掉时，
     * 顺手把「上报开关」那句话改成"界面上暂无入口"——诚实，但等于承认**无路可走**；
     * 而 README 一直承诺"可以关"。真正的入口只有手写 `curl -X PUT …/api/settings`。
     * D306 把开关装回设置页，于是两个地方必须**同时**成立：界面上有那个控件、文档指着它。
     *
     * 反过来也成立：哪天有人把那个控件删了，这条会红——逼着"删界面"与"改文档"一起发生，
     * 而不是又留下一句指向不存在之处的指引（这正是 D56 那次踩的坑）。
     */
    const settingsView = fs.readFileSync(
      path.join(ROOT, 'apps', 'web', 'src', 'views', 'Settings.svelte'),
      'utf8',
    )
    assert.match(settingsView, /data-reporting/, '设置页里没有上报开关（`data-reporting` 那个选择器）')
    assert.match(
      settingsView,
      /writeReportingEnabled/,
      '开关必须走"写进远端再回读"那条路（`writeReportingEnabled`）——直接改本地状态是假的',
    )

    const rootReadme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
    for (const [name, text] of [
      ['docs/reference/security.md', md],
      ['README.md', rootReadme],
    ] as const) {
      assert.equal(
        /界面上(暂无|没有)(这个)?入口/.test(text),
        false,
        `${name} 又写回"界面上没有入口"了，但设置页上那个开关还在（两处必须说同一句话）`,
      )
      assert.match(text, /设置页/, `${name} 没有指到"设置页"上的那个开关，等于没说清怎么关`)
    }
  })

  test('★★ 「如实披露」里那三句话还在（不许被悄悄删掉）', () => {
    /*
     * 这三句是全篇最"不舒服"的部分，也是最容易被后来的整理者顺手抹平的：
     *   · 不做沙箱隔离（NG7）—— 范围决定，不是待办；
     *   · 把 daemon 当作你自己来运行 —— 权限事实；
     *   · 沙箱不是安全边界 —— 防"以为被保护着"。
     */
    assert.match(md, /不做沙箱隔离/, '文档没有「不做沙箱隔离（NG7）」这一句')
    assert.match(md, /把 daemon 当作(「)?你自己/, '文档没有「把 daemon 当作你自己来运行」这一句')
    assert.match(md, /不是安全边界/, '文档没有「沙箱不是安全边界」这一句')
    assert.match(md, /allow-same-origin/, '文档没有写 CSP 那条硬纪律（allow-same-origin 不许加）')
    assert.match(md, /远程代码执行/, '文档没有披露"暴露到回环之外就是远程代码执行"')
  })
})
