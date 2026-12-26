import type { TextCatalog } from '../text.ts'

/**
 * 关于页（2026-11，使用者立项）：版本 · 环境 · 边界。
 *
 * 收拢散在各处的诊断信息（侧栏底部状态块的详情、设置抽屉「关于」折叠区），
 * 加上文档里才有的存储目录与安全边界——"这一台是怎么搭的"在一页讲完。
 *
 * ⚠️ 数据尽量来自 daemon 的 `/api/identity`（界面不猜值）；安全边界是静态产品
 *    文案（提炼自根 README「安全边界」一节，那里是必读原文，这边只给三行要点）。
 */
export const aboutText = {
  'about.navTitle': { zh: '关于', en: 'About' },
  // ⚠️ 侧栏减半纪律：辅助文字 4–6 个字、一行放得下（`shell.navChatHint` 同款）。
  // ⚠️ 侧栏减半纪律：辅助文字 4–6 个字、一行放得下（`shell.navChatHint` 同款）。
  'about.navHint': { zh: '版本 · 环境', en: 'Version · env' },

  /*
   * ★★ D223（使用者："还有些页面也是第一行写些描述，不符合当前规格"）：
   *    `about.sub` / `settings.headIntro` 两条页头说明一起删掉——它们是全站最后两处
   *    「这页是什么」的解释句（技能页那段 D222 已删，智能体页那段 D63 已删）。
   *    共同理由：顶栏页名 + 下面第一张卡 / 第一个面板头已经把这件事说清；解释句唯一
   *    的作用是把卡片名再念一遍，占掉页面最贵的那一行。页头说明从此**全站没有**，
   *    连带 `.view-intro` 与 `--measure` 一起退场（见 app.css）。
   */

  // ── ① 应用 ──
  'about.app': { zh: '应用', en: 'Application' },
  'about.appName': { zh: 'AgentDeck · 本机 AI 工作台', en: 'AgentDeck · local AI workbench' },
  'about.protocolVersion': { zh: '接口协议', en: 'API protocol' },
  'about.device': { zh: '设备', en: 'Device' },
  'about.locale': { zh: '界面语言', en: 'Language' },
  'about.localeZh': { zh: '中文', en: 'Chinese' },
  'about.localeEn': { zh: '英文', en: 'English' },
  'about.currentDevice': { zh: '当前', en: 'current' },

  // ── ② 运行环境（罗列侦测到的 CLI，不强调"当前"）──
  'about.env': { zh: '运行环境', en: 'Runtime environment' },
  'about.runtimesLabel': { zh: '侦测到的 CLI', en: 'Detected CLIs' },
  'about.cliAvailable': { zh: '可用', en: 'ready' },
  'about.cliMissing': { zh: '未安装', en: 'not installed' },
  'about.nodePlatform': { zh: 'Node / 平台', en: 'Node / platform' },
  // ★ 2026-12（git 部分检出）：GitHub 安装走 git sparse checkout，这一行说清
  //   本机 git 装没装（界面不猜值，值来自 daemon 启动时的探测）。
  'about.git': { zh: 'git', en: 'git' },
  'about.gitAvailable': { zh: '已装', en: 'installed' },
  'about.gitMissing': { zh: '未装（GitHub 安装需要它）', en: 'not installed (needed for GitHub installs)' },
  'about.envPreflight': { zh: '环境预检', en: 'Preflight' },
  'about.envIssuesCount': { zh: '{n} 项', en: '{n} item(s)' },
  'about.envNoIssues': { zh: '全部通过', en: 'all clear' },
  'about.issueAction': { zh: '处理：', en: 'Fix: ' },

  // ── ③ 存储与目录 ──
  'about.storage': { zh: '存储与目录', en: 'Storage & directories' },
  'about.workDir': { zh: '工作目录', en: 'Work directory' },
  'about.dataDir': { zh: '数据目录', en: 'Data directory' },
  'about.skillsDir': { zh: '技能目录', en: 'Skills directory' },
  'about.copyPath': { zh: '复制路径', en: 'Copy path' },
  'about.copyFailed': { zh: '复制失败，请手动选择路径', en: 'Could not copy — select the path manually' },
  'about.openFolder': { zh: '打开目录', en: 'Open folder' },
  'about.backup': { zh: '完整数据备份', en: 'Full data backup' },
  'about.backupDownload': { zh: '下载备份', en: 'Download backup' },
  'about.backupDownloading': { zh: '正在打包…', en: 'Packing…' },
  'about.backupDone': { zh: '已开始下载', en: 'Download started' },
  'about.backupFailed': { zh: '备份失败：{message}', en: 'Backup failed: {message}' },
  'about.backupNote': {
    zh: '包含数据目录内的数据库、智能体文件、触发器、编排与运行记录；不含工作区和外部技能目录。恢复前须停止 daemon，再运行 agentdeck --restore <备份文件>。',
    en: 'Includes the database, agent files, triggers, workflows and runs under the data directory. Workspaces and external skill roots are separate. Stop the daemon before running agentdeck --restore <backup>.',
  },
  'about.sync': { zh: '远端同步', en: 'Remote sync' },
  'about.syncNever': { zh: '尚未上报', en: 'never synced' },
  'about.syncError': { zh: '同步出错', en: 'sync error' },
  'about.openSyncSettings': { zh: '打开同步设置', en: 'Open sync settings' },
  'about.syncReported': { zh: '上次上报 {n} 条', en: '{n} reported last time' },
  'about.syncQueued': { zh: '队列 {n}', en: '{n} queued' },
  'about.unknown': { zh: '未知', en: 'unknown' },

  // ── ④ 安全边界（三行要点，原文在根 README「安全边界」）──
  'about.security': { zh: '安全边界', en: 'Security boundaries' },
  /**
   * ★★ D428：这半句"任务审过才触发有界的动作"讲的是 2026-11 已退场的
   *   "审核 → 有界动作"链（D122–D129）。前半句（不做沙箱、全权限）照旧——它是范围决定。
   */
  'about.securityLead': {
    zh: 'AgentDeck 不做沙箱隔离——这是明确的范围决定：run 以你启动 daemon 的 OS 用户完整权限执行。',
    en: 'AgentDeck is not sandboxed—by explicit scope decision: runs execute with your full OS-user permissions.',
  },
  'about.securityFiles': { zh: '文件权限', en: 'File access' },
  'about.securityFilesValue': { zh: 'agent 可读写工作目录（读不受限）', en: 'agent can read/write the work directory (reads are unrestricted)' },
  'about.securityIsolation': { zh: '任务隔离', en: 'Task isolation' },
  'about.securityIsolationValue': {
    zh: '执行 run 有「任务边界」引导 + 工作目录外的路径被拦截（是隔离，不是沙箱）',
    en: 'execution runs get a task-boundary guard and out-of-workdir paths are denied (isolation, not sandbox)',
  },
  'about.securityVerdict': { zh: '内容去向', en: 'Content goes where' },
  /**
   * ★★ D428：「判决」是退场词汇（D122–D129），这一行说的是"哪些东西会离开本机"，
   *   把 agent 的产出统一说成"产出 / 报告"。
   */
  'about.securityVerdictValue': {
    zh: '工作目录不出本机；agent 写进产出 / 报告的内容会回到远端（只上报摘要）',
    en: 'the work directory stays local; what agents write into outputs/reports reaches remote (summaries only)',
  },

  // ── ⑤ 健康与诊断 ──
  'about.diagnostics': { zh: '健康与诊断', en: 'Health & diagnostics' },
  /*
   * ⚠️ D428：这条 `diagnosticsNote` 原来是折叠块的 `summary`（"界面与 daemon 是两份产物——
   *   这两条回答…"）。它解释的是**为什么值得展开看**，而这一块本身在"诊断"标题下面、默认
   *   折叠；展开就看见两个版本号。删：折叠标题改成一句中性的"版本与构建"。
   */
  'about.diagnosticsSummary': { zh: '版本与构建', en: 'Version and build' },
  'about.healthRefresh': { zh: '重新检查', en: 'Check again' },
  'about.healthRefreshing': { zh: '正在检查…', en: 'Checking…' },
  'about.healthCopy': { zh: '复制报告', en: 'Copy report' },
  'about.healthCopied': { zh: '已复制', en: 'Copied' },
  'about.healthCopyFailed': { zh: '复制失败', en: 'Copy failed' },
  'about.healthLoadFailed': { zh: '健康检查失败：{message}', en: 'Health check failed: {message}' },
  'about.healthStatusOk': { zh: '正常', en: 'Healthy' },
  'about.healthStatusWarning': { zh: '有警告', en: 'Warnings' },
  'about.healthStatusError': { zh: '有错误', en: 'Errors' },
  'about.healthCheckAction': { zh: '处理：', en: 'Fix: ' },
  'about.healthReportSummary': { zh: '完整诊断报告', en: 'Complete diagnostic report' },
  'about.healthExecution': { zh: '执行权限：{label}', en: 'Execution access: {label}' },
  /*
   * ★★ D497：这一块里现在有**三个**版本，名字必须各自说清是什么（混成一个就是
   * "两个版本号对不上，但不知道对不上的是哪一个"）：
   *   · `about.appVersionLabel` —— **这个产品**的版本（根 `package.json`）；
   *   · `about.webBuildLabel`   —— 这一版**界面**（构建产物名，回答"你刷新过没有"）；
   *   · `about.protocolVersion` —— **接口协议**（客户端与 daemon 的约定）。
   */
  'about.appVersionLabel': { zh: '版本：', en: 'Version: ' },
  'about.update': { zh: '应用更新', en: 'Application update' },
  'about.checkUpdate': { zh: '检查更新', en: 'Check for updates' },
  'about.checkAgain': { zh: '再次检查', en: 'Check again' },
  'about.checking': { zh: '正在检查…', en: 'Checking…' },
  'about.upToDate': { zh: '已是最新版本', en: 'Up to date' },
  'about.updateAvailable': { zh: '发现新版本 v{n}', en: 'Version v{n} is available' },
  'about.installUpdate': { zh: '下载并安装', en: 'Download and install' },
  'about.downloading': {
    zh: '正在下载 {percent}% · {received} / {total}',
    en: 'Downloading {percent}% · {received} / {total}',
  },
  'about.preparingUpdate': { zh: '正在校验并准备更新…', en: 'Verifying and preparing…' },
  'about.restartingUpdate': { zh: '正在重启应用…', en: 'Restarting AgentDeck…' },
  'about.restartingUpdateHint': {
    zh: '只替换程序，数据、工作区和技能不会受影响。',
    en: 'Only the app is replaced; data, workspaces, and skills stay untouched.',
  },
  'about.updateRestoredOld': {
    zh: '新版本未启动，已恢复旧版本。',
    en: 'The new version did not start; the previous version was restored.',
  },
  'about.updateTimeout': {
    zh: '等待应用重启超时，请刷新页面确认版本。',
    en: 'Timed out waiting for the app to restart. Refresh to confirm the version.',
  },
  'about.updateUnsupportedDev': {
    zh: '源码运行模式不支持应用内更新。',
    en: 'In-app updates are unavailable when running from source.',
  },
  'about.updateUnsupported': {
    zh: '当前安装方式不支持应用内更新。',
    en: 'This installation type does not support in-app updates.',
  },
  'about.localPackage': { zh: '从本地安装包更新', en: 'Update from a local package' },
  'about.localPackagePath': { zh: '安装包绝对路径', en: 'Absolute package path' },
  'about.localPackagePlaceholder': {
    zh: '/绝对路径/agentdeck-版本.tgz',
    en: '/absolute/path/agentdeck-version.tgz',
  },
  'about.localPackageInstall': { zh: '安装此包', en: 'Install this package' },
  'about.cancel': { zh: '取消', en: 'Cancel' },
  'about.localPackageRequired': { zh: '请输入 .tgz 文件的绝对路径。', en: 'Enter the absolute path to a .tgz file.' },
  'about.updateRequestFailed': { zh: '操作失败：{message}', en: 'Operation failed: {message}' },
  'about.webBuildLabel': { zh: '这一版界面：', en: 'This UI build: ' },
  'about.capabilitiesLabel': { zh: '能力标志', en: 'Capabilities' },

  // ── ⑥ 文档与决策 ──
  'about.docs': { zh: '文档与决策', en: 'Docs & decisions' },
  /**
   * ★★ D494（使用者："我现在想在『关于』里面，增加一些文档，主要是未来让用户知道如何使用此软件"）：
   * 关于页的「文档」卡里加一行**可点**的入口，点开是全屏阅读器。
   *
   * 正文不住在词表里（那是多屏连续文本），只在 `docs/guide/*.md`——卡片这行只是索引。
   */
  'about.guide': { zh: '使用指南', en: 'User guide' },
  'about.guideHint': { zh: '七篇：上手 · 概念 · 聊天 · 任务 · 编排 · 技能 · 故障', en: 'Seven chapters: start · concepts · chat · tasks · workflows · skills · troubleshooting' },
  'about.docsDeveloper': { zh: '开发者文档', en: 'Developer docs' },
  'about.docsDeveloperHint': { zh: '代码结构 · 命令 · 不变量', en: 'structure · commands · invariants' },
  'about.docsDecisions': { zh: '决策记录', en: 'Decision record' },
  /*
   * ⚠️ D494：这里原来写的是「D1–D75 · 为什么这样做」。**范围不写死**——那时是 75 条，
   *   现在已经是四百多条（写死的范围只会变成一句过期的话）。
   */
  'about.docsDecisionsHint': { zh: '设计依据', en: 'design rationale' },
  'about.docsSecurity': { zh: '安全边界', en: 'Security boundaries' },
  'about.docsSecurityHint': { zh: '范围决定与已知开口', en: 'scope & known gaps' },
  'about.docsUiStyle': { zh: 'UI 样式规范', en: 'UI style guide' },
  'about.docsUiStyleHint': { zh: '控件只有一处定义', en: 'controls defined once' },
  // 阅读器的三句（D494）
  'guide.title': { zh: '使用指南', en: 'User guide' },
  'guide.reveal': { zh: '打开指南目录', en: 'Open guide folder' },
  'about.docsNote': {
    zh: '文档在仓库 docs/ 目录（不在浏览器里）：docs/README.md 是入口。',
    en: 'Docs live in the repo docs/ directory (not served here): start at docs/README.md.',
  },
} as const satisfies TextCatalog
