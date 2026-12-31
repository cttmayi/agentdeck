# lint 规则（写规则 / 加规则 / 豁免之前先读这一份）

> 一句话总纲：**规则全是我们自己写的**（通用框架 ESLint 只负责解析与报告），
> 判据来自本仓库自己的表（决策编号、词表、探针钩子、路由表）；
> **存量棘轮**只报新增，基线只许变短。

跑法（`check` 的第一段，秒级）：

```bash
pnpm run lint                                  # 只报新增
pnpm run lint --rule agentdeck/silent-catch    # 只看一条规则的存量
pnpm run lint --json                           # 给脚本/编辑器用
pnpm run lint --update-baseline                # 把当前全部违规记成基线（只该在收存量时跑）
```

---

## 1. 为什么是「ESLint + 自写规则」，不是「自己写一个 lint」

判据必须自己写——没有哪套通用规则集知道"本仓库的决策编号必须存在于 `requirements.md`"
或者"探针读的 `data-*` 钩子不能悄悄消失"。但框架提供的是**标准件**：编辑器里点红、
`--fix`、`--format`、`// eslint-disable-next-line`、`--cache` 增量。这些自己实现要一两百行，
而且永远比不上别人维护的那份。

两条边界：

- **钉 eslint 9**（配置见 `eslint.config.js`）。eslint 10 要求 `node ^22.13`，而仓库对外承诺
  `node >= 22.6`——为了一个 lint 工具去动那条承诺不值（`package.json` 的 `engines`、
  `CLAUDE.md` 的"≥ 22.6"、`scripts/node-entry.mjs` 的守卫文案是三处要一起改的东西）。
- **不开 `eslint:recommended`**。里面值得要的那部分（未使用变量、不可达代码、重复键）
  `tsc` 已经在管（`strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`）；
  重复报一遍只会让"红"变成噪音，而噪音一出现，下一条真信号就没人看了。

### 1.1 缓存的一个坑（已修，别再踩）

ESLint 的 `--cache` 只按"文件内容 + 配置（规则**名**与选项）"判要不要重扫。而我们改的是
**规则实现**（名字没变）——于是"把规则写严一点，再跑一遍"会拿到上一次的结果：新增的违规
**一条都不出现**，看起来像"规则根本没生效"（实测踩到：给 `d-number` 补上模板注释扫描后，
`.svelte` 那几个文件连扫都没重扫）。

现在 `tools/lint/run.mjs` 在缓存键里掺一份**规则目录 + `eslint.config.js` 的指纹**
（`.cache/eslint-cache-key`），规则一改缓存整个丢掉。

## 2. 棘轮：为什么必须有它

仓库里已经躺着一批"符合当时判断、但按新规则要报"的存量。要求一次清完等于这条规则
永远上不了线；而不清又会让规则从第一天就红——红久了就没人看。

所以 `tools/lint/baseline.json` 记存量，**只报新增**：

- 键是 `规则|文件|片段指纹`（片段 = 报错那一行的源码），**不是行号**：行号会因任何一处
  无关改动全体漂移，那样每次编辑都冒"新增"，规则当天就废了；
- 值记**次数**：同一个文件里两处同样的写法共享一个键，所以"修掉一处、又在别处新增一处"
  仍然会被抓住（`tests/ui-style.test.ts` 那套"只许少不许多"是同一个约定）；
- 修掉之后跑一次 `--update-baseline` 把账收平，**基线只该变短**。

⚠️ **不要用 `--update-baseline` 把新写的违规记成存量**。它只用来收历史账。

## 3. 现有规则

### `agentdeck/silent-catch` —— 空的 `catch` 块

**拦的是什么**：`catch {}` / `catch (e) {}` 里既没有语句也没有注释。错误被吞掉，
**调用方分不清"没事"和"出事了"**，而界面上这两件事长得一模一样。

这是本仓库第一条 lint 规则，因为这类失败反复出现，而且症状与成功同形：

- **D487**（Windows 上点「打开」既没窗口也没提示）：`child.on('error', () => {})` 是空函数
  ⇒ "命令根本起不来"和"窗口已经弹出来"在界面上完全一样；
- D479 / D480 那一类"点了没反应、也没有原因"，追下去多半也是某处 `catch` 把原因咽掉了；
- 2500 条判据覆盖不到它：**吞掉错误不改变返回值**，只要不抛，测试就绿。

**合法豁免**：在块里写一句为什么可以吞。

```ts
try {
  child.kill('SIGKILL')
} catch {
  // 进程可能已经自己退了：杀不到不算失败
}
```

**为什么只判"空"**：仓库里大量 `catch { return false }` / `catch { continue }` 是**有意的**
（探测存在性、跳过读不出来的那一条），拦它们就得给几十处写理由，规则会变成没人看的名单。
而**空的** `catch` 没有第二种解释——它连"我打算吞掉"都没写。

### `agentdeck/dataset-data-prefix` —— `dataset` 的键不许带 `data-` 前缀

**拦的是什么**：`el.dataset['data-enhanced']` / `el.dataset.dataFoo`。
`dataset` 会**自动**补 `data-` 并把中划线转驼峰，所以上面两种写法实际摸到的是
`data-data-enhanced` / `data-data-foo`——**判据永远不命中，读到恒为 undefined**。

**真实事故（D472）**：`markdown-enhance.ts` 里写的是 `code.dataset['data-enhanced'] = '1'`，
于是"加工过没有"这道判据永远不命中 ⇒ 同一块代码被反复加工。症状是"渲染慢/闪烁"，
**看不出**是属性名多了一层——而且不抛错、不改变返回值，2500 条判据全抓不到。

**合法写法**（规则只盯 `dataset` 的属性访问，别的写法一律不受影响）：

```ts
el.dataset.enhanced = '1'                  // ✅ 等价 data-enhanced
el.setAttribute('data-enhanced', '1')      // ✅
el.dataset['data-enhanced']                // ❌ 实际是 data-data-enhanced
```

### `agentdeck/d-number` —— 注释里的 `D###` 必须真的存在于决策记录

**拦的是什么**：注释引用了 `docs/srs/requirements.md` §16 里**没有**的编号。
读者按编号去翻文档扑空，只会以为自己找错了地方——和 `tests/doc-code-index.test.ts`
抓的"代码索引指向不存在的文件"是同一个病。

**现状：3872 处引用、0 违规**，所以这条规则的成本是"以后再也不会坏"。落地当天它还顺手
抓到了我自己在两分钟前写下的一个例子编号（`D4755`）——这条规则连作者都不放过。

口径（都写在规则文件头）：

- 只认**注释**（`//`、`/* */`，以及 `.svelte` 的模板注释 `<!-- -->` ——后者
  `svelte-eslint-parser` **不**交给 `getAllComments()`，所以规则自己读文件扫一遍，
  不补这一半就等于有一半的引用没人看）；
- 子修订取基数（`D69.12` ⇒ 查 `D69`）；
- 紧跟 `.字母` 的**不认**（`D3.js`、`D3.py` 是库名/文件名）。

### `agentdeck/platform-read` —— 平台是参数，不是现读

两条判据（对应 `CLAUDE.md` 硬约束 9，此前只有 `tests/platform-compat.test.ts` 在管）：

1. **适配器包**（`packages/agent-claude|codex|generic`）不许读 `process.platform`——平台由
   调用方注入（`platform: 'win32'`）。当前**零违规**，规则是防回归。
2. **`taskkill` 只许在 `packages/agent-core/src/process-tree.ts` 里 spawn**——收进程树只该有
   一处实现（Windows 上 `kill(pid)` 杀不掉子进程，散开写就会出现"某条路径忘了 `/T`，
   子进程活下来把目录锁住"）。

**为什么不做"全仓 `process.platform` 白名单"**：全仓有 19 个文件、45 处（命令行组装、reveal、
原子写、探针……），每处都"有理由"——那份白名单会变成 19 行，而**清单长到没人读，规则就死了**
（`ui-style.md` 那条"白名单只会变长"）。所以只钉纪律明说的那一块，其余留给 review。
`tools/` 不受第 2 条约束（探针在 Windows 上要自己收 Chrome），它不是产品代码。

### `agentdeck/path-input-boundary` —— 外部路径输入只能经 `path-input.ts` 解释

**拦的是什么**：请求、配置、CLI 和文件内容里的路径，被各个入口各自判断绝对性、展开 `~`
或处理 Windows 盘符前缀。同一条链已经坏过四次：D482（`scripts\\tts.py`）、D484（`C:\\…`
全路径）、D506（另一入口把 `~` 当相对路径）、D545（`/C:/…`、`\\C:\\…` 进入
`win32.resolve()` 后拼成 `D:\\C:\\…`）。根因不是某处漏了一个 `replace`，而是“什么是
绝对路径、`~` 去哪、盘符怎么归一”没有单一所有者。

**架构先行**：`apps/daemon/src/path-input.ts` 统一定义
`normalizePathInput()`、`normalizeUserPathInput()`、`expandHomePathInput()`、
`isAbsolutePathInput()`、`resolvePathInput()`，并可注入平台供非 Windows 主机测试。
daemon 的外部路径入口都先经过它；目录 containment 一类内部关系另由
`@agentdeck/path-containment` 统一判断，不需要也不允许为了遵守规则把外部输入解析搬过去。

**静态规则**只扫 `apps/daemon/src/**/*.ts`（统一入口自身与测试除外）：

- 原始外部路径表达式直接进入从 `node:path` 导入的 `resolve()` / `isAbsolute()`（含
  `import path from 'node:path'`、`import * as path from 'node:path'`）就报错；
- 在别处复制 `~` 展开或 Windows 盘符前缀正则就报错；
- 已经由统一入口产生的结果、以及 `resolve(base, rel)` 这类内部运算不报错；
- 报错直接点名 `apps/daemon/src/path-input.ts` 和对应替代函数，不依赖逐行白名单。

**验证**：`tests/path-input-boundary.test.ts` 用 D482/D484/D506/D545 的真实旧形状证明规则
会红，并钉住统一入口与内部 `resolve` 不误报；`apps/daemon/src/path-input.test.ts` 钉住
Windows 盘符、`~` 与 POSIX 行为。历史豁免没有总开关——统一入口是允许重复解释的唯一位置。

### `agentdeck/path-containment` —— 内部目录边界只能使用共享包

**拦的是什么**：生产代码手写 `relative(root, candidate).startsWith('..')`，或拿字符串前缀、
硬编码分隔符判断一个路径是否在目录内。同一份实现曾散在 workdir 文件、更新包、备份、
worktree、孤儿清理和 remote 插件加载六处：macOS/Linux 全绿，Windows 才暴露盘符、反斜杠、
大小写与 `/work` ↔ `/workspace` 的差异。每次只修一个副本，下一个副本就会再坏。

**架构先行**：`packages/path-containment` 是唯一所有者，导出
`isPathWithinDirectory()`、`isStrictPathWithinDirectory()`、`relativeInsideDirectory()` 和
`pathsOverlap()`。平台默认取宿主机，也可显式注入，所以 macOS/Linux 的测试能直接验证
`win32` 分支。共享包不依赖任何内部包，daemon 与 remote 可共同使用，不会破坏依赖方向。

**静态规则**扫 `apps/` 与 `packages/` 的产品源码：

- 对 `relative(...)` 的结果做 `startsWith('..')` 或与 `'..'` 比较就报错；
- `import path from 'node:path'`、`import * as path from 'node:path'` 和具名 `relative`
  都要覆盖，不能靠换一种导入方式绕过；
- 报错直接点名 `@agentdeck/path-containment` 和对应替代函数，不依赖逐行白名单；
- 测试文件可以为了断言展示文本而调用 `relative()`；唯一产品豁免是共享包自身的实现。

**验证**：`tests/path-containment.test.ts` 用迁移前的真实写法证明规则会红，并钉住默认导入
与直接调用不会漏报；`packages/path-containment/src/index.test.ts` 钉住 POSIX/Windows
相等目录、父子目录、前缀相似目录、父目录、`..name` 合法目录、不同盘符和重叠判断。

### `agentdeck/portable-command` —— scripts 的外部命令必须走跨平台入口

挡的是"macOS 上一切正常、Windows 上才失败"的子进程调用：Windows 的 `pnpm` / `npm` 和
`node_modules/.bin/*` 是 `.cmd` 垫片，Node 不能把它当普通可执行文件直接 `execFileSync`。
4aee2156 修复前的安装、打包脚本分别在 `execFileSync('pnpm', …)` 和
`node_modules/.bin/esbuild` 上踩过两次。

- 所有 `scripts/**/*.mjs|js|cjs`（测试文件除外）都不许直接加载 `node:child_process`；
  唯一允许的是适配器 `scripts/run-command.mjs` 本身。
- 普通调用用 `runCommand()`；需要一边跑一边看 stdout 的用 `spawnCommandSync()`；
  需要 ChildProcess 句柄的用 `spawnCommand()`。三者都会在 Windows 上解析 `PATH`/`PATHEXT`，
  把 `.cmd`/`.bat` 交给 `cmd.exe` 并带上 `windowsVerbatimArguments`。
- 规则报错直接点名 `scripts/run-command.mjs` 和替代函数；没有逐行豁免，避免把旁路重新放回来。
- `tests/portable-command.test.ts` 用两段真实历史错误证明规则会红，并钉住动态加载
  `child_process` 也绕不过去。

### `agentdeck/probe-selector` —— 探针用到的类名必须在产品里存在（**附加检查**）

**它不是 ESLint 规则**：选择器写在 `tools/layout-probe/probe.html` 里，那是 HTML，ESLint 不解析。
但它挡的缺陷和 lint 是同一类——**跨文件的命名对不上**：探针 `querySelector('.conv-row')`
去量一个产品里早已改名的类 ⇒ **量不到**，而"量不到"与"不满足"在报告里长得一样
（判据还在，但它已经不管事了）。

做法：从 `probe.html` 取 `querySelector*` 的**静态字面量**实参 → 抽类名（`.xxx`）→ 与产品语料
比对（语料 = `app.css` + 每个 `.svelte` 的 `<style>` + 标记的 `class="…"` / `class:xxx` /
`class={…}` + `rowClass="conv-row"` 这类**经 prop 传进来的类名**）。结果与 ESLint 的消息走
**同一份**棘轮与输出（`--update-baseline` / `--rule` 一样管用）。

两处刻意的"不看"：

- **带 `${…}` 的模板选择器整条跳过**：`[data-skill-row="${created.id}"]` 里的 `.id` 是代码不是类名。
  第一次落地就是栽在它上面（把 `.getAttribute`、`.id` 当成了类名）。
- **不看 `[data-*]` 属性**：本仓库的属性名常常是拼出来的（`CandidateCard.svelte` 里
  `data-${kind}-candidate-name` 的 spread），静态扫不到；而且探针会自己注入夹具页面，
  夹具属性也不属于产品。只钉类名这一条干净信号。

⚠️ **落地当天整轮清完：21 处 → 0 处**（基线现在是空的）。三类处置：

**① 真改了名的（改选择器，语义不变或更严）**

| 位置 | 旧 | 新 | 说明 |
|---|---|---|---|
| 行 1903 | `[data-agent-memory] .mem-hint` | `.row-hint` | 旧选择器查的是一个**已不存在的类** ⇒ `hintPresent` 恒为 false，这条判据一直在"说明不在这一行"上白跑。换成现在的类名之后，真有人把说明放回这一行，`hintBelow` 立刻开始管事 |
| 行 7224 | `.form-actions button` | `.detail-actions button` | **逮到一条空转的判据**：`click(cancel)` 从来没发生过（取到 null），而下一行 `await until(() => !#new-agent-form)` 仍然会过（表单还在，只是没关）——"点取消之后列表条数不变"这条**一直是空转的**。改完实测 `rowsBefore: 11 / rowsAfter: 11`，取消真的发生了 |

**② 反向断言（14 处，行尾 `probe-allow-retired` + 理由）**——探针里有一批判据是"**退场的东西不许以别的名字
长回来**"，选择器本来就该查不到东西。规则不给这个出口，就等于逼人把判据撤了：

`newtask.retiredUi`（`.chain-step` / `.step-*` / `.action-picker` / `.action-perms` 必须为 0）、
`defaultAgent.rowHasNoToggle`（`.default-toggle`）、`skills.oldInlinePanel`（`.install-panel`）、
智能体页 hero（`.hero` / `.role-line`，事实值走 `NO-HERO`）、D283 的 `.wf-steps`、D336 的 `.quote-turn`、
`skills.duplicateCloseInTabs`、`template.formActionPickerCount`、
`skills.expandedShowsDirOnly`（`pre.skill-body` / `details.support` 必须都不存在——展开格里只剩目录树）。

**③ 已经清掉的产品侧死代码**：见下面 `dead-export` 那节（21 个，当天删完）。

```
### `agentdeck/dead-export` —— 导出之后没有任何人引用（**附加检查**）

`CLAUDE.md` 硬约束 5 点名的头号缺陷："字段/接口/界面都在，就是没有代码路径让它发生。
留一处死接口，早晚有人以为它生效了。" 两次真实事故：**D261**（编排资料里 `main.js` 的
`return` 是死代码）、**D384/D385**（编排模式下的「启动方式」是死界面：按钮在、点了没用）。

`tsc` 抓不到（导出一个没人用的函数完全合法），测试也抓不到（没有代码路径经过它）。

**为什么不是 ESLint 规则**：它要**全局引用图**，而 ESLint 的一条规则只看自己那个文件。

口径（保守：宁可漏，不许冤枉）：

- 名字出现在**别的文件**里就算活着（导入、使用、甚至字符串里提到都算——动态拼出来的用法判不出来）；
- 名字在本文件里出现 ≥2 次也算活着（本文件自己用了）；
- 某个文件 `export * from './x'` ⇒ `x` 的导出全部算活（星号再导出之后，真正的使用者从索引进来）；
- 不参与判定：`*.test.ts` 的导出、`main.ts` / `cli.ts` / `index.ts` 这类**入口**；
- **`.svelte` 只贡献"使用"，不贡献"定义"**——界面里 `use:enhanceMarkdownAction`、
  `setMarkdownHtmlMode(...)` 都是真实使用点，只扫 `.ts` 会误报二十多个（第一版就踩了）。

⚠️ **首次落地：21 个真的死导出**（不是误报，逐个 grep 过），记进基线作为待清理清单：

| 文件 | 死导出 |
|---|---|
| `apps/daemon/src/builtin-drafter.ts` | `WORKFLOW_MAKER_INSTRUCTIONS`、`AGENT_MAKER_INSTRUCTIONS` |
| `apps/daemon/src/platform-slots.ts` | `releaseSlot`、`asPlatformSlot` |
| `apps/daemon/src/reconcile.ts` | `isInterruptedByRestart`、`assertReconcileTransition` |
| `apps/daemon/src/run-hooks/runtime-config.ts` | `_AgentRef`（类型） |
| `apps/daemon/src/skill-draft.ts` | `firstLineOf` |
| `apps/daemon/src/slash/kb/profile-doc.ts` | `PROFILE_KB_DIR` |
| `apps/daemon/src/slash/kb/state.ts` | `KbScan`（类型）、`formatLocalTime` |
| `apps/daemon/src/testing/fixture-daemon.ts` | `FixtureDaemon`（类型） |
| `apps/daemon/src/vendor-skills.ts` | `VendoredSkill`（类型）、`VENDORED_SKILL_NAMES` |
| `apps/daemon/src/voice/paths.ts` / `voice/text.ts` | `asrRootJoin`、`isCjk` |
| `apps/web/src/lib/api.ts` | `RunDetail`（类型） |
| `packages/agent-claude/src/claude-backend.ts` | `_ClaudeParserCheck`（类型） |
| `packages/agent-core/src/argv.ts` / `probe.ts` | `buildCommandLine`、`clearProbeCache` |
| `packages/store-file/src/messages.ts` | `ensureRunDir` |

### `agentdeck/dep-direction` —— 依赖方向单向无环

`CLAUDE.md` 的架构大图写着 `protocol ← domain ←（store-* / agent-core ← agent-*）`，apps 在最上层——
但**此前一条机器判据都没有**。这类腐坏的症状特别隐蔽：误加一条 import 之后 `tsc` 照样绿（包都在
workspace 里）、测试照样绿（测试就是这么跑的），只有"以后想单独拿走某个包"或"想换存储实现"时才会
发现已经拆不开了。而 `domain` 不认识任何存储实现那条（存储是端口
`packages/domain/src/ports/store.ts`）一旦被破，**换实现**这件事就永远做不成了。

两条判据：

1. **包级方向**：每个单元能 import 哪些内部包，表就在规则文件里的 `ALLOWED`（唯一出处：
   `CLAUDE.md` 那句话 + 落地时的实测图）。加一条边要写清为什么；`'*'` 只给 `apps/daemon`（唯一装配点）。
2. **不许跨单元用相对路径**：`import '../../daemon/src/x.ts'` 绕过包名、绕过 `exports`，
   也绕过这条规则的演化——跨单元一律走 `@agentdeck/xxx`。

`import type`、`export … from`、`import()`、`require()` 都算（类型依赖同样会把两个包焊死）。

**唯一出口**：行尾 `dep-allow: <理由>`。当前只有一处——`packages/store-sqlite/src/port-thinness.test.ts`
要同时持有两个存储适配器才能做"差分契约"（同一串操作在两边各跑一遍、逐项对比），而它**只在测试里**，
注释里也写明了"这份耦合到此为止"。

### `agentdeck/first-sentence` —— 交给 CLI 的只有「第一句话」，且只在一处组装（D29）

`CLAUDE.md` 硬约束 6：第一句话由 `first-sentence.ts` **一处组装**，要加东西就加在那一个函数里——
**不要另开投递通道**。历史上破过两次，代价都是静默的：

- 更早的"两处投递"（stdin 一句话 + 写进使用者 `CLAUDE.md` 的受管块）：判决 schema 与围栏走在
  **唯一没被验证过**的通道上，而那条通道是我们改不了的文件；
- **D337** 的附件清单：字段、界面、盘上都在，**就是没进第一句话**——模型拿不到材料，任务照跑、
  结果看着正常。

三条判据（只钉形状，不猜意图）：

1. **投递组装只有一个装配点**：`renderDelivery()` / `buildBlocks()` 只许在 `first-sentence.ts`
   定义、在 `apps/daemon/src/executor.ts` 调用（+ 测试）。别处调 = 第二个投递通道。
2. **块横幅只有一处定义**：`===== ② 任务 =====` 只许由 `blockBanner()` / `bannerFor()` 生成。
   三处各写一份的后果很具体：B 档投递、run 日志、日志回读**改一处忘两处** ⇒ 重试时材料捞不回来，
   而"捞不回来"看起来只是"这次没有材料"。落地时顺手把这三处收成了 `blockBanner()`。
3. **投递字节的口径只有一处**：`system + NUL + user` 只许出现在 `deliveredBytes()`。
   ⚠️ 这一条卡得很紧（要求两边的操作数都是 `…system` / `…user`）——因为 `${a}\u0000${b}` 也是
   "哈希分隔符"、组合键等通用写法，只按形状判会冤枉它。

**出口**：行尾 `first-sentence-allow: <理由>`。目前两个合法用途都是**只读**——`server.ts` 的
「第一句话预览」接口、`slash/kb/profile-doc.ts` 生成部署文档时要 ① 的那段文本；两者都不投递给任何 CLI。

### 第七批：四条 ESLint 规则（界面与可用性）

| 规则 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/button-type` | `<button>` 必须显式写 `type` | **修掉 5 处**（全在 `Chat.svelte`）。默认值是 `submit`，而新建智能体/任务是一整页 `<form>`——漏一个 `type="button"` 就是"点一下表单刷新、可能多出一条记录"，`svelte-check` 与探针都看不见 |
| `agentdeck/svelte-text-cjk` | 模板**文本节点**里的中文必须走 `$t` | 只认汉字（不认全角标点），修掉 1 处（`{day} 日` → 新词条 `schedules.dayOfMonth`） |
| `agentdeck/icon-button-label` | 只有图标的按钮必须有 `aria-label`/`title` | 0 存量（既有写法都有） |
| `agentdeck/interval-cleanup` | 组件里 `setInterval` 必须有 `clearInterval` | 0 存量 |
| `agentdeck/store-unsubscribe` | 函数里的手动 `.subscribe(` 必须能取消 | 0 存量（**模块顶层**的订阅放行——那是"活到进程结束"的有意写法，如 `theme.ts` 的 `effectiveTheme.subscribe(apply)`） |

`svelte-text-cjk` 的两个刻度值得记下来（都是实测调出来的）：

- **只认 `SvelteText` 节点**。用正则扫整个文件得到 909 处"违规"，几乎全是属性值、注释与 `<style>`；而 `<style>`/`<script>` 里的文字**也是** `SvelteText` 节点，第一版没排除祖先，40 多个文件整片误报。
- **只认汉字，不认全角标点**。剩下的 12 处全是排版胶水（`「{text}」`、`（{n}）`）；它们在英文界面下确实也该换，但改它要动一打模板与文案，混在这条规则里会让它一出生就带 11 条存量——汉字不行：一句中文摆在那里，英文界面上是**看不懂**，不是"样式不对"。

### 第八批：三个附加检查（文档与词表）

| 检查 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/probe-fact-unused` | 探针量了但没有任何判据引用的事实 | **80 条 → 0**（58 条纯测量直接删、5 条"带副作用"的去掉 `facts[...] =` 只留语句、其余折进合成事实的算在用）。`run.mjs` 自己记过这个教训（D150："三个事实在探针里躺了很久，没有任何判据读它们"），而**那三个至今仍然没人读**。⚠️ **不能机械删除**：第一版把 63 条整句删掉，结果 `probe:layout` 的"窄屏两态"当场变红——因为其中 5 条是**探针步骤机的一部分**（`facts['schedules.formSurvivesNav'] = await (async () => { click(newBtn); …; if (cancel) click(cancel) })()`：量一次"开表单再取消"，副作用是它把界面留回了干净状态）。删掉赋值就删掉了那几步 ⇒ 后面的判据看到的是另一个界面。所以判据是 **RHS 里有没有 `await`/`click`/`until`/`fetch`/`focus`**：有就只去掉赋值、保留语句；⚠️ 口径还要认"折进合成事实里"的用法（`agents.localSkillAdopt = { 装之前没有: facts['agents.localSkillWasNew'] }`），否则大半是误报 |
| `agentdeck/d-number-unique` | §16 里同一个编号定义两次 | 0 存量（485 个定义）。撞号的后果是"按编号查文档会查到另一件事"，而代码里的引用会静默指向错的那条——与 `d-number`（引用必须存在）配成一对 |
| `agentdeck/docs-relative-link` | 正式文档里的相对链接必须存在，且不能指向未入库的 `docs/tmp/` | **修掉 1 处**（`docs/README.md` → `./architecture.md`，实际在 `./design/`）。CI 曾暴露 17 处正式文档链接指向本机存在、但被 `.gitignore` 排除的 `docs/tmp/`；现在即使目标在本机存在也直接报错，并提示迁入正式文档后再引用。⚠️ 必须跳过**围栏代码块与行内代码**：文档里大量出现 `` `[名字](相对路径)` `` 这种"示范写法"，第一版 5 条里有 4 条是误报 |
| `agentdeck/i18n-dead-key` | 词表里定了但没人用的词条 | **删掉 3 条**（`agents.rename` / `chat.quoteAttached` / `schedules.title`，最后一条与 `schedules.navTitle` 同文重复）。⚠️ 必须认**动态拼接**：`$t(\`tpl.settings.hint.${block}.before\`)` 与 `` `term.runStatus.${status}` `` 这类写法让 17 条"死词条"里的 14 条其实是活的 |

### 第九批：三条收口规则

| 规则 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/i18n-params` | 词条要求的占位符必须在**调用点**传全 | 0 存量。`i18n.test.ts` 只钉表（zh/en 占位符对齐），**钉不到调用点**：`$t('chat.quoteConfirm')` 少传 `{n}` ⇒ 界面原样显示"引用这 {n} 段"，不抛错、不影响布局。⚠️ 两条口径：`{{task}}` 是**字面展示**不是占位符（渲染器"没传就原样留着"），第一版把里面 `{task}` 当必传，三条全误报；`{ n }` **简写属性**也算传了 |
| `agentdeck/lint-disable-reason` | `eslint-disable` / `svelte-ignore` 必须写清为什么 | 0 存量（4 处都合规）。这条保护的是**整套 lint 自己的豁免纪律**：`probe-allow-retired` / `dep-allow` / `first-sentence-allow` 都强制写理由，唯独 ESLint 自带的禁用注释可以什么都不说——而**不写理由的禁用注释三个月后就没人敢删**。合规判据两条：指令后还有说明文字，**或**上一行是注释（含注释块的结尾 `-->` / `*/`） |
| `agentdeck/docs-d-number` | 文档里引用的 `D###` / `FR-XXX-N` / `INV-N` 必须存在 | 0 存量。`d-number` 只扫**代码注释**，文档之间互相引用更密（`见 D435`、`按 FR-RUN-12`），改号之后读者翻过去扑空——而文档没人跑测试。同样跳过围栏与行内代码（反例式写法很常见） |

### 第十批：文档里的 `pnpm run` 必须存在（附加检查）

| 检查 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/docs-pnpm-script` | 文档里的 `pnpm run <script>` 在根 `package.json` 里不存在 | 实测 5 处：D537 的 `install:local` 3 处（随 D538 删脚本）、`style:audit` 1 处（计划过但从未落地）、`build` 1 处（D508 的反例）。`style-audit.md` 已改成明确的“未落地”；历史行与决策表按行内理由放过。 |

口径：

- **围栏代码块与行内代码都扫**。命令最常在这两处，跳过它们等于只查正文里的“顺带一提”。
- **`requirements.md` 里 `| **D###` 开头的决策表行不看**：那是 append-only 历史，不是操作手册。现行文档（README / CLAUDE / `docs/guide` / `docs/reference` / `examples`）照查。
- 同一行写明 `脚本已删` / `已退场` / `未落地` / `反例`，或写 `pnpm-script-allow: <为什么>` 的，放过。新写的“历史命令”必须带其中一个理由，不能只靠上下文让人猜。
- 为什么不是 ESLint：判据要同时读根 `package.json` 和所有 Markdown；一条 ESLint 规则只看当前文件。

### 顺带修掉的一处扫描范围问题

`apps/daemon/catalog/{material,vendor}` 是 `docs/material` / `vendor` 的**逐字节副本**
（`node tools/material/sync.mjs` 生成，`tests/material-sync.test.ts` 钉着"两边必须一样"）。
它们原来在 lint 的扫描范围里——扫它们只会让人去"修"副本，而改副本就破同步判据。
现在整目录进 `eslint.config.js` 的 ignores，理由写在那一行旁边。

### 第十一批：原生下拉宽度只能由共享样式决定（附加检查）

| 检查 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/select-sizing` | 组件 `<style>`、内联 style 或非共享 CSS 给 `<select>` 写宽度；共享 `app.css` 丢失“按内容取宽”的安全默认，或新增页面专属的全局下拉宽度 | **0 存量**。两次真实事故同源：D535 的全局 `width: 100%` 把横排中文标签压折行；`ChatMemoryTidy` 写死 `5.2em` 截断最长类型选项。架构改为共享默认 `max-content` + `max-width: 100%`，只有 `.field > select`、`.field-row > select`、`.select--full` 可以覆盖。`pnpm run lint` 同时检查组件局部写宽（含选中项所用 class 与内联 style）和共享基础不变量；`tests/select-sizing-guard.test.ts` 用两条历史写法做长期红检。 |

`min-width: 0`、`max-width: 100%` 这类只限制容器边界、不猜内容宽度的声明允许存在；把 `width` 或 `flex-basis` 写死为 `em` / `px` 才会被拦。报错直接给出 `.field` / `.field-row` / `.select--full` 的替代写法。

### 第十二批：竖排表单间距只能由 `.field` 拥有（附加检查）

| 检查 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/label-layout` | 共享 CSS 或组件 `:global(...)` 给裸 `label` 写竖排 `margin`，或给 `label > input/textarea/select` 写 `margin-top` | **0 存量**。FileViewer 大文件工具栏是第二次撞上同一个泄漏：`label { margin-bottom: var(--sp-3) }` 把跳转标签顶高 12px，`label > input { margin-top: var(--sp-1) }` 又把输入框压低 4px，最终整条工具栏中心线差约 6px。架构层改为裸 `label` 只管字体与颜色，竖排间距由 `.field` 的 gap 和 `.field > label` 拥有。`pnpm run lint` 拦截全局写法，`tests/label-layout-guard.test.ts` 用事故原写法做红检，布局探针 `chat.fileViewerLargeToolbarAligned` 在真 Chrome 里量六个元素的垂直中心。 |

组件自己的 scoped `label` 规则和 `.toolbar label` 这类明确写在局部容器里的规则仍允许；规则只拦会泄漏到全站的裸选择器。`margin: 0`、`margin-block: 0` 这类清零也允许，因为清零不会制造新的间距。

### 第十三批：字段标签与说明必须同一行（模板规则）

| 检查 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/field-head` | `.field` 里把 `<label>`、控件、说明竖排成三行；说明是普通 `.hint`，不是 `.bad` / `.warn` / `.summary-line` 这类状态提示 | **0 存量**。触发器表单的四个带说明字段和 `Workflows` 的运行表单先后长出同一个形状：标签、控件、说明各占一行，高度被拉长。共享样式提供 `.field-head`（标签与说明同一行、`flex-wrap` 兜底、控件仍在下一行），模板规则在 ESLint 中扫描所有 `.svelte` 文件，报错直接给出 `field-head` 结构。`tests/field-head-guard.test.ts` 用触发器旧写法与条件分支里的说明做红检，布局探针 `schedules.compactFieldHeads` 在真浏览器里量标签与说明的垂直位置。 |

状态/错误提示需要留在控件下面：它们由动态校验或运行状态产生，不属于字段标题行的固定说明，所以 `.hint.bad`、`.hint.warn`、`.hint.good`、`.hint.summary-line` 允许出现在控件之后。说明文案要短到能在默认宽度下与标签同一行；放不下时 `.field-head` 会换行，不要靠加高字段硬塞。

### 第十四批：名称型文案不写问句（词表规则）

| 检查 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/i18n-label-statement` | `packages/i18n/src/web` 与 `packages/i18n/src/remote` 里名称型词条的 `zh` / `en` 写成了问句 | **0 存量**。触发器表单先把「怎样算一组」「什么时候跑」等问句改成「分组方式」「时间规则」；随后审计出的新建任务、记忆整理、设置、智能体、关于和远端技能安装也统一为名词或动作短语。 |

它只检查以 `Label` / `Title` / `Heading` / `Name` / `Option` / `Column` / `Field` / `Action` 结尾的词条：这些名称回答“这一项是什么 / 做什么”，不把问题本身当名字。中文拦截疑问词、是非式问法（A 不 A）和问号；英文拦截 Wh- 开头、`whether` 和问号。

三类内容明确不拦：

- 说明、提示和占位文字（`Hint` / `Desc` / `Placeholder` 等）：它们本来就是完整句子，可以继续用自然提问解释原因；
- 确认弹窗（键名带 `Confirm` / `Delete` / `Leave` / `Discard` / `Remove` / `Abandon` / `Overwrite`）：这时候直接问用户“删除这个触发器？”比换个名词更清楚；
- 其他目录里的普通字符串：这条规则只管双语词表里的名称型词条。

报错时优先把问句改成正确名称；不要用 `eslint-disable` 把“交给谁”这类名称留在界面里。确实需要确认问句时，把键名表达成确认动作，让规则按语义豁免。`tests/i18n-label-statement.test.ts` 用历史写法和合法边界各钉了一遍。

### 第十五批：并排字段只走共享 `.pair-field`（结构契约 + 静态检查 + 探针）

| 检查 | 拦什么 | 落地状态 |
|---|---|---|
| `agentdeck/pair-field` | 组件为成对字段另写两列栅格或 flex 行，或局部覆盖 `.pair-field` 的等高、间距、字段高度和 PromptField 拉伸；共享 `.pair-field` 退化成顶对齐或失去窄屏退化 | **0 存量**。触发器表单先把 `.form-grid` / `.field-pair` / `.template-pair` 收回共享 `.pair-field`，并去掉 `align-items: start`。 |

同一形态已经出现多次：`c792bb9a` 是智能体并排两格高度不一致，`76bf61c8` 是整行字段插入共同两列栅格后把配对拆散，`37154206` 把四处各自复制的两列栅格收成 `.pair-field`，触发器设置后来又长出 `.form-grid` / `.field-pair` 并退回顶对齐。共享样式只解决“代码写在一起”，没有机器强制点仍会被组件局部规则覆盖。

- **结构层**：`.pair-field` 唯一拥有两列等宽、同一行等高、gap 12、窄屏单列、单字段占整行和 PromptField 拉伸；页面只负责把两个字段声明为一组，不再拥有栅格和高度。
- **静态层**：`tools/lint/checks/pair-field.mjs` 随 `pnpm run lint` 扫描 `apps` / `packages` 的 `.svelte` 与 `.css`。它禁止组件复制字段两列栅格、另写 flex 两列，或局部覆盖 `align-items`、`gap`、字段高度、`.field-prompt` / `textarea` 的拉伸；同时锁定 `packages/ui/src/styles/app.css` 的完整契约。`tests/pair-field-guard.test.ts` 用 `.template-pair`、`.form-grid`、`.field-pair`、历史 `.agent-card`（`.cell` 子项）、`align-items: start`、固定 `height` 等真实写法做红检，也验证窄栏容器查询退单列和非字段两列布局（如 `.schedule-source-layout`）不被误报。
- **真实浏览器层**：`schedules.taskTemplatesSideBySide` 量新建/延续任务模板同属一个 `.pair-field`、等宽等高且输入框等高；`schedules.denseLayout` 量成对短字段并排及窄栏退成单列。

报错直接给出替代写法：成对字段外层改 `class="pair-field"`、字段保留 `.field`，删除局部栅格和高度约束。`agent-card` 里 `.cell` 也是一等字段格，不能再复制 `grid-template-columns`。只允许在窄屏容器查询里把 `.pair-field` 改成单列；非字段的左右分区（例如定时表单的“时间与结果”）不使用 `.pair-field`，也不受这条规则约束。

### `agentdeck/persisted-nullable-optional` —— 持久化字段不许同时允许缺省与 `null`

2026-12 的未读状态事故来自一个看起来合理的声明：

```ts
lastSeenTerminalTurnId: ChatTurnId.nullable().optional()
```

注释把“老记录没有这个键”按 `null` 处理，列表读取又写成
`conversation.lastSeenTerminalTurnId ?? null`。但持久化记录是 `JSON.parse(...) as Entity`，
不经过 Zod：缺键在运行时变成 `undefined`，与用户还没看过任何终态的 `null` 合并后，
daemon 每次重启都会把所有历史终态标成未读。修复 `d7f0b85d` 在两种 store 打开时补齐
已读基线，并把该字段收紧为必填的 `nullable()`。

`agentdeck/persisted-nullable-optional` 检查 `packages/protocol/src/entities.ts`，禁止再次
无声地同时写 `.nullable()` 与 `.optional()`。报错给出两条合法出路：

1. 缺键与 `null` 含义不同：在 store 打开边界迁移或补齐旧记录，字段只保留 `nullable()`；
2. 两者确实同义：在字段旁逐行登记
   `// legacy-null-ok: <理由>; approved-by: <人>; expires: YYYY-MM-DD`。

豁免必须同时有理由、审批人与未到期的日期；到期后 lint 会再次报红，迫使重新判断语义。
目前三个历史字段登记了豁免：`Skill.version`、`Run.deliveryMode`、`Run.failureMessage`。
`tests/persisted-nullable-optional-guard.test.ts` 用事故当时的声明做反例，并验证必填
`nullable()`、普通 `optional()`、完整豁免和到期/缺项豁免的分支。

### `agentdeck/web-command-boundary` —— 页面只读，写动作归领域命令

页面和组件曾经各自 import `api` 并发写请求。一个写动作因此拆成三份：页面决定 HTTP
方法、手写成功后的 store 刷新、再决定刷新失败算不算写失败。三份很快漂移——漏刷新时
数据已经改了但界面还显示旧值；把刷新异常冒出去时，用户重试又写一次已经成功的动作。

规则只检查 `apps/web/src/views/` 与 `apps/web/src/components/` 的 `.svelte` 文件：

- 不许从 `lib/api.ts` 导入值 `api`；
- 不许调用 `fetch`、`navigator.sendBeacon`，也不许构造 `EventSource`、
  `XMLHttpRequest`、`WebSocket`。

普通读取走 `lib/api.ts` 的 `readApi`；需要响应头、Range 或事件流的读取走 `lib/` 的领域
只读入口；写动作走 `lib/<领域>.ts` 的命令，由命令自己决定写后要刷新哪些资源，并在刷新
失败时保留“写入已成功”的事实、返回 warning。类型导入与领域模块里的请求实现不拦，因为
边界约束的是页面，不是 HTTP 客户端本身。

这条规则没有页面级豁免：页面确实需要新的网络形态时，把入口加到领域模块并让页面调用它，
不要让单个组件重新持有一份可写 HTTP。`tests/web-command-boundary.test.ts` 用历史误写法
证明规则会报错，也证明 `readApi` 与领域模块仍能工作。

### `agentdeck/list-row-sub` —— 列表副行必须声明固定块、截断文字或复合分组

这不是一次样式遗漏。D142 把六个列表页的副行收成共享 `.list-row-sub` 时，为了允许
省略号，给所有直接子项写了 `min-width: 0`；D190 又把“要截断的长文字”统一成
`.ellipsis`。两次都只规定了成功写法，没有机器检查谁必须截断、谁不能被压窄。结果是
页面继续各写一半：Workflows 复制过 `.wf-sub > * { min-width: 0 }`，Schedules 的
“最近时间 + 状态”又自建了 inline-flex。列表栏拉到 240px 时，徽标跟着长 cron、路径
或时间一起收缩，徽标里的文字却仍按原宽绘制，直接盖到后面的元信息上——这是同一类
错误第三次出现（D142 → D190 → D546）。

- **结构层**：`packages/ui/src/styles/app.css` 是唯一所有者。`.list-row-sub` 负责
  flex、基线对齐和单行裁切；`.badge`、`.entity-id`、`.list-row-sub-fixed` 固定不收缩；
  长文字用 `.ellipsis`；多个必须一起排的短项用 `.list-row-sub-group` 包住，外层可收缩，
  内部文字继续走同一契约。页面只保留这一页多出来的形状。
- **模板层**：`tools/lint/rules/list-row-sub.mjs`（ESLint 规则）递归检查每个
  `.list-row-sub`、条件分支和 `.list-row-sub-group` 的直接内容。裸文字、未分类的元素都
  会报错，并直接给出 `.ellipsis` / `.list-row-sub-fixed` / `.list-row-sub-group` 的替代
  写法；徽标与 `EntityId` 自动识别为固定块。
- **共享 CSS / 局部覆盖层**：`tools/lint/checks/list-row-sub.mjs` 随 `pnpm run lint`
  锁定 `app.css` 的完整契约，并禁止组件局部把 `.badge`、`.entity-id`、
  `.list-row-sub-fixed` 或 `.list-row-sub-group` 的弹性几何改回去。
- **红绿测试**：`tests/list-row-sub-guard.test.ts` 用 Schedules 的长 cron / 时间 /
  状态组、Chat 的裸文字、Agents 的未分类元信息块和旧共享 CSS 做红检；合法组合与当前
  `app.css` 做绿检。规则若失效会先咬住这些真实历史形状，而不是只验证自己造的新夹具。
- **真实浏览器层**：`schedules.narrowSubItems` 在 240px 列表栏里造长 Webhook 与定时
  触发器，量子项不越界、不重叠、徽标不收缩、被截断文字确实是 `overflow: hidden` +
  `text-overflow: ellipsis`。

CSS 无法知道任意 Svelte 子元素的语义（该截断还是必须保原宽），静态语法也无法证明最终
像素不重叠；所以这里同时保留模板契约、共享 CSS 锁和真实浏览器几何判据。新增副行项
时不要另写局部 flex 或 `min-width`，按报错选择 `.ellipsis`、`.list-row-sub-fixed` 或
`.list-row-sub-group`。

### `agentdeck/modal-height` —— Modal 的外层高度只归 `size`

`e1bbbe30` 为了让短 Markdown 按内容收缩，把共享 `.modal.full` 从固定
`height: 84vh` 改成 `max-height: 84vh`，又让 FileViewer 按内容分支传 `fillHeight`。
结果是同一个查看器在渲染面与原文面之间跳高度，D353 / D519 已修过的尺寸
invariant 再次丢失。根因是内容组件拥有共享弹窗的外框高度。

- **架构层**：`size` 独占 Modal 外层尺寸，`size="full"` 始终是 84vh。删除
  `fillHeight` 属性和 `.modal.fill-height`，调用方不能再选择另一套外层高度。
  `fillBody` 只让正文成为 flex 列，滚动仍归 `.modal-body`。
- **CI 层**：`tools/lint/checks/modal-height.mjs` 随 `pnpm run lint` 要求共享
  `.modal.full` 有且只有 `height: 84vh`，拒绝 `max-height`、其它高度属性、
  `fillHeight`，以及任何局部样式对 `.modal.full` 的高度覆盖。报错直接指出唯一
  合法的所有者与修改方法。
- **红检层**：`tests/file-viewer-fill-guard.test.ts` 用 `e1bbbe30` 的
  `max-height + fillHeight` 真实旧写法、局部 `height: auto` 覆盖和重新传入
  `fillHeight` 三种反例证明规则会失败；当前共享样式和组件做绿检。

CSS 最终尺寸仍由浏览器约束系统决定，静态检查不能替代像素观察；因此 CI 只守
“谁有权写高度”的契约，页面布局继续由现有真浏览器探针测量。修内容分支时只改
`.modal-body` 内部和 `.fv-fillable`，不要改 `.modal.full`。

### `agentdeck/file-viewer-fill` —— FileViewer 撑满正文只能走统一机制

FileViewer 的“撑满正文”已经连续漏过四次：可编辑原文面被 `.fv-pre` 的 `62vh` 卡住；
代码与 JSON 渲染面各自复制了一套 `flex` 高度规则；HTML iframe 又退回固定 `62vh`；
第四次还发现 Modal 在调用方没有 footer 插槽时仍渲染带内距与边框的空 `.modal-foot`，
并且 PDF / 图片 / 视频 / CSV / 十六进制分支还在按内容限高；超大文件只读行的子组件
根节点也绕开了共享入口。根因不是某条 CSS 写错，而是多个内容分支自行拥有高度策略，
弹窗的外层高度槽也没有结构约束。

- **架构层**：所有需要撑满的主体统一挂 `.fv-fillable`，共享选择器
  `:global(.modal-body.fill-body) > .fv-fillable` 一次负责 `flex`、`min-height`、
  `max-height` 和 `height`。分支样式不再复制这套规则，旧的 `fv-code-fill` /
  `fv-frame-fill` 已删除。`Modal` 的 `.modal-foot` 由 `{#if $$slots.foot}` 独占：
  调用方没交 footer 时，这一层根本不存在，不会从正文偷走 25px。
- **类型层**：`FileKind` 通过 `Record<FileKind, boolean>` 映射到渲染面是否撑满。新增
  文件类别时 TypeScript 强制作者明确表态，不能靠漏写一个 `if` 蒙混过去。口径是“有没有
  独立承载框”：代码、JSON、HTML、PDF、图片、视频、CSV 撑满；Markdown 正文与音频控制条
  按内容高度；原文面（包括十六进制）统一撑满。
- **CI 层**：`tools/lint/checks/file-viewer-fill.mjs` 随 `pnpm run lint` 检查 Modal 的
  `fillBody` 必须来自 `fillsViewerBody()`，代码 / JSON、
  原文编辑器、iframe、图片、视频、CSV、十六进制和超大文件只读行都必须带
  `.fv-fillable`，锁定共享高度规则，并禁止 `.modal-foot` 脱离 `$$slots.foot`
  无条件渲染。报错直接给出完整合法写法；旧分支类名会被当成迁移遗漏拦下。
- **红检层**：`tests/file-viewer-fill-guard.test.ts` 当前组件做绿检，用 HTML iframe
  固定 `62vh`、缺少共享机制、Modal 无条件渲染空底栏、只读行只靠自身 `flex` 的历史
  写法做红检，证明规则会咬住真实事故形状。
- **浏览器层**：`chat.fileViewerHtmlFillsViewer` 在真 Chrome 打开 `page.html`，直接量
  无空 `.modal-foot`、头 + 正文填满弹窗、iframe 与 `.modal-body` 可用高度的差值；
  `chat.fileViewerPdfFrame` 另外量 PDF iframe 也必须铺满正文；
  `chat.fileViewerFillableSurfaces` 再逐个打开 HTML / PDF / CSV / 图片 / 源码 / 十六进制 /
  超大文件只读行 / 视频，按 flex 余量算应得高度并量最终像素。源码里有类名、有 `flex`
  都不等于最终铺满，这些才是用户能看到的像素判据。

布局最终高度由浏览器约束系统决定，类型与静态 lint 无法单独证明像素铺满；所以这里保留
类型穷尽、统一模板接线、历史红检和真实浏览器几何判据。新增可撑满的内容面时，先在
`FILLS_RENDERED_VIEWER_BODY` 表态，再挂 `.fv-fillable`，不要写新的 `fv-*-fill` 规则。

## 4. 加一条新规则的清单

1. 在 `tools/lint/rules/<kebab-case>.mjs` 写规则，**文件头用中文写清"拦的是什么缺陷、
   哪个真实事故让它存在"**（本仓库的注释纪律：写为什么，见 `CLAUDE.md` 硬约束 3）；
2. 在 `tools/lint/rules/index.mjs` 登记；
3. 在 `eslint.config.js` 的 `AGENTDECK_RULES` 里按需打开（默认对 `.ts` / `.mjs` / `.svelte` 都开）；
4. 在本文件 §3 加一节：**它拦什么、怎么合法豁免**；
5. `pnpm run lint --update-baseline` 收存量（如果存量多到不现实），然后把基线写进提交里说明；
6. 决策写进 `docs/srs/requirements.md` §16（带编号）。

附加检查（要读跨文件语料、ESLint 的一条规则做不了的）放
`tools/lint/checks/<kebab-case>.mjs`，在 `tools/lint/run.mjs` 的 `extraFindings` 里登记；
其余步骤相同（§3 写口径、§16 写决策）。

判据的报错文本要写成**能照做的一句话**：`空 catch 吞掉了错误 → 要么处理它，要么写一句为什么可以吞`。
只写"禁止空 catch"的报错会让人去搜文档——那一步就是规则的死亡开始。

## 5. 明确不做的

| 不做 | 为什么 |
|---|---|
| 复杂度 / 函数长度 / 命名 / import 排序 | 与本仓库的缺陷史无关；只会逼人写 `eslint-disable`，而 disable 注释是**静默失效**的温床 |
| 禁 `any` / 禁 `as unknown as` | 存量 100+ 处，多数是类型擦除与 Svelte 边界的必要写法。真要管就做**数量棘轮**，不做规则 |
| `eslint-plugin-svelte` 的模板规则 | 模板层归 `svelte-check`（`pnpm run check` 已含）与 Svelte 自己的 `svelte-ignore`。所以源码里那些 `// eslint-disable-next-line svelte/xxx` 在 ESLint 里是"未知规则"——`tools/lint/run.mjs` 对 `svelte/` 前缀的这类报错放行，**别的未知规则名照报**（那才是拼错） |
| 只在 CI 加一个独立 job | `pnpm run check` 的第一段就是它；CI 已经有 4 平台 × 25 分钟预算，别再加慢步骤 |
| pre-commit 钩子（husky 之类） | 仓库现在没有任何 git 钩子；为一条 lint 引入运行时依赖不划算 |

## 6. 落在哪、跑了多久

| | |
|---|---|
| 配置 | `eslint.config.js`（flat config；`.ts` 走 `@typescript-eslint/parser`，`.svelte` 走 `svelte-eslint-parser` + 内层 TS parser） |
| 规则 | `tools/lint/rules/` |
| 入口 | `tools/lint/run.mjs`（全仓汇总 + 棘轮 + 退出码） |
| 基线 | `tools/lint/baseline.json` |
| 缓存 | `.cache/eslint-cache`（gitignore；CI 上没有，所以 CI 是冷跑） |
| 耗时 | 冷 ~5.4–6.3s / 热 ~0.45s（603 个文件） |
| 扫的范围 | `apps/` `packages/` `tools/` `tests/` `scripts/` + `eslint.config.js`；`dist/` `.cache/` `ref/` `docs/` 在 ignores 里 |

⚠️ `docs/` 不扫：`docs/design/*.html` 里的 `<style>` 是 `app.css` 的**逐字副本**（`sync-demo` 生成），
改它等于改副本；那条一致性由 `tests/ui-style.test.ts` 判，不在这里重复。
