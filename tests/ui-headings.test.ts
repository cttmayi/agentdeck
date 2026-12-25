import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 标题层级与卡片外壳只有一处定义（D179）。
 *
 * 规则写在 `docs/design/ui-style.md` §2.9：
 *   页名 `h1.page-name`(15px) → 这一块的名字 `h2`(17px) → 分段 `h3`(17px)
 *   → 段内小节 `h4`(13px/dim)；标签档（`label` / `.cell-label` / 看板列头）**不是标题**。
 *   卡片 = `.card-grid`（网格）+ `.main-panel`（外壳），关于页与设置页同一套。
 *
 * 为什么要这组判据（三个都是量出来的现状，不是假想）：
 *   · `h2` 曾经是 22px，于是 `.detail-head` / `.pane-head` / `.main-panel-head` /
 *     `.mem-preview-head` **四处各写一遍**"把 h2 压回 17px"——同一个值写四遍，
 *     就等于没有层级定义，谁再写第五遍也没人会问为什么；
 *   · "段内小节"有过四种写法（`<h4>` / `<span class="cell-label">` /
 *     `<div class="proc-head">` / `<h3 class="artifact-sub">`），字号都 13px，
 *     字色与权重各不相同，其中 `.artifact-sub` 标签说"分段"、样式说"小节"；
 *   · 卡片壳两套（`.ab-card` 私有、`.main-panel` 全局），网格两份逐字相同。
 *
 * 每一条都能在源码里数清楚；观感那部分（字号到底多大）由探针在真 Chrome 里量
 * （`tools/layout-probe` 的 `headings.*`），两边各管一半。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'apps/web/src')
const UI_CSS = join(ROOT, 'packages/ui/src/styles/app.css')

function svelteFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) svelteFiles(full, out)
    else if (entry.name.endsWith('.svelte')) out.push(full)
  }
  return out
}

const sources = svelteFiles(SRC).map((full) => ({
  rel: full.slice(ROOT.length + 1).split(sep).join('/'),
  text: readFileSync(full, 'utf8'),
}))

/** 取出文件里 `<style>` 块的内容（只看样式，不看模板/脚本里的字符串；注释也剥掉） */
function styleBlocks(text: string): string {
  return text
    .split('<style>')
    .slice(1)
    .map((part) => (part.split('</style>')[0] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n')
}

/** 样式块里命中某个选择器前缀的规则体（到第一个 `}` 为止，够用来判字号） */
function ruleBodies(style: string, selectorPattern: RegExp): string[] {
  const bodies: string[] = []
  const re = new RegExp(`${selectorPattern.source}\\s*\\{`, 'g')
  for (const m of style.matchAll(re)) {
    const start = (m.index ?? 0) + m[0].length
    const end = style.indexOf('}', start)
    if (end > start) bodies.push(style.slice(start, end))
  }
  return bodies
}

test('★ 页名唯一：`<h1>` 只许出现在顶栏（一页一个）', () => {
  const offenders = sources.filter((s) => /<h1\b/.test(s.text)).map((s) => s.rel)
  assert.deepEqual(offenders, ['apps/web/src/components/Topbar.svelte'])
  const topbar = sources.find((s) => s.rel.endsWith('Topbar.svelte'))
  assert.ok(topbar)
  assert.match(topbar.text, /<h1 class="page-name">/, '顶栏的页名必须带 `.page-name`')
})

test('★★ 字号只在 app.css 一处定义：组件里不许给 h2/h3/h4 写 `font-size`', () => {
  /**
   * 白名单原来是 `PromptEditor`（浮层工具条的标题自带 14px）。
   * ★ D194 把那个 `<h3>` 换成了非标题元素（`<span class="pe-head-name">`，
   *   14/600 一字不改），于是这里**没有例外了**——真出现第二个要自带字号的标题，
   *   得先说明它为什么不属页面层级，再加进这张表。
   */
  const ALLOW = new Set<string>([])
  const offenders: string[] = []
  for (const { rel, text } of sources) {
    if (ALLOW.has(rel)) continue
    const style = styleBlocks(text)
    for (const body of ruleBodies(style, /(?:\s|^|>)[^,{}]*\bh[234]\b/)) {
      if (/font-size/.test(body)) offenders.push(`${rel} → ${body.trim().replace(/\s+/g, ' ')}`)
    }
  }
  assert.deepEqual(offenders, [], `标题字号不许在组件里覆盖（见 ui-style.md §2.9）：\n${offenders.join('\n')}`)

  // app.css 里那把梯子必须还是四个值（改这个层级得同一批改文档与探针）
  const css = readFileSync(UI_CSS, 'utf8')
  const ladder = ['h1', 'h2', 'h3', 'h4'].map((tag) => {
    const m = css.match(new RegExp(`(?:^|\\n)${tag} \\{ font-size: var\\(--fs-(\\w+)\\)`))
    return m ? m[1] : null
  })
  // ★ D197：h3 从 `lg`(17) 压到 `md`(15)——三档 17 / 15 / 13，两两差 2px。
  assert.deepEqual(
    ladder.slice(1),
    ['lg', 'md', 'sm'],
    `四级梯子被改了（现在：${ladder.join(' / ')}）——改层级必须同一批改 ui-style.md §2.9 与探针 headings.*`,
  )
})

test('★★ 段内小节只有一种写法：`h4`（不许再用伪小节的四种方言）', () => {
  // 两个曾用"假小节"的地方，现在标签必须就是 h4
  const mustBeH4: Array<[string, string]> = [
    /*
     * ⚠️ D333：这里原来还有沉淀页的两行——`CrystallizeView.svelte` 的 `proc-head` 与
     *   `CrystallizeArtifactPane.svelte` 的 `artifact-sub`。那些组件随沉淀退场删了，
     *   判据不能指向不存在的文件（那条"文件必须存在"的断言正是这个用途）。
     */
  ]
  /** 剥掉注释：讲历史时注释里会提到旧写法（`<h3 class="artifact-sub">`），那不是违规 */
  const stripComments = (text: string) =>
    text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

  for (const [rel, cls] of mustBeH4) {
    const source = sources.find((s) => s.rel === rel)
    assert.ok(source, `${rel} 不存在`)
    const code = stripComments(source.text)
    assert.match(
      code,
      new RegExp(`<h4[^>]*class="${cls}"`),
      `${rel} 的 \`${cls}\` 必须是 \`<h4>\`（段内小节那一档）`,
    )
    assert.doesNotMatch(
      code,
      new RegExp(`<h[123]\\b[^>]*class="${cls}"`),
      `${rel} 的 \`${cls}\` 不许再用 h1/h2/h3 标签`,
    )
  }

  // 标签档（不是标题）不许打成标题标签：看板列头曾经是 `<h4>` 却按 12px 大写标签写样式
  const offenders: string[] = []
  for (const { rel, text } of sources) {
    for (const m of text.matchAll(/<h[1-4]\b[^>]*class="([^"]*)"/g)) {
      const cls = m[1] ?? ''
      if (/label|col-|hint/i.test(cls)) offenders.push(`${rel} → <h*> class="${cls}"`)
    }
  }
  assert.deepEqual(offenders, [], `标签档（label / 列头）不许用标题标签：\n${offenders.join('\n')}`)
})

test('★★ 卡片只有一套壳：`.card-grid` 网格 + `.main-panel` 卡片（关于页与设置页同一套）', () => {
  const offenders: string[] = []
  for (const { rel, text } of sources) {
    for (const m of text.matchAll(/class="([^"]*)"/g)) {
      const cls = m[1] ?? ''
      // 页面私有的卡片壳与网格：这两个名字本身就是"第二套"
      if (/(^|\s)(ab-card|set-card|ab-grid|set-grid)($|\s)/.test(cls)) {
        offenders.push(`${rel} → class="${cls}"`)
      }
    }
  }
  assert.deepEqual(offenders, [], `卡片壳只许全局这一套（ui-style.md §2.9）：\n${offenders.join('\n')}`)

  // 卡片网格只有一份定义（在 app.css）；两份逐字相同的旧网格（`.ab-grid` / `.set-grid`）不许回来
  // ⚠️ 只管**卡片**网格：`.cell` / `.field-row` / 记录那种两列排布是别的结构，不在这条里
  //   （第一版写成"凡 `repeat(2, minmax(0,1fr))` 都违规"，把四个页面的单元格网格全报红了）。
  const css = readFileSync(UI_CSS, 'utf8')
  assert.equal((css.match(/\.card-grid \{/g) ?? []).length, 1, '`.card-grid` 在 app.css 里必须只有一处定义')
  assert.deepEqual(offenders, [], offenders.join('\n'))

  // 用到卡片的两页必须真的用全局壳（数量按现状钉住，多一张少一张都要有人看）
  // ⚠️ 用**完整路径**找：`endsWith('Settings.svelte')` 会先撞上 `ChatSettings.svelte` /
  //   `CrystallizeSettings.svelte` / `WorkspaceSettings.svelte`（第一版就撞了，报"找不到 .card-grid"）
  const about = sources.find((s) => s.rel === 'apps/web/src/views/About.svelte')
  const settings = sources.find((s) => s.rel === 'apps/web/src/views/Settings.svelte')
  assert.ok(about && settings)
  assert.equal((about.text.match(/<section class="main-panel"/g) ?? []).length, 6, '关于页六张卡')
  assert.match(about.text, /<div class="card-grid">/)
  assert.match(settings.text, /<div class="card-grid">/)
})

test('★★★ 不许再新造一张私有的卡片壳（D284）：`.card` / `.tree-card` 都只许一份', () => {
  /**
   * ★ D284：使用者"突然发现这 1 页不符合 ui-style 的定义"——查出来编排运行画面的**三个**
   *   卡片组件各定义了一遍 `.card { border / border-radius / background / overflow }`，
   *   而且两两描边不一致（`--line` vs `--line-strong`）。上一版这条测试只禁**退役的名字**
   *   （`.ab-card` / `.set-card`），于是"再新造一个叫 `.card` 的壳"完全合法的长出来了。
   *
   * 现在口径是：**卡片壳最多三处**，且都在 app.css：
   *   · `.main-panel`——页面上的卡片（§2.9.1，设置 / 关于 / 技能）；
   *   · `.tree-card`——树里的嵌套卡片（D284，编排运行画面）；
   *   · 无第三处。
   * 组件里出现 `.card` 之类的外壳**定义**（不是使用，是定义）就红，除非在下面这张
   * 点名白名单里——白名单只收"已经在、且各有理由"的两处，**不许再加**。
   */
  const ALLOW_PRIVATE_SHELL: Record<string, string> = {
    // 任务看板里那种"浅底小方块"（点击选任务）——不是卡片外壳，是列表里的一条
    'apps/web/src/views/Tasks.svelte': '看板小方块（浅底 + 无描边），与卡片外壳不是一回事',
    // 智能体表单那张卡（`.card.agent-card`，D187 起只用 `.pair-field` 排法）
    'apps/web/src/components/AgentForm.svelte': '表单外壳（`.card.agent-card`），等表单族重画时一起收',
  }
  const offenders: string[] = []
  for (const { rel, text } of sources) {
    if (ALLOW_PRIVATE_SHELL[rel] !== undefined) continue
    const body = styleBlocks(text)
    for (const m of body.matchAll(/(^|\n)\s*(\.card(?:\.[a-z-]+)?|\.tree-card(?:-[a-z-]+)?)\s*\{([^}]*)\}/g)) {
      const selector = (m[2] ?? '').trim()
      const decls = m[3] ?? ''
      const isShell = /(border|border-radius|background)\s*:/.test(decls)
      if (isShell) offenders.push(`${rel}  ${selector} { … }`)
    }
  }
  assert.deepEqual(
    offenders,
    [],
    '卡片外壳只许两份全局定义：`.main-panel`（页面卡）与 `.tree-card`（嵌套卡，app.css）。' +
      '组件里要新外壳就得先抽象进 app.css（ui-style.md §2.9.1 / 开工清单第 3–5 步）：\n' +
      offenders.join('\n'),
  )
})

test('★★★ 栏头骨架只有一份（D285）：`-main` 那一层必须在，标题不许住进 `.detail-sub`', () => {
  /**
   * ★ D285：使用者"你看看编排任务标题栏，明确不符合设计"——编排运行画面那一页把
   *   **`.detail-sub`（副题那一格）拿去装"返回 + 标题 + 元信息"整行**：没有
   *   `.detail-head-main`、返回按钮没有 `.head-nav`、元信息用 `.hint`、失败原因用一个
   *   **连样式都没有的页私有类** `.wf-error`。
   *
   * 钉三条（都来自 `ui-style.md` §2.4「详情头」与 D139/D247）：
   *   ① `.detail-head` 的左列必须有一层 `-main`（`.detail-head-main`，聊天页是
   *      `.chat-head-main`）——少了它，副题会霸占动作那一格（探针 `template.panelHead` 量过）；
   *   ② **`<h2>` 不许出现在 `.detail-sub` 里**：那个类是"第二行副题"，标题住进去就变成
   *      "标题与元信息挤一行"（本页就是这么错的）；
   *   ③ **栏头的常驻返回**（`.btn` 形态、带 `panel-back` 或 `data-*-back`）必须与
   *      `.head-nav` + `.head-text` 同现——D247 定的"按钮在左、标题块在右"。
   */
  const offenders: string[] = []
  for (const { rel, text } of sources) {
    if (!/class="detail-head\b/.test(text)) continue
    if (!/class="(detail-head-main|chat-head-main)"/.test(text)) {
      offenders.push(`${rel}：缺一层 -main（.detail-head-main / .chat-head-main）`)
    }
    // ② `.detail-sub` 那一块里出现 `<h2`：标题住进了副题格
    const subBlocks = text.match(/class="detail-sub"[\s\S]{0,600}?<\/(p|div)>/g) ?? []
    if (subBlocks.some((b) => /<h2/.test(b))) {
      offenders.push(`${rel}：<h2> 被塞进了 .detail-sub（那是第二行副题的位置）`)
    }
    // ③ 常驻返回必须与 .head-nav/.head-text 同现
    const hasPersistentBack =
      /class="btn[^"]*panel-back/.test(text) ||
      /class="btn[^"]*"[^>]*data-[a-z-]*back/.test(text) ||
      /data-[a-z-]*back/.test(text)
    if (hasPersistentBack && !(/class="head-nav"/.test(text) && /class="head-text"/.test(text))) {
      offenders.push(`${rel}：栏头有常驻返回，但没有 .head-nav + .head-text 包住（D247）`)
    }
  }
  assert.deepEqual(offenders, [], `栏头骨架只有一份（ui-style.md §2.4 / D285）：\n${offenders.join('\n')}`)
})

test('★★★ 编排任务那一屏只有运行画面一个栏头（D286）：Tasks 传 `headless` + 动作进 snippet', () => {
  /**
   * ★ D286：使用者"还是不对，你看上面的按钮（删除任务）都跑上面去了"。
   *
   * 那一屏过去有**两个**栏头：任务页那个（`title` 是空的，只剩两颗动作按钮——所以按钮
   * 看着像"跑上面去了"）+ 运行画面自带的（有标题、没有那两颗按钮）。
   *
   * ⚠️ 为什么这条在源码层判、而不是探针：那条编排任务的 issue 是探针用接口现造的，
   *   而任务列表读页面级 store（只在挂载时重拉）——为了让它进列表就得刷新，刷新会换掉
   *   列表行元素，而探针后面一批判据攥着旧的行快照去点（实测会报 `NO-FOLD-HEAD`）。
   *   所以这里钉**形状**（谁把什么交给谁），运行画面的整页栏头由探针 `tasks.wfRunHead` 量。
   */
  const tasks = sources.find((s) => s.rel === 'apps/web/src/views/Tasks.svelte')
  assert.ok(tasks, '找不到 Tasks.svelte')
  const text = tasks.text
  assert.match(
    text,
    /headless=\{wfRunForSelected !== null\}/,
    '编排任务这一屏必须传 `headless`（外层栏头整块不画，否则会多出一个只有按钮的栏头）',
  )
  assert.match(
    text,
    /<WorkflowRunView[\s\S]{0,200}embedded[\s\S]{0,400}backToList=/,
    '嵌入形态要自己画窄屏的「返回列表」（外层栏头没了）',
  )
  // 两颗任务动作必须在交给运行画面的 snippet 里，而不是留在任务页栏头里。
  // 工作台入口复用了 `workbenchTaskActions`，所以判据要跟随 `{@render ...()}`，
  // 否则新增一个委托入口就会让这条护栏误报、或漏掉真正没有删除动作的入口。
  const snippets = new Map<string, string>()
  for (const match of text.matchAll(/\{#snippet\s+(\w+)\(\)\}([\s\S]*?)\{\/snippet\}/g)) {
    snippets.set(match[1] ?? '', match[2] ?? '')
  }
  const expandSnippet = (body: string): string => {
    let expanded = body
    for (let depth = 0; depth < 4; depth += 1) {
      const next = expanded.replace(/\{@render\s+(\w+)\(\)\}/g, (whole, name: string) => {
        return snippets.get(name) ?? whole
      })
      if (next === expanded) break
      expanded = next
    }
    return expanded
  }
  const actionsSnippets = [...text.matchAll(/\{#snippet actions\(\)\}([\s\S]*?)\{\/snippet\}/g)].map(
    (match) => expandSnippet(match[1] ?? ''),
  )
  assert.ok(actionsSnippets.length > 0, '运行画面需要传入 actions 片段')
  for (const snippet of actionsSnippets) {
    assert.match(snippet, /data-task-delete/, '「删除任务」要放进每个运行画面的 actions 片段')
  }
  /*
   * ⚠️ D333：「沉淀技能」那一颗随沉淀退场删了，这一屏的 actions 片段只剩「删除任务」。
   *   判据从"两颗都在"改成"沉淀那颗**真的没了**"——否则删掉按钮而测试还绿，等于没人管。
   */
  for (const snippet of actionsSnippets) {
    assert.ok(!snippet.includes('goCrystallize'), '「沉淀技能」入口必须已随沉淀退场')
  }
})

test('★★ 填充档不许当边框线：`--surface-2` 只用来填背景（胶囊描边是唯一例外）', () => {
  /**
   * D167 定过：线用 `--line`、填充用 `--surface-2`（对比 1.16 的"线"在深色底上根本看不见）。
   * D174 修掉设置页 `.set-card` 那一处，但关于页还有三处同样的写法（D179 一并修）。
   * 唯一保留：`.stage-chips button` 的胶囊描边——胶囊本来就用最浅一档描边，且它紧贴同色底。
   */
  const offenders: string[] = []
  const files = [
    ...sources.map((s) => ({ rel: s.rel, text: s.text })),
    { rel: 'packages/ui/src/styles/app.css', text: readFileSync(UI_CSS, 'utf8') },
  ]
  for (const { rel, text } of files) {
    const body = rel.endsWith('.css') ? text : styleBlocks(text)
    body.split('\n').forEach((line, i) => {
      if (!/border[^:]*:\s*[\d.]+px\s+(solid|dashed)\s+var\(--surface-2\)/.test(line)) return
      // 允许胶囊描边那一处（app.css 里 `.stage-chips button` 的规则体）
      const near = body.slice(Math.max(0, body.indexOf(line) - 400), body.indexOf(line) + line.length)
      if (/\.stage-chips button \{/.test(near)) return
      offenders.push(`${rel}:${i + 1} ${line.trim()}`)
    })
  }
  assert.deepEqual(offenders, [], `边框线要用 \`--line\`（填充档看不出来）：\n${offenders.join('\n')}`)
})
