# 护栏设计

> 护栏不是写在文档里的提醒，而是一个会在错误发生时失败的机制。
> 判断一条规则是否真的成立，只看两件事：**谁在检查**，以及**检查失败后能不能照着改**。

## 1. 什么算护栏

一条规则要成为护栏，必须同时回答四个问题：

| 问题 | 合格答案 | 不是护栏的答案 |
|---|---|---|
| 拦什么 | 一类可复发的错误，最好有真实事故或修正记录 | 「注意保持一致」 |
| 谁检查 | `tsc`、ESLint 规则、Node 检查脚本、`node --test`、浏览器探针、发版脚本等具体执行者 | 「开发时小心」 |
| 什么时候检查 | `pnpm run check`、CI、真实浏览器探针或发版命令 | 只存在于注释里 |
| 怎么修 | 报错直接指出替代 API、文件或下一步 | 「禁止这样做」 |

本仓库按**谁检查**分层，不按规则写在哪个目录分层。同一条错误类可以有两层保护：结构让错误路径消失，lint 负责拦住绕过结构的写法，测试负责钉住用户能观察到的行为。各层之间是补充关系，不是互相替代。

## 2. 当前护栏总览

按检查者区分，当前有七层：

| 层 | 执行者（谁在检查） | 何时运行 | 原理 | 拦不住什么 |
|---|---|---|---|---|
| 1. 结构与所有权 | 产品代码自身的模块面、公开接口和唯一入口（没有统一的「架构检查器」） | 编写与装配代码时 | 只保留一条支持的路径、让状态只有一个所有者；错误写法没有可导入或可调用的 API | 纯约定不会自动失败；不能被模块形状挡住的边界，仍要靠编译器、运行时、lint 或测试 |
| 2. 类型与契约 | `tsc`、`svelte-check` | `pnpm run typecheck`、`pnpm run check`、CI | 编译期拒绝缺字段、非法状态组合和不同实体 ID 混用；模板另由 `svelte-check` 检查 | 看不见 CSS 和布局；`as`、手工 `JSON.parse` 可以绕过；管不到运行时外部数据 |
| 3. 运行时校验 | 运行中的产品代码：Zod、CAS、守卫函数、入口守卫 | 执行到输入、状态或危险动作边界时 | 数据进入系统或状态变化时当场拒绝；把「写入失败」与「写入成功但刷新失败」分开报告 | 只有执行到的路径才触发；没设校验的边界仍然会漏 |
| 4. 静态规则 | ESLint 自写规则、`tools/lint/checks/*` 的 Node 脚本、`tools/lint/run.mjs` 的汇总与棘轮 | `pnpm run lint`（`check` 第一段）、CI | 解析 AST 或跨文件语料，发现已知错误模式就报错；报错点名替代写法；基线只许变短 | 只能看静态形状，不能证明运行时行为；基线里的存量仍是债务 |
| 5. 行为测试 | `node --test` 的断言 | `pnpm run test`（`check` 第三段）、CI 四平台 | 把用户可见行为、契约和跨文件不变量写成可执行断言 | 只覆盖写出来的案例；条件假的测试会制造「已经安全」的错觉 |
| 6. 真实环境探针 | Chrome/Chromium、构建后的界面、真实 daemon；`tools/layout-probe` 与 `tools/remote-ui-probe` | 改界面后手动跑；发版时可加 `--with-probe` | 驱动真实应用并量 DOM 几何、可见性、滚动和交互，不只检查元素存在 | 不在 `pnpm run check` 和 CI 中；没有写进探针的测量项不会检查 |
| 7. 交付门禁 | `pnpm run check` 链、GitHub Actions、`scripts/release.mjs` | push/PR；执行发版命令时 | 任一子命令非零退出就停；发版脚本还要读到测试汇总行，失败前不写版本号 | 绿灯只证明这些命令跑过了，不证明不存在未知缺陷 |

`CLAUDE.md` 里的「规则与强制点」表是索引，不是第八层。文档、决策记录和人工审查承载判断，但不会让构建自动失败，所以不算机器护栏。

## 3. 每一层在本仓库怎么落地

### 3.1 结构与所有权层

**原理**：不是提醒人别走错路，而是把第二条路删掉，或者让状态只有一个主人。它是最强的一层，因为错误不是「被检查出来」，而是「写不出来」。

本仓库的落点：

- **页面只读，写动作归领域命令**：页面和组件只调用 `apps/web/src/lib/<领域>.ts` 的命令；命令负责发请求、决定写后刷新哪些资源，并在刷新失败时保留「写入已成功」的事实，返回 warning。公共结构在 `apps/web/src/lib/command.ts`（`CommandResult`、`refreshResources`）。
- **读入口与写入口分开**：`apps/web/src/lib/api.ts` 的 `readApi` 只发 GET，供页面普通读取；需要原始响应、Range 或事件流的读取由 `lib/` 的领域只读入口转交；通用 `api` 留在 `lib/` 内部供命令和读取入口使用。
- **单一装配点与公开面**：`apps/daemon` 是唯一认识所有内部包的装配点；各包通过 `package.json` 的 `exports` 只暴露一个入口，内部文件不成为跨包 API。
- **单一来源，删除旧路**：同步产物由源生成，改源再同步；退场的接口和页面一起删除，不保留「兼容但没人维护」的第二条路径。

**谁在检查这部分**：结构本身不是一个可执行程序。它依赖三样具体机制变成护栏：

1. 模块系统拒绝导入包未导出的子路径；包内跨单元相对导入由 `agentdeck/dep-direction` 拦住。
2. 类型系统拒绝不存在的函数、字段和类型不匹配的 ID。
3. 模块形状挡不住的边界由 lint 收口。例如 `readApi` 与 `api` 当前同住在 `lib/api.ts`，页面仍可能直接 import `api`，所以页面写动作边界由 `agentdeck/web-command-boundary` 兜底。

**架构层还能做什么**：

- 把只读入口从 HTTP 客户端模块中拆出去，让页面能拿到的模块根本不导出写函数；把原始 `api` 留成 `lib/` 私有实现。
- 页面只接收领域命令门面，不接收可自选 URL 和 HTTP 方法的请求函数；刷新目标由命令内部固定。
- 有多个派生状态时，指定唯一写入口，页面只读；写后重拉逻辑放进命令，而不是每页复制一份。
- 继续用 branded ID、判别联合和只读视图把非法状态变成编译错误，例如 `RunId` 不能传进 `IssueId` 的位置。
- 能删掉的旁路就删除。只有删不掉的旁路才值得写 lint；否则 lint 只是在替一份重复实现值班。
- 一条边界如果无法由模块形状保证，就在设计里写清由哪一层替代强制，不能把「约定」叫作架构护栏。

### 3.2 类型与契约层

**原理**：让非法状态在编译期就不可表达。运行时检查可以拦住坏数据，类型检查则能阻止坏代码被写出来。

本仓库的落点：

- `tsconfig.base.json` 开启 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`noFallthroughCasesInSwitch` 等选项；后端额外开启 `erasableSyntaxOnly`，保证 Node 的类型擦除能直接运行 `.ts`。
- Node 与浏览器使用不同的 `tsconfig`：Node 侧没有 DOM，前端有 DOM；测试配置单独加入 Node 类型，主配置不把 `node:fs` 暴露给浏览器代码。
- 模板不在 `tsc` 视野内，由 `svelte-check` 检查 `.svelte` 文件，并在 `pnpm run typecheck` 里执行。
- `packages/protocol/src/ids.ts` 用 Zod brand 区分 `WorkspaceId`、`AgentId`、`IssueId`、`RunId` 等标识；`CommandResult` 是判别联合，调用方必须区分成功与失败。

**谁在检查**：`tsc` 和 `svelte-check`。入口是 `pnpm run typecheck`，随后被 `pnpm run check` 和 CI 调用。

**边界**：类型不会检查 CSS 是否铺满、元素是否在视口里；`as` 和未经验证的 `JSON.parse` 也会绕过类型。跨进程、网络、磁盘进入的数据要在下一层重新校验。

### 3.3 运行时校验层

**原理**：代码真正执行时，对不可信输入和动态状态当场说「不」，而不是继续带着错误状态往下跑。

本仓库的落点：

- 外部设定和清单通过 Zod schema 解析，例如 `SettingsFile.safeParse`、技能清单的 `ManifestFile.safeParse`；协议层提供实体 schema 和 `parse` 入口。`MemoryKind` 之类闭合枚举在运行时校验后才进入逻辑。
- Store 的状态转换使用带 `expect` 的 CAS（`transition*`），状态不符合预期时返回 `false`，调用方必须重读，避免两个执行者静默覆盖。
- `packages/agent-core/src/real-cli-guard.ts` 在测试进程（`NODE_TEST_CONTEXT`）里发现本次没有注入 `executablePath` 时直接抛错，阻止测试意外调用使用者真实安装的 CLI；测试用例同时验证允许和拒绝两个方向。
- `scripts/node-entry.mjs` 在加载 `.ts` 之前检查 Node 版本，不满足最低版本时给出可执行的升级提示，而不是抛出难懂的扩展名错误。
- 写命令把失败分成两种：写失败返回 `ok: false, error`；写入成功但刷新失败返回 `ok: true, warning`。这样界面不会把已完成的动作用户可见地伪装成失败，也不会诱使用户重复写。

**谁在检查**：运行中的产品代码本身，检查发生在边界函数、状态转换函数和危险动作的唯一出口上。测试负责证明允许与拒绝的路径都真实存在。

**边界**：只有执行到的代码才校验；如果某个入口忘了解析、只做了 `JSON.parse(...) as T`，这一层不会自动补上。

### 3.4 静态规则层

**原理**：有些错误不能被类型拒绝，也不值得等到运行时才暴露；只要源码里出现稳定的错误形状，就应在提交前变红。判据来自本仓库的表和真实事故，不套用与缺陷史无关的通用风格规则。

本仓库的落点：

- `eslint.config.js` 加载 `tools/lint/rules/` 的自写 `agentdeck/*` 规则，负责 TS、JS 和 Svelte 的 AST 检查。
- `tools/lint/checks/` 是 Node 脚本，负责 ESLint 不方便做的跨文件检查：探针选择器是否还存在、探针量出的事实是否有人读、导出是否有人引用、文档链接和决策编号是否存在、`pnpm run` 脚本是否存在、i18n 词条是否死掉等。
- `tools/lint/run.mjs` 汇总所有结果，按 `规则|文件|片段指纹` 对照 `tools/lint/baseline.json`：只报新增，基线只许变短；规则实现或配置改变时使缓存失效，避免改严了规则却命中旧缓存。

当前规则覆盖的典型边界：

| 类别 | 例子 | 防的错误 |
|---|---|---|
| 依赖与架构 | `agentdeck/dep-direction`、`agentdeck/web-command-boundary` | 跨包依赖反向或绕过包入口；页面重新直接拿可写 HTTP |
| 平台差异 | `agentdeck/platform-read` | 适配器现读平台或自己收进程，导致 Windows 行为与测试环境不同 |
| 错误处理 | `agentdeck/silent-catch` | 空 `catch` 把失败吞成成功形状 |
| 界面与生命周期 | `button-type`、`svelte-text-cjk`、`icon-button-label`、`interval-cleanup`、`store-unsubscribe` | 表单误提交、硬编码语言、无标签图标、泄漏的定时器和订阅 |
| 文档与决策 | `docs-d-number`、`docs-relative-link`、`docs-pnpm-script`、`d-number` | 注释、文档和实际脚本、决策记录之间漂移 |
| 探针与死代码 | `probe-selectors`、`probe-fact-unused`、`dead-exports` | 探针量不到东西或量了没人看；留下没有调用者的接口 |

**谁在检查**：ESLint 解析器执行 `tools/lint/rules/`；Node 执行 `tools/lint/checks/` 和 `tools/lint/run.mjs`；`pnpm run check` 第一段调用 `pnpm run lint`，CI 再运行 `pnpm run check`。`docs/` 的 HTML 与样式副本不进 ESLint，而由额外检查或 `tests/ui-style.test.ts` 这类测试守住。

**规则本身也要有护栏**：报错必须写出替代做法；禁用必须写理由（`agentdeck/lint-disable-reason`）；豁免只能放在出问题的那一行附近；新增规则先证明它在真实旧错误上会失败。细节见 [`lint-rules.md`](./lint-rules.md)。

**边界**：lint 只检查静态形状，不能证明运行时行为；基线里的存量是待清理债务，不是永久许可。

### 3.5 行为测试层

**原理**：把用户能观察到的行为、模块契约和跨文件不变量变成可执行断言。测试不是为了覆盖实现细节，而是为了让「行为坏掉」必然变红。

本仓库的落点分四类：

- **单元与领域行为**：命令和纯函数的状态变化、写失败与刷新失败的区别、映射表是否完整，例如 `apps/web/src/lib/tasks.test.ts`、`adopt.test.ts`。
- **契约与集成**：协议 schema、daemon 接口、适配器与假 backend / 假 CLI 的配合；不调用真实模型 CLI。
- **仓库级不变量**：`tests/test-safety.test.ts`（测试临时目录与危险删除）、`tests/platform-compat.test.ts`（适配器不许平台分支、起进程只有一个出口）、`tests/material-sync.test.ts`（源与同步产物逐字节一致）、`tests/doc-code-index.test.ts`（文档承诺的路径存在）。
- **守卫自身的测试**：`tests/web-command-boundary.test.ts` 证明旧写法会被 lint 拒绝、合法写法不会被误伤；`packages/agent-core/src/real-cli-guard.test.ts` 同时验证测试进程被拦、真实 daemon 放行。

**谁在检查**：`node --test` 执行断言并用退出码表示结果；`pnpm run test` 被 `pnpm run check` 和 CI 调用。CI 覆盖 Ubuntu / Windows 与 Node 22.17 / 24，防止只在开发机上成立的行为被当成事实。

**测试纪律**：

- 测试里绝不调用真实 CLI（NFR-T-01）：注入假 backend，或给适配器传入测试自己造的可执行文件路径。
- 临时目录只用仓库内 `.cache/test-tmp`，不用系统临时目录；这条本身由 `tests/test-safety.test.ts` 检查。
- 新测试要能在修复前对真实错误变红；不测试内部调用次数而忽略用户能观察到的结果。

**边界**：只覆盖写出来的案例。一个测试如果在行为坏掉时仍然通过，它就不是护栏，而是一种更危险的假安全感。

### 3.6 真实环境探针层

**原理**：类型、lint 和单元测试都看不见真实浏览器的布局。探针启动构建后的界面和真实 daemon，用真实点击与测量确认真实环境中的结果。

本仓库的落点：

- `tools/layout-probe` 把应用放进同源 iframe，用真实浏览器驱动并读取计算样式、元素几何和滚动结果。判据不仅检查元素存在，还检查宽高、是否在视口内、`elementFromPoint` 命中、滚动同步等可见性事实。
- 例如文件查看器的原文面同时量两件事：原文块高度等于浮层正文可用高度；滚动正文后，行号列与正文中的同一行移动距离一致。前者防止下方留白，后者防止越滚越错行。
- `tools/remote-ui-probe` 对远端管理页做同样的事。
- `tools/browser-core-probe` 只检查稳定的核心契约（路由挂载、页名、溢出、顶栏、聊天 DOM 保留、远端安装表单与翻译），不依赖会漂移的旧夹具。
- 探针的选择器和事实本身也有静态检查：`probe-selectors` 防止探针查询已经退场的类名；`probe-fact-unused` 防止量出来的事实没人读。

**谁在检查**：探针脚本启动真实 Chrome/Chromium 与 daemon，读取 DOM 和计算结果并逐条断言，失败时以非零码退出。

**触发方式**：PR 与发布门禁运行 `pnpm run probe:core`；改界面或布局后本地也先跑它。完整历史探针
`pnpm run probe:layout` / `probe:remote` 由 `.github/workflows/probes.yml` 每天定时运行，用于继续
暴露夹具和页面漂移。它们**故意不在** `pnpm run check` 中，因为那会让本地单测依赖浏览器与可启动 daemon。

**边界**：只量写进探针的状态和视口；没有覆盖的页面、尺寸或交互仍然只能靠人工验证。

### 3.7 交付门禁层

**原理**：前面所有检查只有在真正执行并失败时才有意义。交付门禁把「本地跑过」变成「不通过就不能进入下一状态」。

本仓库的落点：

- `pnpm run check` 固定顺序执行 `lint → typecheck → test`；前一段失败，后一段不会开始。
- `.github/workflows/check.yml` 在 push / pull request 上构建 Web 产物，在多平台、多 Node 版本上执行 `pnpm run check`，并运行真 Chrome 的 `probe:core` 与 Windows 真 OS 的 `windows:smoke`。
- `.github/workflows/release.yml` 在 tag 发布时复用 `check.yml` 作为门禁；门禁通过后先构建安装包，再临时安装、启动并检查 `/health` 与静态页面，全部通过才创建和发布 Release。
- `scripts/release.mjs` 先执行 `pnpm run check` 和 `pnpm run build:web`，并解析测试汇总行（`tests / pass / fail`）；读不到汇总或存在失败就退出，且一个字节都不写。通过后才统一修改 18 个 `package.json`、更新 `CHANGELOG.md`、创建提交和 `vX.Y.Z` tag。它没有 `--skip-check`。
- 发版脚本自身也有测试（`scripts/release.test.mjs`），防止门禁本身被改坏。

**谁在检查**：shell 子进程的退出码、`scripts/release.mjs` 的汇总裁剪、GitHub Actions 的 job 结果。门禁不依赖人记得点哪个按钮。

**边界**：它只证明这些命令通过了，不证明没有被这些命令覆盖的缺陷。仓库明确不加 pre-commit hook，因此本地提交前是否运行检查，仍要靠开发者或 CI 触发。

## 4. 一条规则应该落在哪一层

先问「能不能让错误根本不发生」，再往可检测的方向退：

| 如果问题是…… | 首选层 | 本仓库例子 |
|---|---|---|
| 有两个入口、两份状态、旧路径还能被复制 | 结构 / 所有权 | 页面写动作收口到领域命令；单一装配点 |
| 非法组合还能被类型接受，两个实体 ID 可能混用 | 类型 / 编译器 | branded ID、判别联合、严格空值检查 |
| 数据来自网络、磁盘、子进程，或状态依赖运行时顺序 | 运行时校验 | Zod 边界解析、CAS、真实 CLI 守卫 |
| 是稳定的源码 / 文档 / HTML 形状，跨文件引用会漂 | 静态规则 | `dep-direction`、`web-command-boundary`、文档链接检查 |
| 用户能看到的行为或契约坏了 | 行为测试 | 刷新映射、失败与 warning 的区分、平台兼容 |
| 只有真实浏览器、真实 daemon 或真实 OS 才看得出来 | 真实环境探针 | 布局是否铺满、行号是否同步滚动、视口可见性 |
| 交付前必须整体满足的流程条件 | 交付门禁 | `check`、CI、发版前验证与原子改号 |
| 是取舍、风格判断，无法稳定写成判据 | 文档 / 决策记录（不算护栏） | 什么时候需要额外解释文案、如何取舍体验 |

落一条规则时按以下顺序检查：

1. 能删掉旁路、收成一个入口，就先改结构，不先写 lint。
2. 能让类型拒绝，就不要只靠测试兜住。
3. 依赖动态数据或外部状态，就把检查放在真正的边界上。
4. 只能静态识别，就写 lint 或 Node 检查脚本；报错必须说出替代写法，并证明它能抓住真实旧错误。
5. 用户可见行为用测试钉住；真实布局用探针钉住。
6. 最后才写文档或规则表，而且只写无法编码的判断。若文档说「必须」而下面没有任何检查者，那是一条未落地的规则。

以「页面写动作」为例，当前是三层合起来：

- **结构**：命令拥有写请求和写后刷新，页面消费命令结果。
- **静态规则**：`web-command-boundary` 阻止页面重新 import `api` 或直连浏览器网络 API。
- **测试**：领域命令测试验证刷新结果与 warning；规则测试证明旧误写法会红。

如果以后把读写 API 完全拆开，让页面拿到的模块根本没有写函数，结构层就更强，lint 只保留为防绕过的第二道网。

## 5. 维护与审计

护栏不是一次性清单，按下面的循环维护：

1. **从真实修正里找错误类**：读最近的修正、回退、注释里的「避免再犯」。同一形态出现两次，才值得固化成规则。
2. **先证明再落地**：在旧代码或一个模拟错误上运行新检查，确认它真的会红；没有失败证据的输出只是意见。
3. **一层一个主责**：每个错误类指定主要强制点，避免结构、lint、测试都碰同一件事却都只做一半。补充检查要说明它补的是哪一层的哪个缺口。
4. **禁止静默豁免**：例外写在出错那一行附近并说明理由；基线只用于还历史债，增加基线等于把新错误藏起来。
5. **清理失效守卫**：功能或页面退场时一起删规则、探针和死导出；留着一条永远绿的检查比没有更糟，因为它会冒充保护。
6. **保持规则表真实**：`CLAUDE.md` 的「规则与强制点」只列有机器强制点的规则。发现一条规则只有文字、没有检查者时，要么把它落到合适层级，要么承认它只是判断指引。

## 6. 已知开口

- **没有统一的架构检查器**。结构层的很多价值来自 API 形状和删除旁路，机器只能检查其中落成编译器、运行时或 lint 的部分。
- **lint 不做语义证明**。它能抓稳定形状，不能说明一段合法代码是否满足业务意图；基线中的存量也不会主动消失。
- **测试只证明已有案例**。缺少反面用例时，一个看似通过的套件仍然可能漏掉真实错误。
- **布局探针不随每次检查运行**。`probe:layout` 与 `probe:remote` 需要浏览器和真实 daemon，当前只在改界面时手动运行，或用 `--with-probe` 加进发版验证。
- **没有 pre-commit 钩子**。本地提交不会自动触发检查；真正的服务端门禁是 push/PR 上的 CI，落在地上的门禁是 `scripts/release.mjs`。
- **交付门禁不等于正确性证明**。它只说明 lint、类型检查、测试和构建当时通过了。

## 7. 相关文件

| 想看什么 | 文件 |
|---|---|
| lint 每条规则的来由、豁免与新增清单 | [`lint-rules.md`](./lint-rules.md) |
| 当前模块、依赖方向和不变量的落点 | [`architecture.md`](./architecture.md) |
| 平台兼容的规则与事故背景 | [`platform-compat.md`](./platform-compat.md) |
| 界面规则与令牌边界 | [`ui-style.md`](./ui-style.md) |
| 界面布局探针的用法与判据 | [`tools/layout-probe/README.md`](../../tools/layout-probe/README.md) |
| 远端界面探针 | [`tools/remote-ui-probe/README.md`](../../tools/remote-ui-probe/README.md) |
| lint 配置与自写规则 | [`eslint.config.js`](../../eslint.config.js)、[`tools/lint/run.mjs`](../../tools/lint/run.mjs) |
| 发版门禁 | [`scripts/release.mjs`](../../scripts/release.mjs) |
| CI 矩阵 | [`.github/workflows/check.yml`](../../.github/workflows/check.yml) |
| 规则到强制点的索引 | [`CLAUDE.md`](../../CLAUDE.md) |
