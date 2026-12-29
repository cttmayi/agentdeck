import type { TextCatalog } from '../text.ts'

/**
 * 设置抽屉（`apps/web/src/components/SettingsDrawer.svelte`）与通知抽屉
 * （`apps/web/src/components/InboxDrawer.svelte`）。
 *
 * ⚠️ 两个抽屉共用这一份词表（键的前缀区分：`settings.*` / `inbox.*`）——它们都从
 *    顶栏打开、都是"抽屉"，改文案时在同一处找得到。
 *
 * ⚠️ zh 的值改之前先看一眼**有没有东西钉着它**：中文是默认语言，既有测试、布局
 *    探针与文档都引用它。⚠️ 但"与迁移之前逐字一致"**不再是判据**（2026-09 的文案
 *    改写把那批文字按"这句话是给谁看的"重写了一遍：去掉开发口径、机器取值与
 *    markdown 残留）。有引用就一起改，没有就按读者改。
 *
 * ⚠️ 被 `<strong>` 拆开的句子按 `…Before` / `…Strong` / `…After` 分段（标记里的
 *    粗体结构原样保留）：分段值里的空格与标点是**渲染结果的一部分**，拼接后必须
 *    与原来那段一字不差。以英文单词结尾/开头的那几段首尾各带一个空格，不是笔误。
 */
export const settingsText = {
  // ★ 2026-11（使用者立项）：设置从右侧抽屉改为**主窗口视图**（侧栏「设置」项）。
  'settings.navTitle': { zh: '设置', en: 'Settings' },
  'settings.navLabel': { zh: '设置分类', en: 'Settings sections' },
  'settings.navAppearance': { zh: '外观与布局', en: 'Appearance & layout' },
  'settings.navRuntime': { zh: '运行', en: 'Runtime' },
  'settings.navData': { zh: '数据与存储', en: 'Data & storage' },
  'settings.navAccount': { zh: '账号与同步', en: 'Account & sync' },
  // ⚠️ 侧栏减半纪律：辅助文字 4–6 个字、一行放得下。
  'settings.navHint': { zh: '主题 · 语言', en: 'Theme · language' },
  /*
   * ★★ D223：`settings.headIntro` 删除（页头说明段「这一台怎么配：主题、语言、默认
   *    运行时，界面上的宽度，成本与审计导出，以及远端账号。」）。理由见 `about.ts`
   *    同一次删除的注释：页面第一行已经就是「通用」那张卡，这段话是把卡片名念一遍。
   */
  'settings.general': { zh: '通用', en: 'General' },
  // ── 抽屉外壳 ──
  // 2026-11：抽屉没了——`settings.title` / `settings.titleRemote`（抽屉标题）
  // 删除（页名用 `settings.navTitle`）。

  // ── 界面语言（D39）──
  'settings.language': { zh: '界面语言', en: 'Interface language' },
  'settings.languageLabel': { zh: '语言', en: 'Language' },
  /*
   * ⚠️ D428：这里原来有一条 `languageHint`（"只切换界面文字。交给模型的那段话仍是中文，
   *   另外会加一条「请用 X 回答」的指令…"）——它讲的是平台**怎么实现**切换语言（改哪一段
   *   提示词），人只需要知道"选哪种语言"。删。
   */

  // ── claude 的 WebSearch / WebFetch 开关（D77）──
  // ★ 2026-10（定稿第 ⑦ 条）：全局 runtime 默认值。文案要说清"自动侦测"是一个**能选的
  //   值**（空串），否则使用者会以为"没设过"就是"没有默认值"。
  'settings.defaultRuntime': { zh: 'Agent CLI（runtime）', en: 'Agent CLI (runtime)' },
  'settings.defaultRuntimeLabel': { zh: '默认 CLI', en: 'Default CLI' },
  'settings.defaultRuntimeAuto': { zh: '自动侦测（当前 {key}）', en: 'Auto-detect (now {key})' },
  'settings.triggerConcurrency': { zh: '触发服务', en: 'Trigger services' },
  'settings.triggerConcurrencyLabel': { zh: '同时运行的任务上限', en: 'Concurrent task limit' },

  // ── 文件打开策略 ──
  'settings.fileOpenHeading': { zh: '文件打开', en: 'File opening' },
  'settings.fileOpenType': { zh: '类型', en: 'Type' },
  'settings.fileOpenViewer': { zh: '使用 FileViewer', en: 'Use FileViewer' },
  'settings.fileOpenLimit': { zh: '大小上限', en: 'Size limit' },
  'settings.fileOpenLargeFile': { zh: '超过 8 MB 后', en: 'Above 8 MB' },
  'settings.fileOpenFallback': { zh: '关闭或超限后', en: 'When off or over limit' },
  'settings.fileOpenLargeDefault': { zh: '系统默认应用', en: 'System default app' },
  'settings.fileOpenLargeViewer': { zh: 'FileViewer（只读、按行加载）', en: 'FileViewer (read-only, by line)' },
  'settings.fileOpenText': { zh: '文本与代码', en: 'Text and code' },
  'settings.fileOpenTextExt': { zh: 'txt · log · py · ts · js', en: 'txt · log · py · ts · js' },
  'settings.fileOpenDocument': { zh: '文档与数据', en: 'Documents and data' },
  'settings.fileOpenDocumentExt': { zh: 'md · json · csv', en: 'md · json · csv' },
  'settings.fileOpenImagePdf': { zh: '图片与 PDF', en: 'Images and PDF' },
  'settings.fileOpenImagePdfExt': { zh: 'png · jpg · webp · pdf', en: 'png · jpg · webp · pdf' },
  'settings.fileOpenMedia': { zh: '音视频', en: 'Audio and video' },
  'settings.fileOpenMediaExt': { zh: 'mp4 · mov · mp3 · wav', en: 'mp4 · mov · mp3 · wav' },
  'settings.fileOpenBinary': { zh: '二进制', en: 'Binary' },
  'settings.fileOpenBinaryExt': { zh: 'bin · dat · 内容含 NUL 字节', en: 'bin · dat · contains NUL bytes' },
  'settings.fileOpenOffice': { zh: '办公与设计文档', en: 'Office and design documents' },
  'settings.fileOpenOfficeExt': { zh: 'pptx · docx · xlsx · key · psd', en: 'pptx · docx · xlsx · key · psd' },
  'settings.fileOpenExecutable': { zh: '可执行文件', en: 'Executable files' },
  'settings.fileOpenExecutableExt': { zh: 'exe · command · sh · app', en: 'exe · command · sh · app' },
  'settings.fileOpenFallbackDefault': { zh: '系统默认应用', en: 'System default app' },
  'settings.fileOpenFallbackReveal': { zh: '在文件管理器中显示', en: 'Reveal in file manager' },
  'settings.fileOpenAlwaysDefault': { zh: '始终使用系统默认应用', en: 'Always use the system default app' },
  'settings.fileOpenRevealOnly': { zh: '只允许在文件管理器中显示', en: 'Only reveal in the file manager' },
  'settings.fileOpenUseFor': { zh: '为「{name}」使用 FileViewer', en: 'Use FileViewer for {name}' },
  'settings.fileOpenLimitFor': { zh: '「{name}」的 FileViewer 大小上限', en: 'FileViewer size limit for {name}' },
  'settings.fileOpenLargeFor': { zh: '「{name}」的大文件处理方式', en: 'Large-file behavior for {name}' },
  'settings.fileOpenSave': { zh: '保存', en: 'Save' },
  'settings.fileOpenSaving': { zh: '保存中…', en: 'Saving…' },
  'settings.fileOpenReset': { zh: '恢复默认', en: 'Restore defaults' },
  'settings.fileOpenSaved': { zh: '文件打开策略已保存', en: 'File opening policy saved' },
  'settings.fileOpenResetDone': { zh: '已恢复为默认文件打开策略', en: 'Default file opening policy restored' },
  'settings.fileOpenInvalid': {
    zh: '大小上限必须大于 0，且不超过 1 TB。',
    en: 'Each size limit must be greater than 0 and no more than 1 TB.',
  },
  'settings.fileOpenLargeNote': {
    zh: '文本与文档超过 8 MB 后可按行只读加载；这里仍受上面的总大小上限约束。大文件模式不渲染、不编辑，也不做语法高亮。',
    en: 'Text and documents above 8 MB can load read-only by line. The total size limit above still applies. Large-file mode does not render, edit, or syntax-highlight.',
  },
  'settings.fileOpenUnknownNote': {
    zh: '无后缀或未知后缀的文件会先嗅探前 512 字节；没有 NUL 的文本仍按「文本与代码」或「文档与数据」处理，不会因为后缀认不出就落进二进制。',
    en: 'Files with no extension or an unknown extension are sniffed using only their first 512 bytes. Text without NUL bytes still follows Text and code or Documents and data; an unknown extension alone does not make it binary.',
  },
  'settings.fileOpenSafetyNote': {
    zh: '可执行脚本与程序永远不会交给 FileViewer 或系统默认应用；办公与设计文档始终交给系统默认应用。',
    en: 'Executable scripts and programs never go to FileViewer or the system default app. Office and design documents always use the system default app.',
  },
  /*
   * ⚠️ D428：这里原来有一条 `defaultRuntimeHint`（"新建的智能体默认「跟随全局默认」，所以
   *   这里改一次就处处生效；某个智能体要例外，在它的编辑页里单独选"）。这一节的标题就是
   *   「全局默认」，下拉里第一项写着"自动（现在=某 key）"——改一次处处生效是**默认行为**，
   *   不需要再用一句话承诺。删。
   */

  // ── 界面主题（亮 / 暗 / 跟随系统）──
  'settings.theme': { zh: '界面主题', en: 'Theme' },
  'settings.themeLight': { zh: '亮色', en: 'Light' },
  'settings.themeDark': { zh: '暗色', en: 'Dark' },
  'settings.themeSystem': { zh: '跟随系统', en: 'System' },
  /*
   * ⚠️ D428：这里原来有一条 `themeHint`（"「跟随系统」就是跟着操作系统的亮暗切换走；手动选
   *   亮 / 暗会定死…"）。三个档名字（跟随系统 / 亮 / 暗）已经把行为说全了。删。
   */
  /*
   * ── 配色预设（D495）──
   * 与上面「界面主题」是**两个维度**：主题管亮/暗，配色管"这一套颜色长什么样"，
   * 每个配色都有亮/暗两份（`app.css` 里 `:root[data-palette='x']` 那几块）。
   * ★ 不加解释句（`operations-discipline.md` §8：「暖灰」「靛蓝」看一眼就懂，写成
   *   "中性色相从 215 挪到 40"反而是开发口径）。
   */
  'settings.palette': { zh: '配色', en: 'Palette' },
  'settings.paletteClassic': { zh: '经典', en: 'Classic' },
  'settings.paletteConverge': { zh: '经典·收敛', en: 'Classic · Converge' },
  'settings.paletteWarm': { zh: '暖灰', en: 'Warm gray' },
  'settings.paletteIndigo': { zh: '靛蓝', en: 'Indigo' },
  /*
   * ── 版本（D497）──
   * 使用者："增加版本号管理，并在设置中显示"。这里只显示**产品版本号**；
   * 接口协议版本与前端构建名在「关于 → 版本与构建」里（那是排障用的细节）。
   * ★ 不加解释句：`v0.1.0 · 提交 a1b2c3d` 自己说得清。
   */
  'settings.version': { zh: '版本', en: 'Version' },
  'settings.versionCommit': { zh: '提交 {commit}', en: 'commit {commit}' },
  'settings.versionUnknown': { zh: '未知', en: 'unknown' },
  'settings.markdownHtml': { zh: 'Markdown 里的 HTML', en: 'HTML in Markdown' },
  'settings.markdownHtmlOff': { zh: '不支持', en: 'Off' },
  'settings.markdownHtmlAllowlist': { zh: '白名单', en: 'Allowlist' },
  'settings.markdownHtmlRaw': { zh: '原始', en: 'Raw' },
  /*
   * ⚠️ D428：这里原来有一段 `markdownHtmlHint`（"大模型常在 markdown 里写 br、b 这类
   *   HTML 标签（标准本来就允许）。白名单档把它们翻译成等价效果…原始档完全放行"）。
   *   三个档的名字自己就说明了取舍；真正需要说的是**原始档的风险**——那条
   *   （`markdownHtmlRawWarn`）照旧留着、只在选中原始档时出现。删。
   */
  'settings.markdownHtmlRawWarn': {
    zh: '原始档会放行 agent 产出的全部 HTML——脚本、事件属性可以直接调用本机接口（跑任务、读日志）。只在完全信任内容来源时用。',
    en: 'Raw passes ALL HTML from agent output through — scripts and event attributes can call local APIs. Use only when you fully trust the source.',
  },

  // ── 2026-11：「关于」那几条（settings.about / diagnostics / webBuild* /
  //    protocolLabel）整节搬去了「关于」页（about.ts）——这里不留死词条。

  // ── 布局（D176）──
  // ★ 使用者选的那件事：拖宽原来只有"拖过才知道能拖"，拖坏了也没有回去的路。
  //   这一节把**全部可拖的位置**列出来（名字与侧栏同一批词条），并给"恢复默认"。
  'settings.layoutHeading': { zh: '布局', en: 'Layout' },
  /**
   * ★★ D428：这句原来还写着「沉淀页右侧产物栏」——那一页 2026-11 已整页退场
   *   （D333，`Settings.svelte` 里 `LAYOUT_ROWS` 只剩 `LIST_PANES`），表格里也早没有那一行；
   *   文案跟着收成现在成立的一件事。
   */
  'settings.layoutHint': {
    zh: '每个列表的宽度都能拖，拖过会记住；恢复默认就是退回初始宽度。',
    en: 'Every list pane can be dragged and its width is remembered; reset returns it to the starting width.',
  },
  'settings.layoutColWhere': { zh: '位置', en: 'Where' },
  'settings.layoutColWidth': { zh: '当前宽度', en: 'Width' },
  'settings.layoutDefault': { zh: '默认', en: 'Default' },
  'settings.layoutReset': { zh: '恢复默认', en: 'Reset' },
  'settings.layoutResetAll': { zh: '全部恢复默认', en: 'Reset all' },
  'settings.layoutResetDone': { zh: '已恢复默认宽度', en: 'Widths reset' },
  /** 产物栏那一行的名字（列表栏那六行用侧栏的词条，不重复定义） */
  // ⚠️ D333：原来还有一条 `settings.layoutArtifact`（「沉淀 · 产物栏」），随沉淀页退场删。

  // ── 日志与导出 ──
  /*
   * ★★ D449：这里原来叫「成本」（`settings.costs`），整段成本报告随使用者要求删掉
   *   （"去掉设置中的「成本」页"）。卡片留下是因为它还装着日志占用/压缩、孤儿消息流
   *   清理、审计导出——那三样**只有这一个界面入口**。成本本身没有消失：
   *   `apps/cli` / `apps/mcp` 仍读 `/api/costs`，每次 run 的「用量…成本」那行也还在。
   */
  'settings.logsHeading': { zh: '日志与导出', en: 'Logs & export' },
  /*
   * 日志占用 + 压缩（D227）。四个词条：占用（带一个大小参数）、按钮、按钮的
   * "为什么"，以及按完之后的两句话（压了 / 没什么可压的）。
   * ⚠️ 不写解释段落：「日志是 append-only、压缩会把历史折成快照」那种话属于
   *    `docs/design/storage-layout.md`，界面上只需要"占多大 + 按一下"。
   */
  /**
   * ★ D281：存储分成两棵树——`db/`（功能数据，**删了丢数据**）与 `logs/`（排查用流水，
   * **删了不影响功能**）。界面把两个数分开报，人才知道"哪一边可以删"。
   */
  'settings.logUsage': { zh: '数据 {data} · 日志 {logs}', en: 'Data {data} · logs {logs}' },
  'settings.logStorageLoadFailed': {
    zh: '日志与存储信息加载失败：{error}',
    en: 'Could not load log and storage details: {error}',
  },
  'settings.compactLogs': { zh: '压缩', en: 'Compact' },
  'settings.compacting': { zh: '压缩中…', en: 'Compacting…' },
  'settings.compactHint': {
    zh: '把日志里的历史折成当前状态的快照（只影响体积，不改任何数据）',
    en: 'Fold log history into a current-state snapshot (size only — no data changes)',
  },
  'settings.compacted': { zh: '已压缩，省下 {size}', en: 'Compacted — freed {size}' },
  'settings.compactNothing': { zh: '没有需要压缩的日志', en: 'Nothing to compact' },
  'settings.compactFailed': { zh: '压缩日志失败：{error}', en: 'Could not compact logs: {error}' },
  /*
   * ★ D379：**孤儿消息流**（`logs/…/runs/*.jsonl` 里 run 记录已经不在的那些）。
   * 一句话说清"多少、多大"，按钮说清"删什么"——删的只是那一轮的流水，记录还在。
   */
  'settings.orphanStreams': {
    zh: '没人认领的消息流 {count} 个 · {size}',
    en: 'Orphaned message streams: {count} · {size}',
  },
  'settings.pruneStreams': { zh: '清理', en: 'Clean up' },
  'settings.pruningStreams': { zh: '清理中…', en: 'Cleaning…' },
  'settings.pruneStreamsHint': {
    zh: '删掉对应执行记录已经不在了的消息流（执行记录、成本与审计都不动）',
    en: 'Delete message streams whose run records are gone (run records, cost and audit stay)',
  },
  'settings.pruneStreamsDone': {
    zh: '已清 {count} 个消息流，腾出 {size}',
    en: 'Cleaned {count} message streams — freed {size}',
  },
  'settings.pruneStreamsNothing': {
    zh: '没有没人认领的消息流',
    en: 'No orphaned message streams',
  },
  'settings.pruneFailed': {
    zh: '清理消息流失败：{error}',
    en: 'Could not clean up message streams: {error}',
  },
  /*
   * ★ D373：孤儿工作目录清理。
   *
   * 为什么给这张卡：删对话/删任务**不动工作目录**（那里是 agent 写出来的产出），
   * 代价是 `~/agentdeck-workspace` 下会攒下没有入口的目录。清单一行说清"多少个、多大"，
   * 删不删由人勾——平台不替人删文件。
   * ⚠️ 不写解释段落（使用者口径）：清单本身 + 一句"这些目录的对话已删"就够了。
   */
  'settings.workdirHeading': { zh: '工作目录', en: 'Work directories' },
  'settings.workdirLoadFailed': {
    zh: '工作目录加载失败：{error}',
    en: 'Could not load work directories: {error}',
  },
  'settings.workdirOrphans': {
    zh: '对应记录已删、目录还在：{count} 个 · {size}',
    en: 'Records gone, directories still here: {count} · {size}',
  },
  'settings.workdirNone': { zh: '没有要去清理的目录', en: 'Nothing to clean up' },
  'settings.workdirClean': { zh: '删除选中', en: 'Delete selected' },
  'settings.workdirPickAll': { zh: '全选', en: 'Select all' },
  'settings.workdirColDir': { zh: '目录', en: 'Directory' },
  'settings.workdirColSize': { zh: '大小', en: 'Size' },
  'settings.workdirTruncated': { zh: '（只列了一部分）', en: ' (partial list)' },
  'settings.workdirConfirm': {
    zh: '删除这 {count} 个目录（{size}）？里面的文件会一起消失，无法找回。',
    en: 'Delete these {count} directories ({size})? The files inside will be gone for good.',
  },
  'settings.workdirCleaned': { zh: '已删 {count} 个目录，腾出 {size}', en: 'Deleted {count} directories — freed {size}' },
  'settings.workdirCleanFailed': {
    zh: '删除目录失败：{error}',
    en: 'Could not delete directories: {error}',
  },
  'settings.workdirRefused': { zh: '{name}：{why}', en: '{name}: {why}' },
  'settings.workdirHint': {
    zh: '这些目录的对话或任务已经删了，平台不会再用到它们。删除前请确认里面没有要留的产出。',
    en: 'The conversations or tasks behind these are deleted and the platform will not use them again. Check for outputs you want before deleting.',
  },
                        'settings.exportAudit': { zh: '导出审计链（JSON）', en: 'Export audit chain (JSON)' },
  /**
   * ⚠️ 这段原来写着 `argv 已脱敏` 与 `skill 记录不含指纹`（2026-09 改写）：
   *    两句都是说给自己听的，读界面的人拿不到任何东西。改写成"抹掉的是什么、
   *    它证明得了什么、证明不了什么"——信息量没变，只是换了说法。
   */
  'settings.exportHintBefore': {
    zh: '导出的文件自带校验和，改动任何一个字段都会被查出来。它同时把这份记录的局限写在文件里：可以追溯，但',
    en: 'The exported file carries its own checksums, so any edited field is detected. It also writes its limits into the file: traceable, but ',
  },
  'settings.exportHintStrong': { zh: '不可复现', en: 'not reproducible' },
  'settings.exportHintAfter': {
    zh: '——同一件事重跑一次不保证得到同一份文件。里面的令牌与密钥已经抹掉。',
    en: ' — re-running the same thing is not guaranteed to produce the same file. Tokens and keys inside it have been erased.',
  },

  // ── 远端能力 ──
  'settings.remoteSection': { zh: '远端能力', en: 'Remote capabilities' },
  'settings.connected': { zh: '已连接 {url}', en: 'Connected to {url}' },
  'settings.remoteProcessBefore': { zh: '远端服务是', en: 'The remote service is ' },
  'settings.remoteProcessStrong': { zh: '另一个进程', en: 'a separate process' },
  'settings.remoteProcessAfter': {
    zh: '，由这个页面直接连它。本机服务自己不向远端发任何请求——所以远端关掉了，本机照样能用。',
    en: ', which this page talks to directly. The local service never sends requests to the remote itself — turn the remote off and everything local still works.',
  },
  'settings.email': { zh: '邮箱', en: 'Email' },
  'settings.password': { zh: '口令（至少 8 位）', en: 'Password (at least 8 characters)' },
  'settings.signIn': { zh: '登录', en: 'Sign in' },
  'settings.register': { zh: '注册', en: 'Register' },
  'settings.remoteUrl': { zh: '远端地址', en: 'Remote URL' },
  'settings.saveUrl': { zh: '保存地址并重连', en: 'Save URL and reconnect' },
  'settings.signedInAs': { zh: '已登录：', en: 'Signed in: ' },
  'settings.signOut': { zh: '退出登录', en: 'Sign out' },



  /** 模版还没从服务端读回来时，提交按钮为什么点不动。 */
  'settings.kitNotLoaded': { zh: '模版还没读回来，稍等一下', en: 'The template has not loaded yet — one moment' },

  'settings.syncHeading': { zh: '同步状态', en: 'Sync status' },
  'settings.syncReported': { zh: '已上报 {count}', en: 'Reported {count}' },
  'settings.syncQueued': { zh: '· 暂存 {count} 条待补交', en: '· {count} queued for resubmission' },
  /*
   * ⚠️ 2026-11（D125）：`settings.syncFetched`（"取回 N 条待处理项"）随报告摄取的
   *   拉取半段一起删——同步现在只有一个方向（往外上报）。
   */
  'settings.syncReportingOff': { zh: '· 上报已关闭', en: '· reporting is off' },
  'settings.reportingStrong1': { zh: '上报范围与证据边界', en: 'Reporting scope and evidence boundary' },
  'settings.reportingAfter1': { zh: '：页面定期把', en: ': the page periodically sends ' },
  'settings.reportingStrong2': { zh: '摘要', en: 'summaries' },
  'settings.reportingMid1': {
    zh: '送到你配置的远端服务——执行的用量与状态、任务的状态变更。',
    en: ' to the remote service you configured — run usage and status, and task status changes.',
  },
  'settings.reportingStrong3': { zh: '不包含', en: 'It does not include' },
  /** ⚠️ 原文是 `prompt 正文`（2026-09 改写成使用者的话：交给模型的那段东西）。 */
  'settings.reportingMid2': {
    zh: ' 交给模型的指令原文、代码、报告原文。远端那份副本',
    en: ' the instructions sent to the model, code or report text. The remote copy ',
  },
  'settings.reportingStrong4': { zh: '不具证据效力', en: 'has no evidential force' },
  /** ⚠️ 原文结尾是 `本机 daemon 里`——"daemon" 是产品内部的名字，界面上一律说「本机」。 */
  'settings.reportingMid3': {
    zh: '，权威记录在这台机器上。',
    en: '; the authoritative record is on this machine.',
  },
  /*
   * ★ 2026-11（D306）：下面这三条是**关掉上报的入口**（`Settings.svelte` 里那个两档选择器）。
   *
   * 这一段文案换过三次写法，每次都跟着"入口在哪"变（教训：**一句话里写着"去哪儿改"，
   * 那个地方就必须真的存在**）：2026-09 把配置键当句子用（「上报可以用 reportingEnabled: false
   * 关闭」）——对读界面的人那不是"一个我能点的地方"，是个键名；2026-10 演变成「去接口
   * PUT /api/settings，界面上暂无入口」——诚实，但**等于承认无路可走**；2026-11 开关装回了
   * 界面，所以原来那条 `reportingBefore2`（"怎么关"）**整条删除**，不再用文字指路。
   */
  'settings.reportingHeading': { zh: '上报给远端', en: 'Report to the remote' },
  'settings.reportingOn': { zh: '开', en: 'On' },
  'settings.reportingOff': { zh: '关', en: 'Off' },
  /**
   * ⚠️ 这一句原本接着 `reportingBefore2` 往下写（开头带一个分号）。那条删掉之后它单独成句。
   */
  'settings.reportingAfter2': {
    zh: '关掉之后本机功能完整可用。远端不可达时记录会',
    en: 'With it off, everything local still works. When the remote is unreachable, records are ',
  },
  'settings.reportingStrong5': { zh: '本地暂存、恢复后补交', en: 'queued locally and resubmitted once it is back' },
  'settings.reportingEnd': { zh: '。', en: '.' },

  // ── 命令式文案：toast / 就地状态（事件回调里用 `tx`）──
  'settings.registeredAndSignedIn': { zh: '已注册并登录', en: 'Registered and signed in' },
  'settings.signedIn': { zh: '已登录', en: 'Signed in' },

  // ── 通知抽屉（`InboxDrawer.svelte`）──
  'inbox.title': { zh: '通知', en: 'Inbox' },
  'inbox.emptyTitle': { zh: '没有待处理的通知', en: 'No notifications to handle' },
  'inbox.emptyHint': {
    zh: '这是正常的——通知只在需要你介入或留意时才会出现。',
    en: 'That is normal — notifications appear only when something needs your decision or attention.',
  },
  'inbox.markRead': { zh: '标为已读', en: 'Mark as read' },
  'inbox.openAction': { zh: '查看并处理', en: 'Open and handle' },
  'inbox.openTask': { zh: '打开任务', en: 'Open task' },
  'inbox.typeResumeRejected': { zh: '会话恢复被拒绝', en: 'Session resume rejected' },
  'inbox.typeRunInterrupted': { zh: '执行被重启中断', en: 'Run interrupted by restart' },
  'inbox.typeUpdate': { zh: '状态更新', en: 'Status update' },
  'inbox.severityActionRequired': { zh: '需要你决定', en: 'Needs your decision' },
  'inbox.severityAttention': { zh: '留意', en: 'Attention' },
  'inbox.severityInfo': { zh: '提示', en: 'Info' },
} as const satisfies TextCatalog
