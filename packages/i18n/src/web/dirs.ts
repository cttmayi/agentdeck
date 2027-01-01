import type { TextCatalog } from '../text.ts'

/**
 * 目录浏览（分批第 229 批）：「新建对话 / 新建任务」里那个工作目录输入框的**选择框**。
 *
 * 为什么词条单独一张表：它是**两个表单共用的一个控件**（对话与任务各挂一次），
 * 词条既不属于 `chat` 也不属于 `newtask`——放进任何一边，另一边的调用点读着就别扭。
 *
 * ⚠️ 这里的措辞有个反复拿捏过的分寸：**"列的是这台机器上的真实目录"**这句必须留着。
 *   使用者第一次打开会以为这是"平台里的某个目录树"（预览/浏览器一类），而它其实直连
 *   磁盘——选出什么，agent 就会在那一处读写。说清楚这件事比省一行字重要。
 */
export const dirsText = {
  /** 输入框旁边那颗按钮（对话与任务两处同一颗）。 */
  'dirs.browse': { zh: '浏览…', en: 'Browse…' },
  'dirs.title': { zh: '选择一个目录', en: 'Pick a directory' },
  'dirs.subtitle': {
    zh: '选中后，绝对路径会填进「工作目录」。',
    en: 'Confirming a directory fills its absolute path into the working directory.',
  },
  'dirs.pathLabel': { zh: '路径', en: 'Path' },
  'dirs.go': { zh: '去', en: 'Go' },
  /*
   * ── 2026-12 重设计（使用者："主要觉得不好用，重新设计一下这个目录对话框"）──
   * 侧栏的"位置"是 daemon 按**这台机器上真实存在的目录**给的（`places[].key`），
   * 这里是那些 key 的文案——daemon 不持有界面文案。
   * ⚠️ 删掉的旧词条（`dirs.up` / `dirs.home` / `dirs.workRoot` / `dirs.count` /
   *   `dirs.empty` / `dirs.refresh`）：它们对应的按钮/统计条在这次重设计里整个没了，
   *   留着就是死词条（`i18n-dead-key` 会点名）。
   */
  /** 侧栏两组的标题（位置 / 上次用过）。 */
  'dirs.places': { zh: '位置', en: 'Places' },
  'dirs.lastUsed': { zh: '上次用过', en: 'Recently used' },
  'dirs.placeRoot': { zh: '根目录', en: 'Root' },
  'dirs.placeVolumes': { zh: '卷', en: 'Volumes' },
  'dirs.placeHome': { zh: '家目录', en: 'Home' },
  'dirs.placeDesktop': { zh: '桌面', en: 'Desktop' },
  'dirs.placeDownloads': { zh: '下载', en: 'Downloads' },
  'dirs.placeDocuments': { zh: '文档', en: 'Documents' },
  'dirs.placeWorkspace': { zh: '工作区', en: 'Workspace' },
  'dirs.searchPlaceholder': { zh: '搜索这个目录里的子目录…', en: 'Search subdirectories…' },
  /* 搜索框兼作跳转：打 `/…` 或 `~/…` 时列表顶上出现的那一行。 */
  'dirs.jumpTo': { zh: '跳到 {path}', en: 'Jump to {path}' },
  'dirs.editPath': { zh: '点一下：直接改这个路径', en: 'Click to edit this path' },
  'dirs.repoTag': { zh: '仓库', en: 'repo' },
  /** 行右侧那个数：**只数子目录**（使用者原话：选目录不该统计文件数量）。 */
  'dirs.entries': { zh: '{n} 个目录', en: '{n} dirs' },
  'dirs.emptyDirs': {
    zh: '这个目录里没有子目录（文件不算：这里只用来选目录）。',
    en: 'No subdirectories here (files do not count: this only picks directories).',
  },
  'dirs.emptyMatch': { zh: '没有匹配「{q}」的子目录。', en: 'No subdirectory matches “{q}”.' },
  /**
   * ★ 分批第 234 批：「工作目录的文件」栏头最右侧那颗按钮——在**系统文件管理器**里
   * 打开这个目录（Finder / 资源管理器 / xdg）。聊天页与沉淀页共用。
   */
  'dirs.reveal': { zh: '打开', en: 'Open' },
  'dirs.revealTitle': {
    zh: '在系统的文件浏览器里打开这个目录',
    en: 'Open this directory in your file manager',
  },
  'dirs.terminal': { zh: '终端', en: 'Terminal' },
  'dirs.terminalTitle': {
    zh: '在系统终端里打开这个目录',
    en: 'Open this directory in a terminal',
  },
  'dirs.pick': { zh: '选这个目录', en: 'Use this directory' },
  /** 目录在前、文件在后：文件只是"这里确实是那个仓库"的佐证，不能选。 */
  /*
   * ⚠️ D428：这里原来有一条 `dirs.filesPreview`（"文件列出来只为了让你确认「是不是这个
   *   目录」，不能选"）——解释"下面的文件为什么点不了"。删：文件在那里本来就不可选
   *   （点不进下一层），一整句说明只是替界面辩解。
   */
  'dirs.truncated': {
    zh: '只列了前 {n} 项（这个目录很大）。要精确到某一层，直接在路径框里打。',
    en: 'Only the first {n} entries are listed (large directory). Type the path directly to go deeper.',
  },
  'dirs.loading': { zh: '读取中…', en: 'Loading…' },
  /**
   * ★ 失败按**码**说话，不把服务端那句中文原样转出来：
   *   界面可能切到英文（`/api/fs/dirs` 的 `error` 只有中文），而"不存在 / 不是目录 /
   *   没权限 / 路径不是绝对的"这四种处置完全不同。码是稳定的契约，原话只是兜底。
   */
  'dirs.err.not_found': { zh: '这个目录不存在。', en: 'That directory does not exist.' },
  'dirs.err.not_a_dir': { zh: '这是一个文件，不是目录。', en: 'That is a file, not a directory.' },
  'dirs.err.denied': { zh: '没有权限读这个目录。', en: 'No permission to read that directory.' },
  'dirs.err.not_absolute': {
    zh: '需要一个绝对路径（以 / 开头）。',
    en: 'An absolute path is required (starting with /).',
  },
  /**
   * ★ 404 且**没有错误码** = 这个 daemon 还没有这条接口（先起的 daemon、后换的界面）。
   *   与"目录不存在"必须分开说：一个要重启 daemon，一个要改路径，处置完全不同。
   */
  'dirs.err.noRoute': {
    zh: '这个 daemon 还不认识目录选择（它是这次更新之前起的）。重启一次 daemon，「浏览…」就能用了。',
    en: 'This daemon does not know directory browsing yet (it started before this update). Restart the daemon and Browse… will work.',
  },
  'dirs.err.unknown': { zh: '读不出这个目录：{reason}', en: 'Could not read that directory: {reason}' },
} as const satisfies TextCatalog
