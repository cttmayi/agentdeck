import type { TextCatalog } from '../text.ts'

/**
 * 外壳：侧边栏、顶栏、通知抽屉。
 *
 * ⚠️ 分文件的依据是**代码结构**（一个区域一份），所以"界面上那句话在代码哪儿"
 *    是直接的：看到 `shell.navAgents` 就知道去 `Sidebar.svelte` 找调用点。
 *
 * ⚠️ zh 的值改之前先看一眼**有没有东西钉着它**：中文是默认语言，既有测试、布局
 *    探针与文档都引用它。⚠️ 但"与迁移之前逐字一致"**不再是判据**（2026-09 的文案
 *    改写把那批文字按"这句话是给谁看的"重写了一遍：去掉开发口径、机器取值与
 *    markdown 残留）。有引用就一起改，没有就按读者改。
 */
export const shellText = {
  // ★ 聊天排在「新建任务」**上面**：它是最轻的入口——先聊清楚。
  //   ⚠️ 提示词原来是"先聊清楚，再派活"（D57 前后）：**派发那条路 2026-10 去掉了**
  //   （聊天不再能把内容带进「新建任务」），所以那句话成了一句空头承诺 —— 现在只说到"聊"。
  //   侧边栏每一项都是一个场景，所以这一项是一整个页面（左对话列表 / 右消息流），
  //   不是「新建任务」页里的一条 tab。
  'shell.navChat': { zh: '聊天', en: 'Chat' },
  // ★ 2026-11：侧栏减半后提示语只留 4–6 个字（内容宽约 80px、fs-xs 12px）。
  //   原句「先聊清楚这件事」放不下；语义没变——先聊，再决定要不要派活。
  'shell.navChatHint': { zh: '先聊清楚', en: 'Talk first' },
  'shell.navNewTask': { zh: '新建任务', en: 'New task' },
  'shell.navNewTaskHint': { zh: '交给智能体去做', en: 'Hand it to an agent' },
  // ⚠️ 2026-10（D58）：这一项原来是「任务清单」，与侧栏另一项「新建任务」并列。
  //    两者合并成一页「任务」——**建**（顶栏那个主操作）与**看**（看板 / 列表）
  //    本来就是同一件事的两半。按使用者的定名：就叫「任务」。
  'shell.navTasks': { zh: '任务', en: 'Tasks' },
  'shell.navTasksHint': { zh: '看板 · 列表', en: 'Board · list' },
  'shell.navAgents': { zh: '智能体', en: 'Agents' },
  'shell.navAgentsHint': { zh: '指令 · CLI', en: 'Instructions' },
  // ★ D70 第六项：智能体组（一队人的编队：执行 → 审核 → 行动）。
  //   ⚠️ 与「智能体」是**两个页面**（设计稿 §7.1）：智能体页保灵活性（每个人的
  //   指令/角色/审核者），组页保方便性（整条链的默认配置，新建任务一下选走）。
  /*
   * ⚠️ 2026-11（S3）：`shell.navGroups` = '智能体组' 随组退场删（页面、导航项、
   *   视图名一起走）。
   */
  // 2026-11：侧栏减半，提示语精简——"执行+审核的默认配置"只剩"执行 · 审核"。
  //   （英文标题也顺手从 "Agent groups" 缩短成 "Groups"：120px 下 12 个字母放不下。）

  'shell.navSkills': { zh: '技能', en: 'Skills' },
  // 2026-11：侧栏减半，提示语精简——"执行者的参考资料"只剩"参考资料"。
  'shell.navSkillsHint': { zh: '参考资料', en: 'Skill packs' },
  // ★ 安装（2026-12，使用者立项）：装技能和智能体的独立一页。
  'shell.navInstall': { zh: '安装', en: 'Install' },
  // ★ 2026-12：提示文字放不下（左栏减半后辅助文字必须一行放得下，探针量
  //   scrollWidth <= clientWidth）——「装技能 / 智能体」超宽，压成「技能 · 智能体」。
  'shell.navInstallHint': { zh: '技能 · 智能体', en: 'Skills · agents' },
  'shell.navGroupUse': { zh: '日常使用', en: 'Daily use' },
  'shell.navGroupAutomation': { zh: '扩展与自动化', en: 'Extend & automate' },
  'shell.navGroupSystem': { zh: '系统', en: 'System' },

  // 2026-11（使用者：每个列表的宽度要能拖动）：列表栏拖动把手的无障碍标签。
  'shell.resizeList': { zh: '拖动调整列表宽度', en: 'Drag to resize list' },

  // 2026-11（使用者点名去掉）：侧栏底部「运行环境状态」（设备名 + CLI 版本 +
  //   同步状态）整块删除——这些搬去了「关于」页（运行环境区 / 存储-远端同步区）。
  //   词条跟着删，不留死键。

  'shell.inbox': { zh: '通知', en: 'Inbox' },
  'shell.settings': { zh: '设置', en: 'Settings' },
  'shell.processes': { zh: '进程管理', en: 'Processes' },
  'shell.processesOpen': { zh: '打开进程管理', en: 'Open process manager' },
  'shell.processesRunningCount': { zh: '运行中 {count}', en: '{count} running' },
  'shell.processesTotal': { zh: '共 {count} 条', en: '{count} total' },
  'shell.processesEmpty': { zh: '还没有由聊天启动的命令', en: 'No commands started from chat yet' },
  'shell.processesReload': { zh: '重新加载', en: 'Reload' },
  'shell.processesLoadError': { zh: '加载失败：{error}', en: 'Could not load: {error}' },
  'shell.processesRunning': { zh: '运行中', en: 'Running' },
  'shell.processesSucceeded': { zh: '已完成', en: 'Completed' },
  'shell.processesFailed': { zh: '失败', en: 'Failed' },
  'shell.processesCancelled': { zh: '已终止', en: 'Cancelled' },
  'shell.processesTimedOut': { zh: '已超时', en: 'Timed out' },
  'shell.processesCancel': { zh: '终止', en: 'Cancel' },
  'shell.processesCancelling': { zh: '终止中…', en: 'Cancelling…' },
  'shell.processesExpand': { zh: '展开详情', en: 'Show details' },
  'shell.processesCollapse': { zh: '收起详情', en: 'Hide details' },
  'shell.processesCwd': { zh: '工作目录', en: 'Working directory' },
  'shell.processesExit': { zh: '退出码', en: 'Exit code' },
  'shell.processesNoOutput': { zh: '没有输出', en: 'No output' },
  'shell.processesWaiting': { zh: '等待输出…', en: 'Waiting for output…' },
  'shell.processesOutputLines': { zh: '已 {count} 行输出', en: '{count} output line(s)' },
  'shell.processesViewLog': { zh: '查看完整日志', en: 'View full log' },
  'shell.processesLogTruncated': {
    zh: '完整日志已达到 {size} 上限，后续输出未保存。',
    en: 'The full log reached the {size} limit; later output was not saved.',
  },
  'shell.processesLogError': {
    zh: '完整日志不可用：{error}',
    en: 'Full log unavailable: {error}',
  },
  'shell.processesDetailError': { zh: '详情加载失败：{error}', en: 'Could not load details: {error}' },
  'shell.processesCancelError': { zh: '终止失败：{error}', en: 'Could not cancel: {error}' },
  /**
   * ── 顶栏里紧跟页名的那排：当前这一页的动作（2026-09 改版）──
   *
   * 那排按钮由**各视图自己登记**（见 `lib/page-actions.ts`），所以这里只有两句
   * 给读屏器与窄屏用的字：
   *   · `pageActions` —— 那一组按钮的区域名（读屏器报"这一页的操作，区域"）
   *   · `pageActionsMore` —— 窄屏把动作收进 `⋯` 之后，那一个按钮的名字
   */
  'shell.pageActions': { zh: '这一页的操作', en: 'Actions for this page' },
  'shell.pageActionsMore': { zh: '更多操作', en: 'More actions' },
} as const satisfies TextCatalog
