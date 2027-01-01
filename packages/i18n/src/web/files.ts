/**
 * 「工作目录的文件」那一栏（`components/WorkDirTree.svelte`）。
 *
 * ⚠️ 单独一份、不并进 `tasks.ts`：那个组件现在**两个地方在用**——任务详情右边
 *    那一栏（跑完之后的产出）与聊天的右栏底部。词表按**代码结构**分文件，
 *    而它的调用点已经不止一个区域了；并进 tasks 里的话，改聊天那边的文案时
 *    得去 `tasks.ts` 里找，正是这份结构想避免的事。
 */
export const filesText = {
  'files.unsavedConfirm': {
    zh: '这里有还没保存的改动，关掉就丢了。',
    en: 'There are unsaved changes; closing will discard them.',
  },
  'files.discardChanges': { zh: '丢弃并关闭', en: 'Discard & close' },
  'files.heading': { zh: '工作目录的文件', en: 'Files in the work directory' },
  'files.externalPaths': { zh: '工作区外的路径', en: 'Paths outside the workspace' },
  'files.externalPathRead': { zh: '只读', en: 'Read' },
  'files.externalPathWrite': { zh: '读写', en: 'Write' },
  'files.externalPathMode': {
    zh: '修改 {path} 的权限',
    en: 'Change access for {path}',
  },
  'files.externalPathError': {
    zh: '权限没有改成，请稍后再试。',
    en: 'Could not change the permission. Try again.',
  },
  'files.externalPathAdd': { zh: '添加', en: 'Add' },
  'files.externalPathClose': { zh: '收起', en: 'Close' },
  'files.externalPathInput': { zh: '文件或目录路径', en: 'File or directory path' },
  'files.externalPathPlaceholder': {
    zh: '输入完整路径',
    en: 'Enter a full path',
  },
  'files.externalPathSubmit': { zh: '检查并添加', en: 'Check & add' },
  'files.externalPathChecking': { zh: '检查中…', en: 'Checking…' },
  'files.externalPathInvalid': {
    zh: '请输入文件或目录的完整路径。',
    en: 'Enter a full file or directory path.',
  },
  'files.externalPathMissing': {
    zh: '路径不存在，未加入白名单。',
    en: 'The path does not exist, so it was not added.',
  },
  'files.externalPathInside': {
    zh: '这个路径已经在工作目录里，不需要添加。',
    en: 'This path is already inside the work directory.',
  },
  'files.externalPathAlready': {
    zh: '这个路径已经在白名单中。',
    en: 'This path is already allowed.',
  },
  'files.externalPathAddFailed': {
    zh: '添加失败，请稍后再试。',
    en: 'Could not add the path. Try again.',
  },
  'files.externalPathRemove': { zh: '移除', en: 'Remove' },
  'files.externalPathRemoveLabel': {
    zh: '移除 {path}',
    en: 'Remove {path}',
  },
  'files.externalPathRemoveFailed': {
    zh: '路径没有移除，请稍后再试。',
    en: 'Could not remove the path. Try again.',
  },
  'files.externalPathScanAdded': {
    zh: '已加入 {count} 个外部路径',
    en: 'Added {count} external path(s)',
  },
  'files.externalPathScanMissing': {
    zh: '{count} 个路径不存在，未加入',
    en: '{count} path(s) do not exist and were not added',
  },
  'files.externalPathScanAddedAndMissing': {
    zh: '已加入 {added} 个；{missing} 个不存在，未加入',
    en: 'Added {added}; {missing} did not exist and were not added',
  },
  /*
   * ★ 2026-12：这一栏从"栏脚折叠面板"改成**右侧一列**，于是多了收/展两颗。
   * 名字用「收起这一栏 / 展开这一栏」而不是「收起」——它说明收的是**哪一栏**，
   * 而右栏收起来之后只剩一条 2.25rem 的竖条，那句话就是它自己的名字。
   */
  'files.railCollapse': { zh: '收起这一栏', en: 'Collapse this column' },
  'files.railExpand': { zh: '展开这一栏', en: 'Expand this column' },
  /**
   * ★ 分批第 206 批：「工作目录的文件」标题行那颗「刷新」——聊天页与沉淀页**同一颗**
   * （使用者："聊天 中工作目录的文件，有个刷新，但沉淀里面没有，请补上"）。
   * 所以词条搬到 `files.*` 里，两页共用。
   */
  'files.refresh': { zh: '刷新', en: 'Refresh' },
  'files.error': { zh: '取不到工作目录的文件', en: 'Could not read the work directory' },
  'files.errorHint': {
    zh: '（如果本机的 daemon 刚更新过，重启它再试——新功能要重启才生效）',
    en: '(If the local daemon was just updated, restart it — new features need a restart)',
  },
  'files.empty': { zh: '这个目录还是空的。', en: 'This directory is still empty.' },
  /**
   * ★ 与 `files.empty` **不是同一件事**：目录**还不存在**（对话刚建、第一轮还没
   *   跑起来），而不是"存在但里面什么都没有"。
   *
   *   两者长得一样（都是空列表），把一个说成另一个就是在替使用者编一个他没看到
   *   的事实——而这两句话给出的下一步完全不同（"再等等"和"它确实没产出"）。
   */
  'files.notCreated': {
    zh: '这个目录还不存在——它第一轮才会进去干活。',
    en: 'This directory does not exist yet — it is created when the first turn runs.',
  },
  'files.reading': { zh: '正在读…', en: 'Reading…' },
  'files.truncated': {
    zh: '（列到上限了，还有更多——请直接在磁盘上看）',
    en: '(Hit the listing limit — there is more; look on disk)',
  },
  /**
   * ── 查看器（`components/FileViewer.svelte`）──
   *
   * 「渲染」与「原文」这对词是**承诺**，不是样式名：原文 = 服务端发回来的那串
   * 字节按 UTF-8 解出来的文本，平台一个字都不加工（见 `lib/file-view.ts`）。
   */
  'files.faceRendered': { zh: '渲染', en: 'Rendered' },
  'files.faceRaw': { zh: '原文', en: 'Raw' },
  'files.copyPath': { zh: '复制路径', en: 'Copy path' },
  'files.copyRaw': { zh: '复制原文', en: 'Copy raw' },
  'files.copied': { zh: '已复制', en: 'Copied' },
  'files.copyFailed': { zh: '复制不了（浏览器不给）', en: 'Could not copy' },
  'files.openTab': { zh: '新标签页打开', en: 'Open in new tab' },
  /*
   * ★ D505（使用者："我点击 bug-fix，我也期待用 FileViewer 打开，但有办法回到
   *   pstack-zh/README.md 的状态"）：查看器里就地跳转之后的「返回」。
   * 文案不用问句、不加解释——它就是浏览器那个返回键的意思。
   */
  'files.back': { zh: '← 返回', en: '← Back' },
  'files.backHint': {
    zh: '回到上一个文件（Cmd+[ / Alt+←）',
    en: 'Back to the previous file (Cmd+[ / Alt+←)',
  },
  /** 目录链接需要工作目录的绝对路径；不知道的时候如实说一句（不然就是死点击）。 */
  'files.dirUnknown': { zh: '还不知道工作目录，打不开这个目录', en: 'Working directory unknown, cannot open that folder' },
  'files.viewError': { zh: '取不到这个文件', en: 'Could not read this file' },
  'files.binaryNotice': {
    zh: '这不是文本（{type}），所以没有「渲染」这一面。',
    en: 'This is not text ({type}), so there is no Rendered face.',
  },
  'files.imageRawNotice': {
    zh: '这是位图（{type}），「原文」按字节显示成十六进制；渲染面（图）在另一边。',
    en: 'This is a bitmap ({type}); the Raw face shows the bytes as hex — the image is on the Rendered face.',
  },
  'files.hexPeek': {
    zh: '下面是前 {bytes} 字节的十六进制。',
    en: 'Below is the hex of the first {bytes} bytes.',
  },
  /**
   * ── 音视频（2026-10）──
   *
   * ⚠️ 这一句要**说清是谁的事**：放不出来多半是浏览器不认这个容器/编码
   *    （`.mkv`、`.avi`、HEVC…），不是文件坏了、也不是平台坏了。不写清楚，
   *    使用者会以为"又出 bug 了"，然后去查一个不存在的问题。
   */
  'files.mediaUnsupported': {
    zh: '这个容器或编码浏览器放不了（不是文件坏了）。可以到「新标签页打开」，或直接在磁盘上用别的播放器看。',
    en: "The browser cannot play this container or codec (the file is fine). Try Open in new tab, or a player on disk.",
  },
  /**
   * ⚠️ 这一句与上一句**必须分开**：两者的症状一模一样（一口黑框），处置却完全不同。
   *    "只重建前端、刷新页面"是这个仓库的日常做法（重启 daemon 会打断正在跑的 run），
   *    所以"daemon 还是旧的那份"这一档会经常撞上——那时说"浏览器放不了"会把人引到
   *    一个不存在的问题上去。
   */
  'files.mediaNeedsDaemonRestart': {
    zh: '这个 daemon 还是旧的那份（它还不支持视频流）。重启 daemon 之后就能就地播放；现在可以先「新标签页打开」。',
    en: 'This daemon is an older build (no media streaming yet). Restart it to play here — for now use Open in new tab.',
  },
  /**
   * ★★ D472：```mermaid 画不出来时那句提示（护栏③：原文留着、话说清）。
   * 带 `{error}`：mermaid 自己的报错里通常就有行号，照抄比我们二次概括准。
   */
  /**
   * ★★ D473：```mermaid 块的**图 / 源码**切换（使用者："缺少原文和渲染的切换方法"）。
   * 与文件查看器的「渲染 / 原文」同一件事、同一种形状——所以措辞也用同一套。
   */
  'markdown.mermaidDiagram': { zh: '图', en: 'Diagram' },
  'markdown.mermaidSource': { zh: '源码', en: 'Source' },
  /**
   * ★★ D475（使用者："加一个算法，自动判断横放纵放，原则是不要让高度影响其他文字的
   * 阅读；UI 上 2 个选择：自动、原版"）：方向的两档。
   *
   * · 「自动」= 平台按**量出来的高度**决定（竖着要滚、横着不滚就横过来）；
   * · 「原版」= 就用作者写的方向。
   *
   * D474 那两颗「横向 / 纵向」（手动切）随之退场：使用者要的是"平台判断 + 一条后路"，
   * 而不是让人每张图手动掰。
   */
  'markdown.mermaidAuto': { zh: '自动', en: 'Auto' },
  'markdown.mermaidOriginal': { zh: '原版', en: 'Original' },
  /**
   * ★★ D477（使用者："增加 2 个，横、纵，表示强制横或者纵"）：强制档。
   * 用单字，是为了四颗按钮挤在一行时不把工具栏撑开。
   */
  'markdown.mermaidForceH': { zh: '横', en: 'H' },
  'markdown.mermaidForceV': { zh: '纵', en: 'V' },
  /**
   * ★★ D489（乙）：点图看大图的浮层。
   *
   * 「看大图」是画布的无障碍标签（画布可聚焦，Enter/Space 打开）——所以工具栏里不再
   * 多一颗按钮：光标是 `zoom-in`，点一下就开。浮层里那两颗是**缩放档位**（与
   * 「横 / 纵」同一种"选一档"的形状），所以用短词、不写句子。
   */
  'markdown.mermaidZoomOpen': { zh: '看大图', en: 'View full size' },
  'markdown.mermaidZoomFit': { zh: '适应屏幕', en: 'Fit' },
  'markdown.mermaidZoomActual': { zh: '原尺寸', en: '100%' },
  'markdown.mermaidFailed': {
    zh: '这段 Mermaid 画不出来：{error}',
    en: 'Could not draw this Mermaid diagram: {error}',
  },
  'markdown.runCommand': { zh: '执行', en: 'Run' },
  'markdown.runCommandHint': { zh: '在当前工作目录执行这段命令', en: 'Run this command in the work directory' },
  'markdown.runCommandRunning': { zh: '执行中…', en: 'Running…' },
  'markdown.runCommandDone': { zh: '执行完成', en: 'Completed' },
  'markdown.runCommandFailed': { zh: '执行失败', en: 'Failed' },
  'markdown.runCommandStop': { zh: '停止', en: 'Stop' },
  'markdown.runCommandStopping': { zh: '停止中…', en: 'Stopping…' },
  'markdown.runCommandExit': { zh: '退出码 {code}', en: 'exit code {code}' },
  'markdown.runCommandNoOutput': { zh: '命令已完成，没有输出。', en: 'Completed with no output.' },
  'markdown.runCommandCancelled': { zh: '命令已终止', en: 'Command cancelled' },
  'markdown.runCommandTimedOut': { zh: '命令已超时并停止', en: 'Command timed out and stopped' },
  'markdown.runCommandOpenManager': { zh: '进程管理', en: 'Processes' },
  'files.jsonBroken': {
    zh: '这份 JSON 解析不了，按原文显示——不替它猜一个结构出来。',
    en: 'This JSON does not parse, so it is shown raw rather than guessing a structure.',
  },
  'files.csvTruncated': {
    zh: '超出行列上限，只显示前 {cols} 列。',
    en: 'Over the row/column limit — showing the first {cols} columns.',
  },
  'files.noHighlightTooBig': {
    zh: '文件太大（{bytes}），不做语法着色——原文照旧完整显示。',
    en: 'Too large to highlight ({bytes}) — the raw text is still complete.',
  },
  'files.editTooLarge': {
    zh: '这份文件超过 {bytes} 的编辑上限，因此以只读方式打开。',
    en: 'This file exceeds the {bytes} edit limit, so it opens read-only.',
  },
  'files.editNowTooLarge': {
    zh: '修改后的内容超过 {bytes}，请缩短后再保存。',
    en: 'The edited text exceeds {bytes}. Shorten it before saving.',
  },
  'files.noHighlightUnknown': {
    zh: '认不出这是什么语言，不做语法着色（宁可不着色，也不给它配一套错的）。',
    en: 'Unrecognised language, so no highlighting — better none than a wrong one.',
  },
  'files.openDefaultApp': { zh: '用默认方式打开', en: 'Open with default app' },
  'files.revealInFileManager': { zh: '在文件管理器中显示', en: 'Reveal in file manager' },
  'files.openedDefault': { zh: '已用系统默认应用打开：{name}', en: 'Opened with the system default app: {name}' },
  'files.revealedInFileManager': { zh: '已在文件管理器中显示：{name}', en: 'Revealed in the file manager: {name}' },
  'files.largeFileReadonly': { zh: '大文件 · 只读、按行加载', en: 'Large file · read-only, loaded by line' },
  'files.linesRange': { zh: '第 {start}–{end} 行 / 共 {total} 行', en: 'Lines {start}–{end} of {total}' },
  'files.linesJumpLabel': { zh: '跳到第', en: 'Go to' },
  'files.linesJumpUnit': { zh: '行', en: 'line' },
  'files.linesJump': { zh: '定位', en: 'Go' },
  'files.linesLoading': { zh: '正在加载…', en: 'Loading…' },
  'files.linesInvalid': { zh: '请输入有效的行号。', en: 'Enter a valid line number.' },
  'files.linesOutOfRange': {
    zh: '第 {line} 行超出文件范围（共 {total} 行）。',
    en: 'Line {line} is outside this file (it has {total} lines).',
  },
  'files.linesChanged': {
    zh: '文件在阅读期间发生了变化，已停止混用新旧内容。',
    en: 'The file changed while it was open. New and old content were not mixed.',
  },
  'files.linesReload': { zh: '重新加载', en: 'Reload' },
  'files.linesTruncated': { zh: '行过长，已截断', en: 'Line truncated' },
  'files.linesEmpty': { zh: '空文件', en: 'Empty file' },
}
